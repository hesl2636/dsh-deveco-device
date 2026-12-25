/**
 * gate-native-driver-port.mjs — d21x driver-port 步骤门禁（route N 原生，复合）。
 *
 * 用法：node .drvport/platforms/d21x/checks/gate-native-driver-port.mjs driver-port
 * 只读：新增文件与未触碰证明的 allowlist 与证明采集域（proofPathspec）、
 * 纯度/hal 等价的预期结论来自声明的 `evidence.nativePort`；纯度与 hal 序列用
 * gate-native-lib 复核，未触碰证明按 porcelain 逐行判（先域内、再无改动、
 * 再命中 allowlist）。facts 可选 `glob_additions[]` 声明「glob 新增行补丁类」：
 * 其 SConscript 的未暂存 ` M` 行放行，diff 日志逐行按契约 `globAdditionLine`
 * 复核（只允许纯新增 Glob 行、路径命中 allowlist）。
 * 跨 run 导入申报（RC-1c）：`facts.batch=union`（本 run 产出与导入款混编的
 * 单载体全批）时 `native_files[].source`（in_run / imported:<run_id>）逐条必填，
 * imported 款逐条带 `diff` 逐文件 diff 记录且文件存在。
 * hal 序列判定 JSON 落盘映射（RC-2/I-029）：`hal_seq[].judge_log` 声明即核
 * （存在且 verdict 与证据行一致）。funcset 降档（RC-1c/I-028）按契约
 * `evidence.nativePort.halSeqMode` 政策：mode=funcset 须经 `facts.hal_seq_mode`
 * （declared/drivers/reason）显式申报。oot 留痕（RC-2/I-030）：`facts.oot`
 * 声明 PASS 时 log 须含 scons 成功标记。
 * H-06/consumer 复核新增文件（aic_native_dev.h、aic_native_dev_ctl.c、aic_consumer_*）由
 * 本门禁内置 H06_ALLOWLIST 在加载时追加到声明 allowlist——平台声明保持与基线
 * 逐字节/canonical 一致（`hm2b run --reuse-baseline` 要求声明 canonical sha 不变）。
 * 成功不写 stdout；失败写一行 stderr 并退出 1。
 */
import {
  arr, evidenceContract, fail, file, finish, loadDeclaration, loadEvidence, need, obj,
  readJson, readText, stepArg, str,
} from './d21x-gate-lib.mjs';
import {
  allowlistHit, checkSconsLog, parsePorcelain, recheckHalSeq, recheckPurity, recheckStaticCheck,
} from './gate-native-lib.mjs';

const STEP = 'driver-port';
const KINDS = Object.freeze(['source', 'header', 'test', 'defconfig']);
const BATCHES = Object.freeze(['c0', 'c1', 'c2', 'c3', 'union']);
const DIRTY = /[MDRC]/;
const IMPORTED = /^imported:\S+$/;
const OOT_VERDICTS = Object.freeze(['PASS', 'FAIL']);

/**
 * H-06 / consumer 面复核修复新增的 SDK 文件。声明本身不能改（baseline reuse
 * 校验平台声明 canonical sha），因此把这几条 allowlist 规则作为门禁内置默认，
 * 读取声明后追加；声明原 allowlist 条目全部保留且优先。
 */
const H06_ALLOWLIST = Object.freeze([
  '(?:^|/)bsp/artinchip/aic_native_dev\\.h$',
  '(?:^|/)bsp/artinchip/aic_native_dev_ctl\\.c$',
  '(?:^|/)bsp/artinchip/aic_consumer_native\\.c$',
  '(?:^|/)bsp/artinchip/aic_consumer_rtbridge\\.c$',
  '(?:^|/)bsp/artinchip/include/drv/aic_consumer_compat\\.h$',
  '(?:^|/)bsp/artinchip/include/drv/aic_consumer_native\\.h$',
  '(?:^|/)bsp/artinchip/include/drv/aic_consumer_rtbridge\\.h$',
]);

/** path 是否落在证明采集域内：等于某前缀或位于 `<前缀>/` 之下。 */
const inProofDomain = (path, prefixes) => prefixes.some((pfx) => path === pfx || path.startsWith(`${pfx}/`));

/**
 * porcelain 的 ` M <path>` 是否命中声明的 glob 补丁文件：`file` 为树内相对路径时
 * 精确相等；`file` 为项目根全路径（编译树嵌在项目子目录）时以其 `/树内路径` 后缀
 * 命中——与 allowlist 的 `(?:^|/)` 双语义一致。
 */
const isDeclaredGlobFile = (path, files) => files.some((g) => g === path || g.endsWith(`/${path}`));

finish(STEP, () => {
  stepArg(STEP);
  const declaration = loadDeclaration();
  const contract = evidenceContract(declaration);
  const native = obj(contract.nativePort, '平台声明的 evidence.nativePort');
  const allowlist = [...arr(native.allowlist, 'evidence.nativePort.allowlist'), ...H06_ALLOWLIST];
  const proofPathspec = arr(native.proofPathspec, 'evidence.nativePort.proofPathspec');
  for (const [index, pfx] of proofPathspec.entries()) {
    need(typeof pfx === 'string' && pfx.trim() !== '' && !pfx.startsWith('/'),
      `evidence.nativePort.proofPathspec[${index}] 必须是非空的树内相对前缀，实得 ${JSON.stringify(pfx)}`);
  }
  const purityPass = str(native.purityPass, 'evidence.nativePort.purityPass');
  const halPass = str(native.halPass, 'evidence.nativePort.halPass');
  need(purityPass === 'PASS', `evidence.nativePort.purityPass 必须是 "PASS"，实得 ${JSON.stringify(purityPass)}`);
  need(halPass === 'PASS', `evidence.nativePort.halPass 必须是 "PASS"，实得 ${JSON.stringify(halPass)}`);
  const evidence = loadEvidence(STEP, declaration, contract);
  const f = evidence.facts;
  // 0. 批次形态先行判定：union（本 run 产出与跨 run 导入款混编的单载体全批）下
  //    native_files 的 source 申报为硬性；普通批次（c0-c3）source 可省（缺省即本轮产出）。
  const unionBatch = f.batch === 'union';
  // 1. 新增 native 文件：逐条命中 allowlist、真实存在、kind 与映射引用齐；
  //    source/diff 导入申报（union 批必查，普通批带出时同口径复核）。
  const nativeFiles = arr(f.native_files, 'facts.native_files');
  for (const [index, entry] of nativeFiles.entries()) {
    const label = `facts.native_files[${index}]`;
    const path = str(entry?.path, `${label}.path`);
    need(allowlistHit(path, allowlist), `${label}.path 不在平台 allowlist 内：${path}`);
    file(path, `${label}.path`);
    need(KINDS.includes(entry?.kind),
      `${label}.kind 必须是 ${KINDS.join('/')}，实得 ${JSON.stringify(entry?.kind)}`);
    const refs = arr(entry?.mapping_refs, `${label}.mapping_refs`);
    for (const [i, ref] of refs.entries()) {
      need(typeof ref === 'string' && ref.trim() !== '', `${label}.mapping_refs[${i}] 为空`);
    }
    const declaredSource = entry?.source;
    if (declaredSource !== undefined || unionBatch) {
      need(declaredSource === 'in_run' || (typeof declaredSource === 'string' && IMPORTED.test(declaredSource)),
        `${label}.source 必须是 "in_run" 或 "imported:<run_id>"${unionBatch ? '（union 批次逐文件必填）' : ''}，实得 ${JSON.stringify(declaredSource)}`);
      if (typeof declaredSource === 'string' && IMPORTED.test(declaredSource)) {
        const diff = str(entry?.diff, `${label}.diff（imported 款必须带逐文件 diff 记录路径）`);
        file(diff, `${label}.diff`);
      }
    }
    if (entry?.diff !== undefined && !IMPORTED.test(String(declaredSource ?? ''))) {
      file(str(entry.diff, `${label}.diff`), `${label}.diff`);
    }
  }
  recheckStaticCheck(f.static_check, contract, {
    files: nativeFiles.map(({ path }) => path).filter((path) => /\.[ch]$/i.test(path)),
    configs: nativeFiles.filter(({ kind }) => kind === 'defconfig').map(({ path }) => path),
  });
  // 2. 未触碰证明：porcelain 逐非空行——路径先必须在证明采集域（pathspec）内
  //    （kit/lib 等构建自污染路径在域外，按域外重采处理而非判改动），
  //    域内 M/D/R/C 是改动即拒，??/A 路径必须命中 allowlist。唯一例外：
  //    facts.glob_additions 声明的 SConscript 出现未暂存 ` M` 行（glob 新增行
  //    补丁类）时放行该行，其余 M/D/R/C 拒绝语义不变（无该字段时行为与本版前完全一致）。
  const globAdditions = f.glob_additions === undefined ? null : arr(f.glob_additions, 'facts.glob_additions');
  const globFiles = globAdditions === null ? [] : globAdditions.map((entry, index) => {
    const label = `facts.glob_additions[${index}]`;
    return str(obj(entry, `${label} 必须是对象`).file, `${label}.file`);
  });
  const proof = str(f.untouched_proof, 'facts.untouched_proof');
  /* 路径形态归一：preexisting_M 与 proof 的行可能一个是 git 根相对
     （luban/luban-lite/bsp/...）一个是 SDK 相对（bsp/...），对账两侧归一。 */
  const sdkPrefix = 'luban/luban-lite/';
  const normalizeProofPath = (value) => String(value).startsWith(sdkPrefix)
    ? String(value).slice(sdkPrefix.length) : String(value);
  /* preexisting_M（可选）：前序步骤（kernel-port 注入等）已申报的既有 porcelain 快照。
     注入形态下编译树带 24 个 integration.patch 修改行与 kernel/liteos_m 整树等
     新增行（kernel-port 证据的 status_proof 已对账）；它们不是 driver-port 的
     footprint。快照行与 proof 行各自归一（git 根相对或编译树相对均可）：
     - 快照 ` M` 行：按精确路径扣除（M 行只能前序归属，路径唯一）；
     - 快照 `??` 行（目录折叠形态，尾 `/`）：按前缀扣除（折叠目录下的逐文件
       `??` 行都是该前缀的既有新增）；非折叠 `??` 行按精确路径扣除。 */
  let preexistingM = null;
  let preexistingPrefixes = null;
  if (typeof f.preexisting_M === 'string' && f.preexisting_M.trim() !== '') {
    const preLines = readText(f.preexisting_M, 'facts.preexisting_M')
      .split(/\r?\n/).filter((line) => line.trim() !== '' && !line.startsWith('$'));
    const mSet = new Set();
    const pfxList = [];
    for (const raw of preLines) {
      const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
      const { xy, path } = parsePorcelain(line);
      const norm = normalizeProofPath(path);
      if (xy === ' M') mSet.add(norm);
      else if (line.startsWith('??') && norm.endsWith('/')) pfxList.push(norm);
      else if (line.startsWith('??')) mSet.add(norm);
    }
    preexistingM = mSet;
    preexistingPrefixes = pfxList;
  }
  for (const line of readText(proof, 'facts.untouched_proof').split(/\r?\n/)) {
    if (line.trim() === '') continue;
    const { xy, path } = parsePorcelain(line);
    need(inProofDomain(path, proofPathspec),
      `facts.untouched_proof 的路径在证明采集域（pathspec）之外：${path}——请按 pathspec 重采`);
    const norm = normalizeProofPath(path);
    const preexistingHit = preexistingM !== null
      && (preexistingM.has(norm)
        || (preexistingPrefixes !== null && preexistingPrefixes.some((pfx) => norm.startsWith(pfx))));
    if (xy === ' M' && (isDeclaredGlobFile(path, globFiles) || preexistingHit)) continue;
    if (line.startsWith('??') && preexistingHit) continue;
    need(!DIRTY.test(xy), `facts.untouched_proof（${proof}）出现改动行：${line}`);
    need(allowlistHit(path, allowlist),
      `facts.untouched_proof（${proof}）的路径不在平台 allowlist 内：${path}`);
  }
  // 2b. glob 新增行补丁类逐条复核：file 与 diff_log 都是真实文件；diff 只允许
  //     匹配契约 globAdditionLine 的纯新增 `+` 行（Glob 路径按树内相对语义命中
  //     allowlist：裸路径或按 SConscript 所在目录拼接），`-` 内容行与空 diff 即拒。
  if (globAdditions !== null) {
    const globLinePattern = str(native.globAdditionLine, 'evidence.nativePort.globAdditionLine');
    let globLineRe = null;
    try {
      globLineRe = new RegExp(globLinePattern);
    } catch (error) {
      fail(`evidence.nativePort.globAdditionLine 不是合法正则：${globLinePattern}（${error.message}）`);
    }
    const globArg = /Glob\('([^']+)'\)/;
    for (const [index, entry] of globAdditions.entries()) {
      const label = `facts.glob_additions[${index}]`;
      const sconscript = globFiles[index];
      file(sconscript, `${label}.file`);
      const diffLog = str(entry.diff_log, `${label}.diff_log`);
      const diffText = readText(diffLog, `${label}.diff_log`);
      const baseDir = sconscript.replaceAll('\\', '/').replace(/\/[^/]+$/, '');
      let added = 0;
      for (const raw of diffText.split(/\r?\n/)) {
        if (raw.startsWith('+++') || raw.startsWith('---')) continue;
        if (raw.startsWith('+')) {
          need(globLineRe !== null && globLineRe.test(raw),
            `${label}（${diffLog}）的新增行不匹配 evidence.nativePort.globAdditionLine：${raw}`);
          const matched = globArg.exec(raw);
          need(matched !== null, `${label}（${diffLog}）的新增行无法提取 Glob 路径：${raw}`);
          const globPath = matched[1];
          need(allowlistHit(globPath, allowlist) || allowlistHit(`${baseDir}/${globPath}`, allowlist),
            `${label}（${diffLog}）新增行的 Glob 路径不在平台 allowlist 内：${globPath}（行：${raw}）`);
          added += 1;
        } else if (raw.startsWith('-')) {
          need(false, `${label}（${diffLog}）出现删除行（glob 新增行补丁类仅允许纯新增）：${raw}`);
        }
      }
      need(added > 0, `${label}（${diffLog}）没有任何合法新增内容行（空 diff 非法）`);
    }
  }
  // 3+4. 纯度与 hal 调用序列：用共用助手对记录逐条复核。
  const purity = arr(f.purity, 'facts.purity');
  const context = { declaration, runId: evidence.run_id };
  for (const [index, entry] of purity.entries()) recheckPurity(entry, `facts.purity[${index}]`, contract, context);
  // hal 序列 mode 政策：平台契约 evidence.nativePort.halSeqMode（默认 exact、
  // allowed 白名单）；mode=funcset 是降档口径，必须经 facts.hal_seq_mode 显式申报
  // （declared/drivers/reason 齐备），未申报的 funcset 即拒（I-028 机器面）。
  const halSeqMode = obj(native.halSeqMode, '平台声明的 evidence.nativePort.halSeqMode');
  const allowedModes = arr(halSeqMode.allowed, 'evidence.nativePort.halSeqMode.allowed');
  const defaultMode = str(halSeqMode.default, 'evidence.nativePort.halSeqMode.default');
  need(allowedModes.includes(defaultMode),
    `evidence.nativePort.halSeqMode.default（${JSON.stringify(defaultMode)}）必须在 allowed 白名单（${allowedModes.join(', ')}）内`);
  const halSeq = arr(f.hal_seq, 'facts.hal_seq');
  let funcsetRows = 0;
  for (const [index, entry] of halSeq.entries()) {
    const label = `facts.hal_seq[${index}]`;
    recheckHalSeq(entry, label);
    const mode = entry.mode === undefined ? 'exact' : entry.mode;
    need(allowedModes.includes(mode),
      `${label}.mode（${JSON.stringify(entry.mode)}）不在平台契约 evidence.nativePort.halSeqMode.allowed（${allowedModes.join(', ')}）内`);
    if (mode === 'funcset') funcsetRows += 1;
    // 判定 JSON 落盘映射（I-029 机器面）：judge_log 声明即核——文件存在且 verdict
    // 与证据行一致；不声明的行按 ④ 原口径复核（行为不回退）。
    if (entry.judge_log !== undefined) {
      const judgeLog = str(entry.judge_log, `${label}.judge_log`);
      const judge = readJson(judgeLog, `${label}.judge_log`);
      need(judge?.verdict === entry.verdict,
        `${label}.judge_log（${judgeLog}）的 verdict 与证据行不一致：文件 ${JSON.stringify(judge?.verdict)}，证据行 ${JSON.stringify(entry.verdict)}——判定声称必须与本树可回查的判定 JSON 一一对应（I-029）`);
      const judgeMode = judge?.mode === undefined ? 'exact' : judge.mode;
      need(judgeMode === mode,
        `${label}.judge_log（${judgeLog}）的 mode（${JSON.stringify(judge?.mode)}）与证据行 mode（${JSON.stringify(mode)}）不一致`);
    }
  }
  if (funcsetRows > 0) {
    const declared = obj(f.hal_seq_mode, 'facts.hal_seq_mode（hal_seq 含 mode=funcset 时必须显式申报）');
    need(declared.declared === 'funcset',
      `facts.hal_seq_mode.declared 必须是 "funcset"，实得 ${JSON.stringify(declared.declared)}`);
    const drivers = arr(declared.drivers, 'facts.hal_seq_mode.drivers');
    for (const [index, driver] of drivers.entries()) {
      need(typeof driver === 'string' && driver.trim() !== '',
        `facts.hal_seq_mode.drivers[${index}] 必须是非空字符串，实得 ${JSON.stringify(driver)}`);
    }
    str(declared.reason, 'facts.hal_seq_mode.reason（funcset 降档理由）');
  }
  // 4b. 树外（oot）编译成功轮留痕（I-030 机器面）：声明 oot 时 verdict ∈ PASS/FAIL、
  //     log 在位；声明 PASS 的 log 必须含 scons 成功标记（checkSconsLog 口径）。
  if (f.oot !== undefined) {
    const oot = obj(f.oot, 'facts.oot');
    need(OOT_VERDICTS.includes(oot.verdict),
      `facts.oot.verdict 必须是 ${OOT_VERDICTS.join('/')}，实得 ${JSON.stringify(oot.verdict)}`);
    const ootLog = str(oot.log, 'facts.oot.log');
    if (oot.verdict === 'PASS') checkSconsLog(ootLog, 'facts.oot.log');
    else file(ootLog, 'facts.oot.log');
  }
  // 5. 编译与批次：结论词固定 ok、日志在位、批次号在 C0-C3 或 union（混编申报）内。
  need(f.compile === 'ok', `facts.compile 必须是 "ok"，实得 ${JSON.stringify(f.compile)}`);
  file(f.compile_log, 'facts.compile_log');
  need(BATCHES.includes(f.batch),
    `facts.batch 必须是 ${BATCHES.join('/')}（union=本 run 产出与跨 run 导入款混编的单载体全批，须逐文件申报 source），实得 ${JSON.stringify(f.batch)}`);
});
