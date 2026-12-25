import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** Shared by the submit hook and the read-only matrix, including historical runs. */
export type Facts = Record<string, unknown>;

/** Shown both when the runner advances and when an interrupted step is resumed. */
export const COVERAGE_HINTS: Record<string, string> = {
  'driver-port': '以 logs/hm2b/<run_id>/driver-batch/ledger.json 与输出末尾 [DSH_NEXT] 工作单（driver/action/attempt/failure_class/files）逐款推进（$Q=logs/hm2b/<run_id>/driver-batch）：按 $Q/plans/<驱动>.md 写 logs/ab-plan/<驱动>.md（A/B 命令、参数、判据、L2 快照点、L3 事件，无 CLI 写明替代验收路径），补真实源码/回调/登记后执行 node "$Q/main.mjs" --compile 自动编译并取下一款；deferred 款用 --requeue <驱动>。仅通过 classifyBlocker 的硬件 blocker（kind+reason+可回查 evidence，无占位/残余/未完成语义）可隔离。以全清单迁移为目标，board_limited 仍须迁移，probe_repair 先修复再 --compile。',
  build: '从本次 ELF 核查计划中的 A/B 命令是否成对入链（node "$Q/main.mjs" --elf <ELF>）。ab_coexist.pass=false 时先修复注册、配置或链接裁剪并重编；按 ledger/[DSH_NEXT] 处理链接/purity 未通过款。',
  integrate: '挂载各驱动的 AIC_NATIVE_DEVICE_INIT 和 aic_native_dev_register。用重链后镜像的 nm 与真实注册结果核对，禁止按 expected_names 生成注册表。全量按本轮 migration_coverage 逐款核对真实注册，保留 [aic_native_dev] 名称 refcnt=… inited=… 的原始日志。',
  consume: '检查消费面引用的头文件，禁止通过宏或包装函数把原生 API 转回 rt_*。接入实际原生实现后重编复核。',
  cases: '先对照 logs/ab-plan/ 查缺项，再按计划成对采集 A/B（node "$Q/main.mjs" 仅续测缺项）。T1 每款须覆盖 L1、L2 双快照和 L3 行为事件。未执行的场景先补跑，禁止用整批 scenario_gaps 或硬件 SKIP 代替；仅通过 classifyBlocker 的硬件 blocker 可作逐款豁免。比对失败按 retry-<scenario>.json 走受支持回退重测。',
  'green-compare': '逐条用 cases.ab_runs 的同一对日志进行比对。T1 按驱动汇总 L1/L2/L3，缺层先补测。每项归一化豁免须有计划或知识库依据。',
  closeout: '对照盘点层级复核逐款证据。T1 要有 L1/L2/L3，T2 要有构建、启动和 HAL 审查，T3 必须有本 run 独立 mini-native 变体记录（$Q/mini-native/variant.json）与启动链/捕获归属，仅 evidence 指针不够。非计划 SKIP 必须带硬件 kind+reason+真实 evidence，覆盖不足/占位/残余/未完成/需重写时重新入队，不能登记为环境受限。',
};

export function records(value: unknown): Facts[] {
  return Array.isArray(value) ? value.filter((row) => row && typeof row === 'object') : [];
}

export function inferDriverNameFromPath(filePath: string): string | null {
  const norm = filePath.replace(/\\/g, '/');
  const base = norm.split('/').pop() ?? '';
  // Match drv_<name>_native.c, aic_drv_<name>_native.h, test_<name>_native.c, drv_<name>_native.o
  const m1 = /^(?:aic_)?(?:drv|test)_([a-z0-9]+(?:_[a-z0-9]+)?)_native\.(?:c|h|o)$/i.exec(base);
  if (m1) return m1[1].toLowerCase();
  const m2 = /^drv_([a-z0-9]+)\.(?:c|h|o)$/i.exec(base);
  if (m2) return m2[1].toLowerCase();
  // Match .../drv/<name>/... or .../drv_native/<name>/...
  const m3 = /(?:^|\/)drv(?:_native)?\/([a-z0-9_-]+)\//i.exec(norm);
  if (m3) return m3[1].toLowerCase();
  return null;
}

export function driverName(row: Facts): string {
  return typeof row.driver === 'string' ? row.driver.trim().toLowerCase() : '';
}

export function isPlannedSkip(reason: string, purity: string): boolean {
  return /^\s*批次未到/.test(reason) || (purity.toUpperCase() === 'PENDING' && !reason.trim());
}

// A missing scenario isn't a board limitation. Match explicit coverage statements,
// not e.g. "board not available" or a documented lack of a CLI on this variant.
export function isCoverageGap(reason: string): boolean {
  return /\bbatch[-_ ](?:incomplete|coverage[-_ ]gap)\b|\bcoverage[-_ ]gap\b|\bonly\s+\d+\s+(?:paired\s+)?A\/B\s+(?:pairs|scenarios)\b/i.test(reason) ||
    /\b(?:missing|no)\s+(?:logs\/)?ab-plan\b|批次(?:未完成|不完整)|(?:用例|场景|测试)覆盖(?:缺口|不足|不全)|(?:缺少|缺失|未生成)\s*(?:logs\/)?ab-plan/i.test(reason) ||
    /(?:本轮|本批次?)(?:仅|只)(?:执行|运行|完成|跑)(?:了)?\s*\d+\s*(?:个|组|款)?\s*A\/B/i.test(reason);
}

// ---------------------------------------------------------------------------
// Shared hardware-blocker vs software-gap classification (docs §5).
//
// Every consumer (submission.ts, anti-fraud.ts, panel, executor, probes and the
// hook) must use this one judgment. A hardware blocker needs an explicit
// hardware kind (or a hardware-only reason for historical rows), a reason, and
// a real evidence path. Anything carrying residual/placeholder/incomplete/
// coverage-gap semantics is a software gap and must be requeued, never isolated.
// ---------------------------------------------------------------------------

export const HARDWARE_BLOCKER_KINDS = ['hardware_missing', 'board_variant', 'unsupported_in_sdk'] as const;
export const SOFTWARE_BLOCKER_KINDS = ['software', 'coverage_gap', 'incomplete', 'unknown'] as const;

/** Positive hardware-limit semantics (used only for legacy rows without `kind`). */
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

/**
 * Software-incomplete semantics that disqualify a blocker from being treated as
 * a hardware limit, even when a hardware kind or hardware words are present.
 */
export const SOFTWARE_INCOMPLETE_RE =
  /占位|placeholder|\bstub\b|residual|残余|部分|未完成|需重写|需要重写|待重写|待实现|待补|待完善|未实现|尚未实现|未迁移|待迁移|未接入|骨架|skeleton|incomplete|partial|\bTODO\b|\bFIXME\b/i;

export interface BlockerClassificationOptions {
  /** Project root used to resolve relative evidence paths. */
  root?: string;
  /** When a root is given, require at least one evidence path to exist (default true). */
  checkEvidence?: boolean;
}

export type BlockerCode =
  | 'hardware_blocked'
  | 'software_kind'
  | 'coverage_gap'
  | 'missing_reason'
  | 'missing_evidence'
  | 'evidence_missing'
  | 'software_incomplete'
  | 'unknown_kind'
  | 'invalid_entry';

export interface BlockerClassification {
  hardware: boolean;
  kind: string;
  code: BlockerCode;
  reason: string;
}

/** Split `evidence` (string, array, or historical comma/semicolon lists) into path candidates. */
export function blockerEvidenceCandidates(evidence: unknown): string[] {
  const raw: string[] = [];
  if (typeof evidence === 'string') raw.push(evidence);
  else if (Array.isArray(evidence)) {
    for (const item of evidence) if (typeof item === 'string') raw.push(item);
  }
  const out: string[] = [];
  for (const chunk of raw) {
    for (const part of chunk.split(/\s*[,;、]\s*/)) {
      const trimmed = part.trim();
      if (trimmed) out.push(trimmed);
    }
  }
  return out;
}

function projectFile(root: string, file: string): boolean {
  try {
    const relative = path.relative(fs.realpathSync(root), fs.realpathSync(file));
    return !!relative && relative !== '..' && !relative.startsWith('..' + path.sep) &&
      !path.isAbsolute(relative) && fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

/**
 * True when the blocker carries at least one evidence path that exists relative
 * to `root` (or an absolute path). Without a root only the syntactic path is
 * checked, so pure callers still need a non-empty evidence reference.
 */
export function blockerEvidenceExists(entry: unknown, options: BlockerClassificationOptions = {}): boolean {
  const row = entry && typeof entry === 'object' && !Array.isArray(entry) ? (entry as Facts) : {};
  const candidates = blockerEvidenceCandidates(row.evidence);
  if (!candidates.length) return false;
  const root = typeof options.root === 'string' ? options.root.trim() : '';
  if (!root || options.checkEvidence === false) return true;
  return candidates.some((candidate) => {
    try {
      const expanded = candidate.startsWith('~/')
        ? path.join(os.homedir(), candidate.slice(2))
        : candidate;
      const abs = path.isAbsolute(expanded) ? expanded : path.resolve(root, expanded);
      return projectFile(root, abs);
    } catch {
      return false;
    }
  });
}

/** Reason-only hardware semantics (no evidence/kind requirements; useful for closeout rows). */
export function looksLikeHardwareReason(reason: string): boolean {
  return HARDWARE_REASON_RE.test(reason) && !SOFTWARE_INCOMPLETE_RE.test(reason) && !isCoverageGap(reason);
}

/**
 * Classify one `blocked_drivers`/gap/blocker entry.
 *
 * Rules (contract §5):
 * - explicit `kind` in HARDWARE_BLOCKER_KINDS -> hardware (still needs reason + existing evidence,
 *   and must not carry residual/placeholder/incomplete semantics);
 * - explicit software/coverage_gap/incomplete/unknown kind -> software;
 * - coverage-gap wording is NEVER hardware;
 * - legacy rows without `kind`: non-empty reason + existing evidence + hardware-only wording.
 */
export function classifyBlocker(entry: unknown, options: BlockerClassificationOptions = {}): BlockerClassification {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
    return { hardware: false, kind: 'unknown', code: 'invalid_entry', reason: 'blocker 不是对象，按软件缺口重新入队。' };
  }
  const row = entry as Facts;
  const reason = typeof row.reason === 'string' ? row.reason.trim() : '';
  const rawKind = typeof row.kind === 'string' ? row.kind.trim() : '';
  const kind = rawKind.toLowerCase().replace(/[-\s]+/g, '_');
  const hardwareKinds = HARDWARE_BLOCKER_KINDS as readonly string[];
  const softwareKinds = SOFTWARE_BLOCKER_KINDS as readonly string[];

  if (kind === 'coverage_gap' || isCoverageGap(reason)) {
    return {
      hardware: false, kind: 'coverage_gap', code: 'coverage_gap',
      reason: '覆盖缺口/批量未测不是硬件限制，必须补测或补实现后重新入队。',
    };
  }
  if (kind && softwareKinds.includes(kind)) {
    return {
      hardware: false, kind, code: 'software_kind',
      reason: 'blocker kind 为软件类（' + kind + '），必须重新入队处理。',
    };
  }
  if (!reason) {
    return { hardware: false, kind: kind || 'unknown', code: 'missing_reason', reason: '缺少 blocker 原因，不能作为硬件限制。' };
  }
  const candidates = blockerEvidenceCandidates(row.evidence);
  if (!candidates.length) {
    return { hardware: false, kind: kind || 'unknown', code: 'missing_evidence', reason: '缺少可回查的 evidence 路径，不能作为硬件限制。' };
  }
  if (!blockerEvidenceExists(row, options)) {
    return {
      hardware: false, kind: kind || 'unknown', code: 'evidence_missing',
      reason: 'evidence 路径不存在（' + candidates.join('、') + '），不能作为硬件限制。',
    };
  }
  if (SOFTWARE_INCOMPLETE_RE.test(reason)) {
    return {
      hardware: false, kind: kind || 'software', code: 'software_incomplete',
      reason: '原因含占位/残余/部分/未完成/待重写等软件语义，属于可修复缺口，必须重新入队。',
    };
  }
  if (kind) {
    if (hardwareKinds.includes(kind)) {
      return { hardware: true, kind, code: 'hardware_blocked', reason: '结构化硬件 blocker（kind=' + kind + '），证据路径可回查。' };
    }
    return { hardware: false, kind, code: 'unknown_kind', reason: '未识别的 blocker kind（' + kind + '），不能作为硬件限制。' };
  }
  if (!HARDWARE_REASON_RE.test(reason)) {
    return {
      hardware: false, kind: 'software', code: 'software_incomplete',
      reason: '原因未命中硬件缺失语义，按软件缺口重新入队。',
    };
  }
  return { hardware: true, kind: 'hardware_missing', code: 'hardware_blocked', reason: '历史数据命中硬件缺失语义且证据可回查，按硬件限制隔离。' };
}

/** Alias kept for callers that read the contract name. */
export const classifyDriverBlocker = classifyBlocker;

/** True only for a valid, evidence-backed hardware blocker. */
export function hardwareBlocker(entry: unknown, options: BlockerClassificationOptions = {}): boolean {
  return classifyBlocker(entry, options).hardware;
}

export const isHardwareBlocker = hardwareBlocker;

/** A driver can have multiple scenarios, so compare both log pointers, not just names or counts. */
export function mismatchedPairs(abRuns: unknown, equivalence: unknown): Set<string> {
  const mismatched = new Set<string>();
  const pairs = new Map<string, Facts>();
  const key = (row: Facts) => JSON.stringify([driverName(row), row.a_log, row.b_log]);
  for (const row of records(abRuns)) {
    if (!row.a_log || !row.b_log || row.a_log === row.b_log || pairs.has(key(row))) mismatched.add(driverName(row));
    pairs.set(key(row), row);
  }
  for (const row of records(equivalence)) {
    const run = pairs.get(key(row));
    if (!run || (run.scenario && row.scenario && run.scenario !== row.scenario) ||
        (String(row.l2).toUpperCase() === 'PASS' && (!run.snap_a || !run.snap_b ||
          run.snap_a !== row.snap_a || run.snap_b !== row.snap_b || run.snap_a === run.snap_b))) {
      mismatched.add(driverName(row));
    }
    pairs.delete(key(row));
  }
  for (const row of pairs.values()) mismatched.add(driverName(row));
  return mismatched;
}

const LEVELS = ['l1', 'l2', 'l3'] as const;
export interface BoardResult {
  passed: Set<string>;
  failed: boolean;
}

/** L2 snapshots and L3 events can be recorded in separate scenarios. A failure always wins. */
export function boardResults(equivalence: unknown): Map<string, BoardResult> {
  const results = new Map<string, BoardResult>();
  for (const row of records(equivalence)) {
    const driver = driverName(row);
    if (!driver) continue;
    const result = results.get(driver) ?? { passed: new Set<string>(), failed: false };
    for (const key of LEVELS) {
      const value = row[key];
      const verdict = typeof value === 'string' ? value : (value as Facts | undefined)?.verdict;
      const status = String(verdict ?? '').trim().toUpperCase();
      if (status === 'FAIL') result.failed = true;
      if (status === 'PASS') result.passed.add(key.toUpperCase());
    }
    results.set(driver, result);
  }
  return results;
}

export function missingLevels(layer: string, result?: BoardResult): string[] {
  const required = layer.toUpperCase() === 'T1' ? ['L1', 'L2', 'L3'] : ['L1'];
  return required.filter((key) => !result?.passed.has(key));
}

export function hasBootChainProof(equivalence: unknown, evidence: unknown): boolean {
  const refs = [equivalence, ...(Array.isArray(evidence) ? evidence : [])].join(' ');
  return /mini[-_ ]?native/i.test(refs) && /boot|启动链|链上验证/i.test(refs);
}

function resolveT3Artifact(root: string, variantDir: string, rel: unknown): string | null {
  if (typeof rel !== 'string' || !rel.trim()) return null;
  let raw = rel.trim();
  // Absolute Linux log references in a WSL variant live under the same UNC share.
  const share = /^(\\\\(?:wsl\.localhost|wsl\$)\\[^\\]+)\\/i.exec(root)?.[1];
  if (share && raw.startsWith('/')) raw = path.win32.join(share, raw);
  for (const base of [root, variantDir]) {
    const abs = path.resolve(base, raw);
    if (projectFile(root, abs)) return abs;
  }
  return null;
}

/**
 * Defense-in-depth T3 evidence check used by closeout submission.
 *
 * A T3 PASS needs the independent mini-native variant record of THIS run
 * (`logs/hm2b/<run_id>/driver-batch/mini-native/variant.json`, schema
 * `dsh.mini-native/v1`): the variant lists this driver, has a positive-byte
 * capture log with a real `DSH_CHAIN <driver> mini-native <bytes>` line, a boot
 * log that carries the variant boot version / variant id, independent image+ELF
 * hashes (not the main build image), and the final-state row points at the
 * variant/capture evidence. A lone string pointer in `equivalence`/`evidence`
 * is never enough.
 */
export function t3VariantIssues(
  row: Facts,
  options: { root?: string; runId?: string | null; buildSha256?: string },
): string[] {
  const driver = driverName(row);
  const root = options.root;
  const runId = options.runId ?? '';
  if (!driver) return ['T3 终态行缺少 driver 名称'];
  if (!root || !runId) return ['缺本轮 run 归属，无法核对独立 mini-native 变体记录'];
  const issues: string[] = [];
  const relVariant = `logs/hm2b/${runId}/driver-batch/mini-native/variant.json`;
  const absVariant = path.join(root, relVariant);
  if (!projectFile(root, absVariant)) return [`缺本轮独立 mini-native 变体记录（${relVariant}）`];
  const variantDir = path.dirname(absVariant);
  let variant: Facts | null = null;
  try {
    const parsed = JSON.parse(fs.readFileSync(absVariant, 'utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) variant = parsed as Facts;
  } catch {
    variant = null;
  }
  if (!variant) return [`缺本轮独立 mini-native 变体记录（${relVariant}）`];
  if (variant.schema !== 'dsh.mini-native/v1') issues.push('variant.json schema 不是 dsh.mini-native/v1');
  if (variant.run_id !== undefined && String(variant.run_id) !== runId) issues.push('variant.json 归属其他 run');
  if (variant.simulated === true) {
    issues.push('mini-native 变体记录标注为 simulated，仅离线构建验证，不能用于 T3 PASS');
  }
  const drivers = Array.isArray(variant.drivers) ? variant.drivers.map((d) => String(d).toLowerCase()) : [];
  const captures = variant.captures && typeof variant.captures === 'object' && !Array.isArray(variant.captures)
    ? (variant.captures as Record<string, Facts>)
    : {};
  const capture = captures[driver];
  if (!drivers.includes(driver)) issues.push(`variant.drivers 未列出 ${driver}`);
  if (!capture || typeof capture !== 'object') {
    issues.push(`variant.captures 缺 ${driver} 的真实读回`);
  } else {
    const bytes = Number(capture.bytes);
    if (!Number.isFinite(bytes) || bytes <= 0) issues.push(`${driver} mini-native 读回字节数必须 > 0`);
    if (!capture.log) issues.push(`${driver} mini-native 捕获日志指针缺失`);
  }
  const imageSha = String(variant.image_sha256 ?? '').trim();
  const elfSha = String(variant.elf_sha256 ?? '').trim();
  if (!imageSha || !elfSha) issues.push('variant.json 缺 image_sha256/elf_sha256');
  if (options.buildSha256 && imageSha && imageSha === options.buildSha256) {
    issues.push('mini-native 变体镜像与主构建相同，非独立变体');
  }
  if (!variant.boot_version || !variant.variant_id) issues.push('variant.json 缺 boot_version/variant_id');
  const bootLogRel = typeof variant.boot_log === 'string' ? variant.boot_log : '';
  if (!bootLogRel) {
    issues.push('variant.json 缺 boot_log');
  } else {
    const bootAbs = resolveT3Artifact(root, variantDir, bootLogRel);
    if (!bootAbs) {
      issues.push('boot_log 不存在：' + bootLogRel);
    } else {
      try {
        const bootText = fs.readFileSync(bootAbs, 'utf8');
        if (variant.boot_version && !bootText.includes(String(variant.boot_version))) {
          issues.push('boot_log 不含变体 boot_version 归属');
        }
        if (variant.variant_id && !bootText.includes(String(variant.variant_id))) {
          issues.push('boot_log 不含 variant_id 归属标记');
        }
      } catch {
        issues.push('boot_log 无法读取：' + bootLogRel);
      }
    }
  }
  const captureLog = capture && typeof capture.log === 'string' ? capture.log : '';
  if (captureLog) {
    const capAbs = resolveT3Artifact(root, variantDir, captureLog);
    if (!capAbs) {
      issues.push('捕获日志不存在：' + captureLog);
    } else {
      try {
        const capText = fs.readFileSync(capAbs, 'utf8');
        const m = new RegExp(`DSH_CHAIN\\s+${driver}\\s+mini-native\\s+(\\d+)`, 'i').exec(capText);
        if (!m) issues.push(`捕获日志缺 DSH_CHAIN ${driver} mini-native <字节数>`);
        else if (!(Number(m[1]) > 0)) issues.push(`${driver} mini-native 读回字节数必须 > 0`);
        if (variant.variant_id && !capText.includes(String(variant.variant_id))) {
          issues.push(`${driver} 捕获日志不含 variant_id 归属标记`);
        }
        if (variant.boot_version && !capText.includes(String(variant.boot_version))) {
          issues.push(`${driver} 捕获日志不含变体 boot_version 归属`);
        }
      } catch {
        issues.push('捕获日志无法读取：' + captureLog);
      }
    }
  }
  // The final-state row must point at the actual variant record and capture.
  const evidenceText = blockerEvidenceCandidates(row.evidence).join(' ');
  if (!/mini-native\/variant\.json/i.test(evidenceText) && !/variant\.json/i.test(evidenceText)) {
    issues.push('终态行 evidence 未指向本轮 mini-native/variant.json');
  }
  if (captureLog) {
    const capName = captureLog.replace(/\\/g, '/').split('/').pop() ?? captureLog;
    if (!evidenceText.includes(captureLog) && !evidenceText.includes(capName)) {
      issues.push(`终态行 evidence 未指向 ${driver} 捕获日志`);
    }
  }
  return issues;
}

/** Never infer a T2 acceptance from a driver-port object absent in the actual build.
 * C0 adopts the original driver and therefore has no rewritten HAL sequence to diff. */
export function missingT2Proof(
  name: string, driverClass: string, build?: Facts, port?: Facts, burn?: Facts,
): string[] {
  const missing: string[] = [];
  if (Array.isArray(build?.purity_objects) && !records(build.purity_objects).some((row) =>
    (driverName(row) || inferDriverNameFromPath(String(row.obj ?? ''))) === name &&
    String(row.verdict).toUpperCase() === 'PASS')) missing.push('本次构建对象纯度');
  if (driverClass.toUpperCase() !== 'C0' && Array.isArray(port?.hal_seq) && !records(port.hal_seq).some((row) =>
    (driverName(row) || inferDriverNameFromPath(String(row.native ?? ''))) === name &&
    String(row.verdict).toUpperCase() === 'PASS')) missing.push('HAL 序列审查');
  if (burn && (!burn.boot_version || Number((burn.shell_probe as Facts)?.bytes) === 0)) missing.push('启动记录');
  return missing;
}

/** Independent of board verdicts. Count only the same objects across both
 * migration steps, the HAL review and, once available, the H-06 registry. */
export function migratedDrivers(port: Facts, build: Facts | undefined, inventory: Facts[], registered?: string[]): string[] {
  const reviewed = new Set(records(port.hal_seq).filter(r => r.verdict === 'PASS')
    .map(r => driverName(r) || inferDriverNameFromPath(String(r.native ?? ''))));
  const passing = (rows: unknown) => new Set(records(rows).filter(r => r.verdict === 'PASS' && r.obj && r.nm_output)
    .map(r => String(r.obj).replaceAll('\\', '/')));
  const objects = passing(port.purity);
  const linked = new Set<string>();
  for (const obj of build ? passing(build.purity_objects) : objects) {
    if (!objects.has(obj)) continue;
    const driver = /\/drv\/([a-z0-9_]+)\/[^/]+\.o$/i.exec(obj)?.[1] ?? inferDriverNameFromPath(obj);
    if (driver) linked.add(driver);
  }
  const names = (facts: Facts) => {
    const list = (facts.migration_coverage as Facts | undefined)?.drivers;
    return new Set(Array.isArray(list) ? list : []);
  };
  const ported = names(port);
  const built = build ? names(build) : ported;
  const mounted = registered ? new Set(registered) : null;
  return [...new Set(inventory.filter(row => {
    const name = driverName(row);
    return name && ported.has(name) && built.has(name) && (!mounted || mounted.has(name)) && linked.has(name) &&
      (row.class === 'C0' || reviewed.has(name));
  }).map(driverName))].sort();
}

export function coverageWarnings(facts: Record<string, Facts>): string[] {
  const warnings: string[] = [];
  if ((facts.build?.ab_coexist as Facts | undefined)?.pass === false) {
    warnings.push('构建未通过 A/B 命令共存检查，请核对当前 ELF 中的原版和原生命令。');
  }
  if (hasRegistryFixture(JSON.stringify(facts.integrate?.notes ?? ''))) {
    warnings.push('H-06 注册表来自静态样例，需核对镜像符号并从实际注册结果重新导出。');
  }
  if (hasConsumerFallback(JSON.stringify(facts.consume?.notes ?? ''))) {
    warnings.push('消费接口仍转发到 RT，需接入原生实现并重新构建。');
  }
  if (records(facts.cases?.scenario_gaps).some((g) => isCoverageGap(String(g.reason)) || g.driver === '*')) {
    warnings.push('存在未执行的 A/B 场景，请核对 logs/ab-plan 与 cases.ab_runs，补测后重新比对。');
  }
  if (facts.diagnose?.conclusion === 'insufficient' || facts.diagnose?.classification === 'insufficient_evidence') {
    warnings.push('诊断结论为证据不足，请查看 diagnose 报告。');
  } else if (facts.diagnose?.conclusion === 'fail') {
    warnings.push('诊断未通过，请按 diagnose 报告修复并复测。');
  }
  return warnings;
}

export function hasRegistryFixture(text: string): boolean {
  const claims = text.replace(/\b(?:no|not|without)\s+(?:a\s+)?(?:static\s+)?fixtures?\b/gi, '');
  return /\b(?:registry|init[_ -]table|expected[- ]name|static|compile[- ]probe)\b[^.\n]{0,70}\bfixtures?\b|\bfixture\s+(?:registry|init[_ -]table)\b|(?:模拟|伪造|手工生成)(?:的)?注册表/i.test(claims);
}

export function hasConsumerFallback(text: string): boolean {
  const claims = text.replace(/\b(?:no longer|does not|never)\s+(?:map|forward|route|fall back)\w*|(?:不再|未|没有)(?:转发|回退|映射)/gi, '');
  return /\b(?:compat(?:ibility)? (?:header|adapter)|native (?:calls?|names?|apis?))\b[^.\n]{0,90}\b(?:maps?|forwards?|routes?|falls? back)\b[^.\n]{0,70}\b(?:rtt2los|rt[_ -]device|rt_\w+)|(?:转发|回退|映射)(?:到|至|为)\s*(?:rt_|rtt2los)/i.test(claims);
}
