import fs from 'fs';
import path from 'path';
import { cleanCrLf, isMacOS, isWSL, runProcess } from './platform';
import { spawn, shell, streamToText, errMsg, isAbortError } from './proc';

const SERIAL_PATTERNS_LINUX = [
  /^ttyUSB[0-9]+$/,
  /^ttyACM[0-9]+$/,
  /^ttyCH340[0-9]+$/,
  /^ttyAMA[0-9]+$/,
  /^tty\.usb/,
];

const SERIAL_PATTERNS_MAC = [
  /^cu\.usbserial-/,
  /^tty\.usbserial-/,
  /^cu\.usbmodem/,
  /^tty\.usbmodem/,
];

export interface SerialPortInfo {
  path: string
  type: 'usb' | 'cdc' | 'unknown' | 'com-interop'
  label: string
  usbDriver?: string
  isJLinkCDC?: boolean
}

function canAccess(p: string): boolean {
  try {
    fs.accessSync(p, fs.constants.R_OK | fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

export function checkSerialPermission(port?: string): { ok: boolean; hint: string } {
  const targets = port ? [port] : ['/dev/ttyUSB0', '/dev/ttyACM0'];
  for (const p of targets) {
    if (fs.existsSync(p) && !canAccess(p)) {
      return {
        ok: false,
        hint: `串口设备 ${p} 权限不足。\n请执行以下命令并重新进入 WSL:\n  sudo usermod -aG dialout $USER\n  exit  # 退出 WSL 后重新进入\n\n只需执行一次，永久生效。`,
      };
    }
  }
  return { ok: true, hint: '' };
}

function readUsbDriver(port: string): string | undefined {
  try {
    const devLink = fs.readlinkSync(`/sys/class/tty/${path.basename(port)}/device`);
    const driverDir = path.dirname(devLink) + '/driver';
    if (fs.existsSync(driverDir)) {
      return path.basename(fs.readlinkSync(driverDir));
    }
  } catch {
    /* ignore */
  }
  return undefined;
}

function readUsbVid(port: string): string | undefined {
  try {
    const uevent = fs.readFileSync(`/sys/class/tty/${path.basename(port)}/device/uevent`, 'utf-8');
    const m = uevent.match(/PRODUCT=([0-9a-f]+)\//i);
    if (m) {
      return m[1];
    }
  } catch {
    /* ignore */
  }
  return undefined;
}

const JLINK_VID = '1366';

function classifyPort(port: string): SerialPortInfo {
  const driver = readUsbDriver(port);
  const vid = readUsbVid(port);
  if (port.startsWith('/dev/ttyACM')) {
    const isJLinkCDC = vid === JLINK_VID;
    const label = isJLinkCDC
      ? 'JLink CDC 虚拟串口（非设备日志口）'
      : driver ? `CDC 串口（驱动: ${driver}）` : 'CDC 串口';
    return { path: port, type: 'cdc', label, usbDriver: driver, isJLinkCDC };
  }
  if (port.startsWith('/dev/ttyUSB')) {
    return { path: port, type: 'usb', label: driver ? `USB 串口（驱动: ${driver}）` : 'USB 串口', usbDriver: driver };
  }
  return { path: port, type: 'unknown', label: '串口设备' };
}

function matchSerialPort(name: string, patterns: RegExp[]): string | null {
  if (!patterns.some((p) => p.test(name))) {
    return null;
  }
  const p = path.join('/dev', name);
  if (!canAccess(p)) {
    return null;
  }
  return p;
}

export function detectSerialPortsInfo(): SerialPortInfo[] {
  const results: SerialPortInfo[] = [];
  const patterns = isMacOS() ? SERIAL_PATTERNS_MAC : SERIAL_PATTERNS_LINUX;
  try {
    for (const e of fs.readdirSync('/dev')) {
      const p = matchSerialPort(e, patterns);
      if (p) {
        results.push(classifyPort(p));
      }
    }
  } catch {
    /* ignore */
  }
  return results;
}

const COM_PNP_FILTER = 'CP210|CH340|CH9102|CP210x|Prolific|FT232|FTDI|USB.*Serial|USB.*UART';

export async function detectWindowsComPorts(): Promise<{ ports: string[]; error: string }> {
  const isWin = process.platform === 'win32';
  if (!isWin && !isWSL()) {
    return { ports: [], error: '' };
  }

  // 合并 .NET GetPortNames() 与 Win32_PnPEntity(Ports)，避免部分驱动未写入 SERIALCOMM 导致漏检
  const fastCmd = [
    '$pnp = @(Get-CimInstance Win32_PnPEntity -Filter "PNPClass=\'Ports\'" -ErrorAction SilentlyContinue | ForEach-Object { if ($_.Name -match \'\\((COM\\d+)\\)\') { $Matches[1].ToUpper() } })',
    'try { $net = @([System.IO.Ports.SerialPort]::GetPortNames()) } catch { $net = @() }',
    '@($pnp + $net) | Where-Object { $_ } | ForEach-Object { $_.ToUpper() } | Select-Object -Unique',
  ].join('; ');
  const r = await runProcess('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', fastCmd], {
    cwd: process.cwd(),
    timeoutMs: 10000,
    useInterop: !isWin,
  });

  if (r.error === 'vsock_failed') {
    return { ports: [], error: 'vsock_failed' };
  }
  if (r.exitCode !== 0 && !r.stdout) {
    return { ports: [], error: r.error || 'enumerate_failed' };
  }

  const ports = r.stdout
    .split(/\r?\n/)
    .map((s) => s.trim().toUpperCase())
    .filter((s) => /^COM\d+$/.test(s))
    .sort((a, b) => parseInt(a.replace('COM', ''), 10) - parseInt(b.replace('COM', ''), 10));

  return { ports: Array.from(new Set(ports)), error: '' };
}

export interface SerialReadOptions {
  port: string
  baud: number
  durationMs: number
  stopOn?: string
  /** 打开串口后拉 DTR 脉冲复位（RESET 接 DTR 的开发板） */
  dtrReset?: boolean
  /** Cooperative cancellation signal. */
  signal?: AbortSignal
}

export interface SerialReadResult {
  output: string
  timedOut: boolean
  stoppedOnKeyword: boolean
  error: string
}

interface ReadState {
  accumulated: string;
  stoppedOnKeyword: boolean;
  timedOut: boolean;
  execError: string;
}

function processSerialChunk(state: ReadState, chunk: Uint8Array, decoder: InstanceType<typeof TextDecoder>, stopOn: string | undefined): boolean {
  if (chunk.length === 0) {
    return false;
  }
  state.accumulated += decoder.decode(chunk, { stream: true });
  if (stopOn && state.accumulated.includes(stopOn)) {
    state.stoppedOnKeyword = true;
    return true;
  }
  return false;
}

async function readSerialLoop(
  port: string,
  controller: AbortController,
  stopOn: string | undefined,
): Promise<ReadState> {
  const state: ReadState = { accumulated: '', stoppedOnKeyword: false, timedOut: false, execError: '' };
  let child: ReturnType<typeof spawn> | null = null;
  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;

  try {
    child = spawn(['cat', port], {
      stdout: 'pipe',
      stderr: 'pipe',
      signal: controller.signal,
    });

    const decoder = new TextDecoder();
    reader = (child.stdout as ReadableStream<Uint8Array>).getReader();

    while (true) {
      const chunk = await Promise.race([
        reader.read().then((r) => r.done ? null : r.value),
        child.exited.then(() => null),
      ]);

      if (chunk === null) {
        break;
      }

      if (processSerialChunk(state, chunk, decoder, stopOn)) {
        break;
      }

      if (controller.signal.aborted) {
        break;
      }
    }
  } catch (err: unknown) {
    state.timedOut = isAbortError(err) || controller.signal.aborted;
    if (!state.timedOut) {
      state.execError = errMsg(err);
    }
  } finally {
    if (reader) {
      try {
        await reader.cancel();
      } catch { /* ignore */ }
    }
    if (child) {
      try {
        child.kill();
      } catch { /* ignore */ }
      try {
        await child.exited;
      } catch { /* ignore */ }
    }
  }

  return state;
}

export async function readSerial(opts: SerialReadOptions): Promise<SerialReadResult> {
  const { port, baud, durationMs, stopOn } = opts;

  // 端口分层校验：白名单只约束"自动检测"的形态；显式传入的端口以"存在的 /dev 设备节点"为准——
  // 板载 UART（/dev/ttyS0、ttyO0、ttyPS0、ttyFIQ0、rfcomm0 等）不在检测白名单，但同样是合法
  // 采集目标。此前"读取白名单=检测白名单"把这类端口误拒（功能回归）
  const normalizedPort = /^com\d+$/i.test(port.trim()) ? port.trim().toUpperCase() : port.trim();
  const isWindowsCom = /^COM\d+$/.test(normalizedPort);
  const devName = normalizedPort.startsWith('/dev/') ? normalizedPort.slice('/dev/'.length) : '';
  const isUnixSerial = devName !== ''
    && (SERIAL_PATTERNS_LINUX.some((re) => re.test(devName)) || SERIAL_PATTERNS_MAC.some((re) => re.test(devName)));
  if (!isWindowsCom && !isUnixSerial) {
    // 非白名单形态：接受真实存在的 /dev/tty* 节点（板载 UART），其余拒绝并给出可操作示例
    if (!normalizedPort.startsWith('/dev/') || !fs.existsSync(normalizedPort)) {
      return {
        output: '',
        timedOut: false,
        stoppedOnKeyword: false,
        error: 'invalid_port（端口形态非法。示例: COM7、/dev/ttyUSB0；板载 UART 可传实际存在的 /dev/ttyS0 等节点）',
      };
    }
  }

  if (isWindowsCom) {
    return readSerialViaInterop({ ...opts, port: normalizedPort });
  }

  if (!fs.existsSync(port)) {
    return { output: '', timedOut: false, stoppedOnKeyword: false, error: 'port_not_found' };
  }
  if (!canAccess(port)) {
    return { output: '', timedOut: false, stoppedOnKeyword: false, error: 'permission_denied' };
  }

  const sttyResult = await shell`stty -F ${port} ${String(baud)} raw -echo -echoe -echok -echoctl -echoke`;
  if (sttyResult.exitCode !== 0) {
    const stderr = sttyResult.stderr;
    return {
      output: '',
      timedOut: false,
      stoppedOnKeyword: false,
      error: stderr.includes('Input/output error') ? 'port_io_error' : 'port_config_failed',
    };
  }

  const controller = new AbortController();
  const onCallerAbort = () => controller.abort();
  if (opts.signal?.aborted) {
    return { output: '', timedOut: false, stoppedOnKeyword: false, error: 'aborted' };
  }
  opts.signal?.addEventListener('abort', onCallerAbort, { once: true });
  const timer = setTimeout(() => controller.abort(), durationMs + 2000);

  let state: ReadState;
  try {
    state = await readSerialLoop(port, controller, stopOn);
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener('abort', onCallerAbort);
  }

  let stoppedOnKeyword = state.stoppedOnKeyword;
  if (stopOn && state.accumulated.includes(stopOn) && !stoppedOnKeyword) {
    stoppedOnKeyword = true;
  }

  return {
    output: cleanCrLf(state.accumulated).trim(),
    timedOut: opts.signal?.aborted ? false : state.timedOut,
    stoppedOnKeyword,
    error: opts.signal?.aborted ? 'aborted' : state.execError,
  };
}

function buildPsScript(comNum: string, baud: number, durationSec: number, stopOn: string | undefined, dtrReset: boolean | undefined): string {
  const stopLine = stopOn
    ? `if ($buf.Contains('${stopOn.replace(/'/g, "''")}')) { break }`
    : '';

  return [
    `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8`,
    `$port = $null`,
    `try {`,
    `  $port = New-Object System.IO.Ports.SerialPort 'COM${comNum}',${baud},None,8,One`,
    `  $port.ReadTimeout = 500; $port.WriteTimeout = 500`,
    `  $port.Open()`,
    dtrReset
      ? `  $port.DtrEnable = $false; Start-Sleep -Milliseconds 100; $port.DtrEnable = $true`
      : `  $false | Out-Null`,
    `  $start = Get-Date`,
    `  $buf = ""`,
    `  while ((Get-Date).Subtract($start).TotalSeconds -lt ${durationSec}) {`,
    `    if ($port.BytesToRead -gt 0) {`,
    `      $buf += $port.ReadExisting()`,
    `      ${stopLine}`,
    `    }`,
    `    Start-Sleep -Milliseconds 50`,
    `  }`,
    `  Write-Output $buf`,
    `} catch {`,
    `  Write-Output "ERROR: $_"`,
    `} finally {`,
    `  if ($port) { try { $port.Close() } catch { } }`,
    `}`,
  ].join('\n');
}

async function readSerialViaInterop(opts: SerialReadOptions): Promise<SerialReadResult> {
  const { port, baud, durationMs, stopOn, dtrReset, signal } = opts;
  const comNum = port.replace(/^COM/, '');
  const durationSec = Math.ceil(durationMs / 1000);
  const psScript = buildPsScript(comNum, baud, durationSec, stopOn, dtrReset);

  const r = await runProcess(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', psScript],
    {
      cwd: process.cwd(),
      timeoutMs: durationMs + 10000,
      useInterop: true,
      signal,
    },
  );

  if (r.error === 'aborted') {
    return { output: '', timedOut: false, stoppedOnKeyword: false, error: 'aborted' };
  }
  if (r.error === 'vsock_failed') {
    return { output: '', timedOut: false, stoppedOnKeyword: false, error: 'vsock_failed' };
  }

  let output = r.stdout.trim();
  let error = '';
  let stoppedOnKeyword = false;

  if (output.startsWith('ERROR:')) {
    error = output;
    output = '';
  } else if (stopOn && output.includes(stopOn)) {
    stoppedOnKeyword = true;
  }

  return {
    output: cleanCrLf(output).trim(),
    timedOut: r.error === 'timeout',
    stoppedOnKeyword,
    error,
  };
}
