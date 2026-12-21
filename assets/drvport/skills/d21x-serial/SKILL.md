---
name: "d21x-serial"
description: "在 WSL 上用 serialhub 独占 Windows COM 口，建立人和 agent 都能收发、互不抢口的 D21x 串口通道： 启动/停止 hub、排队发命令、看实时日志与网页、心跳判活、适配器回环自测、J1 接线表、供电模块 COM 口漂移重枚举。 用户说「串口连不上」「板子没输出」「发命令没回显」「COM5 被占用」「看实时串口」「白线绿线怎么接」 「串口 0 字节」时使用。不烧录固件（走 d21x-flash）、不跑用例判据（走 d21x-boardtest）、 不做上板无输出的根因定位（走 d21x-console-triage）。"
placeholder: false
---

# d21x-serial（SK-25）— 串口独占通道

## 用途

把**唯一持口者**（Windows 侧 serialhub 计划任务）拉起来，之后人看 `live.log` / 网页、agent 往队列丢命令，
两边都不直接开 COM 口。本 skill 只负责「通道通不通」；通道通了以后干什么，是别的 skill 的事。

排他事实：Windows COM 口一个进程开住，XCOM / PuTTY / 任何 PS 脚本都打不开，硬开只会两边都失败。

## 输入 / 输出

- 输入：`BOARD_PORT`（默认 `COM5`，本机实测号，可用 `SERIAL_COM` 同位覆盖）、`BOARD_BAUD`（默认 `115200`）；USB-TTL 适配器插在 PC 上；
  板子 J1 接好（见下表）；Windows 已登录未锁屏。
- 输出：`$WINPUB\uartlog\`（默认 `C:\Users\Public\uartlog`）下的
  `live.log`（全部收字节，16 MB 轮转）、`status.txt`（每 2 s 心跳：`open=` `bytes=` `lastrx=`）、
  `hub.pid`、`queue/*.cmd`（命令队列）；网页 `http://localhost:8765/`（`serial web`）。
- 退出码：`serial doctor` 全绿 0、任一缺失 1；`send` 在 hub 未运行时 1，参数缺失 2。

## 步骤

变量：`S=<skill 目录>`，下文命令都在 `$S/scripts/`（可加进 PATH：`export PATH=$S/scripts:$PATH`）。

1. **自检**：

   ```bash
   serial doctor
   ```

   逐项确认 `wps` 可执行、`$WINPUB` 可写、端口枚举里有 `COMx`、hub 心跳。缺 Windows 侧脚本时
   `serial start` 会自动从 `scripts/` 拷 `serialhub.ps1` / `uarthub_task.ps1` 到 `$WINPUB`。

2. **起通道**：

   ```bash
   BOARD_PORT=COM5 serial start          # 起 hub + 网页，输出 http://localhost:8765/（例：COM5 为本机号）
   serial status                         # open=1 bytes=N lastrx=HH:MM:SS
   serial send "help" "version"          # 每个参数一条 msh 命令
   serial tail 200                       # 实时日志；网页输入框回车等同 serial send
   serial stop                           # 烧录前必须停：烧录要独占串口
   ```

3. **判「0 字节」是哪种 0**（三种现象，三种病因，别混）：

   | 现象 | 含义 | 下一步 |
   |---|---|---|
   | `open=0` | 端口没开：适配器没插 / 被别的程序占 / COM 号变了 | `serial doctor` 看枚举；`serial stop` 后重开 |
   | `open=1`，`bytes` 不再增长 | 板子**没在发**：没上电 / 没启动 / 板 TX 那根没通 | 先按 K1；仍 0 转第 4 步回环 |
   | `open=1`，`bytes` 增长但 `send` 无回显 | 板子在发、**收**的方向断（板 RX ↔ 适配器 TX） | 对调 TX/RX 两根 |

   心跳 `bytes` 是**累计收字节**，判活看它是否在增长，不看绝对值。

4. **适配器回环自测**（把适配器从板子上摘掉，白、绿两根杜邦头互插，黑的一起拔）：

   ```bash
   serial send "LOOPBACK1234" && sleep 2 && serial tail 5 | grep LOOPBACK1234
   ```

   能原样收回 = 适配器 + 驱动 + COM 号全好，问题只在板子/接线；收不回 = 适配器或驱动问题，
   不要再去怀疑板子。

5. **接线（J1，5 针 XH2.54，丝印从**左**数）**：

   | J1 针 | 信号 | 适配器 | 本项目实测线色 |
   |---|---|---|---|
   | 1、2 | GND | GND | 黑 |
   | 3 | 空（原理图打叉） | 不接 | — |
   | 4 | 板 **RX**（PA.1） | 适配器 **TXD** | 绿 |
   | 5 | 板 **TX**（PA.0，出启动日志） | 适配器 **RXD** | 白 |

   `VCC`（红）**不接**：板子由 USB0-DEVICE 供电，接了会倒灌。**白绿是交叉的，不是白对白**；
   模块丝印配色不统一，认不准就按第 4 步回环定「哪根是 TX」，再按本表接。

6. **禁区**：

   - 动线时 PA.0 被拉低（碰到 GND）= 复位瞬间进**升级模式**，现象是 shell 消失、USB 变
     `ArtInChip Device VID_33C3:6677`。这不是坏板，是 BROM。
   - hub 在跑时**不要**再用 `msh_cmd.ps1` / `uartlog.ps1` / `comshell.ps1` / XCOM，它们会各自开口失败或把 hub 顶掉。
   - 烧录要独占串口：跑 `d21x-flash` 前 `serial stop`，烧完再 `serial start`。
   - 板子 shell 被用例占死（`test_uart -p uart0`、`mtop`、`pm`、`test_video_layer`）时，
     `serial send` 仍然「发得出去」，但不会有回显——那是 console 被占，不是通道坏。

## 供电模块（断电重上与 COM 口漂移）

供电开关模块（CH340 一类，9600 8N1；断电帧 `A0 01 00 A1` / 上电帧 `A0 01 01 A2`）是独立串口设备，
不占板卡 console 口；断电重上（T3 reboot 隔离等协议动作）通过它发帧完成。

- **COM 口漂移重枚举**：断电重上无 banner 且 hub open 正常时，先
  `powershell.exe [System.IO.Ports.SerialPort]::GetPortNames()` 重枚举——CH340 可能换号
  （实测 COM6→COM3）；更新 profile.env `POWER_MODULE_COM` 与板卡事实留痕再试。
- 模块当前 COM 号是**可漂移**事实：以重枚举实测为准，别把旧值当权威（板卡契约
  `evidence.boardFacts.mustProvide.powerCom` 记当前值+漂移处置口径）。

## 验收

- `serial doctor` 退出码 0，`serial status` 打出 `open=1` 且 `alive=1`。
- `serial send "help"` 后 5 s 内 `live.log` 出现 `help` 回显（板子在跑且有 shell）。
- 通道判据能落到第 3 步三种现象之一，并留下 `status.txt` 快照作为证据。
- `serial send` 后 `tail` 无新增字节时，报告里写明是「板没发」还是「板没收」，不写「串口不通」。
- 回归：`evals/d21x-serial/evals.json`。
