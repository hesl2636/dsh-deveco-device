/**
 * Host-side `devecoPanel` Cordis service + Typert RPC registration + on-demand
 * loopback fallback HTTP dashboard (for TUI / headless environments).
 */
import crypto from 'node:crypto';
import http from 'node:http';
import type { Context } from '@deepseek-ai/cordis';
import type { CommandRuntime } from '@deepseek-ai/dsh-commands';
import { readService } from '../dsh/tool-adapter.js';
import { drvportParallelManager } from '../drvport/parallel.js';
import { installDrvportPackInTarget, probeWslEnvironment, type WslEnvironmentReport } from '../wsl/bridge.js';
import { resolveDrvportTarget, saveWslBinding } from '../wsl/target.js';
import { collectDashboardSnapshot, resolveAgentWorkspace } from './snapshot.js';
import { DEVECO_TYPERT_HOST_CONTRIBUTION } from './typert-schema.js';
import type {
  DashboardSnapshot,
  PanelActionRequest,
  PanelActionResponse,
  PanelWatchFrame,
  ParallelControlRequest,
  ParallelControlResponse,
} from './types.js';

interface StreamSubscriber {
  sessionId: string;
  push: (frame: PanelWatchFrame) => void;
  close: () => void;
}

function buildSlashCommand(action: PanelActionRequest): string | null {
  if (action.kind === 'hm2b-run') {
    const parts: string[] = ['/hm2b-run'];
    const reuse = action.reuseBaseline?.trim();
    if (reuse) {
      parts.push('--reuse-baseline', reuse);
    } else {
      const plat = action.platform?.trim() || 'd21x';
      const vendor = action.vendorSource?.trim();
      const target = action.targetSource?.trim();
      if (!vendor || !target) return null;
      parts.push(
        plat,
        /\s/.test(vendor) ? `"${vendor}"` : vendor,
        /\s/.test(target) ? `"${target}"` : target,
      );
    }
    if (action.drivers?.trim()) {
      parts.push('--drivers', action.drivers.trim());
    }
    if (action.allowLocalGates) {
      parts.push('--allow-local-gates');
    }
    if (action.newRun) {
      parts.push('--new');
    }
    return parts.join(' ');
  }

  if (action.kind === 'hm2b-pause') {
    const parts = ['/hm2b-pause'];
    if (action.waitForUser) parts.push('--wait-for-user');
    if (action.reasonCode?.trim()) parts.push('--reason-code', action.reasonCode.trim());
    if (action.note?.trim()) parts.push('--note', `"${action.note.trim().replace(/"/g, '\\"')}"`);
    return parts.join(' ');
  }

  if (action.kind === 'hm2b-resume') {
    return action.retry ? '/hm2b-resume --retry' : '/hm2b-resume';
  }

  if (action.kind === 'hm2b-cancel') {
    return action.confirmed ? '/hm2b-cancel' : null;
  }

  return null;
}

export class DevecoPanelService {
  /** Visible Typert Gateway binding checked by `@deepseek-ai/dsh-api-gateway` validateBinding(). */
  readonly typertRemote: {
    readonly service: DevecoPanelService;
    readonly serviceKey: string;
    readonly namespace: string;
  };
  private readonly subscribers = new Set<StreamSubscriber>();
  private readonly envCache = new Map<string, { checkedAt: string; report: WslEnvironmentReport }>();
  private readonly inFlightSnapshots = new Map<string, Promise<DashboardSnapshot>>();
  private readonly refreshDebounceTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly unsubParallel: () => void;
  private fallbackServer: { server: http.Server; url: string; token: string } | null = null;

  constructor(private readonly ctx: Context) {
    this.typertRemote = Object.freeze({
      service: this,
      serviceKey: 'devecoPanel',
      namespace: 'devecoPanel',
    });
    this.unsubParallel = drvportParallelManager.onChange((sessionId, reason) => {
      if (
        reason.startsWith('worker-activity:') ||
        reason.startsWith('worker-write:') ||
        reason.startsWith('worker-write-failed:') ||
        reason.startsWith('worker-guard-denied:')
      ) {
        this.scheduleDebouncedRefresh(sessionId, reason, 1_500);
      } else {
        this.notifyRefresh(sessionId, reason);
      }
    });
  }

  private scheduleDebouncedRefresh(sessionId: string, reason: string, delayMs: number): void {
    const key = sessionId || '__global__';
    if (this.refreshDebounceTimers.has(key)) return;
    const timer = setTimeout(() => {
      this.refreshDebounceTimers.delete(key);
      this.notifyRefresh(sessionId, reason);
    }, delayMs);
    timer.unref?.();
    this.refreshDebounceTimers.set(key, timer);
  }

  async getSnapshot(sessionId: string, forceRefresh?: boolean): Promise<DashboardSnapshot> {
    const key = `${sessionId || '__default__'}::${forceRefresh ? '1' : '0'}`;
    const existing = this.inFlightSnapshots.get(key);
    if (existing) return existing;
    const { workspaceDir } = resolveAgentWorkspace(this.ctx, sessionId);
    const cached = this.envCache.get(workspaceDir);
    const promise = collectDashboardSnapshot(this.ctx, sessionId, cached, {
      forceRefresh: forceRefresh === true,
    }).finally(() => {
      if (this.inFlightSnapshots.get(key) === promise) {
        this.inFlightSnapshots.delete(key);
      }
    });
    this.inFlightSnapshots.set(key, promise);
    return promise;
  }

  async setWslBinding(
    sessionId: string,
    distro: string,
    linuxWorkdir: string,
  ): Promise<{ ok: boolean; error?: string; binding?: { distro: string; linuxWorkdir: string } }> {
    const d = distro?.trim();
    const w = linuxWorkdir?.trim();
    if (!d || !w) {
      return { ok: false, error: '请填写 WSL 发行版和 Linux 工作目录。' };
    }
    const { workspaceDir } = resolveAgentWorkspace(this.ctx, sessionId);
    const saved = saveWslBinding(workspaceDir, d, w);
    this.envCache.delete(workspaceDir);
    this.notifyRefresh(sessionId, 'wsl-binding-updated');
    return { ok: true, binding: { distro: saved.distro, linuxWorkdir: saved.linuxWorkdir } };
  }

  async runEnvCheck(sessionId: string, platform?: string): Promise<WslEnvironmentReport> {
    const { workspaceDir } = resolveAgentWorkspace(this.ctx, sessionId);
    const target = resolveDrvportTarget(workspaceDir);
    const report = await probeWslEnvironment(target, {
      runPlatformCheck: true,
      platform: platform?.trim() || 'd21x',
    });
    this.envCache.set(workspaceDir, { checkedAt: new Date().toISOString(), report });
    this.notifyRefresh(sessionId, 'env-checked');
    return report;
  }

  async installPack(sessionId: string, force?: boolean) {
    const { workspaceDir } = resolveAgentWorkspace(this.ctx, sessionId);
    const target = resolveDrvportTarget(workspaceDir);
    const result = await installDrvportPackInTarget(target, { force: force === true });
    this.envCache.delete(workspaceDir);
    this.notifyRefresh(sessionId, 'pack-installed');
    return result;
  }

  async dispatchAction(sessionId: string, action: PanelActionRequest): Promise<PanelActionResponse> {
    if (action.kind === 'hm2b-cancel' && !action.confirmed) {
      return { ok: false, message: '取消 run 需要二次确认。' };
    }
    const commandLine = buildSlashCommand(action);
    if (!commandLine) {
      return { ok: false, message: '参数不完整：请提供平台、厂商源码与目标 LiteOS 源码（或 --reuse-baseline）。' };
    }

    const { agent } = resolveAgentWorkspace(this.ctx, sessionId);
    const commands = readService<CommandRuntime>(this.ctx, 'commands');
    if (!agent || !commands || typeof commands.execute !== 'function') {
      return {
        ok: false,
        message: '未找到活跃会话或命令运行时，请直接在聊天框执行以下指令。',
        commandLine,
      };
    }

    try {
      const exec = await commands.execute(agent, commandLine, [], new AbortController().signal);
      this.notifyRefresh(sessionId, action.kind);
      if (!exec) {
        return { ok: false, message: `命令未注册：${commandLine}`, commandLine };
      }
      if (exec.result.kind === 'error') {
        return { ok: false, message: exec.result.text || '执行失败', commandLine };
      }
      return {
        ok: true,
        message: exec.result.text || `已触发 ${commandLine}`,
        commandLine,
      };
    } catch (error) {
      return {
        ok: false,
        message: error instanceof Error ? error.message : String(error),
        commandLine,
      };
    }
  }

  async controlParallel(sessionId: string, request: ParallelControlRequest): Promise<ParallelControlResponse> {
    // The manager publishes accepted changes through onChange.
    return drvportParallelManager.handleControl(this.ctx, sessionId, request);
  }

  async *watch(sessionId: string, signal?: AbortSignal): AsyncIterable<PanelWatchFrame> {
    const queue: PanelWatchFrame[] = [{ kind: 'ready', sessionId }];
    let wake: (() => void) | null = null;
    let closed = false;

    const subscriber: StreamSubscriber = {
      sessionId,
      push(frame) {
        if (closed) return;
        queue.push(frame);
        if (wake) {
          const fn = wake;
          wake = null;
          fn();
        }
      },
      close() {
        closed = true;
        if (wake) {
          const fn = wake;
          wake = null;
          fn();
        }
      },
    };
    this.subscribers.add(subscriber);

    const onAbort = () => subscriber.close();
    signal?.addEventListener('abort', onAbort, { once: true });

    try {
      while (!closed && !signal?.aborted) {
        while (queue.length > 0) {
          yield queue.shift()!;
        }
        if (closed || signal?.aborted) break;
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
      }
    } finally {
      signal?.removeEventListener('abort', onAbort);
      this.subscribers.delete(subscriber);
    }
  }

  notifyOpenPanel(sessionId: string, reason: 'hm2b-run' | 'hm2b-ui'): { hasLiveSubscriber: boolean; fallbackUrl?: string } {
    let delivered = false;
    for (const sub of this.subscribers) {
      if (!sessionId || !sub.sessionId || sub.sessionId === sessionId) {
        sub.push({ kind: 'open-panel', sessionId: sessionId || sub.sessionId, reason });
        delivered = true;
      }
    }
    if (!delivered && reason === 'hm2b-ui') {
      const url = this.fallbackServer?.url;
      return { hasLiveSubscriber: false, fallbackUrl: url };
    }
    return { hasLiveSubscriber: delivered };
  }

  async notifyOpenPanelAsync(
    sessionId: string,
    reason: 'hm2b-run' | 'hm2b-ui',
  ): Promise<{ hasLiveSubscriber: boolean; fallbackUrl?: string }> {
    const res = this.notifyOpenPanel(sessionId, reason);
    if (!res.hasLiveSubscriber && reason === 'hm2b-ui' && !res.fallbackUrl) {
      const url = await this.ensureFallbackHttpServerAsync();
      return { hasLiveSubscriber: false, fallbackUrl: url ?? undefined };
    }
    return res;
  }

  notifyRefresh(sessionId: string, reason?: string): void {
    const key = sessionId || '__global__';
    const pending = this.refreshDebounceTimers.get(key);
    if (pending) {
      clearTimeout(pending);
      this.refreshDebounceTimers.delete(key);
    }
    for (const sub of this.subscribers) {
      if (!sessionId || !sub.sessionId || sub.sessionId === sessionId) {
        sub.push({ kind: 'refresh', sessionId: sessionId || sub.sessionId, reason });
      }
    }
  }

  notifyCommandResult(
    sessionId: string,
    commandName: string,
    result: { kind?: string; text?: string } | null | undefined,
  ): void {
    const resultKind: 'success' | 'error' = result?.kind === 'error' ? 'error' : 'success';
    const text = typeof result?.text === 'string' ? result.text.trim() : '';
    if (!text) return;
    for (const sub of this.subscribers) {
      if (!sessionId || !sub.sessionId || sub.sessionId === sessionId) {
        sub.push({
          kind: 'command-result',
          sessionId: sessionId || sub.sessionId,
          commandName,
          resultKind,
          text,
        });
      }
    }
  }

  /** On-demand loopback HTML dashboard fallback for TUI/headless users without DSH Desktop/Web GUI. */
  async ensureFallbackHttpServerAsync(): Promise<string | null> {
    if (this.fallbackServer) return this.fallbackServer.url;
    return new Promise((resolve) => {
      try {
        const token = crypto.randomBytes(12).toString('hex');
        const server = http.createServer(async (req, res) => {
          const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
          if (reqUrl.searchParams.get('token') !== token) {
            res.writeHead(403, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: false, error: 'invalid token' }));
            return;
          }
          if (reqUrl.pathname === '/api/snapshot') {
            try {
              const force = reqUrl.searchParams.get('refresh') === '1';
              const snap = await this.getSnapshot(reqUrl.searchParams.get('sessionId') ?? '', force);
              res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
              res.end(JSON.stringify(snap));
            } catch (err) {
              res.writeHead(500, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
            }
            return;
          }
          if (reqUrl.pathname === '/') {
            res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
            res.end(renderFallbackHtml(token));
            return;
          }
          res.writeHead(404);
          res.end('Not found');
        });
        const onError = () => {
          try { server.close(); } catch { /* ignore */ }
          resolve(null);
        };
        server.once('error', onError);
        server.listen(0, '127.0.0.1', () => {
          server.removeListener('error', onError);
          server.unref();
          const addr = server.address();
          if (!addr || typeof addr === 'string') {
            try { server.close(); } catch { /* ignore */ }
            resolve(null);
            return;
          }
          const url = `http://127.0.0.1:${addr.port}/?token=${token}`;
          this.fallbackServer = { server, url, token };
          resolve(url);
        });
      } catch {
        resolve(null);
      }
    });
  }

  /** @deprecated Prefer ensureFallbackHttpServerAsync(); returns URL immediately if already running. */
  ensureFallbackHttpServer(): string | null {
    return this.fallbackServer?.url ?? null;
  }

  dispose(): void {
    try {
      this.unsubParallel();
    } catch {
      // ignore
    }
    for (const timer of this.refreshDebounceTimers.values()) {
      clearTimeout(timer);
    }
    this.refreshDebounceTimers.clear();
    for (const sub of this.subscribers) {
      sub.close();
    }
    this.subscribers.clear();
    if (this.fallbackServer) {
      try {
        this.fallbackServer.server.close();
      } catch {
        // ignore
      }
      this.fallbackServer = null;
    }
  }
}

function renderFallbackHtml(token: string): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>DevEco Device · 23 步驱动迁移控制台</title>
<style>
  body { font-family: system-ui, -apple-system, sans-serif; background: #0f172a; color: #e2e8f0; margin: 0; padding: 20px; }
  .card { background: #1e293b; border: 1px solid #334155; border-radius: 10px; padding: 16px; margin-bottom: 14px; }
  h1 { font-size: 18px; margin: 0 0 12px; }
  h2 { font-size: 14px; color: #94a3b8; margin: 0 0 8px; }
  pre { background: #020617; padding: 12px; border-radius: 6px; overflow: auto; font-size: 12px; }
  button { background: #2563eb; color: #fff; border: 0; border-radius: 6px; padding: 6px 12px; cursor: pointer; }
</style>
</head>
<body>
  <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;">
    <h1>DevEco Device · 驱动迁移控制台（备用浏览器视图）</h1>
    <button onclick="load()">刷新</button>
  </div>
  <div id="root" class="card">加载中…</div>
  <script>
    async function load() {
      const r = await fetch('/api/snapshot?token=${token}');
      const data = await r.json();
      document.getElementById('root').innerHTML =
        '<h2>目标环境：' + (data.target.mode === 'wsl' ? ('WSL ' + data.target.distro + ' · ' + data.target.linuxWorkdir) : data.target.linuxWorkdir) + '</h2>' +
        '<p>Run: ' + (data.drvport.runId || '无活跃运行') + ' · 状态: ' + (data.drvport.runStatus || '-') + ' · 门禁: ' + data.drvport.gatesPassed + '/' + data.drvport.gatesTotal + '</p>' +
        '<p>串口: ' + (data.serial.ports.map(p => p.port).join(', ') || '未检测到') + '</p>' +
        '<pre>' + JSON.stringify(data, null, 2).replace(/</g, '&lt;') + '</pre>';
    }
    load();
    setInterval(load, 5000);
  </script>
</body>
</html>`;
}

/**
 * Mount `DevecoPanelService` on `ctx` (`ctx.devecoPanel`) and register its Typert RPC
 * manifest into `ctx.typert` when available (Electron Desktop + `dsh web`).
 */
export function registerDevecoPanelHost(ctx: Context): {
  service: DevecoPanelService;
  dispose: () => void;
} {
  const service = new DevecoPanelService(ctx);
  const disposers: Array<() => void> = [];

  try {
    const anyCtx = ctx as unknown as {
      provide?: (name: string) => void;
      set?: (name: string, value: unknown) => void;
      inject?: (deps: string[], cb: (child: Context) => void) => void;
    };
    anyCtx.provide?.('devecoPanel');
    anyCtx.set?.('devecoPanel', service);

    // Register Typert Host manifest whenever `ctx.typert` is present in DSH runtime
    if (typeof anyCtx.inject === 'function') {
      anyCtx.inject(['typert'], (child) => {
        const typert = (child as unknown as { typert?: { register?: (c: unknown) => () => void } }).typert;
        if (typert && typeof typert.register === 'function') {
          try {
            const disposeTypert = typert.register(DEVECO_TYPERT_HOST_CONTRIBUTION);
            if (typeof disposeTypert === 'function') {
              const childAny = child as unknown as { effect?: (cb: () => () => void) => void };
              if (typeof childAny.effect === 'function') {
                childAny.effect(() => disposeTypert);
              } else {
                disposers.push(disposeTypert);
              }
            }
          } catch (error) {
            ctx.logger?.warn?.(
              'dsh-deveco-device: failed to register typert host service (%s)',
              error instanceof Error ? error.message : String(error),
            );
          }
        }
      });
    }
  } catch (error) {
    ctx.logger?.warn?.(
      'dsh-deveco-device: failed to mount devecoPanel service (%s)',
      error instanceof Error ? error.message : String(error),
    );
  }

  return {
    service,
    dispose() {
      service.dispose();
      for (const d of disposers.splice(0).reverse()) {
        try {
          d();
        } catch {
          // ignore
        }
      }
    },
  };
}
