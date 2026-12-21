/*
 * 调测模块公共接口（assets/debug）
 *
 * 三段能力：
 *   启动/里程碑：DebugInit、DebugCheckpoint
 *   崩溃现场：  DbgCrash + DebugCrashDump，入口见 crash_hook.c / crash_entry_arm.S
 *   保活：      DebugAliveStart（dbg_alive.c，按 DBG_ALIVE_ENABLE 编译）
 */
#ifndef DBG_H
#define DBG_H

#include <stdint.h>
#include "dbg_conf.h"

/* 基础输出：不用 printf（32K 档 vsnprintf 栈需求过大） */
void DbgPuts(const char *s);
void DbgPutU32(uint32_t v);
void DbgPutHex(uint32_t v);

/* 启动魔数与里程碑：main 里按阶段调用 */
void DebugInit(void);
void DebugCheckpoint(const char *m);
const char *DebugLastCheckpoint(void);

/* 崩溃现场：入口负责填这个结构，crash_dump.c 负责打印 */
typedef struct {
    const char *arch;        /* "cm0" / "cm4" / "rv32" */
    const char *m;           /* 最后里程碑，可 NULL */
    uint32_t pc, lr, sp, xpsr;
    uint32_t r0, r1, r2, r3, r12;
    uint32_t cfsr, hfsr, mmfar, bfar;         /* Cortex-M */
    uint32_t mcause, mepc, mtval, mstatus;    /* RISC-V */
    uint32_t task;           /* 0xFFFFFFFF = 调度器未启动或未知 */
    uint32_t nest;           /* 1 = 首次异常 */
    uint32_t type;           /* 内核异常类型（0 = 未知） */
    uint32_t archKind;       /* 0 = Cortex-M，1 = RISC-V */
    uint32_t faultAddr;      /* 内核给出的精确故障地址（BFAR/MMFAR 无效时仍有值） */
    uint32_t phase;          /* 0 = 初始化期，1 = 任务，2 = 中断 */
} DbgCrash;

void DebugCrashDump(const DbgCrash *c);

/* 内核向量表芯片（如 hc32l190）：注册内核异常 hook */
void DebugCrashInit(void);

/* 保活任务：内核初始化后、启动调度器前调用 */
void DebugAliveStart(void);

#endif /* DBG_H */
