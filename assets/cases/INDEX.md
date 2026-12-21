# 芯片适配案例索引

> **三段式**：§1 `_generic/` 索引（泛化路由，对新芯片最先生效）→ §2 芯片索引 → §3 快速检索（含按阶段检索）。
> §1/§2 由 `./scripts/search.sh --index` 从各文件头部字段聚合生成——**数据真源在各文件**（`_generic/` 的 `applies_when:`、`platforms/<chip>.md` 的匹配键、`issues/` 的 `signature:`），晋升即生效、零手工同步。
> 检索架构与设计裁决见 [README.md](README.md) §检索架构。

## 1. _generic 索引

<!-- ./scripts/search.sh --index 生成，勿手改 -->

| 文件 | 谓词 | 出处 |
|---|---|---|
| [`arch/cortex-m-diag.md`](_generic/arch/cortex-m-diag.md) | `{arch: [cortex-m0, cortex-m3, cortex-m4, cortex-m4f]}` | Cortex-M 架构诊断（移植相关） |
| [`arch/cortex-m.md`](_generic/arch/cortex-m.md) | `{arch: [cortex-m0, cortex-m3, cortex-m4, cortex-m4f]}` | Cortex-M 架构规范（移植相关） |
| [`arch/riscv32-diag.md`](_generic/arch/riscv32-diag.md) | `{arch: [rv32imac, rv32imc, rv32imafc]}` | RISC-V 架构诊断（移植相关） |
| [`kernel/liteos-m-diag.md`](_generic/kernel/liteos-m-diag.md) | `{levels: [L0]}` | LiteOS-M 内核移植诊断（L0） |
| [`kernel/liteos-m.md`](_generic/kernel/liteos-m.md) | `{levels: [L0]}` | LiteOS-M 内核移植规范（L0） |
| [`oh/build-diag.md`](_generic/oh/build-diag.md) | `{levels: [L0]}` | OpenHarmony 构建与镜像诊断（L0） |
| [`oh/build.md`](_generic/oh/build.md) | `{levels: [L0]}` | OpenHarmony 构建与镜像规范（L0） |
| [`oh/xts.md`](_generic/oh/xts.md) | `{levels: [L0]}` | OpenHarmony XTS 规范（L0） |
| [`sdk/nrfx.md`](_generic/sdk/nrfx.md) | `{sdk_family: nrfx}` | nrfx SDK 家族规范 |

## 2. 芯片案例库索引

<!-- ./scripts/search.sh --index 生成，勿手改 -->

| 芯片 | 层级 | 架构 | RAM | SDK | 成熟度 | 计数（adpt/cfg/issue） |
|---|---|---|---|---|---|---|
| [nrf52832](nrf52832/platforms/nrf52832.md) | L0 | cortex-m4f | 64K | nrfx | M5 | 4/3/7 |

## 3. 快速检索

| 我要… | 用法 |
|---|---|
| 修一个报错/崩溃 | `./scripts/search.sh --sig "<报错原文>"` → [SIG] 命中读 issues/ 案例文件抄"修复"，grep"验证"确认；无命中 → 换关键词松词再试（案例正文与 _generic/ 陷阱签名可全文命中）→ 仍无命中 → validate skill |
| 在某一阶段搜案例 | `./scripts/search.sh --phase <compile\|runtime\|flash\|xts\|common> [关键词]`——全库同阶段 issues 内检索（无关键词列该阶段清单） |
| 适配新芯片 | `./scripts/search.sh --similar <芯片名或 level=…,arch=…,ram=…[,vendor=…,sdk=…]>`（相同芯片→复用短路；相似→**资格滤网** arch 同 && vendor/sdk_family 同才构成 blueprint 参照、其余只作结构参考；无邻居→§1 谓词命中的 _generic/ 从零写） |
| 沉淀新知识 | 非平凡修复 → issues/（`templates/case.md`，signature 强制——晋升即可 --sig / --phase 检索）；官方文档规范 → `_generic/`（`templates/spec-card.md`，晋升即出现在 §1） |
