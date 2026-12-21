/**
 * Pure read-only 38-driver progress matrix synthesizer for the DSH Right Sidebar Panel.
 *
 * Combines workspace truth artifacts (without modifying any verbatim drvport pack file):
 * 1. `.drvport/platforms/<platform>.json` (`evidence.nativeSurvey.masterData` → 38 drivers C0-C3 × T1-T3)
 * 2. `.drvport/native-inventory.json` (actual files, loc, rt_* reference counts)
 * 3. Per-driver artifacts (`logs/scan/<x>.txt`, `logs/map/*`, `logs/halseq/<x>.json`, `drv_<x>_native.*`)
 * 4. `hm2b` run step facts (`driver-port`, `consume`, `cases`, `integrate`, `build`, `green-compare`)
 * 5. Live `ParallelPanelState` (active worker shard assignment, live phase, blocked/failed overlay)
 */
import type {
  DriverBatchSummary,
  DriverClassId,
  DriverLifecycleStage,
  DriverMatrixItem,
  DriverMatrixState,
  DriverVerifyLayer,
  ParallelPanelState,
  PipelineStepItem,
} from './types.js';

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
  stepFacts?: Record<string, Record<string, unknown>>;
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

function inferDriverNameFromPath(filePath: string): string | null {
  const norm = filePath.replace(/\\/g, '/');
  // Match drv_<name>_native.c, aic_drv_<name>_native.h, test_<name>_native.c, drv_<name>.o
  const base = norm.split('/').pop() ?? '';
  const m1 = /^(?:aic_)?(?:drv|test)_([a-z0-9]+(?:_[a-z0-9]+)?)_native\.(?:c|h|o)$/i.exec(base);
  if (m1) return m1[1].toLowerCase();
  const m2 = /^drv_([a-z0-9]+)\.(?:c|h|o)$/i.exec(base);
  if (m2) return m2[1].toLowerCase();
  // Match bsp/artinchip/drv/<name>/...
  const m3 = /(?:^|\/)drv(?:_native)?\/([a-z0-9_-]+)\//i.exec(norm);
  if (m3) return m3[1].toLowerCase();
  return null;
}

export function buildDriverMatrix(
  probe: DriverProbePayload | null | undefined,
  steps: PipelineStepItem[],
  parallel?: ParallelPanelState,
): DriverMatrixState {
  const masterData = probe?.masterData && typeof probe.masterData === 'object' ? probe.masterData : {};
  const inventory = Array.isArray(probe?.inventory) ? probe.inventory : [];
  const scanSet = new Set((probe?.scanDrivers ?? []).map((s) => s.toLowerCase()));
  const mapSet = new Set((probe?.mapDrivers ?? []).map((s) => s.toLowerCase()));
  const halseqMap = probe?.halseq ?? {};
  const nativeFilesByDriver = probe?.nativeFilesByDriver ?? {};
  const stepFacts = probe?.stepFacts ?? {};

  const stepDone = new Set(
    steps.filter((s) => s.status === 'done' || s.status === 'skipped').map((s) => s.id),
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
      purityPass?: boolean;
      purityFail?: boolean;
      halSeqPass?: boolean;
      halSeqFail?: boolean;
      boardPass?: boolean;
      boardFail?: boolean;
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

  // Merge disk-detected native files and halseq verdicts
  for (const [drv, files] of Object.entries(nativeFilesByDriver)) {
    if (!driverMap.has(drv.toLowerCase()) && Object.keys(masterData).length > 0) continue;
    const rec = ensureDriver(drv);
    for (const f of files) rec.nativeFiles.add(f);
  }
  for (const [drv, verdict] of Object.entries(halseqMap)) {
    if (!driverMap.has(drv.toLowerCase()) && Object.keys(masterData).length > 0) continue;
    const rec = ensureDriver(drv);
    if (verdict === 'pass') rec.halSeqPass = true;
    else if (verdict === 'fail') rec.halSeqFail = true;
  }

  // Merge step facts (`driver-port` native_files / purity / hal_seq, `green-compare` equivalence)
  const dpFacts = stepFacts['driver-port'];
  if (dpFacts && typeof dpFacts === 'object') {
    const nf = (dpFacts as { native_files?: unknown }).native_files;
    if (Array.isArray(nf)) {
      for (const entry of nf) {
        const p = typeof entry === 'string' ? entry : (entry as { path?: unknown })?.path;
        if (typeof p !== 'string') continue;
        const drv = inferDriverNameFromPath(p);
        if (drv && driverMap.has(drv)) {
          driverMap.get(drv)!.nativeFiles.add(p);
        }
      }
    }
    const purity = (dpFacts as { purity?: unknown }).purity;
    const purityRows = Array.isArray(purity)
      ? purity
      : Array.isArray((purity as { items?: unknown; files?: unknown })?.items)
        ? ((purity as { items: unknown[] }).items)
        : Array.isArray((purity as { files?: unknown })?.files)
          ? ((purity as { files: unknown[] }).files)
          : [];
    for (const entry of purityRows) {
      if (!entry || typeof entry !== 'object') continue;
      const obj = entry as { driver?: unknown; obj?: unknown; verdict?: unknown };
      const drv =
        typeof obj.driver === 'string'
          ? obj.driver.toLowerCase()
          : typeof obj.obj === 'string'
            ? inferDriverNameFromPath(obj.obj)
            : null;
      if (!drv || !driverMap.has(drv)) continue;
      const v = String(obj.verdict ?? '').toLowerCase();
      if (v === 'pass') driverMap.get(drv)!.purityPass = true;
      else if (v === 'fail') driverMap.get(drv)!.purityFail = true;
    }
  }

  const gcFacts = stepFacts['green-compare'];
  if (gcFacts && typeof gcFacts === 'object') {
    const eq = (gcFacts as { equivalence?: unknown }).equivalence;
    if (Array.isArray(eq)) {
      const byDrv = new Map<string, { anyFail: boolean; anyPass: boolean }>();
      for (const row of eq) {
        if (!row || typeof row !== 'object') continue;
        const r = row as { driver?: unknown; l1?: unknown; l2?: unknown; l3?: unknown };
        if (typeof r.driver !== 'string') continue;
        const drv = r.driver.toLowerCase();
        const cur = byDrv.get(drv) ?? { anyFail: false, anyPass: false };
        for (const lv of [r.l1, r.l2, r.l3]) {
          const s = typeof lv === 'string' ? lv.toLowerCase() : typeof (lv as { verdict?: unknown })?.verdict === 'string' ? String((lv as { verdict: string }).verdict).toLowerCase() : '';
          if (s === 'fail') cur.anyFail = true;
          else if (s === 'pass') cur.anyPass = true;
        }
        byDrv.set(drv, cur);
      }
      for (const [drv, st] of byDrv) {
        if (!driverMap.has(drv)) continue;
        const rec = driverMap.get(drv)!;
        if (st.anyFail) rec.boardFail = true;
        else if (st.anyPass) rec.boardPass = true;
      }
    }
  }

  // Index live parallel worker ownership by driver name (prefer activeWave, fallback to latest wave)
  const wave = parallel?.activeWave ?? parallel?.recentWaves?.[0];
  const workerByDriver = new Map<
    string,
    {
      shardId: string;
      status: NonNullable<DriverMatrixItem['activeShardStatus']>;
      phaseLabel?: string;
      editedAny: boolean;
      stepId: string;
    }
  >();
  if (wave) {
    for (const w of wave.workers) {
      for (const drvRaw of w.drivers) {
        const drv = drvRaw.trim().toLowerCase();
        if (!drv) continue;
        if (driverMap.size === 0 || driverMap.has(drv)) {
          ensureDriver(drv);
          workerByDriver.set(drv, {
            shardId: w.shardId,
            status: w.status,
            phaseLabel: w.phaseLabel,
            editedAny: (w.editedFiles?.length ?? 0) > 0,
            stepId: wave.stepId,
          });
        }
      }
    }
  }

  const buildPassed = stepDone.has('build') || stepDone.has('integrate');
  const osapiScanDone = stepDone.has('osapi-scan');
  const osapiMapDone = stepDone.has('osapi-map');

  const items: DriverMatrixItem[] = [];
  for (const rec of driverMap.values()) {
    const liveWorker = workerByDriver.get(rec.name);
    const hasNativeFiles = rec.nativeFiles.size > 0;
    const staticOk = Boolean((rec.purityPass || rec.halSeqPass) && !rec.purityFail && !rec.halSeqFail);
    const hasHardFail = Boolean(
      rec.boardFail ||
        rec.purityFail ||
        rec.halSeqFail ||
        (liveWorker && (liveWorker.status === 'blocked' || liveWorker.status === 'failed' || liveWorker.status === 'timed_out')),
    );

    let stage: DriverLifecycleStage = 'pending';
    if (hasHardFail) {
      stage = 'blocked';
    } else if (rec.boardPass) {
      stage = 'verified';
    } else if (buildPassed && (staticOk || hasNativeFiles)) {
      stage = 'built';
    } else if (staticOk) {
      stage = 'verify_static';
    } else if (hasNativeFiles || (liveWorker?.status === 'running' && liveWorker.editedAny)) {
      stage = 'rewrite';
    } else if (mapSet.has(rec.name) || osapiMapDone) {
      stage = 'map';
    } else if (scanSet.has(rec.name) || osapiScanDone || (liveWorker?.status === 'running' && (liveWorker.stepId === 'survey' || liveWorker.stepId === 'osapi-scan'))) {
      stage = 'scan';
    }

    const meta = BATCH_META[rec.driverClass];
    items.push({
      name: rec.name,
      driverClass: rec.driverClass,
      verifyLayer: rec.verifyLayer,
      batchOrder: meta.order,
      batchLabel: meta.label,
      stage,
      stageIndex: STAGE_INDEX[stage],
      ...(rec.files !== undefined ? { files: rec.files } : {}),
      ...(rec.loc !== undefined ? { loc: rec.loc } : {}),
      ...(rec.rtRefs !== undefined ? { rtRefs: rec.rtRefs } : {}),
      ...(rec.nativeFiles.size > 0 ? { nativeFiles: [...rec.nativeFiles].slice(0, 6) } : {}),
      ...(rec.purityPass !== undefined ? { purityPass: rec.purityPass } : {}),
      ...(rec.halSeqPass !== undefined ? { halSeqPass: rec.halSeqPass } : {}),
      ...(rec.boardPass !== undefined ? { boardPass: rec.boardPass } : {}),
      ...(liveWorker
        ? {
            activeShardId: liveWorker.shardId,
            activeShardStatus: liveWorker.status,
            ...(liveWorker.phaseLabel ? { activeShardPhase: liveWorker.phaseLabel } : {}),
          }
        : {}),
      ...(rec.note ? { note: rec.note } : {}),
    });
  }

  // Sort strictly by batchOrder (C0→C1→C2→C3) then alphabetically for stable UI layout
  items.sort((a, b) => a.batchOrder - b.batchOrder || a.name.localeCompare(b.name));

  // Build per-batch summaries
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
        blocked: list.filter((d) => d.stage === 'blocked').length,
        activeWorkers: list.filter((d) => d.activeShardStatus === 'running').length,
      };
    });

  const source: DriverMatrixState['source'] =
    inventory.length > 0 ? 'inventory' : Object.keys(masterData).length > 0 ? 'platform-master' : 'none';

  return {
    source,
    total: items.length,
    verified: items.filter((d) => d.stage === 'verified').length,
    built: items.filter((d) => d.stage === 'built').length,
    staticPassed: items.filter((d) => d.stage === 'verify_static').length,
    inProgress: items.filter((d) => d.stage === 'scan' || d.stage === 'map' || d.stage === 'rewrite').length,
    blocked: items.filter((d) => d.stage === 'blocked').length,
    pending: items.filter((d) => d.stage === 'pending').length,
    batches,
    drivers: items,
  };
}
