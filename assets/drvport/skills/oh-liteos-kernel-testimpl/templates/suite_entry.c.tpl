/* 注册片段模板（按族取用） */

/* ---- LOS_：It_los_<comp>.h ---- */
extern UINT32 ItLosSem046(VOID);

/* ---- LOS_：It_los_<comp>.c 的 ItSuiteLos<Comp>() ---- */
VOID ItSuiteLosSem(void)
{
    /* ... existing ... */
    ItLosSem046();
}

/* ---- LOS_：<comp>/BUILD.gn ---- */
/* sources += [ "It_los_sem_046.c" ] */

/* ---- CMSIS：CmsisFuncTestSuite() ---- */
TEST_ADD_CASE("ItLosTestCmsisSem007", TestCmsisSem007, TEST_COMPAT,
              TEST_FN_COMPAT_CMSIS, TEST_LEVEL0, TEST_FUNCTION);

/* ---- POSIX sample：It_posix_<mod>.h ---- */
VOID ItPosixSem001(VOID);

/* ---- POSIX sample：ItSuitePosix<Mod>() ---- */
VOID ItSuitePosixSem(void)
{
    ItPosixSem001();
}

/* ---- POSIX unittest：<feature>_func_test.c ---- */
LITE_TEST_CASE(PosixSemaphoreFuncTestSuite, testIpcSem_New001, Function | MediumTest | Level1)
{
    /* ... */
    return LOS_OK;
}

void PosixSemaphoreFuncTest(void)
{
    /* ... */
    ADD_TEST_CASE(testIpcSem_New001); /* 注册名变为 ItLostestIpcSem_New001 */
}
