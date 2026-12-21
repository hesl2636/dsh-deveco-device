# <chip> 平台档案（platforms/<chip>.md）

> **定位（检索架构）**：本文件 = **头部匹配键（相似度/谓词判定数据源）+ 芯片档案（适配沉淀）**，**不在检索主路径上**——
> 方案复制直达 `adaptation/` + `configs/`；问题修复走 `search.sh --sig` → `issues/`；泛化约束走 `_generic/`。
> frontmatter 被 `search.sh --similar / --list` 后台聚合（人/agent 不必打开正文）；正文是可选参考的档案（差异谱系 / task 去向），非必经。
> 检索架构全文见 [../README.md](../README.md) §检索架构。
>
> 填写规则：frontmatter 只收起步身份字段（状态字段 maturity/xts_baseline/similar_to 等适配推进后按需追加）；工程注记行键 = frontmatter 字段名（一一对应，有增量才设行）。

```yaml
---
chip: <芯片名>
vendor: <厂商>
arch: cortex-m4f              # 匹配键兼 _generic/arch 谓词：cortex-m0/m3/m4f/a53… / risc-v32imac… / xtensa-lx6…
levels: [L0]                  # 适配目标层级——相似度键（权重同 arch，与候选不相交不入榜）+ _generic 谓词判定键
family: <芯片家族名>            # 如 nrf52——datasheet/中断号表同源依据（与 sdk_family 正交）
ram:  {size_kb: 64,  base: 0x20000000}
flash: {size_kb: 512, base: 0x00000000}   # 基址≠0x0 时必须如实填（影响 hex 烧录与链接脚本）
has_fpu: true                 # 显式声明（勿依赖 arch 推导；RISC-V 命名含 f 与否不直观）
has_mmu: false                # L1/L2 匹配键
privilege: thread-handler     # thread-handler / user-kernel（MPU 域隔离）/ el0-el3（TrustZone）
boot_chain: direct-reset      # direct-reset / bootloader / uboot-kernel(L2)
multicore: false              # false / true——核拓扑判定键：true 时 arch 存运行 OH 的目标核架构（task-intake H 类预填；防多核芯片按单核语义入库）
target_core: <AP/CPU2 cm55…>  # 仅 multicore=true 必填：运行 OH 的适配核——task-intake 第 2 轮目标核确认的实测沉淀
tick_source: systick          # systick / pmu-timer-32k…——kernel/liteos-m 卡 OS_SYS_CLOCK 规范的判定键
sdk_family: <nrfx / fm-fl / chipsea…>     # _generic/sdk 谓词
log_channel: <log_channel>     # rtt / uart / semihosting / hilog(L1/L2)——task-intake 预填 log_source
flash_method: <flash_method>  # jlink-swd / vendor-tool / fastboot(L2)…——task-intake 预填 flash_method
jlink_device: <JLink 器件库名>  # 如 nRF52832_xxAA——task-intake 预填 jlink_device（器件库名≠芯片名）
---
```

## 工程注记

<frontmatter 字段的增量——yaml 给不了的：版本号/频率推导/非必然事实。烧录/日志的操作细节归 `../adaptation/validate_flash.md`，此处一行指向。

| frontmatter 字段 | 增量注记 |
|------|------|
| tick_source | <晶振/内部 RC + 频率推导，如"外部 32M×2 → OS_SYS_CLOCK=64M"> |
| sdk_family | <SDK 名称与版本——相同芯片复用短路的环境锚点> |
| （环境版本） | <OH 版本 / 工具链版本——复用短路对照项；不确定时标 TODO 待补> |
| flash_method | <烧录器与设备名一行；命令与坑见 `../adaptation/validate_flash.md`> |
| log_channel | <主备通道一行；采集顺序与缓冲见 `../adaptation/validate_flash.md`> |
| arch | <编译约束（仅当有可言说的增量时）> |
| ram / flash | <仅当有非显然事实时，如"实际 62512B 非整 61K"> |

## 差异谱系（档案：本芯片 vs 其邻居）

<适配完成时沉淀的差异记录。注意：它**不是**复制路标——新芯片抄本芯片时的差异重算靠 adaptation 的 port-map（task 内字段级）；本表的价值是**差异谱系链**——下一块芯片选邻居时追溯"库内芯片间差在哪"。>

| 维度（frontmatter 字段） | 邻居值 | 本芯片值 | 差异影响 |
|---|---|---|---|
| <字段名> | <值> | <值> | <一句话> |

## task 去向（档案：目录语义空白的填补）

<回答"ls adaptation/ 看不到的问题"——缺的 task 为什么缺。覆盖 templates/README.md §5 任务清单全部知识型任务，四态：有 / 并入 / 无需 / ⚠欠沉淀。>

**命名契约**：首列 = 完整 DAG 任务名（`generate_linker_script`，非短名 `linker_script`——消费方按 DAG 名查表，短名查无此行）；缺行视同 ⚠欠沉淀。跨芯片指引只允许指向 `_generic/`（谓词命中）或带"抄结构"限定词——集成模式与 API 家族不可跨厂迁移。

| task | 去向 |
|---|---|
| <task> | 有（目录内） |
| <task> | 并入 `../adaptation/<task>.md`（如 board.c 进 kernel_init） |
| <task> | 无需·无边际知识，结构参考 `_generic/sdk/` 家族卡 |
| <task> | ⚠ 欠沉淀·适配了但未成文，待补 `../adaptation/<task>.md` |
