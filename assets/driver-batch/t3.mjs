// dsh.mini-native/v1 — independent T3 mini-native variant evidence.
//
// A T3 row (qspi/spi/spinand/spinor) must not pass on a `DSH_CHAIN ...` line that
// merely appears in the main image boot log.  This module records and re-validates
// a separately built variant (own defconfig, image, ELF, map and build stamp),
// binds its boot log to the variant, and requires one positive readback line per
// T3 driver in a capture that belongs to that variant boot session.
//
// Only Node builtins are used so the file can be installed next to common.mjs
// (it is also imported directly by tests without chdir).  Both exported entry
// points are synchronous; validateMiniNative never throws for bad evidence.
//
//   recordVariant(ctx, plan, artifactDir, options?)  -> writes
//       <ctx.dir>/mini-native/variant.json and copies boot/capture logs under
//       <ctx.dir>/mini-native/; throws a Chinese Error when artifacts are invalid.
//   validateMiniNative(ctx, plan, build, options?)    -> { ok, variant_file,
//       variant, issues, drivers: { [driver]: { passed, skipped?, issues,
//       evidence, chain, command, bytes?, readback_line? } }, evidence }
//       options.exclude: T3 drivers that closeout legitimately treats as
//       blocked/SKIP (never PASS); hardware blocker evidence is still required
//       by closeout before a driver is put in this list.

import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

export const VARIANT_SCHEMA = 'dsh.mini-native/v1';
export const MANIFEST_SCHEMA = 'dsh.mini-native-input/v1';
export const T3_DRIVERS_DEFAULT = ['qspi', 'spi', 'spinand', 'spinor'];

const HEX64 = /^[0-9a-f]{64}$/;
const VARIANT_ID_RE = /^mini-native-[A-Za-z0-9][A-Za-z0-9._-]{1,95}$/;
const DRIVER_RE = /^[a-z][a-z0-9_]*$/;
const CHAIN_PREFIX = 'DSH_CHAIN';
const BOOT_PREFIX = 'DSH_MINI_NATIVE_BOOT';
const SERIAL_PORT_RE = /^[A-Za-z0-9_.:/-]+$/;
const DEFCONFIG_NAME = 'd21x_d211db-v3-nand_rt-thread_liteos_native_mini_native_defconfig';

export const chainCommand = driver => 'dsh_t3_chain_' + driver;
export const chainSymbol = driver => '__fsym_' + chainCommand(driver);
export const chainPrefix = driver => CHAIN_PREFIX + ' ' + driver + ' mini-native ';
export const chainMarker = driver => CHAIN_PREFIX + ' ' + driver;

function normalize(value) {
  return String(value).replaceAll('\\', '/');
}

function rootOf(ctx) {
  return path.resolve(ctx?.root || process.cwd());
}

function isFile(abs) {
  try {
    return fs.statSync(abs).isFile();
  } catch {
    return false;
  }
}

function shaBuffer(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

function shaFile(abs) {
  return shaBuffer(fs.readFileSync(abs));
}

function short(value) {
  return typeof value === 'string' && value ? value.slice(0, 12) + '…' : String(value);
}

function readJson(abs, fallback) {
  try {
    return JSON.parse(fs.readFileSync(abs, 'utf8'));
  } catch {
    return fallback;
  }
}

// A recorded path is project-relative when it lives under the project root;
// otherwise the absolute path is kept (large SDK artifacts may live elsewhere).
function recorded(root, abs) {
  const rel = path.relative(root, abs);
  return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? normalize(rel) : normalize(abs);
}

function resolveRecorded(root, value, label) {
  if (typeof value !== 'string' || !value.trim()) throw new Error(label + ' 缺路径');
  const raw = value.trim();
  if (path.isAbsolute(raw)) return path.resolve(raw);
  if (normalize(raw).split('/').includes('..')) throw new Error(label + ' 路径越出项目：' + value);
  return path.resolve(root, raw);
}

function sameAbs(a, b) {
  return path.resolve(String(a)) === path.resolve(String(b));
}

function samePath(root, recordedValue, abs) {
  try {
    return path.resolve(root, String(recordedValue)) === path.resolve(abs);
  } catch {
    return false;
  }
}

function evidence(root, step) {
  const item = readJson(path.join(root, '.drvport', 'evidence', step + '.json'), null);
  return item && typeof item === 'object' ? item : null;
}

function runFacts(root, step, id) {
  const item = evidence(root, step);
  return item && item.run_id === id && item.facts && typeof item.facts === 'object' ? item.facts : null;
}

function firstNonEmptyLine(text) {
  for (const line of String(text).split(/\r?\n/)) if (line.trim()) return line.trim();
  return '';
}

function validTime(value) {
  return typeof value === 'string' && value.trim() !== '' && !Number.isNaN(Date.parse(value));
}

function nowIso(value) {
  const date = value === undefined ? new Date() : new Date(value);
  if (Number.isNaN(date.getTime())) throw new Error('时间参数非法：' + value);
  return date.toISOString().replace(/\.\d+Z$/, 'Z');
}

export function t3Drivers(plan) {
  const rows = Array.isArray(plan?.rows) ? plan.rows : [];
  return [...new Set(rows.filter(row => row && row.layer === 'T3' && typeof row.driver === 'string').map(row => row.driver))];
}

export function variantFile(ctx) {
  const root = rootOf(ctx);
  const abs = path.resolve(root, ctx.dir, 'mini-native', 'variant.json');
  return recorded(root, abs);
}

// The variant boot marker is a line that carries BOTH the variant id and the
// boot_version build stamp.  Captures must carry such a line before the readback.
function markerIndex(lines, variantId, bootVersion) {
  if (!variantId || !bootVersion) return -1;
  return lines.findIndex(line => line.includes(variantId) && line.includes(bootVersion));
}

function scanCapture(text, driver) {
  const lines = text.split(/\r\n?|\n/).map(line => line.trim());
  const raw = [];
  const prefix = CHAIN_PREFIX + ' ' + driver + ' mini-native';
  lines.forEach((line, index) => {
    if (line.includes(prefix)) raw.push({ index, line });
  });
  const positive = new RegExp('^' + CHAIN_PREFIX + ' ' + driver + ' mini-native ([1-9][0-9]*)$');
  const hits = [];
  for (const item of raw) {
    const match = positive.exec(item.line);
    if (match) hits.push({ index: item.index, line: item.line, bytes: Number(match[1]) });
  }
  return { lines, raw, hits };
}

function defconfigNameProblem(name) {
  if (!/_defconfig$/.test(name)) return '文件名须以 _defconfig 结尾';
  if (!/mini[_-]?native/i.test(name)) return '文件名须包含 mini_native 标识';
  return '';
}

function serialProblems(serial, serialFacts, burnFacts) {
  if (!serial || typeof serial !== 'object' || Array.isArray(serial)) return ['缺串口记录 serial'];
  const issues = [];
  if (typeof serial.port !== 'string' || !SERIAL_PORT_RE.test(serial.port)) issues.push('serial.port 非法');
  if (!Number.isInteger(serial.baud) || serial.baud <= 0) issues.push('serial.baud 须为正整数');
  if (serialFacts?.port && serial.port !== serialFacts.port) issues.push('串口端口 ' + serial.port + ' 与 serial 证据 ' + serialFacts.port + ' 不符');
  if (serialFacts?.baud != null && Number(serialFacts.baud) !== serial.baud) issues.push('串口波特率 ' + serial.baud + ' 与 serial 证据 ' + serialFacts.baud + ' 不符');
  if (burnFacts?.serial_port && serial.port !== burnFacts.serial_port) issues.push('串口端口 ' + serial.port + ' 与 burn 证据 ' + burnFacts.serial_port + ' 不符');
  return issues;
}

function resolveInput(root, baseDir, value, label) {
  if (typeof value !== 'string' || !value.trim()) throw new Error(label + ' 缺路径');
  const raw = value.trim();
  const candidates = path.isAbsolute(raw)
    ? [path.resolve(raw)]
    : [path.resolve(baseDir, raw), path.resolve(root, raw)];
  for (const abs of candidates) if (isFile(abs)) return abs;
  throw new Error(label + ' 文件不存在：' + raw);
}

function artifactDirAbs(root, artifactDir) {
  return path.isAbsolute(artifactDir) ? path.resolve(artifactDir) : path.resolve(root, artifactDir);
}

/**
 * Record an independent mini-native variant for this run.
 *
 * `artifactDir` holds `manifest.json` (schema dsh.mini-native-input/v1), the
 * variant's built image/ELF/map/defconfig (referenced by manifest) and the
 * captured boot log + per-driver capture logs.  The main build identity is read
 * from `.drvport/evidence/build.json` (this run) unless `options.build` is
 * passed.  On success boot/capture logs are copied under
 * `<ctx.dir>/mini-native/` and `variant.json` is written atomically.
 */
export function recordVariant(ctx, plan, artifactDir, options = {}) {
  const root = rootOf(ctx);
  if (!ctx || typeof ctx.id !== 'string' || !ctx.id) throw new Error('记录变体缺运行 id');
  if (typeof ctx.dir !== 'string' || !ctx.dir) throw new Error('记录变体缺执行器运行目录 ctx.dir');
  const planDrivers = t3Drivers(plan);
  if (!planDrivers.length) throw new Error('本轮计划没有 T3 驱动，不需要记录 mini-native 变体');
  if (typeof artifactDir !== 'string' || !artifactDir.trim()) throw new Error('用法：node main.mjs --mini-native <artifactDir>');
  const dirAbs = artifactDirAbs(root, artifactDir);
  let manifestAbs;
  let manifestBase;
  if (isFile(dirAbs)) {
    manifestAbs = dirAbs;
    manifestBase = path.dirname(dirAbs);
  } else {
    manifestBase = dirAbs;
    manifestAbs = ['manifest.json', 'mini-native.json', 'variant-manifest.json']
      .map(name => path.join(dirAbs, name)).find(isFile);
    if (!manifestAbs) throw new Error('变体产物目录缺 manifest.json：' + artifactDir);
  }
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestAbs, 'utf8'));
  } catch (error) {
    throw new Error('变体 manifest 无法解析：' + error.message);
  }
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) throw new Error('变体 manifest 须为对象');
  if (manifest.schema !== MANIFEST_SCHEMA) throw new Error('变体 manifest schema 须为 ' + MANIFEST_SCHEMA);

  let drivers = manifest.drivers === undefined ? [...planDrivers] : manifest.drivers;
  if (!Array.isArray(drivers) || !drivers.length) throw new Error('变体 drivers 须为非空数组');
  if (new Set(drivers).size !== drivers.length) throw new Error('变体 drivers 有重复项');
  for (const driver of drivers) {
    if (typeof driver !== 'string' || !DRIVER_RE.test(driver)) throw new Error('变体 drivers 含非法驱动名 ' + driver);
    if (!planDrivers.includes(driver)) throw new Error('变体 drivers 含非 T3 驱动 ' + driver);
  }

  const build = options.build && typeof options.build === 'object' ? options.build : runFacts(root, 'build', ctx.id);
  if (!build) throw new Error('缺本轮 build 证据，无法证明变体与主构建独立');
  if (!HEX64.test(String(build.sha256 || ''))) throw new Error('本轮 build 证据缺镜像 sha256，无法证明变体独立');
  if (!HEX64.test(String(build.elf_sha256 || ''))) throw new Error('本轮 build 证据缺 ELF sha256，无法证明变体 ELF 独立（先提交含 ELF 的 build 证据）');

  // --- defconfig: own mini_native defconfig, first line pointing at itself ---
  const defAbs = resolveInput(root, manifestBase, manifest.defconfig, 'manifest.defconfig');
  const defName = path.basename(defAbs);
  const nameProblem = defconfigNameProblem(defName);
  if (nameProblem) throw new Error('变体 defconfig 非独立 mini-native 配置：' + nameProblem + '（' + defName + '）');
  const defBuf = fs.readFileSync(defAbs);
  const defText = defBuf.toString('utf8');
  const defSha = shaBuffer(defBuf);
  const defFirst = firstNonEmptyLine(defText);
  if (defFirst !== 'CONFIG_PRJ_DEFCONFIG_FILENAME="' + defName + '"') {
    throw new Error('变体 defconfig 首行未指向自身：' + defFirst + '（应为 CONFIG_PRJ_DEFCONFIG_FILENAME="' + defName + '"）');
  }
  const mainDefSha = HEX64.test(String(build.defconfig_sha256 || ''))
    ? build.defconfig_sha256
    : (build.defconfig && isFile(path.resolve(root, String(build.defconfig))) ? shaFile(path.resolve(root, String(build.defconfig))) : null);
  if (mainDefSha && mainDefSha === defSha) throw new Error('变体 defconfig 与主构建 defconfig 相同，不是独立配置');
  if (build.defconfig && path.basename(String(build.defconfig)) === defName) throw new Error('变体 defconfig 与主构建同名：' + defName);

  // --- image / ELF / map: hashes and independence from the main build ---
  const imageAbs = resolveInput(root, manifestBase, manifest.image, 'manifest.image');
  const elfAbs = resolveInput(root, manifestBase, manifest.elf, 'manifest.elf');
  const mapAbs = resolveInput(root, manifestBase, manifest.map, 'manifest.map');
  const started = Date.parse(ctx.state?.started_at);
  const fresh = file => {
    if (!Number.isFinite(started)) return;
    const real = fs.realpathSync(file);
    const rel = path.relative(fs.realpathSync(root), real).replaceAll('\\', '/');
    const other = /^logs\/hm2b\/([^/]+)\//.exec(rel);
    if (rel.startsWith('../') || path.isAbsolute(rel) || (other && other[1] !== ctx.id) ||
        fs.statSync(file).mtimeMs + 1000 < started) throw new Error('mini-native 必须使用本轮实际构建和采集的产物 ' + file);
  };
  for (const file of [imageAbs, elfAbs, mapAbs]) fresh(file);
  const imageBuf = fs.readFileSync(imageAbs);
  const imageSha = shaBuffer(imageBuf);
  const elfBuf = fs.readFileSync(elfAbs);
  const elfSha = shaBuffer(elfBuf);
  const mapSha = shaBuffer(fs.readFileSync(mapAbs));
  if (imageSha === build.sha256 || (HEX64.test(String(build.image_sha256 || '')) && imageSha === build.image_sha256)) {
    throw new Error('变体镜像与主构建镜像相同（复用主镜像）：' + short(imageSha));
  }
  if (build.image && samePath(root, build.image, imageAbs)) throw new Error('变体镜像路径与主构建相同：' + build.image);
  if (elfSha === build.elf_sha256) throw new Error('变体 ELF 与主构建 ELF 相同（复用主 ELF）：' + short(elfSha));
  if (build.elf && samePath(root, build.elf, elfAbs)) throw new Error('变体 ELF 路径与主构建相同：' + build.elf);
  if (HEX64.test(String(build.map_sha256 || '')) && mapSha === build.map_sha256) throw new Error('变体 map 与主构建 map 相同（复用主 map）');
  if (build.map && samePath(root, build.map, mapAbs)) throw new Error('变体 map 路径与主构建相同：' + build.map);

  // --- unique build stamp + variant marker embedded in the variant ELF ---
  const variantId = manifest.variant_id;
  if (typeof variantId !== 'string' || !VARIANT_ID_RE.test(variantId)) {
    throw new Error('manifest.variant_id 非法，须形如 mini-native-<构建戳>');
  }
  const bootVersion = typeof manifest.boot_version === 'string' ? manifest.boot_version.trim() : '';
  if (!bootVersion || bootVersion.length > 96 || /[\r\n]/.test(bootVersion)) {
    throw new Error('manifest.boot_version 须为非空单行唯一构建戳');
  }
  const burn = runFacts(root, 'burn', ctx.id);
  if (!burn) throw new Error('缺本轮 burn 证据（.drvport/evidence/burn.json 同 run），无法证明变体启动戳/启动日志与主镜像不同');
  if (!burn.boot_version || !String(burn.boot_version).trim()) throw new Error('本轮 burn 证据缺 boot_version，无法证明变体启动戳与主镜像不同');
  if (!burn.boot_log) throw new Error('本轮 burn 证据缺 boot_log，无法证明变体启动日志不是主镜像启动日志');
  if (!burn.serial_port) throw new Error('本轮 burn 证据缺 serial_port，无法核对变体采集串口');
  if (String(burn.boot_version).trim() === bootVersion) {
    throw new Error('变体 boot_version 与主镜像烧录启动戳相同，不是独立构建：' + bootVersion);
  }
  if (build.boot_version && String(build.boot_version).trim() === bootVersion) throw new Error('变体 boot_version 与主构建启动戳相同');
  if (!elfBuf.includes(Buffer.from(bootVersion, 'utf8'))) throw new Error('变体 ELF 未内嵌 boot_version 构建戳：' + bootVersion);
  if (!elfBuf.includes(Buffer.from(variantId, 'utf8'))) throw new Error('变体 ELF 未内嵌 variant_id 标记：' + variantId);
  for (const driver of drivers) {
    if (!elfBuf.includes(Buffer.from(chainSymbol(driver), 'utf8'))) {
      throw new Error('变体 ELF 缺 T3 链读回入口符号 ' + chainSymbol(driver) + '（需用 MSH_CMD_EXPORT_ALIAS 注册命令 ' + chainCommand(driver) + '）');
    }
    if (!elfBuf.includes(Buffer.from(chainPrefix(driver), 'utf8'))) {
      throw new Error('变体 ELF 缺读回输出格式串 "' + chainPrefix(driver) + '<n>"');
    }
  }

  // --- serial port/baud ---
  const serialFacts = runFacts(root, 'serial', ctx.id);
  if (!serialFacts) throw new Error('缺本轮 serial 证据（.drvport/evidence/serial.json 同 run），无法核对变体采集串口');
  let serial = manifest.serial;
  if (!serial && serialFacts?.port && serialFacts?.baud) serial = { port: serialFacts.port, baud: serialFacts.baud };
  const sProblems = serialProblems(serial, serialFacts, burn);
  if (sProblems.length) throw new Error('变体串口记录无效：' + sProblems.join('；'));
  serial = { port: serial.port, baud: serial.baud };

  // --- boot log owned by this variant: hash + variant/version marker ---
  const bootAbs = resolveInput(root, manifestBase, manifest.boot_log, 'manifest.boot_log');
  fresh(bootAbs);
  const bootBuf = fs.readFileSync(bootAbs);
  if (!bootBuf.length) throw new Error('变体 boot_log 为空');
  const bootText = bootBuf.toString('utf8');
  const bootSha = shaBuffer(bootBuf);
  // Reusing the main image's boot log is reported explicitly before any marker
  // check, so "only the main image booted" never looks like a mere missing marker.
  {
    const mainBootAbs = path.resolve(root, String(burn.boot_log));
    if (sameAbs(mainBootAbs, bootAbs)) throw new Error('变体 boot_log 就是主镜像启动日志：' + burn.boot_log);
    if (isFile(mainBootAbs) && shaFile(mainBootAbs) === bootSha) throw new Error('变体 boot_log 内容与主镜像启动日志相同（复用主镜像启动日志）');
  }
  if (markerIndex(bootText.split(/\r\n?|\n/), variantId, bootVersion) < 0) {
    throw new Error('变体 boot_log 缺归属标记：须有一行同时含 variant_id(' + variantId + ') 与 boot_version(' + bootVersion + ')');
  }

  // --- per-driver captures: unique positive readback after the variant marker ---
  const manifestCaps = manifest.captures && typeof manifest.captures === 'object' && !Array.isArray(manifest.captures) ? manifest.captures : {};
  for (const extra of Object.keys(manifestCaps)) {
    if (!drivers.includes(extra)) throw new Error('变体 captures 含未列入 drivers 的驱动 ' + extra);
  }
  const captureData = [];
  const seenShas = new Map();
  for (const driver of drivers) {
    const entry = manifestCaps[driver];
    if (!entry) throw new Error('变体 manifest 缺 ' + driver + ' 的捕获日志');
    const logValue = typeof entry === 'string' ? entry : entry.log;
    const logAbs = resolveInput(root, manifestBase, logValue, driver + ' 捕获日志');
    fresh(logAbs);
    const buf = fs.readFileSync(logAbs);
    if (!buf.length) throw new Error(driver + ' 捕获日志为空');
    const sha = shaBuffer(buf);
    const text = buf.toString('utf8');
    if (sameAbs(bootAbs, logAbs) || sha === bootSha) throw new Error(driver + ' 捕获日志与变体 boot_log 相同，读回不归属独立启动后采集');
    {
      const mainBootAbs = path.resolve(root, String(burn.boot_log));
      if (sameAbs(mainBootAbs, logAbs) || (isFile(mainBootAbs) && shaFile(mainBootAbs) === sha)) {
        throw new Error(driver + ' 捕获日志复用主镜像启动日志：' + burn.boot_log);
      }
    }
    if (seenShas.has(sha)) throw new Error(driver + ' 捕获日志与 ' + seenShas.get(sha) + ' 内容相同（重复，不能证明逐款独立读回）');
    seenShas.set(sha, driver);
    const scan = scanCapture(text, driver);
    if (scan.raw.length === 0) throw new Error(driver + ' 捕获日志缺读回行 ' + CHAIN_PREFIX + ' ' + driver + ' mini-native <正字节数>');
    if (scan.raw.length > 1) throw new Error(driver + ' 读回行不唯一（找到 ' + scan.raw.length + ' 行）');
    if (scan.hits.length !== 1) throw new Error(driver + ' 读回字节数须为正整数：' + scan.raw[0].line);
    const hit = scan.hits[0];
    if (!Number.isSafeInteger(hit.bytes) || hit.bytes <= 0) throw new Error(driver + ' 读回字节数须为正整数');
    const capMarker = markerIndex(scan.lines, variantId, bootVersion);
    if (capMarker < 0) throw new Error(driver + ' 捕获日志缺变体启动标记（须有一行同时含 variant_id 与 boot_version），不能归属本次变体启动会话');
    if (capMarker >= hit.index) throw new Error(driver + ' 捕获日志的变体启动标记出现在读回行之后，读回不归属该变体启动会话');
    const entryObject = typeof entry === 'string' ? {} : entry;
    if (entryObject.bytes !== undefined && Number(entryObject.bytes) !== hit.bytes) {
      throw new Error(driver + ' manifest.bytes=' + entryObject.bytes + ' 与捕获行字节数 ' + hit.bytes + ' 不符');
    }
    if (entryObject.line !== undefined && String(entryObject.line).trim() !== hit.line) throw new Error(driver + ' manifest.line 与捕获行不符');
    if (entryObject.sha256 !== undefined && entryObject.sha256 !== sha) throw new Error(driver + ' manifest.sha256 与捕获日志摘要不符');
    if (entryObject.log_sha256 !== undefined && entryObject.log_sha256 !== sha) throw new Error(driver + ' manifest.log_sha256 与捕获日志摘要不符');
    captureData.push({ driver, logAbs, sha, bytes: hit.bytes, line: hit.line });
  }

  // --- persist: copy logs under the run, then variant.json atomically ---
  const miniDir = path.join(path.resolve(root, ctx.dir), 'mini-native');
  fs.mkdirSync(path.join(miniDir, 'captures'), { recursive: true });
  const copyInto = (srcAbs, destAbs, expectedSha) => {
    fs.mkdirSync(path.dirname(destAbs), { recursive: true });
    if (!sameAbs(srcAbs, destAbs)) fs.copyFileSync(srcAbs, destAbs);
    const actual = shaFile(destAbs);
    if (actual !== expectedSha) throw new Error('写入变体日志后摘要不一致：' + destAbs);
    return actual;
  };
  const bootDest = path.join(miniDir, 'boot.log');
  copyInto(bootAbs, bootDest, bootSha);
  const captures = {};
  for (const item of captureData) {
    const dest = path.join(miniDir, 'captures', item.driver + '.log');
    copyInto(item.logAbs, dest, item.sha);
    captures[item.driver] = {
      log: recorded(root, dest),
      sha256: item.sha,
      bytes: item.bytes,
      line: item.line,
    };
  }
  const builtAt = manifest.built_at === undefined ? nowIso(options.now) : String(manifest.built_at);
  if (!validTime(builtAt)) throw new Error('manifest.built_at 须为 ISO 时间：' + manifest.built_at);
  const variant = {
    schema: VARIANT_SCHEMA,
    run_id: ctx.id,
    variant: 'mini-native',
    variant_id: variantId,
    defconfig: recorded(root, defAbs),
    defconfig_name: defName,
    defconfig_sha256: defSha,
    image: recorded(root, imageAbs),
    image_sha256: imageSha,
    image_size: imageBuf.length,
    elf: recorded(root, elfAbs),
    elf_sha256: elfSha,
    map: recorded(root, mapAbs),
    map_sha256: mapSha,
    boot_version: bootVersion,
    built_at: builtAt,
    drivers: [...drivers],
    commands: Object.fromEntries(drivers.map(driver => [driver, chainCommand(driver)])),
    boot_log: recorded(root, bootDest),
    boot_log_sha256: bootSha,
    serial: { port: serial.port, baud: serial.baud },
    captures,
    main_build: { image_sha256: build.sha256, elf_sha256: build.elf_sha256 },
    recorded_at: nowIso(options.now),
    ...(manifest.simulated === true ? { simulated: true } : {}),
  };
  if (typeof ctx.ensureActive === 'function') ctx.ensureActive();
  const variantAbs = path.join(miniDir, 'variant.json');
  const out = JSON.stringify(variant, null, 2) + '\n';
  const tmp = variantAbs + '.' + randomUUID();
  fs.writeFileSync(tmp, out, { flag: 'wx' });
  fs.renameSync(tmp, variantAbs);
  return {
    file: recorded(root, variantAbs),
    variant,
    sha256: shaBuffer(Buffer.from(out, 'utf8')),
    missingT3: planDrivers.filter(driver => !drivers.includes(driver)),
  };
}

/**
 * Re-validate the recorded mini-native variant for T3 closeout.  Never throws
 * for bad/missing evidence: issues are returned per driver and globally.
 *
 * `options.exclude` lists T3 drivers that closeout legitimately records as
 * blocked/SKIP (e.g. spi on this NAND board).  Excluded drivers are reported
 * as `{ passed: false, skipped: true }` and are never counted as PASS; the
 * caller must already have accepted a hardware blocker with evidence for them.
 */
export function validateMiniNative(ctx, plan, build, options = {}) {
  const root = rootOf(ctx);
  const all = t3Drivers(plan);
  const exclude = new Set(Array.isArray(options.exclude) ? options.exclude.filter(item => typeof item === 'string') : []);
  const variantAbs = path.join(path.resolve(root, ctx.dir), 'mini-native', 'variant.json');
  const out = {
    ok: false,
    variant_file: recorded(root, variantAbs),
    variant: null,
    issues: [],
    drivers: {},
    evidence: [],
  };
  const skipped = driver => ({ passed: false, skipped: true, issues: [], evidence: [], chain: chainPrefix(driver),
    chain_marker: chainMarker(driver), command: chainCommand(driver) });
  if (!all.length) {
    out.ok = true;
    return out;
  }
  if (all.every(driver => exclude.has(driver))) {
    for (const driver of all) out.drivers[driver] = skipped(driver);
    out.ok = true;
    out.skipped_all = true;
    return out;
  }
  const failAll = message => {
    out.issues.push(message);
    for (const driver of all) {
      out.drivers[driver] = exclude.has(driver)
        ? skipped(driver)
        : { passed: false, issues: [message], evidence: [], chain: chainPrefix(driver),
            chain_marker: chainMarker(driver), command: chainCommand(driver) };
    }
    out.ok = false;
    out.evidence = [];
    return out;
  };
  if (!isFile(variantAbs)) {
    return failAll('缺独立 mini-native 变体记录 ' + out.variant_file + '；仅主镜像 boot 日志中的 ' + CHAIN_PREFIX + ' 标记不足以通过 T3');
  }
  let variant;
  try {
    variant = JSON.parse(fs.readFileSync(variantAbs, 'utf8'));
  } catch (error) {
    return failAll('变体记录无法解析：' + error.message);
  }
  if (!variant || typeof variant !== 'object' || Array.isArray(variant)) return failAll('变体记录须为对象');
  out.variant = variant;

  const global = [];
  const per = Object.fromEntries(all.map(driver => [driver, []]));
  const info = {};
  const addGlobal = message => { global.push(message); };
  const addDrv = (driver, message) => { if (per[driver]) per[driver].push(message); else addGlobal(message); };

  if (variant.simulated === true && options.allowSimulated !== true) {
    addGlobal('变体记录标注为 simulated（离线构建验证），不能用于 T3 真板 PASS');
  }
  if (variant.schema !== VARIANT_SCHEMA) addGlobal('变体记录 schema 须为 ' + VARIANT_SCHEMA + '，实际 ' + variant.schema);
  if (ctx.state?.started_at && ![variant.recorded_at, variant.built_at].every(t => Date.parse(t) >= Date.parse(ctx.state.started_at) - 1000)) {
    addGlobal('mini-native 记录早于当前运行，请重新构建、烧录并采集');
  }
  if (variant.run_id !== ctx.id) addGlobal('变体记录 run_id=' + variant.run_id + ' 与本轮 ' + ctx.id + ' 不符');
  if (variant.variant !== 'mini-native') addGlobal('变体记录 variant 须为 mini-native');
  const variantId = typeof variant.variant_id === 'string' ? variant.variant_id : '';
  if (!VARIANT_ID_RE.test(variantId)) addGlobal('变体 variant_id 非法：' + variant.variant_id);
  const bootVersion = typeof variant.boot_version === 'string' ? variant.boot_version.trim() : '';
  if (!bootVersion || bootVersion.length > 96 || /[\r\n]/.test(bootVersion)) addGlobal('变体 boot_version 须为非空单行构建戳');
  if (!validTime(variant.built_at)) addGlobal('变体 built_at 须为 ISO 时间');
  const drivers = Array.isArray(variant.drivers) ? [...new Set(variant.drivers)] : [];
  if (!Array.isArray(variant.drivers) || !drivers.length) addGlobal('变体记录缺 drivers');
  else if (drivers.length !== variant.drivers.length) addGlobal('变体 drivers 有重复项');
  for (const driver of drivers) {
    if (!all.includes(driver)) addGlobal('变体记录包含计划外/非 T3 驱动 ' + driver);
  }

  const buildFacts = build && typeof build === 'object' ? build : runFacts(root, 'build', ctx.id);
  if (!buildFacts) addGlobal('缺本轮 build 证据，无法校验变体与主构建独立');
  else {
    if (!HEX64.test(String(buildFacts.sha256 || ''))) addGlobal('本轮 build 缺镜像 sha256，无法证明变体镜像独立');
    if (!HEX64.test(String(buildFacts.elf_sha256 || ''))) addGlobal('本轮 build 缺 elf_sha256，无法证明变体 ELF 独立');
  }
  const burnFacts = runFacts(root, 'burn', ctx.id);
  const serialFacts = runFacts(root, 'serial', ctx.id);
  if (!burnFacts) addGlobal('缺本轮 burn 证据（.drvport/evidence/burn.json 同 run），无法证明变体启动戳/启动日志与主镜像不同');
  else {
    if (!burnFacts.boot_version || !String(burnFacts.boot_version).trim()) addGlobal('本轮 burn 证据缺 boot_version，无法证明变体启动戳与主镜像不同');
    if (!burnFacts.boot_log) addGlobal('本轮 burn 证据缺 boot_log，无法证明变体启动日志不是主镜像启动日志');
    if (!burnFacts.serial_port) addGlobal('本轮 burn 证据缺 serial_port，无法核对变体采集串口');
  }
  if (!serialFacts) addGlobal('缺本轮 serial 证据（.drvport/evidence/serial.json 同 run），无法核对变体采集串口');
  // `main_build` binds the variant record to the build it was recorded against.
  // A main-image rebuild after the variant build must invalidate this record:
  // otherwise an old variant could silently be paired with a newer main build.
  if (buildFacts && variant.main_build && typeof variant.main_build === 'object' && !Array.isArray(variant.main_build)) {
    if (HEX64.test(String(buildFacts.sha256 || '')) && variant.main_build.image_sha256 &&
      variant.main_build.image_sha256 !== buildFacts.sha256) {
      addGlobal('变体记录的 main_build.image_sha256 与本轮 build 镜像 ' + short(buildFacts.sha256) + ' 不符（变体可能来自旧构建，需用当前源码重建并重新记录）');
    }
    if (HEX64.test(String(buildFacts.elf_sha256 || '')) && variant.main_build.elf_sha256 &&
      variant.main_build.elf_sha256 !== buildFacts.elf_sha256) {
      addGlobal('变体记录的 main_build.elf_sha256 与本轮 build ELF ' + short(buildFacts.elf_sha256) + ' 不符（变体可能来自旧构建，需用当前源码重建并重新记录）');
    }
  }
  if (bootVersion && burnFacts?.boot_version && String(burnFacts.boot_version).trim() === bootVersion) {
    addGlobal('变体 boot_version 与主镜像烧录启动戳相同，不是独立构建：' + bootVersion);
  }
  if (bootVersion && buildFacts?.boot_version && String(buildFacts.boot_version).trim() === bootVersion) {
    addGlobal('变体 boot_version 与主构建启动戳相同');
  }
  if (variant.serial === undefined) addGlobal('变体记录缺 serial');
  else for (const message of serialProblems(variant.serial, serialFacts, burnFacts)) addGlobal('串口记录无效：' + message);

  const readRecorded = (field, label) => {
    try {
      return resolveRecorded(root, variant[field], label);
    } catch (error) {
      addGlobal(error.message);
      return null;
    }
  };

  // defconfig
  const defAbs = readRecorded('defconfig', '变体 defconfig');
  if (defAbs) {
    if (!isFile(defAbs)) addGlobal('变体 defconfig 不存在：' + variant.defconfig);
    else {
      const defBuf = fs.readFileSync(defAbs);
      const defSha = shaBuffer(defBuf);
      const defName = path.basename(defAbs);
      const nameProblem = defconfigNameProblem(defName);
      if (nameProblem) addGlobal('变体 defconfig 非独立 mini-native 配置：' + nameProblem + '（' + defName + '）');
      const first = firstNonEmptyLine(defBuf.toString('utf8'));
      if (first !== 'CONFIG_PRJ_DEFCONFIG_FILENAME="' + defName + '"') addGlobal('变体 defconfig 首行未指向自身：' + first);
      if (variant.defconfig_sha256 !== defSha) addGlobal('变体 defconfig 摘要不符（记录 ' + short(variant.defconfig_sha256) + '，实际 ' + short(defSha) + '）');
      if (buildFacts) {
        const mainDefSha = HEX64.test(String(buildFacts.defconfig_sha256 || ''))
          ? buildFacts.defconfig_sha256
          : (buildFacts.defconfig && isFile(path.resolve(root, String(buildFacts.defconfig))) ? shaFile(path.resolve(root, String(buildFacts.defconfig))) : null);
        if (mainDefSha && mainDefSha === defSha) addGlobal('变体 defconfig 与主构建 defconfig 相同，不是独立配置');
        if (buildFacts.defconfig && path.basename(String(buildFacts.defconfig)) === defName) addGlobal('变体 defconfig 与主构建同名：' + defName);
      }
    }
  }

  // image
  const imageAbs = readRecorded('image', '变体 image');
  if (imageAbs) {
    if (!isFile(imageAbs)) addGlobal('变体镜像不存在：' + variant.image);
    else {
      const imageBuf = fs.readFileSync(imageAbs);
      const imageSha = shaBuffer(imageBuf);
      if (variant.image_sha256 !== imageSha) addGlobal('变体镜像摘要不符（记录 ' + short(variant.image_sha256) + '，实际 ' + short(imageSha) + '）');
      if (variant.image_size !== undefined && Number(variant.image_size) !== imageBuf.length) addGlobal('变体镜像大小不符');
      if (buildFacts) {
        if (imageSha === buildFacts.sha256 || (HEX64.test(String(buildFacts.image_sha256 || '')) && imageSha === buildFacts.image_sha256)) {
          addGlobal('变体镜像与主构建镜像相同（复用主镜像）：' + short(imageSha));
        }
        if (buildFacts.image && samePath(root, buildFacts.image, imageAbs)) addGlobal('变体镜像路径与主构建相同：' + buildFacts.image);
      }
    }
  }

  // ELF: hash, independence, embedded build stamp/variant marker + T3 readback entries
  const elfAbs = readRecorded('elf', '变体 ELF');
  if (elfAbs) {
    if (!isFile(elfAbs)) addGlobal('变体 ELF 不存在：' + variant.elf);
    else {
      const elfBuf = fs.readFileSync(elfAbs);
      const elfSha = shaBuffer(elfBuf);
      if (variant.elf_sha256 !== elfSha) addGlobal('变体 ELF 摘要不符（记录 ' + short(variant.elf_sha256) + '，实际 ' + short(elfSha) + '）');
      if (buildFacts) {
        if (elfSha === buildFacts.elf_sha256) addGlobal('变体 ELF 与主构建 ELF 相同（复用主 ELF）：' + short(elfSha));
        if (buildFacts.elf && samePath(root, buildFacts.elf, elfAbs)) addGlobal('变体 ELF 路径与主构建相同：' + buildFacts.elf);
      }
      if (bootVersion && !elfBuf.includes(Buffer.from(bootVersion, 'utf8'))) addGlobal('变体 ELF 未内嵌 boot_version 构建戳：' + bootVersion);
      if (variantId && !elfBuf.includes(Buffer.from(variantId, 'utf8'))) addGlobal('变体 ELF 未内嵌 variant_id 标记：' + variantId);
      for (const driver of drivers) {
        if (!all.includes(driver)) continue;
        if (!elfBuf.includes(Buffer.from(chainSymbol(driver), 'utf8'))) addDrv(driver, '变体 ELF 缺 T3 链读回入口符号 ' + chainSymbol(driver));
        if (!elfBuf.includes(Buffer.from(chainPrefix(driver), 'utf8'))) addDrv(driver, '变体 ELF 缺读回输出格式 ' + chainPrefix(driver) + '<n>');
      }
    }
  }

  // map
  const mapAbs = readRecorded('map', '变体 map');
  if (mapAbs) {
    if (!isFile(mapAbs)) addGlobal('变体 map 不存在：' + variant.map);
    else {
      const mapSha = shaBuffer(fs.readFileSync(mapAbs));
      if (variant.map_sha256 !== mapSha) addGlobal('变体 map 摘要不符（记录 ' + short(variant.map_sha256) + '，实际 ' + short(mapSha) + '）');
      if (buildFacts) {
        if (HEX64.test(String(buildFacts.map_sha256 || '')) && buildFacts.map_sha256 === mapSha) addGlobal('变体 map 与主构建 map 相同（复用主 map）');
        if (buildFacts.map && samePath(root, buildFacts.map, mapAbs)) addGlobal('变体 map 路径与主构建相同：' + buildFacts.map);
      }
    }
  }

  // boot log: digest, variant ownership marker, no main-image boot log reuse
  let bootAbs = null;
  let bootSha = null;
  try {
    bootAbs = resolveRecorded(root, variant.boot_log, '变体 boot_log');
  } catch (error) {
    addGlobal(error.message);
  }
  if (bootAbs) {
    if (!isFile(bootAbs)) addGlobal('变体 boot_log 不存在：' + variant.boot_log);
    else {
      const buf = fs.readFileSync(bootAbs);
      bootSha = shaBuffer(buf);
      if (variant.boot_log_sha256 !== bootSha) addGlobal('变体 boot_log 摘要不符（记录 ' + short(variant.boot_log_sha256) + '，实际 ' + short(bootSha) + '）');
      const lines = buf.toString('utf8').split(/\r\n?|\n/);
      if (markerIndex(lines, variantId, bootVersion) < 0) {
        addGlobal('变体 boot_log 缺归属标记：须有一行同时含 variant_id(' + variantId + ') 与 boot_version(' + bootVersion + ')');
      }
      if (burnFacts?.boot_log) {
        const mainBootAbs = path.resolve(root, String(burnFacts.boot_log));
        if (sameAbs(mainBootAbs, bootAbs)) addGlobal('变体 boot_log 就是主镜像启动日志（复用主镜像启动日志）：' + burnFacts.boot_log);
        else if (isFile(mainBootAbs) && shaFile(mainBootAbs) === bootSha) addGlobal('变体 boot_log 内容与主镜像启动日志相同（复用主镜像启动日志）');
      }
    }
  }

  // per-driver captures
  const captures = variant.captures && typeof variant.captures === 'object' && !Array.isArray(variant.captures) ? variant.captures : {};
  for (const extra of Object.keys(captures)) {
    if (!drivers.includes(extra)) addGlobal('变体 captures 含未列入 drivers 的驱动 ' + extra);
  }
  const seenCap = new Map();
  for (const driver of all) {
    if (exclude.has(driver)) continue;
    if (!drivers.includes(driver)) {
      addDrv(driver, '变体记录未覆盖 T3 驱动 ' + driver + '（缺独立变体读回）');
      continue;
    }
    const entry = captures[driver];
    if (!entry || typeof entry !== 'object') {
      addDrv(driver, '变体记录缺 ' + driver + ' 捕获读回（captures.' + driver + '）');
      continue;
    }
    let capAbs;
    try {
      capAbs = resolveRecorded(root, entry.log, driver + ' 捕获日志');
    } catch (error) {
      addDrv(driver, error.message);
      continue;
    }
    if (!isFile(capAbs)) {
      addDrv(driver, driver + ' 捕获日志不存在：' + entry.log);
      continue;
    }
    const buf = fs.readFileSync(capAbs);
    const sha = shaBuffer(buf);
    if (entry.sha256 === undefined && entry.log_sha256 === undefined) addDrv(driver, driver + ' 捕获记录缺日志摘要 sha256');
    if (entry.sha256 !== undefined && entry.sha256 !== sha) addDrv(driver, driver + ' 捕获日志摘要不符（记录 ' + short(entry.sha256) + '，实际 ' + short(sha) + '）');
    if (entry.log_sha256 !== undefined && entry.log_sha256 !== sha) addDrv(driver, driver + ' 捕获日志摘要不符（log_sha256）');
    if (bootAbs && isFile(bootAbs) && (sameAbs(bootAbs, capAbs) || sha === bootSha)) {
      addDrv(driver, driver + ' 捕获日志与变体 boot_log 相同，读回不归属独立启动会话');
    }
    if (burnFacts?.boot_log) {
      const mainBootAbs = path.resolve(root, String(burnFacts.boot_log));
      if (sameAbs(mainBootAbs, capAbs) || (isFile(mainBootAbs) && shaFile(mainBootAbs) === sha)) {
        addDrv(driver, driver + ' 捕获日志复用主镜像启动日志：' + burnFacts.boot_log);
      }
    }
    if (seenCap.has(sha)) addDrv(driver, driver + ' 捕获日志与 ' + seenCap.get(sha) + ' 内容相同（重复，不是逐款独立读回）');
    else seenCap.set(sha, driver);
    const scan = scanCapture(buf.toString('utf8'), driver);
    if (scan.raw.length === 0) {
      addDrv(driver, driver + ' 捕获日志缺读回行 ' + CHAIN_PREFIX + ' ' + driver + ' mini-native <正字节数>');
    } else if (scan.raw.length > 1) {
      addDrv(driver, driver + ' 读回行不唯一（找到 ' + scan.raw.length + ' 行）');
    } else if (scan.hits.length !== 1) {
      addDrv(driver, driver + ' 读回字节数须为正整数：' + scan.raw[0].line);
    } else {
      const hit = scan.hits[0];
      if (!Number.isSafeInteger(hit.bytes) || hit.bytes <= 0) addDrv(driver, driver + ' 读回字节数须为正整数');
      if (entry.bytes !== hit.bytes) addDrv(driver, driver + ' 记录字节数 ' + entry.bytes + ' 与捕获行 ' + hit.bytes + ' 不符');
      if (String(entry.line ?? '').trim() !== hit.line) addDrv(driver, driver + ' 记录读回行与捕获行不符');
      const capMarker = markerIndex(scan.lines, variantId, bootVersion);
      if (capMarker < 0) addDrv(driver, driver + ' 捕获日志缺变体启动标记（须有一行同时含 variant_id 与 boot_version），不能归属本次变体启动会话');
      else if (capMarker >= hit.index) addDrv(driver, driver + ' 捕获日志的变体启动标记出现在读回行之后，不能证明读回发生在变体启动后');
      if (per[driver].length === 0) info[driver] = { bytes: hit.bytes, line: hit.line, log: entry.log };
    }
  }

  out.issues = [...global];
  for (const driver of all) {
    if (exclude.has(driver)) {
      out.drivers[driver] = skipped(driver);
      continue;
    }
    const issues = [...global, ...per[driver]];
    const passed = issues.length === 0 && !!info[driver];
    const capLog = captures[driver]?.log;
    out.drivers[driver] = {
      passed,
      issues,
      evidence: passed ? [out.variant_file, variant.boot_log, capLog].filter(item => typeof item === 'string') : [],
      chain: chainPrefix(driver) + '<n>',
      chain_marker: chainMarker(driver),
      command: chainCommand(driver),
      ...(info[driver] ? { bytes: info[driver].bytes, readback_line: info[driver].line,
        evidence_contains: info[driver].line } : {}),
    };
  }
  out.ok = global.length === 0 && all.every(driver => exclude.has(driver) || out.drivers[driver]?.passed === true);
  if (out.ok) {
    out.evidence = [...new Set([out.variant_file, variant.boot_log, ...all.filter(driver => !exclude.has(driver)).map(driver => captures[driver]?.log)].filter(item => typeof item === 'string'))];
  }
  return out;
}

/**
 * Test/demo fixture only: writes a complete, self-consistent independent variant
 * (own defconfig, image, ELF, map, build stamp, boot log, per-driver captures and
 * manifest) under `<ctx.dir>/mini-native/fixture/` and records it.  Real T3 PASS
 * must never use this helper: it is for tests and offline dry runs.  It needs
 * the run's build evidence (with image + ELF hashes) and derives serial from
 * serial evidence when not given.
 */
export function createMiniNativeFixture(ctx, options = {}) {
  const root = rootOf(ctx);
  if (!ctx || typeof ctx.id !== 'string' || !ctx.id) throw new Error('夹具缺运行 id');
  if (typeof ctx.dir !== 'string' || !ctx.dir) throw new Error('夹具缺执行器运行目录 ctx.dir');
  const build = options.build && typeof options.build === 'object' ? options.build : runFacts(root, 'build', ctx.id);
  if (!build) throw new Error('夹具需要先写入本轮 build 证据（.drvport/evidence/build.json）');
  const drivers = Array.isArray(options.drivers) ? [...options.drivers] : [...T3_DRIVERS_DEFAULT];
  const burn = runFacts(root, 'burn', ctx.id);
  const serialFacts = runFacts(root, 'serial', ctx.id);
  const bootVersion = options.bootVersion ?? 'Dec 24 2026 10:30:00';
  if (burn?.boot_version && String(burn.boot_version).trim() === String(bootVersion).trim()) {
    throw new Error('夹具 boot_version 与主镜像烧录启动戳相同，请传另一个（例如 options.bootVersion）');
  }
  const variantId = options.variantId ?? 'mini-native-fixture-20261224T103000Z';
  const serial = options.serial ?? (serialFacts?.port && serialFacts?.baud ? { port: serialFacts.port, baud: serialFacts.baud } : { port: 'COM7', baud: 115200 });
  const artifactRel = options.artifactDir ?? (normalize(ctx.dir) + '/mini-native/fixture');
  const artifactAbs = path.isAbsolute(artifactRel) ? path.resolve(artifactRel) : path.resolve(root, artifactRel);
  fs.mkdirSync(path.join(artifactAbs, 'captures'), { recursive: true });
  const writeFile = (name, text) => {
    const abs = path.join(artifactAbs, name);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, text);
    return abs;
  };
  writeFile('variant.img', ['mini-native fixture image', variantId, bootVersion, ''].join('\n'));
  const elfLines = ['fixture elf', 'Built on ' + bootVersion, BOOT_PREFIX + ' ' + variantId + ' ' + bootVersion];
  for (const driver of drivers) elfLines.push(chainSymbol(driver), chainCommand(driver), chainPrefix(driver) + '4096');
  writeFile('variant.elf', elfLines.join('\n') + '\n');
  writeFile('variant.map', 'fixture map ' + variantId + '\n');
  writeFile(DEFCONFIG_NAME, 'CONFIG_PRJ_DEFCONFIG_FILENAME="' + DEFCONFIG_NAME + '"\nCONFIG_AIC_USING_QSPI0=y\nCONFIG_AIC_QSPI0_DEVICE_SPINAND=y\n');
  writeFile('boot.log', [BOOT_PREFIX + ' ' + variantId + ' ' + bootVersion, 'Built on ' + bootVersion, 'aic /> ', ''].join('\n'));
  const captures = {};
  for (const driver of drivers) {
    const rel = 'captures/' + driver + '.log';
    writeFile(rel, [
      BOOT_PREFIX + ' ' + variantId + ' ' + bootVersion,
      'Built on ' + bootVersion,
      'aic /> ' + chainCommand(driver),
      CHAIN_PREFIX + ' ' + driver + ' mini-native 4096',
      'aic /> ',
      '',
    ].join('\n'));
    captures[driver] = { log: rel };
  }
  const manifest = {
    schema: MANIFEST_SCHEMA,
    variant_id: variantId,
    defconfig: DEFCONFIG_NAME,
    image: 'variant.img',
    elf: 'variant.elf',
    map: 'variant.map',
    boot_version: bootVersion,
    built_at: options.builtAt ?? '2026-12-24T10:30:00Z',
    drivers,
    serial,
    boot_log: 'boot.log',
    captures,
  };
  writeFile('manifest.json', JSON.stringify(manifest, null, 2) + '\n');
  const plan = { rows: drivers.map(driver => ({ driver, layer: 'T3', chain: chainPrefix(driver).trim() })) };
  const result = recordVariant({ ...ctx, root }, plan, artifactAbs, { now: options.now, build });
  return {
    artifactDir: normalize(path.relative(root, artifactAbs)),
    manifest: normalize(path.relative(root, path.join(artifactAbs, 'manifest.json'))),
    variantFile: result.file,
    variant: result.variant,
    variantSha256: result.sha256,
  };
}
