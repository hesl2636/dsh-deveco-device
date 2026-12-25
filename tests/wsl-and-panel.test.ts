import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { describe, it, expect } from 'vitest';
import { Context } from '@deepseek-ai/cordis';
import {
  DEVECO_TYPERT_HOST_CONTRIBUTION,
  DEVECO_TYPERT_REMOTE_CONTRIBUTION,
  DevecoPanelService,
  defaultRuntime,
  execBashInTarget,
  guardToolCall,
  installDrvportPackInTarget,
  isDrvportInstalledInTarget,
  listWslDistros,
  parseWslUncPath,
  pickDefaultWslDistro,
  probeWslEnvironment,
  runHm2bInTarget,
  toWslUncPath,
  type DrvportExecutionTarget,
} from '../src/index.js';
import { createWslFsTool } from '../src/wsl/tools.js';

describe('WSL transparent bridge & native DSH Right Sidebar Panel', () => {
  it('parses and formats Windows WSL UNC paths cleanly', () => {
    expect(parseWslUncPath('\\\\wsl.localhost\\Ubuntu-24.04\\home\\wuheng\\work\\d21x')).toEqual({
      distro: 'Ubuntu-24.04',
      linuxPath: '/home/wuheng/work/d21x',
    });
    expect(parseWslUncPath('\\\\wsl$\\Ubuntu\\tmp\\proj\\')).toEqual({
      distro: 'Ubuntu',
      linuxPath: '/tmp/proj',
    });
    expect(parseWslUncPath('C:\\Users\\wuheng\\project')).toBeNull();
    expect(toWslUncPath('Ubuntu-24.04', '/home/wuheng/work')).toBe(
      '\\\\wsl.localhost\\Ubuntu-24.04\\home\\wuheng\\work',
    );
  });

  it('end-to-end WSL bridge: installs 611 verbatim drvport files into WSL ext4, passes `hm2b platform check d21x`, and guards protected writes', async () => {
    if (process.platform !== 'win32') return;
    const distros = listWslDistros({ bypassCache: true });
    const distro = pickDefaultWslDistro(distros);
    if (!distro) return;

    const linuxWorkdir = `/tmp/dsh-deveco-wsl-e2e-${Date.now()}`;
    const target: DrvportExecutionTarget = {
      mode: 'wsl',
      distro,
      linuxWorkdir,
      uncPath: toWslUncPath(distro, linuxWorkdir),
      hostWorkspaceDir: toWslUncPath(distro, linuxWorkdir),
      source: 'unc-workspace',
    };

    try {
      // 1. Install all 611 files verbatim into WSL ext4
      const inst = await installDrvportPackInTarget(target);
      expect(inst.ok, inst.message).toBe(true);
      expect(inst.files).toBe(611);
      expect(inst.engine).toBe('0.3.0');
      expect((await isDrvportInstalledInTarget(target)).installed).toBe(true);

      // 2. Run real `node .hm2b/bin/hm2b.js platform check d21x` inside WSL!
      const platCheck = await runHm2bInTarget(target, ['platform', 'check', 'd21x'], { timeoutMs: 25_000 });
      expect(platCheck.exitCode, `stdout=${platCheck.stdout}\nstderr=${platCheck.stderr}`).toBe(0);

      // 3. Environment probe inside WSL succeeds
      const env = await probeWslEnvironment(target, { runPlatformCheck: true, platform: 'd21x' });
      expect(env.ok, env.error).toBe(true);
      expect(env.node).toBeTruthy();
      expect(env.drvportInstalled).toBe(true);
      expect(env.platformCheckD21x?.ok).toBe(true);

      // 4. `oh_wsl_fs` writes/reads/edits cleanly inside WSL
      const fsTool = createWslFsTool(target.uncPath);
      const writeRes = await fsTool.execute({
        op: 'write',
        file_path: 'drivers/demo/test_drv.c',
        content: 'int drv_init(void) { return 0; }\n',
      });
      expect(writeRes.content).toContain('drivers/demo/test_drv.c');

      const readRes = await fsTool.execute({
        op: 'read',
        file_path: 'drivers/demo/test_drv.c',
      });
      expect(readRes.content).toContain('int drv_init(void)');

      // 5. `tools/pre-execute` write guard blocks protected runner state via BOTH `oh_wsl_fs` and UNC path!
      const runtime = defaultRuntime({ target });
      const blockedWslFs = await guardToolCall({
        toolName: 'oh_wsl_fs',
        toolInput: { op: 'write', file_path: '.hm2b/latest.json', content: '{}' },
        sessionId: 'sess-wsl-guard',
        runtime,
      });
      expect(blockedWslFs.blocked).toBe(true);

      const blockedUncBuiltin = await guardToolCall({
        toolName: 'write_file',
        toolInput: { file_path: `${target.uncPath}\\workflows\\atomic-drvport.yaml`, content: 'bad' },
        sessionId: 'sess-wsl-guard',
        runtime,
      });
      expect(blockedUncBuiltin.blocked).toBe(true);

      const allowedWslRead = await guardToolCall({
        toolName: 'oh_wsl_fs',
        toolInput: { op: 'read', file_path: '.hm2b/latest.json' },
        sessionId: 'sess-wsl-guard',
        runtime,
      });
      expect(allowedWslRead.blocked).toBe(false);
    } finally {
      await execBashInTarget(target, `rm -rf ${JSON.stringify(linuxWorkdir)}`, {
        cwd: '/tmp',
        timeoutMs: 15_000,
      });
    }
  }, 90_000);

  it('exposes valid Typert host/remote descriptors and streams open-panel events from DevecoPanelService', async () => {
    expect(DEVECO_TYPERT_HOST_CONTRIBUTION.package).toBe('dsh-deveco-device');
    expect(DEVECO_TYPERT_HOST_CONTRIBUTION.face).toBe('host');
    expect(DEVECO_TYPERT_HOST_CONTRIBUTION.invocations.length).toBe(7);
    expect(DEVECO_TYPERT_REMOTE_CONTRIBUTION.descriptors.length).toBe(7);

    const ctx = new Context();
    const service = new DevecoPanelService(ctx);
    expect(service.typertRemote.service).toBe(service);
    expect(service.typertRemote.serviceKey).toBe('devecoPanel');
    expect(service.typertRemote.namespace).toBe('devecoPanel');
    const ac = new AbortController();
    const iter = service.watch('sess-panel-1', ac.signal)[Symbol.asyncIterator]();

    const first = await iter.next();
    expect(first.value).toEqual({ kind: 'ready', sessionId: 'sess-panel-1' });

    const notifyRes = service.notifyOpenPanel('sess-panel-1', 'hm2b-run');
    expect(notifyRes.hasLiveSubscriber).toBe(true);

    const second = await iter.next();
    expect(second.value).toEqual({ kind: 'open-panel', sessionId: 'sess-panel-1', reason: 'hm2b-run' });

    ac.abort();
    service.dispose();
  });

  it('builds a valid DSH Client module bundle (`lib/client.js`) that registers the Right Sidebar tab & body', () => {
    const clientBundlePath = path.resolve(process.cwd(), 'lib', 'client.js');
    expect(fs.existsSync(clientBundlePath)).toBe(true);
    const code = fs.readFileSync(clientBundlePath, 'utf8');

    let loadedManifest: { id: string; factory: (req: (id: string) => unknown) => Record<string, unknown> } | null = null;
    const sandbox = {
      window: {
        __ModuleLoader__: {
          load(manifest: any) {
            loadedManifest = manifest;
          },
        },
      },
      console,
      setInterval,
      clearInterval,
      AbortController,
    };

    vm.runInNewContext(code, sandbox);
    expect(loadedManifest).not.toBeNull();
    expect(loadedManifest!.id).toBe('dsh-deveco-device');

    const fakeReact = {
      createElement: (...args: unknown[]) => ({ args }),
      useState: (init: unknown) => [typeof init === 'function' ? (init as () => unknown)() : init, () => {}],
      useEffect: () => {},
      useCallback: (fn: unknown) => fn,
    };
    const mod = loadedManifest!.factory((specifier: string) => {
      if (specifier === 'react') return fakeReact;
      throw new Error(`Unexpected require: ${specifier}`);
    });

    expect(Array.isArray(mod.inject)).toBe(true);
    expect(typeof mod.apply).toBe('function');

    const registeredTabs: any[] = [];
    const registeredSlots: any[] = [];
    const mountedRemotes: any[] = [];
    const injectedDeps: string[][] = [];
    const mockClientCtx = {
      effect(fn: () => void) {
        return fn();
      },
      inject(deps: string[], cb: (scoped: unknown) => void) {
        injectedDeps.push(deps);
        cb({
          effect: (fn: () => void) => fn(),
          remote: {
            devecoPanel: {
              getSnapshot: async () => ({
                ok: true,
                value: {
                  generatedAt: new Date().toISOString(),
                  sessionId: 's1',
                  hostWorkspaceDir: 'C:\\work',
                  target: { mode: 'wsl', distro: 'Ubuntu-24.04', linuxWorkdir: '/root/work/d21x', source: 'binding' },
                  wslDistros: [],
                  drvport: {
                    installed: true,
                    hasActiveRun: false,
                    stages: [
                      { id: 'analysis', label: '分析阶段', total: 12, done: 0, active: 0, failed: 0 },
                      { id: 'migration', label: '迁移阶段', total: 6, done: 0, active: 0, failed: 0 },
                      { id: 'validation', label: '验证阶段', total: 5, done: 0, active: 0, failed: 0 },
                    ],
                    steps: [],
                    gatesTotal: 23,
                    gatesPassed: 0,
                    gatesFailed: 0,
                    evidencePaths: [],
                  },
                  hookTraces: [],
                  serial: { ports: [], recentImages: [], recentLogs: [] },
                },
              }),
            },
          },
        });
      },
      remote: {
        $mount(contrib: unknown) {
          mountedRemotes.push(contrib);
          return Promise.resolve(() => {});
        },
      },
      sidebarRightTabs: {
        register(def: unknown) {
          registeredTabs.push(def);
          return () => {};
        },
      },
      sidebarRight: {
        openTab() {},
      },
      slots: {
        inject(_name: string, fn: () => unknown) {
          return fn();
        },
        register(meta: any, component: unknown) {
          if (meta?.name === 'conversation.input.dock' && !meta?.id) {
            throw new Error('list slot "conversation.input.dock" requires options.id');
          }
          if (
            (meta?.name === 'sidebar.right.pane.tab' || meta?.name === 'conversation.chat.commandview') &&
            !meta?.key
          ) {
            throw new Error(`keyed slot "${meta?.name}" requires options.key`);
          }
          registeredSlots.push({ meta, component });
          return () => {};
        },
      },
    };

    (mod.apply as (ctx: unknown) => void)(mockClientCtx);

    expect(mountedRemotes.length).toBe(1);
    expect(mountedRemotes[0].package).toBe('dsh-deveco-device');
    expect(injectedDeps).toContainEqual(['remote.devecoPanel']);
    expect(registeredTabs.length).toBe(1);
    expect(registeredTabs[0].id).toBe('dsh-deveco-device');
    expect(registeredTabs[0].kind).toBe('drvport');
    expect(registeredTabs[0].guide?.[0]?.title()).toContain('驱动迁移');
    const sidebarSlot = registeredSlots.find((s) => s.meta.name === 'sidebar.right.pane.tab');
    expect(sidebarSlot).toBeDefined();
    expect(sidebarSlot.meta.key).toBe('dsh-deveco-device');
    expect(typeof sidebarSlot.component).toBe('function');
    const dockSlot = registeredSlots.find((s) => s.meta.name === 'conversation.input.dock');
    expect(dockSlot).toBeDefined();
    expect(dockSlot.meta.id).toBe('deveco-command-feedback');
    expect(typeof dockSlot.component).toBe('function');
    const cmdViewSlots = registeredSlots.filter((s) => s.meta.name === 'conversation.chat.commandview');
    expect(cmdViewSlots.length).toBe(16);
  });

  it('DevecoPanelService.notifyCommandResult pushes command-result frames on watch() and CommandFeedbackStore dedupes receipts', async () => {
    const { DevecoPanelService } = await import('../src/panel/service.js');
    const { CommandFeedbackStore } = await import('../src/client/command-feedback.js');

    const svc = new DevecoPanelService({} as never);
    const ac = new AbortController();
    const iter = svc.watch('', ac.signal)[Symbol.asyncIterator]();

    const first = await iter.next();
    expect(first.value).toEqual({ kind: 'ready', sessionId: '' });

    svc.notifyCommandResult('sess-blank-1', 'hm2b-wsl', {
      kind: 'success',
      text: '当前驱动迁移执行目标：WSL (Ubuntu-24.04)',
    });

    const second = await iter.next();
    expect(second.value).toEqual({
      kind: 'command-result',
      sessionId: 'sess-blank-1',
      commandName: 'hm2b-wsl',
      resultKind: 'success',
      text: '当前驱动迁移执行目标：WSL (Ubuntu-24.04)',
    });

    ac.abort();
    svc.dispose();

    // Verify CommandFeedbackStore records and deduplicates identical back-to-back receipts
    const store = new CommandFeedbackStore();
    let notifications = 0;
    store.subscribe(() => {
      notifications += 1;
    });
    store.record('sess-blank-1', 'hm2b-wsl', { kind: 'success', text: 'WSL ok' });
    store.record('sess-blank-1', 'hm2b-wsl', { kind: 'success', text: 'WSL ok' });
    expect(notifications).toBe(1);
    expect(store.get('sess-blank-1')?.text).toBe('WSL ok');

    store.dismiss('sess-blank-1');
    expect(store.get('sess-blank-1')).toBeUndefined();
  });
});
