import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';
import { afterEach, expect, it } from 'vitest';
import { runDriverBatch } from '../src/drvport/driver-batch.js';

const workspaces: string[] = [];
afterEach(() => {
  for (const root of workspaces.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

const dir = 'logs/hm2b/R1/driver-batch';
const names = [
  'audio cap display dma ge i2c i2s mtop psadc pwm rtc sdmc tsen uart ve wdt wri',
  'adcim can ce cir dce dvp efuse epwm gpai gpio hrtimer mac pm qep rtp spienc syscfg',
  'qspi spi spinand spinor',
];
const drivers = names.flatMap((s,i) => s.split(' ').map((driver,j) =>
  ({ driver, verify: 'T' + (i+1), class: 'C' + (j % 4) })));

function workspace() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-batch-'));
  workspaces.push(root);
  const target = { mode: 'local', linuxWorkdir: root, hostWorkspaceDir: root, source: 'local' } as const;
  const file = (p: string) => path.join(root,p);
  const write = (p: string, data: unknown) => {
    fs.mkdirSync(path.dirname(file(p)),{ recursive: true });
    fs.writeFileSync(file(p), typeof data === 'string' ? data : JSON.stringify(data));
  };
  const read = (p: string) => JSON.parse(fs.readFileSync(file(p),'utf8'));
  const evidence = (step: string, facts: unknown) => write('.drvport/evidence/' + step + '.json',
    { step, run_id: 'R1', platform: 'd21x', facts });
  const state = (current_step_id: string, target_drivers?: string[]) => write('.hm2b/runs/R1/state.json',
    { run_id: 'R1', session_id: 's1', platform: 'd21x', status: 'running', current_step_id, target_drivers,
      steps: ['build','serial','burn'].map(id => ({ id, status: 'completed' })) });
  state('driver-port');
  write('.hm2b/latest.json', { runs: { s1: { active_run_id: 'R1' } } });
  write('.hm2b/runs/R1/platform.json', { evidence: { nativeSurvey: {
    masterData: Object.fromEntries(drivers.map(row => [row.driver,row])),
  } } });
  write('.drvport/native-inventory.json', { drivers, drv_dir: 'sdk/bsp/artinchip/drv' });
  write('.drvport/native-rewrite-plans.json',drivers.map(({driver}) => ({ driver, outputs: [
    'bsp/artinchip/drv/' + driver + '/drv_' + driver + '_native.c',
    'bsp/examples/test-' + driver + '/test_' + driver + '_native.c',
  ] })));
  for (const {driver} of drivers) write('sdk/bsp/artinchip/drv/' + driver + '/drv_' + driver + '.c', 'rt_device_t d;');
  for (const name of ['native-purity','tools-lib','hal-seq-diff','native-static-check']) {
    write('.drvport/platforms/d21x/tools/' + name + '.mjs','export {};');
  }
  return { root,target,write,read,file,evidence,state };
}

it('dispatches from the full inventory, respects session and --drivers, preserves authored plans',async () => {
  const {target,read,write,file,state} = workspace();
  write('logs/ab-plan/dma.md','custom');
  expect(await runDriverBatch(target,'other')).toBeNull();
  expect(fs.existsSync(file(dir))).toBe(false);
  expect(await runDriverBatch(target,'s1')).toContain('已排程 38 款');
  expect(read(dir+'/migration.json')).toHaveLength(38);
  expect(fs.readdirSync(file('logs/ab-plan'))).toHaveLength(38);
  expect(fs.readFileSync(file('logs/ab-plan/dma.md'),'utf8')).toBe('custom');
  state('driver-port',['dma','wri']);
  expect(await runDriverBatch(target,'s1')).toContain('已排程 2 款');
  expect(read(dir+'/plan.json').rows.map((r:{driver:string}) => r.driver)).toEqual(['wri','dma']);
  state('driver-port',['adcim']);
  expect(await runDriverBatch(target,'s1')).toContain('已排程 1 款');
  expect(read(dir+'/plan.json').rows[0].probe.a).toBe('ab_adcim_a');
  state('driver-port',['missing']);
  expect(await runDriverBatch(target,'s1')).toContain('驱动范围有误');
});

it('runs 38 tiered jobs, continues past a bad command, resumes one pair, rechecks changed logs and compares', async () => {
  const {root,target,read,write,file,state,evidence} = workspace();
  write('sdk/bsp/examples/test-dma/test_dma_native.c','DSH_AB_EXPORT(dma_boundary, a_boundary, b_boundary);');
  expect(await runDriverBatch(target,'s1')).toContain('已排程 38 款');
  const variant = 'd21x_d211db-v3-nand_rt-thread_liteos_native';
  const out = 'sdk/output/' + variant;
  const image = out + '/images/d21x_product.img';
  const hash = createHash('sha256').update('img').digest('hex');
  write(image,'img');
  const mainElf = out + '/images/d21x.elf', mainMap = out + '/images/d21x.map', mainDef = 'firmware.defconfig';
  const mainDefText = 'CONFIG_PRJ_DEFCONFIG_FILENAME="d21x_d211db-v3-nand_rt-thread_liteos_native_defconfig"\n';
  write(mainElf, 'main-elf'); write(mainMap, 'main-map'); write(mainDef, mainDefText);
  const build = { image, sha256: hash, verification_plan_sha256: 'frozen',
    elf: mainElf, elf_sha256: createHash('sha256').update('main-elf').digest('hex'),
    map: mainMap, map_sha256: createHash('sha256').update('main-map').digest('hex'),
    defconfig: mainDef, defconfig_sha256: createHash('sha256').update(mainDefText).digest('hex') };
  // Exercise the same clean-output transaction used by real full builds.
  write('sdk/.config', mainDefText);
  write('scons.mjs', [
    'import fs from "node:fs";',
    'const d="output/' + variant + '/images/";',
    'if(fs.existsSync(d))throw Error("reused stale output");',
    'fs.mkdirSync(d,{recursive:true});',
    'for(const [f,v] of Object.entries({"d21x_product.img":"img","d21x.elf":"main-elf","d21x.map":"main-map"}))fs.writeFileSync(d+f,v);',
    'console.log("LINK main");',
  ].join('\n'));
  write('nm.mjs','console.log("1234 T main")');
  write('link.mjs', [
    'import {ensureLinked} from "./' + dir + '/rebuild.mjs";',
    'import {json} from "./' + dir + '/common.mjs";',
    'const dir="' + dir + '";',
    'ensureLinked({dir,id:"R1",ensureActive(){}},json(dir+"/plan.json"));',
  ].join('\n'));
  await promisify(execFile)(process.execPath,['link.mjs'],{cwd:root,env:{...process.env,DSH_SCONS:file('scons.mjs'),DSH_NM:file('nm.mjs')}});
  const linked = read(dir+'/build/relink.json');
  expect(linked.sha256).toBe(hash);
  expect(fs.readdirSync(file(dir+'/build')).some(n => n.startsWith('previous-'))).toBe(true);
  evidence('build',{...build,...linked});
  evidence('burn',{image, image_sha256: hash, boot_version: 'version-1', serial_port: 'COM7',
    shell_probe: {bytes: 10}, boot_log: 'logs/boot.log'});
  write('logs/boot.log', 'version-1\n' + names[2].split(' ').map(d => 'DSH_CHAIN ' + d + ' mini-native 42').join('\n'));
  evidence('serial',{port: 'COM7', baud: 115200});
  evidence('driver-port',{batch:'union'});
  const migration = drivers.map(({driver}) => ({driver, issues: [], purity: {verdict: 'PASS',nm_output: 'test.nm'}}));
  write(dir+'/cases/migration.json',migration);
  write('.drvport/platforms/d21x/tools/ab-judge.mjs',[
    'export function judgeL1(a,b,opts){',
    ' const keep = s => s.split("\\n").filter(l=>!opts.ignorePatterns.some(p=>new RegExp(p).test(l))).join("\\n");',
    ' return {verdict:keep(a)===keep(b)?"PASS":"FAIL",lines_a:3,lines_b:3}; }',
    'export function judgeL2(a,b){return {verdict:a===b?"PASS":"FAIL",keys_common:1}}',
  ].join('\n'));
  write('skills/d21x-case-run/scripts/run-verification-plan.mjs',
    'console.log(JSON.stringify(' + JSON.stringify({image_sha256:hash,verification_plan_sha256:'frozen',specialized:[],xts_level1:[]}) + '));');
  write('.drvport/checks/bench-lock.mjs',[
    'import fs from "node:fs";',
    'const lock = { token:"token",port:"COM7",expires_at:new Date(Date.now()+100000).toISOString() };',
    'fs.writeFileSync(".drvport/bench-lock.json",JSON.stringify({locks:process.argv[2]==="release"?{}:{COM7:lock}}));',
    'console.log(JSON.stringify(lock));',
  ].join('\n'));
  // Exercise the actual serial transport and collector with an isolated queue.
  write('collect.mjs',[
    'import {collect} from "./' + dir + '/verify.mjs";',
    'import {json,active} from "./' + dir + '/common.mjs";',
    'const dir="' + dir + '",ensureActive=()=>active("s1","R1","cases");',
    'await collect({dir,id:"R1",state:ensureActive(),ensureActive},json(dir+"/plan.json"),json(dir+"/cases/migration.json"));',
  ].join('\n'));
  write('hub/live.log','');
  write('hub/status.txt','open=1\ncom=COM7\nbaud=115200\npid=77\n');
  const queue = file('hub/queue');
  fs.mkdirSync(queue);
  const commands: string[] = [];
  let fail = 'ab_audio_b';
  let changedEvent = '';
  let version = 'unrelated';
  const hub = setInterval(() => {
    for (const entry of fs.readdirSync(queue).filter(n=>n.endsWith('.cmd'))) {
      const p = path.join(queue,entry);
      const command = fs.readFileSync(p,'utf8').trim();
      fs.unlinkSync(p);
      commands.push(command);
      const d = command.slice(3,-2);
      const reply = command === 'version' ? version : command === fail ? 'unknown command' :
        'DSH_RESULT ' + d + ' ok\nDSH_SNAP ' + d + ' 42\nDSH_EVENT ' + d + (changedEvent === command ? ' 2' : ' 1');
      fs.appendFileSync(file('hub/live.log'),'\n[hub 00:00:00] >>> ' + command + '\n' + command + '\n' + reply + '\naic />');
    }
  },10);
  const run = () => promisify(execFile)(process.execPath,['collect.mjs'],{cwd:root,env:{...process.env,UART_HUB_DIR:file('hub')}});
  try {
    state('cases');
    await expect(run()).rejects.toThrow(/串口版本/);
    expect(commands.splice(0)).toEqual(['version']);
    version='version-1';
    await expect(run()).rejects.toThrow(/audio/);
    expect(commands).toContain('ab_dma_boundary_b');
    expect(commands.splice(0)).toHaveLength(37);
    const progress = read(dir+'/progress.json');
    expect(Object.keys(progress.rows)).toHaveLength(38);
    expect(progress.rows.audio.status).toBe('retry');
    expect(progress.rows.spinor.boot_log).toBe('logs/boot.log');
    expect(read('.drvport/bench-lock.json').locks).toEqual({});
    fail='';
    await run();
    expect(commands.splice(0)).toEqual(['version','ab_audio_a','ab_audio_b']);
    expect(read('.drvport/evidence/cases.json').facts.ab_runs).toHaveLength(18);
    const casesBefore = fs.readFileSync(file('.drvport/evidence/cases.json'),'utf8');
    write(progress.rows.wdt.scenarios.wdt.pair.b_log,'changed');
    changedEvent='ab_wdt_b';
    // A non-equivalent pair is judged before cases is published, remeasured
    // once in the same invocation, and still refuses to publish when the board
    // output stays inconsistent.
    await expect(run()).rejects.toThrow(/wdt/);
    expect(commands.splice(0)).toEqual(['version','ab_wdt_a','ab_wdt_b','ab_wdt_a','ab_wdt_b']);
    expect(read(dir+'/progress.json').rows.wdt.status).toBe('retry');
    expect(fs.existsSync(file(dir+'/retry-wdt.json'))).toBe(true);
    expect(fs.readFileSync(file('.drvport/evidence/cases.json'),'utf8')).toBe(casesBefore);
    expect(fs.existsSync(file('.drvport/evidence/green-compare.json'))).toBe(false);
    // Stable output again: the pending retry pair is remeasured, cases is
    // published and green-compare re-judges the same logs successfully.
    changedEvent='';
    await run();
    expect(commands.splice(0)).toEqual(['version','ab_wdt_a','ab_wdt_b']);
    expect(fs.existsSync(file(dir+'/retry-wdt.json'))).toBe(false);
    expect(fs.readFileSync(file('.drvport/evidence/cases.json'),'utf8')).not.toBe(casesBefore);
    const cases = read('.drvport/evidence/cases.json');
    write('check-cases.mjs', [
      'import {verifyCases,checkDraft} from "./' + dir + '/run-proof.mjs";',
      'import {json} from "./' + dir + '/common.mjs";',
      'const ctx={dir:"' + dir + '",id:"R1",step:"cases"};',
      'checkDraft(ctx);verifyCases(ctx,json(ctx.dir+"/plan.json"));',
    ].join('\n'));
    const validate = () => promisify(execFile)(process.execPath,['check-cases.mjs'],{cwd:root});
    await validate();
    evidence('cases',{...cases.facts,ab_runs:[]});
    await expect(validate()).rejects.toThrow(/A\/B/);
    evidence('cases',{...cases.facts,version_log:'logs/hm2b/previous/burn/log'});
    await expect(validate()).rejects.toThrow(/历史运行/);
    write('.drvport/evidence/cases.json',cases);
    const goodProgress = read(dir+'/progress.json');
    write(dir+'/progress.json',{...goodProgress,rows:{...goodProgress.rows,ve:{status:'retry'}}});
    await expect(validate()).rejects.toThrow(/ve 板测未完成/);
    write(dir+'/progress.json',goodProgress);
    const archive = (step: string) => write('.hm2b/runs/R1/evidence/'+step+'.json',read('.drvport/evidence/'+step+'.json'));
    for (const step of ['driver-port','serial','build','burn','cases']) archive(step);
    evidence('driver-port',{batch:'union',blocked_drivers:[{ driver:'ve' }]});
    state('green-compare');
    expect(await runDriverBatch(target,'s1')).toContain('已生成 .drvport/evidence/green-compare.json');
    expect(read('.drvport/evidence/green-compare.json').facts.equivalence).toHaveLength(18);
    const { createMiniNativeFixture } = await import(pathToFileURL(path.resolve('assets/driver-batch/t3.mjs')).href) as {
      createMiniNativeFixture: (ctx: { root: string; id: string; dir: string }, options?: Record<string, unknown>) => unknown;
    };
    createMiniNativeFixture({ root, id: 'R1', dir }, { bootVersion: 'Dec 24 2026 10:30:00' });
    expect(read('.drvport/evidence/driver-port.json').facts).toEqual({batch:'union'});
    archive('green-compare');
    state('closeout');
    write('.drvport/GOAL.md','| driver | batch | 纯度 | 等价 | 终态 |\n|---|---|---|---|---|\n| dma | C0 | pending | 待板上 A/B | pending |\n');
    expect(await runDriverBatch(target,'s1')).toContain('已汇总逐款验收表');
    expect(read('.drvport/native-final-state.json').drivers).toHaveLength(38);
    evidence('closeout',{final:false});
    expect(await runDriverBatch(target,'s1',undefined,{prepareStep:'closeout'})).toBeNull();
    const stale = read('.drvport/native-final-state.json');
    stale.drivers[0].verdict = 'SKIP';
    write('.drvport/native-final-state.json',stale);
    expect(await runDriverBatch(target,'s1',undefined,{prepareStep:'closeout'})).toContain('终态表与本轮逐款采集不一致');
    expect(fs.readFileSync(file('.drvport/GOAL.md'),'utf8')).toContain('| dma | C0 | PASS | PASS | PASS |');
  } finally { clearInterval(hub); }
},30000);
