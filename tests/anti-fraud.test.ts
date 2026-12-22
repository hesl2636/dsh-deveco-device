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
  resetPowerCycleGuard,
} from '../src/drvport/anti-fraud.js';
import { setActiveConfig } from '../src/config.js';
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
});
