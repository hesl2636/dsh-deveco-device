/**
 * DAG 丰富器：让 LLM 能根据输入、原子任务和经验知识自主优化、丰富 DAG
 *
 * LLM 可以通过一系列操作丰富 DAG：
 * - add_node: 添加新节点（细化复合任务，如把 adapt_driver 拆成多个子驱动）
 * - add_edge: 添加依赖关系
 * - remove_edge: 删除依赖关系
 * - remove_node: 删除节点（裁剪不需要的，如 L2 删除 generate_linker_script）
 * - update_node: 修改节点参数（根据上下文调整）
 * - split_node: 拆分节点（把一个节点拆成多个串行/并行子节点）
 *
 * 每次丰富后自动验证，保证 DAG 结构合法。
 * 纯 TypeScript 实现，无 OpenCode 依赖。
 */

import {
  type TaskGraph,
  type TaskNode,
  type SystemLevel,
  LEGAL_EXECUTORS,
  addNode,
} from './dag';
import { isAtomicTask } from './templates';
import { validateGraph, type ValidationResult } from './validator';

/** 丰富操作类型 */
export type EnrichOp =
  | { op: 'add_node'; node: Partial<TaskNode> & { id: string; name: string; task: string; executor: string } }
  | { op: 'add_edge'; from: string; to: string; type?: 'hard' | 'soft' | 'resource' | 'data' }
  | { op: 'remove_edge'; from: string; to: string; type?: 'hard' | 'soft' | 'resource' | 'data' }
  | { op: 'remove_node'; id: string; cascade?: boolean } // cascade=true 同时删除依赖此节点的边
  | { op: 'update_node'; id: string; patch: Partial<TaskNode> }
  | {
      op: 'split_node'
      id: string
      into: Array<Partial<TaskNode> & { id: string; name: string }>
      edges: Array<{ from: string; to: string; type?: 'hard' | 'soft' | 'resource' | 'data' }>
    };

export interface EnrichResult {
  graph: TaskGraph
  validation: ValidationResult
  applied: number
  skipped: Array<{ op: string; reason: string }>
  /** 已生效但附带说明的 op（如部分字段被拒）——与 skipped 区分，避免计数误报 */
  notes: Array<{ op: string; reason: string }>
}

/**
 * 丰富 DAG：按顺序逐条应用，失败的 op 跳过并记账，其余照常生效（单条失败不连坐）。
 */
export function enrichGraph(graph: TaskGraph, ops: EnrichOp[]): EnrichResult {
  const trial: TaskGraph = {
    ...graph,
    nodes: new Map(Array.from(graph.nodes.entries()).map(([id, n]) => [id, { ...n, deps: [...n.deps] }])),
  };

  let applied = 0;
  const skipped: Array<{ op: string; reason: string }> = [];
  const notes: Array<{ op: string; reason: string }> = [];

  for (const op of ops) {
    let result: { ok: boolean; reason?: string };
    try {
      result = applyOp(trial, op, graph.system_level);
    } catch (e: unknown) {
      skipped.push({ op: op.op, reason: `异常: ${e instanceof Error ? e.message : String(e)}` });
      continue;
    }
    if (!result.ok) {
      skipped.push({ op: op.op, reason: result.reason ?? '未知原因' });
      continue;
    }
    applied++;
    if (result.reason) {
      notes.push({ op: op.op, reason: result.reason });
    }
  }

  const validation = validateGraph(trial);
  return { graph: trial, validation, applied, skipped, notes };
}

function applyOp(graph: TaskGraph, op: EnrichOp, systemLevel: SystemLevel): { ok: boolean; reason?: string } {
  switch (op.op) {
    case 'add_node':
      return applyAddNode(graph, op.node, systemLevel);
    case 'add_edge':
      return applyAddEdge(graph, op.from, op.to, op.type);
    case 'remove_edge':
      return applyRemoveEdge(graph, op.from, op.to, op.type);
    case 'remove_node':
      return applyRemoveNode(graph, op.id, op.cascade ?? false);
    case 'update_node':
      return applyUpdateNode(graph, op.id, op.patch);
    case 'split_node':
      return applySplitNode(graph, op.id, op.into, op.edges, systemLevel);
    default:
      return { ok: false, reason: `未知操作: ${(op as { op: string }).op}` };
  }
}

function applyAddNode(
  graph: TaskGraph,
  node: Partial<TaskNode> & { id: string; name: string; task: string; executor: string },
  systemLevel: SystemLevel,
): { ok: boolean; reason?: string } {
  if (graph.nodes.has(node.id)) {
    return { ok: false, reason: `节点 ${node.id} 已存在` };
  }
  if (!isAtomicTask(node.task)) {
    return { ok: false, reason: `task="${node.task}" 不在模板派生的原子任务集合中` };
  }
  if (!(LEGAL_EXECUTORS as readonly string[]).includes(node.executor)) {
    return { ok: false, reason: `executor="${node.executor}" 不合法` };
  }
  // L2 系统层级一致性：不允许添加 linker/interrupt/init
  if (systemLevel === 'L2') {
    const l2Forbidden = ['generate_linker_script', 'generate_interrupt_vector', 'generate_kernel_init'];
    if (l2Forbidden.includes(node.task)) {
      return { ok: false, reason: `L2 系统不应添加 ${node.task}（内核自带）` };
    }
  }
  const fullNode: TaskNode = {
    id: node.id,
    name: node.name,
    task: node.task,
    executor: node.executor,
    params: node.params ?? {},
    priority: node.priority ?? 'normal',
    eta: node.eta ?? 300,
    resources: node.resources ?? [],
    risk: node.risk ?? 'L1',
    retryable: node.retryable ?? true,
    rollbackable: node.rollbackable ?? false,
    deps: [],
    state: 'pending',
    retry_count: 0,
    max_retry: node.max_retry ?? 2,
    system_level: node.system_level,
    phase: node.phase,
  };
  addNode(graph, fullNode);
  return { ok: true };
}

function applyAddEdge(
  graph: TaskGraph,
  from: string,
  to: string,
  type: 'hard' | 'soft' | 'resource' | 'data' = 'hard',
): { ok: boolean; reason?: string } {
  if (!graph.nodes.has(from)) {
    return { ok: false, reason: `from=${from} 不存在` };
  }
  if (!graph.nodes.has(to)) {
    return { ok: false, reason: `to=${to} 不存在` };
  }
  if (from === to) {
    return { ok: false, reason: '自依赖' };
  }
  const toNode = graph.nodes.get(to)!;
  // 避免重复边
  if (toNode.deps.some((d) => d.task === from && d.type === type)) {
    return { ok: false, reason: `边 ${from}→${to}(${type}) 已存在` };
  }
  toNode.deps.push({ task: from, type });
  return { ok: true };
}

function applyRemoveEdge(
  graph: TaskGraph,
  from: string,
  to: string,
  type?: 'hard' | 'soft' | 'resource' | 'data',
): { ok: boolean; reason?: string } {
  if (!graph.nodes.has(from)) {
    return { ok: false, reason: `from=${from} 不存在` };
  }
  if (!graph.nodes.has(to)) {
    return { ok: false, reason: `to=${to} 不存在` };
  }
  const toNode = graph.nodes.get(to)!;
  const before = toNode.deps.length;
  toNode.deps = toNode.deps.filter(
    (d) => !(d.task === from && (type === undefined || d.type === type)),
  );
  if (toNode.deps.length === before) {
    return { ok: false, reason: `边 ${from}→${to}${type ? `(${type})` : ''} 不存在` };
  }
  return { ok: true };
}

function applyRemoveNode(graph: TaskGraph, id: string, cascade: boolean): { ok: boolean; reason?: string } {
  if (!graph.nodes.has(id)) {
    return { ok: false, reason: `节点 ${id} 不存在` };
  }
  const node = graph.nodes.get(id)!;
  // 只有 pending/cancelled/skipped 的节点可以删除
  if (!['pending', 'cancelled', 'skipped'].includes(node.state)) {
    return { ok: false, reason: `节点 ${id} 状态为 ${node.state}，仅 pending/cancelled/skipped 可删除` };
  }
  // 检查是否有后继
  const hasSuccessors = Array.from(graph.nodes.values()).some((n) => n.deps.some((d) => d.task === id));
  if (hasSuccessors && !cascade) {
    return { ok: false, reason: `节点 ${id} 有后继，需 cascade=true 才能级联删除` };
  }
  // 级联删除：删除所有引用此节点的边
  if (cascade) {
    for (const n of graph.nodes.values()) {
      n.deps = n.deps.filter((d) => d.task !== id);
    }
  } else {
    // 非级联：只删节点，但如果有边引用会留下悬空引用（验证时会报错）
    for (const n of graph.nodes.values()) {
      n.deps = n.deps.filter((d) => d.task !== id);
    }
  }
  graph.nodes.delete(id);
  return { ok: true };
}

function applyUpdateNode(graph: TaskGraph, id: string, patch: Partial<TaskNode>): { ok: boolean; reason?: string } {
  const node = graph.nodes.get(id);
  if (!node) {
    return { ok: false, reason: `节点 ${id} 不存在` };
  }
  if (!patch || typeof patch !== 'object') {
    return { ok: false, reason: 'update_node 需要 patch 字段（对象），如 {id:"XV", patch:{params:{device:"HC32L19x"}}}' };
  }
  // 只允许更新非状态字段（状态走 transition）；非法字段单独拒，不连坐合法字段
  const allowed: Array<keyof TaskNode> = ['name', 'params', 'priority', 'eta', 'resources', 'risk', 'retryable', 'rollbackable', 'max_retry', 'phase'];
  const rejected: string[] = [];
  const appliedKeys: string[] = [];
  for (const key of Object.keys(patch) as Array<keyof TaskNode>) {
    if (!allowed.includes(key)) {
      rejected.push(String(key));
      continue;
    }
    if (key === 'params') {
      if (typeof patch.params !== 'object' || patch.params === null || Array.isArray(patch.params)) {
        rejected.push('params(非对象)');
        continue;
      }
      // 深拷贝合并
      const merged = { ...((node.params ?? {}) as Record<string, unknown>), ...(patch.params as Record<string, unknown>) };
      node.params = JSON.parse(JSON.stringify(merged)) as typeof node.params;
    } else {
      Object.assign(node, { [key]: patch[key] });
    }
    appliedKeys.push(String(key));
  }
  if (appliedKeys.length === 0) {
    return { ok: false, reason: `全部字段被拒: ${rejected.join(', ')}（合法: ${allowed.join(', ')}）` };
  }
  return rejected.length > 0
    ? { ok: true, reason: `已合并 ${appliedKeys.join(', ')}；拒绝字段: ${rejected.join(', ')}（状态/依赖走专用操作）` }
    : { ok: true };
}

function applySplitNode(
  graph: TaskGraph,
  id: string,
  into: Array<Partial<TaskNode> & { id: string; name: string }>,
  edges: Array<{ from: string; to: string; type?: 'hard' | 'soft' | 'resource' | 'data' }>,
  systemLevel: SystemLevel,
): { ok: boolean; reason?: string } {
  const original = graph.nodes.get(id);
  if (!original) {
    return { ok: false, reason: `节点 ${id} 不存在` };
  }
  if (into.length < 2) {
    return { ok: false, reason: 'split 至少需要 2 个子节点' };
  }
  // 只能拆分 pending 节点
  if (original.state !== 'pending') {
    return { ok: false, reason: `节点 ${id} 状态为 ${original.state}，仅 pending 可拆分` };
  }
  // 收集原节点的上游（original 依赖谁 = DAG 前序）和下游（谁依赖 original = DAG 后继）
  // 注意：applyAddEdge(graph, from, to) 会把 {task: from} 加入 to.deps，即 to 依赖 from
  const upstream = [...original.deps]; // original.deps：original 依赖的上游节点
  const downstream = findDownstreamOf(graph, id);

  // 先计算全部可落位子节点并校验 id 冲突，全部通过后才删除原节点——
  // 否则 removeNodeRefs 已执行而 split 校验失败 → 原节点被不可逆丢弃
  const subNodes = computeSplitSubNodes(original, into, systemLevel);
  if (subNodes.length === 0) {
    return { ok: false, reason: 'split 后无合法子节点（可能被 L2 过滤）' };
  }
  const conflict = subNodes.find((s) => s.id !== id && graph.nodes.has(s.id));
  if (conflict) {
    return { ok: false, reason: `拆分子节点 id 与现存节点冲突: ${conflict.id}` };
  }

  // 删除原节点（连同引用）
  removeNodeRefs(graph, id);

  // 添加子节点（继承原节点的 task/executor/params/risk 等）
  for (const sub of subNodes) {
    graph.nodes.set(sub.id, sub);
  }

  // 应用内部边（子节点之间）
  for (const e of edges) {
    applyAddEdge(graph, e.from, e.to, e.type ?? 'hard');
  }

  const subIds = subNodes.map((n) => n.id);
  const boundary = splitBoundary(subIds, edges);

  // 连接上游 → 入口子节点（上游 U → entry：entry 依赖 U）
  for (const up of upstream) {
    for (const entry of boundary.entries) {
      applyAddEdge(graph, up.task, entry, up.type);
    }
  }

  // 连接出口子节点 → 下游（exit → 下游 D：D 依赖 exit）
  for (const down of downstream) {
    for (const exit of boundary.exits) {
      applyAddEdge(graph, exit, down.id, down.type);
    }
  }

  return { ok: true };
}

/** 找出依赖 id 的节点（DAG 后继），记录依赖类型 */
function findDownstreamOf(
  graph: TaskGraph,
  id: string,
): Array<{ id: string; type: 'hard' | 'soft' | 'resource' | 'data' }> {
  const downstream: Array<{ id: string; type: 'hard' | 'soft' | 'resource' | 'data' }> = [];
  for (const [nid, n] of graph.nodes) {
    const dep = n.deps.find((d) => d.task === id);
    if (dep) {
      downstream.push({ id: nid, type: dep.type });
    } // nid 依赖原节点
  }
  return downstream;
}

/** 删除节点本体及其在所有节点 deps 中的引用 */
function removeNodeRefs(graph: TaskGraph, id: string): void {
  for (const n of graph.nodes.values()) {
    n.deps = n.deps.filter((d) => d.task !== id);
  }
  graph.nodes.delete(id);
}

/** L2 系统不应出现的内核生成类任务（内核自带） */
const L2_FORBIDDEN_TASKS = ['generate_linker_script', 'generate_interrupt_vector', 'generate_kernel_init'];

/** 构造拆分子节点列表（L2 层级不允许的内核生成类任务跳过）；纯计算，不改图 */
function computeSplitSubNodes(
  original: TaskNode,
  into: Array<Partial<TaskNode> & { id: string; name: string }>,
  systemLevel: SystemLevel,
): TaskNode[] {
  const out: TaskNode[] = [];
  for (const sub of into) {
    const fullNode = buildSplitSubNode(sub, original, into.length);
    // L2 系统层级一致性：跳过 L2 不允许的节点
    if (systemLevel === 'L2' && L2_FORBIDDEN_TASKS.includes(fullNode.task)) {
      continue;
    }
    out.push(fullNode);
  }
  return out;
}

/** 构造拆分子节点（未指定的字段继承原节点） */
function buildSplitSubNode(
  sub: Partial<TaskNode> & { id: string; name: string },
  original: TaskNode,
  subCount: number,
): TaskNode {
  return {
    id: sub.id,
    name: sub.name,
    task: sub.task ?? original.task,
    executor: sub.executor ?? original.executor,
    params: sub.params ?? original.params,
    priority: sub.priority ?? original.priority,
    eta: sub.eta ?? Math.floor(original.eta / subCount),
    resources: sub.resources ?? original.resources,
    risk: sub.risk ?? original.risk,
    retryable: sub.retryable ?? original.retryable,
    rollbackable: sub.rollbackable ?? original.rollbackable,
    deps: [],
    state: 'pending',
    retry_count: 0,
    max_retry: sub.max_retry ?? original.max_retry ?? 2,
    phase: sub.phase ?? original.phase,
  };
}

/** 拆分边界：入口=内部 edges 中无入边的子节点（默认第一个）；出口=无出边的子节点（默认最后一个） */
function splitBoundary(
  subIds: string[],
  edges: Array<{ from: string; to: string; type?: 'hard' | 'soft' | 'resource' | 'data' }>,
): { entries: string[]; exits: string[] } {
  const entryNodes = subIds.filter((sid) => !edges.some((e) => e.to === sid));
  const entries = entryNodes.length > 0 ? entryNodes : subIds.slice(0, 1);
  const exitNodes = subIds.filter((sid) => !edges.some((e) => e.from === sid));
  const exits = exitNodes.length > 0 ? exitNodes : subIds.slice(-1);
  return { entries, exits };
}
