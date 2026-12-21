import fs from 'fs';
import path from 'path';
import {
  isWSL,
  findLinuxExe,
  makeTempFile,
  cleanCrLf,
  runProcess,
  isVsockError,
  vsockFailureHint,
  VSOCK_RETRY_COUNT,
  VSOCK_RETRY_DELAY,
  type ExecResult,
} from './platform';
import { spawn, sleep, streamToText, errMsg } from './proc';

// SEGGER JLink Windows 安装路径候选（兼容 Windows 原生盘符与 WSL /mnt/<盘> 挂载）
const SEGGER_BASE_DIRS = process.platform === 'win32'
  ? [
      'C:\\Program Files\\SEGGER',
      'C:\\Program Files (x86)\\SEGGER',
      'D:\\Program Files\\SEGGER',
    ]
  : [
      '/mnt/c/Program Files/SEGGER',
      '/mnt/c/Program Files (x86)/SEGGER',
      '/mnt/d/Program Files/SEGGER',
    ];

function compareJLinkVersion(a: string, b: string): number {
  const va = a.replace('JLink_V', '');
  const vb = b.replace('JLink_V', '');
  const na = parseInt(va, 10);
  const nb = parseInt(vb, 10);
  if (nb !== na) {
    return nb - na;
  }
  return vb.localeCompare(va);
}

function buildWinJlinkCandidates(): string[] {
  const candidates: string[] = [];
  for (const base of SEGGER_BASE_DIRS) {
    if (!fs.existsSync(base)) {
      continue;
    }
    try {
      const entries = fs.readdirSync(base)
        .filter((e) => e.startsWith('JLink_V'))
        .sort(compareJLinkVersion);
      for (const entry of entries) {
        candidates.push(path.join(base, entry));
      }
    } catch { /* ignore */ }
    candidates.push(path.join(base, 'JLink'));
  }
  return candidates;
}

let _winJlinkCandidates: string[] | null = null;

function getWinJlinkCandidates(): string[] {
  if (_winJlinkCandidates === null) {
    _winJlinkCandidates = buildWinJlinkCandidates();
  }
  return _winJlinkCandidates;
}

function findWindowsJLinkDir(): string | null {
  const envHome = process.env.JLINK_HOME;
  if (envHome && fs.existsSync(envHome)) {
    return envHome;
  }
  for (const c of getWinJlinkCandidates()) {
    if (fs.existsSync(c)) {
      return c;
    }
  }
  return null;
}

function findWindowsExe(name: string): string | null {
  const dir = findWindowsJLinkDir();
  if (!dir) {
    return null;
  }
  const exe = path.join(dir, name);
  return fs.existsSync(exe) ? exe : null;
}

export type JLinkMode = 'native-usb' | 'native' | 'interop' | 'missing';

export interface JLinkToolset {
  jlinkExe: string | null
  rttLoggerExe: string | null
  /** JLinkRTTClient（停机序列读端；Windows interop 与原生 Linux 各自探测） */
  rttClientExe: string | null
  useWslExec: boolean
  usbAttached: boolean
  nativeJlink: boolean
  mode: JLinkMode
  hint?: string
}

const JLINK_MODE_DESC: Record<JLinkMode, string> = {
  'native-usb': 'WSL 原生 JLink（USB 透传，零 vsock）',
  'native': '原生 Linux 环境（USB 直连）',
  'interop': 'Windows JLink（vsock interop）',
  'missing': '未找到可用 JLink 工具',
};

export function describeJLinkMode(mode: JLinkMode): string {
  return JLINK_MODE_DESC[mode] ?? mode;
}

export interface JLinkUsbStatus {
  ok: boolean
  deviceCount: number
  deviceList: string[]
}

function readUsbDeviceInfo(devDir: string): string | null {
  try {
    const vid = fs.readFileSync(path.join(devDir, 'idVendor'), 'utf-8').trim().toLowerCase();
    if (vid !== '1366') {
      return null;
    }
    const pid = fs.readFileSync(path.join(devDir, 'idProduct'), 'utf-8').trim().toLowerCase();
    let prod = '';
    try {
      prod = fs.readFileSync(path.join(devDir, 'product'), 'utf-8').trim();
    } catch { /* ignore */ }
    return `VID:${vid} PID:${pid}${prod ? ' ' + prod : ''}`;
  } catch {
    return null;
  }
}

export function detectJLinkUsb(): JLinkUsbStatus {
  const deviceList: string[] = [];
  const busDir = '/sys/bus/usb/devices';
  try {
    if (!fs.existsSync(busDir)) {
      return { ok: false, deviceCount: 0, deviceList };
    }
    for (const e of fs.readdirSync(busDir)) {
      const info = readUsbDeviceInfo(path.join(busDir, e));
      if (info) {
        deviceList.push(info);
      }
    }
  } catch {
    /* ignore */
  }
  return { ok: deviceList.length > 0, deviceCount: deviceList.length, deviceList };
}

/** JLink 会话连接参数（SWD/4MHz 为当前支持板的统一取值；改此处即改全部会话） */
const JLINK_IF = 'SWD';
const JLINK_SPEED = '4000';
const JLINK_SPEED_NUM = 4000;  // JLINK_SPEED 的数值形式，供 speed 参数默认值与命令拼接复用

function buildWslToolset(usb: JLinkUsbStatus, nativeJlink: string | null, nativeLogger: string | null): JLinkToolset {
  const winJlink = findWindowsExe('JLink.exe');
  const winLogger = findWindowsExe('JLinkRTTLogger.exe');
  const winClient = findWindowsExe('JLinkRTTClient.exe');

  if (usb.ok) {
    if (nativeJlink || nativeLogger) {
      return { jlinkExe: nativeJlink, rttLoggerExe: nativeLogger, rttClientExe: null, useWslExec: false, usbAttached: true, nativeJlink: true, mode: 'native-usb' };
    }
    return { jlinkExe: null, rttLoggerExe: null, rttClientExe: null, useWslExec: false, usbAttached: true, nativeJlink: false, mode: 'missing', hint: '检测到 USB 设备但未安装 JLink，请在 Windows 侧安装 SEGGER JLink。' };
  }

  if (winJlink || winLogger) {
    return {
      jlinkExe: winJlink, rttLoggerExe: winLogger, rttClientExe: winClient, useWslExec: true,
      usbAttached: false, nativeJlink: !!(nativeJlink || nativeLogger), mode: 'interop',
    };
  }
  return {
    jlinkExe: null, rttLoggerExe: null, rttClientExe: null, useWslExec: false,
    usbAttached: false, nativeJlink: !!(nativeJlink || nativeLogger), mode: 'missing',
    hint: '未找到可用的 JLink，请在 Windows 侧安装 SEGGER JLink。',
  };
}

export async function findJLinkToolset(): Promise<JLinkToolset> {
  if (process.platform === 'win32') {
    const winJlink = findWindowsExe('JLink.exe') ?? await findLinuxExe(['JLink.exe', 'JLink']);
    const winLogger = findWindowsExe('JLinkRTTLogger.exe') ?? await findLinuxExe(['JLinkRTTLogger.exe', 'JLinkRTTLogger']);
    const winClient = findWindowsExe('JLinkRTTClient.exe') ?? await findLinuxExe(['JLinkRTTClient.exe', 'JLinkRTTClient']);
    if (winJlink || winLogger) {
      return {
        jlinkExe: winJlink,
        rttLoggerExe: winLogger,
        rttClientExe: winClient,
        useWslExec: false,
        usbAttached: true,
        nativeJlink: true,
        mode: 'native',
      };
    }
    return {
      jlinkExe: null,
      rttLoggerExe: null,
      rttClientExe: null,
      useWslExec: false,
      usbAttached: false,
      nativeJlink: false,
      mode: 'missing',
      hint: '未找到 Windows 侧 SEGGER J-Link（可安装 SEGGER J-Link 或设置环境变量 JLINK_HOME 指向安装目录）。',
    };
  }

  const wsl = isWSL();
  const nativeJlink = await findLinuxExe(['JLinkExe', 'JLink']);
  const nativeLogger = await findLinuxExe(['JLinkRTTLogger']);
  const nativeClient = await findLinuxExe(['JLinkRTTClient']);
  const usb = detectJLinkUsb();

  if (wsl) {
    return buildWslToolset(usb, nativeJlink, nativeLogger);
  }

  if (nativeJlink || nativeLogger) {
    return {
      jlinkExe: nativeJlink, rttLoggerExe: nativeLogger, rttClientExe: nativeClient, useWslExec: false,
      usbAttached: usb.ok, nativeJlink: true, mode: 'native',
    };
  }
  return {
    jlinkExe: null, rttLoggerExe: null, rttClientExe: null, useWslExec: false,
    usbAttached: usb.ok, nativeJlink: false, mode: 'missing',
    hint: '需要 JLinkRTTLogger 或 JLinkExe\n请确认 SEGGER JLink 已安装并加入 PATH',
  };
}

async function spawnManaged(
  exe: string,
  args: string[],
  opts: { cwd: string, useInterop: boolean, signal: AbortSignal },
): Promise<{ proc: ReturnType<typeof spawn> | null, error: string }> {
  const maxAttempts = opts.useInterop ? VSOCK_RETRY_COUNT : 1;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      const proc = spawn([exe, ...args], {
        cwd: opts.cwd,
        stdout: 'pipe',
        stderr: 'pipe',
        signal: opts.signal,
      });
      return { proc, error: '' };
    } catch (err: unknown) {
      if (isVsockError(err) && attempt < maxAttempts - 1) {
        await sleep(VSOCK_RETRY_DELAY);
        continue;
      }
      return { proc: null, error: isVsockError(err) ? 'vsock_failed' : errMsg(err) };
    }
  }
  return { proc: null, error: 'vsock_failed' };
}

export async function runJLinkCommands(
  jlinkExe: string,
  commands: string,
  worktree: string,
  timeoutMs: number,
  useInterop: boolean,
): Promise<ExecResult> {
  return runProcess(jlinkExe, ['-NoGUI', '1'], {
    cwd: worktree,
    stdin: commands,
    timeoutMs,
    useInterop,
  });
}

export async function resetDevice(
  jlinkExe: string,
  devName: string,
  worktree: string,
  useInterop: boolean,
  ifName: string = JLINK_IF,
  speed: number = JLINK_SPEED_NUM,
): Promise<ExecResult> {
  const commands = [
    `device ${devName}`,
    `si ${ifName}`,
    `speed ${speed}`,
    `jtagconf -1,-1`,
    `connect`,
    `RSetType 2`, // 硬件 reset pin（比 AIRCR 软复位更干净，重置 CPU + 外设）
    `r`, // 执行 reset 并 halt CPU
    `sleep 300`, // 等设备稳定
    `exit`,
  ].join('\n');
  return runJLinkCommands(jlinkExe, commands, worktree, 15000, useInterop);
}

function isDirSync(p: string): boolean {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function collectElfCandidates(worktree: string): string[] {
  const candidates: string[] = [];
  const outRoot = path.join(worktree, 'out');
  const addIf = (p: string) => {
    if (fs.existsSync(p)) {
      candidates.push(p);
    }
  };
  addIf(path.join(outRoot, 'OHOS_Image'));
  let prods: string[] = [];
  try {
    prods = fs.readdirSync(outRoot);
  } catch {
    /* ignore */
  }
  for (const prod of prods) {
    const prodDir = path.join(outRoot, prod);
    if (!isDirSync(prodDir)) {
      continue;
    }
    addIf(path.join(prodDir, 'OHOS_Image'));
    let subs: string[] = [];
    try {
      subs = fs.readdirSync(prodDir);
    } catch {
      /* ignore */
    }
    for (const s of subs) {
      addIf(path.join(prodDir, s, 'OHOS_Image'));
    }
  }
  return candidates;
}

async function scanElfForRtt(elf: string, worktree: string, nmTool = 'arm-none-eabi-nm'): Promise<string | null> {
  try {
    const proc = spawn([nmTool, '-n', elf], {
      cwd: worktree,
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const stdout = await streamToText(proc.stdout);
    const exitCode = await proc.exited;
    if (exitCode === 0) {
      const m = stdout.match(/^([0-9a-f]+)\s+[bBdD]\s+_SEGGER_RTT\s*$/m);
      if (m) {
        return '0x' + m[1];
      }
    }
  } catch {
    /* ignore */
  }
  return null;
}

export async function detectRttAddressFromElf(worktree: string, toolchainPrefix?: string): Promise<string | null> {
  // 工具链前缀（如 arm-none-eabi- / riscv64-unknown-elf-）从 TaskContext.toolchain 推导；
  // 缺省 arm-none-eabi-nm（ARM 兼容）；RISC-V 芯片需传入正确前缀
  const nmTool = toolchainPrefix ? `${toolchainPrefix}nm` : 'arm-none-eabi-nm';
  const candidates = collectElfCandidates(worktree);
  for (const elf of candidates) {
    const addr = await scanElfForRtt(elf, worktree, nmTool);
    if (addr) {
      return addr;
    }
  }
  return null;
}

export interface RttParseResult {
  text: string
  stats: {
    pBuffer: number
    sizeOfBuffer: number
    wrOff: number
    rdOff: number
    dataBytes: number
    bufferFull: boolean
    dataLossSuspected: boolean
  }
}

function extractRttBuffer(fullBuf: Buffer, wrOff: number, rdOff: number): { data: Buffer; bufferFull: boolean } | null {
  if (wrOff === rdOff) {
    const hasContent = fullBuf.some((b) => b !== 0);
    if (hasContent) {
      return { data: fullBuf, bufferFull: true };
    }
    return null;
  }
  if (wrOff > rdOff) {
    const tailHasData = fullBuf.subarray(wrOff).some((b) => b !== 0);
    if (tailHasData && rdOff === 0) {
      return { data: Buffer.concat([fullBuf.subarray(wrOff), fullBuf.subarray(0, wrOff)]), bufferFull: true };
    }
    return { data: fullBuf.subarray(rdOff, wrOff), bufferFull: false };
  }
  return { data: Buffer.concat([fullBuf.subarray(rdOff), fullBuf.subarray(0, wrOff)]), bufferFull: true };
}

function cleanRttText(data: Buffer): string {
  let text = data.toString('utf-8');
  const cut = text.indexOf('\x00');
  if (cut >= 0) {
    const afterNull = text.slice(cut).replace(/^\x00+/, '');
    if (afterNull.length > 0) {
      text = text.slice(0, cut) + afterNull;
    } else {
      text = text.slice(0, cut);
    }
  }
  return text;
}

export function parseRttFromRamDump(
  ramData: Buffer,
  ramBase: number = 0x20000000,
): RttParseResult | null {
  const sig = Buffer.from('SEGGER RTT', 'ascii');
  const sigOffset = ramData.indexOf(sig);
  if (sigOffset === -1) {
    return null;
  }

  const upOff = sigOffset + 24;
  if (upOff + 24 > ramData.length) {
    return null;
  }

  const pBuffer = ramData.readUInt32LE(upOff + 4);
  const sizeOfBuffer = ramData.readUInt32LE(upOff + 8);
  const wrOff = ramData.readUInt32LE(upOff + 12);
  const rdOff = ramData.readUInt32LE(upOff + 16);

  const bufOff = pBuffer - ramBase;
  if (bufOff < 0 || bufOff >= ramData.length) {
    return null;
  }

  const bufEnd = Math.min(bufOff + sizeOfBuffer, ramData.length);
  const fullBuf = ramData.subarray(bufOff, bufEnd);

  const extracted = extractRttBuffer(fullBuf, wrOff, rdOff);
  if (!extracted) {
    return null;
  }
  const { data, bufferFull } = extracted;

  const text = cleanRttText(data);

  const dataBytes = Buffer.byteLength(text, 'utf-8');
  const dataLossSuspected = bufferFull && dataBytes >= sizeOfBuffer * 0.9;

  return {
    text,
    stats: {
      pBuffer,
      sizeOfBuffer,
      wrOff,
      rdOff,
      dataBytes,
      bufferFull,
      dataLossSuspected,
    },
  };
}

export interface RttLoggerOptions {
  rttLoggerExe: string
  devName: string
  rttAddress?: string | null
  rttChannel: number
  durationMs: number
  stopOn?: string
  worktree: string
  useInterop: boolean
  /** 调试接口（SWD/JTAG），缺省 JLINK_IF */
  ifName?: string
  /** JLink 速率 kHz，缺省 JLINK_SPEED */
  speed?: number
}

export interface RttLoggerResult {
  output: string
  stoppedOnKeyword: boolean
  error: string
  stderr: string
}

function readLogFile(tmpLogFile: string): string {
  if (!fs.existsSync(tmpLogFile)) {
    return '';
  }
  try {
    const content = fs.readFileSync(tmpLogFile, 'utf-8');
    if (content && content.trim().length > 0) {
      return content.trim();
    }
  } catch {
    /* ignore */
  }
  return '';
}

async function monitorStopOn(
  proc: ReturnType<typeof spawn>,
  tmpLogFile: string,
  stopOn: string | undefined,
  durationMs: number,
): Promise<{ stoppedOnKeyword: boolean; stdout: string; stderr: string }> {
  const startTime = Date.now();
  let stoppedOnKeyword = false;

  while (Date.now() - startTime < durationMs + 2000) {
    await sleep(500);
    const content = readLogFile(tmpLogFile);
    if (stopOn && content && content.includes(stopOn)) {
      stoppedOnKeyword = true;
      break;
    }
    try {
      const result = await Promise.race([
        proc.exited,
        new Promise<{ exitCode: number }>((r) => setTimeout(() => r({ exitCode: -999 }), 100)),
      ]);
      const exitCode = typeof result === 'number' ? result : result.exitCode;
      // 进程已退出（无论退出码）即停止轮询——退出后日志文件不再增长，继续轮询只是空转
      if (exitCode !== -999) {
        break;
      }
    } catch {
      /* still running */
    }
  }

  try {
    proc.kill();
  } catch { /* ignore */ }

  let stdout = '';
  let stderr = '';
  try {
    stdout = cleanCrLf(await streamToText(proc.stdout)).trim();
    stderr = cleanCrLf(await streamToText(proc.stderr)).trim();
  } catch { /* ignore */ }

  return { stoppedOnKeyword, stdout, stderr };
}

export async function captureRttViaLogger(opts: RttLoggerOptions): Promise<RttLoggerResult> {
  const { rttLoggerExe, devName, rttAddress, rttChannel, durationMs, stopOn, worktree, useInterop } = opts;

  const { linuxPath: tmpLogFile, winPath: outputFile } = makeTempFile(
    worktree, 'rtt_out', 'log', useInterop,
  );
  fs.writeFileSync(tmpLogFile, '');

  const cmdArgs: string[] = [
    '-Device', devName,
    '-If', opts.ifName ?? JLINK_IF,
    '-Speed', String(opts.speed ?? JLINK_SPEED_NUM),
  ];
  if (rttAddress) {
    cmdArgs.push('-RTTAddress', rttAddress);
  }
  cmdArgs.push('-RTTChannel', String(rttChannel));
  cmdArgs.push(outputFile);

  let result: ExecResult;
  let stoppedOnKeyword = false;

  if (stopOn) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), durationMs + 5000);

    const spawnResult = await spawnManaged(rttLoggerExe, cmdArgs, { cwd: worktree, useInterop, signal: controller.signal });
    if (!spawnResult.proc) {
      clearTimeout(timer);
      cleanupFile(tmpLogFile);
      return { output: '', stoppedOnKeyword: false, error: spawnResult.error, stderr: '' };
    }

    const monResult = await monitorStopOn(spawnResult.proc, tmpLogFile, stopOn, durationMs);
    stoppedOnKeyword = monResult.stoppedOnKeyword;
    clearTimeout(timer);
    result = { stdout: monResult.stdout, stderr: monResult.stderr, exitCode: -1, error: '' };
  } else {
    result = await runProcess(rttLoggerExe, cmdArgs, {
      cwd: worktree,
      timeoutMs: durationMs + 5000,
      useInterop,
    });
  }

  const output = readLogFile(tmpLogFile);
  cleanupFile(tmpLogFile);

  return {
    output,
    stoppedOnKeyword,
    error: output ? '' : (result.error || 'no_data'),
    stderr: result.stderr,
  };
}

/** RTT 停机序列采集（resetBefore 的确定性实现）。
 *  结构（HC32L190 7/7 镜像板级验证，2026-10-27）：
 *    JLinkExe 单进程独占探针：connect → sleep(attach) → r(复位+停机) → g(起跑) → sleep(采集) → q
 *    JLinkRTTClient 纯 TCP(19021) 读端：attach 窗口内挂上（停机状态挂载，零竞态）
 *  保证：读端就位时目标冻结（g 是唯一发令枪）——不依赖"间隙输出 < 环容量"。
 *  落盘：按 bootMarker 截断清洁段（RTTClient 会收到复位前的残留流）。 */
export interface HaltSequenceOptions {
  jlinkExe: string
  /** RTTClient 可执行文件（来自 JLinkToolset.rttClientExe——探测归 toolset） */
  rttClientExe: string
  devName: string
  durationMs: number
  stopOn?: string
  worktree: string
  useInterop: boolean
  /** 读端挂载窗口（ms）：r 之前的 sleep，RTTClient 在此窗口内连上 19021 */
  attachWindowMs?: number
  /** 启动段标记（截断清洁段用）——板级第一条日志，由调用方传入 */
  bootMarker?: string
  /** 调试接口（SWD/JTAG），缺省 JLINK_IF */
  ifName?: string
  /** JLink 速率 kHz，缺省 JLINK_SPEED */
  speed?: number
}

export interface HaltSequenceResult {
  output: string
  rawOutput: string
  stoppedOnKeyword: boolean
  error: string
  stderr: string
}

export async function captureRttViaHaltSequence(opts: HaltSequenceOptions): Promise<HaltSequenceResult> {
  const { jlinkExe, rttClientExe, devName, durationMs, stopOn, worktree, useInterop, attachWindowMs = 4000, bootMarker = '' } = opts;

  const { linuxPath: cmdLinuxPath, winPath: cmdWinPath } = makeTempFile(
    worktree, 'rtt_halt', 'jlink', useInterop,
  );
  // 命令顺序（2026-10-27 活体实验验证）：connect → r → sleep(attach) → g
  //  r 在挂载窗口前——旧程序先被冻住（烧录残留不进流），客户端在停机窗口从容连接；
  //  此顺序下 95s 采集零断连（对比 sleep→r 顺序：复位掐断活跃 TCP 会话，重连成败看时序竞争）
  const commands = [
    `device ${devName}`,
    `si ${opts.ifName ?? JLINK_IF}`,
    `speed ${opts.speed ?? JLINK_SPEED_NUM}`,
    `connect`,
    'r',
    `sleep ${attachWindowMs}`,
    'g',
    `sleep ${durationMs}`,
    'q',
  ].join('\n');
  fs.writeFileSync(cmdLinuxPath, commands);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), attachWindowMs + durationMs + 15000);
  let stoppedOnKeyword = false;
  let jErr = '';
  let cErr = '';

  try {
    const jSpawn = await spawnManaged(jlinkExe, ['-CommandFile', cmdWinPath, '-NoGui', '1'], {
      cwd: worktree, useInterop, signal: controller.signal,
    });
    if (!jSpawn.proc) {
      return { output: '', rawOutput: '', stoppedOnKeyword: false, error: jSpawn.error, stderr: '' };
    }

    // 读端：pipe 流式读（串口 readSerialLoop 同构）——数据在宿主内存累积，
    // chunk 到达即判 stopOn（无轮询粒度、无中间文件、无 9P 路径问题）
    const cSpawn = await spawnManaged(rttClientExe, ['-RTTTelnetPort', '19021'], {
      cwd: worktree, useInterop, signal: controller.signal,
    });
    if (!cSpawn.proc) {
      controller.abort();
      return { output: '', rawOutput: '', stoppedOnKeyword: false, error: cSpawn.error, stderr: '' };
    }

    // 采集终点 = JLinkExe 进程退出（命令序列走完 q）或 stopOn 命中，二者先到；
    // 客户端流断（断连重连窗口/客户端退出）不是终点——目标仍在跑、环在积累，
    // 客户端会自动重连（Connection lost. Going to reconnect），期间数据由环兜底
    const collectPromise = accumulateStreamWithStopOn(cSpawn.proc, stopOn, attachWindowMs + durationMs + 5000)
      .catch(() => ({ text: '', stoppedOnKeyword: false, stderr: '' }));
    const jExit = jSpawn.proc.exited.catch(() => -1);
    const winner = await Promise.race([
      collectPromise.then((r) => ({ kind: 'collect' as const, r })),
      jExit.then((c) => ({ kind: 'jexit' as const, code: c })),
    ]);

    let text = '';
    if (winner.kind === 'collect') {
      text = winner.r.text;
      stoppedOnKeyword = winner.r.stoppedOnKeyword;
      cErr = winner.r.stderr;
    } else {
      // JLinkExe 先走（stopOn 未命中即采满时长）：drain 客户端流的剩余部分
      const rest = await drainStream(cSpawn.proc.stdout);
      text = (await collectPromise).text + rest;
      stoppedOnKeyword = stopOn ? text.includes(stopOn) : false;
      cErr = await drainStream(cSpawn.proc.stderr);
    }

    // 收尾（stopOn 命中即收工）：interop Windows 进程必须 taskkill /T（Bun kill 杀不到 Windows 侧，
    // 孤儿会占住探针与 19021，使后续采集全部 Connection refused）
    cErr = [cErr, await killInteropTree(() => cSpawn.proc?.kill(), rttClientExe)].filter(Boolean).join('\n');
    jErr = await killInteropTree(() => jSpawn.proc?.kill(), jlinkExe);

    const output = trimToLastBootSegment(text, bootMarker);
    return {
      output,
      rawOutput: text,
      stoppedOnKeyword,
      error: text.includes('Connection refused') || text.includes('already is an active connection')
        ? 'rtt_port_occupied（残留 JLink.exe 占用 19021/探针——taskkill /F /T /IM JLink.exe 后重试）'
        : output ? '' : (text ? 'boot_segment_empty' : 'no_data'),
      stderr: [jErr, cErr].filter(Boolean).join('\n'),
    };
  } finally {
    clearTimeout(timer);
    cleanupFile(cmdLinuxPath);
    // interop 模式下 makeTempFile 在 Windows 侧留有路径副本（C:\tmp\rtt_halt_*.jlink），一并清理，
    // 否则长期使用在 Windows 临时目录累积；非 interop 时 winPath 为空串，cleanupFile 内部容错
    cleanupFile(cmdWinPath);
  }
}

/** 流式累积子进程 stdout（串口 readSerialLoop 同构）：chunk 边到边判 stopOn，超时即止。
 *  ⚠ race 模式必须用 pending 队列：Promise.race 输掉的 reader.read() 已消费 chunk，
 *  丢弃其结果会静默吞数据（getReader 同一时刻只允许一个 pending read）——
 *  2026-10-27 实证：无队列时 500ms 到达的 chunk 被 race 吞掉。 */
async function accumulateStreamWithStopOn(
  proc: ReturnType<typeof spawn>,
  stopOn: string | undefined,
  durationMs: number,
): Promise<{ text: string; stoppedOnKeyword: boolean; stderr: string }> {
  const deadline = Date.now() + durationMs;
  let text = '';
  let stoppedOnKeyword = false;
  const stdout = proc.stdout;
  const decoder = new TextDecoder();

  if (stdout) {
    const reader = (stdout as ReadableStream<Uint8Array>).getReader();
    const pending: Array<Promise<{ done: boolean; value?: Uint8Array }>> = [];
    try {
      while (Date.now() < deadline) {
        if (pending.length === 0) {
          pending.push(reader.read());
        }
        const chunk = await Promise.race([
          pending[0],
          new Promise<undefined>((r) => setTimeout(() => r(undefined), 500)),
        ]);
        if (chunk === undefined) {
          continue; // 轮询超时窗口，回头检查 deadline（read 仍在 pending，不丢数据）
        }
        pending.shift();
        if (chunk.done) {
          break;
        }
        text += decoder.decode(chunk.value, { stream: true });
        if (stopOn && text.includes(stopOn)) {
          stoppedOnKeyword = true;
          break;
        }
        // 快败：RTTClient 被 19021 服务端拒绝（已有活跃连接 = 孤儿 JLink.exe 占用）。
        // 客户端不退出而是无限重试，若不中止将空转到 deadline（实测 267s 无数据）
        if (text.includes('Connection refused') || text.includes('already is an active connection')) {
          break;
        }
      }
    } catch { /* 流断开按已收内容处理 */ } finally {
      try { reader.releaseLock(); } catch { /* ignore */ }
    }
  }

  return { text, stoppedOnKeyword, stderr: await drainStream(proc.stderr) };
}

/**
 * 采集收尾：interop 下 Bun 的 kill/abort 只杀 WSL 包装进程、Windows 侧 exe 成孤儿
 * （实证：孤儿 JLink.exe 持续占用探针与 19021 端口，导致后续采集全部 Connection refused）。
 * 统一用 taskkill /F /T 按镜像名杀 Windows 进程树——本工作流同一时刻只有一个
 * JLinkExe 会话与一个 RTTClient，按名杀无误伤。drain 用短超时，不等已死进程的流。
 */
async function killInteropTree(bunKill: () => void, exePath: string): Promise<string> {
  // exePath 可能是 WSL 风格（/mnt/c/...）也可能来自 JLINK_HOME 的 Windows 风格（C:\...）：
  // POSIX basename 不按 '\' 切分，必须按双分隔符取镜像名；taskkill 不能以 /mnt/ 前缀为前提，
  // 否则 Windows 风格路径整段跳过 → 孤儿 JLink.exe 占住探针与 19021（复现本函数要防的故障）
  const name = exePath.split(/[\\/]/).pop() ?? '';
  let stderr = '';
  try { bunKill(); } catch { /* ignore */ }
  if (isWSL() && name) {
    try {
      const r = await runProcess('taskkill.exe', ['/F', '/T', '/IM', name], { cwd: process.cwd(), timeoutMs: 5000, useInterop: true });
      stderr = (r.stderr || '').trim();
      // "找不到进程" = 进程已自行退出，属正常收尾；其余失败（拒绝访问等）升级为可见错误
      if (r.exitCode !== 0 && !/(not found|找不到|not recognized)/i.test(stderr)) {
        stderr = `taskkill 失败（${name}）: ${stderr}`;
      }
    } catch { /* taskkill 不可用时靠 bunKill 兜底 */ }
  }
  return stderr;
}

/** 进程结束后冲刷流（kill 与 exit 之间的尾部数据）；短超时，不等已死进程。 */
async function drainStream(stream: ReadableStream<Uint8Array> | NodeJS.ReadableStream | null): Promise<string> {
  if (!stream) return '';
  try {
    return cleanCrLf(await Promise.race([
      streamToText(stream),
      new Promise<string>((r) => setTimeout(() => r(''), 300)),
    ])).trim();
  } catch {
    return '';
  }
}

/** 取最后一个启动段（bootMarker 起）——RTTClient 流里可能含复位前残留；无标记则原样返回。 */
function trimToLastBootSegment(raw: string, bootMarker: string): string {
  if (!bootMarker) return raw;
  const idx = raw.lastIndexOf(bootMarker);
  if (idx < 0) return raw;
  return raw.slice(idx);
}

export interface RamDumpOptions {
  jlinkExe: string
  devName: string
  ramBase: string
  ramSize: string
  worktree: string
  useInterop: boolean
  waitMs: number
  /** 调试接口（SWD/JTAG），缺省 JLINK_IF */
  ifName?: string
  /** JLink 速率 kHz，缺省 JLINK_SPEED */
  speed?: number
}

export interface RamDumpResult {
  ramData: Buffer | null
  stdout: string
  stderr: string
  error: string
}

export async function captureRamDump(opts: RamDumpOptions): Promise<RamDumpResult> {
  const { jlinkExe, devName, ramBase, ramSize, worktree, useInterop, waitMs } = opts;

  if (waitMs > 0) {
    await sleep(waitMs);
  }

  const { linuxPath: ramFileRead, winPath: ramFileWin } = makeTempFile(
    worktree, 'ramdump', 'bin', useInterop,
  );

  const jlinkCommands = [
    `device ${devName}`,
    `si ${opts.ifName ?? JLINK_IF}`,
    `speed ${opts.speed ?? JLINK_SPEED_NUM}`,
    `jtagconf -1,-1`,
    `connect`,
    `h`,
    `savebin ${ramFileWin} ${ramBase} ${ramSize}`,
    `exit`,
  ].join('\n');

  const result = await runJLinkCommands(jlinkExe, jlinkCommands, worktree, 30000, useInterop);

  try {
    if (fs.existsSync(ramFileRead)) {
      const ramData = fs.readFileSync(ramFileRead);
      cleanupFile(ramFileRead);
      return { ramData, stdout: result.stdout, stderr: result.stderr, error: result.error };
    }
  } catch {
    /* ignore */
  }

  cleanupFile(ramFileRead);
  return {
    ramData: null,
    stdout: result.stdout,
    stderr: result.stderr,
    error: result.error || 'ramdump_no_file',
  };
}

function cleanupFile(filePath: string): void {
  try { fs.unlinkSync(filePath) } catch { /* ignore */ }
}
