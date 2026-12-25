import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';
import { afterEach, expect, it } from 'vitest';
import { runDriverBatch } from '../src/drvport/driver-batch.js';

const ASSETS = path.resolve('assets/driver-batch');
const asset = (name: string) => import(pathToFileURL(path.join(ASSETS, name)).href) as Promise<any>;
const probes: any = await asset('probes.mjs');
const planMod: any = await asset('plan.mjs');

const workspaces: string[] = [];
const ORIGINAL_CWD = process.cwd();
afterEach(() => {
  process.chdir(ORIGINAL_CWD);
  for (const root of workspaces.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

function makeWorkspace() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-probes-'));
  workspaces.push(root);
  const file = (p: string) => path.join(root, p);
  const write = (p: string, data: unknown) => {
    fs.mkdirSync(path.dirname(file(p)), { recursive: true });
    fs.writeFileSync(file(p), typeof data === 'string' ? data : JSON.stringify(data));
  };
  const read = (p: string) => JSON.parse(fs.readFileSync(file(p), 'utf8'));
  const target = { mode: 'local', linuxWorkdir: root, hostWorkspaceDir: root, source: 'local' } as const;
  return { root, file, write, read, target };
}

// ---------------------------------------------------------------------------
// plan.mjs: registration precedence, validation, static audit, handoff
// ---------------------------------------------------------------------------

function planWorkspace(drivers: Array<{ driver: string; wave?: string; layer?: string }>) {
  const ws = makeWorkspace();
  const normalized = drivers.map((d, i) => ({ driver: d.driver, wave: d.wave ?? 'C' + (i % 4), layer: d.layer ?? 'T1' }));
  ws.write('.hm2b/latest.json', { runs: { s1: { active_run_id: 'R1' } } });
  ws.write('.hm2b/runs/R1/state.json', { run_id: 'R1', session_id: 's1', platform: 'd21x', status: 'running',
    current_step_id: 'driver-port', steps: [] });
  ws.write('.hm2b/runs/R1/platform.json', { evidence: { nativeSurvey: {
    masterData: Object.fromEntries(normalized.map(d => [d.driver, { class: d.wave, verify: d.layer }])),
  } } });
  ws.write('.drvport/native-inventory.json', { drivers: normalized.map(d => ({ driver: d.driver, class: d.wave, verify: d.layer })),
    drv_dir: 'sdk/bsp/artinchip/drv' });
  ws.write('.drvport/native-rewrite-plans.json', normalized.map(d => ({ driver: d.driver, action_plan: '迁移 ' + d.driver,
    outputs: ['bsp/artinchip/drv/' + d.driver + '/drv_' + d.driver + '_native.c',
      'bsp/examples/test-' + d.driver + '/test_' + d.driver + '_native.c'] })));
  for (const d of normalized) ws.write('sdk/bsp/artinchip/drv/' + d.driver + '/drv_' + d.driver + '.c', 'rt_device_t dev;');
  return { ...ws, normalized };
}

function planCtx(targetDrivers?: string[]) {
  return { id: 'R1', dir: 'logs/hm2b/R1/driver-batch', state: { target_drivers: targetDrivers }, ensureActive() {} };
}

function withCwd<T>(root: string, fn: () => T): T {
  process.chdir(root);
  try { return fn(); } finally { process.chdir(ORIGINAL_CWD); }
}

const AUDIO_TEST_SOURCE = [
  '#include "aic_drv_dsh_ab_native.h"',
  'int probe_original(struct dsh_sample *out)',
  '{',
  '    unsigned long v = audio_orig_read();',
  '    out->readback = v;',
  '    out->events = audio_orig_events();',
  '    return 0;',
  '}',
  'int probe_native(struct dsh_sample *out)',
  '{',
  '    unsigned long v = audio_native_read();',
  '    out->readback = v;',
  '    out->events = audio_native_events();',
  '    return 0;',
  '}',
  'int probe_boundary_original(struct dsh_sample *out)',
  '{',
  '    unsigned long v = audio_orig_boundary();',
  '    out->readback = v;',
  '    out->events = audio_orig_boundary_events();',
  '    return 0;',
  '}',
  'int probe_boundary_native(struct dsh_sample *out)',
  '{',
  '    unsigned long v = audio_native_boundary();',
  '    out->readback = v;',
  '    out->events = audio_native_boundary_events();',
  '    return 0;',
  '}',
  'DSH_AB_EXPORT(audio, probe_original, probe_native);',
  'DSH_AB_EXPORT(audio_boundary, probe_boundary_original, probe_boundary_native);',
].join('\n');

it('resolves registration precedence: run-local > project > markdown > macro > default; preserves authored plans', async () => {
  const ws = planWorkspace([
    { driver: 'dma', wave: 'C0', layer: 'T1' },
    { driver: 'wri', wave: 'C0', layer: 'T1' },
    { driver: 'rtc', wave: 'C1', layer: 'T1' },
    { driver: 'audio', wave: 'C2', layer: 'T1' },
    { driver: 'i2c', wave: 'C1', layer: 'T1' },
    { driver: 'tsen', wave: 'C0', layer: 'T1' },
    { driver: 'adcim', wave: 'C0', layer: 'T2' },
    { driver: 'qspi', wave: 'C3', layer: 'T3' },
  ]);
  const dir = 'logs/hm2b/R1/driver-batch';
  const legacyDma = { name: 'dma_local', scenario: 'readback-event', a_cmd: 'test_dma_memcpy 4096',
    b_cmd: 'test_dma_native 4096', protocol: 'legacy', a_readback: 'len (\\d+)/\\d+', b_readback: 'len (\\d+)/\\d+',
    a_event: 'events=(\\d+)', b_event: 'events=(\\d+)' };
  ws.write(dir + '/registrations.json', { schema: 'dsh.driver-ab-registrations/v1', drivers: {
    dma: { probes: [legacyDma] },
  } });
  ws.write('.drvport/native-ab-registrations.json', { schema: 'dsh.driver-ab-registrations/v1', drivers: {
    dma: { probes: [{ name: 'dma_project', scenario: 'readback-event', a_cmd: 'ab_dma_project_a', b_cmd: 'ab_dma_project_b' }] },
    wri: { probes: [{ name: 'wri_status', scenario: 'readback-event', a_cmd: 'wri status',
      b_cmd: 'test_wri_native status', protocol: 'legacy', a_readback: 'latch (0x[0-9a-fA-F]+)',
      b_readback: 'latch (0x[0-9a-fA-F]+)', a_event: 'resets=(\\d+)', b_event: 'resets=(\\d+)' }] },
  } });
  ws.write('logs/ab-plan/rtc.md', [
    '# rtc 手工登记', '',
    '```json dsh-ab',
    JSON.stringify({ probes: [{ name: 'rtc_md', scenario: 'readback-event', a_cmd: 'test_rtc_md 5', b_cmd: 'test_rtc_md_native 5' }] }),
    '```', '',
  ].join('\n'));
  ws.write('sdk/bsp/examples/test-audio/test_audio_native.c', AUDIO_TEST_SOURCE);

  const first = withCwd(ws.root, () => planMod.makePlan(planCtx()));
  const byName = (plan: any, name: string) => plan.rows.find((r: any) => r.driver === name);

  const dma = byName(first, 'dma');
  expect(dma.registration.source).toBe('registrations.json');
  expect(dma.registration.requiresExportMacro).toBe(false);
  expect(dma.registration.issues).toEqual([]);
  expect(dma.probe).toMatchObject({ name: 'dma_local', a: 'test_dma_memcpy 4096', b: 'test_dma_native 4096', protocol: 'legacy' });
  expect(dma.extra).toEqual([]);
  expect(dma.registration.probes).toEqual([dma.probe]);

  const wri = byName(first, 'wri');
  expect(wri.registration).toMatchObject({ source: '.drvport/native-ab-registrations.json', requiresExportMacro: false });
  expect(wri.probe.name).toBe('wri_status');

  // A fenced dsh-ab block applies when neither explicit JSON file lists the
  // driver (explicit files always win over Markdown).
  const rtc = byName(first, 'rtc');
  expect(rtc.registration.source).toBe('logs/ab-plan/rtc.md');
  expect(rtc.registration.requiresExportMacro).toBe(false);
  expect(rtc.probe.name).toBe('rtc_md');

  const audio = byName(first, 'audio');
  expect(audio.registration.source).toBe('DSH_AB_EXPORT');
  expect(audio.registration.requiresExportMacro).toBe(true);
  expect(audio.registration.issues).toEqual([]);
  expect(audio.probe).toMatchObject({ name: 'audio', scenario: 'readback-event', a: 'ab_audio_a', b: 'ab_audio_b', protocol: 'dsh' });
  expect(audio.extra.map((p: any) => p.name)).toEqual(['audio_boundary']);
  expect(audio.extra[0]).toMatchObject({ scenario: 'boundary', a: 'ab_audio_boundary_a', b: 'ab_audio_boundary_b' });
  expect(audio.registration.probes).toEqual([audio.probe, ...audio.extra]);

  const i2c = byName(first, 'i2c');
  expect(i2c.registration).toMatchObject({ source: 'default', requiresExportMacro: true });
  expect(i2c.registration.issues).toEqual([]);
  expect(i2c.probe).toMatchObject({ name: 'i2c', a: 'ab_i2c_a', b: 'ab_i2c_b' });

  expect(byName(first, 'adcim').probe).toBeUndefined();
  expect(byName(first, 'adcim').registration).toBeUndefined();
  expect(byName(first, 'qspi').probe).toBeUndefined();
  expect(byName(first, 'qspi').chain).toBe('DSH_CHAIN qspi mini-native');

  // handoff must preserve the hand-authored markdown registration and never
  // overwrite a generated plan that the operator extended with a dsh-ab block.
  withCwd(ws.root, () => planMod.handoff(planCtx(), first));
  expect(fs.readFileSync(ws.file('logs/ab-plan/rtc.md'), 'utf8')).toContain('rtc_md');
  expect(fs.readFileSync(ws.file('logs/ab-plan/audio.md'), 'utf8')).toContain('登记来源：DSH_AB_EXPORT');
  expect(fs.existsSync(ws.file('logs/ab-plan/dma.md'))).toBe(true);
  expect(fs.existsSync(ws.file('sdk/bsp/artinchip/include/drv/aic_drv_dsh_ab_native.h'))).toBe(true);
  const tsenMd = fs.readFileSync(ws.file('logs/ab-plan/tsen.md'), 'utf8');
  fs.writeFileSync(ws.file('logs/ab-plan/tsen.md'), tsenMd + '\n```dsh-ab\n' + JSON.stringify([
    { name: 'tsen_md', scenario: 'readback-event', a_cmd: 'test_tsen_md 1', b_cmd: 'test_tsen_md_native 1' },
  ]) + '\n```\n');
  const second = withCwd(ws.root, () => planMod.makePlan(planCtx()));
  expect(byName(second, 'rtc').registration.source).toBe('logs/ab-plan/rtc.md');
  expect(byName(second, 'audio').registration.source).toBe('DSH_AB_EXPORT');
  expect(byName(second, 'tsen').registration.source).toBe('logs/ab-plan/tsen.md');
  expect(byName(second, 'tsen').probe.name).toBe('tsen_md');
  withCwd(ws.root, () => planMod.handoff(planCtx(), second));
  expect(fs.readFileSync(ws.file('logs/ab-plan/rtc.md'), 'utf8')).toContain('rtc_md');
  expect(fs.readFileSync(ws.file('logs/ab-plan/tsen.md'), 'utf8')).toContain('tsen_md');
  expect(ws.read(dir + '/plan.json').rows).toHaveLength(8);
});

it('rejects malformed registrations, unsafe commands, duplicate names and legacy regexes; audits callbacks', async () => {
  const ws = planWorkspace([{ driver: 'dma', wave: 'C0' }, { driver: 'wri', wave: 'C0' }]);
  const dir = 'logs/hm2b/R1/driver-batch';
  const legacy = (name: string, a: string, b: string) => ({ name, scenario: 'readback-event', a_cmd: a, b_cmd: b,
    protocol: 'legacy', a_readback: 'LEN (\\d+)', b_readback: 'LEN (\\d+)', a_event: 'EVT (\\d+)', b_event: 'EVT (\\d+)' });
  const dmaProbes = [
    legacy('dma_ok', 'test_dma_memcpy 4096', 'test_dma_native 4096'),
    { name: 'dma_bad_cmd', scenario: 'readback-event', a_cmd: 'test_dma; reboot', b_cmd: 'test_dma_native' },
    { name: 'dma_same', scenario: 'readback-event', a_cmd: 'test_dma 1', b_cmd: 'test_dma 1' },
    { name: 'dma_same_token', scenario: 'readback-event', a_cmd: 'test_dma 1', b_cmd: 'test_dma 2' },
    legacy('dma_ok', 'test_dma 3', 'test_dma_native 3'),
    { name: 'dma_no_regex', scenario: 'readback-event', a_cmd: 'test_dma 4', b_cmd: 'test_dma_native 4', protocol: 'legacy', a_readback: 'LEN (\\d+)' },
    { name: 'dma_bad_group', scenario: 'readback-event', a_cmd: 'test_dma 5', b_cmd: 'test_dma_native 5', protocol: 'legacy',
      a_readback: 'LEN (\\d+)', b_readback: 'LEN (\\d+)', a_event: 'EVT (\\d+)(\\d+)', b_event: 'EVT (\\d+)' },
    { name: 'Bad-Name', scenario: 'readback-event', a_cmd: 'test_dma 6', b_cmd: 'test_dma_native 6' },
    { name: 'dma_bad_scenario', scenario: 'Bad Scenario', a_cmd: 'test_dma 7', b_cmd: 'test_dma_native 7' },
    { name: 'dma_bad_protocol', scenario: 'readback-event', a_cmd: 'test_dma 8', b_cmd: 'test_dma_native 8', protocol: 'raw' },
    { name: 'dma_quoted', scenario: 'readback-event', a_cmd: 'test_dma "x"', b_cmd: 'test_dma_native 9' },
    { name: 'dma_two', scenario: 'boundary', a_cmd: 'ab_dma_two_a', b_cmd: 'ab_dma_two_b' },
    { name: 'dma_audit', scenario: 'readback-event', a_cmd: 'ab_dma_audit_a', b_cmd: 'ab_dma_audit_b',
      a_callback: 'audit_original', b_callback: 'audit_native' },
    legacy('shared', 'test_shared 1', 'test_shared_native 1'),
    // Event regex without a capture group: auto mode counts real event matches.
    { name: 'dma_count', scenario: 'readback-event', a_cmd: 'test_dma_count 1', b_cmd: 'test_dma_count_native 1',
      protocol: 'legacy', a_readback: 'LEN (\\d+)', b_readback: 'LEN (\\d+)',
      a_event: '^DMA complete, callback', b_event: '^DMA complete, callback' },
    // event_mode=capture requires exactly one capture group.
    { name: 'dma_bad_eventmode', scenario: 'readback-event', a_cmd: 'test_dma 10', b_cmd: 'test_dma_native 10',
      protocol: 'legacy', a_readback: 'LEN (\\d+)', b_readback: 'LEN (\\d+)',
      a_event: '^DMA complete', b_event: '^DMA complete', event_mode: 'capture' },
  ];
  ws.write('logs/ab-plan/dma.md', ['# dma', '', '```dsh-ab', JSON.stringify(dmaProbes), '```', ''].join('\n'));
  ws.write('sdk/bsp/examples/test-dma/test_dma_native.c', [
    '#include "aic_drv_dsh_ab_native.h"',
    'int audit_original(struct dsh_sample *out) { unsigned long v = same_read(); out->readback = v; out->events = same_count(); return 0; }',
    'int audit_native(struct dsh_sample *out) { unsigned long v = same_read(); out->readback = v; out->events = same_count(); return 0; }',
    'DSH_AB_EXPORT(dma_audit, audit_original, audit_native);',
  ].join('\n'));
  ws.write('.drvport/native-ab-registrations.json', { schema: 'dsh.driver-ab-registrations/v1', drivers: {
    wri: { probes: [
      { name: 'wri_no_regex', scenario: 'readback-event', a_cmd: 'test_wri 1', b_cmd: 'test_wri_native 1', protocol: 'legacy', a_readback: 'LEN (\\d+)' },
      legacy('wri_ok', 'test_wri 2', 'test_wri_native 2'),
      legacy('shared', 'test_wri_shared 1', 'test_wri_shared_native 1'),
    ] },
  } });

  const plan = withCwd(ws.root, () => planMod.makePlan(planCtx()));
  const dma = plan.rows.find((r: any) => r.driver === 'dma');
  const wri = plan.rows.find((r: any) => r.driver === 'wri');
  expect(dma.registration.source).toBe('logs/ab-plan/dma.md');
  expect(dma.registration.requiresExportMacro).toBe(false);

  // Only validated probes are scheduled; the invalid entry is never sent.
  expect(dma.registration.probes.map((p: any) => p.name)).toEqual(['dma_ok', 'dma_two', 'dma_audit', 'shared', 'dma_count']);
  expect(dma.probe.name).toBe('dma_ok');
  expect(dma.extra.map((p: any) => p.name)).toEqual(['dma_two', 'dma_audit', 'shared', 'dma_count']);
  const countProbe = dma.registration.probes.find((p: any) => p.name === 'dma_count');
  expect(countProbe).toMatchObject({ event_mode: 'auto', a_event: '^DMA complete, callback' });
  expect(wri.registration.probes.map((p: any) => p.name)).toEqual(['wri_ok']);
  expect(wri.probe.name).toBe('wri_ok');

  const dmaIssues = dma.registration.issues.join('\n');
  expect(dmaIssues).toMatch(/第 2 条探针.*a_cmd 非法/);
  expect(dmaIssues).toMatch(/a_cmd 与 b_cmd 相同/);
  expect(dmaIssues).toMatch(/同一命令入口 test_dma/);
  expect(dmaIssues).toMatch(/name 重复：dma_ok/);
  expect(dmaIssues).toMatch(/legacy 缺 b_readback 正则/);
  expect(dmaIssues).toMatch(/最多包含 1 个捕获组|恰好包含 1 个捕获组/);
  expect(dmaIssues).toMatch(/event_mode=capture 时必须恰好包含 1 个捕获组/);
  expect(dmaIssues).toMatch(/name 必须匹配/);
  expect(dmaIssues).toMatch(/scenario 必须匹配/);
  expect(dmaIssues).toMatch(/protocol 只允许/);
  expect(dmaIssues).toMatch(/a_cmd 非法/);
  expect(dmaIssues).toMatch(/probe_audit: dma_audit.*函数体归一化后相同/);
  expect(dmaIssues).toMatch(/probe_audit: dma_audit.*只调用相同 API/);
  expect(dmaIssues).not.toMatch(/dma_ok.*probe_audit/);
  expect(dmaIssues).not.toMatch(/dma_two.*probe_audit/);
  expect(dmaIssues).not.toMatch(/dma_count.*(?:probe_audit|registration)/);
  expect(dmaIssues).not.toMatch(/dma_count.*捕获组/);

  const wriIssues = wri.registration.issues.join('\n');
  expect(wriIssues).toMatch(/wri 第 1 条探针：legacy 缺 b_readback 正则/);
  expect(wriIssues).toMatch(/probe 名称重复：shared/);

  // Malformed JSON is a plan-level error, not a silent fallback to macros.
  ws.write(dir + '/registrations.json', '{not json');
  expect(() => withCwd(ws.root, () => planMod.makePlan(planCtx()))).toThrow(/登记文件无法解析/);
});

it('audits callback presence/signature, identical bodies, shared APIs, constant outputs and missing readback/events', async () => {
  const source = [
    '#include "aic_drv_dsh_ab_native.h"',
    'int good_original(struct dsh_sample *out) {',
    '    unsigned long v = orig_read();',
    '    out->readback = v;',
    '    out->events = orig_events();',
    '    return 0;',
    '}',
    'int good_native(struct dsh_sample *out) {',
    '    unsigned long v = native_read();',
    '    out->readback = v;',
    '    out->events = native_events();',
    '    return 0;',
    '}',
    'int sig_original(void *out) { return 0; }',
    'int sig_native(struct dsh_sample *out) { out->readback = read_a(); out->events = count_a(); return 0; }',
    'int same_original(struct dsh_sample *out) {',
    '    unsigned long v = a_read();',
    '    out->readback = v;',
    '    out->events = evt_a();',
    '    return 0;',
    '}',
    'int same_native(struct dsh_sample *out) {',
    '    unsigned long v = a_read(); /* formatting/comment only */',
    '    out->readback = v;',
    '    out->events = evt_a();',
    '    return 0;',
    '}',
    'int api_original(struct dsh_sample *out) {',
    '    unsigned long v = shared_read();',
    '    out->readback = v;',
    '    out->events = v + 0;',
    '    return 0;',
    '}',
    'int api_native(struct dsh_sample *out) {',
    '    unsigned long v = shared_read();',
    '    out->readback = v;',
    '    out->events = v * 1;',
    '    return 0;',
    '}',
    'int const_original(struct dsh_sample *out) { out->readback = 42; out->events = 1; return 0; }',
    'int const_native(struct dsh_sample *out) { out->readback = 7; out->events = 1; return 0; }',
    'int cl_original(struct dsh_sample *out) { unsigned long v = 42; out->readback = v; out->events = 1; return 0; }',
    'int cl_native(struct dsh_sample *out) { unsigned long v = 7; out->readback = v; out->events = 1; return 0; }',
    'int empty_original(struct dsh_sample *out) { return 0; }',
    'int empty_native(struct dsh_sample *out) { return 1; }',
    'DSH_AB_EXPORT(good, good_original, good_native);',
    'DSH_AB_EXPORT(sig, sig_original, sig_native);',
    'DSH_AB_EXPORT(same, same_original, same_native);',
    'DSH_AB_EXPORT(api, api_original, api_native);',
    'DSH_AB_EXPORT(constp, const_original, const_native);',
    'DSH_AB_EXPORT(cl, cl_original, cl_native);',
    'DSH_AB_EXPORT(empty, empty_original, empty_native);',
    'DSH_AB_EXPORT(missing, missing_original, missing_native);',
  ].join('\n');
  const { macros } = probes.parseExportMacros(source);
  const names = [...macros.keys()];
  const built = names.map((name: string) => ({ name, scenario: name === 'good' ? 'readback-event' : 'boundary',
    a: 'ab_' + name + '_a', b: 'ab_' + name + '_b', protocol: 'dsh' }));
  const issues: string[] = probes.auditProbes({ driver: 'dma', probes: built, source, sourceKind: 'macro', macros });
  const forProbe = (name: string) => issues.filter(i => i.startsWith('probe_audit: ' + name + ' ')).join('\n');

  expect(forProbe('good')).toBe('');
  expect(forProbe('sig')).toMatch(/签名必须为 int sig_original\(struct dsh_sample \*out\)/);
  expect(forProbe('same')).toMatch(/函数体归一化后相同/);
  expect(forProbe('same')).toMatch(/只调用相同 API/);
  expect(forProbe('api')).toMatch(/只调用相同 API：shared_read/);
  expect(forProbe('constp')).toMatch(/readback 仅回填常量/);
  expect(forProbe('constp')).toMatch(/events 仅回填常量/);
  expect(forProbe('cl')).toMatch(/readback 仅回填常量/);
  expect(forProbe('cl')).toMatch(/events 仅回填常量/);
  expect(forProbe('empty')).toMatch(/未写入 out->readback/);
  expect(forProbe('empty')).toMatch(/未写入 out->events/);
  expect(forProbe('missing')).toMatch(/缺回调函数 missing_original/);
  expect(forProbe('missing')).toMatch(/缺回调函数 missing_native/);

  // dsh protocol without callbacks or a DSH output path is rejected statically;
  // legacy only needs its four single-capture regexes (enforced at registration).
  const noOutput = probes.auditProbes({ driver: 'dma', probes: [{ name: 'plain', scenario: 'readback-event',
    a: 'test_dma 1', b: 'test_dma_native 1', protocol: 'dsh' }], source: 'int unrelated(void) { return 0; }', sourceKind: 'explicit', macros: new Map() });
  expect(noOutput.join('\n')).toMatch(/probe_audit: plain dsh 协议缺 dsh_measure\/DSH_AB_EXPORT/);
  expect(probes.auditProbes({ driver: 'dma', probes: [], source: '', sourceKind: 'explicit', macros: new Map() })).toEqual([]);
});

// ---------------------------------------------------------------------------
// Legacy echo extraction and dsh protocol sampling
// ---------------------------------------------------------------------------

const LEGACY_PROBE = { name: 'dma_memcpy', scenario: 'readback-event', a: 'test_dma_memcpy 4096',
  b: 'test_dma_native 4096', protocol: 'legacy', a_readback: 'DMA memcpy test:.*len (\\d+)/\\d+',
  b_readback: 'DMA memcpy test:.*len (\\d+)/\\d+', a_event: 'events=(\\d+)', b_event: 'events=(\\d+)',
  ignore_patterns: ['^rtt2los: .*$', '^DMA memcpy 4096 bytes, speed .*$', '^DMA complete, callback.*$'],
  volatile_patterns: ['^DMA memcpy test:.*$'] };

it('extracts legacy readback/events from the real echo; missing, non-unique or invalid values fail', async () => {
  const aLines = [
    'test_dma_memcpy 4096',
    'rtt2los: mutex take in interrupt (fslock, caller 0x1)',
    'DMA memcpy test: from 0x1000 to 0x2000, len 4096/4096',
    'DMA memcpy 4096 bytes, speed 123.4 MB/s',
    'DMA test succeed!',
    'events=4096',
  ];
  const bLines = [
    'test_dma_native 4096',
    'DMA memcpy test: from 0x3000 to 0x4000, len 4096/4096',
    'DMA test succeed!',
    'events=4096',
  ];
  const a = probes.sampleProbe(LEGACY_PROBE, aLines, 'a');
  const b = probes.sampleProbe(LEGACY_PROBE, bLines, 'b');
  expect(a).toEqual({ snapshot: 'readback=4096\n', events: '4096', protocol: 'legacy' });
  expect(b).toEqual({ snapshot: 'readback=4096\n', events: '4096', protocol: 'legacy' });
  // The ignored rtt2los line no longer trips the failure regex, while a kept
  // unknown-command line still does.
  expect(() => probes.sampleProbe(LEGACY_PROBE, [...aLines, 'unknown command'], 'a')).toThrow(/命令失败或板上异常/);
  // Signal lines matched by ignore/volatile are real varying output; a fault on
  // a kept line is still rejected.
  expect(() => probes.sampleProbe(LEGACY_PROBE, [...bLines, 'DMA test fault!'], 'b')).toThrow(/命令失败或板上异常/);
  // Non-unique match across kept lines.
  const twice = { ...LEGACY_PROBE, a_readback: 'len (\\d+)/\\d+' };
  expect(() => probes.sampleProbe(twice, [...aLines, 'len 8192/8192'], 'a')).toThrow(/需恰好匹配一次（实际 2 次）/);
  // Missing match, zero events and non-numeric events.
  expect(() => probes.sampleProbe({ ...LEGACY_PROBE, a_event: 'error=(\\d+)' }, aLines, 'a')).toThrow(/需恰好匹配一次（实际 0 次）/);
  expect(() => probes.sampleProbe({ ...LEGACY_PROBE, a_event: 'events=(\\d+)' }, [...aLines.slice(0, -1), 'events=0'], 'a')).toThrow(/必须为正事件计数/);
  expect(() => probes.sampleProbe({ ...LEGACY_PROBE, a_event: 'events=(\\w+)' }, [...aLines.slice(0, -1), 'events=none'], 'a')).toThrow(/必须捕获十进制整数/);
  // Echo lines are not output: a regex that only matches the echoed command fails.
  expect(() => probes.sampleProbe({ ...LEGACY_PROBE, a_readback: 'test_dma_memcpy (\\d+)' }, aLines, 'a')).toThrow(/需恰好匹配一次（实际 0 次）/);
  // Hex and leading-zero numeric readbacks are canonicalised for L2.
  const hex = probes.sampleProbe({ ...LEGACY_PROBE, a_readback: 'ID=(0x[0-9a-fA-F]+)', b_readback: 'ID=(0[xX][0-9a-fA-F]+)',
    a_event: 'n=(\\d+)', b_event: 'n=(\\d+)' }, ['ID=0x2a', 'n=3'], 'a');
  expect(hex.snapshot).toBe('readback=42\n');

  // Real dma-like replies. The event regex has no capture group, so L3 counts
  // actual completion lines. Ignored/volatile lines stay in extraction text
  // (they are L1 aids only); a readback regex must still match exactly once.
  const realA = [
    'test_dma_memcpy 4096',
    'DMA memcpy test: from 0x41f2b180 to 0x41f2c200, len 4096/4096',
    'rtt2los: mutex take in interrupt (fslock, caller 000000004018cb00)',
    'DMA complete, callback....rtt2los: mutex take in interrupt (fslock, caller 000000004018cba0)',
    'rtt2los: mutex release in interrupt (fslock, caller 000000004018e56a)',
    'DMA test succeed!',
    'DMA memcpy 4096 bytes, speed 0.07 MB/s',
  ];
  const realB = [
    'test_dma_native memcpy 4096',
    'DMA memcpy test: from 0x40bbf0c0 to 0x40baf0c0, len 4096/4096',
    'DMA complete, callback....',
    'DMA test succeed!',
  ];
  const countEvent = { ...LEGACY_PROBE, a: 'test_dma_memcpy 4096', b: 'test_dma_native memcpy 4096',
    a_readback: 'DMA memcpy test:.*len (\\d+)/\\d+', b_readback: 'DMA memcpy test:.*len (\\d+)/\\d+',
    a_event: '^DMA complete, callback', b_event: '^DMA complete, callback',
    ignore_patterns: ['^rtt2los: .*$', '^DMA memcpy \\d+ bytes, speed .*$'],
    volatile_patterns: ['^DMA memcpy test:.*$', '^DMA complete, callback.*$'] };
  expect(probes.sampleProbe(countEvent, realA, 'a')).toEqual({ snapshot: 'readback=4096\n', events: '1', protocol: 'legacy' });
  expect(probes.sampleProbe(countEvent, realB, 'b')).toEqual({ snapshot: 'readback=4096\n', events: '1', protocol: 'legacy' });
  // No matching event line is a failure (never a fabricated 1)...
  expect(() => probes.sampleProbe(countEvent, realA.filter(l => !l.startsWith('DMA complete')), 'a'))
    .toThrow(/未匹配到任何事件/);
  // ...and an explicit event_mode=count still counts when the pattern carries a group.
  const forcedCount = { ...countEvent, event_mode: 'count', a_event: '(DMA complete, callback)', b_event: '(DMA complete, callback)' };
  expect(probes.sampleProbe(forcedCount, realA, 'a').events).toBe('1');

  // tsen-like multi-row output: event count is the number of sampled rows, and
  // the readback is a stable captured value (never a row index / temperature).
  const tempLines = (value: string) => ['test_tsen -m 0 -s 0', '[temp_tsen_cpu] Starting single mode',
    ...Array.from({ length: 3 }, (_, i) => '[' + i + '] temp: ' + value + ' C, timestamp: 3857')];
  const tsenProbe = { name: 'tsen_single', scenario: 'readback-event', a: 'test_tsen -m 0 -s 0', b: 'test_tsen_native -m 0 -s 0',
    protocol: 'legacy', a_readback: '^\\[temp_tsen_cpu\\] (Starting single mode)$', b_readback: '^\\[temp_tsen_cpu\\] (Starting single mode)$',
    a_event: '^\\[\\d+\\] temp:', b_event: '^\\[\\d+\\] temp:', volatile_patterns: ['^\\[\\d+\\] temp:.*$'] };
  expect(probes.sampleProbe(tsenProbe, tempLines('50.2'), 'a')).toEqual({ snapshot: 'readback=Starting single mode\n', events: '3', protocol: 'legacy' });
  expect(probes.sampleProbe(tsenProbe, tempLines('50.4'), 'b')).toEqual({ snapshot: 'readback=Starting single mode\n', events: '3', protocol: 'legacy' });
});

it('keeps the default dsh protocol strict: unique DSH_RESULT/DSH_SNAP/DSH_EVENT for the probe name', async () => {
  const probe = { name: 'dma', scenario: 'readback-event', a: 'ab_dma_a', b: 'ab_dma_b', protocol: 'dsh' };
  const good = ['ab_dma_a', 'DSH_RESULT dma ok', 'DSH_SNAP dma 42', 'DSH_EVENT dma 1'];
  expect(probes.sampleProbe(probe, good, 'a')).toEqual({ snapshot: 'readback=42\n', events: '1', protocol: 'dsh' });
  expect(() => probes.sampleProbe(probe, good.filter(l => l !== 'DSH_RESULT dma ok'), 'a')).toThrow(/缺成功判据/);
  expect(() => probes.sampleProbe(probe, [...good, 'DSH_RESULT dma ok'], 'a')).toThrow(/缺成功判据/);
  expect(() => probes.sampleProbe(probe, [...good, 'DSH_SNAP dma 43'], 'a')).toThrow(/缺少唯一的 DSH_SNAP/);
  expect(() => probes.sampleProbe(probe, good.map(l => l === 'DSH_SNAP dma 42' ? 'DSH_SNAP dma x' : l), 'a')).toThrow(/缺少唯一的 DSH_SNAP/);
  expect(() => probes.sampleProbe(probe, good.map(l => l === 'DSH_EVENT dma 1' ? 'DSH_EVENT dma 0' : l), 'a')).toThrow(/未记录实际事件/);
  expect(() => probes.sampleProbe(probe, [...good, 'DSH_FAIL dma rc=1'], 'a')).toThrow(/命令失败或板上异常/);
  // DSH markers are keyed by the probe name, not the driver: extra scenarios
  // use dma_boundary and must not accept dma's markers.
  const boundary = { ...probe, name: 'dma_boundary' };
  expect(() => probes.sampleProbe(boundary, good, 'a')).toThrow(/缺成功判据/);
});

it('mirrors the shared hardware-blocker classifier: legacy display/dce/spinor are requeued, spi is hardware', async () => {
  const ws = makeWorkspace();
  ws.write('logs/diag.md', 'diagnose');
  const cases = [
    { label: 'display residual', entry: { reason: 'display 仅完成部分 DE/UI，FB/panel 残余改写未完成，需重写', evidence: 'logs/diag.md' }, hardware: false },
    { label: 'dce placeholder', entry: { reason: 'DCE 目录只有占位源码，待实现', evidence: 'logs/diag.md' }, hardware: false },
    { label: 'spinor rewrite', entry: { reason: 'spinor 驱动需重写', evidence: 'logs/diag.md' }, hardware: false },
    { label: 'spi missing hardware', entry: { reason: '该板缺少 SPI NOR 硬件', evidence: 'logs/diag.md' }, hardware: true },
    { label: 'hardware kind', entry: { kind: 'hardware_missing', reason: '该板缺少 SPI NOR 硬件', evidence: 'logs/diag.md' }, hardware: true },
    { label: 'software kind', entry: { kind: 'software', reason: '该板缺少 SPI NOR 硬件', evidence: 'logs/diag.md' }, hardware: false },
    { label: 'coverage gap', entry: { reason: 'batch incomplete', evidence: 'logs/diag.md' }, hardware: false },
    { label: 'residual with kind', entry: { kind: 'hardware_missing', reason: '该板缺少 SPI NOR 硬件，但存在残余未完成', evidence: 'logs/diag.md' }, hardware: false },
  ];
  process.chdir(ws.root);
  try {
    for (const item of cases) {
      expect(probes.classifyBlocker(item.entry, { root: ws.root }).hardware, item.label).toBe(item.hardware);
      expect(probes.isHardwareBlocker(item.entry, { root: ws.root }), item.label).toBe(item.hardware);
    }
    // Evidence path must exist when a root is given.
    expect(probes.isHardwareBlocker({ reason: '该板缺少 SPI NOR 硬件', evidence: 'logs/missing.md' }, { root: ws.root })).toBe(false);
  } finally {
    process.chdir(ORIGINAL_CWD);
  }
});

// ---------------------------------------------------------------------------
// Full registration -> inspect integration (executor's migrate.mjs)
// ---------------------------------------------------------------------------

it('inspect skips DSH_AB_EXPORT for explicit registrations and reports audit issues for macro probes', async () => {
  const ws = planWorkspace([{ driver: 'dma', wave: 'C0', layer: 'T1' }, { driver: 'wri', wave: 'C1', layer: 'T1' }]);
  for (const n of ['dma', 'wri']) {
    ws.write('sdk/bsp/artinchip/drv/' + n + '/drv_' + n + '_native.c', '/* native */');
    ws.write('sdk/bsp/examples/test-' + n + '/test_' + n + '_native.c', '/* no DSH_AB_EXPORT macro here */');
  }
  for (const name of ['native-purity', 'tools-lib', 'hal-seq-diff', 'native-static-check']) {
    ws.write('.drvport/platforms/d21x/tools/' + name + '.mjs', 'export {};');
  }
  ws.write('logs/hm2b/R1/driver-batch/registrations.json', { schema: 'dsh.driver-ab-registrations/v1', drivers: {
    dma: { probes: [{ name: 'dma_legacy', scenario: 'readback-event', a_cmd: 'test_dma 1', b_cmd: 'test_dma_native 1',
      protocol: 'legacy', a_readback: 'LEN (\\d+)', b_readback: 'LEN (\\d+)', a_event: 'EVT (\\d+)', b_event: 'EVT (\\d+)' }] },
  } });
  const output = await runDriverBatch(ws.target, 's1');
  expect(output).toContain('已排程 2 款');
  const migration = ws.read('logs/hm2b/R1/driver-batch/migration.json');
  const dma = migration.find((r: any) => r.driver === 'dma');
  const wri = migration.find((r: any) => r.driver === 'wri');
  expect(dma.issues.join(' ')).not.toMatch(/DSH_AB_EXPORT|实际测量回调/);
  expect(wri.issues.join(' ')).toMatch(/DSH_AB_EXPORT|实际测量回调/);
  expect(dma.issues.join(' ')).not.toMatch(/probe_audit/);
});

// ---------------------------------------------------------------------------
// Transport / collect() integration with an isolated UART hub and bench lock
// ---------------------------------------------------------------------------

const dir = 'logs/hm2b/R1/driver-batch';

const DEFAULT_JUDGE = [
  'export function judgeL1(a, b, opts) {',
  '  const drop = l => { const s = l.trim(); return !opts.ignorePatterns.some(p => { const m = new RegExp(p).exec(s); return m && m[0] === s; }); };',
  '  const keep = s => s.split(/\\r?\\n/).map(l => l.trim()).filter(l => l && drop(l)).map(l => (opts.volatilePatterns || []).some(p => { const m = new RegExp(p).exec(l); return m && m[0] === l; }) ? "<VOLATILE>" : l);',
  '  const la = keep(a), lb = keep(b);',
  '  return { verdict: la.join("\\n") === lb.join("\\n") ? "PASS" : "FAIL", lines_a: la.length, lines_b: lb.length };',
  '}',
  'export function judgeL2(a, b) { return { verdict: a === b ? "PASS" : "FAIL", keys_common: 1 }; }',
].join('\n');

const DEFAULT_BENCH_LOCK = [
  'import fs from "node:fs";',
  'const token = "token";',
  'const port = "COM7";',
  'const now = Date.now();',
  'const lock = { token, port, holder: "batch-R1", acquired_at: new Date(now).toISOString(), expires_at: new Date(now + 3600000).toISOString() };',
  'const state = { schema: "hm2b.bench-lock/v1", locks: {} };',
  'if (process.argv[2] === "acquire") { state.locks[port] = lock; fs.mkdirSync(".drvport", { recursive: true }); fs.writeFileSync(".drvport/bench-lock.json", JSON.stringify(state)); console.log(JSON.stringify(lock)); }',
  'else if (process.argv[2] === "release") { fs.writeFileSync(".drvport/bench-lock.json", JSON.stringify(state)); console.log(JSON.stringify({ released: true })); }',
  'else { const cur = JSON.parse(fs.readFileSync(".drvport/bench-lock.json", "utf8")); console.log(JSON.stringify(cur.locks[port] ?? null)); }',
].join('\n');

function casesWorkspace(rows: any[], options: {
  blocked?: any[]; migration?: any[]; runner?: string; judge?: string; benchLock?: string; build?: any;
} = {}) {
  const ws = makeWorkspace();
  const hash = createHash('sha256').update('img').digest('hex');
  const image = options.build?.image ?? 'firmware.img';
  ws.write(image, 'img');
  const build = options.build ?? { image, sha256: hash, verification_plan_sha256: 'frozen' };
  ws.write('logs/boot.log', 'version-1\n');
  const evidence = (step: string, facts: unknown) => ws.write('.drvport/evidence/' + step + '.json',
    { step, run_id: 'R1', platform: 'd21x', facts });
  evidence('build', build);
  evidence('burn', { image, image_sha256: build.sha256 ?? hash, boot_version: 'version-1', serial_port: 'COM7',
    shell_probe: { bytes: 10 }, boot_log: 'logs/boot.log' });
  evidence('serial', { port: 'COM7', baud: 115200 });
  evidence('driver-port', { batch: 'union', blocked_drivers: options.blocked ?? [] });
  ws.write('.hm2b/latest.json', { runs: { s1: { active_run_id: 'R1' } } });
  ws.write('.hm2b/runs/R1/state.json', { run_id: 'R1', session_id: 's1', platform: 'd21x', status: 'running',
    current_step_id: 'cases', steps: ['build', 'serial', 'burn'].map(id => ({ id, status: 'completed' })) });
  ws.write('.hm2b/runs/R1/platform.json', { evidence: { nativeSurvey: { masterData: {} } } });
  ws.write(dir + '/plan.json', { schema: 'dsh.driver-batch/v1', run_id: 'R1', sdk: 'sdk', rows });
  ws.write(dir + '/cases/migration.json', options.migration ??
    rows.filter(r => r.probe).map(r => ({ driver: r.driver, issues: [], purity: { verdict: 'PASS', nm_output: 'test.nm' } })));
  ws.write('.drvport/platforms/d21x/tools/ab-judge.mjs', options.judge ?? DEFAULT_JUDGE);
  ws.write('skills/d21x-case-run/scripts/run-verification-plan.mjs', options.runner ??
    ('console.log(JSON.stringify(' + JSON.stringify({ image_sha256: build.sha256 ?? hash, verification_plan_sha256: 'frozen',
      specialized: [], xts_level1: [] }) + '));'));
  ws.write('.drvport/checks/bench-lock.mjs', options.benchLock ?? DEFAULT_BENCH_LOCK);
  ws.write('hub/live.log', '');
  ws.write('hub/status.txt', 'open=1\ncom=COM7\nbaud=115200\npid=77\n');
  fs.mkdirSync(ws.file('hub/queue'), { recursive: true });
  const verifyUrl = pathToFileURL(path.join(ASSETS, 'verify.mjs')).href;
  const commonUrl = pathToFileURL(path.join(ASSETS, 'common.mjs')).href;
  ws.write(dir + '/collect.mjs', [
    'import { collect } from ' + JSON.stringify(verifyUrl) + ';',
    'import { json, active } from ' + JSON.stringify(commonUrl) + ';',
    'const dir = ' + JSON.stringify(dir) + ';',
    'const ensureActive = () => active("s1", "R1", "cases");',
    'await collect({ dir, id: "R1", state: ensureActive(), ensureActive }, json(dir + "/plan.json"), json(dir + "/cases/migration.json"));',
  ].join('\n'));
  ws.write(dir + '/compare.mjs', [
    'import { compare } from ' + JSON.stringify(verifyUrl) + ';',
    'import { json, active } from ' + JSON.stringify(commonUrl) + ';',
    'const dir = ' + JSON.stringify(dir) + ';',
    'const ensureActive = () => active("s1", "R1", "cases");',
    'await compare({ dir, id: "R1", state: ensureActive(), ensureActive }, json(dir + "/plan.json"));',
  ].join('\n'));
  return ws;
}

function runNode(ws: any, script: string, env: Record<string, string> = {}, args: string[] = []) {
  return promisify(execFile)(process.execPath, [script, ...args], {
    cwd: ws.root, env: { ...process.env, UART_HUB_DIR: ws.file('hub'), ...env },
  });
}

function attachHub(ws: any, onCommand: (command: string, helpers: { append: (command: string, output: string) => void }) => void) {
  const queue = ws.file('hub/queue');
  const live = ws.file('hub/live.log');
  const commands: string[] = [];
  const append = (command: string, output: string) => {
    fs.appendFileSync(live, '\n[hub 00:00:00] >>> ' + command + '\n' + command + '\n' + output + '\naic />');
  };
  const timer = setInterval(() => {
    let pending: string[] = [];
    try { pending = fs.readdirSync(queue).filter(n => n.endsWith('.cmd')); } catch { return; }
    for (const entry of pending) {
      const p = path.join(queue, entry);
      let command = '';
      try { command = fs.readFileSync(p, 'utf8').trim(); fs.unlinkSync(p); } catch { continue; }
      commands.push(command);
      try { onCommand(command, { append }); } catch { /* surfaced by assertions */ }
    }
  }, 10);
  return { commands, append, stop: () => clearInterval(timer) };
}

const dshReply = (command: string) => {
  const name = command.startsWith('ab_') ? command.slice(3, -2) : command;
  return 'DSH_RESULT ' + name + ' ok\nDSH_SNAP ' + name + ' 42\nDSH_EVENT ' + name + ' 1';
};

const dshRow = (driver: string, wave = 'C0', layer = 'T1'): any => {
  const probe = { name: driver, scenario: 'readback-event', a: 'ab_' + driver + '_a', b: 'ab_' + driver + '_b',
    protocol: 'dsh', measure: 'measure ' + driver };
  return { driver, wave, layer, probe, extra: [],
    registration: { source: 'default', requiresExportMacro: true, issues: [], probes: [probe] } };
};

it('collects and judges explicit legacy probes + dsh probes end-to-end; only planned commands are sent', async () => {
  const dmaProbe = { name: 'dma_memcpy', scenario: 'readback-event', a: 'test_dma_memcpy 4096', b: 'test_dma_native 4096',
    protocol: 'legacy', a_readback: 'LEN (\\d+)', b_readback: 'LEN (\\d+)', a_event: 'EVT (\\d+)', b_event: 'EVT (\\d+)',
    ignore_patterns: ['^\\[I\\] .*init$'] };
  const dmaRow = { driver: 'dma', wave: 'C0', layer: 'T1', probe: dmaProbe, extra: [],
    registration: { source: 'logs/ab-plan/dma.md', requiresExportMacro: false, issues: [], probes: [dmaProbe] } };
  const ws = casesWorkspace([dmaRow, dshRow('wri', 'C0')]);
  const hub = attachHub(ws, (command, { append }) => {
    if (command === 'version') append(command, 'version-1');
    else if (command === 'test_dma_memcpy 4096') append(command, '[I] old vendor init\nLEN 4096\nRESULT ok\nEVT 1');
    else if (command === 'test_dma_native 4096') append(command, '[I] native init\nLEN 4096\nRESULT ok\nEVT 1');
    else if (command.startsWith('ab_wri_')) append(command, dshReply(command));
    else append(command, 'unknown command');
  });
  try {
    await runNode(ws, dir + '/collect.mjs', { DSH_BATCH_RECONNECT_MS: '1000', DSH_BATCH_EXCHANGE_TIMEOUT_MS: '3000' });
    expect(hub.commands).toEqual(['version', 'test_dma_memcpy 4096', 'test_dma_native 4096', 'ab_wri_a', 'ab_wri_b']);
    const progress = ws.read(dir + '/progress.json');
    expect(progress.rows.dma.status).toBe('collected');
    expect(progress.rows.wri.status).toBe('collected');
    const dmaResult = progress.rows.dma.scenarios.dma_memcpy;
    expect(dmaResult.status).toBe('collected');
    expect(fs.readFileSync(ws.file(dmaResult.pair.snap_a), 'utf8')).toBe('readback=4096\n');
    expect(fs.readFileSync(ws.file(dmaResult.pair.snap_b), 'utf8')).toBe('readback=4096\n');
    expect(dmaResult.pair).toMatchObject({ protocol: 'legacy', a_cmd: 'test_dma_memcpy 4096', b_cmd: 'test_dma_native 4096' });
    const cases = ws.read('.drvport/evidence/cases.json');
    expect(cases.facts.ab_runs).toHaveLength(2);
    expect(cases.facts.judge_logs).toHaveLength(2);
    expect(cases.artifacts.some((a: string) => a.endsWith('-judge.json'))).toBe(true);
    expect(ws.read('.drvport/bench-lock.json').locks).toEqual({});
    expect(fs.existsSync(ws.file('hub/queue/.verification-plan.lock'))).toBe(false);

    // green-compare re-judges the same logs and publishes L1/L2/L3 PASS for both protocols.
    await runNode(ws, dir + '/compare.mjs');
    const gc = ws.read('.drvport/evidence/green-compare.json').facts;
    expect(gc.equivalence).toHaveLength(2);
    expect(gc.equivalence.every((e: any) => e.l1 === 'PASS' && e.l2 === 'PASS' && e.l3 === 'PASS')).toBe(true);
    expect(fs.existsSync(ws.file(dir + '/retry-dma_memcpy.json'))).toBe(false);
    expect(fs.existsSync(ws.file(dir + '/retry-wri.json'))).toBe(false);
  } finally { hub.stop(); }
}, 30000);

it('survives heartbeat empty/missing, live.log rotation and serialhub restart (new pid) after burn', async () => {
  const ws = casesWorkspace([dshRow('dma'), dshRow('wri')]);
  const status = ws.file('hub/status.txt');
  const live = ws.file('hub/live.log');
  const full = (pid: number) => 'open=1\ncom=COM7\nbaud=115200\npid=' + pid + '\n';
  const hub = attachHub(ws, (command, { append }) => {
    if (command === 'version') {
      fs.unlinkSync(status);
      setTimeout(() => { fs.writeFileSync(status, full(77)); append(command, 'version-1'); }, 70);
    } else if (command === 'ab_dma_a') {
      fs.writeFileSync(status, 'open=0\ncom=COM7\nbaud=115200\npid=77\n');
      setTimeout(() => { fs.writeFileSync(status, full(88)); append(command, dshReply(command)); }, 160);
    } else if (command === 'ab_wri_a') {
      fs.renameSync(live, live + '.old');
      fs.writeFileSync(live, '[hub 00:00:00] >>> ' + command + '\n' + command + '\n' + dshReply(command) + '\naic />');
    } else if (command === 'ab_wri_b') {
      fs.writeFileSync(status, '');
      setTimeout(() => { fs.writeFileSync(status, full(88)); append(command, dshReply(command)); }, 50);
    } else {
      append(command, dshReply(command));
    }
  });
  try {
    await runNode(ws, dir + '/collect.mjs', { DSH_BATCH_RECONNECT_MS: '2500', DSH_BATCH_EXCHANGE_TIMEOUT_MS: '5000' });
    expect(hub.commands).toEqual(['version', 'ab_dma_a', 'ab_dma_b', 'ab_wri_a', 'ab_wri_b']);
    const progress = ws.read(dir + '/progress.json');
    expect(progress.rows.dma.status).toBe('collected');
    expect(progress.rows.wri.status).toBe('collected');
    expect(ws.read('.drvport/evidence/cases.json').facts.ab_runs).toHaveLength(2);
    expect(ws.read('.drvport/bench-lock.json').locks).toEqual({});
    expect(fs.existsSync(ws.file('hub/queue/.verification-plan.lock'))).toBe(false);
  } finally { hub.stop(); }
}, 30000);

it('captures a legacy event that arrives after the shell prompt within post_prompt_ms (RTC alarm callback)', async () => {
  const probe = { name: 'rtc_alarm', scenario: 'readback-event', a: 'test_alarm 5', b: 'test_alarm_native 5',
    protocol: 'legacy',
    a_readback: 'test_alarm_callback\\(\\)\\d+ (Test alarm callback function\\.)',
    b_readback: 'test_alarm_callback\\(\\)\\d+ (Test alarm callback function\\.)',
    a_event: 'Test alarm callback function', b_event: 'Test alarm callback function',
    ignore_patterns: ['^\\[I\\] (?:hal_rtc_init|aic_rtc_native_init).*$'],
    volatile_patterns: ['^aic /> \\[I\\] test_alarm_callback.*$'],
    post_prompt_ms: 500 };
  const row = { driver: 'rtc', wave: 'C1', layer: 'T1', probe, extra: [],
    registration: { source: 'logs/ab-plan/rtc.md', requiresExportMacro: false, issues: [], probes: [probe] } };
  const ws = casesWorkspace([row]);
  const live = ws.file('hub/live.log');
  const hub = attachHub(ws, (command, { append }) => {
    if (command === 'version') append(command, 'version-1');
    else if (command === 'test_alarm 5') {
      append(command, '');
      setTimeout(() => fs.appendFileSync(live, '\naic /> [I] test_alarm_callback()11 Test alarm callback function.\n'), 80);
    } else if (command === 'test_alarm_native 5') {
      append(command, '[I] hal_rtc_init()318 RTC is already inited.\n[I] aic_rtc_native_init()48 ArtInChip RTC loaded');
      setTimeout(() => fs.appendFileSync(live, '\naic /> [I] test_alarm_callback()132 Test alarm callback function.\n'), 80);
    } else append(command, 'unknown command');
  });
  try {
    await runNode(ws, dir + '/collect.mjs', { DSH_BATCH_RECONNECT_MS: '800', DSH_BATCH_EXCHANGE_TIMEOUT_MS: '5000' });
    expect(hub.commands).toEqual(['version', 'test_alarm 5', 'test_alarm_native 5']);
    const progress = ws.read(dir + '/progress.json');
    expect(progress.rows.rtc.status).toBe('collected');
    const result = progress.rows.rtc.scenarios.rtc_alarm;
    expect(result.pair.protocol).toBe('legacy');
    expect(fs.readFileSync(ws.file(result.pair.snap_a), 'utf8')).toBe('readback=Test alarm callback function.\n');
    expect(fs.readFileSync(ws.file(result.pair.snap_b), 'utf8')).toBe('readback=Test alarm callback function.\n');
    expect(fs.readFileSync(ws.file(result.pair.a_log), 'utf8')).toContain('test_alarm_callback()11');
    expect(fs.readFileSync(ws.file(result.pair.b_log), 'utf8')).toContain('test_alarm_callback()132');
    expect(ws.read('.drvport/evidence/cases.json').facts.ab_runs).toHaveLength(1);
    await runNode(ws, dir + '/compare.mjs');
    const gc = ws.read('.drvport/evidence/green-compare.json').facts;
    expect(gc.equivalence[0]).toMatchObject({ l1: 'PASS', l2: 'PASS', l3: 'PASS' });
  } finally { hub.stop(); }
}, 30000);

it('fails clearly on stale heartbeat, oversized echo, command timeout and expired lease without leaking the queue or lock', async () => {
  // stale heartbeat: no command is ever queued
  {
    const ws = casesWorkspace([dshRow('dma')]);
    const past = new Date(Date.now() - 60000);
    fs.utimesSync(ws.file('hub/status.txt'), past, past);
    await expect(runNode(ws, dir + '/collect.mjs', { DSH_BATCH_RECONNECT_MS: '120', DSH_BATCH_EXCHANGE_TIMEOUT_MS: '1500' }))
      .rejects.toThrow(/心跳/);
    expect(fs.readdirSync(ws.file('hub/queue'))).toEqual([]);
    expect(ws.read('.drvport/bench-lock.json').locks).toEqual({});
    expect(fs.existsSync(ws.file('hub/queue/.verification-plan.lock'))).toBe(false);
  }
  // oversized echo: bounded read aborts, command file and claim are cleaned
  {
    const ws = casesWorkspace([dshRow('dma')]);
    const hub = attachHub(ws, (command, { append }) => {
      if (command === 'version') append(command, 'version-1');
      else append(command, 'x'.repeat(6000));
    });
    try {
      await expect(runNode(ws, dir + '/collect.mjs', { DSH_BATCH_RECONNECT_MS: '300', DSH_BATCH_EXCHANGE_TIMEOUT_MS: '1200',
        DSH_BATCH_MAX_ECHO_BYTES: '2048' })).rejects.toThrow(/回显超过/);
      expect(hub.commands).toEqual(['version', 'ab_dma_a']);
      expect(fs.readdirSync(ws.file('hub/queue'))).toEqual([]);
      expect(ws.read('.drvport/bench-lock.json').locks).toEqual({});
      expect(fs.existsSync(ws.file('hub/queue/.verification-plan.lock'))).toBe(false);
    } finally { hub.stop(); }
  }
  // command timeout: hub consumes the command but never replies
  {
    const ws = casesWorkspace([dshRow('dma')]);
    const hub = attachHub(ws, () => { /* swallow */ });
    try {
      await expect(runNode(ws, dir + '/collect.mjs', { DSH_BATCH_RECONNECT_MS: '300', DSH_BATCH_EXCHANGE_TIMEOUT_MS: '250' }))
        .rejects.toThrow(/超时/);
      expect(hub.commands).toEqual(['version']);
      expect(fs.readdirSync(ws.file('hub/queue'))).toEqual([]);
      expect(ws.read('.drvport/bench-lock.json').locks).toEqual({});
    } finally { hub.stop(); }
  }
  // already-expired lease: rejected before any queue write
  {
    const expiredLock = [
      'import fs from "node:fs";',
      'const now = Date.now();',
      'const port = "COM7";',
      'const lock = { token: "token", port, holder: "batch-R1", acquired_at: new Date(now - 2000).toISOString(), expires_at: new Date(now - 1000).toISOString() };',
      'if (process.argv[2] === "acquire") { fs.mkdirSync(".drvport", { recursive: true }); fs.writeFileSync(".drvport/bench-lock.json", JSON.stringify({ schema: "hm2b.bench-lock/v1", locks: { [port]: lock } })); console.log(JSON.stringify(lock)); }',
      'else if (process.argv[2] === "release") { fs.writeFileSync(".drvport/bench-lock.json", JSON.stringify({ schema: "hm2b.bench-lock/v1", locks: {} })); console.log(JSON.stringify({ released: true })); }',
      'else { console.log(JSON.stringify(lock)); }',
    ].join('\n');
    const ws = casesWorkspace([dshRow('dma')], { benchLock: expiredLock });
    await expect(runNode(ws, dir + '/collect.mjs', { DSH_BATCH_RECONNECT_MS: '200', DSH_BATCH_EXCHANGE_TIMEOUT_MS: '800' }))
      .rejects.toThrow(/租约已过期/);
    expect(fs.readdirSync(ws.file('hub/queue'))).toEqual([]);
    expect(ws.read('.drvport/bench-lock.json').locks).toEqual({});
  }
});

it('serial refuses undeclared/metachar commands and never releases another holder\'s lock', async () => {
  const ws = makeWorkspace();
  ws.write('.drvport/checks/bench-lock.mjs', DEFAULT_BENCH_LOCK);
  ws.write('hub/live.log', '');
  ws.write('hub/status.txt', 'open=1\ncom=COM7\nbaud=115200\npid=77\n');
  fs.mkdirSync(ws.file('hub/queue'), { recursive: true });
  ws.write(dir + '/whitelist.mjs', [
    'import fs from "node:fs";',
    'import { withBoard } from ' + JSON.stringify(pathToFileURL(path.join(ASSETS, 'serial.mjs')).href) + ';',
    'const ctx = { id: "R1", ensureActive() {} };',
    'const serial = { port: "COM7", baud: 115200 };',
    'const burn = { serial_port: "COM7" };',
    'const out = [];',
    'try {',
    '  await withBoard(ctx, serial, burn, async (exclusive) => {',
    '    await exclusive(async (exchange) => {',
    '      try { await exchange("ab_dma_a", "logs/hm2b/R1/driver-batch/w1.log"); } catch (e) { out.push("undeclared:" + e.message); }',
    '      try { await exchange("version; reboot", "logs/hm2b/R1/driver-batch/w2.log"); } catch (e) { out.push("invalid:" + e.message); }',
    '    });',
    '  }, { allowed: ["version"], reconnectMs: 300, exchangeTimeoutMs: 800 });',
    '  out.push("done");',
    '} catch (e) { out.push("outer:" + e.message); }',
    'console.log("RESULT " + JSON.stringify(out));',
    'try {',
    '  await withBoard({ id: "R1", ensureActive() {} }, serial, { serial_port: "COM7" }, async () => { out.push("should-not-run"); },',
    '    { allowed: ["version; reboot"], reconnectMs: 200 });',
    '  out.push("no-error");',
    '} catch (e) { out.push("whitelist:" + e.message); }',
    'console.log("FINAL " + JSON.stringify(out));',
  ].join('\n'));
  const result = await runNode(ws, dir + '/whitelist.mjs');
  const finalLine = result.stdout.trim().split(/\r?\n/).filter((l: string) => l.startsWith('FINAL ')).at(-1) ?? '';
  const final = JSON.parse(finalLine.slice('FINAL '.length));
  expect(final.join('\n')).toMatch(/undeclared:命令未在计划中声明/);
  expect(final.join('\n')).toMatch(/invalid:非法测量命令/);
  expect(final.join('\n')).toMatch(/whitelist:计划命令白名单含非法命令/);
  expect(final).not.toContain('should-not-run');
  expect(final).not.toContain('no-error');
  expect(fs.readdirSync(ws.file('hub/queue'))).toEqual([]);
  expect(ws.read('.drvport/bench-lock.json').locks).toEqual({});

  // A lock stolen by another holder: the task error is preserved, and the
  // other holder's lock is never released with our stale token.
  ws.write(dir + '/stolen.mjs', [
    'import fs from "node:fs";',
    'import { withBoard } from ' + JSON.stringify(pathToFileURL(path.join(ASSETS, 'serial.mjs')).href) + ';',
    'const ctx = { id: "R1", ensureActive() {} };',
    'try {',
    '  await withBoard(ctx, { port: "COM7", baud: 115200 }, { serial_port: "COM7" }, async () => {',
    '    fs.writeFileSync(".drvport/bench-lock.json", JSON.stringify({ schema: "hm2b.bench-lock/v1", locks: { COM7: { token: "other-holder", port: "COM7", expires_at: new Date(Date.now() + 60000).toISOString() } } }));',
    '    throw new Error("task boom");',
    '  }, { allowed: ["version"], reconnectMs: 200 });',
    '  console.log("RESULT no-error");',
    '} catch (e) { console.log("RESULT " + e.message); }',
  ].join('\n'));
  const stolen = await runNode(ws, dir + '/stolen.mjs');
  expect(stolen.stdout).toContain('RESULT task boom');
  expect(ws.read('.drvport/bench-lock.json').locks.COM7.token).toBe('other-holder');
});

it('cleans up queue, claim and lock on SIGINT/SIGTERM/AbortSignal', async () => {
  const ws = makeWorkspace();
  ws.write('.drvport/checks/bench-lock.mjs', DEFAULT_BENCH_LOCK);
  ws.write('hub/live.log', '');
  ws.write('hub/status.txt', 'open=1\ncom=COM7\nbaud=115200\npid=77\n');
  fs.mkdirSync(ws.file('hub/queue'), { recursive: true });
  ws.write(dir + '/abort.mjs', [
    'import { withBoard } from ' + JSON.stringify(pathToFileURL(path.join(ASSETS, 'serial.mjs')).href) + ';',
    'const mode = process.argv[2];',
    'const controller = new AbortController();',
    'const ctx = { id: "R1", ensureActive() {}, signal: mode === "abort" ? controller.signal : undefined };',
    'setTimeout(() => { if (mode === "abort") controller.abort(); else process.emit(mode, mode); }, 250);',
    'try {',
    '  await withBoard(ctx, { port: "COM7", baud: 115200 }, { serial_port: "COM7" }, async (exclusive) => {',
    '    await exclusive(async (exchange) => { await exchange("version", "logs/hm2b/R1/driver-batch/abort-" + mode + ".log"); });',
    '  }, { allowed: ["version"], reconnectMs: 500, exchangeTimeoutMs: 5000 });',
    '  console.log("RESULT no-error");',
    '} catch (e) { console.log("RESULT " + e.message); }',
  ].join('\n'));
  for (const mode of ['SIGINT', 'SIGTERM', 'abort']) {
    const hub = attachHub(ws, () => { /* swallow, never reply */ });
    try {
      const result = await runNode(ws, dir + '/abort.mjs', { DSH_BATCH_RECONNECT_MS: '500' }, [mode]);
      expect(result.stdout, mode).toContain('RESULT 已停止串口执行');
      expect(fs.existsSync(ws.file('hub/queue/.verification-plan.lock')), mode).toBe(false);
      expect(fs.readdirSync(ws.file('hub/queue')).filter((n: string) => n.endsWith('.cmd')), mode).toEqual([]);
      expect(ws.read('.drvport/bench-lock.json').locks, mode).toEqual({});
    } finally { hub.stop(); }
  }
});

it('runs the frozen specialized/XTS plan after pairs while keeping the same bench lock', async () => {
  const hash = createHash('sha256').update('img').digest('hex');
  const runner = [
    'import fs from "node:fs";',
    'const args = process.argv.slice(2);',
    'if (args.includes("--dry-run")) { console.log(JSON.stringify(' + JSON.stringify({ image_sha256: hash, verification_plan_sha256: 'frozen',
      specialized: [{ id: 'spec-1' }], xts_level1: [] }) + ')); }',
    'else if (args.includes("--execute")) {',
    '  const token = args[args.indexOf("--lock-token") + 1];',
    '  const lock = JSON.parse(fs.readFileSync(".drvport/bench-lock.json", "utf8")).locks.COM7;',
    '  if (!lock || lock.token !== token || Date.parse(lock.expires_at) <= Date.now()) { console.error("bad lock token"); process.exit(1); }',
    '  console.log(JSON.stringify({ status: "COMPLETE", run_id: "R1", facts: { image_sha256: ' + JSON.stringify(hash) +
      ', specialized: [{ id: "spec-1", verdict: "PASS" }], xts_level1: [] } }));',
    '}',
  ].join('\n');
  const ws = casesWorkspace([dshRow('dma')], { runner });
  const hub = attachHub(ws, (command, { append }) => append(command, command === 'version' ? 'version-1' : dshReply(command)));
  try {
    await runNode(ws, dir + '/collect.mjs', { DSH_BATCH_RECONNECT_MS: '500', DSH_BATCH_EXCHANGE_TIMEOUT_MS: '3000' });
    expect(hub.commands).toEqual(['version', 'ab_dma_a', 'ab_dma_b']);
    const cases = ws.read('.drvport/evidence/cases.json').facts;
    expect(cases.specialized).toHaveLength(1);
    expect(cases.xts_level1).toEqual([]);
    expect(ws.read('.drvport/bench-lock.json').locks).toEqual({});
  } finally { hub.stop(); }
}, 30000);

it('hardware blocker classification drives collect: display/dce/spinor requeued, spi isolated and never sent', async () => {
  const blocked = [
    { driver: 'display', reason: 'display 仅完成部分 DE/UI，FB/panel 残余改写未完成，需重写', evidence: 'logs/diag/display.md' },
    { driver: 'dce', reason: 'DCE 目录只有占位源码，待实现', evidence: 'logs/diag/dce.md' },
    { driver: 'spinor', reason: 'spinor 驱动需重写', evidence: 'logs/diag/spinor.md' },
    { driver: 'spi', reason: '该板缺少 SPI NOR 硬件', evidence: 'logs/diag/spi.md' },
    // Even an explicit hardware kind cannot excuse a coverage gap.
    { driver: 'wri', kind: 'hardware_missing', reason: '该板缺少 SPI NOR 硬件，coverage gap', evidence: 'logs/diag/wri.md' },
  ];
  const rows = [dshRow('display', 'C3'), dshRow('dce', 'C0'), dshRow('spinor', 'C1'), dshRow('spi', 'C3'),
    dshRow('dma', 'C0'), dshRow('wri', 'C0')];
  const ws = casesWorkspace(rows, { blocked });
  for (const pathName of ['display', 'dce', 'spinor', 'spi', 'wri']) ws.write('logs/diag/' + pathName + '.md', 'diagnose ' + pathName);
  const hub = attachHub(ws, (command, { append }) => {
    if (command === 'version') append(command, 'version-1');
    else append(command, dshReply(command));
  });
  try {
    await runNode(ws, dir + '/collect.mjs', { DSH_BATCH_RECONNECT_MS: '500', DSH_BATCH_EXCHANGE_TIMEOUT_MS: '3000' });
    expect(hub.commands).toEqual(['version', 'ab_display_a', 'ab_display_b', 'ab_dce_a', 'ab_dce_b',
      'ab_spinor_a', 'ab_spinor_b', 'ab_dma_a', 'ab_dma_b', 'ab_wri_a', 'ab_wri_b']);
    expect(hub.commands.some(c => c.startsWith('ab_spi_'))).toBe(false);
    const progress = ws.read(dir + '/progress.json');
    for (const n of ['display', 'dce', 'spinor', 'dma', 'wri']) expect(progress.rows[n].status, n).toBe('collected');
    expect(progress.rows.spi.status).toBe('blocked');
    expect(progress.rows.spi.blocker.reason).toBe('该板缺少 SPI NOR 硬件');
    const cases = ws.read('.drvport/evidence/cases.json').facts;
    expect(cases.ab_runs).toHaveLength(5);
    expect(cases.scenario_gaps.map((g: any) => g.driver)).toEqual(['spi']);
  } finally { hub.stop(); }
}, 30000);

it('collect refuses to publish cases when an explicit registration still has audit issues (even with clean migration)', async () => {
  const row = dshRow('dma');
  row.registration = { source: 'logs/ab-plan/dma.md', requiresExportMacro: false,
    issues: ['probe_audit: dma 两侧回调只调用相同 API：rt_device_read'], probes: [row.probe] };
  const ws = casesWorkspace([row]);
  const hub = attachHub(ws, (command, { append }) => append(command, command === 'version' ? 'version-1' : dshReply(command)));
  try {
    await expect(runNode(ws, dir + '/collect.mjs', { DSH_BATCH_RECONNECT_MS: '500', DSH_BATCH_EXCHANGE_TIMEOUT_MS: '3000' }))
      .rejects.toThrow(/仍需处理 dma .*probe_audit/);
    expect(fs.existsSync(ws.file('.drvport/evidence/cases.json'))).toBe(false);
    expect(ws.read(dir + '/progress.json').rows.dma.issues.join('\n')).toMatch(/probe_audit/);
    expect(ws.read('.drvport/bench-lock.json').locks).toEqual({});
  } finally { hub.stop(); }
}, 30000);

it('closeout re-validates hardware blockers: a software gap can never become a hardware SKIP', async () => {
  const verify = await asset('verify.mjs');
  const make = (progressBlocked: any) => {
    const ws = makeWorkspace();
    const evidence = (step: string, facts: unknown) => ws.write('.drvport/evidence/' + step + '.json',
      { step, run_id: 'R1', platform: 'd21x', facts });
    evidence('build', {});
    evidence('green-compare', { all_pass: true, evaluated: 0, equivalence: [] });
    ws.write('.hm2b/runs/R1/platform.json', { evidence: { nativeSurvey: { masterData: {
      dma: { verify: 'T1' }, spi: { verify: 'T1' } } } } });
    ws.write(dir + '/plan.json', { rows: [{ driver: 'dma', layer: 'T1' }, { driver: 'spi', layer: 'T1' }] });
    ws.write(dir + '/cases/migration.json', [
      { driver: 'dma', issues: [], purity: { verdict: 'PASS', nm_output: 'dma.nm' } },
      { driver: 'spi', issues: [], purity: { verdict: 'PASS', nm_output: 'spi.nm' } },
    ]);
    ws.write(dir + '/progress.json', { key: 'k', version_log: 'v.log', rows: {
      dma: { status: 'collected', issues: [] }, spi: progressBlocked } });
    return ws;
  };
  const ctx = { id: 'R1', dir, step: 'closeout', ensureActive() {} };
  // Old lenient progress data with a software-incomplete reason is not a hardware SKIP.
  const software = make({ status: 'blocked', reason: 'spinor 驱动需重写', evidence: 'logs/diag.md' });
  software.write('logs/diag.md', 'diag');
  process.chdir(software.root);
  try {
    expect(() => verify.closeout(ctx, software.read(dir + '/plan.json'))).toThrow(/不是可回查的硬件限制/);
    expect(fs.existsSync(software.file('.drvport/native-final-state.json'))).toBe(false);
  } finally { process.chdir(ORIGINAL_CWD); }
  // A real evidence-backed hardware blocker (spi) remains a recorded SKIP.
  const hardware = make({ status: 'blocked', reason: '该板缺少 SPI NOR 硬件', evidence: 'logs/diag.md',
    blocker: { driver: 'spi', kind: 'board_variant', reason: '该板缺少 SPI NOR 硬件', evidence: 'logs/diag.md' } });
  hardware.write('logs/diag.md', 'the board lacks SPI NOR');
  process.chdir(hardware.root);
  try {
    verify.closeout(ctx, hardware.read(dir + '/plan.json'));
  } finally { process.chdir(ORIGINAL_CWD); }
  const out = hardware.read('.drvport/native-final-state.json');
  expect(out.drivers).toHaveLength(2);
  expect(out.drivers.find((d: any) => d.driver === 'spi')).toMatchObject({
    verdict: 'SKIP', kind: 'board_variant', status_basis: 'env_limited_recorded', evidence: ['logs/diag.md'] });
  expect(out.drivers.find((d: any) => d.driver === 'dma').verdict).toBe('PASS');
  hardware.write('.drvport/evidence/driver-port.json', {
    step: 'driver-port', run_id: 'R1', platform: 'd21x', facts: { blocked_drivers: [] },
  });
  process.chdir(hardware.root);
  try {
    expect(() => verify.closeout(ctx, hardware.read(dir + '/plan.json'))).toThrow(/板测限制与本轮迁移记录不符/);
  } finally { process.chdir(ORIGINAL_CWD); }
});
