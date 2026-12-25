import fs from 'node:fs';
import { captureKey } from './run-proof.mjs';
import { createHash } from 'node:crypto';
import * as common from './common.mjs';
import { withBoard } from './serial.mjs';
import {
  escapeRegExp, isHardwareBlocker as mirrorHardwareBlocker, sampleProbe,
} from './probes.mjs';
import { validateMiniNative } from './t3.mjs';

const { check, execute, exists, facts, json, publish, read, sha, timestamp, tool, write } = common;

const invalid = /DSH_FAIL|unknown command|command not found|exception|assert failed|panic|fault|rtt2los:.*interrupt/i;
const runner = 'skills/d21x-case-run/scripts/run-verification-plan.mjs';

function hardwareBlocked(entry) {
  if (!entry || typeof entry !== 'object') return false;
  try {
    // common.isHardwareBlocker is the executor's shared gate; the policy mirror
    // below is the stricter §5 contract used by src/drvport/coverage.ts. Require
    // both so legacy wording, coverage gaps and unknown kinds can never isolate
    // a driver here even if one copy of the regexes lags.
    if (typeof common.isHardwareBlocker === 'function' && common.isHardwareBlocker(entry) !== true) return false;
    return mirrorHardwareBlocker(entry, { root: process.cwd() }) === true;
  } catch {
    return false;
  }
}

function evidenceList(value) {
  if (Array.isArray(value)) return value.map(item => String(item).trim()).filter(Boolean);
  return typeof value === 'string' ? value.split(/\s*[,;、]\s*/).map(item => item.trim()).filter(Boolean) : [];
}

/**
 * Deterministic common echo marker for a legacy pair. Both raw logs echo the
 * actual full command, but their shared token is not a synthetic `ab_*` name.
 * Prefer the longest common prefix (test_dma_, test_psadc, test_tsen,
 * test_alarm); otherwise use the longest common substring after trimming
 * (i2c -> "scan i2c3"). Return undefined when nothing >= 3 chars is shared.
 * The full per-side commands still live in a_cmd/b_cmd and are the real
 * entry-command evidence; cmd is only the backwards-compatible common marker.
 */
export function legacyEchoMarker(a, b) {
  const left = String(a ?? '').trim();
  const right = String(b ?? '').trim();
  if (!left || !right) return undefined;
  let prefix = 0;
  while (prefix < left.length && prefix < right.length && left[prefix] === right[prefix]) prefix += 1;
  const shared = left.slice(0, prefix).trim();
  if (shared.length >= 3) return shared;
  let best = '';
  for (let i = 0; i < left.length; i += 1) {
    for (let j = 0; j < right.length; j += 1) {
      let length = 0;
      while (i + length < left.length && j + length < right.length && left[i + length] === right[j + length]) length += 1;
      if (length > best.length) {
        const candidate = left.slice(i, i + length).trim();
        if (candidate.length > best.length) best = candidate;
      }
    }
  }
  return best.length >= 3 ? best : undefined;
}

/** L2 readback criterion (`readback=<value>`) that the judged snapshot proves. */
function readbackCriterion(eq) {
  let snapshot = eq?.measurements?.[0]?.snapshot;
  if (typeof snapshot !== 'string') {
    try { snapshot = json(eq.judge_log)?.measurements?.[0]?.snapshot; } catch { snapshot = undefined; }
  }
  if (typeof snapshot !== 'string') return undefined;
  return snapshot.split(/\r?\n/).map(item => item.trim())
    .find(item => item.startsWith('readback=') && item.length > 'readback='.length);
}

/**
 * Judge one collected A/B pair: L1 full echo (ignoring hub marker, command echo
 * and prompt), L2 readback snapshot equality, L3 positive event counts equal.
 * Supports dsh and legacy probe protocols.
 *
 * The effective normalization rules are serialized next to the verdict in
 * BOTH the judge_log and the returned equivalence entry so the platform gate
 * can replay L1 with exactly the rules that produced it (including
 * volatile_patterns, which the old evidence silently dropped).
 */
export async function judge(pair, probe) {
  const { judgeL1, judgeL2 } = await tool('ab-judge');
  const name = probe?.name ?? pair.measure_id;
  const effective = { ...(probe ?? {}), name: name ?? pair.measure_id };
  const protocol = pair.protocol ?? probe?.protocol ?? 'dsh';
  const a_cmd = probe?.a ?? pair.a_cmd;
  const b_cmd = probe?.b ?? pair.b_cmd;
  const ignore_patterns = ['^aic />$', ...[a_cmd, b_cmd].filter(Boolean).flatMap(cmd =>
    ['^(?:aic />\\s*)?' + escapeRegExp(cmd) + '$', '^\\[hub \\d\\d:\\d\\d:\\d\\d\\] >>> ' + escapeRegExp(cmd) + '$']),
  ...(probe?.ignore_patterns ?? [])];
  const volatile_patterns = [...(probe?.volatile_patterns ?? [])];
  const l1_rules_sha256 = createHash('sha256')
    .update(JSON.stringify({ ignore_patterns, volatile_patterns })).digest('hex');
  const a = read(pair.a_log), b = read(pair.b_log);
  const measurements = [sampleProbe(effective, a, 'a'), sampleProbe(effective, b, 'b')];
  check(measurements[0].snapshot === read(pair.snap_a) && measurements[1].snapshot === read(pair.snap_b), '快照不匹配');
  const l1 = judgeL1(a, b, { ignorePatterns: ignore_patterns, volatilePatterns: volatile_patterns });
  const l2 = judgeL2(read(pair.snap_a), read(pair.snap_b));
  const l3 = measurements[0].events === measurements[1].events ? 'PASS' : 'FAIL';
  const judge_log = write(pair.a_log.replace(/-a\.log$/, '-judge.json'), {
    schema: 'dsh.ab-judge-log/v2',
    protocol,
    cmds: { a_cmd: a_cmd ?? null, b_cmd: b_cmd ?? null, cmd: pair.cmd ?? null },
    normalization: { ignore_patterns, volatile_patterns },
    l1_rules_sha256,
    l1, l2, l3,
    l3_detail: { events_a: measurements[0].events, events_b: measurements[1].events },
    measurements,
  });
  check(l1.lines_a && l1.lines_b && l1.verdict === 'PASS' && l2.keys_common && l2.verdict === 'PASS' && l3 === 'PASS',
    '比对失败 ' + judge_log);
  return { ...pair, judge_log, protocol, a_cmd, b_cmd, ignore_patterns, volatile_patterns, l1_rules_sha256,
    l1: l1.verdict, l2: l2.verdict, l3, measurements };
}

function intact(entry) {
  return entry?.status === 'collected' && entry.hashes && Object.keys(entry.hashes).length >= 4 &&
    Object.entries(entry.hashes).every(([file, hash]) => exists(file) && sha(file) === hash);
}

let captureSeq = 0;

export async function capture(driver, probe, dir, exchange) {
  // A failed equivalence check is remeasured within the same invocation, so
  // every capture gets its own file base instead of overwriting the previous
  // attempt's evidence (exchange refuses to overwrite an existing log file).
  captureSeq += 1;
  const base = dir + '/' + probe.name + (captureSeq === 1 ? '' : '-' + captureSeq);
  const protocol = probe.protocol ?? 'dsh';
  // DSH keeps the synthetic common marker; legacy derives the marker the two
  // raw echoes actually share (or omits cmd when nothing >= 3 chars is shared).
  const marker = protocol === 'legacy' ? legacyEchoMarker(probe.a, probe.b) : 'ab_' + probe.name + '_';
  const pair = { driver, scenario: probe.scenario, measure_id: probe.name, protocol,
    ...(marker ? { cmd: marker } : {}),
    a_cmd: probe.a, b_cmd: probe.b, a_log: base + '-a.log', b_log: base + '-b.log',
    snap_a: base + '-a.snap', snap_b: base + '-b.snap' };
  // Always restart an interrupted pair at A. A returned prompt permits the next
  // driver to run even if one of the two commands was not available.
  // Legacy probes may declare a bounded post-prompt window for asynchronous
  // events (e.g. an alarm callback printed after the shell prompt).
  const settle = probe.protocol === 'legacy' && probe.post_prompt_ms ? { settleMs: probe.post_prompt_ms } : undefined;
  const a = await exchange(pair.a_cmd, pair.a_log, settle);
  const b = await exchange(pair.b_cmd, pair.b_log, settle);
  try {
    write(pair.snap_a, sampleProbe(probe, a, 'a').snapshot);
    write(pair.snap_b, sampleProbe(probe, b, 'b').snapshot);
    const files = [pair.a_log, pair.b_log, pair.snap_a, pair.snap_b];
    return { status: 'collected', pair, hashes: Object.fromEntries(files.map(f => [f, sha(f)])) };
  } catch (e) {
    return { status: 'retry', reason: e.message, logs: [pair.a_log, pair.b_log] };
  }
}

/**
 * Collect every non-blocked probe pair and judge it BEFORE publishing `cases`.
 * Real hm2b has no in-band way to reopen a completed cases step, so a genuine
 * mismatch (L1/L2/L3) is remeasured once in this invocation; if it still fails
 * the step throws without publishing and the next invocation resumes.
 */
export async function collect(ctx, plan, migration) {
  const build = facts('build', ctx.id), burn = facts('burn', ctx.id), serial = facts('serial', ctx.id);
  const port = facts('driver-port', ctx.id);
  check(['build', 'serial', 'burn'].every(id => ctx.state.steps.some(s => s.id === id && s.status === 'completed')),
    '先完成 build/serial/burn');
  check(build.image === burn.image && sha(build.image) === build.sha256 && build.sha256 === burn.image_sha256 &&
    burn.boot_version?.trim() && burn.shell_probe?.bytes > 0, '镜像或启动证据不一致');
  const args = [runner, '--run-id', ctx.id];
  const frozen = JSON.parse(execute(process.execPath, [...args, '--dry-run']));
  check(frozen.image_sha256 === build.sha256 && frozen.verification_plan_sha256 === build.verification_plan_sha256, '专项计划与构建不符');
  const key = captureKey(ctx, build, burn);
  const progress = ctx.dir + '/progress.json';
  const prior = json(progress, {});
  const state = prior.key === key ? prior : { key, rows: {} };
  const save = () => write(progress, state);
  const dir = fs.mkdtempSync(ctx.dir + '/attempt-').replaceAll('\\', '/');
  const version_log = dir + '/version.log';
  const runFacts = { image: build.image, image_sha256: build.sha256, boot_version: burn.boot_version, version_log,
    verification_plan_sha256: build.verification_plan_sha256, ab_runs: [], scenario_gaps: [], specialized: [], xts_level1: [], judge_logs: [] };

  const proofBy = new Map();
  const blockedBy = new Map();
  const preIssues = new Map();
  for (const r of plan.rows) {
    proofBy.set(r.driver, migration.find(x => x.driver === r.driver));
    const blocked = (Array.isArray(port.blocked_drivers) ? port.blocked_drivers : [])
      .find(b => b && b.driver === r.driver && hardwareBlocked(b));
    if (blocked) blockedBy.set(r.driver, blocked);
    else {
      const issues = [...(proofBy.get(r.driver)?.issues ?? [])];
      // Explicit registrations skip DSH_AB_EXPORT in inspect(); their audit
      // issues are enforced here as well so a handcrafted/missing migration
      // record can never publish cases for an invalid registration.
      if (r.registration && r.registration.requiresExportMacro === false) issues.push(...(r.registration.issues ?? []));
      if (issues.length) preIssues.set(r.driver, [...new Set(issues)]);
    }
  }
  // Only commands declared by the plan (plus the fixed version probe) may be
  // written to the serialhub queue; serial.mjs re-validates every command.
  // Rows with unresolved static issues are not sent to the board at all.
  const allowed = new Set(['version']);
  for (const r of plan.rows) {
    if (blockedBy.has(r.driver) || preIssues.has(r.driver) || !r.probe) continue;
    for (const probe of [r.probe, ...r.extra]) { allowed.add(probe.a); allowed.add(probe.b); }
  }

  await withBoard(ctx, serial, burn, async (exclusive, token) => {
    await exclusive(async exchange => {
      const lines = await exchange('version', version_log);
      check(lines.some(line => line.includes(burn.boot_version)) && !lines.some(line => invalid.test(line)), '串口版本与本轮烧录不符');
      state.version_log = version_log;
      state.version_sha256 = sha(version_log);
      for (const r of plan.rows) {
        const n = r.driver;
        if (blockedBy.has(n)) {
          const blocked = blockedBy.get(n);
          state.rows[n] = { status: 'blocked', reason: blocked.reason, evidence: blocked.evidence,
            ...(blocked.kind !== undefined ? { kind: blocked.kind } : {}), blocker: blocked };
          runFacts.scenario_gaps.push(blocked);
          save();
          continue;
        }
        if (preIssues.has(n)) {
          const issues = preIssues.get(n);
          state.rows[n] = { status: 'retry', issues, reason: '前置检查未通过：' + issues.join('；') };
          save();
          continue;
        }
        const scenarios = state.rows[n]?.scenarios ?? {};
        const entry = state.rows[n] = { status: 'running', scenarios };
        for (const probe of r.probe ? [r.probe, ...r.extra] : []) {
          const retry = json(ctx.dir + '/retry-' + probe.name + '.json', {});
          const previous = scenarios[probe.name];
          if (!intact(previous) || (retry.key === key && retry.a_log === previous.pair.a_log)) {
            scenarios[probe.name] = { status: 'running', dir };
            save();
            scenarios[probe.name] = await capture(n, probe, dir, exchange);
            save();
          }
        }
      }

      // Judge every collected pair now; a mismatch is remeasured once. Capture /
      // sample failures (e.g. unknown command) keep their retry state and are
      // remeasured on the next invocation instead of guessing.
      for (const r of plan.rows) {
        if (blockedBy.has(r.driver) || preIssues.has(r.driver) || !r.probe) continue;
        const entry = state.rows[r.driver];
        for (const probe of [r.probe, ...r.extra]) {
          const result = entry.scenarios[probe.name];
          if (!result || result.status !== 'collected' || !intact(result)) continue;
          let judgment = null;
          try {
            judgment = await judge(result.pair, probe);
          } catch (error) {
            // Mark the collected pair as retry and remeasure once in-band.
            entry.scenarios[probe.name] = { status: 'retry', reason: error.message,
              logs: [result.pair.a_log, result.pair.b_log], dir };
            write(ctx.dir + '/retry-' + probe.name + '.json', { key, a_log: result.pair.a_log, reason: error.message });
            save();
            const retry = await capture(r.driver, probe, dir, exchange);
            entry.scenarios[probe.name] = retry;
            save();
            if (retry.status === 'collected') {
              try {
                judgment = await judge(retry.pair, probe);
              } catch (second) {
                entry.scenarios[probe.name] = { ...retry, status: 'retry', reason: second.message };
                write(ctx.dir + '/retry-' + probe.name + '.json', { key, a_log: retry.pair.a_log, reason: second.message });
                save();
                continue;
              }
            } else {
              write(ctx.dir + '/retry-' + probe.name + '.json', { key, a_log: result.pair.a_log, reason: retry.reason ?? error.message });
              continue;
            }
          }
          // Equivalence passed: a pending retry marker is no longer needed.
          try { fs.rmSync(ctx.dir + '/retry-' + probe.name + '.json', { force: true }); } catch { /* ignore */ }
          runFacts.judge_logs.push(judgment.judge_log);
        }
      }
    }, allowed);

    // Run the existing frozen specialized/XTS plan after the driver pairs.
    // It owns the same hub lock, so leave the exclusive section first. The
    // 1800s default lock TTL covers the 900s runner timeout.
    if (frozen.specialized.length || frozen.xts_level1.length) {
      const log = execute(process.execPath, [...args, '--execute', '--lock-token', token], { timeout: 900000 });
      // The real runner prints the report file path as its last stdout line;
      // test doubles may print the JSON report directly. Accept both.
      const output = String(log).trim().split(/\r?\n/);
      const last = (output.at(-1) ?? '').trim();
      let report;
      try {
        report = last.startsWith('{') ? JSON.parse(last) : json(last);
      } catch {
        throw new Error('专项或 XTS 执行器未返回可解析的报告（最后一行：' + last.slice(0, 200) + '）');
      }
      check(report.status === 'COMPLETE' && report.run_id === ctx.id && report.facts.image_sha256 === build.sha256,
        '专项或 XTS 未完成');
      runFacts.specialized = report.facts.specialized;
      runFacts.xts_level1 = report.facts.xts_level1;
    }
  }, { allowed });

  for (const r of plan.rows) {
    const n = r.driver;
    const entry = state.rows[n];
    if (!entry || entry.status === 'blocked') continue;
    const proof = proofBy.get(n);
    const issues = preIssues.get(n) ?? [...(proof?.issues ?? [])];
    entry.issues = [...new Set(issues)];
    if (r.chain) {
      // Informational only: T3 PASS is decided by t3.validateMiniNative in
      // closeout from the independent variant evidence, never from this marker.
      const boot = exists(burn.boot_log) ? read(burn.boot_log) : '';
      if (boot.includes(burn.boot_version)) entry.boot_log = burn.boot_log;
    }
    let reason = preIssues.has(n) ? (entry.reason ?? '前置检查未通过：' + preIssues.get(n).join('；')) : undefined;
    for (const probe of r.probe ? [r.probe, ...r.extra] : []) {
      const result = entry.scenarios?.[probe.name];
      if (result?.status === 'collected' && !result.reason && intact(result)) runFacts.ab_runs.push(result.pair);
      else reason ??= result?.reason ?? ('未采集 ' + probe.name);
    }
    entry.status = reason ? 'retry' : 'collected';
    if (reason) entry.reason = reason;
    else delete entry.reason;
    save();
  }
  const problems = plan.rows.map(r => [r.driver, state.rows[r.driver]])
    .filter(([, item]) => item && (item.status === 'retry' || item.issues?.length));
  console.log('已调度 ' + plan.rows.length + ' 款，A/B 采集 ' + runFacts.ab_runs.length + ' 对。详见 ' + progress);
  if (problems.length || !runFacts.ab_runs.length) {
    const failure = new Error('仍需处理 ' + problems.map(([n, item]) => n + ' ' + (item.reason ?? item.issues.join(' '))).join('，') +
      '。串口恢复后重跑本步骤。缺实现或入链须按 hm2b 回退修复后重新构建和烧录。');
    // Only a real probe failure can require a new implementation. Transport
    // timeouts and missing replies stay on the resumable serial queue.
    failure.repairDrivers = problems.filter(([, item]) => Object.values(item.scenarios ?? {}).some(s =>
      s.status === 'retry' && s.logs?.some(f => exists(f) && /DSH_FAIL\s+\w+\s+rc=/.test(read(f))))).map(([n]) => n);
    throw failure;
  }
  publish(ctx, 'cases', runFacts, [ctx.dir + '/plan.json', progress, version_log,
    ...runFacts.ab_runs.flatMap(p => [p.a_log, p.b_log]), ...new Set(runFacts.judge_logs)]);
}

export async function compare(ctx, plan) {
  const cases = facts('cases', ctx.id);
  const progress = json(ctx.dir + '/progress.json');
  check(cases.image_sha256 === facts('build', ctx.id).sha256 && progress.version_log === cases.version_log, '本次 cases 与进度不符');
  const equivalence = [];
  const errors = [];
  for (const r of plan.rows.filter(row => row.probe)) {
    const entry = progress.rows[r.driver];
    if (entry?.status === 'blocked') continue;
    for (const probe of [r.probe, ...r.extra]) {
      const result = entry?.scenarios?.[probe.name];
      try {
        const candidates = cases.ab_runs.filter(p => p.driver === r.driver && p.scenario === probe.scenario);
        const pair = candidates.find(p => p.measure_id === probe.name) ?? (candidates.length === 1 ? candidates[0] : undefined);
        check(pair && intact(result) && Object.entries(result.pair).every(([k, v]) => pair[k] === v), '日志不完整或已变更');
        equivalence.push(await judge(pair, probe));
      } catch (e) {
        errors.push(probe.name + ' ' + e.message);
        // Keep the submitted cases artifacts immutable. The next cases attempt
        // must remeasure a non-equivalent pair even if all four files survived.
        write(ctx.dir + '/retry-' + probe.name + '.json', { key: progress.key, a_log: result?.pair?.a_log });
      }
    }
  }
  check(!errors.length && equivalence.length && equivalence.length === cases.ab_runs.length,
    '逐项比对未通过 ' + errors.join('，') + '，回 cases 复测差异项');
  publish(ctx, 'green-compare', { all_pass: true, evaluated: equivalence.length, equivalence },
    [ctx.dir + '/plan.json', ...equivalence.map(r => r.judge_log)]);
}

export function closeout(ctx, plan) {
  const { equivalence } = facts('green-compare', ctx.id);
  const progress = json(ctx.dir + '/progress.json');
  const migration = json(ctx.dir + '/cases/migration.json');
  const build = facts('build', ctx.id);
  const port = facts('driver-port', ctx.id, true);
  const excluded = plan.rows.filter(r => r.layer === 'T3' && progress.rows[r.driver]?.status === 'blocked').map(r => r.driver);
  // Independent mini-native evidence replaces the old main-boot-log DSH_CHAIN
  // marker check for every T3 driver (docs §4.2); missing/invalid evidence fails.
  const mini = plan.rows.some(r => r.layer === 'T3')
    ? validateMiniNative(ctx, plan, build, { exclude: excluded }) : null;
  const drivers = plan.rows.map(r => {
    const driver = r.driver, layer = r.layer;
    const item = progress.rows[driver];
    const proof = migration.find(x => x.driver === driver);
    if (item?.status === 'blocked') {
      const blocker = item.blocker ?? { driver, reason: item.reason, evidence: item.evidence,
        ...(item.kind !== undefined ? { kind: item.kind } : {}) };
      check(hardwareBlocked(blocker), driver + ' 的阻塞原因不是可回查的硬件限制，须重新入队处理');
      if (plan.rows.length === 38 || Array.isArray(port.blocked_drivers)) {
        const current = common.hardwareBlockers(port).get(driver);
        check(current && current.reason === blocker.reason && common.classifyBlocker(current).kind === common.classifyBlocker(blocker).kind &&
          JSON.stringify(evidenceList(current.evidence)) === JSON.stringify(evidenceList(blocker.evidence)),
          driver + ' 的板测限制与本轮迁移记录不符，须回到 cases 重新采集');
      }
      return { driver, layer, verdict: 'SKIP', reason: blocker.reason,
        kind: common.classifyBlocker(blocker).kind, purity: proof?.purity?.verdict ?? 'pending',
        equivalence: 'N/A', status_basis: 'env_limited_recorded', evidence: evidenceList(blocker.evidence) };
    }
    check(item?.status === 'collected' && !item.issues?.length && proof?.purity?.verdict === 'PASS', driver + ' 未完成');
    const baseEvidence = [proof.purity.nm_output, proof.hal_seq?.judge_log, ctx.dir + '/cases/migration.json',
      '.drvport/evidence/build.json', progress.version_log].filter(Boolean);
    if (layer === 'T3' || r.chain) {
      check(layer === 'T3', driver + ' 非 T3 层不得使用 mini_native_boot_chain 终态口径');
      const verdict = mini?.drivers?.[driver];
      check(verdict?.passed === true, driver + ' ' + (verdict?.issues?.length ? verdict.issues.join('；') : '缺独立 mini-native 变体证据'));
      const variant = mini.variant ?? {};
      const directed = Array.isArray(verdict.evidence) ? verdict.evidence : [];
      const capture_log = variant.captures?.[driver]?.log
        ?? directed.find(item => item !== mini.variant_file && item !== variant.boot_log);
      const chain_marker = 'DSH_CHAIN ' + driver;
      const readback_line = typeof verdict.readback_line === 'string' ? verdict.readback_line.trim() : '';
      const positiveReadback = new RegExp('^DSH_CHAIN ' + driver + ' mini-native [1-9]\\d*$');
      check(positiveReadback.test(readback_line),
        driver + ' 缺独立 mini-native 正字节读回行（validateMiniNative 未给出 readback_line）');
      check(typeof capture_log === 'string' && capture_log.trim() !== '', driver + ' 缺独立 mini-native 捕获日志指针');
      check(typeof variant.variant_id === 'string' && variant.variant_id.trim() !== ''
        && typeof variant.boot_version === 'string' && variant.boot_version.trim() !== ''
        && /^[0-9a-f]{64}$/.test(String(variant.image_sha256 ?? '')),
        driver + ' 的 mini-native 变体记录缺 variant_id/boot_version/image_sha256');
      // The independent mini-native record stays visible as its own field; the
      // generic evidence_contains marker is the exact positive DSH_CHAIN line
      // present in the cited capture log (never the old T2 build-only proof).
      const evidence = [...new Set([...baseEvidence, mini.variant_file, ...directed, capture_log].filter(Boolean))];
      const mini_native = {
        variant_id: variant.variant_id,
        image_sha256: variant.image_sha256,
        boot_version: variant.boot_version,
        variant_file: mini.variant_file,
        boot_log: variant.boot_log,
        capture_log,
        chain_marker,
        readback_line,
        ...(verdict.bytes !== undefined ? { bytes: verdict.bytes } : {}),
        ...(verdict.command ? { command: verdict.command } : {}),
        ...(variant.elf_sha256 ? { elf_sha256: variant.elf_sha256 } : {}),
        ...(variant.defconfig_sha256 ? { defconfig_sha256: variant.defconfig_sha256 } : {}),
      };
      return { driver, layer, purity: 'PASS', verdict: 'PASS', evidence,
        equivalence: 'N/A (mini-native boot chain)', status_basis: 'mini_native_boot_chain',
        evidence_contains: readback_line, mini_native };
    }
    const evidence = [...baseEvidence, item.boot_log].filter(Boolean);
    let eq;
    for (const probe of r.probe ? [r.probe, ...r.extra] : []) {
      eq = equivalence.find(e => e.driver === driver && e.scenario === probe.scenario &&
        (e.measure_id === undefined || e.measure_id === probe.name));
      check(intact(item.scenarios[probe.name]) && eq?.l1 === 'PASS' && eq.l2 === 'PASS' && eq.l3 === 'PASS', driver + ' 比对未通过');
      evidence.push(eq.a_log, eq.b_log, eq.judge_log);
    }
    const first = r.probe;
    let evidenceContains;
    if (first) {
      if ((first.protocol ?? 'dsh') === 'legacy') {
        // Legacy has no synthetic DSH_RESULT line. Cite the L2 readback
        // measurement actually recorded in judge_log (`readback=<value>`), so
        // the gate can find the marker in a cited evidence file.
        evidenceContains = readbackCriterion(eq);
        check(evidenceContains, driver + ' 缺可回查的 L2 读回判据串（judge 测量缺 readback= 快照）');
      } else {
        evidenceContains = 'DSH_RESULT ' + first.name + ' ok';
      }
    }
    return { driver, layer, purity: 'PASS', verdict: 'PASS', evidence: [...new Set(evidence)],
      equivalence: r.chain ? 'N/A (mini-native boot chain)' : 'PASS',
      status_basis: r.probe ? 'board_ab_pass' : r.chain ? 'no_cli_face' : 't2_build_only',
      ...(evidenceContains && { evidence_contains: evidenceContains }) };
  });
  check(!mini || mini.ok === true || excluded.length === plan.rows.filter(r => r.layer === 'T3').length,
    '独立 mini-native 变体校验未通过：' + (mini?.issues ?? []).join('；'));
  // Closeout always takes the full roster, even for a scoped --drivers run.
  // Never carry a previous image's PASS forward as a result of this one.
  const master = json('.hm2b/runs/' + ctx.id + '/platform.json').evidence.nativeSurvey.masterData;
  for (const [driver, meta] of Object.entries(master)) {
    if (!drivers.some(d => d.driver === driver)) drivers.push({
      driver, layer: meta.verify, purity: 'pending', verdict: 'SKIP', reason: '批次未到，本轮 --drivers 范围外',
      status_basis: 'no_cli_face', equivalence: 'N/A', evidence: [ctx.dir + '/plan.json'],
    });
  }
  const out = { schema: 'drvport.native-final-state/v1', run_id: ctx.id, recorded_at: timestamp(), drivers };
  const dest = '.drvport/native-final-state.json';
  // Refresh only an unchanged, executor-generated table. The original run's
  // copy is kept, and manual edits never get overwritten on resume or reuse.
  const old = exists(dest) ? read(dest) : null;
  let owner;
  try { owner = JSON.parse(old)?.run_id; } catch { /* preserve manual content */ }
  const generated = typeof owner === 'string' && /^[a-zA-Z0-9_-][\w.-]+$/.test(owner)
    ? 'logs/hm2b/' + owner + '/driver-batch/native-final-state.json' : null;
  const publishTable = old === null || (generated && exists(generated) && read(generated) === old);
  ctx.ensureActive();
  const draft = write(ctx.dir + '/native-final-state.json', out);
  if (publishTable) write(dest, out);
  const goal = '.drvport/GOAL.md';
  if (exists(goal)) {
    const text = read(goal);
    let progressTable = false;
    const updated = text.split('\n').map(line => {
      if (!line.trim().startsWith('|')) progressTable = false;
      if (line.includes('纯度') && line.includes('等价') && line.includes('终态')) progressTable = true;
      if (!progressTable) return line;
      const cells = line.split('|').map(c => c.trim());
      if (cells.length !== 7) return line;
      const [, name, batch] = cells;
      const row = drivers.find(d => d.driver === name);
      if (!row || !/^C[0-3]/i.test(batch)) return line;
      return '| ' + [name, batch, row.purity, row.verdict === 'PASS' ? 'PASS' : 'N/A', row.verdict].join(' | ') +
        ' |' + (line.endsWith('\r') ? '\r' : '');
    }).join('\n');
    if (text !== updated) write(goal, updated);
  }
  console.log('已汇总逐款验收表 ' + draft + (publishTable ? '，已同步本轮终态表。' : '，已保留手工表，请合并并核对。'));
}
