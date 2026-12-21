import { resolveWorktree } from '../conductor/core/paths';
import { toContent, type V2ToolContext } from './shared/result';
import path from 'path';
import fs from 'fs';
import { spawn, shell, streamToText, errMsg, isAbortError, errCode } from './shared/proc';

type ToolContext = { worktree?: string; directory?: string; metadata: (opts: { title: string }) => void; signal?: AbortSignal };
type ToolResult = { title: string; output: string; metadata?: Record<string, unknown> };

type ProductInfo = {
  name: string
  company: string
  configPath: string
  board?: string
  kernel?: string
  osLevel?: string
  socVendor?: string
};

type OhosConfig = {
  root_path?: string
  board?: string
  kernel?: string
  product?: string
  product_path?: string
  device_path?: string
  device_company?: string
  os_level?: string
  version?: string
  product_json?: string
  out_path?: string
  target_cpu?: string | null
  target_os?: string | null
  log_mode?: string
};

type SetArgs = {
  op: string;
  product?: string;
  company?: string;
  os_level?: string;
};

type ExecResult = {
  stdout: string;
  stderr: string;
  exitCode: number;
  timedOut: boolean;
  execError: string;
};

export function createTool(location: string) {
  return {
    name: 'oh_set',
    description: `OpenHarmony 构建目标（产品）配置入口，对应 hb set / hb env 命令。
- list: 扫描 vendor/ 目录列出所有可用产品及其 board/kernel/os_level，可按 os_level 过滤
- set: 执行 hb set -p <product>@<company>，持久化产品配置到 out/ohos_config.json（os_level 自动从 config.json 的 type 字段读取）；可选传入 os_level 做设置后校验
- env: 读取 out/ohos_config.json 返回当前已配置的产品信息（不依赖 hb env 子进程）

注意：hb set 交互式模式需要 tty，在子进程中无法工作（prompt_toolkit 要求 stdout.isatty），故用 hb set -p 非交互式调用。os_level 由 config.json 的 type 字段决定，无需交互选择。

OH 主线工作流: oh_set(op=set) → oh_compile → oh_verify。新工程、hb clean 后、多产品切换场景必须先调用本工具。
oh_compile 的产品自动检测会读取本工具持久化的 ohos_config.json。`,
    input: {
      type: 'object' as const,
      properties: {
        op: { type: 'string', enum: ['list', 'set', 'env'], description: '操作: list=列出可用产品, set=设置当前产品（持久化）, env=查询当前配置' },
        product: { type: 'string', description: 'op=set 时必填，产品名。可带 @company 后缀消歧，如 nrf52832 或 nrf52832@nordic' },
        company: { type: 'string', description: 'op=set 时可选，公司名。当多个厂商有同名产品时用于消歧，如 nordic' },
        os_level: { type: 'string', description: 'op=set 时可选，用于设置后校验（mini|standard|full）；op=list 时可选，按 os_level 过滤产品列表' },
      },
      required: ['op'],
      additionalProperties: false,
    },
    async execute(args: SetArgs, context: V2ToolContext) {
      const start = Date.now();
      const worktree = resolveWorktree({ directory: location });
      const ctx: ToolContext = { worktree: location, directory: location, metadata: ({title}: {title: string}): void => { context.progress?.({status: title}); } };

      if (args.op === 'list') {
        return toContent(listProducts(worktree, start, args.os_level));
      }

      if (args.op === 'env') {
        return toContent(queryEnv(worktree, start));
      }

      // op === "set"
      return toContent(await executeSet(args, worktree, start, ctx));
    },
  };
}

async function executeSet(args: SetArgs, worktree: string, start: number, context: ToolContext): Promise<ToolResult> {
  if (!args.product) {
    throw new Error('op=set 时必须提供 product 参数');
  }

  context.metadata({ title: `设置构建产品: ${args.product}...` });

  // 检查 hb 是否可用
  const hbCheck = await checkHbAvailable(worktree);
  if (!hbCheck.available) {
    return hbNotAvailableResult(args.product, worktree, start);
  }

  // 校验产品是否存在（避免 hb set 报错后才发现）
  const productName = args.product.includes('@') ? args.product.split('@')[0] : args.product;
  const companyHint = args.company || (args.product.includes('@') ? args.product.split('@')[1] : undefined);
  const available = scanProducts(worktree);
  const matched = available.filter((p) => p.name === productName && (!companyHint || p.company === companyHint));

  const notFound = checkProductNotFound(matched, args.product, available, start);
  if (notFound) {
    return notFound;
  }

  const ambiguous = checkProductAmbiguous(matched, args.product, productName, start);
  if (ambiguous) {
    return ambiguous;
  }

  const target = matched[0];
  const productArg = `${target.name}@${target.company}`;

  // 执行 hb set -p <product>@<company>
  // 使用 spawn 配合 AbortSignal 实现超时控制
  const execResult = await runHbSet(worktree, productArg);
  const duration = Date.now() - start;

  const failResult = checkHbSetFailure(execResult, args, productArg, duration);
  if (failResult) {
    return failResult;
  }

  // hb set 成功后读取 ohos_config.json 验证
  const config = readOhosConfig(worktree);
  const configResult = validateConfigResult(config, args, target, productArg, duration, execResult.stdout);
  if (configResult) {
    return configResult;
  }

  return buildSetSuccessResult(config!, args, productArg, duration, worktree);
}

function hbNotAvailableResult(product: string, worktree: string, start: number): ToolResult {
  return {
    title: `hb 不可用`,
    output: `hb 命令未找到，请确认 OpenHarmony 构建环境已配置\nworktree=${worktree}`,
    metadata: {
      exitCode: -1,
      duration: Date.now() - start,
      op: 'set',
      product,
      success: false,
      error: 'hb_not_found',
    },
  };
}

function checkProductNotFound(
  matched: ProductInfo[],
  product: string,
  available: ProductInfo[],
  start: number,
): ToolResult | null {
  if (matched.length === 0) {
    return {
      title: `产品未找到: ${product}`,
      output: `未在 vendor/ 目录中找到产品 "${product}"。
可用产品: ${available.length > 0 ? available.map((p) => `${p.name}@${p.company}`).join(', ') : '（无）'}`,
      metadata: {
        exitCode: -1,
        duration: Date.now() - start,
        op: 'set',
        product,
        success: false,
        error: 'product_not_found',
        availableProducts: available.map((p) => ({ name: p.name, company: p.company })),
      },
    };
  }
  return null;
}

function checkProductAmbiguous(
  matched: ProductInfo[],
  product: string,
  productName: string,
  start: number,
): ToolResult | null {
  if (matched.length > 1) {
    return {
      title: `产品名冲突: ${product}`,
      output: `多个厂商存在同名产品 "${productName}"，请通过 product 参数带 @company 后缀或单独指定 company 参数：
${matched.map((p) => `  - product='${p.name}@${p.company}'`).join('\n')}`,
      metadata: {
        exitCode: -1,
        duration: Date.now() - start,
        op: 'set',
        product,
        success: false,
        error: 'product_ambiguous',
        candidates: matched.map((p) => ({ name: p.name, company: p.company })),
      },
    };
  }
  return null;
}

async function runHbSet(worktree: string, productArg: string): Promise<ExecResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30000);

  let stdout = '';
  let stderr = '';
  let exitCode = -1;
  let timedOut = false;
  let execError = '';

  try {
    const child = spawn(['hb', 'set', '-p', productArg], {
      cwd: worktree,
      stdout: 'pipe',
      stderr: 'pipe',
      signal: controller.signal,
    });
    // 并发读取 stdout/stderr 避免管道阻塞
    const stdoutP = streamToText(child.stdout);
    const stderrP = streamToText(child.stderr);
    exitCode = await child.exited;
    stdout = await stdoutP;
    stderr = await stderrP;
  } catch (err: unknown) {
    timedOut = isAbortError(err) || controller.signal.aborted;
    if (!timedOut) {
      execError = errMsg(err);
    }
  }
  clearTimeout(timer);

  return { stdout, stderr, exitCode, timedOut, execError };
}

function checkHbSetFailure(
  execResult: ExecResult,
  args: SetArgs,
  productArg: string,
  duration: number,
): ToolResult | null {
  if (execResult.timedOut) {
    return timeoutFailureResult(args, productArg, duration);
  }
  if (execResult.execError) {
    return execErrorFailureResult(execResult.execError, args, productArg, duration);
  }
  if (execResult.exitCode !== 0) {
    return exitCodeFailureResult(execResult, args, productArg, duration);
  }
  return null;
}

function timeoutFailureResult(args: SetArgs, productArg: string, duration: number): ToolResult {
  return {
    title: `hb set 超时`,
    output: `hb set 超过 30s 未完成，已终止。可能原因: 产品配置解析卡住或工程状态异常`,
    metadata: {
      exitCode: -1,
      duration,
      op: args.op,
      product: args.product,
      productArg,
      timedOut: true,
      success: false,
      error: 'timeout',
    },
  };
}

function execErrorFailureResult(execError: string, args: SetArgs, productArg: string, duration: number): ToolResult {
  return {
    title: `hb set 执行异常`,
    output: `hb set 执行异常: ${execError}`,
    metadata: {
      exitCode: -1,
      duration,
      op: args.op,
      product: args.product,
      productArg,
      timedOut: false,
      success: false,
      error: 'exec_failed',
    },
  };
}

function exitCodeFailureResult(
  execResult: ExecResult,
  args: SetArgs,
  productArg: string,
  duration: number,
): ToolResult {
  return {
    title: `hb set 失败 (exit=${execResult.exitCode})`,
    output: `hb set -p ${productArg} 失败\n\nstdout:\n${execResult.stdout}\nstderr:\n${execResult.stderr}`,
    metadata: {
      exitCode: execResult.exitCode,
      duration,
      op: args.op,
      product: args.product,
      productArg,
      success: false,
      error: 'hb_set_failed',
    },
  };
}

function validateConfigResult(
  config: OhosConfig | null,
  args: SetArgs,
  target: ProductInfo,
  productArg: string,
  duration: number,
  stdout: string,
): ToolResult | null {
  if (!config) {
    return {
      title: `hb set 成功但配置读取失败`,
      output: `hb set -p ${productArg} 已执行（exit=0），但 out/ohos_config.json 未生成或无法解析。
stdout:\n${stdout}`,
      metadata: {
        exitCode: 0,
        duration,
        op: args.op,
        product: args.product,
        productArg,
        success: false,
        error: 'config_not_generated',
      },
    };
  }

  // os_level 校验：如果调用方传入 os_level，验证与 ohos_config.json 是否一致
  if (args.os_level && config.os_level && config.os_level !== args.os_level) {
    return {
      title: `os_level 校验失败`,
      output: `hb set -p ${productArg} 成功，但 os_level 不匹配：
  期望: ${args.os_level}
  实际: ${config.os_level}（来自 config.json 的 type 字段）

如需修改 os_level，请修改 vendor/${target.company}/${target.name}/config.json 的 "type" 字段后重新 hb set。`,
      metadata: {
        exitCode: 0,
        duration,
        op: args.op,
        product: args.product,
        productArg,
        success: false,
        error: 'os_level_mismatch',
        expected_os_level: args.os_level,
        actual_os_level: config.os_level,
      },
    };
  }

  return null;
}

function buildSetSuccessResult(
  config: OhosConfig,
  args: SetArgs,
  productArg: string,
  duration: number,
  worktree: string,
): ToolResult {
  return {
    title: `构建产品已设置: ${config.product}@${config.device_company} (os_level=${config.os_level})`,
    output: [
      `hb set -p ${productArg} 成功`,
      ``,
      `产品信息:`,
      `  product:        ${config.product}`,
      `  company:        ${config.device_company}`,
      `  board:          ${config.board}`,
      `  kernel:         ${config.kernel}`,
      `  os_level:       ${config.os_level}${args.os_level ? ' (已校验)' : ''}`,
      `  version:        ${config.version}`,
      `  product_path:   ${config.product_path}`,
      `  device_path:    ${config.device_path}`,
      `  out_path:       ${config.out_path}`,
      ``,
      `后续可执行:`,
      `  - oh_compile(mode=full)  # 完整编译`,
      `  - oh_compile(mode=check) # 增量编译`,
    ].join('\n'),
    metadata: {
      exitCode: 0,
      duration,
      op: args.op,
      product: args.product,
      productArg,
      config: {
        product: config.product,
        company: config.device_company,
        board: config.board,
        kernel: config.kernel,
        os_level: config.os_level,
        version: config.version,
        product_path: config.product_path,
        device_path: config.device_path,
        out_path: config.out_path,
        target_cpu: config.target_cpu,
        target_os: config.target_os,
      },
      configPath: path.join(worktree, 'out', 'ohos_config.json'),
      success: true,
    },
  };
}

// op=list: 扫描 vendor/ 目录列出所有可用产品，可按 os_level 过滤
function listProducts(worktree: string, start: number, osLevelFilter?: string): ToolResult {
  let products = scanProducts(worktree);

  if (osLevelFilter) {
    products = products.filter((p) => p.osLevel === osLevelFilter);
  }

  if (products.length === 0) {
    return {
      title: osLevelFilter ? `无 os_level=${osLevelFilter} 的产品` : `无可用产品`,
      output: `在 ${worktree}/vendor/ 下未找到${osLevelFilter ? ` os_level=${osLevelFilter} 的` : '任何'}产品配置。
请确认 vendor/<company>/<product>/config.json 结构是否就绪，或使用 scaffold 工具生成适配工程。`,
      metadata: {
        exitCode: 0,
        duration: Date.now() - start,
        op: 'list',
        os_level_filter: osLevelFilter ?? null,
        products: [],
        count: 0,
        success: true,
      },
    };
  }

  const lines = products.map((p) => {
    const meta = [
      p.board ? `board=${p.board}` : '',
      p.kernel ? `kernel=${p.kernel}` : '',
      p.osLevel ? `os_level=${p.osLevel}` : '',
      p.socVendor ? `soc_vendor=${p.socVendor}` : '',
    ].filter(Boolean);
    return `  ${p.name}@${p.company}` + (meta.length > 0 ? `  [${meta.join(', ')}]` : '');
  });

  const filterDesc = osLevelFilter ? ` (os_level=${osLevelFilter})` : '';

  return {
    title: `可用产品 (${products.length})${filterDesc}`,
    output: `共发现 ${products.length} 个${filterDesc ? `os_level=${osLevelFilter} 的` : ''}产品:\n${lines.join('\n')}\n\n设置: oh_set(op=set, product='<name>@<company>')`,
    metadata: {
      exitCode: 0,
      duration: Date.now() - start,
      op: 'list',
      os_level_filter: osLevelFilter ?? null,
      products: products.map((p) => ({
        name: p.name,
        company: p.company,
        board: p.board,
        kernel: p.kernel,
        osLevel: p.osLevel,
        socVendor: p.socVendor,
        configPath: p.configPath,
      })),
      count: products.length,
      success: true,
    },
  };
}

// op=env: 读取 out/ohos_config.json 返回当前配置
function queryEnv(worktree: string, start: number): ToolResult {
  const config = readOhosConfig(worktree);

  if (!config) {
    // 同时检查 ohos_config.json 是否存在（区分文件不存在与解析失败）
    return envNotInitializedResult(worktree, start);
  }

  return envConfiguredResult(config, worktree, start);
}

function envNotInitializedResult(worktree: string, start: number): ToolResult {
  const configPath = path.join(worktree, 'out', 'ohos_config.json');
  const exists = fs.existsSync(configPath);
  return {
    title: `构建配置未初始化`,
    output: exists
      ? `out/ohos_config.json 存在但解析失败，请检查文件内容是否为合法 JSON。`
      : `out/ohos_config.json 不存在，工程尚未 hb set。
请先调用: oh_set(op=set, product="<product_name>")`,
    metadata: {
      exitCode: 0,
      duration: Date.now() - start,
      op: 'env',
      initialized: false,
      configPath: path.join(worktree, 'out', 'ohos_config.json'),
      success: true,
    },
  };
}

function envConfiguredResult(config: OhosConfig, worktree: string, start: number): ToolResult {
  return {
    title: `当前构建配置: ${config.product}@${config.device_company}`,
    output: [
      `out/ohos_config.json:`,
      `  root_path:      ${config.root_path}`,
      `  product:        ${config.product}`,
      `  device_company: ${config.device_company}`,
      `  board:          ${config.board}`,
      `  kernel:         ${config.kernel}`,
      `  os_level:       ${config.os_level}`,
      `  version:        ${config.version}`,
      `  product_path:   ${config.product_path}`,
      `  device_path:    ${config.device_path}`,
      `  out_path:       ${config.out_path}`,
      `  target_cpu:     ${config.target_cpu ?? '(默认)'}`,
      `  target_os:      ${config.target_os ?? '(默认)'}`,
      `  log_mode:       ${config.log_mode}`,
    ].join('\n'),
    metadata: {
      exitCode: 0,
      duration: Date.now() - start,
      op: 'env',
      initialized: true,
      configPath: path.join(worktree, 'out', 'ohos_config.json'),
      config: {
        root_path: config.root_path,
        product: config.product,
        device_company: config.device_company,
        board: config.board,
        kernel: config.kernel,
        os_level: config.os_level,
        version: config.version,
        product_path: config.product_path,
        device_path: config.device_path,
        out_path: config.out_path,
        target_cpu: config.target_cpu,
        target_os: config.target_os,
        log_mode: config.log_mode,
      },
      success: true,
    },
  };
}

// 辅助函数

/** 检查 hb 命令是否可用。 */
async function checkHbAvailable(worktree: string): Promise<{ available: boolean; error?: string }> {
  try {
    await shell.cwd(worktree)`hb help`;
    // hb help 即使成功也可能返回非零退出码（取决于版本），主要看是否抛 ENOENT
    return { available: true };
  } catch (e: unknown) {
    if (errCode(e) === 'ENOENT' || /not found|command not found/i.test(errMsg(e))) {
      return { available: false, error: 'hb command not found' };
    }
    // 其他错误（如权限问题）也视为不可用
    return { available: false, error: errMsg(e) };
  }
}

/**
 * 扫描 vendor/<company>/<product>/config.json 列出所有产品。
 * 同时读取 config.json 提取 board/kernel/os_level 元数据。
 */
function scanProducts(worktree: string): ProductInfo[] {
  const products: ProductInfo[] = [];
  const vendorDir = path.join(worktree, 'vendor');
  if (!fs.existsSync(vendorDir)) {
    return products;
  }

  try {
    for (const vendor of fs.readdirSync(vendorDir, { withFileTypes: true })) {
      if (!vendor.isDirectory()) {
        continue;
      }
      const vendorPath = path.join(vendorDir, vendor.name);
      const vendorProducts = scanVendorProducts(vendorPath, vendor.name);
      products.push(...vendorProducts);
    }
  } catch {
    // skip
  }

  return products.sort((a, b) => a.name.localeCompare(b.name) || a.company.localeCompare(b.company));
}

function scanVendorProducts(vendorPath: string, companyName: string): ProductInfo[] {
  const products: ProductInfo[] = [];
  for (const prod of fs.readdirSync(vendorPath, { withFileTypes: true })) {
    if (!prod.isDirectory()) {
      continue;
    }
    const configPath = path.join(vendorPath, prod.name, 'config.json');
    if (!fs.existsSync(configPath)) {
      continue;
    }
    const info = buildProductInfo(prod.name, companyName, configPath);
    products.push(info);
  }
  return products;
}

function buildProductInfo(name: string, company: string, configPath: string): ProductInfo {
  const info: ProductInfo = {
    name,
    company,
    configPath,
  };

  // 尝试读取 config.json 提取 board/kernel/os_level/soc 厂商
  try {
    const raw = fs.readFileSync(configPath, 'utf-8');
    const cfg: unknown = JSON.parse(raw);
    const cfgObj = (cfg && typeof cfg === 'object' ? cfg : {}) as Record<string, unknown>;
    info.board = (cfgObj.board ?? cfgObj.BOOTLOADER ?? undefined) as string | undefined;
    info.kernel = cfgObj.kernel as string | undefined;
    info.osLevel = (cfgObj.os_level ?? cfgObj.type ?? undefined) as string | undefined;
    // SoC 厂商：config.json 任意字段里首个 device/soc/<vendor> 路径引用
    info.socVendor = raw.match(/device\/soc\/([a-zA-Z0-9_-]+)[\/"']/)?.[1];
  } catch {
    // config.json 解析失败不影响产品列表展示
  }

  return info;
}

/** 读取 out/ohos_config.json。 */
function readOhosConfig(worktree: string): OhosConfig | null {
  const configPath = path.join(worktree, 'out', 'ohos_config.json');
  if (!fs.existsSync(configPath)) {
    return null;
  }
  try {
    const content = fs.readFileSync(configPath, 'utf-8');
    return JSON.parse(content) as OhosConfig;
  } catch {
    return null;
  }
}
