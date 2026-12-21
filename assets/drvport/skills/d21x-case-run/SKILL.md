---
name: "d21x-case-run"
description: "在已启动的 D21x 固件上用串口批量跑板上用例，按判据表判 PASS/FAIL 并把证据落到日志： 非交互批与交互批分开跑、console 独占命令排最后、三类噪声过滤、按字节偏移截取回显。 用户说「跑板上用例」「test_xxx 跑不起来」「板测回归」「把这些驱动验一遍」「用例 PASS 还是 FAIL」 「命令存在但没输出」时使用。不烧录（走 d21x-image-burn）、不建串口通道（走 d21x-serial-link）、 不定位「整机无输出」（走 d21x-boot-diagnose）、不改 defconfig（走 d21x-driver-port）。"
placeholder: false
---

# d21x-case-run（SK-26）— 上板用例批跑与判据

## 用途

通道通了、固件也起来了之后，**跑用例并判定结果**。本 skill 只回答「哪些用例过了、证据在哪」，
不解释为什么驱动不适配，也不碰固件本身。

一条铁律：**「命令没报错」不是 PASS**。每个用例有各自的成功标志（见 `references/commands.md` §2），
日志里没出现那条标志就不能写 PASS。

## hm2b 三层清单执行入口

D21x `cases` 在三层 Skill 的运行交接后使用本入口执行同镜像的同步 FinSH 清单。
启用 `evidence.migrationVerification` 的 run 必须按 `knowledge-base/atomic/native/evidence/migration-verification.md`
交接清单；缺清单时回 `build`，不可用固定 BSP 批跑替代。未启用三层验证的旧 run 沿用其原有流程。

从工作区根目录运行（Node.js，无额外依赖）：

```bash
node skills/d21x-case-run/scripts/run-verification-plan.mjs --run-id "$RUN_ID" --dry-run
# 仅在获得板测授权、cases 已激活、且持有本轮端口的 bench lock 后：
node skills/d21x-case-run/scripts/run-verification-plan.mjs --run-id "$RUN_ID" \
  --execute --lock-token "$BENCH_TOKEN" --hub-dir "$UART_HUB_DIR"
```

- 默认是只读预检：校验 `build.json` 绑定的镜像、三层清单、配置和链接证据，不读取 hub；输出计划，状态 `NOT_RUN`。
- 实跑使用已启动、**启用发送标记**的 serialhub。先排除并发终端/网页发命令，核对锁、COM/波特率和板上 `version`，
  再按内核 → 驱动 → OH 专项，最后执行终验镜像的产品 `Level1`；批次镜像不跑 Level1，`static` 不下发。
- 仅支持单条同步、非交互、会自行清理并返回 `aic />` 的串口命令。需要对端、手工操作、复位、多条命令清理或非串口执行器的用例，
  仍按 `cases` 交接由明确的执行能力取证，不用此入口替代。运行前按三层交接确认外设、过滤器与清理条件；脚本不猜测或代配。
- 按每条发送标记和返回提示符截取本次回显：原始字节单独留存；精确匹配用例成功行，检查失败行，遇超时、回显串用或镜像不符停止。
  相邻、同一命令的 Level1 条目允许共享一次执行日志，但每条都须有自己的成功行。`timeout_ms` 缺省 30000，可按清单调整。
- 输出 `logs/hm2b/<run_id>/cases-plan-*/result.json` 和独立日志。只在 `COMPLETE` 且证据复核通过时，将结果 `facts` 合并到 `cases.json`；
  脚本不生成 A/B 结果、不写正式门禁证据、不调用 submit、不烧写。失败返回非零，后续条目标记 `NOT_RUN`；超时后先人工确认 shell 恢复再重试。

`boardtest-run.sh` 仍是固定 BSP 批跑，不读取上述清单。

## 输入 / 输出

- 输入：hub 已跑且 `status.txt` 里 `open=1`；板上 shell 提示符 `aic />`；
  串口目录 `UART_HUB_DIR`（默认 `/mnt/c/Users/Public/uartlog`，公共目录，本机实测，可用
  `UART_HUB_DIR` 环境变量覆盖）。
- 输出：一份 `run-<MMDD-HHMM>.log`，格式为

  ```
  == 串口状态 2026-11-09 16:11:03
  pid=… open=1 bytes=… lastrx=…
  ##### test_ce all
  <该条命令的新增回显，已过滤噪声>
  ```

  默认落在 `docs/refs/boardtest-<MMDD>/`；证据目录约定见 `hm2b-workspace`。
- 退出码：0 跑完；1 hub 未就绪（一条没跑，日志里仍留状态头）；2 参数错。

## 步骤

1. **拿真实命令名**，别按目录名猜：

   ```bash
   serial send "help" && sleep 6 && serial tail 400 | grep -oE '^[a-z0-9_]+' | sort -u
   ```

   目录名与命令名对不上的至少四对：`test-dma/`→`test_dma_memcpy`、`test-spinand/`→`mtd_nand`、
   `test-crc32/`→`file_crc32`、`test-ctp/`→`test_touch`。猜名字只会得到 `command not found`。

2. **先跑非交互批**（不需要人、不需要对端）：

   ```bash
   <skill-dir>/scripts/boardtest-run.sh
   ```

   默认 21 条，覆盖时钟/采样/加密/DMA/RTC/定时器/看门狗/存储/文件系统/I2C/显示/电源。
   每条先记 `live.log` 字节偏移，发完只截新增部分——不会把上一条的输出串到这一条里。

3. **交互批单独一次跑完**（要线、要卡、要手指、要对端）：

   ```bash
   INTERACTIVE=1 <skill-dir>/scripts/boardtest-run.sh --port uart3
   ```

   顺序由脚本固定：GPIO（PD.4↔PD.5 短接）→ SD 卡 → 触摸 → I2C 从机 → I2S → `test_uart` → `exit`。
   缺件的那条会打错误，不影响后一条。

4. **判 PASS 对着判据表**（`references/commands.md` §2），把结论写进日志旁的结论段：
   每条一行 `命令 → PASS/FAIL/SKIP → 判据串`。判不了的写「命令存在、无判据」，不要猜。

5. **看起来失败但其实是环境问题的**，按下表定性，不要当成驱动缺陷：

   | 现象 | 定性 |
   |---|---|
   | `open device failed!` 而 `/dev` 里有该设备 | 设备被上层（OH 触摸链路）独占 |
   | `find uart4 failed!` | 用例默认端口与本板配置不符，用 `-p uart3` |
   | `Invalid channel No.6..11` | 用例写死了别家板卡的通道，本板只开 EPWM0 |
   | `no nand device found!` | 传的是裸设备名；`mtd_nand` 只认分区名（`spl/env/env_r/os/rodata/data`） |
   | `Please call ioctl API to get ADC data` | 驱动只支持 ioctl 取值，用 `test_psadc` 验 |

6. **噪声与阻塞先处理，别在日志里找证据**：

   - 过滤三类：`spienc_attach_bus`、`rtt2los: mutex`、`[hub …]`。脚本已内置 `NOISE`，可覆盖。
   - 四类命令会把 console 占死，只能放会话最后：`test_uart -p uartX`（发 `exit` 退）、
     `mtop`/`top`、`pm`、`test_video_layer`（后三个只能复位）。
   - 已知会 hardfault 的错误用法：`mtd_nand id spinand0`（裸 MTD 设备名当分区名）。崩了板子会自己重启，
     flash 不动，但这一轮证据作废。

## 验收

- 日志里每条 `##### cmd` 后都有回显段，或明确标 `SKIP` 并写原因（hub 未就绪/缺件）。
- 结论段每条命令一行，PASS 必须带判据串（例：`test_ce all → PASS → AES-ECB-enc Test Success!`）。
- 无输出/超时的条目写明「命令存在、无判据」或「用例与本板不匹配」，并给出依据（源码行或错误串）。
- 交互批在缺件时的失败，标为「环境受限」而不是驱动 FAIL。
- 回归：`evals/d21x-case-run/evals.json`。
