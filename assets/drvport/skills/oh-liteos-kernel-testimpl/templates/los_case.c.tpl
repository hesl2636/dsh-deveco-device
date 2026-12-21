/* LOS_ 用例模板
 * 文件: testsuites/sample/kernel/<comp>/It_los_<comp>_<NNN>.c
 * 注册链四处: 用例文件 / It_los_<comp>.h / ItSuiteLos<Comp>() / <comp>/BUILD.gn
 */
#include "It_los_sem.h"

static UINT32 TestCase(VOID)
{
    UINT32 ret;
    UINT32 semHandle = 0;

    /* 前置: 创建未释放的二值信号量 */
    ret = LOS_SemCreate(1, &semHandle);
    ICUNIT_GOTO_EQUAL(ret, LOS_OK, ret, EXIT);

    /* 断言: <契约条目期望行为> */
    ret = LOS_SemPend(semHandle, 5); /* 5 tick */
    ICUNIT_GOTO_EQUAL(ret, LOS_ERRNO_SEM_TIMEOUT, ret, EXIT);

    (void)LOS_SemDelete(semHandle);
    return LOS_OK;
EXIT:
    if (semHandle != 0) {
        (void)LOS_SemDelete(semHandle);
    }
    return LOS_NOK;
}

VOID ItLosSem046(VOID)
{
    TEST_ADD_CASE("ItLosSem046", TestCase, TEST_KERNEL, TEST_FN_KERNEL_SEM, TEST_LEVEL0, TEST_FUNCTION);
}
