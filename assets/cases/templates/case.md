# <一句话案例标题>

> 复制此模板创建新案例（落 `{chip}/issues/{phase}-{kw1}-{kw2}.md`，两个关键词概括核心症状）。只存 skill 未覆盖的问题。案例是**速查卡不是文章**：签名强制、根因限 3 行、修复必须可直接执行、验证必须可 grep。
> 库结构总览见 [README.md](README.md)；本模板服务核心一（快速修复）——检索入口是 `search.sh --sig` 直扫 signature（本卡晋升即生效，无需维护任何索引表）。

```yaml
---
signature:                       # 检索键（强制）：报错原文关键片段 / 崩溃特征值，数组，命中任一即可
  - "multiple definition of `XXX_IRQHandler`"
  - "undefined reference to `yyy`"
chip: <芯片名>                    # 归属芯片文件夹（文件名已含 phase 前缀，frontmatter 冗余存储供检索）
phase: compile                    # compile / runtime / flash / xts / common（与文件名前缀一致）
levels: [L0]                      # L0 / L1 / L2
task: <发现此问题的 task 名>       # DAG 原子任务名（import_kernel / generate_kernel_init / xts_config…）
arch: [cortex-m]                  # 泛化范围：cortex-m / cortex-a / risc-v / xtensa（跨架构可多标）
sdk_family: []                    # 若根因绑定 SDK 家族：nrfx / fm-fl / chipsea…
layer: sdk-glue                   # 归因层：kernel / build / linker / sdk-glue / driver / flash / env / xts / memory
verified_on: <芯片名>             # 证据链：在哪些芯片上验证过（单芯片案例 = chip 本身；跨芯片复现后追加）
---
```

## 症状
<问题表象：报错原文 / 日志片段 / 崩溃地址。粘贴原文，不转述。>

## 根因
<为什么发生：技术原因分析>

## 修复（可直接执行）
<具体改了什么：diff / 命令 / 具体值。不写叙述性文字。>

## 验证
<怎么确认修好：1 条 grep / 1 条日志特征。>

## 预防
<检查项/约束，一句话。若可泛化，进对应 `_generic/` 文件（verified_on 回填本芯片）。>

## 关联
- 泛化：根因跨芯片/绑定架构或 SDK 家族 → 若有对应 `_generic/` 文件（`verified_on` 回填本芯片）
- skill 覆盖检查：skill 已记录此问题 → 不应存在于 cases（案例库是 skill 补集）
