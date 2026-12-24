# AiBurn 防重启与安全恢复（aiburn.mjs）

> 日期：2026-12-24。对应任务：T8（AiBurn 安全恢复助手）。
> 范围：`assets/driver-batch/aiburn.mjs`（随 run 安装为 `logs/hm2b/<run>/driver-batch/aiburn.mjs`）、
> `tests/driver-aiburn.test.ts`、本文件。**未改动** `assets/drvport/` 下任何 skill/pack 文件。
> 真实环境仅执行了**只读** `--check`；**没有**在真板上执行 `--recover` / `--start-burn` / `--reenter-brom` /
> `--power-cycle`，没有杀/重启 AiBurn，没有停/启 serialhub，没有向串口发任何命令，也没有修改
> `/root/work/d21x-clean-test`。

## 1. 问题与根因（真实证据）

用户现象：**AiBurn 频繁重启**，设备状态从「设备已连接」变成「未发现设备」，只能人工长按 iBOOT + 短按 RESET。

根因不在 AiBurn 本身，而在旧烧录流水线 `assets/drvport/skills/d21x-image-burn/scripts/d211-flash-auto.sh`：

| # | 根因 | 代码/证据 |
| --- | --- | --- |
| 1 | 默认换镜像方式 `RELOAD_MODE=ini`：每次调用都改 `AiBurn.ini` 再执行 `restart_aiburn.ps1`，而后者 `Get-Process AiBurn \| Stop-Process -Force` 强杀并重开 AiBurn | `d211-flash-auto.sh:108`（默认 `ini`）、`:441-468`（`ini_direct_load` 调 `restart_aiburn.ps1`）、`restart_aiburn.ps1:15-24` |
| 2 | Agent 拿到 exit 2 后再次跑默认 ini → **每重试一次就再杀一次 AiBurn**；设备枚举/USB 状态被打断，出现「未发现设备」 | `logs/flash-gate-2026-12-22.md`：Round 0/1 每次都要重启 AiBurn，且「再次因日志连接行早于基线返回 2」 |
| 3 | **日志基线竞态**：`ini_direct_load` 先 `BASE_LINE=0`，解析日志后再把 `BASE_LINE` 设为当前行数；AiBurn 在重启后很快写出 `There are "1" device available` / `Try to connect` / `status of device: true`，随后等待循环只看 `BASE_LINE` 之后的新行 → 永远看不到连接 → 空等后 `exit 2`「未等到设备」 | `d211-flash-auto.sh:467`（`BASE_LINE=0`）、`:510`（重新设基线）、`:544-559`（只扫 `BASE_LINE+1..CUR`，超时 `exit 2`） |
| 4 | 即使 `--skip-reload`：脚本仍只认基线之后的新连接行，**已经连接**的实例同样会被判「未等到设备」 | 同上；`logs/flash-gate-2026-12-22.md` Round 0/1 说明 |
| 5 | 烧录前会 `serial stop` 释放 COM，但**烧完不会重启 serialhub**；`serial status` 可能停在 `open=0`/0 字节，后续串口探测/采集失败 | `d211-flash-auto.sh:291-309`（`stop_serial_hub`）、`:606-630`（只探测不恢复）；`logs/remediation/3F9BE-FLASH-RESULT.md`：`serialhub was stopped during burn per script; restarted at 18:16:07 ... bytes=0` |

真实日志摘录（`/root/work/d21x-clean-test/logs/remediation/`）：

- `flash-3f9be-auto.log`（18:09:49 起）：`转 ini 直载` → `重启 AiBurn: ... 16924` → `Parse the image header from ...` →
  `serialhub 正占用串口 ... 先停掉` → `TX SENT: aicupg  RX EMPTY` → `等待设备进升级模式并连接（最长 90s）` → `未等到设备`（exit 2）。
- `flash-3f9be-auto-retry.log`（18:13:26 起）：再次 `转 ini 直载` → 再次重启 AiBurn（pid 3660）→ 再次空等 60s → `未等到设备`；
  但 `3F9BE-FLASH-RESULT.md` 明确记录：这次等待期间 **AiBurn 其实已经连上 Boot ROM**，直接 `aiburn-uia.ps1 -Action start`
  返回 `START OK`，`AiBurn_log_2026-12-22_181400.log` 里 `Start burn online` 18:15:43 → `Burn online successfully!` 18:15:55 →
  `Reboot the device`。
- `flash-gate-2026-12-22.md`：Round 0/1 两次都是「脚本返回 2，但同一已连接实例继续 UIA start 后完成烧录」；并记录
  「AiBurn 只重启了两次（属于两次 `--reload` ini 模式）；用户明确要求不得再关闭/重启 AiBurn」。

结论：**exit 2 ≠ 设备没连上**。在「设备已连接 + 镜像已解析」时，正确动作是复用当前 AiBurn 实例 UIA 点开始，
而不是重跑默认 ini 再杀一次 AiBurn。

## 2. 助手做什么 / 绝不做什么

`aiburn.mjs` 是运维侧安全助手（Node 内置模块，WSL/Linux 运行，经 `powershell.exe` 调 Windows 侧脚本与 `upgcmd.exe`）：

**绝不**：
- 不调用 `restart_aiburn.ps1`，不 `Stop-Process AiBurn`，不 `taskkill AiBurn`，不杀、不重启、不重开 AiBurn；
- `--check` 严格只读：只读文件 + `Get-Process AiBurn` + `upgcmd -l`；**不**启停 serialhub、**不**发串口、**不**写任何文件；
- 不修改 `AiBurn.ini`、不自动 reload 镜像（目标镜像不一致时拒绝开始并提示人工 reload）；
- 未经 `--allow-power-cycle`（或显式 `--power-cycle`）绝不动作电源；一次恢复最多一次继电器电源循环；
- 不在设备未连接、镜像未解析/不一致、烧录进行中、当前连接已烧录成功时点击「开始」。

**会做**：
- 读 `~/.config/d21x-flash/bench.env`（`AIBURN_DIR`、`SERIAL_COM`，可选 `POWER_COM`）与 CLI/环境变量覆盖；
- 定位 `<AIBURN_DIR>/log/AiBurn_log_*.log`、`AiBurn.ini`（`image_path`）、项目 `skills/` 脚本、`upgcmd.exe`、
  `/mnt/c/Users/Public/{relay.ps1,uartlog/status.txt}`；
- 解析最新 AiBurn 日志：进程、设备在线状态、目标镜像 Parse 块、烧录状态、Meta 进度、失败行；
- 以 **sha256 内容** 判定目标镜像是否已被解析（见 §4 同内容别名）；`upgcmd -l` 只是次要参考；
- 不重启 AiBurn 的恢复：停 serialhub → 经 `d211-uart.ps1 -Action send -Cmd aicupg` 让板子进 BROM → 等 AiBurn 自动连接；
- 复用已连接实例：UIA 点「开始」→ 盯 `Start burn online` → `Burn online successfully!` / `Reboot the device` →
  等约 11s → 恢复 serialhub（`serial stop` → `NO_WEB=1 serial start <COM>`）→ 经 hub 发 `version` 探测 shell/版本；
- 最后手段时打印人工按键指引（**按住 K2(iBOOT/U-Boot) → 短按 K1(RESET) → 松开 K2**）及证据。

## 3. CLI 契约

随 run 安装路径：`logs/hm2b/<run>/driver-batch/aiburn.mjs`。`listDriverBatchAssets()`（`src/drvport/driver-batch.ts`）
会动态复制 `assets/driver-batch/*.mjs`，因此**无需**改安装清单。在项目根执行：

```bash
AIB=$(ls -t logs/hm2b/*/driver-batch/aiburn.mjs | head -1)   # 取最近一次 run 的 helper，可选
node "$AIB" --check                 # 只读中文诊断；加 --json 给机器读
node "$AIB" --recover               # 只恢复连接（不烧录）
node "$AIB" --recover --start       # 恢复连接后直接开始烧录（已连接则等价于 --start-burn）
node "$AIB" --start-burn            # 复用已连接 + 已解析实例，UIA 点开始并盯到成功
node "$AIB" --reenter-brom          # 只发 aicupg 并等连接，不开始烧录
node "$AIB" --power-cycle           # 显式一次电源循环（一般不用；恢复时优先 --recover --allow-power-cycle）
```

| 模式 | 作用 | 退出码 |
| --- | --- | --- |
| `--check [--json]` | 严格只读诊断；输出进程/日志/设备/烧录/镜像匹配/Boot ROM/serialhub/推荐命令 | **永远 0**（即使 AiBurn 未运行、日志缺失、PowerShell 失败） |
| `--recover [--start] [--image <path>] [--wait 60] [--burn-wait 600] [--allow-power-cycle]` | 不重启 AiBurn 的恢复（+可选续烧） | 0 就绪/连接成功/烧录成功/当前连接已成功；1 参数/配置（如缺 `SERIAL_COM`）；2 设备仍未连接；3 已连接但目标不一致/烧录中阻止开始/开始或烧录失败 |
| `--start-burn [--wait 600] [--image <path>]` | 已连接示例复用：UIA 开始 → 盯日志 → 等 ~11s → 恢复 hub → 探测 shell/version | 0 烧录成功（含已成功不重复；**启动探测失败仍为 0，单独报告**）；2 设备未连接；3 拒绝（烧录中/目标不一致/AiBurn 未运行/无日志）或开始/烧录失败 |
| `--reenter-brom [--wait 60] [--allow-power-cycle]` | 只发 `aicupg` + 等连接，不开始烧录 | 0 已连接；1 缺配置；2 仍未连接；3 烧录中/AiBurn 未运行/无日志 |
| `--power-cycle [--power-com COM5]` | 显式一次继电器循环（`A00100A1` 断电 → 冷却 2s → `A00101A2` 上电） | 0 已执行；1 参数错；3 relay 缺失/失败 |

通用选项：`--project <dir>`（脚本不在 `logs/hm2b/<run>/driver-batch/` 时指定项目根；脚本位置优先，其次 `--project`，再次 cwd）、
`--json`（stdout 仅一个 JSON，进度写 stderr）、`--image <path>`（目标镜像覆盖）、`--wait <sec>`（`--recover`/`--reenter-brom` 的连接等待；`--start-burn` 的烧录等待）、
`--burn-wait <sec>`（`--recover --start` 内嵌烧录等待，默认 600）、`--com <COMn>`、`--power-com <COMn>`（默认 COM5）、
`--aiburn-dir <dir>`、`--bench-env <file>`、`--uartlog-dir <dir>`、`--public-dir <dir>`、`--ps <exe>`、`-h/--help`。

环境变量：`AIBURN_DIR`、`SERIAL_COM`、`D21X_POWER_COM`/`POWER_COM`、`D21X_BENCH_ENV`、`D21X_PUBLIC_DIR`/`WINPUB`、
`D21X_UARTLOG_DIR`/`UART_HUB_DIR`、`D21X_PS`（PowerShell 可执行/包装路径，默认 `powershell.exe`）。
优先级：CLI > 环境变量 > `bench.env`；`AIBURN_DIR` 都未给时按 skill 同款布局探测（`/mnt/c/Program Files/AiBurn` → `/mnt/c/Users/*/AiBurn`，排除 Public）。

### 3.1 `--check --json` 稳定字段（guard/tools 可引用）

顶层：`schema`（`dsh.aiburn-recovery/v1`）、`mode:"check"`、`readonly:true`、`exitCode:0`、`ok:true`、
`status`（`ready` / `disconnected` / `connecting` / `burning` / `already-succeeded` / `target-mismatch` / `aiburn-down` / `no-log`）、
`ready`、`deviceConnected`、`deviceState`、`burnState`、`targetReady`、`processRunning`、`lastBurnSuccess`、
`recommendedCommand`（如 `--recover --start` 或 `--check` 或 `null`）、`recommendedInvocation`、`message`、`nextSteps`、
`classification:{state,status,ready,blockers,warnings,recommended:{kind,command,label,hint,reason,invocation}}`、
`state:{runtime,process,log,device,deviceConnected,burn,burnState,lastBurnSuccess,image,targetReady,bootRom,serialhub,warnings,ready,classification,recommended}`。

常用取值：
- `state.serialhub`: `{present, alive, open, pid, hubPid, pidMatches, com, baud, bytes, ageSeconds, queueCount, statusPath, logPath}`；
  心跳窗口 15s；`alive = 心跳新鲜 && status.pid === hub.pid 文件`（`serial stop` 删除 hub.pid 后不会误报 alive）。
- `state.bootRom`: `{available, ok, present, count, bootStage, bootRom, busPort, error}`；**次要参考**，可能与日志在线状态不一致。
- `state.image`: `{targetReady, matchesTarget, basis:"sha256"|"basename"|"mismatch"|"none", alias, sameName, reasons, target:{source,path,name,sha256,shaSource,exists}, parsed:{line,ts,path,name,boardType,metaCount,complete,sha256}, buildEvidence, ini}`。
- `state.burn`: `{state, active, successMarker, rebooted, successOnCurrentConnection, freshConnectionAfterSuccess, lastStart, lastSuccess, lastReboot, lastFailure, metaSent, metaTotal, count}`。
- `state.log`: `{path, dir, exists, lineCount, lastTs, parseCount, lastParse, burnCounts, rawTail}`。

推荐命令（`recommendedCommand`）：`ready` → `--recover --start`；`disconnected` → `--recover --start`；
`connecting`/`burning` → `--check`（先等待复核）；`target-mismatch`/`aiburn-down`/`no-log`/`already-succeeded` → `null`（人工处理或无需操作）。

## 4. 状态判定（只读，纯函数）

- **设备在线**：取日志中以下标记**最后出现**的一个：`The status of device:  true` → `connected`；`The status of device:  false` /
  `No device available` → `disconnected`；`There are "1" device available` / `Try to connect the ArtInChip device` → `connecting`。
  只有 `connected` 才允许开始烧录；`connecting` 不算已连接（`--recover` 会先等最多 10s，不会抢先发 aicupg）。
- **烧录状态**：看最后一次 `Start burn online` 之后、最后出现的烧录事件：
  `Burn online successfully!` / `Reboot the device` → `success`；失败行（`[error]` 或 burn/download/write 等失败文案；
  排除无害的 `Open img history failed!`）→ `failed`；只有 Start → `burning`（视为进行中，**拒绝重复点击**）。
  - `successOnCurrentConnection`：当前连接（最后一次 status true）早于本次烧录完成 → 当前连接已成功，`--start-burn` 不重复烧录（exit 0，`status:"already-succeeded"`）。
  - `freshConnectionAfterSuccess`：烧录成功后设备重新连上（新 status true 在完成行之后）→ 允许新一轮烧录（如重新进 BROM 后）。
- **目标镜像匹配**（重要：同内容别名）：目标身份优先级 `--image` 文件 sha256 → `.drvport/evidence/build.json`（或 `.hm2b/runs/<latest>/evidence/build.json`）的 `facts.sha256` → `AiBurn.ini` 的 `image_path` 文件 sha256 → Public 下与目标同名文件 sha256。
  日志里最后一次 `Parse the image header from "<path>"` 的文件取 sha256 与目标比较：**sha256 相等即匹配**（`basis:"sha256"`，即使文件名不同，`alias:true`）。
  仅当双方 sha 都不可得时才退回文件名比较（`basis:"basename"`）；两者都有 sha 但不相等 → `image-mismatch`。
  要求 Parse 块完整（有 `Board type` 且 `Meta count > 0`），否则 `not-parsed` / `parse-incomplete`。

> 真实台架现状：`AiBurn.ini` 的 `image_path` 是 `d21x_d211db_v3_nand_page_2k_block_128k_v1.0.0.img`，而最新日志最后的 Parse 行是
> `d21x_demo88_nand_page_2k_block_128k_v1.0.0.img`；两者字节完全相同（32,555,520 字节，sha256 `627b4a00369fa8932194be9e28f974891434a3ea8ee90da036ba2ad6a9cd21a0`）。
> 因此按 **sha256 同内容别名** 判定为已解析（不是 mismatch）；仅按文件名的旧判断会误报「未解析」。

## 5. 恢复决策树

```
--check（只读）
├─ AiBurn 进程未运行 ───────────────▶ 人工在 Windows 侧启动 AiBurn（绝不用 restart_aiburn.ps1/Stop-Process）；再 --check
├─ 日志缺失 ─────────────────────────▶ 核对 bench.env AIBURN_DIR / --aiburn-dir；不要重启 AiBurn
├─ 烧录中（Start 后无完成标记）────────▶ 不要重复点击/不要发 aicupg；等待后 --check（--recover --start 会拒绝 exit 3）
├─ 当前连接已烧录成功 ───────────────▶ 不重复烧录（--start-burn exit 0 already-succeeded）；重烧先 --reenter-brom 再 --start-burn
├─ 已连接 + 目标未解析/不一致 ────────▶ 未开始烧录（exit 3）；先人工 UIA reload 目标镜像（首次换名允许一次控制性 ini reload），再 --check/--start-burn
├─ 已连接 + 目标已解析 ──────────────▶ 就绪：--recover --start（等价 --start-burn）
├─ 正在连接（available/Try to connect，无 status true）
│    └─ 先等 ≤10s（不抢先发 aicupg）；确认连接 → 就绪；仍不确认 → 继续下面恢复
└─ 未连接
     ├─ serialhub 活着/占用 → serial stop（释放串口；本助手不再自动启动，留给烧录）
     ├─ d211-uart.ps1 -Action send -Com <COM> -Cmd aicupg -WaitSec 3 -Out <Public>\uart_aiburn_tx.log
     ├─ 轮询最新日志（接受当前已确认的 connected 状态，而不是只认基线后的行 → 消除原基线竞态）
     ├─ 连接成功 → 若 --start 则走 --start-burn；否则报告 ready（exit 0）
     └─ 未连接
          ├─ 未给 --allow-power-cycle → 人工提示（K2+iBOOT+K1 RESET）+ 证据，exit 2
          └─ 给了 --allow-power-cycle（最多一次）：
               relay.ps1 -Port COM5 -Hex A00100A1 → 冷却 2s → -Hex A00101A2
               → 等连接（坏镜像回 BROM 会自动枚举）
               → 仍未连接：再发一次 aicupg（板子若回到 shell 需要它）→ 再等
               → 仍未连接 → 人工 K2+iBOOT+K1 RESET 提示 + 证据（发送输出/日志尾/继电器步骤/upgcmd/serialhub），exit 2
```

`--recover` 不带 `--start` 时**不会**重启 serialhub（COM 保持释放，供 AiBurn 连接/下一步使用）；
`--recover --start` / `--start-burn` 在**烧录成功**后会自动恢复 serialhub 并探测 shell/version。

### 5.1 `--start-burn` 细节

1. 校验：`--check` 同一套状态；仅当 `decideStart` 允许（AiBurn 运行中、日志存在、未在烧录、当前连接未成功、已连接、目标已解析）才继续；否则退出码 2（未连接）或 3（其余拒绝），**不做任何 UIA/串口动作**。
2. 以当前日志行数为基线，`aiburn-uia.ps1 -Action start` 最多重试 15 次（`START DISABLED` 等按钮使能；`START OK` 后多等一会儿日志）。
   确认标准是**基线之后出现新的 `Start burn online`**（不会把上一轮成功当成本轮开始）。
3. 盯日志直到 `Burn online successfully!` 或 `Reboot the device` 或失败行/超时（`--wait`，默认 600s）；打印 Meta 进度。
4. 成功后（若尚无 Reboot 行最多再等 8s）→ 等约 11s（`WAIT_DEFAULTS.postBurnMs`）→ `serial stop` → `NO_WEB=1 serial start <COM> 115200`（已 alive 也容忍；失败重试 1 次）→ 等 `open=1` → 经 hub `serial send version` → 读 `live.log` 增量，解析 `aic />`、`Built on ...`、`Image version`。
   **不**在 hub 运行时用 `d211-uart.ps1` 抢 COM。
5. 退出码：烧录成功即 0（启动/串口探测结果在 `bootCheck` 单独报告，`bootCheck.ok=false` 不影响 0）；`--wait` 内失败/超时 exit 3；未连接 exit 2。

## 6. 与 guard / DSH 工作流的关系

- **Guard（`src/drvport/anti-fraud.ts`、`src/wsl/tools.ts` 等，T9 并行改动）**：`guardAiBurnRestartCommand` 对会重启 AiBurn 的命令
  （默认 `d211-flash-auto.sh`、`--reload-mode uia` 兜底、`restart_aiburn.ps1`、`Stop-Process AiBurn`、`taskkill AiBurn`）设 10 分钟重启预算；
  首次只允许一次控制性 reload，之后拦截并提示改用本助手的安全命令：
  - 只读诊断：`AIB=$(ls -t logs/hm2b/*/driver-batch/aiburn.mjs | head -1); node "$AIB" --check`（`--check --json` 可机器读）；
  - 失败/exit 2 后：`node "$AIB" --recover --start`（已连接时 `--start-burn`；只重进 BROM 用 `--reenter-brom` 或 `--recover`）；
  - 需断电复位：`node "$AIB" --recover --start --allow-power-cycle`；
  - 首次换镜像名的控制性 reload 仍走 `d211-flash-auto.sh`（唯一允许重启 AiBurn 的路径，需预算/`DEVECO_ALLOW_AIBURN_RESTART=1`）。
  助手自身**永远不**会命中重启守卫（不调用任何被禁命令）；`--check` 只读，不会触发 guard 的副作用。
- **DSH / hm2b 烧录步骤（`docs/DSH-FULL-TEST-RUNBOOK.md` Step 4）**：
  `d211-flash-auto.sh` exit 2 后**不要**重跑默认 ini；先 `--check`。若 `--check` 显示已连接 + 目标已解析 → `--start-burn` / `--recover --start`；
  若未连接 → `--recover --start`（必要时 `--allow-power-cycle` 一次）；仍不行才人工 K1 / K2(iBOOT)+K1(RESET)。
  烧录成功后助手自动恢复 serialhub 并给 `Built on <boot_version>`；把 `boot_version`、`shell_probe`、serial/board 事实写入 `burn.json` 后
  `submit --step burn`；`serialhub open=1/COM7/queue=0` 时再进入 cases。
- **不替代**：flash-gate/烧录授权、人工 K1/K2 按键、UIA reload、镜像重新构建；`--check` 的 `ready` 只代表「可以安全点开始」，不代表已烧录/已验收。

## 7. 真实环境只读观察（2026-12-24，`--check`）

命令（WSL，只读）：

```bash
wsl.exe -d Ubuntu-24.04 -u root -- bash -lc 'cd /root/work/d21x-clean-test && node /mnt/c/Users/wuheng/Desktop/private/workspace/antigravity/dsh-deveco-device/assets/driver-batch/aiburn.mjs --check --project /root/work/d21x-clean-test'
```

结果（exit 0，**未执行任何其它模式**）：

| 项 | 观察 |
| --- | --- |
| AiBurn 进程 | 运行中 pid=18372，启动 `2026-12-22T12:27:08.413Z`，窗口 `AiBurn v2.1.1`，Responding=true |
| 最新日志 | `/mnt/c/Users/wuheng/Desktop/Daily/tools/aiburn/log/AiBurn_log_2026-12-22_202708.log`（544 行，最后更新 2026-12-24 09:41:09） |
| 设备 | 已连接：`The status of device:  true`（第 544 行，2026-12-24 09:41:09） |
| 最近烧录 | 成功：`Burn online successfully!` 第 530 行 `2026-12-22 21:17:42`，`Reboot the device` 第 531 行；之后第 539-544 行设备重新连接 → 可再次烧录（非重复） |
| 目标镜像 | `d21x_d211db_v3_nand_page_2k_block_128k_v1.0.0.img`，来源 build 证据，sha256 `627b4a00…`，Public 下存在 |
| 日志解析 | `d21x_demo88_nand_page_2k_block_128k_v1.0.0.img`（第 404 行，Board type `d211db_v3_nand_page_2k_block_128k`，Meta count 9，sha256 `627b4a00…`）→ **sha256 同内容别名，匹配** |
| Boot ROM（次要） | `upgcmd -l`：1 个 USB 设备，`Boot stage: Boot ROM (D21xB)`；与日志「已连接」不一致，仅作参考、不改变结论 |
| serialhub（只读） | pid=9436 COM7 open=1 alive=1（心跳 1-2s）bytes=21494 队列=0 |
| 配置 | AIBURN_DIR=`/mnt/c/Users/wuheng/Desktop/Daily/tools/aiburn`；SERIAL_COM=COM7；电源口=COM5 |
| 结论 | `[ready]` 就绪；推荐 `--recover --start`（本次未执行） |

`--check --json` 同一状态：`status=ready, ready=true, deviceConnected=true, burnState=success, targetReady=true, recommendedCommand="--recover --start"`；
`image.basis="sha256", alias=true`；stderr 为空（纯 JSON）。

## 8. 测试

`pnpm exec vitest run tests/driver-aiburn.test.ts` → **64 passed**（2026-12-24）。`node --check assets/driver-batch/aiburn.mjs`、`pnpm exec tsc --noEmit` 均通过。
测试完全离线、确定性：临时目录 fixture（project/home/AIBURN_DIR/Public/uartlog/镜像）+ 注入 `deps.exec`/假时钟/假文件写入，不启动 PowerShell、不连 COM。

覆盖：
- 纯解析：`parseArgs`、`parseBenchEnv`、`parseIniImagePath`、`parseStatus`、`parseAiBurnLog`（connected/disconnected/connecting/burning/failed/success、成功后再连接、无害错误排除、多 Parse 块、Meta 计数、不完整 Parse）、`parseBootRomList`、`parseVersionOutput`、`parseProcessOutput`；
- `resolveRuntime`：脚本安装路径（`logs/hm2b/<run>/driver-batch/`）→ 项目根；`--project`/cwd 回退；bench.env 与 env/CLI 覆盖；
- `inspectState`/`--check`：真实台架同形（sha256 别名、成功后重连、upgcmd 次要、serialhub）、目标不一致、未解析、disconnected/connecting/burning/already-succeeded、进程/日志/upgcmd/serialhub 缺失容忍、`--check` 只读（仅 `Get-Process`+`upgcmd -l`、零写入、fixture 文件与 mtime 不变）、upgcmd 失败/status 损坏容忍；
- 决策矩阵：`classifyState`/`recommendAction`/`decideStart`/`decideRecovery` 全状态；开始烧录拒绝未连接/烧录中/当前已成功/目标不一致/AiBurn 未运行/无日志；
- `runRecover`：已连接不惊动 serial/USB；已成功不重复；断开→`serial stop`→`aicupg`（精确参数）→等连接→不烧录（无 `--start`）/续烧（`--start` 全链路：UIA→成功→恢复 hub→`version` 探测）；目标不一致不动作；OPEN FAIL 无电源授权→exit 2 + 人工提示；`--allow-power-cycle`（发送失败 / 发送成功但 RX EMPTY / 电源后仍不连→重发一次 aicupg / 始终不连→仅一次循环 exit 2）；connecting 宽限等待（连接成功不发送 / 超时后发送）；缺 `SERIAL_COM`→exit 1；AiBurn 未运行；烧录中；
- `runStartBurn`：拒绝矩阵；UIA 重试（DISABLED→OK）；15 次未确认退出 3；失败/超时退出 3 不重试；成功后 hub 无法 open / version 无应答仍 exit 0 且分别报告；成功后再连接可重烧；**不重复烧录**；
- `runReenterBrom`、`runPowerCycle`（顺序/冷却/仅一次/失败保留上电/relay 缺失）；
- 安全不变量：全流程注入命令中**从不出现** `restart_aiburn` / `Stop-Process AiBurn` / `taskkill AiBurn`；CLI `--help`/用法错误/导入无副作用。

## 9. 边界与风险（诚实声明）

- 未在真板执行任何写动作模式（`--recover`/`--start-burn`/`--reenter-brom`/`--power-cycle`）；真实验证只有 `--check` 只读。写路径由离线注入测试覆盖，**不是真板通过**。
- `--allow-power-cycle` / `--power-cycle` 会操作电源继电器（默认 COM5），只在显式授权时执行；一次恢复最多一次循环。实际电源模块接线/极性以台架为准。
- 目标身份依赖 build 证据 sha 与可读镜像文件；若文件不可读且无 sha，只退化为文件名比较（`basis:"basename"`，`--check` 会显示）。`--image` 可显式指定目标。
- 不自动 reload/改 ini：目标 Parse 不一致时必须人工 UIA reload（或首次换名时一次控制性 ini reload）；否则 `--start-burn`/`--recover --start` 拒绝开始。
- 不记录跨调用「本轮已烧录成功」持久状态：判重基于最新 AiBurn 日志的「当前连接是否已成功 / 是否在烧录」。若 AiBurn 被他人重启导致日志轮转，旧成功记录会从最新日志消失；此时仍要求「已连接 + 目标已解析」才会开始。
- 烧录启动确认/结果只基于最新日志文本（`Start burn online`/`Burn online successfully!`/`Reboot the device`/失败行）；若 AiBurn 长时间无日志或日志格式变化，会按超时/未确认失败处理（不会盲目重试）。
- 启动探测经 serialhub（`serial start` → `serial send version` → 读 `live.log`）。若 COM 被其他程序占用、serialhub 脚本缺失、或板子未启动到 shell，`bootCheck.ok=false` 单独报告，烧录成功仍 exit 0；此时不要重复烧录。
- PowerShell 依赖 WSL interop（真实环境 `powershell.exe` 可用）；interop 异常时可用 `--ps`/`D21X_PS` 指向可用包装（需兼容 `-NoProfile -Command` / `-File` 参数）。`--check` 在 PowerShell 失败时仍 exit 0 并把 `process.running` 标为 `null` + 警告。
- 无并发锁：不要同时跑两个 aiburn 助手 / 不要与 `d211-flash-auto.sh` 并行；guard 的重启预算与人工确认仍是最后防线。
- 与 `d211-flash-auto.sh` 的 `exit 4`（烧录成功但 shell 未应答）区分：本助手 `--start-burn` 成功即 0，启动探测单独看 `bootCheck`。
