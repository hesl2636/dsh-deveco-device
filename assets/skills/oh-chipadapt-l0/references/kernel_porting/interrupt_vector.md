# OpenHarmony L0 启动代码（generate_interrupt_vector）

## 前置（开始前必须成立）

| 项 | 要求 |
|----|------|
| 前序任务 | `sdk_analysis` 已完成；`generate_linker_script` 已完成（`.ld` 符号与段定义就绪） |
| YAML | `startup_code`（handler 清单在 `startup_code.weak_mechanism.handlers`）+ `mode_decision.startup_mode` |
| 平台文档 | `cases/<chip>/platforms/<chip>.md` §中断与启动（**外部中断号表**） |

## 模式路由

本文档是**模式路由入口**——按 `mode_decision.startup_mode` + `TaskContext.arch` 前缀二维路由：

| startup_mode | arch | 执行文档 | 产物 | 本任务改 `BUILD.gn`？ |
|---|---|---|---|---|
| `generate` | cortex-m* | [`interrupt_vector_generate.md`](interrupt_vector_generate.md) | 新建 `startup_<chip>.S` | **否** |
| `merge` | cortex-m* | [`interrupt_vector_merge.md`](interrupt_vector_merge.md) | 新建 `oh_exception_handlers.c` | **否** |
| `generate` | rv32* | [`interrupt_vector_riscv.md`](interrupt_vector_riscv.md) | 按 `arch_source` 定（仅 in_tree 有产物） | **否** |
| `merge` | rv32* | [`interrupt_vector_riscv.md`](interrupt_vector_riscv.md) | 按 `arch_source` 定（in_tree 有胶水；sdk 零产物核对） | **否** |

> 选定执行文档后直接跳转。本文后续 cortex-m 桥接与红线在 generate/merge 文档内有详述；rv32 路由到 interrupt_vector_riscv.md 后无需回看本文。

**cortex-m 两种模式都需要 PendSV 桥接**——LiteOS-M 的上下文切换函数叫 `HalPendSV`
（在 `los_dispatch.S`），而 CMSIS 向量表期望 `PendSV_Handler`，两者名字不同：

- **generate**：在 `.S` 里直接定义 `PendSV_Handler`（汇编 `ldr+bx HalPendSV`）
- **merge**：在 `oh_exception_handlers.c` 里定义（C `naked` + `ldr+bx HalPendSV`），用强符号覆盖 SDK 的 weak

> 所有 RTOS 适配 Cortex-M 的通用做法——FreeRTOS 叫 Indirect Routing
> （`PendSV_Handler → xPortPendSVHandler`），LiteOS-M 同理。
> **映射真源**＝profile `interrupt.handler_bridge`（cortex-m.yml：
> PendSV→HalPendSV / SysTick→OsTickHandler / HardFault→HalExcHardFault…；
> DebugMon 不跳转）。逐芯片的实测名仍从 YAML 契约 `handlers[]` 读（大小写敏感）。

**riscv32 无桥接**——单 trap 入口（`mtvec` 直指内核 `HalTrapVector`），不存在
"向量表期望名 ≠ 内核函数名"问题。产物按 `arch_source` 分叉：
in_tree 建板级胶水 `riscv_hal.c` + `asm/soc.h`；sdk 零产物只核对。
详见 [`interrupt_vector_riscv.md`](interrupt_vector_riscv.md)。

## 任务边界

**本任务的唯一产物是路由表里列出的那些文件**（`.S` / `.c` / `asm/soc.h`）——**不改任何 `BUILD.gn`**：

| 改动 | 归属 |
|------|------|
| 产物挂进构建 | `generate_kernel_init`（`kernel_adapt/BUILD.gn` 统一挂载；generate 的 `.S` 走 board `liteos_m/BUILD.gn` 的挂载清单；riscv32 的 `riscv_hal.c` 亦然） |
| 启动文件模块加 `-fno-stack-protector` | `import_kernel`（步骤 4；仅 cortex-m merge——naked 函数所在模块） |
| `-e` 入口符号（仅 cortex-m generate） | `import_kernel`（步骤 6 的 `board_ld_flags`；riscv32 由 `.ld` 的 `ENTRY(_start)` 承担，无需 `-e`） |

> 越权注册的后果：跨文件夹 `../../` 相对路径易错 + 与 GKI 重复注册 → `multiple definition`。

## 实施红线

- **[cortex-m] 异常 handler 必须跳 LiteOS-M 函数**：`PendSV→HalPendSV`、
  `SysTick→OsTickHandler`、`HardFault→HalExcHardFault`…
  （清单从 YAML `handlers` 读，**函数名含大小写逐字照抄**，不按风格猜）
- **[cortex-m] 跳转用 `ldr` + `bx`**，不用 `b`
- **[cortex-m] 桥接目标必须在内核源码里真实存在**——幻觉名（如 `HalExcEntry`）只在链接期才炸
- **[cortex-m] `.thumb_func`（仅 generate）**：GAS 不自动设 Thumb bit，缺 bit0 → INVSTATE HardFault；merge 由 C 编译器保证
- **[cortex-m] `DebugMon_Handler` 不跳转**：cortex-m4 没有 `HalExcDebugMon`，保留死循环
- **[cortex-m] `LOSCFG_USE_SYSTEM_DEFINED_INTERRUPT = 0`**（理由见 [`../prepare/decision_tree.md`](../prepare/decision_tree.md) §LOSCFG_USE_SYSTEM_DEFINED_INTERRUPT）
- **[riscv32] 红线见 [`interrupt_vector_riscv.md`](interrupt_vector_riscv.md)**
  （`mtvec` direct mode + 4 字节对齐；`gp` 必须 `.option norelax`；
  `HalIrqEnable`/`HalIrqDisable`/`HalSetLocalInterPri` 三函数是内核硬依赖）
