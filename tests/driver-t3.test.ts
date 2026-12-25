import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';

// The executor assets are plain .mjs (not part of the TS build); import them the
// same way the driver-batch tests do and exercise the real module.
let t3: {
  recordVariant: (ctx: Ctx, plan: Plan, artifactDir: string, options?: Record<string, unknown>) => any;
  validateMiniNative: (ctx: Ctx, plan: Plan, build?: any, options?: { exclude?: string[]; allowSimulated?: boolean }) => any;
  createMiniNativeFixture: (ctx: Ctx, options?: Record<string, unknown>) => any;
  t3Drivers: (plan: Plan) => string[];
  chainCommand: (driver: string) => string;
  chainMarker: (driver: string) => string;
  variantFile: (ctx: Ctx) => string;
};

beforeAll(async () => {
  t3 = await import(pathToFileURL(path.resolve('assets/driver-batch/t3.mjs')).href) as typeof t3;
});

type Ctx = { id: string; dir: string; root: string };
type Plan = { rows: Array<{ driver: string; layer: string; chain?: string }> };

const DRIVERS = ['qspi', 'spi', 'spinand', 'spinor'];
const RUN = 'R1';
const DIR = 'logs/hm2b/R1/driver-batch';
const VFILE = DIR + '/mini-native/variant.json';
const MARKER = (id: string, version: string) => 'DSH_MINI_NATIVE_BOOT ' + id + ' ' + version;
const PLAN: Plan = {
  rows: DRIVERS.map(driver => ({ driver, layer: 'T3', chain: 'DSH_CHAIN ' + driver + ' mini-native' })),
};

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

type Workspace = {
  root: string;
  ctx: Ctx;
  build: any;
  mainDefText: string;
  read: (file: string) => string;
  write: (file: string, data: string | Buffer) => void;
  sha: (data: string | Buffer) => string;
  fixture: (options?: Record<string, unknown>) => any;
  variant: () => any;
  saveVariant: (variant: any) => void;
};

function setup(): Workspace {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-t3-'));
  roots.push(root);
  const abs = (file: string) => path.join(root, file);
  const write = (file: string, data: string | Buffer) => {
    fs.mkdirSync(path.dirname(abs(file)), { recursive: true });
    fs.writeFileSync(abs(file), data);
  };
  const read = (file: string) => fs.readFileSync(abs(file), 'utf8');
  const sha = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
  const ctx: Ctx = { id: RUN, dir: DIR, root };

  const mainImage = 'main/firmware.img';
  const mainElf = 'main/d21x.elf';
  const mainMap = 'main/d21x.map';
  const mainDef = 'main/d21x_d211db-v3-nand_rt-thread_liteos_native_defconfig';
  const mainDefText = 'CONFIG_PRJ_DEFCONFIG_FILENAME="d21x_d211db-v3-nand_rt-thread_liteos_native_defconfig"\n';
  write(mainImage, 'main-image-bytes');
  write(mainElf, 'main-elf-bytes');
  write(mainMap, 'main-map-bytes');
  write(mainDef, mainDefText);
  const build = {
    image: mainImage, sha256: sha('main-image-bytes'), image_size: 16,
    elf: mainElf, elf_sha256: sha('main-elf-bytes'),
    map: mainMap, map_sha256: sha('main-map-bytes'),
    defconfig: mainDef, defconfig_sha256: sha(mainDefText),
    verification_plan_sha256: 'frozen',
  };
  write('.drvport/evidence/build.json', JSON.stringify({
    schema: 'hm2b.evidence/v2', platform: 'd21x', step: 'build', run_id: RUN, facts: build,
  }));
  write('.drvport/evidence/burn.json', JSON.stringify({
    schema: 'hm2b.evidence/v2', platform: 'd21x', step: 'burn', run_id: RUN,
    facts: { image: mainImage, image_sha256: build.sha256, boot_version: 'version-main',
      boot_log: 'logs/boot.log', serial_port: 'COM7' },
  }));
  // The main image boot log does contain every T3 DSH_CHAIN marker, which is
  // exactly the evidence that must no longer make T3 pass on its own.
  write('logs/boot.log', 'Built on version-main\n' + DRIVERS.map(driver => 'DSH_CHAIN ' + driver + ' mini-native 4096').join('\n') + '\n');
  write('.drvport/evidence/serial.json', JSON.stringify({
    schema: 'hm2b.evidence/v2', platform: 'd21x', step: 'serial', run_id: RUN,
    facts: { port: 'COM7', baud: 115200 },
  }));

  return {
    root, ctx, build, mainDefText, read, write, sha,
    fixture: options => t3.createMiniNativeFixture(ctx, options),
    variant: () => JSON.parse(read(VFILE)),
    saveVariant: variant => write(VFILE, JSON.stringify(variant, null, 2)),
  };
}

function captureText(variant: any, chain: string, includeMarker = true, markerFirst = true): string {
  const marker = MARKER(variant.variant_id, variant.boot_version);
  const lines = ['Built on ' + variant.boot_version, 'aic /> '];
  if (includeMarker) {
    if (markerFirst) lines.splice(0, 0, marker);
    else lines.push(marker);
  }
  lines.push(chain, 'aic /> ', '');
  return lines.join('\n');
}

function rewriteCapture(ws: Workspace, variant: any, driver: string, text: string): void {
  ws.write(variant.captures[driver].log, text);
  variant.captures[driver].sha256 = ws.sha(text);
}

function rewriteBoot(ws: Workspace, variant: any, text: string): void {
  ws.write(variant.boot_log, text);
  variant.boot_log_sha256 = ws.sha(text);
}

function driverIssues(result: any, driver: string): string[] {
  return result.drivers[driver]?.issues ?? [];
}

function expectRejected(result: any, driver: string, pattern: RegExp): void {
  expect(result.ok).toBe(false);
  expect(result.drivers[driver].passed).toBe(false);
  expect(result.drivers[driver].issues.join('\n')).toMatch(pattern);
}

describe('dsh.mini-native/v1 independent variant evidence', () => {
  it('accepts a complete independent variant: separate image/ELF/map/defconfig, bound boot log, per-T3 readback', () => {
    const ws = setup();
    const made = ws.fixture();
    expect(made.variantFile).toBe(VFILE);
    const variant = ws.variant();
    expect(variant.schema).toBe('dsh.mini-native/v1');
    expect(variant.run_id).toBe(RUN);
    expect(variant.variant).toBe('mini-native');
    expect(variant.variant_id).toMatch(/^mini-native-/);
    expect(variant.drivers).toEqual(DRIVERS);
    expect(variant.boot_version).not.toBe('version-main');
    expect(variant.serial).toEqual({ port: 'COM7', baud: 115200 });

    // Artifact hashes and independence from the main build.
    expect(ws.sha(fs.readFileSync(path.join(ws.root, variant.image)))).toBe(variant.image_sha256);
    expect(ws.sha(fs.readFileSync(path.join(ws.root, variant.elf)))).toBe(variant.elf_sha256);
    expect(ws.sha(fs.readFileSync(path.join(ws.root, variant.map)))).toBe(variant.map_sha256);
    expect(ws.sha(fs.readFileSync(path.join(ws.root, variant.defconfig)))).toBe(variant.defconfig_sha256);
    expect(variant.image_sha256).not.toBe(ws.build.sha256);
    expect(variant.elf_sha256).not.toBe(ws.build.elf_sha256);
    expect(variant.map_sha256).not.toBe(ws.build.map_sha256);
    expect(variant.defconfig_sha256).not.toBe(ws.build.defconfig_sha256);
    expect(path.basename(variant.defconfig)).toMatch(/mini_native_defconfig$/);
    expect(ws.read(variant.defconfig)).toContain('CONFIG_PRJ_DEFCONFIG_FILENAME="' + path.basename(variant.defconfig) + '"');
    expect(fs.existsSync(path.join(ws.root, variant.boot_log))).toBe(true);
    expect(ws.sha(fs.readFileSync(path.join(ws.root, variant.boot_log)))).toBe(variant.boot_log_sha256);
    expect(variant.main_build).toEqual({ image_sha256: ws.build.sha256, elf_sha256: ws.build.elf_sha256 });
    for (const driver of DRIVERS) {
      const cap = variant.captures[driver];
      const text = ws.read(cap.log);
      expect(cap.bytes).toBe(4096);
      expect(cap.line).toBe('DSH_CHAIN ' + driver + ' mini-native 4096');
      expect(text).toContain(MARKER(variant.variant_id, variant.boot_version));
      expect(text.indexOf(MARKER(variant.variant_id, variant.boot_version))).toBeLessThan(text.indexOf(cap.line));
      expect(ws.sha(Buffer.from(text))).toBe(cap.sha256);
    }

    const result = t3.validateMiniNative(ws.ctx, PLAN, ws.build);
    expect(result.issues).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.variant_file).toBe(VFILE);
    for (const driver of DRIVERS) {
      expect(result.drivers[driver].passed).toBe(true);
      expect(result.drivers[driver].issues).toEqual([]);
      expect(result.drivers[driver].bytes).toBe(4096);
      expect(result.drivers[driver].command).toBe('dsh_t3_chain_' + driver);
      expect(result.drivers[driver].chain_marker).toBe('DSH_CHAIN ' + driver);
      expect(result.drivers[driver].readback_line).toBe('DSH_CHAIN ' + driver + ' mini-native 4096');
      // verify-gates' closeout contract cites this exact line as evidence_contains.
      expect(result.drivers[driver].evidence_contains).toBe('DSH_CHAIN ' + driver + ' mini-native 4096');
      expect(result.drivers[driver].evidence).toEqual([
        VFILE, variant.boot_log, variant.captures[driver].log,
      ]);
    }
    // Reading build from evidence when the caller omits it behaves the same.
    expect(t3.validateMiniNative(ws.ctx, PLAN).ok).toBe(true);
    expect(result.evidence).toContain(VFILE);
    expect(result.evidence).toContain(variant.boot_log);
  });

  it('rejects T3 when only main-image boot-log DSH_CHAIN markers and a boot_version exist', () => {
    const ws = setup();
    // The main build boot log carries every T3 marker and the main build stamp,
    // but there is no independent variant record.
    expect(ws.read('logs/boot.log')).toContain('DSH_CHAIN qspi mini-native 4096');
    expect(ws.read('logs/boot.log')).toContain('DSH_CHAIN spinor mini-native 4096');
    const result = t3.validateMiniNative(ws.ctx, PLAN, ws.build);
    expect(result.ok).toBe(false);
    expect(result.variant_file).toBe(VFILE);
    expect(result.variant).toBeNull();
    expect(result.issues.join('\n')).toMatch(/缺独立 mini-native 变体记录/);
    expect(result.issues.join('\n')).toMatch(/仅主镜像/);
    for (const driver of DRIVERS) {
      expect(result.drivers[driver].passed).toBe(false);
      expect(result.drivers[driver].issues.join('\n')).toMatch(/缺独立 mini-native 变体记录/);
    }
    expect(result.evidence).toEqual([]);
  });

  it('accepts a raw serial-session slice shaped like serialhub live.log (boot marker + hub markers + version + readback)', () => {
    // t3-capture.mjs writes captures as contiguous live.log slices: boot output
    // first (with the variant marker and prompt), then hub send markers, echoed
    // commands and the positive readback.  Raw hub/echo/version lines must not
    // confuse the readback scan.
    const ws = setup();
    ws.fixture();
    const variant = ws.variant();
    const marker = MARKER(variant.variant_id, variant.boot_version);
    const boot = [
      '[hub 00:00:00] serialhub start pid=1 port=COM7 baud=115200',
      'U-Boot 2023.10',
      'Welcome to ArtInChip Luban-Lite 1.2.2 [D21x Inside]',
      'Built on ' + variant.boot_version,
      marker,
      'aic /> [hub 00:00:05] >>> version',
      'version',
      'Image version: 1.0.0',
      'Built on ' + variant.boot_version,
      'aic /> ',
      '',
    ].join('\r\n');
    ws.write(variant.boot_log, boot);
    variant.boot_log_sha256 = ws.sha(boot);
    for (const driver of DRIVERS) {
      const cmd = 'dsh_t3_chain_' + driver;
      const slice = boot + [
        '[hub 00:00:20] >>> ' + cmd,
        cmd,
        'DSH_CHAIN ' + driver + ' mini-native 4',
        'aic /> ',
        '',
      ].join('\r\n');
      ws.write(variant.captures[driver].log, slice);
      variant.captures[driver].sha256 = ws.sha(slice);
      variant.captures[driver].bytes = 4;
      variant.captures[driver].line = 'DSH_CHAIN ' + driver + ' mini-native 4';
    }
    ws.saveVariant(variant);
    const result = t3.validateMiniNative(ws.ctx, PLAN, ws.build);
    expect(result.issues).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.drivers.qspi.readback_line).toBe('DSH_CHAIN qspi mini-native 4');
    expect(result.drivers.qspi.evidence_contains).toBe('DSH_CHAIN qspi mini-native 4');
    expect(result.drivers.spinand.bytes).toBe(4);
    // A failed probe output (DSH_CHAIN_ERR, no positive line) is not a readback.
    const failed = boot + '[hub 00:00:21] >>> dsh_t3_chain_qspi\r\ndsh_t3_chain_qspi\r\nDSH_CHAIN_ERR qspi transfer=0\r\naic /> \r\n';
    ws.write(variant.captures.qspi.log, failed);
    variant.captures.qspi.sha256 = ws.sha(failed);
    ws.saveVariant(variant);
    expectRejected(t3.validateMiniNative(ws.ctx, PLAN, ws.build), 'qspi', /缺读回行 DSH_CHAIN qspi mini-native/);
    expect(t3.validateMiniNative(ws.ctx, PLAN, ws.build).drivers.spinand.passed).toBe(true);
  });

  it('rejects main-image / main-ELF reuse both at record time and on a forged variant.json', () => {
    const ws = setup();
    const made = ws.fixture();
    const artifactDir = made.artifactDir;
    const manifestFile = path.join(ws.root, artifactDir, 'manifest.json');
    const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));

    // Record-time: a variant manifest that points at the main build artifacts.
    const forged = { ...manifest, image: ws.build.image, elf: ws.build.elf, map: ws.build.map };
    ws.write(artifactDir + '/manifest.json', JSON.stringify(forged));
    expect(() => t3.recordVariant(ws.ctx, PLAN, artifactDir)).toThrow(/复用主镜像|主构建/);

    // Validation-time: someone edits variant.json to point back at the main image/ELF/map.
    const variant = ws.variant();
    variant.image = ws.build.image;
    variant.image_sha256 = ws.build.sha256;
    variant.image_size = fs.statSync(path.join(ws.root, ws.build.image)).size;
    variant.elf = ws.build.elf;
    variant.elf_sha256 = ws.build.elf_sha256;
    variant.map = ws.build.map;
    variant.map_sha256 = ws.build.map_sha256;
    ws.saveVariant(variant);
    const result = t3.validateMiniNative(ws.ctx, PLAN, ws.build);
    expect(result.ok).toBe(false);
    const issues = result.issues.join('\n');
    expect(issues).toMatch(/变体镜像与主构建镜像相同（复用主镜像）/);
    expect(issues).toMatch(/变体 ELF 与主构建 ELF 相同（复用主 ELF）/);
    expect(issues).toMatch(/变体 map 与主构建 map 相同/);
    for (const driver of DRIVERS) expect(result.drivers[driver].passed).toBe(false);

    // A variant defconfig copied from the main build is not an independent config.
    const variant2 = ws.variant();
    variant2.image = variant.image;
    variant2.defconfig = ws.build.defconfig;
    variant2.defconfig_sha256 = ws.build.defconfig_sha256;
    ws.saveVariant(variant2);
    expect(t3.validateMiniNative(ws.ctx, PLAN, ws.build).issues.join('\n')).toMatch(/defconfig 非独立 mini-native 配置/);
  });

  it('rejects any artifact or log whose content no longer matches its recorded sha256', () => {
    const cases: Array<[string, (ws: Workspace, variant: any) => void, RegExp]> = [
      ['image', (ws, v) => {
        fs.appendFileSync(path.join(ws.root, v.image), 'tamper');
      }, /变体镜像摘要不符/],
      ['ELF', (ws, v) => {
        fs.appendFileSync(path.join(ws.root, v.elf), 'tamper');
      }, /变体 ELF 摘要不符/],
      ['map', (ws, v) => {
        fs.appendFileSync(path.join(ws.root, v.map), 'tamper');
      }, /变体 map 摘要不符/],
      ['boot log', (ws, v) => {
        ws.write(v.boot_log, ws.read(v.boot_log) + 'tamper\n');
      }, /变体 boot_log 摘要不符/],
      ['capture log', (ws, v) => {
        ws.write(v.captures.qspi.log, ws.read(v.captures.qspi.log) + 'tamper\n');
      }, /捕获日志摘要不符/],
      ['defconfig', (ws, v) => {
        ws.write(v.defconfig, ws.read(v.defconfig) + '# tamper\n');
      }, /变体 defconfig 摘要不符/],
    ];
    for (const [, tamper, pattern] of cases) {
      const ws = setup();
      ws.fixture();
      const variant = ws.variant();
      tamper(ws, variant);
      const result = t3.validateMiniNative(ws.ctx, PLAN, ws.build);
      expect(result.ok).toBe(false);
      expect([result.issues, ...DRIVERS.map(driver => driverIssues(result, driver))].flat().join('\n')).toMatch(pattern);
    }
  });

  it('rejects boot_version / variant-marker mismatch and main build-stamp reuse', () => {
    const ws = setup();
    const made = ws.fixture();
    const manifestFile = path.join(ws.root, made.artifactDir, 'manifest.json');

    // Record-time: boot_version changed in the manifest no longer matches the
    // variant ELF or the boot log marker.
    const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
    ws.write(made.artifactDir + '/manifest.json', JSON.stringify({ ...manifest, boot_version: 'Dec 25 2026 00:00:00' }));
    expect(() => t3.recordVariant(ws.ctx, PLAN, made.artifactDir)).toThrow(/boot_version/);

    // Record-time: reusing the main image burn stamp is not an independent build.
    ws.write(made.artifactDir + '/manifest.json', JSON.stringify({ ...manifest, boot_version: 'version-main' }));
    expect(() => t3.recordVariant(ws.ctx, PLAN, made.artifactDir)).toThrow(/与主镜像烧录启动戳相同/);
    ws.write(made.artifactDir + '/manifest.json', JSON.stringify(manifest));

    // Validation-time: variant.json boot_version edited away from the ELF/log.
    const variant = ws.variant();
    variant.boot_version = 'Dec 25 2026 00:00:00';
    ws.saveVariant(variant);
    const result = t3.validateMiniNative(ws.ctx, PLAN, ws.build);
    expect(result.ok).toBe(false);
    const issues = [result.issues, ...DRIVERS.map(driver => driverIssues(result, driver))].flat().join('\n');
    expect(issues).toMatch(/未内嵌 boot_version/);
    expect(issues).toMatch(/变体 boot_log 缺归属标记/);
    expect(issues).toMatch(/捕获日志缺变体启动标记/);

    // Validation-time: boot_version set to the main burn stamp.
    const variant2 = ws.variant();
    variant2.boot_version = 'version-main';
    ws.saveVariant(variant2);
    expect([t3.validateMiniNative(ws.ctx, PLAN, ws.build).issues].flat().join('\n')).toMatch(/与主镜像烧录启动戳相同/);
  });

  it('rejects boot logs and capture logs that reuse the main-image boot log or lack variant ownership', () => {
    // Record-time: boot_log pointing at the main-image boot log.
    {
      const ws = setup();
      const made = ws.fixture();
      const manifestFile = path.join(ws.root, made.artifactDir, 'manifest.json');
      const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
      ws.write(made.artifactDir + '/manifest.json', JSON.stringify({ ...manifest, boot_log: 'logs/boot.log' }));
      expect(() => t3.recordVariant(ws.ctx, PLAN, made.artifactDir)).toThrow(/就是主镜像启动日志/);

      // Same content copied to another path is still main boot log reuse.
      ws.write('tmplog/copy.log', ws.read('logs/boot.log'));
      ws.write(made.artifactDir + '/manifest.json', JSON.stringify({ ...manifest, boot_log: 'tmplog/copy.log' }));
      expect(() => t3.recordVariant(ws.ctx, PLAN, made.artifactDir)).toThrow(/内容与主镜像启动日志相同/);

      // A capture log pointing at the main boot log.
      ws.write(made.artifactDir + '/manifest.json', JSON.stringify({
        ...manifest,
        captures: { ...manifest.captures, qspi: { log: 'logs/boot.log' } },
      }));
      expect(() => t3.recordVariant(ws.ctx, PLAN, made.artifactDir)).toThrow(/复用主镜像启动日志/);
    }

    // Validation-time: variant boot_log reused from the main build.
    {
      const ws = setup();
      ws.fixture();
      const variant = ws.variant();
      variant.boot_log = 'logs/boot.log';
      variant.boot_log_sha256 = ws.sha(ws.read('logs/boot.log'));
      ws.saveVariant(variant);
      const result = t3.validateMiniNative(ws.ctx, PLAN, ws.build);
      expect(result.ok).toBe(false);
      expect(result.issues.join('\n')).toMatch(/就是主镜像启动日志/);
    }

    // Capture without the variant boot marker: readback cannot be attributed to this boot session.
    {
      const ws = setup();
      ws.fixture();
      const variant = ws.variant();
      rewriteCapture(ws, variant, 'qspi', captureText(variant, 'DSH_CHAIN qspi mini-native 4096', false));
      ws.saveVariant(variant);
      const result = t3.validateMiniNative(ws.ctx, PLAN, ws.build);
      expectRejected(result, 'qspi', /捕获日志缺变体启动标记/);
      expect(result.drivers.spinand.passed).toBe(true);
    }

    // Marker after the readback line does not prove the readback belongs to the variant boot.
    {
      const ws = setup();
      ws.fixture();
      const variant = ws.variant();
      rewriteCapture(ws, variant, 'qspi', [
        'Built on ' + variant.boot_version,
        'aic /> ',
        'DSH_CHAIN qspi mini-native 4096',
        MARKER(variant.variant_id, variant.boot_version),
        'aic /> ',
        '',
      ].join('\n'));
      ws.saveVariant(variant);
      expectRejected(t3.validateMiniNative(ws.ctx, PLAN, ws.build), 'qspi', /启动标记出现在读回行之后/);
    }

    // A capture log identical to the variant's boot log is not a post-boot capture.
    {
      const ws = setup();
      ws.fixture();
      const variant = ws.variant();
      variant.captures.qspi.log = variant.boot_log;
      variant.captures.qspi.sha256 = variant.boot_log_sha256;
      ws.saveVariant(variant);
      expectRejected(t3.validateMiniNative(ws.ctx, PLAN, ws.build), 'qspi', /与变体 boot_log 相同/);
    }

    // Two drivers cannot share the same capture content.
    {
      const ws = setup();
      ws.fixture();
      const variant = ws.variant();
      ws.write(variant.captures.spi.log, ws.read(variant.captures.qspi.log));
      variant.captures.spi.sha256 = ws.sha(ws.read(variant.captures.qspi.log));
      ws.saveVariant(variant);
      expectRejected(t3.validateMiniNative(ws.ctx, PLAN, ws.build), 'spi', /内容相同（重复/);
    }
  });

  it('rejects missing, zero, non-unique or mismatched DSH_CHAIN readbacks', () => {
    // Zero bytes.
    {
      const ws = setup();
      ws.fixture();
      const variant = ws.variant();
      rewriteCapture(ws, variant, 'qspi', captureText(variant, 'DSH_CHAIN qspi mini-native 0'));
      ws.saveVariant(variant);
      expectRejected(t3.validateMiniNative(ws.ctx, PLAN, ws.build), 'qspi', /读回字节数须为正整数/);
    }
    // Missing readback line.
    {
      const ws = setup();
      ws.fixture();
      const variant = ws.variant();
      rewriteCapture(ws, variant, 'qspi', captureText(variant, 'no readback here'));
      ws.saveVariant(variant);
      expectRejected(t3.validateMiniNative(ws.ctx, PLAN, ws.build), 'qspi', /缺读回行 DSH_CHAIN qspi mini-native/);
    }
    // Duplicate readback lines for the same driver.
    {
      const ws = setup();
      ws.fixture();
      const variant = ws.variant();
      rewriteCapture(ws, variant, 'qspi', captureText(variant, 'DSH_CHAIN qspi mini-native 4096\nDSH_CHAIN qspi mini-native 4096'));
      ws.saveVariant(variant);
      expectRejected(t3.validateMiniNative(ws.ctx, PLAN, ws.build), 'qspi', /读回行不唯一（找到 2 行）/);
    }
    // Recorded byte count disagrees with the capture line.
    {
      const ws = setup();
      ws.fixture();
      const variant = ws.variant();
      variant.captures.qspi.bytes = 2048;
      ws.saveVariant(variant);
      expectRejected(t3.validateMiniNative(ws.ctx, PLAN, ws.build), 'qspi', /记录字节数 2048 与捕获行 4096 不符/);
    }
    // Recorded line disagrees with the capture line.
    {
      const ws = setup();
      ws.fixture();
      const variant = ws.variant();
      variant.captures.qspi.line = 'DSH_CHAIN qspi mini-native 1024';
      ws.saveVariant(variant);
      expectRejected(t3.validateMiniNative(ws.ctx, PLAN, ws.build), 'qspi', /记录读回行与捕获行不符/);
    }
    // Missing per-driver capture record.
    {
      const ws = setup();
      ws.fixture();
      const variant = ws.variant();
      delete variant.captures.spinand;
      ws.saveVariant(variant);
      expectRejected(t3.validateMiniNative(ws.ctx, PLAN, ws.build), 'spinand', /缺 spinand 捕获读回/);
    }
    // Capture without a digest is not acceptable evidence.
    {
      const ws = setup();
      ws.fixture();
      const variant = ws.variant();
      delete variant.captures.qspi.sha256;
      ws.saveVariant(variant);
      expectRejected(t3.validateMiniNative(ws.ctx, PLAN, ws.build), 'qspi', /缺日志摘要 sha256/);
    }
  });

  it('requires the T3 readback entry symbol and format string in the variant ELF', () => {
    const ws = setup();
    const made = ws.fixture();
    const variant = ws.variant();
    // Remove only the qspi command symbol (keep variant id / boot version / other drivers).
    const elfText = ws.read(variant.elf).split('__fsym_dsh_t3_chain_qspi').join('__fsym_removed').split('dsh_t3_chain_qspi').join('dsh_removed');
    ws.write(variant.elf, elfText);
    variant.elf_sha256 = ws.sha(elfText);
    ws.saveVariant(variant);
    const result = t3.validateMiniNative(ws.ctx, PLAN, ws.build);
    expectRejected(result, 'qspi', /缺 T3 链读回入口符号 __fsym_dsh_t3_chain_qspi/);
    expect(result.drivers.spinand.passed).toBe(true);

    // recordVariant refuses the same ELF instead of writing a misleading record.
    const manifestFile = path.join(ws.root, made.artifactDir, 'manifest.json');
    const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
    ws.write(made.artifactDir + '/manifest.json', JSON.stringify(manifest));
    expect(() => t3.recordVariant(ws.ctx, PLAN, made.artifactDir)).toThrow(/缺 T3 链读回入口符号/);

    // A readable symbol without the expected output format is also not a readback entry.
    const ws2 = setup();
    ws2.fixture();
    const variant2 = ws2.variant();
    const elf2 = ws2.read(variant2.elf).split('DSH_CHAIN qspi mini-native ').join('DSH_OTHER qspi ');
    ws2.write(variant2.elf, elf2);
    variant2.elf_sha256 = ws2.sha(elf2);
    ws2.saveVariant(variant2);
    expectRejected(t3.validateMiniNative(ws2.ctx, PLAN, ws2.build), 'qspi', /缺读回输出格式 DSH_CHAIN qspi mini-native/);
  });

  it('requires the variant to cover every non-excluded T3 driver and only excludes legitimate blockers', () => {
    // Variant built for the two real boot-chain drivers only (qspi + spinand).
    const ws = setup();
    ws.fixture({ drivers: ['qspi', 'spinand'] });
    const strict = t3.validateMiniNative(ws.ctx, PLAN, ws.build);
    expect(strict.ok).toBe(false);
    expectRejected(strict, 'spi', /未覆盖 T3 驱动 spi/);
    expectRejected(strict, 'spinor', /未覆盖 T3 驱动 spinor/);
    expect(strict.drivers.qspi.passed).toBe(true);
    expect(strict.drivers.spinand.passed).toBe(true);

    // closeout may exclude hardware-blocked T3 rows: they stay skipped/passed=false.
    const excluded = t3.validateMiniNative(ws.ctx, PLAN, ws.build, { exclude: ['spi', 'spinor'] });
    expect(excluded.ok).toBe(true);
    expect(excluded.issues).toEqual([]);
    expect(excluded.drivers.qspi.passed).toBe(true);
    expect(excluded.drivers.spinand.passed).toBe(true);
    for (const driver of ['spi', 'spinor']) {
      expect(excluded.drivers[driver].passed).toBe(false);
      expect(excluded.drivers[driver].skipped).toBe(true);
    }
    expect(excluded.evidence).not.toContain('logs/hm2b/R1/driver-batch/mini-native/captures/spi.log');

    // A T3 row excluded as blocked never turns into PASS by itself.
    const ws2 = setup();
    const allExcluded = t3.validateMiniNative(ws2.ctx, PLAN, ws2.build, { exclude: [...DRIVERS] });
    expect(allExcluded.ok).toBe(true);
    expect(allExcluded.skipped_all).toBe(true);
    for (const driver of DRIVERS) {
      expect(allExcluded.drivers[driver].passed).toBe(false);
      expect(allExcluded.drivers[driver].skipped).toBe(true);
    }

    // An unexcluded driver with a missing capture still fails even if a variant exists.
    const ws3 = setup();
    ws3.fixture();
    const variant = ws3.variant();
    delete variant.captures.spinor;
    ws3.saveVariant(variant);
    const missing = t3.validateMiniNative(ws3.ctx, PLAN, ws3.build);
    expect(missing.ok).toBe(false);
    expectRejected(missing, 'spinor', /缺 spinor 捕获读回/);
  });

  it('rejects a variant recorded for another run, a wrong schema, or a failed record attempt', () => {
    const ws = setup();
    const made = ws.fixture();
    const variant = ws.variant();
    variant.run_id = 'R-OTHER';
    ws.saveVariant(variant);
    const result = t3.validateMiniNative(ws.ctx, PLAN, ws.build);
    expect(result.ok).toBe(false);
    expect(result.issues.join('\n')).toMatch(/run_id=R-OTHER 与本轮 R1 不符/);

    const variant2 = ws.variant();
    variant2.run_id = RUN;
    variant2.schema = 'dsh.mini-native/v0';
    ws.saveVariant(variant2);
    expect(t3.validateMiniNative(ws.ctx, PLAN, ws.build).issues.join('\n')).toMatch(/schema 须为 dsh\.mini-native\/v1/);

    // A failed recordVariant must not leave a fresh variant.json behind.
    const ws2 = setup();
    const bad = ws2.fixture();
    const manifest = JSON.parse(ws2.read(bad.artifactDir + '/manifest.json'));
    ws2.write(bad.artifactDir + '/manifest.json', JSON.stringify({ ...manifest, boot_version: 'version-main' }));
    fs.rmSync(path.join(ws2.root, VFILE), { force: true });
    expect(() => t3.recordVariant(ws2.ctx, PLAN, bad.artifactDir)).toThrow(/与主镜像烧录启动戳相同/);
    expect(fs.existsSync(path.join(ws2.root, VFILE))).toBe(false);
  });

  it('keeps offline/simulated build-validation records out of real T3 PASS by default', () => {
    const ws = setup();
    const made = ws.fixture();
    const manifest = JSON.parse(ws.read(made.artifactDir + '/manifest.json'));
    ws.write(made.artifactDir + '/manifest.json', JSON.stringify({ ...manifest, simulated: true }));
    const recorded = t3.recordVariant(ws.ctx, PLAN, made.artifactDir);
    expect(recorded.variant.simulated).toBe(true);
    const blocked = t3.validateMiniNative(ws.ctx, PLAN, ws.build);
    expect(blocked.ok).toBe(false);
    expect(blocked.issues.join('\n')).toMatch(/simulated/);
    expect(blocked.drivers.qspi.passed).toBe(false);
    // Only an explicitly-labelled offline caller may inspect it.
    const offline = t3.validateMiniNative(ws.ctx, PLAN, ws.build, { allowSimulated: true });
    expect(offline.ok).toBe(true);
    expect(offline.drivers.qspi.passed).toBe(true);
  });

  it('rejects serial port/baud mismatches and missing main build identity', () => {
    const ws = setup();
    ws.fixture();
    const variant = ws.variant();
    variant.serial = { port: 'COM8', baud: 115200 };
    ws.saveVariant(variant);
    const serialResult = t3.validateMiniNative(ws.ctx, PLAN, ws.build);
    expect(serialResult.ok).toBe(false);
    expect(serialResult.issues.join('\n')).toMatch(/与 serial 证据 COM7 不符/);
    expect(serialResult.issues.join('\n')).toMatch(/与 burn 证据 COM7 不符/);

    // Record-time serial mismatch.
    const wsBad = setup();
    const made = wsBad.fixture();
    const manifest = JSON.parse(wsBad.read(made.artifactDir + '/manifest.json'));
    wsBad.write(made.artifactDir + '/manifest.json', JSON.stringify({ ...manifest, serial: { port: 'COM8', baud: 115200 } }));
    expect(() => t3.recordVariant(wsBad.ctx, PLAN, made.artifactDir)).toThrow(/串口记录无效/);

    // Main build with only an image hash cannot prove ELF independence.
    const wsNoElf = setup();
    wsNoElf.fixture();
    const incomplete = { ...wsNoElf.build };
    delete incomplete.elf_sha256;
    wsNoElf.write('.drvport/evidence/build.json', JSON.stringify({
      schema: 'hm2b.evidence/v2', platform: 'd21x', step: 'build', run_id: RUN, facts: incomplete,
    }));
    const noElf = t3.validateMiniNative(wsNoElf.ctx, PLAN);
    expect(noElf.ok).toBe(false);
    expect(noElf.issues.join('\n')).toMatch(/缺 elf_sha256/);
    expect(noElf.drivers.qspi.passed).toBe(false);

    const wsNoBuild = setup();
    wsNoBuild.fixture();
    fs.rmSync(path.join(wsNoBuild.root, '.drvport/evidence/build.json'));
    expect(() => t3.recordVariant(wsNoBuild.ctx, PLAN, wsNoBuild.variant().image.replace(/\/[^/]+$/, ''))).toThrow(/缺本轮 build 证据/);
    expect(t3.validateMiniNative(wsNoBuild.ctx, PLAN).issues.join('\n')).toMatch(/缺本轮 build 证据/);
  });

  it('keeps t3Drivers scoped to T3 plan rows and leaves T2/T1 untouched', () => {
    expect(t3.t3Drivers(PLAN)).toEqual(DRIVERS);
    expect(t3.t3Drivers({ rows: [
      { driver: 'dma', layer: 'T1' }, { driver: 'qspi', layer: 'T3' }, { driver: 'pm', layer: 'T2' },
    ] })).toEqual(['qspi']);
    expect(t3.chainCommand('qspi')).toBe('dsh_t3_chain_qspi');
    expect(t3.chainMarker('qspi')).toBe('DSH_CHAIN qspi');
    expect(t3.variantFile({ id: RUN, dir: DIR, root: process.cwd() })).toBe(VFILE);
  });

  it('requires same-run burn and serial evidence to bind the variant to this round main image', () => {
    // No same-run burn evidence: neither record nor validate may accept T3.
    {
      const ws = setup();
      const made = ws.fixture();
      fs.rmSync(path.join(ws.root, '.drvport/evidence/burn.json'));
      const result = t3.validateMiniNative(ws.ctx, PLAN, ws.build);
      expect(result.ok).toBe(false);
      expect(result.issues.join('\n')).toMatch(/缺本轮 burn 证据/);
      for (const driver of DRIVERS) expect(result.drivers[driver].passed).toBe(false);
      expect(() => t3.recordVariant(ws.ctx, PLAN, made.artifactDir)).toThrow(/缺本轮 burn 证据/);
    }
    // Burn evidence without the main build stamp / boot log / port cannot prove independence.
    for (const [field, pattern] of [
      ['boot_version', /缺 boot_version/],
      ['boot_log', /缺 boot_log/],
      ['serial_port', /缺 serial_port/],
    ] as Array<[string, RegExp]>) {
      const ws = setup();
      const made = ws.fixture();
      const burnPath = path.join(ws.root, '.drvport/evidence/burn.json');
      const burn = JSON.parse(fs.readFileSync(burnPath, 'utf8'));
      delete burn.facts[field];
      fs.writeFileSync(burnPath, JSON.stringify(burn));
      expect(t3.validateMiniNative(ws.ctx, PLAN, ws.build).issues.join('\n')).toMatch(pattern);
      expect(() => t3.recordVariant(ws.ctx, PLAN, made.artifactDir)).toThrow(pattern);
    }
    // No same-run serial evidence: port/baud cannot be checked against this round.
    {
      const ws = setup();
      const made = ws.fixture();
      fs.rmSync(path.join(ws.root, '.drvport/evidence/serial.json'));
      const result = t3.validateMiniNative(ws.ctx, PLAN, ws.build);
      expect(result.ok).toBe(false);
      expect(result.issues.join('\n')).toMatch(/缺本轮 serial 证据/);
      expect(() => t3.recordVariant(ws.ctx, PLAN, made.artifactDir)).toThrow(/缺本轮 serial 证据/);
    }
  });

  it('rejects a variant recorded against a different main build (main_build staleness)', () => {
    // A main rebuild changes build.json while the old variant record still points
    // at the previous main image/ELF.  The record must not pass closeout.
    const ws = setup();
    ws.fixture();
    const variant = ws.variant();
    const oldImageSha = variant.main_build.image_sha256;
    const newImageSha = 'f'.repeat(64);
    ws.write('.drvport/evidence/build.json', JSON.stringify({
      schema: 'hm2b.evidence/v2', platform: 'd21x', step: 'build', run_id: RUN,
      facts: { ...ws.build, sha256: newImageSha },
    }));
    const result = t3.validateMiniNative(ws.ctx, PLAN);
    expect(result.ok).toBe(false);
    expect(result.issues.join('\n')).toMatch(/main_build\.image_sha256 与本轮 build 镜像/);
    for (const driver of DRIVERS) expect(result.drivers[driver].passed).toBe(false);
    // A record whose main_build matches the current build is still fine.
    ws.write('.drvport/evidence/build.json', JSON.stringify({
      schema: 'hm2b.evidence/v2', platform: 'd21x', step: 'build', run_id: RUN, facts: ws.build,
    }));
    expect(oldImageSha).toBe(ws.build.sha256);
    expect(t3.validateMiniNative(ws.ctx, PLAN).ok).toBe(true);
    // Editing only elf_sha256 in main_build is also detected.
    const variant2 = ws.variant();
    variant2.main_build.elf_sha256 = 'e'.repeat(64);
    ws.saveVariant(variant2);
    expect(t3.validateMiniNative(ws.ctx, PLAN).issues.join('\n')).toMatch(/main_build\.elf_sha256 与本轮 build ELF/);
  });
});
