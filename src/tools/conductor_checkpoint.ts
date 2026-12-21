import { resolveWorktree } from '../conductor/core/paths';
import { toContent, type V2ToolContext } from './shared/result';
import fs from 'fs';
import { type TaskGraph } from '../conductor/core/dag';

import { progressStats } from '../conductor/core/scheduler';
import {
  loadGraph,
  saveGraph,
  saveCheckpoint,
  listCheckpoints,
  rollbackTo,
  listRuns,
  resolveRunDir,
} from '../conductor/core/persist';
import { selectResumableRun, digestRun, formatCandidateCard, formatResumeDirective } from '../conductor/core/resume';
import { planNextStep } from '../conductor/core/dispatch-step';

interface CheckpointArgs {
  action: 'save' | 'list' | 'rollback' | 'resume';
  run_id?: string;
  node_id?: string;
  snapshot?: string;
}

/**
 * conductor_checkpoint: checkpoint 与回滚工具
 *
 * 支持：
 * - save: 为指定节点保存 checkpoint（当前节点状态快照）
 * - list: 列出某 run / 某节点的 checkpoints
 * - rollback: 回滚到某 checkpoint（重置该节点及其后继为 pending）
 * - resume: 从最新 checkpoint 恢复整个任务图（找到最后一个 running/blocked 节点）
 */
export function createTool(location: string) {
  return {
    name: 'conductor_checkpoint',
    description: `conductor checkpoint 管理：保存快照、回滚、跨会话恢复。

模式：
- save: 为节点保存 checkpoint（记录当前状态与产物路径）
- list: 列出 checkpoints
- rollback: 回滚到某节点的 checkpoint（重置该节点及其后继为 pending）
- resume: 跨会话恢复——加载任务图并找出可继续执行的节点`,
    input: {
      type: 'object' as const,
      properties: {
        action: { type: 'string', enum: ['save', 'list', 'rollback', 'resume'], description: 'checkpoint 动作' },
        run_id: { type: 'string', description: '任务图运行 ID（resume 不传则自动选 run）' },
        node_id: { type: 'string', description: 'save/list/rollback 时指定节点 ID（list 不指定则列出整个 run 的）' },
        snapshot: { type: 'string', description: 'save 动作：checkpoint 快照内容（如产物路径、执行结果摘要）' },
      },
      required: ['action'],
      additionalProperties: false,
    },
    async execute(args: CheckpointArgs, context: V2ToolContext) {
    const worktree = resolveWorktree({ directory: location });
    // resume 无 run_id：走选 run 子协议，不预加载（避免误报 run_id 不存在）
    if (args.action === 'resume' && !args.run_id) {
      return toContent(await handleResumeSelectRun(worktree));
    }

    const graph = loadGraph(worktree, args.run_id ?? '');
    if (!graph) {
      return toContent(errorResult(`run_id=${args.run_id} 不存在或加载失败。可用：${listRuns(worktree).slice(-5).join(', ') || '（无）'}`));
    }

    if (args.action === 'save') {
      return toContent(handleSave(args, worktree, graph));
    }
    if (args.action === 'list') {
      return toContent(handleList(args, worktree, graph));
    }
    if (args.action === 'rollback') {
      return toContent(handleRollback(args, worktree));
    }
    if (args.action === 'resume') {
      return toContent(await smartResume(worktree, args.run_id!, graph, false));
    }
    return toContent(errorResult(`未知 action: ${args.action}`));
    },
  };
}

function handleSave(args: CheckpointArgs, worktree: string, graph: TaskGraph): { title: string; output: string; metadata: Record<string, unknown> } {
  if (!args.node_id) {
    return errorResult('save 动作需要 node_id');
  }
  const node = graph.nodes.get(args.node_id);
  if (!node) {
    return errorResult(`节点 ${args.node_id} 不存在`);
  }
  const snapshotData: Record<string, unknown> = {
    node_state: node.state,
    node_name: node.name,
    task: node.task,
    executor: node.executor,
    retry_count: node.retry_count ?? 0,
  };
  if (args.snapshot) {
    snapshotData.user_snapshot = args.snapshot;
  }
  const file = saveCheckpoint(worktree, args.run_id!, args.node_id, snapshotData);
  node.checkpoint = args.snapshot ?? file;
  saveGraph(worktree, graph);
  return {
    title: `checkpoint 已保存: ${args.node_id}`,
    output: `节点 ${args.node_id}（${node.name}）的 checkpoint 已保存：
  文件: ${file}
  状态: ${node.state}
  快照: ${args.snapshot ?? '（无）'}

可用于回滚：conductor_checkpoint(action=rollback, run_id=${args.run_id}, node_id=${args.node_id})`,
    metadata: { action: 'save', run_id: args.run_id, node_id: args.node_id, checkpoint_file: file },
  };
}

function handleList(args: CheckpointArgs, worktree: string, graph: TaskGraph): { title: string; output: string; metadata: Record<string, unknown> } {
  const runId = args.run_id!;
  const cps = listCheckpoints(worktree, runId, args.node_id);
  if (cps.length === 0) {
    return {
      title: '无 checkpoint',
      output: `run_id=${args.run_id}${args.node_id ? `, node_id=${args.node_id}` : ''} 下无 checkpoint。
保存 checkpoint：conductor_checkpoint(action=save, run_id=${args.run_id}, node_id=<ID>, snapshot="<摘要>")`,
      metadata: { action: 'list', count: 0 },
    };
  }
  const lines = cps.map((f, i) => {
    const fullPath = `${resolveRunDir(worktree, runId)}/checkpoints/${f}`;
    let detail = '';
    try {
      const content: unknown = JSON.parse(fs.readFileSync(fullPath, 'utf-8'));
      const c = (content && typeof content === 'object' ? content : {}) as Record<string, unknown>;
      const snapshot = typeof c.user_snapshot === 'string' ? c.user_snapshot.slice(0, 60) : '';
      detail = ` | ${c.node_state ?? '?'} | ${snapshot}`;
    } catch {
      // checkpoint 文件可能损坏或格式异常，跳过详情展示
    }
    return `  ${i + 1}. ${f}${detail}`;
  });
  return {
    title: `${cps.length} 个 checkpoint`,
    output: `run_id=${args.run_id}${args.node_id ? `, node_id=${args.node_id}` : ''}\n\n${lines.join('\n')}`,
    metadata: { action: 'list', run_id: args.run_id, node_id: args.node_id, count: cps.length, checkpoints: cps },
  };
}

function handleRollback(args: CheckpointArgs, worktree: string): { title: string; output: string; metadata: Record<string, unknown> } {
  if (!args.node_id) {
    return errorResult('rollback 动作需要 node_id');
  }
  const result = rollbackTo(worktree, args.run_id!, args.node_id);
  return {
    title: result.success ? `已回滚到 ${args.node_id}` : '回滚失败',
    output: `${result.message}

任务图已更新，可继续调度：
conductor_dispatch(action=next, run_id=${args.run_id})`,
    metadata: { action: 'rollback', run_id: args.run_id, node_id: args.node_id, success: result.success },
  };
}

async function handleResumeSelectRun(worktree: string): Promise<{ title: string; output: string; metadata: Record<string, unknown> }> {
  const runIds = listRuns(worktree).slice().reverse(); // 最近 → 最早
  const graphs: TaskGraph[] = [];
  const failedLoads: string[] = [];
  for (const id of runIds) {
    const g = loadGraph(worktree, id);
    if (g) {
      graphs.push(g);
    } else {
      failedLoads.push(id);
    }
  }
  const decision = selectResumableRun(graphs);
  if (decision.candidates.length === 0) {
    return {
      title: '无可恢复 run',
      output: `无未达终态的 run。${failedLoads.length > 0 ? `加载失败: ${failedLoads.join(', ')}。` : ''}用 conductor_plan 新建任务图。`,
      metadata: { action: 'resume', auto_picked: null, candidates: 0, failed_loads: failedLoads },
    };
  }
  // 恰 1 个 → 自动选，继续走下方完整恢复
  if (decision.pick) {
    return smartResume(worktree, decision.pick.id, decision.pick, true);
  }
  // ≥2 → 列候选卡，交用户选
  const cards = decision.candidates.map((g) => formatCandidateCard(digestRun(g)));
  return {
    title: `${decision.candidates.length} 个可恢复 run`,
    output: `发现 ${decision.candidates.length} 个可恢复 run（非终态），请选择后恢复：\nconductor_checkpoint(action=resume, run_id=<ID>)\n\n${cards.map((c, i) => `${i + 1}. ${c}`).join('\n\n')}`,
    metadata: {
      action: 'resume', auto_picked: null,
      candidates: decision.candidates.map((g) => digestRun(g)),
      failed_loads: failedLoads,
    },
  };
}

async function smartResume(
  worktree: string,
  runId: string,
  graph: TaskGraph,
  autoPicked: boolean,
): Promise<{ title: string; output: string; metadata: Record<string, unknown> }> {
  const plan = planNextStep(graph, worktree); // reconcile（in-memory 纠偏）+ pickNext + 门检查（只读）
  saveGraph(worktree, graph); // 落盘纠偏结果（resume 唯一写副作用；不转 running）
  const stats = progressStats(graph);
  const dig = digestRun(graph);
  const directive = formatResumeDirective({
    run_id: graph.id, name: graph.name, chip: dig.chip, system_level: graph.system_level,
    progress_pct: dig.progress_pct, done: dig.done, total: dig.total,
    requeued: plan.reconcile.requeued.map((id) => {
      const n = graph.nodes.get(id);
      return { id, task: n?.task ?? '' };
    }),
    blockedKept: plan.reconcile.blockedKept.map((id) => {
      const n = graph.nodes.get(id);
      return { id, name: n?.name ?? '' };
    }),
    gate2Ok: plan.gateBlocks.gate2Ok,
    gate3Missing: plan.gateBlocks.gate3Missing,
    nextNodeId: plan.node?.id ?? null,
    nextNodeName: plan.node?.name ?? null,
  });
  return {
    title: `已恢复任务图: ${runId}`,
    output: directive,
    metadata: {
      action: 'resume', run_id: graph.id, auto_picked: autoPicked,
      requeued: plan.reconcile.requeued,
      promoted: plan.reconcile.promoted,
      blocked_kept: plan.reconcile.blockedKept,
      gate2: plan.gateBlocks.gate2Ok,
      gate3_missing: plan.gateBlocks.gate3Missing,
      next_node: plan.node?.id ?? null,
      ready_nodes: Array.from(graph.nodes.values()).filter((n) => n.state === 'ready').map((n) => n.id),
      stats,
    },
  };
}

function errorResult(message: string): { title: string; output: string; metadata: Record<string, unknown> } {
  return {
    title: 'conductor_checkpoint 失败',
    output: message,
    metadata: { action: 'error', success: false, error: message },
  };
}
