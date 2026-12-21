import { isWSL } from '../platform';
import { findJLinkToolset, detectJLinkUsb, describeJLinkMode, detectRttAddressFromElf } from '../jlink';
import { detectSerialPortsInfo, detectWindowsComPorts, checkSerialPermission } from '../serial';

const JLINK_MODE = {
  NATIVE: 'native',
  MISSING: 'missing',
} as const;

function diagJLink(
  toolset: Awaited<ReturnType<typeof findJLinkToolset>>,
  lines: string[],
  details: Record<string, unknown>,
): void {
  details.jlinkMode = toolset.mode;
  details.useWslExec = toolset.useWslExec;
  details.usbAttached = toolset.usbAttached;
  lines.push(`JLink 模式: ${toolset.mode} — ${describeJLinkMode(toolset.mode)}`);
  if (toolset.jlinkExe) {
    lines.push(`JLinkExe: ${toolset.jlinkExe}`);
  }
  if (toolset.rttLoggerExe) {
    lines.push(`RTT Logger: ${toolset.rttLoggerExe}`);
  }
  const usb = detectJLinkUsb();
  details.usbDevices = usb.deviceList;
  if (usb.ok) {
    lines.push(`JLink USB: ${usb.deviceCount} 个 SEGGER 设备（${usb.deviceList.join(', ')}）`);
  } else if (toolset.mode === JLINK_MODE.NATIVE) {
    lines.push('JLink USB: 未检测到 SEGGER 设备——请确认 JLink 已连接且 udev 规则已生效');
  } else {
    lines.push('JLink USB: 未检测到 SEGGER 设备');
  }
}

async function diagSerial(lines: string[], details: Record<string, unknown>, wsl: boolean): Promise<void> {
  if (process.platform === 'win32') {
    details.serialPermission = true;
    const com = await detectWindowsComPorts();
    details.serialPorts = com.ports.map((p) => ({ path: p, type: 'com-interop', label: 'Windows COM 串口' }));
    if (com.ports.length > 0) {
      lines.push('串口设备:');
      for (const p of com.ports) {
        lines.push(`  ✓ ${p} — Windows COM 串口`);
      }
    } else {
      lines.push(`串口设备: 未检测到${com.error ? `（${com.error}）` : ''}`);
    }
    return;
  }

  const perm = checkSerialPermission();
  details.serialPermission = perm.ok;
  lines.push(`串口权限: ${perm.ok ? 'OK' : '不足'}`);
  if (!perm.ok) {
    lines.push(`  ${perm.hint.split('\n')[0]}`);
  }
  const portInfos = detectSerialPortsInfo();
  details.serialPorts = portInfos.map((p) => ({
    path: p.path,
    type: p.type,
    label: p.label,
    isJLinkCDC: p.isJLinkCDC,
  }));
  if (portInfos.length > 0) {
    lines.push(`串口设备:`);
    for (const p of portInfos) {
      const mark = p.isJLinkCDC ? '~' : '✓';
      lines.push(`  ${mark} ${p.path} — ${p.label}`);
    }
  } else if (wsl) {
    lines.push('串口设备: 未检测到（WSL 本地 /dev 无串口属正常）');
    lines.push('  WSL 串口在 Windows 侧: reg.exe query "HKLM\\HARDWARE\\DEVICEMAP\\SERIALCOMM" 取 COM<n>');
  } else {
    lines.push('串口设备: 未检测到');
  }
}

export async function runDiagFlow(
  worktree: string,
  start: number,
): Promise<{ title: string; output: string; metadata: Record<string, unknown> }> {
  const lines: string[] = [];
  const details: Record<string, unknown> = {};

  const env = process.platform;
  const wsl = isWSL();
  details.platform = env;
  details.wsl = wsl;
  lines.push(`平台: ${env}${wsl ? ' (WSL)' : ''}`);

  const toolset = await findJLinkToolset();
  diagJLink(toolset, lines, details);

  await diagSerial(lines, details, wsl);

  const elf = await detectRttAddressFromElf(worktree);
  details.rttAddress = elf;
  lines.push(`RTT CB 地址: ${elf ?? '未找到（需 ELF 产物或手动指定 rttAddress）'}`);

  if (toolset.hint) {
    lines.push('');
    lines.push(toolset.hint);
  }

  return {
    title: `环境诊断${toolset.mode === JLINK_MODE.MISSING ? '（有缺失）' : ''}`,
    output: lines.join('\n'),
    metadata: {
      duration: Date.now() - start,
      success: toolset.mode !== JLINK_MODE.MISSING,
      diag: details,
    },
  };
}
