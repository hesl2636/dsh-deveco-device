import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Context } from '@deepseek-ai/cordis';
import * as plugin from '../src/index.js';
import { installDrvportPack } from '../src/drvport/installer.js';
import { buildDriverMatrix, normalizeDriverBatchLedger } from '../src/panel/driver-matrix.js';
import { collectDashboardSnapshot } from '../src/panel/snapshot.js';
import { createDrvportPanelComponent } from '../src/client/panel-ui.js';
import type {
  DashboardSnapshot,
  DriverClassId,
  DriverMatrixState,
  DriverVerifyLayer,
  PipelineStepItem,
} from '../src/panel/types.js';

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore Windows cleanup races
    }
  }
});

/** The 38-driver acceptance list from HANDOFF-D21X-38.md, split by class and verify layer. */
const DRIVER_LAYOUT: Array<{ driver: string; cls: DriverClassId; layer: DriverVerifyLayer }> = [
  { driver: 'dma', cls: 'C0', layer: 'T1' },
  { driver: 've', cls: 'C0', layer: 'T1' },
  { driver: 'wri', cls: 'C0', layer: 'T1' },
  { driver: 'adcim', cls: 'C0', layer: 'T2' },
  { driver: 'dce', cls: 'C0', layer: 'T2' },
  { driver: 'efuse', cls: 'C0', layer: 'T2' },
  { driver: 'spienc', cls: 'C0', layer: 'T2' },
  { driver: 'syscfg', cls: 'C0', layer: 'T2' },
  { driver: 'cap', cls: 'C1', layer: 'T1' },
  { driver: 'psadc', cls: 'C1', layer: 'T1' },
  { driver: 'rtc', cls: 'C1', layer: 'T1' },
  { driver: 'tsen', cls: 'C1', layer: 'T1' },
  { driver: 'dvp', cls: 'C1', layer: 'T2' },
  { driver: 'gpio', cls: 'C1', layer: 'T2' },
  { driver: 'hrtimer', cls: 'C1', layer: 'T2' },
  { driver: 'mac', cls: 'C1', layer: 'T2' },
  { driver: 'qep', cls: 'C1', layer: 'T2' },
  { driver: 'spinor', cls: 'C1', layer: 'T3' },
  { driver: 'audio', cls: 'C2', layer: 'T1' },
  { driver: 'ge', cls: 'C2', layer: 'T1' },
  { driver: 'i2c', cls: 'C2', layer: 'T1' },
  { driver: 'i2s', cls: 'C2', layer: 'T1' },
  { driver: 'mtop', cls: 'C2', layer: 'T1' },
  { driver: 'pwm', cls: 'C2', layer: 'T1' },
  { driver: 'sdmc', cls: 'C2', layer: 'T1' },
  { driver: 'wdt', cls: 'C2', layer: 'T1' },
  { driver: 'can', cls: 'C2', layer: 'T2' },
  { driver: 'ce', cls: 'C2', layer: 'T2' },
  { driver: 'cir', cls: 'C2', layer: 'T2' },
  { driver: 'epwm', cls: 'C2', layer: 'T2' },
  { driver: 'gpai', cls: 'C2', layer: 'T2' },
  { driver: 'rtp', cls: 'C2', layer: 'T2' },
  { driver: 'display', cls: 'C3', layer: 'T1' },
  { driver: 'uart', cls: 'C3', layer: 'T1' },
  { driver: 'pm', cls: 'C3', layer: 'T2' },
  { driver: 'qspi', cls: 'C3', layer: 'T3' },
  { driver: 'spi', cls: 'C3', layer: 'T3' },
  { driver: 'spinand', cls: 'C3', layer: 'T3' },
];

const ALL_DRIVERS = DRIVER_LAYOUT.map((row) => row.driver);

function masterDataForLayout(): Record<string, { class: string; verify: string }> {
  return Object.fromEntries(DRIVER_LAYOUT.map((row) => [row.driver, { class: row.cls, verify: row.layer }]));
}

type StatusSpec = { status: string; entry?: Record<string, unknown> };

function rawDriver(name: string, spec: StatusSpec): Record<string, unknown> {
  return {
    driver: name,
    wave: 'C0',
    layer: 'T1',
    status: spec.status,
    attempts: 1,
    max_attempts: 3,
    attempts_exhausted: spec.status === 'deferred',
    failure_class: null,
    codes: [],
    issues: [],
    source_sig: `sha256:${name}`,
    artifacts: { compile_log: null, static: null, purity_nm: null, hal: null },
    last_attempt_at: '2026-12-24T10:00:00Z',
    last_progress_at: '2026-12-24T10:00:00Z',
    updated_at: '2026-12-24T10:10:00Z',
    ...spec.entry,
  };
}

/** Build a raw snake_case ledger shaped exactly like docs/D21X-38-CONTINUATION.md §3.1. */
function rawLedger(options: {
  statuses: Record<string, StatusSpec>;
  runId?: string;
  step?: string;
  updatedAt?: string;
  next?: unknown;
  counts?: Record<string, number>;
  deferred?: string[];
  hardwareBlocked?: string[];
}): Record<string, unknown> {
  const drivers: Record<string, Record<string, unknown>> = {};
  for (const [name, spec] of Object.entries(options.statuses)) drivers[name] = rawDriver(name, spec);
  const derived = { total: 0, verified: 0, needs_author: 0, needs_compile: 0, compile_failed: 0, deferred: 0, hardware_blocked: 0 };
  for (const spec of Object.values(options.statuses)) {
    derived.total += 1;
    if (spec.status in derived) (derived as Record<string, number>)[spec.status] += 1;
  }
  return {
    schema: 'dsh.driver-batch-ledger/v1',
    run_id: options.runId ?? 'R1',
    step: options.step ?? 'driver-port',
    plan_sha256: 'a'.repeat(64),
    updated_at: options.updatedAt ?? '2026-12-24T10:20:12Z',
    max_attempts: 3,
    counts: options.counts ?? derived,
    next: options.next === undefined ? null : options.next,
    drivers,
    deferred:
      options.deferred ??
      Object.entries(options.statuses)
        .filter(([, spec]) => spec.status === 'deferred')
        .map(([name]) => name),
    hardware_blocked:
      options.hardwareBlocked ??
      Object.entries(options.statuses)
        .filter(([, spec]) => spec.status === 'hardware_blocked')
        .map(([name]) => name),
  };
}

const doneSteps: PipelineStepItem[] = [
  { id: 'green-compare', title: 'green-compare', stage: 'validation', status: 'done', gateStatus: 'pass' },
];

const boardComparison = [
  { driver: 'wdt', scenario: 'read', l1: 'pass', l2: 'pass', l3: 'pass', a_log: 'a', b_log: 'b', snap_a: 'a.snap', snap_b: 'b.snap' },
  { driver: 'dma', scenario: 'read', l1: 'pass', l2: 'pass', l3: 'pass', a_log: 'a', b_log: 'b', snap_a: 'a.snap', snap_b: 'b.snap' },
];

/** Ledger used by the matrix / UI tests: every status appears at least once. */
function sampleStatuses(): Record<string, StatusSpec> {
  const special: Record<string, StatusSpec> = {
    wdt: { status: 'verified', entry: { attempts: 2, last_progress_at: '2026-12-24T10:15:00Z' } },
    dma: { status: 'verified', entry: { attempts: 1 } },
    // Executor says verified, but there is no board evidence for uart: matrix.verified must NOT count it.
    uart: { status: 'verified', entry: { attempts: 2 } },
    rtc: {
      status: 'needs_author',
      entry: {
        attempts: 2,
        max_attempts: 3,
        failure_class: 'missing_files',
        codes: ['missing_files'],
        issues: ['缺少 test_rtc 回调', '登记映射未生成'],
      },
    },
    tsen: { status: 'needs_compile', entry: { attempts: 1, failure_class: 'needs_compile' } },
    pwm: {
      status: 'compile_failed',
      entry: { attempts: 1, failure_class: 'compile_error', issues: ['drv_pwm_native.c: undefined reference to pwm_read'] },
    },
    i2c: {
      status: 'deferred',
      entry: {
        attempts: 3,
        max_attempts: 3,
        attempts_exhausted: true,
        failure_class: 'missing_callbacks',
        issues: ['连续 3 次无进展'],
      },
    },
    spi: {
      status: 'hardware_blocked',
      entry: { attempts: 0, failure_class: 'hardware_missing', issues: ['该板缺少 SPI NOR 硬件'] },
    },
    can: { status: 'pending', entry: { attempts: 0 } },
  };
  return Object.fromEntries(
    ALL_DRIVERS.map((driver) => [driver, special[driver] ?? { status: 'needs_author', entry: { attempts: 1, failure_class: 'missing_files' } }]),
  );
}

const sampleNext = {
  driver: 'rtc',
  action: 'author',
  attempt: 2,
  max_attempts: 3,
  failure_class: 'missing_files',
  issues: ['缺少 test_rtc 回调'],
  files: ['sdk/drv_rtc_native.c', 'sdk/test_rtc.c'],
  codes: ['missing_files'],
};

function sampleLedger(): Record<string, unknown> {
  return rawLedger({ statuses: sampleStatuses(), next: sampleNext });
}

function buildBoardInFlightMatrix() {
  return buildDriverMatrix(
    {
      masterData: masterDataForLayout(),
      stepFacts: { 'green-compare': { equivalence: boardComparison } },
      ledger: sampleLedger(),
      ledgerPath: 'logs/hm2b/R1/driver-batch/ledger.json',
    },
    doneSteps,
    undefined,
    { runId: 'R1', currentStepId: 'driver-port' },
  );
}

describe('driver-batch ledger overlay on the 38-driver matrix', () => {
  it('exposes counts, next work order and per-driver in-flight state without changing evidence-based verified/incomplete counts', () => {
    const matrix = buildBoardInFlightMatrix();

    // Evidence-based acceptance semantics are untouched: only wdt + dma have board evidence.
    // `uart` is ledger-verified but has NO board evidence, so it must not enter matrix.verified.
    expect(matrix.total).toBe(38);
    expect(matrix.verified).toBe(2);
    expect(matrix.incomplete).toBe(0);
    expect(matrix.skipped).toBe(0);

    expect(matrix.batch).toMatchObject({
      runId: 'R1',
      step: 'driver-port',
      updatedAt: '2026-12-24T10:20:12Z',
      maxAttempts: 3,
      ledgerPath: 'logs/hm2b/R1/driver-batch/ledger.json',
      deferred: ['i2c'],
      hardwareBlocked: ['spi'],
    });
    expect(matrix.batch!.counts).toEqual({
      total: 38,
      verified: 3,
      needs_author: 30,
      needs_compile: 1,
      compile_failed: 1,
      deferred: 1,
      hardware_blocked: 1,
      pending: 1,
    });
    // hardware_blocked / deferred are separate from verified; the separate ledger verified count
    // (3) also includes uart, which the evidence-based matrix does not accept.
    expect(matrix.batch!.counts.verified).toBe(3);
    expect(matrix.batch!.counts.verified).toBeLessThan(matrix.batch!.counts.total);
    expect(matrix.batch!.next).toEqual({
      driver: 'rtc',
      action: 'author',
      attempt: 2,
      maxAttempts: 3,
      failureClass: 'missing_files',
      issues: ['缺少 test_rtc 回调'],
      files: ['sdk/drv_rtc_native.c', 'sdk/test_rtc.c'],
      codes: ['missing_files'],
    });

    const byName = Object.fromEntries(matrix.drivers.map((d) => [d.name, d]));
    // Evidence-verified drivers stay verified and carry the executor overlay.
    expect(byName.wdt.stage).toBe('verified');
    expect(byName.wdt.batch).toMatchObject({ status: 'verified', attempts: 2, maxAttempts: 3, attemptsExhausted: false });
    expect(byName.dma.stage).toBe('verified');
    expect(byName.dma.batch?.status).toBe('verified');
    // Ledger-only verification never promotes a matrix row.
    expect(byName.uart.stage).not.toBe('verified');
    expect(byName.uart.batch?.status).toBe('verified');
    // needs_author details (failure class, issues, codes, attempts).
    expect(byName.rtc.batch).toMatchObject({
      status: 'needs_author',
      attempts: 2,
      maxAttempts: 3,
      failureClass: 'missing_files',
      codes: ['missing_files'],
      issues: ['缺少 test_rtc 回调', '登记映射未生成'],
    });
    expect(byName.tsen.batch?.status).toBe('needs_compile');
    expect(byName.pwm.batch).toMatchObject({ status: 'compile_failed', failureClass: 'compile_error', attempts: 1 });
    expect(byName.pwm.batch?.issues?.[0]).toContain('drv_pwm_native.c');
    // deferred is unfinished: never verified, with attempts/exhaustion surfaced.
    expect(byName.i2c.stage).not.toBe('verified');
    expect(byName.i2c.batch).toMatchObject({
      status: 'deferred',
      attempts: 3,
      maxAttempts: 3,
      attemptsExhausted: true,
      failureClass: 'missing_callbacks',
    });
    // hardware_blocked is never verified and is called out separately.
    expect(byName.spi.stage).not.toBe('verified');
    expect(byName.spi.batch?.status).toBe('hardware_blocked');
    expect(byName.spi.batch?.failureClass).toBe('hardware_missing');
    // drivers that are not in any special state keep the generous default tally.
    expect(byName.cap.batch?.status).toBe('needs_author');
    expect(byName.can.batch?.status).toBe('pending');

    // Serialization contract for the panel RPC: JSON round-trip preserves the overlay exactly.
    const roundTripped = JSON.parse(JSON.stringify(matrix)) as DriverMatrixState;
    expect(roundTripped).toEqual(matrix);
    expect(roundTripped.batch?.next?.driver).toBe('rtc');
    expect(roundTripped.drivers.find((d) => d.name === 'i2c')?.batch?.status).toBe('deferred');
    expect(roundTripped.drivers.find((d) => d.name === 'spi')?.batch?.status).toBe('hardware_blocked');
  });

  it('keeps historical behaviour identical when no ledger is present and rejects corrupt/stale ledgers', () => {
    const baseProbe = {
      masterData: masterDataForLayout(),
      stepFacts: { 'green-compare': { equivalence: boardComparison } },
    };
    const baseline = buildDriverMatrix(baseProbe, doneSteps, undefined, { runId: 'R1' });
    const baselineShape = {
      total: baseline.total,
      verified: baseline.verified,
      incomplete: baseline.incomplete,
      skipped: baseline.skipped,
      blocked: baseline.blocked,
      pending: baseline.pending,
    };

    const noLedger = buildDriverMatrix({ ...baseProbe, ledger: undefined }, doneSteps, undefined, { runId: 'R1' });
    expect(noLedger.batch).toBeUndefined();
    expect(noLedger.drivers.every((d) => d.batch === undefined)).toBe(true);
    expect({
      total: noLedger.total,
      verified: noLedger.verified,
      incomplete: noLedger.incomplete,
      skipped: noLedger.skipped,
      blocked: noLedger.blocked,
      pending: noLedger.pending,
    }).toEqual(baselineShape);
    // No extra `batch` keys leak into the JSON payload for old snapshots.
    expect(JSON.stringify(noLedger)).not.toContain('"batch"');

    // Missing runId binding: even a well-formed ledger is ignored.
    const unbound = buildDriverMatrix({ ...baseProbe, ledger: sampleLedger() }, doneSteps, undefined, { currentStepId: 'driver-port' });
    expect(unbound.batch).toBeUndefined();

    // Stale/historical run_id: ledger belongs to another run and must not be surfaced.
    const stale = buildDriverMatrix(
      { ...baseProbe, ledger: rawLedger({ statuses: sampleStatuses(), runId: 'R-OLD' }) },
      doneSteps,
      undefined,
      { runId: 'R1', currentStepId: 'driver-port' },
    );
    expect(stale.batch).toBeUndefined();
    expect(stale.drivers.every((d) => d.batch === undefined)).toBe(true);
    expect(stale.verified).toBe(baseline.verified);

    // Corrupt shapes: non-object, truncated JSON-ish string, wrong schema, missing/empty drivers.
    const corruptLedgers: unknown[] = [
      '{"schema":"dsh.driver-batch-ledger/v1"',
      { ...sampleLedger(), schema: 'hm2b.something-else/v1' },
      { ...sampleLedger(), drivers: null },
      { ...sampleLedger(), drivers: {} },
      { ...sampleLedger(), run_id: undefined },
      { ...sampleLedger(), drivers: { dma: { status: 'made_up' }, wdt: null, rtc: 'nope' } },
    ];
    for (const ledger of corruptLedgers) {
      const matrix = buildDriverMatrix({ ...baseProbe, ledger }, doneSteps, undefined, { runId: 'R1', currentStepId: 'driver-port' });
      expect(matrix.batch).toBeUndefined();
      expect(matrix.verified).toBe(baseline.verified);
      expect(matrix.total).toBe(38);
    }

    // Valid ledger, malformed `next`: overlay still works, next degrades to null.
    const badNext = buildDriverMatrix(
      { ...baseProbe, ledger: { ...sampleLedger(), next: { action: 'author' } } },
      doneSteps,
      undefined,
      { runId: 'R1', currentStepId: 'driver-port' },
    );
    expect(badNext.batch?.next).toBeNull();
    expect(badNext.batch?.counts.verified).toBe(3);
  });

  it('derives counts from sanitized driver rows, so torn/lying counts or unknown statuses cannot inflate verified', () => {
    const raw = rawLedger({
      statuses: {
        dma: { status: 'verified' },
        wdt: { status: 'verified' },
        rtc: { status: 'needs_author', entry: { attempts: 2, max_attempts: 3 } },
        spi: { status: 'hardware_blocked' },
        i2c: { status: 'deferred', entry: { attempts: 3 } },
        broken: { status: 'not_a_status' },
      },
      counts: { total: 999, verified: 999, needs_author: 0, needs_compile: 0, compile_failed: 0, deferred: 0, hardware_blocked: 0 },
      deferred: ['dma'],
      hardwareBlocked: ['dma', 'wdt'],
    });
    const normalized = normalizeDriverBatchLedger(raw, 'R1', 'logs/hm2b/R1/driver-batch/ledger.json');
    expect(normalized).toBeDefined();
    const overlay = normalized!.overlay;
    expect(overlay.counts).toEqual({
      total: 5,
      verified: 2,
      needs_author: 1,
      needs_compile: 0,
      compile_failed: 0,
      deferred: 1,
      hardware_blocked: 1,
      pending: 0,
    });
    // deferred/hardware_blocked lists follow driver status, not the raw (stale) lists.
    expect(overlay.deferred).toEqual(['i2c']);
    expect(overlay.hardwareBlocked).toEqual(['spi']);
    expect(Object.keys(normalized!.drivers)).toEqual(['dma', 'wdt', 'rtc', 'spi', 'i2c']);
    expect(normalized!.drivers.broken).toBeUndefined();
    // Unknown driver status is dropped; nobody becomes verified through corrupt input.
    expect(normalizeDriverBatchLedger({ ...raw, drivers: { x: { status: 'bogus' } } }, 'R1')).toBeUndefined();

    const matrix = buildDriverMatrix(
      {
        masterData: masterDataForLayout(),
        ledger: raw,
      },
      [],
      undefined,
      { runId: 'R1' },
    );
    expect(matrix.verified).toBe(0);
    expect(matrix.batch?.counts.verified).toBe(2);
    expect(matrix.drivers.find((d) => d.name === 'dma')?.stage).toBe('pending');
    expect(matrix.drivers.find((d) => d.name === 'dma')?.batch?.status).toBe('verified');
    expect(matrix.drivers.find((d) => d.name === 'i2c')?.stage).not.toBe('verified');
    expect(matrix.drivers.find((d) => d.name === 'spi')?.stage).not.toBe('verified');
    // Ledger drivers survive even if inventory/master data is missing entirely.
    const ledgerOnly = buildDriverMatrix({ ledger: { ...sampleLedger(), drivers: { dma: rawDriver('dma', { status: 'needs_author' }), rtc: rawDriver('rtc', { status: 'deferred', entry: { attempts: 3 } }) } } }, [], undefined, { runId: 'R1' });
    expect(ledgerOnly.total).toBe(2);
    expect(ledgerOnly.batch?.counts.total).toBe(2);
    expect(ledgerOnly.batch?.deferred).toEqual(['rtc']);
  });

  it('reports next=null when every driver is deferred or hardware_blocked, and never marks them verified', () => {
    const ledger = rawLedger({
      statuses: {
        dma: { status: 'deferred', entry: { attempts: 3, max_attempts: 3, attempts_exhausted: true } },
        wdt: { status: 'deferred', entry: { attempts: 3, max_attempts: 3, attempts_exhausted: true } },
        spi: { status: 'hardware_blocked', entry: { attempts: 0 } },
      },
      next: null,
    });
    const matrix = buildDriverMatrix(
      { masterData: { dma: { class: 'C0', verify: 'T1' }, wdt: { class: 'C2', verify: 'T1' }, spi: { class: 'C3', verify: 'T3' } }, ledger },
      [],
      undefined,
      { runId: 'R1', currentStepId: 'driver-port' },
    );
    expect(matrix.verified).toBe(0);
    expect(matrix.batch?.next).toBeNull();
    expect(matrix.batch?.counts).toMatchObject({ total: 3, verified: 0, deferred: 2, hardware_blocked: 1 });
    expect(matrix.batch?.deferred).toEqual(['dma', 'wdt']);
    expect(matrix.batch?.hardwareBlocked).toEqual(['spi']);
    for (const driver of matrix.drivers) {
      expect(driver.stage).not.toBe('verified');
      expect(driver.batch?.status).not.toBe('verified');
    }
  });
});

describe('closeout SKIP classification uses the shared hardware/software judgment (§5)', () => {
  const closeoutDone: PipelineStepItem[] = [
    { id: 'closeout', title: 'closeout', stage: 'validation', status: 'done', gateStatus: 'pass' },
  ];
  const rows = [
    // Legacy hardware-only reasons (no kind, no/with evidence) stay limited skips — pr3 fixture.
    { driver: 'can', layer: 'T2', verdict: 'SKIP', statusBasis: 'env_limited_recorded', purity: 'PASS', reason: '开发板未焊接 CAN 收发器' },
    { driver: 'spi', layer: 'T3', verdict: 'SKIP', statusBasis: 'env_limited_recorded', purity: 'PASS', reason: '该板未装外接 Flash', evidence: ['logs/diag-spi.txt'] },
    // Legacy residual / placeholder / 需重写 / coverage-gap / weak reasons are software gaps.
    { driver: 'dce', layer: 'T2', verdict: 'SKIP', statusBasis: 'no_cli_face', purity: 'pending', reason: '未实现：D21x 无 DCE 硬件/Kconfig，drv_dce.c 仅占位' },
    { driver: 'display', layer: 'T1', verdict: 'SKIP', statusBasis: 'env_limited_recorded', purity: 'PASS', reason: 'display 仅部分 native 实现，FB/panel 仍 residual，需重写' },
    { driver: 'spinor', layer: 'T3', verdict: 'SKIP', statusBasis: 'env_limited_recorded', purity: 'PASS', reason: 'spinor 需重写，覆盖缺口' },
    { driver: 'gpio', layer: 'T2', verdict: 'SKIP', statusBasis: 'env_limited_recorded', purity: 'PASS', reason: 'batch incomplete: only 10 A/B scenarios were executed; driver gpio was not board-verified in this run' },
    { driver: 'uart', layer: 'T1', verdict: 'SKIP', statusBasis: 'env_limited_recorded', purity: 'PASS', reason: '时间不足，未完成板测' },
    // Structured hardware kinds whose reasons do NOT match the legacy HARDWARE_REASON_RE: hardware-blocked.
    { driver: 'qspi', layer: 'T3', verdict: 'SKIP', statusBasis: 'env_limited_recorded', purity: 'PASS', kind: 'board_variant', reason: '目标板型 NAND-only，不提供 NOR 存储介质', evidence: ['logs/diag-qspi.txt'] },
    { driver: 'sdmmc', layer: 'T2', verdict: 'SKIP', statusBasis: 'env_limited_recorded', purity: 'PASS', kind: 'unsupported_in_sdk', reason: 'D21x SDK 未提供 SDMMC 外设控制器，无法在本轮迁移' },
    // Structured hardware kinds still cannot smuggle placeholder/coverage-gap semantics: incomplete.
    { driver: 'i2c', layer: 'T2', verdict: 'SKIP', statusBasis: 'env_limited_recorded', purity: 'PASS', kind: 'hardware_missing', reason: '该板缺少 CAN，但驱动代码仍是占位 stub', evidence: ['logs/diag-i2c.txt'] },
    { driver: 'pwm', layer: 'T1', verdict: 'SKIP', statusBasis: 'env_limited_recorded', purity: 'PASS', kind: 'hardware_missing', reason: 'batch incomplete: only 10 A/B scenarios were executed' },
    { driver: 'rtc', layer: 'T1', verdict: 'SKIP', statusBasis: 'env_limited_recorded', purity: 'PASS', kind: 'software', reason: '该板缺少外接 Flash' },
  ];
  const masterData = Object.fromEntries(rows.map((row) => [row.driver, { class: 'C1', verify: row.layer }]));

  it('renders hardware-only and structured-kind SKIPs as skipped, and residual/placeholder/weak SKIPs as incomplete', () => {
    const matrix = buildDriverMatrix({ masterData, finalStates: rows }, closeoutDone, undefined, { runId: 'R1' });
    const byName = Object.fromEntries(matrix.drivers.map((d) => [d.name, d]));

    expect(matrix.total).toBe(12);
    expect(matrix.verified).toBe(0);
    expect(matrix.skipped).toBe(4);
    expect(matrix.incomplete).toBe(8);
    expect(matrix.pending).toBe(0);
    expect(matrix.blocked).toBe(0);

    // Legacy hardware-only reasons (including the evidence-less pr3 fixture) remain limited skips.
    expect(byName.can).toMatchObject({ stage: 'skipped', skipReason: '开发板未焊接 CAN 收发器', statusBasisLabel: '硬件/环境受限已留痕' });
    expect(byName.spi.stage).toBe('skipped');

    // New structured hardware kinds are hardware-blocked even though their reasons don't match the
    // legacy hardware regex, with or without an evidence list (pure closeout table).
    expect(byName.qspi.stage).toBe('skipped');
    expect(byName.qspi.skipReason).toContain('目标板型 NAND-only');
    expect(byName.qspi.statusBasisLabel).toBe('硬件/环境受限已留痕');
    expect(byName.sdmmc.stage).toBe('skipped');
    expect(byName.sdmmc.skipReason).toContain('D21x SDK 未提供 SDMMC');

    // Legacy residual / placeholder / 需重写 / coverage-gap / weak rows are software gaps, not skips.
    for (const name of ['dce', 'display', 'spinor', 'gpio', 'uart', 'i2c', 'pwm', 'rtc']) {
      const item = byName[name];
      expect(item.stage, `${name} must be incomplete`).toBe('incomplete');
      expect(item.skipReason, `${name} must not be a limited skip`).toBeUndefined();
      expect(item.statusBasisLabel, `${name} must not carry a hardware basis`).toBeUndefined();
      expect(item.coverageReason, `${name} must keep the raw reason for audit`).toBeTruthy();
      expect(item.note, `${name} must say what evidence is still missing`).toBeTruthy();
    }
    expect(byName.dce.coverageReason).toContain('占位');
    expect(byName.dce.note).toContain('需核对构建、启动与 HAL 序列审查记录');
    expect(byName.display.note).toContain('需按场景计划补测 A/B 和分层判据');
    expect(byName.spinor.note).toContain('需补 mini-native 与启动链验证');
    expect(byName.display.coverageReason).toContain('residual');
    expect(byName.spinor.coverageReason).toContain('需重写');
    expect(byName.gpio.coverageReason).toContain('batch incomplete');
    expect(byName.uart.coverageReason).toContain('未完成');
    expect(byName.i2c.coverageReason).toContain('占位');
    expect(byName.pwm.coverageReason).toContain('batch incomplete');
    expect(byName.rtc.coverageReason).toContain('该板缺少外接 Flash');
  });
});

function createCommandTestHost(cwd: string) {
  const ctx = new Context();
  (ctx as any).provide('workingDirectory');
  (ctx as any).set('workingDirectory', { current: () => cwd });
  (ctx as any).provide('commands');
  (ctx as any).set('commands', { register: () => () => {} });
  (ctx as any).provide('tools');
  (ctx as any).set('tools', { register: () => () => {} });
  (ctx as any).provide('skills');
  (ctx as any).set('skills', { registerProvider: () => () => {} });
  return ctx;
}

function writeFile(root: string, rel: string, data: unknown) {
  const abs = path.join(root, ...rel.split('/'));
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, typeof data === 'string' ? data : JSON.stringify(data, null, 2));
}

describe('snapshot collector reads the executor ledger for the current run only', () => {
  it('tolerates missing/corrupt/stale ledgers, prefers the current step ledger and never leaks an old run', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-panel-batch-'));
    tempDirs.push(tmpDir);
    expect(installDrvportPack(tmpDir).ok).toBe(true);

    const runId = 'R20261224T100000Z-panel1';
    const oldRunId = 'R20261224T090000Z-old001';
    const sessionId = 'sess-panel-batch';
    const nowIso = new Date().toISOString();
    const ledgerDir = `logs/hm2b/${runId}/driver-batch`;
    const oldLedgerDir = `logs/hm2b/${oldRunId}/driver-batch`;

    writeFile(tmpDir, '.hm2b/latest.json', {
      schema: 'hm2b.latest/v1',
      active_run_id: runId,
      latest_run_id: runId,
      runs: { [sessionId]: { active_run_id: runId, latest_run_id: runId } },
    });
    const statePath = `.hm2b/runs/${runId}/state.json`;
    const writeState = (currentStepId: string) =>
      writeFile(tmpDir, statePath, {
        schema: 'hm2b.state/v2',
        run_id: runId,
        session_id: sessionId,
        platform: 'd21x',
        status: 'running',
        created_at: nowIso,
        current_step_id: currentStepId,
        steps: [
          { id: 'fetch', name: 'fetch', status: 'done' },
          { id: 'driver-port', name: 'driver-port', status: currentStepId === 'driver-port' ? 'active' : 'done' },
          { id: 'cases', name: 'cases', status: currentStepId === 'cases' ? 'active' : 'pending' },
        ],
      });
    writeState('driver-port');

    const ctx = createCommandTestHost(tmpDir);
    const fork = ctx.plugin(plugin, { projectDir: tmpDir, enableWslBridge: false });
    await new Promise((r) => setImmediate(r));

    try {
      // 1. No ledger yet (a historical run's ledger exists) -> no overlay, matrix untouched.
      writeFile(tmpDir, `${oldLedgerDir}/ledger.json`, rawLedger({ statuses: sampleStatuses(), runId: oldRunId }));
      let snap = await collectDashboardSnapshot(ctx, sessionId);
      expect(snap.driverMatrix?.total).toBe(38);
      expect(snap.driverMatrix?.batch).toBeUndefined();
      expect(snap.driverMatrix?.verified).toBe(0);
      const driverNames = snap.driverMatrix!.drivers.map((d) => d.name);
      expect(driverNames).toEqual(expect.arrayContaining(['dma', 'rtc', 'i2c', 'spi']));

      // 2. Corrupt JSON in the current run's ledger -> ignored, snapshot still works.
      writeFile(tmpDir, `${ledgerDir}/ledger.json`, '{"schema":"dsh.driver-batch-ledger/v1", "run_id":');
      snap = await collectDashboardSnapshot(ctx, sessionId);
      expect(snap.driverMatrix?.batch).toBeUndefined();
      expect(snap.driverMatrix?.verified).toBe(0);

      // 3. Structurally valid but stale run_id in the current run's own directory -> rejected.
      writeFile(
        tmpDir,
        `${ledgerDir}/ledger.json`,
        rawLedger({
          statuses: Object.fromEntries(driverNames.map((name) => [name, { status: 'verified' }])),
          runId: oldRunId,
        }),
      );
      snap = await collectDashboardSnapshot(ctx, sessionId);
      expect(snap.driverMatrix?.batch).toBeUndefined();
      expect(snap.driverMatrix?.verified).toBe(0);

      // 4. Valid ledger for THIS run -> overlay appears; old run's all-verified ledger is not used.
      const rootStatuses: Record<string, StatusSpec> = Object.fromEntries(
        driverNames.map((name) => [name, { status: 'needs_author', entry: { attempts: 1, failure_class: 'missing_files' } }]),
      );
      rootStatuses.dma = { status: 'verified', entry: { attempts: 2 } };
      rootStatuses.wdt = { status: 'verified', entry: { attempts: 1 } };
      rootStatuses.i2c = { status: 'deferred', entry: { attempts: 3, attempts_exhausted: true, failure_class: 'missing_callbacks' } };
      rootStatuses.spi = { status: 'hardware_blocked', entry: { attempts: 0, failure_class: 'hardware_missing' } };
      rootStatuses.rtc = { status: 'needs_compile', entry: { attempts: 1 } };
      const rootLedger = rawLedger({
        statuses: rootStatuses,
        runId,
        next: { driver: 'rtc', action: 'compile', attempt: 1, max_attempts: 3, failure_class: 'needs_compile', issues: [], files: [], codes: [] },
        updatedAt: '2026-12-24T10:20:12Z',
      });
      writeFile(tmpDir, `${ledgerDir}/ledger.json`, rootLedger);
      snap = await collectDashboardSnapshot(ctx, sessionId);
      expect(snap.driverMatrix?.verified).toBe(0);
      expect(snap.driverMatrix?.batch).toMatchObject({
        runId,
        step: 'driver-port',
        updatedAt: '2026-12-24T10:20:12Z',
        ledgerPath: `${ledgerDir}/ledger.json`,
        deferred: ['i2c'],
        hardwareBlocked: ['spi'],
      });
      expect(snap.driverMatrix?.batch?.counts).toMatchObject({
        total: 38,
        verified: 2,
        deferred: 1,
        hardware_blocked: 1,
        needs_compile: 1,
      });
      expect(snap.driverMatrix?.batch?.next).toMatchObject({ driver: 'rtc', action: 'compile', attempt: 1, maxAttempts: 3 });
      const byName = Object.fromEntries(snap.driverMatrix!.drivers.map((d) => [d.name, d]));
      expect(byName.dma.batch?.status).toBe('verified');
      expect(byName.dma.stage).not.toBe('verified'); // no board evidence
      expect(byName.i2c.batch?.status).toBe('deferred');
      expect(byName.spi.batch?.status).toBe('hardware_blocked');
      expect(byName.spi.stage).not.toBe('verified');
      // Snapshot JSON serialization keeps the overlay intact across the RPC boundary.
      expect(JSON.parse(JSON.stringify(snap)).driverMatrix.batch.counts.verified).toBe(2);

      // 5. Later step (cases) has its own step-scoped ledger -> preferred over the root driver-port ledger.
      writeState('cases');
      const casesStatuses: Record<string, StatusSpec> = Object.fromEntries(
        driverNames.map((name) => [name, { status: 'needs_author', entry: { attempts: 1 } }]),
      );
      casesStatuses.dma = { status: 'verified' };
      casesStatuses.wdt = { status: 'verified' };
      casesStatuses.uart = { status: 'verified' };
      casesStatuses.i2c = { status: 'deferred', entry: { attempts: 3, attempts_exhausted: true } };
      writeFile(
        tmpDir,
        `${ledgerDir}/cases/ledger.json`,
        rawLedger({
          statuses: casesStatuses,
          runId,
          step: 'cases',
          updatedAt: '2026-12-24T10:30:00Z',
          next: { driver: 'i2c', action: 'cases', attempt: 1, max_attempts: 3, issues: ['等待板测授权'], files: [], codes: [] },
        }),
      );
      snap = await collectDashboardSnapshot(ctx, sessionId);
      expect(snap.driverMatrix?.batch?.step).toBe('cases');
      expect(snap.driverMatrix?.batch?.ledgerPath).toBe(`${ledgerDir}/cases/ledger.json`);
      expect(snap.driverMatrix?.batch?.updatedAt).toBe('2026-12-24T10:30:00Z');
      expect(snap.driverMatrix?.batch?.counts).toMatchObject({ total: 38, verified: 3, deferred: 1, hardware_blocked: 0 });
      expect(snap.driverMatrix?.batch?.next?.driver).toBe('i2c');
      // The root driver-port ledger must remain untouched on disk by the read-only panel.
      expect(JSON.parse(fs.readFileSync(path.join(tmpDir, ...`${ledgerDir}/ledger.json`.split('/')), 'utf8'))).toEqual(rootLedger);

      // 6. green-compare has no step-scoped ledger of its own: the newest valid ledger for
      //    this run (cases) is shown instead of the older root driver-port/build ledger.
      writeState('green-compare');
      snap = await collectDashboardSnapshot(ctx, sessionId);
      expect(snap.driverMatrix?.batch?.step).toBe('cases');
      expect(snap.driverMatrix?.batch?.ledgerPath).toBe(`${ledgerDir}/cases/ledger.json`);

      // 7. Back on cases with a corrupt step-scoped ledger: it is skipped and the last valid
      //    root ledger is used instead.
      writeState('cases');
      writeFile(tmpDir, `${ledgerDir}/cases/ledger.json`, 'not-json');
      snap = await collectDashboardSnapshot(ctx, sessionId);
      expect(snap.driverMatrix?.batch?.step).toBe('driver-port');
      expect(snap.driverMatrix?.batch?.ledgerPath).toBe(`${ledgerDir}/ledger.json`);
      expect(snap.driverMatrix?.batch?.counts.verified).toBe(2);
    } finally {
      await fork.dispose();
    }
  }, 90_000);
});

// ---------------------------------------------------------------------------------------------
// Client rendering: minimal hook harness for the React.createElement-based panel (no DOM needed)
// ---------------------------------------------------------------------------------------------

type FakeNode = { type: any; props: Record<string, any>; children: any[] };

function textOf(node: any): string {
  if (node === null || node === undefined || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join(' ');
  if (typeof node === 'object' && Array.isArray(node.children)) return node.children.map(textOf).join(' ');
  return '';
}

function walkNodes(node: any, visit: (node: FakeNode) => void): void {
  if (!node) return;
  if (Array.isArray(node)) {
    for (const child of node) walkNodes(child, visit);
    return;
  }
  if (typeof node === 'object' && typeof node.type !== 'undefined') {
    visit(node as FakeNode);
    walkNodes(node.children, visit);
  }
}

function findButtonByText(root: any, prefix: string): FakeNode {
  let found: FakeNode | undefined;
  walkNodes(root, (node) => {
    if (!found && node.type === 'button' && textOf(node).includes(prefix)) found = node;
  });
  if (!found) throw new Error(`button not found: ${prefix}`);
  return found;
}

function fakeSnapshot(matrix: DriverMatrixState): DashboardSnapshot {
  return {
    generatedAt: '2026-12-24T10:21:00Z',
    sessionId: 'sess-ui',
    hostWorkspaceDir: 'C:\\work',
    target: { mode: 'local', linuxWorkdir: '/work/project', source: 'local' },
    wslDistros: [],
    drvport: {
      installed: true,
      engine: 'hm2b@0.3.0',
      hasActiveRun: true,
      runId: 'R1',
      runStatus: 'running',
      platform: 'd21x',
      currentStepId: 'driver-port',
      currentStepTitle: '驱动迁移',
      stages: [
        { id: 'analysis', label: '分析阶段 (Analysis)', total: 10, done: 10, active: 0, failed: 0 },
        { id: 'migration', label: '迁移阶段 (Migration)', total: 8, done: 0, active: 1, failed: 0 },
        { id: 'validation', label: '验证阶段 (Validation)', total: 5, done: 0, active: 0, failed: 0 },
      ],
      steps: [{ id: 'driver-port', title: '驱动迁移', stage: 'migration', status: 'active', gateStatus: 'pending' }],
      gatesTotal: 23,
      gatesPassed: 10,
      gatesFailed: 0,
      evidencePaths: [],
    },
    hookTraces: [],
    serial: { ports: [], recentImages: [], recentLogs: [] },
    driverMatrix: matrix,
  };
}

/** Renders the panel with a fake React implementation and resolves the async snapshot load. */
async function mountPanel(snapshot: DashboardSnapshot) {
  let states: unknown[] = [];
  let cursor = 0;
  let effects: Array<() => void | (() => void)> = [];
  const cleanups: Array<() => void> = [];
  const react = {
    createElement: (type: any, props: any, ...children: any[]) => ({ type, props: props ?? {}, children }),
    useState: (init: any) => {
      const index = cursor++;
      if (!(index in states)) states[index] = typeof init === 'function' ? init() : init;
      return [
        states[index],
        (next: any) => {
          states[index] = typeof next === 'function' ? next(states[index]) : next;
        },
      ];
    },
    useEffect: (fn: any) => {
      effects.push(fn);
    },
    useCallback: (fn: any) => fn,
    useRef: (init: any) => ({ current: init }),
  };
  const api = {
    getSnapshot: async () => snapshot,
    setWslBinding: async () => ({ ok: true }),
    runEnvCheck: async () => ({}),
    installPack: async () => ({ ok: true, message: '' }),
    dispatchAction: async () => ({ ok: true, message: '' }),
    subscribeRefresh: () => () => {},
  };
  const Panel = createDrvportPanelComponent(react as any, api as any);
  const render = () => {
    cursor = 0;
    return Panel({ sessionId: 'sess-ui' });
  };
  let tree = render();
  const pending = effects.splice(0);
  for (const effect of pending) {
    const cleanup = effect();
    if (typeof cleanup === 'function') cleanups.push(cleanup);
  }
  // Let the mocked async getSnapshot + state setters settle, then re-render with the snapshot.
  await new Promise((resolve) => setTimeout(resolve, 15));
  tree = render();
  return {
    tree: () => tree,
    render: () => {
      tree = render();
      return tree;
    },
    unmount: () => {
      for (const cleanup of cleanups.splice(0).reverse()) cleanup();
    },
  };
}

describe('panel-ui executor status rendering', () => {
  it('shows the compact executor status and per-driver badges/notes when a ledger is present', async () => {
    const matrix = buildBoardInFlightMatrix();
    expect(matrix.batch).toBeDefined();
    const mounted = await mountPanel(fakeSnapshot(matrix));
    try {
      // Pipeline overview tab: compact executor card.
      const pipelineText = textOf(mounted.tree());
      expect(pipelineText).toContain('执行器在途状态');
      expect(pipelineText).toContain('已验 3/38');
      expect(pipelineText).toContain('当前 rtc · 编写源码/回调 · 第 2/3 次');
      expect(pipelineText).toContain('延后 1');
      expect(pipelineText).toContain('硬件受限 1');
      expect(pipelineText).toContain('更新 2026-12-24 10:20:12Z');
      expect(pipelineText).toContain('待编写 30');
      expect(pipelineText).toContain('待编译 1');
      expect(pipelineText).toContain('编译失败 1');
      expect(pipelineText).toContain('下一工作单 · 失败分类 missing_files');
      // The evidence-based board acceptance count remains separate and unchanged.
      expect(pipelineText).toContain('驱动矩阵：上板 2/38');

      // Drivers tab: switch tab, then inspect per-driver badges and notes.
      findButtonByText(mounted.tree(), '驱动矩阵').props.onClick();
      const driversText = textOf(mounted.render());
      expect(driversText).toContain('驱动迁移矩阵（共 38 款）');
      expect(driversText).toContain('执行器在途状态');
      expect(driversText).toContain('已验 3/38');
      // Current work order marker + attempt on rtc.
      expect(driversText).toContain('▶ 执行器待编写 2/3');
      expect(driversText).toContain('执行器：待主控改写源码/回调/登记 · 失败分类 missing_files · 缺少 test_rtc 回调');
      // deferred / hardware_blocked / compile_failed are visible and distinguished from verified.
      expect(driversText).toContain('执行器延后 3/3');
      expect(driversText).toContain('执行器：已达重试上限 3/3，已延后（未完成） · 失败分类 missing_callbacks · 连续 3 次无进展');
      expect(driversText).toContain('执行器硬件受限');
      expect(driversText).toContain('执行器：硬件受限（不计入已验收） · 失败分类 hardware_missing · 该板缺少 SPI NOR 硬件');
      expect(driversText).toContain('执行器编译失败 1/3');
      expect(driversText).toContain('执行器：本轮编译失败，待修复后重试 · 失败分类 compile_error');
      // verified overlay badge; uart is ledger-verified but the matrix stage is not marked verified.
      expect(driversText).toContain('执行器已验');
      expect(driversText).toContain('执行器：执行器当前步骤检查通过（非上板验收）');
      // Ledger-verified uart has no board evidence -> its row remains pending/rewrite-style, not verified.
      const uartRow = matrix.drivers.find((d) => d.name === 'uart')!;
      expect(uartRow.batch?.status).toBe('verified');
      expect(uartRow.stage).not.toBe('verified');
      // Board acceptance summary still says 2/38, not the ledger's 3/38.
      expect(driversText).toContain('上板PASS 2');
    } finally {
      mounted.unmount();
    }
  });

  it('renders identically to the legacy panel when no ledger is present (no executor card, no badge, no crash)', async () => {
    const legacy = buildDriverMatrix(
      { masterData: masterDataForLayout(), stepFacts: { 'green-compare': { equivalence: boardComparison } } },
      doneSteps,
      undefined,
      { runId: 'R1', currentStepId: 'driver-port' },
    );
    expect(legacy.batch).toBeUndefined();
    const mounted = await mountPanel(fakeSnapshot(legacy));
    try {
      const pipelineText = textOf(mounted.tree());
      expect(pipelineText).not.toContain('执行器在途状态');
      expect(pipelineText).not.toContain('已验');
      expect(pipelineText).toContain('驱动矩阵：上板 2/38');

      findButtonByText(mounted.tree(), '驱动矩阵').props.onClick();
      const driversText = textOf(mounted.render());
      expect(driversText).toContain('驱动迁移矩阵（共 38 款）');
      expect(driversText).not.toContain('执行器在途状态');
      expect(driversText).not.toContain('执行器：');
      expect(driversText).not.toContain('▶ 执行器');
      // Existing content still renders.
      expect(driversText).toContain('C0 收编批');
      expect(driversText).toContain('上板PASS 2');
    } finally {
      mounted.unmount();
    }
  });

  it('does not treat a completed run as fully accepted while the ledger still reports unfinished drivers', async () => {
    const snapshot = fakeSnapshot(buildBoardInFlightMatrix());
    snapshot.drvport.runStatus = 'completed';
    const mounted = await mountPanel(snapshot);
    try {
      const pipelineText = textOf(mounted.tree());
      expect(pipelineText).toContain('流程结束，未全量验收');
      expect(pipelineText).toContain('已验 3/38');
    } finally {
      mounted.unmount();
    }
  });
});
