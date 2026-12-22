import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { SubagentRuntime } from '@deepseek-ai/dsh-subagent';
import { expect, it, vi } from 'vitest';
import { setActiveConfig } from '../src/config.js';
import { DrvportParallelManager } from '../src/drvport/parallel.js';
import { installDrvportPack, runHm2bRunner } from '../src/drvport/installer.js';

// DSH owns admission, depth, sibling names, output folding, and disposal. Only the
// surrounding host services and model turn are simulated. No network or board access.
it('dispatches and retries through the installed hm2b runner and real DSH local runtime', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'drvport-runtime-'));
  setActiveConfig({ enableParallelSubagents: true });
  const ctx = new Context();
  const manager = new DrvportParallelManager();
  const events: { type: string; data: { name: string }; seq: number }[] = [];
  const sessionId = 'parallel-runtime';
  const parentAgent = {
    id: sessionId, ctx, options: {},
    model: { current: () => ({ provider: 'fixture', model: 'fixture' }) },
    session: {
      id: sessionId, header: { id: sessionId },
      append(type: string, data: { name: string }) { events.push({ type, data, seq: events.length }); },
    },
  } as unknown as Agent;
  const live = new Map<string, unknown>([[sessionId, parentAgent]]);
  const sessions = { get: () => undefined, flush: async () => {} };
  const workingDirectory = { ensure: async () => root, set: async () => {} };
  const depths: number[] = [];
  const protectedAtStart: boolean[] = [];
  const services = {
    workingDirectory, sessions,
    sessionProjections: {
      register: (definition: { key: string; apply: (state: unknown, event: unknown) => unknown }) => ({
        stateOf: () => definition.key === 'subagentCatalog'
          ? events.reduce<unknown>((state, event) => definition.apply(state, event), { inheritedEventCount: 0 })
          : {},
      }),
    },
    agents: {
      get: (id: string) => live.get(id),
      async create(request: {
        sessionId: string;
        meta: { delegationDepth: number };
        setup: (scope: unknown, child: unknown) => Promise<void>;
      }) {
        const id = request.sessionId;
        depths.push(request.meta.delegationDepth);
        protectedAtStart.push(manager.guardWorkerToolCall(id, 'oh_compile', { mode: 'full' }).blocked);
        const session = {
          id, header: { id, ...request.meta, createdAt: Date.now() }, seq: 1, append() {},
        };
        const scope = {
          get: (key: string) => key === 'workingDirectory' ? workingDirectory : undefined,
          sessions, on() {}, systemPrompt: { context() {}, getContextOrder: () => 0 },
        };
        const agent = {
          id, session, ctx: scope, inbox: { nextStep: [], nextTurn: [] },
          whenIdle: async () => {}, runMaintenance: (fn: () => void) => fn(), cancel() {},
          followup() {
            const text = JSON.stringify({ status: 'completed', summary: 'local result' });
            ctx.emit('session/event', session as never, {
              type: 'assistant/message', seq: 1, data: { stream: [], message: { content: [{ type: 'text', text }] } },
            } as never);
          },
        };
        await request.setup(scope, agent);
        live.set(id, agent);
        return { agent, dispose: async () => { live.delete(id); } };
      },
    },
  };
  for (const [key, service] of Object.entries(services)) {
    ctx.provide(key as never);
    ctx.set(key as never, service as never);
  }
  const scope = ctx.plugin(SubagentRuntime);
  try {
    await vi.waitFor(() => expect(ctx.get('subagents')).toBeDefined());
    const runtime = ctx.get('subagents')!;
    runtime.registerProvider({
      name: 'spawn', continuable: true, inheritsParentContext: false,
      capabilities: { agentOptions: true, agentPreset: true, outputSchema: false, depthLimit: true },
    });
    expect(installDrvportPack(root).ok).toBe(true);
    const target = { mode: 'local' as const, hostWorkspaceDir: root, linuxWorkdir: root, source: 'local' as const };
    const run = (stepId: string) => manager.runWave({
      ctx, parentAgent, target,
      plan: {
        stepId, mode: 'readonly',
        shards: ['drv_uart', 'drv-uart', 'drv.uart'].map(shardId => ({ shardId, task: 'read sources' })),
      },
    });
    expect((await run('fetch')).error).toContain('活动步骤');
    const input = 'd21x https://gitcode.com/gcw_xMTB3PXk/luban-lite-d21x https://gitcode.com/openharmony/kernel_liteos_m/tree/74db625042a6b2a75d63b6f5d7aff8e7f1e214de';
    const started = await runHm2bRunner(root, ['run', '--input', input, '--session-id', sessionId, '--json', '--allow-local-gates']);
    expect(started.exitCode, started.stderr).toBe(0);
    expect((await run('survey')).error).toContain('活动步骤');
    expect(depths).toHaveLength(0);
    for (let i = 0; i < 2; i++) {
      const wave = await run('fetch');
      expect(wave, JSON.stringify(wave)).toMatchObject({ ok: true, completed: 3 });
      expect(wave.workers[0].summary).toBe('local result');
      expect(live.size).toBe(1);
    }
    expect(depths).toEqual([1, 1, 1, 1, 1, 1]);
    expect(protectedAtStart.every(Boolean)).toBe(true);
    expect(new Set(events.map(e => e.data.name)).size).toBe(6);
    expect(runtime.capacityOf(parentAgent).running).toBe(0);
    const paused = await runHm2bRunner(root, ['pause', '--session-id', sessionId, '--json']);
    expect(paused.exitCode, paused.stderr).toBe(0);
    expect((await run('fetch')).error).toContain('活动步骤');
    expect(depths).toHaveLength(6);
  } finally {
    setActiveConfig();
    await manager.reset();
    await scope.dispose();
    fs.rmSync(root, { recursive: true, force: true });
  }
}, 30_000);
