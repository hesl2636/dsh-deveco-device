import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

export function check(value, reason) {
  if (!value) throw new Error(reason);
}

export function local(file) {
  const p = path.relative(process.cwd(), path.resolve(file));
  check(p && !path.isAbsolute(p) && p !== '..' && !p.startsWith('..' + path.sep), '路径越出项目 ' + file);
  return p.replaceAll('\\', '/');
}

export const read = f => fs.readFileSync(local(f), 'utf8');
export const exists = f => !!f && fs.statSync(local(f), { throwIfNoEntry: false })?.isFile() === true;
export const json = (file, fallback) => !exists(file) && fallback !== undefined ? fallback : JSON.parse(read(file));
export const sha = file => createHash('sha256').update(fs.readFileSync(local(file))).digest('hex');
export const timestamp = () => new Date().toISOString().replace(/\.\d+Z$/, 'Z');
export const tool = name => import(pathToFileURL(path.resolve('.drvport/platforms/d21x/tools', name + '.mjs')));

export function write(file, value) {
  const out = local(file);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const tmp = out + '.' + randomUUID();
  fs.writeFileSync(tmp, typeof value === 'string' ? value : JSON.stringify(value, null, 2) + '\n', { flag: 'wx' });
  fs.renameSync(tmp, out);
  return out;
}

export function execute(program, args, options) {
  return execFileSync(program, args, {
    encoding: 'utf8', timeout: 30000, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 32 * 1024 * 1024, ...options,
  });
}

export function active(sid, id, step) {
  const latest = json('.hm2b/latest.json');
  const binding = latest.runs?.[sid] ?? latest;
  check(binding.active_run_id === id && /^[\w.-]+$/.test(id) && !id.startsWith('.'), 'run 已切换或停止');
  const state = json('.hm2b/runs/' + id + '/state.json');
  check(state.session_id === sid && state.run_id === id && state.platform === 'd21x' && state.status === 'running' &&
    state.current_step_id === step, '会话或活动步骤已变更');
  return state;
}

export function facts(step, id, optional = false) {
  const archived = '.hm2b/runs/' + id + '/evidence/' + step + '.json';
  const record = json(exists(archived) ? archived : '.drvport/evidence/' + step + '.json', null);
  if (optional && record?.run_id !== id) return {};
  check(record?.run_id === id && record.step === step && record.platform === 'd21x', step + ' 证据与本轮不符');
  return record.facts;
}

export function publish(ctx, step, data, artifacts) {
  ctx.ensureActive();
  const dest = '.drvport/evidence/' + step + '.json';
  const item = { schema: 'hm2b.evidence/v2', platform: 'd21x', step, run_id: ctx.id,
    recorded_at: timestamp(), status: 'pass', artifacts, facts: data };
  write(ctx.dir + '/' + step + '.json', item);
  // Preserve custom evidence. Never edit the evidence of a previously submitted step.
  const old = json(dest, null);
  if (old && old.run_id === ctx.id && !old.artifacts?.includes(ctx.dir + '/plan.json')) {
    console.log('已有人工证据，保留原件。请合并 ' + ctx.dir + '/' + step + '.json');
    return;
  }
  write(dest, item);
  console.log('已生成 ' + dest + '，核对后提交 ' + step + '。');
}

// ---------------------------------------------------------------------------
// SDK location. Inventory files can be copied/reused under another project root
// (e.g. a baseline run reused via --reuse-baseline, or an audit copy); the stored
// `drv_dir` is then an absolute path outside the current working directory.
// Rebase it instead of rejecting the whole batch.
// ---------------------------------------------------------------------------
export function resolveSdk(inv) {
  const drv = String(inv?.drv_dir ?? '').replaceAll('\\', '/').trim();
  check(drv, '盘点缺少 drv_dir，无法定位 SDK');
  const inside = p => {
    const rel = path.relative(process.cwd(), p);
    return !!rel && !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep);
  };
  const isDir = p => !!p && fs.statSync(p, { throwIfNoEntry: false })?.isDirectory() === true;
  // Each candidate points at .../bsp/artinchip/drv; SDK is three levels above.
  const drvCandidates = [];
  const push = p => { if (p) drvCandidates.push(path.resolve(p)); };
  const abs = path.resolve(drv);
  if (inside(path.resolve(abs, '../../..'))) push(abs);
  const suffix = /(?:^|\/)code\/(.+)$/.exec(drv)?.[1];
  if (suffix) push(path.resolve('code', suffix));
  const fetch = json('.drvport/evidence/fetch.json', null);
  const repo = fetch?.facts?.repo_dir;
  if (typeof repo === 'string' && repo.trim()) push(path.resolve(repo, 'luban', 'luban-lite', 'bsp', 'artinchip', 'drv'));
  if (isDir(path.resolve('code'))) {
    for (const entry of fs.readdirSync(path.resolve('code'), { withFileTypes: true })) {
      if (entry.isDirectory()) push(path.resolve('code', entry.name, 'luban', 'luban-lite', 'bsp', 'artinchip', 'drv'));
    }
  }
  for (const candidate of drvCandidates) {
    const sdk = path.resolve(candidate, '../../..');
    if (isDir(candidate) && inside(sdk)) return local(sdk);
  }
  check(false, 'SDK 路径不在当前项目，无法重定位 ' + drv + '；请检查 .drvport/native-inventory.json 或 .drvport/evidence/fetch.json');
}

// ---------------------------------------------------------------------------
// Hardware blocker classification — mirrors docs/D21X-38-CONTINUATION.md §5.
// Consumers: executor ledger/linkReport, verify.mjs, TS coverage/submission/anti-fraud.
// A blocker only isolates a driver when it is a true hardware limitation:
// a hardware kind, a real reason + an existing evidence path, and no
// placeholder/residual/partial/incomplete wording.
// ---------------------------------------------------------------------------
export const HARDWARE_BLOCKER_KINDS = new Set(['hardware_missing', 'board_variant', 'unsupported_in_sdk']);
export const SOFTWARE_BLOCKER_KINDS = new Set(['software', 'coverage_gap', 'incomplete', 'unknown']);
// Kept textually identical to src/drvport/coverage.ts (policy mirror) so the
// executor, verify.mjs and the TS guards agree on every entry.
export const HARDWARE_REASON_RE = new RegExp([
  '该板缺少', '该板无', '该板未装', '该板未焊接', '该板未贴片', '该板未引出',
  '本板缺少', '本板无', '本板未装', '本板未焊接', '本板未贴片', '本板未引出',
  '板载无', '板子缺少', '板子未装', '板子未焊接',
  '目标板(?:无|没有|缺少|未装|未焊接|未贴片|未引出)',
  '开发板(?:无|没有|缺少|未装|未焊接|未贴片|未引出)',
  '无此硬件', '无该硬件', '无硬件', '缺少硬件', '硬件缺失', '硬件不具备', '硬件不支持', '硬件不可用', '无对应硬件',
  '未装', '未焊接', '未贴片', '未引出',
  '无\\s*[^，。；;\\n]{0,28}硬件',
  '无\\s*[A-Za-z0-9_-]*\\s*Kconfig', '硬件定义', 'Kconfig[^，。；;\\n]{0,12}硬件',
  '\\bboard\\s+(?:lacks?|has\\s+no|does\\s+not\\s+have|missing)\\b',
  '\\bno\\s+[^.\\n]{0,40}hardware\\b',
  '\\bhardware\\s+(?:missing|absent|unavailable|not\\s+present)\\b',
  '\\bnot\\s+(?:populated|welded|soldered|mounted|fitted|present|available)\\b',
  '\\babsent\\s+on\\s+(?:this\\s+)?board\\b',
  '\\bunsupported\\b', '\\bnot\\s+supported\\b',
].join('|'), 'i');
export const SOFTWARE_REASON_RE =
  /占位|placeholder|\bstub\b|residual|残余|部分|未完成|需重写|需要重写|待重写|待实现|待补|待完善|未实现|尚未实现|未迁移|待迁移|未接入|骨架|skeleton|incomplete|partial|\bTODO\b|\bFIXME\b/i;

// A missing scenario is never a board limitation (mirror of coverage.isCoverageGap).
export function isCoverageGap(reason) {
  const text = String(reason ?? '');
  return /\bbatch[-_ ](?:incomplete|coverage[-_ ]gap)\b|\bcoverage[-_ ]gap\b|\bonly\s+\d+\s+(?:paired\s+)?A\/B\s+(?:pairs|scenarios)\b/i.test(text) ||
    /\b(?:missing|no)\s+(?:logs\/)?ab-plan\b|批次(?:未完成|不完整)|(?:用例|场景|测试)覆盖(?:缺口|不足|不全)|(?:缺少|缺失|未生成)\s*(?:logs\/)?ab-plan/i.test(text) ||
    /(?:本轮|本批次?)(?:仅|只)(?:执行|运行|完成|跑)(?:了)?\s*\d+\s*(?:个|组|款)?\s*A\/B/i.test(text);
}

export function blockerEvidence(entry) {
  const raw = entry?.evidence;
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(/[,\n;，；]+/) : [];
  return list.map(s => String(s).trim()).filter(Boolean);
}

export function existingEvidence(entry) {
  return blockerEvidence(entry).some(p => {
    try { return fs.statSync(local(fs.realpathSync(p))).isFile(); } catch { return false; }
  });
}

export function classifyBlocker(entry) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
    return { hardware: false, kind: 'unknown', code: 'invalid_entry', reason: 'blocker 不是对象，按软件缺口重新入队。' };
  }
  const reason = typeof entry.reason === 'string' ? entry.reason.trim() : '';
  const rawKind = typeof entry.kind === 'string' ? entry.kind.trim() : '';
  const kind = rawKind.toLowerCase().replace(/[-\s]+/g, '_');
  const base = { hardware: false, kind: kind || 'unknown', code: 'software_gap', reason };
  // Coverage-gap wording is NEVER a hardware limitation, even with a hardware kind.
  if (kind === 'coverage_gap' || isCoverageGap(reason)) {
    return { ...base, kind: 'coverage_gap', code: 'coverage_gap', detail: '覆盖缺口/批量未测不是硬件限制' };
  }
  if (kind && SOFTWARE_BLOCKER_KINDS.has(kind)) {
    return { ...base, kind, code: 'software_kind', detail: 'blocker kind 为软件类（' + kind + '）' };
  }
  if (!reason) return { ...base, code: 'missing_reason', detail: '缺少 blocker 原因' };
  const evidence = blockerEvidence(entry);
  if (!evidence.length) return { ...base, code: 'missing_evidence', detail: '缺少可回查的 evidence 路径' };
  if (SOFTWARE_REASON_RE.test(reason)) {
    return { ...base, code: 'software_incomplete', detail: '原因含占位/残余/部分/未完成/待重写等软件语义' };
  }
  if (kind) {
    if (HARDWARE_BLOCKER_KINDS.has(kind)) return { hardware: true, kind, code: 'hardware_blocker', reason };
    return { ...base, code: 'unknown_kind', detail: '未识别的 blocker kind（' + kind + '）' };
  }
  if (!HARDWARE_REASON_RE.test(reason)) {
    return { ...base, kind: 'software', code: 'software_incomplete', detail: '原因未命中硬件缺失语义' };
  }
  return { hardware: true, kind: 'hardware_missing', code: 'hardware_blocker', reason };
}

/** True only for a valid hardware blocker (reason + evidence semantics + existing evidence file). */
export function isHardwareBlocker(entry, options = {}) {
  const { requireEvidenceFile = true } = options;
  if (!classifyBlocker(entry).hardware) return false;
  if (!requireEvidenceFile) return true;
  return existingEvidence(entry);
}

/** Map driver -> valid hardware blocker entry from driver-port evidence facts. */
export function hardwareBlockers(port) {
  const out = new Map();
  for (const entry of Array.isArray(port?.blocked_drivers) ? port.blocked_drivers : []) {
    if (!entry || typeof entry !== 'object') continue;
    const driver = typeof entry.driver === 'string' ? entry.driver.trim() : '';
    if (!driver) continue;
    if (isHardwareBlocker(entry)) out.set(driver, entry);
  }
  return out;
}

export function hardwareBlockedSet(port) {
  return new Set(hardwareBlockers(port).keys());
}

/** FinSH command name: first whitespace token of a full planned command line. */
export function firstToken(command) {
  return String(command ?? '').trim().split(/\s+/)[0] ?? '';
}

// ---------------------------------------------------------------------------
// Old v1 measurement header upgrade. v1 only declared DSH_AB_EXPORT; v2 adds
// the dsh_sample / dsh_measure contract, so a pre-existing v1 header in a
// reused SDK must be replaced (after a backup) instead of tripping handoff's
// "same name, different content" guard. Genuinely custom headers are preserved.
// ---------------------------------------------------------------------------
export const LEGACY_AB_HEADER_SHA256 = [
  '7e6f51eaab277aefd0af8efb09844cb141546db6b924c75e3911fbf000274c8e',
];
export const LEGACY_AB_HEADER_PREFIX = '/* Added to migrated test TUs only. The A and B callbacks exercise different';

export function isLegacyAbHeader(content) {
  const text = String(content ?? '');
  const hash = createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex');
  if (LEGACY_AB_HEADER_SHA256.includes(hash)) return true;
  return text.startsWith(LEGACY_AB_HEADER_PREFIX) && text.length < 8000 && /DSH_AB_EXPORT/.test(text);
}

/**
 * If the SDK already carries the old v1 generated header, back it up to
 * <run>/driver-batch/previous-header.h and install the current asset header so
 * handoff() can proceed. Must run before handoff(); leaves custom headers alone.
 */
export function upgradeLegacyAbHeader(ctx, plan) {
  const asset = ctx.dir + '/aic_drv_dsh_ab_native.h';
  const header = plan.sdk + '/bsp/artinchip/include/drv/aic_drv_dsh_ab_native.h';
  if (!exists(asset) || !exists(header)) return false;
  const src = read(asset);
  const current = read(header);
  if (current.replaceAll('\r\n', '\n') === src.replaceAll('\r\n', '\n')) return false;
  if (!isLegacyAbHeader(current)) return false;
  ctx.ensureActive();
  write(ctx.dir + '/previous-header.h', current);
  write(header, src);
  console.log('检测到旧版 v1 aic_drv_dsh_ab_native.h，已备份到 ' + ctx.dir + '/previous-header.h 并升级为本轮版本。');
  return true;
}
