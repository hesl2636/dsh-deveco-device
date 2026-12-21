/**
 * Native DSH Cordis lifecycle hooks for the 23-step `drvport` / `.hm2b` pipeline
 * with transparent Windows-to-WSL bridging.
 *
 * Faithful port of `plugins/drvport.ts` (L1-AI-Adapter) from OpenCode to DSH:
 * - `agent/turn-stopping` → replaces OpenCode `session.idle` auto-continuation:
 *   queries `hm2b status --json`, invokes `.hm2b/shims/hook.mjs stop --agent-id dsh`,
 *   enforces per-session dedup watermark (`lastKey`/`pendingKey`) and `cap = 32`,
 *   and calls `agent.steer(...)` so DSH immediately continues the active step.
 * - `tools/pre-execute` → replaces OpenCode `tool.execute.before` write guard:
 *   forwards `{ session_id, cwd, tool_name, tool_input }` to `.hm2b/shims/hook.mjs pre-tool-use`,
 *   denying protected state writes (`.hm2b/runs/**`, `.hm2b/usage/**`, `.hm2b/latest.json`, `workflows/*.yaml`)
 *   for BOTH `oh_wsl_fs` and DSH built-in file tools.
 *
 * Inert when the resolved target (WSL or local) has no `.hm2b/` directory:
 * zero child processes are spawned for non-drvport sessions.
 */
import crypto from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { PreToolDecision, ToolExecution } from '@deepseek-ai/dsh-tools';
import { resolveSessionDirectory } from '../dsh/tool-adapter.js';
import {
  isDrvportInstalledSync,
  runHm2bInTarget,
  runHookShimInTarget,
} from '../wsl/bridge.js';
import {
  parseWslUncPath,
  resolveDrvportTarget,
  type DrvportExecutionTarget,
} from '../wsl/target.js';
import { drvportParallelManager, RECOMMENDED_PARALLEL_STEPS } from './parallel.js';

export const SHIM_REL_PATH = path.join('.hm2b', 'shims', 'hook.mjs');
export const RUNNER_REL_PATH = path.join('.hm2b', 'bin', 'hm2b.js');
export const RUNNER_CMD = 'node .hm2b/bin/hm2b.js';
export const INJECTION_CAP = 32;
const HM2B_DIR = '.hm2b';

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
  pendingKey: string | null;
  injections: Map<string, number>;
}

export interface ParsedDrvportStatus {
  runId: string;
  stepId: string;
  runStatus: string | null;
  stepStatus: string | null;
  agent: string | null;
}

export interface TurnStoppingResult {
  injected: boolean;
  reason: string;
  runId: string | null;
  stepId: string | null;
  text?: string;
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
      return existsSync(path.join(projectRootOrTarget.linuxWorkdir, HM2B_DIR));
    }
    return isDrvportInstalledSync(projectRootOrTarget).installed || existsSync(path.join(projectRootOrTarget.uncPath, HM2B_DIR));
  } catch {
    return false;
  }
}

export function createIdleState(): DrvportIdleState {
  return { lastKey: null, pendingKey: null, injections: new Map() };
}

export function parseJsonLine(stdout: unknown): Record<string, unknown> | null {
  if (typeof stdout !== 'string') return null;
  const lines = stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== '');
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    try {
      const value = JSON.parse(lines[index]);
      if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
        return value as Record<string, unknown>;
      }
    } catch {
      // keep looking: diagnostic noise after the JSON envelope
    }
  }
  return null;
}

export function parseStatus(stdout: string): ParsedDrvportStatus | null {
  const envelope = parseJsonLine(stdout) as {
    data?: {
      run?: { run_id?: unknown; status?: unknown };
      next?: { id?: unknown; status?: unknown; agent?: unknown };
    };
    step?: { agent?: unknown };
  } | null;
  const runId = envelope?.data?.run?.run_id ?? null;
  const stepId = envelope?.data?.next?.id ?? null;
  const runStatus = typeof envelope?.data?.run?.status === 'string' ? envelope.data.run.status : null;
  const stepStatus = typeof envelope?.data?.next?.status === 'string' ? envelope.data.next.status : null;
  if (typeof runId !== 'string' || typeof stepId !== 'string') return null;
  const rawAgent = envelope?.step?.agent ?? envelope?.data?.next?.agent ?? null;
  const agent = typeof rawAgent === 'string' ? rawAgent : null;
  return { runId, stepId, runStatus, stepStatus, agent };
}

export function isActiveStatus(status: ParsedDrvportStatus | null): status is ParsedDrvportStatus {
  return status !== null && status.runStatus === 'running' && status.stepStatus === 'active';
}

export function parseStepId(text: unknown): string | null {
  if (typeof text !== 'string') return null;
  const match = /--step\s+["']?([^\s"']+)/.exec(text);
  return match === null ? null : match[1];
}

export function injectionKey(runId: string, stepId: string): string {
  return `${runId}::${stepId}`;
}

function appendTrace(runtime: DrvportRuntime, entry: Record<string, unknown>): void {
  try {
    const dir = path.join(runtime.pluginData, 'trace');
    mkdirSync(dir, { recursive: true });
    appendFileSync(
      path.join(dir, 'dsh.jsonl'),
      `${JSON.stringify({ time: new Date().toISOString(), ...entry })}\n`,
    );
  } catch {
    // trace is diagnostic only
  }
}

function queryStatus(runtime: DrvportRuntime, sessionId: string, signal?: AbortSignal) {
  return runHm2bInTarget(
    runtime.target,
    ['status', '--json', '--session-id', sessionId, '--project-root', runtime.projectRoot],
    { signal },
  );
}

function stopViaShim(runtime: DrvportRuntime, sessionId: string, cap: number, signal?: AbortSignal) {
  return runHookShimInTarget(
    runtime.target,
    [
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
    ],
    { signal },
  );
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
 * One DSH `agent/turn-stopping` tick. Never throws so a hook failure can never wedge a session.
 */
export async function handleTurnStopping(params: {
  sessionId: string | null;
  steer: (text: string) => void | Promise<void>;
  state?: DrvportIdleState;
  runtime?: DrvportRuntime;
  cap?: number;
  signal?: AbortSignal;
}): Promise<TurnStoppingResult> {
  const {
    sessionId,
    steer,
    state = createIdleState(),
    runtime = defaultRuntime(),
    cap = INJECTION_CAP,
    signal,
  } = params;

  try {
    if (signal?.aborted) {
      return { injected: false, reason: 'aborted', runId: null, stepId: null };
    }
    if (!sessionId || sessionId.trim() === '') {
      appendTrace(runtime, { hook: 'idle', session_id: null, delivered: false, reason: 'no-session' });
      return { injected: false, reason: 'no-session', runId: null, stepId: null };
    }
    if (!isDrvportProject(runtime.target)) {
      return { injected: false, reason: 'drvport-not-installed', runId: null, stepId: null };
    }

    const before = parseStatus((await queryStatus(runtime, sessionId, signal)).stdout);
    if (isActiveStatus(before)) {
      const key = injectionKey(before.runId, before.stepId);
      if (state.lastKey === key || state.pendingKey === key) {
        appendTrace(runtime, {
          hook: 'idle',
          session_id: sessionId,
          run_id: before.runId,
          step_id: before.stepId,
          delivered: false,
          reason: 'duplicate',
        });
        return { injected: false, reason: 'duplicate', runId: before.runId, stepId: before.stepId };
      }
      if ((state.injections.get(before.runId) ?? 0) >= cap) {
        appendTrace(runtime, {
          hook: 'idle',
          session_id: sessionId,
          run_id: before.runId,
          step_id: before.stepId,
          delivered: false,
          reason: 'capped',
          cap,
        });
        return { injected: false, reason: 'capped', runId: before.runId, stepId: before.stepId };
      }
    }

    const stopped = await stopViaShim(runtime, sessionId, cap, signal);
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

    const status = parseStatus((await queryStatus(runtime, sessionId, signal)).stdout);
    const runId = isActiveStatus(status) ? status.runId : null;
    const stepId = isActiveStatus(status) ? status.stepId : parseStepId(text);
    if (runId === null || stepId === null) {
      appendTrace(runtime, { hook: 'idle', session_id: sessionId, delivered: false, reason: 'unresolved-run' });
      return { injected: false, reason: 'unresolved-run', runId, stepId, text };
    }

    const key = injectionKey(runId, stepId);
    if (state.lastKey === key || state.pendingKey === key) {
      appendTrace(runtime, {
        hook: 'idle',
        session_id: sessionId,
        run_id: runId,
        step_id: stepId,
        delivered: false,
        reason: 'duplicate',
      });
      return { injected: false, reason: 'duplicate', runId, stepId, text };
    }

    const count = state.injections.get(runId) ?? 0;
    if (count >= cap) {
      appendTrace(runtime, {
        hook: 'idle',
        session_id: sessionId,
        run_id: runId,
        step_id: stepId,
        delivered: false,
        reason: 'capped',
        cap,
      });
      return { injected: false, reason: 'capped', runId, stepId, text };
    }

    if (signal?.aborted) {
      return { injected: false, reason: 'aborted', runId, stepId, text };
    }

    // In Windows→WSL bridge mode, prepend a concise execution-target reminder so the
    // agent keeps running hm2b / Linux build commands through `oh_wsl_exec` / `oh_wsl_fs`.
    const hints: string[] = [];
    if (runtime.target.mode === 'wsl') {
      hints.push(
        `[WSL 桥接提示：当前运行在 WSL (${runtime.target.distro}) 目录 ${runtime.target.linuxWorkdir}，请使用 oh_wsl_exec / oh_wsl_fs 执行 Linux 命令与源码编辑，宿主机串口/烧录可使用本地工具。]`,
      );
    }
    const parallelSettings = drvportParallelManager.getSettings(sessionId);
    const recMode = RECOMMENDED_PARALLEL_STEPS[stepId];
    if (parallelSettings.enabled && recMode) {
      hints.push(
        `[并发加速提示：当前步骤 \`${stepId}\` 支持步骤内分片并发，可调用 \`oh_drvport_parallel\`（推荐 mode="${recMode}"，当前上限 ${parallelSettings.maxConcurrency}）拆片并行执行后再统一汇总提交。]`,
      );
    }
    const effectiveSteerText = hints.length > 0 ? `${hints.join('\n')}\n\n${text}` : text;

    state.pendingKey = key;
    try {
      await steer(effectiveSteerText);
    } finally {
      if (state.pendingKey === key) state.pendingKey = null;
    }
    state.lastKey = key;
    state.injections.set(runId, count + 1);

    appendTrace(runtime, {
      hook: 'idle',
      session_id: sessionId,
      run_id: runId,
      step_id: stepId,
      delivered: true,
      agent: status?.agent ?? 'drvport-architect',
      injection: count + 1,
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

/**
 * DSH `tools/pre-execute` guard: forwards tool call metadata to `.hm2b/shims/hook.mjs pre-tool-use`.
 * Returns `{ blocked: true, reason }` only when the runner denies a write to protected state.
 */
export async function guardToolCall(params: {
  toolName: string;
  toolInput: unknown;
  sessionId?: string | null;
  runtime?: DrvportRuntime;
  signal?: AbortSignal;
}): Promise<GuardToolResult> {
  const { toolName, toolInput, sessionId = null, runtime = defaultRuntime(), signal } = params;
  if (!isDrvportProject(runtime.target)) {
    return { blocked: false };
  }

  // Never block known read-only / non-workspace-mutating tools
  const normalizedName = toolName.trim().toLowerCase();
  if (READ_ONLY_TOOLS.has(normalizedName)) {
    return { blocked: false };
  }

  // Never block pure read-only `oh_wsl_fs` operations
  if (toolName === 'oh_wsl_fs' && toolInput && typeof toolInput === 'object') {
    const op = (toolInput as Record<string, unknown>).op;
    if (op === 'read' || op === 'list' || op === 'glob' || op === 'grep') {
      return { blocked: false };
    }
  }

  const normalizedInput = normalizeToolInputForTarget(toolName, toolInput, runtime.target);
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
    'opencode',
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
 * Attach DSH native `drvport` lifecycle hooks to the Cordis context:
 * 1. `agent/turn-stopping` — automatic 23-step continuation via `agent.steer(...)` (local or WSL)
 * 2. `tools/pre-execute` — protected runner state write guard (covers both `oh_wsl_fs` & built-in tools)
 * 3. `agent/disposed` — cleans up per-session watermark state
 */
export function registerDrvportHooks(ctx: Context): () => void {
  const disposers: Array<() => void> = [];
  const idleStates = new Map<string, DrvportIdleState>();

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

  // 1. Auto-continuation on turn stopping (DSH equivalent of OpenCode session.idle)
  const disposeTurnStop = anyCtx.on(
    'agent/turn-stopping',
    async (payload: { agent: Agent; turn: number; signal: AbortSignal }) => {
      const agent = payload?.agent;
      if (!agent || typeof agent.steer !== 'function') return;
      const sessionId = String(agent.id ?? '');
      // Never auto-steer managed parallel worker children — only the Lead agent owns hm2b progression.
      if (drvportParallelManager.isManagedWorker(sessionId)) return;
      const hostDir = resolveSessionDirectory(ctx, agent);
      const target = resolveDrvportTarget(hostDir);
      if (!isDrvportProject(target)) return;

      const targetKey = target.mode === 'wsl' ? `wsl:${target.distro}:${target.linuxWorkdir}` : target.linuxWorkdir;
      const state = getIdleState(targetKey, sessionId);
      const runtime = defaultRuntime({ target });

      await handleTurnStopping({
        sessionId,
        steer: (text) => {
          agent.steer(createSteerMessage(text));
        },
        state,
        runtime,
        cap: INJECTION_CAP,
        signal: payload.signal,
      });
    },
  );
  if (typeof disposeTurnStop === 'function') disposers.push(disposeTurnStop);

  // 2. Protected state write guard before tool execution
  const disposePreTool = anyCtx.on(
    'tools/pre-execute',
    async (
      exec: ToolExecution,
      next: () => Promise<PreToolDecision>,
    ): Promise<PreToolDecision> => {
      // 1. Enforce strict write-scope & anti-contention guardrails for managed parallel subagent workers
      const workerAgentId = exec?.agent ? String(exec.agent.id ?? '') : '';
      if (workerAgentId) {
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
      }

      const hostDir = exec?.host?.cwd || resolveSessionDirectory(ctx, exec?.agent);
      const target = resolveDrvportTarget(hostDir);
      if (!isDrvportProject(target)) {
        return next();
      }
      const runtime = defaultRuntime({ target });
      const verdict = await guardToolCall({
        toolName: exec.name,
        toolInput: exec.arguments,
        sessionId: exec.agent ? String(exec.agent.id ?? '') : null,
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
      return next();
    },
  );
  if (typeof disposePreTool === 'function') disposers.push(disposePreTool);

  // 3. Session state cleanup on agent disposal
  const disposeAgentCleanup = anyCtx.on('agent/disposed', (payload: { agent?: Agent }) => {
    const disposedId = payload?.agent ? String(payload.agent.id ?? '') : '';
    if (!disposedId) return;
    const suffix = `::${disposedId}`;
    for (const key of idleStates.keys()) {
      if (key.endsWith(suffix)) {
        idleStates.delete(key);
      }
    }
  });
  if (typeof disposeAgentCleanup === 'function') disposers.push(disposeAgentCleanup);

  return () => {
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
