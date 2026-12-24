#!/usr/bin/env node
/*
 * T7 legacy 登记离线校验器（不连接串口、不烧录、不修改项目）。
 *
 * 用真实项目副本上的旧日志（或显式标注为 source-derived 的样例）驱动执行器
 * 自带的 probes.mjs 解析逻辑与 pack 的 ab-judge：
 *   1. normalizeProbeEntries：schema/命令/正则/名称校验；
 *   2. 命令首 token 必须存在于项目 logs/build-elf-nm.txt 的 __fsym_* 表；
 *   3. sampleProbe：按 verify.mjs 的规则从回显提取 legacy readback/event；
 *   4. judgeL1 / judgeL2 / L3 与 verify.judge 相同的判定（含自动 ignore echo/hub/prompt）。
 *
 * 用法（在 WSL 或 Windows 均可）：
 *   node docs/real-migration/validate-legacy.mjs \
 *     --project /root/work/d21x-real \
 *     --out docs/real-migration/legacy-validation-report.json
 *
 * 仅真实日志能作为“已在旧镜像验证”的证据；本 manifest 的 5 款全部用
 * logs/ab-final/* 的真实 A/B 捕获。没有真实捕获的候选（pwm/display/rtc 写时
 * 方案等）不进入 manifest，只在 REAL-PILOT.md 的 probe 计划中给出，不伪造证据。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const pluginRoot = path.resolve(here, '../..');

function arg(name, fallback) {
  const i = process.argv.indexOf(name);
  return i >= 0 && i + 1 < process.argv.length && !process.argv[i + 1].startsWith('--')
    ? process.argv[i + 1] : fallback;
}

const project = path.resolve(arg('--project', process.env.D21X_REAL || '/root/work/d21x-real'));
const manifestPath = path.resolve(arg('--manifest', path.join(here, 'native-ab-registrations.json')));
const outPath = path.resolve(arg('--out', path.join(here, 'legacy-validation-report.json')));

const probes = await import(pathToFileURL(path.join(pluginRoot, 'assets/driver-batch/probes.mjs')).href);
const judgePath = path.join(project, '.drvport/platforms/d21x/tools/ab-judge.mjs');
const { judgeL1, judgeL2 } = await import(pathToFileURL(judgePath).href);

const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
if (manifest.schema !== 'dsh.driver-ab-registrations/v1') {
  throw new Error('manifest schema 必须为 dsh.driver-ab-registrations/v1');
}

// ---- ELF 命令符号表（logs/build-elf-nm.txt 是上一轮已核验 ELF 的 nm 输出） ----
const nmPath = path.join(project, 'logs/build-elf-nm.txt');
const nmText = fs.existsSync(nmPath) ? fs.readFileSync(nmPath, 'utf8') : '';
const syms = new Set();
for (const m of nmText.matchAll(/__fsym_([A-Za-z0-9_]+)/g)) {
  const raw = m[1];
  syms.add(raw);
  syms.add(raw.replace(/_(?:desc|name)$/, ''));
}

// ---- 证据来源 ----
// real-capture: 2026-12-22 旧镜像 627b4a00… 的真实串口 A/B 日志（logs/ab-final/*）。
// source-derived: 按源码 printf 格式构造的样例，仅验证正则/判定形态，不当作板测证据。
const EVIDENCE = {
  dma: {
    provenance: 'real-capture',
    a: 'logs/ab-final/dma/memcpy4096-a.log',
    b: 'logs/ab-final/dma/memcpy4096-b.log',
    note: 'R20261222T121645Z-4092ef 旧镜像 A/B 真日志；A 含 rtt2los 噪声，已由 ignore_patterns 声明。',
  },
  psadc: {
    provenance: 'real-capture',
    a: 'logs/ab-final/psadc/n3-a.log',
    b: 'logs/ab-final/psadc/n3-b.log',
    note: '旧镜像真实 A/B；样本 ADC 原始值 1141/1142 左右波动，整行按 volatile 归一，读回取 eFuse 参考电压。',
  },
  tsen: {
    provenance: 'real-capture',
    a: 'logs/ab-final/tsen/single-a.log',
    b: 'logs/ab-final/tsen/single-b.log',
    note: '旧镜像真实 A/B；温度/时间戳逐行波动按 volatile 归一。',
  },
  pwm: {
    provenance: 'real-capture',
    a: 'logs/ab-final/pwm/status-a.log',
    b: 'logs/ab-final/pwm/status-b.log',
    note: '旧镜像真实 A/B；仅忽略 native 初始化 banner。',
  },
  i2c: {
    provenance: 'real-capture',
    a: 'logs/ab-final/i2c/scan-i2c3-a.log',
    b: 'logs/ab-final/i2c/scan-i2c3-b.log',
    note: '旧镜像真实 A/B；i2c3 扫描表出现 0x5D（GT911）。',
  },
  rtc: {
    provenance: 'real-capture',
    a: 'logs/ab-final/rtc/alarm5-a.log',
    b: 'logs/ab-final/rtc/alarm5-b.log',
    note: '旧镜像真实 A/B；回调在首个提示符后约 5 秒异步出现（post_prompt_ms=6500），两侧回调行号 11/132 不同按 volatile 归一；读回为回调消息串，事件为回调出现次数。',
  },
};

const report = {
  schema: 'dsh.real-migration.legacy-validation/v1',
  generated_at: new Date().toISOString(),
  project,
  manifest: manifestPath,
  elven_symbols_source: nmPath,
  registry: {},
  rows: [],
  problems: [],
  summary: { drivers: 0, probes: 0, pass: 0, fail: 0, real_capture: 0, source_derived: 0 },
};

for (const [driver, entry] of Object.entries(manifest.drivers ?? {})) {
  report.summary.drivers += 1;
  const rawProbes = Array.isArray(entry) ? entry : entry?.probes;
  const ev = EVIDENCE[driver];
  if (!ev) {
    report.problems.push(driver + ': 无证据来源映射（请添加 EVIDENCE 项）');
    continue;
  }
  const read = p => fs.readFileSync(path.isAbsolute(p) ? p : path.join(project, p), 'utf8');
  let aText; let bText;
  try { aText = read(ev.a); bText = read(ev.b); } catch (e) {
    report.problems.push(driver + ': 无法读取证据 ' + e.message);
    continue;
  }
  report.registry[driver] = { provenance: ev.provenance, a: ev.a, b: ev.b, note: ev.note };
  report.summary[ev.provenance === 'real-capture' ? 'real_capture' : 'source_derived'] += 1;

  for (const rawProbe of rawProbes ?? []) {
    const normalized = probes.normalizeProbeEntries(driver, [rawProbe]);
    const row = {
      driver,
      name: rawProbe.name,
      provenance: ev.provenance,
      a_cmd: rawProbe.a_cmd,
      b_cmd: rawProbe.b_cmd,
      schema_issues: normalized.issues,
      symbol_check: [],
      verdict: 'FAIL',
      errors: [],
    };
    report.summary.probes += 1;
    if (normalized.issues.length) {
      row.errors.push(...normalized.issues);
      report.rows.push(row);
      report.summary.fail += 1;
      continue;
    }
    const probe = normalized.probes[0];
    for (const [label, cmd] of [['a', probe.a], ['b', probe.b]]) {
      const token = probes.commandToken(cmd);
      const ok = syms.has(token);
      row.symbol_check.push({ side: label, token, in_elf: ok });
      if (!ok) row.errors.push(label + ' 命令首 token 不在 ELF __fsym_* 表：' + token);
    }
    try {
      const ma = probes.sampleProbe(probe, aText, 'a');
      const mb = probes.sampleProbe(probe, bText, 'b');
      // 与 verify.mjs judge() 相同的自动 ignore 集：prompt、hub 标记、命令回显
      const autoIgnore = ['^aic />$', ...[probe.a, probe.b].flatMap(cmd => [
        '^(?:aic />\\s*)?' + probes.escapeRegExp(cmd) + '$',
        '^\\[hub \\d\\d:\\d\\d:\\d\\d\\] >>> ' + probes.escapeRegExp(cmd) + '$',
      ]), ...(probe.ignore_patterns ?? [])];
      const l1 = judgeL1(aText, bText, { ignorePatterns: autoIgnore, volatilePatterns: probe.volatile_patterns ?? [] });
      const l2 = judgeL2(ma.snapshot, mb.snapshot);
      const l3 = ma.events === mb.events ? 'PASS' : 'FAIL';
      Object.assign(row, {
        readback: { a: ma.snapshot.trim(), b: mb.snapshot.trim() },
        events: { a: ma.events, b: mb.events },
        l1: { verdict: l1.verdict, lines_a: l1.lines_a, lines_b: l1.lines_b, ignored_a: l1.ignored_a_lines, ignored_b: l1.ignored_b_lines, first_diff: l1.first_diff },
        l2: { verdict: l2.verdict, keys_common: l2.keys_common, key_diffs: l2.key_diffs },
        l3,
        ignore_patterns: probe.ignore_patterns ?? [],
        volatile_patterns: probe.volatile_patterns ?? [],
      });
      const ok = l1.lines_a > 0 && l1.lines_b > 0 && l1.verdict === 'PASS' && l2.keys_common > 0 && l2.verdict === 'PASS' && l3 === 'PASS';
      row.verdict = ok ? 'PASS' : 'FAIL';
      if (!ok) {
        row.errors.push('L1=' + l1.verdict + '(A ' + l1.lines_a + '/B ' + l1.lines_b + ' 行)' +
          ' L2=' + l2.verdict + ' L3=' + l3);
      }
    } catch (e) {
      row.errors.push(e.message);
    }
    if (row.verdict === 'PASS') report.summary.pass += 1; else report.summary.fail += 1;
    report.rows.push(row);
  }
}

if (report.summary.fail > 0 || report.problems.length) {
  report.status = 'FAIL';
} else {
  report.status = 'PASS';
}
fs.writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n');

for (const row of report.rows) {
  const rb = row.readback ? ' readback=' + row.readback.a + '/' + row.readback.b : '';
  const ev = row.events ? ' event=' + row.events.a + '/' + row.events.b : '';
  const l1 = row.l1 ? ' L1=' + row.l1.verdict + '(' + row.l1.lines_a + '/' + row.l1.lines_b + ')' : '';
  const l2 = row.l2 ? ' L2=' + row.l2.verdict : '';
  console.log((row.verdict === 'PASS' ? 'PASS' : 'FAIL') + ' ' + row.driver + ' ' + row.name +
    ' [' + row.provenance + ']' + rb + ev + l1 + l2 + (row.l3 ? ' L3=' + row.l3 : '') +
    (row.errors.length ? '\n     ' + row.errors.join('; ') : ''));
}
for (const p of report.problems) console.log('PROBLEM ' + p);
console.log('summary: ' + JSON.stringify(report.summary) + ' status=' + report.status + ' -> ' + outPath);
process.exit(report.status === 'PASS' ? 0 : 1);
