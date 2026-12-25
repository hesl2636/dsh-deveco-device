# D21x 复核修复报告 — verify / gates（P0-1、P0-2、P0-4）

针对 `D21X-38-REVIEW-ddceb7c.md` 的必修 1、2、4 与能力包发布。未提交任何 commit；未触碰 `.hm2b` 运行态、未烧录/运行 hm2b、未改 WSL SDK 或 `t3.mjs` / `probes.mjs` / `plan.mjs` 的所有权内容。

验证结论分界：本文的实板原始日志仅来自**历史 run** `R20261222T121645Z-4092ef` 的 5 对 legacy 样本，只用于证明“执行器输出 → 能力包真门禁”的契约与回放可复现；**不是**新镜像或新 run 的板上验收证据。

## 1. P0-1 legacy 命令回显

### 契约

`capture()` 对每一对 A/B（dsh 与 legacy）写出：

- `a_cmd = probe.a`、`b_cmd = probe.b`：两侧实际完整入口命令；
- `cmd`：向后兼容旧签名包 gate 的“共同回显标记”：
  - `dsh` 保持 `ab_<probe.name>_`；
  - `legacy` 由 `legacyEchoMarker(a_cmd, b_cmd)` 确定性推导：先取最长公共前缀（trim 后 ≥3 字符），否则取最长公共子串（trim 后 ≥3 字符），仍无则省略 `cmd`；
- `protocol` 保留。

历史 5 对实际取值：

| driver | a_cmd | b_cmd | `cmd` |
| --- | --- | --- | --- |
| dma | `test_dma_memcpy 4096` | `test_dma_native memcpy 4096` | `test_dma_` |
| psadc | `test_psadc -n 3` | `test_psadc_native -n 3` | `test_psadc` |
| tsen | `test_tsen -m 0 -s 0` | `test_tsen_native -m 0 -s 0` | `test_tsen` |
| i2c | `i2c scan i2c3` | `test_i2c_native scan i2c3` | `scan i2c3` |
| rtc | `test_alarm 5` | `test_alarm_native 5` | `test_alarm` |

（dma 若按裸“最长公共子串”会得到 `memcpy 4096` 这类通用输出片段；优先最长公共前缀才与约定示例 `test_dma_` 一致，且五个值都是两份原始日志中真实出现的回显。）

### gate-native-cases.mjs（pack）

- 若给出 `a_cmd`/`b_cmd`（必须成对）：
  - 各自日志必须有**整行**回显（trim 后等于命令，允许可选 `aic /> ` 提示符前缀；`[hub ...] >>> cmd` 发送标记行本身不算回显）；
  - 各自日志必须有独占一行的发送标记 `[hub HH:MM:SS] >>> <cmd>`（regex `^\[hub \d\d:\d\d:\d\d\] >>> <escaped>\s*$`，m 模式）；
  - `a_cmd !== b_cmd`（A/B 必须是两个不同入口命令）。
- 若给出 `cmd`：仍要求两侧日志 `includes(cmd)`（旧签名包兼容）。
- 旧证据只带 `cmd`（无 `a_cmd`/`b_cmd`）：保持原判据，不额外要求。
- `protocol` 若给出只允许 `dsh`/`legacy`，非法即拒。
- 另保留 `checkVerificationCases` 与成对快照检查。

### verify.mjs

`judge()` 的忽略规则继续同时忽略 `a_cmd`、`b_cmd` 的发送标记行与回显行（以及 `^aic />$`、probe 自带 `ignore_patterns`）。

## 2. P0-2 L1 归一化可回放

`judge()` 现在把**实际生效**的归一化配置与判定一起序列化：

- `judge_log`（`schema: dsh.ab-judge-log/v2`）包含：
  `protocol`、`cmds:{a_cmd,b_cmd,cmd}`、`normalization:{ignore_patterns,volatile_patterns}`、`l1_rules_sha256`、`l1`（完整 judgeL1 结果，含 verdict/diffs）、`l2`、`l3`、`l3_detail:{events_a,events_b}`、`measurements`。
- `judge()` 返回的 equivalence 条目包含：
  `...pair`、`judge_log`、`protocol`、`a_cmd`、`b_cmd`、`ignore_patterns`、`volatile_patterns`、`l1_rules_sha256`、`l1/l2/l3`、`measurements`。
- `l1_rules_sha256 = sha256(JSON.stringify({ignore_patterns, volatile_patterns}))`（顺序敏感）。
- `compare()` 发布 `green-compare` 时直接带上 `judge()` 的返回值，因此两套数组、摘要与测量值都在证据里。

### gate-native-ab.mjs（pack）

- 每条 equivalence 必须显式携带 `ignore_patterns`、`volatile_patterns` 数组（可为 `[]`，但不得缺省）；逐项必须是合法非空正则。
- 用这两组数组原样重算 `judgeL1`，记录的 `l1` 必须与重算一致；L2 快照复核与 `l3` 枚举校验照旧。
- 解析 `judge_log` JSON：`normalization.ignore_patterns` / `normalization.volatile_patterns` 必须与 equivalence 逐项（顺序敏感）相等；`judge_log.l1/l2/l3` 记录的结论必须与 equivalence 一致；`l1_rules_sha256`（任一侧给出时）必须等于重算摘要。
- dsh 条目同样携带显式数组；实测夹具中 dsh 条目的 `volatile_patterns=[]` 通过。

历史 5 对回放结果（与复核表一致）：`ignore+volatile` 全 PASS；仅 `ignore_patterns`（旧门禁丢失 volatile 的复算）时 dma/psadc/tsen/rtc 全部 FAIL（首差即地址/采样值/回调行号/温度行），i2c PASS（其 volatile 规则本来为空）。

## 3. P0-4 closeout 判据与 T3 独立字段

### legacy `evidence_contains`

不再拼 `legacy <name> readback=`。改为从 L2 读回测量（`eq.measurements[0].snapshot`，必要时回退读 `judge_log.measurements`）取真实存在的 `readback=<value>` 判据串，并确保该行 `evidence` 含 `judge_log`：

| driver | `evidence_contains` |
| --- | --- |
| dma | `readback=4096` |
| psadc | `readback=3.0000` |
| tsen | `readback=Starting single mode` |
| i2c | `readback=5D` |
| rtc | `readback=Test alarm callback function.` |

dsh 行保持 `DSH_RESULT <probe.name> ok`。无法取得 `readback=` 快照时 closeout 直接失败（不放宽、不虚构）。

### T3 `mini_native_boot_chain`

- 平台声明 `.drvport/platforms/d21x.json` 保持**原始未改**（`--reuse-baseline` 要求声明 canonical sha256 不变）：六值枚举（原五值 + `mini_native_boot_chain`）作为 `gate-native-closeout.mjs` 的内置 fallback；仅当声明自带 `evidence.nativeCloseout.statusBasis` 时才优先按声明枚举。旧声明缺该字段 → 走六值 fallback，`mini_native_boot_chain` 可用；显式旧五值声明下 T3 的 `mini_native_boot_chain` 仍会越枚举被拒。
- `verify.closeout` 对 T3（`layer==='T3'` 且 `validateMiniNative` 该款 `passed===true`）生成：
  - `status_basis: 'mini_native_boot_chain'`、`equivalence: 'N/A (mini-native boot chain)'`；
  - `evidence_contains` = `validateMiniNative` 给出的**精确正字节读回行** `DSH_CHAIN <driver> mini-native <n>`（`n≥1`，非 `chain` 里的 `<n>` 占位符）；
  - 独立字段 `mini_native`：
    `{variant_id, boot_version, image_sha256, variant_file, boot_log, capture_log, chain_marker:'DSH_CHAIN <driver>', readback_line, bytes, command, elf_sha256, defconfig_sha256}`；
  - `evidence` = 原 baseEvidence + `variant.json` + `boot.log` + `captures/<driver>.log`。
- `gate-native-closeout.mjs`：
  - 枚举允许列表优先从平台声明 `evidence.nativeCloseout.statusBasis` 读取（缺省回退六值），越枚举即拒；
  - `layer==='T3' && verdict==='PASS'` 必须 `status_basis==='mini_native_boot_chain'`（普通 T2/build-only/`board_ab_pass` 口径不能代替）；
  - `mini_native_boot_chain` 只允许 `layer==='T3'`；`evidence_contains` 必须匹配 `^DSH_CHAIN <driver> mini-native [1-9]\d*$`；
  - `mini_native` 必须为非空对象：`variant_id`/`boot_version` 非空、`image_sha256` 为 64 位小写 hex、`chain_marker==='DSH_CHAIN <driver>'`，`variant_file` 指向 `mini-native/variant.json`，`variant_file`/`boot_log`/`capture_log` 三者都存在且都被该行 `evidence` 引用；
  - `evidence_contains` 必须作为整行 trim 后（允许可选提示符前缀）真实出现在 `mini_native.capture_log` 中；`readback_line` 给出时必须与 `evidence_contains` 一致；
  - `board_ab_pass` 的 `evidence_contains` 对账保持原逻辑；`T3` 行仍按原 `validateMiniNative` 校验，且 `closeout` 只对非 blocked 的 T3 要求 `passed`。
- `tasks/deliver-closeout.md` 与 `knowledge-base/atomic/native/evidence/closeout.md` 同步为六值枚举并记录 `mini_native` 字段/T3 判据。
- TS 面板：`src/panel/driver-matrix.ts` 的 `STATUS_BASIS_LABELS` 增加 `mini_native_boot_chain: 'mini-native 独立变体启动链'`，`STATUS_BASES`/`hasBootChainProof` 自动接纳该口径（Terminal PASS 展示，不伪装成板级 A/B）。

## 4. 能力包发布

- 可复现脚本 `scripts/repack-drvport.mjs`：
  - 默认：解包 `assets/drvport/pack.tar.gz` → 叠加 `scripts/drvport-overlay/`（同相对路径）→ 仅对摘要过期的 `<file>.sha256` 边车改写（保留原有两种边车格式）→ 重算 manifest 每项 `sha256/bytes/mode` → 写 `manifest.json` 与确定性 tar.gz（路径排序、mtime=0、uid/gid=0、gzip level 9、固定 mtime）。
  - `--check` 只读校验 manifest ↔ tar ↔ sidecar；`--staging DIR` 可直接打包完整树；`--no-overlay` 关闭叠加。
  - 两次连续运行产物逐字节一致（已实测 `deterministic=True`）；`--check` 输出 `pack ok: 611 manifest files, 611 tar entries, sidecars synced`。
- **平台声明保持基线原样（task-7，baseline reuse 硬要求）**：`.drvport/platforms/d21x.json` 在 pack 中恢复为原始字节（23033 bytes，文件 sha256 `07533020d474191a5ea3cbad820932aaf71baa101cb873bab4a49bc10617f8b2`）；用包内 `.hm2b/engine/0.3.0/core/canonical-json.js` 的 `canonicalJson`（`JSON.stringify(v, null, 2) + "\n"`）复算 canonical sha256 = `972511faeaf6f50d8290fa75007c849861a0ec8ca2bf322dc043201b040fce4a`，与基线 state 记录一致，`hm2b run --reuse-baseline R20261222T121645Z-4092ef` 不再被声明摘要阻断。`scripts/drvport-overlay/.drvport/platforms/d21x.json` 保留的是这份逐字节原始内容（让后续 repack 继续保持回退），不是改动。
- 包内 611 个文件数量与 `bundle.version=4.4.0` 保持不变（`tests/drvport.test.ts` 约束）。变更的 manifest 条目共 10 个（6 个内容文件 + 4 个 gate 边车）：
  - `.drvport/platforms/d21x/checks/gate-native-cases.mjs` + `.sha256`
  - `.drvport/platforms/d21x/checks/gate-native-ab.mjs` + `.sha256`
  - `.drvport/platforms/d21x/checks/gate-native-closeout.mjs` + `.sha256`
  - `.drvport/platforms/d21x/checks/gate-native-driver-port.mjs` + `.sha256`
  - `tasks/deliver-closeout.md`
  - `knowledge-base/atomic/native/evidence/closeout.md`
- `.drvport/platforms/d21x.json` **不在变更清单**：H-06 / consumer 修复文件的 7 条 allowlist 正则改为 `gate-native-driver-port.mjs` 内置 `H06_ALLOWLIST`，读取声明后追加：`const allowlist = [...arr(native.allowlist, ...), ...H06_ALLOWLIST]`（声明原 10 条保留且优先，含原 `include/drv/aic_native_dev\.h`）。内置规则：
  `aic_native_dev\.h`、`aic_native_dev_ctl\.c`、`aic_consumer_native\.c`、`aic_consumer_rtbridge\.c`、`include/drv/aic_consumer_compat\.h`、`include/drv/aic_consumer_native\.h`、`include/drv/aic_consumer_rtbridge\.h`。`nativeConsume` 未改。
- 边车格式：repack 只对摘要过期的 `<file>.sha256` 改写，并保持原格式（bare-hash 的 driver-port 边车仍为 64 hex + newline，其余为 `<sha>  <file>`）。
- 能力包安装器（`readTarGzEntries` + manifest sha256）校验通过；`tests/drvport.test.ts` 611 文件安装测试通过。
- 最终包摘要：`assets/drvport/pack.tar.gz` sha256 = `d302da8b5f5b9c78a103bb5de9766c12810724bbdb68ffbd2fbdb6a34fefefdf`；`assets/drvport/manifest.json` sha256 = `4743758b1cf7b5322acc41f029dd5c564f5a407ac2a2a0f01eee84a100d900c0`。

## 5. 验收测试

`tests/review-verify-gates.test.ts`（8 项，全部通过）：

1. 包完整性：611 文件、manifest ↔ tar ↔ 边车摘要、mode/bytes、新 gate 文本；声明保持原样（文件 sha256 `07533020…`、canonical sha256 `972511fa…`，无 `statusBasis` 字段且 allowlist 仍为 10 条）；`H06_ALLOWLIST` 在 driver-port gate 内置并逐条匹配 7 个样例路径；closeout gate fallback 含六值；7 个 overlay 文件与 pack 逐字节一致；`repack --check`。
2. `capture()`：5 legacy 的 `cmd` 精确等于上表、`a_cmd/b_cmd` 各自整行回显；dsh 保持 `ab_review_dsh_`；`a_cmd!==b_cmd`。
3. `judge()` + 真 `gate-native-ab`：6 条 equivalence（5 legacy + 1 dsh）全含两套数组/摘要/measurements；judge_log 与条目规则一致；4 条 legacy 的 volatile 规则非空。
4. 真 `verify.closeout` + 真 `gate-native-closeout`：plan=5 legacy T1 + 4 T3；`createMiniNativeFixture` 生成独立 T3 变体夹具；结合 29 条 `批次未到` SKIP 组成 38 行 batch 终态；校验 5 个 legacy 的 `readback=` 判据确实出现在所引 judge_log、4 个 T3 的 `mini_native` 指针/读回行、GOAL 回写、KB 40 行、events、trim_switch；门禁 PASS。
5. cases 反例：缺整行回显、缺发送标记、仅发送标记无回显、交换 `a_cmd/b_cmd`、`a_cmd===b_cmd`、缺 `b_cmd`、非法 protocol 均拒。
6. cases 旧证据兼容：仅 `cmd`（无 `a_cmd/b_cmd`）仍按原 `includes` 判据通过；缺 `cmd` 一侧即拒（用 A 侧独有的 `rtt2los` 文本）。
7. green-compare 反例：缺省 `volatile_patterns` 数组即拒；用旧丢失 volatile 配置（`volatile_patterns=[]`）回放 dma/psadc/tsen/rtc 得 `judgeL1=FAIL, 记录=PASS` 被拒；i2c 的 `[]` 回放仍 PASS（与复核表一致）；篡改 judge_log 的 `normalization` 或 `l1.verdict` 即拒。
8. closeout 反例：旧虚构 `legacy dma_memcpy readback=` 被拒；旧五值声明下 T3 行的 `mini_native_boot_chain` 越枚举被拒；缺 `mini_native`、T3 用 `t2_build_only`、`mini_native_boot_chain` 用在非 T3 层、`DSH_CHAIN qspi` 占位/伪正字节行/捕获日志外引用/`variant_file` 非 `variant.json` 均拒；恢复后正例重新 PASS。

测试夹具 `tests/fixtures/review-legacy/`：10 个原始日志按字节复制（CRLF 保留，来源 `C:\Users\wuheng\AppData\Local\Temp\d21x-wsl-snap\ab-final`，历史 run `R20261222T121645Z-4092ef`）；`probes.json` 为当前 plan 的 5 条 legacy 注册；`README.md` 记录来源与“仅契约测试、非新镜像证据”声明。

测试命令与结果：

- `pnpm exec vitest run tests/review-verify-gates.test.ts --configLoader runner` → 8/8 通过。
- task-7 后复跑：`pnpm exec vitest run tests/review-verify-gates.test.ts tests/drvport.test.ts tests/driver-batch.test.ts tests/driver-probes.test.ts tests/driver-t3.test.ts --configLoader runner` → 5 文件 47 项通过；`pnpm run typecheck` exit 0；`node scripts/repack-drvport.mjs --check` exit 0。
- `pnpm exec vitest run tests/review-verify-gates.test.ts tests/driver-probes.test.ts tests/driver-batch.test.ts tests/driver-t3.test.ts tests/driver-coverage.test.ts tests/driver-policy.test.ts tests/anti-fraud.test.ts tests/driver-panel-batch.test.ts tests/driver-matrix-and-telemetry.test.ts tests/pr3-review-fixes.test.ts tests/unattended-resilience.test.ts tests/driver-loop.test.ts --configLoader runner` → 12 文件 130 项通过（含并发并行执行）。
- `pnpm run typecheck` → exit 0。
- `node scripts/repack-drvport.mjs --check` → `pack ok: 611 manifest files, 611 tar entries, sidecars synced`。

## 6. 文件清单（本任务写入）

- `assets/driver-batch/verify.mjs`（导出 `capture`/`judge`/`legacyEchoMarker` 供测试与契约复用）
- `assets/drvport/pack.tar.gz`、`assets/drvport/manifest.json`
- `scripts/repack-drvport.mjs`、`scripts/drvport-overlay/**`（4 gates、原始 d21x.json、2 个文档）
- `src/panel/driver-matrix.ts`（仅新增标签）
- `tests/review-verify-gates.test.ts`、`tests/fixtures/review-legacy/**`
- `.gitignore`（`!tests/fixtures/review-legacy/**/*.log`，否则 `*.log` 规则会吞掉夹具）、`.gitattributes`（该夹具目录 `binary`，避免 CRLF 被规范化）
- `docs/REVIEW-FIX-VERIFY.md`（本文件）

## 7. 残余说明

- `gate-native-closeout` 对 `board_ab_pass` 的既有判据是“`evidence_contains` 命中某个被引证据文件”。`verify.mjs` 现在引用的是 judge_log 中真实的 L2 回读测量串，且文件同时引用 a/b 日志与 judge_log；若人工伪造终态行并把命令行回显当作判据，现门禁本身仍可能命中——这属于原有门禁契约边界，后续如需可再加“判据必须命中 judge_log/实测判定文件”的约束（本轮未改，以免破坏 dsh 的 `DSH_RESULT` 判据）。
- 本轮测试走 `facts.final:false` 的 batch 终态（38 行、9 PASS + 29 计划未到 SKIP）；`facts.final:true` 下的 `checkVerificationCases` final 模式未被本测试覆盖（其判定逻辑未改动，已由 `cases` 正例验证同一验证清单结构）。
- 正例 T3 使用 `createMiniNativeFixture`（t3.mjs 的测试/离线夹具，4 款 T3 全覆盖），不代表真板变体；真实 run 仍需按 `docs/T3-MINI-NATIVE.md` 采集 qspi/spinand 等变体读回，硬件不在的 T3 行按硬件 blocker 走 SKIP。
