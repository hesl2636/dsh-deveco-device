# POWER_CLOCK 中断缺 handler：上电死机在 `b .`

```yaml
---
signature:
  - "上电死机，halt 见 PC 停在启动文件默认 handler（b . 指令）"
  - "nrfx_clock_enable 后系统无响应"
chip: nrf52832
phase: runtime
levels: [L0]
task: generate_kernel_init
arch: [cortex-m]
sdk_family: [nrfx]
layer: sdk-glue
verified_on: nrf52832
---
```

## 症状

上电死机。JLink halt 可见 PC 停在启动文件默认中断处理（`b .` 死循环指令）。

## 根因（≤3 行）

`nrfx_clock_enable()` 已使能 POWER_CLOCK 中断；C 文件中未定义 `POWER_CLOCK_IRQHandler`，中断触发时跳到启动文件的默认 weak 处理（`b .` 死循环）。

## 修复（可直接执行）

board.c 中 `#include "nrfx_power_clock.h"` 并定义：

```c
void POWER_CLOCK_IRQHandler(void) { nrfx_power_clock_irq_handler(); }
```

不要分别调 `nrfx_power_irq_handler()` 和 `nrfx_clock_irq_handler()`——两驱动都启用时它们不是独立符号。

## 验证

`grep POWER_CLOCK device/board/nordic/nrf52832/liteos_m/src/board.c` → 有输出；上电跑通启动序列。

## 预防

凡 `nrfx_xxx_enable()` 使能中断的驱动，board.c 必须有对应向量表 handler 桥接。

## 关联

- 关联案例：`compile-nrfx-irqs-include.md`（本案例的错误修法——靠包含 nrfx_irqs.h 自动绑定——会掉进递归坑）
