/**
 * oh_source: OpenHarmony 源码工作区管理（init / sync）。
 *
 * 跨平台实现：
 * - Windows 原生：调用随插件打包的 assets/scripts/source-init.bat / source-sync.bat
 * - Linux / WSL：直接调用系统 repo init / repo sync
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveBundledScriptsDir, resolveWorkspaceRoot } from '../core/runtime-paths.js';
import { toContent, type V2ToolContext } from '../tools/shared/result.js';

interface OhSourceArgs {
  action: 'init' | 'sync';
  directory?: string;
  manifest_url?: string;
  manifest_branch?: string;
  manifest_name?: string;
  groups?: string;
  jobs?: number;
}

const MAX_OUTPUT_LINES = 200;

export function createTool(location: string) {
  return {
    name: 'oh_source',
    description: `OpenHarmony 源码工作区拉取与同步工具（跨 Windows / WSL / Linux）：
- action="init": 初始化 repo 工作区元数据（需 manifest_url，如 https://gitcode.com/openharmony/manifest.git）。若 .repo 已存在则幂等返回。
- action="sync": 按 manifest 同步全部仓库代码（支持 jobs 并发度设置）。`,
    input: {
      type: 'object' as const,
      properties: {
        action: { type: 'string', enum: ['init', 'sync'], description: 'init=初始化工作区元数据；sync=同步代码' },
        directory: { type: 'string', description: '目标源码目录（默认当前会话工作目录）' },
        manifest_url: { type: 'string', description: 'init 必填：manifest 仓库地址' },
        manifest_branch: { type: 'string', description: 'init 可选：manifest 分支，默认 master' },
        manifest_name: { type: 'string', description: 'init 可选：manifest XML 文件名，默认 default.xml' },
        groups: { type: 'string', description: 'init 可选：项目组过滤（逗号分隔，仅允许字母数字._:-）' },
        jobs: { type: 'integer', description: 'sync 可选：并发数（默认 min(CPU核数, 8)）' },
      },
      required: ['action'],
      additionalProperties: false,
    },
    async execute(args: OhSourceArgs, context: V2ToolContext) {
      const cwd = args.directory?.trim() ? path.resolve(args.directory) : resolveWorkspaceRoot({ directory: location });
      fs.mkdirSync(cwd, { recursive: true });
      if (args.action === 'init') {
        return toContent(await runInit(cwd, args, context.signal));
      }
      return toContent(await runSync(cwd, args, context.signal));
    },
  };
}

async function runInit(cwd: string, args: OhSourceArgs, signal?: AbortSignal) {
  const repoDir = path.join(cwd, '.repo');
  if (fs.existsSync(repoDir)) {
    return {
      title: 'oh_source init（已初始化）',
      output: `工作区已包含 .repo/（${repoDir}），无需重复 init。下一步可执行 oh_source(action="sync")。`,
      metadata: { ok: true, success: true, alreadyInitialized: true, repoDir },
    };
  }
  const url = args.manifest_url?.trim();
  if (!url) {
    return {
      title: 'oh_source init 参数缺失',
      output: 'action="init" 必须提供 manifest_url（例如 https://gitcode.com/openharmony/manifest.git）。',
      metadata: { ok: false, success: false, error: 'manifest_url_required' },
    };
  }
  if (args.groups && !/^[A-Za-z0-9_.:-]+(?:[,\s]+[A-Za-z0-9_.:-]+)*$/.test(args.groups)) {
    return {
      title: 'oh_source init groups 格式非法',
      output: 'groups 须为逗号/空白分隔的组名（仅允许字母数字._:-）。',
      metadata: { ok: false, success: false, error: 'invalid_groups' },
    };
  }

  const branch = args.manifest_branch?.trim() || 'master';
  const manifestName = args.manifest_name?.trim() || 'default.xml';

  const result = process.platform === 'win32'
    ? await runWinScript('source-init.bat', [
        '--manifest-url', url,
        '--manifest-branch', branch,
        '--manifest-name', manifestName,
        ...(args.groups ? ['--groups', args.groups] : []),
      ], cwd, signal)
    : await runCommand('repo', [
        'init', '-u', url, '-b', branch, '-m', manifestName,
        ...(args.groups ? ['-g', args.groups] : []),
      ], cwd, signal);

  const ok = result.exitCode === 0;
  return {
    title: ok ? 'oh_source init 成功' : `oh_source init 失败 (exit=${result.exitCode})`,
    output: `${ok ? '✓ 工作区元数据初始化成功' : '✗ 初始化失败'}\n目录: ${cwd}\n耗时: ${result.durationMs}ms\n\n${tailLines(result.output, MAX_OUTPUT_LINES)}`,
    metadata: { ok, success: ok, cwd, exitCode: result.exitCode, durationMs: result.durationMs },
  };
}

async function runSync(cwd: string, args: OhSourceArgs, signal?: AbortSignal) {
  const repoDir = path.join(cwd, '.repo');
  if (!fs.existsSync(repoDir)) {
    return {
      title: 'oh_source sync 前置失败',
      output: `目录 ${cwd} 尚未初始化（缺少 .repo/），请先调用 oh_source(action="init", manifest_url=...)。`,
      metadata: { ok: false, success: false, error: 'not_initialized' },
    };
  }
  const jobs = Number.isInteger(args.jobs) && (args.jobs as number) > 0
    ? (args.jobs as number)
    : Math.min(os.cpus().length, 8);

  const result = process.platform === 'win32'
    ? await runWinScript('source-sync.bat', ['--jobs', String(jobs)], cwd, signal)
    : await runCommand('repo', ['sync', '-c', `-j${jobs}`], cwd, signal);

  const ok = result.exitCode === 0;
  return {
    title: ok ? 'oh_source sync 成功' : `oh_source sync 失败 (exit=${result.exitCode})`,
    output: `${ok ? '✓ 源码同步完成' : '✗ 源码同步部分或全部失败（可重试）'}\n目录: ${cwd}\n并发: ${jobs}\n耗时: ${result.durationMs}ms\n\n${tailLines(result.output, MAX_OUTPUT_LINES)}`,
    metadata: { ok, success: ok, cwd, jobs, exitCode: result.exitCode, durationMs: result.durationMs },
  };
}

function cmdQuote(arg: string): string {
  return /[\s"&|<>^]/.test(arg) ? `"${arg.replace(/"/g, '""')}"` : arg;
}

function runWinScript(scriptName: string, args: string[], cwd: string, signal?: AbortSignal) {
  const scriptDir = process.env.DEVECO_SOURCE_SCRIPTS_DIR?.trim() || resolveBundledScriptsDir();
  const scriptPath = path.join(scriptDir, scriptName);
  if (!fs.existsSync(scriptPath)) {
    return Promise.resolve({
      exitCode: 1,
      durationMs: 0,
      output: `未找到内置脚本：${scriptPath}`,
    });
  }
  const comspec = process.env.ComSpec ?? 'cmd.exe';
  const scriptLine = [scriptPath, ...args].map(cmdQuote).join(' ');
  return runCommand(comspec, ['/d', '/s', '/c', scriptLine], cwd, signal, true);
}

function runCommand(
  cmd: string,
  args: string[],
  cwd: string,
  signal?: AbortSignal,
  verbatim = false,
): Promise<{ exitCode: number | null; durationMs: number; output: string }> {
  const started = Date.now();
  return new Promise((resolve) => {
    const child = spawn(cmd, args, {
      cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsVerbatimArguments: verbatim || undefined,
      windowsHide: true,
    });
    let output = '';
    const onAbort = () => {
      try { child.kill(); } catch { /* ignore */ }
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    child.stdout?.on('data', (d: Buffer) => { output += d.toString('utf8'); });
    child.stderr?.on('data', (d: Buffer) => { output += d.toString('utf8'); });
    child.on('error', (e) => {
      signal?.removeEventListener('abort', onAbort);
      resolve({ exitCode: -1, durationMs: Date.now() - started, output: `启动 ${cmd} 失败: ${e.message}` });
    });
    child.on('close', (code) => {
      signal?.removeEventListener('abort', onAbort);
      resolve({ exitCode: code, durationMs: Date.now() - started, output });
    });
  });
}

function tailLines(text: string, maxLines: number): string {
  const lines = text.split(/\r?\n/);
  if (lines.length <= maxLines) return text.trim();
  return `...（已截断，仅保留末尾 ${maxLines} 行）\n${lines.slice(-maxLines).join('\n')}`;
}
