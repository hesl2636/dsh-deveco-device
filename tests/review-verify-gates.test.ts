/**
 * P0 review regression tests (D21X-38-REVIEW-ddceb7c.md items 1, 2, 4).
 *
 * These tests drive the REAL gates extracted from assets/drvport/pack.tar.gz
 * against raw legacy A/B log pairs captured on the historical run
 * R20261222T121645Z-4092ef. They prove the executor -> pack gate contract:
 *   cases (cmd echo) -> green-compare (L1 normalization replay) -> closeout
 *   (legacy readback marker + independent T3 mini-native row).
 *
 * The 38-row final state built here is a synthetic, contract-valid fixture
 * around those 5 legacy + 4 T3 rows (fixture variant from t3.mjs). It is NOT
 * board evidence for any new image.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { afterAll, describe, expect, it } from 'vitest';
import { readTarGzEntries } from '../src/drvport/tar-extract.js';

const REPO = process.cwd();
const PACK = path.join(REPO, 'assets', 'drvport', 'pack.tar.gz');
const MANIFEST = path.join(REPO, 'assets', 'drvport', 'manifest.json');
const ASSETS = path.join(REPO, 'assets', 'driver-batch');
const FIXTURES = path.join(REPO, 'tests', 'fixtures', 'review-legacy');

const LEGACY_DRIVERS = ['dma', 'psadc', 'tsen', 'i2c', 'rtc'] as const;
const EXPECTED_CMD: Record<string, string> = {
  dma: 'test_dma_', psadc: 'test_psadc', tsen: 'test_tsen', i2c: 'scan i2c3', rtc: 'test_alarm',
};
const EXPECTED_READBACK: Record<string, string> = {
  dma: 'readback=4096',
  psadc: 'readback=3.0000',
  tsen: 'readback=Starting single mode',
  i2c: 'readback=5D',
  rtc: 'readback=Test alarm callback function.',
};
const T3_DRIVERS = ['qspi', 'spi', 'spinand', 'spinor'] as const;
const DRIVER_LAYERS: Array<[string, string]> = [
  ['dma', 'T1'], ['ve', 'T1'], ['wri', 'T1'], ['cap', 'T1'], ['psadc', 'T1'], ['rtc', 'T1'],
  ['tsen', 'T1'], ['audio', 'T1'], ['ge', 'T1'], ['i2c', 'T1'], ['i2s', 'T1'], ['mtop', 'T1'],
  ['pwm', 'T1'], ['sdmc', 'T1'], ['wdt', 'T1'], ['display', 'T1'], ['uart', 'T1'],
  ['adcim', 'T2'], ['dce', 'T2'], ['efuse', 'T2'], ['spienc', 'T2'], ['syscfg', 'T2'],
  ['dvp', 'T2'], ['gpio', 'T2'], ['hrtimer', 'T2'], ['mac', 'T2'], ['qep', 'T2'], ['can', 'T2'],
  ['ce', 'T2'], ['cir', 'T2'], ['epwm', 'T2'], ['gpai', 'T2'], ['rtp', 'T2'], ['pm', 'T2'],
  ['qspi', 'T3'], ['spi', 'T3'], ['spinand', 'T3'], ['spinor', 'T3'],
];
const MAIN_VERSION = 'Dec 24 2026 15:00:00';
const VARIANT_VERSION = 'Dec 24 2026 15:30:00';

const sha256 = (value: Buffer | string) => createHash('sha256').update(value).digest('hex');

function writeBuf(root: string, rel: string, data: Buffer | string) {
  const abs = path.join(root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, data);
}
function writeText(root: string, rel: string, data: string) { writeBuf(root, rel, data); }
function writeJson(root: string, rel: string, value: unknown) {
  writeText(root, rel, JSON.stringify(value, null, 2) + '\n');
}
function readJson(root: string, rel: string): any {
  return JSON.parse(fs.readFileSync(path.join(root, rel), 'utf8'));
}
function readText(root: string, rel: string): string {
  return fs.readFileSync(path.join(root, rel), 'utf8');
}

interface GateResult { ok: boolean; code: number; stdout: string; stderr: string }

function runStepGate(root: string, step: string, env: Record<string, string> = {}): GateResult {
  const file = step === 'cases' ? 'gate-native-cases.mjs'
    : step === 'green-compare' ? 'gate-native-ab.mjs'
      : step === 'closeout' ? 'gate-native-closeout.mjs'
        : '';
  if (!file) throw new Error('unknown step ' + step);
  const gate = path.join(root, '.drvport', 'platforms', 'd21x', 'checks', file);
  try {
    const stdout = execFileSync(process.execPath, [gate, step], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, HM2B_PLATFORM_FILE: '', ...env },
    });
    return { ok: true, code: 0, stdout: String(stdout), stderr: '' };
  } catch (error: any) {
    return {
      ok: false,
      code: typeof error?.status === 'number' ? error.status : 1,
      stdout: String(error?.stdout ?? ''),
      stderr: String(error?.stderr ?? ''),
    };
  }
}

function runNodeScript(root: string, rel: string, args: string[] = []): string {
  return execFileSync(process.execPath, [path.join(root, rel), ...args], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, HM2B_PLATFORM_FILE: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function installPack(root: string) {
  const entries = readTarGzEntries(PACK);
  for (const [rel, entry] of entries) writeBuf(root, rel, entry.content);
  // The executor modules are installed by the plugin into the run; copy the
  // current assets next to the extracted pack's tools so verify.mjs resolves.
  const dir = path.join(root, 'driver-batch');
  fs.mkdirSync(dir, { recursive: true });
  for (const name of fs.readdirSync(ASSETS)) {
    if (name.endsWith('.mjs')) fs.copyFileSync(path.join(ASSETS, name), path.join(dir, name));
  }
}

/* --------------------- minimal migration-verification fixture --------------------- */

interface VerificationFixture { imageSha: string; planSha: string; build: Record<string, any>; }

function setupVerificationFixture(root: string, bootVersion: string): VerificationFixture {
  const image = 'firmware.img';
  const imageBuf = Buffer.from('review-gates image fixture\n');
  writeBuf(root, image, imageBuf);
  const imageSha = sha256(imageBuf);
  const files = {
    elf: 'verification/main.elf', map: 'verification/main.map', config: 'verification/main.config',
    nm: 'verification/main.nm', defconfig: 'verification/main.defconfig',
  };
  writeText(root, files.elf, 'review-gates main elf\n');
  writeText(root, files.map, 'review-gates main map\n');
  writeText(root, files.config, 'CONFIG_REVIEW_GATES=y\n');
  writeText(root, files.nm, '00000000 T xts_l1_symbol\n');
  writeText(root, files.defconfig, 'CONFIG_PRJ_DEFCONFIG_FILENAME="d21x_review_gates_native_defconfig"\n');
  for (const name of ['kernel', 'driver', 'oh']) writeText(root, `verification/${name}-changes.txt`, `no ${name} changes in review fixture\n`);
  writeText(root, 'verification/xts-selection.txt', 'product Level1 selection evidence (fixture)\n');
  writeText(root, 'verification/xts-1.log', 'XTS Level1 PASS\n');
  writeText(root, 'verification/trim.defconfig', 'CONFIG_PRJ_DEFCONFIG_FILENAME="d21x_review_gates_trim_defconfig"\n');
  writeJson(root, 'verification/xts-inventory.json', { product: 'd21x-review-gates', level: 'Level1', ids: ['xts-l1-1'] });

  const plan: Record<string, any> = {
    schema: 'drvport.migration-verification/v1',
    mode: 'batch',
    product: 'd21x-review-gates',
    image_sha256: imageSha,
    elf: files.elf,
    elf_sha256: sha256(readText(root, files.elf)),
    map: files.map,
    map_sha256: sha256(readText(root, files.map)),
    config: files.config,
    config_sha256: sha256(readText(root, files.config)),
    nm: files.nm,
    nm_sha256: sha256(readText(root, files.nm)),
    config_checks: [],
    layers: ['kernel', 'driver', 'oh'].map((id) => ({
      id,
      status: 'unchanged',
      change_list: `verification/${id}-changes.txt`,
      cases: [],
    })),
  };
  const planText = JSON.stringify(plan, null, 2) + '\n';
  writeText(root, 'verification/verification-plan.json', planText);
  const planSha = sha256(planText);

  const build = {
    image,
    sha256: imageSha,
    verification_plan: 'verification/verification-plan.json',
    verification_plan_sha256: planSha,
    elf: files.elf,
    elf_sha256: plan.elf_sha256,
    map: files.map,
    map_sha256: plan.map_sha256,
    defconfig: files.defconfig,
    defconfig_sha256: sha256(readText(root, files.defconfig)),
    boot_version: bootVersion,
  };
  writeText(root, 'logs/boot.log', `Built on ${bootVersion}\n`);
  writeEvidence(root, 'build', build, [image, 'verification/verification-plan.json', files.elf]);
  writeEvidence(root, 'burn', {
    image, image_sha256: imageSha, boot_version: bootVersion, serial_port: 'COM7',
    boot_log: 'logs/boot.log', shell_probe: { bytes: 12 },
  }, [image, 'logs/boot.log']);
  writeEvidence(root, 'serial', { port: 'COM7', baud: 115200 }, [image]);
  return { imageSha, planSha, build };
}

function writeEvidence(root: string, step: string, facts: any, artifacts: string[], runId = 'R1') {
  for (const artifact of artifacts) {
    if (!fs.existsSync(path.join(root, artifact))) throw new Error(`fixture artifact missing: ${artifact}`);
  }
  writeJson(root, `.drvport/evidence/${step}.json`, {
    schema: 'hm2b.evidence/v2', platform: 'd21x', step, run_id: runId,
    recorded_at: '2026-12-24T07:00:00Z', status: 'pass', artifacts, facts,
  });
}

/* --------------------------------- positive project -------------------------------- */

interface PositiveProject {
  root: string;
  capture: any[];
  fixture: VerificationFixture;
  casesFacts: any;
  greenFacts: any;
  finalState: any;
  gateResults: { cases: GateResult; ab: GateResult; closeout: GateResult };
  declaration: any;
  originals: Record<string, string>;
  logRel: Record<string, string>;
}

let shared: PositiveProject | null = null;

function buildPositiveProject(): PositiveProject {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-review-gates-'));
  installPack(root);
  const fixture = setupVerificationFixture(root, MAIN_VERSION);

  // The raw logs stay byte-identical copies under the project tree; gate paths
  // must be project-relative (absOf rejects paths outside the project).
  const legacy = readJson(FIXTURES, 'probes.json');
  const input: any[] = [];
  for (const item of legacy.drivers) {
    writeBuf(root, path.join('logs/ab-final', item.logs.a), fs.readFileSync(path.join(FIXTURES, item.logs.a)));
    writeBuf(root, path.join('logs/ab-final', item.logs.b), fs.readFileSync(path.join(FIXTURES, item.logs.b)));
    input.push({
      driver: item.driver,
      probe: item.probe,
      logs: { a: 'logs/ab-final/' + item.logs.a, b: 'logs/ab-final/' + item.logs.b },
    });
  }
  input.push({
    driver: 'review_dsh',
    probe: {
      name: 'review_dsh', scenario: 'readback-event', a: 'ab_review_dsh_a', b: 'ab_review_dsh_b',
      protocol: 'dsh', measure: 'dsh protocol compatibility probe (synthetic fixture)',
    },
    logs: null,
  });
  writeJson(root, 'review-input.json', input);
  writeText(root, 'capture-legacy.mjs', [
    'import fs from "node:fs";',
    'import { capture, judge } from "./driver-batch/verify.mjs";',
    'const input = JSON.parse(fs.readFileSync("review-input.json", "utf8"));',
    'const dir = "logs/hm2b/R1/driver-batch/attempt-review";',
    'fs.mkdirSync(dir, { recursive: true });',
    'const out = [];',
    'for (const item of input) {',
    '  let side = null;',
    '  const exchange = async (command, logPath) => {',
    '    if (item.logs) {',
    '      const source = command === item.probe.a ? item.logs.a : command === item.probe.b ? item.logs.b : null;',
    '      if (!source) throw new Error("unexpected command " + command + " for " + item.driver);',
    '      fs.copyFileSync(source, logPath);',
    '    } else {',
    '      const name = item.probe.name;',
    '      fs.writeFileSync(logPath, ["[hub 00:00:00] >>> " + command, command, "DSH_RESULT " + name + " ok", "DSH_SNAP " + name + " 42", "DSH_EVENT " + name + " 1", "aic /> ", ""].join("\\n"));',
    '    }',
    '    return fs.readFileSync(logPath, "utf8");',
    '  };',
    '  const result = await capture(item.driver, item.probe, dir, exchange);',
    '  if (result.status !== "collected") throw new Error("capture failed: " + item.driver + " " + result.reason);',
    '  const judged = await judge(result.pair, item.probe);',
    '  out.push({ driver: item.driver, capture: result, pair: result.pair, equivalence: judged });',
    '}',
    'fs.writeFileSync("review-capture-result.json", JSON.stringify(out, null, 2));',
    'console.log("CAPTURED " + out.length);',
    '',
  ].join('\n'));
  const capturedOut = runNodeScript(root, 'capture-legacy.mjs');
  expect(capturedOut).toContain('CAPTURED 6');
  const capture = readJson(root, 'review-capture-result.json');
  const casesDir = 'logs/hm2b/R1/driver-batch';
  const versionLog = casesDir + '/attempt-review/version.log';
  writeText(root, versionLog, `Built on ${MAIN_VERSION}\n`);

  // ---- minimal plan for verify.closeout: 5 legacy T1 + 4 T3 ----
  const legacyRows = legacy.drivers.map((item: any) => ({
    driver: item.driver, wave: item.wave, layer: 'T1', probe: item.probe, extra: [],
    registration: { source: 'tests/fixtures/review-legacy/probes.json', requiresExportMacro: false, issues: [], probes: [item.probe] },
  }));
  const t3Rows = T3_DRIVERS.map((driver) => ({
    driver, wave: 'C3', layer: 'T3', chain: `DSH_CHAIN ${driver} mini-native`, extra: [],
  }));
  const plan = { schema: 'dsh.driver-batch/v1', run_id: 'R1', sdk: 'sdk', rows: [...legacyRows, ...t3Rows] };
  writeJson(root, casesDir + '/plan.json', plan);

  // ---- cases evidence + real gate-native-cases ----
  const casesFacts = {
    image: 'firmware.img', image_sha256: fixture.imageSha, boot_version: MAIN_VERSION,
    version_log: versionLog, verification_plan_sha256: fixture.planSha,
    ab_runs: capture.map((item: any) => item.pair),
    judge_logs: capture.map((item: any) => item.equivalence.judge_log),
    scenario_gaps: [], specialized: [], xts_level1: [],
  };
  const casesArtifacts = [casesDir + '/plan.json', versionLog,
    ...casesFacts.ab_runs.flatMap((p: any) => [p.a_log, p.b_log, p.snap_a, p.snap_b]),
    ...casesFacts.judge_logs];
  writeEvidence(root, 'cases', casesFacts, casesArtifacts);

  // ---- green-compare evidence + real gate-native-ab ----
  const greenFacts = {
    all_pass: true,
    evaluated: capture.length,
    equivalence: capture.map((item: any) => item.equivalence),
  };
  const greenArtifacts = [casesDir + '/plan.json',
    ...greenFacts.equivalence.flatMap((e: any) => [e.a_log, e.b_log, e.snap_a, e.snap_b, e.judge_log])];
  writeEvidence(root, 'green-compare', greenFacts, greenArtifacts);

  // ---- survey roster / master data for a full 38-row closeout state ----
  const masterData = Object.fromEntries(DRIVER_LAYERS.map(([driver, layer], index) => [
    driver, { class: 'C' + (index % 4), verify: layer },
  ]));
  writeJson(root, '.hm2b/runs/R1/platform.json', { evidence: { nativeSurvey: { masterData } } });
  writeJson(root, '.drvport/native-inventory.json', {
    drivers: DRIVER_LAYERS.map(([driver, layer], index) => ({ driver, class: 'C' + (index % 4), verify: layer })),
    drv_dir: 'sdk/bsp/artinchip/drv',
  });
  writeEvidence(root, 'survey', { inventory: '.drvport/native-inventory.json' }, ['.drvport/native-inventory.json']);

  // 40 KB data rows so facts.kb_backfill=40 reconciles with .drvport/kb-native.md.
  const kbRows = Array.from({ length: 40 }, (_, i) => `| kb_${String(i + 1).padStart(2, '0')} | verified | logs/hm2b/R1/driver-batch/attempt-review/dma_memcpy-judge.json |`);
  writeText(root, '.drvport/kb-native.md', ['| 条目 | 状态 | 证据 |', '| --- | --- | --- |', ...kbRows].join('\n') + '\n');

  // GOAL table (5 columns): verify.closeout rewrites PASS/SKIP results in place.
  const goalLines = ['| 款名 | 批次 | 纯度 | 等价 | 终态 |', '| --- | --- | --- | --- | --- |'];
  for (const [driver] of DRIVER_LAYERS) {
    goalLines.push(`| ${driver} | C${DRIVER_LAYERS.findIndex(([name]) => name === driver) % 4} | pending | 待板上 A/B | pending |`);
  }
  writeText(root, '.drvport/GOAL.md', goalLines.join('\n') + '\n');

  // progress + migration proof + purity nm files for the 9 plan rows.
  const progressRows: Record<string, any> = {};
  const migration: any[] = [];
  for (const item of capture) {
    if (item.driver === 'review_dsh') continue;
    const nm = `logs/purity/${item.driver}.nm`;
    writeText(root, nm, `00000000 T ${item.driver}_native_fixture\n`);
    migration.push({ driver: item.driver, issues: [], purity: { verdict: 'PASS', nm_output: nm } });
    progressRows[item.driver] = { status: 'collected', issues: [], scenarios: { [item.pair.measure_id]: item.capture } };
  }
  for (const driver of T3_DRIVERS) {
    const nm = `logs/purity/${driver}.nm`;
    writeText(root, nm, `00000000 T ${driver}_native_fixture\n`);
    migration.push({ driver, issues: [], purity: { verdict: 'PASS', nm_output: nm } });
    progressRows[driver] = { status: 'collected', issues: [], scenarios: {} };
  }
  writeJson(root, casesDir + '/cases/migration.json', migration);
  writeJson(root, casesDir + '/progress.json', { key: 'review', version_log: versionLog, rows: progressRows });

  // Run the real verify.closeout (creates the independent T3 fixture variant and
  // writes .drvport/native-final-state.json + GOAL.md).
  writeText(root, 'closeout-run.mjs', [
    'import fs from "node:fs";',
    'import { createMiniNativeFixture } from "./driver-batch/t3.mjs";',
    'import { closeout } from "./driver-batch/verify.mjs";',
    'const dir = "logs/hm2b/R1/driver-batch";',
    'const made = createMiniNativeFixture({ root: process.cwd(), id: "R1", dir }, { bootVersion: "Dec 24 2026 15:30:00" });',
    'fs.writeFileSync("review-mini-native.json", JSON.stringify(made, null, 2));',
    'const plan = JSON.parse(fs.readFileSync(dir + "/plan.json", "utf8"));',
    'closeout({ id: "R1", dir, ensureActive() {} }, plan);',
    '',
  ].join('\n'));
  runNodeScript(root, 'closeout-run.mjs');
  expect(fs.existsSync(path.join(root, '.drvport', 'native-final-state.json'))).toBe(true);
  const finalState = readJson(root, '.drvport/native-final-state.json');

  // closeout evidence (batch mode, trim_switch delivered, 40 KB rows).
  writeEvidence(root, 'closeout', {
    final_state: '.drvport/native-final-state.json',
    kb_backfill: 40,
    final: false,
    trim_switch: { defconfig: 'verification/trim.defconfig' },
  }, ['.drvport/native-final-state.json', '.drvport/GOAL.md', '.drvport/kb-native.md',
    casesDir + '/cases/migration.json', '.drvport/native-inventory.json']);

  // Run events: submitted times in the future => the evidence files (mtime now)
  // are not "revised after gate"; checkEvidenceRevisions remains exercised.
  const future = new Date(Date.now() + 60 * 60 * 1000).toISOString();
  const events = ['build', 'burn', 'serial', 'survey', 'cases', 'green-compare']
    .map((step) => JSON.stringify({ kind: 'step', event: 'submitted', step: { id: step }, time: future }));
  fs.mkdirSync(path.join(root, '.hm2b', 'runs', 'R1'), { recursive: true });
  writeText(root, '.hm2b/runs/R1/events.jsonl', events.join('\n') + '\n');

  const gateResults = {
    cases: runStepGate(root, 'cases'),
    ab: runStepGate(root, 'green-compare'),
    closeout: runStepGate(root, 'closeout'),
  };
  const declaration = readJson(root, '.drvport/platforms/d21x.json');
  const originals: Record<string, string> = {
    cases: readText(root, '.drvport/evidence/cases.json'),
    green: readText(root, '.drvport/evidence/green-compare.json'),
    closeout: readText(root, '.drvport/evidence/closeout.json'),
    finalState: readText(root, '.drvport/native-final-state.json'),
    declaration: readText(root, '.drvport/platforms/d21x.json'),
  };
  const logRel: Record<string, string> = {};
  for (const item of capture) logRel[item.driver] = item.pair.a_log;
  return { root, capture, fixture, casesFacts, greenFacts, finalState, gateResults, declaration, originals, logRel };
}

function project(): PositiveProject {
  if (!shared) throw new Error('positive project not initialized');
  return shared;
}

/** Mutate one evidence file in place, run its gate, then restore the original. */
function withEvidence(root: string, step: 'cases' | 'green-compare' | 'closeout', mutate: (obj: any) => void, env: Record<string, string> = {}): GateResult {
  const rel = `.drvport/evidence/${step}.json`;
  const abs = path.join(root, rel);
  const original = fs.readFileSync(abs, 'utf8');
  try {
    const obj = JSON.parse(original);
    mutate(obj);
    fs.writeFileSync(abs, JSON.stringify(obj, null, 2) + '\n');
    return runStepGate(root, step, env);
  } finally {
    fs.writeFileSync(abs, original);
  }
}

/** Mutate any project file in place, run a callback, then restore the original. */
function withFile(root: string, rel: string, mutate: (abs: string) => void, after: () => GateResult): GateResult {
  const abs = path.join(root, rel);
  const original = fs.readFileSync(abs, 'utf8');
  try {
    mutate(abs);
    return after();
  } finally {
    fs.writeFileSync(abs, original);
  }
}

function setFinalState(root: string, mutate: (state: any) => void): GateResult {
  const abs = path.join(root, '.drvport', 'native-final-state.json');
  const original = fs.readFileSync(abs, 'utf8');
  try {
    const state = JSON.parse(original);
    mutate(state);
    fs.writeFileSync(abs, JSON.stringify(state, null, 2) + '\n');
    return runStepGate(root, 'closeout');
  } finally {
    fs.writeFileSync(abs, original);
  }
}

function rowOf(state: any, driver: string): any {
  return state.drivers.find((row: any) => row.driver === driver);
}

afterAll(() => {
  if (shared) {
    try { fs.rmSync(shared.root, { recursive: true, force: true }); } catch { /* ignore */ }
    shared = null;
  }
});

describe('review P0 fixes: real pack gates over real legacy A/B raw logs', () => {
  it('bundled pack: 611 files, manifest <-> tar <-> sidecar digests agree, new gates + 6-value enum shipped', () => {
    const manifest = JSON.parse(fs.readFileSync(MANIFEST, 'utf8'));
    expect(manifest.bundle.version).toBe('4.4.0');
    expect(manifest.files).toHaveLength(611);
    const entries = readTarGzEntries(PACK);
    expect(entries.size).toBe(611);
    const byPath = new Map(manifest.files.map((item: any) => [item.path, item]));
    expect(byPath.size).toBe(611);
    for (const item of manifest.files as any[]) {
      const entry = entries.get(item.path);
      expect(entry, item.path).toBeTruthy();
      expect(sha256(entry!.content), item.path).toBe(item.sha256);
      expect(entry!.content.length, item.path).toBe(item.bytes);
      expect('0' + (entry!.mode & 0o7777).toString(8).padStart(3, '0'), item.path).toBe(item.mode);
    }
    for (const rel of entries.keys()) expect(byPath.has(rel), rel).toBe(true);
    // Every .sha256 sidecar names the digest of its sibling target.
    for (const item of manifest.files as any[]) {
      if (!item.path.endsWith('.sha256')) continue;
      const target = item.path.slice(0, -'.sha256'.length);
      const digest = sha256(entries.get(target)!.content);
      const named = /\b([0-9a-f]{64})\b/i.exec(entries.get(item.path)!.content.toString('utf8'))?.[1]?.toLowerCase();
      expect(named, item.path).toBe(digest);
    }
    const gate = (rel: string) => entries.get(rel)!.content.toString('utf8');
    expect(gate('.drvport/platforms/d21x/checks/gate-native-cases.mjs')).toContain('a_cmd');
    expect(gate('.drvport/platforms/d21x/checks/gate-native-cases.mjs')).toContain('缺少串口发送标记行');
    expect(gate('.drvport/platforms/d21x/checks/gate-native-ab.mjs')).toContain('normalization');
    expect(gate('.drvport/platforms/d21x/checks/gate-native-closeout.mjs')).toContain('mini_native_boot_chain');
    // The platform declaration must stay byte/canonical-identical to the
    // baseline for `hm2b run --reuse-baseline`: both defaults live in gates.
    const declarationText = gate('.drvport/platforms/d21x.json');
    const declaration = JSON.parse(declarationText);
    expect(sha256(declarationText)).toBe('07533020d474191a5ea3cbad820932aaf71baa101cb873bab4a49bc10617f8b2');
    expect(sha256(JSON.stringify(declaration, null, 2) + '\n'))
      .toBe('972511faeaf6f50d8290fa75007c849861a0ec8ca2bf322dc043201b040fce4a');
    expect(declaration.evidence.nativeCloseout.statusBasis).toBeUndefined();
    expect(declaration.evidence.nativePort.allowlist).toHaveLength(10);
    expect(declaration.evidence.nativePort.allowlist).toEqual(expect.arrayContaining([
      '(?:^|/)bsp/artinchip/aic_native_init\\.c$',
      '(?:^|/)bsp/artinchip/include/drv/aic_native_dev\\.h$',
    ]));
    // H-06 / consumer remediation files are built into gate-native-driver-port
    // and appended to the declaration allowlist at load time.
    const h06Patterns = [
      '(?:^|/)bsp/artinchip/aic_native_dev\\.h$',
      '(?:^|/)bsp/artinchip/aic_native_dev_ctl\\.c$',
      '(?:^|/)bsp/artinchip/aic_consumer_native\\.c$',
      '(?:^|/)bsp/artinchip/aic_consumer_rtbridge\\.c$',
      '(?:^|/)bsp/artinchip/include/drv/aic_consumer_compat\\.h$',
      '(?:^|/)bsp/artinchip/include/drv/aic_consumer_native\\.h$',
      '(?:^|/)bsp/artinchip/include/drv/aic_consumer_rtbridge\\.h$',
    ];
    const driverPortGate = gate('.drvport/platforms/d21x/checks/gate-native-driver-port.mjs');
    expect(driverPortGate).toContain('H06_ALLOWLIST');
    expect(driverPortGate).toMatch(/const allowlist = \[\.\.\.arr\(native\.allowlist[^\n]*\.\.\.H06_ALLOWLIST\]/);
    const h06Samples: Record<string, string> = {
      '(?:^|/)bsp/artinchip/aic_native_dev\\.h$': 'luban/luban-lite/bsp/artinchip/aic_native_dev.h',
      '(?:^|/)bsp/artinchip/aic_native_dev_ctl\\.c$': 'luban/luban-lite/bsp/artinchip/aic_native_dev_ctl.c',
      '(?:^|/)bsp/artinchip/aic_consumer_native\\.c$': 'luban/luban-lite/bsp/artinchip/aic_consumer_native.c',
      '(?:^|/)bsp/artinchip/aic_consumer_rtbridge\\.c$': 'luban/luban-lite/bsp/artinchip/aic_consumer_rtbridge.c',
      '(?:^|/)bsp/artinchip/include/drv/aic_consumer_compat\\.h$': 'luban/luban-lite/bsp/artinchip/include/drv/aic_consumer_compat.h',
      '(?:^|/)bsp/artinchip/include/drv/aic_consumer_native\\.h$': 'luban/luban-lite/bsp/artinchip/include/drv/aic_consumer_native.h',
      '(?:^|/)bsp/artinchip/include/drv/aic_consumer_rtbridge\\.h$': 'luban/luban-lite/bsp/artinchip/include/drv/aic_consumer_rtbridge.h',
    };
    for (const pattern of h06Patterns) {
      // source text holds the escaped regex literal (double backslash in source)
      expect(driverPortGate, pattern).toContain(pattern.replaceAll('\\', '\\\\'));
      expect(new RegExp(pattern).test(h06Samples[pattern]), pattern).toBe(true);
    }
    // The six closeout status_basis values live in the gate fallback so the old
    // declaration (no statusBasis field) still works.
    const closeoutGate = gate('.drvport/platforms/d21x/checks/gate-native-closeout.mjs');
    for (const basis of ['board_ab_pass', 'env_limited_recorded', 't2_build_only',
      'c0_absorb_no_axis', 'no_cli_face', 'mini_native_boot_chain']) {
      expect(closeoutGate).toContain(`'${basis}'`);
    }
    expect(gate('tasks/deliver-closeout.md')).toContain('mini_native_boot_chain');
    expect(gate('knowledge-base/atomic/native/evidence/closeout.md')).toContain('mini_native_boot_chain');
    // scripts/drvport-overlay is the source of truth for every edited pack file.
    const overlayRoot = path.join(REPO, 'scripts', 'drvport-overlay');
    const overlayFiles: string[] = [];
    const collectOverlay = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const abs = path.join(dir, entry.name);
        if (entry.isDirectory()) collectOverlay(abs);
        else if (entry.isFile()) overlayFiles.push(path.relative(overlayRoot, abs).replaceAll('\\', '/'));
      }
    };
    collectOverlay(overlayRoot);
    expect(overlayFiles.length).toBe(7);
    for (const rel of overlayFiles) {
      expect(entries.get(rel), rel).toBeTruthy();
      expect(sha256(entries.get(rel)!.content), rel).toBe(sha256(fs.readFileSync(path.join(overlayRoot, rel))));
    }
    // The repack script is reproducible: --check succeeds on the committed pack.
    const check = execFileSync(process.execPath, [path.join(REPO, 'scripts', 'repack-drvport.mjs'), '--check'], {
      cwd: REPO, encoding: 'utf8',
    });
    expect(check).toContain('pack ok: 611 manifest files');
  });

  it('capture() records actual a_cmd/b_cmd plus deterministic common legacy cmd markers (dsh keeps ab_<name>_)', () => {
    shared = buildPositiveProject();
    const p = project();
    expect(p.gateResults.cases.ok, p.gateResults.cases.stderr).toBe(true);
    for (const item of p.capture) {
      const pair = item.pair;
      expect(pair.a_cmd).toBeTruthy();
      expect(pair.b_cmd).toBeTruthy();
      expect(pair.a_cmd).not.toBe(pair.b_cmd);
      if (item.driver === 'review_dsh') {
        expect(pair.protocol).toBe('dsh');
        expect(pair.cmd).toBe('ab_review_dsh_');
      } else {
        expect(pair.protocol).toBe('legacy');
        expect(pair.cmd).toBe(EXPECTED_CMD[item.driver]);
        // backward-compatible common marker really exists in both raw logs
        expect(readText(p.root, pair.a_log)).toContain(pair.cmd);
        expect(readText(p.root, pair.b_log)).toContain(pair.cmd);
        // full actual commands (and send markers) exist on their own side only
        expect(readText(p.root, pair.a_log).split(/\r?\n/).map((l: string) => l.trim())).toContain(pair.a_cmd);
        expect(readText(p.root, pair.b_log).split(/\r?\n/).map((l: string) => l.trim())).toContain(pair.b_cmd);
        expect(readText(p.root, pair.a_log)).toMatch(new RegExp('^\\[hub \\d\\d:\\d\\d:\\d\\d\\] >>> ' + pair.a_cmd.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*$', 'm'));
      }
    }
    expect(p.capture.filter((item: any) => item.driver !== 'review_dsh')).toHaveLength(5);
  });

  it('judge() serializes the effective normalization (ignore + volatile) with the verdict and the real green-compare gate accepts it', () => {
    const p = project();
    expect(p.gateResults.ab.ok, p.gateResults.ab.stderr).toBe(true);
    expect(p.greenFacts.equivalence).toHaveLength(6);
    for (const eq of p.greenFacts.equivalence) {
      expect(Array.isArray(eq.ignore_patterns)).toBe(true);
      expect(Array.isArray(eq.volatile_patterns)).toBe(true);
      expect(eq.l1_rules_sha256).toBe(sha256(JSON.stringify({
        ignore_patterns: eq.ignore_patterns, volatile_patterns: eq.volatile_patterns,
      })));
      expect(eq).toMatchObject({ l1: 'PASS', l2: 'PASS', l3: 'PASS', protocol: eq.protocol });
      const judgeLog = readJson(p.root, eq.judge_log);
      expect(judgeLog.schema).toBe('dsh.ab-judge-log/v2');
      expect(judgeLog.normalization).toEqual({
        ignore_patterns: eq.ignore_patterns, volatile_patterns: eq.volatile_patterns,
      });
      expect(judgeLog.cmds).toMatchObject({ a_cmd: eq.a_cmd, b_cmd: eq.b_cmd, cmd: eq.cmd });
      expect(judgeLog.l1.verdict).toBe('PASS');
      expect(judgeLog.l2.verdict).toBe('PASS');
      expect(judgeLog.l3).toBe('PASS');
      // The generic evidence marker is the L2 readback measurement serialized in judge_log.
      if (eq.protocol === 'legacy') {
        expect(eq.measurements[0].snapshot).toContain(EXPECTED_READBACK[eq.driver]);
        expect(readText(p.root, eq.judge_log)).toContain(EXPECTED_READBACK[eq.driver]);
      }
    }
    const dsh = p.greenFacts.equivalence.find((e: any) => e.driver === 'review_dsh');
    expect(dsh.volatile_patterns).toEqual([]);
    // The volatile rules are genuinely required for 4 of the 5 legacy pairs.
    for (const eq of p.greenFacts.equivalence.filter((e: any) => e.protocol === 'legacy')) {
      expect(eq.volatile_patterns.length > 0, eq.driver).toBe(['dma', 'psadc', 'tsen', 'rtc'].includes(eq.driver));
    }
  });

  it('verify.closeout emits real readback markers for legacy rows and an independent mini_native T3 row; real closeout gate passes for the 38-row state', () => {
    const p = project();
    expect(p.gateResults.closeout.ok, p.gateResults.closeout.stderr).toBe(true);
    expect(fs.existsSync(path.join(p.root, '.drvport', 'native-final-state.json'))).toBe(true);
    expect(p.finalState.drivers).toHaveLength(38);
    expect(new Set(p.finalState.drivers.map((r: any) => r.driver)).size).toBe(38);
    const pass = p.finalState.drivers.filter((r: any) => r.verdict === 'PASS');
    expect(pass.map((r: any) => r.driver).sort()).toEqual([...LEGACY_DRIVERS, ...T3_DRIVERS].sort());
    for (const driver of LEGACY_DRIVERS) {
      const row = rowOf(p.finalState, driver);
      expect(row, driver).toMatchObject({ layer: 'T1', purity: 'PASS', verdict: 'PASS', status_basis: 'board_ab_pass', equivalence: 'PASS' });
      expect(row.evidence_contains).toBe(EXPECTED_READBACK[driver]);
      // marker really exists in the cited judge_log (never fabricated echo text)
      expect(row.evidence_contains).not.toMatch(/^legacy /);
      const judgeLogRel = row.evidence.find((item: string) => item.endsWith('-judge.json'));
      expect(judgeLogRel, driver).toBeTruthy();
      expect(readText(p.root, judgeLogRel)).toContain(row.evidence_contains);
      expect(row.evidence.some((item: string) => item.endsWith('-a.log'))).toBe(true);
      expect(row.evidence.some((item: string) => item.endsWith('-b.log'))).toBe(true);
      expect(row.evidence).toContain('.drvport/evidence/build.json');
      expect(row.evidence.some((item: string) => item.endsWith('cases/migration.json'))).toBe(true);
    }
    for (const driver of T3_DRIVERS) {
      const row = rowOf(p.finalState, driver);
      expect(row, driver).toMatchObject({
        layer: 'T3', purity: 'PASS', verdict: 'PASS',
        status_basis: 'mini_native_boot_chain', equivalence: 'N/A (mini-native boot chain)',
      });
      expect(row.evidence_contains).toMatch(new RegExp('^DSH_CHAIN ' + driver + ' mini-native [1-9]\\d*$'));
      const mini = row.mini_native;
      expect(mini).toBeTruthy();
      expect(mini.variant_id).toMatch(/^mini-native-/);
      expect(mini.image_sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(mini.image_sha256).not.toBe(p.fixture.imageSha);
      expect(mini.boot_version).toBe(VARIANT_VERSION);
      expect(mini.chain_marker).toBe(`DSH_CHAIN ${driver}`);
      expect(mini.variant_file).toMatch(/mini-native\/variant\.json$/);
      expect(mini.capture_log).toMatch(new RegExp('mini-native/captures/' + driver + '\\.log$'));
      expect(row.evidence).toEqual(expect.arrayContaining([mini.variant_file, mini.boot_log, mini.capture_log]));
      expect(mini.readback_line).toBe(row.evidence_contains);
      expect(mini.bytes).toBeGreaterThan(0);
      // The positive readback line is a real trimmed line in the cited capture log.
      const lines = readText(p.root, mini.capture_log).split(/\r?\n/).map((l: string) => l.trim());
      expect(lines).toContain(row.evidence_contains);
      const variant = readJson(p.root, mini.variant_file);
      expect(variant.run_id).toBe('R1');
      expect(variant.captures[driver].log).toBe(mini.capture_log);
    }
    // Remaining 29 rows are planned-unreached SKIPs (synthetic roster outside this batch).
    const skips = p.finalState.drivers.filter((r: any) => r.verdict === 'SKIP');
    expect(skips).toHaveLength(29);
    for (const row of skips) {
      expect(row).toMatchObject({ purity: 'pending', equivalence: 'N/A', status_basis: 'no_cli_face' });
      expect(typeof row.reason).toBe('string');
      expect(row.evidence).toEqual(['logs/hm2b/R1/driver-batch/plan.json']);
    }
    // GOAL table was rewritten by verify.closeout and reconciles with the final state.
    const goal = readText(p.root, '.drvport/GOAL.md');
    expect(goal).not.toContain('待板上 A/B');
    for (const driver of [...LEGACY_DRIVERS, ...T3_DRIVERS]) {
      expect(goal).toMatch(new RegExp('^\\| ' + driver + ' \\| C\\d \\| PASS \\| PASS \\| PASS \\|$', 'm'));
    }
  });

  it('cases gate rejects missing full-line echo, missing send marker, swapped a_cmd/b_cmd, identical commands and unknown protocols', () => {
    const p = project();
    const idx = p.casesFacts.ab_runs.findIndex((r: any) => r.driver === 'dma');
    expect(idx).toBeGreaterThanOrEqual(0);

    // full actual command altered -> neither full-line echo nor send marker can match
    let result = withEvidence(p.root, 'cases', (obj) => { obj.facts.ab_runs[idx].a_cmd = 'test_dma_memcpy 9999'; });
    expect(result.ok, result.stderr).toBe(false);
    expect(result.stderr).toMatch(/缺少完整命令回显行|缺少串口发送标记行/);

    // swapped a_cmd/b_cmd: dma's A log never echoes the B command
    result = withEvidence(p.root, 'cases', (obj) => {
      const run = obj.facts.ab_runs[idx];
      [run.a_cmd, run.b_cmd] = [run.b_cmd, run.a_cmd];
    });
    expect(result.ok, result.stderr).toBe(false);
    expect(result.stderr).toMatch(/缺少完整命令回显行|缺少串口发送标记行/);

    // missing send marker line: echo remains, marker removed from A log
    const aRel = p.casesFacts.ab_runs[idx].a_log;
    result = withFile(p.root, aRel, (abs) => {
      const text = fs.readFileSync(abs, 'utf8');
      fs.writeFileSync(abs, text.replace(/^\[hub \d\d:\d\d:\d\d\] >>> test_dma_memcpy 4096\s*$/m, ''));
    }, () => runStepGate(p.root, 'cases'));
    expect(result.ok, result.stderr).toBe(false);
    expect(result.stderr).toMatch(/缺少串口发送标记行/);

    // echo line removed (send marker only) -> full-line echo requirement rejects
    result = withFile(p.root, aRel, (abs) => {
      const text = fs.readFileSync(abs, 'utf8');
      fs.writeFileSync(abs, text.replace(/^test_dma_memcpy 4096\s*$/m, ''));
    }, () => runStepGate(p.root, 'cases'));
    expect(result.ok, result.stderr).toBe(false);
    expect(result.stderr).toMatch(/缺少完整命令回显行/);

    // identical A/B entry commands rejected
    result = withEvidence(p.root, 'cases', (obj) => { obj.facts.ab_runs[idx].b_cmd = obj.facts.ab_runs[idx].a_cmd; });
    expect(result.ok, result.stderr).toBe(false);
    expect(result.stderr).toMatch(/不能相同/);

    // a_cmd without b_cmd rejected
    result = withEvidence(p.root, 'cases', (obj) => { delete obj.facts.ab_runs[idx].b_cmd; });
    expect(result.ok, result.stderr).toBe(false);
    expect(result.stderr).toMatch(/必须成对给出/);

    // unknown protocol rejected
    result = withEvidence(p.root, 'cases', (obj) => { obj.facts.ab_runs[idx].protocol = 'serial'; });
    expect(result.ok, result.stderr).toBe(false);
    expect(result.stderr).toMatch(/protocol 只允许 dsh\/legacy/);

    // positive baseline still passes after all the restores
    expect(runStepGate(p.root, 'cases').ok).toBe(true);
  });

  it('cases gate keeps backward compatibility: old evidence carrying only cmd (no a_cmd/b_cmd) is still validated as before', () => {
    const p = project();
    const dmaRun = p.casesFacts.ab_runs.find((r: any) => r.driver === 'dma');
    const legacy = {
      driver: 'dma_old',
      cmd: 'test_dma_',
      a_log: dmaRun.a_log, b_log: dmaRun.b_log, snap_a: dmaRun.snap_a, snap_b: dmaRun.snap_b,
    };
    let result = withEvidence(p.root, 'cases', (obj) => { obj.facts.ab_runs = [legacy]; });
    expect(result.ok, result.stderr).toBe(true);
    // Without a_cmd/b_cmd the old rule still requires cmd in BOTH logs.
    result = withEvidence(p.root, 'cases', (obj) => { obj.facts.ab_runs = [{ ...legacy, cmd: 'no_such_echo_marker' }]; });
    expect(result.ok, result.stderr).toBe(false);
    expect(result.stderr).toMatch(/缺少命令回显/);
    // A cmd appearing only in the A log is rejected too (rtt2los noise is A-only).
    result = withEvidence(p.root, 'cases', (obj) => { obj.facts.ab_runs = [{ ...legacy, cmd: 'rtt2los: mutex take' }]; });
    expect(result.ok).toBe(false);
  });

  it('green-compare gate rejects the old dropped-volatile replay, unexplicit pattern arrays and divergent judge_log normalization', () => {
    const p = project();
    const dmaIndex = p.greenFacts.equivalence.findIndex((e: any) => e.driver === 'dma');
    expect(dmaIndex).toBeGreaterThanOrEqual(0);

    // (a) old evidence without an explicit volatile_patterns array is refused.
    let result = withEvidence(p.root, 'green-compare', (obj) => { delete obj.facts.equivalence[dmaIndex].volatile_patterns; });
    expect(result.ok, result.stderr).toBe(false);
    expect(result.stderr).toMatch(/volatile_patterns 必须是数组/);

    // (b) replay with the OLD dropped volatile config ([]) must not match the recorded PASS.
    for (const driver of ['dma', 'psadc', 'tsen', 'rtc']) {
      const index = p.greenFacts.equivalence.findIndex((e: any) => e.driver === driver);
      result = withEvidence(p.root, 'green-compare', (obj) => { obj.facts.equivalence[index].volatile_patterns = []; });
      expect(result.ok, driver + ': ' + result.stderr).toBe(false);
      expect(result.stderr, driver).toMatch(/L1 复核结论与记录不一致：judgeL1=FAIL，记录=PASS/);
    }
    // i2c never needed volatile rules: its effective volatile_patterns is already
    // [] and the old dropped-volatile replay still passes, exactly as the review's
    // replay table records (i2c PASS).
    const i2cIndex = p.greenFacts.equivalence.findIndex((e: any) => e.driver === 'i2c');
    expect(p.greenFacts.equivalence[i2cIndex].volatile_patterns).toEqual([]);
    result = withEvidence(p.root, 'green-compare', (obj) => { obj.facts.equivalence[i2cIndex].volatile_patterns = []; });
    expect(result.ok, result.stderr).toBe(true);

    // (c) tampered judge_log normalization (equivalence stays valid) is rejected.
    const dma = p.greenFacts.equivalence[dmaIndex];
    result = withFile(p.root, dma.judge_log, (abs) => {
      const log = JSON.parse(fs.readFileSync(abs, 'utf8'));
      log.normalization.volatile_patterns = [];
      fs.writeFileSync(abs, JSON.stringify(log, null, 2) + '\n');
    }, () => runStepGate(p.root, 'green-compare'));
    expect(result.ok, result.stderr).toBe(false);
    expect(result.stderr).toMatch(/judge_log\.normalization\.volatile_patterns 与 equivalence\.volatile_patterns 不一致/);

    // (d) tampering the recorded verdict in judge_log is rejected.
    result = withFile(p.root, dma.judge_log, (abs) => {
      const log = JSON.parse(fs.readFileSync(abs, 'utf8'));
      log.l1.verdict = 'FAIL';
      fs.writeFileSync(abs, JSON.stringify(log, null, 2) + '\n');
    }, () => runStepGate(p.root, 'green-compare'));
    expect(result.ok, result.stderr).toBe(false);
    expect(result.stderr).toMatch(/judge_log 记录的 L1=FAIL 与 equivalence\.l1=PASS 不一致/);

    // positive baseline still passes after restores
    expect(runStepGate(p.root, 'green-compare').ok).toBe(true);
  });

  it('closeout gate rejects the old fabricated legacy marker, unauthorized T3 basis, missing/placeholder mini_native evidence and plain T2 evidence for T3', () => {
    const p = project();
    const dmaRow = (state: any) => rowOf(state, 'dma');
    const qspiRow = (state: any) => rowOf(state, 'qspi');

    // fabricated legacy marker: the old 'legacy dma_memcpy readback=' text exists nowhere.
    let result = setFinalState(p.root, (state) => { dmaRow(state).evidence_contains = 'legacy dma_memcpy readback='; });
    expect(result.ok, result.stderr).toBe(false);
    expect(result.stderr).toMatch(/「实测应答」文案与证据不符/);

    // old declaration (5-value enum, no mini_native_boot_chain) => T3 row rejected as unauthorized.
    const oldDeclaration = JSON.parse(p.originals.declaration);
    oldDeclaration.evidence.nativeCloseout.statusBasis = [
      'board_ab_pass', 'env_limited_recorded', 't2_build_only', 'c0_absorb_no_axis', 'no_cli_face',
    ];
    writeJson(p.root, 'review-old-declaration.json', oldDeclaration);
    const oldDeclPath = path.join(p.root, 'review-old-declaration.json');
    result = withEvidence(p.root, 'closeout', () => { /* unchanged evidence */ }, { HM2B_PLATFORM_FILE: oldDeclPath });
    expect(result.ok, result.stderr).toBe(false);
    expect(result.stderr).toMatch(/qspi.*status_basis 必须是 .*no_cli_face 之一/);

    // missing mini_native object.
    result = setFinalState(p.root, (state) => { delete qspiRow(state).mini_native; });
    expect(result.ok, result.stderr).toBe(false);
    expect(result.stderr).toMatch(/mini_native/);

    // plain T2/build-only basis for a T3 PASS row.
    result = setFinalState(p.root, (state) => { qspiRow(state).status_basis = 't2_build_only'; });
    expect(result.ok, result.stderr).toBe(false);
    expect(result.stderr).toMatch(/T3 PASS 必须走独立 mini-native 启动链口径/);

    // mini_native_boot_chain on a non-T3 layer.
    result = setFinalState(p.root, (state) => { qspiRow(state).layer = 'T2'; });
    expect(result.ok, result.stderr).toBe(false);
    expect(result.stderr).toMatch(/只能用于 layer=T3/);

    // placeholder evidence_contains (no positive byte count) rejected.
    result = setFinalState(p.root, (state) => { qspiRow(state).evidence_contains = 'DSH_CHAIN qspi'; });
    expect(result.ok, result.stderr).toBe(false);
    expect(result.stderr).toMatch(/必须是实际正字节读回行/);

    // fake positive readback not present in the cited capture log.
    result = setFinalState(p.root, (state) => {
      qspiRow(state).evidence_contains = 'DSH_CHAIN qspi mini-native 9999';
      delete qspiRow(state).mini_native.readback_line;
    });
    expect(result.ok, result.stderr).toBe(false);
    expect(result.stderr).toMatch(/在捕获日志 .* 中找不到/);

    // capture_log not cited in row.evidence.
    result = setFinalState(p.root, (state) => {
      const row = qspiRow(state);
      row.evidence = row.evidence.filter((item: string) => item !== row.mini_native.capture_log);
    });
    expect(result.ok, result.stderr).toBe(false);
    expect(result.stderr).toMatch(/evidence 未引用 mini_native\.capture_log/);

    // mini_native.variant_file must point at mini-native/variant.json.
    result = setFinalState(p.root, (state) => { qspiRow(state).mini_native.variant_file = 'logs/hm2b/R1/driver-batch/plan.json'; });
    expect(result.ok, result.stderr).toBe(false);
    expect(result.stderr).toMatch(/variant_file 必须指向独立 mini-native\/variant\.json|evidence 未引用 mini_native\.variant_file/);

    // a valid T3 row with the real DSH_CHAIN line in cited evidence passes again after restores.
    expect(runStepGate(p.root, 'closeout').ok).toBe(true);
  });
});
