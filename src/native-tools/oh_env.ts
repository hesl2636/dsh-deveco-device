/**
 * oh_env: OpenHarmony 南向工具链与开发环境自检/配置工具（check / install）。
 *
 * - Windows: 复用随插件打包的 assets/scripts/toolchain-inspect.js / setenv_win.bat
 * - Linux / WSL: 探测 hb / gn / ninja / arm-none-eabi-gcc / riscv32-unknown-elf-gcc / JLinkExe / openocd / python3 / git / repo
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { resolveBundledScriptsDir, resolveWorkspaceRoot } from '../core/runtime-paths.js';
import { resolveNodeInvocation } from '../drvport/installer.js';
import { toContent, type V2ToolContext } from '../tools/shared/result.js';

interface OhEnvArgs {
  action: 'check' | 'install';
  root?: string;
}

interface EnvProbeItem {
  id: string;
  required: boolean;
  status: 'ok' | 'warn' | 'fail';
  version?: string;
  location?: string;
  fix?: string;
}

const POSIX_PROBES: Array<{ id: string; bin: string; args: string[]; required: boolean; fix: string }> = [
  { id: 'python3', bin: 'python3', args: ['--version'], required: true, fix: '安装 Python 3.8+' },
  { id: 'hb', bin: 'hb', args: ['--version'], required: true, fix: 'pip install build/hb 或配置 prebuilts' },
  { id: 'gn', bin: 'gn', args: ['--version'], required: true, fix: '安装 GN 或加入 PATH' },
  { id: 'ninja', bin: 'ninja', args: ['--version'], required: true, fix: '安装 Ninja 或加入 PATH' },
  { id: 'arm-none-eabi-gcc', bin: 'arm-none-eabi-gcc', args: ['--version'], required: false, fix: 'Cortex-M 编译需安装 gcc-arm-none-eabi' },
  { id: 'riscv32-unknown-elf-gcc', bin: 'riscv32-unknown-elf-gcc', args: ['--version'], required: false, fix: 'RISC-V 编译需安装 riscv32 工具链' },
  { id: 'JLinkExe', bin: 'JLinkExe', args: ['-?'], required: false, fix: '安装 SEGGER J-Link（WSL 可通过 Windows 侧 interop）' },
  { id: 'openocd', bin: 'openocd', args: ['--version'], required: false, fix: '如需 OpenOCD 烧录请安装 openocd' },
  { id: 'git', bin: 'git', args: ['--version'], required: true, fix: '安装 git' },
  { id: 'repo', bin: 'repo', args: ['--version'], required: false, fix: '源码拉取需要 repo 工具' },
];

export function createTool(location: string) {
  return {
    name: 'oh_env',
    description: `OpenHarmony 南向编译链与宿主环境检查/配置工具（跨 Windows / WSL / Linux）：
- action="check": 检查当前工作区与宿主机编译链就绪性（hb/gn/ninja/交叉编译链/烧录调试工具等），输出逐项状态与修复建议。
- action="install": （Windows）执行内置 setenv_win.bat 配置工程内工具链环境并复检；Linux/WSL 输出标准配置指引。`,
    input: {
      type: 'object' as const,
      properties: {
        action: { type: 'string', enum: ['check', 'install'], description: 'check=检查环境就绪性；install=配置编译链环境' },
        root: { type: 'string', description: 'OpenHarmony 工作区根目录（默认当前会话工作目录）' },
      },
      required: ['action'],
      additionalProperties: false,
    },
    async execute(args: OhEnvArgs, _context: V2ToolContext) {
      const root = args.root?.trim() ? path.resolve(args.root) : resolveWorkspaceRoot({ directory: location });
      if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
        return toContent({
          title: 'oh_env 路径无效',
          output: `指定的工作区目录不存在：${root}`,
          metadata: { ok: false, success: false, error: 'root_invalid' },
        });
      }

      if (args.action === 'install') {
        return toContent(runInstall(root));
      }
      return toContent(runCheck(root));
    },
  };
}

function runCheck(root: string) {
  if (process.platform === 'win32') {
    const scriptDir = process.env.DEVECO_ENV_SCRIPTS_DIR?.trim() || resolveBundledScriptsDir();
    const inspectJs = path.join(scriptDir, 'toolchain-inspect.js');
    if (fs.existsSync(inspectJs)) {
      const { command, env } = resolveNodeInvocation();
      const r = spawnSync(command, [inspectJs, '--root', root], {
        encoding: 'utf8',
        env: env ? { ...process.env, ...env } : process.env,
        windowsHide: true,
        timeout: 30_000,
      });
      const stdout = r.stdout ?? '';
      const envelope = parseLastJson(stdout);
      if (envelope && envelope.ok === true && envelope.data) {
        const data = envelope.data as Record<string, unknown>;
        const tools = (Array.isArray(data.tools) ? data.tools : []) as Array<Record<string, unknown>>;
        const lines = [
          `Windows 工具链检测完成（工作区: ${root}）`,
          `ready: ${String(data.ready ?? false)}`,
          ...tools.map((t) => `- ${String(t.id)}: ${String(t.status ?? 'unknown')}${t.version ? ` (${String(t.version)})` : ''}${t.message ? ` — ${String(t.message)}` : ''}`),
        ];
        return {
          title: `oh_env check (Windows)`,
          output: lines.join('\n'),
          metadata: { ok: true, success: true, platform: 'win32', root, data },
        };
      }
    }
  }

  // Cross-platform fallback / Linux / WSL native probe
  const checks: EnvProbeItem[] = POSIX_PROBES.map((p) => probeBinary(p));
  const ohSourceReady = fs.existsSync(path.join(root, 'build', 'hb')) || fs.existsSync(path.join(root, 'kernel', 'liteos_m'));
  const failCount = checks.filter((c) => c.status === 'fail').length;
  const lines = [
    `环境自检报告（平台: ${process.platform}，工作区: ${root}）`,
    `- OpenHarmony 源码结构: ${ohSourceReady ? '已检测到 (build/hb 或 kernel/liteos_m)' : '未检测到完整 OH 源码树'}`,
    ...checks.map((c) => {
      const tag = c.status === 'ok' ? '✓' : c.status === 'warn' ? '⚠' : '✗';
      return `- [${tag}] ${c.id}: ${c.version ?? '未安装'}${c.fix && c.status !== 'ok' ? ` → ${c.fix}` : ''}`;
    }),
  ];
  return {
    title: `oh_env check (${failCount === 0 ? '通过' : `${failCount} 项必装缺失`})`,
    output: lines.join('\n'),
    metadata: {
      ok: failCount === 0,
      success: failCount === 0,
      platform: process.platform,
      root,
      ohSourceReady,
      checks,
    },
  };
}

function runInstall(root: string) {
  if (process.platform !== 'win32') {
    return {
      title: 'oh_env install（Linux/WSL 指引）',
      output: [
        `当前平台为 ${process.platform}，请根据 oh_env(action="check") 缺项安装工具链：`,
        '1. 安装 hb/gn/ninja: 在 OH 根目录执行 `bash build/prebuilts_download.sh` 或 `pip install --user build/hb`',
        '2. Cortex-M 工具链: 安装 `gcc-arm-none-eabi` 并加入 PATH',
        '3. RISC-V 工具链: 安装 `riscv32-unknown-elf-gcc` 并加入 PATH',
        '完成后重新运行 oh_env(action="check") 验证。',
      ].join('\n'),
      metadata: { ok: true, success: true, platform: process.platform, root },
    };
  }

  const scriptDir = process.env.DEVECO_ENV_SCRIPTS_DIR?.trim() || resolveBundledScriptsDir();
  const setenvBat = path.join(scriptDir, 'setenv_win.bat');
  if (!fs.existsSync(setenvBat)) {
    return {
      title: 'oh_env install 失败',
      output: `未找到内置脚本：${setenvBat}`,
      metadata: { ok: false, success: false, error: 'script_not_found' },
    };
  }
  const comspec = process.env.ComSpec ?? 'cmd.exe';
  const r = spawnSync(comspec, ['/d', '/s', '/c', `call "${setenvBat}" "${root}"`], {
    cwd: root,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 60_000,
  });
  const ok = r.status === 0;
  return {
    title: ok ? 'oh_env install 完成' : `oh_env install 失败 (exit=${r.status})`,
    output: `${ok ? '✓ 环境配置脚本执行完成' : '✗ 环境配置脚本失败'}\n\n${(r.stdout || r.stderr || '').trim().slice(-4000)}`,
    metadata: { ok, success: ok, root, exitCode: r.status },
  };
}

function probeBinary(p: { id: string; bin: string; args: string[]; required: boolean; fix: string }): EnvProbeItem {
  const r = spawnSync(p.bin, p.args, {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 5000,
    shell: process.platform === 'win32',
  });
  if (r.error || (r.status !== 0 && !r.stdout && !r.stderr)) {
    return {
      id: p.id,
      required: p.required,
      status: p.required ? 'fail' : 'warn',
      fix: p.fix,
    };
  }
  const firstLine = `${r.stdout ?? ''}\n${r.stderr ?? ''}`
    .split(/\r?\n/)
    .map((s) => s.trim())
    .find(Boolean);
  return {
    id: p.id,
    required: p.required,
    status: 'ok',
    version: firstLine?.slice(0, 120),
  };
}

function parseLastJson(text: string): Record<string, unknown> | null {
  let found: Record<string, unknown> | null = null;
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('{')) continue;
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (parsed && typeof parsed === 'object' && 'ok' in (parsed as Record<string, unknown>)) {
        found = parsed as Record<string, unknown>;
      }
    } catch { /* ignore */ }
  }
  return found;
}
