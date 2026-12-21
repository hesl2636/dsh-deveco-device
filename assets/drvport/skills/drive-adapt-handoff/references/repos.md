# 共享仓清单、路径映射与提交说明模板

## 1 三个协作仓的权限

| 仓 | 地址 | 权限 | 做法 |
|---|---|---|---|
| 本仓（文档/脚本/补丁） | `gitcode.com/ouyang_romaing/HongMengLite` | 自有 | 直推 `main` |
| skill 资产仓 | `gitcode.com/gcw_xMTB3PXk/hmtoB_harness_assets` | 共享，**自己建的 skill 可随意改** | 自建 skill 直推 `main`；改别人的先开分支 |
| 驱动适配共享仓 | `gitcode.com/xinhongqiang/drive_adapt_demo` | 共享，79 仓合一 | **只推分支或开 `main` 的 MR**，不直推 `main` |

补充事实：

- 资产仓远端必须用 SSH；HTTPS 没有凭据通道，会 `could not read Username`。
- 资产仓有队友在推，推前 `git fetch`，落后 `git rebase origin/main`（不要 force）。
- 供应商私有仓（`cooperation-team-L0UI`、`wuhan-qinghong-smart-numbers`）只有读权限，
  改动一律走 `format-patch` / `git bundle` 交付，不尝试 push。
- 供应商令牌由 `$HOME/.local/bin/gitee-credential` 作为 git credential helper 喂给 git，
  不写进脚本、日志、argv，不打印。

## 2 路径映射（本地 → 上游）

| 本地 | 上游 `drive_adapt_demo` |
|---|---|
| `code/mh1000_code/luban/luban-lite/bsp/…` | `luban/luban-lite/bsp/…` |
| `code/mh1000_code/luban/luban-lite/target/…` | `luban/luban-lite/target/…` |
| `code/mh1000_code/luban/luban-lite/kernel/…` | `luban/luban-lite/kernel/…` |
| 本仓 `docs/reports/<日期_主题>/` | `docs/reports/<日期_主题>/` |
| 本仓 `code-patches/<repo>/` | 不映射（交付用补丁集本身，不入上游） |

上游仓是单仓化结构：第 1 个 commit 是 79 个上游仓的原始代码，`UPSTREAM_REPOS.tsv` 记录各仓地址与 commit。
`main` 之外的改动都在后续提交里，所以**比对基线要取 `main` 当时的 sha**，不要用供应商仓的 sha。

## 3 提交说明模板

```text
drvport(<范围>): <一句话改动>

<为什么改：现象 + 根因，一两句>

- <文件>: <改了什么>
- <文件>: <改了什么>

板上证据（<板卡> / <镜像名>）：
- <命令> → <关键输出>

注意：<会踩到的开关/引脚/前置条件>
```

要点：

- 「为什么改」写现象和根因，不写「优化代码」这类空话。
- 每条板上证据都带命令和原文片段，方便别人复现。
- 已知坑必须写进提交说明：别人合并后踩同一个坑会找不到原因。

## 4 常用命令

```bash
# 只取子树、避免整仓 14 GB
git clone --filter=blob:none --no-checkout <url> w && cd w \
  && git sparse-checkout set luban/luban-lite/bsp luban/luban-lite/target \
  && git checkout -f

# 权限自检（不会真的创建分支）
git push --dry-run origin HEAD:refs/heads/<branch>

# 补丁集
git format-patch <基线sha>..HEAD -o <仓库>/code-patches/<repo>

# 本机偶发 git 配置报错
env -u GIT_CONFIG_COUNT -u GIT_CONFIG_VALUE_0 git status
```

## 5 失败处置

| 现象 | 处置 |
|---|---|
| `permission denied (publickey)` | 换 SSH key（`$HOME/.ssh/id_ed25519_gitcode`），或该仓无写权限 → 改走补丁集 |
| `! [rejected] non-fast-forward` | `git fetch && git rebase origin/main`，**不 force** |
| `early EOF` / clone 中断 | 重跑；或 `--depth`/`--filter` 缩小后补取 |
| 上游该文件已含我的改动 | 跳过该文件，提交说明里注明「上游已包含」 |
| 基线 sha 与预期不符 | **停止并升级**：把两边 sha 交给用户裁决，不自行 rebase 上游历史 |
