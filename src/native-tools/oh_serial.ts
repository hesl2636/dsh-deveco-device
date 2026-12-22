/**
 * oh_serial: 跨平台串口设备扫描与非交互限时采集工具（list / read）。
 *
 * - Windows: PowerShell CIM 枚举 COM 口 + 状态探测；非交互限时读取 via tools/shared/serial.ts
 * - Linux / WSL: 扫描 /dev/ttyUSB*, /dev/ttyACM*, /dev/serial/by-id/*；非交互限时读取
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { resolveWorkspaceRoot } from '../core/runtime-paths.js';
import { readSerial } from '../tools/shared/serial.js';
import { toContent, type V2ToolContext } from '../tools/shared/result.js';
import { execArgvInTarget } from '../wsl/bridge.js';
import { expandWslPath, resolveDrvportTarget, toWslUncPath } from '../wsl/target.js';

interface OhSerialArgs {
  action: 'list' | 'read';
  port?: string;
  baud?: number;
  duration_ms?: number;
  log_file?: string;
}

export interface SerialPortInfo {
  port: string;
  description: string | null;
  vidPid: string | null;
  driver: string | null;
  permission: 'ok' | 'denied';
  inUse: boolean;
}

function buildListPs(probeOpen: boolean): string {
  return [
    '[Console]::OutputEncoding=[System.Text.Encoding]::UTF8',
    "$ErrorActionPreference='Continue'",
    '$wmi=@(Get-CimInstance Win32_SerialPort -ErrorAction SilentlyContinue)',
    "$pnp=@(Get-CimInstance Win32_PnPEntity -Filter \"PNPClass='Ports'\" -ErrorAction SilentlyContinue)",
    "$drv=@(Get-CimInstance Win32_PnPSignedDriver -Filter \"DeviceClass='Ports'\" -ErrorAction SilentlyContinue)",
    'try{$names=@([System.IO.Ports.SerialPort]::GetPortNames())}catch{$names=@()}',
    '$pnpMap=@{}',
    'foreach($e in $pnp){ if($e.Name -match \'\\((COM\\d+)\\)\'){ $pnpMap[$Matches[1].ToUpper()]=$e } }',
    '$all=@(@($wmi | ForEach-Object { $_.DeviceID }) + @($pnpMap.Keys) + $names) | Where-Object { $_ } | ForEach-Object { $_.ToUpper() } | Select-Object -Unique | Sort-Object { if($_ -match \'^COM(\\d+)$\'){ [int]$Matches[1] } else { 9999 } }',
    '$items=@()',
    'foreach($id in $all){',
    '  $w=$null; foreach($x in $wmi){ if($x.DeviceID -and $x.DeviceID.ToUpper() -eq $id){ $w=$x; break } }',
    '  $p=$pnpMap[$id]',
    '  $desc=$null; if($p -and $p.Name){ $desc=$p.Name } elseif($w -and $w.Caption){ $desc=$w.Caption }',
    '  $pnpId=$null; if($p -and $p.PNPDeviceID){ $pnpId=$p.PNPDeviceID } elseif($w -and $w.PNPDeviceID){ $pnpId=$w.PNPDeviceID }',
    '  $vidPid=$null',
    "  if($pnpId -and $pnpId -match 'VID_([0-9A-Fa-f]{4})&PID_([0-9A-Fa-f]{4})'){ $vidPid=(($Matches[1]+':'+$Matches[2]).ToUpper()) }",
    '  $driver=$null; if($pnpId){ foreach($x in $drv){ if($x.DeviceID -eq $pnpId){ $driver=$x.DriverProviderName; break } } }',
    "  $permission='ok'; $inUse=$false",
    ...(probeOpen
      ? [
          '  try{',
          '    $sp=New-Object -TypeName System.IO.Ports.SerialPort -ArgumentList @($id,115200)',
          '    $sp.DtrEnable=$false; $sp.RtsEnable=$false; $sp.ReadTimeout=300; $sp.WriteTimeout=300',
          '    $sp.Open(); $sp.Close()',
          '  }catch [System.UnauthorizedAccessException]{ $inUse=$true }',
          "  catch { $inUse=$true; $permission='denied' }",
        ]
      : []),
    "  $items += [pscustomobject]@{ port=$id; description=$desc; vidPid=$vidPid; driver=$driver; permission=$permission; inUse=$inUse }",
    '}',
    'ConvertTo-Json -InputObject $items -Compress',
  ].join('\n');
}

export async function listSerialPorts(options?: { probeOpen?: boolean; signal?: AbortSignal }): Promise<SerialPortInfo[]> {
  const probeOpen = options?.probeOpen !== false;
  return process.platform === 'win32' ? listWindowsPorts(probeOpen, options?.signal) : listPosixPorts();
}

export function createTool(location: string) {
  return {
    name: 'oh_serial',
    description: `跨平台串口设备枚举与日志采集工具（Windows / WSL / Linux）：
- action="list": 扫描当前可用串口（Windows 枚举 COM 口与占用状态/驱动/VID:PID；Linux 枚举 /dev/ttyUSB*、/dev/ttyACM*、/dev/serial/by-id/*）。
- action="read": 以指定波特率非交互限时采集指定串口输出（默认 5000ms），可选写入 log_file。`,
    input: {
      type: 'object' as const,
      properties: {
        action: { type: 'string', enum: ['list', 'read'], description: 'list=列出可用串口；read=限时采集串口输出' },
        port: { type: 'string', description: 'read 必填：串口设备名（如 COM6 或 /dev/ttyUSB0）' },
        baud: { type: 'integer', description: 'read 可选：波特率，默认 115200' },
        duration_ms: { type: 'integer', description: 'read 可选：采集时长（毫秒），默认 5000，上限 120000' },
        log_file: { type: 'string', description: 'read 可选：把采集到的原始输出额外落盘到该路径' },
      },
      required: ['action'],
      additionalProperties: false,
    },
    async execute(args: OhSerialArgs, context: V2ToolContext) {
      if (context?.signal?.aborted) {
        return toContent({
          title: 'oh_serial 已取消',
          output: '串口操作已取消。',
          metadata: { ok: false, success: false, error: 'aborted' },
        });
      }
      if (args.action === 'list') {
        try {
          const ports = await listSerialPorts({ probeOpen: true, signal: context?.signal });
          const lines = ports.length === 0
            ? ['未检测到可用串口设备。请确认开发板已连接并安装驱动。']
            : [
                `检测到 ${ports.length} 个串口：`,
                ...ports.map((p) =>
                  `- ${p.port}${p.description ? ` (${p.description})` : ''}${p.vidPid ? ` [${p.vidPid}]` : ''} | 权限=${p.permission} | 占用=${p.inUse ? '是' : '否'}`,
                ),
              ];
          return toContent({
            title: `oh_serial list (${ports.length} 个串口)`,
            output: lines.join('\n'),
            metadata: { ok: true, success: true, count: ports.length, ports },
          });
        } catch (e) {
          return toContent({
            title: 'oh_serial list 失败',
            output: `枚举串口失败: ${e instanceof Error ? e.message : String(e)}`,
            metadata: { ok: false, success: false, error: 'serial_list_failed' },
          });
        }
      }

      const port = args.port?.trim();
      if (!port) {
        return toContent({
          title: 'oh_serial read 参数缺失',
          output: 'action="read" 必须指定 port（请先调用 oh_serial(action="list") 获取可用串口）。',
          metadata: { ok: false, success: false, error: 'port_required' },
        });
      }
      const baud = Number.isInteger(args.baud) && (args.baud as number) > 0 ? (args.baud as number) : 115200;
      const durationMs = Math.min(Math.max(args.duration_ms ?? 5000, 200), 120_000);
      try {
        const res = await readSerial({ port, baud, durationMs, signal: context?.signal });
        const raw = res.output ?? '';
        let resolvedLogFile: string | undefined;
        if (args.log_file?.trim() && res.error !== 'aborted' && !context?.signal?.aborted) {
          const rawLog = args.log_file.trim();
          const target = resolveDrvportTarget(location);
          const isExplicitWinAbs = /^[A-Za-z]:[\\/]/.test(rawLog) || rawLog.startsWith('\\\\');
          if (target.mode === 'wsl' && !isExplicitWinAbs) {
            const posixRaw = rawLog.replace(/\\/g, '/');
            const expandedLinux =
              posixRaw === '~' || posixRaw.startsWith('~/')
                ? expandWslPath(target.distro, posixRaw)
                : posixRaw.startsWith('/')
                  ? posixRaw
                  : `${target.linuxWorkdir.replace(/\/+$/, '')}/${posixRaw.replace(/^\.?\//, '')}`;
            const linuxLogPath = path.posix.normalize(expandedLinux);
            const uncLogPath = toWslUncPath(target.distro, linuxLogPath);
            try {
              fs.mkdirSync(path.dirname(uncLogPath), { recursive: true });
              fs.writeFileSync(uncLogPath, raw, 'utf-8');
            } catch {
              const writeScript =
                "const fs=require('node:fs'),path=require('node:path');const p=process.argv[1];fs.mkdirSync(path.dirname(p),{recursive:true});fs.writeFileSync(p,fs.readFileSync(0,'utf8'),'utf8');";
              const w = await execArgvInTarget(target, ['node', '-e', writeScript, linuxLogPath], {
                input: raw,
                timeoutMs: 10_000,
                signal: context?.signal,
              });
              if (w.exitCode !== 0) {
                throw new Error(w.stderr.trim() || `写入 WSL 日志失败: ${linuxLogPath}`);
              }
            }
            resolvedLogFile = linuxLogPath;
          } else {
            const baseDir = resolveWorkspaceRoot({ directory: location });
            resolvedLogFile = path.isAbsolute(rawLog) ? rawLog : path.resolve(baseDir, rawLog);
            fs.mkdirSync(path.dirname(resolvedLogFile), { recursive: true });
            fs.writeFileSync(resolvedLogFile, raw, 'utf-8');
          }
        }
        const trimmed = raw.trim();
        return toContent({
          title: `oh_serial read (${port} @ ${baud})`,
          output: res.error && !trimmed ? `串口采集异常：${res.error}` : (trimmed || `（${durationMs}ms 内未收到串口输出）`),
          metadata: {
            ok: !res.error || trimmed.length > 0,
            success: !res.error || trimmed.length > 0,
            port,
            baud,
            durationMs,
            bytes: Buffer.byteLength(raw, 'utf-8'),
            error: res.error || undefined,
            logFile: resolvedLogFile,
          },
        });
      } catch (e) {
        return toContent({
          title: `oh_serial read 失败 (${port})`,
          output: `采集串口失败: ${e instanceof Error ? e.message : String(e)}`,
          metadata: { ok: false, success: false, port, baud, error: 'serial_read_failed' },
        });
      }
    },
  };
}

function listWindowsPorts(probeOpen = true, signal?: AbortSignal): Promise<SerialPortInfo[]> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('串口枚举已取消'));
      return;
    }
    let settled = false;
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', buildListPs(probeOpen)],
      { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true },
    );
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      fn();
    };
    const onAbort = () => {
      try { child.kill(); } catch { /* ignore */ }
      finish(() => reject(new Error('串口枚举已取消')));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* ignore */ }
      finish(() => reject(new Error('枚举 Windows 串口超时（12s）')));
    }, 12_000);
    timer.unref?.();

    let out = '';
    let err = '';
    child.stdout?.on('data', (d: Buffer) => { out += d.toString('utf8'); });
    child.stderr?.on('data', (d: Buffer) => { err += d.toString('utf8'); });
    child.on('error', (e) => finish(() => reject(e)));
    child.on('close', (code) => {
      if (code !== 0) {
        finish(() => reject(new Error(`powershell 退出码 ${code}${err ? `: ${err.trim().slice(0, 200)}` : ''}`)));
        return;
      }
      try {
        const parsed: unknown = JSON.parse(out.trim() || '[]');
        const arr = Array.isArray(parsed) ? parsed : parsed == null ? [] : [parsed];
        const ports: SerialPortInfo[] = arr
          .filter((x): x is Record<string, unknown> => typeof x === 'object' && x !== null)
          .map((x) => ({
            port: typeof x.port === 'string' ? x.port : '',
            description: typeof x.description === 'string' ? x.description : null,
            vidPid: typeof x.vidPid === 'string' ? x.vidPid : null,
            driver: typeof x.driver === 'string' ? x.driver : null,
            permission: x.permission === 'denied' ? ('denied' as const) : ('ok' as const),
            inUse: x.inUse === true,
          }))
          .filter((x) => x.port !== '');
        finish(() => resolve(ports));
      } catch (e) {
        finish(() => reject(e instanceof Error ? e : new Error(String(e))));
      }
    });
  });
}

function listPosixPorts(): SerialPortInfo[] {
  const ports: SerialPortInfo[] = [];
  const devDir = '/dev';
  if (!fs.existsSync(devDir)) return ports;

  const byIdMap = new Map<string, string>();
  const byIdDir = '/dev/serial/by-id';
  if (fs.existsSync(byIdDir)) {
    try {
      for (const name of fs.readdirSync(byIdDir)) {
        try {
          const target = fs.realpathSync(path.join(byIdDir, name));
          byIdMap.set(target, name);
        } catch { /* ignore */ }
      }
    } catch { /* ignore */ }
  }

  try {
    const entries = fs.readdirSync(devDir).filter((n) => /^(ttyUSB|ttyACM|ttyAMA|cu\.usb)\S*/.test(n)).sort();
    for (const name of entries) {
      const full = path.join(devDir, name);
      let permission: 'ok' | 'denied' = 'ok';
      try {
        fs.accessSync(full, fs.constants.R_OK | fs.constants.W_OK);
      } catch {
        permission = 'denied';
      }
      ports.push({
        port: full,
        description: byIdMap.get(full) ?? null,
        vidPid: null,
        driver: null,
        permission,
        inUse: false,
      });
    }
  } catch { /* ignore */ }

  return ports;
}
