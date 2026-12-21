# nrfx_glue.h 包含 nrfx_irqs.h 导致 IRQ handler 递归/重复定义

```yaml
---
signature:
  - "multiple definition of `POWER_CLOCK_IRQHandler`"
  - "undefined reference to `nrfx_power_clock_irq_handler`"
  - "中断触发后死循环（POWER_CLOCK/GPIOTE 场景）"
chip: nrf52832
phase: compile
levels: [L0]
task: import_kernel
arch: [cortex-m]
sdk_family: [nrfx]
layer: sdk-glue
verified_on: nrf52832
---
```

## 症状

编译期：`multiple definition of POWER_CLOCK_IRQHandler`（board.c 与 nrfx 驱动符号冲突）；
或运行期：中断触发后跳转自身，死循环。

## 根因（≤3 行）

`nrfx_glue.h` 中 `#include <soc/nrfx_irqs.h>`，该头文件的宏（如 `#define nrfx_power_clock_irq_handler POWER_CLOCK_IRQHandler`）把 nrfx 驱动源码中的函数名替换为向量表中断号名。导致 board.c 的 handler 与 SDK 生成的符号重复定义；移除 board.c 的 handler 后则 handler 调用自身（递归）。

## 修复（可直接执行）

删除 `sdk/nrfx_glue.h` 中的 `#include <soc/nrfx_irqs.h>`，IRQ 绑定改在 board.c 手动桥接：

```c
#include "nrfx_power_clock.h"
void POWER_CLOCK_IRQHandler(void) { nrfx_power_clock_irq_handler(); }
```

## 验证

`grep nrfx_irqs.h sdk/nrfx_glue.h` → 无输出；重编无 multiple definition。

## 预防

胶水层禁含 nrfx_irqs.h。

## 关联

- 泛化：`_generic/sdk/nrfx.md`（nrfx 家族 include 链纪律）
- 关联案例：`runtime-power-clock-deadloop.md`（本案例去掉 board.c handler 后的运行期形态）
