import { createHash } from 'crypto';
import { formatDateTime } from '../../conductor/core/datetime';

export type FeedbackKind = 'case' | 'adaptation';
export type FeedbackAction = 'create' | 'merge';

export interface FeedbackOperation {
  action: FeedbackAction
  kind: FeedbackKind
  chip: string
  document_name?: string
  target_rel?: string
  content: string
  expected_sha256?: string
  source_refs?: string[]
  match_reason?: string
}

export interface DocumentValidation {
  ok: boolean
  errors: string[]
  documentName?: string
  phase?: string
  task?: string
}

const CASE_PHASES = new Set(['compile', 'runtime', 'flash', 'xts', 'common']);
const ADAPTATION_FILE_BY_TASK: Record<string, string> = {
  create_project: 'create_project',
  import_kernel: 'import_kernel',
  generate_linker_script: 'linker_script',
  generate_interrupt_vector: 'interrupt_vector',
  generate_kernel_init: 'kernel_init',
  adapt_driver: 'adapt_driver',
  validate_flash: 'validate_flash',
  xts_config: 'xts_config',
};

/** 稳定内容哈希（UTF-8） */
export function sha256(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex');
}

/** 统一 BOM、换行和末尾换行，避免同一内容在预览/执行时产生不同哈希。 */
export function normalizeMarkdown(content: string): string {
  const normalized = content.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  return normalized.endsWith('\n') ? normalized : `${normalized}\n`;
}

/** 提取文件头 frontmatter（仅认 `---` 文件头形式）。 */
export function extractFrontmatter(content: string): string | null {
  const text = content.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  // 单一口径：只认文件头 ---。```yaml 包裹形式若被接受，落盘后 frontmatter 以代码块形态存在，
  // search.sh 的 signature 扫描只认文件头 → --sig 检索静默漏召回。fenced 形式一律判缺，
  // 由 validateDocument 的"缺 frontmatter"错误显式暴露
  const direct = text.match(/^---\n([\s\S]*?)\n---(?:\n|$)/);
  return direct ? direct[1] : null;
}

function frontmatterScalar(frontmatter: string, key: string): string {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = frontmatter.match(new RegExp(`^${escaped}:[ \\t]*(.*)$`, 'm'));
  if (!match) {
    return '';
  }
  return match[1].replace(/\s+#.*$/, '').trim().replace(/^['"]|['"]$/g, '');
}

function hasSignature(frontmatter: string): boolean {
  const lines = frontmatter.split('\n');
  const index = lines.findIndex((line) => /^signature:\s*/.test(line));
  if (index < 0) {
    return false;
  }
  const inline = lines[index].replace(/^signature:\s*/, '').trim();
  if (inline.startsWith('[')) {
    return /\[\s*(?:"[^"]+"|'[^']+'|[^\s\],][^\]]*)\s*\]/.test(inline);
  }
  if (inline && !inline.startsWith('#')) {
    return false;
  }
  for (let i = index + 1; i < lines.length; i++) {
    const line = lines[i];
    if (/^\S/.test(line)) {
      break;
    }
    if (/^\s+-\s+\S+/.test(line)) {
      return true;
    }
  }
  return false;
}

interface MarkdownSection {
  title: string
  body: string
}

function levelTwoSections(content: string): MarkdownSection[] {
  const sections: MarkdownSection[] = [];
  let current: MarkdownSection | null = null;
  for (const line of content.split('\n')) {
    const heading = line.match(/^##\s+(.+?)\s*$/);
    if (heading) {
      if (current) {
        sections.push(current);
      }
      current = { title: heading[1], body: '' };
      continue;
    }
    if (current) {
      current.body += `${line}\n`;
    }
  }
  if (current) {
    sections.push(current);
  }
  return sections;
}

function sectionBody(content: string, titles: string | readonly string[]): string | null {
  const accepted = typeof titles === 'string' ? [titles] : titles;
  const section = levelTwoSections(content).find((item) => accepted.includes(item.title.trim()));
  if (!section) {
    return null;
  }
  return section.body
    .replace(/<!--[\s\S]*?-->/g, '')
    .trim();
}

function textOutsideFencedCode(content: string): string {
  const lines: string[] = [];
  let fence: string | null = null;
  for (const line of content.split('\n')) {
    const marker = line.trim().match(/^(```+|~~~+)/)?.[1];
    if (marker) {
      if (fence === null) {
        fence = marker[0];
      } else if (marker[0] === fence) {
        fence = null;
      }
      continue;
    }
    if (fence === null) {
      lines.push(line);
    }
  }
  return lines.join('\n');
}

function titleOf(content: string): string {
  const match = content.match(/^#\s+(.+?)\s*$/m);
  return match ? match[1].trim() : '';
}

function slugFromTitle(title: string): string {
  return title
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
    .replace(/-+$/g, '');
}

export function normalizeDocumentName(value: string, label = 'document_name'): string {
  const withoutExtension = value.trim().replace(/\.md$/i, '');
  if (!withoutExtension) {
    throw new Error(`${label} 不能为空`);
  }
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(withoutExtension)) {
    throw new Error(`${label} 只允许字母、数字、下划线和连字符，且必须以字母或数字开头: ${value}`);
  }
  return withoutExtension.toLowerCase();
}

/** 根据模板元数据推导稳定文件名；无法从标题得到可读 slug 时使用时间序号兜底。 */
export function deriveDocumentName(operation: FeedbackOperation, frontmatter: string, content: string): string {
  if (operation.document_name) {
    return normalizeDocumentName(operation.document_name);
  }
  if (operation.kind === 'adaptation') {
    const task = frontmatterScalar(frontmatter, 'task');
    if (task) {
      return normalizeDocumentName(ADAPTATION_FILE_BY_TASK[task] ?? task, 'task');
    }
  }
  const phase = frontmatterScalar(frontmatter, 'phase') || 'common';
  const slug = slugFromTitle(titleOf(content));
  if (slug) {
    return normalizeDocumentName(`${phase}-${slug}`);
  }
  // 中文等非 ASCII 标题经 slugFromTitle 归一化后为空。纯哈希名不可读且难定位，
  // 改用北京时间序号兜底（与案例草稿 <ts>-<slug> 命名风格一致）；同秒并发提交
  // 无 slug 文档靠 4 位随机后缀消解（36^4≈168 万），残余撞名仍由 execute 的
  // "目标已存在"兜底
  const ts = formatDateTime().replace(/\D/g, '').slice(0, 14);
  const rand = Math.random().toString(36).slice(2, 6).padEnd(4, '0');
  return normalizeDocumentName(`${phase}-${ts}${rand}`);
}

/**
 * 模板校验只覆盖工具能够确定的事实：
 * - case: signature/chip/phase + 症状/根因/修复/验证；
 * - adaptation: chip/task + 路径基准/最终配置与代码；其余段落不阻断。
 */
export function validateDocument(operation: FeedbackOperation, content: string): DocumentValidation {
  const errors: string[] = [];
  const normalized = normalizeMarkdown(content);
  const frontmatter = extractFrontmatter(normalized);
  if (!frontmatter) {
    // 明确提示包裹形式不受支持，避免用户以为 fenced 形式合法而反复提交失败
    const fencedHint = /^```ya?ml/.test(normalized) ? '（不支持 ```yaml 代码块包裹形式，frontmatter 必须位于文件头，以 --- 开始和结束）' : '';
    return { ok: false, errors: [`缺少 YAML frontmatter${fencedHint}`] };
  }

  const chip = frontmatterScalar(frontmatter, 'chip');
  if (!chip) {
    errors.push('frontmatter 缺少 chip');
  } else if (chip !== operation.chip) {
    errors.push(`frontmatter chip=${chip} 与目标 chip=${operation.chip} 不一致`);
  }

  let phase: string | undefined;
  let task: string | undefined;
  if (operation.kind === 'case') {
    if (!hasSignature(frontmatter)) {
      errors.push('case frontmatter 的 signature 必须是非空数组');
    }
    phase = frontmatterScalar(frontmatter, 'phase');
    if (!phase) {
      errors.push('case frontmatter 缺少 phase');
    } else if (!CASE_PHASES.has(phase)) {
      errors.push(`case phase 非法: ${phase}（允许 compile/runtime/flash/xts/common）`);
    }
    const requiredSections: Array<{ label: string; titles: readonly string[] }> = [
      { label: '症状', titles: ['症状'] },
      { label: '根因', titles: ['根因', '根因（≤3 行）'] },
      { label: '修复（可直接执行）', titles: ['修复（可直接执行）'] },
      { label: '验证', titles: ['验证'] },
    ];
    for (const section of requiredSections) {
      if (!sectionBody(normalized, section.titles)) {
        errors.push(`case 缺少非空段落: ${section.label}`);
      }
    }
    const cause = sectionBody(normalized, ['根因', '根因（≤3 行）']);
    if (cause) {
      const lineCount = cause.split('\n').filter((line) => line.trim()).length;
      if (lineCount > 3) {
        errors.push(`case 根因超过 3 行（当前 ${lineCount} 行）`);
      }
    }
  } else {
    task = frontmatterScalar(frontmatter, 'task');
    if (!task) {
      errors.push('adaptation frontmatter 缺少 task');
    }
    for (const title of ['路径基准', '最终配置与代码']) {
      if (!sectionBody(normalized, title)) {
        errors.push(`adaptation 缺少非空段落: ${title}`);
      }
    }
    const portMap = sectionBody(normalized, ['port-map', 'port-map（复制到其他芯片时必查）']);
    if (portMap) {
      const rows = portMap
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line.startsWith('|') && line.endsWith('|'))
        .filter((line) => !/^\|[\s:|-]+\|$/.test(line));
      for (const row of rows.slice(1)) {
        const cells = row.split('|').slice(1, -1).map((cell) => cell.trim());
        const reason = cells[cells.length - 1] ?? '';
        if (!reason || reason === '按需调整') {
          errors.push(`adaptation port-map 行缺少可执行重算依据: ${row}`);
        }
      }
    }
  }

  if (!titleOf(normalized)) {
    errors.push('缺少一级标题');
  }

  const placeholders = [
    ...new Set(
      textOutsideFencedCode(normalized).match(
        /(?:\{(?:chip|task|vendor|kernel|phase|name|kw1|kw2|参数)\}|<(?:chip|task|vendor|kernel|phase|name|kw1|kw2|参数)>)/gi,
      ) ?? [],
    ),
  ];
  if (placeholders.length) {
    errors.push(`正文残留模板占位符: ${placeholders.join(', ')}`);
  }
  let documentName: string | undefined;
  try {
    documentName = deriveDocumentName(operation, frontmatter, normalized);
  } catch (error: unknown) {
    errors.push(`文件名推导失败: ${error instanceof Error ? error.message : String(error)}`);
  }

  return {
    ok: errors.length === 0,
    errors,
    documentName,
    phase,
    task,
  };
}
