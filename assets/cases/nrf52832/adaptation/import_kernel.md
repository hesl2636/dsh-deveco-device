# nrf52832 import_kernel（已跑通）

```yaml
---
chip: nrf52832
task: import_kernel
mode: generate
---
```

## 概述

nrfx 以 generate 模式（OH-first）集成：自建 3 个文件挂接 SDK，不改动 SDK 本体。驱动按 BoardInit 外设清单启用，OH 兼容差异用宏吸收；SystemInit 由 startup 汇编调用，不经 BoardInit。

## 路径基准

| 基准 | 路径（worktree 相对） | 复制语义 |
|---|---|---|
| SDK 接入点（工程根自建） | `sdk/`（nrfx_glue.h / nrfx_config/ / BUILD.gn） | **替换**：新芯片按其 SDK 目录结构自建同级三件套 |
| SDK 本体 | `<SDK 路径>/nRF5_SDK_17.1.0/` | 只读引用，不改动 |
| 板级根 | `device/board/nordic/nrf52832/liteos_m/` | **替换** |

## 最终配置与代码

### SDK 集成三件套

> 位置：工程根 `sdk/`（自建三件套）

只需 3 个文件，不需要单独的 nrfx_log.h 或 sdk_config.h：

- `sdk/nrfx_glue.h` — 胶水层
- `sdk/nrfx_config/nrfx_config.h` — 驱动配置（所需驱动 ENABLED=1 + OH 兼容宏）
- `sdk/BUILD.gn` — 编译规则

🚨 禁止包含 `integration/nrfx/`（引入 n_log.h 依赖）。

### include_dirs 顺序

> 文件：`sdk/BUILD.gn`

nrfx.h 会 `#include <nrfx_glue.h>` 和 `<nrfx_config.h>`，SDK 在 `templates/` 中有空占位同名文件，顺序必须：

```
nrfx_config > . > SDK 驱动/hal/mdk/soc > templates
```

可以包含 `templates/`（不影响），但不要包含 `integration/nrfx/`。

### nrfx_glue.h 胶水层

> 文件：`sdk/nrfx_glue.h`

- 临界区用 `__disable_irq()` / `__enable_irq()`（CMSIS 内联函数；nrfx 临界区宏不保存状态，用 CMSIS 最简单。用 `LOS_IntLock`/`LOS_IntRestore` 亦可但无必要）
- 延时用 `LOS_Udelay()`
- 不需要 `#include "nrf.h"`（nrfx.h 包含链间接引入）
- 🚨 禁止包含 `#include <soc/nrfx_irqs.h>`（案例 compile-nrfx-irqs-include）

### nrfx_config.h 驱动配置 + OH 兼容宏

> 文件：`sdk/nrfx_config/nrfx_config.h`

不能直接复制 SDK 自带的 `config/nrf52832/config/sdk_config.h`——自建文件，所需驱动 `ENABLED` 置 1（🚨 默认 0 会产出空 .o，见 `_generic/sdk/nrfx.md`）。文件末尾追加：

```c
#define CoreDebug DCB                                  // OH CMSIS 用 DCB 替代 CoreDebug
#define CoreDebug_DEMCR_TRCENA_Msk DCB_DEMCR_TRCENA_Msk
#define NRFX_LOG_ENABLED 0                             // 禁 nrfx 日志，免依赖 n_log.h
```

所需驱动清单（按 BoardInit 外设定制）：clock、power、gpiote、uarte。

### SDK BUILD.gn：sources 与 cflags

> 文件：`sdk/BUILD.gn`

```gn
static_library("nrfx_sdk") {
  sources = [
    "nrfx_clock.c",        # 时钟驱动（BoardInit 启动外部 32MHz HFCLK）
    "nrfx_power.c",        # 电源驱动
    "nrfx_gpiote.c",       # GPIO 驱动（LED、按键）
    "nrfx_uarte.c",        # UART 驱动（带 EasyDMA，不是 nrfx_uart.c）
    "prs/nrfx_prs.c",      # 外设资源共享
    "soc/nrfx_atomic.c",   # 原子操作
    "mdk/system_nrf52.c",  # SystemInit 实现（errata 修复 + 时钟配置）
  ]
  cflags = [ "-DNRF52832_XXAA", "-DCoreDebug=DCB",
             "-DCoreDebug_DEMCR_TRCENA_Msk=DCB_DEMCR_TRCENA_Msk",
             "-fdata-sections", "-ffunction-sections" ]
}
```

- 不需要 `import("//kernel/liteos_m/liteos.gni")`，不需要 `config("public")`（板级 BUILD.gn 处理）
- `NRFX_LOG_ENABLED=0` 已在 nrfx_config.h 定义，不进 cflags

### SystemInit 调用位置

> 位置：板级 startup 汇编（见 `interrupt_vector.md`）

startup 汇编 Reset_Handler 中调用（`bl SystemInit` → `bl main`），**不在 BoardInit 中调用**。

## port-map（复制到其他芯片时必查）

| 项 | 本芯片值 | 复制后须重算依据 |
|---|---|---|
| 目录结构 | sdk/ 三件套 + 板级根（见路径基准） | 新芯片工程目录约定 + SDK 目录结构 |
| SDK 驱动清单（sources + ENABLED） | clock / power / gpiote / uarte + prs + atomic | BoardInit 外设清单 × 目标 SDK 驱动目录 |
| OH 兼容宏 | CoreDebug=DCB ×2、NRFX_LOG_ENABLED=0 | OH CMSIS 与目标 SDK 差异 |
| cflags 平台宏 | -DNRF52832_XXAA | 芯片型号宏（nrf.h 依赖） |
| sdk sources 文件路径 | 上列 7 文件 | 目标 SDK 版本目录结构 |
| include_dirs 顺序 | nrfx_config > . > drivers > templates | SDK templates 占位符位置 |

## 关联

- 泛化卡：`_generic/sdk/nrfx.md`（ENABLED 默认值陷阱与 include 链纪律的完整不变量）
- 案例：`../issues/compile-nrfx-irqs-include.md`（nrfx_irqs.h 包含陷阱——本文件 §nrfx_glue.h 禁含项的根因）
