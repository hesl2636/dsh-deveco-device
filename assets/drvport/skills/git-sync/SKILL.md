---
name: "git-sync"
description: "暂存、提交并推送本仓变更至 origin 当前分支，未跟踪新增文件一并入库。当用户要求提交、推送、入库或同步本仓变更时使用，可只处理用户指定的目标文件。不做 pull/rebase/merge、不做 force-push、不打里程碑 tag、不修改变更内容。"
placeholder: false
---

# git-sync（SK-14）

## 用途

把仓内已完成的变更走完暂存 → 提交 → git push 入库全流程，提交信息与粒度遵循 docs/git-commit.md（RE-02）。本 skill 只执行这一件确定动作，不编排其他 Skill，归类 atomic（判定见 docs/naming.md §3，RE-02）。不做 pull/rebase/merge、不做 force-push、不打里程碑 tag、不改写变更内容、不处理仓外目录。

## 输入 / 输出

- 输入：
  - 工作区变更（`git status --porcelain` 可见），或用户指定的目标文件清单（可含未跟踪新增文件）。
  - origin 远端与当前分支。
- 输出：
  - origin 当前分支上按资产分组的一个或多个提交，可经 `git log -p origin/<分支>` 复核。
  - 执行报告：每组 scope、提交哈希、push 结果、终检结论；无变更时输出无变更或既有提交推送报告。

## 步骤

1. 前置检查
   - `git rev-parse --is-inside-work-tree`：退出码非 0（非 git 仓）→ **停止并升级**。
   - `git rev-parse --abbrev-ref HEAD` 取当前分支；输出 `HEAD`（detached）→ **停止并升级**。
   - `git remote get-url origin`：退出码非 0 → **停止并升级**（无 origin 不得推送）。
   - `git status --porcelain` 取变更集：输出含 `UU`/`AA`/`DD` 冲突条目 → **停止并升级**。
   - 入口判定：用户指定目标文件 → 入口 A；未指定 → 入口 B。
   - 入口 A 对每个指定文件按三分支处理：
     - 出现在变更集（含 `D` 删除态）→ 有效变更，照常处理；
     - 不在变更集且 `test -e <文件>` 为真 → 无变更，跳过该文件并在报告注明；
     - 不在变更集且 `test -e <文件>` 非真 → 疑似笔误路径 → **停止并升级**。
   - 全部指定文件均无变更，或入口 B 变更集为空 → 走无变更分支。
   - 无变更分支：`git log --oneline @{u}..HEAD`——退出码 128（无 upstream）→ **停止并升级**；输出非空 → 跳过步骤 2～5，直接执行步骤 6 推送，并在报告注明推送 N 条既有提交（N 为输出行数）；输出为空 → 报告工作区无变更，正常结束（退出码 0）。
2. 暂存
   - 入口 A：逐个指定文件运行 `git add -A -- <文件>`。新增未跟踪、修改、删除均入暂存区，未列出的变更一律不动。退出码非 0 → 核对 `git status --porcelain -- <文件>`：左列非空且右列为空（该文件变更已全部暂存，如已暂存的删除）→ 该文件跳过继续；否则（含 gitignore 拦截等真实错误）报告错误并**停止并升级**。
   - 入口 B：`git add -A`。修改、删除与未跟踪新增全部入暂存区。
   - 入口 B 的 `git add -A` 退出码非 0 → 报告错误并**停止并升级**。
3. 防护检查
   - `git diff --cached --name-only` 列出暂存集，并运行：
     `git diff --cached --name-only | grep -E '(^|/)dist/|\.swp$|\.swo$|~$|\.tmp$|\.bak$|\.DS_Store$|(^|/)\.env(\.[^/]+)?$'`
   - grep 有输出（退出码 0）→ 命中 dist/、临时文件或本机配置 → 拒绝提交并**停止并升级**；无输出（退出码 1）→ 通过。
   - 通读 `git diff --cached`：出现密钥、token、口令、本机绝对路径等敏感内容 → 拒绝提交并**停止并升级**。
   - 拒绝时保留暂存区现状供人工处置；不 commit、不 push。
4. 资产分组与 scope 推断
   - 对暂存集每个路径映射 scope，再按 scope 聚合为资产组：
     - `skills/<类别>/<id>/` → 读 `skills/<类别>/<id>/SKILL.md` H1 标题中的 SK 编号（如 `# git-sync（SK-14）` → `SK-14`）。
     - `docs/` 下文档 → 读该文件 H1 标题中的 RE 编号。
     - `scripts/` 下脚本 → 读该文件首部注释中的 SC 编号。
     - 根级文件 → 固定映射：`README.md`、`.gitignore`、`.gitattributes` → `RE-01`；`AGENTS.md` → `AG-01`（与本仓既有提交历史一致）；表外根级文件 → **停止并升级**。
     - 其他路径（agents/、constitution/、knowledge-base/、mcp/、evals/、tools/ 及 skills 顶层散置文件）→ scope 取顶层目录名（如 `agents`、`skills`）。
   - 编号读取：文件在工作区 → 直接读 H1 标题或首部注释；文件已整文件删除 → `git show HEAD:<路径>` 读同一位置；仍读不到编号 → **停止并升级**。
   - 资产组数 = 提交数：单组提交一次；多组循环步骤 5，一提交一资产（docs/git-commit.md（RE-02）§3）。
5. 逐资产生成提交信息并提交
   - 每个资产组执行一次按路径提交，其余组的暂存不受影响：
     ```
     git commit -m '<type>(<scope>): <subject>' -m '<body>' -- <组内全部路径>
     ```
   - 信息格式（细则见 docs/git-commit.md（RE-02））：type 限 feat/fix/docs/refactor/test/build/chore 七类，新资产用 feat、仅文档用 docs、评测用例用 test；scope 取步骤 4 结果；subject 中文祈使句 ≤25 字、结尾不加句号；body 写动机与取舍、不重复 diff 自解释内容、无可写动机时省略第二个 -m；破坏性变更 body 首行写 `BREAKING CHANGE: <说明>`。
   - 提交信息示例（Input/Output 对照）：
     - Input：暂存集 = `skills/atomic/git-sync/SKILL.md`（新增）、`docs/naming.md`（修改）→ 拆两组、两次提交。
     - Output 1：
       ```
       feat(SK-14): 新增 git-sync 原子 Skill

       交付暂存提交推送全链路操作手册；scope 推断与
       一提交一资产纪律对齐 docs/git-commit.md（RE-02）。
       ```
     - Output 2：
       ```
       docs(RE-02): 补充命名规范编号示例

       示例表补充 KB 前缀行，对齐开发计划书编号表。
       ```
   - `git commit` 退出码非 0 → **停止并升级**（不推送）。
6. 推送
   - `git push origin <当前分支>`。
   - 输出含 `Everything up-to-date` → 报告远端已同步，进入步骤 7。
   - 退出码非 0（non-fast-forward、网络、鉴权）→ 报告错误输出并**停止并升级**；不做 pull/rebase/merge，禁止 force-push，保留本地提交待人工处置。
   - 不打任何里程碑 tag；v0.x/v1.0 由甲方在评审通过后打（docs/git-commit.md（RE-02）§3）。
7. 终检
   - `git status --porcelain`：入口 B 输出为空；入口 A 输出不含指定文件（其余变更不属本次范围）。
   - 本次产生提交时：`git log -1 --stat` 核对末条提交的 scope 与文件清单与该资产组一致，多组时 `git log --oneline -n <组数>` 逐条核对；仅推送既有提交时跳过本条。
   - `git status -sb`：本地分支与 `origin/<分支>` 一致，无 ahead/behind。
   - 适用项全过 → 报告成功（含各提交哈希与 scope 清单）；任一适用项不过 → **停止并升级**。

## 验收

- 步骤 7 适用终检项全部通过；`git log origin/<分支>..HEAD` 输出为空（本地提交全部入库）。
- 每条提交信息匹配 docs/git-commit.md（RE-02）：type 属 7 类、scope 为资产编号或目录名、subject 中文 ≤25 字且无句号；一提交一资产，跨资产变更拆分为多个提交。
- 全程未执行 pull/rebase/merge、未 force-push、未打 tag、未提交 dist/ 临时文件与本机配置。
- 无变更且无未推送提交 → 报告结束且不产生提交；无变更但有未推送提交 → 仅执行推送完成入库。
- 回归：evals/ 暂无本 skill 用例，无法回归；改动本 skill 后以双入口各执行一次真实提交流程自测，并留评审记录。
