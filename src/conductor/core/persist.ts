/**
 * 持久化：任务图 / checkpoint 文件读写
 *
 * 当前用文件系统存储（JSON），未来迁移到 OpenCode 内部时可替换为 OpenCode 存储层。
 */

import fs from 'fs';
import path from 'path';
import { type TaskGraph, serialize, deserialize, type TaskNode } from './dag';
import { formatDateTime } from './datetime';

/** 运行时根目录（相对 worktree，所有 conductor 运行产物统一存放于 .conductor/） */
export const RUNTIME_DIR = '.conductor/runs';

/** checkpoint 子目录 */
export const CHECKPOINT_DIR = 'checkpoints';

/** 台账文件名（Markdown 格式，人工可读） */
export const LEDGER_FILE = 'ledger.md';

/** 台账子目录（每节点一份详情） */
export const LEDGER_NODE_DIR = 'ledger';

/** agent 调用流文件（随执行增量 append，跑完即保存） */
export const AGENT_TRACE_FILE = 'agent-trace.md';

/** 任务图落盘文件名（saveGraph / loadGraph 共用，单点维护） */
export const GRAPH_FILE = 'graph.json';

/** 解析运行时根目录的绝对路径 */
export function resolveRuntimeDir(worktree: string): string {
  return path.join(worktree, RUNTIME_DIR);
}

/** 解析单次运行目录 */
export function resolveRunDir(worktree: string, runId: string): string {
  return path.join(resolveRuntimeDir(worktree), runId);
}

/** 列出所有 run id */
export function listRuns(worktree: string): string[] {
  const dir = resolveRuntimeDir(worktree);
  if (!fs.existsSync(dir)) {
    return [];
  }
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort();
}

/** 生成新 run id：YYYYMMDD-HHMMSS-短随机（北京时间口径，与台账/graph 时间戳一致——
 *  宿主非 UTC+8 时 run_id 目录排序仍与时间戳排序同序） */
export function generateRunId(): string {
  const ts = formatDateTime(); // "YYYY-MM-DD HH:mm:ss"
  const date = ts.slice(0, 10).replace(/-/g, '');
  const time = ts.slice(11, 19).replace(/:/g, '');
  const rand = Math.random().toString(36).slice(2, 6);
  return `${date}-${time}-${rand}`;
}

/** 格式化实现收敛在 core/datetime（dag 与 persist 共用，含 ICU 缺失兜底），此处保留对外导出 */
export { formatDateTime };

/**
 * 原子写：同目录临时文件 + rename 覆盖
 */
function atomicWriteFileSync(file: string, data: string): void {
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, data, 'utf-8');
  try {
    fs.renameSync(tmp, file);
  } catch (error: unknown) {
    try { fs.unlinkSync(tmp); } catch { /* 清理尽力而为 */ }
    throw error;
  }
}

/** 保存任务图 */
export function saveGraph(worktree: string, graph: TaskGraph): void {
  const dir = resolveRunDir(worktree, graph.id);
  fs.mkdirSync(dir, { recursive: true });
  atomicWriteFileSync(path.join(dir, GRAPH_FILE), serialize(graph));
}

/** 加载任务图 */
export function loadGraph(worktree: string, runId: string): TaskGraph | null {
  const file = path.join(resolveRunDir(worktree, runId), GRAPH_FILE);
  if (!fs.existsSync(file)) {
    return null;
  }
  return deserialize(fs.readFileSync(file, 'utf-8'));
}

/** 删除一次运行 */
export function deleteRun(worktree: string, runId: string): boolean {
  const dir = resolveRunDir(worktree, runId);
  if (!fs.existsSync(dir)) {
    return false;
  }
  fs.rmSync(dir, { recursive: true, force: true });
  return true;
}

/** 保存 checkpoint：当前 running 节点的快照 */
export function saveCheckpoint(
  worktree: string,
  runId: string,
  nodeId: string,
  snapshot: Record<string, unknown>,
): string {
  const dir = path.join(resolveRunDir(worktree, runId), CHECKPOINT_DIR);
  fs.mkdirSync(dir, { recursive: true });
  const ts = Date.now();
  const file = path.join(dir, `${nodeId}-${ts}.json`);
  fs.writeFileSync(
    file,
    JSON.stringify({ runId, nodeId, timestamp: ts, snapshot }, null, 2),
    'utf-8',
  );
  return file;
}

/** 列出某节点的 checkpoints */
export function listCheckpoints(worktree: string, runId: string, nodeId?: string): string[] {
  const dir = path.join(resolveRunDir(worktree, runId), CHECKPOINT_DIR);
  if (!fs.existsSync(dir)) {
    return [];
  }
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.json') && (!nodeId || f.startsWith(`${nodeId}-`)))
    .sort()
    .reverse();
}

// 修改台账：每个节点完成后的修改记录（人工审查入口）

/** 台账条目中的单个文件修改记录 */
export interface LedgerFileEntry {
  /** 文件路径（相对 worktree） */
  path: string
  /** 操作类型 */
  action: 'create' | 'modify'
  /** 主要修改内容的一句话描述 */
  summary: string
  /** 修改原因（必须具体） */
  reason: string
}

/** 上游债：下游节点修复了本应上游节点完成的遗漏（跨节点修复追踪） */
export interface UpstreamDebt {
  /** 根因节点 ID（遗漏真正出处，由 conductor 分析得出） */
  root_node_id: string
  /** 涉及文件（相对 worktree） */
  file: string
  /** 遗漏描述（上游节点应做未做的内容） */
  omission: string
  /** 下游应用的修复（实际做了什么） */
  fix_applied: string
}

/** 台账条目 */
export interface LedgerEntry {
  /** 节点 ID */
  nodeId: string
  /** 节点名称 */
  nodeName: string
  /** 原子任务名 */
  task: string
  /** 执行方：code-agent / conductor-direct */
  executor: string
  /** 复检状态 */
  status: 'pass' | 'warn' | 'fail' | 'skip'
  /** ISO 时间戳（可选，默认取当前） */
  timestamp?: string
  /** 落账轮次（该节点第几次落账，1 起）。handleLedger 按单节点台账已有条目数自增；
   *  complete 自动兜底由 ensureNodeLedger 推断。区分"首轮失败→重跑成功"的多轮记录 */
  round?: number
  /** 修改的文件列表 */
  files: LedgerFileEntry[]
  /** Review Agent 检视结果摘要（可选） */
  reviewResult?: string
  /** 目录合规自检结果（可选） */
  directoryCompliance?: string
  /** 规格外发现 / 告警（可选） */
  notes?: string[]
  /** 下游节点需知：跨节点依赖摘要（可选） */
  downstreamNotes?: string[]
  /** 编译状态摘要（可选，如 "success (128515 bytes)"） */
  compileStatus?: string
  /** Conductor 架构级复检结果（可选，如 "通过"） */
  conductorReview?: string
  /** 关键参数：供下游节点参考（可选） */
  keyParams?: Record<string, string>
  /** 完整检视报告（markdown，可选）。落盘到单节点台账文件末尾的 ## 检视报告 段，补全逐条 issue 留痕。 */
  reviewReport?: string
  /** 条目类型：completion=节点完成(默认) / rejected=人工驳回(症状节点) / rework_request=修复请求(根因节点) / upstream_debt=上游债记录(下游修复了本节点遗漏) */
  event?: 'completion' | 'rejected' | 'rework_request' | 'upstream_debt'
  /** 上游债：本节点修复了上游节点的遗漏（跨节点修复追踪）。同时向每个根因节点的单节点台账追加 upstream_debt 记录。 */
  upstreamDebts?: UpstreamDebt[]
}

/** 计算单节点台账文件路径（确定性命名：{nodeId}-{task}.md，ASCII 稳定） */
export function nodeLedgerPath(
  worktree: string,
  runId: string,
  nodeId: string,
  task: string,
): string {
  return path.join(resolveRunDir(worktree, runId), LEDGER_NODE_DIR, `${nodeId}-${task}.md`);
}

/** 追加 agent 调用流条目到 agent-trace.md（随执行增量落盘） */
export function appendAgentTrace(worktree: string, runId: string, line: string): string {
  const dir = resolveRunDir(worktree, runId);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, AGENT_TRACE_FILE);
  // 首次创建加表头
  if (!fs.existsSync(file)) {
    fs.writeFileSync(file, '# Agent 调用流\n\n> 节点执行流（自动）+ subagent 委派（手动 logAgentCall）。\n> code-agent 内部子调用（code-reviewer/build-fix）摘要见各节点台账 ledger/<id>-<task>.md。\n\n', 'utf-8');
  }
  fs.appendFileSync(file, line + '\n', 'utf-8');
  return file;
}

/**
 * 追加台账条目
 *
 * 同时写入两份产物（一次调用，保证一致）：
 *  1. `ledger.md`（累积审计日志，追加式）—— 全节点汇总，人工审查入口
 *  2. `ledger/{nodeId}-{task}.md`（单节点详情，覆盖式）—— 每节点一份，
 *     确定性命名（{nodeId}-{task}，ASCII 稳定），杜绝重复文件
 *
 * **必须在每个节点完成时调用一次**（而非整轮跑完后批量补写），
 * 以保证台账随阶段推进增量落盘。
 *
 * 台账是人工审查 agent 自动化修改的唯一入口。文件位于 run 目录下。
 */
export function appendLedger(worktree: string, runId: string, entry: LedgerEntry): string {
  const dir = resolveRunDir(worktree, runId);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, LEDGER_FILE);

  let content = '';
  if (fs.existsSync(file)) {
    content = fs.readFileSync(file, 'utf-8');
  } else {
    content =
      '# 修改台账\n\n' +
      '> 人工审查入口：每个节点的修改记录（改了什么、为什么改、目录合规性、检视结果）。\n' +
      '> 由 conductor 在节点完成（complete）前通过 dispatch(action=ledger) 自动写入。\n\n';
  }

  content += formatLedgerEntry(entry) + '\n';
  atomicWriteFileSync(file, content);

  // 同时写单节点台账（每节点一份，确定性命名，防重复）
  writeNodeLedger(worktree, runId, entry);

  return file;
}

/** 写单节点台账文件（append 式，保留该节点完整时间线：完成→驳回/修复请求→重做完成） */
export function writeNodeLedger(worktree: string, runId: string, entry: LedgerEntry): string {
  const dir = path.join(resolveRunDir(worktree, runId), LEDGER_NODE_DIR);
  fs.mkdirSync(dir, { recursive: true });
  const file = nodeLedgerPath(worktree, runId, entry.nodeId, entry.task);
  fs.appendFileSync(file, formatLedgerEntry(entry) + '\n', 'utf-8');
  return file;
}

/**
 * 确保节点台账反映最终状态（防"只落盘首轮"）：
 * - 单节点台账不存在（agent 漏调 ledger）→ 补写一条最小条目（status=pass，files 由调用方传入）
 * - 已存在但最后一条为 fail/warn（此前失败轮落过账）而节点此刻标记 done
 *   → 给最后一条失败条目标注 superseded，再追加成功条目——保证台账终态与节点状态一致
 * - 最后一条已是 pass → 不重复写（防 dup）
 *
 * 用途：complete 标记 done 时调用。不变量从"done 节点有台账条目"升级为
 * "done 节点台账=终态"（此前仅保证有记录，导致 fail 轮落账后重跑成功不再落账，
 * 台账停留在过时失败记录）。
 */
export function ensureNodeLedger(
  worktree: string,
  runId: string,
  node: { id: string; name: string; task: string; executor: string },
  note: string,
  files: LedgerFileEntry[] = [],
): { written: boolean; file: string } {
  const file = nodeLedgerPath(worktree, runId, node.id, node.task);
  const lastStatus = readLastEntryStatus(file);
  if (lastStatus === 'pass') {
    return { written: false, file };
  }
  const hadFailedRound = lastStatus === 'fail' || lastStatus === 'warn';
  if (hadFailedRound) {
    markNodeEntrySuperseded(file, node.id, '后续轮次已解决，本条为历史失败记录');
    markNodeEntrySuperseded(path.join(resolveRunDir(worktree, runId), LEDGER_FILE), node.id, '后续轮次已解决，本条为历史失败记录');
  }
  appendLedger(worktree, runId, {
    nodeId: node.id,
    nodeName: node.name,
    task: node.task,
    executor: node.executor,
    status: 'pass',
    files,
    round: nextLedgerRound(file),
    notes: [hadFailedRound ? `${note}（此前存在 ${lastStatus} 轮记录，已标注 superseded）` : note],
  });
  return { written: true, file };
}

/** 读单节点台账最后一条条目的状态（pass/fail/warn/skip）；文件不存在或无条目返回 null。
 *  只在最后一个 "## [节点ID]" 条目段内匹配——文件末尾的 "## 检视报告" 等小节若引用
 *  同样式行（如摘录台账 "- **状态**: pass"）会污染末条状态判定，必须排除在外 */
function readLastEntryStatus(file: string): LedgerEntry['status'] | null {
  if (!fs.existsSync(file)) {
    return null;
  }
  const content = fs.readFileSync(file, 'utf-8');
  // 定位最后一个条目段头（"## 检视报告" 等小节段头不带方括号，不会命中）
  let lastStart = -1;
  for (const m of content.matchAll(/^## \[.+?\]/gm)) {
    lastStart = m.index ?? lastStart;
  }
  if (lastStart < 0) {
    return null;
  }
  // 条目段范围：段头之后起，到下一个顶格 "## " 段头或文件尾
  const afterHeader = content.indexOf('\n', lastStart);
  const rest = afterHeader < 0 ? '' : content.slice(afterHeader + 1);
  const nextSection = rest.search(/^## /m);
  const section = nextSection < 0 ? rest : rest.slice(0, nextSection);
  const matches = [...section.matchAll(/^- \*\*状态\*\*: (\w+)$/gm)];
  if (matches.length === 0) {
    return null;
  }
  const s = matches[matches.length - 1][1];
  return s === 'pass' || s === 'fail' || s === 'warn' || s === 'skip' ? s : null;
}

/** 统计单节点台账条目数（按 "## [节点ID]" 段头计数；"## 检视报告" 等小节不计入） */
export function countNodeLedgerEntries(file: string): number {
  if (!fs.existsSync(file)) {
    return 0;
  }
  return [...fs.readFileSync(file, 'utf-8').matchAll(/^## \[.+?\]/gm)].length;
}

/** 下一落账轮次：max(物理条目数, 文件内历史最大轮次) + 1。
 *  门4多轮合并暂存会把 N 轮并成 1 条（轮次显示"第 N 次"），物理条目数少计；
 *  驳回重开后若按条目数+1 编号会回退（如 第3次→第2次），故同时读取"轮次"行的历史最大值。 */
export function nextLedgerRound(file: string): number {
  let maxRound = 0;
  if (fs.existsSync(file)) {
    for (const m of fs.readFileSync(file, 'utf-8').matchAll(/^- \*\*轮次\*\*: 第 (\d+) 次$/gm)) {
      maxRound = Math.max(maxRound, parseInt(m[1], 10));
    }
  }
  return Math.max(countNodeLedgerEntries(file), maxRound) + 1;
}

/** 给指定节点的最后一条台账条目标注 superseded（标题行后插入标记行，不改原文） */
function markNodeEntrySuperseded(file: string, nodeId: string, reason: string): void {
  if (!fs.existsSync(file)) {
    return;
  }
  const content = fs.readFileSync(file, 'utf-8');
  const escaped = nodeId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const headerRe = new RegExp(`^## \\[${escaped}\\][^\\n]*$`, 'gm');
  let last: RegExpMatchArray | null = null;
  for (const m of content.matchAll(headerRe)) {
    last = m;
  }
  if (!last || last.index === undefined) {
    return;
  }
  // 标题行末尾换行之后插入；标题恰为文件末行且无结尾换行时（手工编辑过的台账），
  // eol+1 会越界使 marker 粘在标题行尾同一行——此时在文件尾补 \n 再追加
  const eol = last.index + last[0].length;
  const atEof = eol + 1 >= content.length;
  const insertAt = atEof ? content.length : eol + 1;
  const prefix = atEof && !content.endsWith('\n') ? '\n' : '';
  const marker = `${prefix}> ⚠ superseded（${formatDateTime()}）: ${reason}\n`;
  atomicWriteFileSync(file, content.slice(0, insertAt) + marker + content.slice(insertAt));
}

/** 读取台账全文（Markdown），不存在返回空字符串 */
export function readLedger(worktree: string, runId: string): string {
  const file = path.join(resolveRunDir(worktree, runId), LEDGER_FILE);
  if (!fs.existsSync(file)) {
    return '';
  }
  return fs.readFileSync(file, 'utf-8');
}

/**
 * 向上游（根因）节点的单节点台账追加 upstream_debt 记录。
 * 下游节点修复了上游遗漏时，在上游节点台账留痕（回滚上游时可查到需保留的修复）。
 * 同时写入累积 ledger.md（审计入口可见全链）。
 */
export function appendUpstreamDebtRecord(
  worktree: string,
  runId: string,
  upstreamNode: { id: string; name: string; task: string },
  downstreamNode: { id: string; name: string },
  debt: UpstreamDebt,
): { file: string; duplicated: boolean } {
  // 去重：同一下游节点对同一根因节点同一文件的重复上报（驳回重跑后 re-ledger 常见）→ 忽略，
  // 防上游台账被重复 upstream_debt 条目淹没（只增不标的教训）。
  // 双检测：① 结构化 debt_id（写入 notes 的机器可读签名，与展示格式解耦，不受表格列漂移影响）；
  // ② 旧版表格行前缀（兼容无 debt_id 的历史台账，防存量条目重复追加）
  const nodeFile = nodeLedgerPath(worktree, runId, upstreamNode.id, upstreamNode.task);
  const debtId = `debt_id:${debt.file}|${downstreamNode.id}`;
  const legacyDupMarker = `| ${debt.file} | modify | 下游 ${downstreamNode.id} 代修 |`;
  if (fs.existsSync(nodeFile)) {
    const existing = fs.readFileSync(nodeFile, 'utf-8');
    if (existing.includes(debtId) || existing.includes(legacyDupMarker)) {
      return { file: nodeFile, duplicated: true };
    }
  }
  appendLedger(worktree, runId, {
    nodeId: upstreamNode.id,
    nodeName: upstreamNode.name,
    task: upstreamNode.task,
    executor: '(upstream-debt)',
    status: 'warn',
    files: [{ path: debt.file, action: 'modify', summary: `下游 ${downstreamNode.id} 代修`, reason: debt.omission }],
    event: 'upstream_debt',
    notes: [
      `下游节点 ${downstreamNode.id}（${downstreamNode.name}）编译/验证时发现本节点遗漏`,
      `遗漏: ${debt.omission}`,
      `下游修复: ${debt.fix_applied}`,
      debtId,
    ],
  });
  return { file: nodeFile, duplicated: false };
}

/** 格式化台账条目为 Markdown（ledger.md 追加段与 ledger/<id>-<task>.md 单节点文件共用） */
function formatLedgerEntry(entry: LedgerEntry): string {
  const ts = entry.timestamp ?? formatDateTime();
  const lines: string[] = [];
  lines.push(`## [${entry.nodeId}] ${entry.nodeName} (${entry.task})${eventTagOf(entry.event)}\n`);
  lines.push(`- **时间**: ${ts}`);
  if (entry.round !== undefined) {
    lines.push(`- **轮次**: 第 ${entry.round} 次`);
  }
  lines.push(`- **执行方**: ${entry.executor}`);
  lines.push(`- **状态**: ${entry.status}`);
  pushFilesSection(lines, entry.files);
  pushOptionalField(lines, '目录合规', entry.directoryCompliance);
  pushOptionalField(lines, 'Review Agent 结果', entry.reviewResult);
  pushOptionalField(lines, '编译', entry.compileStatus);
  pushOptionalField(lines, 'Conductor 复检', entry.conductorReview);
  pushKeyParamsSection(lines, entry.keyParams);
  pushListSection(lines, '下游节点需知', entry.downstreamNotes);
  pushNotesSection(lines, entry.notes);
  pushUpstreamDebtsSection(lines, entry.upstreamDebts);
  // 完整检视报告（追加为独立段，保留逐条 issue 留痕）
  if (entry.reviewReport && entry.reviewReport.trim()) {
    lines.push('');
    lines.push('## 检视报告');
    lines.push('');
    lines.push(entry.reviewReport.trim());
  }
  return lines.join('\n');
}

/** 事件标签：特殊条目在标题后追加标记 */
function eventTagOf(event: LedgerEntry['event']): string {
  if (event === 'rejected') {
    return ' — 🔁 rejected';
  }
  if (event === 'rework_request') {
    return ' — 🔧 rework_request';
  }
  if (event === 'upstream_debt') {
    return ' — ⚠ upstream_debt';
  }
  return '';
}

/** 可选单行字段（有值才输出） */
function pushOptionalField(lines: string[], label: string, value: string | undefined): void {
  if (!value) {
    return;
  }
  lines.push(`- **${label}**: ${value}`);
}

/** 修改文件表段（空则输出"无"） */
function pushFilesSection(lines: string[], files: LedgerFileEntry[]): void {
  if (files.length === 0) {
    lines.push(`- **修改文件**: 无`);
    return;
  }
  lines.push(`- **修改文件**:`);
  lines.push(`  | 文件路径 | 操作 | 主要修改内容 | 修改原因 |`);
  lines.push(`  |---|---|---|---|`);
  for (const f of files) {
    lines.push(`  | ${f.path} | ${f.action} | ${f.summary} | ${f.reason} |`);
  }
}

/** 关键参数段 */
function pushKeyParamsSection(lines: string[], keyParams: Record<string, string> | undefined): void {
  if (!keyParams) {
    return;
  }
  if (Object.keys(keyParams).length === 0) {
    return;
  }
  lines.push(`- **关键参数**:`);
  for (const [k, v] of Object.entries(keyParams)) {
    lines.push(`  - ${k}: ${v}`);
  }
}

/** 逐条列表段（下游节点需知等） */
function pushListSection(lines: string[], label: string, items: string[] | undefined): void {
  if (!items || items.length === 0) {
    return;
  }
  lines.push(`- **${label}**:`);
  for (const n of items) {
    lines.push(`  - ${n}`);
  }
}

/** 备注段（分号连接单行输出） */
function pushNotesSection(lines: string[], notes: string[] | undefined): void {
  if (!notes || notes.length === 0) {
    return;
  }
  lines.push(`- **备注**: ${notes.join('; ')}`);
}

/** 上游债段（跨节点修复追踪） */
function pushUpstreamDebtsSection(lines: string[], debts: UpstreamDebt[] | undefined): void {
  if (!debts || debts.length === 0) {
    return;
  }
  lines.push(`- **上游债（跨节点修复）**:`);
  for (const d of debts) {
    lines.push(`  - 根因节点 ${d.root_node_id} | 文件 ${d.file}`);
    lines.push(`    遗漏: ${d.omission}`);
    lines.push(`    下游修复: ${d.fix_applied}`);
  }
}

/**
 * 回滚到 checkpoint：将节点状态回退，并恢复图到 checkpoint 时刻
 * 简化实现：仅将指定节点之后开始的节点重置为 pending
 */
export function rollbackTo(
  worktree: string,
  runId: string,
  nodeId: string,
): { success: boolean; message: string } {
  const graph = loadGraph(worktree, runId);
  if (!graph) {
    return { success: false, message: `run ${runId} 不存在` };
  }

  const target = graph.nodes.get(nodeId);
  if (!target) {
    return { success: false, message: `节点 ${nodeId} 不存在` };
  }

  // 找出所有后继节点，重置为 pending
  const visited = new Set<string>();
  const queue = [nodeId];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    if (visited.has(cur)) {
      continue;
    }
    visited.add(cur);
    for (const [nid, node] of graph.nodes) {
      if (node.deps.some((d) => d.task === cur)) {
        queue.push(nid);
      }
    }
  }

  let resetCount = 0;
  for (const id of visited) {
    if (id === nodeId) {
      continue;
    }
    const n = graph.nodes.get(id)!;
    if (
      n.state === 'done' ||
      n.state === 'running' ||
      n.state === 'failed' ||
      n.state === 'blocked' ||
      n.state === 'reviewing'
    ) {
      n.state = 'pending';
      // 绕过 transition 裸赋值也必须刷新，超时检测按此判定
      n.state_changed_at = formatDateTime();
      n.retry_count = 0;
      // 产物失效：清验收状态与暂存台账，避免门4 accept 时把旧台账条目转正
      n.review_status = 'pending';
      delete n.pending_ledger_json;
      resetCount++;
    }
  }
  // 目标节点重置为 ready（如果它的依赖都 done）
  const depsOk = target.deps.every((dep) => {
    const d = graph.nodes.get(dep.task);
    return d?.state === 'done' || d?.state === 'skipped';
  });
  target.state = depsOk ? 'ready' : 'pending';
  target.state_changed_at = formatDateTime();
  target.retry_count = 0;
  target.review_status = 'pending';
  delete target.pending_ledger_json;

  saveGraph(worktree, graph);
  return { success: true, message: `已回滚 ${resetCount} 个后继节点到 pending，${nodeId} 重置为 ${target.state}` };
}
