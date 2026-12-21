# 崩溃 · RISC-V32 现场判读（mcause）

> 由 [`crash.md`](crash.md) §4 按 arch 路由到本文。halt 后读 `mcause`/`mepc`/`mtval`（CSR 非内存映射，JLink 走 `reg <名>`，不是 `mem32 0xE000xxxx`）；
> ARM（Cortex-M）走 [`crash-arm.md`](crash-arm.md)。

## 三件套的读法（RISC-V 版）

| 寄存器 | 作用 | 类比 ARM |
|--------|------|---------|
| `mcause` | **分流键**：bit31=Interrupt（1=中断 / 0=异常）+ Exception Code | IPSR |
| `mepc` | 出错 PC——`addr2line -e OHOS_Image -f -C <mepc>` 定位函数 | PC |
| `mtval` | 出错地址/指令（load/store access fault 是地址；illegal instr 是指令编码） | MMFAR/BFAR |
| `mstatus` | 特权级/中断使能状态（MIE bit3、MPP bit12-13） | — |
| `sp` | 当前栈（RISC-V 无 PSP/MSP 分栈——单栈，任务栈存在 TCB 里） | PSP |

**读帧顺序**（profile `debug.frame_read`）：`mcause`（分流键）→ `mepc`（addr2line）→ `mtval`（出错地址/指令）→ `sp`。
**异常现场结构**：`LosExcContext`（los_arch_interrupt.h:56-62）；**统一入口** `HalExcEntry`——risc-v 异常**非静默**：输出异常现场，深嵌套打印 `hard fault!`（los_interrupt.c:303-310）。日志里出现异常 dump 行即可直接抄 mcause/mepc/mtval 三件套，不必等 halt。

## 第一步：先看 mcause 的高位分流

```
mcause bit31（Interrupt 位）= 1 → 中断上下文：code = mcause & 0x7FF
    code 7  → Machine Timer（CLINT mtime——tick 正常响应的标志，不是故障）
    code 11 → Machine External（PLIC——外设中断；配合 g_hwiForm 查注册表）
    其他    → 对着平台中断号表查（asm/soc.h 的 RISCV_SYS_MAX_IRQ 段）
mcause bit31 = 0 → 异常：code = mcause & 0x7FF → 查下表
```

## mcause 异常编码表（RV32I 机器模式标准编码）

| code | 异常 | 类比 ARM | 定位要点 |
|------|------|---------|---------|
| 0 | Instruction address misaligned | — | 跳转目标未对齐——查函数指针表/`mtvec` 设置 |
| 1 | Instruction access fault | IBUSERR / HardFault | XIP 未使能/flash 控制器未就绪——查启动时序 |
| 2 | **Illegal instruction** | UNDEFINSTR | `mstatus.FS=0` 时执行 FP 指令（软浮点 ABI 混入了硬浮点目标文件）；或非法 CSR |
| 3 | Breakpoint（ebreak） | — | 调试断点/显式 ebreak |
| 4 | Load address misaligned | UNALIGNED（load） | 非对齐读——LiteOS-M risc-v 默认无硬件对齐检查时表现为别的码 |
| 5 | **Load access fault** | DACCVIOL/PRECISERR | `mtval`＝出错地址：0 附近 → 空指针解引用；RAM 范围外 → 野指针/寄存器地址错 |
| 6 | Store address misaligned | UNALIGNED（store） | 同 4（写方向） |
| 7 | **Store access fault** | DACCVIOL/PRECISERR（写） | 同 5——只读段写入（.rodata 误写）也走这里 |
| 8/9/11 | ecall（u/s/m） | SVCall | 误入 ecall——查函数指针被覆盖 |
| 15 | Store/AMO access fault（原子操作） | — | `amoswap` 系列落到非法地址 |

## 崩溃指纹表（ArchTskStackInit 的逐寄存器 magic——比 ARM 的单一 0xCACACACA 更精细）

> 原理：`ArchTskStackInit`（los_context.c:88-107）给新任务栈预填 magic 值——**崩溃时哪个寄存器仍是 magic，哪个就没被恢复/使用过**，直接定位未跑起来的环节：

| 寄存器 | magic 值 | 崩溃时仍= magic 的含义 |
|--------|---------|----------------------|
| `tp` | `0x02020202` | 任务从未真正执行到使用 tp 的代码 |
| `sp` | `0x03030303` | 任务栈帧从未建立（调度没切进来） |
| `s11` | `0x04040404` | ↓ 依次类推：s11..s1 是 callee-saved—— |
| `s10` | `0x05050505` | 仍为 magic 说明该寄存器未被任何被调函数保存使用，|
| `s9` | `0x06060606` | **从 s11 向 s1 逐个消失的边界＝任务执行深度** |
| `s8` | `0x07070707` | |
| `s7` | `0x08080808` | |
| `s6` | `0x09090909` | |
| `s5` | `0x10101010` | |
| `s4` | `0x11111111` | |
| `s3` | `0x12121212` | |
| `s2` | `0x13131313` | |
| `s1` | `0x14141414` | |
| （栈底字） | `0xCACA` | 任务栈溢出检测：栈底字被改写即溢出踩堆（对偶 ARM 的 PC=0xCACACACA） |

> 用法：halt 后 `regs` 输出对表查——`tp/sp` 仍为 magic → 调度器没切到该任务（查 `g_taskScheduled`/`g_losTask`）；只有 `s11` 是 magic → 任务跑起来了但很浅就崩。

## 内核变量（与 ARM 共用，见 [`../debug-l0.md`](../debug-l0.md) §5）

`g_taskScheduled` / `g_losTask.*` / `g_sysTickTimer` 的读法两架构一致（地址经 `nm OHOS_Image` 取，`mem32` 读）——RISC-V 下这是调度器状态的**主判据**（无 PSP 可查）。

## 常见根因速查（RISC-V 专属）

| 症状 | 根因 | 参考 |
|------|------|------|
| Illegal instruction（code 2）+ 反汇编是 FP 指令 | 软浮点 ABI 下混入硬浮点目标（`-march` 带 f 但 `-mabi=ilp32`） | supported.blocked_when 的硬浮点边界（oh-chipadapt-l0/arch/riscv32.yml） |
| Store/Load access fault，`mtval` 在 RAM 顶外 | heap 界算错（`__heap_size` 与 .ld 堆界不符 / RAM 顶写错） | linker_generate.md |
| 异常进不去（无输出且 mepc 停在 ROM） | `mtvec` 被 ROM/前级 boot 锁定 | interrupt_vector_riscv.md 陷阱 |
| mcause=7 频繁但 tick 不走 | `MTIMERCMP` 地址错（asm/soc.h）→ 比较值没写对 | kernel_init.md 步骤 3 |
| 首次任务切换崩、`s*` 全 magic | 任务栈没建好——`__start_and_irq_stack_top`/`__except_stack_top` 缺失或与 .ld 不一致 | linker_generate.md 符号契约 |
