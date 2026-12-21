---
name: "drive-adapt-handoff"
description: "把本地工作树里的改动交付到共享上游仓或供应商仓：按上游路径映射贴改动、先 diff 再贴不整文件覆盖、 开分支推送并给出 MR 链接、或产出 format-patch 补丁集。含三个协作仓的推送权限与克隆/断点重试手法。 用户说「推到他们仓库」「给辛洪强提补丁」「开个 MR」「把改动交给同事」「format-patch」 「clone 不动这个大仓」时使用。不编译、不烧录、不直推共享仓 main、不改上游代码语义。"
placeholder: false
---

# drive-adapt-handoff（SK-28）— 把改动交到上游仓

## 用途

本地树和上游仓**不是同一个仓库**：本地代码目录不入版本库，上游是单仓化的 79 仓合一。
本 skill 只做「把哪些文件、哪些行、以什么形式交出去」，并在交付前保证没抹掉别人的改动。

## 输入 / 输出

- 输入：本地工作树路径（例：`code/mh1000_code/luban/luban-lite`）、要交付的改动清单、目标仓与分支名。
- 输出，二选一：

  | 形式 | 产物 | 适用 |
  |---|---|---|
  | 分支 + MR | 上游仓里的 `<前缀>-<主题>-<MMDD>` 分支 + 一个 MR 链接 | 目标仓有写权限、需要评审 |
  | 补丁集 | `code-patches/<repo>/000x-*.patch` + `README.md` 记基线 sha | 目标仓无写权限（供应商仓） |

- 退出码：0 已交付；1 冲突/权限/基线不符（停下报告，不 force）；2 参数错。

## 步骤

1. **定仓与权限**，权限表在 `references/repos.md` §1。三条铁律：

   - 自有仓可直推 `main`；共享仓**只推分支或开 MR**，不直推 `main`。
   - 推之前先 `git fetch`；落后就 `git rebase origin/main`，**绝不 force push**。
   - 身份用本机 `git config user.name/email`，不用供应商账号代签。

2. **克隆（大仓会断）**：

   ```bash
   git clone --filter=blob:none --no-checkout <url> <dir> && cd <dir> && git checkout -f
   # 只要子树时再 sparse-checkout 限定路径；断了重跑，不要 -f 强推半成品
   ```

   HTTPS 没有凭据通道会报 `could not read Username`，一律用 SSH。

3. **路径映射**（本地 → 上游），映射表在 `references/repos.md` §2。同一份文件在两边的相对路径不同，
   按上游路径写，不要按本地布局。

4. **先 diff 再贴**。对每个要改的上游文件：

   ```bash
   git diff --no-index <上游文件> <本地基线副本> | head -40
   ```

   如果上游该文件已经和本地基线不同（别人改过），只应用**自己的补丁块**，不整文件覆盖——
   整覆盖会静默抹掉别人的改动，且提交历史里看不出来。判定：`rg -n '<自己的特征串>' <上游文件>`
   已经命中 → 说明这个改动上游已有，跳过。

5. **改完先自证**：

   ```bash
   git status --porcelain          # 只应有预期的文件
   git diff --stat                 # 行数规模能对上你交付的清单
   ```

   多出来的 `.vscode/`、`compile_commands.json`、`*.log`、`output/` 一律不入库。

6. **提交 + 推分支**：

   ```bash
   git add -A
   git commit -F -            # 提交说明模板见 references/repos.md §3
   git push -u origin <branch>
   ```

   GitCode 的 MR 链接形如
   `https://gitcode.com/<owner>/<repo>/merge_requests/new?source_branch=<branch>`，
   推完直接把链接交给用户，由人点合并。

7. **补丁集路线**（无写权限时）：

   ```bash
   git format-patch <基线sha>..HEAD -o <仓库>/code-patches/<repo>
   ```

   同时在 `code-patches/README.md` 记：基线 sha、补丁清单、`apply.sh <仓库路径>` 复现命令。

## 验收

- `git ls-remote origin` 能看到新分支；上游 `main` 的 sha 与交付前一致。
- `git status --porcelain` 只剩预期文件；`git diff --stat` 规模与交付清单一致。
- 交付说明含三件事：改了什么、板上/构建证据、会踩到哪个开关或引脚。
- 被拒绝（权限/冲突/基线不符）时写清原因与最小下一步，不改用 force。
- `env -u GIT_CONFIG_COUNT -u GIT_CONFIG_VALUE_0 git …` 用于本机偶发的
  `missing config key GIT_CONFIG_KEY_0`（不影响其它机器）。
- 回归：`evals/drive-adapt-handoff/evals.json`。
