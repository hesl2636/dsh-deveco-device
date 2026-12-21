# GPIOTE 引脚未 out_init：printf 一次后卡死

```yaml
---
signature:
  - "printf 只打印一次，LED 不亮，任务卡死"
  - "nrfx_gpiote_out_toggle 触发 NRFX_ASSERT 死循环"
chip: nrf52832
phase: runtime
levels: [L0]
task: adapt_driver
arch: [cortex-m]
sdk_family: [nrfx]
layer: driver
verified_on: nrf52832
---
```

## 症状

printf 只打印一次，LED 不亮，任务卡死。halt 见 PC 停在 NRFX_ASSERT 的死循环。

## 根因（≤3 行）

`BoardGpioInit` 只调 `nrfx_gpiote_init()` 未调 `nrfx_gpiote_out_init()` 配置引脚为输出模式；`nrfx_gpiote_out_toggle` 对未初始化引脚调用触发 `NRFX_ASSERT` 死循环。

## 修复（可直接执行）

在 `nrfx_gpiote_out_toggle()` 之前补调：

```c
nrfx_gpiote_out_config_t cfg = NRFX_GPIOTE_CONFIG_OUT_SIMPLE(false);
nrfx_gpiote_out_init(NRF_GPIO_PIN_MAP(0, 13), &cfg);
```

## 验证

`grep "nrfx_gpiote_out_init" device/board/.../src/board.c` → 有输出且先于 out_toggle；LED 闪烁、printf 持续输出。

## 预防

nrfx 外设 init 与 pin 级 init 是两层调用，缺一即 ASSERT。

## 关联

- 泛化：nrfx ASSERT 类死循环的统一形态——`nrfx_clock_init(NULL)` 同型（见 `runtime-clock-init-null-assert.md`）
