/**
 * intake_form：信息收集问卷（本地 HTML 表单，替代逐字段 question 提问）
 *
 * 两段式调用（URL 必须在 start 的返回值里呈现给用户，否则用户看不到入口）：
 *   intake_form(op="start")  → 起本地 HTTP 服务，立即返回问卷 URL（并尝试自动打开浏览器）
 *   intake_form(op="wait")   → 阻塞等待用户提交，返回 answers / sources / 可直接落盘的 YAML
 *   intake_form(op="status") → 查询是否已提交（不阻塞）
 *   intake_form(op="cancel") → 关闭表单服务
 *
 * 设计要点：
 * - 字段 schema / 说明 / 默认值 / 联动在 tools/assets/intake-form.schema.json；页面骨架/CSS/JS 在 intake-form.html/.css/.js
 * - 本工具只负责：注入 schema、预填（PROJECT.md + 调用方 defaults）→ 起服务 → 服务端校验 → 结构化返回；不写 PROJECT.md
 * - 提交走 127.0.0.1 + 随机 token（URL query），避免同机其他进程误投
 */
import http from 'http';
import crypto from 'crypto';
import path from 'path';
import fs from 'fs';
import { spawn } from 'child_process';
import { resolveIntakeFormAssetsDir } from '../core/runtime-paths.js';
import { resolveWorktree } from '../conductor/core/paths';
import { toContent, type V2ToolContext } from './shared/result';
import { loadTaskContext } from './shared/task-context';
import { isWSL } from './shared/platform';
import {
  normalizeAnswers,
  validateAnswers,
  finalizeAnswers,
  schemaFieldKeys,
  type IntakeSchema,
} from './shared/intake-schema';

type ToolResult = { title: string; output: string; metadata: Record<string, unknown> };

interface IntakeArgs {
  op?: 'start' | 'wait' | 'status' | 'cancel';
  defaults?: Record<string, unknown>;
  sources?: Record<string, string>;
  host?: string;
  port?: number;
  timeout_sec?: number;
  open_browser?: boolean;
}

interface Submission {
  answers: Record<string, string>;
  sources: Record<string, string>;
  at: number;
}

interface ActiveForm {
  worktree: string;
  url: string;
  port: number;
  token: string;
  server: http.Server;
  startedAt: number;
  expiresAt: number;
  schema: IntakeSchema;
  timer: NodeJS.Timeout;
  closed: 'timeout' | 'cancelled' | 'submitted' | null;
  submission: Submission | null;
  waiters: Array<(v: Submission | { closed: string }) => void>;
}

/** 同一 worktree 只保留一个活动表单（多次 start 复用，避免端口泄漏） */
const ACTIVE = new Map<string, ActiveForm>();

const STATIC_ASSETS: Record<string, string> = {
  '/intake-form.css': 'text/css; charset=utf-8',
  '/intake-form.js': 'text/javascript; charset=utf-8',
  '/intake-form.schema.json': 'application/json; charset=utf-8',
};

const DEFAULT_TIMEOUT_SEC = 900;
const MAX_TIMEOUT_SEC = 1800;

export function createTool(location: string) {
  return {
    name: 'intake_form',
    description: `信息收集问卷（本地 HTML 表单，替代 ask-question 逐项询问）。

**两段式调用（必须两次，否则用户看不到 URL）**：
1. intake_form(op="start") —— 在 127.0.0.1 起临时问卷服务，立即返回 URL（自动尝试打开浏览器）。把 URL 展示给用户。
2. intake_form(op="wait", timeout_sec=900) —— 阻塞等待用户点「提交并返回给 Agent」，返回 answers / sources / 可直接写入 PROJECT.md 的 YAML。

其他 op：status=查询是否已提交（不阻塞）；cancel=关闭表单。

表单字段、选项、说明、默认值、显隐条件来自 tools/assets/intake-form.schema.json（页面与服务端共用同一份）；页面骨架/CSS/JS 在 intake-form.html/.css/.js。工具负责注入 schema、预填、起服务与服务端校验。工具自身只读 PROJECT.md 预填当前任务上下文，并扫描 vendor/ 已有产品供 reuse 选择——**不做工具链/内核路径等环境探测预填**。芯片规格等预填值请由调用方通过 defaults 传入（来自用户输入 / 模型知识 / SDK 线索 / 案例库），没有把握就留空让用户填。`,
    input: {
      type: 'object' as const,
      properties: {
        op: { type: 'string', enum: ['start', 'wait', 'status', 'cancel'], description: 'start=起服务并返回 URL（默认）；wait=阻塞等待提交；status=查状态；cancel=关闭' },
        defaults: { type: 'object', description: '芯片相关的预填字段（键=TaskContext 字段名），如 {"chip":"nrf52832","arch":"cortex-m4","ram_size":64}。只传有依据的值，不确定留空让用户填', additionalProperties: true },
        sources: { type: 'object', description: '预填值来源标记：键=字段名，值=project_md|case_library|llm_knowledge|detected|user_input', additionalProperties: { type: 'string' } },
        host: { type: 'string', description: '监听地址，默认 127.0.0.1。远程/容器场景可设 0.0.0.0（注意暴露风险）' },
        port: { type: 'integer', description: '监听端口，默认 0（自动分配）。指定端口被占用时报错' },
        timeout_sec: { type: 'integer', description: 'wait 最长阻塞与表单有效期（秒），默认 900，上限 1800' },
        open_browser: { type: 'boolean', description: 'start 时是否尝试自动打开浏览器，默认 true' },
      },
      required: [],
      additionalProperties: false,
    },
    async execute(args: IntakeArgs, context: V2ToolContext) {
      const worktree = resolveWorktree({ directory: location });
      const op = args.op ?? 'start';
      if (op === 'start') {
        return toContent(await startForm(args, worktree, context));
      }
      if (op === 'status') {
        return toContent(statusForm(worktree));
      }
      if (op === 'cancel') {
        return toContent(cancelForm(worktree));
      }
      return toContent(await waitForm(args, worktree, context));
    },
  };
}

// ─────────────────────────────── start ───────────────────────────────

async function startForm(args: IntakeArgs, worktree: string, context: V2ToolContext): Promise<ToolResult> {
  const existing = ACTIVE.get(worktree);
  if (existing && existing.submission) {
    return {
      title: '问卷已提交（尚未取回结果）',
      output: `用户已提交问卷，结果还在缓存中：\n  ${existing.url}\n\n直接调用 intake_form(op="wait") 取回 answers / YAML。`,
      metadata: { action: 'intake_form', op: 'start', ok: true, reused: true, url: existing.url, submitted: true },
    };
  }
  if (existing && !existing.closed) {
    return {
      title: '问卷已在进行中（复用现有表单）',
      output: `问卷服务已在运行，尚未提交：\n  ${existing.url}\n\n请让用户打开上面的 URL 填写；随后调用 intake_form(op="wait", timeout_sec=900) 等待提交。`,
      metadata: { action: 'intake_form', op: 'start', ok: true, reused: true, url: existing.url, submitted: false },
    };
  }
  if (existing) {
    closeForm(existing, existing.closed ?? 'cancelled');
  }

  const timeoutSec = clampTimeout(args.timeout_sec);
  const host = args.host || '127.0.0.1';
  const port = Number.isInteger(args.port) && (args.port as number) >= 0 ? (args.port as number) : 0;
  const token = crypto.randomBytes(18).toString('hex');

  const templatePath = path.join(resolveIntakeFormAssetsDir(), 'intake-form.html');
  if (!fs.existsSync(templatePath)) {
    throw new Error(`intake_form: 问卷模板缺失: ${templatePath}`);
  }

  const schema = loadIntakeSchema();
  const prefill = buildPrefill(worktree, args, schema);
  const startedAt = Date.now();
  const expiresAt = startedAt + timeoutSec * 1000;
  // 页面倒计时 / schema 注入（服务端 request handler 在表单对象创建前就要拿到）
  const pageState = { expiresAt, schema };
  const server = http.createServer((req, res) => handleRequest(req, res, token, templatePath, prefill, pageState));
  server.keepAliveTimeout = 5000;

  const started = await listen(server, host, port);
  const displayHost = host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host;
  const url = `http://${displayHost}:${started.port}/?t=${token}`;

  const form: ActiveForm = {
    worktree,
    url,
    port: started.port,
    token,
    server,
    startedAt,
    expiresAt,
    schema,
    timer: setTimeout(() => {
      // 有效期到：关闭服务并唤醒等待者（避免 wait 永久挂起）
      if (!form.closed) {
        closeForm(form, 'timeout');
      }
    }, timeoutSec * 1000),
    closed: null,
    submission: null,
    waiters: [],
  };
  form.timer.unref?.();
  ACTIVE.set(worktree, form);

  context.progress?.({ status: `等待用户在问卷中填写: ${url}` });

  if (args.open_browser !== false) {
    openBrowser(url);
  }

  const prefilledKeys = Object.keys(prefill.defaults);
  return {
    title: '问卷已启动，等待用户填写',
    output: [
      `请在浏览器打开问卷（${timeoutSec}s 内有效）：`,
      '',
      `  ${url}`,
      '',
      prefilledKeys.length > 0 ? `已预填 ${prefilledKeys.length} 个字段：${prefilledKeys.join(', ')}` : '无预填字段（用户从空白表单开始）',
      '',
      '下一步（必须）：用户提交后调用 intake_form(op="wait", timeout_sec=' + timeoutSec + ') 取回答案。',
      '若用户无法打开浏览器：请修复访问方式后重新 start；信息收集不退回 question 逐项询问。',
    ].join('\n'),
    metadata: {
      action: 'intake_form', op: 'start', ok: true, url, port: started.port,
      timeout_sec: timeoutSec, prefilled: prefilledKeys,
    },
  };
}

// ─────────────────────────────── wait ───────────────────────────────

async function waitForm(args: IntakeArgs, worktree: string, context: V2ToolContext): Promise<ToolResult> {
  const form = ACTIVE.get(worktree);
  if (!form) {
    return {
      title: 'intake_form 未启动',
      output: '当前没有活动问卷。请先调用 intake_form(op="start") 获取 URL，把 URL 展示给用户后再 wait。',
      metadata: { action: 'intake_form', op: 'wait', ok: false, error: 'not_started' },
    };
  }
  if (form.submission) {
    const result = buildResult(form.submission, form.startedAt, form.schema);
    closeForm(form, 'submitted');
    return result;
  }
  if (form.closed) {
    return timeoutResult(form);
  }

  const timeoutSec = clampTimeout(args.timeout_sec);
  context.progress?.({ status: `等待用户提交问卷: ${form.url}` });
  const outcome = await waitForSubmission(form, timeoutSec * 1000, context.signal);
  if ('closed' in outcome) {
    if (form.submission) {
      return buildResult(form.submission, form.startedAt, form.schema);
    }
    // 本次 wait 超时不关闭表单：用户仍可在有效期内提交，Agent 可再次 wait；
    // 表单自身的有效期定时器负责最终关闭（避免服务永久悬挂）
    return timeoutResult(form);
  }
  const result = buildResult(outcome, form.startedAt, form.schema);
  closeForm(form, 'submitted');
  return result;
}

function statusForm(worktree: string): ToolResult {
  const form = ACTIVE.get(worktree);
  if (!form) {
    return {
      title: '没有活动问卷',
      output: '当前没有进行中的 intake_form。需要收集信息时先调用 intake_form(op="start")。',
      metadata: { action: 'intake_form', op: 'status', ok: false, active: false },
    };
  }
  if (form.submission) {
    const result = buildResult(form.submission, form.startedAt, form.schema);
    return result;
  }
  return {
    title: form.closed ? '问卷已关闭（未提交）' : '问卷等待提交中',
    output: form.closed
      ? `问卷已关闭（${form.closed}），用户未提交。\nURL: ${form.url}`
      : `用户尚未提交。\nURL: ${form.url}\n有效期至: ${new Date(form.expiresAt).toLocaleString()}`,
    metadata: { action: 'intake_form', op: 'status', ok: !form.closed, active: !form.closed, submitted: false, url: form.url },
  };
}

function cancelForm(worktree: string): ToolResult {
  const form = ACTIVE.get(worktree);
  if (!form) {
    return {
      title: '没有活动问卷',
      output: '当前没有进行中的 intake_form，无需取消。',
      metadata: { action: 'intake_form', op: 'cancel', ok: true, active: false },
    };
  }
  closeForm(form, 'cancelled');
  return {
    title: '问卷已关闭',
    output: `已关闭问卷服务：${form.url}\n若仍需收集信息，重新调用 intake_form(op="start")。`,
    metadata: { action: 'intake_form', op: 'cancel', ok: true },
  };
}

function timeoutResult(form: ActiveForm): ToolResult {
  const stillOpen = !form.closed;
  const reason = form.closed === 'cancelled'
    ? '用户/Agent 取消了问卷'
    : stillOpen
      ? `本次等待超时，但表单仍有效（至 ${new Date(form.expiresAt).toLocaleTimeString()}）`
      : '问卷超过有效期未提交';
  const next = stillOpen
    ? [
      '用户尚未提交，表单仍在运行：',
      '  1. 让用户继续在浏览器填写，随后再次调用 intake_form(op="wait", timeout_sec=900)；',
      '  2. 若用户无法使用浏览器 → intake_form(op="cancel") 关闭并标记 BLOCKED，修复访问方式后重新 start；',
      '  3. 信息收集不退回 question 逐项询问；信息不足时标记 BLOCKED，禁止凭猜测开始适配。',
    ]
    : [
      '表单已过期：',
      '  1. 重新调用 intake_form(op="start") 生成新 URL；',
      '  2. 信息收集不退回 question 逐项询问；',
      '  3. 信息不足时标记 BLOCKED，禁止凭猜测开始适配。',
    ];
  return {
    title: `问卷未完成：${reason}`,
    output: [
      `${reason}（URL: ${form.url}）。`,
      '',
      ...next,
    ].join('\n'),
    metadata: {
      action: 'intake_form', op: 'wait', ok: false,
      timeout: form.closed === 'timeout' || stillOpen, cancelled: form.closed === 'cancelled',
      still_open: stillOpen, url: form.url,
    },
  };
}

// ─────────────────────────────── HTTP ───────────────────────────────

function handleRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  token: string,
  templatePath: string,
  prefill: { defaults: Record<string, unknown>; sources: Record<string, string>; detected: Record<string, unknown> },
  pageState: { expiresAt: number; schema: IntakeSchema },
): void {
  const url = new URL(req.url || '/', 'http://127.0.0.1');
  const given = url.searchParams.get('t') || '';
  const authOk = given.length === token.length && crypto.timingSafeEqual(Buffer.from(given), Buffer.from(token));

  const baseHeaders: Record<string, string> = {
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  };

  // 静态资源：页面骨架通过相对路径引用 CSS/JS/schema；工具服务同样提供这些文件
  const staticType = STATIC_ASSETS[url.pathname];
  if (req.method === 'GET' && staticType) {
    return sendAsset(res, path.join(path.dirname(templatePath), path.basename(url.pathname)), staticType, baseHeaders);
  }

  if (req.method === 'GET' && url.pathname === '/health') {
    return sendJson(res, 200, { ok: true }, baseHeaders);
  }
  if (!authOk) {
    return sendJson(res, 403, { ok: false, errors: ['无效的访问令牌（token）——请使用工具返回的完整 URL'] }, baseHeaders);
  }
  if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
    return servePage(res, templatePath, token, prefill, pageState, baseHeaders);
  }
  if (req.method === 'POST' && url.pathname === '/api/submit') {
    return handleSubmit(req, res, baseHeaders, pageState.schema);
  }
  return sendJson(res, 404, { ok: false, errors: ['not found'] }, baseHeaders);
}

function servePage(
  res: http.ServerResponse,
  templatePath: string,
  token: string,
  prefill: { defaults: Record<string, unknown>; sources: Record<string, string>; detected: Record<string, unknown> },
  pageState: { expiresAt: number; schema: IntakeSchema },
  headers: Record<string, string>,
): void {
  let html: string;
  try {
    html = fs.readFileSync(templatePath, 'utf-8');
  } catch (e: unknown) {
    return sendJson(res, 500, { ok: false, errors: [`问卷模板读取失败: ${e instanceof Error ? e.message : String(e)}`] }, headers);
  }
  const cfg = {
    submitUrl: `/api/submit?t=${token}`,
    defaults: prefill.defaults,
    sources: prefill.sources,
    detected: prefill.detected,
    expiresAt: pageState.expiresAt,
    schema: pageState.schema,
  };
  // JSON 注入 <script>：转义 `<` 防 `</script>` 提前闭合
  const injected = JSON.stringify(cfg).replace(/</g, '\\u003c');
  const body = html.replace('/*__INTAKE_CONFIG__*/{}', injected);
  res.writeHead(200, {
    ...headers,
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Security-Policy': "default-src 'none'; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:",
  });
  res.end(body);
}

function handleSubmit(req: http.IncomingMessage, res: http.ServerResponse, headers: Record<string, string>, schema: IntakeSchema): void {
  const chunks: Buffer[] = [];
  let size = 0;
  let aborted = false;
  req.on('data', (c: Buffer) => {
    size += c.length;
    if (size > 512 * 1024) {
      aborted = true;
      sendJson(res, 413, { ok: false, errors: ['提交内容过大（>512KB）'] }, headers);
      req.destroy();
      return;
    }
    chunks.push(c);
  });
  req.on('end', () => {
    if (aborted) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(Buffer.concat(chunks).toString('utf-8'));
    } catch {
      return sendJson(res, 400, { ok: false, errors: ['请求体不是合法 JSON'] }, headers);
    }
    const body = parsed as { answers?: Record<string, unknown>; sources?: Record<string, unknown> };
    const normalized = normalizeAnswers(schema, body?.answers ?? {});
    const errors = validateAnswers(schema, normalized);
    if (errors.length > 0) {
      return sendJson(res, 400, { ok: false, errors }, headers);
    }
    // 找到当前 worktree 的活动表单（handleRequest 无法直接访问，token 唯一）
    const form = [...ACTIVE.values()].find((f) => f.token === (new URL(req.url || '/', 'http://127.0.0.1').searchParams.get('t') || ''));
    if (!form || form.closed) {
      return sendJson(res, 409, { ok: false, errors: ['问卷已关闭或已过期，请重新调用 intake_form(op="start")'] }, headers);
    }
    const sources: Record<string, string> = {};
    for (const [k, v] of Object.entries(body?.sources ?? {})) {
      if (typeof v === 'string' && v) sources[k] = v;
    }
    form.submission = { answers: normalized, sources, at: Date.now() };
    form.closed = 'submitted';
    // 先回响应，再收尾（让页面能显示成功面板）
    res.writeHead(200, { ...headers, 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: true }));
    setImmediate(() => {
      for (const waiter of form.waiters.splice(0)) waiter(form.submission!);
      try { form.server.close(); } catch { /* ignore */ }
      clearTimeout(form.timer);
    });
  });
  req.on('error', () => {
    if (!res.headersSent) sendJson(res, 400, { ok: false, errors: ['读取请求体失败'] }, headers);
  });
}

function sendAsset(res: http.ServerResponse, file: string, contentType: string, headers: Record<string, string>): void {
  try {
    const body = fs.readFileSync(file);
    res.writeHead(200, { ...headers, 'Content-Type': contentType });
    res.end(body);
  } catch {
    sendJson(res, 404, { ok: false, errors: [`静态资源不存在: ${path.basename(file)}`] }, headers);
  }
}

function sendJson(res: http.ServerResponse, status: number, obj: unknown, headers: Record<string, string>): void {
  if (res.headersSent) return;
  res.writeHead(status, { ...headers, 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj));
}

// ─────────────────────────────── 预填 / 探测 ───────────────────────────────

function loadIntakeSchema(): IntakeSchema {
  const schemaPath = path.join(resolveIntakeFormAssetsDir(), 'intake-form.schema.json');
  if (!fs.existsSync(schemaPath)) {
    throw new Error(`intake_form: schema 缺失: ${schemaPath}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(schemaPath, 'utf-8'));
  } catch (e: unknown) {
    throw new Error(`intake_form: schema JSON 解析失败: ${e instanceof Error ? e.message : String(e)}`);
  }
  const s = parsed as IntakeSchema;
  if (!Array.isArray(s.groups) || !s.refs || typeof s.refs !== 'object') {
    throw new Error('intake_form: schema 格式无效（需要 groups 数组与 refs 对象）');
  }
  return s;
}

function buildPrefill(worktree: string, args: IntakeArgs, schema: IntakeSchema): {
  defaults: Record<string, unknown>
  sources: Record<string, string>
  detected: Record<string, unknown>
} {
  const defaults: Record<string, unknown> = {};
  const sources: Record<string, string> = {};
  const detected: Record<string, unknown> = {};
  const allowed = new Set(schemaFieldKeys(schema));

  // 1) PROJECT.md frontmatter：只复用「当前任务」的芯片上下文（不猜、不跨芯片）
  const loaded = loadTaskContext(worktree);
  if (!loaded.result.parseError) {
    const f = loaded.result.fields as Record<string, unknown>;
    const text = loaded.text;
    for (const key of allowed) {
      if (f[key] !== undefined && f[key] !== null && f[key] !== '') {
        // parseTaskContext 会给缺省 board_name 兜底为 product_name——表单里留空更符合“默认=产品名”的语义
        if (key === 'board_name' && !/^board_name\s*:/m.test(text)) continue;
        defaults[key] = f[key];
        sources[key] = 'project_md';
      }
    }
  }

  // 2) 仅扫描已有产品供 reuse 下拉选择；不做任何字段预填（工具链/内核路径等环境信息与具体芯片无关）
  const products = scanProducts(worktree);
  if (products.length > 0) {
    detected.products = products;
  }

  // 3) 调用方预填：Agent 从用户输入 / 模型知识 / SDK 线索 / 案例库得到的芯片相关值，优先级最高
  for (const [k, v] of Object.entries(args.defaults ?? {})) {
    if (!allowed.has(k) || v === undefined || v === null || v === '') continue;
    defaults[k] = v;
    sources[k] = args.sources?.[k] || 'user_input';
  }
  // 调用方也可只覆盖来源标记
  for (const [k, v] of Object.entries(args.sources ?? {})) {
    if (defaults[k] !== undefined && v) sources[k] = v;
  }

  return { defaults, sources, detected };
}

function findInPath(name: string): string | null {
  const raw = process.env.PATH || '';
  for (const dir of raw.split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, name);
    try {
      const st = fs.statSync(candidate);
      if (st.isFile()) {
        fs.accessSync(candidate, fs.constants.X_OK);
        return candidate;
      }
    } catch { /* next */ }
  }
  return null;
}

function scanProducts(worktree: string): string[] {
  const out: string[] = [];
  const root = path.join(worktree, 'vendor');
  let vendors: string[] = [];
  try { vendors = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name); } catch { return out; }
  for (const vendor of vendors.slice(0, 20)) {
    let products: string[] = [];
    try {
      products = fs.readdirSync(path.join(root, vendor), { withFileTypes: true })
        .filter((d) => d.isDirectory() && fs.existsSync(path.join(root, vendor, d.name, 'config.json')))
        .map((d) => d.name);
    } catch { continue; }
    for (const product of products.slice(0, 30)) out.push(`${vendor}/${product}`);
  }
  return out.slice(0, 60);
}



// ─────────────────────────────── 校验 / 结果 ───────────────────────────────

function buildResult(sub: Submission, startedAt: number, schema: IntakeSchema): ToolResult {
  const a = finalizeAnswers(sub.answers);
  const lines: string[] = ['task_context:'];
  const skip = new Set(['multicore_other', 'reuse_product', 'notes']);
  for (const key of schemaFieldKeys(schema)) {
    if (skip.has(key) || a[key] === undefined) continue;
    lines.push(`  ${key}: ${yamlScalar(key, a[key])}`);
  }
  const sourceUnion = unionSources(sub.sources, a);
  lines.push(`  source: [${sourceUnion.join(', ')}]`);

  const tier = (schema.refs?.tiers ?? []).find((t) => String(t.value) === a.solution_tier);
  const tierKb = Number(tier?.kb ?? 0);
  const ramKb = Number(a.ram_size || 0);
  const tierNote = tierKb && ramKb && tierKb < ramKb
    ? `\n⚠ solution_tier=${a.solution_tier}（芯片物理 RAM ${ramKb}K）：后续 heap / 栈大小 / RTT 缓冲 / XTS 分镜像策略全部按 ${tierKb}K 方案基线执行，不要回退到 ${ramKb}K 档。`
    : '';

  const srcLines = Object.keys(sub.sources).length > 0
    ? `\n\n字段来源: ${Object.entries(sub.sources).map(([k, v]) => `${k}=${v}`).join(' · ')}`
    : '';
  const notes = a.notes ? `\n\n备注（写入 PROJECT.md 正文，不落 frontmatter）:\n${a.notes}` : '';

  return {
    title: '问卷已提交，TaskContext 已收集齐全',
    output: `${lines.join('\n')}${tierNote}\n\n可直接写入 PROJECT.md frontmatter（task_context_confirmed 保持 false，交门 1 确认）。${srcLines}${notes}`,
    metadata: {
      action: 'intake_form', op: 'wait', ok: true, submitted: true,
      answers: a,
      sources: sub.sources,
      source_union: sourceUnion,
      solution_tier: a.solution_tier,
      ram_size_kb: ramKb || undefined,
      duration_ms: Date.now() - startedAt,
    },
  };
}

function unionSources(sources: Record<string, string>, answers: Record<string, string>): string[] {
  const order = ['user_input', 'project_md', 'detected', 'case_library', 'llm_knowledge'];
  const present = new Set<string>();
  for (const k of Object.keys(answers)) {
    present.add(sources[k] || 'user_input');
  }
  const out = order.filter((s) => present.has(s));
  // 未知来源追加到末尾（不丢信息）
  for (const s of present) if (!order.includes(s)) out.push(s);
  return out.length > 0 ? out : ['user_input'];
}

/** YAML 标量安全写法：简单标识符裸写，其余用 JSON 双引号（JSON 字符串即合法 YAML 双引号串） */
function yamlScalar(key: string, value: string): string {
  if (key === 'ram_size' || key === 'flash_size') return value;
  if (/^-?[A-Za-z0-9_./@][A-Za-z0-9_./@:-]*$/.test(value)) return value;
  return JSON.stringify(value);
}

// ─────────────────────────────── 生命周期 ───────────────────────────────

function waitForSubmission(
  form: ActiveForm,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<Submission | { closed: string }> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (v: Submission | { closed: string }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      const i = form.waiters.indexOf(finish);
      if (i >= 0) form.waiters.splice(i, 1);
      resolve(v);
    };
    const remaining = Math.max(0, Math.min(timeoutMs, form.expiresAt - Date.now()));
    const timer = setTimeout(() => finish({ closed: 'timeout' }), remaining);
    const onAbort = () => finish({ closed: 'cancelled' });
    if (signal?.aborted) {
      finish({ closed: 'cancelled' });
      return;
    }
    signal?.addEventListener('abort', onAbort);
    form.waiters.push(finish);
  });
}

function closeForm(form: ActiveForm, reason: 'timeout' | 'cancelled' | 'submitted'): void {
  if (!form.closed) form.closed = reason;
  clearTimeout(form.timer);
  try { form.server.close(); } catch { /* ignore */ }
  for (const waiter of form.waiters.splice(0)) {
    waiter(form.submission ?? { closed: reason });
  }
  if (ACTIVE.get(form.worktree) === form) ACTIVE.delete(form.worktree);
}

/** listen 包装：把常见错误翻译成可执行提示 */
function listen(server: http.Server, host: string, port: number): Promise<{ port: number }> {
  return new Promise((resolve, reject) => {
    const onError = (err: NodeJS.ErrnoException) => {
      server.removeListener('listening', onListening);
      if (err.code === 'EADDRINUSE') {
        reject(new Error(`intake_form: 端口 ${port} 已被占用，请换一个 port 或不传 port（自动分配）`));
      } else if (err.code === 'EACCES') {
        reject(new Error(`intake_form: 无权限监听端口 ${port}（<1024 需 root），请换端口`));
      } else {
        reject(new Error(`intake_form: 监听 ${host}:${port} 失败: ${err.message}`));
      }
    };
    const onListening = () => {
      server.removeListener('error', onError);
      const addr = server.address();
      resolve({ port: typeof addr === 'object' && addr ? addr.port : port });
    };
    server.once('error', onError);
    server.once('listening', onListening);
    try {
      server.listen(port, host);
    } catch (e: unknown) {
      server.removeListener('error', onError);
      server.removeListener('listening', onListening);
      reject(new Error(`intake_form: 启动 HTTP 服务失败: ${e instanceof Error ? e.message : String(e)}`));
    }
  });
}

function clampTimeout(v: unknown): number {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_TIMEOUT_SEC;
  return Math.min(MAX_TIMEOUT_SEC, Math.max(30, Math.floor(n)));
}

/** 尽力打开浏览器；失败静默（用户可手动复制 URL）。只尝试第一个存在的可执行文件，避免同时弹多个标签页 */
function openBrowser(url: string): void {
  let exe: string | null = null;
  let argv: string[] = [];
  if (process.platform === 'darwin') {
    exe = 'open'; argv = [url];
  } else if (process.platform === 'win32') {
    exe = process.env.ComSpec || 'cmd.exe'; argv = ['/c', 'start', '', url];
  } else if (isWSL()) {
    exe = findInPath('wslview') ? 'wslview' : findInPath('cmd.exe') ? 'cmd.exe' : null;
    argv = exe === 'wslview' ? [url] : ['/c', 'start', '', url];
  } else {
    exe = findInPath('xdg-open') ? 'xdg-open' : findInPath('sensible-browser') ? 'sensible-browser' : null;
    argv = [url];
  }
  if (!exe) return;
  try {
    const child = spawn(exe, argv, { stdio: 'ignore', detached: true, windowsHide: true });
    child.on('error', () => { /* 静默：用户可手动复制 URL */ });
    child.unref();
  } catch {
    /* 静默 */
  }
}