# RTT LOCK 用 __get_PRIMASK 导致链接失败

```yaml
---
signature:
  - "undefined reference to `__get_PRIMASK`"
  - "undefined reference to `__set_PRIMASK`"
chip: nrf52832
phase: compile
levels: [L0]
task: generate_kernel_init
arch: [cortex-m]
sdk_family: []
layer: sdk-glue
verified_on: nrf52832
---
```

## 症状

链接期 `undefined reference to __get_PRIMASK` / `__set_PRIMASK`，来源 SEGGER_RTT_Conf.h。

## 根因（≤3 行）

`__get_PRIMASK()`/`__set_PRIMASK()` 是 CMSIS 内联函数（定义在 core_cm4.h/cmsis_compiler.h），但 `SEGGER_RTT_Conf.h` 通常不包含 CMSIS 头文件 → 编译单元内无原型、链接期无符号。

## 修复（可直接执行）

LOCK/UNLOCK 改用内联汇编（无 CMSIS 依赖）：

```c
#define SEGGER_RTT_LOCK()   { \
    unsigned int LockState; \
    __asm volatile ("mrs %0, primask" : "=r" (LockState) :: "memory"); \
    __asm volatile ("cpsid i" ::: "memory");
#define SEGGER_RTT_UNLOCK() __asm volatile ("msr primask, %0" :: "r" (LockState) : "memory"); }
```

## 验证

`grep "__get_PRIMASK" device/board/.../src/rtt/SEGGER_RTT_Conf.h` → 无输出；链接通过。

## 预防

RTT 配置文件头不依赖 CMSIS。

## 关联

- 泛化：任何"独立 SDK 配置头引用 CMSIS 内联函数"的场景同型（SEGGER RTT / 厂商库 conf 头）
