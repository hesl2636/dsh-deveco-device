---
name: "oh-conventions-review"
description: "OpenHarmony 工程的代码规范与门禁规则检视，输出结构化报告。"
review: true
---

# OpenHarmony 编码规范代码检视

对工程代码进行多维度规范检视，输出结构化报告。

## 检视模式

| 模式 | 触发 | 范围 |
|------|------|------|
| git diff 检视 | **默认** | `git diff HEAD` 变更行，行号对应新文件 |
| 全文件检视 | git diff 无结果或当前目录非 git 仓库时降级 | 指定文件/目录全部代码 |

**模式判定流程**（按顺序执行，命中即停）：

1. 先执行 `git rev-parse --is-inside-work-tree` 判断当前目录是否为 git 仓库。
   - **非 git 仓库** → 自动降级为「全文件检视」，报告"检视模式"栏注明「全文件（非 git 仓库）」。
2. 若为 git 仓库，执行 `git diff HEAD --stat`（或 `git diff --cached --stat` + `git diff --stat`）获取变更文件清单。
   - **变更清单为空**（无暂存、无工作区改动、HEAD 无差异）→ 自动降级为「全文件检视」，报告注明「全文件（git diff 无结果）」。
3. 否则进入「git diff 检视」：仅检视 `git diff HEAD` 的变更行（新增/修改），行号对应新文件版本；未改动代码不报告。

> 无论哪种模式，用户显式指定文件/目录时以用户输入为准；用户提及"改动/diff/PR/提交"时强制走 git diff 检视。

## 工作流程

### Step 1：确定检视范围并收集文件

**1.0 先按「检视模式」判定流程确定模式**（git diff 优先，无结果/非 git 仓库降级为全文件）。确定模式后按下述对应方式收集文件：

**git diff 模式**：执行 `git diff HEAD`（含 `--name-only` 取文件清单、`git diff HEAD -- <file>` 取每个文件的变更 hunk）。仅收集变更行所属文件，按 Step 2 扩展名规则匹配规则集；只检视 hunk 内的新增/修改行，未改动行不报告。

**全文件模式（降级或用户显式指定）**：递归遍历指定目录，按扩展名收集源文件，跳过 `.git`/`node_modules`。厂商 SDK（`device/soc/<vendor>/sdk/`）默认跳过；若在 git diff 变更中则检视并标注"厂商代码"。文件超 30 个时分批，每批 ≤30 个，合并报告。

### Step 2：读取规则

**2.1 按扩展名匹配规则文件**

| 扩展名 | 规则集 |
|--------|--------|
| `.c`/`.cpp`/`.cc`/`.cxx`/`.hpp`/`.h` | `gate-rules-cpp.md`, `OpenHarmony-c-coding-style-guide.md`, `OpenHarmony-cpp-coding-style-guide.md`, `OpenHarmony-c-cpp-secure-coding-guide.md`, `OpenHarmony-compile-rule.md`, `OpenHarmony-build-rule.md` |
| `.ts`/`.js`/`.ets`/`.d.ts` | `gate-rules-ts-family.md` + `ts-js-style.md` |
| `.java` | `gate-rules-java.md` + `java-secure-coding.md` |
| `.py` | `gate-rules-python.md` |
| `.cj` | `gate-rules-cangjie-xts.md` |
| `.hcs` | `hdf-coding.md` |
| `BUILD.gn`/`.gni`/`config.gni` | `OpenHarmony-compile-rule.md` + `OpenHarmony-build-rule.md` |
| `config.json`/`ohos.build`/`bundle.json` | `json-config.md` |
| `Test.json`/`build-profile.json5` | `gate-rules-cangjie-xts.md` |
| `.sh` | `OpenHarmony-build-rule.md`（变量引号、set -euo pipefail、命令注入） |

不在表中的类型跳过并标注"未覆盖"。

**2.2 全量读取规则内容 + 检查类别索引**

实际读取匹配到的规则文件**完整内容**（非仅列文件名），建立规则索引。规则文件长时可分批，但须覆盖全部规则。

同时读取 `references/check-categories.md`——从规则文件提取的 48 个检查类别索引，每类标注规则编号来源和检查要点。此表用于系统化找问题，**表格之外的规则也需关注**，以规则文件实际内容为准。

### Step 3：逐类检查

**3.1 按检查类别逐类比对（核心动作）**

对每个源文件，按 `check-categories.md` 的类别逐类检查：定位代码结构（如"循环安全"→找 for/while；"安全函数"→找 `_s` 调用）→ 套用该类检查要点。这是找问题的主路径，确保不因直觉盲区遗漏整类规则。

**3.2 六维度补充扫描**

用自身判断从 6 维度扫描规则未显式覆盖的问题，并为每条发现标注所属维度：

| 维度 | 关注点 |
|------|--------|
| 线程安全 | 竞态、死锁、共享变量无同步、线程不安全函数 |
| 安全性 | 硬编码密码、注入、内存安全、敏感信息泄露、日志打印 PII |
| 功能正确性 | 边界条件、错误处理、null 检查、类型转换、返回值检查 |
| 性能 | O(n²) 算法、内存泄漏、资源未释放 |
| 可维护性 | 函数过长、耦合、重复代码、命名不规范 |
| 业务逻辑 | 上下文逻辑矛盾、状态机错误 |

**3.3 每条发现：规则引用 + 深度分析**

- **规则引用**：引用规则完整编号（如 `R042 / G.STD.17-CPP`）和 CWE（如有）；规则文件无覆盖时才写"AI 判断（规则库未覆盖：原因）"
- **深度分析**：根因（为何产生）+ 影响（最严重后果 + 调用链）+ 修复原理（为何这样修），每项至少一句

### Step 4：定级出报告

每条发现标注 6 维度之一 + 4 级严重度，门禁规则优先于社区规范。按下方报告格式生成，保存到 `<检视目录>/review-report.md`。

## 4 级严重度

| 级别 | 标识 | 处置 |
|------|------|------|
| 致命 | ⚪ 致命 | 必须修复，否则不允许合入 |
| 严重 | 🔴 严重 | 必须修复 |
| 一般 | 🟡 一般 | 建议修复 |
| 提示 | 🟢 提示 | 可选，不阻断 |

优先级：致命 > 严重 > 一般 > 提示；同级内 安全 > 功能正确性 > 线程安全 > 性能 > 可维护性 > 业务逻辑。

## 报告格式

照下方范例输出（**范例内容如 panic/rk809 仅为格式示意，实际按检视到的代码填写**）。

**三段式分级要求**（兼顾深度与可用性）：
- **⚪致命 / 🔴严重**：逐条独立三段式（字段表 + 问题代码 + 修复建议 + 改动说明三要素），无论数量多少都不合并、不用表格摘要替代。
- **🟡一般 / 🟢提示**：同类问题（同一规则 / 同一根因）合并为一条三段式——「位置」字段列出所有 `file:line`，问题代码用代表片段，改动说明覆盖该类共性根因/影响/修复原理；不同类问题各自成条。

> **规模弹性**：🟡🟢数量大时优先按"同类合并"压缩条目，但合并后每条仍须保留三段式，**不得退化为纯位置列表或表格摘要**。⚪🔴不适用合并。

```markdown
# OpenHarmony 编码规范检视报告

检视范围：<目录>    检视模式：<全文件 / git diff（N 文件）>
统计：⚪ 致命 X / 🔴 严重 Y / 🟡 一般 Z / 🟢 提示 W / 合计 N

| 维度 | ⚪致命 | 🔴严重 | 🟡一般 | 🟢提示 | 小计 |
|------|--------|--------|--------|--------|------|
| 安全性 | 2 | 16 | 12 | 1 | 31 |
| ...（每维度一行） |

---

## 详细发现

### 1. [⚪ 致命] panic() 在 platform remove 回调中崩溃内核

| 字段 | 内容 |
|------|------|
| 位置 | `rk809_codec_linux_driver.c:59` |
| 维度 | 安全性 |
| 规则 | OpenHarmony-c-cpp-secure-coding-guide 禁止 panic；CWE-248 |
| 严重度 | ⚪ 致命 |

#### 问题代码
```c
static int rk817_platform_remove(struct platform_device *pdev)
{
    panic("%s not support now", __func__);  // ❌ 崩溃整个内核
}
```

#### 修复建议
```c
static int rk817_platform_remove(struct platform_device *pdev)
{
    AUDIO_DEVICE_LOG_INFO("rk817_platform_remove");
    return 0;  // ✅ 优雅返回
}
```

#### 改动说明
**根因**：用 panic() 占位未实现的清理逻辑。
**影响**：模块卸载时内核崩溃，调用链 module_exit → .remove → panic。
**修复原理**：remove 回调应释放资源而非崩溃系统。

（⚪🔴每条照此格式逐条展开；🟡🟢同类合并后照此格式，按严重度降序、同级按维度排序）

---

## 总结

### 修复优先级清单（致命 + 严重，按维度分组给出先修顺序）
1. `build_kernel.sh:180` — eval 命令注入
2. `rk809_codec_linux_driver.c:59` — panic 致内核崩溃
...

### 整体评价（2-3 句）
<代码整体质量、问题集中区域（按模块/来源）、建议优先修复方向>
```
