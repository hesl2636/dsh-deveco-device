# Kconfig / SConscript 门控坑与开关查法

## 1 查开关的顺序

```bash
# 父开关（AIC_USING_<X>）——它会 select 驱动开关
rg -n "config AIC_USING_<X>" bsp/Kconfig bsp/artinchip/sys/d21x/Kconfig.chip target/d21x/common/Kconfig.board
# 驱动开关 / 用例开关
rg -n "config AIC_<X>_(DRV|DRV_TEST|TEST)" --glob 'Kconfig*' .
# 用例门控（编译看 SConscript，不看 Kconfig）
grep -o "GetDepend('[A-Z0-9_]*')" bsp/examples/test-<x>/SConscript
```

开关名一律先查再写。写一个 Kconfig 里不存在的符号，kconfig 只 warning 后丢弃，现象是
**「编过了但开关没生效」**，比报错更难查。

## 2 实测坑表

| 坑 | 现象 | 修法 |
|---|---|---|
| 新 defconfig 第 1 行 | 构建「成功」但开关全被重置回产品配置 | `CONFIG_PRJ_DEFCONFIG_FILENAME` 必须等于自己的文件名；`aic_build.py` 每次 scons 都 re-apply |
| 父子两层开关 | `AIC_USING_GPAI0=y` 静默无效 | 先开父开关 `CONFIG_AIC_USING_GPAI=y`（它在 `menu ... depends on` 里） |
| 用例门控不在 Kconfig | `AIC_SPINAND_DRV_TEST=y` 不编 `test-spinand` | 按 `SConscript` 的 `GetDepend` 开：`RT_USING_MTD_NAND && RT_MTD_NAND_DEBUG` |
| 符号名与目录名不同 | 以为 `AIC_EPWM_TEST` 能编 `test-multipwm` | 真实门控是 `AIC_PWM_TEST`；`AIC_EPWM_DRV_TEST` 是无定义的死符号 |
| utest | `#error "RT_CONSOLEBUF_SIZE is less than 256"` | `CONFIG_RT_CONSOLEBUF_SIZE=256` |
| hwcrypto | `undefined reference to rt_hwcrypto_*` | 除 `RT_USING_HWCRYPTO` 外还要开 `RT_HWCRYPTO_USING_AES/AES_ECB/AES_CBC/MD5/SHA1/SHA2` |
| DVP | `undefined reference to vin_vb_show_info` | 开 `CONFIG_AIC_MPP_VIN=y`（`packages/artinchip/mpp/SConscript:211`） |
| DVP 用例 | `'CAMERA_DEV_NAME' undeclared` | 板卡无摄像头时不编 `test-dvp`，只保留驱动 |
| PM 用例 | `touch_input.cpp: undefined reference to OHOS::pm_event` | 测试配置关 `AIC_PM_DEMO`/`AIC_PM_TEST`；PM 驱动本身可编 |
| 白名单 | 想「全部打开」会连板卡无硬件的用例一起编坏 | 板卡无的 7 类只开驱动、不开用例（见 §3） |

## 3 板卡可用性（D211DB-DEMO-V3-0）

| 分类 | 驱动 |
|---|---|
| 可用（无需外设） | gpio、dma、rtc、wdt、hrtimer、clock、ce、mbedtls、tsen、psadc、gpai(≥2)、display/fb、qspi、spinand、sdc、uart、i2c、ge、ve |
| 需接线/外设 | can（对端）、audio/i2s（回环或喇叭）、uart 回环（PE.14↔PE.15）、gpio 跳线（PD.4↔PD.5）、sdc（SD 卡）、mac（网线） |
| 板卡无硬件 | camera、dvp、cap、cir、qep、rtp、keyadc、spinor |

## 4 引脚级门控

`pinmux.c` 里同一引脚可能出现在多个 `#ifdef` 段，后写覆盖先写。开外设前先查它占哪几脚：

```bash
rg -n '"PA\.0"|"PA\.1"|"PE\.16"' target/d21x/<board>/pinmux.c
```

已知冲突：

| 引脚 | 冲突方 | 后果 |
|---|---|---|
| PA.0 / PA.1 | UART0（console）↔ GPAI0/GPAI1 ↔ PSADC0/PSADC1 | console 哑掉：启动日志停在 `Run APP`，无 shell |
| PE.16 / PE.17 | CAN0 段 ↔ WLAN 电源脚 | 开 CAN0 就没 WiFi 电源 |

`pinmux.c` 已对 GPAI0/GPAI1 + UART0 加 `#error` 防呆；PSADC0/PSADC1 同样的坑还没有守卫。
