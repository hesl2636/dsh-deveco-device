# RISC-V 架构诊断（移植相关）

```yaml
---
applies_when: {arch: [rv32imac, rv32imc, rv32imafc]}
levels: [L0]
source:
  - "RISC-V Instruction Set Manual (Volume I: Unprivileged ISA)"
  - "RISC-V Privileged Architecture Specification"
  - "OpenHarmony LiteOS-M 移植指导 — RISC-V arch 目录结构"
verified_on: [ch585, qemu_riscv32]
---
```

> 本卡为 RISC-V 架构唯一卡片（无规范伴生文件），故「已知例外/验证/实例化偏差记录」三段就地保留；其余卡的分工规则见 `templates/spec-card.md`。

## 陷阱签名（附表）

| 签名 | 指向 |
|---|---|
| 中断注册后从不触发 / `LOS_HwiCreate` 返回成功但中断进默认入口，日志无该中断分支 | 注册早于 `LOS_KernelInit`——`HalHwiInit` 重建中断表覆盖已注册句柄（诊断 §8） |
| `csrw mtvec` 执行了但异常仍进旧入口（或机器锁死） | mtvec 被 ROM/前级 boot 锁定（诊断 §1） |
| 首次异常/中断栈指针取 0 即崩 | .ld 漏 `__except_stack_top`/`__start_and_irq_stack_top`（诊断 §2） |
| sdata 访问错乱 / gp 松弛失效 | 漏 `__global_pointer$` 或缺 `.option norelax`（诊断 §3） |
| 大面积 `Arch* undefined` | board_cpu 填非空（诊断 §4） |
| 内核 arch 编译报 `#error`（los_arch_interrupt.h:42-44） | LOSCFG_PLATFORM_HWI_WITH_ARG 未置 1（诊断 §5） |
| 报 `invalid -march option`（march 值实际合法） | 工具链 as/ld 符号链接缺失（诊断 §6） |
| FP 指令即非法指令异常 | ABI 阻塞 ilp32f/ilp32d（诊断 §7） |

## 诊断（调测期症状→根因→修复）

### §1 mtvec 被 ROM/前级 boot 锁定

- **症状**：`los_start.S` 的 `csrw mtvec` 执行了，但异常仍进旧入口，或机器直接锁死。
- **根因**：部分芯片的 ROM bootloader 会锁定 `mtvec`（Hi3861 的 `riscv_init_loaderboot.S:248-249` 有 lock 先例）。锁定后 CSR 写入不报错但不生效。
- **诊断**：merge 模式下读 SDK 启动是否绕开/解锁 mtvec；generate 模式下 JLink halt 后 `reg mtvec` 读出值对照 `HalTrapVector` 地址——不一致即被锁定。
- **修复**：走 SDK 启动（merge）——厂商启动已处理锁定；无法绕开则阻塞回报（不可强行 generate）。
- **验证**：JLink halt 后 `reg mtvec` == `nm` 中 `HalTrapVector` 链接地址。

### §2 漏 __except_stack_top / __start_and_irq_stack_top

- **症状**：首次异常或首次中断时栈指针取 0，立即崩。
- **根因**：内核 arch 直接引用这两个栈顶符号（`los_exc.S:149` `la sp,__except_stack_top`；`los_exc.S:181`/`los_start.S:61` `__start_and_irq_stack_top`），**非板级可选**。.ld 缺定义 → 链接解析为 0 或 undefined。
- **修复**：.ld 补 `__start_and_irq_stack_top`（主/IRQ 栈顶，`ALIGN(0x40)`）+ `__except_stack_top`（异常栈顶，内核 arch 用）。
- **验证**：`nm <elf> \| grep -E '__except_stack_top\|__start_and_irq_stack_top'` 两者均非 0 且落在 RAM 区间。

### §3 漏 __global_pointer$ 或缺 .option norelax

- **症状**：sdata 段全局变量访问错乱 / gp 松弛失效。
- **根因**：gp 初始化指令 `la gp, __global_pointer$` 必须配 `.option norelax`；缺则链接器 relaxation 认为 `la gp` 冗余而将其移除，gp 未初始化 → 后续 sdata 访问错址。.ld 漏 `__global_pointer$` 定义同理。
- **修复**：.ld 设 `__global_pointer$ = . + 0x800`（覆盖 `.sdata`/`.srodata` 窗口，liteos.ld:70）+ 启动汇编 `.option push`/`.option norelax`/`la gp, __global_pointer$`/`.option pop`。
- **验证**：反汇编 `_start` 段确认 `la gp,__global_pointer$` 指令未被松弛移除；`nm` 取 `__global_pointer$` 落在 .sdata±0x800。

### §4 board_cpu 填非空

- **症状**：arch 模块静默不选，只见一堆 `Arch* undefined`（链接期）。
- **根因**：树内 arch 选路要求 `board_cpu == ""` 才进 risc-v 分支（`arch/BUILD.gn:45-47`）。填 `"riscv32"` 等非空值 → modules 为空 → 内核 arch 源码不编译。⚠ board_cpu 非空时 BUILDCONFIG.gn 无条件拼 `-mcpu=<值>`，标准 GCC 不识别厂商核型号值（如 `-mcpu=qingke_v3c` 报 unrecognized argument，ch585 实证）。
- **修复**：分场景——
  - **in_tree**：board_cpu 留空（`""`）+ board_arch=rv32*（第二道门：board_arch 含 rv32i）
  - **sdk（厂商工具链）**：board_cpu 填核型号（如 `qingke_v3c`），走 SoC 层编译 SDK arch
  - **sdk（标准工具链）**：board_cpu / board_arch 都留空，-march/-mabi 由 board_cflags 提供
- **验证**：编译后 `out/.../obj/kernel/liteos_m/arch/risc-v/riscv32/gcc/*.o` 存在（in_tree）；或 SDK arch 源码 .o 存在（sdk）。

### §5 LOSCFG_PLATFORM_HWI_WITH_ARG 未置 1 → #error

- **症状**：内核 arch 编译报 `#error`（`los_arch_interrupt.h:42-44`）——编译期拦截，非运行期。
- **根因**：risc-v arch 硬红线要求 `LOSCFG_PLATFORM_HWI_WITH_ARG=1`，默认为 0（los_config.h:634-635）。
- **修复**：target_config.h `#define LOSCFG_PLATFORM_HWI_WITH_ARG 1`（qemu board/target_config.h:91 实证）。
- **验证**：编译期无 `#error`；`grep LOSCFG_PLATFORM_HWI_WITH_ARG <target_config.h>` = 1。

### §6 invalid -march option（march 值实际合法）

- **症状**：报 `invalid -march option`，但 -march 值（如 rv32imac）本身合法。
- **根因**：gcc 按非前缀名查找 as/ld。deb 布局（`dpkg -x` 解压安装）缺符号链接时，gcc 找不到自己的 as，静默误用宿主 x86 as，报错伪装成 march 非法（误导排障）。
- **诊断**：`<toolchain> -print-prog-name=as` 返回裸 `"as"`（无前缀路径）即错；`"$AS" --version` 出现 x86_64 即误用宿主 as。
- **修复**：在 gcc 私有目录（`usr/lib/gcc/<target>/<ver>/`）建 `as`/`ld`/`ar` 符号链接指向 `<prefix>-as` 等。无 root 路径：`apt download <交叉 gcc 包>` → `dpkg -x <deb> ~/toolchains/<name>/` → 修符号链接 → PATH 写 `~/.bashrc`；GN 的 `board_toolchain_path` 用该 bin 目录绝对路径（ch585 实证）。
- **验证**：`<toolchain> -print-prog-name=as` 返回带前缀路径；`"$AS" --version` 目标架构为 riscv（非 x86_64）。

### §7 ABI 阻塞（ilp32f / ilp32d）

- **症状**：执行 FP 指令即触发非法指令异常。
- **根因**：内核 risc-v arch 无 FP 上下文——两道独立阻塞：① `mstatus.FS` 不使能（asm/soc_common.h:51-55 无 MSTATUS_FS 位）→ FP 指令即非法指令异常；② `TaskContext` 无 f0-f31/fcsr（los_arch_context.h）→ 任务切换丢浮点状态。默认 ABI 为 ilp32f/ilp32d 且走 OH 树内核时即触发。
- **修复**：用软浮点 ABI（`ilp32`）。带 FPU 的核用 ilp32 不受限；SDK 自带整套内核的芯片亦不受限。
- **验证**：`<toolchain> -Q --help=target \| grep -i mabi` 默认为 ilp32（或编译命令显式 `-mabi=ilp32`）；首次 FP 指令不再触发非法指令异常。
- ⚠ **不可通过换 `-mabi` 绕开 SDK 预编译库**——SDK 预编译库按既定 ABI 编译，擅自改 ABI 链接期不匹配（profile `toolchain.abi.note`）。

### §8 LOS_HwiCreate 早于 LOS_KernelInit → 句柄被覆盖

- **症状**：`LOS_HwiCreate` 返回成功，但中断触发后不进注册的 handler（进默认入口 / 静默无响应）；驱动时序上"先注册后初始化内核"的中断全部失效。
- **根因**：驱动在 `LOS_KernelInit` 之前调用 `LOS_HwiCreate` 写入中断句柄表；`LOS_KernelInit` 内 `HalHwiInit` 重建/清空中断表，先注册的句柄被覆盖丢失。
- **修复**：中断注册统一延后到 `LOS_KernelInit` 成功之后（如 `BoardInit` 尾部或首个任务上下文）；SDK 回调里确需早期注册的，改为记录配置、延迟到内核就绪后重放注册。
- **验证**：注册后查询句柄表确认 handler 地址非默认值；实测中断触发进入注册分支。

## 已知例外

- **Nuclei ECLIC 类核**：树内 `nuclei/gcc` 未接线（arch/BUILD.gn:33-36 modules 写死 riscv32/gcc），SDK 亦未带替代 arch 时阻塞——属内核扩展，不在适配范围（profile `supported.blocked_when[eclic_nuclei]`）
- **SDK arch（SDK-first）**：SDK 自带完整中断实现（`g_archHwiOps`/`g_archTickTimer`），向量模型是 SDK 自己的（如 WCH vectored mode `_vector_base|3` + VTF 槽）——不存在"改指内核 HalTrapVector"的动作，注入该符号链接必 undefined；树内 `los_exc.S` 未编译，§1/§2 的内核栈顶符号集随 SDK .ld 走（符号名可能不同，如 CH585 `_eusrstack`，走 merge 别名机制）
- **rv64 / L1+**：本卡仅覆盖 rv32 机器模式（L0）；rv64 或特权模式切换不在范围

## 验证

- `nm <elf> | grep -E '__except_stack_top|__start_and_irq_stack_top|__global_pointer\$'`：三者均非 0、落 RAM
- 反汇编 `_start`：`la gp,__global_pointer$` 未被松弛移除（norelax 生效）
- `reg mtvec`（JLink halt）== `nm` 中 `HalTrapVector` 地址（mtvec 写入生效，in_tree）
- 编译期无 `#error`（HWI_WITH_ARG=1）
- `<toolchain> -print-prog-name=as` 返回带前缀路径（工具链驱动自检）
- `-mabi=ilp32`（软浮点，无 FP 非法指令异常）
- 指纹核对：崩溃时寄存器 magic 值（tp=0x02020202 / sp=0x03030303 / s11=0x04040404 …）定位未恢复寄存器（los_context.c:88-107）

## 实例化偏差记录

（无。架构规范层无芯片偏差；具体实现坑见各芯片 platform/issues）
