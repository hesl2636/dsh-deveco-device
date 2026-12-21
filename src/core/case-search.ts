/**
 * Pure-TypeScript cross-platform dual-layer chip case library search & index builder.
 *
 * Searches both the writable user case layer (~/.dsh/deveco-device/cases or config.casesDir)
 * and the bundled read-only baseline cases packaged with dsh-deveco-device, on Windows, WSL,
 * and Linux without requiring bash/grep subprocesses.
 */
import fs from 'node:fs';
import path from 'node:path';
import { resolveCaseSearchRoots } from './runtime-paths.js';

export interface DualLayerCaseHit {
  /** Logical path relative to cases root, e.g. cases/<chip>/issues/<name>.md */
  file: string;
  /** Absolute file path on disk (user layer shadows bundled layer for identical rel paths). */
  absPath: string;
  /** Which layer served this entry. */
  layer: 'user' | 'workspace' | 'bundled';
  /** frontmatter verified_on field. */
  verifiedOn: string;
  /** Matched signature or table lines. */
  lines: string[];
  /** Internal ranking score (higher is better). */
  score: number;
}

export interface DualLayerCaseSearchResult {
  ran: boolean;
  hits: DualLayerCaseHit[];
  raw: string;
}

interface ParsedIssueFrontmatter {
  signatures: string[];
  chip: string;
  phase: string;
  verifiedOn: string;
}

const SKIP_DIRS = new Set(['templates', 'scripts', '.drafts', 'node_modules', '.git']);

function parseCaseFrontmatter(content: string): ParsedIssueFrontmatter {
  const normalized = content.replace(/\r\n/g, '\n');
  // Allow optional leading comment lines before first ---
  const m = normalized.match(/(?:^|\n)---\s*\n([\s\S]*?)\n---(?:\n|$)/);
  if (!m) {
    return { signatures: [], chip: '', phase: '', verifiedOn: '?' };
  }
  const block = m[1];
  const signatures: string[] = [];
  let chip = '';
  let phase = '';
  let verifiedOn = '?';
  let inSigList = false;

  for (const rawLine of block.split('\n')) {
    const listItem = rawLine.match(/^\s+-\s+(.+)$/);
    if (inSigList && listItem) {
      const cleaned = stripQuotes(listItem[1].trim());
      if (cleaned) signatures.push(cleaned);
      continue;
    }
    inSigList = false;
    const kv = rawLine.match(/^([a-zA-Z_][a-zA-Z0-9_]*):\s*(.*)$/);
    if (!kv) continue;
    const key = kv[1];
    const val = kv[2].trim();
    if (key === 'signature') {
      if (val === '') {
        inSigList = true;
      } else if (val.startsWith('[') && val.endsWith(']')) {
        for (const item of val.slice(1, -1).split(',')) {
          const cleaned = stripQuotes(item.trim());
          if (cleaned) signatures.push(cleaned);
        }
      } else {
        const cleaned = stripQuotes(val);
        if (cleaned) signatures.push(cleaned);
      }
    } else if (key === 'chip') {
      chip = stripQuotes(val.replace(/\s+#.*$/, '').trim());
    } else if (key === 'phase') {
      phase = stripQuotes(val.replace(/\s+#.*$/, '').trim());
    } else if (key === 'verified_on') {
      verifiedOn = stripQuotes(val.replace(/\s+#.*$/, '').trim()) || '?';
    }
  }
  return { signatures, chip, phase, verifiedOn };
}

function stripQuotes(s: string): string {
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1);
  }
  return s;
}

function tokenizeQuery(query: string): string[] {
  return query
    .toLowerCase()
    .split(/[^a-z0-9_]+/i)
    .filter((t) => t.length >= 3);
}

function collectMarkdownFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const files: string[] = [];
  const walk = (cur: string) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(cur, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.') || SKIP_DIRS.has(entry.name)) continue;
      const full = path.join(cur, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile() && entry.name.endsWith('.md')) {
        files.push(full);
      }
    }
  };
  walk(dir);
  return files.sort();
}

function matchIssueFile(
  absPath: string,
  relFile: string,
  layer: DualLayerCaseHit['layer'],
  queryLower: string,
  tokens: string[],
  targetChip?: string,
): DualLayerCaseHit | null {
  let content: string;
  try {
    content = fs.readFileSync(absPath, 'utf-8');
  } catch {
    return null;
  }
  const fm = parseCaseFrontmatter(content);
  if (fm.signatures.length === 0) return null;

  const matchedLines: string[] = [];
  let phraseMatch = false;
  let maxTokenHits = 0;

  for (const sig of fm.signatures) {
    const sigLower = sig.toLowerCase();
    if (sigLower.includes(queryLower) || queryLower.includes(sigLower)) {
      phraseMatch = true;
      matchedLines.push(sig);
      continue;
    }
    if (tokens.length > 0) {
      let tokenHits = 0;
      for (const tok of tokens) {
        if (sigLower.includes(tok)) tokenHits += 1;
      }
      const threshold = tokens.length === 1 ? 1 : Math.min(2, tokens.length);
      if (tokenHits >= threshold) {
        maxTokenHits = Math.max(maxTokenHits, tokenHits);
        matchedLines.push(sig);
      }
    }
  }

  if (matchedLines.length === 0) return null;

  const chipLower = targetChip?.toLowerCase();
  const chipVerified =
    Boolean(chipLower) &&
    (fm.verifiedOn.toLowerCase().includes(chipLower!) || fm.chip.toLowerCase() === chipLower);

  let score = 0;
  if (phraseMatch) score += 100;
  score += maxTokenHits * 10;
  if (chipVerified) score += 50;
  if (layer === 'user') score += 5;

  return {
    file: relFile,
    absPath,
    layer,
    verifiedOn: fm.verifiedOn,
    lines: matchedLines.slice(0, 5),
    score,
  };
}

/**
 * Search signature hits across all configured case-library layers (user > workspace > bundled).
 */
export function searchCasesBySignature(
  signature: string,
  options?: { worktree?: string; chip?: string; maxHits?: number },
): DualLayerCaseSearchResult {
  const signatureLine = signature
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean)[0];
  if (!signatureLine) {
    return { ran: false, hits: [], raw: '' };
  }

  const roots = resolveCaseSearchRoots(options?.worktree);
  if (roots.length === 0) {
    return { ran: false, hits: [], raw: '' };
  }

  const queryLower = signatureLine.slice(0, 200).toLowerCase();
  const tokens = tokenizeQuery(queryLower);
  const seenRel = new Set<string>();
  const hits: DualLayerCaseHit[] = [];

  for (let i = 0; i < roots.length; i++) {
    const root = roots[i];
    const layer: DualLayerCaseHit['layer'] =
      i === 0 ? 'user' : i === roots.length - 1 ? 'bundled' : 'workspace';
    const files = collectMarkdownFiles(root);
    for (const absPath of files) {
      const relInside = path.relative(root, absPath).replace(/\\/g, '/');
      if (!relInside.includes('/issues/') && !relInside.startsWith('_generic/')) {
        continue;
      }
      const logicalRel = `cases/${relInside}`;
      if (seenRel.has(logicalRel)) continue;
      seenRel.add(logicalRel);

      const hit = matchIssueFile(absPath, logicalRel, layer, queryLower, tokens, options?.chip);
      if (hit) hits.push(hit);
    }
  }

  hits.sort((a, b) => b.score - a.score || a.file.localeCompare(b.file));
  const capped = options?.maxHits ? hits.slice(0, options.maxHits) : hits;
  const raw = capped
    .map((h) => `[SIG] ${h.file}  （verified_on: ${h.verifiedOn}）\n${h.lines.map((l) => `  ${l}`).join('\n')}`)
    .join('\n');

  return { ran: true, hits: capped, raw };
}

/**
 * Rebuild INDEX.md inside a writable cases directory in pure TypeScript (cross-platform).
 */
export function rebuildCasesIndex(casesRoot: string): string {
  const chipRows: string[] = [];
  const genericRows: string[] = [];

  let entries: fs.Dirent[] = [];
  try {
    entries = fs.readdirSync(casesRoot, { withFileTypes: true });
  } catch {
    entries = [];
  }

  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory()) continue;
    const name = entry.name;
    if (name.startsWith('.') || SKIP_DIRS.has(name)) continue;

    if (name === '_generic') {
      const genericFiles = collectMarkdownFiles(path.join(casesRoot, '_generic'));
      for (const f of genericFiles) {
        const rel = path.relative(casesRoot, f).replace(/\\/g, '/');
        genericRows.push(`- \`${rel}\``);
      }
      continue;
    }

    const chipDir = path.join(casesRoot, name);
    const issues = collectMarkdownFiles(path.join(chipDir, 'issues')).length;
    const adaptations = collectMarkdownFiles(path.join(chipDir, 'adaptation')).length;
    chipRows.push(`| ${name} | ${adaptations} | ${issues} |`);
  }

  const lines = [
    '# 芯片案例库索引（自动生成）',
    '',
    '## 芯片列表',
    '',
    '| 芯片 | adaptation 数 | issues 数 |',
    '| --- | ---: | ---: |',
    ...(chipRows.length > 0 ? chipRows : ['| （暂无） | 0 | 0 |']),
    '',
    '## 通用经验（_generic）',
    '',
    ...(genericRows.length > 0 ? genericRows : ['- （暂无）']),
    '',
  ];

  const indexPath = path.join(casesRoot, 'INDEX.md');
  fs.writeFileSync(indexPath, lines.join('\n'), 'utf-8');
  return indexPath;
}
