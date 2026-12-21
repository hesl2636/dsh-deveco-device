# 板上用例清单与判据（D211DB-DEMO-V3-0，LiteOS-M / rtt2los）

> 本文件是数据表，`SKILL.md` 只讲怎么跑。命令名以板上 `help` 为准；
> 下面的判据串都是实测出现过的原文片段，可直接 `grep` 日志。

## 1 非交互批（不需要人、不需要对端）

| 用例 | 命令 | 判据串 |
|---|---|---|
| CMU 时钟 | `test_clock` | 打印 `osc32k` / `rtc` / `wdt` / `rc1m` 频率，数值在合理范围 |
| PSADC | `test_psadc` | 10 行列电压（实测 0.82–0.84 V）与温度 |
| TSEN | `test_tsen -m 0 -s 0` | 多点温度（实测 50.1–51.9 ℃） |
| CE | `test_ce all` | `AES-ECB-enc Test Success!` 与 `dec Test Success!` |
| DMA | `test_dma_memcpy 4096` | `DMA test succeed!` |
| RTC | `test_alarm 5` | 回调打印（`test_alarm_callback`） |
| HRTIMER | `test_hrtimer -m oneshot -c 0 -s 2 -u 3 -d` | `Elapsed 2000014 us`（2 s 误差 <100 µs） |
| WDT | `test_wdt -g` | `timeout:16`（只读；`-s N` 会真复位，需先停喂狗） |
| GPAI | `test_gpai -c 2 -n 5` | `GPAI voltage: 0.80xx v` / `ch2: 1xxx`（**必须 ch2 及以上**，ch0/ch1 抢 UART0） |
| SPI NAND | `mtd_nand id os` | `spinand_read_id() Id: 0x91c891c8` |
| SPI NAND 读 | `mtd_nand read os 0 0` | 按页 dump，页尾保留区可见 |
| SPI NAND 写 | `mtd_nand write data 30 0` | 速率行（实测 330 KB/s）+ 读回一致 |
| I2C 主机 | `i2c scan i2c3` | 扫到 `0x5D`（GT911） |
| I2C 读寄存器 | `i2c read16 i2c3 0x5d 0x8140 4` | `39 31 31 00`（ASCII `911`） |
| 文件系统写 | `fs write data/bt.txt 2048` | `write: 2048 byte … KB/s` |
| 文件系统读 | `fs read data/bt.txt` | `read: 2048 byte` |
| CRC32 | `file_crc32 data/bt.txt` | `crc32_val: 0x________ sizes: 2048` |
| ADC 框架 | `adc probe psadc` | `probe psadc success` |
| 显示 DE/FB | `disp_prop` | `mpp fb update disp prop` |
| EPWM | `epwm_status` | 通道表出现 `Up 25000000` |
| eFuse | `efuse dump 0 16` | 打印真实熔丝字节（非全 0/全 FF） |
| PM | `pm_dump` | `sleep:` / `run:` 两行 + 模块表（只读命令） |

## 2 交互批（要人、要对端、要线、要卡）

| 用例 | 命令 | 依赖 | 判据 |
|---|---|---|---|
| GPIO | `test_gpio -t 200 -i PD.4 -o PD.5` | PD.4↔PD.5 跳线 | 输入跟随输出电平翻转 |
| SD/MMC | `test_msc` | FAT32 SD 卡 | 卡容量/读写速率 |
| CTP | `test_touch gt911` | 手指点屏 + OH 释放设备 | 坐标打印（OH 独占时 `open device failed`） |
| I2C 从机 | `test_i2c_slave i2c3` | 主机端发数据 | 收到字节回显 |
| I2S/音频 | `test_i2s_loopback` | 回环线或喇叭 | 录放一致 |
| UART | `test_uart -p uart3` | PE.14↔PE.15 回环 | 自发自收字符一致；**绝不能 `-p uart0`**（=console，会占死，退出靠发 `exit`） |

## 3 接线清单（一次性插好，一批跑完）

| # | 动作 | 位置 | 解锁 |
|---|---|---|---|
| 1 | 杜邦线短接 PE.14 ↔ PE.15 | UART3 TX/RX（`pinmux.c`） | `test_uart -p uart3` |
| 2 | 杜邦线短接 PD.4 ↔ PD.5 | GPIO 排针 | `test_gpio` |
| 3 | 插 FAT32 SD 卡 | 顶部 TF CARD 座 | `test_msc` |
| 4 | 喇叭接 SPEAKER 或 I2S 回环 | 板左中 | `test_i2s_loopback` |
| 5 | CAN 对端节点 | — | `test_can`（台上通常没有，记 N/A） |

## 4 本板 N/A（不是驱动缺陷）

| 用例 | 依据 |
|---|---|
| `test_spi` | 只有 qspi0 且挂 SPI NAND，没有空闲 SPI 总线；`attach spi3` 无输出 |
| `test_multipwm` | 源码写死小牛板指示灯通道 6..11，本板只开 EPWM0 |
| `screen_register` | LVDS 接口不支持 `AICFB_GET_SCREENREG` |
| `test_video_layer` | 无摄像头/视频源，`read(0) return -1` |
| `test_multipwm`、`test_fb` 之外的显示类 | 需人眼看屏，用 launcher 是否 `OnForeground` 代替 |

## 5 噪声与危险命令

噪声（判 PASS/FAIL 前必须过滤）：

- `hal_spienc_attach_bus()79 SPI controller 0 not enable spienc`（SPIENC 未接总线）
- `rtt2los: mutex take/release in interrupt (fslock, caller 0x…)`（ISR 里打日志必然出现）
- `[hub HH:MM:SS] …`（hub 自己的标记）

占 console（只能放最后一轮）：

| 命令 | 行为 | 退出 |
|---|---|---|
| `test_uart -p uartX` | 独占该路 | 往那一路发 `exit` |
| `mtop` / `top` | 周期刷新 | 复位 |
| `pm` | 可能进 demo 循环 | 复位 |
| `test_video_layer` | 卡在 `vidbuf_read` | 复位 |

会崩溃（hardfault）：

- `mtd_nand id spinand0` —— 裸 MTD 设备名当分区名传；rtt2los 下类型不对的指针直接 hardfault，不返回错误码。
