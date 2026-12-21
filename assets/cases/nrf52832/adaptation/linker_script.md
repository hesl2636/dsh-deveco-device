# nrf52832 linker_script（已跑通）

```yaml
---
chip: nrf52832
task: generate_linker_script
mode: generate
---
```

## 概述

64K RAM / 512K Flash（基址 0x0）单区布局：固定 heap（_FIXED_HEAP_SIZE）+ MSP（_STACK_SIZE）+ 守卫，heap 值与 target_config.h 的 OS_SYS_MEM_SIZE 强联动。

## 路径基准

| 基准 | 路径（worktree 相对） | 复制语义 |
|---|---|---|
| 板级根 | `device/board/nordic/nrf52832/liteos_m/`（链接脚本在其 linker/ 子目录） | **替换** |

## 最终配置与代码

### MEMORY 定义

> 文件：板级链接脚本 `device/board/nordic/nrf52832/liteos_m/linker/`（*.ld）

> 真实快照：`../configs/nrf52832.ld`（以快照/源工程为准，本节为语境说明）

```ld
MEMORY {
    FLASH (rx)  : ORIGIN = 0x00000000, LENGTH = 512K
    RAM   (rwx) : ORIGIN = 0x20000000, LENGTH = 64K
}
```

### 堆栈与守卫

> 文件：同上链接脚本

```ld
_STACK_HEAP_GUARD = 0x800;
_FIXED_HEAP_SIZE = 0xA400;   /* 42K heap */
_STACK_SIZE = 0x2000;        /* 8K MSP */
```

## port-map（复制到其他芯片时必查）

| 项 | 本芯片值 | 复制后须重算依据 |
|---|---|---|
| 目录结构 | 链接脚本位于板级根 linker/（见路径基准） | 新芯片工程目录约定 |
| MEMORY 区间 | FLASH 0x0/512K，RAM 0x20000000/64K | 芯片手册 memory map（基址≠0 的芯片另见 `_generic/oh/build.md`） |
| _FIXED_HEAP_SIZE | 0xA400 (42K) | kernel/liteos-m 卡公式 + 本芯片 .bss/RTT 实测 |
| _STACK_SIZE (MSP) | 0x2000 (8K) | 最深调用链实测（低 RAM 档下限见 kernel/liteos-m 卡栈预算规范） |
| RTT buffer 段 | 4K | 日志通道：UART 芯片此段整个去掉 |
| _STACK_HEAP_GUARD | 0x800 | 保持（溢出保护，芯片无关） |
| heap 与 OS_SYS_MEM_SIZE 联动 | 0xA400 | 与 kernel_init.md 的 OS_SYS_MEM_SIZE 必须同值 |

## 值依据（只读）

RAM 布局（实测，验证 MEMORY/堆栈配置的落地结果）：

```
0x20000000 +------------------+
           | .data            |  ~0.5K
           +------------------+
           | .bss             |  ~5.6K
           +------------------+
           | RTT buffer (up)  |  4K
           +------------------+
           | heap             |  42K (0xA400)
           +------------------+
           | stack (MSP)      |  8K (0x2000)
0x20010000 +------------------+
           总计: ~60.1K / 64K
```

## 关联

- 泛化卡：`_generic/kernel/liteos-m.md`（heap 公式与水位校核方法，本文件 42K 值的推导框架）
