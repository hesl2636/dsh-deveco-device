# OpenHarmony L0 链接脚本（generate_linker_script）

## 前置（开始前必须成立）

| 项 | 要求 |
|----|------|
| 前序任务 | `sdk_analysis` 已完成；**merge 额外需** `import_kernel` 已完成（SDK `.ld` 已复制到 soc 层） |
| YAML | `linker_script` + `mode_decision.linker_mode` + `porting_decision.heap_symbols` |
| 平台文档 | `cases/<chip>/platforms/<chip>.md` §链接脚本（内存地址/大小、heap/stack 值） |

## 模式路由

本文档是**模式路由入口**——按 `mode_decision.linker_mode` 路由：

| linker_mode | 执行文档 | 产物 |
|------------|---------|------|
| `generate` | [`linker_generate.md`](linker_generate.md) | 新建 `board/.../linker/<chip>.ld`（OH 全新写，不依赖 SDK `.ld`） |
| `merge` | [`linker_merge.md`](linker_merge.md) | **不新建 `.ld`**，`edit` SDK 原文件 `soc/.../sdk/<sdk_ld>`，注入 OH 段 |

> 选定模式后直接读对应执行文档的步骤执行。本文后续段（任务边界/红线/YAML 字段）是两模式共用概述，执行细节在各模式文档。

> `linker_mode` 与 `startup_mode` **联动**——由 `sdk_analysis` 的决策树统一决定
> （见 [`../prepare/decision_tree.md`](../prepare/decision_tree.md)）。

## 任务边界

| 改动 | 归属 |
|------|------|
| `.ld` 本身 | **本任务**（generate 新建 / merge 注入） |
| `config.gni` 的 `-T` | `import_kernel`（步骤 5/6：merge 在 SoC `board_config` 的 `ldflags`；generate 在 `board_ld_flags`） |
| `board_ld_flags` 其余项（架构标志 / libc / 入口 / 裁剪 / `--wrap`） | `import_kernel`（步骤 6，**一次成型**） |
| SDK `.ld` 的复制 | `import_kernel`（步骤 2） |

> 本任务**不写 `config.gni`**——只需保证 `.ld` 落在被 `-T` 引用的那个路径上。

## 实施红线

**两种模式共同**（架构差异值读 profile `linker` 块——下表标注 [ARM]/[rv32] 的项只在本架构成立）：

- **10 类 zinitcall 全部 KEEP**，4 个多词类**段名用点号**（`.zinitcall.sys.service0.init`），
  **符号名仍用下划线**（`__zinitcall_sys_service_start`）
- **[ARM] `.ARM.exidx` 单独一段** + `__exidx_start`/`__exidx_end`（回溯依赖）
- **[rv32] `.start.text` 与 `.interrupt.*` 必须 KEEP**（`_start`/`HalTrapVector` 所在段）
- **heap 符号名与 YAML `heap_symbols` 记录一致** + `ALIGN(0x40)`（`LOS_MemInit` 要求）
  - [ARM] `__heap_start`/`__heap_end`（end 语义）
  - [rv32] `__heap_start`/`__heap_size`（size 语义）
  - 或 SDK 自定义（从 SA 契约 `heap_symbols` 读）
- **stack 对齐与栈顶符号**：[ARM] `ALIGN(8)`+`_estack`；
  [rv32] `ALIGN(0x40)`+`__start_and_irq_stack_top`（另有 `__except_stack_top`）
- **`/DISCARD/`** 丢弃 `.comment` / `.note` / `.debug`（属性段名 [ARM] `.ARM.attributes` / [rv32] `.riscv.attributes`，按需）

**按模式分叉**：

| 红线 | generate | merge |
|------|---------|-------|
| `.data` 的 LMA | `> RAM AT> FLASH` + 拷贝源 `= LOADADDR(.data)`（符号名按 profile） | SDK 原版不改；仅符号名不同时加别名 |
| zinitcall / 架构必需段 / `/DISCARD/` | OH **全写** | **注入**到 SDK 段之间 |
| `.vectors` 等硬依赖段 | 无（新建） | **原样保留**（SDK reset_handler 拷贝循环引用它们） |
| heap | ≤32K 吃满余量：`.stack` 在 `.heap` 之前，`__heap_end = ORIGIN(RAM) + LENGTH(RAM)`（[rv32] `__heap_size` 同款）+ `ASSERT(heap ≥ oh_required_size)`；≥64K 定值 `_FIXED_HEAP_SIZE`（RAM 剩余作缓冲） | 沿用 SDK 堆模型（三种布局取法见 `linker_merge.md` 2e；缺堆上界的 SDK 自己补上界），堆栈不重叠；尺寸由产物侧核 |

## 从 YAML 读取的关键信息

| YAML 字段 | 用途 |
|-----------|------|
| `linker_script.memory_regions` | MEMORY 段的 flash/ram 地址和大小 |
| `linker_script.sdk_file` | merge 模式：SDK .ld 文件路径 |
| `linker_script.hard_dependent_sections` | SDK reset_handler 依赖的段（merge 保留原样） |
| `linker_script.oh_required_sections` | 需注入的 OH 段（.zinitcall/.ARM.exidx/.heap/DISCARD/） |
| `linker_script.symbol_aliases` | SDK→OH 符号别名 |
| `linker_script.sdk_heap_config` | heap 下限 `oh_required_size`（写进 `.ld` 的 `ASSERT`；generate/merge 同一条） |
| `linker_script.ram_budget` | `stack_size` + 性能段是否清空的依据 |
