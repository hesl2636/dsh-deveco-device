import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { assertObjectJsonSchema, type ToolRunContext } from '@deepseek-ai/dsh-tools';
import type { SubagentActivationSpec, SubagentResult } from '@deepseek-ai/dsh-subagent';
import { setActiveConfig } from '../src/config.js';
import { drvportParallelManager as manager, validateParallelPlan, type ParallelWavePlan } from '../src/drvport/parallel.js';
import { checkWorkerTool } from '../src/drvport/parallel-policy.js';
import { createDrvportParallelToolDefinition } from '../src/drvport/parallel-tool.js';
import * as status from '../src/drvport/status.js';
import { DEVECO_PANEL_DESCRIPTORS } from '../src/panel/typert-schema.js';
import type { ParallelControlRequest } from '../src/panel/types.js';
import { pickDefaultWslDistro, toWslUncPath } from '../src/wsl/target.js';
import { createWslFsTool } from '../src/wsl/tools.js';
import * as bridge from '../src/wsl/bridge.js';

const agent = { id: 'test-lead', session: {} } as unknown as Agent;
const ok: SubagentResult = { stopReason: 'completed', output: [], structured: { status: 'completed', summary: 'done' } };
const shards = ['one', 'two', 'three'].map(shardId => ({ shardId, task: 'read' }));
const readPlan: ParallelWavePlan = { stepId: 'survey', mode: 'readonly', shards };
const writePlan: ParallelWavePlan = {
  stepId: 'driver-port', mode: 'scoped_write',
  shards: [{ shardId: 'uart', task: 'write', writePaths: ['drivers/uart'] }],
};
const active = { sessionId: String(agent.id), runId: 'R1', stepId: 'survey', runStatus: 'running', stepStatus: 'active', agent: null };

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

describe('parallel review regressions', () => {
  let root: string;
  function host() {
    const runtime = {
      getProvider: (name: string) => name === 'spawn' ? {
        name, continuable: true, capabilities: { depthLimit: true, outputSchema: true },
      } : undefined,
      resolveMaxDepth: () => 1,
      maxActiveSubagents: 8,
      startActivation: vi.fn(async (spec: SubagentActivationSpec) => ({
        childId: spec.childId, result: Promise.resolve(ok), dispose: async () => {},
      })),
    };
    const ctx = {
      get: (name: string) => name === 'subagents' ? runtime : name === 'workingDirectory' ? { get: () => root } : undefined,
    } as unknown as Context;
    const target = { mode: 'local' as const, source: 'local' as const, hostWorkspaceDir: root, linuxWorkdir: root };
    const run = (plan = readPlan, signal?: AbortSignal) => manager.runWave({ ctx, parentAgent: agent, target, plan, signal });
    return { ctx, runtime, target, run };
  }

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'parallel-review-'));
    setActiveConfig({ enableWslBridge: false, projectDir: root, enableParallelSubagents: true });
    vi.spyOn(status, 'queryRunStatus').mockResolvedValue(active);
  });
  afterEach(async () => {
    vi.useRealTimers();
    await manager.reset();
    vi.restoreAllMocks();
    setActiveConfig();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('rejects unknown, delivery and read-only steps for writes and checks host depth and session ownership', async () => {
    const { runtime, run } = host();
    for (const stepId of ['unknown', 'handoff', 'deliver', 'BUILD', 'survey']) {
      expect(validateParallelPlan({ ...writePlan, stepId }).ok).toBe(false);
    }
    vi.mocked(status.queryRunStatus).mockResolvedValueOnce({ ...active, sessionId: 'other' });
    expect((await run()).error).toContain('活动步骤');
    runtime.resolveMaxDepth = () => 0;
    expect((await run()).error).toContain('宿主');
    runtime.getProvider = () => undefined;
    expect((await run()).error).toContain('Provider');
    expect(runtime.startActivation).not.toHaveBeenCalled();
  });

  it('honors both host and session limits, validates the structured schema and suppresses overlapping waves', async () => {
    const { runtime, run } = host();
    manager.updateSettings(agent.id, { maxConcurrency: 1 });
    const wave = run({ ...readPlan, maxConcurrency: 3 });
    expect((await run()).error).toContain('已有波次');
    expect((await wave).concurrency).toBe(1);
    const spec = runtime.startActivation.mock.calls[0][0];
    expect(spec.name).toBeUndefined();
    assertObjectJsonSchema(spec.outputSchema);
    expect(spec.maxDepth).toBe(1);
    manager.updateSettings(agent.id, { maxConcurrency: 5 });
    runtime.maxActiveSubagents = 2;
    expect((await run()).concurrency).toBe(2);
    expect((await run({ ...readPlan, maxConcurrency: 1 })).concurrency).toBe(1);
  });

  it('does not turn blocked, truncated or malformed responses into success and forwards evidence', async () => {
    const { ctx, runtime } = host();
    const outcomes: SubagentResult[] = [
      { ...ok, structured: { status: 'blocked', summary: 'needs review', evidence_draft: 'evidence 01' } },
      { stopReason: 'max-tokens', output: [] },
      { stopReason: 'completed', output: [{ type: 'text', text: 'incomplete' }] },
      { ...ok, structured: { status: 'completed', summary: 'ok', blockers: ['shared header'] } },
      { ...ok, structured: { status: 'completed', summary: 'ok', shard_id: 'wrong' } },
      { stopReason: 'completed', output: [{ type: 'text', text: 'summary\n```json\n{"status":"completed","summary":"done"}\n```' }] },
    ];
    runtime.startActivation.mockImplementation(async spec => ({
      childId: spec.childId, result: Promise.resolve(outcomes.shift()!), dispose: async () => {},
    }));
    const tool = createDrvportParallelToolDefinition(ctx);
    const result = await tool.execute({
      action: 'run', step_id: 'survey', mode: 'readonly',
      shards: outcomes.map((_, i) => ({ shard_id: 'id-' + i, task: 'test' })),
    }, { agent, signal: new AbortController().signal } as ToolRunContext) as { text: string };
    expect(result.text).toContain('evidence 01');
    expect(result.text).toContain('max-tokens');
    expect(result.text).not.toContain('submit --step');
    expect(manager.getPanelState(ctx, agent.id).recentWaves[0]).toMatchObject({ completed: 1, blocked: 2, failed: 3 });
  });

  it('rejects shell and side effects, binds writes to the original directory and rejects linked files', async () => {
    const { runtime, run } = host();
    vi.mocked(status.queryRunStatus).mockResolvedValue({ ...active, stepId: 'driver-port' });
    fs.mkdirSync(path.join(root, 'drivers', 'uart'), { recursive: true });
    const outside = path.join(root, 'other.c');
    fs.writeFileSync(outside, 'keep');
    fs.linkSync(outside, path.join(root, 'drivers', 'uart', 'alias.c'));
    const fsTool = createWslFsTool(path.join(root, 'later-workspace'));
    runtime.startActivation.mockImplementation(async spec => {
      const sessionID = spec.childId;
      const guard = (tool: string, args: unknown) => manager.guardWorkerToolCall(sessionID, tool, args);
      for (const name of ['oh_compile', 'oh_wsl_env', 'oh_drvport_parallel', 'scaffold', 'subagent', 'apply_patch', 'unknown']) {
        expect(guard(name, { mode: 'full', action: 'install_pack' }).blocked).toBe(true);
      }
      expect(guard('oh_wsl_exec', { command: 'printf test > drivers/spi/file.c' }).blocked).toBe(true);
      expect(guard('structured_output', {}).blocked).toBe(false);
      expect(guard('oh_wsl_fs', { op: 'read', file_path: 'other.c' }).blocked).toBe(false);
      const args = { op: 'write' as const, file_path: 'drivers/uart/ok.c', content: 'written' };
      for (const file_path of ['.HM2B/a', 'drivers/uart/../spi/x', '../other.c', '~/drivers/uart/x', 'drivers/uart/x:ads']) {
        expect(guard('oh_wsl_fs', { ...args, file_path }).blocked).toBe(true);
      }
      expect(guard('oh_wsl_fs', { ...args, distro: 'other' }).blocked).toBe(true);
      expect(guard('oh_wsl_fs', { ...args, path: 'other.c' }).blocked).toBe(true);
      expect(guard('oh_wsl_fs', args).blocked).toBe(false);
      await fsTool.execute(args, { sessionID });
      const linked = await fsTool.execute({ ...args, file_path: 'drivers/uart/alias.c' }, { sessionID });
      expect(linked.content).toContain('link');
      return { childId: sessionID, result: Promise.resolve(ok), dispose: async () => {} };
    });
    const result = await run(writePlan);
    expect(result.ok, result.workers[0]?.error).toBe(true);
    expect(fs.readFileSync(path.join(root, 'drivers', 'uart', 'ok.c'), 'utf8')).toBe('written');
    expect(fs.readFileSync(outside, 'utf8')).toBe('keep');
    expect(result.auditWarnings.join('')).toContain('未覆盖');
  });

  it('keeps Linux scopes case-sensitive, normalizes WSL UNC and detects aliases on case-insensitive volumes', () => {
    const target = {
      mode: 'wsl' as const, source: 'binding' as const, distro: 'Ubuntu', linuxWorkdir: '/work',
      hostWorkspaceDir: root, uncPath: String.raw`\\wsl.localhost\Ubuntu\work`,
    };
    const plan = { ...writePlan, shards: ['drivers/uart', 'Drivers/UART'].map((p, i) => ({
      shardId: String(i), task: 'test', writePaths: [p],
    })) };
    expect(validateParallelPlan(plan, target).ok).toBe(true);
    expect(validateParallelPlan(plan, { ...target, linuxWorkdir: '/mnt/c/project' }).ok).toBe(false);
    const worker = { target, mode: writePlan.mode, writePaths: ['drivers/uart'] };
    const write = { op: 'write', file_path: target.uncPath + '/drivers/uart/a.c' };
    expect(checkWorkerTool(worker, 'oh_wsl_fs', write)).toEqual({ blocked: false, relativePath: 'drivers/uart/a.c' });
    expect(checkWorkerTool({ ...worker, mode: 'readonly' }, 'oh_wsl_fs', write).blocked).toBe(true);
    for (const name of ['oh_compile', 'oh_wsl_env', 'oh_wsl_exec', 'scaffold']) {
      expect(checkWorkerTool({ ...worker, mode: 'readonly' }, name, { action: 'install_pack' }).blocked).toBe(true);
    }
  });

  it.each(['parent', 'reset', 'timeout', 'publication'] as const)('drains %s cancellation without starting queued work after abort', async kind => {
    if (kind === 'timeout') vi.useFakeTimers();
    const { runtime, run, ctx } = host();
    const controller = new AbortController();
    const start = deferred<void>();
    const publish = deferred<void>();
    const finished = deferred<SubagentResult>();
    const dispose = vi.fn(async () => { finished.resolve({ stopReason: 'aborted', output: [] }); });
    runtime.startActivation.mockImplementation(async spec => {
      start.resolve();
      if (kind === 'publication') await publish.promise;
      return { childId: spec.childId, result: finished.promise, dispose };
    });
    const wave = run({ ...readPlan, maxConcurrency: 1, timeoutSec: 60, shards: kind === 'timeout' ? shards.slice(0, 1) : shards }, controller.signal);
    await start.promise;
    if (kind !== 'publication') await Promise.resolve();
    if (kind === 'timeout') await vi.advanceTimersByTimeAsync(60_000);
    else if (kind === 'reset') await manager.reset();
    else controller.abort();
    publish.resolve();
    const result = await wave;
    expect(result.ok).toBe(false);
    expect(kind === 'timeout' ? result.timedOut : result.aborted).toBe(result.total);
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(runtime.startActivation).toHaveBeenCalledTimes(1);
    expect(manager.getPanelState(ctx, agent.id).activeWorkers).toBe(0);
    expect(manager.isManagedWorker(result.workers[0].childSessionId)).toBe(false);
  });

  it('rejects malformed single-worker RPCs at both the wire and service boundaries without cancelling the wave', async () => {
    const { ctx, runtime, run } = host();
    const started = deferred<void>();
    const finished = deferred<SubagentResult>();
    runtime.startActivation.mockImplementation(async spec => {
      started.resolve();
      return { childId: spec.childId, result: finished.promise, dispose: async () => {
        finished.resolve({ stopReason: 'aborted', output: [] });
      } };
    });
    const wave = run();
    await started.promise;
    const descriptor = DEVECO_PANEL_DESCRIPTORS.find(d => d.method === 'controlParallel')!;
    const codec = descriptor.parameters[1].strictCodec.create();
    for (const bad of [null, { kind: 'cancel-worker' }, { kind: 'cancel-worker', shardId: '  ' },
      { kind: 'cancel-wave', shardId: 'one' }, { kind: 'set-config', maxConcurrency: 9 }]) {
      expect(codec.safeParse(bad).success).toBe(false);
      expect((await manager.handleControl(ctx, agent.id, bad as ParallelControlRequest)).ok).toBe(false);
    }
    expect(manager.getPanelState(ctx, agent.id).activeWorkers).toBe(3);
    expect(codec.safeParse({ kind: 'cancel-worker', shardId: 'two' }).success).toBe(true);
    await manager.handleControl(ctx, agent.id, { kind: 'cancel-wave' });
    expect((await wave).aborted).toBe(3);
  });

  it('cancels before dispatch and accepts an already-aborted bridge signal', async () => {
    const { ctx, run, runtime, target } = host();
    const pending = deferred<typeof active>();
    vi.mocked(status.queryRunStatus).mockReturnValueOnce(pending.promise);
    const wave = run();
    await Promise.resolve();
    expect(status.queryRunStatus).toHaveBeenCalled();
    await manager.handleControl(ctx, agent.id, { kind: 'cancel-wave' });
    pending.resolve(active);
    expect((await wave).error).toContain('取消');
    expect(runtime.startActivation).not.toHaveBeenCalled();
    const res = await bridge.execArgvInTarget(target, ['node', '-v'], { signal: AbortSignal.abort() });
    expect(res.stderr).toBe('aborted');
  });

  it('runs scoped writes, searches and the alias audit inside WSL', async context => {
    const distro = process.platform === 'win32' ? pickDefaultWslDistro() : undefined;
    if (!distro) return context.skip();
    const { ctx, runtime } = host();
    const tmp = toWslUncPath(distro, '/tmp');
    // Create the fixture inside the running Linux environment, including on a cold WSL start.
    const base = { mode: 'wsl' as const, distro, uncPath: tmp, linuxWorkdir: '/tmp', source: 'unc-workspace' as const, hostWorkspaceDir: tmp };
    const created = await bridge.execArgvInTarget(base, ['mktemp', '-d', '/tmp/drvport-worker-XXXXXX']);
    expect(created.exitCode, created.stderr).toBe(0);
    const linuxWorkdir = created.stdout.trim();
    expect(linuxWorkdir).toMatch(/^\/tmp\/drvport-worker-[a-zA-Z0-9]{6}$/);
    const uncPath = toWslUncPath(distro, linuxWorkdir);
    const target = { ...base, uncPath, linuxWorkdir, hostWorkspaceDir: uncPath };
    try {
      vi.mocked(status.queryRunStatus).mockResolvedValue({ ...active, stepId: 'driver-port' });
      const fsTool = createWslFsTool(root);
      runtime.startActivation.mockImplementation(async spec => {
        const worker = { sessionID: spec.childId };
        const file_path = uncPath + '/drivers/uart/native.h';
        const write = await fsTool.execute({ op: 'write', file_path, content: '#define find_device rt_device_find\n' }, worker);
        expect(write.content, write.content).toContain(linuxWorkdir + '/drivers/uart/native.h');
        const read = await fsTool.execute({ op: 'grep', path: 'drivers', pattern: 'rt_device_find' }, worker);
        expect(read.content).toContain('native.h');
        await expect(fsTool.execute({ op: 'write', file_path: 'other.c', content: 'no' }, worker)).rejects.toThrow('写域越界');
        return { childId: spec.childId, result: Promise.resolve(ok), dispose: async () => {} };
      });
      const wave = await manager.runWave({ ctx, parentAgent: agent, target, plan: writePlan });
      expect(wave.ok, wave.workers[0]?.error).toBe(true);
      expect(wave.auditWarnings.join('')).toContain('rt_device_find');
    } finally {
      if (path.win32.dirname(uncPath) === tmp && /^drvport-worker-[a-zA-Z0-9]{6}$/.test(path.win32.basename(uncPath))) {
        fs.rmSync(uncPath, { recursive: true, force: true });
      }
    }
  }, 30_000);

  it('surfaces audit failures without passing out-of-scope reports to the scanner', async () => {
    const { runtime, run } = host();
    vi.mocked(status.queryRunStatus).mockResolvedValue({ ...active, stepId: 'driver-port' });
    const scan = vi.spyOn(bridge, 'execArgvInTarget').mockResolvedValue({ exitCode: 1, stdout: '', stderr: 'failure' });
    runtime.startActivation.mockImplementation(async spec => ({
      childId: spec.childId, result: Promise.resolve({
        ...ok, structured: { status: 'completed', summary: 'done', changed_files: ['../outside.c'] },
      }), dispose: async () => {},
    }));
    const wave = await run(writePlan);
    expect(wave.ok).toBe(false);
    expect(wave.auditWarnings.join('')).toContain('扫描失败');
    expect(scan.mock.calls[0][2]?.input).toBe(JSON.stringify({ paths: ['drivers/uart'] }));
  });
});
