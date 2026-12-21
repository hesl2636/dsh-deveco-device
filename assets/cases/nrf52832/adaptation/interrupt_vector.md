# nrf52832 interrupt_vector（已跑通）

```yaml
---
chip: nrf52832
task: generate_interrupt_vector
mode: generate
---
```

## 概述

向量表外部中断按芯片中断号表排布（未使用中断占位）；nrfx 的 IRQ 绑定不走 nrfx_irqs.h 宏（会递归），在 board.c 手动桥接三条 handler。

## 路径基准

| 基准 | 路径（worktree 相对） | 复制语义 |
|---|---|---|
| 板级根 | `device/board/nordic/nrf52832/liteos_m/` | **替换** |

## 最终配置与代码

### 向量表外部中断部分

> 位置：板级 startup 汇编（板级根 `device/board/nordic/nrf52832/liteos_m/` 启动文件）

```asm
    /* 外部中断：按 nRF52832 中断号排布，未使用的中断也要占位 */
    .word POWER_CLOCK_IRQHandler    /* IRQ0 */
    .word RADIO_IRQHandler          /* IRQ1 */
    .word UARTE0_UART0_IRQHandler   /* IRQ2 */
    .word SPI0_TWI0_IRQHandler      /* IRQ3 */
    .word SPI1_TWI1_IRQHandler      /* IRQ4 */
    .word NFCT_IRQHandler           /* IRQ5 */
    .word GPIOTE_IRQHandler         /* IRQ6 */
    /* ... 其余按 nRF52832 Product Specification 中断号表 */
```

### IRQ handler 桥接

> 文件：`device/board/nordic/nrf52832/liteos_m/src/board.c`

```c
#include "nrfx_power_clock.h"

void POWER_CLOCK_IRQHandler(void) { nrfx_power_clock_irq_handler(); }
void GPIOTE_IRQHandler(void)      { nrfx_gpiote_irq_handler(); }
void UARTE0_UART0_IRQHandler(void){ nrfx_uarte_0_irq_handler(); }
```

- `nrfx_power_clock_irq_handler()` 由 nrfx 驱动内部实现（`NRFX_POWER_ENABLED=1` 且 `NRFX_CLOCK_ENABLED=1` 时存在），内部调 power 和 clock 的 handler
- 🚨 不要分别调 `nrfx_power_irq_handler()` / `nrfx_clock_irq_handler()`——两驱动都启用时它们不是独立符号
- 🚨 前提：nrfx_glue.h 不包含 soc/nrfx_irqs.h（案例 compile-nrfx-irqs-include）

## port-map（复制到其他芯片时必查）

| 项 | 本芯片值 | 复制后须重算依据 |
|---|---|---|
| 目录结构 | startup 汇编 + board.c 位于板级根（见路径基准） | 新芯片工程目录约定 |
| 外部中断号表 | 39 项（IRQ0 起） | 目标芯片 datasheet 中断号表，逐项排布 |
| 桥接 handler 集 | POWER_CLOCK / GPIOTE / UARTE0_UART0 三条 | BoardInit 用到的驱动 × SDK 内部 irq_handler 名（读目标 SDK 头文件确认） |
| 共享 IRQ 约定 | power+clock 共用 POWER_CLOCK（nrfx 特有） | 目标 SDK 的 IRQ 分配表——多数厂商 SDK 无共享 IRQ |

## 关联

- 案例：`../issues/compile-nrfx-irqs-include.md`（为什么手动桥接而非宏绑定）、`../issues/runtime-power-clock-deadloop.md`（缺 handler 的死循环形态）
