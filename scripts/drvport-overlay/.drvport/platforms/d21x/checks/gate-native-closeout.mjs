/**
 * gate-native-closeout.mjs — d21x closeout 步骤门禁（route N 原生）。
 *
 * 用法：node .drvport/platforms/d21x/checks/gate-native-closeout.mjs closeout
 * 只读：收官口径来自声明的 evidence.nativeCloseout；终态逐行复核
 * （纯度/层级/等价/结论/证据在位 + status_basis 枚举与「实测应答」文案对账），
 * 驱动名单与 survey 盘点交叉核对，KB 回填条数与 `.drvport/kb-native.md` 盘面
 * 对账，GOAL.md 批次进度表回写核对，证据修订治理（只读本轮 run 的
 * `.hm2b/runs/<run_id>/events.jsonl`，evidence mtime 晚于该步最后 submitted
 * 过门时刻且未申报即拒）。成功不写 stdout；失败写一行 stderr 并退出 1。
 *
 * T3 口径（P0-4）：T3 PASS 必须 status_basis='mini_native_boot_chain'，并由独立
 * `mini_native` 字段给出变体归属（variant_id/boot_version/image_sha256）、
 * variant.json / boot.log / captures/<driver>.log 指针（三者都必须被该行
 * evidence 引用），evidence_contains 必须是捕获日志里真实存在的正字节读回行
 * `DSH_CHAIN <driver> mini-native <n>`；普通 T2/build-only 证据不能代替。
 * 终态口径枚举优先读平台声明 `evidence.nativeCloseout.statusBasis`（缺省回退
 * 以下六值），越枚举即拒。
 *
 * 批次语义（facts.final，缺省 false）：run 按 GOAL 批次表（c0→c1→c2→c3）
 * 分批推进，中途的 closeout 是批次模式——已完成款 verdict=PASS 行 purity
 * 恒真校验不变；未到批次款 verdict=SKIP 行（reason 必填不变）允许
 * purity="pending"（批次未到的事实态）；trim_switch 可省略（省略时 facts
 * 必须带非空字符串 trim_note，说明裁剪开关何时交付）。终验模式
 * （facts.final===true，38 款全量完成后的终局收口）语义不弱化：
 * 38 行全 PASS、零 SKIP、trim_switch.defconfig 必须在位。
 * 两模式共有硬校验：行数=expectedDrivers、名单与 survey 交叉、
 * layer ∈ T1/T2/T3、每行 evidence 存在、kb_backfill 达标。
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  arr, artifact, evidenceContract, fail, file, finish, loadDeclaration, loadEvidence,
  need, num, obj, readJson, stepArg, str,
} from './d21x-gate-lib.mjs';
import { surveyDriverSet } from './gate-native-lib.mjs';
import { checkVerificationCases } from './gate-migration-verification.mjs';

const STEP = 'closeout';
const LAYERS = Object.freeze(['T1', 'T2', 'T3']);
const VERDICTS = Object.freeze(['PASS', 'SKIP']);
const DEFAULT_STATUS_BASIS = Object.freeze([
  'board_ab_pass', 'env_limited_recorded', 't2_build_only', 'c0_absorb_no_axis', 'no_cli_face',
  'mini_native_boot_chain',
]);
const CLAIM_PATTERN = /实测应答|板上实测/;

finish(STEP, () => {
  stepArg(STEP);
  const declaration = loadDeclaration();
  const contract = evidenceContract(declaration);
  const native = obj(contract.nativeCloseout, '平台声明的 evidence.nativeCloseout');
  const expectedDrivers = num(native.expectedDrivers, 'evidence.nativeCloseout.expectedDrivers', 1);
  const minKbEntries = num(native.minKbEntries, 'evidence.nativeCloseout.minKbEntries', 0);
  // 终态口径枚举以平台声明为准（缺省回退内置六值），避免插件/能力包版本漂移。
  const declaredBasis = native.statusBasis;
  const STATUS_BASIS = declaredBasis === undefined
    ? DEFAULT_STATUS_BASIS
    : (Array.isArray(declaredBasis)
      ? Object.freeze(declaredBasis)
      : fail('evidence.nativeCloseout.statusBasis 必须是字符串数组'));
  for (const [i, key] of STATUS_BASIS.entries()) str(key, `evidence.nativeCloseout.statusBasis[${i}]`);
  const evidence = loadEvidence(STEP, declaration, contract);
  const f = evidence.facts;
  // 0. 模式：facts.final 布尔（缺省 false=批次模式；true=终验模式）。
  need(f.final === undefined || typeof f.final === 'boolean',
    `facts.final 必须是布尔值（缺省 false=批次模式），实得 ${JSON.stringify(f.final)}`);
  const finalMode = f.final === true;
  // 1. 终态：逐行判 driver/纯度/层级/等价/结论，evidence 每项都要在；
  //    status_basis 入枚举；「实测应答」类行须带 evidence_contains 且所引证据
  //    文件确实含该串（I-037：命令在链/构建记录不得包装成板上实测应答）。
  const finalState = str(f.final_state, 'facts.final_state');
  const state = readJson(finalState, 'facts.final_state');
  const rows = arr(state?.drivers, `facts.final_state（${finalState}）的 drivers`);
  need(rows.length === expectedDrivers,
    `facts.final_state（${finalState}）的 drivers 数量必须是 ${expectedDrivers}，实得 ${rows.length}`);
  const done = new Set();
  let passRows = 0;
  for (const [index, row] of rows.entries()) {
    const label = `facts.final_state（${finalState}）drivers[${index}]`;
    const name = str(row?.driver, `${label}.driver`);
    need(VERDICTS.includes(row?.verdict),
      `${label}（${name}）的 verdict 必须是 ${VERDICTS.join('/')}，实得 ${JSON.stringify(row?.verdict)}`);
    if (finalMode) {
      need(row.verdict === 'PASS',
        `${label}（${name}）终验模式（facts.final=true）不允许 SKIP——38 行必须全 PASS；批次未到的提交走批次模式（省略 facts.final）`);
    }
    if (row.verdict === 'PASS') {
      need(row?.purity === 'PASS',
        `${label}（${name}）的 purity 必须是 "PASS"，实得 ${JSON.stringify(row?.purity)}`);
      passRows += 1;
    } else {
      str(row?.reason, `${label}（${name}）.reason`);
      need(row?.purity === 'PASS' || row?.purity === 'pending',
        `${label}（${name}）批次模式 SKIP 行的 purity 必须是 "PASS" 或 "pending"（批次未到的事实态），实得 ${JSON.stringify(row?.purity)}`);
    }
    need(LAYERS.includes(row?.layer),
      `${label}（${name}）的 layer 必须是 ${LAYERS.join('/')}，实得 ${JSON.stringify(row?.layer)}`);
    const equivalence = row?.equivalence;
    need(typeof equivalence === 'string' && (equivalence === 'PASS' || equivalence.startsWith('N/A')),
      `${label}（${name}）的 equivalence 必须是 "PASS" 或以 "N/A" 开头，实得 ${JSON.stringify(equivalence)}`);
    const proofs = arr(row?.evidence, `${label}（${name}）.evidence`);
    for (const [i, item] of proofs.entries()) artifact(item, `${label}（${name}）.evidence[${i}]`);
    const basis = row?.status_basis;
    need(STATUS_BASIS.includes(basis),
      `${label}（${name}）的 status_basis 必须是 ${STATUS_BASIS.join('/')} 之一（终态口径枚举，见 deliver-closeout 任务书），实得 ${JSON.stringify(basis)}`);
    if (row.layer === 'T3' && row.verdict === 'PASS') {
      need(basis === 'mini_native_boot_chain',
        `${label}（${name}）T3 PASS 必须走独立 mini-native 启动链口径（status_basis=mini_native_boot_chain），不能以 ${JSON.stringify(basis)} 代替启动链证据`);
    }
    const claimsBoardAnswer = basis === 'board_ab_pass'
      || (typeof equivalence === 'string' && CLAIM_PATTERN.test(equivalence));
    if (claimsBoardAnswer) {
      const marker = str(row?.evidence_contains,
        `${label}（${name}）.evidence_contains（board_ab_pass / 实测应答行必须带「实测应答」判据串，供门禁对账所引证据内容）`);
      const hit = proofs.some((item) => {
        try {
          return readFileSync(file(item, `${label}（${name}）.evidence 对账`), 'utf8').includes(marker);
        } catch {
          return false;
        }
      });
      need(hit,
        `${label}（${name}）的「实测应答」文案与证据不符：evidence_contains=${JSON.stringify(marker)} 在所引证据文件（${proofs.join(', ')}）中找不到——「命令在链/构建记录」不得包装成板上实测应答（I-037）`);
    }
    if (basis === 'mini_native_boot_chain') {
      need(row.layer === 'T3',
        `${label}（${name}）的 status_basis=mini_native_boot_chain 只能用于 layer=T3 行，实得 ${JSON.stringify(row.layer)}`);
      const marker = str(row?.evidence_contains,
        `${label}（${name}）.evidence_contains（mini_native_boot_chain 行必须带独立变体的正字节 DSH_CHAIN 读回行）`);
      const readbackPattern = new RegExp('^DSH_CHAIN ' + escapeRegExp(name) + ' mini-native [1-9]\\d*$');
      need(readbackPattern.test(marker),
        `${label}（${name}）的 evidence_contains 必须是实际正字节读回行（形如 "DSH_CHAIN ${name} mini-native <n>"），实得 ${JSON.stringify(marker)}`);
      const mini = obj(row?.mini_native,
        `${label}（${name}）.mini_native（独立 mini-native 证据字段；普通 T2/build-only 证据不能代替）`);
      str(mini.variant_id, `${label}（${name}）.mini_native.variant_id`);
      str(mini.boot_version, `${label}（${name}）.mini_native.boot_version`);
      const imageSha = str(mini.image_sha256, `${label}（${name}）.mini_native.image_sha256`);
      need(/^[0-9a-f]{64}$/.test(imageSha),
        `${label}（${name}）.mini_native.image_sha256 必须是 64 位小写 sha256，实得 ${JSON.stringify(imageSha)}`);
      const chainMarker = str(mini.chain_marker, `${label}（${name}）.mini_native.chain_marker`);
      need(chainMarker === 'DSH_CHAIN ' + name,
        `${label}（${name}）.mini_native.chain_marker 必须是 "DSH_CHAIN ${name}"，实得 ${JSON.stringify(chainMarker)}`);
      if (mini.readback_line !== undefined) {
        need(mini.readback_line === marker,
          `${label}（${name}）.mini_native.readback_line 与 evidence_contains 不一致：${JSON.stringify(mini.readback_line)} vs ${JSON.stringify(marker)}`);
      }
      const cited = new Set(proofs.map((item) => normalizePath(item)));
      for (const key of ['variant_file', 'boot_log', 'capture_log']) {
        const value = str(mini[key], `${label}（${name}）.mini_native.${key}`);
        file(value, `${label}（${name}）.mini_native.${key}`);
        need(cited.has(normalizePath(value)),
          `${label}（${name}）的 evidence 未引用 mini_native.${key}（${value}）——独立变体、启动日志与捕获日志必须作为证据指针列出`);
      }
      need(normalizePath(mini.variant_file).includes('mini-native/variant.json'),
        `${label}（${name}）.mini_native.variant_file 必须指向独立 mini-native/variant.json，实得 ${JSON.stringify(mini.variant_file)}`);
      // 读回行必须真的出现在被引用的捕获日志里（整行 trim 后等于标记，允许可选提示符前缀）。
      const captureText = readFileSync(file(mini.capture_log, `${label}（${name}）.mini_native.capture_log`), 'utf8');
      const captured = captureText.split(/\r?\n/).some((line) => {
        const trimmed = line.trim();
        return trimmed === marker || trimmed.endsWith(' ' + marker);
      });
      need(captured,
        `${label}（${name}）的 evidence_contains=${JSON.stringify(marker)} 在捕获日志 ${mini.capture_log} 中找不到（须为整行 trim 后的正字节 DSH_CHAIN 读回行）`);
    }
    done.add(name);
  }
  // 2. 名单交叉：终态驱动集合必须与 survey 盘点完全一致（不接受自报）。
  const { names } = surveyDriverSet(declaration, contract);
  const extra = [...done].filter((name) => !names.has(name));
  const missing = [...names].filter((name) => !done.has(name));
  const diff = [];
  if (extra.length > 0) diff.push(`多出：${extra.join(', ')}`);
  if (missing.length > 0) diff.push(`缺少：${missing.join(', ')}`);
  need(diff.length === 0,
    `facts.final_state 的驱动名单与 survey 盘点（${names.size} 款）不一致——${diff.join('；')}`);
  // 3. KB 计数对账（I-038）：`.drvport/kb-native.md` 在位时门禁重算数据行数
  //    （`|` 开头、非分隔行、非首个表头行），与 facts.kb_backfill 对平；
  //    不平必须带 facts.kb_backfill_note 口径说明。
  const kbBackfill = num(f.kb_backfill, 'facts.kb_backfill', 0);
  need(kbBackfill >= minKbEntries,
    `facts.kb_backfill 至少需要 ${minKbEntries} 条，实得 ${kbBackfill}`);
  const kbNative = resolve('.drvport/kb-native.md');
  if (existsSync(kbNative)) {
    const dataRows = countKbDataRows(readFileSync(kbNative, 'utf8'));
    if (kbBackfill !== dataRows) {
      str(f.kb_backfill_note,
        `facts.kb_backfill_note（kb_backfill=${kbBackfill} 与 .drvport/kb-native.md 数据行数=${dataRows} 不平，必须带口径说明：计数口径差异是什么、为何可信）`);
    }
  }
  // 4. GOAL 回写核对（I-041）：`.drvport/GOAL.md` 在位且终态有 PASS 行时，
  //    批次进度表（款名/批次/纯度/等价/终态五列）不得残留「待板上 A/B」，
  //    且每个 PASS 款的等价/终态列已回写终态。
  const goalPath = resolve('.drvport/GOAL.md');
  if (existsSync(goalPath) && passRows > 0) {
    const goalText = readFileSync(goalPath, 'utf8');
    need(!goalText.includes('待板上 A/B'),
      '.drvport/GOAL.md 批次进度表仍残留「待板上 A/B」——终态已有 PASS 行，GOAL 活文档必须以终态表为准回写（I-041）');
    const goalRows = parseGoalTable(goalText);
    for (const row of rows) {
      if (row.verdict !== 'PASS') continue;
      const goalRow = goalRows.get(row.driver);
      need(goalRow !== undefined,
        `.drvport/GOAL.md 批次进度表缺少款 ${row.driver} 的行（终态 PASS 款必须可对平）`);
      need(goalRow.equivalence === 'PASS',
        `.drvport/GOAL.md 批次进度表中 ${row.driver} 的等价列为 ${JSON.stringify(goalRow.equivalence)}，终态 PASS 款必须回写为 PASS`);
      need(goalRow.verdict === row.verdict,
        `.drvport/GOAL.md 批次进度表中 ${row.driver} 的终态列为 ${JSON.stringify(goalRow.verdict)}，与终态表 verdict=${row.verdict} 不一致`);
    }
  }
  // 5. 证据修订治理（I-035，只读 events.jsonl）：本步 evidence 的 run_id 定位
  //    `.hm2b/runs/<run_id>/events.jsonl`，各步最后 submitted 过门时刻之后被改的
  //    evidence 文件必须逐条申报 facts.evidence_revisions[]
  //    （{step, reason, log}），未申报即拒——「步过门 = evidence 冻结」。
  //    严格字面语义（R3）：mtime 晚于该步最后 submitted 过门时刻即须申报，
  //    无收尾批窗口豁免（收尾整理类重写同样走 evidence_revisions 申报留痕）。
  checkEvidenceRevisions(evidence, f);
  // 6. trim 交付（终验必交，批次可缓但须留 trim_note）。
  if (finalMode) {
    if (contract.migrationVerification === true) {
      const cases = loadEvidence('cases', declaration, contract);
      need(cases.run_id === evidence.run_id, '终验 cases 与 closeout 必须属于同一 run');
      checkVerificationCases(cases, declaration, contract, true);
    }
    need(f.trim_switch !== undefined,
      '终验模式（facts.final=true）必须交付 facts.trim_switch（裁剪开关）；批次模式才可省略');
    const trim = obj(f.trim_switch, 'facts.trim_switch');
    file(trim.defconfig, 'facts.trim_switch.defconfig');
  } else if (f.trim_switch !== undefined) {
    // 批次模式若已提前交付 trim_switch，按同一口径核验 defconfig 在位。
    const trim = obj(f.trim_switch, 'facts.trim_switch');
    file(trim.defconfig, 'facts.trim_switch.defconfig');
  } else {
    need(typeof f.trim_note === 'string' && f.trim_note.trim() !== '',
      '批次模式（facts.final 非 true）省略 facts.trim_switch 时，必须带非空字符串 facts.trim_note 说明裁剪开关何时交付');
  }
});

/* ---------- 助手（只读） ---------- */

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function normalizePath(value) {
  return String(value).replaceAll('\\', '/').replace(/^\.\//, '');
}

/** kb-native.md 数据行数：`|` 开头的行里去掉分隔行与首个表头行。 */
function countKbDataRows(text) {
  const pipeLines = text.split(/\r?\n/).filter((line) => line.trim().startsWith('|'));
  if (pipeLines.length === 0) return 0;
  const isSeparator = (line) => /^\|[\s:|-]*$/.test(line);
  let dataRows = 0;
  let headerSkipped = false;
  for (const line of pipeLines) {
    if (!headerSkipped) {
      headerSkipped = true; // 首个 `|` 行是表头
      continue;
    }
    if (isSeparator(line)) continue;
    dataRows += 1;
  }
  return dataRows;
}

/** GOAL.md 批次进度表（五列：款名/批次/纯度/等价/终态）→ Map<款名, {batch, purity, equivalence, verdict}>。 */
function parseGoalTable(text) {
  const rows = new Map();
  const isSeparator = (line) => /^\|[\s:|-]*$/.test(line);
  let headerSkipped = false;
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim().startsWith('|') || isSeparator(line)) continue;
    if (!headerSkipped) {
      headerSkipped = true; // 首个 `|` 行是表头（款名 | 批次 | 纯度 | 等价 | 终态）
      continue;
    }
    const cells = line.split('|').map((cell) => cell.trim());
    // line 形如 "| a | b | c | d | e |" → split 得 ['', a, b, c, d, e, '']
    const values = cells.slice(1, -1);
    if (values.length < 5) continue;
    const [driver, batch, purity, equivalence, verdict] = values;
    if (rows.has(driver)) continue;
    rows.set(driver, { batch, purity, equivalence, verdict });
  }
  return rows;
}

/** 证据修订治理：evidence mtime 晚于该步最后 submitted 过门时刻且未申报 → 拒
 *  （严格字面语义，R3：无收尾批窗口豁免——收尾整理类重写也须 evidence_revisions 申报）。 */
function checkEvidenceRevisions(evidence, f) {
  const eventsPath = resolve('.hm2b', 'runs', String(evidence.run_id), 'events.jsonl');
  if (!existsSync(eventsPath)) return;
  const lastSubmitted = new Map();
  for (const [index, line] of readFileSync(eventsPath, 'utf8').split(/\r?\n/).entries()) {
    if (line.trim() === '') continue;
    let event;
    try {
      event = JSON.parse(line);
    } catch (error) {
      need(false, `${relOf(eventsPath)} 第 ${index + 1} 行不是合法 JSON（events.jsonl 为 run 事件流水，须由 runner 写入）：${error.message}`);
    }
    if (event?.kind !== 'step' || event?.event !== 'submitted') continue;
    const id = event?.step?.id;
    const time = event?.time;
    need(typeof id === 'string' && id.trim() !== '',
      `${relOf(eventsPath)} 的 submitted 事件缺少 step.id：${line.slice(0, 160)}`);
    need(typeof time === 'string' && Number.isFinite(Date.parse(time)),
      `${relOf(eventsPath)} 的 ${id} submitted 事件 time 不是合法时戳：${JSON.stringify(time)}`);
    lastSubmitted.set(id, Date.parse(time));
  }
  if (lastSubmitted.size === 0) return;
  const declared = new Set();
  if (f.evidence_revisions !== undefined) {
    const revisions = arr(f.evidence_revisions, 'facts.evidence_revisions');
    for (const [index, entry] of revisions.entries()) {
      const label = `facts.evidence_revisions[${index}]`;
      const step = str(entry?.step, `${label}.step`);
      str(entry?.reason, `${label}.reason（修订原因）`);
      const log = str(entry?.log, `${label}.log`);
      artifact(log, `${label}.log`);
      declared.add(step);
    }
  }
  for (const [step, submittedMs] of lastSubmitted) {
    if (step === STEP) continue;
    const evidenceFile = resolve('.drvport', 'evidence', `${step}.json`);
    if (!existsSync(evidenceFile)) continue;
    const mtime = statSync(evidenceFile).mtimeMs;
    const revised = mtime > submittedMs;
    if (!revised) continue;
    need(declared.has(step),
      `证据修订未申报：.drvport/evidence/${step}.json 的 mtime（${new Date(mtime).toISOString()}）晚于该步最后 submitted 过门时刻（${new Date(submittedMs).toISOString()}），且未在 facts.evidence_revisions[] 申报 {step, reason, log}——「步过门 = evidence 冻结」，过门后修订必须显式留痕（I-035）`);
  }
}

function relOf(abs) {
  return abs.replaceAll('\\', '/');
}
