# closeout

## facts 字段

`final_state`、`kb_backfill`、`final`（布尔，缺省 false=批次模式）、trim 留痕
（终验模式带 `trim_switch`；批次模式可省略 `trim_switch`，省略时必须带 `trim_note`
字符串）（可选：`repo_hygiene`、`leftovers`、`evidence_revisions`、`kb_backfill_note`）；
终态表行字段另含 `status_basis`（六值枚举）、实测应答/T3 启动链行的 `evidence_contains`
与 T3 行的独立 `mini_native` 字段

## gate 判据

- `final`：`true`=终验模式（38 款全量完成后的终局收口）；缺省/`false`=批次模式
  （GOAL 批次表 c0→c1→c2→c3 分批推进中的事实态提交）。
- `final_state`：指向 `.drvport/native-final-state.json`，必须存在且可解析；38 行与
  `survey` 的 38 款对平（逐款一行，多行少行即拒）；每行
  `{driver,purity,layer,equivalence,verdict,evidence}`：
  - `verdict` ∈ `PASS|SKIP`；`SKIP` 必带 `reason`（批次未到/环境受限/无硬件/启动链
    特例等，且能指到诊断或环境证据）——无 reason 的 SKIP 即拒；
  - `status_basis` ∈ `board_ab_pass|env_limited_recorded|t2_build_only|c0_absorb_no_axis|no_cli_face|mini_native_boot_chain`
    （终态口径枚举，逐行必填；允许枚举以平台声明 `evidence.nativeCloseout.statusBasis`
    为准，缺省回退此六值）——越枚举即拒（I-037 的机器面：终态口径不许
    「看起来没问题」这类自由文本）；
  - `evidence_contains`：「实测应答」类行（`status_basis=board_ab_pass`，或
    equivalence 文案含实测应答）必填——判据串须在所引证据文件中找得到
    （gate 逐文件核对至少一处命中）；文案宣称实测而证据只有构建记录/命令在链
    即拒（I-037）；
  - T3 启动链行（`layer=T3` 且 `verdict=PASS`）必须 `status_basis=mini_native_boot_chain`，
    并带独立 `mini_native` 字段 `{variant_id, boot_version, image_sha256, variant_file,
    boot_log, capture_log, chain_marker, readback_line?, bytes?, command?}`：
    `chain_marker` 为 `DSH_CHAIN <driver>`；`variant_file` 指向本轮
    `.../mini-native/variant.json`；`variant_file`/`boot_log`/`capture_log` 三者都必须
    列入该行 `evidence`；`evidence_contains` 为捕获日志中真实存在的正字节读回行
    `DSH_CHAIN <driver> mini-native <n>`（n≥1，整行 trim 后对账，允许提示符前缀）。
    普通 T2/build-only 证据、主镜像 boot 日志中的旧 `DSH_CHAIN` 标记、`<n>` 占位符或
    `DSH_CHAIN <driver>` 占位串均不能代替（gate 逐项核对，缺 `mini_native` 即拒）；
  - 批次模式：`PASS` 行 `purity` 必须 `"PASS"`；`SKIP` 行 `purity` 允许 `"pending"`
    （批次未到的事实态；款未移植却伪写 PASS 属伪证）；
  - 终验模式（`final=true`）：38 行全部 `verdict=PASS` 且 `purity="PASS"`——任何
    SKIP 即拒（「终验模式不允许 SKIP」）；
  - `layer` 与 `survey` 矩阵一致（T1/T2/T3）；`equivalence` 按层给指针（T1 三层
    判定日志、T2 构建+启动+hal-seq 审查、T3 启动链验证），批次模式 SKIP 行可写
    `N/A(批次未到…)`；
  - `PASS` 行的证据指针全部存在；「命令没报错」型指针（无判据日志）不构成 PASS；
    `SKIP` 行 evidence 指向 inventory（批次未到）或诊断/环境证据；
  - wdt✔（试点）一行在表且指向试点证据。
  失败示例：`verdict: "SKIP"` 无 reason；`equivalence: "都过了"`（结论词无指针）。
- 三表对齐：`baseline-green` 用例清单、`cases.results` 批跑结论、`green-compare.final`
  收尾状态三表交叉核对（收尾产物生成器执行）——同一用例三处结论必须一致；cases 判
  PASS 而 green-compare 标 env_limited 或缺该行即矛盾拒收，不产出漂移的表；
  `green-compare` 全部 ab_run 场景在 final_state 的 equivalence 指针里有落点。
- `kb_backfill`：`{count,entries}`——count ≥ 40；KB-N 表内 `待批次实证` 计划态条目在回灌
  后不得仍标实证缺失（回灌核对：count 与表内实证态条目数对平）；verified 指针格式
  `d211db 上板 <日期> <场景>`；把计划态虚标成实证态即拒。计数对账口径：`kb_backfill`
  与盘面 `.drvport/kb-native.md` 数据行数（`|` 开头、非分隔行、非首个表头行的行数）
  对平；口径不同（如按符号数计而非表行数计）必须带 `kb_backfill_note` 说明，无说明
  的不平即拒。
- `evidence_revisions[]`（修订治理，R2 门禁落地、R3 起严格字面语义）：步过门后被
  修订过的证据文件逐条 `{step, reason, log}` 申报——过门时刻以本轮 run 的
  events.jsonl 该步最后 `submitted` 事件 time 为准，evidence 文件 mtime 严格晚于
  该时刻且未申报即拒；申报行须带修订原因与关联日志指针（log 为项目内路径且
  存在）。「步过门 = evidence 冻结」，修订必须显式留痕。口径细则（R3）：无
  收尾批窗口豁免——收尾整理类重写（如 run_id 统一）同样属于「晚于过门时刻的
  mtime」，必须走 `evidence_revisions` 申报（reason 写明收尾整理用途）。
- `trim_switch` / `trim_note`：终验模式必须带 `trim_switch`（指向
  `.drvport/trim-switch.md`，必须存在；逐款开关名（`AIC_<X>_DRV_TEST` 等）、
  裁剪语义（关 TEST / 关 native / 全关回 A 侧）、回退操作命令三列齐）；
  批次模式可省略 `trim_switch`（裁剪开关属全量验收交付），省略时必须带非空
  `trim_note` 字符串说明何时交付（如「裁剪开关随 M6 全量验收交付（补丁集
  reverse-apply 即裁剪）」）；批次模式若已提前交付 `trim_switch`，同样按终验
  口径核验 defconfig 在位。
  失败示例：只写「已交付裁剪开关」而无逐款清单；批次模式既无 `trim_switch`
  又无 `trim_note`。
- GOAL 回写核对：`.drvport/GOAL.md` 批次进度表（款名/批次/纯度/等价/终态五列）与
  终态分布对平——终态有 PASS 行时等价列不得残留「待板上 A/B」；对不平即拒。
- `repo_hygiene`：git status 只允许历史批次白名单 `?? ` 行；`large_files_ignored: true`
  （镜像/日志被 `.gitignore` 覆盖）。`leftovers`：遗留项清单（SKIP 行汇总/残余依赖/
  未实证 pending 符号）。
