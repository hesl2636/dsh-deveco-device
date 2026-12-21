import fs from 'fs';
import { toContent, type V2ToolContext } from './shared/result';
import path from 'path';
import { execFileSync } from 'child_process';
import { rebuildCasesIndex } from '../core/case-search.js';
import { resolveBundledCasesDir } from '../core/runtime-paths.js';
import { resolveWorktree, resolveCasesRoot } from '../conductor/core/paths';
import { CASES_DIR, markPromotedDrafts, parseDraftRel, readDraftHeaderInfo, type DraftHeaderInfo } from '../conductor/core/drafts';
import { nodeLedgerPath } from '../conductor/core/persist';
import {
  deriveDocumentName,
  extractFrontmatter,
  normalizeMarkdown,
  sha256,
  validateDocument,
  type FeedbackOperation,
} from './shared/feedback-validation';

interface ResolvedOperation {
  operation: FeedbackOperation
  targetRel: string
  absPath: string
  content: string
  baselineContent: string | null
  baselineSha256: string | null
  resultSha256: string
}

export interface FeedbackToolArgs {
  mode: 'preview' | 'execute'
  operations: FeedbackOperation[]
  preview_id?: string
  user_confirmed?: boolean
}

export interface FeedbackRuntimeContext {
  worktree?: string
  directory?: string
}

export interface FeedbackToolResult {
  title: string
  output: string
  metadata: Record<string, unknown>
}

export const FEEDBACK_DESCRIPTION = `feedback 案例沉淀（preview→用户确认→execute）。

只允许写 cases/<chip>/issues/ 和 cases/<chip>/adaptation/，并刷新 cases/INDEX.md；禁止修改 rules/、skills/、templates/、草稿或其他目录。
- create: 按模板校验后新建 case 或 adaptation
- merge: 仅合并 cases/ 下已有同类型文档，content 必须是完整合并稿
- preview: 返回目标、校验、完整内容/diff、preview_id 和 merge 基线哈希，不落盘
- execute: 必须带 preview_id、保持操作未变化，并由命令层在真实用户确认后传 user_confirmed=true

case 必填：signature 非空，正文含症状/根因/修复/验证；根因最多 3 行。
adaptation 必填：chip/task，正文含路径基准/最终配置与代码；其余段落缺失不阻断。`;

export const FEEDBACK_INPUT_SCHEMA = {
  type: 'object',
  properties: {
    mode: {
      type: 'string',
      enum: ['preview', 'execute'],
      description: 'preview=校验并展示方案，不落盘；execute=确认后原子提交',
    },
    operations: {
      type: 'array',
      description: '待创建或合并的完整文档操作；同一批次目标路径不能重复',
      items: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: ['create', 'merge'],
            description: 'create=新建；merge=用完整合并稿替换 cases/ 下已有同类型文档',
          },
          kind: {
            type: 'string',
            enum: ['case', 'adaptation'],
            description: 'case=问题案例；adaptation=适配经验',
          },
          chip: {
            type: 'string',
            description: '目标芯片目录名，只允许字母、数字、下划线和连字符',
          },
          document_name: {
            type: 'string',
            description: '目标文件名（不带 .md）；省略时从 phase/task 或标题推导',
          },
          target_rel: {
            type: 'string',
            description: 'merge 必填：cases/<chip>/{issues|adaptation}/<name>.md；create 可省略或传预期路径',
          },
          content: {
            type: 'string',
            description: '按模板生成的最终完整 Markdown，不允许传追加片段',
          },
          expected_sha256: {
            type: 'string',
            description: 'merge 执行必填：preview 返回并确认的目标文件基线 SHA-256',
          },
          source_refs: {
            type: 'array',
            items: { type: 'string' },
            description: '反馈来源文件路径或内联输入标记，仅用于预览追溯',
          },
          match_reason: {
            type: 'string',
            description: '语义查重和处置理由，仅用于预览展示',
          },
        },
        required: ['action', 'kind', 'chip', 'content'],
        additionalProperties: false,
      },
    },
    preview_id: {
      type: 'string',
      description: 'execute 必填：preview 返回的内容与基线哈希凭证',
    },
    user_confirmed: {
      type: 'boolean',
      description: 'execute 必填：仅在实际展示 preview 并由用户确认后设为 true',
    },
  },
  required: ['mode', 'operations'],
  additionalProperties: false,
} as const;

export async function executeFeedback(
  args: FeedbackToolArgs,
  context: FeedbackRuntimeContext,
): Promise<FeedbackToolResult> {
  if (!args.operations.length) {
    return errorResult('operations 不能为空');
  }

  const worktree = resolveWorktree(context);
  const casesRoot = resolveCasesRoot(worktree);
  if (!fs.existsSync(path.join(casesRoot, 'templates'))) {
    return errorResult(
      `无法解析 cases 根目录：worktree=${worktree}, casesRoot=${casesRoot}`,
    );
  }
  if (args.mode !== 'preview' && args.mode !== 'execute') {
    return errorResult(`未知 mode: ${args.mode}`);
  }
  if (args.mode === 'execute' && args.user_confirmed !== true) {
    return errorResult('execute 拒绝：必须先展示 preview 并由用户确认（user_confirmed=true）');
  }

  let releaseLock: (() => void) | undefined;
  if (args.mode === 'execute') {
    try {
      releaseLock = acquireFeedbackLock(casesRoot);
    } catch (error: unknown) {
      return errorResult(errorMessage(error));
    }
  }

  try {
    let plans: ResolvedOperation[];
    try {
      plans = prepareOperations(casesRoot, args.operations);
    } catch (error: unknown) {
      return errorResult(errorMessage(error));
    }

    const previewId = buildPreviewId(plans);
    if (args.mode === 'preview') {
      return buildPreviewResult(previewId, plans, worktree);
    }

    if (!args.preview_id) {
      return errorResult('execute 拒绝：缺少 preview_id');
    }
    if (args.preview_id !== previewId) {
      return errorResult('execute 拒绝：preview 已过期或操作内容/目标基线发生变化，请重新生成 preview');
    }

    for (const plan of plans) {
      if (plan.operation.action !== 'merge') {
        continue;
      }
      const expected = plan.operation.expected_sha256?.toLowerCase();
      if (!expected) {
        return errorResult(`execute 拒绝：merge 目标 ${plan.targetRel} 缺少 expected_sha256`);
      }
      if (expected !== plan.baselineSha256) {
        return errorResult(`execute 拒绝：${plan.targetRel} 基线哈希不匹配，请重新生成 preview`);
      }
    }

    try {
      executeBatch(plans, casesRoot, worktree);
    } catch (error: unknown) {
      return errorResult(`批次写入失败，已尝试回滚: ${errorMessage(error)}`);
    }

    // 晋升成功回写来源草稿处置标记（已晋升 → 目标），三闸据此不再拦截；不删除来源草稿。
    // 事务一致性：文件已真实提交（executeBatch 成功），此处失败绝不能反向报工具失败——
    // 重试会撞 create 目标已存在。收敛为告警并在返回体标注 drafts_mark_failed
    const markErrors: string[] = [];
    for (const plan of plans) {
      try {
        markPromotedDrafts(worktree, plan.operation.source_refs, plan.targetRel);
      } catch (error: unknown) {
        markErrors.push(`${plan.targetRel}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }

    const lines = plans.map((plan) => {
      const verb = plan.operation.action === 'create' ? '新建' : '合并';
      return `- ${verb} ${plan.operation.kind}: ${plan.targetRel}（sha256: ${plan.resultSha256.slice(0, 12)}）`;
    });
    const indexCoverage = indexCoverageFor(casesRoot, plans);
    const indexLines = indexCoverage.map((entry) =>
      entry.inIndex
        ? `- ${entry.chip}: 已进入 INDEX 芯片矩阵`
        : `- ${entry.chip}: 未进入 INDEX 芯片矩阵（缺少 platforms/${entry.chip}.md）；signature/phase 直扫检索仍可用`,
    );
    const markNote = markErrors.length > 0
      ? `\n⚠ 文件已提交，但来源草稿处置标记回写失败（不影响已提交内容，三闸可能仍拦截这些草稿）：\n${markErrors.map((e) => `  - ${e}`).join('\n')}`
      : '';
    return {
      title: `feedback 已提交 ${plans.length} 项`,
      output: `已确认并原子写入 cases/：
${lines.join('\n')}
- 已刷新 cases/INDEX.md
${indexLines.join('\n')}${markNote}`,
      metadata: {
        mode: 'execute',
        success: true,
        preview_id: previewId,
        operations: plans.map(toMetadata),
        index_coverage: indexCoverage,
        drafts_mark_failed: markErrors.length > 0 ? markErrors : undefined,
      },
    };
  } finally {
    releaseLock?.();
  }
}

function prepareOperations(casesRoot: string, operations: FeedbackOperation[]): ResolvedOperation[] {
  const targets = new Set<string>();
  return operations.map((operation) => {
    if (!operation.content?.trim()) {
      throw new Error('operation.content 不能为空');
    }
    assertChip(operation.chip);
    const content = normalizeMarkdown(operation.content);
    const validation = validateDocument(operation, content);
    if (!validation.ok) {
      throw new Error(`${operation.kind}/${operation.chip} 模板校验失败：${validation.errors.join('；')}`);
    }

    const subdir = operation.kind === 'case' ? 'issues' : 'adaptation';
    const derivedName = deriveDocumentName(operation, frontmatterText(content), content);
    const computedRel = `cases/${operation.chip}/${subdir}/${derivedName}.md`;
    let targetRel: string;
    if (operation.action === 'merge') {
      if (!operation.target_rel) {
        throw new Error('merge 必须提供 target_rel');
      }
      targetRel = operation.target_rel;
    } else {
      targetRel = operation.target_rel || computedRel;
      if (targetRel !== computedRel) {
        throw new Error(`create 的 target_rel 与推导目标不一致: ${targetRel} != ${computedRel}`);
      }
    }

    const parsed = parseTargetRel(targetRel);
    if (parsed.chip !== operation.chip) {
      throw new Error(`目标路径 chip=${parsed.chip} 与 operation.chip=${operation.chip} 不一致`);
    }
    if (parsed.kind !== operation.kind) {
      throw new Error(`目标路径类型 ${parsed.kind} 与 operation.kind=${operation.kind} 不一致`);
    }
    if (targets.has(targetRel)) {
      throw new Error(`同一批次存在重复目标: ${targetRel}`);
    }
    targets.add(targetRel);

    const absPath = safeCasesPath(casesRoot, targetRel);
    let baselineContent = readExistingFile(absPath);
    if (baselineContent === null && operation.action === 'merge') {
      const bundledPath = safeCasesPath(resolveBundledCasesDir(), targetRel);
      baselineContent = readExistingFile(bundledPath);
    }
    if (operation.action === 'create' && baselineContent !== null) {
      throw new Error(`create 目标已存在: ${targetRel}`);
    }
    if (operation.action === 'merge' && baselineContent === null) {
      throw new Error(`merge 目标不存在: ${targetRel}`);
    }

    const baselineSha256 = baselineContent === null ? null : sha256(baselineContent);
    if (operation.expected_sha256 && operation.expected_sha256.toLowerCase() !== baselineSha256) {
      throw new Error(`${targetRel} 当前基线哈希与 expected_sha256 不一致`);
    }

    return {
      operation,
      targetRel,
      absPath,
      content,
      baselineContent,
      baselineSha256,
      resultSha256: sha256(content),
    };
  });
}

function frontmatterText(content: string): string {
  // 单一口径：复用 extractFrontmatter（只认文件头 ---），避免两处解析漂移
  return extractFrontmatter(content) ?? '';
}

function parseTargetRel(targetRel: string): { chip: string; kind: 'case' | 'adaptation'; name: string } {
  if (targetRel.includes('\\') || targetRel.startsWith('/') || targetRel.includes('\0')) {
    throw new Error(`非法目标路径: ${targetRel}`);
  }
  const match = targetRel.match(/^cases\/([A-Za-z0-9][A-Za-z0-9_-]*)\/(issues|adaptation)\/([A-Za-z0-9][A-Za-z0-9_-]{0,79})\.md$/);
  if (!match) {
    throw new Error(`目标路径不在允许范围: ${targetRel}`);
  }
  return {
    chip: match[1],
    kind: match[2] === 'issues' ? 'case' : 'adaptation',
    name: match[3],
  };
}

function assertChip(chip: string): void {
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(chip)) {
    throw new Error(`非法 chip: ${chip}`);
  }
  if (chip === '_generic' || chip === 'templates' || chip === 'scripts') {
    throw new Error(`chip 不能是保留目录: ${chip}`);
  }
}

function safeCasesPath(casesRoot: string, targetRel: string): string {
  const casesRootAbs = path.resolve(casesRoot);
  const relativeToCases = targetRel.replace(/^cases\//, '');
  const absPath = path.resolve(casesRootAbs, relativeToCases);
  if (absPath !== casesRootAbs && !absPath.startsWith(casesRootAbs + path.sep)) {
    throw new Error(`目标路径越界: ${targetRel}`);
  }

  const rootReal = fs.existsSync(casesRootAbs) ? fs.realpathSync(casesRootAbs) : casesRootAbs;
  let probe = path.dirname(absPath);
  while (!fs.existsSync(probe)) {
    const parent = path.dirname(probe);
    if (parent === probe) {
      break;
    }
    probe = parent;
  }
  const probeReal = fs.realpathSync(probe);
  if (probeReal !== rootReal && !probeReal.startsWith(rootReal + path.sep)) {
    throw new Error(`目标父目录通过符号链接越界: ${targetRel}`);
  }

  if (fs.existsSync(absPath)) {
    const stat = fs.lstatSync(absPath);
    if (!stat.isFile() || stat.isSymbolicLink()) {
      throw new Error(`目标必须是普通文件且不能是符号链接: ${targetRel}`);
    }
  }
  return absPath;
}

function readExistingFile(absPath: string): string | null {
  try {
    return fs.readFileSync(absPath, 'utf-8');
  } catch (error: unknown) {
    if ((error as { code?: string }).code === 'ENOENT') {
      return null;
    }
    throw error;
  }
}

function buildPreviewId(plans: ResolvedOperation[]): string {
  const fingerprint = {
    version: 1,
    operations: plans.map((plan) => ({
      action: plan.operation.action,
      kind: plan.operation.kind,
      chip: plan.operation.chip,
      target: plan.targetRel,
      baseline_sha256: plan.baselineSha256,
      result_sha256: plan.resultSha256,
      source_refs: plan.operation.source_refs ?? [],
      match_reason: plan.operation.match_reason ?? '',
    })),
  };
  return `fbp_${sha256(JSON.stringify(fingerprint))}`;
}

function buildPreviewResult(previewId: string, plans: ResolvedOperation[], worktree: string) {
  const warningsPerPlan = plans.map((plan) => draftWarningsFor(worktree, plan));
  const blocks = plans.map((plan, index) => {
    const lines = [
      `[${index + 1}] ${plan.operation.action.toUpperCase()} ${plan.operation.kind} | chip=${plan.operation.chip}`,
      `目标: ${plan.targetRel}`,
      '模板校验: PASS',
    ];
    if (plan.operation.source_refs?.length) {
      lines.push(`来源: ${plan.operation.source_refs.join(', ')}`);
    }
    if (plan.operation.match_reason) {
      lines.push(`处置依据: ${plan.operation.match_reason}`);
    }
    if (warningsPerPlan[index].length) {
      lines.push(...warningsPerPlan[index]);
    }
    if (plan.operation.action === 'merge') {
      lines.push(`基线 SHA-256: ${plan.baselineSha256}`, '', '── diff ──');
      lines.push(formatDiff(plan.baselineContent ?? '', plan.content));
    } else {
      lines.push('', '── 目标文件完整内容 ──', plan.content.trimEnd());
    }
    return lines.join('\n');
  });

  return {
    title: `feedback 预览 ${plans.length} 项`,
    output: `${blocks.join('\n\n')}

preview_id: ${previewId}

未写入任何文件。请将本预览展示给用户：
- 确认后以相同 operations 调用 execute，并传 user_confirmed=true；
- merge 的 expected_sha256 使用上面显示的基线 SHA-256；
- 修改任一内容、目标或匹配依据后必须重新 preview。`,
    metadata: {
      mode: 'preview',
      success: true,
      preview_id: previewId,
      operations: plans.map(toMetadata),
      draft_warnings: plans
        .map((plan, index) => ({ target_rel: plan.targetRel, warnings: warningsPerPlan[index] }))
        .filter((entry) => entry.warnings.length > 0),
    },
  };
}

/** 来源草稿状态警示（仅提示，不阻断、不静默改写）：
 *  provisional → 需用户明确确认「接受假说根因」或先 reconcileCase 回写；
 *  provisional 的 case 根因为结论式（无「待验证」）→ 提示退回修订；
 *  reconciled → 以草稿末尾「## 回写」段为准；
 *  台账 fix_applied 与草稿修复关键词重合度过低 → 提示核对 */
function draftWarningsFor(worktree: string, plan: ResolvedOperation): string[] {
  const warnings: string[] = [];
  const seen = new Set<string>();
  for (const ref of plan.operation.source_refs ?? []) {
    const rel = parseDraftRel(ref);
    if (!rel || seen.has(rel)) {
      continue;
    }
    seen.add(rel);
    const absPath = path.join(worktree, CASES_DIR, rel);
    const header = readDraftHeaderInfo(absPath);
    if (!header) {
      continue;
    }
    if (header.status === 'reconciled') {
      warnings.push(`⚠ 来源草稿 ${rel} 已 reconciled：实际修复与修正根因以草稿末尾「## 回写」段为准，请确认待写入正文已按回写段更新`);
      continue;
    }
    if (header.status !== 'provisional') {
      continue;
    }
    warnings.push(`⚠ 来源草稿 ${rel} 为 provisional（捕获于修复验证前）：根因/修复可能是假说，execute 前须获用户对「接受假说根因」的明确确认，或先 conductor_dispatch(action=reconcileCase) 回写实际修复后再沉淀`);
    if (plan.operation.kind === 'case') {
      const rootcause = sectionText(plan.content, '根因');
      if (rootcause && !rootcause.includes('待验证')) {
        warnings.push(`⚠ provisional 草稿 ${rel} 的根因段为结论式表述（无「待验证」字样），建议退回修订为「已证实/待验证」两段后再沉淀；本次不做静默改写`);
      }
    }
    const ledgerFixes = readLedgerFixApplied(worktree, header);
    if (header.status === 'provisional' && ledgerFixes.length === 0 && !header.task) {
      warnings.push(`⚠ 草稿 ${rel} 节点行缺 task 字段，无法定位节点台账，跳过 fix_applied 交叉核对`);
    }
    const draftText = readOptionalText(absPath);
    const draftFix = header.actualFix
      ?? (draftText !== null ? (sectionText(draftText, '修复（正确方案）') || sectionText(draftText, '修复')) : '');
    const overlaps = draftFix ? ledgerFixes.map((f) => keywordOverlap(f, draftFix)) : [];
    const valid = overlaps.filter((o): o is number => o !== null);
    if (valid.length > 0 && Math.max(...valid) < KEYWORD_OVERLAP_WARN_THRESHOLD) {
      warnings.push(`⚠ 草稿 ${rel} 的修复内容与台账 fix_applied（${ledgerFixes.length} 条）关键词重合度均低，请先核对两者是否描述同一修复`);
    }
  }
  return warnings;
}

/** 提取 Markdown 二级标题「## <title>」的正文（至下一个二级标题前），去除注释 */
function sectionText(text: string, title: string): string {
  let body: string | null = null;
  let current: string | null = null;
  for (const line of text.split('\n')) {
    const heading = line.match(/^##\s+(.+?)\s*$/);
    if (heading) {
      if (current === title && body !== null) {
        break;
      }
      current = heading[1].trim();
      if (current === title) {
        body = '';
      }
      continue;
    }
    if (current === title && body !== null) {
      body += `${line}\n`;
    }
  }
  if (body === null) {
    return '';
  }
  return body.replace(/<!--[\s\S]*?-->/g, '').trim();
}

/** 关键词集合 */
function keywordsOf(text: string): Set<string> {
  const tokens = new Set<string>();
  for (const t of text.toLowerCase().match(/[a-z0-9]{2,}/g) ?? []) {
    tokens.add(t);
  }
  for (const seg of text.match(/[\u4e00-\u9fff]{2,}/g) ?? []) {
    for (let i = 0; i + 2 <= seg.length; i++) {
      tokens.add(seg.slice(i, i + 2));
    }
  }
  return tokens;
}

/** 关键词重合度 */
function keywordOverlap(a: string, b: string): number | null {
  const ka = keywordsOf(a);
  const kb = keywordsOf(b);
  if (ka.size < 3 || kb.size < 3) {
    return null;
  }
  let inter = 0;
  for (const token of ka) {
    if (kb.has(token)) {
      inter++;
    }
  }
  return inter / Math.min(ka.size, kb.size);
}

/** 节点台账全部 fix_applied 行（单节点可含多条 upstream_debt 记录，任一条目重合即视为一致） */
function readLedgerFixApplied(worktree: string, header: DraftHeaderInfo): string[] {
  if (!header.runId || !header.nodeId || !header.task) {
    return [];
  }
  const ledgerPath = nodeLedgerPath(worktree, header.runId, header.nodeId, header.task);
  const text = readOptionalText(ledgerPath);
  if (text === null) {
    return [];
  }
  return (text.replace(/\r\n/g, '\n')).match(/^.*下游修复:[ \t]*(.+)$/gm)
    ?.map((line) => line.replace(/^.*下游修复:[ \t]*/, '').trim())
    .filter(Boolean) ?? [];
}

function readOptionalText(absPath: string): string | null {
  try {
    return fs.readFileSync(absPath, 'utf-8');
  } catch {
    return null;
  }
}

function toMetadata(plan: ResolvedOperation): Record<string, unknown> {
  return {
    action: plan.operation.action,
    kind: plan.operation.kind,
    chip: plan.operation.chip,
    target_rel: plan.targetRel,
    expected_sha256: plan.baselineSha256,
    result_sha256: plan.resultSha256,
    source_refs: plan.operation.source_refs ?? [],
    match_reason: plan.operation.match_reason ?? '',
  };
}

function formatDiff(before: string, after: string): string {
  if (before === after) {
    return '（合并稿与现有文件内容一致）';
  }
  const oldLines = before.replace(/\n$/, '').split('\n');
  const newLines = after.replace(/\n$/, '').split('\n');
  let prefix = 0;
  while (prefix < oldLines.length && prefix < newLines.length && oldLines[prefix] === newLines[prefix]) {
    prefix++;
  }
  let oldEnd = oldLines.length;
  let newEnd = newLines.length;
  while (oldEnd > prefix && newEnd > prefix && oldLines[oldEnd - 1] === newLines[newEnd - 1]) {
    oldEnd--;
    newEnd--;
  }

  const context = 3;
  const from = Math.max(0, prefix - context);
  const toOld = Math.min(oldLines.length, oldEnd + context);
  const toNew = Math.min(newLines.length, newEnd + context);
  const output: string[] = [`@@ 旧 ${from + 1}..${toOld} | 新 ${from + 1}..${toNew} @@`];
  for (let i = from; i < prefix; i++) {
    output.push(`  ${oldLines[i]}`);
  }
  for (let i = prefix; i < oldEnd; i++) {
    output.push(`- ${oldLines[i]}`);
  }
  for (let i = prefix; i < newEnd; i++) {
    output.push(`+ ${newLines[i]}`);
  }
  for (let i = 0; i < context; i++) {
    const oldLine = oldLines[oldEnd + i];
    const newLine = newLines[newEnd + i];
    if (oldLine !== undefined && oldLine === newLine) {
      output.push(`  ${oldLine}`);
    }
  }

  const maxLines = 180;
  if (output.length > maxLines) {
    const total = output.length - 1;
    output.splice(maxLines, output.length - maxLines, `... diff 已截断（共 ${total} 行），完整内容以 result_sha256 为准`);
  }
  return output.join('\n');
}

function executeBatch(
  plans: ResolvedOperation[],
  casesRoot: string,
  worktree: string,
): void {
  const indexAbs = path.join(casesRoot, 'INDEX.md');
  const indexBefore = readOptionalBuffer(indexAbs);
  const createdDirs: string[] = [];
  const tempPaths: Array<{ plan: ResolvedOperation; temp: string }> = [];
  const published: ResolvedOperation[] = [];

  try {
    for (const plan of plans) {
      safeCasesPath(casesRoot, plan.targetRel);
      createdDirs.push(...ensureDirectory(path.dirname(plan.absPath)));
      safeCasesPath(casesRoot, plan.targetRel);
      const current = readExistingFile(plan.absPath);
      if (plan.operation.action === 'create' && current !== null) {
        throw new Error(`目标在 preview 后出现: ${plan.targetRel}`);
      }
      if (plan.operation.action === 'merge') {
        if (current === null) {
          throw new Error(`目标在 preview 后消失: ${plan.targetRel}`);
        }
        if (sha256(current) !== plan.baselineSha256) {
          throw new Error(`目标在 preview 后发生变化: ${plan.targetRel}`);
        }
      }
      const temp = path.join(
        path.dirname(plan.absPath),
        `.${path.basename(plan.absPath)}.feedback-${process.pid}-${Date.now()}-${tempPaths.length}.tmp`,
      );
      fs.writeFileSync(temp, plan.content, { encoding: 'utf-8', flag: 'wx' });
      tempPaths.push({ plan, temp });
    }

    for (const { plan, temp } of tempPaths) {
      safeCasesPath(casesRoot, plan.targetRel);
      const current = readExistingFile(plan.absPath);
      if (plan.operation.action === 'create') {
        if (current !== null) {
          throw new Error(`目标在发布前出现: ${plan.targetRel}`);
        }
        try {
          fs.linkSync(temp, plan.absPath);
        } catch (error: unknown) {
          // 硬链接在部分文件系统不可用（SMB/Samba 网络盘、exFAT/FAT、部分 overlayfs 挂载）
          // → 降级为独占复制：COPYFILE_EXCL 保证目标已存在时报错，"不覆盖"语义与 linkSync 一致
          const code = (error as { code?: string }).code;
          if (code !== 'EPERM' && code !== 'EXDEV' && code !== 'EMLINK' && code !== 'ENOSYS' && code !== 'EOPNOTSUPP') {
            throw error;
          }
          fs.copyFileSync(temp, plan.absPath, fs.constants.COPYFILE_EXCL);
          // copyFile 非原子：进程中途被杀会留下截断的目标文件。校验字节数一致，
          // 不一致即回滚删除并报错——宁可本次 execute 失败，不留半成品案例被下游读取。
          if (fs.statSync(plan.absPath).size !== fs.statSync(temp).size) {
            try { fs.unlinkSync(plan.absPath); } catch { /* 回滚尽力而为 */ }
            throw new Error(`降级复制不完整（文件系统不支持硬链接），已回滚: ${plan.targetRel}`);
          }
        }
        published.push(plan);
        fs.unlinkSync(temp);
      } else {
        if (current === null) {
          throw new Error(`目标在发布前消失: ${plan.targetRel}`);
        }
        if (sha256(current) !== plan.baselineSha256) {
          throw new Error(`目标在发布前发生变化: ${plan.targetRel}`);
        }
        fs.renameSync(temp, plan.absPath);
        published.push(plan);
      }
    }

    refreshCasesIndex(casesRoot, worktree);
  } catch (error: unknown) {
    const rollbackErrors: string[] = [];
    for (const plan of published.reverse()) {
      try {
        const current = readExistingFile(plan.absPath);
        if (current === null) {
          rollbackErrors.push(`${plan.targetRel}: 回滚目标已不存在`);
          continue;
        }
        if (sha256(current) !== plan.resultSha256) {
          rollbackErrors.push(`${plan.targetRel}: 回滚目标已被外部修改，未覆盖`);
          continue;
        }
        if (plan.operation.action === 'create') {
          fs.unlinkSync(plan.absPath);
        } else if (plan.baselineContent !== null) {
          writeAtomic(plan.absPath, plan.baselineContent);
        }
      } catch (rollbackError: unknown) {
        rollbackErrors.push(`${plan.targetRel}: ${errorMessage(rollbackError)}`);
      }
    }
    try {
      if (indexBefore === null) {
        if (fs.existsSync(indexAbs)) {
          fs.unlinkSync(indexAbs);
        }
      } else {
        writeAtomicBuffer(indexAbs, indexBefore);
      }
    } catch (rollbackError: unknown) {
      rollbackErrors.push(`cases/INDEX.md: ${errorMessage(rollbackError)}`);
    }
    for (const dir of createdDirs.reverse()) {
      try {
        fs.rmdirSync(dir);
      } catch {
        // 非空目录不删除；回滚只清理本次新创建的目录。
      }
    }
    const rollback = rollbackErrors.length ? `；回滚异常: ${rollbackErrors.join('；')}` : '；目标文件和 INDEX 已回滚';
    throw new Error(`${errorMessage(error)}${rollback}`);
  } finally {
    for (const { temp } of tempPaths) {
      try {
        fs.unlinkSync(temp);
      } catch {
        // rename 成功后临时文件已不存在。
      }
    }
  }
}

function ensureDirectory(dir: string): string[] {
  const missing: string[] = [];
  let current = dir;
  while (!fs.existsSync(current)) {
    missing.unshift(current);
    const parent = path.dirname(current);
    if (parent === current) {
      break;
    }
    current = parent;
  }
  fs.mkdirSync(dir, { recursive: true });
  return missing;
}

function readOptionalBuffer(absPath: string): Buffer | null {
  try {
    return fs.readFileSync(absPath);
  } catch (error: unknown) {
    if ((error as { code?: string }).code === 'ENOENT') {
      return null;
    }
    throw error;
  }
}

function writeAtomic(absPath: string, content: string): void {
  writeAtomicBuffer(absPath, Buffer.from(content, 'utf-8'));
}

function writeAtomicBuffer(absPath: string, content: Buffer): void {
  const temp = path.join(
    path.dirname(absPath),
    `.${path.basename(absPath)}.feedback-restore-${process.pid}-${Date.now()}.tmp`,
  );
  fs.writeFileSync(temp, content, { flag: 'wx' });
  fs.renameSync(temp, absPath);
}

function refreshCasesIndex(casesRoot: string, _worktree: string): void {
  rebuildCasesIndex(casesRoot);
}

/** 锁超过该时长视为陈旧，允许走存活判定后强夺 */
const LOCK_STALE_MS = 10 * 60 * 1000;
/** 存活判定的硬上限：持有进程活着也不能无限占锁，超过此时长视为持有者异常挂起，允许强夺 */
const LOCK_STALE_HARD_CAP_MS = 30 * 60 * 1000;

/**
 * 草稿修复与台账 fix_applied 关键词重合度的告警阈值。
 * 语义：keywordOverlap 对中文按 2 字滑窗切分（专有名词易被切碎导致重合度偏低），
 * 0.2 是经验值——所有台账修复与草稿修复的重合度都低于它时，两者大概率不是同一处修复，提示人工核对。
 */
const KEYWORD_OVERLAP_WARN_THRESHOLD = 0.2;

/** 解析锁文件 token（`${pid}-${ts}-${rand}`）中的持有者 pid；解析失败返回 null */
function readLockHolder(lockPath: string): { pid: number } | null {
  try {
    const pid = Number.parseInt(fs.readFileSync(lockPath, 'utf-8').split('-')[0], 10);
    return Number.isFinite(pid) && pid > 0 ? { pid } : null;
  } catch {
    return null;
  }
}

/** 进程存活判定：kill(pid, 0) 不发信号只探测；ESRCH=不存在，EPERM=存在但无权限（仍算存活） */
function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error: unknown) {
    return (error as { code?: string }).code === 'EPERM';
  }
}

class LockBusyError extends Error {}

function acquireFeedbackLock(casesRoot: string): () => void {
  // 锁放 worktree 的 .conductor/.locks（而非全局 tmpdir）：语义限定在本工作区，
  // 多 worktree/多容器互不误伤；key 仍含 casesRoot 路径哈希，防同一 worktree 多个 cases 根混用
  const base = path.dirname(path.resolve(casesRoot));
  const lockDir = path.basename(base) === '.conductor'
    ? path.join(base, '.locks')
    : path.join(base, '.conductor', '.locks');
  fs.mkdirSync(lockDir, { recursive: true });
  const lockKey = sha256(path.resolve(casesRoot)).slice(0, 20);
  const lockPath = path.join(lockDir, `.dsh-deveco-feedback-${lockKey}.lock`);
  const token = `${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2) || '0'}`;

  const createLock = (): number => {
    const fd = fs.openSync(lockPath, 'wx', 0o600);
    try {
      fs.writeFileSync(fd, token, 'utf-8');
      return fd;
    } catch (error: unknown) {
      // 写入失败时必须关闭 fd，防泄漏
      try { fs.closeSync(fd); } catch { /* 已关闭 */ }
      throw error;
    }
  };

  let fd: number;
  try {
    fd = createLock();
  } catch (error: unknown) {
    if ((error as { code?: string }).code !== 'EEXIST') {
      throw error;
    }
    try {
      const age = Date.now() - fs.statSync(lockPath).mtimeMs;
      if (age < LOCK_STALE_MS) {
        throw new LockBusyError(`另一个 feedback execute 正在运行，锁文件: ${lockPath}`);
      }
      // 陈旧锁强夺前做存活判定：execute 长批次（多次 search.sh + 回滚 IO）可能超过 10 分钟，
      // 持有进程还活着就不能抢，否则并发双写 INDEX.md。进程已死亡（或超硬上限）才清理。
      const holder = readLockHolder(lockPath);
      if (holder !== null && isPidAlive(holder.pid) && age < LOCK_STALE_HARD_CAP_MS) {
        throw new LockBusyError(`feedback 锁持有进程仍存活（pid=${holder.pid}，已持有 ${Math.round(age / 60000)} 分钟），请等待其结束: ${lockPath}`);
      }
      // 原子强夺：rename 把陈旧锁整体搬走（并发竞争者的 rename 同步 ENOENT 失败），
      // 消除 unlink→create 窗口内后来者删掉本进程新锁导致的双持锁
      const stolen = `${lockPath}.${process.pid}-${Date.now()}.stale`;
      try {
        fs.renameSync(lockPath, stolen);
      } catch {
        throw new LockBusyError(`feedback 锁强夺竞争失败（陈旧锁已被其他进程接手）: ${lockPath}`);
      }
      try { fs.unlinkSync(stolen); } catch { /* 清理尽力而为 */ }
      fd = createLock();
    } catch (lockError: unknown) {
      if (lockError instanceof LockBusyError) {
        throw lockError;
      }
      throw new Error(`无法获取 feedback 写锁 ${lockPath}: ${errorMessage(lockError)}`);
    }
  }
  fs.closeSync(fd);

  return () => {
    try {
      if (fs.readFileSync(lockPath, 'utf-8') === token) {
        fs.unlinkSync(lockPath);
      }
    } catch {
      // 锁已释放或已被清理。
    }
  };
}

function indexCoverageFor(
  casesRoot: string,
  plans: ResolvedOperation[],
): Array<{ chip: string; inIndex: boolean }> {
  const index = fs.existsSync(path.join(casesRoot, 'INDEX.md'))
    ? fs.readFileSync(path.join(casesRoot, 'INDEX.md'), 'utf-8')
    : '';
  return [...new Set(plans.map((plan) => plan.operation.chip))].map((chip) => ({
    chip,
    inIndex: new RegExp(`^\\|\\s*\\[${chip.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\]`, 'm').test(index),
  }));
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function errorResult(message: string) {
  return {
    title: 'feedback 失败',
    output: message,
    metadata: { mode: 'error', success: false, error: message },
  };
}

/** V2 工具注册入口 */
export function createTool(location: string) {
  return {
    name: 'feedback',
    description: FEEDBACK_DESCRIPTION,
    input: FEEDBACK_INPUT_SCHEMA,
    async execute(args: FeedbackToolArgs, context: V2ToolContext) {
      const ctx: FeedbackRuntimeContext = { worktree: location, directory: location };
      return toContent(await executeFeedback(args, ctx));
    },
  };
}
