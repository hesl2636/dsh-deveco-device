// xts_init 代码片段合集（L0）
// 占位符：
//   {{vendor}}          = 厂商名
//   {{board_name}}      = 板卡名
//   {{board_init_func}} = 板级初始化函数名（通常 BoardInit）
//   {{init_task_stack}} = SystemInitTask 栈（≥4096）
//   {{hctest_stack}}    = hctest 服务栈（64K RAM→0x800；大 RAM→0x1800）
// 用法：逐段替换占位符 → edit 到对应文件
// 原理/约束见 xts-l0.md §步骤 2 xts_init + §核心约束

// ===== 段 1: main.c — SystemInitTask 模式 =====
// 目标: device/board/{{vendor}}/{{board_name}}/liteos_m/src/main.c
extern void OHOS_SystemInit(void);
#define SYSTEM_INIT_TASK_STACK_SIZE {{init_task_stack}}   /* 必须 >= 4096 */

static void SystemInitTask_Entry(uint32_t param) {
    (void)param;
    OHOS_SystemInit();   /* 在任务上下文中调用，触发 zinitcall 段（含 test 段） */
}

void sys_init(void) {
    unsigned int taskID;
    TSK_INIT_PARAM_S initTaskParam = {0};
    initTaskParam.pfnTaskEntry = (TSK_ENTRY_FUNC)SystemInitTask_Entry;
    initTaskParam.uwStackSize = SYSTEM_INIT_TASK_STACK_SIZE;
    initTaskParam.pcName = "SystemInitTask";
    initTaskParam.usTaskPrio = 1;
    LOS_TaskCreate(&taskID, &initTaskParam);
}

int main(void) {
    {{board_init_func}}();
    LOS_KernelInit();
    sys_init();
    LOS_Start();
    while (1) { __asm volatile("wfi"); }
}

// ===== 段 2: hctest_service.c — 栈大小 =====
// 目标: test/xts/tools/lite/hctest/src/hctest_service.c
// 修改前（默认）:
// TaskConfig config = {LEVEL_MIDDLE, PRI_NORMAL, 0x1800, TASK_QUEUE_SIZE, SINGLE_TASK};
// 修改后:
TaskConfig config = {LEVEL_MIDDLE, PRI_NORMAL, {{hctest_stack}}, TASK_QUEUE_SIZE, SINGLE_TASK};

// 确认 hctest 通过 SYSEX_SERVICE_INIT_PRI(Init, 4) 注册为 SAMGR 服务（只读检查）:
// grep "SYSEX_SERVICE_INIT_PRI" test/xts/tools/lite/hctest/src/hctest_service.c
