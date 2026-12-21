# 自审检查清单

> task-design-planner 步骤 7（自审）的详细检查项。

## 1. 占位符扫描

检查所有 4 个文档中是否还有未实例化的占位符：

```
grep -rn '<[a-z_]*>' spec.md design.md tasks.md plan.md
```

- `<xxx>` 格式的占位符 → 必须替换为具体值
- `{{xxx}}` 格式的模板变量 → 必须替换
- 例外：`<文件路径>` 等在 plan.md 中的通用占位 → 已实例化的不算

**修复**：找到对应参数值（从平台文档/TaskContext/用户确认）填入。

## 2. 内部一致性

检查 4 个文档之间是否矛盾：

| 检查项 | 方法 |
|--------|------|
| spec.md 参数 vs design.md 决策 | spec 中的参数值是否与 design 中选定的方案一致 |
| design.md 决策 vs tasks.md 步骤 | tasks 的步骤是否按 design 的决策执行 |
| tasks.md 步骤 vs plan.md 文件 | plan 中每个文件的修改是否对应 tasks 中的步骤 |
| plan.md 关键符号 vs skill 文档约束 | plan 中定义的符号是否满足 skill 的约束 |

**修复**：以 skill 文档约束为权威，修正设计方案使其一致。

## 3. 完整性检查

| 检查项 | 要求 |
|--------|------|
| spec.md 文件清单完整？ | skill 文档中列出的所有文件都在 plan.md 中出现 |
| spec.md 约束全覆盖？ | skill 文档中的所有约束都在 spec.md 中体现 |
| spec.md 陷阱全覆盖？ | skill 文档中的所有陷阱都在 spec.md 中体现 |
| design.md 所有决策点都处理？ | 步骤 2 识别的每个决策点都有对应的决策记录 |
| tasks.md 步骤覆盖 plan.md 所有文件？ | plan 中每个文件的操作在 tasks 中有对应步骤 |

**修复**：遗漏的补充，标注"需人工确认"的明确标注。

## 4. 可行性检查

| 检查项 | 方法 |
|--------|------|
| 每个 steps 有 skill 依据？ | tasks.md 每步回溯到 skill 文档的对应段落 |
| plan.md 文件路径在白名单内？ | 对照 rules/common-rules.md |
| 关键符号命名与 skill 一致？ | 如 _estack, __heap_start 等符号名 |

**修复**：无依据的标注"需人工确认"，路径越界改为合规路径，符号名对齐 skill 文档。

## 自审结果

自审发现的问题 **inline 修正**，不另起一轮。修正后在文档末尾标注：

```
> 自审完成：N 处修正（占位符 X / 一致性 Y / 完整性 Z / 可行性 W）
```
