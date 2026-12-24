# D21x 38 款驱动自动迁移闭环 —— 接手完成报告（V2）

> 更新：2026-12-24。前一份交接见 `HANDOFF-D21X-38.md`；本文件是接手后的结果、证据与继续上板的操作说明。
> 结论先行：**插件侧的逐款自动迁移闭环已实现并全量测试通过；真实 SDK 在隔离副本上推进到 23/38 源码级 verified
> （另有 3 条结构化硬件限制、12 款待探针）；T3 已有独立 mini-native 变体真实构建级证据。未烧录、未向旧固件发命令、
> 未改 `/root/work/d21x-clean-test`；真板 38 款验收仍需新 run 与烧录授权。**

> **2026-12-24 环境/AiBurn 补丁**：DSH 端到端操作步骤已整理为
> [`docs/DSH-FULL-TEST-RUNBOOK.md`](./docs/DSH-FULL-TEST-RUNBOOK.md)，AiBurn 频繁重启/掉设备的根因与
> 安全恢复助手（`aiburn.mjs`）见 [`docs/AIBURN-RECOVERY.md`](./docs/AIBURN-RECOVERY.md)。
> 新增只读体检 `scripts/dsh-env-preflight.ps1`、重启加载新插件 `scripts/dsh-restart.ps1`；
> 本轮已补 WSL 绑定（插件仓库/父目录/`*` → `/root/work/d21x-clean-test`）并预置 5 款 legacy 登记与
> blocked-driver 草稿。**烧录只允许首次一次控制性 reload，之后走 `--skip-reload` / `aiburn.mjs`，
> 不得反复重启 AiBurn。**

## 1. 交接时的问题 → 本轮结果

| 交接遗留（`HANDOFF-D21X-38.md` §4） | 本轮完成情况 |
| --- | --- |
| P0.1 逐款迁移闭环：无持久状态/重试/自动编译/自动交给主控 | **完成**：`ledger.json` 持久逐款状态、attempts/defer/requeue、`source_sig`、结构化 `codes/failure_class`；`--auto/--compile` 一次编译所有就绪款并继续；`[DSH_NEXT]` 工作单进 hook/工具输出；`--prepare` 未完成时非零拒绝；已完成款保留；首个缺件不占队列 |
| P0.2 新命令/登记：只认 `DSH_AB_EXPORT`，旧 CLI/别名/人工 Markdown 未接入；探针质量无审查 | **完成**：显式 JSON/Markdown 登记（`registrations.json` / `.drvport/native-ab-registrations.json` / `dsh-ab` 代码块）+ `protocol:"legacy"` 真实回显提取（readback 单捕获、event 计数/捕获、post-prompt 异步事件）；两侧不同命令/API、ELF `__fsym_*` 校验；探针静态审查拒绝同体/同 API/常量/缺读回；串口只发计划内命令；**真实旧日志验证 5 款 T1**（dma/psadc/tsen/i2c/rtc） |
| P0.3 旧项目真实缺陷（静态注册样例、compat 转发、RTP、display 等） | **已审计到证据级并给修复清单**（`docs/D21X-38-REAL-AUDIT.md` §5/§10）；H-06 的 `register/initcall_run` 确实被 GC、compat 40 宏转 `rt_*`、RTP 因 `AIC_USING_RTP` 未开被裁、`display` 仍余 FB/panel/LVDS 原版对象、冲突守卫裁掉 cap/dvp/mac/spienc；**这些真实 SDK 修复未在本轮改源码**（见 §6 待办） |
| P0.4 区分硬件限制与未完成代码 | **完成判定与门禁**：共享 `classifyBlocker`（TS + 执行器镜像）；旧 `display/dce/spinor` 判软件重新入队，旧 `spi` 判硬件；真源复核后新结构化建议 `dce=unsupported_in_sdk`、`spinor=board_variant`、`spi=board_variant`，已在真实副本用 TS 分类器与执行器实测 `hardware=true` 且 evidence 存在 |
| P0.5 T3 不能只靠标记 | **完成校验 + 真实构建级变体**：独立 `_mini_native` defconfig、独立 image/ELF/map（与主构建全不同，主构建 5 项哈希未变）、`DSH_MINI_NATIVE_BOOT` 启动标记、`__fsym_dsh_t3_chain_qspi/spinand` 链读回命令；`validateMiniNative` 拒绝仅主镜像标记/复用镜像/缺读回/哈希不符/模拟记录；**未烧录，真板启动链 PENDING-HW** |
| P1 触发、恢复、面板、文档 | **完成**：`cd &&`/env/`bash -lc`/npx/引号/变量路径真实触发识别；显式 `main.mjs --compile` 不二次调用；plan 缺失可执行回退；cases 内先比对再发布（失败对同轮定向重测，避免重开已提交 cases）；串口锁/心跳/轮转/重连/中断清理/命令白名单；面板 ledger 在途叠层（不改验收口径）；README + 审计 + 试点 + T3 文档齐备 |

## 2. 最终验证（本轮实际执行）

| 验证 | 命令/对象 | 结果 |
| --- | --- | --- |
| 插件全量检查 | `pnpm run check`（typecheck + build + test），2026-12-24 11:06 | **通过：20 个测试文件 / 165 项测试全过**（接手时 15 文件 / 98 项） |
| 执行器真实副本最终冒烟 | `/root/work/d21x-lead` 合成 run `R20261224T030000Z-lead01`，最新资产 + 5 款 legacy manifest + 3 条结构化 blocker，`--review`/`--auto`/`--status --json` | **23 verified / 12 needs_author / 0 compile / 0 deferred / 3 hardware_blocked**；next=`ve`/`wri`（轮转）；无 DCE 编译尝试；输出见 `docs/audit/final-smoke/` |
| T1 旧日志登记校验 | `node docs/real-migration/validate-legacy.mjs --project /root/work/d21x-real` | **PASS 5/5**，全部真实旧 A/B 日志（dma 3/3、psadc 6/6、tsen 11/11、i2c 9/9、rtc 1/1），L1/L2/L3 全 PASS；事件为真实行为计数（不是时钟/行号/长度）；`pwm` 因无真实事件已移出 manifest |
| 真实 38 款审计 | `/root/work/d21x-autoloop` + 只读 `/root/work/d21x-clean-test` | 38 款逐款表、根因、缺陷行号、hm2b 恢复语义、P0-P2 修复清单见 `docs/D21X-38-REAL-AUDIT.md`；`docs/audit/` 存真实输出/ledger/compile 日志 |
| 真实执行器增量编译 | `/root/work/d21x-autoloop` 改 `aic_drv_gpio_native.h` 后 `--compile` | SCons 真实重编 `drv_gpio_native.c` + `test_gpio_native.c`（4.69s），ledger 记录 compile log；内容变化触发、仅 touch 不误触发（`trustCompile`） |
| 真实 T3 变体构建 | `/root/work/d21x-t3`，`scons -j16` | 变体 image `3573641d…`/ELF `0ada8e79…`/map `cbbd8252…`/defconfig `537c81ed…` 与主构建（`627b4a00…`/`0b7a6fda…`/`16651814…`/`ddbac291…`）全不同；主构建 5 项哈希不变；build-level record/validate 通过（boot/capture 为**模拟**并标 `simulated:true`，默认 closeout 拒绝；`allowSimulated` 仅离线查看） |

> **口径**：`ledger.verified` 只代表当前步骤（driver-port/build）的源码/静态/编译/纯度等检查通过，**不等于上板验收**；
> T3 的 qspi/spinand 在 driver-port 的 verified 仅是源级，closeout 另有独立变体+启动链硬校验；本轮 0 项新板测。

## 3. 真实数据最终状态（集成版执行器，合成 run 实测）

- **23 verified（driver-port 源级）**：16 款 T2（adcim efuse spienc syscfg dvp gpio hrtimer mac qep can ce cir epwm gpai rtp pm）
  + 5 款 T1 legacy（dma psadc tsen i2c rtc）+ qspi、spinand 源级。
  > 这是 driver-port 源/对象级：**不等于 build 已入链**。旧最终 map 真正链接 31/38（缺 cap、dvp、mac、rtp、spienc、dce、spinor）；
  > 其中 rtp（`AIC_USING_RTP` 未开）与 dvp/mac/spienc/cap（冲突守卫裁剪/配置）需按 §6 P0 修复后重编，build 步骤的 map 核对会拦住缺项。
- **12 needs_author**：`ve wri cap audio ge i2s mtop pwm sdmc wdt display uart`（均为 T1，主要缺真实探针/回调；
  `ve/wri` 另有结构性裁决，见 §7；`pwm` L2 可读回但缺真实行为事件；`display` 旧残余仍为软件缺口）。
- **3 hardware_blocked**（新结构化，evidence 指向项目内真实 SDK/配置文件）：
  - `dce`：`kind:"unsupported_in_sdk"` —— `AIC_DCE_DRV`/DCE 时钟/复位仅 d12x；d21x 无该驱动，`drv_dce.c` 仅说明注释。
  - `spinor`：`kind:"board_variant"` —— 本板 NAND-only（QSPI0=SPINAND），无 d211 NOR 板型，`RT_USING_SFUD/FAL/MTD_NOR` 未开。
  - `spi`：`kind:"board_variant"` —— 仅 QSPI1-4 且 `*_BUS_SPI` 才注册总线，本板只 QSPI0=SPINAND。
  - 可直接复制：`docs/real-migration/blocked-drivers.json` 或 `docs/audit/blocked-drivers.suggested.json`。
- 原项目 `/root/work/d21x-clean-test`：**全程只读未改**；autoloop / real / lead / t3 为隔离副本；`docs/` 中
  `audit/executor-run/`、`audit/final-smoke/` 是副本合成 run 输出，**不是新 run 验收证据**。

## 4. 本轮新增/修改的主要文件

- 执行器（`assets/driver-batch/`，随 run 安装）：`main.mjs`、`common.mjs`、`ledger.mjs`(新)、`migrate.mjs`、`plan.mjs`、
  `probes.mjs`(新)、`serial.mjs`、`verify.mjs`、`t3.mjs`(新)、`aic_drv_dsh_ab_native.h`(升级)。
- 插件：`src/drvport/coverage.ts`、`submission.ts`、`driver-batch.ts`、`hooks.ts`、`anti-fraud.ts`、
  `register-drvport.ts`、`src/wsl/tools.ts`、`assets/agents/drvport-architect.md`；面板 `src/panel/{driver-matrix,snapshot,types}.ts`、
  `src/client/panel-ui.ts`；`README.md`。
- 测试：新增 `tests/driver-loop.test.ts`(9)、`driver-probes.test.ts`(15)、`driver-policy.test.ts`(19)、
  `driver-t3.test.ts`(13)、`driver-panel-batch.test.ts`(9)；扩展 `driver-batch.test.ts`、`driver-coverage.test.ts`；
  仅更新既有 `tests/anti-fraud.test.ts` 的 dce 面板期望（旧 `skipped`→按 §5 为 `incomplete`）。
- 文档/证据：`docs/D21X-38-CONTINUATION.md`（设计与契约）、`docs/D21X-38-REAL-AUDIT.md` + `docs/audit/`、
  `docs/REAL-PILOT.md` + `docs/real-migration/`、`docs/T3-MINI-NATIVE.md` + `docs/t3-producer/`。

## 5. 开启新真实 run（推荐操作）

1. **加载新插件**：本轮 `pnpm run check` 构建 `lib/` 后，**必须完全重启 DSH Desktop** 才会加载新钩子与面板；可在外部 PowerShell 运行 `scripts/dsh-restart.ps1`，再用 `scripts/dsh-env-preflight.ps1` 确认 `lib build OK` 与 `loaded build OK`。未重启前不要用旧进程声称新行为生效。完整步骤见 [`docs/DSH-FULL-TEST-RUNBOOK.md`](./docs/DSH-FULL-TEST-RUNBOOK.md)。
2. **准备 pilot 产物（2026-12-24 已为当前机器预置）**：
   - `docs/real-migration/native-ab-registrations.json` 已复制到原项目 `.drvport/native-ab-registrations.json`（5 款 T1 legacy：dma/psadc/tsen/i2c/rtc）。
   - 新 run 的 `driver-port` 证据草稿里写入 `logs/real-migration/blocked-drivers.json` 的 `blocked_drivers`（3 条）；
     **不要复用旧 run 的 `driver-port.json`**（run_id 不符，且旧 blocked 含软件项）。
   - WSL 绑定已补（插件仓库、父目录、`*` → `/root/work/d21x-clean-test`，原文件备份 `wsl-bindings.json.bak-20261224`）。
   - 如需保留旧镜像/旧成果，先备份 `.drvport/`、`logs/`、SDK 改动；本插件不自动迁移旧 run 证据。
3. **新建 run**：在 DSH 用 `/hm2b-run --reuse-baseline R20261222T121645Z-4092ef`（旧基线前 12 步可复用；新 run 从
   driver-port 开始），或 `/hm2b-run --new`。不要直接改 `.hm2b` 状态/事件；不要向旧固件发命令。
4. **按 `[DSH_NEXT]` 推进**：
   - driver-port：执行器自动生成 38 款计划/工作单/ledger；5 款 legacy 已就绪，3 款硬件受限；其余 12 款按
     `docs/REAL-PILOT.md` §4 的 probe 计划在 `test_<x>_native.c` 实现 `probe_original/probe_native` +
     `DSH_AB_EXPORT`，写回后执行返回的 `node "$Q/main.mjs" --compile`；`deferred` 用 `--requeue` 或改源码自动重入队。
   - `--prepare` 会在 submit driver-port 前自动补 purity/hal_seq；未完成会拒绝并给工作单；`build` 的 `--prepare`
     核对 ELF 命令与 map/purity；写 `build.json` 时确保含 `elf/elf_sha256/map/map_sha256`（T3 还要求）。
   - cases：先核对 version/镜像/启动；A/B 结果同轮预判，失败对自动重测；green-compare/closeout 按证据门禁。
   - burn：按 `docs/DSH-FULL-TEST-RUNBOOK.md` Step 4 / `docs/AIBURN-RECOVERY.md` 的 AiBurn 安全流程；
     `d211-flash-auto.sh` 退出 2「未等到设备」时**禁止重跑默认 ini**，先 `aiburn.mjs --check` 再 `--start-burn` / `--recover --start`。
     10 分钟重启预算由 `guardAiBurnRestartCommand` 强制（`--skip-reload` 不受限；强制重启用 `DEVECO_ALLOW_AIBURN_RESTART=1`）。
   - T3：按 `docs/T3-MINI-NATIVE.md` 构建独立 `_mini_native` 变体（`docs/t3-producer/` 脚本/补丁可参考），烧录变体后
     按 `--mini-native <artifactDir>` 记录真实启动/捕获；没有真板日志不要伪造（模拟记录会被 closeout 拒绝）。
5. **先修真实 SDK P0 再谈全量**：见 `docs/D21X-38-REAL-AUDIT.md` §10（H-06 入链、去 compat 转发、重做 integrate、
   RTP、恢复被冲突守卫裁掉的外设、刷新 build 证据）；否则 38 款验收会被门禁/证据自洽性卡住。

## 6. 仍需完成的真实 SDK / 板测（本轮未做，不是插件能力缺口）

**P0 镜像与证据自洽（审计 §10）**
1. H-06 真正入链：`aic_native_dev_register`/`aic_native_initcall_run` 在最终 map 非零、驱动 init 使用
   `AIC_NATIVE_DEVICE_INIT` 并真实注册；重做 integrate 证据，废弃 `init_probe.c`/静态 registry fixture。
2. 替换 `aic_consumer_compat.h` 的 40 条 `rt_*` 宏转发为真实 native/H-06 分发；87 个消费文件复核；重做 consume 证据。
3. RTP 重新入链（打开 `CONFIG_AIC_USING_RTP`，处理 `touch_input.cpp` 冲突）；恢复被冲突守卫裁掉的 cap/dvp/mac/spienc
   或在无冲突通道/板型上验证；刷新 build 的 map/purity_objects/ab_coexist（旧证据过期：13 对来自 15:30 旧 strings，
   最终 ELF 真同名对仅 10、纯度为 35 中 4 个不在 map）。
4. 真板构建→烧录→serial→cases→green-compare→diagnose→closeout（需用户烧录授权与 flash-gate；本轮 0 项新板测）。

**P1/P2**
5. 剩余 12 款 T1 探针（`docs/REAL-PILOT.md` §4 已给每款 API/读回/事件/超时/恢复计划）；`pwm` 需真实脉冲/IRQ 计数的 L3；
   `display` 残余 FB/panel/DSI/RGB/LVDS/video 实现与双侧测试。
6. T3 真板：烧录独立 mini-native 变体并采集 `DSH_MINI_NATIVE_BOOT`/`DSH_CHAIN` 读回（qspi/spinand 可本板；spi/spinor 需替代板型）；
   `SConstruct` 的 TEMPFILE 链接 workaround 目前只在 `/root/work/d21x-t3` 副本，未上游化。
7. `ve`/`wri` 合同裁决：C0 纯 HAL 收编，native 头 inline 直通同一实现，T1「双侧不同 API」无法诚实满足；
   建议按 C0/T2 例外（构建+启动+HAL 审查）或补独立旧侧只读路径，禁止伪造第二 API 过 T1。
8. 真实新 run 端到端：`--prepare`、`--requeue`、`--mini-native`、cases/green-compare/closeout 的真实 hm2b 执行仍待跑
   （合成 run 只验证 driver-port 分析/编译/台账；mock 测试覆盖其余分支）。

## 7. 边界与风险（诚实声明）

- **本轮未烧录、未向 COM7/任何串口发命令、未改原项目**；旧 run 的 10 对板测与旧镜像不能当本轮结果。
- 23/38 是**源码/对象/静态/纯度级**（driver-port）结果；T3 的 qspi/spinand verified 不能算 T3 PASS；真板通过数以新 run
  burn/serial/cases/green-compare/closeout 为准。
- T3 变体的 boot/capture 是模拟文本（`simulated:true`），只证明记录/校验/构建级闭环；默认 closeout 拒绝。
- 部分真实缺陷（H-06/compat/RTP/display/配置裁剪）是审计发现，**未在本轮修 SDK**；新 run 必须修完再构建/烧录。
- `common.mjs`、`probes.mjs`、`coverage.ts` 三处硬件分类是镜像实现，已在真实条目与单测对齐；后续改动需同时改三处并跑 `driver-policy`/`driver-probes`/`driver-loop`。
- 合成 run 的 `.hm2b/latest.json`/`state.json`/`platform.json` 及 `logs/hm2b/R.../driver-batch/` 仅在隔离副本；不可复制回原项目。
- 工作区未提交（沿用接手时未提交状态 + 本轮改动）；提交/PR 由用户决定。

## 8. 复现与证据索引

```powershell
# 插件全量验证
pnpm run check

# 关键测试
pnpm exec vitest run tests/driver-loop.test.ts tests/driver-probes.test.ts tests/driver-policy.test.ts tests/driver-t3.test.ts tests/driver-batch.test.ts tests/driver-coverage.test.ts tests/driver-panel-batch.test.ts
```

```bash
# 旧日志登记离线校验（在插件根目录；副本 /root/work/d21x-real）
node docs/real-migration/validate-legacy.mjs --project /root/work/d21x-real

# 真实副本执行器最终冒烟（/root/work/d21x-lead 合成 run）
cd /root/work/d21x-lead && node logs/hm2b/R20261224T030000Z-lead01/driver-batch/main.mjs --review
```

| 需要什么 | 看哪里 |
| --- | --- |
| 38 款真实现状/根因/缺陷行号/修复优先级 | `docs/D21X-38-REAL-AUDIT.md`、`docs/audit/` |
| T1 逐款命令/读回/事件、12 款 probe 计划、blockers、合成 run | `docs/REAL-PILOT.md`、`docs/real-migration/` |
| T3 schema/构建配方/真板流程 | `docs/T3-MINI-NATIVE.md`、`docs/t3-producer/` |
| 最终集成版执行器真实输出 | `docs/audit/final-smoke/` |
| 使用说明/登记示例/恢复边界 | `README.md`「逐款自动执行器（driver-batch v2）」 |
| 设计与契约 | `docs/D21X-38-CONTINUATION.md` |
