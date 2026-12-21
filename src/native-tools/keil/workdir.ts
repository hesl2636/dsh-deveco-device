/**
 * 工作副本管理：转换器仓获取 + 每设备一份的工作副本刷新策略
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { hostEnv } from './host.js';

/** 融合工程目录名 */
export const KEIL_PROJECT_DIR = 'keil_project' as const;

/** 每次转换前从转换器仓刷新的机器目录 */
export const MACHINE_DIRS = ['scripts', KEIL_PROJECT_DIR, 'app', 'sct'] as const;

const SEED_DIRS = ['openharmony_adapter'] as const;

/** 转换器入口脚本 */
const TEMPLATE_ENTRY = ['scripts', 'gen_from_template.ps1'] as const;

/** 转换器仓默认地址与分支 */
const DEFAULT_CONVERTER_URL = 'https://gitcode.com/ohos-devplatform/developtools_keil_project_for_openharmony.git';
const DEFAULT_CONVERTER_REF = 'main';

/** 在 clone 仓根下至多两层目录内探测转换器根 */
function converterRoot(base: string): string | null {
  const has = (d: string) => fs.existsSync(path.join(d, ...TEMPLATE_ENTRY));
  const subdirs = (d: string): string[] => {
    try {
      return fs.readdirSync(d, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => path.join(d, e.name));
    } catch {
      return [];
    }
  };
  if (has(base)) return base;
  for (const lv1 of subdirs(base)) {
    if (has(lv1)) return lv1;
    for (const lv2 of subdirs(lv1)) if (has(lv2)) return lv2;
  }
  return null;
}

/** 归一化仓地址用于比对 */
function sameRepoUrl(a: string, b: string): boolean {
  const norm = (u: string) => u.trim().replace(/\.git$/, '').replace(/[\\/]+$/, '').toLowerCase();
  return norm(a) === norm(b);
}

/** 取 clone 的 origin 地址 */
function remoteOriginUrl(repo: string): string | null {
  const r = spawnSync('git', ['-C', repo, 'remote', 'get-url', 'origin'], { stdio: 'pipe', encoding: 'utf8' });
  return r.status === 0 && r.stdout ? r.stdout.trim() : null;
}

/**
 * 取转换器目录：DEVECO_KEIL_TEMPLATE > 工作副本 converter/。
 * 已有 clone 且 origin 与配置地址一致 → 复用；地址变更或 clone 无效 → 重拉。
 */
export function ensureConverter(workdir: string, note?: (msg: string) => void): string {
  if (process.env.DEVECO_KEIL_TEMPLATE) {
    const t = path.resolve(process.env.DEVECO_KEIL_TEMPLATE);
    if (!fs.existsSync(path.join(t, ...TEMPLATE_ENTRY))) {
      throw new Error(`DEVECO_KEIL_TEMPLATE 指向的目录无效（缺少 ${TEMPLATE_ENTRY.join('/')}）：${t}`);
    }
    return t;
  }
  const repo = path.join(workdir, 'converter');
  const url = process.env.DEVECO_KEIL_CONVERTER_URL || DEFAULT_CONVERTER_URL;
  const ref = process.env.DEVECO_KEIL_CONVERTER_REF || DEFAULT_CONVERTER_REF;
  if (fs.existsSync(repo)) {
    const root = converterRoot(repo);
    const origin = remoteOriginUrl(repo);
    if (root && origin && sameRepoUrl(origin, url)) {
      note?.('▸ 转换器仓：复用工作副本 converter/');
      return root;
    }
    note?.(root ? '▶ 转换器仓地址已变更，重新拉取' : '▶ 转换器仓 clone 无效，重新拉取');
    fs.rmSync(repo, { recursive: true, force: true });
  } else {
    note?.('▶ 首次获取转换器仓（clone → converter/）');
  }
  fs.mkdirSync(workdir, { recursive: true });
  cloneConverter(repo, url, ref, note);
  const root = converterRoot(repo);
  if (!root) {
    throw new Error(`转换器仓内容无效（未找到 ${TEMPLATE_ENTRY.join('/')}）：${url}`);
  }
  return root;
}

/** git 执行封装 */
function gitRun(args: string[]) {
  return spawnSync('git', args, { stdio: 'pipe', encoding: 'utf8' });
}

/** 全量浅 clone */
function fullClone(repo: string, url: string, ref: string): void {
  const r = gitRun(['clone', '--depth', '1', '--branch', ref, url, repo]);
  if (r.status !== 0) {
    throw new Error(
      `转换器仓 clone 失败（${url}，分支 ${ref}）：${(r.stderr || r.error?.message || '').trim()}\n` +
      '  处理：检查网络与 git 可用性，或用环境变量 DEVECO_KEIL_TEMPLATE 指向本地转换器目录。',
    );
  }
}

/** 在 clone 的 git tree 中定位转换器根 */
function converterPrefixInTree(repo: string): string | null {
  const entry = TEMPLATE_ENTRY.join('/');
  const t = gitRun(['-C', repo, 'ls-tree', '-r', '--name-only', 'HEAD']);
  if (t.status !== 0 || !t.stdout) return null;
  const files = t.stdout.split('\n').map((s) => s.trim()).filter(Boolean);
  if (files.includes(entry)) return '';
  const nested = files.filter((p) => p.endsWith(`/${entry}`)).sort((a, b) => a.length - b.length)[0];
  return nested ? nested.slice(0, nested.length - entry.length - 1) : null;
}

/** clone 转换器仓：优先稀疏检出，异常回退全量 */
function cloneConverter(repo: string, url: string, ref: string, note?: (msg: string) => void): void {
  const r = gitRun(['clone', '--depth', '1', '--branch', ref, '--filter=blob:none', '--sparse', url, repo]);
  if (r.status !== 0) {
    fs.rmSync(repo, { recursive: true, force: true });
    note?.('▶ 当前 git 不支持稀疏拉取，回退全量 clone');
    fullClone(repo, url, ref);
    return;
  }
  const prefix = converterPrefixInTree(repo);
  const sparseOk =
    prefix === '' ? gitRun(['-C', repo, 'sparse-checkout', 'disable']).status === 0
    : prefix ? gitRun(['-C', repo, 'sparse-checkout', 'set', prefix]).status === 0
    : false;
  if (!sparseOk) {
    fs.rmSync(repo, { recursive: true, force: true });
    note?.(prefix === null ? '▶ 转换器仓结构未识别，回退全量拉取' : '▶ 稀疏检出失败，回退全量拉取');
    fullClone(repo, url, ref);
  }
}

/** 工作副本默认目录名 */
const WORK_DIR_NAME = 'oh-keil-work';

/** WSL 下已挂载的 Windows 原生盘 */
function wslWindowsMounts(): string[] {
  try {
    const mounts = fs.readFileSync('/proc/mounts', 'utf8');
    const hits: string[] = [];
    for (const line of mounts.split('\n')) {
      const m = /^\S+\s+(\/mnt\/[a-zA-Z])\s+(?:9p|drvfs)\s/.exec(line);
      if (m) hits.push(m[1]);
    }
    return hits;
  } catch {
    return [];
  }
}

/** 默认工作副本根：Windows `%SystemDrive%\`、WSL 首个原生盘 `/mnt/<盘>/`、Linux `~/` */
export function defaultWorkRoot(): string {
  if (process.env.DEVECO_KEIL_WORKROOT) return process.env.DEVECO_KEIL_WORKROOT;
  const env = hostEnv();
  if (env === 'windows') {
    const drive = (process.env.SystemDrive || 'C:').replace(/[\\/]+$/, '');
    return `${drive}\\${WORK_DIR_NAME}`;
  }
  if (env === 'linux') return path.join(os.homedir(), WORK_DIR_NAME);
  const mounts = wslWindowsMounts();
  if (mounts.length > 0) return path.join(mounts[0], WORK_DIR_NAME);
  for (const letter of 'cdefghijklmnopqrstuvwxyz') {
    if (fs.existsSync(`/mnt/${letter}`)) return path.join(`/mnt/${letter}`, WORK_DIR_NAME);
  }
  return path.join('/mnt/c', WORK_DIR_NAME);
}

/**
 * 校验工作副本路径：Windows 拒绝 UNC；WSL 要求 /mnt/<盘>/…；Linux 不限制。
 * @returns 错误消息；null = 校验通过
 */
export function validateWorkdir(workdir: string): string | null {
  const env = hostEnv();
  if (env === 'windows') {
    if (/^[\\/][\\/]/.test(workdir)) {
      const example = `${(process.env.SystemDrive || 'C:').replace(/[\\/]+$/, '')}\\${WORK_DIR_NAME}`;
      return (
        `--workdir 不支持 UNC 路径：${workdir}\n` +
        `  原因：µVision/ARM Compiler 对 UNC 支持不完整。处理：用本地盘路径（如 ${example}\\<工程名>）。`
      );
    }
    return null;
  }
  if (env === 'linux') return null;
  if (!/^\/mnt\/[a-zA-Z](\/|$)/.test(workdir)) {
    const envRoot = process.env.DEVECO_KEIL_WORKROOT;
    const via = envRoot && (workdir === envRoot || workdir.startsWith(`${envRoot.replace(/\/+$/, '')}/`))
      ? '环境变量 DEVECO_KEIL_WORKROOT'
      : '--workdir';
    const example = path.join(wslWindowsMounts()[0] ?? '/mnt/c', WORK_DIR_NAME);
    return (
      `${via} 指向的目录不在 Windows 原生盘（应为 /mnt/<盘>/…，如 ${example}）：${workdir}\n` +
      '  原因：转换与 Keil 编译都在 Windows 侧执行，ext4 路径会转成 \\\\wsl.localhost UNC，µVision/ARM Compiler 对 UNC 支持不完整且遍历极慢。\n' +
      '  处理：改用 --workdir /mnt/<盘>/<目录> 指定原生盘路径后重试。'
    );
  }
  return null;
}

/** 从模板刷新工作副本的机器目录 */
export function refreshMachineDirs(workdir: string, templateDir: string): void {
  fs.mkdirSync(workdir, { recursive: true });
  for (const dir of MACHINE_DIRS) {
    const src = path.join(templateDir, dir);
    const dst = path.join(workdir, dir);
    if (fs.existsSync(dst)) fs.rmSync(dst, { recursive: true, force: true });
    fs.cpSync(src, dst, { recursive: true, force: true });
  }
  for (const dir of SEED_DIRS) {
    const src = path.join(templateDir, dir);
    const dst = path.join(workdir, dir);
    if (!fs.existsSync(dst)) fs.cpSync(src, dst, { recursive: true, force: true });
  }
}

/** 全量重建工作副本时保留的目录与其暂避后缀 */
const KEEP_ON_FRESH: ReadonlyArray<readonly [string, string]> = [
  ['OHOS', '.ohos-keep'],
  ['converter', '.converter-keep'],
];

/** 全量重建工作副本，保留 OHOS/ 源码与 converter/ 仓 */
export function freshWorkdir(workdir: string): void {
  if (!fs.existsSync(workdir)) return;
  const keeps: Array<[src: string, keep: string]> = [];
  for (const [dir, suffix] of KEEP_ON_FRESH) {
    const src = path.join(workdir, dir);
    if (fs.existsSync(src)) {
      const keep = path.join(path.dirname(workdir), `.${path.basename(workdir)}${suffix}`);
      if (fs.existsSync(keep)) fs.rmSync(keep, { recursive: true, force: true });
      fs.renameSync(src, keep);
      keeps.push([src, keep]);
    }
  }
  fs.rmSync(workdir, { recursive: true, force: true });
  fs.mkdirSync(workdir, { recursive: true });
  for (const [src, keep] of keeps) fs.renameSync(keep, src);
}
