/**
 * oh_keil: OHOS L0 Cortex-M 工程一键转 Keil MDK (AC6) 工程 / 在 µVision 中打开。
 *
 * 原生 DSH 工具封装（不调用 process.exit，直接返回结构化输出），支持 Windows 原生 / WSL / Linux。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getActiveConfig } from '../config.js';
import { toContent, type V2ToolContext } from '../tools/shared/result.js';
import type { ErrorItem } from './types.js';
import { findPowerShell, toWinPath, hostEnv, envLabel, type HostEnv, type PowerShellInfo } from './keil/host.js';
import {
  ensureConverter,
  defaultWorkRoot,
  refreshMachineDirs,
  freshWorkdir,
  validateWorkdir,
  MACHINE_DIRS,
  KEIL_PROJECT_DIR,
} from './keil/workdir.js';
import { syncDirInto } from './keil/stage.js';
import { preflight, readOutIdentity } from './keil/preflight.js';
import {
  runConvert,
  extractErrorsFromTail,
  DEFAULT_OHOS_REF,
  ADAPT_GUIDE_REPORT,
  reportsDir,
  conversionLogPath,
} from './keil/convert.js';
import { findUv4, openInKeil } from './keil/open.js';

interface OhKeilArgs {
  action: 'convert' | 'open';
  out?: string;
  sdk?: string;
  pkg?: string;
  uvprojx?: string;
  proj_name?: string;
  xts_split?: 'auto' | 'on' | 'off';
  ohos_ref?: string;
  workdir?: string;
  project?: string;
}

const RESERVED_NAMES = new Set(['out', 'build', 'gen', 'obj', 'Debug', 'Release', 'default']);

export function createTool(location: string) {
  return {
    name: 'oh_keil',
    description: `OpenHarmony L0 (LiteOS-M, Cortex-M) 工程与 Keil MDK (AC6) 互操作工具：
- action="convert": 将 OHOS 编译产物(out) + 原厂 SDK(sdk) + 适配包工作区(pkg) 融合转换为 Keil MDK .uvprojx 工程与 .sct 链接脚本（支持 Windows 原生 / WSL / Linux 材料暂存；转换脚本需 Windows PowerShell 5.1 Desktop）。首次转换必填 out/sdk/pkg；复跑同一工作副本时未传材料自动复用。
- action="open": 在 Keil µVision (UV4.exe) 中打开已转换的 .uvprojx 工程（Windows / WSL 可用）。
注意：仅适用于 L0 + Cortex-M 芯片；RISC-V 等架构请直接走 oh_compile + GCC。`,
    input: {
      type: 'object' as const,
      properties: {
        action: {
          type: 'string',
          enum: ['convert', 'open'],
          description: 'convert=转换为 Keil MDK 工程；open=在 Keil µVision 中打开已转换的 .uvprojx',
        },
        out: { type: 'string', description: 'convert 首次必填：OH 编译产物 out 目录路径' },
        sdk: { type: 'string', description: 'convert 首次必填：原厂 SDK 整包目录（含原厂 Keil 工程）' },
        pkg: { type: 'string', description: 'convert 首次必填：OHOS 工作区根目录（含 device/board、device/soc、vendor）' },
        uvprojx: { type: 'string', description: 'convert 条件必填：原厂 .uvprojx 路径或目录（SDK 含多个工程时必填）' },
        proj_name: { type: 'string', description: 'convert 可选：融合后工程名（决定工作副本名，建议指定）' },
        xts_split: { type: 'string', enum: ['auto', 'on', 'off'], description: 'convert 可选：XTS 用例按 suite 拆分分组，默认 auto' },
        ohos_ref: { type: 'string', description: `convert 可选：转换脚本拉取 OHOS 源码的版本/tag，默认 ${DEFAULT_OHOS_REF}` },
        workdir: { type: 'string', description: 'convert 可选：工作副本目录（Windows 须本地盘；WSL 须 /mnt/<盘>/...）' },
        project: { type: 'string', description: 'open 必填：融合后工程的 .uvprojx 文件路径' },
      },
      required: ['action'],
      additionalProperties: false,
    },
    async execute(args: OhKeilArgs, _context: V2ToolContext) {
      const cfg = getActiveConfig();
      const prevWorkRoot = process.env.DEVECO_KEIL_WORKROOT;
      const prevConverterUrl = process.env.DEVECO_KEIL_CONVERTER_URL;
      if (cfg.keilWorkRoot && !prevWorkRoot) process.env.DEVECO_KEIL_WORKROOT = cfg.keilWorkRoot;
      if (cfg.keilConverterUrl && !prevConverterUrl) process.env.DEVECO_KEIL_CONVERTER_URL = cfg.keilConverterUrl;

      try {
        if (args.action === 'open') {
          return toContent(runOpenAction(args.project));
        }
        return toContent(await runConvertAction(args, location));
      } finally {
        if (prevWorkRoot === undefined) delete process.env.DEVECO_KEIL_WORKROOT;
        else process.env.DEVECO_KEIL_WORKROOT = prevWorkRoot;
        if (prevConverterUrl === undefined) delete process.env.DEVECO_KEIL_CONVERTER_URL;
        else process.env.DEVECO_KEIL_CONVERTER_URL = prevConverterUrl;
      }
    },
  };
}

function formatErrorOutput(title: string, errors: ErrorItem[], extra?: Record<string, unknown>) {
  const lines = errors.map((e) => `- [${e.code}] ${e.message}`);
  return {
    title,
    output: lines.join('\n'),
    metadata: { ok: false, success: false, errors, ...(extra ?? {}) },
  };
}

function powerShellError(host: HostEnv, info: PowerShellInfo | null, extra?: Record<string, unknown>) {
  if (!info) {
    return formatErrorOutput('oh_keil 转换失败：缺少 Windows PowerShell 5.1', [{
      code: 'no_powershell',
      message:
        `未探测到可用的 PowerShell（当前环境：${envLabel(host)}）：\n` +
        '  • Windows 原生：需 PowerShell 5.1 Desktop 在 PATH（powershell.exe）\n' +
        '  • WSL：需启用 interop 调 Windows 侧 powershell.exe\n' +
        '  • Linux 原生：材料暂存/预检已完成，转换脚本需在 Windows 或 WSL 下执行',
    }], extra);
  }
  return formatErrorOutput('oh_keil 转换失败：需要 PowerShell 5.1 Desktop', [{
    code: 'powershell_desktop_required',
    message: `探测到 ${info.exe}（PowerShell 7+/Core），但转换脚本要求 Windows PowerShell 5.1 Desktop（当前环境：${envLabel(host)}）。`,
  }], extra);
}

async function runConvertAction(args: OhKeilArgs, defaultPkgDir: string) {
  const logs: string[] = [];
  const note = (s: string) => logs.push(s);

  const env = hostEnv();
  const ps = findPowerShell();
  if (env === 'linux') {
    note('▸ 当前环境：Linux 原生——参数解析/预检/暂存均可用；转换阶段需要 Windows PowerShell 5.1');
  }
  if ((env === 'windows' || env === 'wsl') && (!ps || ps.edition !== 'desktop')) {
    return powerShellError(env, ps);
  }

  const outArg = args.out;
  const nameSeed = args.proj_name || (outArg ? path.basename(stripTrailingSep(outArg)) : '') || 'default';
  const name = RESERVED_NAMES.has(nameSeed) ? 'default' : nameSeed;
  const workdir = args.workdir
    ? path.resolve(stripTrailingSep(stripTilde(args.workdir)))
    : path.join(defaultWorkRoot(), name);

  const wdErr = validateWorkdir(workdir);
  if (wdErr) {
    return formatErrorOutput('oh_keil workdir 校验失败', [{ code: 'bad_workdir', field: 'workdir', message: wdErr }], { workdir });
  }

  const stampPath = path.join(workdir, '.deveco-convert.json');
  const stamp = readStamp(stampPath);
  const inSdkName = args.sdk ? path.basename(stripTrailingSep(stripTilde(args.sdk))) : null;
  const inOutId = outArg ? readOutIdentity(path.resolve(stripTilde(outArg))) : null;
  const fresh =
    stamp !== null &&
    ((inSdkName !== null && stamp.sdk !== null && inSdkName !== stamp.sdk) ||
      (inOutId?.product != null && stamp.out != null && inOutId.product !== stamp.out) ||
      (inOutId?.company != null && stamp.company != null && inOutId.company !== stamp.company));
  if (fresh) {
    note(`▶ 材料身份变化，全量重建工作副本（保留 OHOS/ 与 converter/）：${workdir}`);
    freshWorkdir(workdir);
  }

  let converterDir: string;
  try {
    converterDir = ensureConverter(workdir, note);
  } catch (e) {
    return formatErrorOutput('oh_keil 转换器仓准备失败', [{ code: 'bad_template', message: e instanceof Error ? e.message : String(e) }], { workdir });
  }

  try {
    note(`▶ 刷新机器目录（${MACHINE_DIRS.join('/')}）`);
    refreshMachineDirs(workdir, converterDir);
  } catch (e) {
    return formatErrorOutput('oh_keil 工作副本刷新失败', [{ code: 'workdir_error', message: e instanceof Error ? e.message : String(e) }], { workdir });
  }

  const staged: string[] = [];
  const pkgWarnings: string[] = [];
  try {
    if (outArg) {
      staged.push(stageOne(outArg, path.join(workdir, 'out'), 'out', note));
    } else if (dirHasContent(path.join(workdir, 'out'))) {
      note(`▸ 复用工作副本已暂存的 out：${path.join(workdir, 'out')}`);
    }
    if (args.sdk && inSdkName) {
      fs.rmSync(path.join(workdir, 'sdk'), { recursive: true, force: true });
      staged.push(stageOne(args.sdk, path.join(workdir, 'sdk', inSdkName), `sdk/${inSdkName}`, note));
    } else if (dirHasContent(path.join(workdir, 'sdk'))) {
      note(`▸ 复用工作副本已暂存的 sdk：${path.join(workdir, 'sdk')}`);
    }
    const pkgRoot = args.pkg ?? (pkgAnyLayerHasContent(workdir) ? undefined : defaultPkgDir);
    const pkgRes = derivePkgLayers(pkgRoot, workdir, note);
    if (pkgRes.errors.length > 0) {
      return formatErrorOutput('oh_keil pkg 层定位失败', pkgRes.errors, { workdir, staged });
    }
    pkgWarnings.push(...pkgRes.warnings);
    for (const [layer, src] of Object.entries(pkgRes.layers)) {
      staged.push(stageOne(src, path.join(workdir, 'pkg', layer), `pkg/${layer}`, note));
    }
  } catch (e) {
    return formatErrorOutput('oh_keil 材料暂存失败', [{ code: 'stage_error', message: e instanceof Error ? e.message : String(e) }], { workdir, staged });
  }

  const baseStamp = fresh ? null : stamp;
  writeStamp(stampPath, {
    sdk: inSdkName ?? baseStamp?.sdk ?? null,
    out: inOutId?.product ?? baseStamp?.out ?? null,
    company: inOutId?.company ?? baseStamp?.company ?? null,
  });

  let uvprojxArg = args.uvprojx;
  if (uvprojxArg && args.sdk && inSdkName) {
    const uvAbs = path.resolve(stripTilde(uvprojxArg));
    const sdkSrc = path.resolve(stripTrailingSep(stripTilde(args.sdk)));
    const norm = (p: string) => (process.platform === 'win32' ? p.toLowerCase() : p);
    if (norm(uvAbs) === norm(sdkSrc) || norm(uvAbs).startsWith(norm(sdkSrc) + path.sep)) {
      uvprojxArg = path.join(workdir, 'sdk', inSdkName, path.relative(sdkSrc, uvAbs));
    }
  }

  const projNameArg = args.proj_name ?? inOutId?.product ?? (fresh ? undefined : stamp?.out) ?? undefined;
  const pf = preflight({ workdir, uvprojx: uvprojxArg, projName: projNameArg });
  if (pf.errors.length > 0) {
    return formatErrorOutput('oh_keil 预检失败', pf.errors, { workdir, staged });
  }

  if (!ps || ps.edition !== 'desktop') {
    return powerShellError(env, ps, { workdir, staged });
  }

  const outDir = pf.resolved.buildRoot ?? path.join(workdir, 'out');
  note(`▶ 启动转换（${ps.exe}，日志：${conversionLogPath(workdir)}）`);
  const result = await runConvert({
    workdir,
    vendorAbs: pf.resolved.vendorAbs,
    outDir,
    projName: pf.resolved.projName,
    xtsSplit: args.xts_split === 'auto' ? undefined : args.xts_split,
    ohosRef: args.ohos_ref ?? DEFAULT_OHOS_REF,
    json: true,
    psExe: ps.exe,
  });

  if (result.code !== 0) {
    const errs = extractErrorsFromTail(result.tail);
    if (errs.length === 0) errs.push(`转换失败（powershell 退出码 ${result.code}），详见日志：${result.logFile}`);
    return formatErrorOutput(
      'oh_keil 转换失败',
      errs.map((m) => ({ code: 'convert_failed', message: m })),
      { workdir, log: result.logFile },
    );
  }

  const products = collectProducts(workdir);
  const guidePath = path.join(reportsDir(workdir), ADAPT_GUIDE_REPORT);
  const summaryLines = [
    ...logs,
    '',
    `✓ Keil 工程转换完成：${pf.resolved.projName ?? name}`,
    `- 工作副本: ${workdir}`,
    `- 融合工程 (.uvprojx): ${products.uvprojx.join(', ') || '（未发现）'}`,
    `- 链接脚本 (.sct): ${products.sct.join(', ') || '（未发现）'}`,
    `- 适配报告: ${products.reports.join(', ') || guidePath}`,
    `- 转换日志: ${result.logFile}`,
  ];
  return {
    title: `oh_keil convert 成功 (${pf.resolved.projName ?? name})`,
    output: summaryLines.join('\n'),
    metadata: {
      ok: true,
      success: true,
      proj_name: pf.resolved.projName ?? name,
      workdir,
      products,
      log: result.logFile,
      staged,
      warnings: [...pf.warnings, ...pkgWarnings],
    },
  };
}

function runOpenAction(project: string | undefined) {
  if (!project?.trim()) {
    return formatErrorOutput('oh_keil open 参数缺失', [{ code: 'project_required', field: 'project', message: 'action="open" 必须提供 project（融合后 .uvprojx 文件路径）' }]);
  }
  const env = hostEnv();
  if (env === 'linux' || env === 'other') {
    return formatErrorOutput('oh_keil open 不支持当前平台', [{
      code: 'uvision_unavailable',
      message: `当前环境（${envLabel(env)}）无 Keil µVision（UV4.exe），请在 Windows 或 WSL 下打开。`,
    }]);
  }
  const uv4 = findUv4();
  if (!uv4) {
    return formatErrorOutput('未找到 Keil µVision', [{
      code: 'uv4_not_found',
      message: '未找到 UV4.exe（可通过环境变量 DEVECO_UV4_PATH 指定绝对路径）。',
    }]);
  }
  const projAbs = path.resolve(stripTilde(project));
  if (!fs.existsSync(projAbs) || !fs.statSync(projAbs).isFile() || !projAbs.toLowerCase().endsWith('.uvprojx')) {
    return formatErrorOutput('oh_keil 工程路径无效', [{
      code: 'project_invalid',
      field: 'project',
      message: `工程文件不存在或不是 .uvprojx：${projAbs}`,
    }]);
  }
  if (env === 'windows' && /^[\\/][\\/]/.test(projAbs)) {
    return formatErrorOutput('oh_keil 路径不受支持', [{ code: 'bad_project_path', message: `µVision 不支持 UNC 路径：${projAbs}` }]);
  }
  if (env === 'wsl' && !/^\/mnt\/[a-zA-Z](\/|$)/.test(projAbs)) {
    return formatErrorOutput('oh_keil 路径不受支持', [{ code: 'bad_project_path', message: `WSL 下工程须位于 /mnt/<盘>/...：${projAbs}` }]);
  }

  openInKeil(toWinPath(uv4), toWinPath(projAbs));
  const parent = path.dirname(projAbs);
  const workdir = path.basename(parent).toLowerCase() === KEIL_PROJECT_DIR ? path.dirname(parent) : parent;
  const guide = path.join(reportsDir(workdir), ADAPT_GUIDE_REPORT);
  return {
    title: `已在 Keil µVision 打开工程`,
    output: `已调用 µVision 打开工程：\n- 工程: ${projAbs}\n- UV4: ${uv4}${fs.existsSync(guide) ? `\n- 适配指导: ${guide}` : ''}`,
    metadata: { ok: true, success: true, project: projAbs, uv4, opened: true },
  };
}

function stageOne(src: string, dst: string, label: string, note: (s: string) => void): string {
  note(`▶ 暂存 ${label}：${src}`);
  const r = syncDirInto(src, dst);
  note(`  ✓ ${r.method} → ${dst}`);
  return dst;
}

function derivePkgLayers(pkgRoot: string | undefined, workdir: string, note: (s: string) => void) {
  const layers: Partial<Record<'board' | 'soc' | 'vendor', string>> = {};
  const errors: ErrorItem[] = [];
  const warnings: string[] = [];

  if (!pkgRoot) {
    if (pkgAnyLayerHasContent(workdir)) {
      note(`▸ 复用工作副本已暂存的 pkg：${path.join(workdir, 'pkg')}`);
    }
    return { layers, errors, warnings };
  }
  const root = path.resolve(stripTrailingSep(stripTilde(pkgRoot)));
  if (!fs.existsSync(root)) {
    errors.push({ code: 'pkg_root_missing', field: 'pkg', message: `pkg 目录不存在：${root}` });
    return { layers, errors, warnings };
  }
  const outId = readOutIdentity(path.join(workdir, 'out'));
  const company = outId.company;
  if (!company) {
    errors.push({
      code: 'pkg_out_identity_missing',
      field: 'pkg',
      message: `无法从 out/args.gn 确定厂商身份（device_company/device_path），请先提供完整编译产物 out 目录。`,
    });
    return { layers, errors, warnings };
  }
  const layerBase = (layer: 'board' | 'soc' | 'vendor'): string | null => {
    const dir = path.join(root, 'device', layer);
    const alt = path.join(root, layer);
    return fs.existsSync(dir) ? dir : fs.existsSync(alt) ? alt : null;
  };
  for (const layer of ['board', 'soc', 'vendor'] as const) {
    const base = layerBase(layer);
    if (!base) continue;
    const companyDir = path.join(base, company);
    if (!fs.existsSync(companyDir)) {
      errors.push({
        code: 'pkg_company_missing',
        field: 'pkg',
        message: `未找到 ${layer} 层厂商目录：${companyDir}`,
      });
      return { layers, errors, warnings };
    }
    layers[layer] = companyDir;
    note(`  ✓ ${layer} 层 ← ${companyDir}`);
  }
  return { layers, errors, warnings };
}

interface ConvertStamp {
  sdk: string | null;
  out: string | null;
  company: string | null;
}

function readStamp(p: string): ConvertStamp | null {
  try {
    const v = JSON.parse(fs.readFileSync(p, 'utf8')) as Record<string, unknown>;
    const s = (k: string): string | null => (typeof v[k] === 'string' ? (v[k] as string) : null);
    return { sdk: s('sdk'), out: s('out'), company: s('company') };
  } catch {
    return null;
  }
}

function writeStamp(p: string, s: ConvertStamp): void {
  try {
    fs.writeFileSync(p, JSON.stringify(s, null, 2) + '\n');
  } catch { /* ignore */ }
}

function dirHasContent(dir: string): boolean {
  try {
    return fs.readdirSync(dir).some((n) => n !== 'README.md');
  } catch {
    return false;
  }
}

function pkgAnyLayerHasContent(workdir: string): boolean {
  return (['board', 'soc', 'vendor'] as const).some((l) => dirHasContent(path.join(workdir, 'pkg', l)));
}

function collectProducts(workdir: string) {
  const listDir = (dir: string, filter: (n: string) => boolean): string[] => {
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir).filter(filter).sort().map((n) => path.join(dir, n));
  };
  return {
    uvprojx: listDir(path.join(workdir, KEIL_PROJECT_DIR), (n) => n.endsWith('.uvprojx')),
    sct: listDir(path.join(workdir, 'sct'), (n) => /^scatter_.*\.sct$/i.test(n)),
    reports: listDir(reportsDir(workdir), (n) => n.endsWith('.md') && n !== 'README.md'),
  };
}

function stripTrailingSep(p: string): string {
  return p.length > 1 && (p.endsWith('/') || p.endsWith('\\')) ? p.slice(0, -1) : p;
}

function stripTilde(p: string): string {
  const home = os.homedir();
  if (p === '~') return home;
  if (p.startsWith('~/') || p.startsWith('~\\')) return home + p.slice(1);
  return p;
}
