/*
 * 崩溃现场打印（assets/debug）
 *
 * 两条保护：
 *   1) 进函数第一件事把现场写进 RAM 记录 g_dbgFirstFault，再开始打印——
 *      这样即使打印中途发生第二次异常或被复位，第一次的 PC/故障寄存器还能用 JLink 读回来；
 *   2) 打印过程只用静态缓冲、不调用内核接口、不返回，避免带病调度把现场抹掉。
 *
 * 打开 -DDBG_USE_NOINIT 时记录放在 .noinit 段（需要链接脚本保留该段），可跨复位保留。
 */
#include "dbg.h"

#define DBG_FF_MAGIC 0x53434531u          /* "SCE1" */

typedef struct {
    uint32_t magic;
    uint32_t archKind;
    uint32_t pc, lr, sp, xpsr;
    uint32_t cfsr, hfsr, mmfar, bfar;
    uint32_t mcause, mepc, mtval, mstatus;
    uint32_t faultAddr, type, phase, nest, task;
} DbgFirstFault;

#ifdef DBG_USE_NOINIT
__attribute__((section(".noinit"))) DbgFirstFault g_dbgFirstFault;
#else
DbgFirstFault g_dbgFirstFault;
#endif

static volatile uint32_t g_dbgInDump = 0;

static void DbgSaveFirst(const DbgCrash *c)
{
    if (g_dbgFirstFault.magic == DBG_FF_MAGIC) {
        return;                            /* 只保留第一次 */
    }
    g_dbgFirstFault.magic = DBG_FF_MAGIC;
    g_dbgFirstFault.archKind = c->archKind;
    g_dbgFirstFault.pc = c->pc;
    g_dbgFirstFault.lr = c->lr;
    g_dbgFirstFault.sp = c->sp;
    g_dbgFirstFault.xpsr = c->xpsr;
    g_dbgFirstFault.cfsr = c->cfsr;
    g_dbgFirstFault.hfsr = c->hfsr;
    g_dbgFirstFault.mmfar = c->mmfar;
    g_dbgFirstFault.bfar = c->bfar;
    g_dbgFirstFault.mcause = c->mcause;
    g_dbgFirstFault.mepc = c->mepc;
    g_dbgFirstFault.mtval = c->mtval;
    g_dbgFirstFault.mstatus = c->mstatus;
    g_dbgFirstFault.faultAddr = c->faultAddr;
    g_dbgFirstFault.type = c->type;
    g_dbgFirstFault.phase = c->phase;
    g_dbgFirstFault.nest = c->nest;
    g_dbgFirstFault.task = c->task;
}

static void DbgPutsIf(const char *k, const char *v)
{
    DbgPuts(k);
    DbgPuts(v);
    DbgPuts("\r\n");
}

static void DbgKvHex(const char *k, uint32_t v)
{
    DbgPuts(k);
    DbgPutHex(v);
    DbgPuts("\r\n");
}

static void DbgPrintFirst(void)
{
    DbgPuts("SCENE_FIRST\r\n");
    DbgKvHex("PC=", g_dbgFirstFault.pc);
    DbgKvHex("LR=", g_dbgFirstFault.lr);
    DbgKvHex("SP=", g_dbgFirstFault.sp);
    DbgKvHex("xPSR=", g_dbgFirstFault.xpsr);
    if (g_dbgFirstFault.archKind == 1u) {
        DbgKvHex("MCAUSE=", g_dbgFirstFault.mcause);
        DbgKvHex("MEPC=", g_dbgFirstFault.mepc);
        DbgKvHex("MTVAL=", g_dbgFirstFault.mtval);
    } else {
        DbgKvHex("CFSR=", g_dbgFirstFault.cfsr);
        DbgKvHex("HFSR=", g_dbgFirstFault.hfsr);
        DbgKvHex("MMFAR=", g_dbgFirstFault.mmfar);
        DbgKvHex("BFAR=", g_dbgFirstFault.bfar);
    }
    DbgKvHex("FAULTADDR=", g_dbgFirstFault.faultAddr);
    DbgKvHex("TASK=", g_dbgFirstFault.task);
    DbgPuts("SCENE_FIRST_END\r\n");
}

#if DBG_DUMP_DECODE
static void DbgPutCfsrFlags(uint32_t cfsr, uint32_t hfsr)
{
    static const struct {
        uint32_t bit;
        const char *name;
    } kFlags[] = {
        { 0u, "IACCVIOL" }, { 1u, "DACCVIOL" }, { 3u, "MUNSTKERR" }, { 4u, "MSTKERR" },
        { 5u, "MLSPERR" }, { 7u, "MMARVALID" }, { 8u, "IBUSERR" }, { 9u, "PRECISERR" },
        { 10u, "IMPRECISERR" }, { 11u, "UNSTKERR" }, { 12u, "STKERR" }, { 13u, "LSPERR" },
        { 15u, "BFARVALID" }, { 16u, "UNDEFINSTR" }, { 17u, "INVSTATE" }, { 18u, "INVPC" },
        { 19u, "NOCP" }, { 24u, "UNALIGNED" }, { 25u, "DIVBYZERO" },
    };
    uint32_t i;
    uint32_t any = 0u;

    DbgPuts("FAULT_CFSR=");
    for (i = 0u; i < sizeof(kFlags) / sizeof(kFlags[0]); i++) {
        if ((cfsr & (1u << kFlags[i].bit)) != 0u) {
            DbgPuts(kFlags[i].name);
            DbgPuts(" ");
            any = 1u;
        }
    }
    if ((hfsr & (1u << 30)) != 0u) {
        DbgPuts("FORCED ");
        any = 1u;
    }
    if ((hfsr & (1u << 1)) != 0u) {
        DbgPuts("VECTTBL ");
        any = 1u;
    }
    if (any == 0u) {
        DbgPuts("none");
    }
    DbgPuts("\r\n");
}
#endif

void DebugCrashDump(const DbgCrash *c)
{
    if (c == 0) {
        return;
    }
    if (g_dbgInDump != 0u || c->nest > 1u) {
        /* 打印中途再次异常：只报告第一次的现场，不再展开 */
        DbgPuts("SCENE_NESTED\r\n");
        DbgPrintFirst();
        for (;;) {
        }
    }
    g_dbgInDump = 1u;
    DbgSaveFirst(c);

    DbgPuts("SCENE v1 src=fault arch=");
    DbgPuts(c->arch != 0 ? c->arch : DBG_ARCH);
    DbgPuts(" m=");
    DbgPuts(c->m != 0 ? c->m : "?");
    DbgPuts(" nest=");
    DbgPutU32(c->nest);
    DbgPuts(" ph=");
    if (c->phase == 1u) {
        DbgPuts("task");
    } else if (c->phase == 2u) {
        DbgPuts("hwi");
    } else {
        DbgPuts("init");
    }
    DbgPuts("\r\n");

    /* 先打最关键的几个值，通道中途断掉也能留下定位依据 */
    DbgKvHex("PC=", c->pc);
    DbgKvHex("LR=", c->lr);
    DbgKvHex("SP=", c->sp);
    DbgKvHex("xPSR=", c->xpsr);

    if (c->type != 0u) {
        DbgPuts("TYPE=");
        DbgPutU32(c->type);
        DbgPuts("\r\n");
    }
    if (c->faultAddr != 0u && c->faultAddr != 0xABABABABu) {
        DbgKvHex("FAULTADDR=", c->faultAddr);
    }

    if (c->archKind == 1u) {
        DbgKvHex("MCAUSE=", c->mcause);
        DbgKvHex("MEPC=", c->mepc);
        DbgKvHex("MTVAL=", c->mtval);
        DbgKvHex("MSTATUS=", c->mstatus);
    } else {
#if DBG_DUMP_DECODE
        DbgPutCfsrFlags(c->cfsr, c->hfsr);
#endif
        DbgKvHex("CFSR=", c->cfsr);
        DbgKvHex("HFSR=", c->hfsr);
        if ((c->cfsr & (1u << 7)) != 0u) {
            DbgKvHex("MMFAR=", c->mmfar);
        } else {
            DbgPutsIf("MMFAR=", "invalid");
        }
        if ((c->cfsr & (1u << 15)) != 0u) {
            DbgKvHex("BFAR=", c->bfar);
        } else {
            DbgPutsIf("BFAR=", "invalid");
        }
    }

    DbgPuts("FRAME=");
    DbgPutHex(c->r0);
    DbgPuts(",");
    DbgPutHex(c->r1);
    DbgPuts(",");
    DbgPutHex(c->r2);
    DbgPuts(",");
    DbgPutHex(c->r3);
    DbgPuts(",");
    DbgPutHex(c->r12);
    DbgPuts(",");
    DbgPutHex(c->lr);
    DbgPuts(",");
    DbgPutHex(c->pc);
    DbgPuts(",");
    DbgPutHex(c->xpsr);
    DbgPuts("\r\n");

    if (c->task != 0xFFFFFFFFu) {
        DbgPuts("TASK=");
        DbgPutU32(c->task);
        DbgPuts("\r\n");
    } else {
        DbgPuts("TASK=init\r\n");
    }
    DbgPuts("SCENE_END\r\n");
    for (;;) {
    }
}
