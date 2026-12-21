# 内部改动的回归面选择（regression）

用于 `api_status=impl-only` / `unchanged`：对外接口没变，不写新用例，但要证明**既有用例确实打到这次改动**。产物是 `reused` 用例清单，以及覆盖不到处的 `gap`。

## 1. 原则

- 既有用例是回归资产，不是背景。选例标准是「用例路径经过改动点」，不是「套件存在」。
- 不改既有断言去适配实现。断言要改，说明对外契约变了 → 回 `references/intake.md` 重判 `changed-api`。
- 选不到用例不算通过，算 `gap`；`gap` 要具名到函数/分支。

## 2. 逐族选例流程

1. **定位**：改动函数/宏在树内的位置（`kernel/base/...`、`compat/cmsis/cmsis_liteos2.c`、`lib/posix/src/...`）。
2. **找调用**：用例侧谁调它——`grep -rn "<api>" testsuites/`，区分直接调用与经 wrapper 间调。
3. **核对路径**：读用例确认参数能走到改动的分支（超时分支、错误分支、静态池分支、SMP 分支），只调一次不构成覆盖。
4. **定结论**：覆盖到 → `reused`（记文件/函数/用例名）；覆盖不到 → `gap`（记函数/分支 + 为什么现有用例到不了）。

## 3. 共享原语 → 必须一并回归的族

| 改动原语 | LOS_ 套件 | CMSIS 组 | POSIX 子套件 |
|---|---|---|---|
| 任务/调度、优先级、延时 | `task/`、`misc/` | Thread、Kernel、Delay、Saturation | `pthread/`、`time/` |
| 互斥量 | `mux/` | Mutex、MutexGetName | `mutex/` |
| 信号量 | `sem/` | Sem | unittest `PosixSemaphoreFuncTest`（受 `LOS_KERNEL_TEST_FULL`） |
| 队列/消息 | `queue/` | Queue、QueueLimit、QueueAttr | `mqueue/` |
| 事件 | `event/` | EventFlags、ThreadFlags | — |
| 软定时器 | `swtmr/` | Timer | `time/` |
| 内存池/静态池 | `mem/` | MemPool（`MEMBOX_STATIC`） | —（POSIX 侧走 `malloc.c`） |
| 中断/异常 | `hwi/`、`exc/` | Isr | `signal/` |
| 读写锁 | `rwsem/` | Ext | `rwlock/` |
| 文件/管道 | — | — | `io/`（`POSIX_PIPE_API`） |

「共享原语」的定义：LOS_ 语义一变，wrapper 的观测结果就变（阻塞时长、返回码、唤醒顺序、超时精度）。所以**改 `kernel/base/` 的语义，必须同时判 CMSIS/POSIX 行**，哪怕这两个目录没动。

XTS（`unittest/xts/`）不在回归面内：它归 OH 层验证。即使改动同时命中 XTS 覆盖的原语（sched/ipc/mem/io），这里也不选、不记 gap，只在 `results.json` 的 `out_of_scope` 说明「XTS → OH 层」。

## 4. wrapper 语义面（易漏）

| 语义变化 | 会改变什么 | 必回归 |
|---|---|---|
| 超时单位/精度（tick↔ms） | CMSIS `osXxxWait` 返回值、POSIX `ETIMEDOUT` 时点 | CMSIS Timer/Sem/Queue/Mutex；POSIX `time/`、`mutex/` |
| 阻塞语义（pend/resume 顺序） | wrapper 的公平性/唤醒顺序断言 | CMSIS Thread/Saturation；POSIX `pthread/` |
| 错误码映射（LOS_ 状态 → `osError*`/`errno`） | 参数校验用例 | CMSIS Sem/Mutex/Queue 参数用例；POSIX `pthread/` 错误用例 |
| 静态/动态池策略（`MEMBOX_STATIC`、`QUEUE_STATIC_ALLOCATION`） | MemPool/Queue 静态创建用例是否被编译 | CMSIS MemPool、QueueAttr |
| 调度副作用（创建即运行、优先级继承） | 初始化顺序断言 | CMSIS Kernel、Thread |

## 5. 覆盖核对手段（不改代码）

```bash
# 用例是否直接调用被测 API
grep -rn "LOS_MuxPend\|osMutexAcquire\|pthread_mutex_lock" testsuites/
# 守卫是否真的打开
grep -n "MEMBOX_STATIC\|QUEUE_STATIC_ALLOCATION\|KERNEL_TEST_FULL" config.h
# 套件是否被挂接（不是定义了却没调用）
grep -n "ItSuitePosixSample\|CmsisFuncTestSuite\|ItSuiteLosSem" testsuites/src/osTest.c
# 覆盖率（若开启）
grep -n "kernel_test_coverage\|no_test_coverage" testsuites/BUILD.gn
```

只认「挂接 + 门控打开 + 用例路径经过改动点」三件同时成立。缺任一件，`reused` 不成立。

## 6. planned（逐族）

- 每个 `reused` 族给 planned = 本次配置下该套件实际启用用例数，来源写 `baseline`（已冻结的套件计数）或 `case-count`。
- 守卫导致的数量差必须写清（如 MemPool 关闭 −9）。
- 不要把整棵 `testsuites/` 的用例总数当 planned；只算本适配点所在套件/组的。

## 7. 覆盖缺口 → `gap`

判 `gap` 的三种情形：

1. 树内没有任何用例调用改动点（包含间接调用都没有）。
2. 有用例但被门控永久关闭，且打开会链接失败/无实现（CMSIS2 空壳）。
3. 用例存在但断言只覆盖正常路径，改动的错误/边界/并发分支无人到。

`gap` 行必须写：缺哪个行为、现有最接近的用例是什么、补测代价（是否要新套件）、下游影响（该点不能宣称已覆盖）。

## 8. 常见误判

- 「目录有 `sem/` 就算覆盖」——`lmk`/`dynlink`/`uart` 都可能是关的。
- 「用例文件存在就算覆盖」——POSIX sem 文件在 unittest，且被 `LOS_KERNEL_TEST_FULL` 包住。
- 「CMSIS 单文件 98 条很多，肯定覆盖」——分组计数要按改动点对到组，MemPool 9 条默认整组不编译。
- 「`impl-only` 可以不验证」——它只是不新增用例，回归面照样要选。
