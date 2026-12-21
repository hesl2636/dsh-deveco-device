/**
 * Rich slash-command feedback UI for `dsh-deveco-device` inside DSH Desktop / Web:
 *
 * 1. `conversation.input.dock` (`CommandFeedbackDock`):
 *    In DSH 0.3, a brand-new conversation stays in `session.blank === true` until
 *    a model turn starts (`chatViewDefinition.isActive` ignores `command` nodes),
 *    so zero-LLM commands (`/hm2b-wsl`, `/hm2b-status`, `/hm2b-parallel`, `/hm2b-ui`,
 *    `/oh-status`) otherwise render NOTHING on the blank landing screen.
 *    Listening to `command/executed` and rendering this dismissible dock card right
 *    above the composer makes every slash command give immediate, full-text feedback
 *    even on a fresh session — and automatically hides once `session.blank` becomes false.
 *
 * 2. `conversation.chat.commandview` (`DevecoCommandCard`):
 *    Inside active conversations, replaces DSH's collapsed single-line `GenericCommandCard`
 *    with an expanded-by-default formatted card for all 16 plugin slash commands.
 */

export const DEVECO_COMMAND_NAMES = new Set<string>([
  'hm2b-run',
  'hm2b-status',
  'hm2b-pause',
  'hm2b-resume',
  'hm2b-cancel',
  'hm2b-wsl',
  'hm2b-parallel',
  'hm2b-ui',
  'chipadapt',
  'oh-review',
  'oh-debug',
  'oh-feedback',
  'oh-keil',
  'oh-status',
  'code-review',
  'debug',
]);

export interface CommandReceipt {
  id: number;
  sessionId: string;
  commandName: string;
  kind: 'success' | 'error';
  text: string;
  timestamp: number;
}

type Listener = () => void;

export class CommandFeedbackStore {
  private seq = 0;
  private readonly bySession = new Map<string, CommandReceipt>();
  private readonly listeners = new Set<Listener>();

  record(
    sessionId: string,
    commandName: string,
    result: { kind?: string; text?: string } | null | undefined,
  ): void {
    const normName = String(commandName || '').replace(/^\/+/, '').trim().toLowerCase();
    if (!DEVECO_COMMAND_NAMES.has(normName)) return;
    const kind: 'success' | 'error' = result?.kind === 'error' ? 'error' : 'success';
    const text =
      typeof result?.text === 'string' && result.text.trim()
        ? result.text.trim()
        : kind === 'error'
          ? `/${normName} 执行失败`
          : `/${normName} 已执行`;
    const key = sessionId || '__default__';
    const now = Date.now();
    const prev = this.bySession.get(key);
    if (
      prev &&
      prev.commandName === normName &&
      prev.kind === kind &&
      prev.text === text &&
      now - prev.timestamp < 2000
    ) {
      return;
    }
    this.bySession.set(key, {
      id: ++this.seq,
      sessionId: key,
      commandName: normName,
      kind,
      text,
      timestamp: now,
    });
    this.emit();
  }

  dismiss(sessionId: string): void {
    const key = sessionId || '__default__';
    const deletedKey = this.bySession.delete(key);
    const deletedDefault = key !== '__default__' && !deletedKey ? this.bySession.delete('__default__') : false;
    if (deletedKey || deletedDefault) {
      this.emit();
    }
  }

  get(sessionId: string): CommandReceipt | undefined {
    const key = sessionId || '__default__';
    return this.bySession.get(key) ?? this.bySession.get('__default__');
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(): void {
    for (const fn of this.listeners) {
      try {
        fn();
      } catch {
        // ignore subscriber errors
      }
    }
  }
}

type ReactLike = {
  createElement: (...args: any[]) => any;
  useState: <T>(init: T | (() => T)) => [T, (v: T | ((prev: T) => T)) => void];
  useEffect: (fn: () => void | (() => void), deps?: unknown[]) => void;
};

function firstNonEmptyLine(text: string): string {
  for (const line of text.split(/\r?\n/)) {
    const t = line.trim();
    if (t) return t;
  }
  return '';
}

function formatTime(ts: number): string {
  try {
    return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  } catch {
    return '';
  }
}

/**
 * Component registered in `conversation.input.dock`:
 * Shows full slash-command output right above the composer on blank (new) sessions.
 */
export function createCommandFeedbackDockComponent(
  React: ReactLike,
  store: CommandFeedbackStore,
  onOpenPanel?: () => void,
) {
  const h = React.createElement;

  return function DevecoCommandFeedbackDock(props: {
    sessionId?: string;
    session?: { sessionId?: string; blank?: boolean };
  }) {
    const sessionId = props?.sessionId || props?.session?.sessionId || '';
    const isBlank = props?.session?.blank !== false;
    const [, setTick] = React.useState(0);

    React.useEffect(() => {
      return store.subscribe(() => setTick((n) => n + 1));
    }, []);

    // Once the session leaves the blank Hero landing state, the chat timeline
    // itself renders the expanded DevecoCommandCard via `conversation.chat.commandview`.
    if (!isBlank) return null;

    const receipt = store.get(sessionId);
    if (!receipt) return null;

    const isError = receipt.kind === 'error';
    const accent = isError ? '#ef4444' : '#10b981';
    const accentBg = isError ? 'rgba(239,68,68,0.12)' : 'rgba(16,185,129,0.12)';

    return h(
      'div',
      {
        'data-deveco-command-dock': receipt.commandName,
        style: {
          width: '100%',
          marginBottom: '8px',
          borderRadius: '10px',
          border: `1px solid ${isError ? 'rgba(239,68,68,0.35)' : 'var(--dsh-color-border, rgba(128,128,128,0.28))'}`,
          backgroundColor: 'var(--dsh-color-bg-elevated, var(--dsw-alias-surface-elevated, rgba(128,128,128,0.08)))',
          boxShadow: '0 2px 10px rgba(0,0,0,0.06)',
          padding: '10px 12px',
          display: 'flex',
          flexDirection: 'column',
          gap: '8px',
          boxSizing: 'border-box',
          color: 'var(--dsh-color-text-primary, inherit)',
          fontSize: '12.5px',
          lineHeight: 1.5,
        },
      },
      h(
        'div',
        {
          style: {
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '8px',
            flexWrap: 'wrap',
          },
        },
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0 } },
          h(
            'span',
            {
              style: {
                display: 'inline-flex',
                alignItems: 'center',
                padding: '1px 7px',
                borderRadius: '999px',
                fontSize: '11px',
                fontWeight: 600,
                backgroundColor: accentBg,
                color: accent,
              },
            },
            isError ? '执行异常' : '已执行',
          ),
          h(
            'code',
            {
              style: {
                fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
                fontWeight: 600,
                fontSize: '12px',
              },
            },
            `/${receipt.commandName}`,
          ),
          h(
            'span',
            { style: { fontSize: '11px', opacity: 0.65 } },
            formatTime(receipt.timestamp),
          ),
        ),
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: '6px' } },
          onOpenPanel
            ? h(
                'button',
                {
                  type: 'button',
                  onClick: () => onOpenPanel(),
                  style: {
                    border: '1px solid var(--dsh-color-border, rgba(128,128,128,0.3))',
                    backgroundColor: 'transparent',
                    color: 'inherit',
                    borderRadius: '6px',
                    padding: '2px 8px',
                    fontSize: '11.5px',
                    cursor: 'pointer',
                  },
                },
                '打开驱动迁移控制台',
              )
            : null,
          h(
            'button',
            {
              type: 'button',
              onClick: () => store.dismiss(sessionId),
              style: {
                border: '1px solid var(--dsh-color-border, rgba(128,128,128,0.3))',
                backgroundColor: 'transparent',
                color: 'inherit',
                borderRadius: '6px',
                padding: '2px 8px',
                fontSize: '11.5px',
                cursor: 'pointer',
              },
            },
            '关闭',
          ),
        ),
      ),
      h(
        'pre',
        {
          style: {
            margin: 0,
            padding: '8px 10px',
            borderRadius: '6px',
            backgroundColor: 'rgba(128,128,128,0.08)',
            fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
            fontSize: '12px',
            lineHeight: 1.55,
            whiteSpace: 'pre-wrap',
            wordBreak: 'break-word',
            maxHeight: '280px',
            overflowY: 'auto',
            color: isError ? '#ef4444' : 'inherit',
          },
        },
        receipt.text,
      ),
    );
  };
}

/**
 * Component registered in `conversation.chat.commandview` for all 16 plugin commands:
 * Expanded by default when multiline or error, with a one-click collapse/expand toggle.
 */
export function createDevecoCommandCardComponent(React: ReactLike) {
  const h = React.createElement;

  return function DevecoCommandCard(props: {
    node?: {
      name?: string | null;
      args?: string | null;
      outcome?: { kind?: 'success' | 'error'; text?: string } | null;
    };
  }) {
    const node = props?.node;
    const name = node?.name || 'command';
    const outcome = node?.outcome ?? null;
    const text = typeof outcome?.text === 'string' ? outcome.text.trim() : '';
    const running = outcome === null;
    const isError = outcome?.kind === 'error';
    const hasDetails = text.includes('\n') || text.length > 90;

    // Expand automatically once multiline or error outcome arrives; honor explicit user toggle thereafter
    const [userExpanded, setUserExpanded] = React.useState<boolean | null>(null);
    const expanded = userExpanded ?? (hasDetails || isError);

    const summary = running
      ? '执行中…'
      : firstNonEmptyLine(text) || (isError ? '执行失败' : '已完成');

    const badgeColor = running ? '#3b82f6' : isError ? '#ef4444' : '#10b981';
    const badgeBg = running
      ? 'rgba(59,130,246,0.14)'
      : isError
        ? 'rgba(239,68,68,0.14)'
        : 'rgba(16,185,129,0.14)';

    return h(
      'div',
      {
        'data-deveco-command-card': name,
        style: {
          borderRadius: '8px',
          border: `1px solid ${isError ? 'rgba(239,68,68,0.35)' : 'var(--dsh-color-border, rgba(128,128,128,0.22))'}`,
          backgroundColor: 'var(--dsh-color-bg-elevated, rgba(128,128,128,0.06))',
          padding: '7px 10px',
          display: 'flex',
          flexDirection: 'column',
          gap: '6px',
          fontSize: '12px',
          lineHeight: 1.45,
          color: 'var(--dsh-color-text-primary, inherit)',
        },
      },
      h(
        'div',
        {
          onClick: hasDetails ? () => setUserExpanded(!expanded) : undefined,
          style: {
            display: 'flex',
            alignItems: 'center',
            gap: '8px',
            cursor: hasDetails ? 'pointer' : 'default',
            userSelect: 'none',
            minWidth: 0,
          },
        },
        hasDetails
          ? h('span', { style: { fontSize: '10px', opacity: 0.7, flexShrink: 0 } }, expanded ? '▼' : '▶')
          : null,
        h(
          'span',
          {
            style: {
              padding: '1px 6px',
              borderRadius: '999px',
              fontSize: '10.5px',
              fontWeight: 600,
              backgroundColor: badgeBg,
              color: badgeColor,
              flexShrink: 0,
            },
          },
          running ? '运行中' : isError ? '异常' : '完成',
        ),
        h(
          'code',
          {
            style: {
              fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
              fontWeight: 600,
              flexShrink: 0,
            },
          },
          `/${name}`,
        ),
        h(
          'span',
          {
            style: {
              opacity: 0.85,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
              color: isError ? '#ef4444' : 'inherit',
            },
          },
          summary,
        ),
      ),
      expanded && text
        ? h(
            'pre',
            {
              style: {
                margin: 0,
                padding: '7px 9px',
                borderRadius: '6px',
                backgroundColor: 'rgba(128,128,128,0.07)',
                fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
                fontSize: '11.5px',
                lineHeight: 1.5,
                whiteSpace: 'pre-wrap',
                wordBreak: 'break-word',
                maxHeight: '320px',
                overflowY: 'auto',
                color: isError ? '#ef4444' : 'inherit',
              },
            },
            text,
          )
        : null,
    );
  };
}
