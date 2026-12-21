# __ARM_FEATURE_CMSE 未定义：core_cm55.h SAU 宏不可见 → 编译失败

```yaml
---
signature:
  - "SAU->CTRL undefined"
  - "core_cm55.h SAU 宏不可见"
  - "__ARM_FEATURE_CMSE not defined"
  - "armcm55.h include sau.h 失败"
  - "GCC -mcpu=cortex-m55 不自动定义 CMSE"
chip: bk7259
phase: compile
levels: [L0]
task: import_kernel
arch: [cortex-m55]
sdk_family: [beken-armino]
layer: sdk
verified_on: bk7259
---
```

## 症状
`core_cm55.h` 的 SAU 宏（`SAU->CTRL` 等）在 `#if __ARM_FEATURE_CMSE==3` 块内，GCC `-mcpu=cortex-m55` 不自动定义 `__ARM_FEATURE_CMSE` → SAU 宏不可见 → `armcm55.h` include `sau.h` 编译失败（SAU 寄存器未定义）。

## 根因
GCC `-mcpu=cortex-m55` 不自动定义 `__ARM_FEATURE_CMSE`（这是 ARMv8-M Security Extension 的宏，需手动 `-D` 或 `-march=armv8-m.main+cmse`）。但 Cortex-M55 NTZ 路径的 `armcm55.h`/`sau.h` 引用 SAU 寄存器需要此宏。

## 修复（可直接执行）
config.gni `board_cflags` 加 `-D__ARM_FEATURE_CMSE=3`：

```python
board_cflags = [
    "-D__ARM_FEATURE_CMSE=3",
    # ...其他 flags
]
```

让 core_cm55.h SAU 宏可见，只影响 SDK 编译单元（OH 内核不消费 board_cflags）。

## 验证
```bash
grep "__ARM_FEATURE_CMSE" device/board/bekencorp/bk7259/liteos_m/config.gni
# 编译通过，无 SAU 相关错误
```

## 预防
Cortex-M55/M33 NTZ 路径适配时，检查 `__ARM_FEATURE_CMSE` 是否需要手动定义（GCC -mcpu 不自动加）。特别是 SDK arch 头（armcm55.h/sau.h）引用 SAU/TrustZone 寄存器时。

## 关联
- 前置：IK import_kernel 选择 cortex-m55/gcc/NTZ 路径
- 同期：与 timing.c/fault.c Zephyr 依赖问题同属 SDK arch 头编译问题
