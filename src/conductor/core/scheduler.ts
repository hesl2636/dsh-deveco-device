/**
 * 调度器：拓扑排序 + CPM 关键路径 + 就绪节点选择
 *
 * 纯 TypeScript 实现，无 OpenCode 依赖。
 */

import type { TaskGraph, TaskNode, DependencyType, TaskState, ResourceReq } from './dag';

const BLOCKING_DEP_TYPES: readonly DependencyType[] = ['hard', 'data'];
const DEP_SATISFIED_STATES: readonly TaskState[] = ['done', 'skipped'];
const RESOURCE_KEY_SEP = ':';
const PRIORITY_WEIGHT: Record<string, number> = { blocker: 0, high: 1, normal: 2, low: 3 };
const UNKNOWN_PRIORITY_WEIGHT = 99;

function isBlockingDep(type: DependencyType): boolean {
  return BLOCKING_DEP_TYPES.includes(type);
}

function isDepSatisfied(state: TaskState | undefined): boolean {
  return state !== undefined && DEP_SATISFIED_STATES.includes(state);
}

function resourceKey(r: ResourceReq): string {
  return `${r.kind}${RESOURCE_KEY_SEP}${r.id}`;
}

/**
 * 拓扑排序（Kahn 算法）
 * 只考虑 hard / data 依赖作为 DAG 边
 * @returns 拓扑序节点 id 数组；若有环返回空数组
 */
export function topologicalSort(graph: TaskGraph): string[] {
  const { inDegree, adj } = buildAdjacency(graph);
  const queue = collectZeroDegree(inDegree);
  const result = drainQueue(adj, inDegree, queue);
  return result.length === graph.nodes.size ? result : [];
}

/** 构建邻接表与入度表：dep.task -> id（前序指向后序），只算 hard/data 依赖 */
function buildAdjacency(graph: TaskGraph): { inDegree: Map<string, number>; adj: Map<string, string[]> } {
  const inDegree = new Map<string, number>();
  const adj = new Map<string, string[]>();
  for (const id of graph.nodes.keys()) {
    inDegree.set(id, 0);
    adj.set(id, []);
  }
  for (const [id, node] of graph.nodes) {
    addNodeEdges(graph, id, node, inDegree, adj);
  }
  return { inDegree, adj };
}

/** 把 node 的 hard/data 依赖登记为 DAG 边 */
function addNodeEdges(
  graph: TaskGraph,
  id: string,
  node: TaskNode,
  inDegree: Map<string, number>,
  adj: Map<string, string[]>,
): void {
  for (const dep of node.deps) {
    if (!isBlockingDep(dep.type)) {
      continue;
    }
    if (!graph.nodes.has(dep.task)) {
      continue;
    }
    adj.get(dep.task)!.push(id);
    inDegree.set(id, inDegree.get(id)! + 1);
  }
}

/** 收集入度为 0 的起始节点 */
function collectZeroDegree(inDegree: Map<string, number>): string[] {
  const queue: string[] = [];
  for (const [id, deg] of inDegree) {
    if (deg === 0) {
      queue.push(id);
    }
  }
  return queue;
}

/** Kahn 主循环：依次出队并递减后继入度 */
function drainQueue(adj: Map<string, string[]>, inDegree: Map<string, number>, queue: string[]): string[] {
  const result: string[] = [];
  while (queue.length > 0) {
    const id = queue.shift()!;
    result.push(id);
    releaseSuccessors(adj, inDegree, queue, id);
  }
  return result;
}

/** 递减 id 的后继入度，入度归零则入队 */
function releaseSuccessors(adj: Map<string, string[]>, inDegree: Map<string, number>, queue: string[], id: string): void {
  const nexts = adj.get(id) ?? [];
  for (const next of nexts) {
    inDegree.set(next, inDegree.get(next)! - 1);
    if (inDegree.get(next) === 0) {
      queue.push(next);
    }
  }
}

/**
 * 找出就绪节点：可被调度执行的节点。
 *
 * 包含两类：
 * 1. state === "ready"：已被 propagateState 传播的就绪节点（状态机维护的主路径）
 * 2. state === "pending" 且所有 hard/data 依赖已 done/skipped：兜底，
 *    防止 propagateState 未被调用时节点永远无法调度
 *
 * 这样与 transition 内置的 propagateState 协同：transition(done) 会自动把下游
 * pending→ready，findReadyNodes 既能拿到 ready 节点，也能兜底 pending 节点。
 */
export function findReadyNodes(graph: TaskGraph): TaskNode[] {
  return Array.from(graph.nodes.values()).filter((node) => {
    if (node.state === 'ready') {
      return true;
    } // 已传播的就绪节点
    if (node.state !== 'pending') {
      return false;
    }
    // 兜底：pending 但依赖已满足（propagateState 未触发的场景）
    return node.deps.every((dep) => {
      // soft / resource 依赖不阻塞调度
      if (!isBlockingDep(dep.type)) {
        return true;
      }
      const depNode = graph.nodes.get(dep.task);
      return isDepSatisfied(depNode?.state);
    });
  });
}

/**
 * 资源冲突检测：同一时刻只能有一个节点占用 exclusive 资源
 * 返回当前可调度且不与 running 节点资源冲突的 ready 节点子集
 */
export function filterByResource(graph: TaskGraph, ready: TaskNode[]): TaskNode[] {
  const running = Array.from(graph.nodes.values()).filter((n) => n.state === 'running');
  const occupied = new Set<string>();
  for (const n of running) {
    for (const r of n.resources) {
      if (r.exclusive) {
        occupied.add(resourceKey(r));
      }
    }
  }
  return ready.filter((n) => !n.resources.some((r) => r.exclusive && occupied.has(resourceKey(r))));
}

/**
 * 关键路径法（CPM）
 * 计算 DAG 中的最长依赖链，用于 ETA 估算与进度可视化
 */
export function criticalPath(graph: TaskGraph): { path: string[]; duration: number } {
  const order = topologicalSort(graph);
  if (order.length === 0) {
    return { path: [], duration: 0 };
  }

  const dist = new Map<string, number>();
  const prev = new Map<string, string | null>();
  for (const id of order) {
    dist.set(id, 0);
    prev.set(id, null);
  }

  for (const id of order) {
    const node = graph.nodes.get(id)!;
    const d = dist.get(id)!;
    for (const next of getSuccessors(graph, id)) {
      const newDist = d + node.eta;
      if (newDist > (dist.get(next) ?? 0)) {
        dist.set(next, newDist);
        prev.set(next, id);
      }
    }
  }

  // 找最远终点
  let endId = order[0];
  let maxDist = 0;
  for (const id of order) {
    const d = dist.get(id) ?? 0;
    if (d > maxDist) {
      maxDist = d;
      endId = id;
    }
  }

  // 回溯路径
  const path: string[] = [];
  let cur: string | null = endId;
  while (cur) {
    path.unshift(cur);
    cur = prev.get(cur) ?? null;
  }

  // 关键路径长度 = 终点 eta + 累积前置 eta
  const endNode = graph.nodes.get(endId);
  const totalDuration = maxDist + (endNode?.eta ?? 0);

  return { path, duration: totalDuration };
}

/** 获取后继节点 */
function getSuccessors(graph: TaskGraph, id: string): string[] {
  const result: string[] = [];
  for (const [nid, node] of graph.nodes) {
    if (node.deps.some((d) => d.task === id && isBlockingDep(d.type))) {
      result.push(nid);
    }
  }
  return result;
}

export interface ProgressStats {
  total: number
  done: number
  failed: number
  running: number
  ready: number
  pending: number
  blocked: number
  skipped: number
  cancelled: number
  /** 执行完成待门4验收（xts_verify 延后写 done） */
  reviewing: number
  completionRate: number
}

/** 进度统计 */
export function progressStats(graph: TaskGraph): ProgressStats {
  const stats: Omit<ProgressStats, 'completionRate'> = {
    total: 0,
    done: 0,
    failed: 0,
    running: 0,
    ready: 0,
    pending: 0,
    blocked: 0,
    skipped: 0,
    cancelled: 0,
    reviewing: 0,
  };
  for (const node of graph.nodes.values()) {
    stats.total++;
    stats[node.state] = (stats[node.state] ?? 0) + 1;
  }
  const completionRate = stats.total > 0 ? (stats.done + stats.skipped) / stats.total : 0;
  return { ...stats, completionRate };
}

/** 选取下一个要执行的节点（按优先级 + 资源可用性） */
export function pickNext(graph: TaskGraph): TaskNode | null {
  const ready = findReadyNodes(graph);
  if (ready.length === 0) {
    return null;
  }
  const filtered = filterByResource(graph, ready);
  const candidates = filtered.length > 0 ? filtered : ready;
  // 同优先级按 ETA 升序（短任务优先，减少整体等待），ETA 相同则按 id 字典序稳定排序
  candidates.sort((a, b) => {
    const pa = PRIORITY_WEIGHT[a.priority] ?? UNKNOWN_PRIORITY_WEIGHT;
    const pb = PRIORITY_WEIGHT[b.priority] ?? UNKNOWN_PRIORITY_WEIGHT;
    if (pa !== pb) {
      return pa - pb;
    }
    if (a.eta !== b.eta) {
      return a.eta - b.eta;
    }
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
  return candidates[0] ?? null;
}
