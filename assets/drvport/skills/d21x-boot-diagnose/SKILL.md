---
name: "d21x-boot-diagnose"
description: "D21x 板子烧完固件后「没有任何输出」「卡在某一行不动」「shell 不响应」时的固定顺序定位： 先分「板子在不在发字节」，再分「发到哪一行停住」，最后分「pinmux 抢了 console / console 被用例占用 / 镜像坏 / 接线松」。含硬进 BROM 的两种办法与三条不能当证据的现象。 用户说「烧完没反应」「板子哑了」「卡在 Run APP」「串口一个字都不出」「是不是板子坏了」 「按了复位还是没输出」时使用。不烧录（走 d21x-image-burn）、不建通道（走 d21x-serial-link）、 不跑用例（走 d21x-case-run）。"
placeholder: false
---

# d21x-boot-diagnose（SK-27）— 上板无输出的定位

## 用途

把「没输出」拆成互斥的几类，每类一个可验证判据，**先证明板子在不在说话，再去改代码**。
本 skill 不改固件、不烧录，只产出「归到哪一类 + 证据」。

代价背景：这一层判断错一次，代价是多烧一轮（编 40 s + 烧 40 s + 起 55 s）再加一次人手按键。
2026-11-09 因为把「pinmux 抢了 console」当成「内核死机」，白烧了 4 轮。

## 输入 / 输出

- 输入：串口通道已建（`d21x-serial-link`）；本次烧的镜像路径与它的 defconfig 名；`upgcmd` 可用。
- 输出：一份归类结论，格式固定为三行：

  ```
  类别：A 有字节但停住 / B 零字节 / C 连 BROM 都不在
  证据：status.txt 快照 + live.log 最后 20 行 + upgcmd -l 输出
  下一步：<具体动作或「停止并升级」>
  ```

## 步骤

1. **取三个客观事实，不要先猜**：

   ```bash
   serial status                                  # open= / bytes= / lastrx=
   serial tail 200 | tr -d '\r' | tail -20         # 板子最后说了什么
   wps -Exe '<AiBurn>\upgcmd.exe' -l               # 有没有 Boot ROM (D21xB)
   ```

   先看 `bytes` 是否在增长（隔 10 s 再看一次）。**字节为零和字节不涨是两件事**：
   前者板子没说话，后者板子说完停了。

2. **分类 A：有启动日志，但停在某一行**。看停在哪：

   | 停的位置 | 归因 | 判据 |
   |---|---|---|
   | `Run APP` 之后一行没有 | **pinmux 把 UART0 的 TX/RX 复用走了**（console 哑） | `rg -n '"PA\.0"\|"PA\.1"' target/d21x/<board>/pinmux.c`，看这两脚是否被别的外设段占用 |
   | 启动早期（banner 都没打完） | 某个 `INIT_*_EXPORT` 里死循环或 hardfault | 二分 defconfig（见第 5 步） |
   | 完整启动日志后 `aic />` 不响应 | console 被用例占死 | 上一条命令是否是 `test_uart -p uart0` / `mtop` / `pm` / `test_video_layer` |

   A 类第一行的真实案例：`GPAI0=PA.0`、`GPAI1=PA.1` 正是 UART0 的 TX/RX，
   一开 `AIC_USING_GPAI0`，pinmux 把 PA.0 复用成模拟输入 → 现象与「内核卡死」一模一样：
   `727284 : Run APP` 后一行都没有。改用 GPAI2（PA.2）即恢复。详见 `references/cases.md` §1。

3. **分类 B：`bytes` 完全不增长**。按代价从低到高：

   | 检查 | 方法 | 结论 |
   |---|---|---|
   | 板子重启过没有 | 按一次 K1 | 出现启动日志 → 属 A 类，回第 2 步 |
   | 板 TX 那根通不通 | 摘掉适配器，白绿杜邦头互插，发 `LOOPBACK1234` | 能原样收回 → 适配器好，问题在板或线；收不回 → 先修适配器 |
   | 端口对不对 | `serial doctor` 看 PnP 枚举 | `open=0` 属通道问题，不属本 skill |
   | 镜像本身坏 | 硬进 BROM（第 4 步）后烧回已知可用镜像 | 能起 → 坏的是这一版镜像，回退再查 |

4. **分类 C：连 BROM 都进不去**（`upgcmd -l` 看不到 `Boot ROM`）。此时软件层已无手段：

   - 供电：板子是否由 USB0-DEVICE 供着、灯亮不亮；别同时接两个电源。
   - 线：换一根**数据线**（很多线只有电没有数据）。
   - 进 BROM 的两种办法，按可靠性排序：

     ```text
     办法 1（PA.0 短 GND，最稳）：杜邦线把 J1 pin5 短到 pin2(GND) → 按 K1 → 拔掉短接线
     办法 2（按键时序）：按住 K2 不放 → 点一下 K1 → 继续按住 K2 数 2 秒 → 松开 K2
     ```

     两种情况都必须「复位瞬间 PA.0 为低」，松手后立刻看 `upgcmd -l`。

   若 bootloader 编了 `CONFIG_AICUPG_FORCE_UPGRADE_SUPPORT=y`（开发默认），这两条都不用做：
   复位一次它自己会停在升级循环里等 USB，`upgcmd -l` 直接能看到设备。

   **为什么不能用 `serial send "aicupg"` 代替按键**：这条命令靠 UART0 的 RX 送进板子。
   一旦已烧的镜像把 PA.0/PA.1 复用给别的外设（典型是 `AIC_USING_GPAI0/1`），TX/RX 一起失效，
   命令必然发不进去，串口也收不到任何回显。判据：`serial send aicupg` 之后 `bytes` 不增长、
   `upgcmd -l` 仍看不到设备 → 直接走按键，别反复试。
   2026-11-11 实测踩中：烧进开了 GPAI 的镜像后，软进 BROM 全部失败，只能 K2→K1→K2。

5. **要二分固件时，一次只加一个/翻倍**，别信「编译通过就能跑」：

   | 阶 | 加什么 | 现象 |
   |---|---|---|
   | s1 | 1 个驱动 | 能起 → 继续翻倍 |
   | s2… | 2、4、8 个 | 哪阶起不来，元凶在该阶新增的那批里，再拆半 |
   | 判活 | `aic />` 出现 + `test_clock` 有回显 | 只看到启动日志不算活 |

   产物目录带 defconfig 后缀（`output/…_liteos_s1/images/`），取错目录会烧到上一个镜像，
   现象正是「能起但新命令不存在」。

6. **下面三条不能当证据**，用它们会把结论带偏：

   | 现象 | 为什么不能当证据 |
   |---|---|
   | 早期 `board.c` 里加的 `rt_kprintf` 没打印 | 那时 console 还没初始化，打印会丢；「没打印」≠「没执行」 |
   | `pin read PD.1` 读到 off | 读的是 `GEN_IN_STAT`，输出模式下恒为 off，不能判高低电平 |
   | `adc read <ch>` 挂住 shell | GPAI/PSADC 轮询模式下会等完成量；读数用 `test_gpai` / `test_psadc` |

## 验收

- 输出三段（类别 / 证据 / 下一步），类别只能是 A、B、C 之一。
- 证据含 `status.txt` 快照与 `live.log` 最后 20 行；进过 BROM 的附 `upgcmd -l` 输出。
- A 类结论必须指名具体引脚与占用它的外设段（给出 `pinmux.c` 行号），不写「可能是 pinmux 问题」。
- B 类在没有做过回环自测前，不得把原因归到镜像或驱动。
- 需要人按键/量电压时写「**停止并升级**」并给出具体动作，不自己在结论里假设已完成。
- 回归：`evals/d21x-boot-diagnose/evals.json`。

## 串口无输出且 WDT 未复位

1. 核对本批新启用驱动（如 RTP/触摸、GPIO、SDMC）的 pinmux。检查 `UART0_TX/RX`（`PA.0/PA.1`）和启动介质 `QSPI0`，尤其是 `irq_pin = 0` 误占 TX。确认受保护引脚被抢占时记为 `pinmux`。
2. 在无回显且 WDT 未复位时，先尝试盲发「回车、`aicupg`、回车」。记录 USB 升级设备是否出现及是否软进 BROM，用实际结果判断 shell 是否存活。
3. 多驱动合编出故障时，回到构建步骤做最小二分回退。先关闭本批约一半驱动编译开关并重建验证，再缩小到单个驱动；定位后专项修复。保留每次启用的驱动、镜像及观察结果。
