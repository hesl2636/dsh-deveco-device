# CP/AP UART0 分时复用：CP 校准日志混杂 XTS 输出

```yaml
---
signature:
  - "cp0: 日志混杂 XTS 输出"
  - "CP 射频校准日志覆盖 AP 输出"
  - "XTS 测试输出被 CP 日志打断"
  - "bk_printf_silence"
  - "shell_uart RX ISR"
  - "UART0 双核共享"
chip: bk7259
phase: runtime
levels: [L0]
task: validate_flash
arch: [cortex-m55]
sdk_family: [beken-armino]
layer: uart
verified_on: bk7259
---
```

## 症状
BK7259 CP 核（Cortex-M52）和 AP 核（Cortex-M55）共享 UART0 物理串口。CP 的射频校准日志（`cp0:cal:I(121):g_rx_dc_gain_tab...`）在 AP 的 XTS 测试输出期间持续输出，导致日志混杂、可读性极差、XTS 结果难以解析。

## 根因
Armino SDK 的 CP 核在启动后持续输出射频校准日志到 UART0。AP 核的 OHOS_SystemInit（含 XTS 注册）在 CP 还在输出校准日志时就开始执行，两个核的输出在同一个 UART 上交叉。

## 修复（可直接执行）
**三步**：

1. CP 核 silence — `/root/armino/bk_avdk_smp/cp/components/bk_system/printf_base.c`（Armino SDK 仓库，非 OH 工作目录）加 `bk_printf_silence()` 函数，CP main 运行后调用：
```c
void bk_printf_silence(void) {
    g_printf_enable = 0;  // 禁止 CP printf 输出
}
```
`/root/armino/bk_avdk_smp/cp/components/bk_startup/system_main.c` 在 "CP main running" 后调用 `bk_printf_silence()`。

2. CP UART RX ISR 禁用 — `/root/armino/bk_avdk_smp/cp/components/bk_cli/shell_uart.c` 注释 RX ISR 注册（CP 不再处理 UART 输入，AP 独占）。

3. AP 等 CP silence — `device/board/bekencorp/bk7259/liteos_m/src/main.c`（OH 工作目录）的 `entry_main()` 中，OHOS_SystemInit **之前**等 CP 静默：
```c
// 等 CP silence（轮询 UART RX FIFO 直到 ~0.5s 无数据）
uint32_t quiet = 0;
while (quiet < 0x200000) {
    if (*fifo_status & (0xFFu << 8)) { (void)*fifo_port; quiet = 0; }
    else { quiet++; }
}
```

## 验证
```bash
# Armino SDK 仓库（非 OH 工作目录）
grep "bk_printf_silence" /root/armino/bk_avdk_smp/cp/components/bk_system/printf_base.c
grep "bk_printf_silence" /root/armino/bk_avdk_smp/cp/components/bk_startup/system_main.c
grep -n "rx_isr\|bk_uart_register_rx" /root/armino/bk_avdk_smp/cp/components/bk_cli/shell_uart.c  # 应被注释
# OH 工作目录
grep "quiet.*0x200000\|CP silent" device/board/bekencorp/bk7259/liteos_m/src/main.c
```
烧录后：CP 校准日志输出完后 "CP silent"，之后只有 AP 的干净 XTS 输出。

## 预防
1. 双核共享 UART 的芯片，CP 核初始化完成后必须 silence（禁止 printf）——CP 侧改动在 Armino SDK 仓库（`/root/armino/bk_avdk_smp/cp/components/`），非 OH 工作目录
2. AP 的 OHOS_SystemInit 应在 CP silence 之后执行（等 CP 静默再初始化 OH 系统）
3. CP 的 UART RX ISR 应禁用（AP 独占输入处理）

## 关联
- 前置：CP/AP 双核启动，CP 先初始化射频
- 后续：XTS 输出在 CP silence 后干净显示
