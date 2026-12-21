/* CMSIS-RTOS2 用例模板
 * 文件: testsuites/sample/cmsis/cmsis_func_test.c（单文件，不改 BUILD.gn）
 * 1) 在对应分组段加测试函数（配置相关才加守卫，见 case-impl.md 守卫表）
 * 2) 在 CmsisFuncTestSuite() 对应分组位置加一行 TEST_ADD_CASE
 */
static void TestCmsisSem007(void)
{
    osStatus_t ret;
    osSemaphoreId_t sem = osSemaphoreNew(1U, 1U, NULL);

    ICUNIT_GOTO_EQUAL(sem == NULL, 0, sem, EXIT);
    ret = osSemaphoreAcquire(sem, 5U);
    ICUNIT_GOTO_EQUAL(ret, osErrorTimeout, ret, EXIT);

    (void)osSemaphoreRelease(sem);
    (void)osSemaphoreDelete(sem);
    return;
EXIT:
    if (sem != NULL) {
        (void)osSemaphoreDelete(sem);
    }
}

/* 配置相关时（MemPool/Queue 静态池、Tick 相位）才需要守卫，示例：
#if (LOSCFG_KERNEL_MEMBOX_STATIC == 1)
static void TestCmsisMemPool010(void) { ... }
#endif
*/

/* CmsisFuncTestSuite() 内，紧邻 ItLosTestCmsisSem006 之后：
    TEST_ADD_CASE("ItLosTestCmsisSem007", TestCmsisSem007, TEST_COMPAT,
                  TEST_FN_COMPAT_CMSIS, TEST_LEVEL0, TEST_FUNCTION);
*/
