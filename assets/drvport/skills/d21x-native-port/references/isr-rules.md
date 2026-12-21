# ISR 域规则（F1 实证）

> 用途：六步法 ③rewrite 的 ISR 域纪律 + diagnose 步 F1 类归类依据 + green-compare 的
> 已知差异豁免背书。硬规则，不可协商。

## F1 实证记录（wdt 试点，d211db 上板 2026-12-02）

场景 S6/S7（预超时 IRQ 风暴，A/B 同镜像）：

```
# B 侧（native 驱动，IRQ handler 内 printf）：
Watchdog chan0 IRQ happenedrtt2los: mutex take in interrupt (fslock, caller 0x40035530)
Watchdog chan0 IRQ happened ×158
```

根因链：native ISR 内 `printf` → newlib stdout 锁（fslock）→ rtt2los 检测「中断内取互斥」→
告警 + 取锁失败被**忽略**（无死锁，但输出交错 + 日志噪声）。A 侧 `rt_kprintf` 走轮询无此问题。
行为本身等价（风暴次数差异 = 原测试 handler 不清中断源的原味行为），但输出质量不可接受。

## 规则

1. **ISR 域禁 printf/LOG_*/rt_kprintf**：IRQ handler、中断回调、以及「会在中断上下文被执行的
   任何路径」一律禁打印。
2. **必须立即输出 → H-01**：`aic_console_putc(char)` / `aic_console_puts(const char*)`
   （HAL poll 发送，不进 newlib、不取锁、不阻塞任务调度）。
3. **默认做法（优先）**：handler 只做三件事——清中断源（hal 调用，序列 1:1）+ 记事件
   （置标志/计数器）+ 延迟打印（任务上下文出 ISR 后补输出）。
4. **ISR 域可用的同步原语**：`LOS_SemPost`（done 侧）可用；`LOS_SemPend`/`LOS_Mux*`/
   `LOS_TaskDelay` 禁用；`LOS_IntLock/Unlock` 可用（临界区保护用）。
5. **归类**：F1 类现象（输出交错/fslock 告警/中断取锁）归**基建问题**，回 H-01 修
   （换 aic_console_* 或延迟打印），**不当驱动缺陷**改驱动逻辑；修复后重跑该场景 A/B 对。
6. **豁免背书**：green-compare 对 ISR 输出交错的 volatile 豁免，必须引用本文件条目 + 场景
   日志指针；无背书的豁免门禁拒收。

## 判定输入

- 「中断上下文」判据：符号调用链能到达 IRQ 向量表注册的 handler（`aicos_request_irq`/
  `drv_irq_register` 的回调闭包），即视为 ISR 域；拿不准的按 ISR 域处理（保守侧）。
- A/B 日志里出现 `mutex take in interrupt` 类告警行 = F1 签名，直接归基建问题。
