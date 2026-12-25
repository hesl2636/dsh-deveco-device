import fs from 'node:fs';
import { isDeepStrictEqual as equal } from 'node:util';
import { check, exists, facts, json, local, read, sha, write } from './common.mjs';
import { migrationPolicy } from './migration-policy.mjs';

const draft = step => '.drvport/evidence/' + step + '.json';
const stages = ['driver-port', 'build', 'integrate', 'consume', 'serial', 'burn', 'cases', 'green-compare', 'diagnose', 'handoff', 'closeout'];

export function currentOnly(ctx, data) {
  // Check nested references as well as top-level artifacts. Baseline snapshots
  // explicitly inherited by the runner are upstream of driver-port.
  for (const m of JSON.stringify(data).replaceAll('\\\\', '/').matchAll(/logs\/hm2b\/([^/"]+)\//g)) {
    check(m[1] === ctx.id, '检测到历史运行 ' + m[1] + ' 的产物。请重采本轮 ' + ctx.step + ' 证据，禁止复制后改运行号');
  }
}

export function restoreSubmitted(ctx) {
  for (const step of stages.slice(0, stages.indexOf(ctx.step))) {
    const file = '.hm2b/runs/' + ctx.id + '/evidence/' + step + '.json';
    const required = ['driver-port', 'build', 'burn', 'cases', 'green-compare'].includes(step);
    if (!exists(file) && !required) continue;
    const record = json(file, null);
    check(record?.step === step && record.run_id === ctx.id && record.platform === 'd21x' && record.facts,
      '缺少本轮已提交的 ' + step + ' 归档。请恢复本次运行，勿以工作草稿代替');
    const dest = draft(step);
    const before = exists(dest) ? read(dest) : null;
    if (before !== null) {
      try { if (equal(record, JSON.parse(before))) continue; } catch { /* save invalid draft as well */ }
    }
    ctx.ensureActive();
    if (before !== null) write(ctx.dir + '/conflicts/' + step + '-' + sha(dest) + '.json', before);
    write(dest, record);
    console.log('已从本轮提交归档恢复 ' + step + '，原草稿保存在 conflicts。');
  }
}

export function checkDraft(ctx) {
  const data = json(draft(ctx.step), null);
  check(data?.run_id === ctx.id && data.step === ctx.step && data.platform === 'd21x' && data.facts,
    '需要本轮 ' + ctx.step + ' 证据');
  currentOnly(ctx, data);
  if (ctx.step === 'driver-port' && !ctx.state.baseline_run_id) {
    check(!data.facts.native_files?.some(f => /^imported:/.test(f.source)),
      '独立迁移禁止跨轮导入 native 文件，按本轮 SDK 生成并重编');
  }
  return data.facts;
}

export function captureKey(ctx, build, burn) {
  return [ctx.id, build.sha256, burn.boot_version, build.verification_plan_sha256, sha(ctx.dir + '/plan.json')].join('/');
}

function captureFile(ctx, file) {
  check(file && exists(file) && local(file).startsWith(ctx.dir + '/attempt-') &&
    local(fs.realpathSync(file)) === local(file), '缺少本轮独立采集日志 ' + file);
}

export function verifyCases(ctx, plan) {
  const build = facts('build', ctx.id), burn = facts('burn', ctx.id);
  const cases = facts('cases', ctx.id);
  const progress = json(ctx.dir + '/progress.json', null);
  const port = facts('driver-port', ctx.id);
  const policy = migrationPolicy(plan, port);
  const resume = '。运行 node ' + ctx.dir + '/main.mjs --auto 补测，保留已通过的本轮场景';
  check(!policy.reopened.size, '以下驱动有可测路径，须重新迁移 ' + [...policy.reopened].join('、'));
  check(progress?.key === captureKey(ctx, build, burn) && progress.version_log === cases.version_log &&
    build.sha256 === burn.image_sha256 && cases.image_sha256 === build.sha256 &&
    cases.boot_version === burn.boot_version && cases.verification_plan_sha256 === build.verification_plan_sha256,
    '缺本轮烧录及采集进度或固件已改变' + resume);
  captureFile(ctx, cases.version_log);
  check(sha(cases.version_log) === progress.version_sha256 && read(cases.version_log).includes(burn.boot_version),
    '串口版本证据有变' + resume);
  const expected = [], gaps = [];
  for (const row of plan.rows) {
    const entry = progress.rows[row.driver];
    const limit = policy.board.get(row.driver);
    if (limit) {
      check(entry?.status === 'blocked' && equal(entry.blocker, limit), row.driver + ' 硬件判定与迁移归档不一致');
      gaps.push(limit);
      continue;
    }
    check(entry?.status === 'collected' && !entry.issues?.length, row.driver + ' 板测未完成' + resume);
    for (const probe of row.probe ? [row.probe, ...(row.extra ?? [])] : []) {
      const item = entry.scenarios?.[probe.name], pair = item?.pair;
      check(item?.status === 'collected' && !item.reason && pair?.driver === row.driver &&
        pair.measure_id === probe.name && pair.a_cmd === probe.a && pair.b_cmd === probe.b,
        row.driver + ' 缺本轮场景 ' + probe.name + resume);
      for (const file of [pair.a_log, pair.b_log, pair.snap_a, pair.snap_b]) {
        captureFile(ctx, file);
        check(item.hashes?.[file] === sha(file), '板测日志已变化 ' + file + resume);
      }
      expected.push(pair);
    }
  }
  check(expected.length && equal(cases.ab_runs, expected) && equal(cases.scenario_gaps ?? [], gaps),
    '提交的 A/B 或限制清单与逐款采集结果不同' + resume);
  const generated = json(ctx.dir + '/cases.json', null);
  check(generated?.run_id === ctx.id && equal(generated.facts.ab_runs, expected) &&
    ['specialized', 'xts_level1'].every(k => equal(generated.facts[k], cases[k])),
    '请使用本轮执行器生成的用例和专项证据' + resume);
}

export function verifyComparison(ctx) {
  const generated = json(ctx.dir + '/green-compare.json', null);
  const result = facts('green-compare', ctx.id);
  check(generated?.run_id === ctx.id && generated.facts.all_pass && result.all_pass &&
    equal(result.equivalence, generated.facts.equivalence) && result.evaluated === generated.facts.evaluated,
    '比对结果与本轮逐项重算不一致，请合并本轮 green-compare.json');
}

export function verifyTable(ctx) {
  const table = json('.drvport/native-final-state.json', null);
  const rebuilt = json(ctx.dir + '/native-final-state.json');
  check(table?.run_id === ctx.id && equal(table.drivers, rebuilt.drivers),
    '终态表与本轮逐款采集不一致，请核对执行器生成的 ' + ctx.dir + '/native-final-state.json');
  currentOnly(ctx, table);
}
