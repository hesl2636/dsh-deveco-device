import fs from 'node:fs';
import path from 'node:path';
import { check, execute, exists, facts, firstToken, json, local, read, sha, tool, write } from './common.mjs';
import { dependencies, migrationPolicy } from './migration-policy.mjs';
import { rowStatus } from './ledger.mjs';

export function outputDir(sdk) {
  if (!exists(sdk + '/.config')) return null;
  const name = /^CONFIG_PRJ_DEFCONFIG_FILENAME="([\w.-]+)_defconfig"/m.exec(read(sdk + '/.config'))?.[1];
  return name?.includes('native') ? sdk + '/output/' + name : null;
}

function objectOf(sdk, dir, src) {
  return dir && src && local(dir + '/' + path.relative(sdk, src).replace(/\.c$/, '.o'));
}

// Test seam: DSH_NM / DSH_SCONS / DSH_STRINGS may point at an executable, or at
// a Node script (.mjs/.cjs/.js) run through the current node binary. Real runs
// leave them unset and use the SDK toolchain / scons / strings as before.
function commandSpec(envName, fallback) {
  const raw = (process.env[envName] ?? '').trim();
  if (raw) {
    const resolved = path.resolve(raw);
    if (/\.(?:mjs|cjs|js)$/i.test(resolved)) return { program: process.execPath, prefix: [resolved] };
    return { program: resolved, prefix: [] };
  }
  return { program: fallback, prefix: [] };
}

export function nm(sdk, file, undefinedOnly = true) {
  const exe = sdk + '/toolchain/bin/riscv64-unknown-elf-nm';
  const spec = commandSpec('DSH_NM', exists(exe) ? path.resolve(exe) : 'nm');
  return execute(spec.program, [...spec.prefix, ...(undefinedOnly ? ['-u', file] : [file])]);
}

/**
 * Decide how to run SCons for the current SDK.
 * `tmp/bin/scons` in a copied/reused project can be a wrapper whose ROOT /
 * PYTHONPATH point at the ORIGINAL tree. Only trust it when its text mentions
 * this project's cwd (or SDK); otherwise invoke the SDK's own SCons module via
 * python3 with the current SDK's site-packages on PYTHONPATH. DSH_SCONS is the
 * explicit test/override seam and always wins.
 */
export function sconsCommand(sdk) {
  if ((process.env.DSH_SCONS ?? '').trim()) return commandSpec('DSH_SCONS', 'scons');
  const wrapper = 'tmp/bin/scons';
  if (exists(wrapper)) {
    let text = '';
    try { text = read(wrapper); } catch { text = ''; }
    const normalized = text.replaceAll('\\', '/');
    const targets = [process.cwd().replaceAll('\\', '/'), path.resolve(sdk).replaceAll('\\', '/')];
    const mentions = target => {
      const escaped = target.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return new RegExp(escaped + "(?=[\\s\"';:=/]|$)").test(normalized);
    };
    if (targets.some(mentions)) return { program: path.resolve(wrapper), prefix: [] };
    console.log('tmp/bin/scons 绑定的是其它项目副本，改用本轮 SDK 的 SCons 模块，不运行原目录工具。');
  }
  const site = path.resolve(sdk, 'tools/env/tools/Python27/Lib/site-packages/scons');
  if (fs.existsSync(site)) {
    return {
      program: 'python3',
      prefix: ['-c', 'import SCons.Script; SCons.Script.main()'],
      env: { PYTHONPATH: site + (process.env.PYTHONPATH ? path.delimiter + process.env.PYTHONPATH : '') },
    };
  }
  return { program: 'scons', prefix: [] };
}

function compile(ctx, plan, output, row, sources) {
  check(output, '先派生并应用本轮 native defconfig');
  const { sdk } = plan;
  const args = ['-j4', ...sources.map(s => path.relative(sdk, objectOf(sdk, output, s)))];
  const log = ctx.dir + '/compile-' + row.driver + '.log';
  fs.mkdirSync(path.resolve(ctx.dir), { recursive: true });
  const fd = fs.openSync(local(log), 'w');
  try {
    const spec = sconsCommand(sdk);
    execute(spec.program, [...spec.prefix, ...args], {
      cwd: sdk, timeout: 480000, stdio: ['ignore', fd, fd],
      env: { ...process.env, ...(spec.env ?? {}), PATH: path.resolve(sdk, 'toolchain/bin') + path.delimiter + process.env.PATH },
    });
  } catch (error) {
    const tail = String(error?.stderr ?? error?.stdout ?? '').trim().split(/\r?\n/).slice(-3).join(' | ');
    throw new Error('增量编译失败，见 ' + log + (tail ? '：' + tail.slice(0, 400) : ''));
  } finally { fs.closeSync(fd); }
}

/**
 * Analyze every plan row. In `--compile`/`--auto` mode all compile-ready rows
 * (source-level clean, only missing objects) are compiled in one pass, then the
 * caller re-analyzes. `readOnly` (review) performs no writes at all: no compile,
 * no source edits, no static/nm/HAL/migration artifacts.
 *
 * Each result row carries `codes` (structured failure codes), `status`
 * (verified|needs_compile|compile_failed|needs_author|hardware_blocked),
 * `artifacts`, `files`, `missing` and `compile` attempt info.
 */
export async function inspect(ctx, plan, build = null, options = {}) {
  if (typeof options === 'boolean') options = { compile: options };
  const { compile: mayCompile = false, readOnly = false, skipCompile = null, compileInfo = null } = options;
  const trustCompile = options.trustCompile instanceof Set ? options.trustCompile : new Set();
  const { sdk, rows } = plan;
  // SCons compares content, so regenerating an identical header need not touch
  // the object. Carry the actual input/output digests across build and cases.
  const receiptPath = 'logs/hm2b/' + ctx.id + '/driver-batch/migration.json';
  const previous = json(receiptPath, []);
  const receipts = new Map((Array.isArray(previous) ? previous : [])
    .filter(r => r.status === 'verified' && r.compiled).map(r => [r.driver, r.compiled]));
  const { checkPurity } = await tool('native-purity');
  const { extractHalCalls } = await tool('tools-lib');
  const { compareSeqs, judgeFuncSet } = await tool('hal-seq-diff');
  const { checkNativeSources } = await tool('native-static-check');
  const contract = json('.hm2b/runs/' + ctx.id + '/platform.json').evidence;
  const policy = contract.nativeStaticCheck;
  const port = facts('driver-port', ctx.id, true);
  const rewrite = json('.drvport/native-rewrite-plans.json');
  const output = build?.image ? path.dirname(path.dirname(build.image)) : outputDir(sdk);
  const map = exists(build?.map) ? read(build.map) : '';
  const linked = new Set([...map.matchAll(/0x0*[1-9a-fA-F]\w*\s+0x0*[1-9a-fA-F]\w*\s+(\S+\.o)\s*$/gm)].map(m => m[1]));
  const dirs = (fs.existsSync(sdk + '/output') ? fs.readdirSync(sdk + '/output', { withFileTypes: true }) : [])
    .filter(d => d.isDirectory() && !/bootloader|native/i.test(d.name)).map(d => sdk + '/output/' + d.name);
  const { excluded: blocked, board, problems } = options.policy ?? migrationPolicy(plan, port);
  const compileEnabled = ctx.step === 'driver-port' && mayCompile && !readOnly;
  const results = [];

  for (const r of rows) {
    const n = r.driver;
    const isolated = blocked.has(n);
    const dest = ctx.dir + '/static/' + n;
    const row = {
      driver: n, layer: r.layer, wave: r.wave, hardware_blocked: isolated, issues: [], codes: [],
      artifacts: { compile_log: null, static: null, purity_nm: null, hal: null, map: null },
      compile: { needed: false, attempted: false, ok: null, log: null },
      plan: ctx.dir + '/plans/' + n + '.md', missing: [], files: [],
    };
    if (!isolated && board.has(n)) row.board_limit = board.get(n);
    results.push(row);
    const add = (code, message) => {
      if (!row.codes.includes(code)) row.codes.push(code);
      if (message && !row.issues.includes(message)) row.issues.push(message);
    };
    // A compile attempted in an earlier round of this same invocation stays
    // recorded on the re-analyzed row (so a failure is not mistaken for
    // "never compiled" and retried in a tight loop).
    if (problems.has(n)) add('probe_repair', problems.get(n));
    const priorCompile = compileInfo?.get(n);
    if (priorCompile?.attempted) {
      Object.assign(row.compile, priorCompile);
      row.artifacts.compile_log = row.compile.log ?? null;
      if (priorCompile.ok === false) add('compile_failed', priorCompile.error ?? ('增量编译失败，见 ' + (priorCompile.log ?? '')));
    }
    try {
      if (!readOnly) ctx.ensureActive();
      // ---- required source files (checked BEFORE any compile attempt) ----
      const targets = [...new Set([r.orig, r.native, r.test, ...(r.files ?? [])].filter(Boolean))];
      const absent = targets.filter(f => !exists(f));
      row.missing = absent;
      row.files = [...new Set([...targets, ctx.dir + '/plans/' + n + '.md', dest + '/map.txt'])];
      if (!r.orig || !r.native || !r.test) add('missing_files', '补齐原版路径和改写计划');
      const absentNames = [...new Set([...absent.map(f => path.basename(f)), ...(r.orig ? [] : ['drv_' + n + '.c'])])];
      if (absentNames.length) add('missing_files', '按计划实现 ' + absentNames.join(' '));
      const filesReady = !!(r.orig && r.native && r.test) && absent.length === 0;

      // ---- scan / mapping / original vendor object (driver-port only) ----
      // The vendor/original object only feeds the scan/map handoff. Never try
      // to compile it for a row whose required sources are missing (a
      // placeholder driver like DCE has no SCons target at all), and for
      // non-C0 rows a vendor build failure is diagnostic only: the rewritten
      // native object and test object are compiled and verified independently.
      if (ctx.step === 'driver-port') {
        try {
          const mapping = rewrite.find(item => item.driver === n);
          const origText = r.orig && exists(r.orig) ? read(r.orig) : '';
          const scan = origText.split(/\r?\n/).flatMap((line, i) => /\b(?:rt_|RT_)/.test(line) ? [i + 1 + ' ' + line] : []);
          let vendor = [output, ...dirs].map(dir => objectOf(sdk, dir, r.orig)).find(exists);
          if (!vendor && filesReady && compileEnabled && !isolated && !skipCompile?.has(n) && output) {
            ctx.ensureActive();
            if (r.wave === 'C0') {
              // C0 native === original: this IS the native compile attempt.
              row.compile.needed = true;
              row.compile.attempted = true;
              row.compile.log = ctx.dir + '/compile-' + n + '.log';
              try {
                compile(ctx, plan, output, r, [r.orig]);
                row.compile.ok = true;
                vendor = objectOf(sdk, output, r.orig);
                if (!exists(vendor)) vendor = undefined;
              } catch (error) {
                row.compile.ok = false;
                row.compile.error = error.message;
                add('compile_failed', error.message);
              }
              row.artifacts.compile_log = row.compile.log;
            } else {
              try {
                compile(ctx, plan, output, r, [r.orig]);
                vendor = objectOf(sdk, output, r.orig);
                if (!exists(vendor)) vendor = undefined;
              } catch (error) {
                row.vendor = { attempted: true, ok: false, log: ctx.dir + '/compile-' + n + '_vendor.log', error: error.message };
                console.log('原版对象增量编译失败（仅影响扫描映射，不阻塞原生验证）' + n + '：' + error.message);
              }
            }
          }
          if (!readOnly) {
            const data = [r.orig, ...scan, vendor, vendor && nm(sdk, vendor)].filter(Boolean).join('\n') + '\n';
            const entries = JSON.stringify(mapping, null, 2) + '\n';
            for (const [stage, content] of [['scan', data], ['map', entries]]) {
              write(dest + '/' + stage + '.txt', content);
              const log = 'logs/' + stage + '/' + n + '.txt';
              if (!exists(log) && (stage !== 'scan' || vendor)) write(log, content);
            }
          }
          row.artifacts.map = dest + '/map.txt';
        } catch (error) { add('inspect_error', '扫描原版源码失败：' + error.message); }
      }

      if (!filesReady) {
        row.status = rowStatus(row, isolated);
        continue;
      }

      // ---- registration: explicit mapping / legacy alias / DSH_AB_EXPORT ----
      const source = read(r.test);
      const macroRequired = !!r.probe && r.registration?.requiresExportMacro !== false;
      if (macroRequired && !new RegExp('^\\s*DSH_AB_EXPORT\\s*\\(\\s*' + n + '\\s*,', 'm').test(source)) {
        const callbacks = ['probe_original', 'probe_native'];
        const autoOk = compileEnabled && !isolated && source.includes('#include "aic_drv_dsh_ab_native.h"') &&
          callbacks.every(fn => new RegExp('\\bint\\s+' + fn + '\\s*\\([^;{}]+\\)\\s*\\{').test(source));
        if (autoOk) {
          ctx.ensureActive();
          fs.appendFileSync(local(r.test), '\nDSH_AB_EXPORT(' + n + ', probe_original, probe_native);\n');
          row.appended_export = true;
        } else {
          add('missing_callbacks', '补两个实际测量回调和 DSH_AB_EXPORT，见 ' + ctx.dir + '/plans/' + n + '.md');
        }
      }
      for (const message of Array.isArray(r.registration?.issues) ? r.registration.issues : []) {
        add('registration', String(message));
      }
      // T3 mini-native evidence is decided by the independent variant records
      // (t3.validateMiniNative at closeout) — not by a literal marker inside
      // drv_<x>_native.c. Keep row.chain as metadata only (verify uses it to
      // identify T3 rows); T3 source/compile/purity checks are the same here.

      // ---- static source check ----
      try {
        const result = checkNativeSources({ files: r.files, policy });
        const staticPath = dest + '/static.json';
        if (!readOnly) write(staticPath, result);
        row.static_check = staticPath;
        row.artifacts.static = staticPath;
        if (result?.errors?.length) add('static_check', '修复 ' + staticPath);
      } catch (error) { add('static_check', '静态检查未通过：' + error.message); }

      // ---- HAL sequence review (C0 adopts vendor code, no rewritten HAL to compare) ----
      if (r.wave !== 'C0') {
        try {
          const a = read(r.orig), b = read(r.native);
          const orig_seq = extractHalCalls(a), native_seq = extractHalCalls(b);
          const mode = port.hal_seq?.find(x => x.driver === n)?.mode === 'funcset' ? 'funcset' : 'exact';
          const diff = mode === 'funcset' ? judgeFuncSet(a, b) : compareSeqs(orig_seq, native_seq);
          const verdict = diff.verdict ?? (diff.same ? 'PASS' : 'FAIL');
          const judge_log = dest + '/hal.json';
          if (!readOnly) write(judge_log, { mode, verdict, orig_seq, native_seq, ...diff });
          row.hal_seq = { driver: n, orig: r.orig, native: r.native, mode, verdict, judge_log };
          row.artifacts.hal = judge_log;
          if (verdict !== 'PASS') add('hal_mismatch', '修复 HAL 序列 ' + judge_log);
        } catch (error) { add('hal_mismatch', 'HAL 序列审查失败：' + error.message); }
      }

      // ---- incremental compile ----
      const obj = objectOf(sdk, output, r.native);
      const testObj = objectOf(sdk, output, r.test);
      // A row verified on an unchanged source_sig is trusted: SCons may decide
      // an object is up-to-date even when a touched source mtime is newer, so
      // do not let mtime-only changes force recompiles / compile_missing.
      const prior = receipts.get(n);
      const inputs = [...new Set([...targets, sdk + '/.config', ...dependencies(sdk, n),
        sdk + '/bsp/artinchip/include/drv/aic_drv_dsh_ab_native.h'])];
      const signature = () => Object.fromEntries(inputs.map(f => [f, exists(f) ? sha(f) : null]));
      const sameInputs = prior && JSON.stringify(prior.sources) === JSON.stringify(signature());
      const stale = (o, files) => {
        if (!o || !exists(o)) return true;
        if (sameInputs && prior.objects[o] === sha(o)) return false;
        if (!prior && trustCompile.has(n)) return false;
        return files.some(f => fs.statSync(f).mtimeMs > fs.statSync(o).mtimeMs);
      };
      const headers = (r.files ?? []).filter(f => f.endsWith('.h'));
      const needsCompile = () => stale(obj, r.wave === 'C0' ? [r.native] : [r.native, ...headers]) || stale(testObj, [r.test, ...headers]);
      const authorBlocked = row.codes.some(code => code !== 'compile_missing' && code !== 'compile_failed');
      let compileFailed = row.compile.attempted && row.compile.ok === false;
      if (ctx.step === 'driver-port') {
        row.compile.needed = row.compile.needed || needsCompile();
        if (compileEnabled && !isolated && !skipCompile?.has(n) && !authorBlocked && !compileFailed && needsCompile()) {
          if (!output) {
            add('config_missing', '先派生并应用本轮 native defconfig');
          } else {
            row.compile.attempted = true;
            row.compile.ok = null;
            row.compile.log = ctx.dir + '/compile-' + n + '.log';
            ctx.ensureActive();
            try {
              compile(ctx, plan, output, r, [r.native, r.test]);
              row.compile.ok = true;
            } catch (error) {
              row.compile.ok = false;
              row.compile.error = error.message;
              compileFailed = true;
              add('compile_failed', error.message);
            }
          }
        }
        if (row.compile.attempted) row.artifacts.compile_log = row.compile.log;
        if (!isolated && needsCompile()) {
          if (!output) { if (!row.codes.includes('config_missing')) add('config_missing', '先派生并应用本轮 native defconfig'); }
          else if (compileFailed) { if (!row.codes.includes('compile_failed')) add('compile_failed', '增量编译失败，见 ' + (row.compile.log ?? '')); }
          else if (!row.compile.attempted) add('compile_missing', '增量编译 ' + n);
          // A successful SCons run that left the object older than a touched
          // source (SCons judged it up-to-date) is accepted; only a missing
          // object/test object still counts as compile_missing.
          else if (row.compile.ok === true && (!exists(obj) || !exists(testObj))) add('compile_missing', '增量编译 ' + n);
        }
      } else if (!isolated && needsCompile()) {
        add('compile_missing', '增量编译 ' + n);
      }

      if (!obj || !exists(obj)) {
        row.status = rowStatus(row, isolated);
        continue;
      }

      if (ctx.step === 'driver-port' && !isolated && !row.issues.length && exists(testObj)) {
        row.compiled = { sources: signature(), objects: { [obj]: sha(obj), [testObj]: sha(testObj) } };
      }

      // ---- object purity ----
      try {
        const raw = nm(sdk, obj);
        const declaration = (build?.purity_objects ?? port.purity)?.find(p => p && p.obj && local(p.obj) === obj);
        // The SDK logging macros can emit rt_kprintf from an otherwise OS-free
        // vendor TU. Do not extend this to a direct call or to rewritten sources.
        const logging = r.wave === 'C0' && !/\brt_\w+\s*\(/.test(read(r.orig)) ? ['rt_kprintf'] : [];
        const exempt = (declaration?.exempt_symbols ?? logging).filter(s => contract.nativePort?.purityExemptions?.includes(s));
        const purity = checkPurity(raw, { exempt });
        const nm_output = dest + '/purity.nm';
        if (!readOnly) write(nm_output, raw);
        row.purity = { obj, nm_output, verdict: purity.polluted ? 'FAIL' : 'PASS' };
        row.artifacts.purity_nm = nm_output;
        if (exempt.length) Object.assign(row.purity, { exempt_symbols: exempt, exempted_rt_symbols: purity.exempted_rt_symbols });
        if (purity.polluted) add('purity', '清除 ' + purity.rtSymbols.join(','));
      } catch (error) { add('purity', '纯度检查失败：' + error.message); }

      // ---- build evidence: linked object + purity declaration ----
      if (build) {
        try {
          const rel = path.relative(sdk, obj).replaceAll('\\', '/');
          if (!linked.has(rel) && !linked.has(obj) && !linked.has(path.resolve(obj))) add('link_missing', '本次 map 缺有效链接段');
          const entries = (build.purity_objects ?? []).filter(p => p?.obj && local(p.obj) === obj);
          if (!isolated && !entries.length && options.collectPurity && row.purity?.verdict === 'PASS' && !row.issues.length) {
            row.add_build_purity = true;
          } else if (!entries.length || entries.some(p => p.verdict !== 'PASS')) {
            add('build_purity', '补 build.purity_objects');
          }
        } catch (error) { add('build_purity', '构建纯度/链接核对失败：' + error.message); }
      }
    } catch (error) {
      add('inspect_error', error.message);
    }
    row.status = rowStatus(row, isolated);
  }

  const verified = results.filter(r => r.status === 'verified').length;
  if (readOnly) {
    console.log('源码和构建复核 ' + verified + '/' + results.length + '（只读，未写入文件）');
  } else {
    const pathName = write(ctx.dir + '/migration.json', results);
    console.log('源码和构建复核 ' + verified + '/' + results.length + '，逐款结果 ' + pathName);
  }
  return results;
}

export function linkReport(ctx, plan, file) {
  const header = Buffer.alloc(18);
  const fd = fs.openSync(local(file), 'r');
  try { fs.readSync(fd, header, 0, header.length, 0); } finally { fs.closeSync(fd); }
  check(header.readUInt32BE(0) === 0x7f454c46 && header.readUInt16LE(16) === 2, '须提供最终链接的 ELF 可执行文件');
  const symbols = new Set(nm(plan.sdk, file, false).split(/\r?\n/).flatMap(line =>
    /\s[TtRrDd]\s+__fsym_(\w+)$/.exec(line)?.[1] ?? []));
  const port = facts('driver-port', ctx.id, true);
  // Only valid hardware blockers (existing evidence + hardware semantics) may
  // omit their planned commands; software gaps (display/dce/spinor) stay required.
  const blocked = migrationPolicy(plan, port).excluded;
  const commands = plan.rows.flatMap(r => r.probe && !blocked.has(r.driver)
    ? [r.probe, ...(r.extra ?? [])].flatMap(p => [p.a, p.b]) : []).map(cmd => String(cmd ?? '').trim()).filter(Boolean);
  check(commands.length, '构建缺少可运行的对照组');
  const missing = commands.filter(cmd => !symbols.has(firstToken(cmd)));
  let stringsContent = '';
  try {
    const spec = commandSpec('DSH_STRINGS', 'strings');
    stringsContent = execute(spec.program, [...spec.prefix, file], { maxBuffer: 128 * 1024 * 1024 });
  } catch (error) { console.log('未能用 strings 提取 ELF 字符串：' + error.message); }
  const strings_log = write(ctx.dir + '/elf-strings.txt', stringsContent);
  const report = { commands, strings_log, pass: !missing.length, missing };
  write(ctx.dir + '/ab-coexist.json', report);
  console.log(missing.length ? '补齐 FinSH 注册并重新链接 ' + missing.join(' ') :
    'ELF 已注册所有计划命令。构建证据使用 ' + ctx.dir + '/ab-coexist.json。');
  return report;
}
