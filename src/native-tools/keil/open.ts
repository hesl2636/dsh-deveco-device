/**
 * Keil µVision 探测与启动
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { fromWinPath, findPowerShell, hostEnv } from './host.js';

/**
 * UV4.exe 探测脚本：注册表 Keil\Products → App Paths\UV4.exe → PATH
 */
const UV4_PROBE_PS =
  '$hit = $null; ' +
  'foreach ($pkBase in @("HKLM:\\SOFTWARE\\WOW6432Node\\Keil\\Products", "HKLM:\\SOFTWARE\\Keil\\Products")) { ' +
  '  if (Test-Path -LiteralPath $pkBase) { ' +
  '    foreach ($pk in Get-ChildItem -LiteralPath $pkBase) { ' +
  '      $p = (Get-ItemProperty -LiteralPath $pk.PSPath -ErrorAction SilentlyContinue).Path; ' +
  '      if ($p) { ' +
  '        foreach ($root in @($p, (Split-Path -Parent $p))) { ' +
  '          $c = Join-Path $root "UV4\\UV4.exe"; ' +
  '          if (Test-Path -LiteralPath $c) { $hit = $c; break } ' +
  '        } ' +
  '      } ' +
  '      if ($hit) { break } ' +
  '    } ' +
  '  } ' +
  '  if ($hit) { break } ' +
  '} ' +
  'if (-not $hit) { ' +
  '  foreach ($ak in @("HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\App Paths\\UV4.exe", "HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\UV4.exe")) { ' +
  '    $d = (Get-ItemProperty -LiteralPath $ak -ErrorAction SilentlyContinue)."(default)"; ' +
  '    if ($d -and (Test-Path -LiteralPath $d)) { $hit = $d; break } ' +
  '  } ' +
  '} ' +
  'if (-not $hit) { $g = Get-Command UV4.exe -ErrorAction SilentlyContinue; if ($g) { $hit = $g.Source } } ' +
  'if ($hit) { Write-Output $hit }';

/**
 * 探测 UV4.exe
 */
export function findUv4(): string | null {
  const env = hostEnv();
  if (env !== 'windows' && env !== 'wsl') return null;
  const fromEnv = process.env.DEVECO_UV4_PATH;
  if (fromEnv && fs.existsSync(fromEnv)) return fromEnv;
  const ps = findPowerShell();
  if (!ps) return null;
  const r = spawnSync(ps.exe, ['-NoProfile', '-Command', UV4_PROBE_PS], { encoding: 'utf8' });
  if (r.error || r.status !== 0) return null;
  const winPath = r.stdout.toString().split('\n').map(s => s.trim()).filter(Boolean)[0];
  if (!winPath) return null;
  try {
    const local = fromWinPath(winPath);
    return fs.existsSync(local) ? local : null;
  } catch {
    return null;
  }
}

/** 用 µVision 打开工程 */
export function openInKeil(uv4Win: string, projWin: string): void {
  const child = spawn('cmd.exe', ['/c', 'start', '""', uv4Win, projWin], {
    detached: true,
    stdio: 'ignore',
  });
  child.unref();
}
