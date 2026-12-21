---
name: "skill-creator"
description: "生成新 Skill 的 SKILL.md 交付件（原子类或编排类），完成澄清意图、归类判定、id 查重、资产编号顺延分配、按模板生成、自检与交付报告全流程。当用户要求新建、编写、生成一个 Skill，或把当前会话演示过的流程沉淀为 Skill 时使用。不修改既有 Skill、不执行 git 提交、不搭建 evals 自动化运行基建。"
placeholder: false
---

# skill-creator（SK-15）

## 用途

为用户生成一个新 Skill 的唯一交付件 skills/<类别>/<id>/SKILL.md，覆盖澄清意图、归类判定、id 查重、编号分配、按模板生成、自检、回归建议与交付报告全流程，写作规范引 docs/skill-writing.md（RE-03）。本 skill 只做"生成一个新 Skill"这一次转换，不编排其他 Skill，归类 atomic（判定标准 docs/naming.md（RE-02）§3）。不修改既有 Skill、不执行 git 提交（入库走 git-sync（SK-14）或用户）、不搭建 evals 自动化运行基建、不生成 SKILL.md 以外的文件（新 Skill 依赖的新脚本作为私有脚本另行交付到 skills/<类别>/<id>/scripts/，保留 SC 编号、终身不复用；仓内缺脚本时生成物内联简版命令，见步骤 5）。

## 输入 / 输出

- 输入：
  - 用户意图四要素：用途、触发场景与用户典型话语、输入/输出、验收标准；来源为用户陈述，或当前会话刚演示过的流程（优先从会话历史提取）。
  - 仓内现状：skills/atomic/ 与 skills/orchestrators/ 的现有 id 全集；既有 SKILL.md H1 标题与 docs/、README.md、AGENTS.md 中的 SK- 编号。
- 输出：
  - skills/<类别>/<id>/SKILL.md：frontmatter + H1 + 四段正文；UTF-8 无 BOM、LF 行尾、≤200 行；产物可 diff、步骤可重跑。
  - 交付报告：生成物路径、自检逐项结论、evals 用例建议（或无法回归的原因）、建议的 commit message。

## 步骤

1. 澄清意图
   - 提取四要素：用途、触发场景与用户典型话语、输入/输出、验收标准。
   - 当前会话刚演示过目标流程 → 先从会话历史提取四要素，再补缺口。
   - 任一要素缺失且历史补不齐 → 列出缺失项，**停止并升级**向用户要信息（docs/skill-writing.md（RE-03）§4 禁交互式提问）。
   - 职责一句话说不清（补边界仍覆盖不住）→ **停止并升级**，建议拆分为多个 Skill。
2. 归类判定（docs/naming.md（RE-02）§3）
   - 新 Skill 会调用其他 Skill（编排）→ orchestrators/。
   - 新 Skill 只做一次转换/生成/检索 → atomic/。
   - 编排 Skill 只编排不实现，被编排能力为原子 Skill；判定依据不足 → 回步骤 1 补要素后重判。
3. id 提议与全局查重
   - `ls skills/atomic/ skills/orchestrators/` 取现有 id 全集（id 全局唯一，跨类别不重名）；命令退出码非 0 → **停止并升级**。
   - 提议 id：动词短语、kebab-case、分类不进 id；`printf '%s' <id> | grep -E '^[a-z0-9]+(-[a-z0-9]+)*$'` 退出码 0，且 `printf '%s' <id> | wc -c` ≤64。
   - 提议 id 与全集重名 → 换动词短语重议；用户指定 id 重名或重议后仍冲突 → **停止并升级**。
4. 资产编号分配（docs/naming.md（RE-02）§1：顺延，不插号，不复用废号）
   - `grep -rh '^# ' --include=SKILL.md skills/ | grep -oE 'SK-[0-9]+' | sort -Vu`
   - `grep -rhoE 'SK-[0-9]+' docs/ README.md AGENTS.md | sort -Vu`（台账文件并入，防已记更大编号时分配重复）
   - 取两命令输出并集的最大编号 N → 分配 SK-(N+1)；并集为空 → **停止并升级**。
5. 按模板生成 skills/<类别>/<id>/SKILL.md
   - 前置：目标路径已存在 → **停止并升级**（不覆盖、不修改既有 Skill）；`mkdir -p /tmp/opencode && git status --porcelain > /tmp/opencode/<id>-porcelain-before.txt` 取基线快照，命令退出码非 0 → **停止并升级**。
   - frontmatter 模板（仅 name、description 两键，受限 YAML 标量、无引号、无集合字段；docs/skill-writing.md（RE-03）§2）：行 1 `---`；行 2 `name: <id>`；行 3 `description: <单行描述>`；行 4 `---`。
   - description 写作要点（description 是触发唯一依据）：
     - 第三人称；三要素齐全：做什么 + 何时用（含典型触发语）+ 不做什么；主用例在前。
     - 适度强调防漏触发（如"当用户要求…时使用"），不夸大；单行、≤1024 字符、无虚词。
     - 自测：构造 1 条应触发提示语与 1 条近似负例，前者命中、后者不触发。
   - 合法示例（三要素齐全、无引号、无集合；id 仅示意，不得直接沿用为提议）：行 1 `---`；行 2 `name: report-gen`；行 3 `description: 汇总迁移过程产物生成交付报告。当用户要求生成报告或汇总交付物时使用。不做迁移本身与 git 提交。`；行 4 `---`。
   - 正文骨架（H1 与四段二级标题，顺序固定；docs/skill-writing.md（RE-03）§3）：
     - H1：`# <id>（SK-xx）`
     - `## 用途`：一句话职责 + 边界（不做什么）。
     - `## 输入 / 输出`：输入列依赖产物路径与上游条件；输出列产出文件与格式，可 diff。
     - `## 步骤`：可执行操作序列；命令完整、含退出码与失败处理约定；需人工裁决处加粗 **停止并升级**。
     - `## 验收`：可判定的完成标准，对齐《开发计划书》验收标准；末条写回归安排。
    - 生成约束：skill 目录 = SKILL.md + 可选私有脚本 scripts/（目录可含私有脚本；本 skill 仍只生成 SKILL.md，私有脚本属另行交付）；正文引用私有脚本必须用相对本目录路径；正文引用的文档、知识库、路径、编号必须仓内已存在，缺此类依赖且无内联替代 → **停止并升级**（先补依赖资产再生成）。
   - 下沉判定（满足任一才判"需下沉"）：确定性转换无法用单条完整命令表达；需多步循环；单处内联将超 20 行。
    - 判"需下沉"且目标 skill 私有脚本或仓内共享 scripts/ 已有对应脚本 → 正文以完整命令引用（私有脚本用相对本目录路径）；仓内无 → 不停止、不引用不存在的脚本，正文内联可运行简版命令，并在交付报告注明"建议后续补 SC-xx 资产下沉"，流程继续。
   - 写入：UTF-8 无 BOM、LF 行尾、正文 ≤200 行。
6. 内嵌清单自检（对生成的 SKILL.md 逐项取证；任一不过 → 修正后全项重跑；无法修正 → **停止并升级**）
   - id：目录名 = frontmatter name = id；步骤 3 的 id 正则与长度校验复跑通过；全集内无重名。
   - frontmatter：`sed -n '1,/^---$/p' <文件> | wc -l` 输出 4（description 单行）；`sed -n '1,/^---$/p' <文件> | grep -cE '^[a-z]+:'` 输出 2；无引号。
   - 描述：`sed -n '3s/^description: //p' <文件> | LC_ALL=C.UTF-8 wc -m` ≤1025（描述 ≤1024 字符，含换行计数；前缀防 POSIX locale 字节误计）；三要素齐全。
   - 结构：`grep -n '^# '` 恰 1 行且含（SK-xx）；`grep -n '^## '` 恰 4 行，顺序为 用途、输入 / 输出、步骤、验收；无其他标题。
   - 行数：`wc -l <文件>` ≤200。
   - 行文：`grep -nE '通[常]|大[概]|试[着]看' <文件>` 无输出（字符类等价直写 docs/skill-writing.md（RE-03）§4 禁词，避免本清单自匹配）；背景知识以编号引用，不展开。
   - 引用真实：正文引用的路径、脚本与编号逐一在仓内存在（`ls`、`grep -rn` 核对）。
   - 编码：`file <文件>` 输出不含 BOM；`grep -c $'\r' <文件>` 输出 0（LF 行尾）。
7. 回归验证建议（docs/skill-writing.md（RE-03）§5）
   - 给出 evals 用例建议：2-3 个真实感触发提示词，含至少 1 条应触发正例与 1 条近似负例；输出可客观判定者附断言。
   - evals/ 无对应用例且本次未建设 → 在交付报告写明无法自动回归的原因，留评审记录。
   - 不自动运行 evals、不搭建运行基建。
8. 交付报告
   - 报告必填四项：生成物路径；自检逐项结论（过/不过）；evals 用例建议或无法回归说明；建议的 commit message；有内联替代时加附 SC-xx 下沉建议。
   - commit message 按 docs/git-commit.md（RE-02）：`feat(SK-xx): <中文祈使句 subject，≤25 字，不加句号>`；body 写动机与取舍，可省。
   - 不执行 git add/commit/push；入库走 git-sync（SK-14）或用户。

## 验收

- 生成物为 skills/<类别>/<id>/SKILL.md，生成时目录仅 SKILL.md（私有脚本属另行交付，非本 skill 创建）；`diff /tmp/opencode/<id>-porcelain-before.txt <(git status --porcelain)` 的新增（`>`）行仅该路径且无删改行——他人未提交交付物在两侧同现，不判 FAIL。
- 生成的 SKILL.md 通过步骤 6 全部自检项；SK 编号等于步骤 4 的顺延值；id 跨类别全局唯一。
- 交付报告必填四项齐全（有内联替代时含 SC-xx 下沉建议）；建议 commit message 匹配 `feat(SK-[0-9]+): ` 前缀，subject 中文祈使句 ≤25 字且无句号。
- 全程未修改既有 Skill、未执行任何 git 写操作、未在仓内创建 SKILL.md 以外文件（/tmp 基线快照为临时物，按 docs/naming.md（RE-02）§5 存 /tmp，不计入）。
- 回归：evals/ 暂无 skill-creator 用例，无法自动回归；每次改动本 skill 后，以 2-3 个真实感提示词（含 1 条近似负例）人工执行一遍生成流程并核对自检项，结果留评审记录。
