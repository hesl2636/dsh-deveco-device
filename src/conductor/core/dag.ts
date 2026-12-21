/**
 * 任务图（Task DAG）模型与状态机
 *
 * 纯 TypeScript 实现，无 OpenCode 依赖，便于未来迁移到 src/conductor/。
 */

import { formatDateTime } from './datetime';

/** 任务状态 */
export type TaskState =
  | 'pending' // 未就绪（依赖未完成）
  | 'ready' // 就绪（依赖已完成，等待调度）
  | 'running' // 执行中
  | 'blocked' // 阻塞（等待资源/用户确认）
  | 'done' // 完成
  | 'failed' // 失败
  | 'skipped' // 跳过（条件分支未命中）
  | 'cancelled' // 取消
  | 'reviewing'; // 执行完成，待门4人工验收（xts_verify 专用：accept→done 此刻才写 done，reject→ready 重开）

/** 风险等级 */
export type RiskLevel = 'L0' | 'L1' | 'L2' | 'L3' | 'L4';

/** OpenHarmony 系统层级 */
export type SystemLevel = 'L0' | 'L1' | 'L2';

/** 依赖类型 */
export type DependencyType = 'hard' | 'soft' | 'resource' | 'data';

export interface Dependency {
  task: string
  type: DependencyType
}

/** 资源需求 */
export interface ResourceReq {
  kind: 'board' | 'compile' | 'serial' | 'usb' | 'jtag'
  id: string
  exclusive?: boolean
}

/** 任务节点 */
export interface TaskNode {
  id: string
  name: string
  /** 原子任务名（9 个之一） */
  task: string
  /** 执行方：专项 Agent 或共享 Skill */
  executor: string
  params?: Record<string, unknown>
  priority: 'blocker' | 'high' | 'normal' | 'low'
  /** 预估耗时（秒） */
  eta: number
  resources: ResourceReq[]
  risk: RiskLevel
  retryable: boolean
  rollbackable: boolean
  deps: Dependency[]
  state: TaskState
  /** 状态变更时间（transition 时刷新；供 running 超时检测与中断排查） */
  state_changed_at?: string
  /** checkpoint 引用 */
  checkpoint?: string
  /** 记忆命名空间（如 'board-a'），多板卡隔离 */
  memory_scope?: string
  /** 元数据：适用的系统层级（L2 节点不出现于 L0 任务图） */
  system_level?: SystemLevel[]
  /** 阶段标签：chip-adapt / driver-adapt / test-dfx / xts */
  phase?: string
  /** 节点对应的 skill 名（从模板 skill 字段继承，供消费方直接定位 SKILL.md，无需查 routing 表） */
  skill?: string
  /** 失败重试计数 */
  retry_count?: number
  /** 最大重试次数 */
  max_retry?: number
  /** 复杂度：simple=直接执行, complex=执行前需方案设计确认。默认 simple */
  complexity?: 'simple' | 'complex'
  /** 人工验收状态：done 后待人工签收。transition 进 done 时自动置 pending。 */
  /** skip = 人工跳过验收（complete(result=skip)），台账已留痕终态，不再参与门4签收 */
  review_status?: 'pending' | 'accepted' | 'rejected' | 'skip'
  /** 人工驳回反馈（verify reject 时写入症状节点；next 调度时注入执行指令） */
  rejection_feedback?: string
  /** 修复请求（verify reject 定位到根因节点时写入；next 调度根因时注入） */
  rework_request?: string
  /** 暂存的台账条目（LedgerEntry JSON，仅 xts_verify）：ledger 动作不落盘台账文件，门4 accept 时才转正写入并清除此字段 */
  pending_ledger_json?: string
  /** 本节点 case 捕获累计数（captureCase 成功落盘后自增） */
  case_captured?: number
}

/** 检视豁免表：task → 该节点产物标识关键词。台账声明须同时含跳过语义与产物标识，防手写改动借例外逃检视（新增豁免在此登记） */
export const REVIEW_EXEMPT_TASKS: Record<string, RegExp> = {
  create_project: /scaffold|模板产物/i,
}

/** 台账声明中的跳过语义关键词（门禁与豁免判定共用，单点维护） */
export const REVIEW_SKIP_RE = /跳过|skip/i;

/** 默认最大重试次数（节点未指定 max_retry 时）。checkDoomLoop 各分支共用，防双默认值漂移 */
const DEFAULT_MAX_RETRY = 2;

export function isReviewExempt(task?: string, text?: string): boolean {
  if (!task || !text) {
    return false;
  }
  const pattern = REVIEW_EXEMPT_TASKS[task]
  if (!pattern) {
    return false;
  }
  return REVIEW_SKIP_RE.test(text) && pattern.test(text);
}

/**
 * TaskContext：PROJECT.md frontmatter 的结构化形态（task-intake 产出）。
 * conductor_plan 生成 DAG 时解析注入 graph.params。字段契约详见 conductor/task-context-injection.md。
 */
export interface TaskContext {
  // 必填：芯片与产品身份（system_level 与 conductor_plan 参数同枚举，生成时校验一致）
  chip: string
  vendor: string
  arch: string
  product_name: string
  prod_vendor: string
  system_level?: SystemLevel
  // 必填：内存规格（数字 KB）与源码
  ram_size: number
  flash_size: number
  /** 可选：适配方案档位 32k/64k——本次适配基线，可低于芯片物理 RAM（如 64K 芯片选 32k 方案）；
   *  heap/栈/RTT/XTS 分镜像等分档策略以它为准，未填时消费方回退 ram_size */
  solution_tier?: '32k' | '64k'
  /** 可选：RAM 起始地址（十六进制字符串如 0x20000000）；RTT ramdump 基址用，缺省按 ARM Cortex-M 兜底 */
  ram_base?: string
  kernel_source: string
  chip_sdk_source: string
  // 必填：烧录与日志
  flash_method: string
  log_source: string
  // 可选：board_name 缺省回退 product_name；toolchain 为 L0 条件必填（arch 决定具体值）
  board_name?: string
  toolchain?: string
  sdk_startup_policy?: string
  task_type?: string
  /** JLink 器件库名（flash_method=jlink 时 task-intake 追问）；模板 XV 的 device 占位来源 */
  jlink_device?: string
}

/** 任务图 */
export interface TaskGraph {
  /** 运行 ID */
  id: string
  name: string
  description: string
  system_level: SystemLevel
  /** TaskContext 快照（生成时从 PROJECT.md 注入；captureCase/resume/dispatch 消费） */
  params?: TaskContext
  nodes: Map<string, TaskNode>
  created_at: string
  updated_at: string
  /** DAG 是否已确认（门2）。默认 false，confirm_plan 后置 true */
  confirmed: boolean
  /** 门 2 确认证据：用户实际选择的选项 */
  confirm_evidence?: { selected: string; at: string }
  /** 维度 B（芯片案例）沉淀收尾标记：gen-lib.sh 跑完或用户'跳过维度 B'置 true。done/skip 都置位。 */
  chip_case_settled?: boolean
  /** 全量 panic 标记：skip_settlement action 置 true，短路所有 settlementPending 强制闭环。 */
  settlement_skipped?: boolean
  /** 本 run 草稿处置状态：pending=有待处置草稿（默认，三闸阻断）；retained=已 accept 保留；skipped=全量跳过沉淀。与草稿正文「处置」标记同源，仅由工具写入。 */
  drafts_disposition?: 'pending' | 'retained' | 'skipped'
}

/**
 * 原子任务名不再在此硬编码，改为从 conductor/templates/*.json 自动派生。
 * 详见 templates.ts 的 scanAtomicTasks() —— 扫描所有模板节点的 task 字段，
 * 去重后得到合法任务名集合。新增任务只需在模板中添加节点，框架自动识别。
 */

/** 专项 Agent **/
export const LEGAL_EXECUTORS = [
  // 代码生成 Agent：读 Skill + 平台文档 → 生成代码 → 静态校验 → 返回交接协议
  'code-agent',
  // 用户空间阶段：直接由 conductor 调用已加载的工具
  'conductor-direct',
] as const;

/**
 * 状态机转移规则
 * 列出每个状态可合法转移到的下一个状态
 *
 * 设计原则：状态机应支持 agent 实际工作流，而非强制 pending→ready→running→done 的严格路径。
 * - pending/ready 可直接 → done（agent 可能跳过 next 直接 complete）
 * - ready 可 → blocked（风险节点可在 ready 时就阻塞等待确认）
 * - failed 可 → blocked（doom loop 升级时从 failed 转为 blocked）
 * - failed 可 → done（跳过失败节点）
 * - blocked 可 → pending（跨会话恢复时重置）
 * - running 可 → skipped（条件分支跳过正在执行的节点）
 * - pending/ready/running/failed 可 → reviewing（xts_verify 执行完成待门4验收，done 与台账延后到 accept 写入）
 */
const STATE_TRANSITIONS: Record<TaskState, TaskState[]> = {
  pending: ['ready', 'running', 'done', 'cancelled', 'skipped', 'reviewing'],
  ready: ['running', 'done', 'blocked', 'cancelled', 'skipped', 'reviewing'],
  running: ['done', 'failed', 'blocked', 'cancelled', 'skipped', 'reviewing'],
  blocked: ['ready', 'pending', 'cancelled'],
  done: ['ready'], // 人工驳回重开（仅 verify(reject) 走此路）
  failed: ['ready', 'blocked', 'done', 'cancelled', 'reviewing'],
  skipped: [],
  cancelled: [],
  reviewing: ['done', 'ready'], // 门4验收：accept→done（此刻才写 done 落盘）；reject→ready（重开返工）
};

/** 判断状态转移是否合法 */
export function canTransition(from: TaskState, to: TaskState): boolean {
  return STATE_TRANSITIONS[from]?.includes(to) ?? false;
}

/**
 * 执行状态转移，返回是否成功。
 * 当转移到 done/skipped 时自动调用 propagateState 把下游 pending→ready。
 * 当转移到 failed 时增加 retry_count（用于 doom loop 检测）。
 */
export function transition(graph: TaskGraph, nodeId: string, to: TaskState): boolean {
  const node = graph.nodes.get(nodeId);
  if (!node) {
    return false;
  }
  if (!canTransition(node.state, to)) {
    return false;
  }
  if (to === 'reviewing' && node.task !== 'xts_verify') {
    return false;
  }
  const from = node.state;
  node.state = to;
  node.state_changed_at = formatDateTime();
  // 失败时增加重试计数
  if (to === 'failed') {
    node.retry_count = (node.retry_count ?? 0) + 1;
  }
  // 完成/跳过时自动传播 ready 给下游
  if (to === 'done' || to === 'skipped') {
    propagateState(graph, nodeId);
  }
  // 进入 done：标记待人工验收（门 4）；清旧的驳回/请求字段（上一轮的已消费）；进入 skipped：无需验收；
  // 进入 reviewing：执行完成待门4验收（不传播下游——done 才触发 propagateState）
  if (to === 'done') {
    node.review_status = 'pending';
    delete node.rejection_feedback;
    delete node.rework_request;
  } else if (to === 'skipped') {
    node.review_status = 'accepted';
  } else if (to === 'reviewing') {
    node.review_status = 'pending';
  }
  // 从 done 回退时（人工驳回重开），下游 ready/running/blocked/failed/done → pending
  if (from === 'done' && to !== 'done') {
    demoteDownstream(graph, nodeId);
  }
  graph.updated_at = nowStamp();
  return true;
}

/**
 * 标记节点完成（幂等）。complete 是唯一标记 done 的动作（ledger 不经此路径）。
 * - 已 done → 幂等成功（防 ledger→complete 重放或双 complete 报'当前状态: done'）
 * - 可转移到 done（pending/ready/running/failed）→ 执行转移（含 propagateState 下游就绪）
 * - 不可转移（blocked/skipped/cancelled）→ ok=false
 */
export function completeNode(graph: TaskGraph, nodeId: string): { ok: boolean; alreadyDone: boolean; state: TaskState } {
  const node = graph.nodes.get(nodeId);
  if (!node) {
    return { ok: false, alreadyDone: false, state: 'pending' };
  }
  if (node.state === 'done') {
    return { ok: true, alreadyDone: true, state: 'done' };
  }
  const ok = transition(graph, nodeId, 'done');
  return { ok, alreadyDone: false, state: node.state };
}

/**
 * 状态传播：节点 done/skipped 后，检查下游节点是否所有 hard 依赖都完成，
 * 若是则 pending → ready。
 */
export function propagateState(graph: TaskGraph, nodeId: string): void {
  const node = graph.nodes.get(nodeId);
  if (!node) {
    return;
  }
  // 只在 done/skipped 时传播
  if (node.state !== 'done' && node.state !== 'skipped') {
    return;
  }

  for (const [, depNode] of graph.nodes) {
    if (depNode.state !== 'pending') {
      continue;
    }
    // 该节点是否 hard/data 依赖 nodeId？
    if (!dependsOn(depNode, nodeId)) {
      continue;
    }
    // 检查该节点的所有 hard/data 依赖是否都 done/skipped
    if (hardDepsSatisfied(graph, depNode)) {
      depNode.state = 'ready';
    }
  }
}

/** node 是否以 hard/data 依赖依赖 upstreamId */
function dependsOn(node: TaskNode, upstreamId: string): boolean {
  for (const d of node.deps) {
    if (d.task !== upstreamId) {
      continue;
    }
    if (d.type === 'hard' || d.type === 'data') {
      return true;
    }
  }
  return false;
}

/** node 的全部 hard/data 依赖是否都已 done/skipped */
function hardDepsSatisfied(graph: TaskGraph, node: TaskNode): boolean {
  for (const dep of node.deps) {
    if (dep.type !== 'hard' && dep.type !== 'data') {
      continue;
    }
    const dn = graph.nodes.get(dep.task);
    const st = dn?.state;
    if (st !== 'done' && st !== 'skipped') {
      return false;
    }
  }
  return true;
}

/**
 * 不变量修复：重入调度时把中断造成的失序状态纠偏回一致。
 * 直接改 node.state，绕过 transition——合法路径 running→ready 不存在
 * （STATE_TRANSITIONS.running 不含 ready），且不应为正常流程开后门；
 * reconcile 是不变量修复权威，故直接赋值。不 save（落盘由调用方负责）。
 */
export function reconcileGraph(graph: TaskGraph): {
  requeued: string[]
  promoted: string[]
  blockedKept: string[]
} {
  const requeued: string[] = [];
  const promoted: string[] = [];
  const blockedKept: string[] = [];
  const before = new Map<string, TaskState>();
  for (const [id, node] of graph.nodes) {
    before.set(id, node.state);
  }

  for (const [, node] of graph.nodes) {
    if (node.state === 'running') {
      node.state = 'ready';
      requeued.push(node.id);
    }
  }
  for (const [id, node] of graph.nodes) {
    if (node.state === 'done' || node.state === 'skipped') {
      propagateState(graph, id);
    }
  }
  for (const [id, node] of graph.nodes) {
    if (before.get(id) === 'pending' && node.state === 'ready') {
      promoted.push(id);
    }
  }
  for (const [id, node] of graph.nodes) {
    if (node.state === 'blocked') {
      blockedKept.push(id);
    }
  }
  graph.updated_at = nowStamp();
  return { requeued, promoted, blockedKept };
}

/**
 * 下游降级：节点从 done 回退（人工驳回重开）时，下游 ready/running/blocked/failed/done → pending
 * （done 下游一并降级，因产物依赖被驳节点已失效）
 */
function demoteDownstream(graph: TaskGraph, nodeId: string): void {
  const stack = [nodeId];
  const visited = new Set<string>();
  while (stack.length > 0) {
    const cur = stack.pop();
    if (cur === undefined) {
      break;
    }
    if (visited.has(cur)) {
      continue;
    }
    visited.add(cur);
    demoteDirectDownstream(graph, cur, stack, visited);
  }
}

/** 将 cur 的直接下游（hard/data 依赖 cur）降级为 pending，并入栈继续传播 */
function demoteDirectDownstream(graph: TaskGraph, cur: string, stack: string[], visited: Set<string>): void {
  for (const [nid, node] of graph.nodes) {
    if (visited.has(nid) || !dependsOn(node, cur)) {
      continue;
    }
    if (['ready', 'running', 'blocked', 'failed', 'done', 'reviewing'].includes(node.state)) {
      demoteNode(node);
      stack.push(nid);
    }
  }
}

/** 扩展字段形状非法时丢弃并告警 */
function warnInvalidGraphField(name: string, value: unknown): undefined {
  if (value !== undefined) {
    console.warn(`[dag] 非法 ${name} 字段值，已丢弃: ${JSON.stringify(value)?.slice(0, 80) ?? String(value).slice(0, 80)}`);
  }
  return undefined;
}

/** 节点降级：状态回 pending，清重试计数、验收/反馈字段与暂存台账（产物已失效） */
function demoteNode(node: TaskNode): void {
  node.state = 'pending';
  // 超时检测按此判定
  node.state_changed_at = formatDateTime();
  node.retry_count = 0;
  // 产物失效，重新执行后需重新验收；清旧驳回/请求反馈
  node.review_status = 'pending';
  delete node.rejection_feedback;
  delete node.rework_request;
  // 暂存台账对应旧产物，不清理会在门4 accept 时被误转正
  delete node.pending_ledger_json;
}

/** 判断整个任务图是否进入终态（所有节点都 done/failed/cancelled/skipped）。 */
export function isTerminal(graph: TaskGraph): boolean {
  for (const node of graph.nodes.values()) {
    if (!['done', 'failed', 'cancelled', 'skipped'].includes(node.state)) {
      return false;
    }
  }
  return true;
}

/** 判断任务图是否全部成功完成（所有节点都 done/skipped）。 */
export function isCompleted(graph: TaskGraph): boolean {
  for (const node of graph.nodes.values()) {
    if (node.state !== 'done' && node.state !== 'skipped') {
      return false;
    }
  }
  return true;
}

/**
 * Doom loop 检测：节点失败次数是否超过上限。
 * @returns escalate=true 表示需要升级到人工介入
 */
export function checkDoomLoop(
  graph: TaskGraph,
  nodeId: string,
): {
  escalate: boolean
  retryCount: number
  limit: number
} {
  const node = graph.nodes.get(nodeId);
  if (!node) {
    return { escalate: false, retryCount: 0, limit: DEFAULT_MAX_RETRY };
  }
  const retryCount = node.retry_count ?? 0;
  const limit = node.max_retry ?? DEFAULT_MAX_RETRY;
  // 失败次数 > 上限时升级（> 而非 >=，允许最后一次重试）
  return { escalate: retryCount > limit, retryCount, limit };
}

/**
 * graph.json 落盘时间戳：北京时间 yyyy-mm-dd hh:mm:ss。
 * 与台账/trace 的 formatDateTime 共用 core/datetime 一份实现（含 ICU 缺失兜底），仅加此别名供本模块调用。
 *
 * ⚠ 格式契约（所有 created_at/updated_at/state_changed_at 消费方必须遵守）：
 * 东八区可读格式，**非 ISO 8601**——`Date.parse` 对它的解析依运行时而异，
 * 机器可读场景应自行按 "%Y-%m-%d %H:%M:%S UTC+8" 显式解析，禁止裸 new Date(str)。
 * 同格式下字符串为定宽零填充，字典序 = 时间序；但与历史 ISO 格式（T 分隔 + Z 后缀）的
 * run.json 混排时不再成立，跨格式排序/比较前需先归一化。
 */
export function nowStamp(d: Date = new Date()): string {
  return formatDateTime(d);
}

/** 创建空任务图 */
export function createGraph(id: string, name: string, description: string, systemLevel: SystemLevel): TaskGraph {
  const now = nowStamp();
  return {
    id,
    name,
    description,
    system_level: systemLevel,
    confirmed: false,
    nodes: new Map(),
    created_at: now,
    updated_at: now,
  };
}

/** 添加节点（重复 id 返回 false） */
export function addNode(graph: TaskGraph, node: TaskNode): boolean {
  if (graph.nodes.has(node.id)) {
    return false;
  }
  graph.nodes.set(node.id, node);
  graph.updated_at = nowStamp();
  return true;
}

/** 安全获取节点 */
export function getNode(graph: TaskGraph, id: string): TaskNode | undefined {
  return graph.nodes.get(id);
}

/** 序列化（持久化用） */
export function serialize(graph: TaskGraph): string {
  return JSON.stringify(
    {
      id: graph.id,
      name: graph.name,
      description: graph.description,
      system_level: graph.system_level,
      params: graph.params,
      confirmed: graph.confirmed,
      ...(graph.confirm_evidence ? { confirm_evidence: graph.confirm_evidence } : {}),
      chip_case_settled: graph.chip_case_settled,
      settlement_skipped: graph.settlement_skipped,
      drafts_disposition: graph.drafts_disposition,
      created_at: graph.created_at,
      updated_at: graph.updated_at,
      nodes: Array.from(graph.nodes.entries()),
    },
    null,
    2,
  )
}

/** 紧凑序列化：门 2 前草稿由模型上下文携带不落盘；confirmed 恒 false，deserialize 可直接还原（draft 回传→再序列化幂等） */
export function serializeDraft(graph: TaskGraph): string {
  return JSON.stringify({
    id: graph.id,
    name: graph.name,
    description: graph.description,
    system_level: graph.system_level,
    params: graph.params ?? {},
    confirmed: false,
    created_at: graph.created_at,
    updated_at: graph.updated_at,
    nodes: Array.from(graph.nodes.entries()),
  });
}

/** params 结构校验：非对象（字符串/数组/null）一律视为缺失，避免下游取到非预期字段 */
function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** 反序列化 */
export function deserialize(text: string): TaskGraph | null {
  try {
    const obj: unknown = JSON.parse(text);
    if (typeof obj !== 'object' || obj === null) {
      return null;
    }
    const o = obj as Record<string, unknown>;
    if (typeof o.id !== 'string' || o.id === '' || !Array.isArray(o.nodes)) {
      return null;
    }
    return {
      id: o.id,
      name: (o.name as string) ?? '',
      description: (o.description as string) ?? '',
      system_level: ((o.system_level as string | undefined) ?? 'L2') as SystemLevel,
      params: isPlainObject(o.params) ? (o.params as unknown as TaskContext) : undefined,
      confirmed: (o.confirmed as boolean) ?? false,
      confirm_evidence: isPlainObject(o.confirm_evidence)
        ? (o.confirm_evidence as unknown as TaskGraph['confirm_evidence'])
        : warnInvalidGraphField('confirm_evidence', o.confirm_evidence),
      chip_case_settled: (o.chip_case_settled as boolean) ?? false,
      settlement_skipped: (o.settlement_skipped as boolean) ?? false,
      drafts_disposition: ['pending', 'retained', 'skipped'].includes(String(o.drafts_disposition))
        ? (o.drafts_disposition as TaskGraph['drafts_disposition'])
        : warnInvalidGraphField('drafts_disposition', o.drafts_disposition),
      created_at: (o.created_at as string) ?? nowStamp(),
      updated_at: (o.updated_at as string) ?? nowStamp(),
      nodes: deserializeNodes(o.nodes),
    };
  } catch {
    return null;
  }
}

/**
 * 还原节点表：run.json 可能被手工编辑或来自旧版本，
 * 缺失 deps/resources/state 会让后续 propagateState 遍历 undefined 抛错，
 * state 非法值会让 canTransition 恒 false、节点永久卡死，故此处统一归一；
 * 条目结构非法（非 [id, node] 对）则丢弃该项，不影响其余节点。
 */
function deserializeNodes(entries: unknown[]): Map<string, TaskNode> {
  const nodes = new Map<string, TaskNode>();
  for (const entry of entries) {
    if (!Array.isArray(entry) || entry.length < 2) {
      continue;
    }
    const [id, raw] = entry;
    if (typeof id !== 'string' || typeof raw !== 'object' || raw === null) {
      continue;
    }
    const n = raw as Record<string, unknown>;
    // deps/resources 逐元素校验归一：手改 run.json 可能混入 null/字符串元素，
    // 直接 as 断言会让 dependsOn/hardDepsSatisfied 访问 d.task 时抛 TypeError
    const deps = Array.isArray(n.deps)
      ? (n.deps.filter((d): d is Record<string, unknown> => typeof d === 'object' && d !== null) as unknown as Dependency[])
      : [];
    const resources = Array.isArray(n.resources)
      ? (n.resources.filter((r): r is Record<string, unknown> => typeof r === 'object' && r !== null) as unknown as ResourceReq[])
      : [];
    nodes.set(id, {
      ...(n as unknown as TaskNode),
      id,
      deps,
      resources,
      state: normalizeState(n.state),
    });
  }
  return nodes;
}

const KNOWN_STATES: readonly TaskState[] = [
  'pending',
  'ready',
  'running',
  'blocked',
  'done',
  'failed',
  'skipped',
  'cancelled',
  'reviewing',
];

function normalizeState(state: unknown): TaskState {
  if (KNOWN_STATES.includes(state as TaskState)) {
    return state as TaskState;
  }
  // 非法/未知 state 回落 pending 前显式告警
  console.warn(`[dag] 未知节点状态 "${String(state)}"，回退为 pending——若该节点实际已完成，请人工核对 run.json 后再继续调度`);
  return 'pending';
}
