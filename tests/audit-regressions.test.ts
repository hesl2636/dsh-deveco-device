import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { describe, it, expect, afterEach } from 'vitest';
import { Context } from '@deepseek-ai/cordis';
import * as plugin from '../src/index.js';
import { collectDashboardSnapshot } from '../src/panel/snapshot.js';
import { createTool as createRouteFormTool } from '../src/tools/route_form.js';
import { createTool as createOhL0LogsTool } from '../src/tools/oh_l0_logs.js';
import { evaluateContract } from '../src/tools/shared/contract-engine.js';
import { detectWindowsComPorts } from '../src/tools/shared/serial.js';
import { findJLinkToolset } from '../src/tools/shared/jlink.js';
import { listSerialPorts } from '../src/native-tools/oh_serial.js';
import { guardToolCall, defaultRuntime } from '../src/drvport/hooks.js';
import { installDrvportPack } from '../src/drvport/installer.js';
import { parseSubcommandBatch, stripInlineComment } from '../src/drvport/register-drvport.js';

describe('Plugin audit & self-containment regressions', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const d of tempDirs.splice(0)) {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });

  it('resolves session workingDirectory and dispatches panel actions across isolated Cordis v4 fibers without inject errors', async () => {
    const tmpWs = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-deveco-cordis-'));
    tempDirs.push(tmpWs);

    const root = new Context();
    const fakeSession = { id: 'sess-multi-fiber' };
    const fakeAgent = {
      id: 'sess-multi-fiber',
      session: fakeSession,
      followup: () => {},
      steer: () => {},
    };

    const registeredCommands = new Map<string, any>();
    const registeredTools = new Map<string, any>();

    root.plugin({
      name: 'host-agents',
      apply(ctx: any) {
        ctx.provide('agents');
        ctx.set('agents', {
          get: (id: string) => (id === 'sess-multi-fiber' ? fakeAgent : undefined),
          list: () => [fakeAgent],
        });
      },
    });
    root.plugin({
      name: 'host-wd',
      apply(ctx: any) {
        ctx.provide('workingDirectory');
        ctx.set('workingDirectory', {
          get: (sess: unknown) => (sess === fakeSession ? tmpWs : os.tmpdir()),
        });
      },
    });
    root.plugin({
      name: 'host-commands',
      apply(ctx: any) {
        ctx.provide('commands');
        ctx.set('commands', {
          register: (def: any) => {
            registeredCommands.set(def.name, def);
            return () => registeredCommands.delete(def.name);
          },
          execute: async (agent: any, line: string) => {
            const name = line.slice(1).split(/\s+/)[0];
            const rawInput = line.slice(1 + name.length);
            const def = registeredCommands.get(name);
            if (!def) return undefined;
            const result = await def.handler({
              agent,
              rawInput,
              commandId: 'cmd-test',
              attachments: [],
              signal: new AbortController().signal,
            });
            return { commandId: 'cmd-test', result };
          },
        });
      },
    });
    root.plugin({
      name: 'host-tools',
      apply(ctx: any) {
        ctx.provide('tools');
        ctx.set('tools', {
          register: (def: any) => {
            registeredTools.set(def.name, def);
            return () => registeredTools.delete(def.name);
          },
        });
      },
    });
    root.plugin({
      name: 'host-skills',
      apply(ctx: any) {
        ctx.provide('skills');
        ctx.set('skills', { register: () => () => {} });
      },
    });

    const fork = root.plugin(plugin);
    await new Promise((r) => setImmediate(r));

    const panel = (root as any).get('devecoPanel') as plugin.DevecoPanelService;
    expect(panel).toBeDefined();

    // 1. Panel snapshot resolves session workingDirectory (NOT process.cwd())
    const snap = await panel.getSnapshot('sess-multi-fiber');
    expect(path.resolve(snap.hostWorkspaceDir)).toBe(path.resolve(tmpWs));

    // 2. Panel dispatchAction works cleanly across Cordis fiber boundary (no `cannot get property "commands" without inject`)
    const actionRes = await panel.dispatchAction('sess-multi-fiber', { kind: 'hm2b-pause' });
    expect(actionRes.ok).toBe(true);
    expect(actionRes.commandLine).toBe('/hm2b-pause');

    // 3. Slash command resolves session workingDirectory
    const wslRes = await registeredCommands.get('hm2b-wsl').handler({
      agent: fakeAgent,
      rawInput: 'status',
      commandId: 'c2',
      attachments: [],
      signal: new AbortController().signal,
    });
    expect(wslRes.kind).toBe('success');
    expect(wslRes.text.toLowerCase()).toContain(path.basename(tmpWs).toLowerCase());

    // 4. DSH tool resolves session workingDirectory
    const envRes = await registeredTools.get('oh_wsl_env').execute(
      { action: 'status' },
      { agent: fakeAgent, callId: 'call-1', signal: new AbortController().signal },
    );
    expect(envRes.text.toLowerCase()).toContain(path.basename(tmpWs).toLowerCase());

    await fork.dispose();
  }, 20_000);

  it('collects real hm2b.latest/v1 + hm2b.state/v2 run steps, stages, pause/wait, and gate state in local mode', async () => {
    const tmpWs = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-deveco-snap-'));
    tempDirs.push(tmpWs);

    // Install real drvport pack locally so `hm2b status --json` actually runs!
    const inst = plugin.installDrvportPack(tmpWs);
    expect(inst.ok, inst.message).toBe(true);

    // Seed a realistic hm2b.latest/v1 + hm2b.state/v2 run
    const runId = 'R20261221T010203Z-a1b2c3';
    const runDir = path.join(tmpWs, '.hm2b', 'runs', runId);
    fs.mkdirSync(runDir, { recursive: true });
    fs.writeFileSync(
      path.join(tmpWs, '.hm2b', 'latest.json'),
      JSON.stringify({
        schema: 'hm2b.latest/v1',
        runs: {
          'sess-snap': {
            active_run_id: runId,
            latest_run_id: runId,
            platform: 'd21x',
            platform_sha256: null,
          },
        },
        active_run_id: runId,
        latest_run_id: runId,
      }),
      'utf8',
    );
    fs.writeFileSync(
      path.join(runDir, 'state.json'),
      JSON.stringify({
        schema: 'hm2b.state/v2',
        run_id: runId,
        session_id: 'sess-snap',
        status: 'paused',
        workflow_id: 'atomic-drvport',
        workflow_engine: null,
        engine: 'hm2b',
        engine_version: '0.3.0',
        interaction_mode: 'cli',
        started_at: '2026-12-21T01:02:03Z',
        updated_at: '2026-12-21T01:05:00Z',
        completed_at: null,
        user_input: 'd21x https://example.com/vendor https://example.com/target',
        pause_reason_code: 'burn_approval',
        pause_note: '请确认开发板已进入 BROM 烧录模式',
        baseline_run_id: null,
        target_drivers: ['gpio', 'psadc'],
        platform: 'd21x',
        platform_sha256: null,
        current_step_id: 'driver-port',
        stages: [
          { id: 'analysis', name: 'Analysis', status: 'completed', started_at: null, completed_at: null, trace_started_at: null, trace_completed_at: null },
          { id: 'migration', name: 'Migration', status: 'active', started_at: null, completed_at: null, trace_started_at: null, trace_completed_at: null },
          { id: 'validation', name: 'Validation', status: 'pending', started_at: null, completed_at: null, trace_started_at: null, trace_completed_at: null },
        ],
        steps: [
          { id: 'intake', name: '输入核对', stage_id: 'analysis', skill: null, status: 'completed', retry_count: 0, review_retry_count: 0 },
          { id: 'driver-port', name: '驱动迁移', stage_id: 'migration', skill: 'd21x-driver-port', status: 'active', retry_count: 1, review_retry_count: 0 },
          { id: 'board-verify', name: '上板验证', stage_id: 'validation', skill: null, status: 'pending', retry_count: 0, review_retry_count: 0 },
        ],
      }),
      'utf8',
    );

    const prevCfg = { enableWslBridge: true };
    const ctx = new Context();
    const fork = ctx.plugin(plugin, { projectDir: tmpWs, enableWslBridge: false });
    await new Promise((r) => setImmediate(r));

    try {
      const snap = await collectDashboardSnapshot(ctx, 'sess-snap');
      expect(snap.drvport.installed).toBe(true);
      expect(snap.drvport.runId).toBe(runId);
      expect(snap.drvport.runStatus).toBe('paused');
      expect(snap.drvport.platform).toBe('d21x');
      expect(snap.drvport.drivers).toEqual(['gpio', 'psadc']);
      expect(snap.drvport.waitReasonCode).toBe('burn_approval');
      expect(snap.drvport.waitNote).toBe('请确认开发板已进入 BROM 烧录模式');
      expect(snap.drvport.steps.length).toBe(3);
      expect(snap.drvport.steps.map((s) => [s.id, s.stage, s.status])).toEqual([
        ['intake', 'analysis', 'done'],
        ['driver-port', 'migration', 'active'],
        ['board-verify', 'validation', 'pending'],
      ]);
      expect(snap.drvport.stages.find((s) => s.id === 'analysis')?.done).toBe(1);
      expect(snap.drvport.stages.find((s) => s.id === 'migration')?.active).toBe(1);
    } finally {
      await fork.dispose();
      // Restore default config
      ctx.plugin(plugin, prevCfg);
    }
  }, 20_000);

  it('starts fallback HTTP dashboard asynchronously and enforces token auth', async () => {
    const ctx = new Context();
    const service = new plugin.DevecoPanelService(ctx);
    try {
      const res = await service.notifyOpenPanelAsync('sess-headless', 'hm2b-ui');
      expect(res.hasLiveSubscriber).toBe(false);
      expect(res.fallbackUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/\?token=[a-f0-9]+$/);

      const urlObj = new URL(res.fallbackUrl!);
      // Invalid token must return 403
      const badRes = await fetch(`http://127.0.0.1:${urlObj.port}/api/snapshot?token=wrong`);
      expect(badRes.status).toBe(403);

      // Valid token serves HTML
      const htmlRes = await fetch(res.fallbackUrl!);
      expect(htmlRes.status).toBe(200);
      const html = await htmlRes.text();
      expect(html).toContain('DevEco Device');
    } finally {
      service.dispose();
    }
  });

  it('wires slot `inject(sessionId)` and ErrorBoundary in built `lib/client.js`', () => {
    const code = fs.readFileSync(path.resolve(process.cwd(), 'lib', 'client.js'), 'utf8');
    let loadedManifest: any = null;
    vm.runInNewContext(code, {
      window: { __ModuleLoader__: { load(m: any) { loadedManifest = m; } } },
      console,
      setInterval,
      clearInterval,
      AbortController,
    });

    class FakeComponent {
      props: any;
      state: any;
      constructor(props: any) { this.props = props; }
      setState(s: any) { this.state = { ...this.state, ...s }; }
    }
    const fakeReact = {
      Component: FakeComponent,
      createElement: (type: any, props: any, ...children: any[]) => ({ type, props, children }),
      useState: (init: any) => [typeof init === 'function' ? init() : init, () => {}],
      useEffect: () => {},
      useCallback: (fn: any) => fn,
      useRef: (v: any) => ({ current: v }),
    };

    const mod = loadedManifest.factory((id: string) => {
      if (id === 'react') return fakeReact;
      throw new Error(`Unexpected require: ${id}`);
    });

    const registeredSlots: any[] = [];
    const eventListeners = new Map<string, Array<(...args: any[]) => void>>();
    const mockCtx = {
      effect: (fn: () => void) => fn(),
      inject: (_deps: string[], _cb: (s: any) => void) => {},
      on: (event: string, fn: (...args: any[]) => void) => {
        const list = eventListeners.get(event) ?? [];
        list.push(fn);
        eventListeners.set(event, list);
        return () => {};
      },
      remote: { $mount: () => Promise.resolve(() => {}) },
      sidebarRightTabs: { register: () => () => {} },
      sidebarRight: { openTab: () => {}, mounted: { getSnapshot: () => 'fallback-sess' } },
      slots: {
        inject: (_name: string, fn: () => unknown) => fn(),
        register: (meta: any, component: any) => {
          registeredSlots.push({ meta, component });
          return () => {};
        },
      },
    };

    mod.apply(mockCtx);
    const sidebarSlot = registeredSlots.find((s) => s.meta.name === 'sidebar.right.pane.tab');
    expect(sidebarSlot).toBeDefined();
    expect(typeof sidebarSlot.meta.inject).toBe('function');
    expect(sidebarSlot.meta.inject('real-session-42')).toEqual({ sessionId: 'real-session-42' });

    // Verify blank-session command feedback dock captures `command/executed` and renders output on blank sessions
    const dockSlot = registeredSlots.find((s) => s.meta.name === 'conversation.input.dock');
    expect(dockSlot).toBeDefined();
    expect(dockSlot.meta.inject('sess-blank-1')).toEqual({ sessionId: 'sess-blank-1' });
    const execListeners = eventListeners.get('command/executed') ?? [];
    expect(execListeners.length).toBe(1);
    execListeners[0]('sess-blank-1', 'hm2b-wsl', { kind: 'success', text: 'WSL: Ubuntu-24.04\n/root/work/d21x' });
    const dockRenderedBlank = dockSlot.component({
      sessionId: 'sess-blank-1',
      session: { sessionId: 'sess-blank-1', blank: true },
    });
    expect(dockRenderedBlank).not.toBeNull();
    expect(JSON.stringify(dockRenderedBlank)).toContain('Ubuntu-24.04');
    // Automatically hides once session leaves blank state (chat timeline takes over via commandview)
    const dockRenderedActive = dockSlot.component({
      sessionId: 'sess-blank-1',
      session: { sessionId: 'sess-blank-1', blank: false },
    });
    expect(dockRenderedActive).toBeNull();

    // Verify expanded-by-default command card slot for hm2b-wsl
    const wslCardSlot = registeredSlots.find(
      (s) => s.meta.name === 'conversation.chat.commandview' && s.meta.key === 'hm2b-wsl',
    );
    expect(wslCardSlot).toBeDefined();
    const cardTree = wslCardSlot.component({
      node: { name: 'hm2b-wsl', outcome: { kind: 'success', text: 'line1\nline2' } },
    });
    expect(JSON.stringify(cardTree)).toContain('line1\\nline2');
  });

  it('strips inline comments and parses multi-line pasted /hm2b-wsl blocks cleanly', () => {
    expect(stripInlineComment('status   # 查看当前解析')).toBe('status');
    expect(stripInlineComment('https://gitcode.com/a/b#frag # comment')).toBe('https://gitcode.com/a/b#frag');
    const pasted = [
      ' status                         # 查看当前解析的 WSL 发行版与 Linux 目录',
      '/hm2b-wsl list                           # 列出本机可用 WSL 发行版',
      '/hm2b-wsl set Ubuntu-24.04 ~/work/d21x   # 持久化绑定指定发行版与 Linux ext4 目录',
      '/hm2b-wsl check                          # 一键检测 Node / Git / Python / SCons 与 d21x 就绪状态',
    ].join('\r\n');
    expect(parseSubcommandBatch('hm2b-wsl', pasted)).toEqual([
      ['status'],
      ['list'],
      ['set', 'Ubuntu-24.04', '~/work/d21x'],
      ['check'],
    ]);
  });

  it('has zero third-party runtime imports in `lib/index.js` and `lib/client.js` (fully self-contained)', () => {
    const pkg = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'package.json'), 'utf8'));
    expect(pkg.dependencies).toBeUndefined();
    expect(pkg.dsh?.client?.inject).toContain('@deepseek-ai/dsh-client-ui-slots');

    const indexCode = fs.readFileSync(path.resolve(process.cwd(), 'lib', 'index.js'), 'utf8');
    expect(indexCode).not.toContain('import.meta.main');
    const imports = [...new Set([...indexCode.matchAll(/^import\s+.*from\s+["']([^"']+)["']/gm)].map((m) => m[1]))];
    const allowedBuiltin = new Set([
      'fs', 'path', 'os', 'http', 'https', 'crypto', 'child_process', 'stream', 'zlib', 'url', 'util', 'events',
    ]);
    for (const spec of imports) {
      const ok = spec.startsWith('node:') || spec.startsWith('@deepseek-ai/') || allowedBuiltin.has(spec);
      expect(ok, `unexpected external runtime import in lib/index.js: ${spec}`).toBe(true);
    }

    const clientCode = fs.readFileSync(path.resolve(process.cwd(), 'lib', 'client.js'), 'utf8');
    const reqs = [...new Set([...clientCode.matchAll(/require\(["']([^"']+)["']\)/g)].map((m) => m[1]))];
    expect(reqs).toEqual(['react']);
  });

  it('rewrites `.opencode/skills/` tokens in contract-engine to bundled plugin skills without needing workspace .opencode/', async () => {
    const tmpWs = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-deveco-contract-'));
    tempDirs.push(tmpWs);

    // Probe a bundled script via `.opencode/skills/oh-chipadapt-l0/scripts/losgcfg_check.py` using node -e checking path existence
    const res = await evaluateContract(
      {
        name: 'bundled-skill-rewrite-test',
        post: [
          {
            type: 'command_succeeds',
            name: 'rewrite-opencode-skill-path',
            command: 'node -e process.exit(require("node:fs").existsSync(process.argv[1])?0:1) .opencode/skills/oh-chipadapt-l0/scripts/losgcfg_check.py',
          },
        ],
      },
      { worktree: tmpWs, vars: {} },
    );
    expect(res.passed, JSON.stringify(res.checks)).toBe(true);
  });

  it('completes route_form start -> submit -> wait -> cleanup lifecycle cleanly', async () => {
    const tmpWs = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-deveco-route-'));
    tempDirs.push(tmpWs);

    const tool = createRouteFormTool(tmpWs);
    const started = await tool.execute({ op: 'start', open_browser: false }, {});
    const urlMatch = /http:\/\/127\.0\.0\.1:\d+\/route-form\.html\?token=[a-f0-9]+/.exec(started.content);
    expect(urlMatch, started.content).not.toBeNull();

    const formUrl = new URL(urlMatch![0]);
    const waitPromise = tool.execute({ op: 'wait', timeout_sec: 10 }, {});

    const submitRes = await fetch(`http://127.0.0.1:${formUrl.port}/submit?token=${formUrl.searchParams.get('token')}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        answers: {
          device_type: 'L1_screen_small',
          kernel_requirement: 'switch_liteos',
          chip_model: 'd21x',
        },
      }),
    });
    expect(submitRes.status).toBe(200);

    const waited = await waitPromise;
    expect(waited.content).toContain('/hm2b-run');

    // After wait finishes, ACTIVE entry must be cleared so status reports not started
    const statusAfter = await tool.execute({ op: 'status' }, {});
    expect(statusAfter.content).toContain('当前没有活动问卷');
  });

  it('detects Windows COM ports and runs oh_l0_logs diag cleanly on Windows', async () => {
    if (process.platform !== 'win32') return;
    const com = await detectWindowsComPorts();
    expect(com.error).toBe('');
    expect(Array.isArray(com.ports)).toBe(true);

    const jlink = await findJLinkToolset();
    expect(['native', 'missing']).toContain(jlink.mode);

    const tmpWs = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-deveco-diag-'));
    tempDirs.push(tmpWs);
    const logsTool = createOhL0LogsTool(tmpWs);
    const diagRes = await logsTool.execute({ source: 'diag' }, {});
    expect(diagRes.content).toContain('平台: win32');
    expect(diagRes.content).toContain('串口设备:');

    const metaOnlyPorts = await listSerialPorts({ probeOpen: false });
    expect(Array.isArray(metaOnlyPorts)).toBe(true);
  }, 20_000);

  it('allows read-only built-in tools on .hm2b/** while still blocking protected writes', async () => {
    const tmpWs = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-deveco-guard-ro-'));
    tempDirs.push(tmpWs);
    const installed = installDrvportPack(tmpWs);
    expect(installed.ok).toBe(true);

    const runtime = defaultRuntime({ projectRoot: tmpWs });
    for (const roTool of ['read_file', 'Read', 'grep', 'glob', 'list_dir']) {
      const verdict = await guardToolCall({
        toolName: roTool,
        toolInput: { file_path: path.join(tmpWs, '.hm2b', 'latest.json') },
        runtime,
      });
      expect(verdict.blocked, `${roTool} should never be blocked`).toBe(false);
    }

    const writeVerdict = await guardToolCall({
      toolName: 'write_file',
      toolInput: { file_path: path.join(tmpWs, '.hm2b', 'latest.json'), content: '{}' },
      runtime,
    });
    expect(writeVerdict.blocked).toBe(true);
  }, 15_000);

  it('routes SNAPSHOT_PROBE_SCRIPT to the requested session run_id in multi-session hm2b.latest/v1', async () => {
    const tmpWs = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-deveco-multisess-'));
    tempDirs.push(tmpWs);
    const installed = installDrvportPack(tmpWs);
    expect(installed.ok).toBe(true);

    fs.mkdirSync(path.join(tmpWs, '.hm2b', 'runs', 'run-alpha'), { recursive: true });
    fs.mkdirSync(path.join(tmpWs, '.hm2b', 'runs', 'run-beta'), { recursive: true });
    fs.writeFileSync(
      path.join(tmpWs, '.hm2b', 'latest.json'),
      JSON.stringify({
        schema: 'hm2b.latest/v1',
        active_run_id: 'run-alpha',
        latest_run_id: 'run-alpha',
        runs: {
          'sess-alpha': { active_run_id: 'run-alpha', latest_run_id: 'run-alpha' },
          'sess-beta': { active_run_id: 'run-beta', latest_run_id: 'run-beta' },
        },
      }),
      'utf8',
    );
    fs.writeFileSync(
      path.join(tmpWs, '.hm2b', 'runs', 'run-alpha', 'state.json'),
      JSON.stringify({ run_id: 'run-alpha', status: 'running', platform: 'd21x', current_step_id: 'step-a' }),
      'utf8',
    );
    fs.writeFileSync(
      path.join(tmpWs, '.hm2b', 'runs', 'run-beta', 'state.json'),
      JSON.stringify({ run_id: 'run-beta', status: 'paused', platform: 'd21x', current_step_id: 'step-b' }),
      'utf8',
    );

    const mockCtx = {
      get: (name: string) => {
        if (name === 'agents') return { get: (id: string) => ({ id, session: { id } }) };
        if (name === 'workingDirectory') return { get: () => tmpWs };
        return undefined;
      },
    } as any;

    const { setActiveConfig } = await import('../src/config.js');
    setActiveConfig({ enableWslBridge: false });
    try {
      const snapBeta = await collectDashboardSnapshot(mockCtx, 'sess-beta', undefined, { forceRefresh: true });
      expect(snapBeta.drvport.runId).toBe('run-beta');
      expect(snapBeta.drvport.currentStepId).toBe('step-b');
    } finally {
      setActiveConfig({ enableWslBridge: true });
    }
  }, 20_000);
});
