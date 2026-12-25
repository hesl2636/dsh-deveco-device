# 为什么这台 D21x 台架频繁需要人工「长按 UBOOT + 短按 RESET」

> 诊断日期：2026-12-24（Asia/Shanghai）。范围：AiBurn / USB 升级状态 / 烧后启动 / 插件烧录与恢复链路。
> 本文只做**只读定位**，没有改任何现有代码/配置，没有向板子发命令、没有烧录、没有动继电器；未 commit。
> 证据附录（同目录，均已落盘）：[diagnosis-firmware.md](diagnosis-firmware.md)、[diagnosis-plugin.md](diagnosis-plugin.md)、[diagnosis-timeline.md](diagnosis-timeline.md)。

## 0. 一句话结论

AiBurn 的「设备已连接」= **板子当前停在 USB 升级态（BROM / Bootloader）**，不是 AiBurn 本身偶发掉线。
现在每一轮 `Burn online successfully!` → `Reboot the device` 之后，**新烧进去的固件在 15:11 以后都没有再跑到 `aic />` shell**；`serial send aicupg` 这条原本的免按键回路必须以 shell 为落点，现在发不进去。同时：

- bootloader **没有编 `CONFIG_AICUPG_FORCE_UPGRADE_SUPPORT`**（镜像里 `AIBURNFORCE=0`），上电/复位时根本不会停下来等 USB；
- AiBurn 是「烧写成功后重启设备」而不是互斥的「强制升级」（由日志 `Reboot the device` + 文档互斥关系推断，未直读 UI）；
- 板上没有控制 PA0（K2/UBOOT 等价脚）的继电器；COM5 的电源继电器只能断电重上 → 正常启动，不能代替 K2；
- 插件侧的等待/重试/基线判断又把「自动恢复」变成了每轮 `exit 2` / 单发 `aicupg` / 最后提示人工按键。

所以按当前配置，**进入 BROM 只剩「复位瞬间 PA0 被拉低」这一条路，也就是人工 K2+K1**。这个动作不是可选的兜底，而是当前唯一能重新出现「设备已连接」的入口；这也是每隔几分钟就要按一次的原因。

---

## 1. 直接触发：烧完以后板子没有回到 shell

`Reboot the device` 后 AiBurn 立即 `No device available`；随后串口长时间 0 字节。仅电源复位后才开始输出，且停在 `InitGfxEngine` 前：

| 轮次（burn 成功） | 烧后串口 | 复位后的启动停点 | 到下次 AiBurn connected | 结论 |
|---|---|---|---|---|
| 14:18:08（旧镜像） | 14:18:22 出 `Welcome + aic />` | 正常到 shell；14:20:02 `reboot` 后也能回 shell | 14:22:12（+4m04s，人工 K2+K1，排除法） | 旧镜像 shell 可用 |
| 14:52:55（旧镜像） | 14:53:09 出 `Welcome + aic />` | 正常到 shell；14:54:43 `reboot` 后仍可 shell | 15:09:40（人工 K2+K1，排除法） | 旧镜像 shell 可用 |
| 15:11:21（build3） | 到 15:13:18 一直 0 字节；15:13:18 电源复位后才出 | 15:13:29 输出到 `nftl start` + 693 条 `hal_spienc` 告警，2–3s 后即被 BROM 连接打断（是否真卡死**不能单独定论**） | 15:13:32（紧跟电源复位；按键/自动 BROM 未定） | 未观察到 `aic />` |
| 15:20:01（build4） | 0 字节；15:20:45 人工 BROM 后于 15:21:11 电源复位 | 15:21:27 停在 `###### InitHal InitGfxEngine`；此前有 `WDT-HANG trig:irq uptime:8s` 全线程 dump；之后 44s 无新字节 → 人工 BROM | 15:20:46（人工）；断电后 15:22:11（人工） | **确证停住**（至少 44s 无进展） |
| 15:29:11（build5，未打印 boot_report） | 0 字节；15:32:30 电源复位后才出 | 15:32:35 仅 1668B 到 `codec not registered!`，2s 后即 BROM 连接 | 15:32:37（紧跟电源复位；按键/自动 BROM 未定） | 未到 `aic />`，但被提前打断 |
| 15:42:17（build6，i2s 回 level3） | 0 字节；15:47:12 电源复位后才出 | 15:47:26 输出 `Welcome` → `WDT-HANG` → `###### InitHal InitGfxEngine`；到 15:49:39 仍无新字节、无 `aic />` | 检查时仍未连接 | **无人工按键干扰下确证停在 InitGfxEngine** |

关键点：

1. **15:11:21 之后，串口日志里再没有出现过一次 `aic />`**；三次烧后 `version` 探测（15:11:34/44/54、15:20:14/24/33、15:29:25/35/44）全部无应答。`aiburn.mjs --check`（15:31:19）实测：`status=disconnected`、`serialhub alive/open=true` 但 **`bytes=0`**、`upgcmd -l` 无设备。
2. `Reboot the device` 之后并非立刻启动：build3 等了约 2 分钟、build6 等了约 5 分钟都没串口输出，是电源复位后才开始打印。所以**不能只靠「烧完重启」来自动回连**。
3. build6（15:42:17 烧）在**没有人按键**、AiBurn 一直未连接的情况下，从 15:47:26 起 2 分多钟停在 `InitGfxEngine` 不动——这是「固件启动卡死」最干净的一条证据；不是按键打断造成的。build4 的 `WDT-HANG` dump 之后也停在同一位置。
4. 当前正在修这条启动链（会话中已定位到早期 initcall / WDT 早警打印的嫌疑，build5 去掉 boot report、build6 把 i2s 移回 level3，但仍停在 `InitGfxEngine`）。**这条固件启动问题修好、shell 恢复之前，`aicupg` 软件路径就始终不可用。**

> 说明：build3 / build5 的启动输出在到达 shell 前 2–3 秒就被 BROM 连接截断，所以不能拿它们「停在 nftl / codec」单独当卡死证明；build4（44s）和 build6（2min+，无干扰）才是可靠证据。

---

## 2. 为什么「回 BROM」只剩人工 K2+K1

### 2.1 bootloader 没有 FORCE_UPGRADE（决定性结构原因）

- `target/configs/d21x_d211db-v3-nand_baremetal_bootloader_defconfig` 只有 `CONFIG_AICUPG_NAND_ARTINCHIP=y`，**没有** `CONFIG_AICUPG_FORCE_UPGRADE_SUPPORT=y`；`application/baremetal/bootloader/Kconfig:77-79` 的默认值是 `n`；全部 defconfig 都没有这一行。
- 实测 `strings -a` 在 `target/.../pack/bootloader.bin`、`output/..._baremetal_bootloader/images/d21x.bin`、`images/bootloader.bin/.aic`、最终 `.img` 上 `AIBURNFORCE` 全为 **0**；`nm` 里也没有 `force_upg_check` / `uart_force_upgrade_detect`。
- 源码 `application/baremetal/bootloader/cmd/aicupg_detect.c:105-110,199-219,320-335`：未开宏时 `force_upg_check()` 编译成 `return false`，`upg_type_check()` 直接返回 -1，**不探测 USB、没有任何等待窗口**（不是「4 秒窗口」，是 0 窗口，更不是开发默认开启）。
- 所以复位后 bootloader 直接走正常启动（`Run APP` → 内核 → init），不会停在可烧态。即使电源继电器断电重上，也只会再次启动到卡死的 OS；`--power-cycle` 因此在 15:21:11 把原本已经在 BROM 的设备踢出（15:21:14 `No device available`），44 秒后仍要人工按键才在 15:22:11 回来。

### 2.2 AiBurn 选的是「烧写成功后重启设备」，与「强制升级」互斥

- `d21x-image-burn/references/operations.md:57-64,190,236-238`：两者互斥，只能勾一个；默认勾「烧写成功后重启设备」。
- 实际每轮日志都是 `Burn online successfully!` 同秒 `Reboot the device ...` → `No device available`，且 `upgcmd -l` 从未出现 `Boot stage: Bootloader`。据此推断「强制升级」未勾（**未直接读 UI**，`cua` 审批不可用）。
- 所以即使现在把 FORCE 编进去，**不切到「强制升级」也不会停住**；而勾了强制升级，烧后就不会自动重启去跑新固件。要「烧完自动测/下一轮再烧」还需要脚本管理这个勾选状态（现有工具没有）。

### 2.3 现有的电源继电器救不了；没有 PA0/K2 控制

- `bench.env` 只有 `AIBURN_DIR`、`SERIAL_COM=COM7`，无 `POWER_COM`；`aiburn.mjs:759` 默认电源口 COM5。`--power-cycle` 只发 `A00100A1` 断电 → 2s → `A00101A2` 上电（`:1463-1476`），是**断 USB 供电**，不是拉 PA0。
- 串口证据：15:13:18 / 15:21:11 / 15:32:30 的电源循环之后紧跟着 `Reset flag: 0x1` / `Reset reason: Power-On-Reset` → `tinySPL` → `Run APP` → `Welcome`，是正常启动链，不是 BROM。
- `ddr_init.json` 的 `upgmode_pin_cfg_reg=0x18700080` 表明 BROM/PBP 只在**上电/复位瞬间**采样 **PA0**（J1 pin5，同时 UART0 TX）；手册的两种进 BROM 方式都要在复位瞬间拉低它（短接 PA0-GND，或按住 K2→点 K1→保持 2s→松 K2）。
- 台架没有接在 PA0↔GND（或 K2 两端）的继电器；仓库/日志/配置里都找不到对应控制口。因此**没有软件手段能代替 K2+K1**；`--power-cycle` 只能制造一次正常上电。
- 注：15:13:32、15:32:37 两次 connected 紧跟在电源复位后（间隔 3s/2s），到底都是「用户紧接着按键」还是「断电后某种自动 BROM」**证据不足以裁决**；但 15:21:11 电源循环后 44s 仍未自动 BROM，且最终 15:22:11 需要再次按键，说明**电源循环本身不能作为自动进 BROM 的手段**。

### 2.4 门禁 A 级是旧镜像的，当前链路已不成立

- `logs/flash-gate-2026-12-22.md` 的 A 级只覆盖 12-22 的 baseline 镜像（sha `d4a1123e…`），FORCE 明确「本轮未测试」；当前 `.drvport/evidence/flash-gate.json` 仍 `reused_from_run_id` 指 12-22。
- 文档 `d21x-image-burn/SKILL.md:51-61`、`d21x-boot-diagnose/SKILL.md:75` 称「开发默认编了 FORCE」，但 `d21x-image-build/SKILL.md:79-86` 又写「必须打开……（默认 n）」；当前树与镜像取的是后者。**文档/门禁不能当作现在可以免按键的依据。**

---

## 3. 为什么是「频繁」，而不是偶尔一次

- 5 轮 burn（14:18:08、14:52:55、15:11:21、15:20:01、15:29:11）**5/5** 在 `Reboot` 后都 `No device available`，**0/5** 由 burn/reboot 自动回到 connected；**0/5** 由自动 `aicupg` 成功带回 BROM。
- 14:16–15:33 窗口内共 6 次重连：**4 次无任何软件/电源前因**（14:22:12、15:09:40、15:20:46、15:22:11，最可能是人工 K2+K1）；另 2 次（15:13:32、15:32:37）紧跟 `--power-cycle`，归因未定。按保守算法也约 **3.4 次/小时**；把 2 次电源后的也算上约 **5.1 次/小时**。
- 每一轮 burn 之后都要再进一次 BROM；而当前每轮 burn 后的固件都到不了 shell，所以这「一次」只能靠按键。

插件侧本身还有几处把「偶尔」放大成「每轮都卡」的缺陷（详见 [diagnosis-plugin.md](diagnosis-plugin.md)）：

1. **`--reload-mode uia` 在本台必然失败**：`C:\Users\wuheng\Desktop\Daily\tools\aiburn\img_history.txt` 只有 2026-11-16 一条旧镜像条目；`aiburn-uia.ps1:104-117` 按完整路径匹配不到 → `d211-flash-auto.sh:483-487` 自动回退 `ini_direct_load` → `restart_aiburn.ps1:15-24` 强杀并重开 AiBurn。**14:50:58、15:09:33、15:18:40、15:28:00 四次全中**，每次重启都会打断已有连接/让日志换文件。
2. **旧基线竞态仍在，连接明明成功也 `exit 2`**：`restart_aiburn.ps1` 固定 3+12s，脚本拿到控制权时 AiBurn 已经 `Parse + status true`；`d211-flash-auto.sh:510` 又把 `BASE_LINE` 设为当前行数，随后 `:544-559` 只扫 `BASE_LINE+1..` 的新行 → 14:50:58 / 15:09:40 / 15:18:40 的三次连接全部被计入基线，空等 60/60/40s 后 exit 2。4 次 flash 脚本都以「未等到设备」结束，必须再另起 `--start-burn`（会话里 4 次 flash → 4 次 `--start-burn`；**0 次** `--recover/--reenter-brom`）。
3. **`aiburn.mjs --recover` 是单发、短等待、无 shell 就绪判断**：`attemptReconnect`（`:1672-1720`）停 hub 后只发一次 `aicupg`，等 `waitSec` 默认 60s（`WAIT_DEFAULTS:38`）；不发 `version`、不读 `live.log` 的 `aic />`、不先确认 shell 活着。`sendAicupg` 把 `TX SENT: aicupg / RX EMPTY` 当 sent/ok（`:1434-1449`），但那只证明**主机写进了串口**，不证明 shell 执行了。唯一的第二次发送在 `--allow-power-cycle` 分支里（`:1692-1715`）。
4. **烧后探测窗口太短**：`restartSerialAndProbe` 固定 11s 后 `3 × 8s`（约 38s 总），而文档自己写典型启动 55s，本轮 build4/6 从烧完到启动输出/停住用了 1–5 分钟。慢镜像即便能起也会被判 `shell-no-response`。
5. **`--check` 不读 `live.log` 内容**：串口静默（`bytes=0`、无 shell）与「板子在 shell 等 aicupg」同归 `disconnected`，都推荐 `--recover --start`。15:31:19 的实测正是前者；照做只会单发 `aicupg` → 等 60s → 打印 K2+K1。**这会把用户直接引向手动按键。**
6. **没有 burn → 等 shell → 重进 BROM 的闭环**：`--start-burn` 成功后只做一次探测就结束，不自动 `--reenter-brom`；下一轮必须由代理/人临时拼命令。会话里 4 次都依赖外部动作（`--power-cycle`、手工 PSU/按键）续命。
7. **人工按键被写成标准出口**：`d21x-image-burn/SKILL.md:104-106`「须用户按键，停止并升级知会用户」、`aiburn.mjs:1490-1502` 的 `buildManualHint`、`--check` 的提示等；在 `exit 2` 和 60s 超时之后，人和代理自然就只剩「去按 K2+K1」这一条。守卫对 here-string→wsl 包装的命令也未拦住（`restartCount=0`，9m04s 后第三次 uia 照跑）。

---

## 4. 建议怎么一起解决（按优先级）

### P0 — 治本：让新镜像能到 `aic />`，并让自动恢复真的等它

1. **固件启动卡死**（当前主线在查）：`InitGfxEngine` 前停住 / `WDT-HANG` 8s dump 后不恢复。先把 build6 这一轮彻底定位（是否为 `wdt_hang_dump`/`ulog` 锁、early initcall、i2s/codec 等）。验收：烧后**不靠按键**、等待 ≤180s 能看到 `aic />`，`version` 有 `Built on ...` 回显。shell 恢复后，原本的 `serial send aicupg` 路径即重新可用。
2. **`aiburn.mjs` 恢复闭环**（建议先改，收益立竿见影）：
   - 发送 `aicupg` 前先等 **`live.log` 出现 `aic />`（或 `version` 有回显）**，默认总等待 180–240s，可 `--wait` 覆盖；不要到点就判死。
   - `aicupg` 最多 3 次（每次等 20–30s 连接）；`TX SENT/RX EMPTY` 只算 dispatched，必须观察到「新 connected / upgcmd Boot ROM / shell 回显」才算成功。
   - `--check` 增加 `serialState: shell|booting|silent`；`disconnected+silent` 时不要推荐单发 recover，直接提示「未到 shell，先等/查 boot」；`disconnected+shell` 才推荐 `--recover`。
   - 烧后探测改为「轮询 `aic />` 出现（0–180s）→ 再发 `version`」，`attempts`/`windowMs` 放大到总计 ≥240s；有 shell 后再自动 `--reenter-brom`（可加 `--auto-reenter`，默认不擅自断电）。
3. **`d211-flash-auto.sh` 修旧账**：
   - `:510` 不要在等服务后把 `BASE_LINE` 抬到当前行；`:544-559` 接受「当前最新状态是 connected」而不是只认新行（与 `aiburn.mjs:1522-1536` 对齐），并识别 `The status of device: true`。
   - `--reload-mode uia` 预检 `img_history.txt`；历史无条目就直接明确失败，或改走「已连接则按 `--skip-reload` 继续」；**不要把 `ini` 重启当无条件兜底**。UIA 失败日志不要一律说「未烧过该镜像名」。
   - 更稳的用法：新 build 首次用一次受控 ini reload（重启一次可以接受）；之后同一解析实例全部 `--skip-reload` / `--start-burn`，不要每轮重跑 uia→ini→重启。

### P1 — 让「坏镜像 / 死机」也不再需要人按

4. **打开 bootloader FORCE_UPGRADE**（真正消除按键的结构修复）：
   - 在 `target/configs/d21x_d211db-v3-nand_baremetal_bootloader_defconfig` 追加 `CONFIG_AICUPG_FORCE_UPGRADE_SUPPORT=y`；重编 bootloader；**确认新 SPL 进了整包**（当前整包用 `target/.../pack/bootloader.bin`，与 `output/..._baremetal_bootloader/images/d21x.bin` 已不同步）。验收：`strings -a <最终 img> | grep -c AIBURNFORCE ≥ 1`，且 `nm` 有 `force_upg_check`。
   - AiBurn 取消「烧写成功后重启设备」、勾「强制升级」（互斥）；用现有 COM5 `--power-cycle` 断电重上 → `upgcmd -l` 应看到 `Boot stage: Bootloader`。**注意**：勾强制升级后烧完不会自动重启去跑新固件；要验证新固件需取消勾选/关 AiBurn 后再电源循环。这一步需要脚本管理勾选状态，否则只是把「按 K2+K1」换成「点勾选」。
   - 现有工具没有点击「强制升级」复选框的动作（`aiburn-uia.ps1` 只做 reload/start）；需要补 UIA 操作与状态确认，或者沿用 11-16 那次人工勾选一次。
5. **加一路 PA0↔GND 继电器**（最彻底的零按键；不依赖 FORCE/AiBurn 勾选）：
   - 触点并在 J1 pin5(PA0) 与 J1 pin2(GND)，在复位/上电瞬间闭合、随后释放，等价于按住 K2 + 点 K1。可另占一个 COM 口/模块，并在 `bench.env` 配 `POWER_COM`/新增控制口；每次 burn 后自动做「拉低 PA0 → 复位 → 松开」。这是 `board-flash-gate/SKILL.md:85-94` 已经写明的方案，目前没有硬件接线。
6. 次选：按 `board-flash-gate` 改 `ddr_init.json` 的 `upgmode_pin_cfg_reg` 到空闲 GPIO 再由继电器控制（要改 PBP/SPL 并重烧，风险高，不推荐本窗口做）。
7. 守卫补齐：把 here-string/临时脚本包裹的 `d211-flash-auto.sh` 调用也纳入重启预算分析（或改在 WSL 侧真实执行路径计数）；`--power-cycle` 也计入断电冷却。

### P2 — 文档 / 门禁，防止再被「A 级全自动」误导

8. 改掉「开发默认开了 FORCE」及「操作表里强制升级不勾」的自相矛盾；明确写：当前镜像未开 FORCE 时，**只能 shell `aicupg`，坏镜像必须人工/PA0 继电器**。
9. `board-flash-gate` 必须按当前镜像 sha / build 重新出证据（不能 reuse 12-22 的 baseline A 级）；门禁要包含「烧后启动是否到 shell」与「无 shell 时如何回 BROM」。
10. 文档把「人工 K2+K1」放到**先尝试 `--check` → 等 shell → `--recover`（含一次 `--power-cycle` 授权）并留证之后**的最后出口，不要作为 exit 2 后的第一提示。
11. 清理旧操作规约里「失败后必须杀 AiBurn 重启」的表述（`operations.md:242-248,286,299-306`、`d21x-image-burn/SKILL.md:214`），与 PR#9 的「不杀不重启」统一。

---

## 5. 证据与边界（别把推断当事实）

**已证实**（有日志/源码/sha 支撑）：

- 5 轮 burn 全部成功、全部 `Reboot the device` → `No device available`；15:11:21 之后日志无 `aic />`。
- build4（44s）、build6（>2min，无人工按键）停在 `InitGfxEngine` / `WDT-HANG` 后，无 `aic />`；build6 是最硬的启动卡死证据。
- bootloader defconfig 无 `CONFIG_AICUPG_FORCE_UPGRADE_SUPPORT`；`AIBURNFORCE=0`；`force_upg_check` 符号不存在；Kconfig 默认 n。
- 整包当前用的是 `target/.../pack/bootloader.bin`（Dec 21 18:41:03，sha 40cee4…）；它与 `output/..._baremetal_bootloader/images/d21x.bin`（Dec 22 20:34，sha 23ab5e…）不同步，只重编 bootloader 不重打整包会无效。
- 15:21:11 `--power-cycle` 把已连接的 BROM 断成 `No device available`（15:21:14），之后走正常启动到 `InitGfxEngine`；之后仍靠人工按键 15:22:11 回连。
- 4 次 `d211-flash-auto.sh --reload-mode uia` 均因历史列表缺当前条目而回退 ini，最终强杀并重启 AiBurn（14:50:58 / 15:09:33 / 15:18:40 / 15:28:00）；随后均因基线竞态 exit 2。
- `aiburn.mjs` 单发 `aicupg`、默认 60s、不读 shell；`--check` 在 15:31:19 串口静默时仍推荐 `--recover --start`。
- 6 次重连中 4 次（14:22:12、15:09:40、15:20:46、15:22:11）之前无软件命令/无电源事件，仅能由 BROM 按键解释（排除法）。

**推断/未决**（不要当硬事实）：

- 没有按键日志/USB 抓包，人工按键时刻全部是「设备出现 + 无命令 + 串口停」的排除法推断，不能 100% 证明。
- 15:13:32、15:32:37 两次 connected 紧跟在 `--power-cycle` 后 3s/2s；无法区分「用户紧接着按了键」与「断电后某种自动 BROM」（后者与 15:21:11 的 44s 不自动回连相矛盾，故更保守地列为待定）。
- 「强制升级」未勾选由文档互斥 + 日志 `Reboot the device` + 无 `Boot stage: Bootloader` 推断，未直接读 UI（本会话 `cua` 审批不可用）。
- `WDT-HANG` 只证明 8s 早警 dump 触发；没有观察到 16s 硬件复位把板子带回可烧/可 shell 状态，不能声称 WDT 能自愈。
- build3/build5 的启动输出是被 BROM 连接提前截断的，不能单独证明「停在 nftl / codec」；真正可判的停点是 build4/build6 的 `InitGfxEngine`。
- 整包 bootloader 的打包/复制链路未完全查清：修 FORCE 后必须以**最终 `.img` 的 `AIBURNFORCE` 计数**为准，不能只看 `d21x.bin`。
- `live.log` 是多个 hub 并行追加的：主线 97633–（14:18→15:49），另有 45842–47587 的副线（14:56–15:17，Nov 2/Dec 17 旧镜像、含 15:00:40 一次 `aicupg` 成功）；**该副线不能当今天主线的证据**。本文主证据只用主线段与 AiBurn 日志 / hook 日志 / 会话时间戳。
- 时间敏感：15:49 之后主会话仍在继续构建/烧录（build6 停在 `InitGfxEngine`，尚未出最终定位），最新状态请以现场日志为准。

**完整的逐条证据、行号、命令输出**见：

- [diagnosis-firmware.md](diagnosis-firmware.md) —— 固件/启动链/FORCE/继电器/PA0 的源码与产物证据、修复命令与风险
- [diagnosis-plugin.md](diagnosis-plugin.md) —— 插件代码/文档/守卫的逐行审计与 P0/P1/P2 修复建议
- [diagnosis-timeline.md](diagnosis-timeline.md) —— 14:16–15:33 的 AiBurn/串口/会话逐事件对表与人工介入统计（含 15:32:30 电源复位的更正）

---

## 6. 补记（2026-12-24 16:01）：用户已改勾「强制升级」后的实测

- 15:59:34 AiBurn 重启并 `status true`；16:00:32 `Start burn online` → 16:00:43 `Burn online successfully!`。
  **这次成功之后没有 `Reboot the device ...`，也没有 `No device available`**——说明「强制升级」勾选已生效：AiBurn 烧完不再自动重启设备，板子留在升级态。
- `upgcmd -l`（16:01:42）：`Boot stage: Bootloader` / `Stage: 1` / `Boot device1: 0`。AiBurn 仍 `status true`、仍 connected。
- **但这还不是「彻底免按键兜底」**：上电/复位时的 FORCE 检测仍不在 SPL 里——
  - `target/configs/d21x_d211db-v3-nand_baremetal_bootloader_defconfig` 仍只有 `CONFIG_AICUPG_NAND_ARTINCHIP=y`，无 `FORCE_UPGRADE`；
  - `output/..._baremetal_bootloader/images/d21x.bin`（Dec 22 20:34，sha `23ab5e60…`）与 `target/.../pack/bootloader.bin`（Dec 21 18:41，sha `40cee4d0…`）仍不同步；两者 `AIBURNFORCE` 都是 **0**；
  - 当前最终镜像（sha `e11fb4b7…`）`AIBURNFORCE` 仍为 **0**。
  所以**一旦断电/复位，bootloader 不会停下来等 USB**，仍会走正常启动；若新镜像卡死在 `InitGfxEngine`，还是只能人工 K2+K1。勾选「强制升级」只在「烧完不重启、留在已进入的 Bootloader 升级态」时有用；它无法让复位后的 bootloader 自动进 FORCE 升级。
- **副作用（另一 session 需要知道）**：勾了强制升级后，烧完板子停在 Bootloader，不会启动新固件；`aic />` 不会出现，串口探测 `version` 无应答是正常的（16:01:05 启动 serialhub 后 `bytes=0`、三次 `version` 无回显，不是又卡死）。要验证新固件，需**取消勾选「强制升级」/关闭 AiBurn 后再断电重上**；否则会误判成新固件 hang。
- 要真正做到「坏镜像也免按键」：必须完成 §4 P1-4（把 `CONFIG_AICUPG_FORCE_UPGRADE_SUPPORT=y` 编进 bootloader 并重打整包、确认最终 `.img` 的 `AIBURNFORCE ≥ 1`），或者在 PA0↔GND 加继电器。两者都不应和另一 session 正在进行的 build/burn 并行改；需在它停手/确认窗口后做。

---

## 7. 16:15 补记：与另一 session 启动卡点的耦合 + InitGfxEngine 定位线索

另一 session 的进度（16:15）与本诊断是**同一个问题的两面**：

- 它报的「新镜像烧录后启动不稳定，多数过 NFTL 但停在 `###### InitHal InitGfxEngine`」= 本报告 §1 的「烧后固件到不了 `aic />`」。只要这个启动卡点存在，`aicupg` 就永远没有落点；每轮 burn 后都只能人工进 BROM 才能出现「设备已连接」。所以**人工按键频繁不是独立故障，而是这个启动卡点的直接后果**。
- 它报的「已排除启动早于 8s 的 WDT-HANG 中断死锁」与本报告一致：build4 在 WDT dump 后仍走到 `InitGfxEngine`，build6 在无人工按键干扰下也停在同一处。**不要再用 WDT dump 的 8s 中断解释 hang**；真正的停点在 `InitGfxEngine` 之后。
- 它报的「NFTL 扫描 / bad block:30」需要谨慎：本轮日志里 build3 的 `nftl start` 段和 build5 的 `codec not registered!` 都是在输出 2–3s 后被 BROM 连接**截断**的（不是自然卡死）；真正独立可判的只有 build4（44s）和 build6（>2min，无干扰）停在 `InitGfxEngine`。不要为 NFTL bad block 走偏。
- 它报的“Built on Dec 24 2026 13:53:51 是旧时间戳”与本诊断一致；`Built on` 不能用来判断烧的是哪版。

### 新增硬线索：停点就在打开 GT911 触摸设备期间

对比全部日志的 `InitGfxEngine` 之后几行：

- **31 次旧镜像好启动**，每次都是：
  ```
  ###### InitHal InitGfxEngine
  success to open dev gt911        ← openharmony-adaptor/adaptor/ui/src/touch_input.cpp:152/157 打印
  id = GT911
  range_x = 1024
  range_y = 600
  point_num = 5
  ###### InitHal add
  InitFontEngine fontMemSize: 0xdec10
  [Bootstrap][UiMain][138]  init finish
  ###### UiMainTask begin
  ...
  ```
- **15:11 之后的新启动**（build4 104555、build6 106309、16:11 新启动 108312）全部在 `###### InitHal InitGfxEngine` 之后**没有任何 gt911 行**：既没有 `success to open dev gt911`，也没有 `can't find device:gt911` / `Failed to open dev gt911`（`grep` 新段命中 0；旧段 `success to open dev gt911` 31 次）。
- 因此 hang 发生在 `InitGfxEngine` 打印之后的 `TouchInput::Init()` → `touch_run(AIC_TOUCH_PANEL_NAME, FB_WIDTH, FB_HEIGHT)` 内、**第一条成功/失败打印之前**：
  1. `dev = rt_device_find(name)`（`touch_input.cpp:144`）；
  2. `rt_device_open(dev, RT_DEVICE_FLAG_INT_RX)`（`:154-158`）→ `rt_touch_open()`（`kernel/rt-thread/components/drivers/touch/touch.c:148`）→ `rt_touch_irq_init()`（`:67`）→ `rt_pin_mode` / `rt_pin_attach_irq` / `rt_pin_irq_enable`（`CONFIG_RT_TOUCH_PIN_IRQ=y`）；
  3. 或 gt911 的 `control/power` 回调里存在阻塞。
- 最值得先看：**本轮 consumer 迁移改过 `gt911.c`（pin 改 `aic_pin_native_*`、I2C 改 `aic_i2c_native_transfer`、去掉 `rt_device_open(bus)`）和 `touch_common.c`**；而 `touch_run` 打开触摸设备时仍走 RT touch 框架 + `rt_pin_*`（`RT_TOUCH_PIN_IRQ=y`）。如果 native pin/i2c 与 RT pin 框架的 pin 编号/锁不一致，最容易卡在 `rt_device_open` → `rt_touch_irq_init`。
- 建议另一 session 在 `touch_run` 的 4 个点加 `rt_kprintf`（进入/`rt_device_find` 后/`rt_device_open` 后/`rt_touch_irq_init` 内），或先临时把 `RT_TOUCH_PIN_IRQ` 关掉 / 在 `gt911` 的 `power_up`、`get_info` 加打印，一次就能把停点缩到 pin 框架还是 i2c。`touch_input.cpp` / `ui_main.cpp` 目前在 SDK 里是 **untracked** 文件，也值得确认它们没有被别的版本替换（`git status` 显示 `??`）。

> 一句话：**修好 `InitGfxEngine` 之后的 GT911/touch 初始化，让 `aic />` 出现，人工按键问题就自动消失一半；再修插件等待/重试与 bootloader FORCE，才能连坏镜像也免按键。**
