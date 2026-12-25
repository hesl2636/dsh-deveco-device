import type { AntiFraudVerdict } from './anti-fraud.js';
import {
  boardResults, classifyBlocker, coverageWarnings, driverName, hasBootChainProof, hasConsumerFallback,
  hasRegistryFixture, inferDriverNameFromPath, isCoverageGap, isPlannedSkip, mismatchedPairs,
  migratedDrivers, missingLevels, missingT2Proof, records, SOFTWARE_INCOMPLETE_RE, t3VariantIssues, type Facts,
} from './coverage.js';

export interface SubmissionEvidence {
  facts: Record<string, Facts>;
  inventory: Facts[];
  finalRows: Facts[];
  staleFinal?: boolean;
  plans: string[];
  targetDrivers?: string[];
  integrationText?: string;
  registryDrivers?: string[];
  fullRoster?: boolean;
  missingSymbols?: string[];
  missingCommands?: string[];
  adapter?: string;
  /** Project root used by the shared hardware-blocker classifier to verify evidence paths. */
  root?: string;
  /** Active run id (used to locate this run's independent mini-native variant record). */
  runId?: string | null;
}

function block(code: string, reason: string): AntiFraudVerdict {
  return { blocked: true, code, reason };
}

function blockerOptions(data: Pick<SubmissionEvidence, 'root'>) {
  return data.root ? { root: data.root } : {};
}

function declaredDrivers(
  port: Facts, inventory: Facts[], targets?: string[], options: { root?: string } = {},
): Set<string> {
  const scope = new Set<string>();
  const known = new Set(inventory.map(driverName));
  const batch = typeof port.batch === 'string' ? port.batch.toLowerCase() : '';
  for (const row of inventory) {
    if (batch === 'union' || (batch && String(row.class).toLowerCase() === batch)) scope.add(driverName(row));
  }
  for (const row of [...records(port.purity), ...records(port.native_files)]) {
    const file = String(row.obj ?? row.path ?? '');
    const driver = driverName(row) || inferDriverNameFromPath(file);
    if (driver && (!known.size || known.has(driver))) scope.add(driver);
  }
  const declared = Array.isArray(port.batch) ? port.batch : (port.batch as Facts)?.drivers;
  if (Array.isArray(declared)) {
    for (const name of declared) if (typeof name === 'string') scope.add(name.toLowerCase());
  }
  // --drivers takes priority over a union build that also contains earlier batches.
  if (targets?.length) {
    scope.clear();
    for (const name of targets) scope.add(name.trim().toLowerCase());
  }
  scope.delete('');
  // Only a real, evidence-backed HARDWARE blocker may isolate a driver. Software
  // gaps (display residual, dce placeholder, spinor rewrite, coverage gaps) stay
  // in scope and must be requeued/fixed instead of silently dropped.
  for (const row of records(port.blocked_drivers)) {
    if (classifyBlocker(row, options).hardware) scope.delete(driverName(row));
  }
  return scope;
}

function validateBoardSteps(step: string, data: SubmissionEvidence): AntiFraudVerdict {
  const { facts, inventory } = data;
  const options = blockerOptions(data);
  const scope = declaredDrivers(facts['driver-port'] ?? {}, inventory, data.targetDrivers, options);
  const tiers = new Map(inventory.map((row) => [driverName(row), String(row.verify).toUpperCase()]));
  const runs = records(facts.cases?.ab_runs);
  const gaps = records(facts.cases?.scenario_gaps);
  const limits = records(facts['green-compare']?.known_limits);
  const issues: string[] = [];
  // `blocked_drivers` must be structured hardware blockers. Any software-class,
  // placeholder/residual, coverage-gap or evidence-less row is a requeue item.
  const rejectedBlockers = records(facts['driver-port']?.blocked_drivers)
    .map((row) => ({ row, verdict: classifyBlocker(row, options) }))
    .filter(({ verdict }) => !verdict.hardware);
  if (rejectedBlockers.length) {
    issues.push('blocked_drivers 中以下条目不是可回查的硬件限制，不能隔离，应重新入队处理：' +
      rejectedBlockers.map(({ row, verdict }) => `${driverName(row) || '(未命名)'}（${verdict.reason}）`).join('；'));
  }
  if (step === 'driver-port' || step === 'cases') {
    const plans = new Set(data.plans);
    const missing = [...scope].filter((name) => !plans.has(name));
    if (missing.length) {
      issues.push('缺少 logs/ab-plan/<驱动>.md（' + missing.join('、') + '）。逐款补齐命令、参数、判据、快照点和事件场景，无 A/B 面的款注明分层验证方法。');
    }
  }
  // A per-driver scenario gap can only excuse missing A/B when it is a valid
  // hardware blocker; batch-wide gaps, coverage gaps and software excuses are
  // verification gaps that must be filled.
  if (gaps.some((row) => !driverName(row) || row.driver === '*' || !classifyBlocker(row, options).hardware) ||
      limits.some((row) => isCoverageGap(String(row.id) + ' ' + String(row.description)) ||
        SOFTWARE_INCOMPLETE_RE.test(String(row.id) + ' ' + String(row.description)))) {
    issues.push('存在整批未测或覆盖缺口，需按 ab-plan 补跑，不能将缺口登记为硬件限制。');
  }
  if (step === 'cases') {
    const missing: string[] = [];
    const snapshots: string[] = [];
    for (const name of scope) {
      if (tiers.get(name) !== 'T1') continue;
      const pairs = runs.filter((row) => driverName(row) === name);
      if (!pairs.length && gaps.some((g) => driverName(g) === name && classifyBlocker(g, options).hardware)) continue;
      if (!pairs.length) missing.push(name);
      else if (!pairs.some((row) => row.snap_a && row.snap_b && row.snap_a !== row.snap_b)) snapshots.push(name);
    }
    if (missing.length) issues.push('T1 未执行 A/B 双路径：' + missing.join('、') + '。');
    if (snapshots.length) issues.push('T1 缺少成对 L2 快照 snap_a/snap_b：' + snapshots.join('、') + '。');
  }
  if (runs.some((row) => row.a_log && row.a_log === row.b_log)) issues.push('A/B 两侧不能使用同一份日志。');
  if (step === 'green-compare' || step === 'closeout') {
    const eq = records(facts['green-compare']?.equivalence);
    const results = boardResults(eq);
    const unmatched = mismatchedPairs(runs, eq);
    if (unmatched.size) issues.push('cases 与 green-compare 的场景、双侧日志或快照不一致：' + [...unmatched].join('、') + '。');
    for (const [name, result] of results) {
      const missing = missingLevels(tiers.get(name) ?? '', result);
      if (result.failed) issues.push(name + ' 存在失败场景。');
      else if (missing.length) issues.push(name + ' 缺 ' + missing.join('/') + '。');
    }
    if (step === 'closeout') {
      for (const row of records(data.finalRows)) {
        if (String(row.verdict).toUpperCase() !== 'PASS') continue;
        const name = driverName(row);
        const layer = tiers.get(name) ?? String(row.layer ?? '').toUpperCase();
        const result = results.get(name);
        if (row.layer && layer !== String(row.layer).toUpperCase()) issues.push(name + ' 层级与盘点不一致。');
        if (layer === 'T1' || row.status_basis === 'board_ab_pass') {
          if (!result || !runs.some((r) => driverName(r) === name)) issues.push(name + ' 缺本轮 A/B 执行或比对证据。');
          else if (!tiers.has(name) && missingLevels(layer, result).length) issues.push(name + ' 缺完整分层验证。');
        }
        if (layer === 'T2') {
          const cls = inventory.find((entry) => driverName(entry) === name)?.class;
          const missing = missingT2Proof(name, String(cls), facts.build, facts['driver-port'], facts.burn);
          if (missing.length) issues.push(name + ' 缺 ' + missing.join('、') + '。');
        }
        if (layer === 'T3') {
          const buildSha = typeof facts.build?.sha256 === 'string' ? facts.build.sha256 : undefined;
          const variantIssues = t3VariantIssues(row, {
            root: data.root, runId: data.runId ?? null, buildSha256: buildSha,
          });
          if (!hasBootChainProof(row.equivalence, row.evidence) || variantIssues.length) {
            issues.push(name + ' 缺独立 mini-native 变体与启动链验证：' +
              (variantIssues.length ? variantIssues.join('；') : '缺 mini-native 与启动链验证指针') + '。');
          }
        }
      }
      issues.push(...coverageWarnings(facts));
    }
  }
  return issues.length
    ? block('DRVPORT_COVERAGE_INCOMPLETE', '暂不能提交 ' + step + '。\n' + issues.join('\n'))
    : { blocked: false };
}

export function validateSubmission(step: string, data: SubmissionEvidence): AntiFraudVerdict {
  const f = data.facts[step] ?? {};
  if (step === 'build' && f.ab_coexist && ((f.ab_coexist as Facts).pass !== true || data.missingCommands?.length)) {
    const reason = data.missingCommands?.length
      ? 'ELF 缺少独立命令字符串：' + data.missingCommands.join('、')
      : 'ab_coexist.pass 未通过';
    return block('DRVPORT_AB_COEXIST_FAILED', reason + '。请核对当前 ELF 的 A/B 命令注册、编译开关和链接裁剪，修复后重新构建并提取证据。');
  }
  if (step === 'integrate') {
    const fixture = hasRegistryFixture(data.integrationText ?? '') || hasRegistryFixture(JSON.stringify(f.notes ?? ''));
    if (fixture || data.missingSymbols?.length) {
      return block('DRVPORT_INTEGRATION_INCOMPLETE', [
        fixture ? '注册或初始化证据来自静态样例。' : '',
        data.missingSymbols?.length ? '镜像 nm 缺少注册或启动挂载符号：' + data.missingSymbols.join('、') + '。' : '',
        '请接入 H-06 initcall 和 aic_native_dev_register，重新链接并从该镜像导出符号与实际注册表。',
      ].join(''));
    }
  }
  if (step === 'consume' && (data.adapter || hasConsumerFallback(JSON.stringify(f.notes ?? '')))) {
    return block('DRVPORT_INCOMPLETE_CONSUME_BLOCKED', '原生接口仍转发到 RT：' + (data.adapter || '见 consume.notes') +
      '。请接入真实原生实现或 H-06 分发，核查消费面和头文件并重新构建。');
  }
  if (data.fullRoster && ['driver-port', 'build', 'integrate', 'closeout'].includes(step)) {
    const port = data.facts['driver-port'] ?? {};
    const unavailable = (port.migration_coverage as Facts | undefined)?.unavailable;
    const excluded = new Set(records(port.blocked_drivers).filter(b =>
      Array.isArray(unavailable) && unavailable.includes(driverName(b)) &&
      classifyBlocker(b, blockerOptions(data)).hardware).map(driverName));
    const required = data.inventory.map(driverName).filter(n => !excluded.has(n));
    const integrate = data.facts.integrate ?? {};
    const expected = new Set(Array.isArray(integrate.expected_names) ? integrate.expected_names : []);
    const registered = step === 'integrate' || step === 'closeout'
      ? (data.registryDrivers ?? []).filter(name => expected.has(name)) : undefined;
    const migrated = migratedDrivers(port, step === 'driver-port' ? undefined : data.facts.build ?? {}, data.inventory, registered);
    const missing = required.filter(n => !migrated.includes(n));
    if (missing.length) {
      return block('DRVPORT_MIGRATION_INCOMPLETE', '本轮 ' + step + ' 缺项 ' + missing.join('、') +
        '。核对逐款计划、对象、HAL' + (step === 'driver-port' ? '' : '、map') +
        (registered ? '和 H-06 实际注册日志。' : '，执行 --prepare 后继续。'));
    }
  }
  if (step === 'closeout') {
    if (data.staleFinal) return block('DRVPORT_STALE_FINAL', '终态表属于其他 run，请从本轮证据重新收集。');
    const rows = records(data.finalRows);
    const options = blockerOptions(data);
    const skipped = rows.filter((r) => String(r.verdict).toUpperCase() === 'SKIP' &&
      !isPlannedSkip(String(r.reason ?? ''), String(r.purity ?? '')));
    // Every non-planned SKIP must be a valid, evidence-backed hardware blocker.
    // Software-incomplete reasons, coverage gaps and weak/unsupported blockers
    // are requeued instead of being rubber-stamped as environment-limited.
    const gaps = skipped.filter((r) => !classifyBlocker(r, options).hardware);
    const pass = rows.filter((r) => String(r.verdict).toUpperCase() === 'PASS');
    const massSkip = rows.length >= 10 && skipped.length >= rows.length * 0.5 &&
      (!pass.length || (skipped.length >= rows.length * 0.8 && !pass.some((r) => r.status_basis === 'board_ab_pass')));
    if (gaps.length || massSkip) {
      return block('DRVPORT_MASS_SKIP_BLOCKED', '终态表有 ' + skipped.length + '/' + rows.length +
        ' 款非计划 SKIP。' + (gaps.length ? '其中 ' + gaps.length + ' 款不是可回查的硬件限制（覆盖缺口/软件未完成/证据不足）：' +
          gaps.map((r) => driverName(r) + '（' + classifyBlocker(r, options).reason + '）').join('；') + '。' : '') +
        '请按层补齐 T1 的 L1/L2/L3、T2 的构建启动和 HAL 审查、T3 的启动链验证；软件缺口重新入队修复。仅确有硬件限制时以 kind=hardware_missing|board_variant|unsupported_in_sdk + reason + 可回查 evidence 逐款留证。');
    }
  }
  if (['driver-port', 'cases', 'green-compare', 'closeout'].includes(step)) return validateBoardSteps(step, data);
  return { blocked: false };
}
