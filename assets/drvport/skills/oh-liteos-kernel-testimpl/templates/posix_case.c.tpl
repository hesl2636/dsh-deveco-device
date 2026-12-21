/* POSIX sample 用例模板
 * 文件: testsuites/sample/posix/<mod>/It_posix_<mod>_<NNN>.c
 * 注册链五处: 用例文件 / It_posix_<mod>.h / ItSuitePosix<Mod>() /
 *             sample/posix/BUILD.gn sources / （入口已由 posix_sample_entry.c 串接）
 */
#include "It_posix_<mod>.h"

static UINT32 Testcase(VOID)
{
    sem_t sem;
    INT32 ret;

    ret = sem_init(&sem, 0, 0);
    ICUNIT_GOTO_EQUAL(ret, 0, ret, EXIT);

    /* 断言: <契约条目期望行为> */
    ret = sem_timedwait(&sem, &(struct timespec){ .tv_sec = 0, .tv_nsec = 1000000 });
    ICUNIT_GOTO_EQUAL(ret, -1, ret, EXIT);
    ICUNIT_GOTO_EQUAL(errno, ETIMEDOUT, errno, EXIT);

    (void)sem_destroy(&sem);
    return LOS_OK;
EXIT:
    (void)sem_destroy(&sem);
    return LOS_NOK;
}

VOID ItPosixSem001(void)
{
    TEST_ADD_CASE("ItPosixSem001", Testcase, TEST_LIB, TEST_FN_COMPAT_POSIX, TEST_LEVEL0, TEST_FUNCTION);
}
/* 注意: 层固定 TEST_LIB；模块按被测面选（pthread/COMPAT_POSIX，pipe 现为 FS_VFS）。
 * 若无 sample/posix/<mod>/ 目录且只能落 unittest/posix，改用 case-impl.md 第 6 节注册链。
 */
