# Kconfig PLATFORM_QEMU choice 默认 CM7 污染 CM55 适配

```yaml
---
signature:
  - "config.h 残留 CM7 宏链"
  - "LOSCFG_PLATFORM_QEMU_ARM_VIRT_CM7=y"
  - "CM55/CM7 宏冲突"
  - "debug.config 未显式选 PLATFORM_QEMU choice"
  - "Kconfig choice 默认值 CM7"
chip: bk7259
phase: compile
levels: [L0]
task: generate_kernel_init
arch: [cortex-m55]
sdk_family: [beken-armino]
layer: kernel
verified_on: bk7259
---
```

## 症状
vendor 层 `debug.config`（Kconfig）未显式选择 `LOSCFG_PLATFORM_QEMU_ARM_VIRT_CM55=y`，Kconfig PLATFORM_QEMU choice 默认选 CM7 → config.h 残留 CM7 宏链（LOSCFG_PLATFORM_QEMU_ARM_VIRT_CM7=y 等）→ 编译期 CM55/CM7 宏冲突或条件编译路径错误。

## 根因
内核 Kconfig 的 PLATFORM_QEMU choice 有多个选项（CM0/CM3/CM4/CM7/CM55），choice 默认值是 CM7（非 CM55）。vendor 层 debug.config 只设了 SOC/BOARD/ARCH 宏，未显式选 PLATFORM_QEMU choice → Kconfig 用默认 CM7。

## 修复（可直接执行）
`vendor/bekencorp/bk7259/kernel_configs/debug.config` 补 `LOSCFG_PLATFORM_QEMU_ARM_VIRT_CM55=y`（显式选 CM55，覆盖 choice 默认 CM7）。

## 验证
```bash
grep "LOSCFG_PLATFORM_QEMU_ARM_VIRT_CM" vendor/bekencorp/bk7259/kernel_configs/debug.config
grep "LOSCFG_PLATFORM_QEMU_ARM_VIRT_CM" out/bk7259/bk7259/config.h
# config.h 应只有 CM55，无 CM7
```

## 预防
vendor 层 debug.config 创建时，检查内核 Kconfig 的所有 choice 项（特别是 PLATFORM_QEMU choice），显式选择与本芯片 arch 匹配的选项。cortex-m55 芯片必须显式 `LOSCFG_PLATFORM_QEMU_ARM_VIRT_CM55=y`。

## 关联
- 前置：IK 内核导入选择 ARCH_CORTEX_M55
- 同期：GKI generate_kernel_init 生成 debug.config 时应检查所有 Kconfig choice
