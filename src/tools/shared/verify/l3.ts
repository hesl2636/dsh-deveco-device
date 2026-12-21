import type { Check } from '../contract-engine';
import { isWSL } from '../platform';
import { spawnAndWait } from '../proc';
import { detectSerialPortsInfo, detectWindowsComPorts, checkSerialPermission } from '../serial';
import { findJLinkToolset, describeJLinkMode } from '../jlink';
import { loadTaskContext, type TaskContextParseResult } from '../task-context';

async function runHdcCmd(
  cmd: string[],
  worktree: string,
  timeoutMs = 10000,
): Promise<{ stdout: string; exitCode: number } | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const r = await spawnAndWait(cmd, {
      cwd: worktree,
      stdout: 'pipe',
      stderr: 'pipe',
      signal: controller.signal,
    });
    return { stdout: r.stdout, exitCode: r.exitCode };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// L3 集成验证（L2 standard）：设备连接、启动状态、服务运行——走 hdc
async function verifyL3Hdc(worktree: string): Promise<Check[]> {
  const checks: Check[] = [];

  // 设备连接
  const devResult = await runHdcCmd(['hdc', 'list', 'targets'], worktree);
  if (!devResult) {
    checks.push({ name: 'hdc 设备连接', passed: false, detail: 'hdc 命令不可用', section: 'pre', severity: 'normal' });
    return checks;
  }
  const devices = devResult.stdout.split('\n').filter((l) => l && l !== '[Empty]');
  checks.push({
    name: 'hdc 设备连接',
    passed: devices.length > 0,
    detail: devices.length > 0 ? `已连接 ${devices.length} 台: ${devices.join(', ')}` : '无设备连接',
    section: 'pre',
    severity: 'normal',
  });

  // 系统参数可读
  const paramResult = await runHdcCmd(['hdc', 'shell', 'param', 'get', 'const.ohos.releasetype'], worktree);
  if (paramResult) {
    const out = paramResult.stdout.trim();
    const paramFailed = /fail!.*errNum/i.test(out);
    checks.push({
      name: '系统参数可读',
      passed: paramResult.exitCode === 0 && !paramFailed,
      detail: paramResult.exitCode === 0 && !paramFailed ? `releasetype=${out}` : `参数读取失败: ${out}`,
      section: 'pre',
      severity: 'normal',
    });
  } else {
    checks.push({ name: '系统参数可读', passed: false, detail: 'hdc 不可用', section: 'pre', severity: 'normal' });
  }

  // init 进程运行
  const initResult = await runHdcCmd(['hdc', 'shell', 'pidof', 'init'], worktree);
  if (initResult) {
    const pid = initResult.stdout.trim();
    checks.push({
      name: 'init 进程运行',
      passed: !!pid,
      detail: pid ? `init pid=${pid}` : 'init 未运行',
      section: 'pre',
      severity: 'normal',
    });
  } else {
    checks.push({ name: 'init 进程运行', passed: false, detail: 'hdc 不可用', section: 'pre', severity: 'normal' });
  }

  return checks;
}

// L3 集成验证（L0 mini / L1 small）：设备调试通道检查——走串口/JLink
// L0/L1 设备无 hdc，集成验证聚焦"设备连接 + 调试通道可用 + log_source 一致性"。
// 启动状态验证由 oh_l0_logs 采集后判断（L3 不重复采集，保持轻量）。
async function verifyL3Serial(worktree: string, tc: TaskContextParseResult): Promise<Check[]> {
  const checks: Check[] = [];
  const wsl = isWSL();

  // 1. 串口设备检测
  let serialPort: string | undefined;
  if (wsl) {
    const com = await detectWindowsComPorts();
    if (com.error === 'vsock_failed') {
      checks.push({ name: '串口设备', passed: false, detail: 'WSL vsock 互操作不可用，无法枚举 Windows COM 口', section: 'pre', severity: 'normal' });
    } else if (com.ports.length > 0) {
      serialPort = com.ports[0];
      checks.push({ name: '串口设备', passed: true, detail: `检测到 ${com.ports.length} 个 COM 口: ${com.ports.join(', ')}`, section: 'pre', severity: 'normal' });
    } else {
      checks.push({ name: '串口设备', passed: false, detail: '未检测到 Windows COM 口', section: 'pre', severity: 'normal' });
    }
  } else {
    const ports = detectSerialPortsInfo().filter((p) => !p.isJLinkCDC);
    if (ports.length > 0) {
      serialPort = ports[0].path;
      checks.push({ name: '串口设备', passed: true, detail: `检测到 ${ports.length} 个串口: ${ports.map((p) => p.path).join(', ')}`, section: 'pre', severity: 'normal' });
    } else {
      checks.push({ name: '串口设备', passed: false, detail: '未检测到可用串口设备', section: 'pre', severity: 'normal' });
    }
  }

  // 2. 串口权限（仅 native Linux，WSL 串口在 Windows 侧不查本机权限）
  if (!wsl) {
    const perm = checkSerialPermission(serialPort);
    checks.push({ name: '串口权限', passed: perm.ok, detail: perm.ok ? 'OK' : perm.hint.split('\n')[0], section: 'pre', severity: 'normal' });
  }

  // 3. JLink 工具可用（L0 日志可能走 RTT，且复位依赖 JLink）
  const toolset = await findJLinkToolset();
  if (toolset.mode === 'missing') {
    checks.push({ name: 'JLink 工具', passed: false, detail: toolset.hint ?? '未找到可用 JLink（RTT 日志/复位不可用，串口日志仍可用）', section: 'pre', severity: 'normal' });
  } else {
    checks.push({ name: 'JLink 工具', passed: true, detail: `${describeJLinkMode(toolset.mode)}${toolset.jlinkExe ? '' : '（无 JLinkExe）'}`, section: 'pre', severity: 'normal' });
  }

  // 4. TaskContext log_source 与可用通道一致性
  const logSource = tc.fields.log_source;
  if (logSource) {
    let consistent = true;
    let detail = `log_source=${logSource}`;
    if (logSource === 'serial' && !serialPort) {
      consistent = false;
      detail += '，但未检测到串口';
    } else if (logSource === 'rtt' && toolset.mode === 'missing') {
      consistent = false;
      detail += '，但 JLink 不可用';
    }
    checks.push({ name: '日志源一致性', passed: consistent, detail, section: 'pre', severity: 'normal' });
  }

  return checks;
}

/**
 * L3 集成验证：按 TaskContext system_level 分流。
 * - L0/L1（mini/small）：无 hdc，走串口/JLink 检查设备调试通道
 * - L2（standard）/缺省：走 hdc 检查设备连接、启动状态、服务运行
 *
 * systemLevel 由调用方（verify/index.ts）传入或此处从 TaskContext 读取；
 * 缺省 L2 走 hdc。
 */
export async function verifyL3(args: unknown, worktree: string, systemLevel?: string): Promise<Check[]> {
  const { result: tc } = loadTaskContext(worktree);
  const level = systemLevel ?? tc.fields.system_level ?? 'L2';
  if (level === 'L0' || level === 'L1') {
    return verifyL3Serial(worktree, tc);
  }
  return verifyL3Hdc(worktree);
}
