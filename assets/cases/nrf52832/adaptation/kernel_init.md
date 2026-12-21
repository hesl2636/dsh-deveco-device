# nrf52832 kernel_init（已跑通）

```yaml
---
chip: nrf52832
task: generate_kernel_init
mode: generate
---
```

## 概述

BoardInit 按"日志通道 → 时钟 → GPIO → UART"顺序初始化（顺序敏感）；内核参数按 64K RAM 档取值；libc 全部走 OH musl，板级零覆盖。

## 路径基准

| 基准 | 路径（worktree 相对） | 复制语义 |
|---|---|---|
| 板级根 | `device/board/nordic/nrf52832/liteos_m/`（board.c 在 src/，config.gni 在根，RTT 在 src/rtt/） | **替换** |
| soc 根 | `device/soc/nordic/nrf52832/liteos_m/`（target_config.h） | **替换** |
| RTT 源 | `<SDK>/external/segger_rtt/` → 复制到板级 `src/rtt/` | 源只读，目标随板级根替换 |

## 最终配置与代码

### BoardInit 顺序要点

> 文件：`device/board/nordic/nrf52832/liteos_m/src/board.c`

1. **RTT 初始化必须在首次 printf 之前**（案例 runtime-rtt-uninit-hardfault）
2. SystemInit 不在 BoardInit 中调用（startup 汇编 Reset_Handler 负责：errata 修复 + FPU 使能 + SystemCoreClock=64MHz）
3. 启动外部 32MHz HFCLK：`nrfx_clock_hfclk_start()`，否则外设工作不正常
4. POWER_CLOCK 等 IRQ handler 桥接（见 `interrupt_vector.md`，案例 runtime-power-clock-deadloop）
5. GPIO：`nrfx_gpiote_init()` + `nrfx_gpiote_out_init(引脚)` 成对（案例 runtime-gpiote-pin-uninitialized）
6. printf 重定向 RTT：用 `SEGGER_RTT_vprintf`（SEGGER_RTT_printf.c 中定义但头文件未声明，需 extern）
7. `__stack_chk_fail` 实现为 `while(1) {}`——不要调 `LOS_Panic`（异常处理中 printf 会二次崩溃）
8. 不覆盖 newlib 函数、不链接 `-lc`：OH musl libc 由构建系统自动提供（案例 runtime-newlib-libc-invstate）

### BoardClockInit 完整代码

> 文件：`device/board/nordic/nrf52832/liteos_m/src/board.c`

```c
static void clock_event_handler(nrfx_clock_evt_type_t type) { (void)type; }

static void BoardClockInit(void)
{
    nrfx_clock_init(clock_event_handler);  // 🚨 不能传 NULL（案例 runtime-clock-init-null-assert）
    nrfx_clock_enable();                    // 🚨 必须调用，否则中断未初始化
    nrfx_clock_lfclk_start();
    nrfx_clock_hfclk_start();
}
```

### RTT 配置

> 位置：板级 `device/board/nordic/nrf52832/liteos_m/src/rtt/`（源自 `<SDK>/external/segger_rtt/` 复制 4 文件）

从 SDK `external/segger_rtt/` 复制 4 个文件到板级 `src/rtt/`：

- `SEGGER_RTT_Conf.h`：精简为单平台 LOCK/UNLOCK 定义（删 SDK 模板 20+ 平台条件），`BUFFER_SIZE_UP` = 4096，用 `SEGGER_RTT_CONFIG_*` 宏前缀
- LOCK/UNLOCK 用内联汇编（🚨 不用 `__get_PRIMASK()`/`__set_PRIMASK()`，CMSIS 依赖致链接失败，案例 compile-rtt-lock-cmsis）：

```c
#define SEGGER_RTT_LOCK()   { \
    unsigned int LockState; \
    __asm volatile ("mrs %0, primask" : "=r" (LockState) :: "memory"); \
    __asm volatile ("cpsid i" ::: "memory");
#define SEGGER_RTT_UNLOCK() __asm volatile ("msr primask, %0" :: "r" (LockState) : "memory"); }
```

- `SEGGER_RTT.c`：`#ifndef BUFFER_SIZE_UP` 默认值改为 4096
- 不定义 `SEGGER_RTT_MEMCPY` / `SEGGER_RTT_MEMCPY_USE_BYTELOOP`（默认 memcpy 由 OH musl 提供，Thumb 兼容）
- `SEGGER_RTT_ConfigUpBuffer` 在 BoardInit 直接调用即可（内部完成初始化，不需先 `SEGGER_RTT_Init`）

### FUN_ARG_S / HiLogPrintf stub

> 文件：`device/board/nordic/nrf52832/liteos_m/src/board.c`

config.json **未包含** hilog_lite 时定义 stub；**包含时禁止定义**（multiple definition）。

### config.gni 平台宏

> 文件：`device/board/nordic/nrf52832/liteos_m/config.gni`

```gn
cflags = [
  "-DNRF52832_XXAA",
  "-DCONFIG_NFILE_DESCRIPTORS=16",          # 默认 64 撑爆 bss
  "-DCONFIG_NQUEUE_DESCRIPTORS=16",
  "-DCoreDebug=DCB",
  "-DCoreDebug_DEMCR_TRCENA_Msk=DCB_DEMCR_TRCENA_Msk",
]
# 🚨 不加 -DNRFX_LOG_ENABLED=0（nrfx_config.h 已定义）；不加 -lc（案例 runtime-newlib-libc-invstate）
```

### target_config.h 内核参数（64K RAM 档）

> 真实快照：`../configs/target_config.h`（下表为取值语境，以快照/源工程为准）

> 文件：`device/soc/nordic/nrf52832/liteos_m/target_config.h`

| 宏 | 值 | 说明 |
|----|-----|------|
| OS_SYS_CLOCK | 64000000 | 64MHz（外部 32MHz × 2） |
| OS_SYS_MEM_SIZE | 0xA400 | 42K 堆，与链接脚本 _FIXED_HEAP_SIZE 一致 |
| LOSCFG_PLATFORM_HWI_LIMIT | 39 | 中断号表项数折算 |
| LOSCFG_BASE_CORE_TSK_LIMIT | 32 | 最大任务数 |
| LOSCFG_BASE_CORE_TSK_DEFAULT_STACK_SIZE | 0x400 | 默认任务栈 1K |
| LOSCFG_BASE_CORE_TSK_IDLE_STACK_SIZE | 0x200 | 空闲任务栈 512B |
| LOSCFG_BASE_CORE_TSK_SWTMR_STACK_SIZE | 0x200 | 软定时器任务栈 512B |
| LOSCFG_BASE_IPC_SEM_LIMIT | 32 | 信号量上限 |
| LOSCFG_BASE_IPC_MUX_LIMIT | 32 | 互斥锁上限 |
| LOSCFG_BASE_IPC_QUEUE_LIMIT | 20 | 队列上限 |
| LOSCFG_BASE_CORE_SWTMR_LIMIT | 8 | 软定时器上限 |

## port-map（复制到其他芯片时必查）

| 项 | 本芯片值 | 复制后须重算依据 |
|---|---|---|
| 目录结构 | 板级根 + soc 根（见路径基准） | 新芯片工程目录约定 |
| OS_SYS_CLOCK | 64000000 | 时钟方案（SysTick 取 CPU 频率；PMU_TIMER 类 tick 源取其频率，如 cst92f42=32768） |
| OS_SYS_MEM_SIZE | 0xA400 | 与链接脚本 _FIXED_HEAP_SIZE 同值联动（kernel/liteos-m 卡 heap 公式） |
| HWI_LIMIT | 39 | 中断号表项数 |
| TSK/IPC/SWTMR 各 LIMIT | 32/32/20/8 | RAM 档 × 服务数（kernel/liteos-m 卡：IPC 默认值不够 XTS） |
| 时钟初始化调用序列 | init(handler)+enable+lfclk+hfclk | SDK 时钟 API（handler 非空是 ASSERT 前提） |
| GPIO init 调用对 | gpiote_init + out_init(引脚) | SDK API 语义 |
| RTT BUFFER_SIZE_UP | 4096 | RAM 水位（32K 档实测极限 512） |
| FUN_ARG_S stub | 仅无 hilog_lite 组件时定义 | config.json 组件清单 |
| __stack_chk_fail | while(1) | 芯片无关，保持 |

## 关联

- 泛化卡：`_generic/kernel/liteos-m.md`（IPC/栈/heap 取值的通用依据）
- 案例：正文 🚨 指针共六条（rtt-uninit-hardfault / power-clock-deadloop / gpiote-pin-uninitialized / clock-init-null-assert / newlib-libc-invstate / rtt-lock-cmsis）
