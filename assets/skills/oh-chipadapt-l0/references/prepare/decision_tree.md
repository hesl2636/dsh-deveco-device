# 适配模式决策树

本文档定义 sdk_analysis 任务的适配模式决策逻辑。

## 两种模式

| 模式 | SDK 启动代码 | .ld 基础 | handler 桥接 | 适用场景 |
|------|------------|---------|-------------|---------|
| generate | 不用，全新写 | OH 全新写 | 在 .S 中直接定义 | SDK 简单 / oh_preferred / auto 且 SDK 无 weak |
| merge | 原样编译 | edit SDK .ld 原文件 | 创建 oh_exception_handlers.c | SDK 复杂 / sdk_required / auto 且 SDK 有 weak |

> **"handler 桥接"一列仅对 cortex-m 成立**（hardware_vector_table 模型：向量表期望名 ≠ 内核函数名）；桥接机制见 [`interrupt_vector.md`](../kernel_porting/interrupt_vector.md)。
> **riscv32 无桥接**——单 trap 入口（`mtvec → HalTrapVector`），merge 的产物只是"把 SDK 启动的 `mtvec` 指向内核 `HalTrapVector`"（1–2 步，无 `oh_exception_handlers.c`）；generate 写 `los_start.S`。两模式的取舍逻辑（SDK 启动可用性 / 侵入度）对两架构通用。

## 输入

决策树有一个业务输入 + 一个技术输入：

| 输入 | 来源 | 内容 |
|------|------|------|
| 业务约束 | task-intake 的 `sdk_startup_policy` | 用户凭常识回答的业务决策 |
| 技术分析 | sdk-analysis 步骤 3/4 | SDK 代码分析得出的技术事实 |

## 决策树

### 第一步：读取业务约束

```
读取 task-intake 的 sdk_startup_policy：
  ├─ sdk_required → merge（跳到第二步 B）
  ├─ oh_preferred → generate（跳到第二步 C）
  └─ auto → 走完整技术决策（跳到第一步 A）
```

### 第一步 A：完整技术决策（auto 模式）

```
1. SDK 启动代码是否存在且可用？
   ├─ 否 → generate
   └─ 是 → 2. SDK 有 weak 机制（coverage: full 或 partial）？
       ├─ 否（none）→ generate（重写更简洁，无需 patch SDK）
       └─ 是 → merge（SDK 启动代码可用 + weak 机制让 handler 桥接可行）

   → 跳到第三步检测冲突
```

> auto 模式基于技术事实决策——SDK 启动代码能不能用、有没有 weak 机制。不引入 RAM 预算选择（merge edit SDK .ld 时可以按需清空性能段，不需要独立模式）。

### 第二步 B：强制 SDK-first（sdk_required → merge）

```
startup_mode: merge, linker_mode: merge

SDK 启动代码原样编译、链接脚本直接 edit SDK .ld 注入 OH 段、
创建 oh_exception_handlers.c 桥接异常 handler 到 LiteOS-M。

如果 SDK 无 weak 机制（coverage: none），handler 桥接需要 patch SDK 文件
（修改 SDK 启动代码中的 handler 函数体为 ldr+bx）。
记录 conflict=warning。

→ 跳到第三步检测冲突
```

### 第二步 C：强制 OH-first（oh_preferred → generate）

```
startup_mode: generate, linker_mode: generate

不使用 SDK 启动代码和 .ld，全新写 startup_<chip>.S + linker/<chip>.ld。

如果 SDK .ld 有硬依赖段（reset_handler 引用的 .vectors/.ramtext 等），
generate 模式不需要这些段（OH 自己的 reset_handler 不引用 SDK 段）。
但如果 SDK 预编译库的代码内部跳转到这些段地址，可能产生运行时问题。
记录 conflict=warning。

→ 跳到第三步检测冲突
```

### 第三步：冲突检测

```
冲突类型：

error（阻塞，用 `ask_user_question` 工具向用户确认）：
  - sdk_required + SDK 启动代码不可用

warning（不阻塞，但记录）：
  - sdk_required + SDK 无 weak（需 patch SDK 文件）
  - oh_preferred + SDK 预编译库有硬依赖段（可能运行时问题）

none（正常）：
  - 无冲突
```

## 决策结果产出

```yaml
mode_decision:
  startup_mode: <generate | merge>
  linker_mode: <generate | merge>
  conflicts: <none | warning | error>
  reason: <跨 section 综合推理链 + 冲突说明>
```

> `reason` 是跨 startup_code + linker_script + ram_budget 的综合推理，不属于任何单一 section。
> - conflicts=none：reason 写完整决策路径（如"SDK 启动可用 + weak full + 有硬依赖段 → merge，RAM 紧张清空性能段"）
> - conflicts=warning：reason 需包含冲突原因和影响（如"sdk_required → merge，但 SDK 无 weak 机制，handler 桥接需 patch SDK 启动代码"）
> - conflicts=error：reason 需说明阻塞原因和用户需做的决策（如"sdk_required → merge，但 SDK 启动代码不可用，用 `ask_user_question` 工具向用户确认改用 generate 或提供可用 SDK 启动代码"）
>
> `overrides_needed` 已合并到 `startup_code.weak_mechanism.handlers`。
> `files_to_create` 由各下游 skill 自己定义。
> 完整字段规范见 [`yaml_schema.md`](yaml_schema.md) 的 `mode_decision` 段。

## LOSCFG_USE_SYSTEM_DEFINED_INTERRUPT

与模式选择正交——cortex-m 两种模式都是 `= 0`（L0 芯片适配的通用设置）；**riscv32 不适用**（该符号在 risc-v arch 零引用，设不设都无实质分支——riscv32 的红线宏见 profile `kconfig.required`：`LOSCFG_PLATFORM_HWI_WITH_ARG=1`）。

| 模式 | 值 | 原因 |
|------|---|------|
| generate | = 0 | OH 启动代码 .S 管理向量表，内核不介入 |
| merge | = 0 | SDK reset_handler 管理向量表，内核不介入 |

模式选择管"启动代码从哪来"，= 0/=1 管"向量表由谁管理"。两个维度正交。
