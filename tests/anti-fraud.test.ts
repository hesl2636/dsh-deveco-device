import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Context } from '@deepseek-ai/cordis';
import {
  detectIncompleteConsume,
  detectPinmuxAndKconfigConflicts,
  detectPlaceholderEvidence,
  extractHm2bSubmitStep,
  guardHm2bSubmit,
  guardPowerCycleCommand,
  parsePinmuxConflicts,
  resetPowerCycleGuard,
} from '../src/drvport/anti-fraud.js';
import { getActiveConfig, setActiveConfig } from '../src/config.js';
import { drvportParallelManager } from '../src/drvport/parallel.js';
import { createWslFsTool, buildInlineParallelTriggerHint } from '../src/wsl/tools.js';
import { execArgvInTarget } from '../src/wsl/bridge.js';
import { guardToolCall, defaultRuntime } from '../src/drvport/hooks.js';
import { registerDrvportHooks } from '../src/drvport/hooks.js';
import { buildDriverMatrix } from '../src/panel/driver-matrix.js';
import type { PipelineStepItem } from '../src/panel/types.js';

const tempDirs: string[] = [];

function mkTmp(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore Windows cleanup errors
    }
  }
});

describe('anti-fraud & pinmux safety guardrails on hm2b submit', () => {
  it('extracts submit step accurately and stays inert for non-submit commands', () => {
    expect(extractHm2bSubmitStep('oh_wsl_exec', { command: 'node .hm2b/bin/hm2b.js submit --step cases' })).toBe('cases');
    expect(extractHm2bSubmitStep('bash', { command: 'hm2b submit --step="green-compare"' })).toBe('green-compare');
    expect(extractHm2bSubmitStep('oh_wsl_exec', { command: 'scons -j16' })).toBeNull();
    expect(extractHm2bSubmitStep('oh_wsl_fs', { op: 'read', path: 'a.c' })).toBeNull();
  });

  it('catches d21x UART0 pinmux collisions (GPAI0/1, PSADC0/1) and SPIENC_QSPI0 on SPI-NAND', () => {
    const badCfg = [
      'CONFIG_AIC_USING_UART0=y',
      'CONFIG_AIC_USING_GPAI0=y',
      'CONFIG_AIC_USING_PSADC1=y',
      'CONFIG_AIC_SPIENC_QSPI0=y',
      'CONFIG_AIC_QSPI0_DEVICE_SPINAND=y',
    ].join('\n');
    const issues = detectPinmuxAndKconfigConflicts(badCfg);
    expect(issues.length).toBe(3);
    expect(issues[0]).toContain('CONFIG_AIC_USING_GPAI0');
    expect(issues[0]).toContain('PA.0');
    expect(issues[1]).toContain('CONFIG_AIC_USING_PSADC1');
    expect(issues[1]).toContain('PA.1');
    expect(issues[2]).toContain('CONFIG_AIC_SPIENC_QSPI0');

    // Explicit opt-in silences only SPIENC warning
    const allowedSpienc = detectPinmuxAndKconfigConflicts(
      'CONFIG_AIC_SPIENC_QSPI0=y\nCONFIG_AIC_QSPI0_DEVICE_SPINAND=y',
      'DEVECO_ALLOW_SPIENC_QSPI0=1 node .hm2b/bin/hm2b.js submit --step build',
    );
    expect(allowedSpienc).toEqual([]);
  });

  it('detects placeholder fixture confessions and incomplete consume disclosures', () => {
    expect(detectPlaceholderEvidence('PROVISIONAL GATE FIXTURE: zero bytes')).toBeTruthy();
    expect(detectPlaceholderEvidence('input logs are synthetic placeholders')).toBeTruthy();
    expect(detectPlaceholderEvidence('真实板测 A/B 通过，version=Dec 22')).toBeNull();

    expect(detectIncompleteConsume('full consumer migration (87 files still contain forbid symbols) was not performed')).toBeTruthy();
    expect(detectIncompleteConsume('all 142 consumer files migrated with 0 forbidden symbols')).toBeNull();
  });

  it('blocks silent-board cases/green-compare, fake fixtures, incomplete consume, mass-SKIP closeout, and pinmux conflicts end-to-end', async () => {
    const root = mkTmp('dsh-antifraud-');
    const evDir = path.join(root, '.drvport', 'evidence');
    const hm2bDir = path.join(root, '.hm2b');
    fs.mkdirSync(evDir, { recursive: true });
    fs.mkdirSync(hm2bDir, { recursive: true });
    fs.writeFileSync(path.join(hm2bDir, 'latest.json'), JSON.stringify({ active_run_id: 'R1' }));
    fs.mkdirSync(path.join(hm2bDir, 'runs', 'R1', 'evidence'), { recursive: true });

    // 1. Pinmux conflict on build
    const badDef = path.join(root, 'bad_native.config');
    fs.writeFileSync(badDef, 'CONFIG_AIC_USING_UART0=y\nCONFIG_AIC_USING_GPAI0=y\n');
    fs.writeFileSync(path.join(evDir, 'build.json'), JSON.stringify({ facts: { config: badDef } }));
    const buildVerdict = await guardHm2bSubmit({
      target: { mode: 'local', linuxWorkdir: root, hostWorkspaceDir: root, source: 'local' },
      toolName: 'oh_wsl_exec',
      toolInput: { command: 'node .hm2b/bin/hm2b.js submit --step build' },
    });
    expect(buildVerdict.blocked).toBe(true);
    expect(buildVerdict.code).toBe('DRVPORT_PINMUX_CONFLICT');

    // 2. Placeholder evidence on cases
    fs.writeFileSync(
      path.join(evDir, 'cases.json'),
      JSON.stringify({ facts: { notes: ['PROVISIONAL GATE FIXTURE: placeholder logs'] } }),
    );
    const fakeVerdict = await guardHm2bSubmit({
      target: { mode: 'local', linuxWorkdir: root, hostWorkspaceDir: root, source: 'local' },
      toolName: 'oh_wsl_exec',
      toolInput: { command: 'node .hm2b/bin/hm2b.js submit --step cases' },
    });
    expect(fakeVerdict.blocked).toBe(true);
    expect(fakeVerdict.code).toBe('DRVPORT_FAKE_EVIDENCE_BLOCKED');

    // 3. Silent burn blocks green-compare even without placeholder wording
    fs.writeFileSync(
      path.join(hm2bDir, 'runs', 'R1', 'evidence', 'burn.json'),
      JSON.stringify({ facts: { shell_probe: { bytes: 0 }, notes: ['shell probe did not respond in 120s'] } }),
    );
    fs.writeFileSync(
      path.join(evDir, 'green-compare.json'),
      JSON.stringify({ facts: { all_pass: true } }),
    );
    const silentVerdict = await guardHm2bSubmit({
      target: { mode: 'local', linuxWorkdir: root, hostWorkspaceDir: root, source: 'local' },
      toolName: 'oh_wsl_exec',
      toolInput: { command: 'node .hm2b/bin/hm2b.js submit --step green-compare' },
    });
    expect(silentVerdict.blocked).toBe(true);
    expect(silentVerdict.code).toBe('DRVPORT_BURN_SILENT_BLOCKED');

    // 4. Incomplete consume
    fs.writeFileSync(
      path.join(evDir, 'consume.json'),
      JSON.stringify({ facts: { notes: ['87 files still contain forbid symbols; not performed'] } }),
    );
    const consumeVerdict = await guardHm2bSubmit({
      target: { mode: 'local', linuxWorkdir: root, hostWorkspaceDir: root, source: 'local' },
      toolName: 'oh_wsl_exec',
      toolInput: { command: 'node .hm2b/bin/hm2b.js submit --step consume' },
    });
    expect(consumeVerdict.blocked).toBe(true);
    expect(consumeVerdict.code).toBe('DRVPORT_INCOMPLETE_CONSUME_BLOCKED');

    // 5. Mass-SKIP closeout with 0 PASS (even when burn.json isn't silent)
    fs.writeFileSync(
      path.join(hm2bDir, 'runs', 'R1', 'evidence', 'burn.json'),
      JSON.stringify({ facts: { shell_probe: { bytes: 512 } } }),
    );
    const rows = Array.from({ length: 12 }, (_, i) => ({
      driver: `d${i}`,
      verdict: 'SKIP',
      status_basis: 'env_limited_recorded',
      purity: 'PASS',
      reason: 'blocked',
    }));
    fs.writeFileSync(path.join(root, '.drvport', 'native-final-state.json'), JSON.stringify({ drivers: rows }));
    const closeoutVerdict = await guardHm2bSubmit({
      target: { mode: 'local', linuxWorkdir: root, hostWorkspaceDir: root, source: 'local' },
      toolName: 'oh_wsl_exec',
      toolInput: { command: 'node .hm2b/bin/hm2b.js submit --step closeout' },
    });
    expect(closeoutVerdict.blocked).toBe(true);
    expect(closeoutVerdict.code).toBe('DRVPORT_MASS_SKIP_BLOCKED');

    // 6. Hook integration blocks through tools/pre-execute (local target mode)
    setActiveConfig({ enableWslBridge: false });
    const ctx = new Context();
    const listeners = new Map<string, any>();
    const origOn = ctx.on.bind(ctx);
    (ctx as any).on = (ev: string, fn: any) => {
      listeners.set(ev, fn);
      return origOn(ev as never, fn);
    };
    const dispose = registerDrvportHooks(ctx);
    try {
      const preTool = listeners.get('tools/pre-execute');
      const decision = await preTool(
        {
          name: 'oh_wsl_exec',
          arguments: { command: 'node .hm2b/bin/hm2b.js submit --step closeout' },
          agent: { id: 'lead-antifraud' },
          host: { cwd: root },
          signal: new AbortController().signal,
        },
        async () => ({ kind: 'allow' }),
      );
      expect(decision.kind).toBe('deny');
      expect(decision.info?.code).toBe('DRVPORT_MASS_SKIP_BLOCKED');
    } finally {
      dispose();
      setActiveConfig({});
    }
  });

  it('renders dce (no_cli_face + purity=pending + concrete reason) as skipped while keeping planned 批次未到 rows pending', () => {
    const closeoutDone: PipelineStepItem[] = [
      { id: 'closeout', title: 'closeout', stage: 'validation', status: 'done', gateStatus: 'pass' },
    ];
    const dm = buildDriverMatrix(
      {
        masterData: {
          dce: { class: 'C0', verify: 'T2' },
          spi: { class: 'C3', verify: 'T2' },
        },
        finalStates: [
          {
            driver: 'dce',
            verdict: 'SKIP',
            statusBasis: 'no_cli_face',
            purity: 'pending',
            reason: '未实现：D21x 无 DCE 硬件/Kconfig，drv_dce.c 仅占位',
          },
          {
            driver: 'spi',
            verdict: 'SKIP',
            statusBasis: 'env_limited_recorded',
            purity: 'pending',
            reason: '批次未到（C3 计划）',
          },
        ],
      },
      closeoutDone,
    );
    const byName = Object.fromEntries(dm.drivers.map((d) => [d.name, d]));
    expect(byName.dce.stage).toBe('skipped');
    expect(byName.dce.statusBasisLabel).toBe('无 CLI 测试面');
    expect(byName.spi.stage).toBe('pending');
    expect(dm.skipped).toBe(1);
    expect(dm.pending).toBe(1);
  });

  it('allows one COM5 power-off cycle and blocks repeated power-cycling within cooldown', () => {
    resetPowerCycleGuard('sess-pwr');
    const first = guardPowerCycleCommand(
      'sess-pwr',
      'oh_wsl_exec',
      { command: 'wps -Hex A00100A1' },
      1_000_000,
    );
    expect(first.blocked).toBe(false);

    const repeat = guardPowerCycleCommand(
      'sess-pwr',
      'oh_wsl_exec',
      { command: 'powershell.exe -Command "A0 01 00 A1"' },
      1_000_000 + 60_000,
    );
    expect(repeat.blocked).toBe(true);
    expect(repeat.code).toBe('DRVPORT_POWER_CYCLE_SPAM');

    const overridden = guardPowerCycleCommand(
      'sess-pwr',
      'oh_wsl_exec',
      { command: 'DEVECO_ALLOW_POWER_CYCLE=1 wps -Hex A00100A1' },
      1_000_000 + 90_000,
    );
    expect(overridden.blocked).toBe(false);

    const afterCooldown = guardPowerCycleCommand(
      'sess-pwr',
      'oh_wsl_exec',
      { command: 'wps -Hex A00100A1' },
      1_000_000 + 11 * 60_000,
    );
    expect(afterCooldown.blocked).toBe(false);
    resetPowerCycleGuard('sess-pwr');
  });

  it('dynamically parses pinmux.c preprocessor blocks and ignores unconditional fallbacks & comments', () => {
    const samplePinmux = `
struct aic_pinmux aic_pinmux_config[] = {
#ifdef AIC_USING_UART0
    {5, PIN_PULL_DIS, 3, "PA.0"},
    {5, PIN_PULL_UP, 3, "PA.1"},
#endif
#ifdef AIC_USING_UART3
    {5, PIN_PULL_UP, 3, "PE.10"},
#endif
#ifdef AIC_USING_DVP
    {3, PIN_PULL_DIS, 3, "PE.6"},
    {3, PIN_PULL_DIS, 3, "PE.10"},
#endif
#ifdef AIC_USING_GMAC0
    {6, PIN_PULL_DIS, 3, "PE.6"},
    {6, PIN_PULL_DIS, 3, "PE.7"},
#endif
#if (defined(AIC_USING_CAP0) || defined(AIC_USING_CAP1))
    {8, PIN_PULL_DIS, 3, "PE.6"},
#endif
#ifdef AIC_USING_GPAI0
    // {2, PIN_PULL_DIS, 3, "PA.0"},
    /* {2, PIN_PULL_DIS, 3, "PA.1"}, */
    {2, PIN_PULL_DIS, 3, "PA.0"},
#endif
#ifndef AIC_USING_SPIENC
    {3, PIN_PULL_UP, 3, "PB.0"},
#else
    {3, PIN_PULL_UP, 3, "PB.0"},
#endif
#ifdef AIC_USING_CAP2
    {8, PIN_PULL_DIS, 3, "PE.8"},
#endif
    /* Unconditional board default fallback pins */
    {1, PIN_PULL_DIS, 3, "PE.7"},
    {1, PIN_PULL_DIS, 3, "PE.8"},
};`;

    // Case 1: Only UART0 + UART3 + CAP0 + CAP2 -> zero conflicts (unconditional PE.8 ignored, PB.0 else inactive)
    const cleanCfg = [
      'CONFIG_AIC_USING_UART0=y',
      'CONFIG_AIC_USING_UART3=y',
      'CONFIG_AIC_USING_CAP0=y',
      'CONFIG_AIC_USING_CAP2=y',
    ].join('\n');
    expect(parsePinmuxConflicts(samplePinmux, cleanCfg)).toEqual([]);
    expect(detectPinmuxAndKconfigConflicts(cleanCfg, '', samplePinmux, 'target/d21x/board/pinmux.c')).toEqual([]);

    // Case 2: UART0 + GPAI0 + UART3 + DVP + GMAC0 + CAP0 -> catches PA.0, PE.10, PE.6 once each (no duplicate PA.0)
    const badCfg = [
      'CONFIG_AIC_USING_UART0=y',
      'CONFIG_AIC_USING_GPAI0=y',
      'CONFIG_AIC_USING_UART3=y',
      'CONFIG_AIC_USING_DVP=y',
      'CONFIG_AIC_USING_GMAC0=y',
      'CONFIG_AIC_USING_CAP0=y',
    ].join('\n');
    const issues = detectPinmuxAndKconfigConflicts(badCfg, '', samplePinmux, 'target/d21x/board/pinmux.c');
    expect(issues.filter((s) => s.includes('PA.0'))).toHaveLength(1);
    expect(issues.some((s) => s.includes('PE.10') && s.includes('AIC_USING_UART3') && s.includes('AIC_USING_DVP'))).toBe(true);
    expect(issues.some((s) => s.includes('PE.6') && s.includes('AIC_USING_DVP') && s.includes('AIC_USING_GMAC0'))).toBe(true);
    expect(issues.some((s) => s.includes('PB.0'))).toBe(false);
    expect(issues.some((s) => s.includes('PA.1'))).toBe(false); // commented out

    // Case 3: Macro pin names resolved from CONFIG_...="Px.y" string entries
    const macroPinmux = `
#ifdef AIC_USING_UART0
    {5, PIN_PULL_DIS, 3, "PA.0"},
#endif
#ifdef AIC_USING_CTP
    {1, PIN_PULL_DIS, 3, AIC_TOUCH_PANEL_INT_PIN},
#endif
`;
    const macroCfg = 'CONFIG_AIC_USING_UART0=y\nCONFIG_AIC_USING_CTP=y\nCONFIG_AIC_TOUCH_PANEL_INT_PIN="PA.0"\n';
    const macroIssues = detectPinmuxAndKconfigConflicts(macroCfg, '', macroPinmux, 'target/d21x/board/pinmux.c');
    expect(macroIssues.some((s) => s.includes('PA.0') && s.includes('AIC_USING_CTP'))).toBe(true);
  });

  it('audits newest $SDK/.config on build, and audits BOTH image output/.config and $SDK/.config on burn', async () => {
    const root = mkTmp('dsh-sdk-cfg-');
    const sdk = path.join(root, 'code', 'luban-lite-d21x', 'luban', 'luban-lite');
    const outDir = path.join(sdk, 'output', 'd21x_d211db-v3-nand_rt-thread_liteos_native');
    const imgDir = path.join(outDir, 'images');
    const boardDir = path.join(sdk, 'target', 'd21x', 'd211db-v3-nand');
    fs.mkdirSync(imgDir, { recursive: true });
    fs.mkdirSync(boardDir, { recursive: true });
    fs.mkdirSync(path.join(root, '.drvport', 'evidence'), { recursive: true });
    fs.mkdirSync(path.join(root, '.hm2b'), { recursive: true });
    const imgPath = path.join(imgDir, 'd21x.img');
    fs.writeFileSync(imgPath, 'fake');
    fs.writeFileSync(
      path.join(root, '.drvport', 'evidence', 'build.json'),
      JSON.stringify({ facts: { image: imgPath } }),
    );
    fs.writeFileSync(
      path.join(boardDir, 'pinmux.c'),
      `#ifdef AIC_USING_UART3\n  {5, PIN_PULL_UP, 3, "PE.10"},\n#endif\n#ifdef AIC_USING_DVP\n  {3, PIN_PULL_DIS, 3, "PE.10"},\n#endif\n`,
    );

    const outCfg = path.join(outDir, '.config');
    const sdkCfg = path.join(sdk, '.config');
    const header = 'CONFIG_PRJ_CHIP="d21x"\nCONFIG_PRJ_BOARD="d211db-v3-nand"\n';
    const oldTime = new Date('2026-12-22T07:30:00Z');
    const newTime = new Date('2026-12-22T09:30:00Z');
    const target = { mode: 'local' as const, linuxWorkdir: root, hostWorkspaceDir: root, source: 'local' as const };

    // A: stale bad out/.config + newer clean $SDK/.config -> build ALLOWED, burn BLOCKED (image still built bad!)
    fs.writeFileSync(outCfg, `${header}CONFIG_AIC_USING_UART3=y\nCONFIG_AIC_USING_DVP=y\n`);
    fs.utimesSync(outCfg, oldTime, oldTime);
    fs.writeFileSync(sdkCfg, `${header}CONFIG_AIC_USING_UART3=y\n`);
    fs.utimesSync(sdkCfg, newTime, newTime);
    const buildClean = await guardHm2bSubmit({
      target,
      toolName: 'oh_wsl_exec',
      toolInput: { command: 'node .hm2b/bin/hm2b.js submit --step build' },
    });
    expect(buildClean.blocked).toBe(false);
    const burnStaleBad = await guardHm2bSubmit({
      target,
      toolName: 'oh_wsl_exec',
      toolInput: { command: 'node .hm2b/bin/hm2b.js submit --step burn' },
    });
    expect(burnStaleBad.blocked).toBe(true);
    expect(burnStaleBad.code).toBe('DRVPORT_PINMUX_CONFLICT');
    expect(burnStaleBad.reason).toContain('PE.10');

    // Verify anti-fraud block was recorded in trace JSONL
    const traceFile = path.join(root, '.hm2b', 'runs', '.hooks', 'trace', 'dsh.jsonl');
    expect(fs.existsSync(traceFile)).toBe(true);
    expect(fs.readFileSync(traceFile, 'utf8')).toContain('DRVPORT_PINMUX_CONFLICT');

    // B: clean out/.config + newer bad $SDK/.config -> burn BLOCKED (drift conflict!)
    fs.writeFileSync(outCfg, `${header}CONFIG_AIC_USING_UART3=y\n`);
    fs.utimesSync(outCfg, oldTime, oldTime);
    fs.writeFileSync(sdkCfg, `${header}CONFIG_AIC_USING_UART3=y\nCONFIG_AIC_USING_DVP=y\n`);
    fs.utimesSync(sdkCfg, newTime, newTime);
    const burnDriftBad = await guardHm2bSubmit({
      target,
      toolName: 'oh_wsl_exec',
      toolInput: { command: 'node .hm2b/bin/hm2b.js submit --step burn' },
    });
    expect(burnDriftBad.blocked).toBe(true);
    expect(burnDriftBad.code).toBe('DRVPORT_PINMUX_CONFLICT');
    expect(burnDriftBad.reason).toContain('漂移');
  });

  it('preserves head+tail on large outputs, reports CRLF edit mismatch, and fast-paths non-protected write guard', async () => {
    const root = mkTmp('dsh-bridge-audit-');
    const target = { mode: 'local' as const, linuxWorkdir: root, hostWorkspaceDir: root, source: 'local' as const };

    // 1. Head + tail preservation with explicit omission banner
    const outRes = await execArgvInTarget(
      target,
      ['node', '-e', 'process.stdout.write("FIRST_ERROR_HERE\\n" + "x".repeat(20000) + "\\nLAST_SUMMARY_HERE\\n");'],
      { maxOutputBytes: 4096 },
    );
    expect(outRes.exitCode).toBe(0);
    expect(outRes.stdout).toContain('FIRST_ERROR_HERE');
    expect(outRes.stdout).toContain('LAST_SUMMARY_HERE');
    expect(outRes.stdout).toContain('输出过长已截断');

    // 2. oh_wsl_fs edit reports CRLF vs LF mismatch explicitly
    setActiveConfig({ enableWslBridge: false });
    try {
      const crlfFile = path.join(root, 'vendor.c');
      fs.writeFileSync(crlfFile, 'int a = 1;\r\nint b = 2;\r\n');
      const fsTool = createWslFsTool(root);
      const editRes = await fsTool.execute({
        op: 'edit',
        file_path: 'vendor.c',
        old_string: 'int a = 1;\nint b = 2;',
        new_string: 'int a = 3;\nint b = 4;',
      });
      expect(editRes.content).toContain('CRLF vs LF');

      // 3. guardToolCall fast-paths ordinary source file edits even with no .hm2b shim spawned
      const runtime = defaultRuntime({ target });
      const fastOk = await guardToolCall({
        toolName: 'oh_wsl_fs',
        toolInput: { op: 'write', file_path: 'bsp/artinchip/drv/wdt/drv_wdt_native.c', content: '// ok' },
        runtime,
      });
      expect(fastOk.blocked).toBe(false);
    } finally {
      setActiveConfig({});
    }
  });

  it('defaults to faithful OpenCode single-driver mode (parallel OFF) and requires post-wave verification when opted in', async () => {
    const ws = mkTmp('dsh-default-ws-');
    setActiveConfig({});
    await drvportParallelManager.reset();
    expect(getActiveConfig().enableParallelSubagents).toBe(false);
    expect(drvportParallelManager.getSettings('sess-fresh-default', ws).enabled).toBe(false);
    expect(
      buildInlineParallelTriggerHint(
        'node .hm2b/bin/hm2b.js submit --step baseline-build',
        'run/R1 running step/driver-port\n',
        'sess-fresh-default',
        ws,
      ),
    ).toBeNull();

    drvportParallelManager.updateSettings('sess-opt-in', { enabled: true, maxConcurrency: 2 }, ws);
    const hint = buildInlineParallelTriggerHint(
      'node .hm2b/bin/hm2b.js submit --step baseline-build',
      'run/R1 running step/driver-port\n',
      'sess-opt-in',
      ws,
    );
    expect(hint).toContain('可选并发加速');
    expect(hint).toContain('native-static-check.mjs');
    expect(hint).toContain('nm -u');
    drvportParallelManager.releaseSession('sess-opt-in');
  });
});
