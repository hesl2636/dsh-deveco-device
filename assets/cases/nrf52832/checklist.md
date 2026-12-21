# nrf52832 适配进度清单

> **数据源声明**：一手记录在 conductor/runs/<run_id>/ 台账（ledger.md + ledger/<node>-<task>.md）。本文件当前为过渡态手工首建（无 run 存量），ledger 接入后由 `gen-lib.sh nrf52832 checklist` 重新生成取代；卡点详情已晋升为 issues/。

## 时间线（一行一事）

- L0 全流程完成：工程创建 → 内核导入（nrfx 三件套）→ 链接/启动/内核初始化 → 编译烧录 → XTS 139/139 PASS（M5）

## 卡点索引（按阶段）

| 阶段 | 卡点 | 案例 |
|---|---|---|
| 内核导入 | 胶水层含 nrfx_irqs.h → handler 重复定义/递归 | `issues/compile-nrfx-irqs-include.md` |
| 内核导入 | nrfx 驱动 ENABLED 默认 0 → 空 .o 链接失败 | `_generic/sdk/nrfx.md` |
| 内核初始化 | 首次 printf 即 HardFault（RTT 未初始化） | `issues/runtime-rtt-uninit-hardfault.md` |
| 内核初始化 | 上电死机 `b .`（POWER_CLOCK handler 缺失） | `issues/runtime-power-clock-deadloop.md` |
| 内核初始化 | NRFX_ASSERT 死循环（clock_init NULL / gpiote 未 out_init） | `issues/runtime-clock-init-null-assert.md`、`issues/runtime-gpiote-pin-uninitialized.md` |
| 内核初始化 | 异常上下文 printf 二次崩溃（-lc 链 newlib） | `issues/runtime-newlib-libc-invstate.md` |
| 编译 | RTT LOCK 用 CMSIS 函数链接失败 | `issues/compile-rtt-lock-cmsis.md` |
