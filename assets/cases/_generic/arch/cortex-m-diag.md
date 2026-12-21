# Cortex-M 架构诊断（移植相关）

```yaml
---
applies_when: {arch: [cortex-m0, cortex-m3, cortex-m4, cortex-m4f]}
levels: [L0]
source:
  - "ARMv6-M / ARMv7-M Architecture Reference Manual（DDI 0419 / DDI 0403）— 指令集、异常模型、系统控制"
  - "Arm Cortex-M0/M3/M4 Technical Reference Manual"
  - "ARM Cortex-M Programming Guide to Memory Barrier Instructions"
verified_on: [nrf52832, fm33lg0, cst92f42]
---
```

## 陷阱签名（附表）

| 签名 | 指向 |
|---|---|
| 汇编期 illegal instruction | M0 用了 M4 指令（指令集分级） |
| PC=0xFFFFFFFE（Lockup） | handler 内二次 fault，常见栈帧写越界（异常模型/故障分级） |
| PC=0x10101010/0x11111111 填充值 | 异常帧被上下文切换代码覆盖（stmia 递增写穿 PSP 帧，见异常模型） |
| 全局变量随机值 | startup 未做 .data 拷贝/.bss 清零（ABI/startup 职责） |
| EXC_RETURN 0xFFFFFFF* 值异常 / INVSTATE | 帧损坏或 LR 被改写（异常模型 EXC_RETURN） |
| 中断触发后死机在 `b .` | handler 未定义（NVIC 使能顺序） |
| packed 缓冲区 cast 成自然对齐 struct 指针后访问，偶发 UsageFault/数据错 | 对齐信息丢失——编译器按自然对齐优化（LDM/VLDR 要求对齐）；改 memcpy 或保持 packed 属性传递（内存模型 pack(1) 契约） |
| 某中断之后所有中断错乱 | 向量表缺项错位（向量表规范） |
| M4F 浮点指令 HardFault | CPACR 未使能 FPU（指令集分级 FPU 行） |
| config.h 中 `LOSCFG_ARCH_ARM_VER "armv7-m"`（M4 芯片） | Kconfig ARCH_CORTEX_M4→V7M 映射缺陷——target_config.h #undef+#define 覆盖为 armv7e-m（Kconfig 架构映射缺陷节） |
| musl + M0 编译报 `selected processor does not support 'stmfd/it ...'` | musl libc 缺口——BUILD.gn 加 M0 排除（操作见 kernel_init §5.1） |
| musl + M0 链接报 `undefined reference to 'memcpy'` | musl libc 缺口——BUILD.gn 排除 + 守卫放行（操作见 kernel_init §5.1） |
| 首次任务切换（Swt_Task）PC=0xCACACACA + Task SP=栈顶-0x44 | TaskContext FPU 帧错配——`__FPU_USED` 未定义（指令集分级 FPU 行） |
| HardFault 静默死循环（编译通过、运行死机且无任何输出） | → 诊断 #1（HardFault_Handler 指向 Default_Handler `b .`） |
| `LOS_Start()` 后无输出、任务不调度 | → 诊断 #2（PendSV_Handler 没跳到 HalPendSV） |
| 异常 handler 用 `b` 跳转，编译通过但异常处理不工作（异常不响应） | → 诊断 #3（`b` 范围 ±16MB 有限，超出跳错地址） |
| PendSV 触发即 HardFault；CFSR=`0x00020000`(INVSTATE)，PSP 异常帧 xPSR T-bit=0 | → 诊断 #4（向量表缺 `.thumb_func`） |
| 编译链接通过但运行死循环（SDK weak 默认生效） | → 诊断 #5（handler 函数名大小写与 SDK weak 不一致） |
| 异常后栈损坏 / HardFault 嵌套 | → 诊断 #6（handler 缺 `__attribute__((naked))`） |
| 链接报 `undefined reference to reset_handler` / `cannot find entry symbol` | → 诊断 #7（链接器 `-e` 符号与 YAML 不匹配，仅 generate） |
| 烧录后死循环在 `__stack_chk_fail`，LR→`reset_handler`，无 UART 输出 | → 诊断 #8（`-fstack-protector-all` 给 naked 启动函数插 canary） |
| 编译通过运行崩溃，堆内存损坏（堆损坏），`.data` 全局变量初值错（运行时全局变量初始值错误） | → 诊断 #9（`.data` 用 `AT(_etext)` → LMA 偏移数百字节） |
| 架构识别错误，musl 选错 string 例程集合 | → 诊断 #10（`board_arch = "arm"` 非合法值） |

## 诊断（调测期症状→根因→修复）

> 调测期高频死机/链接报错的速查。症状 → 根因 → 修复 → 验证命令，10 例取自 generate/merge/linker 三模式与 config 的实板陷阱。

### 1. HardFault 静默死循环（generate）

**症状**：编译通过，运行死机且无任何输出。

**根因**：`HardFault_Handler` 指向 `Default_Handler`（`b .`）而非 `HalExcHardFault`。

**修复**：.S 中 HardFault 槽跳转 `HalExcHardFault`（ldr+bx）：

```asm
.global HardFault_Handler
.thumb_func
HardFault_Handler:
    ldr r0, =HalExcHardFault
    bx r0
```

**验证**：`arm-none-eabi-objdump -t OHOS_Image | grep HardFault_Handler` → 指向 HalExcHardFault。

### 2. PendSV 假死（generate）

**症状**：`LOS_Start()` 后无输出，任务不调度。

**根因**：`PendSV_Handler` 没跳到 `HalPendSV`。

**修复**：.S 中 PendSV 槽用 `ldr+bx` 跳 `HalPendSV`：

```asm
.global PendSV_Handler              /* 🚨 必须到 HalPendSV，否则 LOS_Start 后任务不调度 */
.thumb_func
PendSV_Handler:
    ldr r0, =HalPendSV
    bx r0
```

**验证**：`arm-none-eabi-objdump -t OHOS_Image | grep PendSV_Handler` → 指向 HalPendSV。

### 3. 异常 handler 用 `b` 而非 `ldr+bx`（generate）

**症状**：编译通过，但异常处理不工作。

**根因**：`b HalExcHardFault` 的 Thumb 相对跳转范围有限（±16MB），超出则跳到错误地址。`ldr r0, =HalExcHardFault; bx r0` 无范围限制。

**修复**：用 `ldr r0, =HalXxx; bx r0`：

```asm
HardFault_Handler:
    ldr r0, =HalExcHardFault
    bx r0
```

**验证**：`grep -nE '\bb\s+Hal' startup_<chip>.S` → 应无输出（8 个系统异常 handler 全用 ldr+bx）。

### 4. 向量表缺 `.thumb_func` → INVSTATE HardFault（generate）

**症状**：RTT 停在 `Entering scheduler`，PendSV 一触发就 HardFault；CFSR=`0x00020000`(INVSTATE)，PSP 异常帧 xPSR T-bit=0。

**根因**：handler 缺 `.thumb_func`，GAS 在 `.word Handler` 条目里不设 bit 0 → 取址得偶数地址 → T=0 进 ARM 模式。（`Reset_Handler` 因 `.type` + linker `-e` 自动获得 Thumb bit，其他 handler 不会。）

**修复**：每个异常处理器标签前加 `.thumb_func`：

```asm
.global HardFault_Handler
.thumb_func
HardFault_Handler:
    ...
```

**验证**：`xxd -l 64 -g 4 OHOS_Image.bin`，检查 offset `0x08`~`0x3C` 每个条目的 bit 0=1。

### 5. handler 函数名大小写不匹配（merge）

**症状**：编译链接通过，运行时异常触发后死循环（SDK 的 weak 默认 handler 生效，OH 的桥接版本被忽略）。

**根因**：oh_exception_handlers.c 中的函数名与 SDK weak 定义不一致。例如 SDK 用 `hard_fault_handler`（小写），OH 写了 `HardFault_Handler`（大写）——链接器认为是两个不同函数，SDK 的 weak 版本未被覆盖。

**诊断**（`$SDKFILE` 用 glob 出的启动文件路径，别写死，也别用 `**`，bash 默认不展开）：

```bash
grep -inE "weak|_handler" "$SDKFILE"        # SDK 的 weak 声明（-i 兼容全小写与 WEAK 宏）
grep -nE "^[^/]*\b(void|VOID)\b.*_?[Hh]andler" device/soc/<vendor>/<chip>/liteos_m/kernel_adapt/oh_exception_handlers.c
```

**修复**：从 YAML `startup_code.weak_mechanism.handlers[].name` 读取 SDK 实际使用的函数名，确保 oh_exception_handlers.c 中的函数名完全匹配。

**验证**：`arm-none-eabi-nm OHOS_Image | grep -iE '_handler'` → 桥接函数地址落在 HalPendSV/HalExcHardFault 等（非 SDK null_handler 地址）。

### 6. 缺少 naked 属性（merge）

**症状**：异常触发后栈损坏或 HardFault 嵌套。

**根因**：handler 函数没有 `__attribute__((naked))`，编译器生成 prologue（push 寄存器）和 epilogue（pop 寄存器），破坏硬件保存的异常上下文帧。

**修复**：每个 handler 函数添加 `__attribute__((naked))`：

```c
void __attribute__((naked)) PendSV_Handler(void)
{
    __asm volatile("ldr r0, =HalPendSV\n"
                   "bx  r0\n");
}
```

**验证**：`arm-none-eabi-objdump -d oh_exception_handlers.o | grep -A2 '<PendSV_Handler>'` → 函数体首条即 `ldr`，无 `push` prologue。

### 7. 链接器入口符号不匹配（generate）

**症状**：链接报 `undefined reference to reset_handler` / `cannot find entry symbol`。

**根因**：generate 模式 config.gni 的 `-e` 符号名与 YAML `startup_code.reset_handler.function_name` 不匹配。（merge 模式不会遇到——不设 `-e`，入口由 SDK `.ld` 的 `ENTRY()` 决定，本任务也不碰 `config.gni`。）

**修复**：config.gni 的 `board_ld_flags` 中把 `"-e", "<sym>"` 拆成两项，符号取自 YAML：

```gni
board_ld_flags = [
  "-T",
  "//device/board/<vendor>/<board>/liteos_m/linker/<chip>.ld",
  "-e", "<reset_handler.function_name>",   # 与 .S 的 Reset_Handler 标签 / YAML 完全一致
]
```

**验证**：`arm-none-eabi-readelf -h OHOS_Image | grep Entry` → 入口地址 = Reset_Handler 符号地址。

### 8. stack protector → `__stack_chk_fail`（merge）

**症状**：烧录后设备死循环在 `__stack_chk_fail`，LR 指向 `reset_handler`，无 UART 输出。

**根因**：OH 构建系统对所有 target 注入 `-fstack-protector-all`。SDK `sys_vectors.c` 的 `reset_handler` 是 `naked` 函数，在 .data 初始化前执行。stack protector 给它插入 canary（`__stack_chk_guard` 在 .data 段），.data 拷贝前后 canary 值不一致 → `__stack_chk_fail`。

**修复**：在编译 SDK 启动代码的 `kernel_module` 中添加 `-fno-stack-protector`（仅对此 target 生效，OH 其他代码的栈保护不受影响）：

```gni
kernel_module(module_name) {
  sources = [ "./lib/gcc/sys_vectors.c" ]
  cflags = [ "-fno-stack-protector" ]
}
```

**验证**：`grep fstack-protector out/<product>/<product>/obj/device/soc/<vendor>/<chip>/sdk/*.ninja` 应无输出。

### 9. `.data` 用 `AT(_etext)` → LMA 偏移（linker）

**症状**：编译通过、运行崩溃，堆内存损坏，`.data` 全局变量初值错。

**根因**：用 `AT(_etext)` 时链接器在 `_etext` 之后插入 `.ARM.exidx`，`_etext` 与 `.data` 实际 LMA 差数百字节。
**修复**：`.data` 段用 `> RAM AT> FLASH` + `_sidata = LOADADDR(.data)`：

```ld
_sidata = LOADADDR(.data);
.data : ALIGN(4) {
    _sdata = .;
    *(.data*)
    _edata = .;
} > RAM AT> FLASH
```

**验证**：`arm-none-eabi-nm -n OHOS_Image | grep -E '_sidata|_sdata|_etext'` → `_sidata` == `.data` 的 FLASH 加载地址（非 `_etext`）。

### 10. `board_arch = "arm"`（config）

**症状**：架构识别错误，musl 会选错 string 例程集合。

**根因**：`board_arch = "arm"` 不是合法值。

**修复**：按 Cortex 型号填合法值（profile `board_config.variants`）：`armv6-m`（M0/M0+）/ `armv7-m`（M3）/ `armv7e-m`（M4/M7）。

**验证**：`grep board_arch device/board/<vendor>/<board>/liteos_m/config.gni` → 值为 `armv6-m`/`armv7-m`/`armv7e-m` 之一，非 `"arm"`。

