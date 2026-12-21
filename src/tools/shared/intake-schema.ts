/**
 * 问卷 schema 的共享类型与校验（客户端 JSON 与工具服务端共用同一份字段真源）。
 *
 * 设计约束：
 * - schema 只描述数据，不携带可执行代码
 * - 条件用结构化 visibleWhen 表达，服务端按相同的语义求值
 * - 跨字段规则保持少量、命名明确（chipId / tierLteRam / positiveInt）
 */

export interface IntakeOption {
  value: string
  label?: string
  desc?: string
  disabled?: boolean
  custom?: boolean
  toolchain?: string
  kb?: number
  [key: string]: unknown
}

export interface IntakeCondition {
  field?: string
  equals?: string
  notEmpty?: boolean
  detected?: string
  all?: IntakeCondition[]
  any?: IntakeCondition[]
}

export interface IntakeField {
  key: string
  label?: string
  type: string
  required?: boolean
  options?: IntakeOption[]
  optionsRef?: string
  optionsFrom?: string
  visibleWhen?: IntakeCondition
  default?: unknown
  defaultFrom?: string
  defaultRule?: string
  unit?: string
  placeholder?: string
  hint?: string
  customPlaceholder?: string
  rules?: string[]
  [key: string]: unknown
}

export interface IntakeGroup {
  id?: string
  title?: string
  fields: IntakeField[]
}

export interface IntakeSchema {
  version?: number
  refs?: Record<string, IntakeOption[]>
  groups: IntakeGroup[]
}

const LOWER_KEYS = new Set(['solution_tier', 'adapt_mode', 'multicore']);

export function schemaFields(schema: IntakeSchema): IntakeField[] {
  const out: IntakeField[] = [];
  for (const g of schema.groups || []) {
    for (const f of g.fields || []) out.push(f);
  }
  return out;
}

export function schemaFieldKeys(schema: IntakeSchema): string[] {
  return schemaFields(schema).map((f) => f.key);
}

export function resolveFieldOptions(schema: IntakeSchema, field: IntakeField): IntakeOption[] {
  if (field.optionsRef && schema.refs && Array.isArray(schema.refs[field.optionsRef])) {
    return schema.refs[field.optionsRef];
  }
  if (Array.isArray(field.options)) return field.options;
  return [];
}

export function hasValue(v: unknown): boolean {
  return v !== undefined && v !== null && String(v).trim() !== '';
}

/** 与页面 JS 的 condMatch 保持同一语义 */
export function conditionMatches(cond: IntakeCondition | undefined, answers: Record<string, string>): boolean {
  if (!cond) return true;
  if (Array.isArray(cond.all)) return cond.all.every((c) => conditionMatches(c, answers));
  if (Array.isArray(cond.any)) return cond.any.some((c) => conditionMatches(c, answers));
  if (cond.field) {
    const v = answers[cond.field];
    if (cond.equals !== undefined) return String(v ?? '') === String(cond.equals);
    if (cond.notEmpty) return hasValue(v);
    return Boolean(v);
  }
  // detected 只用于可选字段（如 reuse_product 的候选是否存在）；提交时按 true 处理
  if (cond.detected) return true;
  return true;
}

/** 字段 key 白名单 + 值归一化（不合并 multicore_other，留到校验后再并入 notes） */
export function normalizeAnswers(schema: IntakeSchema, input: Record<string, unknown> | undefined): Record<string, string> {
  const allowed = new Set([...schemaFieldKeys(schema), 'notes']);
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(input ?? {})) {
    if (!allowed.has(k) || v === undefined || v === null) continue;
    const s = String(v).trim();
    if (s === '') continue;
    out[k] = LOWER_KEYS.has(k) ? s.toLowerCase() : s;
  }

  // 复用时用已有产品覆盖产品身份
  if (out.adapt_mode === 'reuse' && out.reuse_product) {
    const parts = out.reuse_product.split('/');
    if (parts.length >= 2) {
      out.prod_vendor = parts[0];
      out.product_name = parts[1];
    }
  }
  // JLink 器件名只在 JLink 烧录时保留
  if (out.flash_method !== 'jlink') delete out.jlink_device;
  return out;
}

/** 校验通过后再做收尾：多核“其他”说明并入 notes，动态字段不落 frontmatter */
export function finalizeAnswers(answers: Record<string, string>): Record<string, string> {
  const out = { ...answers };
  if (out.multicore === 'unknown' && out.multicore_other) {
    out.notes = (out.notes ? out.notes + '\n' : '') + '多核判定补充：' + out.multicore_other;
  }
  delete out.multicore_other;
  delete out.reuse_product;
  return out;
}

/** 必填 / 显隐 / 枚举 / 字段格式 / 跨字段规则；返回人类可读错误列表 */
export function validateAnswers(schema: IntakeSchema, answers: Record<string, string>): string[] {
  const errors: string[] = [];
  const fields = schemaFields(schema);

  // 1) 必填（含条件必填）
  for (const f of fields) {
    if (!conditionMatches(f.visibleWhen, answers)) continue;
    if (f.required && !hasValue(answers[f.key])) {
      errors.push(`缺失必填字段: ${f.key}`);
    }
  }

  // 2) 枚举与禁用选项（仅适用于普通 select/radio；select-custom/toolchain 允许自定义值）
  for (const f of fields) {
    const v = answers[f.key];
    if (!hasValue(v)) continue;
    if (!conditionMatches(f.visibleWhen, answers)) continue;
    if (f.type !== 'select' && f.type !== 'radio') continue;
    const opts = resolveFieldOptions(schema, f);
    if (opts.length === 0) continue;
    const opt = opts.find((o) => String(o.value) === String(v));
    if (!opt) {
      errors.push(`${f.label ?? f.key} 取值非法: ${v}`);
    } else if (opt.disabled) {
      errors.push(`${f.label ?? f.key} 的选项「${opt.label ?? v}」暂不支持`);
    }
  }

  // 3) 字段格式
  if (answers.chip && !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(answers.chip)) {
    errors.push(`chip 须为 ASCII 安全标识（字母/数字开头，可含 _ . -，≤64 字符；当前 "${answers.chip}"）`);
  }
  for (const k of ['ram_size', 'flash_size']) {
    if (answers[k] && (!/^\d+$/.test(answers[k]) || Number(answers[k]) <= 0)) {
      errors.push(`${k} 必须是正整数（数字 KB，当前 "${answers[k]}"）`);
    }
  }

  // 4) 跨字段规则
  if (answers.solution_tier) {
    const tiers = (schema.refs?.tiers ?? []) as IntakeOption[];
    const tier = tiers.find((t) => String(t.value) === answers.solution_tier);
    if (!tier) {
      errors.push(`solution_tier 取值非法: ${answers.solution_tier}`);
    } else if (tier.disabled) {
      errors.push(`solution_tier=${answers.solution_tier} 暂未支持`);
    } else if (answers.ram_size && Number(tier.kb) > Number(answers.ram_size)) {
      errors.push(`solution_tier=${answers.solution_tier} 超过芯片物理 RAM ${answers.ram_size}K，不允许`);
    }
  }
  return errors;
}