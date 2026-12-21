# nrfx SDK 家族规范

```yaml
---
applies_when: {sdk_family: nrfx}       # Nordic nrfx 驱动（nRF52/53 系列 SDK 集成）
levels: [L0]
source:
  - "nrfx 官方文档 / 源码（integration 层、templates 占位、nrfx_config 机制）"
  - "Nordic nRF5 SDK 文档 — 集成指南、glue 层要求"
  - "nRF52 Product Specification — 中断号表/POWER_CLOCK 共享中断"
verified_on: [nrf52832]
instantiated_by: [nrf52832]
---
```

## 规范主体

### 集成结构（三件套约定）

| 件 | 文件 | 职责 |
|---|---|---|
| 胶水层 | `sdk/nrfx_glue.h` | 临界区（`__disable_irq/__enable_irq`）、延时（`LOS_Udelay`）、板级桥接 |
| 驱动配置 | `sdk/nrfx_config/nrfx_config.h` | `NRFX_<DRV>_ENABLED` 开关集 + OH 兼容宏 |
| 编译规则 | `sdk/BUILD.gn` | static_library：驱动源 + mdk/system_nrf52.c（SystemInit）+ 原子操作 |

- `nrfx.h` 包含链：`nrfx.h → nrfx_glue.h / nrfx_config.h`；SDK `templates/` 下有空占位同名文件——**include_dirs 顺序必须自建目录在前**（nrfx_config > . > 驱动/hal/mdk/soc > templates）
- `integration/nrfx/` 目录依赖 n_log.h，非完整集成不引入
- SystemInit 由 startup 的 Reset_Handler 调用（mdk/system_nrf52.c：errata 修复 + 时钟配置），**不进 BoardInit**

### 驱动配置机制

1. **驱动源码整体被 `#if NRFX_CHECK(NRFX_xxx_ENABLED)` 包裹**：SDK 自带 config（`config/<chip>/config/sdk_config.h`）多数驱动默认 **0**（CLOCK/GPIOTE/UARTE 等，仅 POWER=1）
2. **ENABLED=0 时源文件仍编译但产出空 .o**——错误延迟到链接期：`undefined reference to nrfx_xxx_*`
3. 正确做法：**自建 nrfx_config.h**，所需驱动 ENABLED 置 1（按板级外设定制）
4. UARTE 与 UART 是两个驱动（UARTE 带 EasyDMA）——选型看芯片外设表
5. NRFX_LOG 默认走 n_log 体系，OH 集成一律 `NRFX_LOG_ENABLED 0`（免 n_log 依赖）

### OH 兼容宏（CMSIS 差异）

```c
#define CoreDebug DCB                                  // OH CMSIS 用 DCB 替代 CoreDebug
#define CoreDebug_DEMCR_TRCENA_Msk DCB_DEMCR_TRCENA_Msk
#define NRFX_LOG_ENABLED 0
```

（可放 nrfx_config.h 或 config.gni defines，任一即可，勿双处重复）

### 中断模型（nRF52 特有）

- **POWER 与 CLOCK 共享 POWER_CLOCK 向量**：两驱动都启用时，`nrfx_power_clock_irq_handler()` 是唯一公共入口（nrfx_power_clock.h 提供，内部再分发）；`nrfx_power_irq_handler`/`nrfx_clock_irq_handler` 此时**不是独立符号**
- 其他外设（GPIOTE/UARTE 等）一外设一向量，board.c 手动桥接：`void <IRQn>_IRQHandler(void) { nrfx_<drv>_irq_handler(); }`
- **禁走 `soc/nrfx_irqs.h` 宏绑定**：该头把驱动函数名宏替换为向量名——board.c 与 SDK 双重定义 + 递归死循环（两形态：编译期 multiple definition / 运行期跳自身）

### API 使用规范（ASSERT 全为运行时检查，编译零告警）

- `nrfx_<drv>_init(handler)` 的 handler **禁传 NULL**（内部 NRFX_ASSERT）
- 外设 `init` 与引脚级 `out_init/in_init` 是两层调用，缺引脚级即 ASSERT
- `*_enable()` 使能中断后**向量表必须有 handler**（否则触发进默认 `b .`）
- 时钟初始化完整序列：`nrfx_clock_init(handler)` → `nrfx_clock_enable()` → `lfclk/hfclk_start`——enable 漏调 = 中断未初始化

## 实例化（每芯片必填项）

| 变量 | 取值依据 |
|---|---|
| enabled_drivers | 板级外设清单 × nrfx 驱动目录 |
| oh_compat_macros | OH CMSIS 与 nrfx 差异（上表） |
| IRQ 桥接表 | 用到的驱动 × 其内部 irq_handler 名（读 SDK 头文件确认，注意共享中断） |
| cflags 平台宏 | -D<CHIP>_XXAA（nrf.h 依赖，芯片型号命名） |

芯片实例见 `cases/nrf52832/adaptation/import_kernel.md`（三件套 + BUILD.gn 完整版）。

## 陷阱签名（附表）

| 签名 | 指向 |
|---|---|
| `undefined reference to nrfx_*`（驱动符号） | ENABLED=0 空 .o（配置机制） |
| `undefined reference to n_log_*` | 未定义 NRFX_LOG_ENABLED=0 / 引入了 integration 层（集成结构） |
| 编译零告警但运行 ASSERT 死循环 | NULL handler / 缺引脚 init（API 规范） |
| 中断触发死机在 `b .` | enable 前未定义 handler（API 规范） |
| `multiple definition of …_IRQHandler` / 中断递归 | 胶水层含 nrfx_irqs.h（中断模型禁项） |
| config 宏全部未定义/驱动行为异常 | include_dirs 顺序错命中 templates 占位符（集成结构） |

## 已知例外

- 无 ENABLED 开关的模块（nrfx_systick 等）不受配置机制 1/2 影响
- nRF52 各型号（52832/52833/52840）机制一致，仅中断号表/外设集不同（读各自 Product Specification）；nrfx 大版本升级须复核 config 默认值与 integration 结构

## 验证

- `grep NRFX_<DRV>_ENABLED <自建 nrfx_config.h>` → 所需驱动均 =1
- 驱动 .o 非空、链接无 undefined reference
- `grep nrfx_irqs.h sdk/nrfx_glue.h` → 无输出（禁项）
- 首个中断触发后系统存活（handler 就位）

## 实例化偏差记录

（无。nrf52832 实例见 adaptation 与 issues；新 nrfx 大版本/新芯片在此登记偏差）
