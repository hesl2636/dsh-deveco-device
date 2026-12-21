/**
 * 案例库检索工具级入口（DSH 原生双层纯 TypeScript 实现，跨 Windows/WSL/Linux）。
 *
 * 合并检索用户持久化层（~/.dsh/deveco-device/cases 或 config.casesDir）+ 插件内置只读基线，
 * 保持与原版一致的 [SIG] 命中格式与 verified_on 优先级排序。
 */
import { searchCasesBySignature } from '../../core/case-search.js';

export interface CaseHit {
  /** 库内相对路径（cases/<chip>/issues/<name>.md） */
  file: string;
  /** frontmatter verified_on —— R₀ 判据 */
  verifiedOn: string;
  /** 命中行（signature 原文） */
  lines: string[];
}

export interface CaseLookupResult {
  /** false = 无可用案例库或查询为空 */
  ran: boolean;
  /** [SIG] 命中（短语优先，verified_on 含目标芯片优先，用户层优先于内置基线） */
  hits: CaseHit[];
  raw: string;
}

export async function lookupCases(
  worktree: string,
  chip: string | undefined,
  signature: string,
): Promise<CaseLookupResult> {
  const res = searchCasesBySignature(signature, { worktree, chip });
  return {
    ran: res.ran,
    hits: res.hits.map((h) => ({
      file: h.file,
      verifiedOn: h.verifiedOn,
      lines: h.lines,
    })),
    raw: res.raw,
  };
}

/** 命中摘要（注入 prompt / 工具返回值） */
export function formatCaseHits(hits: CaseHit[], max = 3): string {
  return hits
    .slice(0, max)
    .map((h) => `  [SIG] ${h.file}（verified_on: ${h.verifiedOn}）${h.lines[0] ? `\n      ${h.lines[0]}` : ''}`)
    .join('\n');
}
