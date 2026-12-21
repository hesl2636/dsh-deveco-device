# 已知限制与未闭合项（D211DB-DEMO-V3-0 / LiteOS-M）

> 每条都是实测结论，带判据。写进来的目的是别让下一个人重走一遍。

## 1 GPAI 抢 console（已修好，留档）

| 项 | 内容 |
|---|---|
| 旧症状 | 一开 `AIC_USING_GPAI0` 就卡在 `Run APP` 后一行没有：无输出、无 shell、无任何提示 |
| 真因 | `GPAI0 = PA.0`、`GPAI1 = PA.1`，正是 UART0 的 TX/RX；`pinmux.c` 把它们复用成模拟输入 → console 哑掉 |
| 修法 | 改用 `AIC_USING_GPAI2`（PA.2）+ `GPAI2_OBTAIN_DATA_BY_POLL` |
| 判据 | `test_gpai -c 2 -n 5` → `GPAI voltage: 0.8095 v` / `ch2: 1105` |
| 防呆 | `pinmux.c` 已加 `#if defined(AIC_USING_GPAI0) && defined(AIC_USING_UART0) → #error` |
| 附带坑 | `adc read <ch>` 在 GPAI 轮询模式下会挂住 shell；读数用 `test_gpai` |

同类风险：`PSADC0/PSADC1` 也占 PA.0/PA.1，但没有编译期守卫。

## 2 SPIENC 刷屏（已降噪，未接总线）

| 项 | 内容 |
|---|---|
| 症状 | 每秒十几行 `hal_spienc_attach_bus()79 SPI controller 0 not enable spienc` |
| 原因 | SPI 控制器没开 spienc 时上层周期重试 |
| 已做 | `hal_spienc.c` 加 `static int warned_not_enable`，只打一次；200 行日志内 0 次刷屏 |
| 遗留 | 功能本身没接总线；判日志前仍需过滤这一行（老镜像会有） |

## 3 WiFi（C9）：未通，根因已定位到 SDIO

| 项 | 结论 |
|---|---|
| 本板模组 | RTL8733（SDIO）；出厂配置里的 AIC8800DW 驱动与模组不符 |
| 换法（RTL） | `CONFIG_AIC_WLAN_REALTEK=y` + `CONFIG_AIC_USING_RTL8733_WLAN0=y` + `CONFIG_AIC_DEV_REALTEK_WLAN0_PWR_GPIO="PE.16"` |
| 编译硬要求 | `CONFIG_RT_WLAN_PROT_LWIP_PBUF_FORCE=y`，否则 `rt_realtek_api.c:26: #error` |
| 已修缺陷 | `realtek_wifi_drv.c` 电源脚初始化原被 `#ifndef RT_USING_LWIP` 包住（开 lwip 就永不上电）；且只设方向不设电平 |
| 已修冲突 | `pinmux.c` 的 PE.16/PE.17 原只在 `AIC_USING_CAN0` 段里；已加独立段复用为 GPIO |
| 仍未通 | `wifi scan` 恒 `error:-10`（-EINVAL）；`aic8800_test` 报 `SDIO driver aicwfsdio not register`；全日志无 SDIO 卡枚举 |
| 下一步 | 只能动硬件：量模组 VCC、按原理图确认接口（SDIO/USB/PCIe）、看丝印确认型号 |

两版实验镜像都留过档（RTL 版 / AIC8800 版）；`test_wifi` 命令在本镜像里不存在，用 `wifi` 命令族。

## 4 mbedtls：random 通，AES 走 AES_ALT 报错

| 项 | 内容 |
|---|---|
| 使能 | `CONFIG_LPKG_USING_MBEDTLS=y` |
| 命令名 | `mbedtls`（不是 `test_mbedtls`）：`sha512` / `aesctr` / `aescbc` / `aesgcm` / `random` / `all` |
| 实测 | `random` PASS；AES 报 `E/AES_ALT tshell: aes crypt ecb err` |
| 定性 | `test_ce all` 的 AES-ECB 是 PASS 的 → 属 mbedtls 的 `MBEDTLS_AES_ALT` 适配问题，不是 CE 驱动缺陷 |
| 绕开 | 要用 mbedtls 的 AES 就先关 `AES_ALT` 走软件实现 |

## 5 二进制层面的硬事实

| 现象 | 原因 |
|---|---|
| 传错设备名给 `mtd_nand` 直接 hardfault（`0x15151515` 之类 backtrace） | rtt2los 下类型不对的指针不会返回错误码，而是崩 |
| `pin read <输出脚>` 恒为 off | 读的是 `GEN_IN_STAT`，输出模式下无效；验证电平用万用表 |
| board.c 早期 `rt_kprintf` 打不出来 | 那时 console 未初始化，打印被丢弃；「没打印」≠「没执行」 |
