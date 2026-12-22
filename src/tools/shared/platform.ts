import fs from 'fs';
import path from 'path';
import { spawn, shell, sleep, streamToText, errMsg, isAbortError, hasGetWriter, spawn_sync } from './proc';

export function cleanCrLf(text: string): string {
  return text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}

export function isWSL(): boolean {
  // /proc/version 在 WSL1/WSL2 中始终含 "microsoft"，不受 systemd/binfmt_misc 状态影响
  try {
    const version = fs.readFileSync('/proc/version', 'utf-8');
    if (/microsoft/i.test(version)) {
      return true;
    }
  } catch {
    /* fall through */
  }
  // 备选：binfmt_misc WSLInterop 条目（interop 已注册时存在，但 systemd 接管后可能消失）
  try {
    if (fs.existsSync('/proc/sys/fs/binfmt_misc/WSLInterop')) {
      return true;
    }
  } catch {
    /* fall through */
  }
  return false;
}

export function isMacOS(): boolean {
  return process.platform === 'darwin';
}

export async function checkCommandAvailable(name: string): Promise<boolean> {
  try {
    const r = process.platform === 'win32'
      ? await shell`where.exe ${name}`
      : await shell`which ${name}`;
    return r.exitCode === 0;
  } catch {
    return false;
  }
}

async function findLinuxExe(names: string[]): Promise<string | null> {
  for (const n of names) {
    if (await checkCommandAvailable(n)) {
      return n;
    }
  }
  return null;
}

export { findLinuxExe };

export async function wslpathToWin(linuxPath: string): Promise<string> {
  const child = spawn(['wslpath', '-w', linuxPath], { stdout: 'pipe', stderr: 'pipe' });
  const out = (await streamToText(child.stdout)).trim();
  await child.exited;
  return out;
}

// ── 跨系统路径归一 ──
// 外部配置（flash_config.json 等）里的路径，作者可能写 Linux（/home/...、/mnt/c/...）、
// Windows（C:\...）或 WSL UNC（\\wsl.localhost\Distro\...）任一格式，统一在此归一：
// Linux 形态供 WSL 侧 fs 检查，Windows 形态供 PowerShell 侧执行。

/** Windows 格式判定：盘符路径（C:\ 或 C:/）或 UNC（\\...） */
export function isWindowsPath(p: string): boolean {
  return /^([A-Za-z]:[\\\/]|\\\\)/.test(p);
}

/** 任意格式 → Linux 路径（WSL 侧 fs 检查用）。已是 Linux 路径则原样返回。 */
export function toLinuxPath(p: string): string {
  if (!isWindowsPath(p)) {
    return p;
  }
  return p
    .replace(/^\\\\wsl(?:\$|\.localhost)\\[^\\]+/i, '') // \\wsl.localhost\Distro\... → \...（兼容 \\wsl$\Distro 旧写法）
    .replace(/^([A-Za-z]):[\\\/]/, (_m: string, d: string) => `/mnt/${d.toLowerCase()}/`)
    .replace(/\\/g, '/');
}

/** 任意格式 → Windows 可执行路径（PowerShell 调用用）。已是 Windows 路径则原样返回。
 *  /mnt/<盘>/... → <盘>:\...；其余 Linux 路径 → wslpath -w（\\wsl.localhost\... UNC）。 */
export async function toWindowsPath(p: string): Promise<string> {
  if (isWindowsPath(p)) {
    return p;
  }
  const m = p.match(/^\/mnt\/([A-Za-z])\/(.*)$/);
  if (m) {
    return `${m[1].toUpperCase()}:\\${m[2].replace(/\//g, '\\')}`;
  }
  return wslpathToWin(p);
}

import { resolveWorkspaceRoot } from '../../core/runtime-paths.js';

export function resolveWorktree(context: {
  worktree?: string
  directory?: string
}): string {
  return resolveWorkspaceRoot(context);
}

export function makeTempFile(worktree: string, prefix: string, ext: string, useInterop: boolean): {
  linuxPath: string
  winPath: string
} {
  const ts = Date.now();
  if (useInterop) {
    try {
      fs.mkdirSync('/mnt/c/tmp', { recursive: true });
    } catch {
      /* ignore */
    }
    const linuxPath = `/mnt/c/tmp/${prefix}_${ts}.${ext}`;
    const winPath = `C:\\tmp\\${prefix}_${ts}.${ext}`;
    return { linuxPath, winPath };
  }
  const linuxPath = path.join(worktree, 'out', '.tmp', `${prefix}_${ts}.${ext}`);
  fs.mkdirSync(path.dirname(linuxPath), { recursive: true });
  return { linuxPath, winPath: linuxPath };
}

export interface ExecResult {
  stdout: string
  stderr: string
  exitCode: number
  error: string
}

export const VSOCK_RETRY_COUNT = 1;
export const VSOCK_RETRY_DELAY = 500;

export function isVsockError(err: unknown): boolean {
  const msg = errMsg(err);
  return msg.includes('vsock') || msg.includes('UtilAcceptVsock') || msg.includes('accept4');
}

// ── interop 健康层：预检 + 自愈 + 复检（vsock 分钟级波动，实证疗法 = binfmt_misc 刷新）──

const INTEROP_TTL_MS = 10_000;
const INTEROP_PROBE_TIMEOUT_MS = 4_000;
let interopHealthyAt = 0;

function runSh(cmd: string): boolean {
  try {
    return spawn_sync(['sh', '-c', cmd], { timeout: 3000 }).exitCode === 0;
  } catch {
    return false;
  }
}

async function probeInteropOnce(): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), INTEROP_PROBE_TIMEOUT_MS);
  try {
    const child = spawn(['powershell.exe', '-NoProfile', '-Command', 'echo ok'], {
      stdout: 'pipe', stderr: 'pipe', signal: controller.signal,
    });
    const outP = streamToText(child.stdout);
    const code = await child.exited;
    const out = cleanCrLf(await outP);
    return code === 0 && out.includes('ok');
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 确保 WSL interop 可用：健康缓存命中 → 直接放行；探测失败 → binfmt_misc 刷新自愈 → 复检。
 * 自愈命令 sudo -n 非交互（需免密 sudo；不可用则返回手工指引）。
 * 挂起形态的 vsock 故障在预检 4s 内暴露，不烧业务超时（烧录 120s 等）。
 */
export async function ensureInterop(): Promise<{ ok: boolean; healed: boolean; detail: string }> {
  if (!isWSL()) {
    return { ok: true, healed: false, detail: '' };
  }
  if (Date.now() - interopHealthyAt < INTEROP_TTL_MS) {
    return { ok: true, healed: false, detail: '' };
  }
  if (await probeInteropOnce()) {
    interopHealthyAt = Date.now();
    return { ok: true, healed: false, detail: '' };
  }

  const wsi = '/proc/sys/fs/binfmt_misc/WSLInterop';
  let healed = false;
  if (fs.existsSync(wsi)) {
    healed = runSh(`echo -1 | sudo -n tee ${wsi} >/dev/null`) && runSh(`echo 1 | sudo -n tee ${wsi} >/dev/null`);
    if (healed) {
      await sleep(300);
    }
  }
  if (await probeInteropOnce()) {
    interopHealthyAt = Date.now();
    return { ok: true, healed, detail: healed ? 'vsock 故障已自愈（binfmt_misc 刷新）' : '' };
  }
  return {
    ok: false, healed,
    detail: [
      'WSL interop 不可用，自愈失败（binfmt_misc 刷新无效）。',
      healed ? '' : '（sudo -n 不可用或 WSLInterop 条目缺失——可手工执行：',
      healed ? '' : '  echo -1 | sudo tee /proc/sys/fs/binfmt_misc/WSLInterop; echo 1 | sudo tee /proc/sys/fs/binfmt_misc/WSLInterop）',
      '仍失败则需在 Windows 终端执行 wsl --shutdown，等待 10s 后重开 WSL。',
    ].filter(Boolean).join('\n'),
  };
}

/** 向子进程 stdin 写入文本并关闭（兼容 Web writer 与 Node stream 两种形态） */
function writeStdin(stdin: string | undefined, child: { stdin?: unknown }): void {
  if (stdin === undefined || !child.stdin) {
    return;
  }
  try {
    if (hasGetWriter(child.stdin)) {
      const writer = child.stdin.getWriter();
      writer.write(new TextEncoder().encode(stdin));
      writer.close();
    } else {
      const nodeStdin = child.stdin as NodeJS.WritableStream;
      nodeStdin.write(stdin);
      nodeStdin.end();
    }
  } catch {
    /* ignore */
  }
}

/** 子进程异常分类：vsock 错误未重试完 → retry；非 vsock 中止 → timeout；其余原样返回 */
function handleProcessError(err: unknown, controller: AbortController, attempt: number, maxAttempts: number): { result: ExecResult; retry: boolean } {
  const isAbort = isAbortError(err) || controller.signal.aborted;
  if (isVsockError(err) && attempt < maxAttempts - 1) {
    return { result: { stdout: '', stderr: '', exitCode: -1, error: '' }, retry: true };
  }
  if (isAbort && !isVsockError(err)) {
    return { result: { stdout: '', stderr: '', exitCode: -1, error: 'timeout' }, retry: false };
  }
  return {
    result: { stdout: '', stderr: '', exitCode: -1, error: isVsockError(err) ? 'vsock_failed' : errMsg(err) },
    retry: false,
  };
}

/**
 * vsock 断开的第二种形态：进程能启动但立即退出（exitCode != 0，错误只进
 * stderr 文本如 "WSL ERROR: UtilAcceptVsock: accept4 failed"，不抛 JS 异常）。
 * 此场景必须识别为 vsock_failed——否则调用方拿到 error:"" + 空输出，
 * 被上层误报为"设备空闲/未连接"等误导信息。
 */
function checkVsockExit(
  exitCode: number,
  stdoutText: string,
  stderrText: string,
  attempt: number,
  maxAttempts: number,
): { retry: boolean; result: ExecResult | null } {
  if (exitCode === 0) {
    return { retry: false, result: null };
  }
  const hasVsock = stderrText.includes('UtilAcceptVsock') || stderrText.includes('vsock') ||
      stdoutText.includes('UtilAcceptVsock') || stdoutText.includes('vsock');
  if (!hasVsock) {
    return { retry: false, result: null };
  }
  if (attempt < maxAttempts - 1) {
    return { retry: true, result: null };
  }
  return { retry: false, result: { stdout: '', stderr: '', exitCode, error: 'vsock_failed' } };
}

/** 单次进程执行（无 interop 预检；vsock 快速重试上限由 VSOCK_RETRY_COUNT 决定，当前为 1 即不重试） */
async function runProcessOnce(
  exe: string,
  args: string[],
  opts: { cwd: string, stdin?: string, timeoutMs: number, useInterop: boolean, signal?: AbortSignal },
): Promise<ExecResult> {
  const maxAttempts = opts.useInterop ? VSOCK_RETRY_COUNT : 1;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (opts.signal?.aborted) {
      return { stdout: '', stderr: 'aborted', exitCode: -1, error: 'aborted' };
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), opts.timeoutMs);
    const effectiveSignal = opts.signal ? AbortSignal.any([controller.signal, opts.signal]) : controller.signal;

    try {
      const child = spawn([exe, ...args], {
        cwd: opts.cwd,
        stdin: opts.stdin,
        stdout: 'pipe',
        stderr: 'pipe',
        signal: effectiveSignal,
      });

      writeStdin(opts.stdin, child);

      const stdoutP = streamToText(child.stdout);
      const stderrP = streamToText(child.stderr);
      const exitCode = await child.exited;
      clearTimeout(timer);

      const stdoutText = cleanCrLf(await stdoutP).trim();
      const stderrText = cleanCrLf(await stderrP).trim();

      const vsockCheck = checkVsockExit(exitCode, stdoutText, stderrText, attempt, maxAttempts);
      if (vsockCheck.retry) {
        await sleep(VSOCK_RETRY_DELAY);
        continue;
      }
      if (vsockCheck.result) {
        return vsockCheck.result;
      }

      return { stdout: stdoutText, stderr: stderrText, exitCode, error: '' };
    } catch (err: unknown) {
      clearTimeout(timer);
      if (opts.signal?.aborted) {
        return { stdout: '', stderr: 'aborted', exitCode: -1, error: 'aborted' };
      }
      const { result, retry } = handleProcessError(err, controller, attempt, maxAttempts);
      if (retry) {
        await sleep(VSOCK_RETRY_DELAY);
        continue;
      }
      return result;
    }
  }
  return { stdout: '', stderr: '', exitCode: -1, error: 'vsock_failed' };
}

/**
 * interop 调用统一入口：预检自愈 + 业务执行 + 中途断开自愈重试一次。
 * 非 interop 调用直通。vsock 中途断开（进程已启动后）两种形态都归一为
 * error:"vsock_failed"，由本层自愈后重试——调用方无需各自处理。
 */
export async function runProcess(
  exe: string,
  args: string[],
  opts: { cwd: string, stdin?: string, timeoutMs: number, useInterop: boolean, signal?: AbortSignal },
): Promise<ExecResult> {
  if (opts.signal?.aborted) {
    return { stdout: '', stderr: 'aborted', exitCode: -1, error: 'aborted' };
  }
  if (opts.useInterop) {
    const pre = await ensureInterop();
    if (!pre.ok) {
      return { stdout: '', stderr: pre.detail, exitCode: -1, error: 'vsock_failed' };
    }
  }
  for (let attempt = 0; ; attempt++) {
    const r = await runProcessOnce(exe, args, opts);
    if (r.error === 'aborted' || opts.signal?.aborted) {
      return r;
    }
    if (r.error !== 'vsock_failed' || !opts.useInterop || attempt >= 1) {
      return r;
    }
    // vsock 中途断开：失效缓存 → 自愈 → 重试一次
    interopHealthyAt = 0;
    const pre = await ensureInterop();
    if (!pre.ok) {
      return { stdout: '', stderr: pre.detail, exitCode: -1, error: 'vsock_failed' };
    }
  }
}

export function vsockFailureHint(): string {
  return `WSL vsock 互操作不可用（预检+自愈后仍失败）。

快速恢复（会话内，不重启 WSL）：
  echo -1 | sudo tee /proc/sys/fs/binfmt_misc/WSLInterop
  echo 1 | sudo tee /proc/sys/fs/binfmt_misc/WSLInterop

仍失败——重启 WSL interop（最后手段，会终止当前会话）：
  在 Windows PowerShell 执行 wsl --shutdown，等待 10 秒后重新打开 WSL

注意：串口日志与厂家烧录工具都在 Windows 侧（interop 开 Windows COM<n>），无需把串口 usbipd attach 进 WSL。修好 interop 后即可用 port="COM<n>" 采集/烧录。`;
}
