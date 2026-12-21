# 输入、建面与三族落点（intake）

## 1. 必填字段

| 字段 | 说明 | 来源 |
|---|---|---|
| `change-id` | 与 SK-24 的 `<OUT>/<change-id>` 一致 | 调用方 |
| `repo` / `head` / `base` | 内核实现树路径、当前提交、基线提交 | `git rev-parse` |
| `diff_files` | 本次源码与配置差异 | 基线 diff + 本轮工作树/补丁 |
| `points[]` | 每个适配点：`id`、模块、文件/函数、族、契约头、语义变化与来源 | 调用方清单，或迁移产物和差异生成的 `change-list.md`；均需树内核对 |
| `config` | 产品 `debug.config` 原件 + 生成后的 `config.h` | 产品仓库 |
| `board` / `toolchain` | 目标板、`arm-none-eabi-gcc --version`、目标三元组 | 环境 |
| `auth` | 是否允许改受控底座（`osTest.c`/`osTest.h`/`testsuites/BUILD.gn`/`Kconfig`/产品 config/Kconfig） | 调用方书面确认 |
| `baseline` | 三族套件注册数与入口 | 测试源码、注册及有效门控 |

`config.h` 必须来自真实构建目录，不接受模板推演；`LOS_KERNEL_TEST`、`LOSCFG_TEST_ICUNIT_*`、`LOSCFG_KAL_CMSIS`、`LOSCFG_POSIX_API` 等门控以它为准。

## 2. 族判定

| 族 | 实现位置 | 契约头 | 用例落点根 |
|---|---|---|---|
| `los` | `kernel/base/`、`kernel/extended/<x>/`、`kernel/include/` | `kernel/include/`（extended 模块用其公共头） | `testsuites/sample/kernel/` |
| `cmsis` | `compat/cmsis/cmsis_liteos2.c` | `compat/cmsis/cmsis_os2.h`、`kal.h`、`cmsis_os.h`、`hos_cmsis_adp.h` | `testsuites/sample/cmsis/` |
| `posix` | `lib/posix/src/` | `lib/posix/include/` + 标准头（`pthread.h`、`semaphore.h`、`mqueue.h`、`signal.h`、`unistd.h`） | `testsuites/sample/posix/`、`testsuites/unittest/posix/` |

判定规则：

1. 改动落在哪族实现目录，就先判该族；`git diff --stat` 逐文件过，不按目录名猜。
2. **wrapper 语义面**：CMSIS/POSIX 都是 LOS_ 的封装。改动 `kernel/base/` 的语义（阻塞语义、超时单位、错误码、调度副作用、静态/动态内存策略）时，即使 CMSIS/POSIX 文件一行没动，也必须把对应 wrapper 族展开成行判 `impl-only`。反之只改 `cmsis_liteos2.c` 不动契约头，只展开 CMSIS 行。
3. 一个适配点出现在多族 → 多行，`id` 不变，行内各自结论。
4. 族不确定（如公共头被多族共用）→ 全部相关族都列，标 `族=shared` 但结论分开给。

## 3. `api_status`（逐族，不逐组件）

| 状态 | 判定 | 后续 |
|---|---|---|
| `unchanged` | 本族契约头无声明变化，实现无行为变化 | 不写用例；如需回归走现有套件 |
| `impl-only` | 本族契约头无声明变化，实现有行为变化 | 不新增用例；选现有用例作回归面（`references/regression.md`） |
| `changed-api` | 契约头声明签名/返回码/语义/宏/枚举取值变化 | 扩展现有用例或补新用例 |
| `new-api` | 契约头新增函数/宏/类型 | 新增用例 |

判契约头用声明级 diff，不整文件 diff：

```bash
git diff <base>..HEAD -- <contract-header> | grep -E '^[-+][^-+]'
```

注意两处常见误判：

- 契约头是**公共聚合头**时，其他族的声明也在这里（如 `kernel/include/los_*` 被 wrapper 包含），只取本族函数段。
- `impl-only` 不等于「不用验证」：它是回归面选择，不是跳过理由。

## 4. 三族落点

### 4.1 LOS_ 原生（`testsuites/sample/kernel/`，25 个组件目录）

| 组件 | 目录 | 入口 | 门控（以 `src/osTest.c`、`include/osTest.h` 为准） |
|---|---|---|---|
| atomic | `atomic/` | `ItSuiteLosAtomic` | `LOS_KERNEL_ATOMIC_TEST` |
| cache | `cache/` | `ItSuiteLosCache` | `LOS_KERNEL_CACHE_TEST` |
| cpup | `cpup/` | `ItSuiteLosCpup` | `LOS_KERNEL_CPUP_TEST` |
| dynlink | `dynlink/` | `ItSuiteLosDynlink` | `LOS_KERNEL_DYNLINK_TEST`（默认 0） |
| dynload | `dynload/` | `ItSuiteLosDynload` | `LOS_KERNEL_DYNLOAD_TEST` |
| event | `event/` | `ItSuiteLosEvent` | `LOS_KERNEL_EVENT_TEST` |
| exc | `exc/` | `ItSuiteLosExc` | `LOSCFG_SHELL_EXCINFO_DUMP \|\| LOSCFG_BACKTRACE_TYPE != 0` |
| hpl | `hpl/` | `ItSuiteLosHpl` | `LOS_KERNEL_HPL_TEST` |
| hwi | `hwi/` | `ItSuiteLosHwi` | `LOS_KERNEL_HWI_TEST` |
| lmk | `lmk/` | `ItSuiteLosLmk` | `LOS_KERNEL_LMK_TEST`（默认 0） |
| lms | `lms/` | `ItSuiteLosLms` | `LOS_KERNEL_LMS_TEST` |
| mem | `mem/` | `ItSuiteLosMem` | `LOS_KERNEL_MEM_TEST` |
| misc | `misc/` | `ItSuiteLosMisc` | `LOS_KERNEL_MISC_TEST` |
| mux | `mux/` | `ItSuiteLosMux` | `LOS_KERNEL_MUX_TEST` |
| power | `power/` | `ItSuiteLosPower` | `LOS_KERNEL_POWER_TEST` |
| queue | `queue/` | `ItSuiteLosQueue` | `LOS_KERNEL_QUEUE_TEST` |
| rwsem | `rwsem/` | `ItSuiteLosRwsem` | `LOS_KERNEL_RWSEM_TEST` |
| sem | `sem/` | `ItSuiteLosSem` | `LOS_KERNEL_SEM_TEST` |
| shell | `shell/` | `ItSuiteLosShell` | `LOSCFG_SHELL` |
| signal | `signal/` | `ItSuiteLosSignal` | `LOS_KERNEL_SIGNAL_TEST` |
| swtmr | `swtmr/` | `ItSuiteLosSwtmr` | `LOS_KERNEL_SWTMR_TEST` |
| task | `task/` | `ItSuiteLosTask` | `LOS_KERNEL_TASK_TEST` |
| tcb_verify | `tcb_verify/` | `ItSuiteLosTcbVerify` | `LOS_KERNEL_TCB_VERIFY_TEST`（默认 1） |
| trace | `trace/` | `ItSuiteLosTrace` | `LOS_KERNEL_TRACE_TEST` |
| uart | `uart/` | `ItSuiteLosUart` | `LOSCFG_TEST_UART_DRV`，**调用点嵌在 `LOS_KERNEL_ATOMIC_TEST` 分支内** |

层/模块：`TEST_KERNEL` + `TEST_FN_KERNEL_<COMP>`；命名 `ItLos<Comp>NNN`（功能段 `001..`，压力段 `301..`）；`sem` 现状为功能 `001..045`、压力 `301..306`。

### 4.2 CMSIS-RTOS2（单文件）

- 文件：`testsuites/sample/cmsis/cmsis_func_test.c`（3201 行，注册全在末尾 `CmsisFuncTestSuite()`）。
- 入口：`CmsisFuncTestSuite()`；挂接：`osTest.c` 中 `LOS_CMSIS_TEST && LOSCFG_TEST_ICUNIT_CMSIS`。
- 门控：`LOS_CMSIS_TEST` 由 `LOSCFG_KAL_CMSIS` 定义（`osTest.h`）。
- 层/模块：`TEST_COMPAT` + `TEST_FN_COMPAT_CMSIS`；命名 `ItLosTestCmsis<Group>NNN`。
- 注册数：行首 `TEST_ADD_CASE` 共 **98** 条（全文件 99 处，第 1436 行是注释）。分组计数：

| 组 | 数 | 组 | 数 |
|---|---|---|---|
| Thread | 15 | Queue | 5 |
| Kernel | 12 | QueueLimit | 2 |
| MemPool | 9 | Isr | 2 |
| 裸 Cmsis（001–007） | 7 | MutexGetName | 1 |
| Timer | 7 | QueueAttr | 1 |
| EventFlags | 7 | Delay | 1 |
| Saturation | 6 | LowFreq | 1 |
| Mutex | 6 | Ext | 5 |
| Sem | 6 | ThreadFlags | 5 |

- 编译期守卫（影响 planned）：

| 用例 | 守卫 |
|---|---|
| `ItLosTestCmsis006` | `LOSCFG_QUEUE_STATIC_ALLOCATION == 1` |
| `ItLosTestCmsisMemPool001–009` | `LOSCFG_KERNEL_MEMBOX_STATIC == 1`（membox dyn 下 `osMemoryPool*` 无实现，整组隔离） |
| `ItLosTestCmsisKernel010` 附近 1 条 | `#ifndef LOSCFG_TEST_TICK_PHASE_LAG` |
| `ItLosTestCmsisKernel*` 1 条 | `CMSIS_BUG_01_KERNELINIT_GUARD == 1` |
| `ItLosTestCmsisDelay*` 1 条 | `#ifndef LOSCFG_TEST_TICK_PHASE_LAG` |

### 4.3 POSIX（两处落点，框架不同）

A. `testsuites/sample/posix/`（`TEST_ADD_CASE` 风格）

| 子套件 | 目录 | 入口 | 典型守卫 |
|---|---|---|---|
| pthread | `pthread/` | `ItSuitePosixPthread`（串调 001–019） | — |
| mutex | `mutex/` | `ItSuitePosixMutex` | — |
| rwlock | `rwlock/` | `ItSuitePosixRwlock` | — |
| mqueue | `mqueue/` | `ItSuitePosixMqueue` | — |
| time | `time/` | `ItSuitePosixTime` | — |
| io | `io/` | `ItSuitePosixIo`（串调 `ItPosixPipe001..017`） | `LOSCFG_POSIX_PIPE_API` |
| signal | `signal/` | `ItSuitePosixSignal` | `LOSCFG_POSIX_SIGNAL_API`、`LOSCFG_ARCH_FPU_DISABLE` |

总入口 `ItSuitePosixSample()`（`posix_sample_entry.c`），挂接门控 `LOS_POSIX_TEST && LOSCFG_TEST_ICUNIT_POSIX`。单例层/模块为 **`TEST_LIB` + `TEST_FN_COMPAT_POSIX`**（不是 `TEST_COMPAT`）；命名 `ItPosix<Mod>NNN`。

B. `testsuites/unittest/posix/`（`LITE_TEST_CASE` 框架）

- 入口 `ItSuitePosixUnittest()`，挂接门控 `LOSCFG_TEST_UNI_POSIX`（`osTest.c`）。
- `src/posix_test.h` 把 `LITE_TEST_CASE` 变成 `static int function(void)`，再用 `ADD_TEST_CASE(func)` → `TEST_ADD_CASE("ItLos<func>", …, POSIX_CASE_LAYER, POSIX_CASE_MODULE, POSIX_CASE_LEVEL, TEST_FUNCTION)` 注册。层/模块默认 `TEST_LIB` / `TEST_FN_LIB_MISC`，可在 `BUILD.gn` 的 `defines` 覆盖；另有 `ADD_TEST_CASE_M(func, module)` 逐用例指模块。
- 信号量、时间功能用例**只在这里**：`PosixSemaphoreFuncTest()`、`PosixTimeFuncTest()` 在 `posix_test.c` 被 `#if (LOS_KERNEL_TEST_FULL == 1)` 包住 → 需 `LOS_POSIX_TEST` + `LOSCFG_TEST_UNI_POSIX` + `LOS_KERNEL_TEST_FULL` 三者同时满足。

### 4.4 已知缺口（树内事实，直接决定 `gap`）

1. CMSIS2 分模块套件是空壳：`osTest.c:284-306` 在 `CMSIS_OS_VER == 2` 下调 `ItSuite_Cmsis_Los_{Task,Event,Swtmr,Sem,Mux,Hwi,Msg}()`，全树无定义；`osTest.h:211-217` 默认全 0 掩盖问题。把开关打开是**链接失败**，不是用例失败 → 标 `gap`，不得标 `SKIP(out-of-scope)`。
2. `sample/posix/` 无 `sem/` 目录：POSIX 信号量用例只能落 B 处，且受 `LOS_KERNEL_TEST_FULL` 约束。
3. `LOS_` 侧 `lmk`、`dynlink` 默认 0；`uart` 依赖 `LOSCFG_TEST_UART_DRV` 且嵌在 atomic 分支。选例时必须看实际 config，不看目录存在。

## 5. 门控真值（`include/osTest.h`）

| 宏 | 条件 |
|---|---|
| `LOS_CMSIS_TEST` | `LOSCFG_KAL_CMSIS` |
| `LOS_POSIX_TEST` | `LOSCFG_POSIX_API && !__aarch64__`（AArch64 因 `-Werror` 指针转换被排除） |
| `LOS_XTS_TEST` | `LOSCFG_POSIX_API && !__aarch64__` |

XTS（`testsuites/unittest/xts/`，入口 `XtsTestSuite`，挂接 `osTest.c:358`，构建 `BUILD.gn:184-187`，Kconfig `TEST_UNI_XTS` 默认 y）**明确不在本 skill 范围**：归 OH 层验证。参与判定时只记录「存在、门控如此」，不选例、不实现、不列入 planned、不计 gap；下游索要 XTS 证据时按 OH 层移交。
| `LOS_CMSIS2_*_TEST` | 全 0（空壳，见上） |

运行期过滤：`src/icunit_filter.c` 支持 `[Filter]/[Skip]/[Resume]` 三段命令；未命中的用例既不执行也不计 success（`src/iCunit.c:110-125`）。交接给下游时，过滤名单优先用**运行期 filter 名**（用例名字符串），编译期守卫另列配置项。

## 6. planned 计数

```
planned(point, family) = 该族内、本次配置下被门控与守卫真正启用的已注册用例数
```

- 来源必须写：`baseline`（已冻结的套件计数）｜`case-count`（用例文件计数）｜`symbol-count`（契约头声明数）。
- 守卫展开要逐条说明差值，例如「98 − 8（MemPool 守卫关闭）= 90」。
- 不同来源差值 >0 必须解释，不能取最大值了事。
- CMSIS2 空壳组不计入 planned，记 `gap`。

## 7. 归属检查

```bash
# 实现是否在本树
grep -rn "LOS_MuxPend" kernel/base/ipc/los_mux.c
grep -n "osSemaphoreAcquire" compat/cmsis/cmsis_liteos2.c
grep -rn "sem_timedwait" lib/posix/src/
# 契约头声明
grep -rn "LOS_MuxPend" kernel/include/
# 族落点
grep -n "ItLosTestCmsisSem" testsuites/sample/cmsis/cmsis_func_test.c
grep -rn "ItPosixPipe" testsuites/sample/posix/io/*.c | tail -3
```

实现不在树内（预编译库/未迁移）→ `impl_state=gap` 或 `blocked`，不许写「用例已加但无法链接」当通过。

## 8. 探针输出

`change_probe.py` 给出改动文件、公共头新增行中的候选声明及待确认项，用于 step 0 建单。删除的声明、实现/配置差异和三族套件注册数需另核；探针不判定 API 状态或测试覆盖。
