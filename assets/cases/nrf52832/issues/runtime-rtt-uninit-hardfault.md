# RTT 未初始化先 printf：首次输出即 HardFault

```yaml
---
signature:
  - "首次 printf 即 HardFault"
  - "RTT control block uninitialized"
chip: nrf52832
phase: runtime
levels: [L0]
task: generate_kernel_init
arch: [cortex-m]
sdk_family: []
layer: sdk-glue
verified_on: nrf52832
---
```

## 症状

BoardInit 中第一条 printf 触发 HardFault。

## 根因（≤3 行）

未调用 `SEGGER_RTT_ConfigUpBuffer` 初始化 RTT 控制块就直接写 RTT 缓冲，写未初始化控制块 → HardFault。

## 修复（可直接执行）

BoardInit 首行（任何 printf 之前）加：

```c
SEGGER_RTT_ConfigUpBuffer(0, "RTT", NULL, 4096, SEGGER_RTT_MODE_NO_BLOCK_SKIP);
```

（`ConfigUpBuffer` 内部完成初始化，不需要先调 `SEGGER_RTT_Init`。）

## 验证

`grep -n "SEGGER_RTT_ConfigUpBuffer" device/board/.../src/board.c` 行号先于首次 printf；启动日志完整输出。

## 预防

日志通道初始化是 BoardInit 第一步。

## 关联

- 泛化：所有懒初始化日志通道（RTT/UART DMA）同型——首次使用点必须在初始化点之后
