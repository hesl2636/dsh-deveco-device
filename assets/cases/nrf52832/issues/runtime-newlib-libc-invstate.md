# BUILD.gn 链接 -lc（newlib）：异常上下文 INVSTATE HardFault

```yaml
---
signature:
  - "INVSTATE HardFault"
  - "_svfprintf_r"
  - "异常处理/中断上下文中调用 printf 后二次崩溃"
chip: nrf52832
phase: runtime
levels: [L0]
task: generate_kernel_init
arch: [cortex-m]
sdk_family: []
layer: build
verified_on: nrf52832
---
```

## 症状

异常上下文（HardFault handler / 中断）中调用 printf 后二次崩溃，CFSR 显示 INVSTATE（尝试切换到非 Thumb 状态执行）。

## 根因（≤3 行）

BUILD.gn `libs` 加了 `"c"` → 链接 newlib 的 libc.a 而非 OH musl libc。newlib `vsprintf`→`_svfprintf_r` 路径在异常上下文中触发 INVSTATE HardFault。

## 修复（可直接执行）

1. 删除 BUILD.gn libs 中的 `"c"`（OH musl libc 由构建系统自动提供）
2. 同时确认 board.c 无 newlib 函数覆盖（`memcpy`/`memset`/`strlen` 等一律不自定义）

## 验证

`grep '"c"' device/board/nordic/nrf52832/liteos_m/BUILD.gn` → 无输出；`nm` 产物中 `vsprintf` 来自 musl 而非 `_svfprintf_r`；异常上下文 printf 不再二次崩溃。

## 预防

L0 工程禁止 `-lc`/newlib 覆盖）。

## 关联

- 泛化：OH 轻量系统 libc 由构建系统统一供给，板级不得引入第二套 libc（同型坑：手写 memcpy 覆盖）
