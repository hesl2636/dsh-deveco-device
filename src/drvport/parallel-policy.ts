import path from 'node:path';
import { parseWslUncPath, type DrvportExecutionTarget } from '../wsl/target.js';
import type { ParallelWorkerMode } from '../panel/types.js';

const PROTECTED_PATH_PREFIXES = ['.hm2b', '.drvport/evidence', 'workflows', '.git'];
const READ_TOOLS = new Set([
  'read', 'read_file', 'readfile', 'view_file', 'list', 'list_dir', 'glob', 'grep',
  'search', 'skill', 'load_skill', 'structured_output',
]);
const READ_OPS = new Set(['read', 'list', 'glob', 'grep']);

export function scopeKey(value: string, target?: DrvportExecutionTarget): string {
  const caseInsensitive = target?.mode === 'wsl'
    ? /^\/mnt\/[a-z](?:\/|$)/i.test(target.linuxWorkdir)
    : process.platform === 'win32' || process.platform === 'darwin';
  return caseInsensitive ? value.toLowerCase() : value;
}

/**
 * Normalize a workspace-relative path to clean POSIX form (`a/b/c`).
 * Returns `null` if the path escapes the workspace (`..`) or is empty.
 */
export function normalizeScopePath(raw: string, workspaceRoot?: string, distro?: string): string | null {
  let trimmed = raw.trim();
  if (!trimmed || raw !== trimmed || /[\x00-\x1f]/.test(raw)) return null;

  // Convert WSL UNC path (`\\wsl.localhost\<distro>\...`) to Linux path first
  const unc = parseWslUncPath(trimmed);
  if (unc) {
    if (!distro || unc.distro.toLowerCase() !== distro.toLowerCase()) return null;
    trimmed = unc.linuxPath;
  }

  let posix = trimmed.replace(/\\/g, '/');

  // If absolute path under workspaceRoot, convert to workspace-relative
  if (workspaceRoot) {
    const rootPosix = workspaceRoot.replace(/\\/g, '/').replace(/\/+$/, '');
    const lowerPosix = process.platform === 'win32' && !posix.startsWith('/') ? posix.toLowerCase() : posix;
    const lowerRoot = process.platform === 'win32' && !rootPosix.startsWith('/') ? rootPosix.toLowerCase() : rootPosix;
    if (lowerPosix === lowerRoot) {
      return null;
    }
    if (lowerPosix.startsWith(`${lowerRoot}/`)) {
      posix = posix.slice(rootPosix.length + 1);
    }
  }

  // Reject parent components before normalization and aliases expanded by the target OS.
  if (posix.startsWith('/') || posix.startsWith('~') || posix.includes(':') ||
      posix.split('/').some((part) => part === '..' || (part !== '.' && /[. ]$/.test(part)) ||
        /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))) {
    return null;
  }

  const normalized = path.posix.normalize(posix).replace(/^\.\//, '').replace(/\/+$/, '');
  if (!normalized || normalized.startsWith('~') || normalized === '.' || normalized === '..' || normalized.startsWith('../')) {
    return null;
  }
  return normalized;
}

export function isProtectedPath(relPosixPath: string): boolean {
  const clean = relPosixPath.toLowerCase().replace(/\/+$/, '');
  return PROTECTED_PATH_PREFIXES.some((prefix) => clean === prefix || clean.startsWith(`${prefix}/`));
}

export function pathsOverlap(a: string, b: string): boolean {
  const ca = a.replace(/\/+$/, '');
  const cb = b.replace(/\/+$/, '');
  return ca === cb || ca.startsWith(`${cb}/`) || cb.startsWith(`${ca}/`);
}

export function isPathAllowedByScopes(relPosixPath: string, scopes: string[]): boolean {
  const clean = relPosixPath.replace(/\/+$/, '');
  return scopes.some((scope) => {
    const s = scope.replace(/\/+$/, '');
    return clean === s || clean.startsWith(`${s}/`);
  });
}

export interface WorkerFilePolicy {
  target: DrvportExecutionTarget;
  mode: ParallelWorkerMode;
  writePaths: string[];
}

export type WorkerToolDecision =
  | { blocked: false; relativePath?: string }
  | { blocked: true; code: string; reason: string };

/** Only the file bridge has a fixed root and a single, verifiable mutation target. */
export function checkWorkerTool(worker: WorkerFilePolicy, tool: string, input: unknown): WorkerToolDecision {
  const name = tool.trim().toLowerCase();
  if (READ_TOOLS.has(name)) return { blocked: false };
  if (name !== 'oh_wsl_fs') {
    const shell = /bash|shell|exec|terminal|command|^(sh|cmd|pwsh|zsh)$/.test(name);
    return {
      blocked: true,
      code: shell ? 'PARALLEL_FORBIDDEN_SHELL' : 'PARALLEL_FORBIDDEN_TOOL',
      reason: '分片禁止直接执行 Shell、构建、安装、递归派发或其他未授权工具。请使用 oh_wsl_fs，其他操作交由主控。',
    };
  }
  const args = input && typeof input === 'object' ? input as Record<string, unknown> : {};
  if (args.distro !== undefined || typeof args.op !== 'string') {
    return { blocked: true, code: 'PARALLEL_INVALID_FS', reason: '必须指定文件操作，禁止覆盖分片的发行版。' };
  }
  if (READ_OPS.has(args.op)) return { blocked: false };
  if (worker.mode === 'readonly') {
    return { blocked: true, code: 'PARALLEL_READONLY_WRITE', reason: '只读分片禁止写入文件。' };
  }
  const raw = args.file_path ?? args.path;
  if ((args.op !== 'write' && args.op !== 'edit') || typeof raw !== 'string' ||
      (args.file_path !== undefined && args.path !== undefined)) {
    return { blocked: true, code: 'PARALLEL_UNKNOWN_WRITE_TARGET', reason: '仅允许 write/edit，并须提供唯一目标文件。' };
  }
  const { target } = worker;
  const rel = normalizeScopePath(raw, target.linuxWorkdir, target.mode === 'wsl' ? target.distro : undefined);
  if (!rel) return { blocked: true, code: 'PARALLEL_PATH_OUTSIDE_WORKSPACE', reason: '目标文件不在分片工作区内。' };
  if (isProtectedPath(rel)) {
    return { blocked: true, code: 'PARALLEL_PROTECTED_PATH', reason: '分片禁止修改受保护路径。' };
  }
  if (!isPathAllowedByScopes(scopeKey(rel, target), worker.writePaths.map(p => scopeKey(p, target)))) {
    return { blocked: true, code: 'PARALLEL_SCOPE_VIOLATION', reason: '写域越界，请将共享改动交由主控。' };
  }
  return { blocked: false, relativePath: rel };
}

/** Runs in the target Node process, where Linux links and Windows junctions are visible. */
export const WORKER_PATH_GUARD_SCRIPT = String.raw`
function checkRelativeFile(rel) {
  let current = root;
  for (const part of rel.split('/')) {
    if (!part || part === '.' || part === '..') throw new Error('Invalid worker path');
    current = path.join(current, part);
    const entry = fs.lstatSync(current, { throwIfNoEntry: false });
    if (!entry) break;
    if (entry.isSymbolicLink() || (!entry.isDirectory() && (!entry.isFile() || entry.nlink !== 1))) {
      throw new Error('Worker path contains a link or special file: ' + rel);
    }
  }
}
`;
