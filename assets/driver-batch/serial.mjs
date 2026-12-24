import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { check, execute } from './common.mjs';
import { validateCommand } from './probes.mjs';

const lock = (...args) => JSON.parse(execute(process.execPath, ['.drvport/checks/bench-lock.mjs', ...args]));
const marker = /^\[hub \d\d:\d\d:\d\d\] >>> (.*)$/;
const hubError = /^\[hub \d\d:\d\d:\d\d\] (?:serialhub start|opened |open failed|read error|write error|drop )/;
const hubFatal = /^\[hub \d\d:\d\d:\d\d\] (?:open failed|read error|write error|drop )/;
const PROMPT = 'aic />';
const HEARTBEAT_STALE_MS = 15000;

function envMs(name, fallback) {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value >= 0 ? value : fallback;
}

function readLockRecord(port) {
  try {
    return JSON.parse(fs.readFileSync('.drvport/bench-lock.json', 'utf8'))?.locks?.[port] ?? null;
  } catch {
    return null;
  }
}

function parseStatus(text) {
  const map = {};
  for (const line of String(text).split(/\r?\n/)) {
    const m = /^([^=]+)=(.*)$/.exec(line.trim());
    if (m) map[m[1].trim()] = m[2].trim();
  }
  return map;
}

/**
 * Exclusive board channel.
 *
 * `options.allowed` is the set of commands declared by the current plan
 * (plus the fixed `version` probe). Anything else — including shell
 * metacharacters or commands invented by a model — is refused before a queue
 * file is written. All timing knobs can be overridden for tests via options or
 * DSH_BATCH_* environment variables.
 */
export async function withBoard(ctx, serial, burn, task, options = {}) {
  const port = serial.port;
  check(typeof port === 'string' && port === burn.serial_port && Number.isInteger(Number(serial.baud)) && +serial.baud > 0,
    '串口证据不一致');
  const allowedSource = options.allowed;
  const allowed = allowedSource instanceof Set ? allowedSource : new Set(Array.isArray(allowedSource) ? allowedSource : []);
  check(allowed.size > 0, '缺少计划命令白名单（allowed），拒绝向串口发送未声明命令');
  for (const command of allowed) {
    const verdict = validateCommand(command);
    check(verdict.ok, '计划命令白名单含非法命令：' + verdict.reason);
  }

  const current = readLockRecord(port);
  // A submit can advance while burn still holds the port. Borrow only the
  // verified token of this run and only with ample remaining lifetime; never
  // release a borrowed lock.
  const borrow = !!(current?.token && current.token === burn.lock?.token && Date.parse(current.expires_at) > Date.now() + 60000);
  const ttl = options.ttlSeconds ?? envMs('DSH_BATCH_LOCK_TTL_SECONDS', 1800);
  const lease = borrow ? current : lock('acquire', '--port', port, '--holder', 'batch-' + ctx.id, '--ttl', String(Math.max(1, Math.round(ttl))));
  const token = lease.token;

  let aborted = false;
  const abort = () => { aborted = true; };
  const originalEnsure = ctx.ensureActive;
  const ensure = () => {
    if (aborted) throw new Error('已停止串口执行');
    if (typeof originalEnsure === 'function') originalEnsure();
  };
  ctx.ensureActive = ensure;
  const signal = options.signal ?? ctx.signal;
  process.once('SIGTERM', abort);
  process.once('SIGINT', abort);
  if (signal) {
    if (signal.aborted) aborted = true;
    else signal.addEventListener('abort', abort, { once: true });
  }

  try {
    check(aborted === false, '已停止串口执行');
    check(lease.token && lease.port === port, '无法取得串口锁');
    return await task(connect(ctx, serial, token, allowed, options, ensure), token);
  } finally {
    process.off('SIGTERM', abort);
    process.off('SIGINT', abort);
    if (signal) signal.removeEventListener('abort', abort);
    ctx.ensureActive = originalEnsure;
    if (!borrow && lease.token) {
      // Never mask the real failure with a release error, and never release a
      // lock that has already been taken over by another holder.
      try {
        const held = readLockRecord(port);
        if (held?.token === lease.token) lock('release', '--port', port, '--token', lease.token);
      } catch (error) {
        console.error('释放串口锁失败：' + (error?.message ?? error));
      }
    }
  }
}

function connect(ctx, serial, token, allowed, options, ensure) {
  const hub = options.hubDir ?? process.env.UART_HUB_DIR ?? '/mnt/c/Users/Public/uartlog';
  const queue = path.join(hub, 'queue');
  const live = path.join(hub, 'live.log');
  const claim = path.join(hub, '.verification-plan.lock');
  const status = path.join(hub, 'status.txt');
  const exchangeTimeoutMs = options.exchangeTimeoutMs ?? envMs('DSH_BATCH_EXCHANGE_TIMEOUT_MS', 25000);
  const reconnectMs = options.reconnectMs ?? envMs('DSH_BATCH_RECONNECT_MS', 15000);
  const maxEchoBytes = options.maxEchoBytes ?? envMs('DSH_BATCH_MAX_ECHO_BYTES', 1024 * 1024);
  const claimStaleMs = options.claimStaleMs ?? envMs('DSH_BATCH_CLAIM_STALE_MS', 10 * 60 * 1000);
  let connectedPid = null;

  function checkLease() {
    ensure();
    let state;
    try {
      state = JSON.parse(fs.readFileSync('.drvport/bench-lock.json', 'utf8'));
    } catch {
      throw new Error('串口锁状态文件缺失或损坏，无法确认独占');
    }
    const held = state?.locks?.[serial.port];
    if (!held || held.token !== token || held.port !== serial.port) {
      throw new Error('串口租约失效（锁已被释放或被其他执行占用）');
    }
    const expires = Date.parse(held.expires_at);
    if (!Number.isFinite(expires) || expires <= Date.now()) {
      throw new Error('串口租约已过期（' + held.expires_at + '），请重新获取串口锁后继续');
    }
  }

  // Wait through transient heartbeat gaps (atomic rewrite, serialhub restart
  // after burning, brief open=0) but reject a stale, mismatched or permanently
  // missing channel before any command is queued.
  async function checkChannel() {
    checkLease();
    const deadline = Date.now() + reconnectMs;
    let problem = 'serialhub 心跳缺失';
    for (;;) {
      ensure();
      let stat = null;
      try { stat = fs.statSync(status); } catch { stat = null; }
      if (stat) {
        const age = Date.now() - stat.mtimeMs;
        if (age <= HEARTBEAT_STALE_MS) {
          let text = '';
          try { text = fs.readFileSync(status, 'utf8'); } catch { text = ''; }
          const state = parseStatus(text);
          if (state.com && state.com !== serial.port) {
            throw new Error('serialhub 端口改变：' + state.com + '，期望 ' + serial.port);
          }
          if (state.baud && Number(state.baud) !== Number(serial.baud)) {
            throw new Error('serialhub 波特率改变：' + state.baud + '，期望 ' + serial.baud);
          }
          if (state.open === '1' && /^\d+$/.test(state.pid ?? '')) {
            if (connectedPid && connectedPid !== state.pid) {
              console.log('serialhub 已重连（pid ' + connectedPid + ' → ' + state.pid + '），继续使用本轮租约');
            }
            connectedPid = state.pid;
            return;
          }
          problem = state.open === '0' ? 'serialhub 未打开串口，等待重连' : 'serialhub 心跳内容不完整';
        } else {
          problem = 'serialhub 心跳超时（' + Math.round(age / 1000) + ' 秒未更新）';
        }
      } else {
        problem = 'serialhub 心跳文件缺失';
      }
      if (Date.now() >= deadline) throw new Error(problem + '，已等待 ' + reconnectMs + ' ms');
      await delay(reconnectMs > 2000 ? 100 : 20);
    }
  }

  async function acquireClaim() {
    const deadline = Date.now() + Math.min(5000, Math.max(500, reconnectMs));
    for (;;) {
      ensure();
      try {
        fs.mkdirSync(claim);
        return;
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
        let age = 0;
        try { age = Date.now() - fs.statSync(claim).mtimeMs; } catch { continue; }
        if (age > claimStaleMs) {
          // A crashed driver-batch/runner left its claim directory behind.
          try { fs.rmdirSync(claim); } catch {
            try { fs.rmSync(claim, { recursive: true, force: true }); } catch { /* retry below */ }
          }
          continue;
        }
        if (Date.now() >= deadline) throw new Error('串口队列被其他执行占用（' + claim + '），请等待其结束后重试');
        await delay(50);
      }
    }
  }

  async function openLive(initial) {
    const deadline = Date.now() + (initial ? reconnectMs : 2000);
    for (;;) {
      ensure();
      try {
        return fs.openSync(live, 'r');
      } catch (error) {
        if (error.code !== 'ENOENT' || Date.now() >= deadline) throw error;
        await delay(50);
      }
    }
  }

  async function exchange(command, file, options = {}) {
    const verdict = validateCommand(command);
    if (!verdict.ok) throw new Error('非法测量命令：' + verdict.reason + '（' + command + '）');
    if (!allowed.has(command)) throw new Error('命令未在计划中声明，拒绝发送：' + command);
    await checkChannel();
    const pending = fs.readdirSync(queue).filter(name => name.endsWith('.cmd'));
    if (pending.length) throw new Error('有其他命令占用队列：' + pending.join('、'));
    const base = path.join(queue, 'batch-' + randomUUID());
    const deadline = performance.now() + exchangeTimeoutMs;
    // Legacy probes whose observed event arrives after the immediate shell
    // prompt (e.g. an RTC alarm callback) may ask to keep reading briefly.
    const settleMs = Number.isFinite(Number(options.settleMs))
      ? Math.max(0, Math.min(15000, Number(options.settleMs))) : 0;
    let settleDeadline = 0;
    let fd = null;
    let baseline = null;
    let offset = 0;
    let captured = 0;
    try {
      fd = await openLive(true);
      let start = fs.fstatSync(fd);
      check(start.isFile(), 'serialhub live.log 不是普通文件');
      baseline = { dev: start.dev, ino: start.ino };
      offset = start.size;
      fs.writeFileSync(file, '', { flag: 'wx' });
      fs.writeFileSync(base + '.tmp', command + '\n', { flag: 'wx' });
      fs.renameSync(base + '.tmp', base + '.cmd');
      while (performance.now() < Math.max(deadline, settleDeadline)) {
        await delay(50);
        ensure();
        await checkChannel();
        let stat = null;
        try { stat = fs.statSync(live); } catch (error) { if (error.code !== 'ENOENT') throw error; }
        if (stat) {
          const rotated = stat.dev !== baseline.dev || stat.ino !== baseline.ino || stat.size < offset;
          if (rotated) {
            // Follow a real rotation/truncation instead of abandoning a command
            // that may already have reached the prompt.
            try { fs.closeSync(fd); } catch { /* already closed */ }
            fd = await openLive(false);
            const next = fs.fstatSync(fd);
            baseline = { dev: next.dev, ino: next.ino };
            offset = 0;
          }
          if (stat.size > offset) {
            const want = Math.min(stat.size - offset, 65536);
            const buf = Buffer.alloc(want);
            const count = fs.readSync(fd, buf, 0, want, offset);
            if (count > 0) {
              fs.appendFileSync(file, buf.subarray(0, count));
              offset += count;
              captured += count;
              if (captured > maxEchoBytes) {
                throw new Error('单次回显超过 ' + maxEchoBytes + ' 字节（' + command + '），停止以保留可靠证据');
              }
            }
          }
        }
        const lines = fs.readFileSync(file, 'utf8').split(/\r\n?|\n/).map(line => line.trim());
        const complete = lines.slice(0, -1);
        const markers = complete.filter(line => marker.test(line));
        if (!markers.length) {
          const fatal = complete.find(line => hubFatal.test(line));
          if (fatal) throw new Error('串口发生错误：' + fatal);
          continue;
        }
        if (markers.length !== 1 || marker.exec(markers[0])[1] !== command) {
          throw new Error('检测到其他串口发送：' + markers.filter(line => marker.exec(line)?.[1] !== command).join(' | '));
        }
        const at = complete.indexOf(markers[0]);
        // Any hub error at/after our marker means this echo is untrustworthy.
        const broken = complete.slice(at).find(line => hubError.test(line));
        if (broken) throw new Error('串口发生错误：' + broken);
        const body = lines.slice(at + 1);
        const end = body.findIndex(line => line === PROMPT);
        if (end >= 0) {
          if (!settleMs) return body.slice(0, end);
          if (!settleDeadline) settleDeadline = performance.now() + settleMs;
          if (performance.now() >= settleDeadline) {
            // Keep trailing asynchronous output (prompt-prefixed lines are real
            // output too); pure prompt/empty lines are dropped.
            return [...body.slice(0, end), ...body.slice(end + 1).filter(line => line && line !== PROMPT)];
          }
        }
      }
      throw new Error('等待 ' + command + ' 发送标记或 shell 提示符超时（' + Math.round(exchangeTimeoutMs / 1000) +
        's），恢复串口后继续');
    } finally {
      if (fd != null) { try { fs.closeSync(fd); } catch { /* ignore */ } }
      for (const suffix of ['.cmd', '.tmp']) {
        try { fs.rmSync(base + suffix, { force: true }); } catch { /* ignore */ }
      }
    }
  }

  return async task => {
    await checkChannel();
    await acquireClaim();
    try {
      return await task(exchange);
    } finally {
      try { fs.rmSync(claim, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  };
}
