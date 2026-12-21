# 上板无输出的实测案例集

> 每条都是本板（D211DB-DEMO-V3-0，rtt2los）真实发生过的，含误判方向。写进来是为了让下一个人少烧几轮。

## 1 GPAI 抢走 console（最贵的一次误判）

| 项 | 内容 |
|---|---|
| 症状 | 烧完全开的 drvtest 镜像后，串口停在 `727284 : Run APP`，之后**一行输出都没有**，没有 shell |
| 当时的误判 | 「内核早期死机」「驱动初始化崩了」，于是开始按驱动二分，白烧 4 轮 |
| 真因 | `pinmux.c` 的 `#ifdef AIC_USING_GPAI0` 段把 **PA.0** 复用成模拟输入，而 PA.0 就是 UART0 的 TX |
| 为什么像死机 | console 哑了以后，板子其实一直在跑，只是它说的话没人收得到 |
| 关联引脚 | `GPAI0=PA.0`、`GPAI1=PA.1`，正好是 UART0 的 TX/RX |
| 修法 | 改用 `AIC_USING_GPAI2`（PA.2）+ `GPAI2_OBTAIN_DATA_BY_POLL`，`test_gpai -c 2 -n 5` → `0.8095 v` / `ch2 1105` |
| 防呆 | `pinmux.c` 已加 `#if defined(AIC_USING_GPAI0) && defined(AIC_USING_UART0) → #error`，再开就编不过 |
| 通用判据 | 现象「Run APP 后一行没有」+ 源码里存在把 `PA.0`/`PA.1` 复用到别的功能的段 → 先怀疑 console 被抢，不要先二分驱动 |

## 2 白线松：0 字节，但板子在跑

| 项 | 内容 |
|---|---|
| 症状 | 烧录报 SUCCESS，串口 0 字节，USB 也没有 ArtInChip 设备 |
| 当时的分叉 | ① 固件起不来 ② 板 TX 那根没通 —— 两者现象完全相同 |
| 定性手段 | 硬进 BROM 后 `upgcmd -l` 看到 `Boot ROM (D21xB)` → 板子活着，USB 通路好；再回环自测证明适配器好 → 只剩白线 |
| 教训 | RT-Thread 镜像**没有 adb**，别拿「USB 上没有设备」当板子死的判据；唯一窗口是那根白线 |
| 复现自测 | 摘掉板端两根，互插，`serial send "LOOPBACK1234"` 能原样收回 |

## 3 console 被用例占死

| 命令 | 现象 | 退出 |
|---|---|---|
| `test_uart -p uart0` | uart0 就是 console，用例独占它：发什么都只回显、不执行 | 往串口发 `exit`，用例内部 `strstr(str_buf,"exit")` 命中后打 `Bye` + `test_uart exit` |
| `mtop` / `top` | 周期刷新不返回 | 只能 K1 复位 |
| `pm` | 可能进 demo 循环 | 只能 K1 复位 |
| `test_video_layer` | 无视频源时卡在 `vidbuf_read` | 只能 K1 复位 |

判据：`bytes` 仍在增长，但 `serial send "test_clock"` 无回显 → 是 console 被占，不是通道坏。
第一次靠 `exit` 救回来过，第二次没救回来（用例已经进到更深的循环），所以这四类命令一律排最后跑。

## 4 早期打印会丢

`board.c` 的 `aic_hw_board_init()` 里加 `rt_kprintf` 验证「有没有执行到」—— 打印不出来。
原因是那时 console 还没初始化，输出被丢弃。**「没打印」不能证明「没执行」**；
要证明执行过，改成拉 GPIO 或用串口寄存器直写，或者把验证点后移到 `INIT_APP_EXPORT`。

## 5 `pin read` 不能当电平证据

`pin read PD.1` 读的是 `GEN_IN_STAT`，输出模式下恒为 off。
验证「WiFi 电源脚有没有拉高」用 `pin mode` 看方向 + 万用表量实际电压；
靠 `pin read` 得到「没拉高」的结论是错的。

## 6 硬进 BROM 的两种办法

```text
办法 1（最稳）：J1 pin5（PA.0）用杜邦线短到 pin2（GND）→ 按 K1 → 拔掉短接线
办法 2（按键）：按住 K2 不放 → 点一下 K1 → 继续按住 K2 数 2 秒 → 松开 K2
```

两种情况都必须让 PA.0 在复位瞬间为低。进不去时按「供电 → 换数据线 → 再试」顺序排查，
不要连续烧写；`upgcmd -l` 只用来确认设备在不在，**不能用它烧写**（见 d21x-image-burn 的能力边界）。

## 7 副作用：碰线会把板子带进升级模式

动线时 PA.0 被拉到地，复位瞬间就进 BROM。现象是 shell 消失、Windows 侧出现
`ArtInChip Device VID_33C3:6677`。这不是坏板，重烧一版可用镜像即可。
判断依据：设备管理器出现 `VID_33C3:6677`（BROM）而不是 `VID_18D1`（Linux adb）。

## 串口无输出且 WDT 未复位

1. 核对本批新启用驱动（如 RTP/触摸、GPIO、SDMC）的 pinmux。检查 `UART0_TX/RX`（`PA.0/PA.1`）和启动介质 `QSPI0`，尤其是 `irq_pin = 0` 误占 TX。确认受保护引脚被抢占时记为 `pinmux`。
2. 在无回显且 WDT 未复位时，先尝试盲发「回车、`aicupg`、回车」。记录 USB 升级设备是否出现及是否软进 BROM，用实际结果判断 shell 是否存活。
3. 多驱动合编出故障时，回到构建步骤做最小二分回退。先关闭本批约一半驱动编译开关并重建验证，再缩小到单个驱动；定位后专项修复。保留每次启用的驱动、镜像及观察结果。
