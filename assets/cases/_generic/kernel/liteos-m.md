# LiteOS-M 内核移植规范（L0）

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

## 规范主体

### target_config.h 参数族（移植必配）

**内存类**：

| 参数 | 规范 | 违反后果 |
|---|---|---|
| `OS_SYS_MEM_SIZE` | = 链接脚本 `_FIXED_HEAP_SIZE`（**必须同值**） | 堆池与预留段不一致 → 越界写 |
| `OS_SYS_CLOCK` | = **tick 源频率**（SysTick 芯片取 CPU 频率；PMU_TIMER/RTC 类 tick 源取其自身频率） | 时序全错（延时/超时） |
| `LOSCFG_BASE_CORE_TICK_PER_SECOND` | tick 频率（默认 100）；与 tick 源能力匹配 | 调度精度/开销失衡 |
| `LOSCFG_BASE_CORE_TICK_RESPONSE_MAX` | tick 响应上限（默认 0xFFFF…） | 长 sleep 被拆断 |
| 内存池模式 | 默认静态（无动态申请）；`OS_MEM_NODE_SIZE_CHECK` 等调试宏生产态关闭 | — |

**任务类**：

| 参数 | 规范 | 违反后果 |
|---|---|---|
| `LOSCFG_BASE_CORE_TSK_LIMIT` | 任务数 + **测试套件预留槽**（每 taskpool 测试文件 2-4 任务） | 任务创建失败 |
| `LOSCFG_BASE_CORE_TSK_DEFAULT_STACK_SIZE` | 默认任务栈（默认 0x800=2K）；小 RAM 下调但 ≥ 调用链深度 | 创建即溢出 |
| `LOSCFG_BASE_CORE_TSK_IDLE_STACK_SIZE` | 空闲任务栈（默认 0x100） | 低功耗钩子复杂时溢出 |
| `LOSCFG_BASE_CORE_TSK_MIN_STACK_SIZE` | 栈下限合法性检查（默认 64） | — |

**IPC 类**（每对象占用内存，非单纯计数）：

| 参数 | 规范 | 违反后果 |
|---|---|---|
| `LOSCFG_BASE_IPC_MUX_LIMIT` | ≥ 服务数（samgr 每服务 1+ mutex；hilog/hievent/param 初始化各占） | **静默失效**：MUTEX_InitValue 返回 NULL → SAMGR_Bootstrap 直接 return，无报错 |
| `LOSCFG_BASE_IPC_QUEUE_LIMIT` | ≥ 服务数（每服务一个队列） | 消息服务静默不可用 |
| `LOSCFG_BASE_IPC_SEM_LIMIT` | ≥ 驱动/测试并发数 | 信号量获取失败 |
| 内存成本 | 每 mux ≈ 20B、每 queue ≈ 40B+缓冲、每 sem ≈ 16B（含节点开销）——**上调三限有 bss 代价，但换功能可用** | — |

**中断/定时器类**：

| 参数 | 规范 | 违反后果 |
|---|---|---|
| `LOSCFG_PLATFORM_HWI_LIMIT` | 按芯片中断号表项数 | 注册越界 |
| `LOSCFG_BASE_CORE_SWTMR_LIMIT` | 软定时器数（默认 16，小 RAM 裁到 4-8） | 定时器创建失败 |
| `LOSCFG_BASE_CORE_TSK_SWTMR_STACK_SIZE` | 软定时器任务栈 | 回调复杂时溢出 |

> 默认值按 128K RAM 假设设定，小 RAM 芯片须整体重估（官方移植指导明确要求按芯片裁剪）。

### 栈预算规范

- **SystemInitTask 栈**：调用链 MODULE_INIT → HiLogInit → printf 深；官方指导建议 ≥2048，小 RAM 实测下限见各芯片 adaptation。小于调用链 → **栈溢出破坏堆节点**（表象"内存完整性错误"，任务栈监控 ovf **不置位**——向下生长污染相邻内存，监控不到）
- **组件服务栈**（hiview_lite 等）：组件默认值按常规负载设定，XTS/消息密集期实际栈深需按档核实（hiview_lite 组件默认栈 4096，L0 XTS 档统一裁至 2048：全 18 套件实测栈深 ~2K；按 1024 裁剪曾在消息密集期溢出）——溢出向下生长踩相邻 heap，表象『内存完整性错误/broken node』且 ovf 不置位（同 SystemInitTask 模式），受害方常是 heap 上的消息结构（samgr Exchange 队列缓冲）
- **MSP**：供异常 handler + 板级初始化（printf 链），预留不足同上
- **heap 水位校核**（LOS_MEM 统计接口）：`free > 5K` 且 `waterLine < heap×0.85` 为安全判据
- 内存探针规范（cst92f42 main.c 模式）：MEM `totalUsed/free/maxFreeNode/waterLine` + TSK `stackSize/peakUsed/ovf`——低 RAM 调参的标配工具

### 启动流程规范（startup 汇编 → main → 内核）

```
Reset_Handler: 设 SP（硬件）→ SystemInit（厂商：时钟/errata）→ main
main: BoardInit（日志→时钟→GPIO→UART）→ LOS_KernelInit → （无 OS_MAIN 安全钩子）→ 服务启动
```

- SystemInit 由 startup 调用，**不进 BoardInit**（厂商启动规范）
- **PendSV/SVC/SysTick 三向量必须指向 LiteOS 实现**（汇编 los_dispatch.S 提供；OH-first 模式下由内核源码引入，勿手写覆盖）
- `LOS_KernelInit` 完成内存池/任务/IPC 初始化，之后才可创建任务
- 中断向量重定位场景：`LOS_Hwi` 注册运行时生效，向量表本身需 startup/VTOR 就位

### LOS_* API 使用规范（驱动/板级代码）

- 临界区：`LOS_IntLock/LOS_IntRestore`（成对，返回旧 PRIMASK 恢复——**禁用裸 cpsid/cpsie**，嵌套场景丢中断）
- 延时：`LOS_Udelay/LOS_Mdelay`（ms 级走任务 sleep，**中断上下文禁用 Mdelay**——用计数/软定时器）
- 内存：任务栈用 `LOS_TaskCreate` 静态分配（TCB+栈分离传入）；堆内 malloc 走 LOS_MemAlloc（默认池）——**勿混用裸 malloc**（未接 musl 桥时未定义）

### 与 LiteOS-A 的分界

本卡仅 mini（L0）。liteos_a（L1）引入 MMU/用户态/虚拟内存，target_config 换 dts+menuconfig 体系——勿跨系统抄参数。

## 实例化（每芯片必填项）

| 变量 | 取值依据 |
|---|---|
| OS_SYS_MEM_SIZE / _FIXED_HEAP_SIZE | RAM − .data − .bss − MSP − 余量，水位校核 |
| OS_SYS_CLOCK | tick 源频率（芯片手册时钟章节） |
| TICK_PER_SECOND | tick 源能力 × 调度精度需求 |
| IPC/TSK/HWI/SWTMR 各 LIMIT | 服务数/任务数/中断号表（含内存成本权衡，见 IPC 表） |
| SystemInitTask 栈 / MSP | 调用链实测水位 |

各芯片实测值落其 `adaptation/kernel_init.md`（32K/61K/64K 三档实例齐备）。

## 陷阱签名（附表）

| 签名 | 指向 |
|---|---|
| 系统停在 idle、无 XTS 输出、无崩溃 | IPC 静默失效（IPC 类参数表） |
| `MUTEX_InitValue` 返回 NULL / SAMGR_Bootstrap 静默返回 | 同上 |
| 时序异常（延时/超时全错） | OS_SYS_CLOCK 取错（内存类参数表） |
| "内存完整性错误" / 堆节点破坏（ovf=0） | 栈溢出破坏堆（栈预算规范） |
| SysTick LOAD 寄存器 ≠ OS_SYS_CLOCK/TICK_PER_SECOND 计算值 | ROM/厂商电源管理动过 tick 源——BLE 深睡 SoC 高发，切 SDK porting tick（LOSCFG_USE_SYSTICK=0） |
| malloc 失败（报 `require <n>`） | heap 不足或碎片化（水位判据） |
| 中断上下文调用 MDelay 类阻塞 → 系统死锁 | API 使用规范 |

## 已知例外

- ≥64K RAM 多数默认值可用（nrf52832 64K 仅调三限与任务栈）
- 双核/AMP 场景（ unheard L0）不在本卡范围

## 验证

- MEM 探针水位达标（栈预算规范判据）
- samgr 服务注册日志出现（排除 IPC 静默失效）
- TSK 探针 `ovf=0` 且各栈峰值 < 70%
- 延时精度抽测（Mdelay(1000) 与秒表/RTC 对齐 → OS_SYS_CLOCK 正确）

## 实例化偏差记录

（无。芯片实测值与调参史见各芯片 adaptation：nrf52832 64K / fm33lg0 32K 八轮 / cst92f42 61K 水位）
