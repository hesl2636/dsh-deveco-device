import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Context } from '@deepseek-ai/cordis';
import { setActiveConfig } from '../src/config.js';
import * as status from '../src/drvport/status.js';
import * as plugin from '../src/index.js';
import {
  DrvportParallelManager,
  drvportParallelManager,
  validateParallelPlan,
} from '../src/drvport/parallel.js';
import { registerDrvportHooks } from '../src/drvport/hooks.js';
import { DevecoPanelService } from '../src/panel/service.js';
import { DEVECO_PANEL_DESCRIPTORS } from '../src/panel/typert-schema.js';

describe('Controllable intra-step parallel subagents (oh_drvport_parallel)', () => {
  const tempDirs: string[] = [];

  function running(sessionId: string, stepId: string) {
    vi.spyOn(status, 'queryRunStatus').mockResolvedValue({
      runId: 'test', sessionId, stepId, runStatus: 'running', stepStatus: 'active', agent: 'drvport-architect',
    });
  }

  afterEach(async () => {
    vi.restoreAllMocks();
    await drvportParallelManager.reset();
    for (const d of tempDirs.splice(0)) {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });

  it('validates dispatch plans: rejects overlapping write_paths, duplicate drivers, protected paths, and write-forbidden steps', () => {
    // 1. Overlapping write_paths
    const overlap = validateParallelPlan({
      stepId: 'driver-port',
      mode: 'scoped_write',
      shards: [
        { shardId: 's1', task: 'port drv', drivers: ['uart'], writePaths: ['bsp/artinchip/drv'] },
        { shardId: 's2', task: 'port spi', drivers: ['spi'], writePaths: ['bsp/artinchip/drv/spi'] },
      ],
    });
    expect(overlap.ok).toBe(false);
    expect(overlap.errors.some((e) => e.includes('写域冲突'))).toBe(true);

    // 2. Duplicate drivers across shards (Issue 8 protection)
    const dupDrv = validateParallelPlan({
      stepId: 'driver-port',
      mode: 'scoped_write',
      shards: [
        { shardId: 's1', task: 'port spinor a', drivers: ['spinor', 'uart'], writePaths: ['bsp/drv/uart'] },
        { shardId: 's2', task: 'port spinor b', drivers: ['SPINOR'], writePaths: ['bsp/drv/spi'] },
      ],
    });
    expect(dupDrv.ok).toBe(false);
    expect(dupDrv.errors.some((e) => e.includes('重复分配'))).toBe(true);

    // 3. Hardware/build-exclusive step forbids scoped_write
    const forbiddenStep = validateParallelPlan({
      stepId: 'burn',
      mode: 'scoped_write',
      shards: [{ shardId: 'b1', task: 'flash', writePaths: ['tmp/out'] }],
    });
    expect(forbiddenStep.ok).toBe(false);
    expect(forbiddenStep.errors.some((e) => e.includes('独占步骤'))).toBe(true);

    // 4. Protected paths rejected
    const protPath = validateParallelPlan({
      stepId: 'driver-port',
      mode: 'scoped_write',
      shards: [{ shardId: 'p1', task: 'touch evidence', writePaths: ['.drvport/evidence/driver-port.json'] }],
    });
    expect(protPath.ok).toBe(false);
    expect(protPath.errors.some((e) => e.includes('受保护路径'))).toBe(true);

    // 5. Valid disjoint scoped_write plan passes
    const valid = validateParallelPlan({
      stepId: 'driver-port',
      mode: 'scoped_write',
      shards: [
        { shardId: 'drv-uart', task: 'port uart', drivers: ['uart'], writePaths: ['bsp/artinchip/drv/uart'] },
        { shardId: 'drv-spi', task: 'port spi', drivers: ['spi'], writePaths: ['bsp/artinchip/drv/spi'] },
      ],
    });
    expect(valid.ok).toBe(true);
    expect(valid.normalizedShards).toHaveLength(2);
  });

  it('enforces bounded concurrency, collect_all partial failure, runtime write-scope guardrails, and anti-cheat macro audit', async () => {
    const tmpWs = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-deveco-parallel-'));
    tempDirs.push(tmpWs);

    // Plant a macro-alias cheat in drv/uart to verify post-wave anti-cheat audit catches it
    fs.mkdirSync(path.join(tmpWs, 'bsp', 'drv', 'uart'), { recursive: true });
    fs.writeFileSync(
      path.join(tmpWs, 'bsp', 'drv', 'uart', 'aic_uart_native.h'),
      '#define aic_native_uart_find rt_device_find\n',
      'utf8',
    );

    running('lead-session-1', 'driver-port');
    const manager = new DrvportParallelManager();
    let maxInFlight = 0;
    let inFlight = 0;
    const guardChecks: Array<{ shard: string; allowed: boolean; code?: string }> = [];

    const mockProvider = {
      name: 'in-process',
      continuable: true,
      inheritsParentContext: false,
      capabilities: { agentOptions: false, agentPreset: false, outputSchema: true, depthLimit: true },
    };

    const mockSubagents = {
      maxActiveSubagents: 8,
      resolveMaxDepth: () => 1,
      getProvider: (name: string) => (name === 'in-process' ? mockProvider : undefined),
      interrupt: () => {},
      startActivation: async (spec: any) => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        const shardId = spec.label.split(':')[1];
        const childId = spec.childId;

        // Exercise live runtime guardrails while this child is registered in manager
        const allowedWrite = manager.guardWorkerToolCall(childId, 'oh_wsl_fs', {
          op: 'write',
          file_path: shardId === 'drv-uart' ? 'bsp/drv/uart/a.c' : 'bsp/drv/spi/b.c',
        });
        const crossShardWrite = manager.guardWorkerToolCall(childId, 'oh_wsl_fs', {
          op: 'write',
          file_path: shardId === 'drv-uart' ? 'bsp/drv/spi/steal.c' : 'bsp/drv/uart/steal.c',
        });
        const gitRace = manager.guardWorkerToolCall(childId, 'oh_wsl_exec', {
          command: 'git fetch origin && git sparse-checkout set bsp/',
        });
        const hm2bSubmit = manager.guardWorkerToolCall(childId, 'oh_wsl_exec', {
          command: 'node .hm2b/bin/hm2b.js submit --step driver-port',
        });
        const sconsBuild = manager.guardWorkerToolCall(childId, 'oh_wsl_exec', {
          command: 'scons -j8',
        });
        guardChecks.push(
          { shard: shardId, allowed: !allowedWrite.blocked },
          { shard: `${shardId}:cross`, allowed: !crossShardWrite.blocked, code: crossShardWrite.code },
          { shard: `${shardId}:git`, allowed: !gitRace.blocked, code: gitRace.code },
          { shard: `${shardId}:submit`, allowed: !hm2bSubmit.blocked, code: hm2bSubmit.code },
          { shard: `${shardId}:scons`, allowed: !sconsBuild.blocked, code: sconsBuild.code },
        );

        const resultPromise = new Promise<any>((resolve) => {
          setTimeout(() => {
            inFlight -= 1;
            if (shardId === 'drv-bad') {
              resolve({ stopReason: 'error', diagnostic: 'simulated shard error', output: [] });
              return;
            }
            const changed = shardId === 'drv-uart' ? ['bsp/drv/uart/aic_uart_native.h'] : ['bsp/drv/spi/aic_spi_native.c'];
            resolve({
              stopReason: 'completed',
              structured: {
                status: 'completed',
                shard_id: shardId,
                changed_files: changed,
                summary: `${shardId} ported cleanly`,
                blockers: [],
              },
              output: [],
            });
          }, 35);
        });

        return {
          childId,
          name: shardId,
          result: resultPromise,
          dispose: async () => {},
        };
      },
    };

    const mockCtx = {
      get: (name: string) => (name === 'subagents' ? mockSubagents : undefined),
    } as any;
    const parentAgent = { id: 'lead-session-1' } as any;
    setActiveConfig({ enableParallelSubagents: true });

    let waveRes: Awaited<ReturnType<typeof manager.runWave>>;
    try {
      waveRes = await manager.runWave({
        ctx: mockCtx,
        parentAgent,
        target: { mode: 'local', linuxWorkdir: tmpWs, hostWorkspaceDir: tmpWs, source: 'local' },
        plan: {
          stepId: 'driver-port',
          mode: 'scoped_write',
          maxConcurrency: 2,
          shards: [
            { shardId: 'drv-uart', task: 'port uart', drivers: ['uart'], writePaths: ['bsp/drv/uart'] },
            { shardId: 'drv-spi', task: 'port spi', drivers: ['spi'], writePaths: ['bsp/drv/spi'] },
            { shardId: 'drv-bad', task: 'port bad', drivers: ['bad'], writePaths: ['bsp/drv/bad'] },
          ],
        },
      });
    } finally {
      setActiveConfig();
    }

    // Bounded concurrency respected (max 2 in flight out of 3 shards)
    expect(maxInFlight).toBeLessThanOrEqual(2);
    // collect_all: 2 completed, 1 failed (healthy shards finished despite drv-bad failing)
    expect(waveRes.ok).toBe(false);
    expect(waveRes.completed).toBe(2);
    expect(waveRes.failed).toBe(1);
    // Guardrails verified on live workers
    expect(guardChecks.find((c) => c.shard === 'drv-uart')?.allowed).toBe(true);
    expect(guardChecks.find((c) => c.shard === 'drv-uart:cross')?.code).toBe('PARALLEL_SCOPE_VIOLATION');
    expect(guardChecks.find((c) => c.shard === 'drv-uart:git')?.code).toBe('PARALLEL_FORBIDDEN_SHELL');
    expect(guardChecks.find((c) => c.shard === 'drv-uart:submit')?.code).toBe('PARALLEL_FORBIDDEN_SHELL');
    expect(guardChecks.find((c) => c.shard === 'drv-uart:scons')?.code).toBe('PARALLEL_FORBIDDEN_SHELL');
    expect(waveRes.totalGuardDenials).toBeGreaterThanOrEqual(8);
    // Post-wave anti-cheat audit caught `#define aic_native_uart_find rt_device_find`
    expect(waveRes.auditWarnings.some((w) => w.includes('aic_native_uart_find') && w.includes('rt_device_find'))).toBe(true);
    // All active child guards cleaned up after wave finishes
    expect(manager.isManagedWorker(waveRes.workers[0].childSessionId)).toBe(false);
  });

  it('supports per-worker cancellation, /hm2b-parallel commands, Typert controlParallel, and skips turn-stopping for child workers', async () => {
    const tmpWs = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-deveco-cancel-'));
    tempDirs.push(tmpWs);

    // Verify Typert schema exposes controlParallel
    expect(DEVECO_PANEL_DESCRIPTORS.some((d) => d.method === 'controlParallel')).toBe(true);

    running('lead-cancel-sess', 'survey');
    const interruptedIds: string[] = [];
    const mockProvider = {
      name: 'in-process',
      continuable: true,
      inheritsParentContext: false,
      capabilities: { agentOptions: false, agentPreset: false, outputSchema: false, depthLimit: true },
    };

    const mockSubagents = {
      maxActiveSubagents: 6,
      resolveMaxDepth: () => 1,
      getProvider: (name: string) => (name === 'in-process' ? mockProvider : undefined),
      interrupt: (id: string) => {
        interruptedIds.push(id);
      },
      startActivation: async (spec: any) => {
        const shardId = spec.label.split(':')[1];
        const childId = spec.childId;
        let resolveRes!: (v: any) => void;
        const resultPromise = new Promise<any>((resolve) => {
          resolveRes = resolve;
        });
        spec.signal?.addEventListener(
          'abort',
          () => resolveRes({ stopReason: 'aborted', output: [] }),
          { once: true },
        );
        if (shardId === 'fast-one') {
          setTimeout(() => resolveRes({ stopReason: 'completed', output: [{ type: 'text', text: JSON.stringify({ status: 'completed', summary: 'fast ok' }) }] }), 25);
        }
        return {
          childId,
          name: shardId,
          result: resultPromise,
          dispose: async () => {},
        };
      },
    };

    const registeredCommands = new Map<string, any>();
    const preToolListeners: Array<(...args: any[]) => any> = [];
    const turnStopListeners: Array<(...args: any[]) => any> = [];

    const mockCtx = {
      get: (name: string) => {
        if (name === 'subagents') return mockSubagents;
        if (name === 'workingDirectory') return { get: () => tmpWs };
        return undefined;
      },
      on: (event: string, fn: (...args: any[]) => any) => {
        if (event === 'tools/pre-execute') preToolListeners.push(fn);
        if (event === 'agent/turn-stopping') turnStopListeners.push(fn);
        return () => {};
      },
      commands: {
        register: (def: any) => {
          registeredCommands.set(def.name, def);
          return () => registeredCommands.delete(def.name);
        },
      },
    } as any;

    const disposeHooks = registerDrvportHooks(mockCtx);
    const panelService = new DevecoPanelService(mockCtx);
    const parentAgent = { id: 'lead-cancel-sess', steer: () => {} } as any;

    // 1. Test controlParallel set-config via panel service
    const cfgRes = await panelService.controlParallel('lead-cancel-sess', {
      kind: 'set-config',
      enabled: true,
      maxConcurrency: 3,
      timeoutSec: 420,
    });
    expect(cfgRes.ok).toBe(true);
    const stateBefore = drvportParallelManager.getPanelState(mockCtx, 'lead-cancel-sess');
    expect(stateBefore.maxConcurrency).toBe(3);
    expect(stateBefore.timeoutSec).toBe(420);

    // 2. Start a wave with 1 fast shard + 1 slow shard, verify tools/pre-execute readonly guard, then cancel only slow shard
    const wavePromise = drvportParallelManager.runWave({
      ctx: mockCtx,
      parentAgent,
      target: { mode: 'local', linuxWorkdir: tmpWs, hostWorkspaceDir: tmpWs, source: 'local' },
      plan: {
        stepId: 'survey',
        mode: 'readonly',
        shards: [
          { shardId: 'fast-one', task: 'scan fast' },
          { shardId: 'slow-one', task: 'scan slow' },
        ],
      },
    });

    // Wait briefly until both workers are published
    await vi.waitFor(() => expect(drvportParallelManager.getPanelState(mockCtx, parentAgent.id).activeWorkers).toBeGreaterThan(0));
    const liveState = drvportParallelManager.getPanelState(mockCtx, 'lead-cancel-sess');
    expect(liveState.activeWave?.active).toBe(true);
    const slowWorker = liveState.activeWave?.workers.find((w) => w.shardId === 'slow-one');
    expect(slowWorker?.childSessionId).toBeTruthy();

    // Verify tools/pre-execute hook blocks readonly worker write immediately
    const denyDecision = await preToolListeners[0](
      {
        name: 'oh_wsl_fs',
        arguments: { op: 'write', file_path: 'foo.c', content: 'x' },
        agent: { id: slowWorker!.childSessionId },
        host: { cwd: tmpWs },
      },
      async () => ({ kind: 'allow' }),
    );
    expect(denyDecision.kind).toBe('deny');
    expect(denyDecision.info?.code).toBe('PARALLEL_READONLY_WRITE');

    // Verify turn-stopping hook ignores managed parallel worker (never steers hm2b onto child)
    let steered = false;
    await turnStopListeners[0]({
      agent: { id: slowWorker!.childSessionId, steer: () => { steered = true; } },
      turn: 1,
      signal: new AbortController().signal,
    });
    expect(steered).toBe(false);

    // Cancel ONLY slow-one via panel RPC
    const cancelRes = await panelService.controlParallel('lead-cancel-sess', {
      kind: 'cancel-worker',
      shardId: 'slow-one',
    });
    expect(cancelRes.ok).toBe(true);
    expect(interruptedIds).toContain(slowWorker!.childSessionId);

    const finalWave = await wavePromise;
    expect(finalWave.completed).toBe(1);
    expect(finalWave.aborted).toBe(1);
    expect(finalWave.workers.find((w) => w.shardId === 'fast-one')?.status).toBe('completed');
    expect(finalWave.workers.find((w) => w.shardId === 'slow-one')?.status).toBe('aborted');

    // 3. Verify /hm2b-parallel command registration via real Cordis Context plugin mount
    const root = new Context();
    const cmdMap = new Map<string, any>();
    root.provide('commands' as never);
    root.set('commands' as never, {
      register: (def: any) => {
        cmdMap.set(def.name, def);
        return () => {};
      },
    } as never);
    const scope = root.plugin(plugin);
    await new Promise((r) => setImmediate(r));
    const parCmd = cmdMap.get('hm2b-parallel');
    expect(parCmd).toBeDefined();
    const offRes = await parCmd.handler({ agent: parentAgent, rawInput: 'off' });
    expect(offRes.kind).toBe('success');
    expect(drvportParallelManager.getSettings('lead-cancel-sess').enabled).toBe(false);
    const maxRes = await parCmd.handler({ agent: parentAgent, rawInput: 'max 5' });
    expect(maxRes.kind).toBe('success');
    expect(drvportParallelManager.getSettings('lead-cancel-sess').maxConcurrency).toBe(5);
    const badMax = await parCmd.handler({ agent: parentAgent, rawInput: 'max 99' });
    expect(badMax.kind).toBe('error');

    panelService.dispose();
    disposeHooks();
    await scope.dispose();
  });
});
