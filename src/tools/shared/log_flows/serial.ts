import fs from 'fs';
import { detectSerialPortsInfo, detectWindowsComPorts, readSerial, checkSerialPermission } from '../serial';
import { isWSL, vsockFailureHint } from '../platform';
import { findJLinkToolset, resetDevice } from '../jlink';
import { finalizeOutput, type FlowContext, type LogResult } from '../result';
import { sleep, spawn_sync } from '../proc';

const SERIAL_DEFAULTS = {
  BAUD: 115200,
  RESET_WINDOW_MIN_MS: 10000,
  OPEN_DELAY_MS: 500,
  COUNTDOWN_TICK_MS: 1000,
  COUNTDOWN_MIN_TICK_MS: 100,
  COM_PREFIX: 'COM',
} as const;

export interface SerialArgs {
  port?: string
  baud?: number
  device?: string
  resetBefore?: boolean
  follow?: boolean
  stopOn?: string
  tag?: string
}

async function detectSerialPort(args: SerialArgs, ctx: FlowContext): Promise<{ port: string } | LogResult> {
  if (args.port) {
    return { port: args.port };
  }

  // Windows 原生 / WSL：串口在 Windows 侧（COM<n>）
  // 原生 Linux/macOS：查本机 /dev 设备节点
  let serialPort: string | undefined;
  if (process.platform === 'win32' || isWSL()) {
    const com = await detectWindowsComPorts();
    if (com.error === 'vsock_failed') {
      return vsockResult(ctx);
    }
    if (com.ports.length > 0) {
      serialPort = com.ports[0];
    }
  } else {
    const usable = detectSerialPortsInfo().filter((p) => !p.isJLinkCDC);
    if (usable.length > 0) {
      serialPort = usable[0].path;
    }
  }

  if (!serialPort) {
    return {
      title: '未检测到可用串口',
      output: noPortHint(),
      metadata: { duration: Date.now() - ctx.start, success: false, error: 'no_serial_port' },
    };
  }
  return { port: serialPort };
}

function noOutputResult(args: SerialArgs, serialPort: string, ctx: FlowContext, resetStatus: string): LogResult {
  const windowSec = Math.round(ctx.collectMs / 1000);
  const hint = args.resetBefore
    ? [
        `未采集到日志输出。`,
        `复位方式: ${resetStatus || '未执行'}——自动复位可能未生效（DTR 未接 RESET / JLink 复位失败）。`,
        `人工配合重采: 按住 RESET 保持 → 重新调用本工具 → 调用后心里数 2 秒松开。`,
        `采集窗口 ${windowSec}s，窗口内任意时刻松开都能抓到启动日志，不用掐时间。`,
      ].join('\n')
    : `未采集到日志输出（设备空闲或未连接）。\n监听窗口: ${windowSec}s。启动日志只在复位瞬间输出——验证启动请用 resetBefore=true 重采。`;
  return {
    title: '串口日志 (0 行)',
    output: hint,
    metadata: {
      lineCount: 0,
      duration: Date.now() - ctx.start,
      port: serialPort,
      windowMs: ctx.collectMs,
      resetStatus: resetStatus || undefined,
      success: false,
      error: 'no_output',
    },
  };
}

export async function runSerialFlow(args: SerialArgs, ctx: FlowContext): Promise<LogResult> {
  // 1. 先确定串口（需要提前知道端口，才能在复位前打开监听）
  const portResult = await detectSerialPort(args, ctx);
  if ('title' in portResult) {
    return portResult;
  }
  const serialPort = portResult.port;

  if (!serialPort.startsWith(SERIAL_DEFAULTS.COM_PREFIX) && !fs.existsSync(serialPort)) {
    return {
      title: '串口设备不存在',
      output: `串口设备不存在: ${serialPort}`,
      metadata: { duration: Date.now() - ctx.start, success: false, error: 'port_not_found', port: serialPort },
    };
  }

  // 2. 复位窗口：物理按 RESET 需要反应时间，窗口下限 10s
  //    （倒计时走 metadata 通道——主会话 TUI 不渲染 running title；用户时序指引见无输出提示）
  if (args.resetBefore) {
    ctx.collectMs = Math.max(ctx.collectMs, SERIAL_DEFAULTS.RESET_WINDOW_MIN_MS);
  }

  // 3. 先启动串口采集（后台 Promise），再复位设备
  //    启动日志在复位后几百毫秒内输出，必须先开串口才能捕获
  let serialSettled = false;
  const serialPromise = readSerial({
    port: serialPort,
    baud: args.baud ?? SERIAL_DEFAULTS.BAUD,
    durationMs: ctx.collectMs,
    stopOn: args.follow ? args.stopOn : undefined,
    dtrReset: args.resetBefore && serialPort.startsWith(SERIAL_DEFAULTS.COM_PREFIX),
  }).then((r) => { serialSettled = true; return r; });

  let resetStatus = '';
  if (args.resetBefore) {
    // 等 OPEN_DELAY_MS 让串口打开（PowerShell SerialPort.Open 有延迟）
    await sleep(SERIAL_DEFAULTS.OPEN_DELAY_MS);
    // 倒计时与复位并发：复位在窗口头部触发，倒计时全程展示剩余秒数；
    // 串口提前命中 stopOn 时倒计时随之终止（不拖尾）
    const countdown = runResetWindowCountdown(ctx, () => resetStatus, () => serialSettled);
    resetStatus = await resetDeviceBestEffort(args, ctx);
    await countdown;
  }

  // 4. 等待串口采集完成
  const result = await serialPromise;

  if (result.error && result.error !== 'timeout') {
    return serialErrorResult(result.error, serialPort, ctx);
  }

  if (!result.output) {
    return noOutputResult(args, serialPort, ctx, resetStatus);
  }

  return finalizeOutput(
    result.output, 'serial', serialPort, ctx, args.tag,
    { stoppedOnKeyword: result.stoppedOnKeyword, stopOn: args.stopOn, timedOut: result.timedOut },
  );
}

/**
 * 复位窗口倒计时（metadata 通道——主会话 TUI 不渲染 running title，仅子代理视图可见；
 * 面向用户的时序指引在无输出提示里，勿依赖此倒计时）。
 * statusText 闭包取实时复位状态（复位在窗口头部触发，完成后标题随之更新）。
 */
function runResetWindowCountdown(ctx: FlowContext, statusText: () => string, isDone: () => boolean): Promise<void> {
  return (async () => {
    if (!ctx.notify) {
      return;
    }
    const end = Date.now() + ctx.collectMs;
    while (Date.now() < end && !isDone()) {
      const remain = Math.ceil((end - Date.now()) / 1000);
      ctx.notify(`[复位窗口 剩余 ${remain}s] ${statusText() || '自动复位中，无输出请物理按 RESET'}`);
      await sleep(Math.min(SERIAL_DEFAULTS.COUNTDOWN_TICK_MS, Math.max(SERIAL_DEFAULTS.COUNTDOWN_MIN_TICK_MS, end - Date.now())));
    }
  })();
}

async function resetDeviceBestEffort(args: SerialArgs, ctx: FlowContext): Promise<string> {
  // JLink device 名只从显式参数取（器件库名不可从 chip 推导）。
  // 仅当用户传 device 时才走 JLink 复位；否则走 DTR。
  const jlinkDevice = args.device;
  if (jlinkDevice) {
    // 路径 1（主）: JLink 硬件复位（RSetType 2 复位 pin，重置 CPU+外设，跨芯片通用）
    try {
      const toolset = await findJLinkToolset();
      if (toolset.jlinkExe) {
        const r = await resetDevice(toolset.jlinkExe, jlinkDevice, ctx.worktree, toolset.useWslExec);
        if (r.error === 'vsock_failed') {
          return 'JLink 复位跳过（vsock 故障）——请物理按 RESET';
        }
        return r.exitCode === 0 && !/error|failed/i.test(r.stderr)
          ? `JLink 复位已触发（device=${jlinkDevice}）——无输出请物理按 RESET`
          : `JLink 复位失败（device=${jlinkDevice}${r.stderr ? '，' + r.stderr.split('\n')[0].slice(0, 80) : ''}）——请物理按 RESET`;
      }
      return 'JLink 未安装——请物理按 RESET';
    } catch {
      /* fall through to DTR */
    }
  }
  // 路径 2: DTR 复位（串口自带，无需 JLink）——COM 口已由 readSerial(dtrReset) 在打开串口后同步拉脉冲；
  // 此处仅处理 Linux 串口（RESET 线连 DTR 的开发板）
  tryDtrReset(args.port);
  return '未传 device 参数，仅尝试 DTR 复位——无输出请物理按 RESET';
}

function tryDtrReset(port?: string): void {
  if (!port || port.startsWith(SERIAL_DEFAULTS.COM_PREFIX) || !fs.existsSync(port)) {
    return;
  }
  try {
    spawn_sync(['stty', '-F', port, 'hupcl', '-clocal'], { timeout: 1000 });
    spawn_sync(['stty', '-F', port, '-hupcl'], { timeout: 1000 });
  } catch {
    /* best effort */
  }
}

function noPortHint(): string {
  const lines = ['未检测到可用的设备串口'];
  if (process.platform === 'win32' || isWSL()) {
    lines.push('');
    lines.push('Windows / WSL 宿主：请确认设备已被 Windows 识别为 COM<n>（可调用 oh_serial(action="list") 或设备管理器查看）：');
    lines.push(`  reg.exe query "HKLM\\HARDWARE\\DEVICEMAP\\SERIALCOMM"`);
    lines.push('备选: powershell.exe -NoProfile -Command "[System.IO.Ports.SerialPort]::GetPortNames()"');
    lines.push('确认后指定 port 参数重试（如 port="COM7"）');
    if (isWSL()) {
      lines.push('⚠️ 不要把串口 usbipd attach 进 WSL——厂家工具与日志都在 Windows 侧，无需 /dev/ttyUSB*。');
    }
  } else {
    lines.push('请确认设备已连接并识别为 /dev/ttyUSB0 或 /dev/ttyACM0');
  }
  return lines.join('\n');
}

function vsockResult(ctx: FlowContext): LogResult {
  return {
    title: 'vsock 互操作不可用',
    output: vsockFailureHint(),
    metadata: { duration: Date.now() - ctx.start, success: false, error: 'vsock_failed' },
  };
}

function serialErrorResult(error: string, port: string, ctx: FlowContext): LogResult {
  if (error === 'permission_denied') {
    const perm = checkSerialPermission(port);
    return {
      title: '串口权限不足',
      output: perm.hint,
      metadata: { duration: Date.now() - ctx.start, success: false, error: 'permission_denied', port },
    };
  }
  if (error === 'vsock_failed') {
    return vsockResult(ctx);
  }
  const hints: Record<string, string> = {
    port_io_error: `串口 ${port} I/O 错误\n可能设备被占用或不是有效的串口设备。`,
    port_config_failed: `串口 ${port} 配置失败（stty 出错）\n可能设备被占用或不支持当前波特率。`,
  };
  return {
    title: '串口采集失败',
    output: hints[error] ?? `采集出错: ${error}`,
    metadata: { duration: Date.now() - ctx.start, success: false, error, port },
  };
}
