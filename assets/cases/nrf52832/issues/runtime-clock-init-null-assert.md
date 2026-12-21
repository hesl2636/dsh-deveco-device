# nrfx_clock_init 传 NULL：ASSERT 死循环（编译期不报错）

```yaml
---
signature:
  - "BoardClockInit 后系统死机，halt 见 NRFX_ASSERT 死循环"
  - "nrfx_clock_init(NULL) 编译通过但运行死循环"
chip: nrf52832
phase: runtime
levels: [L0]
task: generate_kernel_init
arch: [cortex-m]
sdk_family: [nrfx]
layer: driver
verified_on: nrf52832
---
```

## 症状

编译零告警，运行到 BoardClockInit 即死机。halt 见 PC 停在 nrfx ASSERT。

## 根因（≤3 行）

`nrfx_clock_init` 内部 `NRFX_ASSERT(event_handler)`：handler 为 NULL 时断言死循环。断言是运行时检查，编译期不报错。

## 修复（可直接执行）

```c
static void clock_event_handler(nrfx_clock_evt_type_t type) { (void)type; }
nrfx_clock_init(clock_event_handler);   // 传非空 handler（空实现即可）
nrfx_clock_enable();                    // 必须调用，否则中断未初始化
```

## 验证

`grep "nrfx_clock_init" device/board/.../src/board.c` → 参数为函数名非 NULL；时钟启动、HFCLK 正常。

## 预防

nrfx 带 `*_init(handler)` 签名的 API 一律传非空。

## 关联

- 同型案例：`runtime-gpiote-pin-uninitialized.md`（nrfx ASSERT 家族）
