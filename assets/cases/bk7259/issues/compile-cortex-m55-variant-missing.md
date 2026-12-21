# cortex-m.yml 缺 cortex-m55 variant：scaffold 拒绝 armv8-m archType

```yaml
---
signature:
  - "cortex-m.yml board_config.variants 缺 cortex-m55"
  - "scaffold 拒绝 cortex-m55 archType"
  - "import_kernel_check.sh ap_detect_arch 不识别 armv8-m"
  - "exit 2 arch detection"
  - "ARCH_CORTEX_M55 已在 Kconfig"
chip: bk7259
phase: compile
levels: [L0]
task: import_kernel
arch: [cortex-m55]
sdk_family: [beken-armino]
layer: profile
verified_on: bk7259
---
```

## 症状
oh-chipadapt-l0 的 `cortex-m.yml` board_config.variants 仅列 cortex-m0/m3/m4/m7，缺 cortex-m55。scaffold 工具 fail-closed 拒绝 cortex-m55 archType，`import_kernel_check.sh` 的 `ap_detect_arch` 不识别 armv8-m → exit 2。

## 根因
cortex-m profile 未铺垫 cortex-m55 variant（需要 board_cpu=cortex-m55 / board_arch=armv8-m / select_kconfig=ARCH_CORTEX_M55 / arch_subdir=cortex-m55/gcc）。但内核 Kconfig 已有 `ARCH_CORTEX_M55`（arch/arm/Kconfig:113）+ ARCH_ARM_V8M + armv8-m，且 `cortex-m55/gcc/NTZ` 目录有完整移植（los_exc.S/los_interrupt.c/los_context.c 等）。

## 修复（可直接执行）
1. scaffold 用 cortex-m4 占位生成骨架（最接近 ARMv7E-M+DSP+FPU）
2. IK 步骤 6 覆写 config.gni：`board_cpu="cortex-m55"`, `board_arch="armv8.1-m.main+fp+dsp"`（GCC -march 完整写法，含 FP+DSP 扩展）
3. IK 步骤 7 修正 `device/soc/bekencorp/BK7259/Kconfig.liteos_m.series`：`select ARCH_CORTEX_M4` → `select ARCH_CORTEX_M55`

## 验证
```bash
grep "board_cpu\|board_arch" device/board/bekencorp/bk7259/liteos_m/config.gni
grep "ARCH_CORTEX_M" device/soc/bekencorp/BK7259/Kconfig.liteos_m.series
```

## 预防
cortex-m.yml board_config.variants 应补 cortex-m55 条目：board_cpu="cortex-m55", board_arch="armv8.1-m.main+fp+dsp", select_kconfig=ARCH_CORTEX_M55, arch_subdir=cortex-m55/gcc。同时检查 cortex-m33 是否也缺（树内有 cortex-m33/gcc 但 profile variants 未列）。

## 关联
- 这是 profile 层的系统性缺失，影响所有 cortex-m55/m33 芯片适配
- skill oh-chipadapt-l0 的 cortex-m.yml 需更新
