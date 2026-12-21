# LiteOS-M 内核移植诊断（L0）

```yaml
---
applies_when: {levels: [L0]}          # kernel_source = kernel/liteos_m 的所有芯片
levels: [L0]
source:
  - "OpenHarmony 轻量系统移植指导（kernel/liteos_m/docs/porting）— 移植指南、target_config.h 说明"
  - "LiteOS-M 源码：kernel/liteos_m/kernel/（los_config.c/target_config.h 中的宏定义与默认值）"
  - "OpenHarmony 轻量系统开发指南 — 内存管理/任务/IPC 章节"
verified_on: [nrf52832, fm33lg0, cst92f42]
---
```

## 陷阱签名（附表）

| 签名 | 指向 |
|---|---|
| 系统停在 idle、无 XTS 输出、无崩溃 | IPC 静默失效（IPC 类参数表） |
| `MUTEX_InitValue` 返回 NULL / SAMGR_Bootstrap 静默返回 | 同上 |
| 时序异常（延时/超时全错） | OS_SYS_CLOCK 取错（内存类参数表；注意 CLKSOURCE=1 时取 CPU 频率而非外部 32K） |
| "内存完整性错误" / 堆节点破坏（ovf=0） | 栈溢出破坏堆（栈预算规范） |
| SysTick LOAD 寄存器 ≠ OS_SYS_CLOCK/TICK_PER_SECOND 计算值 | ROM/厂商电源管理动过 tick 源——BLE 深睡 SoC 高发，切 SDK porting tick（LOSCFG_USE_SYSTICK=0） |
| malloc 失败（报 `require <n>`） | heap 不足或碎片化（水位判据） |
| 中断上下文调用 MDelay 类阻塞 → 系统死锁 | API 使用规范 |
| 打印到 `hilog will init` 后卡住 | → 诊断 A（OHOS_SystemInit 栈溢出） |
| `OsTickTimerInit error! 0x2000402` | → 诊断 B（TICK_RESPONSE_MAX 未定义） |
| `HalHwiDefaultHandler irqnum:16` | → 诊断 C（USE_SYSTEM_DEFINED_INTERRUPT 覆盖向量） |
| `failed to register feature or api` + 调度器后死寂 | → 诊断 IPC（IPC 池耗尽） |
| 设备周期性重启（易误判栈溢出） | → 诊断 WDT（bring-up 期无喂狗者） |
| 调度器启动后系统冻结 | → 诊断 SLEEP（ROM ultra-sleep 与 idle WFI 冲突） |
| UsageFault + CFSR.UNALIGNED + CCR=0x218 | → 诊断 UNALIGNED（LOSCFG_ARCH_UNALIGNED_EXC 默认 y） |
| 首次任务切换 `PC=0xCACACACA`（SP=栈顶-0x44，止于 Entering scheduler） | → 诊断 FPU（芯片头 include 链路断） |

## 诊断（调测期症状→根因→修复）

> 调测期按症状速查。每条给出根因与修复；**归因是内核行为还是 SDK/板级**已在各条标明——不要往错的层找。详细生成期约束见各芯片 `adaptation/kernel_init.md` 与 `generate_kernel_init` 文档。

### 诊断 A：OHOS_SystemInit 栈溢出

**症状**：打印到 `hilog will init` 后卡住。

**根因**：在 **`LOS_KernelInit` 之前**调用 `OHOS_SystemInit`——此时内核内存池尚未初始化，调用链深导致 MSP 溢出 → HardFault。

> **硬约束是"不能在 `LOS_KernelInit` 之前调用"，不是"不能在 MSP 上调用"**：`cmsis` 模式在 `osKernelInitialize()` 之后、`osKernelStart()` 之前于 MSP 上直接调用即可（内核内存池已初始化，MSP 2K 足够；省掉一个任务槽 + 4K 栈）。不要以"调用链深、MSP 溢出"为由把调用搬进任务上下文——同一调用链 2K MSP 已实测跑通。搬之前先有证据。

**修复**：
- **cmsis 模式**：`OHOS_SystemInit()` 放 `osKernelInitialize()` **之后**、`osKernelStart()` **之前**（调度器未启动，MSP 栈足够深）。
- **sit 模式**：放 SystemInitTask 任务上下文中调用（栈 ≥ 4096，可自删除）。
- **不要**把它挪到 `LOS_KernelInit` 之前。

### 诊断 B：Tick 初始化失败

**症状**：`OsTickTimerInit error! 0x2000402`。

**根因**：`target_config.h` 未定义 `LOSCFG_BASE_CORE_TICK_RESPONSE_MAX`，默认值为 0。

**修复**：按 `porting_decision.tick_source` 设值：

| tick_source | `LOSCFG_BASE_CORE_TICK_RESPONSE_MAX` |
|---|---|
| `systick` | `0x00FFFFFF`（24-bit max） |
| `custom` | 定时器位宽上限（cst92f42 实测 `0x7FFFFFFF`，32 位定时器防回绕） |
| `core_timer`（riscv32 in_tree） | `((UINT64)-1)`（CLINT mtime 恒 64 位） |

另检查 `LOSCFG_BASE_CORE_TICK_PER_SECOND` **是否整除 `OS_SYS_CLOCK`**（cst92f42 用 512 = 32768/64；1000 除不尽）。

### 诊断 C：HalHwiInit 覆盖中断向量

**症状**：`LOS_KernelInit` 后 `HalHwiDefaultHandler irqnum:16`。

**根因**：`LOSCFG_USE_SYSTEM_DEFINED_INTERRUPT` 默认为 1，内核替换向量表。

> **适用面**：该符号在 risc-v arch **零引用**，仅 ARM 有实质分支。

**修复**：`#define LOSCFG_USE_SYSTEM_DEFINED_INTERRUPT 0`（`target_config.h`）+ `debug.config` 写 `LOSCFG_USE_SYSTEM_DEFINED_INTERRUPT=n` 双写——Kconfig 侧生成 `config.h`，`target_config.h` 侧 `#define` 直接生效并兜底（同 `LOSCFG_SYS_EXTERNAL_HEAP` 先例，两处各写一次是对的）。

### 诊断 IPC：IPC 池耗尽

**症状**：`failed to register feature or api` + 调度器后死寂（与陷阱签名表的"IPC 静默失效"是同源不同表象：后者 `MUTEX_InitValue` 返回 NULL → `SAMGR_Bootstrap` 静默 return 无报错；本条 samgr 注册阶段已报错但仍死寂）。

**根因**：`MUX`/`QUEUE`/`SEM` 上限不足——samgr 每服务占 mutex（hilog/hievent/param 初始化各占）。

**修复**：IPC ≥ 16/16/12：

```
LOSCFG_BASE_IPC_MUX_LIMIT   ≥ 16
LOSCFG_BASE_IPC_QUEUE_LIMIT ≥ 16
LOSCFG_BASE_IPC_SEM_LIMIT   ≥ 12
```

> 宏名**无 `CORE_` 段**（`LOSCFG_BASE_IPC_*_LIMIT`，不是 `LOSCFG_BASE_CORE_IPC_*`）；每对象有 bss 代价（mux ≈ 20B、queue ≈ 40B+缓冲、sem ≈ 16B），上调三限换功能可用。

### 诊断 WDT：周期性复位

**症状**：设备周期性重启——**很容易误判成栈溢出或硬件问题**。

**根因**：bring-up 期没有任何喂狗者，SDK 若在 `SystemInit` 里开了看门狗 → 周期性复位。

**修复**：`BoardInit` 中禁 WDT（SDK 通常不做，需补）。

### 诊断 SLEEP：跑到一半冻结

**症状**：调度器启动后系统冻结。

**根因**：SDK ROM 的 ultra-sleep 电源状态机与 LiteOS-M 的 idle（WFI）冲突。

**修复**：**两处都要做**（双保险）：
1. `import_kernel` 的胶水层设 `CFG_SLEEP_ENABLE=0`；
2. `BoardInit` 再调一次运行时接口禁 sleep（如 `co_power_sleep_enable(false)`）。

> 与低功耗 Kconfig 互补：与 ROM ultra-sleep 冲突的芯片，**不要**定义 `LOSCFG_KERNEL_PM`（SDK 的 `los_lowpower.c` 通常有 `#if LOSCFG_KERNEL_PM == 1` 守卫，不定义即空编译）。

### 诊断 UNALIGNED：UsageFault + CFSR.UNALIGNED + CCR=0x218

**症状**：UsageFault，CFSR 显示 UNALIGNED，`CCR=0x218`。

**根因**：`LOSCFG_ARCH_UNALIGNED_EXC` 内核 Kconfig **default y**，`HalHwiInit`（`los_interrupt.c`）据此置 `CCR.UNALIGN_TRP`；OH 里带 `pack(1)` 的组件（如 hiview Lite）一旦非对齐访问即 UsageFault。

> **归因是内核，不是 SDK**——不要往 SDK 的 `system_init` 上找。**运行期用 asm 清 CCR 是治标**（还会被重设），配置级关闭才是正解。
> **适用面**：cortex-m 专属——Kconfig `depends on ARCH_ARM`；riscv32 无此 Kconfig 符号（musl `memcmp` 守卫走 cflags `-DLOSCFG_ARCH_UNALIGNED_EXC` 同名宏，trap 修复可选实现弱符号 `HalUnalignedAccessFix`，`los_interrupt.c:291`，非默认）。
> **快速定位技巧**：拿一份**已知能启动的基线 `config.h`** 做 diff，多出来的内核符号就是嫌疑项（cst92f42 实证：只差 `LOSCFG_ARCH_UNALIGNED_EXC` 与 `LOSCFG_DEBUG_VERSION` 两行）。

**修复**：`debug.config` 写 `LOSCFG_ARCH_UNALIGNED_EXC=n`（或 Kconfig 生成的 `# LOSCFG_ARCH_UNALIGNED_EXC is not set`，语义相同）。

### 诊断 FPU：FPU 帧错配 PC=0xCACACACA

**症状**：首次任务切换 `PC=0xCACACACA`，`SP=栈顶-0x44`，止于 `Entering scheduler`。

**根因**：芯片头 include 链路断 → `__FPU_USED` 未定义 → `TaskContext` 帧 `0x44` 而非 `0xCC`（ROM bootloader 已开 CPACR 时帧布局必须 `0xCC`）。

> hard-float 下 SDK `core_cm4.h` 的 CMSIS 探测段（`__VFP_FP__`）会自动定义 `__FPU_USED=1U`；显式 `#define __FPU_USED` 仅为链路缺失时兜底（本地规避，与链路二进制等价）。
> cst92f42 实证：bring-up 期芯片头 include 缺失即崩溃根因，**非**工具链宏缺失。

**修复**：`target_config.h` include 芯片头文件（获取 `IRQn_Type`、`__FPU_PRESENT` 等 CMSIS 类型；让 `core_cm4.h` 自动定义 `__FPU_USED`）。若芯片头文件的 `__NO_RETURN` 与 OH 冲突，include 前 `#undef`。

> **改后必须验证重编**：反汇编 `ArchTskStackInit` 应 `subs r1,#204`，仍是 `#68` = ninja depfile 未跟踪本文件的传递依赖，`rm .o` 强制重编。

