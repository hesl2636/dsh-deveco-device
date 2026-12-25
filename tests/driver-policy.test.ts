import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  HARDWARE_BLOCKER_KINDS, HARDWARE_REASON_RE, SOFTWARE_BLOCKER_KINDS, SOFTWARE_INCOMPLETE_RE,
  blockerEvidenceExists, classifyBlocker, classifyDriverBlocker, hardwareBlocker, isCoverageGap,
  t3VariantIssues,
} from '../src/drvport/coverage.js';
import {
  detectDriverBatchCommand, detectDriverBatchCommands, extractHm2bSubmitStep, guardHm2bSubmit,
} from '../src/drvport/anti-fraud.js';
import {
  appendLedgerContinuation, formatLedgerSummary, listDriverBatchAssets, readDriverBatchLedger, runDriverBatch,
  type DriverBatchLedger,
} from '../src/drvport/driver-batch.js';
import * as driverBatchMod from '../src/drvport/driver-batch.js';
import * as statusMod from '../src/drvport/status.js';
import * as bridge from '../src/wsl/bridge.js';
import { createIdleState, defaultRuntime, handleTurnStopping } from '../src/drvport/hooks.js';
import { buildInlineStepContractHint } from '../src/wsl/tools.js';

const roots: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

function mkRoot(prefix = 'dsh-policy-'): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  roots.push(root);
  return root;
}

function put(root: string, rel: string, data: unknown): void {
  const abs = path.join(root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, typeof data === 'string' ? data : JSON.stringify(data));
}

function localTarget(root: string) {
  return { mode: 'local' as const, linuxWorkdir: root, hostWorkspaceDir: root, source: 'local' as const };
}

function workspace() {
  const root = mkRoot('dsh-policy-ws-');
  put(root, '.hm2b/latest.json', { active_run_id: 'R1' });
  const write = (rel: string, data: unknown) => put(root, rel, data);
  const evidence = (step: string, facts: unknown) =>
    write('.drvport/evidence/' + step + '.json', { schema: 'hm2b.evidence/v2', run_id: 'R1', step, facts });
  const submit = (step: string) => guardHm2bSubmit({
    target: localTarget(root),
    toolName: 'oh_wsl_exec',
    toolInput: { command: 'node .hm2b/bin/hm2b.js submit ' + (step ? '--step ' + step : '') },
  });
  return { root, write, evidence, submit };
}

const LEGACY = {
  dce: {
    driver: 'dce',
    reason: 'D21x 无 DCE Kconfig/硬件定义；drv_dce.c 仅占位；原生实现不存在',
    evidence: 'logs/scan/dce.txt, logs/map/dce.txt',
  },
  spinor: {
    driver: 'spinor',
    reason: 'D21x 目标板无 SPI NOR；原厂仅 spinor_sfud.c/spinor_fal.c 的 RT-SFUD/FAL 注册胶水，无 HAL 序列可 1:1，需重写更大消费面',
    evidence: 'logs/scan/spinor.txt, logs/map/spinor.txt',
  },
  display: {
    driver: 'display',
    reason: '已完成 DE core/UI 层 8 次 hal 序列 1:1 的部分 native 实现；FB/panel/DSI/RGB/LVDS/视频层仍 residual，未声称全量 PASS',
    evidence: 'logs/scan/display.txt, logs/purity/display.json, logs/halseq/display.json',
  },
  spi: {
    driver: 'spi',
    reason: '源码 rewrite 与编译/纯度通过；目标板无 QSPI1-4 BUS_SPI 硬件，T3 实板不可测（硬件缺失，供后续 SKIP 判定）',
    evidence: 'logs/purity/spi.json, logs/halseq/spi.json',
  },
};

describe('shared hardware-blocker classifier (docs §5)', () => {
  it('requeues legacy display/dce/spinor as software and keeps legacy spi/wdt as evidence-backed hardware', () => {
    const root = mkRoot();
    for (const rel of [
      'logs/scan/dce.txt', 'logs/map/dce.txt', 'logs/scan/spinor.txt', 'logs/map/spinor.txt',
      'logs/scan/display.txt', 'logs/purity/display.json', 'logs/halseq/display.json',
      'logs/purity/spi.json', 'logs/halseq/spi.json', 'logs/diag.md',
    ]) put(root, rel, 'evidence');
    for (const entry of [LEGACY.dce, LEGACY.spinor, LEGACY.display]) {
      const verdict = classifyBlocker(entry, { root });
      expect(verdict.hardware, entry.driver).toBe(false);
      expect(verdict.code, entry.driver).toBe('software_incomplete');
      expect(verdict.reason).toContain('重新入队');
      expect(hardwareBlocker(entry, { root })).toBe(false);
    }
    const spi = classifyBlocker(LEGACY.spi, { root });
    expect(spi).toMatchObject({ hardware: true, kind: 'hardware_missing', code: 'hardware_blocked' });
    expect(classifyBlocker({ driver: 'wdt', reason: '该板缺少此硬件', evidence: 'logs/diag.md' }, { root }))
      .toMatchObject({ hardware: true, kind: 'hardware_missing', code: 'hardware_blocked' });
    // New-run structured verdicts from the real source audit: DCE is d12x-only
    // (unsupported_in_sdk), spinor is NAND-only (board_variant), spi is board_variant.
    // With an explicit hardware kind, a hardware-only reason and a real evidence
    // file, these are hardware blockers even though the legacy wording was software.
    put(root, 'logs/dce-audit.md', 'AIC_DCE_DRV 仅在 sys/d12x/Kconfig.chip；d21x 无该驱动与时钟');
    put(root, 'logs/spinor-audit.md', 'QSPI0=SPINAND；本板 NAND-only，无 d211 SPI NOR 板型');
    expect(classifyBlocker({
      driver: 'dce', kind: 'unsupported_in_sdk',
      reason: 'D21x 不支持 DCE 外设（AIC_DCE_DRV 仅 d12x 提供），d21x 无该驱动硬件定义',
      evidence: 'logs/dce-audit.md',
    }, { root })).toMatchObject({ hardware: true, kind: 'unsupported_in_sdk', code: 'hardware_blocked' });
    expect(classifyBlocker({
      driver: 'spinor', kind: 'board_variant',
      reason: '本板为 NAND-only 板型（QSPI0 接 SPI-NAND），无 d211 SPI NOR 板型',
      evidence: 'logs/spinor-audit.md',
    }, { root })).toMatchObject({ hardware: true, kind: 'board_variant', code: 'hardware_blocked' });
    expect(classifyBlocker({
      driver: 'spi', kind: 'board_variant', reason: '目标板无 QSPI1-4 BUS_SPI 硬件', evidence: 'logs/spinor-audit.md',
    }, { root })).toMatchObject({ hardware: true, kind: 'board_variant' });
    // Comma-separated legacy evidence only needs one existing path.
    expect(blockerEvidenceExists(LEGACY.spi, { root })).toBe(true);
    expect(classifyDriverBlocker).toBe(classifyBlocker);
  });

  it('requires a hardware kind/inference, reason and existing evidence; rejects placeholder/partial/coverage-gap/weak blockers', () => {
    const root = mkRoot();
    put(root, 'logs/ev.md', '板级证据');
    const ok = (extra: Record<string, unknown>) => classifyBlocker({ reason: '该板缺少外接 Flash', evidence: 'logs/ev.md', ...extra }, { root });

    expect(ok({ kind: 'hardware_missing' })).toMatchObject({ hardware: true, kind: 'hardware_missing' });
    expect(ok({ kind: 'board_variant', reason: '目标板为 NAND 版，无 SPI NOR 焊盘' })).toMatchObject({ hardware: true, kind: 'board_variant' });
    expect(ok({ kind: 'unsupported_in_sdk', reason: '该 SDK 不支持该板外设' })).toMatchObject({ hardware: true, kind: 'unsupported_in_sdk' });
    expect(ok({})).toMatchObject({ hardware: true, kind: 'hardware_missing' });

    // Explicit software kinds are never hardware, even with hardware wording.
    for (const kind of SOFTWARE_BLOCKER_KINDS) {
      expect(ok({ kind }).hardware, kind).toBe(false);
    }
    // Residual/placeholder/partial/incomplete semantics disqualify even an explicit hardware kind.
    for (const reason of [
      'display 的残余改写，部分 native 实现未完成',
      '该板缺少此硬件，但驱动仍是占位 stub',
      '目标板无 Flash，但需要重写更大消费面',
      '该板缺少外设，placeholder only',
    ]) {
      expect(ok({ kind: 'hardware_missing', reason }), reason).toMatchObject({ hardware: false, code: 'software_incomplete' });
    }
    // Coverage gaps are never hardware limits.
    expect(ok({ kind: 'hardware_missing', reason: 'batch incomplete: only 10 A/B scenarios were executed' }))
      .toMatchObject({ hardware: false, code: 'coverage_gap' });
    expect(ok({ reason: '本轮只执行了 10 组 A/B，覆盖缺口明显' })).toMatchObject({ hardware: false, code: 'coverage_gap' });
    expect(ok({ kind: 'coverage_gap' })).toMatchObject({ hardware: false, code: 'coverage_gap' });

    // Weak / missing fields.
    expect(classifyBlocker({ kind: 'hardware_missing', evidence: 'logs/ev.md' }, { root }).code).toBe('missing_reason');
    expect(classifyBlocker({ kind: 'hardware_missing', reason: '该板缺少此硬件' }, { root }).code).toBe('missing_evidence');
    expect(classifyBlocker({ kind: 'hardware_missing', reason: '该板缺少此硬件', evidence: 'logs/nope.md' }, { root }).code).toBe('evidence_missing');
    expect(classifyBlocker({ reason: 'not enough time', evidence: 'logs/ev.md' }, { root })).toMatchObject({ hardware: false, code: 'software_incomplete' });
    expect(classifyBlocker({ kind: 'weird_kind', reason: '该板缺少此硬件', evidence: 'logs/ev.md' }, { root }).code).toBe('unknown_kind');
    expect(classifyBlocker(null, { root }).code).toBe('invalid_entry');
    expect(classifyBlocker({ driver: 'dma' }, { root }).code).toBe('missing_reason');

    // Without a project root only the non-empty path syntax is required; evidence candidates still split legacy lists.
    expect(classifyBlocker({ reason: '该板缺少此硬件', evidence: 'logs/whatever.md' }).hardware).toBe(true);
    expect(blockerEvidenceExists({ evidence: 'logs/nope.md' }, { root })).toBe(false);
    expect(blockerEvidenceExists({ evidence: 'logs/ev.md' }, { root, checkEvidence: false })).toBe(true);

    expect(isCoverageGap('batch incomplete: only 10 A/B scenarios were executed')).toBe(true);
    expect(HARDWARE_BLOCKER_KINDS).toEqual(['hardware_missing', 'board_variant', 'unsupported_in_sdk']);
    expect(HARDWARE_REASON_RE.test('board lacks CAN transceiver hardware')).toBe(true);
    expect(SOFTWARE_INCOMPLETE_RE.test('需重写更大消费面')).toBe(true);
  });
});

describe('submission trust boundary uses the shared blocker classifier', () => {
  it('requeues legacy display/dce/spinor instead of isolating them and isolates only evidence-backed spi/wdt', async () => {
    const { root, write, evidence, submit } = workspace();
    write('.drvport/native-inventory.json', {
      drivers: ['display', 'dce', 'spinor', 'spi', 'wdt'].map((driver) => ({ driver, verify: 'T2' })),
    });
    for (const driver of ['display', 'dce', 'spinor', 'spi', 'wdt']) write(`logs/ab-plan/${driver}.md`, 'plan');
    write('logs/scan.txt', '扫描与映射证据');
    write('logs/diag.md', 'spi：目标板无 QSPI1-4 BUS_SPI 硬件（硬件缺失）；wdt：该板缺少此硬件');
    for (const rel of [
      'logs/scan/dce.txt', 'logs/map/dce.txt', 'logs/scan/spinor.txt', 'logs/map/spinor.txt',
      'logs/scan/display.txt', 'logs/purity/display.json', 'logs/halseq/display.json',
      'logs/purity/spi.json', 'logs/halseq/spi.json',
    ]) write(rel, 'legacy evidence');
    write('.hm2b/runs/R1/state.json', { current_step_id: 'driver-port' });
    evidence('driver-port', {
      batch: 'union',
      blocked_drivers: [
        LEGACY.dce, LEGACY.spinor, LEGACY.display, LEGACY.spi,
        { driver: 'wdt', reason: '该板缺少此硬件', evidence: 'logs/diag.md' },
      ],
    });
    const bad = await submit('driver-port');
    expect(bad.blocked).toBe(true);
    expect(bad.reason).toContain('blocked_drivers');
    expect(bad.reason).toContain('display');
    expect(bad.reason).toContain('dce');
    expect(bad.reason).toContain('spinor');
    expect(bad.reason).toContain('重新入队');
    expect(bad.reason).not.toContain('wdt（');
    expect(bad.reason).not.toContain('spi（');

    // Only valid hardware blockers remain: driver-port passes, and both drivers stay isolated from scope.
    evidence('driver-port', {
      batch: 'union',
      blocked_drivers: [LEGACY.spi, { driver: 'wdt', reason: '该板缺少此硬件', evidence: 'logs/diag.md' }],
    });
    expect((await submit('driver-port')).blocked).toBe(false);

    // Evidence path must remain resolvable: deleting it turns the hardware claim back into a requeue item.
    fs.rmSync(path.join(root, 'logs/diag.md'));
    evidence('driver-port', {
      batch: 'union',
      blocked_drivers: [{ driver: 'spi', reason: '目标板无 QSPI1-4 BUS_SPI 硬件', evidence: 'logs/diag.md' }],
    });
    const missing = await submit('driver-port');
    expect(missing.blocked).toBe(true);
    expect(missing.reason).toContain('evidence 路径不存在');
    expect(missing.reason).toContain('spi');
  });

  it('does not let software/weak scenario_gaps excuse missing T1 A/B pairs; valid hardware gaps skip only that driver', async () => {
    const { write, evidence, submit } = workspace();
    write('.drvport/native-inventory.json', { drivers: [{ driver: 'dma', verify: 'T1' }, { driver: 'spi', verify: 'T1' }] });
    write('logs/ab-plan/dma.md', 'dma plan');
    write('logs/ab-plan/spi.md', 'spi plan');
    write('logs/diag.md', 'spi：该板缺少此硬件');
    write('logs/note.md', '时间不够');
    evidence('driver-port', { batch: 'union' });
    const snapshot = { driver: 'dma', scenario: 'read', a_log: 'logs/a', b_log: 'logs/b', snap_a: 'logs/a.snap', snap_b: 'logs/b.snap' };
    const event = { driver: 'dma', scenario: 'irq', a_log: 'logs/irq-a', b_log: 'logs/irq-b' };

    evidence('cases', {
      ab_runs: [],
      scenario_gaps: [
        { driver: 'dma', reason: 'not enough time', evidence: 'logs/note.md' },
        { driver: 'spi', reason: '该板缺少此硬件', evidence: 'logs/diag.md' },
      ],
    });
    let verdict = await submit('cases');
    expect(verdict.blocked).toBe(true);
    expect(verdict.reason).toContain('整批未测');
    expect(verdict.reason).toContain('dma');

    // dma now covered; spi's evidence-backed hardware gap is still a valid T1 exemption.
    evidence('cases', {
      ab_runs: [snapshot, event],
      scenario_gaps: [{ driver: 'spi', reason: '该板缺少此硬件', evidence: 'logs/diag.md' }],
    });
    expect((await submit('cases')).blocked).toBe(false);

    // A batch-wide gap is always a coverage gap, never a hardware limit.
    evidence('cases', {
      ab_runs: [snapshot, event],
      scenario_gaps: [{ driver: '*', reason: 'batch incomplete', evidence: 'logs/note.md' }],
    });
    expect((await submit('cases')).blocked).toBe(true);
  });

  it('accepts only evidence-backed hardware SKIPs and planned skips in closeout; residual/placeholder/weak SKIPs block', async () => {
    const { write, evidence, submit } = workspace();
    write('.drvport/native-inventory.json', {
      drivers: [
        { driver: 'can', verify: 'T2' }, { driver: 'spi', verify: 'T3' },
        { driver: 'gpio', verify: 'T2' }, { driver: 'display', verify: 'T1' },
      ],
    });
    write('logs/diag-can.txt', '开发板未焊接 CAN 收发器');
    write('logs/diag-spi.txt', '该板未装外接 Flash');
    write('logs/display.txt', 'display residual 部分实现');
    evidence('closeout', { final: false });
    const base = [
      {
        driver: 'can', layer: 'T2', verdict: 'SKIP', kind: 'board_variant', reason: '开发板未焊接 CAN 收发器',
        evidence: ['logs/diag-can.txt'], status_basis: 'env_limited_recorded',
      },
      {
        driver: 'spi', layer: 'T3', verdict: 'SKIP', reason: '该板未装外接 Flash',
        evidence: ['logs/diag-spi.txt'], status_basis: 'env_limited_recorded',
      },
      { driver: 'gpio', layer: 'T2', verdict: 'SKIP', reason: '批次未到 C2', purity: 'pending' },
    ];
    write('.drvport/native-final-state.json', {
      run_id: 'R1',
      drivers: [
        ...base,
        {
          driver: 'display', layer: 'T1', verdict: 'SKIP', reason: 'display 仅部分 native 实现，FB/panel 仍 residual，需重写',
          evidence: ['logs/display.txt'], status_basis: 'env_limited_recorded',
        },
      ],
    });
    let verdict = await submit('closeout');
    expect(verdict.code).toBe('DRVPORT_MASS_SKIP_BLOCKED');
    expect(verdict.reason).toContain('不是可回查的硬件限制');
    expect(verdict.reason).toContain('display');
    expect(verdict.reason).not.toContain('can（');

    // Justified hardware SKIPs + planned skip are accepted.
    write('.drvport/native-final-state.json', { run_id: 'R1', drivers: base });
    expect((await submit('closeout')).blocked).toBe(false);

    // Hardware wording with a missing evidence file is a weak blocker -> requeued.
    write('.drvport/native-final-state.json', {
      run_id: 'R1',
      drivers: [{ ...base[0], evidence: ['logs/no-such-diag.txt'] }, base[1], base[2]],
    });
    verdict = await submit('closeout');
    expect(verdict.blocked).toBe(true);
    expect(verdict.code).toBe('DRVPORT_MASS_SKIP_BLOCKED');
    expect(verdict.reason).toContain('can');
    expect(verdict.reason).toContain('evidence 路径不存在');

    // Explicit hardware kind cannot smuggle placeholder/partial code.
    write('.drvport/native-final-state.json', {
      run_id: 'R1',
      drivers: [
        {
          driver: 'can', layer: 'T2', verdict: 'SKIP', kind: 'hardware_missing',
          reason: '该板缺少 CAN，但驱动代码仍是占位 stub', evidence: ['logs/diag-can.txt'],
          status_basis: 'env_limited_recorded',
        },
        base[1], base[2],
      ],
    });
    verdict = await submit('closeout');
    expect(verdict.blocked).toBe(true);
    expect(verdict.code).toBe('DRVPORT_MASS_SKIP_BLOCKED');
  });
});

describe('driver-batch command trigger recognition', () => {
  it('recognizes real hm2b / driver-batch executions across cd, env, bash -lc, npx/node, quotes and variable paths', () => {
    const cases: Array<[string, string, string]> = [
      ['node .hm2b/bin/hm2b.js run', 'hm2b', 'run'],
      ['cd /root/work/d21x && node .hm2b/bin/hm2b.js submit --step build', 'hm2b', 'submit'],
      ['cd "/root/work/d21x" && FOO=1 node ".hm2b/bin/hm2b.js" resume --json', 'hm2b', 'resume'],
      ['env CI=1 node .hm2b/bin/hm2b.js run --json', 'hm2b', 'run'],
      ['CI=1 bash -lc "cd /root/work/d21x && node .hm2b/bin/hm2b.js submit --step cases"', 'hm2b', 'submit'],
      ['bash -lc \'cd /root/work/d21x && node .hm2b/bin/hm2b.js resume\'', 'hm2b', 'resume'],
      ['npx hm2b run', 'hm2b', 'run'],
      ['npx --yes hm2b submit --step build', 'hm2b', 'submit'],
      ['timeout 1800 node .hm2b/bin/hm2b.js run', 'hm2b', 'run'],
      ['Q="logs/hm2b/R1/driver-batch"; node "$Q/main.mjs" --compile', 'driver-batch', 'compile'],
      ['Q="logs/hm2b/R1/driver-batch"; node "$Q/main.mjs" --auto', 'driver-batch', 'auto'],
      ['Q="logs/hm2b/R1/driver-batch"; bash -lc \'cd /root/work/d21x && node "$Q/main.mjs" --compile\'', 'driver-batch', 'compile'],
      ['node "/root/work/d21x/logs/hm2b/R1/driver-batch/main.mjs" --auto', 'driver-batch', 'auto'],
      ['cd logs/hm2b/R1/driver-batch && node main.mjs --compile', 'driver-batch', 'compile'],
      ['/usr/bin/node ./logs/hm2b/R1/driver-batch/main.mjs --compile', 'driver-batch', 'compile'],
      ['./logs/hm2b/R1/driver-batch/main.mjs --compile', 'driver-batch', 'compile'],
    ];
    for (const [command, kind, action] of cases) {
      const trigger = detectDriverBatchCommand(command);
      expect(trigger, command).toMatchObject({ kind, action });
    }
    const both = detectDriverBatchCommands('node .hm2b/bin/hm2b.js submit --step cases && node logs/hm2b/R1/driver-batch/main.mjs --compile');
    expect(both.map((t) => t.kind + ':' + t.action)).toEqual(['hm2b:submit', 'driver-batch:compile']);
  });

  it('never triggers on grep/echo/cat heredoc/read-only examples or non-advancing modes', () => {
    const negatives = [
      'grep -n "hm2b.js run" README.md',
      'rg "main.mjs --compile" logs',
      'echo "node .hm2b/bin/hm2b.js submit --step cases"',
      'printf "%s\\n" "node .hm2b/bin/hm2b.js run"',
      "cat <<'EOF'\nnode .hm2b/bin/hm2b.js run\nnode logs/hm2b/R1/driver-batch/main.mjs --compile\nEOF",
      'node -e "console.log(\'hm2b.js run\')"',
      'node --input-type=module -e "import hm2b"',
      'bash -lc "grep -n hm2b.js run README.md"',
      'git log --grep "hm2b.js submit"',
      'cat .hm2b/bin/hm2b.js',
      'sed -n "s/hm2b.js run/x/p" a.txt',
      'python3 -c "print(\'node .hm2b/bin/hm2b.js submit\')"',
      'node .hm2b/bin/hm2b.js status',
      'node logs/hm2b/R1/driver-batch/main.mjs --review',
      'node logs/hm2b/R1/driver-batch/main.mjs --status --json',
    ];
    for (const command of negatives) {
      expect(detectDriverBatchCommand(command), command).toBeNull();
    }
  });

  it('extracts submit steps from wrapped invocations but ignores echo/grep examples', () => {
    expect(extractHm2bSubmitStep('oh_wsl_exec', { command: 'node .hm2b/bin/hm2b.js submit --step cases' })).toBe('cases');
    expect(extractHm2bSubmitStep('bash', { command: 'cd /root/work/d21x && FOO=1 node ".hm2b/bin/hm2b.js" submit --step=build' })).toBe('build');
    expect(extractHm2bSubmitStep('oh_wsl_exec', { command: 'bash -lc "cd /root/work/d21x && npx hm2b submit --step green-compare"' })).toBe('green-compare');
    expect(extractHm2bSubmitStep('oh_wsl_exec', { command: 'H=.hm2b/bin/hm2b.js; node "$H" submit --step cases' })).toBe('cases');
    expect(extractHm2bSubmitStep('oh_wsl_exec', { command: 'hm2b submit' })).toBe('__unknown__');
    expect(extractHm2bSubmitStep('oh_wsl_exec', { command: 'echo "node .hm2b/bin/hm2b.js submit --step cases"' })).toBeNull();
    expect(extractHm2bSubmitStep('oh_wsl_exec', { command: 'grep "hm2b.js submit --step cases" notes.txt' })).toBeNull();
    expect(extractHm2bSubmitStep('oh_wsl_exec', { command: 'node .hm2b/bin/hm2b.js run' })).toBeNull();
    expect(extractHm2bSubmitStep('oh_wsl_fs', { command: 'node .hm2b/bin/hm2b.js submit --step cases' })).toBeNull();
  });

  it('keeps anti-fraud guards for wrapped/variable submit commands and does not guard echo examples', async () => {
    const { root, write } = workspace();
    write('.hm2b/runs/R1/state.json', { current_step_id: 'cases' });
    put(root, '.hm2b/runs/R1/evidence/burn.json', { facts: { shell_probe: { bytes: 0 } } });
    const target = localTarget(root);
    expect((await guardHm2bSubmit({
      target, toolName: 'oh_wsl_exec',
      toolInput: { command: 'echo "node .hm2b/bin/hm2b.js submit --step cases"' },
    })).blocked).toBe(false);
    expect((await guardHm2bSubmit({
      target, toolName: 'oh_wsl_exec',
      toolInput: { command: 'grep -n "hm2b.js submit --step cases" notes.txt' },
    })).blocked).toBe(false);
    const wrapped = await guardHm2bSubmit({
      target, toolName: 'oh_wsl_exec',
      toolInput: { command: `bash -lc "cd ${root} && node .hm2b/bin/hm2b.js submit --step cases"` },
    });
    expect(wrapped.blocked).toBe(true);
    expect(wrapped.code).toBe('DRVPORT_BURN_SILENT_BLOCKED');
    const viaVar = await guardHm2bSubmit({
      target, toolName: 'oh_wsl_exec',
      toolInput: { command: 'H=.hm2b/bin/hm2b.js; node "$H" submit --step cases' },
    });
    expect(viaVar.blocked).toBe(true);
    expect(viaVar.code).toBe('DRVPORT_BURN_SILENT_BLOCKED');
  });

  it('produces the same inline step hints for wrapped transitions and none for echo examples', () => {
    expect(buildInlineStepContractHint(
      'cd /root/work/d21x && FOO=1 node ".hm2b/bin/hm2b.js" submit --step build',
      'run/R1 running step/integrate',
    )).toContain('aic_native_dev.c');
    expect(buildInlineStepContractHint(
      'bash -lc "cd /root/work/d21x && node .hm2b/bin/hm2b.js submit --step driver-port"',
      'run/R1 running step/build',
    )).toContain('$SDK/.config');
    expect(buildInlineStepContractHint(
      'echo "node .hm2b/bin/hm2b.js submit --step build"',
      'run/R1 running step/integrate',
    )).toBeNull();
  });
});

function sampleLedger(): DriverBatchLedger {
  return {
    schema: 'dsh.driver-batch-ledger/v1',
    run_id: 'R1',
    step: 'driver-port',
    updated_at: '2026-12-24T00:00:00Z',
    max_attempts: 3,
    counts: {
      total: 38, verified: 3, needs_author: 31, needs_compile: 2, compile_failed: 0, deferred: 1, hardware_blocked: 1,
    },
    next: {
      driver: 'audio', action: 'author', attempt: 2, max_attempts: 3, failure_class: 'missing_files',
      issues: ['缺少 probe_native 回调'], files: ['logs/ab-plan/audio.md'], codes: ['missing_files'],
    },
    drivers: {},
    deferred: ['wdt'],
    hardware_blocked: ['spinor'],
  };
}

describe('ledger continuation helpers and bootstrap recovery', () => {
  it('formats a precise continuation and keeps exactly one [DSH_NEXT] as the last line', () => {
    const ledger = sampleLedger();
    const summary = formatLedgerSummary(ledger);
    expect(summary).toContain('[DSH 逐款续推]');
    expect(summary).toContain('3/38');
    expect(summary).toContain('audio');
    expect(summary).toContain('attempt 2/3');
    expect(summary).toContain('missing_files');
    expect(summary).toContain('缺少 probe_native 回调');
    expect(summary).toContain('下一步：');
    expect(summary).toContain('--compile');

    const appended = appendLedgerContinuation('已排程 38 款', ledger);
    const lines = appended.trimEnd().split('\n');
    expect(lines.at(-1)).toBe('[DSH_NEXT] ' + JSON.stringify(ledger.next));
    expect(lines.some((line) => line.startsWith('[DSH 逐款续推]'))).toBe(true);
    expect(appended.match(/\[DSH_NEXT\]/g)).toHaveLength(1);

    // Existing executor output that already ends with [DSH_NEXT] keeps it last and single.
    const existingNext = '[DSH_NEXT] ' + JSON.stringify(ledger.next);
    const merged = appendLedgerContinuation(`逐款队列（driver-port）：已核验 3/38\n${existingNext}`, ledger);
    expect(merged.trimEnd().split('\n').at(-1)).toBe(existingNext);
    expect(merged.match(/\[DSH_NEXT\]/g)).toHaveLength(1);
    expect(merged).toContain('3/38');
    expect(merged.indexOf('[DSH 逐款续推]')).toBeLessThan(merged.indexOf('[DSH_NEXT]'));

    // Already complete output is left untouched.
    const complete = `${summary}\n${existingNext}`;
    expect(appendLedgerContinuation(complete, ledger)).toBe(complete);

    // null next is explicit; deferred / hardware-blocked are surfaced.
    const done = appendLedgerContinuation('', {
      ...ledger, next: null, counts: { total: 38, verified: 38 }, deferred: [], hardware_blocked: [],
    });
    expect(done.trimEnd().split('\n').at(-1)).toBe('[DSH_NEXT] null');
    expect(done).toContain('38/38');
    expect(done).toContain('当前无待处理款');
    expect(appendLedgerContinuation('x', null)).toBe('x');
  });

  it('reads step-scoped ledgers and never leaks a stale root ledger into another step', () => {
    const root = mkRoot();
    const target = localTarget(root);
    put(root, 'logs/hm2b/R1/driver-batch/ledger.json', {
      schema: 'dsh.driver-batch-ledger/v1', run_id: 'R1', step: 'driver-port', counts: { total: 38, verified: 3 }, next: null,
    });
    expect(readDriverBatchLedger(target, 'R1', 'driver-port')?.step).toBe('driver-port');
    expect(readDriverBatchLedger(target, 'R1', 'cases')).toBeNull();
    expect(readDriverBatchLedger(target, 'R1', 'build')).toBeNull();
    expect(readDriverBatchLedger(target, 'bad id', 'driver-port')).toBeNull();
    put(root, 'logs/hm2b/R1/driver-batch/cases/ledger.json', {
      schema: 'dsh.driver-batch-ledger/v1', run_id: 'R1', step: 'cases', counts: { total: 38, verified: 38 }, next: null,
    });
    expect(readDriverBatchLedger(target, 'R1', 'cases')?.step).toBe('cases');
    put(root, 'logs/hm2b/R1/driver-batch/build/ledger.json', {
      schema: 'dsh.driver-batch-ledger/v1', run_id: 'R1', step: 'build', counts: { total: 38, verified: 38 }, next: null,
    });
    expect(readDriverBatchLedger(target, 'R1', 'build')?.step).toBe('build');
  });

  it('enumerates companion assets dynamically (including ledger/probes/t3) and keeps the minimum fallback', () => {
    const assets = listDriverBatchAssets();
    for (const name of ['main.mjs', 'common.mjs', 'ledger.mjs', 'probes.mjs', 'aic_drv_dsh_ab_native.h']) {
      expect(assets).toContain(name);
    }
    for (const optional of ['t3.mjs']) {
      if (fs.existsSync(path.join(process.cwd(), 'assets', 'driver-batch', optional))) expect(assets).toContain(optional);
    }
    expect(assets.every((name) => /\.(?:mjs|h|c)$/i.test(name))).toBe(true);
  });

  it('re-installs assets on resume and returns actionable back-to-driver-port guidance when plan.json is missing', async () => {
    const root = mkRoot();
    const target = localTarget(root);
    put(root, '.hm2b/latest.json', { runs: { s1: { active_run_id: 'R1' } } });
    const state = (step: string) => put(root, '.hm2b/runs/R1/state.json', {
      run_id: 'R1', session_id: 's1', platform: 'd21x', status: 'running', current_step_id: step,
    });
    state('cases');
    const casesText = await runDriverBatch(target, 's1', undefined, { reviewStep: 'cases' });
    expect(casesText).toContain('返回 driver-port 重新生成计划');
    expect(casesText).not.toMatch(/Unexpected end|JSON\.parse|SyntaxError/);
    // Assets (including new modules) are installed on this resume even though plan.json is absent.
    for (const name of ['main.mjs', 'common.mjs', 'ledger.mjs', 'probes.mjs', 'binding.json']) {
      expect(fs.existsSync(path.join(root, 'logs', 'hm2b', 'R1', 'driver-batch', name)), name).toBe(true);
    }
    expect(JSON.parse(fs.readFileSync(path.join(root, 'logs', 'hm2b', 'R1', 'driver-batch', 'binding.json'), 'utf8')))
      .toEqual({ id: 'R1', sid: 's1' });

    for (const step of ['green-compare', 'closeout']) {
      state(step);
      const text = await runDriverBatch(target, 's1', undefined, { reviewStep: step });
      expect(text, step).toContain('返回 driver-port 重新生成计划');
      expect(text, step).not.toContain('Unexpected');
    }

    // Prepare cannot merge without a plan: hook must receive an actionable error (not null/silent success).
    state('build');
    const prepare = await runDriverBatch(target, 's1', undefined, { prepareStep: 'build' });
    expect(prepare).toContain('返回 driver-port 重新生成计划');

    // Wrong session / non-active run stays inert.
    expect(await runDriverBatch(target, 'other')).toBeNull();
    state('cases');
    put(root, '.hm2b/runs/R1/state.json', {
      run_id: 'R1', session_id: 's1', platform: 'd21x', status: 'paused', current_step_id: 'cases',
    });
    expect(await runDriverBatch(target, 's1')).toBeNull();
  });

  it('surfaces the real executor work order, ledger summary and [DSH_NEXT] as the last line', async () => {
    const root = mkRoot('dsh-policy-batch-');
    const target = localTarget(root);
    const drivers = [{ driver: 'dma', verify: 'T1', class: 'C0' }, { driver: 'wdt', verify: 'T1', class: 'C0' }];
    put(root, '.hm2b/latest.json', { runs: { s1: { active_run_id: 'R1' } } });
    put(root, '.hm2b/runs/R1/state.json', {
      run_id: 'R1', session_id: 's1', platform: 'd21x', status: 'running', current_step_id: 'driver-port',
    });
    put(root, '.hm2b/runs/R1/platform.json', {
      evidence: { nativeSurvey: { masterData: Object.fromEntries(drivers.map((d) => [d.driver, d])) } },
    });
    put(root, '.drvport/native-inventory.json', { drivers, drv_dir: 'sdk/bsp/artinchip/drv' });
    put(root, '.drvport/native-rewrite-plans.json', drivers.map(({ driver }) => ({
      driver,
      outputs: [
        `bsp/artinchip/drv/${driver}/drv_${driver}_native.c`,
        `bsp/examples/test-${driver}/test_${driver}_native.c`,
      ],
    })));
    for (const { driver } of drivers) put(root, `sdk/bsp/artinchip/drv/${driver}/drv_${driver}.c`, 'rt_device_t d;');
    for (const name of ['native-purity', 'tools-lib', 'hal-seq-diff', 'native-static-check']) {
      put(root, `.drvport/platforms/d21x/tools/${name}.mjs`, 'export {};');
    }
    const text = await runDriverBatch(target, 's1');
    expect(text).toBeTruthy();
    expect(text).toContain('逐款队列');
    expect(text).toContain('[DSH 逐款续推]');
    expect(text).toContain('0/2');
    expect(text).toContain('attempt 1/3');
    const nonEmpty = (text ?? '').trimEnd().split('\n').filter((line) => line.trim());
    expect(nonEmpty.at(-1)).toMatch(/^\[DSH_NEXT\] /);
    const next = JSON.parse(nonEmpty.at(-1)!.replace(/^\[DSH_NEXT\]\s*/, ''));
    expect(['dma', 'wdt']).toContain(next.driver);
    expect(next.action).toBe('author');
    expect(next.attempt).toBe(1);
    expect((text!.match(/\[DSH_NEXT\]/g) ?? []).length).toBe(1);
    const ledger = readDriverBatchLedger(target, 'R1', 'driver-port');
    expect(ledger?.schema).toBe('dsh.driver-batch-ledger/v1');
    expect(ledger?.counts?.total).toBe(2);
    expect(ledger?.next?.driver).toBe(next.driver);
  });
});

function t3Fixture() {
  const root = mkRoot('dsh-policy-t3-');
  const dir = 'logs/hm2b/R1/driver-batch/mini-native';
  const variantId = 'mini-native-R1-abc';
  const bootVersion = 'mini-native-build-20261224';
  const imageSha = 'a'.repeat(64);
  const elfSha = 'b'.repeat(64);
  const bootLog = dir + '/boot.log';
  const captureLog = dir + '/captures/spi.log';
  const variantPath = dir + '/variant.json';
  put(root, bootLog, `${variantId} ${bootVersion}\nDSH_CHAIN spi mini-native 4096\n`);
  put(root, captureLog, `${variantId} ${bootVersion}\nDSH_CHAIN spi mini-native 4096\n`);
  const variant: Record<string, unknown> = {
    schema: 'dsh.mini-native/v1', run_id: 'R1', variant: 'mini-native', variant_id: variantId,
    defconfig: 'd21x_mini_native_defconfig', image: 'mini-native.img', image_sha256: imageSha,
    elf: 'mini-native.elf', elf_sha256: elfSha, map: 'mini-native.map',
    boot_version: bootVersion, built_at: '2026-12-24T00:00:00Z', drivers: ['spi'],
    boot_log: bootLog, serial: { port: 'COM7', baud: 115200 },
    captures: { spi: { log: captureLog, bytes: 4096, line: 'DSH_CHAIN spi mini-native 4096' } },
  };
  put(root, variantPath, variant);
  const row = { driver: 'spi', layer: 'T3', verdict: 'PASS', evidence: [variantPath, bootLog, captureLog] };
  const writeVariant = (patch: Record<string, unknown>) => put(root, variantPath, { ...variant, ...patch });
  const write = (rel: string, data: unknown) => put(root, rel, data);
  return { root, dir, row, imageSha, variant, variantPath, writeVariant, write };
}

describe('T3 mini-native defense-in-depth (docs §4.2/§5)', () => {
  it('accepts a complete independent variant record and rejects marker-only, reused-image and mismatched evidence', () => {
    const f = t3Fixture();
    expect(t3VariantIssues(f.row, { root: f.root, runId: 'R1' })).toEqual([]);

    // A boot-log / equivalence string pointer alone is never enough.
    const markerOnly = t3VariantIssues({ ...f.row, evidence: ['logs/mini-native/boot.log'] }, { root: f.root, runId: 'R1' });
    expect(markerOnly.join(' ')).toContain('variant.json');
    expect(markerOnly.join(' ')).toContain('捕获日志');

    // Variant image must differ from the main build image.
    expect(t3VariantIssues(f.row, { root: f.root, runId: 'R1', buildSha256: f.imageSha }).join(' ')).toContain('非独立变体');

    // Wrong run / missing variant record.
    expect(t3VariantIssues(f.row, { root: f.root, runId: 'R2' }).join(' ')).toContain('缺本轮独立 mini-native 变体记录');
    expect(t3VariantIssues(f.row, { root: f.root, runId: null }).join(' ')).toContain('缺本轮 run 归属');
  });

  it('rejects partial variant records: missing driver, capture, bytes, hashes, boot/version attribution', () => {
    const f = t3Fixture();
    const issues = (row = f.row) => t3VariantIssues(row, { root: f.root, runId: 'R1' }).join(' ');

    f.writeVariant({ schema: 'dsh.mini-native/v2' });
    expect(issues()).toContain('schema');
    f.writeVariant({ drivers: ['qspi'] });
    expect(issues()).toContain('variant.drivers 未列出 spi');
    f.writeVariant({ captures: {} });
    expect(issues()).toContain('variant.captures 缺 spi');
    f.writeVariant({ captures: { spi: { log: f.dir + '/captures/spi.log', bytes: 0 } } });
    expect(issues()).toContain('字节数必须 > 0');
    f.writeVariant({ captures: { spi: { log: f.dir + '/captures/missing.log', bytes: 4096 } } });
    expect(issues()).toContain('捕获日志不存在');
    f.writeVariant({ image_sha256: '' });
    expect(issues()).toContain('image_sha256');
    f.writeVariant({});
    f.writeVariant({ simulated: true });
    expect(issues()).toContain('simulated');
    f.writeVariant({});
    expect(t3VariantIssues(f.row, { root: f.root, runId: 'R1', buildSha256: f.imageSha }).join(' ')).toContain('非独立变体');
    f.writeVariant({ boot_version: 'other-build' });
    expect(issues()).toContain('boot_version');
    f.writeVariant({ run_id: 'R0' });
    expect(issues()).toContain('归属其他 run');
    f.writeVariant({});

    // Capture log must carry the variant marker and a positive DSH_CHAIN readback.
    f.write(f.dir + '/captures/spi.log', 'DSH_CHAIN spi mini-native 4096\n');
    expect(issues()).toContain('variant_id');
    f.write(f.dir + '/captures/spi.log', 'mini-native-R1-abc mini-native-build-20261224\n');
    expect(issues()).toContain('DSH_CHAIN');
    f.write(f.dir + '/captures/spi.log', 'mini-native-R1-abc mini-native-build-20261224\nDSH_CHAIN spi mini-native 0\n');
    expect(issues()).toContain('字节数必须 > 0');
    f.write(f.dir + '/captures/spi.log', 'mini-native-R1-abc mini-native-build-20261224\nDSH_CHAIN spi mini-native 4096\n');
    expect(issues()).toEqual('');

    // Boot log must attribute the variant boot version and variant id.
    f.write(f.dir + '/boot.log', 'boot log without attribution\n');
    expect(issues()).toContain('boot_version');
    expect(issues()).toContain('variant_id');
  });
});

describe('idle turn-stopping steers from the driver-batch ledger', () => {
  function prepareIdle(sessionId: string, stepId: string) {
    const root = mkRoot('dsh-policy-idle-');
    put(root, '.hm2b/runs/R1/state.json', {
      run_id: 'R1', session_id: sessionId, platform: 'd21x', status: 'running', current_step_id: stepId,
    });
    const runtime = defaultRuntime({ projectRoot: root });
    vi.spyOn(statusMod, 'queryRunStatus').mockResolvedValue({
      runId: 'R1', sessionId, stepId, runStatus: 'running', stepStatus: 'active', agent: 'drvport-architect',
    });
    vi.spyOn(bridge, 'runHookShimInTarget').mockResolvedValue({
      exitCode: 0, stdout: `run/R1 running step/${stepId}`, stderr: '',
    });
    return { root, runtime };
  }

  it('includes done N/38, current driver, attempt, failure_class, next action and [DSH_NEXT] in the steer', async () => {
    const sessionId = 'sess-policy-idle';
    const { root, runtime } = prepareIdle(sessionId, 'driver-port');
    const ledger = sampleLedger();
    put(root, 'logs/hm2b/R1/driver-batch/ledger.json', ledger);
    vi.spyOn(driverBatchMod, 'runDriverBatch').mockResolvedValue('只读复核：已排程 38 款');
    const steered: string[] = [];
    const res = await handleTurnStopping({
      sessionId, steer: (t) => { steered.push(t); }, state: createIdleState(), runtime,
      turn: 1, stepSeq: 1, retryDelaysMs: [],
    });
    expect(res.injected).toBe(true);
    const text = steered[0] ?? '';
    expect(text).toContain('[DSH 逐款续推]');
    expect(text).toContain('3/38');
    expect(text).toContain('audio');
    expect(text).toContain('attempt 2/3');
    expect(text).toContain('missing_files');
    expect(text).toContain('缺少 probe_native 回调');
    expect(text).toContain('--compile');
    expect(text).toContain('[DSH_NEXT] ' + JSON.stringify(ledger.next));
    expect(text).toContain('driver-port');
  });

  it('surfaces plan-missing as a back-to-driver-port steer instead of crashing or jumping state', async () => {
    const sessionId = 'sess-policy-plan-missing';
    const { runtime } = prepareIdle(sessionId, 'cases');
    vi.spyOn(driverBatchMod, 'runDriverBatch').mockResolvedValue(
      '[DSH 逐款执行] 本轮驱动计划缺失（logs/hm2b/R1/driver-batch/plan.json 不存在），无法在 cases 步继续逐款执行；请返回 driver-port 重新生成计划（运行 node .hm2b/bin/hm2b.js submit --step driver-port），不要直接提交 cases。',
    );
    const steered: string[] = [];
    const res = await handleTurnStopping({
      sessionId, steer: (t) => { steered.push(t); }, state: createIdleState(), runtime,
      turn: 1, stepSeq: 1, retryDelaysMs: [],
    });
    expect(res.injected).toBe(true);
    const text = steered[0] ?? '';
    expect(text).toContain('计划缺失');
    expect(text).toContain('返回 driver-port 重新生成计划');
    expect(text).not.toContain('[DSH_NEXT]');
  });
});
