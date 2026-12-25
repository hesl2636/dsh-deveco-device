/**
 * gate-native-cases.mjs — d21x cases 步骤门禁（route N 原生）。
 *
 * 用法：node .drvport/platforms/d21x/checks/gate-native-cases.mjs cases
 * 只读：A/B 两板用例执行记录逐条复核——命令回显必须在两侧日志里，
 * 快照必须成对出现且都存在。成功不写 stdout；失败写一行 stderr 并退出 1。
 *
 * 命令回显契约（P0-1）：
 * - 新证据带 a_cmd/b_cmd（两侧实际入口命令）：要求各自日志里出现完整的
 *   回显行（整行 trim 后等于命令，允许可选 `aic /> ` 提示符前缀），并出现
 *   串口发送标记行 `[hub HH:MM:SS] >>> <命令>`；a_cmd 与 b_cmd 必须不同。
 * - cmd（兼容旧签名包的共同回显标记）若给出，仍要求两侧日志都包含它。
 * - 旧证据只带 cmd：保持原判据（两侧日志包含 cmd），不额外要求 a_cmd/b_cmd。
 */
import {
  arr, evidenceContract, file, finish, loadDeclaration, loadEvidence, need,
  readText, stepArg, str,
} from './d21x-gate-lib.mjs';
import { checkVerificationCases } from './gate-migration-verification.mjs';

const STEP = 'cases';
const PROTOCOLS = Object.freeze(['dsh', 'legacy']);

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 整行 trim 后等于命令（允许可选 `aic /> ` 提示符前缀）；发送标记行本身不算回显。 */
function echoLinePresent(text, command) {
  return text.split(/\r?\n/).some((line) => {
    const trimmed = line.trim();
    if (trimmed === command) return true;
    if (!trimmed.startsWith('aic />')) return false;
    return trimmed.slice('aic />'.length).trimStart() === command;
  });
}

/** 串口发送标记行：`[hub HH:MM:SS] >>> <命令>`，必须独占一行。 */
function sendMarkerPresent(text, command) {
  const pattern = new RegExp('^\\[hub \\d\\d:\\d\\d:\\d\\d\\] >>> ' + escapeRegExp(command) + '\\s*$', 'm');
  return pattern.test(text);
}

finish(STEP, () => {
  stepArg(STEP);
  const declaration = loadDeclaration();
  const contract = evidenceContract(declaration);
  const evidence = loadEvidence(STEP, declaration, contract);
  const f = evidence.facts;
  const runs = arr(f.ab_runs, 'facts.ab_runs');
  for (const [index, run] of runs.entries()) {
    const label = `facts.ab_runs[${index}]`;
    str(run?.driver, `${label}.driver`);
    const aLog = readText(run?.a_log, `${label}.a_log`);
    const bLog = readText(run?.b_log, `${label}.b_log`);
    if (run?.protocol !== undefined) {
      need(typeof run.protocol === 'string' && PROTOCOLS.includes(run.protocol),
        `${label}.protocol 只允许 ${PROTOCOLS.join('/')}，实得 ${JSON.stringify(run.protocol)}`);
    }
    const hasACmd = run?.a_cmd !== undefined;
    const hasBCmd = run?.b_cmd !== undefined;
    need(hasACmd === hasBCmd, `${label} 的 a_cmd/b_cmd 必须成对给出（A/B 两侧实际命令）`);
    const cmd = run?.cmd === undefined ? '' : str(run.cmd, `${label}.cmd`).trim();
    need(cmd !== '' || hasACmd,
      `${label} 缺命令回显判据：须给 cmd（兼容旧证据）或 a_cmd/b_cmd（新证据）`);
    // 旧签名包兼容：只带 cmd 的历史证据仍按原判据校验（两侧日志包含 cmd）。
    if (cmd !== '') {
      need(aLog.includes(cmd), `${label}.a_log 缺少命令回显：${cmd}`);
      need(bLog.includes(cmd), `${label}.b_log 缺少命令回显：${cmd}`);
    }
    if (hasACmd) {
      const aCmd = str(run.a_cmd, `${label}.a_cmd`).trim();
      const bCmd = str(run.b_cmd, `${label}.b_cmd`).trim();
      need(aCmd !== bCmd,
        `${label} 的 a_cmd 与 b_cmd 不能相同：A/B 必须是两个不同的入口命令（实得 ${JSON.stringify(aCmd)}）`);
      need(echoLinePresent(aLog, aCmd), `${label}.a_log 缺少完整命令回显行：${aCmd}`);
      need(echoLinePresent(bLog, bCmd), `${label}.b_log 缺少完整命令回显行：${bCmd}`);
      need(sendMarkerPresent(aLog, aCmd), `${label}.a_log 缺少串口发送标记行：[hub HH:MM:SS] >>> ${aCmd}`);
      need(sendMarkerPresent(bLog, bCmd), `${label}.b_log 缺少串口发送标记行：[hub HH:MM:SS] >>> ${bCmd}`);
    }
    const hasA = run?.snap_a != null;
    const hasB = run?.snap_b != null;
    need(hasA === hasB, `${label}（${run.driver}/${cmd || run.a_cmd}）快照必须成对（snap_a/snap_b 只给了其一）`);
    if (hasA) {
      file(run.snap_a, `${label}.snap_a`);
      file(run.snap_b, `${label}.snap_b`);
    }
  }
  if (contract.migrationVerification === true) checkVerificationCases(evidence, declaration, contract);
});
