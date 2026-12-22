/**
 * Controllable intra-step parallel subagent orchestrator for the 23-step `drvport` pipeline.
 *
 * Design principles (grounded in real d21x 38-driver porting experience):
 * - Preserves `hm2b` 23-step serial state machine & all 21 machine gates verbatim;
 *   parallelizes ONLY *within* eligible heavy steps (`survey`, `osapi-scan`,
 *   `osapi-map`, `driver-port`, `consume`).
 * - Hard dispatch-time validation: disjoint `write_paths`, unique `shard_id` & `drivers`,
 *   and write-parallelism blocked on hardware / global-build exclusive steps.
 * - Hard runtime `tools/pre-execute` enforcement keyed by child `Agent.id` (`SessionId`):
 *   - `readonly`: blocks all file mutations and write-capable shell commands
 *   - `scoped_write`: locks writes strictly to declared `write_paths`, blocks `.hm2b/**`,
 *     `.drvport/evidence/**`, `workflows/*.yaml`, `hm2b submit`, concurrent `git fetch`/
 *     `sparse-checkout`/`commit` (`index.lock` protection), and concurrent `scons`/`AiBurn`/flash.
 * - Bounded concurrency pool (`default 4`, tunable `1..8`, clamped to DSH `maxActiveSubagents`),
 *   per-worker timeout (`default 2400s`, `0` = unlimited, no upper cap),
 *   `collect_all` partial failure aggregation,
 *   post-wave anti-cheat audit (`#define ... rt_*` macro alias check), and live per-worker
 *   interruption & Right Sidebar Panel observability.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type {
  SubagentActivation,
  SubagentActivationSpec,
  SubagentProvider,
  SubagentResult,
  SubagentRuntime,
} from '@deepseek-ai/dsh-subagent';
import { getActiveConfig } from '../config.js';
import { expandHome } from '../core/runtime-paths.js';
import { readService, resolveSessionDirectory } from '../dsh/tool-adapter.js';
import { execArgvInTarget } from '../wsl/bridge.js';
import type { DrvportExecutionTarget } from '../wsl/target.js';
import { queryRunStatus, isActiveStatus, parseJsonLine } from './status.js';
import {
  WORKER_PATH_GUARD_SCRIPT,
  WORKER_READ_TOOLS,
  checkWorkerTool,
  isPathAllowedByScopes,
  isProtectedPath,
  normalizeScopePath,
  pathsOverlap,
  scopeKey,
} from './parallel-policy.js';
import { isParallelControlRequest } from '../panel/types.js';
import type {
  ParallelControlRequest,
  ParallelControlResponse,
  ParallelPanelState,
  ParallelWaveSnapshot,
  ParallelWorkerActivityEntry,
  ParallelWorkerMode,
  ParallelWorkerPhase,
  ParallelWorkerSnapshot,
  ParallelWorkerStatus,
} from '../panel/types.js';

export { isPathAllowedByScopes, isProtectedPath, normalizeScopePath, pathsOverlap } from './parallel-policy.js';

export const MIN_CONCURRENCY = 1;
export const MAX_CONCURRENCY = 8;
export const DEFAULT_CONCURRENCY = 4;
export const MIN_TIMEOUT_SEC = 60;
/** Unlimited upper bound (preserved for API compatibility). `0` disables timeout altogether. */
export const MAX_TIMEOUT_SEC = Number.MAX_SAFE_INTEGER;
export const DEFAULT_TIMEOUT_SEC = 2400;
export const MAX_SHARDS_PER_WAVE = 16;
const MAX_NODE_TIMEOUT_MS = 2_000_000_000;

export function formatParallelTimeout(timeoutSec: number): string {
  return timeoutSec === 0 ? '不限时' : `${timeoutSec}s`;
}

/**
 * Steps where concurrent writes are strictly forbidden (hardware, git fetch, global image build,
 * single-board serial-exclusive `cases`, or tightly coupled shared-file `integrate`).
 */
export const WRITE_FORBIDDEN_STEPS = new Set([
  'fetch',
  'profile',
  'flash-gate',
  'kernel-port',
  'baseline-build',
  'survey',
  'osapi-scan',
  'osapi-map',
  'adapt-layer',
  'goal',
  'baseline-green',
  'target-red',
  'build',
  'integrate',
  'serial',
  'burn',
  'cases',
  'green-compare',
  'diagnose',
  'handoff',
  'closeout',
]);

/** Steps well-suited for intra-step fan-out and their recommended default mode. */
export const RECOMMENDED_PARALLEL_STEPS: Readonly<Record<string, ParallelWorkerMode>> = Object.freeze({
  survey: 'readonly',
  'osapi-scan': 'readonly',
  'osapi-map': 'readonly',
  'driver-port': 'scoped_write',
  consume: 'scoped_write',
});

export type ParallelBlockerType = 'hardware_missing' | 'vendor_code_defect' | 'other';

export interface ParallelWorkspaceLayout {
  sdkPrefix?: string;
  hasFetchEvidence?: boolean;
  existingPaths?: ReadonlySet<string>;
}

export interface ParallelShardSpec {
  shardId: string;
  label?: string;
  task: string;
  drivers?: string[];
  writePaths?: string[];
}

export interface ParallelWavePlan {
  stepId: string;
  mode: ParallelWorkerMode;
  shards: ParallelShardSpec[];
  maxConcurrency?: number;
  timeoutSec?: number;
}

export interface ParallelSessionSettings {
  enabled: boolean;
  maxConcurrency: number;
  timeoutSec: number;
}

export interface ParallelValidationResult {
  ok: boolean;
  errors: string[];
  normalizedShards: Array<{
    shardId: string;
    label: string;
    task: string;
    drivers: string[];
    writePaths: string[];
  }>;
}

export interface ParallelWorkerOutcome {
  shardId: string;
  label: string;
  childSessionId?: string;
  status: ParallelWorkerStatus;
  drivers: string[];
  writePaths: string[];
  durationSec: number;
  guardDenials: number;
  lastDenialReason?: string;
  summary: string;
  changedFiles: string[];
  handoffNotes: string[];
  blockers: string[];
  blockerType?: ParallelBlockerType;
  evidenceDraft?: string;
  warnings: string[];
  error?: string;
}

export interface ParallelWaveResult {
  ok: boolean;
  waveId: string;
  stepId: string;
  mode: ParallelWorkerMode;
  concurrency: number;
  total: number;
  completed: number;
  failed: number;
  blocked: number;
  aborted: number;
  timedOut: number;
  totalGuardDenials: number;
  auditWarnings: string[];
  workers: ParallelWorkerOutcome[];
  error?: string;
}

interface ActiveWorkerRecord {
  waveId: string;
  parentSessionId: string;
  stepId: string;
  mode: ParallelWorkerMode;
  shardId: string;
  label: string;
  drivers: string[];
  writePaths: string[];
  target: DrvportExecutionTarget;
  childSessionId?: string;
  status: ParallelWorkerStatus;
  phase: ParallelWorkerPhase;
  startedAt: number;
  finishedAt?: number;
  toolCalls: number;
  editedFiles: Set<string>;
  lastAction?: string;
  lastFile?: string;
  activities: ParallelWorkerActivityEntry[];
  lastTelemetryEmitAt: number;
  guardDenials: number;
  lastDenialReason?: string;
  summary?: string;
  changedFiles: string[];
  handoffNotes: string[];
  blockers: string[];
  blockerType?: ParallelBlockerType;
  evidenceDraft?: string;
  warnings: string[];
  error?: string;
  abortController: AbortController;
  activation?: SubagentActivation;
  disposal?: Promise<void>;
  cancelReason?: 'user' | 'timeout' | 'parent_abort';
}

const MAX_WORKER_ACTIVITIES = 10;
const TELEMETRY_EMIT_THROTTLE_MS = 600;

export function workerPhaseLabel(phase: ParallelWorkerPhase): string {
  switch (phase) {
    case 'queued':
      return '排队等待';
    case 'reading':
      return '读源码/分析';
    case 'scanning':
      return '① 扫描引用';
    case 'mapping':
      return '② 符号映射';
    case 'rewriting':
      return '③ 改写实现';
    case 'reporting':
      return '④ 汇总提交';
    case 'done':
      return '已完成';
    case 'failed':
      return '异常结束';
  }
}

function summarizeWorkerToolCall(
  toolName: string,
  toolInput: unknown,
  relativePath?: string,
): { summary: string; path?: string; isWrite: boolean; op?: string } {
  const normTool = toolName.trim().toLowerCase();
  const args = toolInput && typeof toolInput === 'object' ? (toolInput as Record<string, unknown>) : {};
  const rawPath =
    relativePath ||
    (typeof args.file_path === 'string'
      ? args.file_path
      : typeof args.path === 'string'
        ? args.path
        : undefined);
  const shortPath = rawPath ? rawPath.replace(/^.*\/(bsp|src|logs|\.drvport|knowledge-base|drivers)\//, '$1/') : undefined;

  if (normTool === 'oh_wsl_fs') {
    const op = typeof args.op === 'string' ? args.op : 'fs';
    const isWrite = op === 'write' || op === 'edit';
    const pat = typeof args.pattern === 'string' && args.pattern.trim() ? ` "${args.pattern.trim().slice(0, 32)}"` : '';
    return {
      op,
      isWrite,
      path: shortPath,
      summary: `${op}${shortPath ? ` ${shortPath}` : ''}${pat}`,
    };
  }
  if (normTool === 'structured_output') {
    return { op: 'structured_output', isWrite: false, summary: '提交结构化分片结果' };
  }
  if (normTool === 'skill' || normTool === 'load_skill') {
    const skillName = typeof args.name === 'string' ? args.name : typeof args.skill === 'string' ? args.skill : '';
    return { op: 'skill', isWrite: false, summary: `加载技能${skillName ? ` ${skillName}` : ''}` };
  }
  return {
    op: normTool,
    isWrite: false,
    path: shortPath,
    summary: `${normTool}${shortPath ? ` ${shortPath}` : ''}`,
  };
}

function inferWorkerPhase(
  prevPhase: ParallelWorkerPhase,
  stepId: string,
  toolName: string,
  info: { op?: string; isWrite: boolean; path?: string },
): ParallelWorkerPhase {
  const normTool = toolName.trim().toLowerCase();
  if (normTool === 'structured_output') return 'reporting';
  // Note: `rewriting` is entered ONLY after a file write/edit actually succeeds (via `recordWorkerFileWrite`).
  if (prevPhase === 'rewriting') return 'rewriting';
  const p = (info.path ?? '').toLowerCase();
  if (info.op === 'grep' || p.includes('logs/scan') || stepId === 'osapi-scan') {
    return 'scanning';
  }
  if (
    p.includes('native-mapping') ||
    p.includes('osapi-map') ||
    p.includes('knowledge-base') ||
    stepId === 'osapi-map'
  ) {
    return 'mapping';
  }
  return 'reading';
}

interface WaveRecord {
  waveId: string;
  runId?: string;
  parentSessionId: string;
  stepId: string;
  mode: ParallelWorkerMode;
  startedAt: number;
  finishedAt?: number;
  concurrency: number;
  workers: ActiveWorkerRecord[];
  auditWarnings: string[];
}

export interface ParallelGuardVerdict {
  blocked: boolean;
  reason?: string;
  code?: string;
}

type ChangeListener = (sessionId: string, reason: string) => void;

type SessionId = SubagentActivation['childId'];

const WORKER_OUTPUT_JSON_SCHEMA: NonNullable<SubagentActivationSpec['outputSchema']> = {
  type: 'object',
  properties: {
    status: { type: 'string', enum: ['completed', 'blocked', 'failed'] },
    shard_id: { type: 'string' },
    drivers: { type: 'array', items: { type: 'string' } },
    changed_files: { type: 'array', items: { type: 'string' } },
    summary: { type: 'string' },
    handoff_notes: { type: 'array', items: { type: 'string' } },
    hard_blockers: { type: 'array', items: { type: 'string' } },
    blocker_type: { type: 'string', enum: ['hardware_missing', 'vendor_code_defect', 'other'] },
    blockers: { type: 'array', items: { type: 'string' } },
    evidence_draft: { type: 'string' },
  },
  required: ['status', 'summary'],
  additionalProperties: true,
};

export function clampConcurrency(value: unknown, fallback = DEFAULT_CONCURRENCY): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(MAX_CONCURRENCY, Math.max(MIN_CONCURRENCY, Math.floor(n)));
}

export function clampTimeoutSec(value: unknown, fallback = DEFAULT_TIMEOUT_SEC): number {
  const n =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && value.trim() !== ''
        ? Number(value)
        : NaN;
  if (!Number.isFinite(n) || n < 0) return fallback;
  // Only an explicit numeric 0 disables the timeout. Fractional values in (0, 1)
  // must NOT silently turn into "unlimited" — they fall into the >= 60s floor.
  if (n === 0) return 0;
  return Math.min(MAX_TIMEOUT_SEC, Math.max(MIN_TIMEOUT_SEC, Math.floor(n)));
}

/**
 * Validate a parallel dispatch plan BEFORE spawning any subagent.
 * Catches overlapping write scopes, duplicate drivers, duplicate shard IDs,
 * protected paths, cross-batch mixing (`C0-C3`), and write-parallelism on hardware/build-exclusive steps.
 */
export function validateParallelPlan(
  plan: ParallelWavePlan,
  target?: DrvportExecutionTarget,
  driverClasses?: Readonly<Record<string, string>>,
  workspaceLayout?: ParallelWorkspaceLayout,
): ParallelValidationResult {
  const errors: string[] = [];
  const stepId = plan.stepId?.trim() || '';
  if (!stepId) {
    errors.push('缺少 step_id（必须指明当前正在执行的 hm2b 步骤 ID，如 driver-port / survey）。');
  }

  const mode = plan.mode;
  if (mode !== 'readonly' && mode !== 'scoped_write') {
    errors.push(`无效的并发模式 "${String(mode)}"，仅支持 "readonly" 或 "scoped_write"。`);
  }

  if (!Object.hasOwn(RECOMMENDED_PARALLEL_STEPS, stepId) && !WRITE_FORBIDDEN_STEPS.has(stepId)) {
    errors.push(`未知 drvport 步骤 "${stepId}"。`);
  }
  if (mode === 'scoped_write' && RECOMMENDED_PARALLEL_STEPS[stepId] !== 'scoped_write') {
    errors.push(
      `步骤 "${stepId}" 属于硬件/全局构建/收尾独占步骤，禁止 scoped_write 并发写入（若仅做只读预研请改用 mode="readonly"，写操作由主控串行执行）。`,
    );
  }

  if (!Array.isArray(plan.shards) || plan.shards.length === 0) {
    errors.push('shards 不能为空，至少需要 1 个分片。');
    return { ok: false, errors, normalizedShards: [] };
  }
  if (plan.shards.length > MAX_SHARDS_PER_WAVE) {
    errors.push(`单波次最多允许 ${MAX_SHARDS_PER_WAVE} 个分片，当前传入 ${plan.shards.length} 个。`);
    return { ok: false, errors, normalizedShards: [] };
  }

  const seenShardIds = new Set<string>();
  const seenDrivers = new Map<string, string>(); // driver -> shardId
  const allWriteScopes: Array<{ shardId: string; scope: string }> = [];
  const normalizedShards: ParallelValidationResult['normalizedShards'] = [];

  for (let i = 0; i < plan.shards.length; i += 1) {
    const raw = plan.shards[i];
    const shardId = raw?.shardId?.trim() || `shard-${i + 1}`;
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,31}$/.test(shardId)) {
      errors.push(`分片 #${i + 1} 的 shard_id "${shardId}" 非法（仅允许字母/数字/.-_，最长 32 字符）。`);
    }
    if (seenShardIds.has(shardId)) {
      errors.push(`存在重复的 shard_id："${shardId}"。`);
    }
    seenShardIds.add(shardId);

    const task = raw?.task?.trim() || '';
    if (!task) {
      errors.push(`分片 "${shardId}" 缺少 task 任务描述。`);
    }

    const drivers = Array.isArray(raw?.drivers)
      ? raw.drivers.map((d) => String(d).trim()).filter(Boolean)
      : [];
    for (const drv of drivers) {
      const key = drv.toLowerCase();
      const prevOwner = seenDrivers.get(key);
      if (prevOwner) {
        errors.push(`驱动 "${drv}" 被重复分配给分片 "${prevOwner}" 与 "${shardId}"（禁止跨分片重复认领同一驱动）。`);
      } else {
        seenDrivers.set(key, shardId);
      }
    }

    const rawWritePaths = Array.isArray(raw?.writePaths)
      ? raw.writePaths.map((p) => String(p).trim()).filter(Boolean)
      : [];
    const normalizedPaths: string[] = [];

    if (mode === 'scoped_write') {
      if (rawWritePaths.length === 0) {
        errors.push(`scoped_write 分片 "${shardId}" 必须声明非空的 write_paths 独占写域。`);
      }
      for (const wp of rawWritePaths) {
        const norm = normalizeScopePath(wp);
        if (!norm) {
          errors.push(`分片 "${shardId}" 的 write_paths 包含非法或越界路径："${wp}"（必须为工作区相对路径且不可含 ".."）。`);
          continue;
        }
        if (isProtectedPath(norm)) {
          errors.push(`分片 "${shardId}" 的 write_paths 禁止声明受保护路径："${norm}"（.hm2b / .drvport/evidence / workflows 仅由主控操作）。`);
          continue;
        }
        normalizedPaths.push(norm);
        allWriteScopes.push({ shardId, scope: norm });
      }
    }

    normalizedShards.push({
      shardId,
      label: raw?.label?.trim() || `${stepId}:${shardId}`,
      task,
      drivers,
      writePaths: normalizedPaths,
    });
  }

  // Pairwise write_paths overlap check across different shards
  for (let i = 0; i < allWriteScopes.length; i += 1) {
    for (let j = i + 1; j < allWriteScopes.length; j += 1) {
      const a = allWriteScopes[i];
      const b = allWriteScopes[j];
      if (a.shardId === b.shardId) continue;
      if (pathsOverlap(scopeKey(a.scope, target), scopeKey(b.scope, target))) {
        errors.push(
          `写域冲突：分片 "${a.shardId}"（${a.scope}）与分片 "${b.shardId}"（${b.scope}）路径重叠，请拆分为互不相交的目录/文件后再派发。`,
        );
      }
    }
  }

  // Cross-batch mixing check for `scoped_write` (preserve C0 -> C1 -> C2 -> C3 ladder order)
  if (mode === 'scoped_write' && driverClasses && Object.keys(driverClasses).length > 0) {
    const classToDrivers = new Map<string, string[]>();
    for (const shard of normalizedShards) {
      for (const drv of shard.drivers) {
        const cls = driverClasses[drv.toLowerCase()];
        if (!cls) continue;
        const up = cls.trim().toUpperCase();
        if (!/^C[0-3]$/.test(up)) continue;
        const list = classToDrivers.get(up) ?? [];
        list.push(drv);
        classToDrivers.set(up, list);
      }
    }
    if (classToDrivers.size > 1) {
      const desc = [...classToDrivers.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([cls, list]) => `${cls}(${list.join(',')})`)
        .join('、');
      errors.push(
        `跨批次混派校验未通过：同一 scoped_write 波次不得混派不同 C0→C1→C2→C3 阶梯批次的驱动（检测到 ${desc}），请按批次顺序逐批并发派发。`,
      );
    }
  }

  // SDK tree prefix & target parent directory check for `scoped_write`
  if (mode === 'scoped_write' && workspaceLayout) {
    const distro = target?.mode === 'wsl' ? target.distro : undefined;
    const rawPrefix = workspaceLayout.sdkPrefix?.trim();
    const sdkPrefix = rawPrefix ? normalizeScopePath(rawPrefix, target?.linuxWorkdir, distro) : null;
    const existing = workspaceLayout.existingPaths;
    const hasPathInExisting = (rel: string): boolean => {
      if (!existing) return false;
      const key = scopeKey(rel, target);
      for (const item of existing) {
        if (scopeKey(item, target) === key) return true;
      }
      return false;
    };

    for (const shard of normalizedShards) {
      for (const wp of shard.writePaths) {
        const bareSdkTree = /^(?:bsp|target|kernel|packages|application)(?:\/|$)/i.test(wp);
        if (sdkPrefix && bareSdkTree) {
          const wpKey = scopeKey(wp, target);
          const prefixKey = scopeKey(sdkPrefix, target);
          const hasPrefix = wpKey === prefixKey || wpKey.startsWith(`${prefixKey}/`);
          if (!hasPrefix && !hasPathInExisting(wp)) {
            errors.push(
              `写域基目录不匹配：分片 "${shard.shardId}" 的 write_paths "${wp}" 缺少 SDK 路径前缀 "${sdkPrefix}/"（实际应为 "${sdkPrefix}/${wp}"，请按 .drvport/evidence/fetch.json 填写完整工作区相对路径）。`,
            );
            continue;
          }
        }
        if (existing && (workspaceLayout.hasFetchEvidence || Boolean(sdkPrefix))) {
          const parentDir = path.posix.dirname(wp);
          const targetExists = hasPathInExisting(wp);
          const parentExists = parentDir === '.' || hasPathInExisting(parentDir);
          if (!targetExists && !parentExists) {
            errors.push(
              `写域目录不存在：分片 "${shard.shardId}" 的 write_paths "${wp}" 及其父目录 "${parentDir}" 在工作区均不存在${sdkPrefix ? `（当前 fetch.json SDK 前缀为 "${sdkPrefix}"）` : ''}，请核对实际目录后再派发。`,
            );
          }
        }
      }
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    normalizedShards,
  };
}

function extractAssistantText(result: SubagentResult): string {
  if (!Array.isArray(result.output)) return '';
  return result.output
    .filter((b): b is { type: 'text'; text: string } => b && typeof b === 'object' && (b as { type?: unknown }).type === 'text' && typeof (b as { text?: unknown }).text === 'string')
    .map((b) => b.text)
    .join('\n')
    .trim();
}

function parseWorkerOutput(result: SubagentResult, shardId: string) {
  let value: unknown = result.structured;
  if (value === undefined) {
    const text = extractAssistantText(result);
    const lastBlock = [...text.matchAll(/```(?:json)?\s*\r?\n([\s\S]*?)\r?\n```/gi)].at(-1);
    try {
      value = JSON.parse(lastBlock?.[1] ?? text);
    } catch {
      throw new Error('分片未返回完整的 JSON 结果。');
    }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('无效的分片结果。');
  const obj = value as Record<string, unknown>;
  const { status, summary } = obj;
  const evidenceDraft = obj.evidence_draft === null ? undefined : obj.evidence_draft;
  const rawBlockerType =
    obj.blocker_type === null || obj.blocker_type === '' ? undefined : obj.blocker_type;
  if ((status !== 'completed' && status !== 'blocked' && status !== 'failed') ||
      typeof summary !== 'string' || !summary.trim() ||
      (obj.shard_id !== undefined && obj.shard_id !== shardId) ||
      (evidenceDraft !== undefined && typeof evidenceDraft !== 'string') ||
      (rawBlockerType !== undefined &&
        rawBlockerType !== 'hardware_missing' &&
        rawBlockerType !== 'vendor_code_defect' &&
        rawBlockerType !== 'other')) {
    throw new Error('分片结果的状态、摘要、分片 ID、阻塞类型或证据草稿无效。');
  }
  const list = (items: unknown): string[] => {
    if (items === undefined) return [];
    if (!Array.isArray(items) || !items.every(item => typeof item === 'string' && item.trim())) {
      throw new Error('分片结果中的文件、交接或阻塞项列表无效。');
    }
    return items.map(item => item.trim());
  };
  const handoffNotes = list(obj.handoff_notes);
  const hardBlockers = list(obj.hard_blockers);
  const legacyBlockers = list(obj.blockers);
  const blockers = [...new Set([...hardBlockers, ...legacyBlockers])];
  if (status === 'blocked' && !blockers.length) blockers.push(summary.trim());
  // Routine `handoff_notes` (e.g. scons/nm/Kconfig/SConscript wiring) NEVER mark a healthy worker as blocked;
  // only genuine `hard_blockers` (or legacy `blockers`) / `status: "blocked"` do.
  const outcome: ParallelWorkerStatus = status === 'completed' && blockers.length > 0 ? 'blocked' : status;
  const blockerType = rawBlockerType as ParallelBlockerType | undefined;
  return {
    status: outcome,
    summary: summary.trim(),
    handoffNotes,
    blockers,
    ...(blockerType ? { blockerType } : {}),
    changedFiles: list(obj.changed_files),
    evidenceDraft,
  };
}

function buildWorkerPrompt(params: {
  structured: boolean;
  stepId: string;
  mode: ParallelWorkerMode;
  shard: { shardId: string; label: string; task: string; drivers: string[]; writePaths: string[] };
  target: DrvportExecutionTarget;
}): string {
  const { stepId, mode, shard, target } = params;
  const targetDesc =
    target.mode === 'wsl'
      ? `WSL (${target.distro}) Linux 工作目录 \`${target.linuxWorkdir}\``
      : `本地工作目录 \`${target.linuxWorkdir}\``;

  const lines = [
    `# drvport 步骤内并发分片任务（step=${stepId}, shard=${shard.shardId}）`,
    '',
    `请先遵循 \`oh-role-drvport-worker\` 角色规范执行本分片任务。`,
    `- 执行环境：${targetDesc}`,
    `- 分片模式：**${mode === 'readonly' ? '只读分析（readonly，禁止任何写入）' : '独占写域（scoped_write）'}**`,
    ...(shard.drivers.length > 0 ? [`- 负责驱动：\`${shard.drivers.join(', ')}\``] : []),
    ...(mode === 'scoped_write'
      ? [`- 允许写入的路径白名单（仅限以下路径，插件已在 tools/pre-execute 强拦截越界写入）：${shard.writePaths.map((p) => `\`${p}\``).join('、')}`]
      : []),
    '',
    '## 硬性纪律',
    '- 文件操作使用 oh_wsl_fs，不要传 distro 参数，也不要对超大文件（如 `.drvport/osapi-scan.json` 等 >4MB 文件）做全量 `read`，请改用 `op="grep"` 精准检索。禁止 Shell、构建、安装、烧录和继续派发。',
    '- 严禁写入 `.hm2b/**`、`.drvport/evidence/**`、`workflows/*.yaml`；严禁调用 `hm2b submit`。',
    '- 严禁执行 `git fetch`/`sparse-checkout`/`commit` 或全量 `scons`/硬件烧录（这些统一由主控代理汇总后串行执行）。',
    '- 严禁使用 `#define <native_sym> rt_<sym>` 宏别名假迁移。',
    '- **严格遵守 `d21x.json` `nativePort.allowlist` 命名白名单**：',
    '  - 仅允许新建/改写符合白名单的文件：`bsp/artinchip/drv/<drv>/<name>_native.{c,h}`、`bsp/artinchip/include/drv/aic_drv_<drv>_native.h`、`bsp/examples/<ex>/test_<drv>_native.c`（以及主控指定的原生核心文件）。',
    '  - **严禁在驱动目录内新建未跟踪的 `SConscript` / `Kconfig` 或非 `*_native.{c,h}` 文件**（会直接触发 `untouched_proof` 门禁失败！）。',
    '- **严格区分 `handoff_notes` 与 `hard_blockers`**：',
    '  - 常规主控接续工作（例如：需要在顶层/驱动目录 `SConscript` 追加 `src += Glob(\'..._native.c\')`、调整共享 `Kconfig`/`defconfig`、`aic_native_init.c` 注册、执行 `scons` 编译与 `nm` 纯度扫描）**必须写入 `handoff_notes`**，同时保持 `status: "completed"` 和 `hard_blockers: []`！',
    '  - **仅当**确认遇到外部不可抗力硬阻塞（如开发板无该外设硬件/原理图未引出，或厂商原始源码缺失底层 HAL 符号/存在固有缺陷）导致本驱动无法完成时，才将 `status` 设为 `"blocked"`，在 `hard_blockers` 写明精确根因（文件/行号/报错或硬件缺失依据），并设置 `blocker_type` 为 `"hardware_missing"` 或 `"vendor_code_defect"`，不要反复空转。若同分片包含多款驱动，请先完成其余正常驱动并在 `summary`/`handoff_notes` 中明确逐款区分已完/受限项。',
    '',
    '## 分片任务说明',
    shard.task,
    '',
    '## 输出要求',
    'status 取 completed、blocked 或 failed。常规需主控执行的构建/共享接线写入 handoff_notes（不要误填 hard_blockers）。',
    params.structured ? '必须调用 structured_output 提交结果，参数示例如下：' : '在回复末尾输出一个 JSON 代码块：',
    '```json',
    JSON.stringify(
      {
        status: 'completed',
        shard_id: shard.shardId,
        drivers: shard.drivers,
        changed_files: [],
        summary: '简明总结本分片发现/改写结果',
        handoff_notes: ['需要主控合入的 SConscript/Kconfig 改动或 scons/nm 验证事项（可选）'],
        hard_blockers: [],
        evidence_draft: '可供主控合入步骤证据的要点（可选）',
      },
      null,
      2,
    ),
    '```',
  ];

  return lines.join('\n');
}

const MACRO_ALIAS_AUDIT_SCRIPT = `
const fs = require('node:fs');
const path = require('node:path');
const req = JSON.parse(fs.readFileSync(0, 'utf8'));
const root = process.cwd();
${WORKER_PATH_GUARD_SCRIPT}
const findings = [];
let incomplete = false;
const macroRe = /^\\s*#\\s*define\\s+([A-Za-z_][A-Za-z0-9_]*)\\s*(?:\\([^)]*\\))?\\s+.*\\b(rt_[a-z0-9_]+|RT_[A-Z0-9_]+)\\b/;

function scanFile(rel) {
  const full = path.resolve(root, rel);
  if (findings.length >= 20) { incomplete = true; return; }
  const st = fs.lstatSync(full, { throwIfNoEntry: false });
  if (!st) return;
  if (st.isSymbolicLink() || (st.isFile() && st.nlink !== 1)) { incomplete = true; return; }
  if (st.isDirectory()) {
    const entries = fs.readdirSync(full, { withFileTypes: true });
    if (entries.length > 120) incomplete = true;
    for (const e of entries.slice(0, 120)) {
      if (e.isDirectory()) scanFile(path.posix.join(rel, e.name));
      else if (e.isFile() && /\\.(c|h)$/i.test(e.name)) scanFile(path.posix.join(rel, e.name));
    }
    return;
  }
  if (!st.isFile() || !/\\.(c|h)$/i.test(rel)) return;
  if (st.size > 512 * 1024) { incomplete = true; return; }
  try {
    const lines = fs.readFileSync(full, 'utf8').split(/\\r?\\n/);
    for (let i = 0; i < lines.length; i += 1) {
      const m = macroRe.exec(lines[i]);
      if (m) {
        findings.push({ file: rel, line: i + 1, alias: m[1], target: m[2] });
        if (findings.length >= 20) return;
      }
    }
  } catch { incomplete = true; }
}

for (const p of req.paths || []) {
  checkRelativeFile(p);
  scanFile(p);
}
process.stdout.write(JSON.stringify({ findings, incomplete }));
`;

export const TELEMETRY_SCHEMA = 'dsh.drvport.telemetry/v1';

export interface PersistedWaveTelemetry {
  waveId: string;
  stepId: string;
  mode: ParallelWorkerMode;
  startedAt: string;
  finishedAt: string;
  workers: Array<{
    shardId: string;
    status: ParallelWorkerStatus;
    drivers: string[];
    durationSec: number;
    blockers?: string[];
  }>;
}

/**
 * The single production implementation of telemetry persistence, executed with
 * WSL/local `node -e`. Exported so regression tests exercise the real script
 * (instead of a second TypeScript copy that could drift).
 */
export const PERSIST_TELEMETRY_SCRIPT = `
const fs = require('node:fs');
const path = require('node:path');
const req = JSON.parse(fs.readFileSync(0, 'utf8'));
const root = process.cwd();
const safeRun = String(req.runId || '').replace(/[^a-zA-Z0-9._-]/g, '_');
if (!safeRun) process.exit(0);
const hooksDir = path.join(root, '.hm2b', 'runs', '.hooks');
if (!fs.existsSync(path.join(root, '.hm2b'))) process.exit(0);
fs.mkdirSync(hooksDir, { recursive: true });
const filePath = path.join(hooksDir, 'telemetry-' + safeRun + '.json');
// Serialize read-modify-write across concurrent runs/processes for the same runId.
const lockPath = filePath + '.lock';
let lockFd = null;
for (let i = 0; i < 80; i += 1) {
  try {
    lockFd = fs.openSync(lockPath, 'wx');
    break;
  } catch (err) {
    if (!err || err.code !== 'EEXIST') throw err;
    try {
      const st = fs.statSync(lockPath);
      if (Date.now() - st.mtimeMs > 15000) {
        fs.unlinkSync(lockPath);
        continue;
      }
    } catch {}
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
  }
}
if (lockFd === null) {
  console.error('telemetry lock timeout');
  process.exit(1);
}
let tmp = '';
try {
  let existing = null;
  try {
    if (fs.existsSync(filePath)) existing = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {}
  const base = existing && existing.schema === 'dsh.drvport.telemetry/v1' && existing.run_id === req.runId
    ? {
        schema: 'dsh.drvport.telemetry/v1',
        run_id: req.runId,
        updated_at: req.updatedAt,
        waves: Array.isArray(existing.waves) ? existing.waves.slice() : [],
        drivers: Object.assign(Object.create(null), existing.drivers || {}),
      }
    : {
        schema: 'dsh.drvport.telemetry/v1',
        run_id: req.runId,
        updated_at: req.updatedAt,
        waves: [],
        drivers: Object.create(null),
      };
  const wave = req.wave;
  if (wave && !base.waves.some((w) => w && w.waveId === wave.waveId)) {
    base.waves.push(wave);
    if (base.waves.length > 30) base.waves = base.waves.slice(-30);
    for (const w of wave.workers || []) {
      const drvs = [...new Set((w.drivers || []).map((d) => String(d).trim().toLowerCase()).filter(Boolean))];
      if (!drvs.length) continue;
      const rawDur = Number(w.durationSec);
      const dur = Number.isFinite(rawDur) && rawDur > 0 ? rawDur : 0;
      const isExact = drvs.length === 1;
      // Proportional share: sums back to the shard duration (0 stays 0, no min-1s inflation).
      const shareSec = isExact ? dur : dur / drvs.length;
      for (const drv of drvs) {
        const hasPrev = Object.prototype.hasOwnProperty.call(base.drivers, drv);
        const prev = hasPrev && base.drivers[drv] && typeof base.drivers[drv] === 'object'
          ? base.drivers[drv]
          : { totalSec: 0, exactSec: 0, sharedSec: 0, byStep: {}, waves: 0 };
        const byStep = Object.assign(Object.create(null), prev.byStep || {});
        byStep[wave.stepId] = (Number(byStep[wave.stepId]) || 0) + shareSec;
        const next = {
          totalSec: (Number(prev.totalSec) || 0) + shareSec,
          exactSec: (Number(prev.exactSec) || 0) + (isExact ? shareSec : 0),
          sharedSec: (Number(prev.sharedSec) || 0) + (isExact ? 0 : shareSec),
          byStep,
          waves: (Number(prev.waves) || 0) + 1,
          lastStatus: w.status,
        };
        if (Array.isArray(w.blockers) && w.blockers.length > 0) {
          next.lastBlockers = w.blockers.slice(0, 4).map((b) => String(b).slice(0, 180));
        } else if (Array.isArray(prev.lastBlockers) && w.status !== 'completed') {
          next.lastBlockers = prev.lastBlockers;
        }
        base.drivers[drv] = next;
      }
    }
  }
  tmp = filePath + '.tmp.' + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(base, null, 2), 'utf8');
  fs.renameSync(tmp, filePath);
} finally {
  if (tmp) {
    try {
      if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
    } catch {}
  }
  try {
    fs.closeSync(lockFd);
  } catch {}
  try {
    fs.unlinkSync(lockPath);
  } catch {}
}
`;

async function persistWaveTelemetry(
  target: DrvportExecutionTarget,
  runId: string | undefined,
  wave: WaveRecord,
  outcomes: ParallelWorkerOutcome[],
  finishedAt: number,
): Promise<void> {
  if (!runId || outcomes.every((w) => w.drivers.length === 0)) return;
  const waveEntry: PersistedWaveTelemetry = {
    waveId: wave.waveId,
    stepId: wave.stepId,
    mode: wave.mode,
    startedAt: new Date(wave.startedAt).toISOString(),
    finishedAt: new Date(finishedAt).toISOString(),
    workers: outcomes.map((w) => ({
      shardId: w.shardId,
      status: w.status,
      drivers: w.drivers,
      durationSec: w.durationSec,
      ...(w.blockers.length > 0 ? { blockers: w.blockers.slice(0, 4) } : {}),
    })),
  };
  try {
    const res = await execArgvInTarget(target, ['node', '-e', PERSIST_TELEMETRY_SCRIPT], {
      input: JSON.stringify({ runId, updatedAt: new Date().toISOString(), wave: waveEntry }),
      timeoutMs: 8_000,
    });
    if (res.exitCode !== 0 || res.timedOut) {
      console.warn(
        `[drvport] telemetry persist failed (exit=${res.exitCode}${res.timedOut ? ', timedOut' : ''}): ${(res.stderr || '').trim().slice(0, 200)}`,
      );
    }
  } catch (err) {
    // telemetry persistence is best-effort and must never disrupt wave results
    console.warn(`[drvport] telemetry persist failed: ${err instanceof Error ? err.message : String(err)}`);
  }
}

const SCOPED_WRITE_PREFLIGHT_SCRIPT = `
const fs = require('node:fs');
const path = require('node:path');
const req = JSON.parse(fs.readFileSync(0, 'utf8'));
const root = process.cwd();
const driverClasses = {};
try {
  const platDir = path.join(root, '.drvport', 'platforms');
  if (fs.existsSync(platDir)) {
    for (const f of fs.readdirSync(platDir)) {
      if (!f.endsWith('.json')) continue;
      try {
        const pj = JSON.parse(fs.readFileSync(path.join(platDir, f), 'utf8'));
        const md = pj && pj.evidence && pj.evidence.nativeSurvey && pj.evidence.nativeSurvey.masterData;
        if (md && typeof md === 'object') {
          for (const [k, v] of Object.entries(md)) {
            if (v && typeof v.class === 'string') driverClasses[k.toLowerCase()] = v.class;
          }
        }
      } catch {}
    }
  }
} catch {}
try {
  const inv = path.join(root, '.drvport', 'native-inventory.json');
  if (fs.existsSync(inv)) {
    const ij = JSON.parse(fs.readFileSync(inv, 'utf8'));
    const rows = Array.isArray(ij && ij.drivers) ? ij.drivers : Array.isArray(ij && ij.units) ? ij.units : [];
    for (const r of rows) {
      const name = String((r && (r.driver || r.name || r.id)) || '').trim().toLowerCase();
      const cls = r && (r.class || r.category);
      if (name && typeof cls === 'string') driverClasses[name] = cls;
    }
  }
} catch {}

let hasFetchEvidence = false;
let sdkPrefix = null;
function resolveRelCandidate(v, keyName) {
  if (typeof v !== 'string' || !v.trim()) return null;
  let rel = path.isAbsolute(v) ? path.relative(root, v) : v;
  if (rel.startsWith('..') && path.isAbsolute(v)) {
    try {
      rel = path.relative(fs.realpathSync(root), fs.realpathSync(v));
    } catch {}
  }
  rel = rel.replace(/\\\\/g, '/').replace(/^\\.\\//, '').replace(/\\/+$/, '');
  if (!rel || rel === '.' || rel.startsWith('..')) return null;
  if (keyName === 'bsp_root' && /(?:^|\\/)bsp$/i.test(rel)) {
    rel = rel.replace(/(?:^|\\/)bsp$/i, '').replace(/\\/+$/, '');
  }
  return rel && fs.existsSync(path.join(root, rel)) ? rel : null;
}
function descendNestedSdkRoot(baseRel) {
  if (!baseRel) return baseRel;
  if (fs.existsSync(path.join(root, baseRel, 'bsp'))) return baseRel;
  const nestedCandidates = ['luban/luban-lite', 'sdk/luban/luban-lite', 'sdk', 'vendor'];
  for (const sub of nestedCandidates) {
    const cand = path.posix.join(baseRel, sub);
    if (fs.existsSync(path.join(root, cand, 'bsp'))) return cand;
  }
  const stack = [{ rel: baseRel, depth: 0 }];
  while (stack.length > 0) {
    const { rel, depth } = stack.pop();
    if (depth >= 2) continue;
    let entries;
    try { entries = fs.readdirSync(path.join(root, rel), { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      if (!e.isDirectory() || e.name === '.git' || e.name === 'output' || e.name === 'node_modules') continue;
      const childRel = path.posix.join(rel, e.name);
      const childAbs = path.join(root, childRel);
      if (fs.existsSync(path.join(childAbs, 'bsp')) && (fs.existsSync(path.join(childAbs, 'target')) || fs.existsSync(path.join(childAbs, 'SConstruct')))) {
        return childRel;
      }
      stack.push({ rel: childRel, depth: depth + 1 });
    }
  }
  return baseRel;
}
const fetchCandidates = [path.join(root, '.drvport', 'evidence', 'fetch.json')];
if (req.runId) {
  fetchCandidates.push(path.join(root, '.hm2b', 'runs', String(req.runId), 'evidence', 'fetch.json'));
}
for (const fc of fetchCandidates) {
  if (!fs.existsSync(fc)) continue;
  hasFetchEvidence = true;
  try {
    const fj = JSON.parse(fs.readFileSync(fc, 'utf8'));
    const facts = (fj && fj.facts && typeof fj.facts === 'object') ? fj.facts : fj;
    if (facts && typeof facts === 'object') {
      for (const k of ['repo_dir', 'sdk_root', 'SDK_ROOT', 'vendor_root', 'compile_root', 'bsp_root', 'vendor_dir', 'sdk_dir']) {
        const rel = resolveRelCandidate(facts[k], k);
        if (rel) {
          sdkPrefix = descendNestedSdkRoot(rel);
          break;
        }
      }
    }
    if (sdkPrefix) break;
  } catch {}
}
if (!sdkPrefix) {
  const probePath = path.join(root, '.drvport', 'fetch-probe.json');
  if (fs.existsSync(probePath)) {
    hasFetchEvidence = true;
    try {
      const pj = JSON.parse(fs.readFileSync(probePath, 'utf8'));
      for (const k of ['SDK_ROOT', 'sdk_root', 'repo_dir']) {
        const rel = resolveRelCandidate(pj && pj[k], k);
        if (rel) {
          sdkPrefix = descendNestedSdkRoot(rel);
          break;
        }
      }
    } catch {}
  }
}
if (!sdkPrefix && !fs.existsSync(path.join(root, 'bsp'))) {
  const codeDir = path.join(root, 'code');
  try {
    if (fs.existsSync(codeDir)) {
      for (const e of fs.readdirSync(codeDir, { withFileTypes: true })) {
        if (!e.isDirectory()) continue;
        const cand = descendNestedSdkRoot('code/' + e.name);
        if (fs.existsSync(path.join(root, cand, 'bsp'))) {
          sdkPrefix = cand;
          break;
        }
      }
    }
  } catch {}
  if (!sdkPrefix) {
    for (const cand of ['code/sdk', 'sdk', 'vendor']) {
      if (fs.existsSync(path.join(root, cand, 'bsp'))) {
        sdkPrefix = cand;
        break;
      }
    }
  }
}

const existingPaths = [];
const checkPaths = Array.isArray(req.paths) ? req.paths : [];
const checked = new Set();
for (const raw of checkPaths) {
  if (typeof raw !== 'string' || !raw) continue;
  const p = raw.replace(/\\\\/g, '/').replace(/^\\.\\//, '').replace(/\\/+$/, '');
  const parent = path.posix.dirname(p);
  for (const item of [p, parent]) {
    if (!item || item === '.' || checked.has(item)) continue;
    checked.add(item);
    try {
      if (fs.existsSync(path.join(root, item))) existingPaths.push(item);
    } catch {}
  }
}

process.stdout.write(JSON.stringify({ driverClasses, hasFetchEvidence, sdkPrefix, existingPaths }));
`;

function probeScopedWritePreflightLocal(
  root: string,
  runId: string | undefined,
  writePaths: string[],
): { driverClasses: Record<string, string>; workspaceLayout?: ParallelWorkspaceLayout } {
  const driverClasses: Record<string, string> = {};
  try {
    const platDir = path.join(root, '.drvport', 'platforms');
    if (fs.existsSync(platDir)) {
      for (const f of fs.readdirSync(platDir)) {
        if (!f.endsWith('.json')) continue;
        try {
          const pj = JSON.parse(fs.readFileSync(path.join(platDir, f), 'utf8')) as {
            evidence?: { nativeSurvey?: { masterData?: Record<string, { class?: unknown }> } };
          };
          const md = pj?.evidence?.nativeSurvey?.masterData;
          if (md && typeof md === 'object') {
            for (const [k, v] of Object.entries(md)) {
              if (v && typeof v.class === 'string') driverClasses[k.toLowerCase()] = v.class;
            }
          }
        } catch {}
      }
    }
  } catch {}
  try {
    const inv = path.join(root, '.drvport', 'native-inventory.json');
    if (fs.existsSync(inv)) {
      const ij = JSON.parse(fs.readFileSync(inv, 'utf8')) as {
        drivers?: Array<Record<string, unknown>>;
        units?: Array<Record<string, unknown>>;
      };
      const rows = Array.isArray(ij?.drivers) ? ij.drivers : Array.isArray(ij?.units) ? ij.units : [];
      for (const r of rows) {
        const name = String(r?.driver ?? r?.name ?? r?.id ?? '').trim().toLowerCase();
        const cls = r?.class ?? r?.category;
        if (name && typeof cls === 'string') driverClasses[name] = cls;
      }
    }
  } catch {}

  let hasFetchEvidence = false;
  let sdkPrefix: string | undefined;
  const resolveRelCandidate = (v: unknown, keyName: string): string | undefined => {
    if (typeof v !== 'string' || !v.trim()) return undefined;
    let rel = path.isAbsolute(v) ? path.relative(root, v) : v;
    if (rel.startsWith('..') && path.isAbsolute(v)) {
      try {
        rel = path.relative(fs.realpathSync(root), fs.realpathSync(v));
      } catch {}
    }
    rel = rel.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
    if (!rel || rel === '.' || rel.startsWith('..')) return undefined;
    if (keyName === 'bsp_root' && /(?:^|\/)bsp$/i.test(rel)) {
      rel = rel.replace(/(?:^|\/)bsp$/i, '').replace(/\/+$/, '');
    }
    return rel && fs.existsSync(path.join(root, rel)) ? rel : undefined;
  };
  const descendNestedSdkRoot = (baseRel: string): string => {
    if (fs.existsSync(path.join(root, baseRel, 'bsp'))) return baseRel;
    for (const sub of ['luban/luban-lite', 'sdk/luban/luban-lite', 'sdk', 'vendor']) {
      const cand = path.posix.join(baseRel, sub);
      if (fs.existsSync(path.join(root, cand, 'bsp'))) return cand;
    }
    const stack: Array<{ rel: string; depth: number }> = [{ rel: baseRel, depth: 0 }];
    while (stack.length > 0) {
      const { rel, depth } = stack.pop()!;
      if (depth >= 2) continue;
      let entries: fs.Dirent[];
      try { entries = fs.readdirSync(path.join(root, rel), { withFileTypes: true }); } catch { continue; }
      for (const e of entries) {
        if (!e.isDirectory() || e.name === '.git' || e.name === 'output' || e.name === 'node_modules') continue;
        const childRel = path.posix.join(rel, e.name);
        const childAbs = path.join(root, childRel);
        if (
          fs.existsSync(path.join(childAbs, 'bsp')) &&
          (fs.existsSync(path.join(childAbs, 'target')) || fs.existsSync(path.join(childAbs, 'SConstruct')))
        ) {
          return childRel;
        }
        stack.push({ rel: childRel, depth: depth + 1 });
      }
    }
    return baseRel;
  };
  const fetchCandidates = [path.join(root, '.drvport', 'evidence', 'fetch.json')];
  if (runId) {
    fetchCandidates.push(path.join(root, '.hm2b', 'runs', String(runId), 'evidence', 'fetch.json'));
  }
  for (const fc of fetchCandidates) {
    if (!fs.existsSync(fc)) continue;
    hasFetchEvidence = true;
    try {
      const fj = JSON.parse(fs.readFileSync(fc, 'utf8')) as Record<string, unknown>;
      const facts = fj?.facts && typeof fj.facts === 'object' ? (fj.facts as Record<string, unknown>) : fj;
      for (const k of ['repo_dir', 'sdk_root', 'SDK_ROOT', 'vendor_root', 'compile_root', 'bsp_root', 'vendor_dir', 'sdk_dir']) {
        const rel = resolveRelCandidate(facts[k], k);
        if (rel) {
          sdkPrefix = descendNestedSdkRoot(rel);
          break;
        }
      }
      if (sdkPrefix) break;
    } catch {}
  }
  if (!sdkPrefix) {
    const probePath = path.join(root, '.drvport', 'fetch-probe.json');
    if (fs.existsSync(probePath)) {
      hasFetchEvidence = true;
      try {
        const pj = JSON.parse(fs.readFileSync(probePath, 'utf8')) as Record<string, unknown>;
        for (const k of ['SDK_ROOT', 'sdk_root', 'repo_dir']) {
          const rel = resolveRelCandidate(pj[k], k);
          if (rel) {
            sdkPrefix = descendNestedSdkRoot(rel);
            break;
          }
        }
      } catch {}
    }
  }
  if (!sdkPrefix && !fs.existsSync(path.join(root, 'bsp'))) {
    const codeDir = path.join(root, 'code');
    try {
      if (fs.existsSync(codeDir)) {
        for (const e of fs.readdirSync(codeDir, { withFileTypes: true })) {
          if (!e.isDirectory()) continue;
          const cand = descendNestedSdkRoot(`code/${e.name}`);
          if (fs.existsSync(path.join(root, cand, 'bsp'))) {
            sdkPrefix = cand;
            break;
          }
        }
      }
    } catch {}
    if (!sdkPrefix) {
      for (const cand of ['code/sdk', 'sdk', 'vendor']) {
        if (fs.existsSync(path.join(root, cand, 'bsp'))) {
          sdkPrefix = cand;
          break;
        }
      }
    }
  }

  const existingPaths = new Set<string>();
  const checked = new Set<string>();
  for (const raw of writePaths.slice(0, 128)) {
    const p = raw.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
    const parent = path.posix.dirname(p);
    for (const item of [p, parent]) {
      if (!item || item === '.' || checked.has(item)) continue;
      checked.add(item);
      try {
        if (fs.existsSync(path.join(root, item))) existingPaths.add(item);
      } catch {}
    }
  }

  return {
    driverClasses,
    ...(hasFetchEvidence || sdkPrefix
      ? { workspaceLayout: { sdkPrefix, hasFetchEvidence, existingPaths } }
      : {}),
  };
}

async function loadScopedWritePreflightFromTarget(
  target: DrvportExecutionTarget,
  runId: string | undefined,
  writePaths: string[],
  signal?: AbortSignal,
): Promise<{ driverClasses: Record<string, string>; workspaceLayout?: ParallelWorkspaceLayout }> {
  if (target.mode === 'local') {
    return probeScopedWritePreflightLocal(target.linuxWorkdir, runId, writePaths);
  }
  const res = await execArgvInTarget(target, ['node', '-e', SCOPED_WRITE_PREFLIGHT_SCRIPT], {
    input: JSON.stringify({ runId: runId ?? null, paths: writePaths.slice(0, 128) }),
    timeoutMs: 5_000,
    signal,
  });
  if (res.exitCode !== 0 || !res.stdout.trim()) return { driverClasses: {} };
  const parsed = parseJsonLine(res.stdout) as {
    driverClasses?: Record<string, unknown>;
    hasFetchEvidence?: boolean;
    sdkPrefix?: string | null;
    existingPaths?: unknown[];
  } | null;
  if (!parsed) return { driverClasses: {} };
  try {
    const driverClasses: Record<string, string> = {};
    if (parsed.driverClasses && typeof parsed.driverClasses === 'object') {
      for (const [k, v] of Object.entries(parsed.driverClasses)) {
        if (typeof v === 'string') driverClasses[k.toLowerCase()] = v;
      }
    }
    const existingPaths = new Set<string>(
      Array.isArray(parsed.existingPaths)
        ? parsed.existingPaths.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
        : [],
    );
    const hasLayout = Boolean(parsed.hasFetchEvidence || parsed.sdkPrefix);
    return {
      driverClasses,
      ...(hasLayout
        ? {
            workspaceLayout: {
              sdkPrefix: typeof parsed.sdkPrefix === 'string' && parsed.sdkPrefix ? parsed.sdkPrefix : undefined,
              hasFetchEvidence: parsed.hasFetchEvidence === true,
              existingPaths,
            },
          }
        : {}),
    };
  } catch {
    return { driverClasses: {} };
  }
}

interface PersistedParallelSettingsStore {
  schema: 'dsh.drvport.parallel-settings/v1';
  updatedAt: string;
  global?: ParallelSessionSettings;
  workspaces: Record<string, ParallelSessionSettings>;
  sessions: Record<string, ParallelSessionSettings>;
}

const MAX_PERSISTED_SETTING_ENTRIES = 50;

export function getParallelSettingsFilePath(): string {
  const dshHome = process.env.DSH_HOME?.trim();
  const base = dshHome
    ? path.join(path.resolve(expandHome(dshHome)), 'deveco-device')
    : path.join(os.homedir(), '.dsh', 'deveco-device');
  return path.join(base, 'parallel-settings.json');
}

function normalizeWorkspaceSettingKey(workspaceDir?: string): string | null {
  const raw = workspaceDir?.trim();
  if (!raw) return null;
  const resolved = path.resolve(raw);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function sanitizePersistedSettings(raw: unknown): ParallelSessionSettings | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.enabled !== 'boolean') return null;
  return {
    enabled: obj.enabled,
    maxConcurrency: clampConcurrency(obj.maxConcurrency, DEFAULT_CONCURRENCY),
    timeoutSec: clampTimeoutSec(obj.timeoutSec, DEFAULT_TIMEOUT_SEC),
  };
}

export function loadPersistedParallelSettings(): PersistedParallelSettingsStore {
  const empty: PersistedParallelSettingsStore = {
    schema: 'dsh.drvport.parallel-settings/v1',
    updatedAt: '',
    workspaces: {},
    sessions: {},
  };
  const file = getParallelSettingsFilePath();
  if (!fs.existsSync(file)) return empty;
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return empty;
    const workspaces: Record<string, ParallelSessionSettings> = {};
    if (parsed.workspaces && typeof parsed.workspaces === 'object' && !Array.isArray(parsed.workspaces)) {
      for (const [k, v] of Object.entries(parsed.workspaces as Record<string, unknown>)) {
        const clean = sanitizePersistedSettings(v);
        if (clean) workspaces[k] = clean;
      }
    }
    const sessions: Record<string, ParallelSessionSettings> = {};
    if (parsed.sessions && typeof parsed.sessions === 'object' && !Array.isArray(parsed.sessions)) {
      for (const [k, v] of Object.entries(parsed.sessions as Record<string, unknown>)) {
        const clean = sanitizePersistedSettings(v);
        if (clean) sessions[k] = clean;
      }
    }
    const global = sanitizePersistedSettings(parsed.global) ?? undefined;
    return {
      schema: 'dsh.drvport.parallel-settings/v1',
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : '',
      ...(global ? { global } : {}),
      workspaces,
      sessions,
    };
  } catch {
    return empty;
  }
}

function pruneRecord<T>(rec: Record<string, T>, max: number): Record<string, T> {
  const keys = Object.keys(rec);
  if (keys.length <= max) return rec;
  const trimmed: Record<string, T> = {};
  for (const k of keys.slice(keys.length - max)) {
    trimmed[k] = rec[k];
  }
  return trimmed;
}

function savePersistedParallelSettings(
  sessionId: string | undefined,
  settings: ParallelSessionSettings,
  workspaceDir?: string,
): void {
  try {
    const file = getParallelSettingsFilePath();
    const store = loadPersistedParallelSettings();
    const sid = sessionId?.trim();
    const wsKey = normalizeWorkspaceSettingKey(workspaceDir);
    if (sid) {
      delete store.sessions[sid];
      store.sessions[sid] = { ...settings };
      store.sessions = pruneRecord(store.sessions, MAX_PERSISTED_SETTING_ENTRIES);
    } else {
      store.global = { ...settings };
    }
    if (wsKey) {
      delete store.workspaces[wsKey];
      store.workspaces[wsKey] = { ...settings };
      store.workspaces = pruneRecord(store.workspaces, MAX_PERSISTED_SETTING_ENTRIES);
    }
    store.updatedAt = new Date().toISOString();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp.${process.pid}.${Date.now()}`;
    fs.writeFileSync(tmp, `${JSON.stringify(store, null, 2)}\n`, 'utf8');
    fs.renameSync(tmp, file);
  } catch {
    // Settings persistence is best-effort and must never fail command execution
  }
}

export interface PersistedManagedWorker {
  childId: string;
  parentSessionId: string;
  shardId: string;
  agentName?: string;
  stepId: string;
  runId?: string;
  mode: ParallelWorkerMode;
  recordedAt: string;
}

interface PersistedManagedWorkersStore {
  schema: 'dsh.drvport.managed-workers/v1';
  updatedAt: string;
  workers: Record<string, PersistedManagedWorker>;
}

const MAX_PERSISTED_WORKERS = 500;
const MAX_PERSISTED_WORKER_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const ORPHAN_READ_OPS = new Set(['read', 'list', 'glob', 'grep']);

export function getManagedWorkersFilePath(): string {
  return path.join(path.dirname(getParallelSettingsFilePath()), 'managed-workers.json');
}

function loadPersistedManagedWorkers(): Record<string, PersistedManagedWorker> {
  const file = getManagedWorkersFilePath();
  if (!fs.existsSync(file)) return {};
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || !parsed.workers || typeof parsed.workers !== 'object') {
      return {};
    }
    const cutoff = Date.now() - MAX_PERSISTED_WORKER_AGE_MS;
    const out: Record<string, PersistedManagedWorker> = {};
    for (const [id, raw] of Object.entries(parsed.workers as Record<string, unknown>)) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
      const r = raw as Record<string, unknown>;
      if (
        typeof r.childId !== 'string' ||
        typeof r.parentSessionId !== 'string' ||
        typeof r.shardId !== 'string' ||
        typeof r.stepId !== 'string' ||
        (r.mode !== 'readonly' && r.mode !== 'scoped_write') ||
        typeof r.recordedAt !== 'string'
      ) {
        continue;
      }
      const ts = Date.parse(r.recordedAt);
      if (Number.isFinite(ts) && ts < cutoff) continue;
      out[id] = {
        childId: r.childId,
        parentSessionId: r.parentSessionId,
        shardId: r.shardId,
        ...(typeof r.agentName === 'string' && r.agentName.trim() ? { agentName: r.agentName.trim() } : {}),
        stepId: r.stepId,
        ...(typeof r.runId === 'string' && r.runId.trim() ? { runId: r.runId.trim() } : {}),
        mode: r.mode,
        recordedAt: r.recordedAt,
      };
    }
    return out;
  } catch {
    return {};
  }
}

function savePersistedManagedWorkers(workers: Record<string, PersistedManagedWorker>): void {
  try {
    const file = getManagedWorkersFilePath();
    const pruned = pruneRecord(workers, MAX_PERSISTED_WORKERS);
    const store: PersistedManagedWorkersStore = {
      schema: 'dsh.drvport.managed-workers/v1',
      updatedAt: new Date().toISOString(),
      workers: pruned,
    };
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp.${process.pid}.${Date.now()}`;
    fs.writeFileSync(tmp, `${JSON.stringify(store, null, 2)}\n`, 'utf8');
    fs.renameSync(tmp, file);
  } catch {
    // Best-effort persistence: never break active dispatch
  }
}

function extractSendMessageTargets(toolInput: unknown): string[] {
  if (!toolInput || typeof toolInput !== 'object') return [];
  const obj = toolInput as Record<string, unknown>;
  const targets: string[] = [];
  for (const key of ['agent', 'target', 'recipient', 'name', 'to', 'childId', 'child_id', 'sessionId', 'session_id']) {
    const v = obj[key];
    if (typeof v === 'string' && v.trim()) {
      targets.push(v.trim());
    }
  }
  return [...new Set(targets)];
}

/** Only local providers support reserved identities and the host-side worker guard. */
export function resolveSubagentProvider(subagents: SubagentRuntime): SubagentProvider | undefined {
  for (const name of ['in-process', 'spawn-in-process', 'local', 'spawn', 'default', 'fork']) {
    const provider = subagents.getProvider?.(name);
    if (provider?.continuable && provider.capabilities?.depthLimit) return provider;
  }
  return undefined;
}

interface ParallelRunParams {
  ctx: Context;
  parentAgent: Agent;
  target: DrvportExecutionTarget;
  plan: ParallelWavePlan;
  signal?: AbortSignal;
}

function disposeWorker(worker: ActiveWorkerRecord): Promise<void> | undefined {
  const activation = worker.activation;
  if (!activation) return undefined;
  return worker.disposal ??= Promise.resolve().then(() => activation.dispose()).catch((error: unknown) => {
    worker.status = 'failed';
    worker.warnings.push(`子代理释放失败：${error instanceof Error ? error.message : String(error)}`);
  });
}

function cancelWorker(worker: ActiveWorkerRecord, reason: NonNullable<ActiveWorkerRecord['cancelReason']>): void {
  if (worker.cancelReason || (worker.status !== 'running' && worker.status !== 'queued')) return;
  worker.cancelReason = reason;
  worker.abortController.abort();
  void disposeWorker(worker);
}

export class DrvportParallelManager {
  private readonly runs = new Map<string, { controller: AbortController; done: Promise<ParallelWaveResult> }>();
  private resetting?: Promise<void>;
  private readonly sessionSettings = new Map<string, ParallelSessionSettings>();
  private readonly activeByChildId = new Map<string, ActiveWorkerRecord>();
  private readonly wavesByParent = new Map<string, WaveRecord[]>();
  private readonly listeners = new Set<ChangeListener>();
  private persistedWorkers?: Record<string, PersistedManagedWorker>;
  private persistedWorkersPath?: string;

  private getPersistedWorkers(): Record<string, PersistedManagedWorker> {
    const file = getManagedWorkersFilePath();
    if (!this.persistedWorkers || this.persistedWorkersPath !== file) {
      this.persistedWorkers = loadPersistedManagedWorkers();
      this.persistedWorkersPath = file;
    }
    return this.persistedWorkers;
  }

  private recordPersistedWorker(entry: PersistedManagedWorker): void {
    const workers = this.getPersistedWorkers();
    delete workers[entry.childId];
    workers[entry.childId] = entry;
    this.persistedWorkers = pruneRecord(workers, MAX_PERSISTED_WORKERS);
    savePersistedManagedWorkers(this.persistedWorkers);
  }

  findPersistedWorker(agentId: string | undefined | null): PersistedManagedWorker | undefined {
    if (!agentId) return undefined;
    return this.getPersistedWorkers()[agentId];
  }

  hasManagedWorkersForParent(parentSessionId: string | undefined | null): boolean {
    const sid = parentSessionId?.trim();
    if (!sid) return false;
    if (this.wavesByParent.has(sid)) return true;
    for (const w of Object.values(this.getPersistedWorkers())) {
      if (w.parentSessionId === sid) return true;
    }
    return false;
  }

  /**
   * Block Lead sessions from using DSH native `send_message` to revive historical
   * parallel workers (`agent-N` / `childId`), which would bypass `oh_drvport_parallel`
   * write-scope isolation, `scons` anti-contention, and sidebar telemetry.
   */
  guardSendMessageBypass(
    parentSessionId: string | undefined | null,
    toolName: string,
    toolInput: unknown,
  ): ParallelGuardVerdict {
    if (!parentSessionId || toolName.trim().toLowerCase() !== 'send_message') {
      return { blocked: false };
    }
    const targets = extractSendMessageTargets(toolInput);
    if (targets.length === 0) return { blocked: false };
    const sid = parentSessionId.trim();
    const allPersisted = Object.values(this.getPersistedWorkers());
    const persistedList = allPersisted.filter((w) => w.parentSessionId === sid);
    const hasOwnHistory = this.wavesByParent.has(sid) || persistedList.length > 0;

    for (const target of targets) {
      const targetLower = target.toLowerCase();
      const matchedLive = [...this.activeByChildId.values()].find(
        (w) =>
          w.parentSessionId === sid &&
          (w.childSessionId === target ||
            w.activation?.name?.toLowerCase() === targetLower),
      );
      const matchedPersistedGlobalId = allPersisted.find((w) => w.childId === target);
      const matchedPersisted = persistedList.find(
        (w) => w.childId === target || w.agentName?.toLowerCase() === targetLower,
      );
      const matchesCatalogAgent = hasOwnHistory && /^agent-\d+$/i.test(target);

      if (matchedLive || matchedPersistedGlobalId || matchedPersisted || matchesCatalogAgent) {
        return {
          blocked: true,
          code: 'PARALLEL_BYPASS_FORBIDDEN',
          reason:
            '严禁在 drvport 流水线中通过 send_message 直接续接或指挥历史并发分片（会绕过 oh_drvport_parallel 写域隔离、防 scons 互踩护栏与侧边栏监控）。请重新调用 oh_drvport_parallel(action="run", ...) 派发新波次；若分片已部分落盘，可在 task 中说明先核对既有文件再补齐。',
        };
      }
    }
    return { blocked: false };
  }

  onChange(listener: ChangeListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emitChange(sessionId: string, reason: string): void {
    for (const listener of this.listeners) {
      try {
        listener(sessionId, reason);
      } catch {
        // non-fatal
      }
    }
  }

  private defaultSettings(): ParallelSessionSettings {
    const cfg = getActiveConfig();
    return {
      enabled: cfg.enableParallelSubagents === true,
      maxConcurrency: clampConcurrency(cfg.parallelMaxConcurrency, DEFAULT_CONCURRENCY),
      timeoutSec: clampTimeoutSec(cfg.parallelTimeoutSec, DEFAULT_TIMEOUT_SEC),
    };
  }

  getSettings(sessionId?: string, workspaceDir?: string): ParallelSessionSettings {
    const key = sessionId?.trim() || '__global__';
    const inMemorySession = sessionId?.trim() ? this.sessionSettings.get(key) : undefined;
    if (inMemorySession) return { ...inMemorySession };

    const persisted = loadPersistedParallelSettings();
    const sid = sessionId?.trim();
    const wsKey = normalizeWorkspaceSettingKey(workspaceDir ?? getActiveConfig().projectDir);
    const restoredScoped =
      (sid ? persisted.sessions[sid] : undefined) ??
      (wsKey ? persisted.workspaces[wsKey] : undefined);
    if (restoredScoped) {
      return { ...restoredScoped };
    }
    const inMemoryGlobal = this.sessionSettings.get('__global__');
    if (inMemoryGlobal) return { ...inMemoryGlobal };
    if (persisted.global) return { ...persisted.global };
    return this.defaultSettings();
  }

  updateSettings(
    sessionId: string | undefined,
    patch: Partial<ParallelSessionSettings>,
    workspaceDir?: string,
  ): ParallelSessionSettings {
    const key = sessionId?.trim() || '__global__';
    const effectiveWs = workspaceDir ?? getActiveConfig().projectDir;
    const cur = this.getSettings(sessionId, effectiveWs);
    const next: ParallelSessionSettings = {
      enabled: typeof patch.enabled === 'boolean' ? patch.enabled : cur.enabled,
      maxConcurrency:
        patch.maxConcurrency !== undefined ? clampConcurrency(patch.maxConcurrency, cur.maxConcurrency) : cur.maxConcurrency,
      timeoutSec:
        patch.timeoutSec !== undefined ? clampTimeoutSec(patch.timeoutSec, cur.timeoutSec) : cur.timeoutSec,
    };
    this.sessionSettings.set(key, next);
    savePersistedParallelSettings(sessionId, next, effectiveWs);
    this.emitChange(sessionId || '', 'parallel-config-updated');
    return next;
  }

  /**
   * Check whether an agent ID belongs to a currently active parallel drvport worker.
   */
  isManagedWorker(agentId: string | undefined | null): boolean {
    if (!agentId) return false;
    return this.activeByChildId.has(agentId);
  }

  /**
   * Check whether an agent ID belongs to an active OR previously persisted parallel drvport worker.
   * Ensures revived post-wave / post-restart workers cannot bypass guardrails.
   */
  isKnownWorker(agentId: string | undefined | null): boolean {
    if (!agentId) return false;
    return this.activeByChildId.has(agentId) || Boolean(this.findPersistedWorker(agentId));
  }

  /**
   * Enforce runtime `tools/pre-execute` isolation for a managed parallel worker.
   * - Active wave workers are enforced against their live `writePaths` scope.
   * - Revived post-wave / post-restart orphan workers are locked down to read-only inspection
   *   so they cannot execute `cua_run_code`, Shell, `scons`, or uncoordinated writes.
   */
  guardWorkerToolCall(
    agentId: string | undefined | null,
    toolName: string,
    toolInput: unknown,
  ): ParallelGuardVerdict {
    if (!agentId) return { blocked: false };
    const worker = this.activeByChildId.get(agentId);
    if (!worker) {
      const orphan = this.findPersistedWorker(agentId);
      if (!orphan) return { blocked: false };
      const name = toolName.trim().toLowerCase();
      if (WORKER_READ_TOOLS.has(name)) return { blocked: false };
      if (name === 'oh_wsl_fs' && toolInput && typeof toolInput === 'object') {
        const op = (toolInput as Record<string, unknown>).op;
        if (typeof op === 'string' && ORPHAN_READ_OPS.has(op)) return { blocked: false };
      }
      return {
        blocked: true,
        code: 'PARALLEL_ORPHAN_WORKER',
        reason: `该分片（${orphan.shardId}）属于已结束或重启前的旧并发波次，已脱离 oh_drvport_parallel 调度与写域护栏；禁止继续写入或执行 Shell / cua_run_code。请立即结束当前回复，交由主控通过 oh_drvport_parallel 重新派发。`,
      };
    }

    const verdict = checkWorkerTool(worker, toolName, toolInput);
    const info = summarizeWorkerToolCall(
      toolName,
      toolInput,
      verdict.blocked ? undefined : verdict.relativePath,
    );
    worker.toolCalls += 1;
    worker.lastAction = verdict.blocked ? `拦截: ${info.summary}` : info.summary;
    if (info.path) worker.lastFile = info.path;
    worker.activities.push({
      time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
      tool: toolName,
      summary: info.summary,
      ...(info.path ? { path: info.path } : {}),
      ...(verdict.blocked ? { denied: true } : {}),
    });
    if (worker.activities.length > MAX_WORKER_ACTIVITIES) {
      worker.activities.splice(0, worker.activities.length - MAX_WORKER_ACTIVITIES);
    }

    if (verdict.blocked) {
      worker.guardDenials += 1;
      worker.lastDenialReason = verdict.reason;
      worker.lastTelemetryEmitAt = Date.now();
      this.emitChange(worker.parentSessionId, `worker-guard-denied:${worker.shardId}`);
    } else {
      const prevPhase = worker.phase;
      worker.phase = inferWorkerPhase(worker.phase, worker.stepId, toolName, info);
      const now = Date.now();
      if (worker.phase !== prevPhase || now - worker.lastTelemetryEmitAt >= TELEMETRY_EMIT_THROTTLE_MS) {
        worker.lastTelemetryEmitAt = now;
        this.emitChange(worker.parentSessionId, `worker-activity:${worker.shardId}`);
      }
    }
    return verdict;
  }

  /**
   * Record a confirmed successful file write/edit by a managed parallel worker.
   * Called strictly AFTER `oh_wsl_fs` returns `ok: true` so failed writes never inflate `editedFiles`.
   */
  recordWorkerFileWrite(agentId: string | undefined | null, op: 'write' | 'edit', relativePath: string): void {
    if (!agentId) return;
    const worker = this.activeByChildId.get(agentId);
    if (!worker) return;
    const norm = relativePath.replace(/\\/g, '/').replace(/^\.\//, '');
    if (!norm) return;
    worker.editedFiles.add(norm);
    worker.phase = 'rewriting';
    worker.lastFile = norm;
    worker.lastAction = `${op} ✓ ${norm}`;
    worker.lastTelemetryEmitAt = Date.now();
    this.emitChange(worker.parentSessionId, `worker-write:${worker.shardId}`);
  }

  /** Record a failed file write/edit attempt without adding the path to `editedFiles`. */
  recordWorkerFileWriteFailure(
    agentId: string | undefined | null,
    op: 'write' | 'edit',
    relativePath: string,
    error: string,
  ): void {
    if (!agentId) return;
    const worker = this.activeByChildId.get(agentId);
    if (!worker) return;
    const norm = relativePath.replace(/\\/g, '/').replace(/^\.\//, '');
    const shortErr = error.split(/\r?\n/)[0].slice(0, 80);
    worker.lastAction = `${op} ✗ ${norm} (${shortErr})`;
    worker.activities.push({
      time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
      tool: 'oh_wsl_fs',
      summary: `${op} 失败 ${norm}: ${shortErr}`,
      path: norm,
      denied: true,
    });
    if (worker.activities.length > MAX_WORKER_ACTIVITIES) {
      worker.activities.splice(0, worker.activities.length - MAX_WORKER_ACTIVITIES);
    }
    worker.lastTelemetryEmitAt = Date.now();
    this.emitChange(worker.parentSessionId, `worker-write-failed:${worker.shardId}`);
  }

  /** Bind the file helper to the exact execution target captured before dispatch. */
  workerFileAccess(agentId: string | undefined, args: unknown) {
    const worker = agentId && this.activeByChildId.get(agentId);
    if (!worker) return undefined;
    const decision = checkWorkerTool(worker, 'oh_wsl_fs', args);
    if (decision.blocked) throw new Error(decision.reason);
    return { target: worker.target, relativePath: decision.relativePath };
  }

  /**
   * Execute a validated intra-step parallel wave using DSH `ctx.subagents`.
   */
  runWave(params: ParallelRunParams): Promise<ParallelWaveResult> {
    const { plan } = params;
    const session = String(params.parentAgent.id ?? '').trim();
    const waveId = `wave-${crypto.randomUUID()}`;
    const reject = (error: string): ParallelWaveResult => ({
      ok: false, error, waveId, stepId: plan.stepId, mode: plan.mode, total: plan.shards?.length ?? 0,
      concurrency: 0, completed: 0, failed: 0, blocked: 0, aborted: 0, timedOut: 0,
      totalGuardDenials: 0, auditWarnings: [], workers: [],
    });
    if (!session || this.isManagedWorker(session)) return Promise.resolve(reject('仅主控会话可派发分片。'));
    if (this.resetting || this.runs.has(session)) return Promise.resolve(reject('当前会话正在派发或收尾，请等待已有波次结束。'));

    // Reserve before the asynchronous status probe. Reset also owns pending dispatches.
    const controller = new AbortController();
    const signal = params.signal ? AbortSignal.any([params.signal, controller.signal]) : controller.signal;
    const done = Promise.resolve()
      .then(() => this.executeWave({ ...params, signal }, session, waveId, reject))
      .finally(() => { this.runs.delete(session); });
    this.runs.set(session, { controller, done });
    return done;
  }

  private async executeWave(
    params: ParallelRunParams & { signal: AbortSignal },
    parentSessionId: string,
    waveId: string,
    reject: (error: string) => ParallelWaveResult,
  ): Promise<ParallelWaveResult> {
    const { ctx, parentAgent, target, plan, signal } = params;
    if (signal.aborted) return reject('派发已取消。');
    const validation = validateParallelPlan(plan, target);
    if (!validation.ok) return reject(`并发分片方案校验未通过：\n- ${validation.errors.join('\n- ')}`);
    if (!this.getSettings(parentSessionId, target.hostWorkspaceDir).enabled) return reject('当前会话已关闭并发，请串行执行。');

    const status = await queryRunStatus(target, parentSessionId, signal).catch(() => null);
    if (signal.aborted) return reject('派发已取消。');
    if (!isActiveStatus(status) || status.sessionId !== parentSessionId || status.stepId !== plan.stepId.trim()) {
      return reject('当前父会话没有匹配的活动步骤，请用 /hm2b-status 核对会话、运行状态和 step_id。');
    }
    if (plan.mode === 'scoped_write') {
      const allDeclaredPaths = validation.normalizedShards.flatMap((s) => s.writePaths);
      const preflight = await loadScopedWritePreflightFromTarget(target, status.runId, allDeclaredPaths, signal).catch(
        () => ({ driverClasses: {} as Record<string, string>, workspaceLayout: undefined }),
      );
      if (signal.aborted) return reject('派发已取消。');
      const hasClasses = Object.keys(preflight.driverClasses).length > 0;
      if (hasClasses || preflight.workspaceLayout) {
        const deepCheck = validateParallelPlan(
          plan,
          target,
          hasClasses ? preflight.driverClasses : undefined,
          preflight.workspaceLayout,
        );
        if (!deepCheck.ok) {
          return reject(`并发分片方案校验未通过：\n- ${deepCheck.errors.join('\n- ')}`);
        }
      }
    }
    const settings = this.getSettings(parentSessionId, target.hostWorkspaceDir);
    if (!settings.enabled) return reject('当前会话已关闭并发，请串行执行。');
    const subagents = readService<SubagentRuntime>(ctx, 'subagents');
    if (!subagents || typeof subagents.startActivation !== 'function') {
      return reject('DSH 未挂载子代理服务，请串行执行。');
    }
    const provider = resolveSubagentProvider(subagents);
    if (!provider) return reject('没有支持预留子会话和深度限制的本地 Provider，请串行执行。');

    // DSH uses an absolute depth cap. Zero disables even direct children.
    const maxDepth = subagents.resolveMaxDepth?.();
    if (!maxDepth || !Number.isSafeInteger(maxDepth) || maxDepth < 1) return reject('宿主未允许委派子代理，请串行执行。');

    const hostLimit = typeof subagents.maxActiveSubagents === 'number' && subagents.maxActiveSubagents > 0
      ? subagents.maxActiveSubagents
      : MAX_CONCURRENCY;
    const requestedConcurrency = clampConcurrency(plan.maxConcurrency ?? settings.maxConcurrency, settings.maxConcurrency);
    const effectiveConcurrency = Math.max(
      1,
      Math.min(requestedConcurrency, settings.maxConcurrency, hostLimit, validation.normalizedShards.length),
    );
    const timeoutSec = clampTimeoutSec(plan.timeoutSec ?? settings.timeoutSec, settings.timeoutSec);

    const now = Date.now();
    const workers: ActiveWorkerRecord[] = validation.normalizedShards.map((shard) => ({
      waveId,
      parentSessionId,
      stepId: plan.stepId.trim(),
      mode: plan.mode,
      shardId: shard.shardId,
      label: shard.label,
      drivers: shard.drivers,
      writePaths: shard.writePaths,
      target,
      status: 'queued',
      phase: 'queued',
      startedAt: now,
      toolCalls: 0,
      editedFiles: new Set<string>(),
      activities: [],
      lastTelemetryEmitAt: 0,
      guardDenials: 0,
      changedFiles: [],
      handoffNotes: [],
      blockers: [],
      warnings: [],
      abortController: new AbortController(),
    }));

    const wave: WaveRecord = {
      waveId,
      runId: status.runId,
      parentSessionId,
      stepId: plan.stepId.trim(),
      mode: plan.mode,
      startedAt: now,
      concurrency: effectiveConcurrency,
      workers,
      auditWarnings: [],
    };
    this.recordWave(parentSessionId, wave);
    this.emitChange(parentSessionId, `wave-started:${waveId}`);

    const onParentAbort = () => {
      for (const worker of workers) cancelWorker(worker, 'parent_abort');
    };
    if (signal.aborted) onParentAbort();
    else signal.addEventListener('abort', onParentAbort, { once: true });

    let nextIndex = 0;

    const runSingleWorker = async (index: number): Promise<void> => {
      const worker = workers[index];
      const shard = validation.normalizedShards[index];
      if (worker.abortController.signal.aborted) {
        worker.status = 'aborted';
        worker.finishedAt = Date.now();
        // Never started: do not charge queued wait time as this shard's duration.
        worker.startedAt = worker.finishedAt;
        worker.error = worker.cancelReason === 'user' ? '已由用户手动中止' : '父任务已取消';
        this.emitChange(parentSessionId, `worker-aborted:${worker.shardId}`);
        return;
      }

      worker.status = 'running';
      worker.phase = 'reading';
      worker.startedAt = Date.now();
      this.emitChange(parentSessionId, `worker-running:${worker.shardId}`);

      let timer: ReturnType<typeof setTimeout> | undefined;
      if (timeoutSec > 0) {
        const scheduleTimeout = (remainingMs: number) => {
          const chunk = Math.min(remainingMs, MAX_NODE_TIMEOUT_MS);
          timer = setTimeout(() => {
            if (remainingMs > MAX_NODE_TIMEOUT_MS) {
              scheduleTimeout(remainingMs - chunk);
            } else {
              cancelWorker(worker, 'timeout');
            }
          }, chunk);
          timer.unref?.();
        };
        scheduleTimeout(timeoutSec * 1000);
      }

      // A local provider honors the reserved identity, even on the very first tool call.
      const childId = crypto.randomUUID() as SessionId;
      worker.childSessionId = childId;
      this.activeByChildId.set(childId, worker);
      this.recordPersistedWorker({
        childId,
        parentSessionId,
        shardId: worker.shardId,
        stepId: wave.stepId,
        ...(wave.runId ? { runId: wave.runId } : {}),
        mode: wave.mode,
        recordedAt: new Date().toISOString(),
      });
      try {
        const structured = provider.capabilities.outputSchema;
        const promptText = buildWorkerPrompt({ stepId: wave.stepId, mode: wave.mode, shard, target, structured });
        const activation = await subagents.startActivation({
          provider: provider.name,
          label: shard.label,
          // DSH allocates a unique catalog name across retries and normalized shard IDs.
          childId,
          parent: parentAgent,
          prompt: [{ type: 'text', text: promptText }],
          signal: worker.abortController.signal,
          delivery: 'caller',
          maxDepth,
          ...(structured ? { outputSchema: WORKER_OUTPUT_JSON_SCHEMA } : {}),
        });
        worker.activation = activation;
        if (activation.childId !== childId) throw new Error('子会话 ID 与预留值不一致，派发已中止。');
        if (activation.name) {
          this.recordPersistedWorker({
            childId,
            parentSessionId,
            shardId: worker.shardId,
            agentName: activation.name,
            stepId: wave.stepId,
            ...(wave.runId ? { runId: wave.runId } : {}),
            mode: wave.mode,
            recordedAt: new Date().toISOString(),
          });
        }
        // Cancellation can race the publication of a child. Its signal only covers startup.
        if (worker.cancelReason) void disposeWorker(worker);
        this.emitChange(parentSessionId, `worker-published:${worker.shardId}`);
        const result = await activation.result;
        if (worker.cancelReason) return;
        if (result.stopReason !== 'completed') {
          worker.status = result.stopReason === 'aborted' ? 'aborted' : 'failed';
          worker.error = result.diagnostic || `子代理异常结束（${result.stopReason}）`;
          return;
        }
        const parsed = parseWorkerOutput(result, worker.shardId);
        Object.assign(worker, parsed);
        const distro = target.mode === 'wsl' ? target.distro : undefined;
        const scopes = worker.writePaths.map(p => scopeKey(p, target));
        const actualEdited = [...worker.editedFiles];
        const validatedChanged: string[] = [];
        for (const file of worker.changedFiles) {
          const rel = normalizeScopePath(file, target.linuxWorkdir, distro);
          if (rel && !isProtectedPath(rel) && isPathAllowedByScopes(scopeKey(rel, target), scopes)) {
            validatedChanged.push(rel);
            continue;
          }
          // Reconcile benign self-report formatting quirks (e.g. bare filename, backticks, or leading `./`)
          // against authoritative disk-written `worker.editedFiles` (already allowlist-verified).
          const cleaned = file
            .trim()
            .replace(/^[`'"]+|[`'"]+$/g, '')
            .replace(/\\/g, '/')
            .replace(/^\.\//, '')
            .replace(/^\/+/, '');
          const matchedActual =
            !file.includes('..') && cleaned && actualEdited.length > 0
              ? actualEdited.filter((e) => {
                  const ek = scopeKey(e, target);
                  const ck = scopeKey(cleaned, target);
                  return ek === ck || ek.endsWith(`/${ck}`);
                })
              : [];
          if (matchedActual.length === 1) {
            validatedChanged.push(matchedActual[0]);
            worker.warnings.push(`自报路径 "${file}" 已自动归一为实际写入路径 "${matchedActual[0]}"`);
            continue;
          }
          worker.warnings.push(`自报改动文件 "${file}" 超出声明写域，请主控复核`);
          worker.status = 'failed';
        }
        worker.changedFiles = [...new Set([...actualEdited, ...validatedChanged])];
      } catch (err) {
        worker.status = 'failed';
        worker.error = err instanceof Error ? err.message : String(err);
      } finally {
        if (timer !== undefined) clearTimeout(timer);
        await disposeWorker(worker);
        if (worker.cancelReason === 'timeout') {
          worker.status = 'timed_out';
          worker.error = `分片执行超时（>${timeoutSec}s）`;
        } else if (worker.cancelReason) {
          worker.status = 'aborted';
          worker.error = worker.cancelReason === 'user' ? '已由用户手动中止' : '父任务已取消';
        }
        worker.finishedAt = Date.now();
        worker.phase = (worker.status as ParallelWorkerStatus) === 'completed' ? 'done' : 'failed';
        this.activeByChildId.delete(childId);
        worker.activation = undefined;
        worker.disposal = undefined;
        this.emitChange(parentSessionId, `worker-settled:${worker.shardId}`);
      }
    };

    try {
      const pool: Array<Promise<void>> = [];
      for (let slot = 0; slot < effectiveConcurrency; slot += 1) {
        pool.push(
          (async () => {
            while (nextIndex < workers.length) {
              const idx = nextIndex;
              nextIndex += 1;
              await runSingleWorker(idx);
            }
          })(),
        );
      }
      await Promise.all(pool);
    } finally {
      signal?.removeEventListener('abort', onParentAbort);
    }

    // Post-wave anti-cheat check for `scoped_write` waves (Issue 6 `#define ... rt_*` macro alias check)
    if (wave.mode === 'scoped_write') {
      const auditWarnings = await this.runPostWaveAntiCheatAudit(target, workers);
      wave.auditWarnings.push(...auditWarnings);
    }

    const finishedAt = Date.now();
    const outcomes: ParallelWorkerOutcome[] = workers.map((w) => {
      // Authoritative merge: always include real disk-written `w.editedFiles` so timed-out,
      // max-tokens, errored, or malformed-JSON workers never hide dirty files from the Lead agent.
      const mergedChangedFiles = [...new Set([...w.editedFiles, ...w.changedFiles])];
      const warnings = [...w.warnings];
      if (w.status !== 'completed' && w.editedFiles.size > 0) {
        warnings.push(
          `该分片在 ${w.status} 前已在磁盘写入 ${w.editedFiles.size} 个文件（${[...w.editedFiles].join(', ')}），主控须回滚清理或接续完成，避免残留未跟踪脏文件破坏 untouched_proof。`,
        );
      }
      return {
        shardId: w.shardId,
        label: w.label,
        ...(w.childSessionId ? { childSessionId: w.childSessionId } : {}),
        status: w.status,
        drivers: w.drivers,
        writePaths: w.writePaths,
        durationSec: Math.max(0, Math.round(((w.finishedAt ?? finishedAt) - w.startedAt) / 1000)),
        guardDenials: w.guardDenials,
        ...(w.lastDenialReason ? { lastDenialReason: w.lastDenialReason } : {}),
        summary: w.summary || w.error || '',
        changedFiles: mergedChangedFiles,
        handoffNotes: w.handoffNotes,
        blockers: w.blockers,
        ...(w.blockerType ? { blockerType: w.blockerType } : {}),
        ...(w.evidenceDraft !== undefined ? { evidenceDraft: w.evidenceDraft } : {}),
        warnings,
        ...(w.error ? { error: w.error } : {}),
      };
    });

    // Persist per-wave and per-driver duration telemetry under `.hm2b/runs/.hooks/telemetry-<runId>.json`
    // BEFORE emitting wave-finished so a refresh triggered by the event already sees the new durations.
    wave.finishedAt = finishedAt;
    await persistWaveTelemetry(target, wave.runId, wave, outcomes, finishedAt);
    this.emitChange(parentSessionId, `wave-finished:${waveId}`);

    const completed = outcomes.filter((w) => w.status === 'completed').length;
    const blocked = outcomes.filter((w) => w.status === 'blocked').length;
    const failed = outcomes.filter((w) => w.status === 'failed').length;
    const aborted = outcomes.filter((w) => w.status === 'aborted').length;
    const timedOut = outcomes.filter((w) => w.status === 'timed_out').length;
    const totalGuardDenials = outcomes.reduce((acc, w) => acc + w.guardDenials, 0);

    return {
      ok: completed === outcomes.length && !signal.aborted,
      waveId,
      stepId: wave.stepId,
      mode: wave.mode,
      concurrency: effectiveConcurrency,
      total: outcomes.length,
      completed,
      blocked,
      failed,
      aborted,
      timedOut,
      totalGuardDenials,
      auditWarnings: wave.auditWarnings,
      workers: outcomes,
    };
  }

  private async runPostWaveAntiCheatAudit(
    target: DrvportExecutionTarget,
    workers: ActiveWorkerRecord[],
  ): Promise<string[]> {
    // Scan declared scopes only. Never pass untrusted changed_files to the filesystem.
    const paths = [...new Set(workers.filter(w => w.childSessionId).flatMap(w => w.writePaths))];
    if (!paths.length) return [];
    const warnings: string[] = [];
    try {
      const res = await execArgvInTarget(target, ['node', '-e', MACRO_ALIAS_AUDIT_SCRIPT], {
        input: JSON.stringify({ paths: paths.slice(0, 80) }),
        timeoutMs: 10_000,
      });
      if (res.exitCode !== 0 || res.timedOut) throw new Error(res.timedOut ? '超时' : `exit=${res.exitCode}`);
      const parsed = parseJsonLine(res.stdout) as {
        findings: Array<{ file: string; line: number; alias: string; target: string }>;
        incomplete: boolean;
      } | null;
      if (!Array.isArray(parsed?.findings) || typeof parsed.incomplete !== 'boolean') throw new Error('扫描结果无效');
      if (parsed.incomplete || paths.length > 80) warnings.push('反作弊扫描未覆盖全部文件，请主控补充核查。');
      for (const f of parsed.findings) {
        warnings.push(`反作弊告警：${f.file}:${f.line} 发现疑似宏别名 \`#define ${f.alias} -> ${f.target}\`，请主控核查。`);
      }
    } catch (err) {
      warnings.push(`反作弊扫描失败，请主控复核：${err instanceof Error ? err.message : String(err)}`);
    }
    return warnings;
  }

  /**
   * Cancel either a single shard or the entire active wave for a session.
   */
  async cancelWaveOrWorker(
    ctx: Context,
    sessionId: string,
    shardId?: string,
  ): Promise<{ ok: boolean; cancelled: string[]; message: string }> {
    if (!sessionId.trim() || (shardId !== undefined && (typeof shardId !== 'string' || !shardId.trim()))) {
      return { ok: false, cancelled: [], message: '会话或分片 ID 无效。' };
    }
    const waves = this.findWavesForSession(sessionId);
    const activeWave = waves.find((w) => !w.finishedAt);
    if (!activeWave) {
      const pending = this.runs.get(sessionId.trim());
      if (pending && !shardId) {
        pending.controller.abort();
        return { ok: true, cancelled: [], message: '已中止正在准备的并发波次。' };
      }
      return { ok: true, cancelled: [], message: '当前没有正在运行的并发子代理波次。' };
    }

    const subagents = readService<SubagentRuntime>(ctx, 'subagents');
    const targets = shardId
      ? activeWave.workers.filter((w) => w.shardId === shardId && (w.status === 'queued' || w.status === 'running'))
      : activeWave.workers.filter((w) => w.status === 'queued' || w.status === 'running');

    if (targets.length === 0) {
      return {
        ok: true,
        cancelled: [],
        message: shardId ? `分片 "${shardId}" 当前未在运行中。` : '当前波次已无活跃分片。',
      };
    }

    const cancelled: string[] = [];
    for (const w of targets) {
      cancelWorker(w, 'user');
      if (w.childSessionId && subagents && typeof subagents.interrupt === 'function') {
        try {
          subagents.interrupt(w.childSessionId as SessionId, { kind: 'user' });
        } catch {
          // ignore
        }
      }
      cancelled.push(w.shardId);
    }

    this.emitChange(activeWave.parentSessionId, shardId ? `worker-cancelled:${shardId}` : `wave-cancelled:${activeWave.waveId}`);
    return {
      ok: true,
      cancelled,
      message: shardId
        ? `已发送中止指令给分片 "${shardId}"。`
        : `已发送中止指令给当前波次全部 ${cancelled.length} 个活跃分片（${cancelled.join(', ')}）。`,
    };
  }

  /**
   * Handle panel RPC control requests (`set-config`, `cancel-worker`, `cancel-wave`).
   */
  async handleControl(
    ctx: Context,
    sessionId: string,
    req: ParallelControlRequest,
  ): Promise<ParallelControlResponse> {
    if (typeof sessionId !== 'string' || !sessionId.trim() || !isParallelControlRequest(req)) {
      return { ok: false, message: '无效的会话或并发控制请求。' };
    }
    if (req.kind === 'set-config') {
      const agents = readService<{ get?: (id: string) => Agent | undefined }>(ctx, 'agents');
      const agent = sessionId ? agents?.get?.(sessionId) : undefined;
      const wsDir = resolveSessionDirectory(ctx, agent);
      const updated = this.updateSettings(
        sessionId,
        {
          ...(typeof req.enabled === 'boolean' ? { enabled: req.enabled } : {}),
          ...(req.maxConcurrency !== undefined ? { maxConcurrency: req.maxConcurrency } : {}),
          ...(req.timeoutSec !== undefined ? { timeoutSec: req.timeoutSec } : {}),
        },
        wsDir,
      );
      return {
        ok: true,
        message: `并发设置已更新：${updated.enabled ? '已开启' : '已关闭'}，最大并发 ${updated.maxConcurrency}，超时 ${formatParallelTimeout(updated.timeoutSec)}。`,
      };
    }

    if (req.kind === 'cancel-worker') {
      const res = await this.cancelWaveOrWorker(ctx, sessionId, req.shardId);
      return { ok: res.ok, message: res.message };
    }

    if (req.kind === 'cancel-wave') {
      const res = await this.cancelWaveOrWorker(ctx, sessionId);
      return { ok: res.ok, message: res.message };
    }

    return { ok: false, message: '未知的并发控制操作。' };
  }

  /**
   * Build the serializable `ParallelPanelState` snapshot for the Right Sidebar Panel & `/hm2b-parallel`.
   */
  getPanelState(ctx: Context, sessionId: string): ParallelPanelState {
    const agents = readService<{ get?: (id: string) => Agent | undefined }>(ctx, 'agents');
    const agent = sessionId ? agents?.get?.(sessionId) : undefined;
    const wsDir = resolveSessionDirectory(ctx, agent);
    const settings = this.getSettings(sessionId, wsDir);
    const subagents = readService<SubagentRuntime>(ctx, 'subagents');
    const hostMaxConcurrency =
      typeof subagents?.maxActiveSubagents === 'number' && subagents.maxActiveSubagents > 0
        ? subagents.maxActiveSubagents
        : MAX_CONCURRENCY;
    const provider = subagents ? resolveSubagentProvider(subagents) : undefined;
    const waves = this.findWavesForSession(sessionId);

    const toWaveSnapshot = (w: WaveRecord): ParallelWaveSnapshot => {
      const now = Date.now();
      const workers: ParallelWorkerSnapshot[] = w.workers.map((item) => {
        const edited = [...item.editedFiles];
        if (edited.length === 0 && item.changedFiles.length > 0) {
          edited.push(...item.changedFiles);
        }
        return {
          shardId: item.shardId,
          label: item.label,
          ...(item.childSessionId ? { childSessionId: item.childSessionId } : {}),
          status: item.status,
          phase: item.phase,
          phaseLabel: workerPhaseLabel(item.phase),
          drivers: item.drivers,
          writePaths: item.writePaths,
          elapsedSec: Math.max(0, Math.round(((item.finishedAt ?? now) - item.startedAt) / 1000)),
          toolCalls: item.toolCalls,
          ...(edited.length > 0 ? { editedFiles: edited } : {}),
          ...(item.lastAction ? { lastAction: item.lastAction } : {}),
          ...(item.lastFile ? { lastFile: item.lastFile } : {}),
          ...(item.activities.length > 0 ? { activities: [...item.activities] } : {}),
          guardDenials: item.guardDenials,
          ...(item.lastDenialReason ? { lastDenialReason: item.lastDenialReason } : {}),
          ...(item.summary ? { summary: item.summary.slice(0, 240) } : {}),
          ...(item.error ? { error: item.error.slice(0, 240) } : {}),
          ...(item.warnings.length > 0 ? { warnings: item.warnings } : {}),
        };
      });
      return {
        waveId: w.waveId,
        ...(w.runId ? { runId: w.runId } : {}),
        stepId: w.stepId,
        mode: w.mode,
        concurrency: w.concurrency,
        startedAt: new Date(w.startedAt).toISOString(),
        ...(w.finishedAt ? { finishedAt: new Date(w.finishedAt).toISOString() } : {}),
        active: !w.finishedAt,
        total: workers.length,
        running: workers.filter((x) => x.status === 'running').length,
        completed: workers.filter((x) => x.status === 'completed').length,
        blocked: workers.filter((x) => x.status === 'blocked').length,
        failed: workers.filter((x) => x.status === 'failed' || x.status === 'timed_out').length,
        aborted: workers.filter((x) => x.status === 'aborted').length,
        totalGuardDenials: workers.reduce((acc, x) => acc + x.guardDenials, 0),
        auditWarnings: w.auditWarnings,
        workers,
      };
    };

    const snapshots = waves.map(toWaveSnapshot);
    const activeWave = snapshots.find((s) => s.active);
    const activeWorkers = activeWave ? activeWave.running : 0;

    return {
      enabled: settings.enabled,
      maxConcurrency: settings.maxConcurrency,
      effectiveMaxConcurrency: Math.min(settings.maxConcurrency, hostMaxConcurrency),
      hostMaxConcurrency,
      timeoutSec: settings.timeoutSec,
      subagentsAvailable: Boolean(provider && (subagents?.resolveMaxDepth?.() ?? 0) > 0),
      ...(provider ? { providerName: provider.name } : {}),
      activeWorkers,
      ...(activeWave ? { activeWave } : {}),
      recentWaves: snapshots.slice(0, 5),
    };
  }

  releaseSession(sessionId: string): void {
    const run = this.runs.get(sessionId);
    run?.controller.abort();
    this.sessionSettings.delete(sessionId);
    this.wavesByParent.delete(sessionId);
  }

  /** Reset state (used in tests and plugin teardown). */
  reset(): Promise<void> {
    if (this.resetting) return this.resetting;
    const runs = [...this.runs.values()];
    this.resetting = Promise.allSettled(runs.map(run => run.done)).then(() => {
      this.activeByChildId.clear();
      this.wavesByParent.clear();
      this.sessionSettings.clear();
      this.persistedWorkers = undefined;
      this.persistedWorkersPath = undefined;
      this.resetting = undefined;
    });
    for (const run of runs) run.controller.abort();
    return this.resetting;
  }

  private recordWave(parentSessionId: string, wave: WaveRecord): void {
    const key = parentSessionId || '__default__';
    const list = this.wavesByParent.get(key) ?? [];
    list.unshift(wave);
    if (list.length > 5) list.length = 5;
    this.wavesByParent.set(key, list);
  }

  private findWavesForSession(sessionId: string): WaveRecord[] {
    const key = sessionId?.trim();
    if (key && this.wavesByParent.has(key)) {
      return this.wavesByParent.get(key)!;
    }
    // Single-session fallback when sessionId is empty
    if (!key && this.wavesByParent.size === 1) {
      return [...this.wavesByParent.values()][0];
    }
    return [];
  }
}

export const drvportParallelManager = new DrvportParallelManager();
