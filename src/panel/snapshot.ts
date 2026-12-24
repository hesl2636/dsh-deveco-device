/**
 * Host-side live snapshot collector for the native DSH Right Sidebar Panel.
 * Aggregates:
 * 1. 23-step drvport pipeline state (analysis / migration / validation + 21 gates + task card)
 * 2. WSL bridge target, installed distros & cached environment report
 * 3. Recent hook traces (`.hm2b/runs/.hooks/trace/dsh.jsonl`) & workspace evidence paths
 * 4. Host Windows serial ports (`oh_serial`) & recent image/burn logs
 */
import fs from 'node:fs';
import path from 'node:path';
import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { readService, resolveSessionDirectory } from '../dsh/tool-adapter.js';
import { listSerialPorts } from '../native-tools/oh_serial.js';
import { parseJsonLine } from '../drvport/hooks.js';
import { drvportParallelManager } from '../drvport/parallel.js';
import {
  execArgvInTarget,
  isDrvportInstalledInTarget,
  runHm2bInTarget,
  type WslEnvironmentReport,
} from '../wsl/bridge.js';
import {
  listWslDistrosAsync,
  resolveDrvportTarget,
  type DrvportExecutionTarget,
} from '../wsl/target.js';
import { buildDriverMatrix, type DriverProbePayload } from './driver-matrix.js';
import type {
  BurnArtifactSummary,
  DashboardSnapshot,
  HookTraceEntry,
  PipelineStageId,
  PipelineStageSummary,
  PipelineStepItem,
  SerialPortItem,
} from './types.js';

const STAGE_LABELS: Record<PipelineStageId, string> = {
  analysis: '分析阶段 (Analysis)',
  migration: '迁移阶段 (Migration)',
  validation: '验证阶段 (Validation)',
};

function inferStage(rawStage: unknown, stepId: string, index: number, total: number): PipelineStageId {
  const s = String(rawStage ?? '').toLowerCase();
  if (s.includes('analy')) return 'analysis';
  if (s.includes('migrat') || s.includes('port') || s.includes('adapt')) return 'migration';
  if (s.includes('valid') || s.includes('verif') || s.includes('test') || s.includes('handoff')) return 'validation';

  const id = stepId.toLowerCase();
  if (/(intake|env|check|survey|baseline|kernel|flash-gate|analyze|scan|map)/.test(id)) return 'analysis';
  if (/(port|compat|adapt|migrat|driver|build|patch)/.test(id)) return 'migration';
  if (/(valid|verify|board|case|burn|report|handoff|close)/.test(id)) return 'validation';

  // Fallback by 23-step canonical split (12 analysis / 6 migration / 5 validation)
  if (total >= 20) {
    if (index < 12) return 'analysis';
    if (index < 18) return 'migration';
    return 'validation';
  }
  if (index < Math.ceil(total * 0.5)) return 'analysis';
  if (index < Math.ceil(total * 0.8)) return 'migration';
  return 'validation';
}

function normalizeStepStatus(raw: unknown): PipelineStepItem['status'] {
  const s = String(raw ?? 'pending').toLowerCase();
  if (s === 'done' || s === 'completed' || s === 'passed' || s === 'pass') return 'done';
  if (s === 'active' || s === 'running' || s === 'in_progress') return 'active';
  if (s === 'failed' || s === 'error' || s === 'fail') return 'failed';
  if (s === 'skipped' || s === 'skip') return 'skipped';
  if (s === 'paused' || s === 'waiting') return 'paused';
  return 'pending';
}

/**
 * Derive a step's gate state from explicit gate data, else from step status.
 * A completed step has passed its gate: a terminal run's historical `last_rejection`
 * (hm2b keeps the most recent rejected event for review) must not flip it back to fail.
 */
export function deriveStepGateStatus(params: {
  status: PipelineStepItem['status'];
  rejectedThisStep: boolean;
  gate?: Record<string, unknown>;
}): PipelineStepItem['gateStatus'] {
  const { status, rejectedThisStep, gate } = params;
  if (gate && typeof gate === 'object') {
    if (gate.passed === true || gate.status === 'pass') return 'pass';
    if (gate.passed === false || gate.status === 'fail') return 'fail';
    return 'pending';
  }
  if (status === 'done') return 'pass';
  if (status === 'skipped') return 'na';
  if (status === 'failed' || rejectedThisStep) return 'fail';
  return 'pending';
}

const SNAPSHOT_PROBE_SCRIPT = `
const fs = require('node:fs');
const path = require('node:path');
const root = process.cwd();
const out = {
  state: null,
  bundle: null,
  engine: null,
  traces: [],
  evidencePaths: [],
  recentImages: [],
  recentLogs: [],
  taskExcerpt: '',
  driverProbe: {
    masterData: {},
    inventory: [],
    scanDrivers: [],
    mapDrivers: [],
    halseq: {},
    nativeFilesByDriver: {},
    stepFacts: {},
    finalStates: [],
    telemetry: null,
  },
};

try {
  const inst = JSON.parse(fs.readFileSync(path.join(root, '.drvport', 'deveco-install.json'), 'utf8'));
  if (inst && inst.bundle) out.bundle = inst.bundle.id + '@' + inst.bundle.version;
  if (inst && inst.engine) out.engine = inst.engine;
} catch {}

// Read latest run state (supports hm2b.latest/v1 active_run_id / latest_run_id / runs[sessionId] and legacy run_id)
const reqSessionId = process.argv[1] || process.env.DEVECO_SNAPSHOT_SESSION_ID || '';
let runId = null;
try {
  const latest = JSON.parse(fs.readFileSync(path.join(root, '.hm2b', 'latest.json'), 'utf8'));
  const sessionRoute = reqSessionId && latest && latest.runs && typeof latest.runs === 'object'
    ? latest.runs[reqSessionId]
    : null;
  runId =
    (sessionRoute && (sessionRoute.active_run_id || sessionRoute.latest_run_id)) ||
    latest.active_run_id ||
    latest.latest_run_id ||
    latest.run_id ||
    latest.runId ||
    null;
} catch {}

if (runId) {
  try {
    const statePath = path.join(root, '.hm2b', 'runs', runId, 'state.json');
    if (fs.existsSync(statePath)) {
      out.state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    }
  } catch {}
}

// Read recent hook traces (merge dsh.jsonl + dsh-host.jsonl, fallback to opencode.jsonl)
const traceDir = path.join(root, '.hm2b', 'runs', '.hooks', 'trace');
const dshTraceFiles = ['dsh.jsonl', 'dsh-host.jsonl'].filter((n) => fs.existsSync(path.join(traceDir, n)));
const traceFiles = dshTraceFiles.length > 0 ? dshTraceFiles : ['opencode.jsonl'];
const collectedTraces = [];
for (const name of traceFiles) {
  const tp = path.join(traceDir, name);
  if (!fs.existsSync(tp)) continue;
  try {
    const lines = fs.readFileSync(tp, 'utf8').split(/\\r?\\n/).filter(Boolean).slice(-30);
    for (const line of lines) {
      try {
        const j = JSON.parse(line);
        collectedTraces.push({
          time: j.time || '',
          hook: j.hook || '',
          runId: j.run_id ?? null,
          stepId: j.step_id ?? null,
          delivered: j.delivered,
          reason: j.reason ?? null,
          toolName: j.tool_name ?? null,
        });
      } catch {}
    }
  } catch {}
}
collectedTraces.sort((a, b) => String(a.time).localeCompare(String(b.time)));
out.traces = collectedTraces.slice(-30);

// Evidence & artifact scan (shallow, fast)
function scanFiles(relDir, maxItems, extFilter) {
  const full = path.join(root, relDir);
  if (!fs.existsSync(full)) return [];
  const found = [];
  function walk(dir, depth) {
    if (depth > 3 || found.length >= maxItems * 3) return;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p, depth + 1);
      else if (e.isFile()) {
        if (extFilter && !extFilter.test(e.name)) continue;
        try {
          const st = fs.statSync(p);
          found.push({
            name: e.name,
            path: path.relative(root, p).replace(/\\\\/g, '/'),
            sizeBytes: st.size,
            mtimeMs: st.mtimeMs,
            mtimeIso: st.mtime.toISOString(),
          });
        } catch {}
      }
    }
  }
  walk(full, 0);
  found.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return found.slice(0, maxItems).map(({ mtimeMs, ...rest }) => rest);
}

const artifacts = [
  ...scanFiles('.hm2b/artifacts', 12, null),
  ...scanFiles('docs/refs', 8, null),
  ...scanFiles('docs/reports', 8, /\\.md$/i),
];
out.evidencePaths = artifacts.slice(0, 20).map((a) => a.path);
out.recentImages = scanFiles('tmp/img', 6, /\\.img$/i);
out.recentLogs = [
  ...scanFiles('docs/refs', 6, /\\.log$/i),
  ...scanFiles('tmp', 6, /\\.log$/i),
].slice(0, 8);

// Current step task card excerpt if compiledWorkflow or tasks/<step>.md exists
const curStep = out.state && out.state.current_step_id;
const platName = (out.state && typeof out.state.platform === 'string' && out.state.platform) || 'd21x';
if (curStep) {
  const candidates = [
    path.join(root, 'tasks', curStep + '.md'),
    path.join(root, '.drvport', 'platforms', platName, 'tasks', curStep + '.md'),
    path.join(root, '.drvport', 'platforms', 'd21x', 'tasks', curStep + '.md'),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) {
      try {
        out.taskExcerpt = fs.readFileSync(c, 'utf8').slice(0, 1200);
        break;
      } catch {}
    }
  }
}

// 38-driver workspace truth probe (read-only, zero pack mutations)
try {
  const platCandidates = [
    path.join(root, '.drvport', 'platforms', platName + '.json'),
    path.join(root, '.drvport', 'platforms', 'd21x.json'),
    path.join(root, 'platforms', platName + '.json'),
  ];
  for (const pc of platCandidates) {
    if (fs.existsSync(pc)) {
      const pj = JSON.parse(fs.readFileSync(pc, 'utf8'));
      const md = pj && pj.evidence && pj.evidence.nativeSurvey && pj.evidence.nativeSurvey.masterData;
      if (md && typeof md === 'object') {
        out.driverProbe.masterData = md;
        break;
      }
    }
  }
} catch {}

try {
  const invCandidates = [
    path.join(root, '.drvport', 'native-inventory.json'),
    path.join(root, 'logs', 'native-inventory.json'),
  ];
  for (const ic of invCandidates) {
    if (!fs.existsSync(ic)) continue;
    const ij = JSON.parse(fs.readFileSync(ic, 'utf8'));
    const rows = Array.isArray(ij && ij.drivers)
      ? ij.drivers
      : Array.isArray(ij && ij.units)
        ? ij.units
        : Array.isArray(ij && ij.items)
          ? ij.items
          : [];
    if (rows.length > 0) {
      out.driverProbe.inventory = rows
        .map((r) => ({
          name: String(r.driver || r.name || r.id || '').trim(),
          class: r.class || r.category,
          verify: r.verify || r.layer || r.tier,
          files: typeof r.files === 'number' ? r.files : undefined,
          loc: typeof r.loc === 'number' ? r.loc : undefined,
          rtRefs: typeof r.rt_n === 'number' ? r.rt_n : typeof r.rtRefs === 'number' ? r.rtRefs : undefined,
        }))
        .filter((r) => r.name);
      break;
    }
  }
} catch {}

const runStartMs = (() => {
  const raw = out.state && (out.state.created_at || out.state.started_at);
  if (typeof raw !== 'string') return null;
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : null;
})();

function isFreshForRun(filePath) {
  if (!runId) return false;
  if (runStartMs === null) return true;
  try {
    return fs.statSync(filePath).mtimeMs >= runStartMs - 5000;
  } catch {
    return false;
  }
}

// 1. Read archived hm2b.evidence/v2 step envelopes from .hm2b/runs/<runId>/evidence/<step>.json
//    Validate schema, run_id, platform, step id, and strictly require step status === done/passed/completed (never skipped).
const evidenceSteps = ['fetch', 'survey', 'osapi-scan', 'osapi-map', 'goal', 'driver-port', 'consume', 'cases', 'integrate', 'build', 'burn', 'green-compare', 'diagnose', 'closeout'];
try {
  if (runId && out.state && Array.isArray(out.state.steps)) {
    const doneStepSet = new Set(
      out.state.steps
        .filter((st) => st && typeof st === 'object' && typeof st.id === 'string' && /^(done|completed|passed|pass)$/i.test(String(st.status || '')))
        .map((st) => st.id),
    );
    const evDir = path.join(root, '.hm2b', 'runs', runId, 'evidence');
    for (const stepId of evidenceSteps) {
      if (!doneStepSet.has(stepId)) continue;
      const evPath = path.join(evDir, stepId + '.json');
      if (fs.existsSync(evPath)) {
        try {
          const ev = JSON.parse(fs.readFileSync(evPath, 'utf8'));
          const schemaOk = ev && typeof ev === 'object' && !Array.isArray(ev) && ev.schema === 'hm2b.evidence/v2';
          const runOk = ev && ev.run_id === runId;
          const stepOk = ev && ev.step === stepId;
          const platOk = !ev.platform || typeof ev.platform !== 'string' || ev.platform === platName;
          const statusOk = !ev?.status || /^(done|completed|passed|pass)$/i.test(ev.status);
          if (schemaOk && runOk && stepOk && platOk && statusOk && ev.facts && typeof ev.facts === 'object') {
            out.driverProbe.stepFacts[stepId] = ev.facts;
            continue;
          }
        } catch {}
      }
      // Fallback: inline facts on a genuinely done step entry (legacy / synthetic states)
      const stObj = out.state.steps.find((s) => s && s.id === stepId);
      if (stObj && stObj.facts && typeof stObj.facts === 'object') {
        out.driverProbe.stepFacts[stepId] = stObj.facts;
      }
    }
  }
} catch {}

// 2. Read fresh current-run workspace progress logs (ignored when no run or older than current run start)
try {
  const scanDir = path.join(root, 'logs', 'scan');
  if (runId && fs.existsSync(scanDir)) {
    out.driverProbe.scanDrivers = fs
      .readdirSync(scanDir)
      .filter((f) => /\\.(txt|log|json)$/i.test(f) && isFreshForRun(path.join(scanDir, f)))
      .map((f) => f.replace(/\\.[^.]+$/, ''));
  }
} catch {}

try {
  const mapDir = path.join(root, 'logs', 'map');
  if (runId && fs.existsSync(mapDir)) {
    out.driverProbe.mapDrivers = fs
      .readdirSync(mapDir)
      .filter((f) => /\\.(txt|md|json)$/i.test(f) && isFreshForRun(path.join(mapDir, f)))
      .map((f) => f.replace(/\\.[^.]+$/, ''));
  }
} catch {}

try {
  const halDir = path.join(root, 'logs', 'halseq');
  if (runId && fs.existsSync(halDir)) {
    for (const f of fs.readdirSync(halDir)) {
      if (!/\\.json$/i.test(f)) continue;
      const fp = path.join(halDir, f);
      if (!isFreshForRun(fp)) continue;
      try {
        const j = JSON.parse(fs.readFileSync(fp, 'utf8'));
        const drv = f.replace(/\\.json$/i, '').toLowerCase();
        const v = String((j && j.verdict) || '').toLowerCase();
        if (v === 'pass' || v === 'fail') out.driverProbe.halseq[drv] = v;
      } catch {}
    }
  }
} catch {}

// 3. Targeted + bounded scan for generated native driver files (covers deep paths like code/sdk/bsp/artinchip/drv/<drv>/drv_<drv>_native.c)
try {
  const skipDirs = new Set(['.git', 'node_modules', 'out', 'output', '.hm2b', '.venv', 'logs', 'tmp', '.cache', 'toolchains']);
  const nativeRe = /^(?:aic_)?(?:drv|test)_([a-z0-9]+(?:_[a-z0-9]+)?)_native\\.(?:c|h)$/i;
  const seenFiles = new Set();
  let visited = 0;

  function recordNative(fullPath, fileName) {
    if (seenFiles.has(fullPath)) return;
    seenFiles.add(fullPath);
    const m = nativeRe.exec(fileName);
    if (!m) return;
    const drv = m[1].toLowerCase();
    const rel = path.relative(root, fullPath).replace(/\\\\/g, '/');
    if (!out.driverProbe.nativeFilesByDriver[drv]) out.driverProbe.nativeFilesByDriver[drv] = [];
    if (out.driverProbe.nativeFilesByDriver[drv].length < 8) {
      out.driverProbe.nativeFilesByDriver[drv].push(rel);
    }
  }

  function walkNative(dir, depth, maxDepth) {
    if (depth > maxDepth || visited > 4000) return;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (visited > 4000) return;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (skipDirs.has(e.name)) continue;
        walkNative(full, depth + 1, maxDepth);
      } else if (e.isFile()) {
        visited += 1;
        recordNative(full, e.name);
      }
    }
  }

  // First prioritize explicit SDK/source roots from archived fetch facts + common drv roots
  const targetedRoots = [];
  const fetchFacts = out.driverProbe.stepFacts.fetch;
  if (fetchFacts && typeof fetchFacts === 'object') {
    for (const key of ['repo_dir', 'sdk_root', 'vendor_root', 'target_root', 'compile_root', 'bsp_root', 'drv_dir']) {
      const val = fetchFacts[key];
      if (typeof val === 'string' && val.trim()) {
        const resolved = path.isAbsolute(val) ? val : path.resolve(root, val);
        if (fs.existsSync(resolved)) targetedRoots.push(resolved);
      }
    }
  }
  for (const relCandidate of ['code/sdk/bsp', 'code/sdk', 'bsp', 'sdk/bsp', 'vendor', 'src']) {
    const full = path.join(root, relCandidate);
    if (fs.existsSync(full)) targetedRoots.push(full);
  }
  for (const tr of targetedRoots) {
    walkNative(tr, 0, 6);
  }
  // General bounded fallback walk up to depth 8
  walkNative(root, 0, 8);
} catch {}

// 4. Read persisted per-driver/per-wave duration telemetry (.hm2b/runs/.hooks/telemetry-<runId>.json)
try {
  if (runId) {
    const safeRun = String(runId).replace(/[^a-zA-Z0-9._-]/g, '_');
    const telPath = path.join(root, '.hm2b', 'runs', '.hooks', 'telemetry-' + safeRun + '.json');
    if (fs.existsSync(telPath)) {
      const tj = JSON.parse(fs.readFileSync(telPath, 'utf8'));
      if (
        tj &&
        tj.schema === 'dsh.drvport.telemetry/v1' &&
        tj.run_id === runId &&
        tj.drivers &&
        typeof tj.drivers === 'object' &&
        !Array.isArray(tj.drivers)
      ) {
        out.driverProbe.telemetry = tj;
      }
    }
  }
} catch {}

// 5. Read the final-state table ONLY from closeout facts of a validated, completed
//    current-run closeout step. The contract-shaped file has no run_id, so mtime
//    "freshness" alone must never let an old/hand-edited table drive the matrix.
try {
  const closeoutFacts = out.driverProbe.stepFacts.closeout;
  if (closeoutFacts && typeof closeoutFacts === 'object') {
    const finalCandidates = [];
    for (const k of ['final_state', 'final_state_path', 'native_final_state']) {
      if (typeof closeoutFacts[k] === 'string' && closeoutFacts[k].trim()) {
        const p = path.isAbsolute(closeoutFacts[k]) ? closeoutFacts[k] : path.resolve(root, closeoutFacts[k]);
        finalCandidates.push(p);
      }
    }
    if (finalCandidates.length === 0) finalCandidates.push(path.join(root, '.drvport', 'native-final-state.json'));
    for (const fp of finalCandidates) {
      if (!fs.existsSync(fp)) continue;
      const fj = JSON.parse(fs.readFileSync(fp, 'utf8'));
      // Contract rows live under { drivers: [...] }; a top-level run_id is optional but,
      // when present, must belong to the current run.
      if (fj && typeof fj.run_id === 'string' && runId && fj.run_id !== runId) continue;
      const rows = Array.isArray(fj)
        ? fj
        : Array.isArray(fj && fj.drivers)
          ? fj.drivers
          : Array.isArray(fj && fj.rows)
            ? fj.rows
            : Array.isArray(fj && fj.items)
              ? fj.items
              : [];
      if (rows.length > 0) {
        out.driverProbe.finalStates = rows
          .map((r) => ({
            driver: String((r && (r.driver || r.name || r.id)) || '').trim().toLowerCase(),
            verdict: typeof r?.verdict === 'string' ? r.verdict.trim().toUpperCase() : undefined,
            statusBasis: typeof r?.status_basis === 'string' ? r.status_basis.trim() : undefined,
            reason: typeof r?.reason === 'string' ? r.reason.trim() : typeof r?.note === 'string' ? r.note.trim() : undefined,
            kind: typeof r?.kind === 'string' ? r.kind.trim() : undefined,
            purity: typeof r?.purity === 'string' ? r.purity.trim().toUpperCase() : undefined,
            equivalence: typeof r?.equivalence === 'string' ? r.equivalence.trim() : undefined,
            evidence: Array.isArray(r?.evidence) ? r.evidence.filter(p => typeof p === 'string') : [],
            layer: typeof r?.layer === 'string' ? r.layer.trim() : undefined,
          }))
          .filter((r) => r.driver);
        break;
      }
    }
  }
} catch {}

// 6. Driver-batch executor ledger (current run only, read-only). Prefer the current step's
//    step-scoped ledger (driver-batch/<step>/ledger.json), else the newest ledger written for
//    THIS run (root driver-batch/ledger.json or another step-scoped file). A different run_id
//    or schema is never surfaced: historical runs must not leak into the current matrix.
try {
  if (runId && /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/.test(String(runId))) {
    const batchDir = path.join(root, 'logs', 'hm2b', String(runId), 'driver-batch');
    if (fs.existsSync(batchDir)) {
      const currentStep = typeof curStep === 'string' && /^[A-Za-z0-9_-]+$/.test(curStep) ? curStep : null;
      const candidates = [];
      const addCandidate = (rel) => {
        if (candidates.some((c) => c.rel === rel)) return;
        const full = path.join(batchDir, rel);
        if (fs.existsSync(full)) candidates.push({ rel, full });
      };
      if (currentStep) addCandidate(currentStep + '/ledger.json');
      try {
        for (const entry of fs.readdirSync(batchDir, { withFileTypes: true })) {
          if (entry.isDirectory() && /^[A-Za-z0-9_-]+$/.test(entry.name)) addCandidate(entry.name + '/ledger.json');
        }
      } catch {}
      addCandidate('ledger.json');
      let newest = null;
      let forCurrentStep = null;
      for (const c of candidates) {
        try {
          const parsed = JSON.parse(fs.readFileSync(c.full, 'utf8'));
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
          if (parsed.schema !== 'dsh.driver-batch-ledger/v1' || parsed.run_id !== runId) continue;
          const rel = 'logs/hm2b/' + runId + '/driver-batch/' + c.rel;
          const updatedMs = Date.parse(parsed.updated_at || '');
          const st = fs.statSync(c.full);
          const score = Number.isFinite(updatedMs) ? updatedMs : st.mtimeMs;
          const candidate = { parsed, rel, score };
          // A ledger whose own step is the current step (root ledger for driver-port/build,
          // step-scoped ledger for cases) is preferred; otherwise fall back to the newest
          // valid ledger written for this run (e.g. cases ledger during green-compare/closeout).
          if (currentStep && (parsed.step === currentStep || c.rel === currentStep + '/ledger.json')) {
            if (!forCurrentStep || score > forCurrentStep.score) forCurrentStep = candidate;
          } else if (!newest || score > newest.score) {
            newest = candidate;
          }
        } catch {}
      }
      const chosen = forCurrentStep || newest;
      if (chosen) {
        out.driverProbe.ledger = chosen.parsed;
        out.driverProbe.ledgerPath = chosen.rel;
      }
    }
  }
} catch {}

process.stdout.write(JSON.stringify(out));
`;

export function resolveAgentWorkspace(ctx: Context, sessionId?: string): { agent?: Agent; workspaceDir: string } {
  let agent: Agent | undefined;
  try {
    const agents = readService<{
      get?: (id: string) => Agent | undefined;
      list?: () => Agent[];
    }>(ctx, 'agents');
    if (agents) {
      if (sessionId && typeof agents.get === 'function') {
        agent = agents.get(sessionId);
      }
      if (!agent && !sessionId && typeof agents.list === 'function') {
        const live = agents.list();
        if (live.length === 1) {
          agent = live[0];
        }
      }
    }
  } catch {
    // ignore
  }
  const workspaceDir = resolveSessionDirectory(ctx, agent);
  return { agent, workspaceDir };
}

const SERIAL_CACHE_TTL_MS = 15_000;
let serialCache: { at: number; result: { ports: SerialPortItem[]; error?: string } } | null = null;

async function listHostSerialPorts(
  _workspaceDir: string,
  options?: { forceRefresh?: boolean },
): Promise<{ ports: SerialPortItem[]; error?: string }> {
  if (!options?.forceRefresh && serialCache && !serialCache.result.error && Date.now() - serialCache.at < SERIAL_CACHE_TTL_MS) {
    return serialCache.result;
  }
  try {
    // Passive sidebar enumeration uses fast metadata-only discovery (no COM open/close probe)
    const rawPorts = await listSerialPorts({ probeOpen: false });
    const ports: SerialPortItem[] = rawPorts.map((p) => {
      const parts: string[] = [];
      if (p.description) parts.push(p.description);
      if (p.vidPid) parts.push(`[${p.vidPid}]`);
      if (p.inUse) parts.push(p.permission === 'denied' ? '(无权限/占用)' : '(占用中)');
      return {
        port: p.port,
        description: parts.join(' ') || p.port,
        ...(p.vidPid ? { hwid: p.vidPid } : {}),
      };
    });
    const result = { ports };
    serialCache = { at: Date.now(), result };
    return result;
  } catch (error) {
    // Do not cache transient errors so clicking Refresh immediately retries
    return {
      ports: [],
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

function scanWindowsPublicUartLogs(): BurnArtifactSummary[] {
  if (process.platform !== 'win32') return [];
  const dir = 'C:\\Users\\Public\\uartlog';
  if (!fs.existsSync(dir)) return [];
  try {
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isFile() && /\.log$/i.test(e.name))
      .map((e) => {
        const full = path.join(dir, e.name);
        const st = fs.statSync(full);
        return {
          name: e.name,
          path: full,
          sizeBytes: st.size,
          mtimeMs: st.mtimeMs,
          mtimeIso: st.mtime.toISOString(),
        };
      })
      .sort((a, b) => b.mtimeMs - a.mtimeMs)
      .slice(0, 6)
      .map(({ mtimeMs: _m, ...rest }) => rest);
  } catch {
    return [];
  }
}

export async function collectDashboardSnapshot(
  ctx: Context,
  sessionId: string,
  cachedEnvReport?: { checkedAt: string; report: WslEnvironmentReport },
  options?: { forceRefresh?: boolean },
): Promise<DashboardSnapshot> {
  const { workspaceDir } = resolveAgentWorkspace(ctx, sessionId);
  const target: DrvportExecutionTarget = resolveDrvportTarget(workspaceDir);
  const [wslDistros, installedState, serialResult] = await Promise.all([
    listWslDistrosAsync({ bypassCache: options?.forceRefresh === true }),
    isDrvportInstalledInTarget(target),
    listHostSerialPorts(workspaceDir, { forceRefresh: options?.forceRefresh === true }),
  ]);

  let runId: string | undefined;
  let runStatus: string | undefined;
  let platform: string | undefined;
  let vendorSource: string | undefined;
  let targetSource: string | undefined;
  let drivers: string[] | undefined;
  let currentStepId: string | undefined;
  let currentStepTitle: string | undefined;
  let waitingForUser = false;
  let waitReasonCode: string | undefined;
  let waitNote: string | undefined;
  let elapsedSec: number | undefined;
  let lastActivityAt: string | undefined;
  let lastActivitySource: string | undefined;
  let taskExcerpt: string | undefined;
  let rawStatusText: string | undefined;
  let bundle: string | undefined;
  let engine = installedState.engine;
  let steps: PipelineStepItem[] = [];
  let hookTraces: HookTraceEntry[] = [];
  let evidencePaths: string[] = [];
  let recentImages: BurnArtifactSummary[] = [];
  let recentLogs: BurnArtifactSummary[] = [];
  let lastRejection: DashboardSnapshot['drvport']['lastRejection'];
  let driverProbe: DriverProbePayload | undefined;

  if (installedState.installed) {
    const statusArgs = sessionId
      ? ['status', '--json', '--session-id', sessionId]
      : ['status', '--json'];
    const [statusJsonRes, probeRes] = await Promise.all([
      runHm2bInTarget(target, statusArgs, { timeoutMs: 12_000 }),
      execArgvInTarget(target, ['node', '-e', SNAPSHOT_PROBE_SCRIPT, sessionId || ''], {
        timeoutMs: 12_000,
        maxOutputBytes: 4 * 1024 * 1024,
      }),
    ]);

    const statusEnv = parseJsonLine(statusJsonRes.stdout) as {
      data?: {
        run?: Record<string, unknown>;
        next?: Record<string, unknown>;
        activity?: Record<string, unknown>;
        steps?: Array<Record<string, unknown>>;
        platform?: unknown;
        waiting_for?: unknown;
        waiting_reason?: unknown;
        pause_reason_code?: unknown;
        pause_note?: unknown;
        last_rejection?: Record<string, unknown> | null;
      };
    } | null;

    if (statusEnv?.data) {
      const d = statusEnv.data;
      if (typeof d.platform === 'string' && d.platform) platform = d.platform;
      if (d.waiting_for === 'user') waitingForUser = true;
      if (typeof d.waiting_reason === 'string' && d.waiting_reason) waitNote = d.waiting_reason;
      if (typeof d.pause_reason_code === 'string' && d.pause_reason_code) waitReasonCode = d.pause_reason_code;
      if (!waitNote && typeof d.pause_note === 'string' && d.pause_note) waitNote = d.pause_note;

      if (d.last_rejection && typeof d.last_rejection === 'object') {
        const rej = d.last_rejection;
        lastRejection = {
          ...(typeof rej.step_id === 'string' ? { stepId: rej.step_id } : {}),
          ...(typeof rej.message === 'string' ? { message: rej.message } : {}),
          ...(typeof rej.stderr_tail === 'string' ? { stderrTail: rej.stderr_tail } : {}),
        };
      }

      if (d.run) {
        const r = d.run;
        if (typeof r.run_id === 'string') runId = r.run_id;
        if (typeof r.status === 'string') runStatus = r.status;
        if (!platform && typeof r.platform === 'string') platform = r.platform;
        if (!currentStepId && typeof r.current_step_id === 'string') currentStepId = r.current_step_id;
        if (!waitReasonCode && typeof r.pause_reason_code === 'string') waitReasonCode = r.pause_reason_code;
        if (!waitNote && typeof r.pause_note === 'string') waitNote = r.pause_note;
        if (Array.isArray(r.target_drivers)) {
          drivers = r.target_drivers.map((item) => String(item));
        }
      }
      if (d.next) {
        const n = d.next;
        if (typeof n.id === 'string') currentStepId = n.id;
        if (typeof n.name === 'string') currentStepTitle = n.name;
        else if (typeof n.title === 'string') currentStepTitle = n.title;
      }
      if (d.activity) {
        const a = d.activity;
        if (typeof a.step_elapsed_ms === 'number') elapsedSec = a.step_elapsed_ms / 1000;
        else if (typeof a.elapsed_sec === 'number') elapsedSec = a.elapsed_sec;
        if (typeof a.last_activity_at === 'string') lastActivityAt = a.last_activity_at;
        if (typeof a.source === 'string') lastActivitySource = a.source;
        if (!waitReasonCode && typeof a.wait_reason_code === 'string') waitReasonCode = a.wait_reason_code;
        if (!waitNote && typeof a.wait_note === 'string') waitNote = a.wait_note;
        if (a.waiting_for_user === true || a.status === 'waiting-for-user') waitingForUser = true;
      }
    }
    rawStatusText = statusJsonRes.stdout.trim() || statusJsonRes.stderr.trim() || undefined;

    interface ProbeData {
      state?: Record<string, unknown> | null;
      bundle?: string | null;
      engine?: string | null;
      traces?: HookTraceEntry[];
      evidencePaths?: string[];
      recentImages?: BurnArtifactSummary[];
      recentLogs?: BurnArtifactSummary[];
      taskExcerpt?: string;
      driverProbe?: DriverProbePayload;
    }
    let probe: ProbeData | null = null;
    probe = parseJsonLine(probeRes.stdout) as ProbeData | null;

    if (probe) {
      if (probe.driverProbe) driverProbe = probe.driverProbe;
      if (probe.bundle) bundle = probe.bundle;
      if (probe.engine) engine = probe.engine;
      if (Array.isArray(probe.traces)) hookTraces = probe.traces;
      if (Array.isArray(probe.evidencePaths)) evidencePaths = probe.evidencePaths;
      if (Array.isArray(probe.recentImages)) recentImages = probe.recentImages;
      if (Array.isArray(probe.recentLogs)) recentLogs = probe.recentLogs;
      if (probe.taskExcerpt) taskExcerpt = probe.taskExcerpt;

      const state = probe.state;
      if (state && typeof state === 'object') {
        if (!runId && typeof state.run_id === 'string') runId = state.run_id;
        if (!runStatus && typeof state.status === 'string') runStatus = state.status;
        if (!currentStepId && typeof state.current_step_id === 'string') currentStepId = state.current_step_id;
        if (!platform && typeof state.platform === 'string') platform = state.platform;
        if (!waitReasonCode && typeof state.pause_reason_code === 'string') waitReasonCode = state.pause_reason_code;
        if (!waitNote && typeof state.pause_note === 'string') waitNote = state.pause_note;
        if (!drivers && Array.isArray(state.target_drivers)) {
          drivers = state.target_drivers.map((d) => String(d));
        }

        const inputs = state.inputs as Record<string, unknown> | undefined;
        if (inputs && typeof inputs === 'object') {
          if (!platform && typeof inputs.platform === 'string') platform = inputs.platform;
          if (typeof inputs.vendor === 'string') vendorSource = inputs.vendor;
          if (typeof inputs.target === 'string') targetSource = inputs.target;
          if (!drivers && Array.isArray(inputs.drivers)) {
            drivers = inputs.drivers.map((d) => String(d));
          }
        }
        const pause = state.pause as Record<string, unknown> | undefined;
        if (pause && typeof pause === 'object') {
          if (pause.wait_for_user === true) waitingForUser = true;
          if (!waitReasonCode && typeof pause.reason_code === 'string') waitReasonCode = pause.reason_code;
          if (!waitNote && typeof pause.note === 'string') waitNote = pause.note;
        }
      }
    }

    // Prefer `hm2b status --json` steps (includes live duration_ms, agent, note);
    // fall back to `state.json` steps when status did not return them.
    const stateSteps =
      probe?.state && typeof probe.state === 'object' && Array.isArray(probe.state.steps)
        ? (probe.state.steps as Array<Record<string, unknown>>)
        : [];
    const rawSteps =
      Array.isArray(statusEnv?.data?.steps) && statusEnv.data.steps.length > 0
        ? statusEnv.data.steps
        : stateSteps;

    steps = rawSteps.map((st, idx) => {
      const id = String(st.id ?? `step-${idx + 1}`);
      const status = normalizeStepStatus(st.status);
      const stage = inferStage(st.stage_id ?? st.stage ?? st.phase, id, idx, rawSteps.length);
      const gate = st.gate as Record<string, unknown> | undefined;
      const rejectedThisStep = lastRejection?.stepId === id;
      const gateStatus = deriveStepGateStatus({ status, rejectedThisStep, gate });

      const durationSec =
        typeof st.duration_ms === 'number'
          ? st.duration_ms / 1000
          : typeof st.duration_sec === 'number'
            ? st.duration_sec
            : undefined;

      return {
        id,
        title: String(st.name ?? st.title ?? id),
        stage,
        status,
        agent: typeof st.agent === 'string' ? st.agent : undefined,
        durationSec,
        gateStatus,
        gateSummary:
          typeof gate?.summary === 'string'
            ? gate.summary
            : rejectedThisStep && gateStatus === 'fail' && lastRejection?.message
              ? lastRejection.message
              : undefined,
        note: typeof st.note === 'string' ? st.note : undefined,
      };
    });
  }

  const currentStep = steps.find((s) => s.id === currentStepId);
  if (currentStep && !currentStepTitle) currentStepTitle = currentStep.title;

  const stages: PipelineStageSummary[] = (['analysis', 'migration', 'validation'] as const).map((id) => {
    const group = steps.filter((s) => s.stage === id);
    return {
      id,
      label: STAGE_LABELS[id],
      total: group.length,
      done: group.filter((s) => s.status === 'done' || s.status === 'skipped').length,
      active: group.filter((s) => s.status === 'active' || s.status === 'paused').length,
      failed: group.filter((s) => s.status === 'failed').length,
    };
  });

  const gatesPassed = steps.filter((s) => s.gateStatus === 'pass').length;
  const gatesFailed = steps.filter((s) => s.gateStatus === 'fail').length;
  const winUartLogs = scanWindowsPublicUartLogs();

  const parallelState = drvportParallelManager.getPanelState(ctx, sessionId);
  const driverMatrix = buildDriverMatrix(driverProbe, steps, parallelState, {
    runId,
    currentStepId,
    targetDrivers: drivers,
  });

  return {
    generatedAt: new Date().toISOString(),
    sessionId,
    hostWorkspaceDir: workspaceDir,
    target: {
      mode: target.mode,
      ...(target.mode === 'wsl' ? { distro: target.distro, uncPath: target.uncPath } : {}),
      linuxWorkdir: target.linuxWorkdir,
      source: target.source,
    },
    wslDistros,
    drvport: {
      installed: installedState.installed,
      engine,
      bundle,
      hasActiveRun: Boolean(runId && runStatus && !['completed', 'cancelled', 'canceled'].includes(runStatus)),
      runId,
      runStatus,
      platform,
      vendorSource,
      targetSource,
      drivers,
      currentStepId,
      currentStepTitle,
      currentStage: currentStep?.stage,
      waitingForUser,
      waitReasonCode,
      waitNote,
      elapsedSec,
      lastActivityAt,
      lastActivitySource,
      taskExcerpt,
      stages,
      steps,
      gatesTotal: steps.length || 23,
      gatesPassed,
      gatesFailed,
      ...(lastRejection ? { lastRejection } : {}),
      evidencePaths,
      rawStatusText,
    },
    hookTraces,
    ...(cachedEnvReport
      ? {
          envReport: {
            ok: cachedEnvReport.report.ok,
            checkedAt: cachedEnvReport.checkedAt,
            os: cachedEnvReport.report.os,
            kernel: cachedEnvReport.report.kernel,
            node: cachedEnvReport.report.node,
            git: cachedEnvReport.report.git,
            python2: cachedEnvReport.report.python2,
            python3: cachedEnvReport.report.python3,
            scons: cachedEnvReport.report.scons,
            riscvGcc: cachedEnvReport.report.riscvGcc,
            drvportInstalled: cachedEnvReport.report.drvportInstalled,
            platformCheckOk: cachedEnvReport.report.platformCheckD21x?.ok,
            platformCheckOutput: cachedEnvReport.report.platformCheckD21x?.output,
            error: cachedEnvReport.report.error,
          },
        }
      : {}),
    serial: {
      ports: serialResult.ports,
      recentImages,
      recentLogs: [...recentLogs, ...winUartLogs].slice(0, 10),
      error: serialResult.error,
    },
    parallel: parallelState,
    driverMatrix,
  };
}
