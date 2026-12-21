/**
 * 材料暂存：构建机侧材料 → 工作副本
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface StageResult {
  /** 实际采用的暂存方式：rsync | copy */
  method: 'rsync' | 'copy';
  /** 目标目录 */
  dst: string;
}

function hasRsync(): boolean {
  const r = spawnSync('rsync', ['--version'], { stdio: 'ignore' });
  return !r.error && r.status === 0;
}

/**
 * 把 src 目录内容同步进 dst：优先 rsync，无 rsync 时回退 fs.cpSync。
 * 两条路径都解引用符号链接并排除 .git。
 */
export function syncDirInto(src: string, dst: string): StageResult {
  const absSrc = pathAbs(src);
  if (!fs.existsSync(absSrc)) {
    throw new Error(`暂存源目录不存在：${absSrc}`);
  }
  fs.mkdirSync(dst, { recursive: true });
  if (hasRsync()) {
    const r = spawnSync('rsync', ['-aL', '--delete', '--exclude=.git', `${absSrc}/`, `${dst}/`], { stdio: 'ignore' });
    if (!r.error && r.status === 0) return { method: 'rsync', dst };
    // rsync 失败时落到拷贝回退
  }
  fs.rmSync(dst, { recursive: true, force: true });
  fs.cpSync(absSrc, dst, {
    recursive: true,
    force: true,
    dereference: true,
    filter: (srcPath) => path.basename(srcPath) !== '.git',
  });
  return { method: 'copy', dst };
}

function pathAbs(p: string): string {
  const home = os.homedir();
  if (p === '~') return home;
  if (p.startsWith('~/') || p.startsWith('~\\')) return home + p.slice(1);
  return p;
}
