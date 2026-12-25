/**
 * gate-native-ab.mjs — d21x green-compare 步骤门禁（route N 原生）。
 *
 * 用法：node .drvport/platforms/d21x/checks/gate-native-ab.mjs green-compare
 * 只读：L1/L2 用 ../tools/ab-judge.mjs 的纯函数（judgeL1/judgeL2）对记录逐条
 * 复核——L1 结论必须与重算一致，L2 声 PASS 必须双快照在位且重算等价，
 * L3 以 judge_log 留痕。成功不写 stdout；失败写一行 stderr 并退出 1。
 *
 * 归一化回放契约（P0-2）：
 * - 每条 equivalence 必须显式携带 ignore_patterns 与 volatile_patterns 数组
 *   （可为 []）；平台用这两组数组原样重算 judgeL1，记录 l1 必须与重算一致。
 * - judge_log 里序列化的 normalization 必须与 equivalence 的生效规则逐项相同，
 *   且其记录的 l1/l2/l3 结论与 equivalence 一致——回放规则不能分叉。
 * - l1_rules_sha256 存在时必须是同两组规则（顺序敏感）的 SHA-256。
 */
import { createHash } from 'node:crypto';
import {
  arr, evidenceContract, fail, finish, loadDeclaration, loadEvidence, need,
  readText, stepArg, str,
} from './d21x-gate-lib.mjs';
import { judgeL1, judgeL2 } from '../tools/ab-judge.mjs';

const STEP = 'green-compare';
const L1_RESULTS = Object.freeze(['PASS', 'FAIL']);
const L23_RESULTS = Object.freeze(['PASS', 'N/A']);

function patternsOf(value, label, where) {
  need(Array.isArray(value), `${where}.${label} 必须是数组（可为 []，但必须显式给出）`);
  return value.map((item, i) => {
    need(typeof item === 'string' && item.trim() !== '', `${where}.${label}[${i}] 为空`);
    try {
      return new RegExp(item);
    } catch (error) {
      fail(`${where}.${label}[${i}] 不是合法正则：${item}（${error.message}）`);
    }
  });
}

function rulesSha256(ignorePatterns, volatilePatterns) {
  return createHash('sha256')
    .update(JSON.stringify({ ignore_patterns: ignorePatterns, volatile_patterns: volatilePatterns }))
    .digest('hex');
}

finish(STEP, () => {
  stepArg(STEP);
  const declaration = loadDeclaration();
  const contract = evidenceContract(declaration);
  const evidence = loadEvidence(STEP, declaration, contract);
  const f = evidence.facts;
  need(f.all_pass === true, 'facts.all_pass 必须为 true');
  const entries = arr(f.equivalence, 'facts.equivalence');
  for (const [index, e] of entries.entries()) {
    const label = `facts.equivalence[${index}]`;
    str(e?.driver, `${label}.driver`);
    str(e?.scenario, `${label}.scenario`);
    const where = `${label}（${e.driver}/${e.scenario}）`;
    const aText = readText(e?.a_log, `${where}.a_log`);
    const bText = readText(e?.b_log, `${where}.b_log`);
    const volatileRaw = e?.volatile_patterns;
    const ignoreRaw = e?.ignore_patterns;
    const volatilePatterns = patternsOf(volatileRaw, 'volatile_patterns', where);
    const ignorePatterns = patternsOf(ignoreRaw, 'ignore_patterns', where);
    need(L1_RESULTS.includes(e?.l1),
      `${where}.l1 必须是 ${L1_RESULTS.join('/')}，实得 ${JSON.stringify(e?.l1)}`);
    const l1 = judgeL1(aText, bText, { volatilePatterns, ignorePatterns });
    need((l1.verdict === 'PASS') === (e.l1 === 'PASS'),
      `${where}的 L1 复核结论与记录不一致：judgeL1=${l1.verdict}，记录=${e.l1}` +
      (l1.first_diff === null
        ? ''
        : `（首差第 ${l1.first_diff.line} 行：A=${l1.first_diff.a ?? '无此行'}｜B=${l1.first_diff.b ?? '无此行'}）`));
    need(L23_RESULTS.includes(e?.l2),
      `${where}.l2 必须是 ${L23_RESULTS.join('/')}，实得 ${JSON.stringify(e?.l2)}`);
    if (e.l2 === 'PASS') {
      const snapAText = readText(e?.snap_a, `${where}.snap_a`);
      const snapBText = readText(e?.snap_b, `${where}.snap_b`);
      const l2 = judgeL2(snapAText, snapBText);
      need(l2.verdict === 'PASS',
        `${where} 的 L2 快照复核不等价：缺 [${l2.keys_missing.join(', ')}]｜多 [${l2.keys_extra.join(', ')}]｜差异 [${l2.key_diffs.map((d) => `${d.key}: A=${d.a} vs B=${d.b}`).join('；')}]`);
    }
    need(L23_RESULTS.includes(e?.l3),
      `${where}.l3 必须是 ${L23_RESULTS.join('/')}，实得 ${JSON.stringify(e?.l3)}`);
    const judgeLogText = readText(e?.judge_log, `${where}.judge_log`);
    let judgeLog;
    try {
      judgeLog = JSON.parse(judgeLogText);
    } catch (error) {
      fail(`${where}.judge_log 不是合法 JSON：${error.message}`);
    }
    need(judgeLog !== null && typeof judgeLog === 'object' && !Array.isArray(judgeLog),
      `${where}.judge_log 必须是 JSON 对象（需含 normalization 与结论）`);
    const normalization = judgeLog.normalization;
    need(normalization !== null && typeof normalization === 'object' && !Array.isArray(normalization),
      `${where}.judge_log 缺 normalization（实际生效的 ignore_patterns/volatile_patterns 必须与结论一并序列化）`);
    need(Array.isArray(normalization.ignore_patterns) && Array.isArray(normalization.volatile_patterns),
      `${where}.judge_log.normalization 必须显式含 ignore_patterns 与 volatile_patterns 数组`);
    need(JSON.stringify(normalization.ignore_patterns) === JSON.stringify(ignoreRaw),
      `${where}.judge_log.normalization.ignore_patterns 与 equivalence.ignore_patterns 不一致（回放规则必须完全一致）`);
    need(JSON.stringify(normalization.volatile_patterns) === JSON.stringify(volatileRaw),
      `${where}.judge_log.normalization.volatile_patterns 与 equivalence.volatile_patterns 不一致（回放规则必须完全一致）`);
    const digest = rulesSha256(ignoreRaw, volatileRaw);
    if (e.l1_rules_sha256 !== undefined) {
      need(e.l1_rules_sha256 === digest,
        `${where}.l1_rules_sha256 与生效规则摘要不一致：记录 ${JSON.stringify(e.l1_rules_sha256)}，重算 ${digest}`);
    }
    if (judgeLog.l1_rules_sha256 !== undefined) {
      need(judgeLog.l1_rules_sha256 === digest,
        `${where}.judge_log.l1_rules_sha256 与生效规则摘要不一致：记录 ${JSON.stringify(judgeLog.l1_rules_sha256)}，重算 ${digest}`);
    }
    const loggedL1 = typeof judgeLog.l1 === 'string' ? judgeLog.l1 : judgeLog.l1?.verdict;
    need(L1_RESULTS.includes(loggedL1),
      `${where}.judge_log 缺 l1 结论（应为 l1.verdict 或字符串 PASS/FAIL），实得 ${JSON.stringify(judgeLog.l1)}`);
    need(loggedL1 === e.l1,
      `${where} 的 judge_log 记录的 L1=${loggedL1} 与 equivalence.l1=${e.l1} 不一致`);
    const loggedL2 = typeof judgeLog.l2 === 'string' ? judgeLog.l2 : judgeLog.l2?.verdict;
    if (loggedL2 !== undefined) {
      need(loggedL2 === e.l2,
        `${where} 的 judge_log 记录的 L2=${loggedL2} 与 equivalence.l2=${e.l2} 不一致`);
    }
    if (judgeLog.l3 !== undefined) {
      need(judgeLog.l3 === e.l3,
        `${where} 的 judge_log 记录的 L3=${JSON.stringify(judgeLog.l3)} 与 equivalence.l3=${e.l3} 不一致`);
    }
  }
});
