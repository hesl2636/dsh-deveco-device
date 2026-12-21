# 崩溃 · ARM Cortex-M 现场判读（CFSR/HFSR）

> 由 [`crash.md`](crash.md) §4 按 arch 路由到本文。ARMv6-M（M0/M0+，无 CFSR）与 ARMv7-M（M3/M4/M7，M4F 含 FPU 扩展帧）的差异都在文内标注；
> riscv32 走 [`crash-riscv.md`](crash-riscv.md)。

## 寄存器

HardFault 时读 CFSR (0xE000ED28) 及配套故障寄存器（`oh_jlink_debug(action="crash")` 一次取回；批处理脚本见 [`../debug-l0.md`](../debug-l0.md) §4）：

| 寄存器 | 地址 | 作用 |
|---|---|---|
| CFSR | 0xE000ED28 | bit0-7 MemFault，bit8-15 BusFault，bit16-31 UsageFault |
| HFSR | 0xE000ED2C | bit30 FORCED（可配置 fault 升级为 HardFault）/ bit1 VECTTBL |
| DFSR | 0xE000ED30 | 调试状态 |
| **MMFAR** | **0xE000ED34** | **MemFault 目标地址** |
| **BFAR** | **0xE000ED38** | **BusFault 目标地址** |
| AFSR | 0xE000ED3C | 辅助（厂商定义） |

> Cortex-M0 无 CFSR/HFSR，读出全 0 正常。M0 诊断见本文 §Cortex-M0 无 CFSR 时的诊断。

## 第一步：先看 HFSR 和故障地址

```
HFSR.bit30 (FORCED) = 1？
    ├── 是 → 真实原因是 CFSR 中的可配置 fault，继续走 CFSR 位速查
    └── 否 →
        ├── HFSR.bit1 (VECTTBL) = 1 → 向量表读取出错 → 检查 SCB->VTOR 和向量表
        └── 都为 0 → 直接 HardFault 或 Lockup（见 §Lockup）

MMFAR / BFAR 是否为可信地址？（前提：MMARVALID(bit7)/BFARVALID(bit15) = 1）
    ├── ≈ 0x00000000 → 空指针解引用（最常见）→ addr2line 定位 PC
    ├── RAM 地址越界 → 野指针 / 数组越界
    └── 未对齐地址 → UNALIGNED 或对齐错误
```

> 先看 MMFAR/BFAR 比逐位走 CFSR 快——valid 时直接给出故障地址，配合 addr2line 即可定位。可用 `python3 assets/skills/validate/scripts/diag_parse.py <diag.txt> [g_losTask地址]` 结构化解析。

## CFSR 位速查

| 位 | 名称 | 含义 | 定位方向 |
|---|------|------|---------|
| bit0 | IACCVIOL | 指令访问违例 | MMFAR 指向 RAM → 栈溢出覆盖返回地址，检查 PSP 与栈底距离 |
| bit1 | DACCVIOL | 数据访问违例 | MMFAR≈0 → 空指针；栈顶附近 → 栈溢出写穿 |
| bit8 | IBUSERR | 指令总线错误 | PC 超出 Flash → 检查链接地址/向量表/函数指针 |
| bit9 | PRECISERR | 精确数据总线错误 | BFAR 有效，直接拿 BFAR + 异常帧 PC 定位 |
| bit10 | IMPRECISERR | 非精确数据总线错误 | PC 不是故障点，查 PC 之前近期函数的指针写 |
| bit16 | UNDEFINSTR | 未定义指令 | Flash 损坏/编译器 bug/链接地址错 → addr2line + objdump 反汇编 |
| bit17 | INVSTATE | 非 Thumb 指令（**最常见**） | 见 §INVSTATE 决策树 |
| bit18 | INVPC | 异常返回非法 PC | EXC_RETURN 损坏；M0 与 PendSV stmia 相关（见本文 §Cortex-M0 无 CFSR 时的诊断） |
| bit19 | NOCP | 协处理器不可用 | FPU 指令但 CPACR 未开 → SystemInit 中使能 `SCB->CPACR |= (0xF << 20)` 或确认软浮点 |
| bit20 | STKOF | 入栈溢出（仅 M23/M33） | M0/M4 无此位，栈溢出表现为 DACCVIOL/IACCVIOL |
| bit24 | UNALIGNED | 未对齐访问 | MMFAR 不更新；从异常帧 PC + R0-R3 反推指针来源（packed 结构体/指针运算） |

## INVSTATE 决策树（bit17，最常见的 HardFault）

```
读 PSP 异常帧 (mem32 <PSP> 8，M4F 带 FPU 为 26 字见 §M4F FPU 扩展异常帧)
取 PC (异常帧第 7 个字)
    │
    ├── PC 是有效 Flash 地址？
    │   │
    │   ├── 是 → addr2line 定位函数
    │   │   │
    │   │   ├── PC 在 bl 指令上？
    │   │   │   → bl 不会导致 INVSTATE（总是保持 Thumb 模式）
    │   │   │   → 异常帧被 HalExcHandleEntry 修改
    │   │   │   → 原始异常在 HalExcHandleEntry 调用 printf 时二次异常
    │   │   │   → printf 调用链排查（按 log_source）：
    │   │   │       ├── (rtt) SEGGER_RTT_vprintf → _WriteNoCheck → memcpy
    │   │   │       │   → grep 排除: board.c 是否覆盖 memcpy？BUILD.gn libs 是否含 "c"？
    │   │   │       └── vsprintf → _svfprintf_r → tbh 跳转表
    │   │   │           → grep 排除: board.c 是否覆盖 vsprintf？BUILD.gn libs 是否含 "c"？
    │   │   │
    │   │   ├── PC 在 tbh/tbb 指令上？
    │   │   │   → 跳转表越界，检查索引值（通常是 newlib _svfprintf_r 内部跳转表）
    │   │   │
    │   │   └── PC 在函数入口（第一条指令）？
    │   │       → bx 目标地址是偶数 → 函数指针缺少 Thumb bit (bit0)
    │   │       → 检查 PendSV 上下文切换：TaskContext.uwPC 是否有 Thumb bit
    │   │       → 检查 HalStartToRun 中 bx r6 的目标
    │   │
    │   └── 否（如 0xFFFFFFFE）→ Lockup（见 §Lockup）
    │
    ├── PSP = 0（无任务上下文）→ 异常在 main/MSP 上
    │   → 检查 LOS_KernelInit 是否返回
    │   → 检查 BoardInit 中的驱动调用
    │
    └── PSP ≠ 0（有任务上下文）→ 异常在任务中
        → 检查 SystemInitTask 是否执行（日志有无 T2）
        → 检查 OsQueueOperate（SAMGR 服务通信）
        → 检查任务栈是否溢出（PSP 与栈底距离）
```

> `bl` 指令不会导致 INVSTATE。如果 PC 指向 `bl`，说明异常帧被 HalExcHandleEntry 修改，原始异常在 printf 调用链中触发二次异常。

## Lockup（PC=0xFFFFFFFE 等，HardFault handler 自身崩溃）

- HardFault handler 执行中再次 fault → LOCKUP 状态，只能复位
- HalExcHandleEntry 中调用了有问题的函数（printf 链路 / LOS_Panic 二次崩溃）
- 排查：
  - `__stack_chk_fail` 是否调用了 LOS_Panic（会二次崩溃）→ 改 while(1) {}
  - handler 自身汇编是否有寄存器顺序问题（M0：`mov r2,sp` 须在 `sub sp,#32` 之后，见本文 §Cortex-M0 无 CFSR 时的诊断）
  - handler 栈（MSP）是否越界

## Cortex-M0 无 CFSR 时的诊断

M0 所有 fault 都映射到 HardFault 且无状态寄存器，诊断链：

1. 读 PSP 异常帧（mem32 <PSP> 8）取 R0-R3/R12/LR/PC/xPSR
2. addr2line 定位 PC
3. **异常帧完整性检查**：PC/LR 为 RAM 地址或初始填充值（0x10101010=R10 填充、0x11111111=R11 填充）→ PendSV `stmia` 覆盖了异常帧（见本文 §Cortex-M0 无 CFSR 时的诊断）
4. R3=0xFFFFFFFC 等异常值 → PendSV 恢复 R4 时被覆盖
5. 多 bug 叠加时逐个剥离（见本文 §Cortex-M0 无 CFSR 时的诊断）

## M4F FPU 扩展异常帧

Cortex-M4F（如 nRF52832）开了 FPU 后，若异常发生在 FPU 上下文激活（CONTROL.FPCA=1）时，硬件压栈为 **26 字**（基本 8 字 + S0-S15 + FPSCR + 保留字）：

- `mem32 <PSP> 26` 才能读全，基本 8 字仍在帧头，PC 仍是第 7 个字
- **判断是否扩展帧**：看 EXC_RETURN（LR 值）——bit4 = 0 → 扩展帧（26 字），bit4 = 1 → 基本帧（8 字）
- **栈用量判断**：PSP 与栈底距离要把扩展帧算进去（26×4=104B vs 8×4=32B）
- **lazy stacking 下 FPU 区不可信**：FPCCR（0xE000EF34）bit31/30 默认 1（惰性保存）——异常进入时只预留 FPU 栈空间不写入，dump 的 S 寄存器是陈旧数据。`mem32 0xE000EF34 1` 读 FPCCR 确认

## 定位速查

| 证据组合 | 结论 |
|---|---|
| MMFAR≈0 + PC 在业务函数 | 空指针解引用，查该函数指针参数来源 |
| MMFAR 在栈区边缘 + PSP 贴近栈底 | 栈溢出 |
| INVSTATE + PC=函数入口 | 函数指针缺 Thumb bit |
| INVSTATE + PC=bl 指令 | 异常帧被改，二次异常在 printf 链路 |
| INVSTATE + BUILD.gn libs 含 "c" | newlib 函数不兼容 |
| IBUSERR + PC 超出 Flash | 野函数指针 / 向量表错 |
| UNALIGNED（MMFAR 不更新） | packed/指针运算错误，从 PC + R0-R3 反推 |
| NOCP（M4F） | FPU 指令但 CPACR 未开，查 SystemInit |
| HFSR=0 + 持续复位 | 栈保护触发 LOS_Panic（__stack_chk_fail）或看门狗 |
