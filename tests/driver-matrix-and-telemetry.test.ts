import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Context } from '@deepseek-ai/cordis';
import * as plugin from '../src/index.js';
import { installDrvportPack } from '../src/drvport/installer.js';
import { buildDriverMatrix } from '../src/panel/driver-matrix.js';
import { collectDashboardSnapshot } from '../src/panel/snapshot.js';
import {
  clampTimeoutSec,
  DEFAULT_TIMEOUT_SEC,
  DrvportParallelManager,
  drvportParallelManager,
  mergeWaveIntoTelemetry,
  TELEMETRY_SCHEMA,
  validateParallelPlan,
} from '../src/drvport/parallel.js';
import { isParallelControlRequest } from '../src/panel/types.js';
import { buildInlineParallelTriggerHint, createWslFsTool } from '../src/wsl/tools.js';
import { parseSubcommandBatch, tokenizeCommandLine } from '../src/dsh/command-helpers.js';
import { loadWslBindings } from '../src/wsl/target.js';
import type { ParallelPanelState, PipelineStepItem } from '../src/panel/types.js';

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore cleanup errors on Windows
    }
  }
});

function createCommandTestHost(cwd: string) {
  const ctx = new Context();
  const registeredCommands = new Map<string, any>();
  const receipts: Array<{ sessionId: string; commandName: string; result: any }> = [];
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
  return { ctx, registeredCommands, receipts };
}

describe('PR #2 Review Regressions: 38-driver matrix, telemetry, parallel hints, and command safety', () => {
  it('P1-1: collectDashboardSnapshot reads archived hm2b.evidence/v2 files, validates envelopes, and finds depth-6 native files', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-snap-ev-'));
    tempDirs.push(tmpDir);

    // Install verbatim 611-file pack (gives real .drvport/platforms/d21x.json with 38 drivers)
    const installed = installDrvportPack(tmpDir);
    expect(installed.ok).toBe(true);

    const runId = 'R20261221T100000Z-abc123';
    const sessionId = 'sess-archive-1';
    const nowIso = new Date().toISOString();

    fs.writeFileSync(
      path.join(tmpDir, '.hm2b', 'latest.json'),
      JSON.stringify({
        schema: 'hm2b.latest/v1',
        active_run_id: runId,
        runs: { [sessionId]: { active_run_id: runId } },
      }),
    );

    const runDir = path.join(tmpDir, '.hm2b', 'runs', runId);
    const evDir = path.join(runDir, 'evidence');
    fs.mkdirSync(evDir, { recursive: true });

    // Real hm2b 0.3.0 state.json (steps carry status ONLY — evidence is archived under runs/<runId>/evidence/<step>.json)
    fs.writeFileSync(
      path.join(runDir, 'state.json'),
      JSON.stringify({
        schema: 'hm2b.state/v2',
        run_id: runId,
        session_id: sessionId,
        platform: 'd21x',
        status: 'running',
        created_at: nowIso,
        current_step_id: 'diagnose',
        steps: [
          { id: 'fetch', name: 'fetch', status: 'done' },
          { id: 'survey', name: 'survey', status: 'done' },
          { id: 'osapi-scan', name: 'osapi-scan', status: 'done' },
          { id: 'osapi-map', name: 'osapi-map', status: 'done' },
          { id: 'driver-port', name: 'driver-port', status: 'done' },
          { id: 'build', name: 'build', status: 'done' },
          { id: 'green-compare', name: 'green-compare', status: 'done' },
          { id: 'diagnose', name: 'diagnose', status: 'active' },
        ],
      }),
    );

    // Valid archived hm2b.evidence/v2 for driver-port (wdt purity pass) & green-compare (wdt L1/L2/L3 pass)
    fs.writeFileSync(
      path.join(evDir, 'driver-port.json'),
      JSON.stringify({
        schema: 'hm2b.evidence/v2',
        step: 'driver-port',
        run_id: runId,
        platform: 'd21x',
        facts: {
          native_files: [{ path: 'code/sdk/bsp/artinchip/drv/wdt/drv_wdt_native.c', kind: 'native-c' }],
          purity: [{ obj: 'drv_wdt_native.o', driver: 'wdt', verdict: 'pass' }],
          hal_seq: [{ driver: 'wdt', verdict: 'pass' }],
        },
      }),
    );
    fs.writeFileSync(
      path.join(evDir, 'green-compare.json'),
      JSON.stringify({
        schema: 'hm2b.evidence/v2',
        step: 'green-compare',
        run_id: runId,
        platform: 'd21x',
        facts: {
          all_pass: true,
          equivalence: [{ driver: 'wdt', scenario: 'reset', l1: 'pass', l2: 'pass', l3: 'pass' }],
        },
      }),
    );

    // Depth-6 native file (parent depth 6: code/sdk/bsp/artinchip/drv/gpio/drv_gpio_native.c)
    const deepDir = path.join(tmpDir, 'code', 'sdk', 'bsp', 'artinchip', 'drv', 'gpio');
    fs.mkdirSync(deepDir, { recursive: true });
    fs.writeFileSync(path.join(deepDir, 'drv_gpio_native.c'), '// in progress\n');

    // Stale workspace halseq file (older than run created_at) must be ignored
    const halDir = path.join(tmpDir, 'logs', 'halseq');
    fs.mkdirSync(halDir, { recursive: true });
    const staleHal = path.join(halDir, 'dma.json');
    fs.writeFileSync(staleHal, JSON.stringify({ verdict: 'pass' }));
    const oldTime = new Date(Date.now() - 3600_000);
    fs.utimesSync(staleHal, oldTime, oldTime);

    const { ctx } = createCommandTestHost(tmpDir);
    const fork = ctx.plugin(plugin, { projectDir: tmpDir, enableWslBridge: false });
    await new Promise((r) => setImmediate(r));

    const snap = await collectDashboardSnapshot(ctx, sessionId);
    const dm = snap.driverMatrix!;
    expect(dm.total).toBe(38);
    expect(dm.verified).toBe(1);

    const byName = Object.fromEntries(dm.drivers.map((d) => [d.name, d]));
    expect(byName.wdt.stage).toBe('verified');
    expect(byName.wdt.purityPass).toBe(true);
    expect(byName.wdt.boardPass).toBe(true);
    // Deep depth-6 native file discovered -> gpio is `rewrite` (NOT `built`, because gpio has no purityPass/build evidence!)
    expect(byName.gpio.stage).toBe('rewrite');
    expect(byName.gpio.nativeFiles).toContain('code/sdk/bsp/artinchip/drv/gpio/drv_gpio_native.c');
    // Stale pre-run halseq file ignored
    expect(byName.dma.halSeqPass).toBeUndefined();
    expect(byName.dma.stage).toBe('map');

    await fork.dispose();
  }, 30_000);

  it('P1-2: separates HAL seq, purity, and build strictly; skipped steps never falsely mark drivers passed/built', () => {
    const stepsWithSkips: PipelineStepItem[] = [
      { id: 'osapi-scan', title: 'osapi-scan', stage: 'analysis', status: 'skipped', gateStatus: 'na' },
      { id: 'osapi-map', title: 'osapi-map', stage: 'analysis', status: 'skipped', gateStatus: 'na' },
      { id: 'driver-port', title: 'driver-port', stage: 'migration', status: 'active', gateStatus: 'pending' },
      { id: 'build', title: 'build', stage: 'validation', status: 'skipped', gateStatus: 'na' },
    ];

    const dm = buildDriverMatrix(
      {
        masterData: {
          dma: { class: 'C0', verify: 'T2' },
          efuse: { class: 'C0', verify: 'T2' },
          gpio: { class: 'C1', verify: 'T1' },
        },
        halseq: { dma: 'pass' }, // ONLY HAL seq pass, NO purity pass!
        nativeFilesByDriver: {
          dma: ['bsp/artinchip/drv/dma/drv_dma_native.c'],
          gpio: ['bsp/artinchip/drv/gpio/drv_gpio_native.c'],
        },
      },
      stepsWithSkips,
    );

    const byName = Object.fromEntries(dm.drivers.map((d) => [d.name, d]));
    // `dma` has HAL seq pass only -> MUST stay `rewrite` with note, NEVER `verify_static` or `built`!
    expect(byName.dma.stage).toBe('rewrite');
    expect(byName.dma.halSeqPass).toBe(true);
    expect(byName.dma.purityPass).toBeUndefined();
    expect(byName.dma.note).toContain('HAL 序列✓');
    // `gpio` has native file + skipped `build` -> MUST stay `rewrite`, NEVER `built`!
    expect(byName.gpio.stage).toBe('rewrite');
    // `efuse` with skipped osapi-scan/osapi-map -> MUST stay `pending`!
    expect(byName.efuse.stage).toBe('pending');
  });

  it('P2-3: buildInlineParallelTriggerHint matches real hm2b 0.3.0 run/submit/resume JSON and plain outputs', () => {
    const sess = 'sess-hint-v2';
    drvportParallelManager.updateSettings(sess, { enabled: true, maxConcurrency: 4 });

    // Real hm2b 0.3.0 `resume --json` output shape
    const resumeJson = JSON.stringify({
      ok: true,
      command: 'resume',
      run_id: 'R20261221T083735Z-f732d5',
      step: { id: 'driver-port', name: '驱动迁移', status: 'active' },
      data: { status: 'running', current_step_id: 'driver-port', completed_at: null },
    });
    const h1 = buildInlineParallelTriggerHint('node .hm2b/bin/hm2b.js resume --json', resumeJson, sess);
    expect(h1).toContain('step_id="driver-port"');
    expect(h1).toContain('mode="scoped_write"');
    expect(h1).toContain('tasks/migrate-driver-port.md');

    // Real hm2b 0.3.0 `resume` plain text output shape: `run/<id> running step/<step>`
    const h2 = buildInlineParallelTriggerHint(
      'node .hm2b/bin/hm2b.js resume --session-id s1',
      'run/R20261221T083735Z-f732d5 running step/driver-port\n',
      sess,
    );
    expect(h2).toContain('step_id="driver-port"');
    expect(h2).toContain('mode="scoped_write"');

    // Real hm2b 0.3.0 `submit --json` output shape (`data.next_step.id`)
    const submitJson = JSON.stringify({
      ok: true,
      data: { status: 'running', current_step_id: 'survey', next_step: { id: 'survey', name: '驱动盘点' } },
    });
    const h3 = buildInlineParallelTriggerHint('node .hm2b/bin/hm2b.js submit --step baseline-build --json', submitJson, sess);
    expect(h3).toContain('step_id="survey"');
    expect(h3).toContain('mode="readonly"');

    // Serial step stays silent
    expect(
      buildInlineParallelTriggerHint(
        'node .hm2b/bin/hm2b.js resume',
        'run/R20261221T083735Z-f732d5 running step/fetch\n',
        sess,
      ),
    ).toBeNull();

    // Disabled parallel mode stays silent
    drvportParallelManager.updateSettings(sess, { enabled: false });
    expect(buildInlineParallelTriggerHint('node .hm2b/bin/hm2b.js resume --json', resumeJson, sess)).toBeNull();
    drvportParallelManager.releaseSession(sess);
  });

  it('P2-4: failed oh_wsl_fs edit does not mark file edited or advance sibling drivers; stale wave does not overwrite PASS', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-worker-fail-'));
    tempDirs.push(tmpDir);
    fs.mkdirSync(path.join(tmpDir, 'bsp', 'artinchip', 'drv', 'uart'), { recursive: true });
    fs.mkdirSync(path.join(tmpDir, 'bsp', 'artinchip', 'drv', 'dma'), { recursive: true });

    const childId = 'child-edit-fail-1';
    const parentId = 'parent-edit-fail-1';
    const target = { mode: 'local' as const, linuxWorkdir: tmpDir, hostWorkspaceDir: tmpDir, source: 'local' as const };
    const fakeWorker: any = {
      waveId: 'wave-edit-test',
      parentSessionId: parentId,
      stepId: 'driver-port',
      mode: 'scoped_write',
      shardId: 'shard-mixed',
      label: 'driver-port:shard-mixed',
      drivers: ['uart', 'dma'],
      writePaths: ['bsp/artinchip/drv/uart', 'bsp/artinchip/drv/dma'],
      target,
      childSessionId: childId,
      status: 'running',
      phase: 'reading',
      startedAt: Date.now() - 2000,
      toolCalls: 0,
      editedFiles: new Set<string>(),
      activities: [],
      lastTelemetryEmitAt: 0,
      guardDenials: 0,
      changedFiles: [],
      blockers: [],
      warnings: [],
      abortController: new AbortController(),
    };
    (drvportParallelManager as any).activeByChildId.set(childId, fakeWorker);
    (drvportParallelManager as any).wavesByParent.set(parentId, [
      {
        waveId: 'wave-edit-test',
        runId: 'R-CUR',
        parentSessionId: parentId,
        stepId: 'driver-port',
        mode: 'scoped_write',
        startedAt: Date.now() - 2000,
        concurrency: 1,
        workers: [fakeWorker],
        auditWarnings: [],
      },
    ]);

    try {
      // Simulate pre-execute guard followed by real oh_wsl_fs edit on a missing file
      const fsTool = createWslFsTool(tmpDir);
      const editArgs = {
        op: 'edit' as const,
        file_path: 'bsp/artinchip/drv/uart/missing_uart.c',
        old_string: 'foo',
        new_string: 'bar',
      };
      expect(drvportParallelManager.guardWorkerToolCall(childId, 'oh_wsl_fs', editArgs).blocked).toBe(false);
      const failRes = await fsTool.execute(editArgs, { sessionID: childId } as never);
      expect(failRes.content).toContain('File not found');

      // Failed edit MUST NOT record editedFiles or advance either driver to rewrite!
      let panelState = drvportParallelManager.getPanelState({} as never, parentId);
      expect(panelState.activeWave?.workers[0].editedFiles).toBeUndefined();
      expect(panelState.activeWave?.workers[0].phase).toBe('reading');

      let dm = buildDriverMatrix(
        { masterData: { uart: { class: 'C3', verify: 'T1' }, dma: { class: 'C0', verify: 'T2' } } },
        [{ id: 'driver-port', title: 'driver-port', stage: 'migration', status: 'active' }],
        panelState,
        { runId: 'R-CUR', currentStepId: 'driver-port' },
      );
      expect(Object.fromEntries(dm.drivers.map((d) => [d.name, d.stage]))).toEqual({
        dma: 'pending',
        uart: 'pending',
      });

      // Now perform a REAL successful write to uart ONLY -> only uart moves to rewrite, sibling dma stays pending!
      const writeArgs = {
        op: 'write' as const,
        file_path: 'bsp/artinchip/drv/uart/drv_uart_native.c',
        content: '// uart native\n',
      };
      expect(drvportParallelManager.guardWorkerToolCall(childId, 'oh_wsl_fs', writeArgs).blocked).toBe(false);
      const okRes = await fsTool.execute(writeArgs, { sessionID: childId } as never);
      expect(okRes.content).toContain('已写入');

      panelState = drvportParallelManager.getPanelState({} as never, parentId);
      expect(panelState.activeWave?.workers[0].editedFiles).toEqual(['bsp/artinchip/drv/uart/drv_uart_native.c']);
      expect(panelState.activeWave?.workers[0].phase).toBe('rewriting');

      dm = buildDriverMatrix(
        { masterData: { uart: { class: 'C3', verify: 'T1' }, dma: { class: 'C0', verify: 'T2' } } },
        [{ id: 'driver-port', title: 'driver-port', stage: 'migration', status: 'active' }],
        panelState,
        { runId: 'R-CUR', currentStepId: 'driver-port' },
      );
      expect(Object.fromEntries(dm.drivers.map((d) => [d.name, d.stage]))).toEqual({
        dma: 'pending',
        uart: 'rewrite',
      });

      // A finished failed wave from an earlier step (`survey`) must NOT overwrite a later verified driver!
      const staleParallel: ParallelPanelState = {
        enabled: true,
        maxConcurrency: 4,
        effectiveMaxConcurrency: 4,
        hostMaxConcurrency: 4,
        timeoutSec: 600,
        subagentsAvailable: true,
        activeWorkers: 0,
        recentWaves: [
          {
            waveId: 'wave-old-survey',
            runId: 'R-CUR',
            stepId: 'survey',
            mode: 'readonly',
            concurrency: 2,
            startedAt: new Date().toISOString(),
            finishedAt: new Date().toISOString(),
            active: false,
            total: 1,
            running: 0,
            completed: 0,
            blocked: 0,
            failed: 1,
            aborted: 0,
            totalGuardDenials: 0,
            auditWarnings: [],
            workers: [
              {
                shardId: 'shard-survey',
                label: 'survey:wdt',
                status: 'failed',
                drivers: ['wdt'],
                writePaths: [],
                elapsedSec: 5,
                guardDenials: 0,
              },
            ],
          },
        ],
      };
      const dmLater = buildDriverMatrix(
        {
          masterData: { wdt: { class: 'C2', verify: 'T1' } },
          stepFacts: {
            'green-compare': {
              equivalence: [{ driver: 'wdt', scenario: 'reset', l1: 'pass', l2: 'pass', l3: 'pass' }],
            },
          },
        },
        [{ id: 'green-compare', title: 'green-compare', stage: 'validation', status: 'done', gateStatus: 'pass' }],
        staleParallel,
        { runId: 'R-CUR', currentStepId: 'closeout' },
      );
      expect(dmLater.drivers[0].stage).toBe('verified');
      expect(dmLater.drivers[0].activeShardId).toBeUndefined();
    } finally {
      (drvportParallelManager as any).activeByChildId.delete(childId);
      (drvportParallelManager as any).wavesByParent.delete(parentId);
    }
  });

  it('P2-5 & Item 8: aborts multi-line /hm2b-wsl & /hm2b-parallel without side effects and parses quoted paths', async () => {
    // Quote-aware tokenizer preserves spaces and rejects unclosed quotes
    expect(tokenizeCommandLine('set Ubuntu-24.04 "/home/user/my work"')).toEqual({
      ok: true,
      tokens: ['set', 'Ubuntu-24.04', '/home/user/my work'],
    });
    expect(tokenizeCommandLine('set Ubuntu-24.04 "/home/unclosed').ok).toBe(false);
    expect(
      parseSubcommandBatch('hm2b-wsl', 'set Ubuntu-24.04 "/home/a b" # bind dir\n/hm2b-wsl status'),
    ).toEqual([
      ['set', 'Ubuntu-24.04', '/home/a b'],
      ['status'],
    ]);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-batch-abort-'));
    const isolatedHome = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-home-iso-'));
    tempDirs.push(tmpDir, isolatedHome);
    const prevDshHome = process.env.DSH_HOME;
    process.env.DSH_HOME = isolatedHome;
    try {
      const { ctx, registeredCommands } = createCommandTestHost(tmpDir);
      const fork = ctx.plugin(plugin, { projectDir: tmpDir, enableWslBridge: false });
      await new Promise((r) => setImmediate(r));

      const wslCmd = registeredCommands.get('hm2b-wsl')!;
      const parCmd = registeredCommands.get('hm2b-parallel')!;
      const lookupBinding = () => {
        const key = process.platform === 'win32' ? path.resolve(tmpDir).toLowerCase() : path.resolve(tmpDir);
        return loadWslBindings()[key] ?? null;
      };

      // 1. Pre-aborted signal MUST NOT execute `set` or persist binding
      const ac = new AbortController();
      ac.abort();
      const res1 = await wslCmd.handler({
        commandId: 'c1',
        agent: { id: 'sess-abort' },
        rawInput: 'status\n/hm2b-wsl set Ubuntu-24.04 "/home/should-not-save"',
        attachments: [],
        signal: ac.signal,
      });
      expect(res1.kind).toBe('error');
      expect(lookupBinding()).toBeNull();

      // 2. Pre-aborted /hm2b-parallel MUST NOT toggle enabled=false
      drvportParallelManager.updateSettings('sess-abort', { enabled: true });
      const res2 = await parCmd.handler({
        commandId: 'c2',
        agent: { id: 'sess-abort' },
        rawInput: 'status\n/hm2b-parallel off',
        attachments: [],
        signal: ac.signal,
      });
      expect(res2.kind).toBe('error');
      expect(drvportParallelManager.getSettings('sess-abort').enabled).toBe(true);

      // 3. Valid quoted path with spaces is preserved intact
      const res3 = await wslCmd.handler({
        commandId: 'c3',
        agent: { id: 'sess-quote' },
        rawInput: 'set Ubuntu-24.04 "/home/a b"',
        attachments: [],
        signal: new AbortController().signal,
      });
      expect(res3.kind).toBe('success');
      expect(lookupBinding()?.linuxWorkdir).toBe('/home/a b');

      drvportParallelManager.releaseSession('sess-abort');
      drvportParallelManager.releaseSession('sess-quote');
      await fork.dispose();
    } finally {
      if (prevDshHome === undefined) delete process.env.DSH_HOME;
      else process.env.DSH_HOME = prevDshHome;
    }
  });

  it('Item 6: validateParallelPlan rejects cross-batch C0-C3 mixing in scoped_write waves', () => {
    const classes = { dma: 'C0', efuse: 'C0', uart: 'C3' };

    const mixed = validateParallelPlan(
      {
        stepId: 'driver-port',
        mode: 'scoped_write',
        shards: [
          { shardId: 's1', task: 'port dma', drivers: ['dma'], writePaths: ['bsp/artinchip/drv/dma'] },
          { shardId: 's2', task: 'port uart', drivers: ['uart'], writePaths: ['bsp/artinchip/drv/uart'] },
        ],
      },
      undefined,
      classes,
    );
    expect(mixed.ok).toBe(false);
    expect(mixed.errors.join('\n')).toContain('跨批次混派');

    const sameBatch = validateParallelPlan(
      {
        stepId: 'driver-port',
        mode: 'scoped_write',
        shards: [
          { shardId: 's1', task: 'port dma', drivers: ['dma'], writePaths: ['bsp/artinchip/drv/dma'] },
          { shardId: 's2', task: 'port efuse', drivers: ['efuse'], writePaths: ['bsp/artinchip/drv/efuse'] },
        ],
      },
      undefined,
      classes,
    );
    expect(sameBatch.ok).toBe(true);
  });

  it('Item 7: /hm2b-status defaults to current sessionId for multi-session isolation and preserves --json output', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-status-iso-'));
    tempDirs.push(tmpDir);
    const installed = installDrvportPack(tmpDir);
    expect(installed.ok).toBe(true);

    // Seed an active run belonging ONLY to session-B
    const runId = 'R20261221T110000Z-sessb';
    fs.writeFileSync(
      path.join(tmpDir, '.hm2b', 'latest.json'),
      JSON.stringify({
        schema: 'hm2b.latest/v1',
        active_run_id: runId,
        latest_run_id: runId,
        runs: {
          'session-B': {
            active_run_id: runId,
            latest_run_id: runId,
            platform: 'd21x',
            platform_sha256: null,
          },
        },
      }),
    );
    const runDir = path.join(tmpDir, '.hm2b', 'runs', runId);
    fs.mkdirSync(runDir, { recursive: true });
    fs.writeFileSync(
      path.join(runDir, 'state.json'),
      JSON.stringify({
        schema: 'hm2b.state/v2',
        run_id: runId,
        session_id: 'session-B',
        workflow_id: 'atomic-drvport',
        workflow_engine: null,
        engine: 'hm2b',
        engine_version: '0.3.0',
        interaction_mode: 'cli',
        started_at: '2026-12-21T11:00:00Z',
        updated_at: '2026-12-21T11:01:00Z',
        completed_at: null,
        user_input: 'd21x https://example.com/v https://example.com/t',
        pause_reason_code: null,
        pause_note: null,
        baseline_run_id: null,
        target_drivers: null,
        platform: 'd21x',
        platform_sha256: null,
        status: 'running',
        current_step_id: 'fetch',
        stages: [
          { id: 'analysis', name: 'Analysis', status: 'active', started_at: null, completed_at: null, trace_started_at: null, trace_completed_at: null },
        ],
        steps: [
          { id: 'fetch', name: '源码拉取', stage_id: 'analysis', skill: null, status: 'active', retry_count: 0, review_retry_count: 0 },
        ],
      }),
    );

    const { ctx, registeredCommands } = createCommandTestHost(tmpDir);
    const fork = ctx.plugin(plugin, { projectDir: tmpDir, enableWslBridge: false });
    await new Promise((r) => setImmediate(r));

    const statusCmd = registeredCommands.get('hm2b-status')!;

    // Session A requesting `--json` MUST NOT leak Session B's run AND must return valid JSON
    const resA = await statusCmd.handler({
      commandId: 'st-a',
      agent: { id: 'session-A' },
      rawInput: '--json',
      attachments: [],
      signal: new AbortController().signal,
    });
    expect(resA.text).not.toContain(runId);
    const parsedA = JSON.parse(resA.text!);
    expect(parsedA.ok).toBe(false);

    // Session A explicitly passing `--session-id session-B --json` CAN inspect Session B's run as valid JSON
    const resOverride = await statusCmd.handler({
      commandId: 'st-override',
      agent: { id: 'session-A' },
      rawInput: '--json --session-id session-B',
      attachments: [],
      signal: new AbortController().signal,
    });
    expect(resOverride.kind).toBe('success');
    const parsedB = JSON.parse(resOverride.text!);
    expect(parsedB.data?.run?.run_id).toBe(runId);

    await fork.dispose();
  }, 30_000);

  it('defaults parallel timeout to 1200s with no upper cap and supports 0/off for unlimited', async () => {
    expect(DEFAULT_TIMEOUT_SEC).toBe(1200);
    expect(clampTimeoutSec(0)).toBe(0);
    expect(clampTimeoutSec(7200)).toBe(7200);
    expect(clampTimeoutSec(86400)).toBe(86400);
    expect(clampTimeoutSec(10)).toBe(60);

    expect(isParallelControlRequest({ kind: 'set-config', timeoutSec: 0 })).toBe(true);
    expect(isParallelControlRequest({ kind: 'set-config', timeoutSec: 14400 })).toBe(true);
    expect(isParallelControlRequest({ kind: 'set-config', timeoutSec: 30 })).toBe(false);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-timeout-cfg-'));
    tempDirs.push(tmpDir);
    const { ctx, registeredCommands } = createCommandTestHost(tmpDir);
    const fork = ctx.plugin(plugin, { projectDir: tmpDir, enableWslBridge: false });
    await new Promise((r) => setImmediate(r));

    const parCmd = registeredCommands.get('hm2b-parallel')!;
    const sess = 'sess-timeout-unlimited';
    expect(drvportParallelManager.getSettings(sess).timeoutSec).toBe(1200);

    const rLarge = await parCmd.handler({
      commandId: 't-large',
      agent: { id: sess },
      rawInput: 'timeout 7200',
      attachments: [],
      signal: new AbortController().signal,
    });
    expect(rLarge.kind).toBe('success');
    expect(drvportParallelManager.getSettings(sess).timeoutSec).toBe(7200);

    const rZero = await parCmd.handler({
      commandId: 't-zero',
      agent: { id: sess },
      rawInput: 'timeout 0',
      attachments: [],
      signal: new AbortController().signal,
    });
    expect(rZero.kind).toBe('success');
    expect(rZero.text).toContain('不限时');
    expect(drvportParallelManager.getSettings(sess).timeoutSec).toBe(0);

    const rOff = await parCmd.handler({
      commandId: 't-off',
      agent: { id: sess },
      rawInput: 'timeout off',
      attachments: [],
      signal: new AbortController().signal,
    });
    expect(rOff.kind).toBe('success');
    expect(drvportParallelManager.getSettings(sess).timeoutSec).toBe(0);

    drvportParallelManager.releaseSession(sess);
    await fork.dispose();
  });

  it('persists per-driver duration telemetry and surfaces SKIP (hardware/vendor limited) final states in collectDashboardSnapshot', async () => {
    // 1. Unit-test exact vs shared multi-driver telemetry aggregation & wave dedup
    const runId = 'R20261221T192000Z-tel01';
    let tel = mergeWaveIntoTelemetry(null, runId, {
      waveId: 'wave-survey-1',
      stepId: 'survey',
      mode: 'readonly',
      startedAt: '2026-12-21T11:00:00Z',
      finishedAt: '2026-12-21T11:03:00Z',
      workers: [
        { shardId: 's-multi', status: 'completed', drivers: ['gpio', 'can'], durationSec: 180, exact: false },
      ],
    });
    // Duplicate waveId is ignored (idempotent)
    tel = mergeWaveIntoTelemetry(tel, runId, {
      waveId: 'wave-survey-1',
      stepId: 'survey',
      mode: 'readonly',
      startedAt: '2026-12-21T11:00:00Z',
      finishedAt: '2026-12-21T11:03:00Z',
      workers: [
        { shardId: 's-multi', status: 'completed', drivers: ['gpio', 'can'], durationSec: 180, exact: false },
      ],
    });
    // Single-driver exact wave for wdt + blocked shard for can
    tel = mergeWaveIntoTelemetry(tel, runId, {
      waveId: 'wave-port-1',
      stepId: 'driver-port',
      mode: 'scoped_write',
      startedAt: '2026-12-21T11:05:00Z',
      finishedAt: '2026-12-21T11:10:00Z',
      workers: [
        { shardId: 's-wdt', status: 'completed', drivers: ['wdt'], durationSec: 300, exact: true },
        {
          shardId: 's-can',
          status: 'blocked',
          drivers: ['can'],
          durationSec: 120,
          exact: true,
          blockers: ['开发板未焊接 CAN 收发器'],
        },
      ],
    });
    expect(tel.schema).toBe(TELEMETRY_SCHEMA);
    expect(tel.drivers.wdt.totalSec).toBe(300);
    expect(tel.drivers.wdt.exactSec).toBe(300);
    expect(tel.drivers.wdt.sharedSec).toBe(0);
    expect(tel.drivers.gpio.totalSec).toBe(90);
    expect(tel.drivers.gpio.sharedSec).toBe(90);
    expect(tel.drivers.can.totalSec).toBe(210); // 90 shared + 120 exact
    expect(tel.drivers.can.byStep).toEqual({ survey: 90, 'driver-port': 120 });
    expect(tel.drivers.can.lastBlockers).toEqual(['开发板未焊接 CAN 收发器']);

    // 2. Disk-to-collectDashboardSnapshot: reads telemetry-<runId>.json + native-final-state.json SKIP rows
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-tel-skip-'));
    tempDirs.push(tmpDir);
    expect(installDrvportPack(tmpDir).ok).toBe(true);

    const sessionId = 'sess-tel-skip';
    const nowIso = new Date().toISOString();
    fs.writeFileSync(
      path.join(tmpDir, '.hm2b', 'latest.json'),
      JSON.stringify({
        schema: 'hm2b.latest/v1',
        active_run_id: runId,
        runs: { [sessionId]: { active_run_id: runId } },
      }),
    );
    const runDir = path.join(tmpDir, '.hm2b', 'runs', runId);
    fs.mkdirSync(runDir, { recursive: true });
    fs.writeFileSync(
      path.join(runDir, 'state.json'),
      JSON.stringify({
        schema: 'hm2b.state/v2',
        run_id: runId,
        session_id: sessionId,
        platform: 'd21x',
        status: 'running',
        created_at: nowIso,
        current_step_id: 'closeout',
        steps: [
          { id: 'survey', name: 'survey', status: 'done' },
          { id: 'closeout', name: 'closeout', status: 'active' },
        ],
      }),
    );

    const hooksDir = path.join(tmpDir, '.hm2b', 'runs', '.hooks');
    fs.mkdirSync(hooksDir, { recursive: true });
    fs.writeFileSync(path.join(hooksDir, `telemetry-${runId}.json`), JSON.stringify(tel, null, 2));

    fs.writeFileSync(
      path.join(tmpDir, '.drvport', 'native-final-state.json'),
      JSON.stringify({
        run_id: runId,
        drivers: [
          {
            driver: 'can',
            verdict: 'SKIP',
            status_basis: 'env_limited_recorded',
            reason: '开发板未焊接 CAN 收发器，已留诊断证据',
          },
        ],
      }),
    );

    const { ctx } = createCommandTestHost(tmpDir);
    const fork = ctx.plugin(plugin, { projectDir: tmpDir, enableWslBridge: false });
    await new Promise((r) => setImmediate(r));

    const snap = await collectDashboardSnapshot(ctx, sessionId);
    const dm = snap.driverMatrix!;
    expect(dm.skipped).toBe(1);
    const byName = Object.fromEntries(dm.drivers.map((d) => [d.name, d]));
    expect(byName.can.stage).toBe('skipped');
    expect(byName.can.statusBasis).toBe('env_limited_recorded');
    expect(byName.can.skipReason).toContain('硬件/环境受限已留痕');
    expect(byName.can.skipReason).toContain('CAN 收发器');
    expect(byName.can.durationSec).toBe(210);
    expect(byName.can.durationApprox).toBe(true);
    expect(byName.wdt.durationSec).toBe(300);
    expect(byName.wdt.durationApprox).toBe(false);
    expect(byName.gpio.durationSec).toBe(90);
    expect(byName.gpio.durationApprox).toBe(true);

    await fork.dispose();
  }, 30_000);
});
