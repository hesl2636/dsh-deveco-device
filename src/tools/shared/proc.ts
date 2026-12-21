/**
 * 进程交互适配层（纯 Node.js ESM 实现，兼容 Windows / WSL / Linux）。
 */
import { spawn as nodeSpawn, spawnSync as nodeSpawnSync } from 'node:child_process';
import { Readable, Writable } from 'node:stream';
import { load as yamlLoad } from 'js-yaml';

function cleanCrLf(text: string): string {
  return text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}

export function errMsg(e: unknown): string {
  if (e instanceof Error) {
    return e.message;
  }
  return String(e);
}

export function errCode(e: unknown): string | undefined {
  if (typeof e === 'object' && e !== null && 'code' in e) {
    return String((e as Record<string, unknown>).code);
  }
  return undefined;
}

export function isAbortError(e: unknown): boolean {
  return e instanceof Error && (e.name === 'AbortError' || e.name === 'TimeoutError');
}

export function hasGetWriter(s: unknown): s is WritableStream<Uint8Array> {
  return typeof s === 'object' && s !== null && typeof (s as Record<string, unknown>).getWriter === 'function';
}

export function hasGetReader(s: unknown): s is ReadableStream<Uint8Array> {
  return typeof s === 'object' && s !== null && typeof (s as Record<string, unknown>).getReader === 'function';
}

export interface SpawnOptions {
  cwd?: string;
  stdin?: string;
  stdout?: 'pipe' | 'ignore';
  stderr?: 'pipe' | 'ignore';
  signal?: AbortSignal;
  timeoutMs?: number;
}

export interface SpawnResult {
  stdout: string;
  stderr: string;
  exitCode: number;
  error: string;
}

export interface ChildProcess {
  stdout: ReadableStream<Uint8Array> | null;
  stderr: ReadableStream<Uint8Array> | null;
  stdin: WritableStream<Uint8Array> | null;
  exited: Promise<number>;
  pid: number;
  kill: (signal?: string) => void;
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 启动子进程，返回带 Web ReadableStream/WritableStream 的 ChildProcess 对象。
 */
export function spawn(
  cmd: string[],
  opts: SpawnOptions = {},
): ChildProcess {
  const [executable, ...args] = cmd;
  const proc = nodeSpawn(executable, args, {
    cwd: opts.cwd,
    stdio: [
      opts.stdin !== undefined ? 'pipe' : 'ignore',
      opts.stdout ?? 'pipe',
      opts.stderr ?? 'pipe',
    ],
    signal: opts.signal,
    windowsHide: true,
  });

  const stdout = proc.stdout ? (Readable.toWeb(proc.stdout) as unknown as ReadableStream<Uint8Array>) : null;
  const stderr = proc.stderr ? (Readable.toWeb(proc.stderr) as unknown as ReadableStream<Uint8Array>) : null;
  const stdin = proc.stdin ? (Writable.toWeb(proc.stdin) as unknown as WritableStream<Uint8Array>) : null;

  const exited = new Promise<number>((resolve, reject) => {
    proc.once('error', (err) => {
      if (isAbortError(err)) {
        reject(err);
      } else {
        resolve(-1);
      }
    });
    proc.once('close', (code) => {
      resolve(code ?? -1);
    });
  });

  return {
    stdout,
    stderr,
    stdin,
    exited,
    pid: proc.pid ?? -1,
    kill: (signal?: string) => {
      try {
        proc.kill(signal as NodeJS.Signals | undefined);
      } catch { /* ignore */ }
    },
  };
}

export async function spawnAndWait(
  cmd: string[],
  opts: SpawnOptions = {},
): Promise<SpawnResult> {
  const child = spawn(
    cmd,
    opts.timeoutMs !== undefined
      ? { ...opts, signal: opts.signal ?? AbortSignal.timeout(opts.timeoutMs) }
      : opts,
  );

  if (opts.stdin !== undefined && child.stdin) {
    try {
      if (hasGetWriter(child.stdin)) {
        const writer = child.stdin.getWriter();
        await writer.write(new TextEncoder().encode(opts.stdin));
        await writer.close();
      }
    } catch { /* ignore */ }
  }

  const stdoutP = streamToText(child.stdout);
  const stderrP = streamToText(child.stderr);

  let exitCode: number;
  let error = '';
  try {
    exitCode = await child.exited;
  } catch (err: unknown) {
    exitCode = -1;
    error = errMsg(err);
  }

  return {
    stdout: cleanCrLf(await stdoutP).trim(),
    stderr: cleanCrLf(await stderrP).trim(),
    exitCode,
    error,
  };
}

export function spawn_sync(
  cmd: string[],
  opts: { cwd?: string; timeout?: number } = {},
): SpawnResult {
  const [executable, ...args] = cmd;
  const r = nodeSpawnSync(executable, args, {
    cwd: opts.cwd,
    encoding: 'utf-8',
    timeout: opts.timeout,
    windowsHide: true,
  });

  return {
    stdout: cleanCrLf(r.stdout ?? '').trim(),
    stderr: cleanCrLf(r.stderr ?? '').trim(),
    exitCode: r.status ?? -1,
    error: r.error ? errMsg(r.error) : r.status === 0 ? '' : 'spawn_failed',
  };
}

interface ShellFn {
  (parts: TemplateStringsArray, ...exprs: unknown[]): Promise<SpawnResult>;
  cwd: (cwd: string) => ShellFn;
  _opts: SpawnOptions;
}

function pushTextTokens(args: string[], text: string): void {
  if (text) {
    for (const tok of text.split(/\s+/)) {
      if (tok) args.push(tok);
    }
  }
}

function pushExprValue(args: string[], v: unknown): void {
  if (Array.isArray(v)) {
    for (const s of v) args.push(String(s));
  } else {
    args.push(String(v));
  }
}

function buildArgs(parts: TemplateStringsArray, exprs: unknown[]): string[] {
  const args: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    pushTextTokens(args, parts[i].trim());
    if (i < exprs.length) pushExprValue(args, exprs[i]);
  }
  return args;
}

function shellImpl(parts: TemplateStringsArray, ...exprs: unknown[]): Promise<SpawnResult> {
  const args = buildArgs(parts, exprs);
  return spawnAndWait(args, shellImpl._opts);
}
shellImpl._opts = {} as SpawnOptions;

shellImpl.cwd = (cwd: string) => {
  const f: ShellFn = (parts, ...exprs) => {
    const args = buildArgs(parts, exprs);
    return spawnAndWait(args, f._opts);
  };
  f._opts = { ...shellImpl._opts, cwd };
  f.cwd = shellImpl.cwd;
  return f;
};

export const shell = shellImpl as ShellFn;

async function readReadableStreamText(stream: ReadableStream<Uint8Array>): Promise<string> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let result = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) result += decoder.decode(value, { stream: true });
    }
    result += decoder.decode();
  } catch { /* ignore stream abort */ }
  return result;
}

export async function streamToText(
  stream: ReadableStream<Uint8Array> | NodeJS.ReadableStream | null,
): Promise<string> {
  if (!stream) return '';
  if (hasGetReader(stream)) {
    return readReadableStreamText(stream);
  }
  return new Promise<string>((resolve) => {
    let result = '';
    const s = stream as NodeJS.ReadableStream;
    s.on('data', (chunk: Buffer | string) => {
      result += chunk instanceof Buffer ? chunk.toString('utf-8') : chunk;
    });
    s.on('end', () => resolve(result));
    s.on('error', () => resolve(result));
    s.on('close', () => resolve(result));
  });
}

async function readReadableStreamBuffer(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) chunks.push(value);
    }
  } catch { /* ignore */ }
  const total = chunks.reduce((n, c) => n + c.length, 0);
  const result = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    result.set(c, offset);
    offset += c.length;
  }
  return result;
}

export async function streamToBuffer(
  stream: ReadableStream<Uint8Array> | NodeJS.ReadableStream | null,
): Promise<Uint8Array> {
  if (!stream) return new Uint8Array(0);
  if (hasGetReader(stream)) {
    return readReadableStreamBuffer(stream);
  }
  return new Promise<Uint8Array>((resolve) => {
    const chunks: Buffer[] = [];
    const s = stream as NodeJS.ReadableStream;
    s.on('data', (chunk: Buffer) => chunks.push(chunk));
    s.on('end', () => resolve(Buffer.concat(chunks)));
    s.on('error', () => resolve(Buffer.concat(chunks)));
    s.on('close', () => resolve(Buffer.concat(chunks)));
  });
}

export function yamlParse(text: string): unknown {
  try {
    return yamlLoad(text) ?? null;
  } catch {
    return null;
  }
}
