# 踩坑速查（L0，跨类）

> 跨芯片运行时陷阱的**跨类速查**（不属于某一个类的判断树）；编译/链接期错误见 `../../compile/compile-l0.md` 步骤 4，芯片专属坑查 `cases/<chip>/issues/`。
> 类内判定仍走 [`crash.md`](crash.md) / [`crash-arm.md`](crash-arm.md) / [`crash-riscv.md`](crash-riscv.md) / `not-finished.md` / `lost-after-finish.md` / `result-mismatch.md`。
> **指纹技术两架构通用、值按 arch 换**：cortex-m 是 `PC=0xCACACACA` + `0x10101010` 类填充值；riscv32 是逐寄存器 magic 表（`tp=0x02020202`/`sp=0x03030303`/`s11=0x04040404`…见 `crash-riscv.md`）。未标注 arch 的条目两架构适用；标注（cortex-m）的仅 ARM。

| 陷阱 | 症状 | 修复 |
|------|------|------|
| 向量表少保留条目（cortex-m） | IPSR=外部中断，PC 在 0x100 附近 | 补足 4 个 Reserved `.word 0`（crash.md §3 分支处理（向量表）） |
| IRQ handler 缺失/递归（cortex-m） | 上电死机在 `b .` / INVSTATE | board.c 手动桥接 handler 调 SDK irq 处理函数 |
| __stack_chk_fail 调 LOS_Panic | Lockup / 持续复位 | 改 while(1) {}，或 BUILD.gn 移除 stack_protector |
| board.c 覆盖 libc 函数 | INVSTATE in memcpy/vsprintf（cortex-m）；Illegal instruction（riscv32） | 删除覆盖，不加 "c" |
| RTT ConfigUpBuffer 前写 RTT | HardFault 无输出 | ConfigUpBuffer 必须在首次 printf 之前 |
| SEGGER_RTT_MEMCPY_USE_BYTELOOP 被定义 | RTT 写入变慢/异常 | 不定义，用默认 memcpy |
| PendSV stmia 覆盖异常帧（M0，cortex-m） | PC=0x10101010 等填充值 | sub+str 替代 stmia（crash-arm.md §Cortex-M0 无 CFSR 时的诊断） |
| IPC MUX_LIMIT=8 (XTS) | IPSR=0 但无 XTS 输出（riscv32：mcause 全 0 且无输出） | 增大到 16（`../../xts/xts-l0.md` 步骤 1） |
| _sbrk 与 LOS_MemInit 堆冲突 | 内存损坏 / 随机复位 | 移除 syscall_stubs.c，用 nosys |
| 修改固件后地址沿用旧值 | addr2line 定位到错误函数 | 每次编译后 nm 重取（../debug-l0.md §5 内核状态） |
| hiview_lite 栈 1024 溢出 | stack overflow 警告 + heap broken node，崩溃在 TaskEntry/samgr 消息分发 | `hiview_lite_stack_size` = 2048（config.json features） |
| 相邻任务栈溢出踩堆 | heap broken node + prev=小整数，坏块为 rodata/向量表数据 | 查崩溃现场相邻任务栈，勿先怀疑堆实现 |
| TaskContext FPU 帧错配（M4F，cortex-m） | 首次任务切换 PC=0xCACACACA，SP=栈顶-0x44；止于 `Entering scheduler` 静默 | target_config.h 确认 include 芯片头（`__FPU_USED` 自动定义）；反汇编 ArchTskStackInit 应 `subs r1,#204`，仍 `#68`=ninja 未重编（rm .o） |
| ROM 动过 tick 源（cortex-m SysTick） | SysTick LOAD 为垃圾值，时序错乱 | 切 SDK porting tick：LOSCFG_USE_SYSTICK=0 + PMU timer |
| 首次任务切换即崩 | 日志止于 `Entering scheduler` | cortex-m：halt 读 IPSR/CFSR/PSP 查 FPU 帧或 PendSV；riscv32：halt 读 mcause/mepc/sp 查 `crash-riscv.md` 逐寄存器 magic |
| `mtvec` 被 ROM 锁定（riscv32） | `csrw mtvec` 执行了但异常仍进旧入口 | 走 SDK 启动（merge）——厂商启动已处理锁定 |
| `LOSCFG_PLATFORM_HWI_WITH_ARG` 未置 1（riscv32） | 编译期 `#error` | target_config.h `#define LOSCFG_PLATFORM_HWI_WITH_ARG 1` |
