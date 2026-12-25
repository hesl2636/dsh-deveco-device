import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Context } from '@deepseek-ai/cordis';
import {
  detectIncompleteConsume,
  detectPinmuxAndKconfigConflicts,
  detectPlaceholderEvidence,
  extractCommandCdDir,
  extractCommandProjectRoot,
  extractCommandSessionId,
  extractHm2bSubmitStep,
  guardAiBurnRestartCommand,
  guardHm2bSubmit,
  guardPowerCycleCommand,
  parsePinmuxConflicts,
  resetPowerCycleGuard,
} from '../src/drvport/anti-fraud.js';
import { getActiveConfig, setActiveConfig } from '../src/config.js';
import { DrvportParallelManager, drvportParallelManager, getManagedWorkersFilePath, validateParallelPlan } from '../src/drvport/parallel.js';
import { WORKER_FORBIDDEN_TOOLS } from '../src/drvport/parallel-policy.js';
import { createWslFsTool, buildInlineParallelTriggerHint, buildInlineStepContractHint } from '../src/wsl/tools.js';
import { execArgvInTarget, execBashInTarget } from '../src/wsl/bridge.js';
import { listWslDistrosAsync, pickDefaultWslDistro, resolveDrvportTarget, saveWslBinding, toWslUncPath } from '../src/wsl/target.js';
import {
  classifyAgentError,
  createIdleState,
  defaultRuntime,
  guardToolCall,
  handleAgentError,
  handleTurnStopping,
  markSessionProgress,
  registerDrvportHooks,
} from '../src/drvport/hooks.js';
import { installDrvportPack, runHm2bRunner } from '../src/drvport/installer.js';
import { registerDrvportCommands } from '../src/drvport/register-drvport.js';
import { vi } from 'vitest';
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

  it('renders dce placeholder SKIP as an incomplete software gap (§5) while keeping planned 批次未到 rows pending', () => {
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
    // §5: dce's reason carries placeholder semantics ("仅占位"), so it is a software gap that
    // must go back to the queue, NOT a hardware-limited skip.
    expect(byName.dce.stage).toBe('incomplete');
    expect(byName.dce.statusBasisLabel).toBeUndefined();
    expect(byName.dce.coverageReason).toContain('占位');
    expect(byName.dce.skipReason).toBeUndefined();
    expect(byName.dce.note).toContain('需核对构建、启动与 HAL 序列审查记录');
    expect(byName.spi.stage).toBe('pending');
    expect(dm.incomplete).toBe(1);
    expect(dm.skipped).toBe(0);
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
      JSON.stringify({ facts: { image: imgPath, defconfig: path.join(sdk, 'board_defconfig') } }),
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

    // A newly saved template must not shadow either effective configuration.
    const template = path.join(sdk, 'board_defconfig');
    fs.writeFileSync(template, header + 'CONFIG_AIC_USING_UART3=y\nCONFIG_AIC_USING_DVP=y\n');
    const newest = new Date('2026-12-22T12:30:00Z');
    fs.utimesSync(template, newest, newest);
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

  it('closes deep-debug bypasses: submit without --step, ==/!= pinmux, 0xA0/AiBurn cooldowns, mass-SKIP with 1 C0 PASS vs planned 批次未到, and secondary pinmux', async () => {
    const root = mkTmp('dsh-deep-antifraud-');
    const evDir = path.join(root, '.drvport', 'evidence');
    const hm2bDir = path.join(root, '.hm2b');
    fs.mkdirSync(evDir, { recursive: true });
    fs.mkdirSync(path.join(hm2bDir, 'runs', 'R-NOSTEP', 'evidence'), { recursive: true });
    fs.writeFileSync(path.join(hm2bDir, 'latest.json'), JSON.stringify({ active_run_id: 'R-NOSTEP' }));
    fs.writeFileSync(
      path.join(hm2bDir, 'runs', 'R-NOSTEP', 'state.json'),
      JSON.stringify({ current_step_id: 'cases' }),
    );
    fs.writeFileSync(
      path.join(hm2bDir, 'runs', 'R-NOSTEP', 'evidence', 'burn.json'),
      JSON.stringify({ facts: { shell_probe: { bytes: '0' }, notes: ['烧录成功但 shell 120s 未应答'] } }),
    );
    fs.writeFileSync(
      path.join(evDir, 'cases.json'),
      JSON.stringify({ facts: { ab_runs: [] } }),
    );

    const target = { mode: 'local' as const, linuxWorkdir: root, hostWorkspaceDir: root, source: 'local' as const };

    // 1. `hm2b submit` WITHOUT `--step` resolves active step `cases` from state.json and blocks on silent burn (`bytes: "0"`)!
    const noStepVerdict = await guardHm2bSubmit({
      target,
      toolName: 'oh_wsl_exec',
      toolInput: { command: 'node .hm2b/bin/hm2b.js submit' },
    });
    expect(noStepVerdict.blocked).toBe(true);
    expect(noStepVerdict.code).toBe('DRVPORT_BURN_SILENT_BLOCKED');

    // Also test command extractors for --session-id and --project-root
    expect(extractCommandSessionId('node .hm2b/bin/hm2b.js submit --session-id "sess-abc"')).toBe('sess-abc');
    expect(extractCommandProjectRoot('node .hm2b/bin/hm2b.js submit --project-root /root/work/d21x')).toBe('/root/work/d21x');

    // 2. `#if CONFIG_FOO == 0` and `#define PIN_MACRO "PA.0"` in pinmux.c
    const eqPinmux = `
#define MY_CONFLICT_PIN "PA.0"
#ifdef AIC_USING_UART0
    {5, PIN_PULL_DIS, 3, "PA.0"},
#endif
#if AIC_USING_GPAI0 == 0
    {2, PIN_PULL_DIS, 3, MY_CONFLICT_PIN},
#endif
#if AIC_USING_PSADC0 != 0
    {3, PIN_PULL_DIS, 3, "PA.0"},
#endif
`;
    expect(parsePinmuxConflicts(eqPinmux, 'CONFIG_AIC_USING_UART0=y\nCONFIG_AIC_USING_GPAI0=y\n')).toEqual([]);
    const neConflicts = parsePinmuxConflicts(eqPinmux, 'CONFIG_AIC_USING_UART0=y\nCONFIG_AIC_USING_PSADC0=y\n');
    expect(neConflicts).toHaveLength(1);
    expect(neConflicts[0].pin).toBe('PA.0');

    // 3. Mass-SKIP bypass: 1 non-board PASS + 11 non-planned SKIP -> BLOCKED;
    //    whereas legitimate C0-only batch closeout (4 PASS + 8 `批次未到` SKIP) -> ALLOWED!
    fs.writeFileSync(
      path.join(hm2bDir, 'runs', 'R-NOSTEP', 'evidence', 'burn.json'),
      JSON.stringify({ facts: { shell_probe: { bytes: 256 } } }),
    );
    fs.writeFileSync(
      path.join(hm2bDir, 'runs', 'R-NOSTEP', 'state.json'),
      JSON.stringify({ current_step_id: 'closeout' }),
    );
    const fakeMassRows = [
      { driver: 'dma', verdict: 'PASS', status_basis: 'c0_absorb_no_axis', purity: 'PASS' },
      ...Array.from({ length: 11 }, (_, i) => ({
        driver: `d${i}`,
        verdict: 'SKIP',
        status_basis: 'env_limited_recorded',
        purity: 'PASS',
        reason: 'board failed',
      })),
    ];
    fs.writeFileSync(path.join(root, '.drvport', 'native-final-state.json'), JSON.stringify({ drivers: fakeMassRows }));
    const massBypass = await guardHm2bSubmit({
      target,
      toolName: 'oh_wsl_exec',
      toolInput: { command: 'node .hm2b/bin/hm2b.js submit' },
    });
    expect(massBypass.blocked).toBe(true);
    expect(massBypass.code).toBe('DRVPORT_MASS_SKIP_BLOCKED');

    const legitBatchRows = [
      ...Array.from({ length: 4 }, (_, i) => ({
        driver: `c0_${i}`,
        verdict: 'PASS',
        status_basis: 'c0_absorb_no_axis',
        purity: 'PASS',
      })),
      ...Array.from({ length: 8 }, (_, i) => ({
        driver: `c1_${i}`,
        verdict: 'SKIP',
        status_basis: 'env_limited_recorded',
        purity: 'pending',
        reason: '批次未到（C1 计划）',
      })),
    ];
    fs.writeFileSync(path.join(root, '.drvport', 'native-final-state.json'), JSON.stringify({ drivers: legitBatchRows }));
    const legitBatch = await guardHm2bSubmit({
      target,
      toolName: 'oh_wsl_exec',
      toolInput: { command: 'node .hm2b/bin/hm2b.js submit --step closeout' },
    });
    expect(legitBatch.blocked).toBe(false);

    // 4. Power-off frame matches `0xA0, 0x01, 0x00, 0xA1` and `\xA0\x01\x00\xA1`;
    //    direct restarts and restart-capable `d211-flash-auto.sh` share one 10-minute budget:
    //    the first restart-capable call is allowed, then direct restart/loop attempts are blocked,
    //    while `--skip-reload` (never restarts AiBurn) stays allowed.
    resetPowerCycleGuard('sess-hex');
    expect(guardPowerCycleCommand('sess-hex', 'oh_wsl_exec', { command: 'python3 -c "b=bytes([0xa0,0x01,0x00,0xa1])"' }, 1000).blocked).toBe(false);
    expect(guardPowerCycleCommand('sess-hex', 'oh_wsl_exec', { command: 'python3 -c "b=b\\"\\xa0\\x01\\x00\\xa1\\""' }, 5000).blocked).toBe(true);
    expect(guardAiBurnRestartCommand('sess-hex', 'oh_wsl_exec', { command: 'bash d211-flash-auto.sh foo.img # Stop-Process AiBurn' }, 1000).blocked).toBe(false);
    expect(guardAiBurnRestartCommand('sess-hex', 'oh_wsl_exec', { command: 'powershell.exe -File restart_aiburn.ps1' }, 1000).blocked).toBe(true);
    expect(guardAiBurnRestartCommand('sess-hex', 'oh_wsl_exec', { command: 'bash d211-flash-auto.sh foo.img --skip-reload' }, 2000).blocked).toBe(false);
    const aiBurnLoop = guardAiBurnRestartCommand('sess-hex', 'oh_wsl_exec', { command: 'powershell.exe -Command "Stop-Process -Name AiBurn -Force"' }, 30_000);
    expect(aiBurnLoop.blocked).toBe(true);
    expect(aiBurnLoop.code).toBe('DRVPORT_AIBURN_RESTART_SPAM');
    expect(aiBurnLoop.reason).toContain('aiburn.mjs --check');
    expect(aiBurnLoop.reason).toContain('--skip-reload');
    resetPowerCycleGuard('sess-hex');

    // 5. Secondary config on burn uses its OWN board pinmux.c when CONFIG_PRJ_BOARD differs
    const sdkRoot = path.join(root, 'code', 'sdk');
    const outImgDir = path.join(sdkRoot, 'output', 'board-a', 'images');
    fs.mkdirSync(outImgDir, { recursive: true });
    fs.mkdirSync(path.join(sdkRoot, 'target', 'd21x', 'board-a'), { recursive: true });
    fs.mkdirSync(path.join(sdkRoot, 'target', 'd21x', 'board-b'), { recursive: true });
    fs.writeFileSync(path.join(outImgDir, 'a.img'), 'img');
    fs.writeFileSync(
      path.join(sdkRoot, 'output', 'board-a', '.config'),
      'CONFIG_PRJ_CHIP="d21x"\nCONFIG_PRJ_BOARD="board-a"\nCONFIG_AIC_USING_UART0=y\n',
    );
    fs.writeFileSync(
      path.join(sdkRoot, '.config'),
      'CONFIG_PRJ_CHIP="d21x"\nCONFIG_PRJ_BOARD="board-b"\nCONFIG_AIC_USING_UART0=y\nCONFIG_AIC_USING_CUSTOM_B=y\n',
    );
    fs.writeFileSync(path.join(sdkRoot, 'target', 'd21x', 'board-a', 'pinmux.c'), '#ifdef AIC_USING_UART0\n{5,0,3,"PA.0"},\n#endif\n');
    fs.writeFileSync(
      path.join(sdkRoot, 'target', 'd21x', 'board-b', 'pinmux.c'),
      '#ifdef AIC_USING_UART0\n{5,0,3,"PA.0"},\n#endif\n#ifdef AIC_USING_CUSTOM_B\n{4,0,3,"PA.0"},\n#endif\n',
    );
    fs.writeFileSync(path.join(evDir, 'build.json'), JSON.stringify({ facts: { image: path.join(outImgDir, 'a.img') } }));
    const secPmVerdict = await guardHm2bSubmit({
      target,
      toolName: 'oh_wsl_exec',
      toolInput: { command: 'node .hm2b/bin/hm2b.js submit --step burn' },
    });
    expect(secPmVerdict.blocked).toBe(true);
    expect(secPmVerdict.reason).toContain('board-b/pinmux.c');
    expect(secPmVerdict.reason).toContain('AIC_USING_CUSTOM_B');
  });

  it('auto-pauses stalled hm2b runs on step-capped, tightens classifyAgentError, blocks cross-session childId send_message, and handles nested SDK prefixes & idempotent /hm2b-pause', async () => {
    // 1. classifyAgentError: ignores bare numbers ("offset 403"), catches HTTP 401/403 & context_length_exceeded
    expect(classifyAgentError(new Error('parse failed at byte offset 403 in log'))).toBe('transient');
    expect(classifyAgentError(new Error('HTTP 401 Unauthorized'))).toBe('permanent');
    expect(classifyAgentError(new Error('context_length_exceeded: maximum context length reached'))).toBe('permanent');

    // 2. handleTurnStopping auto-pauses real hm2b run on step-capped AND does NOT clear errorRetries on stall re-wake
    const tmpDir = mkTmp('dsh-cap-autopause-');
    expect(installDrvportPack(tmpDir).ok).toBe(true);
    const sid = 'sess-cap-pause';
    const started = await runHm2bRunner(tmpDir, ['run', '--input', 'd21x https://example.com/v https://example.com/t', '--session-id', sid, '--json', '--allow-local-gates']);
    expect(started.exitCode, started.stderr).toBe(0);
    const state = createIdleState();
    const runtime = defaultRuntime({ projectRoot: tmpDir });
    const r1 = await handleTurnStopping({ sessionId: sid, steer: () => {}, state, runtime, turn: 1, stepSeq: 1, perStepCap: 1, retryDelaysMs: [] });
    expect(r1.injected).toBe(true);
    const key = `${r1.runId}::${r1.stepId}`;
    state.errorRetries.set(key, 2);
    // Simulate a second stall wake -> perStepCap=2 would keep errorRetries intact
    const r2 = await handleTurnStopping({ sessionId: sid, steer: () => {}, state, runtime, turn: 1, stepSeq: 2, perStepCap: 2, retryDelaysMs: [] });
    expect(r2.injected).toBe(true);
    expect(state.errorRetries.get(key)).toBe(2);
    // Third wake hits perStepCap=2 -> auto-pauses the run instead of leaving it stuck in `running`
    const r3 = await handleTurnStopping({ sessionId: sid, steer: () => {}, state, runtime, turn: 1, stepSeq: 3, perStepCap: 2, retryDelaysMs: [] });
    expect(r3.injected).toBe(false);
    expect(r3.reason).toBe('step-capped');
    expect(r3.autoPaused).toBe(true);
    const afterStatus = await runHm2bRunner(tmpDir, ['status', '--json', '--session-id', sid]);
    expect(JSON.parse(afterStatus.stdout).data?.run?.status).toBe('paused');

    // 3. `/hm2b-pause` is idempotent on an already-paused run
    setActiveConfig({ enableWslBridge: false, projectDir: tmpDir });
    const ctx = new Context();
    const cmds = new Map<string, any>();
    (ctx as any).provide('workingDirectory');
    (ctx as any).set('workingDirectory', { get: () => tmpDir });
    (ctx as any).provide('commands');
    (ctx as any).set('commands', { register: (def: any) => { cmds.set(def.name, def); return () => {}; } });
    const disposeCmds = registerDrvportCommands(ctx);
    try {
      const pauseAgain = await cmds.get('hm2b-pause').handler({
        agent: { id: sid, session: { id: sid }, status: 'idle' },
        rawInput: '',
        signal: new AbortController().signal,
      });
      expect(pauseAgain.kind).toBe('success');
      expect(pauseAgain.text).toContain('paused');
    } finally {
      disposeCmds();
      setActiveConfig({});
    }

    // 4. Cross-session send_message bypass using exact persisted childId UUID is blocked (real disk reload under isolated DSH_HOME)
    const workersFile = getManagedWorkersFilePath();
    fs.mkdirSync(path.dirname(workersFile), { recursive: true });
    fs.writeFileSync(
      workersFile,
      JSON.stringify({
        schema: 'dsh.drvport.managed-workers/v1',
        updatedAt: new Date().toISOString(),
        workers: {
          'uuid-orphan-cross-sess': {
            childId: 'uuid-orphan-cross-sess',
            parentSessionId: 'old-lead-session',
            shardId: 'c1-rtc',
            agentName: 'agent-2',
            stepId: 'driver-port',
            mode: 'scoped_write',
            recordedAt: new Date().toISOString(),
          },
        },
      }),
      'utf8',
    );
    const m = new DrvportParallelManager();
    expect(m.guardSendMessageBypass('new-lead-session', 'send_message', { recipient: 'uuid-orphan-cross-sess', message: 'go' }).blocked).toBe(true);
    expect(m.guardSendMessageBypass('new-lead-session', 'send_message', { recipient: 'agent-2', message: 'hi' }).blocked).toBe(false);
    expect(m.guardSendMessageBypass('old-lead-session', 'send_message', { recipient: 'agent-2', message: 'hi' }).blocked).toBe(true);

    // 5. Inline step hints cover build / integrate / consume / cases (non-returning CLI) / driver-port
    expect(buildInlineStepContractHint('node .hm2b/bin/hm2b.js submit --step goal', 'run/R1 running step/driver-port')).toContain('native-static-check.mjs');
    expect(buildInlineStepContractHint('node .hm2b/bin/hm2b.js submit --step driver-port', 'run/R1 running step/build')).toContain('$SDK/.config');
    expect(buildInlineStepContractHint('node .hm2b/bin/hm2b.js submit --step build', 'run/R1 running step/integrate')).toContain('aic_native_dev.c');
    expect(buildInlineStepContractHint('node .hm2b/bin/hm2b.js submit --step integrate', 'run/R1 running step/consume')).toContain('consumerForbid');
    expect(buildInlineStepContractHint('node .hm2b/bin/hm2b.js submit --step burn', 'run/R1 running step/cases')).toContain('test_i2s_loopback');

    // 6. Nested SDK root descent (`code/luban-lite-d21x` -> `code/luban-lite-d21x/luban/luban-lite`)
    const nestedRoot = mkTmp('dsh-nested-sdk-');
    fs.mkdirSync(path.join(nestedRoot, '.drvport', 'evidence'), { recursive: true });
    fs.mkdirSync(path.join(nestedRoot, 'code', 'luban-lite-d21x', 'luban', 'luban-lite', 'bsp', 'artinchip', 'drv', 'uart'), { recursive: true });
    fs.writeFileSync(
      path.join(nestedRoot, '.drvport', 'evidence', 'fetch.json'),
      JSON.stringify({ schema: 'hm2b.evidence/v2', step: 'fetch', facts: { repo_dir: 'code/luban-lite-d21x' } }),
    );
    const statusSpy = vi.spyOn(await import('../src/drvport/status.js'), 'queryRunStatus').mockResolvedValue({
      runId: 'R-NEST',
      sessionId: 'lead-nest',
      stepId: 'driver-port',
      runStatus: 'running',
      stepStatus: 'active',
      agent: 'drvport-architect',
    });
    const mNest = new DrvportParallelManager();
    mNest.updateSettings('lead-nest', { enabled: true }, nestedRoot);
    const nestRes = await mNest.runWave({
      ctx: { get: () => undefined } as unknown as Context,
      parentAgent: { id: 'lead-nest' } as any,
      target: { mode: 'local', linuxWorkdir: nestedRoot, hostWorkspaceDir: nestedRoot, source: 'local' },
      plan: {
        stepId: 'driver-port',
        mode: 'scoped_write',
        shards: [{ shardId: 's1', task: 'port', drivers: ['uart'], writePaths: ['bsp/artinchip/drv/uart'] }],
      },
    });
    statusSpy.mockRestore();
    expect(nestRes.ok).toBe(false);
    expect(nestRes.error).toContain('code/luban-lite-d21x/luban/luban-lite/bsp/artinchip/drv/uart');
  }, 30_000);

  it('kills WSL process group on AbortSignal, handles >16KB script with stdin, and surfaces grep errors & SIGPIPE cleanly', async (context) => {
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

    // 1. AbortSignal kills orphaned Linux child inside WSL (unique marker must vanish shortly after abort)
    const marker = `dsh_pgid_test_${Date.now()}`;
    const ac = new AbortController();
    const p = execBashInTarget(target, `bash -c 'sleep 30; true' _ ${marker}`, { timeoutMs: 20_000, signal: ac.signal });
    let sawAlive = false;
    for (let i = 0; i < 15; i += 1) {
      await new Promise((r) => setTimeout(r, 150));
      const alive = await execBashInTarget(target, `pgrep -f -- ${marker} || true`, { timeoutMs: 8_000 });
      if (alive.stdout.trim()) {
        sawAlive = true;
        break;
      }
    }
    expect(sawAlive).toBe(true);
    ac.abort();
    const abortedRes = await p;
    expect(abortedRes.aborted).toBe(true);
    let stillAlive = 'pending';
    for (let i = 0; i < 12; i += 1) {
      await new Promise((r) => setTimeout(r, 250));
      const checkAlive = await execBashInTarget(target, `pgrep -f -- ${marker} || true`, { timeoutMs: 8_000 });
      stillAlive = checkAlive.stdout.trim();
      if (!stillAlive) break;
    }
    expect(stillAlive).toBe('');

    // 2. Large script (>16 KB base64) WITH stdin input must NOT hit ENAMETOOLONG
    const bigPad = 'y'.repeat(18_000);
    const bigStdinRes = await execArgvInTarget(
      target,
      [
        'node',
        '-e',
        `const pad = ${JSON.stringify(bigPad)}; let d = ""; process.stdin.on("data", c => d += c); process.stdin.on("end", () => process.stdout.write(pad.length + ":" + d));`,
      ],
      { input: 'stdin-ok', timeoutMs: 10_000 },
    );
    expect(bigStdinRes.exitCode, bigStdinRes.stderr).toBe(0);
    expect(bigStdinRes.stdout).toBe('18000:stdin-ok');

    // 3. Invalid regex in oh_wsl_fs grep and missing path in glob surface errors instead of silently returning empty
    const fsTool = createWslFsTool(toWslUncPath(distro, '/tmp'));
    const badRegexRes = await fsTool.execute({ op: 'grep', path: '.', pattern: '[unclosed' });
    expect(badRegexRes.content).not.toBe('(无匹配结果)');
    expect(badRegexRes.content.length).toBeGreaterThan(0);
    const badGlobRes = await fsTool.execute({ op: 'glob', path: 'dsh_nonexistent_dir_xyz_999', pattern: '*.c' });
    expect(badGlobRes.content).not.toBe('(无匹配文件)');
    expect(badGlobRes.content).toMatch(/no such file|failed|失败/i);

    // 4. Atomic write check via local mode
    const localRoot = mkTmp('dsh-atomic-write-');
    setActiveConfig({ enableWslBridge: false });
    try {
      const localFs = createWslFsTool(localRoot);
      const wRes = await localFs.execute({ op: 'write', file_path: 'a.c', content: 'int x = 1;\n' });
      expect(wRes.content).toContain('已写入');
      expect(fs.readFileSync(path.join(localRoot, 'a.c'), 'utf8')).toBe('int x = 1;\n');
      expect(fs.readdirSync(localRoot).filter((f) => f.includes('.dsh-tmp-'))).toEqual([]);
    } finally {
      setActiveConfig({});
    }
  }, 60_000);

  it('fixes review-round bugs: numeric #if pinmux, compound AiBurn bypass, cd&&submit, burnSilent retry, output/.config drift, errorRetries/timeout-AbortError, resolveDrvportTarget overrides, multi-field send_message, nested fetch-probe/fallback, and /hm2b-run//hm2b-pause', async () => {
    // 1. Numeric `#if` / `#elif` / hex / `#define` in pinmux.c (not boolean coercion!)
    const numPinmux = `
#define AIC_REV 2
#ifdef AIC_USING_UART0
  {5, PIN_PULL_DIS, 3, "PA.0"},
#endif
#if AIC_MODE == 2
  {2, PIN_PULL_DIS, 3, "PA.0"},
#endif
#if AIC_LEVEL >= 3
  {3, PIN_PULL_DIS, 3, "PA.0"},
#endif
#if AIC_REV == 0x2 && AIC_USE_ALT == 1
  {4, PIN_PULL_DIS, 3, "PA.0"},
#endif
`;
    expect(parsePinmuxConflicts(numPinmux, 'CONFIG_AIC_USING_UART0=y\nCONFIG_AIC_MODE=1\nCONFIG_AIC_LEVEL=2\nCONFIG_AIC_USE_ALT=0\n')).toEqual([]);
    expect(parsePinmuxConflicts(numPinmux, 'CONFIG_AIC_USING_UART0=y\nCONFIG_AIC_MODE=2\n')).toHaveLength(1);
    expect(parsePinmuxConflicts(numPinmux, 'CONFIG_AIC_USING_UART0=y\nCONFIG_AIC_LEVEL=3\n')).toHaveLength(1);
    expect(parsePinmuxConflicts(numPinmux, 'CONFIG_AIC_USING_UART0=y\nCONFIG_AIC_USE_ALT=1\n')).toHaveLength(1);

    // 2. `d211-flash-auto.sh` default ini shares the AiBurn restart budget with direct restarts:
    //    once a restart consumed it, a default ini retry (and compound mentions of the script) are
    //    blocked, while `--skip-reload` remains allowed.
    resetPowerCycleGuard('sess-aiburn-compound');
    expect(guardAiBurnRestartCommand('sess-aiburn-compound', 'oh_wsl_exec', { command: 'powershell.exe -File restart_aiburn.ps1' }, 1_000).blocked).toBe(false);
    expect(guardAiBurnRestartCommand('sess-aiburn-compound', 'oh_wsl_exec', { command: 'powershell.exe -File restart_aiburn.ps1; bash d211-flash-auto.sh foo.img' }, 20_000).blocked).toBe(true);
    expect(guardAiBurnRestartCommand('sess-aiburn-compound', 'oh_wsl_exec', { command: 'Stop-Process -Name AiBurn -Force # d211-flash-auto.sh' }, 25_000).blocked).toBe(true);
    const repeatedIni = guardAiBurnRestartCommand('sess-aiburn-compound', 'oh_wsl_exec', { command: 'bash d211-flash-auto.sh foo.img' }, 30_000);
    expect(repeatedIni.blocked).toBe(true);
    expect(repeatedIni.code).toBe('DRVPORT_AIBURN_RESTART_SPAM');
    expect(guardAiBurnRestartCommand('sess-aiburn-compound', 'oh_wsl_exec', { command: 'bash d211-flash-auto.sh foo.img --skip-reload' }, 35_000).blocked).toBe(false);
    resetPowerCycleGuard('sess-aiburn-compound');

    // 3. `extractCommandCdDir` + `tools/pre-execute` resolves `cd <dir> && hm2b submit` even when host cwd differs
    expect(extractCommandCdDir('cd /root/work/d21x && node .hm2b/bin/hm2b.js submit --step closeout')).toBe('/root/work/d21x');
    expect(extractCommandCdDir('cd "$WORK" && node .hm2b/bin/hm2b.js submit --step closeout')).toBeNull();
    expect(extractCommandCdDir('cd - && node .hm2b/bin/hm2b.js submit --step closeout')).toBeNull();

    const otherCwd = mkTmp('dsh-other-cwd-');
    const realRoot = mkTmp('dsh-cd-root-');
    fs.mkdirSync(path.join(realRoot, '.drvport', 'evidence'), { recursive: true });
    fs.mkdirSync(path.join(realRoot, '.hm2b', 'runs', 'R-CD', 'evidence'), { recursive: true });
    fs.writeFileSync(path.join(realRoot, '.hm2b', 'latest.json'), JSON.stringify({ active_run_id: 'R-CD' }));
    fs.writeFileSync(path.join(realRoot, '.hm2b', 'runs', 'R-CD', 'state.json'), JSON.stringify({ current_step_id: 'cases' }));
    fs.writeFileSync(path.join(realRoot, '.hm2b', 'runs', 'R-CD', 'evidence', 'burn.json'), JSON.stringify({ facts: { shell_probe: { bytes: 0 } } }));
    fs.writeFileSync(path.join(realRoot, '.drvport', 'evidence', 'cases.json'), JSON.stringify({ facts: { ab_runs: [] } }));

    setActiveConfig({ enableWslBridge: false });
    const hookCtx = new Context();
    const listeners = new Map<string, any>();
    const origOn = hookCtx.on.bind(hookCtx);
    (hookCtx as any).on = (ev: string, fn: any) => {
      listeners.set(ev, fn);
      return origOn(ev as never, fn);
    };
    const disposeHook = registerDrvportHooks(hookCtx);
    try {
      const preTool = listeners.get('tools/pre-execute');
      const blockedCd = await preTool(
        {
          name: 'oh_wsl_exec',
          arguments: { command: `cd "${realRoot}" && node .hm2b/bin/hm2b.js submit` },
          agent: { id: 'lead-cd' },
          host: { cwd: otherCwd },
          signal: new AbortController().signal,
        },
        async () => ({ kind: 'allow' }),
      );
      expect(blockedCd.kind).toBe('deny');
      expect(blockedCd.info?.code).toBe('DRVPORT_BURN_SILENT_BLOCKED');
    } finally {
      disposeHook();
      setActiveConfig({});
    }

    // 4. `burnSilent` does NOT false-positive when retry booted with bytes > 0 and boot_version
    const retryRoot = mkTmp('dsh-burn-retry-');
    fs.mkdirSync(path.join(retryRoot, '.drvport', 'evidence'), { recursive: true });
    fs.mkdirSync(path.join(retryRoot, '.hm2b', 'runs', 'R-OK', 'evidence'), { recursive: true });
    fs.writeFileSync(path.join(retryRoot, '.hm2b', 'latest.json'), JSON.stringify({ active_run_id: 'R-OK' }));
    fs.writeFileSync(
      path.join(retryRoot, '.hm2b', 'runs', 'R-OK', 'evidence', 'burn.json'),
      JSON.stringify({
        facts: {
          shell_probe: { bytes: 512 },
          boot_version: 'Built on Dec 22 2026 17:28:33',
          notes: ['Attempt 1: shell 120s 未应答; Attempt 2: boot ok'],
        },
      }),
    );
    fs.writeFileSync(path.join(retryRoot, '.drvport', 'evidence', 'cases.json'), JSON.stringify({ facts: { ab_runs: [] } }));
    const retryOk = await guardHm2bSubmit({
      target: { mode: 'local', linuxWorkdir: retryRoot, hostWorkspaceDir: retryRoot, source: 'local' },
      toolName: 'oh_wsl_exec',
      toolInput: { command: 'node .hm2b/bin/hm2b.js submit --step cases' },
    });
    expect(retryOk.blocked).toBe(false);

    // 5. `burn` catches dirty `output/*native*/.config` even when build.json omits image/config and $SDK/.config is clean
    const outDriftRoot = mkTmp('dsh-out-drift-');
    const sdk = path.join(outDriftRoot, 'code', 'sdk');
    const outNative = path.join(sdk, 'output', 'd21x_native');
    const pmDir = path.join(sdk, 'target', 'd21x', 'b1');
    fs.mkdirSync(outNative, { recursive: true });
    fs.mkdirSync(pmDir, { recursive: true });
    fs.mkdirSync(path.join(outDriftRoot, '.drvport', 'evidence'), { recursive: true });
    fs.writeFileSync(path.join(sdk, '.config'), 'CONFIG_PRJ_CHIP="d21x"\nCONFIG_PRJ_BOARD="b1"\nCONFIG_AIC_USING_UART0=y\n');
    fs.writeFileSync(path.join(outNative, '.config'), 'CONFIG_PRJ_CHIP="d21x"\nCONFIG_PRJ_BOARD="b1"\nCONFIG_AIC_USING_UART0=y\nCONFIG_AIC_USING_GPAI0=y\n');
    fs.writeFileSync(path.join(pmDir, 'pinmux.c'), '#ifdef AIC_USING_UART0\n{5,0,3,"PA.0"},\n#endif\n#ifdef AIC_USING_GPAI0\n{2,0,3,"PA.0"},\n#endif\n');
    fs.writeFileSync(path.join(outDriftRoot, '.drvport', 'evidence', 'build.json'), JSON.stringify({ facts: {} }));
    const driftBlocked = await guardHm2bSubmit({
      target: { mode: 'local', linuxWorkdir: outDriftRoot, hostWorkspaceDir: outDriftRoot, source: 'local' },
      toolName: 'oh_wsl_exec',
      toolInput: { command: 'node .hm2b/bin/hm2b.js submit --step burn' },
    });
    expect(driftBlocked.blocked).toBe(true);
    expect(driftBlocked.code).toBe('DRVPORT_PINMUX_CONFLICT');
    expect(driftBlocked.reason).toContain('output/d21x_native/.config');

    // 6. `markSessionProgress` keeps `errorRetries` unless `{ resetErrorRetries: true }`; timeout/stream AbortError is transient; onPermanentPause fires
    const errState = createIdleState();
    errState.errorRetries.set('R1::driver-port', 2);
    markSessionProgress(errState);
    expect(errState.errorRetries.get('R1::driver-port')).toBe(2);
    markSessionProgress(errState, { resetErrorRetries: true });
    expect(errState.errorRetries.size).toBe(0);

    expect(classifyAgentError(Object.assign(new Error('Request aborted due to timeout'), { name: 'AbortError' }))).toBe('transient');
    expect(classifyAgentError(new Error('stream aborted by server'))).toBe('transient');
    expect(classifyAgentError(Object.assign(new Error('Request aborted'), { name: 'AbortError' }))).toBe('cancelled');
    expect(classifyAgentError(new Error('user_cancel aborted timeout'))).toBe('cancelled');

    const permPauseDir = mkTmp('dsh-perm-pause-');
    expect(installDrvportPack(permPauseDir).ok).toBe(true);
    const permSid = 'sess-perm-cb';
    expect((await runHm2bRunner(permPauseDir, ['run', '--input', 'd21x https://example.com/v https://example.com/t', '--session-id', permSid, '--json', '--allow-local-gates'])).exitCode).toBe(0);
    const onPerm = vi.fn(async () => {});
    const permRes = await handleAgentError({
      sessionId: permSid,
      error: Object.assign(new Error('401 Unauthorized'), { status: 401 }),
      followup: () => {},
      runtime: defaultRuntime({ projectRoot: permPauseDir }),
      onPermanentPause: onPerm,
    });
    expect(permRes.action).toBe('paused');
    expect(onPerm).toHaveBeenCalledTimes(1);

    // 7. `resolveDrvportTarget` preserves bound linuxWorkdir on distroOverride alone and honors linuxWorkdirOverride without distroOverride
    if (process.platform === 'win32') {
      setActiveConfig({ enableWslBridge: true });
      const wsBind = mkTmp('dsh-wsl-bind-');
      saveWslBinding(wsBind, 'Ubuntu-24.04', '/root/work/d21x');
      const onlyDistro = resolveDrvportTarget(wsBind, { distroOverride: 'Ubuntu-24.04' });
      expect(onlyDistro.mode).toBe('wsl');
      expect(onlyDistro.linuxWorkdir).toBe('/root/work/d21x');
      const onlyWorkdir = resolveDrvportTarget(wsBind, { linuxWorkdirOverride: '/root/other/proj' });
      expect(onlyWorkdir.mode).toBe('wsl');
      if (onlyWorkdir.mode === 'wsl') expect(onlyWorkdir.distro).toBe('Ubuntu-24.04');
      expect(onlyWorkdir.linuxWorkdir).toBe('/root/other/proj');
      setActiveConfig({});
    }

    // 8. `WORKER_FORBIDDEN_TOOLS` includes `send_message`, and multi-field `send_message` bypass is blocked
    expect(WORKER_FORBIDDEN_TOOLS).toContain('send_message');
    const workersFile = getManagedWorkersFilePath();
    fs.mkdirSync(path.dirname(workersFile), { recursive: true });
    fs.writeFileSync(
      workersFile,
      JSON.stringify({
        schema: 'dsh.drvport.managed-workers/v1',
        updatedAt: new Date().toISOString(),
        workers: {
          'uuid-multi-field': {
            childId: 'uuid-multi-field',
            parentSessionId: 'old-parent',
            shardId: 'c1-gpio',
            stepId: 'driver-port',
            mode: 'scoped_write',
            recordedAt: new Date().toISOString(),
          },
        },
      }),
      'utf8',
    );
    const mgr = new DrvportParallelManager();
    expect(mgr.guardSendMessageBypass('new-parent', 'send_message', { agent: 'helper', recipient: 'uuid-multi-field' }).blocked).toBe(true);

    // 9. Nested SDK descent on BOTH `fetch-probe.json` and fallback `code/` scan (local mode)
    const nestedFallback = mkTmp('dsh-nested-fb-');
    fs.mkdirSync(path.join(nestedFallback, 'code', 'luban-lite-d21x', 'luban', 'luban-lite', 'bsp', 'artinchip', 'drv', 'uart'), { recursive: true });
    fs.writeFileSync(path.join(nestedFallback, 'code', 'luban-lite-d21x', 'luban', 'luban-lite', 'SConstruct'), '# scons\n');
    const statusSpy = vi.spyOn(await import('../src/drvport/status.js'), 'queryRunStatus').mockResolvedValue({
      runId: 'R-NFB',
      sessionId: 'lead-nfb',
      stepId: 'driver-port',
      runStatus: 'running',
      stepStatus: 'active',
      agent: 'drvport-architect',
    });
    const mFb = new DrvportParallelManager();
    mFb.updateSettings('lead-nfb', { enabled: true }, nestedFallback);
    const fbRes = await mFb.runWave({
      ctx: { get: () => undefined } as unknown as Context,
      parentAgent: { id: 'lead-nfb' } as any,
      target: { mode: 'local', linuxWorkdir: nestedFallback, hostWorkspaceDir: nestedFallback, source: 'local' },
      plan: {
        stepId: 'driver-port',
        mode: 'scoped_write',
        shards: [{ shardId: 's1', task: 'port', drivers: ['uart'], writePaths: ['bsp/artinchip/drv/uart'] }],
      },
    });
    expect(fbRes.ok).toBe(false);
    expect(fbRes.error).toContain('code/luban-lite-d21x/luban/luban-lite/bsp/artinchip/drv/uart');

    fs.mkdirSync(path.join(nestedFallback, '.drvport'), { recursive: true });
    fs.writeFileSync(path.join(nestedFallback, '.drvport', 'fetch-probe.json'), JSON.stringify({ SDK_ROOT: 'code/luban-lite-d21x' }));
    const fpRes = await mFb.runWave({
      ctx: { get: () => undefined } as unknown as Context,
      parentAgent: { id: 'lead-nfb' } as any,
      target: { mode: 'local', linuxWorkdir: nestedFallback, hostWorkspaceDir: nestedFallback, source: 'local' },
      plan: {
        stepId: 'driver-port',
        mode: 'scoped_write',
        shards: [{ shardId: 's1', task: 'port', drivers: ['uart'], writePaths: ['bsp/artinchip/drv/uart'] }],
      },
    });
    statusSpy.mockRestore();
    expect(fpRes.ok).toBe(false);
    expect(fpRes.error).toContain('code/luban-lite-d21x/luban/luban-lite/bsp/artinchip/drv/uart');

    // 10. `/hm2b-run` surfaces persisted parallel override AND `/hm2b-pause` handles completed run gracefully
    const cmdDir = mkTmp('dsh-cmd-notice-');
    expect(installDrvportPack(cmdDir).ok).toBe(true);
    const runSid = 'sess-cmd-notice';
    expect((await runHm2bRunner(cmdDir, ['run', '--input', 'd21x https://example.com/v https://example.com/t', '--session-id', runSid, '--json', '--allow-local-gates'])).exitCode).toBe(0);
    expect((await runHm2bRunner(cmdDir, ['cancel', '--session-id', runSid])).exitCode).toBe(0);
    drvportParallelManager.updateSettings(runSid, { enabled: true, maxConcurrency: 6, timeoutSec: 3600 }, cmdDir);
    setActiveConfig({ enableWslBridge: false, projectDir: cmdDir });
    const cmdCtx = new Context();
    const cmds = new Map<string, any>();
    (cmdCtx as any).provide('workingDirectory');
    (cmdCtx as any).set('workingDirectory', { get: () => cmdDir });
    (cmdCtx as any).provide('commands');
    (cmdCtx as any).set('commands', { register: (def: any) => { cmds.set(def.name, def); return () => {}; } });
    const disposeCmds = registerDrvportCommands(cmdCtx);
    try {
      const followups: string[] = [];
      const runOut = await cmds.get('hm2b-run').handler({
        agent: { id: runSid, session: { id: runSid }, status: 'idle', followup: (m: any) => followups.push(m.content[0].text), inject: (m: any) => followups.push(m.content[0].text) },
        rawInput: 'd21x https://example.com/v https://example.com/t',
        signal: new AbortController().signal,
      });
      expect(runOut.kind).toBe('success');
      expect(runOut.text).toContain('/hm2b-parallel off');
      expect(followups.join('\n')).toContain('maxConcurrency=6');

      const pauseCancelled = await cmds.get('hm2b-pause').handler({
        agent: { id: runSid, session: { id: runSid }, status: 'idle' },
        rawInput: '',
        signal: new AbortController().signal,
      });
      expect(pauseCancelled.kind).toBe('success');
      expect(pauseCancelled.text).toContain('cancelled');
    } finally {
      disposeCmds();
      drvportParallelManager.releaseSession(runSid);
      setActiveConfig({});
    }
  }, 30_000);
});
