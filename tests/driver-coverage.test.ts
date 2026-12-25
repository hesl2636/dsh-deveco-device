import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { classifyBlocker } from '../src/drvport/coverage.js';
import { bindProbeToHost, extractHm2bSubmitStep, guardHm2bSubmit } from '../src/drvport/anti-fraud.js';
import { buildDriverMatrix } from '../src/panel/driver-matrix.js';
import type { PipelineStepItem } from '../src/panel/types.js';
import { buildInlineStepContractHint } from '../src/wsl/tools.js';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

function workspace() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'drvport-coverage-'));
  roots.push(root);
  function write(file: string, data: unknown) {
    const abs = path.join(root, file);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, typeof data === 'string' ? data : JSON.stringify(data));
  }
  write('.hm2b/latest.json', { active_run_id: 'R1' });
  const evidence = (step: string, facts: unknown) =>
    write('.drvport/evidence/' + step + '.json', { schema: 'hm2b.evidence/v2', run_id: 'R1', step, facts });
  const submit = (step: string) => guardHm2bSubmit({
    target: { mode: 'local', linuxWorkdir: root, hostWorkspaceDir: root, source: 'local' },
    toolName: 'oh_wsl_exec',
    toolInput: { command: 'node ".hm2b/bin/hm2b.js" submit ' + (step ? '--step ' + step : '') },
  });
  return { root, write, evidence, submit };
}

it('resolves Linux evidence inside the WSL project on the host for every blocker stage', () => {
  const { root, write } = workspace();
  write('logs/board.txt', 'board inspection');
  const make = (file: string) => ({ driver: 'cap', kind: 'hardware_missing', reason: '无脉冲源', evidence: file });
  const port = make('/work/project/logs/board.txt');
  const gap = make('logs/board.txt');
  const final = make('/work/project/logs/board.txt');
  const outside = make('/work/project-other/logs/board.txt');
  const dir = make('/work/project/logs');
  const data = { root: '/work/project', inventory: [], plans: [], finalRows: [final, outside, dir],
    facts: { 'driver-port': { blocked_drivers: [port] }, cases: { scenario_gaps: [gap] } } };
  bindProbeToHost(data, { mode: 'wsl', linuxWorkdir: '/work/project', distro: 'Ubuntu',
    uncPath: root, hostWorkspaceDir: root, source: 'binding' });
  expect(data.root).toBe(root);
  for (const entry of [port, gap, final]) expect(classifyBlocker(entry, { root }).hardware).toBe(true);
  for (const entry of [outside, dir]) expect(classifyBlocker(entry, { root }).hardware).toBe(false);
});

const steps: PipelineStepItem[] = ['driver-port', 'build', 'integrate', 'consume', 'cases', 'green-compare', 'diagnose', 'closeout']
  .map((id) => ({ id, title: id, status: 'done', stage: 'validation', gateStatus: 'pass' }));
const gap = "batch incomplete: only 10 A/B scenarios were executed on this image; driver 'adcim' was not board-verified in this run";
const snapshot = { driver: 'dma', scenario: 'read', a_log: 'a', b_log: 'b', snap_a: 'a.snap', snap_b: 'b.snap' };
const event = { driver: 'dma', scenario: 'irq', a_log: 'irq-a', b_log: 'irq-b' };
const comparison = [
  { ...snapshot, l1: 'PASS', l2: 'PASS', l3: 'N/A' },
  { ...event, l1: 'PASS', l2: 'N/A', l3: 'PASS' },
];

describe('driver coverage across the migration and validation handoff', () => {
  it('replays 10/38 L1-only with 28 coverage gaps, including an alternate closeout file and a passing workflow', async () => {
    const { write, evidence, submit } = workspace();
    const drivers = Array.from({ length: 38 }, (_, i) => ({
      driver: 'd' + i, layer: i < 6 ? 'T1' : i === 6 ? 'T3' : 'T2', purity: 'PASS',
      verdict: i < 10 ? 'PASS' : 'SKIP', reason: i < 10 ? '' : gap,
      status_basis: i < 10 ? 'board_ab_pass' : 'env_limited_recorded',
    }));
    write('.drvport/table.json', { run_id: 'R1', drivers });
    evidence('closeout', { final: false, final_state: '.drvport/table.json' });
    const verdict = await submit('closeout');
    expect(verdict.code).toBe('DRVPORT_MASS_SKIP_BLOCKED');
    expect(verdict.reason).toContain('28/38');

    const runs = drivers.slice(0, 10).map(({ driver }) => ({ driver, a_log: driver + '-a', b_log: driver + '-b' }));
    const matrix = buildDriverMatrix({
      inventory: drivers.map((r) => ({ name: r.driver, verify: r.layer, class: 'C1' })),
      stepFacts: {
        'driver-port': { purity: [{ driver: 'd1', verdict: 'PASS' }] },
        build: { ab_coexist: { pass: false }, purity_objects: runs.map(({ driver }) => ({ driver, verdict: 'PASS' })) },
        integrate: { notes: ['registry entries were static fixtures'] },
        consume: { notes: ['compat header maps native calls to rtt2los/RT device implementation'] },
        cases: { ab_runs: runs, scenario_gaps: [{ driver: '*', reason: 'No logs/ab-plan handoff existed' }] },
        'green-compare': { equivalence: runs.map((r) => ({ ...r, l1: 'PASS', l2: 'N/A', l3: 'N/A' })) },
        diagnose: { conclusion: 'insufficient' },
      },
      finalStates: drivers.map((row) => ({ ...row, statusBasis: row.status_basis })),
    }, steps);
    expect(matrix).toMatchObject({ total: 38, verified: 3, incomplete: 35, skipped: 0, levels: { l1: 10, l2: 0, l3: 0 } });
    expect(matrix.warnings).toHaveLength(5);
    expect(matrix.batches[0].incomplete).toBe(35);
    expect(matrix.drivers.find((d) => d.name === 'd1')).toMatchObject({ stage: 'incomplete', stageIndex: 5, note: 'L1 已通过 · 需补测 L2、L3' });
    expect(matrix.drivers.find((d) => d.name === 'd6')?.note).toContain('启动链');
    expect(matrix.drivers.find((d) => d.name === 'd11')?.coverageReason).toBe(gap);
  });

  it('requires nonempty handoffs before submission and honors explicit --drivers and isolated hardware blockers', async () => {
    const { write, evidence, submit } = workspace();
    write('.drvport/native-inventory.json', { drivers: [{ driver: 'dma', verify: 'T1' }, { driver: 'wdt', verify: 'T1' }] });
    write('.hm2b/runs/R1/state.json', { current_step_id: 'driver-port', target_drivers: ['dma'] });
    evidence('driver-port', { batch: 'union', purity: [{ obj: 'sdk/drv_wdt_native.o' }] });
    write('logs/ab-plan/dma.md', '  ');
    const noPlan = await submit('');
    expect(noPlan.reason).toContain('logs/ab-plan');
    expect(noPlan.reason).not.toContain('wdt');
    write('logs/ab-plan/dma.md', 'test_dma read / test_dma_native read: bytes, IRQ and status');
    expect((await submit('driver-port')).blocked).toBe(false);
    write('.hm2b/runs/R1/state.json', {});
    expect((await submit('driver-port')).reason).toContain('wdt');
    write('logs/diag.md', 'wdt：该板缺少此硬件（看门狗未引出，原理图确认）');
    evidence('driver-port', { batch: 'union', blocked_drivers: [{ driver: 'wdt', reason: '该板缺少此硬件', evidence: 'logs/diag.md' }] });
    expect((await submit('driver-port')).blocked).toBe(false);
    evidence('cases', { ab_runs: [], scenario_gaps: [{ driver: '*', reason: 'not enough time' }] });
    expect((await submit('cases')).reason).toContain('整批未测');
    evidence('cases', { ab_runs: [event] });
    expect((await submit('cases')).reason).toContain('L2');
    evidence('cases', { ab_runs: [snapshot, event] });
    expect((await submit('cases')).blocked).toBe(false);
  });

  it('aggregates layers across distinct scenarios, rejects an omitted pair, unrelated snapshot, or failed layer', async () => {
    const { write, evidence, submit } = workspace();
    write('.drvport/native-inventory.json', { drivers: [{ driver: 'dma', verify: 'T1' }] });
    evidence('cases', { ab_runs: [snapshot, event] });
    evidence('green-compare', { all_pass: true, equivalence: comparison.slice(0, 1) });
    const partial = await submit('green-compare');
    expect(partial.reason).toContain('L3');
    expect(partial.reason).toContain('不一致');
    evidence('green-compare', { equivalence: [{ ...comparison[0], snap_b: 'other.snap' }, comparison[1]] });
    expect((await submit('green-compare')).reason).toContain('快照不一致');
    evidence('green-compare', { equivalence: comparison });
    expect((await submit('green-compare')).blocked).toBe(false);
    const matrix = (equivalence: unknown[]) => buildDriverMatrix({
      masterData: { dma: { verify: 'T1' } },
      stepFacts: { cases: { ab_runs: [snapshot, event] }, 'green-compare': { equivalence } },
    }, steps);
    expect(matrix(comparison).verified).toBe(1);
    expect(matrix([comparison[0]]).incomplete).toBe(1);
    expect(matrix([{ ...comparison[0], l1: 'FAIL' }, comparison[1]]).blocked).toBe(1);
  });

  it('rejects failed coexistence, fabricated registration, missing ELF symbols and RT fallback through macros or functions', async () => {
    const { write, evidence, submit } = workspace();
    evidence('build', { nm: 'logs/elf.nm', ab_coexist: { pass: false } });
    expect((await submit('build')).code).toBe('DRVPORT_AB_COEXIST_FAILED');
    evidence('build', { nm: 'logs/elf.nm', ab_coexist: { pass: true, commands: ['test_dma', 'test_dma_native'], strings_log: 'logs/strings' } });
    write('logs/strings', 'test_dma_native\ntest_dma.c\n');
    expect((await submit('build')).reason).toContain('test_dma');
    write('logs/strings', 'test_dma_native\ntest_dma\n');
    expect((await submit('build')).blocked).toBe(false);
    evidence('integrate', { init_symbols: ['aic_dma_native_init'], registry: 'logs/registry.txt' });
    write('logs/registry.txt', '# static expected-name registry fixture for integrate gate\n[aic_native_dev] dma');
    write('logs/elf.nm', '0000 T aic_native_dev_ioctl');
    const missing = await submit('integrate');
    expect(missing.reason).toContain('静态样例');
    expect(missing.reason).toContain('__rt_init_aic_dma_native_init');
    write('logs/registry.txt', '[aic_native_dev] dma');
    write('logs/elf.nm', '0001 R __rt_init_aic_dma_native_init\n0002 T aic_native_dev_register');
    expect((await submit('integrate')).blocked).toBe(false);
    evidence('consume', { compat_header: 'sdk/adapter.h', scan_residual_files: 0 });
    for (const content of [
      '#define aic_pin_native_read rt_pin_read',
      'static inline int aic_pin_native_read(int pin) { return rt_pin_read(pin); }',
    ]) {
      write('sdk/adapter.h', content);
      expect((await submit('consume')).code).toBe('DRVPORT_INCOMPLETE_CONSUME_BLOCKED');
    }
    write('sdk/adapter.h', '/* #define aic_pin_native_read rt_pin_read */\n#define aic_pin_native_read hal_pin_read');
    expect((await submit('consume')).blocked).toBe(false);
  });

  it('requires a mini-native and boot-chain reference for T3, without imposing T1 snapshots', async () => {
    const { write, evidence, submit } = workspace();
    const spi = { driver: 'spi', layer: 'T3', verdict: 'PASS', status_basis: 'board_ab_pass', purity: 'PASS' };
    const run = { ...event, driver: 'spi' };
    evidence('cases', { ab_runs: [run] });
    evidence('green-compare', { equivalence: [{ ...run, l1: 'PASS', l2: 'N/A', l3: 'N/A' }] });
    evidence('closeout', { final: true });
    write('.drvport/native-final-state.json', { drivers: [spi] });
    expect((await submit('closeout')).reason).toContain('启动链');
    const variantId = 'mini-native-R1-1';
    const bootVersion = 'mini-native-build-20261224';
    const variantDir = 'logs/hm2b/R1/driver-batch/mini-native';
    const variantPath = variantDir + '/variant.json';
    const bootLogPath = variantDir + '/boot.log';
    const captureLogPath = variantDir + '/captures/spi.log';
    write(bootLogPath, `${bootVersion}\n[variant ${variantId}]\nDSH_CHAIN spi mini-native 4096\n`);
    write(captureLogPath, `mini-native ${variantId} ${bootVersion}\nDSH_CHAIN spi mini-native 4096\n`);
    write(variantPath, {
      schema: 'dsh.mini-native/v1', run_id: 'R1', variant: 'mini-native', variant_id: variantId,
      defconfig: 'd21x_mini_native_defconfig', image: 'mini-native.img', image_sha256: 'a'.repeat(64),
      elf: 'mini-native.elf', elf_sha256: 'b'.repeat(64), map: 'mini-native.map',
      boot_version: bootVersion, built_at: '2026-12-24T00:00:00Z', drivers: ['spi'],
      boot_log: bootLogPath, boot_log_sha256: 'c'.repeat(64),
      serial: { port: 'COM7', baud: 115200 },
      captures: { spi: { log: captureLogPath, bytes: 4096, line: 'DSH_CHAIN spi mini-native 4096' } },
    });
    write('.drvport/native-final-state.json', { drivers: [{
      ...spi, evidence: [variantPath, bootLogPath, captureLogPath],
    }] });
    expect((await submit('closeout')).blocked).toBe(false);
  });

  it('rejects a T2 claim if the current image omitted it, but does not require CLI coverage or a C0 rewrite', async () => {
    const { write, evidence, submit } = workspace();
    write('.drvport/native-inventory.json', { drivers: [{ driver: 'adcim', verify: 'T2', class: 'C0' }] });
    write('.drvport/native-final-state.json', { drivers: [
      { driver: 'adcim', layer: 'T2', verdict: 'PASS', status_basis: 't2_build_only', purity: 'PASS' },
    ] });
    evidence('driver-port', { hal_seq: [] });
    evidence('build', { purity_objects: [{ obj: 'drv_dma.o', verdict: 'PASS' }] });
    evidence('burn', { boot_version: 'test-build', shell_probe: { bytes: 30 } });
    evidence('closeout', { final: false });
    expect((await submit('closeout')).reason).toContain('本次构建对象纯度');
    evidence('build', { purity_objects: [{ obj: 'drv_adcim.o', verdict: 'PASS' }] });
    expect((await submit('closeout')).blocked).toBe(false);
  });

  it('accepts justified limited batches and rejects stale tables, unmatched board claims and insufficient diagnoses', async () => {
    const { write, evidence, submit } = workspace();
    write('logs/diag.md', 'spi：该板未装外接 Flash（目标板无 QSPI NOR 焊盘）');
    const drivers = [
      { driver: 'dma', layer: 'T1', verdict: 'PASS', status_basis: 'board_ab_pass' },
      { driver: 'can', layer: 'T2', verdict: 'PASS', status_basis: 't2_build_only' },
      { driver: 'spi', layer: 'T3', verdict: 'SKIP', reason: '该板未装外接 Flash', status_basis: 'env_limited_recorded', evidence: ['logs/diag.md'] },
      { driver: 'gpio', layer: 'T2', verdict: 'SKIP', reason: '批次未到 C2', purity: 'pending' },
    ];
    evidence('closeout', { final: false });
    write('.drvport/native-final-state.json', { run_id: 'R0', drivers });
    expect((await submit('closeout')).code).toBe('DRVPORT_STALE_FINAL');
    write('.drvport/native-final-state.json', { run_id: 'R1', drivers });
    expect((await submit('closeout')).reason).toContain('缺本轮');
    evidence('cases', { ab_runs: [snapshot, event] });
    evidence('green-compare', { equivalence: comparison });
    evidence('diagnose', { conclusion: 'insufficient' });
    expect((await submit('closeout')).reason).toContain('证据不足');
    evidence('diagnose', { conclusion: 'pass' });
    expect((await submit('closeout')).blocked).toBe(false);
  });

  it('uses the submitted step, gives early guidance and requires independent submit calls', async () => {
    expect(extractHm2bSubmitStep('bash', 'inspect --step build && node .hm2b/bin/hm2b.js submit --step cases')).toBe('cases');
    const { submit } = workspace();
    expect((await submit('goal && node .hm2b/bin/hm2b.js submit --step driver-port')).code).toBe('DRVPORT_MULTIPLE_SUBMITS');
    const combined = await guardHm2bSubmit({
      target: { mode: 'local', linuxWorkdir: roots[0], hostWorkspaceDir: roots[0], source: 'local' },
      toolName: 'oh_wsl_exec',
      toolInput: { command: 'echo "{}" > .drvport/evidence/cases.json && node .hm2b/bin/hm2b.js submit --step cases' },
    });
    expect(combined.code).toBe('DRVPORT_COMBINED_SUBMIT');
    expect(buildInlineStepContractHint('node .hm2b/bin/hm2b.js submit', 'run/R1 running step/driver-port')).toContain('logs/ab-plan/');
    expect(buildInlineStepContractHint('node .hm2b/bin/hm2b.js submit', 'run/R1 running step/green-compare')).toContain('L1/L2/L3');
  });
});
