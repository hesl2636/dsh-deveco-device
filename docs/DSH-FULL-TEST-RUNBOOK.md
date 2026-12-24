# DSH 上完整测试流程 + 环境修复说明（D21x 38 款）

> 更新：2026-12-24。配套：`HANDOFF-D21X-38-V2.md`（本轮完成报告）、`docs/D21X-38-REAL-AUDIT.md`（真实缺陷/修复清单）、
> `docs/REAL-PILOT.md`（T1 登记/probe 计划）、`docs/AIBURN-RECOVERY.md`（AiBurn 防重启与恢复）。
> 环境脚本：`scripts/dsh-env-preflight.ps1`（只读体检）、`scripts/dsh-restart.ps1`（重启 DSH 加载新插件）。

## 0. 当前机器状态（本轮已实际核对）

| 项 | 状态 |
| --- | --- |
| 插件仓库 | `C:\Users\wuheng\Desktop\private\workspace\antigravity\dsh-deveco-device`，PR #7/#8 已合并，`main` 干净 |
| DSH Desktop | 运行中，但**进程启动（10:35）早于最新 lib 构建（11:06+）** → 必须先重启才加载新插件 |
| WSL / 项目 | `Ubuntu-24.04` · `/root/work/d21x-clean-test`；旧 run `R20261222T121645Z-4092ef` 已完成（23/23），无活动 run；baseline platform 哈希一致、archive 存在，可 `--reuse-baseline` |
| WSL 绑定 | 已补：插件仓库路径、父目录、`*` 均绑定 `Ubuntu-24.04` → `/root/work/d21x-clean-test`（备份 `wsl-bindings.json.bak-20261224`） |
| 项目准备 | 已放入 `.drvport/native-ab-registrations.json`（5 款 T1 legacy：dma/psadc/tsen/i2c/rtc）；`logs/real-migration/{blocked-drivers.json,validate-legacy.mjs}`；旧 `aic_drv_dsh_ab_native.h` 不存在（新 run 自动生成 v2）；`logs/ab-plan` 为空 |
| 串口/板子 | COM7 = Prolific UART（console），COM5 = CH340 供电继电器；serialhub `pid=9436, open=1, COM7, 115200, bytes=21494, lastrx=09:41`，queue 空；板子当前停在 `aic />` shell |
| AiBurn | `pid=18372`（12/22 20:27 起），最新日志 12/24 09:41 显示 `设备已连接`，最近一次烧录成功（`627b4a…`）；**当前健康，不要杀/重启/重开 AiBurn** |
| 旧 run 的真实问题 | 旧 run 结束时只完成 10/38（且 L2/L3 N/A）；真实 SDK 还有 P0 缺陷（H-06 未入链、compat 转发、RTP 被裁、冲突守卫裁 cap/dvp/mac/spienc、build 证据过期等）。详见审计文档 |

**先做一次只读体检**（任何 PowerShell 窗口）：

```powershell
cd C:\Users\wuheng\Desktop\private\workspace\antigravity\dsh-deveco-device
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\dsh-env-preflight.ps1
```

期望在重启 DSH 后看到 `lib build OK`、`loaded build OK`、`wsl-bindings OK`、`reuse baseline OK`、`serialhub OK`、`aiburn device state OK`。

## 1. 为环境做了什么修复

1. **DSH 插件加载**：`pnpm run check` 重建 `lib/`；重启脚本 `scripts/dsh-restart.ps1` 会停掉所有 `DeepSeek Harness` 进程、重新启动并打印监听 URL。
2. **WSL 绑定**：此前 `wsl-bindings.json` 只有 profile 目录/旧工作区；从插件仓库（`dsh-deveco-device`）或其它 cwd 发 `/hm2b-run` 会落到 `~/dsh-drvport/<slug>`。已加显式仓库路径、父目录与 `*` → `/root/work/d21x-clean-test`。
3. **项目 pilot 数据**：`.drvport/native-ab-registrations.json` 已就位（5 款 T1 legacy 可直接免改测试源码）；`blocked-drivers.json` 供新 run `driver-port` 证据草稿直接引用；`validate-legacy.mjs` 可离线复验。
4. **AiBurn 重启问题**（见 `docs/AIBURN-RECOVERY.md`）：
   - 根因：`d211-flash-auto.sh` 默认 `RELOAD_MODE=ini` **每跑一次就 `Stop-Process -Force AiBurn` 再重启**；脚本在重启后把 `BASE_LINE` 设在 Parse 之后，设备连接行若早于基线会被漏掉 → 即使 AiBurn 已连接也退出 2「未等到设备」；Agent 重试再次 ini 重启 → 设备丢失 → 需要手动 iBOOT+RESET。
   - 新增 `assets/driver-batch/aiburn.mjs`（随 run 安装到 `logs/hm2b/<run>/driver-batch/aiburn.mjs`）：`--check` 只读诊断、`--recover --start` 不重启 AiBurn 的恢复/续烧、`--start-burn` 复用已连接实例 UIA 开始并恢复 serialhub、`--reenter-brom`；绝不调用 `restart_aiburn.ps1`/杀 AiBurn。
   - `guardAiBurnRestartCommand` 加 10 分钟重启预算：同一 agent 第一次可允许一次控制性 reload，之后任何会重启 AiBurn 的调用（默认 ini / `--reload-mode uia` 兜底 / 直接 `restart_aiburn.ps1`/`Stop-Process`）被拦截并给出安全替代；`--skip-reload` 始终允许；需强制时加 `DEVECO_ALLOW_AIBURN_RESTART=1`。
   - `oh_wsl_exec` 在 `d211-flash-auto.sh` 退出 2 /「未等到设备」时追加恢复指令（不自动执行恢复）。
5. **旧版执行器的坑已修**：copy/复用项目 `drv_dir` 绝对路径自动重定位；`tmp/bin/scons` 硬编码 ROOT 不属于当前项目时改用当前 SDK；旧 v1 AB 头备份升级；DCE 不再触发无意义 SCons 编译；T3 不再要求在 native 源里硬写 `DSH_CHAIN`。原项目 `tmp/bin/scons` 的 ROOT 本就是 `/root/work/d21x-clean-test`，当前正常。

## 2. 完整测试流程（DSH）

### Step 0 — 构建并重启 DSH（必须）

```powershell
cd C:\Users\wuheng\Desktop\private\workspace\antigravity\dsh-deveco-device
pnpm run check                      # typecheck + build + 全量测试；约 2 分钟
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\dsh-restart.ps1
# 输入 YES 确认；脚本会重启 DSH 并打印新的 http://127.0.0.1:<port>
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\dsh-env-preflight.ps1
```

预期：`lib build OK`、`loaded build OK`（DSH 启动时间晚于 lib）、`reuse baseline OK`、`serialhub OK`、`aiburn device state OK`。
> 注意：`dsh-restart.ps1` 会中断**当前所有 DSH 会话**，请在外部 PowerShell 运行；不要从正在对话的 DSH 会话内部执行。
> 如不重启，当前 DSH 进程仍跑 10:35 的旧 lib，新的队列/Hook/守卫不会生效。

### Step 1 — 新建真实 run

打开 DSH 新会话（工作目录 = 本插件仓库即可，通配绑定已指向 WSL 项目），发送：

```text
/hm2b-run --reuse-baseline R20261222T121645Z-4092ef
```

- 只复用旧 run **driver-port 之前**的 12 步；driver-port/build/burn/cases/… 全部重走，旧 run 的 10 对板测与终态表不会被带入。
- 不建议 `--drivers` 跑全量验收；若要**只验证插件闭环**，可先用小范围：
  `/hm2b-run --reuse-baseline R20261222T121645Z-4092ef --drivers dma,psadc,tsen,i2c,rtc,adcim,gpio`
  （这些款源码级/legacy 就绪，可跑通 driver-port；build 仍会受真实 SDK P0 缺陷影响，见 Step 3）。
- 不要用 `hm2b submit` 跳步、不要直接改 `.hm2b` 状态或事件；不要向旧固件发新命令。

### Step 2 — driver-port：逐款队列

`hm2b.js run` 成功后插件自动安装 `logs/hm2b/<run_id>/driver-batch/` 并执行 `main.mjs --auto`。输出末尾必有：

```text
逐款队列（driver-port）：已核验 N/38 · 待实现 … · 待编译 … · 编译失败 … · 延后 … · 硬件受限 …
下一项 <driver>（attempt a/m，action=author|compile，failure_class=…）
[DSH_NEXT] {...}
```

按 `[DSH_NEXT]` 工作单循环；主控（DSH agent）会按 `plans/<driver>.md`、`static/<driver>/map.txt` 写源码/回调，然后执行：

```bash
node "logs/hm2b/<run_id>/driver-batch/main.mjs" --compile
```

预期（真实数据，本轮实测）：
- 先写入 3 条结构化硬件限制（把 `logs/real-migration/blocked-drivers.json` 的 `blocked_drivers` 放进本轮 `.drvport/evidence/driver-port.json` 草稿的 `facts.blocked_drivers`；其余字段按 `hm2b` 模板）：`dce`(unsupported_in_sdk)、`spi`/`spinor`(board_variant)。
- 首次 `--auto`/`--review`：**23 verified（16 T2 + 5 T1 legacy + qspi/spinand 源级）/ 12 needs_author（ve wri cap audio ge i2s mtop pwm sdmc wdt display uart）/ 3 hardware_blocked**；`next` 在 `ve`/`wri` 等之间轮转。
- 5 款 legacy（dma/psadc/tsen/i2c/rtc）无需改测试源码即可通过 driver-port；其余 12 款 T1 按 `docs/REAL-PILOT.md` §4 的 probe 计划实现 `probe_original/probe_native` + `DSH_AB_EXPORT`（或为 pwm/display 补真实 L3 行为事件；`ve/wri` 先裁决 C0/T2 例外，禁止伪造第二 API）。
- 队列保护：同一 `source_sig` 连续 3 次（`DSH_BATCH_MAX_ATTEMPTS`/`--max-attempts` 可调）无进展会 `deferred` 并轮转；改源码/登记后自动重新入队；`--requeue <driver>` 手动重入；`--status [--json]` 看台账；`--review` 只读复核。
- 全部非硬件受限款 ready 后，插件在 `hm2b submit --step driver-port` 前自动跑 `--prepare`：补 `purity`/`hal_seq` 字段；未完成会非零拒绝并给工作单 — 不要绕过。
- 16 T2 中 `rtp/mac/dvp/spienc` 在旧 map 未链接，build 会拦；`display` 残余、H-06、compat 等见 Step 3。

> 想让 DSH 主控按新流程执行：直接说「按 `[DSH_NEXT]` 逐款推进 driver-port，先写入 `logs/real-migration/blocked-drivers.json`，完成后 `--prepare` 再 submit」。不要再让它手写临时 `cases-ab-manifest.json` 或只跑 10 款。

### Step 3 — build：先修真实 P0，再编译/入链/交证据

真实审计（`docs/D21X-38-REAL-AUDIT.md` §10）给出按文件/函数级修复清单；在 build 前/中必须处理：

1. **H-06**：`aic_native_dev_register` / `aic_native_initcall_run` 被 GC → 驱动 init 用 `AIC_NATIVE_DEVICE_INIT` 并真实注册、某处调用 `aic_native_initcall_run()`；`nm`/`map` 非零地址。
2. **compat**：`aic_consumer_compat.h` 40 条宏仍转发 `rt_*` → 替换为真实 native/H-06 分发，重做 consume 证据。
3. **integrate 证据**：停止使用 `logs/integrate/{registry.txt,init_table.txt,init_probe.c}` 等静态 fixture；用真实注册结果/启动日志。
4. **RTP/冲突守卫**：打开 `CONFIG_AIC_USING_RTP`（处理 `touch_input.cpp`）；在不动 UART0/QSPI0 的前提下恢复 cap/dvp/mac/spienc 或选无冲突通道；否则 build 会有缺对象。
5. **display 残余**：FB/panel/DSI/RGB/LVDS/video；补 `test_display` 双侧。

编译后给构建证据：

```bash
# 真实增量编译（executor 的 --compile；或按任务卡 scons）
node "logs/hm2b/<run_id>/driver-batch/main.mjs" --compile
# 确认 ELF 中 A/B 命令/符号入链（计划里的 ab_* 或显式登记命令）
node "logs/hm2b/<run_id>/driver-batch/main.mjs" --elf <本轮 d21x.elf> --prepare
# build.json 需含 elf/elf_sha256/map/map_sha256（T3 也需要）；prepare 会写 ab_coexist，失败会拒绝
node .hm2b/bin/hm2b.js submit --step build
```

预期：build `--prepare` 只在全部选中驱动 map/对象/purity 通过时成功；`ab_coexist.pass=false` 或缺项会被拒绝并给 `[DSH_NEXT]`/原因。

### Step 4 — flash-gate → burn：AiBurn 安全烧录流程（重点！）

**铁律：当前 AiBurn 已连接（`设备已连接`）且 image 已解析；不要杀/重启/重开 AiBurn，不要反复跑默认 ini 的 `d211-flash-auto.sh`。**

烧录前先只读诊断：

```bash
cd /root/work/d21x-clean-test
AIB=$(ls -t logs/hm2b/*/driver-batch/aiburn.mjs | head -1)
node "$AIB" --check           # 加 --json 给机器读
```

`--check` 会告诉你：AiBurn 进程/pid、最新日志、设备是否已连接、INI 镜像、目标镜像是否已 parse、upgcmd Boot ROM、serialhub、最近烧录状态，以及推荐命令。

**情况 A：目标镜像已在 AiBurn 解析且设备已连接（最常见）**
- 如果板子当前在 shell（live.log 有 `aic />`）：用 `--skip-reload`（不重启 AiBurn；通过串口 `aicupg` 让板子重新进 BROM，连接行会在基线后出现）：
  ```bash
  bash skills/d21x-image-burn/scripts/d211-flash-auto.sh <本轮镜像> --skip-reload
  ```
  首次可能因 COM 被 serialhub 占用而在脚本内自动停 hub；烧完**必须重拉 serialhub**（见下）。
- 如果板子已在 BROM / 刚失败过 / 脚本 exit 2，但 `--check` 显示已连接：**不要再跑 `d211-flash-auto.sh`**（即使 `--skip-reload` 也可能再次空等，因为它只认基线后的新连接行）。直接让 helper 复用已连接实例：
  ```bash
  node "$AIB" --start-burn
  ```
  它会：UIA 点「开始」→ 盯 `Start burn online`/`Burn online successfully!`/`Reboot the device` → 重启 serialhub → 探测 shell/version；不重启 AiBurn。

**情况 B：设备未连接（`未发现设备`）**
- 板子还在 shell / 串口可应答：`node "$AIB" --recover --start` 会停 serialhub → 发 `aicupg` → 等 AiBurn 自动连接 → 再 `--start-burn`；**不重启 AiBurn**。
- 注意：`aiburn.mjs` **不会自动 reload/改 AiBurn.ini**；它只复用当前已解析且 sha256 匹配的镜像。若目标未解析，仍须先走上面的「首次换镜像」一次控制性 reload。单独 `--recover` 或 `--reenter-brom`（不带 `--start`）结束后 serialhub 保持停止，继续烧录用 `--recover --start`，或另行重拉 serialhub 再 `--check`。
- 串口发送失败/板子卡死：加 `--allow-power-cycle`（经 COM5 供电模块做**一次**断电/上电，默认带冷却保护）：
  ```bash
  node "$AIB" --recover --start --allow-power-cycle
  ```
  若只是板子死机，一次断电可恢复；若坏镜像回到 BROM，AiBurn 应重新枚举设备。
- 仍无法枚举（USB 掉线）才人工兜底：先短按 K1(RESET)；还不行再按住 K2(iBOOT) → 短按 K1(RESET) → 松开。**仍然不要重启 AiBurn**。

**首次换镜像 / 新镜像名**（冷启动，历史列表无条目）：
- 可允许**一次**控制性 reload：`bash skills/d21x-image-burn/scripts/d211-flash-auto.sh <img> [--reload-mode ini|uia]`；脚本内部会 `restart_aiburn.ps1`（强杀+重开），这是唯一允许重启 AiBurn 的路径。
- 之后 10 分钟内，任何再次会重启 AiBurn 的命令都会被 `guardAiBurnRestartCommand` 拒绝（`DRVPORT_AIBURN_RESTART_SPAM`），提示改用 `--skip-reload` / `aiburn.mjs --start-burn` / `--recover --start`。确需再次控制性重启才加 `DEVECO_ALLOW_AIBURN_RESTART=1`，并说明原因。
- 同镜像名但内容变了（新构建）：`--skip-reload` 可能烧旧解析；先 `--check` 看目标镜像 parse 是否对应，必要时 UIA reload（历史条目存在时）或一次允许的 ini reload。

**烧完 / 失败后必做：恢复 serialhub 并确认**

```bash
# 优先用 helper 自动恢复并探测
node "$AIB" --check
# 如需手动（从项目根）：
NO_WEB=1 skills/d21x-serial/scripts/serial stop >/dev/null 2>&1 || true
NO_WEB=1 skills/d21x-serial/scripts/serial start COM7 115200
skills/d21x-serial/scripts/serial status
# 探测 shell/version（经 serialhub 发命令，或 d211-uart.ps1 -Action probe）
```

`--check` 期望：`serialhub alive/open=1/com=COM7/queue=0`、`deviceConnected=true`、`lastBurnSuccess` 属于本轮、日志含 `aic />`/`version` 的 `Built on <boot_version>`。把 `boot_version`、`shell_probe`、serial/board 等事实写入 `burn.json` 后 `submit --step burn`；`image`/`sha256`/`boot_version` 必须与本轮一致。

**`d211-flash-auto.sh` 退出码速查**：`0` 成功（含 shell 验证或按要求跳过）；`2` 未等到设备（先 `--check`/`--start-burn`，别重跑 ini）；`3` 烧录失败（看 AiBurn 日志，别急着重启）；`4` 烧录成功但 shell 未应答（先重拉 serialhub/检查启动）；`5` 配置缺失（`--set` 或检查 bench.env）。

### Step 5 — cases → green-compare → diagnose → closeout

- **cases**：serialhub 必须在跑（`open=1`、`COM7`、queue 空）。执行器自动：
  - 只发送计划内命令；每对 A/B 采完后**先判 L1/L2/L3 再发布**；不一致的对同轮定向重测一次；仍失败不发布 cases、保留断点。
  - 断点续跑：通道恢复/重新进入 cases 后直接跑 `node logs/hm2b/<run>/driver-batch/main.mjs`；完好对按摘要复用；失败对从 A 重跑。
  - 采集完 `main.mjs` 会写 `.drvport/evidence/cases.json`；核对后 `node .hm2b/bin/hm2b.js submit --step cases`。
- **green-compare**：`main.mjs` 自动重算/写 `green-compare.json`（T1 L1/L2/L3，同一对日志/快照）；`submit --step green-compare`。
  - 真实 hm2b 没有 reopen：若 cases 已提交后发现比对失败，不要改 `.hm2b` 状态；优先靠 cases 内预判避免；确需重做按 `docs/D21X-38-REAL-AUDIT.md` §9（新 run `--reuse-baseline` 或 `--new`）。
- **diagnose**：按 gate 报告修复，不得把 `insufficient` 当通过。
- **closeout**：`main.mjs` 汇总 `native-final-state.json` 草稿；T3 必须有独立变体证据（见 Step 6）；硬件 `SKIP` 必须结构化 blocker + evidence；软件缺口（display/dce 占位等）不得填 SKIP；`--prepare` 会拒绝不完整终态。

### Step 6 — T3 独立 mini-native 变体

1. 按 `docs/T3-MINI-NATIVE.md` + `docs/t3-producer/` 构建独立 `_mini_native` defconfig/镜像/ELF/map（真实副本 `/root/work/d21x-t3` 已构建过一次，可参考）。
2. 烧录变体走 Step 4 同一套 AiBurn 安全流程（新镜像名可能需一次控制性 reload；之后 `--skip-reload`/helper）；启动后采集：
   - 启动标记 `DSH_MINI_NATIVE_BOOT <variant_id> <boot_version>`；
   - 每款 `DSH_CHAIN <driver> mini-native <正字节数>` 读回（qspi/spinand 可本板；spi/spinor 硬件不在位，需替代板型，标 PENDING-HW）。
3. 用真实产物运行 `node main.mjs --mini-native <artifactDir>` 生成 `mini-native/variant.json`；`closeout` 会拒绝主镜像日志标记、复用镜像、模拟 capture（`simulated:true`）与哈希/版本不一致。无真板证据前不得宣称 T3 通过。

## 3. 只验证插件闭环的短流程（不修 SDK 时）

若只想先确认「新执行器 + 队列 + 工作单 + Hook + 面板」在 DSH 里正常，而不想立刻碰 H-06/compat/T3：

1. Step 0 构建 + 重启 + preflight。
2. `/hm2b-run --reuse-baseline R20261222T121645Z-4092ef --drivers dma,psadc,tsen,i2c,rtc,adcim,gpio`。
3. 在 driver-port 观察 `已排程 7 款`、`下一项`、`[DSH_NEXT]`；`--review`/`--status --json`；`--compile` 看增量编；`--requeue` 试一次。
4. 写本轮 driver-port 草稿（`batch:"union"` 或所选 drivers、purity/hal_seq 留空由 `--prepare` 合并）后 `submit --step driver-port`，验证自动 `--prepare` 成功。
5. 到此已证明插件侧闭环；继续 build 前按 Step 3 修真实 P0。

## 4. AiBurn 问题速查（为什么以前会反复重启/掉设备）

| 现象 | 真正原因 | 正确动作 |
| --- | --- | --- |
| 每次烧录 AiBurn 都重启 | `d211-flash-auto.sh` 默认 `RELOAD_MODE=ini` → `restart_aiburn.ps1` 强制 `Stop-Process AiBurn` 再开快捷方式 | 第一次控制性加载后，重试全部用 `--skip-reload` / `aiburn.mjs --start-burn` / `--recover --start`；不要反复跑默认 ini |
| 脚本退出 2「未等到设备」但 AiBurn 窗口其实已连接 | 重启后连接日志行早于脚本 `BASE_LINE`，等待循环只看新行（`logs/flash-gate-2026-12-22.md`、`3F9BE-FLASH-RESULT.md`） | 不重跑 ini；`aiburn.mjs --check` → `--start-burn`（复用已连接实例 UIA 开始） |
| 状态从「设备已连接」变「未发现设备」 | 反复杀 AiBurn + 重开；BROM 设备枚举/时序丢失；serialhub 被停后未恢复 | 不再重启 AiBurn；`aiburn.mjs --recover --start`（必要时 `--allow-power-cycle` 一次）；仍不行才短按 K1，再不行 K2+iBOOT+K1 |
| 烧完串口无响应 / 0 字节 | `d211-flash-auto.sh` 停掉 serialhub 后不会自动重拉，或重启窗口未到 | `NO_WEB=1 serial stop; serial start COM7 115200`；`aiburn.mjs --check`；再 `version` 探测 |
| Agent 反复试、越试越坏 | 旧 guard 明确豁免 `d211-flash-auto.sh`，重启不限次；失败提示没有给替代路径 | 新 guard 10 分钟重启预算 + 工具输出恢复提示；按提示走，不重跑默认 ini |

详细证据/CLI 见 `docs/AIBURN-RECOVERY.md`。

## 5. 故障恢复 / 可观测性命令

| 场景 | 命令 |
| --- | --- |
| 体检 | `powershell -File scripts\dsh-env-preflight.ps1` |
| 重启 DSH（外部 PowerShell） | `powershell -File scripts\dsh-restart.ps1` |
| 执行器状态/工作单 | `node logs/hm2b/<run>/driver-batch/main.mjs --status --json` / `--review` |
| 重入队 | `node logs/hm2b/<run>/driver-batch/main.mjs --requeue <driver>` |
| AiBurn 只读诊断 | `AIB=$(ls -t logs/hm2b/*/driver-batch/aiburn.mjs | head -1); node "$AIB" --check --json` |
| AiBurn 恢复续烧 | `node "$AIB" --recover --start`（可加 `--allow-power-cycle`） |
| 已有连接直接开始 | `node "$AIB" --start-burn` |
| 只重新进 BROM | `node "$AIB" --reenter-brom` |
| serialhub 恢复 | `NO_WEB=1 skills/d21x-serial/scripts/serial stop; NO_WEB=1 skills/d21x-serial/scripts/serial start COM7 115200; serial status` |
| 暂停/恢复 run | DSH `/hm2b-pause`、`/hm2b-resume [--retry]`；不要直接改 `.hm2b` |
| 离线校验 legacy 登记 | `node docs/real-migration/validate-legacy.mjs --project /root/work/d21x-real`（插件仓库内） |
| 看真实缺口/修复清单 | `docs/D21X-38-REAL-AUDIT.md` §10、`docs/REAL-PILOT.md` §4 |

## 6. 完成「完整 38 款真板验收」仍需要的条件（诚实边界）

- 完成 `docs/D21X-38-REAL-AUDIT.md` §10 P0：H-06 入链、去 compat 转发、重做 integrate/consume、RTP 与冲突守卫外设恢复、`build` 证据刷新（map/purity/ab_coexist 与最终 ELF 一致）。
- 为 12 款 T1 实现真实 probe（`docs/REAL-PILOT.md` §4）；对 `ve/wri` 先做 C0/T2 例外或独立旧侧只读路径裁决；`pwm` 补行为事件，`display` 补残余实现与双侧测试。
- T3：独立 `_mini_native` 变体真板烧录/启动/读回；spi/spinor 需要替代板型或留 `PENDING-HW`；`SConstruct` TEMPFILE 链接 workaround 尚未上游化。
- 新 run 需要用户明确的烧录授权与 `flash-gate`；本仓库/文档不替代这一步，也不把旧 run 的 10 对当本轮结果。
