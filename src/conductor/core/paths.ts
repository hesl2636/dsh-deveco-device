/**
 * 路径解析：统一的 worktree 与资产路径解析（DSH 原生实现，无需 .opencode 软链）。
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  resolveWorkspaceRoot,
  resolveWritableCasesRoot,
  resolveCaseSearchRoots,
  resolveBundledCasesDir,
} from '../../core/runtime-paths.js';

export type WorktreeContext = { worktree?: string; directory?: string };

export const CONDUCTOR_DIR = '.conductor';

/**
 * 案例草稿工作区根（相对 worktree）：drafts.ts 的草稿读写固定用此路径。
 */
export const CASES_DIR = `${CONDUCTOR_DIR}/cases`;

/**
 * 解析有效 worktree（OpenHarmony 源码树根）。
 * DSH 模式下直接由会话工作目录、插件配置或环境变量决定，不再向上寻找 .opencode/。
 */
export function resolveWorktreeStrict(context: WorktreeContext): string | null {
  const resolved = resolveWorkspaceRoot(context);
  return fs.existsSync(resolved) ? resolved : null;
}

/**
 * 解析有效 worktree（永远返回一个绝对路径）。
 */
export function resolveWorktree(context: WorktreeContext): string {
  return resolveWorkspaceRoot(context);
}

/**
 * 解析可写案例库根目录（/oh-feedback 沉淀目标）。
 * 默认指向用户持久化目录 ~/.dsh/deveco-device/cases（可通过 config.casesDir 或 DSH_DEVECO_CASES_DIR 覆写）。
 */
export function resolveCasesRoot(_worktree?: string): string {
  return resolveWritableCasesRoot();
}

/**
 * 解析只读案例库检索目录列表（按优先级：用户持久化层 > 工作区局部 cases/ > 插件内置基线）。
 */
export function resolveAllCasesRoots(worktree?: string): string[] {
  return resolveCaseSearchRoots(worktree);
}

/**
 * 在双层案例库中查找指定相对路径（如 `<chip>/platforms/<chip>.md`）的真实文件。
 */
export function findInCaseLayers(relPath: string, worktree?: string): string | null {
  for (const root of resolveCaseSearchRoots(worktree)) {
    const candidate = path.join(root, relPath);
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  const bundled = path.join(resolveBundledCasesDir(), relPath);
  return fs.existsSync(bundled) ? bundled : null;
}

/**
 * 把不可信标识净化为单层安全目录名（禁分隔符/上跳/隐藏前缀）。
 */
export function safePathSegment(raw: string, fallback: string): string {
  const cleaned = raw.trim()
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/\.{2,}/g, '_')
    .replace(/^\.+/, '');
  return cleaned === '' ? fallback : cleaned;
}
