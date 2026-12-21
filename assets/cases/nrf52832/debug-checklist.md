# nrf52832 调试怀疑点排除表

> 通用怀疑点见 validate skill §怀疑点 grep 排除；此处只收 nRF52832 芯片专属。
> 案例晋升时，预防项凡可 grep 化必须追加行进此表。

## 怀疑点 grep 排除表

| # | 怀疑点 | 涉及任务 | grep 验证 | 排除条件 |
|---|--------|---------|-----------|---------|
| 1 | nrfx_glue.h 包含了 nrfx_irqs.h | import_kernel | `grep nrfx_irqs.h sdk/nrfx_glue.h` | 无输出（案例 nrfx-irqs-include） |
| 2 | nrfx 驱动 .o 为空（ENABLED=0） | import_kernel | `grep NRFX_CLOCK_ENABLED sdk/nrfx_config/nrfx_config.h` | =1（`_generic/sdk/nrfx.md`） |
| 3 | board.c 覆盖了 newlib 函数 | generate_kernel_init | `grep "void \*memcpy" device/board/nordic/nrf52832/liteos_m/src/board.c` | 无输出 |
| 4 | BUILD.gn 链接了 -lc | generate_kernel_init | `grep '"c"' device/board/nordic/nrf52832/liteos_m/BUILD.gn` | 无输出（案例 newlib-libc-invstate） |
| 5 | POWER_CLOCK_IRQHandler 缺失 | generate_kernel_init | `grep POWER_CLOCK device/board/nordic/nrf52832/liteos_m/src/board.c` | 有输出（案例 power-clock-deadloop） |
| 6 | board_ld_flags 缺 --wrap | generate_kernel_init | `grep "wrap=" device/board/nordic/nrf52832/liteos_m/config.gni` | 6 个 |
| 7 | target_config.h 缺红线宏 | generate_kernel_init | `grep USE_SYSTEM_DEFINED_INTERRUPT device/soc/nordic/nrf52832/liteos_m/target_config.h` | 有输出 |
| 8 | nrfx_clock_init 传了 NULL | generate_kernel_init | `grep "nrfx_clock_init" device/board/nordic/nrf52832/liteos_m/src/board.c` | 传入非空 handler（案例 clock-init-null-assert） |
| 9 | RTT 未初始化先 printf | generate_kernel_init | `grep -n "SEGGER_RTT_ConfigUpBuffer" device/board/nordic/nrf52832/liteos_m/src/board.c` | 出现在首次 printf 之前（案例 rtt-uninit-hardfault） |
| 10 | RTT LOCK 用了 CMSIS 函数 | generate_kernel_init | `grep "__get_PRIMASK" device/board/nordic/nrf52832/liteos_m/src/rtt/SEGGER_RTT_Conf.h` | 无输出（案例 rtt-lock-cmsis） |
| 11 | GPIOTE 引脚未 out_init | adapt_driver | `grep "nrfx_gpiote_out_init" device/board/nordic/nrf52832/liteos_m/src/board.c` | 有输出且先于 out_toggle（案例 gpiote-pin-uninitialized） |
| 12 | vendor BUILD.gn 有 deps | create_project | `grep deps vendor/nordic/nrf52832/BUILD.gn` | 无输出 |
| 13 | board BUILD.gn 缺 bsp_config deps | create_project | `grep bsp_config device/board/nordic/nrf52832/liteos_m/BUILD.gn` | 有输出 |

## 烧录

- JLink (SWD)，bin 直烧：`oh_jlink_flash(device="nrf52832", image="out/<product>/<product>/OHOS_Image.bin", interface="SWD", speed=4000, flashType="bin")`
- flash 基址 0x0，无需 hex 转换（基址≠0 的芯片见 `_generic/oh/build.md`）
- WSL2 无法直接访问 USB：`oh_jlink_flash` 内部经 `wslpath` 调 Windows JLink.exe，确认 `/proc/sys/fs/binfmt_misc/WSLInterop` 存在

## 日志采集

- RTT 实时流：`oh_l0_logs(source="rtt")`
- RTT buffer 4096（32K RAM 档芯片须降，见 `_generic/kernel/liteos-m.md`）
- BoardInit 中 `SEGGER_RTT_ConfigUpBuffer` 必须先于首次 printf（怀疑点 #9）
- UART 备用通道：CH340 串口
