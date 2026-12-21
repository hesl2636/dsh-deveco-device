/**
 * TaskContext 解析与校验（PROJECT.md frontmatter → 结构化对象）
 * 真源：PROJECT.md 顶部 frontmatter（task-intake 产出）。设计详见 conductor/task-context-injection.md。
 */

import fs from 'fs';
import path from 'path';
import type { TaskContext, SystemLevel } from '../../conductor/core/dag';
import { yamlParse } from './proc';

/** 无条件必填字段（门 1 校验，缺一即拒） */
export const REQUIRED_FIELDS = [
  'chip',
  'vendor',
  'arch',
  'product_name',
  'prod_vendor',
  'system_level',
  'ram_size',
  'flash_size',
  'kernel_source',
  'chip_sdk_source',
  'flash_method',
  'log_source',
] as const;

/** 可选字段（白名单拷贝，避免 frontmatter 杂字段渗入） */
const OPTIONAL_FIELDS = ['board_name', 'toolchain', 'sdk_startup_policy', 'task_type', 'ram_base', 'jlink_device', 'solution_tier'] as const;

/** 全部可识别字段（模板占位符校验用：占位符必须在此集合内，否则永远解析不了） */
export const CONTEXT_FIELDS: readonly string[] = [
  ...REQUIRED_FIELDS,
  ...OPTIONAL_FIELDS,
  'driver_type', 'wifi_chip', 'transport', 'symptom',
];

/**
 * 任务特化字段：按 task_type / driver_type 条件追问收集（task-intake），frontmatter 平铺。
 * 不进 TaskContext 接口——TS 层仅供条件必填校验与白名单拷贝；
 * 消费方是 LLM（task-design-planner 读文件）与节点级 params（多驱动 = DAG 拆多个 adapt_driver 节点）。
 */
const TASK_SCOPED_FIELDS = ['driver_type', 'wifi_chip', 'transport', 'symptom'] as const;

/** 条件必填：task_type 命中时追加校验 */
const CONDITIONAL_FIELDS: Record<string, string[]> = {
  'driver-adapt': ['driver_type'],
  dfx: ['symptom'],
};

const SYSTEM_LEVELS: SystemLevel[] = ['L0', 'L1', 'L2'];

/** 适配方案档位 → KB。用户选择的档位是本次适配基线，可低于芯片物理 RAM（如 64K 芯片选 32K 方案） */
export const SOLUTION_TIERS: Record<string, number> = { '32k': 32, '64k': 64 };

/** 把 solution_tier 归一为小写（兼容 "32K" 之类手写值）；非法值原样返回，交由校验报错 */
export function normalizeSolutionTier(value: unknown): string {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

export interface TaskContextParseResult {
  /** 契约字段（未校验，可能缺必填；board_name 已兜底） */
  fields: Partial<TaskContext>
  /** task_context_confirmed 标记（门 1 状态，非上下文本身） */
  confirmed: boolean
  /** 结构性错误（frontmatter 缺失 / 旧格式），区别于字段缺失 */
  parseError: string | null
}

/** 提取并解析首部 frontmatter 围栏块。fm=null 且 yamlError=null 表示无围栏块；yamlError 非空表示 YAML 语法错误（不冒泡崩溃，走门 1 结构化报错） */
function extractFrontmatter(text: string): { fm: Record<string, unknown> | null; yamlError: string | null } {
  const m = text.match(/^---\s*\n([\s\S]*?)\n---\s*(?:\n|$)/);
  if (!m) {
    return { fm: null, yamlError: null };
  }
  try {
    return { fm: (yamlParse(m[1]) as Record<string, unknown>) ?? {}, yamlError: null };
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    return {
      fm: null,
      yamlError: `PROJECT.md frontmatter YAML 语法错误: ${msg}。常见原因：值含裸 -（序列标记），改用 null。请修正后重跑 task-intake。`,
    };
  }
}

function processField(key: string, v: unknown, fields: Record<string, unknown>): void {
  if (v === undefined || v === null || v === '') {
    return;
  }
  if (key === 'ram_size' || key === 'flash_size') {
    const n = typeof v === 'number' ? v : parseFloat(String(v));
    if (!Number.isNaN(n)) {
      fields[key] = n;
    }
  } else if (key === 'solution_tier') {
    fields[key] = normalizeSolutionTier(v);
  } else {
    fields[key] = v;
  }
}

/**
 * 解析 PROJECT.md 文本 → TaskContext 字段。
 * 只认 frontmatter；旧格式（「芯片适配规则」列表段）明确报错，指引重跑 task-intake 转写。
 */
export function parseTaskContext(text: string): TaskContextParseResult {
  const { fm, yamlError } = extractFrontmatter(text);
  if (yamlError) {
    return { fields: {}, confirmed: false, parseError: yamlError };
  }
  if (!fm) {
    const legacy = /##\s*芯片适配规则/.test(text);
    return {
      fields: {},
      confirmed: false,
      parseError: legacy
        ? 'PROJECT.md 为旧格式（「芯片适配规则」列表段）。请重跑 task-intake 转写为 frontmatter。'
        : 'PROJECT.md 缺少 frontmatter 块。请先运行 task-intake。',
    };
  }

  const raw = fm;
  const fields: Record<string, unknown> = {};
  for (const key of [...REQUIRED_FIELDS, ...OPTIONAL_FIELDS, ...TASK_SCOPED_FIELDS]) {
    processField(key, raw[key], fields);
  }
  // 契约兜底：board_name 缺省回退 product_name（scaffold 现状约定）
  if (!fields.board_name && fields.product_name) {
    fields.board_name = fields.product_name;
  }

  return {
    fields: fields as Partial<TaskContext>,
    confirmed: raw.task_context_confirmed === true || raw.task_context_confirmed === 'true',
    parseError: null,
  };
}

export interface TaskContextValidation {
  ok: boolean
  /** 缺失字段清单（含按 task_type 命中的条件必填） */
  missing: string[]
  /** 值级错误（system_level 非法、ram/flash 非正数等） */
  errors: string[]
}

/** 校验必填齐全 + 值合法性。门 1（validate_context/confirm_context）与 generate 共用。 */
export function validateTaskContext(fields: Partial<TaskContext>): TaskContextValidation {
  const all = fields as Record<string, unknown>;
  // 条件必填：task_type 命中追加（driver_type/symptom）；
  // system_level=L0 追加 toolchain（L0 模板 CE1 的 {{toolchain}} 占位符依赖，且 arch 决定具体值、无法安全缺省推导；L1/L2 模板硬编码不依赖）
  const conditional = [...(CONDITIONAL_FIELDS[(all.task_type ?? 'chip-adapt') as string] ?? [])];
  if (all.system_level === 'L0' && !all.toolchain) {
    conditional.push('toolchain');
  }
  const missing = [...REQUIRED_FIELDS, ...conditional].filter(
    (k) => all[k] === undefined || all[k] === null || all[k] === '',
  );
  const errors: string[] = [];
  const sl = fields.system_level;
  if (sl && !SYSTEM_LEVELS.includes(sl)) {
    errors.push(`system_level 须为 L0/L1/L2（当前 "${sl}"）`);
  }
  if (fields.ram_size !== undefined && fields.ram_size <= 0) {
    errors.push('ram_size 须为正数');
  }
  if (fields.flash_size !== undefined && fields.flash_size <= 0) {
    errors.push('flash_size 须为正数');
  }
  // 适配方案档位：只允许 32k/64k，且不得超过芯片物理 RAM（可低于——用户主动选低档即按低档适配）
  const tier = typeof all.solution_tier === 'string' ? all.solution_tier : '';
  if (tier) {
    const tierKb = SOLUTION_TIERS[tier];
    if (tierKb === undefined) {
      errors.push(`solution_tier 须为 32k/64k（当前 "${tier}"）`);
    } else if (fields.ram_size !== undefined && tierKb > fields.ram_size) {
      errors.push(`solution_tier=${tier} 超过芯片物理 RAM ${fields.ram_size}KB（只能选 ≤ RAM 的方案）`);
    }
  }
  // chip 是案例库目录名（platforms/<chip>.md、adaptation/）
  if (typeof all.chip === 'string' && all.chip !== '' && !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(all.chip)) {
    errors.push(`chip 须为 ASCII 安全标识（字母/数字开头，可含 _ . -，≤64 字符；当前 "${all.chip}"）——案例库目录名与 search.sh --chip 参数均取自该值`);
  }
  return { ok: missing.length === 0 && errors.length === 0, missing, errors };
}

/**
 * 递归替换 params 中的 {{key}} 占位符（key = TaskContext 字段名，零映射表）。
 * 未命中的占位符保留原样并收集进清单（conductor_plan 输出提示）。
 */
export function deepReplace(
  value: unknown,
  ctx: Partial<TaskContext>,
): { value: unknown; unresolved: string[] } {
  const unresolved = new Set<string>();
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') {
      return v.replace(/\{\{([a-zA-Z_][a-zA-Z0-9_]*)\}\}/g, (raw, key: string) => {
        const val = (ctx as Record<string, unknown>)[key];
        if (val === undefined || val === null) {
          unresolved.add(key);
          return raw;
        }
        return String(val);
      });
    }
    if (Array.isArray(v)) {
      return v.map(walk);
    }
    if (v && typeof v === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, item] of Object.entries(v)) {
        out[k] = walk(item);
      }
      return out;
    }
    return v;
  };
  return { value: walk(value), unresolved: [...unresolved] };
}

/** 读取 worktree 的 PROJECT.md 并解析（文件缺失返回 parseError，不抛异常） */
export function loadTaskContext(worktree: string): { text: string; result: TaskContextParseResult } {
  const file = path.join(worktree, 'PROJECT.md');
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf-8') : '';
  return { text, result: parseTaskContext(text) };
}

/**
 * 从工具链完整名（如 riscv64-unknown-elf-gcc）推导前缀（riscv64-unknown-elf-）。
 * 传入 undefined/空返回 undefined（调用方走默认兜底）。
 * 约定：仅信任 "<prefix>gcc" 的 POSIX 工具链名（允许可执行文件绝对/相对路径，取 basename），
 * 去 'gcc' 取前缀；其它形态（...gcc.exe、gcc-arm-none-eabi、clang 等）推导出的前缀拼
 * nm/objcopy 会得到不存在的工具名 → 静默失败，一律返回 undefined 走调用方默认兜底。
 * 消费方：oh_l0_logs（RTT nm 工具）、oh_flash_device（objcopy）、scaffold（config.gni 工具链前缀）。
 */
export function deriveToolchainPrefix(toolchain?: string): string | undefined {
  if (!toolchain) return undefined;
  const raw = toolchain.trim();
  // 允许直接填可执行文件路径：/opt/toolchain/bin/arm-none-eabi-gcc
  const t = raw.split(/[\\/]/).pop() ?? '';
  if (t === 'gcc' || !t.endsWith('gcc') || !/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(t)) {
    return undefined;
  }
  const prefix = t.slice(0, -3);
  return /^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(prefix) ? prefix : undefined;
}

/** 在 frontmatter 块内写入 task_context_confirmed（存在则替换，缺失则在块尾插入）。frontmatter 不存在返回 null。 */
export function setTaskContextConfirmed(text: string, value: boolean): string | null {
  return setFrontmatterField(text, 'task_context_confirmed', String(value));
}

/** 在 frontmatter 块内写入任意字段（存在则替换，缺失则在块尾插入）。frontmatter 不存在返回 null。 */
export function setFrontmatterField(text: string, field: string, value: string): string | null {
  const m = text.match(/^---\s*\n([\s\S]*?)\n---/);
  if (!m) {
    return null;
  }
  const line = `${field}: ${value}`;
  // field 拼正则前转义：调用方目前只传固定字面量，但含 . ( : 的动态字段名会误匹配/写坏 frontmatter
  const fieldRe = field.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`^${fieldRe}:.*$`, 'm');
  const body = re.test(m[1]) ? m[1].replace(re, line) : `${m[1]}\n${line}`;
  const start = m.index ?? 0;
  return text.slice(0, start) + `---\n${body}\n---` + text.slice(start + m[0].length);
}
