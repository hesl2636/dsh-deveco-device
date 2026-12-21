/**
 * 模板加载与匹配
 *
 * 模板文件用 JSON 格式（避免引入 YAML 解析复杂度），
 * 路径：conductor/templates/*.json
 *
 * 未来迁移到 OpenCode 内部时，可改为 YAML 或内置数据库存储。
 */

import fs from 'fs';
import path from 'path';
import type { SystemLevel, TaskNode, Dependency } from './dag';
import { resolveBundledTemplatesDir } from '../../core/runtime-paths.js';

/** 模板节点（比 TaskNode 简化，允许部分字段缺失，加载时填充默认值） */
export interface TemplateNode {
  id: string
  name: string
  task: string
  executor: string
  params?: Record<string, unknown>
  priority?: TaskNode['priority']
  eta?: number
  resources?: TaskNode['resources']
  risk?: TaskNode['risk']
  retryable?: boolean
  rollbackable?: boolean
  deps?: Array<{ task: string; type?: Dependency['type'] }>
  system_level?: SystemLevel[]
  phase?: string
  max_retry?: number
  complexity?: 'simple' | 'complex'
}

/** 模板边（描述依赖关系，加载后转成节点 deps） */
export interface TemplateEdge {
  from: string
  to: string
  type?: Dependency['type']
}

/** 任务模板 */
export interface TaskTemplate {
  type: 'task-template'
  name: string
  /** 模板对应的 skill 名（模板级路由声明，节点继承 node.skill 供消费方直接定位 SKILL.md） */
  skill?: string
  description: string
  /** 适用条件（自然语言，给 LLM 参考） */
  applicable_when: string
  /** 适用系统层级 */
  system_level: SystemLevel[]
  /** 适用场景关键词（用于自动匹配） */
  scenarios: string[]
  nodes: TemplateNode[]
  edges: TemplateEdge[]
}

/** 默认节点属性（缺失字段填充） */
const DEFAULT_NODE_FIELDS: Pick<TaskNode, 'priority' | 'eta' | 'resources' | 'risk' | 'retryable' | 'rollbackable' | 'deps' | 'state'> = {
  priority: 'normal',
  eta: 300,
  resources: [],
  risk: 'L1',
  retryable: true,
  rollbackable: false,
  deps: [],
  state: 'pending',
};

/** 模板目录路径（保留导出名供引用；实际优先读工作区 .conductor/templates，回退插件内置 assets/templates） */
export const TEMPLATES_DIR = '.conductor/templates';

/** 加载所有模板（合并工作区自定义模板与插件内置模板，同名时工作区优先） */
export function loadTemplates(worktree: string): TaskTemplate[] {
  const dirs = [
    path.join(worktree, TEMPLATES_DIR),
    resolveBundledTemplatesDir(),
  ];
  const seen = new Set<string>();
  const templates: TaskTemplate[] = [];
  for (const dir of dirs) {
    if (!fs.existsSync(dir)) {
      continue;
    }
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort();
    for (const file of files) {
      const tpl = parseTemplateFile(dir, file);
      if (tpl && !seen.has(tpl.name)) {
        seen.add(tpl.name);
        templates.push(tpl);
      }
    }
  }
  return templates;
}

/** 解析单个模板文件；解析失败或格式不符返回 null（跳过该文件） */
function parseTemplateFile(dir: string, file: string): TaskTemplate | null {
  try {
    const text = fs.readFileSync(path.join(dir, file), 'utf-8');
    const tpl = JSON.parse(text) as TaskTemplate;
    if (tpl.type !== 'task-template' || !Array.isArray(tpl.nodes)) {
      return null;
    }
    return tpl;
  } catch {
    // 跳过解析失败的模板
    return null;
  }
}

/** 模板族派生：chip-adapt-l0 → chip-adapt；无层级后缀时族即全名（新增模板族零改动接入） */
export function familyOf(tplName: string): string {
  return tplName.replace(/-(l0|l1|l2)$/i, '');
}

/** task_type 命中族的排序加分：让主族模板优先作骨架，但不过滤其他族（支持多模板合并） */
const TASK_TYPE_PRIORITY_BONUS = 1000;

/**
 * 匹配模板（复数）：根据场景描述、系统层级、任务类型，返回全部命中模板（按分数降序）。
 * - 单命中：行为与原 matchTemplate 一致
 * - 多命中（如"适配+XTS"混合任务）：全部返回，由 instantiateTemplates 合并骨架
 * - task_type 只加分不过滤：命中族优先，但另一族仍可命中参与合并
 * @param description 用户长任务描述
 * @param systemLevel 目标系统层级
 * @param templates 模板列表
 * @param taskType 可选：来自 TaskContext 的 task_type（与模板族名同词，如 chip-adapt/xts）
 */
export function matchTemplates(
  description: string,
  systemLevel: SystemLevel,
  templates: TaskTemplate[],
  taskType?: string,
): TaskTemplate[] {
  const desc = description.toLowerCase();
  const matched = templates.filter((t) => templateMatches(t, systemLevel, desc));
  matched.sort((a, b) => {
    const ba = taskType && familyOf(a.name) === taskType ? TASK_TYPE_PRIORITY_BONUS : 0;
    const bb = taskType && familyOf(b.name) === taskType ? TASK_TYPE_PRIORITY_BONUS : 0;
    return (templateScore(b, desc) + bb) - (templateScore(a, desc) + ba);
  });
  return matched;
}

/** 模板是否适用于目标层级且命中场景关键词 */
function templateMatches(t: TaskTemplate, systemLevel: SystemLevel, desc: string): boolean {
  if (!t.system_level.includes(systemLevel)) {
    return false;
  }
  return t.scenarios.some((kw) => desc.includes(kw.toLowerCase()));
}

/**
 * 模板评分：关键词匹配计数 + 节点数加权。
 * - 每个关键词匹配 = 1 分（不按长度，避免长关键词偏好）
 * - 节点数多的模板更全面，适合作为主模板（骨架），
 *   ops 追加少量节点比反过来更容易。
 * - 混合任务（如"适配+XTS"）应优先匹配更全面的模板。
 */
function templateScore(t: TaskTemplate, desc: string): number {
  let s = 0;
  const seen = new Set<string>();
  for (const kw of t.scenarios) {
    const kwLower = kw.toLowerCase();
    if (seen.has(kwLower)) {
      continue;
    } // 大小写去重（xts/XTS 只算一次）
    seen.add(kwLower);
    if (desc.includes(kwLower)) {
      s += 1;
    }
  }
  s += t.nodes.length * 0.5;
  return s;
}

/** 从模板实例化任务节点（填充默认值、应用 edges） */
export function instantiateTemplate(tpl: TaskTemplate): TaskNode[] {
  const skill = tpl.skill;
  const nodes: TaskNode[] = tpl.nodes.map((tn) => ({
    ...DEFAULT_NODE_FIELDS,
    ...tn,
    deps: [],
    state: 'pending',
    params: tn.params ?? {},
    resources: tn.resources ?? [],
    retry_count: 0,
    max_retry: tn.max_retry ?? 2,
    complexity: tn.complexity ?? 'simple',
    skill,
  }));

  // 应用 edges：to 节点的 deps 加上 { task: from, type }
  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  for (const edge of tpl.edges ?? []) {
    const to = nodeMap.get(edge.to);
    if (to && nodeMap.has(edge.from)) {
      to.deps.push({
        task: edge.from,
        type: edge.type ?? 'hard',
      });
    }
  }
  return nodes;
}

/**
 * 多模板合并实例化：
 * 1. tpls[0] 为主骨架，其余按匹配分数顺序依次合并
 * 2. task 级去重：同 task 节点保留先出现者（params 并集，保留方优先），
 *    被去重节点的 edges 引用重映射到保留节点（如 XE→XC 改写为 CE1→XC）
 * 3. id 冲突（不同 task 同 id）：次模板节点加 "{族}-" 前缀重命名，同步修正引用
 * 4. 族间桥接：第 k 族的族内入口节点（不依赖本族任何节点）hard 依赖第 k-1 族出口
 *    （无族内后继），保守串行；LLM 仍可用 ops 微调桥接点
 */
export function instantiateTemplates(tpls: TaskTemplate[]): TaskNode[] {
  if (tpls.length === 1) {
    return instantiateTemplate(tpls[0]);
  }
  const merged = new Map<string, TaskNode>(); // 合并后 id → node
  const taskOwner = new Map<string, string>(); // task → 保留节点 id
  let prevExits: string[] = [];

  for (const tpl of tpls) {
    const { owned } = mergeOneTemplate(tpl, merged, taskOwner);
    const ownedSet = new Set(owned);

    // 族间桥接：本族入口（不依赖本族任何节点）hard 依赖上一族出口
    if (prevExits.length > 0) {
      const entries = owned.filter((id) => !merged.get(id)!.deps.some((d) => ownedSet.has(d.task)));
      for (const entry of entries) {
        const node = merged.get(entry)!;
        for (const exit of prevExits) {
          if (!node.deps.some((d) => d.task === exit)) {
            node.deps.push({ task: exit, type: 'hard' });
          }
        }
      }
    }

    // 本族出口 = 不被本族任何节点依赖的节点；全族被去重时保留上一族出口供后续族桥接
    const referenced = new Set<string>();
    for (const id of owned) {
      for (const d of merged.get(id)!.deps) {
        if (ownedSet.has(d.task)) {
          referenced.add(d.task);
        }
      }
    }
    const exits = owned.filter((id) => !referenced.has(id));
    if (exits.length > 0) {
      prevExits = exits;
    }
  }
  return [...merged.values()];
}

/** 合并单个模板进 merged：task 去重 + id 冲突重命名 + deps 引用重映射；返回本模板实际创建的节点 id */
function mergeOneTemplate(
  tpl: TaskTemplate,
  merged: Map<string, TaskNode>,
  taskOwner: Map<string, string>,
): { owned: string[] } {
  const nodes = instantiateTemplate(tpl);
  const idMap = new Map<string, string>(); // 本模板 id → 合并后 id
  const owned: string[] = [];

  for (const n of nodes) {
    const owner = taskOwner.get(n.task);
    if (owner) {
      // task 去重：params 并集（保留方优先），edges 引用经 idMap 重映射
      const kept = merged.get(owner)!;
      kept.params = { ...n.params, ...kept.params };
      idMap.set(n.id, owner);
      continue;
    }
    let id = n.id;
    if (merged.has(id)) {
      id = `${familyOf(tpl.name)}-${id}`; // id 冲突加族前缀
    }
    taskOwner.set(n.task, id);
    idMap.set(n.id, id);
    merged.set(id, { ...n, id });
    owned.push(id);
  }

  // 修正本模板节点的 deps 引用（去重重映射 + id 重命名），并去重边
  for (const newId of new Set(idMap.values())) {
    const node = merged.get(newId)!;
    node.deps = dedupeDeps(node.deps.map((d) => ({ ...d, task: idMap.get(d.task) ?? d.task })));
  }
  return { owned };
}

/** 依赖边去重（同 task 同 type 视为重复） */
function dedupeDeps(deps: Dependency[]): Dependency[] {
  const seen = new Set<string>();
  return deps.filter((d) => {
    const key = `${d.task}:${d.type}`;
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

// 原子任务名自动派生（从模板扫描，替代 dag.ts 硬编码）

let _atomicTasks: Set<string> = new Set();

/**
 * 扫描所有模板节点的 task 字段，合并 EXTENSION_TASKS 登记的扩展任务，去重后得到合法任务名集合。
 * 同时缓存到模块级 _atomicTasks，供 getAtomicTasks()/isAtomicTask() 使用。
 * 新增任务：在模板中添加节点即自动识别；模板外扩展任务在 EXTENSION_TASKS 登记。
 */
export function scanAtomicTasks(templates: TaskTemplate[]): string[] {
  const tasks = new Set<string>();
  for (const tpl of templates) {
    for (const node of tpl.nodes) {
      tasks.add(node.task);
    }
  }
  _atomicTasks = tasks;
  return Array.from(tasks);
}

/** 获取已缓存的原子任务名集合（scanAtomicTasks 调用后生效） */
export function getAtomicTasks(): string[] {
  return Array.from(_atomicTasks);
}

/** 判断任务名是否在原子任务集合中 */
export function isAtomicTask(task: string): boolean {
  return _atomicTasks.has(task);
}
