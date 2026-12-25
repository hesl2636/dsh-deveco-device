#!/usr/bin/env node
// T3 mini-native real-capture helper (producer side; runs in WSL from the
// project root, e.g. /root/work/d21x-clean-test).
//
// It only *records* what serialhub appended to live.log after the variant was
// flashed/reset; it never synthesizes a marker or a readback line and never
// edits captured bytes.  Two phases are needed because the board reset/flash
// is done by the authorised operator (AiBurn / serialhub):
//
//   1. BEFORE the reset/flash:   node t3-capture.mjs arm --artifact-dir <dir>
//      records the current end offset/inode of live.log.
//   2. AFTER the variant booted: node t3-capture.mjs capture --artifact-dir <dir>
//      waits for the variant marker + prompt, sends `version` (must print the
//      variant build stamp), then sends `dsh_t3_chain_<driver>` for each driver
//      in the manifest and saves:
//        <dir>/boot.log                 contiguous live.log slice bootStart..prompt
//        <dir>/captures/<driver>.log    contiguous live.log slice bootStart..after readback
//        <dir>/capture-result.json      sha256/bytes/line for the manifest
//      Each capture therefore contains the variant boot marker BEFORE the
//      positive readback line, and is a raw slice of the same serial session.
//
// Requires the run's bench lock (acquired via .drvport/checks/bench-lock.mjs
// and released at the end; pass --no-lock only for a fake-hub dry run).
//
// Usage:
//   node docs/t3-producer/t3-capture.mjs arm     --artifact-dir DIR
//   node docs/t3-producer/t3-capture.mjs capture --artifact-dir DIR [--drivers qspi,spinand]
//        [--hub-dir /mnt/c/Users/Public/uartlog] [--boot-timeout-ms 240000]
//        [--cmd-timeout-ms 30000] [--project-root <hm2b project root>]
//        [--reboot] [--skip-version] [--force] [--no-lock]
//
// `--reboot` is the preferred path after AiBurn flashing: the flash helper may
// restart serialhub only after the board already booted, so the boot output
// would be missing from live.log.  With --reboot the helper records the
// current offset, sends `reboot` through serialhub while it holds COM7, and
// then captures the reboot's complete boot output + marker + readbacks.
//   node docs/t3-producer/t3-capture.mjs status  --artifact-dir DIR

import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';

const argv = process.argv.slice(2);
const cmd = argv[0];
const flag = name => argv.includes('--' + name);
function opt(name, fallback) {
  const i = argv.indexOf('--' + name);
  return i >= 0 && i + 1 < argv.length && !argv[i + 1].startsWith('--') ? argv[i + 1] : fallback;
}
const num = (name, fallback) => {
  const v = Number(opt(name, ''));
  return Number.isFinite(v) && v > 0 ? v : fallback;
};
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const sha = buf => createHash('sha256').update(buf).digest('hex');

const artifactDir = path.resolve(opt('artifact-dir', ''));
if (!cmd || !artifactDir || flag('help')) {
  console.log('usage: t3-capture.mjs arm|capture|status --artifact-dir DIR [--drivers qspi,spinand] [--hub-dir DIR] [--boot-timeout-ms N] [--cmd-timeout-ms N] [--project-root DIR] [--reboot] [--skip-version] [--force] [--no-lock]');
  process.exit(cmd === '--help' || flag('help') ? 0 : 2);
}
const hubDir = opt('hub-dir', process.env.UART_HUB_DIR || '/mnt/c/Users/Public/uartlog');
// Project root from which .drvport/evidence and .drvport/checks are read
// (normally the hm2b project root; run the script with that as cwd).
const projectRoot = path.resolve(opt('project-root', process.cwd()));
const livePath = path.join(hubDir, 'live.log');
const statePath = path.join(artifactDir, 'capture-state.json');
const manifestPath = path.join(artifactDir, 'manifest.json');
const resultPath = path.join(artifactDir, 'capture-result.json');

function fail(message) {
  console.error('T3-CAPTURE-ERROR: ' + message);
  process.exit(1);
}
function loadJson(file, label) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    fail('无法读取 ' + label + '（' + file + '）：' + error.message);
  }
}
function readManifest() {
  const manifest = loadJson(manifestPath, 'manifest.json');
  if (manifest.schema !== 'dsh.mini-native-input/v1') fail('manifest.schema 须为 dsh.mini-native-input/v1');
  if (!manifest.variant_id || !manifest.boot_version) fail('manifest 缺 variant_id/boot_version，先运行 stage-artifacts.mjs');
  return manifest;
}
function liveStat() {
  try {
    return fs.statSync(livePath);
  } catch (error) {
    fail('读不到 serialhub live.log（' + livePath + '）：' + error.message);
  }
}
function readRange(file, offset, length) {
  if (length <= 0) return Buffer.alloc(0);
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(length);
    let done = 0;
    while (done < length) {
      const n = fs.readSync(fd, buf, done, length - done, offset + done);
      if (n <= 0) break;
      done += n;
    }
    return buf.subarray(0, done);
  } finally {
    fs.closeSync(fd);
  }
}
// Read the raw live.log bytes appended since the `arm` offset.  serialhub
// rotates live.log -> live.1.log at 16 MiB; follow that rotation without
// losing or reordering bytes.
function readSession(state) {
  const st = liveStat();
  if (st.dev === state.dev && st.ino === state.ino) {
    if (st.size < state.offset) fail('live.log 被截断（size ' + st.size + ' < boot 起点 ' + state.offset + '），无法还原启动段；请重新 arm + 重启变体');
    return readRange(livePath, state.offset, st.size - state.offset);
  }
  const oldPath = path.join(hubDir, 'live.1.log');
  if (fs.existsSync(oldPath)) {
    const old = fs.statSync(oldPath);
    if (old.dev === state.dev && old.ino === state.ino) {
      const tail = readRange(oldPath, state.offset, Math.max(0, old.size - state.offset));
      const head = readRange(livePath, 0, st.size);
      return Buffer.concat([tail, head]);
    }
  }
  fail('live.log 已轮转且找不到 boot 起点所在文件；请重新 arm + 重启变体');
}
function linesOf(buffer) {
  return buffer.toString('utf8').split(/\r\n?|\n/).map(line => line.trim());
}
function markerIndex(lines, variantId, bootVersion) {
  return lines.findIndex(line => line.includes(variantId) && line.includes(bootVersion));
}
function promptAfter(lines, from) {
  for (let i = Math.max(0, from); i < lines.length; i += 1) if (lines[i] === 'aic />') return i;
  return -1;
}
function statusCheck(serial) {
  const statusPath = path.join(hubDir, 'status.txt');
  try {
    const age = Date.now() - fs.statSync(statusPath).mtimeMs;
    if (age > 15000) return { ok: false, why: 'status.txt 心跳过期 ' + Math.round(age / 1000) + 's' };
    const map = {};
    for (const line of fs.readFileSync(statusPath, 'utf8').split(/\r?\n/)) {
      const m = /^([^=]+)=(.*)$/.exec(line.trim());
      if (m) map[m[1].trim()] = m[2].trim();
    }
    if (map.open !== '1') return { ok: false, why: 'serialhub open=' + map.open };
    if (serial.port && map.com && map.com !== serial.port) return { ok: false, why: '端口变为 ' + map.com };
    if (serial.baud && map.baud && Number(map.baud) !== Number(serial.baud)) return { ok: false, why: '波特率变为 ' + map.baud };
    return { ok: true, map };
  } catch (error) {
    return { ok: false, why: '读不到 status.txt：' + error.message };
  }
}

async function arm() {
  if (!fs.existsSync(manifestPath)) fail('缺 manifest.json；先运行 stage-artifacts.mjs');
  const manifest = readManifest();
  const st = liveStat();
  fs.mkdirSync(artifactDir, { recursive: true });
  const state = {
    schema: 'dsh.t3-capture/v1',
    variant_id: manifest.variant_id,
    boot_version: manifest.boot_version,
    hub_dir: hubDir,
    live_log: livePath,
    dev: st.dev,
    ino: st.ino,
    offset: st.size,
    armed_at: new Date().toISOString(),
  };
  fs.writeFileSync(statePath, JSON.stringify(state, null, 2) + '\n');
  console.log('arm: bootStart=' + st.size + ' ino=' + st.ino + ' variant=' + manifest.variant_id + ' boot_version=' + manifest.boot_version);
  console.log('下一步：由 lead 烧录/复位变体镜像（AiBurn / 重启），变体启动后再运行 capture。');
}

function queueCommand(command) {
  const queue = path.join(hubDir, 'queue');
  fs.mkdirSync(queue, { recursive: true });
  const base = path.join(queue, 't3-' + Date.now() + '-' + Math.random().toString(16).slice(2, 10));
  fs.writeFileSync(base + '.tmp', command + '\n');
  fs.renameSync(base + '.tmp', base + '.cmd');
}
function markerRegex(command) {
  return new RegExp('^\\[hub \\d\\d:\\d\\d:\\d\\d\\] >>> ' + command.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$');
}
async function waitForExchange(state, command, options = {}) {
  // Wait until a hub send marker for `command` exists in the session, then for
  // the caller-supplied predicate on the lines after that marker (and, unless
  // disabled, a shell prompt after the match).
  const deadline = Date.now() + options.timeoutMs;
  const marker = markerRegex(command);
  for (;;) {
    const buf = readSession(state);
    const lines = linesOf(buf);
    let markerIdx = -1;
    for (let i = lines.length - 1; i >= 0; i -= 1) if (marker.test(lines[i])) { markerIdx = i; break; }
    if (markerIdx >= 0) {
      const outcome = options.match(lines, markerIdx);
      if (outcome) {
        const settle = options.settleMs ?? 400;
        if (settle) await sleep(settle);
        const fresh = linesOf(readSession(state));
        const promptIdx = promptAfter(fresh, outcome.index + 1);
        if (promptIdx >= 0 || options.requirePrompt === false) {
          return { ...outcome, markerIdx, promptIdx, lines: fresh };
        }
      }
    }
    if (Date.now() >= deadline) {
      fail('等待 `' + command + '` 的 ' + (options.what || '输出') + '超时（' + Math.round(options.timeoutMs / 1000) + 's）。' +
        '如有 DSH_CHAIN_ERR 行请保留现场并按实际结果记录，不得手写读回。');
    }
    await sleep(100);
  }
}

async function capture() {
  const manifest = readManifest();
  const rebootMode = flag('reboot');
  let state;
  if (rebootMode) {
    // bootStart is fixed right before we queue `reboot` (see below).
    const st0 = liveStat();
    state = {
      schema: 'dsh.t3-capture/v1', variant_id: manifest.variant_id, boot_version: manifest.boot_version,
      hub_dir: hubDir, live_log: livePath, dev: st0.dev, ino: st0.ino, offset: st0.size,
      armed_at: new Date().toISOString(), reset_by: 'reboot',
    };
  } else {
    state = loadJson(statePath, 'capture-state.json');
    if (state.variant_id !== manifest.variant_id || state.boot_version !== manifest.boot_version) {
      fail('capture-state.json 与 manifest 的 variant_id/boot_version 不一致；请在烧录前重新 arm（或直接 capture --reboot）');
    }
  }
  const drivers = String(opt('drivers', (manifest.drivers || []).join(','))).split(',').map(s => s.trim()).filter(Boolean);
  if (!drivers.length) fail('没有要采集的驱动（--drivers 或 manifest.drivers）');
  const serial = manifest.serial && manifest.serial.port ? manifest.serial : null;
  // If the manifest omits serial (recommended), derive it from the same-run
  // serial evidence; never guess a port.
  let effectiveSerial = serial;
  if (!effectiveSerial) {
    try {
      const ev = JSON.parse(fs.readFileSync(path.join(projectRoot, '.drvport/evidence/serial.json'), 'utf8'));
      if (ev.run_id && ev.facts && ev.facts.port) effectiveSerial = { port: ev.facts.port, baud: ev.facts.baud };
    } catch { /* checked below */ }
  }
  if (!effectiveSerial || !effectiveSerial.port) fail('缺串口 port：manifest.serial 或 .drvport/evidence/serial.json（同 run）');
  // The main image's build stamp (same-run burn evidence).  The variant's
  // probe `boot_version` is fixed at prepare time and the SDK's own `Built on`
  // string is compile-time, so they may differ by minutes in the same variant
  // image.  The pre/post `version` checks therefore require "not the main
  // image stamp" (the authoritative variant identity is the boot marker).
  let mainStamp = '';
  try {
    const ev = JSON.parse(fs.readFileSync(path.join(projectRoot, '.drvport/evidence/burn.json'), 'utf8'));
    mainStamp = String(ev?.facts?.boot_version || '').trim();
  } catch { /* optional; falls back to exact-match below */ }
  const stampIsVariant = stamp => stamp === manifest.boot_version || (mainStamp !== '' && stamp !== mainStamp);

  // --- bench lock (same asset serial.mjs / burn use) -------------------------
  let lease = null;
  let borrowed = false;
  if (!flag('no-lock')) {
    // Borrow the burn step's still-held lock token exactly like serial.mjs'
    // withBoard does (burn evidence facts.lock.token === bench-lock token, and
    // ample TTL remaining); a borrowed lock is never released by us.
    try {
      const cur = JSON.parse(fs.readFileSync(path.join(projectRoot, '.drvport/bench-lock.json'), 'utf8'))?.locks?.[effectiveSerial.port];
      const burnEv = JSON.parse(fs.readFileSync(path.join(projectRoot, '.drvport/evidence/burn.json'), 'utf8'));
      const burnLock = burnEv?.facts?.lock;
      if (cur?.token && burnLock?.token === cur.token && Date.parse(cur.expires_at) > Date.now() + 60000) {
        lease = cur;
        borrowed = true;
        console.log('借用 burn 步骤仍持有的串口锁（token 匹配，不释放）：' + cur.holder);
      }
    } catch { /* fall through to acquire */ }
  }
  if (!flag('no-lock') && !lease) {
    try {
      const out = execFileSync(process.execPath, ['.drvport/checks/bench-lock.mjs', 'acquire',
        '--port', effectiveSerial.port, '--holder', 't3-capture-' + manifest.variant_id, '--ttl', String(num('lock-ttl', 900))],
        { cwd: projectRoot, encoding: 'utf8' });
      lease = JSON.parse(out);
    } catch (error) {
      fail('无法取得串口 bench 锁：' + (error.stdout || error.message));
    }
  }
  const claimDir = path.join(hubDir, '.verification-plan.lock');
  let claimed = false;
  const cleanup = () => {
    if (claimed) { try { fs.rmdirSync(claimDir); } catch { /* ignore */ } claimed = false; }
    if (lease?.token && !borrowed) {
      try {
        execFileSync(process.execPath, ['.drvport/checks/bench-lock.mjs', 'release', '--port', effectiveSerial.port, '--token', lease.token],
          { cwd: projectRoot, stdio: 'ignore' });
      } catch { /* best effort; never mask capture failure */ }
    }
  };
  try {
    try { fs.mkdirSync(claimDir); claimed = true; } catch (error) {
      if (error.code === 'EEXIST') fail('串口队列被其他执行占用（' + claimDir + '）；等其结束后重试');
      throw error;
    }
    // Wait for a fresh hub heartbeat before touching the queue.
    const statusDeadline = Date.now() + 20000;
    for (;;) {
      const check = statusCheck(effectiveSerial);
      if (check.ok) break;
      if (Date.now() >= statusDeadline) fail('serialhub 不可用：' + check.why);
      await sleep(250);
    }

    // This board's app boot is slow (WiFi/tsync timeouts + verbose warnings);
    // allow up to 10 minutes for the boot marker + shell prompt after reset.
    const bootTimeout = num('boot-timeout-ms', 600000);
    const cmdTimeout = num('cmd-timeout-ms', 30000);
    const variantId = manifest.variant_id;
    const bootVersion = manifest.boot_version;

    if (rebootMode) {
      // The board must currently answer a shell `version` (same session before
      // reset); we never queue `reboot` into a running/flashing boot.  The
      // answer must also carry THIS variant's build stamp — this catches a
      // flash that still left the main/old image on the board before we reset.
      const readyDeadline = Date.now() + num('ready-timeout-ms', 300000);
      let pre = null;
      let lastTry = 0;
      for (;;) {
        if (Date.now() - lastTry >= 10000) { queueCommand('version'); lastTry = Date.now(); }
        const lines = linesOf(readSession(state));
        let versionMarker = -1;
        for (let i = lines.length - 1; i >= 0; i -= 1) if (markerRegex('version').test(lines[i])) { versionMarker = i; break; }
        let hit = null;
        if (versionMarker >= 0) {
          for (let i = versionMarker + 1; i < lines.length; i += 1) {
            const m = /Built on ([A-Z][a-z]{2} [ \d]\d \d{4} \d\d:\d\d:\d\d)/.exec(lines[i]);
            if (m) hit = { stamp: m[1], index: i };
          }
        }
        if (hit && promptAfter(lines, hit.index + 1) >= 0) { pre = hit; break; }
        if (Date.now() >= readyDeadline) {
          fail('等待当前会话 shell 应答 version 超时（' + Math.round(num('ready-timeout-ms', 300000) / 1000) + 's），未发送 reboot。等变体启动完成后再跑 capture --reboot；或改用 arm + 外部复位 + capture。');
        }
        await sleep(250);
      }
      if (pre.stamp !== bootVersion) {
        if (!stampIsVariant(pre.stamp)) {
          fail('当前会话 version 输出 Built on ' + pre.stamp + '，与主镜像 ' + mainStamp + ' 相同（仍是主镜像/旧镜像），' +
            '也不是变体 boot_version ' + bootVersion + '；未发送 reboot、未写任何证据。');
        }
        console.log('提示：当前会话 version 的 Built on ' + pre.stamp + ' 是 SDK 编译期戳，与探针 boot_version ' + bootVersion +
          ' 不同（同属本变体构建）；以重启后的 DSH_MINI_NATIVE_BOOT 标记为权威。');
      } else {
        console.log('当前会话 version 已匹配变体构建戳：' + pre.stamp);
      }
      // Freeze bootStart immediately before the reset command: the captured
      // slice then starts with the hub `>>> reboot` marker and the next bytes
      // are the real reboot output.
      const st = liveStat();
      state.dev = st.dev; state.ino = st.ino; state.offset = st.size;
      state.armed_at = new Date().toISOString();
      fs.writeFileSync(statePath, JSON.stringify(state, null, 2) + '\n');
      queueCommand('reboot');
      const rebootDeadline = Date.now() + cmdTimeout;
      for (;;) {
        const lines = linesOf(readSession(state));
        if (lines.some(line => markerRegex('reboot').test(line))) break;
        if (Date.now() >= rebootDeadline) fail('已排队 reboot 但 live.log 未出现 [hub …] >>> reboot 发送标记；检查 serialhub 是否仍在运行');
        await sleep(100);
      }
      console.log('已发送 reboot（bootStart=' + state.offset + '），等待变体重新启动...');
    }

    // --- wait for the variant boot marker and the shell prompt after it ------
    console.log('等待变体启动标记 DSH_MINI_NATIVE_BOOT ' + variantId + ' ' + bootVersion + ' ...');
    const bootDeadline = Date.now() + bootTimeout;
    let bootLines = null;
    for (;;) {
      const lines = linesOf(readSession(state));
      const at = markerIndex(lines, variantId, bootVersion);
      if (at >= 0 && promptAfter(lines, at + 1) >= 0) { bootLines = lines; break; }
      if (Date.now() >= bootDeadline) {
        const tail = lines.slice(-12).join(' | ');
        fail('等待变体启动标记 + shell 提示符超时（' + Math.round(bootTimeout / 1000) + 's）。当前 live.log 尾部：' + tail.slice(-500));
      }
      await sleep(250);
    }
    console.log('已看到变体启动标记与 shell 提示符。');

    // --- optional version command: response must carry this variant's stamp --
    let versionChecked = false;
    let versionStamp = '';
    if (!flag('skip-version')) {
      queueCommand('version');
      const hit = await waitForExchange(state, 'version', {
        timeoutMs: cmdTimeout,
        what: 'version 回显（含本变体构建戳，而非主镜像戳）',
        match: (lines, markerIdx) => {
          for (let i = markerIdx + 1; i < lines.length; i += 1) {
            const m = /Built on ([A-Z][a-z]{2} [ \d]\d \d{4} \d\d:\d\d:\d\d)/.exec(lines[i]);
            if (m && stampIsVariant(m[1])) return { index: i, line: lines[i], stamp: m[1] };
          }
          return null;
        },
      });
      versionChecked = true;
      versionStamp = hit.stamp || '';
      console.log('version 构建戳（非主镜像）：' + hit.line);
    }

    // --- boot.log: contiguous live.log slice from bootStart through the prompt -
    const bootBuf = readSession(state);
    const bootAbs = path.join(artifactDir, 'boot.log');
    if (fs.existsSync(bootAbs) && !flag('force')) fail('boot.log 已存在；确需覆盖传 --force（旧证据会被替换）');
    fs.mkdirSync(artifactDir, { recursive: true });
    fs.writeFileSync(bootAbs, bootBuf);
    console.log('boot.log: ' + bootBuf.length + ' bytes sha256=' + sha(bootBuf));

    // --- per-driver readback: raw contiguous session slice from bootStart ------
    const resultCaptures = {};
    for (const driver of drivers) {
      const command = 'dsh_t3_chain_' + driver;
      const pattern = new RegExp('^DSH_CHAIN ' + driver + ' mini-native ([1-9][0-9]*)$');
      queueCommand(command);
      const hit = await waitForExchange(state, command, {
        timeoutMs: cmdTimeout,
        what: '读回行 DSH_CHAIN ' + driver + ' mini-native <n>',
        match: (lines, markerIdx) => {
          for (let i = markerIdx + 1; i < lines.length; i += 1) {
            const m = pattern.exec(lines[i]);
            if (m) return { index: i, line: lines[i], bytes: Number(m[1]) };
          }
          return null;
        },
      });
      // Reject ambiguity: the whole session must contain exactly one readback
      // line for this driver (t3.mjs applies the same rule).
      const all = linesOf(readSession(state));
      const prefix = 'DSH_CHAIN ' + driver + ' mini-native';
      const raw = all.filter(line => line.includes(prefix));
      if (raw.length !== 1) fail(driver + ' 读回行不唯一（' + raw.length + ' 行）：' + raw.join(' | '));
      const buf = readSession(state);
      const capAbs = path.join(artifactDir, 'captures', driver + '.log');
      if (fs.existsSync(capAbs) && !flag('force')) fail('captures/' + driver + '.log 已存在；确需覆盖传 --force');
      fs.mkdirSync(path.dirname(capAbs), { recursive: true });
      fs.writeFileSync(capAbs, buf);
      resultCaptures[driver] = { log: 'captures/' + driver + '.log', sha256: sha(buf), bytes: hit.bytes, line: hit.line };
      console.log('captures/' + driver + '.log: ' + buf.length + ' bytes, readback=' + hit.line + ', sha256=' + sha(buf));
    }

    const result = {
      schema: 'dsh.t3-capture-result/v1',
      recorded_at: new Date().toISOString(),
      variant_id: variantId,
      boot_version: bootVersion,
      serial: { port: effectiveSerial.port, baud: effectiveSerial.baud },
      version_checked: versionChecked,
      version_stamp: versionStamp,
      probe_boot_version: bootVersion,
      main_burn_stamp: mainStamp,
      boot_log: { sha256: sha(bootBuf), bytes: bootBuf.length },
      captures: resultCaptures,
    };
    fs.writeFileSync(resultPath, JSON.stringify(result, null, 2) + '\n');
    console.log('capture-result.json 已写出。下一步：node main.mjs --mini-native ' + artifactDir);
  } finally {
    cleanup();
  }
}

if (cmd === 'arm') await arm();
else if (cmd === 'capture') await capture();
else if (cmd === 'status') {
  if (fs.existsSync(statePath)) console.log(JSON.stringify(loadJson(statePath, 'capture-state.json'), null, 2));
  else console.log('未 arm');
}
else fail('未知子命令：' + cmd + '（arm|capture|status）');
