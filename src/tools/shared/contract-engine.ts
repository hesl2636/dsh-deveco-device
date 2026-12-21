/**
 * 通用契约引擎：加载 skill 目录下的 *.contract.yml，按 apply_to 匹配任务，
 * 通过断言注册表执行定制化断言，供 oh_verify(L2) 与 dispatch 门禁复用。
 *
 * 设计要点：
 * 1. 契约是数据（YAML），断言是代码（注册表），二者解耦——加断言类型只需 registerCheck
 * 2. 契约文件位置：.opencode/skills/<skill>/contracts/<task>.contract.yml
 *    （兼容旧位置 .conductor/contracts/）
 * 3. 模板变量 {{chip}}/{{vendor}}/{{product}} 等由调用方注入 vars
 * 4. 纯 TS 实现，无 OpenCode 依赖（仅用 yamlParse 解析与 shell 执行命令）
 */

import fs from 'fs';
import path from 'path';
import { cleanCrLf, runProcess } from './platform';
import { shell, yamlParse, errMsg } from './proc';
import { resolveBundledSkillsDir } from '../../core/runtime-paths.js';

export type CheckResult = { passed: boolean; detail: string };

export interface Assertion {
  type: string
  name?: string
  /**
   * 断言严重级别：
   * - critical：编译前快速校验必须跑（缺文件/缺关键符号会导致编译必然失败）
   * - normal：全量校验才跑（格式、完整性等，编译可过但交付质量项）
   * 默认 normal。
   */
  severity?: 'critical' | 'normal'
  path?: string
  pattern?: string
  min?: number
  key?: string
  field?: string
  value?: string | number | boolean
  command?: string
  [k: string]: unknown
}

export interface Contract {
  name: string
  apply_to?: string
  description?: string
  params?: Record<string, string>
  pre?: Assertion[]
  post?: Assertion[]
  invariants?: Assertion[]
}

export interface EvalContext {
  worktree: string
  vars: Record<string, string>
}

export interface Check extends CheckResult {
  name: string
  section?: 'pre' | 'post' | 'invariants'
  severity?: 'critical' | 'normal'
  assertion?: unknown
}

export interface EvalResult {
  passed: boolean
  checks: Check[]
}

/** 断言过滤级别：critical=仅严重项，all=全部 */
export type SeverityFilter = 'critical' | 'all';

type CheckHandler = (a: Assertion, ctx: EvalContext) => CheckResult | Promise<CheckResult>;

const REGISTRY = new Map<string, CheckHandler>();

export function registerCheck(type: string, handler: CheckHandler): void {
  REGISTRY.set(type, handler);
}

export function listCheckTypes(): string[] {
  return Array.from(REGISTRY.keys());
}

// YAML 解析
export function parseContract(content: string): Contract | null {
  try {
    const doc = yamlParse(content);
    if (doc && typeof doc === 'object') {
      return doc as Contract;
    }
  } catch { /* fall through */ }
  return parseContractFallback(content);
}

/** 简易回退：仅支持扁平 section + "- type: xxx" 断言列表 */
function processKvLine(
  key: string,
  value: string,
  isListItem: boolean,
  section: 'pre' | 'post' | 'invariants' | null,
  current: { [key: string]: unknown } | null,
  result: Contract,
  push: () => void,
): { [key: string]: unknown } | null {
  if (key === 'name' && !section) {
    result.name = unquote(value);
    return current;
  }
  if (key === 'apply_to' && !section) {
    result.apply_to = unquote(value);
    return current;
  }
  if (key === 'type' && section) {
    if (current && current.type === undefined) {
      current.type = unquote(value);
    } else {
      push();
      current = { type: unquote(value) };
    }
    return current;
  }
  if (key === 'name' && section && isListItem) {
    push();
    current = { name: unquote(value) };
    return current;
  }
  if (current && section) {
    current[key] = parseScalar(value);
  }
  return current;
}

function parseContractFallback(content: string): Contract | null {
  const result: Contract = { name: '' };
  let section: 'pre' | 'post' | 'invariants' | null = null;
  let current: { [key: string]: unknown } | null = null;

  const push = () => {
    if (current && section) {
      const list = (result[section] ??= []);
      list.push(current as Assertion);
    }
    current = null;
  };

  for (const line of content.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) {
      continue;
    }

    const sectionMatch = trimmed.match(/^(pre|post|invariants):\s*$/);
    if (sectionMatch) {
      push();
      section = sectionMatch[1] as 'pre' | 'post' | 'invariants';
      continue;
    }

    const kv = trimmed.match(/^(\w+):\s*(.*)$/);
    const listItem = trimmed.match(/^-\s+(\w+):\s*(.*)$/);
    if (!kv && !listItem) {
      continue;
    }
    const [, key, value] = (kv ?? listItem) as [string, string, string];

    current = processKvLine(key, value, !!listItem, section, current, result, push);
  }
  push();
  return result.name || result.apply_to ? result : null;
}

function parseScalar(s: string): string | number | boolean {
  const v = unquote(s);
  if (v === 'true') {
    return true;
  }
  if (v === 'false') {
    return false;
  }
  // 仅纯十进制转数字；0x/0b/0o 前缀字符串（如 0xE000ED88 正则 pattern）必须保留为字符串
  const num = v.trim();
  if (num !== '' && /^-?\d+(\.\d+)?$/.test(num) && !Number.isNaN(Number(num))) {
    return Number(num);
  }
  return v;
}

const DOUBLE_QUOTE = 0x22;
const SINGLE_QUOTE = 0x27;

function unquote(s: string): string {
  let v = s.trim();
  if (v.length > 0 && (v.charCodeAt(0) === DOUBLE_QUOTE || v.charCodeAt(0) === SINGLE_QUOTE)) {
    v = v.slice(1);
  }
  if (v.length > 0 && (v.charCodeAt(v.length - 1) === DOUBLE_QUOTE || v.charCodeAt(v.length - 1) === SINGLE_QUOTE)) {
    v = v.slice(0, -1);
  }
  return v;
}

// 契约发现：搜索 skill 目录下的 contracts/ 与旧位置
export interface ContractRef {
  task: string
  file: string
  contract: Contract
}

export function findContracts(worktree: string): ContractRef[] {
  const refs: ContractRef[] = [];
  const seen = new Set<string>();

  const collect = (file: string) => {
    try {
      if (seen.has(file)) {
        return;
      }
      const content = fs.readFileSync(file, 'utf-8');
      const contract = parseContract(content);
      if (!contract) {
        return;
      }
      seen.add(file);
      const task = contract.apply_to ?? path.basename(file, '.contract.yml');
      refs.push({ task, file, contract });
    } catch { /* skip unreadable */ }
  };

  // 1. 插件内置 skills 契约
  collectFromTree(resolveBundledSkillsDir(), collect);

  // 2. 工作区覆盖契约（.dsh/skills 与 .conductor/contracts/）
  collectFromTree(path.join(worktree, '.dsh', 'skills'), collect);
  const legacy = path.join(worktree, '.conductor', 'contracts');
  collectFromTree(legacy, collect);

  return refs;
}

function collectFromTree(root: string, collect: (f: string) => void) {
  if (!fs.existsSync(root)) {
    return;
  }
  const walk = (dir: string) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (e.name === '.git' || e.name === 'node_modules') {
          continue;
        }
        walk(full);
      } else if (e.isFile() && e.name.endsWith('.contract.yml')) {
        collect(full);
      }
    }
  };
  walk(root);
}

/** 按任务名匹配契约（文件名 <task>.contract.yml 或 apply_to 字段） */
export function findContractForTask(worktree: string, task: string): ContractRef | null {
  const refs = findContracts(worktree);
  const byApply = refs.find((r) => r.contract.apply_to === task);
  if (byApply) {
    return byApply;
  }
  return refs.find((r) => r.task === task) ?? null;
}

// 模板变量替换
function resolveVars(text: string, vars: Record<string, string>): string {
  return text.replace(/\{\{(\w+)\}\}/g, (m, k) => vars[k] ?? m);
}

function resolveAssertion(a: Assertion, vars: Record<string, string>): Assertion {
  const out: Assertion = { ...a };
  for (const key of ['path', 'pattern', 'command', 'key', 'field'] as const) {
    const v = a[key];
    if (typeof v === 'string') {
      out[key] = resolveVars(v, vars);
    }
  }
  if (typeof a.value === 'string') {
    out.value = resolveVars(a.value, vars);
  }
  // 组合断言（any_of 等）：嵌套 checks 递归做 vars 替换
  if (Array.isArray(a.checks)) {
    out.checks = (a.checks as Assertion[]).map((c) => resolveAssertion(c, vars));
  }
  return out;
}

function assertPath(p: string | undefined, worktree: string): string {
  if (!p) {
    return '';
  }
  return path.isAbsolute(p) ? p : path.join(worktree, p);
}

// 内置断言注册（覆盖 skill 静态校验的主要类型）
registerCheck('file_exists', (a, ctx) => {
  const p = assertPath(a.path, ctx.worktree);
  const exists = fs.existsSync(p);
  return { passed: exists, detail: exists ? `${p} 存在` : `${p} 不存在` };
});

registerCheck('dir_exists', (a, ctx) => {
  const p = assertPath(a.path, ctx.worktree);
  const exists = fs.existsSync(p) && fs.statSync(p).isDirectory();
  return { passed: exists, detail: exists ? `${p} 目录存在` : `${p} 目录不存在` };
});

function readFileOrNull(p: string): string | null {
  try {
    return fs.readFileSync(p, 'utf-8');
  } catch {
    return null;
  }
}

function matchAll(content: string, pattern: string): RegExpMatchArray[] {
  const re = new RegExp(pattern, 'gm');
  const out: RegExpMatchArray[] = [];
  let m: RegExpMatchArray | null;
  m = re.exec(content);
  while (m !== null) {
    out.push(m);
    if (m[0].length === 0) {
      // 零宽匹配（pattern 可匹配空串，含空 pattern 兜底）不推进 lastIndex → 死循环，强制推进
      re.lastIndex += 1;
    }
    m = re.exec(content);
  }
  return out;
}

registerCheck('text_contains', (a, ctx) => {
  const p = assertPath(a.path, ctx.worktree);
  const content = readFileOrNull(p);
  if (content === null) {
    return { passed: false, detail: `${p} 读取失败` };
  }
  try {
    const ok = matchAll(content, a.pattern ?? '').length > 0;
    return { passed: ok, detail: ok ? `${p} 匹配 ${a.pattern}` : `${p} 未匹配 ${a.pattern}` };
  } catch (e: unknown) {
    return { passed: false, detail: `正则错误: ${a.pattern} (${errMsg(e)})` };
  }
});

registerCheck('text_absent', (a, ctx) => {
  const p = assertPath(a.path, ctx.worktree);
  const content = readFileOrNull(p);
  if (content === null) {
    return { passed: false, detail: `${p} 读取失败` };
  }
  try {
    const hit = matchAll(content, a.pattern ?? '').length > 0;
    return { passed: !hit, detail: hit ? `${p} 不应包含 ${a.pattern}` : `${p} 未包含 ${a.pattern}（正确）` };
  } catch (e: unknown) {
    return { passed: false, detail: `正则错误: ${a.pattern} (${errMsg(e)})` };
  }
});

registerCheck('file_absent', (a, ctx) => {
  const p = assertPath(a.path, ctx.worktree);
  const exists = fs.existsSync(p);
  return { passed: !exists, detail: exists ? `${p} 不应存在` : `${p} 不存在（正确）` };
});

registerCheck('count_at_least', (a, ctx) => {
  const p = assertPath(a.path, ctx.worktree);
  const content = readFileOrNull(p);
  if (content === null) {
    return { passed: false, detail: `${p} 读取失败` };
  }
  const min = a.min ?? 1;
  try {
    const count = matchAll(content, a.pattern ?? '').length;
    const ok = count >= min;
    return { passed: ok, detail: ok ? `${p} 匹配 ${count} 次（≥${min}）` : `${p} 匹配 ${count} 次（<${min}）` };
  } catch (e: unknown) {
    return { passed: false, detail: `正则错误: ${a.pattern} (${errMsg(e)})` };
  }
});

registerCheck('value_matches', (a, ctx) => {
  const p = assertPath(a.path, ctx.worktree);
  const content = readFileOrNull(p);
  if (content === null) {
    return { passed: false, detail: `${p} 读取失败` };
  }
  const key = a.key ?? '';
  const m = content.match(new RegExp(`${escapeRe(key)}\\s*[=:]\\s*["']?([^"'\\s,\\n]+)`, 'm'));
  if (!m) {
    return { passed: false, detail: `${p} 未找到字段 ${key}` };
  }
  const value = m[1];
  const re = new RegExp(a.pattern ?? '', 'm');
  const ok = re.test(value);
  return { passed: ok, detail: ok ? `${key}=${value} 匹配 ${a.pattern}` : `${key}=${value} 不匹配 ${a.pattern}` };
});

function rewriteBundledSkillToken(token: string, worktree: string): string {
  const m = /^(?:\.opencode|\.dsh)\/skills\/(.+)$/.exec(token.replace(/\\/g, '/'));
  if (!m) return token;
  const wsCandidate = path.join(worktree, token);
  if (fs.existsSync(wsCandidate)) return token;
  const bundledCandidate = path.join(resolveBundledSkillsDir(), ...m[1].split('/'));
  return fs.existsSync(bundledCandidate) ? bundledCandidate : token;
}

registerCheck('command_succeeds', async (a, ctx) => {
  const cmd = (a.command ?? '')
    .split(/\s+/)
    .filter(Boolean)
    .map((tok) => rewriteBundledSkillToken(tok, ctx.worktree));
  if (cmd.length === 0) {
    return { passed: false, detail: 'command 为空' };
  }
  try {
    const result = await shell.cwd(ctx.worktree)`${cmd}`;
    const ok = result.exitCode === 0;
    // 带出脚本关键输出——✗ 行优先（否则看不到具体是哪一项失败），没有则取尾部 3 行
    const lines = cleanCrLf(String(result.stdout ?? '')).trim().split('\n').filter(Boolean);
    const fails = lines.filter((l) => l.includes('✗'));
    const shown = (fails.length > 0 ? fails : lines.slice(-3)).slice(0, 5);
    return {
      passed: ok,
      detail: (ok ? '命令执行成功' : `退出码 ${result.exitCode}`) +
        (shown.length ? `：${shown.map((l) => l.trim()).join(' / ')}` : ''),
    };
  } catch {
    return { passed: false, detail: '命令执行失败' };
  }
});

registerCheck('changed_files_within', async (a, ctx) => {
  const paths = (Array.isArray(a.paths) ? a.paths : typeof a.path === 'string' ? [a.path] : [])
    .filter((s): s is string => typeof s === 'string');
  const allowRaw = (Array.isArray(a.allow) ? a.allow : [])
    .filter((s): s is string => typeof s === 'string');
  if (paths.length === 0) {
    return { passed: false, detail: 'changed_files_within 缺少 paths' };
  }
  const allow: RegExp[] = [];
  for (const s of allowRaw) {
    try { allow.push(new RegExp(s)); } catch { /* 坏正则跳过 */ }
  }
  const untracked = a.untracked === true;
  const violations: string[] = [];
  for (const p of paths) {
    const abs = path.isAbsolute(p) ? p : path.join(ctx.worktree, p);
    if (!fs.existsSync(abs)) {
      continue; // 路径不存在（如裁剪工作区无 kernel/liteos_m）→ 无改动可扫
    }
    // 仓库根必须从被扫目录 abs 内解析（kernel/liteos_m、third_party/musl 是嵌套仓库/子模块，
    // 从 ctx.worktree 解析会拿到主仓根，git status 只输出 ?? 目录或子模块 dirty 标记，漏检+误拦）
    let root = ctx.worktree;
    try {
      const rp = await shell.cwd(abs)`git rev-parse --show-toplevel`;
      if (rp.exitCode === 0 && rp.stdout) {
        root = rp.stdout.trim();
      }
    } catch { /* 保留 ctx.worktree */ }
    const spec = path.relative(root, abs).replace(/\\/g, '/') || '.';
    // untracked=true 时拆分扫描：已跟踪改动走 -uno（不遍历未跟踪树），
    // 未跟踪文件走 git ls-files --others（快速列举新文件，规避大仓 git status -u 的遍历抖动）
    let statusOut = '';
    const rt = await shell.cwd(root)`git status --porcelain -uno -- ${spec}`;
    if (rt.exitCode !== 0) {
      violations.push(`git扫描失败: ${p}（exit=${rt.exitCode}）`);
      continue;
    }
    statusOut = String(rt.stdout ?? '');
    if (untracked) {
      const ru = await shell.cwd(root)`git ls-files --others --exclude-standard -- ${spec}`;
      if (ru.exitCode === 0 && ru.stdout) {
        const untrackedLines = String(ru.stdout)
          .split(/\r?\n/)
          .filter((l) => l.trim())
          .map((l) => `?? ${l.trim()}`);
        statusOut += '\n' + untrackedLines.join('\n');
      }
    }
    for (const raw of statusOut.split(/\r?\n/)) {
      if (!raw.trim()) {
        continue;
      }
      const m = raw.match(/^([MADRCU?!. ]{1,2})\s+(.+)$/);
      if (!m) {
        continue;
      }
      const code = m[1].trim();
      const t = m[2].trim();
      const rel = (t.includes(' -> ') ? t.split(' -> ').pop()!.trim() : t).replace(/\\/g, '/');
      const full = path.relative(ctx.worktree, path.join(root, rel)).replace(/\\/g, '/');
      if (allow.some((re) => re.test(full))) {
        continue;
      }
      // fail-closed：路径面内非白名单改动一律违规，与守卫侧（conductor_dispatch）语义一致，
      // 不再按代码后缀二次过滤（.gn/.gni/.ld/.cmake 等底座改动同样需拦截）
      violations.push(`${code} ${full}`);
    }
  }
  const uniq = Array.from(new Set(violations)).sort();
  if (uniq.length === 0) {
    return { passed: true, detail: `路径面内改动全部命中白名单（${allow.length} 条正则）` };
  }
  return { passed: false, detail: `路径面内白名单外改动 ${uniq.length} 处：${uniq.slice(0, 8).join('；')}` };
});

registerCheck('param_equals', async (a, ctx) => {
  const key = a.key ?? a.field ?? '';
  if (!key) {
    return { passed: false, detail: 'param_equals 缺少 key' };
  }
  const res = await runProcess('hdc', ['shell', 'param', 'get', key], {
    cwd: ctx.worktree,
    timeoutMs: 10000,
    useInterop: false,
  });
  const actual = cleanCrLf(res.stdout).trim();
  if (/fail!.*errNum/i.test(actual)) {
    return { passed: false, detail: `param ${key} 不存在或读取失败` };
  }
  const expected = a.value !== undefined ? String(a.value) : '';
  const ok = actual === expected;
  return { passed: ok, detail: ok ? `param ${key}=${actual}` : `param ${key}=${actual}（期望 ${expected}）` };
});

registerCheck('json_has_field', (a, ctx) => {
  const p = assertPath(a.path, ctx.worktree);
  let doc: unknown;
  try {
    doc = JSON.parse(fs.readFileSync(p, 'utf-8'));
  } catch {
    return { passed: false, detail: `${p} 非合法 JSON` };
  }
  const field = a.field ?? a.key ?? '';
  const ok = hasDeepField(doc, field);
  return { passed: ok, detail: ok ? `${p} 含字段 ${field}` : `${p} 缺少字段 ${field}` };
});

// any_of：组合断言——嵌套 checks 逐一执行，通过数 >= min 则整体通过
// 嵌套断言已由 resolveAssertion 递归完成 vars 替换；severity 以外层断言为准，嵌套不参与 filter
registerCheck('any_of', async (a, ctx) => {
  const nested = (Array.isArray(a.checks) ? a.checks : []) as Assertion[];
  const min = a.min ?? 1;
  if (nested.length === 0) {
    return { passed: false, detail: 'any_of 缺少 checks' };
  }
  const results: string[] = [];
  let passedCount = 0;
  for (const sub of nested) {
    const handler = REGISTRY.get(sub.type);
    if (!handler) {
      results.push(`未知类型 ${sub.type}`);
      continue;
    }
    try {
      const r = await handler(sub, ctx);
      if (r.passed) {
        passedCount++;
      }
      const d = r.detail.length > 80 ? r.detail.slice(0, 80) + '…' : r.detail;
      results.push(`${sub.type} ${r.passed ? '✓' : '✗'} ${d}`);
    } catch (e: unknown) {
      results.push(`${sub.type} 异常: ${errMsg(e)}`);
    }
  }
  const ok = passedCount >= min;
  return { passed: ok, detail: `${passedCount}/${nested.length} 分支通过（min=${min}）：${results.join('；')}` };
});

function hasDeepField(doc: unknown, field: string): boolean {
  if (typeof doc === 'string' || typeof doc === 'number' || typeof doc === 'boolean' || doc === null) {
    return false;
  }
  if (Array.isArray(doc)) {
    return doc.some((x) => hasDeepField(x, field));
  }
  if (typeof doc === 'object') {
    const obj = doc as Record<string, unknown>;
    if (field in obj) {
      return true;
    }
    return Object.values(obj).some((v) => hasDeepField(v, field));
  }
  return false;
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// 执行入口
function buildCheck(
  section: 'pre' | 'post' | 'invariants',
  name: string,
  severity: 'critical' | 'normal',
  assertion: Assertion,
  result: CheckResult,
): Check {
  return {
    section,
    name: `${section}.${name}`,
    passed: result.passed,
    detail: result.detail,
    assertion,
    severity,
  };
}

export async function evaluateContract(
  contract: Contract,
  ctx: EvalContext,
  filter: SeverityFilter = 'all',
): Promise<EvalResult> {
  const checks: Check[] = [];
  for (const section of ['pre', 'post', 'invariants'] as const) {
    const assertions = contract[section] ?? [];
    for (const raw of assertions) {
      const assertion = resolveAssertion(raw, ctx.vars);
      const name = assertion.name ?? assertion.type;
      const severity = assertion.severity ?? 'normal';
      // 过滤：快速校验只跑 critical
      if (filter === 'critical' && severity !== 'critical') {
        continue;
      }
      // 变量未替换完 → 断言失败（缺参数）
      const unresolved = JSON.stringify(assertion).match(/\{\{\w+\}\}/);
      if (unresolved) {
        checks.push(buildCheck(section, name, severity, assertion,
          { passed: false, detail: `缺少模板变量 ${unresolved[0]}，契约需要 vars 注入` }));
        continue;
      }
      const handler = REGISTRY.get(assertion.type);
      if (!handler) {
        checks.push(buildCheck(section, name, severity, assertion,
          { passed: false, detail: `未知断言类型: ${assertion.type}（可用: ${listCheckTypes().join('/')}）` }));
        continue;
      }
      let result: CheckResult;
      try {
        result = await handler(assertion, ctx);
      } catch (e: unknown) {
        result = { passed: false, detail: `断言执行异常: ${errMsg(e)}` };
      }
      checks.push(buildCheck(section, name, severity, assertion, result));
    }
  }
  return { passed: checks.every((c) => c.passed), checks };
}

/** 顶层入口：按任务名加载契约并执行 */
export async function verifyByTask(
  worktree: string,
  task: string,
  vars: Record<string, string> = {},
  filter: SeverityFilter = 'all',
): Promise<{ ref: ContractRef | null; passed: boolean; checks: Check[] }> {
  const ref = findContractForTask(worktree, task);
  if (!ref) {
    return { ref: null, passed: false, checks: [] };
  }
  const result = await evaluateContract(ref.contract, { worktree, vars }, filter);
  return { ref, passed: result.passed, checks: result.checks };
}
