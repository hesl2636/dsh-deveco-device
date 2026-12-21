# RISC-V（rv32*）启动代码与中断胶水——单篇覆盖两模式

> 对应 `generate_interrupt_vector` 任务且 `TaskContext.arch` 为 `rv32*`，由 [interrupt_vector.md](interrupt_vector.md) 路由进入。
> **不按 mode 拆两篇**：generate（写 `los_start.S`）与 merge（in_tree 改 `mtvec` 指向 / sdk 零修改核对）合计内容很小，拆开会矩阵碎片化。
cortex-m 的两篇（generate/merge）照旧。
> **arch_source 分叉**：SA 契约 `porting_decision.arch_source`（`in_tree` / `sdk`）决定入口模型——树内 arch 走 `HalTrapVector` 单 trap
入口 + 板级胶水；SDK arch 自带完整中断实现（`g_archHwiOps`/`g_archTickTimer`），零修改、只核对。产物清单与判据随它分叉，各节有标注。

## 模型差异（与 cortex-m 对偶，值真源＝[`../../arch/riscv32.yml`](../../arch/riscv32.yml)）

| 维度 | cortex-m | riscv32 |
|------|----------|---------|
| 中断入口 | 硬件向量表（`hardware_vector_table`） | **单 trap 入口**（`single_trap_entry`）：`mtvec` 直指内核 `HalTrapVector`（树内 arch；SDK arch 用 SDK 自身向量模型） |
| 桥接产物 | `oh_exception_handlers.c`（向量表名→内核名） | **无桥接**——不存在名字不匹配问题 |
| 板级胶水 | 无（NVIC 在核内） | **树内 arch**：`riscv_hal.c`（内核调板级：`HalIrqEnable`/`HalIrqDisable`/`HalSetLocalInterPri`，方向与 ARM 桥接相反）；**SDK arch**：不建胶水文件（SDK arch 自供） |
| 入口符号 | `Reset_Handler`（+ `-e`） | `_start`（`.ld` 的 `ENTRY(_start)` 承担，无需 `-e`） |
| SystemInit | 有（SDK/板级提供） | **无此概念**——时钟/PLIC/UART 初始化内联进 main/BoardInit |
| 产物文件 | `startup_<chip>.S` | 树内 arch：`los_start.S`（仅 generate）+ `riscv_hal.c` + `include/asm/soc.h`；SDK arch：**零产物**（只核对） |

## 本任务的产出物（按 arch_source 分叉；riscv_hal.c 归本节点）

| 文件 | 操作 | arch_source | 模式 | 说明 |
|------|------|-------------|------|------|
| `device/board/<vendor>/<board>/liteos_m/src/los_start.S` | 创建 | **in_tree** | 仅 generate | 启动汇编（蓝本：qemu board/los_start.S——取内容不取布局） |
| `device/board/<vendor>/<board>/liteos_m/src/riscv_hal.c` | 创建 | **in_tree** | 两模式 | 板级中断胶水（内核硬依赖，见下）；SDK arch **不创建**（零消费者） |
| `device/board/<vendor>/<board>/liteos_m/include/asm/soc.h` | 创建 | **in_tree** | 两模式 | 板级地址宏（`MTIMER`/`MTIMERCMP`/`RISCV_SYS_MAX_IRQ`/`RISCV_PLIC_VECTOR_CNT`），内核 `los_timer.c` 直接引用；SDK arch **不创建** |
| SDK 启动文件（merge） | in_tree：**edit mtvec 指向**；sdk：**零修改核对** | 两者 | 仅 merge | 见「merge 模式」两节；**不创建** `oh_exception_handlers.c`（ARM 专属产物） |
| 任何 `BUILD.gn` | **不修改** | — | — | 挂载归 `generate_kernel_init`（board `liteos_m/BUILD.gn` 的 sources），同 cortex-m 规则 |

> 挂在 **board 层**而非 SoC 层：`riscv_hal.c` 与 `asm/soc.h` 相互引用（前者 include 后者的地址宏），拆两层会造成 SoC→board 的 include
反向；qemu 蓝本也在 board 目录同层。

## generate 模式：写 `los_start.S`

**条件**：`startup_mode=generate` **且 `arch_source=in_tree`**（SDK 无可用启动 / oh_preferred）。SDK arch 的入口模型随 SDK（无
`HalTrapVector`），不支持本模式——`interrupt_vector_generate_check.sh` 对该组合 fail-closed 拒绝。

**动作**：照下面骨架抄。步骤顺序不可变（**mtvec 要最先设**——之后任何异常都能进内核入口）。`copy_data` 步在 LMA≠VMA（真实 flash 启动）
时**必须有**；qemu 同址（LMA==VMA）可删（保留也正确，`__data_load_size=0` 时空转）。

```asm
/* los_start.S —— 蓝本 qemu board/los_start.S（内容），符号契约见 linker_generate.md 共享节 */
#include "asm/soc.h"            /* → 内核 soc_common.h：RISCV_MSTATUS_MPP；板级 MTIMER 等 */

    .global _start
    .section .start.text        /* .ld 的 KEEP(*(.start.text)) 对应此段名 */
    .align  4                   /* direct mode 要求 4 字节对齐 */
_start:
    /* ① mstatus.MPP = Machine（main 返回后的特权级） */
    li      t0, RISCV_MSTATUS_MPP
    csrw    mstatus, t0

    /* ② 关中断（初始化期间不响应） */
    csrw    mie, zero

    /* ③ mtvec → 内核 HalTrapVector（direct mode；无向量表、无桥接） */
    la      t0, HalTrapVector
    csrw    mtvec, t0

    /* ④ gp 初始化——必须 .option norelax（缺则 gp 松弛失效，sdata 访问错乱） */
    .option push
    .option norelax
    la      gp, __global_pointer$
    .option pop

    /* ⑤ 拷 .data（LMA≠VMA 时；符号契约＝profile linker.data_copy：size 判界） */
    la      t0, __data_load_start
    la      t1, __data_start
    la      t2, __data_load_size
    beqz    t2, 2f
1:  lw      t3, 0(t0)
    sw      t3, 0(t1)
    addi    t0, t0, 4
    addi    t1, t1, 4
    addi    t2, t2, -4
    bgtz    t2, 1b
2:
    /* ⑥ 清 .bss */
    la      t0, __bss_start
    la      t1, __bss_end
    beq     t0, t1, 4f
3:  sw      zero, 0(t0)
    addi    t0, t0, 4
    bltu    t0, t1, 3b
4:
    /* ⑦ 设栈（双栈形态：主栈顶；异常栈顶 __except_stack_top 归内核 arch 用） */
    la      sp, __start_and_irq_stack_top

    /* ⑧ main —— tail（不复位 ra；无 SystemInit 概念，时钟/PLIC 在 BoardInit/main 里） */
    tail    main
```

**判据**：语义检查脚本 `interrupt_vector_generate_check.sh`（契约 `generate_interrupt_vector_generate` 调用）——按 profile `startup`
块断言 `.start.text` 段 / `_start` / `csrw mtvec`+`HalTrapVector` / `.option norelax`+`__global_pointer$` / `__bss_start`..`__bss_end` /
`__start_and_irq_stack_top` / `tail main`；反向断言不得出现 `Reset_Handler`/`ldr`/`bx`/`.thumb_func`/`SystemInit`（cortex-m 记号）。

## merge 模式（arch_source=in_tree）：SDK 启动的 mtvec 指向（1–2 步，无桥接产物）

**条件**：`startup_mode=merge` 且 `arch_source=in_tree`（SDK 启动可用且策略要求复用）

**动作**：

1. 定位 SDK 启动文件里**现存**的 `mtvec` 写入（`grep -rn "csrw.*mtvec\|mtvec" <sdk 启动文件>`）。三种情形：
   - **已有且指向可写的 trap 入口** → 只需把它改指内核：`la t0, HalTrapVector` + `csrw mtvec, t0`（替换原目标符号；extern 声明内核函数）
   - **没有 mtvec 写入** → 在栈设置之前、bss 清零之后插入上面 generate 骨架的 ③（一段 4 行）
   - **mtvec 被 ROM/前级 boot 锁定**（写不进）→ 阻塞，回报用户（Hi3861 有 lock 先例）
2. 核对 SDK 启动的 `.data` 拷贝 / `.bss` 清零符号与 SDK `.ld` 一致（归 GLS 的 merge 流程管，此处只确认不被破坏）。

**判据**：脚本断言 SDK 启动文件含 `HalTrapVector` 的 mtvec 写入；**未创建** `oh_exception_handlers.c` 与 `los_start.S`（merge
不产生这两个）。

## merge 模式（arch_source=sdk）：零修改，只核对

**条件**：`startup_mode=merge` 且 `arch_source=sdk`（riscv32 常规路径——SDK-first 政策下厂商 SDK 自带 arch）

**模型**：SDK arch 自洽——中断/tick 由 SDK arch 自供（`g_archHwiOps`/`g_archTickTimer`），向量模型是 SDK 自己的（如
WCH：`mtvec=_vector_base|3` vectored 模式 + 统一入口 + VTF 槽）。**不存在"改指内核 HalTrapVector"的动作**——树内 `los_exc.S`
未编译，注入该符号链接必 undefined。

**动作（核对，零修改）**：

1. **mtvec 不改**：SDK 启动自己的向量设置原样保留——启动文件不得出现 `HalTrapVector`。
2. **向量表逐槽核对**（按 SA 契约 vector 块）：tick 槽（如 WCH word12 SysTick）解析到强符号（厂商中断属性修复后的包装符号，如
`los_tick_handler.S`）；调度槽（如 word14 SW_Handler）链到上下文切换；统一入口的槽位计算（`_user_vector_base+mcause*4`）；boot option
字（如有）不可改。
3. **不建板级产物**：不创建 `riscv_hal.c`/`asm/soc.h`（SDK arch 下没有消费者，api_required 是树内 arch 的消费清单）。

**判据**：脚本断言启动文件含 mtvec 写入且无 `HalTrapVector`、未创建板级胶水两件、未创建 `oh_exception_handlers.c` 与 `los_start.S`。
向量表逐槽核对属人工（槽位布局随 SDK，脚本不可泛化）。

## riscv_hal.c + asm/soc.h（仅 arch_source=in_tree；SDK arch 不创建）

**`include/asm/soc.h`**——板级必须提供的地址宏（内核 `los_timer.c` 直接引用；蓝本 qemu include/asm/soc.h）：

```c
#ifndef __ASM_SOC_H__
#define __ASM_SOC_H__

#include "soc_common.h"        /* 内核 riscv32/gcc/asm/：RISCV_MSTATUS_MPP、RISCV_MACH_TIMER_IRQ 等 */

/* CLINT mtime 寄存器（tick 源；地址按芯片手册填） */
#define MTIMER                          0x200BFF8
#define MTIMERCMP                       0x2004000

/* 中断号与规模（→ OS_HWI_MAX_NUM 的来源） */
#define RISCV_SYS_MAX_IRQ               11      /* 机器级 IRQ 上限（含 timer=7 / external=11） */
#define RISCV_PLIC_VECTOR_CNT           53      /* PLIC 外部中断数 */

/* 按芯片追加：PLIC 基址、UART 基址等（qemu 例：PLIC_PRIO_BASE 0xC000000 等） */

#endif /* __ASM_SOC_H__ */
```

**`src/riscv_hal.c`**——内核硬依赖的三个函数 + 板级初始化（蓝本 qemu riscv_hal.c；`api_required` 清单＝profile `interrupt.board_glue`）：

```c
#include "riscv_hal.h"
#include "los_debug.h"
#include "soc.h"               /* asm/soc.h（板级地址宏） */
#include "plic.h"              /* 板级 PLIC 驱动（qemu board/driver/plic.c 的对偶；SDK 提供则 include SDK 的） */

/* ①②③ 内核硬依赖——缺则链接失败（调用方：los_timer.c:78/96/100/116/121、los_interrupt.c:180） */
VOID HalIrqDisable(UINT32 vector)
{
    if (vector <= RISCV_SYS_MAX_IRQ) {
        CLEAR_CSR(mie, 1 << vector);
    } else {
        PlicIrqDisable(vector);
    }
}

VOID HalIrqEnable(UINT32 vector)
{
    if (vector <= RISCV_SYS_MAX_IRQ) {
        SET_CSR(mie, 1 << vector);
    } else {
        PlicIrqEnable(vector);
    }
}

VOID HalSetLocalInterPri(UINT32 interPriNum, UINT16 prior)
{
    PlicIrqSetPrio(interPriNum, prior);
}

/* 板级初始化：main/BoardInit 里调用（非内核调用）。⚠ 中断优先级数值方向与 ARM 相反：7 最高 */
VOID HalPlicInit(VOID)
{
    PlicIrqInit();
    HalIrqEnable(RISCV_MACH_EXT_IRQ);
}
```

> PLIC 驱动本身（`PlicIrqEnable` 等）：SDK 有就用 SDK 的（include 路径并进 `board_include_dirs`）；没有就照 qemu `board/driver/plic.c`
写（寄存器偏移按芯片手册）。`HalBackTraceFpCheck` 可选（qemu 有、内核树内无调用方——profile `api_optional`）。

**判据**：脚本断言 `riscv_hal.c` 定义 `HalIrqEnable`/`HalIrqDisable`/`HalSetLocalInterPri`（非 weak、非 static）、`asm/soc.h` 定义
`MTIMER`/`MTIMERCMP`/`RISCV_SYS_MAX_IRQ`/`RISCV_PLIC_VECTOR_CNT`。

## 怎么校验

```bash
# generate 模式（契约 generate_interrupt_vector_generate 调用；两架构同一 task 名，脚本按 arch 分叉）
bun run dsh-deveco-device/tools/shared/contract-engine.ts -- --worktree . \
  --task generate_interrupt_vector_generate --filter all \
  --vars '{"vendor":"<vendor>","chip":"<chip>","product":"<product>","board":"<board>"}'

# merge 模式（契约 generate_interrupt_vector_merge 调用；riscv32 分支在脚本内）
bun run dsh-deveco-device/tools/shared/contract-engine.ts -- --worktree . \
  --task generate_interrupt_vector_merge --filter all \
  --vars '{"vendor":"<vendor>","chip":"<chip>","product":"<product>","board":"<board>"}'

# 单独复跑（调试）：
bash assets/skills/oh-chipadapt-l0/scripts/interrupt_vector_generate_check.sh --vendor <v> --chip <c>
bash assets/skills/oh-chipadapt-l0/scripts/interrupt_vector_check.sh --vendor <v> --chip <c>
```


