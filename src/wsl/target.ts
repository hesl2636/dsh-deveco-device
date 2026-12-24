/**
 * Three-tier WSL target resolver & persistent binding store for Windows-to-WSL
 * execution bridging of the 23-step `drvport` pipeline.
 *
 * Resolution priority on Windows (`process.platform === 'win32'`):
 * 1. UNC WSL workspace path (`\\wsl.localhost\<distro>\...` or `\\wsl$\<distro>\...`)
 * 2. Persisted workspace binding (`~/.dsh/deveco-device/wsl-bindings.json`) or plugin config (`wslDistro`/`wslWorkdir`)
 * 3. Auto-detected default WSL distro (`wsl.exe -l -v`) with ext4 workdir `~/dsh-drvport/<workspaceName>`
 *
 * On Linux / native WSL, always resolves to `{ mode: 'local', linuxWorkdir }`.
 */
import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getActiveConfig } from '../config.js';
import { expandHome } from '../core/runtime-paths.js';

export interface WslDistroInfo {
  name: string;
  state: string;
  version: number;
  isDefault: boolean;
}

export interface WslBinding {
  distro: string;
  linuxWorkdir: string;
  updatedAt: string;
}

export type DrvportExecutionTarget =
  | {
      mode: 'local';
      linuxWorkdir: string;
      hostWorkspaceDir: string;
      source: 'local';
    }
  | {
      mode: 'wsl';
      distro: string;
      linuxWorkdir: string;
      uncPath: string;
      hostWorkspaceDir: string;
      source: 'unc-workspace' | 'binding' | 'config' | 'auto-default';
    };

const IGNORED_WSL_DISTROS = new Set(['docker-desktop', 'docker-desktop-data']);
const homeDirCache = new Map<string, string>();
let distroCache: { at: number; items: WslDistroInfo[] } | null = null;
let distroInFlight: Promise<WslDistroInfo[]> | null = null;
const DISTRO_CACHE_TTL_MS = 60_000;

/**
 * Parse a Windows WSL UNC path (`\\wsl.localhost\<distro>\...` or `\\wsl$\<distro>\...`)
 * into `{ distro, linuxPath }`, or `null` if the path is not a WSL UNC path.
 */
export function parseWslUncPath(inputPath: string): { distro: string; linuxPath: string } | null {
  if (!inputPath) return null;
  const normalized = inputPath.trim().replace(/\//g, '\\');
  const match = /^\\\\(?:wsl\.localhost|wsl\$)\\([^\\]+)(?:\\(.*))?$/i.exec(normalized);
  if (!match) return null;
  const distro = match[1]?.trim();
  if (!distro) return null;
  const rest = (match[2] ?? '').replace(/\\+/g, '/').replace(/\/+$/, '');
  const linuxPath = rest ? `/${rest}` : '/';
  return { distro, linuxPath };
}

/**
 * Convert a WSL distro + absolute Linux path into its Windows UNC path.
 */
export function toWslUncPath(distro: string, linuxPath: string): string {
  const clean = linuxPath.replace(/^\/+/, '').replace(/\//g, '\\');
  return clean ? `\\\\wsl.localhost\\${distro}\\${clean}` : `\\\\wsl.localhost\\${distro}`;
}

/**
 * Decode `wsl.exe` stdout which on Windows is often UTF-16LE (with or without BOM).
 */
export function decodeWslOutput(buf: Buffer): string {
  if (buf.length === 0) return '';
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    return buf.subarray(2).toString('utf16le');
  }
  // Heuristic: many NUL bytes at odd indices indicates UTF-16LE
  let nulCount = 0;
  const sample = Math.min(buf.length, 64);
  for (let i = 1; i < sample; i += 2) {
    if (buf[i] === 0) nulCount++;
  }
  if (sample >= 4 && nulCount >= sample / 4) {
    return buf.toString('utf16le');
  }
  return buf.toString('utf8');
}

function parseWslDistroListOutput(raw: Buffer): WslDistroInfo[] {
  const text = decodeWslOutput(raw);
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.replace(/\0/g, '').trimEnd())
    .filter((l) => l.trim().length > 0);

  const items: WslDistroInfo[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    // Skip header line ("NAME STATE VERSION")
    if (i === 0 && /NAME/i.test(line) && /STATE/i.test(line)) continue;
    const isDefault = /^\s*\*/.test(line);
    const cleaned = line.replace(/^\s*\*?\s*/, '');
    const parts = cleaned.split(/\s{2,}/).filter(Boolean);
    if (parts.length < 2) continue;
    const name = parts[0].trim();
    const state = parts[1].trim();
    const version = Number.parseInt(parts[2] ?? '2', 10) || 2;
    if (!name) continue;
    items.push({ name, state, version, isDefault });
  }
  return items;
}

/**
 * Enumerate installed WSL distributions asynchronously via `wsl.exe -l -v`
 * without blocking the Node.js event loop. Deduplicates concurrent in-flight probes.
 */
export async function listWslDistrosAsync(options?: { bypassCache?: boolean }): Promise<WslDistroInfo[]> {
  if (process.platform !== 'win32') return [];
  if (!options?.bypassCache && distroCache && Date.now() - distroCache.at < DISTRO_CACHE_TTL_MS) {
    return distroCache.items;
  }
  if (!options?.bypassCache && distroInFlight) {
    return distroInFlight;
  }

  const probe = new Promise<WslDistroInfo[]>((resolve) => {
    execFile(
      'wsl.exe',
      ['-l', '-v'],
      {
        windowsHide: true,
        timeout: 8_000,
        encoding: 'buffer',
      },
      (err, stdout) => {
        if (err || !stdout) {
          resolve(distroCache?.items ?? []);
          return;
        }
        const items = parseWslDistroListOutput(Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout));
        distroCache = { at: Date.now(), items };
        resolve(items);
      },
    );
  }).finally(() => {
    if (distroInFlight === probe) {
      distroInFlight = null;
    }
  });

  if (!options?.bypassCache) {
    distroInFlight = probe;
  }
  return probe;
}

/**
 * Enumerate installed WSL distributions synchronously via `wsl.exe -l -v`.
 * Prefer `listWslDistrosAsync` in async paths (panel snapshot, slash commands, tools).
 */
export function listWslDistros(options?: { bypassCache?: boolean }): WslDistroInfo[] {
  if (process.platform !== 'win32') return [];
  if (!options?.bypassCache && distroCache && Date.now() - distroCache.at < DISTRO_CACHE_TTL_MS) {
    return distroCache.items;
  }

  try {
    const raw = execFileSync('wsl.exe', ['-l', '-v'], {
      windowsHide: true,
      timeout: 8_000,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const items = parseWslDistroListOutput(raw);
    distroCache = { at: Date.now(), items };
    return items;
  } catch {
    return [];
  }
}

/**
 * Pick the best usable Linux WSL distro (skipping docker-desktop utility distros).
 */
export function pickDefaultWslDistro(distros?: WslDistroInfo[]): string | null {
  const list = distros ?? listWslDistros();
  const usable = list.filter((d) => !IGNORED_WSL_DISTROS.has(d.name.toLowerCase()));
  if (usable.length === 0) return null;
  const def = usable.find((d) => d.isDefault);
  if (def) return def.name;
  const ubuntu = usable.find((d) => /ubuntu/i.test(d.name));
  return ubuntu?.name ?? usable[0].name;
}

/**
 * Resolve `$HOME` inside a WSL distro (cached per distro).
 */
export function resolveWslHomeDir(distro: string): string {
  const cached = homeDirCache.get(distro);
  if (cached) return cached;
  try {
    const out = execFileSync('wsl.exe', ['-d', distro, '--', 'sh', '-lc', 'printf %s "$HOME"'], {
      windowsHide: true,
      timeout: 8_000,
      stdio: ['ignore', 'pipe', 'pipe'],
      encoding: 'utf8',
    }).trim();
    if (out.startsWith('/')) {
      homeDirCache.set(distro, out);
      return out;
    }
  } catch {
    // Fallback below
  }
  return '/root';
}

/**
 * Expand a Linux path that starts with `~` or `~/` inside the specified WSL distro.
 */
export function expandWslPath(distro: string, linuxPath: string): string {
  const trimmed = linuxPath.trim().replace(/\\/g, '/');
  if (trimmed === '~') return resolveWslHomeDir(distro);
  if (trimmed.startsWith('~/')) {
    return `${resolveWslHomeDir(distro).replace(/\/+$/, '')}/${trimmed.slice(2)}`;
  }
  if (!trimmed.startsWith('/')) {
    return `${resolveWslHomeDir(distro).replace(/\/+$/, '')}/${trimmed}`;
  }
  return trimmed.replace(/\/+$/, '') || '/';
}

function getBindingsFilePath(): string {
  const dshHome = process.env.DSH_HOME?.trim();
  const base = dshHome
    ? path.join(path.resolve(expandHome(dshHome)), 'deveco-device')
    : path.join(os.homedir(), '.dsh', 'deveco-device');
  return path.join(base, 'wsl-bindings.json');
}

function normalizeBindingKey(workspaceDir: string): string {
  if (workspaceDir === '*') return '*';
  const resolved = path.resolve(workspaceDir);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

export function loadWslBindings(): Record<string, WslBinding> {
  const file = getBindingsFilePath();
  if (!fs.existsSync(file)) return {};
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, WslBinding>;
    }
  } catch {
    // ignore corrupted bindings file
  }
  return {};
}

export function saveWslBinding(workspaceDir: string, distro: string, linuxWorkdir: string): WslBinding {
  const file = getBindingsFilePath();
  const all = loadWslBindings();
  const expanded = expandWslPath(distro, linuxWorkdir);
  const entry: WslBinding = {
    distro: distro.trim(),
    linuxWorkdir: expanded,
    updatedAt: new Date().toISOString(),
  };
  all[normalizeBindingKey(workspaceDir)] = entry;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(all, null, 2)}\n`, 'utf8');
  return entry;
}

export function clearWslBinding(workspaceDir: string): boolean {
  const file = getBindingsFilePath();
  const all = loadWslBindings();
  const key = normalizeBindingKey(workspaceDir);
  if (!(key in all)) return false;
  delete all[key];
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(all, null, 2)}\n`, 'utf8');
  return true;
}

function sanitizeWorkspaceSlug(workspaceDir: string): string {
  const base = path.basename(path.resolve(workspaceDir)) || 'workspace';
  const slug = base
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug || 'workspace';
}

/**
 * Resolve the effective execution target for `drvport` / `.hm2b` commands and hooks.
 */
export function resolveDrvportTarget(
  hostWorkspaceDir: string,
  options?: { forceLocal?: boolean; distroOverride?: string; linuxWorkdirOverride?: string },
): DrvportExecutionTarget {
  const resolvedHost = path.resolve(hostWorkspaceDir || process.cwd());
  const cfg = getActiveConfig();

  if (options?.forceLocal || process.platform !== 'win32' || cfg.enableWslBridge === false) {
    const rawOverride = options?.linuxWorkdirOverride?.trim();
    const useOverride = Boolean(
      rawOverride &&
        (process.platform !== 'win32'
          ? path.isAbsolute(rawOverride)
          : /^[a-zA-Z]:[\\/]/.test(rawOverride)),
    );
    const linuxWorkdir = useOverride ? path.resolve(rawOverride!) : resolvedHost;
    return {
      mode: 'local',
      linuxWorkdir,
      hostWorkspaceDir: resolvedHost,
      source: 'local',
    };
  }

  const distroOverride = options?.distroOverride?.trim() || undefined;
  const rawWorkdirOverride = options?.linuxWorkdirOverride?.trim() || undefined;

  const applyOverrides = (base: Extract<DrvportExecutionTarget, { mode: 'wsl' }>): DrvportExecutionTarget => {
    if (!distroOverride && !rawWorkdirOverride) return base;
    const distro = distroOverride ?? base.distro;
    const linuxWorkdir = rawWorkdirOverride
      ? expandWslPath(distro, rawWorkdirOverride)
      : base.linuxWorkdir;
    return {
      mode: 'wsl',
      distro,
      linuxWorkdir,
      uncPath: toWslUncPath(distro, linuxWorkdir),
      hostWorkspaceDir: resolvedHost,
      source: 'binding',
    };
  };

  // Tier 1: Workspace itself is a `\\wsl.localhost\<distro>\...` UNC path
  const unc = parseWslUncPath(hostWorkspaceDir);
  if (unc) {
    return applyOverrides({
      mode: 'wsl',
      distro: unc.distro,
      linuxWorkdir: unc.linuxPath,
      uncPath: toWslUncPath(unc.distro, unc.linuxPath),
      hostWorkspaceDir: resolvedHost,
      source: 'unc-workspace',
    });
  }

  // Tier 2a: Persisted binding for this workspace (or global `*` binding)
  const bindings = loadWslBindings();
  const bound = bindings[normalizeBindingKey(resolvedHost)] ?? bindings['*'];
  if (bound?.distro && bound?.linuxWorkdir) {
    const distro = distroOverride ?? bound.distro;
    const linuxWorkdir = expandWslPath(distro, rawWorkdirOverride ?? bound.linuxWorkdir);
    return {
      mode: 'wsl',
      distro,
      linuxWorkdir,
      uncPath: toWslUncPath(distro, linuxWorkdir),
      hostWorkspaceDir: resolvedHost,
      source: 'binding',
    };
  }

  // Tier 2b: Plugin config (`wslDistro` / `wslWorkdir`)
  const cfgDistro = cfg.wslDistro?.trim();
  const cfgWorkdir = cfg.wslWorkdir?.trim();
  if (cfgDistro || cfgWorkdir) {
    const distro = distroOverride ?? cfgDistro ?? pickDefaultWslDistro();
    if (distro) {
      const linuxWorkdir = expandWslPath(
        distro,
        rawWorkdirOverride ?? cfgWorkdir ?? `~/dsh-drvport/${sanitizeWorkspaceSlug(resolvedHost)}`,
      );
      return {
        mode: 'wsl',
        distro,
        linuxWorkdir,
        uncPath: toWslUncPath(distro, linuxWorkdir),
        hostWorkspaceDir: resolvedHost,
        source: distroOverride || rawWorkdirOverride ? 'binding' : 'config',
      };
    }
  }

  // Tier 0 fallback when no binding/config matched, but explicit distro override was provided
  if (distroOverride) {
    const linuxWorkdir = expandWslPath(
      distroOverride,
      rawWorkdirOverride ?? `~/dsh-drvport/${sanitizeWorkspaceSlug(resolvedHost)}`,
    );
    return {
      mode: 'wsl',
      distro: distroOverride,
      linuxWorkdir,
      uncPath: toWslUncPath(distroOverride, linuxWorkdir),
      hostWorkspaceDir: resolvedHost,
      source: 'binding',
    };
  }

  // Tier 3: Auto-detect default WSL distro and default to ext4 `~/dsh-drvport/<slug>`
  const autoDistro = pickDefaultWslDistro();
  if (autoDistro) {
    const linuxWorkdir = expandWslPath(
      autoDistro,
      rawWorkdirOverride ?? `~/dsh-drvport/${sanitizeWorkspaceSlug(resolvedHost)}`,
    );
    return {
      mode: 'wsl',
      distro: autoDistro,
      linuxWorkdir,
      uncPath: toWslUncPath(autoDistro, linuxWorkdir),
      hostWorkspaceDir: resolvedHost,
      source: rawWorkdirOverride ? 'binding' : 'auto-default',
    };
  }

  // No WSL installed on Windows machine — fall back cleanly to local mode
  return {
    mode: 'local',
    linuxWorkdir: resolvedHost,
    hostWorkspaceDir: resolvedHost,
    source: 'local',
  };
}
