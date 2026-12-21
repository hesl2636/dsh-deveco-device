# CMake-based SDK 生成头文件：OH GN 无等价机制 → 缺头文件 fatal error

```yaml
---
signature:
  - "partitions_gen.h not found"
  - "ram_regions.h not found"
  - "CONFIG_AP_RAM_ADDR undefined"
  - "MBOX0_INTERRUPT_CTRL_BIT undefined"
  - "CMake configure_file generate_macro"
  - "SDK #include 生成头"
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
SDK 用 CMake 从 CSV/配置文件动态生成头文件（partitions_gen.h, ram_regions.h）和宏定义（CONFIG_AP_RAM_ADDR, CONFIG_AP_RAM_SIZE, MBOX0_INTERRUPT_CTRL_BIT）。OH 用 GN 构建系统无等价生成机制 → SDK 源码 `#include` 这些生成头时 fatal error + 未定义宏。

## 根因
Armino SDK 用 CMake 的 `configure_file` / `generate_macro` 从 `auto_partitions.csv` / `ram_regions.csv` / 中断配置动态生成头文件和宏定义。GN 构建系统没有对应的生成机制，SDK 源码直接引用这些生成产物。

## 修复（可直接执行）
1. `partitions_gen.h` 创建占位（从 auto_partitions.csv 推算分区偏移宏 CONFIG_APPLICATION1_PARTITION_OFFSET 等）
2. `ram_regions.h` 创建占位（从 SA 契约内存布局推算 AP_RAM/FLASH/PSRAM/ITCM/DTCM 基址+大小）
3. SoC BUILD.gn defines 补充缺失宏：`CONFIG_AP_RAM_ADDR=0x38040000` / `CONFIG_AP_RAM_SIZE=0x60000` 等
4. mailbox_driver.c 因 MBOX0/MBOX1_INTERRUPT_CTRL_BIT 宏无法补充（CMake 从中断配置生成）从 sources 排除，deferred 到 driver_adapt

## 验证
```bash
find device/soc/bekencorp/BK7259 -name "partitions_gen.h" -o -name "ram_regions.h"
grep "CONFIG_AP_RAM_ADDR" device/board/bekencorp/bk7259/liteos_m/config.gni
```

## 预防
CMake-based SDK 适配时，扫描 SDK CMakeLists.txt 的 `configure_file`/`generate_macro` 步骤，提前创建 GN 等效占位头 + defines 补充。无法 GN 等效的宏（如中断位）则排除对应源文件并记录 deferred。

## 关联
- 这是 CMake-based SDK 导入到 OH GN 构建的系统性问题
- 泛化：所有用 CMake 构建期生成头文件的 SDK（Armino/Nordic/ST 等）都会遇到
