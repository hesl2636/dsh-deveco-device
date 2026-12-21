# ShellTask 忙等待阻塞调度器：UartGetc 不 yield → hctest 无法触发

```yaml
---
signature:
  - "OHOS # 出现后输入 task 只有 ShellTask Running"
  - "hctest 不触发"
  - "XTS 测试不运行"
  - "Bootstrap 任务 Pend 状态"
  - "UartGetc busy wait"
  - "LOS_TaskDelay missing in getc loop"
  - "ShellTask 优先级 3 独占 CPU"
chip: bk7259
phase: runtime
levels: [L0]
task: xts_verify
arch: [cortex-m55]
sdk_family: [beken-armino]
layer: board
verified_on: bk7259
---
```

## 症状
调度器启动后 `OHOS #` 提示符出现，输入 `task` 命令发现：
- ShellTask（优先级 3）永远 **Running**
- Bootstrap（优先级 9）、hiview、Broadcast 等任务永远 **Ready/Pend** 得不到执行
- hctest 框架不初始化，XTS 测试不运行
- 系统看似"活着"（shell 能交互）但实际只有 ShellTask 在跑

## 根因
`UartGetc()` 在 while 循环中**忙等待** UART RX FIFO（bit 21 = fifo_rd_ready），不释放 CPU：

```c
uint8_t UartGetc(void) {
    while ((*fifo_status & (1u << 21)) == 0u) {
        // 空循环——独占 CPU
    }
    return (uint8_t)((*fifo_port >> 8) & 0xFFu);
}
```

ShellTask 优先级 3（高于 Bootstrap 的 9，数字小=优先级高），UartGetc 不让出 CPU → Bootstrap 任务永远得不到调度 → SAMGR 不完成 Bootstrap → hctest service 不初始化 → XTS 不触发。

## 修复（可直接执行）
`device/board/bekencorp/bk7259/liteos_m/src/board.c` 的 `UartGetc()` while 循环加 `LOS_TaskDelay(1)`：

```c
uint8_t UartGetc(void) {
    volatile uint32_t *fifo_status = ...;
    volatile uint32_t *fifo_port = ...;
    while ((*fifo_status & (1u << 21)) == 0u) {
        LOS_TaskDelay(1);  // 释放 CPU 给其他任务
    }
    return (uint8_t)((*fifo_port >> 8) & 0xFFu);
}
```

## 验证
```bash
# 确认 UartGetc 有 LOS_TaskDelay
grep -A 3 "UartGetc" device/board/bekencorp/bk7259/liteos_m/src/board.c | grep LOS_TaskDelay
```
烧录后：`task` 命令显示 ShellTask 在 Running/Pend 切换，Bootstrap 完成，hctest 自动触发，XTS 测试输出出现。

## 预防
1. **Shell 任务不得忙等待 IO**——任何输入轮询循环必须加 LOS_TaskDelay 让出 CPU
2. 优先级高的任务（shell/debug）如果忙等待，会饿死所有低优先级任务（Bootstrap/hctest等）
3. "shell 能交互但其他任务不跑"是忙等待独占 CPU 的典型症状
4. `task` 命令是最好的诊断工具：看是否有多个任务在 Ready/Pend 切换，还是只有一个 Running

## 关联
- 前置：PendSV/VTOR 修复后调度器能切换，但 ShellTask 独占导致其他任务不跑（见 runtime-pendsv-vtor-not-initialized.md）
- 后续：ShellTask yield 后 hctest 通过 SAMGR 消息触发 INIT_TEST_CALL() → XTS 测试运行
