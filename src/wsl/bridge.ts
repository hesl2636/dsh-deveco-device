/**
 * Windows-to-WSL & local POSIX execution core for the 23-step `drvport` pipeline.
 *
 * Handles:
 * - Zero-injection subprocess execution (`execInTarget`, `runHm2bInTarget`, `runHookShimInTarget`)
 * - Verbatim 611-file SHA-256 verified `drvport/pack` installation directly into WSL ext4
 * - WSL toolchain & `hm2b platform check d21x` environment probing
 */
import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  resolveBundledDrvportArchivePath,
  resolvePluginRoot,
} from '../core/runtime-paths.js';
import {
  installDrvportPack,
  isDrvportInstalled,
  loadBundledDrvportManifest,
  resolveNodeInvocation,
  type DrvportInstallResult,
  type PackManifest,
} from '../drvport/installer.js';
import { readTarGzEntries } from '../drvport/tar-extract.js';
import { toWslUncPath, type DrvportExecutionTarget } from './target.js';

export interface TargetExecResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  timedOut?: boolean;
  aborted?: boolean;
}

export interface TargetExecOptions {
  cwd?: string;
  input?: string | Buffer;
  timeoutMs?: number;
  signal?: AbortSignal;
  ensureDir?: boolean;
  maxOutputBytes?: number;
}

export interface WslEnvironmentReport {
  ok: boolean;
  target: DrvportExecutionTarget;
  os?: string;
  kernel?: string;
  node?: string | null;
  git?: string | null;
  python2?: string | null;
  python3?: string | null;
  scons?: string | null;
  riscvGcc?: string | null;
  drvportInstalled: boolean;
  platformCheckD21x?: {
    ran: boolean;
    ok: boolean;
    exitCode: number;
    output: string;
  };
  error?: string;
}

const DEFAULT_MAX_OUTPUT_BYTES = 1024 * 1024;

/**
 * Bounded UTF-8 buffer preserving BOTH head (first errors / pinmux warnings / header)
 * and tail (final summary / exit status) with an explicit omission banner instead of
 * silently discarding the start of large build/nm/rg outputs.
 */
function createHeadTailCollector(maxBytes: number) {
  const safeMax = Math.max(256, maxBytes);
  const headCap = Math.floor(safeMax * 0.25);
  const tailCap = Math.max(128, safeMax - headCap);
  let headBuf = Buffer.alloc(0);
  let tailBuf = Buffer.alloc(0);
  let headFull = false;
  let omittedBytes = 0;

  return {
    push(chunk: Buffer) {
      if (!headFull) {
        const remainingHead = headCap - headBuf.length;
        if (chunk.length <= remainingHead) {
          headBuf = headBuf.length === 0 ? Buffer.from(chunk) : Buffer.concat([headBuf, chunk]);
          return;
        }
        if (remainingHead > 0) {
          headBuf = Buffer.concat([headBuf, chunk.subarray(0, remainingHead)]);
        }
        headFull = true;
        const rest = chunk.subarray(Math.max(0, remainingHead));
        if (rest.length >= tailCap) {
          omittedBytes += tailBuf.length + (rest.length - tailCap);
          tailBuf = Buffer.from(rest.subarray(rest.length - tailCap));
        } else {
          tailBuf = Buffer.from(rest);
        }
        return;
      }

      if (chunk.length >= tailCap) {
        omittedBytes += tailBuf.length + (chunk.length - tailCap);
        tailBuf = Buffer.from(chunk.subarray(chunk.length - tailCap));
        return;
      }
      const combinedLen = tailBuf.length + chunk.length;
      if (combinedLen <= tailCap) {
        tailBuf = Buffer.concat([tailBuf, chunk]);
      } else {
        const drop = combinedLen - tailCap;
        omittedBytes += drop;
        tailBuf = Buffer.concat([tailBuf.subarray(drop), chunk]);
      }
    },
    toString(): string {
      if (!headFull) return headBuf.toString('utf8');
      if (omittedBytes <= 0) return Buffer.concat([headBuf, tailBuf]).toString('utf8');
      return `${headBuf.toString('utf8')}\n[... 输出过长已截断：省略约 ${omittedBytes} 字节（保留首部与尾部）...]\n${tailBuf.toString('utf8')}`;
    },
  };
}

export function shellQuotePosix(arg: string): string {
  return `'${arg.replace(/'/g, `'\\''`)}'`;
}

function parseLastJsonObject(stdout: string): Record<string, unknown> | null {
  const lines = stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    try {
      const value = JSON.parse(lines[i]);
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        return value as Record<string, unknown>;
      }
    } catch {
      // skip non-JSON lines (e.g. .bashrc login noise)
    }
  }
  return null;
}

function spawnBuffered(
  command: string,
  args: string[],
  options: {
    cwd?: string;
    env?: NodeJS.ProcessEnv;
    input?: string | Buffer;
    timeoutMs?: number;
    signal?: AbortSignal;
    maxOutputBytes?: number;
    onTerminate?: () => void;
  },
): Promise<TargetExecResult> {
  const timeoutMs = options.timeoutMs ?? 60_000;
  const maxBytes = options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;

  return new Promise((resolve) => {
    let settled = false;
    let timer: NodeJS.Timeout | undefined;
    const finish = (value: TargetExecResult) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
      resolve(value);
    };

    const stdoutCol = createHeadTailCollector(maxBytes);
    const stderrCol = createHeadTailCollector(maxBytes);

    let child: ReturnType<typeof spawn>;
    const terminate = () => {
      try {
        options.onTerminate?.();
      } catch {
        // best-effort process group cleanup
      }
      try {
        child?.kill();
      } catch {
        // ignore
      }
    };

    const onAbort = () => {
      terminate();
      const stderrText = stderrCol.toString();
      finish({
        exitCode: 1,
        stdout: stdoutCol.toString(),
        stderr: stderrText ? `${stderrText}\naborted` : 'aborted',
        aborted: true,
      });
    };

    if (options.signal?.aborted) {
      finish({ exitCode: 1, stdout: '', stderr: 'aborted', aborted: true });
      return;
    }

    try {
      child = spawn(command, args, {
        cwd: options.cwd,
        env: options.env,
        shell: false,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (error) {
      finish({
        exitCode: 1,
        stdout: '',
        stderr: error instanceof Error ? error.message : String(error),
      });
      return;
    }

    options.signal?.addEventListener('abort', onAbort, { once: true });

    timer = setTimeout(() => {
      terminate();
      finish({
        exitCode: 1,
        stdout: stdoutCol.toString(),
        stderr: `${stderrCol.toString()}\ntimeout after ${timeoutMs}ms`.trim(),
        timedOut: true,
      });
    }, timeoutMs);
    timer.unref?.();

    child.stdout?.on('data', (chunk: Buffer) => {
      stdoutCol.push(chunk);
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      stderrCol.push(chunk);
    });
    child.on('error', (error) => {
      finish({ exitCode: 1, stdout: stdoutCol.toString(), stderr: `${stderrCol.toString()}${error.message}` });
    });
    child.on('close', (code) => {
      finish({ exitCode: code ?? 1, stdout: stdoutCol.toString(), stderr: stderrCol.toString() });
    });
    child.stdin?.on('error', () => {
      // ignore EPIPE / write EOF if child exits before consuming stdin
    });
    try {
      if (options.input !== undefined) {
        child.stdin?.end(options.input);
      } else {
        child.stdin?.end();
      }
    } catch {
      // child may have exited early
    }
  });
}

const WSL_PATH_PREAMBLE = [
  'if ! command -v node >/dev/null 2>&1; then',
  '  for _d in "$HOME/.volta/bin" "$HOME/.fnm/current/bin" "$HOME/.local/bin" "$HOME/.nvm/versions/node"/*/bin; do',
  '    [ -x "$_d/node" ] && PATH="$_d:$PATH" && break',
  '  done',
  '  export PATH',
  'fi',
].join('\n');

function killWslProcessGroup(distro: string, pgidFile: string): void {
  const killScript = [
    `_P=${shellQuotePosix(pgidFile)}`,
    'for _i in 1 2 3 4 5; do',
    '  [ -f "$_P" ] && break',
    '  sleep 0.15',
    'done',
    'if [ -f "$_P" ]; then',
    '  _G=$(tr -dc "0-9" < "$_P" 2>/dev/null || true)',
    '  if [ -n "$_G" ] && [ "$_G" -gt 1 ] 2>/dev/null; then',
    '    if command -v pkill >/dev/null 2>&1; then',
    '      pkill -TERM -s "$_G" 2>/dev/null || kill -TERM -- "-$_G" 2>/dev/null || true',
    '      sleep 0.4',
    '      pkill -KILL -s "$_G" 2>/dev/null || kill -KILL -- "-$_G" 2>/dev/null || true',
    '    else',
    '      kill -TERM -- "-$_G" 2>/dev/null || kill -TERM "$_G" 2>/dev/null || true',
    '      sleep 0.4',
    '      kill -KILL -- "-$_G" 2>/dev/null || kill -KILL "$_G" 2>/dev/null || true',
    '    fi',
    '  fi',
    '  rm -f "$_P" 2>/dev/null || true',
    'fi',
  ].join('\n');
  try {
    const killer = spawn('wsl.exe', ['-d', distro, '-e', 'bash', '-c', killScript], {
      windowsHide: true,
      stdio: 'ignore',
      detached: true,
    });
    killer.on('error', () => {});
    killer.unref?.();
  } catch {
    // best-effort Linux PGID cleanup
  }
}

function runWslScript(
  distro: string,
  bashScript: string,
  options?: TargetExecOptions,
): Promise<TargetExecResult> {
  // Avoid Windows CreateProcess 32KB argv limit (`ENAMETOOLONG`) and quoting bugs:
  // - When stdin is unused (`options?.input === undefined`), stream the UTF-8 script over
  //   stdin into an immediately-unlinked temp file on fd 3, then restore stdin to `/dev/null`.
  //   Windows argv stays ~300 bytes even for huge scripts like `SNAPSHOT_PROBE_SCRIPT`.
  // - When stdin carries binary/JSON payload (`options?.input !== undefined`), pass a SINGLE
  //   copy of base64 in `_DSH_B64` when small (<= 16 KB), or stage a temporary script file
  //   via WSL UNC path when large so `ENAMETOOLONG` can never occur even with stdin payloads.
  // - Wraps with `setsid -w` + Linux `timeout --kill-after=5s` and records PGID to a temp file
  //   cleaned on normal EXIT so BOTH timeouts and host AbortSignal kills (e.g. /hm2b-pause)
  //   terminate the entire Linux process group instead of leaving orphan `scons`/`git`/flash jobs.
  const timeoutMs = options?.timeoutMs ?? 60_000;
  const timeoutSec = Math.max(1, Math.ceil(timeoutMs / 1000));
  const tag = randomUUID().replace(/-/g, '').slice(0, 16);
  const pgidFile = `/tmp/.dsh-pgid-${tag}`;
  const fullScript = `${WSL_PATH_PREAMBLE}\n${bashScript}`;
  let bootstrap: string;
  let spawnInput: string | Buffer | undefined = options?.input;
  let stagedScriptUnc: string | null = null;
  let usePgidCleanup = true;

  // Record the group leader's PID (which equals PGID under `setsid -w`), then run the payload
  // inside `timeout --kill-after=5s`. Always remove the PGID file on normal exit without killing
  // intentionally backgrounded daemons (e.g. `uart_web.py`).
  const wrapWithTimeoutAndPgid = (innerCmd: string): string =>
    `echo $$>${pgidFile};trap 'rm -f ${pgidFile}' EXIT;if command -v timeout>/dev/null 2>&1;then timeout --kill-after=5s ${timeoutSec}s ${innerCmd};else ${innerCmd};fi`;

  const wrapSetsid = (body: string): string =>
    `if command -v setsid>/dev/null 2>&1;then exec setsid -w bash -c ${shellQuotePosix(body)};else ${body};fi`;

  if (options?.input === undefined) {
    spawnInput = fullScript;
    // Zero double quotes in the outer reader; write script to unlinked fd 3 before closing stdin.
    const inner = wrapSetsid(wrapWithTimeoutAndPgid("bash -c 'source /dev/fd/3'"));
    bootstrap = `_T=$(mktemp)||exit 1;cat>$_T||{ rm -f $_T;exit 1;};exec 3<$_T||{ rm -f $_T;exit 1;};rm -f $_T;exec </dev/null;${inner}`;
  } else {
    const b64 = Buffer.from(fullScript, 'utf8').toString('base64');
    if (b64.length <= 16_000) {
      const decodeAndSource = '_D=$_DSH_B64;unset _DSH_B64;source <(printf %s $_D|base64 -d)';
      const inner = wrapSetsid(wrapWithTimeoutAndPgid(`bash -c ${shellQuotePosix(decodeAndSource)}`));
      bootstrap = `_DSH_B64=${b64};export _DSH_B64;${inner}`;
    } else {
      const linuxScriptPath = `/tmp/.dsh-script-${tag}.sh`;
      const uncScriptPath = toWslUncPath(distro, linuxScriptPath);
      try {
        fs.writeFileSync(uncScriptPath, fullScript, 'utf8');
        stagedScriptUnc = uncScriptPath;
        const runStaged = `exec 3<${shellQuotePosix(linuxScriptPath)}||exit 1;rm -f ${shellQuotePosix(linuxScriptPath)};source /dev/fd/3`;
        bootstrap = wrapSetsid(wrapWithTimeoutAndPgid(`bash -c ${shellQuotePosix(runStaged)}`));
      } catch {
        // Fallback if UNC path is unreachable in this host environment
        usePgidCleanup = false;
        const decodeAndSource = '_D=$_DSH_B64;unset _DSH_B64;source <(printf %s $_D|base64 -d)';
        bootstrap = `_DSH_B64=${b64};if command -v timeout>/dev/null 2>&1;then export _DSH_B64;exec timeout --kill-after=5s ${timeoutSec}s bash -c ${shellQuotePosix(decodeAndSource)};else ${decodeAndSource};fi`;
      }
    }
  }

  const startedAt = Date.now();
  // Allow Linux `timeout --kill-after=5s` grace window before host-side `wsl.exe` kill backstop.
  const hostTimeoutMs = timeoutMs + 8_000;
  return spawnBuffered('wsl.exe', ['-d', distro, '-e', 'bash', '-lc', bootstrap], {
    input: spawnInput,
    timeoutMs: hostTimeoutMs,
    signal: options?.signal,
    maxOutputBytes: options?.maxOutputBytes,
    onTerminate: usePgidCleanup ? () => killWslProcessGroup(distro, pgidFile) : undefined,
  }).then((res) => {
    if (stagedScriptUnc) {
      try {
        if (fs.existsSync(stagedScriptUnc)) fs.unlinkSync(stagedScriptUnc);
      } catch {
        // ignore cleanup errors
      }
    }
    if (
      !res.timedOut &&
      !res.aborted &&
      (res.exitCode === 124 || res.exitCode === 137) &&
      Date.now() - startedAt >= timeoutMs - 500
    ) {
      return {
        ...res,
        timedOut: true,
        stderr: `${res.stderr}\ntimeout after ${timeoutSec}s`.trim(),
      };
    }
    return res;
  });
}

function quoteWorkdirPosix(workdir: string): string {
  if (workdir === '~') return '"$HOME"';
  if (workdir.startsWith('~/')) return `"$HOME"/${shellQuotePosix(workdir.slice(2))}`;
  return shellQuotePosix(workdir);
}

/**
 * Execute a shell command string inside the target (WSL bash login shell or local shell).
 */
export function execBashInTarget(
  target: DrvportExecutionTarget,
  bashCommand: string,
  options?: TargetExecOptions,
): Promise<TargetExecResult> {
  const workdir = options?.cwd ?? target.linuxWorkdir;

  if (target.mode === 'wsl') {
    const quotedDir = quoteWorkdirPosix(workdir);
    const cdPrefix = options?.ensureDir
      ? `mkdir -p ${quotedDir} && cd ${quotedDir}`
      : `cd ${quotedDir}`;
    const fullScript = `${cdPrefix}\n${bashCommand}\n`;
    return runWslScript(target.distro, fullScript, options);
  }

  if (options?.ensureDir) {
    fs.mkdirSync(workdir, { recursive: true });
  }
  const isWin = process.platform === 'win32';
  return spawnBuffered(isWin ? 'cmd.exe' : 'bash', isWin ? ['/c', bashCommand] : ['-lc', bashCommand], {
    cwd: workdir,
    input: options?.input,
    timeoutMs: options?.timeoutMs,
    signal: options?.signal,
    maxOutputBytes: options?.maxOutputBytes,
  });
}

/**
 * Execute an argv array directly (without shell interpolation of arguments) inside the target.
 */
export function execArgvInTarget(
  target: DrvportExecutionTarget,
  argv: string[],
  options?: TargetExecOptions,
): Promise<TargetExecResult> {
  const workdir = options?.cwd ?? target.linuxWorkdir;
  if (argv.length === 0) {
    return Promise.resolve({ exitCode: 1, stdout: '', stderr: 'empty argv' });
  }

  if (target.mode === 'wsl') {
    const quotedDir = quoteWorkdirPosix(workdir);
    const quotedCmd = argv.map(shellQuotePosix).join(' ');
    const prefix = options?.ensureDir
      ? `mkdir -p ${quotedDir} && cd ${quotedDir} && exec ${quotedCmd}\n`
      : `cd ${quotedDir} && exec ${quotedCmd}\n`;
    return runWslScript(target.distro, prefix, options);
  }

  if (options?.ensureDir) {
    fs.mkdirSync(workdir, { recursive: true });
  }
  if (argv[0] === 'node') {
    const { command, env } = resolveNodeInvocation();
    return spawnBuffered(command, argv.slice(1), {
      cwd: workdir,
      env: env ? { ...process.env, ...env } : process.env,
      input: options?.input,
      timeoutMs: options?.timeoutMs,
      signal: options?.signal,
      maxOutputBytes: options?.maxOutputBytes,
    });
  }
  return spawnBuffered(argv[0], argv.slice(1), {
    cwd: workdir,
    input: options?.input,
    timeoutMs: options?.timeoutMs,
    signal: options?.signal,
    maxOutputBytes: options?.maxOutputBytes,
  });
}

/**
 * Run `node .hm2b/bin/hm2b.js ...` inside the target (WSL or local).
 */
export function runHm2bInTarget(
  target: DrvportExecutionTarget,
  runnerArgs: string[],
  options?: { timeoutMs?: number; input?: string; signal?: AbortSignal },
): Promise<TargetExecResult> {
  if (target.mode === 'wsl') {
    return execArgvInTarget(target, ['node', '.hm2b/bin/hm2b.js', ...runnerArgs], {
      timeoutMs: options?.timeoutMs ?? 30_000,
      input: options?.input,
      signal: options?.signal,
    });
  }
  const { command, env } = resolveNodeInvocation();
  return spawnBuffered(command, [path.join(target.linuxWorkdir, '.hm2b', 'bin', 'hm2b.js'), ...runnerArgs], {
    cwd: target.linuxWorkdir,
    env: env ? { ...process.env, ...env } : process.env,
    timeoutMs: options?.timeoutMs ?? 30_000,
    input: options?.input,
    signal: options?.signal,
  });
}

/**
 * Run `node .hm2b/shims/hook.mjs ...` inside the target (WSL or local).
 */
export function runHookShimInTarget(
  target: DrvportExecutionTarget,
  shimArgs: string[],
  options?: { timeoutMs?: number; input?: string; signal?: AbortSignal },
): Promise<TargetExecResult> {
  if (target.mode === 'wsl') {
    return execArgvInTarget(target, ['node', '.hm2b/shims/hook.mjs', ...shimArgs], {
      timeoutMs: options?.timeoutMs ?? 30_000,
      input: options?.input,
      signal: options?.signal,
    });
  }
  const { command, env } = resolveNodeInvocation();
  return spawnBuffered(command, [path.join(target.linuxWorkdir, '.hm2b', 'shims', 'hook.mjs'), ...shimArgs], {
    cwd: target.linuxWorkdir,
    env: env ? { ...process.env, ...env } : process.env,
    timeoutMs: options?.timeoutMs ?? 30_000,
    input: options?.input,
    signal: options?.signal,
  });
}

/**
 * Fast check for whether `.hm2b/bin/hm2b.js` + `.hm2b/install/runtime.json` exist in target.
 * On Windows→WSL, checks the UNC path first (instant `fs.existsSync`, zero subprocess overhead!),
 * and falls back to WSL check only if UNC access is unavailable.
 */
export function isDrvportInstalledSync(target: DrvportExecutionTarget): {
  installed: boolean;
  engine?: string;
} {
  const rootPath = target.mode === 'wsl' ? target.uncPath : target.linuxWorkdir;
  try {
    const launcher = path.join(rootPath, '.hm2b', 'bin', 'hm2b.js');
    const runtimeFile = path.join(rootPath, '.hm2b', 'install', 'runtime.json');
    if (!fs.existsSync(launcher) || !fs.existsSync(runtimeFile)) {
      return { installed: false };
    }
    try {
      const runtime = JSON.parse(fs.readFileSync(runtimeFile, 'utf8')) as {
        engine?: { version?: string };
      };
      return {
        installed: true,
        engine: typeof runtime?.engine?.version === 'string' ? runtime.engine.version : undefined,
      };
    } catch {
      return { installed: true };
    }
  } catch {
    return { installed: false };
  }
}

export async function isDrvportInstalledInTarget(
  target: DrvportExecutionTarget,
): Promise<{ installed: boolean; engine?: string }> {
  if (target.mode === 'local') {
    return isDrvportInstalled(target.linuxWorkdir);
  }
  const fast = isDrvportInstalledSync(target);
  if (fast.installed) return fast;

  const probe = await execBashInTarget(
    target,
    `if [ -f .hm2b/bin/hm2b.js ] && [ -f .hm2b/install/runtime.json ]; then cat .hm2b/install/runtime.json; else exit 3; fi`,
    { timeoutMs: 8_000 },
  );
  if (probe.exitCode !== 0) return { installed: false };
  const runtime = parseLastJsonObject(probe.stdout) as {
    engine?: { version?: string };
  } | null;
  if (runtime) {
    return {
      installed: true,
      engine: typeof runtime?.engine?.version === 'string' ? runtime.engine.version : undefined,
    };
  }
  return { installed: true };
}

function sha256Buffer(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex');
}

function verifyBundledArchive(manifest: PackManifest): { archiveBuf: Buffer; bad: string[] } {
  const archivePath = resolveBundledDrvportArchivePath();
  const entries = readTarGzEntries(archivePath);
  const bad: string[] = [];
  for (const entry of manifest.files) {
    const key = entry.path.replace(/\\/g, '/');
    const tarEntry = entries.get(key);
    if (!tarEntry || sha256Buffer(tarEntry.content) !== entry.sha256) {
      bad.push(entry.path);
    }
  }
  return { archiveBuf: fs.readFileSync(archivePath), bad };
}

/**
 * Install the verbatim 611-file `drvport/pack` into either a local directory or a WSL ext4 directory.
 * Always verifies all 611 SHA-256 hashes before extraction, preserves POSIX permissions (`0755`/`0644`),
 * mirrors `skills/` → `.agents/skills/`, writes `.drvport/deveco-install.json`, and resyncs runner receipts.
 */
export async function installDrvportPackInTarget(
  target: DrvportExecutionTarget,
  options?: { force?: boolean },
): Promise<DrvportInstallResult> {
  if (target.mode === 'local') {
    return installDrvportPack(target.linuxWorkdir, options);
  }

  let manifest: PackManifest;
  try {
    manifest = loadBundledDrvportManifest();
  } catch (error) {
    return {
      ok: false,
      code: 'MANIFEST_INVALID',
      message: `读取内置 drvport/manifest.json 失败：${error instanceof Error ? error.message : String(error)}`,
      project: target.linuxWorkdir,
    };
  }

  let archiveBuf: Buffer;
  try {
    const verified = verifyBundledArchive(manifest);
    if (verified.bad.length > 0) {
      return {
        ok: false,
        code: 'PACK_VERIFY_FAILED',
        message: `能力包 SHA-256 校验失败（${verified.bad.length} 个文件不符）：${verified.bad.slice(0, 5).join('、')}`,
        project: target.linuxWorkdir,
      };
    }
    archiveBuf = verified.archiveBuf;
  } catch (error) {
    return {
      ok: false,
      code: 'ARCHIVE_INVALID',
      message: `校验内置 drvport 归档失败：${error instanceof Error ? error.message : String(error)}`,
      project: target.linuxWorkdir,
    };
  }

  const existing = await isDrvportInstalledInTarget(target);
  if (existing.installed && existing.engine && existing.engine !== manifest.engine && !options?.force) {
    return {
      ok: false,
      code: 'VERSION_CONFLICT',
      message: `WSL 目标目录已安装 engine ${existing.engine}，与能力包 ${manifest.engine} 不一致；传 force=true 覆盖安装（运行态 .hm2b/runs 与证据目录不受影响）`,
      project: target.linuxWorkdir,
    };
  }

  // Extract tar.gz verbatim inside WSL ext4 via stdin (preserves 0755/0644 modes and exact LF bytes)
  const extractRes = await execBashInTarget(target, 'tar -xzf -', {
    ensureDir: true,
    input: archiveBuf,
    timeoutMs: 60_000,
  });
  if (extractRes.exitCode !== 0) {
    return {
      ok: false,
      code: 'WSL_EXTRACT_FAILED',
      message: `在 WSL (${target.distro}) 解压 drvport 能力包失败：${extractRes.stderr.trim() || extractRes.stdout.trim()}`,
      project: target.linuxWorkdir,
    };
  }

  // Post-extract inside WSL: mirror skills -> .agents/skills, write .drvport/deveco-install.json, resync runner receipts
  const portableRepo =
    manifest.source?.repo && manifest.source?.tag
      ? `${manifest.source.repo}@${manifest.source.tag}`
      : `${manifest.bundle.id}@${manifest.bundle.version}`;

  const postInstallPayload = JSON.stringify({
    bundle: manifest.bundle,
    engine: manifest.engine,
    fileCount: manifest.files.length,
    packPaths: manifest.files.map((f) => f.path),
    portableRepo,
    localCheckout: resolvePluginRoot(),
  });

  const postInstallScript = `
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const payload = JSON.parse(fs.readFileSync(0, 'utf8'));
const project = process.cwd();

function copyTree(src, dest) {
  if (!fs.existsSync(src)) return 0;
  let count = 0;
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isDirectory()) count += copyTree(s, d);
    else if (entry.isFile()) {
      fs.mkdirSync(path.dirname(d), { recursive: true });
      fs.copyFileSync(s, d);
      count += 1;
    }
  }
  return count;
}

const mirroredSkills = copyTree(path.join(project, 'skills'), path.join(project, '.agents', 'skills'));
fs.mkdirSync(path.join(project, '.drvport'), { recursive: true });
const record = {
  schema: 'deveco.drvport-install/v1',
  bundle: payload.bundle,
  engine: payload.engine,
  files: payload.fileCount,
  mirrored_skills_dir: '.agents/skills',
  repo: payload.portableRepo,
  local_checkout: payload.localCheckout,
  local_checkout_note: 'local，非运行依赖：仅记录本次安装源的本地插件绝对路径，不参与 repo 便携判断',
  installed_at: new Date().toISOString(),
};
fs.writeFileSync(path.join(project, '.drvport', 'deveco-install.json'), JSON.stringify(record, null, 2) + '\\n');

// Resync runner receipts
const receiptsDir = path.join(project, '.hm2b', 'install', 'receipts');
const packSet = new Set(payload.packPaths);
const receiptResync = [];
if (fs.existsSync(receiptsDir)) {
  for (const proj of fs.readdirSync(receiptsDir, { withFileTypes: true })) {
    if (!proj.isDirectory()) continue;
    const receiptPath = path.join(receiptsDir, proj.name, payload.bundle.id + '.json');
    if (!fs.existsSync(receiptPath)) continue;
    try {
      const receipt = JSON.parse(fs.readFileSync(receiptPath, 'utf8'));
      if (receipt.schema !== 'hm2b.install/v2' || !Array.isArray(receipt.files)) continue;
      let packEntries = 0, resynced = 0, changed = false;
      for (const entry of receipt.files) {
        if (typeof entry.path !== 'string' || typeof entry.sha256 !== 'string') continue;
        if (!packSet.has(entry.path)) continue;
        packEntries++;
        const disk = path.join(project, entry.path);
        if (!fs.existsSync(disk) || !fs.statSync(disk).isFile()) continue;
        const actual = crypto.createHash('sha256').update(fs.readFileSync(disk)).digest('hex');
        if (actual !== entry.sha256) {
          entry.sha256 = actual;
          resynced++;
          changed = true;
        }
      }
      if (changed) {
        receipt.updated_at = new Date().toISOString();
        fs.writeFileSync(receiptPath, JSON.stringify(receipt, null, 2) + '\\n');
        receiptResync.push({ receipt: path.relative(project, receiptPath), pack_entries: packEntries, resynced, updated_at: receipt.updated_at });
      }
    } catch {}
  }
}
process.stdout.write(JSON.stringify({ mirroredSkills, receiptResync }));
`;

  const postRes = await execArgvInTarget(target, ['node', '-e', postInstallScript], {
    input: postInstallPayload,
    timeoutMs: 30_000,
  });
  if (postRes.exitCode !== 0) {
    return {
      ok: false,
      code: 'WSL_POST_INSTALL_FAILED',
      message: `WSL 安装后校验/镜像失败（请确认 WSL 内已安装 Node.js >= 20）：${postRes.stderr.trim() || postRes.stdout.trim()}`,
      project: target.linuxWorkdir,
    };
  }

  let postData: { mirroredSkills?: number; receiptResync?: DrvportInstallResult['receiptResync'] } = {};
  const parsedPost = parseLastJsonObject(postRes.stdout);
  if (parsedPost) {
    postData = parsedPost as typeof postData;
  }

  return {
    ok: true,
    project: target.linuxWorkdir,
    bundle: manifest.bundle,
    engine: manifest.engine,
    files: manifest.files.length,
    mirroredSkills: postData.mirroredSkills ?? 0,
    receiptResync: postData.receiptResync ?? [],
    runner: `${target.linuxWorkdir.replace(/\/+$/, '')}/.hm2b/bin/hm2b.js`,
  };
}

/**
 * Probe WSL (or local Linux) runtime environment: OS, kernel, Node, Git, Python2/3, SCons,
 * riscv64 toolchain, drvport installation status, and optional `hm2b platform check d21x`.
 */
export async function probeWslEnvironment(
  target: DrvportExecutionTarget,
  options?: { runPlatformCheck?: boolean; platform?: string; signal?: AbortSignal },
): Promise<WslEnvironmentReport> {
  const probeScript = [
    'probe_cmd() {',
    '  local bin="$1"; shift',
    '  if command -v "$bin" >/dev/null 2>&1; then',
    '    "$bin" "$@" 2>&1 | head -n 1',
    '    return 0',
    '  fi',
    '  return 1',
    '}',
    'OS_NAME=$(grep -m1 "^PRETTY_NAME=" /etc/os-release 2>/dev/null | cut -d= -f2- | tr -d \'"\')',
    '[ -n "$OS_NAME" ] || OS_NAME=$(uname -s)',
    'KERNEL=$(uname -r 2>/dev/null || true)',
    'NODE_V=$(probe_cmd node -v || true)',
    'GIT_V=$(probe_cmd git --version || true)',
    'PY2_V=$(probe_cmd python2 --version || probe_cmd python2.7 --version || true)',
    'PY3_V=$(probe_cmd python3 --version || true)',
    'SCONS_V=$(probe_cmd scons --version || true)',
    'GCC_V=$(probe_cmd riscv64-unknown-elf-gcc --version || true)',
    'INSTALLED=0',
    'if [ -f .hm2b/bin/hm2b.js ] && [ -f .hm2b/install/runtime.json ]; then INSTALLED=1; fi',
    'printf "OS=%s\\nKERNEL=%s\\nNODE=%s\\nGIT=%s\\nPY2=%s\\nPY3=%s\\nSCONS=%s\\nGCC=%s\\nINSTALLED=%s\\n" "$OS_NAME" "$KERNEL" "$NODE_V" "$GIT_V" "$PY2_V" "$PY3_V" "$SCONS_V" "$GCC_V" "$INSTALLED"',
  ].join('\n');

  const res = await execBashInTarget(target, probeScript, {
    ensureDir: true,
    timeoutMs: 15_000,
    signal: options?.signal,
  });

  if (res.exitCode !== 0 && !res.stdout.includes('OS=')) {
    return {
      ok: false,
      target,
      drvportInstalled: false,
      error: res.stderr.trim() || res.stdout.trim() || `probe exited with code ${res.exitCode}`,
    };
  }

  const kv: Record<string, string> = {};
  for (const line of res.stdout.split(/\r?\n/)) {
    const idx = line.indexOf('=');
    if (idx <= 0) continue;
    kv[line.slice(0, idx)] = line.slice(idx + 1).trim();
  }

  const drvportInstalled = kv.INSTALLED === '1';
  let platformCheckD21x: WslEnvironmentReport['platformCheckD21x'];

  if (options?.runPlatformCheck !== false && drvportInstalled && !options?.signal?.aborted) {
    const plat = options?.platform?.trim() || 'd21x';
    const checkRes = await runHm2bInTarget(target, ['platform', 'check', plat], {
      timeoutMs: 25_000,
      signal: options?.signal,
    });
    platformCheckD21x = {
      ran: true,
      ok: checkRes.exitCode === 0,
      exitCode: checkRes.exitCode,
      output: [checkRes.stdout.trim(), checkRes.stderr.trim()].filter(Boolean).join('\n'),
    };
  }

  return {
    ok: Boolean(kv.NODE) && (!platformCheckD21x || platformCheckD21x.ok),
    target,
    os: kv.OS || undefined,
    kernel: kv.KERNEL || undefined,
    node: kv.NODE || null,
    git: kv.GIT || null,
    python2: kv.PY2 || null,
    python3: kv.PY3 || null,
    scons: kv.SCONS || null,
    riscvGcc: kv.GCC || null,
    drvportInstalled,
    platformCheckD21x,
  };
}
