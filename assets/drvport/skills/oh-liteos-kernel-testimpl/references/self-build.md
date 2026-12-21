# 自构建与链接证据（self-build）

## 1. 边界

| 做 | 不做 |
|---|---|
| 编译内核测试目标（`testsuites` 目标及它依赖的内核库） | `hb build` 全量产品构建、镜像打包 |
| 核对 `config.h` 门控与用例守卫一致 | 生成/修改产品 `debug.config`（除非有授权，且只记入 `scope.md`） |
| 采集目标文件/静态库符号 | 烧写、连串口、解析运行日志、判 PASS/FAIL |

系统构建与实板执行由 SK-24 调度（SK-21/22/20），本文件只保证「用例能编进目标、符号存在」。

## 2. 自构建命令

优先级：

1. 调用方给的自构建命令（写进 `scope.md`，原样执行）。
2. OpenHarmony 目标级构建：`hb build -T //kernel/liteos_m/testsuites:test_init`（只编该目标；不同产品根路径可能不同，用 `hb build -T` 前先 `hb build -h` 确认目标语法）。
3. 纯内核树：若树内有独立 `Makefile`/`CMakeLists.txt` 且支持只编测试目标，用其测试 target；否则 `BUILD_FAIL_ENV`，请调用方提供命令，**不要**自己拼一条能编过但不等价的命令。

记录：完整命令行、工作目录、工具链版本、开始/结束时间、退出码、尾部 50 行日志。

## 3. 门控核对（编译前）

```bash
grep -nE "LOS_KERNEL_TEST|LOS_KERNEL_TEST_FULL|LOSCFG_TEST_ICUNIT|LOSCFG_KAL_CMSIS|LOSCFG_POSIX_API|LOSCFG_KERNEL_MEMBOX_STATIC|LOSCFG_QUEUE_STATIC_ALLOCATION" build/config.h
```

要求：

- 目标套件挂接门控为 1（如 CMSIS 需 `LOSCFG_KAL_CMSIS` + `LOSCFG_TEST_ICUNIT_CMSIS`）。
- 用例守卫宏与 `config.h` 实际值一致；守卫为 0 的用例不会编进去，`case-list.md` 标 `gated-off`，并从 planned 里扣。
- `LOS_KERNEL_TEST_FULL` 为 0 时，unittest 的 sem/time 用例不可用，必须 `gap` 或请调用方开配置（需授权）。

## 4. 通过判定

- 退出码 0 且日志无 `error:`；`-Werror` 下 warning 视为失败。
- 目标产物存在（`.a`/`.o`/`.elf`，按构建系统实际输出）。
- 新增文件确实被编：日志里出现该文件路径，或产物时间戳晚于修改时间。

失败归因（三分法，与 SK-24 step 9 一致）：

| 归类 | 判据 | 处置 |
|---|---|---|
| `BUILD_FAIL_ENV` | 工具链缺失/版本不符、路径、磁盘、权限 | 停手，`blocked`，不移交代码问题 |
| `BUILD_FAIL_CASE` | 错误落在 `testsuites/` 本次新增/修改文件；未定义符号来自用例；头文件包含错 | 本 skill 修（≤3 轮） |
| `BUILD_FAIL_IMPL` | 错误落在 `kernel/`、`compat/cmsis/cmsis_liteos2.c`、`lib/posix/src/`；或契约头缺声明 | 不改实现，原样记录并移交 |

区分技巧：先看第一条 `error:` 的文件路径；再看缺的符号是「用例函数」还是「被测 API」。缺被测 API = 实现没编进来或没实现 → `IMPL` 或 `gap`。

## 5. 链接/符号证据

```bash
# 目标文件与静态库
find <build-out> -name '*cmsis_func_test*.o' -o -name 'libtest_*.a' -o -name 'libtest_init*'
# 符号：入口、套件、新增用例、被测 API
nm -A <artifact> | grep -E "CmsisFuncTestSuite|ItSuiteLosSem|ItLosTestCmsisSem007|osSemaphoreAcquire"
# 注册字符串（TEST_ADD_CASE 的名字是字符串字面量）
strings <artifact> | grep -E "^ItLosTestCmsisSem007$|^ItPosixPipe018$|^ItLosSem046$"
```

四类都要齐：

1. 套件入口（`ItSuiteLos<C>` / `CmsisFuncTestSuite` / `ItSuitePosixSample` / `ItSuitePosixUnittest`）。
2. 用例注册名（字符串，证明 `TEST_ADD_CASE` 真的编进去了）。
3. 用例函数符号（`T` 或 `t`，取决于 static）。
4. 被测 API 符号（证明实现也在同一链接面）。

缺符号的原因表：

| 缺失 | 原因 | 处理 |
|---|---|---|
| 入口 | 目标没被编/没进 deps | 查 `BUILD.gn`/`hb -T` 目标名 |
| 注册名 | 守卫为 0、文件没进 `sources`、或注册函数没被套件调用 | 逐项查注册链 |
| 被测 API | 实现未编译、配置未开、或根本没实现 | `gap`/`BUILD_FAIL_IMPL` |

## 6. 证据清单（6 件，全部落盘）

1. `build/build.log`（含命令、版本、退出码、尾部摘要）
2. `build/config.h`（本次有效配置，注明来源与生成方式）
3. `build/symbols.txt`（四类符号 + 采集命令）
4. `patches/case.patch`（`git diff` 用例侧改动）
5. `case-list.md`（已实现用例清单）
6. `results.json`（`schema=kernel-testimpl/v1`）

`gate_state=READY` 需要 6 件齐全、0 error、符号齐、清单覆盖全部非 `gap` 适配点。

## 7. 明确不做

烧录（SK-16/SK-20 系）、串口采集、`--- Test End ---` 判定、崩溃/泄漏计数、`[Filter] not found` 处理，全部属下游。相关判据约定见 `references/downstream-verdict.md`，本 skill 只保证「用例已实现、已入链、可被点名执行」。
