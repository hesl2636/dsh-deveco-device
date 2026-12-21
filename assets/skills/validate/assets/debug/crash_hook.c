/*
 * 崩溃入口：内核向量表芯片（例如 hc32l190）
 *
 * 这类芯片的向量表由内核 HalHwiInit 接管，强符号覆盖不可行；
 * 内核 HalExcHandleEntry 已经保存好现场并填了 g_excInfo，再回调 hook。
 * 这里只读现场并交给 crash_dump.c 打印。
 *
 * 限制：hook 在内核异常处理里执行，main 之前（内核未初始化）的崩溃没有 hook，
 * 现象等同于"没有日志"，只能靠 JLink halt 定性。
 */
#include "dbg.h"

/* 不包含内核头文件：board 的 include 路径通常没有 kernel/liteos_m/utils，
 * 这里只声明用到的两个符号。EXC_TYPE 在 ABI 上是 int，hook 形参与之等价。
 * 若板级配置已包含该头文件，可自行换成 #include "los_debug.h"。 */
typedef int DbgExcType;
extern void OsExcHookRegister(void (*fn)(DbgExcType));

/* g_excInfo 的真实类型在 arch 头文件里；这里只用到前缀字段，避免依赖 arch 头。
 * 字段顺序与 arch 的 ExcInfo 一致：phase/type/faultAddr/thrdPid/nestCnt/context。 */
typedef struct {
    uint16_t phase;
    uint16_t type;
    uint32_t faultAddr;
    uint32_t thrdPid;
    uint16_t nestCnt;
    uint16_t reserved;
    void *context;
} DbgExcInfoPrefix;

/* 与 arch 的 EXC_CONTEXT_S 前缀一致（R4~R11、PriMask、SP、R0~R3、R12、LR、PC、xPSR） */
typedef struct {
    uint32_t r4, r5, r6, r7, r8, r9, r10, r11;
    uint32_t priMask;
    uint32_t sp, r0, r1, r2, r3, r12, lr, pc, xpsr;
} DbgExcContextPrefix;

extern DbgExcInfoPrefix g_excInfo;

/* g_excInfo.faultAddr 语义：内核按 excType 的 VALID 标志取值——
 * 有效时是精确地址；无效时填 0xABABABAB（OS_EXC_IMPRECISE_ACCESS_ADDR）。
 * 所以 dump 只在这个哨兵值之外才打印 FAULTADDR。
 *
 * SCB 故障状态寄存器（ARMv6-M 无 MMFAR/BFAR，读出来按 0 处理） */
#define DBG_SCB_CFSR  (*(volatile uint32_t *)0xE000ED28u)
#define DBG_SCB_HFSR  (*(volatile uint32_t *)0xE000ED2Cu)
#if defined(__ARM_ARCH_6M__)
#define DBG_SCB_MMFAR 0u
#define DBG_SCB_BFAR  0u
#else
#define DBG_SCB_MMFAR (*(volatile uint32_t *)0xE000ED34u)
#define DBG_SCB_BFAR  (*(volatile uint32_t *)0xE000ED38u)
#endif

static void DbgExcHook(DbgExcType excType)
{
    DbgCrash c;
    const DbgExcContextPrefix *ctx;

    (void)excType;
    ctx = (const DbgExcContextPrefix *)g_excInfo.context;

    c.arch = DBG_ARCH;
    c.archKind = 0u;
    c.m = DebugLastCheckpoint();
    c.nest = g_excInfo.nestCnt;
    c.type = g_excInfo.type;
    c.faultAddr = g_excInfo.faultAddr;
    c.phase = g_excInfo.phase;
    c.cfsr = DBG_SCB_CFSR;
    c.hfsr = DBG_SCB_HFSR;
    c.mmfar = DBG_SCB_MMFAR;
    c.bfar = DBG_SCB_BFAR;
    c.mcause = 0u;
    c.mepc = 0u;
    c.mtval = 0u;
    c.mstatus = 0u;

    if (ctx != 0) {
        c.r0 = ctx->r0;
        c.r1 = ctx->r1;
        c.r2 = ctx->r2;
        c.r3 = ctx->r3;
        c.r12 = ctx->r12;
        c.lr = ctx->lr;
        c.pc = ctx->pc;
        c.sp = ctx->sp;
        c.xpsr = ctx->xpsr;
    } else {
        c.r0 = 0u; c.r1 = 0u; c.r2 = 0u; c.r3 = 0u; c.r12 = 0u;
        c.lr = 0u; c.pc = 0u; c.sp = 0u; c.xpsr = 0u;
    }

    /* phase: 0 = 初始化期（调度器未起），1 = 任务，2 = 中断 */
    if (g_excInfo.phase == 0u) {
        c.task = 0xFFFFFFFFu;
    } else {
        c.task = g_excInfo.thrdPid;
    }

    DebugCrashDump(&c);   /* 不返回 */
}

void DebugCrashInit(void)
{
    OsExcHookRegister(DbgExcHook);
}
