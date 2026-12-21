/**
 * 宿主环境封装：Windows 原生 / WSL / Linux 原生识别、PowerShell 探测、路径互译。
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export type HostEnv = 'windows' | 'wsl' | 'linux' | 'other';

/** 是否运行在 Windows 原生环境 */
export function isWindows(): boolean {
  return process.platform === 'win32';
}

/** 是否运行在 WSL 环境 */
export function isWsl(): boolean {
  if (process.platform !== 'linux') return false;
  return process.env.WSL_DISTRO_NAME !== undefined ||
    fs.existsSync('/proc/sys/fs/binfmt_misc/WSLInterop');
}

/** 当前宿主环境 */
export function hostEnv(): HostEnv {
  if (process.platform === 'win32') return 'windows';
  if (process.platform === 'linux') return isWsl() ? 'wsl' : 'linux';
  return 'other';
}

/** 宿主环境的中文标签 */
export function envLabel(env: HostEnv = hostEnv()): string {
  switch (env) {
    case 'windows': return 'Windows 原生';
    case 'wsl': return 'WSL';
    case 'linux': return 'Linux 原生';
    default: return `${process.platform}（未验证平台）`;
  }
}

export interface PowerShellInfo {
  /** 可执行文件名 */
  exe: string;
  /** desktop = Windows PowerShell 5.1；core = PowerShell 7+ */
  edition: 'desktop' | 'core';
}

function probe(exe: string): boolean {
  const r = spawnSync(exe, ['-NoProfile', '-Command', 'exit 0'], { stdio: 'ignore' });
  return !r.error && r.status === 0;
}

/** 探测可用的 PowerShell：Windows/WSL 优先 powershell.exe，否则回退 pwsh */
export function findPowerShell(): PowerShellInfo | null {
  const env = hostEnv();
  if (env === 'windows' || env === 'wsl') {
    if (probe('powershell.exe')) return { exe: 'powershell.exe', edition: 'desktop' };
  }
  if (probe('pwsh')) return { exe: 'pwsh', edition: 'core' };
  return null;
}

/** 本地路径 → 传给 PowerShell 的路径 */
export function toWinPath(localPath: string): string {
  const abs = pathResolve(localPath);
  const env = hostEnv();
  if (env === 'windows' || env === 'linux' || env === 'other') return path.resolve(abs);
  const r = spawnSync('wslpath', ['-w', abs]);
  if (r.error || r.status !== 0) {
    throw new Error(`路径转换失败（wslpath ${abs}）：${r.error?.message ?? r.stderr}`);
  }
  return r.stdout.toString().trim();
}

/** PowerShell 返回的路径 → 本地视角路径 */
export function fromWinPath(winPath: string): string {
  const env = hostEnv();
  if (env === 'windows' || env === 'linux' || env === 'other') return path.resolve(winPath);
  const r = spawnSync('wslpath', ['-u', winPath]);
  if (r.error || r.status !== 0) {
    throw new Error(`路径转换失败（wslpath -u ${winPath}）：${r.error?.message ?? r.stderr}`);
  }
  return r.stdout.toString().trim();
}

function pathResolve(p: string): string {
  const home = os.homedir();
  if (p === '~') return home;
  if (p.startsWith('~/') || p.startsWith('~\\')) return home + p.slice(1);
  return p;
}
