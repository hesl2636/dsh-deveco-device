#!/usr/bin/env node
// Build-level validation of the real current-round variant artifacts.
//
// WHAT IS REAL: the variant image/ELF/map/defconfig (hashes, ELF symbols and
// embedded markers), the main build identity from the run's build.json, the
// per-driver readback line format.  WHAT IS SIMULATED: the boot log, version
// response and per-driver captures are synthetic text written here, and the
// record is marked `simulated: true`.  This proves only that t3.recordVariant /
// validateMiniNative accept the real artifacts end to end; it is NOT board T3
// evidence and can never pass a default closeout (simulated is rejected).
//
// Usage:
//   node docs/t3-producer/build-validation.mjs --root /root/work/d21x-t3-r2 \
//     [--main-root /root/work/d21x-clean-test] [--artifact-dir DIR]

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..', '..');
const t3 = await import(pathToFileURL(path.join(REPO, 'assets/driver-batch/t3.mjs')).href);

const argv = process.argv.slice(2);
function opt(name, fallback) {
  const i = argv.indexOf('--' + name);
  return i >= 0 && i + 1 < argv.length && !argv[i + 1].startsWith('--') ? argv[i + 1] : fallback;
}
const root = path.resolve(opt('root', ''));
const mainRoot = path.resolve(opt('main-root', '/root/work/d21x-clean-test'));
const artifactDir = path.resolve(opt('artifact-dir', path.join(root, 'artifacts', 't3-mini-native')));
if (!root) { console.error('usage: build-validation.mjs --root <isolated variant root> [--main-root DIR] [--artifact-dir DIR]'); process.exit(2); }

const sha = buf => createHash('sha256').update(buf).digest('hex');
const write = (file, data) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, data); };
const manifest = JSON.parse(fs.readFileSync(path.join(artifactDir, 'manifest.json'), 'utf8'));
const variantId = manifest.variant_id;
const bootVersion = manifest.boot_version;
const drivers = manifest.drivers;
const plan = { rows: ['spinor', 'qspi', 'spi', 'spinand'].map(driver => ({ driver, layer: 'T3', chain: 'DSH_CHAIN ' + driver + ' mini-native' })) };

// Real main build identity from the current run's build evidence.
const mainBuildEvidence = JSON.parse(fs.readFileSync(path.join(mainRoot, '.drvport/evidence/build.json'), 'utf8'));
const mainBuild = mainBuildEvidence.facts;
if (!/^[0-9a-f]{64}$/.test(String(mainBuild.sha256 || '')) || !/^[0-9a-f]{64}$/.test(String(mainBuild.elf_sha256 || ''))) {
  throw new Error('main build evidence lacks image/ELF sha256');
}
const mainStamp = 'Dec 24 2026 00:00:00'; // synthetic main stamp; only has to differ from the variant stamp
const serial = { port: 'COM7', baud: 115200 };

const runId = 'RT3-BUILD-VALIDATION-' + variantId;
const runDir = path.join(root, 'tmp', 't3-build-validation');
fs.rmSync(runDir, { recursive: true, force: true });
const ctxDir = 'logs/hm2b/' + runId + '/driver-batch';
const ctx = { id: runId, dir: ctxDir, root: runDir };

// Same-run evidence the real run must have (synthetic main boot log here).
write(path.join(runDir, '.drvport/evidence/build.json'), JSON.stringify({
  schema: 'hm2b.evidence/v2', platform: 'd21x', run_id: runId, step: 'build', facts: mainBuild,
}, null, 2));
write(path.join(runDir, '.drvport/evidence/burn.json'), JSON.stringify({
  schema: 'hm2b.evidence/v2', platform: 'd21x', run_id: runId, step: 'burn',
  facts: { image: mainBuild.image, image_sha256: mainBuild.sha256, boot_version: mainStamp,
    boot_log: 'logs/main-boot.log', serial_port: serial.port },
}, null, 2));
write(path.join(runDir, '.drvport/evidence/serial.json'), JSON.stringify({
  schema: 'hm2b.evidence/v2', platform: 'd21x', run_id: runId, step: 'serial', facts: serial,
}, null, 2));
write(path.join(runDir, 'logs/main-boot.log'), [
  'Welcome to ArtInChip Luban-Lite 1.2.2 [D21x Inside]',
  'Image version: 1.0.0',
  'Built on ' + mainStamp,
  'aic /> ',
  '',
].join('\n'));

// --- synthetic (SIMULATED) boot + captures for the real variant artifacts ----
const simDir = path.join(runDir, 'sim');
const marker = 'DSH_MINI_NATIVE_BOOT ' + variantId + ' ' + bootVersion;
const bootLog = [
  '[hub 00:00:00] serialhub start pid=1 port=COM7 baud=115200',
  'U-Boot 2023.10 (simulated)',
  'Welcome to ArtInChip Luban-Lite 1.2.2 [D21x Inside]',
  'Image version: 1.0.0',
  'Built on ' + bootVersion,
  marker,
  'aic /> ',
  '[hub 00:00:05] >>> version',
  'version',
  'Welcome to ArtInChip Luban-Lite 1.2.2 [D21x Inside]',
  'Image version: 1.0.0',
  'Built on ' + bootVersion,
  'aic /> ',
  '',
].join('\n');
write(path.join(simDir, 'boot.log'), bootLog);
const captures = {};
for (const driver of drivers) {
  const cmd = 'dsh_t3_chain_' + driver;
  write(path.join(simDir, 'captures', driver + '.log'), bootLog + [
    '[hub 00:00:20] >>> ' + cmd,
    cmd,
    'DSH_CHAIN ' + driver + ' mini-native 4',
    'aic /> ',
    '',
  ].join('\n'));
  captures[driver] = { log: 'captures/' + driver + '.log' };
}
write(path.join(simDir, 'manifest.json'), JSON.stringify({
  schema: 'dsh.mini-native-input/v1', variant_id: variantId,
  defconfig: manifest.defconfig, image: manifest.image, elf: manifest.elf, map: manifest.map,
  boot_version: bootVersion, built_at: manifest.built_at, drivers,
  boot_log: 'boot.log', captures, simulated: true,
}, null, 2));

const recorded = t3.recordVariant(ctx, plan, simDir);
const variant = recorded.variant;
const defaultResult = t3.validateMiniNative(ctx, plan, mainBuild);
const strictResult = t3.validateMiniNative(ctx, plan, mainBuild);
const offlineResult = t3.validateMiniNative(ctx, plan, mainBuild, { exclude: ['spi', 'spinor'], allowSimulated: true });

// --- simulated negative controls: copied main boot log markers must not pass --
const checks = {
  recorded_file: recorded.file,
  recorded_variant_id: variant.variant_id,
  recorded_image_sha256: variant.image_sha256,
  recorded_elf_sha256: variant.elf_sha256,
  recorded_main_build: variant.main_build,
  real_artifacts_recorded: variant.image_sha256 === sha(fs.readFileSync(manifest.image)) && variant.elf_sha256 === sha(fs.readFileSync(manifest.elf)),
  simulated_flag_present: variant.simulated === true,
  default_closeout_rejects_simulated: defaultResult.ok === false && defaultResult.issues.some(i => /simulated/.test(i)),
  strict_without_exclude_fails_uncovered: strictResult.ok === false &&
    /未覆盖 T3 驱动/.test(strictResult.drivers.spi.issues.join(' ')) && /未覆盖 T3 驱动/.test(strictResult.drivers.spinor.issues.join(' ')),
  offline_allowSimulated_qspi_spinand_pass: offlineResult.ok === true &&
    offlineResult.drivers.qspi.passed === true && offlineResult.drivers.spinand.passed === true &&
    offlineResult.drivers.spi.skipped === true && offlineResult.drivers.spinor.skipped === true,
  offline_readback: offlineResult.drivers.qspi.readback_line === 'DSH_CHAIN qspi mini-native 4' &&
    offlineResult.drivers.qspi.evidence_contains === 'DSH_CHAIN qspi mini-native 4',
  offline_evidence: offlineResult.evidence,
  default_issues: defaultResult.issues,
};
const allOk = checks.real_artifacts_recorded && checks.simulated_flag_present && checks.default_closeout_rejects_simulated &&
  checks.strict_without_exclude_fails_uncovered && checks.offline_allowSimulated_qspi_spinand_pass && checks.offline_readback;

const summary = {
  schema: 'dsh.t3-build-validation/v2',
  note: 'BUILD-LEVEL ONLY. Real variant artifacts (image/ELF/map/defconfig + hashes) from a real current-round build; boot log / captures are SIMULATED text (variant.json simulated=true) and can never pass a default closeout. No board flash or serial capture was performed for this file.',
  recorded_at: new Date().toISOString(),
  root, artifact_dir: artifactDir, run_id: runId, variant_id: variantId, boot_version: bootVersion,
  drivers,
  artifact_hashes: {
    image: sha(fs.readFileSync(manifest.image)), elf: sha(fs.readFileSync(manifest.elf)),
    map: sha(fs.readFileSync(manifest.map)), defconfig: sha(fs.readFileSync(manifest.defconfig)),
  },
  checks, all_ok: allOk,
  recorded_variant_excerpt: {
    schema: variant.schema, run_id: variant.run_id, variant_id: variant.variant_id,
    image_sha256: variant.image_sha256, elf_sha256: variant.elf_sha256,
    boot_version: variant.boot_version, drivers: variant.drivers, commands: variant.commands,
    main_build: variant.main_build, simulated: variant.simulated,
    boot_log_sha256: variant.boot_log_sha256,
    captures: Object.fromEntries(Object.entries(variant.captures).map(([d, c]) => [d, { sha256: c.sha256, bytes: c.bytes, line: c.line }])),
  },
  offline_result_excerpt: {
    ok: offlineResult.ok, issues: offlineResult.issues,
    drivers: Object.fromEntries(Object.entries(offlineResult.drivers).map(([d, v]) => [d, {
      passed: v.passed, skipped: v.skipped ?? false, bytes: v.bytes, readback_line: v.readback_line,
      chain_marker: v.chain_marker, evidence_contains: v.evidence_contains, evidence: v.evidence,
    }])),
  },
  default_result_excerpt: { ok: defaultResult.ok, issues: defaultResult.issues },
  strict_result_excerpt: {
    ok: strictResult.ok,
    drivers: Object.fromEntries(Object.entries(strictResult.drivers).map(([d, v]) => [d, { passed: v.passed, issues: v.issues }])),
  },
};
fs.writeFileSync(path.join(root, 'logs/t3-mini-native/build-validation.json'), JSON.stringify(summary, null, 2) + '\n');
fs.writeFileSync(path.join(artifactDir, 'evidence', 'build-validation.json'), JSON.stringify(summary, null, 2) + '\n');
console.log('build-validation: all_ok=' + allOk + ' checks=' + JSON.stringify(checks));
process.exit(allOk ? 0 : 1);
