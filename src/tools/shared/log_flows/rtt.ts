import {
  findJLinkToolset,
  describeJLinkMode,
  resetDevice,
  detectRttAddressFromElf,
  parseRttFromRamDump,
  captureRttViaLogger,
  captureRttViaHaltSequence,
  captureRamDump,
  type JLinkToolset,
} from '../jlink';
import { vsockFailureHint } from '../platform';
import { finalizeOutput, type FlowContext, type LogResult } from '../result';

const RTT_METHOD = {
  AUTO: 'auto',
  RAMDUMP: 'ramdump',
  LOGGER: 'logger',
  HALT_SEQUENCE: 'halt-sequence',
} as const;

const JLINK_MODE = {
  MISSING: 'missing',
  NATIVE: 'native',
  NATIVE_USB: 'native-usb',
} as const;

const RTT_DEFAULTS = {
  CHANNEL: 0,
  BOOT_MARKER: '[B0] rtt ready',
  RAM_BASE: '0x20000000',
  RAM_SIZE: '0x10000',
  TCP_PORT: 19021,
} as const;

export interface RttArgs {
  device?: string
  rttAddress?: string
  ramBase?: string
  ramSize?: string
  rttChannel?: number
  rttMethod?: string
  resetBefore?: boolean
  follow?: boolean
  stopOn?: string
  tag?: string
  /** 启动段首行标记（停机序列截断清洁段用；默认 `[B0] rtt ready`） */
  bootMarker?: string
}

export async function runRttFlow(args: RttArgs, ctx: FlowContext): Promise<LogResult> {
  const method = args.rttMethod ?? RTT_METHOD.AUTO;

  const toolset = await findJLinkToolset();
  const { jlinkExe, rttLoggerExe, mode, hint, useWslExec } = toolset;

  if (mode === JLINK_MODE.MISSING) {
    return {
      title: 'JLink 工具不可用',
      output: hint ?? '未找到可用的 JLink 工具',
      metadata: { duration: Date.now() - ctx.start, success: false, error: 'jlink_not_found', mode },
    };
  }

  // device 优先级同 serial 流：显式参数 > TaskContext chip；两者皆缺时不发起 RTT（device 空 JLink 必拒）
  // device 必传：JLink 器件库名与芯片名常不同（HC32L190→HC32L19x），chip 大写兜底跨芯片必错
  const devName = args.device ?? '';
  if (!devName) {
    return {
      title: 'RTT 采集缺少 device 参数',
      output: 'device 必传（JLink 器件库名，如 HC32L19x / nRF52832_xxAA）——芯片名与器件名常不同，不能从 chip 推断。可从 detect_jlink.py 或 JLinkDevices 数据库确认。',
      metadata: { duration: Date.now() - ctx.start, success: false, error: 'device_required' },
    };
  }

  const useLogger = method !== RTT_METHOD.RAMDUMP && rttLoggerExe !== null;
  const useRamDump = method === RTT_METHOD.RAMDUMP || (!useLogger && jlinkExe !== null);

  // resetBefore（非 ramdump）：停机序列采集——JLinkExe 单进程独占探针，
  // r 停机 → 读端(TCP)挂载 → g 起跑，确定性无冲突（HC32L190 7/7 镜像板级验证）
  if (args.resetBefore && useLogger && jlinkExe && toolset.rttClientExe) {
    return runRttHaltSequence(args, ctx, toolset, devName);
  }

  if (useLogger && rttLoggerExe) {
    const loggerResult = await runRttLogger(args, ctx, toolset, devName);
    if (loggerResult !== null) {
      return loggerResult;
    }
  }

  if (jlinkExe) {
    if (args.resetBefore && useRamDump) {
      // ramdump 路径无读端进程，保持原语义（复位后读 RAM 环残留）
      const resetResult = await resetDevice(jlinkExe, devName, ctx.worktree, useWslExec);
      if (resetResult.error === 'vsock_failed') {
        return vsockErrorResult(ctx, mode);
      }
    }
    return runRttRamDump(args, ctx, toolset, devName);
  }

  return {
    title: 'RTT 采集失败',
    output: '无法找到可用的 JLink 工具进行 RTT 采集',
    metadata: { duration: Date.now() - ctx.start, success: false, error: 'no_jlink_tool' },
  };
}

async function runRttLogger(
  args: RttArgs,
  ctx: FlowContext,
  toolset: JLinkToolset,
  devName: string,
): Promise<LogResult | null> {
  const { rttLoggerExe, jlinkExe, mode, useWslExec } = toolset;
  const rttAddr = args.rttAddress ?? await detectRttAddressFromElf(ctx.worktree, ctx.toolchainPrefix);
  const channel = args.rttChannel ?? RTT_DEFAULTS.CHANNEL;

  const loggerResult = await captureRttViaLogger({
    rttLoggerExe: rttLoggerExe!,
    devName,
    rttAddress: rttAddr,
    rttChannel: channel,
    durationMs: ctx.collectMs,
    stopOn: args.follow ? args.stopOn : undefined,
    worktree: ctx.worktree,
    useInterop: useWslExec,
  });

  if (loggerResult.error === 'vsock_failed') {
    return vsockErrorResult(ctx, mode);
  }

  if (loggerResult.output) {
    return finalizeOutput(
      loggerResult.output, 'rtt', 'JLinkRTTLogger', ctx, args.tag,
      { stoppedOnKeyword: loggerResult.stoppedOnKeyword, stopOn: args.stopOn, method: RTT_METHOD.LOGGER, rttAddress: rttAddr, mode },
    );
  }

  if (!jlinkExe || args.rttMethod === RTT_METHOD.LOGGER) {
    const diagParts = [
      `JLinkRTTLogger 未采集到日志（${describeJLinkMode(mode)}）。`,
      `常见原因:`,
      `  1. 目标固件未初始化 SEGGER RTT（日志可能走串口）`,
      `  2. RTT 通道号不对（默认 0）`,
      `  3. 控制块地址未找到（解析结果: ${rttAddr ?? '未找到'}）`,
    ];
    if (loggerResult.stderr) {
      diagParts.push('', `JLinkRTTLogger stderr:`, loggerResult.stderr);
    }
    diagParts.push('', '建议:', '  - 改用 source=serial 采集串口日志', '  - 手动指定 rttAddress', '  - 加 resetBefore=true 从启动阶段采集');

    return {
      title: 'RTT 日志 (0 行)',
      output: diagParts.join('\n'),
      metadata: {
        duration: Date.now() - ctx.start,
        success: false,
        error: 'logger_no_data',
        method: RTT_METHOD.LOGGER,
        rttAddress: rttAddr,
        mode,
      },
    };
  }

  return null;
}

/** resetBefore 的停机序列实现：JLinkExe 独占探针 + RTTClient(TCP) 读端。
 *  输出按最后一个启动段标记截断为清洁段（复位前残留不进统计）。
 *  bootMarker 默认 `[B0] rtt ready`（本板 bring-up 的首条启动日志）；板级标记可经 RttArgs 覆盖。 */
async function runRttHaltSequence(
  args: RttArgs,
  ctx: FlowContext,
  toolset: JLinkToolset,
  devName: string,
): Promise<LogResult> {
  const { jlinkExe, mode, useWslExec } = toolset;
  const result = await captureRttViaHaltSequence({
    jlinkExe: jlinkExe!,
    rttClientExe: toolset.rttClientExe!,
    devName,
    durationMs: ctx.collectMs,
    stopOn: args.follow ? args.stopOn : undefined,
    worktree: ctx.worktree,
    useInterop: useWslExec,
    bootMarker: typeof args.bootMarker === 'string' ? args.bootMarker : RTT_DEFAULTS.BOOT_MARKER,
  });

  if (result.error === 'vsock_failed') {
    return vsockErrorResult(ctx, mode);
  }

  if (result.output) {
    return finalizeOutput(
      result.output, 'rtt', 'JLinkExe+RTTClient(停机序列)', ctx, args.tag,
      { stoppedOnKeyword: result.stoppedOnKeyword, stopOn: args.stopOn, method: RTT_METHOD.HALT_SEQUENCE, mode },
    );
  }

  const diagParts = [
    `停机序列未采到日志（${describeJLinkMode(mode)}）。`,
    `常见原因:`,
    `  1. RTT TCP 服务未起来（JLinkExe 会话需含 connect；端口 ${RTT_DEFAULTS.TCP_PORT} 被占）`,
    `  2. 目标固件未初始化 SEGGER RTT（日志可能走串口）`,
    `  3. 采集时长不足——重镜像（broadcast/samgr 核心组）需 ≥100s`,
    `  4. 连接异常详见 stderr`,
  ];
  if (result.stderr) {
    diagParts.push('', 'stderr:', result.stderr.slice(0, 800));
  }
  if (result.rawOutput) {
    diagParts.push('', '原始流（未截断）尾部:', result.rawOutput.slice(-500));
  }

  return {
    title: 'RTT 日志 (0 行)',
    output: diagParts.join('\n'),
    metadata: {
      duration: Date.now() - ctx.start,
      success: false,
      error: result.error || 'halt_no_data',
      method: RTT_METHOD.HALT_SEQUENCE,
      mode,
    },
  };
}

function ramDumpFailResult(
  ctx: FlowContext,
  dumpResult: { stdout?: string; stderr?: string; error?: string },
  mode: string,
): LogResult {
  const combined = [dumpResult.stdout, dumpResult.stderr].filter(Boolean).join('\n');
  return {
    title: 'RTT RAM 转储失败',
    output: `RAM 转储文件未生成\nJLink 输出:\n${combined || '无输出'}`,
    metadata: {
      duration: Date.now() - ctx.start,
      success: false,
      error: dumpResult.error || 'ramdump_no_file',
      mode,
      method: RTT_METHOD.RAMDUMP,
    },
  };
}

function noRttDataResult(ctx: FlowContext, dumpResult: { stdout?: string; stderr?: string }, mode: string): LogResult {
  const combined = [dumpResult.stdout, dumpResult.stderr].filter(Boolean).join('\n');
  const hint = mode === JLINK_MODE.NATIVE_USB || mode === JLINK_MODE.NATIVE
    ? '本设备日志可能走串口而非 RTT，可改用 source=serial 采集。'
    : '若确认固件启用 RTT 但多次为空，可考虑 usbipd 透传 USB 改用原生 JLink 排除 interop 干扰。';
  return {
    title: 'RTT 日志 (0 行)',
    output: `RAM 转储完成但未找到 RTT 控制块或缓冲区为空\n提示: 确认固件已初始化 SEGGER RTT。${hint}\nJLink 输出:\n${combined}`,
    metadata: {
      duration: Date.now() - ctx.start,
      success: false,
      error: 'no_rtt_data',
      method: RTT_METHOD.RAMDUMP,
      mode,
    },
  };
}

async function runRttRamDump(
  args: RttArgs,
  ctx: FlowContext,
  toolset: JLinkToolset,
  devName: string,
): Promise<LogResult> {
  const { jlinkExe, mode, useWslExec } = toolset;
  const ramBase = args.ramBase ?? ctx.ramBase ?? RTT_DEFAULTS.RAM_BASE;
  const ramSize = args.ramSize ?? RTT_DEFAULTS.RAM_SIZE;
  const isFallback = args.rttMethod !== RTT_METHOD.RAMDUMP;
  const waitMs = isFallback ? 0 : ctx.collectMs;

  const dumpResult = await captureRamDump({
    jlinkExe: jlinkExe!,
    devName,
    ramBase,
    ramSize,
    worktree: ctx.worktree,
    useInterop: useWslExec,
    waitMs,
  });

  if (dumpResult.error === 'vsock_failed') {
    return vsockErrorResult(ctx, mode);
  }

  if (!dumpResult.ramData) {
    return ramDumpFailResult(ctx, dumpResult, mode);
  }

  const ramBaseNum = parseInt(ramBase.replace(/^0x/i, ''), 16);
  const parseResult = parseRttFromRamDump(dumpResult.ramData, ramBaseNum);

  if (!parseResult) {
    return noRttDataResult(ctx, dumpResult, mode);
  }

  const logResult = finalizeOutput(
    parseResult.text, 'rtt', 'RAM dump', ctx, args.tag,
    { method: RTT_METHOD.RAMDUMP, mode },
  );

  if (parseResult.stats.dataLossSuspected) {
    const stats = parseResult.stats;
    const warn = `\n\n⚠️ RTT buffer 已满 (${stats.dataBytes}/${stats.sizeOfBuffer} bytes)。` +
      `\n原因: ramdump 一次性快照期间主机未持续读走缓冲，NO_BLOCK_SKIP 模式下缓冲满后日志被丢弃，结果不完整。` +
      `\n建议: 改用默认 rttMethod=auto(logger 实时流采集)，必要时加 resetBefore=true 从启动开始采集。`;
    logResult.output = logResult.output + warn;
    logResult.metadata.rttStats = stats;
  }

  return logResult;
}

function vsockErrorResult(ctx: FlowContext, mode: string): LogResult {
  return {
    title: 'JLink vsock 连接失败',
    output: vsockFailureHint(),
    metadata: {
      duration: Date.now() - ctx.start,
      success: false,
      error: 'vsock_failed',
      mode,
    },
  };
}
