/**
 * Zero-dependency POSIX USTAR (+ GNU LongLink 'L' / PAX 'x') `.tar.gz` reader.
 * Used to extract the verbatim `drvport/pack` archive without npm/pnpm stripping
 * nested `node_modules/` directories or Git altering line endings on Windows.
 */
import fs from 'node:fs';
import zlib from 'node:zlib';

export interface TarEntry {
  path: string;
  content: Buffer;
  mode: number;
}

function readCString(buf: Buffer, start: number, length: number): string {
  const slice = buf.subarray(start, start + length);
  const zeroIdx = slice.indexOf(0);
  const end = zeroIdx === -1 ? slice.length : zeroIdx;
  return slice.subarray(0, end).toString('utf8');
}

function readOctal(buf: Buffer, start: number, length: number): number {
  const raw = readCString(buf, start, length).trim();
  if (!raw) return 0;
  const parsed = Number.parseInt(raw, 8);
  return Number.isFinite(parsed) ? parsed : 0;
}

function isZeroBlock(buf: Buffer, offset: number): boolean {
  for (let i = 0; i < 512; i++) {
    if (buf[offset + i] !== 0) return false;
  }
  return true;
}

function normalizeTarPath(raw: string): string {
  return raw.replace(/\\/g, '/').replace(/^(?:\.\/)+/, '').replace(/^\/+/, '');
}

function parsePaxHeaders(buf: Buffer): Record<string, string> {
  const result: Record<string, string> = {};
  const text = buf.toString('utf8');
  let pos = 0;
  while (pos < text.length) {
    const space = text.indexOf(' ', pos);
    if (space === -1) break;
    const len = Number.parseInt(text.slice(pos, space), 10);
    if (!Number.isFinite(len) || len <= 0) break;
    const record = text.slice(space + 1, pos + len);
    const eq = record.indexOf('=');
    if (eq !== -1) {
      const key = record.slice(0, eq);
      const val = record.slice(eq + 1).replace(/\n$/, '');
      result[key] = val;
    }
    pos += len;
  }
  return result;
}

/**
 * Read all regular file entries from a `.tar.gz` archive into a path-keyed map.
 */
export function readTarGzEntries(archivePath: string): Map<string, TarEntry> {
  const compressed = fs.readFileSync(archivePath);
  const tar = zlib.gunzipSync(compressed);
  const entries = new Map<string, TarEntry>();

  let offset = 0;
  let nextLongName: string | null = null;
  let paxOverrides: Record<string, string> | null = null;

  while (offset + 512 <= tar.length) {
    if (isZeroBlock(tar, offset)) {
      break;
    }

    const name = readCString(tar, offset, 100);
    const mode = readOctal(tar, offset + 100, 8);
    const size = readOctal(tar, offset + 124, 12);
    const typeFlag = String.fromCharCode(tar[offset + 156] || 0);
    const prefix = readCString(tar, offset + 345, 155);

    const dataStart = offset + 512;
    const dataEnd = dataStart + size;
    if (dataEnd > tar.length) {
      throw new Error(`Truncated tar archive at offset ${offset} (${name})`);
    }
    const content = Buffer.from(tar.subarray(dataStart, dataEnd));
    const paddedSize = Math.ceil(size / 512) * 512;
    offset = dataStart + paddedSize;

    if (typeFlag === 'L') {
      const zeroIdx = content.indexOf(0);
      nextLongName = (zeroIdx === -1 ? content : content.subarray(0, zeroIdx)).toString('utf8');
      continue;
    }

    if (typeFlag === 'x') {
      paxOverrides = parsePaxHeaders(content);
      continue;
    }

    if (typeFlag === 'g') {
      // Global PAX headers ignored for file extraction
      continue;
    }

    const fullPath = normalizeTarPath(
      paxOverrides?.path ?? nextLongName ?? (prefix ? `${prefix}/${name}` : name),
    );
    nextLongName = null;
    paxOverrides = null;

    // Regular file: '0' or '\0'
    if ((typeFlag === '0' || typeFlag === '\0') && fullPath) {
      entries.set(fullPath, { path: fullPath, content, mode });
    }
  }

  return entries;
}
