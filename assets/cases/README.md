# cases/ 目录说明

> 按芯片组织的适配知识库。每个芯片目录自包含：`platforms/<chip>.md`、`adaptation/`、`configs/`、`issues/`。顶层另设 `_generic/`（跨芯片规范）与 `scripts/`（生成/检索工具）。
> 结构规范与收录门槛详见 [templates/README.md](templates/README.md)。

## 检索架构（两条效率链的设计基础）

> **匹配靠 `platforms/<chip>.md` 头部字段（frontmatter，后台被工具读取），复制与修复直达执行单元，`_generic/` 规范前置注入——platforms/<chip>.md 本身不在检索主路径上。**

```
核心一（快速修复）：签名 → search.sh --sig（锚定扫 issues/ signature 数组 + _generic/ 陷阱签名表，命中附 verified_on）
                      → 按 verified_on 分级消费：本芯片 → R₀（「验证」段直接充当本轮验证）；跨芯片 → 修复方向参考
                     └ 未命中 → 松词 / --chip / --phase 重试 → rules/common-rules.md → validate skill
                       （协议全文见 harness 侧 agents/*.md 检索条文——单点在 agent 文档与工具代码，不在 rules/）

核心二（加快适配）：search.sh --similar（实时计算：levels、arch > RAM 档 > SDK 家族；levels 不相交不入榜）
                    ├─ 相同芯片 → 复用短路：adaptation + configs 直接复用，仅对照
                    │             工程注记环境版本（SDK/OH），不一致处重跑该 task 验证段
                    ├─ 相似芯片 → _generic/（前置约束）→ 直读 adaptation + configs
                    │             → port-map 重算差异；缺 task 查 platforms/<chip>.md 的 task 去向表
                    └─ 无邻居   → _generic/ + 任一 adaptation 代码单元作结构参考，从零写
```

**设计裁决**：

| 裁决 | 理由 |
|---|---|
| 两层无中间层，索引零维护 | 抄方案反正要读 adaptation 全文，任何"速览/地图/签名表"都是弱化副本；signature 真源在 issues/ 文件头部，search.sh 直扫，案例晋升即生效 |
| platforms/<chip>.md 头部字段后台匹配 | 全库唯一芯片级机器数据（levels/arch/ram/sdk_family 等 yaml 块）；search.sh --similar/--list/--index 从它聚合，不必打开正文 |
| port-map 是真正的差异计算工具 | 差异谱系记录"本芯片 vs 它的邻居"，抄的人要算的是"新芯片 vs 本芯片"——只有 port-map 逐项重算 |
| 相同芯片走复用短路 | 差异在**环境**（版本变量，少数几处）而非**芯片**（全量），逐项重算是浪费 |
| 雷不提前汇总 | 抄到那个 task 时以完整深度遇到（adaptation 正文 🚨 → issues），提前汇总是第三份副本 |
| task 去向表是 platforms/<chip>.md 正文唯一不可替代项 | 目录只说"有什么"，不说"缺的为什么"（并入 / 无需 / ⚠欠沉淀） |

所有目录/文件都必须挂到这两条链上，否则不该存在。

## 顶层结构

```
cases/
├── README.md          # 本文件
├── INDEX.md           # 三段式：§1 generic 索引 + §2 芯片索引（--index 生成）+ §3 快速检索（含 --phase 按阶段检索）
├── templates/         # 顶层模板（文档类，跨芯片共享，routing 扫描排除）
├── _generic/          # 跨芯片规范（arch/kernel/oh/sdk 四层，官方文档蒸馏）
├── scripts/           # gen-lib.sh（按模板驱动大模型生成库文件）+ search.sh（纯 grep 检索器）
└── {chip}/            # 每个芯片一个目录
```

**chip 目录命名约定**：`{chip}` 必须为 ASCII 安全标识（`^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$`，字母/数字开头，可含 `_` `.` `-`，≤64 字符）。该值同时是 `search.sh --chip` 检索参数与 TaskContext.chip 的取值——TaskContext 校验（conductor_plan 门 1）已在源头强制此规则；非 ASCII chip 会导致检索协议行回退占位符、案例必 miss，勿用中文/含空格目录名。

## 顶层 templates/（文档模板）

跨芯片共享的**文档**模板，与新芯片适配时复制填充：

| 文件 | 用途 |
|------|------|
| `README.md` | 结构规范：目录语义、文件×模板对照、收录门槛、知识放置规则 |
| `platform-info.md` | platforms/{chip}.md 模板：头部匹配键（frontmatter）+ 工程注记/差异谱系/task 去向表 |
| `PROJECT.md` | 任务文件模板（task-intake 的 TaskContext 落点，工作区根 PROJECT.md 的模板）。静态字段优先取 platforms/{chip}.md 头部字段 |
| `case.md` | 案例模板：头部 signature（检索键）+ 症状/根因(≤3行)/修复(可执行)/验证(可 grep)/预防 |
| `adaptation.md` | 方案文档模板：五分区（概述/路径基准/最终配置与代码/port-map/值依据） |
| `spec-card.md` | _generic/ 文件模板（source 官方出处强制） |
| `checklist.md` | 适配进度清单模板 |
| `sdk-analysis.md` | SDK 结构化分析模板 |
| `sdd/` | SDD 设计模板（spec/design/plan/tasks 四文档） |

## 芯片目录结构

> 目录随首个真实文件出现而创建（无 .gitkeep 占位）；下表标"按需"者当前三芯片均不存在。

```
{chip}/
├── platforms/{chip}.md   # 平台特化文档
├── adaptation/{task}.md  # 任务方案文档：跑通配置语境 + port-map（复制复用的主文档）
│                        # 任务覆盖基准见 templates/README.md §5（含 validate_flash：烧录/日志操作归此）
├── configs/              # 真实配置快照（.ld / target_config.h / config.gni / config.json 片段）
├── issues/               # skill 补集案例
├── checklist.md          # 适配进度清单
├── sdk-analysis.md       # SDK 结构化分析
├── designs/{task}/       # SDD 设计方案实例（按需：有 SDD 晋升时建；与 adaptation/{task}.md 成对：决策 vs 结果）
├── .drafts/              # 草稿暂存（gitignored）
└── .skill-feedback/      # 历史 skill 回炉线索（gitignored）
```

### 各目录与文件作用

#### `platforms/{chip}.md` — 平台特化文档

芯片的身份档案，涵盖：
- 头部匹配键（frontmatter：arch/ram/flash/sdk_family/has_mmu/boot_chain/log_channel/flash_method + 状态字段 maturity/xts_baseline/similar_to）
- 工程注记（头部字段的增量：SDK 版本/频率推导/非显然事实）
- 差异谱系（本芯片 vs 邻居的维度对比，供下一块芯片选邻居追溯）
- task 去向表（每个 DAG task 的知识状态：有/并入/无需/⚠欠沉淀）

> 模板在 `templates/platform-info.md`。头部字段是相似度匹配与谓词判定的数据源（search.sh 后台读取）；**task-intake 数据通路**：新任务读头部字段预填 TaskContext 静态字段，任务闭环后沉淀回写。

#### `adaptation/{task}.md` — 任务方案文档

该任务在这颗芯片上跑通的最终配置，一个文件涵盖：
- 路径基准（板级/soc/vendor 根，复制时替换的目录前缀）
- 可抄单元（目标文件路径 + 完整配置/代码，🚨 单行指针链 issues）
- port-map（复制到其他芯片时逐项重算的差异表——本库复用的核心机制）
- 值依据（水位探针/调参轮次，只读不随复制迁移）

> 模板在 `templates/adaptation.md`。文件名 = 任务知识目录名（linker_script / interrupt_vector / kernel_init / xts_config / import_kernel…）。

#### `configs/` — 真实配置快照

实际跑通的真实配置文件（可整文件 cp/diff/语法检查）。**收录口径（两腿基准）**：`{chip}.ld`（最终链接脚本）与 `target_config.h`（内核参数）为必有快照——验证期 diff 复核的两条对照腿；`config.gni` / `config.json` 允许片段形态（`.cflags` / `.features` 后缀），整文件快照补齐后纳入复核。

> 快照语义：文件头标注提取来源，与源工程有出入以源工程为准。整文件级配置以这里为准，adaptation 正文只放差异表 + 指向（避免双份维护）。

#### `issues/` — skill 补集案例

只存 skill 未覆盖的问题。扁平存放，文件名格式 `{phase}-{kw1}-{kw2}.md`：
- 阶段前缀：compile / runtime / flash / xts / common
- 两个关键词概括核心症状
- 头部含 `signature`（报错原文片段/崩溃特征值——检索真源，--sig 直扫即命中）

> 模板在 `templates/case.md`。草稿在各芯片 `.drafts/` 下，可把草稿路径传给 `/feedback`；按模板生成并确认后写入 `issues/`。来源草稿保持只读。

#### `designs/{task}/` — SDD 设计方案实例（按需）

复杂节点的 SDD 四文档（spec/design/plan/tasks），从成功 run 晋升而来（按决策价值筛选：design 必须、spec 建议、tasks/plan 可选）。与 adaptation/{task}.md 成对：决策过程 vs 跑通结果。同名 task 不同 level 用目录名区分。

> 模板在 `templates/sdd/`。

#### `checklist.md` — 适配进度清单

适配过程的人读概览，涵盖：
- 按阶段的进度勾选（环境搭建→工程创建→内核移植→驱动适配→编译烧录→XTS）
- 时间线（里程碑一行一事）
- 卡点索引（阶段 × 卡点 × issues 链接）

> 模板在 `templates/checklist.md`。**ledger 台账的输出视图**：由 `gen-lib.sh <chip> checklist` 从 conductor/runs 台账聚合生成，勿手工编辑；无 run 存量时允许手工首建（过渡态）。

#### `sdk-analysis.md` — SDK 结构化分析

SDK 集成方式的横向对比入口，涵盖：
- SDK 解剖（概述/文件结构/include 链与兼容性冲突/驱动与编译要点——来自 yaml `sdk_index` 主线）
- 启动特性（flash 映射/XIP/VTOR/时钟路径/printf guard）
- 启动代码与向量表（可复用性/厂商专有字段）
- 适配模式决策（generate/merge + 推理链原文）
- 内核挂接（libc/tick/heap 符号/BLE RTOS/CMSIS-RTOS2）

> 模板在 `templates/sdk-analysis.md`。**数据来源**：从 sdk_analysis 任务产出的 yaml 契约蒸馏（不做重新分析）；三方分工：yaml=全量数据（机器）/ adaptation=集成方案（复制）/ 本文件=对比入口。

#### `.drafts/` — 草稿暂存

捕获的草稿可能是 case，也可能是 adaptation，或包含多个待拆分的反馈单元。按阶段子目录（`compile/`、`runtime/` 等）保存，保留自动生成的文件名（含时间戳）。把草稿路径传给 `/feedback` 后：内容可生成并创建/合并 `issues/` 或 `adaptation/` 文档；无论成功与否，`/feedback` 都不删除来源草稿。若命中 `skills/`、`rules/` 或存在未沉淀单元，则只输出建议。`/feedback` 不写 `.skill-feedback/`。

**草稿处置标记**：草稿正文尾部的 `> 处置：…` 单行是 run 收口三闸（accept 拦截 / completion 收口 / completion_check 检查9）判定草稿已处置的唯一真源，**只由工具写入**——`/feedback execute`=已晋升、`verify(accept, allow_pending_drafts=true)`=保留、`complete(settlement_action=skip_settlement)`=全量跳过；严禁手工编辑草稿加标记。带 `处置:` 标记的草稿不再计为未处置。

> gitignored，芯片自维护。

#### `.skill-feedback/` — 历史 skill 回炉线索

该目录保留历史线索，供读取和迁移。新版 `/feedback` 命中 `skills/` 或 `rules/` 时只输出修改建议，不再创建新线索文件，也不直接修改 skill/rule。

> gitignored，per-chip；`.drafts/` 是待审进料，skill 修改建议由 `/feedback` 输出给人审和后续编辑流程。

## `_generic/` — 跨芯片规范（泛化层）

跨芯片的**基础/规范类知识**，按知识权威来源四层，一层一文件：

```
_generic/
├── arch/<arch>.md      # 架构规范（ARM ARM / RISC-V ISA 蒸馏）：指令集分级/异常模型/中断行为
├── kernel/<kernel>.md  # 内核移植规范（移植指南蒸馏）：内存参数语义/栈预算/启动流程
├── oh/<域>.md          # OH 规范：build.md（镜像格式/单libc/ninja缓存）/ xts.md（hctest栈/排除判据）
└── sdk/<family>.md     # SDK 家族规范（厂商文档蒸馏）：如 nrfx.md
```

> 诊断内容（症状→根因→修复）多的卡可另起 `<name>-diag.md` 伴生文件（陷阱签名 + 诊断），规范文件保留 规范主体/实例化/已知例外/验证/偏差记录——如 `arch/cortex-m.md` + `arch/cortex-m-diag.md`。无独立诊断内容的卡（如 `oh/xts.md`、`sdk/nrfx.md`）保持单文件。无规范伴生文件的唯一卡（如 `arch/riscv32-diag.md`）例外/验证/偏差段就地保留。
>
> 诊断卡内 `> 来源：skills/<doc>` 为蒸馏出处锚点，skills 未安装时忽略——修复步骤以本卡正文为准，自包含可执行。

**收录门槛**（防经验碎片回流）：① 官方文档可引用（头部 `source` 必填）② 谓词可从 platforms/<chip>.md 头部字段机器判定 ③ 不含芯片实测值与代码实现（归 adaptation；边界：指完整适配产出与芯片级参数表，诊断卡中的症状实证注记与最小修法代码片段允许保留）。芯片案例对 _generic/ 的作用 = 验证 + 偏差回流（verified_on / 偏差记录）。

新芯片渐进加载：读 platforms/<chip>.md 头部字段判定 arch/sdk_family/levels → 注入谓词命中的 _generic/ 文件 → 无相似芯片时凭其拼装初版方案（文件结构参考任一已有芯片 adaptation 的代码单元）。

> 模板在 `templates/spec-card.md`。

## `scripts/` — 生成与检索工具

| 脚本 | 用法 | 说明 |
|------|------|------|
| `gen-lib.sh` | `./gen-lib.sh <chip> <command>` | 生成器：按模板驱动大模型（opencode run）生成库文件。命令：init / project（platforms 身份卡）/ adaptation / configs / checklist / case / spec-card / sdk-analysis / designs。素材=源工程实际配置+用户材料，禁止编造 |
| `search.sh` | `./search.sh --sig "<报错原文>"` 等 | 检索器：纯 grep 零大模型、零索引维护。`--sig` 签名直扫（核心一）；`--similar <芯片名或 level=…,arch=…,ram=…>` **实时计算相似度排序**（核心二，键权重 levels、arch>RAM 档>SDK 家族）；`--list` 终端矩阵；`--phase <p> [kw]` 全库同阶段 issues 检索；`--index` 生成 INDEX §1/§2；`--chip` 限定 |
| `test.sh` | `./scripts/test.sh` | **质量门**：把库的架构断言变成机器检查（A 结构完整性 / B 核心一可检索 / C 核心二可复制 / D 纪律一致性 / E 工具健康）。FAIL 退出码 1；[债] 为已登记内容债（登记表在脚本头部，清偿后删条目即自动收紧）。改库前后各跑一次 |

## 知识维护策略（补集原则）

issues/ 不是无限扩充的垃圾桶，也不是全量迁入 skills/ 的过渡区。遵循**补集**定位：

```
case（参考）──通用化──→ skill 新增陷阱段 → 从 issues/ 移除
         ├──频繁复发──→ rules/common-rules.md（强制）
         └──芯片专属──→ 留 issues/（参考档案，不膨胀 skill）
```

| 内容特征 | 去向 | 机制 | 迁入后 |
|---------|------|------|--------|
| 通用模式（跨芯片、可复用） | `skills/` | `/feedback` 输出修改建议 | 经人工评审后由 skill 维护流程修改 |
| 官方文档可引用的规范 | `_generic/` | `spec-card` 流程（source 强制） | 案例降为 verified_on 证据 |
| 频繁复发（同类错误反复出现） | `rules/common-rules.md` | `/feedback` 输出修改建议 | 经人工评审后由规则维护流程修改 |
| 芯片专属一次性问题 | `issues/` 保留 | `/feedback` 新建或合并 case | 留作参考 |

**判据**：skill 已覆盖的问题不应留在 issues/（case.md 内置 `skill 覆盖检查`）。issues/ 的规模应趋于稳定而非无限增长。

**skills/ vs issues/ vs _generic/ 分工**：skills/ 是任务方法论（"如何做链接脚本"），issues/ 是问题记录（具体症状/根因/修复），_generic/ 是领域规范（官方文档事实）。芯片专属坑塞进 skill 会使其膨胀；经验碎片塞进 _generic 会污染规范层。

## 新增芯片流程

适配期 `{chip}/` 是 run 工作区，验收后才提交 git（即入库）。
**案例独立于此**：修复时 captureCase 即捕获；用户确认 `/feedback` preview 后写入 `issues/` 或 `adaptation/`，来源草稿保留，不等芯片入库。

1. `./scripts/gen-lib.sh <chip> init`：创建 `{chip}/platforms/{chip}.md`（头部字段缺的标 TODO）
2. 适配推进：逐任务生成 `adaptation/<task>.md` + `configs/` 快照；修复随手 captureCase（案例按自身流程晋升，不入芯片门槛）
3. 验收通过（conductor 门 4 或用户确认）→ 收口：`./scripts/gen-lib.sh <chip> project` 刷新 task 去向表（覆盖度唯一真源，已有 adaptation 文件的 task 必须标「有」）；复核头部字段无 TODO、各 task "验证"段跑过 → 提交 git（不含 `.drafts/` 与 `.skill-feedback/`）
