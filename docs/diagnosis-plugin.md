# DSH 插件烧录 / 无人值守链路诊断（plugin / workflow / docs）

- 日期：2026-12-24（UTC+8）。基线：`ddceb7c` + 审查时工作区；**未改动任何现有文件**。
- 审查对象：`aiburn.mjs` sha256 `3a600e61…`（与 WSL 安装副本一致）、`d211-flash-auto.sh` sha256 `72ae784f…`（与 WSL 副本一致）、`aiburn-uia.ps1` sha256 `fe42c51f…`；run `R20261224T045538Z-ac2000`。
- 方法：只读代码/日志/会话记录；仅执行过一次严格只读 `aiburn.mjs --check`（15:37:54）。**未执行**烧录、复位、断电、串口发送、AiBurn 启停。
- 硬件/镜像自身“烧后不走到 shell”的根因由 fw-boot-analyst 出结论；本文只归因插件/工作流/文档层。文内 `WSL:` 前缀指 `/root/work/d21x-clean-test` 下文件，`transcript` 指 `C:\Users\wuheng\AppData\Local\Temp\sess-c67d.jsonl`（行号=该 JSONL 的 1-based 行号）。

## 结论摘要

1. **直接诱因（本轮真实发生，四次全中）**：`--reload-mode uia` 在这个台架上必然失败。`C:\Users\wuheng\Desktop\Daily\tools\aiburn\img_history.txt:1` 只有 2026-11-16 的一条旧镜像 `C:/Users/Public/rtos-base_11-16_1547.img`（62 B，mtime 2026-11-16 18:42:49）；`aiburn-uia.ps1:104-117` 按完整路径匹配历史 ListItem，查不到就 `RELOAD FAIL`。`d211-flash-auto.sh:483-487` 随即自动回退 `ini_direct_load`（`:441-468`）→ `restart_aiburn.ps1:15-24` 强杀并重开 AiBurn。**“用 uia 避免重启”的预期从未成立；每次换镜像都重启。**
2. **exit 2 是假阴性，旧基线竞态仍在**：`restart_aiburn.ps1:16,24` 固定 `Start-Sleep 3` + `WaitSeconds=12`，脚本重新拿到控制权时 AiBurn 已 Parse 并 `status true`；`d211-flash-auto.sh:510` 此时把 `BASE_LINE` 设为当前行数，连接等待只扫 `BASE_LINE+1..`（`:544-559`）。三次 `status true` 分别 14:50:58 / 15:09:40 / 15:18:40，全在基线之前 → 空等 60/60/40 s → exit 2。`--skip-reload`（`:492`）也修不了“已连接实例”。
3. **恢复/探测设计把“已写出”当“已执行”，且窗口过短**：`aiburn.mjs` 的 `--recover/--reenter-brom` 只发一次 `aicupg` 并等 60s（`WAIT_DEFAULTS` `:38`；`attemptReconnect` `:1672-1720`），不读 `aic />`、不判断 shell 就绪、默认无重试（只有 `--allow-power-cycle` 内才重发，`:1692-1715`）；`sendAicupg` 把 `TX SENT / RX EMPTY` 当成功（`:1434-1449`）。烧后探测 = 11 s + 3×8 s（`:1626-1627`、`:2132-2133`），短于文档自己写的“起 55 s”（`d21x-boot-diagnose/SKILL.md:14`），更覆盖不了本轮 burn2/4/5 根本没到 shell 的情况。
4. **`--check` 不识别“串口静默 / 没有 shell”**：它只读 status，从不读 `live.log` 内容（`inspectState` `:938-1158`；唯一读 `live.log` 的是烧后探测 `:1623-1636`）。lead 15:31:19 只读观察 = `disconnected` + serialhub alive/open 但 `bytes=0` + upgcmd 无设备 → `recommendedCommand=--recover --start`（`classifyState` `:1248-1255`）；照做就是单发 `aicupg` → 等 60 s → 打印 K2+K1。
5. **没有自持闭环**：`--start-burn` 成功后只做一次探测（`:2132-2161`），不自动重进 BROM；再次烧必须另起 `--reenter-brom`/`--recover`（拒绝重复开始 `:1304-1310`；提示 `:1216-1223`），而这条路又依赖 shell。会话中 4 次 flash 均需另起 `--start-burn`；**0 次** `--recover/--reenter-brom`；复位靠 2 次 `--power-cycle` + 1 次手工 `serial send aicupg` 顶替（transcript L1617, L1701, L1775）。
6. **文档/门禁把“最后手段”常态化，并自相矛盾**：K2/iBOOT/按键关键词在 SKILL/REF/守卫/helper/runbook 命中 60+ 处（见 §D）；`d21x-image-burn/SKILL.md:104-106` 直接要求 exit 2 “须用户按键，**停止并升级**知会用户”。`board-flash-gate` 的 A 级来自 12-22 的 baseline 镜像且 FORCE 未测，本轮 `flash-gate.json` 仍 `reused_from_run_id`；文档一边说 FORCE 是“开发默认”，一边当前镜像 `strings AIBURNFORCE=0`、`.config`/defconfig 无该符号。
7. **guard 不是可靠防线**：默认 `RELOAD_MODE=ini` 仍在（`d211-flash-auto.sh:108`）；10 分钟预算在当前命令形态下不生效——用 HEAD 的 `analyzeAiBurnRestartCommands` 回放 transcript 原命令得到 `restartCount=0`（命令藏在 PowerShell here-string → 写 w1.sh → wsl 执行）；#1737（15:18:23）距 #1553（15:09:19）仅 9m04s 仍照跑，无任何 `DRVPORT_AIBURN_RESTART_SPAM` 记录。

### 时间线（2026-12-24，UTC+8）

| 时刻 | 事件 | 证据 |
|---|---|---|
| 14:50:43 | 第 1 次 `uia`（`--brom-wait` 默认 60）| transcript L944 |
| 14:50:58 | 新 AiBurn pid 3020：Parse + Try to connect + `status true` | `AiBurn_log_2026-12-24_145058.log:6,23,26` |
| 14:51:10 | 脚本拿到重启结果并设 `BASE_LINE`（已含连接行）| `WSL:logs/review-backup/h06/flash1.log:15`；`d211-flash-auto.sh:510` |
| 14:51:15–14:52:16 | 只扫新行 → `未等到设备`，exit 2 | `flash1.log:24-25`；transcript L948 `FLASH_EXIT=2` |
| 14:52:24–14:52:36 | `--check` 显示 `deviceConnected=true`（补 `--image` 后 `ready`）| transcript L956/L959、L963/L966 |
| 14:52:40–14:53:11 | 另起 `--start-burn`：Start 14:52:43 → success 14:52:55 → 探测通过 | transcript L970/L973；145058.log:27,127；`burn1.log:13` |
| 15:09:19→15:10:49 | 第 2 次 `uia` 同型：Parse 15:09:33、true 15:09:40、exit 2 | `flash2.log:11-25`；150933.log:6,26,31 |
| 15:11:07–15:12:03 | `--start-burn`：success 15:11:21；探测 15:11:34/44/54 全空 | transcript L1577/L1581；`burn2.log:8,13-15` |
| 15:13:18–15:13:37 | `--power-cycle`；live.log 才出现 Pre-Boot / Welcome | transcript L1617/L1620；`live.log:98174,98202` |
| 15:18:23→15:19:35 | 第 3 次 `uia`（`--brom-wait 40`）同型 exit 2 | `flash3.log:11-25`；151840.log:6,23,26 |
| 15:19:47–15:20:43 | `--start-burn`：success 15:20:01；探测 15:20:14/24/33 全空 | transcript L1754/L1757；`burn4.log:8,13-15` |
| 15:27:40→15:29:11 | 第 4 次 `uia` exit 2；`--start-burn` success 15:29:11；探测 15:29:25/35/44 全空 | `flash4.log:11-25`；152801.log:6,23,26,127；`burn5.log:13-15` |

> 15:37:54 只读 `--check` 快照：`status=target-mismatch`、`deviceConnected=true`、`burnState=success`、serialhub alive/open（bytes=1668）、upgcmd 见 `Boot ROM (D21xB)`；target sha `335da2a8…`（build-evidence）≠ parsed sha `9d8aeebb…`（15:28:01）。状态仍在流动，仅作快照。

## 代码级根因

### A. `--reload-mode uia` 为什么必失败、为何每次都变成 ini 重启

1. **历史列表是陈旧的**：`img_history.txt:1` 只有 `C:/Users/Public/rtos-base_11-16_1547.img, 2026-11-16_17:29:04`。本轮镜像名 `d21x_d211db_v3_nand_page_2k_block_128k_v1.0.0.img` 从未写入；文件 mtime 停留在 2026-11-16 18:42:49。
2. **UIA 匹配规则**：`aiburn-uia.ps1:104-117` 在 `ImgHistoryDialog` 的所有 ListItem 中找 `Current.Name -eq $Name`（完整路径）或 tail-anchored 正则；都没有就 `Write-Output "RELOAD FAIL: no exact-path item matches ..."` + exit 1。`d211-flash-auto.sh:483` 传的是 `-Name "C:\Users\Public\$IMG_NAME"`（反斜杠，完整文件名），与历史文件里的正斜杠 `C:/...` 格式也不一致（若 ListItem.Name 直接取自历史文件，则即使有同名条目也会失配；此点未经 UIA 树实测）。
3. **失败后必回退 ini**：`d211-flash-auto.sh:483-487` 只要输出不是 `*RELOAD OK*` 就 `ini_direct_load "$out"`；`:441-468` 里 `sed image_path`（`:459`）→ `ps_run restart_aiburn.ps1`（`:461`）→ `restart_aiburn.ps1:15` `Stop-Process -Force`、`:16` sleep 3、`:24` sleep 12 → 新 AiBurn 日志、`BASE_LINE=0`（`:467`）。
4. **日志文案掩盖真实原因**：`:444-447` 对任何含 `RELOAD FAIL` 的输出一律打印“历史列表无 `<IMG_BASE>` 条目——冷启动，AiBurn 未烧过该镜像名”，而 burn1 14:52 已烧过同一镜像名；flash2（15:09:23）仍报同一句。真实原因（无 exact-path 匹配 / 历史文件陈旧）被吞掉。`SKILL.md:176` 的“界面历史列表只收录烧过一次的镜像”也被本轮证伪：烧过两次仍不在列表。
5. **证据**：`flash1.log:11-15`、`flash2.log:11-15`、`flash3.log:11-15`、`flash4.log:11-15`（UIA 重载失败 → 自动转 ini → 改动 ini → 重启 AiBurn，pid/开始时间 14:50:58 / 15:09:33 / 15:18:40 / 15:28:00）；AiBurn 新日志对应 `145058:6` / `150933:6` / `151840:6` / `152801:6` 的 Parse。注意 `SKILL.md:190`、`operations.md:50-51` 本就写了“只有复用界面已加载状态才用 uia”，但会话在明知会失败的情况下仍连续选它（transcript L1736 的 reasoning：“it will fail UIA, fallback ini restart”）。

### B. `d211-flash-auto.sh` 的 exit 2 假阴性：旧基线竞态仍在

- 代码路径：`:497-510` 等 Parse → 找到后 `BASE_LINE=$(wc -l < "$LOG")`（`:510`）；`:544-559` 的循环用 `sed -n "$((BASE_LINE+1)),${CUR}p"`（`:547`）只扫**基线之后**的新行，只认 `Try to connect the ArtInChip device`（`:548`）或 `There are "1" device available`（`:552`），不认 `The status of device: true`；超时 `:559` exit 2。
- 为什么必漏：`restart_aiburn.ps1` 返回前已等 3+12 s；AiBurn 在启动后 ≤1 s 就写出 Parse/连接；这 15 s 内脚本没有任何提示，回来时连接行早已在日志里，随即被 `:510` 计入基线。
- 逐轮核对（连接行 vs 基线时刻）：
  - flash1：连接 14:50:58（145058:23-26）< 基线 14:51:10；之后日志到 15:03:58 再无新的 `Try to connect`（145058:138/157 只有 `No device available`）；脚本 14:51:15–14:52:16 空等 → exit 2（flash1:24-25）。但 `--check` 14:52:24 立刻看到 `deviceConnected=true`（transcript L956/L959）。
  - flash2：连接 15:09:40（150933:26-31）< 基线 15:09:45；空等 15:09:50–15:10:49（flash2:24-25）。
  - flash3：连接 15:18:40（151840:23-26）< 基线 15:18:52；空等 15:18:57–15:19:35（flash3:24-25）。
  - flash4：连接 15:28:01（152801:23-26）< 基线 15:28:12；空等 15:28:18–15:28:48（flash4:24-25）。
- 次要问题：即使没有基线竞态，`aicupg` 在板子不在 shell（或已在 BROM/已连接）时不会产生新连接行；`:548/:552` 也只认“新连接”这两种行。`--skip-reload`（`:470-479,492`）只跳过换镜像，`BASE_LINE` 仍取当前行（`:510`），对已连接实例一样会空等——runbook 自己承认（`DSH-FULL-TEST-RUNBOOK.md:140`）。
- 后果：每次 flash 都“红”（exit 2），必须另起恢复序列：`--check` →（补 `--image`）→ `--start-burn`。会话里耗时：14:52:16 exit → 14:52:40 start-burn（24 s）；15:10:50 exit → 15:11:07 start-burn（17 s）；15:19:36 exit → 15:19:47（11 s）。这是每轮都要人盯、人接手的直接来源。

### C. `aiburn.mjs` 的 `--recover/--reenter-brom`：单发 + 60 s + 无 shell 就绪判定；探测窗口过短

- `WAIT_DEFAULTS`（`:38`）：`recover: 60, startBurn: 600, reenterBrom: 60, postBurnMs: 11000`。
- **`sendAicupg` 的“成功”只表示字节写出**（`:1422-1452`）：`:1432` 调 `d211-uart.ps1 -Action send -WaitSec 3`；`:1434` 只匹配 `TX SENT: aicupg`；`:1439` `sent = r.ok && txSent && !openFail && !ioError`；`:1441` `ok: sent`；`:1449` 把 `RX EMPTY` 注释成“若在 shell 中属正常”。对照 `d211-uart.ps1:66-74`（`$port.Write` 后立即打印 `TX SENT`）与 `:110-114`（仅统计收到字节数）：TX SENT 只能证明主机串口写成功，不能证明 shell 执行了 `aicupg`。`operations.md:206-215` 自己就记录过“WDT 未生效时 `TX SENT: aicupg RX EMPTY`、30 s 超时、板子继续跑系统”的反例。
- **`attemptReconnect` 只有一次机会**（`:1672-1720`）：`:1675` 停 hub → `:1677` 取基线 → `:1678` 单次 `sendAicupg` → `:1681-1687` `waitForConnect(... waitSec*1000)`（默认 60 s）。全程没有读 `live.log` 的 `aic />`、没有确认 shell 活着、没有“等启动完再发”。**唯一的第二次发送在 `if (!result.connected && allowPowerCycle)` 里**（`:1692`）：电源循环 → 等（`:1698`）→ 还不行才 `sendAicupg` 重发（`:1705`）→ 再等（`:1709`）。不带 `--allow-power-cycle` 就一次定生死。
- **失败即引导人工按键**：`:1961-1968`（recover）、`:2243-2249`（reenter）在 `recon.connected === false` 时 `buildManualHint`（`:1488-1505`）→ `nextSteps: ['人工：' + manualHint.text, ...]`，message 写“请按最后手段人工按键进入 BROM”。`classifyState` 的 disconnected 推荐 hint（`:1254`）也直接写了“仍不行再人工按 K2(iBOOT)→K1(RESET)”。
- **烧后探测窗口**（`:1580-1667`）：`runStartBurn` 成功后 `d.sleep(postBurnWaitMs)` = 11 s（`:2132-2133`）→ `restartSerialAndProbe` 停/启 serialhub（`:1595-1619`）→ 立刻 `serial send version`（`:1630`），`attempts=3`（`:1626`）、`windowMs=8000`（`:1627`）、间隔 1.5 s（`:1659`）→ 无应答即 `shell-no-response`（`:1662-1666`）。总时长约 11 + 3×8 + 2×1.5 ≈ 38 s。文档写的典型启动是“起 55 s”（`d21x-boot-diagnose/SKILL.md:14`），本会话 burn2 从 15:11:21 到断电前也没有 shell。
- **日志时序**：
  - burn1（成功样例）：success 14:52:55（145058:127）→ hub 14:53:08 opened（live.log:96019）→ `version` 14:53:09（96020）→ 回复 Welcome/Built on/`aic />`（96022-96025）→ burn1.log:13 通过。
  - burn2：success 15:11:21（150933:134）→ 15:11:34 hub start，helper 三次 `version` 15:11:34/44/54（live.log:98167-98171）全无回显（15:12:15 那次是 agent 手工 `serial send version`，transcript L1586，不是 helper）→ 15:13:19 断电重上后才出现 Pre-Boot（98174）/Welcome（98202）/Built on（98204）；此后 live.log 到末尾**再无 `aic />`**，15:15:24 的 `version`、15:15:48 的 `aicupg` 也无人应答（99023-99024）。
  - burn4：success 15:20:01 → 探测 15:20:14/24/33（99027-99029）全空；boot 输出 99040/99059/99061；无 `aic />`。
  - burn5：success 15:29:11 → 探测 15:29:25/35/44（100711-100713）全空；boot 输出 100724/100743/100745；无 `aic />`。
  - 即：burn2/4/5 的探测失败**并不能只归因于窗口短**——镜像本身没走到 shell（fw 侧根因）；但 38 s 窗口 < 文档 55 s 启动是独立缺陷：即使镜像能起，慢启动也会被误报。
- **`--check` 盲区**：`inspectState` 只从 `status.txt`/`hub.pid` 算 `serialhub`（`:862-900` 区域），不读 `live.log` 的 `aic />`、bytes 趋势或启动阶段。它把“serialhub 活着但串口静默（bytes=0，无 shell）”与“串口正常、板子在 shell 等 `aicupg`”归为同一个 `disconnected`，推荐同一个 `--recover --start`。本轮 15:31:19 的 lead 观察正是前者；照推荐执行 = 单发 aicupg（`live.log` 只多一行 `[hub …] >>> aicupg`）→ 60 s → “设备仍未连接 → 人工 K2+K1”。

### D. 缺少 burn → verify → burn 的自持闭环；人工按键提示分布

- **无自动重进 BROM**：`runStartBurn` 在 `:2132-2161` 只做“等 11 s → 恢复 hub → 探测”；没有调用 `attemptReconnect`/`runReenterBrom`。下一轮被 `decideStart` 的 already-succeeded 分支拒绝（`:1304-1310`，“如需重烧先 --reenter-brom 再 --start-burn”；同文 `:1222`、`:2031`）。要重烧只能另行 `--reenter-brom`（`:2167-2250`）或 `--recover`（`:1850-2011`），两者都走同一条单发 `aicupg`（§C）。即使 `--reenter-brom` 成功返回，也要再跑一次 `--start-burn`——至少两次人工/代理命令，中间没有自动编排。
- **会话实际编排**：4 次 flash 全部 exit 2 → 4 次另起 `--start-burn`；**没有一次** `--recover`/`--reenter-brom`；burn2/4/5 探测失败后分别靠 `--power-cycle`（15:13:18、15:21:11）、手工 `serial send aicupg`（15:15:48）继续。也就是说“重进 BROM”不是闭环的一环，而是散落在代理临时命令里。
- **人工按键提示分布**（按 `K2|iBOOT|人工按键|人工进 BROM|按K1|长按|按住 K2|短按 K1|按键` 命中数；含“零按键”等否定用法）：
  - `assets/drvport/skills/d21x-image-burn/SKILL.md` **9**：`:104-106`“退出码 2，或 `--no-serial`：流水线打印人工进 BROM 指引（按住 K2…→点按 K1…→松开 K2）后继续等连接；**须用户按键，停止并升级知会用户**”；`:202`“只能人工 K2→K1→K2”；`:51-61`“不需要 K2+K1”。
  - `assets/drvport/skills/d21x-image-burn/references/operations.md` **10**：`:130-138`（四条路，人工按 K2+K1 排第 2；自动轮询“不稳定”）；`:280`、`:288`、`:292`、`:336`、`:366`。
  - `assets/drvport/skills/board-flash-gate/SKILL.md` **10**：`:41`（按键探测：让用户按一次）、`:52`（人工按键=兜底）、`:85-94`（“什么时候仍必须人工按键”；“想彻底消除：再给 PA0↔GND 接一路继电器”）。
  - `assets/drvport/skills/d21x-image-build/SKILL.md` **4**：`:79`“开发阶段必须打开强制升级，否则每次烧录都要人手卡时序按 K2+K1”；`:166-168`。
  - `assets/drvport/skills/d21x-boot-diagnose/SKILL.md` **7**：`:57`、`:69-70`、`:75-82`（“只能 K2→K1→K2”）。
  - `assets/drvport/skills/d21x-flash/SKILL.md` **5**（旧副本，内容同源）。
  - `assets/driver-batch/aiburn.mjs` **6**：`:1254`、`:1490-1492`（buildManualHint）、`:1965`、`:2246`。
  - `assets/drvport/skills/d21x-image-burn/scripts/d211-flash-auto.sh` **6**：`:527-531`（`NO_SERIAL=1` 时打印 K2+K1；串口发送失败在 `:522` 也会置 `NO_SERIAL=1`）、`:628`（exit 4“按 K1 复位”）；`:3/:7/:9` 自称“免按键…唯一人工介入”。
  - `docs/AIBURN-RECOVERY.md` **6**：`:149`、`:154`（“人工提示（K2+iBOOT+K1 RESET）…exit 2”）、`:182`、`:185`；`docs/DSH-FULL-TEST-RUNBOOK.md` **3**：`:154`、`:212`；`README.md:398`；`assets/agents/drvport-architect.md:40`。
  - 守卫/注入提示：`src/wsl/tools.ts:166,171`（“仍无法连接时按提示人工 iBOOT+RESET”）；`src/drvport/anti-fraud.ts:370,421`（“只能人工 iBOOT+RESET”）；`src/drvport/hooks.ts:773`（“需物理按键进入 BROM…必须立即执行 `hm2b pause --wait-for-user`”）。
  - 本轮 transcript 中**没有** assistant 明确让用户按 K2/K1 的消息（仅 2 条 t3-native 消息提及）；也就是说：文档/守卫/helper 把人工按键写成了标准出口，而 15:31 的 `--check` 状态正会把代理带到那一步。
- **门禁失真（D 的“A 级”部分）**：`WSL:logs/flash-gate-2026-12-22.md:7-8` 的 A 级只覆盖 12-22 的 baseline 镜像 `d21x_demo88…img` sha `d4a1123e…`；`FORCE_UPGRADE` 明确“本轮未测试”（`:25`）；门禁的成功路径是固件 `aicupg`（`flash-gate.json:86`）。本轮 `.drvport/evidence/flash-gate.json` 的 `recorded_at` 仍是 `2026-12-22T12:30:01Z`（`:7`），`level: A`（`:23`），rounds 仍是 baseline（`:27-28,42-43`），且 `reused_from_run_id: R20261222T121645Z-4092ef`（`:99`）。本轮镜像 sha 从 `b0f66a26…`→`d2c745f9…`→`515204ac…`→`9d8aeebb…` 连续变化，门禁与当前镜像/boot 行为无关。`board-flash-gate/SKILL.md:96-100` 要求“完整环连续两轮成功”+“已知必须人工场景列清”，本轮没有针对新镜像重跑。
- **FORCE 文档冲突**：`d21x-image-burn/SKILL.md:51-61` 称“开发板默认编了 `CONFIG_AICUPG_FORCE_UPGRADE_SUPPORT=y`…不需要 K2+K1”；`d21x-image-build/SKILL.md:79-84` 却写“必须打开…（默认 n）”，要手工 `echo … >> bootloader_defconfig`；`d21x-boot-diagnose/SKILL.md:75` 又称“开发默认”；`operations.md:238` 的成功参数表写“强制升级 **不勾**”（与 `:131`、`:172` 的零按键组合要求勾选互斥）；`board-flash-gate/SKILL.md:65-78` 要求 `strings <img> | grep -c AIBURNFORCE ≥ 1`。审查时当前 `luban-lite` 树：`.config` 与 `target/configs/*d211*` 均无 `CONFIG_AICUPG_FORCE_UPGRADE_SUPPORT`；当前镜像 `strings -a …img | grep -c AIBURNFORCE` = **0**（sha `9d8aeebb…`，15:27:18）。即“FORCE 默认/零按键”前提不成立（fw 侧另有系统证据）；A 级不能外推到本轮镜像。

### E. 旧操作规约与 PR#9 新协议互相打架（会促使代理再次杀 AiBurn）

- `operations.md:242-248`“四个必要条件”第 1/4 条：“**AiBurn 是刚重启的进程**”“一次失败后必须重置两侧状态：设备重新进 BROM + **杀掉并重启 AiBurn**”；`:286`“杀 AiBurn → 重启 → 设备重进 BROM → 只点一次”；`:299-306`“每次尝试前…AiBurn 刚重启”；`d21x-image-burn/SKILL.md:214` 同句。这与 PR#9 的“永不杀/重启 AiBurn”（`aiburn.mjs:13-21`、`AIBURN-RECOVERY.md:42-47`、`DSH-FULL-TEST-RUNBOOK.md:122`、guard `anti-fraud.ts:443-471`）直接冲突；代理按 REF 做事就会触发 guard 或破坏连接。
- `operations.md:267-268` 又称“LiteOS 镜像不提供 aicupg 升级服务”，但 `SKILL.md:91` 与 12-22 门禁的成功路径都依赖固件 `aicupg`（本轮也反复发）；属陈旧表述。
- 这些文案没有区分“旧版 12-22 之前的成功经验”与“当前镜像/WDT/H-06 的实际状态”，导致 agent 在 exit 2 后的自然反应（重跑 ini、杀 AiBurn）正好放大故障。

### F. 默认 `RELOAD_MODE=ini` 仍在；10 分钟 guard 实际未拦住本轮

- `d211-flash-auto.sh:108` `RELOAD_MODE=ini` 仍是默认；uia 失败仍 `:486 → ini_direct_load`。所以**不传参、传 ini、传 uia（失败时）都会重启 AiBurn**；唯一不重启的是 `--skip-reload`（`:470-479`，但需镜像已解析且板子已在 shell 才有新连接）。
- guard 代码：`anti-fraud.ts:359-361` 10 分钟冷却（按 session 的内存 Map）；`:443-471` 预算检查与拦截；`:1047` `restartCapable = mode==='ini' || mode==='uia'`；`:108`（`uia` 也计入）。`--skip-reload`/`--check`/`--set`/`--help`/dryrun 不消耗预算（`:1040-1047`、`:438-441`）。`DEVECO_ALLOW_AIBURN_RESTART=1` 可绕过（`:455-456`）。
- **实测未生效**：本轮 3 次 uia 调用于 14:50:43、15:09:19、15:18:23。第 2 次距第 1 次 18m36s（允许）；第 3 次距第 2 次 **9m04s**，本应命中 `withinCooldown` 被拦，但 `flash3.log` 正常执行完且 transcript 无 `DRVPORT_AIBURN_RESTART_SPAM`。用当前 HEAD 的 `analyzeAiBurnRestartCommands` 回放 transcript L1553/L1737 的**原命令**：`restartCount=0`、`flashInvocations=[]`；对照直接 `bash skills/…/d211-flash-auto.sh img --reload-mode uia`：`restartCount=1`、mode `uia`。原因是本轮命令形如 `$s = @'…bash skills/…d211-flash-auto.sh "$IMG" --reload-mode uia…'@; [IO.File]::WriteAllText("…\w1.sh",…); wsl.exe … bash …/w1.sh`——调用藏在 PowerShell here-string 里，分析器看不见。另 `README.md:405` 说明 DSH 启动时才加载 `lib/index.js`，运行中的 DSH 是否已加载 PR#9 构建未验证。
- 同类盲区：`--power-cycle`（transcript L1617、L1775）与 `--allow-power-cycle` 不在 `guardPowerCycleCommand` 的 `A00100A1` 文本匹配里（`anti-fraud.ts:352-354,386-409`），所以也不消耗断电冷却。结论：**guard 只能拦“直接写在命令串里”的调用，不能作为防止 AiBurn 重启/反复断电的唯一防线；必须把默认路径本身改成不重启。**

## 建议修复（P0 / P1 / P2）

### P0（直接消除“每轮都重启 / 每轮都红”，最小改动）

1. **`d211-flash-auto.sh`：UIA 失败不再“无条件”ini 重启。**
   - 在 `:482-487` 的 uia 分支前/后增加判定：若当前 AiBurn 日志最后一次 Parse 已是目标镜像（sha 或同名）且设备已 `status true`，**直接按 `--skip-reload` 语义继续**（不 sed、不重启）；只有“未解析/换了镜像名”才允许一次 ini 直载。
   - 增加 `--no-restart`（或让 `--skip-reload` 内建）模式：reload 失败只报错退出，不落回 `ini_direct_load`；文档默认推荐 `--skip-reload`（when parsed）。
   - 在调用 UIA 前预检 `img_history.txt`：无当前路径条目就**快速失败并明确提示**“历史列表无此镜像；请用一次 ini reload 或 cua 预加载”，不要先启动再回退。顺手归一化 `/` 与 `\`、`-eq` 大小写。
   - 修正 `:444-447` 的误导日志：把 `$out` 原文（截断）写进日志，不要一律说“未烧过”。
2. **`d211-flash-auto.sh`：修连接等待的基线假阴性。**
   - `:544-559` 改为“接受当前状态”：每次循环读整个最新日志的最后连接事件（`The status of device: true` / `There are "1" device available` / `Try to connect`），若最新事件是 `connected` 就 `CONN_OK=1`；或用 `aiburn.mjs` 的 `parseAiBurnLog` 同款逻辑（`aiburn.mjs:1522-1536` 已修）。不要只扫 `BASE_LINE+1..`；至少同时识别 `status true`。
   - `BASE_LINE` 取计时起点应早于 AiBurn 启动前的日志偏移（`ini_direct_load` 里 `BASE_LINE=0` 是对的），`:510` 不应再把基线抬到当前行。
   - 可选：连接等待与 start 合并成一次“看到 connected 且目标已解析就 UIA 开始”，消除 `--check`/`--start-burn` 的手工接续。
3. **`aiburn.mjs`：`sendAicupg` 结果自证 + 重试/等待闭环。**
   - `:1434-1449`：`TX SENT/RX EMPTY` 只能算 `dispatched`，不能算 `sent/ok`；成功判据改为“随后观察到 shell 回显/`aic />` 或 AiBurn 新连接”。若 5-20 s 内无连接且串口仍静默，返回 `ok:false, reason:'no-shell-or-not-executed'`。
   - `attemptReconnect`（`:1672-1720`）：发送前先 `waitShellReady`（读 `live.log` 尾部，等 `aic />`，最长 180-240 s；未见 shell 但有启动日志则等待，不抢先发）；`aicupg` 最多 3 次，每次等 20-30 s 连接；总 `waitSec` 提到 180-240 s（保留 `--wait` 覆盖）。仍不连接才进 `allowPowerCycle` 路径。`--check` 显示 connected 时无需再发。
   - 保留现有 `--recover`/`--reenter-brom`/`--start-burn` 接口与退出码（0/2/3）不变，便于旧脚本/测试兼容；新增行为用选项（如 `--wait-shell`）可回退。
   - `--check`：读 `live.log` 最后 4-8 KB + bytes/lastrx，输出 `serialState: shell|booting|silent|unknown`；`disconnected + silent` 时不要推荐“单发 aicupg 的 `--recover --start`”（改为先 `--power-cycle` / 查 boot 诊断 / 提示需人工，因 `aicupg` 不可能被 shell 执行）；`disconnected + shell` 才推荐 recover。
4. **`aiburn.mjs`：烧后探测改为“等 prompt 再 version”，窗口对齐真实启动时间。**
   - `:2132-2133` 的固定 11 s 改为轮询 `live.log` 到出现 `aic />`/`Welcome`/`Built on`（0-180 s，可 `--boot-wait` 覆盖）；出现后 `:1626-1661` 再发 `version`，`attempts` 增到 5-6、`windowMs` 10-15 s；总超时 ≥240 s。`bootCheck.ok=false` 时不要只写“不要重复烧录”，应自动给出“继续等/重读 live.log/必要时 `--power-cycle`”的下一步，并在有 shell 时自动 `--reenter-brom`（需显式 `--auto-reenter` 开关，默认不擅自动电源/串口）。
   - 注意：本轮 burn2/4/5 的镜像未到 `aic />`（fw 根因），上述只能保证“能起的慢镜像不再误报”；不能把“manual key”当唯一修复。

### P1（恢复力 / 编排；不改变功能语义）

5. **自动编排“烧→探测→重进 BROM→再烧”**：在 `tools.ts` 的 `buildAiBurnRecoveryHint`（`:153-175`）之外，加一个显式批准后的小型 orchestrator（或 `aiburn.mjs --loop`）：`--check` →（exit2 且 connected）`--start-burn` → 探测失败/成功都等 shell → `--reenter-brom` → 下一轮；每步有预算、带 `--allow-power-cycle` 的一次授权；默认只生成命令/单步执行，需调用方显式启用。至少把 `flash exit2 → --check → --start-burn` 做成一条提示+自动后续，而非让代理自己拼接。
6. **`--reenter-brom` / `--recover` 与 shell 就绪联动**：把 `waitShellReady` 结果写进 `state.serialState`，在 `--check` 输出中可观测；当 `aicupg` 已发但 60 s 无连接时，先查 `live.log` 是否仍在打印启动（booting），不清空重试，避免把正常慢启动判死。`--recover` 可增加 `--wait-shell` 选项（默认建议开启）。
7. **守卫补齐**：`analyzeAiBurnRestartCommands` 目前对被 `$s=@'…'@` / `cat >x.sh` 包裹的调用为 0（§F 已复现）。至少把“写临时脚本再 wsl 执行”的模式纳入扫描（递归扫描 here-string/脚本正文里的 `d211-flash-auto.sh`），或改由 `oh_wsl_exec` 工具层在真实执行路径（WSL bash 侧 wrapper）记录重启消耗；同时把 `--power-cycle` 计入断电冷却。guard 仍只能是二道防线。
8. **`--check` 与 `--recover` 的“目标镜像”提示**：会话里 14:52:24 不带 `--image` 的 `--check` 因 `targetReady=false` 报 `image-mismatch`（`AIBURN-RECOVERY.md:127-129` 旧别名已失效）；15:37:54 又因 build-evidence sha（`335da2a8…`）与磁盘/解析 sha（`9d8aeebb…`）不同而报 mismatch。`--check` 应把“target 来源/build-evidence 与磁盘不一致”与“AiBurn 解析错误”分开报告，避免误导重载/重启。
9. **默认换镜像策略**：把 `--skip-reload` 设为“镜像已解析”时的默认（或每次 `uia` 前检查 `img_history.txt`）；`RELOAD_MODE=ini` 保留但置后。`SKILL.md:196` 的“必杀”表述改为“仅在未解析且用户批准时一次”。

### P2（文档 / 门禁 / 提示，必须与代码同步）

10. **删除/改写 FORCE“开发默认”**：`d21x-image-burn/SKILL.md:51-61`、`d21x-boot-diagnose/SKILL.md:75`；统一为“当前镜像未开 FORCE（`strings` 验 `AIBURNFORCE=0`）→ 无零按键前提，按 `board-flash-gate` 重评 B/C 级”；`operations.md:238` 的“强制升级不勾”与 `:131/:172` 的勾选要求二选一并解释条件。
11. **门禁按镜像重验**：`logs/flash-gate-2026-12-22.md` 的 A 级只证明 baseline；本轮 `flash-gate.json` 仍 `reused_from_run_id` 且 `recorded_at` 12-22。要求 gate 证据包含 `image_sha256`/`built_on`，与当前 build 一致；新镜像必须重跑“两轮完整环”。`SKILL.md:25-26` 的“设备无需历史列表、uia 失败自动转 ini”应加“该兜底会重启 AiBurn，仅首次/无连接时允许”。
12. **清理“杀 AiBurn 重启”旧规约**：`operations.md:242-248,286,299-306`、`SKILL.md:214` 与 `AIBURN-RECOVERY.md:42-47` 统一为“PR#9 后：不杀不重启；失败先 `--check`，已连接 `--start-burn`，未连接 `--recover --start`”。`operations.md:267-268` 的“LiteOS 不提供 aicupg”按当前镜像更新。
13. **人工按键降级为“证明无软件手段后的最后出口”**：`SKILL.md:104-106` 的“须用户按键，停止并升级”改为“先自动 `--check/--recover`（含 `--power-cycle` 授权）并等 shell；仍无 shell 才提示 K2+K1，且输出证据”；`hooks.ts:773` 的“需物理按键进入 BROM 就 pause”改为“先按 §C 的自动恢复序列尝试，失败并留证后再 pause”。同时把 `aiburn.mjs:1254/:1490-1502`、`wsl/tools.ts:171` 的提示改成“先 …；仍不行才 K2+K1”，避免把按键写在推荐路径第一屏。
14. **操作提示样例**：在 `DSH-FULL-TEST-RUNBOOK.md` Step 4 增补“本轮形态”说明：`--reload-mode uia` 在历史为空时必失败并重启；exit 2 即使 `--check` 显示 connected 也会发生（用 `--start-burn`，不要再跑 ini）；`--recover` 是单发，若 `live.log` 无 `aic />` 应先确认 shell/等待启动，不要直接按键。

## 边界（哪些不是插件能单独修的）

- **镜像/启动链（fw 侧）**：burn2/4/5 后 `live.log` 再无 `aic />`（只有 Pre-Boot/Welcome/Built on 后停在初始化），`--recover` 发 `aicupg` 也不会被执行；这属于固件（H-06/早期 initcall/看门狗等）问题，插件再改等待/重试也救不了死镜像。本文不对该根因下结论（由 fw-boot-analyst 给）。
- **没有 FORCE + 没有 PA0 控制**：当前镜像无 `AIBURNFORCE`、`.config` 无 `CONFIG_AICUPG_FORCE_UPGRADE_SUPPORT`；又不具备 PA0↔GND 继电器，则“BOOT ROM 只在上电瞬间采样 PA0”这一硬件事实意味着：镜像/分区坏到 bootloader 或 shell 不可用时，**只能人工 K2+K1 或断电重上 + 手工按键**。插件能做的是把“确实无软件手段”的情况证明清楚、尽量用 `--power-cycle` 自动断电一次，并在还有 shell 时自动 `aicupg`；不能承诺零按键。
- **无法在插件内验证**：UIA 历史树的真实 `Current.Name` 格式（本文只从 `img_history.txt` 推断；没有操作 GUI）、运行中 DSH 是否加载了 PR#9 的 `lib/index.js`（`README.md:405` 要求重启；会话行为表明 guard 未生效，但可能与命令形态有关）、以及“FORCE 默认”在历史镜像中的真实取值（只查了当前树/当前镜像）。
- **时间/状态敏感性**：15:37:54 后 lead/fw 仍在继续构建与烧录（`live.log:100763-100764` 15:38:32/35 仍有 `version`/`aicupg`）；本报告的日志行号与 sha 以审查时为准（`aiburn.mjs` sha `3a600e61…`、flash 脚本 sha `72ae784f…`）；本轮之外可能已有新构建/新动作，需按最新日志复核。
- **未提交**：仅新增本文件 `docs/diagnosis-plugin.md`；未改任何现有代码/文档，未 commit。
