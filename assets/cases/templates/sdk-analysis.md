# {chip} SDK 结构化分析

> **数据来源**：从 `.conductor/contracts/sdk_analysis_{chip}.yml`（sdk_analysis 任务产物，schema 见 `skills/oh-chipadapt-l0/references/prepare/yaml_schema.md`）蒸馏归档，**禁止重新分析**。本文件是新芯片选邻居/预判集成难度的横向对比入口。
> **层级范围**：L0（liteos-m）契约；L2 的 SDK 分析维度不同（dts/defconfig/内核驱动模型），待实例出现再立模板。
> 跑通的集成方案在 `adaptation/`（复制用）；配置宏快照在 `configs/`。

## SDK 概述

| 字段 | 值 |
|---|---|
| SDK / 版本 | <!-- sdk_index.base_path + 顶层 analyzed_at --> |
| toolchain | <!-- gcc / keil / iar / mixed（mixed=两套启动代码，选 GCC 版） --> |
| SystemInit 源码 | <!-- modules.system_init.source_available：false=仅预编译库（列 precompiled_libs） --> |
| ROM 函数库 | <!-- modules.rom：null=无；有则 function_count 个，符号表 symbol_file（-T 链接） --> |
| BLE 源码 | <!-- modules.ble.source_available + depends_on（false=独立 hex 不链接） --> |

## 文件结构

<!-- modules.{startup,system_init,clock,peripheral,ble,rom,log,toolchain,misc} 逐模块 -->

| 模块 | 关键文件 | 用途 |
|---|---|---|
| <!-- 模块名 --> | <!-- files[].path（type：c/asm/ld/h） --> | <!-- files[].purpose --> |

## include 链与兼容性冲突

<!-- peripheral.include_deps[]：header → deps → location -->

| 头文件 | 依赖 | 位置 |
|---|---|---|
| | | |

<!-- header_conflicts[]：SDK 与 OH/musl 同名头冲突；cmsis_compat[]：符号冲突及解决 -->

| 冲突类型 | SDK 侧 | OH 侧 | 影响/解决 |
|---|---|---|---|
| <!-- 头文件/符号 --> | | | |

## 驱动与编译要点

| 要点 | 内容 |
|---|---|
| 所需驱动 | <!-- modules.{clock,peripheral}.files[] 中 source=true 的驱动清单 --> |
| 编译排除 | <!-- problem_files[]：file + issue → action（exclude/stub） --> |
| 重复符号 | <!-- duplicate_symbols[]：symbol → resolution --> |
| 特殊编译选项 | <!-- special_cflags[]：file + cflags + reason --> |

## 启动特性

| 字段 | 值 | 说明 |
|---|---|---|
| flash 映射 | <!-- flash.origin + mapped_at_zero --> | <!-- 非零基址=烧录须 ELF→hex --> |
| XIP | <!-- xip.needed --> | <!-- SPI flash 芯片才有，rom_func@rom_addr --> |
| VTOR 重定位 | <!-- vtor.needed + target --> | <!-- 仅 generate 模式消费；RAM 向量表=有拷贝段 --> |
| 时钟路径 | <!-- clock.default_source → target_source --> | <!-- needs_startup=true 列 rom_func@rom_addr --> |
| 日志通道 | <!-- log.channel + printf_needs_mutex_guard --> | <!-- guard=true：调度器前 printf 有 BusFault 风险，须 bypass --> |

## 启动代码与向量表

| 字段 | 值 | 说明 |
|---|---|---|
| 启动文件 | <!-- startup_code.sdk_file --> | <!-- language：c 还是 asm --> |
| Reset 可复用 | <!-- reset_handler.reusable + naked --> | <!-- naked + -fstack-protector 冲突须处理 --> |
| 特殊步骤 | <!-- reset_handler.special_steps 逐条 --> | <!-- 向量表拷贝/RUN2SF 切换…漏=无法启动 --> |
| 向量表 | <!-- vector_table.reusable + irq_count + sdk_vma --> | <!-- ram=运行时拷贝 --> |
| 厂商专有字段 | <!-- vector_table.special_fields：offset+desc 逐条 --> | <!-- 保留字段=手动重写必漏，merge 的最硬理由 --> |

## 链接脚本依赖

| 字段 | 值 | 说明 |
|---|---|---|
| 可复用度 | <!-- linker_script.reusable --> | <!-- full / partial / none --> |
| 硬依赖段 | <!-- hard_dependent_sections：name + ram_cost --> | <!-- 缺=链接 undefined --> |
| OH 必需段 | <!-- oh_required_sections：name + action + reason --> | <!-- inject/fix/modify --> |
| 符号别名 | <!-- symbol_aliases：sdk 符号 → oh 符号 --> | <!-- 如 __etext→_sidata --> |
| ROM 符号表 | <!-- rom_symbol_files --> | <!-- -T 链接的 .ld 清单 --> |
| RAM 预算 | <!-- ram_budget.remaining_with_merge --> | <!-- total_ram 与 baseline_usage 一并列 --> |

## 适配模式决策

<!-- 原样保留 mode_decision.reason——跨 section 综合推理链，横向对比"为什么这家 generate/那家 merge"的核心证据 -->

| 字段 | 值 |
|---|---|
| startup_mode / linker_mode | <!-- generate 或 merge --> |
| conflicts | <!-- none / warning / error --> |
| 决策推理链 | <!-- mode_decision.reason 全文 --> |

## 内核挂接

| 字段 | 值 | 说明 |
|---|---|---|
| libc | <!-- porting_decision.libc + libc_reason --> | <!-- SDK 定义 _sbrk 类 syscall 时 newlib --> |
| tick 源 | <!-- tick_source + tick_api + tick_frequency --> | <!-- custom 时列 API 与频率 --> |
| heap 符号 | <!-- heap_symbols：addr/size/limit --> | <!-- 链接脚本联动 --> |
| BLE RTOS API | <!-- ble_rtos_api + ble_rtos_schedule_func --> | |
| CMSIS-RTOS2 | <!-- cmsis_rtos2 + reason --> | |
| 第三方模块 | <!-- third_party_modules：needs_copy 项 --> | |

## 与邻居 SDK 对比

<!-- 库内有 ≥2 家族后填；对比维度=源码可得性/厂商字段/预编译库/XIP -->

| 芯片 | 集成关键差异 | 适配模式 | 特殊依赖 |
|---|---|---|---|
| <chip> | | | |

## 家族踩坑补充

<!-- 仅本家族特有、未进 _generic/sdk/<family>.md 的芯片级补充；无则删本节 -->
