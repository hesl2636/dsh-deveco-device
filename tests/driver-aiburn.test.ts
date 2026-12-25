import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

// aiburn.mjs is a plain Node ESM asset (not part of the TS build); load it
// dynamically and treat it as `any` so tests exercise the real shipped file.
const aiburn: any = await import(pathToFileURL(path.resolve('assets/driver-batch/aiburn.mjs')).href);

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) {
    try { fs.rmSync(root, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});

const TARGET_NAME = 'd21x_d211db_v3_nand_page_2k_block_128k_v1.0.0.img';
const ALIAS_NAME = 'd21x_demo88_nand_page_2k_block_128k_v1.0.0.img';
const IMG_CONTENT = 'D21X-IMAGE-CONTENT-627b4a00369f\n';
const VERSION_CAPTURE = [
  '[hub 10:00:05] >>> version',
  'version',
  'Welcome to ArtInChip Luban-Lite 1.2.2 [D21x Inside]',
  'Image version: 1.0.0',
  'Built on Dec 22 2026 17:00:54',
  'aic /> ',
  '',
].join('\n');
const UPG_BOOTROM = [
  'There are 1 USB device in list:',
  '',
  'Bus:Port 1:2-1',
  '\t- Device 42, Class 0',
  '\t- Boot stage: Boot ROM (D21xB)',
  '\t- Stage: 0',
  '\t- Secure boot: 0',
  '',
].join('\n');

const fwd = (p: string) => p.replaceAll('\\', '/');
const sha = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');

function connectLines(ts = '2026-12-24 10:00:00'): string {
  return [
    `[debug] [${ts}] There are "1" device available`,
    '',
    `[debug] [${ts}] Try to connect the ArtInChip device "1:2-1" ...`,
    `[debug] [${ts}] Try to get device hd info...`,
    `[debug] [${ts}] Get device hd info success`,
    `[debug] [${ts}] The status of device:  true`,
    '',
  ].join('\n');
}
const CONNECT_LINES = connectLines('2026-12-22 20:27:15');
const CONNECT_AFTER_BURN = connectLines('2026-12-24 09:41:09');
const DISCONNECT_LINES = '[debug] [2026-12-22 20:27:43] No device available\n';
const BURN_LINES = [
  '[debug] [2026-12-22 20:28:43] Start burn online ...',
  '[debug] [2026-12-22 20:28:43] Progress range: 0 ~  32616448',
  `[debug] [2026-12-22 20:28:43] Burn Image file "${fwd(ALIAS_NAME)}" ...`,
  '',
  '[debug] [2026-12-22 20:28:44] Meta 0 image.updater.ddr , size 30480 ...',
  '[debug] [2026-12-22 20:28:44] Meta 1 image.target.spl , size 338192 ...',
  '[debug] [2026-12-22 20:28:55] Burn online successfully!',
  '[debug] [2026-12-22 20:28:55] Reboot the device ...',
  '',
  '[debug] [2026-12-22 20:28:55] No device available',
  '',
].join('\n') + '\n';

function logBlock(parsePath: string): string {
  return [
    '[debug] [2026-12-22 20:27:08] Software Version: "2.1.1"',
    `[debug] [2026-12-22 20:27:08] Parse the image header from "${fwd(parsePath)}"`,
    '[debug] [2026-12-22 20:27:08] Soc type: "d21x"',
    '[debug] [2026-12-22 20:27:08] Board type: "d211db_v3_nand_page_2k_block_128k"',
    '[debug] [2026-12-22 20:27:08] Image version: "1.0.0"',
    '[debug] [2026-12-22 20:27:08] Storage type: "spi-nand"',
    '[debug] [2026-12-22 20:27:08] Storage ID: "P=2K,B=128K"',
    '[debug] [2026-12-22 20:27:08] Meta count: "9" ',
    '',
  ].join('\n') + '\n';
}

// ---------------------------------------------------------------------------
// Fixture workspace: temp project + home + AIBURN_DIR + Public-like dir.
// No real hardware, PowerShell, WSL or COM port is touched.
// ---------------------------------------------------------------------------
function workspace(opts: any = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-aiburn-'));
  roots.push(root);
  const projectRoot = path.join(root, 'project');
  const home = path.join(root, 'home');
  const aiburnDir = path.join(root, 'aiburn');
  const publicDir = path.join(root, 'public');
  const uartlogDir = path.join(publicDir, 'uartlog');
  const imagesDir = path.join(root, 'images');
  for (const dir of [projectRoot, home, aiburnDir, path.join(aiburnDir, 'log'), publicDir, path.join(uartlogDir, 'queue'), imagesDir]) {
    fs.mkdirSync(dir, { recursive: true });
  }

  // Project skills (same layout as the real project tree).
  const imgScripts = path.join(projectRoot, 'skills', 'd21x-image-burn', 'scripts');
  const serialScripts = path.join(projectRoot, 'skills', 'd21x-serial', 'scripts');
  fs.mkdirSync(imgScripts, { recursive: true });
  fs.mkdirSync(serialScripts, { recursive: true });
  fs.writeFileSync(path.join(imgScripts, 'aiburn-uia.ps1'), '# fake aiburn-uia.ps1\n');
  fs.writeFileSync(path.join(imgScripts, 'd211-uart.ps1'), '# fake d211-uart.ps1\n');
  fs.writeFileSync(path.join(serialScripts, 'serial'), '#!/usr/bin/env bash\nexit 0\n');

  // Public images: target (d211db) and the byte-identical alias (demo88) that
  // AiBurn's last Parse line names in the real bench.
  const targetContent = Buffer.from(opts.targetContent ?? IMG_CONTENT);
  const aliasContent = Buffer.from(opts.aliasContent ?? opts.targetContent ?? IMG_CONTENT);
  const targetImg = path.join(publicDir, TARGET_NAME);
  const aliasImg = path.join(publicDir, ALIAS_NAME);
  fs.writeFileSync(targetImg, targetContent);
  fs.writeFileSync(aliasImg, aliasContent);

  const iniPath = path.join(aiburnDir, 'AiBurn.ini');
  const iniImage = opts.iniImage === 'alias' ? aliasImg : targetImg;
  fs.writeFileSync(iniPath,
    `[General]\r\nimage_path=${fwd(iniImage)}\r\n\r\n[system]\r\nlanguage=zh_cn\r\n\r\n[common]\r\nimage_path=${fwd(iniImage)}\r\n`);

  const benchEnvPath = path.join(home, '.config', 'd21x-flash', 'bench.env');
  fs.mkdirSync(path.dirname(benchEnvPath), { recursive: true });
  const serialCom = opts.serialCom === undefined ? 'COM7' : opts.serialCom;
  fs.writeFileSync(benchEnvPath, `AIBURN_DIR='${aiburnDir}'\n` + (serialCom ? `SERIAL_COM='${serialCom}'\n` : ''));

  if (opts.buildEvidence !== false) {
    const buildPath = path.join(projectRoot, '.drvport', 'evidence', 'build.json');
    fs.mkdirSync(path.dirname(buildPath), { recursive: true });
    fs.writeFileSync(buildPath, JSON.stringify({
      facts: {
        image: 'code/luban-lite/output/images/' + TARGET_NAME,
        sha256: opts.buildSha ?? sha(targetContent),
        image_size: targetContent.length,
      },
    }));
  }
  if (opts.upgcmd !== false) fs.writeFileSync(path.join(aiburnDir, 'upgcmd.exe'), 'MZ');
  fs.writeFileSync(path.join(aiburnDir, 'AiBurn.exe'), 'MZ');
  if (opts.relay !== false) {
    fs.writeFileSync(path.join(publicDir, 'relay.ps1'),
      'param([string]$Port="COM5",[string]$Hex="A00101A2")\nWrite-Output ("WROTE " + $Hex + " -> " + $Port)\n');
  }

  const ws: any = {
    root, projectRoot, home, aiburnDir, publicDir, uartlogDir, imagesDir,
    targetImg, aliasImg, iniPath, benchEnvPath, serialCom,
    logDir: path.join(aiburnDir, 'log'),
    statusPath: path.join(uartlogDir, 'status.txt'),
    hubPidPath: path.join(uartlogDir, 'hub.pid'),
    liveLogPath: path.join(uartlogDir, 'live.log'),
    latestLogPath: path.join(aiburnDir, 'log', 'AiBurn_log_2026-12-22_202708.log'),
  };
  fs.writeFileSync(ws.liveLogPath, 'old boot noise\n');
  ws.writeStatus = (open: boolean, withPid = true, com = serialCom || 'COM7') => {
    fs.writeFileSync(ws.statusPath,
      `pid=1234\ncom=${com}\nbaud=115200\nopen=${open ? 1 : 0}\nbytes=100\nlastrx=10:00:00\nnow=10:00:00\nlog=${ws.liveLogPath}`);
    if (withPid) fs.writeFileSync(ws.hubPidPath, '1234\n');
    else fs.rmSync(ws.hubPidPath, { force: true });
  };
  ws.setHub = (open: boolean, alive = true) => ws.writeStatus(open, alive);
  if (opts.serialhub !== false) ws.writeStatus(opts.serialOpen !== false, true);
  ws.setLog = (text: string | null) => {
    if (text == null) { fs.rmSync(ws.latestLogPath, { force: true }); return; }
    fs.writeFileSync(ws.latestLogPath, text);
  };
  ws.appendLog = (text: string) => fs.appendFileSync(ws.latestLogPath, text);
  ws.readLog = () => (fs.existsSync(ws.latestLogPath) ? fs.readFileSync(ws.latestLogPath, 'utf8') : '');
  const defaultLog = opts.log !== undefined ? opts.log : logBlock(aliasImg) + CONNECT_LINES;
  if (defaultLog != null) ws.setLog(defaultLog);
  return ws;
}

/** A workspace whose log ends in `No device available` (disconnected, hub open). */
function disconnectedWorkspace(opts: any = {}) {
  const ws = workspace(opts);
  ws.setLog(logBlock(ws.aliasImg) + CONNECT_LINES + DISCONNECT_LINES);
  return ws;
}
/** A workspace whose log ends in connected after a successful burn + reconnect (like real bench). */
function reconnectedAfterBurnWorkspace(opts: any = {}) {
  const ws = workspace(opts);
  ws.setLog(logBlock(ws.aliasImg) + CONNECT_LINES + BURN_LINES + CONNECT_AFTER_BURN);
  return ws;
}
/** A workspace whose log ends connected, with the burn success belonging to the current connection. */
function alreadySucceededWorkspace(opts: any = {}) {
  const ws = workspace(opts);
  const burnWithoutDisconnect = BURN_LINES.replace('[debug] [2026-12-22 20:28:55] No device available\n', '');
  ws.setLog(logBlock(ws.aliasImg) + CONNECT_LINES + burnWithoutDisconnect);
  return ws;
}
/** A workspace whose log shows a burn started but not finished. */
function burningWorkspace(opts: any = {}) {
  const ws = workspace(opts);
  ws.setLog(logBlock(ws.aliasImg) + CONNECT_LINES + [
    '[debug] [2026-12-22 20:28:43] Start burn online ...',
    '[debug] [2026-12-22 20:28:44] Meta 0 image.updater.ddr , size 30480 ...',
    '',
  ].join('\n'));
  return ws;
}

function runtimeFor(ws: any, extraArgs: string[] = [], env: Record<string, string> = {}) {
  const parsed = aiburn.parseArgs(['--project', ws.projectRoot, ...extraArgs]);
  return aiburn.resolveRuntime(parsed, {
    cwd: ws.projectRoot,
    home: ws.home,
    scriptPath: path.join(ws.projectRoot, 'tools', 'aiburn.mjs'),
    env: {
      PATH: process.env.PATH ?? '',
      D21X_BENCH_ENV: ws.benchEnvPath,
      D21X_PUBLIC_DIR: ws.publicDir,
      D21X_UARTLOG_DIR: ws.uartlogDir,
      ...env,
    },
    platform: process.platform,
  });
}

/**
 * Injected exec simulator: records every external command and mutates the
 * temp fixture files (log / live.log / status.txt) the way real tools would.
 * No real process is started.
 */
function simulate(ws: any, sim: any = {}) {
  const calls: any[] = [];
  const notes: string[] = [];
  const writeCalls: any[] = [];
  const clock = {
    t: Date.now(),
    now() { return this.t; },
    advance(ms: number) { this.t += Math.max(0, Number(ms) || 0); },
  };
  const realStat = aiburn.makeDeps().stat;
  const serialOpen = sim.serialOpen !== false;
  let uiaAttempts = 0;

  const handler = (rec: any): any => {
    const { command, args } = rec;
    const joined = [command, ...args].join(' ');
    if (joined.includes('Get-Process AiBurn')) {
      if (sim.process === false) return { ok: true, code: 0, stdout: '', stderr: '' };
      if (sim.process === 'error') return { ok: false, code: null, stdout: '', stderr: '', error: 'powershell.exe not found' };
      return {
        ok: true, code: 0, stderr: '',
        stdout: sim.processJson ?? JSON.stringify({ Id: 18372, StartTime: '/Date(1797942428413)/', MainWindowTitle: 'AiBurn v2.1.1', Responding: true }),
      };
    }
    if (joined.includes('upgcmd.exe')) {
      if (sim.upgcmdError) return { ok: false, code: 1, stdout: '', stderr: 'upgcmd timeout' };
      return { ok: true, code: 0, stdout: sim.bootRom === false ? 'No USB device\n' : UPG_BOOTROM, stderr: '' };
    }
    if (joined.includes('aiburn-uia.ps1')) {
      if (!args.includes('start')) return { ok: false, code: 4, stdout: 'USAGE ERROR', stderr: '' };
      uiaAttempts++;
      const out = sim.uia ? sim.uia(uiaAttempts, ws, rec) : (() => { ws.appendLog(BURN_LINES); return 'START OK'; })();
      const ok = /START OK/i.test(String(out ?? ''));
      return { ok, code: ok ? 0 : 3, stdout: String(out ?? ''), stderr: '' };
    }
    if (joined.includes('d211-uart.ps1')) {
      const out = sim.uartSend
        ? sim.uartSend(ws, rec)
        : (() => { ws.appendLog(CONNECT_LINES); return 'TX SENT: aicupg\nRX EMPTY\n'; })();
      return { ok: true, code: 0, stdout: String(out ?? ''), stderr: '' };
    }
    if (joined.includes('relay.ps1')) {
      const at = args.indexOf('-Hex');
      const hex = at >= 0 ? args[at + 1] : '';
      if (sim.relay) {
        const out = sim.relay(hex, ws, rec);
        if (out == null) return { ok: false, code: 1, stdout: '', stderr: 'relay error' };
        return { ok: true, code: 0, stdout: String(out), stderr: '' };
      }
      return { ok: true, code: 0, stdout: `WROTE ${hex} -> COM5\n`, stderr: '' };
    }
    if (/d21x-serial[\\/]scripts[\\/]serial$/.test(command)) {
      const action = args[0];
      if (action === 'stop') {
        ws.setHub(false, false);
        return { ok: true, code: 0, stdout: 'stopped\n', stderr: '' };
      }
      if (action === 'start') {
        const com = args[1] || ws.serialCom || 'COM7';
        if (serialOpen) {
          ws.setHub(true, true, com);
          return { ok: true, code: 0, stdout: `hub 已启动 pid=1234 ${com} 115200  log=${ws.liveLogPath}\n`, stderr: '' };
        }
        ws.setHub(false, true, com);
        return { ok: true, code: 0, stdout: `hub 在跑但串口没连上（open=0）：${com} 不存在或被占用，插好后会自动接上\n`, stderr: '' };
      }
      if (action === 'send') {
        const cmd = args.slice(1).join(' ');
        if (sim.onSerialSend) sim.onSerialSend(cmd, ws, rec);
        else fs.appendFileSync(ws.liveLogPath, VERSION_CAPTURE);
        return { ok: true, code: 0, stdout: '', stderr: '' };
      }
      return { ok: true, code: 0, stdout: '', stderr: '' };
    }
    return { ok: true, code: 0, stdout: '', stderr: '' };
  };

  const exec = (command: string, args: string[] = [], options: any = {}) => {
    const rec = { command, args: [...args], options, at: clock.now() };
    calls.push(rec);
    return handler(rec);
  };
  const stat = (p: string) => {
    const st = realStat(p);
    if (st && p === ws.statusPath) return { ...st, mtimeMs: clock.now() - 1500 };
    return st;
  };
  const deps = {
    exec, stat,
    now: () => clock.now(),
    sleep: async (ms: number) => {
      clock.advance(ms);
      if (sim.onSleep) sim.onSleep(clock, ws, calls);
    },
    note: (line: string) => { notes.push(String(line)); },
    writeText: (p: string, text: string) => {
      writeCalls.push({ p, text });
      return aiburn.makeDeps().writeText(p, text);
    },
  };
  return {
    deps, calls, notes, writeCalls, clock,
    get uiaAttempts() { return uiaAttempts; },
  };
}

const FORBIDDEN_RE = /restart_aiburn|Stop-Process[^\n]*AiBurn|taskkill[^\n]*AiBurn|kill[^\n]*AiBurn|Stop-Process\s+-Name\s+AiBurn/i;
function expectNoAiBurnRestart(calls: any[]) {
  for (const call of calls) {
    const line = [call.command, ...call.args].join(' ');
    expect(line).not.toMatch(FORBIDDEN_RE);
  }
}
function callsMatching(calls: any[], re: RegExp) {
  return calls.filter((call) => re.test([call.command, ...call.args].join(' ')));
}
const serialStartCalls = (calls: any[]) => calls.filter((c) => /d21x-serial[\\/]scripts[\\/]serial$/.test(c.command) && c.args[0] === 'start');
const serialStopCalls = (calls: any[]) => calls.filter((c) => /d21x-serial[\\/]scripts[\\/]serial$/.test(c.command) && c.args[0] === 'stop');
const serialSendCalls = (calls: any[]) => calls.filter((c) => /d21x-serial[\\/]scripts[\\/]serial$/.test(c.command) && c.args[0] === 'send');
const uartSendCalls = (calls: any[]) => calls.filter((c) => [c.command, ...c.args].join(' ').includes('d211-uart.ps1'));
const uiaCalls = (calls: any[]) => calls.filter((c) => [c.command, ...c.args].join(' ').includes('aiburn-uia.ps1'));
const relayCalls = (calls: any[]) => calls.filter((c) => [c.command, ...c.args].join(' ').includes('relay.ps1'));

// ===========================================================================
// 1. Pure parsers
// ===========================================================================
describe('parseArgs', () => {
  it('parses every mode, flags and defaults', () => {
    expect(aiburn.parseArgs([])).toMatchObject({ mode: 'check', explicitMode: false, json: false, start: false, allowPowerCycle: false });
    expect(aiburn.parseArgs(['--check', '--json'])).toMatchObject({ mode: 'check', json: true });
    expect(aiburn.parseArgs(['--recover', '--start', '--allow-power-cycle', '--image', 'x.img', '--wait', '30', '--burn-wait', '120', '--json']))
      .toMatchObject({ mode: 'recover', start: true, allowPowerCycle: true, image: 'x.img', waitSec: 30, burnWaitSec: 120, json: true });
    expect(aiburn.parseArgs(['--start-burn', '--wait=600'])).toMatchObject({ mode: 'start-burn', waitSec: 600 });
    expect(aiburn.parseArgs(['--reenter-brom', '--wait', '45', '--allow-power-cycle'])).toMatchObject({ mode: 'reenter-brom', waitSec: 45, allowPowerCycle: true });
    expect(aiburn.parseArgs(['--power-cycle', '--power-com', 'com9'])).toMatchObject({ mode: 'power-cycle', powerCom: 'COM9' });
    expect(aiburn.parseArgs(['--check', '--project', '/p', '--com', 'com7', '--aiburn-dir', '/a', '--bench-env', '/b']))
      .toMatchObject({ mode: 'check', project: '/p', com: 'COM7', aiburnDir: '/a', benchEnv: '/b' });
    expect(aiburn.parseArgs(['--help'])).toMatchObject({ help: true });
  });

  it('rejects conflicting modes, misplaced flags and bad values', () => {
    expect(() => aiburn.parseArgs(['--check', '--recover'])).toThrow(/一次只能选择/);
    expect(() => aiburn.parseArgs(['--recover', '--reenter-brom'])).toThrow(/一次只能选择/);
    expect(() => aiburn.parseArgs(['--start-burn', '--start'])).toThrow(/--start 只能/);
    expect(() => aiburn.parseArgs(['--check', '--allow-power-cycle'])).toThrow(/--allow-power-cycle/);
    expect(() => aiburn.parseArgs(['--start-burn', '--allow-power-cycle'])).toThrow(/--allow-power-cycle/);
    expect(() => aiburn.parseArgs(['--start-burn', '--burn-wait', '10'])).toThrow(/--burn-wait/);
    expect(() => aiburn.parseArgs(['--recover', '--wait', '0'])).toThrow(/--wait/);
    expect(() => aiburn.parseArgs(['--recover', '--wait', 'abc'])).toThrow(/--wait/);
    expect(() => aiburn.parseArgs(['--recover', '--wait'])).toThrow(/需要一个值/);
    expect(() => aiburn.parseArgs(['--recover', '--com', 'ttyS0'])).toThrow(/COMn/);
    expect(() => aiburn.parseArgs(['--bogus'])).toThrow(/未知选项/);
    expect(() => aiburn.parseArgs(['some.img'])).toThrow(/未知位置参数/);
  });
});

describe('parseBenchEnv', () => {
  it('parses bash-style assignments, quotes, export, comments and CRLF', () => {
    expect(aiburn.parseBenchEnv([
      "# bench config",
      "AIBURN_DIR='/mnt/c/Users/wuheng/Desktop/Daily/tools/aiburn'",
      "SERIAL_COM='COM7'",
      'POWER_COM=COM5',
      'export D21X_POWER_COM="COM9"',
      'INLINE=value # trailing comment',
      'not a valid line',
      '',
    ].join('\r\n'))).toEqual({
      AIBURN_DIR: '/mnt/c/Users/wuheng/Desktop/Daily/tools/aiburn',
      SERIAL_COM: 'COM7',
      POWER_COM: 'COM5',
      D21X_POWER_COM: 'COM9',
      INLINE: 'value',
    });
    expect(aiburn.parseBenchEnv('')).toEqual({});
  });
});

describe('parseIniImagePath', () => {
  it('reads image_path across sections and keeps the last assignment', () => {
    const ini = '[General]\r\nimage_path=C:/Users/Public/a.img\r\n\r\n[common]\r\nimage_path=C:/Users/Public/b.img\r\n';
    expect(aiburn.parseIniImagePath(ini)).toEqual({ imagePath: 'C:/Users/Public/b.img', imageName: 'b.img' });
    expect(aiburn.parseIniImagePath('')).toBeNull();
    expect(aiburn.parseIniImagePath('[General]\nfoo=bar\n')).toBeNull();
  });
});

describe('parseStatus', () => {
  it('parses serialhub status fields and open flag', () => {
    const st = aiburn.parseStatus('pid=9436\ncom=COM7\nbaud=115200\nopen=1\nbytes=21494\nlastrx=09:41:07\nnow=11:38:13\nlog=C:\\Users\\Public\\uartlog\\live.log');
    expect(st).toMatchObject({ present: true, pid: 9436, com: 'COM7', baud: 115200, open: true, bytes: 21494, lastrx: '09:41:07', now: '11:38:13' });
    expect(aiburn.parseStatus('pid=5\nopen=0')).toMatchObject({ present: true, pid: 5, open: false });
    expect(aiburn.parseStatus('')).toMatchObject({ present: false, open: false, pid: null });
  });
});

describe('parseAiBurnLog', () => {
  it('parses a connected log with the target image block', () => {
    const parsed = aiburn.parseAiBurnLog(logBlock('/mnt/c/Users/Public/' + ALIAS_NAME) + CONNECT_LINES);
    expect(parsed.device.state).toBe('connected');
    expect(parsed.deviceConnected).toBe(true);
    expect(parsed.device.lastConnect.text).toContain('The status of device:  true');
    expect(parsed.device.lastConnect.ts).toBe('2026-12-22 20:27:15');
    expect(parsed.burn.state).toBe('idle');
    expect(parsed.lastParse).toMatchObject({
      imageName: ALIAS_NAME, socType: 'd21x', boardType: 'd211db_v3_nand_page_2k_block_128k',
      imageVersion: '1.0.0', storageType: 'spi-nand', storageId: 'P=2K,B=128K', metaCount: 9, complete: true,
    });
  });

  it('connected → No device available flips to disconnected; false also disconnects', () => {
    const off = aiburn.parseAiBurnLog(logBlock('/mnt/c/Users/Public/' + ALIAS_NAME) + CONNECT_LINES + DISCONNECT_LINES);
    expect(off.device.state).toBe('disconnected');
    expect(off.deviceConnected).toBe(false);
    expect(off.device.lastDisconnect.text).toContain('No device available');
    const explicitFalse = aiburn.parseAiBurnLog(logBlock('/x.img') + CONNECT_LINES + '[debug] [2026-12-22 20:27:44] The status of device:  false\n');
    expect(explicitFalse.device.state).toBe('disconnected');
  });

  it('device available / Try to connect without status true is connecting, not connected', () => {
    const connecting = aiburn.parseAiBurnLog(logBlock('/x.img') + [
      '[debug] [2026-12-22 20:27:15] There are "1" device available',
      '',
      '[debug] [2026-12-22 20:27:15] Try to connect the ArtInChip device "1:2-1" ...',
      '[debug] [2026-12-22 20:27:15] Try to get device hd info...',
      '',
    ].join('\n'));
    expect(connecting.device.state).toBe('connecting');
    expect(connecting.deviceConnected).toBe(false);
    expect(connecting.device.lastConnecting.text).toContain('Try to connect');
  });

  it('parses a successful burn (Start → success → Reboot) and attributes it to the current connection', () => {
    const parsed = aiburn.parseAiBurnLog(logBlock('/x.img') + CONNECT_LINES + BURN_LINES);
    expect(parsed.burn.state).toBe('success');
    expect(parsed.burn.successMarker).toBe(true);
    expect(parsed.burn.rebooted).toBe(true);
    expect(parsed.burn.lastStart.ts).toBe('2026-12-22 20:28:43');
    expect(parsed.burn.lastSuccess.ts).toBe('2026-12-22 20:28:55');
    expect(parsed.burn.lastReboot.text).toContain('Reboot the device');
    expect(parsed.burn.successOnCurrentConnection).toBe(true);
    expect(parsed.burn.freshConnectionAfterSuccess).toBe(false);
    expect(parsed.burn.metaSent).toBe(2);
    expect(parsed.burn.metaTotal).toBe(9);
    expect(parsed.burn.count).toMatchObject({ starts: 1, successes: 1, reboots: 1, failures: 0 });
  });

  it('a new connection after reboot is a fresh connection (allows a new burn, no false duplicate)', () => {
    const parsed = aiburn.parseAiBurnLog(logBlock('/x.img') + CONNECT_LINES + BURN_LINES + CONNECT_AFTER_BURN);
    expect(parsed.device.state).toBe('connected');
    expect(parsed.burn.state).toBe('success');
    expect(parsed.burn.successOnCurrentConnection).toBe(false);
    expect(parsed.burn.freshConnectionAfterSuccess).toBe(true);
    expect(parsed.device.lastConnect.line).toBeGreaterThan(parsed.burn.lastSuccess.line);
  });

  it('detects an active burn (Start online without completion) and a failed burn', () => {
    const active = aiburn.parseAiBurnLog(logBlock('/x.img') + CONNECT_LINES + '[debug] [2026-12-22 20:28:43] Start burn online ...\n');
    expect(active.burn.state).toBe('burning');
    expect(active.burn.active).toBe(true);
    expect(active.burn.successOnCurrentConnection).toBe(false);

    const failed = aiburn.parseAiBurnLog(logBlock('/x.img') + CONNECT_LINES +
      '[debug] [2026-12-22 20:28:43] Start burn online ...\n' +
      '[error] [2026-12-22 20:28:50] Burn online failed: verify error\n');
    expect(failed.burn.state).toBe('failed');
    expect(failed.burn.lastFailure.text).toContain('Burn online failed');
    expect(failed.burn.count.failures).toBe(1);
  });

  it('ignores the benign "Open img history failed!" error and stale failures before the start', () => {
    const benign = aiburn.parseAiBurnLog(logBlock('/x.img') + CONNECT_LINES + BURN_LINES + '[error] [2026-12-22 20:29:00] Open img history failed!\n');
    expect(benign.burn.state).toBe('success');
    expect(benign.burn.count.failures).toBe(0);

    const staleFailure = aiburn.parseAiBurnLog('[error] [2026-12-22 20:00:00] Burn online failed: old\n' + logBlock('/x.img') + CONNECT_LINES);
    expect(staleFailure.burn.state).toBe('idle');
  });

  it('uses the last Parse block and flags incomplete parse blocks', () => {
    const two = aiburn.parseAiBurnLog(
      logBlock('/mnt/c/Users/Public/' + TARGET_NAME) +
      '[debug] [2026-12-22 20:49:51] Parse the image header from "C:/Users/Public/' + ALIAS_NAME + '"\n' +
      '[debug] [2026-12-22 20:49:51] Board type: "d211db_v3_nand_page_2k_block_128k"\n' +
      '[debug] [2026-12-22 20:49:51] Meta count: "9" \n');
    expect(two.parseCount).toBe(2);
    expect(two.lastParse.imageName).toBe(ALIAS_NAME);
    expect(two.lastParse.complete).toBe(true);

    const incomplete = aiburn.parseAiBurnLog('[debug] [2026-12-22 20:49:51] Parse the image header from "C:/Users/Public/a.img"\n');
    expect(incomplete.lastParse.complete).toBe(false);
    expect(incomplete.lastParse.boardType).toBeNull();
    expect(aiburn.parseAiBurnLog('').lastParse).toBeNull();
    expect(aiburn.parseAiBurnLog('').device.state).toBe('unknown');
  });
});

describe('parseBootRomList / parseVersionOutput / parseProcessOutput', () => {
  it('parses upgcmd -l output (Boot ROM present, absent, garbage)', () => {
    expect(aiburn.parseBootRomList(UPG_BOOTROM)).toMatchObject({ present: true, count: 1, bootStage: 'Boot ROM (D21xB)', bootRom: true, busPort: '1:2-1' });
    expect(aiburn.parseBootRomList('No USB device\n')).toMatchObject({ present: false, count: 0, bootRom: false });
    expect(aiburn.parseBootRomList('garbage')).toMatchObject({ present: null, bootRom: null });
  });

  it('parses a version capture into prompt / build stamp / image version', () => {
    const v = aiburn.parseVersionOutput(VERSION_CAPTURE);
    expect(v).toMatchObject({
      shellPrompt: true,
      welcome: 'Welcome to ArtInChip Luban-Lite 1.2.2 [D21x Inside]',
      imageVersion: '1.0.0',
      builtOn: 'Dec 22 2026 17:00:54',
    });
    expect(aiburn.parseVersionOutput('noise only')).toMatchObject({ shellPrompt: false, builtOn: null });
  });

  it('parses Get-Process JSON (single, array, empty, garbage) and /Date/ timestamps', () => {
    expect(aiburn.parseProcessOutput('{"Id":18372,"StartTime":"\\/Date(1797942428413)\\/","MainWindowTitle":"AiBurn v2.1.1","Responding":true}')).toMatchObject({
      running: true, pids: [18372], title: 'AiBurn v2.1.1', responding: true, error: null,
    });
    expect(aiburn.parseProcessOutput('[{"Id":1},{"Id":2}]')).toMatchObject({ running: true, pids: [1, 2] });
    expect(aiburn.parseProcessOutput('')).toMatchObject({ running: false, pids: [] });
    expect(aiburn.parseProcessOutput('not json')).toMatchObject({ running: null });
  });
});

// ===========================================================================
// 2. resolveRuntime — project-root preference, bench.env, overrides
// ===========================================================================
describe('resolveRuntime', () => {
  it('resolves projectRoot from logs/hm2b/<run>/driver-batch/ installation path', () => {
    const ws = workspace();
    const scriptPath = path.join(ws.projectRoot, 'logs', 'hm2b', 'R20261224T010000Z-test', 'driver-batch', 'aiburn.mjs');
    const parsed = aiburn.parseArgs(['--check']);
    const rt = aiburn.resolveRuntime(parsed, {
      cwd: ws.root, home: ws.home, scriptPath,
      env: { D21X_BENCH_ENV: ws.benchEnvPath, D21X_PUBLIC_DIR: ws.publicDir, D21X_UARTLOG_DIR: ws.uartlogDir },
    });
    expect(rt.projectRoot).toBe(ws.projectRoot);
    expect(rt.installed).toBe(true);
    expect(rt.runId).toBe('R20261224T010000Z-test');
    expect(rt.helperPath).toBe('logs/hm2b/R20261224T010000Z-test/driver-batch/aiburn.mjs');
    expect(rt.aiburnDir).toBe(ws.aiburnDir);
    expect(rt.aiburnDirValid).toBe(true);
    expect(rt.serialCom).toBe('COM7');
    expect(rt.iniExists).toBe(true);
    expect(rt.upgcmdExists).toBe(true);
    expect(rt.skills.serialExists).toBe(true);
  });

  it('falls back to --project then cwd; env/flags override bench.env', () => {
    const ws = workspace();
    const base = { cwd: ws.root, home: ws.home, env: { D21X_BENCH_ENV: ws.benchEnvPath, D21X_PUBLIC_DIR: ws.publicDir, D21X_UARTLOG_DIR: ws.uartlogDir } };
    const script = path.join(ws.root, 'tools', 'aiburn.mjs');
    const viaProject = aiburn.resolveRuntime(aiburn.parseArgs(['--check', '--project', ws.projectRoot]), { ...base, scriptPath: script });
    expect(viaProject.projectRoot).toBe(ws.projectRoot);
    expect(viaProject.installed).toBe(false);
    const viaCwd = aiburn.resolveRuntime(aiburn.parseArgs(['--check']), { ...base, cwd: ws.projectRoot, scriptPath: script });
    expect(viaCwd.projectRoot).toBe(ws.projectRoot);
    expect(viaCwd.projectSource).toBe('cwd');

    const overridden = aiburn.resolveRuntime(aiburn.parseArgs(['--check', '--project', ws.projectRoot, '--com', 'COM9', '--power-com', 'COM6', '--image', '/tmp/x.img']), {
      ...base, scriptPath: script, env: { ...base.env, AIBURN_DIR: ws.aiburnDir, SERIAL_COM: 'COM8' },
    });
    expect(overridden.serialCom).toBe('COM9');
    expect(overridden.powerCom).toBe('COM6');
    expect(overridden.imageOverride).toBe('/tmp/x.img');
    expect(overridden.aiburnDirSource).toBe('env:AIBURN_DIR');
  });
});

// ===========================================================================
// 3. inspectState / --check (strictly read-only)
// ===========================================================================
describe('inspectState / --check', () => {
  it('reports the real-bench healthy shape: same-sha alias parsed, connected after success, upgcmd secondary', async () => {
    const ws = reconnectedAfterBurnWorkspace();
    const runtime = runtimeFor(ws);
    const s = simulate(ws);
    const result = await aiburn.runCheck(runtime, s.deps);

    expect(result).toMatchObject({
      mode: 'check', readonly: true, exitCode: 0, ok: true,
      status: 'ready', ready: true, deviceConnected: true, deviceState: 'connected',
      burnState: 'success', targetReady: true, processRunning: true,
      recommendedCommand: '--recover --start',
    });
    expect(result.lastBurnSuccess).toMatchObject({ ts: '2026-12-22 20:28:55' });
    expect(result.state.image).toMatchObject({ targetReady: true, matchesTarget: true, basis: 'sha256', alias: true, sameName: false });
    expect(result.state.image.target.name).toBe(TARGET_NAME);
    expect(result.state.image.parsed.name).toBe(ALIAS_NAME);
    expect(result.state.image.target.sha256).toBe(sha(IMG_CONTENT));
    expect(result.state.image.parsed.sha256).toBe(sha(IMG_CONTENT));
    expect(result.state.image.buildEvidence.sha256).toBe(sha(IMG_CONTENT));
    expect(result.state.burn.freshConnectionAfterSuccess).toBe(true);
    expect(result.state.bootRom).toMatchObject({ available: true, ok: true, present: true, bootRom: true, bootStage: 'Boot ROM (D21xB)' });
    expect(result.state.serialhub).toMatchObject({ present: true, alive: true, open: true, com: 'COM7', pid: 1234, queueCount: 0 });
    expect(result.state.process).toMatchObject({ running: true, pids: [18372], title: 'AiBurn v2.1.1' });
    expect(result.state.warnings.join(' ')).toContain('sha256 相同');
    expect(result.nextSteps[0]).toContain('--recover --start');
    expectNoAiBurnRestart(s.calls);
  });

  it('accepts same-content alias without build evidence (ini target sha) and falls back to basename when no sha is available', async () => {
    const ws = workspace({ buildEvidence: false });
    const runtime = runtimeFor(ws);
    const s = simulate(ws);
    const result = await aiburn.runCheck(runtime, s.deps);
    expect(result.status).toBe('ready');
    expect(result.state.image).toMatchObject({ basis: 'sha256', matchesTarget: true, alias: true });
    expect(result.state.image.target.shaSource).toBe('ini-file');

    // No build evidence, no readable files -> basename fallback only.
    const ws2 = workspace({ buildEvidence: false, iniImage: 'alias' });
    fs.rmSync(ws2.targetImg, { force: true });
    fs.rmSync(ws2.aliasImg, { force: true });
    const r2 = await aiburn.runCheck(runtimeFor(ws2), simulate(ws2).deps);
    expect(r2.state.image.matchesTarget).toBe(true);
    expect(r2.state.image.basis).toBe('basename');
  });

  it('flags a target mismatch when parsed content differs from the build-evidence sha', async () => {
    const ws = workspace({ targetContent: 'TARGET-CONTENT-AAAA\n', aliasContent: 'PARSED-CONTENT-BBBB\n' });
    const s = simulate(ws);
    const result = await aiburn.runCheck(runtimeFor(ws), s.deps);
    expect(result.status).toBe('target-mismatch');
    expect(result.ready).toBe(false);
    expect(result.targetReady).toBe(false);
    expect(result.recommendedCommand).toBeNull();
    expect(result.state.image.reasons).toContain('image-mismatch');
    expect(result.state.image.basis).toBe('mismatch');
    expect(result.message).toContain('未解析/不一致');
    expect(result.nextSteps.join(' ')).toContain('reload');
  });

  it('flags connected-but-not-parsed (no Parse header) as target-mismatch, not ready', async () => {
    const ws = workspace();
    ws.setLog('[debug] [2026-12-22 20:27:08] Software Version: "2.1.1"\n' + CONNECT_LINES);
    const result = await aiburn.runCheck(runtimeFor(ws), simulate(ws).deps);
    expect(result.status).toBe('target-mismatch');
    expect(result.state.image.reasons).toContain('not-parsed');
  });

  it('classifies disconnected / connecting / burning / already-succeeded states', async () => {
    const disconnected = await aiburn.runCheck(runtimeFor(disconnectedWorkspace()), simulate(disconnectedWorkspace()).deps);
    // (re-create deterministic fixtures for each classification)
    const wsOff = disconnectedWorkspace();
    const rOff = await aiburn.runCheck(runtimeFor(wsOff), simulate(wsOff).deps);
    expect(rOff.status).toBe('disconnected');
    expect(rOff.deviceConnected).toBe(false);
    expect(rOff.recommendedCommand).toBe('--recover --start');
    expect(rOff.state.device.lastMarker.text).toContain('No device available');
    expect(rOff.state.burn.state).toBe('idle');
    expect(disconnected.status).toBe('disconnected');

    const wsConnecting = workspace();
    wsConnecting.setLog(logBlock(wsConnecting.aliasImg) + [
      '[debug] [2026-12-22 20:27:15] There are "1" device available',
      '',
      '[debug] [2026-12-22 20:27:15] Try to connect the ArtInChip device "1:2-1" ...',
      '',
    ].join('\n'));
    const rConn = await aiburn.runCheck(runtimeFor(wsConnecting), simulate(wsConnecting).deps);
    expect(rConn.status).toBe('connecting');
    expect(rConn.deviceConnected).toBe(false);
    expect(rConn.recommendedCommand).toBe('--check');

    const wsBurning = burningWorkspace();
    const rBurning = await aiburn.runCheck(runtimeFor(wsBurning), simulate(wsBurning).deps);
    expect(rBurning.status).toBe('burning');
    expect(rBurning.burnState).toBe('burning');
    expect(rBurning.recommendedCommand).toBe('--check');

    const wsDone = alreadySucceededWorkspace();
    const rDone = await aiburn.runCheck(runtimeFor(wsDone), simulate(wsDone).deps);
    expect(rDone.status).toBe('already-succeeded');
    expect(rDone.deviceConnected).toBe(true);
    expect(rDone.recommendedCommand).toBeNull();
    expect(rDone.state.burn.successOnCurrentConnection).toBe(true);
  });

  it('tolerates missing process, missing log, missing serialhub, missing upgcmd (never throws; check exits 0)', async () => {
    const ws = workspace({ upgcmd: false, serialhub: false, log: null });
    const s = simulate(ws, { process: 'error' });
    const result = await aiburn.runCheck(runtimeFor(ws), s.deps);
    expect(result.exitCode).toBe(0);
    expect(result.ok).toBe(true);
    expect(result.status).toBe('no-log');
    expect(result.state.process.running).toBeNull();
    expect(result.state.process.error).toBeTruthy();
    expect(result.state.log.exists).toBe(false);
    expect(result.state.serialhub.present).toBe(false);
    expect(result.state.bootRom.available).toBe(false);
    expect(result.state.bootRom.error).toContain('upgcmd.exe 不存在');
    expect(result.state.warnings.length).toBeGreaterThan(0);

    // Process missing while the log says connected: still exit 0, classified aiburn-down.
    const ws2 = workspace({ upgcmd: false, serialhub: false });
    const r2 = await aiburn.runCheck(runtimeFor(ws2), simulate(ws2, { process: false }).deps);
    expect(r2.exitCode).toBe(0);
    expect(r2.status).toBe('aiburn-down');
    expect(r2.processRunning).toBe(false);
    expect(r2.recommendedCommand).toBeNull();
    expect(r2.nextSteps.join(' ')).toContain('人工');

    // Process lookup failure with a healthy log: tolerate -> ready with warning.
    const ws3 = workspace();
    const r3 = await aiburn.runCheck(runtimeFor(ws3), simulate(ws3, { process: 'error' }).deps);
    expect(r3.exitCode).toBe(0);
    expect(r3.processRunning).toBeNull();
    expect(r3.status).toBe('ready');
    expect(r3.state.warnings.join(' ')).toContain('无法确认 AiBurn 进程状态');
  });

  it('--check is strictly read-only: only Get-Process + upgcmd -l, no serial/uart/relay/UIA, no writes', async () => {
    const ws = disconnectedWorkspace();
    const runtime = runtimeFor(ws);
    const before = {
      log: fs.readFileSync(ws.latestLogPath, 'utf8'),
      logMtime: fs.statSync(ws.latestLogPath).mtimeMs,
      ini: fs.readFileSync(ws.iniPath, 'utf8'),
      status: fs.readFileSync(ws.statusPath, 'utf8'),
      hubPid: fs.readFileSync(ws.hubPidPath, 'utf8'),
    };
    const s = simulate(ws);
    const result = await aiburn.runCheck(runtime, s.deps);

    expect(result.exitCode).toBe(0);
    expect(result.readonly).toBe(true);
    expect(result.status).toBe('disconnected');
    expect(s.writeCalls).toEqual([]);
    // Only process lookup + upgcmd -l were invoked.
    for (const call of s.calls) {
      const line = [call.command, ...call.args].join(' ');
      expect(line).toMatch(/Get-Process AiBurn|upgcmd\.exe/);
    }
    expect(callsMatching(s.calls, /Get-Process AiBurn/)).toHaveLength(1);
    expect(callsMatching(s.calls, /upgcmd\.exe/)).toHaveLength(1);
    for (const re of [/serial/, /d211-uart\.ps1/, /aiburn-uia\.ps1/, /relay\.ps1/, /restart_aiburn/, /Stop-Process/, /taskkill/i]) {
      expect(callsMatching(s.calls, re)).toEqual([]);
    }
    // Fixture files untouched.
    expect(fs.readFileSync(ws.latestLogPath, 'utf8')).toBe(before.log);
    expect(fs.statSync(ws.latestLogPath).mtimeMs).toBe(before.logMtime);
    expect(fs.readFileSync(ws.iniPath, 'utf8')).toBe(before.ini);
    expect(fs.readFileSync(ws.statusPath, 'utf8')).toBe(before.status);
    expect(fs.readFileSync(ws.hubPidPath, 'utf8')).toBe(before.hubPid);
    expectNoAiBurnRestart(s.calls);
  });

  it('--check tolerates an upgcmd failure and a malformed serialhub status', async () => {
    const ws = workspace();
    fs.writeFileSync(ws.statusPath, 'garbage without equals\n');
    const s = simulate(ws, { upgcmdError: true });
    const result = await aiburn.runCheck(runtimeFor(ws), s.deps);
    expect(result.exitCode).toBe(0);
    expect(result.state.bootRom).toMatchObject({ available: true, ok: false });
    expect(result.state.bootRom.error).toBeTruthy();
    expect(result.state.serialhub.present).toBe(true);
    expect(result.state.serialhub.open).toBe(false);
  });
});

// ===========================================================================
// 4. Pure decision matrix
// ===========================================================================
describe('decideStart / decideRecovery / recommendAction', () => {
  it('decideStart allows only connected + parsed + idle, and refuses duplicate burning/success', async () => {
    const sample = async (ws: any, simOpts: any = {}) => {
      const s = simulate(ws, simOpts);
      return aiburn.inspectState(runtimeFor(ws), s.deps);
    };
    const ready = await sample(workspace());
    expect(aiburn.decideStart(ready)).toMatchObject({ allowed: true, reason: null, exitCode: 0 });

    const off = await sample(disconnectedWorkspace());
    expect(aiburn.decideStart(off)).toMatchObject({ allowed: false, reason: 'not-connected', exitCode: 2 });

    const burning = await sample(burningWorkspace());
    expect(aiburn.decideStart(burning)).toMatchObject({ allowed: false, reason: 'already-burning', exitCode: 3 });

    const done = await sample(alreadySucceededWorkspace());
    expect(aiburn.decideStart(done)).toMatchObject({ allowed: false, reason: 'already-succeeded', exitCode: 0 });

    const mismatch = await sample(workspace({ targetContent: 'A', aliasContent: 'B' }));
    expect(aiburn.decideStart(mismatch)).toMatchObject({ allowed: false, reason: 'target-mismatch', exitCode: 3 });

    const down = await sample(disconnectedWorkspace(), { process: false });
    expect(aiburn.decideStart(down)).toMatchObject({ allowed: false, reason: 'aiburn-not-running', exitCode: 3 });

    const noLog = workspace({ log: null });
    expect(aiburn.decideStart(await sample(noLog))).toMatchObject({ allowed: false, reason: 'log-missing', exitCode: 3 });
  });

  it('decideRecovery matrix covers ready / disconnected / connecting / burning / success / mismatch / down', async () => {
    const stateOf = async (ws: any, simOpts: any = {}) => aiburn.inspectState(runtimeFor(ws), simulate(ws, simOpts).deps);

    const ready = await stateOf(workspace());
    expect(aiburn.decideRecovery(ready)).toMatchObject({ action: 'ready', terminal: true, exitCode: 0 });
    expect(aiburn.decideRecovery(ready, { start: true })).toMatchObject({ action: 'start-burn', terminal: true, exitCode: 0 });
    expect(aiburn.recommendAction(ready).command).toBe('--recover --start');

    const off = await stateOf(disconnectedWorkspace());
    expect(aiburn.decideRecovery(off)).toMatchObject({ action: 'connect', terminal: false });
    expect(aiburn.decideRecovery(off, { start: true })).toMatchObject({ action: 'connect', terminal: false, startAfterConnect: true });

    const wsConn = workspace();
    wsConn.setLog(logBlock(wsConn.aliasImg) + '[debug] [2026-12-22 20:27:15] There are "1" device available\n[debug] [2026-12-22 20:27:15] Try to connect the ArtInChip device "1:2-1" ...\n');
    const connecting = await stateOf(wsConn);
    expect(aiburn.classifyState(connecting).status).toBe('connecting');
    expect(aiburn.decideRecovery(connecting)).toMatchObject({ action: 'grace-wait', terminal: false });

    const burning = await stateOf(burningWorkspace());
    expect(aiburn.decideRecovery(burning)).toMatchObject({ action: 'wait-burning', terminal: true, exitCode: 0 });
    expect(aiburn.decideRecovery(burning, { start: true })).toMatchObject({ action: 'wait-burning', terminal: true, exitCode: 3 });

    const done = await stateOf(alreadySucceededWorkspace());
    expect(aiburn.decideRecovery(done)).toMatchObject({ action: 'already-succeeded', terminal: true, exitCode: 0 });
    expect(aiburn.decideRecovery(done, { start: true })).toMatchObject({ action: 'already-succeeded', terminal: true, exitCode: 0 });

    const mismatch = await stateOf(workspace({ targetContent: 'A', aliasContent: 'B' }));
    expect(aiburn.decideRecovery(mismatch)).toMatchObject({ action: 'manual-reload', terminal: true, exitCode: 3 });
    expect(aiburn.recommendAction(mismatch).command).toBeNull();

    const down = await stateOf(disconnectedWorkspace(), { process: false });
    expect(aiburn.decideRecovery(down)).toMatchObject({ action: 'manual-aiburn', terminal: true, exitCode: 3 });

    const noLog = await stateOf(workspace({ log: null }));
    expect(aiburn.decideRecovery(noLog)).toMatchObject({ action: 'manual-log', terminal: true, exitCode: 3 });
  });
});

// ===========================================================================
// 5. --recover flows (injected exec; no hardware)
// ===========================================================================
describe('runRecover', () => {
  it('already connected + parsed: reports ready without sending aicupg, touching serialhub or UIA', async () => {
    const ws = workspace();
    const s = simulate(ws);
    const result = await aiburn.runRecover(runtimeFor(ws, ['--recover']), { waitSec: 2 }, s.deps);
    expect(result).toMatchObject({ mode: 'recover', status: 'ready', exitCode: 0, ok: true, started: false, burned: false, deviceConnected: true, targetReady: true });
    expect(serialStopCalls(s.calls)).toEqual([]);
    expect(serialStartCalls(s.calls)).toEqual([]);
    expect(uartSendCalls(s.calls)).toEqual([]);
    expect(uiaCalls(s.calls)).toEqual([]);
    expect(relayCalls(s.calls)).toEqual([]);
    expect(s.writeCalls).toEqual([]);
    expect(result.nextSteps.join(' ')).toContain('--start-burn');
    expectNoAiBurnRestart(s.calls);
  });

  it('already succeeded on the current connection: --recover --start never duplicates the burn', async () => {
    const ws = alreadySucceededWorkspace();
    const s = simulate(ws);
    const result = await aiburn.runRecover(runtimeFor(ws, ['--recover', '--start']), { start: true, waitSec: 2, postBurnWaitMs: 0 }, s.deps);
    expect(result).toMatchObject({ status: 'already-succeeded', exitCode: 0, started: false, burned: false });
    expect(uiaCalls(s.calls)).toEqual([]);
    expect(serialStartCalls(s.calls)).toEqual([]);
    expect(uartSendCalls(s.calls)).toEqual([]);
    expectNoAiBurnRestart(s.calls);
  });

  it('disconnected: stops serialhub first, then sends aicupg with the exact d211-uart.ps1 arguments, waits for the existing connected marker, and does NOT start a burn without --start', async () => {
    const ws = disconnectedWorkspace();
    const s = simulate(ws); // default uartSend appends CONNECT_LINES
    const result = await aiburn.runRecover(runtimeFor(ws, ['--recover']), { waitSec: 5 }, s.deps);

    expect(result).toMatchObject({ status: 'ready', exitCode: 0, ok: true, started: false, burned: false, deviceConnected: true });
    const stops = serialStopCalls(s.calls);
    const uarts = uartSendCalls(s.calls);
    expect(stops).toHaveLength(1);
    expect(uarts).toHaveLength(1);
    expect(uiaCalls(s.calls)).toEqual([]);
    expect(serialStartCalls(s.calls)).toEqual([]);
    expect(relayCalls(s.calls)).toEqual([]);
    expect(stops[0].at).toBeLessThanOrEqual(uarts[0].at);

    const uart = uarts[0];
    expect(uart.args).toEqual(expect.arrayContaining(['-Action', 'send', '-Com', 'COM7', '-Cmd', 'aicupg', '-WaitSec', '3']));
    expect(uart.args).toContain('-Out');
    expect(uart.args[uart.args.indexOf('-Out') + 1]).toMatch(/uart_aiburn_tx\.log$/);
    expect(uart.args[uart.args.indexOf('-File') + 1]).toMatch(/d211-uart\.ps1$/);
    expect(result.send).toMatchObject({ sent: true, txSent: true, rxEmpty: true, openFail: false });
    expect(result.actions.map((a: any) => a.action)).toEqual(['serial.stop', 'uart.send-aicupg']);
    // serialhub stays stopped (COM released for AiBurn); the 09:41-style connected line is accepted.
    expect(result.state.device.state).toBe('connected');
    // public scripts copied from project skills (write, but only into Public dir).
    expect(s.writeCalls.some((w: any) => w.p.includes('d211-uart.ps1'))).toBe(true);
    expect(result.nextSteps.join(' ')).toContain('--start-burn');
    expectNoAiBurnRestart(s.calls);
  });

  it('disconnected + --start: full no-restart flow connect → UIA start → burn success → serialhub restarted → version probe', async () => {
    const ws = disconnectedWorkspace();
    const s = simulate(ws); // uart appends connect; uia appends BURN_LINES; serial send appends VERSION_CAPTURE
    const result = await aiburn.runRecover(runtimeFor(ws, ['--recover', '--start']), {
      start: true, waitSec: 5, burnWaitSec: 60, postBurnWaitMs: 0, probeAttempts: 1, probeWindowMs: 50,
    }, s.deps);

    expect(result).toMatchObject({
      mode: 'recover', status: 'success', exitCode: 0, ok: true,
      started: true, burned: true, targetReady: true,
    });
    expect(result.burn.success.ts).toBe('2026-12-22 20:28:55');
    expect(result.burn.reboot.ts).toBe('2026-12-22 20:28:55');
    expect(result.bootCheck).toMatchObject({ ok: true, shellPrompt: true, builtOn: 'Dec 22 2026 17:00:54', imageVersion: '1.0.0' });
    expect(result.bootCheck.serialhub).toMatchObject({ open: true, alive: true });

    // Chronology: pre-send serial stop < aicupg < UIA start < post-burn serial stop < serial start < version probe.
    const stops = serialStopCalls(s.calls);
    const starts = serialStartCalls(s.calls);
    const sends = serialSendCalls(s.calls);
    const uias = uiaCalls(s.calls);
    const uarts = uartSendCalls(s.calls);
    expect(uarts).toHaveLength(1);
    expect(uias).toHaveLength(1);
    expect(stops).toHaveLength(2);
    expect(starts).toHaveLength(1);
    expect(sends).toHaveLength(1);
    expect(stops[0].at).toBeLessThanOrEqual(uarts[0].at);
    expect(uarts[0].at).toBeLessThanOrEqual(uias[0].at);
    expect(uias[0].at).toBeLessThanOrEqual(stops[1].at);
    expect(stops[1].at).toBeLessThanOrEqual(starts[0].at);
    expect(starts[0].at).toBeLessThanOrEqual(sends[0].at);
    expect(starts[0].args.slice(1)).toEqual(['COM7']);
    expect(starts[0].options.env.NO_WEB).toBe('1');
    expect(sends[0].args).toEqual(['send', 'version']);
    // Exactly one "Start burn online" (never clicked twice / never duplicated success).
    expect((result.state.log.lastParse?.imageName)).toBe(ALIAS_NAME);
    expect(result.actions.map((a: any) => a.action)).toEqual([
      'serial.stop', 'uart.send-aicupg', 'uia.start', 'serial.stop', 'serial.start', 'serial.probe-version',
    ]);
    expectNoAiBurnRestart(s.calls);
  });

  it('connected but target mismatch: refuses --recover --start (exit 3) without disturbing serial/USB', async () => {
    const ws = workspace({ targetContent: 'TARGET-ONLY\n', aliasContent: 'PARSED-OTHER\n' });
    const s = simulate(ws);
    const result = await aiburn.runRecover(runtimeFor(ws, ['--recover', '--start']), { start: true, waitSec: 2 }, s.deps);
    expect(result).toMatchObject({ status: 'target-mismatch', exitCode: 3, ok: false, started: false, burned: false });
    expect(result.message).toContain('未开始烧录');
    expect(result.nextSteps.join(' ')).toContain('reload');
    expect(serialStopCalls(s.calls)).toEqual([]);
    expect(uartSendCalls(s.calls)).toEqual([]);
    expect(uiaCalls(s.calls)).toEqual([]);
    expectNoAiBurnRestart(s.calls);
  });

  it('send OPEN FAIL without --allow-power-cycle: exit 2 + manual K2+iBOOT+K1 RESET hint with evidence; never power-cycles', async () => {
    const ws = disconnectedWorkspace();
    const s = simulate(ws, { uartSend: () => 'OPEN FAIL: COM7 : Access to the port is denied\n' });
    const result = await aiburn.runRecover(runtimeFor(ws, ['--recover']), { waitSec: 2 }, s.deps);
    expect(result).toMatchObject({ status: 'not-connected', exitCode: 2, ok: false, deviceConnected: false });
    expect(result.manualHint.action).toBe('K2+iBOOT+K1 RESET');
    expect(result.manualHint.text).toContain('按住 K2');
    expect(result.manualHint.text).toContain('K1');
    expect(result.manualHint.evidence.send).toMatchObject({ sent: false, openFail: true });
    expect(result.manualHint.evidence.logTail.length).toBeGreaterThan(0);
    expect(result.send).toMatchObject({ sent: false, openFail: true });
    expect(relayCalls(s.calls)).toEqual([]);
    expect(uiaCalls(s.calls)).toEqual([]);
    expect(serialStartCalls(s.calls)).toEqual([]);
    expect(result.nextSteps.join(' ')).toContain('K2');
    expectNoAiBurnRestart(s.calls);
  });

  it('--allow-power-cycle: send fails → exactly one relay cycle (A00100A1 then A00101A2 on COM5) → Boot ROM connects', async () => {
    const ws = disconnectedWorkspace();
    const s = simulate(ws, {
      uartSend: () => 'OPEN FAIL: COM7 : Access to the port is denied\n',
      relay: (hex: string, w: any) => {
        if (hex === 'A00101A2') w.appendLog(CONNECT_LINES);
        return `WROTE ${hex} -> COM5\n`;
      },
    });
    const result = await aiburn.runRecover(runtimeFor(ws, ['--recover', '--allow-power-cycle']), { allowPowerCycle: true, waitSec: 3 }, s.deps);
    expect(result).toMatchObject({ status: 'ready', exitCode: 0, ok: true, deviceConnected: true });
    expect(result.powerCycle).toMatchObject({ ok: true, port: 'COM5', cooldownMs: 2000 });
    expect(result.powerCycle.steps.map((x: any) => x.hex)).toEqual(['A00100A1', 'A00101A2']);
    const relays = relayCalls(s.calls);
    expect(relays).toHaveLength(2);
    expect(relays[0].args).toEqual(expect.arrayContaining(['-Port', 'COM5', '-Hex', 'A00100A1']));
    expect(relays[1].args).toEqual(expect.arrayContaining(['-Port', 'COM5', '-Hex', 'A00101A2']));
    expect(relays[1].at - relays[0].at).toBeGreaterThanOrEqual(2000);
    // serial stop → failed aicupg → relay off → relay on.
    const stops = serialStopCalls(s.calls);
    const uarts = uartSendCalls(s.calls);
    expect(stops).toHaveLength(1);
    expect(uarts).toHaveLength(1);
    expect(stops[0].at).toBeLessThanOrEqual(uarts[0].at);
    expect(uarts[0].at).toBeLessThanOrEqual(relays[0].at);
    expect(uiaCalls(s.calls)).toEqual([]);
    expect(result.attempts.map((a: any) => a.phase)).toEqual(['after-power-cycle']);
    expectNoAiBurnRestart(s.calls);
  });

  it('--allow-power-cycle after a sent-but-RX-EMPTY aicupg: power cycle alone lets Boot ROM reconnect (no second aicupg)', async () => {
    const ws = disconnectedWorkspace();
    const s = simulate(ws, {
      uartSend: () => 'TX SENT: aicupg\nRX EMPTY\n',
      relay: (hex: string, w: any) => {
        if (hex === 'A00101A2') w.appendLog(CONNECT_LINES);
        return `WROTE ${hex} -> COM5\n`;
      },
    });
    const result = await aiburn.runRecover(runtimeFor(ws, ['--recover', '--allow-power-cycle']), { allowPowerCycle: true, waitSec: 2 }, s.deps);
    expect(result).toMatchObject({ status: 'ready', exitCode: 0, ok: true, deviceConnected: true });
    expect(uartSendCalls(s.calls)).toHaveLength(1);
    expect(relayCalls(s.calls)).toHaveLength(2);
    expect(result.attempts.map((a: any) => [a.phase, a.connected])).toEqual([['after-aicupg', false], ['after-power-cycle', true]]);
    expect(result.sendRetry).toBeNull();
    expectNoAiBurnRestart(s.calls);
  });

  it('--allow-power-cycle: power cycle does not connect → one aicupg retry after power-on → connects', async () => {
    const ws = disconnectedWorkspace();
    let uartCount = 0;
    const s = simulate(ws, {
      uartSend: (_w: any) => {
        uartCount++;
        if (uartCount === 2) ws.appendLog(CONNECT_LINES);
        return 'TX SENT: aicupg\nRX EMPTY\n';
      },
      relay: (hex: string) => `WROTE ${hex} -> COM5\n`,
    });
    const result = await aiburn.runRecover(runtimeFor(ws, ['--recover', '--allow-power-cycle']), { allowPowerCycle: true, waitSec: 1 }, s.deps);
    expect(result).toMatchObject({ status: 'ready', exitCode: 0, ok: true, deviceConnected: true });
    expect(uartSendCalls(s.calls)).toHaveLength(2);
    expect(relayCalls(s.calls)).toHaveLength(2);
    expect(result.sendRetry).toMatchObject({ sent: true });
    expect(result.attempts.map((a: any) => [a.phase, a.connected])).toEqual([
      ['after-aicupg', false], ['after-power-cycle', false], ['after-aicupg-retry', true],
    ]);
    expectNoAiBurnRestart(s.calls);
  });

  it('--allow-power-cycle: still not connected after one cycle + retry → exit 2, manual hint, exactly one cycle', async () => {
    const ws = disconnectedWorkspace();
    const s = simulate(ws, {
      uartSend: () => 'TX SENT: aicupg\nRX EMPTY\n',
      relay: (hex: string) => `WROTE ${hex} -> COM5\n`,
    });
    const result = await aiburn.runRecover(runtimeFor(ws, ['--recover', '--start', '--allow-power-cycle']), { start: true, allowPowerCycle: true, waitSec: 1 }, s.deps);
    expect(result).toMatchObject({ status: 'not-connected', exitCode: 2, ok: false, started: false, burned: false });
    expect(relayCalls(s.calls)).toHaveLength(2); // one cycle only
    expect(uartSendCalls(s.calls)).toHaveLength(2); // initial + retry
    expect(uiaCalls(s.calls)).toEqual([]);
    expect(result.manualHint.action).toBe('K2+iBOOT+K1 RESET');
    expect(result.manualHint.evidence.powerCycle.ok).toBe(true);
    expect(result.manualHint.evidence.send.txSent).toBe(true);
    expect(result.attempts).toHaveLength(3);
    expect(result.attempts.every((a: any) => a.connected === false)).toBe(true);
    expect(result.nextSteps.join(' ')).toContain('人工');
    expectNoAiBurnRestart(s.calls);
  });

  it('connecting state: waits during the grace window without sending aicupg; if it connects, reports ready', async () => {
    const ws = workspace();
    ws.setLog(logBlock(ws.aliasImg) + [
      '[debug] [2026-12-22 20:27:15] There are "1" device available',
      '',
      '[debug] [2026-12-22 20:27:15] Try to connect the ArtInChip device "1:2-1" ...',
      '',
    ].join('\n'));
    let slept = 0;
    const s = simulate(ws, {
      onSleep: (_clock: any, w: any) => { slept++; if (slept === 1) w.appendLog(CONNECT_LINES); },
    });
    const result = await aiburn.runRecover(runtimeFor(ws, ['--recover']), { waitSec: 30 }, s.deps);
    expect(result).toMatchObject({ status: 'ready', exitCode: 0, ok: true, deviceConnected: true });
    expect(uartSendCalls(s.calls)).toEqual([]);
    expect(serialStopCalls(s.calls)).toEqual([]);
    expect(uiaCalls(s.calls)).toEqual([]);
    expect(result.attempts[0]).toMatchObject({ phase: 'grace-wait', connected: true });
    expectNoAiBurnRestart(s.calls);
  });

  it('connecting state that never confirms: after grace window it sends aicupg and recovers', async () => {
    const ws = workspace();
    ws.setLog(logBlock(ws.aliasImg) + '[debug] [2026-12-22 20:27:15] Try to connect the ArtInChip device "1:2-1" ...\n');
    const s = simulate(ws); // default uartSend appends CONNECT_LINES
    const result = await aiburn.runRecover(runtimeFor(ws, ['--recover']), { waitSec: 12 }, s.deps);
    expect(result).toMatchObject({ status: 'ready', exitCode: 0, ok: true, deviceConnected: true });
    expect(result.attempts.map((a: any) => [a.phase, a.connected])).toEqual([['grace-wait', false], ['after-aicupg', true]]);
    expect(uartSendCalls(s.calls)).toHaveLength(1);
    expect(serialStopCalls(s.calls)).toHaveLength(1);
    expectNoAiBurnRestart(s.calls);
  });

  it('missing SERIAL_COM while disconnected: exit 1 config error, no serial/uart actions', async () => {
    const ws = disconnectedWorkspace({ serialCom: null });
    const s = simulate(ws);
    const result = await aiburn.runRecover(runtimeFor(ws, ['--recover']), { waitSec: 1 }, s.deps);
    expect(result).toMatchObject({ status: 'config-missing', exitCode: 1, ok: false });
    expect(result.message).toContain('MISSING:SERIAL_COM');
    expect(uartSendCalls(s.calls)).toEqual([]);
    expect(serialStopCalls(s.calls)).toEqual([]);
    expectNoAiBurnRestart(s.calls);
  });

  it('AiBurn process not running: exit 3, no serial/USB actions at all', async () => {
    const ws = disconnectedWorkspace();
    const s = simulate(ws, { process: false });
    const result = await aiburn.runRecover(runtimeFor(ws, ['--recover']), { waitSec: 1 }, s.deps);
    expect(result).toMatchObject({ status: 'aiburn-down', exitCode: 3, ok: false });
    expect(uartSendCalls(s.calls)).toEqual([]);
    expect(serialStopCalls(s.calls)).toEqual([]);
    expect(uiaCalls(s.calls)).toEqual([]);
    expectNoAiBurnRestart(s.calls);
  });

  it('burn already active: --recover waits (exit 0); --recover --start refuses (exit 3); no duplicate clicks', async () => {
    const ws = burningWorkspace();
    const s1 = simulate(ws);
    const noStart = await aiburn.runRecover(runtimeFor(ws, ['--recover']), { waitSec: 1 }, s1.deps);
    expect(noStart).toMatchObject({ status: 'burning', exitCode: 0, started: false });
    expect(uiaCalls(s1.calls)).toEqual([]);
    expect(uartSendCalls(s1.calls)).toEqual([]);
    const s2 = simulate(ws);
    const withStart = await aiburn.runRecover(runtimeFor(ws, ['--recover', '--start']), { start: true, waitSec: 1 }, s2.deps);
    expect(withStart).toMatchObject({ status: 'burning', exitCode: 3, ok: false, started: false });
    expect(uiaCalls(s2.calls)).toEqual([]);
    expect(uartSendCalls(s2.calls)).toEqual([]);
    expectNoAiBurnRestart(s2.calls);
  });
});

// ===========================================================================
// 6. --start-burn flows
// ===========================================================================
describe('runStartBurn', () => {
  it('refuses when not connected (exit 2) and never clicks start or touches serial', async () => {
    const ws = disconnectedWorkspace();
    const s = simulate(ws);
    const result = await aiburn.runStartBurn(runtimeFor(ws, ['--start-burn']), { waitSec: 5 }, s.deps);
    expect(result).toMatchObject({ status: 'refused', exitCode: 2, ok: false, started: false, burned: false, reason: 'not-connected' });
    expect(uiaCalls(s.calls)).toEqual([]);
    expect(serialStopCalls(s.calls)).toEqual([]);
    expect(uartSendCalls(s.calls)).toEqual([]);
    expect(result.nextSteps.join(' ')).toContain('--recover --start');
    expectNoAiBurnRestart(s.calls);
  });

  it('refuses when already burning (exit 3) and when already succeeded on this connection (exit 0, no duplicate)', async () => {
    const wsBurn = burningWorkspace();
    const sBurn = simulate(wsBurn);
    const rBurn = await aiburn.runStartBurn(runtimeFor(wsBurn, ['--start-burn']), { waitSec: 5 }, sBurn.deps);
    expect(rBurn).toMatchObject({ status: 'refused', exitCode: 3, reason: 'already-burning', started: false });
    expect(uiaCalls(sBurn.calls)).toEqual([]);
    expect(uartSendCalls(sBurn.calls)).toEqual([]);

    const wsDone = alreadySucceededWorkspace();
    const sDone = simulate(wsDone);
    const rDone = await aiburn.runStartBurn(runtimeFor(wsDone, ['--start-burn']), { waitSec: 5 }, sDone.deps);
    expect(rDone).toMatchObject({ status: 'already-succeeded', exitCode: 0, ok: true, reason: 'already-succeeded', started: false, burned: false });
    expect(uiaCalls(sDone.calls)).toEqual([]);
    expect(serialStartCalls(sDone.calls)).toEqual([]);
    expect(rDone.nextSteps.join(' ')).toContain('--reenter-brom');
    expectNoAiBurnRestart(sDone.calls);
  });

  it('refuses when target image is mismatched and when AiBurn is not running', async () => {
    const wsMismatch = workspace({ targetContent: 'A\n', aliasContent: 'B\n' });
    const s1 = simulate(wsMismatch);
    const r1 = await aiburn.runStartBurn(runtimeFor(wsMismatch, ['--start-burn']), { waitSec: 5 }, s1.deps);
    expect(r1).toMatchObject({ status: 'refused', exitCode: 3, reason: 'target-mismatch', started: false });
    expect(uiaCalls(s1.calls)).toEqual([]);
    expect(r1.nextSteps.join(' ')).toContain('reload');

    const wsDown = workspace();
    const s2 = simulate(wsDown, { process: false });
    const r2 = await aiburn.runStartBurn(runtimeFor(wsDown, ['--start-burn']), { waitSec: 5 }, s2.deps);
    expect(r2).toMatchObject({ status: 'refused', exitCode: 3, reason: 'aiburn-not-running', started: false });
    expect(uiaCalls(s2.calls)).toEqual([]);
    expectNoAiBurnRestart(s2.calls);
  });

  it('happy path with UIA retry: START DISABLED then START OK → burn success → serialhub restart → version probe (exit 0)', async () => {
    const ws = workspace();
    let attemptNo = 0;
    const s = simulate(ws, {
      uia: (attempt: number, w: any) => {
        attemptNo = attempt;
        if (attempt === 1) return 'START DISABLED\n';
        w.appendLog(BURN_LINES);
        return 'START OK\n';
      },
    });
    const result = await aiburn.runStartBurn(runtimeFor(ws, ['--start-burn']), {
      waitSec: 60, postBurnWaitMs: 0, probeAttempts: 1, probeWindowMs: 50,
    }, s.deps);

    expect(result).toMatchObject({ status: 'success', exitCode: 0, ok: true, started: true, burned: true, startAttempts: 2 });
    expect(attemptNo).toBe(2);
    expect(result.burn).toMatchObject({ successMarker: true, rebooted: true, metaSent: 2, metaTotal: 9 });
    expect(result.burn.success.ts).toBe('2026-12-22 20:28:55');
    expect(result.bootCheck).toMatchObject({ ok: true, builtOn: 'Dec 22 2026 17:00:54', shellPrompt: true });
    expect(result.actions.map((a: any) => a.action)).toEqual(['uia.start', 'uia.start', 'serial.stop', 'serial.start', 'serial.probe-version']);
    expect(result.actions[0]).toMatchObject({ attempt: 1, ok: false, disabled: true });
    expect(result.actions[1]).toMatchObject({ attempt: 2, ok: true });
    expect(uiaCalls(s.calls)).toHaveLength(2);
    expect(serialStopCalls(s.calls)).toHaveLength(1);
    expect(serialStartCalls(s.calls)).toHaveLength(1);
    expect(serialStartCalls(s.calls)[0].options.env.NO_WEB).toBe('1');
    expect(serialStartCalls(s.calls)[0].args.slice(1)).toEqual(['COM7']);
    expect(serialSendCalls(s.calls).map((c: any) => c.args.slice(1).join(' '))).toEqual(['version']);
    // Only one Start burn online happened (no duplicate clicks after confirmation).
    expect((ws.readLog().match(/Start burn online/g) ?? []).length).toBe(1);
    expect(result.nextSteps.join(' ')).toContain('boot_version');
    expectNoAiBurnRestart(s.calls);
  });

  it('gives up after 15 unconfirmed UIA clicks (exit 3) without touching serial or burning twice', async () => {
    const ws = workspace();
    const s = simulate(ws, { uia: () => 'START DISABLED\n' });
    const result = await aiburn.runStartBurn(runtimeFor(ws, ['--start-burn']), { waitSec: 600, postBurnWaitMs: 0 }, s.deps);
    expect(result).toMatchObject({ status: 'start-failed', exitCode: 3, ok: false, started: false, burned: false, reason: 'start-not-confirmed', startAttempts: 15 });
    expect(uiaCalls(s.calls)).toHaveLength(15);
    expect(serialStopCalls(s.calls)).toEqual([]);
    expect(serialStartCalls(s.calls)).toEqual([]);
    expect(serialSendCalls(s.calls)).toEqual([]);
    expect(result.logTail).toContain('The status of device');
    expectNoAiBurnRestart(s.calls);
  });

  it('reports a burn failure from the log (exit 3) and does not restart serialhub or retry the burn', async () => {
    const ws = workspace();
    const s = simulate(ws, {
      uia: (_attempt: number, w: any) => {
        w.appendLog('[debug] [2026-12-22 20:28:43] Start burn online ...\n[error] [2026-12-22 20:28:50] Burn online failed: verify error\n');
        return 'START OK\n';
      },
    });
    const result = await aiburn.runStartBurn(runtimeFor(ws, ['--start-burn']), { waitSec: 20, postBurnWaitMs: 0 }, s.deps);
    expect(result).toMatchObject({ status: 'burn-failed', exitCode: 3, ok: false, started: true, burned: false, reason: 'burn-failed' });
    expect(result.failure.text).toContain('Burn online failed');
    expect(result.message).toContain('Burn online failed');
    expect(uiaCalls(s.calls)).toHaveLength(1);
    expect(serialStopCalls(s.calls)).toEqual([]);
    expect(serialStartCalls(s.calls)).toEqual([]);
    expect(serialSendCalls(s.calls)).toEqual([]);
    expect(result.logTail).toContain('Burn online failed');
    expectNoAiBurnRestart(s.calls);
  });

  it('times out when Start is seen but no success/reboot marker arrives (exit 3), never re-clicks', async () => {
    const ws = workspace();
    const s = simulate(ws, {
      uia: (_attempt: number, w: any) => {
        w.appendLog('[debug] [2026-12-22 20:28:43] Start burn online ...\n[debug] [2026-12-22 20:28:44] Meta 0 image.updater.ddr , size 30480 ...\n');
        return 'START OK\n';
      },
    });
    const result = await aiburn.runStartBurn(runtimeFor(ws, ['--start-burn']), { waitSec: 3, postBurnWaitMs: 0 }, s.deps);
    expect(result).toMatchObject({ status: 'burn-timeout', exitCode: 3, ok: false, started: true, burned: false, reason: 'burn-timeout' });
    expect(uiaCalls(s.calls)).toHaveLength(1);
    expect(result.burn.metaSent).toBe(1);
    expect(result.nextSteps.join(' ')).toContain('--check');
    expect(result.nextSteps.join(' ')).toContain('不要重复点击');
    expect(serialStartCalls(s.calls)).toEqual([]);
    expectNoAiBurnRestart(s.calls);
  });

  it('burn success is exit 0 even when serialhub cannot open; bootCheck is reported separately', async () => {
    const ws = workspace();
    const s = simulate(ws, { serialOpen: false });
    const result = await aiburn.runStartBurn(runtimeFor(ws, ['--start-burn']), {
      waitSec: 60, postBurnWaitMs: 0, probeAttempts: 1, probeWindowMs: 20,
    }, s.deps);
    expect(result).toMatchObject({ status: 'success', exitCode: 0, ok: true, started: true, burned: true });
    expect(result.bootCheck).toMatchObject({ ok: false, reason: 'serialhub-not-open' });
    expect(result.bootCheck.message).toContain('open=1');
    expect(serialStartCalls(s.calls)).toHaveLength(2); // initial start + one retry
    expect(serialSendCalls(s.calls)).toEqual([]);
    expect(result.nextSteps.join(' ')).toContain('不要重复烧录');
    expectNoAiBurnRestart(s.calls);
  });

  it('burn success is exit 0 even when version probe gets no response; bootCheck.ok=false, shell-no-response', async () => {
    const ws = workspace();
    const s = simulate(ws, { onSerialSend: () => { /* shell silent */ } });
    const result = await aiburn.runStartBurn(runtimeFor(ws, ['--start-burn']), {
      waitSec: 60, postBurnWaitMs: 0, probeAttempts: 2, probeWindowMs: 100,
    }, s.deps);
    expect(result).toMatchObject({ status: 'success', exitCode: 0, ok: true, started: true, burned: true });
    expect(result.bootCheck).toMatchObject({ ok: false, reason: 'shell-no-response', probeAttempts: 2 });
    expect(serialSendCalls(s.calls)).toHaveLength(2);
    expect(result.nextSteps.join(' ')).toContain('不要重复烧录');
    expectNoAiBurnRestart(s.calls);
  });

  it('fresh connection after a previous success allows a new burn (old success is not treated as duplicate)', async () => {
    const ws = reconnectedAfterBurnWorkspace();
    let reconnected = false;
    const s = simulate(ws, {
      uia: (_attempt: number, w: any) => {
        w.appendLog([
          '[debug] [2026-12-24 10:05:00] Start burn online ...',
          '[debug] [2026-12-24 10:05:05] Meta 0 image.updater.ddr , size 30480 ...',
          '[debug] [2026-12-24 10:05:12] Burn online successfully!',
          '[debug] [2026-12-24 10:05:12] Reboot the device ...',
          '[debug] [2026-12-24 10:05:12] No device available',
          '',
        ].join('\n'));
        reconnected = true;
        return 'START OK\n';
      },
    });
    const result = await aiburn.runStartBurn(runtimeFor(ws, ['--start-burn']), {
      waitSec: 60, postBurnWaitMs: 0, probeAttempts: 1, probeWindowMs: 50,
    }, s.deps);
    expect(reconnected).toBe(true);
    expect(result).toMatchObject({ status: 'success', exitCode: 0, ok: true, started: true, burned: true });
    expect(result.burn.success.ts).toBe('2026-12-24 10:05:12');
    expect(uiaCalls(s.calls)).toHaveLength(1);
    expectNoAiBurnRestart(s.calls);
  });
});

// ===========================================================================
// 7. --reenter-brom flows
// ===========================================================================
describe('runReenterBrom', () => {
  it('already connected: reports connected without sending aicupg or starting a burn', async () => {
    const ws = workspace();
    const s = simulate(ws);
    const result = await aiburn.runReenterBrom(runtimeFor(ws, ['--reenter-brom']), { waitSec: 2 }, s.deps);
    expect(result).toMatchObject({ status: 'connected', exitCode: 0, ok: true, alreadyConnected: true });
    expect(uartSendCalls(s.calls)).toEqual([]);
    expect(serialStopCalls(s.calls)).toEqual([]);
    expect(uiaCalls(s.calls)).toEqual([]);
    expectNoAiBurnRestart(s.calls);
  });

  it('disconnected: stops serialhub, sends aicupg, waits for connect; no UIA start and no serialhub restart', async () => {
    const ws = disconnectedWorkspace();
    const s = simulate(ws);
    const result = await aiburn.runReenterBrom(runtimeFor(ws, ['--reenter-brom']), { waitSec: 5 }, s.deps);
    expect(result).toMatchObject({ status: 'connected', exitCode: 0, ok: true, alreadyConnected: false, deviceConnected: true });
    expect(serialStopCalls(s.calls)).toHaveLength(1);
    expect(uartSendCalls(s.calls)).toHaveLength(1);
    expect(uiaCalls(s.calls)).toEqual([]);
    expect(serialStartCalls(s.calls)).toEqual([]);
    expect(relayCalls(s.calls)).toEqual([]);
    expect(result.send).toMatchObject({ sent: true });
    expect(result.nextSteps.join(' ')).toContain('--start-burn');
    expectNoAiBurnRestart(s.calls);
  });

  it('send fails without --allow-power-cycle: exit 2 + manual hint, no relay/UIA', async () => {
    const ws = disconnectedWorkspace();
    const s = simulate(ws, { uartSend: () => 'TX FAIL: write error\n' });
    const result = await aiburn.runReenterBrom(runtimeFor(ws, ['--reenter-brom']), { waitSec: 2 }, s.deps);
    expect(result).toMatchObject({ status: 'not-connected', exitCode: 2, ok: false });
    expect(result.manualHint.action).toBe('K2+iBOOT+K1 RESET');
    expect(result.send).toMatchObject({ sent: false, txSent: false });
    expect(relayCalls(s.calls)).toEqual([]);
    expect(uiaCalls(s.calls)).toEqual([]);
    expectNoAiBurnRestart(s.calls);
  });

  it('burn already active: refuses to resend aicupg (exit 3)', async () => {
    const ws = burningWorkspace();
    const s = simulate(ws);
    const result = await aiburn.runReenterBrom(runtimeFor(ws, ['--reenter-brom']), { waitSec: 2 }, s.deps);
    expect(result).toMatchObject({ status: 'burning', exitCode: 3, ok: false });
    expect(uartSendCalls(s.calls)).toEqual([]);
    expect(serialStopCalls(s.calls)).toEqual([]);
    expectNoAiBurnRestart(s.calls);
  });
});

// ===========================================================================
// 8. --power-cycle (explicit single relay cycle)
// ===========================================================================
describe('runPowerCycle', () => {
  it('performs exactly one off→cooldown→on cycle with relay.ps1 and touches nothing else', async () => {
    const ws = workspace();
    const s = simulate(ws);
    const result = await aiburn.runPowerCycle(runtimeFor(ws, ['--power-cycle']), {}, s.deps);
    expect(result).toMatchObject({ mode: 'power-cycle', status: 'cycled', exitCode: 0, ok: true });
    expect(result.powerCycle.steps.map((x: any) => x.hex)).toEqual(['A00100A1', 'A00101A2']);
    const relays = relayCalls(s.calls);
    expect(relays).toHaveLength(2);
    expect(relays[0].args).toEqual(expect.arrayContaining(['-Port', 'COM5', '-Hex', 'A00100A1']));
    expect(relays[1].args).toEqual(expect.arrayContaining(['-Port', 'COM5', '-Hex', 'A00101A2']));
    expect(relays[1].at - relays[0].at).toBeGreaterThanOrEqual(2000);
    expect(relays[0].args[relays[0].args.indexOf('-File') + 1]).toMatch(/relay\.ps1$/);
    expect(uiaCalls(s.calls)).toEqual([]);
    expect(uartSendCalls(s.calls)).toEqual([]);
    expect(serialStopCalls(s.calls)).toEqual([]);
    expect(serialStartCalls(s.calls)).toEqual([]);
    expect(callsMatching(s.calls, /Get-Process|upgcmd/)).toEqual([]);
    expectNoAiBurnRestart(s.calls);
  });

  it('honours --power-com and reports relay failures (still only one cycle, keeps the board powered)', async () => {
    const ws = workspace();
    const s = simulate(ws, { relay: (hex: string) => (hex === 'A00100A1' ? null : `WROTE ${hex} -> COM9\n`) });
    const result = await aiburn.runPowerCycle(runtimeFor(ws, ['--power-cycle', '--power-com', 'COM9']), {}, s.deps);
    expect(result).toMatchObject({ status: 'failed', exitCode: 3, ok: false });
    expect(result.message).toContain('断电写入失败');
    const relays = relayCalls(s.calls);
    expect(relays).toHaveLength(2); // off failed, but power-on is still attempted exactly once
    expect(relays[0].args).toEqual(expect.arrayContaining(['-Port', 'COM9', '-Hex', 'A00100A1']));
    expect(relays[1].args).toEqual(expect.arrayContaining(['-Port', 'COM9', '-Hex', 'A00101A2']));
    expect(result.powerCycle.steps.map((x: any) => x.ok)).toEqual([false, true]);
    expectNoAiBurnRestart(s.calls);
  });

  it('missing relay.ps1: exit 3 without executing anything', async () => {
    const ws = workspace({ relay: false });
    const s = simulate(ws);
    const result = await aiburn.runPowerCycle(runtimeFor(ws, ['--power-cycle']), {}, s.deps);
    expect(result).toMatchObject({ status: 'relay-missing', exitCode: 3, ok: false });
    expect(s.calls).toEqual([]);
  });
});

// ===========================================================================
// 9. CLI entry / safety invariants
// ===========================================================================
describe('CLI entry and safety invariants', () => {
  const cli = path.resolve('assets/driver-batch/aiburn.mjs');
  const runCli = (args: string[]) => {
    try {
      const stdout = execFileSync(process.execPath, [cli, ...args], { encoding: 'utf8', timeout: 15000, stdio: ['ignore', 'pipe', 'pipe'] });
      return { status: 0, stdout, stderr: '' };
    } catch (error: any) {
      return { status: typeof error.status === 'number' ? error.status : 1, stdout: String(error.stdout ?? ''), stderr: String(error.stderr ?? '') };
    }
  };

  it('--help exits 0 and documents every mode without touching hardware', () => {
    const r = runCli(['--help']);
    expect(r.status).toBe(0);
    for (const token of ['--check', '--recover', '--start-burn', '--reenter-brom', '--power-cycle', '--allow-power-cycle', '--json', '绝不调用 restart_aiburn.ps1']) {
      expect(r.stdout).toContain(token);
    }
  });

  it('usage errors exit 1 with a Chinese message', () => {
    const unknown = runCli(['--bogus']);
    expect(unknown.status).toBe(1);
    expect(unknown.stderr).toContain('用法错误');
    const conflict = runCli(['--check', '--recover']);
    expect(conflict.status).toBe(1);
    expect(conflict.stderr).toContain('一次只能选择');
  });

  it('shipped asset passes node --check and is directly importable by Node (shebang stays valid)', () => {
    // Guards the real file on disk: the Vitest pre-transform (vitest.config.ts
    // stripDriverBatchShebang) rewrites only the transformed copy, so a broken
    // on-disk shebang/asset must still fail here. The shebang must stay: the
    // loader fix must not be "delete the first line of aiburn.mjs".
    expect(fs.readFileSync(cli, 'utf8')).toMatch(/^#!\/usr\/bin\/env node\r?\n/);
    const check = execFileSync(process.execPath, ['--check', cli], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    expect(check).toBe('');
    const env = { ...process.env, NODE_NO_WARNINGS: '1' };
    const imported = execFileSync(process.execPath, [
      '--input-type=module',
      '-e',
      `const m = await import(${JSON.stringify(pathToFileURL(cli).href)}); process.stdout.write(typeof m.parseArgs + ':' + typeof m.runCheck + ':' + typeof m.isMainModule);`,
    ], { encoding: 'utf8', timeout: 15000, env, stdio: ['ignore', 'pipe', 'pipe'] });
    expect(imported).toBe('function:function:function');
  });

  it('is not the main module when imported and does not run any CLI side effect on import', () => {
    expect(aiburn.isMainModule()).toBe(false);
    expect(aiburn.isMainModule(path.resolve('assets/driver-batch/aiburn.mjs'), pathToFileURL(path.resolve('assets/driver-batch/aiburn.mjs')).href)).toBe(true);
    expect(typeof aiburn.runCheck).toBe('function');
    expect(typeof aiburn.parseAiBurnLog).toBe('function');
    expect(typeof aiburn.inspectState).toBe('function');
  });

  it('never invokes restart_aiburn.ps1 / Stop-Process AiBurn / taskkill across every action flow', async () => {
    // Recover with power cycle + start, reenter-brom, explicit power-cycle, start-burn: collect all calls.
    const all: any[] = [];
    {
      const ws = disconnectedWorkspace();
      const s = simulate(ws, {
        uartSend: () => 'OPEN FAIL: COM7 : denied\n',
        relay: (hex: string, w: any) => { if (hex === 'A00101A2') w.appendLog(CONNECT_LINES); return `WROTE ${hex} -> COM5\n`; },
      });
      await aiburn.runRecover(runtimeFor(ws, ['--recover', '--start', '--allow-power-cycle']), { start: true, allowPowerCycle: true, waitSec: 2, postBurnWaitMs: 0, probeAttempts: 1, probeWindowMs: 20 }, s.deps);
      all.push(...s.calls);
    }
    {
      const ws = disconnectedWorkspace();
      const s = simulate(ws);
      await aiburn.runReenterBrom(runtimeFor(ws, ['--reenter-brom']), { waitSec: 2 }, s.deps);
      all.push(...s.calls);
    }
    {
      const ws = workspace();
      const s = simulate(ws);
      await aiburn.runStartBurn(runtimeFor(ws, ['--start-burn']), { waitSec: 30, postBurnWaitMs: 0, probeAttempts: 1, probeWindowMs: 20 }, s.deps);
      await aiburn.runPowerCycle(runtimeFor(ws, ['--power-cycle']), {}, s.deps);
      all.push(...s.calls);
    }
    expect(all.length).toBeGreaterThan(10);
    expectNoAiBurnRestart(all);
    expect(all.some((c) => [c.command, ...c.args].join(' ').includes('Get-Process AiBurn'))).toBe(true);
    // Only Get-Process reads AiBurn; nothing writes to or kills a process.
    expect(all.some((c) => /Get-Process|upgcmd|aiburn-uia|d211-uart|relay\.ps1|serial$/.test([c.command, ...c.args].join(' ')))).toBe(true);
  });
});
