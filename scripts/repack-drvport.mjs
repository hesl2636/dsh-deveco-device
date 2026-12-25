#!/usr/bin/env node
/**
 * repack-drvport.mjs — reproducible release build for the bundled d21x drvport
 * capability pack (assets/drvport/pack.tar.gz + manifest.json).
 *
 * The gates only live inside the pack, so edits are made in
 * `scripts/drvport-overlay/` (same relative paths) and merged onto the current
 * pack, then hashes / sidecars / manifest / archive are rebuilt together.
 *
 *   node scripts/repack-drvport.mjs                 # extract pack -> overlay -> write pack+manifest
 *   node scripts/repack-drvport.mjs --staging DIR   # use a full edited tree instead of extracting
 *   node scripts/repack-drvport.mjs --check         # read-only: verify manifest <-> tar <-> sidecars
 *   node scripts/repack-drvport.mjs --no-overlay    # --staging only (or repack unchanged)
 *
 * Determinism: entries are sorted by path, mtimes are 0, uid/gid are 0, and
 * gzip is written with a fixed level/mtime, so two runs over the same tree
 * produce byte-identical pack.tar.gz + manifest.json.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const PACK = path.join(ROOT, 'assets', 'drvport', 'pack.tar.gz');
const MANIFEST = path.join(ROOT, 'assets', 'drvport', 'manifest.json');
const OVERLAY = path.join(ROOT, 'scripts', 'drvport-overlay');

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
const toPosix = (value) => value.replaceAll('\\', '/');

function parseArgs(argv) {
  const opts = { check: false, staging: null, overlay: OVERLAY, noOverlay: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--check') opts.check = true;
    else if (arg === '--no-overlay') opts.noOverlay = true;
    else if (arg === '--staging') { opts.staging = path.resolve(argv[i + 1] ?? ''); i += 1; }
    else if (arg === '--overlay') { opts.overlay = path.resolve(argv[i + 1] ?? ''); i += 1; }
    else throw new Error('未知参数：' + arg);
  }
  return opts;
}

/* ----------------------------- tar.gz reader ----------------------------- */

function readTarGzEntries(archivePath) {
  const tar = zlib.gunzipSync(fs.readFileSync(archivePath));
  const entries = new Map();
  let offset = 0;
  let nextLongName = null;
  let pax = null;
  const cstr = (buf, start, len) => {
    const slice = buf.subarray(start, start + len);
    const zero = slice.indexOf(0);
    return slice.subarray(0, zero === -1 ? slice.length : zero).toString('utf8');
  };
  const octal = (buf, start, len) => {
    const raw = cstr(buf, start, len).trim();
    return raw ? Number.parseInt(raw, 8) : 0;
  };
  while (offset + 512 <= tar.length) {
    let zero = true;
    for (let i = 0; i < 512; i += 1) if (tar[offset + i] !== 0) { zero = false; break; }
    if (zero) break;
    const name = cstr(tar, offset, 100);
    const mode = octal(tar, offset + 100, 8);
    const size = octal(tar, offset + 124, 12);
    const type = String.fromCharCode(tar[offset + 156] || 0);
    const prefix = cstr(tar, offset + 345, 155);
    const dataStart = offset + 512;
    const content = Buffer.from(tar.subarray(dataStart, dataStart + size));
    offset = dataStart + Math.ceil(size / 512) * 512;
    if (type === 'L') {
      const zeroIdx = content.indexOf(0);
      nextLongName = content.subarray(0, zeroIdx === -1 ? content.length : zeroIdx).toString('utf8');
      continue;
    }
    if (type === 'x') {
      pax = {};
      const text = content.toString('utf8');
      let pos = 0;
      while (pos < text.length) {
        const space = text.indexOf(' ', pos);
        if (space === -1) break;
        const len = Number.parseInt(text.slice(pos, space), 10);
        if (!Number.isFinite(len) || len <= 0) break;
        const record = text.slice(space + 1, pos + len);
        const eq = record.indexOf('=');
        if (eq !== -1) pax[record.slice(0, eq)] = record.slice(eq + 1).replace(/\n$/, '');
        pos += len;
      }
      continue;
    }
    const full = toPosix(pax?.path ?? nextLongName ?? (prefix ? prefix + '/' + name : name)).replace(/^(?:\.\/)+/, '');
    nextLongName = null;
    pax = null;
    if ((type === '0' || type === '\0') && full) entries.set(full, { content, mode });
  }
  return entries;
}

/* ----------------------------- tar.gz writer ----------------------------- */

function writeOctal(buf, offset, length, value) {
  const text = value.toString(8).padStart(length - 1, '0') + '\0';
  if (text.length > length) throw new Error('tar field overflow: ' + value);
  buf.write(text, offset, length, 'ascii');
}

function tarHeader(name, mode, size, type = '0') {
  const header = Buffer.alloc(512);
  let base = name;
  let prefix = '';
  if (Buffer.byteLength(name) > 100) {
    const parts = name.split('/');
    for (let i = parts.length - 1; i > 0; i -= 1) {
      const left = parts.slice(0, i).join('/');
      const right = parts.slice(i).join('/');
      if (Buffer.byteLength(left) <= 155 && Buffer.byteLength(right) <= 100) { prefix = left; base = right; break; }
    }
  }
  if (Buffer.byteLength(base) > 100 || Buffer.byteLength(prefix) > 155) {
    throw new Error('path too long for USTAR: ' + name);
  }
  header.write(base, 0, 100, 'utf8');
  writeOctal(header, 100, 8, mode);
  writeOctal(header, 108, 8, 0);
  writeOctal(header, 116, 8, 0);
  writeOctal(header, 124, 12, size);
  writeOctal(header, 136, 12, 0);
  header.fill(0x20, 148, 156);
  header.write(type, 156, 1, 'ascii');
  header.write('ustar\0', 257, 6, 'ascii');
  header.write('00', 263, 2, 'ascii');
  if (prefix) header.write(prefix, 345, 155, 'utf8');
  let sum = 0;
  for (const byte of header) sum += byte;
  header.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8, 'ascii');
  return header;
}

function buildTarGz(files) {
  const chunks = [];
  for (const { path: name, content, mode } of files) {
    chunks.push(tarHeader(name, mode, content.length));
    chunks.push(content);
    const pad = (512 - (content.length % 512)) % 512;
    if (pad) chunks.push(Buffer.alloc(pad));
  }
  chunks.push(Buffer.alloc(1024));
  const tar = Buffer.concat(chunks);
  return zlib.gzipSync(tar, { level: 9 });
}

/* ------------------------------- helpers --------------------------------- */

function walk(dir, base = dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(abs, base, out);
    else if (entry.isFile()) out.push(toPosix(path.relative(base, abs)));
  }
  return out;
}

function extractTo(entries, dir) {
  for (const [rel, entry] of entries) {
    const abs = path.join(dir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, entry.content);
  }
}

function copyTree(from, to) {
  for (const rel of walk(from)) {
    const abs = path.join(to, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.copyFileSync(path.join(from, rel), abs);
  }
}

function modeFor(rel, existing) {
  if (existing) return existing;
  if (rel.endsWith('.sha256')) return '0644';
  if (/^(?:scripts\/|\.hm2b\/bin\/)/.test(rel) || /\.(?:mjs|js|sh)$/.test(rel)) return '0755';
  return '0644';
}

function sidecarText(targetRel, digest) {
  return digest + '  ' + path.posix.basename(targetRel) + '\n';
}

function readManifest() {
  return JSON.parse(fs.readFileSync(MANIFEST, 'utf8'));
}

function snapshot(dir, manifest) {
  const old = new Map((manifest.files ?? []).map((f) => [f.path, f]));
  const paths = walk(dir).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const files = [];
  for (const rel of paths) {
    const content = fs.readFileSync(path.join(dir, rel));
    files.push({ path: rel, content, sha256: sha256(content), bytes: content.length,
      mode: modeFor(rel, old.get(rel)?.mode) });
  }
  return files;
}

function syncSidecars(dir, manifest) {
  const known = new Set((manifest.files ?? []).map((f) => f.path));
  const existing = walk(dir);
  for (const rel of existing) {
    if (!rel.endsWith('.sha256')) continue;
    const target = rel.slice(0, -'.sha256'.length);
    if (!fs.existsSync(path.join(dir, target))) throw new Error('sidecar 没有对应目标文件：' + rel);
    const digest = sha256(fs.readFileSync(path.join(dir, target)));
    const current = fs.readFileSync(path.join(dir, rel), 'utf8');
    // Keep the historical format (some sidecars are bare digest + newline;
    // others are `<digest>  <file>`). Only rewrite when the digest is stale.
    if (!new RegExp('\\b' + digest + '\\b', 'i').test(current)) {
      const bare = /^[0-9a-f]{64}\s*$/i.test(current);
      fs.writeFileSync(path.join(dir, rel), bare ? digest + '\n' : sidecarText(target, digest));
    }
    if (!known.has(rel)) known.add(rel);
  }
}

function verifyCurrent() {
  const manifest = readManifest();
  const entries = readTarGzEntries(PACK);
  const problems = [];
  const manifestPaths = new Set();
  for (const item of manifest.files ?? []) {
    manifestPaths.add(item.path);
    const entry = entries.get(item.path);
    if (!entry) { problems.push('tar 缺文件：' + item.path); continue; }
    const actual = sha256(entry.content);
    if (actual !== item.sha256) problems.push(`sha256 不符：${item.path}（manifest ${item.sha256.slice(0, 12)}…，tar ${actual.slice(0, 12)}…）`);
    if (entry.content.length !== item.bytes) problems.push(`bytes 不符：${item.path}（manifest ${item.bytes}，tar ${entry.content.length}）`);
    const mode = '0' + (entry.mode & 0o7777).toString(8).padStart(3, '0');
    if (item.mode && mode !== item.mode) problems.push(`mode 不符：${item.path}（manifest ${item.mode}，tar ${mode}）`);
  }
  for (const rel of entries.keys()) {
    if (!manifestPaths.has(rel)) problems.push('tar 多出未登记文件：' + rel);
  }
  for (const item of manifest.files ?? []) {
    if (!item.path.endsWith('.sha256')) continue;
    const target = item.path.slice(0, -'.sha256'.length);
    const content = entries.get(item.path)?.content.toString('utf8') ?? '';
    const targetSha = sha256(entries.get(target)?.content ?? Buffer.alloc(0));
    const named = /\b([0-9a-f]{64})\b/i.exec(content)?.[1]?.toLowerCase() ?? null;
    if (named !== targetSha) problems.push('sidecar 内容未同步：' + item.path);
  }
  return { ok: problems.length === 0, problems, files: manifest.files?.length ?? 0, entries: entries.size };
}

/* --------------------------------- main ---------------------------------- */

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.check) {
    const result = verifyCurrent();
    if (!result.ok) {
      for (const problem of result.problems) console.error('pack check: ' + problem);
      process.exitCode = 1;
      return;
    }
    console.log(`pack ok: ${result.files} manifest files, ${result.entries} tar entries, sidecars synced`);
    return;
  }
  const before = readManifest();
  const beforeByPath = new Map((before.files ?? []).map((f) => [f.path, f]));
  let stagingDir;
  let tempDir = null;
  if (opts.staging) {
    stagingDir = opts.staging;
    if (!fs.existsSync(stagingDir) || !fs.statSync(stagingDir).isDirectory()) throw new Error('staging 目录不存在：' + stagingDir);
  } else {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'drvport-repack-'));
    stagingDir = path.join(tempDir, 'tree');
    fs.mkdirSync(stagingDir, { recursive: true });
    extractTo(readTarGzEntries(PACK), stagingDir);
  }
  try {
    if (!opts.noOverlay && fs.existsSync(opts.overlay)) copyTree(opts.overlay, stagingDir);
    syncSidecars(stagingDir, before);
    const files = snapshot(stagingDir, before);
    const overlaySet = new Set(files.map((f) => f.path));
    // Never silently drop a file from the signed manifest.
    for (const old of before.files ?? []) {
      if (!overlaySet.has(old.path)) throw new Error('staging 缺少 manifest 原有文件：' + old.path);
    }
    const manifest = {
      ...before,
      files: files.map((f) => {
        return { path: f.path, sha256: f.sha256, bytes: f.bytes, mode: f.mode };
      }),
    };
    const changed = files.filter((f) => beforeByPath.get(f.path)?.sha256 !== f.sha256);
    const added = files.filter((f) => !beforeByPath.has(f.path));
    fs.writeFileSync(MANIFEST, JSON.stringify(manifest, null, 2) + '\n');
    fs.writeFileSync(PACK, buildTarGz(files));
    console.log(`repacked: ${files.length} files (${changed.length} changed, ${added.length} added)`);
    for (const f of changed) console.log(`  changed ${f.path}  ${f.sha256.slice(0, 12)}…  ${f.bytes} bytes`);
    for (const f of added) console.log(`  added   ${f.path}  ${f.sha256.slice(0, 12)}…  ${f.bytes} bytes`);
    const check = verifyCurrent();
    if (!check.ok) {
      for (const problem of check.problems) console.error('pack check: ' + problem);
      process.exitCode = 1;
    } else {
      console.log(`pack ok: ${check.files} manifest files, ${check.entries} tar entries, sidecars synced`);
    }
  } finally {
    if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

main();
