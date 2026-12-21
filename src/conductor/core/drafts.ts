/**
 * 案例草稿（.drafts）统一访问模块
 *
 * 三闸（accept 拦截 / completion 收口 / completion_check 检查9）共用同一扫描与处置语义，
 * 避免 run_id 匹配、处置标记判据在多处各写一份导致不一致。
 * 处置标记只由工具写入：feedback execute（已晋升）/ verify accept（accept 保留）/ skip_settlement（全量跳过）。
 */

import fs from 'fs';
import path from 'path';
import type { TaskGraph } from './dag';
import { formatDateTime } from './datetime';
import { CASES_DIR } from './paths';

/** 供 tools 层统一从本模块取草稿工作区根 */
export { CASES_DIR };

/** 草稿状态 */
export type DraftStatus = 'verified' | 'provisional' | 'reconciled';

/** 草稿元信息 */
export interface DraftInfo {
  /** 绝对路径（写标记用） */
  absPath: string;
  /** 相对 worktree 路径（cases/<chip>/.drafts/<phase>/<file>） */
  rel: string;
  /** 草稿头部声明的节点 ID */
  nodeId?: string;
  /** 是否已有处置标记 */
  hasDisposition: boolean;
  /** 状态行解析结果 */
  status: DraftStatus;
  /** 是否已标注 superseded */
  isSuperseded: boolean;
}

/** 状态行解析优先级 */
export function resolveDraftStatus(raw: string | undefined): DraftStatus {
  if (raw === undefined) {
    console.warn('[drafts] 草稿缺少「状态」行，按未验证(provisional)处理');
    return 'provisional';
  }
  if (raw.includes('reconciled')) {
    return 'reconciled';
  }
  if (raw === 'verified') {
    return 'verified';
  }
  if (raw.includes('provisional')) {
    return 'provisional';
  }
  console.warn(`[drafts] 未知草稿状态值，按未验证(provisional)处理: ${raw}`);
  return 'provisional';
}

/** 草稿处置状态：与草稿正文「处置」标记同源，仅工具写入 */
export type DraftDisposition = 'pending' | 'retained' | 'skipped';

/** 处置标记行级判据 */
const DISPOSITION_RE = /^>\s*处置[:：]/m;

/** 解析草稿头部字段（- **字段**: 值 行级精确匹配） */
function parseDraftField(text: string, field: string): string | undefined {
  const normalized = text.replace(/\r\n/g, '\n');
  const re = new RegExp(`^- \\*\\*${field}\\*\\*:[ \\t]*(.+?)[ \\t]*$`, 'm');
  const m = re.exec(normalized);
  return m ? m[1].trim() : undefined;
}

/** 解析草稿头部节点行（- **节点**: <ID> (<名称> / <task>)），id/task 一处产出，多消费方共享 */
function parseDraftNodeLine(text: string): { id?: string; task?: string } {
  const raw = parseDraftField(text, '节点');
  if (!raw) {
    return {};
  }
  const m = /^\S+\s*\(.*?\/\s*(.+?)\)\s*$/.exec(raw);
  return { id: raw.split(/\s+/)[0], task: m ? m[1].trim() : undefined };
}

/** 目录安全判断（缺失/非目录返回 false） */
function isDirSafe(p: string): boolean {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/** 扫描案例草稿（跨芯片）；run_id 行级精确匹配，防子串匹配把 run_id 出现在正文的无关草稿误判为本 run */
export function scanDraftsForRun(worktree: string, runId: string): DraftInfo[] {
  const casesRoot = path.join(worktree, CASES_DIR);
  const drafts: DraftInfo[] = [];
  let chipDirs: string[] = [];
  try {
    chipDirs = fs.readdirSync(casesRoot).filter((d) => {
      return !d.startsWith('.') && d !== 'templates' && isDirSafe(path.join(casesRoot, d));
    });
  } catch {
    return drafts;
  }
  for (const chipDir of chipDirs) {
    const draftsRoot = path.join(casesRoot, chipDir, '.drafts');
    if (!isDirSafe(draftsRoot)) {
      continue;
    }
    let phaseDirs: string[];
    try {
      phaseDirs = fs.readdirSync(draftsRoot);
    } catch {
      continue;
    }
    for (const phaseDir of phaseDirs) {
      const phasePath = path.join(draftsRoot, phaseDir);
      if (!isDirSafe(phasePath)) {
        continue;
      }
      let files: string[];
      try {
        files = fs.readdirSync(phasePath);
      } catch {
        continue;
      }
      for (const f of files) {
        if (!f.endsWith('.md')) {
          continue;
        }
        const absPath = path.join(phasePath, f);
        let text: string;
        try {
          text = fs.readFileSync(absPath, 'utf-8');
        } catch {
          // 读取失败，跳过该草稿
          continue;
        }
        if (parseDraftField(text, 'run_id') !== runId) {
          continue;
        }
        drafts.push({
          absPath,
          rel: `cases/${chipDir}/.drafts/${phaseDir}/${f}`,
          nodeId: parseDraftNodeLine(text).id,
          hasDisposition: DISPOSITION_RE.test(text),
          status: resolveDraftStatus(parseDraftField(text, '状态')),
          isSuperseded: text.includes('> ⚠ superseded（'),
        });
      }
    }
  }
  return drafts;
}

/** 单草稿头部/回写信息（feedback preview 警示用；读取失败返回 undefined） */
export interface DraftHeaderInfo {
  status: DraftStatus;
  nodeId?: string;
  task?: string;
  runId?: string;
  superseded: boolean;
  actualFix?: string;
}

/** 读取单个草稿的头部/回写信息 */
export function readDraftHeaderInfo(absPath: string): DraftHeaderInfo | undefined {
  let text: string;
  try {
    text = fs.readFileSync(absPath, 'utf-8');
  } catch {
    return undefined;
  }
  const normalized = text.replace(/\r\n/g, '\n');
  const nodeLine = parseDraftNodeLine(normalized);
  return {
    status: resolveDraftStatus(parseDraftField(normalized, '状态')),
    nodeId: nodeLine.id,
    task: nodeLine.task,
    runId: parseDraftField(normalized, 'run_id'),
    superseded: normalized.includes('> ⚠ superseded（'),
    actualFix: parseDraftField(normalized, '实际修复'),
  };
}

/** 未处置草稿相对路径清单（三闸共用） */
export function listRunDrafts(worktree: string, runId: string): string[] {
  return scanDraftsForRun(worktree, runId)
    .filter((d) => !d.hasDisposition)
    .map((d) => d.rel);
}

/** 同进程重入保护 */
const markingPaths = new Set<string>();

/** 追加处置标记（幂等）：已含处置标记则跳过 */
export function appendDispositionMarker(absPath: string, reason: string, runId?: string): void {
  if (markingPaths.has(absPath)) {
    return;
  }
  markingPaths.add(absPath);
  try {
    const text = fs.readFileSync(absPath, 'utf-8');
    if (DISPOSITION_RE.test(text)) {
      return;
    }
    const runTag = runId ? `run=${runId} @ ` : '';
    const marker = `\n> 处置：${reason}（${runTag}${formatDateTime()}）\n`;
    fs.appendFileSync(absPath, marker, 'utf-8');
  } catch {
    // 草稿已被删除或不可写：跳过，交由三闸按缺失证据处理
  } finally {
    markingPaths.delete(absPath);
  }
}

/** feedback 晋升草稿时回写「已晋升」处置标记；不删除来源草稿。返回命中草稿数 */
export function markPromotedDrafts(
  worktree: string,
  sourceRefs: string[] | undefined,
  targetRel: string,
): number {
  if (!sourceRefs || sourceRefs.length === 0) {
    return 0;
  }
  let marked = 0;
  for (const ref of sourceRefs) {
    const rel = parseDraftRel(ref);
    if (!rel) {
      continue;
    }
    const absPath = path.join(worktree, CASES_DIR, rel);
    if (!isSafeDraftFile(worktree, absPath)) {
      continue;
    }
    const runId = readDraftRunId(absPath);
    appendDispositionMarker(absPath, `已晋升 → ${targetRel}`, runId);
    marked++;
  }
  return marked;
}

/** 从 source_ref 解析草稿在 cases 下的相对路径（<chip>/.drafts/<phase>/<file>.md）；非草稿返回 undefined */
export function parseDraftRel(ref: string): string | undefined {
  const clean = ref.split('#')[0].trim().replace(/\\/g, '/').replace(/\/+$/, '');
  const m = /(?:\.conductor\/)?cases\/([^/]+)\/\.drafts\/([^/]+)\/([^/]+\.md)$/.exec(clean);
  if (!m) {
    return undefined;
  }
  const chip = m[1];
  const phase = m[2];
  const file = m[3];
  if (!isSafeSegment(chip) || !isSafeSegment(phase) || !isSafeSegment(file)) {
    return undefined;
  }
  return `${chip}/.drafts/${phase}/${file}`;
}

function isSafeSegment(s: string): boolean {
  return s !== '' && s !== '.' && s !== '..' && !s.includes('/') && !s.includes('\\');
}

/** 草稿物理路径安全校验：必须位于 .conductor/cases/<chip>/.drafts/ 下且为普通 .md 文件 */
function isSafeDraftFile(worktree: string, absPath: string): boolean {
  const draftsRoot = path.resolve(worktree, CASES_DIR);
  const resolved = path.resolve(absPath);
  if (resolved !== draftsRoot && !resolved.startsWith(draftsRoot + path.sep)) {
    return false;
  }
  if (!resolved.includes(`${path.sep}.drafts${path.sep}`)) {
    return false;
  }
  try {
    const st = fs.lstatSync(resolved);
    return st.isFile() && !st.isSymbolicLink();
  } catch {
    return false;
  }
}

/** 读取草稿头部 run_id */
function readDraftRunId(absPath: string): string | undefined {
  try {
    return parseDraftField(fs.readFileSync(absPath, 'utf-8'), 'run_id');
  } catch {
    return undefined;
  }
}

/** accept 保留：本 run 未处置草稿统一写「accept 保留」标记并置 disposition=retained；不 saveGraph（落盘由调用方单次负责） */
export function applyDraftRetention(worktree: string, graph: TaskGraph): void {
  disposePendingDrafts(worktree, graph, 'accept 保留', 'retained');
}

/** 全量跳过沉淀：本 run 未处置草稿统一写「全量跳过沉淀」标记并置 disposition=skipped；不 saveGraph */
export function applyDraftSkip(worktree: string, graph: TaskGraph): void {
  disposePendingDrafts(worktree, graph, '全量跳过沉淀', 'skipped');
}

function disposePendingDrafts(
  worktree: string,
  graph: TaskGraph,
  reason: string,
  disposition: 'retained' | 'skipped',
): void {
  const pending = scanDraftsForRun(worktree, graph.id).filter((d) => !d.hasDisposition);
  for (const d of pending) {
    appendDispositionMarker(d.absPath, reason, graph.id);
  }
  // 无草稿时保证落到声明默认值 'pending'
  graph.drafts_disposition = pending.length > 0 ? disposition : (graph.drafts_disposition ?? 'pending');
}
