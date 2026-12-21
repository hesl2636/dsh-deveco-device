import { resolveWorktree } from '../conductor/core/paths';
import { toContent, type V2ToolContext } from './shared/result';
import path from 'path';
import fs from 'fs';
import { shell, errMsg, type SpawnResult } from './shared/proc';
import { summarizeCompileErrors } from './shared/log_clean';

type CompileToolResult = { title: string; output: string; metadata: Record<string, unknown> };

interface OhCompileArgs {
  target?: string;
  mode?: 'check' | 'full';
  product?: string;
  gnArgs?: string[];
  clean?: boolean;
}

export function createTool(location: string) {
  return {
    name: 'oh_compile',
    description: `OpenHarmony 芯片适配工程统一编译入口，通过 mode 参数区分两种编译模式：
- check: 增量编译改动模块及其依赖（不带 -f，ninja 天然增量），用于 L1 轻量编译验证。若未提供 target，自动通过 git diff 检测改动文件并映射到 BUILD.gn target。
- full: 完整构建（hb build -f），用于生成镜像。可通过 product 指定产品（如 nrf52832），默认自动检测。
失败时返回结构化错误，可配合 log_parser 工具解析编译日志。`,
    input: {
      type: 'object' as const,
      properties: {
        target: { type: 'string', description: '编译目标，如 //vendor/foo:bar。mode=check 时可选（未提供则自动检测 git diff 改动）；mode=full 时可选（不传则全量编译）' },
        mode: { type: 'string', enum: ['check', 'full'], description: '编译模式: check=增量编译改动模块及依赖（L1 验证用），full=完整构建出镜像，默认 check' },
        product: { type: 'string', description: '产品名称，如 nrf52832。仅在 mode=full 时有效，不传则自动从 out/ 或 vendor/ 检测；若均未检测到则需要用户指定' },
        gnArgs: { type: 'array', items: { type: 'string' }, description: "附加 hb build 参数数组，如 ['--gn-args', 'is_debug=true']" },
        clean: { type: 'boolean', description: '是否先彻底清理再编译，默认 false（仅 full 模式有效）：ccache -C + rm -rf out/<product> + hb clean。改 .ld 后须用' },
      },
      required: [],
      additionalProperties: false,
    },
    async execute(args: OhCompileArgs, context: V2ToolContext) {
      const mode = args.mode ?? 'check';
      const start = Date.now();
      const worktree = resolveWorktree({ directory: location });
      context.progress?.({ status: `编译 [${mode}] 进行中...` });

      const logPath = path.join(worktree, 'out', 'oh_compile.log');
      const dirError = ensureLogDir(logPath, worktree, mode, args.target, start);
      if (dirError) {
        return toContent(dirError);
      }

      const chunks: string[] = [];
      const targetState = await resolveCompileTarget(args, mode, worktree, chunks, start);
      if (targetState.error) {
        return toContent(targetState.error as CompileToolResult);
      }
      const target = targetState.target;

      // --- full 模式：彻底清理（可选）---
      // hb clean 不清 ccache/GN 缓存，clean=true 补 ccache -C + rm -rf out/<product>。
      if (mode === 'full' && args.clean) {
        const ccacheResult = await shell.cwd(worktree)`ccache -C`;
        chunks.push(`[ccache -C] exit=${ccacheResult.exitCode}`);
        const cleanProduct = detectProduct(worktree);
        if (cleanProduct !== 'unknown') {
          // 白名单防路径穿越：cleanProduct 来自 ohos_config.json/目录探测，含 ../ 时
          // rmSync(recursive) 会把删除目标解析到 worktree 之外
          if (!/^[A-Za-z0-9._-]+$/.test(cleanProduct)) {
            chunks.push(`[rm -rf out/${cleanProduct}] 跳过：product 名含非法字符，疑似配置异常，请手工核查 out/`);
          } else {
            const outProd = path.join(worktree, 'out', cleanProduct);
            if (fs.existsSync(outProd)) {
              fs.rmSync(outProd, { recursive: true, force: true });
              chunks.push(`[rm -rf out/${cleanProduct}] done`);
            }
          }
        } else {
          // 显式告警，避免用户误判 out/ 已彻底清理
          chunks.push('[clean] 未识别 product（out/ohos_config.json 缺失或无产品目录），已跳过 out/<product> 目录清理');
        }
        const cleanResult = await shell.cwd(worktree)`hb clean`;
        chunks.push(`[hb clean] exit=${cleanResult.exitCode}`);
      }

      // --- check 模式：缓存风险检测 ---
      // .gn/.gni 不触发重 gn gen；.h 落 depfile 盲区。非 git 仓库跳过。
      if (mode === 'check' && (fs.existsSync(path.join(worktree, '.git')) || fs.existsSync(path.join(worktree, '.repo')))) {
        try {
          const diffResult = await shell.cwd(worktree)`git diff --name-only HEAD`;
          const changed = diffResult.stdout.toString().trim().split('\n').filter(Boolean);
          if (changed.some((f) => /\.(gn|gni)$/.test(f))) {
            chunks.push('⚠️ BUILD.gn 变更：增量编译可能用缓存产物，sources/deps 改动未生效请用 mode=full。');
          }
          if (changed.some((f) => /\.h$/i.test(f))) {
            chunks.push('🚨 头文件变更：可能落 depfile 盲区致新旧 .o 混链，涉及结构体布局须 mode=full + clean=true。');
          }
        } catch { /* git diff 失败不阻塞编译 */ }
      }

      // --- 执行编译 ---
      const extra = args.gnArgs ?? [];
      const productState = resolveProductForFullMode(mode, args, target, worktree, chunks, start);
      if (productState.error) {
        return toContent(productState.error);
      }

      const result = await runHbBuild(mode, target, extra, worktree);
      return toContent(buildCompileResult(result, mode, target, logPath, chunks, start));
    },
  };
}

/** 确保日志目录存在，失败时返回错误结果。 */
function ensureLogDir(
  logPath: string,
  worktree: string,
  mode: string,
  target: string | undefined,
  start: number,
) {
  try {
    fs.mkdirSync(path.dirname(logPath), { recursive: true });
    return null;
  } catch (e: unknown) {
    return {
      title: `编译日志目录创建失败`,
      output: `无法创建日志目录: ${path.dirname(logPath)}\nworktree=${worktree}\n错误: ${errMsg(e)}`,
      metadata: {
        exitCode: -1,
        duration: Date.now() - start,
        mode,
        target,
        success: false,
        error: 'mkdir_failed',
      },
    };
  }
}

/** 确定编译目标（check 模式自动检测或使用指定值）。 */
async function resolveCompileTarget(
  args: { target?: string; mode?: string },
  mode: string,
  worktree: string,
  chunks: string[],
  start: number,
): Promise<{ target: string | undefined; error: null } | { target: undefined; error: CompileToolResult }> {
  let target = args.target;
  if (mode === 'check' && !target) {
    // check 模式：自动检测 git diff 改动文件，映射到 BUILD.gn target
    try {
      target = await detectChangedTarget(worktree);
      chunks.push(`[auto-detect] git diff 改动映射到 target: ${target}`);
    } catch (e: unknown) {
      return {
        target: undefined,
        error: {
          title: `增量编译需要指定目标`,
          output: `check 模式未提供 target 且 git diff 未检测到代码改动文件。
请在调用时指定 target，例如: //vendor/nordic/nrf52832:my_target

错误: ${errMsg(e)}`,
          metadata: {
            exitCode: -1,
            duration: Date.now() - start,
            mode,
            success: false,
            error: 'target_required',
          },
        },
      };
    }
  } else if (target) {
    chunks.push(`[info] 指定编译目标: ${target}`);
  }
  return { target, error: null };
}

/** full 模式解析产品，未检测到时返回错误让用户选择。 */
function resolveProductForFullMode(
  mode: string,
  args: { product?: string },
  target: string | undefined,
  worktree: string,
  chunks: string[],
  start: number,
): { error: null } | { error: CompileToolResult } {
  if (mode !== 'full') {
    return { error: null };
  }
  const product = args.product || detectProduct(worktree);
  if (product !== 'unknown' || target) {
    chunks.push(`[info] 即将编译产品: ${product}`);
    chunks.push(`[info] 完整编译中，请等待...`);
    return { error: null };
  }
  // 未检测到产品且未指定 target，返回可用产品列表让用户选择
  const available = listAvailableProducts(worktree);
  return {
    error: {
      title: `请指定编译目标`,
      output: `未检测到已有编译产物，请在调用时指定产品或目标：
  product='${available[0] || '<产品名>'}'  # 指定产品
  target="//path/to:target"              # 指定编译目标

可检测到的产品：${available.length > 0 ? available.join(', ') : '（无）'}`,
      metadata: {
        exitCode: -1,
        duration: Date.now() - start,
        mode,
        success: false,
        error: 'product_required',
        availableProducts: available,
      },
    },
  };
}

/** 执行 hb build 命令（check 模式增量，full 模式完整构建）。 */
async function runHbBuild(
  mode: string,
  target: string | undefined,
  extra: string[],
  worktree: string,
): Promise<SpawnResult> {
  if (mode === 'check') {
    // 直接执行 hb build，自行处理日志与过滤（避免 grep 管道掩盖真实退出码）
    return await shell.cwd(worktree)`hb build ${extra} -T ${target}`;
  }
  // full 模式
  // 修复：target 为数组形式，避免字符串拼接被当作单参数
  const targetPart = target ? ['-T', target] : [];
  return await shell.cwd(worktree)`hb build -f ${extra} ${targetPart}`;
}

/** 将完整输出写入日志文件（替代原 tee 行为）。 */
function writeLogFile(logPath: string, stdout: string, stderr: string): void {
  try {
    fs.writeFileSync(logPath, stdout + (stderr ? `\n${stderr}` : ''));
  } catch { /* 日志写入失败不阻塞结果返回 */ }
}

/** 自行过滤关键行用于展示（替代原 grep 管道）。 */
function buildFilteredDisplay(chunks: string[], stdout: string, stderr: string): string[] {
  const filterRe = /OHOS ERROR|OHOS WARNING|build success|build failed|FAILED|NINJA.*error|ninja:.*error|Traceback/;
  const filtered = stdout.split('\n').filter((l) => filterRe.test(l));
  const display = [...chunks, ...filtered];
  const stderrTrim = stderr.trim();
  if (stderrTrim) {
    display.push(`[stderr] ${stderrTrim}`);
  }
  return display;
}

/** 构建编译结果（成功或失败）。 */
function buildCompileResult(
  result: SpawnResult,
  mode: string,
  target: string | undefined,
  logPath: string,
  chunks: string[],
  start: number,
) {
  const duration = Date.now() - start;
  const stdout = result.stdout.toString();
  const stderr = result.stderr.toString();

  writeLogFile(logPath, stdout, stderr);
  const display = buildFilteredDisplay(chunks, stdout, stderr);
  const summary = `编译耗时: ${formatDuration(duration)}\n` +
    display.join('\n') +
    `\n\n完整日志: ${logPath}`;

  const realExitCode = result.exitCode;
  if (realExitCode !== 0) {
    return buildFailureResult(realExitCode, mode, target, logPath, duration, summary, stdout, stderr);
  }
  return buildSuccessResult(realExitCode, mode, target, logPath, duration, summary);
}

/** 构建编译失败结果（含错误明细）。 */
function buildFailureResult(
  exitCode: number,
  mode: string,
  target: string | undefined,
  logPath: string,
  duration: number,
  summary: string,
  stdout: string,
  stderr: string,
) {
  const logContent = stdout + (stderr ? '\n' + stderr : '');
  const { failedTargets, errors } = summarizeCompileErrors(logContent);
  const failedBlock = failedTargets.length > 0
    ? `\nFAILED targets (${failedTargets.length}):\n  ` + failedTargets.join('\n  ')
    : '';
  const keyBlock = errors.length > 0
    ? `\nKey errors (deduplicated, first ${errors.length}):\n` +
      errors.map((e) => `  error: ${e.message} (in ${e.count} files: ${e.files.join(', ')})`).join('\n')
    : '';
  const enrichedSummary = summary + failedBlock + keyBlock;
  return {
    title: `编译失败 [${mode}] (${formatDuration(duration)})`,
    output: enrichedSummary,
    metadata: {
      exitCode,
      duration,
      mode,
      target: target || '(全量)',
      logPath,
      success: false,
      errors,
      failedTargets,
    },
  };
}

/** 构建编译成功结果。 */
function buildSuccessResult(
  exitCode: number,
  mode: string,
  target: string | undefined,
  logPath: string,
  duration: number,
  summary: string,
) {
  return {
    title: `编译成功 [${mode}] (${formatDuration(duration)})`,
    output: summary,
    metadata: {
      exitCode,
      duration,
      mode,
      target: target || '(全量)',
      logPath,
      success: true,
    },
  };
}

/**
 * 通过 git diff 检测本会话改动文件，映射到最近的 BUILD.gn target。
 * 策略：找到改动文件所在目录（或上级目录）中的 BUILD.gn，提取第一个 target 名。
 */
async function detectChangedTarget(worktree: string): Promise<string> {
  // 获取改动的文件列表（含暂存和未暂存）
  const diffResult = await shell.cwd(worktree)`git diff --name-only HEAD`;
  const changedFiles = diffResult.stdout
    .toString()
    .trim()
    .split('\n')
    .filter((f) => f && /\.(c|cc|cpp|h|hpp|py|gn|gni|hcs|dts|dtsi)$/.test(f));

  if (changedFiles.length === 0) {
    throw new Error('check 模式未提供 target 且 git diff 未检测到代码改动文件');
  }

  // 从改动文件向上查找 BUILD.gn，提取 target
  for (const file of changedFiles) {
    const target = await findTargetFromBuildGn(file, worktree);
    if (target) {
      return target;
    }
  }

  // 未找到 BUILD.gn，返回第一个改动文件的目录作为 target
  return `//${path.dirname(changedFiles[0])}`;
}

/** 从文件路径向上查找 BUILD.gn，解析其中的第一个 target 名。 */
async function findTargetFromBuildGn(filePath: string, worktree: string): Promise<string | null> {
  let dir = path.dirname(filePath);
  const root = path.resolve(worktree);

  for (let i = 0; i < 10; i++) {
    const buildGnPath = path.join(worktree, dir, 'BUILD.gn');
    if (fs.existsSync(buildGnPath)) {
      const content = fs.readFileSync(buildGnPath, 'utf-8');
      // 匹配 target 类型声明: executable("name") / shared_library("name") / ohos_shared_library("name") 等
      const targetTypes = [
        'executable', 'shared_library', 'static_library',
        'ohos_shared_library', 'ohos_static_library', 'ohos_executable',
        'ohos_kernel_module', 'ohos_prebuilt_etc', 'action', 'group',
      ];
      const match = content.match(new RegExp(`\\b(?:${targetTypes.join('|')})\\s*\\(\\s*["']([^"']+)["']`));
      if (match) {
        return `//${dir}:${match[1]}`;
      }
    }
    const parent = path.dirname(dir);
    if (parent === dir || path.resolve(worktree, parent) === root) {
      break;
    }
    dir = parent;
  }
  return null;
}

/**
 * 自动检测 OpenHarmony 产品名称。
 * 从 out/ 目录下的产品输出目录或 vendor/ 目录中检测。
 */
function formatDuration(ms: number): string {
  const s = Math.floor(ms / 1000);
  const m = Math.floor(s / 60);
  const h = Math.floor(m / 60);
  if (h > 0) {
    return `${h}h ${m % 60}m ${s % 60}s`;
  }
  if (m > 0) {
    return `${m}m ${s % 60}s`;
  }
  return `${s}s`;
}

function listAvailableProducts(worktree: string): string[] {
  const vendorDir = path.join(worktree, 'vendor');
  if (!fs.existsSync(vendorDir)) {
    return [];
  }
  return readVendorProducts(vendorDir);
}

function readVendorProducts(vendorDir: string): string[] {
  try {
    const vendors = fs.readdirSync(vendorDir, { withFileTypes: true })
      .filter((e) => e.isDirectory());
    return collectAllProducts(vendorDir, vendors);
  } catch { /* skip */ }
  return [];
}

function collectAllProducts(vendorDir: string, vendors: fs.Dirent[]): string[] {
  const products: string[] = [];
  for (const vendor of vendors) {
    products.push(...readProductsInVendor(vendorDir, vendor.name));
  }
  return products;
}

function readProductsInVendor(vendorDir: string, vendorName: string): string[] {
  const vendorPath = path.join(vendorDir, vendorName);
  try {
    return fs.readdirSync(vendorPath, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .filter((e) => fs.existsSync(path.join(vendorPath, e.name, 'config.json')))
      .map((e) => e.name);
  } catch { /* skip */ }
  return [];
}

function detectProduct(worktree: string): string {
  return detectProductFromConfig(worktree) ||
    detectProductFromOut(worktree) ||
    detectProductFromVendor(worktree) ||
    'unknown';
}

/** 1. 优先读取 out/ohos_config.json（ohos 工具或 hb set 持久化的产品配置，最可靠）。 */
function detectProductFromConfig(worktree: string): string | undefined {
  const configPath = path.join(worktree, 'out', 'ohos_config.json');
  if (!fs.existsSync(configPath)) {
    return undefined;
  }
  try {
    const cfg = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
    if (cfg && typeof cfg.product === 'string' && cfg.product) {
      return cfg.product;
    }
  } catch { /* 解析失败回退到目录探测 */ }
  return undefined;
}

/** 2. 从 out/ 目录检测已有构建产物（兼容未 hb set 但已编译过的工程）。 */
function detectProductFromOut(worktree: string): string | undefined {
  const outDir = path.join(worktree, 'out');
  if (!fs.existsSync(outDir)) {
    return undefined;
  }
  return scanOutDirForProduct(outDir);
}

function scanOutDirForProduct(outDir: string): string | undefined {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(outDir, { withFileTypes: true });
  } catch {
    return undefined;
  }
  return scanOutDirEntries(outDir, entries);
}

function scanOutDirEntries(outDir: string, entries: fs.Dirent[]): string | undefined {
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name === 'preloader' || entry.name === 'hb_args') {
      continue;
    }
    if (hasProductImage(path.join(outDir, entry.name))) {
      return entry.name;
    }
  }
  return undefined;
}

/** 检查是否有产品输出（如 OHOS_Image）。 */
function hasProductImage(prodDir: string): boolean {
  if (fs.existsSync(path.join(prodDir, 'OHOS_Image'))) {
    return true;
  }
  return hasSubdirWithImage(prodDir);
}

function hasSubdirWithImage(prodDir: string): boolean {
  let subDirs: fs.Dirent[];
  try {
    subDirs = fs.readdirSync(prodDir, { withFileTypes: true });
  } catch {
    return false;
  }
  return checkSubdirsForImage(prodDir, subDirs);
}

function checkSubdirsForImage(prodDir: string, subDirs: fs.Dirent[]): boolean {
  for (const sub of subDirs) {
    if (sub.isDirectory() && fs.existsSync(path.join(prodDir, sub.name, 'OHOS_Image'))) {
      return true;
    }
  }
  return false;
}

/** 3. 从 vendor/ 目录检测产品配置（最后回退）。 */
function detectProductFromVendor(worktree: string): string | undefined {
  const vendorDir = path.join(worktree, 'vendor');
  if (!fs.existsSync(vendorDir)) {
    return undefined;
  }
  return scanVendorDirForProduct(vendorDir);
}

function scanVendorDirForProduct(vendorDir: string): string | undefined {
  let vendors: fs.Dirent[];
  try {
    vendors = fs.readdirSync(vendorDir, { withFileTypes: true });
  } catch {
    return undefined;
  }
  return scanVendorEntries(vendorDir, vendors);
}

function scanVendorEntries(vendorDir: string, vendors: fs.Dirent[]): string | undefined {
  for (const vendor of vendors) {
    if (!vendor.isDirectory()) {
      continue;
    }
    const found = findProductInVendor(vendorDir, vendor.name);
    if (found) {
      return found;
    }
  }
  return undefined;
}

function findProductInVendor(vendorDir: string, vendorName: string): string | undefined {
  const vendorPath = path.join(vendorDir, vendorName);
  let prods: fs.Dirent[];
  try {
    prods = fs.readdirSync(vendorPath, { withFileTypes: true });
  } catch {
    return undefined;
  }
  return findProductInProds(vendorPath, prods);
}

function findProductInProds(vendorPath: string, prods: fs.Dirent[]): string | undefined {
  for (const prod of prods) {
    if (prod.isDirectory() && fs.existsSync(path.join(vendorPath, prod.name, 'config.json'))) {
      return prod.name;
    }
  }
  return undefined;
}
