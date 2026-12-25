/**
 * Native DSH Right Sidebar Panel UI component for `dsh-deveco-device`.
 *
 * Uses React.createElement with DSH CSS variables (`--dsh-*` with graceful fallbacks)
 * so the panel blends natively into both Light and Dark themes in Electron Desktop & Web
 * without needing external CSS loaders.
 */
import type {
  DashboardSnapshot,
  DriverBatchDriverState,
  DriverBatchRunStatus,
  DriverClassId,
  DriverLifecycleStage,
  PanelActionRequest,
  PanelActionResponse,
  ParallelControlRequest,
  ParallelControlResponse,
  ParallelWorkerSnapshot,
  ParallelWorkerStatus,
  PipelineStepItem,
} from '../panel/types.js';

export interface PanelClientApi {
  getSnapshot(sessionId: string, forceRefresh?: boolean): Promise<DashboardSnapshot>;
  setWslBinding(
    sessionId: string,
    distro: string,
    linuxWorkdir: string,
  ): Promise<{ ok: boolean; error?: string; binding?: { distro: string; linuxWorkdir: string } }>;
  runEnvCheck(sessionId: string, platform?: string): Promise<unknown>;
  installPack(sessionId: string, force?: boolean): Promise<{ ok: boolean; message?: string; files?: number }>;
  dispatchAction(sessionId: string, action: PanelActionRequest): Promise<PanelActionResponse>;
  controlParallel?: (sessionId: string, request: ParallelControlRequest) => Promise<ParallelControlResponse>;
  getFallbackSessionId?: () => string;
  subscribeRefresh(sessionId: string, onRefresh: () => void): () => void;
}

type ReactLike = {
  createElement: (...args: any[]) => any;
  useState: <T>(init: T | (() => T)) => [T, (v: T | ((prev: T) => T)) => void];
  useEffect: (fn: () => void | (() => void), deps?: unknown[]) => void;
  useCallback: <T extends (...args: any[]) => any>(fn: T, deps: unknown[]) => T;
  useRef?: <T>(init: T) => { current: T };
  Component?: new (props: any) => any;
};

type SubTabId = 'pipeline' | 'drivers' | 'control' | 'wsl' | 'serial';

const DRIVER_STAGE_META: Record<
  DriverLifecycleStage,
  { label: string; short: string; tone: 'ok' | 'warn' | 'err' | 'info' | 'muted' }
> = {
  pending: { label: '待开始', short: '待', tone: 'muted' },
  scan: { label: '① scan', short: '扫', tone: 'info' },
  map: { label: '② map', short: '映', tone: 'info' },
  rewrite: { label: '③ rewrite', short: '改', tone: 'info' },
  verify_static: { label: '④ 静态纯度✓', short: '纯', tone: 'ok' },
  built: { label: '⑤ 构建集成✓', short: '建', tone: 'ok' },
  verified: { label: '⑥ 上板 PASS', short: '通', tone: 'ok' },
  terminal_pass: { label: '终态 PASS（非上板）', short: '终态', tone: 'ok' },
  incomplete: { label: '待补验', short: '补', tone: 'warn' },
  skipped: { label: '受限跳过', short: '跳', tone: 'warn' },
  blocked: { label: '阻塞/失败', short: '阻', tone: 'err' },
};

const DRIVER_STAGE_SEGMENTS = ['scan', 'map', 'rewrite', '纯度', '构建', '上板'] as const;

/** Executor ledger status labels (separate from evidence-based board acceptance). */
const DRIVER_BATCH_STATUS_META: Record<
  DriverBatchRunStatus,
  { label: string; tone: 'ok' | 'warn' | 'err' | 'info' | 'muted' }
> = {
  pending: { label: '执行器待处理', tone: 'muted' },
  needs_author: { label: '执行器待编写', tone: 'info' },
  needs_compile: { label: '执行器待编译', tone: 'info' },
  compile_failed: { label: '执行器编译失败', tone: 'err' },
  verified: { label: '执行器已验', tone: 'ok' },
  deferred: { label: '执行器延后', tone: 'warn' },
  hardware_blocked: { label: '执行器硬件受限', tone: 'warn' },
};

const DRIVER_BATCH_ACTION_LABELS: Record<string, string> = {
  author: '编写源码/回调',
  compile: '编译',
  build: '构建',
  link: '链接/ELF 检查',
  recheck: '复查',
  review: '审查',
  verify: '验证',
  cases: '板测',
  closeout: '收尾',
};

const styles = {
  root: {
    display: 'flex',
    flexDirection: 'column',
    height: '100%',
    minHeight: 0,
    overflow: 'hidden',
    color: 'var(--dsh-color-text-primary, inherit)',
    backgroundColor: 'var(--dsh-color-bg-surface, transparent)',
    fontSize: '12.5px',
    lineHeight: '1.45',
    fontFamily: 'var(--dsh-font-sans, system-ui, -apple-system, sans-serif)',
  },
  header: {
    padding: '10px 12px 8px',
    borderBottom: '1px solid var(--dsh-color-border-subtle, rgba(128,128,128,0.22))',
    display: 'flex',
    flexDirection: 'column',
    gap: '6px',
    flexShrink: 0,
  },
  headerTop: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: '8px',
  },
  titleGroup: {
    display: 'flex',
    alignItems: 'center',
    gap: '6px',
    minWidth: 0,
  },
  title: {
    fontWeight: 600,
    fontSize: '13px',
    whiteSpace: 'nowrap',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
  },
  badge: (tone: 'ok' | 'warn' | 'err' | 'info' | 'muted') => {
    const map = {
      ok: { bg: 'rgba(16, 185, 129, 0.16)', fg: '#10b981' },
      warn: { bg: 'rgba(245, 158, 11, 0.16)', fg: '#f59e0b' },
      err: { bg: 'rgba(239, 68, 68, 0.16)', fg: '#ef4444' },
      info: { bg: 'rgba(59, 130, 246, 0.16)', fg: '#3b82f6' },
      muted: { bg: 'rgba(148, 163, 184, 0.16)', fg: 'var(--dsh-color-text-secondary, #94a3b8)' },
    }[tone];
    return {
      display: 'inline-flex',
      alignItems: 'center',
      padding: '1px 7px',
      borderRadius: '999px',
      fontSize: '11px',
      fontWeight: 500,
      backgroundColor: map.bg,
      color: map.fg,
      whiteSpace: 'nowrap',
    };
  },
  tabBar: {
    display: 'flex',
    gap: '4px',
    padding: '6px 12px 0',
    borderBottom: '1px solid var(--dsh-color-border-subtle, rgba(128,128,128,0.22))',
    flexShrink: 0,
    overflowX: 'auto',
  },
  tabBtn: (active: boolean) => ({
    border: 'none',
    background: 'transparent',
    color: active
      ? 'var(--dsh-color-text-primary, inherit)'
      : 'var(--dsh-color-text-secondary, rgba(148,163,184,0.9))',
    fontWeight: active ? 600 : 400,
    fontSize: '12px',
    padding: '6px 8px 7px',
    borderBottom: active ? '2px solid #3b82f6' : '2px solid transparent',
    cursor: 'pointer',
    whiteSpace: 'nowrap',
  }),
  body: {
    flex: 1,
    minHeight: 0,
    overflowY: 'auto',
    padding: '12px',
    display: 'flex',
    flexDirection: 'column',
    gap: '10px',
  },
  card: {
    border: '1px solid var(--dsh-color-border-subtle, rgba(128,128,128,0.22))',
    borderRadius: '8px',
    padding: '10px 12px',
    backgroundColor: 'var(--dsh-color-bg-elevated, rgba(128,128,128,0.05))',
    display: 'flex',
    flexDirection: 'column',
    gap: '8px',
  },
  cardTitle: {
    fontWeight: 600,
    fontSize: '12px',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: '8px',
  },
  muted: {
    color: 'var(--dsh-color-text-secondary, rgba(148,163,184,0.9))',
    fontSize: '11.5px',
  },
  mono: {
    fontFamily: 'var(--dsh-font-mono, ui-monospace, SFMono-Regular, Consolas, monospace)',
    fontSize: '11.5px',
    wordBreak: 'break-all',
  },
  btn: (variant: 'primary' | 'secondary' | 'danger' = 'secondary') => {
    const colors =
      variant === 'primary'
        ? { bg: '#2563eb', fg: '#ffffff', bd: '#2563eb' }
        : variant === 'danger'
          ? { bg: 'rgba(239,68,68,0.14)', fg: '#ef4444', bd: 'rgba(239,68,68,0.35)' }
          : {
              bg: 'transparent',
              fg: 'var(--dsh-color-text-primary, inherit)',
              bd: 'var(--dsh-color-border-subtle, rgba(128,128,128,0.3))',
            };
    return {
      padding: '5px 10px',
      borderRadius: '6px',
      border: `1px solid ${colors.bd}`,
      backgroundColor: colors.bg,
      color: colors.fg,
      fontSize: '12px',
      fontWeight: 500,
      cursor: 'pointer',
      whiteSpace: 'nowrap',
    };
  },
  input: {
    width: '100%',
    boxSizing: 'border-box',
    padding: '6px 8px',
    borderRadius: '6px',
    border: '1px solid var(--dsh-color-border-subtle, rgba(128,128,128,0.3))',
    backgroundColor: 'var(--dsh-color-bg-input, rgba(128,128,128,0.08))',
    color: 'var(--dsh-color-text-primary, inherit)',
    fontSize: '12px',
    outline: 'none',
  },
  progressTrack: {
    height: '6px',
    borderRadius: '999px',
    backgroundColor: 'rgba(148, 163, 184, 0.22)',
    overflow: 'hidden',
  },
  pre: {
    margin: 0,
    padding: '8px',
    borderRadius: '6px',
    backgroundColor: 'rgba(15, 23, 42, 0.35)',
    fontFamily: 'var(--dsh-font-mono, ui-monospace, SFMono-Regular, Consolas, monospace)',
    fontSize: '11px',
    whiteSpace: 'pre-wrap',
    wordBreak: 'break-word',
    maxHeight: '220px',
    overflowY: 'auto',
  },
};

function stepTone(status: PipelineStepItem['status']): 'ok' | 'warn' | 'err' | 'info' | 'muted' {
  if (status === 'done' || status === 'skipped') return 'ok';
  if (status === 'active') return 'info';
  if (status === 'paused') return 'warn';
  if (status === 'failed') return 'err';
  return 'muted';
}

function formatDuration(sec?: number): string {
  if (sec === undefined || !Number.isFinite(sec)) return '-';
  if (sec < 60) return `${Math.round(sec)}s`;
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  return `${m}m ${s}s`;
}

function formatBatchTimestamp(iso?: string): string {
  if (!iso) return '-';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  return new Date(ms).toISOString().replace('T', ' ').replace(/\.\d+Z$/, 'Z');
}

function driverBatchAttemptSuffix(state: DriverBatchDriverState): string {
  if (state.status === 'verified' || state.status === 'pending') return '';
  if (state.maxAttempts <= 0 || state.attempts <= 0) return '';
  return ` ${state.attempts}/${state.maxAttempts}`;
}

function driverBatchNote(state: DriverBatchDriverState): string {
  const parts: string[] = [];
  if (state.status === 'deferred') {
    parts.push(`已达重试上限 ${state.attempts}/${state.maxAttempts}，已延后（未完成）`);
  } else if (state.status === 'hardware_blocked') {
    parts.push('硬件受限（不计入已验收）');
  } else if (state.status === 'compile_failed') {
    parts.push('本轮编译失败，待修复后重试');
  } else if (state.status === 'needs_compile') {
    parts.push('源码就绪，等待自动编译');
  } else if (state.status === 'needs_author') {
    parts.push('待主控改写源码/回调/登记');
  } else if (state.status === 'verified') {
    parts.push('执行器当前步骤检查通过（非上板验收）');
  }
  if (state.attemptsExhausted && state.status !== 'deferred' && state.status !== 'verified') {
    parts.push(`重试已达上限 ${state.attempts}/${state.maxAttempts}`);
  }
  if (state.failureClass) parts.push(`失败分类 ${state.failureClass}`);
  if (state.issues?.length) parts.push(state.issues.slice(0, 2).join('；'));
  return parts.join(' · ');
}

export function createDrvportPanelComponent(React: ReactLike, api: PanelClientApi) {
  const h = React.createElement;

  function DrvportSidebarPanelInner(props: {
    sessionId?: string;
    useTabInfo?: () => { tab?: { actions?: { bindCommands?: (c: { refresh?: () => void }) => () => void } } };
  }) {
    const rawSessionId = props?.sessionId?.trim() || '';
    const sessionId = rawSessionId || api.getFallbackSessionId?.() || '';
    const tabInfo = typeof props?.useTabInfo === 'function' ? props.useTabInfo() : undefined;

    const [activeTab, setActiveTab] = React.useState<SubTabId>('pipeline');
    const [snapshot, setSnapshot] = React.useState<DashboardSnapshot | null>(null);
    const [loading, setLoading] = React.useState<boolean>(true);
    const [busy, setBusy] = React.useState<string | null>(null);
    const [notice, setNotice] = React.useState<{ ok: boolean; text: string; transient?: boolean } | null>(null);

    // Form state: /hm2b-run
    const [platform, setPlatform] = React.useState<string>('d21x');
    const [vendorUrl, setVendorUrl] = React.useState<string>('');
    const [targetUrl, setTargetUrl] = React.useState<string>('');
    const [drivers, setDrivers] = React.useState<string>('');
    const [reuseBaseline, setReuseBaseline] = React.useState<string>('');
    const [allowLocalGates, setAllowLocalGates] = React.useState<boolean>(false);

    // Form state: cancel confirmation
    const [confirmCancel, setConfirmCancel] = React.useState<boolean>(false);

    // Form state: WSL binding
    const [wslDistroInput, setWslDistroInput] = React.useState<string>('');
    const [wslDirInput, setWslDirInput] = React.useState<string>('');

    // UI state: collapsible 23-step list, 38-driver matrix filters, expandable worker traces
    const [stepsExpanded, setStepsExpanded] = React.useState<boolean>(false);
    const [batchFilter, setBatchFilter] = React.useState<'ALL' | DriverClassId>('ALL');
    const [stageFilter, setStageFilter] = React.useState<'all' | 'running' | 'progress' | 'static' | 'done' | 'incomplete' | 'skipped' | 'blocked' | 'pending'>('all');
    const [expandedShards, setExpandedShards] = React.useState<Record<string, boolean>>({});

    const reqSeqRef = typeof React.useRef === 'function' ? React.useRef(0) : { current: 0 };

    // Reset session-scoped WSL form inputs when switching sessions
    React.useEffect(() => {
      setWslDistroInput('');
      setWslDirInput('');
      setConfirmCancel(false);
    }, [sessionId]);

    const loadSnapshot = React.useCallback(async (opts?: { forceRefresh?: boolean; silent?: boolean }) => {
      const seq = ++reqSeqRef.current;
      if (!opts?.silent) setLoading(true);
      try {
        const data = await api.getSnapshot(sessionId, opts?.forceRefresh === true);
        if (seq !== reqSeqRef.current) return;
        if (!data || typeof data !== 'object' || !data.target || !data.drvport) {
          throw new Error('返回的状态数据格式异常，请点击刷新重试');
        }
        setSnapshot(data);
        setNotice((prev) => (prev?.transient ? null : prev));
        setWslDistroInput((prev) => prev || data.target.distro || data.wslDistros?.[0]?.name || '');
        setWslDirInput((prev) => prev || data.target.linuxWorkdir || '');
      } catch (err) {
        if (seq !== reqSeqRef.current) return;
        setNotice({
          ok: false,
          transient: true,
          text: `读取控制台状态失败：${err instanceof Error ? err.message : String(err)}`,
        });
      } finally {
        if (seq === reqSeqRef.current && !opts?.silent) setLoading(false);
      }
    }, [sessionId]);

    const isVisible = (tabInfo as { tab?: { visible?: boolean } } | undefined)?.tab?.visible !== false;
    const hasActiveParallel = (snapshot?.parallel?.activeWorkers ?? 0) > 0;

    React.useEffect(() => {
      if (!isVisible) return;
      void loadSnapshot();
      const pollMs = hasActiveParallel ? 3_000 : 30_000;
      const timer = setInterval(() => {
        void loadSnapshot({ silent: true });
      }, pollMs);
      const unsub = api.subscribeRefresh(sessionId, () => {
        void loadSnapshot({ silent: true });
      });
      return () => {
        reqSeqRef.current += 1;
        clearInterval(timer);
        unsub();
      };
    }, [sessionId, isVisible, hasActiveParallel, loadSnapshot]);

    React.useEffect(() => {
      const bind = tabInfo?.tab?.actions?.bindCommands;
      if (typeof bind === 'function') {
        return bind({ refresh: () => void loadSnapshot({ forceRefresh: true }) });
      }
      return undefined;
    }, [tabInfo?.tab?.actions, loadSnapshot]);

    const runAction = async (label: string, action: PanelActionRequest) => {
      setBusy(label);
      setNotice(null);
      try {
        const res = await api.dispatchAction(sessionId, action);
        setNotice({ ok: res.ok, text: res.message });
        setConfirmCancel(false);
        await loadSnapshot();
      } catch (err) {
        setNotice({ ok: false, text: err instanceof Error ? err.message : String(err) });
      } finally {
        setBusy(null);
      }
    };

    const runParallelControl = async (label: string, request: ParallelControlRequest) => {
      if (typeof api.controlParallel !== 'function') {
        setNotice({ ok: false, text: '当前客户端版本未连接并发控制接口，请重启 DSH Desktop。' });
        return;
      }
      setBusy(label);
      setNotice(null);
      try {
        const res = await api.controlParallel(sessionId, request);
        setNotice({ ok: res.ok, text: res.message });
        await loadSnapshot({ silent: true });
      } catch (err) {
        setNotice({ ok: false, text: err instanceof Error ? err.message : String(err) });
      } finally {
        setBusy(null);
      }
    };

    const handleSaveWsl = async () => {
      setBusy('save-wsl');
      setNotice(null);
      try {
        const res = await api.setWslBinding(sessionId, wslDistroInput, wslDirInput);
        if (res.ok) {
          setNotice({
            ok: true,
            text: `已切换 WSL 绑定到 ${res.binding?.distro} (${res.binding?.linuxWorkdir})`,
          });
          await loadSnapshot();
        } else {
          setNotice({ ok: false, text: res.error ?? '保存失败' });
        }
      } catch (err) {
        setNotice({ ok: false, text: err instanceof Error ? err.message : String(err) });
      } finally {
        setBusy(null);
      }
    };

    const handleEnvCheck = async () => {
      setBusy('env-check');
      setNotice(null);
      try {
        await api.runEnvCheck(sessionId, platform || 'd21x');
        setNotice({ ok: true, text: 'WSL 环境与 d21x 平台自检已完成。' });
        await loadSnapshot();
      } catch (err) {
        setNotice({ ok: false, text: err instanceof Error ? err.message : String(err) });
      } finally {
        setBusy(null);
      }
    };

    const handleInstallPack = async (force = false) => {
      setBusy('install-pack');
      setNotice(null);
      try {
        const res = await api.installPack(sessionId, force);
        setNotice({
          ok: res.ok,
          text: res.ok
            ? `已校验并安装 drvport 能力包（${res.files ?? 611} 个文件）。`
            : res.message ?? '安装失败',
        });
        await loadSnapshot();
      } catch (err) {
        setNotice({ ok: false, text: err instanceof Error ? err.message : String(err) });
      } finally {
        setBusy(null);
      }
    };

    const targetLabel = snapshot
      ? snapshot.target.mode === 'wsl'
        ? `WSL: ${snapshot.target.distro}`
        : '本地 Linux'
      : '连接中…';

    // A completed run is not "all accepted" while the executor ledger still reports unfinished drivers.
    const batchUnfinished = Boolean(
      snapshot?.driverMatrix?.batch &&
        snapshot.driverMatrix.batch.counts.verified < snapshot.driverMatrix.batch.counts.total,
    );
    const unfinished = snapshot?.drvport.runStatus === 'completed' && snapshot.driverMatrix &&
      (snapshot.driverMatrix.incomplete || snapshot.driverMatrix.warnings?.length || snapshot.driverMatrix.skipped || snapshot.driverMatrix.blocked || batchUnfinished);
    const runBadgeTone: 'ok' | 'warn' | 'err' | 'info' | 'muted' = !snapshot?.drvport.installed
      ? 'muted'
      : snapshot.drvport.waitingForUser || unfinished
        ? 'warn'
        : snapshot.drvport.runStatus === 'running'
          ? 'info'
          : snapshot.drvport.runStatus === 'completed'
            ? 'ok'
            : snapshot.drvport.runStatus === 'failed'
              ? 'err'
              : 'muted';

    const workerTone = (st: ParallelWorkerStatus): 'ok' | 'warn' | 'err' | 'info' | 'muted' => {
      if (st === 'completed') return 'ok';
      if (st === 'running') return 'info';
      if (st === 'blocked' || st === 'aborted') return 'warn';
      if (st === 'failed' || st === 'timed_out') return 'err';
      return 'muted';
    };
    const workerLabel = (st: ParallelWorkerStatus): string => {
      if (st === 'running') return '运行中';
      if (st === 'completed') return '已完成';
      if (st === 'blocked') return '阻塞';
      if (st === 'failed') return '失败';
      if (st === 'timed_out') return '超时';
      if (st === 'aborted') return '已中止';
      return '排队中';
    };

    // Compact executor (driver-batch ledger) status: in-flight step progress, NOT board acceptance.
    // Renders nothing when the current run has no valid ledger, so old snapshots stay unchanged.
    const renderExecutorStatusCard = (keyPrefix: string) => {
      const batch = snapshot?.driverMatrix?.batch;
      if (!batch) return null;
      const c = batch.counts;
      const next = batch.next;
      const nextText = next
        ? `当前 ${next.driver} · ${DRIVER_BATCH_ACTION_LABELS[next.action] ?? next.action} · 第 ${next.attempt}/${next.maxAttempts} 次`
        : '当前无下一工作单（队列已清空，或仅剩延后/硬件受限项）';
      const nextDetail = next && (next.failureClass || next.issues.length > 0)
        ? `下一工作单${next.failureClass ? ` · 失败分类 ${next.failureClass}` : ''}${next.issues.length > 0 ? ` · ${next.issues[0]}` : ''}`
        : '';
      return h(
        'div',
        { key: `${keyPrefix}executor-status`, style: styles.card },
        h(
          'div',
          { style: styles.cardTitle },
          h('span', null, '执行器在途状态'),
          h(
            'span',
            {
              style: styles.badge('info'),
              title: '执行器 ledger 当前步骤检查通过数；不代表上板验收，也不改变驱动矩阵的已验收统计',
            },
            `已验 ${c.verified}/${c.total}`,
          ),
        ),
        h(
          'div',
          { style: { display: 'flex', flexWrap: 'wrap', gap: '2px 10px', fontSize: '11.5px' } },
          h('span', { style: { fontWeight: 600 } }, nextText),
          h('span', { style: styles.muted }, `延后 ${c.deferred}`),
          h('span', { style: styles.muted }, `硬件受限 ${c.hardware_blocked}`),
          h('span', { style: { ...styles.muted, ...styles.mono } }, `更新 ${formatBatchTimestamp(batch.updatedAt)}`),
        ),
        h(
          'div',
          { style: { ...styles.muted, fontSize: '11px' } },
          `待编写 ${c.needs_author} · 待编译 ${c.needs_compile} · 编译失败 ${c.compile_failed} · 待处理 ${c.pending}${batch.step ? ` · 步骤 ${batch.step}` : ''}`,
        ),
        nextDetail
          ? h(
              'div',
              {
                title: next?.files?.length ? `工作单文件：${next.files.join('、')}` : undefined,
                style: { fontSize: '11px', color: 'var(--dsh-color-text-secondary, rgba(148,163,184,0.9))' },
              },
              nextDetail,
            )
          : null,
      );
    };

    const renderWorkerCard = (w: ParallelWorkerSnapshot, keyPrefix = '') => {
      const cardKey = `${keyPrefix}${w.shardId}`;
      const isExpanded = expandedShards[cardKey] === true;
      const activities = w.activities ?? [];
      const editedCount = w.editedFiles?.length ?? 0;

      return h(
        'div',
        {
          key: cardKey,
          style: {
            padding: '7px 9px',
            borderRadius: '7px',
            border: `1px solid ${w.status === 'running' ? 'rgba(59,130,246,0.42)' : 'var(--dsh-color-border, rgba(128,128,128,0.22))'}`,
            backgroundColor: w.status === 'running' ? 'rgba(59,130,246,0.06)' : 'rgba(128,128,128,0.04)',
            display: 'flex',
            flexDirection: 'column',
            gap: '4px',
          },
        },
        h(
          'div',
          { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '6px' } },
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: '5px', flexWrap: 'wrap', minWidth: 0 } },
            h('span', { style: { ...styles.mono, fontWeight: 600 } }, w.shardId),
            h('span', { style: styles.badge(workerTone(w.status)) }, workerLabel(w.status)),
            w.phaseLabel && w.status === 'running'
              ? h('span', { style: styles.badge('info') }, w.phaseLabel)
              : null,
            h('span', { style: styles.muted }, `${w.elapsedSec}s`),
            typeof w.toolCalls === 'number' && w.toolCalls > 0
              ? h('span', { style: styles.muted }, `· 工具 ${w.toolCalls}`)
              : null,
            editedCount > 0
              ? h('span', { style: styles.badge('ok') }, `改写 ${editedCount} 文件`)
              : null,
            w.guardDenials > 0
              ? h('span', { style: styles.badge('warn') }, `拦截 ${w.guardDenials}`)
              : null,
          ),
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: '4px', flexShrink: 0 } },
            activities.length > 0
              ? h(
                  'button',
                  {
                    type: 'button',
                    style: { ...styles.btn('secondary'), padding: '2px 6px', fontSize: '11px' },
                    onClick: () =>
                      setExpandedShards((prev) => ({ ...prev, [cardKey]: !prev[cardKey] })),
                  },
                  isExpanded ? '收起轨迹' : `轨迹 (${activities.length})`,
                )
              : null,
            w.status === 'running' || w.status === 'queued'
              ? h(
                  'button',
                  {
                    type: 'button',
                    style: { ...styles.btn('danger'), padding: '2px 7px', fontSize: '11px' },
                    disabled: busy !== null,
                    onClick: () =>
                      void runParallelControl(`cancel-${w.shardId}`, {
                        kind: 'cancel-worker',
                        shardId: w.shardId,
                      }),
                  },
                  '中止',
                )
              : null,
          ),
        ),
        w.drivers.length > 0
          ? h(
              'div',
              { style: { display: 'flex', alignItems: 'center', gap: '4px', flexWrap: 'wrap' } },
              h('span', { style: styles.muted }, '驱动：'),
              ...w.drivers.map((drv) =>
                h(
                  'span',
                  {
                    key: drv,
                    style: {
                      ...styles.mono,
                      fontSize: '11px',
                      padding: '0px 5px',
                      borderRadius: '4px',
                      backgroundColor: 'rgba(148,163,184,0.16)',
                    },
                  },
                  drv,
                ),
              ),
            )
          : null,
        w.lastAction
          ? h(
              'div',
              {
                style: {
                  ...styles.mono,
                  fontSize: '11px',
                  color: 'var(--dsh-color-text-secondary, rgba(148,163,184,0.95))',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                },
              },
              `最近动作：${w.lastAction}`,
            )
          : null,
        w.writePaths.length > 0
          ? h('div', { style: { ...styles.muted, ...styles.mono } }, `写域：${w.writePaths.join(', ')}`)
          : null,
        w.summary || w.error
          ? h(
              'div',
              { style: { fontSize: '11px', color: w.error && !w.summary ? '#ef4444' : 'inherit' } },
              w.summary || w.error,
            )
          : null,
        ...(w.warnings ?? []).map((warning, i) =>
          h('div', { key: i, style: { fontSize: '11px', color: '#d97706' } }, warning),
        ),
        w.lastDenialReason
          ? h('div', { style: { fontSize: '11px', color: '#d97706' } }, `最近拦截：${w.lastDenialReason}`)
          : null,
        isExpanded && activities.length > 0
          ? h(
              'div',
              {
                style: {
                  marginTop: '3px',
                  padding: '6px 7px',
                  borderRadius: '5px',
                  backgroundColor: 'rgba(15, 23, 42, 0.25)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '3px',
                  maxHeight: '160px',
                  overflowY: 'auto',
                },
              },
              ...[...activities].reverse().map((act, idx) =>
                h(
                  'div',
                  {
                    key: `${act.time}-${idx}`,
                    style: {
                      display: 'flex',
                      justifyContent: 'space-between',
                      gap: '6px',
                      fontSize: '11px',
                      color: act.denied ? '#f59e0b' : 'inherit',
                    },
                  },
                  h('span', { style: { ...styles.mono, overflow: 'hidden', textOverflow: 'ellipsis' } }, `${act.denied ? '⛔ ' : ''}${act.summary}`),
                  h('span', { style: { ...styles.muted, flexShrink: 0 } }, act.time),
                ),
              ),
            )
          : null,
      );
    };

    const renderPinnedSubagentsCard = (keyPrefix: string) => {
      const p = snapshot?.parallel;
      const curStepId = snapshot?.drvport.currentStepId;
      const wave =
        p?.activeWave ??
        (p?.recentWaves?.[0] && (!curStepId || p.recentWaves[0].stepId === curStepId)
          ? p.recentWaves[0]
          : undefined);
      if (!wave) return null;

      return h(
        'div',
        {
          style: {
            ...styles.card,
            borderColor: wave.active ? 'rgba(59,130,246,0.45)' : 'var(--dsh-color-border-subtle, rgba(128,128,128,0.22))',
          },
        },
        h(
          'div',
          { style: styles.cardTitle },
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: '6px', minWidth: 0 } },
            h('span', null, wave.active ? '⚡ 活跃并发 Subagent' : '最近并发波次'),
            h('span', { style: styles.badge(wave.active ? 'info' : 'ok') }, `${wave.stepId} · ${wave.mode}`),
          ),
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: '6px' } },
            h('span', { style: styles.muted }, `完成 ${wave.completed}/${wave.total}`),
            wave.active
              ? h(
                  'button',
                  {
                    type: 'button',
                    style: { ...styles.btn('danger'), padding: '2px 7px', fontSize: '11px' },
                    disabled: busy !== null,
                    onClick: () => void runParallelControl('pinned-cancel-wave', { kind: 'cancel-wave' }),
                  },
                  '全部中止',
                )
              : null,
          ),
        ),
        ...wave.auditWarnings.map((warn, idx) =>
          h(
            'div',
            {
              key: `pin-audit-${idx}`,
              style: {
                padding: '4px 6px',
                borderRadius: '4px',
                fontSize: '11px',
                backgroundColor: 'rgba(245,158,11,0.14)',
                color: '#d97706',
              },
            },
            `⚠ ${warn}`,
          ),
        ),
        h(
          'div',
          { style: { display: 'flex', flexDirection: 'column', gap: '6px' } },
          ...wave.workers.map((w) => renderWorkerCard(w, keyPrefix)),
        ),
      );
    };

    const renderPipelineTab = () => {
      if (!snapshot) return h('div', { style: styles.muted }, '正在读取流水线状态…');
      const d = snapshot.drvport;
      const dm = snapshot.driverMatrix;
      const doneSteps = d.steps.filter((s) => s.status === 'done' || s.status === 'skipped').length;
      const totalSteps = d.steps.length || 23;
      const pct = Math.min(100, Math.round((doneSteps / Math.max(1, totalSteps)) * 100));

      return h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', gap: '10px' } },
        // Pinned live parallel subagents card (immediately visible at top whenever active)
        renderPinnedSubagentsCard('pipe-'),
        // Compact executor in-flight status (only when this run has a valid driver-batch ledger)
        renderExecutorStatusCard('pipe-'),

        // Compact 23-step macro overview card
        h(
          'div',
          { style: styles.card },
          h(
            'div',
            { style: styles.cardTitle },
            h('span', null, d.runId ? `Run: ${d.runId}` : '23 步驱动迁移主干'),
            h('span', { style: styles.badge(runBadgeTone) }, unfinished ? '流程结束，未全量验收' : d.runStatus || (d.installed ? '待启动' : '未安装')),
          ),
          h(
            'div',
            { style: { display: 'flex', justifyContent: 'space-between', ...styles.muted } },
            h('span', null, `宏观门禁：${doneSteps}/${totalSteps} 步（${pct}%）`),
            h('span', null, `通过 ${d.gatesPassed} · 失败 ${d.gatesFailed}`),
          ),
          h(
            'div',
            { style: styles.progressTrack },
            h('div', {
              style: {
                width: `${pct}%`,
                height: '100%',
                backgroundColor: d.gatesFailed > 0 ? '#ef4444' : '#3b82f6',
                transition: 'width 0.25s ease',
              },
            }),
          ),
          // 3 stages + quick jump to 38-driver matrix
          h(
            'div',
            { style: { display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '6px', marginTop: '2px' } },
            ...d.stages.map((st) =>
              h(
                'div',
                {
                  key: st.id,
                  style: {
                    padding: '6px 8px',
                    borderRadius: '6px',
                    border: '1px solid var(--dsh-color-border-subtle, rgba(128,128,128,0.22))',
                    backgroundColor:
                      st.active > 0 ? 'rgba(59,130,246,0.10)' : 'transparent',
                  },
                },
                h('div', { style: { fontWeight: 600, fontSize: '11px' } }, st.label.split(' ')[0]),
                h('div', { style: styles.muted }, `${st.done}/${st.total || '-'} 步`),
              ),
            ),
          ),
          dm && dm.total > 0
            ? h(
                'div',
                {
                  style: {
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '8px',
                    paddingTop: '4px',
                    borderTop: '1px solid var(--dsh-color-border-subtle, rgba(128,128,128,0.18))',
                  },
                },
                h(
                  'span',
                  { style: styles.muted },
                  `驱动矩阵：上板 ${dm.verified}/${dm.total}${dm.terminalPass ? ` · 终态PASS ${dm.terminalPass}` : ''} · 构建 ${dm.built} · 纯度 ${dm.staticPassed} · 改写中 ${dm.inProgress}${dm.incomplete ? ` · 待补验 ${dm.incomplete}` : ''}${dm.skipped ? ` · 受限跳过 ${dm.skipped}` : ''}${dm.blocked ? ` · 阻塞 ${dm.blocked}` : ''}`,
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    style: { ...styles.btn('secondary'), padding: '2px 8px', fontSize: '11px' },
                    onClick: () => setActiveTab('drivers'),
                  },
                  '查看 38 驱动 →',
                ),
              )
            : null,
          !d.installed
            ? h(
                'div',
                { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', marginTop: '4px' } },
                h('span', { style: styles.muted }, '当前目标目录尚未安装 .hm2b 能力包'),
                h(
                  'button',
                  {
                    type: 'button',
                    style: styles.btn('primary'),
                    disabled: busy !== null,
                    onClick: () => void handleInstallPack(false),
                  },
                  busy === 'install-pack' ? '安装中…' : '一键安装能力包',
                ),
              )
            : null,
        ),

        // Current active step / waiting banner
        d.currentStepId || d.waitingForUser
          ? h(
              'div',
              { style: styles.card },
              h(
                'div',
                { style: styles.cardTitle },
                h('span', null, `当前步骤：${d.currentStepId ?? '-'}`),
                d.elapsedSec !== undefined
                  ? h('span', { style: styles.muted }, `耗时 ${formatDuration(d.elapsedSec)}`)
                  : null,
              ),
              d.currentStepTitle ? h('div', null, d.currentStepTitle) : null,
              d.waitingForUser
                ? h(
                    'div',
                    {
                      style: {
                        padding: '6px 8px',
                        borderRadius: '6px',
                        backgroundColor: 'rgba(245, 158, 11, 0.14)',
                        color: '#f59e0b',
                        fontSize: '12px',
                      },
                    },
                    `等待人工操作${d.waitReasonCode ? ` [${d.waitReasonCode}]` : ''}：${d.waitNote || '请确认后恢复流水线'}`,
                  )
                : null,
              d.lastRejection
                ? h(
                    'div',
                    {
                      style: {
                        padding: '6px 8px',
                        borderRadius: '6px',
                        backgroundColor: 'rgba(239, 68, 68, 0.14)',
                        color: '#ef4444',
                        fontSize: '11.5px',
                      },
                    },
                    `门禁拒绝${d.lastRejection.stepId ? ` [${d.lastRejection.stepId}]` : ''}：${d.lastRejection.message || '请查看门禁输出'}`,
                  )
                : null,
              d.lastRejection?.stderrTail ? h('pre', { style: styles.pre }, d.lastRejection.stderrTail) : null,
              d.taskExcerpt ? h('pre', { style: styles.pre }, d.taskExcerpt) : null,
            )
          : null,

        // Collapsible 23-step checklist (keeps macro view compact)
        h(
          'div',
          { style: styles.card },
          h(
            'div',
            {
              style: { ...styles.cardTitle, cursor: 'pointer', userSelect: 'none' },
              onClick: () => setStepsExpanded((v) => !v),
            },
            h('span', null, `${stepsExpanded ? '▼' : '▶'} 23 步门禁明细（${doneSteps}/${d.steps.length}）`),
            d.bundle ? h('span', { style: styles.muted }, d.bundle) : null,
          ),
          !stepsExpanded
            ? h(
                'div',
                { style: styles.muted },
                d.steps.length === 0
                  ? '暂无活跃 run；可在「控制与证据」页签启动 /hm2b-run。'
                  : '点击展开查看全部 23 步状态与机检门禁明细。',
              )
            : d.steps.length === 0
              ? h('div', { style: styles.muted }, '暂无活跃 run；可在「控制与证据」页签启动 /hm2b-run。')
              : h(
                  'div',
                  { style: { display: 'flex', flexDirection: 'column', gap: '4px' } },
                  ...d.steps.map((step, idx) =>
                    h(
                      'div',
                      {
                        key: step.id,
                        style: {
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: '8px',
                          padding: '5px 7px',
                          borderRadius: '6px',
                          backgroundColor:
                            step.status === 'active'
                              ? 'rgba(59, 130, 246, 0.12)'
                              : 'rgba(128, 128, 128, 0.04)',
                        },
                      },
                      h(
                        'div',
                        { style: { minWidth: 0, flex: 1 } },
                        h(
                          'div',
                          { style: { fontWeight: step.status === 'active' ? 600 : 500, fontSize: '12px' } },
                          `${idx + 1}. ${step.id}`,
                        ),
                        step.title !== step.id
                          ? h('div', { style: styles.muted }, step.title)
                          : null,
                      ),
                      h(
                        'div',
                        { style: { display: 'flex', alignItems: 'center', gap: '4px', flexShrink: 0 } },
                        step.gateStatus && step.gateStatus !== 'na'
                          ? h(
                              'span',
                              {
                                style: styles.badge(
                                  step.gateStatus === 'pass'
                                    ? 'ok'
                                    : step.gateStatus === 'fail'
                                      ? 'err'
                                      : 'muted',
                                ),
                              },
                              step.gateStatus === 'pass' ? '门禁✓' : step.gateStatus === 'fail' ? '门禁✗' : '待检',
                            )
                          : null,
                        h('span', { style: styles.badge(stepTone(step.status)) }, step.status),
                      ),
                    ),
                  ),
                ),
        ),
      );
    };

    const renderDriversTab = () => {
      if (!snapshot) return h('div', { style: styles.muted }, '正在读取驱动矩阵…');
      const dm = snapshot.driverMatrix;
      if (!dm || dm.total === 0) {
        return h(
          'div',
          { style: { display: 'flex', flexDirection: 'column', gap: '10px' } },
          renderPinnedSubagentsCard('drv-'),
          renderExecutorStatusCard('drv-'),
          h(
            'div',
            { style: styles.card },
            h('div', { style: styles.cardTitle }, h('span', null, '38 款驱动迁移矩阵')),
            h(
              'div',
              { style: styles.muted },
              snapshot.drvport.installed
                ? '未在工作区检测到平台驱动主数据（.drvport/platforms/d21x.json 或 .drvport/native-inventory.json）。'
                : '尚未安装 drvport 能力包，安装或启动 /hm2b-run 后自动加载 38 款驱动矩阵。',
            ),
          ),
        );
      }

      const migratedCount = dm.verified + (dm.terminalPass ?? 0);
      const pct = Math.min(100, Math.round((migratedCount / Math.max(1, dm.total)) * 100));

      const filteredDrivers = dm.drivers.filter((drv) => {
        if (batchFilter !== 'ALL' && drv.driverClass !== batchFilter) return false;
        if (stageFilter === 'running') return drv.activeShardStatus === 'running';
        if (stageFilter === 'progress') return drv.stage === 'scan' || drv.stage === 'map' || drv.stage === 'rewrite';
        if (stageFilter === 'static') return drv.stage === 'verify_static' || drv.stage === 'built';
        if (stageFilter === 'done') return drv.stage === 'verified' || drv.stage === 'terminal_pass';
        if (stageFilter === 'incomplete') return drv.stage === 'incomplete';
        if (stageFilter === 'skipped') return drv.stage === 'skipped';
        if (stageFilter === 'blocked') return drv.stage === 'blocked';
        if (stageFilter === 'pending') return drv.stage === 'pending';
        return true;
      });

      // Group filtered drivers by batch in C0 -> C1 -> C2 -> C3 order
      const groups: Array<{ cls: DriverClassId; label: string; items: typeof filteredDrivers }> = [];
      for (const batch of dm.batches) {
        const items = filteredDrivers.filter((d) => d.driverClass === batch.driverClass);
        if (items.length > 0) {
          groups.push({ cls: batch.driverClass, label: batch.label, items });
        }
      }

      return h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', gap: '10px' } },
        // Pinned live parallel subagents card at top
        renderPinnedSubagentsCard('drv-'),
        // Compact executor in-flight status (only when this run has a valid driver-batch ledger)
        renderExecutorStatusCard('drv-'),

        // Overall 38-driver summary & C0->C3 batch ladder selector
        h(
          'div',
          { style: styles.card },
          h(
            'div',
            { style: styles.cardTitle },
            h('span', null, `驱动迁移矩阵（共 ${dm.total} 款）`),
            h(
              'span',
              { style: styles.badge(dm.source === 'inventory' ? 'ok' : 'info') },
              dm.source === 'inventory' ? '驱动盘点数据' : '平台主数据',
            ),
          ),
          h(
            'div',
            { style: { display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: '4px', ...styles.muted } },
            h('span', null, `上板或终态通过 ${migratedCount}/${dm.total}（${pct}%）`),
            h(
              'span',
              null,
              `上板PASS ${dm.verified}${dm.terminalPass ? ` · 终态PASS ${dm.terminalPass}` : ''} · 进行中 ${dm.inProgress}${dm.skipped ? ` · 受限跳过 ${dm.skipped}` : ''} · 阻塞 ${dm.blocked} · 待开始 ${dm.pending}`,
            ),
          ),
          dm.migrated !== undefined
            ? h('div', { style: styles.muted }, `迁移核验并注册 ${dm.migrated}/${dm.total} 款（板测另计）`)
            : null,
          dm.levels && (dm.incomplete || dm.levels.l1 || dm.levels.l2 || dm.levels.l3)
            ? h('div', { style: styles.muted }, `各层通过款数  L1 输出 ${dm.levels.l1} · L2 快照 ${dm.levels.l2} · L3 事件 ${dm.levels.l3}`)
            : null,
          dm.incomplete || dm.warnings?.length
            ? h('div', { style: { padding: '8px', backgroundColor: 'rgba(245,158,11,0.10)', borderRadius: '6px', fontSize: '12px' } },
                h('strong', null, dm.incomplete ? `${dm.incomplete} 款待补验，尚未达到全量验收条件` : '验收证据待核对'),
                ...(dm.warnings ?? []).map((message) => h('div', { key: message, style: { marginTop: '3px' } }, message)),
              )
            : null,
          dm.verified === 0 && (dm.terminalPass ?? 0) === 0 && (dm.skipped ?? 0) >= Math.max(10, Math.ceil(dm.total * 0.5))
            ? h(
                'div',
                {
                  style: {
                    padding: '8px 10px',
                    borderRadius: '6px',
                    border: '1px solid rgba(239,68,68,0.35)',
                    backgroundColor: 'rgba(239,68,68,0.14)',
                    color: '#ef4444',
                    fontSize: '12px',
                    fontWeight: 600,
                    marginBottom: '8px',
                  },
                },
                `本轮未验收通过（0/${dm.total} PASS，${dm.skipped} 款跳过）— 严禁视为成功交付，请先排查启动 0 字节 / pinmux 冲突或未完成门禁。`,
              )
            : null,
          h(
            'div',
            { style: styles.progressTrack },
            h('div', {
              style: {
                width: `${pct}%`,
                height: '100%',
                backgroundColor: dm.blocked || dm.incomplete || dm.warnings?.length ? '#f59e0b' : '#10b981',
                transition: 'width 0.25s ease',
              },
            }),
          ),
          // C0 -> C1 -> C2 -> C3 batch order cards
          h(
            'div',
            { style: { display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: '6px', marginTop: '2px' } },
            ...dm.batches.map((b) => {
              const selected = batchFilter === b.driverClass;
              const bDone = b.verified + (b.terminalPass ?? 0);
              return h(
                'button',
                {
                  key: b.driverClass,
                  type: 'button',
                  onClick: () => setBatchFilter(selected ? 'ALL' : b.driverClass),
                  style: {
                    textAlign: 'left',
                    padding: '6px 8px',
                    borderRadius: '6px',
                    cursor: 'pointer',
                    color: 'inherit',
                    border: `1px solid ${selected ? '#3b82f6' : 'var(--dsh-color-border-subtle, rgba(128,128,128,0.22))'}`,
                    backgroundColor: selected
                      ? 'rgba(59,130,246,0.14)'
                      : b.activeWorkers > 0
                        ? 'rgba(59,130,246,0.06)'
                        : 'transparent',
                  },
                },
                h(
                  'div',
                  { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '11.5px', fontWeight: 600 } },
                  h('span', null, `${b.order}. ${b.label}`),
                  b.activeWorkers > 0
                    ? h('span', { style: styles.badge('info') }, `⚡${b.activeWorkers}`)
                    : h('span', { style: styles.muted }, `${bDone}/${b.total}`),
                ),
                h(
                  'div',
                  { style: { ...styles.muted, fontSize: '11px', marginTop: '2px' } },
                  `已通过 ${bDone} · 进行 ${b.inProgress + b.built + b.staticPassed}${b.incomplete ? ` · 待补验 ${b.incomplete}` : ''}${b.skipped ? ` · 跳 ${b.skipped}` : ''}${b.blocked ? ` · 阻 ${b.blocked}` : ''} · 待 ${b.pending}`,
                ),
              );
            }),
          ),
          // Stage filter pills
          h(
            'div',
            { style: { display: 'flex', flexWrap: 'wrap', gap: '4px', marginTop: '2px' } },
            ...(
              [
                ['all', `全部 (${dm.total})`],
                ['running', `⚡运行中 (${dm.drivers.filter((d) => d.activeShardStatus === 'running').length})`],
                ['progress', `改写中 (${dm.inProgress})`],
                ['static', `静态/构建 (${dm.staticPassed + dm.built})`],
                ['done', `已通过 (${migratedCount})`],
                ['incomplete', `待补验 (${dm.incomplete ?? 0})`],
                ['skipped', `受限跳过 (${dm.skipped ?? 0})`],
                ['blocked', `阻塞 (${dm.blocked})`],
                ['pending', `待开始 (${dm.pending})`],
              ] as const
            ).map(([key, label]) =>
              h(
                'button',
                {
                  key,
                  type: 'button',
                  onClick: () => setStageFilter(key),
                  style: {
                    ...styles.btn(stageFilter === key ? 'primary' : 'secondary'),
                    padding: '2px 7px',
                    fontSize: '11px',
                  },
                },
                label,
              ),
            ),
          ),
        ),

        // Driver rows grouped in strict C0 -> C1 -> C2 -> C3 ladder order
        groups.length === 0
          ? h('div', { style: styles.card }, h('div', { style: styles.muted }, '当前筛选条件下没有匹配的驱动。'))
          : h(
              'div',
              { style: { display: 'flex', flexDirection: 'column', gap: '8px' } },
              ...groups.map((grp) =>
                h(
                  'div',
                  { key: grp.cls, style: styles.card },
                  h(
                    'div',
                    { style: styles.cardTitle },
                    h('span', null, `${grp.label}（${grp.items.length} 款）`),
                    h('span', { style: styles.muted }, 'scan · map · rewrite · 纯度 · 构建 · 上板'),
                  ),
                  h(
                    'div',
                    { style: { display: 'flex', flexDirection: 'column', gap: '5px' } },
                    ...grp.items.map((drv) => {
                      const meta = DRIVER_STAGE_META[drv.stage];
                      const isRunning = drv.activeShardStatus === 'running';
                      const batchState = drv.batch;
                      const isBatchNext = Boolean(batchState && dm.batch?.next?.driver === drv.name);
                      const batchNote = batchState ? driverBatchNote(batchState) : '';
                      return h(
                        'div',
                        {
                          key: drv.name,
                          style: {
                            padding: '6px 8px',
                            borderRadius: '6px',
                            border: `1px solid ${isRunning ? 'rgba(59,130,246,0.45)' : isBatchNext ? 'rgba(59,130,246,0.38)' : 'var(--dsh-color-border-subtle, rgba(128,128,128,0.16))'}`,
                            backgroundColor: isRunning
                              ? 'rgba(59,130,246,0.08)'
                              : drv.stage === 'blocked'
                                ? 'rgba(239,68,68,0.06)'
                                : 'rgba(128,128,128,0.03)',
                            display: 'flex',
                            flexDirection: 'column',
                            gap: '4px',
                          },
                        },
                        h(
                          'div',
                          { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '6px' } },
                          h(
                            'div',
                            { style: { display: 'flex', alignItems: 'center', gap: '5px', flexWrap: 'wrap', minWidth: 0 } },
                            h('span', { style: { ...styles.mono, fontWeight: 600, fontSize: '12px' } }, drv.name),
                            h('span', { style: styles.badge('muted') }, drv.verifyLayer),
                            drv.statusBasisLabel && (drv.stage === 'terminal_pass' || drv.stage === 'skipped')
                              ? h('span', { style: styles.muted, title: '终态口径 status_basis' }, drv.statusBasisLabel)
                              : null,
                            typeof drv.rtRefs === 'number'
                              ? h('span', { style: styles.muted }, `rt:${drv.rtRefs}`)
                              : null,
                            typeof drv.durationSec === 'number' && drv.durationSec > 0
                              ? h(
                                  'span',
                                  {
                                    style: styles.muted,
                                    title: drv.durationApprox ? '多驱动分片均摊估算耗时（持久化累计）' : '单驱动精确累计耗时（持久化累计）',
                                  },
                                  `⏱ ${drv.durationApprox ? '~' : ''}${formatDuration(drv.durationSec)}`,
                                )
                              : null,
                            drv.activeShardId
                              ? h(
                                  'span',
                                  { style: styles.badge(isRunning ? 'info' : workerTone(drv.activeShardStatus ?? 'queued')) },
                                  `${isRunning ? '⚡ ' : ''}${drv.activeShardId}${drv.activeShardPhase && isRunning ? ` · ${drv.activeShardPhase}` : ''}`,
                                )
                              : null,
                            batchState
                              ? h(
                                  'span',
                                  {
                                    style: styles.badge(DRIVER_BATCH_STATUS_META[batchState.status].tone),
                                    title: `执行器 ledger 在途状态${isBatchNext ? ' · 当前工作单' : ''}（不代表上板验收）`,
                                  },
                                  `${isBatchNext ? '▶ ' : ''}${DRIVER_BATCH_STATUS_META[batchState.status].label}${driverBatchAttemptSuffix(batchState)}`,
                                )
                              : null,
                          ),
                          h('span', { style: styles.badge(meta.tone) }, meta.label),
                        ),
                        // 6-segment mini lifecycle bar
                        h(
                          'div',
                          { style: { display: 'grid', gridTemplateColumns: 'repeat(6, 1fr)', gap: '3px' } },
                          ...DRIVER_STAGE_SEGMENTS.map((segLabel, idx) => {
                            const segStep = idx + 1;
                            const isSkipped = drv.stage === 'skipped';
                            const isTerminal = drv.stage === 'terminal_pass';
                            const filled = drv.stage !== 'blocked' && !isSkipped && drv.stageIndex >= segStep;
                            const failedSeg = drv.stage === 'blocked' && segStep === drv.stageIndex;
                            const bg = failedSeg
                              ? '#ef4444'
                              : isSkipped
                                ? 'repeating-linear-gradient(45deg, rgba(245,158,11,0.6) 0 3px, rgba(245,158,11,0.22) 3px 6px)'
                                : filled
                                  ? drv.stageIndex >= 4
                                    ? '#10b981'
                                    : '#3b82f6'
                                  : 'rgba(148,163,184,0.22)';
                            return h('div', {
                              key: segLabel,
                              title: isSkipped
                                ? '受限跳过（未完成板级验证）'
                                : isTerminal && segStep === 6
                                  ? '上板（未实测，非板上 PASS）'
                                  : segLabel,
                              style: {
                                height: '4px',
                                borderRadius: '2px',
                                ...(isSkipped ? { backgroundImage: bg, backgroundColor: 'transparent' } : { backgroundColor: bg }),
                              },
                            });
                          }),
                        ),
                        drv.skipReason || drv.blockerSummary || drv.note
                          ? h(
                              'div',
                              {
                                title: drv.coverageReason,
                                style: {
                                  fontSize: '11px',
                                  color:
                                    drv.stage === 'blocked'
                                      ? '#ef4444'
                                      : drv.stage === 'skipped'
                                        ? '#b45309'
                                        : 'var(--dsh-color-text-secondary, rgba(148,163,184,0.9))',
                                },
                              },
                              drv.skipReason || drv.blockerSummary || drv.note,
                            )
                          : null,
                        batchState && batchNote
                          ? h(
                              'div',
                              {
                                title: '执行器 ledger 在途状态（不代表上板验收，不改变驱动矩阵已验收统计）',
                                style: {
                                  fontSize: '11px',
                                  color:
                                    batchState.status === 'compile_failed'
                                      ? '#ef4444'
                                      : batchState.status === 'deferred' || batchState.status === 'hardware_blocked'
                                        ? '#b45309'
                                        : 'var(--dsh-color-text-secondary, rgba(148,163,184,0.9))',
                                },
                              },
                              `执行器：${batchNote}`,
                            )
                          : null,
                      );
                    }),
                  ),
                ),
              ),
            ),
      );
    };

    const renderControlTab = () => {
      const d = snapshot?.drvport;
      return h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', gap: '10px' } },
        // Launch /hm2b-run form
        h(
          'div',
          { style: styles.card },
          h('div', { style: styles.cardTitle }, h('span', null, '启动驱动迁移（/hm2b-run）')),
          h(
            'label',
            { style: styles.muted },
            '平台 ID',
            h('input', {
              style: { ...styles.input, marginTop: '3px' },
              value: platform,
              placeholder: 'd21x',
              onChange: (e: any) => setPlatform(e.target.value),
            }),
          ),
          h(
            'label',
            { style: styles.muted },
            '厂商原始代码链接（含驱动）',
            h('input', {
              style: { ...styles.input, marginTop: '3px' },
              value: vendorUrl,
              placeholder: 'https://gitcode.com/gcw_xMTB3PXk/luban-lite-d21x',
              onChange: (e: any) => setVendorUrl(e.target.value),
            }),
          ),
          h(
            'label',
            { style: styles.muted },
            '目标 LiteOS 代码链接',
            h('input', {
              style: { ...styles.input, marginTop: '3px' },
              value: targetUrl,
              placeholder: 'https://gitcode.com/openharmony/kernel_liteos_m/tree/...',
              onChange: (e: any) => setTargetUrl(e.target.value),
            }),
          ),
          h(
            'div',
            { style: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '6px' } },
            h(
              'label',
              { style: styles.muted },
              '目标驱动 (--drivers)',
              h('input', {
                style: { ...styles.input, marginTop: '3px' },
                value: drivers,
                placeholder: 'gpio,psadc（可选）',
                onChange: (e: any) => setDrivers(e.target.value),
              }),
            ),
            h(
              'label',
              { style: styles.muted },
              '复用基线 (--reuse-baseline)',
              h('input', {
                style: { ...styles.input, marginTop: '3px' },
                value: reuseBaseline,
                placeholder: 'run-id（可选）',
                onChange: (e: any) => setReuseBaseline(e.target.value),
              }),
            ),
          ),
          h(
            'label',
            { style: { display: 'flex', alignItems: 'center', gap: '6px', ...styles.muted, cursor: 'pointer' } },
            h('input', {
              type: 'checkbox',
              checked: allowLocalGates,
              onChange: (e: any) => setAllowLocalGates(Boolean(e.target.checked)),
            }),
            '启用本地平台门禁信任链 (--allow-local-gates)',
          ),
          h(
            'div',
            { style: { display: 'flex', gap: '6px', flexWrap: 'wrap', marginTop: '2px' } },
            h(
              'button',
              {
                type: 'button',
                style: styles.btn('primary'),
                disabled: busy !== null,
                onClick: () =>
                  void runAction('hm2b-run', {
                    kind: 'hm2b-run',
                    platform,
                    vendorSource: vendorUrl,
                    targetSource: targetUrl,
                    drivers: drivers || undefined,
                    reuseBaseline: reuseBaseline || undefined,
                    allowLocalGates,
                  }),
              },
              busy === 'hm2b-run' ? '启动中…' : '启动 23 步迁移',
            ),
            h(
              'button',
              {
                type: 'button',
                style: styles.btn('secondary'),
                disabled: busy !== null,
                onClick: () => void runAction('hm2b-pause', { kind: 'hm2b-pause' }),
              },
              '暂停',
            ),
            h(
              'button',
              {
                type: 'button',
                style: styles.btn('secondary'),
                disabled: busy !== null,
                onClick: () => void runAction('hm2b-resume', { kind: 'hm2b-resume' }),
              },
              '恢复',
            ),
            h(
              'button',
              {
                type: 'button',
                style: styles.btn('secondary'),
                disabled: busy !== null,
                onClick: () => void runAction('hm2b-resume-retry', { kind: 'hm2b-resume', retry: true }),
              },
              '重试失败步',
            ),
            !confirmCancel
              ? h(
                  'button',
                  {
                    type: 'button',
                    style: styles.btn('danger'),
                    disabled: busy !== null,
                    onClick: () => setConfirmCancel(true),
                  },
                  '取消 Run',
                )
              : h(
                  'div',
                  { style: { display: 'flex', alignItems: 'center', gap: '4px' } },
                  h(
                    'button',
                    {
                      type: 'button',
                      style: styles.btn('danger'),
                      disabled: busy !== null,
                      onClick: () => void runAction('hm2b-cancel', { kind: 'hm2b-cancel', confirmed: true }),
                    },
                    '确认取消(不可恢复)',
                  ),
                  h(
                    'button',
                    {
                      type: 'button',
                      style: styles.btn('secondary'),
                      onClick: () => setConfirmCancel(false),
                    },
                    '返回',
                  ),
                ),
          ),
        ),

        // Parallel subagent live monitor & controls
        (() => {
          const p = snapshot?.parallel;
          const wave = p?.activeWave ?? p?.recentWaves?.[0];

          return h(
            'div',
            { style: styles.card },
            h(
              'div',
              { style: styles.cardTitle },
              h('span', null, '并发子代理监控（步骤内分片）'),
              h(
                'span',
                { style: styles.badge(p?.activeWorkers ? 'info' : p?.enabled === true ? 'ok' : 'muted') },
                p?.activeWorkers
                  ? `运行中 ${p.activeWorkers}/${p.effectiveMaxConcurrency}`
                  : p?.enabled === true
                    ? `加速已开启 · 上限 ${p?.effectiveMaxConcurrency ?? 4}`
                    : '默认单代理稳妥模式',
              ),
            ),
            h(
              'div',
              { style: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px' } },
              h(
                'button',
                {
                  type: 'button',
                  style: styles.btn(p?.enabled === true ? 'primary' : 'secondary'),
                  disabled: busy !== null,
                  onClick: () =>
                    void runParallelControl('parallel-toggle', {
                      kind: 'set-config',
                      enabled: p?.enabled !== true,
                    }),
                },
                p?.enabled === true ? '并发已开启（点击切回稳妥模式）' : '并发已关闭（点击开启加速）',
              ),
              h(
                'label',
                { style: { display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: '11.5px' } },
                h('span', { style: styles.muted }, '并发上限'),
                h(
                  'select',
                  {
                    style: { ...styles.input, width: '58px', padding: '3px 6px' },
                    value: String(p?.maxConcurrency ?? 4),
                    disabled: busy !== null,
                    onChange: (e: any) => {
                      const n = Number.parseInt(e.target.value, 10);
                      if (Number.isFinite(n)) {
                        void runParallelControl('parallel-max', { kind: 'set-config', maxConcurrency: n });
                      }
                    },
                  },
                  ...[1, 2, 3, 4, 5, 6, 7, 8].map((n) => h('option', { key: n, value: String(n) }, String(n))),
                ),
              ),
              h(
                'label',
                { style: { display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: '11.5px' } },
                h('span', { style: styles.muted }, '超时'),
                h(
                  'select',
                  {
                    style: { ...styles.input, width: '82px', padding: '3px 6px' },
                    value: String(p?.timeoutSec ?? 2400),
                    disabled: busy !== null,
                    onChange: (e: any) => {
                      const sec = Number(e.target.value);
                      if (Number.isSafeInteger(sec) && (sec === 0 || sec >= 60)) {
                        void runParallelControl('parallel-timeout', { kind: 'set-config', timeoutSec: sec });
                      }
                    },
                  },
                  ...(() => {
                    const presets: Array<[number, string]> = [
                      [0, '不限时'],
                      [600, '600s'],
                      [1200, '1200s'],
                      [1800, '1800s'],
                      [3600, '3600s'],
                      [7200, '7200s'],
                    ];
                    const cur = p?.timeoutSec ?? 2400;
                    if (!presets.some(([v]) => v === cur)) {
                      presets.push([cur, `${cur}s`]);
                    }
                    return presets.map(([val, label]) => h('option', { key: val, value: String(val) }, label));
                  })(),
                ),
              ),
              p?.activeWave
                ? h(
                    'button',
                    {
                      type: 'button',
                      style: styles.btn('danger'),
                      disabled: busy !== null,
                      onClick: () => void runParallelControl('parallel-cancel-wave', { kind: 'cancel-wave' }),
                    },
                    '全部中止',
                  )
                : null,
            ),
            p
              ? h(
                  'div',
                  { style: styles.muted },
                  `Provider: ${p.subagentsAvailable ? p.providerName : '未挂载'} · 宿主上限 ${p.hostMaxConcurrency} · 超时 ${p.timeoutSec === 0 ? '不限时' : `${p.timeoutSec}s`} · 策略 collect_all`,
                )
              : null,
            !wave
              ? h(
                  'div',
                  { style: styles.muted },
                  '默认采用忠实 OpenCode 单代理逐款验收模式（每款独立跑 nm / hal-seq / native-static-check / 增量编译）。如需在 survey / osapi-scan / osapi-map / driver-port / consume 步骤内并行加速，请开启上方开关或执行 /hm2b-parallel on；开启后每波返回仍须主控逐款补跑静态与编译校验。',
                )
              : h(
                  'div',
                  { style: { display: 'flex', flexDirection: 'column', gap: '6px' } },
                  h(
                    'div',
                    {
                      style: {
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        flexWrap: 'wrap',
                        gap: '4px',
                        fontSize: '11.5px',
                      },
                    },
                    h(
                      'span',
                      { style: styles.mono },
                      `${wave.active ? '进行中' : '最近波次'} · step=${wave.stepId} · ${wave.mode}`,
                    ),
                    h(
                      'span',
                      { style: styles.muted },
                      `完成 ${wave.completed}/${wave.total}${wave.blocked ? ` · 阻塞 ${wave.blocked}` : ''}${wave.failed ? ` · 失败 ${wave.failed}` : ''}${wave.aborted ? ` · 中止 ${wave.aborted}` : ''}${wave.totalGuardDenials ? ` · 护栏拦截 ${wave.totalGuardDenials}` : ''}`,
                    ),
                  ),
                  ...wave.auditWarnings.map((warn, idx) =>
                    h(
                      'div',
                      {
                        key: `audit-${idx}`,
                        style: {
                          padding: '4px 6px',
                          borderRadius: '4px',
                          fontSize: '11px',
                          backgroundColor: 'rgba(245,158,11,0.14)',
                          color: '#d97706',
                        },
                      },
                      `⚠ ${warn}`,
                    ),
                  ),
                  ...wave.workers.map((w) => renderWorkerCard(w, 'ctrl-')),
                ),
          );
        })(),

        // Hook traces
        h(
          'div',
          { style: styles.card },
          h(
            'div',
            { style: styles.cardTitle },
            h('span', null, `最近 Hook 轨迹（${snapshot?.hookTraces.length ?? 0}）`),
          ),
          !snapshot || snapshot.hookTraces.length === 0
            ? h('div', { style: styles.muted }, '暂无 `.hm2b/runs/.hooks/trace/dsh.jsonl` 记录。')
            : h(
                'div',
                { style: { display: 'flex', flexDirection: 'column', gap: '4px', maxHeight: '180px', overflowY: 'auto' } },
                ...[...snapshot.hookTraces].reverse().slice(0, 15).map((tr, i) =>
                  h(
                    'div',
                    {
                      key: `${tr.time}-${i}`,
                      style: {
                        display: 'flex',
                        justifyContent: 'space-between',
                        gap: '6px',
                        fontSize: '11px',
                        padding: '3px 6px',
                        borderRadius: '4px',
                        backgroundColor: 'rgba(128,128,128,0.06)',
                      },
                    },
                    h(
                      'span',
                      { style: styles.mono },
                      `${tr.hook}${tr.toolName ? `(${tr.toolName})` : ''}${tr.stepId ? ` · ${tr.stepId}` : ''}`,
                    ),
                    h(
                      'span',
                      { style: styles.badge(tr.delivered ? 'info' : 'muted') },
                      tr.reason || (tr.delivered ? 'delivered' : 'pass'),
                    ),
                  ),
                ),
              ),
        ),

        // Evidence files
        h(
          'div',
          { style: styles.card },
          h('div', { style: styles.cardTitle }, h('span', null, `工作区证据与报告（${d?.evidencePaths.length ?? 0}）`)),
          !d || d.evidencePaths.length === 0
            ? h('div', { style: styles.muted }, '暂无已生成的证据/报告文件。')
            : h(
                'div',
                { style: { display: 'flex', flexDirection: 'column', gap: '3px' } },
                ...d.evidencePaths.map((p) => h('div', { key: p, style: styles.mono }, p)),
              ),
        ),
      );
    };

    const renderWslTab = () => {
      const env = snapshot?.envReport;
      return h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', gap: '10px' } },
        h(
          'div',
          { style: styles.card },
          h(
            'div',
            { style: styles.cardTitle },
            h('span', null, 'WSL 透明桥接绑定'),
            h('span', { style: styles.badge(snapshot?.target.mode === 'wsl' ? 'info' : 'ok') }, snapshot?.target.source ?? '-'),
          ),
          h(
            'label',
            { style: styles.muted },
            'WSL 发行版',
            snapshot && snapshot.wslDistros.length > 0
              ? h(
                  'select',
                  {
                    style: { ...styles.input, marginTop: '3px' },
                    value: wslDistroInput,
                    onChange: (e: any) => setWslDistroInput(e.target.value),
                  },
                  ...snapshot.wslDistros.map((d) =>
                    h('option', { key: d.name, value: d.name }, `${d.isDefault ? '★ ' : ''}${d.name} (${d.state}, WSL${d.version})`),
                  ),
                )
              : h('input', {
                  style: { ...styles.input, marginTop: '3px' },
                  value: wslDistroInput,
                  placeholder: 'Ubuntu-24.04',
                  onChange: (e: any) => setWslDistroInput(e.target.value),
                }),
          ),
          h(
            'label',
            { style: styles.muted },
            'WSL Linux 工作目录（建议 ext4 路径，如 ~/work/d21x）',
            h('input', {
              style: { ...styles.input, marginTop: '3px' },
              value: wslDirInput,
              placeholder: '~/dsh-drvport/d21x',
              onChange: (e: any) => setWslDirInput(e.target.value),
            }),
          ),
          h(
            'div',
            { style: { display: 'flex', gap: '6px', flexWrap: 'wrap' } },
            h(
              'button',
              {
                type: 'button',
                style: styles.btn('primary'),
                disabled: busy !== null,
                onClick: () => void handleSaveWsl(),
              },
              busy === 'save-wsl' ? '保存中…' : '保存绑定',
            ),
            h(
              'button',
              {
                type: 'button',
                style: styles.btn('secondary'),
                disabled: busy !== null,
                onClick: () => void handleEnvCheck(),
              },
              busy === 'env-check' ? '检测中…' : '一键环境 & d21x 自检',
            ),
            h(
              'button',
              {
                type: 'button',
                style: styles.btn('secondary'),
                disabled: busy !== null,
                onClick: () => void handleInstallPack(false),
              },
              busy === 'install-pack' ? '安装中…' : '安装/校验能力包',
            ),
          ),
        ),

        // Env report card
        h(
          'div',
          { style: styles.card },
          h(
            'div',
            { style: styles.cardTitle },
            h('span', null, '环境自检结果'),
            env ? h('span', { style: styles.badge(env.ok ? 'ok' : 'warn') }, env.ok ? '就绪' : '存在缺项') : null,
          ),
          !env
            ? h('div', { style: styles.muted }, '点击上方「一键环境 & d21x 自检」运行检测。')
            : h(
                'div',
                { style: { display: 'flex', flexDirection: 'column', gap: '4px' } },
                ...[
                  ['OS', env.os ? `${env.os} (${env.kernel ?? '-'})` : '-'],
                  ['Node.js', env.node || '未安装'],
                  ['Git', env.git || '未安装'],
                  ['Python2 / Python3', `${env.python2 || '缺失'} / ${env.python3 || '缺失'}`],
                  ['SCons', env.scons || '未检测到'],
                  ['RISC-V GCC', env.riscvGcc || '未在 PATH 中（构建阶段从 SDK 解压）'],
                  ['drvport 能力包', env.drvportInstalled ? '已安装' : '未安装'],
                  [
                    'platform check d21x',
                    env.platformCheckOk === undefined ? '未运行' : env.platformCheckOk ? 'PASS' : 'FAIL',
                  ],
                ].map(([k, v]) =>
                  h(
                    'div',
                    { key: k, style: { display: 'flex', justifyContent: 'space-between', gap: '8px' } },
                    h('span', { style: styles.muted }, k),
                    h('span', { style: styles.mono }, v),
                  ),
                ),
                env.platformCheckOutput
                  ? h('pre', { style: { ...styles.pre, marginTop: '6px' } }, env.platformCheckOutput)
                  : null,
              ),
        ),
      );
    };

    const renderSerialTab = () => {
      const s = snapshot?.serial;
      return h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', gap: '10px' } },
        h(
          'div',
          { style: styles.card },
          h(
            'div',
            { style: styles.cardTitle },
            h('span', null, `宿主机串口列表（${s?.ports.length ?? 0}）`),
            h(
              'button',
              { type: 'button', style: styles.btn('secondary'), disabled: loading, onClick: () => void loadSnapshot({ forceRefresh: true }) },
              loading ? '扫描中…' : '刷新串口',
            ),
          ),
          !s || s.ports.length === 0
            ? h('div', { style: styles.muted }, s?.error || '未检测到可用 COM/TTY 串口设备。')
            : h(
                'div',
                { style: { display: 'flex', flexDirection: 'column', gap: '4px' } },
                ...s.ports.map((p) =>
                  h(
                    'div',
                    {
                      key: p.port,
                      style: {
                        display: 'flex',
                        justifyContent: 'space-between',
                        gap: '8px',
                        padding: '5px 7px',
                        borderRadius: '6px',
                        backgroundColor: 'rgba(128,128,128,0.06)',
                      },
                    },
                    h('strong', { style: styles.mono }, p.port),
                    h('span', { style: styles.muted }, p.description),
                  ),
                ),
              ),
        ),

        h(
          'div',
          { style: styles.card },
          h('div', { style: styles.cardTitle }, h('span', null, `最近镜像产物（${s?.recentImages.length ?? 0}）`)),
          !s || s.recentImages.length === 0
            ? h('div', { style: styles.muted }, '暂无 `tmp/img/*.img` 归档镜像。')
            : h(
                'div',
                { style: { display: 'flex', flexDirection: 'column', gap: '4px' } },
                ...s.recentImages.map((img) =>
                  h(
                    'div',
                    { key: img.path, style: { display: 'flex', justifyContent: 'space-between', gap: '8px' } },
                    h('span', { style: styles.mono }, img.name),
                    h(
                      'span',
                      { style: styles.muted },
                      img.sizeBytes ? `${(img.sizeBytes / 1024 / 1024).toFixed(1)} MB` : '-',
                    ),
                  ),
                ),
              ),
        ),

        h(
          'div',
          { style: styles.card },
          h('div', { style: styles.cardTitle }, h('span', null, `最近串口日志（${s?.recentLogs.length ?? 0}）`)),
          !s || s.recentLogs.length === 0
            ? h('div', { style: styles.muted }, '暂无串口日志记录（支持扫描工作区与 C:\\Users\\Public\\uartlog\\）。')
            : h(
                'div',
                { style: { display: 'flex', flexDirection: 'column', gap: '4px' } },
                ...s.recentLogs.map((log) =>
                  h(
                    'div',
                    { key: log.path, style: { display: 'flex', justifyContent: 'space-between', gap: '8px' } },
                    h('span', { style: styles.mono }, log.name),
                    h('span', { style: styles.muted }, log.mtimeIso ? log.mtimeIso.slice(11, 19) : '-'),
                  ),
                ),
              ),
        ),
      );
    };

    return h(
      'div',
      { style: styles.root, 'data-deveco-panel': 'drvport' },
      // Top header
      h(
        'div',
        { style: styles.header },
        h(
          'div',
          { style: styles.headerTop },
          h(
            'div',
            { style: styles.titleGroup },
            h('span', { style: styles.title }, 'DevEco 驱动迁移'),
            h('span', { style: styles.badge(snapshot?.target.mode === 'wsl' ? 'info' : 'ok') }, targetLabel),
            snapshot?.parallel && snapshot.parallel.activeWorkers > 0
              ? h(
                  'span',
                  { style: styles.badge('info') },
                  `并行 ${snapshot.parallel.activeWorkers}/${snapshot.parallel.effectiveMaxConcurrency}`,
                )
              : null,
          ),
          h(
            'button',
            {
              type: 'button',
              style: styles.btn('secondary'),
              disabled: loading,
              onClick: () => void loadSnapshot({ forceRefresh: true }),
            },
            loading ? '刷新中…' : '刷新',
          ),
        ),
        snapshot
          ? h(
              'div',
              { style: { ...styles.muted, ...styles.mono } },
              snapshot.target.linuxWorkdir,
            )
          : null,
        notice
          ? h(
              'div',
              {
                style: {
                  padding: '5px 8px',
                  borderRadius: '6px',
                  fontSize: '11.5px',
                  backgroundColor: notice.ok ? 'rgba(16,185,129,0.14)' : 'rgba(239,68,68,0.14)',
                  color: notice.ok ? '#10b981' : '#ef4444',
                },
              },
              notice.text,
            )
          : null,
      ),

      // Sub-tab bar
      h(
        'div',
        { style: styles.tabBar },
        ...(
          [
            ['pipeline', '总览与流水线'],
            [
              'drivers',
              snapshot?.driverMatrix && snapshot.driverMatrix.total > 0
                ? `驱动矩阵 (${snapshot.driverMatrix.verified + (snapshot.driverMatrix.terminalPass ?? 0)}/${snapshot.driverMatrix.total})`
                : '驱动矩阵',
            ],
            [
              'control',
              snapshot?.parallel && snapshot.parallel.activeWorkers > 0
                ? `控制与证据 (${snapshot.parallel.activeWorkers})`
                : '控制与证据',
            ],
            ['wsl', 'WSL 环境'],
            ['serial', '串口与烧录'],
          ] as const
        ).map(([id, label]) =>
          h(
            'button',
            {
              key: id,
              type: 'button',
              style: styles.tabBtn(activeTab === id),
              onClick: () => setActiveTab(id),
            },
            label,
          ),
        ),
      ),

      // Body
      h(
        'div',
        { style: styles.body },
        activeTab === 'pipeline'
          ? renderPipelineTab()
          : activeTab === 'drivers'
            ? renderDriversTab()
            : activeTab === 'control'
              ? renderControlTab()
              : activeTab === 'wsl'
                ? renderWslTab()
                : renderSerialTab(),
      ),
    );
  }

  // Wrap in a React ErrorBoundary when React.Component is available so a runtime error
  // inside the sidebar can never blank out or freeze DSH Desktop.
  if (typeof React.Component === 'function') {
    const BaseComponent = React.Component as unknown as new (props: any) => {
      props: any;
      state: { error: Error | null };
      setState: (s: { error: Error | null }) => void;
    };
    class PanelErrorBoundary extends BaseComponent {
      static getDerivedStateFromError(error: Error) {
        return { error };
      }
      constructor(props: any) {
        super(props);
        this.state = { error: null };
      }
      render() {
        if (this.state.error) {
          return h(
            'div',
            { style: { ...styles.root, padding: '14px', gap: '8px' } },
            h('div', { style: { fontWeight: 600, color: '#ef4444' } }, 'DevEco 驱动迁移控制台渲染异常'),
            h('pre', { style: styles.pre }, this.state.error.message || String(this.state.error)),
            h(
              'button',
              {
                type: 'button',
                style: styles.btn('primary'),
                onClick: () => this.setState({ error: null }),
              },
              '重试渲染',
            ),
          );
        }
        return h(DrvportSidebarPanelInner, this.props);
      }
    }
    return function DrvportSidebarPanel(props: any) {
      return h(PanelErrorBoundary, props);
    };
  }

  return DrvportSidebarPanelInner;
}
