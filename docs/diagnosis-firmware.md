# D21x + AiBurn 固件/启动链诊断：为什么每次都要“按住 UBOOT + 短按 RESET”

- 诊断时间：2026-12-24 15:29–15:39（Asia/Shanghai，Windows 本机时间；日志无年份的 `HH:MM:SS` 均为 12-24）。
- 范围：只读固件/启动链、串口日志、AiBurn 日志与相关文档；**未向板子发任何写命令、未复位/断电/烧录、未改任何既有文件**；唯一写入为本文件。
- 环境：workspace `C:\Users\wuheng\Desktop\private\workspace\antigravity\dsh-deveco-device`；SDK（WSL）`/root/work/d21x-clean-test/code/luban-lite-d21x/luban/luban-lite`（下称 `$SDK`）。
- **行号约定**：本文件 `live.log` 行号均为 PowerShell `Get-Content` 行号（与 Lead 消息中 104562–104612 一致）。该日志含大量仅 CR 行，`wc -l` 计数不同（15:39 快照：`Get-Content` 104612 行 / `wc -l` 100762 行），用 `sed` 核对时请换算。

> **补记（15:50，归并时校准）**：build6（15:42:17 烧）烧后 5 分钟无输出；15:47:12 lead 执行 `--power-cycle`，15:47:26 串口输出到 `InitGfxEngine` 后停住，至 15:50:33（2min+）无新字节、无 `aic />`、AiBurn 未连接；15:50:33 用户人工按键后才 `There are "1" device available / status true`（`AiBurn_log_2026-12-24_154108.log`）。**build6 在没有人工按键干扰的情况下停在 `InitGfxEngine`，是启动卡死最干净的证据。** 另外：build3/build5 的启动输出是到达 shell 前被随后的 BROM 连接截断的（2–3s），不能单独当卡死证明；15:13:32、15:32:37 两次 connected 紧随 `--power-cycle`，按键/自动 BROM 归因未定；15:18:40 / 15:28:01 是 AiBurn 重启后连上既有 BROM，不是新按键。与这些归因相关的最终口径以 `WHY-MANUAL-UBOOT-RESET.md` / `diagnosis-timeline.md` 为准。

## 结论摘要

**用户被迫频繁“长按 UBOOT（K2）+ 短按 RESET（K1）”不是按键接触不良，也不是 AiBurn 时序玄学，而是三条链同时断开：**

1. **直接触发（已证实）**：15:11 之后烧的 build3–build6 都没有在人工/电源干预前跑到 `aic />` shell。其中 **build4**（`WDT-HANG` 后停在 `InitGfxEngine`，44s 无进展）与 **build6**（15:47:26 到 15:50:33 停在 `InitGfxEngine`，2min+ 无新字节、无人工按键）确证启动卡死；build3/build5 的启动输出在到达 shell 前 2–3s 被随后的 BROM 连接截断，不能单独判定卡死。固件 shell 不在，`serial send aicupg` 这条此前可用的软件免按键路径随之失效。
2. **结构性原因（已证实）**：当前烧进板子的 bootloader **没有编 `CONFIG_AICUPG_FORCE_UPGRADE_SUPPORT`**（`AIBURNFORCE` 出现 0 次；Kconfig 默认 n，全部 defconfig 也无此行），所以 bootloader 每次启动**根本不会**进入 FORCE 升级检测（不是“只开 4 秒”）；同时 AiBurn 选的是「烧写成功后重启设备」而不是互斥的「强制升级」，日志每次烧完就是 `Reboot the device` → `No device available`；板上也没有 PA0（K2 等价）继电器。于是进入升级态只剩 **BROM 复位瞬间采样 PA0 被拉低**这一条路，也就是人工 K2+K1。
3. **供电继电器帮不上（已证实）**：`aiburn.mjs --power-cycle`（COM5，`A00100A1`/`A00101A2`）只切断再恢复 USB 供电，板子走的是 **Power-On-Reset 正常启动**（PBP → tinySPL → 新固件），并不会拉低 PA0、不会进 BROM，也不能复现“按住 K2 再点 K1”。实测 15:21:11 电源循环后，原本 15:20:45 已在 BROM 的 AiBurn 设备在 15:21:14 变成 `No device available`，板子正常启动并再次卡死。

**一句话根因**：`build3+` 固件启动失败使 `aicupg` 软件路径失效，而引导链又缺 `FORCE_UPGRADE` + AiBurn 未勾「强制升级」+ 无 PA0 控制，因此除人工 K2+K1 进 BROM 外没有任何免按键入口。**修固件让 shell 恢复**（治本）与**补 bootloader FORCE_UPGRADE / PA0 继电器**（治烧录链路）需要同时做；只做其中一个都还会留下人工按键。

## 关键时间线（2026-12-24）

| 时间 | 事件 | 证据 |
|---|---|---|
| 14:16:25–14:18:08 | 第 1 轮烧录成功；`Reboot the device` → `No device available` | `AiBurn_log_2026-12-24_141625.log` |
| 14:18:22–14:20:02 | 该镜像启动到 `aic />`，`version` 有应答（`Built on Dec 24 2026 13:53:51`）；14:20:02 shell 执行 `reboot` | `live.log` 97634–97838 |
| 14:52:43–14:52:55 | 第 2 轮烧录成功；烧后 shell 探测通过，`version` 应答；14:53–14:55 shell 可用 | `h06/burn1.log`；`live.log` 99719–102002 |
| 15:09:06 / 15:18:12 / 15:27:19 | build3 / build4 / build5 构建完成 | `h06/build3.log`、`build4.log`、`build5.log` mtime |
| 15:11:09–15:11:21 | 烧 build3（target.os 9291776）；`Reboot` → 15:11:22 `No device`；15:11:34–15:12:15 四次 `version` 无应答 | `AiBurn_log_..._150933.log`；`live.log` 102003–102008；`h06/burn2.log` |
| 15:13:19 | 继电器电源循环（`A00100A1`→2s→`A00101A2`，COM5） | 会话记录：`before=98172`(wc) / 15:13:19 / `relay.power-cycle:ok`；之后 15:13:31 AiBurn 设备可用 |
| 15:13:19–15:18:52 | 电源循环启动 build3：`Reset flag: 0x1 / Power-On-Reset`，`spl read 9288848`；到 `nftl start` 后只剩 `hal_spienc_attach_bus` 告警；无 `nftl ok`、无 `InitHal`、无 `aic />`、无 WDT 触发 | `live.log` 102010–102865 |
| 15:18:40–15:19:49 | AiBurn 重启（flash3 ini 直载）后 15:18:40 立即连上 **15:13:32 已建立的 BROM**（不是新按键）；flash3 的 `aicupg` 无效果；15:19:49 开始烧 build4 | `AiBurn_log_..._151840.log`；`h06/flash3.log`；`live.log` 102866 |
| 15:20:01 | build4 烧完 `Reboot` → `No device`；15:20:14/24/33 三次 `version` 无应答；15:20:45 AiBurn 报设备可用（人工按键，推断） | `h06/burn4.log`；`live.log` 102867–102871 |
| 15:21:11 | 继电器电源循环（第二次，COM5）；15:20:45 的设备在 **15:21:14 变成 No device** | 会话记录；`AiBurn_log_..._151840.log`；`live.log` 102873 起 |
| 15:21:11–15:27:34 | 电源循环启动 build4：`Power-On-Reset`，`spl read 9294864`；`nftl ok`；`WDT-HANG trig:irq uptime:8s` 全线程 dump；之后仍到 `InitHal begin`→`FbdevInit`→`InitGfxEngine` 后停住；无 `aic />` | `live.log` 102873–104556 |
| 15:27:34 / 15:28:14 | `aicupg` 两次（hub 一次 + flash4 一次）均无效果（无 shell；板子非 BROM） | `live.log` 104556；`h06/flash4.log`；`h06/burn5.log` |
| 15:28:01–15:29:11 | AiBurn 15:28:01 已见设备（人工按键，推断）；烧 build5 成功；`Reboot` → `No device` | `AiBurn_log_..._152801.log`；`h06/burn5.log` |
| 15:29:25–15:29:44 | serialhub 恢复；三次 `version` 无应答；`status.txt` `bytes=0` | `live.log` 104557–104561；`uartlog/status.txt` |
| 15:32:35 | 才出现一次 1668 B 启动日志：PBP→tinySPL（`spl read 9294736` = build5 `d21x.bin` 大小）→`Welcome`→ … → `codec not registered!` 止；无 `aic />`、无 WDT | `live.log` 104562–104612 |
| 15:32:37 | 15:32:30 lead `--power-cycle`；15:32:35 启动输出 1668B 后停；15:32:37 AiBurn 报 `There are "1" device available` / `status true`（紧随电源复位：按键 / 自动 BROM 归因未定） | `AiBurn_log_..._152801.log`；`status.txt` `lastrx=15:32:35` |
| 15:42:17 / 15:47:12 / 15:47:26 / 15:50:33 | build6 烧录成功 → `Reboot` → `No device`；15:47:12 电源复位；15:47:26 启动输出到 `WDT-HANG` → `InitGfxEngine` 后停住；15:50:33 用户按键后才 connected | `AiBurn_log_..._154108.log`；`live.log` 104614–106309 |

## 证据

### 1. defconfig / Kconfig / 源码：`FORCE_UPGRADE` 根本没编进去

```bash
SDK=/root/work/d21x-clean-test/code/luban-lite-d21x/luban/luban-lite
cd "$SDK"
DEF=target/configs/d21x_d211db-v3-nand_baremetal_bootloader_defconfig
ls -l --time-style=full-iso "$DEF"        # 2026-12-21 18:34:32；1395 B
grep -nE 'AICUPG|FORCE' "$DEF"
# 24:CONFIG_AICUPG_NAND_ARTINCHIP=y          ← 只有它，没有任何 FORCE 行
grep -rn 'AICUPG_FORCE_UPGRADE_SUPPORT' target/configs/   # 无输出（所有 defconfig 都没有）
```

- `application/baremetal/bootloader/Kconfig:77–79`：`config AICUPG_FORCE_UPGRADE_SUPPORT`，**`default n`**。仓库文档 `d21x-image-build/SKILL.md:79–86` 声称“开发默认打开/必须打开”，但当前树与全部 defconfig 均**没有**打开，属文档/现实不一致。
- `application/baremetal/bootloader/cmd/aicupg_detect.c`：
  - `105–110`：`uart_force_upgrade_detect()` 与 `"AIBURNFORCE\n"` 整段包在 `#if defined(AICUPG_FORCE_UPGRADE_SUPPORT)` 内；未开时编译为空。
  - `199–219`：`force_upg_check()` 在未开时函数体只剩 `return false`。
  - `320–335`：`force_upg_check()` 是 NAND 正常启动路径上唯一的 FORCE 入口；未开时 `upg_type_check()` 最终 `return -1` → `bl_upgmode_detect()`（348–355）直接 `cont_boot=1`，**不调用任何 `aicupg`、不探测 USB、也没有等待窗口**。所以不存在“4 秒 FORCE 窗口”；是 **0 窗口**。
- `application/baremetal/bootloader/cmd/aicupg.c:141–144、205–208、264–267`：`mode=="force"` 才置 `UPG_MODE_BURN_IMG_FORCE`；这些分支只在上面 FORCE 入口可达时才会执行。

**产物验证（本树 15:27 最终包）**：

```bash
# 1) 实际打包进 img 的 SPL 是 target/.../pack/bootloader.bin，sha 40cee4d0…，mtime 2026-12-21 18:41:07
sha256sum target/d21x/d211db-v3-nand/pack/bootloader.bin \
          output/d21x_d211db-v3-nand_rt-thread_liteos_native/images/bootloader.bin
# 两者同为 40cee4d0a2c37fed974e898d570d50ebd0b95d3083d1727fcb25ff0dcb85d107
# 2) AIBURNFORCE 计数（全部为 0）
for f in target/d21x/d211db-v3-nand/pack/bootloader.bin \
  output/d21x_d211db-v3-nand_baremetal_bootloader/images/d21x.bin \
  output/d21x_d211db-v3-nand_rt-thread_liteos_native/images/bootloader.bin \
  output/d21x_d211db-v3-nand_rt-thread_liteos_native/images/bootloader.aic \
  output/d21x_d211db-v3-nand_rt-thread_liteos_native/images/loader.aic \
  /mnt/c/Users/Public/d21x_d211db_v3_nand_page_2k_block_128k_v1.0.0.img; do
  echo "$(strings -a "$f" | grep -c AIBURNFORCE) $(stat -c %s "$f") $f"; done
# 0 / 0 / 0 / 0 / 0 / 0
# 3) 符号：无 force_upg_check / uart_force_upgrade_detect；upg_type_check 存在
nm output/d21x_d211db-v3-nand_baremetal_bootloader/images/d21x.elf | \
  grep -iE 'force_upg|uart_force|upg_type_check|bl_upgmode_detect'
# 000… T bl_upgmode_detect ; 000… T upg_type_check  （无 force/uart_force 符号）
```

- **注意假阳性**：`strings -a … | grep -c 'force'` 会命中 `aicupg usb 0 force`、`aicupg hid 0 force`、`Force upgrade`，因为 `aicupg_detect.c:382–420` 里 `UPG_MODE_FORCE` 分支的字符串**不受宏保护**、始终在二进制里。**唯一可靠判据是 `AIBURNFORCE` 或 `uart_force_upgrade_detect` 符号**，不能拿 `usb 0 force` 字符串当已开 FORCE 的证据。
- **“板上 bootloader 是否可能和树不同”**：串口 `tinySPL [Built on Dec 21 2026 18:41:03]`（`live.log` 97856/100089/102020/102883/104573）与 `target/.../pack/bootloader.bin` 内嵌的 `18:41:03`+`Dec 21 2026` 完全一致；`pack` 的 sha 又与当前 `images/bootloader.bin` 一致，而 AiBurn 日志 `image.target.spl` 大小 338192 = `bootloader.aic` 大小（`bootloader.bin` 位于其偏移 30976 处）。→ 板上当前 SPL 就是 12-21 18:41:03 这个包，**不是**独立 `output/…_baremetal_bootloader/images/d21x.bin`（12-22 20:34:42 构建，sha 23ab5e60…）：两者只差 0x3b658–0x3b66d 共 7 个字节，全是 `__DATE__/__TIME__` 字符串（18:41:03/Dec 21 ↔ 20:34:42/Dec 22）。**两者 AIBURNFORCE 都是 0**。另外 `baseline-check.img`、`liteos-base_12-21_1844.img`、`liteos-c0-12-21.img`、`d21x_demo88…img` 也全部是 0。→ 无论旧/新构建，结论不变：**当前所有可用镜像都没有 FORCE**。
- **修复时必须注意**：`output/..._baremetal_bootloader/images/d21x.bin`（12-22 20:34）与 `target/.../pack/bootloader.bin`（12-21 18:41）**已经不一致**；整包用的是后者。只重编 bootloader 而不更新 `pack/bootloader.bin`/重打整包，最终 `.img` 仍不会有 FORCE。

### 2. AiBurn 没有选「强制升级」，烧完也不会自动进 BROM

- 文档明确二者互斥：`assets/drvport/skills/d21x-image-burn/references/operations.md:57–64`、`190`、`236–238`（“烧写成功后重启设备 = 勾；强制升级 = 不勾，与重启设备互斥”）；`d21x-image-burn/SKILL.md:53–59`（零按键需“镜像带 FORCE + AiBurn 勾「强制升级」”）；`board-flash-gate/SKILL.md:68–80`（零按键三前提）。
- 实际日志（每天每轮一致）：
  - `AiBurn_log_2026-12-24_150933.log`：15:11:21 `Burn online successfully!` → 15:11:21 `Reboot the device ...` → 15:11:22 `No device available`。
  - `…_151840.log`：15:20:01 `Burn online successfully!` → `Reboot the device ...` → 15:20:02 `No device available`。
  - `…_152801.log`：15:29:11 同上 → 15:29:11 `No device available`。
  - 每次重连后均 `Set upg work mode: 0`（如 15:11:11、15:19:51、15:29:01）。按 `operations.md:225–229`，该值 0 是“全片擦除没生效”的旁证，**不能**据此判断「强制升级」勾选状态；本报告也不拿它当证据。
- **未直接读取 AiBurn 界面**：本会话为子 agent，`cua.getApp` 返回 `APP_APPROVAL_UNAVAILABLE`，无法读 UI 树。上述“未勾强制升级”由 ①仓库文档的默认值/互斥规则 + ②日志中每轮都有 `Reboot the device` 且无任何 FORCE 连接行为（`Boot stage: Bootloader` 未出现、`upgcmd -l` 无 Bootloader）共同推断；与用户描述“要在板子上按 K2+K1 才显示设备已连接”一致。

### 3. 烧后新固件起不到 shell（直接触发）

`live.log` 尾部（PowerShell 行号）：

- **仍在工作的早期镜像**（证明 `aicupg` 路径依赖 shell）：
  - `97634 [hub 14:18:22]` 后 `97637–97639` 应答 `Built on Dec 24 2026 13:53:51`；`97834–97835 aic />`；`97836 [hub 14:20:02] >>> reboot`。
  - `99719 [hub 14:53:08]` → `99720 >>> version` → `99722–99724` 应答 → `99725 aic />`。
  - `101997 [hub 14:55:45] >>> version` → `101999–102002` 有 `Welcome/Image version/aic />`。
  - 这些时间点有 shell，所以理论上 `aicupg` 可用。
- **build3（15:11:21 烧）**：烧后首次上电的串口没被 hub 抓到（hub 15:11:34 才恢复）；15:13:19 电源循环后：
  - `102010 Pre-Boot Program` → `102020 tinySPL [Built on Dec 21 2026 18:41:03]` → `102021 Reset flag: 0x1` / `102022 Reset reason: Power-On-Reset` → `102027 spl read: 9288848 byte` → `102030 Run APP` → `102039 Welcome` → `102058 codec not registered!` → `102107 NFTL lib` → `102108 [ND]nftl start:464,51`，之后只剩 `[W] hal_spienc_attach_bus()79 ...` 刷屏直到 102865；**没有 `nftl ok`、没有 `InitHal`、没有 `aic />`**。此段也没有 `[WDT] Timeout set`/`WDT-HANG armed`/`trig:irq`（`102010–102865` 无匹配）。
- **build4（15:20:01 烧，15:21:11 电源循环）**：
  - `102873 PBP` → `102883 tinySPL` → `102884–102885 Power-On-Reset` → `102890 spl read: 9294864 byte` → `102893 Run APP` → `102902 Welcome` → `102921 codec not registered!` → `102971 nftl start` → **`103972 [ND]nftl ok!`** → ...
  - `104258 ===================wdt hang log start===================`，`104260 [WDT-HANG] trig:irq time:Thu Jan 1 08:00:07 1970 uptime:8s tick:8666 wdt_left:0s`，`104261 [WDT-HANG] interrupted in 'main'(prio 10) mepc:0x4018b222 ...`，`104310 ...wdt hang log end...`，`104319 [WDT-HANG] open /data/crash.log failed, serial only`。
  - dump 之后板子**没有复位**，反而继续：`104550 ###### InitHal begin` → `104551/104553 [Bootstrap][FbdevInit]` → **`104555 ###### InitHal InitGfxEngine`**，到此为止；`104556 [hub 15:27:34] >>> aicupg` 之后无 `Restarting system`/`Enter upgrade mode`/`UPGMODE`，**无 `aic />`**。104258 之后到 104563 之前没有任何新的 `Pre-Boot Program`/`tinySPL`（即无 FW 复位重启）。
- **build5（15:29:11 烧）**：`104562` 之后才有输出，共 1668 B：
  - `104563 PBP` → `104573 tinySPL` → `104574–104575 Power-On-Reset` → `104580 spl read: 9294736 byte`（= `images/d21x.bin` 15:27:15 的大小 9294736，可认定是 build5）→ `104583 Run APP` → `104592 Welcome` → `104594 Built on Dec 24 2026 13:53:51` → … → **`104611 codec not registered!`**，随后 `104612` 结束。**无 `aic />`、无 `InitHal`、无 WDT dump**。
  - `status.txt`（15:32:35）：`bytes=1668`，`lastrx=15:32:35`；15:29:25/35/44 的三次 `version`（`104559–104561`）无应答。
- **`aic />` 计数**：`live.log` 从 15:11:34 的 `102003` 之后到尾部**再也没有出现过 `aic />`**。这直接说明“烧后板子起不到 shell”，也解释了 `h06/burn2.log`、`burn4.log`、`burn5.log` 里“连续 3 次 version 探测无应答”。
- 注：15:27 起多次 `live.log` 是多个时段追加/交叉的（例如 102003–102866 与 102873 起是不同次启动的内容），所以**只能按“PBP→tinySPL→…→停点”的成组判定**，不能按物理行连续顺序推断时间。

**WDT 到底复位了没有？**（按任务要求谨慎表述）

- 源码 `application/rt-thread/helloworld/src/wdt_hang_dump.c:6–14` 的设计意图：早警中断 8 s 触发 dump，`rst_thd=16s` 硬件复位，“dump 全程绝不喂狗/不清计数”；`314–335` 的 IRQ handler 只清中断、取样、打印；`353–360` 布防。`wdt_feed.c:7–8、16–53` 设 16 s 超时；`main.c:27–31` 主循环每 1 s 喂狗。
- **日志从未证明“WDT 复位成功把板子带回可烧态”**：build4 的 dump 后板子仍在跑（`104550 InitHal begin` → `104555 InitGfxEngine`），且到 `104563` 之前没有新 PBP/tinySPL；build3 连 WDT armed/trigger 都没有；更早的 build2 时代（99230、101469 两次 trig）dump 后也曾继续走到 shell（`99524`、`101978–101979 aic />`）。**结论：本次看到的 `WDT-HANG` 只能证明“8 s 早警 dump 触发”，不能证明“16 s 硬件复位发生、板子自愈”；至少 build3/build4/build5 没有任何一次靠 WDT 回到可连接状态。** 是否存在某些条件下 WDT 复位，未验证。
- 另：`104260` 的 `wdt_left:0s` 与同时刻的 `uptime:8s` 说明早警计数语义需谨慎解读；这不影响“dump 后未观察到复位”。

### 4. `serial send aicupg` 路径：需要活的 shell（+ WDT），今天后期全部落空

- 机制（`bsp/artinchip/drv/wri/drv_wri.c:28–41`）：`aicupg` 是 **finsh shell 命令**，作用是 `aic_set_reboot_reason(REBOOT_REASON_UPGRADE)` + `#ifdef AIC_USING_WDT cmd_reboot()`。`operations.md:198–210` 明确三条前提：固件有 shell、编译了 `aicupg`（依赖 `AIC_USING_WDT`）、串口通道可用。
- 今天 `h06/flash*.log` 记录的 `aicupg`（由 `d211-flash-auto.sh` 在 `serial stop` 后自己发串口）实际结果：

| 日志 | 发 `aicupg` 时间 | 返回 | 等待结果 | 当时板子状态（由 AiBurn/串口） |
|---|---|---|---|---|
| `h06/flash1.log` | 14:51:12 | `TX SENT: aicupg  RX EMPTY` | 14:52:16 未等到设备 | **14:22:12 起已在 BROM**（AiBurn 14:50:58 `status true`）；无 shell，命令落入 BROM 被忽略 |
| `h06/flash2.log` | 15:09:47 | `TX SENT: aicupg  RX EMPTY` | 15:10:49 未等到 | **15:09:40 起已在 BROM**（AiBurn status true）；无 shell |
| `h06/flash3.log` | 15:18:54 | `TX SENT: aicupg  RX EMPTY` | 15:19:35 未等到 | **15:18:40 起已在 BROM**；无 shell（build3 卡在 nftl start 之后） |
| `h06/flash4.log` | 15:28:14 | `TX SENT: aicupg  RX EMPTY` | 15:28:48 未等到 | **15:28:01 起已在 BROM**；无 shell（build4 卡在 InitGfxEngine） |
| `live.log` 104556 | 15:27:34 | （hub 发送） | 无 `Restarting system`/`Enter upgrade mode` | build4 已卡死无 shell；无效 |
| `live.log` 102866 | 15:15:48 | （hub 发送） | 无升级模式输出 | build3 已卡死无 shell；无效 |

  → 这 4 次 `flash*.log` 的“未等到设备”**不是 `aicupg` 在 shell 下失败**，而是**板子早已被人工按键送进 BROM**；`aicupg` 文本没有 shell 去解释，当然不产生 `Restarting system`。烧录随后能成功，靠的是**此前已经人工连接上的 BROM 会话**（AiBurn 日志的 `There are "1" device available` 都早于 click 开始）。这也说明：**脚本里的 `aicupg` 不能替代人工按键**。
- **对“15:00:40 成功、14:58:49 失败”的核对（重要更正）**：`live.log` 中确有 `46358 [hub 15:00:40] >>> aicupg` → `46359 aicupg` → `46360 tshell: Restarting system ...` → `46364 Enter upgrade mode by software` → `46382 tinySPL [Built on Dec 17 2026 14:14:57]` → `46395/46407 Init UPGMODE: / UPGMODE: Full disk upgrade`；也确有 `45847 [hub 14:58:49] >>> aicupg`。但该段前后的应用/SPL banner 分别是 **`Built on Nov 2 2026 16:35:49`**（45811）与 **`tinySPL [Built on Dec 17 2026 14:14:57]`**（46382），与今天的 `Dec 24 2026 13:53:51` / `Dec 21 2026 18:41:03` 不同；该段还包含 `15:06:28 test_clock`、`15:17:04 version` 等与今天尾部时间线冲突的历史命令，且今天会话记录中 14:58–15:00 无对应操作。→ **这是旧日期追加段，不能当作今天 15:00:40 的现场证据**。它只能作为“shell 活着时 `aicupg` 机制确实能进升级模式（旧镜像/旧 SPL）”的旁证。今天没有“在 shell 上发 `aicupg` 后成功进升级态”的干净样本；今天能证明的是：**14:18/14:53/14:55 有 shell 且 version 应答**，15:11 之后 shell 消失、`aicupg` 全部无输出。这也与“once shell gone, aicupg path gone”一致。

### 5. 继电器电源循环：只复位进正常启动，不能代替 K2

- 实际执行（会话记录）：15:13:19 `COM5` 写 `A00100A1`（ok）→ 2000 ms → `A00101A2`（ok），`relay.power-cycle:ok`；15:21:11 第二次 `--power-cycle`。
- 现象 1：15:13:19 后紧跟 `102010 PBP → 102020 tinySPL [Reset flag 0x1 / Power-On-Reset]`，`spl read 9288848`；15:21:11 后紧跟 `102873 PBP → 102883 tinySPL [Power-On-Reset]`，`spl read 9294864` → 电源继电器确实切断了供电，但板子按正常启动链走了 PBP → SPL → APP，**不是 BROM**（BROM 不会打印 PBP/tinySPL）。15:21:11 的启动就是随后卡在 `InitGfxEngine` 的那次。
- 现象 2：15:20:45 AiBurn 报设备可用（BROM，人工按键）；15:21:11 断电重上后，**15:21:14 `No device available`**，15:22:11 才又 `There are "1" device available`。→ 电源循环把板子从 BROM 踢出、重新走正常启动，不能进 BROM；想再烧只能再按键。
- 代码：`assets/driver-batch/aiburn.mjs:759` 电源口默认 `COM5`（`D21X_POWER_COM`/`POWER_COM`/`bench.POWER_COM` 覆盖）；`1463–1476` 只写两帧 `A00100A1`/`A00101A2`。`/root/.config/d21x-flash/bench.env` 只有 `AIBURN_DIR`、`SERIAL_COM=COM7`，**无 `POWER_COM`**；因此走默认 COM5。
- 结论：`--power-cycle` **只能作为“重新上电触发启动”的手段**；在没有 PA0 拉低和 FORCE 的情况下，它无法让 AiBurn 重新看到“设备已连接”。

### 6. 硬件/引脚现状：没有 PA0/K2 继电器，只有 USB 供电继电器

- 当前 `ddr_init.json`（`$SDK/target/d21x/d211db-v3-nand/pack/ddr_init.json:75–82`；`images/ddr_init.json` 同值）：
  - `"upgmode_pin_cfg_reg": "0x18700080", // PINMUX REG, PA0`
  - `"upgmode_pin_input_reg": "0x18700000", "upgmode_pin_input_msk": "0x1", "upgmode_pin_input_val": "0x0"`
  - 即 BROM/PBP 的升级模式检测脚就是 **PA0（J1 pin5，同时是 UART0 TX）**，复位/上电瞬间低电平 → 进 BROM。
  - 文档 `d21x-boot-diagnose/SKILL.md:69–73`：办法 1 = J1 pin5 短到 pin2(GND) 再按 K1；办法 2 = 按住 K2 → 点 K1 → 保持 2 s → 松开 K2。
- 现有台架：只有 COM5 上的“串口指令供电开关模块”控制 USB 供电（15:13:19、15:21:11 已证明能断电/上电）；`bench.env` 无 `POWER_COM`，代码默认 COM5，只支持通道 1 开关（`A0 01 00 A1`/`A0 01 01 A2`）。**没有任何证据表明存在一路接在 PA0↔GND（或 K2 两端）的继电器**；仓库/日志里也查不到其控制口或帧。若有，也需要额外一路通道/模块并接到 J1 pin5↔pin2（或 K2），在复位瞬间闭合、松开后释放。
- 文档给出的另一条硬件路：`board-flash-gate/SKILL.md:87–94`——再给 PA0→GND 接一路继电器（等价人工按住 K2），或改 `ddr_init.json` 的 `upgmode_pin_cfg_reg` 到空闲 GPIO 再由继电器控制；后者要改 PBP/SPL 包并重新烧录，风险更高，本次未验证。
- `board-flash-gate/SKILL.md:64–80` 记载 2026-11-16 曾实测“供电模块断电重上 + bootloader FORCE_UPGRADE + AiBurn 勾强制升级 → 2 秒内 Boot stage: Bootloader，稳定 ≥22 秒 → 烧录成功 → 再断电重上启动新固件”。**本次未复现**，且当前 `baseline-check.img`（11-16 16:37）`AIBURNFORCE=0`、当前 defconfig 无 FORCE——该成功依赖的镜像/配置不在当前树/当前板上，不能当现状。

## 修复方案

### A. 推荐：bootloader 打开 `FORCE_UPGRADE` + AiBurn 勾「强制升级」+ 用现有 COM5 电源继电器（一次翻新后可零按键）

> 目标：烧后即使新固件仍卡死，也能“断电重上 → bootloader FORCE 窗口 → AiBurn 一直看到设备 → 点开始”，不再需要 K2+K1。

1. **改 defconfig**（这是 SDK 里的文件，不是本仓库文件；本报告未执行）：
   ```bash
   cd /root/work/d21x-clean-test/code/luban-lite-d21x/luban/luban-lite
   DEF=target/configs/d21x_d211db-v3-nand_baremetal_bootloader_defconfig
   cp "$DEF" "$DEF.bak.$(date +%Y%m%d-%H%M%S)"
   echo 'CONFIG_AICUPG_FORCE_UPGRADE_SUPPORT=y' >> "$DEF"
   grep -c '^CONFIG_AICUPG_FORCE_UPGRADE_SUPPORT=y$' "$DEF"     # 期望 1
   ```
2. **重编 bootloader**：按本树此前构建方式（`tmp/bin/scons`，工具链在 `$PWD/toolchain/bin`）：
   ```bash
   cd /root/work/d21x-clean-test/code/luban-lite-d21x/luban/luban-lite
   PATH="$PWD/toolchain/bin:$PATH" bash /root/work/d21x-clean-test/tmp/bin/scons \
       --apply-def=d21x_d211db-v3-nand_baremetal_bootloader_defconfig
   PATH="$PWD/toolchain/bin:$PATH" bash /root/work/d21x-clean-test/tmp/bin/scons -j16
   strings -a output/d21x_d211db-v3-nand_baremetal_bootloader/images/d21x.bin | grep -c AIBURNFORCE   # 期望 ≥1
   nm output/d21x_d211db-v3-nand_baremetal_bootloader/images/d21x.elf | grep -E 'force_upg_check|uart_force_upgrade_detect'  # 期望有
   ```
   > 注意：`--apply-def=` 不能有空格，需带 `_defconfig` 后缀（`d21x-image-build/SKILL.md:88–94`）。本树当前根 `.config` 是 app 的（`CONFIG_PRJ_DEFCONFIG_FILENAME="d21x_d211db-v3-nand_rt-thread_liteos_native_defconfig"`，12-24 13:53:39），所以必须先 apply bootloader defconfig 再 `scons`。
3. **把新 SPL 放进整包**：整包读取 `target/d21x/d211db-v3-nand/pack/bootloader.bin`（12-21 18:41:07，sha 40cee4…），它与 `output/..._baremetal_bootloader/images/d21x.bin`（12-22 20:34，sha 23ab5e…）**已不同步**。因此构建后必须确认 `images/bootloader.bin`/`bootloader.aic` 更新（旧流程可能用 `python3 tools/scripts/mk_image.py ...` 或顶部构建脚本把 `d21x.bin` 复制为 `pack/bootloader.bin`；本树未找到 `bootloader.aic` 生成脚本，故需按实际打包入口确认）。最小检查：
   ```bash
   cd /root/work/d21x-clean-test/code/luban-lite-d21x/luban/luban-lite
   sha256sum target/d21x/d211db-v3-nand/pack/bootloader.bin output/d21x_d211db-v3-nand_baremetal_bootloader/images/d21x.bin
   # 若前者仍等于旧 40cee4d0… 而后者已变，先备份并 cp 新的 d21x.bin 到 pack/bootloader.bin 再重打整包
   # 重打整包（app 阶段）：
   PATH="$PWD/toolchain/bin:$PATH" bash /root/work/d21x-clean-test/tmp/bin/scons \
       --apply-def=d21x_d211db-v3-nand_rt-thread_liteos_native_defconfig
   PATH="$PWD/toolchain/bin:$PATH" bash /root/work/d21x-clean-test/tmp/bin/scons -j16
   strings -a output/d21x_d211db-v3-nand_rt-thread_liteos_native/images/d21x_d211db_v3_nand_page_2k_block_128k_v1.0.0.img | grep -c AIBURNFORCE  # 期望 ≥1
   ```
4. **用一次人工按键（或当前 BROM 会话）把新 bootloader 烧进去**；这是最后一次必须人工的烧录（或等固件修好后用 `aicupg`）。烧完 `Reboot` 后板子会进入“bootloader 启动先探测 USB/强制升级”的行为。
5. **AiBurn 界面**（按文档，`operations.md:57–64、236–238`）：取消勾选「烧写成功后重启设备」；勾选「强制升级」（二者互斥，只能选一个）。电源继电器 COM5 保持现状。此配置下，断电重上 → bootloader 停在 `Boot stage: Bootloader`（`upgcmd -l` 可查）→ 点 AiBurn「开始」→ `Burn online successfully!`。**不再需要 K2+K1。**
6. **烧完退出升级态/验证新固件**：文档的零按键循环是“再断电重上即启动新固件”（`operations.md:131、167–173`）。因为「强制升级」与「烧写成功后重启设备」互斥，烧后不会自动重启；要启动新固件，需**取消勾选强制升级（或关闭 AiBurn）后再电源循环**：bootloader 的 FORCE 探测拿不到主机响应，约数秒超时后继续正常启动（“~4 秒窗口”见 `operations.md:172`，本次未实测）。若要再烧：重新勾「强制升级」+ 电源循环。**这不是完全无人值守的“烧完自动测试”闭环**，但已把“每次人工 K2+K1”降为“每轮自动电源循环 + 勾选状态管理”。
   - 若需要真正全自动：可配合 `aiburn.mjs --power-cycle`/脚本在烧前/烧后各做一次电源循环，并确保 AiBurn 勾选状态与烧录阶段匹配（当前 `aiburn.mjs`/`flash-auto` 还没有“切换强制升级复选框”的逻辑——需要补，本次未做）。
7. **必须同时修 build3+ 的启动卡死**（另一个问题域）：`FORCE_UPGRADE` 只解决“烧得进去”，不解决“新固件起不来”。本报告已给出三个停点供固件同学定位：build3 停 `nftl start` 后；build4 停在 `InitGfxEngine`（之前打出 `WDT-HANG`）；build5 停在 `codec not registered!`。只要固件能到 `aic />`，原有 `serial send aicupg` 路径（今天 14:18–14:55 在有 shell 时可用）也会恢复。

### B. 备选（不改 bootloader）：PA0↔GND 继电器或改 `upgmode_pin_cfg_reg`

- 加一路继电器：触点并在 **J1 pin5（PA0）↔ J1 pin2（GND）**（等价“按住 K2”），按 K1 或上电瞬间闭合、松开；可用另一 COM 口/另一通道（现有供电模块 COM5 只有通道 1 是电源，未证明有第二路可用）。这能在 no-FORCE 下自动进 BROM，但仍需处理“进 BROM 前必须先断电/复位”的时序，且 BROM 无 shell 也照样能烧（BROM 本身可烧）。需新增 `POWER_COM`/PA0 控制配置（当前 `bench.env` 无）。
- 或按 `board-flash-gate/SKILL.md:93–94` 改 `ddr_init.json` 的 `upgmode_pin_cfg_reg` 到空闲 GPIO 再由继电器控制 PA0：需要同时改 PBP/SPL 打包与接线，风险/工作量大于 A，**不推荐在本次窗口做**。

### C. 只是临时止血（不重编 bootloader）

- 如果暂时不能重编 bootloader：只能继续人工 K2+K1，或先把固件卡死修好让 shell 恢复（`serial send aicupg` 可再用）。供电继电器救不了；`WDT-HANG` 不能当自动进 BROM 用（见 §3）。

## 边界 / 未验证

- **只读**：本会话未执行 `scons` 重编、未刷写、未发串口命令、未动继电器/电源、未改任何既有文件；修复命令为待执行方案，**非已实测结果**。
- **未直接读 AiBurn UI**（`APP_APPROVAL_UNAVAILABLE`）。“强制升级”未勾选由文档默认/互斥 + 日志 `Reboot the device` + 无 Bootloader 级连接推断，非屏幕读取。
- **人工按键时刻**由“AiBurn 设备可用时间 + 当时无软件动作 + 无 shell”推断（如 15:20:46、15:22:11、15:50:33）；日志不含按键事件本身。15:13:32、15:32:37 紧随 lead 的 `--power-cycle`（归因未定）；15:18:40、15:28:01 是 AiBurn 重启后连上既有 BROM。15:32:35 的 `Power-On-Reset` 启动只能说明有一次上电/复位（可能是 K1 或重新上电），无法区分操作者动作。
- **WDT**：仅证明“8 s 早警 dump 出现”；`wdt_hang_dump.c` 注释声称 16 s 会硬件复位，但本次后期三次启动均未观察到复位后重新走 PBP/tinySPL，build3 连 WDT 布防都没有。不据此声称“WDT 必然不复位”，但可确定 **WDT 没有把板子带回可烧/可 shell 状态**。
- **串口日志行号**：PowerShell 与 `wc -l` 不同（大量仅 CR 行），§关键时间线/证据用 PowerShell 行号；对外引用请注明方法。
- **旧追加段**：`live.log` 45842–47587（PowerShell 行）是旧日期会话（固件 `Nov 2 2026 16:35:49`、SPL `Dec 17 2026 14:14:57`）；其中 `15:00:40 aicupg` 成功（46358–46407）**不是今天**，不能引用为今天证据。
- **FORCE 行为细节**（勾选「强制升级」后停留时长、超时 ~4 s、断电重上后是否一定停 `Boot stage: Bootloader`、退出后是否必然启动新固件）来自 `d21x-image-burn/references/operations.md` 与 `board-flash-gate/SKILL.md` 的历史实测，**本次未在真板复验**。
- `output/..._baremetal_bootloader/images/d21x.bin` 与 `target/.../pack/bootloader.bin` 的构建/复制链路未完全查清（只确认二者内容不同、整包用 pack）；执行修复前请先按 §A.3 校验 `AIBURNFORCE` 是否进入最终 `.img`。
- 未检查电气原理图/实物接线，只依据 `ddr_init.json`、`bench.env`、仓库文档和继电器测试结果；不能排除台架上另有未记录接线。
