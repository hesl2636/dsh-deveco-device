# 用例实现与注册（case-impl）

适用于 `new-api` / `changed-api`，或回归面不足需要补例（`gap` 且有落点）。目标是「用例可编译、已入链、可被下游按名执行」，不负责跑板。

## 1. 先立契约表

每个待实现用例先填一行，再动手写代码：

| test-id | 契约条目 | 族 | 被测 API | 期望行为 | 前置 | 清理 |
|---|---|---|---|---|---|---|
| `sem-new-046` | `LOS_SemPend` 超时返回 | los | `LOS_SemPend(sem, 5, &err)` | `LOS_ERRNO_SEM_TIMEOUT`，耗时 ≥ 5 tick | 二值信号量未释放 | 删除信号量 |

- 契约条目必须指到**契约头的声明/注释**，不是实现文件。
- 一个契约条目至少一条用例；边界/错误/并发是同一 test-id 的延伸，另起编号。
- 期望行为写可断言的结果（返回码、状态、计数、顺序），不写「正常」。

## 2. 复用优先

顺序固定，不许跳：

1. 同族已有用例能通过**扩参/扩断言**覆盖 → `extended`，在原文件改。
2. 同族已有套件，但行为是新的 → 套件内新增用例（`implemented`）。
3. 同族无套件 → 新建套件（LOS 需六处注册；CMSIS 不需要新文件；POSIX sample 需新目录/模块）。仅在 1、2 都不成立时做。
4. 树内无实现类落点（CMSIS2 空壳、POSIX sem 无 sample 目录且 `FULL=0`）→ `gap`，不注册空壳。

## 3. LOS_ 原生

目录 `testsuites/sample/kernel/<comp>/`，文件 `It_los_<comp>_<NNN>.c`（压力段 `3NN`）。

**注册链（新增用例，四处）**：

1. 用例文件：`TEST_ADD_CASE("ItLosSem046", ItLosSem046, TEST_KERNEL, TEST_FN_KERNEL_SEM, TEST_LEVEL0, TEST_FUNCTION);`
2. `It_los_sem.h`：`extern UINT32 ItLosSem046(VOID);`
3. `It_los_sem.c` 的 `ItSuiteLosSem()`：`ItLosSem046();`
4. `sem/BUILD.gn` 的 `sources += [ "It_los_sem_046.c" ]`

**新增组件（六处）**：以上四处 + `testsuites/BUILD.gn` 的 `deps` 加 `sample/kernel/<comp>:test_<comp>` + `src/osTest.c` 挂接 `ItSuiteLos<Comp>()` 并加门控宏（同时在 `include/osTest.h` 定义 `LOS_KERNEL_<C>_TEST`）。

约定：层 `TEST_KERNEL`，模块 `TEST_FN_KERNEL_<COMP>`，命名 `ItLos<Comp>NNN`；编号接现有最大（`sem` 功能段现有 `001..045`，压力段 `301..306`）。

## 4. CMSIS-RTOS2（单文件）

文件固定 `testsuites/sample/cmsis/cmsis_func_test.c`，**不改 `BUILD.gn`**。

1. 在对应分组段加测试函数（`static`），命名 `TestCmsis<Group>NNN`。
2. 在 `CmsisFuncTestSuite()` 的对应分组位置加一行：
   `TEST_ADD_CASE("ItLosTestCmsis<Group>NNN", TestCmsis<Group>NNN, TEST_COMPAT, TEST_FN_COMPAT_CMSIS, TEST_LEVEL0, TEST_FUNCTION);`
3. 配置相关的用例必须包编译期守卫，并在 `case-list.md` 记门控：
   - 静态池：`#if (LOSCFG_KERNEL_MEMBOX_STATIC == 1)`（MemPool）、`LOSCFG_QUEUE_STATIC_ALLOCATION == 1`（Queue）
   - Tick 相位：`#ifndef LOSCFG_TEST_TICK_PHASE_LAG`
   - 已知缺陷守护：`CMSIS_BUG_01_KERNELINIT_GUARD`
4. 编号接分组最大（如 `Sem` 现有 6 条 → `ItLosTestCmsisSem007`）。

层 `TEST_COMPAT`、模块 `TEST_FN_COMPAT_CMSIS` 不可混用 POSIX 的取值。

## 5. POSIX A：`sample/posix/`（推荐用于有独立模块目录的接口）

落点 `testsuites/sample/posix/<mod>/`，**注册链五处**：

1. 新文件 `It_posix_<mod>_NNN.c`：静态测试体 + 注册函数
   ```c
   VOID ItPosix<Mod>NNN(void)
   {
       TEST_ADD_CASE("ItPosix<Mod>NNN", Testcase, TEST_LIB, TEST_FN_COMPAT_POSIX, TEST_LEVEL0, TEST_FUNCTION);
   }
   ```
   （模块取值按被测面选：pthread 用 `TEST_FN_COMPAT_POSIX`，pipe 现有文件用 `TEST_FN_FS_VFS`。）
2. `<mod>/It_posix_<mod>.h` 加 `VOID ItPosix<Mod>NNN(VOID);`
3. `<mod>/It_posix_<mod>.c` 的 `ItSuitePosix<Mod>()` 加调用
4. `sample/posix/BUILD.gn` 的 `sources` 加文件（注意既有文件分散在带守卫的 `sources +=` 段，按所在功能加）
5. 入口已由 `posix_sample_entry.c` 串接，无需改 `osTest.c`

层固定 `TEST_LIB`（不是 `TEST_COMPAT`）。信号类用例另有 `LOSCFG_POSIX_SIGNAL_API`、`LOSCFG_ARCH_FPU_DISABLE` 守卫；pipe 有 `LOSCFG_POSIX_PIPE_API`。

## 6. POSIX B：`unittest/posix/`（sem/time 等只能落这里）

1. 在 `src/<feature>/<feature>_func_test.c` 加 `LITE_TEST_CASE(<Suite>, <testName>, Function | MediumTest | Level1)` 函数体。
2. 在同文件 `void Posix<Feature>FuncTest(void)` 内注册：`ADD_TEST_CASE(<testName>);`（名字会变成 `ItLos<testName>`）；模块不同则用 `ADD_TEST_CASE_M(<testName>, TEST_FN_XXX)`。
3. 层/模块默认 `TEST_LIB` / `TEST_FN_LIB_MISC`，需要改时在 `unittest/posix/BUILD.gn` 的 `defines` 里覆盖 `POSIX_CASE_MODULE`，不改 `posix_test.h` 默认值。
4. 确认文件已在目标 `sources` 内；该目录用例受 `LOS_KERNEL_TEST_FULL == 1` 约束，`case-list.md` 必须写明这条前置。

## 7. 断言与清理

- 用 `ICUNIT_ASSERT_EQUAL`、`ICUNIT_GOTO_EQUAL`；资源释放走 `EXIT:` 标签，所有失败路径都跳 `EXIT`。
- 每个用例自足：创建/删除成对，任务/定时器在返回前销毁，不用全局可变状态。
- 超时类断言给上下界（≥ 期望 tick，< 期望 + 余量），不用精确相等。
- 不 sleep 等待就绪；用信号量/事件同步。
- 断言失败消息写「期望 vs 实际」，便于下游日志判读。
- 不改既有用例的期望值来让新实现通过；那属于契约变更。

## 8. 自构建收敛

按 `references/self-build.md` 编内核子树，最多 3 轮：

- `BUILD_FAIL_CASE`：本 skill 产物（未用宏、类型不匹配、`-Werror`、缺 include、守卫写错）→ 就地修。
- `BUILD_FAIL_IMPL`：被测实现/契约头与用例期望不符 → 不改 `kernel/`，记录并移交。
- `BUILD_FAIL_ENV`：工具链/路径/磁盘 → 停手，`blocked`。

每轮把「错误原文 → 归因 → 改了什么」写进 `build/build.log` 尾部摘要。

## 9. 用例质量检查单

1. 契约表每行都有用例，用例都能反查到契约条目。
2. 命名/层/模块/编号符合本族规则，编号未与现有冲突。
3. 该族的注册点全齐（LOS 四处、CMSIS 单点、POSIX 五处或 unittest 两处）。
4. 守卫与配置一致，`case-list.md` 的门控与 `config.h` 实际值对得上。
5. 失败路径有清理，`EXIT` 可达。
6. 未修改既有断言、未修改被测实现。
