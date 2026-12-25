# D21x 板 + AiBurn 人工回连证据时间线（2026-12-24 14:16–15:33，Asia/Shanghai）

> 只读证据整理；除本文件外未改任何文件，未做任何硬件动作、未 commit。
> 数据源：AiBurn 日志 `AiBurn_log_2026-12-24_141625/145058/150933/151840/152801.log`；`C:\Users\Public\uartlog\live.log`（快照 15:29:28 / 15:35:05）、`status.txt`；WSL `logs/review-backup/h06/{flash1..4,burn1,burn2,burn4,burn5}.log`；会话 transcript `sess-c67d*`（14:25:54–15:40，seq ≤2066）与上一会话 `session-ec252521…`（12:55–14:24，用于 14:14–14:24 段）；lead 消息。
> 行号口径：本文 live.log 行号 = Windows 文本读取（PowerShell `Select-String` / .NET `ReadAllLines`，裸 `\r` 也算换行）。同一时刻 WSL `wc -l`（只数 `\n`）少 3,849 行：快照 15:35:05 为 **104,612 行（Windows）/ 100,762（LF）**；因此 WSL `sed`/`grep -n` 的行号需 +约 3,840–3,850。行号在 15:29:28→15:35:05 两次快照间一致（纯追加）。文件仍在增长（15:38:32 `version`、15:38:35 `aicupg` 追加到 104,613+），若再发生多 hub 并发写或轮转，行号可能变化。

## 结论摘要

1. **5 轮 burn 全部成功**（14:18:08、14:52:55、15:11:21、15:20:01、15:29:11），每次 AiBurn 执行 `Reboot the device` 后 1 s 内即 `No device available`。**没有任何一轮由 burn/reboot 自动把“设备已连接”带回来**：5/5 轮都需要外部动作重新进入 BROM。
2. 14:16–15:33 窗口内共观测到 **6 次** burn 后的重连（`There are "1" device available` → `Try to connect` → `The status of device: true`）：**14:22:12、15:09:40、15:13:32、15:20:46、15:22:11、15:32:37**；另有窗口开始前已存在的 BROM（≤14:16:25，14:14:30 已有人确认“板子确实连着：COM7 + AiBurn 已连接”）。
3. 6 次重连中 **4 次可判为人工 K2+K1**：14:22:12、15:09:40、15:20:46、15:22:11 —— 这些时刻之前没有任何 `aicupg`、没有 `--power-cycle`、没有 `Reboot` 命令，串口要么无输出、要么在连接前 2–3 s 骤停（或 44 s 前停）。另 **2 次紧随 lead 的 `--power-cycle`**：15:13:18→15:13:32、15:32:30→15:32:37，**不能**与“断电重启后启动失败→自动回 BROM”完全区分（见「证据边界」第 2–3 条与「轮5」的更正）。
4. **自动 `aicupg` 路径 0 次成功**：flash1 14:51:12、flash2 15:09:47、flash3 15:18:54、flash4 15:28:14 四次脚本 `aicupg` 全部 `TX SENT: aicupg  RX EMPTY`；15:15:48、15:27:34、15:38:35 三次是在板已处于 BROM 时发的，自然无效。唯一一次生效的是 **15:00:40 人工从 shell 发的 `aicupg`**（串口 `Restarting system ...` → `Enter upgrade mode by software` → `Init UPGMODE: Full disk upgrade`），但升级态随后 `Going to reboot ...` 回到 Dec 17 旧镜像；**已经运行的 AiBurn（14:50:58 进程）没有连上**，只在 15:03:56–58 看到 devnode 变化后仍报 `No device available`。15:09:33 重启 AiBurn 后才在 15:09:40 连上，而那一刻串口 `lastrx=15:09:39` 已停 —— 仍是按键。
5. **启动侧**：轮1、轮2 burn 后 14 s 内就看到了 `aic />`（14:18:22、14:53:09），shell 可应答；但只要再 `reboot`（14:20:02 / 14:54:43），板子就进入慢启动/`WDT-HANG`/重启，最终串口停住。**15:11:21 之后再没有出现过一次 `aic />`**：轮3 停在 693 条 `hal_spienc` 警告洪流，轮4 停在 `WDT-HANG` dump + `InitGfxEngine`，轮5 只输出 1668 字节到 `codec not registered!`。轮3/轮4/轮5 的可见启动输出分别要等到断电后的 15:13:29、15:21:27、15:32:35（距 burn 成功 2m08s+ / 1m26s+ / 3m24s+）。
6. **15:20:46 特例（回答 brief 第 4 问）**：burn4 15:20:01 成功后 reboot；15:20:14 重建 serialhub，15:20:14/24/33 三次 `version` 无应答；15:20:48 的 `tail -c 5000` 最后一行仍是 `[hub 15:20:33] >>> version`，**这段时间没有任何串口启动输出**；15:20:45 devnode changed ×2 → 15:20:46 `There are "1" device available` / `status true`。这个连接既不是 burn 的自动回弹，也没有 `aicupg`/电源命令 → 最可能是 **≈15:20:45 人工 K2+K1 进入 BROM**（BROM 不打印串口，故无输出）。随后 **15:21:11 lead 的 `--power-cycle` 把 BROM 断电**（15:21:14 `No device available`），重新上电后 15:21:1x–15:21:27 的串口日志是**这次断电上电的普通启动**（`Reset flag: 0x1` / `Power-On-Reset` → `Run APP` → `Welcome` → `WDT-HANG` → `InitGfxEngine`，lastrx=15:21:27），不是 burn4 的 reboot，也不是按键。15:21:27 后串口静默，直到 15:22:11 再次重连（≈15:22:10 第二次 K2+K1）。**结论：15:21:11 的 power-cycle 没有制造 BROM，而是打断了 15:20:46 的 BROM。**
7. **15:13:32 疑问（回答 brief 第 5 问）**：15:13:32 之前没有任何 `aicupg`（15:11:21 之后第一次是 15:15:48 的 `aicupg`，之后还有 flash3 15:18:54 的 `aicupg`）。15:13:18 的 `--power-cycle` 之后，串口在 15:13:29（lastrx，bytes=53,818）报告一次 `Reset flag: 0x1` / `Power-On-Reset` 启动：`tinySPL → Run APP → Welcome → … → nftl/bad block → 693 条 hal_spienc 警告` 后骤停；2–3 s 后（15:13:31 devnode ×2、15:13:32 device available/status true）AiBurn 显示已连接。它不是软件命令，但也不是干净的一次“无电源事件”的按键：与 15:32:30→15:32:37 的形态完全同型。**最可能**是“断电后的启动卡住，用户随即 K2+K1”；但不能排除“断电后启动失败、板子自动进 BROM”。反证：15:21:11 的 `--power-cycle` 之后并没有 2 s 自动回 BROM（要等到 15:22:11，44 s 后），所以“断电就会自动 BROM”不成立。**归因未定**，需按“人工按键（推测）/ 断电后自动回 BROM（未证实）”并列。
8. **为什么“频繁长按 UBOOT、短按 RESET”**：burn 后的 `Reboot the device` 走的是 **OS 启动**，不是 BROM；而 15:11 之后 OS 启动再也不能稳定到达 shell（`aic />` 不再出现，`aicupg` 没有落点）。下一轮烧录所需的 BROM 只能靠人工按键（BROM 串口静默）；同时 `--power-cycle` 还会把已建立的 BROM 打断。两者叠加，每一轮 burn 之后都要再按键一次 —— 这就是用户抱怨的人力来源。至于“为什么新镜像到不了 shell / boot banner 一直是 13:53:51”属另一条根因线（见「证据边界」第 5 条），本文只列证据，不下定论。

## 表 1　AiBurn 事件主表（2026-12-24，14:16–15:33）

进程：L1=`…_141625.log`、L2=`…_145058.log`、L3=`…_150933.log`、L4=`…_151840.log`、L5=`…_152801.log`。时间均为 Asia/Shanghai。

| 时间 | 进程 | 事件 | 来源 |
|---|---|---|---|
| 14:16:25 | L1 | 进程启动；Parse image（spi-nand / `d211db_v3…` / 1.0.0 / Meta 9） | L1 L1–12；prev seq2885 |
| 14:16:25 | L1 | `Try to connect … "1:2-1"` → `Get device hd info success` → **`The status of device: true`**（启动即已连接） | L1 L23–26 |
| 14:16:39 | — | 14:16 的 flash-auto 发 `aicupg`：`TX SENT: aicupg  RX EMPTY`（板已在 BROM，无效果）；14:17:41 `未等到设备` exit 2（基线竞态误判） | prev seq2885 |
| 14:17:47 | — | `--check`：设备已连接；`upgcmd -l` = **Boot stage Boot ROM (D21xB)** | prev seq2895 |
| 14:17:57 | L1 | `Start burn online …` | L1 L27 |
| 14:17:58 | L1 | updater.spl 下发后 devnode 变化 → `Dev "1:2-1" reconnected` → `Set upg work mode: 0` | L1 L47–61 |
| **14:18:08** | L1 | **`Burn online successfully!`**；同秒 `Reboot the device ...` | L1 L127–128 |
| 14:18:09 | L1 | `No device available` | L1 L131 |
| **14:22:12** | L1 | devnode changed ×2 → `There are "1" device available` → connect → **`status true`**（R1；距 burn 成功 4m04s） | L1 L133–141 |
| 14:50:58 | L2 | 进程启动；Parse；**`status true`**（板仍是 14:22:12 的 BROM；flash1 因 UIA reload 失败走 ini 直载后重启 AiBurn） | L2 L1–26；flash1 |
| 14:52:43 | L2 | `Start burn online …` | L2 L27 |
| 14:52:44–45 | L2 | updater.spl → `reconnected` → `Set upg work mode: 0` | L2 L43–61 |
| **14:52:55** | L2 | **`Burn online successfully!`**；`Reboot the device ...`；同秒 `No device available` | L2 L127–131 |
| 15:03:56–58 | L2 | devnode changed ×3 → `No device available`；×9 → `No device available`（**始终未再 connected**） | L2 L133–157 |
| 15:09:33 | L3 | 进程启动；Parse（flash2 走 ini 直载后重启 AiBurn） | L3 L1–12；flash2 |
| **15:09:40** | L3 | devnode → `There are "1" device available` → connect → **`status true`**（R2；串口 lastrx=15:09:39） | L3 L23–31 |
| 15:11:09 | L3 | `Start burn online …` | L3 L32 |
| 15:11:10–11 | L3 | updater.spl → `reconnected` → `Set upg work mode: 0` | L3 L48–68 |
| **15:11:21** | L3 | **`Burn online successfully!`**；`Reboot the device ...` | L3 L134–135 |
| 15:11:22 | L3 | `No device available` | L3 L138 |
| **15:13:31–32** | L3 | devnode ×2 → `There are "1" device available` → connect → **`status true`**（R3；15:13:18 `--power-cycle` 之后，串口 lastrx=15:13:29） | L3 L140–148 |
| 15:15:48 | hub | `>>> aicupg`（板已在 BROM，无效）；`--check`：deviceConnected=true、burnState=success、`image-mismatch` → state `target-mismatch` | live 102866；seq1699 |
| 15:18:40 | L4 | 进程启动；Parse；**`status true`**（板仍是 R3 的 BROM；flash3 ini 直载重启） | L4 L1–26；flash3 |
| 15:18:54 | — | flash3 `aicupg`：`TX SENT: aicupg  RX EMPTY`；15:19:35 `未等到设备` | flash3 |
| 15:19:49 | L4 | `Start burn online …` | L4 L27 |
| 15:19:50–51 | L4 | updater.spl → `reconnected` → `Set upg work mode: 0` | L4 L43–63 |
| **15:20:01** | L4 | **`Burn online successfully!`**；`Reboot the device ...` | L4 L129–130 |
| 15:20:02 | L4 | `No device available` | L4 L133 |
| **15:20:45–46** | L4 | devnode ×2 → `There are "1" device available` → connect → **`status true`**（R4；距 burn 成功 44–45 s；无串口启动输出） | L4 L135–143 |
| **15:21:11.84** | lead | **`--power-cycle`**（relay COM5：`A00100A1` 断电 → 2000 ms → `A00101A2` 上电；`relay.power-cycle:ok`） | seq1773 |
| 15:21:14 | L4 | devnode → `No device available`（BROM 被断电打断） | L4 L145–146 |
| **15:22:11** | L4 | devnode ×2 → `There are "1" device available` → connect → **`status true`**（R5；距 15:21:27 lastrx 44 s） | L4 L148–156 |
| 15:27:34 | hub | `>>> aicupg`（板已在 BROM，无效） | live 104556 |
| 15:28:01 | L5 | 进程启动；Parse；**`status true`**（板仍是 R5 的 BROM；flash4 ini 直载重启） | L5 L1–26；flash4 |
| 15:28:14 | — | flash4 `aicupg`：`TX SENT: aicupg  RX EMPTY`；15:28:48 `未等到设备` | flash4 |
| 15:28:59 | L5 | `Start burn online …` | L5 L27 |
| 15:29:00–01 | L5 | updater.spl → `reconnected` → `Set upg work mode: 0` | L5 L39–61 |
| **15:29:11** | L5 | **`Burn online successfully!`**；`Reboot the device ...`；`No device available` | L5 L127–131 |
| **15:32:30** | lead | **`--power-cycle`**（`15:32:30`；before=100713 → after=100762） | seq1981 |
| 15:32:35 | serial | 1668 B 启动输出结束（`codec not registered!`，live 104611）；`lastrx=15:32:35` | status.txt；live 104563–104611 |
| **15:32:36–37** | L5 | devnode ×2 → `There are "1" device available` → connect → **`status true`**（R6；距 15:32:35 2 s，距 power-cycle 7 s） | L5 L133–141 |
| 15:37:33 | lead | `--check`：device true / connected / burnState success；serial lastrx=15:32:35 bytes=1668 | seq1995–1998 |
| 15:37 | lead | `upgcmd -l`：**Boot stage: Boot ROM (D21xB)**（当前连接即 BROM） | lead 消息 |
| 15:38:32 / 15:38:35 | hub | `version` / `aicupg` 仅回显（板在 BROM），设备仍 true/connected | seq2009–2012 |

## 表 2　每轮 burn 成功后：启动证据与到下次重连的时延

| 轮 | burn 成功 | 启动证据（tinySPL → Run APP → Welcome → `aic />`） | 停止点 | 到下次 device available | 触发 |
|---|---|---|---|---|---|
| 轮1 | 14:18:08 | hub 14:18:22 才启动；14:18:22 `Welcome … Built on Dec 24 2026 13:53:51` + `aic />`（97637/97640）；14:19:52 shell 应答 `command not found`；14:20:02 手动 `reboot` → 97856 `tinySPL` → 97866 `Run APP` → 97875 `Welcome`；99230 `WDT-HANG trig`；99524 `aic />` | 串口停在 14:22:10（lastrx；bytes 126747），无 aicupg | **14:22:12**（+4m04s；距 14:18:08） | 人工按键（R1，推测） |
| 轮2 | 14:52:55 | 14:53:08 hub；14:53:09 `Welcome` + `aic />`（99722/99725）；14:53:53/14:54:03 shell 有应答；14:54:43 `reboot` → 100089 `tinySPL` → 100099 `Run APP` → 100108 `Welcome`；101469 `WDT-HANG trig`；101763 `aic />`；14:55:45 `version`→`Welcome`+`aic />`（101999–102002） | 之后见 14:56–15:06 并行段：14:58:49 `aicupg` 无效；15:00:40 `aicupg` → UPGMODE → auto reboot → Dec 17 镜像；最后串口 15:09:39（bytes 137461） | **15:09:40**（+16m45s；旧 AiBurn 进程 L2 始终未连，L3 15:09:33 重启后才连） | 人工按键（R2，推测） |
| 轮3 | 15:11:21 | 15:11:34/44/54、15:12:15 `version` 全部无应答（bytes=0，lastrx=15:11:34）；15:13:18 `--power-cycle` 后 **15:13:29** 才见输出：102020 `tinySPL`（Reset flag 0x1/`Power-On-Reset`）→ 102030 `Run APP` → 102039 `Welcome` → 102058 `codec not registered!` → 102108 `nftl start` → 102171 `[ND]bad block: 30` → 102172–102864 共 693 条 `hal_spienc` 警告后停；**无 `aic />`** | 串口停在 15:13:29（bytes 53818）；之后 15:15:24 `version` 无应答 | **15:13:32**（+2m11s，其中 15:13:18 断电） | 待定：断电后启动卡住 + 用户按键，或断电后自动 BROM（R3） |
| 轮4 | 15:20:01 | 15:20:02 No device；15:20:14 hub；15:20:14/24/33 `version` 无应答；**15:20:48 前无任何启动输出**；15:20:45–46 已 connected（R4）。随后 15:21:11 `--power-cycle` → 15:21:14 lost → 15:21:1x–27 才见输出：102883 `tinySPL`（0x1/POR）→ 102893 `Run APP` → 102902 `Welcome` → 104260 `WDT-HANG trig`（uptime:8s，wdt_left:0s）→ 104550 `InitHal begin` → 104555 `InitGfxEngine` 后停；**无 `aic />`** | 串口停在 15:21:27（lastrx；bytes 106449）；15:21:27–15:22:11 无串口 | **15:20:46**（+45s，R4）；被断电丢失后 **15:22:11**（+2m10s，R5） | R4 人工按键（无输出）；R5 人工按键（15:21:27 停后 44 s，推测） |
| 轮5 | 15:29:11 | 15:29:25 hub；15:29:25/35/44 `version` 无应答（bytes=0）；15:32:30 `--power-cycle`；**15:32:35** 1668 B：104573 `tinySPL`（0x1/POR）→ 104583 `Run APP` → 104592 `Welcome` → 104611 `codec not registered!` 停；**无 `aic />`** | 串口停在 15:32:35（bytes 1668，lastrx=15:32:35） | **15:32:37**（+3m26s，距 power-cycle 7 s） | 待定：断电后启动卡住 + 按键，或断电后自动 BROM（R6） |

**时延汇总（burn 成功→）**：`aic />` 可见：轮1 ≤14 s（14:18:22）、轮2 ≤14 s（14:53:09）；轮3/4/5 **未出现**。设备重现：+4m04s、+16m45s、+2m11s、+45s（R4）、+2m10s（R5）、+3m26s。

## 3　逐轮叙事（含关键串口摘录）

### 轮 0（14:14–14:16:25）：窗口开始前板已在 BROM
- 14:14:30 上一会话里 hm2b-resume 的用户消息：“板子确实连着：COM7 + AiBurn 已连接、serialhub open=1。我授权按 AiBurn 安全流程使用真板。”（prev seq2813）
- 14:16:00 `flash-auto --reload-mode ini`（seq2885）：UIA reload 失败（历史列表无该镜像名），走 AiBurn.ini 直载 → 14:16:24/25 重启 AiBurn → **L1 14:16:25 启动即 `status true`**。14:16:39 脚本发 `aicupg` 得到 `RX EMPTY`（板已在 BROM）；14:17:41 脚本按日志基线判断 `未等到设备` exit 2（提示“可能是基线竞态，勿重跑”）。
- 14:17:47 `--check` 确认就绪；`upgcmd -l` 显示 **Boot stage Boot ROM (D21xB)**。→ 这是“窗口开始时 BROM 已存在”的依据，不占本窗口的按键次数（但有 1 次窗口前的人工/先前进入）。

### 轮 1（14:16:25–14:22:12）
- 14:17:53 `--recover --start` → UIA 点“开始” → 14:17:57 `Start burn online` → 14:17:58 `reconnected` / `Set upg work mode: 0` → **14:18:08 `Burn online successfully!` + `Reboot the device ...`** → 14:18:09 `No device available`。
- 串口（`live.log` 97633 起）：`[hub 14:18:22] serialhub start pid=3000`（burn 助手在“等待 11s”后重启 hub，故 tinySPL/Run APP 段没被抓到）→ `version` → `Welcome to ArtInChip Luban-Lite 1.2.2 [D21x Inside] / Built on Dec 24 2026 13:53:51`（97637–97639）→ `aic />`（97640）→ 应用日志。**14:18:22 已到 shell，≤14 s**。
- 14:19:52 `aic_native_dev_list` → `aic_native_dev_list: command not found.`（97833）→ 14:20:02 `reboot`（97836）。随后 97856 `tinySPL`、`Reset flag: 0x400` / `Watchdog-Reset, reason: Command-Reboot`、97866 `Run APP`、97875 `Welcome`；再往后 `WDT-HANG` 于 99230 触发（`trig:irq … uptime:8s tick:8659 wdt_left:16s`，起 99228 的 `wdt hang log start` 段），99280 结束；99524 又见 `aic />`，随后继续初始化（`tsync give up` 99700）→ 99702 起 `hal_spienc` 警告 → 99718 乱码。**串口最后字节 14:22:10**（14:21:27 时 status 为 bytes=126530/lastrx=14:21:22；14:28:29 为 bytes=126747/lastrx=14:22:10）。
- 14:20:02–14:22:10 之间**没有任何 `aicupg`**（hub 标记：14:20:02 `reboot` 后下一条是 14:53:08 `serialhub start`）。14:22:12 AiBurn：`WinEvent … ×2` → `There are "1" device available` → `Try to connect` → `Get device hd info success` → `status true`（L1 L133–141）。
- **判断**：串口停（14:22:10）后 2 s 设备出现，无任何软件命令 → 最可能是 ≈14:22:10 人工 K2+K1 进 BROM（BROM 串口静默）。**不可证明**；无按键日志。

### 轮 2（14:50:58–15:09:40）——含 14:56–15:06 并行段、15:00:40 唯一成功 aicupg
- 14:50:45 flash1 启动 → UIA reload 失败 → ini 直载 → 14:50:58 L2 启动：`status true`（BROM 自 14:22:12 一直保留）。14:51:12 flash1 `aicupg` → `RX EMPTY`；14:52:16 `未等到设备`。14:52:43 `Start burn online` → 14:52:44–45 re-enum → **14:52:55 `Burn online successfully!` + `Reboot the device ...` + `No device available`**。
- 14:53:08 hub（pid 5332）→ 14:53:09 `version` → `Welcome`（99722）+ `aic />`（99725）→ 14:53:53 `aic_native_dev_list`（99916）、14:54:03 `aic_native_dev_selftest`（99957）→ 14:54:43 `reboot`（100063）→ 100089 `tinySPL` → 100099 `Run APP` → 100108 `Welcome` → 101469 `WDT-HANG trig` → 101763 `aic />` → 101939 `aic_native_dev_list`（14:55:26）→ 101997 `version`（14:55:45）→ 101999 `Welcome` + 102002 `aic />`。**轮2 的 shell 曾可用**。
- **并行 hub 段（live 45842–47587，pid 22392→15660，14:56:12–15:17:44）**：主段 97633 在 14:55:45 后直接跳到 15:11:34，中间的 14:56–15:06 活动写到了文件前部的另一个 offset（见「证据边界」第 6 条）。该段：
  - 14:56:12 `serialhub start pid=22392`；14:56:14 `version` 无输出；14:58:47 `serialhub start pid=15660`；**14:58:49 `>>> aicupg`**（来源不在 lead transcript；无 `Enter upgrade mode`；随后 14:59:1x 起一次 `Reset flag: 0x1 / Power-On-Reset` 启动 → `tinySPL Built on Nov 2 2026 16:34:57` → 45879 `Welcome` / 45881 `Built on Nov 2 2026 16:35:49` → 旧 Nov 2 镜像）。
  - 15:00:17 `version` → `Welcome`（46330）+ `aic />`；**15:00:40 `>>> aicupg`** → `Restarting system ...` → 46364 `Enter upgrade mode by software` → 46367 `Pre-Boot Program … USB` → 46382 `tinySPL … Dec 17 2026 14:14:57` → 46395 `Init UPGMODE:` / 46407 `UPGMODE: Full disk upgrade` → 46459 `Going to reboot ...` → 46471 `tinySPL`（`Watchdog-Reset, reason: Command-Reboot`）→ 46490 `Welcome` / 46492 `Built on Dec 17 2026 14:34:01` → 46925 `[hub 15:03:20] >>> version` → 46927–46930 `Welcome … aic />` → 46932 `help`（15:04:18）→ 15:06:28 起一堆 `test_*` 命令。
  - **AiBurn L2 对这段的观测**：只有 15:03:56–58 的 `WinEvent … devnode changed`（×3、×9）→ `No device available`（L2 L133–157）。**15:00:40 进入 UPGMODE 时 L2 没记录连接事件**；整个 L2 生命周期（14:50:58–15:09 后）没有再 `status true`。15:03:20 之后 Dec 17 镜像已到 shell，15:03:56 的 devnode 变化与其 USB gadget 枚举时间重合（推断），但 AiBurn 判为无设备。
- 15:09:20 flash2 → 15:09:33 L3 启动（`Parse` 15:09:33）→ 15:09:39 串口 lastrx=15:09:39（bytes 137461）→ **15:09:40 L3 `There are "1" device available` / `status true`**（L3 L23–31）→ 15:09:47 flash2 `aicupg` `RX EMPTY`（此时已 BROM，无效）→ 15:10:49 `未等到设备`。
- **判断**：14:58:49 和 15:00:40 两次 `aicupg` 都不是 flash 脚本（脚本那几次全 `RX EMPTY`）；15:00:40 确实进了升级态但未让 AiBurn 连上、且很快 `Going to reboot` 回旧镜像。15:09:40 的连接与串口停止（15:09:39）对齐，且无软件命令 → R2 人工按键（推测）。
- 注：14:58:49 的 `aicupg` 与 15:00:40 的 `aicupg` 所在 hub 的发送者无法从现有 transcript 归属（lead 的 c67d 会话在 14:56–15:06 未发过 serial 命令；可能是另一终端/旧 hub 队列/人工操作）。**15:00:40 是否为“人工从 shell 发”** 依据只有 lead 陈述 + 该段无脚本来源；本文按 lead 口径记作人工。

### 轮 3（15:09:40–15:13:32）——15:13:18 power-cycle 与 15:13:32 连接
- 15:11:09 `Start burn online` → 15:11:10–11 re-enum → **15:11:21 `Burn online successfully!` + `Reboot the device ...`** → 15:11:22 `No device available`（L3 L134–138）。
- 15:11:34 hub（pid 22868）启动 → `version` 15:11:34/44/54、15:12:15 全部无应答（`status.txt`：bytes=0、lastrx=15:11:34，15:12:17；t3-native 15:12:28 消息）。**15:11:21→15:13:18 串口 0 字节**。
- 15:13:18.50 lead `--power-cycle`（seq1615；`relay.power-cycle:ok`，COM5 `A00100A1`→2000 ms→`A00101A2`）。→ 15:13:29 串口起（`lastrx=15:13:29`，bytes=53818；t3-native 15:14:38 起多次观察到 `bytes=53818 lastrx=15:13:29`）：
  - 102010 `Pre-Boot Program … SPINAND` → 102020 `tinySPL [Built on Dec 21 2026 18:41:03]` → 102021 `Reset flag: 0x1` → 102022 `Reset reason: Power-On-Reset` → 102030 `Run APP` → 102039 `Welcome … Built on Dec 24 2026 13:53:51` → 102058 `codec not registered!` → 102108 `[ND]nftl start:464,51` → 102170–171 `bad block page = 37504` / `[ND]bad block: 30` → 102172–102864 连续 693 条 `[W] hal_spienc_attach_bus()79 SPI controller 0 not enable spienc` 后骤停。**该段无 `aic />`**。
- AiBurn L3：15:13:31 `WinEvent` ×2 → 15:13:32 `There are "1" device available` → connect → `status true`（L3 L140–148）。
- 15:15:24 `version` 仅回显无应答、15:15:48 `aicupg` 无效果（板在 BROM；`--check`：connected、burnState success、`image-mismatch`）。
- **归纳**：15:13:32 之前的最后命令是 15:13:18 的 `--power-cycle`，**没有 `aicupg`**（首次 15:15:48）；不能用“aicupg 成功”解释。它与 15:32:30→15:32:37 同型（断电→启动→骤停→2–3 s 后 connected）。是“用户见启动卡住后按键”还是“断电后启动失败自动 BROM”，**证据不足以裁决**；归为待定（R3）。

### 轮 4（15:18:40–15:22:11）——15:20:46、15:21:11、15:22:11 三连
- 15:18:40 L4 启动（`status true`，板在 R3 的 BROM）；15:18:54 flash3 `aicupg` `RX EMPTY`，15:19:35 失败；15:19:49 `Start burn online` → 15:19:50–51 re-enum → **15:20:01 `Burn online successfully!` + `Reboot the device ...`** → 15:20:02 `No device available`（L4 L129–133）。
- 15:20:14 hub（pid 14340）重启 → 15:20:14/24/33 `version` 全无应答；15:20:48 的探测（约 15:20:51 读取）`tail -c 5000` 末行仍是 `[hub 15:20:33] >>> version`（seq1759）→ 即 15:20:14–15:20:51 无任何启动输出。**15:20:45** `WinEvent` ×2 → **15:20:46** `There are "1" device available` → connect → `status true`（L4 L135–143）→ **R4**。
- 15:21:11.84 lead `--power-cycle`（seq1773；board 原已 connected）→ **15:21:14** `WinEvent` → `No device available`（L4 L145–146）。→ 之后 `wc -l` 从 15:21:11 的 99029 增到 15:21:40 的 100706（+1677 行；seq1773 结果）；**这些 102873–104555 的日志全部属于这次断电上电启动**（不是 burn4 的 reboot，也不是按键）：
  - 102873 `Pre-Boot Program … SPINAND` → 102883 `tinySPL` → 102884 `Reset flag: 0x1` → 102885 `Reset reason: Power-On-Reset` → 102893 `Run APP` → 102902 `Welcome … Built on Dec 24 2026 13:53:51` → … → 104255 `panel-lvds … / backlight on` → 104258 `wdt hang log start` → **104260 `[WDT-HANG] trig:irq time:Thu Jan  1 08:00:07 1970 uptime:8s tick:8666 wdt_left:0s`** → 104261 `interrupted in 'main' … mepc:0x4018b222` → … → 104335 `[trap][selfcheck] …` → 104550 `###### InitHal begin` → 104551 `mpp_fb_ioctl …` → 104555 `###### InitHal InitGfxEngine `（**lastrx=15:21:27**；bytes=106449，此后 length 不再变）。**该段无 `aic />`**。
- 15:21:27→15:22:11：串口无新字节；15:22:10 左右无任何命令（下一条 hub 标记是 15:27:34）。**15:22:11** `WinEvent` ×2 → `There are "1" device available` → connect → `status true`（L4 L148–156）→ **R5**。**44 s 的静默 + 设备出现，最可能是 ≈15:22:10 的第二次 K2+K1。**
- 15:27:34 `aicupg`（板在 BROM → 无效果）；15:27:40 flash4；15:28:01 L5 重启（`status true`）；15:28:14 flash4 `aicupg` `RX EMPTY`；15:28:59 开始 burn5。
- **“15:20:?? 的启动是谁造成的”**：15:20:14–15:20:48 无串口输出，所以 15:20:46 的连接不可能是“启动输出后连接”；102873 起的启动是 15:21:11 断电后的新启动，时间上在 15:20:46 之后。15:20:46 只能是 BROM 静默进入（最可能按键）。**15:21:14 lost = 15:21:11 power-cycle 切断 BROM，不是板子自己掉线。**

### 轮 5（15:28:01–15:32:37，补充轮）——15:32:30 power-cycle
- 15:28:59 `Start burn online` → 15:29:00–01 re-enum → **15:29:11 `Burn online successfully!` + `Reboot the device ...` + `No device available`**（L5 L127–131）。
- 15:29:25 hub（pid 24884）→ 15:29:25/35/44 `version` 无应答（bytes=0，lastrx=15:29:25；`status.txt` 15:30–15:32 多份）。15:29:11→15:32:35 串口 0 字节。
- **15:32:30 lead `--power-cycle`**（seq1981：`before=100713`，`15:32:30`，`after=100762`）→ **15:32:35** 的 1668 字节即该次 POR 启动的输出：104563 `Pre-Boot Program … SPINAND` → 104573 `tinySPL` → 104574 `Reset flag: 0x1` → 104575 `Reset reason: Power-On-Reset` → 104583 `Run APP` → 104592 `Welcome … Built on Dec 24 2026 13:53:51` → … → 104611 `codec not registered!` → 104612 空白；`lastrx=15:32:35`, `bytes=1668`。
- **15:32:36** `WinEvent` ×2 → **15:32:37** `There are "1" device available` → connect → `status true`（L5 L133–141）→ **R6**。15:37:33 `--check`：device true / connected / burn success；15:37 `upgcmd -l`：Boot stage **Boot ROM (D21xB)**。15:38:32 `version` / 15:38:35 `aicupg` 仅回显（BROM 不响应），仍 connected。
- **更正/注意**：brief 说“15:27:34 之后没有软件命令可导致 15:32:37 的连接” —— 串口/转义层面成立（15:27:34 aicupg 在 BROM 无效），但 **15:32:30 有一次 lead 的 `--power-cycle`**（seq1981），15:32:35 的 1668 B 启动就是它的结果。故 **15:32:37 不能记作“无任何外部触发”的人工按键**；与 15:13:32 同属“断电后启动骤停 → 2 s 后 BROM”的待定类（R6）。

## 4　人工介入轮次统计

**重入 BROM 事件（`There are "1" device available` → `status true`）**

| 编号 | 时刻 | AiBurn 进程 | 怎么来的 | 与串口停止的间隔 | 置信度 |
|---|---|---|---|---|---|
| R0 | ≤14:16:25（14:14 已确认） | L1 | 窗口前已进 BROM（14:17:47 `upgcmd -l` = Boot ROM） | — | 窗口前，不计 |
| R1 | 14:22:12 | L1 | 无任何命令 → 人工 K2+K1（≈14:22:10） | 14:22:10 → +2 s | 高（排除法） |
| R2 | 15:09:40 | L3（15:09:33 重启） | 无命令 → 人工 K2+K1（≈15:09:39） | 15:09:39 → +1 s | 高（排除法） |
| R3 | 15:13:32 | L3 | 15:13:18 `--power-cycle` → 启动 → 15:13:29 停 → +3 s BROM | 15:13:29 → +3 s | 中：按键 or 断电后自动 BROM，未定 |
| R4 | 15:20:46 | L4 | 无命令、无串口输出 → 人工 K2+K1（≈15:20:45） | （无输出） | 中高（排除法） |
| R5 | 15:22:11 | L4 | 15:21:11 power-cycle 后启动 15:21:27 停，44 s 静默后重连 → 人工 K2+K1（≈15:22:10） | 15:21:27 → +44 s | 中高（排除法） |
| R6 | 15:32:37 | L5 | 15:32:30 `--power-cycle` → 启动 → 15:32:35 停 → +2 s BROM | 15:32:35 → +2 s | 中：按键 or 断电后自动 BROM，未定 |

**计数**（窗口 14:16:25–15:32:37 = 76m12s ≈ 1.27 h）：
- 观察到的 burn 后重连 R1–R6 = **6 次**；其中**无软件/电源前因的明确人工 = R1、R2、R4、R5 共 4 次**（约 **3.4 次/小时**，按 14:22:12→15:32:37 的 70.4 min 计）。
- 若把 R3、R6 也计为人工（lead 的口径）：**6 次 / 70.4 min = 5.1 次/小时**。
- 含窗口前 R0：7 次 / 约 1.28 h ≈ **5.5 次/小时**。
- 按轮次：**5/5 个 burn 轮次**在 burn 成功后都需要至少 1 次新的 BROM 进入；**0/5** 由 AiBurn 自动连回；**0/5** 由自动 `aicupg` 成功带回。轮4 还额外被 `--power-cycle` 打断一次（15:21:14 lost → 15:22:11 再入）。
- 设备缺席时长（`No device available` → 下次 `device available`）：14:18:09→14:22:12 **4m03s**；14:52:55→15:09:40 **16m45s**；15:11:22→15:13:32 **2m10s**；15:20:02→15:20:46 **44 s**；15:21:14→15:22:11 **57 s**；15:29:11→15:32:37 **3m26s**。
- 串口 `lastrx` → device available：14:22:10→14:22:12（2 s）；15:09:39→15:09:40（1 s）；15:13:29→15:13:32（3 s）；15:20:46 无串口输出；15:21:27→15:22:11（44 s）；15:32:35→15:32:37（2 s）。
- `aicupg` 成功次数（烧录后自动需求场景）：**0/5**（轮1–轮5 每次 burn 后都没有成功的 shell aicupg 把 BROM 带回）；整场唯一成功的是 15:00:40 人工从 shell 发的（且未让 AiBurn 重连）。
- 脚本 `aicupg`：flash1 14:51:12、flash2 15:09:47、flash3 15:18:54、flash4 15:28:14 共 **4 次，全部 `RX EMPTY`**；另有 15:15:48、15:27:34、15:38:35 三次在 BROM 态发（**无效**）。成功 0。

**Lead 的关键动作时间线（transcript）**：`--power-cycle` ×3：15:13:18.5（seq1615）、15:21:11.8（seq1773）、**15:32:30（seq1981）**；`serial send aicupg`：15:15:48（seq1699）、15:27:34（seq1973 内 `serial send aicupg`）、15:38:35（seq2009）；AiBurn 进程启动：14:16:24、14:50:58、15:09:33、15:18:40、15:28:00/01；flash 脚本：14:50:45、15:09:20、15:18:24、15:27:40。

## 5　证据边界与未决点

1. **按键无日志**：板子/USB 侧没有任何按键事件记录；所有“人工 K2+K1”都是排除法：该窗口无 `aicupg`/`reboot`/`--power-cycle`，设备在串口停止后 1–3 s（或 44 s 静默后）出现。**不能 100% 证明是手指按键**；理论上还存在“板端自动回 BROM”这种未证实机制（见 2）。
2. **自动 BROM 可能性**：`AIBURN-RECOVERY.md` 里写“坏镜像回 BROM 会自动枚举”，但本次日志没有找到明确证据。**反而**：15:21:11 `--power-cycle` 后启动到 `WDT-HANG`/`InitGfxEngine`（15:21:27）→ 44 s 无输出、无 device，直到 15:22:11 才连上（如果断电→自动 BROM，应更早）。因此我们把 R3/R6 列为“待定”而非自动。**15:13:32 与 15:32:37 都是紧跟 `--power-cycle` 的，不能照搬“纯按键”**。
3. **15:13:32 / 15:32:37 的归因**：见「逐轮叙事」轮3、轮5 与「人工介入轮次统计」。若需定性：需要 USB 抓包（区分 BROM VID/PID 与 OS gadget）或按键可观测（GPIO/录像）；现有日志只能证明“没有 aicupg、没有其他软件命令”，**不能证明没有电源事件**（15:13:18、15:32:30 各一次）。
4. **15:20:46** 是唯一“无串口输出/无命令/无电源事件”的 burn 后连接：最可能是 ≈15:20:45 的人工按键；但因 15:20:02–15:20:14 的 hub 空窗，不能完全排除 burn 回弹/其它硬件事件。**它是“最纯粹”的一次人工回连证据。**
5. **镜像版本疑点（属根因线，不下定论）**：burn2/4/5 后串口 `Welcome … Built on Dec 24 2026 13:53:51` 与 burn 前相同；AiBurn 解析的 `image.target.os` 大小却在变（9,281,776 → 9,297,920 → 9,297,920），t3-native 也指出“burn 后跑的还是旧 app（`old13`=1）”。若属实，则轮3/4/5 的启动段可能跑的是旧 app；本文只按“串口可见行为”描述，不据此判定 H-06/新镜像本身是否 hang。
6. **live.log 是并发多写手 + 追加旧段**（必须按 `[hub]` 时间戳筛，不能按文件顺序）：
   - `serialhub.ps1` 以 `FileMode.Append` 打开，每个实例**只在打开时**定位到 EOF；并发实例（pid 3000→5332→22868→14340→24884 的“主线”）与（pid 22392→15660 的“副线”）会把同一文件写成两个 offset 段：
     - **主线 97633–104612**：14:18:22 → 15:32:35（主证据）。
     - **副线 45842–47587**：14:56:12 → 15:17:44（含 14:58:49 / 15:00:40 两次 `aicupg`、Nov 2 与 Dec 17 镜像启动、15:06–15:17 的 `test_*` 命令）。
   - **97632 之前**是旧日期/旧 hub 的内容（11:00–21:21，含 13:53、14:02–14:03 等），与本窗口无关；不能把 45842 之前的 14:02 之类当成当天下午。
   - 14:58:49 的 `aicupg` 发送者不明（不在 c67d/prev transcript 的 serial 命令里；可能另一个终端或队列遗留）；15:06–15:17 的 `test_*` 命令也不在 lead transcript 里 —— 该副线另有驱动者（未查明）。
   - 行号：见文首（Windows vs WSL 差 ~3,850）。文件仍在写（15:38+ 追加），既有行号不变；若进一步发生多 hub 重开/轮转，可能改变。
7. **时间精度**：串口正文无时间戳，只有 hub 注入的 `[hub HH:MM:SS]`；`lastrx` 是整秒；因此启动段只能定到“hub 标记之间/秒级”。AiBurn 日志为秒级（re-enum 有毫秒 QTime）；transcript 为 epoch ms，已转 Asia/Shanghai。`--power-cycle` 的“断电→上电”约 2 s cooling + 继电器耗时，实际恢复时刻只能估（15:21:11 → 约 15:21:17–19 上电）。
8. **未取到的证据**：USB 抓包/设备 VID/PID（15:13:32、15:20:46、15:32:37 的枚举细节）；按键 GPIO；15:20:02–15:20:14 hub 停窗内的串口；15:37 `upgcmd -l` 的原始输出（来自 lead 消息，我未复跑）；15:00:40 `aicupg` 的终端归属（只有 lead 口径“人工从 shell 发”）。
9. **会话边界**：brief 的 `sess-c67d.jsonl` 从 14:25:54 起（前 14:16–14:24 属上一会话 `session-ec252521…`，本文用其解压副本补全）；`sess-c67d-2/3` 是同一 lead 会话的续写（到 15:40）。本文件只读所有来源，未触碰板子/继电器/AiBurn/串口，未 commit。
