import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { ToolDefinition, ToolRegistry, ToolRunContext } from '@deepseek-ai/dsh-tools';
import { ToolsService } from '@deepseek-ai/dsh-tools';
import type { SubagentActivationSpec, SubagentResult } from '@deepseek-ai/dsh-subagent';
import * as plugin from '../src/index.js';
import { setActiveConfig } from '../src/config.js';
import { installDrvportPack, runHm2bRunner } from '../src/drvport/installer.js';
import {
  classifyAgentError,
  createIdleState,
  defaultRuntime,
  guardToolCall,
  handleAgentError,
  handleTurnStopping,
  hasPotentialWriteTarget,
  markSessionProgress,
  registerDrvportHooks,
} from '../src/drvport/hooks.js';
import {
  DrvportParallelManager,
  drvportParallelManager,
  getParallelSettingsFilePath,
  RECOMMENDED_PARALLEL_STEPS,
  validateParallelPlan,
  WRITE_FORBIDDEN_STEPS,
} from '../src/drvport/parallel.js';
import { checkWorkerTool } from '../src/drvport/parallel-policy.js';
import { createDrvportParallelToolDefinition } from '../src/drvport/parallel-tool.js';
import * as statusMod from '../src/drvport/status.js';
import { registerAllTools } from '../src/dsh/register-tools.js';
import { DevecoPanelService } from '../src/panel/service.js';
import * as bridge from '../src/wsl/bridge.js';
import * as targetMod from '../src/wsl/target.js';
import { listWslDistrosAsync, pickDefaultWslDistro, toWslUncPath } from '../src/wsl/target.js';
import {
  buildInlineParallelTriggerHint,
  buildInlineStepContractHint,
  createWslFsTool,
} from '../src/wsl/tools.js';

const tempDirs: string[] = [];

function mkTmp(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

beforeEach(() => {
  setActiveConfig({ enableWslBridge: false, enableParallelSubagents: true });
});

afterEach(async () => {
  vi.restoreAllMocks();
  setActiveConfig();
  await drvportParallelManager.reset();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore Windows cleanup races
    }
  }
});

describe('Unattended drvport resilience & full-batch migration fixes', () => {
  it('dedups same-step bursts via turnBoundaryOf.lastStepStartSeq, allows multi-step same-turn steers, resets stalls on progress, and never throws when agents service is absent', async () => {
    const tmpDir = mkTmp('dsh-stepseq-');
    expect(installDrvportPack(tmpDir).ok).toBe(true);
    const sessionId = 'sess-stepseq-1';
    const input = 'd21x https://example.com/vendor https://example.com/target';
    const started = await runHm2bRunner(tmpDir, ['run', '--input', input, '--session-id', sessionId, '--json', '--allow-local-gates']);
    expect(started.exitCode, started.stderr).toBe(0);

    // 1. Real Cordis Context WITHOUT injecting `agents` service — must not throw on turn-stopping
    const bareCtx = new Context();
    (bareCtx as any).provide('workingDirectory');
    (bareCtx as any).set('workingDirectory', { get: () => tmpDir });
    let stepSeq = 10;
    const steeredViaHook: string[] = [];
    const disposeBare = registerDrvportHooks(bareCtx);
    await (bareCtx as any).serial('agent/turn-stopping', {
      agent: { id: sessionId, session: { id: sessionId }, steer: (m: any) => steeredViaHook.push(m.content[0].text) },
      turn: 6,
      signal: new AbortController().signal,
    });
    expect(steeredViaHook).toHaveLength(1);
    disposeBare();

    // 2. Context WITH `agents.turnBoundaryOf` advancing stepSeq within the SAME turn (turn=6)
    const ctx = new Context();
    (ctx as any).provide('workingDirectory');
    (ctx as any).set('workingDirectory', { get: () => tmpDir });
    (ctx as any).provide('agents');
    (ctx as any).set('agents', {
      turnBoundaryOf: () => ({ openTurnStartSeq: 1, lastStepStartSeq: stepSeq, lastStepBoundary: null, lastTurn: 6 }),
    });
    const steeredSameTurn: string[] = [];
    const disposeHooks = registerDrvportHooks(ctx);
    const fakeAgent = {
      id: sessionId,
      session: { id: sessionId },
      steer: (m: any) => steeredSameTurn.push(m.content[0].text),
    };

    // Turn 6, stepSeq=10 -> wakes (#1)
    await (ctx as any).serial('agent/turn-stopping', { agent: fakeAgent, turn: 6, signal: new AbortController().signal });
    expect(steeredSameTurn).toHaveLength(1);

    // Exact same (turn=6, stepSeq=10) duplicate burst -> dropped!
    await (ctx as any).serial('agent/turn-stopping', { agent: fakeAgent, turn: 6, signal: new AbortController().signal });
    expect(steeredSameTurn).toHaveLength(1);

    // Same turn=6, NEW stepSeq=15 (agent.steer ran another step inside turn 6) -> wakes (#2 with anti-stall)!
    stepSeq = 15;
    await (ctx as any).serial('agent/turn-stopping', { agent: fakeAgent, turn: 6, signal: new AbortController().signal });
    expect(steeredSameTurn).toHaveLength(2);
    expect(steeredSameTurn[1]).toContain('防卡死续推指令');
    expect(steeredSameTurn[1]).toContain('Plan A');
    disposeHooks();

    // 3. Progress-reset anti-stall + post-shim queryRunStatus fallback
    const state = createIdleState();
    const runtime = defaultRuntime({ projectRoot: tmpDir });
    const steered: string[] = [];

    // 5 wakes in a row with progress between each wake MUST NOT hit perStepCap=2 and MUST NOT falsely warn of stall!
    for (let i = 1; i <= 5; i += 1) {
      if (i > 1) markSessionProgress(state);
      const res = await handleTurnStopping({
        sessionId,
        steer: (t) => { steered.push(t); },
        state,
        runtime,
        turn: 10,
        stepSeq: 100 + i,
        perStepCap: 2,
        retryDelaysMs: [],
      });
      expect(res.injected, JSON.stringify(res)).toBe(true);
      expect(steered.at(-1)).not.toContain('防卡死续推指令');
    }

    // Two consecutive zero-progress wakes -> 1st warns, 2nd caps cleanly
    const stall1 = await handleTurnStopping({
      sessionId,
      steer: (t) => { steered.push(t); },
      state,
      runtime,
      turn: 10,
      stepSeq: 201,
      perStepCap: 2,
      retryDelaysMs: [],
    });
    expect(stall1.injected).toBe(true);
    expect(steered.at(-1)).toContain('防卡死续推指令');

    const stall2 = await handleTurnStopping({
      sessionId,
      steer: (t) => { steered.push(t); },
      state,
      runtime,
      turn: 10,
      stepSeq: 202,
      perStepCap: 2,
      retryDelaysMs: [],
    });
    expect(stall2.injected).toBe(false);
    expect(stall2.reason).toBe('step-capped');

    // 4. Post-shim queryRunStatus returning null falls back to before.runId/stepId instead of dropping as unresolved-run
    const fallbackState = createIdleState();
    const origQuery = statusMod.queryRunStatus;
    let queryCalls = 0;
    vi.spyOn(statusMod, 'queryRunStatus').mockImplementation(async (t, sid, sig, opts) => {
      queryCalls += 1;
      if (queryCalls === 1) {
        return { runId: 'R-FALLBACK', sessionId: sid, stepId: 'driver-port', runStatus: 'running', stepStatus: 'active', agent: 'drvport-architect' };
      }
      return null;
    });
    vi.spyOn(bridge, 'runHookShimInTarget').mockResolvedValueOnce({
      exitCode: 0,
      stdout: 'Continue with `node .hm2b/bin/hm2b.js submit --step build`',
      stderr: '',
    });
    const fallbackRes = await handleTurnStopping({
      sessionId,
      steer: () => {},
      state: fallbackState,
      runtime,
      turn: 20,
      stepSeq: 300,
      retryDelaysMs: [],
    });
    expect(fallbackRes.injected).toBe(true);
    expect(fallbackRes.runId).toBe('R-FALLBACK');
    expect(fallbackRes.stepId).toBe('build');
    expect(queryCalls).toBe(2);
    void origQuery;
  }, 60_000);

  it('recovers transient agent/error via bounded backoff followup and cleanly pauses hm2b on permanent or exhausted errors', async () => {
    const tmpDir = mkTmp('dsh-agent-err-');
    expect(installDrvportPack(tmpDir).ok).toBe(true);
    const sessionId = 'sess-err-rec-1';
    const input = 'd21x https://example.com/vendor https://example.com/target';
    const started = await runHm2bRunner(tmpDir, ['run', '--input', input, '--session-id', sessionId, '--json', '--allow-local-gates']);
    expect(started.exitCode, started.stderr).toBe(0);

    expect(classifyAgentError(Object.assign(new Error('Request aborted'), { name: 'AbortError' }))).toBe('cancelled');
    expect(classifyAgentError(Object.assign(new Error('Invalid API key'), { status: 401 }))).toBe('permanent');
    expect(classifyAgentError(new Error('503 Service Unavailable: upstream overloaded'))).toBe('transient');

    const state = createIdleState();
    const runtime = defaultRuntime({ projectRoot: tmpDir });
    const followups: string[] = [];
    let idleAwaited = false;

    // 1. Cancelled error -> ignored
    const rCancel = await handleAgentError({
      sessionId,
      error: Object.assign(new Error('user aborted'), { name: 'AbortError' }),
      followup: (t) => { followups.push(t); },
      state,
      runtime,
      retryDelaysMs: [10],
    });
    expect(rCancel.action).toBe('ignored');
    expect(followups).toHaveLength(0);

    // 2. Transient error -> waits for idle, retries via followup
    const rRetry = await handleAgentError({
      sessionId,
      error: new Error('ECONNRESET: stream dropped'),
      followup: (t) => { followups.push(t); },
      whenIdle: async () => { idleAwaited = true; },
      getStatus: () => 'idle',
      state,
      runtime,
      maxRetries: 1,
      retryDelaysMs: [10],
    });
    expect(rRetry.action).toBe('retried');
    expect(rRetry.attempt).toBe(1);
    expect(idleAwaited).toBe(true);
    expect(followups).toHaveLength(1);
    expect(followups[0]).toContain('自动错误恢复');

    // 3. Second transient error exceeds maxRetries=1 -> cleanly pauses the real hm2b run!
    const rPause = await handleAgentError({
      sessionId,
      error: new Error('502 Bad Gateway'),
      followup: (t) => { followups.push(t); },
      state,
      runtime,
      maxRetries: 1,
      retryDelaysMs: [10],
    });
    expect(rPause.action).toBe('paused');
    expect(rPause.reason).toBe('paused-retries-exhausted');

    const st = await statusMod.queryRunStatus(runtime.target, sessionId, undefined, { retryDelaysMs: [] });
    expect(st?.runStatus).toBe('paused');
  }, 30_000);

  it('forbids parallel scoped_write for cases and integrate and emits burn/closeout contract hints', () => {
    expect(RECOMMENDED_PARALLEL_STEPS).not.toHaveProperty('cases');
    expect(RECOMMENDED_PARALLEL_STEPS).not.toHaveProperty('integrate');
    expect(WRITE_FORBIDDEN_STEPS.has('cases')).toBe(true);
    expect(WRITE_FORBIDDEN_STEPS.has('integrate')).toBe(true);

    for (const stepId of ['cases', 'integrate']) {
      const check = validateParallelPlan({
        stepId,
        mode: 'scoped_write',
        shards: [{ shardId: 's1', task: 'run', writePaths: ['code/sdk/bsp/artinchip/drv/uart'] }],
      });
      expect(check.ok).toBe(false);
      expect(check.errors.join('\n')).toContain('独占步骤');

      expect(
        buildInlineParallelTriggerHint(
          'node .hm2b/bin/hm2b.js submit --step build',
          `run/R1 running step/${stepId}\n`,
        ),
      ).toBeNull();
    }

    const burnHint = buildInlineStepContractHint(
      'node .hm2b/bin/hm2b.js submit --step serial',
      'run/R1 running step/burn\n',
    );
    expect(burnHint).toContain('bench-lock');
    expect(burnHint).toContain('burn_approval');
    expect(burnHint).toContain('$SDK/.config');
    expect(burnHint).toContain('output/<variant>/.config');
    expect(burnHint).toContain('--skip-reload');
    expect(burnHint).toContain('serialhub');

    const casesHint = buildInlineStepContractHint(
      'node .hm2b/bin/hm2b.js submit --step burn',
      'run/R1 running step/cases\n',
    );
    expect(casesHint).toContain('单边 native FAIL');
    expect(casesHint).toContain('双边均受限');

    const closeoutHint = buildInlineStepContractHint(
      'node .hm2b/bin/hm2b.js submit --step handoff',
      'run/R1 running step/closeout\n',
    );
    expect(closeoutHint).toContain('facts.final: true');
    expect(closeoutHint).toContain('trim_note');
    expect(closeoutHint).toContain('"batch"');
  });

  it('splits handoff_notes vs hard_blockers, isolates single-driver hardware blockers, surfaces editedFiles on failure, and reconciles formatting quirks', async () => {
    const tmpWs = mkTmp('dsh-handoff-');
    fs.mkdirSync(path.join(tmpWs, 'code', 'sdk', 'bsp', 'artinchip', 'drv', 'uart'), { recursive: true });
    fs.mkdirSync(path.join(tmpWs, 'code', 'sdk', 'bsp', 'artinchip', 'drv', 'audio'), { recursive: true });
    fs.mkdirSync(path.join(tmpWs, 'code', 'sdk', 'bsp', 'artinchip', 'drv', 'spi'), { recursive: true });

    vi.spyOn(statusMod, 'queryRunStatus').mockResolvedValue({
      runId: 'R-HANDOFF',
      sessionId: 'lead-handoff',
      stepId: 'driver-port',
      runStatus: 'running',
      stepStatus: 'active',
      agent: 'drvport-architect',
    });

    const fsTool = createWslFsTool(tmpWs);
    const mockProvider = {
      name: 'in-process',
      continuable: true,
      inheritsParentContext: false,
      capabilities: { agentOptions: false, agentPreset: false, outputSchema: true, depthLimit: true },
    };

    let scenario: 'handoff_ok' | 'hard_blocker' | 'dirty_failure' = 'handoff_ok';
    const mockSubagents = {
      maxActiveSubagents: 4,
      resolveMaxDepth: () => 1,
      getProvider: (name: string) => (name === 'in-process' ? mockProvider : undefined),
      startActivation: async (spec: SubagentActivationSpec) => {
        const shardId = spec.label.split(':')[1];
        const childId = spec.childId;
        if (scenario === 'handoff_ok') {
          await fsTool.execute(
            {
              op: 'write',
              file_path: 'code/sdk/bsp/artinchip/drv/uart/drv_uart_native.c',
              content: '// uart native\n',
            },
            { sessionID: childId } as never,
          );
          const res: SubagentResult = {
            stopReason: 'completed',
            output: [],
            structured: {
              status: 'completed',
              shard_id: shardId,
              drivers: ['uart'],
              // Self-reported bare filename formatting quirk -> reconciled against authoritative editedFiles!
              changed_files: ['drv_uart_native.c'],
              summary: 'uart native ported',
              handoff_notes: ['在顶层 SConscript 添加 Glob', '主控执行 scons 与 nm 纯度扫描'],
              hard_blockers: [],
            },
          };
          return { childId, result: Promise.resolve(res), dispose: async () => {} };
        }
        if (scenario === 'hard_blocker') {
          const res: SubagentResult =
            shardId === 'drv-uart'
              ? {
                  stopReason: 'completed',
                  output: [],
                  structured: {
                    status: 'completed',
                    shard_id: 'drv-uart',
                    drivers: ['uart'],
                    summary: 'uart ok',
                    handoff_notes: ['run scons'],
                    hard_blockers: [],
                  },
                }
              : {
                  stopReason: 'completed',
                  output: [],
                  structured: {
                    status: 'blocked',
                    shard_id: 'drv-audio',
                    drivers: ['audio'],
                    summary: 'board lacks audio codec',
                    hard_blockers: ['原理图未焊接音频编解码器 IC'],
                    blocker_type: 'hardware_missing',
                  },
                };
          return { childId, result: Promise.resolve(res), dispose: async () => {} };
        }
        // scenario === 'dirty_failure': worker writes to disk then hits max-tokens!
        await fsTool.execute(
          {
            op: 'write',
            file_path: 'code/sdk/bsp/artinchip/drv/spi/drv_spi_native.c',
            content: '// half written\n',
          },
          { sessionID: childId } as never,
        );
        return {
          childId,
          result: Promise.resolve({ stopReason: 'max-tokens', output: [] } as SubagentResult),
          dispose: async () => {},
        };
      },
    };

    const ctx = {
      get: (name: string) =>
        name === 'subagents'
          ? mockSubagents
          : name === 'workingDirectory'
            ? { get: () => tmpWs }
            : undefined,
    } as unknown as Context;
    const parentAgent = { id: 'lead-handoff', session: { id: 'lead-handoff' } } as unknown as Agent;
    const tool = createDrvportParallelToolDefinition(ctx);

    // Case 1: handoff_notes keeps status=completed, bare filename quirk reconciled
    scenario = 'handoff_ok';
    const out1 = (await tool.execute(
      {
        action: 'run',
        step_id: 'driver-port',
        mode: 'scoped_write',
        shards: [
          {
            shard_id: 'drv-uart',
            task: 'port uart',
            drivers: ['uart'],
            write_paths: ['code/sdk/bsp/artinchip/drv/uart'],
          },
        ],
      },
      { agent: parentAgent, signal: new AbortController().signal } as ToolRunContext,
    )) as { text: string };
    expect(out1.text).toContain('成功 1/1，阻塞 0，失败 0');
    expect(out1.text).toContain('主控交接事项（handoff_notes）');
    expect(out1.text).toContain('code/sdk/bsp/artinchip/drv/uart/drv_uart_native.c');

    // Case 2: single-driver hardware_missing blocker isolates blocked shard and advances completed shard
    scenario = 'hard_blocker';
    const out2 = (await tool.execute(
      {
        action: 'run',
        step_id: 'driver-port',
        mode: 'scoped_write',
        shards: [
          {
            shard_id: 'drv-uart',
            task: 'port uart',
            drivers: ['uart'],
            write_paths: ['code/sdk/bsp/artinchip/drv/uart'],
          },
          {
            shard_id: 'drv-audio',
            task: 'port audio',
            drivers: ['audio'],
            write_paths: ['code/sdk/bsp/artinchip/drv/audio'],
          },
        ],
      },
      { agent: parentAgent, signal: new AbortController().signal } as ToolRunContext,
    )) as { text: string };
    expect(out2.text).toContain('成功 1/2，阻塞 1');
    expect(out2.text).toContain('hardware_missing');
    expect(out2.text).toContain('保留并直接推进其余正常完成分片');
    expect(out2.text).toContain('drv-uart');

    // Case 3: max-tokens failure STILL surfaces authoritative disk-written editedFiles + dirty warning!
    scenario = 'dirty_failure';
    const out3 = (await tool.execute(
      {
        action: 'run',
        step_id: 'driver-port',
        mode: 'scoped_write',
        shards: [
          {
            shard_id: 'drv-spi',
            task: 'port spi',
            drivers: ['spi'],
            write_paths: ['code/sdk/bsp/artinchip/drv/spi'],
          },
        ],
      },
      { agent: parentAgent, signal: new AbortController().signal } as ToolRunContext,
    )) as { text: string };
    expect(out3.text).toContain('code/sdk/bsp/artinchip/drv/spi/drv_spi_native.c');
    expect(out3.text).toContain('untouched_proof');
  });

  it('validates write_paths against real fetch.json facts.repo_dir, fetch-probe.json SDK_ROOT, and parent directory existence', async () => {
    const tmpWs = mkTmp('dsh-sdk-prefix-');
    fs.mkdirSync(path.join(tmpWs, '.drvport', 'evidence'), { recursive: true });
    fs.mkdirSync(path.join(tmpWs, 'code', 'luban-lite-d21x', 'bsp', 'artinchip', 'drv', 'uart'), { recursive: true });
    fs.writeFileSync(
      path.join(tmpWs, '.drvport', 'evidence', 'fetch.json'),
      JSON.stringify({
        schema: 'hm2b.evidence/v2',
        step: 'fetch',
        facts: { repo_dir: 'code/luban-lite-d21x' },
      }),
      'utf8',
    );

    vi.spyOn(statusMod, 'queryRunStatus').mockResolvedValue({
      runId: 'R-SDK',
      sessionId: 'lead-sdk',
      stepId: 'driver-port',
      runStatus: 'running',
      stepStatus: 'active',
      agent: 'drvport-architect',
    });

    const startActivation = vi.fn();
    const ctx = {
      get: (name: string) =>
        name === 'subagents'
          ? {
              maxActiveSubagents: 4,
              resolveMaxDepth: () => 1,
              getProvider: (n: string) =>
                n === 'in-process'
                  ? { name: n, continuable: true, capabilities: { depthLimit: true, outputSchema: true } }
                  : undefined,
              startActivation,
            }
          : undefined,
    } as unknown as Context;
    const target = { mode: 'local' as const, linuxWorkdir: tmpWs, hostWorkspaceDir: tmpWs, source: 'local' as const };
    const parentAgent = { id: 'lead-sdk' } as unknown as Agent;

    // 1. Bare `bsp/artinchip/drv/uart` (missing `code/luban-lite-d21x/` prefix from facts.repo_dir) MUST be rejected before spawning any worker!
    const badPrefix = await drvportParallelManager.runWave({
      ctx,
      parentAgent,
      target,
      plan: {
        stepId: 'driver-port',
        mode: 'scoped_write',
        shards: [{ shardId: 's-uart', task: 'port uart', drivers: ['uart'], writePaths: ['bsp/artinchip/drv/uart'] }],
      },
    });
    expect(badPrefix.ok).toBe(false);
    expect(badPrefix.error).toContain('缺少 SDK 路径前缀 "code/luban-lite-d21x/"');
    expect(badPrefix.error).toContain('code/luban-lite-d21x/bsp/artinchip/drv/uart');
    expect(startActivation).not.toHaveBeenCalled();

    // 2. Non-existent nested path whose parent does not exist MUST be rejected
    const missingDir = await drvportParallelManager.runWave({
      ctx,
      parentAgent,
      target,
      plan: {
        stepId: 'driver-port',
        mode: 'scoped_write',
        shards: [
          {
            shardId: 's-ghost',
            task: 'port ghost',
            drivers: ['ghost'],
            writePaths: ['code/luban-lite-d21x/bsp/artinchip/drv/nonexistent/subdir/file.c'],
          },
        ],
      },
    });
    expect(missingDir.ok).toBe(false);
    expect(missingDir.error).toContain('写域目录不存在');
    expect(startActivation).not.toHaveBeenCalled();

    // 3. Fallback to `.drvport/fetch-probe.json` `SDK_ROOT` when fetch.json lacks repo_dir
    fs.rmSync(path.join(tmpWs, '.drvport', 'evidence', 'fetch.json'));
    fs.writeFileSync(
      path.join(tmpWs, '.drvport', 'fetch-probe.json'),
      JSON.stringify({ CHIP: 'd21x', SDK_ROOT: path.join(tmpWs, 'code', 'luban-lite-d21x') }),
      'utf8',
    );
    const badPrefixFromProbe = await drvportParallelManager.runWave({
      ctx,
      parentAgent,
      target,
      plan: {
        stepId: 'driver-port',
        mode: 'scoped_write',
        shards: [{ shardId: 's-uart', task: 'port uart', drivers: ['uart'], writePaths: ['bsp/artinchip/drv/uart'] }],
      },
    });
    expect(badPrefixFromProbe.ok).toBe(false);
    expect(badPrefixFromProbe.error).toContain('缺少 SDK 路径前缀 "code/luban-lite-d21x/"');

    // 4. Valid `code/luban-lite-d21x/bsp/artinchip/drv/uart` passes preflight validation
    const valid = validateParallelPlan(
      {
        stepId: 'driver-port',
        mode: 'scoped_write',
        shards: [{ shardId: 's-uart', task: 'port uart', drivers: ['uart'], writePaths: ['code/luban-lite-d21x/bsp/artinchip/drv/uart'] }],
      },
      target,
      undefined,
      {
        sdkPrefix: 'code/luban-lite-d21x',
        hasFetchEvidence: true,
        existingPaths: new Set(['code/luban-lite-d21x/bsp/artinchip/drv/uart', 'code/luban-lite-d21x/bsp/artinchip/drv']),
      },
    );
    expect(valid.ok).toBe(true);
  });

  it('restricts visible tools via real @deepseek-ai/dsh-tools ToolsService on agent/created without failing on child-owned structured_output or PTC mode', async () => {
    // 1. Real `@deepseek-ai/dsh-tools` ToolsService + real `@deepseek-ai/dsh-scope` createScope test:
    //    child-owned `structured_output` must NOT throw in `restrict({ allow })`!
    const rootCtx = new Context();
    (rootCtx as any).provide('systemPrompt');
    (rootCtx as any).set('systemPrompt', {
      tools: () => () => {},
      section: () => () => {},
      getSectionOrder: () => 0,
    });
    const toolsFork = rootCtx.plugin(ToolsService);
    await new Promise((r) => setImmediate(r));
    const toolsSvc = (rootCtx as unknown as { get: (k: string) => ToolsService }).get('tools');
    expect(toolsSvc).toBeDefined();

    // Mount a minimal native root registry on the real ToolsService
    const included: Array<Pick<ToolRegistry, 'get' | 'getAll'>> = [];
    toolsSvc.setRoot({
      register: () => () => {},
      include(reg) {
        included.push(reg);
        return () => {
          const i = included.indexOf(reg);
          if (i >= 0) included.splice(i, 1);
        };
      },
      get: (n, s) => included.map((r) => r.get(n, s)).find(Boolean),
      getAll: (s) => included.flatMap((r) => r.getAll(s)),
    });

    const mkTool = (name: string): ToolDefinition => ({
      name,
      description: name,
      parameters: { type: 'object', properties: {} },
      output: { schema: { type: 'object', properties: {} }, render: () => [] },
      execute: async () => ({}),
    });
    for (const name of ['oh_wsl_fs', 'oh_wsl_exec', 'oh_drvport_parallel', 'oh_flash_device', 'bash', 'read', 'skill']) {
      toolsSvc.register(mkTool(name));
    }

    const localReq = createRequire(import.meta.url);
    const dshToolsPkg = localReq.resolve('@deepseek-ai/dsh-tools/package.json');
    const reqFromDshTools = createRequire(dshToolsPkg);
    const dshScopeMod = (await import(pathToFileURL(reqFromDshTools.resolve('@deepseek-ai/dsh-scope')).href)) as {
      createScope: (ctx: Context, key: object) => { ctx: Context; dispose: () => Promise<void> };
    };

    const disposeHooks = registerDrvportHooks(rootCtx);
    const workerId = 'worker-real-restrict-1';
    const workerAgent = { id: workerId } as unknown as Agent;
    const workerScope = dshScopeMod.createScope(rootCtx, workerAgent);
    (workerAgent as any).ctx = workerScope.ctx;
    // Register child-owned `structured_output` on `workerScope.ctx` exactly like `dsh-subagent` does!
    (workerScope.ctx as unknown as { get: (k: string) => ToolsService }).get('tools').register(mkTool('structured_output'));

    const leadAgent = { id: 'lead-real-1' } as unknown as Agent;
    const leadScope = dshScopeMod.createScope(rootCtx, leadAgent);
    (leadAgent as any).ctx = leadScope.ctx;

    (drvportParallelManager as any).activeByChildId.set(workerId, { shardId: 's1' });
    try {
      await (rootCtx as any).serial('agent/created', { agent: workerAgent, source: 'startup' });
      await (rootCtx as any).serial('agent/created', { agent: leadAgent, source: 'startup' });

      // Worker sees ONLY allowed inherited tools + its own `structured_output`; ALL shell/exec/flash/parallel tools are hidden!
      const workerVisibleNames = toolsSvc.getAll(workerAgent).map((t) => t.name).sort();
      expect(workerVisibleNames).toEqual(['oh_wsl_fs', 'read', 'skill', 'structured_output']);

      // Lead agent is completely unaffected
      const leadVisibleNames = toolsSvc.getAll(leadAgent).map((t) => t.name);
      expect(leadVisibleNames).toContain('oh_wsl_exec');
      expect(leadVisibleNames).toContain('oh_drvport_parallel');
      expect(leadVisibleNames).toContain('bash');

      // 2. PTC mode test (`getAll(agent)` returns only `run_code`): falls back cleanly to `restrict({ deny: [...] })`
      const ptcRestrictCalls: unknown[] = [];
      const ptcWorkerId = 'worker-ptc-1';
      (drvportParallelManager as any).activeByChildId.set(ptcWorkerId, { shardId: 's-ptc' });
      try {
        await (rootCtx as any).serial('agent/created', {
          agent: {
            id: ptcWorkerId,
            ctx: {
              get: (name: string) =>
                name === 'tools'
                  ? {
                      getAll: () => [{ name: 'run_code' }],
                      restrict: (filter: unknown) => {
                        ptcRestrictCalls.push(filter);
                        return () => {};
                      },
                    }
                  : undefined,
            },
          },
          source: 'startup',
        });
        expect(ptcRestrictCalls).toHaveLength(1);
        const ptcFilter = ptcRestrictCalls[0] as { deny?: string[] };
        expect(Array.isArray(ptcFilter.deny)).toBe(true);
        expect(ptcFilter.deny).toContain('oh_wsl_exec');
        expect(ptcFilter.deny).toContain('oh_drvport_parallel');
        expect(ptcFilter.deny).toContain('bash');
      } finally {
        (drvportParallelManager as any).activeByChildId.delete(ptcWorkerId);
      }
    } finally {
      (drvportParallelManager as any).activeByChildId.delete(workerId);
      disposeHooks();
      await workerScope.dispose();
      await leadScope.dispose();
      await toolsFork.dispose();
    }
  });

  it('preserves literal $& and $$ in oh_wsl_fs edit and marks oh_wsl_fs read ops concurrency-safe', async () => {
    const tmpWs = mkTmp('dsh-wslfs-dollar-');
    const targetFile = path.join(tmpWs, 'Makefile.inc');
    fs.writeFileSync(targetFile, 'FLAGS = PLACEHOLDER\n', 'utf8');

    const fsTool = createWslFsTool(tmpWs);
    const editRes = await fsTool.execute({
      op: 'edit',
      file_path: 'Makefile.inc',
      old_string: 'PLACEHOLDER',
      new_string: '$$ORIGIN/$&/$`/$1',
    });
    expect(editRes.content).toContain('已更新');
    expect(fs.readFileSync(targetFile, 'utf8')).toBe('FLAGS = $$ORIGIN/$&/$`/$1\n');

    // Verify `isConcurrencySafe` is forwarded through `adaptToolFactory` and `registerAllTools`
    const registered = new Map<string, ToolDefinition>();
    const ctx = {
      tools: {
        register: (def: ToolDefinition) => {
          registered.set(def.name, def);
          return () => registered.delete(def.name);
        },
      },
    } as unknown as Context;
    const disposeTools = registerAllTools(ctx);
    const wslFsDef = registered.get('oh_wsl_fs');
    expect(wslFsDef).toBeDefined();
    expect(typeof wslFsDef?.isConcurrencySafe).toBe('function');
    expect(wslFsDef!.isConcurrencySafe!({ op: 'read', file_path: 'a.c' })).toBe(true);
    expect(wslFsDef!.isConcurrencySafe!({ op: 'list', file_path: '.' })).toBe(true);
    expect(wslFsDef!.isConcurrencySafe!({ op: 'glob', pattern: '*.c' })).toBe(true);
    expect(wslFsDef!.isConcurrencySafe!({ op: 'grep', pattern: 'rt_' })).toBe(true);
    expect(wslFsDef!.isConcurrencySafe!({ op: 'write', file_path: 'a.c', content: 'x' })).toBe(false);
    expect(wslFsDef!.isConcurrencySafe!({ op: 'edit', file_path: 'a.c', old_string: 'a', new_string: 'b' })).toBe(false);
    disposeTools();
  });

  it('persists /hm2b-parallel settings to disk across manager instances and sessions in the same workspace', () => {
    const wsDir = mkTmp('dsh-par-persist-');
    const m1 = new DrvportParallelManager();
    m1.updateSettings('sess-before-restart', { enabled: true, maxConcurrency: 6, timeoutSec: 3600 }, wsDir);
    expect(fs.existsSync(getParallelSettingsFilePath())).toBe(true);

    // Brand new manager instance (simulating DSH restart) restores settings for BOTH same session AND new session in same workspace
    const m2 = new DrvportParallelManager();
    expect(m2.getSettings('sess-before-restart', wsDir)).toEqual({
      enabled: true,
      maxConcurrency: 6,
      timeoutSec: 3600,
    });
    expect(m2.getSettings('sess-after-restart-new', wsDir)).toEqual({
      enabled: true,
      maxConcurrency: 6,
      timeoutSec: 3600,
    });
  });

  it('fast-paths guardToolCall for pathless/shell calls, debounces worker-activity panel refreshes, and passes --session-id in /hm2b-pause & /hm2b-cancel', async () => {
    const tmpDir = mkTmp('dsh-fastguard-');
    expect(installDrvportPack(tmpDir).ok).toBe(true);
    const shimSpy = vi.spyOn(bridge, 'runHookShimInTarget');
    const runtime = defaultRuntime({ projectRoot: tmpDir });

    expect(hasPotentialWriteTarget('oh_wsl_exec', { command: 'scons -j8' })).toBe(false);
    expect(hasPotentialWriteTarget('bash', { command: 'cat .hm2b/latest.json' })).toBe(false);
    expect(hasPotentialWriteTarget('oh_drvport_parallel', { action: 'run', step_id: 'driver-port' })).toBe(false);
    expect(hasPotentialWriteTarget('write_file', { file_path: '.hm2b/latest.json' })).toBe(true);
    expect(hasPotentialWriteTarget('apply_patch', { patch: '*** Update File: .hm2b/latest.json\n' })).toBe(true);

    // Pathless shell/tool calls MUST NOT spawn hook.mjs!
    expect((await guardToolCall({ toolName: 'oh_wsl_exec', toolInput: { command: 'scons -j8' }, runtime })).blocked).toBe(false);
    expect((await guardToolCall({ toolName: 'oh_drvport_parallel', toolInput: { action: 'status' }, runtime })).blocked).toBe(false);
    expect(shimSpy).not.toHaveBeenCalled();

    // Protected write STILL invokes hook.mjs and blocks!
    const denied = await guardToolCall({
      toolName: 'oh_wsl_fs',
      toolInput: { op: 'write', file_path: '.hm2b/latest.json', content: '{}' },
      runtime,
    });
    expect(denied.blocked).toBe(true);
    expect(shimSpy).toHaveBeenCalledTimes(1);

    // Panel service debounces bursty worker-activity events while delivering wave-finished immediately
    vi.useFakeTimers();
    try {
      const svc = new DevecoPanelService(new Context());
      const ac = new AbortController();
      const frames: Array<{ kind: string; reason?: string }> = [];
      const pump = (async () => {
        for await (const frame of svc.watch('s-deb', ac.signal)) {
          frames.push(frame as any);
        }
      })();
      await vi.advanceTimersByTimeAsync(10);
      expect(frames).toHaveLength(1); // ready
      // Emit 5 rapid worker-activity notifications via parallel manager listener path
      (svc as any).scheduleDebouncedRefresh('s-deb', 'worker-activity:s1', 1500);
      (svc as any).scheduleDebouncedRefresh('s-deb', 'worker-activity:s1', 1500);
      (svc as any).scheduleDebouncedRefresh('s-deb', 'worker-activity:s2', 1500);
      await vi.advanceTimersByTimeAsync(500);
      expect(frames).toHaveLength(1); // still debounced
      await vi.advanceTimersByTimeAsync(1100);
      expect(frames).toHaveLength(2); // coalesced into 1 refresh!
      svc.notifyRefresh('s-deb', 'wave-finished:w1');
      await vi.advanceTimersByTimeAsync(10);
      expect(frames).toHaveLength(3);
      ac.abort();
      await pump;
      svc.dispose();
    } finally {
      vi.useRealTimers();
    }

    // /hm2b-pause executes immediately (zero-LLM, aborts active wave, calls hm2b pause with --session-id, stops busy turn);
    // /hm2b-cancel passes --session-id; /hm2b-resume includes session mismatch check
    const ctx = new Context();
    const cmds = new Map<string, any>();
    (ctx as any).provide('workingDirectory');
    (ctx as any).set('workingDirectory', { get: () => tmpDir });
    (ctx as any).provide('commands');
    (ctx as any).set('commands', {
      register: (def: any) => {
        cmds.set(def.name, def);
        return () => cmds.delete(def.name);
      },
    });
    (ctx as any).provide('tools');
    (ctx as any).set('tools', { register: () => () => {} });
    (ctx as any).provide('skills');
    (ctx as any).set('skills', { registerProvider: () => () => {} });
    const fork = ctx.plugin(plugin, { projectDir: tmpDir, enableWslBridge: false });
    await new Promise((r) => setImmediate(r));

    const injected: string[] = [];
    const cancelCauses: any[] = [];
    const agent = {
      id: 'sess-cmd-hygiene',
      status: 'running',
      cancel: (cause: any) => cancelCauses.push(cause),
      inject: (m: any) => injected.push(m.content[0].text),
      followup: () => {},
    };

    const hm2bSpy = vi.spyOn(bridge, 'runHm2bInTarget').mockResolvedValue({
      exitCode: 0,
      stdout: JSON.stringify({
        ok: true,
        command: 'pause',
        run_id: 'R20261222T022816Z-test01',
        data: { status: 'paused', current_step_id: 'driver-port' },
      }),
      stderr: '',
    });
    const waveSpy = vi.spyOn(drvportParallelManager, 'cancelWaveOrWorker').mockResolvedValue({
      ok: true,
      cancelled: ['c1-gpio', 'c1-cap'],
      message: '已发送中止指令给当前波次全部 2 个活跃分片（c1-gpio, c1-cap）。',
    });

    const pauseRes = await cmds.get('hm2b-pause').handler({
      agent,
      rawInput: '--wait-for-user --note "test"',
      signal: new AbortController().signal,
    });
    expect(pauseRes.kind).toBe('success');
    expect(pauseRes.text).toContain('R20261222T022816Z-test01');
    expect(pauseRes.text).toContain('c1-gpio');
    expect(waveSpy).toHaveBeenCalledWith(expect.anything(), 'sess-cmd-hygiene');
    expect(hm2bSpy).toHaveBeenCalledWith(
      expect.anything(),
      ['pause', '--wait-for-user', '--note', 'test', '--session-id', 'sess-cmd-hygiene', '--json'],
      expect.anything(),
    );
    expect(cancelCauses).toEqual([{ kind: 'user' }]);
    expect(injected).toHaveLength(0);

    hm2bSpy.mockRestore();
    waveSpy.mockRestore();
    agent.status = 'idle';

    await cmds.get('hm2b-cancel').handler({ agent, rawInput: '', signal: new AbortController().signal });
    await cmds.get('hm2b-resume').handler({ agent, rawInput: '', signal: new AbortController().signal });

    expect(injected[0]).toContain('--session-id "sess-cmd-hygiene"');
    expect(injected[1]).toContain('会话一致性核对');
    expect(injected[1]).toContain('sess-cmd-hygiene');

    // checkWorkerTool: allows exact bound distro, rejects mismatched distro, reports valid ops on malformed op, blocks cua_run_code
    const wslPolicy = {
      mode: 'readonly' as const,
      writePaths: [],
      target: {
        mode: 'wsl' as const,
        distro: 'Ubuntu-24.04',
        linuxWorkdir: '/root/work/d21x',
        uncPath: '\\\\wsl.localhost\\Ubuntu-24.04\\root\\work\\d21x',
        hostWorkspaceDir: tmpDir,
        source: 'binding' as const,
      },
    };
    expect(checkWorkerTool(wslPolicy, 'oh_wsl_fs', { distro: 'Ubuntu-24.04', op: 'read', path: 'a.c' }).blocked).toBe(false);
    expect(checkWorkerTool(wslPolicy, 'oh_wsl_fs', { distro: 'Debian', op: 'read', path: 'a.c' }).blocked).toBe(true);
    const badOp = checkWorkerTool(wslPolicy, 'oh_wsl_fs', { op: 'grep">bad', pattern: 'foo' });
    expect(badOp.blocked).toBe(true);
    if (badOp.blocked) {
      expect(badOp.code).toBe('PARALLEL_INVALID_FS_OP');
      expect(badOp.reason).toContain('read/list/glob/grep/write/edit');
    }
    expect(checkWorkerTool(wslPolicy, 'cua_run_code', { code: 'ls' }).blocked).toBe(true);

    // oh_wsl_fs(op="read") streams large files (>4 MB) without loading full file into RAM
    const bigFile = path.join(tmpDir, 'big-scan.txt');
    const lineContent = 'entry-' + 'a'.repeat(120) + '\n';
    fs.writeFileSync(bigFile, lineContent.repeat(75_000)); // ~9.5 MB (> 8 MB seek cap)
    const fsTool = createWslFsTool(tmpDir);
    const headRes = await fsTool.execute({ op: 'read', path: 'big-scan.txt', offset: 1, limit: 3 });
    expect(headRes.content).toContain('1 | entry-');
    expect(headRes.content).toContain('3 | entry-');
    const farRes = await fsTool.execute({ op: 'read', path: 'big-scan.txt', offset: 100_000, limit: 5 });
    expect(farRes.content).toContain('File is');
    expect(farRes.content).toContain('op="grep"');

    await fork.dispose();
  }, 30_000);

  it('kills WSL process group cleanly via Linux timeout --kill-after=5s and enumerates WSL distros asynchronously', async (context) => {
    if (process.platform !== 'win32') return context.skip();
    const distros = await listWslDistrosAsync({ bypassCache: true });
    const distro = pickDefaultWslDistro(distros);
    if (!distro) return context.skip();

    const target = {
      mode: 'wsl' as const,
      distro,
      linuxWorkdir: '/tmp',
      uncPath: toWslUncPath(distro, '/tmp'),
      hostWorkspaceDir: toWslUncPath(distro, '/tmp'),
      source: 'unc-workspace' as const,
    };
    const res = await bridge.execBashInTarget(target, 'sleep 30', { timeoutMs: 1_500 });
    expect(res.timedOut).toBe(true);
    expect(res.exitCode).not.toBe(0);

    // Huge scripts (>16 KB, e.g. SNAPSHOT_PROBE_SCRIPT) must not hit Windows CreateProcess ENAMETOOLONG.
    const bigPad = 'x'.repeat(24_000);
    const bigRes = await bridge.execArgvInTarget(
      target,
      ['node', '-e', `const s = ${JSON.stringify(bigPad)}; process.stdout.write(String(s.length));`],
      { timeoutMs: 10_000 },
    );
    expect(bigRes.exitCode, bigRes.stderr).toBe(0);
    expect(bigRes.stdout).toBe('24000');

    // Stdin payload (`options.input`) must stay intact on fd 0 without duplicating base64 in argv.
    const stdinRes = await bridge.execArgvInTarget(
      target,
      ['node', '-e', 'let d="";process.stdin.on("data",c=>d+=c);process.stdin.on("end",()=>process.stdout.write("echo:"+d));'],
      { input: 'hello-wsl-stdin', timeoutMs: 10_000 },
    );
    expect(stdinRes.exitCode, stdinRes.stderr).toBe(0);
    expect(stdinRes.stdout).toBe('echo:hello-wsl-stdin');

    // Real WSL preflight test with absolute Linux path in `.drvport/evidence/fetch.json` `facts.repo_dir`
    const wslDir = `/tmp/dsh-wsl-preflight-${Date.now()}`;
    const setupRes = await bridge.execBashInTarget(
      target,
      `mkdir -p ${wslDir}/.drvport/evidence ${wslDir}/code/luban-lite-d21x/bsp/artinchip/drv/uart && printf '%s' '{"schema":"hm2b.evidence/v2","step":"fetch","facts":{"repo_dir":"${wslDir}/code/luban-lite-d21x"}}' > ${wslDir}/.drvport/evidence/fetch.json`,
      { timeoutMs: 10_000 },
    );
    expect(setupRes.exitCode, setupRes.stderr).toBe(0);
    try {
      vi.spyOn(statusMod, 'queryRunStatus').mockResolvedValue({
        runId: 'R-WSL-PREFLIGHT',
        sessionId: 'lead-wsl-pre',
        stepId: 'driver-port',
        runStatus: 'running',
        stepStatus: 'active',
        agent: 'drvport-architect',
      });
      const wslTarget = {
        mode: 'wsl' as const,
        distro,
        linuxWorkdir: wslDir,
        uncPath: toWslUncPath(distro, wslDir),
        hostWorkspaceDir: toWslUncPath(distro, wslDir),
        source: 'unc-workspace' as const,
      };
      const wslBad = await drvportParallelManager.runWave({
        ctx: { get: () => undefined } as unknown as Context,
        parentAgent: { id: 'lead-wsl-pre' } as unknown as Agent,
        target: wslTarget,
        plan: {
          stepId: 'driver-port',
          mode: 'scoped_write',
          shards: [{ shardId: 's-uart', task: 'port uart', drivers: ['uart'], writePaths: ['bsp/artinchip/drv/uart'] }],
        },
      });
      expect(wslBad.ok).toBe(false);
      expect(wslBad.error).toContain('缺少 SDK 路径前缀 "code/luban-lite-d21x/"');
    } finally {
      await bridge.execBashInTarget(target, `rm -rf ${wslDir}`, { timeoutMs: 10_000 });
    }
  }, 60_000);

  it('guards against review-found regressions: pre-execute avoids resolveDrvportTarget on read/shell tools, handleAgentError suppresses post-recheck running races, parseWorkerOutput tolerates null optional fields, and buildInlineParallelTriggerHint reads workspace-persisted settings', async () => {
    // 1. tools/pre-execute MUST NOT invoke resolveDrvportTarget for read-only or pathless shell calls
    const resolveSpy = vi.spyOn(targetMod, 'resolveDrvportTarget');
    const hookCtx = new Context();
    const disposeHooks = registerDrvportHooks(hookCtx);
    try {
      const next = vi.fn(async () => ({ kind: 'allow' as const }));
      await (hookCtx as any).waterfall('tools/pre-execute', { name: 'read', arguments: { file_path: '.hm2b/latest.json' }, agent: { id: 'lead-fast' } }, next);
      await (hookCtx as any).waterfall('tools/pre-execute', { name: 'oh_wsl_exec', arguments: { command: 'scons -j8' }, agent: { id: 'lead-fast' } }, next);
      await (hookCtx as any).waterfall('tools/pre-execute', { name: 'oh_wsl_fs', arguments: { op: 'grep', pattern: 'rt_' }, agent: { id: 'lead-fast' } }, next);
      expect(resolveSpy).not.toHaveBeenCalled();
      expect(next).toHaveBeenCalledTimes(3);
    } finally {
      disposeHooks();
      resolveSpy.mockRestore();
    }

    // 2. handleAgentError suppresses duplicate followup if agent becomes `running` during async recheck
    const tmpDir = mkTmp('dsh-err-race-');
    expect(installDrvportPack(tmpDir).ok).toBe(true);
    let agentStatus: 'idle' | 'running' = 'idle';
    let statusCalls = 0;
    vi.spyOn(statusMod, 'queryRunStatus').mockImplementation(async () => {
      statusCalls += 1;
      if (statusCalls === 2) {
        // User manually woke the agent while recheck was in-flight!
        agentStatus = 'running';
      }
      return {
        runId: 'R-RACE',
        sessionId: 'sess-race',
        stepId: 'driver-port',
        runStatus: 'running',
        stepStatus: 'active',
        agent: 'drvport-architect',
      };
    });
    const followups: string[] = [];
    const raceRes = await handleAgentError({
      sessionId: 'sess-race',
      error: new Error('503 temporary error'),
      followup: (t) => { followups.push(t); },
      getStatus: () => agentStatus,
      runtime: defaultRuntime({ projectRoot: tmpDir }),
      retryDelaysMs: [5],
    });
    expect(raceRes.action).toBe('ignored');
    expect(raceRes.reason).toBe('already-running');
    expect(followups).toHaveLength(0);

    // 3. buildInlineParallelTriggerHint respects workspace-persisted `/hm2b-parallel off` in a brand new session
    const wsDir = mkTmp('dsh-hint-persist-');
    drvportParallelManager.updateSettings('sess-old', { enabled: false, maxConcurrency: 2, timeoutSec: 2400 }, wsDir);
    await drvportParallelManager.reset();
    expect(
      buildInlineParallelTriggerHint(
        'node .hm2b/bin/hm2b.js submit --step goal',
        'run/R1 running step/driver-port\n',
        'sess-brand-new',
        wsDir,
      ),
    ).toBeNull();

    // 4. Worker returning `blocker_type: null`, `evidence_draft: null`, and backticked `changed_files` succeeds cleanly
    const tmpWs2 = mkTmp('dsh-null-fields-');
    fs.mkdirSync(path.join(tmpWs2, 'code', 'luban-lite-d21x', 'bsp', 'artinchip', 'drv', 'uart'), { recursive: true });
    vi.spyOn(statusMod, 'queryRunStatus').mockResolvedValue({
      runId: 'R-NULL',
      sessionId: 'lead-null',
      stepId: 'driver-port',
      runStatus: 'running',
      stepStatus: 'active',
      agent: 'drvport-architect',
    });
    const fsTool = createWslFsTool(tmpWs2);
    const waveNull = await drvportParallelManager.runWave({
      ctx: {
        get: (name: string) =>
          name === 'subagents'
            ? {
                maxActiveSubagents: 4,
                resolveMaxDepth: () => 1,
                getProvider: (n: string) =>
                  n === 'in-process'
                    ? { name: n, continuable: true, capabilities: { depthLimit: true, outputSchema: true } }
                    : undefined,
                startActivation: async (spec: SubagentActivationSpec) => {
                  await fsTool.execute(
                    { op: 'write', file_path: 'code/luban-lite-d21x/bsp/artinchip/drv/uart/drv_uart_native.c', content: '// ok\n' },
                    { sessionID: spec.childId } as never,
                  );
                  return {
                    childId: spec.childId,
                    result: Promise.resolve({
                      stopReason: 'completed',
                      output: [],
                      structured: {
                        status: 'completed',
                        shard_id: 's-uart',
                        summary: 'ok',
                        changed_files: ['`drv_uart_native.c`'],
                        blocker_type: null,
                        evidence_draft: null,
                      },
                    } as unknown as SubagentResult),
                    dispose: async () => {},
                  };
                },
              }
            : undefined,
      } as unknown as Context,
      parentAgent: { id: 'lead-null' } as unknown as Agent,
      target: { mode: 'local', linuxWorkdir: tmpWs2, hostWorkspaceDir: tmpWs2, source: 'local' },
      plan: {
        stepId: 'driver-port',
        mode: 'scoped_write',
        shards: [{ shardId: 's-uart', task: 'port', drivers: ['uart'], writePaths: ['code/luban-lite-d21x/bsp/artinchip/drv/uart'] }],
      },
    });
    expect(waveNull.ok, JSON.stringify(waveNull)).toBe(true);
    expect(waveNull.workers[0].changedFiles).toEqual(['code/luban-lite-d21x/bsp/artinchip/drv/uart/drv_uart_native.c']);
  }, 30_000);

  it('persists managed worker identities across manager restarts, locks revived orphan workers to read-only, and blocks Lead send_message bypass', async () => {
    const tmpWs = mkTmp('dsh-orphan-guard-');
    const drvDir = path.join(tmpWs, 'code', 'luban-lite-d21x', 'bsp', 'artinchip', 'drv', 'hrtimer');
    fs.mkdirSync(drvDir, { recursive: true });
    vi.spyOn(statusMod, 'queryRunStatus').mockResolvedValue({
      runId: 'R-ORPHAN-1',
      sessionId: 'lead-orphan',
      stepId: 'driver-port',
      runStatus: 'running',
      stepStatus: 'active',
      agent: 'drvport-architect',
    });

    const m1 = new DrvportParallelManager();
    let capturedChildId = '';
    const wave = await m1.runWave({
      ctx: {
        get: (k: string) =>
          k === 'subagents'
            ? {
                maxActiveSubagents: 4,
                resolveMaxDepth: () => 2,
                getProvider: (name: string) =>
                  name === 'spawn'
                    ? { name: 'spawn', continuable: true, capabilities: { depthLimit: true, outputSchema: true } }
                    : undefined,
                startActivation: async (spec: SubagentActivationSpec) => {
                  capturedChildId = String(spec.childId);
                  return {
                    childId: spec.childId!,
                    name: 'agent-7',
                    result: Promise.resolve({
                      stopReason: 'completed',
                      structured: { status: 'completed', shard_id: 'c1-hrtimer', summary: 'done' },
                    } as unknown as SubagentResult),
                    dispose: async () => {},
                  };
                },
              }
            : undefined,
      } as unknown as Context,
      parentAgent: { id: 'lead-orphan' } as unknown as Agent,
      target: { mode: 'local', linuxWorkdir: tmpWs, hostWorkspaceDir: tmpWs, source: 'local' },
      plan: {
        stepId: 'driver-port',
        mode: 'scoped_write',
        shards: [{ shardId: 'c1-hrtimer', task: 'port', drivers: ['hrtimer'], writePaths: ['code/luban-lite-d21x/bsp/artinchip/drv/hrtimer'] }],
      },
    });
    expect(wave.ok).toBe(true);
    expect(capturedChildId).toBeTruthy();
    expect(m1.isManagedWorker(capturedChildId)).toBe(false);
    expect(m1.isKnownWorker(capturedChildId)).toBe(true);

    // Simulate DSH Desktop restart with a brand-new manager instance
    const m2 = new DrvportParallelManager();
    expect(m2.isManagedWorker(capturedChildId)).toBe(false);
    expect(m2.isKnownWorker(capturedChildId)).toBe(true);

    // Revived orphan worker: blocked from cua_run_code / shell / writes, allowed read-only ops
    const cuaVerdict = m2.guardWorkerToolCall(capturedChildId, 'cua_run_code', { code: 'scons' });
    expect(cuaVerdict.blocked).toBe(true);
    expect(cuaVerdict.code).toBe('PARALLEL_ORPHAN_WORKER');
    const writeVerdict = m2.guardWorkerToolCall(capturedChildId, 'oh_wsl_fs', { op: 'write', path: 'a.c', content: 'x' });
    expect(writeVerdict.blocked).toBe(true);
    expect(writeVerdict.code).toBe('PARALLEL_ORPHAN_WORKER');
    const execVerdict = m2.guardWorkerToolCall(capturedChildId, 'oh_wsl_exec', { command: 'scons' });
    expect(execVerdict.blocked).toBe(true);
    expect(m2.guardWorkerToolCall(capturedChildId, 'oh_wsl_fs', { op: 'read', path: 'a.c' }).blocked).toBe(false);

    // Lead send_message targeting `agent-7` or exact `childId` is blocked; unrelated session untouched
    const byName = m2.guardSendMessageBypass('lead-orphan', 'send_message', { agent: 'agent-7', message: 'resume' });
    expect(byName.blocked).toBe(true);
    expect(byName.code).toBe('PARALLEL_BYPASS_FORBIDDEN');
    const byId = m2.guardSendMessageBypass('lead-orphan', 'send_message', { agent: capturedChildId, message: 'resume' });
    expect(byId.blocked).toBe(true);
    expect(m2.guardSendMessageBypass('other-normal-session', 'send_message', { agent: 'agent-7', message: 'hi' }).blocked).toBe(false);

    // Also verify tools/pre-execute denies send_message bypass end-to-end via singleton hook
    const hookCtx = new Context();
    const listeners = new Map<string, any>();
    const origOn = hookCtx.on.bind(hookCtx);
    (hookCtx as any).on = (ev: string, fn: any) => {
      listeners.set(ev, fn);
      return origOn(ev as never, fn);
    };
    const dispose = registerDrvportHooks(hookCtx);
    try {
      const preTool = listeners.get('tools/pre-execute');
      const decision = await preTool(
        {
          name: 'send_message',
          arguments: { agent: 'agent-7', message: 'resume' },
          agent: { id: 'lead-orphan' },
          host: { cwd: tmpWs },
          signal: new AbortController().signal,
        },
        async () => ({ kind: 'allow' }),
      );
      expect(decision.kind).toBe('deny');
      expect(decision.info?.code).toBe('PARALLEL_BYPASS_FORBIDDEN');
    } finally {
      dispose();
    }
  });
});
