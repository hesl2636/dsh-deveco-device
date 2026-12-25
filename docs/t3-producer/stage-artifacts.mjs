#!/usr/bin/env node
// Stage the current-round T3 mini-native variant build:
//   - hash the real variant image/ELF/map/defconfig + main artifacts
//   - verify the main artifacts in the isolated copy are unchanged
//   - fingerprint the SDK sources and compare with the main clean-test tree
//   - verify symbols / embedded markers in the variant ELF
//   - write <root>/logs/t3-mini-native/build-summary.json
//   - write a dsh.mini-native-input/v1 manifest.json into the artifact dir
//
// Usage:
//   node docs/t3-producer/stage-artifacts.mjs --root /root/work/d21x-t3-r2 \
//     [--artifact-dir /root/work/d21x-t3-r2/artifacts/t3-mini-native] \
//     [--drivers qspi,spinand] [--main-root /root/work/d21x-clean-test]
//
// It does not touch the main clean-test tree or any Q/hm2b state.

import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';

const argv = process.argv.slice(2);
function opt(name, fallback) {
  const i = argv.indexOf('--' + name);
  return i >= 0 && i + 1 < argv.length && !argv[i + 1].startsWith('--') ? argv[i + 1] : fallback;
}
const root = path.resolve(opt('root', ''));
if (!root) { console.error('usage: stage-artifacts.mjs --root <isolated variant root> [--artifact-dir DIR] [--drivers qspi,spinand] [--main-root DIR]'); process.exit(2); }
const artifactDir = path.resolve(opt('artifact-dir', path.join(root, 'artifacts', 't3-mini-native')));
const mainRoot = opt('main-root', '/root/work/d21x-clean-test');
const drivers = String(opt('drivers', 'qspi,spinand')).split(',').map(s => s.trim()).filter(Boolean);
const sdk = path.join(root, 'code/luban-lite-d21x/luban/luban-lite');
const out = path.join(root, 'logs/t3-mini-native');
const variantName = 'd21x_d211db-v3-nand_rt-thread_liteos_native_mini_native';
const mainName = 'd21x_d211db-v3-nand_rt-thread_liteos_native';
const vOut = path.join(sdk, 'output', variantName, 'images');
const mOut = path.join(sdk, 'output', mainName, 'images');
const imageName = 'd21x_d211db_v3_nand_page_2k_block_128k_v1.0.0.img';
const defName = variantName + '_defconfig';

const sha = buf => createHash('sha256').update(buf).digest('hex');
const shaFile = file => sha(fs.readFileSync(file));
const info = file => ({ path: file, sha256: shaFile(file), size: fs.statSync(file).size });
function need(condition, message) {
  if (!condition) { console.error('T3-STAGE-ERROR: ' + message); process.exit(1); }
}
const read = file => fs.readFileSync(file, 'utf8');
const readJson = file => JSON.parse(read(file));

const variantId = read(path.join(out, 'variant-id.txt')).trim();
const bootVersion = read(path.join(out, 'boot-version.txt')).trim();
const preparedAt = read(path.join(out, 'prepared-at.txt')).trim();
const mainAfter = read(path.join(out, 'main-after-check.txt'));
need(/main-after-check\.txt/.test('main-after-check.txt') && mainAfter.split(/\r?\n/).filter(Boolean).every(line => /: OK$/.test(line)),
  'main-after-check.txt 含非 OK 行，主产物在变体构建期间发生变化');

// --- variant artifacts -------------------------------------------------------
const variant = {
  image: info(path.join(vOut, imageName)),
  elf: info(path.join(vOut, 'd21x.elf')),
  map: info(path.join(vOut, 'd21x.map')),
  defconfig: info(path.join(sdk, 'target/configs', defName)),
  bin: info(path.join(vOut, 'd21x.bin')),
};
need(fs.existsSync(variant.image.path), '缺变体镜像 ' + variant.image.path);
need(fs.existsSync(variant.elf.path), '缺变体 ELF ' + variant.elf.path);
need(fs.existsSync(variant.map.path), '缺变体 map ' + variant.map.path);

// --- main artifacts in the isolated copy + main-before check ------------------
const before = new Map();
for (const line of read(path.join(out, 'main-before.sha256')).split(/\r?\n/)) {
  const m = /^([0-9a-f]{64})  (.+)$/.exec(line);
  if (m) before.set(m[2], m[1]);
}
const mainNow = {
  image: path.join(mOut, imageName),
  elf: path.join(mOut, 'd21x.elf'),
  map: path.join(mOut, 'd21x.map'),
  defconfig: path.join(sdk, 'target/configs', mainName + '_defconfig'),
  config: path.join(sdk, 'output', mainName, '.config'),
};
const main = {};
for (const [key, file] of Object.entries(mainNow)) {
  const item = info(file);
  const relFromSdk = path.relative(sdk, file);
  const recorded = before.get(relFromSdk);
  main[key] = { ...item, sha256_before_build: recorded ?? null, unchanged_since_before: recorded === item.sha256 };
  need(recorded === item.sha256, '主产物 ' + key + ' 与 main-before.sha256 不符');
}

// --- main clean-test comparison (current tree + current build evidence) ------
let cleanTest = null;
if (mainRoot && fs.existsSync(path.join(mainRoot, 'code/luban-lite-d21x/luban/luban-lite'))) {
  const csdk = path.join(mainRoot, 'code/luban-lite-d21x/luban/luban-lite');
  const cOut = path.join(csdk, 'output', mainName, 'images');
  let buildEvidence = null;
  try { buildEvidence = readJson(path.join(mainRoot, '.drvport/evidence/build.json')); } catch { /* optional */ }
  const bf = buildEvidence?.facts ?? null;
  const c = {
    root: mainRoot,
    build_evidence_run_id: buildEvidence?.run_id ?? null,
    build_evidence_recorded_at: buildEvidence?.recorded_at ?? null,
    image_sha256: shaFile(path.join(cOut, imageName)),
    elf_sha256: shaFile(path.join(cOut, 'd21x.elf')),
    map_sha256: shaFile(path.join(cOut, 'd21x.map')),
    build_image_sha256: bf?.sha256 ?? null,
    build_elf_sha256: bf?.elf_sha256 ?? null,
    build_map_sha256: bf?.map_sha256 ?? null,
  };
  c.main_matches_current_build = c.image_sha256 === c.build_image_sha256 && c.elf_sha256 === c.build_elf_sha256 && c.map_sha256 === c.build_map_sha256;
  c.isolated_main_matches_clean_test = c.image_sha256 === main.image.sha256 && c.elf_sha256 === main.elf.sha256 && c.map_sha256 === main.map.sha256;
  cleanTest = c;
}

// --- source fingerprint ------------------------------------------------------
function fileShas(base, dirs) {
  const map = new Map();
  for (const dir of dirs) {
    const abs = path.join(base, dir);
    if (!fs.existsSync(abs)) continue;
    const walk = current => {
      for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
        const full = path.join(current, entry.name);
        if (entry.isDirectory()) { walk(full); continue; }
        if (!/\.(c|h|S|s|ld|py|mk|in|txt|json|conf|defconfig|cmake)$/.test(entry.name) && entry.name !== 'SConscript' && entry.name !== 'SConstruct' && entry.name !== 'Kconfig') continue;
        const rel = path.relative(base, full).replaceAll('\\', '/');
        map.set(rel, shaFile(full));
      }
    };
    walk(abs);
  }
  // SConstruct is the only build-system file that carries the Linux TEMPFILE
  // workaround; include it explicitly.
  if (fs.existsSync(path.join(base, 'SConstruct'))) map.set('SConstruct', shaFile(path.join(base, 'SConstruct')));
  return map;
}
const SOURCE_DIRS = ['bsp/artinchip', 'bsp/examples', 'target/configs'];
function digestOf(map) {
  return sha(Buffer.from([...map.entries()].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([k, v]) => k + '\0' + v + '\n').join('')));
}
function groupDigest(map, prefix) {
  const sub = new Map([...map.entries()].filter(([k]) => k.startsWith(prefix)));
  return { files: sub.size, sha256: digestOf(sub) };
}
const variantSrc = fileShas(sdk, SOURCE_DIRS);
const source = {
  dirs: SOURCE_DIRS.concat(['SConstruct']),
  digest: digestOf(variantSrc),
  file_count: variantSrc.size,
  groups: Object.fromEntries(SOURCE_DIRS.concat(['SConstruct']).map(g => [g, groupDigest(variantSrc, g)])),
  expected_variant_only_files: ['bsp/examples/dsh_t3_chain.c', 'bsp/examples/dsh_t3_variant.h', 'target/configs/' + defName],
};
if (cleanTest) {
  const csdk = path.join(mainRoot, 'code/luban-lite-d21x/luban/luban-lite');
  const mainSrc = fileShas(csdk, SOURCE_DIRS);
  const all = new Set([...variantSrc.keys(), ...mainSrc.keys()]);
  const differing = [...all].filter(k => variantSrc.get(k) !== mainSrc.get(k)).sort();
  const expected = new Set(source.expected_variant_only_files);
  const unexpected = differing.filter(k => !expected.has(k));
  source.main_digest = digestOf(mainSrc);
  source.main_file_count = mainSrc.size;
  source.variant_vs_current_main = { differing_files: differing, unexpected_differences: unexpected, matches_except_variant_only: unexpected.length === 0 };
}

// --- ELF symbol / embedded marker checks -------------------------------------
const nm = execFileSync(path.join(sdk, 'toolchain/bin/riscv64-unknown-elf-nm'), [variant.elf.path], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
const nmHits = nm.split(/\r?\n/).filter(line => /dsh_t3_chain|DSH_MINI_NATIVE|aic_native_dev_register$|aic_native_dev_list$/.test(line)).map(l => l.trim());
const elfBuf = fs.readFileSync(variant.elf.path);
const count = needle => { let n = 0, i = 0; for (;;) { i = elfBuf.indexOf(Buffer.from(needle, 'utf8'), i); if (i < 0) return n; n += 1; i += 1; } };
const embedded = {
  variant_id: count(variantId),
  boot_version: count(bootVersion),
  boot_marker_format: count('DSH_MINI_NATIVE_BOOT'),
  chain_format_strings: Object.fromEntries(drivers.map(d => ['DSH_CHAIN ' + d + ' mini-native ', count('DSH_CHAIN ' + d + ' mini-native ')])),
  symbols: Object.fromEntries(drivers.map(d => ['__fsym_dsh_t3_chain_' + d, count('__fsym_dsh_t3_chain_' + d)])),
};
for (const d of drivers) {
  need(embedded.symbols['__fsym_dsh_t3_chain_' + d] > 0, '变体 ELF 缺符号 __fsym_dsh_t3_chain_' + d);
  need(embedded.chain_format_strings['DSH_CHAIN ' + d + ' mini-native '] > 0, '变体 ELF 缺输出格式串 DSH_CHAIN ' + d + ' mini-native ');
}
need(embedded.variant_id > 0 && embedded.boot_version > 0, '变体 ELF 未内嵌 variant_id/boot_version');
need(embedded.boot_marker_format > 0, '变体 ELF 缺 DSH_MINI_NATIVE_BOOT 格式串');

// --- summary -----------------------------------------------------------------
const buildStart = read(path.join(out, 'build.start')).trim();
const buildEnd = read(path.join(out, 'build.end')).trim();
const summary = {
  schema: 'dsh.t3-build-summary/v2',
  round: 'current-round (post-review)',
  root,
  artifact_dir: artifactDir,
  variant_id: variantId,
  boot_version: bootVersion,
  built_at: preparedAt,
  build: {
    command: 'bash docs/t3-producer/prepare-variant.sh <root> && bash docs/t3-producer/build-variant.sh <root>',
    apply_def_log: path.join(out, 'build-apply.log'),
    compile_log: path.join(out, 'build-variant.log'),
    started_at: buildStart,
    ended_at: buildEnd,
    log_tail_ok: /Luban-Lite is built successfully/.test(read(path.join(out, 'build-variant.log')).slice(-4000)),
    main_after_check_file: path.join(out, 'main-after-check.txt'),
  },
  clean_test: cleanTest,
  source,
  main,
  variant,
  elf_checks: { nm_hits: nmHits, embedded },
  drivers,
  boot_evidence: {
    status: 'PENDING-HW (no board capture yet at stage time)',
    required_marker: 'DSH_MINI_NATIVE_BOOT ' + variantId + ' ' + bootVersion,
    required_readback: Object.fromEntries(drivers.map(d => [d, 'DSH_CHAIN ' + d + ' mini-native <positive-int>'])),
    capture_helper: 'docs/t3-producer/t3-capture.mjs arm|capture',
  },
};
fs.writeFileSync(path.join(out, 'build-summary.json'), JSON.stringify(summary, null, 2) + '\n');

// --- manifest ----------------------------------------------------------------
const manifestFile = path.join(artifactDir, 'manifest.json');
fs.mkdirSync(artifactDir, { recursive: true });
let previousManifest = null;
try { previousManifest = readJson(manifestFile); } catch { /* first stage */ }
if (previousManifest && previousManifest.variant_id !== variantId && !argv.includes('--force-manifest')) {
  need(false, 'artifact 目录已有不同 variant_id 的 manifest（' + previousManifest.variant_id + '）；确认清空旧 capture 后加 --force-manifest');
}
let captureResult = null;
try { captureResult = readJson(path.join(artifactDir, 'capture-result.json')); } catch { /* not captured yet */ }
const captures = {};
for (const d of drivers) {
  const entry = { log: 'captures/' + d + '.log' };
  if (captureResult?.captures?.[d]) {
    entry.sha256 = captureResult.captures[d].sha256;
    entry.bytes = captureResult.captures[d].bytes;
    entry.line = captureResult.captures[d].line;
  }
  captures[d] = entry;
}
const manifest = {
  schema: 'dsh.mini-native-input/v1',
  variant_id: variantId,
  defconfig: variant.defconfig.path,
  image: variant.image.path,
  elf: variant.elf.path,
  map: variant.map.path,
  boot_version: bootVersion,
  built_at: preparedAt,
  drivers,
  boot_log: 'boot.log',
  captures,
};
fs.writeFileSync(manifestFile, JSON.stringify(manifest, null, 2) + '\n');

// small evidence copies next to manifest for reviewers
const evid = path.join(artifactDir, 'evidence');
fs.mkdirSync(evid, { recursive: true });
for (const [name, file] of [
  ['build-summary.json', path.join(out, 'build-summary.json')],
  ['main-before.sha256', path.join(out, 'main-before.sha256')],
  ['main-after-check.txt', path.join(out, 'main-after-check.txt')],
  ['build-apply.log', path.join(out, 'build-apply.log')],
  ['build-variant.log', path.join(out, 'build-variant.log')],
  ['variant-id.txt', path.join(out, 'variant-id.txt')],
  ['boot-version.txt', path.join(out, 'boot-version.txt')],
]) fs.copyFileSync(file, path.join(evid, name));

console.log('staged variant_id=' + variantId + ' boot_version=' + bootVersion);
console.log('  image   ' + variant.image.sha256 + '  (' + variant.image.size + ' bytes)');
console.log('  elf     ' + variant.elf.sha256);
console.log('  map     ' + variant.map.sha256);
console.log('  defcfg  ' + variant.defconfig.sha256);
console.log('  source  ' + source.digest + '  (' + source.file_count + ' files)');
if (cleanTest) {
  console.log('  main matches clean-test build: ' + cleanTest.main_matches_current_build +
    ' | variant source matches current main except variant-only: ' + source.variant_vs_current_main.matches_except_variant_only +
    (source.variant_vs_current_main.unexpected_differences.length ? ' | drift: ' + source.variant_vs_current_main.unexpected_differences.join(', ') : ''));
}
console.log('  manifest ' + manifestFile);
console.log('  summary  ' + path.join(out, 'build-summary.json'));
