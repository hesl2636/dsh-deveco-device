# bk_multicore_get_cpu_id 返回 0 导致 L2 cache 初始化死循环

```yaml
---
signature:
  - "arch_l2_cache_init 死循环"
  - "bk_multicore_get_cpu_id 返回 0"
  - "l2_cache_wait_enabled 卡死"
  - "CFSR=0000"
  - "rtos_get_core_id"
chip: bk7259
phase: flash
levels: [L0]
task: validate_flash
arch: [cortex-m55]
sdk_family: [beken-armino]
layer: kernel
verified_on: bk7259
---
```

## 症状
DCACHE 修复后 AP 执行到 `AP:C0`（arch_l2_cache_init 前）卡死，CFSR=0000（NMI 非 HardFault），~1 秒 WWDT 复位循环。

## 根因
`bk_multicore_get_cpu_id` weak 桩返回 0（AP=CPU2）。`arch_l2_cache_init` 用 `rtos_get_core_id() == 2U` 判断（不加 `& 1` mask），0≠2 走 `l2_cache_wait_enabled` secondary 死循环 → WWDT NMI。

## 修复（可直接执行）
`link_stubs.c`：
```c
// 之前：返回 0 → arch_l2_cache_init core_id!=2 → l2_cache_wait_enabled 死循环
// 修复：返回 2（CPU2_CORE_ID）
__attribute__((weak)) uint32_t bk_multicore_get_cpu_id(void) { return 2; }
```

返回 2 后：`rtos_get_core_id() = 2` → `arch_l2_cache_init` 判断 `2 == 2U` → 走 primary `l2_cache_init()`；`portGET_CORE_ID() = 2 & 1 = 0` → SMP core 0。

## 验证
```bash
grep bk_multicore_get_cpu_id device/soc/beken/bk7259/liteos_m/kernel_adapt/link_stubs.c
# 应输出 return 2
```

## 预防
weak 桩返回值必须匹配真实硬件身份。多核芯片 weak 桩必须返回真实 CPU ID（CPU2_CORE_ID=2），不能想当然返回 0。

## 关联
- 前序：DCACHE 配置修复后暴露本问题
- 后续：异常 dump 空桩 + WWDT 禁用 + 诊断桩