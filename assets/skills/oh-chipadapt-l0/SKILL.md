---
name: oh-chipadapt-l0
description: 将芯片厂商 SDK 适配到 OpenHarmony LiteOS-M 轻量系统（L0：Cortex-M / RISC-V rv32，微控制器级）。触发：轻量系统/L0/LiteOS-M 适配、Cortex-M 或 RISC-V 内核移植、链接脚本/启动代码/中断向量生成、内核初始化代码生成、驱动适配。
---

# OpenHarmony L0 轻量系统芯片适配

## Task and Boundaries

本 skill 解决的核心问题：将芯片厂商 SDK 适配到 OpenHarmony LiteOS-M 内核，使 SoC/board/vendor 三层工程可编译可运行。

**输入**：TaskContext（chip / vendor / arch / ram_size / flash_size / solution_tier / chip_sdk_source 等，读 PROJECT.md）+ 芯片 SDK 源码。执行参数以 dispatch 指令为准。

**输出**：可编译的 device/soc + device/board + vendor 三层工程

**不适用**：
- L1（小型系统）/ L2（标准系统）适配
- 应用层开发
- HDF 驱动框架（L0 无 HDF，驱动以直接寄存器或厂商 HAL 方式接入）

## Trigger Signals

以下信号在 L0 上下文（LiteOS-M / Cortex-M / RISC-V / 轻量系统）中才有意义。"适配芯片"、"移植内核"等泛化词仅在上下文已明确为 L0 时触发——L1/L2 的 HDF 驱动适配或 LiteOS-A 内核移植不适用。

| 信号类型 | 具体表述 |
|---------|---------|
| L0 限定词 | "轻量系统适配"、"L0 适配"、"LiteOS-M"、"轻量系统"、"liteos_m"、"mini 系统"、"Cortex-M 适配"、"RISC-V 适配"、"rv32imac"、"rv32imc" |
| 泛化词（需 L0 上下文） | "适配芯片"、"移植内核"、"芯片 bringup"、"链接脚本"、"启动代码"、"SDK 分析" |
| 任务名 | check_environment / create_project / sdk_analysis / import_kernel / generate_linker_script / generate_interrupt_vector / generate_kernel_init / adapt_driver |

> **不触发**：运行时异常诊断（PendSV 不触发 / HardFault 死循环 / mtvec 不生效 / mcause 解码 / 卡死 / 无输出等已发生症状）——本 skill 只在编码阶段防止这些症状（反模式见 Prohibited Practices），不负责已发生异常的诊断。

## Initial Checks

收到 L0 芯片适配任务后，先确认 TaskContext 必填字段——这些字段贯穿所有阶段，缺失则无法开始：

| 类别 | 字段 | 示例 |
|------|------|------|
| 芯片身份 | chip, vendor, arch | nrf52832, nordic, cortex-m4；ch585, wch, rv32imc |
| 产品身份 | product_name, prod_vendor | nrf52832, nordic |
| 内存规格 | ram_size, flash_size, solution_tier | 64, 512, 32k（方案档位 32k/64k，≤ ram_size） |
| 工具链 | toolchain | arm-none-eabi-gcc / riscv32-unknown-elf-gcc（L0 必填，由 arch 决定；多候选探测按 `arch/<family>.yml` 的 `toolchain.probe_candidates`） |
| 源码 | kernel_source, chip_sdk_source | kernel/liteos_m, /path/nrfx |
| 日志 | log_source | rtt |

字段缺失 → 终止，先执行 task-intake 补齐。不要凭猜测继续——错误的芯片型号或内存规格会导致后续所有任务产出无效。

**适配方案档位（solution_tier）是分档策略的唯一基线**：取 `32k` / `64k`，由用户在 task-intake 问卷中显式选择（必须 ≤ `ram_size`）。它决定本次适配按哪一档执行——heap 落法（≤32K 吃满余量 / ≥64K 固定值）、任务栈大小、RTT 缓冲、XTS 单镜像还是分镜像，全部读 `solution_tier`，**不按芯片物理 RAM**。例：64K 芯片选 `32k` → 按 32K 档适配，不得因为物理 RAM 有 64K 就放宽到 64K 档。缺省（旧 PROJECT.md 未填）时回退 `ram_size`。

**arch 是参数不是任务**：`arch` 决定架构差异值的真源——[`arch/cortex-m.yml`](arch/cortex-m.yml) / [`arch/riscv32.yml`](arch/riscv32.yml)（profile 按 `arch` 前缀匹配：`cortex-m*` / `rv32*`）。各任务的符号集、红线宏、启动骨架、工具链 flags 凡有架构差异，**一律从 profile 读**，不凭记忆写。profile 读取规则（grep，禁 python-yaml 热路径）见 [`arch/README.md`](arch/README.md)。

## Execution Strategy

三个阶段按顺序执行，也可从中间阶段进入（需确认前序产物就绪）。核心数据流：**sdk_analysis 产出的 YAML 契约是后续所有任务的决策输入**，没有它后续任务无法路由。

### 阶段 1：准备（prepare）

| 步骤 | 任务 | 产出 | 参考文档 |
|------|------|------|---------|
| 1 | check_environment | hb 工具链可用、产品已设置 | [`check_environment.md`](references/prepare/check_environment.md) |
| 2 | create_project | 三层目录骨架 + Kconfig 体系（只建骨架，不实现内容） | [`create_project.md`](references/prepare/create_project.md) |
| 3 | sdk_analysis | `.conductor/contracts/sdk_analysis_<chip>.yml`（后续所有任务的决策输入） | [`sdk_analysis.md`](references/prepare/sdk_analysis.md) |

sdk_analysis 是核心枢纽——它分析 SDK 代码，产出模块索引、启动特性、可复用性评估，并基于技术事实决策适配模式（generate vs merge）。如果这一步产出有误，后续所有任务都会走错方向。

### 阶段 2：内核移植（kernel_porting）

模式决策由 sdk_analysis 的 `mode_decision` 驱动，不需要人工判断：

```
读取 sdk_analysis_<chip>.yml 的 mode_decision：
├─ generate → OH-first，全新写启动代码/链接脚本
│   ├─ linker_script.md → linker_generate.md
│   └─ interrupt_vector.md → interrupt_vector_generate.md（RISC-V → interrupt_vector_riscv.md）
└─ merge → SDK-first，SDK 原文件直接用 + 注入 OH 段
    ├─ linker_script.md → linker_merge.md
    └─ interrupt_vector.md → interrupt_vector_merge.md（RISC-V → interrupt_vector_riscv.md）
```

> **interrupt_vector 的执行文档按 arch×mode 路由**：ARM 保留 generate/merge 两篇；RISC-V 单篇 [`interrupt_vector_riscv.md`](references/kernel_porting/interrupt_vector_riscv.md) 覆盖两模式（其 generate（写 `los_start.S`）与 merge（改 `mtvec` 指向）合计内容很小，不按 mode 拆）。linker 两模式是同构工作流，两篇通用，架构差异（符号集/段名）读 profile。

generate 与 merge 的取舍逻辑：SDK 启动代码可用且有 weak 机制 → merge（侵入度低）；SDK 简单或无 weak → generate（重写更简洁）。完整决策树见 `references/prepare/decision_tree.md`。

| 步骤 | 任务 | 前置 | 依赖的 YAML section | 参考文档 |
|------|------|------|---------------------|---------|
| 4 | import_kernel | sdk_analysis + create_project | sdk_index + porting_decision | [`import_kernel.md`](references/kernel_porting/import_kernel.md) |
| 5 | generate_linker_script | sdk_analysis（merge 额外需 import_kernel） | linker_script + mode_decision + porting_decision | [`linker_script.md`](references/kernel_porting/linker_script.md) → 模式路由（两 arch 通用，符号集读 profile） |
| 6 | generate_interrupt_vector | generate_linker_script | startup_code + mode_decision | [`interrupt_vector.md`](references/kernel_porting/interrupt_vector.md) → 模式路由；RISC-V → [`interrupt_vector_riscv.md`](references/kernel_porting/interrupt_vector_riscv.md) |
| 7 | generate_kernel_init | 前三步均完成 | xip + clock + log + startup_code + mode_decision + sdk_index + porting_decision | [`kernel_init.md`](references/kernel_porting/kernel_init.md) |

### 阶段 3：驱动适配（driver_adapt）

| 步骤 | 任务 | 说明 | 参考文档 |
|------|------|------|---------|
| 8 | adapt_driver | 外设驱动（GPIO/SPI/I2C/BLE 等）在 SoC/board 层接入 | [`driver_adapt.md`](references/driver_adapt/driver_adapt.md) |

L0 无 HDF 驱动框架，驱动以直接寄存器或厂商 HAL 方式接入。BLE 等 RTOS 依赖驱动读 `porting_decision.ble_rtos_api` 判断 SDK 是否提供 RTOS 适配版调度函数。

> 各任务的参考文档见上方阶段表"参考文档"列。模式路由下游文件（linker_generate/merge、interrupt_vector_generate/merge/riscv）与辅助文档（decision_tree、yaml_schema、arch profile）见 [References](#references) 节。

## Prohibited Practices

以下反模式会导致**编译通过但运行时崩溃或功能静默失效**——"编译通过"不等于"适配正确"。理解原因比记住禁令更重要。**按架构分三张表**：通用表两架构都适用；ARM/RISC-V 表只在本架构下成立（症状与机制是架构专属的），换架构时不要交叉套用。

**通用（Cortex-M 与 RISC-V）**：

| 反模式 | 后果 | 原因 |
|--------|------|------|
| .data 段用 `AT(_etext)` 而非 `AT> FLASH` | 运行时全局变量初始值错误、堆损坏 | `_etext` 后可能插入其他段（ARM 是 `.ARM.exidx`），LMA 偏移数百字节，启动代码从错误地址拷贝 .data。必须用 `AT> FLASH` + 拷贝源符号 `= LOADADDR(.data)`（符号名按 profile 的 `linker.data_copy.symbols`） |
| zinitcall 多词段名用下划线（`sys_service` 而非 `sys.service`） | hctest 等服务不初始化，段为空 | OHOS 框架 `SYS_NAME("service", 0)` 宏生成点号段名，下划线不匹配 → KEEP 不生效 → 注册函数被 gc-sections 删除 |
| newlib 模式用 `-nostdlib` | memset/memcpy/strlen/malloc/printf 全部 undefined | `-nostdlib` 阻止 libc.a 链接。newlib 需 `--specs=nosys.specs`（stub syscall 但不阻止 C 库链接）；musl 才用 `-nostdlib` |
| musl 模式用 `--specs=nosys.specs` | `multiple definition of vfprintf` 等混链错误 | `--specs=nosys.specs` 会隐式链接工具链 `libc.a`，与 OH musl porting 冲突 |
| 双 libc 混链（newlib `libc.a` 与 `libmusl-c.a` 同时进 link） | 运行期异常（异常上下文 printf 二次 fault / `_svfprintf_r` INVSTATE） | 一个镜像只能有一个 C 库：newlib 方案不得再链 musl；musl 方案不得链 `"c"`/`"m"` |
| SDK 胶水层文件名不匹配 SDK `#include` | 编译器用 SDK 自带空模板，宏未定义 → 编译失败 | SDK 主头文件通过 `#include` 引入胶水层，文件名必须与 SDK 期望一致（用 grep 确认，不假设命名模式） |
| 按目录批量引用 SDK sources 而不读 `needs_compile` | 重复符号、编译 hack | SDK 驱动源码可能是"参考实现"，实际功能在预编译库中。`needs_compile: false` 的文件放入 sources 导致重复符号 |
| porting 文件直接 include 深层 SDK 头触发循环包含 | `unknown type name 'xxx_t'`——聚合头（peripheral.h）中途展开的子头使用了入口头后半部才定义的类型 | 改 include 聚合头（让入口头先完整展开）。详见 import_kernel.md §4 |
| GN 表达式链式取值 / 非空列表 `=` 覆盖 / `configs -=` 不存在项 | `May only use "." for identifiers` / `Replacing nonempty list` / `Item not found`——报错不指向根因 | read_file 结果逐层拆临时变量；已设值列表一律 `+=`；移除不存在的 config 改 cflags 覆盖。详见 import_kernel.md §4.1 模板规则表 |

**ARM（Cortex-M）专属**：

| 反模式 | 后果 | 原因 |
|--------|------|------|
| 异常 handler 用 `b` 而非 `ldr+bx` 跳转 | 编译通过但异常处理不工作 | `b` 在 Thumb 模式下范围有限（±16MB），LiteOS-M 的 Hal* 函数地址可能超出范围 |
| 向量表 handler 缺 `.thumb_func` 声明（generate 模式） | PendSV 触发即 INVSTATE HardFault | GAS 汇编器在 `.word Handler` 中不设 Thumb bit（bit0=0），处理器从向量表取址进 ARM 模式。Reset_Handler 因 `.type` + linker `-e` 自动获得 bit，其他 handler 不会 |
| handler 函数名大小写与 SDK weak 定义不一致 | 链接通过但 SDK weak 默认生效（静默死循环） | 链接器认为是两个不同函数，SDK 的 weak 版本未被覆盖。函数名必须从 YAML `handlers[].name` 读取，不按命名风格猜测 |
| `LOSCFG_USE_SYSTEM_DEFINED_INTERRUPT=1`（默认值） | `LOS_KernelInit` 后报 `HalHwiDefaultHandler irqnum:16` | L0 适配由启动代码管理向量表，内核不应接管。两种模式都设 `= 0`（该符号在 risc-v arch 零引用，仅 ARM 有实质分支） |
| `board_arch = "arm"` | 架构识别错误，musl 会选错 string 例程集合 | 合法值按 profile `board_config.variants`：`armv6-m`（M0/M0+）/ `armv7-m`（M3）/ `armv7e-m`（M4/M7），按 Cortex 型号选择 |

**RISC-V（rv32）专属**：

| 反模式 | 后果 | 原因 |
|--------|------|------|
| `LOSCFG_PLATFORM_HWI_WITH_ARG` 未置 1 | **编译期** `#error`（与运行期陷阱不同类） | risc-v arch 的 `los_arch_interrupt.h:42-44` 硬红线；默认 0。配置通道：target_config.h `#define`（qemu board/target_config.h:91 实证） |
| `board_cpu` 填非空（如 `"riscv32"`） | arch 模块静默不选，只见一堆 `Arch* undefined` | 树内选路要求 `board_cpu == ""` 才进 risc-v 分支（arch/BUILD.gn:45-47）。`board_cpu` 留空、`board_arch` 传 `rv32*`；SDK 自带 arch 时 `board_cpu` 才填核型号（走 SoC 层编译，SDK-first） |
| `csrw mtvec` 被 ROM/前级 boot 锁定或覆盖 | `los_start.S` 的 mtvec 设置不生效，异常进错入口 | Hi3861 boot 有 lock mtvec 先例。merge 模式须核对 SDK 启动的 mtvec 写入未被锁定 |
| 链接脚本漏 `__except_stack_top` / `__start_and_irq_stack_top` | 首次异常/中断栈指针取 0 即崩 | 内核 arch 直接引用（los_exc.S:149/181），非板级可选符号 |
| 漏 `__global_pointer$` 或缺 `.option norelax` | gp 松弛失效，sdata 访问错乱 | gp 初始化必须配 `.option norelax`（缺则链接期 relocation 错/全局访问错址） |

## Exceptions and Fallbacks

| 异常情况 | 处理方式 |
|---------|---------|
| TaskContext 必填字段缺失 | 终止当前任务，先执行 task-intake 补齐。不要凭猜测继续 |
| SDK 无 weak 机制（`coverage: none`）| auto 模式 → generate 重写（更简洁，无需 patch SDK）；sdk_required → patch SDK 启动代码文件（记录 conflict=warning） |
| `sdk_required` + SDK 启动代码不可用 | 阻塞（conflict=error），用 `ask_user_question` 工具向用户确认：改用 generate 模式 / 提供可用 SDK 启动代码路径 |
| RAM 极度紧张 | merge 模式可在 edit SDK .ld 时清空性能段内容（保留段定义让拷贝循环空转），释放 RAM |
| 已有部分适配成果 | 确认已有产物的阶段和质量（检查 YAML 契约是否存在、目录结构是否完整），从对应阶段继续而非从头开始 |
| sdk_analysis YAML 缺失 | sdk_analysis 是后续所有任务的决策输入，必须先完成。没有它后续任务无法路由模式 |
| 契约校验 critical 项失败 | 编译前拦截，必须修复后才能继续。critical 项是"启动必失败"的硬约束 |
| 契约校验 normal 项失败 | 不阻塞编译，但需在交付前修复。normal 项是交付质量项 |
| `oh_preferred` + SDK 预编译库有硬依赖段 | 记录 conflict=warning，可能运行时问题（SDK 预编译库代码内部跳转到已不存在的段地址） |

## References

辅助文档；主流程文档（8 个 task 的执行 reference）见上方 Execution Strategy 阶段表的"参考文档"列。YAML 契约按 section 精确读取，不要读整个文件。

| 文件 | 何时读取 |
|------|---------|
| `references/prepare/decision_tree.md` | 需要理解 generate/merge 模式决策逻辑时 |
| `references/prepare/yaml_schema.md` | 需要查询 YAML 产出字段规范时 |
| `references/kernel_porting/linker_generate.md` | `linker_mode=generate` 时（从 linker_script.md 路由进入） |
| `references/kernel_porting/linker_merge.md` | `linker_mode=merge` 时 |
| `references/kernel_porting/interrupt_vector_generate.md` | `startup_mode=generate` 且 arch 为 cortex-m* 时 |
| `references/kernel_porting/interrupt_vector_merge.md` | `startup_mode=merge` 且 arch 为 cortex-m* 时 |
| `references/kernel_porting/interrupt_vector_riscv.md` | arch 为 rv32* 时（单篇覆盖两模式） |
| `arch/cortex-m.yml` / `arch/riscv32.yml` | 任何任务需要架构差异值时——按 TaskContext.arch 前缀选（`cortex-m*` / `rv32*`），读取规则见 [`arch/README.md`](arch/README.md) |
| `assets/` 目录 | 示例 YAML（[`sdk_analysis.md`](references/prepare/sdk_analysis.md) 消费）、arch 模板（[`import_kernel.md`](references/kernel_porting/import_kernel.md) 步骤 1 消费）、RTT 源码包（[`kernel_init.md`](references/kernel_porting/kernel_init.md) 步骤 4 消费）——详细信息见对应 reference |

## 常用命令速查

```bash
# 读取 YAML 契约（按 section 精确读取，不要读整个文件）
python3 -c "import yaml; d=yaml.safe_load(open('.conductor/contracts/sdk_analysis_<chip>.yml')); print(d['mode_decision']['linker_mode'])"

# 读取 arch profile（grep/sed，禁 python-yaml——热路径每节点都要读，秒级解释器开销不可接受）
# 工具链前缀（cortex-m → arch/cortex-m.yml；rv32* → arch/riscv32.yml）
sed -n '/^toolchain:/,/^board_config:/p' skills/oh-chipadapt-l0/arch/riscv32.yml | grep -m1 'prefix:'
# 链接必需符号集
sed -n '/^linker:/,/^tick:/p' skills/oh-chipadapt-l0/arch/riscv32.yml | sed -n '/required_symbols:/,/^  data_copy:/p' | grep -E '^\s+- '

# 契约校验（critical 编码中执行，all 全部完成后执行）
bun run dsh-deveco-device/tools/shared/contract-engine.ts -- --worktree . \
  --task <task_name> --filter <critical|all> \
  --vars '{"vendor":"<vendor>","chip":"<chip>","product":"<product>","board":"<board>"}'
```
