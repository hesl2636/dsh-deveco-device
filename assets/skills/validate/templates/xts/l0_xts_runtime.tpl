// XTS 运行时诊断片段（L0，临时探针）
// 占位符：{{vendor}} {{board_name}}
// 段 1 仅 log_source=rtt 设备；段 2 临时加入 main.c，验证后移除
// 用法：按需替换占位符 → edit 到对应文件 → 验证后移除探针
// 原理/约束见 xts-l0.md §SEGGER RTT配置 + §运行时内存探针 + §核心约束 #7/#8

// ===== 段 1: RTT 配置（仅 log_source=rtt 设备）=====
// 目标: board.c（ConfigUpBuffer 调用）+ SEGGER_RTT.c + SEGGER_RTT_Conf.h
// board.c 的 BoardInit 中，所有 RTT 输出之前调用:
SEGGER_RTT_ConfigUpBuffer(0, NULL, NULL, 0, SEGGER_RTT_MODE_NO_BLOCK_SKIP);

// SEGGER_RTT_Conf.h:
#define BUFFER_SIZE_UP (4096)

// SEGGER_RTT.c（#ifndef 保护段内同步改）:
#ifndef BUFFER_SIZE_UP
#define BUFFER_SIZE_UP (4096)
#endif

// ===== 段 2: 运行时内存探针（临时，T2 打印后加，验证后移除）=====
// 目标: device/board/{{vendor}}/{{board_name}}/liteos_m/src/main.c 的 SystemInitTask_Entry 内
#include "los_memory.h"
LOS_MEM_INFO memStatus;
LOS_MemInfoGet(LOSCFG_SYS_HEAP_ADDR, &memStatus);
// 输出: MEM totalUsed=%u free=%u maxFreeNode=%u waterLine=%u

LOS_TASK_INFO tskInfo;
LOS_TaskInfoGet(LOS_CurTaskIDGet(), &tskInfo);
// 输出: TSK stackSize=%u peakUsed=%u ovf=%u  (uwPeakUsed=tskInfo.uwPeakUsed, bOvf=tskInfo.bOvf)
