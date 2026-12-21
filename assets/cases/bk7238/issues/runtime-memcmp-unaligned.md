# 进入app后非对齐地址的字访问触发 data abort，导致反复重启
---
signature:
  - "data abort pc=memcmp"
  - "r1 非 4 字节对齐"
  - "LOSCFG_ARCH_UNALIGNED_EXC ARM9"
  - "arm9_enable_alignfault"
chip: bk7238
phase: runtime
levels: [L0]
task: validate_flash
arch: [arm9]
sdk_family: [beken-beken378]
layer: kernel
verified_on: bk7238
---

# ARMv5TE 非对齐 memcmp：LOSCFG_ARCH_UNALIGNED_EXC 需置 y 走字节比较

## 症状

OH bootstrap 期间 data abort，pc=memcmp，r1 为非 4 字节对齐地址；设备复位循环或停在异常。

## 根因

entry_main 调用 arm9_enable_alignfault() 打开 CP15 对齐检查；ARMv5TE 没有硬件非对齐 LDR 支持。
musl 移植的 memcmp 在未定义 LOSCFG_ARCH_UNALIGNED_EXC 时走 uint32/uint64 字比较路径。
对齐检查打开后，非对齐地址的字访问触发 data abort。

## 修复（可直接执行）

vendor/beken/bk7238/kernel_configs/debug.config 增加：
  LOSCFG_ARCH_UNALIGNED_EXC=y
clean 编译（target_config.h/内核配置改动增量构建不追踪）。

## 验证

~~~bash
grep -n "LOSCFG_ARCH_UNALIGNED_EXC" vendor/beken/bk7238/kernel_configs/debug.config
# 应为 y
# 重新烧录后 bootstrap 不再在 memcmp 处 data abort，日志继续到 T1/T2
~~~

## 预防

为 ARMv5TE 这类无硬件非对齐支持的核开启 UNALIGNED_EXC，使 musl 字符串函数走字节路径；注意 target_config.h/内核配置修改需 clean 编译才生效。Cortex-M 语义相反（该宏会置 CCR.UNALIGN_TRP），不要照搬。

## 关联

- 对照：_generic/kernel/liteos-m-diag.md 诊断 UNALIGNED 是 Cortex-M 关闭该宏；本案例是 ARM9 打开该宏，语义相反。
- 后续：bk7259 在开启后还暴露 musl memcmp 汇编字节计数 bug（不同芯片、不同根因）。
