import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { afterEach, expect, it } from 'vitest';
import { runDriverBatch } from '../src/drvport/driver-batch.js';

const execFileAsync = promisify(execFile);
const dir = 'logs/hm2b/R1/driver-batch';
const T1_T2_T3: Array<[string, string, string]> = [
  ['dma', 'C0', 'T1'], ['ve', 'C0', 'T1'], ['wri', 'C0', 'T1'],
  ['adcim', 'C0', 'T2'], ['dce', 'C0', 'T2'], ['efuse', 'C0', 'T2'], ['spienc', 'C0', 'T2'], ['syscfg', 'C0', 'T2'],
  ['cap', 'C1', 'T1'], ['psadc', 'C1', 'T1'], ['rtc', 'C1', 'T1'], ['tsen', 'C1', 'T1'],
  ['dvp', 'C1', 'T2'], ['gpio', 'C1', 'T2'], ['hrtimer', 'C1', 'T2'], ['mac', 'C1', 'T2'], ['qep', 'C1', 'T2'],
  ['spinor', 'C1', 'T3'],
  ['audio', 'C2', 'T1'], ['ge', 'C2', 'T1'], ['i2c', 'C2', 'T1'], ['i2s', 'C2', 'T1'], ['mtop', 'C2', 'T1'],
  ['pwm', 'C2', 'T1'], ['sdmc', 'C2', 'T1'], ['wdt', 'C2', 'T1'],
  ['can', 'C2', 'T2'], ['ce', 'C2', 'T2'], ['cir', 'C2', 'T2'], ['epwm', 'C2', 'T2'], ['gpai', 'C2', 'T2'], ['rtp', 'C2', 'T2'],
  ['display', 'C3', 'T1'], ['uart', 'C3', 'T1'], ['pm', 'C3', 'T2'],
  ['qspi', 'C3', 'T3'], ['spi', 'C3', 'T3'], ['spinand', 'C3', 'T3'],
];
const LAYER = Object.fromEntries(T1_T2_T3.map(([driver, , layer]) => [driver, layer]));

const ENV_KEYS = ['DSH_SCONS', 'DSH_NM', 'DSH_STRINGS', 'DSH_BATCH_MAX_ATTEMPTS'] as const;
const savedEnv: Record<string, string | undefined> = {};
for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
const workspaces: string[] = [];

afterEach(() => {
  for (const root of workspaces.splice(0)) {
    try { fs.rmSync(root, { recursive: true, force: true }); } catch { /* ignore */ }
  }
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
});

// ---- mock authored C sources that pass the static probe audit -----------------
function callbacks(name: string): string[] {
  const test = 'native';
  return [
    '#include "aic_drv_dsh_ab_native.h"',
    'static int g_' + test + '_' + name + '_orig;',
    'static int g_' + test + '_' + name + '_new;',
    'int probe_original(struct dsh_sample *out) {',
    '  int v = read_' + test + '_' + name + '_orig_reg();',
    '  g_' + test + '_' + name + '_orig = v;',
    '  out->readback = (unsigned int)v;',
    '  out->events = g_' + test + '_' + name + '_orig;',
    '  return 0;',
    '}',
    'int probe_native(struct dsh_sample *out) {',
    '  int w = read_' + test + '_' + name + '_new_reg();',
    '  g_' + test + '_' + name + '_new = w;',
    '  out->readback = (unsigned int)w;',
    '  out->events = g_' + test + '_' + name + '_new;',
    '  return 0;',
    '}',
  ];
}
function t1Test(name: string, withMacro = true): string {
  const lines = callbacks(name);
  if (withMacro) lines.push('DSH_AB_EXPORT(' + name + ', probe_original, probe_native);');
  return lines.join('\n') + '\n';
}
function testSource(name: string): string {
  if (LAYER[name] === 'T1') return t1Test(name);
  return '#include "aic_drv_dsh_ab_native.h"\nint test_' + name + '_run(void) { return 0; }\n';
}
function nativeSource(name: string): string {
  return '#include "aic_drv_dsh_ab_native.h"\nint drv_' + name + '_native_init(void) { return 1; }\n';
}
function vendorSource(name: string): string {
  return '/* vendor ' + name + ' */\n#include "aic_drv_dsh_ab_native.h"\nint drv_' + name + '_init(void) { return 0; }\n';
}

const TOOL_STUBS: Record<string, string> = {
  'native-purity': [
    'export function checkPurity(raw, opts = {}) {',
    '  const syms = String(raw || "").split(/\\r?\\n/).map(l => /^\\s*U\\s+(\\w+)/.exec(l)?.[1]).filter(Boolean);',
    '  const exempt = new Set(opts.exempt ?? []);',
    '  const polluted = syms.filter(s => !exempt.has(s));',
    '  return { polluted: polluted.length > 0, rtSymbols: polluted, exempted_rt_symbols: syms.filter(s => exempt.has(s)) };',
    '}',
  ].join('\n'),
  'tools-lib': [
    'export function extractHalCalls(src) { return [...String(src || "").matchAll(/hal_(\\w+)\\(/g)].map(m => m[1]); }',
  ].join('\n'),
  'hal-seq-diff': [
    'export function compareSeqs(a, b) {',
    '  const same = JSON.stringify(a) === JSON.stringify(b);',
    '  return { same, verdict: same ? "PASS" : "FAIL", detail: { a, b } };',
    '}',
    'export function judgeFuncSet(a, b) { return { same: true, verdict: "PASS" }; }',
  ].join('\n'),
  'native-static-check': [
    'import fs from "node:fs";',
    'export function checkNativeSources({ files, policy }) {',
    '  const errors = [];',
    '  for (const file of files || []) {',
    '    try { if (fs.readFileSync(file, "utf8").includes("STATIC_BAD")) errors.push(file + ": STATIC_BAD"); } catch {}',
    '  }',
    '  return { errors, files: [...(files || [])], policy: policy ?? null };',
    '}',
  ].join('\n'),
};

const FAKE_SCONS = [
  'import fs from "node:fs";',
  'import path from "node:path";',
  'const sdk = process.cwd();',
  'const args = process.argv.slice(2).filter(a => a !== "-j4" && !a.startsWith("-j"));',
  'for (const rel of args) {',
  '  const norm = rel.replace(/\\\\/g, "/");',
  '  const src = norm.replace(/^output\\/[^/]+\\//, "").replace(/\\.o$/, ".c");',
  '  const out = path.join(sdk, rel);',
  '  let content = "";',
  '  try { content = fs.readFileSync(path.join(sdk, src), "utf8"); } catch {}',
  '  if (content.includes("COMPILE_ERROR")) { process.stderr.write("synthetic compile error for " + src + "\\n"); process.exit(1); }',
  '  if (fs.existsSync(out) && !content.includes("FORCE_REBUILD")) {',
  '    let existing = "";',
  '    try { existing = fs.readFileSync(out, "utf8"); } catch {}',
  '    if (existing === content + "\\n/* compiled-ok */\\n") continue;',
  '  }',
  '  fs.mkdirSync(path.dirname(out), { recursive: true });',
  '  fs.writeFileSync(out, content + "\\n/* compiled-ok */\\n");',
  '}',
].join('\n');

const FAKE_NM = [
  'import fs from "node:fs";',
  'const args = process.argv.slice(2);',
  'const undef = args[0] === "-u";',
  'const file = undef ? args[1] : args[0];',
  'let content = "";',
  'try { content = fs.readFileSync(file, "latin1"); } catch { process.exit(1); }',
  'if (undef) { if (content.includes("POLLUTE_RT")) console.log("                 U rt_device_find"); process.exit(0); }',
  'const m = /SYMS:([^\\n]+)/.exec(content);',
  'if (m) for (const s of m[1].split(",").map(x => x.trim()).filter(Boolean)) console.log("00000000 T __fsym_" + s);',
].join('\n');

const FAKE_STRINGS = [
  'import fs from "node:fs";',
  'const file = process.argv[2];',
  'let content = "";',
  'try { content = fs.readFileSync(file, "latin1"); } catch {}',
  'const symbols = /SYMS:([^\\n]+)/.exec(content)?.[1] ?? "";',
  'for (const name of symbols.split(",").filter(Boolean)) console.log(name);',
].join('\n');

interface ExecResult { code: number; stdout: string; stderr: string; }

interface Ws {
  root: string;
  target: { mode: 'local'; linuxWorkdir: string; hostWorkspaceDir: string; source: 'local' };
  file: (p: string) => string;
  write: (p: string, data: unknown) => void;
  read: (p: string) => any;
  readText: (p: string) => string;
  exists: (p: string) => boolean;
  remove: (p: string) => void;
  evidence: (step: string, facts: unknown) => void;
  state: (current: string, targetDrivers?: string[]) => void;
  elf: (symbols: string[]) => Buffer;
  run: (options?: { reviewStep?: string; prepareStep?: 'driver-port' | 'build' }) => Promise<string | null>;
  main: (args: string[]) => Promise<ExecResult>;
  ledger: () => any;
  snapshot: () => Record<string, string>;
}

function nextOf(text: string | null | undefined): any {
  const lines = String(text ?? '').split(/\r?\n/).filter(line => line.startsWith('[DSH_NEXT] '));
  expect(lines.length).toBeGreaterThan(0);
  expect(lines.length, 'only one [DSH_NEXT] line on main stdout: ' + String(text)).toBe(1);
  return JSON.parse(lines[0].slice('[DSH_NEXT] '.length));
}

function lastNextOf(text: string | null | undefined): any {
  const lines = String(text ?? '').split(/\r?\n/).filter(line => line.startsWith('[DSH_NEXT] '));
  expect(lines.length).toBeGreaterThan(0);
  return JSON.parse(lines[lines.length - 1].slice('[DSH_NEXT] '.length));
}

function sha256File(file: string): string {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function walk(root: string, prefix = ''): Record<string, string> {
  const out: Record<string, string> = {};
  for (const entry of fs.readdirSync(path.join(root, prefix), { withFileTypes: true })) {
    const rel = prefix ? prefix + '/' + entry.name : entry.name;
    if (entry.isDirectory()) Object.assign(out, walk(root, rel));
    else if (entry.isFile()) out[rel] = sha256File(path.join(root, rel));
  }
  return out;
}

function workspace(options: {
  drivers?: string[];
  sdkRoot?: string;
  staleDrvDir?: string;
  fetchRepo?: string;
  state?: string;
} = {}): Ws {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-loop-'));
  workspaces.push(root);
  const target = { mode: 'local' as const, linuxWorkdir: root, hostWorkspaceDir: root, source: 'local' as const };
  const file = (p: string) => path.join(root, p);
  const write = (p: string, data: unknown) => {
    fs.mkdirSync(path.dirname(file(p)), { recursive: true });
    fs.writeFileSync(file(p), Buffer.isBuffer(data) ? data : typeof data === 'string' ? data : JSON.stringify(data));
  };
  const read = (p: string) => JSON.parse(fs.readFileSync(file(p), 'utf8'));
  const readText = (p: string) => fs.readFileSync(file(p), 'utf8');
  const exists = (p: string) => fs.existsSync(file(p));
  const remove = (p: string) => fs.rmSync(file(p), { recursive: true, force: true });
  const evidence = (step: string, facts: unknown) => write('.drvport/evidence/' + step + '.json', {
    schema: 'hm2b.evidence/v2', platform: 'd21x', step, run_id: 'R1', recorded_at: '2026-12-24T00:00:00Z', status: 'pass', artifacts: [], facts,
  });
  const state = (current: string, targetDrivers?: string[]) => write('.hm2b/runs/R1/state.json', {
    run_id: 'R1', session_id: 's1', platform: 'd21x', status: 'running', current_step_id: current, target_drivers: targetDrivers,
    steps: ['build', 'serial', 'burn'].map(id => ({ id, status: 'completed' })),
  });
  const sdkRoot = options.sdkRoot ?? 'sdk';
  const sdk = (rel: string) => sdkRoot + '/' + rel;
  const drivers = T1_T2_T3.map(([driver, wave, layer]) => ({ driver, verify: layer, class: wave }));

  state(options.state ?? 'driver-port', options.drivers);
  write('.hm2b/latest.json', { runs: { s1: { active_run_id: 'R1' } } });
  write('.hm2b/runs/R1/platform.json', {
    evidence: {
      nativeSurvey: { masterData: Object.fromEntries(T1_T2_T3.map(([driver, wave, layer]) => [driver, { class: wave, verify: layer }])) },
      nativeStaticCheck: { required: true },
      nativePort: { purityExemptions: ['rt_kprintf'] },
    },
  });
  write('.drvport/native-inventory.json', {
    schema: 'drvport.native-inventory/v1', drv_dir: options.staleDrvDir ?? (sdkRoot + '/bsp/artinchip/drv'), drivers,
  });
  if (options.fetchRepo) {
    write('.drvport/evidence/fetch.json', { schema: 'hm2b.evidence/v2', platform: 'd21x', step: 'fetch', run_id: 'R0', facts: { repo_dir: options.fetchRepo } });
  }
  write('.drvport/native-rewrite-plans.json', drivers.map(({ driver }) => ({
    driver,
    outputs: ['bsp/artinchip/drv/' + driver + '/drv_' + driver + '_native.c', 'bsp/examples/test-' + driver + '/test_' + driver + '_native.c'],
    action_plan: '按映射实现 ' + driver + ' 的原生路径与测量回调',
  })));
  for (const name of Object.keys(TOOL_STUBS)) write('.drvport/platforms/d21x/tools/' + name + '.mjs', TOOL_STUBS[name]);
  write('tools/fake-scons.mjs', FAKE_SCONS);
  write('tools/fake-nm.mjs', FAKE_NM);
  write('tools/fake-strings.mjs', FAKE_STRINGS);
  process.env.DSH_SCONS = file('tools/fake-scons.mjs');
  process.env.DSH_NM = file('tools/fake-nm.mjs');
  process.env.DSH_STRINGS = file('tools/fake-strings.mjs');

  for (const [name, wave] of T1_T2_T3.map(([d, w]) => [d, w] as [string, string])) {
    write(sdk('bsp/artinchip/drv/' + name + '/drv_' + name + '.c'), vendorSource(name));
    if (wave !== 'C0') write(sdk('bsp/artinchip/drv/' + name + '/drv_' + name + '_native.c'), nativeSource(name));
    write(sdk('bsp/examples/test-' + name + '/test_' + name + '_native.c'), testSource(name));
  }
  write(sdk('.config'), 'CONFIG_PRJ_DEFCONFIG_FILENAME="d21x_native_defconfig"\n');

  const elf = (symbols: string[]) => {
    const header = Buffer.alloc(64, 0);
    header.writeUInt32BE(0x7f454c46, 0);
    header.writeUInt16LE(2, 16);
    return Buffer.concat([header, Buffer.from('SYMS:' + symbols.join(',') + '\n')]);
  };
  let pending: Promise<unknown> = Promise.resolve();
  const run = async (runOptions?: { reviewStep?: string; prepareStep?: 'driver-port' | 'build' }) => {
    pending = pending.then(async () => runDriverBatch(target, 's1', undefined, runOptions));
    return pending as Promise<string | null>;
  };
  const main = async (args: string[]): Promise<ExecResult> => {
    try {
      const result = await execFileAsync(process.execPath, [dir + '/main.mjs', ...args], { cwd: root, maxBuffer: 32 * 1024 * 1024, env: { ...process.env } });
      return { code: 0, stdout: String(result.stdout), stderr: String(result.stderr) };
    } catch (error: any) {
      return { code: typeof error?.code === 'number' ? error.code : 1, stdout: String(error?.stdout ?? ''), stderr: String(error?.stderr ?? '') };
    }
  };
  return {
    root, target, file, write, read, readText, exists, remove, evidence, state, elf, run, main,
    ledger: () => read(dir + '/ledger.json'),
    snapshot: () => walk(root),
  };
}

const OBJ = (name: string, file = 'drv_' + name + '.o') => 'sdk/output/d21x_native/bsp/artinchip/drv/' + name + '/' + file;

it('installs and audits four SDK-specific probes before compiling and preserves authored callbacks', async () => {
  const names = ['wri', 've', 'i2s', 'sdmc'];
  const ws = workspace({ drivers: names });
  const config = ['PRJ_CHIP="d21x"', 'AIC_USING_VE=y', 'LPKG_MPP=y', 'AIC_USING_I2S0=y',
    'AIC_SDMC1_IS_SDIO=y', 'AIC_USING_SDMC1=y', 'AIC_WLAN_AIC8800D40L=y',
    ...names.map(n => 'AIC_' + n.toUpperCase() + '_DRV=y')];
  ws.write('sdk/.config', ws.readText('sdk/.config') + config.map(s => 'CONFIG_' + s + '\n').join(''));
  const plans = ws.read('.drvport/native-rewrite-plans.json');
  const test = (n: string) => 'sdk/bsp/examples/test-' + n + '/test_' + n + '_native.c';
  const art = 'bsp/artinchip/';
  for (const n of names) {
    const header = art + 'include/drv/aic_drv_' + n + '_native.h';
    plans.find((p: any) => p.driver === n).outputs.push(header);
    ws.write('sdk/' + header, fs.readFileSync(path.resolve('assets/driver-batch/port-' + n + '.h'), 'utf8'));
    ws.remove(test(n));
  }
  ws.write('.drvport/native-rewrite-plans.json', plans);
  ws.write('sdk/bsp/artinchip/drv/wri/drv_wri.c', 'INIT_ENV_EXPORT(drv_wri_init);');
  ws.write('sdk/bsp/artinchip/include/hal/hal_wri.h', 'int aic_wr_type_get(void);');
  ws.write('sdk/packages/artinchip/mpp/ve/common/ve.c', 'int g_ve_ref;');
  ws.write('sdk/packages/artinchip/mpp/ve/decoder/jpeg/jpeg_hal.c', 've_wait(&status);');
  ws.write('sdk/packages/artinchip/mpp/ve/decoder/jpeg/mjpeg_decoder.c', 'create_jpeg_decoder();');
  ws.write('sdk/bsp/artinchip/drv/sdmc/drv_sdmc.c', 'struct aic_sdmc { struct rt_mmcsd_host *rthost; };\n' +
    'aicos_request_irq(host->irq, aic_sdmc_irq, 0, NULL, host);');
  ws.write('sdk/bsp/artinchip/sys/d21x/aic_drv_irq.c', 'g_irqvector[irq_num] = irq_handler; g_irqdata[irq_num] = data;');
  const i2s = 'g_aic_i2s_native_inited aic_i2s_native_callback aic_i2s_native_check_index struct aic_i2s_native_sound ' +
    'snd_dev[0] tx_complete_cb rx_done_cb replay_queue_len callback_arg aic_i2s_native_loop_acquire(';
  ws.write('sdk/bsp/artinchip/drv/i2s/drv_i2s_native.c', i2s);
  ws.write('sdk/bsp/artinchip/drv/sdmc/drv_sdmc_native.c', 'SDMC_INT_CMD_DONE aic_sdmc_native_cmd52_done_count(');
  ws.write(test('wri'), '#include "aic_drv_dsh_ab_native.h"\n/* WRI A/B read-only latch check */\n' +
    'int wri_flag_event_count(void){return readl(WRI_RST_FLAG);}\nDSH_AB_EXPORT(wri, probe_original, probe_native);\n/* keep CLI */\n');
  await ws.run({ reviewStep: 'driver-port' });
  expect(ws.exists(test('ve'))).toBe(false);
  expect(ws.readText(test('wri'))).toContain('wri_flag_event_count');
  await ws.run();
  for (const n of names) {
    expect(ws.ledger().drivers[n].issues, n).toEqual([]);
    expect(ws.ledger().drivers[n].status).toBe('verified');
    expect(ws.readText(test(n))).toContain('DSH_AB_EXPORT(' + n + ',');
  }
  expect(ws.readText(test('wri'))).toContain('INIT_PREV_EXPORT(dsh_wri_capture_boot)');
  expect(ws.readText(test('wri'))).toContain('/* keep CLI */');
  expect(ws.readText(test('ve'))).toContain('dsh_native_decode_frame(decoder)');
  expect(ws.readText(test('i2s'))).toContain('aic_i2s_native_rx_done_count(0)');
  expect(ws.readText(test('sdmc'))).toContain('host->ops->request(host, &req)');
  expect(ws.readText(test('sdmc'))).toContain('aic_sdmc_native_cmd52_done_count');
  expect(ws.readText(test('sdmc'))).toContain('#define DSH_SDIO_IRQ SDMC1_IRQn');
  expect(ws.readText(test('sdmc'))).not.toContain('g_wifi_if_sdio');
  expect(ws.readText(test('sdmc'))).toMatch(/rt_mutex_take[\s\S]*card = host->card/);
  const custom = testSource('ve') + '/* custom decoder */';
  ws.write(test('ve'), custom);
  await ws.run();
  expect(ws.readText(test('ve'))).toBe(custom);
}, 45000);

it('keeps board-limited drivers in a full migration through object, map and registry checks', async () => {
  const ws = workspace();
  const names = ['cap', 've', 'wri', 'sdmc', 'i2s', 'spi', 'dce', 'spinor'];
  const blocked_drivers = names.map(driver => {
    ws.write('logs/scan/' + driver + '-boundary.txt', driver + ' board audit');
    return { driver, kind: driver === 'dce' ? 'unsupported_in_sdk' : 'board_variant',
      reason: '本板无对应测试硬件', evidence: ['logs/scan/' + driver + '-boundary.txt'] };
  });
  ws.write('sdk/.config', ws.readText('sdk/.config') + 'CONFIG_PRJ_CHIP="d21x"\nCONFIG_AIC_QSPI0_DEVICE_SPINAND=y\n');
  ws.write('sdk/bsp/artinchip/sys/d12x/Kconfig.chip', 'config AIC_DCE_DRV\n');
  ws.write('sdk/bsp/artinchip/sys/d12x/include/aic_soc.h', '#define DCE_BASE 2\n');
  ws.write('sdk/bsp/artinchip/drv/ce/drv_ce.c', '#ifdef AIC_DCE_DRV\n#endif\n');
  ws.write('sdk/bsp/artinchip/drv/dce/drv_dce.c', '/* handled by ce */\n');
  ws.write('sdk/bsp/artinchip/sys/d21x/Kconfig.chip', 'config AIC_CE_DRV\n');
  ws.write('sdk/bsp/artinchip/sys/d21x/include/aic_soc.h', '#define CE_BASE 1\n');
  ws.evidence('driver-port', { batch: 'union', blocked_drivers: blocked_drivers.filter(b => b.driver !== 'dce') });
  ws.remove('sdk/bsp/artinchip/drv/cap/drv_cap_native.c');
  const { guardHm2bSubmit } = await import('../src/drvport/anti-fraud.js');
  const currentSubmit = () => guardHm2bSubmit({ target: ws.target, sessionId: 's1', toolName: 'bash',
    toolInput: { command: 'node .hm2b/bin/hm2b.js submit' } });
  expect((await currentSubmit()).code).toBe('DRVPORT_MIGRATION_INCOMPLETE');
  const pending = await ws.run({ prepareStep: 'driver-port' });
  expect(pending).toContain('cap');
  expect(ws.ledger().counts).toMatchObject({ verified: 36, hardware_blocked: 1, needs_author: 1 });
  expect(ws.ledger().next.driver).toBe('cap');
  expect(ws.ledger().board_limited.sort()).toEqual(['cap','i2s','sdmc','spi','spinor','ve','wri']);
  ws.write('sdk/bsp/artinchip/drv/cap/drv_cap_native.c', nativeSource('cap'));
  expect(await ws.run({ prepareStep: 'driver-port' })).toBeNull();
  expect(ws.ledger().counts.verified).toBe(37);
  const port = ws.read('.drvport/evidence/driver-port.json').facts;
  expect(port.purity).toHaveLength(37);
  expect(port.blocked_drivers).toHaveLength(8);
  expect(port.blocked_drivers.find((b: any) => b.driver === 'dce').kind).toBe('unsupported_in_sdk');
  expect(await currentSubmit()).toEqual({ blocked: false });
  const plan = ws.read(dir + '/plan.json');
  const syms = plan.rows.flatMap((r: any) => r.probe ? [r.probe.a, r.probe.b] : []);
  const image = 'sdk/output/d21x_native/images/d21x_product.img';
  const map = 'sdk/output/d21x_native/images/d21x.map';
  const elf = 'sdk/output/d21x_native/images/d21x.elf';
  ws.write(image, 'stale-image');
  ws.write(elf, ws.elf(syms));
  ws.write('.hm2b/runs/R1/evidence/driver-port.json', ws.read('.drvport/evidence/driver-port.json'));
  ws.state('build');
  const build = async (omit?: string) => {
    const mapText = port.purity.map((r: any) =>
      (omit && r.obj.includes('/drv/' + omit + '/') ? ' 0x0000' : ' 0x4000') +
      ' 0x10 ' + r.obj.slice(4)).join('\n');
    const objects = plan.rows.flatMap((r: any) => [r.native,r.test]).map((p:string) =>
      'output/d21x_native/' + p.slice(4).replace(/\.c$/, '.o'));
    ws.write('tools/fake-scons.mjs', FAKE_SCONS.replace('for (const rel of args)',
      'args.push(...' + JSON.stringify(objects) + '); for (const rel of args)') + '\n' + [
        'fs.mkdirSync("output/d21x_native/images",{recursive:true});',
        'fs.writeFileSync("' + map.slice(4) + '",' + JSON.stringify(mapText) + ');',
        'fs.writeFileSync("' + image.slice(4) + '","current");',
        'fs.writeFileSync("' + elf.slice(4) + '",Buffer.from("' + ws.elf(syms).toString('base64') + '","base64"));',
        'console.log("LINK");',
      ].join('\n'));
    if (ws.exists(map)) ws.remove(map);
    expect(await ws.run()).toContain('整机已重建');
    const linked = ws.read(dir+'/build/relink.json');
    expect(linked.sha256).toBe(sha256File(ws.file(image)));
    expect(ws.readText(image)).toBe('current');
    ws.evidence('build', { ...linked, purity_objects: [] });
  };
  // Recreating an identical test source does not invalidate an SCons object.
  const touched = ws.file('sdk/bsp/examples/test-ve/test_ve_native.c');
  const newer = new Date(Date.now() + 60000);
  fs.utimesSync(touched, newer, newer);
  await build('cap');
  expect(await ws.run({ prepareStep: 'build' })).toContain('cap');
  expect(ws.read('.drvport/evidence/build.json').facts.purity_objects).toHaveLength(0);
  await build();
  expect(await ws.run({ prepareStep: 'build' })).toBeNull();
  const result = ws.read('.drvport/evidence/build.json').facts;
  expect(result.purity_objects).toHaveLength(37);
  expect(result.migration_coverage.drivers).toEqual(port.migration_coverage.drivers);
  expect(result.ab_coexist.commands).toContain('ab_cap_b');
  ws.evidence('build',{ ...result,compile_log:'logs/hm2b/Rold/build.log' });
  expect(await ws.run({prepareStep:'build'})).toContain('历史运行');
  ws.evidence('build',result);
  const strings = result.ab_coexist.strings_log;
  const original = ws.readText(strings);
  ws.write(strings, original.replace('ab_cap_b', 'ab_cap_b_other'));
  expect((await currentSubmit()).code).toBe('DRVPORT_AB_COEXIST_FAILED');
  ws.write(strings, original);
  expect(await currentSubmit()).toEqual({ blocked: false });
  ws.state('integrate');
  const registered = port.migration_coverage.drivers;
  const registry = 'logs/integrate/registry.txt';
  ws.evidence('integrate', { registry, registry_count: 37, expected_names: registered });
  const submit = () => guardHm2bSubmit({ target: ws.target, sessionId: 's1', toolName: 'bash',
    toolInput: { command: 'node .hm2b/bin/hm2b.js submit --step integrate' } });
  const log = registered.map((d: string) => '[aic_native_dev] ' + d + ' refcnt=0 inited=1');
  ws.write(registry, [...log.slice(1), log[1], log[0].replace('inited=1', 'inited=0')].join('\n'));
  expect((await submit()).reason).toContain(registered[0]);
  ws.write(registry, log.join('\n'));
  expect(await submit()).toEqual({ blocked: false });
  expect((await ws.main(['--requeue','spi'])).code).toBe(1);
  expect(ws.read('.drvport/evidence/driver-port.json').facts.blocked_drivers).toHaveLength(8);
}, 120000);

it('reopens unsupported-in-sdk claims against SDK capabilities and keeps requeue effective', async () => {
  const ws = workspace({ drivers: ['dma','ve','wri','sdmc','i2s'] });
  ws.write('sdk/.config', ws.readText('sdk/.config') +
    'CONFIG_AIC_SDMC1_IS_SDIO=y\nCONFIG_AIC_I2S_CODEC_TLV320=y\nCONFIG_AIC_I2S_CODEC_TLV320_I2C="i2c1"\n');
  ws.write('sdk/packages/artinchip/mpp/include/mpp_decoder.h', 'int mpp_decoder_decode(void *dec);');
  ws.write('sdk/bsp/artinchip/hal/wri/hal_wri.c', 'readl(WRI_RST_FLAG);');
  ws.write('sdk/bsp/artinchip/drv/wri/drv_wri.c', 'aic_clr_reboot_reason();');
  const bad = (d: string, calls: string) => ws.write('sdk/bsp/examples/test-' + d + '/test_' + d + '_native.c',
    testSource(d).replace('int probe_original(struct dsh_sample *out) {', 'int probe_original(struct dsh_sample *out) {\n' + calls));
  bad('wri','wri_flag_event_count(); readl(WRI_RST_FLAG);');
  bad('ve','ctl(IOC_VE_GET_CLIENT); ctl(IOC_VE_PUT_CLIENT); ve_irq_event_count();');
  bad('sdmc','sdmc_probe_card_present(); rt_device_read(); aic_sdmc_native_send_cmd();');
  bad('i2s','aic_i2c_native_bus_find("i2c1");');
  const init = 'sdk/bsp/artinchip/aic_native_init.c';
  const wiring = [
    '/* Generated wiring: */',
    '#define AIC_NATIVE_INTEGRATOR_LEVEL(name, initexpr, level) INIT(name, level)',
    '#define AIC_NATIVE_INTEGRATOR(name, initexpr) AIC_NATIVE_INTEGRATOR_LEVEL(name, initexpr, 3)',
    'AIC_NATIVE_INTEGRATOR(i2s,    aic_i2s_native_init);',
  ].join('\r\n');
  ws.write(init, wiring);
  ws.write('sdk/bsp/artinchip/drv/i2s/drv_i2s_native.c', nativeSource('i2s') + 'int check(void) { return !register_codec; }');
  ws.write('sdk/bsp/peripheral/codec/tlv320aic3101/tlv320aic3101.c', 'INIT_DEVICE_EXPORT(rt_hw_tlv320_init);');
  ws.write('sdk/bsp/examples/test-audio/test_i2s_loopback.c', 'hal_i2s_enable_loopback(&i2s_ctrl);');
  ws.write('logs/limits.txt', 'review');
  ws.evidence('driver-port', { blocked_drivers: ['ve','wri','i2s','sdmc'].map(driver => ({
    driver, kind: 'unsupported_in_sdk', evidence: 'logs/limits.txt',
    reason: driver === 'sdmc' ? '本板无 SD 卡块设备' : driver === 'i2s' ? '本板无对应 codec' : '本板无对应硬件',
  })) });
  await ws.run({ reviewStep: 'driver-port' });
  expect(ws.readText(init)).toEqual(wiring);
  const before = sha256File(ws.file(init));
  await ws.run();
  expect(ws.readText(init)).toContain('AIC_NATIVE_INTEGRATOR_LEVEL(i2s, aic_i2s_native_init, 4);');
  expect(ws.readText(dir + '/previous/' + before + '-aic_native_init.c')).toEqual(wiring);
  for (const driver of ['ve','wri','i2s','sdmc']) {
    expect(ws.ledger().drivers[driver].codes, driver).toContain('probe_repair');
  }
  expect((await ws.main(['--requeue','ve'])).code).toBe(0);
  expect(ws.read('.drvport/evidence/driver-port.json').facts.blocked_drivers.map((b: any) => b.driver)).not.toContain('ve');
  await ws.run();
  expect(ws.ledger().drivers.ve.codes).toContain('probe_repair');
  ws.write('sdk/bsp/examples/test-ve/test_ve_native.c', testSource('ve'));
  await ws.run();
  expect(ws.ledger().drivers.ve.status).toBe('verified');
  for (const d of ['wri', 'sdmc', 'i2s']) ws.write('sdk/bsp/examples/test-' + d + '/test_' + d + '_native.c', testSource(d));
  expect(await ws.run({ prepareStep: 'driver-port' })).toBeNull();
  expect(ws.read('.drvport/evidence/driver-port.json').facts.blocked_drivers).toEqual([]);
  expect(ws.ledger().counts.verified).toBe(5);
}, 45000);


// ===========================================================================
// §8.2: 38-driver queue, compile all ready rows, re-analyze, preserve verified,
// --review is read-only apart from the ledger.
// ===========================================================================
it('advances all 38 drivers in one auto loop, compiles every ready row, and keeps verified state on read-only review', async () => {
  const ws = workspace();
  const out = await ws.run();
  expect(out).toContain('已排程 38 款');
  expect(out).toContain('已核验 38/38');
  expect(nextOf(out)).toBeNull();
  const ledger = ws.ledger();
  expect(ledger.schema).toBe('dsh.driver-batch-ledger/v1');
  expect(ledger.run_id).toBe('R1');
  expect(ledger.step).toBe('driver-port');
  expect(ledger.max_attempts).toBe(3);
  expect(ledger.plan_sha256).toBe(sha256File(ws.file(dir + '/plan.json')));
  expect(ledger.counts).toEqual({ total: 38, verified: 38, needs_author: 0, needs_compile: 0, compile_failed: 0, deferred: 0, hardware_blocked: 0 });
  expect(ledger.next).toBeNull();
  expect(ledger.deferred).toEqual([]);
  expect(ledger.hardware_blocked).toEqual([]);
  expect(Object.keys(ledger.drivers)).toHaveLength(38);
  for (const [name] of T1_T2_T3) {
    const entry = ledger.drivers[name];
    expect(entry.driver).toBe(name);
    expect(entry.status, name).toBe('verified');
    expect(entry.attempts).toBe(1);
    expect(entry.attempts_exhausted).toBe(false);
    expect(entry.failure_class).toBeNull();
    expect(entry.codes).toEqual([]);
    expect(entry.issues).toEqual([]);
    expect(entry.source_sig).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(entry.artifacts.compile_log).toContain('compile-' + name + '.log');
    expect(entry.artifacts.static).toContain('static/' + name + '/static.json');
    expect(entry.artifacts.purity_nm).toContain('static/' + name + '/purity.nm');
    expect(ws.exists(entry.artifacts.compile_log)).toBe(true);
    expect(ws.exists(entry.artifacts.static)).toBe(true);
    expect(ws.exists(entry.artifacts.purity_nm)).toBe(true);
    expect(entry.last_progress_at).toBeTruthy();
    expect(entry.last_attempt_at).toBeTruthy();
    expect(entry.updated_at).toBeTruthy();
  }
  // C0 adopts vendor code -> no HAL comparison; T1/T2/T3 others get one.
  for (const [name, wave] of T1_T2_T3.map(([d, w]) => [d, w] as [string, string])) {
    if (wave === 'C0') expect(ledger.drivers[name].artifacts.hal, name).toBeNull();
    else expect(ws.exists(ledger.drivers[name].artifacts.hal), name).toBe(true);
  }
  const migration = ws.read(dir + '/migration.json');
  expect(migration).toHaveLength(38);
  expect(migration.every((row: any) => row.issues.length === 0 && row.status === 'verified')).toBe(true);
  expect(fs.readdirSync(ws.file(dir)).filter(name => /^compile-.*\.log$/.test(name))).toHaveLength(38);
  expect(fs.readdirSync(ws.file('logs/scan'))).toHaveLength(38);
  expect(fs.readdirSync(ws.file('logs/ab-plan'))).toHaveLength(38);
  const plan = ws.read(dir + '/plan.json');
  const dmaRow = plan.rows.find((row: any) => row.driver === 'dma');
  expect(dmaRow.probe.a).toBe('ab_dma_a');
  expect(dmaRow.registration.requiresExportMacro).toBe(true);
  expect(Array.isArray(dmaRow.registration.probes)).toBe(true);
  expect(dmaRow.extra).toEqual([]);
  // No macro was appended twice and the auto loop did not touch source files.
  expect(ws.readText('sdk/bsp/examples/test-dma/test_dma_native.c').match(/DSH_AB_EXPORT\(dma,/g)).toHaveLength(1);

  // --- read-only review: only ledger.json may change; no compile/static/migration ---
  ws.remove(dir + '/migration.json');
  ws.remove(dir + '/static/dma');
  ws.remove(dir + '/compile-dma.log');
  const before = ws.snapshot();
  const review = await ws.run({ reviewStep: 'driver-port' });
  expect(review).toContain('只读复核');
  expect(review).toContain('已核验 38/38');
  expect(nextOf(review)).toBeNull();
  expect(ws.exists(dir + '/migration.json')).toBe(false);
  expect(ws.exists(dir + '/static/dma')).toBe(false);
  expect(ws.exists(dir + '/compile-dma.log')).toBe(false);
  const after = ws.snapshot();
  const changed = Object.keys({ ...before, ...after }).filter(key => before[key] !== after[key]);
  expect(changed).toEqual([dir + '/ledger.json']);
  const reviewed = ws.ledger();
  expect(reviewed.counts.verified).toBe(38);
  expect(reviewed.drivers.dma.status).toBe('verified');
  expect(reviewed.drivers.dma.attempts).toBe(1);
}, 120000);

// ===========================================================================
// §8.2: missing files do not block ready rows; attempts are handed out fairly;
// max_attempts defers; source_sig change requeues; --requeue/--status work.
// ===========================================================================
it('does not let a missing driver hog the queue: compiles ready rows, defers at max attempts, requeues on source change and --requeue', async () => {
  process.env.DSH_BATCH_MAX_ATTEMPTS = '2';
  const ws = workspace({ drivers: ['dma', 've', 'wri'] });
  ws.remove('sdk/bsp/examples/test-dma/test_dma_native.c');
  ws.remove('sdk/bsp/examples/test-ve/test_ve_native.c');

  const out1 = await ws.run();
  const next1 = nextOf(out1);
  expect(next1.driver).toBe('dma');
  expect(next1.action).toBe('author');
  expect(next1.attempt).toBe(1);
  expect(next1.max_attempts).toBe(2);
  expect(next1.failure_class).toBe('missing_files');
  expect(next1.codes).toContain('missing_files');
  expect(next1.issues.join(' ')).toContain('test_dma_native.c');
  expect(next1.files.some((f: string) => f.endsWith('test_dma_native.c'))).toBe(true);
  expect(next1.files.some((f: string) => f.endsWith('plans/dma.md'))).toBe(true);
  let ledger = ws.ledger();
  expect(ledger.counts).toMatchObject({ total: 3, verified: 1, needs_author: 2, deferred: 0 });
  expect(ledger.drivers.wri.status).toBe('verified');
  expect(ledger.drivers.wri.attempts).toBe(1);
  expect(ledger.drivers.dma.attempts).toBe(1);
  expect(ledger.drivers.ve.attempts).toBe(1);
  expect(ws.exists(dir + '/compile-wri.log')).toBe(true);
  expect(ws.exists(dir + '/compile-dma.log')).toBe(false);

  // Fairness: the next handoff goes to an untouched driver, not the same one again.
  const next2 = nextOf(await ws.run());
  expect(next2.driver).toBe('ve');
  expect(next2.attempt).toBe(1);
  ledger = ws.ledger();
  expect(ledger.drivers.dma.attempts).toBe(2);
  expect(ledger.drivers.ve.attempts).toBe(1);

  const next3 = nextOf(await ws.run());
  expect(next3.driver).toBe('dma');
  expect(next3.attempt).toBe(2);
  ledger = ws.ledger();
  expect(ledger.drivers.dma.attempts).toBe(2);
  expect(ledger.drivers.ve.attempts).toBe(2);

  // dma had its 2/2 handoff without progress -> deferred; ve is next.
  const next4 = nextOf(await ws.run());
  expect(next4.driver).toBe('ve');
  expect(next4.attempt).toBe(2);
  ledger = ws.ledger();
  expect(ledger.drivers.dma.status).toBe('deferred');
  expect(ledger.drivers.dma.attempts).toBe(2);
  expect(ledger.drivers.dma.attempts_exhausted).toBe(true);
  expect(ledger.drivers.dma.failure_class).toBe('missing_files');
  expect(ledger.drivers.dma.codes).toContain('missing_files');
  expect(ledger.deferred).toEqual(['dma']);

  const out5 = await ws.run();
  expect(lastNextOf(out5)).toBeNull();
  expect(out5).toContain('所有未完成款均已延后');
  expect(out5).toContain('dma');
  expect(out5).toContain('ve');
  ledger = ws.ledger();
  expect(ledger.deferred).toEqual(['dma', 've']);
  expect(ledger.counts).toMatchObject({ total: 3, verified: 1, needs_author: 0, deferred: 2 });
  expect(ledger.next).toBeNull();
  expect(ledger.drivers.ve.status).toBe('deferred');

  // Fixing the source changes source_sig -> attempts reset, deferred cleared, compiled now.
  ws.write('sdk/bsp/examples/test-dma/test_dma_native.c', t1Test('dma'));
  const out6 = await ws.run();
  // ve stays deferred (same source_sig); only fixing its source or --requeue reopens it.
  expect(lastNextOf(out6)).toBeNull();
  expect(out6).toContain('所有未完成款均已延后');
  ledger = ws.ledger();
  expect(ledger.drivers.dma.status).toBe('verified');
  expect(ledger.drivers.dma.attempts).toBe(1);
  expect(ledger.deferred).toEqual(['ve']);
  expect(ledger.counts).toMatchObject({ verified: 2, deferred: 1, needs_author: 0 });
  expect(ws.exists(dir + '/compile-dma.log')).toBe(true);

  // --requeue clears attempts/deferred and puts the driver back at the front.
  const requeued = await ws.main(['--requeue', 've']);
  expect(requeued.code).toBe(0);
  expect(requeued.stdout).toContain('已重新入队 ve');
  const requeueNext = nextOf(requeued.stdout);
  expect(requeueNext.driver).toBe('ve');
  expect(requeueNext.attempt).toBe(1);
  ledger = ws.ledger();
  expect(ledger.drivers.ve.status).toBe('needs_author');
  expect(ledger.drivers.ve.attempts).toBe(0);
  expect(ledger.drivers.ve.attempts_exhausted).toBe(false);
  expect(ledger.deferred).toEqual([]);
  expect(ledger.next.driver).toBe('ve');

  const next7 = nextOf(await ws.run());
  expect(next7.driver).toBe('ve');
  expect(next7.attempt).toBe(1);
  ledger = ws.ledger();
  expect(ledger.drivers.ve.attempts).toBe(1);
  expect(ledger.counts).toMatchObject({ verified: 2, needs_author: 1, deferred: 0 });

  const statusJson = await ws.main(['--status', '--json']);
  expect(statusJson.code).toBe(0);
  const parsed = JSON.parse(statusJson.stdout.trim());
  expect(parsed.counts).toMatchObject({ total: 3, verified: 2, needs_author: 1, deferred: 0 });
  expect(parsed.next.driver).toBe('ve');
  expect(parsed.drivers.ve.status).toBe('needs_author');
  const statusText = await ws.main(['--status']);
  expect(statusText.stdout).toContain('已核验 2/3');
  expect(statusText.stdout).toContain('[DSH_NEXT]');
  expect(nextOf(statusText.stdout).driver).toBe('ve');
}, 60000);

it('honours --max-attempts and DSH_BATCH_MAX_ATTEMPTS (and rejects invalid values)', async () => {
  const ws = workspace({ drivers: ['dma'] });
  ws.remove('sdk/bsp/examples/test-dma/test_dma_native.c');
  process.env.DSH_BATCH_MAX_ATTEMPTS = '1';
  const out1 = await ws.run();
  const next1 = nextOf(out1);
  expect(next1.attempt).toBe(1);
  expect(next1.max_attempts).toBe(1);
  expect(ws.ledger().max_attempts).toBe(1);
  const out2 = await ws.run();
  expect(lastNextOf(out2)).toBeNull();
  expect(out2).toContain('所有未完成款均已延后');
  expect(ws.ledger().drivers.dma.status).toBe('deferred');
  expect(ws.ledger().drivers.dma.attempts).toBe(1);

  const ws2 = workspace({ drivers: ['dma'] });
  ws2.remove('sdk/bsp/examples/test-dma/test_dma_native.c');
  await ws2.run();
  const flagged = await ws2.main(['--compile', '--max-attempts', '2']);
  expect(flagged.code).toBe(0);
  expect(nextOf(flagged.stdout).attempt).toBe(2);
  expect(nextOf(flagged.stdout).max_attempts).toBe(2);
  expect(ws2.ledger().max_attempts).toBe(2);
  expect(ws2.ledger().drivers.dma.attempts).toBe(2);
  expect(ws2.ledger().drivers.dma.attempts_exhausted).toBe(true);
  const deferred = await ws2.main(['--compile', '--max-attempts', '2']);
  expect(deferred.code).toBe(0);
  expect(lastNextOf(deferred.stdout)).toBeNull();
  expect(ws2.ledger().drivers.dma.status).toBe('deferred');
  const invalidFlag = await ws2.main(['--compile', '--max-attempts', '0']);
  expect(invalidFlag.code).not.toBe(0);
  expect(invalidFlag.stderr).toContain('max attempts');
  process.env.DSH_BATCH_MAX_ATTEMPTS = 'abc';
  const outInvalid = await ws2.run();
  expect(outInvalid).toContain('max attempts');
}, 60000);

// ===========================================================================
// §8.2 + §5: --prepare compiles ready rows first, merges per driver while
// preserving manual entries, and fails (nonzero) while any non-hardware row is
// unready. Legacy software "blockers" are requeued; only real hardware blockers
// are isolated; linkReport skips only hardware-blocked drivers.
// ===========================================================================
it('prepares driver-port fields after the drive loop, preserves manual entries, and isolates only real hardware blockers', async () => {
  const scope = ['dma', 'display', 'dce', 'spinor', 'spi', 'cap'];
  const ws = workspace({ drivers: scope });
  for (const name of ['cap', 'spi', 'display', 'dce', 'spinor']) ws.write('logs/scan/' + name + '.txt', 'evidence for ' + name + '\n');
  for (const name of ['spi']) {
    ws.write('logs/purity/' + name + '.json', '{}');
    ws.write('logs/halseq/' + name + '.json', '{}');
  }
  ws.evidence('driver-port', {
    batch: 'union',
    purity: [{ obj: OBJ('dma'), nm_output: 'logs/purity/dma.nm', verdict: 'PASS', manual: 'keep-me' }],
    hal_seq: [{ driver: 'display', orig: 'sdk/bsp/artinchip/drv/display/drv_display.c',
      native: 'sdk/bsp/artinchip/drv/display/drv_display_native.c', mode: 'exact', verdict: 'PASS', judge_log: 'logs/halseq/display.json', manual: true }],
    blocked_drivers: [
      { driver: 'cap', kind: 'hardware_missing', reason: '该板缺少捕获测试所需的硬件脉冲源', evidence: 'logs/scan/cap.txt' },
      { driver: 'spi', reason: '源码 rewrite 与编译/纯度通过；目标板无 QSPI1-4 BUS_SPI 硬件，T3 实板不可测（硬件缺失，供后续 SKIP 判定）', evidence: 'logs/purity/spi.json, logs/halseq/spi.json' },
      { driver: 'display', reason: '已完成 DE core/UI 层 8 次 hal 序列 1:1 的部分 native 实现；FB/panel/DSI/RGB/LVDS/视频层仍 residual，未声称全量 PASS', evidence: 'logs/scan/display.txt' },
      { driver: 'dce', reason: 'D21x 无 DCE Kconfig/硬件定义；drv_dce.c 仅占位；原生实现不存在', evidence: 'logs/scan/dce.txt' },
      { driver: 'spinor', reason: 'D21x 目标板无 SPI NOR；原厂仅 spinor_sfud.c/spinor_fal.c 的 RT-SFUD/FAL 注册胶水，无 HAL 序列可 1:1，需重写更大消费面', evidence: 'logs/scan/spinor.txt' },
    ],
  });
  const out = await ws.run();
  expect(out).toContain('已核验 4/6');
  expect(nextOf(out)).toBeNull();
  let ledger = ws.ledger();
  expect(ledger.counts).toMatchObject({ total: 6, verified: 4, hardware_blocked: 2, needs_author: 0, needs_compile: 0, compile_failed: 0, deferred: 0 });
  expect(ledger.hardware_blocked).toEqual(['cap', 'spi']);
  expect(ledger.deferred).toEqual([]);
  for (const name of ['dma', 'display', 'dce', 'spinor']) {
    expect(ledger.drivers[name].status, name).toBe('verified');
    expect(ws.exists(dir + '/compile-' + name + '.log'), name).toBe(true);
  }
  for (const name of ['cap', 'spi']) {
    const entry = ledger.drivers[name];
    expect(entry.status, name).toBe('hardware_blocked');
    expect(entry.codes[0]).toBe('hardware_blocker');
    expect(entry.failure_class).toBe('hardware_blocker');
    expect(entry.issues, name + ' must not carry compile work').toEqual([]);
    expect(entry.blocker.reason).toBeTruthy();
    expect(ws.exists(dir + '/compile-' + name + '.log'), name + ' must not be compiled').toBe(false);
  }
  expect(ledger.drivers.cap.blocker.kind).toBe('hardware_missing');
  expect(ledger.drivers.spi.blocker.kind).toBe('hardware_missing');
  expect(ledger.drivers.display.blocker).toBeNull();

  // linkReport: display (software "blocker") stays required, cap/spi (hardware) are skipped.
  ws.write('sdk/build/check.elf', ws.elf(['ab_dma_a', 'ab_dma_b', 'ab_display_a', 'ab_display_b']));
  ws.write('link-check.mjs', [
    'import { linkReport } from "./' + dir + '/migrate.mjs";',
    'import { json } from "./' + dir + '/common.mjs";',
    'const dir = "' + dir + '";',
    'const ctx = { id: "R1", dir, step: "build", ensureActive: () => {} };',
    'const report = linkReport(ctx, json(dir + "/plan.json"), process.argv[2]);',
    'console.log("REPORT " + JSON.stringify(report));',
  ].join('\n'));
  const link = await execFileAsync(process.execPath, ['link-check.mjs', 'sdk/build/check.elf'], { cwd: ws.root, env: { ...process.env } });
  const reportLine = String(link.stdout).split(/\r?\n/).find(line => line.startsWith('REPORT '));
  const report = JSON.parse(String(reportLine).slice('REPORT '.length));
  expect(report.pass).toBe(true);
  expect(report.missing).toEqual([]);
  expect(report.commands).toEqual(['ab_dma_a', 'ab_dma_b', 'ab_display_a', 'ab_display_b']);
  expect(report.commands).not.toContain('ab_cap_a');

  // --prepare: drive loop first, merge per driver, drop software "blockers".
  const prepared = await ws.run({ prepareStep: 'driver-port' });
  expect(prepared).toBeNull();
  const draft = ws.read('.drvport/evidence/driver-port.json');
  expect(draft.recorded_at).not.toBe('2026-12-24T00:00:00Z');
  expect(draft.facts.batch).toBe('union');
  expect(draft.facts.blocked_drivers.map((b: any) => b.driver)).toEqual(['cap', 'spi']);
  const purity = draft.facts.purity;
  expect(purity).toHaveLength(4);
  expect(purity.find((p: any) => p.obj === OBJ('dma')).manual).toBe('keep-me');
  expect(purity.some((p: any) => p.obj === OBJ('display', 'drv_display_native.o'))).toBe(true);
  expect(purity.some((p: any) => p.obj === OBJ('dce'))).toBe(true);
  expect(purity.some((p: any) => p.obj === OBJ('spinor', 'drv_spinor_native.o'))).toBe(true);
  const hal = draft.facts.hal_seq;
  expect(hal).toHaveLength(2);
  const displayHal = hal.find((h: any) => h.driver === 'display');
  expect(displayHal.manual).toBe(true);
  expect(hal.some((h: any) => h.driver === 'spinor')).toBe(true);
  const fields = ws.read(dir + '/driver-port-fields.json');
  expect(fields.purity).toHaveLength(4);
  expect(fields.hal_seq).toHaveLength(2);

  // Unready prepare: one driver missing -> nonzero + work order, evidence untouched.
  ws.remove('sdk/bsp/examples/test-dma/test_dma_native.c');
  const draftBefore = ws.readText('.drvport/evidence/driver-port.json');
  const blocked = await ws.run({ prepareStep: 'driver-port' });
  expect(blocked).not.toBeNull();
  expect(blocked).toContain('prepare 未通过');
  expect(blocked).toContain('dma');
  expect(blocked).toContain('missing_files');
  expect(lastNextOf(blocked).driver).toBe('dma');
  expect(blocked).toContain('逐款执行尚未完成');
  expect(ws.readText('.drvport/evidence/driver-port.json')).toBe(draftBefore);
  ledger = ws.ledger();
  expect(ledger.next.driver).toBe('dma');

  // Fixing dma lets prepare compile it in the drive loop and then merge.
  ws.write('sdk/bsp/examples/test-dma/test_dma_native.c', t1Test('dma'));
  ws.remove(dir + '/compile-dma.log');
  const prepared2 = await ws.run({ prepareStep: 'driver-port' });
  expect(prepared2).toBeNull();
  expect(ws.exists(dir + '/compile-dma.log')).toBe(true);
  const draft2 = ws.read('.drvport/evidence/driver-port.json');
  expect(draft2.facts.purity.some((p: any) => p.obj === OBJ('dma'))).toBe(true);
  expect(ws.ledger().counts.verified).toBe(4);
}, 90000);

it('fails prepare when the driver-port draft evidence is missing, and never treats an evidence-less hardware claim as a blocker', async () => {
  const ws = workspace({ drivers: ['dma'] });
  await ws.run();
  const noDraft = await ws.run({ prepareStep: 'driver-port' });
  expect(noDraft).not.toBeNull();
  expect(noDraft).toContain('未找到本轮 driver-port 证据草稿');
  ws.evidence('driver-port', { batch: 'union' });
  expect(await ws.run({ prepareStep: 'driver-port' })).toBeNull();
  const draft = ws.read('.drvport/evidence/driver-port.json');
  expect(draft.facts.purity).toHaveLength(1);
  expect(draft.facts.purity[0].verdict).toBe('PASS');

  // A hardware claim whose evidence file does not exist is NOT a hardware blocker:
  // spi has no test source -> needs_author (missing_files), not isolated.
  const ws2 = workspace({ drivers: ['dma', 'spi'] });
  ws2.remove('sdk/bsp/examples/test-spi/test_spi_native.c');
  ws2.evidence('driver-port', {
    batch: 'union',
    blocked_drivers: [{ driver: 'spi', kind: 'hardware_missing', reason: '目标板无 SPI NOR 硬件', evidence: 'logs/scan/missing-spi.txt' }],
  });
  await ws2.run();
  const ledger2 = ws2.ledger();
  expect(ledger2.drivers.spi.status).toBe('needs_author');
  expect(ledger2.drivers.spi.codes).toContain('missing_files');
  expect(ledger2.hardware_blocked).toEqual([]);
  expect(ledger2.next.driver).toBe('spi');
  expect(ledger2.next.failure_class).toBe('missing_files');
}, 60000);

// ===========================================================================
// §8.2 + §4.1: explicit registrations skip DSH_AB_EXPORT; registration issues
// surface with a structured code; linkReport checks first tokens of full
// commands; build --prepare merges ab_coexist and fails when unresolved.
// ===========================================================================
it('accepts explicit registrations without the export macro, surfaces registration issues, and checks full commands by first token at build prepare', async () => {
  const ws = workspace({ drivers: ['dma', 've', 'wri'] });
  ws.write('sdk/bsp/examples/test-dma/test_dma_native.c', t1Test('dma', false)); // callbacks only, no DSH_AB_EXPORT
  const regPath = dir + '/registrations.json';
  const regDoc: any = {
    schema: 'dsh.driver-ab-registrations/v1',
    drivers: {
      dma: { probes: [{ name: 'dma_alias', scenario: 'readback-event', a_cmd: 'test_dma_orig 1', b_cmd: 'test_dma_native 2',
        a_callback: 'probe_original', b_callback: 'probe_native' }] },
      wri: { probes: [{ name: 'wri_alias', scenario: 'readback-event', a_cmd: 'ab_wri_a', b_cmd: 'ab_wri_a',
        a_callback: 'probe_original', b_callback: 'probe_native' }] },
    },
  };
  ws.write(regPath, regDoc);
  const out1 = await ws.run();
  let plan = ws.read(dir + '/plan.json');
  const dmaRow = plan.rows.find((row: any) => row.driver === 'dma');
  expect(dmaRow.probe.a).toBe('test_dma_orig 1');
  expect(dmaRow.probe.b).toBe('test_dma_native 2');
  expect(dmaRow.probe.name).toBe('dma_alias');
  expect(dmaRow.registration.source).toContain('registrations.json');
  expect(dmaRow.registration.requiresExportMacro).toBe(false);
  expect(dmaRow.registration.issues).toEqual([]);
  expect(dmaRow.extra).toEqual([]);
  const wriRow = plan.rows.find((row: any) => row.driver === 'wri');
  expect(wriRow.registration.requiresExportMacro).toBe(false);
  expect(wriRow.registration.issues.join(' ')).toContain('a_cmd 与 b_cmd 相同');
  expect(wriRow.probe).toBeUndefined();
  // No macro was appended to either explicit-registration source.
  expect(ws.readText('sdk/bsp/examples/test-dma/test_dma_native.c')).not.toContain('DSH_AB_EXPORT');
  expect(ws.readText('sdk/bsp/examples/test-wri/test_wri_native.c').match(/DSH_AB_EXPORT\(/g)).toHaveLength(1);

  let ledger = ws.ledger();
  expect(ledger.counts).toMatchObject({ total: 3, verified: 2, needs_author: 1 });
  expect(ledger.drivers.dma.status).toBe('verified');
  expect(ledger.drivers.ve.status).toBe('verified');
  expect(ledger.drivers.wri.status).toBe('needs_author');
  expect(ledger.drivers.wri.codes).toContain('registration');
  expect(ledger.drivers.wri.codes).not.toContain('missing_callbacks');
  expect(ledger.drivers.wri.issues.join(' ')).toContain('a_cmd 与 b_cmd 相同');
  expect(ledger.next.driver).toBe('wri');
  expect(ledger.next.action).toBe('author');
  expect(ledger.next.failure_class).toBe('registration');
  expect(ledger.next.codes).toContain('registration');
  const migration = ws.read(dir + '/migration.json');
  expect(migration.find((row: any) => row.driver === 'dma').issues).toEqual([]);
  expect(migration.find((row: any) => row.driver === 'wri').issues.join(' ')).toContain('registration:');
  expect(out1).toContain('已核验 2/3');

  // Remove the invalid wri explicit registration -> falls back to the macro path.
  delete regDoc.drivers.wri;
  ws.write(regPath, regDoc);
  const out2 = await ws.run();
  expect(out2).toContain('已核验 3/3');
  expect(nextOf(out2)).toBeNull();
  plan = ws.read(dir + '/plan.json');
  const wriFixed = plan.rows.find((row: any) => row.driver === 'wri');
  expect(wriFixed.registration.requiresExportMacro).toBe(true);
  expect(wriFixed.probe.a).toBe('ab_wri_a');
  expect(wriFixed.extra).toEqual([]);
  ledger = ws.ledger();
  expect(ledger.counts).toMatchObject({ verified: 3, needs_author: 0 });
  expect(ws.exists(dir + '/compile-wri.log')).toBe(true);

  // ---- build step ----
  const elfPath = 'sdk/build/fw.elf';
  const mapPath = 'sdk/build/fw.map';
  const imagePath = 'sdk/output/d21x_native/images/fw.img';
  const mapText = ['dma', 've', 'wri'].map((name, index) =>
    ' 0x0000' + (index + 1) + ' 0x0000' + (index + 2) + ' output/d21x_native/bsp/artinchip/drv/' + name + '/drv_' + name + '.o').join('\n') + '\n';
  ws.write(mapPath, mapText);
  ws.write(imagePath, 'firmware-image');
  ws.write(elfPath, ws.elf(['test_dma_orig', 'test_dma_native', 'ab_ve_a', 'ab_ve_b', 'ab_wri_a', 'ab_wri_b']));
  const buildFacts = {
    image: imagePath, sha256: sha256File(ws.file(imagePath)),
    elf: elfPath, elf_sha256: sha256File(ws.file(elfPath)),
    map: mapPath, map_sha256: sha256File(ws.file(mapPath)),
    purity_objects: ['dma', 've', 'wri'].map(name => ({ obj: OBJ(name), nm_output: 'logs/purity/' + name + '.nm', verdict: 'PASS' })),
    ab_coexist: { pass: false, commands: ['manual_extra_cmd'], strings_log: 'old-strings.log' },
  };
  ws.evidence('build', buildFacts);
  ws.state('build', ['dma', 've', 'wri']);
  const buildOut = await ws.run();
  expect(buildOut).toContain('构建复核');
  expect(nextOf(buildOut)).toBeNull();
  const coexist = ws.read(dir + '/ab-coexist.json');
  expect(coexist.pass).toBe(true);
  expect(coexist.missing).toEqual([]);
  expect(coexist.commands).toEqual(['test_dma_orig 1', 'test_dma_native 2', 'ab_ve_a', 'ab_ve_b', 'ab_wri_a', 'ab_wri_b']);
  ledger = ws.ledger();
  expect(ledger.step).toBe('build');
  expect(ledger.counts).toMatchObject({ total: 3, verified: 3 });
  expect(ledger.next).toBeNull();
  expect(ws.exists(dir + '/build/migration.json')).toBe(true);

  // Missing alias symbols (first token, not full command string) -> prepare fails.
  ws.write(elfPath, ws.elf(['ab_ve_a', 'ab_ve_b', 'ab_wri_a', 'ab_wri_b']));
  const badPrepare = await ws.run({ prepareStep: 'build' });
  expect(badPrepare).not.toBeNull();
  expect(badPrepare).toContain('未完成注册');
  expect(badPrepare).toContain('test_dma_orig');
  expect(badPrepare).toContain('test_dma_native');
  expect(badPrepare).toContain('逐款执行尚未完成');
  const failedCoexist = ws.read(dir + '/ab-coexist.json');
  expect(failedCoexist.pass).toBe(false);
  expect(failedCoexist.missing).toEqual(['test_dma_orig 1', 'test_dma_native 2']);
  // Build evidence was not modified by the failed prepare.
  expect(ws.read('.drvport/evidence/build.json').facts.ab_coexist.commands).toEqual(['manual_extra_cmd']);

  // Full symbols again -> prepare merges ab_coexist and preserves manual commands.
  ws.write(elfPath, ws.elf(['test_dma_orig', 'test_dma_native', 'ab_ve_a', 'ab_ve_b', 'ab_wri_a', 'ab_wri_b']));
  expect(await ws.run({ prepareStep: 'build' })).toBeNull();
  const merged = ws.read('.drvport/evidence/build.json');
  expect(merged.facts.ab_coexist.pass).toBe(true);
  expect(merged.facts.ab_coexist.missing).toEqual([]);
  expect(merged.facts.ab_coexist.commands).toHaveLength(7);
  expect(merged.facts.ab_coexist.commands).toContain('manual_extra_cmd');
  expect(merged.facts.ab_coexist.commands).toContain('test_dma_orig 1');
  expect(merged.recorded_at).not.toBe('2026-12-24T00:00:00Z');

  // Unresolved build rows (object missing) -> prepare fails with the work order.
  ws.remove(OBJ('ve'));
  const unresolved = await ws.run({ prepareStep: 'build' });
  expect(unresolved).not.toBeNull();
  expect(unresolved).toContain('构建仍有 1 款未通过');
  expect(unresolved).toContain('ve');
  expect(unresolved).toContain('逐款执行尚未完成');
  const afterFail = ws.read('.drvport/evidence/build.json');
  expect(afterFail.facts.ab_coexist.pass).toBe(true);
  ws.write(OBJ('ve'), '/* compiled-ok */\n');
  expect(await ws.run({ prepareStep: 'build' })).toBeNull();
}, 90000);

// ===========================================================================
// §8.2: plan-missing is reportable; SDK rebase for copied runs.
// ===========================================================================
it('reports plan-missing actionably (never a JSON crash), and rebases a stale absolute SDK path from the inventory', async () => {
  const missing = workspace({ drivers: ['dma'], state: 'build' });
  const autoOut = await missing.run();
  expect(autoOut).toContain('返回 driver-port 重新生成计划');
  expect(autoOut).not.toContain('逐款执行尚未完成');
  const prepareOut = await missing.run({ prepareStep: 'build' });
  expect(prepareOut).toContain('返回 driver-port 重新生成计划');
  expect(prepareOut).toContain('逐款执行尚未完成');

  // Install assets via a real driver-port auto, then exercise main.mjs directly.
  missing.state('driver-port', ['dma']);
  const installed = await missing.run();
  expect(installed).toContain('已核验 1/1');
  missing.remove(dir + '/ledger.json');
  missing.remove(dir + '/plan.json');
  missing.state('cases');
  const review = await missing.main(['--review']);
  expect(review.code).toBe(0);
  expect(review.stdout).toContain('本轮驱动计划缺失');
  expect(review.stdout).toContain('返回 driver-port 重新生成计划');
  expect(review.stderr).not.toContain('SyntaxError');
  const prepare = await missing.main(['--prepare']);
  expect(prepare.code).not.toBe(0);
  expect(prepare.stderr).toContain('返回 driver-port 重新生成计划');
  missing.state('driver-port', ['dma']);
  const noLedger = await missing.main(['--status', '--json']);
  expect(noLedger.code).toBe(0);
  expect(JSON.parse(noLedger.stdout.trim()).present).toBe(false);
  const noLedgerText = await missing.main(['--status']);
  expect(noLedgerText.stdout).toContain('尚无逐款台账');

  // Copied/reused run: inventory still points at the original absolute SDK.
  const rebased = workspace({
    drivers: ['dma'],
    sdkRoot: 'code/luban-lite-d21x/luban/luban-lite',
    staleDrvDir: '/root/work/d21x-clean-test/code/luban-lite-d21x/luban/luban-lite/bsp/artinchip/drv',
    fetchRepo: 'code/luban-lite-d21x',
  });
  const out = await rebased.run();
  expect(out).toContain('已排程 1 款');
  expect(out).toContain('已核验 1/1');
  expect(rebased.read(dir + '/plan.json').sdk).toBe('code/luban-lite-d21x/luban/luban-lite');
  expect(rebased.ledger().drivers.dma.status).toBe('verified');
}, 90000);

// ===========================================================================
// §8.2: structured failure codes (compile_failed / static_check / hal_mismatch /
// purity / compile_missing), retry accounting, and --review compile-free state.
// ===========================================================================
it('reports structured failure codes for compile failure, static check, HAL mismatch and purity, and marks unbuilt rows needs_compile in review', async () => {
  const ws = workspace({ drivers: ['dma', 'cap', 'display', 'wri'] });
  ws.write('sdk/bsp/artinchip/drv/dma/drv_dma.c', vendorSource('dma') + '/* COMPILE_ERROR */\n');
  // cap: source-clean, compiles, but the object pulls in an rt_* symbol -> purity.
  ws.write('sdk/bsp/artinchip/drv/cap/drv_cap_native.c', nativeSource('cap') + '/* POLLUTE_RT */\n');
  // display: static-check + HAL mismatch (author issues block compilation -> compile_missing too).
  ws.write('sdk/bsp/artinchip/drv/display/drv_display.c', vendorSource('display') + 'int display_orig(void) { return hal_old(); }\n');
  ws.write('sdk/bsp/artinchip/drv/display/drv_display_native.c', nativeSource('display') + 'int display_new(void) { return hal_new(); }\n/* STATIC_BAD */\n');
  const out1 = await ws.run();
  let ledger = ws.ledger();
  const dma = ledger.drivers.dma;
  expect(dma.status).toBe('compile_failed');
  expect(dma.failure_class).toBe('compile_failed');
  expect(dma.codes).toEqual(['compile_failed']);
  expect(dma.issues.join(' ')).toContain('增量编译失败');
  expect(ws.readText(dma.artifacts.compile_log)).toContain('synthetic compile error');
  const cap = ledger.drivers.cap;
  expect(cap.status).toBe('needs_author');
  expect(cap.codes).toEqual(['purity']);
  expect(cap.failure_class).toBe('purity');
  expect(cap.issues.join(' ')).toContain('清除 rt_device_find');
  expect(cap.issues.join(' ')).toContain('清除 rt_device_find');
  expect(ws.readText(dir + '/static/cap/purity.nm')).toContain('rt_device_find');
  const display = ledger.drivers.display;
  expect(display.status).toBe('needs_author');
  expect(display.codes).toEqual(expect.arrayContaining(['static_check', 'hal_mismatch', 'compile_missing']));
  expect(display.failure_class).toBe('static_check');
  expect(display.issues.join(' ')).toContain('static/display/static.json');
  expect(display.issues.join(' ')).toContain('static/display/hal.json');
  expect(ledger.drivers.wri.status).toBe('verified');
  const next1 = nextOf(out1);
  expect(next1.driver).toBe('dma');
  expect(next1.action).toBe('author');
  expect(next1.failure_class).toBe('compile_failed');
  expect(next1.codes).toEqual(['compile_failed']);

  // dma was handed out and recompiled (still failing); cap is untouched -> cap is next.
  const next2 = nextOf(await ws.run());
  expect(next2.driver).toBe('cap');
  expect(next2.attempt).toBe(1);
  expect(next2.failure_class).toBe('purity');
  expect(next2.codes).toEqual(['purity']);
  ledger = ws.ledger();
  expect(ledger.drivers.dma.attempts).toBe(2);
  expect(ledger.drivers.cap.attempts).toBe(1);
  // cap was handed out (no compile needed, still polluted); display is next.
  const next3 = nextOf(await ws.run());
  expect(next3.driver).toBe('display');
  expect(next3.attempt).toBe(1);
  expect(next3.failure_class).toBe('static_check');
  expect(next3.codes).toEqual(expect.arrayContaining(['static_check', 'hal_mismatch', 'compile_missing']));

  // Fresh review: compile-ready row is needs_compile, action=compile, and REVIEW WRITES NOTHING but ledger.
  const fresh = workspace({ drivers: ['wri'] });
  const review = await fresh.run({ reviewStep: 'driver-port' });
  expect(review).toContain('只读复核');
  const rnext = nextOf(review);
  expect(rnext.driver).toBe('wri');
  expect(rnext.action).toBe('compile');
  expect(rnext.failure_class).toBe('compile_missing');
  expect(rnext.codes).toEqual(['compile_missing']);
  let rledger = fresh.ledger();
  expect(rledger.counts).toMatchObject({ total: 1, verified: 0, needs_compile: 1, needs_author: 0 });
  expect(rledger.drivers.wri.status).toBe('needs_compile');
  expect(rledger.drivers.wri.attempts).toBe(1);
  expect(fresh.exists(dir + '/migration.json')).toBe(false);
  expect(fresh.exists(dir + '/static')).toBe(false);
  expect(fresh.exists(dir + '/compile-wri.log')).toBe(false);
  expect(fresh.exists('logs/scan')).toBe(false);
  expect(fresh.exists('logs/ab-plan')).toBe(false);
  expect(fresh.exists('sdk/bsp/artinchip/include/drv/aic_drv_dsh_ab_native.h')).toBe(false);
  expect(fresh.exists(dir + '/plan.json')).toBe(false);

  // The following auto compiles the compile-ready row and keeps attempts at 1 for the new source_sig.
  const auto = await fresh.run();
  expect(auto).toContain('已排程 1 款');
  expect(auto).toContain('已核验 1/1');
  expect(nextOf(auto)).toBeNull();
  rledger = fresh.ledger();
  expect(rledger.drivers.wri.status).toBe('verified');
  expect(rledger.drivers.wri.attempts).toBe(1);
  expect(fresh.exists(dir + '/plan.json')).toBe(true);
  expect(fresh.exists('logs/ab-plan/wri.md')).toBe(true);
}, 90000);

// ===========================================================================
// Upgrades / copied-run robustness: legacy v1 header upgrade (custom preserved),
// SDK-local SCons selection for copied projects, and touch-only mtime changes.
// ===========================================================================
it('upgrades the legacy v1 header after backup, preserves custom headers, selects SDK-local SCons for copied projects, and trusts up-to-date objects on touch-only changes', async () => {
  // --- legacy v1 header: backed up + replaced, then handoff proceeds ---
  const legacy = workspace({ drivers: ['dma'] });
  const legacyText = '/* Added to migrated test TUs only. The A and B callbacks exercise different\n' +
    ' * hardware paths. */\n#ifndef AIC_DRV_DSH_AB_NATIVE_H\n#define AIC_DRV_DSH_AB_NATIVE_H\n' +
    '#define DSH_AB_EXPORT(name, a, b) int ab_##name##_a(void) { return a(); }\n#endif\n';
  legacy.write('sdk/bsp/artinchip/include/drv/aic_drv_dsh_ab_native.h', legacyText);
  const upgraded = await legacy.run();
  expect(upgraded).toContain('已核验 1/1');
  expect(upgraded).toContain('已备份到');
  expect(legacy.readText(dir + '/previous-header.h')).toBe(legacyText);
  const installedHeader = legacy.readText(dir + '/aic_drv_dsh_ab_native.h');
  expect(legacy.readText('sdk/bsp/artinchip/include/drv/aic_drv_dsh_ab_native.h')).toBe(installedHeader);
  expect(installedHeader).not.toBe(legacyText);
  expect(legacy.ledger().drivers.dma.status).toBe('verified');

  // --- genuinely custom header: still rejected and never overwritten ---
  const custom = workspace({ drivers: ['dma'] });
  custom.write('sdk/bsp/artinchip/include/drv/aic_drv_dsh_ab_native.h', '/* user authored custom header */\n');
  const rejected = await custom.run();
  expect(rejected).toContain('同名头文件内容不同');
  expect(rejected).toContain('逐款执行尚未完成');
  expect(custom.readText('sdk/bsp/artinchip/include/drv/aic_drv_dsh_ab_native.h')).toBe('/* user authored custom header */\n');
  expect(custom.exists('logs/hm2b/R1/driver-batch/previous-header.h')).toBe(false);
  expect(custom.exists(dir + '/ledger.json')).toBe(false);

  // --- copied project: a tmp/bin/scons wrapper pointing at the ORIGINAL tree is not run ---
  const copied = workspace({ drivers: ['wri'] });
  await copied.run(); // install assets
  copied.write('sdk/tools/env/tools/Python27/Lib/site-packages/scons/SCons/__init__.py', '');
  copied.write('tmp/bin/scons', '#!/bin/sh\nROOT=/root/work/d21x-clean-test\nexport PYTHONPATH=$ROOT/code/luban-lite-d21x/luban/luban-lite/tools/env/tools/Python27/Lib/site-packages/scons\n');
  copied.write('scons-check.mjs', [
    'import { sconsCommand } from "./' + dir + '/migrate.mjs";',
    'console.log("SCONS " + JSON.stringify(sconsCommand(process.argv[2])));',
  ].join('\n'));
  const envWithoutScons = { ...process.env };
  delete envWithoutScons.DSH_SCONS;
  const runCheck = async () => {
    const result = await execFileAsync(process.execPath, ['scons-check.mjs', 'sdk'], { cwd: copied.root, env: envWithoutScons });
    const line = String(result.stdout).split(/\r?\n/).find(item => item.startsWith('SCONS '));
    return JSON.parse(String(line).slice('SCONS '.length));
  };
  const foreign = await runCheck();
  expect(foreign.program).toBe('python3');
  expect(foreign.prefix).toEqual(['-c', 'import SCons.Script; SCons.Script.main()']);
  expect(foreign.env.PYTHONPATH.startsWith(copied.file('sdk/tools/env/tools/Python27/Lib/site-packages/scons'))).toBe(true);
  expect(foreign.env.PYTHONPATH).not.toContain('d21x-clean-test');
  // A wrapper that really belongs to this project is used as before.
  copied.write('tmp/bin/scons', '#!/bin/sh\nROOT=' + copied.root.replaceAll('\\', '/') + '\nexport PYTHONPATH=$ROOT/sdk/x\n');
  const local = await runCheck();
  expect(path.resolve(local.program)).toBe(path.resolve(copied.file('tmp/bin/scons')));

  // --- touch-only mtime change on a verified source: no recompile, stays verified ---
  const touched = workspace({ drivers: ['wri'] });
  await touched.run();
  const log = touched.file(dir + '/compile-wri.log');
  const beforeLog = { mtimeMs: fs.statSync(log).mtimeMs, text: fs.readFileSync(log, 'utf8') };
  const future = new Date(Date.now() + 60_000);
  fs.utimesSync(touched.file('sdk/bsp/artinchip/drv/wri/drv_wri.c'), future, future);
  fs.utimesSync(touched.file('sdk/bsp/examples/test-wri/test_wri_native.c'), future, future);
  const afterTouch = await touched.run();
  expect(afterTouch).toContain('已核验 1/1');
  expect(nextOf(afterTouch)).toBeNull();
  expect(fs.statSync(log).mtimeMs).toBe(beforeLog.mtimeMs);
  expect(fs.readFileSync(log, 'utf8')).toBe(beforeLog.text);
  const ledger = touched.ledger();
  expect(ledger.counts).toMatchObject({ total: 1, verified: 1, needs_compile: 0, needs_author: 0 });
  expect(ledger.drivers.wri.status).toBe('verified');
  expect(ledger.drivers.wri.codes).toEqual([]);
  expect(touched.read(dir + '/migration.json')[0].issues).toEqual([]);

  // A source content change still recompiles (object is actually refreshed).
  touched.write('sdk/bsp/artinchip/drv/wri/drv_wri.c', vendorSource('wri') + '/* improved */\n');
  const changed = await touched.run();
  expect(changed).toContain('已核验 1/1');
  expect(fs.statSync(log).mtimeMs).toBeGreaterThan(beforeLog.mtimeMs);
  expect(touched.ledger().drivers.wri.status).toBe('verified');
}, 120000);
