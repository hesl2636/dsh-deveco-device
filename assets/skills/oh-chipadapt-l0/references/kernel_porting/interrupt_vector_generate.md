# generate 模式：中断向量表与启动汇编生成

> 对应 `mode_decision.startup_mode: generate` 且 arch 为 **cortex-m\***，由 [interrupt_vector.md](interrupt_vector.md) 路由进入。
> **riscv32（rv32*）不走本文**——走 [`interrupt_vector_riscv.md`](interrupt_vector_riscv.md)（单篇覆盖两模式；无向量表/无 Thumb bit/无 SystemInit 概念）。

## 前置（开始前必须成立）

| 项 | 要求 |
|----|------|
| 前序任务 | `generate_linker_script` 已完成（`.ld` 符号就绪：`_estack`/`_sidata`/`_sdata`/`_edata`/`_sbss`/`_ebss`） |
| YAML | `startup_code`（`vector_table` / `reset_handler` / `weak_mechanism`）+ `flash` / `vtor` 可读 |
| 平台文档 | `cases/<chip>/platforms/<chip>.md` §中断与启动（**外部中断号表**） |

**只需替换这 3 处**，其余照骨架抄：

| 占位 | 来源 |
|------|------|
| `<arch>` / `<fpu>` | `taskcontext.arch`；`.cpu cortex-m4` / `.fpu fpv4-sp-d16`（**M0/M3 无 FPU → 删 `.fpu` 行与 EnableFPU 段**） |
| `<EXT_IRQ_N>_IRQHandler` | 平台文档的中断号表；**未使用的中断也要占位**，否则后续项整体错位 |

## 本配置的产出物

| 文件 | 操作 |
|------|------|
| `device/board/<vendor>/<board>/liteos_m/src/startup_<chip>.S` | 创建 |
| `config.gni` / 任何 `BUILD.gn` | **不修改**——`-e Reset_Handler` 与编译挂载分别由 `import_kernel` / `generate_kernel_init` 负责 |

## 步骤 1：写 `startup_<chip>.S`

**文件**：`device/board/<vendor>/<board>/liteos_m/src/startup_<chip>.S`

**条件**：`startup_mode=generate`（本任务前提）

**动作**：照下面骨架抄，只替换上表 3 处。**6 个块的顺序不可变**。

```asm
/* ═══ 1. 文件头 ═══ */
.syntax unified
.cpu <arch>                  /* 如 cortex-m4 */
.fpu <fpu>                   /* 如 fpv4-sp-d16；M0/M3 无 FPU 时删本行 */
.thumb

/* ═══ 2. Reset_Handler ═══ */
.section .text.Reset_Handler, "ax", %progbits
.global Reset_Handler
.type Reset_Handler, %function
Reset_Handler:
    /* ① 设栈 */
    ldr   r0, =_estack
    mov   sp, r0

    /* ② 拷 .data：源地址必须用 _sidata（不是 _etext）；
          用索引方式 [r4,r1] 而非指针递增——_sidata 与 _sdata 可能不连续 */
    ldr   r0, =_sdata
    ldr   r3, =_edata
    ldr   r4, =_sidata
    movs  r1, #0
LoopCopyDataInit:
    adds  r2, r0, r1
    cmp   r2, r3
    bcc   CopyDataInit
    b     FillZerobss
CopyDataInit:
    ldr   r2, [r4, r1]
    str   r2, [r0, r1]
    adds  r1, r1, #4
    b     LoopCopyDataInit

    /* ③ 清 .bss */
FillZerobss:
    ldr   r2, =_sbss
    ldr   r3, =_ebss
    movs  r1, #0
LoopFillZerobss:
    cmp   r2, r3
    bcc   ClearBss
    b     EnableFPU
ClearBss:
    str   r1, [r2]
    adds  r2, r2, #4
    b     LoopFillZerobss

    /* ④ 使能 FPU：CPACR = 0xE000ED88，bit20-23（M0/M3 删本段并直接落到 ⑤） */
EnableFPU:
    ldr   r0, =0xE000ED88
    ldr   r1, [r0]
    orr   r1, r1, #(0xF << 20)
    str   r1, [r0]
    dsb
    isb

    /* ⑤ SystemInit（SDK 的 system_<chip>.c 提供：errata + 时钟）然后 main
          🚨 SystemInit 不在 BoardInit 中调用，就在这里 */
    bl    SystemInit
    bl    main

LoopForever:
    b     LoopForever
.size Reset_Handler, .-Reset_Handler

/* ═══ 3. Default_Handler ═══ */
.section .text.Default_Handler, "ax", %progbits
.global Default_Handler
.thumb_func
.type Default_Handler, %function
Default_Handler:
    b     .
.size Default_Handler, .-Default_Handler

/* ═══ 4. 向量表：段名 .vector_table（与 .ld 的 KEEP 一致）═══ */
.section .vector_table, "a", %progbits
.global g_pfnVectors
g_pfnVectors:
    .word _estack                    /* 0  栈顶 */
    .word Reset_Handler              /* 1  Reset */
    .word NMI_Handler                /* 2  */
    .word HardFault_Handler          /* 3  */
    .word MemManage_Handler          /* 4  */
    .word BusFault_Handler           /* 5  */
    .word UsageFault_Handler         /* 6  */
    .word 0                          /* 7  Reserved ┐ */
    .word 0                          /* 8  Reserved │ 这 4 个一个都不能少： */
    .word 0                          /* 9  Reserved │ 少写 1 个会让后面所有 */
    .word 0                          /* 10 Reserved ┘ 外部中断整体偏移 4 字节 */
    .word SVC_Handler                /* 11 */
    .word DebugMon_Handler           /* 12 */
    .word 0                          /* 13 Reserved */
    .word PendSV_Handler             /* 14 内核调度核心 */
    .word SysTick_Handler            /* 15 内核节拍 */
    /* ↓ 外部中断：按芯片中断号排布，取平台文档的完整清单（未使用的也要占位）*/
    .word <EXT_IRQ_0>_IRQHandler
    .word <EXT_IRQ_1>_IRQHandler

/* ═══ 5. 异常处理跳转 ═══
   🚨 ldr+bx（不用 b）；每个 handler 前 .thumb_func（原因见 SKILL.md Prohibited Practices）*/
.section .text.ExceptionHandlers, "ax", %progbits

.global NMI_Handler
.thumb_func
NMI_Handler:
    ldr r0, =HalExcNMI
    bx r0

.global HardFault_Handler
.thumb_func
HardFault_Handler:
    ldr r0, =HalExcHardFault
    bx r0

.global MemManage_Handler
.thumb_func
MemManage_Handler:
    ldr r0, =HalExcMemFault
    bx r0

.global BusFault_Handler
.thumb_func
BusFault_Handler:
    ldr r0, =HalExcBusFault
    bx r0

.global UsageFault_Handler
.thumb_func
UsageFault_Handler:
    ldr r0, =HalExcUsageFault
    bx r0

.global SVC_Handler
.thumb_func
SVC_Handler:
    ldr r0, =HalExcSvcCall
    bx r0

.global DebugMon_Handler            /* cortex-m4 无 HalExcDebugMon → 死循环即可 */
.thumb_func
DebugMon_Handler:
    b .

.global PendSV_Handler              /* 🚨 PendSV→HalPendSV（桥接见 interrupt_vector.md） */
.thumb_func
PendSV_Handler:
    ldr r0, =HalPendSV
    bx r0

.global SysTick_Handler
.thumb_func
SysTick_Handler:
    ldr r0, =OsTickHandler
    bx r0

/* ═══ 6. 外部中断 weak 定义（与向量表同一份清单）═══
   板级代码里实现了 handler 的中断会覆盖 weak */
.macro IRQ handler
.weak \handler
.thumb_set \handler, Default_Handler
.endm

    IRQ <EXT_IRQ_0>_IRQHandler
    IRQ <EXT_IRQ_1>_IRQHandler
```

**判据**：契约 `generate_interrupt_vector_generate` 的 critical 10 项（文件存在 / `_sidata` / `bl SystemInit` / `bl main` / `ldr+bx` / `.vector_table` 段 / `_estack` / `.thumb_func`）+ normal 4 项（`.word 0` ≥ 5 / DebugMon / `.thumb_set` / FPU 使能）；补查见「怎么校验」。

## 怎么校验

```bash
# 第一轮：仅 critical
bun run dsh-deveco-device/tools/shared/contract-engine.ts -- --worktree . \
  --task generate_interrupt_vector_generate --filter critical \
  --vars '{"vendor":"<vendor>","chip":"<chip>","product":"<product>","board":"<board>"}'

# 第二轮：全量（完成后执行）
bun run dsh-deveco-device/tools/shared/contract-engine.ts -- --worktree . \
  --task generate_interrupt_vector_generate --filter all \
  --vars '{"vendor":"<vendor>","chip":"<chip>","product":"<product>","board":"<board>"}'

# 补查：8 个系统异常 handler 逐个有 .thumb_func（契约是单条 text_contains，覆盖不到"逐个"）
S="device/board/<vendor>/<board>/liteos_m/src/startup_<chip>.S"
for h in NMI_Handler HardFault_Handler MemManage_Handler BusFault_Handler \
         UsageFault_Handler SVC_Handler DebugMon_Handler PendSV_Handler SysTick_Handler; do
  grep -B1 "^${h}:" "$S" | grep -q '\.thumb_func' || echo "✗ ${h} 缺少 .thumb_func"
done
```


**修复**：每个异常处理器标签前加 `.thumb_func`。
