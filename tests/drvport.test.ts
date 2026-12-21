import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, afterEach } from 'vitest';
import { Context } from '@deepseek-ai/cordis';
import type { CommandDefinition } from '@deepseek-ai/dsh-commands';
import * as plugin from '../src/index.js';
import {
  createIdleState,
  defaultRuntime,
  guardToolCall,
  handleTurnStopping,
  HM2B_RUN_USAGE,
  installDrvportPack,
  isDrvportInstalled,
  loadBundledDrvportManifest,
  runHm2bRunner,
} from '../src/index.js';

function createCommandHost(workspaceDir: string) {
  const ctx = new Context();
  const registeredCommands = new Map<string, CommandDefinition>();

  ctx.provide('tools' as never);
  ctx.provide('commands' as never);
  ctx.provide('skills' as never);
  ctx.provide('workingDirectory' as never);

  ctx.set('tools' as never, { register: () => () => {} } as never);
  ctx.set('skills' as never, { register: () => () => {} } as never);
  ctx.set('commands' as never, {
    register(cmd: CommandDefinition) {
      registeredCommands.set(cmd.name, cmd);
      return () => {
        registeredCommands.delete(cmd.name);
      };
    },
  } as never);
  ctx.set('workingDirectory' as never, {
    get: () => workspaceDir,
  } as never);

  return { ctx, registeredCommands };
}

describe('drvport 23-step pipeline native DSH integration (L1-AI-Adapter)', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const d of tempDirs.splice(0)) {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });

  it('installs all 611 verbatim drvport files with SHA-256 verification and passes `hm2b platform check d21x`', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-drvport-inst-'));
    tempDirs.push(tmpDir);

    const manifest = loadBundledDrvportManifest();
    expect(manifest.bundle.id).toBe('atomic-drvport');
    expect(manifest.bundle.version).toBe('4.4.0');
    expect(manifest.files.length).toBe(611);

    expect(isDrvportInstalled(tmpDir).installed).toBe(false);

    const res = installDrvportPack(tmpDir);
    expect(res.ok).toBe(true);
    expect(res.files).toBe(611);
    expect(res.engine).toBe('0.3.0');
    expect(res.mirroredSkills).toBeGreaterThan(50);

    // Verify nested engine node_modules/yaml survived archive bundling
    expect(fs.existsSync(path.join(tmpDir, '.hm2b', 'bin', 'hm2b.js'))).toBe(true);
    expect(
      fs.existsSync(path.join(tmpDir, '.hm2b', 'engine', '0.3.0', 'node_modules', 'yaml', 'package.json')),
    ).toBe(true);
    expect(fs.existsSync(path.join(tmpDir, '.drvport', 'deveco-install.json'))).toBe(true);
    expect(fs.existsSync(path.join(tmpDir, '.agents', 'skills', 'driver-migration', 'SKILL.md'))).toBe(true);

    expect(isDrvportInstalled(tmpDir).installed).toBe(true);

    // Real runner check: verifies 23-step engine, yaml dep, d21x contracts, and .sha256 sidecars
    const check = await runHm2bRunner(tmpDir, ['platform', 'check', 'd21x'], { timeoutMs: 25_000 });
    expect(check.exitCode, `stdout=${check.stdout}\nstderr=${check.stderr}`).toBe(0);
  }, 30_000);

  it('/hm2b-run shows usage only on empty args, and auto-installs + forwards exact args when provided', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-drvport-cmd-'));
    tempDirs.push(tmpDir);

    const { ctx, registeredCommands } = createCommandHost(tmpDir);
    const fork = ctx.plugin(plugin, { projectDir: tmpDir, enableWslBridge: false });
    await new Promise((r) => setImmediate(r));

    const followups: Array<any> = [];
    const injected: Array<any> = [];
    const fakeAgent = {
      id: 'sess-drvport-1',
      status: 'idle',
      session: { id: 'sess-drvport-1' },
      inject(msg: any) {
        injected.push(msg);
      },
      followup(msg: any) {
        followups.push(msg);
      },
      steer() {},
    };

    const runCmd = registeredCommands.get('hm2b-run')!;
    expect(runCmd).toBeDefined();

    // 1. Empty args MUST NOT install or start a run
    const emptyRes = await runCmd.handler({
      commandId: 'cmd-empty' as never,
      agent: fakeAgent as never,
      rawInput: '   ',
      attachments: [],
      signal: new AbortController().signal,
    });
    expect(emptyRes.kind).toBe('success');
    expect(emptyRes.text).toBe(HM2B_RUN_USAGE);
    expect(isDrvportInstalled(tmpDir).installed).toBe(false);
    expect(followups.length).toBe(0);
    expect(injected.length).toBe(0);

    // 2. Exact user command auto-installs drvport pack, displays clean /hm2b-run user bubble,
    //    and injects internal protocol instructions separately as a collapsed context notice.
    const sampleArgs =
      'd21x https://gitcode.com/gcw_xMTB3PXk/luban-lite-d21x https://gitcode.com/openharmony/kernel_liteos_m/tree/74db625042a6b2a75d63b6f5d7aff8e7f1e214de';
    const runRes = await runCmd.handler({
      commandId: 'cmd-run' as never,
      agent: fakeAgent as never,
      rawInput: ` ${sampleArgs}`,
      attachments: [],
      signal: new AbortController().signal,
    });
    expect(runRes.kind).toBe('success');
    expect(isDrvportInstalled(tmpDir).installed).toBe(true);
    expect(followups.length).toBe(1);
    expect(followups[0].source).toEqual({ kind: 'user' });
    expect(followups[0].content[0].text).toBe(`/hm2b-run ${sampleArgs}`);
    expect(injected.length).toBe(1);
    expect(injected[0].source.kind).toBe('dsh-deveco-device');
    expect(injected[0].source.form).toBe('notice');
    const promptText = injected[0].content[0].text as string;
    expect(promptText).toContain('oh-role-drvport-architect');
    expect(promptText).toContain(sampleArgs);
    expect(promptText).toContain('node .hm2b/bin/hm2b.js run --input');

    // 3. /hm2b-status works directly against installed runner
    const statusCmd = registeredCommands.get('hm2b-status')!;
    const statusRes = await statusCmd.handler({
      commandId: 'cmd-status' as never,
      agent: fakeAgent as never,
      rawInput: '',
      attachments: [],
      signal: new AbortController().signal,
    });
    expect(statusRes.text).toBeTruthy();

    await fork.dispose();
  }, 30_000);

  it('guards protected .hm2b runner state writes in tools/pre-execute while staying inert on non-drvport workspaces', async () => {
    const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-drvport-inert-'));
    const drvDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-drvport-guard-'));
    tempDirs.push(emptyDir, drvDir);

    // Inert on workspace without .hm2b/
    const inertVerdict = await guardToolCall({
      toolName: 'write_file',
      toolInput: { file_path: '.hm2b/latest.json' },
      sessionId: 'sess-inert',
      runtime: defaultRuntime({ projectRoot: emptyDir }),
    });
    expect(inertVerdict.blocked).toBe(false);

    // Install drvport into drvDir
    const inst = installDrvportPack(drvDir);
    expect(inst.ok).toBe(true);
    const runtime = defaultRuntime({ projectRoot: drvDir });

    // Normal driver file write is allowed
    const allowedVerdict = await guardToolCall({
      toolName: 'write_file',
      toolInput: { file_path: 'drivers/gpio/gpio_d21x.c', content: '/* ok */' },
      sessionId: 'sess-guard',
      runtime,
    });
    expect(allowedVerdict.blocked).toBe(false);

    // Protected runner state write MUST be denied
    const deniedLatest = await guardToolCall({
      toolName: 'write_file',
      toolInput: { file_path: '.hm2b/latest.json', content: '{}' },
      sessionId: 'sess-guard',
      runtime,
    });
    expect(deniedLatest.blocked).toBe(true);
    expect(deniedLatest.reason).toContain('protected runner state');

    const deniedWorkflow = await guardToolCall({
      toolName: 'edit_file',
      toolInput: { file_path: 'workflows/atomic-drvport.yaml', old_string: 'a', new_string: 'b' },
      sessionId: 'sess-guard',
      runtime,
    });
    expect(deniedWorkflow.blocked).toBe(true);

    // Shell command referencing path as opaque text is NOT treated as a protected file write
    const shellVerdict = await guardToolCall({
      toolName: 'bash',
      toolInput: { command: 'cat .hm2b/latest.json' },
      sessionId: 'sess-guard',
      runtime,
    });
    expect(shellVerdict.blocked).toBe(false);
  }, 30_000);

  it('keeps turn-stopping auto-continuation inert when no .hm2b or no active run exists', async () => {
    const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-drvport-stop-empty-'));
    const drvDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-drvport-stop-no-run-'));
    tempDirs.push(emptyDir, drvDir);

    const steered: string[] = [];
    const inertRes = await handleTurnStopping({
      sessionId: 'sess-1',
      steer: (t) => {
        steered.push(t);
      },
      state: createIdleState(),
      runtime: defaultRuntime({ projectRoot: emptyDir }),
    });
    expect(inertRes.injected).toBe(false);
    expect(inertRes.reason).toBe('drvport-not-installed');
    expect(steered.length).toBe(0);

    expect(installDrvportPack(drvDir).ok).toBe(true);
    const noRunRes = await handleTurnStopping({
      sessionId: 'sess-2',
      steer: (t) => {
        steered.push(t);
      },
      state: createIdleState(),
      runtime: defaultRuntime({ projectRoot: drvDir }),
    });
    expect(noRunRes.injected).toBe(false);
    expect(noRunRes.reason).toBe('no-run');
    expect(steered.length).toBe(0);
  }, 30_000);
});
