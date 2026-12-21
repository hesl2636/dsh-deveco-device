---
name: "serial-web-console"
description: "把任意 Windows COM 口交给常驻 serialhub 独占，并在一个网页端口同时看实时日志和发命令，人和 agent 都不抢口。当用户要求浏览器看串口、网页里敲串口命令、几个终端抢 COM 口、串口日志要实时看时使用。不做板卡接线与上板排障（走 d21x-serial-link），不烧录固件，不跑板上用例。"
placeholder: false
---

# serial-web-console（SK-36）

## 用途

把「唯一持口者 + 一个网页控制台」做成可搬到任意机器、任意板卡的组合：
Windows 侧 `serialhub.ps1` 常驻打开 COM 口，WSL 侧 `serial` 管理壳 + `uart_web.py`（`127.0.0.1:8765`，SSE 推送）。

边界：只保证通道和网页可用。板卡接线与「0 字节」归因走 `d21x-serial-link`，上板无输出根因走
`d21x-boot-diagnose`，烧录走 `d21x-image-burn`，批跑用例走 `d21x-case-run`。

排他事实：Windows COM 口一个进程打开后，XCOM / PuTTY / 任何脚本都打不开，硬开只会两边都失败。

## 输入 / 输出

- 输入：Windows 已登录未锁屏（端口枚举要求）；COM 号（默认 `COM5`，本机实测号，用 `BOARD_PORT` 覆盖）；
  波特率（默认 `115200`，`BOARD_BAUD`）；USB-TTL 适配器驱动已装。
- 输出：`$WINPUB\uartlog\`（默认 `C:\Users\Public\uartlog`）下的 `live.log`（全部收字节，16 MB 轮转）、
  `status.txt`（每 2 s 心跳：`open=` `bytes=` `lastrx=`）、`hub.pid`、`queue/*.cmd`（命令队列）；
  网页 `http://localhost:8765/`。
- 退出码：`serial doctor` 全绿 0，缺项 1；`serial send` 在 hub 未运行时 1，缺参数 2。
- **只开一个端口 8765**：看日志、关键词过滤、发命令、下载原始日志都在同一页。第二个网页端口是重复。

## 步骤

`S=<本 skill 目录>/scripts`（含 `serial`、`uart_web.py`、`serialhub.ps1`、`uarthub_task.ps1`、`wps`）。

1. **确认命令可用**：

   ```bash
   S=<本 skill 目录>/scripts
   chmod +x $S/serial $S/wps
   $S/serial doctor
   ```

   期望五项全绿：`wps` 可执行、`windows public` 可达、`hub 脚本` 已安装、端口枚举里有目标 COM、
   `hub 心跳` 为 alive 或明说未运行。`doctor` 与 `start` 会把两个 ps1 按**内容**同步到 `$WINPUB`，
   内容一致才跳过，因此不会留下过期副本。

2. **起通道**（连带起网页）：

   ```bash
   BOARD_PORT=COM5 $S/serial start      # 输出 http://localhost:8765/（例：COM5 为本机号）
   $S/serial status                     # open=1 bytes=N lastrx=HH:MM:SS + alive=1
   ```

   `open=0` 表示端口没开（没插 / 被占 / COM 号变了）；进程仍在跑并每 3 s 重连，插好后自动接上。

3. **网页上干活**：打开 `http://localhost:8765/`。顶栏是状态灯、跟随开关、关键词过滤、
   `下载日志`、`跳末尾`；底部输入框回车即发，↑↓ 翻历史。网页不占串口，它只往 `queue/` 写文件。

4. **命令行等价物**（agent 用这个，不点网页）：

   ```bash
   $S/serial send "help" "version"   # 每个参数一行命令
   $S/serial tail 200                # tail -F live.log
   $S/serial log                     # 打印日志绝对路径
   ```

5. **判活与三种「没数据」**：

   | 现象 | 含义 | 下一步 |
   |---|---|---|
   | `open=0` | 端口没开：没插 / 被占 / COM 号变了 | `serial doctor` 看枚举；`serial stop` 后重开 |
   | `open=1`，`bytes` 不增 | 对端没在发（没上电 / 没启动 / 对端 TX 没通） | 查电源与对端发送脚 |
   | `open=1`，`bytes` 增但 `send` 无回显 | 对端在发、收的方向断（对端 RX ↔ 适配器 TX） | 对调 TX/RX |

   `bytes` 是累计收字节，看是否增长，不看绝对值。

6. **适配器回环自测**（把适配器从板子上摘掉，TX 与 RX 两根杜邦头互插，GND 不用连）：

   ```bash
   $S/serial send "LOOPBACK1234" && sleep 2 && $S/serial tail 5 | grep LOOPBACK1234
   ```

   能原样收回 = 适配器 + 驱动 + COM 号全好，问题在板子或接线；收不回 = 适配器或驱动问题。

7. **换机器 / 换串口 / 换日志目录**：全部走环境变量，不改代码。

   | 变量 | 默认 | 作用 |
   |---|---|---|
   | `BOARD_PORT` | `COM5`（本机实测号） | hub 打开的 COM 号 |
   | `BOARD_BAUD` | `115200` | 波特率 |
   | `WINPUB` | `/mnt/c/Users/Public` | Windows 公共目录（ps1 与日志都在它下面） |
   | `UART_HUB_DIR` | `$WINPUB/uartlog` | 日志与队列目录（`uart_web.py` 也读这个变量） |

8. **网页开不了**：`$S/serial web 8765` 重开，失败看 `/tmp/uart_web.log`；端口被占改 `serial web 8888`。
   WSL2 的 localhost 会转发，Windows 浏览器开同一地址，不用改防火墙。

9. **腾口**：烧录或别的工具要独占时 `$S/serial stop`，用完再 `serial start`。
   hub 在跑时不要再启动 `msh_cmd.ps1` / `uartlog.ps1` / XCOM，它们会开失败或把 hub 顶掉。

10. **搬给同事**：只拷本 skill 目录，`serial doctor` 会自动在对方机器安装两个 ps1。
    别手改 `C:\Users\Public\serialhub.ps1`，那是安装副本，下次 `start` 会被覆盖回去。

## 验收

- `serial doctor` 退出码 0，五项全绿。
- `serial status` 打出 `open=1` 与 `alive=1`，对端有输出时 `bytes` 递增。
- 只有一个监听：`curl -s -o /dev/null -w '%{http_code}' http://localhost:8765/` 为 `200`，
  `ss -ltn | grep 7681` 无输出。
- 网页 Post `/send` 生效：发 `version` 后 `live.log` 出现 `[hub] >>> version` 与对端回显。
- 搬机器后重跑第 1、2 步通过，`$WINPUB` 下 ps1 与 `$S` 逐字节一致（`cmp -s` 返回 0）。
- 回归：`evals/serial-web-console/evals.json`。
