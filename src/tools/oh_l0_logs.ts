import { resolveWorktree } from './shared/platform';
import { toContent, makeContext, type V2ToolContext } from './shared/result';
import { loadTaskContext, deriveToolchainPrefix } from './shared/task-context';
import { runSerialFlow } from './shared/log_flows/serial';
import { runRttFlow } from './shared/log_flows/rtt';
import { runDiagFlow } from './shared/log_flows/diag';

interface OhL0LogsArgs {
  source?: 'serial' | 'rtt' | 'diag'
  port?: string
  baud?: number
  device?: string
  rttAddress?: string
  ramBase?: string
  rttChannel?: number
  rttMethod?: 'auto' | 'logger' | 'ramdump'
  lines?: number
  truncate?: 'head' | 'tail' | 'all'
  duration?: number
  resetBefore?: boolean
  follow?: boolean
  stopOn?: string
  persist?: 'auto' | 'always' | 'never'
  tag?: string
  [key: string]: unknown
}

export function createTool(location: string) {
  return {
    name: 'oh_l0_logs',
    description: `L0 (LiteOS-M) 设备日志采集工具，支持串口和 JLink RTT 两种日志源。

- serial: 通过 USB 串口读取 UART 日志（stty+cat 流式读取，支持 stopOn 关键字提前终止）
- rtt: 通过 JLink RTT 读取 SEGGER RTT 日志（logger 实时流优先，ramdump 回退）
  - auto: 优先 JLinkRTTLogger 持续读走缓冲防溢出，失败回退 ramdump
  - logger: 强制使用 JLinkRTTLogger
  - ramdump: 强制使用 RAM dump 一次性快照（可能丢尾，仅用于 logger 不可用时）
- diag: 环境诊断——一次查看 JLink 模式/连接路径、USB 设备、串口权限与设备列表、RTT 地址。排查连接问题时手动调用

JLink 连接自动决策（WSL）:
- USB 透传到 WSL → 原生 JLinkExe（零 vsock）
- JLink 在 Windows → Windows JLink.exe（interop/vsock），不独占设备
- 缺失时给出安装/透传引导

特性:
- WSL/Linux/macOS 多平台支持
- 重要日志自动判定（崩溃关键字/XTS里程碑/启动异常）并分级持久化
- XTS 日志自动统计（hctest/Unity 格式，按未截断全文计数）：metadata.xts =
  { suites, suiteSummaries, total, passed, failed, ignored, finished, failedCases }，
  并在输出尾部附「XTS 统计」块——XTS 通过判定直接用这些字段，无需再调 oh_verify(L4)
- 日志 rotation（常规保留20个，重要保留50个）+ latest.log
- follow 模式 + stopOn 关键字停止（XTS 采集用 follow=true + stopOn='All the test suites finished!'，
  避免固定 duration 截断导致计数偏小）
- 行数截取支持 head/tail/all 三种模式
- RTT CB 地址从 ELF 符号 _SEGGER_RTT 自动解析
- rttAddress (CB地址) 与 ramBase (dump基址) 参数分离

日志落盘:
  out/logs/           常规日志
  out/logs/important/ 重要日志（崩溃/XTS完成/启动异常）
  out/logs/latest.log 最新日志副本`,
    input: {
      type: 'object' as const,
      properties: {
        source: { type: 'string', enum: ['serial', 'rtt', 'diag'], description: '日志源: serial=USB串口, rtt=JLink RTT, diag=环境诊断' },
        port: { type: 'string', description: '串口设备，如 COM7（WSL 下为 Windows COM<n>）或 /dev/ttyUSB0（Linux）。留空时 WSL 自动枚举 Windows COM、Linux 自动检测' },
        baud: { type: 'number', description: '串口波特率，默认 115200' },
        device: { type: 'string', description: 'JLink 设备型号（rtt 源必填，如 HC32L19x / nRF52832_xxAA）——JLink 器件库名，常与芯片名不同（HC32L190 芯片 → HC32L19x 器件），不可从 chip 推断' },
        rttAddress: { type: 'string', description: 'RTT Control Block 地址(如 0x200024e8)。留空则从 ELF _SEGGER_RTT 自动解析。仅 logger 模式使用' },
        ramBase: { type: 'string', description: 'RAM dump 基址，仅 ramdump 模式使用，默认 0x20000000' },
        rttChannel: { type: 'number', description: 'RTT 通道号，默认 0' },
        rttMethod: { type: 'string', enum: ['auto', 'logger', 'ramdump'], description: 'RTT 采集方式: auto=自动选择, logger=JLinkRTTLogger, ramdump=RAM转储' },
        lines: { type: 'number', description: '返回行数限制。留空则返回全部' },
        truncate: { type: 'string', enum: ['head', 'tail', 'all'], description: '行数截取模式: head=前N行, tail=后N行, all=全部。默认 tail' },
        duration: { type: 'number', description: '采集时长(ms)，默认 5000。follow 模式下为最大采集时长' },
        resetBefore: { type: 'boolean', description: '采集前先复位设备，从启动阶段开始采集完整日志' },
        follow: { type: 'boolean', description: '持续采集模式，直到 stopOn 关键字出现或 duration 超时' },
        stopOn: { type: 'string', description: "follow 模式下遇到此关键字即停止采集。如 'All the test suites finished!'" },
        persist: { type: 'string', enum: ['auto', 'always', 'never'], description: '持久化策略: auto=仅重要日志持久化, always=全部持久化, never=不落盘' },
        tag: { type: 'string', description: "日志标签，用于分类持久化（如 'xts'/'boot'/'crash'）" },
      },
      required: [] as string[],
      additionalProperties: false,
    },
    async execute(args: OhL0LogsArgs, context: V2ToolContext) {
      const start = Date.now();
      const worktree = resolveWorktree({ directory: location });

      // UI 进度通道（metadata title，子代理视图可见）+ 芯片名（JLink device 默认值来源）
      const notify = (title: string) => context.progress?.({ status: title });
      const { result: tc } = loadTaskContext(worktree);
      const chip = tc.fields.chip;
      // 工具链前缀：从 TaskContext.toolchain 推导，供 RTT 地址解析选 nm 工具（RISC-V 芯片需 riscv64-unknown-elf-nm）
      const toolchainPrefix = deriveToolchainPrefix(tc.fields.toolchain);
      // RAM 基址：TaskContext.ram_base 优先（RISC-V 等非 0x20000000 芯片）
      const ramBase = tc.fields.ram_base;

      const safeArgs = normalizeArgs(args, ramBase);

      switch (safeArgs.source) {
        case 'diag':
          return toContent(await runDiagFlow(worktree, start));
        case 'rtt':
          return toContent(await runRttFlow(safeArgs, makeContext(safeArgs, worktree, start, notify, chip, toolchainPrefix, ramBase)));
        case 'serial':
        default:
          return toContent(await runSerialFlow(safeArgs, makeContext(safeArgs, worktree, start, notify, chip, toolchainPrefix, ramBase)));
      }
    },
  };
}

function normalizeArgs(args: Record<string, unknown>, ctxRamBase?: string): {
  source: string;
  port: string | undefined;
  baud: number;
  device: string | undefined;
  rttAddress: string | undefined;
  ramBase: string;
  rttChannel: number;
  rttMethod: string;
  lines: number | undefined;
  truncate: string;
  duration: number;
  resetBefore: boolean;
  follow: boolean;
  stopOn: string | undefined;
  persist: string;
  tag: string | undefined;
} {
  return {
    source: typeof args.source === 'string' ? args.source : 'serial',
    port: typeof args.port === 'string' ? args.port : undefined,
    baud: typeof args.baud === 'number' ? args.baud : 115200,
    device: typeof args.device === 'string' ? args.device : undefined,
    rttAddress: typeof args.rttAddress === 'string' ? args.rttAddress : undefined,
    ramBase: typeof args.ramBase === 'string' ? args.ramBase : (ctxRamBase ?? '0x20000000'),
    rttChannel: typeof args.rttChannel === 'number' ? args.rttChannel : 0,
    rttMethod: typeof args.rttMethod === 'string' ? args.rttMethod : 'auto',
    lines: typeof args.lines === 'number' ? args.lines : undefined,
    truncate: typeof args.truncate === 'string' ? args.truncate : 'tail',
    duration: typeof args.duration === 'number' ? args.duration : 5000,
    resetBefore: typeof args.resetBefore === 'boolean' ? args.resetBefore : false,
    follow: typeof args.follow === 'boolean' ? args.follow : false,
    stopOn: typeof args.stopOn === 'string' ? args.stopOn : undefined,
    persist: typeof args.persist === 'string' ? args.persist : 'auto',
    tag: typeof args.tag === 'string' ? args.tag : undefined,
  };
}
