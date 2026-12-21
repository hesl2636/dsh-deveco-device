# GLS 链接脚本修复链：C 预处理指令 + IRAM/RAM 共址

```yaml
---
signature:
  - "ld: syntax error"
  - "#if CONFIG_SPE"
  - "bk7259_ap_bsp.ld"
  - "copy_table"
  - "zero_table"
  - "IRAM"
  - "ORIGIN=0x2C180000"
  - ".data at 0x2c180400"
  - "copy[0].src != copy[1].src"
  - "discarded section referenced"
  - ".iram"
chip: bk7259
phase: compile
levels: [L0]
task: validate_compile
arch: [cortex-m]
sdk_family: [beken-armino]
layer: linker
verified_on: bk7259
---
```

## 问题一：SDK .ld 含 C 预处理指令 → ld syntax error

### 症状
`ld: bk7259_ap_bsp.ld:454: syntax error`——.ld 文件含 `#if CONFIG_SPE` 等 C 预处理指令。

### 根因
SDK .ld 含 C 预处理指令（#if/#else/#endif/#include/#define），SDK 用 CMake 在构建期预处理（gcc -E -P）。OH 构建系统直接将 .ld 传给 ld，不经过预处理器。.ld include 的 ram_regions.h / partitions_gen.h 是 CMake 构建期生成的文件，OH 中不存在。

### 修复（可直接执行）
1. 预处理生成 _out.ld（GN action preprocess_ld.py 产物）：
```bash
arm-none-eabi-gcc -E -P -x c -I<include_paths> bk7259_ap_bsp.ld -o bk7259_ap_bsp_out.ld
```
2. SoC BUILD.gn 的 -T 指向 bk7259_ap_bsp_out.ld
3. 创建 partitions_gen.h 空 stub、ram_regions.h 手动填内存区域值、sdkconfig.h 补 defconfig 值

### 验证
```bash
grep -c '^#if\|^#include\|^#define' out/bk7259/bk7259/bk7259_ap_bsp_out.ld
# 应输出 0（预处理后无 C 指令）
```

### 预防
检查 SDK .ld 是否含 C 预处理指令（grep '^#if\|#include' *.ld）。若含，必须预先生成预处理版本。检查 .ld include 的头文件是否为构建期生成。

## 问题二：IRAM 与 RAM 共址 → .iram 推偏 .data 地址

### 症状
copy/zero table 二进制对比（镜像头部 idx17-20）：异常镜像 .iram 段 960B（hal.sys_hal.o 0x320 + bk7259_ap_driver.interrupt.o 0x90），.data 从 0x2c180000 推到 0x2c180400，`copy[0].src != copy[1].src`；参考镜像 copy[0].size=0，`copy[0].src==copy[1].src`，.data dst=0x2c180000。

### 根因
链接脚本 MEMORY 块中 IRAM 和 RAM 均为 ORIGIN=0x2C180000（共址）。.iram output section 的 `*(.iram)` 收集器将 SDK HAL 函数（标记 `section(".iram")`）放入 RAM 地址 0x2c180000，.data 紧随其后从 0x2c180400 开始。ld 自动为 .iram 生成 copy table 条目（LMA 在 Flash/VMA 在 RAM），导致 `copy[0].src != copy[1].src`。

### 修复（可直接执行）
修改 device/soc/beken/bk7259/sdk/middleware/soc/bk7259_ap/bk7259_ap_bsp.ld（源文件；编译时 GN action preprocess_ld.py 预处理为 bk7259_ap_bsp_out.ld）：
1. .iram output section 移除 `*(.iram)` `*(.iram.*)` 收集器（保留段壳 `__iram_start__`/`__iram_end__` 符号，size=0）
2. .text section 添加 `*(.iram)` `*(.iram.*)` 收集 orphan .iram input sections（从 FLASH XIP 执行，避免 discarded section referenced 链接错误）
3. .ramcode 移除 `. = . + SIZEOF(.iram)` 预留空间（.iram 为空不再需要 RAM 空洞）

### 验证
```bash
arm-none-eabi-objdump -h out/bk7259/bk7259/OHOS_Image | grep iram  # .iram size 应为 0
arm-none-eabi-nm out/bk7259/bk7259/OHOS_Image | grep _sdata       # _data_dst 应为 0x2c180000
# copy[0].src==copy[1].src，.data dst=0x2c180000，.iram size=0
```

### 预防
链接脚本 MEMORY 块检查：IRAM 与 RAM 是否共址（ORIGIN 相同）。若共址，.iram 性能段必须清空或使用独立 IRAM 地址。copy/zero table 二进制对比是验证内存布局的金标准。sdkconfig.h 和 .ld 不是 ninja 依赖（源文件，GN action 预处理为 _out.ld），修改后必须 `rm -rf out/bk7259` 全量重建。

## 关联
- 两问题同属 GLS 链接脚本修复链：问题一（预处理）解决后暴露问题二（内存布局）
- 泛化：所有使用 CMake 预处理 .ld 的 SDK 导入到 OH GN 构建时均会遇到问题一；SDK 有 IRAM 性能段且与 RAM 共址的芯片均会遇到问题二
