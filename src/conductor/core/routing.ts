/**
 * 代码检视 skill 索引：扫描 skills/ → review-skills.json
 *
 * skill-routing.json 已删除——skill 信息从模板 skill 字段继承到 DAG 节点（node.skill），
 * 消费方（codeAgentTaskPrompt / captureCase 等）直接从 node.skill 读，不查 routing 表。
 *
 * 本文件只保留 review-skills 的扫描逻辑，供 code-reviewer Agent 使用。
 */

import fs from 'fs';
import path from 'path';
import os from 'os';
import { CONDUCTOR_DIR } from './paths';
import { TEXT_ENCODING, SKILL_ENTRY_FILE } from './constants';
import { resolveBundledRulesDir, resolveBundledSkillsDir } from '../../core/runtime-paths.js';

// 路径

const ROUTING_DIR = 'routing';
const REVIEW_SKILLS_FILE = 'review-skills.json';
const SKILLS_SUBDIR = 'skills';
const RULES_DIR = 'rules';
const RULES_INDEX_FILE = 'INDEX.md';
const MARKDOWN_EXT = '.md';
const GLOBAL_DSH_DIR = '.dsh';
const EXTERNAL_SKILL_DIRS = ['.claude', '.agents'] as const;

const REVIEW_SKILLS_SCHEMA_VERSION = 2;
const JSON_INDENT = 2;

const EXCLUDE_REASON = {
  optOut: 'review: false',
  notRelevant: 'not_review_relevant',
} as const;
export type ExcludeReason = (typeof EXCLUDE_REASON)[keyof typeof EXCLUDE_REASON];

const FLAG_TRUE = 'true';
const FLAG_FALSE = 'false';

const SOURCE_PRIORITY = ['project', 'global', 'external'] as const;

function resolveReviewSkillsFile(worktree: string): string {
  return `${worktree}/${CONDUCTOR_DIR}/${ROUTING_DIR}/${REVIEW_SKILLS_FILE}`;
}

function resolveSkillSources(worktree: string): Array<{ dir: string; source: ReviewSkillEntry['source'] }> {
  const home = os.homedir();
  return [
    { dir: path.join(worktree, GLOBAL_DSH_DIR, SKILLS_SUBDIR), source: 'project' },
    { dir: resolveBundledSkillsDir(), source: 'project' },
    { dir: path.join(home, GLOBAL_DSH_DIR, SKILLS_SUBDIR), source: 'global' },
    ...EXTERNAL_SKILL_DIRS.map((dir) => ({ dir: path.join(home, dir, SKILLS_SUBDIR), source: 'external' as const })),
  ];
}

// 前置：frontmatter 解析

const RE_FRONTMATTER_FENCE = /^---\s*\n([\s\S]*?)\n---\s*(?:\n|$)/;
const RE_BLOCK_ITEM = /^\s+-\s+(.+)/;
const RE_KEY_VALUE = /^([a-zA-Z_][a-zA-Z0-9_]*):\s*(.*)$/;
const RE_INLINE_ARRAY = /^\[(.*)\]$/;
const RE_SURROUNDING_QUOTES = /^["']|["']$/g;

/**
 * 通用 frontmatter 解析（最小实现，不引 YAML 依赖）。
 * 支持 key:value、inline 数组 [a, b]、block 数组（- item）。
 * 仅解析首部 --- 围栏块。
 */
function parseFrontmatterText(text: string): Record<string, unknown> | null {
  const m = text.match(RE_FRONTMATTER_FENCE);
  if (!m) {
    return null;
  }
  const out: Record<string, unknown> = {};
  let curKey = '';
  for (const line of m[1].split('\n')) {
    const itemMatch = line.match(RE_BLOCK_ITEM);
    if (itemMatch && curKey) {
      const arr = (out[curKey] as unknown[] | undefined) ?? [];
      (arr as unknown[]).push(itemMatch[1].trim());
      out[curKey] = arr;
      continue;
    }
    const kv = line.match(RE_KEY_VALUE);
    if (!kv) {
      continue;
    }
    const k = kv[1], v = kv[2].trim();
    if (v === '') {
      out[k] = [];
      curKey = k;
    } else {
      const arrMatch = v.match(RE_INLINE_ARRAY);
      if (arrMatch) {
        out[k] = arrMatch[1].split(',').map((s) => s.trim().replace(RE_SURROUNDING_QUOTES, '')).filter(Boolean);
      } else {
        out[k] = v.replace(RE_SURROUNDING_QUOTES, '');
      }
      curKey = '';
    }
  }
  return out;
}

function parseFrontmatter(filePath: string): Record<string, unknown> | null {
  return parseFrontmatterText(fs.readFileSync(filePath, TEXT_ENCODING));
}

// 代码检视 skill 索引

  /** 代码检视 skill 条目 */
  export interface ReviewSkillEntry {
    /** skill 名（传给平台 skill 工具加载） */
    name: string
    /** 一句话描述 */
    description: string
    /** SKILL.md 绝对路径 */
    file: string
    /** 来源：project（.opencode/skills）/ global（~/.config/opencode/skills）/ external（~/.claude、~/.agents） */
    source: 'project' | 'global' | 'external'
    /** 收录层级：declared（frontmatter review:true，任意源）/ candidate（description 含检视关键词，任意源） */
    tier: 'declared' | 'candidate'
  }

  /** 被排除的 skill（不在 skills[] 中，记录原因供排查） */
  export interface ExcludedSkillEntry {
    /** skill 名 */
    name: string
    /** 排除原因：review: false（显式 opt-out + 遮蔽同名）/ not_review_relevant（description 无检视信号） */
    reason: ExcludeReason
    /** 来源（同 ReviewSkillEntry.source） */
    source: 'project' | 'global' | 'external'
  }

  /** 单次扫描结果 */
  export interface ReviewSkillsScanResult {
    skills: ReviewSkillEntry[]
    excluded: ExcludedSkillEntry[]
    warnings: string[]
  }

const REVIEW_SKILLS_SEMANTICS = [
  'skills[] 按 tier（declared 优先）+ source（project>global>external）排序。',
  'declared = frontmatter review:true 声明的检视 skill（任意源均收录）；',
  'candidate = description 含检视关键词的未标记 skill，任意源均可被自动发现，',
  '由 Agent 读 description 判断是否与当前检视任务相关。',
  '关键词匹配规则：中文词（检视/静态检查/静态代码/代码审查/代码规范/门禁规则）用子串包含；',
  '英文词（code review/static analysis/lint）用 \\b 词边界正则大小写不敏感匹配，',
  '防止 CLINT/flint 等误命中 lint。',
  'excluded[] = 被排除的 skill（reason: review: false（显式 opt-out + 遮蔽同名）',
  '/ not_review_relevant（description 无检视信号）），不参与检视。',
  '晋升途径：在其 frontmatter 加 review: true。',
].join('');

/**
 * 检视相关性关键词——未声明 review flag 时，作为自动发现 candidate 的依据。
 * 中文词：子串匹配（中文无词界，且语义专一，子串安全）。
 * 英文词：\b 词边界正则大小写不敏感匹配——防止 'lint' 命中 'CLINT'/'flint' 等子串误判。
 */
const REVIEW_KEYWORDS_CN = ['检视', '静态检查', '静态代码', '代码审查', '代码规范', '门禁规则'];
const REVIEW_KEYWORDS_EN = ['code review', 'static analysis', 'lint'];
/**
 * 模块级单例 RegExp 数组，所有 isReviewRelevant 调用共享。
 * 不变式：标志必须保持 i-only——禁止加 g/y。
 *   g/y 会使 lastIndex 变为有状态，.test() 在 some() 里跨调用相互踩踏 lastIndex，
 *   导致间歇性漏匹配且无报错（共享 regex + 多次 test 的静默竞态）。
 *   i-only 下 .test() 不读写 lastIndex，调用无副作用，共享安全。
 */
const REVIEW_KEYWORDS_EN_RE = REVIEW_KEYWORDS_EN.map(
  (kw) => new RegExp(`\\b${kw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i'),
);

/**
 * 判断 skill description 是否表明它是检视 skill。
 * 中文关键词：子串包含（中文无词界问题，语义专一）。
 * 英文关键词：\b 词边界正则大小写不敏感——'lint' 仅在词边界处命中，
 *   故 'CLINT mtime'/'flint' 等不再误判为检视相关。
 */
function isReviewRelevant(description: string): boolean {
  const lower = description.toLowerCase();
  if (REVIEW_KEYWORDS_CN.some((kw) => lower.includes(kw))) {
    return true;
  }
  return REVIEW_KEYWORDS_EN_RE.some((re) => re.test(lower));
}

/**
 * 扫描全部源（project > global > external），发现代码检视 skill。
 * declared（review:true，任意源）→ candidate（description 含检视关键词，任意源自动发现）。
 * review:false → excluded + 遮蔽同名（显式 opt-out，跨源遮蔽同名 skill）；
 * description 不含检视关键词 → excluded (not_review_relevant)。
 * 同名遮蔽只在检视 skill 之间生效：非检视 skill 不占用 seen，防 project 源同名项
 * 静默挤掉 global/external 源的检视 skill；被遮蔽的检视 skill 记入 warnings。
 */
function scanReviewSkills(worktree: string): ReviewSkillsScanResult {
  const sources = resolveSkillSources(worktree);

  const skills: ReviewSkillEntry[] = [];
  const excluded: ExcludedSkillEntry[] = [];
  const warnings: string[] = [];
  const seen = new Set<string>();

  for (const { dir, source } of sources) {
    if (!fs.existsSync(dir)) {
      continue;
    }
    let names: string[];
    try { names = fs.readdirSync(dir).sort(); } catch { continue; }
    for (const name of names) {
      const skillPath = `${dir}/${name}`;
      try { if (!fs.statSync(skillPath).isDirectory()) continue; } catch { continue; }
      const skillMd = `${skillPath}/${SKILL_ENTRY_FILE}`;
      if (!fs.existsSync(skillMd)) {
        continue;
      }

      const fm = parseFrontmatter(skillMd);
      const skillName = (fm?.name as string) ?? name;
      const description = (fm?.description as string) ?? '';
      // review 布尔归一化：字符串 trim + 小写（容忍 True/TRUE）；'review:'（空值）被解析成数组 → 视为未声明
      const rawFlag = fm?.review;
      const reviewFlag = typeof rawFlag === 'string' ? rawFlag.trim().toLowerCase() : undefined;
      if (rawFlag !== undefined && reviewFlag !== FLAG_TRUE && reviewFlag !== FLAG_FALSE) {
        warnings.push(`skill ${skillName}（${source}）的 frontmatter review 取值无法识别（${JSON.stringify(rawFlag)}），按未声明处理`);
      }

      const isDeclared = reviewFlag === FLAG_TRUE;
      const relevant = isReviewRelevant(description);

      // review: false → 退出 + 遮蔽同名 + 记入 excluded
      if (reviewFlag === FLAG_FALSE) {
        seen.add(skillName);
        excluded.push({ name: skillName, reason: EXCLUDE_REASON.optOut, source });
        continue;
      }
      // 非检视 skill（未声明 review 且 description 无检视关键词）→ 排除，不占用 seen：
      // 否则 project 源的非检视同名 skill 会静默遮蔽 global/external 源的检视 skill
      if (!isDeclared && !relevant) {
        excluded.push({ name: skillName, reason: EXCLUDE_REASON.notRelevant, source });
        continue;
      }
      // 同名去重（仅检视 skill 之间）：被遮蔽的检视 skill 记入 warnings，防静默漏收
      if (seen.has(skillName)) {
        warnings.push(`检视 skill 同名被遮蔽: ${skillName}（${source}），先前源已收录同名项，本项跳过收录`);
        continue;
      }
      seen.add(skillName);

      // declared: review:true → 跳过排除集，直接收录
      if (isDeclared) {
        skills.push({ name: skillName, description, file: skillMd, source, tier: 'declared' });
        continue;
      }
      // candidate 自动发现：description 表明是检视 skill → 收录
      skills.push({ name: skillName, description, file: skillMd, source, tier: 'candidate' });
    }
  }

  // 排序：declared 在前 → source（project>global>external）→ name
  const rank = (source: ReviewSkillEntry['source']): number => SOURCE_PRIORITY.indexOf(source);
  skills.sort((a, b) => {
    if (a.tier !== b.tier) {
      return a.tier === 'declared' ? -1 : 1;
    }
    if (a.source !== b.source) {
      return rank(a.source) - rank(b.source);
    }
    return a.name.localeCompare(b.name);
  });

  return { skills, excluded, warnings };
}

/** 写 review-skills 缓存 */
function saveReviewSkillsRouting(worktree: string, skills: ReviewSkillEntry[], excluded: ExcludedSkillEntry[], warnings: string[]): string {
  const file = resolveReviewSkillsFile(worktree);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(
    file,
    JSON.stringify({ version: REVIEW_SKILLS_SCHEMA_VERSION, scanned_at: new Date().toISOString(), semantics: REVIEW_SKILLS_SEMANTICS, skills, excluded, warnings }, null, JSON_INDENT),
    TEXT_ENCODING,
  );
  return file;
}

/**
 * 确保 review-skills 缓存可用：存在且非空 → 直接返回；缺失/损坏 → 自动 scanAll 重建。
 * 调用方：conductor dispatch 入口（缓存缺失时兜底）、/code-review 命令。
 */
export function ensureReviewSkillsScanned(worktree: string): {
  scanned: boolean
  indexes: string[]
} {
  if (hasValidReviewSkillsCache(worktree)) {
    return { scanned: false, indexes: [] };
  }
  const { indexes } = scanAll(worktree);
  return { scanned: true, indexes };
}

/**
 * review-skills.json 最小校验：存在 + 能 JSON 解析 + version===2 + skills 字段是数组 → true；否则 false。
 * version 必须参与校验：v1 缓存的 skills[] 元素结构（file_types/dimensions/scope）与 v2（tier/source）不同，
 * 只判数组会让旧 schema 缓存被当作有效，下游 tier 排序静默失效。
 */
function hasValidReviewSkillsCache(worktree: string): boolean {
  const file = resolveReviewSkillsFile(worktree);
  if (!fs.existsSync(file)) {
    return false;
  }
  try {
    const data = JSON.parse(fs.readFileSync(file, TEXT_ENCODING)) as { version?: unknown; skills?: unknown };
    return data.version === REVIEW_SKILLS_SCHEMA_VERSION && Array.isArray(data.skills);
  } catch {
    return false;
  }
}

// INDEX.md 生成

const MESSAGES = {
  noSummary: '（无概述）',
  noSectionHeadings: '（无段落标题）',
  sectionCount: (count: number): string => `（${count} 个段落）`,
  rulesIndexTitle: '# Rules 索引\n\n',
  rulesIndexIntro: '> 规则索引。列出规则文件及其段落标题，供 code-agent L2 改文件前定向加载；feedback 命令对 rules/ 只输出修改建议，不直接写入。\n\n',
  rulesIndexNav: '## 导航\n\n',
};

const RE_HEADING_H2_H3 = /^(#{2,3})\s+(.+)/;
const RE_HEADING_H1 = /^#\s+(.+)/;
const RE_BLOCKQUOTE_LINE = /^>\s*(.+)/;

/** 一次性提取 H2/H3 标题 + 文档概述（H1 或首个 blockquote），避免重复 I/O */
function extractHeadingsAndSummary(filePath: string): { headings: string[]; summary: string } {
  const text = fs.readFileSync(filePath, TEXT_ENCODING);
  const headings: string[] = [];
  let h1 = '';
  let summary = '';
  for (const line of text.split('\n')) {
    const hMatch = line.match(RE_HEADING_H2_H3);
    if (hMatch) {
      headings.push(hMatch[2].trim());
    }
    if (!h1) {
      const m = line.match(RE_HEADING_H1);
      if (m) {
        h1 = m[1].trim();
      }
    }
    if (!summary) {
      const m = line.match(RE_BLOCKQUOTE_LINE);
      if (m && m[1].trim()) {
        summary = m[1].trim();
      }
    }
  }
  return { headings, summary: summary || h1 || MESSAGES.noSummary };
}

const RE_ANCHOR_STRIP = /[^\w\s-]/g;

function slugifyHeading(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(RE_ANCHOR_STRIP, '')
    .replace(/\s+/g, '-');
}

export function generateRulesIndex(_worktree: string): string | null {
  const rulesDir = resolveBundledRulesDir();
  if (!fs.existsSync(rulesDir)) {
    return null;
  }

  const files = fs.readdirSync(rulesDir).filter((f) => f.endsWith(MARKDOWN_EXT) && f !== RULES_INDEX_FILE).sort();
  if (files.length === 0) {
    return null;
  }

  const entries: Array<{ file: string; headings: string[]; summary: string }> = [];
  for (const file of files) {
    const { headings, summary } = extractHeadingsAndSummary(`${rulesDir}/${file}`);
    entries.push({ file, headings, summary });
  }

  let content = MESSAGES.rulesIndexTitle;
  content += MESSAGES.rulesIndexIntro;

  content += MESSAGES.rulesIndexNav;
  for (const e of entries) {
    content += `- [${e.file}](#${slugifyHeading(e.file)}) — ${e.summary}${MESSAGES.sectionCount(e.headings.length)}\n`;
  }
  content += '\n';

  for (const e of entries) {
    content += `## ${e.file}\n`;
    if (e.headings.length > 0) {
      for (const h of e.headings) {
        content += `- ${h}\n`;
      }
    } else {
      content += `- ${MESSAGES.noSectionHeadings}\n`;
    }
    content += '\n';
  }

  const indexPath = `${rulesDir}/${RULES_INDEX_FILE}`;
  fs.writeFileSync(indexPath, content, TEXT_ENCODING);
  return indexPath;
}

// 完整扫描（review-skills + rules INDEX）

export function scanAll(worktree: string): { indexes: string[]; excluded: number; warnings: string[] } {
  const { skills, excluded, warnings } = scanReviewSkills(worktree);
  const file = saveReviewSkillsRouting(worktree, skills, excluded, warnings);
  return { indexes: [file], excluded: excluded.length, warnings };
}
