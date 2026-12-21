/**
 * Controllable intra-step parallel subagent orchestrator for the 23-step `drvport` pipeline.
 *
 * Design principles (grounded in real d21x 38-driver porting experience):
 * - Preserves `hm2b` 23-step serial state machine & all 21 machine gates verbatim;
 *   parallelizes ONLY *within* eligible heavy steps (e.g. `survey`, `osapi-scan`,
 *   `osapi-map`, `driver-port`, `consume`, `cases`).
 * - Hard dispatch-time validation: disjoint `write_paths`, unique `shard_id` & `drivers`,
 *   and write-parallelism blocked on hardware / global-build exclusive steps.
 * - Hard runtime `tools/pre-execute` enforcement keyed by child `Agent.id` (`SessionId`):
 *   - `readonly`: blocks all file mutations and write-capable shell commands
 *   - `scoped_write`: locks writes strictly to declared `write_paths`, blocks `.hm2b/**`,
 *     `.drvport/evidence/**`, `workflows/*.yaml`, `hm2b submit`, concurrent `git fetch`/
 *     `sparse-checkout`/`commit` (`index.lock` protection), and concurrent `scons`/`AiBurn`/flash.
 * - Bounded concurrency pool (`default 4`, tunable `1..8`, clamped to DSH `maxActiveSubagents`),
 *   per-worker timeout (`default 600s`), `collect_all` partial failure aggregation,
 *   post-wave anti-cheat audit (`#define ... rt_*` macro alias check), and live per-worker
 *   interruption & Right Sidebar Panel observability.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type {
  SubagentActivation,
  SubagentProvider,
  SubagentResult,
  SubagentRuntime,
} from '@deepseek-ai/dsh-subagent';
type SessionId = SubagentActivation['childId'];
import { getActiveConfig } from '../config.js';
import { readService } from '../dsh/tool-adapter.js';
import { execArgvInTarget } from '../wsl/bridge.js';
import { parseWslUncPath, type DrvportExecutionTarget } from '../wsl/target.js';
import type {
  ParallelControlRequest,
  ParallelControlResponse,
  ParallelPanelState,
  ParallelWaveSnapshot,
  ParallelWorkerMode,
  ParallelWorkerSnapshot,
  ParallelWorkerStatus,
} from '../panel/types.js';

export const MIN_CONCURRENCY = 1;
export const MAX_CONCURRENCY = 8;
export const DEFAULT_CONCURRENCY = 4;
export const MIN_TIMEOUT_SEC = 60;
export const MAX_TIMEOUT_SEC = 1800;
export const DEFAULT_TIMEOUT_SEC = 600;
export const MAX_SHARDS_PER_WAVE = 16;

/** Steps where concurrent writes are strictly forbidden (hardware, git fetch, or global image build). */
export const WRITE_FORBIDDEN_STEPS = new Set([
  'fetch',
  'profile',
  'flash-gate',
  'kernel-port',
  'baseline-build',
  'baseline-green',
  'target-red',
  'build',
  'serial',
  'burn',
  'green-compare',
  'diagnose',
  'deliver',
  'closeout',
]);

/** Steps well-suited for intra-step fan-out and their recommended default mode. */
export const RECOMMENDED_PARALLEL_STEPS: Readonly<Record<string, ParallelWorkerMode>> = Object.freeze({
  survey: 'readonly',
  'osapi-scan': 'readonly',
  'osapi-map': 'readonly',
  'driver-port': 'scoped_write',
  consume: 'scoped_write',
  cases: 'scoped_write',
  integrate: 'scoped_write',
});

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
  blockers: string[];
  evidenceDraft?: unknown;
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
  startedAt: number;
  finishedAt?: number;
  guardDenials: number;
  lastDenialReason?: string;
  summary?: string;
  changedFiles: string[];
  blockers: string[];
  evidenceDraft?: unknown;
  warnings: string[];
  error?: string;
  abortController: AbortController;
  activation?: SubagentActivation;
  cancelReason?: 'user' | 'timeout' | 'parent_abort';
}

interface WaveRecord {
  waveId: string;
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

const PROTECTED_PATH_PREFIXES = ['.hm2b', '.drvport/evidence', 'workflows'];

const WORKER_FORBIDDEN_TOOLS = new Set([
  'oh_drvport_parallel',
  'oh_drvport_install',
  'oh_flash_device',
  'oh_jlink_flash',
  'oh_jlink_debug',
  'oh_serial',
  'route_form',
  'intake_form',
  'conductor_plan',
  'conductor_dispatch',
  'conductor_checkpoint',
]);

const WRITE_TOOL_NAMES = new Set([
  'write',
  'write_file',
  'writefile',
  'create_file',
  'edit',
  'edit_file',
  'editfile',
  'multi_edit',
  'multiedit',
  'patch',
  'apply_patch',
  'replace_file_content',
  'delete',
  'delete_file',
  'remove',
  'rename',
  'move',
  'notebook_edit',
]);

const SHELL_TOOL_RE = /(^oh_wsl_exec$|bash|shell|powershell|pwsh|exec|command|terminal|(^|_)(sh|cmd|zsh)(_|$))/i;

/** Shell patterns forbidden for ALL parallel workers (hm2b state, git lock races, global build/flash). */
const WORKER_FORBIDDEN_SHELL_PATTERNS: Array<{ re: RegExp; reason: string }> = [
  {
    re: /\bhm2b(\.js)?\b[^\n;|&]*\b(submit|run|pause|resume|cancel|reopen)\b/i,
    reason: '并行子代理禁止直接执行 hm2b submit/run/pause/resume/cancel/reopen（须由主控代理统一汇总提交）',
  },
  {
    re: /\bgit\s+(fetch|pull|push|clone|sparse-checkout|checkout|switch|reset|add|commit|merge|rebase|cherry-pick|clean|stash)\b/i,
    reason: '并行子代理禁止执行并发 git 写操作（防止触发 .git/index.lock 冲突，请交由主控代理串行执行）',
  },
  {
    re: /\b(scons|aiburn|upgcmd|d211-flash-auto|jlinkexe|hb\s+build)\b/i,
    reason: '并行子代理禁止并发执行全量构建（scons/hb build）或硬件烧录（AiBurn/upgcmd/JLink），请由主控代理统一构建烧录',
  },
  {
    re: /(?:>|>>|\btee\b|\brm\b|\bmv\b|\bcp\b)[^\n;|&]*(?:\.hm2b\b|\.drvport\/evidence\b|workflows\/[^\s;|&]*\.ya?ml)/i,
    reason: '并行子代理禁止写入受保护的 .hm2b / .drvport/evidence / workflows 路径',
  },
];

/** Additional shell patterns forbidden in `readonly` shards. */
const READONLY_FORBIDDEN_SHELL_PATTERNS: Array<{ re: RegExp; reason: string }> = [
  {
    re: /(?:^|[^0-9])>>?(?!\s*&?\s*\/dev\/null\b)(?!\s*&\d)/,
    reason: '只读分片禁止使用输出重定向写入文件',
  },
  {
    re: /\b(tee|rm|rmdir|mv|cp|mkdir|touch|chmod|chown|truncate|dd|patch|install|ln)\b/i,
    reason: '只读分片禁止执行会修改文件系统的命令',
  },
  {
    re: /\bsed\b[^\n;|&]*\s-i\b/i,
    reason: '只读分片禁止执行 sed -i 原地修改文件',
  },
  {
    re: /\b(perl|ruby)\b[^\n;|&]*\s-[a-z]*i/i,
    reason: '只读分片禁止原地修改文件',
  },
];

const WORKER_OUTPUT_JSON_SCHEMA = {
  type: 'object',
  properties: {
    status: { type: 'string', enum: ['completed', 'blocked', 'failed'] },
    shard_id: { type: 'string' },
    drivers: { type: 'array', items: { type: 'string' } },
    changed_files: { type: 'array', items: { type: 'string' } },
    summary: { type: 'string' },
    blockers: { type: 'array', items: { type: 'string' } },
    evidence_draft: { type: 'string' },
  },
  required: ['status', 'summary'],
  additionalProperties: true,
} as const;

export function clampConcurrency(value: unknown, fallback = DEFAULT_CONCURRENCY): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(MAX_CONCURRENCY, Math.max(MIN_CONCURRENCY, Math.floor(n)));
}

export function clampTimeoutSec(value: unknown, fallback = DEFAULT_TIMEOUT_SEC): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(MAX_TIMEOUT_SEC, Math.max(MIN_TIMEOUT_SEC, Math.floor(n)));
}

/**
 * Normalize a workspace-relative path to clean POSIX form (`a/b/c`).
 * Returns `null` if the path escapes the workspace (`..`) or is empty.
 */
export function normalizeScopePath(raw: string, workspaceRoot?: string, distro?: string): string | null {
  let trimmed = raw.trim();
  if (!trimmed) return null;

  // Convert WSL UNC path (`\\wsl.localhost\<distro>\...`) to Linux path first
  const unc = parseWslUncPath(trimmed);
  if (unc && (!distro || unc.distro.toLowerCase() === distro.toLowerCase())) {
    trimmed = unc.linuxPath;
  }

  let posix = trimmed.replace(/\\/g, '/');

  // If absolute path under workspaceRoot, convert to workspace-relative
  if (workspaceRoot) {
    const rootPosix = workspaceRoot.replace(/\\/g, '/').replace(/\/+$/, '');
    const lowerPosix = process.platform === 'win32' && !posix.startsWith('/') ? posix.toLowerCase() : posix;
    const lowerRoot = process.platform === 'win32' && !rootPosix.startsWith('/') ? rootPosix.toLowerCase() : rootPosix;
    if (lowerPosix === lowerRoot) {
      return '';
    }
    if (lowerPosix.startsWith(`${lowerRoot}/`)) {
      posix = posix.slice(rootPosix.length + 1);
    }
  }

  // Absolute path outside workspace cannot be a valid relative write_path
  if (posix.startsWith('/') || /^[a-zA-Z]:\//.test(posix)) {
    return null;
  }

  const normalized = path.posix.normalize(posix).replace(/^\.\//, '').replace(/\/+$/, '');
  if (!normalized || normalized === '.' || normalized === '..' || normalized.startsWith('../')) {
    return null;
  }
  return normalized;
}

export function isProtectedPath(relPosixPath: string): boolean {
  const clean = relPosixPath.replace(/\/+$/, '');
  return PROTECTED_PATH_PREFIXES.some((prefix) => clean === prefix || clean.startsWith(`${prefix}/`));
}

export function pathsOverlap(a: string, b: string): boolean {
  const ca = a.replace(/\/+$/, '');
  const cb = b.replace(/\/+$/, '');
  return ca === cb || ca.startsWith(`${cb}/`) || cb.startsWith(`${ca}/`);
}

export function isPathAllowedByScopes(relPosixPath: string, scopes: string[]): boolean {
  const clean = relPosixPath.replace(/\/+$/, '');
  return scopes.some((scope) => {
    const s = scope.replace(/\/+$/, '');
    return clean === s || clean.startsWith(`${s}/`);
  });
}

/**
 * Validate a parallel dispatch plan BEFORE spawning any subagent.
 * Catches overlapping write scopes, duplicate drivers, duplicate shard IDs,
 * protected paths, and write-parallelism on hardware/build-exclusive steps.
 */
export function validateParallelPlan(plan: ParallelWavePlan): ParallelValidationResult {
  const errors: string[] = [];
  const stepId = plan.stepId?.trim() || '';
  if (!stepId) {
    errors.push('缺少 step_id（必须指明当前正在执行的 hm2b 步骤 ID，如 driver-port / survey）。');
  }

  const mode = plan.mode;
  if (mode !== 'readonly' && mode !== 'scoped_write') {
    errors.push(`无效的并发模式 "${String(mode)}"，仅支持 "readonly" 或 "scoped_write"。`);
  }

  if (mode === 'scoped_write' && WRITE_FORBIDDEN_STEPS.has(stepId)) {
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
      if (pathsOverlap(a.scope, b.scope)) {
        errors.push(
          `写域冲突：分片 "${a.shardId}"（${a.scope}）与分片 "${b.shardId}"（${b.scope}）路径重叠，请拆分为互不相交的目录/文件后再派发。`,
        );
      }
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    normalizedShards,
  };
}

/** Extract candidate write file paths from a tool invocation payload. */
function extractTargetWritePaths(toolName: string, toolInput: unknown): string[] {
  if (!toolInput || typeof toolInput !== 'object') return [];
  const obj = toolInput as Record<string, unknown>;
  const paths: string[] = [];
  const pushStr = (v: unknown) => {
    if (typeof v === 'string' && v.trim()) paths.push(v.trim());
  };

  if (toolName === 'oh_wsl_fs') {
    pushStr(obj.file_path);
    pushStr(obj.path);
    return paths;
  }

  for (const key of ['file_path', 'path', 'filePath', 'target_file', 'targetFile', 'destination', 'dest', 'new_path', 'old_path']) {
    pushStr(obj[key]);
  }
  if (Array.isArray(obj.edits)) {
    for (const item of obj.edits) {
      if (item && typeof item === 'object') {
        const rec = item as Record<string, unknown>;
        pushStr(rec.file_path);
        pushStr(rec.path);
      }
    }
  }
  for (const patchKey of ['patch', 'diff', 'input']) {
    if (typeof obj[patchKey] === 'string') {
      const text = obj[patchKey] as string;
      for (const m of text.matchAll(/^[ \t]*\*\*\*[ \t]+(?:Add|Update|Delete)[ \t]+File:[ \t]*(.+?)[ \t]*$/gm)) {
        pushStr(m[1]);
      }
      for (const m of text.matchAll(/^\+\+\+[ \t]+(?:b\/)?([^\s\t]+)$/gm)) {
        if (m[1] !== '/dev/null') pushStr(m[1]);
      }
    }
  }
  return paths;
}

function extractShellCommand(toolInput: unknown): string {
  if (!toolInput || typeof toolInput !== 'object') return '';
  const obj = toolInput as Record<string, unknown>;
  for (const key of ['command', 'cmd', 'script', 'CommandLine']) {
    if (typeof obj[key] === 'string' && obj[key].trim()) {
      return obj[key] as string;
    }
  }
  return '';
}

function extractAssistantText(result: SubagentResult): string {
  if (!Array.isArray(result.output)) return '';
  return result.output
    .filter((b): b is { type: 'text'; text: string } => b && typeof b === 'object' && (b as { type?: unknown }).type === 'text' && typeof (b as { text?: unknown }).text === 'string')
    .map((b) => b.text)
    .join('\n')
    .trim();
}

function parseStructuredWorkerOutput(
  text: string,
  shardId: string,
  defaultDrivers: string[],
): {
  status: 'completed' | 'failed';
  summary: string;
  changedFiles: string[];
  blockers: string[];
  evidenceDraft?: unknown;
} {
  const candidates: string[] = [];
  const trimmed = text.trim();
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    candidates.push(trimmed);
  }
  for (const m of text.matchAll(/```(?:json)?\s*\r?\n([\s\S]*?)\r?\n```/gi)) {
    const body = m[1].trim();
    if (body.startsWith('{') && body.endsWith('}')) {
      candidates.push(body);
    }
  }

  for (let i = candidates.length - 1; i >= 0; i -= 1) {
    try {
      const obj = JSON.parse(candidates[i]) as Record<string, unknown>;
      if (!obj || typeof obj !== 'object' || Array.isArray(obj)) continue;
      const rawStatus = typeof obj.status === 'string' ? obj.status.toLowerCase() : 'completed';
      const status: 'completed' | 'failed' = rawStatus === 'failed' ? 'failed' : 'completed';
      const summary =
        typeof obj.summary === 'string' && obj.summary.trim()
          ? obj.summary.trim()
          : trimmed.slice(0, 600) || `分片 ${shardId} 已执行完成`;
      const changedFiles = Array.isArray(obj.changed_files)
        ? obj.changed_files.map((f) => String(f).trim()).filter(Boolean)
        : [];
      const blockers = Array.isArray(obj.blockers)
        ? obj.blockers.map((b) => String(b).trim()).filter(Boolean)
        : [];
      if (rawStatus === 'blocked' && blockers.length === 0) {
        blockers.push(summary);
      }
      return {
        status,
        summary,
        changedFiles,
        blockers,
        evidenceDraft: obj.evidence_draft,
      };
    } catch {
      // try next candidate
    }
  }

  return {
    status: 'completed',
    summary: trimmed.slice(0, 800) || `分片 ${shardId}（${defaultDrivers.join(', ') || '通用'}）执行完成`,
    changedFiles: [],
    blockers: [],
  };
}

function buildWorkerPrompt(params: {
  stepId: string;
  mode: ParallelWorkerMode;
  shard: { shardId: string; label: string; task: string; drivers: string[]; writePaths: string[] };
  target: DrvportExecutionTarget;
}): string {
  const { stepId, mode, shard, target } = params;
  const targetDesc =
    target.mode === 'wsl'
      ? `WSL (${target.distro}) Linux 工作目录 \`${target.linuxWorkdir}\`（所有 Linux 命令使用 \`oh_wsl_exec\`，Linux 文件读写使用 \`oh_wsl_fs\`）`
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
    '- 严禁写入 `.hm2b/**`、`.drvport/evidence/**`、`workflows/*.yaml`；严禁调用 `hm2b submit`。',
    '- 严禁执行 `git fetch`/`sparse-checkout`/`commit` 或全量 `scons`/硬件烧录（这些统一由主控代理汇总后串行执行）。',
    '- 严禁使用 `#define <native_sym> rt_<sym>` 宏别名假迁移。',
    '- 若需要修改共享构建文件（如顶层 `Kconfig` / 公共 `SConscript`），不要直接改写，请写入返回 JSON 的 `blockers` 交由主控代理统一合入。',
    '',
    '## 分片任务说明',
    shard.task,
    '',
    '## 输出要求',
    '完成任务后，在回复末尾输出一个 JSON 代码块（仅保留事实与已验证结果）：',
    '```json',
    JSON.stringify(
      {
        status: 'completed',
        shard_id: shard.shardId,
        drivers: shard.drivers,
        changed_files: [],
        summary: '简明总结本分片发现/改写结果',
        blockers: [],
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
const findings = [];
const macroRe = /^\\s*#\\s*define\\s+([A-Za-z_][A-Za-z0-9_]*)\\s*(?:\\([^)]*\\))?\\s+.*\\b(rt_[a-z0-9_]+|RT_[A-Z0-9_]+)\\b/;

function scanFile(rel) {
  const full = path.resolve(root, rel);
  if (!fs.existsSync(full)) return;
  let st;
  try { st = fs.statSync(full); } catch { return; }
  if (st.isDirectory()) {
    let entries = [];
    try { entries = fs.readdirSync(full, { withFileTypes: true }); } catch { return; }
    for (const e of entries.slice(0, 120)) {
      if (e.isDirectory()) scanFile(path.posix.join(rel, e.name));
      else if (e.isFile() && /\\.(c|h)$/i.test(e.name)) scanFile(path.posix.join(rel, e.name));
    }
    return;
  }
  if (!st.isFile() || !/\\.(c|h)$/i.test(rel) || st.size > 512 * 1024) return;
  try {
    const lines = fs.readFileSync(full, 'utf8').split(/\\r?\\n/);
    for (let i = 0; i < lines.length; i += 1) {
      const m = macroRe.exec(lines[i]);
      if (m) {
        findings.push({ file: rel, line: i + 1, alias: m[1], target: m[2] });
        if (findings.length >= 20) return;
      }
    }
  } catch {}
}

for (const p of req.paths || []) {
  if (findings.length >= 20) break;
  scanFile(p);
}
process.stdout.write(JSON.stringify({ findings }));
`;

function sanitizeSubagentName(shardId: string, index: number): string {
  const cleaned = shardId
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+/, '')
    .replace(/-+$/, '')
    .slice(0, 24);
  const candidate = cleaned && /^[a-z]/.test(cleaned) && cleaned !== 'lead' ? cleaned : `w-${cleaned || index + 1}`;
  return candidate.slice(0, 32);
}

/**
 * Resolve an available local subagent provider from DSH's `ctx.subagents`.
 */
export function resolveSubagentProvider(subagents: SubagentRuntime): SubagentProvider | undefined {
  const preferredNames = ['in-process', 'spawn-in-process', 'local', 'spawn', 'default'];
  for (const name of preferredNames) {
    const p = subagents.getProvider?.(name);
    if (p) return p;
  }
  // Inspect internal providers map if a deployment registered under another name
  const internalMap = (subagents as unknown as { providers?: Map<string, SubagentProvider> }).providers;
  if (internalMap instanceof Map) {
    let fallback: SubagentProvider | undefined;
    for (const provider of internalMap.values()) {
      if (provider.continuable === true) return provider;
      if (!fallback) fallback = provider;
    }
    return fallback;
  }
  return undefined;
}

export class DrvportParallelManager {
  private readonly sessionSettings = new Map<string, ParallelSessionSettings>();
  private readonly activeByChildId = new Map<string, ActiveWorkerRecord>();
  private readonly wavesByParent = new Map<string, WaveRecord[]>();
  private readonly listeners = new Set<ChangeListener>();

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
      enabled: cfg.enableParallelSubagents !== false,
      maxConcurrency: clampConcurrency(cfg.parallelMaxConcurrency, DEFAULT_CONCURRENCY),
      timeoutSec: clampTimeoutSec(cfg.parallelTimeoutSec, DEFAULT_TIMEOUT_SEC),
    };
  }

  getSettings(sessionId?: string): ParallelSessionSettings {
    const key = sessionId?.trim() || '__global__';
    const override = this.sessionSettings.get(key) ?? this.sessionSettings.get('__global__');
    const base = this.defaultSettings();
    return override ? { ...override } : base;
  }

  updateSettings(
    sessionId: string | undefined,
    patch: Partial<ParallelSessionSettings>,
  ): ParallelSessionSettings {
    const key = sessionId?.trim() || '__global__';
    const cur = this.getSettings(sessionId);
    const next: ParallelSessionSettings = {
      enabled: typeof patch.enabled === 'boolean' ? patch.enabled : cur.enabled,
      maxConcurrency:
        patch.maxConcurrency !== undefined ? clampConcurrency(patch.maxConcurrency, cur.maxConcurrency) : cur.maxConcurrency,
      timeoutSec:
        patch.timeoutSec !== undefined ? clampTimeoutSec(patch.timeoutSec, cur.timeoutSec) : cur.timeoutSec,
    };
    this.sessionSettings.set(key, next);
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
   * Enforce runtime `tools/pre-execute` isolation for a managed parallel worker.
   * Returns `{ blocked: false }` immediately for non-worker agents (zero overhead).
   */
  guardWorkerToolCall(
    agentId: string | undefined | null,
    toolName: string,
    toolInput: unknown,
  ): ParallelGuardVerdict {
    if (!agentId) return { blocked: false };
    const worker = this.activeByChildId.get(agentId);
    if (!worker) return { blocked: false };

    const deny = (code: string, reason: string): ParallelGuardVerdict => {
      worker.guardDenials += 1;
      worker.lastDenialReason = reason;
      this.emitChange(worker.parentSessionId, `worker-guard-denied:${worker.shardId}`);
      return { blocked: true, code, reason };
    };

    const normName = toolName.trim().toLowerCase();

    // 1. Forbidden tools for ALL parallel workers
    if (WORKER_FORBIDDEN_TOOLS.has(normName)) {
      return deny(
        'PARALLEL_FORBIDDEN_TOOL',
        `并行子代理 (${worker.shardId}) 禁止调用工具 "${toolName}"（递归派发、安装、烧录与串口操作均由主控代理统一负责）。`,
      );
    }

    // 2. Shell tools (`oh_wsl_exec`, `bash`, etc.)
    if (SHELL_TOOL_RE.test(normName)) {
      const cmd = extractShellCommand(toolInput);
      for (const rule of WORKER_FORBIDDEN_SHELL_PATTERNS) {
        if (rule.re.test(cmd)) {
          return deny('PARALLEL_FORBIDDEN_SHELL', `[${worker.shardId}] ${rule.reason}`);
        }
      }
      if (worker.mode === 'readonly') {
        for (const rule of READONLY_FORBIDDEN_SHELL_PATTERNS) {
          if (rule.re.test(cmd)) {
            return deny('PARALLEL_READONLY_SHELL', `[${worker.shardId}] ${rule.reason}`);
          }
        }
      }
      return { blocked: false };
    }

    // 3. Determine whether this is a mutating file tool
    const isWslFsWrite =
      normName === 'oh_wsl_fs' &&
      toolInput &&
      typeof toolInput === 'object' &&
      ((toolInput as Record<string, unknown>).op === 'write' || (toolInput as Record<string, unknown>).op === 'edit');
    const isFileWrite = isWslFsWrite || WRITE_TOOL_NAMES.has(normName);

    if (!isFileWrite) {
      return { blocked: false };
    }

    if (worker.mode === 'readonly') {
      return deny(
        'PARALLEL_READONLY_WRITE',
        `只读分片 (${worker.shardId}) 禁止调用写入工具 "${toolName}"。`,
      );
    }

    // 4. `scoped_write`: verify EVERY target path falls inside this worker's declared `writePaths`
    const rawPaths = extractTargetWritePaths(normName, toolInput);
    if (rawPaths.length === 0) {
      return deny(
        'PARALLEL_UNKNOWN_WRITE_TARGET',
        `写域分片 (${worker.shardId}) 调用 "${toolName}" 时未提供可校验的目标文件路径，已拦截以防越界写入。`,
      );
    }

    const distro = worker.target.mode === 'wsl' ? worker.target.distro : undefined;
    for (const rawPath of rawPaths) {
      const rel = normalizeScopePath(rawPath, worker.target.linuxWorkdir, distro);
      if (!rel) {
        return deny(
          'PARALLEL_PATH_OUTSIDE_WORKSPACE',
          `写域分片 (${worker.shardId}) 试图写入工作区外或非法路径 "${rawPath}"，已拦截。`,
        );
      }
      if (isProtectedPath(rel)) {
        return deny(
          'PARALLEL_PROTECTED_PATH',
          `写域分片 (${worker.shardId}) 禁止写入受保护路径 "${rel}"（仅主控代理可操作）。`,
        );
      }
      if (!isPathAllowedByScopes(rel, worker.writePaths)) {
        return deny(
          'PARALLEL_SCOPE_VIOLATION',
          `写域越界：分片 "${worker.shardId}" 仅允许写入 [${worker.writePaths.join(', ')}]，禁止修改 "${rel}"。如需改共享文件请在返回结果 blockers 中告知主控代理。`,
        );
      }
    }

    return { blocked: false };
  }

  /**
   * Execute a validated intra-step parallel wave using DSH `ctx.subagents`.
   */
  async runWave(params: {
    ctx: Context;
    parentAgent: Agent;
    target: DrvportExecutionTarget;
    plan: ParallelWavePlan;
    signal?: AbortSignal;
  }): Promise<ParallelWaveResult> {
    const { ctx, parentAgent, target, plan, signal } = params;
    const parentSessionId = String(parentAgent.id ?? '');
    const settings = this.getSettings(parentSessionId);
    const waveId = `wave-${Date.now().toString(36)}-${crypto.randomBytes(2).toString('hex')}`;

    if (!settings.enabled) {
      return {
        ok: false,
        waveId,
        stepId: plan.stepId,
        mode: plan.mode,
        concurrency: 0,
        total: plan.shards?.length ?? 0,
        completed: 0,
        failed: 0,
        aborted: 0,
        timedOut: 0,
        totalGuardDenials: 0,
        auditWarnings: [],
        workers: [],
        error: '当前会话已关闭 drvport 并发子代理模式（可通过 `/hm2b-parallel on` 或右侧栏重新开启）。请按串行方式完成本步骤。',
      };
    }

    const validation = validateParallelPlan(plan);
    if (!validation.ok) {
      return {
        ok: false,
        waveId,
        stepId: plan.stepId,
        mode: plan.mode,
        concurrency: 0,
        total: plan.shards?.length ?? 0,
        completed: 0,
        failed: 0,
        aborted: 0,
        timedOut: 0,
        totalGuardDenials: 0,
        auditWarnings: [],
        workers: [],
        error: `并发分片方案校验未通过：\n- ${validation.errors.join('\n- ')}`,
      };
    }

    const subagents = readService<SubagentRuntime>(ctx, 'subagents');
    if (!subagents || typeof subagents.startActivation !== 'function') {
      return {
        ok: false,
        waveId,
        stepId: plan.stepId,
        mode: plan.mode,
        concurrency: 0,
        total: validation.normalizedShards.length,
        completed: 0,
        failed: 0,
        aborted: 0,
        timedOut: 0,
        totalGuardDenials: 0,
        auditWarnings: [],
        workers: [],
        error: '当前 DSH 运行时未挂载 `ctx.subagents` 服务，无法启动原生并发子代理。请改用串行执行。',
      };
    }

    const provider = resolveSubagentProvider(subagents);
    if (!provider) {
      return {
        ok: false,
        waveId,
        stepId: plan.stepId,
        mode: plan.mode,
        concurrency: 0,
        total: validation.normalizedShards.length,
        completed: 0,
        failed: 0,
        aborted: 0,
        timedOut: 0,
        totalGuardDenials: 0,
        auditWarnings: [],
        workers: [],
        error: '当前 DSH 运行时未注册可用的子代理 Provider（如 in-process），无法启动并发子代理。请改用串行执行。',
      };
    }

    const hostLimit = typeof subagents.maxActiveSubagents === 'number' && subagents.maxActiveSubagents > 0
      ? subagents.maxActiveSubagents
      : MAX_CONCURRENCY;
    const requestedConcurrency = clampConcurrency(plan.maxConcurrency ?? settings.maxConcurrency, settings.maxConcurrency);
    const effectiveConcurrency = Math.max(
      1,
      Math.min(requestedConcurrency, hostLimit, validation.normalizedShards.length),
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
      startedAt: now,
      guardDenials: 0,
      changedFiles: [],
      blockers: [],
      warnings: [],
      abortController: new AbortController(),
    }));

    const wave: WaveRecord = {
      waveId,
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
      for (const w of workers) {
        if (w.status === 'queued' || w.status === 'running') {
          w.cancelReason = 'parent_abort';
          w.abortController.abort();
        }
      }
    };
    if (signal?.aborted) {
      onParentAbort();
    } else {
      signal?.addEventListener('abort', onParentAbort, { once: true });
    }

    let nextIndex = 0;

    const runSingleWorker = async (index: number): Promise<void> => {
      const worker = workers[index];
      const shard = validation.normalizedShards[index];
      if (worker.abortController.signal.aborted) {
        worker.status = 'aborted';
        worker.finishedAt = Date.now();
        worker.error = worker.cancelReason === 'user' ? '已由用户手动中止' : '父任务已取消';
        this.emitChange(parentSessionId, `worker-aborted:${worker.shardId}`);
        return;
      }

      worker.status = 'running';
      worker.startedAt = Date.now();
      this.emitChange(parentSessionId, `worker-running:${worker.shardId}`);

      const timer = setTimeout(() => {
        worker.cancelReason = 'timeout';
        worker.abortController.abort();
        if (worker.childSessionId) {
          try {
            subagents.interrupt?.(worker.childSessionId as SessionId, { kind: 'ancestor', agent: parentAgent });
          } catch {
            // ignore
          }
        }
      }, timeoutSec * 1000);
      timer.unref?.();

      // Reserve a deterministic childId when the local provider supports it so
      // `tools/pre-execute` guard is active BEFORE the child's very first tool call!
      const reservedChildId =
        provider.continuable === true
          ? (`drvport-${waveId}-${index + 1}-${crypto.randomBytes(3).toString('hex')}` as SessionId)
          : undefined;
      if (reservedChildId) {
        worker.childSessionId = reservedChildId;
        this.activeByChildId.set(reservedChildId, worker);
      }

      const promptText = buildWorkerPrompt({
        stepId: wave.stepId,
        mode: wave.mode,
        shard,
        target,
      });

      let activation: SubagentActivation | undefined;
      try {
        activation = await subagents.startActivation({
          provider: provider.name,
          label: shard.label,
          name: sanitizeSubagentName(shard.shardId, index),
          ...(reservedChildId ? { childId: reservedChildId } : {}),
          parent: parentAgent,
          prompt: [{ type: 'text', text: promptText }],
          signal: worker.abortController.signal,
          delivery: 'caller',
          ...(provider.capabilities?.depthLimit ? { maxDepth: 0 } : {}),
          ...(provider.capabilities?.outputSchema ? { outputSchema: WORKER_OUTPUT_JSON_SCHEMA as any } : {}),
        });
        worker.activation = activation;
        const actualChildId = String(activation.childId);
        if (actualChildId !== worker.childSessionId) {
          if (worker.childSessionId) this.activeByChildId.delete(worker.childSessionId);
          worker.childSessionId = actualChildId;
          this.activeByChildId.set(actualChildId, worker);
        }
        this.emitChange(parentSessionId, `worker-published:${worker.shardId}`);

        const result = await activation.result;
        worker.finishedAt = Date.now();

        if (worker.cancelReason === 'timeout') {
          worker.status = 'timed_out';
          worker.error = `分片执行超时（>${timeoutSec}s）`;
        } else if (worker.cancelReason === 'user' || worker.cancelReason === 'parent_abort') {
          worker.status = 'aborted';
          worker.error = worker.cancelReason === 'user' ? '已由用户手动中止' : '父任务已取消';
        } else if (result.stopReason === 'error' || result.stopReason === 'aborted' || result.stopReason === 'refusal') {
          worker.status = result.stopReason === 'aborted' ? 'aborted' : 'failed';
          worker.error = result.diagnostic || `子代理异常结束（${result.stopReason}）`;
        } else {
          const rawText = extractAssistantText(result);
          const structuredJson =
            result.structured && typeof result.structured === 'object'
              ? JSON.stringify(result.structured)
              : rawText;
          const parsed = parseStructuredWorkerOutput(structuredJson, worker.shardId, worker.drivers);
          worker.status = parsed.status;
          worker.summary = parsed.summary;
          worker.changedFiles = parsed.changedFiles;
          worker.blockers = parsed.blockers;
          worker.evidenceDraft = parsed.evidenceDraft;

          // Validate reported changed_files against writePaths
          if (worker.mode === 'scoped_write') {
            const distro = target.mode === 'wsl' ? target.distro : undefined;
            for (const f of worker.changedFiles) {
              const norm = normalizeScopePath(f, target.linuxWorkdir, distro);
              if (!norm || !isPathAllowedByScopes(norm, worker.writePaths)) {
                worker.warnings.push(`自报改动文件 "${f}" 超出声明写域 [${worker.writePaths.join(', ')}]，请主控复核`);
              }
            }
          }
        }
      } catch (err) {
        worker.finishedAt = Date.now();
        if (worker.cancelReason === 'timeout') {
          worker.status = 'timed_out';
          worker.error = `分片执行超时（>${timeoutSec}s）`;
        } else if (worker.cancelReason === 'user' || worker.cancelReason === 'parent_abort') {
          worker.status = 'aborted';
          worker.error = worker.cancelReason === 'user' ? '已由用户手动中止' : '父任务已取消';
        } else {
          worker.status = 'failed';
          worker.error = err instanceof Error ? err.message : String(err);
        }
      } finally {
        clearTimeout(timer);
        if (activation) {
          try {
            await activation.dispose();
          } catch {
            // non-fatal teardown
          }
        }
        if (worker.childSessionId) {
          this.activeByChildId.delete(worker.childSessionId);
        }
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

    wave.finishedAt = Date.now();
    this.emitChange(parentSessionId, `wave-finished:${waveId}`);

    const outcomes: ParallelWorkerOutcome[] = workers.map((w) => ({
      shardId: w.shardId,
      label: w.label,
      ...(w.childSessionId ? { childSessionId: w.childSessionId } : {}),
      status: w.status,
      drivers: w.drivers,
      writePaths: w.writePaths,
      durationSec: Math.max(0, Math.round(((w.finishedAt ?? Date.now()) - w.startedAt) / 1000)),
      guardDenials: w.guardDenials,
      ...(w.lastDenialReason ? { lastDenialReason: w.lastDenialReason } : {}),
      summary: w.summary || w.error || '',
      changedFiles: w.changedFiles,
      blockers: w.blockers,
      ...(w.evidenceDraft !== undefined ? { evidenceDraft: w.evidenceDraft } : {}),
      warnings: w.warnings,
      ...(w.error ? { error: w.error } : {}),
    }));

    const completed = outcomes.filter((w) => w.status === 'completed').length;
    const failed = outcomes.filter((w) => w.status === 'failed').length;
    const aborted = outcomes.filter((w) => w.status === 'aborted').length;
    const timedOut = outcomes.filter((w) => w.status === 'timed_out').length;
    const totalGuardDenials = outcomes.reduce((acc, w) => acc + w.guardDenials, 0);

    return {
      ok: failed === 0 && aborted === 0 && timedOut === 0,
      waveId,
      stepId: wave.stepId,
      mode: wave.mode,
      concurrency: effectiveConcurrency,
      total: outcomes.length,
      completed,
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
    const scanPaths = new Set<string>();
    for (const w of workers) {
      if (w.status !== 'completed') continue;
      for (const f of w.changedFiles) scanPaths.add(f);
      for (const wp of w.writePaths) scanPaths.add(wp);
    }
    if (scanPaths.size === 0) return [];

    // Fast path for local nonexistent workspace
    if (target.mode === 'local' && !fs.existsSync(target.linuxWorkdir)) {
      return [];
    }

    try {
      const res = await execArgvInTarget(target, ['node', '-e', MACRO_ALIAS_AUDIT_SCRIPT], {
        input: JSON.stringify({ paths: [...scanPaths].slice(0, 80) }),
        timeoutMs: 10_000,
      });
      if (res.exitCode !== 0 || !res.stdout.trim()) return [];
      const parsed = JSON.parse(res.stdout.trim()) as {
        findings?: Array<{ file: string; line: number; alias: string; target: string }>;
      };
      if (!Array.isArray(parsed.findings) || parsed.findings.length === 0) return [];
      return parsed.findings.map(
        (f) => `反作弊告警：${f.file}:${f.line} 发现疑似宏别名 \`#define ${f.alias} -> ${f.target}\`，请主控核查并禁止以宏别名绕过原生移植。`,
      );
    } catch {
      return [];
    }
  }

  /**
   * Cancel either a single shard or the entire active wave for a session.
   */
  async cancelWaveOrWorker(
    ctx: Context,
    sessionId: string,
    shardId?: string,
  ): Promise<{ ok: boolean; cancelled: string[]; message: string }> {
    const waves = this.findWavesForSession(sessionId);
    const activeWave = waves.find((w) => !w.finishedAt);
    if (!activeWave) {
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
      w.cancelReason = 'user';
      w.abortController.abort();
      if (w.childSessionId && subagents && typeof subagents.interrupt === 'function') {
        try {
          subagents.interrupt(w.childSessionId as SessionId, { kind: 'user' });
        } catch {
          // ignore
        }
      }
      if (w.activation) {
        void w.activation.dispose().catch(() => {});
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
    if (req.kind === 'set-config') {
      const updated = this.updateSettings(sessionId, {
        ...(typeof req.enabled === 'boolean' ? { enabled: req.enabled } : {}),
        ...(req.maxConcurrency !== undefined ? { maxConcurrency: req.maxConcurrency } : {}),
        ...(req.timeoutSec !== undefined ? { timeoutSec: req.timeoutSec } : {}),
      });
      return {
        ok: true,
        message: `并发设置已更新：${updated.enabled ? '已开启' : '已关闭'}，最大并发 ${updated.maxConcurrency}，超时 ${updated.timeoutSec}s。`,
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
    const settings = this.getSettings(sessionId);
    const subagents = readService<SubagentRuntime>(ctx, 'subagents');
    const hostMaxConcurrency =
      typeof subagents?.maxActiveSubagents === 'number' && subagents.maxActiveSubagents > 0
        ? subagents.maxActiveSubagents
        : MAX_CONCURRENCY;
    const provider = subagents ? resolveSubagentProvider(subagents) : undefined;
    const waves = this.findWavesForSession(sessionId);

    const toWaveSnapshot = (w: WaveRecord): ParallelWaveSnapshot => {
      const now = Date.now();
      const workers: ParallelWorkerSnapshot[] = w.workers.map((item) => ({
        shardId: item.shardId,
        label: item.label,
        ...(item.childSessionId ? { childSessionId: item.childSessionId } : {}),
        status: item.status,
        drivers: item.drivers,
        writePaths: item.writePaths,
        elapsedSec: Math.max(0, Math.round(((item.finishedAt ?? now) - item.startedAt) / 1000)),
        guardDenials: item.guardDenials,
        ...(item.lastDenialReason ? { lastDenialReason: item.lastDenialReason } : {}),
        ...(item.summary ? { summary: item.summary.slice(0, 240) } : {}),
        ...(item.error ? { error: item.error.slice(0, 240) } : {}),
        ...(item.warnings.length > 0 ? { warnings: item.warnings } : {}),
      }));
      return {
        waveId: w.waveId,
        stepId: w.stepId,
        mode: w.mode,
        concurrency: w.concurrency,
        startedAt: new Date(w.startedAt).toISOString(),
        ...(w.finishedAt ? { finishedAt: new Date(w.finishedAt).toISOString() } : {}),
        active: !w.finishedAt,
        total: workers.length,
        running: workers.filter((x) => x.status === 'running').length,
        completed: workers.filter((x) => x.status === 'completed').length,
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
      subagentsAvailable: Boolean(subagents && provider),
      ...(provider ? { providerName: provider.name } : {}),
      activeWorkers,
      ...(activeWave ? { activeWave } : {}),
      recentWaves: snapshots.slice(0, 5),
    };
  }

  /** Reset state (used in tests and plugin teardown). */
  reset(): void {
    for (const w of this.activeByChildId.values()) {
      w.cancelReason = 'parent_abort';
      w.abortController.abort();
      if (w.activation) {
        void w.activation.dispose().catch(() => {});
      }
    }
    this.activeByChildId.clear();
    this.wavesByParent.clear();
    this.sessionSettings.clear();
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
