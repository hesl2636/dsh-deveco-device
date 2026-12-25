/**
 * Pure read-only 38-driver progress matrix synthesizer for the DSH Right Sidebar Panel.
 *
 * Combines verified workspace truth artifacts (without modifying any verbatim drvport pack file):
 * 1. `.drvport/platforms/<platform>.json` (`evidence.nativeSurvey.masterData` → 38 drivers C0-C3 × T1-T3)
 * 2. `.drvport/native-inventory.json` (actual files, loc, rt_* reference counts)
 * 3. Archived `hm2b.evidence/v2` step envelopes from `.hm2b/runs/<run_id>/evidence/<step>.json`
 *    (validated for schema, run_id, platform, step, and real `done` step status — never `skipped`)
 * 4. Current-run workspace artifacts (`logs/scan/<x>.txt`, `logs/map/*`, `logs/halseq/<x>.json`, `drv_<x>_native.*`)
 * 5. Live `ParallelPanelState` scoped strictly to the matching `runId` & `stepId`, matching edited files per driver
 */
import {
  HARDWARE_BLOCKER_KINDS, SOFTWARE_INCOMPLETE_RE, boardResults, classifyBlocker, coverageWarnings,
  driverName, hasBootChainProof, inferDriverNameFromPath, isCoverageGap, isPlannedSkip,
  looksLikeHardwareReason, migratedDrivers, mismatchedPairs, missingLevels, missingT2Proof, records,
} from '../drvport/coverage.js';
export { inferDriverNameFromPath } from '../drvport/coverage.js';
import type {
  DriverBatchCounts,
  DriverBatchDriverState,
  DriverBatchNextWork,
  DriverBatchOverlay,
  DriverBatchRunStatus,
  DriverBatchSummary,
  DriverClassId,
  DriverLifecycleStage,
  DriverMatrixItem,
  DriverMatrixState,
  DriverVerifyLayer,
  ParallelPanelState,
  PipelineStepItem,
} from './types.js';

export interface FinalStateRowProbe {
  driver: string;
  verdict?: string;
  statusBasis?: string;
  reason?: string;
  /** Structured blocker kind from the shared §5 classification (`hardware_missing`, `board_variant`, ...). */
  kind?: string;
  purity?: string;
  equivalence?: string;
  evidence?: string[];
  layer?: string;
}

export interface DriverTelemetryProbe {
  schema?: string;
  run_id?: string;
  drivers?: Record<
    string,
    {
      totalSec?: number;
      exactSec?: number;
      sharedSec?: number;
      byStep?: Record<string, number>;
      waves?: number;
      lastStatus?: string;
      lastBlockers?: string[];
    }
  >;
}

export interface DriverProbePayload {
  masterData?: Record<string, { class?: string; verify?: string }>;
  inventory?: Array<{
    name: string;
    class?: string;
    verify?: string;
    files?: number;
    loc?: number;
    rtRefs?: number;
  }>;
  scanDrivers?: string[];
  mapDrivers?: string[];
  halseq?: Record<string, 'pass' | 'fail'>;
  nativeFilesByDriver?: Record<string, string[]>;
  /** Archived, schema/run/platform/step-validated facts from `.hm2b/runs/<runId>/evidence/<step>.json`. */
  stepFacts?: Record<string, Record<string, unknown>>;
  /** Validated `.drvport/native-final-state.json` rows for SKIP / PASS终态口径. */
  finalStates?: FinalStateRowProbe[];
  /** Persisted per-driver duration telemetry from `.hm2b/runs/.hooks/telemetry-<runId>.json`. */
  telemetry?: DriverTelemetryProbe | null;
  /**
   * Raw executor ledger read by the snapshot probe from the CURRENT run only
   * (`logs/hm2b/<runId>/driver-batch[/<step>]/ledger.json`). Untrusted until sanitized here.
   */
  ledger?: unknown;
  /** Workspace-relative path the probe read `ledger` from (for display/tooltip). */
  ledgerPath?: string;
}

const STATUS_BASIS_LABELS: Record<string, string> = {
  board_ab_pass: '板上 A/B 实测通过',
  env_limited_recorded: '硬件/环境受限已留痕',
  t2_build_only: 'T2 仅构建与 HAL 审查',
  c0_absorb_no_axis: 'C0 收编零改写',
  no_cli_face: '无 CLI 测试面',
  mini_native_boot_chain: 'mini-native 独立变体启动链',
};
const STATUS_BASES = new Set(Object.keys(STATUS_BASIS_LABELS));

const DRIVER_BATCH_SCHEMA = 'dsh.driver-batch-ledger/v1';
const DRIVER_BATCH_STATUSES = new Set<DriverBatchRunStatus>([
  'pending',
  'needs_author',
  'needs_compile',
  'compile_failed',
  'verified',
  'deferred',
  'hardware_blocked',
]);
const DRIVER_BATCH_DEFAULT_MAX_ATTEMPTS = 3;

export interface NormalizedDriverBatchLedger {
  overlay: DriverBatchOverlay;
  /** Sanitized per-driver executor state keyed by lowercase driver name. */
  drivers: Record<string, DriverBatchDriverState>;
}

function batchText(value: unknown, maxLength: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return trimmed.length > maxLength ? `${trimmed.slice(0, maxLength)}…` : trimmed;
}

function batchInteger(value: unknown, min: number): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && Number.isInteger(value) && value >= min
    ? value
    : undefined;
}

function batchStringList(value: unknown, maxItems: number, maxLength: number): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    const text = batchText(item, maxLength);
    if (text && !out.includes(text)) out.push(text);
    if (out.length >= maxItems) break;
  }
  return out;
}

function batchIso(value: unknown): string | undefined {
  const text = batchText(value, 64);
  if (!text || !Number.isFinite(Date.parse(text))) return undefined;
  return text;
}

function sanitizeBatchNext(raw: unknown, fallbackMaxAttempts: number): DriverBatchNextWork | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const entry = raw as Record<string, unknown>;
  const driver = batchText(entry.driver, 80)?.toLowerCase();
  if (!driver) return null;
  const maxAttempts =
    batchInteger(entry.max_attempts, 1) ?? batchInteger(entry.maxAttempts, 1) ?? fallbackMaxAttempts;
  const failureClass = batchText(entry.failure_class, 80) ?? batchText(entry.failureClass, 80);
  return {
    driver,
    action: batchText(entry.action, 40) ?? 'author',
    attempt: batchInteger(entry.attempt, 0) ?? 1,
    maxAttempts,
    ...(failureClass ? { failureClass } : {}),
    issues: batchStringList(entry.issues, 8, 300),
    files: batchStringList(entry.files, 12, 240),
    codes: batchStringList(entry.codes, 12, 80),
  };
}

function sanitizeBatchDriver(raw: unknown, fallbackMaxAttempts: number): DriverBatchDriverState | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const entry = raw as Record<string, unknown>;
  const status =
    typeof entry.status === 'string' && DRIVER_BATCH_STATUSES.has(entry.status as DriverBatchRunStatus)
      ? (entry.status as DriverBatchRunStatus)
      : undefined;
  if (!status) return undefined;
  const attempts = batchInteger(entry.attempts, 0) ?? 0;
  const maxAttempts =
    batchInteger(entry.max_attempts, 1) ?? batchInteger(entry.maxAttempts, 1) ?? fallbackMaxAttempts;
  const failureClass = batchText(entry.failure_class, 80) ?? batchText(entry.failureClass, 80);
  const codes = batchStringList(entry.codes, 12, 80);
  const issues = batchStringList(entry.issues, 8, 300);
  const wave = batchText(entry.wave, 32);
  const layerRaw = typeof entry.layer === 'string' ? entry.layer.trim().toUpperCase() : '';
  const layer = layerRaw === 'T1' || layerRaw === 'T2' || layerRaw === 'T3' ? layerRaw : undefined;
  const attemptsExhausted =
    typeof entry.attempts_exhausted === 'boolean' ? entry.attempts_exhausted : status === 'deferred';
  const lastAttemptAt = batchIso(entry.last_attempt_at);
  const lastProgressAt = batchIso(entry.last_progress_at);
  const updatedAt = batchIso(entry.updated_at);
  return {
    status,
    attempts,
    maxAttempts,
    attemptsExhausted,
    ...(failureClass ? { failureClass } : {}),
    ...(codes.length > 0 ? { codes } : {}),
    ...(issues.length > 0 ? { issues } : {}),
    ...(wave ? { wave } : {}),
    ...(layer ? { layer } : {}),
    ...(lastAttemptAt ? { lastAttemptAt } : {}),
    ...(lastProgressAt ? { lastProgressAt } : {}),
    ...(updatedAt ? { updatedAt } : {}),
  };
}

/**
 * Validate and normalize the executor ledger for display.
 *
 * Strictly run-bound: without a known current `runId`, or when the ledger's `run_id` differs
 * (stale/historical file), the ledger is ignored. Schema mismatch, corrupt fields and unknown
 * statuses are dropped rather than surfaced as verified progress. Counts are always re-derived
 * from the sanitized per-driver rows so a torn/corrupt `counts` block can never inflate them.
 */
export function normalizeDriverBatchLedger(
  raw: unknown,
  expectedRunId: string | undefined,
  ledgerPath?: string,
): NormalizedDriverBatchLedger | undefined {
  if (!expectedRunId) return undefined;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const source = raw as Record<string, unknown>;
  if (source.schema !== DRIVER_BATCH_SCHEMA) return undefined;
  const runId = batchText(source.run_id, 120);
  if (!runId || runId !== expectedRunId) return undefined;
  const rawDrivers = source.drivers;
  if (!rawDrivers || typeof rawDrivers !== 'object' || Array.isArray(rawDrivers)) return undefined;
  const maxAttempts =
    batchInteger(source.max_attempts, 1) ??
    batchInteger(source.maxAttempts, 1) ??
    DRIVER_BATCH_DEFAULT_MAX_ATTEMPTS;

  const drivers: Record<string, DriverBatchDriverState> = {};
  for (const [rawName, rawEntry] of Object.entries(rawDrivers as Record<string, unknown>)) {
    const name = rawName.trim().toLowerCase();
    if (!name || !/^[a-z0-9][a-z0-9_.-]*$/.test(name)) continue;
    const state = sanitizeBatchDriver(rawEntry, maxAttempts);
    if (state) drivers[name] = state;
  }
  const names = Object.keys(drivers);
  if (names.length === 0) return undefined;

  const counts: DriverBatchCounts = {
    total: names.length,
    verified: 0,
    needs_author: 0,
    needs_compile: 0,
    compile_failed: 0,
    deferred: 0,
    hardware_blocked: 0,
    pending: 0,
  };
  const deferred: string[] = [];
  const hardwareBlocked: string[] = [];
  for (const name of names) {
    const state = drivers[name];
    counts[state.status] += 1;
    if (state.status === 'deferred') deferred.push(name);
    if (state.status === 'hardware_blocked') hardwareBlocked.push(name);
  }
  // The executor writes these lists sorted; keep panel output deterministic regardless of key order.
  deferred.sort();
  hardwareBlocked.sort();

  const step = batchText(source.step, 40);
  const updatedAt = batchIso(source.updated_at);
  const overlay: DriverBatchOverlay = {
    runId,
    ...(step ? { step } : {}),
    ...(updatedAt ? { updatedAt } : {}),
    maxAttempts,
    counts,
    next: sanitizeBatchNext(source.next, maxAttempts),
    deferred,
    hardwareBlocked,
    ledgerPath: ledgerPath || `logs/hm2b/${runId}/driver-batch/ledger.json`,
  };
  return { overlay, drivers };
}

/**
 * Whether a non-planned closeout SKIP row may be shown as a hardware-limited skip (§5).
 *
 * - Explicit `kind` rows use the shared `classifyBlocker` judgment. Hardware kinds stay hardware
 *   even when the reason does not match the legacy `HARDWARE_REASON_RE` (e.g. new
 *   `unsupported_in_sdk` / `board_variant` wording), as long as the reason is concrete and
 *   carries no software/coverage-gap semantics. This also covers pure closeout tables that omit
 *   evidence paths; when evidence exists the shared helper still applies its syntactic rules.
 * - Historical rows without `kind` keep the legacy hardware-only reason semantics
 *   (`looksLikeHardwareReason`), which stays compatible with old evidence tables that had no
 *   evidence lists. Residual/placeholder/partial/需重写/未完成/coverage-gap wording is software.
 * - The panel is pure matrix data (no project root), so evidence files cannot be stat-checked.
 */
function isHardwareLimitedSkip(
  row: Pick<FinalStateRowProbe, 'kind' | 'reason' | 'evidence'>,
  reason: string,
): boolean {
  if (!reason) return false;
  const kind = typeof row.kind === 'string' ? row.kind.trim().toLowerCase().replace(/[-\s]+/g, '_') : '';
  if (kind) {
    const verdict = classifyBlocker(
      { ...row, kind, reason, evidence: row.evidence ?? [] },
      { checkEvidence: false },
    );
    if (verdict.hardware) return true;
    return (
      (HARDWARE_BLOCKER_KINDS as readonly string[]).includes(kind) &&
      !SOFTWARE_INCOMPLETE_RE.test(reason) &&
      !isCoverageGap(reason)
    );
  }
  return looksLikeHardwareReason(reason);
}

export interface BuildDriverMatrixContext {
  runId?: string;
  currentStepId?: string;
  targetDrivers?: string[];
}

interface SanitizedDriverTelemetry {
  totalSec: number;
  sharedSec: number;
  byStep?: Record<string, number>;
  lastBlockers?: string[];
}

function finiteNonNegative(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
}

/**
 * Strictly validate persisted telemetry before it can influence displayed durations.
 * Invalid entries are dropped; when the caller knows the current run, a telemetry file
 * without an exactly matching run_id is rejected (never mix runs).
 */
function sanitizeTelemetryDrivers(
  telemetry: DriverTelemetryProbe | null | undefined,
  expectedRunId?: string,
): Map<string, SanitizedDriverTelemetry> {
  const out = new Map<string, SanitizedDriverTelemetry>();
  if (!telemetry || telemetry.schema !== 'dsh.drvport.telemetry/v1') return out;
  if (expectedRunId && telemetry.run_id !== expectedRunId) return out;
  const raw = telemetry.drivers;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [rawName, entry] of Object.entries(raw)) {
    const name = rawName.trim().toLowerCase();
    if (!name || !entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const totalSec = finiteNonNegative(entry.totalSec);
    if (totalSec === undefined) continue;
    const sharedSec = finiteNonNegative(entry.sharedSec) ?? 0;
    let byStep: Record<string, number> | undefined;
    if (entry.byStep && typeof entry.byStep === 'object' && !Array.isArray(entry.byStep)) {
      const clean: Record<string, number> = {};
      for (const [step, rawSec] of Object.entries(entry.byStep)) {
        const sec = finiteNonNegative(rawSec);
        if (sec !== undefined) clean[step] = sec;
      }
      if (Object.keys(clean).length > 0) byStep = clean;
    }
    const lastBlockers = Array.isArray(entry.lastBlockers)
      ? entry.lastBlockers.filter((item): item is string => typeof item === 'string' && item.trim().length > 0).slice(0, 4)
      : [];
    out.set(name, {
      totalSec,
      sharedSec,
      ...(byStep ? { byStep } : {}),
      ...(lastBlockers.length > 0 ? { lastBlockers } : {}),
    });
  }
  return out;
}

const BATCH_META: Record<DriverClassId, { order: number; label: string }> = {
  C0: { order: 1, label: 'C0 收编批' },
  C1: { order: 2, label: 'C1 轻框架批' },
  C2: { order: 3, label: 'C2 框架+IPC批' },
  C3: { order: 4, label: 'C3 重度批' },
  other: { order: 5, label: '其他驱动' },
};

const STAGE_INDEX: Record<DriverLifecycleStage, number> = {
  pending: 0,
  scan: 1,
  map: 2,
  rewrite: 3,
  verify_static: 4,
  built: 5,
  verified: 6,
  // Non-board terminal PASS: first five stages are satisfied, board segment stays unfilled.
  terminal_pass: 5,
  incomplete: 0, // resolved from the evidence for this driver
  skipped: 6,
  blocked: 3,
};

function normalizeClass(raw?: string): DriverClassId {
  const up = String(raw ?? '').trim().toUpperCase();
  if (up === 'C0' || up === 'C1' || up === 'C2' || up === 'C3') return up;
  return 'other';
}

function normalizeVerifyLayer(raw?: string): DriverVerifyLayer {
  const up = String(raw ?? '').trim().toUpperCase();
  if (up === 'T1' || up === 'T2' || up === 'T3') return up;
  return 'unknown';
}

function extractDriversFromFactList(raw: unknown, knownDrivers: Set<string>): Set<string> {
  const out = new Set<string>();
  const visit = (item: unknown) => {
    if (typeof item === 'string') {
      const lower = item.trim().toLowerCase();
      if (knownDrivers.has(lower)) {
        out.add(lower);
      } else {
        const inferred = inferDriverNameFromPath(item);
        if (inferred && knownDrivers.has(inferred)) out.add(inferred);
      }
      return;
    }
    if (Array.isArray(item)) {
      for (const el of item) visit(el);
      return;
    }
    if (item && typeof item === 'object') {
      const obj = item as Record<string, unknown>;
      for (const key of ['driver', 'name', 'id', 'path', 'obj', 'file']) {
        if (typeof obj[key] === 'string') visit(obj[key]);
      }
      if (Array.isArray(obj.drivers)) visit(obj.drivers);
    }
  };
  visit(raw);
  return out;
}

export function buildDriverMatrix(
  probe: DriverProbePayload | null | undefined,
  steps: PipelineStepItem[],
  parallel?: ParallelPanelState,
  runCtx?: BuildDriverMatrixContext,
): DriverMatrixState {
  const masterData = probe?.masterData && typeof probe.masterData === 'object' ? probe.masterData : {};
  const inventory = Array.isArray(probe?.inventory) ? probe.inventory : [];
  const scanSet = new Set((probe?.scanDrivers ?? []).map((s) => s.toLowerCase()));
  const mapSet = new Set((probe?.mapDrivers ?? []).map((s) => s.toLowerCase()));
  const halseqMap = probe?.halseq ?? {};
  const nativeFilesByDriver = probe?.nativeFilesByDriver ?? {};
  const stepFacts = probe?.stepFacts ?? {};
  const finalStates = Array.isArray(probe?.finalStates) ? probe.finalStates : [];
  const telemetryDrivers = sanitizeTelemetryDrivers(probe?.telemetry, runCtx?.runId);
  const normalizedBatch = normalizeDriverBatchLedger(probe?.ledger, runCtx?.runId, probe?.ledgerPath);
  const batchDrivers = normalizedBatch?.drivers;

  // Strictly count ONLY genuinely `done` steps — NEVER `skipped`!
  const stepStrictlyDone = new Set(
    steps.filter((s) => s.status === 'done' && s.gateStatus !== 'fail').map((s) => s.id),
  );

  // Build map of driver records from masterData + inventory
  const driverMap = new Map<
    string,
    {
      name: string;
      driverClass: DriverClassId;
      verifyLayer: DriverVerifyLayer;
      files?: number;
      loc?: number;
      rtRefs?: number;
      nativeFiles: Set<string>;
      archivedNativeFiles: Set<string>;
      purityPass?: boolean;
      purityFail?: boolean;
      halSeqPass?: boolean;
      halSeqFail?: boolean;
      builtEvidence?: boolean;
      boardPass?: boolean;
      boardFail?: boolean;
      finalVerdict?: 'PASS' | 'SKIP';
      statusBasis?: string;
      statusBasisLabel?: string;
      skipReason?: string;
      coverageReason?: string;
      missingProof?: string;
      note?: string;
    }
  >();

  const ensureDriver = (rawName: string) => {
    const name = rawName.trim().toLowerCase();
    let rec = driverMap.get(name);
    if (!rec) {
      rec = {
        name,
        driverClass: 'other',
        verifyLayer: 'unknown',
        nativeFiles: new Set<string>(),
        archivedNativeFiles: new Set<string>(),
      };
      driverMap.set(name, rec);
    }
    return rec;
  };

  for (const [name, meta] of Object.entries(masterData)) {
    const rec = ensureDriver(name);
    rec.driverClass = normalizeClass(meta?.class);
    rec.verifyLayer = normalizeVerifyLayer(meta?.verify);
  }

  for (const row of inventory) {
    if (!row?.name) continue;
    const rec = ensureDriver(row.name);
    if (row.class) rec.driverClass = normalizeClass(row.class);
    if (row.verify) rec.verifyLayer = normalizeVerifyLayer(row.verify);
    if (typeof row.files === 'number') rec.files = row.files;
    if (typeof row.loc === 'number') rec.loc = row.loc;
    if (typeof row.rtRefs === 'number') rec.rtRefs = row.rtRefs;
  }

  // Register executor-ledger drivers (current run only) so in-flight rows are not lost
  // when the inventory/master data does not (yet) list them. Merely registering them
  // leaves them at the evidence-derived `pending` stage.
  if (batchDrivers) {
    for (const name of Object.keys(batchDrivers)) ensureDriver(name);
  }

  const knownDrivers = new Set(driverMap.keys());

  // Merge disk-detected native files (signals in-progress rewrite, never purity/build PASS by itself)
  for (const [drv, files] of Object.entries(nativeFilesByDriver)) {
    if (!driverMap.has(drv.toLowerCase()) && Object.keys(masterData).length > 0) continue;
    const rec = ensureDriver(drv);
    for (const f of files) rec.nativeFiles.add(f);
  }

  // Merge fresh current-run logs/halseq (HAL sequence verdict ONLY — never treated as purity PASS!)
  for (const [drv, verdict] of Object.entries(halseqMap)) {
    if (!driverMap.has(drv.toLowerCase()) && Object.keys(masterData).length > 0) continue;
    const rec = ensureDriver(drv);
    if (verdict === 'pass') rec.halSeqPass = true;
    else if (verdict === 'fail') rec.halSeqFail = true;
  }

  // Merge validated archived step facts (`driver-port` native_files / purity / hal_seq / batch)
  const dpFacts = stepStrictlyDone.has('driver-port') ? stepFacts['driver-port'] : undefined;
  const driverPortBatchDrivers = new Set<string>();
  if (dpFacts && typeof dpFacts === 'object') {
    const nf = (dpFacts as { native_files?: unknown }).native_files;
    if (Array.isArray(nf)) {
      for (const entry of nf) {
        const p = typeof entry === 'string' ? entry : (entry as { path?: unknown })?.path;
        if (typeof p !== 'string') continue;
        const drv = inferDriverNameFromPath(p);
        if (drv && driverMap.has(drv)) {
          driverMap.get(drv)!.nativeFiles.add(p);
          driverMap.get(drv)!.archivedNativeFiles.add(p);
          driverPortBatchDrivers.add(drv);
        }
      }
    }

    const purity = (dpFacts as { purity?: unknown }).purity;
    const purityRows = Array.isArray(purity)
      ? purity
      : Array.isArray((purity as { items?: unknown })?.items)
        ? (purity as { items: unknown[] }).items
        : Array.isArray((purity as { files?: unknown })?.files)
          ? (purity as { files: unknown[] }).files
          : Array.isArray((purity as { objects?: unknown })?.objects)
            ? (purity as { objects: unknown[] }).objects
            : [];
    for (const entry of purityRows) {
      if (!entry || typeof entry !== 'object') continue;
      const obj = entry as { driver?: unknown; obj?: unknown; path?: unknown; verdict?: unknown };
      const drv =
        typeof obj.driver === 'string'
          ? obj.driver.toLowerCase()
          : typeof obj.obj === 'string'
            ? inferDriverNameFromPath(obj.obj)
            : typeof obj.path === 'string'
              ? inferDriverNameFromPath(obj.path)
              : null;
      if (!drv || !driverMap.has(drv)) continue;
      const v = String(obj.verdict ?? '').toLowerCase();
      if (v === 'pass') {
        driverMap.get(drv)!.purityPass = true;
        driverPortBatchDrivers.add(drv);
      } else if (v === 'fail') {
        driverMap.get(drv)!.purityFail = true;
      }
    }

    const halSeq = (dpFacts as { hal_seq?: unknown }).hal_seq;
    const halRows = Array.isArray(halSeq)
      ? halSeq
      : Array.isArray((halSeq as { items?: unknown })?.items)
        ? (halSeq as { items: unknown[] }).items
        : Array.isArray((halSeq as { pairs?: unknown })?.pairs)
          ? (halSeq as { pairs: unknown[] }).pairs
          : [];
    for (const entry of halRows) {
      if (!entry || typeof entry !== 'object') continue;
      const obj = entry as { driver?: unknown; native?: unknown; orig?: unknown; verdict?: unknown };
      const drv =
        typeof obj.driver === 'string'
          ? obj.driver.toLowerCase()
          : typeof obj.native === 'string'
            ? inferDriverNameFromPath(obj.native)
            : typeof obj.orig === 'string'
              ? inferDriverNameFromPath(obj.orig)
              : null;
      if (!drv || !driverMap.has(drv)) continue;
      const v = String(obj.verdict ?? '').toLowerCase();
      if (v === 'pass') driverMap.get(drv)!.halSeqPass = true;
      else if (v === 'fail') driverMap.get(drv)!.halSeqFail = true;
    }

    // Batch drivers declared in driver-port facts
    for (const d of extractDriversFromFactList((dpFacts as { batch?: unknown }).batch, knownDrivers)) {
      driverPortBatchDrivers.add(d);
    }
  }

  // Merge validated archived `build` / `integrate` evidence (ONLY when `build` is strictly `done`, never `skipped`)
  const buildStrictlyDone = stepStrictlyDone.has('build');
  const buildFacts = buildStrictlyDone ? stepFacts['build'] : undefined;
  const builtEvidenceDrivers = new Set<string>();
  if (buildStrictlyDone) {
    if (buildFacts && typeof buildFacts === 'object') {
      for (const key of ['drivers', 'native_files', 'objects', 'purity_objects', 'batch', 'built_drivers']) {
        for (const d of extractDriversFromFactList((buildFacts as Record<string, unknown>)[key], knownDrivers)) {
          builtEvidenceDrivers.add(d);
        }
      }
    }
    if (stepStrictlyDone.has('integrate') && stepFacts['integrate']) {
      for (const d of extractDriversFromFactList(stepFacts['integrate'], knownDrivers)) {
        builtEvidenceDrivers.add(d);
      }
    }
    // If build passed with explicit target_drivers or driver-port purity-verified batch drivers, mark ONLY those
    if (builtEvidenceDrivers.size === 0) {
      const targetScope = new Set((runCtx?.targetDrivers ?? []).map((d) => d.trim().toLowerCase()).filter(Boolean));
      for (const drv of driverPortBatchDrivers) {
        const rec = driverMap.get(drv);
        if (rec?.purityPass && !rec.purityFail && (targetScope.size === 0 || targetScope.has(drv))) {
          builtEvidenceDrivers.add(drv);
        }
      }
    }
    for (const drv of builtEvidenceDrivers) {
      const rec = driverMap.get(drv);
      if (rec) rec.builtEvidence = true;
    }
  }

  // Merge validated archived `green-compare` evidence (ONLY when `green-compare` is strictly `done`)
  const gcFacts = stepStrictlyDone.has('green-compare') ? stepFacts['green-compare'] : undefined;
  const results = boardResults(gcFacts?.equivalence);
  const closeoutStrictlyDone = stepStrictlyDone.has('closeout');
  const bootChain = new Set(closeoutStrictlyDone ? finalStates
    .filter((row) => row?.verdict?.toUpperCase() === 'PASS' && row.purity?.toUpperCase() === 'PASS' &&
      STATUS_BASES.has(row.statusBasis ?? '') && hasBootChainProof(row.equivalence, row.evidence))
    .map((row) => row.driver.trim().toLowerCase()) : []);
  const levels = { l1: 0, l2: 0, l3: 0 };
  const cases = stepStrictlyDone.has('cases') ? stepFacts.cases : undefined;
  const unmatched = cases && gcFacts ? mismatchedPairs(cases.ab_runs, gcFacts.equivalence) : new Set<string>();
  for (const drv of unmatched) {
    const rec = driverMap.get(drv);
    if (rec) rec.missingProof = '需核对 cases 与 green-compare 中的场景、双侧日志和快照';
  }
  for (const [drv, result] of results) {
    const rec = driverMap.get(drv);
    if (!rec) continue;
    if (result.failed) {
      rec.boardFail = true;
      continue;
    }
    if (rec.missingProof) continue;
    for (const key of ['l1', 'l2', 'l3'] as const) {
      if (result.passed.has(key.toUpperCase())) levels[key]++;
    }
    const missing = missingLevels(rec.verifyLayer, result);
    if (missing.length) rec.missingProof = '需补测 ' + missing.join('、');
    else if (rec.verifyLayer === 'T3' && !bootChain.has(drv)) rec.missingProof = '需补 mini-native 与启动链验证';
    else rec.boardPass = true;
  }

  // Merge contract-valid final-state rows only after closeout truly passed.
  // - Batches not reached yet are SKIP + purity "pending" (or reason "批次未到…"):
  //   they are a planned state, NOT a hardware/source-limited skip.
  // - Only a terminal PASS whose status_basis is `board_ab_pass` (or real green-compare
  //   board evidence) counts as "上板 PASS"; T2/C0/no-CLI PASS go to `terminal_pass`.
  const portBlockers = new Map(records(dpFacts?.blocked_drivers).map((row) => [driverName(row), row.reason]));
  if (closeoutStrictlyDone) {
    for (const row of finalStates) {
      const drv = typeof row?.driver === 'string' ? row.driver.trim().toLowerCase() : '';
      if (!drv || !driverMap.has(drv)) continue;
      const verdict = typeof row.verdict === 'string' ? row.verdict.trim().toUpperCase() : '';
      const basis = typeof row.statusBasis === 'string' ? row.statusBasis.trim() : '';
      const purity = typeof row.purity === 'string' ? row.purity.trim().toUpperCase() : '';
      const reason = typeof row.reason === 'string' ? row.reason.trim() : '';
      if (verdict !== 'PASS' && verdict !== 'SKIP') continue;
      if (!STATUS_BASES.has(basis)) continue;
      if (verdict === 'PASS' && purity !== 'PASS') continue;
      if (verdict === 'SKIP' && purity !== 'PASS' && purity !== 'PENDING') continue;

      const rec = driverMap.get(drv)!;
      if (verdict === 'SKIP') {
        // Only treat "批次未到…" (or a blank-reason pending row) as a planned unreached item.
        // Any other SKIP must be a hardware-only limitation to render as `skipped` (`受限跳过`);
        // residual/placeholder/partial/需重写/未完成/weak/coverage-gap rows are software gaps.
        const isPlannedUnreached = isPlannedSkip(reason, purity);
        if (isPlannedUnreached) {
          const plannedNote = `终态表：${reason || '批次未到（计划态）'}`;
          rec.note = rec.note ? `${rec.note} · ${plannedNote}` : plannedNote;
          continue;
        }
        if (!reason) continue; // contract: SKIP must carry a reason
        // Contract §5: only a hardware-only limitation (shared classifier / legacy hardware
        // wording) may be isolated as a limited skip. Everything else is a software gap that
        // stays incomplete and goes back to the queue.
        if (!isHardwareLimitedSkip(row, reason)) {
          rec.coverageReason = reason;
          const portBlocker = portBlockers.get(drv);
          if (typeof portBlocker === 'string' && portBlocker.trim()) rec.note = '移植记录：' + portBlocker.trim();
          rec.missingProof = rec.verifyLayer === 'T2'
            ? '需核对构建、启动与 HAL 序列审查记录'
            : rec.verifyLayer === 'T3' ? '需补 mini-native 与启动链验证' : '需按场景计划补测 A/B 和分层判据';
          continue;
        }
        rec.finalVerdict = 'SKIP';
        rec.statusBasis = basis;
        rec.statusBasisLabel = STATUS_BASIS_LABELS[basis];
        rec.skipReason = reason;
      } else {
        // A closeout label cannot override missing levels or an absent pair in
        // a run with archived comparison evidence. Older runs may only have a table.
        if (stepStrictlyDone.has('green-compare') && !results.has(drv) &&
            (basis === 'board_ab_pass' || rec.verifyLayer === 'T1')) {
          rec.missingProof = '缺少本轮 green-compare 的 A/B 判定';
        }
        if (rec.verifyLayer === 'T2') {
          const missing = missingT2Proof(rec.name, rec.driverClass, buildFacts, dpFacts,
            stepStrictlyDone.has('burn') ? stepFacts.burn : undefined);
          if (missing.length) rec.missingProof = '需补 ' + missing.join('、');
        }
        if (rec.verifyLayer === 'T3' && !bootChain.has(drv)) {
          rec.missingProof ??= '需补 mini-native 与启动链验证';
        }
        rec.finalVerdict = 'PASS';
        rec.statusBasis = basis;
        rec.statusBasisLabel = STATUS_BASIS_LABELS[basis];
      }
    }
  }

  // Scope parallel wave overlay strictly to the current runId & stepId so a past wave
  // (e.g. a failed `survey` wave) can NEVER overwrite a later step's PASS!
  const currentRunId = runCtx?.runId;
  const currentStepId = runCtx?.currentStepId;
  const matchesWave = (w: NonNullable<ParallelPanelState['activeWave']> | undefined, requireCurrentStep: boolean) => {
    if (!w) return false;
    if (currentRunId && w.runId && w.runId !== currentRunId) return false;
    if (requireCurrentStep && currentStepId && w.stepId !== currentStepId) return false;
    return true;
  };
  const wave = matchesWave(parallel?.activeWave, false)
    ? parallel?.activeWave
    : matchesWave(parallel?.recentWaves?.[0], true)
      ? parallel?.recentWaves?.[0]
      : undefined;

  const workerByDriver = new Map<
    string,
    {
      shardId: string;
      status: NonNullable<DriverMatrixItem['activeShardStatus']>;
      phaseLabel?: string;
      editedThisDriver: boolean;
      stepId: string;
      liveElapsedShareSec: number;
      liveElapsedApprox: boolean;
      errorSummary?: string;
    }
  >();

  if (wave) {
    for (const w of wave.workers) {
      // Determine which SPECIFIC drivers actually had successful file writes in this shard
      const editedDrivers = new Set<string>();
      for (const ef of w.editedFiles ?? []) {
        const inferred = inferDriverNameFromPath(ef);
        if (inferred) editedDrivers.add(inferred);
      }
      const uniqueShardsDrvs = [...new Set(w.drivers.map((d) => d.trim().toLowerCase()).filter(Boolean))];
      const liveApprox = uniqueShardsDrvs.length > 1;
      const liveShare =
        w.status === 'running' && uniqueShardsDrvs.length > 0
          ? liveApprox
            ? w.elapsedSec / uniqueShardsDrvs.length
            : w.elapsedSec
          : 0;
      for (const drv of uniqueShardsDrvs) {
        if (driverMap.size === 0 || driverMap.has(drv)) {
          ensureDriver(drv);
          const editedThisDriver =
            editedDrivers.has(drv) ||
            (uniqueShardsDrvs.length === 1 && (w.editedFiles?.length ?? 0) > 0);
          workerByDriver.set(drv, {
            shardId: w.shardId,
            status: w.status,
            phaseLabel: w.phaseLabel,
            editedThisDriver,
            stepId: wave.stepId,
            liveElapsedShareSec: liveShare,
            liveElapsedApprox: liveApprox,
            errorSummary: w.error || (w.status === 'blocked' ? w.summary : undefined),
          });
        }
      }
    }
  }

  const osapiScanDone = stepStrictlyDone.has('osapi-scan');
  const osapiMapDone = stepStrictlyDone.has('osapi-map');

  const items: DriverMatrixItem[] = [];
  for (const rec of driverMap.values()) {
    const liveWorker = workerByDriver.get(rec.name);
    const persistedTel = telemetryDrivers.get(rec.name);
    const hasNativeFiles = rec.nativeFiles.size > 0;
    // Static purity PASS requires real `purityPass === true` (NEVER inferred from `halSeqPass` alone!)
    const purityVerified = rec.purityPass === true && !rec.purityFail && !rec.halSeqFail;
    const workerFailedForCurrentStep = Boolean(
      liveWorker &&
        (liveWorker.status === 'blocked' || liveWorker.status === 'failed' || liveWorker.status === 'timed_out'),
    );
    const hasHardFail = Boolean(
      rec.boardFail ||
        rec.purityFail ||
        rec.halSeqFail ||
        (!rec.boardPass && workerFailedForCurrentStep),
    );

    let stage: DriverLifecycleStage = 'pending';
    if (rec.finalVerdict === 'SKIP') {
      stage = 'skipped';
      // A validated terminal SKIP is authoritative, but never silently swallow conflicting evidence.
      const conflicts: string[] = [];
      if (rec.boardFail) conflicts.push('板上失败');
      if (rec.purityFail) conflicts.push('纯度失败');
      if (rec.halSeqFail) conflicts.push('HAL 序列分叉');
      if (workerFailedForCurrentStep) conflicts.push('分片失败');
      if (rec.boardPass) conflicts.push('板上 PASS');
      if (conflicts.length > 0) {
        rec.skipReason = `${rec.skipReason}（注意：当前仍有${conflicts.join('、')}证据，请核对终态豁免依据）`;
      }
    } else if (hasHardFail) {
      stage = 'blocked';
    } else if (rec.missingProof) {
      stage = 'incomplete';
    } else if (rec.boardPass || (rec.finalVerdict === 'PASS' && rec.statusBasis === 'board_ab_pass')) {
      stage = 'verified';
    } else if (rec.finalVerdict === 'PASS') {
      // T2 / C0 / no-CLI terminal PASS: accepted, but NOT a board A/B "上板 PASS".
      stage = 'terminal_pass';
    } else if (rec.builtEvidence && purityVerified) {
      stage = 'built';
    } else if (purityVerified) {
      stage = 'verify_static';
    } else if (hasNativeFiles || (liveWorker?.status === 'running' && liveWorker.editedThisDriver)) {
      stage = 'rewrite';
    } else if (mapSet.has(rec.name) || osapiMapDone) {
      stage = 'map';
    } else if (
      scanSet.has(rec.name) ||
      osapiScanDone ||
      (liveWorker?.status === 'running' && (liveWorker.stepId === 'survey' || liveWorker.stepId === 'osapi-scan'))
    ) {
      stage = 'scan';
    }

    // Aggregate persisted + live running duration
    const persistedTotal = persistedTel?.totalSec ?? 0;
    const liveAdd = liveWorker?.status === 'running' ? liveWorker.liveElapsedShareSec : 0;
    const totalDurationSec = persistedTotal + liveAdd;
    const durationApprox = Boolean(
      (persistedTel?.sharedSec ?? 0) > 0 || (liveAdd > 0 && liveWorker?.liveElapsedApprox),
    );
    const durationByStep =
      persistedTel?.byStep && Object.keys(persistedTel.byStep).length > 0
        ? { ...persistedTel.byStep }
        : undefined;

    const blockerSummary =
      liveWorker?.errorSummary ||
      (Array.isArray(persistedTel?.lastBlockers) && persistedTel.lastBlockers.length > 0 && stage === 'blocked'
        ? persistedTel.lastBlockers[0]
        : undefined);

    const noteParts: string[] = [];
    if (stage === 'incomplete') {
      const passed = results.get(rec.name)?.passed;
      if (passed?.size && !unmatched.has(rec.name)) noteParts.push([...passed].join('、') + ' 已通过');
      if (rec.missingProof) noteParts.push(rec.missingProof);
    }
    if (rec.note) noteParts.push(rec.note);
    if (rec.halSeqPass && !rec.purityPass && stage !== 'skipped') {
      noteParts.push('HAL 序列✓（待纯度门禁）');
    } else if (rec.halSeqFail) {
      noteParts.push('HAL 序列分叉');
    }

    const meta = BATCH_META[rec.driverClass];
    items.push({
      name: rec.name,
      driverClass: rec.driverClass,
      verifyLayer: rec.verifyLayer,
      batchOrder: meta.order,
      batchLabel: meta.label,
      stage,
      stageIndex: stage === 'incomplete'
        ? purityVerified ? (rec.builtEvidence ? 5 : 4) : hasNativeFiles ? 3 : 0
        : STAGE_INDEX[stage],
      ...(rec.files !== undefined ? { files: rec.files } : {}),
      ...(rec.loc !== undefined ? { loc: rec.loc } : {}),
      ...(rec.rtRefs !== undefined ? { rtRefs: rec.rtRefs } : {}),
      ...(rec.nativeFiles.size > 0 ? { nativeFiles: [...rec.nativeFiles].slice(0, 6) } : {}),
      ...(rec.purityPass !== undefined ? { purityPass: rec.purityPass } : {}),
      ...(rec.halSeqPass !== undefined ? { halSeqPass: rec.halSeqPass } : {}),
      ...(rec.boardPass && stage === 'verified' ? { boardPass: true } : {}),
      ...(rec.coverageReason ? { coverageReason: rec.coverageReason } : {}),
      ...(totalDurationSec > 0 ? { durationSec: totalDurationSec, durationApprox } : {}),
      ...(durationByStep ? { durationByStep } : {}),
      ...(rec.statusBasis && stage !== 'incomplete' ? { statusBasis: rec.statusBasis } : {}),
      ...(rec.statusBasisLabel && stage !== 'incomplete' ? { statusBasisLabel: rec.statusBasisLabel } : {}),
      ...(rec.skipReason ? { skipReason: rec.skipReason } : {}),
      ...(blockerSummary ? { blockerSummary } : {}),
      ...(liveWorker
        ? {
            activeShardId: liveWorker.shardId,
            activeShardStatus: liveWorker.status,
            ...(liveWorker.phaseLabel ? { activeShardPhase: liveWorker.phaseLabel } : {}),
          }
        : {}),
      ...(batchDrivers?.[rec.name] ? { batch: batchDrivers[rec.name] } : {}),
      ...(noteParts.length > 0 ? { note: noteParts.join(' · ') } : {}),
    });
  }

  // Sort strictly by batchOrder (C0→C1→C2→C3) then alphabetically for stable UI layout
  items.sort((a, b) => a.batchOrder - b.batchOrder || a.name.localeCompare(b.name));

  const batchGroups = new Map<DriverClassId, DriverMatrixItem[]>();
  for (const item of items) {
    const arr = batchGroups.get(item.driverClass) ?? [];
    arr.push(item);
    batchGroups.set(item.driverClass, arr);
  }

  const batches: DriverBatchSummary[] = (['C0', 'C1', 'C2', 'C3', 'other'] as const)
    .filter((cls) => (batchGroups.get(cls)?.length ?? 0) > 0)
    .map((cls) => {
      const list = batchGroups.get(cls)!;
      const meta = BATCH_META[cls];
      return {
        driverClass: cls,
        label: meta.label,
        order: meta.order,
        total: list.length,
        pending: list.filter((d) => d.stage === 'pending').length,
        inProgress: list.filter((d) => d.stage === 'scan' || d.stage === 'map' || d.stage === 'rewrite').length,
        staticPassed: list.filter((d) => d.stage === 'verify_static').length,
        built: list.filter((d) => d.stage === 'built').length,
        verified: list.filter((d) => d.stage === 'verified').length,
        terminalPass: list.filter((d) => d.stage === 'terminal_pass').length,
        incomplete: list.filter((d) => d.stage === 'incomplete').length,
        skipped: list.filter((d) => d.stage === 'skipped').length,
        blocked: list.filter((d) => d.stage === 'blocked').length,
        activeWorkers: list.filter((d) => d.activeShardStatus === 'running').length,
      };
    });

  const source: DriverMatrixState['source'] =
    inventory.length > 0 ? 'inventory' : Object.keys(masterData).length > 0 ? 'platform-master' : 'none';

  const expected = stepStrictlyDone.has('integrate') ? stepFacts.integrate?.expected_names : null;
  const migration = dpFacts && buildFacts?.migration_coverage && Array.isArray(expected)
    ? migratedDrivers(dpFacts, buildFacts, inventory, expected).length : undefined;
  return {
    source,
    ...(migration !== undefined ? { migrated: migration } : {}),
    total: items.length,
    verified: items.filter((d) => d.stage === 'verified').length,
    built: items.filter((d) => d.stage === 'built').length,
    staticPassed: items.filter((d) => d.stage === 'verify_static').length,
    inProgress: items.filter((d) => d.stage === 'scan' || d.stage === 'map' || d.stage === 'rewrite').length,
    terminalPass: items.filter((d) => d.stage === 'terminal_pass').length,
    incomplete: items.filter((d) => d.stage === 'incomplete').length,
    warnings: coverageWarnings(Object.fromEntries(Object.entries(stepFacts).filter(([id]) => stepStrictlyDone.has(id)))),
    levels,
    skipped: items.filter((d) => d.stage === 'skipped').length,
    blocked: items.filter((d) => d.stage === 'blocked').length,
    pending: items.filter((d) => d.stage === 'pending').length,
    batches,
    drivers: items,
    ...(normalizedBatch ? { batch: normalizedBatch.overlay } : {}),
  };
}
