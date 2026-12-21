/*
 * 保活任务（ALIVE）：验收流程判断"跑完但失联"的唯一信号。
 *
 * 编译开关 DBG_ALIVE_ENABLE=0 时不生成任何代码（零 RAM 开销）。
 * 创建时机：内核初始化之后、启动调度器之前（main.c 里 DebugAliveStart）。
 * 输出：每 DBG_ALIVE_PERIOD_S 秒一行 ALIVE v1 seq= tick= task=
 */
#include "dbg.h"

#if DBG_ALIVE_ENABLE

#ifdef DBG_ALIVE_USE_CMSIS
#include "cmsis_os2.h"
#else
#include "los_task.h"
#include "los_tick.h"
#endif

static uint32_t g_dbgAliveSeq = 0;

static void DbgAliveLine(void)
{
    DbgPuts("ALIVE v1 seq=");
    DbgPutU32(g_dbgAliveSeq);
    g_dbgAliveSeq++;
    DbgPuts(" tick=");
#ifdef DBG_ALIVE_USE_CMSIS
    DbgPutU32((uint32_t)osKernelGetTickCount());
    DbgPuts(" task=");
    DbgPutU32((uint32_t)osThreadGetId());
#else
    DbgPutU32((uint32_t)LOS_TickCountGet());
    DbgPuts(" task=");
    DbgPutU32(LOS_CurTaskIDGet());
#endif
    DbgPuts("\r\n");
}

#ifdef DBG_ALIVE_USE_CMSIS

static void DbgAliveTask(void *arg)
{
    (void)arg;
    for (;;) {
        osDelay(DBG_ALIVE_PERIOD_S * 1000u);
        DbgAliveLine();
    }
}

void DebugAliveStart(void)
{
    const osThreadAttr_t attr = {
        .name = "alive",
        /* 不能用 osPriorityIdle：cmsis_liteos2 的换算会得到 >31 的非法优先级，osThreadNew 返回 NULL。
           osPriorityLow 换算到合法区间（≈26），且仍是用户任务里较低的一档。 */
        .priority = osPriorityLow,
        .stack_size = 512,
    };
    osThreadId_t id = osThreadNew(DbgAliveTask, 0, &attr);
    if (id == 0) {                /* 创建失败必须可见，否则表现为"保活任务没有输出" */
        DbgPuts("ALIVE create failed\r\n");
    }
}

#else /* LiteOS-M 原生 API（sit / sit-inline） */

static void DbgAliveTask(void)
{
    for (;;) {
        LOS_TaskDelay(DBG_ALIVE_PERIOD_S * LOSCFG_BASE_CORE_TICK_PER_SECOND);
        DbgAliveLine();
    }
}

void DebugAliveStart(void)
{
    TSK_INIT_PARAM_S param = {0};
    UINT32 taskId = 0;
    UINT32 ret;

    param.pfnTaskEntry = (TSK_ENTRY_FUNC)DbgAliveTask;
    /* 🚨 不能写 LOS_TASK_PRIORITY_LOWEST：los_task.c 只允许 idle 任务占该优先级，
       非 idle 任务会被直接返回 LOS_ERRNO_TSK_PRIOR_ERROR —— 任务静默不创建，表现为"没有 ALIVE 输出" */
    param.usTaskPrio = LOS_TASK_PRIORITY_LOWEST - 1;
    param.uwStackSize = 512;
    param.pcName = "alive";
    ret = LOS_TaskCreate(&taskId, &param);
    if (ret != LOS_OK) {          /* 失败必须可见，别让"没有输出"变成新的黑箱 */
        DbgPuts("ALIVE create failed ");
        DbgPutHex(ret);
        DbgPuts("\r\n");
    }
}

#endif

#else /* !DBG_ALIVE_ENABLE：保留空实现，main.c 可以无条件调用 */

void DebugAliveStart(void)
{
}

#endif /* DBG_ALIVE_ENABLE */
