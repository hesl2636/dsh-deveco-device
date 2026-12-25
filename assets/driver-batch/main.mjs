import { fileURLToPath } from 'node:url';
import {
  active, check, exists, facts, json, local, sha, timestamp, upgradeLegacyAbHeader, write,
} from './common.mjs';
import { migrationPolicy, migrationProof, fullMigration, repairGeneratedInit } from './migration-policy.mjs';
import { installMeasuredProbes } from './probe-recipes.mjs';
import { makePlan, handoff } from './plan.mjs';
import { inspect, linkReport, outputDir } from './migrate.mjs';
import { ensureLinked, verifyLinked, verifyBurn } from './rebuild.mjs';
import { restartMigration } from './repair.mjs';
import { checkDraft, restoreSubmitted, verifyCases, verifyComparison, verifyTable } from './run-proof.mjs';
import { collect, compare, closeout } from './verify.mjs';
import {
  LEDGER_SCHEMA, acquireLock, failureClass, inspectLock, makeLedger, readLedger, requeueDriver,
  sourceSignature,
} from './ledger.mjs';

const argv = process.argv.slice(2);
const has = name => argv.includes(name);
const valueOf = name => {
  const i = argv.indexOf(name);
  return i >= 0 && i + 1 < argv.length && !argv[i + 1].startsWith('--') ? argv[i + 1] : undefined;
};

const MODES = ['--auto', '--compile', '--review', '--prepare', '--status', '--requeue'];
const selectedModes = MODES.filter(has);
check(selectedModes.length <= 1, '一次只能选择一种模式：' + selectedModes.join(' / '));
const mode = selectedModes[0]?.slice(2) ?? 'auto';

function maxAttemptsValue() {
  const raw = valueOf('--max-attempts') ?? process.env.DSH_BATCH_MAX_ATTEMPTS ?? '3';
  const text = String(raw).trim();
  const value = Number(text);
  check(/^\d+$/.test(text) && Number.isInteger(value) && value >= 1 && value <= 50, 'max attempts 必须为 1-50 的整数，当前 ' + raw);
  return value;
}

const dir = local(fileURLToPath(new URL('.', import.meta.url)));
const binding = json(dir + '/binding.json');
const { id, sid } = binding ?? {};
check(typeof id === 'string' && typeof sid === 'string' && /^[A-Za-z0-9_-][\w.-]+$/.test(id) &&
  dir === 'logs/hm2b/' + id + '/driver-batch', '运行目录与会话绑定不符');
const statePath = '.hm2b/runs/' + id + '/state.json';
const storedState = json(statePath, null);

function nextLine(next) {
  return '[DSH_NEXT] ' + JSON.stringify(next ?? null);
}

function actionHint(ctx, next) {
  if (!next) return '';
  if (next.action === 'compile') return '执行 node "' + ctx.dir + '/main.mjs" --compile 自动增量编译 ' + next.driver + ' 并继续下一款。';
  if (next.action === 'requeue') return '执行 node "' + ctx.dir + '/main.mjs" --requeue ' + next.driver + ' 重新入队。';
  return '读 ' + ctx.dir + '/plans/' + next.driver + '.md、' + ctx.dir + '/static/' + next.driver + '/map.txt 与 logs/ab-plan/' + next.driver +
    '.md，按映射完成真实原生实现、登记与测量回调后执行 node "' + ctx.dir + '/main.mjs" --compile，按输出继续下一款。';
}

/** Human work order; ALWAYS ends with exactly one single-line [DSH_NEXT] JSON line. */
function printWorkOrder(ctx, ledger, { prefix = '' } = {}) {
  const c = ledger.counts ?? {};
  console.log((prefix ? prefix + ' ' : '') + '逐款队列（' + ledger.step + '）：已核验 ' + (c.verified ?? 0) + '/' + (c.total ?? 0) +
    ' · 待实现 ' + (c.needs_author ?? 0) + ' · 待编译 ' + (c.needs_compile ?? 0) + ' · 编译失败 ' + (c.compile_failed ?? 0) +
    ' · 延后 ' + (c.deferred ?? 0) + ' · 硬件受限 ' + (c.hardware_blocked ?? 0));
  if (ledger.board_limited?.length) console.log('板测受限，仍执行迁移核验：' + ledger.board_limited.join('、'));
  const next = ledger.next;
  if (next) {
    console.log('下一项 ' + next.driver + '（attempt ' + next.attempt + '/' + next.max_attempts + '，action=' + next.action +
      '，failure_class=' + (next.failure_class ?? 'none') + '，已完成 ' + (c.verified ?? 0) + '/' + (c.total ?? 0) + '）');
    if (next.codes?.length) console.log('  代码：' + next.codes.join(', '));
    if (next.issues?.length) console.log('  问题：' + next.issues.join('；'));
    if (next.files?.length) console.log('  文件：' + next.files.join('、'));
    console.log('  动作：' + actionHint(ctx, next));
  } else if (ledger.deferred?.length) {
    console.log('所有未完成款均已延后（deferred）：' + ledger.deferred.join('、') +
      '。修复源码（source_sig 变化会自动重新入队）或执行 node "' + ctx.dir + '/main.mjs" --requeue <驱动> 重新入队。');
  } else if ((c.hardware_blocked ?? 0) > 0 && (c.verified ?? 0) + (c.hardware_blocked ?? 0) === (c.total ?? 0)) {
    console.log('其余 ' + c.hardware_blocked + ' 款为经核实的硬件限制（' + ledger.hardware_blocked.join('、') + '），无待处理项。');
  } else if (c.total && (c.verified ?? 0) === c.total) {
    console.log('全部 ' + c.total + ' 款已核验，可提交本步。');
  } else {
    console.log('无下一项。');
  }
  console.log(nextLine(next));
}

/**
 * Analysis + auto-compile loop. One inspect pass compiles every compile-ready
 * row; the loop re-analyzes until no new compile attempt happened. Deferred rows
 * whose source_sig is unchanged are skipped, so they never hog the queue.
 */
async function drive(ctx, plan, { compile, readOnly, countAttempts, maxAttempts, build = null, inspectCtx = ctx }) {
  const port = facts('driver-port', ctx.id, true);
  const policy = migrationPolicy(plan, port);
  const blockers = policy.excluded;
  if (policy.reopened.size) {
    console.log('SDK 存在可用测量路径，已恢复排程 ' + [...policy.reopened].join('、') + '。核对对应工作单，修复后重新采集。');
  }
  const prev = readLedger(ctx.dir, ctx.id);
  const prevBy = prev?.drivers ?? {};
  const skip = new Set();
  for (const r of plan.rows) {
    const p = prevBy[r.driver];
    if (p && p.status === 'deferred' && p.source_sig && p.source_sig === sourceSignature(ctx, plan, r)) skip.add(r.driver);
  }
  const attempted = new Set();
  const compileInfo = new Map();
  // Rows already verified on this exact source_sig: SCons up-to-date decisions
  // (e.g. touched source mtime, unchanged content) must not be re-flagged.
  const trustCompile = new Set();
  for (const r of plan.rows) {
    const p = prevBy[r.driver];
    if (prev?.step === ctx.step && p && p.status === 'verified' && p.source_sig && p.source_sig === sourceSignature(ctx, plan, r)) trustCompile.add(r.driver);
  }
  let rows = [];
  for (let round = 0; round < 6; round++) {
    rows = await inspect(inspectCtx, plan, build, {
      policy, collectPurity: !!build && !readOnly && fullMigration(plan),
      compile: compile && !readOnly, readOnly, skipCompile: new Set([...skip, ...attempted]), compileInfo, trustCompile,
    });
    const fresh = rows.filter(r => r.compile?.attempted && !attempted.has(r.driver));
    if (!fresh.length) break;
    for (const r of fresh) {
      attempted.add(r.driver);
      compileInfo.set(r.driver, { attempted: true, ok: r.compile.ok, log: r.compile.log ?? null, error: r.compile.error ?? null });
    }
  }
  const ledger = makeLedger({ ctx, plan, rows, prev, maxAttempts, countAttempts, blockers, attempted });
  ledger.board_limited = [...policy.board.keys()].filter(n => !blockers.has(n));
  return { rows, ledger };
}

async function driverPort(ctx, plan, { mode, maxAttempts }) {
  const review = mode === 'review';
  const prepare = mode === 'prepare';
  let release = null;
  if (!review) {
    try { release = acquireLock(ctx, { waitMs: prepare ? 20000 : 3000 }); }
    catch (error) {
      if (error.code !== 'DSH_BATCH_LOCKED') throw error;
      const existing = readLedger(ctx.dir, ctx.id);
      console.log(error.message + '；本次不重复推进。');
      if (existing) printWorkOrder(ctx, existing);
      if (prepare) throw new Error('另一逐款执行器正在运行，未能完成 prepare 合并；稍后重试');
      return;
    }
  }
  try {
    if (!review) {
      ctx.ensureActive();
      upgradeLegacyAbHeader(ctx, plan);
      if (installMeasuredProbes(ctx, plan).length) plan = makePlan(ctx);
      repairGeneratedInit(ctx, plan);
      handoff(ctx, plan);
    }
    const { rows, ledger } = await drive(ctx, plan, { compile: !review, readOnly: review, countAttempts: !review, maxAttempts });
    if (review) {
      const held = inspectLock(ctx);
      if (held && !held.stale) {
        console.log('另一逐款执行器正在推进（pid ' + held.pid + '，step ' + held.step + '），本次只读复核不写台账。');
      } else {
        ctx.ensureActive();
        write(ctx.dir + '/ledger.json', ledger);
      }
    } else {
      ctx.ensureActive();
      write(ctx.dir + '/ledger.json', ledger);
    }

    const draft = json('.drvport/evidence/driver-port.json', null);
    const port = draft?.run_id === ctx.id ? (draft.facts ?? {}) : {};
    const hw = migrationPolicy(plan, port).board;
    const selected = rows.filter(r => !r.hardware_blocked);
    const ready = selected.filter(r => !r.issues.length);
    const pending = selected.filter(r => r.issues.length);
    const fields = {
      purity: ready.map(r => r.purity).filter(Boolean),
      hal_seq: ready.flatMap(r => r.hal_seq ? [r.hal_seq] : []),
    };
    if (!review) {
      ctx.ensureActive();
      write(ctx.dir + '/driver-port-fields.json', fields);
    }

    if (prepare && pending.length) {
      printWorkOrder(ctx, ledger, { prefix: 'prepare 未通过' });
      throw new Error('逐款迁移尚未全部完成（已核验 ' + ready.length + '/' + selected.length + '，待处理 ' + pending.length + '）：' +
        pending.map(r => r.driver + '(' + (failureClass(r.codes) ?? 'unresolved') + ')').join('、') +
        '。请按工作单继续后再执行 --prepare；全部延后时先 --requeue。');
    }

    if (prepare) {
      const coverage = migrationProof(plan, rows);
      const draftPath = '.drvport/evidence/driver-port.json';
      check(draft && draft.run_id === ctx.id && draft.step === 'driver-port' && draft.facts,
        '未找到本轮 driver-port 证据草稿 ' + draftPath + '；请先写入草稿再执行 --prepare');
      // Only valid hardware blockers may stay in blocked_drivers; software gaps
      // must remain in the author queue and cannot be submitted as blocked.
      const rawBlocked = Array.isArray(port.blocked_drivers) ? port.blocked_drivers : [];
      const dropped = rawBlocked.filter(b => !hw.has(b?.driver));
      if (dropped.length) {
        console.log('已从 blocked_drivers 移除软件类、已恢复或证据无效的限制：' + dropped.map(b => b?.driver).join('、'));
      }
      if (Array.isArray(port.blocked_drivers) || hw.size) port.blocked_drivers = [...hw.values()];
      // Merge per driver: keep manual entries, add missing ready rows, refresh non-PASS ones.
      const mergeBy = (existing, incoming, keyOf) => {
        const out = Array.isArray(existing) ? [...existing] : [];
        for (const item of incoming) {
          const key = keyOf(item);
          const index = out.findIndex(x => keyOf(x) === key);
          if (index < 0) out.push(item);
          else if (String(out[index]?.verdict ?? '').toUpperCase() !== 'PASS') out[index] = item;
        }
        return out;
      };
      if (fields.purity.length || Array.isArray(port.purity)) port.purity = mergeBy(port.purity, fields.purity, p => String(p.obj ?? ''));
      if (fields.hal_seq.length || Array.isArray(port.hal_seq)) port.hal_seq = mergeBy(port.hal_seq, fields.hal_seq, h => String(h.driver ?? h.orig ?? ''));
      if (fullMigration(plan)) port.migration_coverage = coverage;
      draft.facts = port;
      draft.recorded_at = timestamp();
      ctx.ensureActive();
      write(draftPath, draft);
      console.log('已合并 ' + ready.length + ' 款纯度和 HAL 字段到 ' + draftPath + '，完成整批构建与提交。');
    }

    printWorkOrder(ctx, ledger, { prefix: review ? '只读复核' : '' });
  } finally {
    release?.();
  }
}

async function buildStep(ctx, plan, { mode, maxAttempts }) {
  const review = mode === 'review';
  const prepare = mode === 'prepare';
  const build = facts('build', ctx.id, true);
  if (fullMigration(plan) && !review) {
    const unlock = acquireLock(ctx, { waitMs: 20000 });
    try {
      const linked = ensureLinked(ctx, plan);
      console.log('统一镜像证据 ' + ctx.dir + '/build/relink.json。compile_log=' + linked.compile_log);
      if (!prepare && build.sha256 !== linked.sha256) {
        linkReport(ctx, plan, linked.elf);
        console.log('请使用上述新镜像完成预检、专项计划与 build.json，勿重新使用旧 build 草稿。');
        return;
      }
      if (prepare) checkDraft(ctx);
      verifyLinked(ctx, plan, build);
    } finally { unlock(); }
  }
  const file = valueOf('--elf') ?? build.elf;
  if (!file || !exists(file)) {
    const message = '尚无本轮构建 ELF；完成镜像构建后执行 node ' + ctx.dir + '/main.mjs --elf <本次ELF路径>，用 ab-coexist.json 填构建证据。';
    if (prepare) throw new Error(message.replace('。', '') + ' 完成后再 --prepare。');
    console.log(message);
    return;
  }
  if (!build.elf || !build.elf_sha256) {
    const message = '当前 build 证据不属于本轮或缺少 elf/elf_sha256；请先完成构建并写入 .drvport/evidence/build.json。';
    if (prepare) throw new Error(message);
    console.log(message);
    return;
  }
  let release = null;
  if (!review) {
    try { release = acquireLock(ctx, { waitMs: prepare ? 20000 : 3000 }); }
    catch (error) {
      if (error.code !== 'DSH_BATCH_LOCKED') throw error;
      const existing = readLedger(ctx.dir, ctx.id);
      console.log(error.message + '；本次不重复推进。');
      if (existing) printWorkOrder(ctx, existing);
      if (prepare) throw new Error('另一逐款执行器正在运行，未能完成 prepare 合并；稍后重试');
      return;
    }
  }
  try {
    if (prepare && fullMigration(plan)) verifyLinked(ctx, plan, build);
    const report = review ? null : linkReport(ctx, plan, file);
    const inspectCtx = { ...ctx, dir: ctx.dir + '/build' };
    const { rows, ledger } = await drive(ctx, plan, {
      compile: false, readOnly: review, countAttempts: !review, maxAttempts, build, inspectCtx,
    });
    if (review) {
      const held = inspectLock(ctx);
      if (held && !held.stale) {
        console.log('另一逐款执行器正在推进（pid ' + held.pid + '，step ' + held.step + '），本次只读复核不写台账。');
      } else {
        ctx.ensureActive();
        write(ctx.dir + '/ledger.json', ledger);
      }
    } else {
      ctx.ensureActive();
      write(ctx.dir + '/ledger.json', ledger);
    }

    if (prepare) {
      const unresolved = rows.filter(r => r.issues.length && !r.hardware_blocked);
      const problems = [];
      if (!report?.pass) problems.push('当前 ELF 未完成注册：' + (report?.missing ?? []).join(' '));
      if (sha(file) !== build.elf_sha256) problems.push('当前 ELF 与本轮 build 证据 elf_sha256 不符');
      if (fullMigration(plan) && (!build.map || !build.image || !exists(build.image) || sha(build.image) !== build.sha256)) {
        problems.push('全量迁移需要本轮 map 和摘要一致的主镜像');
      }
      if (build.map && (!exists(build.map) || sha(build.map) !== build.map_sha256)) problems.push('构建 map 缺失或摘要不符');
      if (unresolved.length) {
        problems.push('构建仍有 ' + unresolved.length + ' 款未通过：' +
          unresolved.map(r => r.driver + ' ' + r.issues.join(' ')).join('；'));
      }
      if (problems.length) {
        printWorkOrder(ctx, ledger, { prefix: '构建 prepare 未通过' });
        throw new Error('构建阶段尚不能提交：' + problems.join('；'));
      }
      const dest = '.drvport/evidence/build.json';
      const draft = json(dest);
      check(draft?.run_id === ctx.id && draft.facts?.elf_sha256 === build.elf_sha256, '构建记录已改变');
      const coverage = migrationProof(plan, rows);
      if (fullMigration(plan)) {
        check(draft.facts.map_sha256 === build.map_sha256 && draft.facts.sha256 === build.sha256, '构建记录已改变');
        const purity = new Map((draft.facts.purity_objects ?? []).map(p => [local(p.obj), p]));
        for (const row of rows) if (row.purity && !row.hardware_blocked) purity.set(local(row.purity.obj), row.purity);
        draft.facts.purity_objects = [...purity.values()];
        draft.facts.relink = ctx.dir + '/build/relink.json';
        draft.facts.migration_coverage = coverage;
      }
      // Preserve any additional commands registered for product and specialist testing.
      const previous = draft.facts.ab_coexist;
      report.commands = [...new Set([...report.commands, ...(previous?.commands ?? [])])];
      draft.facts.ab_coexist = { ...previous, ...report };
      draft.recorded_at = timestamp();
      ctx.ensureActive();
      write(dest, draft);
      console.log('已合并 ab_coexist（' + report.commands.length + ' 条命令，pass=' + report.pass + '）到 ' + dest + '。');
    }

    printWorkOrder(ctx, ledger, { prefix: review ? '只读复核' : '构建复核' });
  } finally {
    release?.();
  }
}

async function status() {
  const ledger = readLedger(dir, id);
  if (has('--json')) {
    console.log(JSON.stringify(ledger ?? {
      schema: LEDGER_SCHEMA, run_id: id, present: false,
      counts: { total: 0, verified: 0, needs_author: 0, needs_compile: 0, compile_failed: 0, deferred: 0, hardware_blocked: 0 },
      next: null, drivers: {}, deferred: [], hardware_blocked: [],
    }));
    return;
  }
  if (!ledger) {
    console.log('尚无逐款台账 ' + dir + '/ledger.json；在 driver-port 运行 node ' + dir + '/main.mjs --auto 生成。');
    return;
  }
  printWorkOrder({ dir }, ledger, { prefix: '台账' });
}

async function requeue(driver) {
  check(driver && /^[a-z][a-z0-9_]*$/.test(driver), '用法：node ' + dir + '/main.mjs --requeue <driver>');
  check(storedState && typeof storedState.current_step_id === 'string', '缺少运行状态 ' + statePath + '，无法重新入队');
  const step = storedState.current_step_id;
  const ensureActive = () => active(sid, id, step);
  ensureActive();
  const ctx = { id, sid, dir, step, state: storedState, ensureActive };
  const ledger = readLedger(dir, id);
  check(ledger, '尚无逐款台账 ' + dir + '/ledger.json；先运行 node ' + dir + '/main.mjs --auto');
  check(ledger.drivers?.[driver], '台账中没有驱动 ' + driver + '；可选：' + Object.keys(ledger.drivers ?? {}).join('、'));
  let release;
  try { release = acquireLock(ctx, { waitMs: 3000 }); }
  catch (error) {
    if (error.code === 'DSH_BATCH_LOCKED') throw new Error(error.message + '；稍后重试 --requeue');
    throw error;
  }
  try {
    const fresh = readLedger(dir, id) ?? ledger;
    // A ledger-only requeue used to be undone on the very next inspect.
    // Only edit an active driver-port draft, never a submitted earlier step.
    const draftPath = '.drvport/evidence/driver-port.json';
    const draft = json(draftPath, null);
    const limits = draft?.run_id === id && draft.step === 'driver-port' ? draft.facts?.blocked_drivers : null;
    if (Array.isArray(limits) && limits.some(r => r.driver === driver)) {
      check(step === 'driver-port', '该限制来自已提交的 driver-port，请先回到 driver-port 后重新入队');
      ensureActive();
      draft.facts.blocked_drivers = limits.filter(r => r.driver !== driver);
      draft.recorded_at = timestamp();
      write(draftPath, draft);
    }
    fresh.board_limited = (fresh.board_limited ?? []).filter(n => n !== driver);
    fresh.drivers[driver].board_limit = null;
    fresh.drivers[driver].blocker = null;
    requeueDriver(fresh, driver);
    fresh.updated_at = timestamp();
    ensureActive();
    write(dir + '/ledger.json', fresh);
    console.log('已重新入队 ' + driver + '（attempts 清零、deferred/硬件限制清除）；执行 node ' + dir + '/main.mjs --compile 继续推进。');
    printWorkOrder(ctx, fresh, { prefix: '台账' });
  } finally { release(); }
}

async function currentState() {
  check(storedState && typeof storedState.current_step_id === 'string', '缺少运行状态 ' + statePath);
  const step = storedState.current_step_id;
  const ensureActive = () => active(sid, id, step);
  const state = ensureActive();
  return { id, sid, dir, step, state, ensureActive };
}

async function run() {
  if (mode === 'status') { await status(); return; }
  if (mode === 'requeue') { await requeue(valueOf('--requeue')); return; }
  const ctx = await currentState();
  const { step } = ctx;
  const review = mode === 'review';
  const prepare = mode === 'prepare';
  let plan;
  if (step === 'driver-port') {
    plan = makePlan(ctx);
  } else {
    let stored = null;
    try { stored = json(dir + '/plan.json', null); } catch { stored = null; }
    if (!stored) {
      const message = '本轮驱动计划缺失（' + dir + '/plan.json），请返回 driver-port 重新生成计划：执行 node ' + dir + '/main.mjs --auto';
      if (prepare) throw new Error(message);
      console.log(message);
      return;
    }
    try { plan = makePlan(ctx); } catch (error) {
      const message = '本轮驱动计划无法重算（' + error.message + '），请返回 driver-port 重新生成计划';
      if (prepare) throw new Error(message);
      console.log(message);
      return;
    }
    if (JSON.stringify(stored) !== JSON.stringify(plan)) {
      const message = '本轮驱动计划发生变化，请返回 driver-port 重新生成计划。';
      if (!review && fullMigration(plan) && fullMigration(stored)) restartMigration(ctx, message);
      if (prepare) throw new Error(message);
      console.log(message);
      return;
    }
  }

  const full = fullMigration(plan);
  if (full && !review) {
    if (step !== 'driver-port') restoreSubmitted(ctx);
    if (step !== 'driver-port' && !has('--mini-native')) {
      const policy = migrationPolicy(plan, facts('driver-port', ctx.id));
      if (policy.reopened.size) restartMigration(ctx, 'SDK 有可测路径，重核 ' + [...policy.reopened].join('、'));
      if (step !== 'build') {
        const build = facts('build', ctx.id);
        check(!/mini[_-]native/i.test(outputDir(plan.sdk) ?? ''), '当前仍为 mini-native，请先恢复主镜像派生配置');
        let record;
        try { record = verifyLinked(ctx, plan, build); }
        catch (error) {
          if (step === 'cases') restartMigration(ctx, error.message);
          throw error;
        }
        if (['burn','cases','green-compare','diagnose','handoff','closeout'].includes(step)) {
          verifyBurn(record, facts('burn', ctx.id));
        }
      }
    }
    if (prepare && step !== 'build') checkDraft(ctx);
  }
  if (prepare && !full && !['driver-port','build'].includes(step)) return;
  if (has('--mini-native')) {
    const at = argv.indexOf('--mini-native');
    const artifactDir = argv[at + 1];
    check(artifactDir && !artifactDir.startsWith('--'), '用法：node main.mjs --mini-native <artifactDir>');
    if (step === 'driver-port') { ctx.ensureActive(); upgradeLegacyAbHeader(ctx, plan); handoff(ctx, plan); }
    let t3;
    try { t3 = await import('./t3.mjs'); } catch (error) { throw new Error('缺少 t3.mjs 资产，请重新安装执行器后重试 --mini-native（' + error.message + '）'); }
    check(typeof t3.recordVariant === 'function', 't3.mjs 未导出 recordVariant');
    const mini = await t3.recordVariant(ctx, plan, artifactDir);
    console.log('已记录独立 mini-native 变体 ' + (mini?.file ?? '') + '（' + (mini?.variant?.variant_id ?? '') + '，镜像 ' +
      String(mini?.variant?.image_sha256 ?? '').slice(0, 12) + '…）');
    return;
  }

  if (step === 'driver-port') { await driverPort(ctx, plan, { mode, maxAttempts: maxAttemptsValue() }); return; }
  if (step === 'build') { await buildStep(ctx, plan, { mode, maxAttempts: maxAttemptsValue() }); return; }
  if (step === 'cases') {
    if (review) {
      console.log('板测进度 ' + dir + '/progress.json。通道恢复后执行 node ' + dir + '/main.mjs，仅续测本镜像缺项。');
      return;
    }
    const build = facts('build', ctx.id);
    check(build.ab_coexist?.pass && sha(build.elf) === build.elf_sha256 && sha(build.map) === build.map_sha256,
      '构建证据或 ELF/map 已变更，返回 build');
    const checkCtx = { ...ctx, dir: dir + '/cases' };
    check(linkReport(checkCtx, plan, build.elf).pass, '请先在 build 补齐本轮双侧注册');
    const migration = await inspect(checkCtx, plan, build);
    const policy = migrationPolicy(plan, facts('driver-port', ctx.id));
    if (fullMigration(plan)) {
      check(!policy.reopened.size, '已提交的板测限制与 SDK 能力不符，返回 driver-port 重核 ' + [...policy.reopened].join('、'));
      const unresolved = migration.filter(r => !r.hardware_blocked && r.issues.length);
      check(!unresolved.length, '板测前迁移复核失败，请修复并重编 ' +
        unresolved.map(r => r.driver + ' ' + r.issues.join(' ')).join('、'));
      migrationProof(plan, migration);
    }
    try {
      // Step-scoped ledger only; the root ledger stays at the driver-port/build state.
      const ledger = makeLedger({
        ctx: { ...ctx, step: 'cases' }, plan, rows: migration, prev: readLedger(dir, ctx.id), maxAttempts: 3,
        countAttempts: false, blockers: policy.excluded, attempted: new Set(),
      });
      ctx.ensureActive();
      write(dir + '/cases/ledger.json', ledger);
    } catch (error) { console.log('写入 cases 台账失败（不影响采集）：' + error.message); }
    // A submit hook must not open the serial port or overwrite a failed attempt.
    if (prepare) verifyCases(ctx, plan);
    else {
      try { await collect(ctx, plan, migration); }
      catch (error) {
        if (full && error.repairDrivers?.length) restartMigration(ctx, error.message);
        throw error;
      }
    }
    return;
  }
  if (review) return;
  if (full && ['green-compare','diagnose','handoff','closeout'].includes(step)) verifyCases(ctx, plan);
  if (step === 'green-compare') {
    await compare(ctx, plan);
    if (prepare) verifyComparison(ctx);
    return;
  }
  if (step === 'closeout') {
    if (full) verifyComparison(ctx);
    await closeout(ctx, plan);
    if (prepare) verifyTable(ctx);
  }
}

try {
  await run();
} catch (error) {
  console.error('逐款执行未完成 ' + error.message);
  process.exitCode = 1;
}
