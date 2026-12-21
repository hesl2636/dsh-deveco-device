# 草稿对接（跨层）

> 调测会话的结案产物就是草稿；不再单独维护 report。

## 检索（先查已有案例）

- 命令：`bash cases/scripts/search.sh --sig "<现象/报错原文>" [--chip <chip>] [--phase runtime]`
- 匹配键：`signature`、`assert_id`、芯片 + 阶段 + 架构；
- 命中也要与现场证据匹配；未命中 → 松词 → chip/phase 限定 → 记录“未命中”。

## 1. 草稿是什么

- 位置：`.conductor/cases/<chip>/.drafts/<phase>/<timestamp>-<slug>.md`（与 `tools/conductor_dispatch.ts` 的落盘一致）
- 产生：`conductor_dispatch(action=captureCase)`（节点完成时）或 `/oh-feedback <路径>`（收尾）
- 生命周期：捕获 → 审阅 → `/oh-feedback` 晋升为 case/adaptation；**不晋升也保留，不删除**

## 2. 格式（现有 + 调测新增）

现有：

```
# [phase] <task> 修复经验 [coverage]
- 阶段 / System Level / 节点 / run_id / 捕获时间 / 覆盖场景 / skill-cover
## 症状
## 根因
## 修复（正确方案）
## 预防
```

调测新增字段：

| 字段 | 作用 |
|---|---|
| `signature` | **可 grep 的日志原文/正则**（不是散文），如 `mcause=0x4.*Load address misaligned` |
| `assert_id` | 断言 ID |
| `scene_excerpt` | 命中时的关键字段（PC/故障寄存器/断言 ID） |
| `probe` | 一条可执行命令（复现/验证） |
| `noise_patterns` | 本次排除的已知噪声 |
| `class` | 崩溃/流程未完成/完成后失联/结果不符 |
| `verified_on` | 验证芯片/版本 |

## 3. 何时产出

| 类 | 产出时机 |
|---|---|
| 崩溃 | 根因确认（门 1）后 |
| 流程未完成 | 阶段 + 嫌疑确认后 |
| 完成后失联 | 子型 + 卡点确认后 |
| 结果不符 | 计数/断言/配置根因后 |

**非平凡修复必须沉淀**（触及 config/linker/符号定义/多轮）；平凡修复不沉淀。

## 4. 草稿 → 案例的判据

- `signature` 能被 `search.sh --sig` 命中（自测）；
- 有 `verified_on`；
- 修复段可执行（文件 + 命令）；
- 预防段可 grep / 可检查。

不满足 → 留在 drafts，不回填。

## 5. 与其他文档的关系

- 每个类文件的“案例检索”和“沉淀”都指向本文件；
- 检索命令见本文件开头；类文件里只写“检索案例”这一步；
- 草稿字段与现场对齐：症状 = 现场摘要；根因 = file:line；修复 = 步骤；预防 = probe/规则。

## 6. 已知问题（来自 33 份草稿）

- 签名是散文 → `search.sh` 对口语 0 命中：必须补 `log_regex`；
- 验证段是 grep + “跑通”：必须给 `probe` 与 before/after；
- 备份目录存在重复草稿：晋升案前先去重；
- `coverage` 标记（covered / covered_wrong / not_covered）要如实。
