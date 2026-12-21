# 交付与对接 SK-24（handoff）

## 1. 交付对象

SK-24 在 step 8 绑定本技能，接收物：

- `case-list.md`：**已实现用例清单**（必交，用户口径）
- `patches/case.patch`：用例侧改动（含注册）
- `build/`：自构建证据 3 件（`build.log`、`config.h`、`symbols.txt`）
- `results.json`：`schema=kernel-testimpl/v1`
- `change-list.md` / `scope.md`：逐族适配点表与冻结面

本阶段不产出实板结果；`results.json` 里不出现 `PASS`，模块一律 `UNVERIFIED`。

## 2. 字段对齐（与 `test-migration-results/v1` 可映射）

| 本 skill 字段 | 下游字段 | 说明 |
|---|---|---|
| `points[].id` | `module_id` | 适配点稳定 ID，跨 run 不变 |
| `points[].cases[].name` | `test_id` | 用例注册名（即运行期 filter 名） |
| `points[].scope_role` | `scope_role` | `selected` / `prerequisite`，与 SK-24 范围一致 |
| `points[].cases[].result` | `result` | 固定 `UNVERIFIED`（本阶段唯一合法值） |
| `points[].coverage_state` | `coverage_state` | `mapped` / `coverage-gap` |
| `gate_state` | `gate_state` | `READY` / `BLOCKED` |
| `build_state` | — | 本 skill 扩展字段，供下游判断构建前提 |

禁止：`result=PASS/FAIL/TIMEOUT/SKIP` 出现在本技能产物里。`gap` 用 `coverage_state=coverage-gap` + `impl_state=gap` 表达，不用 `SKIP`。

## 3. `results.json`

```json
{
  "schema": "kernel-testimpl/v1",
  "skill": { "name": "oh-liteos-kernel-testimpl", "id": "SK-38" },
  "change_id": "CHG-0001",
  "frozen": {
    "repo": "/path/kernel_liteos_m",
    "head": "74db6250",
    "base": "d02ccb8d",
    "config": "vendor/<product>/kernel_configs/debug.config",
    "board": "D211DB-DEMO-V3-0",
    "toolchain": "arm-none-eabi-gcc 10.3.1",
    "self_build_cmd": "hb build -T //kernel/liteos_m/testsuites:test_init"
  },
  "gate_state": "READY",
  "build_state": "BUILD_OK",
  "build_evidence": {
    "log": "build/build.log",
    "config_h": "build/config.h",
    "symbols": "build/symbols.txt",
    "patch": "patches/case.patch",
    "case_list": "case-list.md"
  },
  "points": [
    {
      "id": "sem",
      "component": "sem",
      "family": "los",
      "contract_header": "kernel/include/los_sem.h",
      "api_status": "new-api",
      "impl_state": "implemented",
      "entry": "ItSuiteLosSem",
      "gating": ["LOS_KERNEL_SEM_TEST"],
      "planned": 46,
      "planned_source": "case-count",
      "coverage_state": "mapped",
      "scope_role": "selected",
      "cases": [
        { "name": "ItLosSem046", "type": "new", "file": "testsuites/sample/kernel/sem/It_los_sem_046.c", "result": "UNVERIFIED" }
      ]
    },
    {
      "id": "sem",
      "component": "sem",
      "family": "cmsis",
      "contract_header": "compat/cmsis/cmsis_os2.h",
      "api_status": "impl-only",
      "impl_state": "reused",
      "entry": "CmsisFuncTestSuite",
      "gating": ["LOS_CMSIS_TEST", "LOSCFG_TEST_ICUNIT_CMSIS"],
      "planned": 6,
      "planned_source": "baseline",
      "coverage_state": "mapped",
      "scope_role": "prerequisite",
      "cases": [
        { "name": "ItLosTestCmsisSem001", "type": "reused", "file": "testsuites/sample/cmsis/cmsis_func_test.c", "result": "UNVERIFIED" }
      ]
    },
    {
      "id": "cmsis-suite-module",
      "component": "cmsis",
      "family": "cmsis",
      "contract_header": "compat/cmsis/cmsis_os2.h",
      "api_status": "unchanged",
      "impl_state": "gap",
      "entry": "ItSuite_Cmsis_Los_Sem",
      "gating": ["LOS_CMSIS2_SEM_TEST"],
      "planned": 0,
      "planned_source": "baseline",
      "coverage_state": "coverage-gap",
      "scope_role": "selected",
      "gap_reason": "osTest.c 调 7 个 ItSuite_Cmsis_Los_* 但全树无定义；打开开关为链接失败",
      "cases": []
    }
  ],
  "out_of_scope": [
    { "area": "xts", "path": "testsuites/unittest/xts/", "reason": "XTS 归 OH 层验证" }
  ],
  "handoff": {
    "run_hint": "按 test_id 逐条执行；先确认 config.h 门控与 cases[].gating 一致",
    "filter_note": "运行期过滤用 icunit_filter 的 [Filter]/[Skip]/[Resume]，名字取 cases[].name"
  }
}
```

`out_of_scope` 固定列 XTS（OH 层验证），不参与 planned、不计 gap；下游据此知道 XTS 不是遗漏。

`planned` 与 `cases.length` 允许不等（planned 是套件总量，cases 是本次相关用例）；不等时在 `planned_note` 里说明。

## 4. `case-list.md`

```markdown
| # | test_id | 族 | 模块/适配点 | 类型 | 文件 | 入口 | 门控 | 契约条目 | 状态 |
|---|---|---|---|---|---|---|---|---|---|
| 1 | ItLosSem046 | los | sem | new | sample/kernel/sem/It_los_sem_046.c | ItSuiteLosSem | LOS_KERNEL_SEM_TEST | los_sem.h:LOS_SemPend 超时 | implemented |
| 2 | ItLosTestCmsisSem001 | cmsis | sem | reused | sample/cmsis/cmsis_func_test.c | CmsisFuncTestSuite | LOS_CMSIS_TEST | cmsis_os2.h:osSemaphoreAcquire | reused |
```

规则：

- `类型` 取 `new` / `reused` / `extended`；与 `results.json` 的 `cases[].type` 一致。
- `门控` 写编译期宏；若为 0 → 状态 `gated-off`，并从 planned 扣除。
- `契约条目` 写「文件:符号」或「文件:行为」，不写「见需求」。
- 缺口不占行，放文末 `## gap` 段，逐条写缺什么、为什么、下游影响。

## 5. `gate_state=READY` 检查单

1. 6 件证据齐全，路径可解析。
2. `build.log` 退出码 0、无 `error:`。
3. `symbols.txt` 四类符号齐全（入口/注册名/用例函数/被测 API）。
4. 每个非 `gap` 适配点都有 `cases` 或明确 `reused` 依据。
5. 受控底座改动有授权记录。
6. 无 `PASS`，无 `SKIP`，`gap` 全部具名。

任一不满足 → `BLOCKED`，`results.json` 的 `blockers[]` 写「缺什么、谁能补」。

## 6. 给下游的执行建议

- 先核 `config.h` 与 `cases[].gating`；门控不符就重编，不要在运行期猜。
- 执行入口：LOS `ItSuiteLos<Comp>`、CMSIS `CmsisFuncTestSuite`、POSIX `ItSuitePosixSample` / `ItSuitePosixUnittest`（后者还需 `LOS_KERNEL_TEST_FULL`）。
- 过滤名单用 `cases[].name`（注册名字符串）；过滤器未命中会静默不执行，需在日志里确认 `icc` 统计的用例数与预期相符。
- 实板判据与 12 步链见 `references/downstream-verdict.md`，由 SK-24 侧执行。
