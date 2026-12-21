/**
 * route_form：方案路由问卷（独立于 intake_form，用于 L0 / L1 RTOS / L1 LiteOS 驱动迁移三套工作流的路由决策）
 *
 * 两段式调用：
 *   route_form(op="start")  → 起本地 HTTP 服务，返回问卷 URL
 *   route_form(op="wait")   → 阻塞等待用户提交，返回路由结果
 *   route_form(op="status") → 查询是否已提交
 *   route_form(op="cancel") → 关闭表单服务
 */
import http from 'node:http';
import crypto from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { resolveIntakeFormAssetsDir } from '../core/runtime-paths.js';
import { toContent, type V2ToolContext } from './shared/result.js';

interface RouteArgs {
  op?: 'start' | 'wait' | 'status' | 'cancel';
  defaults?: Record<string, unknown>;
  host?: string;
  port?: number;
  timeout_sec?: number;
  open_browser?: boolean;
}

interface Submission {
  answers: Record<string, string>;
  at: number;
}

interface ActiveForm {
  url: string;
  port: number;
  token: string;
  server: http.Server;
  startedAt: number;
  expiresAt: number;
  timer: NodeJS.Timeout;
  closed: 'timeout' | 'cancelled' | 'submitted' | null;
  submission: Submission | null;
  waiters: Array<(v: Submission | { closed: string }) => void>;
}

const ACTIVE = new Map<string, ActiveForm>();
const DEFAULT_TIMEOUT_SEC = 900;
const MAX_TIMEOUT_SEC = 1800;

export function createTool(location: string) {
  return {
    name: 'route_form',
    description: `方案路由问卷（独立于 intake_form，用于三套工作流的路由决策：L0 芯片适配 / L1 RTOS 适配 / L1 LiteOS 驱动迁移 drvport）。

**两段式调用（必须两次，否则用户看不到 URL）**：
1. route_form(op="start") —— 在 127.0.0.1 起临时问卷服务，立即返回 URL（自动尝试打开浏览器）。把 URL 展示给用户。
2. route_form(op="wait", timeout_sec=900) —— 阻塞等待用户点「提交并返回给 Agent」，返回路由决策结果。

其他 op：status=查询是否已提交（不阻塞）；cancel=关闭表单。`,
    input: {
      type: 'object' as const,
      properties: {
        op: {
          type: 'string',
          enum: ['start', 'wait', 'status', 'cancel'],
          description: 'start=起服务并返回 URL（默认）；wait=阻塞等待提交；status=查状态；cancel=关闭',
        },
        defaults: {
          type: 'object',
          description: '预填字段（键=字段名），如 {"device_type":"L1_screen_small"}。不确定留空让用户填',
          additionalProperties: true,
        },
        host: { type: 'string', description: '监听地址，默认 127.0.0.1。远程/容器场景可设 0.0.0.0' },
        port: { type: 'integer', description: '监听端口，默认 0（自动分配）' },
        timeout_sec: { type: 'integer', description: 'wait 最长阻塞与表单有效期（秒），默认 900，上限 1800' },
        open_browser: { type: 'boolean', description: 'start 时是否尝试自动打开浏览器，默认 true' },
      },
      required: [],
      additionalProperties: false,
    },
    async execute(args: RouteArgs, context: V2ToolContext) {
      return toContent(await handleRouteForm(args, location, context.signal));
    },
  };
}

async function handleRouteForm(
  args: RouteArgs,
  location: string,
  signal?: AbortSignal,
): Promise<{ title: string; output: string; metadata: Record<string, unknown> }> {
  const op = args.op ?? 'start';
  const key = location;

  if (op === 'status') {
    const form = ACTIVE.get(key);
    if (!form) {
      return {
        title: 'route_form 未启动',
        output: '当前没有活动问卷。',
        metadata: { action: 'route_form', op: 'status', ok: false, active: false },
      };
    }
    return {
      title: form.submission ? '问卷已提交' : '问卷进行中',
      output: form.submission
        ? `用户已提交，可直接调用 route_form(op="wait") 取回结果。\n  URL: ${form.url}`
        : `问卷进行中，URL: ${form.url}`,
      metadata: {
        action: 'route_form',
        op: 'status',
        ok: true,
        active: true,
        submitted: !!form.submission,
        url: form.url,
      },
    };
  }

  if (op === 'cancel') {
    const form = ACTIVE.get(key);
    if (!form) {
      return {
        title: '无活动问卷',
        output: '无需取消。',
        metadata: { action: 'route_form', op: 'cancel', ok: true },
      };
    }
    form.closed = 'cancelled';
    form.server.close();
    clearTimeout(form.timer);
    ACTIVE.delete(key);
    for (const w of form.waiters) w({ closed: 'cancelled' });
    return {
      title: '已关闭问卷',
      output: `已关闭：${form.url}`,
      metadata: { action: 'route_form', op: 'cancel', ok: true },
    };
  }

  if (op === 'wait') {
    const form = ACTIVE.get(key);
    if (!form) {
      return {
        title: 'route_form 未启动',
        output: '请先调用 route_form(op="start")。',
        metadata: { action: 'route_form', op: 'wait', ok: false },
      };
    }
    if (form.submission) {
      const result = buildRouteResult(form.submission, form.url);
      try {
        form.server.close();
      } catch {
        /* ignore */
      }
      ACTIVE.delete(key);
      return result;
    }
    if (form.closed) {
      return {
        title: '问卷已关闭',
        output: `问卷已关闭：${form.closed}`,
        metadata: { action: 'route_form', op: 'wait', ok: false, closed: form.closed },
      };
    }
    const timeoutSec = Math.min(args.timeout_sec ?? DEFAULT_TIMEOUT_SEC, MAX_TIMEOUT_SEC);
    return new Promise((resolve) => {
      let settled = false;
      const cleanup = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        const idx = form.waiters.indexOf(onSubmit);
        if (idx >= 0) form.waiters.splice(idx, 1);
      };
      const finish = (res: { title: string; output: string; metadata: Record<string, unknown> }) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(res);
      };
      const onSubmit = (sub: Submission | { closed: string }) => {
        if ('closed' in sub) {
          finish({
            title: '问卷已关闭',
            output: `问卷已关闭：${sub.closed}`,
            metadata: { action: 'route_form', op: 'wait', ok: false, closed: sub.closed },
          });
        } else {
          if (ACTIVE.get(key) === form) ACTIVE.delete(key);
          finish(buildRouteResult(sub, form.url));
        }
      };
      const onAbort = () => {
        finish({
          title: '问卷等待已取消',
          output: '等待已取消。',
          metadata: { action: 'route_form', op: 'wait', ok: false, cancelled: true },
        });
      };
      const timer = setTimeout(() => {
        finish({
          title: '问卷超时',
          output: `等待超时（${timeoutSec}s）。用户可继续在浏览器填写，再次调用 route_form(op="wait")。`,
          metadata: { action: 'route_form', op: 'wait', ok: false, timeout: true },
        });
      }, timeoutSec * 1000);
      timer.unref?.();
      if (signal?.aborted) {
        onAbort();
        return;
      }
      signal?.addEventListener('abort', onAbort, { once: true });
      form.waiters.push(onSubmit);
    });
  }

  // op === 'start'
  const existing = ACTIVE.get(key);
  if (existing) {
    if (existing.submission) {
      return {
        title: '问卷已提交',
        output: `用户已提交问卷，结果还在缓存中：\n  ${existing.url}\n\n直接调用 route_form(op="wait") 取回结果。`,
        metadata: {
          action: 'route_form',
          op: 'start',
          ok: true,
          reused: true,
          url: existing.url,
          submitted: true,
        },
      };
    }
    return {
      title: '问卷服务已在运行',
      output: `问卷服务已在运行，尚未提交：\n  ${existing.url}\n\n请让用户打开上面的 URL 填写；随后调用 route_form(op="wait", timeout_sec=900) 等待提交。`,
      metadata: {
        action: 'route_form',
        op: 'start',
        ok: true,
        reused: true,
        url: existing.url,
        submitted: false,
      },
    };
  }

  const assetsDir = resolveIntakeFormAssetsDir();
  const schemaPath = path.join(assetsDir, 'route-form.schema.json');
  if (!fs.existsSync(schemaPath)) {
    throw new Error(`route_form: 问卷模板缺失: ${schemaPath}`);
  }
  const schema = JSON.parse(fs.readFileSync(schemaPath, 'utf8'));

  const token = crypto.randomBytes(16).toString('hex');
  const host = args.host ?? '127.0.0.1';
  const timeoutSec = Math.min(args.timeout_sec ?? DEFAULT_TIMEOUT_SEC, MAX_TIMEOUT_SEC);
  const startsAt = Date.now();
  const expiresAt = startsAt + timeoutSec * 1000;
  const defaults = args.defaults && typeof args.defaults === 'object' ? args.defaults : {};

  const started = await startServer(host, args.port, location, assetsDir, schema, token, expiresAt, defaults);
  const url = `http://${host === '0.0.0.0' ? '127.0.0.1' : host}:${started.port}/route-form.html?token=${token}`;

  const form: ActiveForm = {
    url,
    port: started.port,
    token,
    server: started.server,
    startedAt: startsAt,
    expiresAt,
    timer: setTimeout(() => {
      form.closed = 'timeout';
      started.server.close();
      ACTIVE.delete(key);
      for (const w of form.waiters) w({ closed: 'timeout' });
    }, timeoutSec * 1000),
    closed: null,
    submission: null,
    waiters: [],
  };
  form.timer.unref?.();
  ACTIVE.set(key, form);

  const opened =
    args.open_browser === false
      ? { attempted: false, reason: 'open_browser=false' }
      : openBrowser(url);
  const openHint = opened.attempted
    ? `已尝试自动打开浏览器（${opened.via}）；若窗口没有自动弹出，请手动打开上面的 URL。`
    : `未能自动打开浏览器（${opened.reason}），请手动打开上面的 URL。`;

  return {
    title: '路由问卷已启动',
    output:
      `问卷已启动：\n\n  ${url}\n\n${openHint}\n\n` +
      `用户提交后，调用 route_form(op="wait", timeout_sec=${timeoutSec}) 取回路由结果。`,
    metadata: { action: 'route_form', op: 'start', ok: true, url, port: started.port, browser: opened },
  };
}

function buildRouteResult(sub: Submission, url: string) {
  const answers = sub.answers;
  const deviceType = answers.device_type;
  const kernelReq = answers.kernel_requirement;

  let routeTarget = '';
  let routeDesc = '';

  if (deviceType === 'L0_module') {
    routeTarget = '方案 1：L0 芯片适配';
    routeDesc = 'skill: oh-chipadapt-l0 (入口命令 /chipadapt)';
  } else if (deviceType === 'L1_screen_small') {
    if (kernelReq === 'keep_rtos') {
      routeTarget = '方案 2：L1 RTOS 适配';
      routeDesc = '保留原厂 RTOS 方案（不切内核）';
    } else if (kernelReq === 'switch_liteos') {
      routeTarget = '方案 3：L1 LiteOS 驱动迁移（23 步 drvport 流水线）';
      routeDesc = '入口命令 /hm2b-run <平台> <厂商源码> <目标 LiteOS 源码>（skill: driver-migration / oh-role-drvport-architect）';
    } else {
      routeTarget = '暂不支持';
      routeDesc = '当前方案不覆盖此组合';
    }
  } else {
    routeTarget = '暂不支持';
    routeDesc = 'L1 复杂设备 / L2 复杂设备当前暂不支持';
  }

  const yaml = [
    `device_type: ${deviceType}`,
    `kernel_requirement: ${kernelReq}`,
    `chip_model: ${answers.chip_model || ''}`,
    `baseline_code: ${answers.baseline_code || ''}`,
    `route_target: "${routeTarget}"`,
    `route_entry: "${routeDesc}"`,
    `notes: ${answers.notes || ''}`,
  ].join('\n');

  return {
    title: `路由决策完成：${routeTarget}`,
    output:
      `用户已提交路由问卷。\n\n` +
      `**路由结果**：\n- 设备类型：${deviceType}\n- 内核要求：${kernelReq}\n- 路由目标：${routeTarget}\n- 入口指引：${routeDesc}\n\n` +
      `**YAML**：\n\`\`\`yaml\n${yaml}\n\`\`\``,
    metadata: {
      action: 'route_form',
      op: 'wait',
      ok: true,
      submitted: true,
      url,
      answers,
      route_target: routeTarget,
      route_entry: routeDesc,
      yaml,
    },
  };
}

async function startServer(
  host: string,
  port: number | undefined,
  location: string,
  assetsDir: string,
  schema: Record<string, unknown>,
  token: string,
  expiresAt: number,
  defaults: Record<string, unknown>,
) {
  return new Promise<{ server: http.Server; port: number }>((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const reqUrl = new URL(req.url ?? '/', `http://${req.headers.host}`);
      const pathname = reqUrl.pathname;

      if (pathname === '/route-form.html' || pathname === '/intake-form.html') {
        const htmlPath = path.join(assetsDir, 'intake-form.html');
        if (!fs.existsSync(htmlPath)) {
          res.writeHead(404);
          res.end('Not found');
          return;
        }
        let html = fs.readFileSync(htmlPath, 'utf8');
        const cfg: Record<string, unknown> = {
          submitUrl: `/submit?token=${token}`,
          defaults,
          sources: {},
          detected: {},
          expiresAt,
          schema,
        };
        const injected = JSON.stringify(cfg).replace(/</g, '\\u003c');
        html = html.replace('/*__INTAKE_CONFIG__*/{}', injected);
        html = html.replace(/intake-form\.schema\.json/g, 'route-form.schema.json');
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(html);
        return;
      }

      if (pathname === '/route-form.schema.json' || pathname === '/intake-form.schema.json') {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(schema));
        return;
      }

      if (pathname === '/intake-form.css') {
        const cssPath = path.join(assetsDir, 'intake-form.css');
        if (fs.existsSync(cssPath)) {
          res.writeHead(200, { 'Content-Type': 'text/css; charset=utf-8' });
          res.end(fs.readFileSync(cssPath));
        } else {
          res.writeHead(404);
          res.end();
        }
        return;
      }

      if (pathname === '/intake-form.js') {
        const jsPath = path.join(assetsDir, 'intake-form.js');
        if (fs.existsSync(jsPath)) {
          res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' });
          res.end(fs.readFileSync(jsPath));
        } else {
          res.writeHead(404);
          res.end();
        }
        return;
      }

      if (pathname === '/submit' && req.method === 'POST') {
        const given = reqUrl.searchParams.get('token') || '';
        const authOk =
          given.length === token.length &&
          crypto.timingSafeEqual(Buffer.from(given), Buffer.from(token));
        if (!authOk) {
          res.writeHead(403, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, errors: ['无效的访问令牌（token）——请使用工具返回的完整 URL'] }));
          return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        let tooLarge = false;
        req.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > 512 * 1024) {
            tooLarge = true;
            res.writeHead(413, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: false, errors: ['提交内容过大（>512KB）'] }));
            req.destroy();
            return;
          }
          chunks.push(chunk);
        });
        req.on('end', () => {
          if (tooLarge) return;
          let parsed: Record<string, unknown>;
          try {
            parsed = JSON.parse(Buffer.concat(chunks).toString('utf-8')) as Record<string, unknown>;
          } catch {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: false, errors: ['请求体不是合法 JSON'] }));
            return;
          }
          const raw =
            parsed && typeof parsed.answers === 'object' && parsed.answers !== null
              ? (parsed.answers as Record<string, unknown>)
              : parsed;
          if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: false, errors: ['answers 必须是对象'] }));
            return;
          }
          const answers: Record<string, string> = {};
          for (const [k, v] of Object.entries(raw)) {
            if (v === null || v === undefined) continue;
            answers[k] = typeof v === 'string' ? v : String(v);
          }
          const requiredKeys: string[] = [];
          const groups = Array.isArray(schema.groups) ? (schema.groups as Array<Record<string, unknown>>) : [];
          for (const g of groups) {
            const fields = Array.isArray(g.fields) ? (g.fields as Array<Record<string, unknown>>) : [];
            for (const f of fields) {
              if (f.required === true) requiredKeys.push(String(f.key));
            }
          }
          const missing = requiredKeys.filter((k) => !answers[k] || !answers[k].trim());
          if (missing.length > 0) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: false, errors: [`缺少必填项: ${missing.join(', ')}`] }));
            return;
          }
          const form = ACTIVE.get(location);
          if (!form || form.closed) {
            res.writeHead(409, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: false, errors: ['问卷已关闭或已过期，请重新调用 route_form(op="start")'] }));
            return;
          }
          form.submission = { answers, at: Date.now() };
          form.closed = 'submitted';
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true }));
          setImmediate(() => {
            clearTimeout(form.timer);
            try {
              form.server.close();
            } catch {
              /* ignore */
            }
            for (const w of form.waiters.splice(0)) w(form.submission!);
          });
        });
        req.on('error', () => {
          if (!res.headersSent) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: false, errors: ['读取请求体失败'] }));
          }
        });
        return;
      }

      res.writeHead(404);
      res.end('Not found');
    });

    server.listen(port ?? 0, host, () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        reject(new Error('failed to get port'));
        return;
      }
      resolve({ server, port: addr.port });
    });

    server.on('error', (e) => reject(e));
  });
}

type OpenResult = { attempted: boolean; via?: string; reason?: string };

function isWSL(): boolean {
  try {
    return /microsoft/i.test(fs.readFileSync('/proc/version', 'utf8'));
  } catch {
    return false;
  }
}

function findInPath(name: string): string | null {
  const raw = process.env.PATH || '';
  for (const dir of raw.split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, name);
    try {
      const st = fs.statSync(candidate);
      if (!st.isFile()) continue;
      fs.accessSync(candidate, fs.constants.X_OK);
      return candidate;
    } catch {
      /* continue */
    }
  }
  return null;
}

function openBrowser(url: string): OpenResult {
  const plan: Array<{ exe: string; argv: string[]; label: string }> = [];

  if (process.platform === 'darwin') {
    plan.push({ exe: 'open', argv: [url], label: 'open' });
  } else if (process.platform === 'win32') {
    const comspec = process.env.ComSpec || 'cmd.exe';
    plan.push({ exe: comspec, argv: ['/c', 'start', '', url], label: 'start' });
  } else if (isWSL()) {
    plan.push({ exe: 'wslview', argv: [url], label: 'wslview' });
    plan.push({ exe: 'cmd.exe', argv: ['/c', 'start', '', url], label: 'cmd.exe start' });
  } else {
    if (!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
      return { attempted: false, reason: '当前没有图形会话（DISPLAY/WAYLAND_DISPLAY 未设置）' };
    }
    plan.push({ exe: 'xdg-open', argv: [url], label: 'xdg-open' });
    plan.push({ exe: 'gio', argv: ['open', url], label: 'gio open' });
    plan.push({ exe: 'sensible-browser', argv: [url], label: 'sensible-browser' });
    plan.push({ exe: 'x-www-browser', argv: [url], label: 'x-www-browser' });
  }

  for (const p of plan) {
    const resolved = p.exe.includes(path.sep) ? (fs.existsSync(p.exe) ? p.exe : null) : findInPath(p.exe);
    if (!resolved) continue;
    try {
      const child = spawn(resolved, p.argv, { detached: true, stdio: 'ignore', windowsHide: true });
      child.on('error', () => {
        /* ignore */
      });
      child.unref();
      return { attempted: true, via: p.label };
    } catch {
      /* continue */
    }
  }
  return { attempted: false, reason: '未找到可用的浏览器启动器（xdg-open/gio/sensible-browser 等）' };
}
