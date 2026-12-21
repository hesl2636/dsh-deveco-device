import { describe, expect, it } from 'vitest';
import { buildDriverMatrix } from '../src/panel/driver-matrix.js';
import { DrvportParallelManager, drvportParallelManager } from '../src/drvport/parallel.js';
import { buildInlineParallelTriggerHint } from '../src/wsl/tools.js';
import type { ParallelPanelState, PipelineStepItem } from '../src/panel/types.js';

describe('38-driver progress matrix, live subagent telemetry, and proactive parallel trigger', () => {
  it('buildDriverMatrix groups drivers in C0->C1->C2->C3 order and infers 6-stage lifecycle + live shard overlay', () => {
    const steps: PipelineStepItem[] = [
      { id: 'fetch', title: 'fetch', stage: 'analysis', status: 'done', gateStatus: 'pass' },
      { id: 'survey', title: 'survey', stage: 'analysis', status: 'done', gateStatus: 'pass' },
      { id: 'osapi-scan', title: 'osapi-scan', stage: 'analysis', status: 'done', gateStatus: 'pass' },
      { id: 'osapi-map', title: 'osapi-map', stage: 'analysis', status: 'done', gateStatus: 'pass' },
      { id: 'driver-port', title: 'driver-port', stage: 'migration', status: 'active', gateStatus: 'pending' },
    ];

    const parallel: ParallelPanelState = {
      enabled: true,
      maxConcurrency: 4,
      effectiveMaxConcurrency: 4,
      hostMaxConcurrency: 4,
      timeoutSec: 600,
      subagentsAvailable: true,
      providerName: 'spawn',
      activeWorkers: 1,
      activeWave: {
        waveId: 'wave-1',
        stepId: 'driver-port',
        mode: 'scoped_write',
        concurrency: 2,
        startedAt: new Date().toISOString(),
        active: true,
        total: 2,
        running: 1,
        completed: 0,
        blocked: 1,
        failed: 0,
        aborted: 0,
        totalGuardDenials: 0,
        auditWarnings: [],
        workers: [
          {
            shardId: 'shard-gpio',
            label: 'driver-port:gpio',
            status: 'running',
            phase: 'rewriting',
            phaseLabel: '③ 改写实现',
            drivers: ['gpio'],
            writePaths: ['bsp/artinchip/drv/gpio'],
            elapsedSec: 18,
            toolCalls: 5,
            editedFiles: ['bsp/artinchip/drv/gpio/drv_gpio_native.c'],
            guardDenials: 0,
          },
          {
            shardId: 'shard-uart',
            label: 'driver-port:uart',
            status: 'blocked',
            phase: 'failed',
            phaseLabel: '异常结束',
            drivers: ['uart'],
            writePaths: ['bsp/artinchip/drv/uart'],
            elapsedSec: 22,
            guardDenials: 1,
          },
        ],
      },
      recentWaves: [],
    };

    const matrix = buildDriverMatrix(
      {
        masterData: {
          uart: { class: 'C3', verify: 'T1' },
          wdt: { class: 'C2', verify: 'T1' },
          gpio: { class: 'C1', verify: 'T1' },
          dma: { class: 'C0', verify: 'T2' },
          efuse: { class: 'C0', verify: 'T2' },
        },
        inventory: [
          { name: 'dma', class: 'C0', verify: 'T2', files: 2, loc: 310, rtRefs: 0 },
          { name: 'gpio', class: 'C1', verify: 'T1', files: 3, loc: 420, rtRefs: 9 },
        ],
        scanDrivers: ['gpio', 'wdt', 'dma'],
        halseq: { dma: 'pass' },
        nativeFilesByDriver: {
          dma: ['bsp/artinchip/drv/dma/drv_dma_native.c'],
          wdt: ['bsp/artinchip/drv/wdt/drv_wdt_native.c'],
        },
        stepFacts: {
          'green-compare': {
            equivalence: [{ driver: 'wdt', scenario: 'reset', l1: 'pass', l2: 'pass', l3: 'pass' }],
          },
        },
      },
      steps,
      parallel,
    );

    expect(matrix.source).toBe('inventory');
    expect(matrix.total).toBe(5);
    // Strict C0 -> C1 -> C2 -> C3 ladder order
    expect(matrix.batches.map((b) => b.driverClass)).toEqual(['C0', 'C1', 'C2', 'C3']);
    expect(matrix.drivers.map((d) => d.name)).toEqual(['dma', 'efuse', 'gpio', 'wdt', 'uart']);

    const byName = Object.fromEntries(matrix.drivers.map((d) => [d.name, d]));
    expect(byName.dma.stage).toBe('verify_static');
    expect(byName.dma.stageIndex).toBe(4);
    expect(byName.efuse.stage).toBe('map'); // osapi-map done
    expect(byName.gpio.stage).toBe('rewrite');
    expect(byName.gpio.activeShardId).toBe('shard-gpio');
    expect(byName.gpio.activeShardPhase).toBe('③ 改写实现');
    expect(byName.gpio.rtRefs).toBe(9);
    expect(byName.wdt.stage).toBe('verified');
    expect(byName.wdt.stageIndex).toBe(6);
    expect(byName.uart.stage).toBe('blocked');
    expect(byName.uart.activeShardStatus).toBe('blocked');
  });

  it('DrvportParallelManager records live worker phase, tool calls, edited files, and rolling activities', () => {
    const mgr = new DrvportParallelManager();
    // Seed an active worker record via internal map to unit-test live telemetry transitions
    const fakeWorker: any = {
      waveId: 'wave-t',
      parentSessionId: 'parent-1',
      stepId: 'driver-port',
      mode: 'scoped_write',
      shardId: 'shard-gpio',
      label: 'driver-port:gpio',
      drivers: ['gpio'],
      writePaths: ['bsp/artinchip/drv/gpio'],
      target: { mode: 'local', linuxWorkdir: '/work', hostWorkspaceDir: '/work', source: 'local' },
      childSessionId: 'child-1',
      status: 'running',
      phase: 'reading',
      startedAt: Date.now() - 3000,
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
    (mgr as any).activeByChildId.set('child-1', fakeWorker);
    (mgr as any).wavesByParent.set('parent-1', [
      {
        waveId: 'wave-t',
        parentSessionId: 'parent-1',
        stepId: 'driver-port',
        mode: 'scoped_write',
        startedAt: Date.now() - 3000,
        concurrency: 1,
        workers: [fakeWorker],
        auditWarnings: [],
      },
    ]);

    expect(
      mgr.guardWorkerToolCall('child-1', 'oh_wsl_fs', { op: 'grep', path: 'bsp/artinchip/drv/gpio', pattern: 'rt_' })
        .blocked,
    ).toBe(false);
    expect(fakeWorker.phase).toBe('scanning');

    expect(
      mgr.guardWorkerToolCall('child-1', 'oh_wsl_fs', {
        op: 'write',
        file_path: 'bsp/artinchip/drv/gpio/drv_gpio_native.c',
        content: '// ok',
      }).blocked,
    ).toBe(false);
    expect(fakeWorker.phase).toBe('rewriting');
    expect([...fakeWorker.editedFiles]).toEqual(['bsp/artinchip/drv/gpio/drv_gpio_native.c']);

    // Out-of-scope write is denied and logged in activities
    expect(
      mgr.guardWorkerToolCall('child-1', 'oh_wsl_fs', {
        op: 'write',
        file_path: 'bsp/artinchip/drv/uart/drv_uart_native.c',
        content: '// bad',
      }).blocked,
    ).toBe(true);

    const panelState = mgr.getPanelState({} as never, 'parent-1');
    const snap = panelState.activeWave?.workers[0];
    expect(snap?.phase).toBe('rewriting');
    expect(snap?.phaseLabel).toBe('③ 改写实现');
    expect(snap?.toolCalls).toBe(3);
    expect(snap?.editedFiles).toEqual(['bsp/artinchip/drv/gpio/drv_gpio_native.c']);
    expect(snap?.guardDenials).toBe(1);
    expect(snap?.activities?.length).toBe(3);
    expect(snap?.activities?.[2]?.denied).toBe(true);
  });

  it('buildInlineParallelTriggerHint triggers on heavy steps after hm2b submit/run and stays silent on serial steps or when disabled', () => {
    const sess = 'sess-hint-test';
    drvportParallelManager.updateSettings(sess, { enabled: true, maxConcurrency: 4 });

    const surveyHint = buildInlineParallelTriggerHint(
      'node .hm2b/bin/hm2b.js submit --step baseline-build --json',
      JSON.stringify({ ok: true, data: { next: { id: 'survey' } } }),
      sess,
    );
    expect(surveyHint).toContain('oh_drvport_parallel');
    expect(surveyHint).toContain('step_id="survey"');
    expect(surveyHint).toContain('mode="readonly"');

    const portHint = buildInlineParallelTriggerHint(
      'node .hm2b/bin/hm2b.js submit --step target-red',
      'Next step ready. Run node .hm2b/bin/hm2b.js submit --step driver-port when done.',
      sess,
    );
    expect(portHint).toContain('step_id="driver-port"');
    expect(portHint).toContain('mode="scoped_write"');
    expect(portHint).toContain('覆盖原单代理任务书');

    // Serial-only step stays silent
    const fetchHint = buildInlineParallelTriggerHint(
      'node .hm2b/bin/hm2b.js run --input "d21x a b"',
      JSON.stringify({ ok: true, data: { next: { id: 'fetch' } } }),
      sess,
    );
    expect(fetchHint).toBeNull();

    // Disabled session stays silent
    drvportParallelManager.updateSettings(sess, { enabled: false });
    const disabledHint = buildInlineParallelTriggerHint(
      'node .hm2b/bin/hm2b.js submit --step target-red',
      JSON.stringify({ ok: true, data: { next: { id: 'driver-port' } } }),
      sess,
    );
    expect(disabledHint).toBeNull();
    drvportParallelManager.releaseSession(sess);
  });
});
