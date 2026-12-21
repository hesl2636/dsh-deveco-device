# 案例库模板总览与结构规范

> 本文件 = 案例库的**结构规范**：目录语义、文件×模板对照、收录门槛、知识放置规则。新人或新 agent 从这里入手。库级说明（两条效率链/维护策略/新增流程）见 [../README.md](../README.md)。

## 1. 库的目录结构

```
cases/
├── INDEX.md                       # 三段式索引（§1/§2 由 search.sh --index 生成；签名/相似度检索走 search.sh 直扫 frontmatter）
├── templates/                     # 本目录：结构规范（本文件）+ 文档模板
│   └── sdd/                       #   SDD 四文档模板
├── _generic/                      # 跨芯片规范（四层一层一文件，官方文档蒸馏）
│   ├── arch/<arch>.md             #   架构规范（ARM ARM / ISA spec）
│   ├── kernel/<kernel>.md         #   内核移植规范（liteos-m / liteos-a / linux）
│   ├── oh/<域>.md                 #   OH 规范（build / xts / hdf…）
│   └── sdk/<family>.md            #   SDK 家族规范（nrfx…）
├── scripts/                       # gen-lib.sh（生成器）+ search.sh（检索器）
│
└── <chip>/                        # ===== 一芯片一文件夹 =====
    ├── platforms/<chip>.md        # 芯片档案（头部匹配键 + 工程注记/差异谱系/task 去向）
    ├── adaptation/<task>.md       # 任务方案文档（复用单元：语境 + port-map）
    ├── configs/                   # 真实配置快照（.ld/target_config.h/config.gni/config.json 片段）
    ├── designs/<task>/            # SDD 设计方案（按需：有晋升时建；与 adaptation 成对：决策 vs 结果）
    ├── issues/                    # 案例（扁平 <phase>-<kw1>-<kw2>.md，frontmatter 含 signature）
    ├── checklist.md               # 适配进度清单（ledger 台账输出视图）
    ├── sdk-analysis.md            # SDK 结构化分析
    └── .drafts/ .skill-feedback/  # 草稿/历史回炉线索（gitignored，per-chip）
```

## 2. 文件 × 模板对照

| 文件 | 模板 | 效率链 | 一句话职责 |
|---|---|---|---|
| `INDEX.md` | §1/§2 由 `search.sh --index` 生成（§3 手维护） | 检索入口 | 报错原文/崩溃特征 → 命中文件 |
| `{chip}/platforms/{chip}.md` | [platform-info.md](platform-info.md) | 核心二（后台） | 头部匹配键（数据源）+ 差异谱系/task 去向；不在检索主路径上 |
| `{chip}/adaptation/{task}.md` | [adaptation.md](adaptation.md) | 核心二 | 跑通的配置语境，复制 + port-map 改差异 |
| `{chip}/configs/` | 无模板（真实文件快照） | 核心二 | 整文件级真值，可 cp/diff |
| `{chip}/issues/{phase}-{name}.md` | [case.md](case.md) | 核心一 | 同签名问题第二次出现时 ≤1 轮修好 |
| `{chip}/sdk-analysis.md` | [sdk-analysis.md](sdk-analysis.md) | 核心二 | SDK 集成方式横向对比（选邻居/预判难度；yaml 契约蒸馏） |
| `{chip}/designs/{task}/` | [sdd/](sdd/) 四文档 | 核心二辅助 | 这个任务当时为什么这么决策 |
| `{chip}/checklist.md` | [checklist.md](checklist.md) | 辅助 | 进度清单（台账输出）：勾选/时间线/卡点索引 |
| `_generic/<arch|kernel|oh|sdk>/<name>.md` | [spec-card.md](spec-card.md) | 两条链 | 无相似芯片时凭谓词继承的基础/规范知识 |
| （工作区根 `PROJECT.md`） | [PROJECT.md](PROJECT.md) | harness 接线 | task-intake 的 TaskContext 任务文件 |

## 3. 知识放置规则（写到哪去）

| 知识形态 | 去处 | 判据 |
|---|---|---|
| 这颗芯片跑通的配置值/代码 | `adaptation/` + `configs/` | "抄什么"（结果：语境在 adaptation，真值在 configs） |
| 这个任务当时的决策过程 | `designs/` | "为什么这么做"（SDD） |
| 踩过的坑（症状/根因/修复） | `issues/` | "修什么" |
| 架构/内核/OH/SDK 家族的**规范** | `_generic/` | 官方文档可引用 + 谓词可判定 |
| 无条件通用的少量强制规则 | `rules/`（库外） | 频繁复发的案例晋升 |
| 任务通用方法论 | `skills/`（库外） | 不绑定芯片值 |
| 任务态信息（TaskContext） | 工作区根 `PROJECT.md`（库外） | 每次 run 动态，不进库 |

**判不了去处的三问**：绑定芯片值？→ adaptation/configs。绑定症状？→ issue。是官方文档可引用的规范？→ `_generic/`。是经验碎片？→ 不进 _generic，留在芯片层。

**_generic 收录门槛**：① source 官方出处必填 ② applies_when 谓词可从 platforms/<chip>.md 头部字段机器判定 ③ 不含芯片实测值与具体代码。案例对 `_generic/` 的作用 = 验证 + 偏差回流，不是内容来源。

## 4. 收录纪律速查

- **案例**：signature 强制 / 根因 ≤3 行 / 修复可执行 / 验证可 grep / skill 覆盖检查（已覆盖不收录）
- **adaptation**：只放跑通终值；🚨 陷阱单行指针指向已存在案例；port-map 每行给可执行重算依据；整文件级配置指向 configs
- **_generic/**：source 强制；经验碎片退回芯片层
- **渐进生长**：新芯片从 platforms + issues 起步；adaptation/configs/checklist/designs 按适配推进长出，**禁止空壳文件**

## 5. 任务清单（adaptation 覆盖基准）

按 level 分层的知识型任务映射。任务名真源 = harness 侧 `conductor/templates/*.json`（DAG 模板），本表只做 任务 → adaptation 文件名 的映射，DAG 变更时同步；L1 DAG 模板未设，出现 L1 实例时按渐进生长补：

| 任务名 | adaptation 文件 | level | 说明 |
|---|---|---|---|
| create_project | `create_project.md` | L0/L2 | 工程目录/config.gni/config.json/BUILD.gn |
| sdk_analysis | 库内不设 | L0 | yaml 契约在 `.conductor/contracts/`；蒸馏入口 `{chip}/sdk-analysis.md` |
| import_kernel | `import_kernel.md` | L0/L2 | L0=SDK 与内核集成；L2=内核移植整体 |
| generate_linker_script | `linker_script.md` | L0 | |
| generate_interrupt_vector | `interrupt_vector.md` | L0 | |
| generate_kernel_init | `kernel_init.md` | L0 | 日志通道建立归此 |
| adapt_driver | `adapt_driver.md` | L0/L2 | L0 桥接简单时并入 kernel_init；display/wifi-ble 领域 DAG 的主体任务 |
| validate_flash | `validate_flash.md` | L0 | 烧录/日志采集的操作细节归此（L2 的烧录/日志操作待实例出现时定归属） |
| xts_config | `xts_config.md` | L0/L2 | |

> 纯执行验证类不列（check_environment / validate_compile / validate / xts_init / xts_compile / xts_verify）。task 去向表必须覆盖本表适用于该 level 的全部任务（有/并入/无需/⚠欠沉淀四态）。参照哪个邻居由 `search.sh --similar` 排序与去向表自身给出，不在本表固化。
