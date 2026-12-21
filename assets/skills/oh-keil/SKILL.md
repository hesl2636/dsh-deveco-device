---
name: oh-keil
description: >-
  Convert OpenHarmony L0 (LiteOS-M, Cortex-M) projects into Keil MDK (ARM Compiler 6) .uvprojx projects
  and open them in Keil µVision using the native `oh_keil` DSH tool.
  Use when user mentions: 转Keil, Keil工程, 转MDK, uvprojx, µVision, oh_keil.
---

# OHOS L0 工程转 Keil MDK 工程（`oh_keil`）

使用原生 DSH 工具 **`oh_keil`** 完成 OpenHarmony L0 轻量系统（LiteOS-M + **Cortex-M** 核）到 Keil MDK (AC6) 工程的融合转换与打开。

## 适用范围

- 仅适用于 **L0（LiteOS-M）+ Cortex-M** 核芯片；
- RISC-V（`rv32*`）等非 Cortex-M 架构不支持 Keil 转换，请直接引导使用 `oh_compile` + GCC 构建。
- 转换阶段需要 Windows PowerShell 5.1 Desktop（Windows 原生或 WSL interop）；Linux 原生环境可完成材料暂存与预检。

## `oh_keil(action="convert")` 参数要点

- **首次转换必填**：
  - `out`: OpenHarmony `hb build -f` 生成的编译产物 `out` 目录（含 `build.ninja` 与 `args.gn`）
  - `sdk`: 原厂 SDK 整包目录（包含原厂 Keil `.uvprojx` 工程）
  - `pkg`: OpenHarmony 工作区根目录（含 `device/board`、`device/soc`、`vendor`）
- **条件必填 / 推荐**：
  - `uvprojx`: 原厂 `.uvprojx` 路径或目录（SDK 内含多个 `.uvprojx` 时必填）
  - `proj_name`: 融合后工程名（决定工作副本名，强烈建议显式传入）
  - `workdir`: 工作副本路径（Windows 须本地盘，WSL 须 `/mnt/<盘>/...`，拒绝 UNC 与 WSL ext4 路径）
  - `xts_split`: `auto` | `on` | `off`（可选）
  - `ohos_ref`: 转换脚本拉取 OHOS 核心仓版本，默认 `OpenHarmony-v6.1-LTS`
- **复跑复用**：同一 `workdir` 复跑时，未传入的 `out`/`sdk`/`pkg` 自动复用已暂存材料；材料身份（SDK / 产品 / 厂商）变化时自动重建工作副本（保留 `OHOS/` 与 `converter/`）。

## `oh_keil(action="open")` 参数要点

- `project`（必填）：融合后生成的 `.uvprojx` 绝对路径（通常位于 `<workdir>/keil_project/<proj_name>.uvprojx`）。
- 仅在 Windows / WSL 且本机安装 Keil MDK 5（`UV4.exe`，可用 `DEVECO_UV4_PATH` 覆盖）时可用。

## 交互原则

- 若用户未提供完整的 `out`/`sdk`/`pkg`/`uvprojx`，先通过 **`ask_user_question`** 或对话补齐，不要盲目调用。
- 转换成功后，向用户列出生成的 `.uvprojx`、`.sct` 链接脚本、`reports/适配指导.md` 与转换日志路径，并提示可调用 `oh_keil(action="open", project=...)` 打开工程后按适配指导逐项核对。
