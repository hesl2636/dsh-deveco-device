# PendSV 不切换任务：LOSCFG_USE_SYSTEM_DEFINED_INTERRUPT=0 导致 VTOR 未设置

```yaml
---
signature:
  - "Entering scheduler 后无输出"
  - "PendSV 不切换"
  - "LOS_Start 后卡死"
  - "g_hwiForm 未初始化"
  - "VTOR 指向 SDK 空 handler"
  - "soc_pendsv_handler"
  - "LOSCFG_USE_SYSTEM_DEFINED_INTERRUPT"
  - "HalHwiInit 跳过向量表"
chip: bk7259
phase: runtime
levels: [L0]
task: validate_flash
arch: [cortex-m55]
sdk_family: [beken-armino]
layer: kernel
verified_on: bk7259
---
```

## 症状
`LOS_Start()` 输出 "Entering scheduler" 后**无任何后续输出**，Shell 任务不运行，OHOS_SystemInit 注册的 SYS_RUN 回调不触发。系统表现为"死"——但不是 HardFault（无 CFSR 异常），而是调度器启动后第一个 PendSV 无法切换上下文。

## 根因
`target_config.h` 中 `LOSCFG_USE_SYSTEM_DEFINED_INTERRUPT=0`（启动代码管理向量表，内核不接管）。这导致 `HalHwiInit()` **跳过向量表初始化**——不为 `g_hwiForm[]` 注册 HalPendSV/HalExcHardFault/OsTickHandler 等异常处理函数，也不设置 VTOR 寄存器。

SDK 启动代码 `_soc_start()` 设置 VTOR 指向 SDK 自己的向量表，其中 PendSV 入口是 `soc_pendsv_handler`（空实现——只有 `bx lr`）。LOS_Start 触发 PendSV 后跳到空 handler，上下文不切换，调度器"启动"但无任务运行。

**关键**：`target_config.h` 改成 `LOSCFG_USE_SYSTEM_DEFINED_INTERRUPT=1` 不会生效——该宏的 `-D` 参数没传到内核编译（内核用 Kconfig 配置，不受 board target_config.h 控制）。

## 修复（可直接执行）
`device/board/bekencorp/bk7259/liteos_m/src/main.c` 的 `entry_main()` 中，在 `OHOS_SystemInit()` 之前手动初始化向量表：

```c
{
    extern void *ArchGetHwiFrom(void);
    extern void HalPendSV(void);
    extern void OsTickHandler(void);
    extern void HalExcHardFault(void);
    extern void HalExcNMI(void);
    extern void HalExcMemFault(void);
    extern void HalExcBusFault(void);
    extern void HalExcUsageFault(void);
    extern void HalSVCHandler(void);
    extern void HalHwiDefaultHandler(void);
    HWI_PROC_FUNC *hwiForm = (HWI_PROC_FUNC *)ArchGetHwiFrom();
    for (int i = 2; i < 64; i++) hwiForm[i] = (HWI_PROC_FUNC)HalHwiDefaultHandler;
    hwiForm[2]  = (HWI_PROC_FUNC)HalExcNMI;
    hwiForm[3]  = (HWI_PROC_FUNC)HalExcHardFault;
    hwiForm[4]  = (HWI_PROC_FUNC)HalExcMemFault;
    hwiForm[5]  = (HWI_PROC_FUNC)HalExcBusFault;
    hwiForm[6]  = (HWI_PROC_FUNC)HalExcUsageFault;
    hwiForm[11] = (HWI_PROC_FUNC)HalSVCHandler;
    hwiForm[14] = (HWI_PROC_FUNC)HalPendSV;
    hwiForm[15] = (HWI_PROC_FUNC)OsTickHandler;
    volatile uint32_t *vtor = (volatile uint32_t *)0xE000ED08;
    *vtor = (uint32_t)(uintptr_t)hwiForm;
    __asm volatile("dsb; isb");
}
```

## 验证
```bash
# 确认 g_hwiForm 地址
arm-none-eabi-nm out/bk7259/bk7259/OHOS_Image | grep g_hwiForm
# 确认 HalPendSV 在镜像中
arm-none-eabi-nm out/bk7259/bk7259/OHOS_Image | grep HalPendSV
```
烧录后：`LOS_Start` → "Entering scheduler" → Shell 任务运行 → `OHOS #` 提示符出现。

## 预防
1. SDK 启动代码管理 VTOR 的芯片（LOSCFG_USE_SYSTEM_DEFINED_INTERRUPT=0），必须在 entry_main 中手动初始化 g_hwiForm + 重设 VTOR
2. target_config.h 改 LOSCFG_USE_SYSTEM_DEFINED_INTERRUPT=1 **不会生效**（-D 参数不传内核编译），手动 VTOR init 是唯一可靠方案
3. "LOS_Start 后无输出且无 HardFault"是 PendSV 空 handler 的典型症状——优先检查 VTOR 指向

## 关联
- 前置：kernel import + GKI 内核初始化完成，LOS_KernelInit 通过
- 后续：ShellTask 忙等待会阻塞已修复的调度器（见 runtime-shell-busy-wait-blocks-scheduler.md）
