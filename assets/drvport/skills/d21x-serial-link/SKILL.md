---
name: "d21x-serial-link"
description: "D21x 板 UART0 通道的板卡特化：J1 五针接线与白绿交叉、适配器回环自测、三种「0 字节」的归因、 PA.0 进 BROM 的禁区、烧录与用例占 console 的冲突处理。 用户说「串口连不上」「板子没输出」「发命令没回显」「COM5 被占用（COM 号为示例，实测优先）」「白线绿线怎么接」 「串口 0 字节」时使用。通用通道与网页控制台走 serial-web-console（SK-36）， 不烧录固件（走 d21x-image-burn）、不跑用例判据（走 d21x-case-run）、 不做上板无输出的根因定位（走 d21x-boot-diagnose）。"
placeholder: false
---

# d21x-serial-link（SK-25）— D21x 串口通道

## 用途

把 serialhub 通道接到 **D211DB-DEMO-V3-0 / D213ECV** 的 UART0 上，并判断「没数据」是哪一段断的。

分工：**实现与通用命令在 serial-web-console（SK-36）**——hub 起停、`serial send/tail/web`、
单端口 8765 网页、环境变量、回环自测命令都由它定义，本 skill 不重复。本 skill 只管板卡这一半：
接哪几针、哪种 0 字节归到哪、哪些操作会把板子打成 BROM、和烧录/用例抢 console 怎么办。

## 输入 / 输出

- 输入：`serial-web-console` 的 `scripts/`（`serial`、`serialhub.ps1`、`uarthub_task.ps1`、`uart_web.py`、`wps`）；
  USB-TTL 适配器插在 PC 上；J1 三线接好（见下表）；Windows 已登录未锁屏。
- 输出：`C:\Users\Public\uartlog\live.log` 里板子的启动日志与 shell 回显、`status.txt` 心跳快照、
  网页 `http://localhost:8765/`；判据落到「三种 0 字节」之一。
- 退出码继承 SK-36：`doctor` 全绿 0；`send` 在 hub 未运行时 1。

## 步骤

1. **先按 SK-36 起通道**（例：`serial doctor` → `BOARD_PORT=COM5 serial start` → 网页 8765）。通道不通不回本 skill。

2. **接线（J1，5 针 XH2.54，丝印从左数）**：

   | J1 针 | 信号 | 适配器 | 本项目实测线色 |
   |---|---|---|---|
   | 1、2 | GND | GND | 黑 |
   | 3 | 空（原理图打叉） | 不接 | — |
   | 4 | 板 **RX**（PA.1） | 适配器 **TXD** | 绿 |
   | 5 | 板 **TX**（PA.0，出启动日志） | 适配器 **RXD** | 白 |

   `VCC`（红）**不接**：板子由 USB0-DEVICE 供电，接了会倒灌。**白绿是交叉的，不是白对白**；
   模块丝印配色不统一，认不准就先按 SK-36 的回环自测定「哪根是 TX」，再按本表接。

3. **判「0 字节」是哪种 0**（三种现象，三种病因，别混）：

   | 现象 | 含义 | 下一步 |
   |---|---|---|
   | `open=0` | 端口没开：适配器没插 / 被别的程序占 / COM 号变了 | `serial doctor` 看枚举；`serial stop` 后重开 |
   | `open=1`，`bytes` 不再增长 | 板子**没在发**：没上电 / 没启动 / 板 TX 那根没通 | 先按 K1；仍 0 做第 4 步回环 |
   | `open=1`，`bytes` 增长但 `send` 无回显 | 板子在发、**收**的方向断（板 RX ↔ 适配器 TX） | 对调 TX/RX 两根 |

   心跳 `bytes` 是**累计收字节**，判活看它是否在增长，不看绝对值。

4. **适配器回环自测**（摘掉板子，白、绿两根杜邦头互插，黑的不用）：

   ```bash
   serial send "LOOPBACK1234" && sleep 2 && serial tail 5 | grep LOOPBACK1234
   ```

   能原样收回 = 适配器 + 驱动 + COM 号全好，问题只在板子/接线；收不回 = 适配器或驱动问题，
   不要再怀疑板子。

5. **禁区**：

   - 动线时 PA.0 被拉低（碰到 GND）= 复位瞬间进**升级模式**，现象是 shell 消失、USB 变
     `ArtInChip Device VID_33C3:6677`。这不是坏板，是 BROM。
   - hub 在跑时**不要**再用 `msh_cmd.ps1` / `uartlog.ps1` / `comshell.ps1` / XCOM，
     它们会各自开口失败或把 hub 顶掉。
   - 烧录要独占串口：跑 `d21x-image-burn` 前 `serial stop`，烧完再 `serial start`。
   - 板子 shell 被用例占死（`test_uart -p uart0`、`mtop`、`pm`、`test_video_layer`）时，
     `serial send` 仍然「发得出去」，但不会有回显——那是 console 被占，不是通道坏。

## 两个已知故障（2026-11-12 实测）

| 现象 | 原因 | 修法 |
|---|---|---|
| `serial start` 报 `PowerShell: -File 参数的实际参数 "/mnt/c/.../uarthub_task.ps1" 不存在` | `bin/serial` 把 WSL 路径直接传给 PowerShell | 直接 `wps -File 'C:\Users\Public\uarthub_task.ps1' -Com COM5 -Baud 115200 -Action run`（例：COM5 为本机号） |
| `serial send` 说「hub 没在跑」，但 `status.txt` 里 `open=1` 且字节在涨 | `hub.pid` 文件缺失，`alive()` 判死 | `grep -o 'pid=[0-9]*' status.txt \| cut -d= -f2 > hub.pid` |

另：`status.txt` 可能是**陈旧**的（hub 已死但文件还在），判断存活要看 `now=` 与 `lastrx=` 是否在更新。

## 验收

- `serial doctor` 退出码 0，`serial status` 打出 `open=1` 且 `alive=1`。
- `serial send "help"` 后 5 s 内 `live.log` 出现 `help` 回显（板子在跑且有 shell）。
- 通道判据能落到第 3 步三种现象之一，并留下 `status.txt` 快照作为证据。
- `serial send` 后 `tail` 无新增字节时，报告里写明是「板没发」还是「板没收」，不写「串口不通」。
- 回归：`evals/d21x-serial-link/evals.json`。
