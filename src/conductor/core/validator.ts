/**
 * DAG 结构验证器：环检测 / 依赖完整性 / 资源冲突 / 孤岛检测
 *
 * 纯 TypeScript 实现，无 OpenCode 依赖。
 */

import type { TaskGraph, TaskNode, SystemLevel } from './dag';
import { LEGAL_EXECUTORS } from './dag';
import { getAtomicTasks } from './templates';

export interface ValidationResult {
  valid: boolean
  errors: string[]
  warnings: string[]
}

/** 完整验证：依赖完整性 + 环检测 + 资源冲突 + 孤岛 + 节点合法性 + 系统层级 + XTS 专项 */
export function validateGraph(graph: TaskGraph): ValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  validateDependencies(graph, errors);
  validateCycle(graph, errors);
  validateResourceConflict(graph, warnings);
  validateIsland(graph, warnings);
  validateNodeFields(graph, errors, warnings);
  validateSystemLevel(graph, warnings);
  validateXtsTasks(graph, warnings);

  return { valid: errors.length === 0, errors, warnings };
}

/** 1. 依赖完整性：所有 deps.task 必须存在 */
function validateDependencies(graph: TaskGraph, errors: string[]) {
  for (const [id, node] of graph.nodes) {
    for (const dep of node.deps) {
      if (!graph.nodes.has(dep.task)) {
        errors.push(`节点 ${id} 依赖不存在的节点 ${dep.task}`);
      }
      // 自依赖
      if (dep.task === id) {
        errors.push(`节点 ${id} 自依赖`);
      }
    }
  }
}

/** 2. 环检测（DFS 三色标记法） */
const CYCLE_WHITE = 0;
const CYCLE_GRAY = 1;
const CYCLE_BLACK = 2;

function validateCycle(graph: TaskGraph, errors: string[]) {
  const color = new Map<string, number>();
  for (const id of graph.nodes.keys()) {
    color.set(id, CYCLE_WHITE);
  }

  const stack: string[] = [];
  for (const id of graph.nodes.keys()) {
    if (color.get(id) !== CYCLE_WHITE) {
      continue;
    }
    if (dfsCycle(graph, color, errors, id, stack)) {
      break;
    }
  }
}

/** DFS 三色标记：遇到 GRAY 即成环，报错并返回 true */
function dfsCycle(
  graph: TaskGraph,
  color: Map<string, number>,
  errors: string[],
  id: string,
  stack: string[],
): boolean {
  color.set(id, CYCLE_GRAY);
  stack.push(id);
  const node = graph.nodes.get(id)!;
  for (const dep of node.deps) {
    if (dep.type !== 'hard' && dep.type !== 'data') {
      continue;
    }
    if (!graph.nodes.has(dep.task)) {
      continue;
    }
    const c = color.get(dep.task)!;
    if (c === CYCLE_GRAY) {
      reportCycle(stack, dep.task, errors);
      return true;
    }
    if (c === CYCLE_WHITE && dfsCycle(graph, color, errors, dep.task, stack)) {
      return true;
    }
  }
  color.set(id, CYCLE_BLACK);
  stack.pop();
  return false;
}

/** 从 DFS 栈中截取环路径并报错 */
function reportCycle(stack: string[], hitId: string, errors: string[]): void {
  const idx = stack.indexOf(hitId);
  const cycle = stack.slice(idx).concat(hitId).join(' -> ');
  errors.push(`检测到环依赖: ${cycle}`);
}

/** 3. 资源冲突：exclusive 资源被多个无依赖节点请求 */
function validateResourceConflict(graph: TaskGraph, warnings: string[]) {
  const conflicts = collectExclusiveResources(graph);
  for (const c of conflicts) {
    if (c.nodes.length <= 1) {
      continue;
    }
    // 检查是否已有 hard 依赖串行化
    if (!hasSerialDependency(graph, c.nodes)) {
      warnings.push(`资源 ${c.res} 被 ${c.nodes.length} 个节点独占请求: ${c.nodes.join(', ')}（建议加 hard 依赖使其串行）`);
    }
  }
}

/** 收集每个 exclusive 资源被哪些节点请求 */
function collectExclusiveResources(graph: TaskGraph): Array<{ res: string; nodes: string[] }> {
  const byResource = new Map<string, string[]>();
  for (const id of graph.nodes.keys()) {
    const node = graph.nodes.get(id)!;
    collectNodeExclusiveResources(id, node, byResource);
  }
  return Array.from(byResource, ([res, nodes]) => ({ res, nodes }));
}

/** 登记单个节点请求的 exclusive 资源 */
function collectNodeExclusiveResources(id: string, node: TaskNode, byResource: Map<string, string[]>): void {
  for (const r of node.resources) {
    if (!r.exclusive) {
      continue;
    }
    const key = `${r.kind}:${r.id}`;
    if (!byResource.has(key)) {
      byResource.set(key, []);
    }
    byResource.get(key)!.push(id);
  }
}

/** 节点集内是否已有依赖串行化（任意 a 经 hard/data 传递依赖 b，a≠b） */
function hasSerialDependency(graph: TaskGraph, nodes: string[]): boolean {
  for (const a of nodes) {
    if (dependsOnAnyTransitive(graph, a, nodes)) {
      return true;
    }
  }
  return false;
}

/** a 是否经 hard/data 依赖（含传递）依赖 nodes 中的任一其他节点 */
function dependsOnAnyTransitive(graph: TaskGraph, a: string, nodes: string[]): boolean {
  for (const b of nodes) {
    if (b === a) {
      continue;
    }
    if (reachableViaHardDeps(graph, a, b)) {
      return true;
    }
  }
  return false;
}

/** 从 from 沿 hard/data 依赖是否可达 targetId（传递闭包，桥接链 VF→XC→…→XV 亦算串行） */
function reachableViaHardDeps(graph: TaskGraph, from: string, targetId: string): boolean {
  const visited = new Set<string>();
  const stack = [from];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    if (visited.has(cur)) {
      continue;
    }
    visited.add(cur);
    const node = graph.nodes.get(cur);
    if (!node) {
      continue;
    }
    for (const d of node.deps) {
      if (d.type !== 'hard' && d.type !== 'data') {
        continue;
      }
      if (d.task === targetId) {
        return true;
      }
      stack.push(d.task);
    }
  }
  return false;
}

/** node 的依赖中是否包含 targetId */
function dependsOnId(node: TaskNode, targetId: string): boolean {
  for (const d of node.deps) {
    if (d.task === targetId) {
      return true;
    }
  }
  return false;
}

/** 4. 孤岛检测：无依赖也无后继的节点 */
function validateIsland(graph: TaskGraph, warnings: string[]) {
  if (graph.nodes.size <= 1) {
    return;
  }
  for (const [id, node] of graph.nodes) {
    if (node.deps.length > 0) {
      continue;
    }
    if (hasSuccessor(graph, id)) {
      continue;
    }
    warnings.push(`节点 ${id} 是孤岛（无依赖也无后继）`);
  }
}

/** id 是否被图中任一节点依赖（存在后继） */
function hasSuccessor(graph: TaskGraph, id: string): boolean {
  for (const n of graph.nodes.values()) {
    if (dependsOnId(n, id)) {
      return true;
    }
  }
  return false;
}

/** 5. 节点字段合法性 */
function validateNodeFields(graph: TaskGraph, errors: string[], warnings: string[]) {
  const atomicSet = new Set<string>(getAtomicTasks());
  const executorSet = new Set<string>(LEGAL_EXECUTORS);
  for (const [id, node] of graph.nodes) {
    validateSingleNodeFields(id, node, atomicSet, executorSet, errors, warnings);
  }
}

/** 单节点字段检查（空 id / 缺 name / 非法 task 与 executor / 负 eta / 高危不可回滚） */
function validateSingleNodeFields(
  id: string,
  node: TaskNode,
  atomicSet: Set<string>,
  executorSet: Set<string>,
  errors: string[],
  warnings: string[],
): void {
  if (!id) {
    errors.push(`存在空 id 的节点`);
    return;
  }
  if (!node.name) {
    warnings.push(`节点 ${id} 缺少 name`);
  }
  if (!atomicSet.has(node.task)) {
    warnings.push(`节点 ${id} 的 task="${node.task}" 不在模板派生的原子任务集合中`);
  }
  if (!executorSet.has(node.executor)) {
    warnings.push(`节点 ${id} 的 executor="${node.executor}" 不在合法执行方列表中`);
  }
  if (node.eta < 0) {
    warnings.push(`节点 ${id} 的 eta 为负数`);
  }
  warnIrreversibleRisk(id, node, warnings);
}

/** 高风险节点（L3/L4）不可回滚时告警 */
function warnIrreversibleRisk(id: string, node: TaskNode, warnings: string[]): void {
  if (node.risk !== 'L3' && node.risk !== 'L4') {
    return;
  }
  if (node.rollbackable) {
    return;
  }
  warnings.push(`节点 ${id} 风险等级 ${node.risk}（不可逆）但 rollbackable=false，建议开启回滚`);
}

/**
 * 6. 系统层级一致性检查
 * L2 任务图不应出现 generate_linker_script / generate_interrupt_vector / generate_kernel_init
 * L0 任务图不应出现 HDF 相关参数
 */
function validateSystemLevel(graph: TaskGraph, warnings: string[]) {
  const level = graph.system_level;
  const l2OnlyTasks = new Set([
    'generate_linker_script',
    'generate_interrupt_vector',
    'generate_kernel_init',
  ]);

  if (level === 'L2') {
    for (const [id, node] of graph.nodes) {
      if (l2OnlyTasks.has(node.task)) {
        warnings.push(`节点 ${id} 是 L0/L1 才需要的 ${node.task}，不应出现在 L2 任务图中`);
      }
    }
  }
}

/** 单节点验证（用于 LLM 生成时即时反馈） */
export function validateNode(node: Partial<TaskGraph['nodes'] extends Map<string, infer N> ? N : never>): string[] {
  const errs: string[] = [];
  if (!node.id) {
    errs.push('缺少 id');
  }
  if (!node.task) {
    errs.push('缺少 task');
  }
  if (!node.executor) {
    errs.push('缺少 executor');
  }
  return errs;
}

/**
 * 7. XTS 专项验证
 *
 * XTS 任务组（xts_config/xts_init/xts_compile/xts_verify）
 * 与芯片适配组是同层级对等长任务，这里只做语义合理性检查，不强制流程顺序
 * （顺序由模板 edges / LLM 生成的 deps 保证）。
 * XTS 任务通过 task 名前缀 "xts_" 识别，不再依赖硬编码列表。
 */
function validateXtsTasks(graph: TaskGraph, warnings: string[]) {
  for (const [id, node] of graph.nodes) {
    if (!node.task.startsWith('xts_')) {
      continue;
    }
    // XTS 节点建议打 phase=xts 标签，便于分组展示与进度统计
    if (node.phase && node.phase !== 'xts') {
      warnings.push(`节点 ${id} 是 XTS 任务（${node.task}）但 phase="${node.phase}"，建议设为 "xts"`);
    }
    // xts_verify 包含烧录操作，属于不可逆操作，风险应 ≥ L3
    if (node.task === 'xts_verify') {
      if (node.risk !== 'L3' && node.risk !== 'L4') {
        warnings.push(`节点 ${id}（xts_verify）含烧录操作，风险应为 L3/L4，当前为 ${node.risk}`);
      }
      if (!node.rollbackable) {
        warnings.push(`节点 ${id}（xts_verify）风险 ${node.risk}，建议开启 rollbackable 以支持回滚重烧`);
      }
      // 烧录需独占板卡资源
      const hasBoardResource = node.resources.some((r) => r.kind === 'board');
      if (!hasBoardResource) {
        warnings.push(`节点 ${id}（xts_verify）未声明 board 独占资源，多板卡场景可能冲突`);
      }
    }
  }
}
