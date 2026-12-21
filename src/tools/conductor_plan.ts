import { resolveWorktree } from '../conductor/core/paths';
import { toContent, type V2ToolContext } from './shared/result';
import fs from 'fs';
import path from 'path';
import {
  createGraph,
  addNode,
  serializeDraft,
  deserialize,
  nowStamp,
  type TaskGraph,
  type TaskNode,
  type TaskContext,
  type SystemLevel,
  LEGAL_EXECUTORS,
} from '../conductor/core/dag';
import { validateGraph, type ValidationResult } from '../conductor/core/validator';
import { topologicalSort, criticalPath, progressStats } from '../conductor/core/scheduler';
import { formatGraph, type GraphFormat } from '../conductor/core/formatter';
import { enrichGraph, type EnrichOp } from '../conductor/core/enricher';
import {
  loadTemplates,
  matchTemplates,
  instantiateTemplate,
  instantiateTemplates,
  getAtomicTasks,
  type TaskTemplate,
  type TemplateNode,
  type TemplateEdge,
} from '../conductor/core/templates';
import { saveGraph, generateRunId } from '../conductor/core/persist';
import { scanAll } from '../conductor/core/routing';
import {
  loadTaskContext,
  validateTaskContext,
  deepReplace,
  setTaskContextConfirmed,
  setFrontmatterField,
} from './shared/task-context';


interface PlanArgs {
  action?: 'generate' | 'validate_context' | 'confirm_context' | 'confirm_plan';
  description?: string;
  system_level?: 'L0' | 'L1' | 'L2';
  nodes?: string;
  edges?: string;
  ops?: string;
  list_templates?: boolean;
  format?: 'text' | 'mermaid' | 'dot' | 'compact';
  run_name?: string;
  draft?: string;
  user_confirmed?: boolean;
  confirm_selected?: string;
  ctx_confirm_selected?: string;
}

type ToolResult = { title: string; output: string; metadata: Record<string, unknown> };

/**
 * conductor_plan: 长任务分解为 DAG（统一流程）
 *
 * 不再区分模式。整体流程一条龙：
 *   模板匹配 > LLM 生成 > 丰富(ops) > 算法验证 > 草稿返回（门 2 前零落盘）
 *
 * 门 2 前零落盘：generate/ops 微调不写 runs/，DAG 以 draft_json 返回由模型上下文携带；
 * 迭代微调时把 draft 回传（同一 run_id 恒定，跨进程重启也稳定）；
 * confirm_plan 时校验通过才首次落盘 runs/<id>/graph.json。
 *
 * - 先按 description + system_level 匹配模板；命中则实例化为骨架。
 * - 否则用 LLM 提供的 nodes/edges 构造（LLM 在生成时即根据输入、原子任务语义、
 *   经验知识自主优化丰富，无需单独 enrich 步骤）。
 * - 可选 ops：在 draft 基础上再做一次结构化微调（拆分/补依赖/补参数/裁剪）。
 * - 算法验证（环/依赖/资源/层级一致性）→ 失败返回 errors 让 LLM 修正重试。
 */
export function createTool(location: string) {
  return {
    name: 'conductor_plan',
    description: `conductor 核心工具：把长任务分解为任务图（DAG）。

统一流程（门 2 前零落盘，DAG 以 draft_json 由模型上下文携带）：
1. 按 description + system_level 匹配模板，命中则实例化为骨架
2. 无匹配或想覆盖模板时，由 LLM 提供 nodes/edges（生成时即自主优化丰富）
3. 迭代微调：回传上次返回的 draft（run_id 不变），可选 ops 结构化微调
4. 算法验证（环/依赖/资源/层级一致性），失败返回 errors
5. 用户确认 DAG 后调 conductor_plan(action="confirm_plan", draft="<上次返回的draft_json>")，校验通过才首次落盘 runs/<run_id>/graph.json

参数：
- description: 长任务描述（必填，用于模板匹配与记录）
- system_level: L0/L1/L2，默认 L2
- draft: 上次 generate 返回的 draft_json（迭代微调与 confirm_plan 时回传）
- nodes/edges: LLM 生成的 DAG（无 draft 且无模板匹配时用，JSON 字符串）
- ops: 结构化微调操作列表（可选，JSON 字符串）
- list_templates: true 时只列出可用模板目录，不生成 DAG
- format: 输出格式，默认 mermaid（便于用户直观查看）`,
  input: {
    type: 'object' as const,
    properties: {
      action: { type: 'string', enum: ['generate', 'validate_context', 'confirm_context', 'confirm_plan'], description: '动作：generate=生成DAG(默认), validate_context=校验TaskContext字段(dry-run,不写状态,门1前置), confirm_context=校验通过后标记已确认(门1), confirm_plan=标记DAG已确认(门2)' },
      description: { type: 'string', description: '长任务描述（用于模板匹配与 graph 记录；list_templates=true 时可省）' },
      system_level: { type: 'string', enum: ['L0', 'L1', 'L2'], description: 'OpenHarmony 系统层级：L0=mini/liteos_m, L1=small/liteos_a, L2=standard/linux。默认 L2' },
      nodes: { type: 'string', description: 'LLM 生成的节点数组 JSON（仅在模板未匹配时使用，JSON 字符串）' },
      edges: { type: 'string', description: 'LLM 生成的边数组 JSON（配合 nodes）' },
      ops: { type: 'string', description: "结构化微调操作列表 JSON：[{op:'split_node'...},{op:'add_edge'...},{op:'update_node'...},{op:'remove_node'...}]" },
      list_templates: { type: 'boolean', description: 'true 时只列出可用模板目录，不生成 DAG' },
      format: { type: 'string', enum: ['text', 'mermaid', 'dot', 'compact'], description: '输出格式：mermaid=图(默认, TUI 可渲染), text=拓扑序文本, dot=Graphviz, compact=单行进度条' },
      run_name: { type: 'string', description: '可选运行名称，便于在 status 中识别。不传则用 description 前 40 字符' },
      draft: { type: 'string', description: '上次 generate/微调返回的 draft_json。迭代微调时回传（run_id 保持不变）；confirm_plan 时必传，作为落盘内容' },
      user_confirmed: { type: 'boolean', description: 'confirm_plan 时必传 true：声明用户已确认 DAG。未传或 false 拒绝落盘' },
      confirm_selected: { type: 'string', description: '门 2 确认证据：用户实际选择的选项（如「确认，开始执行」），confirm_plan 时必传' },
      ctx_confirm_selected: { type: 'string', description: '门 1 确认证据：用户实际选择的选项（如「无误，确认」），confirm_context 时必传' },
    },
    required: [],
    additionalProperties: false,
  },
  async execute(args: PlanArgs, context: V2ToolContext) {
    const worktree = resolveWorktree({ directory: location });

    // 刷新原子任务缓存（validator/enricher/prompt 依赖）：confirm_plan 与 draft-resume+ops
    // 分支不经过 buildBaseGraph→loadTemplates，跨进程调用时缓存会为空，此处统一加载兜底
    loadTemplates(worktree);

    // 每次 plan 都刷新检视 skill 索引（review-skills.json + rules INDEX），保证新增 skill 立即生效
    const scan = scanAll(worktree);

    // action: validate_context（门 1 前置 dry-run：只校验不写状态）
    if (args.action === 'validate_context') {
      return toContent(handleValidateContext(args, worktree));
    }

    // action: confirm_context（门 1 解锁）
    if (args.action === 'confirm_context') {
      return toContent(handleConfirmContext(args, worktree));
    }

    // action: confirm_plan（门 2 解锁）
    if (args.action === 'confirm_plan') {
      return toContent(handleConfirmPlan(args, worktree));
    }

    // action: generate（默认，生成 DAG）
    return toContent(handleGenerate(args, worktree, scan));
  },
  };
}

// action 处理函数

/** action: validate_context（门 1 前置 dry-run：只校验不写状态） */
function handleValidateContext(args: PlanArgs, worktree: string): ToolResult {
  // 注意：不用默认 L2 —— 未传层级时跳过一致性校验，避免误报
  const systemLevel = (args.system_level ?? null) as SystemLevel | null;
  return validateContextResult(worktree, systemLevel);
}

/** action: confirm_context（门 1 解锁） */
function handleConfirmContext(args: PlanArgs, worktree: string): ToolResult {
  if (!args.ctx_confirm_selected) {
    return errorResult('confirm_context 需要 ctx_confirm_selected（门 1 确认证据：用户实际选择的选项，如「无误，确认」）');
  }
  return confirmContextResult(worktree, args.ctx_confirm_selected);
}

/** action: confirm_plan（门 2 解锁：唯一落盘点） */
function handleConfirmPlan(args: PlanArgs, worktree: string): ToolResult {
  const format = (args.format ?? 'mermaid') as GraphFormat;
  if (!args.draft) {
    return errorResult('confirm_plan 需要 draft 参数（上次 generate/微调返回的 draft_json 原文）');
  }
  if (args.user_confirmed !== true) {
    return errorResult('confirm_plan 需要 user_confirmed=true（门 2 须经用户确认）');
  }
  if (!args.confirm_selected) {
    return errorResult('confirm_plan 需要 confirm_selected（用户实际选择的选项，如「确认，开始执行」）');
  }
  const selected = args.confirm_selected.trim();
  const hasPositive = /确认|同意|开始|OK|okay|yes|是|好/i.test(selected);
  if (!hasPositive) {
    return errorResult(`confirm_plan 拒绝：confirm_selected（"${args.confirm_selected}"）不是明确的确认语义，用户未确认 DAG`);
  }
  const graph = parseDraft(args.draft);
  if (!graph) {
    return errorResult('draft 解析失败：请原样回传上次返回的 draft_json');
  }
  // 门 2 落盘前校验依赖原子任务集：confirm 可能与 generate 不同进程，补加载触发模板扫描
  loadTemplates(worktree);
  const v = validateGraph(graph);
  if (!v.valid) {
    return validationFailedResult(graph, v, 'draft-confirm', format, null, false);
  }
  // 门 2 前复验门 1
  const tcFinal = loadTaskContext(worktree);
  if (tcFinal.result.parseError || !tcFinal.result.confirmed) {
    return errorResult('TaskContext 未确认（门 1），请先 conductor_plan(action="confirm_context")');
  }
  graph.confirmed = true;
  graph.confirm_evidence = { selected, at: nowStamp() };
  graph.updated_at = nowStamp();
  saveGraph(worktree, graph); // 门 2 唯一落盘点：首次写入 runs/<id>/graph.json
  planningRunId = null;
  const stats = progressStats(graph);
  const complexCount = Array.from(graph.nodes.values()).filter((n) => n.complexity === 'complex').length;
  return {
    title: `DAG 已确认: ${graph.name}`,
    output: `✅ DAG 已确认（门 2 通过），已落盘 runs/${graph.id}/graph.json\nrun_id: ${graph.id}\n节点: ${stats.total}  复杂度: simple=${stats.total - complexCount}/complex=${complexCount}\n\n现在可以执行 conductor_dispatch(action=next, run_id=${graph.id})`,
    metadata: { action: 'confirm_plan', run_id: graph.id, confirmed: true, node_count: stats.total, persisted: true },
  };
}

/** action: generate（默认，生成 DAG） */
function handleGenerate(args: PlanArgs, worktree: string, scan: ReturnType<typeof scanAll>): ToolResult {
  const systemLevel = (args.system_level ?? 'L2') as SystemLevel;
  const format = (args.format ?? 'mermaid') as GraphFormat;

  // review-skills 已在 execute 入口刷新（scanAll 副作用），此处直接用其结果做输出提示
  const scanNote = `\nℹ review-skills 已扫描刷新：${scan.indexes.length} 索引\n`;

  // 门 1 检查 + TaskContext 解析（结构错误优先于未确认）；单次请求只读盘一次，向下透传
  const tc = loadTaskContext(worktree);
  const gateResult = checkTaskContextGate(tc, systemLevel);
  if (gateResult) {
    return gateResult;
  }

  // 列模板目录
  if (args.list_templates) {
    return listTemplatesResult(worktree);
  }

  // 生成 DAG：统一流程
  if (!args.description) {
    return errorResult('需要 description 参数（长任务描述）。若只想查看模板，设 list_templates=true。');
  }

  // 步骤 0：draft 回传（迭代微调 or 重建场景）。草稿由模型上下文携带，run_id 随 draft 恒定。
  let base: TaskGraph;
  let source: string;
  const draftGraph = args.draft ? parseDraft(args.draft) : null;
  if (args.draft && !draftGraph) {
    return errorResult('draft 解析失败：请原样回传上次返回的 draft_json，不要改写或截断');
  }
  if (draftGraph) {
    base = draftGraph;
    source = 'draft-resume';
    planningRunId = draftGraph.id; // 回传即锚定：进程内缓存同步，双保险
  } else {
    // 步骤 1：模板匹配（命中则为骨架，LLM 可在此基础上用 ops 微调）
    // 步骤 2：无匹配 → 用 LLM 提供的 nodes/edges（LLM 生成时已自主优化）
    const build = buildBaseGraph(args, worktree, systemLevel, tc);
    if (!build.ok) {
      return build.result;
    }
    base = build.base;
    source = build.source;
  }

  // 步骤 3：可选 ops 微调（在基础图上做结构化优化：split/add_edge/update/remove）
  const ops = applyOpsIfPresent(args, base, source, format);
  if (ops.fail) {
    return ops.fail;
  }
  base = ops.base;
  source = ops.source;

  // 步骤 4：算法验证
  const validation = validateGraph(base);
  if (!validation.valid) {
    return validationFailedResult(base, validation, source, format, ops.enrichInfo, false);
  }

  // 步骤 4.5：注入 TaskContext 快照 + 占位符实例化（node.params 的 {{key}} → 真值）
  // 两层快照同源同时刻生成（graph.params 直存 / node.params 经 deepReplace），天然一致
  const unresolved = injectTaskContextSnapshot(base, tc);

  // 步骤 5：草稿返回（门 2 前零落盘）
  return draftAndReturn(base, source, validation, format, ops.enrichInfo, scanNote, unresolved);
}

// 生成流程辅助函数

/** 门 1 检查 + TaskContext 解析（结构错误优先于未确认）。tc 由调用方加载传入，避免同请求重复读盘 */
function checkTaskContextGate(tc: ReturnType<typeof loadTaskContext>, systemLevel: SystemLevel): ToolResult | null {
  if (tc.result.parseError) {
    return errorResult(`TaskContext 解析失败（门 1 未通过）。\n\n${tc.result.parseError}`);
  }
  if (!tc.result.confirmed) {
    return errorResult(`TaskContext 未确认（门 1 未通过）。

请先与用户确认收集的信息后执行：
conductor_plan(action="confirm_context")

确认后才可生成 DAG。`);
  }
  // 确认后二次校验（防确认后被改动）+ system_level 一致性
  const tv = validateTaskContext(tc.result.fields);
  const ctxLevel = tc.result.fields.system_level;
  if (!tv.ok || (ctxLevel && ctxLevel !== systemLevel)) {
    const lines = [
      ...tv.missing.map((m) => `✗ 缺失必填字段: ${m}`),
      ...tv.errors.map((e) => `✗ ${e}`),
    ];
    if (ctxLevel && ctxLevel !== systemLevel) {
      lines.push(`✗ system_level 不一致: PROJECT.md=${ctxLevel}，本次生成=${systemLevel}`);
    }
    return errorResult(`TaskContext 校验失败（PROJECT.md 可能在确认后被修改）：\n\n${lines.join('\n')}\n\n请重跑 task-intake 修正后重新确认（validate_context → confirm_context）。`);
  }
  return null;
}

/** 步骤 1-2：模板匹配或 LLM 生成，返回基础图与来源 */
function buildBaseGraph(
  args: PlanArgs,
  worktree: string,
  systemLevel: SystemLevel,
  tc: ReturnType<typeof loadTaskContext>,
): { ok: true; base: TaskGraph; source: string } | { ok: false; result: ToolResult } {
  const templates = loadTemplates(worktree);
  const taskType = tc.result.fields.task_type;
  const description = args.description ?? '';
  // 多模板匹配：混合任务（如"适配+XTS"）命中多族时合并骨架，task 去重 + 族间串行桥接
  const tpls = templates.length > 0 ? matchTemplates(description, systemLevel, templates, taskType) : [];

  if (tpls.length > 0) {
    const nodes = instantiateTemplates(tpls);
    const base = buildGraphFromNodes(nodes, description, systemLevel, args.run_name);
    // 模板骨架优先：nodes 仅在无匹配时生效。显式提示防静默丢弃（三轮实测：agent 传 nodes
    // 定制参数被无提示吞掉，被迫多轮 ops 回补）
    if (args.nodes) {
      const tplNames = tpls.map((t) => t.name).join('+');
      return { ok: true as const, base, source: `${tplNames}（nodes 已忽略：模板命中时结构走骨架，定制用 ops.update_node 填 params，全自建需换无匹配的 description 或说明意图）` };
    }
    return { ok: true as const, base, source: tpls.map((t) => t.name).join('+') };
  }

  if (args.nodes) {
    // 步骤 2：无匹配 → 用 LLM 提供的 nodes/edges（LLM 生成时已自主优化）
    const parsed = parseNodesEdges(args.nodes, args.edges);
    if (!parsed.ok) {
      return { ok: false as const, result: errorResult(parsed.error) };
    }
    const tempTpl: TaskTemplate = {
      type: 'task-template',
      name: 'llm-generated',
      description,
      applicable_when: '',
      system_level: [systemLevel],
      scenarios: [],
      nodes: parsed.nodes,
      edges: parsed.edges,
    };
    const nodes = instantiateTemplate(tempTpl);
    const base = buildGraphFromNodes(nodes, description, systemLevel, args.run_name);
    return { ok: true as const, base, source: 'llm-generated' };
  }

  // 同进程未回传 draft → 引导回传（同一规划会话内复用 run_id）
  if (planningRunId) {
    return {
      ok: false as const,
      result: errorResult(`已有进行中的规划（run_id=${planningRunId}）。请回传 draft 迭代微调；如需放弃旧草稿重新规划，传 run_name 指定新名称即可开启新 run`),
    };
  }

  // 既无模板匹配，LLM 也未提供 nodes → 引导 LLM 生成
  return {
    ok: false as const,
    result: {
      title: '未生成 DAG：需要 LLM 生成',
      output: `未匹配到模板（description="${args.description}", system_level=${systemLevel}），
且未提供 nodes 参数。

${templates.length > 0 ? `可用模板：\n${templates.map((t) => `- ${t.name} (${t.system_level.join('/')}): ${t.scenarios.join(', ')}`).join('\n')}\n` : '（无可用模板）'}
请按以下方式生成 DAG：
1. 参考 conductor.md 中"两类对等长任务"选择原子任务
2. 根据用户输入（芯片型号/驱动类型/板卡）拆分 adapt_driver、补充 params
3. 调 conductor_plan(description="...", system_level="...", nodes="<JSON>", edges="<JSON>")

合法原子任务: ${getAtomicTasks().join(', ')}
合法执行方: ${LEGAL_EXECUTORS.join(', ')}`,
      metadata: { matched: false, available_templates: templates.length },
    },
  };
}

/** ops 微调结果：skipped = 未生效，notes = 已生效但部分字段被拒（两者分开，避免计数误报） */
type EnrichInfo = {
  applied: number;
  skipped: Array<{ op: string; reason: string }>;
  notes: Array<{ op: string; reason: string }>;
};

/** 步骤 3：可选 ops 微调（在基础图上做结构化优化：split/add_edge/update/remove） */
function applyOpsIfPresent(
  args: PlanArgs,
  base: TaskGraph,
  source: string,
  format: GraphFormat,
): {
  base: TaskGraph;
  source: string;
  enrichInfo: EnrichInfo | null;
  fail: ToolResult | null;
} {
  if (!args.ops) {
    return { base, source, enrichInfo: null, fail: null };
  }
  const parsedOps = parseOps(args.ops);
  if (!parsedOps.ok) {
    return { base, source, enrichInfo: null, fail: errorResult(parsedOps.error) };
  }
  const result = enrichGraph(base, parsedOps.ops);
  const enrichInfo = { applied: result.applied, skipped: result.skipped, notes: result.notes };
  // 丰富后若验证失败，直接返回（不持久化）
  if (!result.validation.valid) {
    return { base: result.graph, source, enrichInfo, fail: validationFailedResult(result.graph, result.validation, source, format, enrichInfo, true) };
  }
  const newSource = source === 'llm-generated' ? 'llm-generated+ops' : source + '+ops';
  return { base: result.graph, source: newSource, enrichInfo, fail: null };
}

/** 步骤 4.5：注入 TaskContext 快照 + 占位符实例化（node.params 的 {{key}} → 真值） */
function injectTaskContextSnapshot(base: TaskGraph, tc: ReturnType<typeof loadTaskContext>): string[] {
  base.params = tc.result.fields as TaskContext;
  const unresolved = new Set<string>();
  for (const node of base.nodes.values()) {
    if (!node.params) {
      continue;
    }
    const dr = deepReplace(node.params, base.params);
    node.params = dr.value as Record<string, unknown>;
    for (const k of dr.unresolved) {
      unresolved.add(k);
    }
  }
  return [...unresolved];
}

// 辅助函数

function listTemplatesResult(worktree: string): ToolResult {
  const templates = loadTemplates(worktree);
  if (templates.length === 0) {
    return {
      title: '无可用模板',
      output: `conductor/templates/ 目录为空或不存在。\n请创建模板，或直接调 conductor_plan(description=..., nodes=...) 让 LLM 生成 DAG。`,
      metadata: { list_templates: true, count: 0 },
    };
  }
  const lines = templates.map((t, i) => {
    return `${i + 1}. ${t.name}
   适用层级: ${t.system_level.join('/')}
   场景关键词: ${t.scenarios.join(', ')}
   描述: ${t.description}
   节点数: ${t.nodes.length}`;
  });
  return {
    title: `找到 ${templates.length} 个模板`,
    output: lines.join('\n\n'),
    metadata: {
      list_templates: true,
      templates: templates.map((t) => ({ name: t.name, system_level: t.system_level, scenarios: t.scenarios })),
      count: templates.length,
    },
  };
}

function parseNodesEdges(
  nodesJson: string,
  edgesJson?: string,
): { ok: true; nodes: TemplateNode[]; edges: TemplateEdge[] } | { ok: false; error: string } {
  try {
    const nodes = JSON.parse(nodesJson);
    if (!Array.isArray(nodes)) {
      throw new Error('nodes 必须是数组');
    }
    let edges: TemplateEdge[] = [];
    if (edgesJson) {
      edges = JSON.parse(edgesJson);
      if (!Array.isArray(edges)) {
        throw new Error('edges 必须是数组');
      }
    }
    return { ok: true, nodes, edges };
  } catch (e: unknown) {
    return { ok: false, error: `解析 nodes/edges JSON 失败: ${e instanceof Error ? e.message : String(e)}\n请确保传入合法的 JSON 字符串。` };
  }
}

function parseOps(opsJson: string): { ok: true; ops: EnrichOp[] } | { ok: false; error: string } {
  try {
    const ops = JSON.parse(opsJson);
    if (!Array.isArray(ops)) {
      throw new Error('ops 必须是数组');
    }
    return { ok: true, ops };
  } catch (e: unknown) {
    return {
      ok: false,
      error: `解析 ops JSON 失败: ${e instanceof Error ? e.message : String(e)}\n格式示例: [{"op":"split_node","id":"AD","into":[...],"edges":[...]},{"op":"add_edge","from":"A","to":"B"}]`,
    };
  }
}

function buildGraphFromNodes(
  nodes: TaskNode[],
  description: string,
  systemLevel: SystemLevel,
  runName?: string,
): TaskGraph {
  const name = runName ?? (description.length > 40 ? description.slice(0, 40) + '...' : description);

  // 同一规划会话内复用 run_id，会话判定交由进程内缓存 + confirm 后清空；
  // 显式传 run_name 视为用户要求开启新 run（逃生通道：放弃旧草稿重新规划）。
  if (!planningRunId || runName) planningRunId = generateRunId();
  const graph = createGraph(planningRunId, name, description, systemLevel);
  for (const node of nodes) {
    addNode(graph, node);
  }
  return graph;
}

function validationFailedResult(
  graph: TaskGraph,
  validation: ValidationResult,
  source: string,
  format: GraphFormat,
  enrichInfo: EnrichInfo | null,
  afterOps: boolean,
): ToolResult {
  const fixHint = `修复建议：
- 环依赖：检查 deps 引用方向，依赖应指向前序节点
- 依赖缺失：确保所有 deps.task 都在 nodes 中存在
- 资源冲突：为独占同一资源的节点添加 hard 依赖使其串行
- L2 不应出现 generate_linker_script/interrupt_vector/kernel_init

合法原子任务: ${getAtomicTasks().join(', ')}
合法执行方: ${LEGAL_EXECUTORS.join(', ')}`;

  let enrichSection = '';
  if (enrichInfo) {
    const skips = enrichInfo.skipped.map((s) => `- ${s.op}: ${s.reason}`);
    const notes = enrichInfo.notes.map((s) => `- ${s.op}: ${s.reason}`);
    enrichSection = `\n\n${afterOps ? 'ops 丰富后' : ''}已应用 ${enrichInfo.applied} 个操作`
      + (skips.length > 0 ? `，跳过 ${skips.length} 个:\n${skips.join('\n')}` : '（无跳过）')
      + (notes.length > 0 ? `\n已生效但需留意:\n${notes.join('\n')}` : '')
      + '。原 DAG 未持久化。';
  }
  return {
    title: 'DAG 验证失败',
    output: `DAG 验证失败（source: ${source}），请修正后重试：

错误（必须修复）：
${validation.errors.map((e) => '✗ ' + e).join('\n')}

警告（建议处理）：
${validation.warnings.map((w) => '! ' + w).join('\n') || '（无）'}${enrichSection}

${fixHint}`,
    metadata: {
      valid: false,
      source,
      errors: validation.errors,
      warnings: validation.warnings,
      node_count: graph.nodes.size,
      ...(enrichInfo ? { ops_applied: enrichInfo.applied, ops_skipped: enrichInfo.skipped, ops_notes: enrichInfo.notes } : {}),
    },
  };
}

function draftAndReturn(
  graph: TaskGraph,
  source: string,
  validation: ValidationResult,
  format: GraphFormat,
  enrichInfo: EnrichInfo | null,
  scanNote: string,
  unresolved: string[],
): ToolResult {
  const order = topologicalSort(graph);
  const cp = criticalPath(graph);
  const stats = progressStats(graph);
  const complexNodes = Array.from(graph.nodes.values()).filter((n) => n.complexity === 'complex');
  const complexCount = complexNodes.length;
  const draft = serializeDraft(graph);

  const header = `✓ 任务图草稿已生成（门 2 前零落盘，source: ${source}）  run_id: ${graph.id}  系统层级: ${graph.system_level}  节点: ${stats.total}  复杂度: simple=${stats.total - complexCount}/complex=${complexCount}  关键路径: ${cp.path.join('→')} (${formatDuration(cp.duration)})`;

  const body = formatGraph(graph, format);

  const tail: string[] = [];
  if (unresolved.length > 0) {
    tail.push('');
    tail.push(`⚠ 未替换占位符：${unresolved.join(', ')}（TaskContext 缺字段，或任务特有参数需在 ops 补值）`);
  }
  if (enrichInfo) {
    tail.push('');
    tail.push(`ops 丰富：应用 ${enrichInfo.applied} 个${enrichInfo.skipped.length > 0 ? `，跳过 ${enrichInfo.skipped.length} 个` : '，无跳过'}`);
    enrichInfo.skipped.forEach((s) => tail.push(`  - ${s.op}: ${s.reason}`));
    enrichInfo.notes.forEach((s) => tail.push(`  ~ ${s.op}（已生效）: ${s.reason}`));
  }
  if (validation.warnings.length > 0) {
    tail.push('');
    tail.push('警告：');
    validation.warnings.forEach((w) => tail.push(`  ! ${w}`));
  }
  if (complexCount > 0) {
    tail.push('');
    tail.push(`⚠ ${complexCount} 个 complex 节点（${complexNodes.map((n) => n.id).join(', ')}）：确认 DAG（门 2）后需调 skill task-design-planner 生成 SDD 四文档，再执行。`);
  }
  tail.push('');
  tail.push(`⚠ 草稿未落盘。微调：conductor_plan(description="...", draft="<下方原文>", ops="<可选>")；确认：conductor_plan(action="confirm_plan", draft="<下方原文>", user_confirmed=true, confirm_selected="<用户选项>")，确认后才落盘 runs/${graph.id}/graph.json\n【draft_json 原文——回传时原样】：\n${draft}`);

  return {
    title: `任务图草稿: ${graph.name}`,
    output: [header, '', body, ...tail].filter(Boolean).join('\n'),
    metadata: {
      valid: true,
      source,
      run_id: graph.id,
      persisted: false,
      draft,
      system_level: graph.system_level,
      node_count: stats.total,
      complexity: { simple: stats.total - complexCount, complex: complexCount, complex_nodes: complexNodes.map((n) => n.id) },
      topological_order: order,
      critical_path: cp.path,
      critical_path_duration: cp.duration,
      warnings: validation.warnings,
      routing_auto_scanned: true,
      unresolved_placeholders: unresolved,
      ...(enrichInfo ? { ops_applied: enrichInfo.applied, ops_skipped: enrichInfo.skipped, ops_notes: enrichInfo.notes } : {}),
    },
  };
}

let planningRunId: string | null = null;

/** 解析模型回传的 draft_json：复用 deserialize 的完整归一化（state/deps/params 兑底），空图拒绝 */
function parseDraft(draftJson: string): TaskGraph | null {
  const graph = deserialize(draftJson);
  if (!graph || graph.nodes.size === 0) return null;
  return graph;
}

function errorResult(message: string): ToolResult {
  return {
    title: 'conductor_plan 失败',
    output: message,
    metadata: { success: false, error: message },
  };
}

/** 门 1 前置 dry-run：校验 TaskContext（结构/字段/层级一致性），不写任何状态 */
function validateContextResult(worktree: string, systemLevel: SystemLevel | null): ToolResult {
  const { result } = loadTaskContext(worktree);
  if (result.parseError) {
    return {
      title: 'TaskContext 校验失败（结构错误）',
      output: `✗ ${result.parseError}`,
      metadata: { action: 'validate_context', ok: false, kind: 'parse_error' },
    };
  }
  const v = validateTaskContext(result.fields);
  const lines: string[] = [
    ...v.missing.map((m) => `✗ 缺失必填字段: ${m}`),
    ...v.errors.map((e) => `✗ ${e}`),
  ];
  if (systemLevel && result.fields.system_level && result.fields.system_level !== systemLevel) {
    lines.push(`✗ system_level 不一致: PROJECT.md=${result.fields.system_level}，拟生成=${systemLevel}`);
  }
  // 非阻塞提示：新流程要求 L0 芯片适配显式选方案档位（32k/64k）；旧 PROJECT.md 未填时不拦截门 1
  const tierMissing = result.fields.system_level === 'L0'
    && (result.fields.task_type ?? 'chip-adapt') === 'chip-adapt'
    && !result.fields.solution_tier;
  const tierNote = tierMissing
    ? '建议补 solution_tier（32k/64k，≤ram_size）：后续 heap/栈/RTT/XTS 分镜像按方案档位而非物理 RAM 执行；缺失时回退 ram_size。请重跑 task-intake 问卷补齐。'
    : '';
  const ok = v.ok && lines.length === 0;
  return {
    title: ok ? 'TaskContext 校验通过' : 'TaskContext 校验未通过',
    output: ok
      ? `✓ 必填字段齐全、值合法${systemLevel ? `，system_level 与拟生成层级（${systemLevel}）一致` : ''}。
当前状态: ${result.confirmed ? '已确认（门 1 已通过）' : '未确认'}
${result.fields.solution_tier ? `适配方案: ${String(result.fields.solution_tier).toUpperCase()}（RAM ${result.fields.ram_size}KB）` : ''}
${tierNote ? `\n⚠ ${tierNote}` : ''}

${result.confirmed ? '可直接生成 DAG：conductor_plan(description="...", system_level=...)' : '可与用户确认后执行门 1：conductor_plan(action="confirm_context")'}`
      : `字段问题（重跑 task-intake 对应提问补齐后重试）：
${lines.join('\n')}`,
    metadata: {
      action: 'validate_context',
      ok,
      confirmed: result.confirmed,
      missing: v.missing,
      errors: v.errors,
      ...(result.fields.chip ? { chip: result.fields.chip } : {}),
      ...(result.fields.solution_tier ? { solution_tier: result.fields.solution_tier } : {}),
      ...(tierNote ? { warning: tierNote } : {}),
    },
  };
}

/** 门 1 解锁：字段校验通过 + 用户确认证据齐备才写 task_context_confirmed */
function confirmContextResult(worktree: string, selected: string): ToolResult {
  const { text, result } = loadTaskContext(worktree);
  if (result.parseError) {
    return errorResult(`TaskContext 结构错误，无法确认（门 1 未通过）：\n\n${result.parseError}`);
  }
  const v = validateTaskContext(result.fields);
  if (!v.ok) {
    return errorResult(`TaskContext 字段校验失败（门 1 未通过）：

${[...v.missing.map((m) => `✗ 缺失必填字段: ${m}`), ...v.errors.map((e) => `✗ ${e}`)].join('\n')}

请先补齐字段（重跑 task-intake 对应提问），再执行 confirm_context。
可先用 validate_context 预检：conductor_plan(action="validate_context")`);
  }
  const updated = setTaskContextConfirmed(text, true);
  if (updated === null) {
    return errorResult('PROJECT.md frontmatter 写入失败（块不存在）。请重跑 task-intake。');
  }
  const withEvidence = setFrontmatterField(
    updated,
    'task_context_confirm_evidence',
    JSON.stringify({ selected, at: nowStamp() }),
  );
  try {
    fs.writeFileSync(path.join(worktree, 'PROJECT.md'), withEvidence ?? updated, 'utf-8');
  } catch (e: unknown) {
    return errorResult(`PROJECT.md 写入失败（门 1 未落盘）: ${e instanceof Error ? e.message : String(e)}`);
  }
  const f = result.fields;
  return {
    title: 'TaskContext 已确认',
    output: `✅ TaskContext 已确认（门 1 通过，字段校验齐全）。
芯片: ${f.chip} / 厂商: ${f.vendor} / 层级: ${f.system_level ?? '未填'} / RAM: ${f.ram_size}KB / Flash: ${f.flash_size}KB${f.solution_tier ? ` / 适配方案: ${String(f.solution_tier).toUpperCase()}` : ''}

现在可以生成 DAG：
conductor_plan(description='...', system_level='${f.system_level ?? 'L0'}')`,
    metadata: { action: 'confirm_context', confirmed: true, chip: f.chip, vendor: f.vendor },
  };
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
