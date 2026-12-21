/*
 * 崩溃入口：SDK 向量表 + weak 故障处理器的芯片（例如 cst92f42）
 *
 * 这类芯片 VTOR 指向 SDK 的向量表，槽位里是 weak 桩；同名强定义在链接时覆盖。
 * 这里不自己压栈：直接尾跳内核已经写好的 HalExc*，由内核保存 EXC_CONTEXT_S
 * 并回调 hook（crash_hook.c），现场只有一份实现。
 *
 * 注意：
 *   1) 必须用 b（尾跳），不能用 bl——HalExc* 依赖进入时的 LR（EXC_RETURN）；
 *   2) 内核向量表芯片（hc32l190）不要编入本文件，否则与内核/启动文件的强符号冲突；
 *   3) 槽位符号名以 SDK 启动文件为准；cst92f42 是 weak 的 hard_fault_handler 等小写名，
 *      CMSIS 标准的 HardFault_Handler 一并给出，链接后未用到的会被 --gc-sections 丢掉。
 */
    .syntax unified
    .thumb
    .text

    .macro DBG_FAULT_ENTRY name, target
    .global \name
    .thumb_func
    .type \name, %function
\name:
    b \target
    .endm

    DBG_FAULT_ENTRY HardFault_Handler, HalExcHardFault
    DBG_FAULT_ENTRY hard_fault_handler, HalExcHardFault
    DBG_FAULT_ENTRY MemManage_Handler, HalExcMemFault
    DBG_FAULT_ENTRY mem_manage_handler, HalExcMemFault
    DBG_FAULT_ENTRY BusFault_Handler, HalExcBusFault
    DBG_FAULT_ENTRY bus_fault_handler, HalExcBusFault
    DBG_FAULT_ENTRY UsageFault_Handler, HalExcUsageFault
    DBG_FAULT_ENTRY usage_fault_handler, HalExcUsageFault
