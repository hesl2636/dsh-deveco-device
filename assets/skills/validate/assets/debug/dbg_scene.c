/*
 * 启动魔数与里程碑（assets/debug）
 *
 * 场景行只用于"没走完"定位：出现哪一行，就说明走到了哪个阶段。
 * 崩溃时由 crash dump 打 SCENE src=fault，这里只打 SCENE src=checkpoint。
 */
#include "dbg.h"

static const char *volatile g_dbgLastCheckpoint = 0;

/* 启动计数：需要 linker 脚本里有 .noinit (NOLOAD) 段，才用 -DDBG_USE_NOINIT 打开 */
#ifdef DBG_USE_NOINIT
__attribute__((section(".noinit"))) static volatile uint32_t g_dbgBootCount;
#else
static volatile uint32_t g_dbgBootCount;
#endif

/* 复位原因由板级实现（读芯片 RSTSR 之类）；返回 0 表示不打印 */
__attribute__((weak)) const char *DbgBoardResetReason(void)
{
    return 0;
}

void DebugInit(void)
{
    const char *rst;

    g_dbgBootCount++;
    DbgPuts("\r\nDBG v1 boot arch=");
    DbgPuts(DBG_ARCH);
    if (g_dbgBootCount > 1u) {
        DbgPuts(" n=");
        DbgPutU32(g_dbgBootCount);
    }
    rst = DbgBoardResetReason();
    if (rst != 0) {
        DbgPuts(" rst=");
        DbgPuts(rst);
    }
    DbgPuts("\r\n");
}

const char *DebugLastCheckpoint(void)
{
    return g_dbgLastCheckpoint;
}

void DebugCheckpoint(const char *m)
{
    if (m == 0) {
        m = "?";
    }
    g_dbgLastCheckpoint = m;
    DbgPuts("SCENE v1 src=checkpoint m=");
    DbgPuts(m);
    DbgPuts("\r\nSCENE_END\r\n");
}
