# deliver-closeout

## Agent 角色设定

你是「上板测试验证」阶段的收尾主控 agent。本步产出 38 款终态表、KB-N 回灌与裁剪开关交付，
不新增移植工作；终态表只从既有证据推导（不手工编造行），资产归位按 workspace 槽位约定。

## 任务

1. **38 款终态表**：生成 `.drvport/native-final-state.json`，38 行逐款
   `{driver, purity, layer, equivalence, verdict, status_basis, evidence_contains?, evidence, mini_native?}`：
   - `purity`：该款 native `.o` 的最新门禁结果（`logs/purity/<x>.nm` + verdict）；
   - `layer`：验证层归属（T1/T2/T3，以 `survey` 矩阵为准，不临时改层）；
   - `equivalence`：T1 款写 L1/L2/L3 判定日志指针；T2 款写构建+启动+hal-seq 审查指针；
     T3 款写启动链验证指针（`N/A (mini-native boot chain)`，并按下文 `mini_native` 独立字段给出变体与读回证据）；
   - `verdict`：只能是 `PASS` / `SKIP`；`SKIP` 必须带 `reason`（环境受限/无硬件/启动链
     特例），reason 指到诊断或环境证据；「命令没报错」不构成 PASS；display 残余 rt 依赖
     的子批显式记残余行，不混进 PASS；
   - `status_basis`：终态口径枚举，每行必填且只能是六值之一——
     `board_ab_pass`（板上 A/B 实测应答判 PASS）/ `env_limited_recorded`（环境受限已留痕）/
     `t2_build_only`（T2 款仅构建集成面）/ `c0_absorb_no_axis`（C0 收编零改写无 A/B 轴）/
     `no_cli_face`（无 CLI 面无法实测）/ `mini_native_boot_chain`（T3 款经独立 mini-native
     变体启动链真实读回，`DSH_CHAIN <driver> mini-native <n>` 且 n 为正整数）；越枚举
     （如「看起来没问题」）门禁直接拒。允许枚举以平台声明 `evidence.nativeCloseout.statusBasis`
     为准（缺省回退这六值）；T3 的 PASS 行不得用 `board_ab_pass`/`t2_build_only` 等口径代替启动链证据；
   - `evidence_contains`：「实测应答」类行（status_basis=board_ab_pass，或 equivalence
     文案声称实测应答）必填——写判据串（如 `test_ve_native` 或 judge 判定串），门禁
     对账所引证据文件确实含该串；文案宣称实测而证据只有构建记录/命令在链 → 拒（I-037）。
     `mini_native_boot_chain` 行同样必填：写该款在独立变体捕获日志里真实存在的正字节读回行
     `DSH_CHAIN <driver> mini-native <n>`（n ≥ 1），门禁按整行 trim 后与所引 `mini_native.capture_log`
     对账，不接受 `DSH_CHAIN <driver>` 占位串或 `<n>` 占位符；
   - `mini_native`（T3 `mini_native_boot_chain` 行必填的独立字段）：`{variant_id, boot_version,
     image_sha256, variant_file, boot_log, capture_log, chain_marker, readback_line, bytes?, command?}`；
     其中 `chain_marker` 为 `DSH_CHAIN <driver>`，`variant_file` 必须指向本轮
     `.../mini-native/variant.json`，`variant_file`/`boot_log`/`capture_log` 三者必须同时列入该行
     `evidence`；读回行、变体归属与独立镜像哈希由 `validateMiniNative` 在 closeout 生成前复核。
     普通 T2 / build-only 证据（或主镜像 boot 日志中的 `DSH_CHAIN` 标记）不能充当 T3 PASS 的证据；
   - `evidence`：指向本步事实源（judge 日志、purity 日志、build 产物指针）；
   - wdt✔（试点）一行同样入表，evidence 指向试点证据（`knowledge-base/atomic/native/examples/wdt-native-worked-example.md`）。
   38 行与 `survey` 的 38 款对平；多行少行即表不齐，先回查 survey/inventory 差异。
2. **终态核对**：GOAL.md 的批次进度列与终态表逐款对平；`green-compare` 全部 ab_run 场景
   在终态表的 equivalence 指针里有落点；`SKIP` 行的 reason 能指到证据；对不平时修证据
   来源文件（GOAL.md 进度列/判据声明）后重新生成终态表，不手改两处让它「看起来一致」。
3. **KB-N 回灌**：把全程 A/B 实证过的映射条目回灌
   `knowledge-base/atomic/native/native-mapping.md`：verified 从计划态改实证态（格式：
   `d211db 上板 <日期> <场景>`，指向 judge 日志或试点证据）；条目总数 ≥40 且全部带
   verified 指针（含计划态转实证态的回写记录）；新增陷阱（completion 多播语义、ISR
   交错、volatile 豁免、mux 递归差异）回灌对应条目的 note；`kb_backfill` 记回灌条目数
   与清单指针。虚标实证（未上板就改实证态）即违规。
4. **裁剪开关交付**：产出 A 侧回退开关——逐款 `AIC_<X>_DRV_TEST=n` 即裁掉 B 侧测试命令
   （驱动本体与 A/B 共存不受影响）；交付说明写 `.drvport/trim-switch.md`：逐款开关名、
   裁剪语义（关 TEST / 关 native / 全关回 A 侧）、回退操作命令（defconfig 派生方式）；
   `trim_switch` facts 指向该文件。
5. **资产归位核验**：使用 `workspace` 槽位 Skill 核对代码、配置、板上用例、日志、报告、
   镜像各自落盘位置与命名约定；镜像与日志大文件已被 `.gitignore` 覆盖
   （`large_files_ignored`）；补丁集三件套（镜像 sha、证据、patch）齐备性按 H-08 流水线
   核对。
6. **仓卫生**：`git status --porcelain` 记录 `logs/closeout-git-status.txt`——只允许历史
   批次白名单 `?? ` 行；任何 `M ` / `D ` 行即违规，回退后重落；终态表、GOAL.md、KB 回灌
   的 git 状态如实记录（KB 文件在 pack 命名空间内修改，不属 SDK 树违规）。
7. 输出收尾结论：终态表路径与行数、KB 回灌条目数、裁剪开关说明路径、仓卫生状态、
   遗留风险清单（SKIP 行汇总 + display 残余 + 未实证 pending 符号）。

- 证据：写 `.drvport/evidence/closeout.json`（`hm2b.evidence/v2`，`platform` 与 `run_id` 绑定本轮 run；字段见 `knowledge-base/atomic/native/evidence/closeout.md`），facts 必须带 `final_state`（38 行终态表路径与行数核验；终态行逐款含 `status_basis`（六值枚举）、实测应答行/T3 启动链行的 `evidence_contains` 判据串与 T3 的 `mini_native` 独立字段——门禁核枚举、指针与文案-证据一致性，见第 1 条）、`kb_backfill`（回灌条目数）、`final`（布尔：`true`=终验模式，缺省/`false`=批次模式）与 trim 留痕（终验模式带 `trim_switch` 回退开关交付指针；批次模式可省略 `trim_switch`，但必须带 `trim_note` 字符串说明裁剪开关何时交付）；修订治理字段（R2 已落地门禁侧，R3 起严格字面语义）：`evidence_revisions`（步过门后被修订过的证据文件逐条申报 {step, reason, log}——过门时刻以本轮 run events.jsonl 该步最后 submitted 事件为准，evidence 文件 mtime 严格晚于该时刻即须申报（收尾整理类重写同样申报留痕，无窗口豁免），未申报的过门后修订即拒）、`kb_backfill_note`（`kb_backfill` 与盘面 `.drvport/kb-native.md` 数据行数对账的口径说明——对不平时必填，写明计数口径差异）；可选另带 `repo_hygiene`（仓卫生留痕）与 `leftovers`（遗留项清单）；`artifacts` 至少列一项本步产物。
- 三表对齐（终态推导唯一取数源）：`baseline-green` 的用例清单、`cases.results` 的批跑结论、`green-compare.final` 的收尾状态三表由收尾产物交叉核对——同一用例三处结论必须一致（cases 判 PASS 而 green-compare 标 env_limited/缺该行即矛盾，拒收不产出漂移的表）；对不平时先修证据来源文件再重新生成，不手改两处让它「看起来一致」。
- GOAL 回写核对：closeout 时把 `.drvport/GOAL.md` 的批次进度表（款名/批次/纯度/等价/终态五列）回写终态——终态有 PASS 行时，等价列不得残留「待板上 A/B」；GOAL.md 与终态表两处以终态表为准回修。
- 通用条款：时间戳一律注入不手写——evidence 头 `recorded_at` 用 `date -u +%Y-%m-%dT%H:%M:%SZ`（ISO8601）生成写入，正文/日志/清单里的日期与时刻同法取 `date` 输出；出现手写时间戳即证据无效。
- 通用条款：计数类申报（行数/条目数/处数/款数）一律从交付件现算并附命令（`grep -c` / `wc -l` 等，命令与输出贴进 note 或日志），不接受心算数、记忆数或旧报告转抄；`kb_backfill` 须与盘面 `.drvport/kb-native.md` 数据行数对账（`|` 开头、非分隔行、非首个表头行的行数），口径不同必须带 `kb_backfill_note` 说明。
- 已知陷阱：终态表混入「待查」行（evidence 指针为空）——门禁直接拒；SKIP 无 reason 同拒。
- 已知陷阱：KB 回灌时把 `待批次实证` 批量替换成实证态日期——只有真上板过的场景才能转，转错即伪证。
- 已知陷阱：批次模式 SKIP 行 purity 伪写 "PASS"（款未移植却报纯度过关）——门禁该行放行，但与
  driver-port/build 证据对不上，属伪证；批次未到就如实写 "pending"。

## 批次模式与终验模式（facts.final）

run 按 GOAL 批次表（c0→c1→c2→c3）分批推进，closeout 由证据 facts 的 `final` 布尔
选择语义（缺省 `false`）：

- **批次模式（`final` 缺省或 `false`）**——分批中途的事实态提交：
  - 已完成款（如 pilot 批 wdt）：`verdict=PASS` + `purity=PASS`（恒真，不弱化）+
    `equivalence=PASS`（或 N/A 前缀）+ evidence 指向该款实证（driver-port 与
    green-compare 证据路径）；
  - 未到批次款（其余）：`verdict=SKIP` + `reason="批次未到（cX 计划，见 GOAL 批次表）"`
    + `purity="pending"`（批次未到的事实态，不得伪写 PASS）+ `evidence` 指向
    `.drvport/native-inventory.json`（survey 盘点）+ `layer` 按 inventory verify；
  - `trim_switch` 可省略（裁剪开关属全量验收交付），省略时 facts 必须带非空
    `trim_note` 字符串（如「裁剪开关随 M6 全量验收交付（补丁集 reverse-apply
    即裁剪）」）。
- **终验模式（`final === true`）**——38 款全量完成后的终局收口，语义不弱化：
  38 行全部 `verdict=PASS` 且 `purity=PASS`、`equivalence` PASS 或 N/A 前缀；
  **零 SKIP**（任何 SKIP 门禁直接拒「终验模式不允许 SKIP」）；
  同一 run 的终验镜像必须完成三层专项及产品 XTS 基础 `Level1`（由 `cases` 门禁取证），
  批次镜像或仅构建的镜像不能终验；
  `trim_switch.defconfig` 必须存在。
- 两模式共有硬校验：38 行、名单与 survey 盘点交叉、`layer ∈ T1/T2/T3`、每行
  evidence 存在、`kb_backfill ≥ 40`。

## 约束条件

- 不新增移植、不改驱动代码、不重跑用例；终态表由证据推导，不手造行。
- 产物红线沿袭：只新增文件（终态表、trim-switch 说明、日志）；KB 回灌修改限于
  `knowledge-base/atomic/native/` 命名空间；禁止修改厂商既有文件。
- `SKIP` 必须带 reason 且指到证据；无 reason 的 SKIP 门禁拒收。
- KB 回灌 verified 只写真实上板实证，计划态不许改写成实证态。
- 证据只写事实不写结论词：终态行带指针，不带「已交付」。
- 不改动平台声明 `protectedSource` 中的任何路径。
- 不提交、不推送。

## 提交

```
node .hm2b/bin/hm2b.js submit --step closeout
```
