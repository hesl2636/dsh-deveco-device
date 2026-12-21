/**
 * 任务图格式化器：mermaid / dot / text 三种输出格式
 *
 * 纯 TypeScript 实现，无 OpenCode 依赖。
 */

import type { RiskLevel, TaskGraph, TaskNode, TaskState } from './dag';
import { topologicalSort, criticalPath, progressStats, type ProgressStats } from './scheduler';

export type GraphFormat = 'mermaid' | 'dot' | 'text' | 'compact';

/** 危险色（高风险节点、不可逆边） */
const COLOR_DANGER = '#dc3545';
/** 中性色（simple 节点边框） */
const COLOR_NEUTRAL = '#999';

/**
 * 不可逆风险判定：L3/L4 视为不可逆（需人工确认）。
 *
 * dag.ts 尚未导出同名函数，故暂在本文件内定义；将来 dag.ts 导出
 * isIrreversible(risk: RiskLevel) 后，迁移过去并从本文件删除。
 */
function isIrreversible(risk: RiskLevel): boolean {
  return risk === 'L3' || risk === 'L4';
}

/** 状态 → 节点填充色（进度） */
const STATE_FILL: Record<TaskState, string> = {
  pending: '#f0f0f0',
  ready: '#fff3cd',
  running: '#d1ecf1',
  blocked: '#f8d7da',
  done: '#d4edda',
  failed: '#f5c6cb',
  skipped: '#e2e3e5',
  cancelled: '#e2e3e5',
  reviewing: '#ffe0b2',
};

/** 复杂度 → 节点边框（complex 红粗框以醒目区分 simple/complex） */
const COMPLEXITY_BORDER: Record<'simple' | 'complex', string> = {
  complex: `stroke:${COLOR_DANGER},stroke-width:3px`,
  simple: `stroke:${COLOR_NEUTRAL},stroke-width:1px`,
}

const STATE_ICON: Record<TaskState, string> = {
  pending: '○',
  ready: '●',
  running: '▶',
  blocked: '⏸',
  done: '✓',
  failed: '✗',
  skipped: '⊘',
  cancelled: '⊝',
  reviewing: '⏳',
};

/** 格式化任务图 */
export function formatGraph(graph: TaskGraph, format: GraphFormat = 'text'): string {
  switch (format) {
    case 'mermaid':
      return formatMermaid(graph);
    case 'dot':
      return formatDot(graph);
    case 'compact':
      return formatCompact(graph);
    case 'text':
    default:
      return formatText(graph);
  }
}

/** Mermaid flowchart 代码（OpenCode TUI 可渲染） */
function formatMermaid(graph: TaskGraph): string {
  const lines: string[] = [];
  lines.push('```mermaid');
  lines.push('graph LR');
  // classDef 按 complexity 分色：complex 红粗框，simple 细灰框（边框复用 COMPLEXITY_BORDER）
  lines.push(`  classDef complex ${COMPLEXITY_BORDER.complex},color:${COLOR_DANGER}`);
  lines.push(`  classDef simple ${COMPLEXITY_BORDER.simple}`);

  // 节点定义
  for (const [id, node] of graph.nodes) {
    const fill = STATE_FILL[node.state] ?? STATE_FILL.pending;
    const isComplex = node.complexity === 'complex';
    const border = isComplex ? COMPLEXITY_BORDER.complex : COMPLEXITY_BORDER.simple;
    const mark = isComplex ? '⚡' : '';
    const label = `${id}[${mark}${id}: ${escapeMermaid(node.name)}]`;
    lines.push(`  ${label}`);
    // 内联 style 同时承载状态填充与复杂度边框（渲染器无关，保证可见）
    lines.push(`  style ${id} fill:${fill},${border}`);
    // class 按 complexity 分色（语义 + 兼容读取 class 的工具）
    lines.push(`  class ${id} ${isComplex ? 'complex' : 'simple'}`);
  }
  lines.push('');

  // 边（linkStyle 只接受边序号，故风险边需在此按输出顺序收集）
  const riskEdgeIndexes: number[] = [];
  let edgeIndex = 0;
  for (const [id, node] of graph.nodes) {
    for (const dep of node.deps) {
      if (!graph.nodes.has(dep.task)) {
        continue;
      }
      const arrow = dep.type === 'soft' ? '-.->' : '-->';
      const label = dep.type === 'soft' ? `|soft|` : dep.type === 'data' ? `|data|` : '';
      lines.push(`  ${dep.task} ${arrow}${label} ${id}`);
      // 指向高风险节点的边标红（风险归属目标节点，与 text/dot 的 ⚠L3 标记一致）
      if (isIrreversible(node.risk)) {
        riskEdgeIndexes.push(edgeIndex);
      }
      edgeIndex += 1;
    }
  }
  if (riskEdgeIndexes.length > 0) {
    lines.push(`  linkStyle ${riskEdgeIndexes.join(',')} ${COMPLEXITY_BORDER.complex}`);
  }
  lines.push('```');
  return lines.join('\n');
}

/** Graphviz dot 代码 */
function formatDot(graph: TaskGraph): string {
  const lines: string[] = [];
  lines.push('digraph conductor {');
  lines.push('  rankdir=LR;');
  lines.push('  node [shape=box, style="rounded,filled"];');
  lines.push('');

  for (const [id, node] of graph.nodes) {
    const fillcolor = STATE_FILL[node.state] ?? STATE_FILL.pending;
    const riskTag = isIrreversible(node.risk) ? ` ⚠${node.risk}` : '';
    const cxTag = node.complexity === 'complex' ? ' ⚡complex' : '';
    lines.push(`  ${id} [label="${id}: ${escapeDot(node.name)}${riskTag}${cxTag}", fillcolor="${fillcolor}"];`);
  }
  lines.push('');

  for (const [id, node] of graph.nodes) {
    for (const dep of node.deps) {
      if (!graph.nodes.has(dep.task)) {
        continue;
      }
      const style = dep.type === 'soft' ? 'dashed' : 'solid';
      lines.push(`  ${dep.task} -> ${id} [style=${style}];`);
    }
  }
  lines.push('}');
  return lines.join('\n');
}

/** 紧凑文本（单行进度条） */
function formatCompact(graph: TaskGraph): string {
  const stats = progressStats(graph);
  const pct = Math.round(stats.completionRate * 100);
  const barLen = 20;
  const filled = Math.round((stats.done / Math.max(stats.total, 1)) * barLen);
  const bar = '█'.repeat(filled) + '░'.repeat(barLen - filled);
  const statusIcon = stats.failed > 0 ? '⚠' : stats.blocked > 0 ? '⏸' : stats.reviewing > 0 ? '⏳' : isRunning(stats) ? '▶' : '○';
  return `${statusIcon} [${bar}] ${pct}% | ${graph.name} | done ${stats.done}/${stats.total} | run ${graph.id}`;
}

/** 标准文本输出（拓扑序 + 状态明细 + 关键路径） */
function formatText(graph: TaskGraph): string {
  const stats = progressStats(graph);
  const order = topologicalSort(graph);
  const cp = criticalPath(graph);
  const complexCount = Array.from(graph.nodes.values()).filter(n => n.complexity === 'complex').length;

  const lines: string[] = [];
  lines.push(`任务图: ${graph.name}  (run_id: ${graph.id})`);
  lines.push(
    `系统层级: ${graph.system_level}  |  节点: ${stats.total}  |  完成: ${(stats.completionRate * 100).toFixed(0)}%`,
  );
  lines.push(
    `进度: done=${stats.done} ready=${stats.ready} pending=${stats.pending} running=${stats.running} blocked=${stats.blocked} reviewing=${stats.reviewing} failed=${stats.failed} skipped=${stats.skipped}`,
  );
  lines.push(
    `复杂度: simple=${stats.total - complexCount} complex=${complexCount}${complexCount > 0 ? '（complex 节点执行前需 SDD 设计方案）' : ''}`,
  );
  lines.push(`关键路径: ${cp.path.join(' → ')}  (${formatDuration(cp.duration)})`);
  lines.push('');
  lines.push('拓扑序：');
  order.forEach((id, i) => {
    const node = graph.nodes.get(id)
    if (!node) {
      return; // topologicalSort 返回图外 id 时跳过，不让渲染崩掉整个计划输出
    }
    lines.push(`  ${i + 1}. ${formatNodeLine(node)}`);
  });
  return lines.join('\n');
}

function formatNodeLine(node: TaskNode): string {
  const icon = STATE_ICON[node.state] ?? '?';
  const riskTag = isIrreversible(node.risk) ? ` ⚠${node.risk}` : '';
  const complexity = node.complexity === 'complex' ? 'complex' : 'simple';
  const retry = node.retry_count ? ` retry=${node.retry_count}/${node.max_retry ?? 2}` : '';
  return `${icon} ${node.id} ${node.name} [${node.task}/${node.executor}] ${node.state}${riskTag} complexity=${complexity}${retry} eta=${formatDuration(node.eta)}`;
}

function formatDuration(sec: number): string {
  if (sec < 60) {
    return `${sec}s`;
  }
  if (sec < 3600) {
    return `${(sec / 60).toFixed(1)}m`;
  }
  return `${(sec / 3600).toFixed(1)}h`;
}

function isRunning(stats: ProgressStats): boolean {
  return stats.running > 0;
}

/**
 * Mermaid 实体码转义表：这些字符在标签里会被解析成语法结构（`[` 收尾标签、`'` 开引号等），
 * 转成 #NN; 形式后按原字符渲染。单次替换完成，避免先转 `'` 再把 `#34;` 的分号二次转义。
 */
const MERMAID_ENTITY: Record<string, string> = {
  '[': '#91;',
  ']': '#93;',
  '"': '#34;',
  '(': '#40;',
  ')': '#41;',
  '{': '#123;',
  '}': '#125;',
  '|': '#124;',
};

function escapeMermaid(s: string): string {
  return s.replace(/[[\]"(){}|]/g, c => MERMAID_ENTITY[c] ?? c);
}

function escapeDot(s: string): string {
  return s.replace(/"/g, '\\"');
}
