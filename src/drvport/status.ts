import { runHm2bInTarget } from '../wsl/bridge.js';
import type { DrvportExecutionTarget } from '../wsl/target.js';

export interface ParsedDrvportStatus {
  runId: string;
  sessionId: string | null;
  stepId: string;
  runStatus: string | null;
  stepStatus: string | null;
  agent: string | null;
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
      run?: { run_id?: unknown; session_id?: unknown; status?: unknown };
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
  const sessionId = envelope?.data?.run?.session_id;
  return { runId, stepId, runStatus, stepStatus, agent, sessionId: typeof sessionId === 'string' ? sessionId : null };
}

export function isActiveStatus(status: ParsedDrvportStatus | null): status is ParsedDrvportStatus {
  return status !== null && status.runStatus === 'running' && status.stepStatus === 'active';
}

const DEFAULT_STATUS_RETRY_DELAYS_MS = [400, 1000];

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

function isCleanNoActiveRun(stdout: string, stderr: string): boolean {
  const env = parseJsonLine(stdout);
  if (env && env.ok === false) return true;
  const combined = `${stdout}\n${stderr}`;
  return /no active run|NO_ACTIVE_RUN/i.test(combined);
}

export async function queryRunStatus(
  target: DrvportExecutionTarget,
  sessionId: string,
  signal?: AbortSignal,
  options?: { retryDelaysMs?: number[] },
): Promise<ParsedDrvportStatus | null> {
  const retryDelays = options?.retryDelaysMs ?? DEFAULT_STATUS_RETRY_DELAYS_MS;
  for (let attempt = 0; attempt <= retryDelays.length; attempt += 1) {
    if (signal?.aborted) return null;
    const result = await runHm2bInTarget(
      target,
      ['status', '--json', '--session-id', sessionId, '--project-root', target.linuxWorkdir],
      { signal, timeoutMs: 12_000 },
    );
    if (result.exitCode === 0) {
      return parseStatus(result.stdout);
    }
    if (signal?.aborted || isCleanNoActiveRun(result.stdout, result.stderr)) {
      return null;
    }
    if (attempt < retryDelays.length) {
      const ok = await sleepAbortable(retryDelays[attempt], signal);
      if (!ok) return null;
    }
  }
  return null;
}
