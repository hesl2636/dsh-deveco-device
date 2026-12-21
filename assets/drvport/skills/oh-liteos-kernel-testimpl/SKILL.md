---
name: oh-liteos-kernel-testimpl
description: 内核层迁移验证的实现环节（SK-38）。使用调用方清单，或根据内核迁移产物与源码差异生成 change-list.md，按需对 LOS_/CMSIS-RTOS2/POSIX 三族实现或复用 testsuites 用例、完成内核子树自构建与链接取证；整机和板测交调用方编排。不烧写、不改被测实现、不输出板测 PASS。
---

# 内核层迁移验证（SK-38）

## 用途与边界

本 skill 由 D21x `build` 或调用方的验证编排（例如 `test-migration-verify`）调度。D21x 的整机构建归
`d21x-image-build`，板端用例归 `d21x-case-run`，无需额外安装 `test-migration-verify`。

| 环节 | 承担者 |
|---|---|
| 系统/整机构建、编译错误循环 | 调用方的整机构建能力 |
| 烧写、串口采集、实板执行、PASS/FAIL 判定 | 调用方的烧写与用例执行能力 |
| 用例实现与注册、内核子树自构建、链接符号证据、用例清单 | 本 skill（SK-38） |

不做：

- 不烧录、不接串口、不解析 `--- Test End ---`。日志判据与逐步判定链只作为**下游约定**保留在 `references/downstream-verdict.md`，本 skill 不执行。
- 不做系统全量构建。自构建只覆盖内核子树与内核测试目标，用于证明「新增/修改的用例可编译、已入链、符号存在」。
- 不改被测实现。`kernel/`、`compat/cmsis/cmsis_liteos2.c`、`lib/posix/src/` 的产出代码不归本 skill；发现实现不符契约时记录并移交，不就地修。
- 不输出 PASS。模块结论在本环节恒为 `UNVERIFIED`；`PASS` 只能由编排侧带本轮实板证据给出。
- 不覆盖 XTS（`testsuites/unittest/xts/`，入口 `XtsTestSuite`）。XTS 归 OH 层验证，本 skill 只在 `intake.md` 标注它存在及门控条件，不选、不实现、不构建；下游若要求 XTS 证据，按「OH 层验证」移交，不当作本环节 gap。

### D21x cases 运行交接

由 hm2b `cases` 调用时，`unchanged` 层只复核无影响依据。有专项才读取同一镜像清单的 `kernel` 层及其 `case-list.md`、`results.json` 交接。按
[`handoff.md` 的执行建议](references/handoff.md#6-给下游的执行建议)核对 LOS/CMSIS/POSIX 入口、门控和注册名；
把冻结的板上命令与[框架判据](references/downstream-verdict.md)交给 `d21x-case-run` 和编排侧执行、判定。
不得以套件启动、过滤未命中或只有汇总而没有本用例证据作为通过。不重选、不写代码、不构建、不回填构建结果。

## 解决什么问题

内核层迁移的验证对象不是一个组件一套件，而是「一个模块功能 = LOS_ / CMSIS-RTOS2 / POSIX 三族接口 = 三处用例落点」。只按 LOS_ 套件判定，会漏掉 wrapper 语义变化；只按 CMSIS 单文件判定，会漏掉原生 API 行为；只按「有没有用例」判定，会把「套件是空壳」当成通过。

```
内核修改清单（调用方提供，或由前序产物和差异生成）
  ├─ 对照声明与行为契约，逐族判定接口状态
  │    内部改动 → 选现有用例当回归面，覆盖不到就是 gap
  │    对外变化 → 复用优先；不足则实现用例并完成该族注册
  ├─ 自构建内核子树 → 0 error → 链接符号（入口/套件/用例/被测 API）
  └─ 用例清单 + 补丁 + 构建证据 + results.json → 交 SK-24
```

## 硬约束

1. **先冻结面**：建单时记录 `change-id`、仓库/提交、基线与本次差异、有效配置、工具链版本、目标板、自构建命令；缺项具名记录，只阻塞依赖缺失信息的条目，其余范围可继续。
2. **逐族判定**：一个适配点按族展开为多行，`id` 不变，行内独立给出契约头、`api_status`、用例落点、门控。禁止用一份清单一个结论一刀切。
3. **只改用例侧**：允许改 `testsuites/`；改 `src/osTest.c`、`include/osTest.h`、`testsuites/BUILD.gn`、`testsuites/Kconfig` 以及产品 `debug.config`/`Kconfig` 视为**受控底座**，须有调用方授权并记入 `scope.md`。
4. **自构建边界**：只编内核子树与测试目标（命令见 `references/self-build.md`），不跑 `hb build` 全量、不打包镜像。
5. **无 PASS**：`impl_state` 与 `build_state` 是唯一可用结论；`gate_state` 只取 `READY`/`BLOCKED`；模块结论恒 `UNVERIFIED`。
6. **断言以族级契约头为准**：LOS_ 看 `kernel/include/`（或 `kernel/extended/<x>/` 公共头），CMSIS 看 `compat/cmsis/cmsis_os2.h`/`kal.h`，POSIX 看 `lib/posix/include/` 与标准头。不改契约头的实现改动不得按声明缺失写成 `impl-only`。
7. **受控收敛**：自构建失败最多 3 轮。每轮必须能指出上一轮的具体错误与新证据，否则停手升级。
8. **用例清单不可省**：交付必须含「已实现用例 list」+ 每个用例可追到契约条目；缺口用 `gap` 具名，不得用 `SKIP`、`out-of-scope` 掩盖。
9. **复刻真源**：门控、入口、计数以树内文件为准（`osTest.c`/`osTest.h`/`BUILD.gn`/`Kconfig`），不以本技能文档里的快照为准；快照与树不一致时以树为准并回写。

## 输入门禁

完整字段、族判定规则、`api_status` 口径与三族落点映射表见 `references/intake.md`。调用方可以给出内核修改清单；若未给出，不因清单缺失停止，先根据前序迁移产物和代码差异生成本 Skill 的 `change-list.md`：

1. 核对前序证据的 run、平台及源码树。在 D21x route N 上读取当前 run 的 `.drvport/evidence/x-kernel-core-port.json`、`x-kernel-native-ready.json` 与相关 `driver-port.json`，检查构建产物、变更记录和补丁。`kernel-port.json` 记录分析时的状态。其他平台按其任务书读取内核就绪证据。根据同一源码树的实际差异确认改动范围。无流水线证据时可从已确认的迁移范围及 diff 建单。
2. 记录 HEAD、基线、目标产品和有效配置，采集 `git diff --name-status <base>..HEAD -- <paths>`，补记本轮暂存、未暂存、未跟踪文件或外置补丁。对照公共头、实现、配置差异并追踪受影响的 wrapper；零源码改动时根据有效配置变化和迁移边界确定是否需要回归。排除无关改动。
3. 按 LOS/CMSIS/POSIX 族拆分候选项，追溯契约头、变更函数、前序证据来源和语义依据，按 [`change-list.md` 模板](templates/change-list.md) 落盘并作为后续选例输入。调用方清单也与前序记录和 diff 核对，保留证据冲突及待确认项。
4. 若基线、内核树、产品配置或工具链无法确认，保留已识别项并标 `blocked`，仅阻塞依赖缺失信息的条目。缺少契约时不得从实现体反推预期行为；无法确定迁移范围时标 `BLOCKED`，不把空清单当作覆盖结论。

在 D21x `build` 中，证据确认本层无受影响项时，只交 `change-list.md` 和 `unchanged`，不进入选例与自构建。

最小输入字段仍为：

| 字段 | 要求 |
|---|---|
| `change-id` | 与 SK-24 一致 |
| 仓库 / 提交 | 内核实现树路径 + `HEAD` + 基线提交 + `git diff` |
| 适配点清单 | 调用方提供，或按上述规则生成的 `change-list.md`；每点含模块、文件/函数、族、契约头、语义变化描述及来源 |
| 有效配置 | 产品 `debug.config`（非模板）及其生成的 `config.h` |
| 目标板 / 工具链 | `arm-none-eabi-*` 版本、目标三元组 |
| 授权范围 | 是否允许动受控底座；不允许时遇到即 `BLOCKED` |
| 现有用例基线 | 各套件注册数与入口，从实际测试源码和门控核对 |

探针（只读，比较基线与当前工作树中的已跟踪文件；未跟踪文件和外置补丁另审）：

```bash
python3 scripts/change_probe.py --repo <kernel-liteos-m> --change-id <id> \
  --path kernel --path compat/cmsis --path lib/posix \
  --base <基线提交> --out probe.json
```

## 执行流程

| 步 | 做什么 | 参考 |
|---|---|---|
| 0 | 冻结面 + 生成/核对变更清单；采集差异、三族套件注册数及入口 | `references/intake.md` |
| 1 | 判族与 `api_status`：逐适配点逐族定「接口没变 / 变了 / 新增」 | `references/intake.md` |
| 2 | 选例：内部改动走回归面，对外变化走复用/新增；同时算逐族 planned | `references/regression.md` |
| 3 | 实现与注册：LOS_ 四处注册、CMSIS 单文件注册、POSIX sample/unittest 两套注册 | `references/case-impl.md` |
| 4 | 自构建 + 门控/符号核对：0 error 且四类符号齐全；失败按环境/用例/实现三分 | `references/self-build.md` |
| 5 | 出交付：用例清单、补丁、构建证据、`results.json`，写交接说明 | `references/handoff.md` |
| 6 | 交付前自检（下方清单）+ 按实际注册和守卫核对注册数变化 | 本文件 |

## 结论语义

`impl_state`（逐适配点逐族）：`reused`（复用现有用例）｜`implemented`（新增用例）｜`extended`（扩展现有用例/套件）｜`gap`（应覆盖但树内无可用落点或实现缺失）｜`blocked`（前置缺失/未授权/环境不可用）。

`build_state`（整次交付）：`BUILD_OK`｜`BUILD_FAIL_ENV`（工具链/路径/磁盘）｜`BUILD_FAIL_CASE`（本 skill 产生的用例代码）｜`BUILD_FAIL_IMPL`（被测实现，移交）｜`NOT_RUN`。

`gate_state`：`READY` 当且仅当 0 error、符号齐全、用例清单覆盖全部非 `gap`/`blank` 适配点、证据齐全；否则 `BLOCKED` 并在 `results.json` 写明缺什么。

取最差：任一适配点 `blocked` → 该点 `blocked`；全部族 `reused` 才算 `reused`。`gap`/`blocked` 必须让下游**具名跳过**，不得计入已覆盖。

`gap` 与 `SKIP` 的区别：`gap` 是本技能发现的**能力缺口**（树内无落点、空壳套件、实现缺失），必须上报；`SKIP` 是范围裁剪，只能由用户改范围产生，本技能无权签发。

## 交付物

```
<out>/<change-id>/
  change-list.md          # 逐族展开的适配点表
  scope.md                # 冻结面、授权、planned 来源
  case-list.md            # 已实现用例 list（必交）
  results.json            # schema=kernel-testimpl/v1
  patches/case.patch      # 用例侧改动（含注册）
  build/build.log         # 自构建原始日志
  build/config.h          # 本次有效配置
  build/symbols.txt       # 入口/套件/用例/被测 API 符号清单
```

## 参考加载表

| 场景 | 加载 |
|---|---|
| 建表、判族、`api_status`、三族落点与门控 | `references/intake.md` |
| 内部改动的回归面选择、planned 计数、覆盖缺口 | `references/regression.md` |
| 写用例、三套注册链、命名与层/模块、守卫 | `references/case-impl.md` |
| 自构建命令、门控核对、失败三分、符号证据 | `references/self-build.md` |
| `results.json` 与用例清单格式、交 SK-24 的接口 | `references/handoff.md` |
| 下游日志判据与 12 步判定链（本技能不执行） | `references/downstream-verdict.md` |
| 模板 | `templates/change-list.md`、`scope.md`、`case-list.md`、`results.json`、`los_case.c.tpl`、`cmsis_case.c.tpl`、`posix_case.c.tpl`、`suite_entry.c.tpl` |

## 交付前自检

1. 每个适配点都有族、契约头、`api_status`、落点、门控；没有「一个组件一行」的合并行。
2. 每个 `reused` 用例能指到文件与函数名，且被门控真正启用（不是默认 0 的分支）。
3. 每个新增用例能追到契约条目；命名符合该族规则，注册点齐全，`BUILD.gn` 该改的改了、不该改的没动。
4. `case-list.md` 与 `results.json` 的用例可逐条对应；新注册用例数与实际注册增量对账，说明复用、扩展及守卫导致的差异。
5. `build.log` 尾部 0 error；`symbols.txt` 含入口、套件、每个新增用例、每个被测 API 符号。
6. 未改 `kernel/`、`lib/posix/src/`、`compat/cmsis/cmsis_liteos2.c`（`git diff --stat` 可证）。
7. `results.json` 无 `PASS`，模块 `UNVERIFIED`，`schema`、`test-id`、`module_id`、`scope_role` 字段与 SK-24 对齐。
8. 受控底座改动全部在 `scope.md` 里有授权行；`gap`/`blocked` 均已具名并说明下游影响。
