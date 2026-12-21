# OpenHarmony L0 内核初始化（generate_kernel_init）

把 `import_kernel` 之后的骨架补成"能起来的内核"：入口、板级初始化、内核参数、日志后端、构建配置、Kconfig 裁剪。

**适用范围**：本文描述 **OH-first 最小 bring-up** 形态——内核取自 OH 树、`kernel_adapt/` 放 porting、board 层拥有入口。厂商的 **SDK-first 深度集成**（SDK 自带整套内核 + OH 组件补丁、newlib、入口在 `sdk/applications/`、板级 defconfig 承载 ID 链、用 SDK 自己的 fault adapter）是**另一种合法形态**，不在本文范围；遇到时先确认形态再决定是否套用本文。

**本文档是 `generate_kernel_init` 任务的唯一执行文档**。`generate_linker_script` / `generate_interrupt_vector` / `import_kernel` 的产出是本任务输入，不在本文重复。

> **阅读顺序**：先按「前置」三步确定本配置的形态（决策标量 → 条件产出物 → 该读哪些 section）→ 按「步骤」1→7 执行（每步给出文件路径、动作、判据、失败分支）→ 交付前跑「怎么校验」的权威路径。

## 前置（开始前必须成立）

| 项 | 要求 | 不满足时 |
|----|------|---------|
| 前序任务 | `generate_linker_script` / `generate_interrupt_vector` / `import_kernel` 已完成（.ld、startup 或 `oh_exception_handlers.c`、config.gni 架构字段就绪） | 回对应任务；本任务的 heap 符号与 Tick 配置依赖它们 |
| `PROJECT.md` | `log_source` 非空（`rtt` / `serial`） | 走 task-intake 补齐 |
| 平台文档 | `cases/<chip>/platforms/<chip>.md` 可读（§板级初始化） | 按本文默认值执行，并在 notes 记录 |

### 动手前：读「决策标量」（别读整个 YAML）

这些标量**决定整个任务形态**，中途才发现等于代码已写错。一条命令读完：

```bash
bash assets/skills/oh-chipadapt-l0/scripts/kernel_init_check.sh \
  --vendor <vendor> --chip <chip> --scalars
```

| 标量（YAML 路径） | 取值 | 分支到 |
|------|------|--------|
| `porting_decision.cmsis_rtos2` | `true` / `false` | 步骤 1 的 `startup_pattern` 判定（**仅 KAL 可用性，不是启动模式**） |
| `porting_decision.arch_source` | `in_tree` / `sdk` / `none` | riscv32 时读——决定步骤 3 的 HWI_WITH_ARG 与 tick 行选择 |
| `porting_decision.tick_source` | `systick` / `custom` / `core_timer` | 步骤 1 是否注册 tick；步骤 3 的 tick 宏（`core_timer`＝核内定时器，riscv32 的 CLINT mtime——内核 arch 自带，**无需注册**） |
| `porting_decision.tick_api` | 函数名（如 `LOS_PmuTimerTickInit`） | 步骤 1 的注册调用——**不要硬编码** |
| `porting_decision.tick_frequency` | Hz（如 `32768`） | 步骤 3 与 `clock.os_sys_clock` 交叉核对 |
| `porting_decision.libc` | `musl` / `newlib` | §5.1 三处链接配置；步骤 4 的 printf 实现 |
| `porting_decision.heap_symbols` | `{addr_symbol, size_symbol, limit_symbol}` | 步骤 3 的 heap 宏（**仍须 `read` .ld 核对**） |
| `mode_decision.startup_mode` | `generate` / `merge` | 启动文件归属；步骤 6.3 是否 patch SDK 启动子模块 `BUILD.gn`；`-e` 是否设置 |
| `startup_code.reset_handler.oh_required_steps[]` 中 `name=="call_system_init"` 的 `present` | `true` / `false` | 步骤 2 是否在 board.c 实现 SystemInit |

### 本配置的产出物

**无条件 9 个**：`main.c`、`board.c`、`board.h`、`target_config.h`、`config.gni`、board `BUILD.gn`、SoC `liteos_m/BUILD.gn`、SoC `BUILD.gn`、`debug.config`（写法见各步骤）。**随条件变化**的部分最易漏：

| 条件 | 多出的产出 | 步骤 |
|------|-----------|------|
| `kernel_adapt/BUILD.gn` 及其中任一 porting 文件 | 该目录是**条件产出**：`serial`→`dprintf.c`、`merge`→`oh_exception_handlers.c`；generate+rtt+systick 一个都没有（nrf52832 实证豁免） | 4 / 6.3 |
| `log_source=serial` | SoC `kernel_adapt/dprintf.c` | 4 |
| `log_source=rtt` | board `src/rtt/SEGGER_RTT.c` `.h` `_Conf.h` `_printf.c` | 4 |
| `startup_mode=merge` | 改 SDK 启动子模块 `BUILD.gn`；`kernel_adapt/BUILD.gn` 的 sources 含 `oh_exception_handlers.c` | 6.3 |
| `tick_source=custom` | 无新文件（**引用 SDK porting，不重写**），但 main.c 必须加注册调用 | 1 / 3 |
| `startup_pattern=cmsis` | board `BUILD.gn` 增 2 个 CMSIS include 路径 | 6.1 |
| 总是（全部芯片） | board `src/debug/`：`dbg.h`、`dbg_conf.h`、`dbg_put.c`、`dbg_alive.c`（保活最小集；崩溃文件由调测阶段补） | 8 |

### 大 section 留到对应步骤再读

`sdk_index`（60~65 行）与 `startup_code`（55~85 行）只用到其中几行，**不要前置读**；各步骤会点名自己需要的字段。两处**明确不要读**（属于别的任务的输入）：

- `startup_code.weak_mechanism.handlers` → `generate_interrupt_vector` 的输入
- `sdk_index` 全量模块索引 → `import_kernel` 的输入

## 步骤

### 1. main.c

**文件**：`device/board/<vendor>/<board>/liteos_m/src/main.c`

**条件**：`startup_pattern`（cmsis/sit）决定调用序列；`tick_source=custom` 才需注册 tick

**动作**：

1. **先判定 `startup_pattern`（cmsis / sit）——它不是 `cmsis_rtos2` 的直接映射**：

   > 🚨 `cmsis_rtos2` 表达的是 **KAL 可用性**（OH 的 `kal/cmsis/` 是否有 `cmsis_liteos2.c`），**不是启动模式本身**。把它当选择器会选错骨架。

   ```
   ① 前提：cmsis_rtos2 == false → sit（定论，KAL 不在就不可能用 osKernel*）
   ② true 时判 CMSIS 的收益/风险：
        a. SDK 侧以 CMSIS-RTOS2 为接口？（porting_decision.ble_rtos_api / ble_rtos_schedule_func，
           如 rwip_schedule_rtos）→ cmsis
        b. 案例库有 CMSIS 链接风险记录？（如 compile-rtt-lock-cmsis：CMSIS 依赖致链接失败）→ sit
        c. 无任何信号 → 默认 cmsis（KAL 在即用，序列最短）
   ```

   **实证锚点**：`cst92f42` = `true` + `ble_rtos_api=true` → **cmsis**；`nrf52832` = `true` 但规避 CMSIS 链接 → **sit**。

2. 按 `startup_pattern` 选调用序列：

   | 模式 | 调用序列 | 关键 API |
   |------|---------|---------|
   | `cmsis` | BoardInit → **[仅 tick_source=custom] `<tick_api>()`** → `osKernelInitialize()` → `OHOS_SystemInit()` → `osKernelStart()` | `osKernelInitialize` / `osKernelStart`；如需自建任务再调 `osThreadNew` |
   | `sit` | BoardInit → `LOS_KernelInit()` → 建 SystemInitTask（栈 ≥ 4096，任务内调 `OHOS_SystemInit()`，可自删除）→ `LOS_Start()` | `LOS_KernelInit` / `LOS_TaskCreate` / `LOS_Start` |
   | `sit-inline`（**riscv32 蓝本形态**） | BoardInit → `LOS_KernelInit()` → `HalPlicInit()`（板级 PLIC，riscv_hal.c 提供）→ 外设 init → `OHOS_SystemInit()` → `LOS_Start()`——**不建 SystemInitTask，直接在 main 上调用** | `LOS_KernelInit` / `LOS_Start`；证据: qemu board/main.c:91-160（OHOS_SystemInit 可经 LosAppInit 包装，语义＝「初始化后、启动前」） |

   > `<tick_api>` 取 `porting_decision.tick_api`（前置决策标量已读出，cst92f42 实测为 `LOS_PmuTimerTickInit`），**不要硬编码函数名**。

3. **`tick_source=custom` 时，`<tick_api>()` 必须在 `osKernelInitialize()` / `LOS_KernelInit()` 之前调用**（头文件按 `tick_api` 所在 SDK porting 模块引入，如 `#include "los_pmutimer.h"`）。
   > 原因：内核初始化内部调 `OsTickTimerInit`，后者使用**已注册**的定时器。主线内核**不会**自己调注册函数（与 SDK 的 third_party 版本不同），漏调则 Tick 初始化失败或静默不计数。

4. **`OHOS_SystemInit()` 的位置**：`cmsis` 模式在 `osKernelInitialize()` **之后**、`osKernelStart()` **之前**，在 MSP 上直接调用即可（此时内核内存池已初始化，MSP 2K 足够；且省掉一个任务槽 + 4K 栈）。`sit` 模式则在 SystemInitTask 任务上下文中调用。
   > **硬约束是"不能在 `LOS_KernelInit` 之前调用"**，不是"不能在 MSP 上调用"。
   > **纠偏**：不要以"调用链深、MSP 溢出"为由把调用搬进任务上下文——同一调用链 2K MSP 已实测跑通。搬之前先有证据。

5. **阶段日志纪律**：每个阶段打一行日志（`cmsis` 模式 M1 板级 / M2 tick 注册 / M3 内核初始化 / M4 OHOS_SystemInit / M5 启动调度器；`sit` 模式 B1/K1/KE/S1/SE/T1/T2），用日志后端函数输出（`BoardUartPuts` 或 `SEGGER_RTT_WriteString`），**不用 printf**。

**判据**：main.c 含启动模式入口 + `OHOS_SystemInit`（不在内核初始化之前）；
tick 注册（如有）早于内核初始化；每阶段一行日志。判定依据记入 notes。

### 2. board.c / board.h

**文件**：
- `device/board/<vendor>/<board>/liteos_m/src/board.c`
- `device/board/<vendor>/<board>/liteos_m/include/board.h`

**条件**：`log_source`（rtt/serial）决定 BoardInit 顺序与日志后端初始化；`call_system_init.present=false` 才在 board.c 实现 SystemInit

**动作**：

1. **`board.h`**：定义 UART 日志常量（instance / baudrate / TX,RX pin / pinmux 值），声明 `void BoardInit(void)` 与 `void BoardUartPuts(const char *str)`。

2. **`BoardUartPuts` 实现**（serial 模式日志输出函数，调度器未启动时也要能用）：内部调厂商 UART 阻塞发送（如 `uart_send_block(instance, str, strlen(str))`）。

3. **`BoardInit` 顺序按日志后端分**（`log_source` 从 PROJECT.md 读，**不要硬编码 RTT**）：

   | log_source | BoardInit 顺序 |
   |-----------|---------------|
   | `rtt` | RTT 初始化（必须在首次 printf 之前）→ 时钟 → GPIO → UART |
   | `serial` | pinmux + UART 初始化（必须在首次输出之前）→ GPIO → WDT 禁用 → **sleep/power 禁用** |

   > **sleep 禁用不可省**：SDK ROM 的 ultra-sleep 电源状态机与 LiteOS-M 的 idle（WFI）冲突 → 调度器启动后系统冻结。两处都要做：`import_kernel` 的胶水层设 `CFG_SLEEP_ENABLE=0`，BoardInit 再调一次运行时接口（如 `co_power_sleep_enable(false)`）双保险。
   >
   > **WDT 禁用同样不可省**：bring-up 期没有任何喂狗者，SDK 若在 SystemInit 里开了看门狗 → **周期性复位**（表现为"跑到一半重启"，很容易误判成栈溢出或硬件问题）。

4. **不要定义 `__stack_chk_fail`**：构建系统给所有 target 全局加了 `-fstack-protector-all`
   （musl / OH 组件恒引用该符号），musl porting 也无条件编入提供者（`musl.gni` 的
   `src/env/__stack_chk_fail.c`）——board.c 再定义即 multiple definition（ch585 链接实证）。
   > 若链接报 `undefined reference to __stack_chk_fail` 才需要补，且体内禁 `printf` / `LOS_Panic`
   > （走锁与格式化链会二次崩溃）——直接写后端函数（`BoardUartPuts` / `SEGGER_RTT_WriteString`）。

5. **hilog stub 条件**：`config.json` **未包含** hilog_lite 时，定义 `FUN_ARG_S` 和 `HiLogPrintf` stub；**包含时不要定义**，否则 multiple definition。**不要用 stub 兜底真服务**（如 LiteParamService）——与真服务共存即 multiple definition，那是 config.json 缺组件，见 §5.2。

6. **SystemInit 实现策略**（board.c 是否实现 SystemInit，取决于 SDK 是否已提供且会被调用）：

   | YAML 字段 | 含义 |
   |-----------|------|
   | `startup_code.reset_handler.oh_required_steps[]` 中 `name == "call_system_init"` 的 `present`（**list，按 name 查**） | SDK reset_handler 是否调用了 SystemInit |
   | `sdk_index.modules.system_init` | SDK 是否提供 SystemInit 实现（源码/预编译库/不存在） |

   - **`present == true`**（SDK reset_handler 已调用）：board.c **不写** SystemInit 函数。SDK 的 reset_handler 在 `bl main` 之前已调用。若 SDK 的 SystemInit 覆盖不全（从 `sdk_index.modules.system_init` 判断），在 BoardInit 中补缺失步骤：
     - `xip.needed == true` 且 SDK 未做 → BoardInit 中调 XIP 启用
     - `clock.needs_startup == true` 且 SDK 未做 → BoardInit 中调时钟启动
     - WDT 禁用（SDK 通常不做，需补）
   - **`present == false`**（SDK 没调）：board.c **实现** SystemInit，由启动代码的 Reset_Handler 调用。内容从 YAML 读：
     - `xip.needed` + `xip.rom_func` → 调 XIP 启用
     - `clock.needs_startup` + `clock.rom_func` → 调时钟启动
     - FPU 使能（CPACR `0xE000ED88` bit20-23）
     - WDT 禁用

7. **中断桥接**：芯片专属中断 handler 参考 `cases/<chip>/platforms/<chip>.md` §中断与启动。

**判据**：board.c 含日志后端函数 + WDT/sleep 禁用，**不含** `__stack_chk_fail` 定义
（musl 自供，定义即冲突）；hilog stub 按 config.json 有无条件判断。

### 3. target_config.h

**文件**：`device/board/<vendor>/<board>/liteos_m/include/target_config.h`

**条件**：`tick_source`（systick/custom）决定 tick 宏组；`libc=musl` 才需 `LOSCFG_ARCH_ARM_VER` 覆写；`board_arch=armv7e-m` 才走覆写分支

**动作**：

1. 头部包含 `#include <stdint.h>` + **芯片头文件**（获取 `IRQn_Type`、`__FPU_PRESENT` 等 CMSIS 类型）。若芯片头文件的 `__NO_RETURN` 与 OH 冲突，include 前 `#undef`。

2. 按下列清单写宏（**宏名必须逐字精确**——错名=无消费者=静默回退默认值）：

   | 类别 | 宏（精确名） | 值来源 |
   |------|-------------|--------|
   | 堆 | `LOSCFG_SYS_EXTERNAL_HEAP` = `1` | 固定 |
   | 堆 | `LOSCFG_SYS_HEAP_ADDR` / `LOSCFG_SYS_HEAP_SIZE` | `read` .ld 取实际符号名（见下方模板） |
   | 中断(cortex-m) | `LOSCFG_USE_SYSTEM_DEFINED_INTERRUPT` = `0` | 固定（启动代码管理向量表；该符号在 risc-v arch 零引用） |
   | 中断(riscv32 **in_tree**) | `LOSCFG_PLATFORM_HWI_WITH_ARG` = `1` | 编译期 #error（los_arch_interrupt.h:42-44）；`arch_source=sdk` 时不写此宏 |
   | 中断 | `LOSCFG_PLATFORM_HWI_LIMIT` | 平台文档（外部中断数；cst92f42 实测 52；riscv32 取 `RISCV_PLIC_VECTOR_CNT`） |
   | Tick(systick) | `OS_SYS_CLOCK` / `LOSCFG_BASE_CORE_TICK_PER_SECOND` / `LOSCFG_BASE_CORE_TICK_RESPONSE_MAX` = `0x00FFFFFF` | `clock.os_sys_clock` |
   | Tick(custom) | `OS_SYS_CLOCK` / `LOSCFG_BASE_CORE_TICK_PER_SECOND` / `LOSCFG_BASE_CORE_TICK_RESPONSE_MAX`（64 位定时器加 `LOSCFG_BASE_CORE_TICK_WTIMER` = `1`） | `clock.os_sys_clock`，与 `porting_decision.tick_frequency` **交叉核对**（见约束 5）；定时器位宽取 SA 契约 tick 分析 |
   | Tick(core_timer，riscv32 **in_tree**) | `LOSCFG_BASE_CORE_TICK_WTIMER` = `1` / `OS_SYS_CLOCK`（＝mtime 频率）/ `LOSCFG_BASE_CORE_TICK_PER_SECOND` / `LOSCFG_BASE_CORE_TICK_RESPONSE_MAX` = `((UINT64)-1)` | CLINT mtime 恒 64 位 |
   | 任务 | `LOSCFG_BASE_CORE_TSK_LIMIT` | 平台文档（RAM 决定；cst92f42 实测 15） |
   | 任务 | `LOSCFG_BASE_CORE_TSK_DEFAULT_STACK_SIZE` = `0x800` | 固定（L0 OH 服务惯例 2K） |
   | 任务 | `LOSCFG_BASE_CORE_TSK_IDLE_STACK_SIZE` = `0x200` / `LOSCFG_BASE_CORE_TSK_MIN_STACK_SIZE` = `0x80` | 固定 |
   | IPC | `LOSCFG_BASE_IPC_SEM_LIMIT` / `_MUX_LIMIT` / `_QUEUE_LIMIT` | 显式 ≥ 16/16/12（**无 `CORE_` 段**） |
   | 软定时器 | `LOSCFG_BASE_CORE_SWTMR_LIMIT` / `LOSCFG_BASE_CORE_TSK_SWTMR_STACK_SIZE` = `0x800` | 平台文档 |

3. **`LOSCFG_ARCH_ARM_VER` 覆写**（**cortex-m 专属，且仅 `libc=musl` 时必做**——musl 靠这个 arch 串决定编译哪些源文件；newlib 不需要，厂家仓 newlib 版就没有覆写；**riscv32 跳过**——该符号是 ARM/musl 专属，写了也无意义，profile kconfig.forbidden）：
   ```c
   /* Kconfig 主线无 ARCH_ARM_V7EM 定义，ARCH_CORTEX_M4 只 select 到 ARCH_ARM_V7M，
      生成的 config.h 是 "armv7-m"，但 M4 是 armv7e-m（DSP+FPU）。
      此处覆写，让 musl 拿到正确的 arch 字符串。 */
   #undef LOSCFG_ARCH_ARM_VER
   #define LOSCFG_ARCH_ARM_VER "armv7e-m"
   ```
   > `board_arch`（config.gni，控制 arch 目录选择）与 `LOSCFG_ARCH_ARM_VER`（C 宏，控制 musl 编译哪些源文件）是**两套体系**——`board_arch` 对不代表这个宏对。musl 下两者都要是 `armv7e-m`。

4. **heap 符号模板**（符号名以 `read` .ld 的结果为准，下例为 merge 实测形态）：
   ```c
   extern uint32_t __heap_base;    /* .ld: bss 末尾，ALIGN(0x40) */
   extern uint32_t __heap_limit;   /* .ld: RAM 末尾 */

   #define LOSCFG_SYS_EXTERNAL_HEAP  1
   #define LOSCFG_SYS_HEAP_ADDR      ((void *)&__heap_base)
   #define LOSCFG_SYS_HEAP_SIZE      ((uint32_t)((uintptr_t)&__heap_limit - (uintptr_t)&__heap_base))
   ```
   **riscv32 形态**（size 语义——界符号是绝对符号 `__heap_size`，非地址差；qemu board/target_config.h:78-82 实证）：
   ```c
   extern uint32_t __heap_start;   /* .ld: heap 段起点，ALIGN(0x40) */
   extern uint32_t __heap_size;    /* .ld: 绝对符号（余量档 = RAM 顶 - __heap_start；定值档 = 定值） */

   #define LOSCFG_SYS_EXTERNAL_HEAP  1
   #define LOSCFG_SYS_HEAP_ADDR      (VOID *)&__heap_start
   #define LOSCFG_SYS_HEAP_SIZE      (UINTPTR)&__heap_size
   ```

5. **`OS_SYS_CLOCK` 的取值规则**：
   - 主源 = **`clock.os_sys_clock`**（该字段已按本芯片 tick 方案取好值：SysTick 芯片是 CPU 频率，custom 芯片是 tick 源频率）
   - `tick_source=custom` 时再与 `porting_decision.tick_frequency` **交叉核对**，两者不一致要查清哪个是 tick 源的真实频率
   - 实测锚点：cst92f42 `clock.os_sys_clock` = 32768（PMU timer，CPU 是 32MHz）；nrf52832 = 64000000（SysTick 取 CPU 频率）
   - `LOSCFG_BASE_CORE_TICK_PER_SECOND` **必须整除 `OS_SYS_CLOCK`**（cst92f42 用 512 = 32768/64；1000 除不尽）
   - `LOSCFG_BASE_CORE_TICK_RESPONSE_MAX` = 定时器位宽上限（cst92f42 实测 `0x7FFFFFFF`，32 位定时器防回绕）

6. **`LOSCFG_ARCH_UNALIGNED_EXC` 必须显式关掉**（**cortex-m 专属**——Kconfig `depends on ARCH_ARM`；写在 debug.config，见步骤 7。riscv32 无此 Kconfig 符号：musl memcmp 守卫走步骤 5 的 cflags `-D` 同名宏；trap 修复可选实现弱符号 `HalUnalignedAccessFix`（los_interrupt.c:291），非默认）：
   > 内核 Kconfig 里它 **default y**，`HalHwiInit`（`los_interrupt.c`）据此置 `CCR.UNALIGN_TRP`；OH 里带 `pack(1)` 的组件（如 hiview Lite）一旦非对齐访问即 UsageFault。
   > **归因是内核，不是 SDK**——不要往 SDK 的 system_init 上找。**运行期用 asm 清 CCR 是治标**（还会被重设），配置级关闭才是正解。
   > ⚠ **M0（ARMv6-M）与 M3/M4/M7 行为不同**：关 `LOSCFG_ARCH_UNALIGNED_EXC`（CCR.UNALIGN_TRP=0）只解决 M3+ 的 pack(1) 组件 UsageFault——M3/M4/M7 的 LDR 容忍非对齐访问；**M0 硬件根本不支持非对齐 LDR，CCR 关了也照 fault**。故 M0 上 musl `memcmp`/`memcpy` 按字访问 `void*` 仍崩，须走 §5.1 的 string 函数 `__ARM_ARCH_6M__` 守卫强制逐字节，不能只靠这个 Kconfig。
   > **快速定位技巧**：拿一份**已知能启动的基线 config.h** 做 diff，多出来的内核符号就是嫌疑项（cst92f42 实证：只差 `LOSCFG_ARCH_UNALIGNED_EXC` 与 `LOSCFG_DEBUG_VERSION` 两行）。

7. **tick 源优先级**：SDK 含 `sdk/third_party/kernel_liteos_m/porting/` 目录（厂商已做 OH 内核适配的标志）时，**直接用 SDK 的 porting 资产**（tick 源/低功耗），优先级高于主线默认 SysTick —— BLE/深睡 SoC 的 ROM 电源管理与 SysTick 冲突高发。铁证 = JLink 读 SysTick `LOAD` 为非计算值垃圾。
   > 此时**不要**在 `kernel_adapt/` 下重写 tick 驱动；只需在 main.c 注册（步骤 1）并把 SDK porting 目录加进 `board_config.include_dirs`（`import_kernel`）。
   > SDK 的 porting 文件（如 `los_pmutimer.c`）内部通过 **`LOS_TickTimerRegister()`** 把定时器注册进内核——这正是 `<tick_api>()` 的职责，所以必须在 `osKernelInitialize()` 前调用（步骤 1）。

8. **低功耗**：与 ROM ultra-sleep 冲突的芯片，**不要**定义 `LOSCFG_KERNEL_PM`（SDK 的 `los_lowpower.c` 通常有 `#if LOSCFG_KERNEL_PM == 1` 守卫，不定义即空编译）。

9. **文件位置**：`target_config.h` 放 **board 层** `device/board/<vendor>/<board>/liteos_m/include/`
   同一工程**不要两处都放**。

**判据**：LOSCFG 宏全部正名；heap 宏用 `(void*)` 强转 + stdint 类型；
IPC ≥16/16/12 且用 `LOSCFG_BASE_IPC_*`（无 CORE_ 段）；tick 整除性成立；
target_config.h 仅 board 层一处。

> **FPU 帧（M4F + hard-float）**：ROM bootloader 已开 CPACR 时帧布局必须 `0xCC`；断链（本文件未 include 芯片头）则首次任务切换 `PC=0xCACACACA` 崩溃（cst92f42 实证：bring-up 期芯片头 include 缺失即崩溃根因，**非**工具链宏缺失）。hard-float 下 SDK `core_cm4.h` 的 CMSIS 探测段（`__VFP_FP__`）会自动定义 `__FPU_USED=1U`；显式 `#define __FPU_USED` 仅为链路缺失时兜底（本地规避，与链路二进制等价）。**改后必须验证重编**：反汇编 `ArchTskStackInit` 应 `subs r1,#204`，仍是 `#68` = ninja depfile 未跟踪本文件的传递依赖，`rm .o` 强制重编。

### 4. 日志后端文件

**文件**：
- serial → `device/soc/<vendor>/<chip>/liteos_m/kernel_adapt/dprintf.c`
- rtt → `device/board/<vendor>/<board>/liteos_m/src/rtt/SEGGER_RTT.c` `.h` `_Conf.h` `_printf.c`

**条件**：`log_source` 二选一（本步骤只走一条）

**动作**：

**serial 分支**：创建 SoC 层 `kernel_adapt/dprintf.c`——`printf`/`putchar`/`puts` 统一用 **`vsnprintf_s` + `uart_send_block`** 实现，两种 libc 同一写法，**不写 `g_taskScheduled` 检查**（`vsnprintf_s` 签名比 `vsnprintf` 多一个 count 参数，传 `sizeof(buf) - 1`）。（`uart_send_block` 为厂商 UART 阻塞发送 API，名字按 SDK 实际替换。）

- **必须实现 3 个函数**：`printf` / `puts` / `putchar`（musl 的 liteos_m porting **不提供** `printf.c`，`printf` 需在此补齐）。
  > 🚨 **禁止定义 `dprintf`**：musl 下它是 POSIX 的 `int dprintf(int fd, const char *fmt, ...)`（`stdio.h` 已声明）；自定义 `dprintf(const char*, va_list)` 直接签名冲突（实证：本节点定义 → `validate_compile` 期撤销，记为跨节点 upstream_debt）。`hook_adapt.c` 只在 newlib porting 下存在，musl 模式不需要它。
- **格式化用 `vsnprintf_s`（securec），不用 musl 的 `vsnprintf`**：musl `vsnprintf` 内部加锁要经 `pthread_mutex_lock`
  取当前任务，而内核自己的启动日志 `PRINTK("entering kernel init...")`（los_init.c:139）在任务初始化（los_init.c:162）
  之前就调用 printf——那时取不到当前任务，继续访问会异常。`vsnprintf_s` 是 securec 自带的格式化实现，
  不经过这条路，内核启动前后、调度器前后都能用（qemu 主线 dprintf 同一写法）；`securec.h` 头文件目录对
  kernel_module 全局可见，libsec 随 hilog 等组件进入链接，无需改 BUILD.gn。
- **格式化缓冲按契约 `log.printf_buffer_placement` 放**（`static_global` → 如 `static char g_dprintfBuf[256];`），**禁止函数内 `char buf[N]`**：日志格式化链跑在 hiview(2K)/测试服务(1.6K) 小栈任务上，栈上缓冲会溢出并破坏堆元数据（XTS 期 `OsMemIntegrityCheck` panic，实测出现过）。
- **不要 include `board.h`**：本文件在 SoC 层，board 层是它的下游。UART 实例/引脚常量在本文件内自行定义（层隔离）。

**rtt 分支**：从 [`../../assets/rtt/`](../../assets/rtt/) 复制 5 文件到 `src/rtt/`。`RTT/` 目录是 SEGGER 官方源码（原样复制，勿修改）；`Config/SEGGER_RTT_Conf.h` 是唯一定制文件。复制范围与 Conf.h 宏定制见下两表。

复制范围：

| 文件 | 来源 | 必需性 |
|------|------|--------|
| `SEGGER_RTT.c` / `.h` / `ConfDefaults.h` | `assets/rtt/RTT/` | 必需（核心实现 + API + 默认配置，ConfDefaults 被 `.h` include，**勿改**） |
| `SEGGER_RTT_printf.c` | `assets/rtt/RTT/` | 必需（printf 实现） |
| `SEGGER_RTT_Conf.h` | `assets/rtt/Config/` | 必需（**唯一定制文件**，空壳模板，按下方填宏） |

**`SEGGER_RTT_Conf.h` 定制**（按 RAM 档 + arch）：

| 宏 | Cortex-M0/M0+（ARMv6-M） | Cortex-M3/M4/M7（ARMv7-M） |
|---|---|---|
| `SEGGER_RTT_MEMCPY_USE_BYTELOOP` | `1`（**必须**，`-O2` 优化丢 memcpy wrOff 偏移） | `0`（可用 memcpy） |
| `BUFFER_SIZE_UP` | 32K 档 `512`；64K+ 档 `1024`~`4096` | 同左 |
| `SEGGER_RTT_MAX_NUM_UP_BUFFERS` | 32K 档 `1`；64K+ 档 `2`~`3` | 同左 |
| `RTT_USE_ASM` | `0`（必须，不提供 `.S`） | `0`（必须，不提供 `.S`） |
| `SEGGER_RTT_LOCK`/`UNLOCK` | 内联汇编 `mrs`/`msr` PRIMASK（见下） | 同左 |

> 🚨 **LOCK/UNLOCK 用内联汇编**（`mrs`/`msr` PRIMASK），**不用** `__get_PRIMASK()`/`__set_PRIMASK()`——后者需含 `cmsis_compiler.h`，RTT 配置文件通常不含 CMSIS 头 → `undefined reference`。

- **printf 由 `SEGGER_RTT_printf.c` 提供**，走 `SEGGER_RTT_vprintf`（不经 C 库格式化，libc 不影响）。🚨 该函数在 `.c` 定义但**头文件未声明**，使用处需自己 `extern`。
- **初始化**：BoardInit 里直接调 `SEGGER_RTT_ConfigUpBuffer`（内部即完成初始化，**不需要**先调 `SEGGER_RTT_Init`），但必须在首次 printf 之前。

**判据**：serial → dprintf.c 实现 printf/puts/putchar，格式化用 `vsnprintf_s`，缓冲为 static，无 `g_taskScheduled` 检查；
rtt → 5 文件齐备（`.c`/`.h`/`ConfDefaults.h`/`printf.c`/`Conf.h`）+ `Conf.h` 按 arch+RAM 档定制（M0 的 `MEMCPY_USE_BYTELOOP=1`）+ `LOCK`/`UNLOCK` 用内联汇编。

### 5. config.gni

**文件**：`device/board/<vendor>/<board>/liteos_m/config.gni`

**条件**：`libc` 决定 C 库链接策略与 `--wrap` 取舍；`startup_mode=generate` 才设 `-e` 入口符号

**动作**：**config.gni 本任务不写**——`board_ld_flags` 与 `force_link_libs` 均已由 `import_kernel` 一次成型（见 [`import_kernel.md`](import_kernel.md) 步骤 6），本任务**只消费**（唯一写入例外见第三条）：

- **`force_link_libs`（消费方，非写入方）** —— 值由 `import_kernel` 从 `config.json` 的 `bin_list` 动态生成；本任务在 board `BUILD.gn` 里用它做 `--whole-archive` 配对（见 §6.1）
- **`board_ld_flags`（消费方，非写入方）** —— 入口符号 / libc 策略 / `-T` / `--wrap` 都已在其中，本任务**不追加**
- **`board_cflags`（唯一写入例外）** —— `arch=riscv32` 且 musl 时追加 `"-DLOSCFG_ARCH_UNALIGNED_EXC"`：musl
  `memcmp.c` 按字比较，真机严格对齐，遇非对齐键第一次烧录就 mcause=4 崩；该宏让 musl 遇非对齐改用逐字节比较
  （qemu 参考产品没有此宏——模拟器宽松，不能外推）。可同加 `"-fno-optimize-strlen"`（防 strlen 的同类展开
  问题）。**cortex-m 禁加**（LDR 容忍非对齐；该宏在 ARM 上会置 `CCR.UNALIGN_TRP`，见步骤 3 红线 6）

> 上面这些字段的完整性由 **`import_kernel` 的门禁**负责（`import_kernel_check.sh` 步骤 6）；本节点不重复检查。本步只查本节点自己写的东西（§5.1 三处矩阵、拆项纪律、porting 头可解析）。

> 🚨 **GN 列表中含空格的 GCC 参数必须拆为多个列表项**：`"-x", "assembler-with-cpp"`（不是 `"-x assembler-with-cpp"`），`"-e", "<entry_symbol>"`（不是 `"-e Reset_Handler"`）。

**判据**：GN 参数已拆项（`"-e", "<sym>"` 两项）；无 `--allow-multiple-definition`；
porting `.c` 的内核头可由 include_dirs 解析；rv32+musl 时含 `-DLOSCFG_ARCH_UNALIGNED_EXC`（或 wrap 等效）。

#### 5.1 C 库链接三处配置矩阵（唯一权威）

链接配置分散在 **三处**，任何一处遗漏或互相矛盾都会链接失败。**本表是 libc 相关取值的唯一来源**，步骤 5/6/7 均引用此表，不重复：

| 配置处 | musl 方案 | newlib 方案 | 说明 |
|--------|----------------|--------|------|
| `debug.config`（vendor 层） | 不设（musl 方案） | `LOSCFG_LIBC_NEWLIB=y` | 见步骤 7 |
| `board_ld_flags`（config.gni） | `-nostdlib` + 架构标志 + `--gc-sections`/`--build-id=none`（`--wrap` **空转，可省**） | `--specs=nosys.specs`（`newlib_variant: nano` 时再加 `--specs=nano.specs`）+ **核心 6 个 `--wrap`（必需）+ `_reallocf_r`** + 同左其余 | `-nostdlib` 阻止工具链 libc.a；`nosys.specs` 只 stub syscall 不阻止 C 库。`--wrap=_*_r` 是 newlib 的可重入分配入口，musl 不引用 → 空转（map 实证） |
| `config("public")`（board BUILD.gn） | `libs = ["gcc"]` | `libs = ["gcc"]` | **`"gcc"` 提供 `__aeabi_*` intrinsics**；newlib 的 `-lc`/`-lnosys` 由 `--specs=nosys.specs` 注入，**不挂 `"nosys"`** |
| SoC `config("board_config")`（merge 布局 B） | `libs = ["gcc", rebase_path("sdk.a"...)]`，**严禁含 `"c"`/`"m"`** | `libs = ["gcc", "c", "m", rebase_path("sdk.a"...)]` | musl 含 `"c"`/`"m"` 会让 newlib libc.a 被链接，与 musl porting 报 `multiple definition of vfprintf`；newlib 的 `-lm` 不会自动加，必须显式 `"m"`。SDK 预编译库必须用 `rebase_path` 全路径（不在链接器标准搜索路径，`-l` 名找不到）**且必须放 `libs`** |

> 🚨 **newlib 模式不能用 `-nostdlib`**：`-nostdlib` 不链接 `libc.a`，导致 memset/memcpy/strlen/malloc/printf 全部 undefined（**实测**：`-nostdlib` 链接行无 `-lc`，报 `undefined reference to 'memset'`）。用 `--specs=nosys.specs` 替代——它**明确链接 `-lc`** 并额外加 `-lnosys`（syscall stub），所以只 stub syscall 不阻止 C 库（`nosys.specs` 原文：`*nosys_libc: %{!specs=nano.specs:-lc} ...`）。
>
> 🚨 **musl 模式不能用 `--specs=nosys.specs`**：OH 构建系统在 `LOSCFG_LIBC_MUSL`（默认）时编译 musl 的 memset/memcpy 等源码，`-nostdlib` 阻止重复链接工具链 libc.a（避免符号冲突）；`--specs=nosys.specs` 会隐式链接 libc.a 导致符号冲突。
>
> 🚨 **musl + Cortex-M0：string 函数（memcpy/memcmp）M0 兼容——先 memcpy_le.S 汇编报错；排除后链接报
> `undefined reference to 'memcpy'`——memcpy 侧两处改动；memcmp 链接过但运行期按字访问 `void*` 即 HardFault（`-O2` 移除对齐守卫，M0 不支持非对齐 LDR）;
> 禁用 `-nostartfiles` + `-Wl,--allow-multiple-definition` 绕。
> 背景与证据见 `cases/_generic/arch/cortex-m.md` musl libc 缺口节。**
>
> 1. BUILD.gn（`third_party/musl/porting/liteos_m/kernel/BUILD.gn`）：
>    `sources += MUSL_LIBC_OPT_SRC_FOR_ARM` 外加 M0 排除——原始树无守卫；
>    已有任何形式的 M0 排除则跳过：
>    ```gn
>    if (LOSCFG_ARCH_ARM_VER != "armv6-m") {
>      sources += MUSL_LIBC_OPT_SRC_FOR_ARM
>    }
>    ```
> 2. `src/string/memcpy.c` 首行守卫：`#if !__ARMEL__` → `#if !__ARMEL__ || defined(__ARM_ARCH_6M__)`
> 3. `src/string/memcmp.c` 同类守卫（**M0 运行期 HardFault，非编译期**）：musl `memcmp.c` 按字比较访问 `void*`，ARMv6-M 硬件不支持非对齐 LDR（与 M3/M4/M7 相反——后者 LDR 容忍非对齐），`-O2` 移除运行时对齐检查后首次非对齐键即崩。首行守卫同 memcpy：`#if !__ARMEL__` → `#if !__ARMEL__ || defined(__ARM_ARCH_6M__)` 强制逐字节。`memset.c` 多数版本已是字节实现，仍需核实同一守卫。
>
> **musl + C++ 组件**（hilog.cpp 报 `'_Noreturn' does not name a type`）：在 config.json 的 hilog_lite 组件设 `hilog_lite_disable_hilog_static = true`（不编译 C++ 版，用 mini 纯 C）；确需 featured C++ 时才在 board_cflags 加 `"-D_Noreturn="`。

#### 5.2 config.json 组件 feature（**三组 feature 已配齐只校验；小内存裁剪须按 RAM 档追加**）

**文件**：`vendor/<vendor>/<product>/config.json`

`OHOS_SystemInit()` 会经 bootstrap（whole-archive 强链）产生连带符号依赖，需要三组 feature 成对——**这三组已由 `scaffold` 写进 config.json**，本任务**不需要再补**：

| 组件 | feature | 缺失症状 |
|------|---------|---------|
| `startup/init` | `init_feature_begetctl_liteos = true` | `undefined reference to LiteParamService` |
| `commonlibrary/utils_lite` | `utils_lite_feature_file = true` | `undefined reference to UtilsFileOpen` 等 |
| `hiviewdfx/hilog_lite` | `hilog_lite_disable_hilog_static = true` | musl 下 C++ hilog.cpp 报 `'_Noreturn' does not name a type` |

> 编译若仍暴露缺组件 → **那是 scaffold 的缺陷，写 notes 回报修 scaffold**，不在本节点就地补（就地补会让下一个芯片继续缺）。

> **L0 + newlib：init 的 mbedtls 时间 port**：`init_lite_use_thirdparty_mbedtls` 默认 true，newlib 无 `_POSIX_VERSION`，`mbedtls` 报 `No mbedtls_ms_time available`。处置：board_cflags 加 `-DMBEDTLS_PLATFORM_MS_TIME_ALT`，board 层提供 `mbedtls_ms_time()`（`LOS_TickCountGet()*1000/TICK_PER_SECOND`，模板见 [`../../assets/mbedtls_port.c`](../../assets/mbedtls_port.c)）。

**小内存裁剪**（scaffold 不设，按 RAM 档与案例基线追加，与步骤 4 的 static 缓冲理由同源）：

| 组件 | feature | 作用 |
|------|---------|------|
| `hiviewdfx/hiview_lite` | `hiview_lite_stack_size = 2048` | hiview 任务栈（61K RAM 需收紧；收紧后格式化链必须走 static 缓冲） |
| `startup/init` | `init_lite_memory_size = 5120` | init 内存池 |

**判据**：三组 feature（begetctl_liteos / utils_lite_file / hilog_lite_disable_static）成对存在。

### 6. BUILD.gn（四处文件，逐处给路径）

**文件**：board `liteos_m/BUILD.gn`、SoC `liteos_m/BUILD.gn`、kernel_adapt `BUILD.gn`、SoC chip `BUILD.gn`

**动作**：按 6.1~6.4 逐处补 sources / deps / config。

**判据**：四处均能 gn 解析（无 Duplicate/Not found），产物挂进构建。

#### 6.1 `device/board/<vendor>/<board>/liteos_m/BUILD.gn`

**条件**：`startup_mode=generate` 才含 `src/startup_<chip>.S`；`log_source=rtt` 才含 SEGGER 两文件与 `src/rtt` include；`startup_pattern=cmsis` 才加 CMSIS-RTOS2 include 路径

在 `create_project` 骨架（`group("liteos_m")` / `group("board")` / `config("public")`，**两个 group 的 `deps` 是空的**）基础上**只补 `sources`/`deps`/`config`，不改骨架结构**：

- 新增 `module_name = "bsp_config"` 与 `kernel_module(module_name)`，并把两个 group 的 `deps` 改为 `[ ":${module_name}" ]`（骨架里为空）
- `sources` 按 `mode_decision.startup_mode` + arch + arch_source：
  - `generate` + cortex-m → `src/startup_<chip>.S`
  - `generate` + riscv32（仅 arch_source=in_tree）→ `src/los_start.S` + **`src/riscv_hal.c`**（GIV 产物，本步骤挂载）
  - `merge` → **不含启动文件**（cortex-m 的 `oh_exception_handlers.c` 在 SoC 层见 6.3；riscv32·in_tree 的 **`src/riscv_hal.c`** 挂本处；riscv32·sdk 无胶水产物，产物表见 interrupt_vector_riscv.md）
  - 固定：`src/main.c`、`src/board.c`
  - 仅 `log_source=rtt`：追加 `src/rtt/SEGGER_RTT.c`、`src/rtt/SEGGER_RTT_printf.c`
- `include_dirs = board_include_dirs` + 本地 include 路径：
  - `//device/board/<vendor>/<board>/liteos_m/include`（riscv32 的 `asm/soc.h` 在其下——内核 los_timer.c 经此解析 `MTIMER` 地址）
  - 仅 `log_source=rtt` 追加 `.../liteos_m/src/rtt`
  - **仅 `startup_pattern == cmsis`** 追加 `//kernel/liteos_m/kal/cmsis` 与 `//third_party/cmsis/CMSIS/RTOS2/Include`（`cmsis_os2.h` 的来源，漏加则 main.c 编译失败）
- `cflags = board_cflags`；`asmflags = board_asmflags`
- **`board_include_dirs` 的两路增量来源**（在 `config.gni` 里 `+=`，不是在本文件里加）：
  1. `board.c` 实际 `#include` 的 SDK 路径（查 `sdk_index`）
  2. **`porting_decision.kernel_include_dirs`** —— porting `.c` 需要的内核**非导出**目录（如 `components/power`）。**不并入就是编译期 fatal error**（头文件找不到），且这类错误会拖到 `validate_compile` 才暴露。
  > 注：`kernel_include_dirs` 是 schema 字段（见 `../prepare/yaml_schema.md`），当前两个示例 YAML 均为空；有值时必须并入。

`config("public")` 补充 ldflags 与 libs（**libs 取值见 §5.1**）：

```gni
config("public") {
  ldflags = [
    "-nostartfiles",              # 只阻工具链 crt（两模式都用自家启动）；不阻 libc——libc 归 config.gni（§5.1）
    "-L./libs",                    # ← 必填！force_link_libs 的库文件在 libs/ 目录
  ]
  if (defined(force_link_libs) && force_link_libs != []) {
    ldflags += [ "-Wl,--whole-archive" ]
    foreach(force_link_lib, force_link_libs) {
      ldflags += [ "-l${force_link_lib}" ]
    }
    ldflags += [ "-Wl,--no-whole-archive" ]   # ← 开闭成对，只包 force_link_libs
  }
  # libs 按 §5.1：musl 方案 ["gcc"]；newlib 方案 ["gcc"]，c/m 挂 SoC board_config
  libs = [ "gcc" ]
}
```

> 🚨 **`--whole-archive` 必须开闭成对、只包 `force_link_libs`**：liteos 链接规则是 `$ld {{ldflags}} $extra_ldflags -Wl,--start-group {{inputs}} {{libs}} -Wl,--end-group`（`build/lite/toolchain/gcc.gni`）——`--whole-archive` 落在 `{{ldflags}}` 里、在 start-group **之前**，未闭合就会罩住后面全部 inputs 与 libs（含 `libmusl-c.a`），而 `remove` 在 musl（`porting/liteos_m/kernel/src/stdio/remove.c`）与内核（`components/fs/vfs/vfs_fs.c`）**各有一份定义** → `multiple definition`。
> 🚨 **禁用 `-Wl,--allow-multiple-definition` 救场**：全局掩蔽所有碰撞，真错误（`needs_compile` 误标类）静默溜过上板。

#### 6.2 `device/soc/<vendor>/<chip>/liteos_m/BUILD.gn`

`module_group` 指向 `kernel_adapt`；**`"liteos_m"` 由本步骤加入 `modules`**——`create_project` 生成的 SoC 芯片级 `BUILD.gn` 是 `modules = []` 空壳，`import_kernel` 只加了 `"sdk"`，本步骤创建完 `liteos_m/` 目录后再启用。

#### 6.3 `kernel_adapt/BUILD.gn` 与启动文件子模块 `BUILD.gn`

**条件**：`log_source=serial` 才含 `dprintf.c`；`startup_mode=merge` **且 cortex-m** 才含 `oh_exception_handlers.c` 且才需 patch SDK 启动子模块（riscv32 的 merge 不产生 naked C——`-fno-stack-protector` 豁免，`riscv_hal.c` 在 board 层 6.1 挂载）

两处都是 **naked 函数所在模块，必须关栈保护**（OH 全局 `-fstack-protector-all` 会给无 prologue/epilogue 的 naked 函数插 canary → 异常帧被破坏 / 触发 `__stack_chk_fail`）：

```gni
# 6.3 device/soc/<vendor>/<chip>/liteos_m/kernel_adapt/BUILD.gn
kernel_module(module_name) {
  sources = [
    "oh_exception_handlers.c",   # 仅 merge：generate_interrupt_vector 创建
    "dprintf.c",                 # 仅 log_source=serial
  ]
  include_dirs = [ "." ]
  cflags = [ "-fno-stack-protector" ]
}
config("public") { include_dirs = [ "." ] }

# 同一节第 2 处：device/soc/<vendor>/<chip>/sdk/<启动文件子模块>/BUILD.gn（仅 merge）
kernel_module("startup") {
  sources = [ "sys_vectors.c" ]      # 路径以 sdk_index 记录为准
  cflags = [ "-fno-stack-protector" ]
}
config("public") { include_dirs = [ "." ] }
```

> 🚨 **不要用 `configs -= ["//build/lite/config:stack_protector"]`**——`kernel_module` 的 `set_defaults` 里没有这个 config，`-=` 直接报 GN `Item not found`。用 `cflags` 覆盖。
> 按 `log_source` / `mode_decision` 裁剪 6.3 的 `sources`：rtt 不含 `dprintf.c`；generate 不含 `oh_exception_handlers.c`。

#### 6.4 `device/soc/<vendor>/<chip>/BUILD.gn`

`module_group` + `config("board_config")`（merge 布局 B，`import_kernel` 已建），`modules` 列表加入 `"liteos_m"`（`import_kernel` 期是注释态，本任务创建完 `liteos_m/` 目录后启用）。

**判据**：sources 含 main.c/board.c + 按条件的启动文件；`config("public")` 有
`-L./libs` + whole-archive 开闭成对 + libs 不含 `"c"`；
`oh_exception_handlers.c` 恰好挂载一次；merge 时 SoC chip 层 `modules` 含 `"liteos_m"`。

### 7. debug.config

**文件**：`vendor/<vendor>/<product>/kernel_configs/debug.config`（**必须在 `vendor/` 层**，不是 `device/board/`——放错会致 ninja 无限循环 `manifest still dirty`）

**条件**：`libc` 决定 `LOSCFG_LIBC_NEWLIB` 是否设；其余裁剪项按 RAM 档与需求选

**动作**：

1. **符号名必须与内核 Kconfig 里的符号名逐字一致**：内核符号有三类命名（见下表），不是"一律加 `LOSCFG_`"。写错名字**不会报错**——Kconfig 把未知符号当没写，于是走默认值 → `LOSCFG_ARCH_ARM_VER` 错 → musl 选错 string 例程集合（`third_party/musl/porting/liteos_m/kernel/BUILD.gn` 按该串分支）→ 连锁故障。

   | 前缀 | 适用 |
   |------|------|
   | `LOSCFG_` | 全部符号（SoC/Board/架构/子系统/内核参数/编译器选择项）——裸名会被静默忽略（cst92f42 实证：裸写 `CC_NO_STACKPROTECTOR=y` 无效，栈保护一直按默认 STRONG 编） |
   | `CONFIG_` | 仅 `CONFIG_NFILE_DESCRIPTORS` |

2. **写这些**（按 TaskContext 替换大写占位符）：

   ```
   # ID 链（Kconfig 靠它定位 SoC/Board）
   LOSCFG_BOARD_<BOARD_UPPER>=y
   LOSCFG_SOC_SERIES_<SERIES_UPPER>=y      # 以 Kconfig 的 config SOC_SERIES_<X> 为准：可能是家族名（nrf52832→NRF52），也可能就是芯片名（cst92f42→CST92F42）
   LOSCFG_SOC_<CHIP_UPPER>=y
   LOSCFG_PLATFORM_QEMU_<ARCH_MATCH>=y     # choice 必须显式选 arch 匹配成员（见下条注）

   LOSCFG_ARCH_UNALIGNED_EXC=n            # 或 Kconfig 生成的 "# LOSCFG_ARCH_UNALIGNED_EXC is not set"，语义相同

   # 按 RAM/需求裁剪
   LOSCFG_FS_LITTLEFS=n
   LOSCFG_NET_LWIP=n
   LOSCFG_DRIVERS_HDF=n
   LOSCFG_KERNEL_PRINTF=1                  # 走步骤 4 的 dprintf.c
   LOSCFG_DEBUG_VERSION=n
   LOSCFG_USE_SYSTEM_DEFINED_INTERRUPT=n
   LOSCFG_SYS_EXTERNAL_HEAP=1
   CONFIG_NFILE_DESCRIPTORS=16             # NR_OPEN_DEFAULT / TIMER_FD_OFFSET 由它派生
   ```

   > `LOSCFG_USE_SYSTEM_DEFINED_INTERRUPT` / `LOSCFG_SYS_EXTERNAL_HEAP` 在**这里和步骤 3 各写一次是对的**：Kconfig 侧生成 `config.h`，target_config.h 侧 `#define` 直接生效并兜底。
   > `LOSCFG_USE_SYSTICK` **不是** Kconfig 符号——它是 target_config.h 的 C 宏（步骤 3），不要写在这里。
   > `libc` 那一列见 §5.1，本步骤只管 `debug.config` 这一列。

   > 🚨 **choice 成员不可 `=n` 取消**：`LOSCFG_PLATFORM_QEMU_ARM_VIRT_CM7=n` 写了等于没写，
   > choice 仍默认选 CM7 → config.h 残留 ARM 宏链（riscv32 污染 musl 的文件选择，ARM 芯片串成
   > armv7-m）。唯一正解是显式 `=y` 选与本芯片 arch 匹配的成员（ch585 例：
   > `LOSCFG_PLATFORM_QEMU_RISCV32_VIRT=y`；cortex-m4 例：`LOSCFG_PLATFORM_QEMU_ARM_VIRT_CM4=y`）。
   >
   > **栈保护不写任何开关（默认 STRONG 即正确）**：启动文件在 kernel_module 里、按 STRONG 编——
   > STRONG 只给有数组/取址局部变量的函数插 canary，naked 纯汇编桥不会被插（工具链实测 +
   > cst92f42 全程 STRONG 跑通）。写 `LOSCFG_CC_NO_STACKPROTECTOR=y` 也省不了什么：musl /
   > OH 组件恒为 `-fstack-protector-all`（全局默认，无开关），`__stack_chk_fail` /
   > `__stack_chk_guard` 反正都在镜像里（ch585 关了选择项、map 实证 provider 仍在）——
   > 省的只有内核侧 canary 序言（几百字节），代价是失去内核与适配代码的栈溢出检测。

3. **编译后验证**（Kconfig 是否真生效——编译产物的唯一确认手段）：
   ```bash
   grep LOSCFG_ARCH_ARM_VER out/<product>/<product>/config.h   # musl 覆写后应为 armv7e-m；未覆写（newlib）是 Kconfig 默认的 armv7-m
   grep LOSCFG_SOC_SERIES   out/<product>/<product>/config.h   # 应匹配目标芯片
   grep LOSCFG_SOC_COMPANY  out/<product>/<product>/config.h   # 应匹配目标厂商
   ```

**判据**：debug.config 在 vendor 层；ID 链用 `LOSCFG_` 前缀；
`LOSCFG_ARCH_UNALIGNED_EXC` 关闭（`=n` 或 `is not set` 均可）；
三组 feature 成对；config.h 三个 grep 匹配（第 3 条）。

**失败 →**：ninja 无限循环 `manifest still dirty` = 放错目录；Kconfig 不生效 = 缺 `LOSCFG_` 前缀；`LOSCFG_SOC_COMPANY` 落到错误默认值（如 `fmd`）→ SoC 全部 kernel_module 不编译 → 大面积 `undefined reference`（诊断见 `validate/references/compile/compile-l0.md`：`grep LOSCFG_SOC_COMPANY out/<product>/<product>/config.h`）。

### 8. 保活任务（ALIVE，标准产出）

**文件**：`device/board/<vendor>/<board>/liteos_m/src/debug/`（保活最小集，模板 `skills/validate/assets/debug/`）

**条件**：必需（flash/XTS 验收用它判断"跑完但没活"）。

**动作**：直接复用现成文件，不手抄骨架——同一份实现后续补崩溃文件时不用改：

1. **拷 4 个文件到板级 `src/debug/`**：`dbg.h`、`dbg_conf.h`、`dbg_put.c`、`dbg_alive.c`
   （`dbg_put.c` 提供无 printf 的十进制输出，`dbg_alive.c` 是保活任务本体）；
2. **BUILD.gn**：`sources` 加 `dbg_put.c`、`dbg_alive.c`；`include_dirs` 加 `"src/debug"`；
3. **config.gni**：`board_defines` 加 `-DDBG_ENABLE=1 -DDBG_ARCH="cm0"`（M4 用 `"cm4"`；
   走 RTT 的板子再加 `-DDBG_USE_RTT`）；验收镜像加 `-DDBG_ALIVE_ENABLE=1`；
   `cmsis` 启动模式加 `-DDBG_ALIVE_USE_CMSIS`；
4. **main.c**：`#include "dbg.h"`，在**内核初始化之后、启动调度器之前**调 `DebugAliveStart()`
   （`sit`：`LOS_KernelInit()` 之后、`LOS_Start()` 之前；`cmsis`：`osKernelInitialize()` 之后、`osKernelStart()` 之前）；
   关掉开关时 `DebugAliveStart()` 是空函数，可以无条件调用。

**输出**：每 30s 一行 `ALIVE v1 seq= tick= task=`，走 BoardUartPuts / SEGGER_RTT_WriteString，禁 printf；
栈 192B（32K 档）/256B，优先级取 **`LOS_TASK_PRIORITY_LOWEST - 1`**（LiteOS-M 不允许非 idle 任务用
`LOS_TASK_PRIORITY_LOWEST`，会被 `LOS_TaskCreate` 直接拒绝，任务静默不存在）。

> **32K 核对两项**：任务数上限（`LOSCFG_BASE_CORE_TSK_LIMIT` 用满则 +1，写 `debug.config`）；
> heap 增量 ≈ TCB + 栈 ≈ 300B，逐个镜像实测（尤其单任务镜像）。

**判据**：`src/debug/` 有上述 4 文件且在 BUILD.gn 里；main.c 调 `DebugAliveStart()`；开关 `-DDBG_ALIVE_ENABLE=1`；
烧录后 60s 采集内出现 `ALIVE v1`。

**失败 →**：没有 `ALIVE` 先看有没有 `ALIVE create failed <errno>`（有 = 优先级/栈/任务数被内核拒绝）；
没有这行再查开关没开、文件没进 sources、`DebugAliveStart` 调用晚于启动调度器；
`ALIVE` 行里 `tick` 不涨 = 系统已停摆（转调测）。

## 怎么校验

**唯一权威路径**——按顺序执行，不要跳，也不要用别的手段替代：

| 时机 | 执行 | 覆盖 | 是否阻塞 |
|------|------|------|---------|
| ① 全部产物写完后（编译与检视之前） | 契约 `--filter all`（先 critical 后 all 两轮）+ 语义检查脚本 | **28 项**（19 critical + 9 normal）+ 脚本语义检查 | **是**（不过不编译、不交检视） |
| ② 可选（推荐） | 产物语法探针 | 用真实编译器 `-fsyntax-only` 扫本节点产物，把 include/宏类错误在节点内拦掉 | 否（但漏到 `validate_compile` 要还债） |

> **三套手段职责不重叠**：契约管"静态可断言"，脚本管"跨文件/精确计数/时序/去注释语义"。

### 契约校验

契约文件：`../../contracts/kernel_init.contract.yml`

```bash
bun run dsh-deveco-device/tools/shared/contract-engine.ts -- --worktree . \
  --task generate_kernel_init --filter critical \
  --vars '{"vendor":"<vendor>","chip":"<chip>","product":"<product>","board":"<board>"}'
# 全量：把 --filter critical 换成 --filter all
```

### 语义检查（脚本，已在契约里）

契约表达不了的检查（跨文件求值 / 精确计数 / 组合断言 / 时序 / 去注释语义）都在
`scripts/kernel_init_check.sh`，**由契约 `generate_kernel_init` 调用**——只需跑契约。
检查按步骤分组 `S<步骤>-<序号>`，与各步骤末尾的「判据」行一一对应；要单独复跑见契约头部注释。

### 产物语法探针（可选，推荐）

用真实编译器只做语法检查，把 include/宏类错误在本节点拦掉，而不是拖到 `validate_compile`（实测漏过去要还债十几分钟）。

编译过一次后优先从 `out/<product>/<product>/obj/<模块>/<模块>.ninja` 抄 cflags/defines/include_dirs；首次无工件时按 `porting_decision.libc` 选对应形态：

```bash
ARCH_FLAGS="-mcpu=cortex-m4 -mthumb -mfpu=fpv4-sp-d16 -mfloat-abi=hard"   # 按 board_cflags 替换
DEFS="-D__LITEOS__ -D__LITEOS_M__ -D<模块 defines>"
FILES="<本节点每个产物 .c>"

# musl 方案
"<toolchain>" -fsyntax-only -std=c99 -nostdinc \
  -isystem <工具链>/lib/gcc/<target>/<ver>/include $ARCH_FLAGS $DEFS \
  -I<third_party/musl/porting/liteos_m/kernel/include> \
  -I<board/soc/SDK include> $FILES

# newlib 方案
"<toolchain>" -fsyntax-only -std=c99 $ARCH_FLAGS $DEFS \
  -I<board/soc/SDK include> $FILES
```

过一次 `gn gen` 后可加 `-imacros out/<product>/<product>/config.h`。
