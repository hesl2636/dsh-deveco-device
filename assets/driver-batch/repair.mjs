// hm2b has no in-place rewind of an accepted step. Use its session-scoped
// pause + baseline branch, keeping the original snapshots and event log.
import fs from 'node:fs';
import { check, execute, exists, json, write } from './common.mjs';

export function restartMigration(ctx, reason) {
  ctx.ensureActive();
  check(ctx.state.workflow_id === 'atomic-drvport' && !ctx.state.target_drivers?.length &&
    /^R\d{8}T\d{6}Z-[a-f0-9]{6}$/.test(ctx.id) && exists('.hm2b/bin/hm2b.js'), reason);
  check(!exists(ctx.dir + '/recovery.json'), reason + '。已自动回退过一次，请核对修复工作单，禁止循环创建运行');
  const runner = (...args) => JSON.parse(execute(process.execPath, [
    '.hm2b/bin/hm2b.js', ...args, '--session-id', ctx.sid, '--json',
  ], { timeout: 90000 }));
  const before = runner('status');
  check(before.run_id === ctx.id && before.step?.id === ctx.step, '会话已切换，停止回退');
  const paused = runner('pause', '--reason-code', 'code_failure', '--note', reason);
  check(paused.ok && paused.run_id === ctx.id, '无法安全保存当前进度');
  let next;
  try {
    next = runner('run', '--reuse-baseline', ctx.id,
      ...(Object.keys(ctx.state.local_gates_sha256 ?? {}).length ? ['--allow-local-gates'] : []));
    check(next.ok && next.step?.id === 'driver-port' && next.session_id === ctx.sid &&
      /^R\d{8}T\d{6}Z-[a-f0-9]{6}$/.test(next.run_id) && next.run_id !== ctx.id, '回退未进入 driver-port');
  } catch (error) {
    if (runner('status').run_id === ctx.id) runner('resume');
    throw new Error(reason + '。基线回退失败 ' + error.message);
  }
  const dir = 'logs/hm2b/' + next.run_id + '/driver-batch';
  fs.mkdirSync(dir, { recursive: true });
  // Copy only the installed executor, never evidence, ledgers or outcomes.
  for (const name of fs.readdirSync(ctx.dir)) {
    if (/^[\w-]+\.(?:mjs|h|c)$/.test(name)) fs.copyFileSync(ctx.dir + '/' + name, dir + '/' + name);
  }
  write(dir + '/binding.json', { id: next.run_id, sid: ctx.sid });
  write(dir + '/recovery.json', { from: ctx.id, step: ctx.step, reason });
  console.log('已保留原运行 ' + ctx.id + '，仅复用其前 12 步，切回 ' + next.run_id + ' driver-port：' + reason);
  console.log(execute(process.execPath, [dir + '/main.mjs', '--auto'], { timeout: 1500000 }));
  throw new Error('请按新运行 ' + next.run_id + ' 的工作单修复并提交 driver-port，随后重建、烧录、复测，禁止继续旧提交');
}
