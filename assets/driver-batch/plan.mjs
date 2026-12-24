import fs from 'node:fs';
import path from 'node:path';
import * as common from './common.mjs';
import {
  EXTRA_SCENARIOS, auditProbes, extractDshAbBlocks, normalizeProbeEntries,
  parseExportMacros, registrationEntriesFor,
} from './probes.mjs';

const { check, exists, json, local, read, write } = common;

// All probes are finite, task-context measurements. Volatile values (time,
// temperature, rates) do not replace the driver's own completion/readback test.
const measurements = {
  dma: '4096 字节内存复制并校验目标缓冲区，读回剩余长度，统计完成回调',
  audio: '静音内存环回，读回实际采样格式，统计一帧完成通知',
  cap: '内部捕获测试脉冲，读回捕获通道配置，统计捕获中断',
  display: '读回当前图层尺寸，等待一次帧同步，统计同步事件',
  ge: '离屏缓冲矩形填充并校验，读回像素，统计作业完成事件',
  i2c: '沿用基线 i2c3 只读已确认设备 ID，读回 ID，统计应答完成事件',
  i2s: '片内单帧环回校验，读回字长，统计接收完成事件',
  mtop: '一个有限采样窗口，读回监控使能位，统计采样结束事件',
  psadc: '已启用的非冲突通道采样三次，读回通道号，统计转换完成事件',
  pwm: '已配置通道内部计数，读回周期配置，统计一个周期结束事件，不驱动外部负载',
  rtc: '临时五秒闹钟并恢复，读回设置的相对间隔，统计闹钟回调',
  sdmc: '只读卡状态，读回卡类型，统计命令完成事件，禁止写卡',
  tsen: '单次转换，读回模式位，统计转换完成事件',
  uart: '非控制台 UART 内部环回一个字节，读回数据，统计 RX 完成事件',
  ve: '内存样本单帧解码并校验，读回帧宽，统计完成事件',
  wdt: '只读当前超时配置，观测计数器递减事件，不开狗、不停喂、不复位',
  wri: '只读锁存复位原因，核对最近一次真实启动事件，不发起重启',
};
const sources = { display: 'drv_de_core', i2s: 'drv_i2s_sound', pm: 'drv_pm_v10',
  spinand: 'spinand_port', spinor: 'spinor_sfud' };
const MARKER = '<!-- DSH driver-batch generated -->';
const RUN_REGISTRATIONS = 'registrations.json';
const PROJECT_REGISTRATIONS = '.drvport/native-ab-registrations.json';
const REGISTRATION_SCHEMA = 'dsh.driver-ab-registrations/v1';
const DEFAULT_MEASURE = '只读设备状态，读回稳定字段，统计一次完成事件';

function dedupe(values) {
  return [...new Set(values.filter(Boolean))];
}

// plan.mjs used to call local(path.resolve(inv.drv_dir, '../../..')), which
// throws for a copied/reused run whose inventory still records the original
// absolute SDK path. Prefer common.resolveSdk (executor); keep an equivalent
// fallback so plan.mjs stays usable while the helper is being landed.
function fallbackResolveSdk(inv) {
  const raw = typeof inv?.drv_dir === 'string' ? inv.drv_dir : '';
  const inside = candidate => {
    const rel = path.relative(process.cwd(), path.resolve(candidate));
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
    return rel.replaceAll('\\', '/');
  };
  const usable = candidate => exists(candidate + '/bsp/artinchip/drv');
  if (raw) {
    const direct = inside(path.resolve(raw, '../../..'));
    if (direct && usable(direct)) return direct;
    const normalized = raw.replaceAll('\\', '/');
    const at = normalized.lastIndexOf('/code/');
    if (at >= 0) {
      const parts = normalized.slice(at + '/code/'.length).split('/');
      if (parts.length > 3) {
        const candidate = 'code/' + parts.slice(0, -3).join('/');
        if (usable(candidate)) return candidate;
      }
    }
  }
  if (exists('.drvport/evidence/fetch.json')) {
    try {
      const repo = JSON.parse(read('.drvport/evidence/fetch.json'))?.facts?.repo_dir;
      if (typeof repo === 'string' && repo) {
        const candidate = path.join(repo, 'luban/luban-lite');
        if (usable(candidate)) return local(candidate);
      }
    } catch { /* fall through to directory scan */ }
  }
  if (fs.existsSync('code')) {
    for (const entry of fs.readdirSync('code', { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const candidate = 'code/' + entry.name + '/luban/luban-lite';
      if (usable(candidate)) return candidate;
    }
  }
  throw new Error('无法定位当前项目 SDK 路径（native-inventory.drv_dir=' + JSON.stringify(raw) + '），请核对盘点或 fetch 证据');
}

function sdkRoot(inv) {
  return (typeof common.resolveSdk === 'function' ? common.resolveSdk : fallbackResolveSdk)(inv);
}

function loadRegistrationDoc(file, label) {
  if (!exists(file)) return null;
  let doc;
  try {
    doc = JSON.parse(read(file));
  } catch (error) {
    throw new Error('登记文件无法解析 ' + label + '：' + error.message);
  }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw new Error('登记文件顶层必须是对象：' + label);
  if (doc.schema !== undefined && doc.schema !== REGISTRATION_SCHEMA) {
    throw new Error('登记文件 schema 必须是 ' + REGISTRATION_SCHEMA + '：' + label + '（当前 ' + JSON.stringify(doc.schema) + '）');
  }
  if (!doc.drivers || typeof doc.drivers !== 'object' || Array.isArray(doc.drivers)) {
    throw new Error('登记文件缺少 drivers 对象：' + label);
  }
  return doc;
}

function markdownRegistration(file) {
  if (!exists(file)) return null;
  const blocks = extractDshAbBlocks(read(file));
  if (!blocks.length) return null;
  const entries = [];
  const issues = [];
  for (const block of blocks) {
    let parsed;
    try {
      parsed = JSON.parse(block.content);
    } catch (error) {
      issues.push('registration: ' + file + ' 第 ' + block.line + ' 行 dsh-ab 块 JSON 无法解析：' + error.message);
      continue;
    }
    if (Array.isArray(parsed)) entries.push(...parsed);
    else if (parsed && typeof parsed === 'object' && Array.isArray(parsed.probes)) entries.push(...parsed.probes);
    else issues.push('registration: ' + file + ' 第 ' + block.line + ' 行 dsh-ab 块必须是探针数组或 {probes:[...]}');
  }
  return { entries, issues, source: file };
}

/**
 * Resolve probes for one driver with the contract precedence:
 *   explicit registrations.json > .drvport/native-ab-registrations.json
 *   > fenced dsh-ab block in logs/ab-plan/<driver>.md
 *   > DSH_AB_EXPORT macro derivation > default ab_<driver>_a/b.
 *
 * Explicit JSON/Markdown registrations never require DSH_AB_EXPORT
 * (requiresExportMacro=false). Invalid entries are excluded from the scheduled
 * probes and reported in registration.issues, which inspect() appends.
 */
function resolveRegistration(driver, source, explicitDocs) {
  const defaultMeasure = measurements[driver] ?? DEFAULT_MEASURE;
  for (const { doc, label, file } of explicitDocs) {
    if (!doc) continue;
    let found;
    try {
      found = registrationEntriesFor(doc, driver, label);
    } catch (error) {
      return { source: file, requiresExportMacro: false, issues: ['registration: ' + error.message], probes: [] };
    }
    if (found === null) continue;
    const issues = found.error ? [found.error] : [];
    const normalized = found.error ? { probes: [], issues: [] }
      : normalizeProbeEntries(driver, found.entries, { defaultMeasure });
    issues.push(...normalized.issues);
    const macros = parseExportMacros(source).macros;
    issues.push(...auditProbes({ driver, probes: normalized.probes, source, sourceKind: 'explicit', macros }));
    return { source: file, requiresExportMacro: false, issues: dedupe(issues), probes: normalized.probes };
  }

  const mdFile = 'logs/ab-plan/' + driver + '.md';
  const markdown = markdownRegistration(mdFile);
  if (markdown) {
    const issues = [...markdown.issues];
    const normalized = normalizeProbeEntries(driver, markdown.entries, { defaultMeasure });
    issues.push(...normalized.issues);
    const macros = parseExportMacros(source).macros;
    issues.push(...auditProbes({ driver, probes: normalized.probes, source, sourceKind: 'explicit', macros }));
    return { source: markdown.source, requiresExportMacro: false, issues: dedupe(issues), probes: normalized.probes };
  }

  const { macros, duplicates } = parseExportMacros(source);
  const mainMacro = macros.get(driver);
  const probes = [{ name: driver, scenario: 'readback-event', a: 'ab_' + driver + '_a', b: 'ab_' + driver + '_b',
    protocol: 'dsh', measure: defaultMeasure }];
  for (const scenario of EXTRA_SCENARIOS) {
    const name = driver + '_' + scenario;
    if (macros.has(name)) {
      probes.push({ name, scenario, a: 'ab_' + name + '_a', b: 'ab_' + name + '_b', protocol: 'dsh' });
    }
  }
  const issues = [];
  if (duplicates.length) issues.push('registration: ' + driver + ' DSH_AB_EXPORT 名称重复：' + [...new Set(duplicates)].join('、'));
  const sourceKind = mainMacro ? 'macro' : 'default';
  issues.push(...auditProbes({ driver, probes, source, sourceKind, macros }));
  return {
    source: mainMacro ? 'DSH_AB_EXPORT' : 'default',
    requiresExportMacro: true,
    issues: dedupe(issues),
    probes,
  };
}

export function makePlan(ctx) {
  const inv = json('.drvport/native-inventory.json');
  const decl = json('.hm2b/runs/' + ctx.id + '/platform.json');
  const master = decl.evidence.nativeSurvey.masterData;
  const overrides = ctx.state.target_drivers;
  check(overrides == null || Array.isArray(overrides), '不认识 target_drivers');
  const names = overrides?.length ? [...new Set(overrides)] : Object.keys(master);
  check(names.length && names.every(n => /^[a-z][a-z0-9_]*$/.test(n) && Object.hasOwn(master, n)), '驱动范围有误');
  const plans = json('.drvport/native-rewrite-plans.json');
  const cases = json('.drvport/baseline-green-plan.json', {}).cases ?? [];
  const sdk = sdkRoot(inv);
  const explicitDocs = [
    { doc: loadRegistrationDoc(ctx.dir + '/' + RUN_REGISTRATIONS, ctx.dir + '/' + RUN_REGISTRATIONS),
      label: ctx.dir + '/' + RUN_REGISTRATIONS, file: RUN_REGISTRATIONS },
    { doc: loadRegistrationDoc(PROJECT_REGISTRATIONS, PROJECT_REGISTRATIONS),
      label: PROJECT_REGISTRATIONS, file: PROJECT_REGISTRATIONS },
  ];

  const rows = names.map(driver => {
    const meta = inv.drivers.find(d => d.driver === driver);
    const rewrite = plans.find(d => d.driver === driver);
    const { class: wave, verify: layer } = master[driver];
    check(meta?.class === wave && meta?.verify === layer && rewrite && /^T[123]$/.test(layer), driver + ' 缺少一致的盘点/改写计划');
    const dir = sdk + '/bsp/artinchip/drv/' + driver;
    const orig = [sources[driver], 'drv_' + driver, 'aic_drv_' + driver].filter(Boolean)
      .map(s => dir + '/' + s + '.c').find(exists);
    const outputs = rewrite.outputs.map(p => local(path.resolve(sdk, p)));
    const files = outputs.filter(p => wave !== 'C0' || !p.endsWith('/drv_' + driver + '_native.c'));
    const native = wave === 'C0' ? orig : files.find(p => p.endsWith('/drv_' + driver + '_native.c'));
    return { driver, wave, layer, orig, files, native, test: files.find(p => p.endsWith('/test_' + driver + '_native.c')),
      action: rewrite.action_plan, reference: meta.test_ref, hardware: meta.t1_hw, note: meta.note,
      baseline: cases.filter(c => c.drivers?.includes(driver)).map(c => c.command) };
  }).sort((a, b) => a.wave.localeCompare(b.wave) || a.driver.localeCompare(b.driver));

  // The pack requires a nonempty ab_runs even for --drivers containing only T2/T3.
  const needsControl = !rows.some(row => row.layer === 'T1');
  for (const [i, row] of rows.entries()) {
    const n = row.driver;
    if (row.layer === 'T1' || (needsControl && !i)) {
      const source = exists(row.test) ? read(row.test) : '';
      row.registration = resolveRegistration(n, source, explicitDocs);
      row.probe = row.registration.probes[0];
      row.extra = row.registration.probes.slice(1);
    }
    if (row.layer === 'T3') row.chain = 'DSH_CHAIN ' + n + ' mini-native';
  }

  // retry-<probe>.json and judge logs live directly in ctx.dir, so probe names
  // must be unique across the whole plan, not only per driver.
  const owners = new Map();
  for (const row of rows) {
    if (!row.registration) continue;
    const kept = [];
    for (const probe of row.registration.probes) {
      if (owners.has(probe.name)) {
        row.registration.issues.push('registration: probe 名称重复：' + probe.name + ' 已被 ' + owners.get(probe.name) +
          ' 使用，本款该探针不排程');
      } else {
        owners.set(probe.name, row.driver);
        kept.push(probe);
      }
    }
    if (kept.length !== row.registration.probes.length) {
      row.registration.probes = kept;
      row.registration.issues = dedupe(row.registration.issues);
      row.probe = kept[0];
      row.extra = kept.slice(1);
    }
  }
  return { schema: 'dsh.driver-batch/v1', run_id: ctx.id, sdk, rows };
}

export function handoff(ctx, plan) {
  const { sdk, rows } = plan;
  const header = sdk + '/bsp/artinchip/include/drv/aic_drv_dsh_ab_native.h';
  const src = fs.readFileSync(new URL('./aic_drv_dsh_ab_native.h', import.meta.url), 'utf8');
  if (!exists(header)) write(header, src);
  check(read(header) === src, '同名头文件内容不同，已保留原件 ' + header);
  for (const r of rows) {
    const name = r.driver;
    const file = 'logs/ab-plan/' + name + '.md';
    const generated = [MARKER, '# ' + name + ' ' + r.wave + ' ' + r.layer + ' ' + ctx.id,
      r.action, r.note, r.hardware, '参考 ' + (r.reference || r.orig), '原侧基线命令（仅供选参） ' + r.baseline.join(' / '),
      '核对本次 map 中的对象，nm -u 纯度，HAL 序列（C0 收编除外），启动戳和 version。',
      r.chain && '在 mini-native 真实启动链成功读回后记录一行 ' + r.chain + ' <读回字节数>，并保存独立变体的构建/启动证据。',
      r.probe && [
        '登记来源：' + r.registration.source + '；' +
          (r.registration.requiresExportMacro
            ? '需要 DSH_AB_EXPORT 宏（A/B 命令由 ab_<name>_a/b 推导）。'
            : '显式登记（不需要 DSH_AB_EXPORT 宏；每个命令首 token 必须在本轮 ELF 的 __fsym_* 符号表中，A/B 不得指向同一入口）。'),
        ...r.registration.probes.map(p => p.scenario + '：A = ' + p.a + '，B = ' + p.b + (p.protocol === 'legacy' ? '（legacy 原始回显解析）' : '（DSH 标记）')),
        r.probe.measure + '。限时 20 秒，恢复原配置。无硬件时报告具体原因，禁止伪造事件。',
        ...(r.probe.protocol === 'legacy' ? [
          'legacy 条目须提供 a_readback/b_readback/a_event/b_event 四个正则：从真实回显提取读回值与行为事件计数。' +
            '读回正则各恰好一个捕获组，写入 L2 快照 readback=<值>，缺失、多次匹配或值为空即判定失败。' +
            '事件默认 event_mode=auto：有 1 个捕获组时提取唯一正整数；无捕获组时按回显中事件行匹配次数计数（必须 >0），A/B 计数须相等。' +
            '可选 event_mode=count|capture，以及 post_prompt_ms（0..15000，提示符后继续采集异步回调的窗口，如 RTC 闹钟）。',
        ] : []),
        ...(r.registration.requiresExportMacro ? [
          '在 ' + r.test + ' 引用 #include "aic_drv_dsh_ab_native.h"，实现两个独立的 int 函数，参数 struct dsh_sample *out，',
          '实际操作及校验成功后填 out->readback 和 out->events，返回 0。失败返回非零。任务域调用，禁止在 ISR 打印。',
          '使用 DSH_AB_EXPORT(' + name + ', probe_original, probe_native); 注册，保留原版与 test_' + name + '_native。',
          '覆盖已启用选项。按实际接口增加有限、可恢复的边界、超时和重复操作场景。使用同一宏，首参数分别为 ' +
            EXTRA_SCENARIOS.map(s => name + '_' + s).join('、') + '，每对独立实现并检查预期返回值。',
        ] : [
          '探针静态审查：两侧回调必须存在且签名匹配（DSH 协议回调为 int fn(struct dsh_sample *out)），归一化函数体不得相同，' +
            '不得只调相同 API 或只回填常量。legacy 条目由上面的提取正则约束真实读回/事件。',
        ]),
        ...r.extra.map(p => p.scenario + ' A = ' + p.a + '，B = ' + p.b),
        'L1 对照完整输出，略过串口发送标记、命令回显与提示符。L2 比较读回快照。L3 对照正事件计数。',
        '如需覆盖显式登记，可编辑本文件并添加 dsh-ab 围栏代码块（探针数组或 {probes:[...]}）；也可以使用 registrations.json / ' + PROJECT_REGISTRATIONS + '。',
      ].join('\n'),
    ].filter(Boolean).join('\n\n') + '\n';
    write(ctx.dir + '/plans/' + name + '.md', generated);
    // Preserve hand-written plans AND generated plans to which the operator
    // added a dsh-ab registration block (otherwise the next run would erase it).
    const existing = exists(file) ? read(file) : null;
    const hasRegistration = existing != null && extractDshAbBlocks(existing).length > 0;
    if (existing == null || (existing.startsWith(MARKER) && !hasRegistration)) write(file, generated);
  }
  write(ctx.dir + '/plan.json', plan);
  console.log('已排程 ' + rows.length + ' 款，' + ['T1','T2','T3'].map(l => l + ' ' + rows.filter(r => r.layer === l).length).join(' / '));
}
