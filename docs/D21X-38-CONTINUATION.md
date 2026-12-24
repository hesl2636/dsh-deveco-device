# D21x 38 款驱动自动迁移闭环 —— 接手方案（2026-12-24）

> 输入：`HANDOFF-D21X-38.md`、插件当前未提交改动、原项目副本 `/root/work/d21x-clean-test`
> 隔离工作副本：`/root/work/d21x-autoloop`（禁止直接改原项目或旧 run 的生产状态）
> 本文是团队共享的设计契约；实现以本文第 3、4 节为准。最终说明见 `HANDOFF-D21X-38-V2.md`。

## 1. 问题重述与根因

用户的要求是：**一次启动后，插件自动推进全部 38 款驱动的迁移、构建、上板、比对、失败修复与续测**。
旧流程只跑 10 款不是单点 bug，而是四层断链：

| 层 | 旧状况 | 根因 |
| --- | --- | --- |
| 调度发现 | 盘点 38 款，执行 10 款 | 没有逐款机器可执行的交接；`plan.json` 无逐驱动静态项；现场另起的 `tmp/cases-ab-manifest.json` 只有 10 对命令 |
| 迁移执行 | 第一版执行器能扫描/编译/采集，但只打印「下一项」 | 没有持久化逐款状态、重试次数、失败分类、产物；主控不写源码或写错时首个缺件会反复占用队列；编译只做一次；`--prepare` 只编译一款 |
| 命令与证据 | 计划固定要求 `ab_<x>_a/b` 与 `DSH_AB_EXPORT` | 旧镜像没有这些符号；已有 `test_*` / `test_*_native` / 别名/人工 Markdown 无法接入；登记映射、探针质量审查、T3 独立镜像绑定缺失 |
| 信任边界 | 有 `reason+evidence` 的 `blocked_drivers` 一律被隔离 | `display` 的残余改写、`dce` 的占位源码被当成硬件限制；`compat` 头文件仍转发 `rt_*`、H-06 注册表仍是静态样例、T3 只凭日志标记 |

已核实（接手时）：`pnpm run test` 15 个测试文件 98 项全过；原 run 23 步状态 completed，但
`driver-port.json` 中 38 款里只有 36 条 purity、29 条 hal_seq、4 条 blocked；旧 run 的
`closeout` 把 28 款写成 `batch incomplete`，`diagnose` 为 `insufficient`。旧固件确实只有 10 对
命令有板测日志、L2/L3 全 N/A。历史结果不能当本轮通过。

## 2. 目标与非目标

**目标（本轮交付）**

1. 逐款迁移闭环：持久化 ledger（状态/重试次数/失败分类/产物/下一次动作），`--auto/--compile`
   循环扫描、自动增量编译所有就绪款、推进到下一款；无进展的缺件按次数隔离/延后，源码变化后
   自动重新入队；已完成款不被覆盖；输出机器可读的下一工作单，由 hooks 自动交给主控。
2. 命令登记可扩展：保留 `DSH_AB_EXPORT` 自动路径，新增受控的显式登记映射（JSON / Markdown
   代码块）支持旧 CLI、别名与多场景；两侧命令必须不同且都在本轮 ELF 中注册；探针静态审查
   拒绝相同实现、常量回填、缺读回/事件；串口只发送计划中声明的命令，不执行任意 shell。
3. 信任边界收紧：区分真硬件限制与可修复软件缺口（`display`/`dce` 等重新入队）；`blocked`
   必须结构化成硬件类且不能带残余/占位/未完成语义；覆盖检查、执行器、面板使用同一判定。
4. T3 证据不再是标记：要求独立 mini-native 变体构建记录（独立 defconfig/镜像/ELF/boot 版本）、
   镜像与启动日志归属、逐款真实读回字节数；缺一项不能登记 T3 PASS。
5. 联动与恢复：`oh_wsl_exec` / turn-stopping 能识别带 `cd &&`、环境变量、绝对路径、包装的
   run/submit/resume/compile 命令，并在会话恢复时重新安装执行器；plan 缺失时给出可执行回退指令；
   串口锁、重连、心跳、长耗时与中断清理更稳；提交前自动补字段保留人工证据；面板显示在途状态。
6. 在 `/root/work/d21x-autoloop` 真实副本上跑通执行器分析（不烧录、不向旧固件发命令），产出
   逐款真实缺口报告与硬件/软件分类；真实硬件结论仍以新 run 的烧录、串口证据为准。

**非目标（本轮明确不做）**

- 不向 COM7 旧固件发任何新命令，不烧录、不改 `/root/work/d21x-clean-test`（只读）。
- 不把旧 run 证据搬进新 run 冒充通过；不手写时间戳、不伪造事件/日志/硬件限制。
- 不承诺在未接实板时宣称 38 款真板通过；真板验收必须由新的 `hm2b` run 在烧录授权和
  flash-gate 之后完成。

## 3. 执行器 v2：数据结构与状态机

目录：`logs/hm2b/<run_id>/driver-batch/`（运行期资产，由插件安装；能力包 611 文件不动）。

### 3.1 ledger（`ledger.json`，原子写入）

```jsonc
{
  "schema": "dsh.driver-batch-ledger/v1",
  "run_id": "R...", "step": "driver-port", "plan_sha256": "...",
  "updated_at": "2026-12-24T...Z", "max_attempts": 3,
  "counts": { "total": 38, "verified": 0, "needs_author": 38, "needs_compile": 0,
              "compile_failed": 0, "deferred": 0, "hardware_blocked": 0 },
  "next": { "driver": "dma", "action": "author", "attempt": 1, "max_attempts": 3,
            "failure_class": "missing_files", "issues": ["..."], "files": ["..."],
            "codes": ["missing_files"] },           // 或 null
  "drivers": {
    "dma": {
      "driver": "dma", "wave": "C0", "layer": "T1",
      "status": "needs_author",       // pending|needs_author|needs_compile|compile_failed|verified|deferred|hardware_blocked
      "attempts": 1, "max_attempts": 3, "attempts_exhausted": false,
      "failure_class": "missing_files", "codes": ["missing_files"], "issues": ["..."],
      "source_sig": "sha256:...",      // 计划文件 + 测试源码 + 登记内容摘要；变化即视为有进展
      "artifacts": { "compile_log": null, "static": "...", "purity_nm": null, "hal": null },
      "last_attempt_at": "...", "last_progress_at": "...", "updated_at": "..."
    }
  },
  "deferred": ["..."], "hardware_blocked": ["..."]
}
```

规则：

- `verified`：当前步骤对这款的全部检查通过（driver-port：文件存在、登记/静态检查、HAL、对象已编且纯度 PASS；
  build：链接 map 含对象、purity 对象在 build 证据中；cases/closeout 以现有证据为准）。
- `needs_compile`：源码级已无 issue，只差编译对象；`--auto/--compile` 自动编译并重新分析，可连续编译多款。
- `needs_author`：存在源码/回调/登记/静态/HAL/链接/purity/编译错误等主控必须处理的问题。
- `attempts`：同一 `source_sig` 被交给主控或编译仍未解决时递增；`source_sig` 变化即重置为 1 并
  清除 `deferred`。达到 `max_attempts`（默认 3，`DSH_BATCH_MAX_ATTEMPTS` 或 `--max-attempts` 可调）
  仍无进展 → `deferred`，选择 `next` 时跳过，继续其他款；所有款都 deferred 时 `next=null` 并明确报告。
- `hardware_blocked`：仅接受第 5 节的**硬件类** blocker；软件类/覆盖缺口/占位/残余不得进入。
- `next` 选择：优先 `needs_compile` 自动处理；其余按 attempts 升序、再按 wave/driver 排序，绝不反复
  只挑同一款；被 `hardware_blocked`、`verified`、`deferred` 的不参与。
- 每次运行保留已完成款（`verified` 且 `source_sig` 未变不重复编译）；ledger 原子写（tmp+rename）。
- 输出末尾包含一行 `[DSH_NEXT] <单行 JSON>` 与人类可读工作单，供 hooks/主控/面板消费。

### 3.2 模式

| 模式 | 行为 |
| --- | --- |
| 默认 / `--auto` | 分析 → 自动编译所有就绪款 → 重新分析 → 写 ledger → 输出下一工作单；不会写源码 |
| `--compile` | 与 `--auto` 相同的推进循环（主控完成一款源码后调用） |
| `--review` | 只读分析（不编译、不改源码/证据），更新 ledger 并输出进度与下一工作单；用于 turn-stopping |
| `--prepare` | submit 前：先跑推进循环，再按现有逻辑补 `driver-port`/`build` 证据字段 |
| `--status` | 仅打印 ledger/摘要（可 `--json`） |
| `--requeue <driver>` | 清除指定款 deferred 与 attempts，重新入队 |

`main.mjs` 仍保留 run/session/step 绑定校验；任何写入前 `ensureActive()`。

## 4. 命令登记、探针与 T3

### 4.1 登记映射（与 `DSH_AB_EXPORT` 并存）

优先级：显式登记文件 > 手工 Markdown 中的登记块 > `DSH_AB_EXPORT` 宏推导 > 默认 `ab_<x>_a/b`。

- 项目级 `logs/hm2b/<run_id>/driver-batch/registrations.json` 或
  `.drvport/native-ab-registrations.json`（后者可跨 run 复用，执行器只读）。格式：

```jsonc
{ "schema": "dsh.driver-ab-registrations/v1",
  "drivers": { "dma": { "probes": [
    { "name": "dma_memcpy", "scenario": "readback-event",
      "a_cmd": "test_dma_memcpy 4096", "b_cmd": "test_dma_native_memcpy 4096",
      "protocol": "dsh" } ] } } }
```

- Markdown 登记块：`logs/ab-plan/<driver>.md` 中 fenced code block，语言标记 `dsh-ab` 或
  `json dsh-ab`，内容同上单个 probe 数组（也接受完整 `{probes:[...]}`）。
- 默认宏路径：`DSH_AB_EXPORT(dma, probe_original, probe_native)` → `ab_dma_a/b`；
  `DSH_AB_EXPORT(dma_boundary, ...)` → `ab_dma_boundary_a/b`（场景 boundary/timeout/repeat 同旧规则）。
- `plan.rows[].probe` 仍为第一场景、`extra` 为其余（兼容 linkReport/verify/closeout）；新增
  `row.registration = { source, requiresExportMacro, issues, probes }`。
- 安全约束：命令必须匹配
  `^[A-Za-z0-9_][A-Za-z0-9_.:/#+=,-]*(?: [A-Za-z0-9_.:/#+=,@-]+)*$`（无引号、`;|&$\`<>()\n`），
  每个首 token 必须在本轮 ELF 的 `__fsym_*` 符号表中；`a_cmd !== b_cmd`；name 唯一；
  scenario ∈ `readback-event|boundary|timeout|repeat|...` 白名单（允许 `[a-z][a-z0-9_-]*`）。
- 旧 CLI/别名可只输出原始文本：登记条目可写 `protocol: "legacy"` 并给 `a_readback`、`b_readback`、
  `a_event`、`b_event` 正则（每个需恰好一个捕获组，数值/字符串），由 `verify` 从真实回显提取
  `DSH_SNAP`/`DSH_EVENT` 等价物；没有解析到即失败。默认 `protocol: "dsh"` 仍要求
  `DSH_RESULT/DSH_SNAP/DSH_EVENT` 标记。**禁止**把 A/B 指向同一 API、常量、或同一命令。
- 探针审查（`probe_audit`）：两侧回调必须存在且签名匹配、函数体归一化后不得相同、不得同时只调
  同一 API/只回填常量、必须产出真实 readback 与 events（dsh 宏或 legacy 正则齐全）；纯静态可
  判定的项在 driver-port 报 issue，不可判定项在 cases 由真实输出判定。ELFF 中所有场景的双侧命令
  都要存在；`build.ab_coexist.commands` 使用解析后的命令清单。

### 4.2 T3 mini-native 变体证据（`t3.mjs`）

- 新增独立变体记录 `logs/hm2b/<run_id>/driver-batch/mini-native/variant.json`：

```jsonc
{ "schema": "dsh.mini-native/v1", "run_id": "R...", "variant": "mini-native",
  "variant_id": "mini-native-<stamp>", "defconfig": "..._mini_native_defconfig",
  "image": "...", "image_sha256": "...", "elf": "...", "elf_sha256": "...",
  "map": "...", "boot_version": "<唯一构建戳>", "built_at": "...",
  "drivers": ["qspi","spi","spinand","spinor"],
  "boot_log": "logs/mini-native/boot.log", "boot_log_sha256": "...",
  "serial": { "port": "COM7", "baud": 115200 }, "captures": {
    "qspi": { "log": "...", "bytes": 4096, "line": "DSH_CHAIN qspi mini-native 4096" } } }
```

- `verify.closeout` 对 T3：必须有本 run 的 `variant.json`，镜像/ELF/hash 非空且与主构建
  `build.sha256` 不同（独立变体）、`boot_log` 内容含变体 `boot_version` 且包含
  `DSH_MINI_NATIVE_BOOT <variant_id> <boot_version>` 标识、每款 T3 有唯一
  `DSH_CHAIN <driver> mini-native <正字节数>` 且 readback 字节数 > 0、ELF 含
  `__fsym_dsh_t3_chain_<driver>` 链读回入口、捕获日志摘要与 `captures[driver].log` 一致且
  归属该变体启动会话（位于 boot 标记之后）；缺任一项 → T3 不得 PASS。
- `main.mjs --mini-native <artifactDir>`：由真实构建/启动产物生成 `variant.json`（校验产物摘要、
  ELF 符号含 T3 链读回入口、启动日志归属；不满足即失败）。
- 仅记录主镜像 boot 日志中一行 `DSH_CHAIN` 不再足以通过 T3。
- 真实构建配方见 `docs/T3-MINI-NATIVE.md`；板端启动/捕获证据未取得前标 `PENDING-HW`。

## 5. 硬件限制 vs 软件缺口（共享判定）

`classifyBlocker(entry)`：

- 有 `kind` 时：`hardware_missing | board_variant | unsupported_in_sdk` 为硬件；`software|coverage_gap|incomplete|unknown` 为软件。
- 无 `kind` 的历史数据：reason/evidence 必须都存在；reason 命中硬件缺失语义
  （`该板缺少|目标板无|无 ... 硬件|硬件缺失|未装|未焊接|board lacks|no .*hardware|not populated|unsupported|无 DCE Kconfig/硬件定义` 等），
  且**不得**同时命中软件未完成语义
  （`占位|placeholder|stub|residual|残余|部分|未完成|需重写|待实现|incomplete|partial|TODO`）。
  否则判为软件 → 重新入队；`isCoverageGap` 永远不是硬件限制。
- 旧数据判定（无 `kind`）：`display` → 软件（重新入队）；`dce` → 软件（旧 reason 含“占位”，重新入队核查，不能直接当硬件）；
  `spinor` → 软件（旧 reason 含“需重写”）；`spi` → 硬件（可隔离，保留证据）。**这是对遗留数据的保守默认**。
- 真源复核后的新 run 结构化判定（由主控写入并带真实 evidence 文件，reason 不得再含软件未完成词）：
  - `dce`：`kind: "unsupported_in_sdk"`。`AIC_DCE_DRV` 只定义于 `sys/d12x/Kconfig.chip`，`CLK_DCE`/DCE clk/reset 仅 d12x；
    d21x `Kconfig.chip` 无该驱动，SConscript 仅在 `AIC_DCE_DRV` 时编 `drv/dce`，`drv_dce.c` 仅为说明注释。D21x 无 DCE 支持。
  - `spinor`：`kind: "board_variant"`。本板 NAND-only（QSPI0=SPINAND，QSPI1-4 未启，`RT_USING_SFUD/FAL/MTD_NOR` 未开，
    所有 d211 配置仅 SPINAND，无 d211 NOR 板型）；仅 `spinor_sfud/fal` 胶水且未编。缺 native 源是次要问题。
  - `spi`：`kind: "board_variant"`。仅 QSPI1-4 且 `*_BUS_SPI` 才注册 SPI 总线，本板只有 QSPI0=SPINAND。
  - `display`：仍是软件缺口（DE/UI 已部分迁移，FB/panel/DSI/RGB/LVDS/video 残余需继续实现），不得登记硬件限制。
  - T3：qspi/spinand 硬件在位，必须走独立 mini-native 变体 + 启动链读回；未取得板端证据前是 `PENDING-HW`，不得宣称 PASS。
- 所有消费方（`submission.ts`、`coverage.ts`、`anti-fraud.ts`、`verify.mjs`、`main.mjs`、面板）
  必须使用同一判定，禁止各自写宽松正则。硬件 blocker 仍需可回查的 evidence 路径存在。

## 6. 联动、恢复与呈现

- `oh_wsl_exec` 触发：识别真实执行了 `hm2b.js run|submit|resume` 或 `driver-batch/main.mjs --compile|--auto`
  的 shell 命令（含 `cd ... &&`、`env K=V`、`VAR=...` 前缀、绝对/相对路径、`bash -lc "..."`、
  `npx`/`node` 调用），而不仅是行首直接 `node`。仅在命令确实以 hm2b 为可执行入口时触发；只读
  工具/grep/echo 示例不触发。`driver-batch/main.mjs --compile` 触发同轮推进，输出下一工作单。
- turn-stopping：在 `driver-port/build/cases/green-compare/closeout` 使用 ledger 生成「当前第 N 款 /
  已完成 X/38 / 重试 a/m / 下一动作」的精准续推；重启/恢复后重新安装资产、按 binding 校验；
- plan 缺失但 run 在 cases/green/closeout：不崩溃，明确输出「返回 driver-port 重新生成计划」；
  `--reuse-baseline`/SDK 路径/已有改动/证据归属检查保持/补齐；
- 串口：锁过期、心跳短暂空/缺失、烧录后重连、中断清理（SIGINT/SIGTERM/Abort）、单次回显上限、
  长耗时专项不误超时；每次仅发计划内命令；失败对从 A 重跑、成功对校验摘要后复用；
- 比对失败写 `retry-<scenario>.json`；复测后重新判定；保留 `cases` 证据不可变；真实 hm2b 回退
  需走受支持路径（重开 cases / resume --retry / 重新提交），不得直接改 `.hm2b` 状态；
- 面板：把 ledger 的当前动作、attempt/最大次数、失败分类、deferred/hardware_blocked、更新时间
  呈现在驱动矩阵/快照中，与「已验收」分离；历史 run 不回写；
- 文档：README 增加执行器 v2 用法、登记映射、T3 证据、恢复与边界；`HANDOFF-D21X-38-V2.md`
  汇总本轮实际验证与剩余硬件事项。

## 7. 工作流拆分（智能体团队）

| 任务 | 负责 | 写范围 | 关键交付 |
| --- | --- | --- | --- |
| T1 执行器闭环 | executor | `assets/driver-batch/{common,ledger,migrate,main}.mjs`、`tests/driver-loop.test.ts` | ledger 状态机、自动编译循环、next 工作单、重试/defer、保留已完成款 |
| T2 登记/探针/串口 | probes | `assets/driver-batch/{plan,serial,verify}.mjs`、`aic_drv_dsh_ab_native.h`、`tests/driver-probes.test.ts` | 显式登记/别名/legacy 解析、探针审查、命令白名单、串口健壮性 |
| T3 策略/触发/hook | policy | `src/drvport/{coverage,submission,anti-fraud,driver-batch,hooks}.ts`、`src/wsl/tools.ts`、`src/drvport/register-drvport.ts`、`assets/agents/drvport-architect.md`、`tests/driver-policy.test.ts` | blocker 分类、触发识别、plan 缺失回退、hook 工作单、自动补字段 |
| T4 面板 | panel | `src/panel/{driver-matrix,snapshot,types}.ts`、`src/client/panel-ui.ts`、`tests/driver-panel-batch.test.ts` | 在途状态/下一动作/重试展示 |
| T5 真实 38 审计 | audit | `docs/D21X-38-REAL-AUDIT.md`、WSL `/root/work/d21x-autoloop`（只读/仅副本） | 真实缺口清单、证据根因、硬件 vs 软件结论、执行器在真实副本的实测 |
| T6 T3 mini-native | t3 | `assets/driver-batch/t3.mjs`、`tests/driver-t3.test.ts`、`docs/T3-MINI-NATIVE.md`；与 executor 协调 main 接线 | 独立变体记录/校验、启动链归属、T3 结论 |
| T7 真实迁移试点 | real-migrate | `docs/REAL-PILOT.md`、`docs/real-migration/`；WSL `/root/work/d21x-real` | T1 旧/新 CLI 登记映射、T3/dce/spinor 真源核查、真实副本验证 |
| T8 集成验收 | lead | README、HANDOFF v2、跨模块修复、最终 full check | 全量测试、真实副本复测、最终报告 |

**协作约定**

- 只改自己写范围内的文件；需跨范围改动先在共享任务/消息里说明，由 owner 修改或 lead 集成。
- 共享接口以本文为准；`plan.rows[].probe/extra/registration`、`ledger.json`、`[DSH_NEXT]` 不得单方面改名。
- 每项改动配回归测试；不得删除/放宽已有安全断言；新增测试放各自文件，避免多人编辑同一测试文件。
- 真实项目 `/root/work/d21x-clean-test` 只读；实验用 `/root/work/d21x-autoloop` 或临时目录。
- 不烧录、不向 COM7 旧固件发命令；需要板测的结论标 `PENDING-HW`。
- 完成前各自运行 `pnpm run typecheck`、相关 vitest；最终由 lead 跑 `pnpm run check`。

## 8. 验收标准

1. `pnpm run check` 全过（typecheck、build、全部既有 + 新增测试）。
2. 新执行器测试覆盖：38 款顺序推进、自动编译多款、缺件不阻塞、attempt 达上限 defer 后跳下一款、
   源码变化重新入队、已完成款保留、ledger 原子/绑定校验、`--review` 只读、`--prepare` 自动补字段、
   plan 缺失报错可处理。
3. 登记测试覆盖：显式 JSON/Markdown、旧 CLI legacy 正则、别名 ELF 符号、双侧相同/常量/缺回调拒绝、
   非法命令不发送、串口超时/心跳/恢复。
4. 策略测试覆盖：display/dce/spinor 旧证据重新入队、spi 硬件隔离、弱 blocker 拒绝、触发命令
   各形态识别、plan 缺失回退、ledger 工作单进入 steer。
5. 面板测试覆盖：ledger 在途/重试/deferred 展示且不影响 verified 统计。
6. T3 测试覆盖：仅主镜像标记 → 拒绝；完整独立变体记录/启动日志归属/读回 → 通过；哈希/版本不符拒绝。
7. 真实副本实测报告：执行器在 `/root/work/d21x-autoloop` 上跑出逐款状态与下一工作单（无烧录/无旧固件命令）；
   列出真实剩余缺口、硬件限制与需新 run 验证项。
8. 文档更新：README、新 handoff、方案/审计文档可复现。
