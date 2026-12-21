# 时钟未上电，tick失效，XTS无法进行
---
signature:
  - "Entering scheduler 后 TIMER0_2 不计数"
  - "ICU bit8 未使能"
  - "ArchHwiCreate already-created"
  - "TIMER0_2 clock gate bit20"
  - "0x00802A00 只写/回读周期值"
  - "READ_CTL 0x00802A10 READ_VALUE 0x00802A14"
  - "bk_timer_init 清 TIMER0_2_CTL bit0-2"
  - "ALIVE tick 30s 增量 3000 = 100Hz"
chip: bk7238
phase: runtime
levels: [L0]
task: validate_flash
arch: [arm9]
sdk_family: [beken-beken378]
layer: kernel
verified_on: bk7238
---

# TIMER0_2 时钟未上电 + tick 注册/寄存器语义错误：Entering scheduler 后停住

## 症状

Entering scheduler 后停在 OsSchedStart 内（s1..s5 全打印后无输出）；无 IRQ、无 SWI、无异常；实测 TIMER0_2 计数不增长、ICU bit8 未使能。后续版本还会出现：tick 能进中断但时间基准翻倍（getCycle 读错寄存器），或 driver_init 后 tick 停摆（bk_timer_init 清 CTL）。

## 根因
TIMER0_2 由 ICU_PERI_CLK_PWD bit20（PWD_TIMER_26M_CLK）门控，主线 arm9 SysTickStart 只清 bit21；LOSCFG_USE_SYSTEM_DEFINED_INTERRUPT=0 下 ArchHwiCreate(8) 返回 already-created，tick 必须走 intc 链。
26MHz（不是 32.768kHz）：0x00802A00 只写/回读为周期值，实时计数走 READ_CTL(0x00802A10)→READ_VALUE(0x00802A14)；period=26MHz/100Hz=260000，不是 328；读错寄存器会使时间基准翻倍。
driver_init 的 bk_timer_init 清 TIMER0_2_CTL bit0-2 导致 tick 停摆，必须在 driver_init 后重装 period/CTL 并确认 IRQ8 归属。

## 修复（可直接执行）

1. BoardEarlyInit（LOS_KernelInit 之前）：清 ICU_PERI_CLK_PWD(0x00802008) bit20 PWD_TIMER_26M_CLK。
2. BoardInit（driver_init 之后）：BoardTickHwStart 重装 0x00802A00 period=260000、0x00802A0C CTL（bit0 EN + bit3-5 DIV + bit7 INT）；intc_service_change_handler(8, BoardTickIsr) 显式接管 IRQ8（同优先级重复 register 会被 SDK 拒绝/重复入链），再 intc_enable(8)。
3. tick ISR：BoardTickIsr 先清 TIMER0_2 ch0 中断位（只清 ch0，IRQ8 与 TIMER3_5 共用），再 ArchTickCycleAccumulate() → OsTickHandler()。
4. BoardTickCycleGet：写 READ_CTL(0x00802A10) bit0，带 120000 次超时轮询，读 READ_VALUE(0x00802A14)；返回 g_tickCycleAcc + count（递增计数器需中断累加保证多次绕回单调）；不要读 0x00802A00（周期值）。
5. 初始 period 用 260000（26MHz/100Hz），不要用 328（32.768kHz 旧口径），也不要用 0xFFFFFFFF（首次读数会爆到 40 亿）。

## 验证

~~~bash
grep -n "ICU_PERI_CLK_PWD" device/board/beken/bk7238/liteos_m/src/board.c
# 应命中 bit20 清零
grep -n "intc_service_register(8\|intc_service_change_handler(8" device/board/beken/bk7238/liteos_m/src/board.c
# 应命中 tick 注册/接管
grep -n "0x00802A10\|0x00802A14" device/board/beken/bk7238/liteos_m/src/board.c
# 应命中 READ_CTL/READ_VALUE，而不是只读 0x00802A00
# 上板：IRQ 可触发，日志从 Entering scheduler 前进到 T1→T2→ALIVE
# ALIVE tick 30s 增量 = 3000（100Hz）为通过；若 ≈6000/倒退则计数方向或寄存器读法仍错
~~~

## 预防

时钟未上电前写外设寄存器会被静默丢弃，先上电再编程；使用 LOSCFG_USE_SYSTEM_DEFINED_INTERRUPT=0 的 port 不要依赖 ArchHwiCreate 注册中断，改走 SoC 自有中断分发；定时器寄存器语义必须查源码/实测（period 与 live count 分开），并在 driver_init 之后重装 CTL；上板用 ALIVE tick 增量校验 100Hz。

## 关联

- 泛化：_generic/kernel/liteos-m-diag.md 的 tick 源规范；本案例是 Beken ARM9 定时器的补充。
- 本案例已由 32.768kHz/period=328 旧口径修正为 26MHz/100Hz/260000，并补充 0x00802A00 周期值 / READ_CTL-READ_VALUE 实时计数 / bk_timer_init 清位 / intc_service_change_handler 四个关键事实。
- 验证：BK7238 上板 ALIVE tick=3055→6055（30s 增量 3000 = 100Hz），XTS 启动到 T2/ALIVE。
