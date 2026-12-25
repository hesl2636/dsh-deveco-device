import { dependencies } from './migration-policy.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import {
  classifyBlocker, exists, firstToken, hardwareBlockers, hardwareBlockedSet, isHardwareBlocker, sha, timestamp,
} from './common.mjs';

export {
  classifyBlocker, firstToken, hardwareBlockers, hardwareBlockedSet, isHardwareBlocker,
};

export const LEDGER_SCHEMA = 'dsh.driver-batch-ledger/v1';
export const STATUSES = ['pending', 'needs_author', 'needs_compile', 'compile_failed', 'verified', 'deferred', 'hardware_blocked'];
export const COMPILE_CODES = new Set(['compile_missing', 'compile_failed']);
// Primary failure class when a row has several codes.
export const FAILURE_PRIORITY = [
  'hardware_blocker', 'probe_repair', 'missing_files', 'registration', 'missing_callbacks', 'missing_chain', 'static_check', 'hal_mismatch',
  'compile_failed', 'link_missing', 'build_purity', 'purity', 'compile_missing', 'config_missing', 'inspect_error',
];
const WAVE_ORDER = { C0: 0, C1: 1, C2: 2, C3: 3 };

export function failureClass(codes) {
  const list = Array.isArray(codes) ? codes : [];
  if (!list.length) return null;
  for (const code of FAILURE_PRIORITY) if (list.includes(code)) return code;
  return list[0] ?? null;
}

/**
 * A row is `needs_compile` only when every remaining issue is a missing compile
 * object; any compile failure is `compile_failed`; everything else is author work.
 */
export function rowStatus(row, hardware = false) {
  if (hardware || row?.hardware_blocked) return 'hardware_blocked';
  const codes = [...new Set(row?.codes ?? [])];
  const issues = row?.issues ?? [];
  if (!issues.length && !codes.length) return 'verified';
  if (codes.length && codes.every(code => COMPILE_CODES.has(code))) {
    return codes.includes('compile_failed') ? 'compile_failed' : 'needs_compile';
  }
  return 'needs_author';
}

export function planDigest(ctx, plan) {
  // Prefer the on-disk plan.json digest (what tools/evidence reference); before
  // the first handoff (e.g. a review-only run) hash the in-memory plan instead.
  try {
    if (ctx?.dir && exists(ctx.dir + '/plan.json')) return sha(ctx.dir + '/plan.json');
  } catch { /* fall through to in-memory digest */ }
  return createHash('sha256').update(JSON.stringify(plan)).digest('hex');
}

/**
 * Content digest of everything that should re-open a driver when it changes:
 * the plan row (incl. registration metadata/probes), original/native/test and
 * header sources, SConscript/Kconfig wiring, the A/B header, registrations and
 * the applied build config. Timestamps and compiled objects are intentionally
 * excluded so "no progress" is about source changes, not mtimes.
 */
export function sourceSignature(ctx, plan, row) {
  const hash = createHash('sha256');
  const put = (label, value) => { hash.update(label + '\0' + value + '\0'); };
  put('driver', row.driver);
  const planRow = {
    driver: row.driver, wave: row.wave, layer: row.layer, orig: row.orig, native: row.native, test: row.test,
    files: row.files, action: row.action, reference: row.reference, hardware: row.hardware, note: row.note,
    baseline: row.baseline, chain: row.chain, probe: row.probe, extra: row.extra, registration: row.registration,
  };
  put('plan', JSON.stringify(planRow));
  const files = new Set(dependencies(plan.sdk, row.driver));
  const blockerFile = '.drvport/evidence/driver-port.json';
  if (exists(blockerFile)) {
    const port = JSON.parse(fs.readFileSync(blockerFile, 'utf8'));
    const limits = port.run_id === ctx.id ? port.facts?.blocked_drivers : null;
    const entry = Array.isArray(limits) && limits.find(b => b?.driver === row.driver);
    if (entry) put('blocker', JSON.stringify(entry));
  }
  for (const f of [row.orig, row.native, row.test, ...(row.files ?? []),
    ctx.dir + '/plans/' + row.driver + '.md', 'logs/ab-plan/' + row.driver + '.md',
    ctx.dir + '/registrations.json', '.drvport/native-ab-registrations.json']) if (f) files.add(f);
  for (const f of [row.orig, row.native, row.test, ...(row.files ?? [])]) {
    if (!f) continue;
    const dir = path.posix.dirname(String(f).replaceAll('\\', '/'));
    for (const name of ['SConscript', 'Kconfig', 'Kconfig.drv']) files.add(dir + '/' + name);
  }
  for (const f of [plan.sdk + '/bsp/artinchip/include/drv/aic_drv_dsh_ab_native.h', plan.sdk + '/.config']) files.add(f);
  for (const f of [...files].sort()) {
    let state;
    try { state = exists(f) ? sha(f) : 'missing'; } catch { state = 'unreadable'; }
    put(f, state);
  }
  return 'sha256:' + hash.digest('hex');
}

export function readLedger(dir, runId) {
  try {
    const raw = fs.readFileSync(path.resolve(dir, 'ledger.json'), 'utf8');
    const ledger = JSON.parse(raw);
    if (!ledger || ledger.schema !== LEDGER_SCHEMA || !ledger.drivers || typeof ledger.drivers !== 'object') return null;
    if (runId !== undefined && ledger.run_id !== runId) return null;
    return ledger;
  } catch {
    return null;
  }
}

function compareEntries(a, b) {
  const aa = Number(a.attempts) || 0;
  const bb = Number(b.attempts) || 0;
  if (aa !== bb) return aa - bb;
  const wa = WAVE_ORDER[a.wave] ?? 9;
  const wb = WAVE_ORDER[b.wave] ?? 9;
  if (wa !== wb) return wa - wb;
  return String(a.driver).localeCompare(String(b.driver));
}

/**
 * Next work unit: compile-ready first; otherwise lowest attempts, then wave and
 * driver name so an unchanged driver never hogs the queue. Deferred / verified /
 * hardware-blocked rows are never selected.
 */
export function selectNext(drivers, step = 'driver-port') {
  const eligible = Object.values(drivers ?? {}).filter(e =>
    e && ['needs_compile', 'compile_failed', 'needs_author', 'pending'].includes(e.status));
  if (!eligible.length) return null;
  const compileReady = eligible.filter(e => e.status === 'needs_compile');
  const pool = compileReady.length ? compileReady : eligible;
  pool.sort(compareEntries);
  const entry = pool[0];
  return {
    driver: entry.driver,
    action: entry.status === 'needs_compile' && step === 'driver-port' ? 'compile' : 'author',
    attempt: Math.max(1, Number(entry.attempts) || 1),
    max_attempts: entry.max_attempts,
    failure_class: entry.failure_class ?? null,
    issues: [...(entry.issues ?? [])],
    files: [...(entry.files ?? [])],
    codes: [...(entry.codes ?? [])],
  };
}

function actionOf(entry, driverPort) {
  if (entry.status === 'needs_compile') return driverPort ? 'compile' : 'author';
  if (['needs_author', 'compile_failed', 'pending'].includes(entry.status)) return 'author';
  if (entry.status === 'deferred') return 'requeue';
  return 'none';
}

/** Recompute counts / deferred / hardware_blocked / next from drivers (single source of truth). */
export function refreshLedger(ledger, { driverPort = ledger.step === 'driver-port' } = {}) {
  const list = Object.values(ledger.drivers ?? {});
  for (const entry of list) {
    entry.max_attempts = ledger.max_attempts;
    entry.next_action = actionOf(entry, driverPort);
  }
  const counts = { total: list.length, verified: 0, needs_author: 0, needs_compile: 0, compile_failed: 0, deferred: 0, hardware_blocked: 0 };
  for (const entry of list) if (Object.hasOwn(counts, entry.status)) counts[entry.status]++;
  ledger.counts = counts;
  ledger.deferred = list.filter(e => e.status === 'deferred').map(e => e.driver).sort();
  ledger.hardware_blocked = list.filter(e => e.status === 'hardware_blocked').map(e => e.driver).sort();
  ledger.next = selectNext(ledger.drivers, driverPort ? 'driver-port' : (ledger.step ?? ''));
  return ledger;
}

/**
 * Build the next ledger from current analysis + previous ledger.
 *
 * attempts counting:
 *  - first observation of a source_sig, or a changed source_sig -> 1;
 *  - a row handed out as previous `next`, or a compile attempted this run that
 *    is still unresolved -> +1;
 *  - untouched rows keep their attempts (a long queue never starves);
 *  - once a handed/compiled row already sits at max_attempts -> deferred;
 *  - source_sig change resets to 1 and clears deferred (`--review` never
 *    increments attempts, it only detects progress).
 */
export function makeLedger({
  ctx, plan, rows, prev = null, maxAttempts = 3, countAttempts = true, blockers = new Map(), attempted = new Set(),
}) {
  const now = timestamp();
  const step = ctx.step;
  const prevLedger = prev && prev.schema === LEDGER_SCHEMA && prev.run_id === ctx.id ? prev : null;
  const prevDrivers = prevLedger?.drivers ?? {};
  const prevNext = prevLedger?.next?.driver ?? null;
  const rowBy = new Map((rows ?? []).map(row => [row.driver, row]));
  const hardware = new Set(blockers.keys());
  const drivers = {};
  const sigs = {};
  for (const r of plan.rows) sigs[r.driver] = sourceSignature(ctx, plan, r);

  for (const r of plan.rows) {
    const n = r.driver;
    const row = rowBy.get(n) ?? { driver: n, issues: ['未完成分析'], codes: ['inspect_error'], artifacts: {}, files: r.files ?? [] };
    const p = prevDrivers[n] && typeof prevDrivers[n] === 'object' ? prevDrivers[n] : null;
    const sig = sigs[n];
    const changed = !p || !p.source_sig || p.source_sig !== sig;
    const wasNext = prevNext === n;
    const compiled = attempted.has(n);
    const isHard = hardware.has(n) || row.hardware_blocked === true;
    const rowIssues = [...new Set(row.issues ?? [])];
    const rowCodes = [...new Set(row.codes ?? [])];
    const verified = !isHard && rowIssues.length === 0;
    const priorAttempts = p && Number.isFinite(Number(p.attempts)) ? Math.max(0, Number(p.attempts)) : 1;
    const priorDeferred = !changed && p?.status === 'deferred';
    const due = !changed && (wasNext || compiled);

    let attempts = changed ? 1 : Math.max(1, priorAttempts);
    let status;
    if (isHard) status = 'hardware_blocked';
    else if (verified) status = 'verified';
    else {
      const rowSt = rowStatus(row, false);
      if (priorDeferred && priorAttempts >= maxAttempts) {
        status = 'deferred'; attempts = priorAttempts;
      } else if (countAttempts) {
        if (due && priorAttempts >= maxAttempts) { status = 'deferred'; attempts = Math.max(1, priorAttempts); }
        else { if (due) attempts = priorAttempts + 1; status = rowSt; }
      } else status = rowSt;
    }

    let codes;
    if (status === 'verified') codes = [];
    else if (isHard) codes = [...new Set(['hardware_blocker', ...rowCodes])];
    else codes = rowCodes;
    let failure_class = null;
    if (status === 'verified') failure_class = null;
    else if (isHard) failure_class = 'hardware_blocker';
    else if (status === 'deferred') failure_class = failureClass(rowCodes) ?? p?.failure_class ?? null;
    else failure_class = failureClass(codes);

    const artifacts = {
      compile_log: row.compile?.attempted ? (row.compile.log ?? null) : (row.artifacts?.compile_log ?? p?.artifacts?.compile_log ?? null),
      static: row.artifacts?.static ?? row.static_check ?? p?.artifacts?.static ?? null,
      purity_nm: row.artifacts?.purity_nm ?? row.purity?.nm_output ?? p?.artifacts?.purity_nm ?? null,
      hal: row.artifacts?.hal ?? row.hal_seq?.judge_log ?? p?.artifacts?.hal ?? null,
    };
    const blockerEntry = isHard ? blockers.get(n) : null;
    const blocker = blockerEntry
      ? { kind: classifyBlocker(blockerEntry).kind ?? 'hardware_missing', reason: blockerEntry.reason, evidence: blockerEntry.evidence }
      : (isHard ? (p?.blocker ?? null) : null);
    const attemptTouched = !p || changed || attempts !== (Number(p?.attempts) || 0) || compiled;
    const becameVerified = status === 'verified' && p?.status !== 'verified';
    const last_attempt_at = attemptTouched ? now : (p?.last_attempt_at ?? now);
    const last_progress_at = changed || becameVerified ? now : (p?.last_progress_at ?? now);

    drivers[n] = {
      driver: n, wave: r.wave, layer: r.layer, status, attempts, max_attempts: maxAttempts,
      attempts_exhausted: status === 'deferred' ||
        (!['verified', 'hardware_blocked', 'pending'].includes(status) && attempts >= maxAttempts),
      failure_class, codes, issues: status === 'verified' ? [] : rowIssues, source_sig: sig,
      artifacts, files: [...new Set(row.files ?? r.files ?? [])], missing: [...new Set(row.missing ?? [])],
      board_limit: row.board_limit ?? null,
      blocker, next_action: 'none', last_attempt_at, last_progress_at, updated_at: now,
    };
  }

  const ledger = {
    schema: LEDGER_SCHEMA, run_id: ctx.id, step, plan_sha256: planDigest(ctx, plan), updated_at: now,
    max_attempts: maxAttempts, counts: {}, next: null, drivers, deferred: [], hardware_blocked: [],
  };
  return refreshLedger(ledger, { driverPort: step === 'driver-port' });
}

/** Clear deferred/attempts for one driver and put it back into the queue. */
export function requeueDriver(ledger, driver) {
  const entry = ledger?.drivers?.[driver];
  if (!entry) return null;
  entry.attempts = 0;
  entry.attempts_exhausted = false;
  entry.status = 'needs_author';
  entry.failure_class = failureClass(entry.codes) ?? entry.failure_class ?? null;
  entry.updated_at = timestamp();
  refreshLedger(ledger, { driverPort: ledger.step === 'driver-port' });
  return entry;
}

// ---------------------------------------------------------------------------
// Minimal stale-aware drive lock. Atomic tmp+rename alone does not stop two
// concurrent executors (hook + direct --compile) from compiling the same rows
// and clobbering each other's attempts, so auto/compile/prepare/requeue take
// this lock; --review stays lock-free and skips its ledger write when a live
// holder exists.
// ---------------------------------------------------------------------------
const LOCK_STALE_MS = 15 * 60 * 1000;

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function processAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e?.code === 'EPERM'; }
}

export function inspectLock(ctx) {
  const file = path.resolve(ctx.dir, '.drive.lock');
  if (!fs.existsSync(file)) return null;
  let info = null;
  try { info = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { info = null; }
  if (!info || typeof info !== 'object') return { stale: true, broken: true };
  const started = Date.parse(info.started_at);
  const sameHost = !info.host || info.host === os.hostname();
  const stale = !Number.isFinite(started) || Date.now() - started > LOCK_STALE_MS ||
    (sameHost && info.pid != null && !processAlive(Number(info.pid)));
  return { ...info, stale: !!stale };
}

export function acquireLock(ctx, { waitMs = 0, step = ctx.step } = {}) {
  const file = path.resolve(ctx.dir, '.drive.lock');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const deadline = Date.now() + Math.max(0, waitMs);
  for (;;) {
    try {
      const fd = fs.openSync(file, 'wx');
      try {
        fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, step, started_at: new Date().toISOString(), host: os.hostname() }));
      } finally { fs.closeSync(fd); }
      let released = false;
      return () => {
        if (released) return;
        released = true;
        try { fs.unlinkSync(file); } catch { /* already gone */ }
      };
    } catch (e) {
      if (e?.code !== 'EEXIST') throw e;
      const info = inspectLock(ctx);
      if (!info || info.stale) {
        try { fs.unlinkSync(file); } catch { /* raced */ }
        continue;
      }
      if (Date.now() >= deadline) {
        const error = new Error('另一逐款执行器正在运行（pid ' + info.pid + '，step ' + info.step + '，开始于 ' + info.started_at + '）');
        error.code = 'DSH_BATCH_LOCKED';
        error.holder = info;
        throw error;
      }
      sleep(250);
    }
  }
}
