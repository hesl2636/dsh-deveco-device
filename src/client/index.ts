/**
 * Browser / Electron Desktop Client entry (`exports["./client"]` → `lib/client.js`).
 *
 * Registers the native DSH Right Sidebar tab (`kind: 'drvport'`) using official
 * `@deepseek-ai/dsh-client-ui-sidebar-right` + `@deepseek-ai/dsh-client-ui-slots`
 * APIs, mounts the `devecoPanel` Typert RPC namespace over Electron IPC / WebSocket,
 * unwraps DSH `RemoteResult<T>` (`{ ok: true, value } | { ok: false, error }`),
 * and accesses `remote.devecoPanel` via `ctx.inject(['remote.devecoPanel'])`.
 */
import * as React from 'react';
import { DEVECO_TYPERT_REMOTE_CONTRIBUTION } from '../panel/typert-schema.js';
import type {
  DashboardSnapshot,
  PanelActionRequest,
  PanelActionResponse,
  PanelWatchFrame,
  ParallelControlRequest,
  ParallelControlResponse,
} from '../panel/types.js';
import { createDrvportPanelComponent, type PanelClientApi } from './panel-ui.js';
import {
  CommandFeedbackStore,
  createCommandFeedbackDockComponent,
  createDevecoCommandCardComponent,
  DEVECO_COMMAND_NAMES,
} from './command-feedback.js';

export const TAB_ID = 'dsh-deveco-device';
export const TAB_KIND = 'drvport';

export const inject = ['slots', 'sidebarRightTabs', 'sidebarRight', 'remote'];

type RemoteResultEnvelope<T> =
  | { ok: true; value: T }
  | { ok: false; error?: { code?: string; message?: string } };

interface RemoteDevecoPanel {
  getSnapshot(
    sessionId: string,
    forceRefresh?: boolean,
  ): Promise<RemoteResultEnvelope<DashboardSnapshot> | DashboardSnapshot>;
  setWslBinding(
    sessionId: string,
    distro: string,
    linuxWorkdir: string,
  ): Promise<
    | RemoteResultEnvelope<{ ok: boolean; error?: string; binding?: { distro: string; linuxWorkdir: string } }>
    | { ok: boolean; error?: string; binding?: { distro: string; linuxWorkdir: string } }
  >;
  runEnvCheck(sessionId: string, platform?: string): Promise<RemoteResultEnvelope<unknown> | unknown>;
  installPack(
    sessionId: string,
    force?: boolean,
  ): Promise<
    | RemoteResultEnvelope<{ ok: boolean; message?: string; files?: number }>
    | { ok: boolean; message?: string; files?: number }
  >;
  dispatchAction(
    sessionId: string,
    action: PanelActionRequest,
  ): Promise<RemoteResultEnvelope<PanelActionResponse> | PanelActionResponse>;
  controlParallel(
    sessionId: string,
    request: ParallelControlRequest,
  ): Promise<RemoteResultEnvelope<ParallelControlResponse> | ParallelControlResponse>;
  watch(sessionId: string, signal: AbortSignal): AsyncIterable<PanelWatchFrame>;
}

/**
 * Unwrap DSH Typert Gateway's `RemoteResult<T>` envelope (`{ ok: true, value }` / `{ ok: false, error }`).
 * Note: business results that themselves have `{ ok, ... }` WITHOUT `value`/`error` are returned as-is.
 */
function unwrapRemoteResult<T>(raw: RemoteResultEnvelope<T> | T): T {
  if (raw && typeof raw === 'object' && 'ok' in (raw as Record<string, unknown>)) {
    const obj = raw as Record<string, unknown>;
    if (obj.ok === true && 'value' in obj && Object.keys(obj).length === 2) {
      return obj.value as T;
    }
    if (obj.ok === false && 'error' in obj && obj.error && typeof obj.error === 'object') {
      const err = obj.error as { code?: unknown; message?: unknown };
      const msg = typeof err.message === 'string' ? err.message : String(err.code ?? 'Remote call failed');
      throw new Error(msg);
    }
  }
  return raw as T;
}

export function apply(ctx: any): void {
  const refreshListeners = new Map<string, Set<() => void>>();
  let liveNamespace: RemoteDevecoPanel | undefined;
  let readyWaiters: Array<(ns: RemoteDevecoPanel) => void> = [];
  let globalWatchController: AbortController | null = null;

  const notifyLocalRefresh = (sessionId: string) => {
    for (const [key, set] of refreshListeners) {
      if (!sessionId || !key || key === sessionId) {
        for (const fn of set) {
          try {
            fn();
          } catch {
            // ignore UI listener error
          }
        }
      }
    }
  };

  const ensureGlobalWatch = () => {
    if (globalWatchController) return;
    if (!liveNamespace || !ctx?.remote || typeof ctx.remote.$stream !== 'function') return;

    const controller = new AbortController();
    globalWatchController = controller;

    void (async () => {
      try {
        const stream = ctx.remote.$stream({
          name: 'deveco-panel:global',
          open: (signal: AbortSignal) => {
            if (!liveNamespace) {
              throw new Error('devecoPanel namespace unavailable');
            }
            return liveNamespace.watch('', signal);
          },
          ended: () => new Error('deveco-panel watch stream ended'),
        });
        const onAbort = () => {
          void stream.dispose?.();
        };
        controller.signal.addEventListener('abort', onAbort, { once: true });
        try {
          for await (const item of stream) {
            if (controller.signal.aborted) break;
            const frame = item?.value as PanelWatchFrame | undefined;
            if (!frame) continue;
            if (frame.kind === 'ready') {
              item.accept?.();
            } else if (frame.kind === 'open-panel') {
              item.accept?.();
              try {
                ctx.sidebarRight?.openTab?.(TAB_KIND, { revealIfOpened: true });
              } catch {
                // ignore if no mounted session yet
              }
              notifyLocalRefresh(frame.sessionId);
            } else if (frame.kind === 'refresh') {
              item.accept?.();
              notifyLocalRefresh(frame.sessionId);
            } else if (frame.kind === 'command-result') {
              item.accept?.();
              commandFeedbackStore.record(frame.sessionId, frame.commandName, {
                kind: frame.resultKind,
                text: frame.text,
              });
            }
          }
        } finally {
          controller.signal.removeEventListener('abort', onAbort);
          await stream.dispose?.();
        }
      } catch {
        // terminates quietly on teardown
      } finally {
        if (globalWatchController === controller) {
          globalWatchController = null;
        }
      }
    })();
  };

  // 1. Mount our Typert RPC namespace (`remote.devecoPanel`) over Electron IPC / Gateway
  let disposeMount: (() => void) | undefined;
  let disposed = false;
  if (ctx?.remote && typeof ctx.remote.$mount === 'function') {
    void Promise.resolve(ctx.remote.$mount(DEVECO_TYPERT_REMOTE_CONTRIBUTION))
      .then((d: unknown) => {
        if (typeof d === 'function') {
          if (disposed) {
            try { (d as () => void)(); } catch { /* ignore */ }
          } else {
            disposeMount = d as () => void;
          }
        }
      })
      .catch(() => {
        // ignore if remote mount unavailable during shutdown
      });
  }

  // 2. Bind `remote.devecoPanel` via Cordis `ctx.inject` (required by Cordis v4 service access rules)
  const bindNamespace = (ns: RemoteDevecoPanel | undefined) => {
    if (!ns) return;
    liveNamespace = ns;
    const waiters = readyWaiters.splice(0);
    for (const resolve of waiters) {
      resolve(ns);
    }
    ensureGlobalWatch();
    notifyLocalRefresh('');
  };

  if (typeof ctx?.inject === 'function') {
    ctx.inject(['remote.devecoPanel'], (scoped: any) => {
      const ns = scoped?.remote?.devecoPanel as RemoteDevecoPanel | undefined;
      bindNamespace(ns);
      scoped.effect?.(() => () => {
        if (liveNamespace === ns) {
          liveNamespace = undefined;
        }
      });
    });
  } else if (ctx?.remote?.devecoPanel) {
    bindNamespace(ctx.remote.devecoPanel as RemoteDevecoPanel);
  }

  const waitForNamespace = (timeoutMs = 8000): Promise<RemoteDevecoPanel> => {
    if (liveNamespace) return Promise.resolve(liveNamespace);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = readyWaiters.indexOf(onReady);
        if (idx >= 0) readyWaiters.splice(idx, 1);
        reject(new Error('devecoPanel 远端服务连接超时，请点击刷新重试。'));
      }, timeoutMs);
      const onReady = (ns: RemoteDevecoPanel) => {
        clearTimeout(timer);
        resolve(ns);
      };
      readyWaiters.push(onReady);
    });
  };

  const api: PanelClientApi = {
    getSnapshot: async (sessionId, forceRefresh) =>
      unwrapRemoteResult(await (await waitForNamespace()).getSnapshot(sessionId, forceRefresh)),
    setWslBinding: async (sessionId, distro, linuxWorkdir) =>
      unwrapRemoteResult(await (await waitForNamespace()).setWslBinding(sessionId, distro, linuxWorkdir)),
    runEnvCheck: async (sessionId, platform) =>
      unwrapRemoteResult(await (await waitForNamespace()).runEnvCheck(sessionId, platform)),
    installPack: async (sessionId, force) =>
      unwrapRemoteResult(await (await waitForNamespace()).installPack(sessionId, force)),
    dispatchAction: async (sessionId, action) =>
      unwrapRemoteResult(await (await waitForNamespace()).dispatchAction(sessionId, action)),
    controlParallel: async (sessionId, request) =>
      unwrapRemoteResult(await (await waitForNamespace()).controlParallel(sessionId, request)),
    getFallbackSessionId: () => {
      try {
        const mounted = ctx?.sidebarRight?.mounted?.getSnapshot?.();
        return typeof mounted === 'string' ? mounted : '';
      } catch {
        return '';
      }
    },
    subscribeRefresh(sessionId, onRefresh) {
      const key = sessionId || '';
      let set = refreshListeners.get(key);
      if (!set) {
        set = new Set();
        refreshListeners.set(key, set);
      }
      set.add(onRefresh);
      return () => {
        set?.delete(onRefresh);
        if (set && set.size === 0) {
          refreshListeners.delete(key);
        }
      };
    },
  };

  const PanelBody = createDrvportPanelComponent(React as any, api);
  const commandFeedbackStore = new CommandFeedbackStore();
  const CommandFeedbackDock = createCommandFeedbackDockComponent(
    React as any,
    commandFeedbackStore,
    () => {
      try {
        ctx?.sidebarRight?.openTab?.(TAB_KIND, { revealIfOpened: true });
      } catch {
        // ignore if sidebarRight unavailable
      }
    },
  );
  const DevecoCommandCard = createDevecoCommandCardComponent(React as any);

  // 2b. Listen for Host command completions so blank (new) sessions immediately show output
  ctx.effect?.(() => {
    if (typeof ctx?.on !== 'function') return () => {};
    const disposeExec = ctx.on('command/executed', (sessionId: string, name: string, result: any) => {
      commandFeedbackStore.record(String(sessionId ?? ''), String(name ?? ''), result);
    });
    return () => {
      try {
        disposeExec?.();
      } catch {
        // ignore
      }
    };
  }, 'dsh-deveco-device: command feedback listener');

  // 3. Register official DSH Right Sidebar tab type (visible in Right Sidebar guide alongside Files/Terminal/Browser)
  ctx.effect?.(() => {
    const disposeTab = ctx.sidebarRightTabs.register({
      id: TAB_ID,
      kind: TAB_KIND,
      priority: 'extension',
      keepMounted: true,
      title: () => '驱动迁移',
      guide: [
        {
          id: 'drvport',
          order: 60,
          title: () => '驱动迁移控制台',
          description: () => '23 步 drvport 流水线、WSL 桥接与宿主机串口状态',
        },
      ],
    });
    return () => {
      disposed = true;
      disposeTab?.();
      try {
        disposeMount?.();
      } catch {
        // ignore
      }
      disposeMount = undefined;
      globalWatchController?.abort();
      globalWatchController = null;
    };
  }, 'dsh-deveco-device: sidebar right tab type');

  // 4. Register Right Sidebar tab body slot (inject `sessionId` per DSH slot contract)
  ctx.effect?.(() => {
    const registerBody = () =>
      ctx.slots.register(
        {
          name: 'sidebar.right.pane.tab',
          key: TAB_ID,
          inject: (sessionId: string) => ({ sessionId: typeof sessionId === 'string' ? sessionId : '' }),
        },
        PanelBody,
      );
    if (typeof ctx.slots.inject === 'function') {
      return ctx.slots.inject('sidebar.right.pane.tab', registerBody);
    }
    return registerBody();
  }, 'dsh-deveco-device: sidebar right tab body');

  // 5. Register blank-session command feedback dock above the composer (`conversation.input.dock`)
  //    Note: `conversation.input.dock` is a `list` slot in DSH and strictly requires `options.id`.
  ctx.effect?.(() => {
    if (!ctx?.slots || typeof ctx.slots.register !== 'function') return () => {};
    const registerDock = () =>
      ctx.slots.register(
        {
          name: 'conversation.input.dock',
          id: 'deveco-command-feedback',
          order: 40,
          inject: (sessionId: string) => ({ sessionId: typeof sessionId === 'string' ? sessionId : '' }),
        },
        CommandFeedbackDock,
      );
    if (typeof ctx.slots.inject === 'function') {
      return ctx.slots.inject('conversation.input.dock', registerDock);
    }
    return registerDock();
  }, 'dsh-deveco-device: blank-session command feedback dock');

  // 6. Register expanded-by-default command output cards for all 16 plugin slash commands
  ctx.effect?.(() => {
    if (!ctx?.slots || typeof ctx.slots.register !== 'function') return () => {};
    const registerCards = () => {
      const disposers: Array<() => void> = [];
      for (const cmdName of DEVECO_COMMAND_NAMES) {
        try {
          const d = ctx.slots.register(
            {
              name: 'conversation.chat.commandview',
              key: cmdName,
            },
            DevecoCommandCard,
          );
          if (typeof d === 'function') disposers.push(d);
        } catch {
          // ignore if another plugin claimed the key
        }
      }
      return () => {
        for (const d of disposers.splice(0).reverse()) {
          try {
            d();
          } catch {
            // ignore
          }
        }
      };
    };
    if (typeof ctx.slots.inject === 'function') {
      return ctx.slots.inject('conversation.chat.commandview', registerCards);
    }
    return registerCards();
  }, 'dsh-deveco-device: expanded slash command cards');
}
