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

export type ParallelWorkerStatus = 'queued' | 'running' | 'completed' | 'failed' | 'aborted' | 'timed_out';

export interface ParallelWorkerSnapshot {
  shardId: string;
  label: string;
  childSessionId?: string;
  status: ParallelWorkerStatus;
  drivers: string[];
  writePaths: string[];
  elapsedSec: number;
  guardDenials: number;
  lastDenialReason?: string;
  summary?: string;
  error?: string;
  warnings?: string[];
}

export interface ParallelWaveSnapshot {
  waveId: string;
  stepId: string;
  mode: ParallelWorkerMode;
  concurrency: number;
  startedAt: string;
  finishedAt?: string;
  active: boolean;
  total: number;
  running: number;
  completed: number;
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

export interface ParallelControlResponse {
  ok: boolean;
  message: string;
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
  | { kind: 'refresh'; sessionId: string; reason?: string };
