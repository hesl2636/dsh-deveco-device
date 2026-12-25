/**
 * Shared Host ↔ Client data contracts for the native DSH Right Sidebar Panel
 * (`dsh-deveco-device` drvport / WSL / serial console).
 */

export type PipelineStageId = 'analysis' | 'migration' | 'validation';

export interface PipelineStepItem {
  id: string;
  title: string;
  stage: PipelineStageId;
  status: 'pending' | 'active' | 'done' | 'failed' | 'skipped' | 'paused';
  agent?: string;
  durationSec?: number;
  gateStatus?: 'pass' | 'fail' | 'pending' | 'na';
  gateSummary?: string;
  note?: string;
}

export interface PipelineStageSummary {
  id: PipelineStageId;
  label: string;
  total: number;
  done: number;
  active: number;
  failed: number;
}

export interface HookTraceEntry {
  time: string;
  hook: string;
  runId?: string | null;
  stepId?: string | null;
  delivered?: boolean;
  reason?: string | null;
  toolName?: string | null;
}

export interface SerialPortItem {
  port: string;
  description: string;
  hwid?: string;
}

export interface BurnArtifactSummary {
  name: string;
  path: string;
  sizeBytes?: number;
  mtimeIso?: string;
}

export type ParallelWorkerMode = 'readonly' | 'scoped_write';

export type ParallelWorkerStatus = 'queued' | 'running' | 'completed' | 'blocked' | 'failed' | 'aborted' | 'timed_out';

export type ParallelWorkerPhase =
  | 'queued'
  | 'reading'
  | 'scanning'
  | 'mapping'
  | 'rewriting'
  | 'reporting'
  | 'done'
  | 'failed';

export interface ParallelWorkerActivityEntry {
  time: string;
  tool: string;
  summary: string;
  path?: string;
  denied?: boolean;
}

export interface ParallelWorkerSnapshot {
  shardId: string;
  label: string;
  childSessionId?: string;
  status: ParallelWorkerStatus;
  phase?: ParallelWorkerPhase;
  phaseLabel?: string;
  drivers: string[];
  writePaths: string[];
  elapsedSec: number;
  toolCalls?: number;
  editedFiles?: string[];
  lastAction?: string;
  lastFile?: string;
  activities?: ParallelWorkerActivityEntry[];
  guardDenials: number;
  lastDenialReason?: string;
  summary?: string;
  error?: string;
  warnings?: string[];
}

export interface ParallelWaveSnapshot {
  waveId: string;
  runId?: string;
  stepId: string;
  mode: ParallelWorkerMode;
  concurrency: number;
  startedAt: string;
  finishedAt?: string;
  active: boolean;
  total: number;
  running: number;
  completed: number;
  blocked: number;
  failed: number;
  aborted: number;
  totalGuardDenials: number;
  auditWarnings: string[];
  workers: ParallelWorkerSnapshot[];
}

export interface ParallelPanelState {
  enabled: boolean;
  maxConcurrency: number;
  effectiveMaxConcurrency: number;
  hostMaxConcurrency: number;
  timeoutSec: number;
  subagentsAvailable: boolean;
  providerName?: string;
  activeWorkers: number;
  activeWave?: ParallelWaveSnapshot;
  recentWaves: ParallelWaveSnapshot[];
}

export type ParallelControlRequest =
  | {
      kind: 'set-config';
      enabled?: boolean;
      maxConcurrency?: number;
      timeoutSec?: number;
    }
  | {
      kind: 'cancel-worker';
      shardId: string;
    }
  | {
      kind: 'cancel-wave';
    };

export function isParallelControlRequest(value: unknown): value is ParallelControlRequest {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const req = value as Record<string, unknown>;
  const keys = Object.keys(req);
  if (req.kind === 'cancel-wave') return keys.length === 1;
  if (req.kind === 'cancel-worker') {
    return keys.length === 2 && typeof req.shardId === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,31}$/.test(req.shardId);
  }
  if (req.kind !== 'set-config' || keys.length < 2) return false;
  return keys.every(key => {
    const v = req[key];
    if (key === 'kind') return true;
    if (key === 'enabled') return typeof v === 'boolean';
    if (typeof v !== 'number' || !Number.isInteger(v)) return false;
    if (key === 'maxConcurrency') return v >= 1 && v <= 8;
    return key === 'timeoutSec' && (v === 0 || (v >= 60 && v <= Number.MAX_SAFE_INTEGER));
  });
}

export interface ParallelControlResponse {
  ok: boolean;
  message: string;
}

export type DriverLifecycleStage =
  | 'pending'
  | 'scan'
  | 'map'
  | 'rewrite'
  | 'verify_static'
  | 'built'
  | 'verified'
  | 'terminal_pass'
  | 'incomplete'
  | 'skipped'
  | 'blocked';

export type DriverClassId = 'C0' | 'C1' | 'C2' | 'C3' | 'other';
export type DriverVerifyLayer = 'T1' | 'T2' | 'T3' | 'unknown';

export interface DriverMatrixItem {
  name: string;
  driverClass: DriverClassId;
  verifyLayer: DriverVerifyLayer;
  batchOrder: number;
  batchLabel: string;
  stage: DriverLifecycleStage;
  stageIndex: number;
  files?: number;
  loc?: number;
  rtRefs?: number;
  nativeFiles?: string[];
  purityPass?: boolean;
  halSeqPass?: boolean;
  boardPass?: boolean;
  /** Original explanation retained for auditing a misclassified terminal row. */
  coverageReason?: string;
  /** Cumulative seconds spent across completed parallel waves (plus active wave). */
  durationSec?: number;
  /** True when duration includes a pro-rated share from a multi-driver shard. */
  durationApprox?: boolean;
  durationByStep?: Record<string, number>;
  /** Final-state basis from `.drvport/native-final-state.json` (e.g. `env_limited_recorded`, `t2_build_only`). */
  statusBasis?: string;
  /** Human-readable label for `statusBasis` (e.g. T2 仅构建与 HAL 审查). */
  statusBasisLabel?: string;
  /** Human-readable reason when `stage === 'skipped'` (hardware/vendor-source limitation). */
  skipReason?: string;
  /** Concise blocker summary when `stage === 'blocked'` or a shard reported blockers. */
  blockerSummary?: string;
  activeShardId?: string;
  activeShardStatus?: ParallelWorkerStatus;
  activeShardPhase?: string;
  /** Optional executor ledger overlay for this driver (in-flight status; never changes `stage`). */
  batch?: DriverBatchDriverState;
  note?: string;
}

export interface DriverBatchSummary {
  driverClass: DriverClassId;
  label: string;
  order: number;
  total: number;
  pending: number;
  inProgress: number;
  staticPassed: number;
  built: number;
  verified: number;
  /** Terminal PASS without board A/B evidence (T2/C0/no-CLI bases). */
  terminalPass: number;
  incomplete: number;
  skipped: number;
  blocked: number;
  activeWorkers: number;
}

/**
 * Per-driver executor status from the current run's migration ledger
 * (`logs/hm2b/<run_id>/driver-batch/ledger.json`, schema `dsh.driver-batch-ledger/v1`).
 * This is an in-flight overlay: it never changes the evidence-based `stage` of a matrix row.
 */
export type DriverBatchRunStatus =
  | 'pending'
  | 'needs_author'
  | 'needs_compile'
  | 'compile_failed'
  | 'verified'
  | 'deferred'
  | 'hardware_blocked';

export interface DriverBatchCounts {
  total: number;
  verified: number;
  needs_author: number;
  needs_compile: number;
  compile_failed: number;
  deferred: number;
  hardware_blocked: number;
  pending: number;
}

/** Next work order printed by the executor (`[DSH_NEXT]`), or `null` when the queue is drained. */
export interface DriverBatchNextWork {
  driver: string;
  action: string;
  attempt: number;
  maxAttempts: number;
  failureClass?: string;
  issues: string[];
  files: string[];
  codes: string[];
}

export interface DriverBatchDriverState {
  status: DriverBatchRunStatus;
  attempts: number;
  maxAttempts: number;
  attemptsExhausted: boolean;
  failureClass?: string;
  codes?: string[];
  issues?: string[];
  wave?: string;
  layer?: DriverVerifyLayer;
  lastAttemptAt?: string;
  lastProgressAt?: string;
  updatedAt?: string;
}

/** Sanitized ledger summary bound strictly to the current run. Never counted as board acceptance. */
export interface DriverBatchOverlay {
  runId: string;
  step?: string;
  updatedAt?: string;
  maxAttempts?: number;
  counts: DriverBatchCounts;
  next: DriverBatchNextWork | null;
  deferred: string[];
  hardwareBlocked: string[];
  ledgerPath: string;
}

export interface DriverMatrixState {
  /** Same drivers verified by both migration steps and registered at integration. */
  migrated?: number;
  source: 'inventory' | 'platform-master' | 'none';
  total: number;
  verified: number;
  built: number;
  staticPassed: number;
  inProgress: number;
  /** Terminal PASS without board A/B evidence (T2/C0/no-CLI bases). */
  terminalPass: number;
  incomplete: number;
  warnings: string[];
  /** Distinct drivers with a measured result at each layer, independent of acceptance. */
  levels: { l1: number; l2: number; l3: number };
  skipped: number;
  blocked: number;
  pending: number;
  batches: DriverBatchSummary[];
  drivers: DriverMatrixItem[];
  /** Optional executor ledger overlay for the current run; absent when no valid ledger exists. */
  batch?: DriverBatchOverlay;
}

export interface DashboardSnapshot {
  generatedAt: string;
  sessionId: string;
  hostWorkspaceDir: string;
  target: {
    mode: 'wsl' | 'local';
    distro?: string;
    linuxWorkdir: string;
    uncPath?: string;
    source: string;
  };
  wslDistros: Array<{
    name: string;
    state: string;
    version: number;
    isDefault: boolean;
  }>;
  drvport: {
    installed: boolean;
    engine?: string;
    bundle?: string;
    hasActiveRun: boolean;
    runId?: string;
    runStatus?: string;
    platform?: string;
    vendorSource?: string;
    targetSource?: string;
    drivers?: string[];
    currentStepId?: string;
    currentStepTitle?: string;
    currentStage?: PipelineStageId;
    waitingForUser?: boolean;
    waitReasonCode?: string;
    waitNote?: string;
    elapsedSec?: number;
    lastActivityAt?: string;
    lastActivitySource?: string;
    taskExcerpt?: string;
    stages: PipelineStageSummary[];
    steps: PipelineStepItem[];
    gatesTotal: number;
    gatesPassed: number;
    gatesFailed: number;
    lastRejection?: {
      stepId?: string;
      message?: string;
      stderrTail?: string;
    };
    evidencePaths: string[];
    rawStatusText?: string;
  };
  hookTraces: HookTraceEntry[];
  envReport?: {
    ok: boolean;
    checkedAt: string;
    os?: string;
    kernel?: string;
    node?: string | null;
    git?: string | null;
    python2?: string | null;
    python3?: string | null;
    scons?: string | null;
    riscvGcc?: string | null;
    drvportInstalled: boolean;
    platformCheckOk?: boolean;
    platformCheckOutput?: string;
    error?: string;
  };
  serial: {
    ports: SerialPortItem[];
    recentImages: BurnArtifactSummary[];
    recentLogs: BurnArtifactSummary[];
    error?: string;
  };
  parallel?: ParallelPanelState;
  driverMatrix?: DriverMatrixState;
}

export type PanelActionRequest =
  | {
      kind: 'hm2b-run';
      platform: string;
      vendorSource?: string;
      targetSource?: string;
      drivers?: string;
      reuseBaseline?: string;
      allowLocalGates?: boolean;
      newRun?: boolean;
    }
  | {
      kind: 'hm2b-pause';
      waitForUser?: boolean;
      reasonCode?: string;
      note?: string;
    }
  | {
      kind: 'hm2b-resume';
      retry?: boolean;
    }
  | {
      kind: 'hm2b-cancel';
      confirmed: boolean;
    };

export interface PanelActionResponse {
  ok: boolean;
  message: string;
  commandLine?: string;
}

export type PanelWatchFrame =
  | { kind: 'ready'; sessionId: string }
  | { kind: 'open-panel'; sessionId: string; reason: 'hm2b-run' | 'hm2b-ui' }
  | { kind: 'refresh'; sessionId: string; reason?: string }
  | {
      kind: 'command-result';
      sessionId: string;
      commandName: string;
      resultKind: 'success' | 'error';
      text: string;
    };
