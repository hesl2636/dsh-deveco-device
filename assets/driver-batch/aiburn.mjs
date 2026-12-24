#!/usr/bin/env node
// ============================================================================
//  aiburn.mjs — D21x / AiBurn 安全恢复助手（随 run 安装到
//  logs/hm2b/<run>/driver-batch/aiburn.mjs；源文件在 assets/driver-batch/）。
//
//  背景（真实证据见 docs/AIBURN-RECOVERY.md）：
//    - d211-flash-auto.sh 默认 RELOAD_MODE=ini 每次调用都走 restart_aiburn.ps1
//      强杀并重开 AiBurn；重试再跑默认 ini → 把已连接的设备打断成「未发现设备」。
//    - 重启后连接日志行可能早于脚本设置 BASE_LINE 的时机，导致脚本 exit 2
//      「未等到设备」，但 AiBurn 其实已连接。
//    - 脚本还会停掉 serialhub 却不自动恢复。
//
//  本助手只做「不重启 AiBurn」的安全路径：
//    --check [--json]                         严格只读诊断，永远 exit 0
//    --recover [--start] [--allow-power-cycle] 已连接→就绪；未连接→停 hub→发 aicupg→等连接
//    --start-burn                             复用已连接实例 UIA 点开始→盯日志→恢复 serialhub→探测 shell/version
//    --reenter-brom                           只发 aicupg 并等连接（不开始烧录）
//    --power-cycle                            显式执行一次继电器电源循环（--recover --allow-power-cycle 内部也会用）
//
//  铁律：本文件绝不调用 restart_aiburn.ps1 / Stop-Process AiBurn / taskkill；
//  不杀、不重启 AiBurn。--check 不启停 serialhub、不发串口、不写任何文件。
//
//  仅使用 Node 内置模块；在 WSL/Linux 下运行，通过 powershell.exe 与 Windows
//  侧脚本（aiburn-uia.ps1 / d211-uart.ps1 / relay.ps1）及项目 skills 的 serial
//  CLI 交互。所有外部命令均可通过 deps.exec 注入，便于离线单测（见
//  tests/driver-aiburn.test.ts）。
// ============================================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const SCHEMA = 'dsh.aiburn-recovery/v1';
export const EXIT = Object.freeze({ OK: 0, USAGE: 1, NOT_CONNECTED: 2, FAILED: 3 });

export const WAIT_DEFAULTS = Object.freeze({ recover: 60, startBurn: 600, reenterBrom: 60, postBurnMs: 11000 });
export const AIBURN_LOG_RE = /^AiBurn_log_.*\.log$/i;
export const STATUS_FRESH_SECONDS = 15;

const MODE_FLAGS = Object.freeze({
  '--check': 'check',
  '--recover': 'recover',
  '--start-burn': 'start-burn',
  '--reenter-brom': 'reenter-brom',
  '--power-cycle': 'power-cycle',
});
const VALUE_FLAGS = Object.freeze({
  '--project': 'project',
  '--image': 'image',
  '--wait': 'waitSec',
  '--burn-wait': 'burnWaitSec',
  '--com': 'com',
  '--power-com': 'powerCom',
  '--aiburn-dir': 'aiburnDir',
  '--bench-env': 'benchEnv',
  '--uartlog-dir': 'uartlogDir',
  '--public-dir': 'publicDir',
  '--ps': 'ps',
});

export class AiburnUsageError extends Error {}

export const USAGE = `aiburn.mjs — D21x AiBurn 安全恢复助手（绝不杀/重启 AiBurn）

用法（在项目根执行；随 run 安装于 logs/hm2b/<run>/driver-batch/aiburn.mjs）:
  node logs/hm2b/<run>/driver-batch/aiburn.mjs --check [--json]
      只读诊断（进程/日志/设备/镜像/Boot ROM/serialhub/推荐命令），永远 exit 0。
  node logs/hm2b/<run>/driver-batch/aiburn.mjs --recover [--start] [--image <path>]
       [--wait 60] [--burn-wait 600] [--allow-power-cycle]
      绝不重启 AiBurn。已连接且目标已解析→就绪；未连接→停 serialhub→发 aicupg→等连接；
      加 --start 则在连接后开始烧录；--allow-power-cycle 允许最多一次继电器断电/上电。
  node logs/hm2b/<run>/driver-batch/aiburn.mjs --start-burn [--wait 600] [--image <path>]
      复用「已连接 + 目标已解析」的 AiBurn：UIA 点开始 → 盯 Burn online successfully!/Reboot
      → 等约 11s → 恢复 serialhub → 探测 shell/version。已烧录成功/烧录中会拒绝重复点击。
  node logs/hm2b/<run>/driver-batch/aiburn.mjs --reenter-brom [--wait 60] [--allow-power-cycle]
      只发 aicupg 并等 AiBurn 自动连接（不开始烧录）。
  node logs/hm2b/<run>/driver-batch/aiburn.mjs --power-cycle [--power-com COM5]
      显式执行一次继电器电源循环（A00100A1 断电 → 冷却 → A00101A2 上电）。

通用选项:
  --project <dir>   项目根（脚本不在 logs/hm2b/<run>/driver-batch/ 时；否则脚本位置优先）
  --image <path>    目标镜像覆盖（默认：build 证据 sha → AiBurn.ini image_path → Public 镜像）
  --json            stdout 只输出一个 JSON 结果（进度写 stderr）
  --com <COMn>      串口覆盖（默认 bench.env 的 SERIAL_COM / 环境变量 SERIAL_COM）
  --power-com <COMn> 电源继电器串口（默认 COM5 / D21X_POWER_COM）
  --aiburn-dir <dir> AiBurn 安装目录覆盖（默认 bench.env AIBURN_DIR）
  --bench-env <file> 台架配置覆盖（默认 ~/.config/d21x-flash/bench.env）
  --uartlog-dir <dir> / --public-dir <dir> / --ps <exe>  测试/特殊环境覆盖
  -h, --help        显示本帮助

退出码:
  0 诊断/就绪/烧录成功（--check 永远 0；--start-burn 烧录成功即 0，启动探测单独报告）
  1 参数/配置错误（如缺少 SERIAL_COM、未知选项）
  2 设备未连接（--recover/--reenter-brom/--start-burn 等连接失败）
  3 烧录/点击开始/发送/电源循环失败，或设备已连接但目标镜像未解析/不一致

安全约束:
  * 绝不调用 restart_aiburn.ps1 / Stop-Process AiBurn / taskkill；不重启、不杀 AiBurn。
  * --check 严格只读：只读文件 + Get-Process + upgcmd -l；不启停 serialhub、不发串口、不写文件。
  * --allow-power-cycle 才允许一次继电器电源循环；默认绝不动作电源。
  * 烧录成功后自动恢复 serialhub（NO_WEB=1 serial start <COM>）并经 serialhub 发 version 探测；
    不直接再用 d211-uart.ps1 抢占正在运行的 hub。
`;

// ---------------------------------------------------------------------------
// Small pure helpers
// ---------------------------------------------------------------------------
export function basenameAny(value) {
  const text = String(value ?? '').trim().replace(/[\\/]+$/, '');
  if (!text) return '';
  const parts = text.split(/[\\/]/);
  return parts[parts.length - 1] ?? '';
}

export function toLinuxPath(value) {
  const text = String(value ?? '').trim();
  const m = /^([A-Za-z]):[\\/](.*)$/.exec(text);
  if (!m) return text;
  return '/mnt/' + m[1].toLowerCase() + '/' + m[2].replaceAll('\\', '/').replace(/^\/+/, '');
}

export function toWindowsPath(value) {
  const text = String(value ?? '').trim();
  const m = /^\/mnt\/([A-Za-z])\/(.*)$/.exec(text);
  if (m) return m[1].toUpperCase() + ':\\' + m[2].replaceAll('/', '\\');
  if (/^[A-Za-z]:[\\/]/.test(text)) return text.replaceAll('/', '\\');
  return text;
}

function truncate(value, max = 600) {
  const text = String(value ?? '').replace(/\r/g, '');
  return text.length > max ? text.slice(0, max) + '…' : text;
}

function tailText(value, maxLines = 12, maxChars = 1400) {
  const lines = String(value ?? '').replace(/\r/g, '').split('\n').filter((line) => line.trim() !== '');
  return truncate(lines.slice(-maxLines).join('\n'), maxChars);
}

function safeJson(text) {
  try { return JSON.parse(String(text)); } catch { return null; }
}

function isoFrom(value) {
  try { return new Date(value).toISOString(); } catch { return null; }
}

function isNonEmpty(value) {
  return typeof value === 'string' && value.trim() !== '';
}

// ---------------------------------------------------------------------------
// parseArgs — pure; throws AiburnUsageError on invalid input
// ---------------------------------------------------------------------------
export function parseArgs(argv = []) {
  const args = Array.isArray(argv) ? argv.map(String) : [];
  const result = {
    mode: 'check', explicitMode: false, json: false, help: false,
    start: false, allowPowerCycle: false,
    project: null, image: null, waitSec: null, burnWaitSec: null,
    com: null, powerCom: null, aiburnDir: null, benchEnv: null,
    uartlogDir: null, publicDir: null, ps: null,
  };
  const modes = [];
  for (let i = 0; i < args.length; i++) {
    const raw = args[i];
    if (raw === '-h' || raw === '--help') { result.help = true; continue; }
    if (raw === '--json') { result.json = true; continue; }
    if (raw === '--start') { result.start = true; continue; }
    if (raw === '--allow-power-cycle') { result.allowPowerCycle = true; continue; }
    if (Object.prototype.hasOwnProperty.call(MODE_FLAGS, raw)) { modes.push(MODE_FLAGS[raw]); continue; }

    let name = raw;
    let inlineValue;
    let hasInline = false;
    if (raw.startsWith('--') && raw.includes('=')) {
      const at = raw.indexOf('=');
      name = raw.slice(0, at);
      inlineValue = raw.slice(at + 1);
      hasInline = true;
    }
    if (Object.prototype.hasOwnProperty.call(VALUE_FLAGS, name)) {
      let value;
      if (hasInline) value = inlineValue;
      else {
        if (i + 1 >= args.length) throw new AiburnUsageError(`${name} 需要一个值`);
        value = args[++i];
      }
      if (value === undefined || value === null || String(value).trim() === '') throw new AiburnUsageError(`${name} 需要一个非空值`);
      result[VALUE_FLAGS[name]] = String(value).trim();
      continue;
    }
    if (raw.startsWith('-')) throw new AiburnUsageError('未知选项: ' + raw);
    throw new AiburnUsageError('未知位置参数: ' + raw + '（镜像请用 --image <path>）');
  }

  if (modes.length > 0) {
    const unique = [...new Set(modes)];
    if (unique.length > 1) throw new AiburnUsageError('一次只能选择一种模式：' + unique.map((m) => '--' + m).join(' / '));
    result.mode = unique[0];
    result.explicitMode = true;
  }
  if (result.help) return result;

  if (result.start && result.mode !== 'recover') throw new AiburnUsageError('--start 只能与 --recover 一起使用');
  if (result.allowPowerCycle && !['recover', 'reenter-brom', 'power-cycle'].includes(result.mode)) {
    throw new AiburnUsageError('--allow-power-cycle 只能与 --recover / --reenter-brom / --power-cycle 一起使用');
  }
  if (result.burnWaitSec != null && result.mode !== 'recover') throw new AiburnUsageError('--burn-wait 只能与 --recover 一起使用');
  if (result.image != null && result.mode === 'power-cycle') throw new AiburnUsageError('--image 不适用于 --power-cycle');

  for (const [key, label] of [['waitSec', '--wait'], ['burnWaitSec', '--burn-wait']]) {
    if (result[key] == null) continue;
    const text = String(result[key]);
    const num = Number(text);
    if (!/^\d+$/.test(text) || !Number.isInteger(num) || num < 1 || num > 7200) {
      throw new AiburnUsageError(`${label} 须为 1-7200 的整数秒，当前: ${text}`);
    }
    result[key] = num;
  }
  for (const [key, label] of [['com', '--com'], ['powerCom', '--power-com']]) {
    if (result[key] == null) continue;
    if (!/^COM\d+$/i.test(result[key])) throw new AiburnUsageError(`${label} 须为 COMn 形式，当前: ${result[key]}`);
    result[key] = result[key].toUpperCase();
  }
  return result;
}

// ---------------------------------------------------------------------------
// Bench config / INI / serialhub status parsers (pure)
// ---------------------------------------------------------------------------
export function parseBenchEnv(text) {
  const out = {};
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    let line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    if (line.startsWith('export ')) line = line.slice(7).trim();
    const m = /^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    let value = m[2].trim();
    if (value.length >= 2 && ((value.startsWith("'") && value.endsWith("'")) || (value.startsWith('"') && value.endsWith('"')))) {
      value = value.slice(1, -1);
    } else {
      const hash = value.search(/\s+#/);
      if (hash >= 0) value = value.slice(0, hash).trim();
    }
    out[m[1]] = value;
  }
  return out;
}

export function parseIniImagePath(text) {
  let value = null;
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith(';') || line.startsWith('#')) continue;
    if (/^\[[^\]]+\]$/.test(line)) continue;
    const m = /^image_path\s*=\s*(.*)$/i.exec(line);
    if (m) value = m[1].trim();
  }
  if (!value) return null;
  if (value.length >= 2 && ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))) {
    value = value.slice(1, -1).trim();
  }
  if (!value) return null;
  return { imagePath: value, imageName: basenameAny(value) };
}

export function parseStatus(text) {
  const fields = {};
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const at = line.indexOf('=');
    if (at < 0) continue;
    fields[line.slice(0, at).trim()] = line.slice(at + 1).trim();
  }
  const pid = /^\d+$/.test(fields.pid ?? '') ? Number(fields.pid) : null;
  const bytes = /^\d+$/.test(fields.bytes ?? '') ? Number(fields.bytes) : null;
  const baud = /^\d+$/.test(fields.baud ?? '') ? Number(fields.baud) : null;
  const openRaw = String(fields.open ?? '').toLowerCase();
  const open = openRaw === '1' || openRaw === 'true';
  return {
    present: Object.keys(fields).length > 0,
    pid, com: fields.com ?? null, baud, open, bytes,
    lastrx: fields.lastrx ?? null, now: fields.now ?? null, log: fields.log ?? null,
    fields,
  };
}

// ---------------------------------------------------------------------------
// AiBurn log parser (pure)
// ---------------------------------------------------------------------------
const LOG_RE = {
  envelope: /^\[(\w+)\]\s+\[([^\]]+)\]\s?(.*)$/,
  parse: /Parse the image header from "([^"]+)"/,
  soc: /Soc type:\s*"([^"]*)"/,
  board: /Board type:\s*"([^"]*)"/,
  version: /Image version:\s*"([^"]*)"/,
  storageType: /Storage type:\s*"([^"]*)"/,
  storageId: /Storage ID:\s*"([^"]*)"/,
  metaCount: /Meta count:\s*"?(\d+)"?/,
  status: /The status of device:\s*(true|false)/i,
  noDevice: /No device available/i,
  disconnect: /device\s+disconnect(?:ed)?/i,
  tryConnect: /Try to connect the ArtInChip device/i,
  available: /There are\s+"?(\d+)"?\s+device available/i,
  start: /Start burn online/i,
  success: /Burn online successfully!/i,
  reboot: /Reboot the device/i,
  burnFile: /Burn Image file "([^"]+)"/i,
  meta: /Meta (\d+) image\./,
};

/** A log line counts as a burn failure unless it is the known benign UI-history error. */
export function isBurnFailureLine(message, level = '') {
  const text = String(message ?? '');
  if (/Open img history failed/i.test(text)) return false;
  if (String(level ?? '').toLowerCase() === 'error') return true;
  if (/(?:burn(?:ing)?|flash(?:ing)?|download(?:ing)?|erase|program|write|send|open|upgrade)[^.\n]{0,40}(?:fail(?:ed|ure)?|error)/i.test(text)) return true;
  if (/(?:fail(?:ed|ure)?|error)[^.\n]{0,40}(?:burn|flash|download|erase|program|write|send)/i.test(text)) return true;
  return false;
}

function markerEntry(line, ts, text, extra = {}) {
  return { line, ts, text: text.trim(), ...extra };
}

export function parseAiBurnLog(text) {
  const rawLines = String(text ?? '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  while (rawLines.length > 0 && rawLines[rawLines.length - 1] === '') rawLines.pop();
  const lineCount = rawLines.length;

  let deviceState = 'unknown';
  let lastMarker = null;
  let lastConnect = null;
  let lastDisconnect = null;
  let lastConnecting = null;

  let lastStart = null;
  let lastSuccess = null;
  let lastReboot = null;
  let lastFailure = null;
  let lastBurnFile = null;
  let starts = 0;
  let successes = 0;
  let reboots = 0;
  let failures = 0;
  const metaLines = [];
  const parses = [];
  let currentParse = null;
  let firstTs = null;
  let lastTs = null;
  const errorSamples = [];

  for (let i = 0; i < rawLines.length; i++) {
    const lineNo = i + 1;
    const raw = rawLines[i];
    if (!raw.trim()) continue;
    const env = LOG_RE.envelope.exec(raw);
    const level = env ? env[1] : '';
    const ts = env ? env[2] : null;
    const msg = env ? env[3] : raw;
    if (ts) { if (!firstTs) firstTs = ts; lastTs = ts; }

    if (LOG_RE.start.test(msg)) {
      lastStart = markerEntry(lineNo, ts, msg);
      starts++;
    }
    if (LOG_RE.success.test(msg)) {
      lastSuccess = markerEntry(lineNo, ts, msg);
      successes++;
    }
    if (LOG_RE.reboot.test(msg)) {
      lastReboot = markerEntry(lineNo, ts, msg);
      reboots++;
    }
    const burnFileMatch = LOG_RE.burnFile.exec(msg);
    if (burnFileMatch) {
      lastBurnFile = markerEntry(lineNo, ts, msg, { imagePath: burnFileMatch[1], imageName: basenameAny(burnFileMatch[1]) });
    }
    const metaMatch = LOG_RE.meta.exec(msg);
    if (metaMatch) metaLines.push({ line: lineNo, ts, index: Number(metaMatch[1]), image: msg.replace(/^Meta\s+\d+\s+/, '').trim() });

    // Device connection state: the LAST marker among status true/false,
    // No device available, Try to connect / device available wins.
    const statusMatch = LOG_RE.status.exec(msg);
    if (statusMatch) {
      const isTrue = statusMatch[1].toLowerCase() === 'true';
      const entry = markerEntry(lineNo, ts, msg, { kind: isTrue ? 'connected' : 'disconnected' });
      lastMarker = entry;
      deviceState = isTrue ? 'connected' : 'disconnected';
      if (isTrue) lastConnect = entry; else lastDisconnect = entry;
    } else if (LOG_RE.noDevice.test(msg) || LOG_RE.disconnect.test(msg)) {
      const entry = markerEntry(lineNo, ts, msg, { kind: 'disconnected' });
      lastMarker = entry;
      deviceState = 'disconnected';
      lastDisconnect = entry;
    } else if (LOG_RE.tryConnect.test(msg) || LOG_RE.available.test(msg)) {
      const entry = markerEntry(lineNo, ts, msg, { kind: 'connecting' });
      lastMarker = entry;
      deviceState = 'connecting';
      lastConnecting = entry;
    }

    // Image parse block.
    const parseMatch = LOG_RE.parse.exec(msg);
    if (parseMatch) {
      currentParse = {
        line: lineNo, ts, imagePath: parseMatch[1], imageName: basenameAny(parseMatch[1]),
        socType: null, boardType: null, imageVersion: null, storageType: null, storageId: null, metaCount: null,
      };
      parses.push(currentParse);
    } else if (currentParse) {
      const set = (re, key, cast = (v) => v) => {
        const m = re.exec(msg);
        if (m) currentParse[key] = cast(m[1].trim());
      };
      set(LOG_RE.soc, 'socType');
      set(LOG_RE.board, 'boardType');
      set(LOG_RE.version, 'imageVersion');
      set(LOG_RE.storageType, 'storageType');
      set(LOG_RE.storageId, 'storageId');
      set(LOG_RE.metaCount, 'metaCount', (v) => Number(v));
    }

    if (isBurnFailureLine(msg, level)) {
      lastFailure = markerEntry(lineNo, ts, msg, { level });
      failures++;
      if (errorSamples.length < 5) errorSamples.push({ line: lineNo, ts, text: msg.trim(), level });
    }
  }

  const lastParse = parses.length ? parses[parses.length - 1] : null;
  if (lastParse) {
    lastParse.complete = !!(lastParse.imagePath && lastParse.boardType && Number.isFinite(lastParse.metaCount) && lastParse.metaCount > 0);
  }
  for (const p of parses) {
    if (p.complete === undefined) {
      p.complete = !!(p.imagePath && p.boardType && Number.isFinite(p.metaCount) && p.metaCount > 0);
    }
  }

  // Burn state = latest event after the last Start burn online.
  let burnState = 'idle';
  let completionLine = null;
  let successMarker = false;
  let rebooted = false;
  if (lastStart) {
    const after = (e) => e && e.line > lastStart.line;
    const events = [];
    if (after(lastSuccess)) events.push({ type: 'success', line: lastSuccess.line });
    if (after(lastReboot)) events.push({ type: 'reboot', line: lastReboot.line });
    if (after(lastFailure)) events.push({ type: 'failure', line: lastFailure.line });
    events.sort((a, b) => a.line - b.line);
    const latest = events.length ? events[events.length - 1] : null;
    if (!latest) burnState = 'burning';
    else if (latest.type === 'failure') burnState = 'failed';
    else {
      burnState = 'success';
      successMarker = after(lastSuccess);
      rebooted = after(lastReboot);
      completionLine = successMarker ? lastSuccess.line : lastReboot.line;
    }
  }
  const successOnCurrentConnection = burnState === 'success' && !!lastConnect && completionLine != null && lastConnect.line < completionLine;
  const freshConnectionAfterSuccess = burnState === 'success' && !!lastConnect && completionLine != null && lastConnect.line > completionLine;

  const metaAfterStart = lastStart ? metaLines.filter((m) => m.line > lastStart.line) : [];
  const metaIndices = [...new Set(metaAfterStart.map((m) => m.index))].sort((a, b) => a - b);

  return {
    lineCount, firstTs, lastTs,
    device: {
      state: deviceState,
      connected: deviceState === 'connected',
      lastMarker, lastConnect, lastDisconnect, lastConnecting,
    },
    deviceConnected: deviceState === 'connected',
    burn: {
      state: burnState,
      active: burnState === 'burning',
      successMarker,
      rebooted,
      successOnCurrentConnection,
      freshConnectionAfterSuccess,
      completionLine,
      lastStart, lastSuccess, lastReboot, lastFailure, lastBurnFile,
      metaSent: metaIndices.length,
      metaTotal: lastParse?.metaCount ?? null,
      metaIndices,
      count: { starts, successes, reboots, failures },
    },
    burnState,
    lastParse,
    parses,
    parseCount: parses.length,
    errorSamples,
  };
}

export function parseProcessOutput(stdout) {
  const text = String(stdout ?? '').trim();
  if (!text) return { running: false, pids: [], title: null, startTime: null, responding: null, error: null };
  const data = safeJson(text);
  if (data == null) return { running: null, pids: [], title: null, startTime: null, responding: null, error: '无法解析 Get-Process 输出' };
  const rows = Array.isArray(data) ? data : [data];
  const first = rows[0] ?? {};
  let startTime = first.StartTime ?? null;
  if (typeof startTime === 'string') {
    const m = /^\/Date\((-?\d+)\)\/$/.exec(startTime);
    if (m) startTime = isoFrom(Number(m[1])) ?? startTime;
  }
  return {
    running: rows.length > 0,
    pids: rows.map((r) => Number(r?.Id)).filter((n) => Number.isFinite(n)),
    title: first.MainWindowTitle ?? null,
    startTime,
    responding: typeof first.Responding === 'boolean' ? first.Responding : null,
    error: null,
  };
}

export function parseBootRomList(text) {
  const raw = String(text ?? '');
  const countMatch = /There are\s+"?(\d+)"?\s+USB device/i.exec(raw);
  const none = /No USB device/i.test(raw);
  const stageMatch = /-\s*Boot stage:\s*([^\r\n]+)/i.exec(raw);
  const busMatch = /Bus:Port\s+(\S+)/i.exec(raw);
  let present;
  if (countMatch) present = Number(countMatch[1]) > 0;
  else if (none) present = false;
  else if (stageMatch) present = true;
  else present = null;
  const bootStage = stageMatch ? stageMatch[1].trim() : null;
  const bootRom = present === true ? (bootStage ? /boot\s*rom/i.test(bootStage) : null) : (present === false ? false : null);
  return {
    present,
    count: countMatch ? Number(countMatch[1]) : (present === true ? 1 : (present === false ? 0 : null)),
    bootStage,
    bootRom,
    busPort: busMatch ? busMatch[1] : null,
    raw: truncate(raw, 1200),
  };
}

export function parseVersionOutput(text) {
  const raw = String(text ?? '');
  return {
    shellPrompt: /aic\s*\/>/i.test(raw),
    welcome: /Welcome to ArtInChip[^\r\n]*/i.exec(raw)?.[0]?.trim() ?? null,
    imageVersion: /Image version:\s*([^\r\n]+)/i.exec(raw)?.[1]?.trim() ?? null,
    builtOn: /Built on\s+([^\r\n]+)/i.exec(raw)?.[1]?.trim() ?? null,
    rawTail: tailText(raw, 15, 900),
  };
}

// ---------------------------------------------------------------------------
// Injected dependencies / default runtime
// ---------------------------------------------------------------------------
export function defaultExec(command, args = [], options = {}) {
  try {
    const stdout = execFileSync(command, args, {
      encoding: 'utf8',
      timeout: options.timeoutMs ?? 30000,
      maxBuffer: 32 * 1024 * 1024,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: options.env ?? process.env,
      cwd: options.cwd,
    });
    return { ok: true, code: 0, stdout: String(stdout ?? ''), stderr: '' };
  } catch (error) {
    const stdout = Buffer.isBuffer(error?.stdout) ? error.stdout.toString('utf8') : String(error?.stdout ?? '');
    const stderr = Buffer.isBuffer(error?.stderr) ? error.stderr.toString('utf8') : String(error?.stderr ?? '');
    return {
      ok: false,
      code: typeof error?.status === 'number' ? error.status : null,
      stdout, stderr,
      error: error?.code === 'ETIMEDOUT' ? 'timeout' : String(error?.message ?? error),
    };
  }
}

export function makeDeps(overrides = {}) {
  const base = {
    env: process.env,
    cwd: process.cwd(),
    home: os.homedir(),
    scriptPath: fileURLToPath(import.meta.url),
    platform: process.platform,
    now: () => Date.now(),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, Math.max(0, Number(ms) || 0))),
    note: (line) => { try { console.log(line); } catch { /* ignore */ } },
    exists: (p) => { try { return fs.existsSync(p); } catch { return false; } },
    stat: (p) => {
      try { const s = fs.statSync(p); return { exists: true, isFile: s.isFile(), isDirectory: s.isDirectory(), size: s.size, mtimeMs: s.mtimeMs }; }
      catch { return null; }
    },
    readText: (p) => { try { return fs.readFileSync(p, 'utf8'); } catch { return null; } },
    readDir: (p) => { try { return fs.readdirSync(p); } catch { return []; } },
    hashFile: (p) => {
      try { return createHash('sha256').update(fs.readFileSync(p)).digest('hex'); } catch { return null; }
    },
    writeText: (p, text) => {
      try { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); return true; } catch { return false; }
    },
    readSlice: (p, offset) => {
      try {
        const st = fs.statSync(p);
        const start = Math.max(0, Math.min(Number(offset) || 0, st.size));
        const len = st.size - start;
        if (len <= 0) return { size: st.size, text: '' };
        const fd = fs.openSync(p, 'r');
        const buf = Buffer.alloc(len);
        try { fs.readSync(fd, buf, 0, len, start); } finally { fs.closeSync(fd); }
        return { size: st.size, text: buf.toString('utf8') };
      } catch { return { size: 0, text: '' }; }
    },
    exec: defaultExec,
  };
  return { ...base, ...overrides };
}

// ---------------------------------------------------------------------------
// Runtime resolution (paths / bench.env / skills)
// ---------------------------------------------------------------------------
function fileInfo(input, runtime, d) {
  const value = String(input ?? '').trim();
  if (!value) return null;
  const candidates = [];
  if (/^[A-Za-z]:[\\/]/.test(value)) { candidates.push(toLinuxPath(value)); candidates.push(value); }
  else if (value.startsWith('/')) candidates.push(value);
  else candidates.push(path.resolve(runtime.projectRoot, value));
  let found = null;
  for (const candidate of candidates) {
    const st = d.stat(candidate);
    if (st && st.isFile) { found = { fsPath: candidate, st }; break; }
  }
  return {
    input: value,
    fsPath: found?.fsPath ?? candidates[0],
    exists: !!found,
    size: found?.st.size ?? null,
    mtimeMs: found?.st.mtimeMs ?? null,
    sha256: found ? d.hashFile(found.fsPath) : null,
  };
}

export function resolveRuntime(parsed, deps = {}) {
  const d = makeDeps(deps);
  const env = d.env ?? process.env;
  const cwd = path.resolve(d.cwd ?? process.cwd());
  const home = d.home ?? os.homedir();
  const scriptPath = path.resolve(d.scriptPath ?? fileURLToPath(import.meta.url));
  const warnings = [];

  // Project root: script location (logs/hm2b/<run>/driver-batch/aiburn.mjs) wins,
  // then --project, then cwd.
  const normalizedScript = scriptPath.replaceAll('\\', '/');
  const installedMatch = /(?:^|\/)logs\/hm2b\/([^/]+)\/driver-batch\/aiburn\.mjs$/.exec(normalizedScript);
  let projectRoot;
  let projectSource;
  let installed = false;
  let runId = null;
  if (installedMatch) {
    installed = true;
    runId = installedMatch[1];
    // logs/hm2b/<run>/driver-batch/aiburn.mjs -> project root is 4 dirs above driver-batch.
    projectRoot = path.resolve(path.dirname(scriptPath), '../../../..');
    projectSource = 'script-path';
  } else if (parsed.project) {
    projectRoot = path.resolve(cwd, parsed.project);
    projectSource = '--project';
  } else {
    projectRoot = cwd;
    projectSource = 'cwd';
  }

  const benchEnvPath = parsed.benchEnv ?? env.D21X_BENCH_ENV ?? path.join(home, '.config', 'd21x-flash', 'bench.env');
  const benchText = d.readText(benchEnvPath);
  const bench = benchText != null ? parseBenchEnv(benchText) : {};
  const benchEnvExists = benchText != null;

  // AIBURN_DIR: CLI > env > bench.env > autodetect.
  let aiburnDir = parsed.aiburnDir ?? env.AIBURN_DIR ?? bench.AIBURN_DIR ?? null;
  let aiburnDirSource = parsed.aiburnDir != null ? '--aiburn-dir' : (env.AIBURN_DIR != null ? 'env:AIBURN_DIR' : (bench.AIBURN_DIR != null ? 'bench.env' : null));
  if (aiburnDir != null) aiburnDir = String(aiburnDir).trim().replace(/[\\/]+$/, '');
  if (!aiburnDir) {
    const candidates = [];
    if (d.exists('/mnt/c/Program Files/AiBurn/AiBurn.exe')) candidates.push('/mnt/c/Program Files/AiBurn');
    for (const user of d.readDir('/mnt/c/Users')) {
      if (!user || user === 'Public') continue;
      const candidate = `/mnt/c/Users/${user}/AiBurn`;
      if (d.exists(path.join(candidate, 'AiBurn.exe'))) candidates.push(candidate);
    }
    if (candidates.length) { aiburnDir = candidates[0]; aiburnDirSource = 'autodetect'; }
  }
  const aiburnDirValid = !!aiburnDir && d.exists(path.join(aiburnDir, 'AiBurn.exe'));
  if (aiburnDir && !aiburnDirValid) warnings.push(`AIBURN_DIR 下未找到 AiBurn.exe: ${aiburnDir}（请检查 bench.env AIBURN_DIR）`);
  if (!aiburnDir) warnings.push('未配置 AIBURN_DIR（bench.env / 环境变量 / --aiburn-dir）');

  // AiBurn log dir: <AIBURN_DIR>/log first, then the known fallback layouts.
  const logCandidates = [];
  if (aiburnDir) logCandidates.push({ dir: path.join(aiburnDir, 'log'), source: 'aiburn-dir' });
  for (const user of d.readDir('/mnt/c/Users')) {
    if (!user || user === 'Public') continue;
    logCandidates.push({ dir: `/mnt/c/Users/${user}/AppData/Local/VirtualStore/Program Files/AiBurn/log`, source: 'virtualstore' });
    logCandidates.push({ dir: `/mnt/c/Users/${user}/AiBurn/log`, source: 'user-aiburn' });
    logCandidates.push({ dir: `/mnt/c/Users/${user}/log`, source: 'user-log' });
  }
  let logDir = aiburnDir ? path.join(aiburnDir, 'log') : null;
  let logDirSource = aiburnDir ? 'aiburn-dir' : 'none';
  for (const candidate of logCandidates) {
    if (d.readDir(candidate.dir).some((name) => AIBURN_LOG_RE.test(name))) {
      logDir = candidate.dir;
      logDirSource = candidate.source;
      break;
    }
  }
  if (!logDir) warnings.push('找不到 AiBurn 日志目录（<AIBURN_DIR>/log 与回落路径均无 AiBurn_log_*.log）');

  // AiBurn.ini
  let iniPath = aiburnDir ? path.join(aiburnDir, 'AiBurn.ini') : null;
  let iniExists = !!iniPath && d.exists(iniPath);
  if (!iniExists) {
    const iniFallbacks = [];
    for (const user of d.readDir('/mnt/c/Users')) {
      if (!user || user === 'Public') continue;
      iniFallbacks.push(`/mnt/c/Users/${user}/AppData/Local/VirtualStore/Program Files/AiBurn/AiBurn.ini`);
    }
    iniFallbacks.push('/mnt/c/ProgramData/AiBurn/AiBurn.ini', '/mnt/c/Program Files/AiBurn/AiBurn.ini');
    for (const candidate of iniFallbacks) {
      if (d.exists(candidate)) { iniPath = candidate; iniExists = true; break; }
    }
  }

  // Skills / scripts
  const skillCandidates = (rel) => [
    path.join(projectRoot, 'skills', rel),
    path.join(projectRoot, 'assets', 'drvport', 'skills', rel),
  ];
  const pickFile = (candidates) => candidates.find((candidate) => d.exists(candidate)) ?? candidates[0];
  const uiaCandidates = skillCandidates('d21x-image-burn/scripts/aiburn-uia.ps1');
  const uartCandidates = skillCandidates('d21x-image-burn/scripts/d211-uart.ps1');
  const serialCandidates = skillCandidates('d21x-serial/scripts/serial');
  const aiburnUia = pickFile(uiaCandidates);
  const d211Uart = pickFile(uartCandidates);
  const serialCli = pickFile(serialCandidates);

  const publicDir = String(parsed.publicDir ?? env.D21X_PUBLIC_DIR ?? env.WINPUB ?? '/mnt/c/Users/Public').replace(/[\\/]+$/, '');
  const uartlogDir = String(parsed.uartlogDir ?? env.D21X_UARTLOG_DIR ?? env.UART_HUB_DIR ?? path.join(publicDir, 'uartlog')).replace(/[\\/]+$/, '');

  const serialCom = String(parsed.com ?? env.SERIAL_COM ?? bench.SERIAL_COM ?? '').trim().toUpperCase();
  const serialComSource = parsed.com != null ? '--com' : (env.SERIAL_COM != null ? 'env:SERIAL_COM' : (bench.SERIAL_COM != null ? 'bench.env' : null));
  if (serialCom && !/^COM\d+$/.test(serialCom)) warnings.push('SERIAL_COM 格式无效（应为 COMn）: ' + serialCom);
  const powerCom = String(parsed.powerCom ?? env.D21X_POWER_COM ?? env.POWER_COM ?? bench.POWER_COM ?? 'COM5').trim().toUpperCase();

  const upgcmdPath = aiburnDir ? path.join(aiburnDir, 'upgcmd.exe') : null;
  const upgcmdExists = !!upgcmdPath && d.exists(upgcmdPath);
  const relayPath = path.join(publicDir, 'relay.ps1');
  const relayExists = d.exists(relayPath);
  const psExe = parsed.ps ?? env.D21X_PS ?? 'powershell.exe';

  let helperPath;
  if (installed) helperPath = 'logs/hm2b/' + runId + '/driver-batch/aiburn.mjs';
  else {
    const rel = path.relative(projectRoot, scriptPath).replaceAll('\\', '/');
    helperPath = rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel : scriptPath;
  }
  const helperDisplay = /\s/.test(helperPath) ? '"' + helperPath + '"' : helperPath;
  const helperCommand = 'node ' + helperDisplay;

  if (!iniExists) warnings.push('找不到 AiBurn.ini：' + (iniPath ?? '（AIBURN_DIR 未配置）'));

  return {
    projectRoot,
    projectSource,
    installed,
    runId,
    scriptPath,
    helperPath,
    helperDisplay,
    helperCommand,
    cwd,
    platform: d.platform,
    benchEnvPath,
    benchEnvExists,
    bench,
    aiburnDir,
    aiburnDirSource,
    aiburnDirValid,
    logDir,
    logDirSource,
    iniPath,
    iniExists,
    serialCom: /^COM\d+$/.test(serialCom) ? serialCom : (serialCom || ''),
    serialComSource,
    powerCom,
    uartlogDir,
    publicDir,
    upgcmdPath,
    upgcmdExists,
    relayPath,
    relayExists,
    psExe,
    imageOverride: parsed.image ?? null,
    skills: {
      imageDir: path.dirname(aiburnUia),
      serialDir: path.dirname(serialCli),
      aiburnUia,
      d211Uart,
      serialCli,
      uiaExists: d.exists(aiburnUia),
      uartExists: d.exists(d211Uart),
      serialExists: d.exists(serialCli),
    },
    warnings,
  };
}

// ---------------------------------------------------------------------------
// Inspect helpers
// ---------------------------------------------------------------------------
function locateLatestLog(runtime, d) {
  const dir = runtime.logDir;
  if (!dir) return { dir: null, path: null, name: null, size: null, mtimeMs: null };
  let best = null;
  for (const name of d.readDir(dir)) {
    if (!AIBURN_LOG_RE.test(name)) continue;
    const full = path.join(dir, name);
    const st = d.stat(full);
    if (!st || !st.isFile) continue;
    if (!best || st.mtimeMs > best.mtimeMs || (st.mtimeMs === best.mtimeMs && name > best.name)) {
      best = { name, full, mtimeMs: st.mtimeMs, size: st.size };
    }
  }
  if (!best) return { dir, path: null, name: null, size: null, mtimeMs: null };
  return { dir, path: best.full, name: best.name, size: best.size, mtimeMs: best.mtimeMs };
}

function readLogSnapshot(runtime, d) {
  const loc = locateLatestLog(runtime, d);
  const text = loc.path ? d.readText(loc.path) : null;
  const parsed = parseAiBurnLog(text ?? '');
  return { ...loc, exists: text != null, lineCount: parsed.lineCount, parsed, device: parsed.device, burn: parsed.burn };
}

function summarizeSnapshot(snapshot) {
  if (!snapshot) return null;
  return {
    path: snapshot.path ?? null,
    lineCount: snapshot.lineCount ?? null,
    deviceState: snapshot.device?.state ?? 'unknown',
    lastMarker: snapshot.device?.lastMarker ?? null,
    burnState: snapshot.burn?.state ?? 'idle',
  };
}

function inspectSerialhub(runtime, d) {
  const statusPath = path.join(runtime.uartlogDir, 'status.txt');
  const text = d.readText(statusPath);
  const queueDir = path.join(runtime.uartlogDir, 'queue');
  const queueCount = d.readDir(queueDir).filter((name) => /\.cmd$/i.test(name)).length;
  if (text == null) {
    return {
      present: false, alive: false, open: false, fresh: false, stale: false, pid: null, hubPid: null,
      com: null, baud: null, bytes: null, lastrx: null, now: null, ageSeconds: null, queueCount,
      statusPath, logPath: path.join(runtime.uartlogDir, 'live.log'), error: null,
    };
  }
  const st = parseStatus(text);
  const stat = d.stat(statusPath);
  const ageSeconds = stat?.mtimeMs != null ? Math.max(0, Math.round((d.now() - stat.mtimeMs) / 100) / 10) : null;
  const fresh = ageSeconds != null && ageSeconds <= STATUS_FRESH_SECONDS;
  const pidText = String(d.readText(path.join(runtime.uartlogDir, 'hub.pid')) ?? '').trim();
  const hubPid = /^\d+$/.test(pidText) ? Number(pidText) : null;
  const pidMatches = hubPid != null && st.pid != null && hubPid === st.pid;
  return {
    present: true, alive: fresh && pidMatches, open: st.open === true, fresh, stale: !fresh,
    pid: st.pid, hubPid, pidMatches, com: st.com, baud: st.baud, bytes: st.bytes,
    lastrx: st.lastrx, now: st.now, ageSeconds, queueCount, statusPath,
    logPath: st.log ?? path.join(runtime.uartlogDir, 'live.log'), error: null,
  };
}

function readBuildEvidence(runtime, d) {
  const candidates = [path.join(runtime.projectRoot, '.drvport', 'evidence', 'build.json')];
  const latestText = d.readText(path.join(runtime.projectRoot, '.hm2b', 'latest.json'));
  if (latestText) {
    const latest = safeJson(latestText);
    const ids = [];
    if (latest && latest.runs && typeof latest.runs === 'object') {
      for (const value of Object.values(latest.runs)) if (isNonEmpty(value?.latest_run_id)) ids.push(value.latest_run_id);
    }
    if (isNonEmpty(latest?.latest_run_id)) ids.push(latest.latest_run_id);
    ids.sort();
    for (const id of ids.slice(-2)) {
      if (/^[\w.-]+$/.test(id)) candidates.push(path.join(runtime.projectRoot, '.hm2b', 'runs', id, 'evidence', 'build.json'));
    }
  }
  for (const file of candidates) {
    const text = d.readText(file);
    if (!text) continue;
    const data = safeJson(text);
    const facts = data?.facts ?? {};
    const image = typeof facts.image === 'string' && facts.image.trim() ? facts.image.trim() : null;
    let sha = null;
    for (const key of ['sha256', 'image_sha256']) {
      if (typeof facts[key] === 'string' && /^[0-9a-f]{64}$/i.test(facts[key])) { sha = facts[key].toLowerCase(); break; }
    }
    if (!image && !sha) continue;
    const imageAbs = image ? (path.isAbsolute(image) ? image : path.resolve(runtime.projectRoot, image)) : null;
    const exists = imageAbs ? d.exists(imageAbs) : false;
    if (!sha && imageAbs && exists) sha = d.hashFile(imageAbs);
    return { path: file, image, imageAbs, sha256: sha, exists };
  }
  return null;
}

function newestPublicImage(runtime, d) {
  let best = null;
  for (const name of d.readDir(runtime.publicDir)) {
    if (!/\.img$/i.test(name)) continue;
    const full = path.join(runtime.publicDir, name);
    const st = d.stat(full);
    if (!st || !st.isFile) continue;
    if (!best || st.mtimeMs > best.mtimeMs) best = { name, full, mtimeMs: st.mtimeMs, size: st.size };
  }
  return best;
}

// ---------------------------------------------------------------------------
// inspectState — read-only snapshot (deps.exec injectable for tests)
// ---------------------------------------------------------------------------
export function inspectState(runtime, deps = {}) {
  const d = makeDeps(deps);
  const nowMs = d.now();
  const warnings = [...(runtime.warnings ?? [])];

  // 1. AiBurn process (Get-Process only; never Stop-Process)
  let processInfo;
  {
    const cmd = '$p = Get-Process AiBurn -ErrorAction SilentlyContinue; if ($p) { $p | Select-Object Id,StartTime,MainWindowTitle,Responding | ConvertTo-Json -Compress }';
    const r = d.exec(runtime.psExe, ['-NoProfile', '-Command', cmd], { timeoutMs: 15000 });
    if (!r.ok) {
      processInfo = { running: null, pids: [], title: null, startTime: null, responding: null, error: r.error || ('PowerShell 退出码 ' + r.code) };
      warnings.push('无法确认 AiBurn 进程状态：' + processInfo.error);
    } else {
      processInfo = parseProcessOutput(r.stdout);
      if (processInfo.error) warnings.push('无法解析 AiBurn 进程输出：' + processInfo.error);
    }
  }

  // 2. Latest AiBurn log
  const loc = locateLatestLog(runtime, d);
  const logText = loc.path ? d.readText(loc.path) : null;
  const parsed = parseAiBurnLog(logText ?? '');
  const logInfo = {
    path: loc.path ?? null,
    dir: loc.dir ?? null,
    fileName: loc.name ?? null,
    exists: logText != null,
    size: loc.size ?? null,
    mtimeMs: loc.mtimeMs ?? null,
    ageSeconds: loc.mtimeMs != null ? Math.max(0, Math.round((nowMs - loc.mtimeMs) / 100) / 10) : null,
    lineCount: parsed.lineCount,
    firstTs: parsed.firstTs,
    lastTs: parsed.lastTs,
    parseCount: parsed.parseCount,
    lastParse: parsed.lastParse,
    parses: parsed.parses,
    burnCounts: parsed.burn.count,
    errorSamples: parsed.errorSamples,
    rawTail: logText != null ? tailText(logText, 14, 1400) : null,
  };

  // 3. Boot ROM via upgcmd -l (secondary signal only)
  let bootRom;
  if (!runtime.upgcmdExists) {
    bootRom = { available: false, ok: false, present: null, count: null, bootStage: null, bootRom: null, busPort: null, error: 'upgcmd.exe 不存在', rawTail: null };
  } else {
    const exeWin = toWindowsPath(runtime.upgcmdPath).replaceAll("'", "''");
    const r = d.exec(runtime.psExe, ['-NoProfile', '-Command', `& '${exeWin}' -l`], { timeoutMs: 20000 });
    if (!r.ok) {
      bootRom = {
        available: true, ok: false, present: null, count: null, bootStage: null, bootRom: null, busPort: null,
        error: r.error || ('upgcmd 退出码 ' + r.code), rawTail: truncate((r.stdout ?? '') + '\n' + (r.stderr ?? ''), 500),
      };
    } else {
      const list = parseBootRomList(r.stdout);
      bootRom = { available: true, ok: true, ...list };
    }
  }

  // 4. serialhub status (read-only)
  const serialhub = inspectSerialhub(runtime, d);

  // 5. Target image / parsed image / content matching
  const iniText = runtime.iniPath ? d.readText(runtime.iniPath) : null;
  const iniImage = iniText != null ? parseIniImagePath(iniText) : null;
  const iniFile = iniImage ? fileInfo(iniImage.imagePath, runtime, d) : null;
  const buildEvidence = readBuildEvidence(runtime, d);

  let target;
  if (runtime.imageOverride) {
    const f = fileInfo(runtime.imageOverride, runtime, d);
    target = {
      source: 'cli', path: runtime.imageOverride, name: basenameAny(runtime.imageOverride),
      sha256: f.sha256, shaSource: f.sha256 ? 'cli-file' : null, exists: f.exists, fsPath: f.fsPath, size: f.size, missing: !f.exists,
    };
  } else if (buildEvidence && (buildEvidence.sha256 || buildEvidence.image)) {
    const name = buildEvidence.image ? basenameAny(buildEvidence.image) : (iniImage?.imageName ?? null);
    const publicTarget = name ? path.join(runtime.publicDir, name) : null;
    const candidates = [];
    if (publicTarget) candidates.push(publicTarget);
    if (iniImage?.imagePath) candidates.push(iniImage.imagePath);
    let chosen = candidates.find((c) => d.exists(c)) ?? candidates[0] ?? null;
    let f = chosen ? fileInfo(chosen, runtime, d) : null;
    if ((!f || !f.exists) && buildEvidence.imageAbs && buildEvidence.exists) {
      f = fileInfo(buildEvidence.imageAbs, runtime, d);
    }
    const sha = buildEvidence.sha256 ?? f?.sha256 ?? null;
    target = {
      source: 'build-evidence', path: chosen, name,
      sha256: sha, shaSource: buildEvidence.sha256 ? 'build-evidence' : (f?.sha256 ? 'file' : null),
      exists: !!(f?.exists || buildEvidence.exists), fsPath: f?.fsPath ?? buildEvidence.imageAbs ?? null,
      size: f?.size ?? null, missing: false, buildEvidence,
    };
  } else if (iniImage) {
    const f = iniFile ?? fileInfo(iniImage.imagePath, runtime, d);
    target = {
      source: 'ini', path: iniImage.imagePath, name: iniImage.imageName, sha256: f?.sha256 ?? null,
      shaSource: f?.sha256 ? 'ini-file' : null, exists: !!f?.exists, fsPath: f?.fsPath ?? null, size: f?.size ?? null, missing: false,
    };
  } else {
    const newest = newestPublicImage(runtime, d);
    if (newest) {
      const sha = d.hashFile(newest.full);
      target = {
        source: 'public-newest', path: newest.full, name: newest.name, sha256: sha, shaSource: sha ? 'public' : null,
        exists: true, fsPath: newest.full, size: newest.size, missing: false,
      };
    } else {
      target = { source: 'none', path: null, name: null, sha256: null, shaSource: null, exists: false, fsPath: null, size: null, missing: false };
    }
  }

  const p = parsed.lastParse;
  let parsedImage = null;
  if (p) {
    const f = fileInfo(p.imagePath, runtime, d);
    parsedImage = {
      line: p.line, ts: p.ts, path: p.imagePath, name: p.imageName,
      boardType: p.boardType, socType: p.socType, imageVersion: p.imageVersion,
      storageType: p.storageType, metaCount: p.metaCount, complete: p.complete === true,
      exists: f.exists, fsPath: f.fsPath, size: f.size, sha256: f.sha256,
    };
  }

  const targetName = target.name ?? null;
  const parsedName = parsedImage?.name ?? null;
  const targetSha = target.sha256 ?? null;
  const parsedSha = parsedImage?.sha256 ?? null;
  const targetMissing = target.missing === true;
  const reasons = [];
  let matchesTarget = false;
  let basis = 'none';
  if (!parsedImage) reasons.push('not-parsed');
  else if (!parsedImage.complete) reasons.push('parse-incomplete');
  if (targetMissing) reasons.push('target-image-missing');
  if (!targetName) reasons.push('no-target');
  if (!targetMissing && parsedImage && parsedImage.complete && targetName) {
    if (parsedSha && targetSha) {
      matchesTarget = parsedSha === targetSha;
      basis = matchesTarget ? 'sha256' : 'mismatch';
    } else if (parsedName) {
      matchesTarget = parsedName.toLowerCase() === targetName.toLowerCase();
      basis = matchesTarget ? 'basename' : 'mismatch';
    }
    if (!matchesTarget) reasons.push('image-mismatch');
  }
  const sameName = !!(parsedName && targetName && parsedName.toLowerCase() === targetName.toLowerCase());
  const alias = matchesTarget && basis === 'sha256' && !sameName;
  const targetReady = parsedImage?.complete === true && matchesTarget && !targetMissing && !!targetName;
  const image = {
    target, parsed: parsedImage, targetReady, matchesTarget, basis, alias, sameName,
    targetName, parsedName, targetSha256: targetSha, parsedSha256: parsedSha,
    reasons,
    ini: { path: runtime.iniPath, exists: runtime.iniExists === true, imagePath: iniImage?.imagePath ?? null, imageName: iniImage?.imageName ?? null, file: iniFile },
    buildEvidence,
  };
  if (alias) warnings.push(`日志解析文件名（${parsedName}）与目标文件名（${targetName}）不同，但内容 sha256 相同，按同一镜像处理`);

  // 6. Assemble state
  const device = parsed.device;
  const burn = parsed.burn;
  const state = {
    schema: SCHEMA,
    generatedAt: new Date(nowMs).toISOString(),
    runtime: {
      projectRoot: runtime.projectRoot,
      projectSource: runtime.projectSource,
      installed: runtime.installed,
      runId: runtime.runId,
      helperPath: runtime.helperPath,
      helperCommand: runtime.helperCommand,
      aiburnDir: runtime.aiburnDir,
      aiburnDirSource: runtime.aiburnDirSource,
      aiburnDirValid: runtime.aiburnDirValid,
      logDir: runtime.logDir,
      logDirSource: runtime.logDirSource,
      iniPath: runtime.iniPath,
      iniExists: runtime.iniExists,
      serialCom: runtime.serialCom,
      serialComSource: runtime.serialComSource,
      powerCom: runtime.powerCom,
      uartlogDir: runtime.uartlogDir,
      publicDir: runtime.publicDir,
      benchEnvPath: runtime.benchEnvPath,
      benchEnvExists: runtime.benchEnvExists,
      upgcmdPath: runtime.upgcmdPath,
      upgcmdExists: runtime.upgcmdExists,
      relayPath: runtime.relayPath,
      relayExists: runtime.relayExists,
      psExe: runtime.psExe,
      imageOverride: runtime.imageOverride,
      skills: {
        aiburnUia: runtime.skills.aiburnUia,
        d211Uart: runtime.skills.d211Uart,
        serialCli: runtime.skills.serialCli,
        uiaExists: runtime.skills.uiaExists,
        uartExists: runtime.skills.uartExists,
        serialExists: runtime.skills.serialExists,
      },
    },
    process: processInfo,
    log: logInfo,
    device,
    deviceConnected: device.connected === true,
    burn,
    burnState: burn.state,
    lastBurnSuccess: burn.lastSuccess,
    image,
    targetReady,
    bootRom,
    serialhub,
    warnings,
  };

  const classification = classifyState(state);
  state.ready = classification.ready;
  state.classification = classification;
  state.recommended = classification.recommended;
  return state;
}

// ---------------------------------------------------------------------------
// Classification / decision matrix (pure)
// ---------------------------------------------------------------------------
function imageReasons(image) {
  const reasons = Array.isArray(image?.reasons) && image.reasons.length ? [...image.reasons] : [];
  if (!reasons.length) reasons.push('target-not-ready');
  return reasons;
}

const RELOAD_HINT = '先在 AiBurn 重载目标镜像（aiburn-uia.ps1 -Action reload -Name "<目标镜像 Windows 路径>"；仅首次换镜像名才允许一次控制性 ini reload），再 --check / --start-burn；本助手不会改 ini 或重启 AiBurn。';

export function classifyState(state) {
  const proc = state?.process ?? {};
  const log = state?.log ?? {};
  const dev = state?.device ?? {};
  const burn = state?.burn ?? {};
  const image = state?.image ?? {};
  const processRunning = proc.running === undefined ? null : proc.running;
  const logExists = log.exists === true;
  const deviceState = dev.state ?? 'unknown';
  const connected = deviceState === 'connected';
  const burnState = burn.state ?? 'idle';
  const targetReady = image.targetReady === true;
  const alreadySucceeded = burnState === 'success' && connected && burn.successOnCurrentConnection === true;
  const warnings = [...(state?.warnings ?? [])];
  if (processRunning === null && proc.error) warnings.push('无法确认 AiBurn 进程状态：' + proc.error);

  const blockers = [];
  let status;
  let ready = false;
  let recommended;

  if (processRunning === false) {
    status = 'aiburn-down';
    blockers.push('aiburn-not-running');
    recommended = {
      kind: 'manual-aiburn', command: null,
      label: 'AiBurn 进程未运行：请人工在 Windows 侧启动 AiBurn（由用户操作/双击快捷方式）',
      hint: '本助手不会杀或重启 AiBurn；启动后重跑 --check。',
    };
  } else if (!logExists) {
    status = 'no-log';
    blockers.push('log-missing');
    recommended = {
      kind: 'manual-log', command: null,
      label: '找不到 AiBurn 日志：确认 AIBURN_DIR/log 与 AiBurn 是否运行',
      hint: '本助手不会重启 AiBurn；核对 bench.env AIBURN_DIR / --aiburn-dir 后重跑 --check。',
    };
  } else if (burnState === 'burning') {
    status = 'burning';
    blockers.push('burn-active');
    recommended = {
      kind: 'wait-burning', command: '--check',
      label: '烧录进行中（Start burn online 之后尚无成功/失败标记）：不要重复点击开始，也不要发 aicupg',
      hint: '等待后用 --check 复核；若长期停在烧录中，查看 AiBurn 窗口与日志，必要时再人工处理。',
    };
  } else if (alreadySucceeded) {
    status = 'already-succeeded';
    blockers.push('already-succeeded');
    recommended = {
      kind: 'already-succeeded', command: null,
      label: '当前连接已烧录成功，不重复烧录',
      hint: '如需再次烧录：先 --reenter-brom 重新进 BROM，再 --start-burn（或 --recover --start）。',
    };
  } else if (connected && !targetReady) {
    status = 'target-mismatch';
    for (const reason of imageReasons(image)) blockers.push(reason);
    recommended = {
      kind: 'manual-reload', command: null,
      label: '设备已连接，但目标镜像未解析/不一致（' + imageReasons(image).join(', ') + '）：尚未开始烧录',
      hint: RELOAD_HINT,
    };
  } else if (connected && targetReady) {
    status = 'ready';
    ready = true;
    recommended = {
      kind: 'recover-start', command: '--recover --start',
      label: '就绪：设备已连接且目标镜像已解析，可开始烧录',
      hint: '执行 --recover --start（或已连接时直接 --start-burn）；不会重启 AiBurn，烧完后自动恢复 serialhub 并探测 shell/version。',
    };
  } else if (deviceState === 'connecting') {
    status = 'connecting';
    blockers.push('device-connecting');
    recommended = {
      kind: 'wait-connecting', command: '--check',
      label: '设备正在连接（已枚举/尝试连接，尚未确认 status true）：先等待并 --check 复核',
      hint: '等待数秒后重跑 --check；若持续停在连接中，再 --recover --start（不会在正在连接时抢先发 aicupg）。',
    };
  } else {
    status = 'disconnected';
    blockers.push('device-not-connected');
    recommended = {
      kind: 'recover', command: '--recover --start',
      label: '设备未连接：执行 --recover --start（停 serialhub → 发 aicupg → 等 AiBurn 自动连接 → 开始烧录；不会重启 AiBurn）',
      hint: '若串口发送失败/板子卡死，可加 --allow-power-cycle（最多一次继电器断电/上电）；仍不行再人工按 K2(iBOOT)→K1(RESET)。',
    };
  }

  let message;
  switch (status) {
    case 'ready': message = '就绪：AiBurn 运行中，设备已连接，目标镜像已解析（' + (image.basis === 'sha256' ? 'sha256 同内容' : '文件名') + '匹配）'; break;
    case 'already-succeeded': message = '当前连接已烧录成功；不重复烧录'; break;
    case 'burning': message = '烧录进行中（Start burn online 之后尚未见成功/失败标记）'; break;
    case 'connecting': message = '设备正在连接（已枚举/尝试连接，尚未确认 status true）'; break;
    case 'disconnected': message = '设备未连接' + (dev.lastMarker?.text ? '（最后设备标记: ' + dev.lastMarker.text + '，第 ' + dev.lastMarker.line + ' 行）' : '（日志中无连接记录）'); break;
    case 'target-mismatch': message = '设备已连接，但目标镜像未解析/不一致（' + imageReasons(image).join(', ') + '）'; break;
    case 'aiburn-down': message = 'AiBurn 进程未运行' + (proc.error ? '（' + proc.error + '）' : ''); break;
    case 'no-log': message = '找不到 AiBurn 日志（' + (log.dir ?? '日志目录未知') + '）'; break;
    default: message = '状态未知'; break;
  }

  recommended = { ...recommended, reason: message };
  const helperCommand = state?.runtime?.helperCommand ?? null;
  if (recommended.command && helperCommand) recommended.invocation = helperCommand + ' ' + recommended.command;
  else recommended.invocation = null;

  return { state: status, status, ready, blockers, warnings, recommended, message };
}

export function recommendAction(state) {
  return classifyState(state).recommended;
}

/** Decide whether --start-burn may click "开始". Never allows duplicate active/success burns. */
export function decideStart(state) {
  const proc = state?.process ?? {};
  const log = state?.log ?? {};
  const dev = state?.device ?? {};
  const burn = state?.burn ?? {};
  const image = state?.image ?? {};
  const burnState = burn.state ?? 'idle';
  const connected = dev.state === 'connected';
  const alreadySucceeded = burnState === 'success' && connected && burn.successOnCurrentConnection === true;
  const base = { allowed: false, reason: null, exitCode: EXIT.FAILED, message: '', nextSteps: [] };

  if (proc.running === false) {
    return { ...base, reason: 'aiburn-not-running', message: 'AiBurn 进程未运行，无法 UIA 点击「开始」；请人工启动 AiBurn（本助手不杀/不重启 AiBurn）' };
  }
  if (log.exists !== true) {
    return { ...base, reason: 'log-missing', message: '找不到 AiBurn 日志，无法确认烧录状态；未点击开始' };
  }
  if (burnState === 'burning') {
    return { ...base, reason: 'already-burning', message: '日志显示烧录已在进行（Start burn online 之后尚无成功/失败标记）；拒绝重复点击「开始」。请等待后用 --check 复核', nextSteps: ['等待后执行 --check'] };
  }
  if (alreadySucceeded) {
    return {
      ...base, reason: 'already-succeeded', exitCode: EXIT.OK,
      message: '当前连接已烧录成功（Burn online successfully! 之后无新连接）；不重复烧录。如需重烧先 --reenter-brom 再 --start-burn',
      nextSteps: ['（无需操作）当前连接已烧录成功；如需重烧先 --reenter-brom，再 --start-burn'],
    };
  }
  if (!connected) {
    return { ...base, reason: 'not-connected', exitCode: EXIT.NOT_CONNECTED, message: '设备未连接（最后设备标记: ' + (dev.lastMarker?.text ?? '无') + '）；拒绝开始烧录；先执行 --recover --start' };
  }
  if (image.targetReady !== true) {
    const reason = image.target?.missing === true ? 'target-image-missing'
      : (imageReasons(image).includes('not-parsed') || imageReasons(image).includes('parse-incomplete') ? 'target-not-parsed' : 'target-mismatch');
    return {
      ...base, reason, message: '目标镜像未解析/不一致（' + imageReasons(image).join(', ') + '）；拒绝开始烧录。' + RELOAD_HINT,
      nextSteps: [RELOAD_HINT],
    };
  }
  return { ...base, allowed: true, reason: null, exitCode: EXIT.OK, message: '设备已连接且目标镜像已解析，允许开始烧录' };
}

/**
 * Recovery decision matrix (pure). `terminal` means no reconnect attempt is needed:
 *  - ready / already-succeeded / burning / target-mismatch / aiburn-down / no-log
 * Non-terminal: `connect` (stop hub → aicupg → wait) or `grace-wait` (device is
 * already enumerating; wait briefly before sending anything).
 */
export function decideRecovery(state, options = {}) {
  const start = options.start === true;
  const cls = classifyState(state);
  const common = { state: cls.state, ready: cls.ready, message: cls.message, recommended: cls.recommended };
  switch (cls.state) {
    case 'ready':
      return {
        ...common, action: start ? 'start-burn' : 'ready', terminal: true, exitCode: EXIT.OK,
        startAfterConnect: start,
        message: start ? '设备已连接且目标镜像已解析：开始烧录' : '设备已连接且目标镜像已解析：就绪（未开始烧录）',
      };
    case 'already-succeeded':
      return { ...common, action: 'already-succeeded', terminal: true, exitCode: EXIT.OK, startAfterConnect: false };
    case 'burning':
      return { ...common, action: 'wait-burning', terminal: true, exitCode: start ? EXIT.FAILED : EXIT.OK, startAfterConnect: false };
    case 'target-mismatch':
      return { ...common, action: 'manual-reload', terminal: true, exitCode: EXIT.FAILED, startAfterConnect: false };
    case 'aiburn-down':
      return { ...common, action: 'manual-aiburn', terminal: true, exitCode: EXIT.FAILED, startAfterConnect: false };
    case 'no-log':
      return { ...common, action: 'manual-log', terminal: true, exitCode: EXIT.FAILED, startAfterConnect: false };
    case 'connecting':
      return { ...common, action: 'grace-wait', terminal: false, exitCode: EXIT.OK, startAfterConnect: start };
    case 'disconnected':
    default:
      return { ...common, action: 'connect', terminal: false, exitCode: EXIT.OK, startAfterConnect: start };
  }
}

// ---------------------------------------------------------------------------
// Action helpers (exec-injectable; used by run* below)
// ---------------------------------------------------------------------------
function scriptParams(winPath, params) {
  return ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', winPath, ...params];
}

function resolveWindowsScript(runtime, d, name) {
  const src = name === 'aiburn-uia.ps1' ? runtime.skills?.aiburnUia : runtime.skills?.d211Uart;
  const dest = path.join(runtime.publicDir, name);
  const destWin = toWindowsPath(dest);
  const srcText = src ? d.readText(src) : null;
  const dstText = d.readText(dest);
  if (srcText != null) {
    if (dstText !== srcText) {
      if (d.writeText(dest, srcText)) return { winPath: destWin, path: dest, copied: true, source: src };
      if (dstText == null) return { winPath: null, path: dest, copied: false, error: '无法写入 ' + dest + '（且 Public 无现有副本）' };
    }
    return { winPath: destWin, path: dest, copied: false, source: src };
  }
  if (dstText != null) return { winPath: destWin, path: dest, copied: false, source: dest };
  return { winPath: null, path: dest, copied: false, error: '缺少脚本 ' + name + '（项目 skills 与 Public 均不可用）' };
}

function serialEnv(runtime, d) {
  return {
    ...(d.env ?? process.env),
    WINPUB: runtime.publicDir,
    UART_HUB_DIR: runtime.uartlogDir,
    SERIAL_COM: runtime.serialCom,
    BOARD_PORT: runtime.serialCom,
    NO_WEB: '1',
  };
}

function invokeSerial(runtime, d, args, timeoutMs = 45000) {
  return d.exec(runtime.skills.serialCli, args, { env: serialEnv(runtime, d), timeoutMs });
}

async function stopSerialHub(runtime, d, note, flow) {
  const hub = inspectSerialhub(runtime, d);
  if (!hub.present && !hub.alive && !hub.open) {
    flow.actions.push({ action: 'serial.stop', ok: true, skipped: true, detail: 'serialhub 未运行，无需停止' });
    return { ok: true, skipped: true, hub };
  }
  if (!runtime.skills.serialExists || !d.exists(runtime.skills.serialCli)) {
    flow.actions.push({ action: 'serial.stop', ok: false, detail: 'serial 脚本缺失，无法停止 serialhub', hub: { alive: hub.alive, open: hub.open, pid: hub.pid } });
    note('警告：serialhub 可能占用 ' + (runtime.serialCom || hub.com || 'COM') + '，但 serial 脚本缺失，无法停止');
    return { ok: false, error: 'serial-cli-missing', hub };
  }
  note('停止 serialhub 释放串口 ' + (runtime.serialCom || hub.com || '?') + '（serial stop）...');
  const r = invokeSerial(runtime, d, ['stop'], 30000);
  const out = truncate((r.stdout ?? '') + '\n' + (r.stderr ?? ''), 300).trim();
  await d.sleep(800);
  const after = inspectSerialhub(runtime, d);
  const ok = r.ok || !after.alive;
  flow.actions.push({ action: 'serial.stop', ok, detail: out || (ok ? 'serialhub 已停' : 'serial stop 失败'), serialhub: { alive: after.alive, open: after.open } });
  if (ok) note('  serialhub 已停（串口已释放）');
  else note('  警告：serial stop 失败：' + out);
  return { ok, hub: after, output: out };
}

async function sendAicupg(runtime, d, note, flow) {
  const script = resolveWindowsScript(runtime, d, 'd211-uart.ps1');
  const failBase = { attempted: false, sent: false, ok: false, txSent: false, openFail: false, ioError: false, rxEmpty: false, rxOk: false, raw: '', error: null };
  if (!script.winPath) {
    const res = { ...failBase, error: script.error ?? 'd211-uart.ps1 缺失' };
    flow.actions.push({ action: 'uart.send-aicupg', ok: false, detail: res.error });
    return res;
  }
  const outWin = toWindowsPath(path.join(runtime.publicDir, 'uart_aiburn_tx.log'));
  note('通过 ' + runtime.serialCom + ' 发送 aicupg（板子自动重启进 BROM）...');
  const r = d.exec(runtime.psExe, scriptParams(script.winPath, ['-Action', 'send', '-Com', runtime.serialCom, '-Cmd', 'aicupg', '-WaitSec', '3', '-Out', outWin]), { timeoutMs: 30000 });
  const raw = ((r.stdout ?? '') + '\n' + (r.stderr ?? '')).trim();
  const txSent = /TX SENT:\s*aicupg/i.test(raw);
  const openFail = /OPEN FAIL/i.test(raw);
  const ioError = /IO ERROR/i.test(raw);
  const rxEmpty = /RX EMPTY/i.test(raw);
  const rxOk = /RX OK:/i.test(raw);
  const sent = r.ok && txSent && !openFail && !ioError;
  const res = {
    attempted: true, sent, ok: sent, txSent, openFail, ioError, rxEmpty, rxOk,
    raw: truncate(raw, 500), exitCode: r.code ?? null,
    error: sent ? null : (openFail ? 'OPEN FAIL（串口打不开）' : ioError ? 'IO ERROR' : (!txSent ? '未见到 TX SENT（可能超时/脚本缺失/串口异常）' : '发送失败')),
  };
  flow.actions.push({
    action: 'uart.send-aicupg', ok: sent, detail: truncate(raw, 300),
    txSent, openFail, ioError, rxEmpty, rxOk, com: runtime.serialCom,
  });
  if (sent) note('  aicupg 已发送' + (rxEmpty ? '（RX EMPTY：板子未回显，若在 shell 中属正常）' : (rxOk ? '（有回显）' : '')));
  else note('  aicupg 发送失败：' + res.error);
  return res;
}

async function performPowerCycle(runtime, d, note, flow) {
  const cooldownMs = 2000;
  const steps = [];
  if (!d.exists(runtime.relayPath)) {
    const res = { ok: false, port: runtime.powerCom, steps, cooldownMs, error: 'relay.ps1 不存在: ' + runtime.relayPath };
    if (flow) flow.actions.push({ action: 'relay.power-cycle', ok: false, detail: res.error });
    return res;
  }
  const relayWin = toWindowsPath(runtime.relayPath);
  note('电源循环（继电器 ' + runtime.powerCom + '，仅一次）：断电 A00100A1 → 冷却 ' + cooldownMs + 'ms → 上电 A00101A2');
  const write = (hex) => {
    const r = d.exec(runtime.psExe, scriptParams(relayWin, ['-Port', runtime.powerCom, '-Hex', hex]), { timeoutMs: 20000 });
    const out = ((r.stdout ?? '') + '\n' + (r.stderr ?? '')).trim();
    const ok = r.ok && /WROTE\s+[0-9A-Fa-f]+\s*->/i.test(out);
    steps.push({ hex, ok, output: truncate(out, 200) });
    return ok;
  };
  const offOk = write('A00100A1');
  await d.sleep(cooldownMs);
  const onOk = write('A00101A2');
  await d.sleep(1000);
  const ok = offOk && onOk;
  const res = { ok, port: runtime.powerCom, steps, cooldownMs, error: ok ? null : (offOk ? '上电写入失败（A00101A2）' : '断电写入失败（A00100A1）') };
  if (flow) flow.actions.push({ action: 'relay.power-cycle', ok, detail: steps.map((s) => s.hex + ':' + (s.ok ? 'ok' : 'fail')).join(' '), steps });
  note('  电源循环' + (ok ? '完成' : '失败：' + res.error));
  return res;
}

function readLogTail(runtime, d, maxLines = 12) {
  const loc = locateLatestLog(runtime, d);
  if (!loc.path) return '';
  return tailText(d.readText(loc.path) ?? '', maxLines, 1200);
}

function buildManualHint(state, flow, runtime, d) {
  return {
    action: 'K2+iBOOT+K1 RESET',
    text: '最后手段（人工按键）：按住 K2(iBOOT/U-Boot 键) → 短按 K1(RESET) → 松开 K2，让板子进入 Boot ROM；随后重跑 --check（已连接则 --start-burn 或 --recover --start）。仍然不要重启/杀 AiBurn。',
    steps: ['按住 K2（iBOOT / U-Boot 键）不放', '短按一下 K1（RESET）', '松开 K2', '等 3-5 秒后重跑 --check / --recover --start'],
    evidence: {
      deviceState: state.device?.state ?? 'unknown',
      lastMarker: state.device?.lastMarker ?? null,
      logPath: state.log?.path ?? null,
      logTail: readLogTail(runtime, d, 12),
      send: flow.send ? { sent: flow.send.sent, txSent: flow.send.txSent, openFail: flow.send.openFail, ioError: flow.send.ioError, rxEmpty: flow.send.rxEmpty, raw: flow.send.raw } : null,
      sendRetry: flow.sendRetry ? { sent: flow.sendRetry.sent, openFail: flow.sendRetry.openFail, raw: flow.sendRetry.raw } : null,
      powerCycle: flow.powerCycle ? { ok: flow.powerCycle.ok, port: flow.powerCycle.port, steps: flow.powerCycle.steps } : null,
      bootRom: state.bootRom ? { present: state.bootRom.present, bootStage: state.bootRom.bootStage, bootRom: state.bootRom.bootRom } : null,
      serialhub: { alive: state.serialhub?.alive ?? false, open: state.serialhub?.open ?? false, com: state.serialhub?.com ?? null },
    },
  };
}

async function pollSnapshot(runtime, d, { timeoutMs, intervalMs = 500, predicate, onTick }) {
  const deadline = d.now() + Math.max(0, timeoutMs);
  const maxIterations = Math.max(2, Math.ceil(Math.max(1, timeoutMs) / Math.max(1, intervalMs)) + 3);
  let snap = readLogSnapshot(runtime, d);
  for (let i = 0; i < maxIterations; i++) {
    if (onTick) onTick(snap);
    if (predicate(snap)) return { matched: true, snapshot: snap };
    if (d.now() >= deadline) break;
    const step = Math.min(intervalMs, Math.max(0, deadline - d.now()));
    await d.sleep(step);
    snap = readLogSnapshot(runtime, d);
  }
  return { matched: false, snapshot: snap };
}

async function waitForConnect(runtime, d, { baseline, timeoutMs, note }) {
  // Robust against the original race: accept the CURRENT device state (the
  // parser always reflects the LAST marker), not only lines after baseline.
  // A connection that lands just before the baseline is still detected.
  const res = await pollSnapshot(runtime, d, {
    timeoutMs, intervalMs: 1000,
    predicate: (snap) => snap.device?.state === 'connected',
  });
  let detectedAfterBaseline = null;
  if (res.matched && baseline) {
    if (res.snapshot.path !== baseline.path) detectedAfterBaseline = true;
    else detectedAfterBaseline = !!(res.snapshot.device?.lastConnect && res.snapshot.device.lastConnect.line > baseline.lineCount);
  }
  return { connected: res.matched, detectedAfterBaseline, snapshot: res.snapshot };
}

async function waitForBurn(runtime, d, { startLine, deadlineMs, note }) {
  let lastMeta = -1;
  let lastStartNoted = false;
  const res = await pollSnapshot(runtime, d, {
    timeoutMs: Math.max(0, deadlineMs - d.now()),
    intervalMs: 1000,
    predicate: (snap) => {
      const b = snap.burn;
      const started = !!(b.lastStart && b.lastStart.line > startLine);
      return started && (b.state === 'success' || b.state === 'failed');
    },
    onTick: (snap) => {
      const b = snap.burn;
      const started = !!(b.lastStart && b.lastStart.line > startLine);
      if (!started) return;
      if (!lastStartNoted) { lastStartNoted = true; note('  已见 Start burn online（第 ' + b.lastStart.line + ' 行 ' + (b.lastStart.ts ?? '') + '），等待烧录结果...'); }
      if (b.metaSent > 0 && b.metaSent !== lastMeta) {
        lastMeta = b.metaSent;
        note('  进度: Meta ' + b.metaSent + '/' + (b.metaTotal ?? '?') + ' 段已下发');
      }
    },
  });
  const snap = res.snapshot;
  const b = snap.burn;
  const started = !!(b.lastStart && b.lastStart.line > startLine);
  if (started && b.state === 'success') return { outcome: 'success', snapshot: snap };
  if (started && b.state === 'failed') return { outcome: 'failed', snapshot: snap, failure: b.lastFailure };
  return { outcome: 'timeout', snapshot: snap };
}

async function waitSerialOpen(runtime, d, timeoutMs) {
  const deadline = d.now() + timeoutMs;
  const maxIterations = Math.max(2, Math.ceil(Math.max(1, timeoutMs) / 500) + 3);
  for (let i = 0; i < maxIterations; i++) {
    const hub = inspectSerialhub(runtime, d);
    if (hub.present && hub.open) return true;
    if (d.now() >= deadline) break;
    await d.sleep(Math.min(500, Math.max(0, deadline - d.now())));
  }
  return false;
}

async function restartSerialAndProbe(runtime, d, options = {}) {
  const note = d.note ?? (() => {});
  const actions = options.flow?.actions;
  const record = (entry) => { if (actions) actions.push(entry); };
  const result = {
    ok: false, reason: null, message: '',
    serialRestarted: false, serialStarted: false, serialStopOutput: null, serialStartOutput: null,
    serialhub: null, shellPrompt: false, welcome: null, imageVersion: null, builtOn: null, version: null,
    versionRawTail: null, probeAttempts: 0,
  };
  if (!runtime.serialCom) { result.reason = 'missing-serial-com'; result.message = '未配置 SERIAL_COM，跳过串口恢复与 shell/version 探测'; return result; }
  if (!runtime.skills?.serialExists || !d.exists(runtime.skills.serialCli)) {
    result.reason = 'serial-cli-missing'; result.message = '找不到 serial 脚本，跳过串口恢复与 shell/version 探测'; return result;
  }

  note('恢复 serialhub：' + 'serial stop → NO_WEB=1 serial start ' + runtime.serialCom);
  const stopRes = invokeSerial(runtime, d, ['stop'], 30000);
  result.serialStopOutput = truncate((stopRes.stdout ?? '') + '\n' + (stopRes.stderr ?? ''), 300).trim() || null;
  await d.sleep(800);

  let started = false;
  for (let i = 0; i < 2 && !started; i++) {
    note('启动 serialhub：NO_WEB=1 serial start ' + runtime.serialCom + '（第 ' + (i + 1) + ' 次）...');
    const startRes = invokeSerial(runtime, d, ['start', runtime.serialCom], 60000);
    const out = ((startRes.stdout ?? '') + '\n' + (startRes.stderr ?? '')).trim();
    result.serialStartOutput = truncate(out, 400);
    const open = await waitSerialOpen(runtime, d, 12000);
    if (open) { started = true; break; }
    if (/hub 在跑但串口没连上/.test(out)) note('  serialhub 在跑但串口 open=0，等待/重试...');
    if (i === 0) await d.sleep(1200);
  }
  result.serialStarted = started;
  result.serialRestarted = started;
  result.serialhub = inspectSerialhub(runtime, d);
  record({ action: 'serial.stop', ok: stopRes.ok, phase: 'post-burn', detail: result.serialStopOutput ?? 'serialhub 已停' });
  record({ action: 'serial.start', ok: started, phase: 'post-burn', attempts: started ? 1 : 2, output: result.serialStartOutput, com: runtime.serialCom });
  if (!started) {
    result.reason = 'serialhub-not-open';
    result.message = 'serialhub 未能恢复 open=1（' + runtime.serialCom + ' 可能被占用或未连接）；请查 serial status / 屏幕';
    return result;
  }
  note('serialhub 已恢复 open=1；经 hub 发送 version 探测 shell...');

  const liveLog = path.join(runtime.uartlogDir, 'live.log');
  let before = d.readSlice(liveLog, 0).size;
  let accumulated = '';
  const attempts = Math.max(1, options.probeAttempts ?? 3);
  const windowMs = Math.max(1, options.probeWindowMs ?? 8000);
  for (let attempt = 1; attempt <= attempts; attempt++) {
    result.probeAttempts = attempt;
    invokeSerial(runtime, d, ['send', 'version'], 20000);
    const deadline = d.now() + windowMs;
    let found = null;
    const maxIterations = Math.max(2, Math.ceil(windowMs / 500) + 3);
    for (let i = 0; i < maxIterations; i++) {
      const slice = d.readSlice(liveLog, before);
      if (slice.text) { accumulated += slice.text; before = slice.size; }
      const parsedV = parseVersionOutput(accumulated);
      if (parsedV.shellPrompt || parsedV.builtOn || parsedV.welcome) { found = parsedV; break; }
      if (d.now() >= deadline) break;
      await d.sleep(Math.min(500, Math.max(0, deadline - d.now())));
    }
    if (found) {
      result.shellPrompt = found.shellPrompt;
      result.welcome = found.welcome;
      result.imageVersion = found.imageVersion;
      result.builtOn = found.builtOn;
      result.version = found.builtOn;
      result.versionRawTail = found.rawTail;
      result.ok = true;
      result.reason = null;
      result.message = found.builtOn
        ? 'shell 应答，version 回显 Built on ' + found.builtOn
        : (found.shellPrompt ? '检测到 shell 提示符 aic />' : '串口有版本回显');
      record({ action: 'serial.probe-version', ok: true, attempts: result.probeAttempts, builtOn: result.builtOn, shellPrompt: result.shellPrompt });
      return result;
    }
    if (attempt < attempts) {
      note('  第 ' + attempt + ' 次 version 探测无应答，等待设备启动后重试...');
      await d.sleep(1500);
    }
  }
  result.reason = 'shell-no-response';
  result.versionRawTail = tailText(accumulated, 10, 700);
  result.message = '烧录成功但串口 version 探测无应答（连续 ' + attempts + ' 次）；请查看屏幕/串口（serial status / serial tail），稍后重试 --check';
  record({ action: 'serial.probe-version', ok: false, attempts: result.probeAttempts, builtOn: null, shellPrompt: false });
  return result;
}

// ---------------------------------------------------------------------------
// Reconnect attempt shared by --recover and --reenter-brom
// ---------------------------------------------------------------------------
async function attemptReconnect(runtime, d, { waitSec, allowPowerCycle, initialState, flow, note }) {
  const result = { connected: false, attempts: [], send: null, sendRetry: null, powerCycle: null };

  await stopSerialHub(runtime, d, note, flow);

  const initialBaseline = { path: initialState?.log?.path ?? null, lineCount: initialState?.log?.lineCount ?? 0 };
  const send1 = await sendAicupg(runtime, d, note, flow);
  result.send = send1;

  if (send1.sent) {
    note('等待 AiBurn 自动连接（最长 ' + waitSec + 's；接受当前日志里已确认的 connected 状态，避免基线竞态）...');
    const r = await waitForConnect(runtime, d, { baseline: initialBaseline, timeoutMs: waitSec * 1000, note });
    result.attempts.push({ phase: 'after-aicupg', connected: r.connected, detectedAfterBaseline: r.detectedAfterBaseline, snapshot: summarizeSnapshot(r.snapshot) });
    result.connected = r.connected;
    if (r.connected) note('  设备已连接：' + (r.snapshot.device?.lastConnect?.text ?? '') + '（第 ' + (r.snapshot.device?.lastConnect?.line ?? '?') + ' 行）');
    else note('  ' + waitSec + 's 内未见设备连接');
  } else {
    note('  aicupg 未成功发送（' + (send1.openFail ? 'OPEN FAIL' : send1.ioError ? 'IO ERROR' : (send1.error ?? '未知')) + '）');
  }

  if (!result.connected && allowPowerCycle) {
    note('已显式允许 --allow-power-cycle：最多执行一次继电器电源循环...');
    const pc = await performPowerCycle(runtime, d, note, flow);
    result.powerCycle = pc;
    if (pc.ok) {
      const b1 = readLogSnapshot(runtime, d);
      const w1 = await waitForConnect(runtime, d, { baseline: { path: b1.path, lineCount: b1.lineCount }, timeoutMs: waitSec * 1000, note });
      result.attempts.push({ phase: 'after-power-cycle', connected: w1.connected, detectedAfterBaseline: w1.detectedAfterBaseline, snapshot: summarizeSnapshot(w1.snapshot) });
      result.connected = w1.connected;
      if (w1.connected) note('  电源循环后设备已连接（Boot ROM）：' + (w1.snapshot.device?.lastConnect?.text ?? ''));
      if (!result.connected) {
        // Power-cycling a board that still boots to shell needs a fresh aicupg.
        note('  电源循环后仍未连接；若板子已回到 shell，需要再发一次 aicupg...');
        const send2 = await sendAicupg(runtime, d, note, flow);
        result.sendRetry = send2;
        if (send2.sent) {
          const b2 = readLogSnapshot(runtime, d);
          const w2 = await waitForConnect(runtime, d, { baseline: { path: b2.path, lineCount: b2.lineCount }, timeoutMs: waitSec * 1000, note });
          result.attempts.push({ phase: 'after-aicupg-retry', connected: w2.connected, detectedAfterBaseline: w2.detectedAfterBaseline, snapshot: summarizeSnapshot(w2.snapshot) });
          result.connected = w2.connected;
          if (w2.connected) note('  aicupg 重发后设备已连接：' + (w2.snapshot.device?.lastConnect?.text ?? ''));
        }
      }
    } else {
      note('  电源循环失败：' + (pc.error ?? '未知'));
    }
  }
  return result;
}

// ---------------------------------------------------------------------------
// Result helpers
// ---------------------------------------------------------------------------
function actionSummary(state) {
  return {
    deviceConnected: state?.deviceConnected === true,
    deviceState: state?.device?.state ?? 'unknown',
    targetReady: state?.image?.targetReady === true,
    burnState: state?.burn?.state ?? 'idle',
    processRunning: state?.process?.running ?? null,
    logPath: state?.log?.path ?? null,
    logLineCount: state?.log?.lineCount ?? null,
    lastBurnSuccess: state?.burn?.lastSuccess ?? null,
    lastBurnStart: state?.burn?.lastStart ?? null,
  };
}

// ---------------------------------------------------------------------------
// --check (strictly read-only; always exit 0)
// ---------------------------------------------------------------------------
export async function runCheck(runtime, deps = {}) {
  const d = makeDeps(deps);
  const state = inspectState(runtime, d);
  const cls = state.classification;
  const nextSteps = [];
  if (state.recommended.command && state.recommended.invocation) nextSteps.push(state.recommended.invocation);
  if (cls.state === 'target-mismatch') nextSteps.push(RELOAD_HINT);
  if (cls.state === 'aiburn-down') nextSteps.push('请人工在 Windows 侧启动 AiBurn（本助手不会杀/重启 AiBurn），然后重跑 --check');
  if (cls.state === 'disconnected' || cls.state === 'connecting') nextSteps.push('若需自动恢复并续烧：' + runtime.helperCommand + ' --recover --start');
  return {
    schema: SCHEMA,
    mode: 'check',
    generatedAt: new Date(d.now()).toISOString(),
    readonly: true,
    exitCode: EXIT.OK,
    ok: true,
    status: cls.status,
    ready: state.ready,
    deviceConnected: state.deviceConnected,
    deviceState: state.device.state,
    burnState: state.burn.state,
    targetReady: state.targetReady,
    processRunning: state.process.running,
    lastBurnSuccess: state.burn.lastSuccess,
    recommendedCommand: state.recommended.command ?? null,
    recommendedInvocation: state.recommended.invocation ?? null,
    message: cls.message,
    nextSteps,
    classification: cls,
    state,
  };
}

// ---------------------------------------------------------------------------
// --recover
// ---------------------------------------------------------------------------
function recoverResult(runtime, d, flow, state, extra) {
  return {
    schema: SCHEMA,
    mode: 'recover',
    generatedAt: new Date(d.now()).toISOString(),
    status: extra.status,
    ok: extra.exitCode === EXIT.OK && extra.ok !== false,
    exitCode: extra.exitCode,
    reason: extra.reason ?? null,
    started: extra.started === true,
    burned: extra.burned === true,
    message: extra.message,
    nextSteps: extra.nextSteps ?? [],
    ...actionSummary(state),
    send: flow.send ?? null,
    sendRetry: flow.sendRetry ?? null,
    powerCycle: flow.powerCycle ?? null,
    attempts: flow.attempts ?? [],
    manualHint: extra.manualHint ?? null,
    actions: flow.actions,
    state,
  };
}

function startResult(runtime, d, flow, state, extra) {
  return {
    schema: SCHEMA,
    mode: 'start-burn',
    generatedAt: new Date(d.now()).toISOString(),
    status: extra.status,
    ok: extra.ok === true,
    exitCode: extra.exitCode,
    reason: extra.reason ?? null,
    started: extra.started === true,
    burned: extra.burned === true,
    message: extra.message,
    nextSteps: extra.nextSteps ?? [],
    ...actionSummary(state),
    actions: flow.actions,
    startAttempts: flow.startAttempts ?? 0,
    burn: extra.burn ?? null,
    bootCheck: extra.bootCheck ?? null,
    failure: extra.failure ?? null,
    startOutput: extra.startOutput ?? null,
    logTail: extra.logTail ?? null,
    state,
  };
}

function reenterResult(runtime, d, flow, state, extra) {
  return {
    schema: SCHEMA,
    mode: 'reenter-brom',
    generatedAt: new Date(d.now()).toISOString(),
    status: extra.status,
    ok: extra.exitCode === EXIT.OK && extra.ok !== false,
    exitCode: extra.exitCode,
    reason: extra.reason ?? null,
    alreadyConnected: extra.alreadyConnected === true,
    message: extra.message,
    nextSteps: extra.nextSteps ?? [],
    ...actionSummary(state),
    send: flow.send ?? null,
    sendRetry: flow.sendRetry ?? null,
    powerCycle: flow.powerCycle ?? null,
    attempts: flow.attempts ?? [],
    manualHint: extra.manualHint ?? null,
    actions: flow.actions,
    state,
  };
}

export async function runRecover(runtime, options = {}, deps = {}) {
  const d = makeDeps(deps);
  const note = d.note;
  const start = options.start === true;
  const allowPowerCycle = options.allowPowerCycle === true;
  const waitSec = options.waitSec ?? WAIT_DEFAULTS.recover;
  const burnWaitSec = options.burnWaitSec ?? WAIT_DEFAULTS.startBurn;
  const flow = { actions: [], attempts: [], send: null, sendRetry: null, powerCycle: null };

  let state = inspectState(runtime, d);
  const decision = decideRecovery(state, { start });
  note('诊断: ' + state.classification.message);

  if (decision.action === 'start-burn') {
    const sb = await runStartBurn(runtime, { ...options, waitSec: burnWaitSec }, d);
    return {
      ...sb,
      mode: 'recover',
      actions: [...flow.actions, ...(sb.actions ?? [])],
      send: flow.send ?? null,
      sendRetry: flow.sendRetry ?? null,
      powerCycle: flow.powerCycle ?? null,
      attempts: flow.attempts ?? [],
      message: sb.message,
    };
  }
  if (decision.terminal) {
    if (decision.action === 'manual-reload') {
      return recoverResult(runtime, d, flow, state, {
        status: 'target-mismatch', exitCode: EXIT.FAILED,
        message: state.classification.message + '；设备已连接，未开始烧录',
        nextSteps: [RELOAD_HINT],
      });
    }
    if (decision.action === 'wait-burning') {
      return recoverResult(runtime, d, flow, state, {
        status: 'burning', exitCode: decision.exitCode,
        message: start
          ? '烧录已在进行（Start burn online 之后尚无成功/失败标记），拒绝 --start 重复点击；请等待后用 --check 复核'
          : '烧录进行中（Start burn online 之后尚无成功/失败标记）：勿重复点击/勿发 aicupg；等待后用 --check 复核',
        nextSteps: ['等待后执行 ' + runtime.helperCommand + ' --check'],
      });
    }
    if (decision.action === 'already-succeeded') {
      return recoverResult(runtime, d, flow, state, {
        status: 'already-succeeded', exitCode: EXIT.OK,
        message: '当前连接已烧录成功，不重复烧录；如需再次烧录先 --reenter-brom 再 --start-burn',
        nextSteps: [runtime.helperCommand + ' --check'],
      });
    }
    if (decision.action === 'ready') {
      return recoverResult(runtime, d, flow, state, {
        status: 'ready', exitCode: EXIT.OK,
        message: '设备已连接且目标镜像已解析：就绪（本次未加 --start，未开始烧录）',
        nextSteps: [runtime.helperCommand + ' --start-burn', runtime.helperCommand + ' --recover --start'],
      });
    }
    // manual-aiburn / manual-log
    return recoverResult(runtime, d, flow, state, {
      status: decision.action === 'manual-aiburn' ? 'aiburn-down' : 'no-log',
      exitCode: EXIT.FAILED,
      message: state.classification.message,
      nextSteps: state.recommended.hint ? [state.recommended.hint] : [],
    });
  }

  // Non-terminal: connecting → grace wait; disconnected → reconnect.
  if (decision.action === 'grace-wait') {
    const graceSec = Math.min(waitSec, 10);
    note('设备正在连接（已枚举/尝试连接，尚未确认）：先等待 ' + graceSec + 's，不抢先发 aicupg...');
    const base = state.log;
    const r = await waitForConnect(runtime, d, { baseline: { path: base.path ?? null, lineCount: base.lineCount ?? 0 }, timeoutMs: graceSec * 1000, note });
    flow.attempts.push({ phase: 'grace-wait', connected: r.connected, detectedAfterBaseline: r.detectedAfterBaseline, snapshot: summarizeSnapshot(r.snapshot) });
    if (r.connected) {
      state = inspectState(runtime, d);
      note('设备已连接：' + (state.device.lastConnect?.text ?? ''));
      if (start) {
        const sb = await runStartBurn(runtime, { ...options, waitSec: burnWaitSec }, d);
        return { ...sb, mode: 'recover', actions: [...flow.actions, ...(sb.actions ?? [])], send: null, sendRetry: null, powerCycle: null, attempts: flow.attempts };
      }
      const clsNow = state.classification;
      if (clsNow.state === 'ready') {
        return recoverResult(runtime, d, flow, state, {
          status: 'ready', exitCode: EXIT.OK,
          message: '等待后设备已连接且目标镜像已解析：就绪（未开始烧录）',
          nextSteps: [runtime.helperCommand + ' --start-burn', runtime.helperCommand + ' --recover --start'],
        });
      }
      return recoverResult(runtime, d, flow, state, {
        status: clsNow.state === 'already-succeeded' ? 'already-succeeded' : 'target-mismatch',
        exitCode: clsNow.state === 'already-succeeded' ? EXIT.OK : EXIT.FAILED,
        message: state.classification.message,
        nextSteps: clsNow.state === 'already-succeeded' ? [] : [RELOAD_HINT],
      });
    }
    note('等待后仍未连接，继续串口恢复...');
  }

  if (!runtime.serialCom) {
    return recoverResult(runtime, d, flow, state, {
      status: 'config-missing', exitCode: EXIT.USAGE,
      message: 'MISSING:SERIAL_COM — 未配置 SERIAL_COM（bench.env 的 SERIAL_COM / --com / 环境变量）；无法发送 aicupg',
      nextSteps: ['执行 bash skills/d21x-image-burn/scripts/d211-flash-auto.sh --set SERIAL_COM=COMx 或传 --com COMn，再重跑 --recover'],
    });
  }

  const recon = await attemptReconnect(runtime, d, { waitSec, allowPowerCycle, initialState: state, flow, note });
  flow.send = recon.send; flow.sendRetry = recon.sendRetry; flow.powerCycle = recon.powerCycle;
  flow.attempts.push(...(recon.attempts ?? []));
  state = inspectState(runtime, d);

  if (!recon.connected) {
    const manualHint = buildManualHint(state, flow, runtime, d);
    return recoverResult(runtime, d, flow, state, {
      status: 'not-connected', exitCode: EXIT.NOT_CONNECTED,
      message: '设备仍未连接（已尝试串口 aicupg' + (recon.powerCycle ? ' + 一次电源循环' : '') + '）；请按最后手段人工按键进入 BROM',
      nextSteps: ['人工：' + manualHint.text, '完成后重跑 ' + runtime.helperCommand + ' --check'],
      manualHint,
    });
  }

  note('设备已连接：' + (state.device.lastConnect?.text ?? '') + '（第 ' + (state.device.lastConnect?.line ?? '?') + ' 行）');
  if (start) {
    const sb = await runStartBurn(runtime, { ...options, waitSec: burnWaitSec }, d);
    return {
      ...sb,
      mode: 'recover',
      actions: [...flow.actions, ...(sb.actions ?? [])],
      send: flow.send ?? null,
      sendRetry: flow.sendRetry ?? null,
      powerCycle: flow.powerCycle ?? null,
      attempts: flow.attempts ?? [],
    };
  }
  const clsNow = state.classification;
  if (clsNow.state === 'ready') {
    return recoverResult(runtime, d, flow, state, {
      status: 'ready', exitCode: EXIT.OK,
      message: '设备已连接且目标镜像已解析：就绪（本次未加 --start，未开始烧录）',
      nextSteps: [runtime.helperCommand + ' --start-burn', runtime.helperCommand + ' --recover --start'],
    });
  }
  if (clsNow.state === 'already-succeeded') {
    return recoverResult(runtime, d, flow, state, {
      status: 'already-succeeded', exitCode: EXIT.OK,
      message: '设备已连接且当前连接已烧录成功，不重复烧录',
      nextSteps: [runtime.helperCommand + ' --check'],
    });
  }
  if (clsNow.state === 'burning') {
    return recoverResult(runtime, d, flow, state, {
      status: 'burning', exitCode: EXIT.OK,
      message: '设备已连接，烧录进行中；等待后用 --check 复核',
      nextSteps: ['等待后执行 ' + runtime.helperCommand + ' --check'],
    });
  }
  return recoverResult(runtime, d, flow, state, {
    status: 'target-mismatch', exitCode: EXIT.FAILED,
    message: state.classification.message + '；设备已连接，未开始烧录',
    nextSteps: [RELOAD_HINT],
  });
}

// ---------------------------------------------------------------------------
// --start-burn
// ---------------------------------------------------------------------------
export async function runStartBurn(runtime, options = {}, deps = {}) {
  const d = makeDeps(deps);
  const note = d.note;
  const burnWaitSec = options.waitSec ?? WAIT_DEFAULTS.startBurn;
  const postBurnWaitMs = options.postBurnWaitMs ?? WAIT_DEFAULTS.postBurnMs;
  const maxStartAttempts = 15;
  const flow = { actions: [], startAttempts: 0 };

  const state0 = inspectState(runtime, d);
  const decision = decideStart(state0);
  if (!decision.allowed) {
    const alreadySucceeded = decision.reason === 'already-succeeded';
    const nextSteps = [];
    if (decision.reason === 'not-connected') nextSteps.push(runtime.helperCommand + ' --recover --start');
    if (decision.reason === 'already-burning') nextSteps.push('等待后执行 ' + runtime.helperCommand + ' --check');
    if (alreadySucceeded) nextSteps.push('（无需操作）当前连接已烧录成功；如需重烧先 ' + runtime.helperCommand + ' --reenter-brom');
    if (decision.nextSteps?.length) nextSteps.push(...decision.nextSteps);
    return startResult(runtime, d, flow, state0, {
      status: alreadySucceeded ? 'already-succeeded' : 'refused',
      exitCode: decision.exitCode,
      ok: decision.exitCode === EXIT.OK,
      started: false, burned: false, reason: decision.reason,
      message: decision.message, nextSteps: [...new Set(nextSteps)],
    });
  }

  const baseSnap = readLogSnapshot(runtime, d);
  const baseLine = baseSnap.lineCount;
  const deadline = d.now() + burnWaitSec * 1000;

  const uia = resolveWindowsScript(runtime, d, 'aiburn-uia.ps1');
  if (!uia.winPath) {
    return startResult(runtime, d, flow, state0, {
      status: 'script-missing', exitCode: EXIT.FAILED, ok: false, reason: 'uia-script-missing',
      message: uia.error ?? '缺少 aiburn-uia.ps1（项目 skills 与 Public 均不可用）',
    });
  }

  // --- UIA click "开始" (retry up to 15 attempts until a NEW Start burn online) ---
  let started = false;
  let attemptUsed = 0;
  let lastOut = '';
  for (let attempt = 1; attempt <= maxStartAttempts; attempt++) {
    if (d.now() >= deadline) break;
    attemptUsed = attempt;
    const r = d.exec(runtime.psExe, scriptParams(uia.winPath, ['-Action', 'start']), { timeoutMs: 20000 });
    const out = ((r.stdout ?? '') + '\n' + (r.stderr ?? '')).trim();
    lastOut = out;
    const okMarker = /START OK/i.test(out);
    const disabled = /START DISABLED/i.test(out);
    flow.actions.push({ action: 'uia.start', attempt, ok: okMarker, disabled, output: truncate(out, 300) });
    if (okMarker) note('UIA 点击「开始」: START OK（第 ' + attempt + ' 次）');
    else if (disabled) note('开始按钮尚未使能（第 ' + attempt + ' 次），稍后重试...');
    else note('UIA 启动未确认（第 ' + attempt + ' 次）: ' + truncate(out, 160));

    const detected = await pollSnapshot(runtime, d, {
      timeoutMs: okMarker ? 6000 : 1800,
      intervalMs: 400,
      predicate: (snap) => !!(snap.burn.lastStart && snap.burn.lastStart.line > baseLine),
    });
    if (detected.matched) { started = true; break; }
    if (attempt < maxStartAttempts && d.now() < deadline) await d.sleep(2000);
  }
  flow.startAttempts = attemptUsed;
  if (!started) {
    const snap = readLogSnapshot(runtime, d);
    return startResult(runtime, d, flow, inspectState(runtime, d), {
      status: 'start-failed', exitCode: EXIT.FAILED, ok: false, started: false, burned: false,
      reason: 'start-not-confirmed',
      message: 'UIA 点击「开始」未生效（' + attemptUsed + ' 次尝试后日志仍无新的 Start burn online）；最后输出: ' + truncate(lastOut, 200),
      startOutput: truncate(lastOut, 400),
      logTail: tailText(d.readText(snap.path) ?? '', 12, 1000),
      nextSteps: [runtime.helperCommand + ' --check'],
    });
  }
  flow.started = true;
  note('日志确认新的 Start burn online（第 ' + attemptUsed + ' 次点击），开始盯烧录（最长 ' + burnWaitSec + 's）...');

  // --- Monitor burn ---
  const burnRes = await waitForBurn(runtime, d, { startLine: baseLine, deadlineMs: deadline, note });
  if (burnRes.outcome === 'failed') {
    const snap = burnRes.snapshot;
    const failure = burnRes.failure;
    return startResult(runtime, d, flow, inspectState(runtime, d), {
      status: 'burn-failed', exitCode: EXIT.FAILED, ok: false, started: true, burned: false,
      reason: 'burn-failed', failure,
      message: '烧录失败：' + (failure?.text ?? '日志出现失败标记') + (failure?.ts ? '（' + failure.ts + '）' : ''),
      burn: { start: snap.burn.lastStart, success: snap.burn.lastSuccess, reboot: snap.burn.lastReboot, failure: snap.burn.lastFailure, metaSent: snap.burn.metaSent, metaTotal: snap.burn.metaTotal, rebooted: false },
      logTail: tailText(d.readText(snap.path) ?? '', 16, 1400),
      nextSteps: ['查看 AiBurn 日志与窗口确认失败原因；不要用默认 ini 重跑/不要重启 AiBurn', runtime.helperCommand + ' --check'],
    });
  }
  if (burnRes.outcome !== 'success') {
    const snap = burnRes.snapshot;
    return startResult(runtime, d, flow, inspectState(runtime, d), {
      status: 'burn-timeout', exitCode: EXIT.FAILED, ok: false, started: true, burned: false,
      reason: 'burn-timeout',
      message: burnWaitSec + 's 内未见 Burn online successfully! / Reboot the device（已见 Start burn online；不要重复点击）',
      burn: { start: snap.burn.lastStart, success: snap.burn.lastSuccess, reboot: snap.burn.lastReboot, metaSent: snap.burn.metaSent, metaTotal: snap.burn.metaTotal, rebooted: false },
      logTail: tailText(d.readText(snap.path) ?? '', 14, 1400),
      nextSteps: ['等待后用 ' + runtime.helperCommand + ' --check 复核；不要重复点击开始，不要重启 AiBurn'],
    });
  }

  // --- Success: give Reboot a short moment, then wait ~11s for the board to boot ---
  let snap = burnRes.snapshot;
  let rebooted = !!(snap.burn.lastReboot && snap.burn.lastStart && snap.burn.lastReboot.line > snap.burn.lastStart.line);
  if (!rebooted) {
    const reb = await pollSnapshot(runtime, d, {
      timeoutMs: 8000, intervalMs: 500,
      predicate: (s) => !!(s.burn.lastReboot && s.burn.lastStart && s.burn.lastReboot.line > s.burn.lastStart.line),
    });
    snap = reb.snapshot;
    rebooted = !!(snap.burn.lastReboot && snap.burn.lastStart && snap.burn.lastReboot.line > snap.burn.lastStart.line);
  }
  note('>>> 烧录成功：Burn online successfully!' + (snap.burn.lastSuccess?.ts ? '（' + snap.burn.lastSuccess.ts + '）' : '') + (rebooted ? ' + Reboot the device' : '（未见 Reboot 行）'));
  note('等待 ' + Math.round(postBurnWaitMs / 1000) + 's 让设备重启后再恢复 serialhub 探测 shell/version...');
  await d.sleep(postBurnWaitMs);

  // --- Restart serialhub + probe shell/version (reported separately from burn success) ---
  const bootCheck = await restartSerialAndProbe(runtime, d, { probeAttempts: options.probeAttempts, probeWindowMs: options.probeWindowMs, flow });
  if (bootCheck.ok) note('启动探测通过：' + bootCheck.message);
  else note('启动探测未通过（烧录成功单独成立）：' + bootCheck.message);

  const finalState = inspectState(runtime, d);
  const burnInfo = {
    start: snap.burn.lastStart, success: snap.burn.lastSuccess, reboot: snap.burn.lastReboot,
    successMarker: !!(snap.burn.lastSuccess && snap.burn.lastStart && snap.burn.lastSuccess.line > snap.burn.lastStart.line),
    metaSent: snap.burn.metaSent, metaTotal: snap.burn.metaTotal, rebooted,
  };
  const nextSteps = bootCheck.ok
    ? [
        '核对 serialhub（alive/open=1/' + runtime.serialCom + '/queue=0）与 boot 版本（Built on ' + (bootCheck.builtOn ?? '?') + '），更新 burn 证据（boot_version）',
        runtime.helperCommand + ' --check --json',
        '继续 cases → green-compare → closeout 流程（serialhub 已恢复，可直接采集）',
      ]
    : [
        '烧录成功但启动/串口探测未通过：查看屏幕与串口（serial status / serial tail ' + (bootCheck.reason ?? '') + '）；不要重复烧录',
        runtime.helperCommand + ' --check',
        '若 serialhub open=0：NO_WEB=1 skills/d21x-serial/scripts/serial stop; NO_WEB=1 skills/d21x-serial/scripts/serial start ' + (runtime.serialCom || 'COMx') + ' 115200',
      ];
  return startResult(runtime, d, flow, finalState, {
    status: 'success', exitCode: EXIT.OK, ok: true, started: true, burned: true,
    message: '烧录成功（Burn online successfully!' + (rebooted ? ' + Reboot the device' : '') + '）' + (bootCheck.ok ? '，serialhub 已恢复且 shell/version 应答' : '；启动/串口探测未通过，单独报告'),
    burn: burnInfo, bootCheck, nextSteps,
  });
}

// ---------------------------------------------------------------------------
// --reenter-brom
// ---------------------------------------------------------------------------
export async function runReenterBrom(runtime, options = {}, deps = {}) {
  const d = makeDeps(deps);
  const note = d.note;
  const allowPowerCycle = options.allowPowerCycle === true;
  const waitSec = options.waitSec ?? WAIT_DEFAULTS.reenterBrom;
  const flow = { actions: [], attempts: [], send: null, sendRetry: null, powerCycle: null };

  let state = inspectState(runtime, d);
  const cls = state.classification;
  note('诊断: ' + cls.message);

  if (state.process.running === false) {
    return reenterResult(runtime, d, flow, state, {
      status: 'aiburn-down', exitCode: EXIT.FAILED, ok: false,
      message: 'AiBurn 进程未运行；未发送 aicupg。请人工启动 AiBurn（本助手不杀/不重启 AiBurn）',
      nextSteps: ['请人工在 Windows 侧启动 AiBurn，然后重跑 --check / --reenter-brom'],
    });
  }
  if (!state.log.exists) {
    return reenterResult(runtime, d, flow, state, {
      status: 'no-log', exitCode: EXIT.FAILED, ok: false,
      message: '找不到 AiBurn 日志；未发送 aicupg。请核对 AIBURN_DIR/log',
      nextSteps: [runtime.helperCommand + ' --check'],
    });
  }
  if (state.burn.state === 'burning') {
    return reenterResult(runtime, d, flow, state, {
      status: 'burning', exitCode: EXIT.FAILED, ok: false,
      message: '烧录进行中（Start burn online 之后尚无成功/失败标记）；不重发 aicupg。请等待后用 --check 复核',
      nextSteps: ['等待后执行 ' + runtime.helperCommand + ' --check'],
    });
  }
  if (state.device.state === 'connected') {
    return reenterResult(runtime, d, flow, state, {
      status: 'connected', exitCode: EXIT.OK, ok: true, alreadyConnected: true,
      message: '设备已连接（无需重发 aicupg；未开始烧录）',
      nextSteps: [runtime.helperCommand + ' --start-burn', runtime.helperCommand + ' --recover --start'],
    });
  }

  if (state.device.state === 'connecting') {
    const graceSec = Math.min(waitSec, 10);
    note('设备正在连接：先等待 ' + graceSec + 's，不抢先发 aicupg...');
    const base = state.log;
    const r = await waitForConnect(runtime, d, { baseline: { path: base.path ?? null, lineCount: base.lineCount ?? 0 }, timeoutMs: graceSec * 1000, note });
    flow.attempts.push({ phase: 'grace-wait', connected: r.connected, detectedAfterBaseline: r.detectedAfterBaseline, snapshot: summarizeSnapshot(r.snapshot) });
    if (r.connected) {
      state = inspectState(runtime, d);
      return reenterResult(runtime, d, flow, state, {
        status: 'connected', exitCode: EXIT.OK, ok: true,
        message: '等待后设备已连接（未开始烧录）',
        nextSteps: [runtime.helperCommand + ' --start-burn', runtime.helperCommand + ' --recover --start'],
      });
    }
    note('等待后仍未连接，继续串口 aicupg...');
  }

  if (!runtime.serialCom) {
    return reenterResult(runtime, d, flow, state, {
      status: 'config-missing', exitCode: EXIT.USAGE, ok: false,
      message: 'MISSING:SERIAL_COM — 未配置 SERIAL_COM；无法发送 aicupg',
      nextSteps: ['配置 bench.env SERIAL_COM 或传 --com COMn 后重跑 --reenter-brom'],
    });
  }

  const recon = await attemptReconnect(runtime, d, { waitSec, allowPowerCycle, initialState: state, flow, note });
  flow.send = recon.send; flow.sendRetry = recon.sendRetry; flow.powerCycle = recon.powerCycle;
  flow.attempts.push(...(recon.attempts ?? []));
  state = inspectState(runtime, d);
  if (recon.connected) {
    return reenterResult(runtime, d, flow, state, {
      status: 'connected', exitCode: EXIT.OK, ok: true,
      message: '设备已进入 BROM 并连接；未开始烧录（下一步 --start-burn 或 --recover --start）',
      nextSteps: [runtime.helperCommand + ' --start-burn', runtime.helperCommand + ' --recover --start'],
    });
  }
  const manualHint = buildManualHint(state, flow, runtime, d);
  return reenterResult(runtime, d, flow, state, {
    status: 'not-connected', exitCode: EXIT.NOT_CONNECTED, ok: false,
    message: '设备仍未连接（已尝试串口 aicupg' + (recon.powerCycle ? ' + 一次电源循环' : '') + '）；请按最后手段人工按键进入 BROM',
    nextSteps: ['人工：' + manualHint.text, '完成后重跑 ' + runtime.helperCommand + ' --check'],
    manualHint,
  });
}

// ---------------------------------------------------------------------------
// --power-cycle (explicit single relay cycle)
// ---------------------------------------------------------------------------
export async function runPowerCycle(runtime, options = {}, deps = {}) {
  const d = makeDeps(deps);
  const note = d.note;
  const flow = { actions: [] };
  if (!/^COM\d+$/i.test(String(runtime.powerCom ?? ''))) {
    return {
      schema: SCHEMA, mode: 'power-cycle', generatedAt: new Date(d.now()).toISOString(),
      status: 'config-missing', ok: false, exitCode: EXIT.USAGE, message: 'MISSING:POWER_COM — 电源继电器串口无效: ' + runtime.powerCom, actions: [], state: null,
    };
  }
  if (!d.exists(runtime.relayPath)) {
    return {
      schema: SCHEMA, mode: 'power-cycle', generatedAt: new Date(d.now()).toISOString(),
      status: 'relay-missing', ok: false, exitCode: EXIT.FAILED, message: '找不到 relay.ps1: ' + runtime.relayPath, actions: [], state: null,
    };
  }
  const pc = await performPowerCycle(runtime, d, note, flow);
  return {
    schema: SCHEMA, mode: 'power-cycle', generatedAt: new Date(d.now()).toISOString(),
    status: pc.ok ? 'cycled' : 'failed', ok: pc.ok, exitCode: pc.ok ? EXIT.OK : EXIT.FAILED,
    message: pc.ok
      ? '已执行一次电源循环（' + runtime.powerCom + ': 断电 A00100A1 → 冷却 ' + pc.cooldownMs + 'ms → 上电 A00101A2）'
      : '电源循环失败：' + (pc.error ?? '未知'),
    powerCycle: pc, actions: flow.actions,
    nextSteps: pc.ok
      ? ['等待几秒后重跑 ' + runtime.helperCommand + ' --check；若已连接则 --start-burn / --recover --start']
      : ['检查 relay.ps1 与电源串口 ' + runtime.powerCom + ' 后重试（本助手不会自行反复断电）'],
  };
}

// ---------------------------------------------------------------------------
// Human renderers
// ---------------------------------------------------------------------------
export function formatCheckHuman(result) {
  const s = result?.state;
  if (!s) return '=== AiBurn 安全诊断（只读）===\n诊断异常：' + (result?.message ?? '未知错误');
  const lines = [];
  lines.push('=== AiBurn 安全诊断（只读；未启停进程/串口、未发串口命令）===');
  lines.push('项目: ' + s.runtime.projectRoot + (s.runtime.installed ? '（随 run 安装，run=' + s.runtime.runId + '）' : '（' + s.runtime.projectSource + '）'));
  const p = s.process;
  let procText;
  if (p.running === true) procText = '运行中（pid=' + p.pids.join(',') + '，启动=' + (p.startTime ?? '?') + '，窗口=' + (p.title ?? '?') + '）';
  else if (p.running === false) procText = '未运行';
  else procText = '未知（' + (p.error ?? '无法获取') + '）';
  lines.push('AiBurn 进程: ' + procText);
  if (s.log.exists) lines.push('最新日志: ' + s.log.path + '（' + s.log.lineCount + ' 行，更新于 ' + (s.log.lastTs ?? '?') + '）');
  else lines.push('最新日志: 未找到（目录 ' + (s.log.dir ?? '未知') + '）');
  const dev = s.device;
  if (dev.connected && dev.lastConnect) lines.push('设备: 已连接 — ' + dev.lastConnect.text + '（第 ' + dev.lastConnect.line + ' 行，' + (dev.lastConnect.ts ?? '') + '）');
  else if (dev.state === 'connecting' && dev.lastMarker) lines.push('设备: 连接中（尚未确认） — ' + dev.lastMarker.text + '（第 ' + dev.lastMarker.line + ' 行，' + (dev.lastMarker.ts ?? '') + '）');
  else if (dev.state === 'disconnected' && dev.lastMarker) lines.push('设备: 未连接 — ' + dev.lastMarker.text + '（第 ' + dev.lastMarker.line + ' 行，' + (dev.lastMarker.ts ?? '') + '）');
  else lines.push('设备: 无状态标记（日志中未见设备连接/断开记录）');
  const b = s.burn;
  let burnText;
  if (b.state === 'burning') burnText = '烧录中/未完成（Start burn online 第 ' + b.lastStart.line + ' 行 ' + (b.lastStart.ts ?? '') + '，尚无 Burn online successfully!/Reboot）';
  else if (b.state === 'success') {
    burnText = '空闲；最近一次烧录成功（Burn online successfully! 第 ' + (b.lastSuccess?.line ?? '-') + ' 行 ' + (b.lastSuccess?.ts ?? '') + (b.lastReboot ? '，Reboot 第 ' + b.lastReboot.line + ' 行' : '') + '）';
    if (b.successOnCurrentConnection) burnText += '；当前连接已烧录成功（不重复烧录）';
    else if (b.freshConnectionAfterSuccess) burnText += '；之后设备已重新连接（可再次烧录）';
  } else if (b.state === 'failed') burnText = '空闲；最近一次烧录失败（' + (b.lastFailure?.text ?? '') + '，第 ' + b.lastFailure?.line + ' 行 ' + (b.lastFailure?.ts ?? '') + '）';
  else burnText = '空闲（本日志中无 Start burn online 记录）';
  lines.push('烧录: ' + burnText);
  const img = s.image;
  const t = img.target;
  let targetText = '未确定目标镜像';
  if (t && t.name) {
    targetText = t.name + '（来源 ' + t.source + (t.sha256 ? '，sha256=' + t.sha256.slice(0, 12) + '…' : '') + '，路径=' + (t.path ?? '?') + '，' + (t.exists ? '存在' : '不存在') + '）';
  }
  lines.push('目标镜像: ' + targetText);
  if (img.parsed) {
    lines.push('日志解析: ' + img.parsed.name + '（第 ' + img.parsed.line + ' 行 ' + (img.parsed.ts ?? '') + '，Board type=' + (img.parsed.boardType ?? '?') + '，Meta count=' + (img.parsed.metaCount ?? '?') + '，sha256=' + (img.parsed.sha256 ? img.parsed.sha256.slice(0, 12) + '…' : '未知') + '）');
  } else lines.push('日志解析: 无 Parse the image header 记录');
  if (img.targetReady) lines.push('镜像匹配: 通过（' + (img.basis === 'sha256' ? 'sha256 内容一致' + (img.alias ? '；文件名不同但同内容别名' : '') : '文件名一致（无 sha 可核）') + '）');
  else lines.push('镜像匹配: 未通过（' + img.reasons.join(', ') + '）');
  if (!s.bootRom.available) lines.push('Boot ROM（upgcmd -l，次要参考）: 不可用（upgcmd.exe 不存在）');
  else if (!s.bootRom.ok) lines.push('Boot ROM（upgcmd -l，次要参考）: 读取失败（' + (s.bootRom.error ?? '未知') + '）');
  else lines.push('Boot ROM（upgcmd -l，次要参考）: ' + (s.bootRom.present === true ? s.bootRom.count + ' 个 USB 设备，Boot stage=' + (s.bootRom.bootStage ?? '?') + (s.bootRom.bootRom ? '（Boot ROM）' : '') : '未枚举到 USB 设备') + '（仅次要参考，不覆盖 AiBurn 日志的在线状态）');
  const hub = s.serialhub;
  if (!hub.present) lines.push('serialhub（只读）: 未运行（无 status.txt）');
  else lines.push('serialhub（只读）: pid=' + (hub.pid ?? '?') + ' ' + (hub.com ?? '?') + ' open=' + (hub.open ? 1 : 0) + ' ' + (hub.alive ? 'alive=1 心跳 ' + hub.ageSeconds + 's 前' : 'alive=0 心跳已停 ' + (hub.ageSeconds ?? '?') + 's') + ' bytes=' + (hub.bytes ?? '?') + ' 队列=' + hub.queueCount);
  lines.push('配置: AIBURN_DIR=' + (s.runtime.aiburnDir ?? '未配置') + '；SERIAL_COM=' + (s.runtime.serialCom || '未配置') + '；电源口=' + s.runtime.powerCom);
  lines.push('结论: [' + s.classification.status + '] ' + s.classification.message);
  lines.push('推荐命令: ' + (s.recommended.invocation ?? '（无自动命令，需人工处理）'));
  if (s.recommended.hint) lines.push('说明: ' + s.recommended.hint);
  if (s.warnings?.length) lines.push('警告: ' + s.warnings.join('；'));
  return lines.join('\n');
}

const MODE_LABEL = { recover: '恢复', 'start-burn': '开始烧录', 'reenter-brom': '重进 BROM', 'power-cycle': '电源循环' };

export function formatActionResult(result) {
  if (!result) return '';
  const lines = [];
  lines.push('=== AiBurn ' + (MODE_LABEL[result.mode] ?? result.mode) + '结果 ===');
  lines.push('状态: [' + result.status + '] ' + (result.message ?? ''));
  if (result.mode === 'start-burn' || result.mode === 'recover') {
    if (result.status === 'success') {
      const b = result.burn ?? {};
      lines.push('烧录: 成功' + (b.success?.ts ? '（' + b.success.ts + '）' : '') + (b.reboot?.ts ? '；Reboot ' + b.reboot.ts : '') + (b.metaSent != null ? '；Meta ' + b.metaSent + '/' + (b.metaTotal ?? '?') : ''));
    }
    const bc = result.bootCheck;
    if (bc) {
      if (bc.ok) lines.push('启动/串口: 通过 — ' + bc.message + (bc.builtOn ? '；Built on ' + bc.builtOn : '') + (bc.imageVersion ? '；Image version ' + bc.imageVersion : '') + (bc.shellPrompt ? '；shell 提示符 aic /> 已见' : ''));
      else lines.push('启动/串口: 未通过（单独报告，不影响烧录成功结论） — ' + (bc.message ?? bc.reason ?? '未知'));
    }
    if (result.send) lines.push('串口 aicupg: ' + (result.send.sent ? '已发送（TX SENT' + (result.send.rxEmpty ? '，RX EMPTY' : '') + '）' : '未成功（' + (result.send.error ?? '未知') + '）'));
    if (result.powerCycle) lines.push('电源循环: ' + (result.powerCycle.ok ? '已执行一次（' + result.powerCycle.port + '）' : '失败（' + (result.powerCycle.error ?? '?') + '）'));
  }
  if (result.mode === 'power-cycle' && result.powerCycle) {
    for (const step of result.powerCycle.steps ?? []) lines.push('继电器 ' + step.hex + ': ' + (step.ok ? 'ok' : '失败') + (step.output ? ' — ' + step.output : ''));
  }
  if (result.actions?.length && result.status !== 'success') {
    const brief = result.actions.map((a) => a.action + (a.skipped ? '(skip)' : a.ok ? ':ok' : ':FAIL')).join(' → ');
    lines.push('动作: ' + brief);
  }
  if (result.manualHint) {
    lines.push('人工兜底: ' + result.manualHint.text);
    if (result.manualHint.evidence?.logTail) lines.push('证据（日志尾部）:\n' + result.manualHint.evidence.logTail);
  }
  if (result.nextSteps?.length) {
    lines.push('下一步:');
    for (const step of result.nextSteps) lines.push('  - ' + step);
  }
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// CLI main (only runs when invoked directly)
// ---------------------------------------------------------------------------
function buildFlowOptions(parsed) {
  const common = { image: parsed.image ?? null, allowPowerCycle: parsed.allowPowerCycle };
  if (parsed.mode === 'recover') {
    return { ...common, start: parsed.start, waitSec: parsed.waitSec ?? WAIT_DEFAULTS.recover, burnWaitSec: parsed.burnWaitSec ?? WAIT_DEFAULTS.startBurn };
  }
  if (parsed.mode === 'start-burn') return { image: parsed.image ?? null, waitSec: parsed.waitSec ?? WAIT_DEFAULTS.startBurn };
  if (parsed.mode === 'reenter-brom') return { ...common, waitSec: parsed.waitSec ?? WAIT_DEFAULTS.reenterBrom };
  return {};
}

export async function main(argv = process.argv.slice(2), baseDeps = {}) {
  let parsed;
  try {
    parsed = parseArgs(argv);
  } catch (error) {
    process.stderr.write('用法错误: ' + (error instanceof Error ? error.message : String(error)) + '\n\n' + USAGE + '\n');
    return EXIT.USAGE;
  }
  if (parsed.help) { process.stdout.write(USAGE + '\n'); return EXIT.OK; }

  const json = parsed.json;
  const note = json
    ? (line) => { try { process.stderr.write(String(line) + '\n'); } catch { /* ignore */ } }
    : (line) => { try { process.stdout.write(String(line) + '\n'); } catch { /* ignore */ } };
  const deps = makeDeps({ ...baseDeps, note });

  let runtime;
  try {
    runtime = resolveRuntime(parsed, deps);
  } catch (error) {
    const message = '解析运行环境失败: ' + (error instanceof Error ? error.message : String(error));
    if (json) process.stdout.write(JSON.stringify({ schema: SCHEMA, mode: parsed.mode, status: 'error', ok: false, exitCode: parsed.mode === 'check' ? EXIT.OK : EXIT.USAGE, message }, null, 2) + '\n');
    else process.stderr.write(message + '\n');
    return parsed.mode === 'check' ? EXIT.OK : EXIT.USAGE;
  }

  let result;
  try {
    if (parsed.mode === 'check') result = await runCheck(runtime, deps);
    else if (parsed.mode === 'recover') result = await runRecover(runtime, buildFlowOptions(parsed), deps);
    else if (parsed.mode === 'start-burn') result = await runStartBurn(runtime, buildFlowOptions(parsed), deps);
    else if (parsed.mode === 'reenter-brom') result = await runReenterBrom(runtime, buildFlowOptions(parsed), deps);
    else if (parsed.mode === 'power-cycle') result = await runPowerCycle(runtime, {}, deps);
    else result = await runCheck(runtime, deps);
  } catch (error) {
    const message = '执行异常: ' + (error instanceof Error ? error.message : String(error));
    const detail = error instanceof Error ? (error.stack ?? error.message) : String(error);
    result = {
      schema: SCHEMA, mode: parsed.mode, generatedAt: new Date(deps.now()).toISOString(),
      status: 'error', ok: parsed.mode === 'check', exitCode: parsed.mode === 'check' ? EXIT.OK : EXIT.USAGE,
      message, error: detail, state: null,
    };
  }

  if (json) process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  else if (result.mode === 'check') process.stdout.write(formatCheckHuman(result) + '\n');
  else process.stdout.write(formatActionResult(result) + '\n');
  return typeof result.exitCode === 'number' ? result.exitCode : EXIT.USAGE;
}

export function isMainModule(argv1 = process.argv[1], metaUrl = import.meta.url) {
  try {
    if (!argv1) return false;
    const self = fileURLToPath(metaUrl);
    const invoked = path.resolve(argv1);
    if (invoked === path.resolve(self)) return true;
    return fs.realpathSync(invoked) === fs.realpathSync(self);
  } catch { return false; }
}

if (isMainModule()) {
  main().then((code) => { process.exitCode = code; }).catch((error) => {
    try { process.stderr.write('aiburn.mjs fatal: ' + (error instanceof Error ? error.stack ?? error.message : String(error)) + '\n'); } catch { /* ignore */ }
    process.exitCode = EXIT.USAGE;
  });
}
