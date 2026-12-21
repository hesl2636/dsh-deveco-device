---
signature:
  - "HardFault in OsMemListDelete"
  - "system_init_run2sf srand malloc __wrap__malloc_r LOS_MemAlloc OsMemListDelete"
  - "CFSR=0x00008200"
chip: cst92f42
phase: runtime
levels: [L0]
task: validate_flash
arch: [cortex-m]
sdk_family: []
layer: memory
verified_on: cst92f42
---

# malloc 被 --wrap 重定向到 LOS_MemAlloc 但在 LOS_MemInit 之前调用导致 HardFault

## 症状

设备启动时 HardFault in OsMemListDelete: `ldr r3, [r2, #12]` where R2=0x27F9BAE2 (garbage)。CFSR=0x00008200 (PRECISERR+BFARVALID+FORCED)，BFAR=0x27F9BAE2。调用链：reset_handler->system_init_run2sf->srand->malloc(24)->`__wrap__malloc_r`->LOS_MemAlloc->OsMemAlloc->OsMemListDelete->BusFault。

## 根因

SDK ROM 的 system_init_run2sf（reset_handler 在 main() 之前调用）内部调 srand->malloc(24)。
--wrap=_malloc_r 将 malloc 重定向到 LOS_MemAlloc，但 LOS_MemInit 尚未执行（在 main()->osKernelInitialize() 中才调用）。
内存池 0x20002900 全是未初始化垃圾，空闲链表指针 0x27F9BAE2 导致 BusFault。

## 修复（可直接执行）

1. 在 reset_handler 中 system_init_run2sf() 之前调用 `LOS_MemInit(&__heap_start, &__heap_end - &__heap_start)` 提前初始化堆
2. 在 system_init_run2sf() 之后、main() 之前清零 `g_poolHead`（LOS_MemInit 全局池链表头），避免 OsMemSystemInit 第二次 LOS_MemInit 检测 pool conflict 返回 -1

## 验证

重烧后串口日志无 `OsMemListDelete` / `CFSR=0x00008200`，出现内核初始化输出（main() 已到达）。
（后续复核：`[B1]→[K1]→[KE]→[S1]→[SE]→[T2]` 全通，修复持续有效；实现落在 `device/soc/chipsea/cst92f42/liteos_m/kernel_adapt/pre_main_init.c` + `sdk/lib/gcc/sys_vectors.c` 的 2 行 hook，`g_preMainHeapInitRet` 留痕判据 0=成功。）

## 预防

适配带 --wrap=_malloc_r 的芯片时，检查 SDK ROM 代码在 main() 之前是否有 malloc/calloc 调用路径。如有，必须在 reset_handler 中提前调用 LOS_MemInit，并在 SDK ROM 代码执行完毕后清零 g_poolHead 避免 double-init 冲突。

## 关联

- 泛化：根因绑定 --wrap=_malloc_r + SDK ROM pre-main 调用模式，`_generic/oh/build.md` 提及 `__wrap` 机制，`_generic/kernel/liteos-m.md` 提及勿混用裸 malloc
- skill 覆盖检查：skill 未覆盖此问题（not_covered）——oh-chipadapt-l0 import_kernel.md 提及 --wrap=_malloc_r 但未提及 pre-main malloc 调用风险