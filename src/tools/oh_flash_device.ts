import path from 'path';
import { toContent, type V2ToolContext } from './shared/result';
import fs from 'fs';
import {
  isWSL, resolveWorktree, isWindowsPath, toLinuxPath, toWindowsPath,
  runProcess, vsockFailureHint,
} from './shared/platform';
import { detectSerialPortsInfo, detectWindowsComPorts } from './shared/serial';
import { findJLinkToolset } from './shared/jlink';
import { loadTaskContext, deriveToolchainPrefix } from './shared/task-context';
import { spawnAndWait, sleep, errMsg } from './shared/proc';

/**
 * 查找烧录配置文件 flash_config.json
 */
function findFlashConfig(worktree: string): { path: string; config: FlashConfig } | null {
  const configFile = path.join(worktree, 'flash_config.json');
  if (fs.existsSync(configFile)) {
    try {
      const config = JSON.parse(fs.readFileSync(configFile, "utf-8")) as FlashConfig;
      return { path: configFile, config };
    } catch (e) {
      // 配置损坏不能静默降级为「找不到配置」，否则排障时无法区分两种成因
      console.warn(`[flash] flash_config.json 解析失败，按无配置处理: ${configFile}（${e instanceof Error ? e.message : String(e)}）`);
    }
  }
  return null;
}

interface FlashConfig {
  tool: string                    // 厂家烧录工具 exe 路径（Linux /mnt/..、Windows C:\..、WSL UNC \\wsl.localhost\.. 任一格式，自动归一）
  tool_args: string               // 工具参数模板（{PORT}/{CHIP}/{FW}/{LOG}/{ERASE} 占位符）
  chip: string                    // 芯片型号
  erase?: string                  // 擦除方式（默认 "sector"）
  success_pattern?: string        // 成功标志（默认 "RESULT:1"，字面匹配非正则）
  error_patterns?: string[]       // 失败详情提取正则（整行匹配进报告；默认 ["RESULT:\\d","ERROR_MESSAGE:.+"] 即 BLEFlashCommander 日志格式，换厂商工具时配置自己的）
  retry?: number                  // 重试次数（默认 5）
  retry_interval?: number         // 重试间隔毫秒（默认 3000）
  enter_boot_script?: string      // 进入 boot 模式的 JLink 脚本路径（worktree 相对路径，自动，可选）
  enter_boot_prompt?: string      // 人工进入 boot 模式的操作说明（如"按住 BOOT 键再上电"）
  firmware_format?: string        // 固件格式: "hex" | "bin" | "elf"（默认自动检测）
  log_file?: string               // 烧录日志路径（默认 C:\Temp\flash_result.log；格式同 tool）
  integrity_files?: string[]      // 工具目录完整性校验文件（相对 tool 目录；缺省不校验）
  objcopy?: string                // hex 转换的 objcopy 命令（默认 arm-none-eabi-objcopy；riscv32 芯片配 <prefix>objcopy）
  port?: string                   // 串口设备（如 COM3、/dev/ttyUSB0，缺省自动检测）
  jlink_device?: string           // JLink 目标设备名（flash_method=jlink 时用）
  jlink_path?: string             // JLink.exe 路径（WSL 侧路径，flash_method=jlink 时用）
  ram_base?: string               // RAM 起始地址（RTT dump 用）
  ram_size?: string               // RAM 大小（RTT dump 用）
}

/**
 * 查找默认镜像文件
 */
function findDefaultImage(worktree: string): string | null {
  const ohosConfig = path.join(worktree, 'out', 'ohos_config.json');
  let productName = '';
  if (fs.existsSync(ohosConfig)) {
    try {
      const cfg = JSON.parse(fs.readFileSync(ohosConfig, 'utf-8'));
      productName = cfg.product || cfg.product_name || '';
    } catch { /* ignore */ }
  }

  const candidates: string[] = [];
  if (productName) {
    candidates.push(path.join(worktree, 'out', productName, productName, 'OHOS_Image.hex'));
    candidates.push(path.join(worktree, 'out', productName, productName, 'OHOS_Image.bin'));
    candidates.push(path.join(worktree, 'out', productName, 'OHOS_Image.hex'));
    candidates.push(path.join(worktree, 'out', productName, 'OHOS_Image.bin'));
  }
  candidates.push(path.join(worktree, 'out', 'OHOS_Image.hex'));
  candidates.push(path.join(worktree, 'out', 'OHOS_Image.bin'));

  for (const c of candidates) {
    if (fs.existsSync(c)) {
      return c;
    }
  }
  return null;
}

/**
 * ELF → HEX 转换
 */
async function convertToHex(worktree: string, imagePath: string, objcopy?: string): Promise<string> {
  const ext = path.extname(imagePath).toLowerCase();
  if (ext === '.hex') {
    return imagePath;
  }

  const hexPath = imagePath.replace(/\.(elf|bin)$/i, '.hex');
  const tool = objcopy ?? 'arm-none-eabi-objcopy';
  const args = ext === '.bin'
    ? ['-I', 'binary', '-O', 'ihex', imagePath, hexPath]
    : ['-O', 'ihex', imagePath, hexPath];

  const result = await spawnAndWait([tool, ...args], { cwd: worktree });

  if (!fs.existsSync(hexPath)) {
    throw new Error(`${tool} 转换失败: ${imagePath} → ${hexPath}`);
  }
  return hexPath;
}

/** 读工具文件头判二进制类型: MZ=Windows PE, \x7fELF=Linux ELF */
function detectToolBinary(filePath: string): 'pe' | 'elf' | 'unknown' {
  let fd: number | undefined;
  try {
    fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(4);
    const n = fs.readSync(fd, buf, 0, 4, 0);
    if (n >= 2 && buf[0] === 0x4d && buf[1] === 0x5a) {
      return 'pe';
    }
    if (n >= 4 && buf[0] === 0x7f && buf[1] === 0x45 && buf[2] === 0x4c && buf[3] === 0x46) {
      return 'elf';
    }
    return 'unknown';
  } catch {
    return 'unknown';
  } finally {
    if (fd !== undefined) { try { fs.closeSync(fd) } catch { /* ignore */ } }
  }
}

/**
 * 执行 JLink 脚本（进入 boot 模式等预操作）
 * exe 发现走 findJLinkToolset（USB 透传 → 原生 JLinkExe；否则 Windows JLink.exe interop）
 */
async function runJLinkScript(worktree: string, scriptPath: string, chip: string): Promise<void> {
  const toolset = await findJLinkToolset();
  if (!toolset.jlinkExe) {
    throw new Error(toolset.hint ?? 'JLink 未找到，无法执行 boot 模式脚本');
  }

  const absScript = path.resolve(worktree, scriptPath);
  if (!fs.existsSync(absScript)) {
    throw new Error(`JLink 脚本不存在: ${absScript}`);
  }

  // Windows JLink.exe 无法读 Linux 路径，interop 模式下转 UNC（JLink 兼容 UNC）
  const scriptForTool = toolset.useWslExec ? await toWindowsPath(absScript) : absScript;
  const args = toolset.useWslExec
    ? ['-device', chip, '-if', 'SWD', '-speed', '1000', '-autoconnect', '1', '-CommandFile', scriptForTool, '-NoGUI', '1']
    : ['-CommandFile', absScript];

  const r = await runProcess(toolset.jlinkExe, args, {
    cwd: worktree, timeoutMs: 30000, useInterop: toolset.useWslExec,
  });
  if (r.error) {
    throw new Error(`JLink 脚本执行失败: ${r.error}`);
  }
}

// --- execute() 辅助函数 ---

/**
 * 判断是否需要用户确认 boot 状态：
 * 串口类烧录工具（无 enter_boot_script 自动进 boot）需要 boot 时序配合
 */
function needsBootConfirmation(config: FlashConfig): boolean {
  return !!(config.enter_boot_prompt ||
    (!config.enter_boot_script && config.tool_args.includes('{PORT}')));
}

/**
 * 构建 boot 确认提示结果
 * 宽窗口耐心等待: 单轮工具耗时 ~8s + 间隔，窗口 = retry × (interval + 8s)。
 * 用户确认前后操作设备均可，就绪即被自动接住——不要求掐时间（TUI 不渲染运行中倒计时）
 */
function buildBootConfirmResult(config: FlashConfig, start: number) {
  const retry = config.retry ?? 5;
  const interval = config.retry_interval ?? 3000;
  const windowSec = Math.round((retry * (interval + 8000)) / 1000);
  const action = config.enter_boot_prompt ?? `按住 RESET 键，工具启动后松开（松开触发 boot 握手）`;
  return {
    title: `需要用户确认设备 boot 状态`,
    output: [
      `芯片 ${config.chip} 串口烧录需设备进入烧录模式: ${action}`,
      `工具最多等待约 ${windowSec}s，设备就绪即自动开始、烧录成功即返回——现在或确认后完成操作均可，无需掐时间。`,
      `请用 ask_user_question 工具确认后，传 confirmed=true 再次调用。`,
    ].join('\n'),
    metadata: {
      exitCode: -1,
      duration: Date.now() - start,
      success: false,
      error: 'needs_confirmation',
      enter_boot_prompt: action,
      boot_window_sec: windowSec,
      chip: config.chip,
    },
  };
}

/**
 * 构建固件未找到结果
 */
function buildImageNotFoundResult(imagePath: string | null, start: number, wsl: boolean) {
  return {
    title: `固件文件未找到`,
    output: `固件不存在: ${imagePath || '未指定'}\n请指定 image 参数或确保 out/ 下有编译产物`,
    metadata: { exitCode: -1, duration: Date.now() - start, success: false, error: 'image_not_found', wsl },
  };
}

/**
 * 构建配置未找到结果（结构化提示，让模型生成配置）
 */
function buildConfigNotFoundResult(worktree: string, imagePath: string, wsl: boolean, start: number) {
  return {
    title: `未找到 flash_config.json`,
    output: [
      `worktree: ${worktree}`,
      `固件: ${imagePath}`,
      `WSL: ${wsl}`,
      ``,
      `未找到烧录配置文件 flash_config.json。`,
      `搜索路径: <worktree>/flash_config.json`,
      ``,
      `请在 worktree 根目录创建 flash_config.json，格式:`,
      `{`,
      `  "tool": "烧录工具exe路径（/mnt/c/..、C:\\..、\\\\wsl.localhost\\.. 任一格式，自动归一）",`,
      `  "tool_args": "-port {PORT} -chip {CHIP} -appFile {FW} -logFile {LOG}",`,
      `  "chip": "芯片型号",`,
      `  "success_pattern": "RESULT:1",   // 成功标志（字面匹配）`,
      `  "error_patterns": ["RESULT:\\\\d", "ERROR_MESSAGE:.+"],  // 失败详情提取正则（可选，默认即此）`,
      `  "retry": 5,`,
      `  "retry_interval": 3000,`,
      `  "integrity_files": ["config/chips.json"],  // 工具目录完整性校验（相对 tool 目录，可选）`,
      `  "enter_boot_script": "scripts/enter_boot.jlink",  // 自动进 boot（JLink 脚本，可选）`,
      `  "enter_boot_prompt": "按住 BOOT 键再上电"          // 人工进 boot（提示用户，可选）`,
      `}`,
      ``,
      `占位符: {PORT}=串口 {CHIP}=芯片 {FW}=固件Windows路径(自动拷贝到C:\\Temp) {LOG}=日志路径 {ERASE}=擦除方式`,
      `创建后再次调用本工具即可自动烧录。`,
    ].join('\n'),
    metadata: {
      exitCode: -1,
      duration: Date.now() - start,
      success: false,
      error: 'config_not_found',
      wsl,
      worktree,
      image: imagePath,
    },
  };
}

interface OhFlashDeviceArgs {
  image?: string
  port?: string
  confirmed?: boolean
}

export function createTool(location: string) {
  return {
    name: 'oh_flash_device',
    description: `通过厂家命令行工具烧录固件。
自动查找 flash_config.json 烧录配置（worktree 根目录），自动处理 hex 生成、WSL 路径转换、进入 boot 模式、重试机制、成功判断。
找不到时返回结构化提示（含格式模板），供模型在 worktree 根目录创建配置后重试。
对标 oh_jlink_flash，适用于 JLink 之外的厂家烧录工具（如 BLEFlashCommander、hiburn 等）。`,
    input: {
      type: 'object' as const,
      properties: {
        image: { type: 'string', description: '固件路径（相对 worktree）。留空时自动检测 out/<product>/<product>/OHOS_Image' },
        port: { type: 'string', description: '串口设备，如 COM3、/dev/ttyUSB0。留空时自动检测' },
        confirmed: { type: 'boolean', description: '用户已确认进入 boot 模式。flash_config.json 含 enter_boot_prompt 时，首次调用返回 needs_confirmation，模型用 question 问用户后传 confirmed=true 重调' },
      },
      required: [],
      additionalProperties: false,
    },
    async execute(args: OhFlashDeviceArgs, context: V2ToolContext) {
      const start = Date.now();
      const worktree = resolveWorktree({ directory: location });
      const wsl = isWSL();
      // 工具链前缀：从 TaskContext.toolchain 推导，objcopy 默认值用（RISC-V 芯片需 riscv64-unknown-elf-objcopy）
      const { result: tc } = loadTaskContext(worktree);
      const toolchainPrefix = deriveToolchainPrefix(tc.fields.toolchain);
      context.progress?.({ status: `设备烧录中...` });

      // 1. 查找烧录配置
      const flashConfig = findFlashConfig(worktree);

      // 2. 查找固件
      const imagePath = args.image
        ? path.resolve(worktree, args.image)
        : findDefaultImage(worktree);

      if (imagePath && !imagePath.startsWith(path.resolve(worktree) + path.sep)) {
        return toContent(failResult(`固件路径越出工作区: ${imagePath}`, start, wsl));
      }
      // 3a. 配置驱动模式
      if (flashConfig) {
        if (!imagePath || !fs.existsSync(imagePath)) {
          return toContent(buildImageNotFoundResult(imagePath, start, wsl));
        }
        // 3a-1. 串口类烧录工具（无 enter_boot_script 自动进 boot）需要 boot 时序配合：
        // 首次调用且未 confirmed 时返回 needs_confirmation，由 agent 用 question 向用户确认
        // （confirmed 语义 = 用户已确认设备/boot 状态，不是 agent 重试标志）
        if (needsBootConfirmation(flashConfig.config) && !args.confirmed) {
          return toContent(buildBootConfirmResult(flashConfig.config, start));
        }
        const notify = (title: string) => context.progress?.({ status: title });
        return toContent(await flashWithVendorTool(worktree, imagePath, flashConfig.config, args.port, wsl, start, !!args.confirmed, toolchainPrefix, notify));
      }

      // 3b. 无 flash_config.json — 返回结构化提示，让模型生成配置
      if (!imagePath || !fs.existsSync(imagePath)) {
        return toContent(buildImageNotFoundResult(imagePath, start, wsl));
      }

      return toContent(buildConfigNotFoundResult(worktree, imagePath, wsl, start));
    },
  };
}

// --- flashWithVendorTool() 辅助函数 ---

/**
 * 工具检查：存在性 + 目录完整性（integrity_files，相对 tool 目录）
 * 返回错误消息或 null
 */
function validateTool(toolLinux: string, config: FlashConfig): string | null {
  if (!fs.existsSync(toolLinux)) {
    return `烧录工具不存在: ${config.tool}（归一后 ${toolLinux}）——检查 flash_config.json 的 tool 字段`;
  }
  if (config.integrity_files?.length) {
    const missing = config.integrity_files.filter((f) => !fs.existsSync(path.join(path.dirname(toolLinux), f)));
    if (missing.length > 0) {
      return `烧录工具目录不完整（${path.dirname(config.tool)}，缺 ${missing.join(', ')}）。tool 须指向原厂完整目录下的 exe，或调整 integrity_files 清单。`;
    }
  }
  return null;
}

/**
 * 端口解析: 参数 > flash_config.json port > 自动探测（WSL 查 Windows COM，native 查本机）
 * 返回 { port } 或 { portError }
 */
async function resolvePort(portArg: string | undefined, config: FlashConfig, native: boolean, wsl: boolean): Promise<{ port: string } | { portError: string }> {
  let port = portArg || config.port;
  if (!port) {
    if (native) {
      port = detectSerialPortsInfo().find((p) => !p.isJLinkCDC)?.path;
    } else if (wsl) {
      const com = await detectWindowsComPorts();
      if (com.error === 'vsock_failed') {
        return { portError: vsockFailureHint() };
      }
      port = com.ports[0];
    }
  }
  if (!port) {
    return {
      portError: [
        native
          ? '未指定 port 且未检测到 Linux 侧串口。'
          : '未指定 port 且未在 Windows 侧枚举到 COM 口。',
        wsl
          ? 'WSL 下串口在 Windows 侧：用 reg.exe query "HKLM\\HARDWARE\\DEVICEMAP\\SERIALCOMM" 确认设备已识别为 COM<n>，写入 flash_config.json 的 "port" 字段后重试；不要把串口 usbipd attach 进 WSL。'
          : '请确认设备已连接并识别为 COM 口。',
      ].join('\n'),
    };
  }
  return { port };
}

/**
 * hex 转换（已是 .hex 则原样返回）
 * 返回 { hexPath } 或 { error }
 */
async function convertToHexIfNeeded(worktree: string, imagePath: string, objcopy?: string): Promise<{ hexPath: string } | { error: string }> {
  if (path.extname(imagePath).toLowerCase() === '.hex') {
    return { hexPath: imagePath };
  }
  try {
    return { hexPath: await convertToHex(worktree, imagePath, objcopy) };
  } catch (err: unknown) {
    return { error: `HEX 转换失败: ${errMsg(err)}` };
  }
}

/**
 * 进入 boot 模式（如果配置了 enter_boot_script）
 * boot 失败不阻塞，继续尝试烧录
 */
async function enterBootMode(worktree: string, config: FlashConfig): Promise<void> {
  if (!config.enter_boot_script) {
    return;
  }
  try {
    await runJLinkScript(worktree, config.enter_boot_script, config.chip);
  } catch { /* boot 失败不阻塞 */ }
  await sleep(2000);
}

/** 路径准备结果（两策略共用字段） */
interface RunPaths {
  toolForRun: string   // 执行入口（exe 或 ELF）
  fwPath: string       // {FW} 占位符
  logLinux: string     // WSL 侧读/删日志
  logForTool: string   // {LOG} 占位符
}

/**
 * 固件/日志路径准备（按策略）:
 *   native → 直接用 Linux 路径（工具与固件同侧）
 *   PE     → 固件拷到 C:\Temp（厂家工具多不兼容 UNC），日志默认 C:\Temp
 * 返回 RunPaths 或 { error }
 */
async function resolveRunPaths(
  worktree: string, config: FlashConfig, toolLinux: string, hexPath: string, native: boolean,
): Promise<RunPaths | { error: string }> {
  if (native) {
    const logLinux = config.log_file
      ? (isWindowsPath(config.log_file) ? toLinuxPath(config.log_file) : path.resolve(worktree, config.log_file))
      : '';
    let finalLog = logLinux;
    if (!finalLog.startsWith('/') || !fs.existsSync(path.dirname(finalLog))) {
      finalLog = path.join(worktree, 'out', 'flash_result.log');
    }
    fs.mkdirSync(path.dirname(finalLog), { recursive: true });
    try { fs.chmodSync(toolLinux, 0o755) } catch { /* SDK 解包丢执行位, best-effort */ }
    return { toolForRun: toolLinux, fwPath: hexPath, logLinux: finalLog, logForTool: finalLog };
  }

  const toolForRun = await toWindowsPath(config.tool);
  const fwName = path.basename(hexPath);
  try {
    fs.mkdirSync('/mnt/c/Temp', { recursive: true });
    fs.copyFileSync(hexPath, `/mnt/c/Temp/${fwName}`);
  } catch (err: unknown) {
    return { error: `固件拷贝到 Windows 侧失败（/mnt/c/Temp/${fwName}）: ${errMsg(err)}` };
  }
  const fwPath = await toWindowsPath(`/mnt/c/Temp/${fwName}`);
  const logFile = config.log_file || 'C:\\Temp\\flash_result.log';
  const logLinux = toLinuxPath(logFile);
  const logForTool = await toWindowsPath(logFile);
  return { toolForRun, fwPath, logLinux, logForTool };
}

/**
 * 构建工具参数（替换占位符）
 */
function buildToolArgs(config: FlashConfig, port: string, fwPath: string, logForTool: string, erase: string): string {
  return config.tool_args
    .replace(/\{PORT\}/g, port)
    .replace(/\{CHIP\}/g, config.chip)
    .replace(/\{FW\}/g, fwPath)
    .replace(/\{LOG\}/g, logForTool)
    .replace(/\{ERASE\}/g, erase);
}

/**
 * 工具参数分词：按空白拆分，支持单/双引号包裹（引号内空白不拆分）。
 * native 分支用于 spawn argv（防引号参数被拆散）；interop 分支用于逐参数 psq() 引用（防 PowerShell 注入）
 */
function tokenizeToolArgs(s: string): string[] {
  const tokens: string[] = [];
  let cur = '';
  let quote: '"' | "'" | null = null;
  for (const ch of s) {
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else {
        cur += ch;
      }
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (cur) {
        tokens.push(cur);
        cur = '';
      }
    } else {
      cur += ch;
    }
  }
  if (cur) {
    tokens.push(cur);
  }
  return tokens;
}

/**
 * 执行重试循环（按策略分派: ELF 本地 / PE interop）
 * 重试循环语义一致: 每轮先删旧日志, 日志含成功标志即停
 */
async function runFlashRetry(
  native: boolean, toolForRun: string, toolArgs: string, logLinux: string,
  logForTool: string, fwPath: string, bootWindow: boolean,
  o: { retry: number; retryInterval: number; successPattern: string; worktree: string; notify?: (t: string) => void },
): Promise<RunResult> {
  return native
    ? runNativeRetry(toolForRun, tokenizeToolArgs(toolArgs), logLinux, bootWindow, o)
    : runInteropRetry(toolForRun, toolArgs, logForTool, fwPath.replace(/\\[^\\]+$/, ''), bootWindow, o);
}

/** 统一执行结果 */
interface RunResult {
  stdout: string
  stderr: string
  exitCode: number
  attempts: number
  error: string    // "" | "timeout" | "vsock_failed" | 其他执行错误
}

/** ELF 工具: 本地重试循环（spawn 开销毫秒级，无需借 PowerShell 摊 interop） */
async function runNativeRetry(
  tool: string, argv: string[], logLinux: string, bootWindow: boolean,
  o: { retry: number; retryInterval: number; successPattern: string; notify?: (t: string) => void },
): Promise<RunResult> {
  let stdout = '', stderr = '', exitCode = -1, attempts = 0;
  for (let i = 1; i <= o.retry; i++) {
    attempts = i;
    o.notify?.(bootWindow
      ? `[烧录握手 第 ${i}/${o.retry} 轮] 保持 RESET 按住，随时松开即可触发`
      : `[烧录中 第 ${i}/${o.retry} 轮]`);
    try { fs.unlinkSync(logLinux) } catch { /* ignore */ }
    const r = await runProcess(tool, argv, {
      cwd: path.dirname(tool),   // 厂家工具常按 cwd 解析 config/ 等资源
      timeoutMs: 30_000,
      useInterop: false,
    });
    stdout = r.stdout;
    stderr = r.stderr;
    exitCode = r.exitCode;
    if (r.error && r.error !== 'timeout') {
      const hint = /EACCES|permission/i.test(r.error) ? `（检查执行权限: chmod +x ${tool}）` : '';
      return { stdout, stderr, exitCode, attempts, error: `${r.error}${hint}` };
    }
    let logRaw = '';
    try { logRaw = fs.readFileSync(logLinux, 'latin1') } catch { /* ignore */ }
    if (logRaw.includes(o.successPattern) || stdout.includes(o.successPattern)) {
      break;
    }
    if (i < o.retry) {
      await sleep(o.retryInterval);
    }
  }
  return { stdout, stderr, exitCode, attempts, error: '' };
}

/** PE 工具: 重试循环整体塞进一次 PowerShell 调用（逐轮 interop 的秒级延迟会吃掉百毫秒级握手窗口节奏） */
async function runInteropRetry(
  toolWin: string, toolArgs: string, logWin: string, fwDirWin: string, bootWindow: boolean,
  o: { retry: number; retryInterval: number; successPattern: string; worktree: string; notify?: (t: string) => void },
): Promise<RunResult> {
  // PS -Command 脚本对 retry/retryInterval 做数值内插（见下 psScript 模板）。二者来自
  // flash_config.json（可被外部写入），JSON 允许字符串值穿透 ?? 兜底——
  // "retry": "1; Invoke-Expression ..." 这类配置会被原样拼进脚本执行任意 PS 命令，
  // 故在此统一强校验夹取（Number.isInteger 拒绝非数值，范围防 absurd 值拖死握手窗口）
  const retry = Number.isInteger(o.retry) ? Math.min(Math.max(o.retry, 1), 20) : 5;
  const interval = Number.isInteger(o.retryInterval) ? Math.min(Math.max(o.retryInterval, 0), 60000) : 3000;
  // PS 单引号字符串中的 ' 须加倍; 参数逐个分词引用（tokenizeToolArgs + psq）——裸拼接会让 tool_args 里的 ; | 等 PS 语法被执行
  const psq = (s: string) => s.replace(/'/g, "''");
  const argTokens = tokenizeToolArgs(toolArgs).map((t) => `'${psq(t)}'`).join(' ');
  const psScript = `
chcp 65001 > $null
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Set-Location '${psq(fwDirWin)}'
for ($i = 1; $i -le ${retry}; $i++) {
    Write-Host "[attempt $i/${retry}]"
    if (Test-Path '${psq(logWin)}') { Remove-Item '${psq(logWin)}' }
    & '${psq(toolWin)}' ${argTokens} 2>&1
    if (Test-Path '${psq(logWin)}') {
        $content = Get-Content '${psq(logWin)}' -Raw -Encoding Default
        if ($content -and $content.Contains('${psq(o.successPattern)}')) {
            Write-Host 'SUCCESS'
            break
        }
    }
    Start-Sleep -Milliseconds ${interval}
}
`;

  // 握手窗口倒计时（进程结束置 done 提前终止，防悬空 promise 在工具返回后继续刷 metadata）
  let done = false;
  const windowMs = bootWindow ? retry * (interval + 8000) : 0;
  const countdown = windowMs && o.notify
    ? (async () => {
        const end = Date.now() + windowMs;
        while (Date.now() < end && !done) {
          const remain = Math.ceil((end - Date.now()) / 1000);
          o.notify!(`[烧录握手窗口 剩余 ${remain}s] 保持 RESET 按住，剩余时间内松开即可触发`);
          await sleep(Math.min(1000, Math.max(100, end - Date.now())));
        }
      })()
    : null;

  // 超时预算与重试联动: retry 轮 ×（间隔+单轮 30s）+ 30s 余量, 下限 120s
  // 必须用夹取后的 retry/interval（与脚本轮数、握手窗口同口径）；用原始 o.* 会在非法/absurd
  // 配置下算出 NaN 或荒谬大数，与实际执行轮数脱节
  const timeoutMs = Math.max(120_000, retry * (interval + 30_000) + 30_000);
  const r = await runProcess('powershell.exe', ['-Command', psScript], {
    cwd: o.worktree, timeoutMs, useInterop: true,
  });
  done = true;
  if (countdown) {
    await countdown;
  }

  return {
    stdout: r.stdout,
    stderr: r.stderr,
    exitCode: r.exitCode,
    attempts: (r.stdout.match(/\[attempt/g) || []).length,
    error: r.error,
  };
}

/**
 * interop 特有故障检查：无输出/文本中带 vsock 错误 = 调用期间断连, 优先识别避免误导为 boot 时序问题
 * 返回错误消息或 null
 */
function checkInteropFailure(native: boolean, r: RunResult, output: string, logRaw: string): string | null {
  if (!native && !r.stdout && !r.stderr && !logRaw) {
    return '烧录工具无输出——WSL Windows 互操作可能故障。\n请确认 powershell.exe 可正常执行（WSL 中 powershell.exe -Command \'echo ok\'）；卡住则在 Windows 终端 wsl --shutdown 后重进 WSL。';
  }
  if (!native && /UtilAcceptVsock|WSL \(\d+ - \) ERROR/.test(output)) {
    return [
      'WSL Windows 互操作不可用（vsock 故障，调用期间断开）——烧录工具未被真正执行。',
      vsockFailureHint(),
    ].join('\n');
  }
  return null;
}

/**
 * 失败详情提取：按 error_patterns 正则提取整行（默认 BLEFlashCommander 的
 * RESULT/ERROR_MESSAGE 格式；换厂商工具时在 flash_config.json 配置）
 * 正则带 m 标志——^/$ 按行锚定，符合"提取日志行"的直觉
 */
function extractErrorDetail(logRaw: string, config: FlashConfig): string {
  let errorDetail = '';
  for (const p of config.error_patterns ?? ['RESULT:\\d', 'ERROR_MESSAGE:.+']) {
    try {
      const m = logRaw.match(new RegExp(p, 'm'));
      if (m) {
        errorDetail += `${m[0].trim()}\n`;
      }
    } catch { /* 无效正则忽略 */ }
  }
  return errorDetail;
}

/**
 * 构建失败建议（按 confirmed 分流）
 */
function buildFailureSuggestions(
  logRaw: string, confirmed: boolean, retry: number, retryInterval: number,
): string[] {
  const suggestions: string[] = [];
  if (logRaw.includes('Open the serial port fail') || logRaw.includes('port fail')) {
    suggestions.push('串口被占用——关闭其他占用串口的程序');
  }
  const windowSec = Math.round((retry * (retryInterval + 8000)) / 1000);
  suggestions.push(confirmed
    ? '已配合过 boot 时序仍失败——排查: ①设备是否真的进入烧录模式（BOOT 按住再上电）②串口是否目标板 ③工具目录是否完整'
    : `设备可能未在等待窗口内就绪——重新发起即可，每轮最多等待约 ${windowSec}s，期间完成设备操作即可`);
  return suggestions;
}

/**
 * 构建烧录成功结果
 */
function buildFlashSuccessResult(
  hexPath: string, output: string, config: FlashConfig, port: string,
  wsl: boolean, start: number, r: RunResult, native: boolean,
) {
  return {
    title: `烧录完成: ${path.basename(hexPath)}`,
    output: [
      output || '烧录完成',
      `下一步: oh_l0_logs(source=serial, port=${port}, resetBefore=true) 采集启动日志验证（无输出须复位重采，不能当系统正常）`,
    ].join('\n'),
    metadata: { exitCode: 0, duration: Date.now() - start, image: hexPath, tool: config.tool, chip: config.chip, port, wsl, success: true, attempts: r.attempts, native },
  };
}

/**
 * 构建烧录失败结果
 */
function buildFlashFailureResult(
  config: FlashConfig, hexPath: string, port: string, wsl: boolean,
  start: number, r: RunResult, logRaw: string, confirmed: boolean,
  retry: number, retryInterval: number, native: boolean,
) {
  const errorDetail = extractErrorDetail(logRaw, config);
  const stdoutTail = r.stdout.split('\n').filter((l) => l.trim() && !/^\[attempt/.test(l)).slice(-12).join('\n');
  const suggestions = buildFailureSuggestions(logRaw, confirmed, retry, retryInterval);

  return {
    title: `烧录失败（实际重试 ${r.attempts || '?'}/${retry} 轮）`,
    output: [
      `芯片: ${config.chip}`,
      `串口: ${port}`,
      `固件: ${path.basename(hexPath)}`,
      errorDetail ? `\n日志关键信息:\n${errorDetail}` : '',
      stdoutTail ? `\n工具控制台输出（尾 12 行）:\n${stdoutTail}` : '',
      `\n可能原因与建议:`,
      ...suggestions.map((s) => `  - ${s}`),
    ].filter(Boolean).join('\n'),
    metadata: {
      exitCode: r.exitCode,
      duration: Date.now() - start,
      image: hexPath,
      tool: config.tool,
      chip: config.chip,
      port,
      wsl,
      success: false,
      error: 'flash_failed',
      error_detail: errorDetail || undefined,
      attempts: r.attempts,
      confirmed,
      native,
    },
  };
}

/**
 * 配置驱动模式：调用厂家命令行烧录工具。
 * 执行策略由「工具二进制类型 × 当前环境」决定:
 *   ELF → 本地直接执行（WSL / native Linux 均可，零 interop、零拷贝）
 *   PE / 未识别 → 须 Windows 侧 PowerShell 执行（仅 WSL 有 interop 层）
 * 准备与结果报告只写一份，两策略只差"一轮怎么跑"（见 runNativeRetry / runInteropRetry）。
 */
async function flashWithVendorTool(
  worktree: string, imagePath: string, config: FlashConfig,
  portArg: string | undefined, wsl: boolean, start: number, confirmed: boolean,
  toolchainPrefix: string | undefined,
  notify?: (title: string) => void,
) {
  const successPattern = config.success_pattern || 'RESULT:1';
  // 默认间隔 3s: 单轮工具 ~8s + 3s，5 轮 ≈ 55s 等待窗口（间隔撑大窗口，不靠堆轮数）
  const retry = config.retry ?? 5;
  const retryInterval = config.retry_interval ?? 3000;
  const erase = config.erase || 'sector';

  // 1. 工具检查: 路径归一 → 存在性 → 目录完整性
  const toolLinux = toLinuxPath(config.tool);
  const toolError = validateTool(toolLinux, config);
  if (toolError) {
    return failResult(toolError, start, wsl);
  }

  // 2. 执行策略: ELF 本地直跑; PE/未知须 WSL（Windows 侧执行）
  const binType = detectToolBinary(toolLinux);
  const native = binType === 'elf';
  if (!native && !wsl) {
    return failResult(
      `厂家工具须在 Windows 侧执行（${binType === 'pe' ? 'Windows PE 二进制，MZ 头' : '二进制类型未识别'}: ${config.tool}），当前为 native Linux。\n需在 WSL 中运行，或改用该工具的 Linux 版本 / oh_jlink_flash。`,
      start, wsl,
    );
  }

  // 3. 端口解析：参数 > flash_config.json port > 自动探测（WSL 查 Windows COM，native 查本机）
  const portState = await resolvePort(portArg, config, native, wsl);
  if ('portError' in portState) {
    return failResult(portState.portError, start, wsl);
  }
  const port = portState.port;

  // 3.5. COM 口占用预检：尝试打开+关闭，失败说明被占用（oh_l0_logs 未释放 / SerialDebug 持有）
  if (port.startsWith('COM')) {
    // port 拼入 PowerShell 单引号字符串，必须先过白名单防注入（与 serial.ts 的 COM 校验同源）
    if (!/^COM\d+$/.test(port)) {
      return failResult(`非法 COM 口名: ${port}（期望 COM<数字>）`, start, wsl);
    }
    const psScript = `try { $p = New-Object System.IO.Ports.SerialPort '${port}'; $p.Open(); $p.Close(); "OK" } catch { "BUSY" }`;
    const check = await runProcess('powershell.exe', ['-NoProfile', '-Command', psScript], {
      cwd: process.cwd(), timeoutMs: 5000, useInterop: true,
    });
    if (check.error !== 'vsock_failed' && check.stdout.trim() === 'BUSY') {
      return failResult(
        `串口 ${port} 被占用——可能是 oh_l0_logs 未释放或 SerialDebug 进程持有。\n请等待 oh_l0_logs 完成后重试，或关闭占用串口的程序后重试。`,
        start, wsl,
      );
    }
  }

  // 4. hex 转换 + 进入 boot 模式（两策略共用）
  // objcopy：FlashConfig 显式配置优先；缺省从 TaskContext.toolchain 推导
  const objcopy = config.objcopy ?? (toolchainPrefix ? `${toolchainPrefix}objcopy` : undefined);
  const hexState = await convertToHexIfNeeded(worktree, imagePath, objcopy);
  if ('error' in hexState) {
    return failResult(hexState.error, start, wsl);
  }
  const hexPath = hexState.hexPath;
  await enterBootMode(worktree, config);

  // 5. 固件/日志路径（按策略）
  const pathState = await resolveRunPaths(worktree, config, toolLinux, hexPath, native);
  if ('error' in pathState) {
    return failResult(pathState.error, start, wsl);
  }
  const { toolForRun, fwPath, logLinux, logForTool } = pathState;

  // 6. 执行（重试循环语义一致: 每轮先删旧日志, 日志含成功标志即停）
  const toolArgs = buildToolArgs(config, port, fwPath, logForTool, erase);
  // 倒计时/握手提示仅对通用"按住 RESET 松开触发"协议有意义;
  // enter_boot_prompt 型设备确认前已进 boot 并保持等待，运行期无需用户配合
  const bootWindow = !config.enter_boot_script && !config.enter_boot_prompt && config.tool_args.includes('{PORT}');
  const r = await runFlashRetry(native, toolForRun, toolArgs, logLinux, logForTool, fwPath, bootWindow, {
    retry, retryInterval, successPattern, worktree, notify,
  });

  // 7. 结果报告（两策略共用）
  if (r.error === 'timeout') {
    return failResult('烧录超时——vsock 挂起形态已由预检层拦截，仍超时则检查烧录工具本身（boot 等待/串口占用）或调小 retry', start, wsl);
  }
  if (r.error === 'vsock_failed') {
    return failResult([r.stderr, vsockFailureHint()].filter(Boolean).join('\n'), start, wsl);
  }
  if (r.error) {
    return failResult(`烧录工具执行失败: ${r.error}`, start, wsl);
  }

  const output = [r.stdout, r.stderr].filter(Boolean).join('\n');
  let logRaw = '';
  try { logRaw = fs.readFileSync(logLinux, 'latin1') } catch { /* ignore */ }

  const interopError = checkInteropFailure(native, r, output, logRaw);
  if (interopError) {
    return failResult(interopError, start, wsl);
  }

  const success = logRaw.includes(successPattern) || output.includes(successPattern) || output.includes('SUCCESS');
  if (success) {
    return buildFlashSuccessResult(hexPath, output, config, port, wsl, start, r, native);
  }
  return buildFlashFailureResult(config, hexPath, port, wsl, start, r, logRaw, confirmed, retry, retryInterval, native);
}

// --- 辅助函数 ---

function failResult(message: string, start: number, wsl: boolean) {
  return {
    title: `烧录失败`,
    output: message,
    metadata: { exitCode: -1, duration: Date.now() - start, success: false, error: 'flash_failed', wsl },
  };
}
