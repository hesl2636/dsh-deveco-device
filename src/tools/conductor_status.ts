import { resolveWorktree, resolveCasesRoot, safePathSegment } from '../conductor/core/paths';
import { toContent, type V2ToolContext } from './shared/result';
import fs from 'fs';
import path from 'path';
import { progressStats, criticalPath, topologicalSort } from '../conductor/core/scheduler';
import { isTerminal, isCompleted, isReviewExempt, type TaskGraph, type TaskNode } from '../conductor/core/dag';
import { formatGraph, type GraphFormat } from '../conductor/core/formatter';
import { loadGraph, listRuns, listCheckpoints, resolveRunDir, resolveRuntimeDir, readLedger, nodeLedgerPath } from '../conductor/core/persist';
import { listRunDrafts, scanDraftsForRun } from '../conductor/core/drafts';


interface ConductorStatusArgs {
  action?: string;
  run_id?: string;
  node_id?: string;
  limit?: number;
  format?: string;
  [key: string]: unknown;
}

export function createTool(location: string) {
  return {
    name: 'conductor_status',
    description: `conductor 状态查询：展示任务图执行进度、节点状态、关键路径。

模式：
- list: 列出所有 run（最近 N 个）
- show: 显示某个 run 的详细状态（默认）
- critical_path: 显示关键路径与 ETA
- history: 显示某节点的状态变更历史（checkpoint 列表）

format 参数控制 show 输出：text（默认拓扑序）/ mermaid（图）/ dot / compact。`,
    input: {
      type: 'object' as const,
      properties: {
        action: { type: 'string', enum: ['list', 'show', 'critical_path', 'history', 'completion_check'], description: '查询动作，默认 show。completion_check=完成校验（agent 结束前必须调用）' },
        run_id: { type: 'string', description: '任务图运行 ID（show/critical_path/history 必填）' },
        node_id: { type: 'string', description: 'history 动作时指定节点 ID' },
        limit: { type: 'number', description: 'list 动作返回的最大数量，默认 10' },
        format: { type: 'string', enum: ['text', 'mermaid', 'dot', 'compact'], description: 'show 输出格式：text=拓扑序文本(默认), mermaid=Mermaid 图(TUI 可渲染), dot=Graphviz, compact=单行进度条' },
      },
      required: [],
      additionalProperties: false,
    },
    async execute(args: ConductorStatusArgs, context: V2ToolContext) {
      const worktree = resolveWorktree({ directory: location });

      if (args.action === 'list' || (!args.action && !args.run_id)) {
        return toContent(handleList(worktree, args));
      }

      if (!args.run_id) {
        return toContent(errorResult('show/critical_path/history/completion_check 动作需要 run_id 参数'));
      }
      const graph = loadGraph(worktree, args.run_id);
      if (!graph) {
        return toContent(errorResult(`run_id=${args.run_id} 不存在。可用：${listRuns(worktree).slice(-5).join(', ') || '（无）'}`));
      }

      if (!args.action || args.action === 'show') {
        return toContent(handleShow(graph, args));
      }
      if (args.action === 'critical_path') {
        return toContent(handleCriticalPath(graph, worktree));
      }
      if (args.action === 'history') {
        return toContent(handleHistory(args as { run_id: string; node_id?: string }, worktree, graph));
      }
      if (args.action === 'completion_check') {
        return toContent(handleCompletionCheck(args as { run_id: string }, worktree, graph));
      }
      return toContent(errorResult(`未知 action: ${args.action}`));
    },
  };
}


function handleList(worktree: string, args: Record<string, unknown>): { title: string; output: string; metadata: Record<string, unknown> } {
  const limit = typeof args.limit === 'number' ? args.limit : 10;
  const runs = listRuns(worktree).slice(-limit).reverse();
  if (runs.length === 0) {
    return {
      title: '无运行记录',
      output: `${resolveRuntimeDir(worktree)} 下无运行记录。\n使用 conductor_plan 生成 DAG 并确认（门 2）后会产生运行记录。`,
      metadata: { action: 'list', count: 0 },
    };
  }
  const lines: string[] = ['运行记录（最近 → 最早）：'];
  for (const id of runs) {
    const graph = loadGraph(worktree, id);
    if (!graph) {
      lines.push(`  ${id} | <加载失败>`);
      continue;
    }
    const stats = progressStats(graph);
    const pct = (stats.completionRate * 100).toFixed(0);
    const status = stats.failed > 0 ? '⚠failed' : stats.blocked > 0 ? '⚠blocked' : stats.reviewing > 0 ? '⏳reviewing' : stats.running > 0 ? '▶running' : '○idle';
    lines.push(`  ${id} | ${status} | ${pct}% done ${stats.done}/${stats.total} | ${graph.name}`);
  }
  lines.push('');
  lines.push('查看详情：conductor_status(action=show, run_id=<ID>)');
  return {
    title: `${runs.length} 个运行记录`,
    output: lines.join('\n'),
    metadata: { action: 'list', count: runs.length, runs },
  };
}

function handleShow(graph: TaskGraph, args: Record<string, unknown>): { title: string; output: string; metadata: Record<string, unknown> } {
  const format = (args.format ?? 'text') as GraphFormat;
  const stats = progressStats(graph);
  const terminal = isTerminal(graph);
  const completed = isCompleted(graph);
  const complexNodes = Array.from(graph.nodes.values()).filter((n) => n.complexity === 'complex');
  const statusTag = completed ? '✓ 全部完成' : terminal ? '⚠ 终态(含失败)' : stats.failed > 0 ? '⚠ 有失败' : stats.blocked > 0 ? '⏸ 有阻塞' : stats.reviewing > 0 ? '⏳ 待门4验收' : stats.running > 0 ? '▶ 执行中' : '○ 待执行';
  const body = formatGraph(graph, format);
  const header = `${statusTag}  run_id: ${graph.id}  |  ${graph.name}  |  ${(stats.completionRate * 100).toFixed(0)}% (done ${stats.done}/${stats.total})`;
  return {
    title: `任务图状态: ${graph.name} [${statusTag}]`,
    output: [header, '', body].join('\n'),
    metadata: {
      action: 'show', run_id: graph.id, stats, terminal, completed, format,
      topological_order: topologicalSort(graph),
      complexity: { simple: stats.total - complexNodes.length, complex: complexNodes.length, complex_nodes: complexNodes.map((n) => n.id) },
    },
  };
}

function handleCriticalPath(graph: TaskGraph, worktree: string): { title: string; output: string; metadata: Record<string, unknown> } {
  const cp = criticalPath(graph);
  const stats = progressStats(graph);
  const lines: string[] = [];
  lines.push(formatHeader(graph, stats));
  lines.push('');
  lines.push('关键路径（CPM 最长依赖链）：');
  cp.path.forEach((id, i) => {
    const node = graph.nodes.get(id)!;
    lines.push(`  ${i + 1}. [${id}] ${node.name} (eta=${node.eta}s, state=${node.state})`);
  });
  lines.push('');
  lines.push(`关键路径总耗时估算: ${cp.duration} 秒 (${(cp.duration / 60).toFixed(1)} 分钟, ${(cp.duration / 3600).toFixed(2)} 小时)`);
  if (cp.duration > 0) {
    const elapsed = estimateElapsed(graph);
    lines.push(`已耗时估算: ${elapsed} 秒 (${(elapsed / 60).toFixed(1)} 分钟)`);
    const remaining = Math.max(0, cp.duration - elapsed);
    lines.push(`剩余估算: ${remaining} 秒 (${(remaining / 60).toFixed(1)} 分钟)`);
  }
  return {
    title: `关键路径: ${cp.duration}s`,
    output: lines.join('\n'),
    metadata: { action: 'critical_path', run_id: graph.id, critical_path: cp.path, duration: cp.duration, elapsed: estimateElapsed(graph) },
  };
}

function handleHistory(
  args: { run_id: string; node_id?: string },
  worktree: string,
  graph: TaskGraph,
): { title: string; output: string; metadata: Record<string, unknown> } {
  if (!args.node_id) {
    return errorResult('history 动作需要 node_id 参数');
  }
  const node = graph.nodes.get(args.node_id);
  if (!node) {
    return errorResult(`节点 ${args.node_id} 不存在`);
  }
  const cps = listCheckpoints(worktree, args.run_id, args.node_id);
  const lines: string[] = [];
  lines.push(`节点 [${args.node_id}] ${node.name} 历史：`);
  lines.push(`  当前状态: ${node.state}`);
  lines.push(`  重试次数: ${node.retry_count ?? 0}/${node.max_retry ?? 2}`);
  lines.push(`  checkpoint: ${node.checkpoint ?? '（无）'}`);
  lines.push(`  风险等级: ${node.risk}`);
  lines.push(`  可重试: ${node.retryable}, 可回滚: ${node.rollbackable}`);
  lines.push('');
  lines.push(`checkpoint 文件 (${cps.length} 个)：`);
  cps.forEach((f, i) => lines.push(`  ${i + 1}. ${f}`));
  return {
    title: `节点历史: ${args.node_id}`,
    output: lines.join('\n'),
    metadata: { action: 'history', run_id: args.run_id, node_id: args.node_id, checkpoints: cps },
  };
}

/** 目录存在且为目录；并发处置/目录删除导致的 stat 异常一律降级为 false */
function isDirSafe(dirPath: string): boolean {
  try {
    return fs.statSync(dirPath).isDirectory();
  } catch {
    return false;
  }
}

/** 读取单节点台账，文件缺失或读取失败返回 undefined（调用方按缺证据处理） */
function readNodeLedger(worktree: string, runId: string, node: TaskNode): string | undefined {
  const file = nodeLedgerPath(worktree, runId, node.id, node.task);
  if (!fs.existsSync(file)) {
    return undefined;
  }
  try {
    return fs.readFileSync(file, 'utf-8');
  } catch {
    return undefined;
  }
}

/** 保留完成条目，排除 rejected / rework_request / upstream_debt */
function completionEntries(ledgerContent: string): string {
  return ledgerContent
    .split(/^(?=## \[)/m)
    .filter(part => {
      const heading = part.split(/\r?\n/, 1)[0] ?? '';
      return !/rejected|rework_request|upstream_debt/.test(heading);
    })
    .join('\n');
}

/** 判断台账中是否存在实际修改文件（按 - **修改文件** 段解析，避免把其他段落表格算入） */
function hasModifiedFiles(ledgerContent: string): boolean {
  const lines = ledgerContent.replace(/\r\n/g, '\n').split('\n');
  let inFiles = false;
  for (const line of lines) {
    const m = /^- \*\*修改文件\*\*:[ \t]*(.*)$/.exec(line);
    if (m) {
      const value = m[1].trim();
      if (value === '无' || value === '(无)') {
        inFiles = false;
        continue;
      }
      if (value === '') {
        inFiles = true;
        continue;
      }
      return true;
    }
    if (inFiles) {
      if (/^\s*\|/.test(line)) {
        return true;
      }
      if (/^- \*\*/.test(line)) {
        inFiles = false;
      }
    }
  }
  return false;
}

/** 判断台账中是否存在非空检视报告段 */
function hasReviewReport(ledgerContent: string): boolean {
  const marker = '## 检视报告';
  let from = 0;
  while (true) {
    const idx = ledgerContent.indexOf(marker, from);
    if (idx < 0) {
      return false;
    }
    const nextEntry = ledgerContent.indexOf('\n## [', idx + marker.length);
    const body = ledgerContent.slice(
      idx + marker.length,
      nextEntry >= 0 ? nextEntry : ledgerContent.length,
    ).trim();
    if (body.length > 0) {
      return true;
    }
    from = idx + marker.length;
  }
}

/** 检视证据判定  */
function missingReviewEvidence(completed: string): boolean {
  return hasModifiedFiles(completed) && !hasReviewReport(completed);
}

type CompletionCheck = { ok: boolean; detail: string };

function handleCompletionCheck(
  args: { run_id: string },
  worktree: string,
  graph: TaskGraph,
): { title: string; output: string; metadata: Record<string, unknown> } {
  const doneNodes = Array.from(graph.nodes.values()).filter((n) => n.state === 'done');
  const ledger = readLedger(worktree, args.run_id);

  const checks: CompletionCheck[] = [
    checkTerminalState(graph),
    checkLedgerRecords(doneNodes, ledger),
    checkDesignSpecs(worktree, args.run_id, graph),
    checkBlockedHighRisk(graph),
    checkHandoverProtocols(worktree, args.run_id, doneNodes),
    checkCaseDrafts(worktree, args.run_id, doneNodes),
    checkReviewStatus(doneNodes),
    checkReviewReports(worktree, args.run_id, doneNodes),
    checkRunDraftsPending(worktree, graph.id),
    checkAdaptationCoverage(worktree, graph),
    checkProvisionalDraftsStale(worktree, graph),
  ];
  return renderCompletionCheck(args, checks);
}

/** 检查1：所有节点已完成或跳过（failed/cancelled 阻断完成；reviewing=待门4验收） */
function checkTerminalState(graph: TaskGraph): CompletionCheck {
  const nodes = Array.from(graph.nodes.values());
  const nonTerminal = nodes
    .filter(n => !['done', 'failed', 'cancelled', 'skipped'].includes(n.state));
  // 过滤 failed/cancelled
  const unsuccessful = nodes.filter(n => n.state === 'failed' || n.state === 'cancelled');
  if (nonTerminal.length === 0 && unsuccessful.length === 0) {
    return { ok: true, detail: '所有节点已完成或跳过' };
  }
  const parts: string[] = [];
  if (nonTerminal.length > 0) {
    parts.push(`未完成节点: ${nonTerminal.map(n => `${n.id}(${n.state === 'reviewing' ? 'reviewing/待门4验收' : n.state})`).join(', ')}`);
  }
  if (unsuccessful.length > 0) {
    parts.push(`失败或取消节点: ${unsuccessful.map(n => `${n.id}(${n.state})`).join(', ')}`);
  }
  return { ok: false, detail: parts.join('；') };
}

/** 检查2：done 节点台账完整 */
function checkLedgerRecords(doneNodes: TaskNode[], ledger: string): CompletionCheck {
  const missingLedger = doneNodes.filter(n => !ledger.includes(`[${n.id}]`));
  return {
    ok: missingLedger.length === 0,
    detail: missingLedger.length === 0
      ? `台账完整（${doneNodes.length} 个 done 节点均有记录）`
      : `缺少台账: ${missingLedger.map(n => n.id).join(', ')}`,
  };
}

/** 检查3：complex 节点有完整 SDD 四文档（spec/design/tasks/plan） */
function checkDesignSpecs(worktree: string, runId: string, graph: TaskGraph): CompletionCheck {
  const complexNodes = Array.from(graph.nodes.values()).filter(n => n.complexity === 'complex');
  const designDocs = ['spec.md', 'design.md', 'tasks.md', 'plan.md'];
  const missingDesign: string[] = [];
  for (const n of complexNodes) {
    const designDirRel = `designs/${n.id}-${n.name}`;
    const designDir = path.join(resolveRunDir(worktree, runId), designDirRel);
    if (!isDirSafe(designDir)) {
      missingDesign.push(`${n.id}(设计目录缺失: ${designDirRel})`);
      continue;
    }
    const missing = designDocs.filter(f => !fs.existsSync(path.join(designDir, f)));
    if (missing.length > 0) {
      missingDesign.push(`${n.id}(缺 ${missing.join('/')})`);
    }
  }
  return {
    ok: missingDesign.length === 0,
    detail: complexNodes.length === 0
      ? '无 complex 节点'
      : missingDesign.length === 0
        ? `所有 ${complexNodes.length} 个 complex 节点有完整 SDD 四文档`
        : `缺少设计方案: ${missingDesign.join(', ')}`,
  };
}

/** 检查4：无 L3/L4 节点滞留 blocked */
function checkBlockedHighRisk(graph: TaskGraph): CompletionCheck {
  const blockedHigh = Array.from(graph.nodes.values())
    .filter(n => (n.risk === 'L3' || n.risk === 'L4') && n.state === 'blocked');
  return {
    ok: blockedHigh.length === 0,
    detail: blockedHigh.length === 0
      ? '无 L3/L4 节点处于 blocked 状态'
      : `仍 blocked: ${blockedHigh.map(n => `${n.id}(${n.risk})`).join(', ')}`,
  };
}

/** 检查5：code-agent done 节点有真实交接证据（台账 + 修改文件时的检视报告） */
function checkHandoverProtocols(worktree: string, runId: string, doneNodes: TaskNode[]): CompletionCheck {
  const codeAgentDone = doneNodes.filter(n => n.executor === 'code-agent');
  const missingHandover: string[] = [];
  for (const n of codeAgentDone) {
    const content = readNodeLedger(worktree, runId, n);
    if (content === undefined) {
      missingHandover.push(`${n.id}(无台账)`);
      continue;
    }
    // 交接协议（code-agent.md）要求：有修改文件时必须附检视报告
    if (missingReviewEvidence(completionEntries(content))) {
      missingHandover.push(`${n.id}(缺检视报告)`);
    }
  }
  return {
    ok: missingHandover.length === 0,
    detail: codeAgentDone.length === 0
      ? '无 code-agent 节点'
      : missingHandover.length === 0
        ? `所有 ${codeAgentDone.length} 个 code-agent 节点有交接证据`
        : `交接证据不完整: ${missingHandover.join(', ')}`,
  };
}

/** 检查6：含修复证据的节点已沉淀案例（node.case_captured 为 captureCase 成功落盘的自增真源） */
function checkCaseDrafts(worktree: string, runId: string, doneNodes: TaskNode[]): CompletionCheck {
  const FIX_RE = /(?:失败|错误|崩溃|fail|error|crash)[\s\S]{0,48}?(?:修复|fix)|(?:修复|fix)[\s\S]{0,48}?(?:成功|通过|pass|success)/i;
  const fixBearingNodes = doneNodes.filter(n => {
    const content = readNodeLedger(worktree, runId, n);
    return content !== undefined && FIX_RE.test(completionEntries(content));
  });
  const missingCapture = fixBearingNodes.filter(n => (n.case_captured ?? 0) === 0);
  return {
    ok: missingCapture.length === 0,
    detail: fixBearingNodes.length === 0
      ? '无修复证据节点'
      : missingCapture.length === 0
        ? `${fixBearingNodes.length} 个修复节点均已沉淀案例`
        : `修复节点缺案例沉淀: ${missingCapture.map(n => n.id).join(', ')}（调 dispatch(action=captureCase) 沉淀根因案例）`,
  };
}

/** 检查7：done 节点人工验收完成 */
function checkReviewStatus(doneNodes: TaskNode[]): CompletionCheck {
  // skip = 人工跳过验收（台账已留痕终态，不计入通过），不算待验收
  const pendingReview = doneNodes.filter(n => {
    const rs = (n as { review_status?: string }).review_status;
    return rs !== 'accepted' && rs !== 'skip';
  });
  return {
    ok: pendingReview.length === 0,
    detail: pendingReview.length === 0
      ? `人工验收通过（${doneNodes.length} 个 done 节点均已签收）`
      : `待人工验收: ` +
        `${pendingReview.map(n =>
          `${n.id}(${(n as { review_status?: string }).review_status ?? 'pending'})`,
        ).join(', ')}` +
        `（用 ask_user_question 工具呈现产物获用户确认后调 dispatch(action=verify, verdict=accept|reject)）`,
  };
}

/** 检查8：conductor-direct 有修改的节点均有检视报告（豁免节点见 dag.ts REVIEW_EXEMPT_TASKS） */
function checkReviewReports(worktree: string, runId: string, doneNodes: TaskNode[]): CompletionCheck {
  const conductorDirectModified = doneNodes.filter(n => n.executor === 'conductor-direct');
  const missingReviewReport: string[] = [];
  for (const n of conductorDirectModified) {
    const content = readNodeLedger(worktree, runId, n);
    if (content === undefined) {
      // 缺单节点台账即缺证据，判失败
      missingReviewReport.push(`${n.id}(无单节点台账)`);
      continue;
    }
    // 检视豁免节点（如 CP1 scaffold 模板骨架）：只认台账 Review Agent 结果行里的显式声明
    const reviewLine = content.match(/^-\s*\*\*Review Agent 结果\*\*[:：].*$/m)?.[0];
    if (isReviewExempt(n.task, reviewLine)) {
      continue;
    }
    if (missingReviewEvidence(completionEntries(content))) {
      missingReviewReport.push(`${n.id}(缺检视报告)`);
    }
  }
  return {
    ok: missingReviewReport.length === 0,
    detail: missingReviewReport.length === 0
      ? 'conductor-direct 有修改的节点均有检视报告'
      : `conductor-direct 节点检视证据不完整: ${missingReviewReport.join(', ')}` +
        `（调 subagent(agent="code-reviewer", ...) 检视后经 ledger(review_report=...) 落盘）`,
  };
}

/** 检查9：本 run 案例草稿已全部处置 */
function checkRunDraftsPending(worktree: string, runId: string): CompletionCheck {
  const runDraftsPending = listRunDrafts(worktree, runId);
  return {
    ok: runDraftsPending.length === 0,
    detail: runDraftsPending.length === 0
      ? '本 run 案例草稿已全部处置（.drafts 无滞留）'
      : `本 run 未处置草稿 ${runDraftsPending.length} 条: ${runDraftsPending.join(', ')}` +
        `（accept 将拦截——草稿沉淀必须用户决策：question 呈报 → 用户运行 /feedback 审查，/feedback 不删除草稿；或确认保留后 allow_pending_drafts=true，conductor 不代办）`,
  };
}

/** 检查10：adaptation 覆盖度——task 去向表无「欠沉淀」行，且标「有/并入」的行对应 adaptation 已存在（去向表漂移核验） */
function checkAdaptationCoverage(worktree: string, graph: TaskGraph): CompletionCheck {
  const chip = safePathSegment(graph.params?.chip ?? '', '');
  if (!chip) {
    return { ok: true, detail: '无芯片上下文，跳过 adaptation 覆盖度' };
  }
  // 案例库根目录经 resolveCasesRoot 双探测（worktree/cases 或 .opencode/cases），
  // 与 feedback 工具一致——硬编码根 cases/ 会在部署 worktree 上静默跳过（fail-open）
  const casesRoot = resolveCasesRoot(worktree);
  const cardPath = path.join(casesRoot, chip, 'platforms', `${chip}.md`);
  if (!fs.existsSync(cardPath)) {
    return { ok: true, detail: 'bring-up 期平台卡不存在，跳过 adaptation 覆盖度' };
  }
  let card: string;
  try {
    card = fs.readFileSync(cardPath, 'utf-8');
  } catch {
    return { ok: false, detail: `平台卡读取失败: ${path.relative(worktree, cardPath)}` };
  }
  const rows = parseDispositionTable(card);
  if (rows.length === 0) {
    return { ok: false, detail: `平台卡缺少「## task 去向」表: ${path.relative(worktree, cardPath)}` };
  }
  const sedimented = listSedimentedTasks(casesRoot, chip);
  const underSedimented = rows.filter(r => r.disposition.includes('欠沉淀'));
  const drifted = rows.filter(r => {
    if (r.disposition.startsWith('有')) {
      // 标「有」的 task 必须有对应 adaptation 文件（按 frontmatter task 精确匹配）
      return !sedimented.has(r.task);
    }
    if (r.disposition.includes('并入')) {
      // 「并入 <file>.md」引用目标必须存在
      const target = extractAdaptationRef(r.disposition, casesRoot, chip);
      return target === undefined || !fs.existsSync(target);
    }
    return false;
  });
  const problems: string[] = [];
  if (underSedimented.length > 0) {
    problems.push(`欠沉淀: ${underSedimented.map(r => r.task).join(', ')}`);
  }
  if (drifted.length > 0) {
    problems.push(`去向表漂移(标有/并入但缺 adaptation): ${drifted.map(r => r.task).join(', ')}`);
  }
  return {
    ok: problems.length === 0,
    detail: problems.length === 0
      ? `adaptation 覆盖完整（${rows.length} 个任务行，无欠沉淀/漂移）`
      : problems.join('；'),
  };
}

/** 解析「## task 去向」表，返回 {task, 去向} 行列表；无表返回空。
 *  标题用前缀匹配（与 cases/scripts/test.sh 的 sed 定位一致）——模板风格卡片
 *  标题带后缀（如「## task 去向（档案：目录语义空白的填补）」），精确匹配行尾会解析出 0 行误报 */
function parseDispositionTable(card: string): { task: string; disposition: string }[] {
  const lines = card.replace(/\r\n/g, '\n').split('\n');
  const rows: { task: string; disposition: string }[] = [];
  let inTable = false;
  for (const line of lines) {
    if (/^\s*##\s+task\s*去向/.test(line)) {
      inTable = true;
      continue;
    }
    if (!inTable) {
      continue;
    }
    if (/^\s*##\s+/.test(line)) {
      break;
    }
    if (!line.startsWith('|')) {
      continue;
    }
    const cells = line.split('|').map(c => c.trim());
    if (cells.length < 4) {
      continue;
    }
    const task = cells[1];
    const disposition = cells[2];
    if (!task || !disposition || task === 'task' || /^-+$/.test(task)) {
      continue;
    }
    rows.push({ task, disposition });
  }
  return rows;
}

/** 列出一颗芯片已沉淀的 adaptation task 集合（读 adaptation/*.md 的 frontmatter task 字段） */
function listSedimentedTasks(casesRoot: string, chip: string): Set<string> {
  const tasks = new Set<string>();
  const adaptRoot = path.join(casesRoot, chip, 'adaptation');
  if (!isDirSafe(adaptRoot)) {
    return tasks;
  }
  for (const f of fs.readdirSync(adaptRoot)) {
    if (!f.endsWith('.md')) {
      continue;
    }
    const task = readFrontmatterTask(path.join(adaptRoot, f));
    if (task) {
      tasks.add(task);
    }
  }
  return tasks;
}

/** 读取 adaptation 文件 frontmatter 的 task 字段（完整 DAG 任务名） */
function readFrontmatterTask(filePath: string): string | undefined {
  try {
    const text = fs.readFileSync(filePath, 'utf-8').replace(/\r\n/g, '\n');
    const m = /^[ \t]*task:[ \t]*(.+?)[ \t]*$/m.exec(text);
    return m ? m[1].trim() : undefined;
  } catch {
    return undefined;
  }
}

/** 从「并入 <path>.md」去向提取 adaptation 绝对路径；无法解析返回 undefined */
function extractAdaptationRef(disposition: string, casesRoot: string, chip: string): string | undefined {
  const m = /([^|\\/\s]+\.md)/.exec(disposition);
  if (!m || m[1].includes('..')) {
    return undefined;
  }
  return path.join(casesRoot, chip, 'adaptation', m[1]);
}

/** 检查11：provisional 草稿滞留于已完成节点——捕获于修复验证前的假说草稿 */
function checkProvisionalDraftsStale(worktree: string, graph: TaskGraph): CompletionCheck {
  const stale = scanDraftsForRun(worktree, graph.id).filter((d) =>
    d.status === 'provisional'
    && !d.hasDisposition
    && !d.isSuperseded
    && d.nodeId !== undefined
    && graph.nodes.get(d.nodeId)?.state === 'done');
  return {
    ok: stale.length === 0,
    detail: stale.length === 0
      ? '无 provisional 草稿滞留于已完成节点'
      : `provisional 草稿滞留于已完成节点 ${stale.length} 条（捕获于修复验证前，须回写实际修复与修正根因或确认保留假说）:\n` +
        stale.map((d) =>
          `  - ${d.rel}\n    回写: conductor_dispatch(action=reconcileCase, run_id=${graph.id}, node_id=${d.nodeId}, draft="${d.rel}", actual_fix="<实际修复>", verified_rootcause="<修正根因（已证实:…/待验证:…）>", verification="<验证证据>")`
        ).join('\n'),
  };
}

/** 完成校验结果渲染 */
function renderCompletionCheck(
  args: { run_id: string },
  checks: CompletionCheck[],
): { title: string; output: string; metadata: Record<string, unknown> } {
  const allOk = checks.every(c => c.ok);
  const lines: string[] = [
    allOk ? '✅ 完成校验通过' : '❌ 完成校验未通过',
    '',
    ...checks.map((c, i) => `${c.ok ? '✓' : '✗'} 检查${i + 1}: ${c.detail}`),
  ];
  if (!allOk) {
    lines.push('');
    lines.push('必须处理以上未通过项后才能结束。');
  }
  return {
    title: allOk ? '完成校验通过' : '完成校验未通过',
    output: lines.join('\n'),
    metadata: { action: 'completion_check', run_id: args.run_id, all_ok: allOk, checks },
  };
}


function formatHeader(graph: TaskGraph, stats: ReturnType<typeof progressStats>): string {
  return `run_id: ${graph.id}
name: ${graph.name}
系统层级: ${graph.system_level}
描述: ${graph.description}
创建: ${graph.created_at}
更新: ${graph.updated_at}

进度: ${(stats.completionRate * 100).toFixed(1)}% (done ${stats.done}/${stats.total})
状态: running=${stats.running} ready=${stats.ready} pending=${stats.pending} blocked=${stats.blocked} reviewing=${stats.reviewing} failed=${stats.failed} skipped=${stats.skipped} cancelled=${stats.cancelled}`;
}

function estimateElapsed(graph: TaskGraph): number {
  let elapsed = 0;
  for (const node of graph.nodes.values()) {
    if (node.state === 'done' || node.state === 'running' || node.state === 'reviewing') {
      elapsed += node.eta;
    }
  }
  return elapsed;
}

function errorResult(message: string): { title: string; output: string; metadata: Record<string, unknown> } {
  return {
    title: 'conductor_status 失败',
    output: message,
    metadata: { action: 'error', success: false, error: message },
  };
}

