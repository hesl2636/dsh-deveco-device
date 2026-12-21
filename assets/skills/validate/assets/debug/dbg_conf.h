/*
 * 调测模块编译开关与日志后端（assets/debug）
 *
 * 用法：board 的 config.gni 里
 *   board_defines += [ "-DDBG_ENABLE=1", "-DDBG_ARCH=\"cm0\"" ]
 * 走 RTT 的板子再加 "-DDBG_USE_RTT"。
 */
#ifndef DBG_CONF_H
#define DBG_CONF_H

#ifndef DBG_ENABLE
#define DBG_ENABLE 1
#endif

/* 后端口径：串口用 board.c 的 BoardUartPuts；RTT 用 SEGGER_RTT_WriteString */
#ifdef DBG_USE_RTT
#include "SEGGER_RTT.h"
#define DBG_PUTS(s) SEGGER_RTT_WriteString(0, (s))
#else
#include "board.h"
#define DBG_PUTS(s) BoardUartPuts((s))
#endif

/* 崩溃打印里标注的架构名，board 侧用 -DDBG_ARCH 覆盖 */
#ifndef DBG_ARCH
#define DBG_ARCH "unknown"
#endif

/* 保活任务（ALIVE）：默认关；验收/调测镜像打开 */
#ifndef DBG_ALIVE_ENABLE
#define DBG_ALIVE_ENABLE 0
#endif

/* 保活周期（秒） */
#ifndef DBG_ALIVE_PERIOD_S
#define DBG_ALIVE_PERIOD_S 30
#endif

/* 崩溃 dump 是否把 CFSR/HFSR 的置位位译成名字（约 150B rodata） */
#ifndef DBG_DUMP_DECODE
#define DBG_DUMP_DECODE 1
#endif

/* 崩溃 dump 额外打印故障 SP 往上的字数：0 = 不打（省栈）；8 = 打 8 个字 */
#ifndef DBG_DUMP_STACK_WORDS
#define DBG_DUMP_STACK_WORDS 0
#endif

#endif /* DBG_CONF_H */
