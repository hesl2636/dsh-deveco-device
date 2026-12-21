#!/usr/bin/env node
// Run the board portion of the image-bound migration plan via an existing serialhub.
import { randomUUID } from 'node:crypto';
import {
  appendFileSync, closeSync, fstatSync, mkdirSync, mkdtempSync, openSync, readFileSync,
  readdirSync, readSync, renameSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const usage = `用法：node skills/d21x-case-run/scripts/run-verification-plan.mjs --run-id <run_id>
       [--dry-run | --execute --lock-token <token>] [--hub-dir <dir>]
从工作区根执行。默认 --dry-run，不读写串口 hub；--execute 仅在授权且 cases 已激活时发送命令。`;
const responseLimit = 1024 * 1024;
const defaultTimeout = 30000;
const manualCommands = new Set(['mtop', 'top', 'pm', 'test_video_layer', 'test_uart', 'aicupg', 'reboot', 'reset']);
const marker = /^\[hub \d{2}:\d{2}:\d{2}\] >>> (.*)$/;
const hubError = /^\[hub \d{2}:\d{2}:\d{2}\] (?:serialhub start|opened |open failed|read error|write error|drop )/;
const executionError = /^(?:.*(?:(?:command|cmd) not found|unknown command)|\[(?:Filter|Skip|Resume)\].*not found|\[Failed\](?:\s|$)|\[Crash-Skip\].*count:\s*0*[1-9]|\[ResLeak\].*count:\s*0*[1-9]|failed count:\s*0*[1-9])/i;
let stopped = false;
let report;
let reportPath;

function check(ok, message) {
  if (!ok) throw new Error(message);
}

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

function options() {
  const { values } = parseArgs({ options: {
    'run-id': { type: 'string' }, 'hub-dir': { type: 'string' }, 'lock-token': { type: 'string' },
    'dry-run': { type: 'boolean' }, execute: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
  } });
  if (values.help) return values;
  check(/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(values['run-id'] ?? ''), '缺少或非法 --run-id');
  check(!(values['dry-run'] && values.execute), '--dry-run 不可与 --execute 同用');
  check(!values.execute || values['lock-token'], '--execute 必须提供当前 bench lock 的 --lock-token');
  return values;
}

async function loadPlan(args) {
  const runId = args['run-id'];
  const runDir = join('.hm2b', 'runs', runId);
  const platformPath = join(runDir, 'platform.json');
  process.env.HM2B_PLATFORM_FILE = resolve(platformPath);
  const gates = resolve('.drvport/platforms/d21x/checks');
  const { evidenceContract, imageFacts, loadDeclaration, loadEvidence } =
    await import(pathToFileURL(join(gates, 'd21x-gate-lib.mjs')));
  const { checkVerificationBuild } = await import(pathToFileURL(join(gates, 'gate-migration-verification.mjs')));
  const decl = loadDeclaration();
  const contract = evidenceContract(decl);
  check(contract.migrationVerification === true, '本轮平台未启用三层验证');
  function load(step) {
    const e = loadEvidence(step, decl, contract);
    check(e.run_id === runId, `${step} 证据不属于 ${runId}`);
    return e.facts;
  }
  const build = load('build');
  const imageSha = imageFacts(build, 'build.facts', contract);
  const { plan, board, level1 } = checkVerificationBuild(build);
  for (const test of [...board, ...level1]) {
    check(!manualCommands.has(test.command.split(' ')[0]), `${test.id} 不适用于同步、非交互的清单入口`);
  }
  const facts = { image: build.image, image_sha256: imageSha, verification_plan_sha256: build.verification_plan_sha256 };
  if (!args.execute) return { facts, mode: plan.mode, board, level1 };

  const ensureActive = () => {
    const state = readJson(join(runDir, 'state.json'));
    check(state.run_id === runId && state.status === 'running' && state.current_step_id === 'cases'
      && ['build', 'serial', 'burn'].every(id => state.steps.some(s => s.id === id && s.status === 'completed')),
    '仅可在 build/serial/burn 完成且当前 run 的 cases 已激活时实跑');
  };
  ensureActive();
  const serial = load('serial');
  const burn = load('burn');
  check(burn.image === build.image && burn.image_sha256 === imageSha, 'burn 与 build 的镜像不一致');
  check(typeof serial.port === 'string' && serial.port === burn.serial_port
    && Number.isInteger(Number(serial.baud)) && Number(serial.baud) > 0, 'serial 与 burn 的端口或波特率证据无效');
  check(typeof burn.boot_version === 'string' && new RegExp(contract.burn.bootStampPattern).test(burn.boot_version),
    'burn 缺有效构建戳');
  Object.assign(facts, { boot_version: burn.boot_version });
  return { facts, mode: plan.mode, board, level1, port: serial.port, baud: Number(serial.baud), ensureActive };
}

function connect(args, { port, baud, ensureActive }) {
  // 公共目录为本机实测默认值，可覆盖（--hub-dir / UART_HUB_DIR 环境变量）
  const dir = resolve(args['hub-dir'] ?? process.env.UART_HUB_DIR ?? '/mnt/c/Users/Public/uartlog');
  const queue = join(dir, 'queue');
  const live = join(dir, 'live.log');
  const statusPath = join(dir, 'status.txt');
  let pid;
  function ready() {
    check(!stopped, '运行已中断');
    ensureActive();
    const state = readJson('.drvport/bench-lock.json');
    const lock = state.locks?.[port];
    check(state.schema === 'hm2b.bench-lock/v1' && lock?.port === port && lock?.token === args['lock-token']
      && Date.parse(lock.expires_at) > Date.now(), `端口 ${port} 未持有效 bench lock`);
    check(Date.now() - statSync(statusPath).mtimeMs <= 15000, '串口 hub 心跳过期');
    const status = Object.fromEntries(readFileSync(statusPath, 'utf8').trim().split(/\r?\n/)
      .map(line => /^([^=]+)=(.*)$/.exec(line)?.slice(1)).filter(Boolean));
    check(status.open === '1' && status.com === port && Number(status.baud) === baud && /^\d+$/.test(status.pid ?? ''),
      '串口 hub 未打开，或端口/波特率不是本轮证据所绑定的通道');
    pid ??= status.pid;
    check(status.pid === pid, '串口 hub 已重启；本轮停止');
  }
  const claim = join(dir, '.verification-plan.lock');
  function acquire() {
    ready();
    mkdirSync(claim);
    return () => rmSync(claim, { recursive: true, force: true });
  }
  async function exchange(command, log, timeoutMs) {
    ready();
    check(!readdirSync(queue).some(name => name.endsWith('.cmd')), 'hub 队列非空，请独占通道后再运行');
    const name = join(queue, `verify-${randomUUID()}`);
    const fd = openSync(live, 'r');
    try {
      const origin = fstatSync(fd);
      check(origin.isFile(), 'hub live.log 不是文件');
      let offset = origin.size;
      writeFileSync(log, '', { flag: 'wx' });
      writeFileSync(`${name}.tmp`, `${command}\n`, { flag: 'wx' });
      renameSync(`${name}.tmp`, `${name}.cmd`);
      const deadline = performance.now() + timeoutMs;
      let received = Buffer.alloc(0);
      while (performance.now() < deadline) {
        const current = statSync(live);
        check(current.dev === origin.dev && current.ino === origin.ino && current.size >= offset,
          'hub live.log 已轮转或截断；不能可靠归属回显');
        const available = current.size - offset;
        if (available > 0) {
          const chunk = Buffer.alloc(Math.min(available, 65536));
          const n = readSync(fd, chunk, 0, chunk.length, offset);
          offset += n;
          const bytes = chunk.subarray(0, n);
          appendFileSync(log, bytes);
          check(received.length + n <= responseLimit, '单条命令回显超过 1 MiB；停止以保留可靠证据');
          received = Buffer.concat([received, bytes]);
          const lines = received.toString('utf8').split(/\r\n|\n|\r/).map(line => line.trim());
          const completed = lines.slice(0, -1);
          check(!completed.some(line => hubError.test(line)), 'hub 报通道异常或重启');
          const sent = completed.map((line, i) => ({ i, cmd: marker.exec(line)?.[1] })).filter(x => x.cmd !== undefined);
          check(sent.length === 0 || (sent.length === 1 && sent[0].cmd === command), '检测到其他串口命令；停止以免串用例');
          if (sent.length === 1) {
            const promptAt = lines.findIndex((line, i) => i > sent[0].i && line === 'aic />');
            if (promptAt !== -1) {
              ready();
              return lines.slice(sent[0].i + 1, promptAt).filter(line => line !== command && !line.startsWith('[hub '));
            }
          }
        }
        ready();
        await delay(100);
      }
      throw Object.assign(new Error(`等待 ${command} 的 hub 发送标记和完成提示符超时`), { result: 'TIMEOUT' });
    } finally {
      closeSync(fd);
      // Cancel only our own still-pending file, never another client’s commands.
      rmSync(`${name}.tmp`, { force: true });
      rmSync(`${name}.cmd`, { force: true });
    }
  }
  return { acquire, exchange };
}

function groups(tests, coalesce) {
  const out = [];
  for (const [i, test] of tests.entries()) {
    if (coalesce && out.at(-1)?.command === test.command) out.at(-1).indexes.push(i);
    else out.push({ command: test.command, indexes: [i] });
  }
  return out;
}

async function main() {
  const args = options();
  if (args.help) return console.log(usage);
  const ctx = await loadPlan(args);
  const summary = { run_id: args['run-id'], mode: ctx.mode, ...ctx.facts };
  if (!args.execute) {
    const describe = (items) => items.map(({ id, command, timeout_ms }) => ({ id, command, timeout_ms: timeout_ms ?? defaultTimeout }));
    return console.log(JSON.stringify({ status: 'NOT_RUN', ...summary, specialized: describe(ctx.board), xts_level1: describe(ctx.level1) }, null, 2));
  }

  const logRoot = join('logs', 'hm2b', args['run-id']);
  mkdirSync(logRoot, { recursive: true });
  const out = relative(process.cwd(), mkdtempSync(join(logRoot, 'cases-plan-')));
  reportPath = join(out, 'result.json');
  const results = (tests) => tests.map(({ id }) => ({ id, status: 'NOT_RUN' }));
  report = {
    schema: 'drvport.verification-run/v1', run_id: summary.run_id, mode: summary.mode, status: 'INCOMPLETE',
    facts: { ...ctx.facts, specialized: results(ctx.board), xts_level1: results(ctx.level1) },
  };
  const { acquire, exchange } = connect(args, ctx);
  const release = acquire();
  try {
    const versionLog = join(out, 'version.log');
    report.facts.version_log = versionLog;
    const version = await exchange('version', versionLog, 10000);
    check(version.some(line => line.includes(ctx.facts.boot_version)) && !version.some(line => executionError.test(line)),
      '板上 version 与本轮 burn 构建戳不符；未执行计划');
    for (const [key, tests] of [['specialized', ctx.board], ['xts_level1', ctx.level1]]) {
      for (const { command, indexes } of groups(tests, key === 'xts_level1')) {
        const log = join(out, `${key}-${indexes[0] + 1}.log`);
        const picked = indexes.map(i => tests[i]);
        const entries = indexes.map(i => report.facts[key][i]);
        try {
          const lines = await exchange(command, log, Math.max(...picked.map(c => c.timeout_ms ?? defaultTimeout)));
          const commandsFailed = lines.some(line => executionError.test(line));
          for (const [i, test] of picked.entries()) {
            const ok = !commandsFailed && !(test.fail_lines ?? []).some(line => lines.includes(line.trim()))
              && lines.includes(test.pass_line.trim());
            Object.assign(entries[i], { status: ok ? 'PASS' : 'FAIL', log });
          }
        } catch (error) {
          for (const entry of entries) Object.assign(entry, { status: error.result ?? 'ERROR', log });
          throw error;
        }
        check(entries.every(entry => entry.status === 'PASS'), `命令 ${command} 未满足 ${entries.filter(e => e.status !== 'PASS').map(e => e.id).join('、')} 的判据`);
      }
    }
  } finally {
    release();
  }
  report.status = 'COMPLETE';
}

for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => { stopped = true; });
try {
  await main();
} catch (error) {
  if (report) report.error = error.message;
  console.error(`run-verification-plan: ${error.message}`);
  process.exitCode = 1;
} finally {
  if (reportPath) {
    writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, { flag: 'wx' });
    console.log(reportPath);
  }
}
