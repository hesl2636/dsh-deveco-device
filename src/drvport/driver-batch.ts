import fs from 'node:fs';
import path from 'node:path';
import { resolveAssetsDir } from '../core/runtime-paths.js';
import { execArgvInTarget } from '../wsl/bridge.js';
import type { DrvportExecutionTarget } from '../wsl/target.js';

// Keep the verbatim hm2b pack intact. Stage the companion in the active run's
// log directory so the same command works inside WSL, locally and after resume.
const MINIMUM_BATCH_ASSETS = [
  'rebuild.mjs', 'run-proof.mjs', 'repair.mjs', 'probe-recipes.mjs', 'probe-i2s-driver.h', 'port-i2s.c', 'port-sdmc.c',
  ...['ve', 'wri', 'sdmc', 'i2s'].flatMap(n => ['port-' + n + '.h', 'probe-' + n + '.h']),
  'common.mjs', 'ledger.mjs', 'migration-policy.mjs', 'probes.mjs', 't3.mjs', 'plan.mjs', 'migrate.mjs', 'serial.mjs', 'verify.mjs', 'main.mjs', 'aic_drv_dsh_ab_native.h',
];

const BOOTSTRAP = String.raw`
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
const [sid, expected, mode] = process.argv.slice(2);
const read = f => JSON.parse(fs.readFileSync(f,'utf8'));
if (!fs.existsSync('.hm2b/latest.json')) process.exit(0);
const latest = read('.hm2b/latest.json');
const id = (latest.runs?.[sid] ?? latest).active_run_id;
if (!id || !/^[a-zA-Z0-9_-][\w.-]+$/.test(id)) process.exit(0);
const stateFile = '.hm2b/runs/' + id + '/state.json';
if (!fs.existsSync(stateFile)) process.exit(0); // No active executor. Static submission guards still run.
const state = read(stateFile);
const step = state.current_step_id;
const prepareOnly = ['integrate','consume','serial','burn','diagnose','handoff'];
if (mode !== '--prepare' && prepareOnly.includes(step)) process.exit(0);
if (state.run_id !== id || state.session_id !== sid || state.platform !== 'd21x' || state.status !== 'running' ||
    !['driver-port','build','cases','green-compare','closeout', ...prepareOnly].includes(step) || (expected && expected !== '__unknown__' && step !== expected)) process.exit(0);
const dir = 'logs/hm2b/' + id + '/driver-batch';
// Re-install/refresh the companion on every entry, including resume and --review.
fs.mkdirSync(dir, { recursive:true });
const files = ASSET_CONTENTS;
files['binding.json'] = JSON.stringify({ id, sid });
for (const [name, content] of Object.entries(files)) {
  const dest = dir + '/' + name;
  const tmp = dest + '.' + process.pid;
  fs.writeFileSync(tmp, content, {flag:'wx'});
  fs.renameSync(tmp,dest);
}
// A run that reached a later step without plan.json cannot be silently attached
// to the per-driver queue (the old 10/38 runs). Give the controller one clear,
// actionable instruction instead of throwing a JSON parse error in main.mjs.
const planPath = dir + '/plan.json';
if (step !== 'driver-port' && !fs.existsSync(planPath)) {
  console.log('[DSH 逐款执行] 本轮驱动计划缺失（' + planPath + ' 不存在），无法在 ' + step + ' 步继续逐款执行；请返回 driver-port 重新生成计划（运行 node .hm2b/bin/hm2b.js submit --step driver-port，必要时先 /hm2b-run 或 resume 回到 driver-port），不要直接提交 ' + step + '。');
  process.exit(mode === '--prepare' ? 1 : 0);
}
console.log('[DSH_BATCH_RUN] ' + JSON.stringify({ id, step }));
console.log('[DSH ' + step + ' 逐款执行] node ' + dir + '/main.mjs');
process.argv = [process.execPath, dir + '/main.mjs', mode];
await import(pathToFileURL(process.argv[1]));
`;

export interface DriverBatchNext {
  driver?: string;
  action?: 'author' | 'compile' | 'requeue' | 'none' | string;
  attempt?: number;
  max_attempts?: number;
  failure_class?: string | null;
  issues?: string[];
  codes?: string[];
  files?: string[];
}

export interface DriverBatchLedger {
  schema?: string;
  run_id?: string;
  step?: string;
  plan_sha256?: string;
  updated_at?: string;
  max_attempts?: number;
  counts?: Record<string, number>;
  next?: DriverBatchNext | null;
  drivers?: Record<string, Record<string, unknown>>;
  deferred?: string[];
  hardware_blocked?: string[];
  board_limited?: string[];
}

/**
 * Enumerate the companion assets dynamically so newly added modules
 * (ledger.mjs, probes.mjs, t3.mjs, blockers.mjs, ...) can never be forgotten
 * by a hard-coded install list. Falls back to the known minimum set.
 */
export function listDriverBatchAssets(): string[] {
  const dir = path.join(resolveAssetsDir(), 'driver-batch');
  try {
    const names = fs.readdirSync(dir)
      .filter((name) => /\.(?:mjs|h|c)$/i.test(name) && !/\.test\./i.test(name) && !/^readme/i.test(name))
      .sort();
    if (names.length) return names;
  } catch {
    // fall through to the minimum set
  }
  return MINIMUM_BATCH_ASSETS.slice();
}

function hostProjectRoot(target: DrvportExecutionTarget): string {
  return target.mode === 'wsl' ? target.uncPath : target.linuxWorkdir;
}

/**
 * Read the executor ledger for a run/step from the host side.
 * driver-port/build write `driver-batch/ledger.json`; cases/green-compare/closeout
 * write `driver-batch/<step>/ledger.json`. A root ledger is only accepted when
 * its `step` matches the requested step so a stale build ledger never leaks into
 * a later step's continuation.
 */
export function readDriverBatchLedger(
  target: DrvportExecutionTarget,
  runId: string,
  step: string,
): DriverBatchLedger | null {
  if (!runId || !/^[a-zA-Z0-9_-][\w.-]+$/.test(runId)) return null;
  const base = path.join(hostProjectRoot(target), 'logs', 'hm2b', runId, 'driver-batch');
  const candidates: Array<{ file: string; stepScoped: boolean }> = [];
  if (step) candidates.push({ file: path.join(base, step, 'ledger.json'), stepScoped: true });
  candidates.push({ file: path.join(base, 'ledger.json'), stepScoped: false });
  for (const { file, stepScoped } of candidates) {
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as DriverBatchLedger | null;
      if (!parsed || typeof parsed !== 'object') continue;
      if (!stepScoped && step && parsed.step && parsed.step !== step) continue;
      return parsed;
    } catch {
      // try the next candidate
    }
  }
  return null;
}

function nextActionHint(next: DriverBatchNext): string {
  if (next.action === 'compile') {
    return '执行 node "$Q/main.mjs" --compile 自动增量编译就绪款（Q=logs/hm2b/<run_id>/driver-batch）';
  }
  if (next.action === 'requeue') {
    return `执行 node "$Q/main.mjs" --requeue ${next.driver ?? '<driver>'} 重新入队`;
  }
  if (next.action === 'none') {
    return '核对 deferred/hardware_blocked 后提交本步';
  }
  return `读取 $Q/plans/${next.driver ?? '<driver>'}.md 与 $Q/static/${next.driver ?? '<driver>'}/map.txt 补源码/回调/登记，然后执行 node "$Q/main.mjs" --compile 自动重编并取下一款`;
}

/** One-line precise ledger continuation used by hooks, runDriverBatch and panel consumers. */
export function formatLedgerSummary(ledger: DriverBatchLedger): string {
  const counts = ledger.counts ?? {};
  const drivers = ledger.drivers && typeof ledger.drivers === 'object' ? ledger.drivers : {};
  const total = Number.isFinite(Number(counts.total)) ? Number(counts.total) : Object.keys(drivers).length;
  const verified = Number.isFinite(Number(counts.verified)) ? Number(counts.verified) : 0;
  const bits = [`[DSH 逐款续推] 步骤 ${ledger.step ?? '?'}：已完成 ${verified}/${total} 款`];
  if (Number(counts.needs_author)) bits.push(`待写 ${counts.needs_author}`);
  if (Number(counts.needs_compile)) bits.push(`待编译 ${counts.needs_compile}`);
  if (Number(counts.compile_failed)) bits.push(`编译失败 ${counts.compile_failed}`);
  if (Number(counts.deferred)) bits.push(`延后 ${counts.deferred}`);
  if (Number(counts.hardware_blocked)) bits.push(`硬件受限 ${counts.hardware_blocked}`);
  if (ledger.board_limited?.length) bits.push('仅板测受限（继续核验迁移）' + ledger.board_limited.join('、'));
  let line = bits.join('，');
  const next = ledger.next ?? null;
  if (next && next.driver) {
    line += `；当前款 ${next.driver}（action=${next.action ?? 'author'}，attempt ${next.attempt ?? '?'}/${next.max_attempts ?? ledger.max_attempts ?? '?'}，failure_class=${next.failure_class ?? 'none'}）`;
    if (Array.isArray(next.issues) && next.issues.length) {
      line += `；问题：${next.issues.slice(0, 3).join('；')}`;
    }
    if (Array.isArray(next.files) && next.files.length) {
      line += `；工作单文件：${next.files.slice(0, 4).join('、')}`;
    }
    line += `；下一步：${nextActionHint(next)}`;
  } else {
    line += ledger.deferred?.length
      ? `；当前仅余延后款，先修复 ${ledger.deferred[0]}，执行 node "$Q/main.mjs" --requeue ${ledger.deferred[0]} 后继续 --compile，禁止提交`
      : '；当前无待处理款（next=null）；请核对 deferred/hardware_blocked 后提交本步';
    if (Array.isArray(ledger.deferred) && ledger.deferred.length) line += `；deferred：${ledger.deferred.join('、')}`;
    if (Array.isArray(ledger.hardware_blocked) && ledger.hardware_blocked.length) {
      line += `；hardware_blocked：${ledger.hardware_blocked.join('、')}`;
    }
  }
  return line;
}

/**
 * Ensure the returned text ends with `[DSH_NEXT] <json>` and carries the concise
 * ledger continuation line. Existing executor output keeps a single [DSH_NEXT]
 * at the very end; only missing pieces are appended/inserted.
 */
export function appendLedgerContinuation(text: string, ledger: DriverBatchLedger | null): string {
  if (!ledger) return text;
  const summary = formatLedgerSummary(ledger);
  const nextLine = `[DSH_NEXT] ${JSON.stringify(ledger.next ?? null)}`;
  const hasSummary = text.includes('[DSH 逐款续推]');
  const nextAtEnd = /(?:^|\n)\[DSH_NEXT\][^\n]*\s*$/.test(text);
  if (hasSummary) {
    if (nextAtEnd) return text;
    if ((text.match(/\[DSH_NEXT\]/g) ?? []).length === 0) {
      return (text ? `${text.replace(/\s+$/, '')}\n` : '') + nextLine;
    }
    return `${text.replace(/\s+$/, '')}\n${nextLine}`;
  }
  if (nextAtEnd) {
    return text.replace(/((?:^|\n)\[DSH_NEXT\][^\n]*\s*)$/, (_m, tail: string) =>
      `\n${summary}\n${tail.replace(/^\n/, '')}`);
  }
  if (/\[DSH_NEXT\]/.test(text)) {
    return `${text.replace(/\s+$/, '')}\n${summary}\n${nextLine}`;
  }
  return `${text ? `${text.replace(/\s+$/, '')}\n` : ''}${summary}\n${nextLine}`;
}

export async function runDriverBatch(
  target: DrvportExecutionTarget, sessionId?: string, signal?: AbortSignal,
  options: { reviewStep?: string; prepareStep?: string } = {},
): Promise<string | null> {
  if (!sessionId || signal?.aborted) return null;
  try {
    const assetsDir = path.join(resolveAssetsDir(), 'driver-batch');
    const files = listDriverBatchAssets();
    const assets = Object.fromEntries(files.map((name) => [name, fs.readFileSync(path.join(assetsDir, name), 'utf8')]));
    const review = options.prepareStep ?? options.reviewStep;
    const mode = options.prepareStep ? '--prepare' : review ? '--review' : '--auto';
    const result = await execArgvInTarget(target,
      ['node', '--input-type=module', '-', sessionId, review ?? '', mode], {
        input: BOOTSTRAP.replace('ASSET_CONTENTS', () => JSON.stringify(assets)),
        signal, timeoutMs: mode === '--review' ? 60000 : 1800000,
      });
    let ledger: DriverBatchLedger | null = null;
    const marker = /\[DSH_BATCH_RUN\]\s*(\{[^\n]*\})/.exec(result.stdout ?? '');
    if (marker) {
      try {
        const info = JSON.parse(marker[1]) as { id?: string; step?: string };
        if (info.id) ledger = readDriverBatchLedger(target, info.id, info.step ?? review ?? '');
      } catch {
        ledger = null;
      }
    }
    let text = [result.stdout, result.stderr].map((s) => s.trim()).filter(Boolean).join('\n');
    if (options.prepareStep && result.exitCode === 0) return null;
    if (ledger) text = appendLedgerContinuation(text, ledger);
    if (result.exitCode !== 0) {
      text = [text, '逐款执行尚未完成。处理上述原因后继续本步，不得以临时小清单替代。']
        .filter(Boolean).join('\n');
    }
    return text || null;
  } catch (e) {
    return '启动驱动队列失败 ' + (e instanceof Error ? e.message : String(e));
  }
}
