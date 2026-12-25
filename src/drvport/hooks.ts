/**
 * Native DSH Cordis lifecycle hooks for the 23-step `drvport` / `.hm2b` pipeline
 * with transparent Windows-to-WSL bridging.
 *
 * Lifecycle hooks:
 * - `agent/created`       → restricts inherited tools via `agent.ctx.tools.restrict(...)` for
 *   managed parallel workers so disallowed tools are genuinely hidden from the worker LLM.
 * - `agent/turn-stopping` → automatic 23-step continuation via `agent.steer(...)` with
 *   same-step dedup (`turnBoundaryOf(session).lastStepStartSeq`), progress-aware anti-stall
 *   detection, bounded transient retries, and step-contract hints.
 * - `agent/error`         → bounded backoff auto-recovery for transient model/API/network
 *   failures on active drvport runs, falling back cleanly to `hm2b pause` on permanent errors.
 * - `tools/pre-execute`   → worker write-scope guardrail + fast-path protected state write guard
 *   (`.hm2b/runs/**`, `.hm2b/usage/**`, `.hm2b/latest.json`, `workflows/*.yaml`).
 * - `agent/disposed`      → cleans up per-session state and pending recovery timers.
 *
 * Inert when the resolved target (WSL or local) has no `.hm2b/` directory:
 * zero child processes are spawned for non-drvport sessions.
 */
import crypto from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import type { Context } from '@deepseek-ai/cordis';
import type { Agent, AgentRegistry } from '@deepseek-ai/dsh-agent';
import type { PreToolDecision, ToolExecution, ToolsService } from '@deepseek-ai/dsh-tools';
import { readService, resolveSessionDirectory } from '../dsh/tool-adapter.js';
import {
  isDrvportInstalledInTarget,
  isDrvportInstalledSync,
  runHm2bInTarget,
  runHookShimInTarget,
  type TargetExecResult,
} from '../wsl/bridge.js';
import {
  parseWslUncPath,
  resolveDrvportTarget,
  type DrvportExecutionTarget,
} from '../wsl/target.js';
import { drvportParallelManager, RECOMMENDED_PARALLEL_STEPS } from './parallel.js';
import { formatLedgerSummary, readDriverBatchLedger, runDriverBatch } from './driver-batch.js';
import {
  AIBURN_BURN_SAFE_PROTOCOL,
  extractCommandCdDir,
  extractCommandProjectRoot,
  extractCommandText,
  extractHm2bSubmitStep,
  guardAiBurnRestartCommand,
  guardHm2bSubmit,
  guardPowerCycleCommand,
  resetPowerCycleGuard,
} from './anti-fraud.js';
import { isWorkerToolVisible, WORKER_FORBIDDEN_TOOLS } from './parallel-policy.js';
import { COVERAGE_HINTS } from './coverage.js';
import { isActiveStatus, parseJsonLine, queryRunStatus } from './status.js';
export { isActiveStatus, parseJsonLine, parseStatus, type ParsedDrvportStatus } from './status.js';

export const SHIM_REL_PATH = path.join('.hm2b', 'shims', 'hook.mjs');
export const RUNNER_REL_PATH = path.join('.hm2b', 'bin', 'hm2b.js');
export const RUNNER_CMD = 'node .hm2b/bin/hm2b.js';
/** Safety ceiling on total automatic continuations across an entire 23-step multi-batch run. */
export const INJECTION_CAP = 256;
/** Max consecutive zero-progress stall re-wakes on the same `(runId, stepId)` before stopping. */
export const PER_STEP_STALL_CAP = 4;
/** Backward-compatible alias for `PER_STEP_STALL_CAP`. */
export const PER_STEP_INJECTION_CAP = PER_STEP_STALL_CAP;
/** Safety ceiling on total continuations (even with progress) for a single `(runId, stepId)`, aligned with `hook.mjs --cap`. */
export const PER_STEP_TOTAL_CAP = 64;
/** Max automatic recovery attempts for transient `agent/error` failures on the same step. */
export const MAX_ERROR_RETRIES = 3;

const HM2B_DIR = '.hm2b';
const DEFAULT_SHIM_RETRY_DELAYS_MS = [400, 1000];
const DEFAULT_ERROR_RETRY_DELAYS_MS = [5_000, 15_000, 45_000];
const NEGATIVE_INSTALL_CACHE_TTL_MS = 10_000;

/** Targets previously confirmed to have `.hm2b/` installed (enables async fallback after transient UNC glitches). */
const knownDrvportTargets = new Set<string>();
const negativeInstallCache = new Map<string, number>();

export interface DrvportRuntime {
  shimPath: string;
  runnerScriptPath: string;
  runnerCmd: string;
  projectRoot: string;
  pluginData: string;
  target: DrvportExecutionTarget;
}

export interface DrvportIdleState {
  lastKey: string | null;
  lastTurn: number | null;
  lastStepSeq: number | null;
  pendingKey: string | null;
  injections: Map<string, number>;
  stepInjections: Map<string, number>;
  consecutiveStalls: Map<string, number>;
  progressCount: number;
  lastProgressCount: number;
  lastProgressToken: string | number | null;
  errorRetries: Map<string, number>;
  activeRecovery?: AbortController;
}

export interface TurnStoppingResult {
  injected: boolean;
  reason: string;
  runId: string | null;
  stepId: string | null;
  text?: string;
  autoPaused?: boolean;
}

export interface AgentErrorRecoveryResult {
  action: 'ignored' | 'retried' | 'paused';
  reason: string;
  runId: string | null;
  stepId: string | null;
  attempt?: number;
}

export interface GuardToolResult {
  blocked: boolean;
  reason?: string;
}

type AgentUserMessage = Parameters<Agent['steer']>[0];

function createSteerMessage(text: string): AgentUserMessage {
  return Object.freeze({
    id: crypto.randomUUID(),
    role: 'user',
    content: Object.freeze([Object.freeze({ type: 'text', text })]),
    source: Object.freeze({ kind: 'user' }),
  }) as unknown as AgentUserMessage;
}

function targetCacheKey(target: DrvportExecutionTarget): string {
  return target.mode === 'wsl' ? `wsl:${target.distro}:${target.linuxWorkdir}` : `local:${target.linuxWorkdir}`;
}

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<boolean> {
  if (ms <= 0) return Promise.resolve(!signal?.aborted);
  if (signal?.aborted) return Promise.resolve(false);
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve(false);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve(true);
    }, ms);
    timer.unref?.();
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export function defaultRuntime(
  overrides: Partial<Omit<DrvportRuntime, 'target'>> & { target?: DrvportExecutionTarget } = {},
): DrvportRuntime {
  const target: DrvportExecutionTarget = overrides.target ?? {
    mode: 'local',
    linuxWorkdir: overrides.projectRoot ?? '.',
    hostWorkspaceDir: overrides.projectRoot ?? '.',
    source: 'local',
  };
  const projectRoot = overrides.projectRoot ?? target.linuxWorkdir;
  const hostFsRoot = target.mode === 'wsl' ? target.uncPath : projectRoot;
  return {
    shimPath: overrides.shimPath ?? path.join(projectRoot, SHIM_REL_PATH),
    runnerScriptPath: overrides.runnerScriptPath ?? path.join(projectRoot, RUNNER_REL_PATH),
    runnerCmd: overrides.runnerCmd ?? RUNNER_CMD,
    projectRoot,
    pluginData: overrides.pluginData ?? path.join(hostFsRoot, '.hm2b', 'runs', '.hooks'),
    target,
  };
}

export function isDrvportProject(projectRootOrTarget: string | DrvportExecutionTarget): boolean {
  try {
    if (typeof projectRootOrTarget === 'string') {
      return existsSync(path.join(projectRootOrTarget, HM2B_DIR));
    }
    if (projectRootOrTarget.mode === 'local') {
      const present = existsSync(path.join(projectRootOrTarget.linuxWorkdir, HM2B_DIR));
      if (present) knownDrvportTargets.add(targetCacheKey(projectRootOrTarget));
      return present;
    }
    const present =
      isDrvportInstalledSync(projectRootOrTarget).installed ||
      existsSync(path.join(projectRootOrTarget.uncPath, HM2B_DIR));
    if (present) {
      knownDrvportTargets.add(targetCacheKey(projectRootOrTarget));
      negativeInstallCache.delete(targetCacheKey(projectRootOrTarget));
    }
    return present;
  } catch {
    return false;
  }
}

/**
 * Async-capable drvport project detector:
 * - Instant sync check first (zero subprocess overhead in happy path).
 * - In WSL mode, if sync UNC check misses (e.g. transient 9P hiccup), falls back to
 *   `isDrvportInstalledInTarget` ONLY for explicit/bound/previously-known drvport targets
 *   with a short negative cache so unrelated Windows workspaces never trigger WSL cold starts.
 */
export async function isDrvportProjectAsync(
  target: DrvportExecutionTarget,
  signal?: AbortSignal,
): Promise<boolean> {
  if (isDrvportProject(target)) return true;
  if (target.mode !== 'wsl' || signal?.aborted) return false;

  const key = targetCacheKey(target);
  const explicitlyTargeted =
    target.source === 'unc-workspace' ||
    target.source === 'binding' ||
    target.source === 'config' ||
    knownDrvportTargets.has(key);
  if (!explicitlyTargeted) return false;

  const negAt = negativeInstallCache.get(key);
  if (negAt !== undefined && Date.now() - negAt < NEGATIVE_INSTALL_CACHE_TTL_MS) {
    return false;
  }

  try {
    const state = await isDrvportInstalledInTarget(target);
    if (state.installed) {
      knownDrvportTargets.add(key);
      negativeInstallCache.delete(key);
      return true;
    }
    negativeInstallCache.set(key, Date.now());
    return false;
  } catch {
    return false;
  }
}

export function createIdleState(): DrvportIdleState {
  return {
    lastKey: null,
    lastTurn: null,
    lastStepSeq: null,
    pendingKey: null,
    injections: new Map(),
    stepInjections: new Map(),
    consecutiveStalls: new Map(),
    progressCount: 0,
    lastProgressCount: 0,
    lastProgressToken: null,
    errorRetries: new Map(),
  };
}

/**
 * Record observable forward progress for a session (tool executions, parallel waves,
 * file writes) so healthy multi-batch steps reset their consecutive stall counter.
 * Does NOT wipe `errorRetries` by default so repeated read/grep + API-error loops
 * cannot retry indefinitely overnight.
 */
export function markSessionProgress(
  state: DrvportIdleState,
  options?: { resetErrorRetries?: boolean },
): void {
  state.progressCount += 1;
  if (options?.resetErrorRetries) {
    state.errorRetries.clear();
  }
}

export function parseStepId(text: unknown): string | null {
  if (typeof text !== 'string') return null;
  const match = /--step\s+["'`]?([^\s"'`]+)/.exec(text);
  return match === null ? null : match[1];
}

export function injectionKey(runId: string, stepId: string): string {
  return `${runId}::${stepId}`;
}

function appendTrace(runtime: DrvportRuntime, entry: Record<string, unknown>): void {
  try {
    const dir = path.join(runtime.pluginData, 'trace');
    mkdirSync(dir, { recursive: true });
    // In WSL mode, `hook.mjs` writes to `dsh.jsonl` from inside Linux; write host-side traces
    // to a dedicated `dsh-host.jsonl` file so Windows 9P and Linux never concurrently append
    // to the same JSONL file (prevents NUL-byte line corruption).
    const fileName = runtime.target.mode === 'wsl' ? 'dsh-host.jsonl' : 'dsh.jsonl';
    appendFileSync(
      path.join(dir, fileName),
      `${JSON.stringify({ time: new Date().toISOString(), ...entry })}\n`,
    );
  } catch {
    // trace is diagnostic only
  }
}

async function stopViaShim(
  runtime: DrvportRuntime,
  sessionId: string,
  cap: number,
  signal?: AbortSignal,
  retryDelaysMs: number[] = DEFAULT_SHIM_RETRY_DELAYS_MS,
): Promise<TargetExecResult> {
  const args = [
    'stop',
    '--agent-id',
    'dsh',
    '--event',
    'stop',
    '--format',
    'plain',
    '--runner-cmd',
    runtime.runnerCmd,
    '--project-root',
    runtime.projectRoot,
    '--session-id',
    sessionId,
    '--cap',
    String(cap),
  ];

  let lastResult: TargetExecResult = { exitCode: 1, stdout: '', stderr: 'not executed' };
  for (let attempt = 0; attempt <= retryDelaysMs.length; attempt += 1) {
    if (signal?.aborted) {
      return { exitCode: 1, stdout: '', stderr: 'aborted' };
    }
    lastResult = await runHookShimInTarget(runtime.target, args, { signal });
    if (lastResult.exitCode === 0 && !lastResult.timedOut) {
      return lastResult;
    }
    if (signal?.aborted) return lastResult;
    if (attempt < retryDelaysMs.length) {
      const ok = await sleepAbortable(retryDelaysMs[attempt], signal);
      if (!ok) return lastResult;
    }
  }
  return lastResult;
}

/**
 * Normalize tool_input paths when forwarding to WSL `hook.mjs pre-tool-use`:
 * converts `\\wsl.localhost\<distro>\...` UNC paths to Linux absolute paths so
 * protected-path checks work identically for both `oh_wsl_fs` and DSH built-in tools.
 */
function normalizeToolInputForTarget(toolName: string, toolInput: unknown, target: DrvportExecutionTarget): unknown {
  if (target.mode !== 'wsl' || !toolInput || typeof toolInput !== 'object') {
    return toolInput;
  }
  const mapValue = (val: unknown): unknown => {
    if (typeof val === 'string') {
      const unc = parseWslUncPath(val);
      if (unc && unc.distro.toLowerCase() === target.distro.toLowerCase()) {
        return unc.linuxPath;
      }
      return val;
    }
    if (Array.isArray(val)) return val.map(mapValue);
    if (val && typeof val === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
        out[k] = mapValue(v);
      }
      return out;
    }
    return val;
  };
  // For read-only oh_wsl_fs ops, strip path fields so reads are never flagged as writes
  if (toolName === 'oh_wsl_fs') {
    const op = (toolInput as Record<string, unknown>).op;
    if (op === 'read' || op === 'list' || op === 'glob' || op === 'grep') {
      return {};
    }
  }
  return mapValue(toolInput);
}

/**
 * Build concise step-specific contract hints appended on continuation so even after
 * long overnight context compaction, the agent stays aligned with `hm2b` gate contracts.
 */
function buildStepContinuationHints(stepId: string, sessionId: string, target: DrvportExecutionTarget): string[] {
  const hints: string[] = [];
  if (target.mode === 'wsl') {
    hints.push(
      `[WSL 桥接提示：当前运行在 WSL (${target.distro}) 目录 ${target.linuxWorkdir}，请使用 oh_wsl_exec / oh_wsl_fs 执行 Linux 命令与源码编辑，宿主机串口/烧录可使用本地工具。]`,
    );
  }
  const parallelSettings = drvportParallelManager.getSettings(sessionId, target.hostWorkspaceDir);
  const recMode = RECOMMENDED_PARALLEL_STEPS[stepId];
  if (parallelSettings.enabled && recMode) {
    hints.push(
      `[DSH 可选并发加速提示：当前会话已显式开启并发模式（上限 ${parallelSettings.maxConcurrency}）。在 \`${stepId}\` 批内如有多款驱动/模块可调用 \`oh_drvport_parallel\`（action="run", step_id="${stepId}", mode="${recMode}"，\`write_paths\` 须含 \`.drvport/evidence/fetch.json\` 实际 SDK 前缀）拆片加速，复杂驱动仍建议主控串行；因分片无 Shell 权限，每波返回后主控**必须**逐款补跑 \`nm -u\`、\`hal-seq\`、\`native-static-check.mjs\` 与增量 \`.o\` 编译验证再开下一批。板测受限仍须继续迁移，仅隔离台账确认 hardware_blocked 的款并留痕，勿调用全局 pause。]`,
    );
  }
  if (stepId === 'driver-port' && !parallelSettings.enabled) {
    hints.push(
      '[DSH 默认单代理逐款验收提示：以 `logs/hm2b/<run_id>/driver-batch/ledger.json` 与 `[DSH_NEXT]` 工作单为准逐款推进（`$Q=logs/hm2b/<run_id>/driver-batch`）：读取 `$Q/plans/<driver>.md`、`$Q/static/<driver>/map.txt` 后补齐源码/回调/登记，执行 `node "$Q/main.mjs" --compile` 自动增量编译并取下一款；`deferred` 款用 `--requeue <driver>` 重新入队，按全清单逐款迁移，board_limited 仍须迁移，probe_repair 先修复并重编。只有通过 `classifyBlocker` 的硬件 blocker（kind+reason+可回查 evidence）才能隔离，占位/残余/未完成/覆盖缺口必须重写，切勿全局 pause。]',
    );
  }
  if (stepId === 'build') {
    hints.push(
      '[DSH 构建前提示：全量运行先用 node "$Q/main.mjs" --auto 执行本轮整机编译，读取 $Q/build/relink.json 的路径、摘要及 compile_log，以新镜像做 upgcmd 预检并冻结本轮计划。任何源码修改后必须重新执行。编译前核查最新 `$SDK/.config` 对照板级 `pinmux.c` 无引脚冲突，且未加密 SPI-NAND 未开启 `CONFIG_AIC_SPIENC_QSPI0`。]',
    );
  } else if (stepId === 'integrate') {
    hints.push(
      '[DSH 集成提示：确保 H-06 `aic_native_dev.c` / `aic_native_init.c` 已实际参与编译链接并由 `nm` 验证强符号，禁止静态空壳。]',
    );
  } else if (stepId === 'consume') {
    hints.push(
      '[DSH 消费面提示：须完成全部消费面迁移并清零 `consumerForbid` 禁用符号，严禁仅拿干净样本文件冒充完成。]',
    );
  } else if (stepId === 'burn') {
    hints.push(
      `[DSH 无人值守烧录提示：烧录前先续期 \`--ttl\`（如 1800s–3600s）的 \`bench-lock\`，并核查 \`output/<variant>/.config\` 与最新 \`$SDK/.config\` 对照 \`pinmux.c\` 无冲突；\`flash-gate\` 通过时直接烧录，勿停等 \`burn_approval\`。${AIBURN_BURN_SAFE_PROTOCOL}]`,
    );
  } else if (stepId === 'cases') {
    hints.push(
      '[DSH 用例验收提示：`cases` 为单板串口独占实测，请严格区分单边 native FAIL（需修复重编重测）与双边均受限/无硬件（留痕记 `SKIP`），严禁占位 fixture；对可能持续刷屏不返回的 CLI（如 `cir` / `qep` / 原版 `test_i2s_loopback`）务必限时采集并及时 `reboot` 恢复，避免卡死串口。]',
    );
  } else if (stepId === 'closeout') {
    hints.push(
      '[DSH 收尾契约提示：若 `.drvport/native-final-state.json` 中存在任何合法 `verdict: "SKIP"` 驱动，严禁提交 `facts.final: true`（请省略或设 `false`，并提供非空 `facts.trim_note` 或 `trim_switch`），且保持 `verification_plan.mode` 在 `build`/`cases`/`closeout` 间一致为 `"batch"`。]',
    );
  }
  if (COVERAGE_HINTS[stepId]) hints.push(COVERAGE_HINTS[stepId]);
  return hints;
}

/** Build a concise continuation from `--review` output when no ledger file is readable. */
function extractBatchFallbackHint(text: string): string | null {
  const lines = text.split(/\r?\n/);
  const summary = lines.find((line) => line.trim().startsWith('[DSH 逐款续推]'))?.trim();
  const nextLine = lines.filter((line) => line.trim().startsWith('[DSH_NEXT]')).pop()?.trim();
  if (summary) return [summary, nextLine].filter(Boolean).join('\n');
  if (nextLine) {
    const raw = nextLine.replace(/^\[DSH_NEXT\]\s*/, '');
    try {
      const next = JSON.parse(raw) as Record<string, unknown> | null;
      if (next && typeof next === 'object' && next.driver) {
        const issue = Array.isArray(next.issues) && next.issues.length ? `；问题：${String(next.issues[0])}` : '';
        return `[DSH 逐款续推] 当前款 ${String(next.driver)}（action=${String(next.action ?? 'author')}，attempt ${String(next.attempt ?? '?')}/${String(next.max_attempts ?? '?')}，failure_class=${String(next.failure_class ?? 'none')}${issue}）；下一步：按工作单补源码/回调/登记后执行 node "$Q/main.mjs" --compile（Q=logs/hm2b/<run_id>/driver-batch）\n${nextLine}`;
      }
      return `[DSH 逐款续推] ${next ? '' : '当前无待处理款（next=null），核对 deferred/hardware_blocked 后提交本步'}\n${nextLine}`.trim();
    } catch {
      return nextLine;
    }
  }
  return null;
}

/**
 * One DSH `agent/turn-stopping` tick. Never throws so a hook failure can never wedge a session.
 */
export async function handleTurnStopping(params: {
  sessionId: string | null;
  steer: (text: string) => void | Promise<void>;
  state?: DrvportIdleState;
  runtime?: DrvportRuntime;
  cap?: number;
  perStepCap?: number;
  perStepTotalCap?: number;
  turn?: number;
  stepSeq?: number | null;
  progressToken?: string | number;
  retryDelaysMs?: number[];
  signal?: AbortSignal;
}): Promise<TurnStoppingResult> {
  const {
    sessionId,
    steer,
    state = createIdleState(),
    runtime = defaultRuntime(),
    cap = INJECTION_CAP,
    perStepCap = PER_STEP_STALL_CAP,
    perStepTotalCap = PER_STEP_TOTAL_CAP,
    turn,
    stepSeq,
    progressToken,
    retryDelaysMs = DEFAULT_SHIM_RETRY_DELAYS_MS,
    signal,
  } = params;

  const stepInjections = state.stepInjections ?? (state.stepInjections = new Map<string, number>());
  const consecutiveStalls = state.consecutiveStalls ?? (state.consecutiveStalls = new Map<string, number>());
  const errorRetries = state.errorRetries ?? (state.errorRetries = new Map<string, number>());
  const shimCap = Math.max(1, Math.min(cap, perStepTotalCap));

  // Deduplicate ONLY exact same-step bursts (in DSH, `agent.steer()` inside `agent/turn-stopping`
  // executes another *step* inside the SAME `turn`, so `stepSeq` advances while `turn` stays equal).
  const isDuplicateTick = (key: string): boolean => {
    if (state.pendingKey === key) return true;
    if (typeof stepSeq === 'number') {
      return state.lastKey === key && state.lastTurn === (turn ?? null) && state.lastStepSeq === stepSeq;
    }
    if (
      turn !== undefined &&
      state.lastKey === key &&
      state.lastTurn === turn &&
      state.lastStepSeq === null &&
      state.progressCount === state.lastProgressCount
    ) {
      return true;
    }
    return false;
  };

  // Determine effective consecutive zero-progress stall count on `key`:
  // resets to 0 whenever the step advanced, tool/wave progress happened, or progressToken changed.
  const effectiveStallCount = (key: string): number => {
    if (state.lastKey !== key) return 0;
    if (state.progressCount !== state.lastProgressCount) return 0;
    if (progressToken !== undefined && state.lastProgressToken !== null && progressToken !== state.lastProgressToken) {
      return 0;
    }
    return consecutiveStalls.get(key) ?? 0;
  };

  const autoPauseOnCap = async (
    runId: string,
    stepId: string,
    reason: 'step-capped' | 'step-total-capped' | 'capped',
    detail: string,
  ): Promise<boolean> => {
    try {
      const pauseArgs = [
        'pause',
        ...(sessionId?.trim() ? ['--session-id', sessionId.trim()] : []),
        '--wait-for-user',
        '--reason-code',
        'code_failure',
        '--note',
        detail,
      ];
      const pauseRes = await runHm2bInTarget(
        runtime.target,
        pauseArgs,
        { timeoutMs: 12_000, signal },
      );
      if (pauseRes.exitCode === 0) return true;
      const combined = `${pauseRes.stdout}\n${pauseRes.stderr}`;
      return /run is not running:\s*paused/i.test(combined);
    } catch {
      return false;
    } finally {
      void runId;
      void stepId;
      void reason;
    }
  };

  try {
    if (signal?.aborted) {
      return { injected: false, reason: 'aborted', runId: null, stepId: null };
    }
    if (!sessionId || sessionId.trim() === '') {
      appendTrace(runtime, { hook: 'idle', session_id: null, delivered: false, reason: 'no-session' });
      return { injected: false, reason: 'no-session', runId: null, stepId: null };
    }
    if (!(await isDrvportProjectAsync(runtime.target, signal))) {
      return { injected: false, reason: 'drvport-not-installed', runId: null, stepId: null };
    }

    const before = await queryRunStatus(runtime.target, sessionId, signal, { retryDelaysMs });
    if (isActiveStatus(before)) {
      const key = injectionKey(before.runId, before.stepId);
      if (isDuplicateTick(key)) {
        appendTrace(runtime, {
          hook: 'idle',
          session_id: sessionId,
          run_id: before.runId,
          step_id: before.stepId,
          turn: turn ?? null,
          step_seq: stepSeq ?? null,
          delivered: false,
          reason: 'duplicate',
        });
        return { injected: false, reason: 'duplicate', runId: before.runId, stepId: before.stepId };
      }
      if (effectiveStallCount(key) >= perStepCap) {
        const autoPaused = await autoPauseOnCap(
          before.runId,
          before.stepId,
          'step-capped',
          `步骤 ${before.stepId} 连续 ${perStepCap} 次无进展停滞，已自动暂停以避免整夜空转（请检查后 /hm2b-resume）。`,
        );
        appendTrace(runtime, {
          hook: 'idle',
          session_id: sessionId,
          run_id: before.runId,
          step_id: before.stepId,
          delivered: false,
          reason: 'step-capped',
          per_step_cap: perStepCap,
          auto_paused: autoPaused,
        });
        return { injected: false, reason: 'step-capped', runId: before.runId, stepId: before.stepId, autoPaused };
      }
      if ((stepInjections.get(key) ?? 0) >= perStepTotalCap) {
        const autoPaused = await autoPauseOnCap(
          before.runId,
          before.stepId,
          'step-total-capped',
          `步骤 ${before.stepId} 达到单步续推上限（${perStepTotalCap} 次），已自动暂停（请检查进度后 /hm2b-resume）。`,
        );
        appendTrace(runtime, {
          hook: 'idle',
          session_id: sessionId,
          run_id: before.runId,
          step_id: before.stepId,
          delivered: false,
          reason: 'step-total-capped',
          per_step_total_cap: perStepTotalCap,
          auto_paused: autoPaused,
        });
        return { injected: false, reason: 'step-total-capped', runId: before.runId, stepId: before.stepId, autoPaused };
      }
      if ((state.injections.get(before.runId) ?? 0) >= cap) {
        const autoPaused = await autoPauseOnCap(
          before.runId,
          before.stepId,
          'capped',
          `Run ${before.runId} 达到总续推上限（${cap} 次），已自动暂停（请检查后 /hm2b-resume）。`,
        );
        appendTrace(runtime, {
          hook: 'idle',
          session_id: sessionId,
          run_id: before.runId,
          step_id: before.stepId,
          delivered: false,
          reason: 'capped',
          cap,
          auto_paused: autoPaused,
        });
        return { injected: false, reason: 'capped', runId: before.runId, stepId: before.stepId, autoPaused };
      }
    }

    const stopped = await stopViaShim(runtime, sessionId, shimCap, signal, retryDelaysMs);
    if (signal?.aborted) {
      return { injected: false, reason: 'aborted', runId: null, stepId: null };
    }
    const text = typeof stopped.stdout === 'string' ? stopped.stdout.trimEnd() : '';
    if (stopped.exitCode !== 0) {
      appendTrace(runtime, {
        hook: 'idle',
        session_id: sessionId,
        delivered: false,
        reason: `shim-exit-${stopped.exitCode}`,
        stderr: stopped.stderr?.trim() ?? '',
      });
      return { injected: false, reason: 'hook-failed', runId: null, stepId: null };
    }
    if (text.trim() === '') {
      appendTrace(runtime, { hook: 'idle', session_id: sessionId, delivered: false, reason: 'no-run' });
      return { injected: false, reason: 'no-run', runId: null, stepId: null };
    }

    // Avoid a redundant WSL round-trip when `before` already resolved the active `(runId, stepId)`
    // matching the shim output; otherwise query post-shim status and fall back to `before` if transient null.
    const parsedStepFromText = parseStepId(text);
    const beforeMatches =
      isActiveStatus(before) &&
      (parsedStepFromText === null || parsedStepFromText === before.stepId);
    const status = beforeMatches
      ? before
      : await queryRunStatus(runtime.target, sessionId, signal, { retryDelaysMs });
    const runId = isActiveStatus(status)
      ? status.runId
      : isActiveStatus(before)
        ? before.runId
        : null;
    const stepId = isActiveStatus(status)
      ? status.stepId
      : parsedStepFromText ?? (isActiveStatus(before) ? before.stepId : null);
    if (runId === null || stepId === null) {
      appendTrace(runtime, { hook: 'idle', session_id: sessionId, delivered: false, reason: 'unresolved-run' });
      return { injected: false, reason: 'unresolved-run', runId, stepId, text };
    }

    const key = injectionKey(runId, stepId);
    if (isDuplicateTick(key)) {
      appendTrace(runtime, {
        hook: 'idle',
        session_id: sessionId,
        run_id: runId,
        step_id: stepId,
        turn: turn ?? null,
        step_seq: stepSeq ?? null,
        delivered: false,
        reason: 'duplicate',
      });
      return { injected: false, reason: 'duplicate', runId, stepId, text };
    }

    const stallCount = effectiveStallCount(key);
    if (stallCount >= perStepCap) {
      const autoPaused = await autoPauseOnCap(
        runId,
        stepId,
        'step-capped',
        `步骤 ${stepId} 连续 ${perStepCap} 次无进展停滞，已自动暂停以避免整夜空转（请检查后 /hm2b-resume）。`,
      );
      appendTrace(runtime, {
        hook: 'idle',
        session_id: sessionId,
        run_id: runId,
        step_id: stepId,
        delivered: false,
        reason: 'step-capped',
        per_step_cap: perStepCap,
        auto_paused: autoPaused,
      });
      return { injected: false, reason: 'step-capped', runId, stepId, text, autoPaused };
    }

    const stepTotal = stepInjections.get(key) ?? 0;
    if (stepTotal >= perStepTotalCap) {
      const autoPaused = await autoPauseOnCap(
        runId,
        stepId,
        'step-total-capped',
        `步骤 ${stepId} 达到单步续推上限（${perStepTotalCap} 次），已自动暂停（请检查进度后 /hm2b-resume）。`,
      );
      appendTrace(runtime, {
        hook: 'idle',
        session_id: sessionId,
        run_id: runId,
        step_id: stepId,
        delivered: false,
        reason: 'step-total-capped',
        per_step_total_cap: perStepTotalCap,
        auto_paused: autoPaused,
      });
      return { injected: false, reason: 'step-total-capped', runId, stepId, text, autoPaused };
    }

    const count = state.injections.get(runId) ?? 0;
    if (count >= cap) {
      const autoPaused = await autoPauseOnCap(
        runId,
        stepId,
        'capped',
        `Run ${runId} 达到总续推上限（${cap} 次），已自动暂停（请检查后 /hm2b-resume）。`,
      );
      appendTrace(runtime, {
        hook: 'idle',
        session_id: sessionId,
        run_id: runId,
        step_id: stepId,
        delivered: false,
        reason: 'capped',
        cap,
        auto_paused: autoPaused,
      });
      return { injected: false, reason: 'capped', runId, stepId, text, autoPaused };
    }

    if (signal?.aborted) {
      return { injected: false, reason: 'aborted', runId, stepId, text };
    }

    const hints: string[] = [];
    if (stallCount >= 1) {
      hints.push(
        `[防卡死续推指令 — 步骤 \`${stepId}\` 连续第 ${stallCount + 1}/${perStepCap} 次零进展唤醒]`,
        `检测到你上一轮未执行有效工具推进、未调用 \`hm2b submit\` 且未调用 \`hm2b pause\` 就结束了回复，导致 run 停在 \`running\` 态空转。请立即执行实际动作，严禁只发文字说明就停住：`,
        `1. 若本步仍可推进：按 Plan A 与下方 \`[DSH 逐款续推]\` / \`[DSH_NEXT]\` 工作单执行（\`$Q=logs/hm2b/<run_id>/driver-batch\`）。\`action=author\` 时读 \`$Q/plans/<driver>.md\` 与 \`$Q/static/<driver>/map.txt\` 补齐源码/回调/登记后执行 \`node "$Q/main.mjs" --compile\`；\`action=compile\` 直接执行 \`--compile\` 自动编译并取下一款；\`deferred\` 款用 \`node "$Q/main.mjs" --requeue <driver>\` 重新入队。清单中每款可用驱动均须完成迁移并注册，board_limited 仍须迁移，probe_repair 先修复再编译。仅通过共享硬件 blocker 判定（kind+reason+可回查 evidence）的款可隔离，占位/残余/未完成/覆盖缺口必须重写；勿调用全局 pause。整步收束后提交 \`node .hm2b/bin/hm2b.js submit --step ${stepId}\`；`,
        `2. 仅当确属阻塞整条流水线的全局人工事项（如整板断连/需物理按键进入 BROM/需用户决策）无法继续时，**必须立即执行** \`node .hm2b/bin/hm2b.js pause --session-id ${JSON.stringify(sessionId)} --wait-for-user --reason-code <hardware_missing|code_failure|user_decision> --note "<明确原因>"\` 后再停止。`,
      );
    }
    hints.push(...buildStepContinuationHints(stepId, sessionId, runtime.target));
    if (['driver-port','build','cases','green-compare','closeout'].includes(stepId)) {
      const next = await runDriverBatch(runtime.target, sessionId, signal, { reviewStep: stepId });
      const planMissing = !!next && /返回\s*driver-port\s*重新生成计划|本轮驱动计划缺失/.test(next);
      if (planMissing) {
        hints.push(
          `[DSH 逐款续推 — 计划缺失] 本轮 driver-batch 的 plan.json 不存在，\`${stepId}\` 步无法继续逐款续推；请返回 driver-port 重新生成计划（\`node .hm2b/bin/hm2b.js submit --step driver-port\`，必要时先重新 run/resume 到 driver-port），不要直接提交 \`${stepId}\`。`,
        );
      } else if (next) {
        let ledger = readDriverBatchLedger(runtime.target, runId, stepId);
        // green-compare/closeout reuse the cases ledger (the executor writes
        // step-scoped ledgers only for cases); relabel for the current step so
        // the steer still reports 已完成 N/38 + current driver/attempt/action.
        if (!ledger && (stepId === 'green-compare' || stepId === 'closeout')) {
          const casesLedger = readDriverBatchLedger(runtime.target, runId, 'cases');
          if (casesLedger) ledger = { ...casesLedger, step: stepId };
        }
        if (ledger) {
          hints.push(formatLedgerSummary(ledger));
          hints.push(`[DSH_NEXT] ${JSON.stringify(ledger.next ?? null)}`);
        } else {
          const fallback = extractBatchFallbackHint(next);
          hints.push(fallback ?? next);
        }
      }
    }
    const effectiveSteerText = hints.length > 0 ? `${hints.join('\n')}\n\n${text}` : text;

    state.pendingKey = key;
    try {
      await steer(effectiveSteerText);
    } finally {
      if (state.pendingKey === key) state.pendingKey = null;
    }
    state.lastKey = key;
    state.lastTurn = turn ?? null;
    state.lastStepSeq = typeof stepSeq === 'number' ? stepSeq : null;
    state.lastProgressCount = state.progressCount;
    if (progressToken !== undefined) state.lastProgressToken = progressToken;
    state.injections.set(runId, count + 1);
    stepInjections.set(key, stepTotal + 1);
    consecutiveStalls.set(key, stallCount + 1);
    void errorRetries;

    appendTrace(runtime, {
      hook: 'idle',
      session_id: sessionId,
      run_id: runId,
      step_id: stepId,
      turn: turn ?? null,
      step_seq: stepSeq ?? null,
      delivered: true,
      agent: status?.agent ?? 'drvport-architect',
      injection: count + 1,
      step_injection: stepTotal + 1,
      stall_count: stallCount + 1,
    });
    return { injected: true, reason: 'injected', runId, stepId, text: effectiveSteerText };
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    try {
      appendTrace(runtime, { hook: 'idle', delivered: false, reason: `error:${msg}` });
    } catch {
      // never throw out of turn-stopping
    }
    return { injected: false, reason: `error:${msg}`, runId: null, stepId: null };
  }
}

/**
 * Classify an `agent/error` payload into user-cancelled, permanently unrecoverable,
 * or transient/retryable (network, rate-limit, 5xx, stream drop, timeout).
 */
export function classifyAgentError(error: unknown): 'cancelled' | 'permanent' | 'transient' {
  const errObj = error && typeof error === 'object' ? (error as Record<string, unknown>) : null;
  const name = typeof errObj?.name === 'string' ? errObj.name : '';
  const code = typeof errObj?.code === 'string' ? errObj.code : '';
  const status = typeof errObj?.status === 'number' ? errObj.status : typeof errObj?.statusCode === 'number' ? errObj.statusCode : null;
  const message =
    error instanceof Error
      ? error.message
      : typeof errObj?.message === 'string'
        ? errObj.message
        : String(error ?? '');
  const combined = `${name} ${code} ${message}`;

  const isAbortWord =
    name === 'AbortError' ||
    /\b(aborted|cancelled|canceled|user[_ ]?cancel|disposed)\b/i.test(combined);
  if (isAbortWord) {
    // Provider/HTTP timeouts and dropped connections often surface as AbortError
    // ("Request aborted due to timeout", "stream aborted", "connection aborted").
    // Treat those as retryable transient errors so overnight runs self-heal.
    const isNetworkOrTimeoutAbort =
      /\b(timeout|timed[\s_-]?out|deadline|econnaborted|socket|stream|connection|server|upstream|gateway|network|fetch)\b/i.test(
        combined,
      ) && !/\buser[_ ]?cancel/i.test(combined);
    if (isNetworkOrTimeoutAbort) {
      return 'transient';
    }
    return 'cancelled';
  }
  if (
    status === 401 ||
    status === 402 ||
    status === 403 ||
    /(?:\b(?:http|status|statuscode|code|error)\b[^\d\n]{0,8}(?:401|402|403)\b|\b(?:401|402|403)\s+(?:unauthorized|payment\s+required|forbidden)\b)/i.test(
      combined,
    ) ||
    /invalid[_ ]?api[_ ]?key|authentication|unauthorized|forbidden|insufficient[_ ]?(balance|quota|funds)|billing|account.*suspended|model[_ ]?not[_ ]?found|context[_ ]?length[_ ]?exceeded|maximum context length|prompt is too long/i.test(
      combined,
    )
  ) {
    return 'permanent';
  }
  return 'transient';
}

/**
 * Handle DSH `agent/error` for active drvport runs:
 * - Transient model/API/network errors: wait for agent idle + bounded backoff, re-check
 *   active run status, and wake via `followup(...)` so overnight runs self-heal.
 * - Permanent errors or exhausted retries: cleanly execute `hm2b pause --wait-for-user`
 *   so the run never sits silently wedged in `running` state.
 */
export async function handleAgentError(params: {
  sessionId: string | null;
  error: unknown;
  followup: (text: string) => void | Promise<void>;
  whenIdle?: () => Promise<void>;
  getStatus?: () => string | undefined;
  state?: DrvportIdleState;
  runtime?: DrvportRuntime;
  maxRetries?: number;
  retryDelaysMs?: number[];
  signal?: AbortSignal;
  onPermanentPause?: () => Promise<void> | void;
}): Promise<AgentErrorRecoveryResult> {
  const {
    sessionId,
    error,
    followup,
    whenIdle,
    getStatus,
    state = createIdleState(),
    runtime = defaultRuntime(),
    maxRetries = MAX_ERROR_RETRIES,
    retryDelaysMs = DEFAULT_ERROR_RETRY_DELAYS_MS,
    signal,
    onPermanentPause,
  } = params;

  const errMsg = error instanceof Error ? error.message : String(error ?? 'unknown error');
  const shortErr = errMsg.replace(/\s+/g, ' ').trim().slice(0, 220);

  try {
    if (!sessionId || !sessionId.trim()) {
      return { action: 'ignored', reason: 'no-session', runId: null, stepId: null };
    }
    if (signal?.aborted) {
      return { action: 'ignored', reason: 'aborted', runId: null, stepId: null };
    }
    const kind = classifyAgentError(error);
    if (kind === 'cancelled') {
      return { action: 'ignored', reason: 'cancelled', runId: null, stepId: null };
    }
    if (!(await isDrvportProjectAsync(runtime.target, signal))) {
      return { action: 'ignored', reason: 'drvport-not-installed', runId: null, stepId: null };
    }

    const status = await queryRunStatus(runtime.target, sessionId, signal);
    if (!isActiveStatus(status)) {
      return { action: 'ignored', reason: 'no-active-run', runId: null, stepId: null };
    }

    const key = injectionKey(status.runId, status.stepId);
    const errorRetries = state.errorRetries ?? (state.errorRetries = new Map<string, number>());
    const prevAttempts = errorRetries.get(key) ?? 0;

    if (kind === 'transient' && prevAttempts < maxRetries) {
      state.activeRecovery?.abort();
      const recoveryAc = new AbortController();
      state.activeRecovery = recoveryAc;
      const effSignal = signal ? AbortSignal.any([signal, recoveryAc.signal]) : recoveryAc.signal;

      try {
        // Wait for the errored turn driver to settle back to idle before queuing followup
        if (typeof whenIdle === 'function') {
          await Promise.race([
            whenIdle().catch(() => {}),
            sleepAbortable(10_000, effSignal),
          ]);
        }
        const delayMs = retryDelaysMs[Math.min(prevAttempts, Math.max(0, retryDelaysMs.length - 1))] ?? 2_000;
        const ok = await sleepAbortable(delayMs, effSignal);
        if (!ok || effSignal.aborted) {
          return { action: 'ignored', reason: 'aborted', runId: status.runId, stepId: status.stepId };
        }
        // If user or another flow already woke the agent, do not double-wake
        if (getStatus?.() === 'running') {
          return { action: 'ignored', reason: 'already-running', runId: status.runId, stepId: status.stepId };
        }
        // Confirm run is still active (user didn't pause/cancel during backoff)
        const recheck = await queryRunStatus(runtime.target, sessionId, effSignal);
        if (!isActiveStatus(recheck)) {
          return { action: 'ignored', reason: 'run-no-longer-active', runId: status.runId, stepId: status.stepId };
        }
        // Re-check abort / running status after async WSL recheck to prevent double-wake races
        if (effSignal.aborted) {
          return { action: 'ignored', reason: 'aborted', runId: recheck.runId, stepId: recheck.stepId };
        }
        if (getStatus?.() === 'running') {
          return { action: 'ignored', reason: 'already-running', runId: recheck.runId, stepId: recheck.stepId };
        }

        const attempt = prevAttempts + 1;
        errorRetries.set(key, attempt);
        const recoveryText = [
          `[自动错误恢复 — 第 ${attempt}/${maxRetries} 次重试]`,
          `上一轮模型/接口请求遇到瞬态异常（${shortErr}），当前 drvport run \`${recheck.runId}\` 仍停留在步骤 \`${recheck.stepId}\`。`,
          `请先快速检查当前工作区进度（避免重复已完成工作），随后继续推进步骤 \`${recheck.stepId}\` 直至提交 \`node .hm2b/bin/hm2b.js submit --step ${recheck.stepId}\`。`,
        ].join('\n');
        await followup(recoveryText);

        appendTrace(runtime, {
          hook: 'agent-error',
          session_id: sessionId,
          run_id: recheck.runId,
          step_id: recheck.stepId,
          delivered: true,
          reason: `retry-${attempt}`,
          error: shortErr,
        });
        return {
          action: 'retried',
          reason: `retry-${attempt}`,
          runId: recheck.runId,
          stepId: recheck.stepId,
          attempt,
        };
      } finally {
        if (state.activeRecovery === recoveryAc) {
          state.activeRecovery = undefined;
        }
      }
    }

    // Permanent error or transient retries exhausted: cleanly pause run so it is never silently wedged
    state.activeRecovery?.abort();
    try {
      await onPermanentPause?.();
    } catch {
      // best-effort worker cancellation before pausing run
    }
    const pauseNote =
      kind === 'permanent'
        ? `DSH 模型/接口不可恢复错误，已自动暂停：${shortErr}`
        : `DSH 连续 ${prevAttempts} 次自动错误恢复均失败，已自动暂停：${shortErr}`;
    await runHm2bInTarget(
      runtime.target,
      [
        'pause',
        '--session-id',
        sessionId,
        '--wait-for-user',
        '--reason-code',
        'code_failure',
        '--note',
        pauseNote,
      ],
      { timeoutMs: 15_000, signal },
    );
    appendTrace(runtime, {
      hook: 'agent-error',
      session_id: sessionId,
      run_id: status.runId,
      step_id: status.stepId,
      delivered: false,
      reason: kind === 'permanent' ? 'paused-permanent-error' : 'paused-retries-exhausted',
      error: shortErr,
    });
    return {
      action: 'paused',
      reason: kind === 'permanent' ? 'paused-permanent-error' : 'paused-retries-exhausted',
      runId: status.runId,
      stepId: status.stepId,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    appendTrace(runtime, { hook: 'agent-error', delivered: false, reason: `error:${msg}` });
    return { action: 'ignored', reason: `error:${msg}`, runId: null, stepId: null };
  }
}

/**
 * Tools known to never mutate workspace files (safe to bypass `.hm2b` write-guard
 * so read-only inspection of `.hm2b/` artifacts is never falsely denied and avoids
 * unnecessary `wsl.exe` round-trips on every read/grep/glob call).
 */
const READ_ONLY_TOOLS = new Set([
  'read',
  'read_file',
  'readfile',
  'view_file',
  'view',
  'cat',
  'ls',
  'list',
  'list_dir',
  'listdir',
  'glob',
  'grep',
  'grep_search',
  'ripgrep',
  'search',
  'find',
  'find_files',
  'find_by_name',
  'stat',
  'tree',
  'web_search',
  'fetch',
  'ask_user_question',
  'question',
  'skill',
  'load_skill',
  'structured_output',
  'oh_drvport_parallel',
  'oh_wsl_env',
  'oh_env',
  'oh_serial',
  'oh_l0_logs',
  'oh_cases',
  'oh_search_cases',
  'oh_verify',
  'oh_flash_device',
  'route_form',
  'intake_form',
  'conductor_status',
  'conductor_dispatch',
  'conductor_plan',
  'conductor_verify',
]);

/** Mirrors `hm2b/engine/src/hook.js` path/patch extraction to skip spawning WSL `hook.mjs` for pathless calls. */
const SHELL_TOOL_RE = /bash|shell|powershell|pwsh|exec|command|terminal|(^|_)(sh|cmd|zsh)(_|$)/i;
const PATH_FIELDS = ['file_path', 'path', 'notebook_path', 'filePath', 'notebookPath'] as const;
const PATCH_FIELDS = ['patch', 'input', 'content', 'diff'] as const;
const PATCH_HEADER_RE = /^[ \t]*\*\*\*[ \t]+(?:Add|Update|Delete)[ \t]+File:[ \t]*(.+?)[ \t]*$/m;

export function hasPotentialWriteTarget(toolName: string, toolInput: unknown): boolean {
  if (toolInput === null || toolInput === undefined) return false;
  const isShell = SHELL_TOOL_RE.test(toolName);

  const inspect = (val: unknown, depth: number): boolean => {
    if (depth > 4 || val === null || val === undefined) return false;
    if (typeof val === 'string') {
      return !isShell && PATCH_HEADER_RE.test(val);
    }
    if (Array.isArray(val)) {
      return val.some((item) => inspect(item, depth + 1));
    }
    if (typeof val === 'object') {
      const obj = val as Record<string, unknown>;
      for (const field of PATH_FIELDS) {
        const v = obj[field];
        if (typeof v === 'string' && v.trim() !== '') return true;
      }
      if (Array.isArray(obj.edits) && obj.edits.some((e) => inspect(e, depth + 1))) {
        return true;
      }
      if (!isShell) {
        for (const field of PATCH_FIELDS) {
          const v = obj[field];
          if (typeof v === 'string' && PATCH_HEADER_RE.test(v)) return true;
        }
      }
    }
    return false;
  };

  return inspect(toolInput, 0);
}

export function needsWriteGuard(toolName: string, toolInput: unknown): boolean {
  const normalizedName = toolName.trim().toLowerCase();
  if (READ_ONLY_TOOLS.has(normalizedName)) {
    return false;
  }
  if (normalizedName === 'oh_wsl_fs' && toolInput && typeof toolInput === 'object') {
    const op = (toolInput as Record<string, unknown>).op;
    if (op === 'read' || op === 'list' || op === 'glob' || op === 'grep') {
      return false;
    }
  }
  return hasPotentialWriteTarget(toolName, toolInput);
}

/**
 * Mirrors `hm2b/engine/src/hook.js` + `manifest.js` (`workflows/*.yaml`, `.hm2b/runs/**`,
 * `.hm2b/usage/**`, `.hm2b/latest.json`) to avoid spawning ~900 cold `wsl.exe` processes for
 * ordinary source edits while keeping `hook.mjs` authoritative for any protected candidate.
 */
const PROTECTED_CANDIDATE_RE = /(?:^|[\\/])(?:\.hm2b|workflows)(?:$|[\\/])|\.ya?ml$|^\.\.$|[\\/]\.\.(?:[\\/]|$)/i;

function mayTouchProtectedSurface(toolName: string, toolInput: unknown): boolean {
  const isShell = SHELL_TOOL_RE.test(toolName);
  const paths: string[] = [];
  let sawPatchHeader = false;

  const inspect = (val: unknown, depth: number): void => {
    if (depth > 4 || val === null || val === undefined) return;
    if (typeof val === 'string') {
      if (!isShell && PATCH_HEADER_RE.test(val)) sawPatchHeader = true;
      return;
    }
    if (Array.isArray(val)) {
      for (const item of val) inspect(item, depth + 1);
      return;
    }
    if (typeof val === 'object') {
      const obj = val as Record<string, unknown>;
      for (const field of PATH_FIELDS) {
        const v = obj[field];
        if (typeof v === 'string' && v.trim() !== '') paths.push(v.trim());
      }
      if (Array.isArray(obj.edits)) {
        for (const e of obj.edits) inspect(e, depth + 1);
      }
      if (!isShell) {
        for (const field of PATCH_FIELDS) {
          const v = obj[field];
          if (typeof v === 'string' && PATCH_HEADER_RE.test(v)) sawPatchHeader = true;
        }
      }
    }
  };

  inspect(toolInput, 0);
  if (sawPatchHeader || paths.length === 0) return true;
  return paths.some((p) => PROTECTED_CANDIDATE_RE.test(p.replace(/\\/g, '/')));
}

/**
 * DSH `tools/pre-execute` guard: forwards file-mutating tool call metadata to `.hm2b/shims/hook.mjs pre-tool-use`.
 * Fast-paths read-only tools, pathless tools, shell tools without path fields, and concrete non-protected
 * source file paths (eliminating ~95% unnecessary WSL cold starts while keeping `hook.mjs` authoritative for
 * `.hm2b/**`, `workflows/**`, `*.yaml`, `..`, and patch headers).
 */
export async function guardToolCall(params: {
  toolName: string;
  toolInput: unknown;
  sessionId?: string | null;
  runtime?: DrvportRuntime;
  signal?: AbortSignal;
}): Promise<GuardToolResult> {
  const { toolName, toolInput, sessionId = null, runtime = defaultRuntime(), signal } = params;

  // Fast-path: known read-only tools, read-only oh_wsl_fs ops, pathless tools, and shell tools
  // without path fields are guaranteed to yield `paths.length === 0` in `hm2b/engine/src/hook.js`.
  if (!needsWriteGuard(toolName, toolInput)) {
    return { blocked: false };
  }

  const normalizedInput = normalizeToolInputForTarget(toolName, toolInput, runtime.target);
  if (!mayTouchProtectedSurface(toolName, normalizedInput)) {
    return { blocked: false };
  }

  if (!isDrvportProject(runtime.target)) {
    return { blocked: false };
  }

  const payload = {
    session_id: sessionId,
    cwd: runtime.projectRoot,
    tool_name: toolName,
    tool_input: normalizedInput ?? {},
  };

  let encoded: string;
  try {
    encoded = JSON.stringify(payload);
  } catch {
    return { blocked: false };
  }

  const args = [
    'pre-tool-use',
    '--agent-id',
    'dsh',
    '--dialect',
    'dsh',
    '--event',
    'pre-tool-use',
    '--format',
    'json',
    '--runner-cmd',
    runtime.runnerCmd,
    '--project-root',
    runtime.projectRoot,
  ];
  if (typeof sessionId === 'string' && sessionId !== '') {
    args.push('--session-id', sessionId);
  }

  const result = await runHookShimInTarget(runtime.target, args, {
    input: encoded,
    signal,
  });

  const parsed = parseJsonLine(result.stdout) as {
    reason?: unknown;
    permissionDecision?: unknown;
    permissionDecisionReason?: unknown;
    hookSpecificOutput?: {
      permissionDecision?: unknown;
      permissionDecisionReason?: unknown;
    };
  } | null;

  const isDenied =
    result.exitCode === 2 ||
    parsed?.hookSpecificOutput?.permissionDecision === 'deny' ||
    parsed?.permissionDecision === 'deny';

  if (!isDenied) {
    return { blocked: false };
  }

  const reason =
    typeof parsed?.reason === 'string'
      ? parsed.reason
      : typeof parsed?.permissionDecisionReason === 'string'
        ? parsed.permissionDecisionReason
        : typeof parsed?.hookSpecificOutput?.permissionDecisionReason === 'string'
          ? parsed.hookSpecificOutput.permissionDecisionReason
          : 'denied by drvport guard';

  return { blocked: true, reason };
}

/**
 * Safely read the latest step start sequence from DSH `agents` service without
 * triggering Cordis `cannot get property "agents" without inject`.
 */
function readLastStepStartSeq(ctx: Context, agent: Agent): number | null {
  try {
    const agentCtx = (agent as unknown as { ctx?: Context }).ctx;
    const agents = readService<AgentRegistry>(ctx, 'agents') ?? readService<AgentRegistry>(agentCtx, 'agents');
    const session = (agent as unknown as { session?: Parameters<AgentRegistry['turnBoundaryOf']>[0] }).session;
    if (!agents || typeof agents.turnBoundaryOf !== 'function' || !session) {
      return null;
    }
    const seq = agents.turnBoundaryOf(session)?.lastStepStartSeq;
    return typeof seq === 'number' && Number.isFinite(seq) ? seq : null;
  } catch {
    return null;
  }
}

/**
 * Attach DSH native `drvport` lifecycle hooks to the Cordis context:
 * 1. `agent/created`       — hides disallowed tools from managed parallel workers via `agent.ctx.tools.restrict(...)`
 * 2. `agent/turn-stopping` — automatic 23-step continuation via `agent.steer(...)` (local or WSL)
 * 3. `agent/error`         — bounded backoff auto-recovery on transient errors, clean pause on permanent errors
 * 4. `tools/pre-execute`   — worker write-scope guard + fast-path protected state write guard + progress tracking
 * 5. `agent/disposed`      — cleans up per-session watermark state and pending recovery timers
 */
export function registerDrvportHooks(ctx: Context): () => void {
  const disposers: Array<() => void> = [];
  const idleStates = new Map<string, DrvportIdleState>();
  const disposeControllers = new Map<string, AbortController>();

  const anyCtx = ctx as unknown as {
    on?: (event: string, listener: (...args: any[]) => any) => (() => void) | undefined;
  };
  if (typeof anyCtx.on !== 'function') {
    return () => {};
  }

  const getIdleState = (targetKey: string, sessionId: string): DrvportIdleState => {
    const mapKey = `${targetKey}::${sessionId}`;
    let state = idleStates.get(mapKey);
    if (!state) {
      state = createIdleState();
      idleStates.set(mapKey, state);
    }
    return state;
  };

  const markProgressForSession = (sessionId: string, resetErrorRetries = false): void => {
    if (!sessionId) return;
    const suffix = `::${sessionId}`;
    for (const [key, st] of idleStates.entries()) {
      if (key.endsWith(suffix)) {
        markSessionProgress(st, resetErrorRetries ? { resetErrorRetries: true } : undefined);
      }
    }
  };

  // Track parallel wave progress (wave finish / worker writes) as forward progress for the Lead session.
  // Only `wave-finished:` resets transient error retry budgets.
  disposers.push(
    drvportParallelManager.onChange((sessionId, reason) => {
      if (!sessionId) return;
      if (reason.startsWith('wave-finished:')) {
        markProgressForSession(sessionId, true);
      } else if (reason.startsWith('worker-write:') || reason.startsWith('wave-started:')) {
        markProgressForSession(sessionId, false);
      }
    }),
  );

  // 0. Restrict visible tools on managed parallel workers so disallowed tools are genuinely hidden from the LLM
  const disposeAgentCreated = anyCtx.on(
    'agent/created',
    (payload: { agent?: Agent }) => {
      const agent = payload?.agent;
      const agentId = agent ? String(agent.id ?? '') : '';
      if (!agent || !agentId || !drvportParallelManager.isKnownWorker(agentId)) return;
      try {
        const agentCtx = (agent as unknown as { ctx?: Context }).ctx;
        const toolsSvc = readService<ToolsService>(agentCtx, 'tools');
        if (!toolsSvc || typeof toolsSvc.restrict !== 'function') return;
        const visible = typeof toolsSvc.getAll === 'function' ? toolsSvc.getAll(agent) : [];
        // In `@deepseek-ai/dsh-tools`:
        // - `allow` MUST ONLY name inherited tools (never child-owned registrations like `structured_output`,
        //   which stay visible automatically regardless of `restrict()`, and never reserved `run_code`).
        // - In PTC mode, `getAll(agent)` returns only `run_code`, so we fall back to `deny` (which accepts
        //   any tool name without throwing and masks inherited tools before feeding the PTC root).
        const allowedInherited = visible
          .map((t) => t.name)
          .filter((name) => name !== 'run_code' && name !== 'structured_output' && isWorkerToolVisible(name));
        const deniedVisible = visible
          .map((t) => t.name)
          .filter((name) => name !== 'run_code' && name !== 'structured_output' && !isWorkerToolVisible(name));
        const fallbackDeny = [...new Set([...deniedVisible, ...WORKER_FORBIDDEN_TOOLS])];

        if (allowedInherited.length > 0) {
          try {
            toolsSvc.restrict({ allow: allowedInherited });
            return;
          } catch {
            // Another plugin may have registered a child-own tool that slipped into `getAll(agent)`.
            // Fall back to `deny`, which never throws for unknown names.
          }
        }
        if (fallbackDeny.length > 0) {
          toolsSvc.restrict({ deny: fallbackDeny });
        }
      } catch {
        // Fallback: tools/pre-execute still enforces the exact worker guardrail
      }
    },
  );
  if (typeof disposeAgentCreated === 'function') disposers.push(disposeAgentCreated);

  // 1. Auto-continuation on turn stopping (DSH equivalent of OpenCode session.idle)
  const disposeTurnStop = anyCtx.on(
    'agent/turn-stopping',
    async (payload: { agent: Agent; turn: number; signal: AbortSignal }) => {
      const agent = payload?.agent;
      if (!agent || typeof agent.steer !== 'function') return;
      const sessionId = String(agent.id ?? '');
      // Never auto-steer managed parallel worker children — only the Lead agent owns hm2b progression.
      if (drvportParallelManager.isKnownWorker(sessionId)) return;
      const hostDir = resolveSessionDirectory(ctx, agent);
      const target = resolveDrvportTarget(hostDir);
      if (!(await isDrvportProjectAsync(target, payload.signal))) return;

      const targetKey = targetCacheKey(target);
      const state = getIdleState(targetKey, sessionId);
      const runtime = defaultRuntime({ target });
      const stepSeq = readLastStepStartSeq(ctx, agent);

      await handleTurnStopping({
        sessionId,
        steer: (text) => {
          agent.steer(createSteerMessage(text));
        },
        state,
        runtime,
        cap: INJECTION_CAP,
        turn: payload.turn,
        stepSeq,
        signal: payload.signal,
      });
    },
  );
  if (typeof disposeTurnStop === 'function') disposers.push(disposeTurnStop);

  // 2. Automatic transient error recovery / clean pause on `agent/error`
  const disposeAgentError = anyCtx.on(
    'agent/error',
    (payload: { agent?: Agent; turn?: number; step?: number; error?: unknown }) => {
      const agent = payload?.agent;
      if (!agent || typeof agent.followup !== 'function') return;
      const sessionId = String(agent.id ?? '');
      if (!sessionId || drvportParallelManager.isKnownWorker(sessionId)) return;
      if (classifyAgentError(payload.error) === 'cancelled') return;
      const hostDir = resolveSessionDirectory(ctx, agent);
      const target = resolveDrvportTarget(hostDir);
      const targetKey = targetCacheKey(target);
      const state = getIdleState(targetKey, sessionId);
      const runtime = defaultRuntime({ target });
      let disposeAc = disposeControllers.get(sessionId);
      if (!disposeAc) {
        disposeAc = new AbortController();
        disposeControllers.set(sessionId, disposeAc);
      }

      void handleAgentError({
        sessionId,
        error: payload.error,
        followup: (text) => {
          agent.followup(createSteerMessage(text));
        },
        whenIdle: typeof agent.whenIdle === 'function' ? () => agent.whenIdle() : undefined,
        getStatus: () => (agent as unknown as { status?: string }).status,
        state,
        runtime,
        signal: disposeAc.signal,
        onPermanentPause: async () => {
          await drvportParallelManager.cancelWaveOrWorker(ctx, sessionId);
        },
      });
    },
  );
  if (typeof disposeAgentError === 'function') disposers.push(disposeAgentError);

  // 3. Protected state write guard before tool execution
  const disposePreTool = anyCtx.on(
    'tools/pre-execute',
    async (
      exec: ToolExecution,
      next: () => Promise<PreToolDecision>,
    ): Promise<PreToolDecision> => {
      // 1. Enforce strict write-scope & anti-contention guardrails for managed parallel subagent workers
      const workerAgentId = exec?.agent ? String(exec.agent.id ?? '') : '';
      if (workerAgentId && drvportParallelManager.isKnownWorker(workerAgentId)) {
        const workerVerdict = drvportParallelManager.guardWorkerToolCall(
          workerAgentId,
          exec.name,
          exec.arguments,
        );
        if (workerVerdict.blocked) {
          const reason = workerVerdict.reason ?? 'denied by drvport parallel worker guard';
          return {
            kind: 'deny',
            reason,
            info: {
              name: 'DrvportParallelGuardError',
              code: workerVerdict.code ?? 'DRVPORT_PARALLEL_GUARD',
              reason,
            },
          };
        }
        // Already validated against worker scope & protected paths; skip redundant WSL hook.mjs spawn!
        return next();
      }

      // 1b. Block Lead sessions from reviving historical parallel workers via `send_message`,
      //     which would bypass `oh_drvport_parallel` guardrails, `scons` locking, and sidebar visibility.
      if (workerAgentId && exec.name.trim().toLowerCase() === 'send_message') {
        const bypassVerdict = drvportParallelManager.guardSendMessageBypass(
          workerAgentId,
          exec.name,
          exec.arguments,
        );
        if (bypassVerdict.blocked) {
          const reason = bypassVerdict.reason ?? 'denied send_message bypass on drvport worker';
          return {
            kind: 'deny',
            reason,
            info: {
              name: 'DrvportParallelGuardError',
              code: bypassVerdict.code ?? 'PARALLEL_BYPASS_FORBIDDEN',
              reason,
            },
          };
        }
      }

      // 1c. Prevent mindless repeated COM5 relay power-cycling or direct AiBurn restart loops
      const powerVerdict = guardPowerCycleCommand(workerAgentId || null, exec.name, exec.arguments);
      if (powerVerdict.blocked) {
        const reason = powerVerdict.reason ?? 'denied repeated power-cycle command';
        return {
          kind: 'deny',
          reason,
          info: {
            name: 'DrvportAntiFraudError',
            code: powerVerdict.code ?? 'DRVPORT_POWER_CYCLE_SPAM',
            reason,
          },
        };
      }
      const aiBurnVerdict = guardAiBurnRestartCommand(workerAgentId || null, exec.name, exec.arguments);
      if (aiBurnVerdict.blocked) {
        const reason = aiBurnVerdict.reason ?? 'denied repeated AiBurn restart command';
        return {
          kind: 'deny',
          reason,
          info: {
            name: 'DrvportAntiFraudError',
            code: aiBurnVerdict.code ?? 'DRVPORT_AIBURN_RESTART_SPAM',
            reason,
          },
        };
      }

      // 1d. Zero-trust anti-fraud & pinmux safety guard on `hm2b submit`
      //     (blocks fake fixture logs, silent-board burn bypass, incomplete consume,
      //      mass-SKIP closeout, and d21x UART0/SPIENC/pinmux config conflicts before runner executes).
      const submitStep = extractHm2bSubmitStep(exec.name, exec.arguments);
      if (submitStep) {
        const argObj =
          exec.arguments && typeof exec.arguments === 'object'
            ? (exec.arguments as Record<string, unknown>)
            : null;
        const cmdText = extractCommandText(exec.arguments) ?? '';
        const argDistro = typeof argObj?.distro === 'string' && argObj.distro.trim() ? argObj.distro.trim() : undefined;
        const argCwd = typeof argObj?.cwd === 'string' && argObj.cwd.trim() ? argObj.cwd.trim() : undefined;
        const cmdProjRoot = extractCommandProjectRoot(cmdText) ?? undefined;
        const cmdCdDir = extractCommandCdDir(cmdText) ?? undefined;
        const submitHostDir = exec?.host?.cwd || resolveSessionDirectory(ctx, exec?.agent);
        const baseTarget = resolveDrvportTarget(submitHostDir, {
          ...(argDistro ? { distroOverride: argDistro } : {}),
        });
        const resolveOverride = (raw: string | undefined, baseDir: string): string | undefined => {
          if (!raw) return undefined;
          if (raw.startsWith('/') || raw.startsWith('~') || /^[a-zA-Z]:[\\/]/.test(raw)) {
            return raw;
          }
          if (baseTarget.mode === 'wsl') {
            return path.posix.resolve(baseDir, raw);
          }
          return path.resolve(baseDir, raw);
        };
        const effectiveCwd = resolveOverride(argCwd, baseTarget.linuxWorkdir) ?? baseTarget.linuxWorkdir;
        const effectiveDir =
          resolveOverride(cmdProjRoot, effectiveCwd) ??
          resolveOverride(cmdCdDir, effectiveCwd) ??
          resolveOverride(argCwd, baseTarget.linuxWorkdir);
        const submitTarget = resolveDrvportTarget(submitHostDir, {
          ...(argDistro ? { distroOverride: argDistro } : {}),
          ...(effectiveDir ? { linuxWorkdirOverride: effectiveDir } : {}),
        });
        if (workerAgentId && ['driver-port','build','integrate','consume','serial','burn','cases','green-compare','diagnose','handoff','closeout','__unknown__'].includes(submitStep)) {
          const error = await runDriverBatch(submitTarget, workerAgentId, exec.signal, { prepareStep: submitStep });
          if (error) return { kind: 'deny', reason: error,
            info: { name: 'DrvportBatchError', code: 'DRVPORT_BATCH_PREPARATION', reason: error } };
        }
        const fraudVerdict = await guardHm2bSubmit({
          target: submitTarget,
          sessionId: workerAgentId || null,
          toolName: exec.name,
          toolInput: exec.arguments,
          signal: exec.signal,
        });
        if (fraudVerdict.blocked) {
          const reason = fraudVerdict.reason ?? 'denied by drvport anti-fraud guard';
          return {
            kind: 'deny',
            reason,
            info: {
              name: 'DrvportAntiFraudError',
              code: fraudVerdict.code ?? 'DRVPORT_ANTI_FRAUD',
              reason,
            },
          };
        }
      }

      // Fast-path before `resolveDrvportTarget`: skip synchronous WSL target resolution / cold starts
      // for read-only tools, pathless tools, and shell tools without path fields.
      if (!needsWriteGuard(exec.name, exec.arguments)) {
        if (workerAgentId) {
          markProgressForSession(workerAgentId);
        }
        return next();
      }

      const hostDir = exec?.host?.cwd || resolveSessionDirectory(ctx, exec?.agent);
      const target = resolveDrvportTarget(hostDir);
      const runtime = defaultRuntime({ target });
      const verdict = await guardToolCall({
        toolName: exec.name,
        toolInput: exec.arguments,
        sessionId: workerAgentId || null,
        runtime,
        signal: exec.signal,
      });
      if (verdict.blocked) {
        const reason = verdict.reason ?? 'denied by drvport guard';
        return {
          kind: 'deny',
          reason,
          info: {
            name: 'DrvportGuardError',
            code: 'DRVPORT_PROTECTED_PATH',
            reason,
          },
        };
      }
      // Record observable tool progress for Lead session anti-stall tracking
      if (workerAgentId) {
        markProgressForSession(workerAgentId);
      }
      return next();
    },
  );
  if (typeof disposePreTool === 'function') disposers.push(disposePreTool);

  // 4. Session state cleanup on agent disposal
  const disposeAgentCleanup = anyCtx.on('agent/disposed', (payload: { agent?: Agent }) => {
    const disposedId = payload?.agent ? String(payload.agent.id ?? '') : '';
    if (!disposedId) return;
    drvportParallelManager.releaseSession(disposedId);
    resetPowerCycleGuard(disposedId);
    disposeControllers.get(disposedId)?.abort();
    disposeControllers.delete(disposedId);
    const suffix = `::${disposedId}`;
    for (const [key, st] of idleStates.entries()) {
      if (key.endsWith(suffix)) {
        st.activeRecovery?.abort();
        idleStates.delete(key);
      }
    }
  });
  if (typeof disposeAgentCleanup === 'function') disposers.push(disposeAgentCleanup);

  return () => {
    for (const ac of disposeControllers.values()) {
      ac.abort();
    }
    disposeControllers.clear();
    for (const st of idleStates.values()) {
      st.activeRecovery?.abort();
    }
    idleStates.clear();
    for (const d of disposers.splice(0).reverse()) {
      try {
        d();
      } catch {
        // ignore teardown errors
      }
    }
  };
}
