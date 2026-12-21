import { resolveBundledRulesDir, resolveSkillDir } from '../core/runtime-paths.js';
import { resolveWorktree, safePathSegment } from '../conductor/core/paths';
import { toContent, errorResult, type V2ToolContext } from "./shared/result";
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { transition, completeNode, isTerminal, isCompleted, checkDoomLoop, isReviewExempt, type TaskGraph, type TaskNode, type TaskState } from '../conductor/core/dag';
import { listRunDrafts, applyDraftRetention, applyDraftSkip, scanDraftsForRun, resolveDraftStatus, CASES_DIR, type DraftStatus, type DraftInfo } from '../conductor/core/drafts';
import { findReadyNodes, progressStats } from '../conductor/core/scheduler';
import { loadGraph, saveGraph, saveCheckpoint, listRuns, appendLedger, ensureNodeLedger, nodeLedgerPath, appendAgentTrace, appendUpstreamDebtRecord, formatDateTime, nextLedgerRound, resolveRunDir, LEDGER_NODE_DIR, type LedgerEntry, type LedgerFileEntry, type UpstreamDebt } from '../conductor/core/persist';
import { formatNodeLine, formatStats, planNextStep, formatRequeueNotice } from '../conductor/core/dispatch-step';
import { shell } from './shared/proc';
import { SCOPE_GUARD_ALLOW, ensureWriteScopeBaseline, enforceWriteScope } from './shared/write-scope';

/** 已部署 skills 定位委托给 runtime-paths（支持插件内置 + 工作区覆盖） */
/** 命中多方案并列 → 在 fix_status 缺省/proposed 时强制按 proposed 处理 */
const FIX_MENU_RE = /\s或\s*\d+\.|选项\s*\d|[12]选[12]|三选一|(?:方案|option)\s*[123][\s:：]/i;
/** rootcause 命中 → metadata 加 hypothesis_warn + output 提示 */
const HYPOTHESIS_RE = /可能是|疑似|推测|估计|应该(?:是)?被|推断/;

/** captureCase/reconcileCase 的草稿状态：
 * verified=修复已执行且验证通过；
 * provisional=捕获时刻假说；
 * reconciled=已按实际修复回写 */
type CaseDraftStatus = Extract<DraftStatus, 'verified' | 'provisional' | 'reconciled'>;

interface DispatchArgs {
  run_id: string;
  action: 'next' | 'ready' | 'complete' | 'fail' | 'block' | 'ledger' | 'captureCase' | 'reconcileCase' | 'verify' | 'logAgentCall';
  node_id?: string;
  result?: string;
  resume?: boolean;
  executor?: string;
  status?: 'pass' | 'warn' | 'fail' | 'skip';
  files_json?: string;
  review_result?: string;
  directory_compliance?: string;
  compile_status?: string;
  conductor_review?: string;
  downstream_notes_json?: string;
  notes_json?: string;
  key_params_json?: string;
  review_report?: string;
  upstream_debt_json?: string;
  case_phase?: 'compile' | 'runtime' | 'flash' | 'xts' | 'common';
  coverage?: 'not_covered' | 'covered_not_triggered' | 'covered_wrong';
  skill_name?: string;
  symptom?: string;
  rootcause?: string;
  fix?: string;
  prevention?: string;
  fix_status?: 'applied_verified' | 'applied_unverified' | 'proposed';
  verification?: string;
  draft?: string;
  actual_fix?: string;
  verified_rootcause?: string;
  verdict?: 'accept' | 'reject';
  feedback?: string;
  root_node_id?: string;
  root_analysis?: string;
  user_confirmed?: boolean;
  allow_pending_drafts?: boolean;
  settlement_action?: 'chip_case_settled' | 'skip_settlement';
  caller?: string;
  callee?: string;
  purpose?: string;
  call_result?: string;
}

// ── xts_* 任务白名单（集中声明：被 ledger / complete / guard 多处引用）──
/** 完成证据门槛：complete 时校验 result 含可核验证据（全组基础 ≥15 字符；xts_verify / xts_compile 另加严） */
const XTS_EVIDENCE_TASKS = new Set(['xts_config', 'xts_init', 'xts_compile', 'xts_verify']);
/** 门4延后写 done：complete 只提交待验收（reviewing），verify accept 时才写 done 落盘（xts_verify 为链尾节点，无下游阻塞） */
const XTS_GATE4_DEFER_TASKS = new Set(['xts_verify']);
/** 还会进门4验收的状态：这些状态下 xts_verify 的台账只暂存，accept 时才转正；failed/skipped/cancelled 照常即时落盘 */
const GATE4_DEFER_STATES = new Set<TaskState>(['pending', 'ready', 'running', 'reviewing']);

/**
 * conductor_dispatch: 调度执行工具
 *
 * 从任务图中选取下一个就绪节点，按 executor 与 task 给出明确的下一步动作建议。
 *
 * 注意：本工具不直接执行子任务（避免阻塞 OpenCode 主循环），
 * 而是返回"该执行什么"的指令，由 conductor agent 调用对应工具（oh_compile / oh_verify / scaffold 等）。
 */
const TOOL_DESCRIPTION = `conductor 调度执行：从任务图中选取下一个就绪节点并给出执行指令。

模式：
- next: 选取下一个该执行的节点（按优先级 + 资源可用性）
- ready: 列出所有就绪节点（不调度，供用户选择）
- complete: 标记某节点为 done，并返回下一个该执行的节点（xts_verify 例外：仅提交待验收 reviewing，门4 accept 后才写 done）
- fail: 标记某节点为 failed，触发失败恢复策略选择
- block: 标记某节点为 blocked（等待资源/用户确认）
- ledger: 写入该节点台账（同时落盘 ledger.md 累积日志 + ledger/<nodeId>-<task>.md 单节点详情）。每节点完成时调用一次，勿手写文件、勿批量补写。upstream_debt_json 参数记录跨节点修复（下游修复上游遗漏时同时向根因节点台账追加 upstream_debt 记录）。
- captureCase: 捕获一条非平凡修复经验为案例草稿。节点内编译/验证/复检修复成功后即调（不限于 dispatch(fail)）。自动 skill 覆盖检查 + 相似去重，落盘到 cases/<chip>/.drafts/<phase>/ 并刷新 INDEX。时序纪律：修复已执行且验证通过后才调（fix_status=applied_verified + verification）；fail 处置中/修复未验证时捕获的草稿为 provisional，验证后须 reconcileCase 回写。
- reconcileCase: 修复验证通过后回写 provisional 草稿：末尾追加「## 回写」段（实际修复/修正根因/验证证据），状态行改为 reconciled，不改原正文。仅接受本 run + 本节点名下草稿。
- verify: 人工验收（门 4）。agent 认为全跑完后呈现产物由人确认：accept（无 node_id=批量签收所有 done/reviewing 待验收节点 / 带 node_id=签收单个，reviewing 节点此刻才写 done）/ reject（带 node_id+feedback，节点 done/reviewing→ready 重开，下游自动级联降级，反馈注入下次执行指令）。accept 必须传 user_confirmed=true（防 agent 自评闭环）。

执行方（node executor，executor 字段合法值）：
- conductor-direct → conductor 直接调执行型工具（scaffold/oh_compile/oh_verify/oh_jlink_flash...）
- code-agent → subagent(agent="code-agent", ...) 委派 code-agent 子 Agent（读 Skill + 平台文档 → write/edit → 静态校验 → 返回交接协议）
子 Agent（经 subagent 由 conductor/code-agent 调，非 node executor 字段）：
- code-reviewer（代码检视）、build-fix（编译修复）、test-verifier（设备测试）

XTS 任务组（与芯片适配同层级，4 主任务）：
- xts_config → edit/read + oh_set（force_link_libs / build_xts / 链接脚本 zinitcall 段）
- xts_init → read/edit（验证 OHOS_SystemInit 入口 / SystemInitTask 栈 / hctest 注册）
- xts_compile → code-agent 委派（oh_compile build_xts=true + 编译修复循环）
- xts_verify → code-agent 委派（烧录+采集+报告+验证修复循环）`;

const TOOL_INPUT = {
    type: 'object' as const,
    properties: {
      run_id: { type: 'string', description: '任务图运行 ID（由 conductor_plan 返回）' },
      action: { type: 'string', enum: ['next', 'ready', 'complete', 'fail', 'block', 'ledger', 'captureCase', 'reconcileCase', 'verify', 'logAgentCall'], description: '调度动作：next=取下一个, ready=列就绪, complete=标记完成, fail=标记失败, block=标记阻塞, ledger=写节点台账, captureCase=捕获修复草稿, reconcileCase=回写修复验证后的草稿, verify=人工验收, logAgentCall=记 subagent 委派到调用流' },
      node_id: { type: 'string', description: 'complete/fail/block 动作时，要标记的节点 ID' },
      result: { type: 'string', description: 'complete/fail 时附带的执行结果摘要（如编译产物路径、错误信息）' },
      resume: { type: 'boolean', description: 'next 动作：是否从上次中断处恢复（加载 checkpoint）。默认 false' },
      // ledger 动作参数（每节点完成时调用一次）
      executor: { type: 'string', description: 'ledger 动作：执行方（code-agent / conductor-direct）' },
      status: { type: 'string', enum: ['pass', 'warn', 'fail', 'skip'], description: 'ledger 动作：复检状态' },
      files_json: { type: 'string', description: 'ledger 动作：修改文件列表 JSON 数组，如 [{"path":"a.c","action":"create","summary":"入口","reason":"初始化"}]。无修改传 []' },
      review_result: { type: 'string', description: 'ledger 动作：Review Agent 检视结果摘要' },
      directory_compliance: { type: 'string', description: 'ledger 动作：目录合规自检结果（如 all_in_whitelist）' },
      compile_status: { type: 'string', description: 'ledger 动作：编译状态摘要（如 "success (128515 bytes)" / "skipped"）' },
      conductor_review: { type: 'string', description: 'ledger 动作：Conductor 架构级复检结果（如 通过）' },
      downstream_notes_json: { type: 'string', description: 'ledger 动作：下游节点需知 JSON 字符串数组，如 ["CP1: 工具链就绪"]' },
      notes_json: { type: 'string', description: 'ledger 动作：规格外发现/告警 JSON 字符串数组' },
      key_params_json: { type: 'string', description: 'ledger 动作：关键参数 JSON 对象，如 {"arch":"armv7e-m"}' },
      review_report: { type: 'string', description: 'ledger 动作：完整检视报告 markdown（含逐条 issue）。追加到单节点台账文件末尾 ## 检视报告 段，补全留痕' },
      upstream_debt_json: { type: 'string', description: 'ledger 动作：上游债 JSON 数组。下游节点编译/验证时修复了上游节点遗漏时记录，如 [{"root_node_id":"<上游节点ID>","file":"path/to/file","omission":"遗漏描述","fix_applied":"实际修复"}]。工具同时向每个根因节点的单节点台账追加 upstream_debt 记录' },
      // captureCase 动作参数（每条非平凡修复调一次）
      case_phase: { type: 'string', enum: ['compile', 'runtime', 'flash', 'xts', 'common'], description: 'captureCase 动作：错误所属阶段 compile/runtime/flash/xts/common' },
      coverage: { type: 'string', enum: ['not_covered', 'covered_not_triggered', 'covered_wrong'], description: 'captureCase 动作：skill 覆盖场景——not_covered=skill没覆盖 / covered_not_triggered=skill覆盖了但执行没触发 / covered_wrong=skill覆盖了但内容不对' },
      skill_name: { type: 'string', description: 'captureCase 动作：covered_* 时必填，涉及的 skill 名' },
      symptom: { type: 'string', description: 'captureCase 动作：问题表象（报错信息/崩溃现象）' },
      rootcause: { type: 'string', description: 'captureCase 动作：技术根因分析' },
      fix: { type: 'string', description: 'captureCase 动作：正确修复方案（markdown 列表，每项一行）' },
      prevention: { type: 'string', description: 'captureCase 动作：如何避免（检查项/约束）' },
      fix_status: { type: 'string', enum: ['applied_verified', 'applied_unverified', 'proposed'], description: 'captureCase 动作：修复状态。applied_verified=修复已执行且验证通过(须附 verification 证据)；applied_unverified=已执行未验证；proposed=仅有候选方案未执行。缺省视为 proposed' },
      verification: { type: 'string', description: 'captureCase 动作：fix_status=applied_verified 时必填，验证证据一句话(如"重烧后 idle wfi IPSR=0 无 HardFault")' },
      draft: { type: 'string', description: 'reconcileCase 动作：要回写的草稿文件名或相对路径（须为本 run 本节点名下草稿）' },
      actual_fix: { type: 'string', description: 'reconcileCase 动作：实际采用的修复（追加到草稿回写段）' },
      verified_rootcause: { type: 'string', description: 'reconcileCase 动作：修正后的根因，可含「已证实:…/待验证:…」两段（追加到草稿回写段）' },
      // verify 动作参数（人工验收，门 4）
      verdict: { type: 'string', enum: ['accept', 'reject'], description: 'verify 动作：accept=签收 / reject=驳回重开' },
      feedback: { type: 'string', description: 'verify 动作：reject 时的驳回理由（人工）；accept 时可作签收备注' },
      root_node_id: { type: 'string', description: 'verify reject：根因节点 ID（缺陷真正出处，由 conductor 分析得出）。省略=症状即根因；提供则重开根因并级联到症状' },
      root_analysis: { type: 'string', description: 'verify reject：根因分析（为什么是 root_node_id，供返工参考）' },
      user_confirmed: { type: 'boolean', description: 'verify accept 必填：必须为 true。仅当已通过 ask_user_question 工具向用户呈现产物并获得用户确认后才设 true。禁止 agent 自行设 true（自评闭环）' },
      allow_pending_drafts: { type: 'boolean', description: 'verify accept（批量）可选：仅当用户经 question 明确选择保留本 run 草稿后传 true（草稿晋升必须用户决策，conductor 不代办）。默认 false——accept 拦截有未处置草稿的 run，强制先问用户' },
      settlement_action: { type: 'string', enum: ['chip_case_settled', 'skip_settlement'], description: 'complete（全完成收口）可选：显式沉淀收尾动作，替代 result 魔法子串。chip_case_settled=维度 B 已收尾（gen-lib 跑完或用户跳过维度 B）；skip_settlement=全量跳过沉淀强制闭环' },
      // logAgentCall 动作参数（conductor 级 subagent 委派记录）
      caller: { type: 'string', description: 'logAgentCall: 调用方（conductor / code-agent 等）' },
      callee: { type: 'string', description: 'logAgentCall: 被调 subagent（code-agent / code-reviewer / build-fix / test-verifier）' },
      purpose: { type: 'string', description: 'logAgentCall: 委派目的（如 编译后检视/设备测试）' },
      call_result: { type: 'string', description: 'logAgentCall: 委派结果摘要（如 pass(2 warn)）' },
    },
    required: ['run_id', 'action'],
    additionalProperties: false,
  };

export function createTool(location: string) {
  return {
    name: 'conductor_dispatch',
    description: TOOL_DESCRIPTION,
    input: TOOL_INPUT,
    async execute(args: DispatchArgs, context: V2ToolContext) {
      void context;
      return dispatchAction(args, location);
    },
  };
}

type ToolResult = { title?: string; output: string; metadata?: Record<string, unknown> };

/** 工具动作分发表（各 handler 已按动作拆分） */
const ACTION_HANDLERS: Record<string, (a: DispatchArgs, w: string, g: TaskGraph) => ToolResult | Promise<ToolResult>> = {
  ready: (a, w, g) => handleReady(g, w),
  ledger: (a, w, g) => handleLedger(a, w, g),
  captureCase: (a, w, g) => handleCaptureCase(a, w, g),
  reconcileCase: (a, w, g) => handleReconcileCase(a, w, g),
  verify: (a, w, g) => handleVerify(a, w, g),
  logAgentCall: (a, w, g) => handleLogAgentCall(a, w, g),
  complete: (a, w, g) => handleComplete(a, w, g),
  fail: (a, w, g) => handleFail(a, w, g),
  block: (a, w, g) => handleBlock(a, w, g),
};

/** 动作分发（从 createTool 抽出，控制单函数长度/复杂度） */
async function dispatchAction(args: DispatchArgs, location: string): Promise<{ content: string }> {
  const worktree = resolveWorktree({ directory: location });
  const graph = loadGraph(worktree, args.run_id);
  if (!graph) {
    return toContent(errorResult(`run_id=${args.run_id} 不存在。可用：${listRuns(worktree).slice(-5).join(', ') || '（无）'}`));
  }
  const handler = ACTION_HANDLERS[args.action];
  if (handler) {
    return toContent(await handler(args, worktree, graph));
  }
  // action: next（默认）：首次 next 生成写入作用域基线（早于任何节点执行），resume 复用
  await ensureWriteScopeBaseline(worktree, graph.id);
  return toContent(nextAfterUpdate(graph, worktree, args.resume ? '从 checkpoint 恢复' : '调度下一个'));
}

function handleReady(graph: TaskGraph, worktree: string): { title: string; output: string; metadata: Record<string, unknown> } {
  const orphanWarning = warnOrphanLedgerFiles(worktree, graph);
  const staleWarning = warnStaleRunning(graph);
  const ready = findReadyNodes(graph);
  if (ready.length === 0) {
    const stats = progressStats(graph);
    return {
      title: '无就绪节点',
      output: formatStats(graph.id, graph.name, stats) + `\n\n当前无 pending 且依赖已完成的节点。可能：\n- 所有节点已 done\n- 有 failed 节点阻塞\n- 有 blocked 节点等待资源` + orphanWarning + staleWarning,
      metadata: { action: 'ready', run_id: graph.id, ready_count: 0, stats },
    };
  }
  const lines = ready.map((n, i) => formatNodeLine(n, i + 1));
  return {
    title: `${ready.length} 个就绪节点`,
    output: formatStats(graph.id, graph.name, progressStats(graph)) + '\n\n就绪节点：\n' + lines.join('\n') + orphanWarning + staleWarning,
    metadata: { action: 'ready', run_id: graph.id, ready_count: ready.length, ready_nodes: ready.map((n) => n.id) },
  };
}

/** running 超时检测：state_changed_at 距今 > 4h 的 running 节点提示疑似中断遗留（snwz VC 卡 16h 教训）。
 *  旧图节点无 state_changed_at 字段 → 不误报 */
/** 解析 state_changed_at（datetime.ts 生成的北京时间墙上时间，固定 +08）。
 *  显式携带时区偏移，防止在非 +08 时区机器上被按本地时区解析，导致 4h 超时判定偏移一个时区差 */
function parseStateTime(s: string): Date {
  return new Date(`${s.replace(' ', 'T')}+08:00`);
}

function warnStaleRunning(graph: TaskGraph): string {
  const STALE_MS = 4 * 60 * 60 * 1000;
  const stale = Array.from(graph.nodes.values()).filter((n) => {
    if (n.state !== 'running' || !n.state_changed_at) {
      return false;
    }
    const t = parseStateTime(n.state_changed_at);
    return !Number.isNaN(t.getTime()) && Date.now() - t.getTime() > STALE_MS;
  });
  if (stale.length === 0) {
    return '';
  }
  const items = stale.map((n) => {
    const hours = Math.floor((Date.now() - parseStateTime(n.state_changed_at!).getTime()) / 3600000);
    return `- ${n.id}（${n.task}，已 ${hours}h，state_changed_at=${n.state_changed_at}）`;
  });
  return `\n\n⚠ 以下节点 running 超 4 小时无状态变更，疑为会话中断遗留（请人工核对该节点实际进度后决定续跑或落账失败）：
${items.join('\n')}`;
}

/** 台账-图一致性检查：ledger/<id>-<task>.md 引用的节点不在当前图中（中途换图/计划修订遗留）→ 提醒人工核对，防幽灵记录误导审查。
 *  与图中节点按 "{id}-{task}" 全名精确比对——不以首个'-'切分，节点 ID/任务名含 '-' 时切分法会误报 */
function warnOrphanLedgerFiles(worktree: string, graph: TaskGraph): string {
  const dir = path.join(resolveRunDir(worktree, graph.id), LEDGER_NODE_DIR);
  if (!fs.existsSync(dir)) {
    return '';
  }
  const known = new Set(Array.from(graph.nodes.values()).map((n) => `${n.id}-${n.task}`));
  const orphans = fs.readdirSync(dir)
    .filter((f) => f.endsWith('.md'))
    .map((f) => f.slice(0, -3))
    .filter((name) => !known.has(name));
  return orphans.length > 0
    ? `\n\n⚠ 台账孤儿文件（节点不在当前图中，疑为换图/计划修订遗留，审查时勿当作有效记录）: ${orphans.join(', ')}`
    : '';
}

function handleLedger(args: DispatchArgs, worktree: string, graph: TaskGraph): { title: string; output: string; metadata: Record<string, unknown> } {
  if (!args.node_id) {
    return errorResult('ledger 动作需要 node_id');
  }
  const node = graph.nodes.get(args.node_id);
  if (!node) {
    return errorResult(`节点 ${args.node_id} 不存在`);
  }

  // 解析 JSON 字段（容错：空/非法 → 默认值）
  const files = parseJsonArray<LedgerFileEntry>(args.files_json, []);
  const downstreamNotes = parseJsonArray<string>(args.downstream_notes_json, []);
  const notes = parseJsonArray<string>(args.notes_json, []);
  const keyParams = parseJsonObject<Record<string, string>>(args.key_params_json, {});
  const upstreamDebts = parseJsonArray<UpstreamDebt>(args.upstream_debt_json, []);

  const executor = args.executor ?? node.executor ?? 'conductor-direct';
  const gate = reviewSkipGate(args, node, graph, executor, files);
  if (gate) {
    return gate;
  }

  const entry: LedgerEntry = {
    nodeId: node.id,
    nodeName: node.name,
    task: node.task,
    executor,
    status: args.status ?? 'pass',
    // 轮次：单节点台账已有条目数 + 1。门4暂存期间详情文件尚无条目（恒为 1），
    // 多轮暂存的轮次由转正合并逻辑取最大值
    round: nextLedgerRound(nodeLedgerPath(worktree, args.run_id, node.id, node.task)),
    files,
    reviewResult: args.review_result,
    directoryCompliance: args.directory_compliance,
    compileStatus: args.compile_status,
    conductorReview: args.conductor_review,
    downstreamNotes,
    notes,
    keyParams: Object.keys(keyParams).length > 0 ? keyParams : undefined,
    reviewReport: args.review_report,
    upstreamDebts: upstreamDebts.length > 0 ? upstreamDebts : undefined,
  };

  // xts_verify 门4延后落台账：自身条目暂存到节点字段（随 graph.json 持久化，跨调用/跨会话不丢），
  // verify accept 时才转正写入台账文件——门4通过前台账中无本节点完成记录。
  // 已 done（已验收）节点补写详情走正常落盘。
  // 仅对会进门4的状态延迟落盘；failed/skipped/cancelled 不会再验收，照常即时落盘
  if (XTS_GATE4_DEFER_TASKS.has(node.task) && GATE4_DEFER_STATES.has(node.state)) {
    // 多轮合并暂存（防覆盖）：重试各轮的 ledger 依次合并进暂存条目——files 按路径并集、notes 追加、round 递增。
    // 此前为整体覆盖，末轮 files_json=[] 会把前几轮申报的修改清单清空（"多轮修复只留末轮空清单"）
    const prevPending = parsePendingEntry(node.pending_ledger_json);
    if (prevPending) {
      entry.round = (prevPending.round ?? 1) + 1;
    }
    node.pending_ledger_json = JSON.stringify(prevPending ? mergeLedgerEntries(prevPending, entry) : entry);
    saveGraph(worktree, graph);

    // 上游债照常落盘（写的是根因节点台账，与本节点验收时机无关）
    const stagedDebts = summarizeDebtRecords(appendUpstreamDebts(worktree, args, graph, node, upstreamDebts));
    const debtSummary = stagedDebts.summary;
    return {
      title: `台账已暂存（待门4验收）: ${node.id}`,
      output: `节点 ${node.id}（${node.name}）为 xts_verify——台账延后到门4验收通过后落盘：
- 暂存位置: 节点字段 pending_ledger_json（随 graph.json 持久化，不会丢失）
- 台账文件（ledger.md / ledger/${node.id}-${node.task}.md）暂无本节点记录${debtSummary}

下一步：
- conductor_dispatch(action=complete, run_id=${graph.id}, node_id=${node.id}, result="<摘要>")  # 转入待验收
- 门4 accept 时台账自动转正落盘，无需再调 ledger`,
      metadata: {
        action: 'ledger',
        run_id: graph.id,
        node_id: node.id,
        ledger_deferred: true,
        // 与正常分支（ledgerResult）保持字段形状一致：门4 accept 转正后才会生成文件
        ledger_file: null,
        node_file: null,
        upstream_debt_count: stagedDebts.written.length || undefined,
        upstream_debt_ignored_count: stagedDebts.ignored.length || undefined,
        upstream_debt_nodes: stagedDebts.written.length > 0 ? stagedDebts.written.map((r) => r.rootId) : undefined,
      },
    };
  }

  const ledgerFile = appendLedger(worktree, args.run_id, entry);
  const nodeFile = nodeLedgerPath(worktree, args.run_id, node.id, node.task);
  const debtRecords = appendUpstreamDebts(worktree, args, graph, node, upstreamDebts);
  return ledgerResult(graph, node, ledgerFile, nodeFile, debtRecords);
}

/** ledger 门禁：conductor-direct 节点改了文件但 Review Agent 被跳过 → 拒绝（豁免节点见 dag.ts REVIEW_EXEMPT_TASKS 表）。
 *  豁免声明只认 review_result（与 status 检查8 的台账 Review Agent 结果行同源），须同时含跳过语义与该节点登记的产物标识。 */
function reviewSkipGate(
  args: DispatchArgs,
  node: TaskNode,
  graph: TaskGraph,
  executor: string,
  files: LedgerFileEntry[],
): { title: string; output: string; metadata: Record<string, unknown> } | null {
  const reviewResult = args.review_result ?? '';
  // 锚定开头或显式"跳过检视"，防"跳过 2 项风格意见"这类正常摘要被误判为跳过申报
  const skipDeclared = /^(跳过|skip)/i.test(reviewResult.trim()) || reviewResult.includes('跳过检视');
  const reviewExempt = isReviewExempt(node.task, args.review_result);
  if (executor !== 'conductor-direct' || files.length === 0 || !skipDeclared || reviewExempt) {
    return null;
  }
  return errorResult(`conductor-direct 节点 ${node.id} 修改了 ${files.length} 个文件，Review Agent 不可跳过。

必须先调 code-reviewer 子 Agent（Mode A 适配模式）检视修改文件：
  subagent(agent="code-reviewer", description="${node.id}-review", prompt=...)
传入：node_id=${node.id}、system_level=${graph.system_level}、修改文件清单=${files.map(f=>f.path).join(', ')}

检视报告经 ledger 动作 review_report 参数落盘。
唯一豁免：CP1 节点经 scaffold 生成标准骨架（review_report 注明「跳过：CP1 scaffold 模板产物」）。
Conductor 架构级复检（步骤 5）不可替代代码级检视（步骤 4）——维度不同。`);
}

/** 解析门4暂存台账（缺失/损坏返回 null，交由调用方按无暂存处理） */
function parsePendingEntry(raw: string | undefined): LedgerEntry | null {
  if (!raw) {
    return null;
  }
  try {
    return JSON.parse(raw) as LedgerEntry;
  } catch {
    return null;
  }
}

/** 门4多轮暂存合并：files 按路径并集（后轮同路径覆盖元数据），notes 追加，
 *  评审批段取最新非空，keyParams 后轮覆盖，round 取最大 */
function mergeLedgerEntries(prev: LedgerEntry, next: LedgerEntry): LedgerEntry {
  const byPath = new Map(prev.files.map((f) => [f.path, f]));
  for (const f of next.files) {
    byPath.set(f.path, f);
  }
  return {
    ...next,
    files: [...byPath.values()],
    notes: [...(prev.notes ?? []), ...(next.notes ?? [])],
    // 评审批段取最新非空：后轮未提供或传空串时不回退清空前轮有效内容（|| 而非 ??）
    reviewResult: next.reviewResult || prev.reviewResult,
    directoryCompliance: next.directoryCompliance || prev.directoryCompliance,
    compileStatus: next.compileStatus || prev.compileStatus,
    conductorReview: next.conductorReview || prev.conductorReview,
    keyParams: { ...(prev.keyParams ?? {}), ...(next.keyParams ?? {}) },
    reviewReport: next.reviewReport || prev.reviewReport,
    round: Math.max(prev.round ?? 1, next.round ?? 1),
  };
}

/** 单条上游债的落账结果（供输出如实区分已写入/重复忽略——防"已追加"误报） */
interface DebtRecordOutcome {
  rootId: string
  file: string
  duplicated: boolean
}

/** 拆分上游债落账结果并生成如实汇总文本 */
function summarizeDebtRecords(records: DebtRecordOutcome[]): {
  written: DebtRecordOutcome[]
  ignored: DebtRecordOutcome[]
  summary: string
} {
  const written = records.filter((r) => !r.duplicated);
  const ignored = records.filter((r) => r.duplicated);
  const parts: string[] = [];
  if (written.length > 0) {
    parts.push(`已追加 ${written.length} 条到根因节点台账: ${written.map((r) => r.rootId).join(', ')}`);
  }
  if (ignored.length > 0) {
    parts.push(`重复上报已忽略 ${ignored.length} 条（${ignored.map((r) => r.rootId).join(', ')}——上游台账已有同文件+下游签名记录）`);
  }
  return { written, ignored, summary: parts.length > 0 ? `\n- 上游债记录: ${parts.join('；')}` : '' };
}

/** 跨节点上游债留痕：向每个根因节点的单节点台账追加 upstream_debt 记录（根因不存在记 warning 不阻断） */
function appendUpstreamDebts(
  worktree: string,
  args: DispatchArgs,
  graph: TaskGraph,
  node: TaskNode,
  upstreamDebts: UpstreamDebt[],
): DebtRecordOutcome[] {
  const outcomes: DebtRecordOutcome[] = [];
  for (const debt of upstreamDebts) {
    const upstreamNode = graph.nodes.get(debt.root_node_id);
    if (!upstreamNode) {
      // 根因节点不存在 → 记 warning 不阻断
      continue;
    }
    const df = appendUpstreamDebtRecord(
      worktree,
      args.run_id,
      { id: upstreamNode.id, name: upstreamNode.name, task: upstreamNode.task },
      { id: node.id, name: node.name },
      debt,
    );
    outcomes.push({ rootId: debt.root_node_id, file: df.file, duplicated: df.duplicated });
  }
  return outcomes;
}

/** ledger 结果组装 */
function ledgerResult(
  graph: TaskGraph,
  node: TaskNode,
  ledgerFile: string,
  nodeFile: string,
  debtRecords: DebtRecordOutcome[],
): { title: string; output: string; metadata: Record<string, unknown> } {
  const { written, ignored, summary: debtSummary } = summarizeDebtRecords(debtRecords);
  return {
    title: `台账已写入: ${node.id}`,
    output: `节点 ${node.id}（${node.name}）台账已落盘：
- 累积日志: ledger.md（追加）
- 单节点详情: ledger/${node.id}-${node.task}.md（覆盖）${debtSummary}

下一步：
- conductor_dispatch(action=complete, run_id=${graph.id}, node_id=${node.id}, result="<摘要>")`,
    metadata: {
      action: 'ledger',
      run_id: graph.id,
      node_id: node.id,
      ledger_file: ledgerFile,
      node_ledger_file: nodeFile,
      upstream_debt_count: written.length || undefined,
      upstream_debt_ignored_count: ignored.length || undefined,
      upstream_debt_nodes: written.length > 0 ? written.map((r) => r.rootId) : undefined,
    },
  };
}

function handleCaptureCase(args: DispatchArgs, worktree: string, graph: TaskGraph): { title: string; output: string; metadata: Record<string, unknown> } {
  const gate = captureCaseGate(args, graph);
  if (gate) {
    return gate;
  }
  const node = graph.nodes.get(args.node_id!);
  if (!node) {
    return errorResult(`节点 ${args.node_id} 不存在`);
  }

  const phase = args.case_phase!;
  const symptom = args.symptom!.trim();
  const rootcause = args.rootcause!.trim();
  const fix = args.fix!.trim();
  const prevention = (args.prevention ?? '').trim();
  const coverage = args.coverage!;
  const skillName = (args.skill_name ?? '').trim();

  // 1) no-fix 过滤：干净执行/无需修复不记录（根治 common/ 噪声）
  const NO_FIX_RE = /无需修复|干净执行|no\s*fix|clean|未修改|无改动|无修复|一次(?:性|成功)生成/i;
  if (!fix || NO_FIX_RE.test(fix) || NO_FIX_RE.test(symptom)) {
    return {
      title: `无需修复，不记录: ${node.id}`,
      output: `节点 ${node.id} 的 fix="${fix.slice(0, 40)}" 判定为无需修复（干净执行），captureCase 不记录。\ncases 只沉淀非平凡修复经验。`,
      metadata: { action: 'captureCase', run_id: graph.id, node_id: node.id, phase, result: 'no_fix_skipped' },
    };
  }

  // 2) 根因占位过滤：根因占位词（精确匹配）或单字符垃圾不记录，防占位草稿污染 .drafts。
  const ROOTCAUSE_PLACEHOLDER_RE = /^(无|待查|待补充|未知|暂无|未发现|未定位|不清楚|待定|todo|tbd|n\/?a|none)$/i;
  if (ROOTCAUSE_PLACEHOLDER_RE.test(rootcause) || rootcause.trim().length < 2) {
    return {
      title: `根因占位，不记录: ${node.id}`,
      output: `节点 ${node.id} 的 rootcause="${rootcause.slice(0, 40)}" 判定为占位/无信息量，captureCase 不记录。\ncases 只沉淀具备真实根因的修复经验。`,
      metadata: { action: 'captureCase', run_id: graph.id, node_id: node.id, phase, result: 'rootcause_placeholder_skipped' },
    };
  }

  const keywords = extractKeywords(symptom, rootcause);
  const fixStatus = args.fix_status ?? 'proposed';
  const fixMenuHit = FIX_MENU_RE.test(args.fix ?? '');
  const verified = fixStatus === 'applied_verified';
  const draftStatus: CaseDraftStatus = verified ? 'verified' : 'provisional';
  const banner = verified
    ? ''
    : fixStatus === 'applied_unverified'
      ? '⚠ 修复已执行未验证，验证通过后须 reconcileCase 回写实际修复与修正根因'
      : '⚠ 根因与修复为捕获时刻假说，实际修复以节点台账与回写段为准';
  const hypothesisWarn = !verified && HYPOTHESIS_RE.test(rootcause);
  const casesRoot = path.join(worktree, CASES_DIR);
  // chip 可能来自 PROJECT.md 文本或 LLM 生成的 nodes JSON → 先净化为单层目录名，防目录穿越写出 cases/
  const chip = safePathSegment(graph.params?.chip ?? (node.params?.chip as string) ?? 'unknown', 'unknown');
  const draftsPhaseDir = path.join(casesRoot, chip, '.drafts', phase);
  fs.mkdirSync(draftsPhaseDir, { recursive: true });

  // 3) skill-cover grep（信息性，不跳过）：返回命中关键词，助 agent 分类 + 一致性校验
  const skillCover = checkSkillCover(worktree, node, keywords);

  // 4) 每次新建草稿（不跨节点自动追加，消除 mash；合并交给 /feedback preview 时处理）
  const slug = makeSlug(symptom, rootcause);
  // 时间戳保留到秒（原先仅到分，同分钟内同 slug 的两次捕获会互相覆盖）
  const ts = new Date().toISOString().replace(/[:.]/g, '').slice(0, 19);
  const draftFile = path.join(draftsPhaseDir, `${ts}-${slug}.md`);
  const body = formatCaseDraft(node, graph, phase, symptom, rootcause, fix, prevention, coverage, skillName, skillCover.hits, skillCover.skill, draftStatus, banner);
  try {
    fs.writeFileSync(draftFile, body, 'utf-8');
  } catch (e: unknown) {
    return errorResult(`案例草稿写入失败: ${draftFile}\n${e instanceof Error ? e.message : String(e)}`);
  }

  // 成功落盘即累计 case 捕获数，随 graph 落盘
  node.case_captured = (node.case_captured ?? 0) + 1;
  saveGraph(worktree, graph);

  return captureCaseResult(graph, node, phase, coverage, skillName, keywords, skillCover, chip, ts, slug, fixStatus, draftStatus, banner, fixMenuHit, hypothesisWarn);
}

/** 修复验证通过后回写 provisional 草稿 */
function handleReconcileCase(args: DispatchArgs, worktree: string, graph: TaskGraph): { title: string; output: string; metadata: Record<string, unknown> } {
  const gate = reconcileCaseGate(args, graph);
  if (gate) {
    return gate;
  }
  const node = graph.nodes.get(args.node_id ?? '');
  if (!node) {
    return errorResult(`节点 ${args.node_id} 不存在`);
  }
  const resolved = resolveReconcileTarget(worktree, graph, node.id, args.draft ?? '');
  if ('error' in resolved && resolved.error) {
    return resolved.error;
  }
  const target = resolved.target!;
  let text: string;
  try {
    text = fs.readFileSync(target.absPath, 'utf-8');
  } catch (e: unknown) {
    return errorResult(`草稿读取失败: ${target.rel}\n${e instanceof Error ? e.message : String(e)}`);
  }
  const ts = formatDateTime();
  const { updated, prevStatus } = buildReconcileUpdate(text.replace(/\r\n/g, '\n'), {
    actualFix: (args.actual_fix ?? '').trim(),
    verifiedRootcause: (args.verified_rootcause ?? '').trim(),
    verification: (args.verification ?? '').trim(),
    ts,
    runId: graph.id,
    nodeId: node.id,
    task: node.task,
  });
  try {
    fs.writeFileSync(target.absPath, updated, 'utf-8');
  } catch (e: unknown) {
    return errorResult(`草稿回写失败: ${target.rel}\n${e instanceof Error ? e.message : String(e)}`);
  }
  appendAgentTrace(worktree, graph.id, `- ✍ ${ts} reconcileCase node=${node.id} draft=${path.basename(target.rel)} status ${prevStatus}→reconciled`);
  return reconcileCaseResult(graph.id, node, target, prevStatus, (args.verification ?? '').trim());
}

/** reconcileCase 入参校验（返回 errorResult 或 null） */
function reconcileCaseGate(args: DispatchArgs, graph: TaskGraph): { title: string; output: string; metadata: Record<string, unknown> } | null {
  if (!args.node_id) {
    return errorResult('reconcileCase 动作需要 node_id');
  }
  if (!args.draft) {
    return errorResult('reconcileCase 动作需要 draft（草稿文件名或相对路径）');
  }
  if (!(args.actual_fix ?? '').trim()) {
    return errorResult('reconcileCase 动作需要 actual_fix（实际采用的修复）');
  }
  if (!(args.verified_rootcause ?? '').trim()) {
    return errorResult('reconcileCase 动作需要 verified_rootcause（修正后的根因，可含「已证实:…/待验证:…」两段）');
  }
  return null;
}

/** reconcileCase 目标草稿定位：仅在本 run 草稿清单内匹配 + 归属节点校验（禁止回写他人节点草稿） */
function resolveReconcileTarget(worktree: string, graph: TaskGraph, nodeId: string, draft: string): { target: DraftInfo; error?: undefined } | { target?: DraftInfo; error: { title: string; output: string; metadata: Record<string, unknown> } } {
  const drafts = scanDraftsForRun(worktree, graph.id);
  const wanted = draft.trim().replace(/\\/g, '/');
  const target = drafts.find((d) =>
    d.rel === wanted || d.rel.endsWith(wanted) || path.basename(d.rel) === path.basename(wanted));
  if (!target) {
    return { error: errorResult(`草稿不存在或不属于本 run: ${draft}${drafts.length > 0 ? `\n本 run 草稿：\n${drafts.map((d) => `  - ${d.rel}`).join('\n')}` : '（本 run 无草稿）'}`) };
  }
  if (target.nodeId !== nodeId) {
    return { error: errorResult(`草稿 ${target.rel} 归属节点 ${target.nodeId ?? '(未知)'}，与 node_id=${nodeId} 不一致——禁止回写他人节点草稿`) };
  }
  return { target };
}

/** 构造回写后的草稿正文（纯函数，R3 状态解析规则集中于此）：状态行整行替换 + 轨迹独立行 + 末尾回写段，不改原正文 */
function buildReconcileUpdate(body: string, input: {
  actualFix: string;
  verifiedRootcause: string;
  verification: string;
  ts: string;
  runId: string;
  nodeId: string;
  task: string;
}): { updated: string; prevStatus: DraftStatus } {
  const capturedAt = /^- \*\*捕获时间\*\*:[ \t]*(.+?)[ \t]*$/m.exec(body)?.[1] ?? '(未知)';
  const prevStatus = resolveDraftStatus(/^- \*\*状态\*\*:[ \t]*(.+?)[ \t]*$/m.exec(body)?.[1]);
  const trajLine = `- **状态轨迹**: ${prevStatus} @ ${capturedAt} → reconciled @ ${input.ts}`;
  // 状态行整行替换 + 轨迹独立行；无状态行的旧草稿插在 run_id 行后
  let updated: string;
  if (/^- \*\*状态\*\*:[^\n]*$/m.test(body)) {
    updated = body.replace(/^- \*\*状态\*\*:[^\n]*$/m, `- **状态**: reconciled\n${trajLine}`);
  } else {
    updated = body.replace(/^- \*\*run_id\*\*:[^\n]*$/m, (m0) => `${m0}\n- **状态**: reconciled\n${trajLine}`);
  }
  // 末尾追加回写段（原正文保留可审计）
  const section = `\n\n## 回写（${input.ts}）\n\n- **实际修复**: ${input.actualFix}\n- **修正后根因**: ${input.verifiedRootcause}\n- **验证证据**: ${input.verification || '（未提供）'}\n- **台账依据**: conductor/runs/${input.runId}/ledger/${input.nodeId}-${input.task}.md\n`;
  updated = updated.replace(/\n*$/, '\n') + section;
  return { updated, prevStatus };
}

/** reconcileCase 结果渲染 */
function reconcileCaseResult(runId: string, node: TaskNode, target: DraftInfo, prevStatus: DraftStatus, verification: string): { title: string; output: string; metadata: Record<string, unknown> } {
  return {
    title: `草稿已回写: ${node.id}`,
    output: `节点 ${node.id}（${node.name}）的草稿已完成回写（状态 ${prevStatus} → reconciled）：
- 草稿: ${target.rel}
- 回写段: 实际修复 / 修正后根因 / 验证证据${verification ? '' : '（验证证据未提供，建议补充）'} / 台账依据
- 原正文未改动（捕获时刻记录可审计）

后续：
- /feedback 晋升时以草稿末尾回写段为准，根因建议保持「已证实/待验证」两段结构
- 节点已 done 时 completion_check 的 provisional 检查项据此放行（处置标记仍走既有三闸流）`,
    metadata: {
      action: 'reconcileCase', run_id: runId, node_id: node.id,
      draft: target.rel, status: 'reconciled', previous_status: prevStatus,
    },
  };
}

/** captureCase 入参校验（返回 errorResult 或 null） */
function captureCaseGate(args: DispatchArgs, graph: TaskGraph): { title: string; output: string; metadata: Record<string, unknown> } | null {
  if (!args.node_id) {
    return errorResult('captureCase 动作需要 node_id');
  }
  if (!args.case_phase) {
    return errorResult('captureCase 动作需要 case_phase (compile/runtime/flash/xts/common)');
  }
  if (!args.coverage) {
    return errorResult('captureCase 动作需要 coverage (not_covered|covered_not_triggered|covered_wrong)');
  }
  if (!args.symptom || !args.rootcause || !args.fix) {
    return errorResult('captureCase 动作需要 symptom / rootcause / fix 三要素');
  }
  // applied_verified 必须附非空 verification
  if (args.fix_status === 'applied_verified' && !(args.verification ?? '').trim()) {
    return errorResult('applied_verified 需要 verification 证据（一句话验证证据，如"重烧后 idle wfi IPSR=0 无 HardFault"）。\n若修复尚未验证，请传 fix_status=applied_unverified 或省略 fix_status（按 proposed 处理，草稿为 provisional）。');
  }
  if ((args.coverage === 'covered_not_triggered' || args.coverage === 'covered_wrong') && !args.skill_name) {
    return errorResult(`coverage=${args.coverage} 需 skill_name（涉及的 skill）`);
  }
  if (!graph.nodes.get(args.node_id)) {
    return errorResult(`节点 ${args.node_id} 不存在`);
  }
  return null;
}

/** skill-cover grep：从 node.skill 直接定位 SKILL.md，返回正文包含的关键词（信息性，不跳过） */
function checkSkillCover(
  worktree: string,
  node: TaskNode,
  keywords: string[],
): { hits: string[]; skill: string } {
  if (!node.skill) {
    return { hits: [], skill: '' };
  }
  const skillDir = resolveSkillDir(node.skill, worktree);
  const skillFile = skillDir ? path.join(skillDir, 'SKILL.md') : '';
  if (!skillFile || !fs.existsSync(skillFile)) {
    return { hits: [], skill: '' };
  }
  const skillText = fs.readFileSync(skillFile, 'utf-8');
  const hits = keywords.filter((kw) => kw && skillText.includes(kw));
  return { hits, skill: node.skill };
}

/** captureCase 结果组装（含 not_covered 一致性警告） */
function captureCaseResult(
  graph: TaskGraph,
  node: TaskNode,
  phase: string,
  coverage: string,
  skillName: string,
  keywords: string[],
  skillCover: { hits: string[]; skill: string },
  chip: string,
  ts: string,
  slug: string,
  fixStatus: 'applied_verified' | 'applied_unverified' | 'proposed',
  draftStatus: CaseDraftStatus,
  banner: string,
  fixMenuHit: boolean,
  hypothesisWarn: boolean,
): { title: string; output: string; metadata: Record<string, unknown> } {
  // 一致性警告：agent 报 not_covered 但 grep 命中 → 提示复核（不阻断）
  let coverageWarn = '';
  if (coverage === 'not_covered' && skillCover.hits.length > 0) {
    coverageWarn = `⚠ agent 报 not_covered，但 skill ${skillCover.skill} 似含关键词 [${skillCover.hits.join(', ')}]，请复核 coverage 是否应为 covered_not_triggered/covered_wrong`;
  }
  const draftRel = `cases/${chip}/.drafts/${phase}/${ts}-${slug}.md`;
  const statusWarns: string[] = [];
  if (draftStatus === 'provisional') {
    statusWarns.push(`⚠ 本草稿为 provisional${fixStatus === 'applied_unverified' ? '（修复已执行未验证）' : '（根因/修复为捕获时刻假说）'}——修复执行并验证通过后，请调 reconcileCase 回写实际修复与修正根因：\n  conductor_dispatch(action=reconcileCase, run_id=${graph.id}, node_id=${node.id}, draft="${draftRel}", actual_fix="<实际修复>", verified_rootcause="<修正根因（已证实:…/待验证:…）>", verification="<验证证据>")`);
  }
  if (fixMenuHit && fixStatus !== 'applied_verified') {
    statusWarns.push('⚠ fix 文本命中未决菜单模式（多方案并列），已按非 verified 处理——实际选定并验证修复后须 reconcileCase 回写');
  }
  if (hypothesisWarn) {
    statusWarns.push('⚠ rootcause 含推断表述（可能是/疑似/推测等），建议分「已证实/待验证」两段或补充验证后重新捕获');
  }
  const statusWarn = statusWarns.length > 0 ? '\n' + statusWarns.join('\n') + '\n' : '';
  return {
    title: `案例草稿已创建: ${node.id} [${coverage}]${draftStatus === 'provisional' ? ' ⚠provisional' : ''}`,
    output: `节点 ${node.id}（${node.name}）的非平凡修复已沉淀为草稿：
- 草稿: ${draftRel}
- 阶段: ${phase}
- 状态: ${draftStatus}
- 覆盖场景: ${coverage}${skillName ? `（skill: ${skillName}）` : ''}
- skill-cover grep 命中: ${skillCover.hits.length > 0 ? skillCover.hits.join(', ') : '无'}
${coverageWarn ? coverageWarn + '\n' : ''}${statusWarn}草稿可传给 /feedback 审查（preview→人审→execute）；确认后生成 case 或 adaptation，不删除来源草稿。`,
    metadata: {
      action: 'captureCase', run_id: graph.id, node_id: node.id, phase, coverage,
      skill_name: skillName || undefined, result: 'created', draft: draftRel,
      draft_status: draftStatus, fix_status: fixStatus,
      fix_menu_hit: fixMenuHit || undefined, hypothesis_warn: hypothesisWarn || undefined,
      keywords, skill_cover_hits: skillCover.hits, coverage_warn: coverageWarn || undefined,
    },
  };
}

function handleVerify(args: DispatchArgs, worktree: string, graph: TaskGraph): { title: string; output: string; metadata: Record<string, unknown> } {
  if (!args.verdict) {
    return errorResult('verify 动作需要 verdict (accept|reject)');
  }
  if (args.verdict === 'reject') {
    return handleVerifyReject(args, worktree, graph);
  }
  if (args.verdict === 'accept') {
    return handleVerifyAccept(args, worktree, graph);
  }
  // verdict 类型为 'accept' | 'reject'，上述分支已穷尽；此行仅为满足规则，实际不可达
  return errorResult(`verify 动作无法识别 verdict: ${String(args.verdict)}`);
}

/** verify reject：驳回重开（根因回溯 + 级联降级 + 双节点留痕） */
function handleVerifyReject(args: DispatchArgs, worktree: string, graph: TaskGraph): { title: string; output: string; metadata: Record<string, unknown> } {
  const gate = verifyRejectGate(args, graph);
  if (gate) {
    return gate;
  }
  const node = graph.nodes.get(args.node_id!)!;
  // 根因回溯：root_node_id 由 conductor 分析得出；省略=症状即根因
  const rootId = args.root_node_id && args.root_node_id !== args.node_id ? args.root_node_id : null;
  const targetId = rootId ?? args.node_id!; // 返工目标
  const target = graph.nodes.get(targetId)!;
  // 重开前状态（done 或 reviewing），供文案如实标注实际转移
  const targetFrom: TaskState = target.state;

  // 1) 重开返工目标（done/reviewing→ready），demoteDownstream 级联降级下游（含症状节点，若根因在上游；
  //    reviewing 根因无下游传播史，无需降级）
  const statesBefore = new Map(Array.from(graph.nodes.values()).map((n) => [n.id, n.state] as const));
  const ok = transition(graph, targetId, 'ready');
  if (!ok) {
    return errorResult(`节点 ${targetId} 无法重开（${targetFrom}→ready 转移失败）`);
  }

  // 2) 标记症状节点（cascade 可能已 demote 它清了字段 → 重设，留痕"此完成被驳回"）
  node.review_status = 'rejected';
  node.rejection_feedback = args.feedback;
  // 2.5) 清除暂存台账（返工后重新产生；驳回记录照常落盘留痕）
  delete target.pending_ledger_json;
  if (node !== target) {
    delete node.pending_ledger_json;
  }

  // 3) 标记根因节点（若≠症状）：写修复请求，供 next 调度根因时注入执行指令
  if (rootId) {
    const root = graph.nodes.get(rootId);
    if (root) {
      root.rework_request = `${args.feedback}\n根因分析: ${args.root_analysis ?? '(未提供)'}\n(症状节点: ${args.node_id})`;
    }
  }
  saveGraph(worktree, graph);

  // 只统计本次由级联降级为 pending 的节点（原本就 pending 的无关节点不计入影响面）
  const demoted = Array.from(graph.nodes.values())
    .filter((n) => n.state === 'pending' && n.id !== targetId && statesBefore.get(n.id) !== 'pending')
    .map((n) => n.id);
  recordRejectTrace(worktree, args, graph, node, rootId, targetId, targetFrom, demoted);
  // 驳回联动草稿失效：本 run 症状节点/返工目标节点名下的未处置捕获草稿标注 superseded
  // （防"捕获→驳回→改方案"后草稿仍以被驳方案示人，误导 /feedback 审查——lctw P7 教训）
  const supersededDrafts = [
    ...markDraftsSuperseded(worktree, graph.id, args.node_id!, args.feedback ?? ''),
    ...(rootId && rootId !== args.node_id ? markDraftsSuperseded(worktree, graph.id, rootId, args.feedback ?? '') : []),
  ];
  if (supersededDrafts.length > 0) {
    appendAgentTrace(
      worktree,
      args.run_id!,
      `- ⚠ ${formatDateTime()} 驳回联动: ${supersededDrafts.length} 个案例捕获草稿已标注 superseded（${supersededDrafts.map((p) => path.basename(p)).join(', ')}）`,
    );
  }
  return rejectResult(args, graph, node, rootId, targetId, targetFrom, demoted);
}

/** 驳回联动草稿失效：扫描 .conductor/cases 下属本 run + 本节点的捕获草稿，末尾追加 superseded 标注。
 *  标注追加在文件末尾而非头部——parseDraftMeta 按文件首行解析 phase/coverage，头部插入会破坏 /feedback 解析 */
function markDraftsSuperseded(worktree: string, runId: string, nodeId: string, reason: string): string[] {
  const root = path.join(worktree, CASES_DIR);
  const marked: string[] = [];
  if (!fs.existsSync(root)) {
    return marked;
  }
  const runTag = `- **run_id**: ${runId}`;
  const nodeTag = `- **节点**: ${nodeId} (`;
  const walk = (dir: string): void => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        walk(p);
      } else if (e.name.endsWith('.md')) {
        const body = fs.readFileSync(p, 'utf-8');
        if (body.includes(runTag) && body.includes(nodeTag) && !body.includes('> ⚠ superseded')) {
          fs.appendFileSync(p, `\n\n> ⚠ superseded（${formatDateTime()}）: 节点被驳回重做，本草稿非最终方案，仅留历史。驳回理由: ${reason.trim() || '(未提供)'}\n`, 'utf-8');
          marked.push(p);
        }
      }
    }
  };
  walk(root);
  return marked;
}

/** verify reject 入参校验（返回 errorResult 或 null） */
function verifyRejectGate(args: DispatchArgs, graph: TaskGraph): { title: string; output: string; metadata: Record<string, unknown> } | null {
  if (!args.node_id) {
    return errorResult('verify reject 需要 node_id');
  }
  if (!args.feedback) {
    return errorResult('verify reject 需要 feedback（说明未达预期的原因）');
  }
  const node = graph.nodes.get(args.node_id);
  if (!node) {
    return errorResult(`节点 ${args.node_id} 不存在`);
  }
  if (node.state !== 'done' && node.state !== 'reviewing') {
    return errorResult(`verify reject 仅适用于 done/reviewing 节点（当前: ${node.state}）`);
  }
  // 根因回溯：root_node_id 由 conductor 分析得出；省略=症状即根因
  const rootId = args.root_node_id && args.root_node_id !== args.node_id ? args.root_node_id : null;
  const targetId = rootId ?? args.node_id; // 返工目标
  const target = graph.nodes.get(targetId);
  if (!target) {
    return errorResult(`根因节点 ${targetId} 不存在`);
  }
  if (target.state !== 'done' && target.state !== 'reviewing') {
    return errorResult(`返工目标 ${targetId} 非 done/reviewing（当前: ${target.state}），verify reject 仅重开已完成节点`);
  }
  return null;
}

/** verify reject 留痕：症状节点驳回记录 + 根因节点修复请求（ledger + checkpoint，append 式） */
function recordRejectTrace(
  worktree: string,
  args: DispatchArgs,
  graph: TaskGraph,
  node: TaskNode,
  rootId: string | null,
  targetId: string,
  targetFrom: TaskState,
  demoted: string[],
): void {
  const disposition = `${targetId} ${targetFrom}→ready 重开${demoted.length > 0 ? ` + 下游级联: ${demoted.join(', ')}` : '（无下游）'}`;

  // 症状节点：驳回记录
  appendLedger(worktree, args.run_id, {
    nodeId: node.id, nodeName: node.name, task: node.task,
    executor: 'conductor-direct (verify)', status: 'fail', files: [],
    event: 'rejected',
    notes: [
      `驳回理由(人工): ${args.feedback}`,
      `根因节点: ${rootId ?? '本节点'}`,
      `根因分析: ${args.root_analysis ?? '(未提供)'}`,
      `处置: ${disposition}`,
    ],
  });
  saveCheckpoint(worktree, args.run_id, args.node_id!, {
    reason: `人工驳回: ${args.feedback}`, node_state: node.state,
    review_status: 'rejected', root_node: rootId ?? 'self', analysis: args.root_analysis,
  });

  // 根因节点（若≠症状）：修复请求
  const root = rootId ? graph.nodes.get(rootId) : null;
  if (root) {
    appendLedger(worktree, args.run_id, {
      nodeId: root.id, nodeName: root.name, task: root.task,
      executor: 'conductor-direct (verify)', status: 'fail', files: [],
      event: 'rework_request',
      notes: [
        `修复请求: ${args.feedback}`,
        `症状节点: ${args.node_id}`,
        `根因分析: ${args.root_analysis ?? '(未提供)'}`,
        `处置: 本节点 ${targetFrom}→ready 重开，下游级联降级`,
      ],
    });
    saveCheckpoint(worktree, args.run_id, rootId!, {
      reason: `修复请求(源自 ${args.node_id} 驳回): ${args.feedback}`,
      node_state: 'ready', rework_request: true, analysis: args.root_analysis,
    });
  }
}

/** verify reject 结果组装 */
function rejectResult(
  args: DispatchArgs,
  graph: TaskGraph,
  node: TaskNode,
  rootId: string | null,
  targetId: string,
  targetFrom: TaskState,
  demoted: string[],
): { title: string; output: string; metadata: Record<string, unknown> } {
  const disposition = `${targetId} ${targetFrom}→ready 重开${demoted.length > 0 ? ` + 下游级联: ${demoted.join(', ')}` : '（无下游）'}`;
  const stats = progressStats(graph);
  const rootNode = rootId ? graph.nodes.get(rootId) : null;
  const rootName = rootNode?.name ?? rootId ?? '';
  const rootTask = rootNode?.task ?? '';
  return {
    title: `节点 ${args.node_id} 已驳回${rootId ? `（根因 ${rootId}）` : ''}`,
    output: `${formatStats(graph.id, graph.name, stats)}

⚠ 人工驳回节点 ${args.node_id}（${node.name}）${rootId ? `，根因定位 ${rootId}（${rootName}）` : '（症状即根因）'}：
- 驳回理由: ${args.feedback}
${args.root_analysis ? `- 根因分析: ${args.root_analysis}\n` : ''}- 处置: ${disposition}
- 驳回记录已追加到 ledger/${node.id}-${node.task}.md（症状）${rootId ? `\n- 修复请求已追加到 ledger/${rootId}-${rootTask}.md（根因）` : ''}
- ${targetId} ${targetFrom}→ready，agent 下次 next 拾取返工目标，执行指令首行见驳回/请求

下一步：
- conductor_dispatch(action=next, run_id=${graph.id})  # agent 回溯修复 ${targetId}`,
    metadata: {
      action: 'verify', run_id: graph.id, node_id: args.node_id, verdict: 'reject',
      root_node_id: rootId, demoted_downstream: demoted,
    },
  };
}

/** verify accept：签收（单节点 / 批量 run 闭环） */
function handleVerifyAccept(args: DispatchArgs, worktree: string, graph: TaskGraph): { title: string; output: string; metadata: Record<string, unknown> } {
  // 门 4 强制：必须 user_confirmed=true（防 agent 自评闭环）
  if (!args.user_confirmed) {
    return errorResult(`verify accept 需要用户确认（门 4 强制）。

你不得自评闭环。必须先：
1. 调 conductor_status(action="completion_check") 展示校验结果
2. 用 ask_user_question 工具向用户呈现关键产物（编译产物大小/烧录日志/XTS 通过率/报告路径）与各节点 checkpoint 摘要
3. 获得用户确认后，调 conductor_dispatch(action=verify, verdict=accept, user_confirmed=true)`);
  }
  if (args.node_id) {
    return acceptSingleNode(args, worktree, graph);
  }
  return acceptAllNodes(args, worktree, graph);
}

/** verify accept 单节点：校验 done/reviewing 后置 accepted（reviewing 此刻才写 done 落盘） */
function acceptSingleNode(args: DispatchArgs, worktree: string, graph: TaskGraph): { title: string; output: string; metadata: Record<string, unknown> } {
  const node = graph.nodes.get(args.node_id!);
  if (!node) {
    return errorResult(`节点 ${args.node_id} 不存在`);
  }
  // 已跳过验收的节点台账已留痕终态（warn），签收会触发兜底追加 pass，与"不计入通过"矛盾
  if (node.review_status === 'skip') {
    return errorResult(`节点 ${node.id} 已人工跳过验收（skip，台账已留痕），不再签收；如需重新验收请走 fail → 重做流程`);
  }
  // reviewing（门4延后写 done）：accept 此刻才写 done 落盘（transition 内含下游传播）
  const wasReviewing = node.state === 'reviewing';
  if (wasReviewing) {
    const ok = transition(graph, node.id, 'done');
    if (!ok) {
      return errorResult(`节点 ${args.node_id} 无法写入 done（reviewing→done 转移失败）`);
    }
  } else if (node.state !== 'done') {
    return errorResult(`verify accept 仅适用于 done/reviewing 节点（当前: ${node.state}）`);
  }
  node.review_status = 'accepted';
  // 单节点 accept 亦承担 run 级草稿保留决策：传 allow_pending_drafts=true 时统一回写标记（saveGraph 紧随落盘）
  if (args.allow_pending_drafts) {
    applyDraftRetention(worktree, graph);
  }
  // xts_verify：暂存台账此刻转正落盘（门4通过才有台账记录）
  const ledgerMode = promotePendingLedger(worktree, args.run_id, node, graph);
  saveGraph(worktree, graph);
  // done 行仅 reviewing 节点此刻补写（complete 时未写）；普通 done 节点的 done 行已在 complete 时写入，此处仅留验收行
  if (wasReviewing) {
    appendAgentTrace(
      worktree,
      args.run_id,
      `- ✓ ${formatDateTime()} node=${node.id} executor=${node.executor} → done（门4验收通过）: ${(node.checkpoint ?? '').slice(0, 60)}`,
    );
  } else {
    appendAgentTrace(worktree, args.run_id, `- ✓ ${formatDateTime()} verify accept node=${args.node_id} user_confirmed=true`);
  }
  return {
    title: `节点 ${args.node_id} 已签收`,
    output: `节点 ${args.node_id}（${node.name}）review_status=accepted。${ledgerMode === 'promoted' ? '\n台账已转正落盘（暂存条目写入 ledger.md + 单节点台账）。' : ledgerMode === 'ensured' ? '\nℹ 已补写最小台账（agent 未调 ledger）。' : ''}`,
    metadata: { action: 'verify', run_id: graph.id, node_id: args.node_id, verdict: 'accept', user_confirmed: true, ledger: ledgerMode },
  };
}

/** verify accept 批量（run 闭环）：签收所有 done 待验收节点；滞留草稿必须用户决策 */
function acceptAllNodes(args: DispatchArgs, worktree: string, graph: TaskGraph): { title: string; output: string; metadata: Record<string, unknown> } {
  // 写侧闭环拦截（工具级，同 user_confirmed 模式）：草稿命运必须摆到用户面前——晋升人审归用户侧，conductor 不代办
  const pendingDrafts = listRunDrafts(worktree, graph.id);
  if (pendingDrafts.length > 0 && !args.allow_pending_drafts) {
    return errorResult(`本 run 有 ${pendingDrafts.length} 条未处置案例草稿，accept 被拦截——草稿是否沉淀必须用户决策：
${pendingDrafts.map((d) => `  - ${d}`).join('\n')}

用 ask_user_question 工具向用户呈报草稿清单，选项：
① 现在处置 → 用户运行 /feedback <草稿路径>（preview → 人审 → execute；生成 cases/ 文档或给 skill/rule 建议，来源草稿始终保留）→ 完成后按用户决定重试 accept
② 保留草稿 → 用户确认保留后，重试时传 allow_pending_drafts=true（草稿留在 .drafts，随时可后续 /feedback）`);
  }
  // 工具回写草稿处置标记 + disposition=retained（三闸同源收敛；saveGraph 在下方统一落盘）
  if (pendingDrafts.length > 0) {
    applyDraftRetention(worktree, graph);
  }
  const doneTargets = Array.from(graph.nodes.values()).filter(
    // skip 节点已留痕终态（不计入通过），不参与批量签收
    (n) => n.state === 'done' && n.review_status !== 'accepted' && n.review_status !== 'skip',
  );
  // reviewing（门4延后写 done）：批量签收时此刻才写 done 落盘（transition 内含下游传播）
  const reviewingTargets = Array.from(graph.nodes.values()).filter((n) => n.state === 'reviewing');
  const promoted: TaskNode[] = [];
  for (const n of reviewingTargets) {
    // 写入失败（状态机异常）的节点不签收，避免输出"已签收"与实际不符 + 台账提前落盘
    if (transition(graph, n.id, 'done')) {
      promoted.push(n);
    }
  }
  const targets = [...doneTargets, ...promoted];
  let ledgerPromoted = 0;
  for (const n of targets) {
    n.review_status = 'accepted';
    // xts_verify：暂存台账此刻转正落盘（门4通过才有台账记录）；其余任务由函数内部直接返回 none
    if (promotePendingLedger(worktree, args.run_id, n, graph) !== 'none') {
      ledgerPromoted++;
    }
  }
  // done 行仅 reviewing 节点此刻补写（complete 时未写）；普通 done 节点的 done 行已在 complete 时写入
  for (const n of promoted) {
    appendAgentTrace(
      worktree,
      args.run_id,
      `- ✓ ${formatDateTime()} node=${n.id} executor=${n.executor} → done（门4验收通过）: ${(n.checkpoint ?? '').slice(0, 60)}`,
    );
  }
  saveGraph(worktree, graph);
  // run 闭环：agent-trace 末尾附 per-node 台账指针（补 code-agent 内部子调用）
  if (targets.length > 0) {
    const doneCodeAgent = Array.from(graph.nodes.values()).filter((n) => n.executor === 'code-agent' && n.state === 'done');
    const pointers = doneCodeAgent.map((n) => `- ${n.id}: ledger/${n.id}-${n.task}.md（含 review_report 检视报告 / build 修复）`).join('\n');
    appendAgentTrace(worktree, args.run_id, `\n---\n## run 闭环 @ ${formatDateTime()}\n批量签收(user_confirmed=true): ${targets.map((n) => n.id).join(', ')}\n\n### code-agent 节点内部子调用（code-reviewer/build-fix）摘要见各节点台账：\n${pointers || '-（无 code-agent 节点）'}\n`);
  }
  // 越过态提示（走到这里有滞留草稿 = 用户已决策保留）
  const draftWarn = pendingDrafts.length > 0
    ? `\n\n⚠ 本 run 保留 ${pendingDrafts.length} 条未处置草稿（用户已确认）：${pendingDrafts.slice(0, 3).join(', ')}${pendingDrafts.length > 3 ? ' …' : ''}——后续随时可运行 /feedback 补处置。`
    : '';
  return {
    title: `批量签收 ${targets.length} 个节点`,
    output: targets.length === 0
      ? '无待签收节点（所有 done 节点已 accepted）。'
      : `已签收: ${targets.map((n) => n.id).join(', ')}\n门 4 通过，run 可结束。\nagent-trace.md 已附闭环 footer。${draftWarn}`,
    metadata: { action: 'verify', run_id: graph.id, verdict: 'accept', accepted: targets.map((n) => n.id), ledger_promoted: ledgerPromoted, pending_drafts: pendingDrafts },
  };
}

function handleLogAgentCall(args: DispatchArgs, worktree: string, graph: TaskGraph): { title: string; output: string; metadata: Record<string, unknown> } {
  if (!args.caller || !args.callee) {
    return errorResult('logAgentCall 需要 caller + callee');
  }
  const ts = formatDateTime();
  const nodeTag = args.node_id ? ` node=${args.node_id}` : '';
  const purposeTag = args.purpose ? ` purpose=${args.purpose}` : '';
  const resultTag = args.call_result ? ` result=${args.call_result}` : '';
  appendAgentTrace(worktree, args.run_id, `- 🔀 ${ts} ${args.caller} → ${args.callee}${nodeTag}${purposeTag}${resultTag}`);
  return {
    title: `agent 调用已记录: ${args.caller} → ${args.callee}`,
    output: `已追加到 agent-trace.md：🔀 ${args.caller} → ${args.callee}${nodeTag}${purposeTag}${resultTag}`,
    metadata: { action: 'logAgentCall', run_id: graph.id, caller: args.caller, callee: args.callee, node_id: args.node_id },
  };
}

/** skip 完成语义判定：仅认行首的跳过/skip 指令（子串匹配会让含「跳过」的敷衍描述绕过证据门槛） */
function isSkipResult(result?: string): boolean {
  return /^\s*(跳过|skip)/i.test(result ?? '');
}

/** 门4延后节点的幂等重放结果（从 handleComplete 抽出，控制单函数长度/复杂度） */
function gate4DeferredResult(node: TaskNode, runId: string): ToolResult | null {
  if (!XTS_GATE4_DEFER_TASKS.has(node.task) || node.state !== 'reviewing') {
    return null;
  }
  return {
    title: `节点已待门4验收（幂等）: ${node.name}`,
    output: `节点 ${node.id}（${node.name}）已处于待验收（reviewing），done 尚未写入 runs 记录。
本次 complete 为重复调用，无需处理——用 ask_user_question 工具向用户呈现产物后调：
conductor_dispatch(action=verify, verdict=accept|reject, run_id=${runId}, node_id=${node.id})`,
    metadata: { action: 'complete', run_id: runId, node_id: node.id, idempotent: true, state: 'reviewing' },
  };
}

/** xts_* 完成证据门槛（从 handleComplete 抽出）：skip 放行；非 XTS 任务/已 done 放行 */
function checkEvidenceGate(node: TaskNode, result: string): ToolResult | null {
  if (isSkipResult(result) || !XTS_EVIDENCE_TASKS.has(node.task) || node.state === 'done') {
    return null;
  }
  const evErr = checkXtsEvidence(node.task, result);
  if (!evErr) {
    return null;
  }
  return errorResult(`节点 ${node.id}（${node.task}）complete 被拒绝：${evErr}\n\n补齐可核验证据后重新 complete（证据将存入 checkpoint 供人工验收核对）。`);
}

/** complete 目标节点解析：node_id 必填 + 节点存在 */
function resolveCompleteTarget(args: DispatchArgs, graph: TaskGraph): { node: TaskNode } | { error: ToolResult } {
  if (!args.node_id) {
    return { error: errorResult('complete 动作需要 node_id') };
  }
  const node = graph.nodes.get(args.node_id);
  if (!node) {
    return { error: errorResult(`节点 ${args.node_id} 不存在`) };
  }
  return { node };
}

/** complete 门禁链（顺序敏感）：门4幂等 → 底座/XTS 作用域守卫 → 写入作用域 → 证据门槛 */
async function runCompleteGuards(
  args: DispatchArgs,
  worktree: string,
  node: TaskNode,
  runId: string,
): Promise<ToolResult | null> {
  // 幂等：重复 complete 不改状态（等门4），防 agent 二次 complete 绕过人工验收
  const deferred = gate4DeferredResult(node, runId);
  if (deferred) {
    return deferred;
  }
  // 作用域守卫：底座（kernel/liteos_m、third_party/musl porting）+ XTS 白名单外改动 → 拒绝 complete
  const scopeGuarded = await enforceScopeGuard(worktree, args.run_id, node);
  if (scopeGuarded) {
    return scopeGuarded;
  }
  const writeScopeGuarded = await enforceWriteScope(worktree, args.run_id, node);
  if (writeScopeGuarded) {
    return writeScopeGuarded;
  }
  return checkEvidenceGate(node, args.result ?? '');
}

/** XTS 门4延后节点：complete 只转 reviewing（done/台账延后到 accept）；不适用返回 null */
function submitGate4Reviewing(
  args: DispatchArgs,
  worktree: string,
  graph: TaskGraph,
  node: TaskNode,
): ToolResult | null {
  // skip 例外：跳过失败节点 = 人工放弃验收，按恢复策略直接 complete → done，不进门4
  if (isSkipResult(args.result) || !XTS_GATE4_DEFER_TASKS.has(node.task) || node.state === 'done') {
    return null;
  }
  if (!transition(graph, node.id, 'reviewing')) {
    return errorResult(`节点 ${node.id} 无法转入待验收（当前状态: ${node.state}）`);
  }
  if (args.result) {
    node.checkpoint = args.result;
  }
  saveGraph(worktree, graph);
  saveCheckpoint(worktree, args.run_id, node.id, {
    reason: args.result ?? 'completed',
    node_state: 'reviewing',
    awaiting: 'gate4',
  });
  // 台账不在此写：xts_verify 的台账条目已由 ledger 动作暂存（pending_ledger_json），门4 accept 时转正落盘
  appendAgentTrace(
    worktree,
    args.run_id,
    `- ⏳ ${formatDateTime()} node=${node.id} executor=${node.executor} → reviewing（执行完成，待门4验收；done/台账均延后到 accept 写入）`,
  );
  return {
    title: `XTS 节点已提交待验收: ${node.name}`,
    output: `节点 ${node.id}（${node.name}）执行完成，已转入待验收（reviewing）。
⚠ done 与台账记录均未落盘——门4人工验收通过后才写入（done→runs 记录，台账→ledger 文件）。

下一步（门4）：
1. 用 ask_user_question 工具向用户呈现产物（checkpoint 证据/通过率/测试报告路径）
2. 用户确认通过 → conductor_dispatch(action=verify, verdict=accept, run_id=${graph.id}, node_id=${node.id}, user_confirmed=true)（此刻才写 done）
3. 用户驳回 → conductor_dispatch(action=verify, verdict=reject, run_id=${graph.id}, node_id=${node.id}, feedback="<理由>")（reviewing→ready 重开返工）`,
    metadata: { action: 'complete', run_id: graph.id, node_id: node.id, state: 'reviewing', awaiting_gate4: true },
  };
}

/**
 * skip（人工放弃验收）台账条目组装：与 pending 暂存合并，仅降级 warn 并追加留痕。
 * 终态不走 pending 暂存：complete→done 后不会再有门4 accept 调 promotePendingLedger，
 * 暂存条目会沦为孤儿，且会被 ensureNodeLedger 判定「末条非 pass」而追加 status=pass。
 */
function buildSkipEntry(args: DispatchArgs, worktree: string, node: TaskNode): LedgerEntry | null {
  if (!isSkipResult(args.result)) {
    return null;
  }
  const skipNotes = [
    `人工跳过验收（skip）：${(args.result ?? '').trim()}`,
    '产物未经门4核验，仅留痕，不计入通过',
  ];
  const prevPending = parsePendingEntry(node.pending_ledger_json);
  const round = prevPending?.round ??
    nextLedgerRound(nodeLedgerPath(worktree, args.run_id, node.id, node.task));
  delete node.pending_ledger_json;
  if (prevPending) {
    return { ...prevPending, status: 'warn', round, notes: [...(prevPending.notes ?? []), ...skipNotes] };
  }
  return {
    nodeId: node.id,
    nodeName: node.name,
    task: node.task,
    executor: node.executor,
    status: 'warn',
    files: [],
    round,
    event: 'completion',
    notes: skipNotes,
  };
}

/**
 * complete 收尾：写 done + skip 留痕 + trace/checkpoint + 台账兜底 + 下一步指令。
 * skip 标记与台账终态必须在 completeNode 之后（transition 进 done 会无条件重置 review_status）。
 */
function finalizeComplete(
  args: DispatchArgs,
  worktree: string,
  graph: TaskGraph,
  completedNode: TaskNode,
): ToolResult {
  const nodeId = completedNode.id;
  const skipEntry = buildSkipEntry(args, worktree, completedNode);
  // 幂等完成：已 done 不报错（防 ledger→complete 重放 / 双 complete）
  const res = completeNode(graph, nodeId);
  if (!res.ok) {
    return errorResult(`节点 ${nodeId} 无法标记为 done（当前状态: ${res.state}）`);
  }
  if (!res.alreadyDone && args.result) {
    completedNode.checkpoint = args.result;
  }
  if (skipEntry) {
    completedNode.review_status = 'skip';
    if (!res.alreadyDone) {
      appendLedger(worktree, args.run_id, skipEntry);
    }
  }
  saveGraph(worktree, graph);
  // done trace 行：普通节点 complete 即写；xts_verify 走 reviewing 分支提前返回，其 done 行延后到门4 accept
  appendAgentTrace(worktree, args.run_id, `- ✓ ${formatDateTime()} node=${nodeId} executor=${completedNode.executor} → done${res.alreadyDone ? '(idempotent, already done)' : ''}: ${(args.result ?? '').slice(0, 60)}`);
  // 自动 checkpoint（防提前停止 Layer 5）——仅首次完成时
  if (!res.alreadyDone) {
    saveCheckpoint(worktree, args.run_id, nodeId, {
      reason: args.result ?? 'completed',
      node_state: 'done',
    });
  }
  // 确保台账存在（防 agent 漏调 ledger → done 节点无记录）；skip 路径已落 warn 留痕，不得兜底 pass
  const led = skipEntry
    ? { written: false, file: nodeLedgerPath(worktree, args.run_id, nodeId, completedNode.task) }
    : ensureNodeLedger(worktree, args.run_id, completedNode, res.alreadyDone
      ? 'auto-recorded by complete（节点此前已完成，agent 未单独调 ledger）'
      : 'auto-recorded by complete（agent 未单独调 ledger）',
    []);
  return completeOutcome(args, worktree, graph, completedNode, res, led);
}

async function handleComplete(
  args: DispatchArgs,
  worktree: string,
  graph: TaskGraph,
): Promise<ToolResult> {
  // settlement skip 路径：无 node_id + isCompleted + result 含关键字 → 置位闭环
  const settled = trySettlementSkip(args, worktree, graph);
  if (settled) {
    return settled;
  }
  const target = resolveCompleteTarget(args, graph);
  if ('error' in target) {
    return target.error;
  }
  const guarded = await runCompleteGuards(args, worktree, target.node, graph.id);
  if (guarded) {
    return guarded;
  }
  const reviewing = submitGate4Reviewing(args, worktree, graph, target.node);
  if (reviewing) {
    return reviewing;
  }
  return finalizeComplete(args, worktree, graph, target.node);
}

/** complete 的 settlement 置位路径（维度 B 收尾 / 全量跳过）；不适用返回 null */
function trySettlementSkip(
  args: DispatchArgs,
  worktree: string,
  graph: TaskGraph
): { title: string; output: string; metadata: Record<string, unknown> } | null {
  if (args.node_id || !isCompleted(graph)) {
    return null;
  }
  // 显式 settlement_action 优先
  const action = args.settlement_action ??
    (args.result?.includes('chip_case_settled') ? 'chip_case_settled' as const
      : args.result?.includes('skip_settlement') ? 'skip_settlement' as const
        : undefined);
  if (!action) {
    return null;
  }
  if (action === 'chip_case_settled') {
    graph.chip_case_settled = true;
    saveGraph(worktree, graph);
    return {
      title: `维度 B 已收尾: ${graph.name}`,
      output: `chip_case_settled=true。维度 A 若仍有草稿则继续提示；否则调 dispatch(action=next, run_id=${graph.id}) 闭环。`,
      metadata: { action: 'complete', run_id: graph.id, chip_case_settled: true, completed: false },
    };
  }

  graph.settlement_skipped = true;
  applyDraftSkip(worktree, graph);
  saveGraph(worktree, graph);
  return {
    title: `全量跳过沉淀: ${graph.name}`,
    output: `settlement_skipped=true，强制闭环（残留草稿已回写处置标记）。`,
    metadata: { action: 'complete', run_id: graph.id, settlement_skipped: true, completed: true },
  };
}

/** complete 收尾组装：全部完成 / 终态 / 下一节点 */
function completeOutcome(
  args: DispatchArgs,
  worktree: string,
  graph: TaskGraph,
  completedNode: TaskNode,
  res: ReturnType<typeof completeNode>,
  led: ReturnType<typeof ensureNodeLedger>,
): NextAfterUpdateResult {
  const stats = progressStats(graph);
  const ledgerNote = led.written ? '\nℹ 已补写最小台账（agent 此前未调 ledger，建议后续补详情）。' : '';
  // complete 时扫描本节点 provisional 草稿
  const provisionalNotice = provisionalDraftNotice(worktree, graph, completedNode);
  if (isCompleted(graph)) {
    return {
      title: `任务图已完成: ${graph.name}`,
      output: `${formatStats(graph.id, graph.name, stats)}

✅ 全部完成。进度: ${stats.done}/${stats.total}。
run_id: ${graph.id}
完成率: ${(stats.completionRate * 100).toFixed(1)}%${ledgerNote}${provisionalNotice}`,
      metadata: { action: 'complete', run_id: graph.id, completed: true, idempotent: res.alreadyDone, ledger_ensured: led.written, provisional_drafts: provisionalNotice ? provisionalDraftIds(worktree, graph, completedNode) : undefined, stats },
    };
  }
  if (isTerminal(graph)) {
    return {
      title: `任务图已终止: ${graph.name}`,
      output: `${formatStats(graph.id, graph.name, stats)}

⚠ DAG 终止但未全部完成: failed=${stats.failed}, cancelled=${stats.cancelled}
处理: conductor_checkpoint(action=rollback) 回滚 / conductor_dispatch(action=complete) 跳过${ledgerNote}${provisionalNotice}`,
      metadata: { action: 'complete', run_id: graph.id, completed: false, terminal: true, idempotent: res.alreadyDone, ledger_ensured: led.written, provisional_drafts: provisionalNotice ? provisionalDraftIds(worktree, graph, completedNode) : undefined, stats },
    };
  }
  // 返回下一个该执行的
  const prefix = res.alreadyDone
    ? `节点 ${args.node_id}（${completedNode.name}）已是 done（幂等，无需重复 complete）。进度: ${stats.done}/${stats.total}`
    : `节点 ${args.node_id}（${completedNode.name}）已完成。进度: ${stats.done}/${stats.total}`;
  const nextResult = nextAfterUpdate(graph, worktree, (led.written ? `${prefix} 已补写最小台账。` : prefix) + provisionalNotice);
  if (provisionalNotice) {
    nextResult.metadata.provisional_drafts = provisionalDraftIds(worktree, graph, completedNode);
  }
  return nextResult;
}

/** 扫描本节点 provisional 草稿 */
function provisionalDraftNotice(worktree: string, graph: TaskGraph, node: TaskNode): string {
  const drafts = provisionalDraftsOfNode(worktree, graph, node);
  if (drafts.length === 0) {
    return '';
  }
  return `\n\n⚠ 节点 ${node.id} 有 ${drafts.length} 条 provisional 草稿（捕获于修复验证前）——修复已验证，请调 reconcileCase 回写实际修复与修正根因，或确认保留假说状态：
${drafts.map((d) =>
    `  - ${d.rel}\n    回写: conductor_dispatch(action=reconcileCase, run_id=${graph.id}, node_id=${node.id}, draft="${d.rel}", actual_fix="<实际修复>", verified_rootcause="<修正根因（已证实:…/待验证:…）>", verification="<验证证据>")`
  ).join('\n')}`;
}

/** provisionalDraftNotice 对应的草稿清单 */
function provisionalDraftIds(worktree: string, graph: TaskGraph, node: TaskNode): string[] {
  return provisionalDraftsOfNode(worktree, graph, node).map((d) => d.rel);
}

/** 本节点名下的 provisional 草稿 */
function provisionalDraftsOfNode(worktree: string, graph: TaskGraph, node: TaskNode) {
  return scanDraftsForRun(worktree, graph.id).filter((d) =>
    d.nodeId === node.id && d.status === 'provisional' && !d.hasDisposition && !d.isSuperseded);
}

function handleFail(args: DispatchArgs, worktree: string, graph: TaskGraph): { title: string; output: string; metadata: Record<string, unknown> } {
  if (!args.node_id) {
    return errorResult('fail 动作需要 node_id');
  }
  const node = graph.nodes.get(args.node_id);
  if (!node) {
    return errorResult(`节点 ${args.node_id} 不存在`);
  }
  const ok = transition(graph, args.node_id, 'failed');
  if (!ok) {
    return errorResult(`节点 ${args.node_id} 无法标记为 failed（当前状态: ${node.state}）`);
  }
  // 注意：retry_count 已在 transition 内部增加，这里不重复
  // 产物已判失败：作废暂存的门4台账条目，避免后续 accept 把失败前内容转正（失败留痕由 recordFailTrace 独占）
  delete node.pending_ledger_json;
  saveGraph(worktree, graph);

  // 失败留痕：result → checkpoint + ledger（诊断与 retry-with-hint 的数据源——fail 原先两者皆缺）
  recordFailTrace(worktree, args, node);

  // Doom loop 检测；触发：强制 escalate，不重试
  const doom = checkDoomLoop(graph, args.node_id);
  if (doom.escalate) {
    return doomLoopResult(worktree, args, graph, node, doom);
  }
  return retryableFailResult(args, worktree, graph, node);
}

/** 失败留痕：result 写 checkpoint + 失败摘要写 ledger */
function recordFailTrace(worktree: string, args: DispatchArgs, node: TaskNode): void {
  const failResult = (args.result ?? '').trim();
  if (failResult) {
    node.checkpoint = failResult;
    saveCheckpoint(worktree, args.run_id, args.node_id!, {
      reason: failResult,
      node_state: node.state,
    });
  }
  appendLedger(worktree, args.run_id, {
    nodeId: node.id, nodeName: node.name, task: node.task,
    executor: node.executor ?? 'conductor-direct', status: 'fail', files: [],
    event: 'completion',
    notes: [`失败摘要: ${failResult || '（未提供——fail 须粘贴报错原文核心行）'}`],
  });
  // 落盘由调用方统一完成（doomLoopResult / retryableFailResult 各自 saveGraph），此处不再重复写盘
}

/** Doom loop 结果：failed → blocked 转移，强制人工介入 */
function doomLoopResult(
  worktree: string,
  args: DispatchArgs,
  graph: TaskGraph,
  node: TaskNode,
  doom: ReturnType<typeof checkDoomLoop>,
): { title: string; output: string; metadata: Record<string, unknown> } {
  // failed → blocked 现在是合法转移
  transition(graph, args.node_id!, 'blocked');
  saveGraph(worktree, graph);
  return {
    title: `⚠ Doom Loop 触发: 节点 ${args.node_id}`,
    output: `${formatStats(graph.id, graph.name, progressStats(graph))}

🚨 节点 ${args.node_id}（${node.name}）失败 ${doom.retryCount} 次，超过上限 ${doom.limit}。
节点已自动转为 blocked，需人工介入。

建议：
1. 用 ask_user_question 工具向用户呈现失败摘要并询问处置（选项：回滚重试 / 跳过此节点 / 手动修复后继续 / 终止任务）
2. 用 conductor_status(action=show, run_id=${graph.id}) 查看完整状态
3. 分析失败根因（调用 log_parser 解析日志）
4. 修复后用 conductor_checkpoint(action=rollback, run_id=${graph.id}, node_id=${args.node_id}) 回滚
5. 或修复后直接 conductor_dispatch(action=next, run_id=${graph.id}) 继续调度`,
    metadata: {
      action: 'fail',
      run_id: graph.id,
      node_id: args.node_id,
      retry_count: doom.retryCount,
      max_retry: doom.limit,
      doom_loop: true,
      force_question: 'doom_loop',
      escalated: true,
    },
  };
}

/** 非 doom loop：可重试节点自动 failed → ready（next 可直接调度），附恢复策略推荐 */
function retryableFailResult(
  args: DispatchArgs,
  worktree: string,
  graph: TaskGraph,
  node: TaskNode,
): { title: string; output: string; metadata: Record<string, unknown> } {
  const maxRetry = node.max_retry ?? 2;
  const canRetry = (node.retry_count ?? 0) <= maxRetry && node.retryable;
  if (canRetry) {
    transition(graph, args.node_id!, 'ready');
  }
  saveGraph(worktree, graph);

  // 失败恢复策略推荐
  const strategies = recommendRecovery(graph, node, node.retry_count ?? 0);

  const retryStatus = canRetry
    ? `节点已自动转为 ready，可直接重试：conductor_dispatch(action=next, run_id=${graph.id})`
    : '节点不可自动重试，需手动处理';

  return {
    title: `节点 ${args.node_id} 失败`,
    output: `${formatStats(graph.id, graph.name, progressStats(graph))}

节点 ${args.node_id}（${node.name}）标记为 failed${canRetry ? ' → ready（自动重试）' : ''}。
重试次数：${node.retry_count}/${maxRetry}

${retryStatus}

失败恢复策略推荐：
${strategies.map((s, i) => `  ${i + 1}. [${s.strategy}] ${s.reason}\n     → ${s.action}`).join('\n')}

下一步：
- 重试：conductor_dispatch(action=next, run_id=${graph.id})
- 阻塞等待：conductor_dispatch(action=block, run_id=${graph.id}, node_id=${args.node_id})
- 跳过此节点：conductor_dispatch(action=complete, run_id=${graph.id}, node_id=${args.node_id})
- 回滚：conductor_checkpoint(action=rollback, run_id=${graph.id}, node_id=${args.node_id})`,
    metadata: {
      action: 'fail',
      run_id: graph.id,
      node_id: args.node_id,
      retry_count: node.retry_count,
      max_retry: maxRetry,
      doom_loop: false,
      auto_retried: canRetry,
      strategies: strategies.map((s) => s.strategy),
    },
  };
}

function handleBlock(args: DispatchArgs, worktree: string, graph: TaskGraph): { title: string; output: string; metadata: Record<string, unknown> } {
  if (!args.node_id) {
    return errorResult('block 动作需要 node_id');
  }
  const ok = transition(graph, args.node_id, 'blocked');
  if (!ok) {
    return errorResult(`节点 ${args.node_id} 无法标记为 blocked`);
  }
  const node = graph.nodes.get(args.node_id)!;
  // 保存当前快照作为 checkpoint
  const cpFile = saveCheckpoint(worktree, args.run_id, args.node_id, {
    reason: args.result ?? 'user_blocked',
    node_state: node.state,
  });
  saveGraph(worktree, graph);
  return {
    title: `节点 ${args.node_id} 已阻塞`,
    output: `${formatStats(graph.id, graph.name, progressStats(graph))}

节点 ${args.node_id}（${node.name}）已标记为 blocked。
原因：${args.result ?? '（未提供）'}
checkpoint 已保存: ${cpFile}

恢复方式：
- 用 ask_user_question 工具向用户确认后调用 conductor_dispatch（action=complete, node_id=${args.node_id}）
- 或调用 conductor_checkpoint（action=rollback, node_id=${args.node_id}）回滚`,
    metadata: { action: 'block', run_id: graph.id, node_id: args.node_id, force_question: 'blocked_resume', checkpoint: cpFile },
  };
}

// ── xts_verify 门4台账转正（verify accept 时调用）──
/**
 * xts_verify 门4台账转正：accept 时调用（其他任务直接返回 none——台账已在 complete 时落盘）。
 * - 有暂存条目（pending_ledger_json）→ parse 后 appendLedger 落盘，随即清字段并 saveGraph（原子化，防重复转正）
 * - 无暂存（agent 漏调 ledger）→ ensureNodeLedger 兜底，保持"done 节点必有台账"不变量
 */
function promotePendingLedger(
  worktree: string,
  runId: string,
  node: TaskNode,
  graph: TaskGraph,
): 'promoted' | 'ensured' | 'none' {
  if (!XTS_GATE4_DEFER_TASKS.has(node.task)) {
    return 'none';
  }
  // 人工跳过验收的节点不参与转正/兜底：台账终态已在 complete(skip) 落盘（warn 留痕），
  // 若再兜底会追加 status=pass，违反"不计入通过"
  if (node.review_status === 'skip') {
    return 'none';
  }
  if (node.pending_ledger_json) {
    try {
      const entry = JSON.parse(node.pending_ledger_json) as LedgerEntry;
      appendLedger(worktree, runId, entry);
      delete node.pending_ledger_json;
      // 写盘与清标记必须一起落盘：否则下次 accept 会把同一条目再追加一次
      saveGraph(worktree, graph);
      return 'promoted';
    } catch {
      // 暂存内容不可用：先清掉坏字段（否则该分支每次 accept 都会重入），再兜底补最小台账。
      // 清字段+写盘+补台账整体降级——任一步失败都只返回 none，绝不把异常抛给 verify accept
      try {
        delete node.pending_ledger_json;
        saveGraph(worktree, graph);
        const led = ensureNodeLedger(worktree, runId, node, 'auto-recorded by verify accept（暂存台账损坏，兜底补写）');
        return led.written ? 'ensured' : 'none';
      } catch {
        return 'none';
      }
    }
  }
  try {
    const led = ensureNodeLedger(worktree, runId, node, 'auto-recorded by verify accept（agent 未单独调 ledger）');
    return led.written ? 'ensured' : 'none';
  } catch {
    return 'none';
  }
}

// ── xts_* 完成证据门槛：complete 时校验 result 含可核验证据 ──
// 背景：执行方在 XTS 部分通过时提前 complete（真正完成后又重复 complete），
//   旧幂等逻辑丢弃第二次 result → checkpoint 留着"部分通过"旧结果且 trace 出现多条 done。
// 全组基础门槛：result 非空且 ≥15 字符（防"完成"/"OK"式敷衍描述）；
//   xts_verify 加严：须含通过率（N/M / 通过率 / pass rate）或报告路径证据；
//   xts_compile 加严：须含编译产物/成功证据。
// 局限：编造证据拦不住（工具无法验证真伪），真伪由门 4 人工验收核对 checkpoint 证据。
// 注：不做产物/用例数自动检测——"是否真跑完"由门 4 人工验收判定；
//   agent_trace 的「→ done」亦延后到门 4 验收通过（verify accept）时写。
function checkXtsEvidence(task: string, result: string): string | null {
  const r = result.trim();
  if (!r) {
    return 'result 为空，须说明产出（result 会存入 checkpoint 供门4核对）';
  }
  // 1) 任务级证据优先：命中即通过，不受最小长度约束
  //    （否则「通过率 95%」「128/130」这类标准证据会被长度门误杀）
  if (task === 'xts_verify') {
    // 先剔除十六进制与日期，避免 0x40/0x80、2026/10/21 被当成通过率证据
    const cleaned = r.replace(/0x[0-9a-f]+/gi, ' ').replace(/\d{4}\/\d{1,2}\/\d{1,2}/g, ' ');
    if (/通过率|pass\s*rate|\d+\s*\/\s*\d+|\d{1,3}(\.\d+)?\s*%|报告|report|全部通过|全通过/i.test(cleaned)) {
      return null;
    }
  }
  if (task === 'xts_compile' && /编译成功|build\s*(success|ok)|\.so\b|\.bin\b|\.elf\b|产物/i.test(r)) {
    return null;
  }
  // 2) 未命中任务级证据：长度门（防「完成」「OK」式敷衍）
  if (r.length < 15) {
    const hint = task === 'xts_verify'
      ? '；xts_verify 须附通过率（如「通过率 95%」「128/130」）或测试报告路径'
      : task === 'xts_compile'
        ? '；xts_compile 须附编译产物证据（如「编译成功」或 xxx.so/.bin 路径）'
        : task === 'xts_config'
          ? '；xts_config 须写明改了哪些配置项（如 hctest 栈 0x800、RTT 缓冲 4K、fd 16）'
          : task === 'xts_init'
            ? '；xts_init 须写明依赖初始化结果（如 submodule 拉取、BUILD.gn 注册、镜像分区）'
            : '';
    return `完成描述过于简略（${r.length} 字符），至少 15 字符并说明产出${hint}`;
  }
  // 3) 够长但缺任务级证据
  if (task === 'xts_verify') {
    return 'xts_verify 须附通过率证据（如「通过率 95%」「128/130」）或测试报告路径';
  }
  if (task === 'xts_compile') {
    return 'xts_compile 须附编译产物证据（如「编译成功」或 xxx.so/.bin 产物路径）';
  }
  return null;
}

// ── 作用域守卫（scope guard）：complete 时校验受保护目录白名单外改动 ──
// 区域 = rules/base-code-guard.json（运行时读 .opencode/rules/，缺失/损坏用下方内置兜底）；
//   底座（kernel/liteos_m、third_party/musl porting）+ XTS（test/xts/acts、test/xts/tools/lite/hctest）共 4 面。
// 触发任务 tasks 与白名单 allow 硬编码在此（防部署层 JSON 就地放宽）；面范围 dir/untracked 在 JSON 可调。
// 拦截条件：区域内 + 非白名单 + （已跟踪且代码后缀 .c/.h/...，或未跟踪项??）；
//   acts / kernel / musl 为大区域：untracked=false 走 -uno（未跟踪遍历时长不稳定，实测 1.2s~149s；
//   新文件须经 BUILD.gn 注册才进镜像，?? 检测属伪覆盖）；hctest 小区域含未跟踪全扫。
// 实现：各区域 rev-parse 定位仓库根 → pathspec 限定 → 并行 git status。
/** 守护面配置文件名（优先读取插件内置 assets/rules/base-code-guard.json） */
const SCOPE_GUARD_AREAS_FILE = 'base-code-guard.json';
/** 触发守卫的节点 */
const SCOPE_GUARD_TASKS = new Set(['xts_verify', 'import_kernel', 'generate_kernel_init']);
/** 任务 → 守护面映射（按任务裁剪扫描面，避免 import_kernel 扫 XTS 大仓等无谓开销与误拦） */
const SCOPE_GUARD_TASK_AREAS: Record<string, string[]> = {
  'xts_verify': ['test/xts/acts', 'test/xts/tools/lite/hctest'],
  'import_kernel': ['kernel/liteos_m'],
  'generate_kernel_init': ['third_party/musl/porting/liteos_m'],
};
const SCOPE_GUARD_KNOWN_DIRS = new Set([
  'test/xts/acts',
  'test/xts/tools/lite/hctest',
  'kernel/liteos_m',
  'third_party/musl/porting/liteos_m',
]);
/** 各守护面预期 untracked 取值（权威真源，防部署层篡改）。
 *  kernel/musl/hctest 设 true：新增 porting 文件（los_dispatch.S 等）在注册前为 ?? 状态，须全扫防绕过；
 *  acts 设 false：18 万文件大仓，未跟踪遍历抖动过大（1.2s~149s），且 acts 新文件须 BUILD.gn 注册才进镜像。 */
const SCOPE_GUARD_EXPECTED_UNTRACKED: Record<string, boolean> = {
  'test/xts/acts': false,
  'test/xts/tools/lite/hctest': true,
  'kernel/liteos_m': true,
  'third_party/musl/porting/liteos_m': true,
};
/** 兜底守护面（配置缺失/损坏/校验失败时使用，与 rules/base-code-guard.json 初始内容一致） */
const SCOPE_GUARD_AREAS_FALLBACK = [
  { dir: 'test/xts/acts', untracked: false },
  { dir: 'test/xts/tools/lite/hctest', untracked: true },
  { dir: 'kernel/liteos_m', untracked: true },
  { dir: 'third_party/musl/porting/liteos_m', untracked: true },
];


function parseGuardArea(a: unknown): { dir: string; untracked: boolean } | null {
  if (typeof a !== 'object' || a === null) {
    return null;
  }
  const dir = (a as { dir?: unknown }).dir;
  if (typeof dir !== 'string' || !dir.trim()) {
    return null;
  }
  return { dir: dir.trim(), untracked: (a as { untracked?: unknown }).untracked !== false };
}

/** 读取守护面配置：文件存在且 areas 非空 → 以文件为准；缺失/损坏/校验失败 → 兜底（防静默失效）。
 *  校验：面数量 === KNOWN_DIRS 大小、dir 集合恰好覆盖 KNOWN_DIRS（两两互异、无遗漏、无多余）、
 *  不含路径穿越（..）、且 untracked 取值与 SCOPE_GUARD_EXPECTED_UNTRACKED 完全一致。
 *  任一不满足 → 整体回退内置兜底，防部署层用重复 dir 静默丢弃守护面（fail-open）。 */
function loadGuardAreas(
  worktree: string,
  file: string,
  fallback: Array<{ dir: string; untracked: boolean }>,
): Array<{ dir: string; untracked: boolean }> {
  try {
    const filePath = path.isAbsolute(file)
      ? file
      : path.join(resolveBundledRulesDir(), file);
    const cfg = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as { areas?: unknown };
    if (Array.isArray(cfg.areas)) {
      const areas = cfg.areas
        .map(parseGuardArea)
        .filter((a): a is { dir: string; untracked: boolean } => a !== null);
      // 用 Set 校验 dir 两两互异且恰好覆盖已知守护面（重复 dir 会使 Set size < areas.length）
      const dirs = new Set(areas.map((a) => a.dir));
      const valid = areas.length === SCOPE_GUARD_KNOWN_DIRS.size &&
        dirs.size === SCOPE_GUARD_KNOWN_DIRS.size &&
        [...dirs].every((d) => SCOPE_GUARD_KNOWN_DIRS.has(d)) &&
        areas.every((a) =>
          !a.dir.split('/').includes('..') &&
          a.untracked === SCOPE_GUARD_EXPECTED_UNTRACKED[a.dir],
        );
      if (valid) {
        return areas;
      }
    }
  } catch {
    /* 缺失/损坏/校验失败 → 兜底 */
  }
  return fallback;
}

/** 单个守护面（dir + untracked + 白名单正则 allow） */
type GuardArea = { dir: string; untracked: boolean; allow: RegExp[] };

/** 守护区域内白名单外的 git 变更行（worktree 相对路径；area 自带白名单） */
function parseGitStatusLine(raw: string, worktree: string, root: string, area: GuardArea): string | null {
  if (!raw.trim()) {
    return null;
  }
  const m = raw.match(/^([MADRCU?!. ]{1,2})\s+(.+)$/);
  if (!m) {
    return null;
  }
  const code = m[1].trim();
  const t = m[2].trim();
  const rel = (t.includes(' -> ') ? t.split(' -> ').pop()!.trim() : t).replace(/\\/g, '/');
  const full = path.relative(worktree, path.join(root, rel)).replace(/\\/g, '/');
  const inArea = full === area.dir || full.startsWith(area.dir + '/');
  if (!inArea || area.allow.some((re) => re.test(full))) {
    return null;
  }
  // fail-closed：守护面内非白名单改动一律违规，不再按代码后缀二次过滤
  // （.gn/.gni/.ld/.cmake 等非代码底座改动同样需拦截）
  return `${code} ${full}`;
}

/** 并行扫描各守护面，返回白名单外的变更行（各 area 一次 git status，去重排序） */
async function scanGuardAreas(worktree: string, areas: GuardArea[]): Promise<string[]> {
  const lines: string[] = [];
  await Promise.all(
    areas.map(async (area) => {
      let root = '';
      try {
        const rp = await shell.cwd(path.join(worktree, area.dir))`git rev-parse --show-toplevel`;
        if (rp.exitCode !== 0 || !rp.stdout) {
          return;
        }
        root = rp.stdout.trim();
      } catch {
        return;
      }
      const spec = path.relative(root, path.join(worktree, area.dir)).replace(/\\/g, '/') || '.';
      // 已跟踪改动走 -uno（不遍历未跟踪树）；untracked=true 时追加 git ls-files --others 列举新文件，
      // 规避大仓 git status -u 的遍历抖动（acts 实测 1.2s~149s）
      const rt = await shell.cwd(root)`git status --porcelain -uno -- ${spec}`;
      if (rt.exitCode !== 0) {
        return;
      }
      let statusOut = String(rt.stdout ?? '');
      if (area.untracked) {
        const ru = await shell.cwd(root)`git ls-files --others --exclude-standard -- ${spec}`;
        if (ru.exitCode === 0 && ru.stdout) {
          const untrackedLines = String(ru.stdout)
            .split(/\r?\n/)
            .filter((l) => l.trim())
            .map((l) => `?? ${l.trim()}`);
          statusOut += '\n' + untrackedLines.join('\n');
        }
      }
      for (const raw of statusOut.split(/\r?\n/)) {
        const violation = parseGitStatusLine(raw, worktree, root, area);
        if (violation) {
          lines.push(violation);
        }
      }
    }),
  );
  return Array.from(new Set(lines)).sort();
}

/** 作用域守卫：底座 + XTS 受保护目录白名单外改动 → 拒绝 complete（命中 SCOPE_GUARD_TASKS 即扫） */
async function enforceScopeGuard(
  worktree: string,
  runId: string,
  node: TaskNode,
): Promise<{ title: string; output: string; metadata: Record<string, unknown> } | null> {
  if (!SCOPE_GUARD_TASKS.has(node.task)) {
    return null;
  }
  // 按任务裁剪扫描面：import_kernel 仅 kernel、generate_kernel_init 仅 musl、xts_verify 仅两个 XTS 面
  const allAreas = loadGuardAreas(worktree, SCOPE_GUARD_AREAS_FILE, SCOPE_GUARD_AREAS_FALLBACK);
  const taskAreaDirs = SCOPE_GUARD_TASK_AREAS[node.task] ?? allAreas.map((a) => a.dir);
  const areas = allAreas.filter((a) => taskAreaDirs.includes(a.dir));
  const dirty = await scanGuardAreas(worktree, areas.map((a) => ({ dir: a.dir, untracked: a.untracked, allow: SCOPE_GUARD_ALLOW })));
  if (dirty.length === 0) {
    return null;
  }
  // scopeLabel 由实际违规路径前缀推导，而非 node.task 二分（避免 import_kernel 被 XTS 面违规误报成底座冲突）
  const hitKernel = dirty.some((l) => l.includes('kernel/liteos_m'));
  const hitMusl = dirty.some((l) => l.includes('third_party/musl'));
  const hitXts = dirty.some((l) => l.includes('test/xts'));
  const scopeLabel = [
    ...(hitKernel ? ['底座 kernel/liteos_m'] : []),
    ...(hitMusl ? ['底座 musl porting'] : []),
    ...(hitXts ? ['测试代码 XTS'] : []),
  ].join('、') || '受保护目录';
  appendAgentTrace(worktree, runId, `- 🚨 node=${node.id} ${node.task} 作用域守卫拦截: ${scopeLabel}白名单外改动 ${dirty.length} 处（worktree 当前状态，含本节点及遗留）`);
  return errorResult(`🚨 受保护目录冲突：节点 ${node.id}（${node.task}）complete 被拒绝——存在白名单外代码改动。

改动清单（${dirty.length} 处）:
${dirty.slice(0, 10).map((l) => `  ${l}`).join('\n')}${dirty.length > 10 ? '\n  …' : ''}

规则: ${scopeLabel}仅有条件改动。
白名单硬编码在 tools/shared/write-scope.ts 的 SCOPE_GUARD_ALLOW；面范围见 rules/base-code-guard.json。
处置:
① 还原越界改动（git checkout -- <file> / rm <file>，须在文件所属嵌套仓库内执行）后重新验证再 complete；
② 修复落点改走 device/soc|device/board|vendor 三层或白名单配置点；
③ 若确属合法底座/XTS 改动，更新 tools/shared/write-scope.ts 的 SCOPE_GUARD_ALLOW（走规则评审，勿就地放宽）。`);
}

// 调度核心：选下一个节点并给出执行指令
type NextAfterUpdateResult = { title: string; output: string; metadata: Record<string, unknown> };

function checkCompleted(graph: TaskGraph, worktree: string, stats0: ReturnType<typeof progressStats>): NextAfterUpdateResult | null {
  if (!isCompleted(graph)) {
    return null;
  }
  // 未处置草稿以 listRunDrafts 为准：.drafts 下是 phase 子目录，目录非空 ≠ 存在未处置草稿
  const draftsPending = listRunDrafts(worktree, graph.id).length > 0;
  const chipCasePending = isChipAdaptRun(graph) && !graph.chip_case_settled;
  const settlementPending = (draftsPending || chipCasePending) && !graph.settlement_skipped;
  if (settlementPending) {
    return {
      title: `全完成但沉淀待处理: ${graph.name}`,
      output: `${formatStats(graph.id, graph.name, stats0)}\n\n🚨 DAG 全完成但适配知识沉淀待处理，禁止闭环——先走门 4.5 两维度。\n维度 B 跳过：dispatch(action=complete, run_id=${graph.id}, settlement_action="chip_case_settled")\n全量放弃：dispatch(action=complete, run_id=${graph.id}, settlement_action="skip_settlement")`,
      metadata: { action: 'next', run_id: graph.id, completed: false, force_question: 'post_accept_settle', settlement_pending: { drafts: draftsPending, chip_case: chipCasePending }, stats: stats0 },
    };
  }
  return {
    title: `任务图已完成: ${graph.name}`,
    output: `${formatStats(graph.id, graph.name, stats0)}\n\n🎉 所有节点已完成。任务图执行结束。\n\nrun_id: ${graph.id}\n完成率: ${(stats0.completionRate * 100).toFixed(1)}%\ndone: ${stats0.done}, skipped: ${stats0.skipped}, cancelled: ${stats0.cancelled}`,
    metadata: { action: 'next', run_id: graph.id, completed: true, stats: stats0 },
  };
}

function checkGates(graph: TaskGraph, plan: ReturnType<typeof planNextStep>, stats: ReturnType<typeof progressStats>): NextAfterUpdateResult | null {
  if (!plan.gateBlocks.gate2Ok) {
    return {
      title: 'DAG 未确认（门 2 拦截）',
      output: `${formatStats(graph.id, graph.name, stats)}\n\n⚠ DAG 未确认。用 ask_user_question 工具展示 DAG 并获用户确认后执行：\nconductor_plan(action="confirm_plan", draft="<generate 返回的 draft_json 原文>")\n\n确认后首次落盘才可调度执行。`,
      metadata: { action: 'next', run_id: graph.id, completed: false, gate: 2, force_question: 'gate2_confirm', blocked: true, stats: stats },
    };
  }
  if (plan.gateBlocks.gate3Missing.length > 0) {
    const nid = plan.gateBlocks.gate3Missing[0];
    const node = graph.nodes.get(nid);
    const nname = node?.name ?? nid;
    return {
      title: `complex 节点 ${nid} 缺设计方案（门 3 拦截）`,
      output: `${formatStats(graph.id, graph.name, stats)}\n\n⚠ complex 节点 ${nid}（${nname}）缺少设计方案。\n请先调 skill task-design-planner 生成 SDD 四文档。\n设计方案目录: conductor/runs/${graph.id}/designs/${nid}-${nname}/spec.md\n\n生成后执行 conductor_dispatch(action=next, run_id=${graph.id}) 继续。`,
      metadata: { action: 'next', run_id: graph.id, completed: false, node_id: nid, gate: 3, blocked: true, complexity: 'complex', stats: stats },
    };
  }
  return null;
}

/** 无可调度节点但仍有未完成节点的结果（禁止提前停止） */
function noScheduleResult(
  graph: TaskGraph,
  stats: ReturnType<typeof progressStats>,
  requeued: string[],
  notice: string,
): NextAfterUpdateResult {
  const pending = stats.pending + stats.ready + stats.blocked;
  const noticeBlock = notice ? `\n\n${notice}\n` : '';
  return {
    title: '无可调度节点',
    output: `${formatStats(graph.id, graph.name, stats)}${noticeBlock}\n\n🚨 不可在此停止——仍有 ${pending} 个节点未完成（pending=${stats.pending}, ready=${stats.ready}, blocked=${stats.blocked}）。\n\n当前无 pending 且依赖已完成的节点。处置：\n- 有 failed 节点阻塞后序 → conductor_dispatch(action=fail, node_id=<失败节点>)\n- 有 blocked 节点等待确认 → 用 ask_user_question 工具向用户确认后 conductor_dispatch(action=complete, node_id=<blocked节点>)\n- 所有 ready 节点资源被占用 → 等待 running 节点完成`,
    metadata: { action: 'next', run_id: graph.id, completed: false, blocked: true, force_question: 'blocked_decision', pending, requeued, stats },
  };
}

/** 终态但未全部完成的结果（有 failed/cancelled 节点） */
function terminalStopResult(graph: TaskGraph, stats0: ReturnType<typeof progressStats>): NextAfterUpdateResult {
  return {
    title: `任务图已终止: ${graph.name}`,
    output: `${formatStats(graph.id, graph.name, stats0)}\n\n⚠ 任务图进入终态但未全部完成（有 failed/cancelled 节点）。\n\nfailed: ${stats0.failed}, cancelled: ${stats0.cancelled}\n建议：\n- conductor_status(action=show, run_id=${graph.id}) 查看详情\n- conductor_checkpoint(action=rollback, run_id=${graph.id}, node_id=<失败节点>) 回滚重试`,
    metadata: { action: 'next', run_id: graph.id, completed: false, terminal: true, stats: stats0 },
  };
}

function nextAfterUpdate(graph: TaskGraph, worktree: string, prefix: string): NextAfterUpdateResult {
  const stats0 = progressStats(graph);

  const completed = checkCompleted(graph, worktree, stats0);
  if (completed) {
    return completed;
  }

  if (isTerminal(graph)) {
    return terminalStopResult(graph, stats0);
  }

  const plan = planNextStep(graph, worktree);
  const stats = progressStats(graph);
  const notice = formatRequeueNotice(
    plan.reconcile.requeued.map((id: string) => {
      const n = graph.nodes.get(id);
      return { id, task: n?.task ?? '' };
    }),
  );

  if (!plan.node) {
    // 门4待验收：有 reviewing 节点时优先指引人工验收（done 延后写入，run 未闭环）
    const reviewingNodes = Array.from(graph.nodes.values()).filter((n) => n.state === 'reviewing');
    if (reviewingNodes.length > 0) {
      return {
        title: `待门4人工验收: ${reviewingNodes.map((n) => n.id).join(', ')}`,
        output: `${formatStats(graph.id, graph.name, stats)}\n\n⏳ 节点 ${reviewingNodes.map((n) => `${n.id}(${n.name})`).join(', ')} 执行完成，处于待验收（reviewing）——done 尚未写入 runs 记录，run 未闭环。\n\n用 ask_user_question 工具向用户呈现产物（checkpoint 证据/通过率/测试报告路径）后：\n- 全部通过 → conductor_dispatch(action=verify, verdict=accept, run_id=${graph.id}, user_confirmed=true)（不带 node_id = 批量签收所有待验收节点，此刻才写 done）\n- 逐个通过 → conductor_dispatch(action=verify, verdict=accept, run_id=${graph.id}, node_id=${reviewingNodes[0].id}, user_confirmed=true)\n- 驳回 → conductor_dispatch(action=verify, verdict=reject, run_id=${graph.id}, node_id=${reviewingNodes[0].id}, feedback="<理由>")（reviewing→ready 重开返工）`,
        metadata: { action: 'next', run_id: graph.id, completed: false, gate: 4, force_question: 'gate4_verify', reviewing: reviewingNodes.map((n) => n.id), batch_accept_available: reviewingNodes.length > 1, stats },
      };
    }
    return noScheduleResult(graph, stats, plan.reconcile.requeued, notice);
  }

  const gateResult = checkGates(graph, plan, stats);
  if (gateResult) {
    return gateResult;
  }

  const next = plan.node;
  transition(graph, next.id, 'running');
  saveGraph(worktree, graph);
  appendAgentTrace(worktree, graph.id, `- ▶ ${formatDateTime()} node=${next.id} executor=${next.executor} → running`);

  const instruction = plan.instruction;
  const remaining = stats.total - stats.done - stats.skipped - stats.cancelled;
  const noticeBlock = notice ? `\n\n${notice}\n` : '';
  return {
    title: `下一个节点: ${next.name}`,
    output: `${prefix}\n${formatStats(graph.id, graph.name, stats)}${noticeBlock}\n\n▶ 下一个执行节点：\n${formatNodeLine(next, 1)}\n\n执行指令：\n${instruction}\n\n🚨 仍有 ${remaining} 个节点未完成，禁止在此停止。执行完本节点后调 dispatch(action=complete, run_id=${graph.id}, node_id=${next.id}) → 自动返回下一节点。`,
    metadata: {
      action: 'next', run_id: graph.id, completed: false, node_id: next.id,
      task: next.task, executor: next.executor, risk: next.risk,
      complexity: next.complexity ?? 'simple', remaining,
      requeued: plan.reconcile.requeued,
      skill_ref: null, skill_doc: null,
      design_spec_dir: next.complexity === 'complex' ? `conductor/runs/${graph.id}/designs/${next.id}-${next.name}/` : null,
    },
  };
}
/** 判定 run 是否芯片适配 run：含任一 phase=chip-adapt 节点（模板权威，非枚举任务名） */
function isChipAdaptRun(graph: TaskGraph): boolean {
  for (const n of graph.nodes.values()) {
    if (n.phase === 'chip-adapt') {
      return true;
    }
  }
  return false;
}

/** 失败恢复策略推荐 */
function recommendRecovery(graph: TaskGraph, node: TaskNode, retryCount: number): Array<{ strategy: string; reason: string; action: string }> {
  const strategies: Array<{ strategy: string; reason: string; action: string }> = [];
  const maxRetry = node.max_retry ?? 2;

  if (retryCount <= maxRetry && node.retryable) {
    strategies.push({
      strategy: 'retry',
      reason: `重试次数 ${retryCount} <= ${maxRetry}，且节点标记为 retryable（已自动转为 ready）`,
      action: `直接重试：conductor_dispatch(action=next, run_id=${graph.id})`,
    });
  }

  strategies.push({
    strategy: 'retry-with-hint',
    reason: '基于失败信息调整参数后重试',
    action: `分析 result="${node.checkpoint ?? ''}"，调整 params 后调 conductor_dispatch(action=next, run_id=${graph.id})`,
  });

  if (node.rollbackable) {
    strategies.push({
      strategy: 'rollback',
      reason: '节点标记为 rollbackable，可回滚到 checkpoint',
      action: `conductor_checkpoint(action=rollback, run_id=${graph.id}, node_id=${node.id})`,
    });
  }

  strategies.push({
    strategy: 'escalate',
    reason: '升级到用户介入',
    action: `conductor_dispatch(action=block, run_id=${graph.id}, node_id=${node.id}, result="需用户介入")`,
  });

  // 跳过策略（failed → done 合法，可跳过）
  strategies.push({
    strategy: 'skip',
    reason: '跳过此失败节点（标记为 done）',
    action: `conductor_dispatch(action=complete, run_id=${graph.id}, node_id=${node.id}, result="跳过失败节点")`,
  });

  return strategies;
}

/** 容错解析 JSON 数组：空/非法 → fallback */
function parseJsonArray<T>(raw: string | undefined, fallback: T[]): T[] {
  if (!raw || !raw.trim()) {
    return fallback;
  }
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : fallback;
  } catch {
    return fallback;
  }
}

/** 容错解析 JSON 对象：空/非法 → fallback */
function parseJsonObject<T>(raw: string | undefined, fallback: T): T {
  if (!raw || !raw.trim()) {
    return fallback;
  }
  try {
    const parsed = JSON.parse(raw);
    return (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) ? (parsed as T) : fallback;
  } catch {
    return fallback;
  }
}

// captureCase 辅助：关键词提取 / 草稿格式化 / 去重

/** 从症状+根因提取去重关键词（按非空白 token 切分，过滤过短/通用词） */
function extractKeywords(symptom: string, rootcause: string): string[] {
  const STOP = new Set(['the', 'a', 'an', 'of', 'to', 'in', 'for', 'and', 'or', '未', '的', '是', '了', '在', '与', '和']);
  const tokens = `${symptom} ${rootcause}`
    .split(/[\s,;:，；：\(\)（）\[\]\/\\]+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 3 && !STOP.has(t.toLowerCase()));
  // 保留顺序去重，取前 8 个
  const seen = new Set<string>();
  const out: string[] = [];
  for (const t of tokens) {
    const k = t.toLowerCase();
    if (!seen.has(k)) {
      seen.add(k);
      out.push(t);
    }
    if (out.length >= 8) {
      break;
    }
  }
  return out;
}

/** 从症状/根因生成文件名 slug（ASCII 优先，中文取拼音首字母不便，退化为 hash） */
function makeSlug(symptom: string, rootcause: string): string {
  const src = `${symptom} ${rootcause}`;
  const ascii = src
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase()
    .slice(0, 40);
  if (ascii.length >= 4) {
    return ascii;
  }
  // 无足够 ASCII token → 用内容短 hash 保证唯一
  let h = 0;
  for (let i = 0; i < src.length; i++) {
    h = (h * 31 + src.charCodeAt(i)) | 0;
  }
  return `case-${(h >>> 0).toString(36)}`;
}

/** 草稿正文（v2 结构化：coverage + skill 反哺段 + 修复列表自动拆行） */
function formatCaseDraft(
  node: TaskNode,
  graph: TaskGraph,
  phase: string,
  symptom: string,
  rootcause: string,
  fix: string,
  prevention: string,
  coverage: string,
  skillName: string,
  skillCoverHits: string[],
  skillCoverSkill: string,
  draftStatus: CaseDraftStatus,
  banner: string,
): string {
  const ts = formatDateTime();
  const lines: string[] = [];
  lines.push(`# [${phase}] ${node.id}-${node.task} 修复经验 [${coverage}]`);
  lines.push('');
  lines.push(`> 草稿（可由 /feedback 审查并生成 case 或 adaptation；来源草稿保留）。由 captureCase 自动生成。`);
  if (banner) {
    lines.push(`> ${banner}`);
  }
  lines.push('');
  lines.push(`- **阶段**: ${phase}`);
  lines.push(`- **System Level**: ${graph.system_level}`);
  lines.push(`- **节点**: ${node.id} (${node.name} / ${node.task})`);
  lines.push(`- **run_id**: ${graph.id}`);
  lines.push(`- **捕获时间**: ${ts}`);
  lines.push(`- **状态**: ${draftStatus}`);
  if (draftStatus === 'provisional') {
    lines.push(`- **假说风险**: 根因/修复为捕获时刻假说，实际修复以节点台账与回写段为准`);
  }
  lines.push(`- **覆盖场景**: ${coverage}${skillName ? `（skill: ${skillName}）` : ''}`);
  lines.push(`- **skill-cover grep 命中**: ${skillCoverHits.length > 0 ? `${skillCoverSkill}: ${skillCoverHits.join(', ')}` : '无'}`);
  lines.push('');
  lines.push(`## 症状`);
  lines.push(symptom);
  lines.push('');
  lines.push(`## 根因`);
  lines.push(rootcause);
  lines.push('');
  lines.push(`## 修复（正确方案）`);
  lines.push(structureFix(fix));
  lines.push('');
  lines.push(`## 预防`);
  lines.push(prevention || '（待补充）');
  lines.push('');
  if (coverage === 'covered_not_triggered' || coverage === 'covered_wrong') {
    lines.push(`## skill 反哺建议`);
    if (coverage === 'covered_not_triggered') {
      lines.push(`- 强化 ${skillName} 中此约束的突出度（加粗 / 前置 / 加陷阱段），让执行时更难忽略`);
    } else {
      lines.push(`- ${skillName} 此处内容需修正为正确方案（见上方 ## 修复）`);
    }
    lines.push('- 若 skill/rule 已覆盖，/feedback 只输出修改建议，不写入案例（守补集原则）');
    lines.push('');
  }
  return lines.join('\n');
}

/** 把揉在一起的 "1.xxx 2.xxx 3.xxx" 自动拆成换行有序列表；已有换行则原样保留 */
function structureFix(fix: string): string {
  if (fix.includes('\n')) {
    return fix;
  }// 已多行，不处理
  // 检测连写数字项 1. 2. 3.
  const items = fix.split(/(?=\b\d+\.\s)/).map((s) => s.trim()).filter(Boolean);
  if (items.length >= 2) {
    return items.join('\n');
  }
  return fix;
}
