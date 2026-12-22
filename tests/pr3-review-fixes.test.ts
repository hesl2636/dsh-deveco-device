import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Context } from '@deepseek-ai/cordis';
import * as plugin from '../src/index.js';
import * as status from '../src/drvport/status.js';
import { installDrvportPack } from '../src/drvport/installer.js';
import { setActiveConfig } from '../src/config.js';
import { buildDriverMatrix } from '../src/panel/driver-matrix.js';
import { collectDashboardSnapshot, deriveStepGateStatus } from '../src/panel/snapshot.js';
import {
  clampTimeoutSec,
  DEFAULT_TIMEOUT_SEC,
  DrvportParallelManager,
  drvportParallelManager,
  MAX_TIMEOUT_SEC,
  PERSIST_TELEMETRY_SCRIPT,
  TELEMETRY_SCHEMA,
} from '../src/drvport/parallel.js';
import { isParallelControlRequest, type PipelineStepItem } from '../src/panel/types.js';

const tempDirs: string[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  await drvportParallelManager.reset();
  for (const d of tempDirs.splice(0)) {
    try { fs.rmSync(d, { recursive: true, force: true }); } catch {}
  }
});

function createTestHost(cwd: string) {
  const ctx = new Context();
  const registeredCommands = new Map<string, any>();
  (ctx as any).provide('workingDirectory');
  (ctx as any).set('workingDirectory', { current: () => cwd });
  (ctx as any).provide('commands');
  (ctx as any).set('commands', {
    register(def: any) {
      registeredCommands.set(def.name, def);
      return () => registeredCommands.delete(def.name);
    },
  });
  (ctx as any).provide('tools');
  (ctx as any).set('tools', { register: () => () => {} });
  (ctx as any).provide('skills');
  (ctx as any).set('skills', { registerProvider: () => () => {} });
  return { ctx, registeredCommands };
}

function runPersistScript(cwd: string, runId: string, wave: Record<string, unknown>): void {
  execFileSync(process.execPath, ['-e', PERSIST_TELEMETRY_SCRIPT], {
    cwd,
    input: JSON.stringify({ runId, updatedAt: new Date().toISOString(), wave }),
    stdio: ['pipe', 'pipe', 'pipe'],
  });
}

function telemetryFile(tmpDir: string, runId: string): string {
  return path.join(tmpDir, '.hm2b', 'runs', '.hooks', `telemetry-${runId}.json`);
}

function readTelemetry(tmpDir: string, runId: string): any {
  return JSON.parse(fs.readFileSync(telemetryFile(tmpDir, runId), 'utf8'));
}

function doneStep(id: string): PipelineStepItem {
  return { id, title: id, stage: 'validation', status: 'done', gateStatus: 'pass' };
}

describe('PR #3 review fixes: timeout boundaries', () => {
  it('only an explicit numeric 0 is unlimited; fractional/blank values cannot disable the timeout', async () => {
    const isolatedHome = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-pr3-home-'));
    tempDirs.push(isolatedHome);
    const prevDshHome = process.env.DSH_HOME;
    process.env.DSH_HOME = isolatedHome;
    try {
    expect(DEFAULT_TIMEOUT_SEC).toBe(2400);
    expect(MAX_TIMEOUT_SEC).toBe(Number.MAX_SAFE_INTEGER);
    expect(clampTimeoutSec(0)).toBe(0);
    expect(clampTimeoutSec(0.5)).toBe(60);
    expect(clampTimeoutSec(0.999)).toBe(60);
    expect(clampTimeoutSec(10)).toBe(60);
    expect(clampTimeoutSec(7200)).toBe(7200);
    expect(clampTimeoutSec(86400)).toBe(86400);
    expect(clampTimeoutSec(MAX_TIMEOUT_SEC)).toBe(MAX_TIMEOUT_SEC);
    expect(clampTimeoutSec(MAX_TIMEOUT_SEC + 1)).toBe(MAX_TIMEOUT_SEC);
    expect(clampTimeoutSec('')).toBe(2400);
    expect(clampTimeoutSec('   ')).toBe(2400);
    expect(clampTimeoutSec(null)).toBe(2400);
    expect(clampTimeoutSec(false)).toBe(2400);
    expect(clampTimeoutSec('0')).toBe(0);
    expect(clampTimeoutSec(-1)).toBe(2400);

    setActiveConfig({ parallelTimeoutSec: 0.5 });
    try {
      // Reachable user configuration: 0.5 must not silently become "unlimited".
      expect(drvportParallelManager.getSettings('sess-frac-cfg').timeoutSec).toBe(60);
    } finally {
      setActiveConfig();
    }

    expect(isParallelControlRequest({ kind: 'set-config', timeoutSec: 0 })).toBe(true);
    expect(isParallelControlRequest({ kind: 'set-config', timeoutSec: 14400 })).toBe(true);
    expect(isParallelControlRequest({ kind: 'set-config', timeoutSec: MAX_TIMEOUT_SEC })).toBe(true);
    expect(isParallelControlRequest({ kind: 'set-config', timeoutSec: MAX_TIMEOUT_SEC + 1 })).toBe(false);
    expect(isParallelControlRequest({ kind: 'set-config', timeoutSec: 30 })).toBe(false);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-pr3-timeout-'));
    tempDirs.push(tmpDir);
    const { ctx, registeredCommands } = createTestHost(tmpDir);
    const fork = ctx.plugin(plugin, { projectDir: tmpDir, enableWslBridge: false });
    await new Promise((r) => setImmediate(r));

    try {
      const parCmd = registeredCommands.get('hm2b-parallel')!;
      const sess = 'sess-pr3-timeout-bounds';
      const call = (rawInput: string) =>
        parCmd.handler({
          commandId: `cmd-${rawInput}`,
          agent: { id: sess },
          rawInput,
          attachments: [],
          signal: new AbortController().signal,
        });

      expect((await call('timeout 7200')).kind).toBe('success');
      expect(drvportParallelManager.getSettings(sess).timeoutSec).toBe(7200);
      expect((await call('timeout 9007199254740992')).kind).toBe('error');
      expect((await call('timeout 1e21')).kind).toBe('error');
      expect(drvportParallelManager.getSettings(sess).timeoutSec).toBe(7200);
      expect((await call('timeout 0')).kind).toBe('success');
      expect(drvportParallelManager.getSettings(sess).timeoutSec).toBe(0);
      expect((await call('timeout off')).kind).toBe('success');
      expect(drvportParallelManager.getSettings(sess).timeoutSec).toBe(0);
      expect((await call('timeout 59')).kind).toBe('error');
      drvportParallelManager.releaseSession(sess);
    } finally {
      await fork.dispose();
    }
    } finally {
      if (prevDshHome === undefined) delete process.env.DSH_HOME;
      else process.env.DSH_HOME = prevDshHome;
    }
  });
});

describe('PR #3 review fixes: telemetry', () => {
  it('the real persistence script allocates shared duration proportionally, dedupes waves and keeps exact totals', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-pr3-tel-'));
    tempDirs.push(tmpDir);
    fs.mkdirSync(path.join(tmpDir, '.hm2b'), { recursive: true });
    const runId = 'R20261221T200000Z-pr3tel';

    const waveSurvey = {
      waveId: 'wave-survey-1',
      stepId: 'survey',
      mode: 'readonly',
      startedAt: '2026-12-21T12:00:00Z',
      finishedAt: '2026-12-21T12:03:00Z',
      workers: [
        { shardId: 's-multi', status: 'completed', drivers: ['gpio', 'can'], durationSec: 180 },
      ],
    };
    runPersistScript(tmpDir, runId, waveSurvey);
    runPersistScript(tmpDir, runId, waveSurvey); // duplicate waveId must be ignored

    const wavePort = {
      waveId: 'wave-port-1',
      stepId: 'driver-port',
      mode: 'scoped_write',
      startedAt: '2026-12-21T12:05:00Z',
      finishedAt: '2026-12-21T12:10:00Z',
      workers: [
        { shardId: 's-wdt', status: 'completed', drivers: ['wdt'], durationSec: 300 },
        { shardId: 's-can', status: 'blocked', drivers: ['can'], durationSec: 120, blockers: ['开发板未焊接 CAN 收发器'] },
      ],
    };
    runPersistScript(tmpDir, runId, wavePort);

    let tel = readTelemetry(tmpDir, runId);
    expect(tel.schema).toBe(TELEMETRY_SCHEMA);
    expect(tel.run_id).toBe(runId);
    expect(tel.waves).toHaveLength(2);
    expect(tel.drivers.wdt.totalSec).toBe(300);
    expect(tel.drivers.wdt.exactSec).toBe(300);
    expect(tel.drivers.wdt.sharedSec).toBe(0);
    expect(tel.drivers.gpio.totalSec).toBe(90);
    expect(tel.drivers.gpio.sharedSec).toBe(90);
    expect(tel.drivers.can.totalSec).toBe(210);
    expect(tel.drivers.can.byStep).toEqual({ survey: 90, 'driver-port': 120 });
    expect(tel.drivers.can.lastBlockers).toEqual(['开发板未焊接 CAN 收发器']);

    // Zero-second shared shard must not fabricate driver-seconds; 1s across 8 drivers sums to 1s.
    runPersistScript(tmpDir, runId, {
      waveId: 'wave-zero', stepId: 'survey', mode: 'readonly',
      startedAt: '2026-12-21T12:11:00Z', finishedAt: '2026-12-21T12:11:00Z',
      workers: [{ shardId: 's0', status: 'completed', drivers: ['z0', 'z1'], durationSec: 0 }],
    });
    runPersistScript(tmpDir, runId, {
      waveId: 'wave-short', stepId: 'survey', mode: 'readonly',
      startedAt: '2026-12-21T12:12:00Z', finishedAt: '2026-12-21T12:12:01Z',
      workers: [{ shardId: 's1', status: 'completed', drivers: ['p0', 'p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7'], durationSec: 1 }],
    });
    tel = readTelemetry(tmpDir, runId);
    expect(tel.drivers.z0.totalSec).toBe(0);
    expect(tel.drivers.z1.totalSec).toBe(0);
    const shortTotal = ['p0', 'p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7']
      .reduce((sum, d) => sum + tel.drivers[d].totalSec, 0);
    expect(shortTotal).toBeCloseTo(1, 10);
    expect(tel.drivers.p0.totalSec).toBeCloseTo(0.125, 10);
    expect(tel.drivers.p0.sharedSec).toBeCloseTo(0.125, 10);
    expect(tel.drivers.p0.exactSec).toBe(0);

    // Keep at most 30 waves.
    for (let i = 0; i < 31; i += 1) {
      runPersistScript(tmpDir, runId, {
        waveId: `wave-retain-${i}`, stepId: 'survey', mode: 'readonly',
        startedAt: '2026-12-21T12:13:00Z', finishedAt: '2026-12-21T12:13:00Z',
        workers: [{ shardId: `r${i}`, status: 'completed', drivers: [`retain${i}`], durationSec: 1 }],
      });
    }
    tel = readTelemetry(tmpDir, runId);
    expect(tel.waves).toHaveLength(30);
    expect(tel.waves.some((w: any) => w.waveId === 'wave-survey-1')).toBe(false);
    expect(tel.waves.some((w: any) => w.waveId === 'wave-retain-30')).toBe(true);
  });

  it('driver matrix rejects telemetry without the current run_id and drops corrupt/negative entries', () => {
    const steps: PipelineStepItem[] = [{ id: 'survey', title: 'survey', stage: 'analysis', status: 'done', gateStatus: 'pass' }];
    const missingRun = buildDriverMatrix(
      {
        masterData: { can: { class: 'C1', verify: 'T1' } },
        telemetry: { schema: TELEMETRY_SCHEMA, drivers: { can: { totalSec: 999 } } },
      },
      steps,
      undefined,
      { runId: 'R-current' },
    );
    expect(missingRun.drivers[0].durationSec).toBeUndefined();

    const corrupt = buildDriverMatrix(
      {
        masterData: {
          can: { class: 'C1', verify: 'T1' },
          gpio: { class: 'C1', verify: 'T1' },
        },
        telemetry: {
          schema: TELEMETRY_SCHEMA,
          run_id: 'R-current',
          drivers: {
            can: { totalSec: -5, sharedSec: 1 },
            gpio: { totalSec: 12, sharedSec: 2, byStep: { survey: 7, bad: 'x' }, lastBlockers: ['ok', 42] },
          },
        } as any,
      },
      steps,
      undefined,
      { runId: 'R-current' },
    );
    const byName = Object.fromEntries(corrupt.drivers.map((d) => [d.name, d]));
    expect(byName.can.durationSec).toBeUndefined();
    expect(byName.gpio.durationSec).toBe(12);
    expect(byName.gpio.durationApprox).toBe(true);
    expect(byName.gpio.durationByStep).toEqual({ survey: 7 });
  });

  it('queued workers aborted before they ever start are not credited with queue-wait duration', async () => {
    const tmpWs = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-pr3-queued-abort-'));
    tempDirs.push(tmpWs);
    fs.mkdirSync(path.join(tmpWs, '.hm2b'), { recursive: true });
    const sessionId = 'lead-queued-abort';
    vi.spyOn(status, 'queryRunStatus').mockResolvedValue({
      runId: 'R20261221T200001Z-abort',
      sessionId,
      stepId: 'survey',
      runStatus: 'running',
      stepStatus: 'active',
      agent: 'drvport-architect',
    });
    const manager = new DrvportParallelManager();
    const mockProvider = {
      name: 'in-process',
      continuable: true,
      inheritsParentContext: false,
      capabilities: { agentOptions: false, agentPreset: false, outputSchema: false, depthLimit: true },
    };
    const mockSubagents = {
      maxActiveSubagents: 8,
      resolveMaxDepth: () => 1,
      getProvider: (name: string) => (name === 'in-process' ? mockProvider : undefined),
      interrupt: () => {},
      startActivation: async (spec: any) => {
        const resultPromise = new Promise<any>((resolve) => {
          spec.signal?.addEventListener('abort', () => resolve({ stopReason: 'aborted', output: [] }), { once: true });
        });
        return { childId: spec.childId, name: spec.label, result: resultPromise, dispose: async () => {} };
      },
    };
    const mockCtx = { get: (name: string) => (name === 'subagents' ? mockSubagents : undefined) } as any;
    const controller = new AbortController();
    setActiveConfig({ enableParallelSubagents: true });
    const wavePromise = manager.runWave({
      ctx: mockCtx,
      parentAgent: { id: sessionId } as any,
      target: { mode: 'local', linuxWorkdir: tmpWs, hostWorkspaceDir: tmpWs, source: 'local' },
      signal: controller.signal,
      plan: {
        stepId: 'survey',
        mode: 'readonly',
        maxConcurrency: 1,
        shards: [
          { shardId: 's1', task: 'one', drivers: ['gpio'] },
          { shardId: 's2', task: 'two', drivers: ['can'] },
          { shardId: 's3', task: 'three', drivers: ['wdt'] },
        ],
      },
    });
    await new Promise((r) => setTimeout(r, 1050));
    controller.abort();
    const res = await wavePromise;
    setActiveConfig();
    const byShard = Object.fromEntries(res.workers.map((w) => [w.shardId, w]));
    expect(byShard.s2.durationSec).toBe(0);
    expect(byShard.s3.durationSec).toBe(0);
    expect(byShard.s1.durationSec).toBeGreaterThanOrEqual(1);
    expect(res.aborted).toBe(3);

    // The production persist path (persistWaveTelemetry -> PERSIST_TELEMETRY_SCRIPT)
    // ran through the local target and wrote the same zero-duration facts to disk.
    const persisted = readTelemetry(tmpWs, 'R20261221T200001Z-abort');
    expect(persisted.drivers.gpio.totalSec).toBeGreaterThanOrEqual(1);
    expect(persisted.drivers.can.totalSec).toBe(0);
    expect(persisted.drivers.wdt.totalSec).toBe(0);
  }, 15_000);
});

describe('PR #3 review fixes: final-state / SKIP semantics', () => {
  const steps = [doneStep('driver-port'), doneStep('build'), doneStep('closeout')];

  it('does not treat batch-not-reached SKIP as limited skip, and keeps T2/C0 terminal PASS out of 上板 PASS', () => {
    const probe = {
      masterData: {
        can: { class: 'C1', verify: 'T1' },
        spi: { class: 'C2', verify: 'T1' },
        uart: { class: 'C1', verify: 'T2' },
        dma: { class: 'C0', verify: 'T2' },
        wdt: { class: 'C1', verify: 'T1' },
        bad: { class: 'C1', verify: 'T1' },
        invalidpass: { class: 'C1', verify: 'T1' },
        noreason: { class: 'C1', verify: 'T1' },
        badpurity: { class: 'C1', verify: 'T1' },
      },
      finalStates: [
        { driver: 'can', verdict: 'SKIP', statusBasis: 'env_limited_recorded', reason: '开发板未焊接 CAN 收发器', purity: 'PASS' },
        { driver: 'spi', verdict: 'SKIP', statusBasis: 'env_limited_recorded', reason: '批次未到（C2 计划，见 GOAL 批次表）', purity: 'pending' },
        { driver: 'uart', verdict: 'PASS', statusBasis: 't2_build_only', purity: 'PASS' },
        { driver: 'dma', verdict: 'PASS', statusBasis: 'c0_absorb_no_axis', purity: 'PASS' },
        { driver: 'wdt', verdict: 'PASS', statusBasis: 'board_ab_pass', purity: 'PASS' },
        { driver: 'bad', verdict: 'SKIP', statusBasis: 'NOT_A_BASIS', reason: '非法口径', purity: 'PASS' },
        { driver: 'invalidpass', verdict: 'PASS', statusBasis: 't2_build_only', purity: 'pending' },
        { driver: 'noreason', verdict: 'SKIP', statusBasis: 'env_limited_recorded', reason: '', purity: 'PASS' },
        { driver: 'badpurity', verdict: 'SKIP', statusBasis: 'env_limited_recorded', reason: '非法 purity', purity: 'FAIL' },
      ],
    };
    const dm = buildDriverMatrix(probe, steps, undefined, { runId: 'R-final' });
    const byName = Object.fromEntries(dm.drivers.map((d) => [d.name, d]));

    expect(byName.can.stage).toBe('skipped');
    expect(byName.can.skipReason).toBe('开发板未焊接 CAN 收发器');
    expect(byName.can.statusBasisLabel).toBe('硬件/环境受限已留痕');
    expect(byName.spi.stage).toBe('pending');
    expect(byName.spi.skipReason).toBeUndefined();
    expect(byName.spi.note).toContain('终态表：批次未到');
    expect(byName.uart.stage).toBe('terminal_pass');
    expect(byName.uart.statusBasisLabel).toBe('T2 仅构建与 HAL 审查');
    expect(byName.dma.stage).toBe('terminal_pass');
    expect(byName.dma.statusBasisLabel).toBe('C0 收编零改写');
    expect(byName.wdt.stage).toBe('verified');
    expect(byName.bad.stage).toBe('pending');
    expect(byName.invalidpass.stage).toBe('pending');
    expect(byName.noreason.stage).toBe('pending');
    expect(byName.badpurity.stage).toBe('pending');
    expect(dm.verified).toBe(1);
    expect(dm.terminalPass).toBe(2);
    expect(dm.skipped).toBe(1);
    expect(dm.pending).toBe(5);
    expect(dm.blocked).toBe(0);

    // Without a strictly completed closeout, no final-state row may be applied.
    const early = buildDriverMatrix(probe, [doneStep('driver-port')], undefined, { runId: 'R-final' });
    const earlyByName = Object.fromEntries(early.drivers.map((d) => [d.name, d]));
    expect(early.skipped).toBe(0);
    expect(early.terminalPass).toBe(0);
    expect(early.verified).toBe(0);
    expect(earlyByName.can.stage).toBe('pending');
  });

  it('annotates a validated SKIP that conflicts with current purity/board failure evidence instead of swallowing it silently', () => {
    const probe = {
      masterData: { can: { class: 'C1', verify: 'T1' } },
      stepFacts: {
        'green-compare': {
          equivalence: [{ driver: 'can', scenario: 'reset', l1: 'fail', l2: 'fail', l3: 'fail' }],
        },
        'driver-port': {
          purity: [{ driver: 'can', verdict: 'fail' }],
        },
      },
      finalStates: [
        { driver: 'can', verdict: 'SKIP', statusBasis: 'env_limited_recorded', reason: '开发板未焊接 CAN 收发器', purity: 'PASS' },
      ],
    };
    const dm = buildDriverMatrix(
      probe,
      [doneStep('driver-port'), doneStep('green-compare'), doneStep('closeout')],
      undefined,
      { runId: 'R-conflict' },
    );
    const can = dm.drivers.find((d) => d.name === 'can')!;
    expect(can.stage).toBe('skipped');
    expect(can.skipReason).toContain('开发板未焊接 CAN 收发器');
    expect(can.skipReason).toContain('注意：当前仍有');
    expect(can.skipReason).toContain('板上失败');
    expect(can.skipReason).toContain('纯度失败');
  });

  it('a historically rejected closeout event never flips a completed step gate back to fail', () => {
    expect(deriveStepGateStatus({ status: 'done', rejectedThisStep: true })).toBe('pass');
    expect(deriveStepGateStatus({ status: 'done', rejectedThisStep: false })).toBe('pass');
    expect(deriveStepGateStatus({ status: 'active', rejectedThisStep: true })).toBe('fail');
    expect(deriveStepGateStatus({ status: 'pending', rejectedThisStep: true })).toBe('fail');
    expect(deriveStepGateStatus({ status: 'skipped', rejectedThisStep: true })).toBe('na');
    expect(deriveStepGateStatus({ status: 'done', rejectedThisStep: true, gate: { passed: false } })).toBe('fail');
    expect(deriveStepGateStatus({ status: 'active', rejectedThisStep: false, gate: { passed: true } })).toBe('pass');
  });
});

describe('PR #3 review fixes: snapshot final-state trust model', () => {
  it('ignores fresh final-state files without archived closeout evidence and applies contract-shaped tables once closeout is done', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-pr3-final-'));
    tempDirs.push(tmpDir);
    expect(installDrvportPack(tmpDir).ok).toBe(true);

    const runId = 'R20261221T200100Z-pr3fin';
    const sessionId = 'sess-pr3-final';
    const nowIso = new Date().toISOString();
    const runDir = path.join(tmpDir, '.hm2b', 'runs', runId);
    fs.mkdirSync(runDir, { recursive: true });
    fs.writeFileSync(
      path.join(tmpDir, '.hm2b', 'latest.json'),
      JSON.stringify({ schema: 'hm2b.latest/v1', active_run_id: runId, runs: { [sessionId]: { active_run_id: runId } } }),
    );
    const baseState = {
      schema: 'hm2b.state/v2',
      run_id: runId,
      session_id: sessionId,
      platform: 'd21x',
      status: 'running',
      workflow_id: 'atomic-drvport',
      workflow_engine: null,
      engine: 'hm2b',
      engine_version: '0.3.0',
      interaction_mode: 'cli',
      started_at: nowIso,
      created_at: nowIso,
      updated_at: nowIso,
      completed_at: null,
      user_input: 'd21x',
      pause_reason_code: null,
      pause_note: null,
      baseline_run_id: null,
      target_drivers: ['can', 'spi', 'uart', 'dma', 'wdt'],
      platform_sha256: null,
      current_step_id: 'closeout',
      stages: [],
      steps: [
        { id: 'driver-port', name: 'driver-port', stage_id: 'migration', skill: null, status: 'completed', retry_count: 0, review_retry_count: 0 },
        { id: 'build', name: 'build', stage_id: 'validation', skill: null, status: 'completed', retry_count: 0, review_retry_count: 0 },
        { id: 'closeout', name: 'closeout', stage_id: 'validation', skill: null, status: 'active', retry_count: 0, review_retry_count: 0 },
      ],
    };
    const statePath = path.join(runDir, 'state.json');
    fs.writeFileSync(statePath, JSON.stringify(baseState));
    // Contract-shaped final state: NO top-level run_id; rows carry purity/status_basis/reason.
    fs.writeFileSync(
      path.join(tmpDir, '.drvport', 'native-final-state.json'),
      JSON.stringify({
        drivers: [
          { driver: 'can', purity: 'PASS', layer: 'T1', equivalence: 'PASS', verdict: 'SKIP', status_basis: 'env_limited_recorded', reason: '开发板未焊接 CAN 收发器', evidence: ['logs/diag-can.txt'] },
          { driver: 'spi', purity: 'pending', layer: 'T1', equivalence: 'N/A(批次未到 C2)', verdict: 'SKIP', status_basis: 'env_limited_recorded', reason: '批次未到（C2 计划，见 GOAL 批次表）', evidence: ['.drvport/native-inventory.json'] },
          { driver: 'uart', purity: 'PASS', layer: 'T2', equivalence: 'PASS', verdict: 'PASS', status_basis: 't2_build_only', evidence: ['logs/t2.txt'] },
          { driver: 'dma', purity: 'PASS', layer: 'T2', equivalence: 'PASS', verdict: 'PASS', status_basis: 'c0_absorb_no_axis', evidence: ['logs/c0.txt'] },
          { driver: 'wdt', purity: 'PASS', layer: 'T1', equivalence: 'PASS', verdict: 'PASS', status_basis: 'board_ab_pass', evidence_contains: 'test_wdt', evidence: ['logs/wdt.txt'] },
        ],
      }),
    );

    const { ctx } = createTestHost(tmpDir);
    const fork = ctx.plugin(plugin, { projectDir: tmpDir, enableWslBridge: false });
    await new Promise((r) => setImmediate(r));
    try {
      // 1) closeout is still active and there is no archived closeout evidence:
      //    even a brand-new mtime must NOT turn the SKIP row into a limited skip.
      let snap = await collectDashboardSnapshot(ctx, sessionId);
      let dm = snap.driverMatrix!;
      expect(dm.skipped).toBe(0);
      expect(dm.terminalPass).toBe(0);
      expect(dm.verified).toBe(0);
      expect(dm.drivers.find((d) => d.name === 'can')!.stage).toBe('pending');

      // 2) closeout completed + archived evidence references the table: apply it strictly.
      fs.writeFileSync(statePath, JSON.stringify({
        ...baseState,
        steps: baseState.steps.map((s) => (s.id === 'closeout' ? { ...s, status: 'completed' } : s)),
      }));
      const evDir = path.join(runDir, 'evidence');
      fs.mkdirSync(evDir, { recursive: true });
      fs.writeFileSync(
        path.join(evDir, 'closeout.json'),
        JSON.stringify({
          schema: 'hm2b.evidence/v2',
          step: 'closeout',
          run_id: runId,
          platform: 'd21x',
          facts: { final_state: '.drvport/native-final-state.json' },
        }),
      );
      // A historical gate rejection must not reclassify the completed closeout step as failed.
      fs.writeFileSync(
        path.join(runDir, 'events.jsonl'),
        `${JSON.stringify({ kind: 'gate', event: 'rejected', step: { id: 'closeout' }, message: 'first closeout attempt rejected (repro)', time: nowIso })}\n`,
      );

      snap = await collectDashboardSnapshot(ctx, sessionId, undefined, { forceRefresh: true });
      dm = snap.driverMatrix!;
      const byName = Object.fromEntries(dm.drivers.map((d) => [d.name, d]));
      expect(snap.drvport.lastRejection?.stepId).toBe('closeout');
      expect(snap.drvport.steps.find((s) => s.id === 'closeout')?.gateStatus).toBe('pass');
      expect(byName.can.stage).toBe('skipped');
      expect(byName.can.skipReason).toBe('开发板未焊接 CAN 收发器');
      expect(byName.spi.stage).toBe('pending');
      expect(byName.uart.stage).toBe('terminal_pass');
      expect(byName.dma.stage).toBe('terminal_pass');
      expect(byName.wdt.stage).toBe('verified');
      expect(dm.verified).toBe(1);
      expect(dm.terminalPass).toBe(2);
      expect(dm.skipped).toBe(1);
      expect(dm.pending).toBe(38 - 1 - 2 - 1);
      expect(dm.blocked).toBe(0);
    } finally {
      await fork.dispose();
    }
  }, 40_000);
});
