# SDK 分析（sdk_analysis）

## 定位

- **做**：读 SDK 文件 → 模块划分 + 目录索引 → 启动特性分析 → 可复用性评估 → 适配模式决策 → 产出 YAML 契约
- **不做**：生成适配代码、编译、烧录、调用设备

## 输入与依赖

- **任务前置**：`create_project` 已完成（目录结构存在，可记录契约路径）
- 从 PROJECT.md 的 TaskContext 读取：

| 字段 | 说明 | 示例 |
|------|------|------|
| `chip` / `vendor` / `arch` | 芯片身份 | `<芯片型号>` / `<厂商>` / `cortex-m4` |
| `chip_sdk_source` | SDK 根目录 | <SDK 路径> |
| `ram_size` / `flash_size` | 内存规格 | 61K / 512K |
| `sdk_startup_policy` | 适配偏好（业务约束） | auto / sdk_required / oh_preferred |
| `multicore` / `target_core` | 核拓扑判定与运行 OH 的适配核（多核芯片时 arch 已为目标核架构） | false / 空 或 true / AP CPU2 cm55 |

> `sdk_startup_policy` 由 task-intake 收集（业务决策），不是本 skill 分析的技术事实。本 skill 综合业务约束 + 技术分析做模式决策。
> 多核芯片（`multicore == true`）时 `arch` 已是运行 OH 的目标核架构、`target_core` 记录判定依据——本任务启动分析以此为准识别引导核/应用核分工，防误把引导核当目标核。

## 产出

最终产物是 `.conductor/contracts/sdk_analysis_<chip>.yml`，承载两条主线的结果：

```
sdk_analysis_<chip>.yml
├── sdk_index           ← 步骤 1：SDK 模块扫描（含 include_deps/problem_files/header_conflicts/cmsis_compat）
├── flash / xip / vtor / clock / log
│                       ← 步骤 2：启动特性
├── startup_code        ← 步骤 3：启动代码可复用性（含 vector_table + weak_mechanism.handlers）
├── linker_script       ← 步骤 4：链接脚本可复用性（含 rom_symbol_files）
├── mode_decision       ← 步骤 5：纯决策结论（startup_mode + linker_mode + conflicts）
└── porting_decision    ← 步骤 6：内核 porting 决策（C 库 / Tick 源 / 驱动编译 / BLE RTOS / heap 符号 / CMSIS-RTOS2）
```

**完整 YAML 字段规范见 [`yaml_schema.md`](yaml_schema.md)**，本文件不重复字段定义。

> 契约**按 section 读取，不要整读**——各 section 由不同任务消费，消费方只读自己要的字段。

---

## 主线 1：SDK 模块划分与目录索引

### 步骤 1：找 sdk_index

**为什么重要**：后续每个任务都要定位 SDK 文件——"时钟驱动在哪""UART 是源码还是库""ROM 符号表在哪"。
没有索引，每个任务都要重新遍历 SDK，既慢又容易漏。

**怎么找**：**先定位目录，再在目录内取文件**——SDK 常有上千文件，`sdk_index` 只需要**适配相关的十几个到二十个**，不逐文件读。

1. **落盘原始事实**（一次，后续全程 grep 复用，**不整读进上下文**）：

   ```bash
   mkdir -p .conductor/sdk_facts
   find <chip_sdk_source> -maxdepth 5 -type d | sort > .conductor/sdk_facts/dirs.txt
   find <chip_sdk_source> -name "*.a" | sort > .conductor/sdk_facts/archives.txt

   # 预编译库符号：nm -A 自带「库:成员:」前缀，一行一个符号，出处不丢
   # 🚨 工具链前缀从 PROJECT.md 的 toolchain 推（arm-none-eabi-gcc → arm-none-eabi-nm；
   #    riscv32-unknown-elf-gcc → riscv32-unknown-elf-nm），不硬编码 ARM 名
   <toolchain 去掉 gcc 后的前缀>nm -A --defined-only $(cat .conductor/sdk_facts/archives.txt) 2>/dev/null \
     > .conductor/sdk_facts/nm_raw.txt
   # 全局强定义符号集合（判定用；弱符号 W/V 不收——弱定义不会造成重复定义）
   awk '$2 ~ /^[TDBR]$/ {print $NF}' .conductor/sdk_facts/nm_raw.txt | sort -u \
     > .conductor/sdk_facts/defined_syms.txt
   ```

   **顺带落盘 arch 来源事实（RISC-V 必查；ARM 只记录）**——SDK 是否自带内核 arch port：

   ```bash
   find <chip_sdk_source> -type d -path "*kernel_liteos_m/arch*" -name gcc 2>/dev/null \
     | sort > .conductor/sdk_facts/sdk_arch_dirs.txt
   ```

   命中即记路径——它决定 IK 的 arch 来源（见步骤 6 的 `arch_source`）与
   `board_cpu` 取值。**区分两种"SDK 带内核"形态**：
   - `porting/` 补丁形态：SDK 在 `third_party/kernel_liteos_m/porting/` 放
     tick/低功耗资产，内核仍取 OH 树——只有 porting 资产可复用
   - 整内核 fork 形态（CH585 式）：SDK 自带完整 `kernel_liteos_m/`——**只取其 arch 目录**（SoC 层编译），内核源码仍用 OH 树（版本/组件对齐）

   | 文件 | 内容 | 用途 |
   |------|------|------|
   | `dirs.txt` | **目录**清单（不含文件） | **定位关键目录**（下一步）——不要用它找文件 |
   | `archives.txt` | **SDK 自己的** `.a` 清单（不含工具链 `libc.a`） | 输入 |
   | `nm_raw.txt` | `库:成员:类型 符号` 原始表 | **排错**：`multiple definition` 时反查是谁定义的 |
   | `defined_syms.txt` | 全局强定义符号集合 | **判定**：成员测试 `grep -qx` |

   同时定 `sdk_index.code_root`——**SDK 的代码根**：包含构建所需源码、库与头的
   目录（相对 `<chip_sdk_source>`；SDK 分发根本身就是代码根时缺省 `""`）。

2. **用 `dirs.txt` 定位关键目录**——**先目录、后文件**：

   ```bash
   grep -E 'lib/(gcc|keil)$|hardware/peripheral$|kernel_liteos_m/porting' \
     .conductor/sdk_facts/dirs.txt
   ```

   目录内文件很少，直接列：

   ```bash
   find <SDK>/<关键目录> -maxdepth 1 -type f | sort
   ```

   | 关键目录（按 SDK 实际命名调整） | 装什么 | 目录内选什么 |
   |------|-------|------------|
   | 启动/链接目录（如 `lib/gcc`） | 启动代码、链接脚本、ROM 符号表 | `*vectors*` / `*.ld` / `sys_*.c` → **startup**（含 ROM 符号表） |
   | 汇编启动目录（如 `lib/keil`） | 汇编版启动 | `startup_*.s` → **startup** |
   | 驱动源码目录（如 `hardware/peripheral`） | 外设 + 时钟/电源驱动 | 按**适配需要**选（uart/gpio/pinmux/spi/…），**不是全要**；时钟驱动常混在这里 → **clock** |
   | `third_party/kernel_liteos_m/porting` | 厂商已做的 OH 内核 porting | tick 源 / 低功耗资产 |
   | 某个 `examples/<demo>/{gcc,keil}` | 构建配置 | **只取一个**代表性 demo 的 `Makefile` / `*.uvprojx` → **toolchain**（其余 `examples/` 归 `misc`） |

   `toolchain` 记录 `scheme_source`（构建入口路径）和 `toolchain_libc`（入口链接的 C 库：`newlib` / `newlib-nano` / `picolibc` / 实际名称）。

3. **只对关键目录内的候选文件读内容**（不是全库每个文件），定三件事：

   - `purpose`：这个文件干什么
   - `type` + `source`：`c`/`asm`/`ld`/`h`… 与 源码 / 预编译库
   - **`needs_compile`：`sources` 只收"必须由我们编译的 SDK 源码"**，三步定：

     1. **派生**——从 SDK 构建配置（`Makefile` 的 `SOURCES` / `CMakeLists.txt` / `*.uvprojx`）
        抄出 SDK 本体源码清单（剔除 `examples/` 与测试模块）；
        未列出的由 ROM 符号表与预编译库提供。协议栈源码的取舍见
        [`import_kernel.md`](../kernel_porting/import_kernel.md) 步骤 4。
     2. **对账**——`needs_compile: false` 的每项，`evidence` 必须指出提供方与命中符号
        （`grep -n "<符号>" <rom .ld>` 或 `grep "<符号>$" .conductor/sdk_facts/nm_raw.txt`）。
        对账集一次建好，全程 grep 复用：
        ```bash
        grep -hoE '^[[:space:]]*[A-Za-z_][A-Za-z0-9_]*[[:space:]]*=' <rom_symbol_files…> \
          | tr -d ' =' | sort -u > .conductor/sdk_facts/rom_syms.txt
        ```
     3. **排除**——Keil/IAR（armasm 语法）不进；与 OH 冲突的 `.c`（重复提供 syscall 的文件）
        记 `problem_files` 的 `action: exclude`。

     > 🚨 不要用源码正则提取符号来判 `needs_compile`——正则分不清定义/调用/条件编译。
     > 🚨 预编译库 U 符号"真缺"不触发编译，只记 notes——引用者可能被 gc-sections
     > 删掉（可达性静态判不了），链接报 `undefined reference` 才编。

4. 8 个模块都不沾的（文档 / 脚本 / 用不上的 `examples/` 子树）→ 归 `misc` 并说明；`misc` 里**可以是目录**（整棵子树不展开）

**判断 / 不要猜**：**按文件内容判归属，不按路径名**——

同一个功能在不同 SDK 里可能落在完全不同的路径下：时钟驱动有的放在
`hardware/peripheral/`（路径写着 peripheral，**功能却是 clock**），有的放在 `drivers/src/`。

**路径名会骗人，读内容。**

> `.conductor/sdk_facts/` 是**原始证据**（大、可复现、只用来 grep）；
> `sdk_index` 是**结构化结论**——结论只进契约，不落 `sdk_facts/`。
> 步骤 2~6 全部复用这批原始事实，不重新遍历 SDK。

字段规范见 [`yaml_schema.md`](yaml_schema.md) 的 `sdk_index` 段。

---

## 主线 2：适配内容分析与模式决策

**依赖顺序**（决定步骤 2~6 的先后）：

```
步骤 2（启动特性）→ 步骤 3（startup_code）→ 步骤 4（linker_script）→ 步骤 5（mode_decision）
步骤 6（porting_decision）与前序并行，只依赖步骤 1 的 sdk_index
```

- 步骤 4 基于步骤 3 的 `reset_handler` 依赖分析（据此区分硬依赖段）
- 步骤 5 基于步骤 3/4 的技术事实 + task-intake 的业务约束（`sdk_startup_policy`）
- 步骤 2 的产出是步骤 3/4 的输入

### 步骤 2：找启动特性（flash / xip / vtor / clock / log）

**看什么**：全部从步骤 1 的 `sdk_index` 定位，**不重新遍历 SDK**——

| 产出 | 去哪找 |
|------|-------|
| `flash` / `xip` / `vtor` | `startup` 模块的 `.ld` |
| `clock` | `clock` 模块 + ROM 符号表 |
| `vector_table` | `startup` 模块的启动代码（归 `startup_code`） |
| ROM 启动函数 | `rom` 模块的 `*rom*.ld`（分散到 `xip.rom_func` / `clock.rom_func`） |
| `log` | `log` 模块 + SDK `examples/` |

每个问题有判断规则，但 LLM 应根据实际 SDK 文件内容自主判断——规则是指导，
不是死板的 if-else。遇到规则未覆盖的情况，基于对架构和 SDK 代码的理解
做出判断，并在 YAML 的 `reason` 字段说明依据。

#### 问题 1：Flash 地址与类型

**为什么重要**：flash 地址决定异常入口处理（cortex-m：VTOR；riscv32：无影响）；
flash 类型决定是否需要启用 XIP。

**看什么**：`startup` 模块的 `.ld` 文件。

**判断**：读 `.ld` 的 MEMORY 段。`ORIGIN == 0x0` → 内部 flash。
有 SPI flash 驱动 → `spi_external`，否则 `internal` 或 `memory_mapped_nor`。

> riscv32 下本问题只判 `flash.type` 与 MEMORY 段（供链接脚本用）；VTOR 相关推理跳过。

#### 问题 2：XIP 需求

**为什么重要**：外部 SPI flash 需 XIP 控制器才能让 CPU 直接执行 flash 代码。

**看什么**：ROM 符号表、SDK 启动代码。

**判断**：`flash.type == internal` → 不需要；`spi_external` → 搜索
`sfs_xip_set`/`flash_enter_xip`/`QSPI_Enable`，有则记录函数名和地址。
`call_timing` 需分析 SDK 启动代码中 XIP 启用的调用位置。

#### 问题 3：异常入口重定位需求（cortex-m 表现为 VTOR）

**为什么重要**（cortex-m）：向量表 VMA 在 RAM 时，VTOR 指向 RAM；
而 RAM 里的向量表要等 SDK 拷贝才就绪——之前发生异常，CPU 从未初始化
内容里取 handler 地址。

**看什么**：SDK `.ld` 的向量表段 VMA。

**判断**：
- **riscv32**：恒 `needed: false`——单 trap 入口 `mtvec` 由启动代码直接写内核
  `HalTrapVector`，无向量表 VMA 问题。`vtor` section 仍照填。
- **cortex-m**：`flash.mapped_at_zero == true` → 不需要。否则看**向量表段的 VMA**：

- **VMA=FLASH** → 不需要处理
- **VMA=RAM** → `needed: true`：向量表会被拷到 RAM，VTOR 必须指向它。记录两件事——
  - `set_timing`：**在 .data/.bss 拷贝之前**（此时若发生异常，VTOR 指向的是未初始化 RAM）
  - `target`：OH 的 Reset_Handler 应让 VTOR 指向的位置——`flash_vector_table` = 指向 FLASH 里的原始向量表
  - 并查 SDK reset_handler 的**拷贝顺序**（`_vectors_loadaddr`→`_vectors` 在哪一步）与是否有 VTOR 写入
- 无法确定时标记 `deferred`

#### 问题 4：时钟源

**为什么重要**：内部 RC 未校准则 UART 波特率严重偏差；tick 定时器频率错则 `OS_SYS_CLOCK` 错。

**看什么**：**全部** ROM 符号表（`*rom*.ld` 常有**多张**——主 ROM 与外设 ROM
分开）+ `clock` 模块驱动。在符号表里按**语义**搜——`clock`/`xtal`/`osc`/`cpm`/`pmu`/`32k`
都试，**命名因厂商而异**。

**判断**：有时钟启动函数 → `needs_startup: true`，记录函数名/地址/频率。
如果 SDK 的 SystemInit 已含时钟启动 → `needs_startup: false`。

**riscv32 特则**：tick 源是核内 CLINT mtime——内核 risc-v arch **自带实现，
板级无需注册**，`tick_source` 填 `core_timer`。`os_sys_clock` 取 mtime 频率
（qemu 实测 10MHz，非 CPU 主频）；地址 `MTIMER`/`MTIMERCMP` 由板级
`asm/soc.h` 提供（见 profile `interrupt.board_glue.soc_defines`）。

**`clock.os_sys_clock` 推导程序**（`tick_source=custom` 时**禁猜**，四步取事实，每步附出处）：

1. **CPU 主频**（从时钟树取，不是数据手册标称值）
2. **tick 定时器时钟域的源选择**：查 `sdk_config` 默认值 + 寄存器 getter。常见三源——内部 RC / 外部 32K 晶振 / 主晶振分频
3. **实际生效源的频率事实**：RC 名义频率 + 校准链 / 分频除法
4. **定时器 API 的单位假设**：读定时器驱动注释

→ 填 `clock.os_sys_clock` + `porting_decision.tick_per_second`。

**两条不变量（判据，两条都要成立）**：

- `os_sys_clock` == tick 定时器的**实际硬件频率**——第 3 步的取值与 tick 注册代码里 `freq` / 分频宏用的是同一个数
- `tick_per_second` **整除** `os_sys_clock`（不整除 → tick 计数漂移）

> **为什么禁猜**：「低功耗定时器就是 32K」和「取内核默认值」都是踩过坑的猜法——
> tick 时钟域往往有**多个可选源**（内部 RC / 外部晶振 / 主晶振分频），
> 默认值与实际生效值可能不同，必须取到**实际生效源**的频率。

> `clock.os_sys_clock` 会被 `generate_kernel_init` 直接用作 `OS_SYS_CLOCK`，错值 → sleep/osDelay 延迟全错。

#### 问题 5：启动镜像布局（cortex-m 表现为向量表厂商专用字段）

**为什么重要**（cortex-m）：厂商专用字段是 ROM bootloader 验证合法性的必要条件。
riscv32 无硬件向量表，但 SDK 启动镜像同样可能有厂商启动头/校验段
（如 WCH 的 boot 配置字），同类分析照做。

**看什么**：`startup` 模块的启动代码（cortex-m：向量表；riscv32：SDK 启动汇编/链接脚本头部段）。

**判断**（cortex-m 主体）：对比标准 Cortex-M 向量表（offset 0x07-0x0A 全为 0）。
有非标准值 → 记录 offset 和值。统计外部中断数量。
riscv32 无系统异常槽位概念，`irq_count` 取平台中断号表。

#### 问题 6：ROM 函数表

**为什么重要**：ROM 内置函数通过函数指针调用，后续任务需知道可用函数及地址。

**看什么**：`rom` 模块的**全部** `*rom*.ld`（主 ROM 与外设 ROM 常分两张，都要解析）。

**判断**：有则解析所有 `符号名 = 0x地址` 行，但**分散落位，没有独立的 ROM section**：

| 产出 | 落点 |
|---|---|
| 符号表**文件**（路径 + 函数数） | `sdk_index.modules.rom.symbol_file` / `description` |
| 符号表**链接方式**（`-T` 等） | `linker_script.rom_symbol_files[]` |
| **启动相关**的 ROM 函数（时钟/XIP/flash/pmu/cpm） | 按用途分散到 `xip.rom_func`/`xip.rom_addr`、`clock.rom_func`/`clock.rom_addr` |

只收启动相关的几个，**不列全部**（ROM 符号表常有上百个函数）。无 ROM 符号表则省略 `sdk_index.modules.rom`。

#### 问题 7：日志通道

**为什么重要**：UART + musl printf 在调度器启动前触发 mutex 崩溃，需特殊处理。RTT 无此问题。

**看什么**：`log` 模块（RTT / printf 重定向）+ **SDK 示例的板级配置**——
UART 实例/波特率/引脚常定义在 `examples/*/src/`（`main.c` 的 `uart_open(...)`、
`sdk_config*.h` 的 `PIN_UART*`、驱动头的 `PINMUX_*_CFG` 枚举）。

**判断**：RTT → `printf_needs_mutex_guard: false`。UART → `true`，需提取
UART 引脚/波特率/pinmux。RTT→false；UART→看 printf 是否调 musl vsnprintf。

**UART 实例/引脚取值：普查全部 demo 取多数一致，不从单个 demo 抄**——
demo 一人一票（内含多配置文件计同票，厂商注释掉的旧值不算），取值与票数记入
`reason`；多数派是先验非保证，`notes` 注明"按板卡实际接线可纠正"。

字段规范见 [`yaml_schema.md`](yaml_schema.md) 的 `flash`/`xip`/`vtor`/`clock`/`startup_code`（含 `vector_table`）/`log` 段。

---

### 步骤 3：找 startup_code

基于步骤 2 的启动特性分析，评估 SDK 启动代码的可复用性。

#### weak 机制检测（关键！——cortex-m 维度；riscv32 见下方注记）

weak 机制是决定 merge 模式可行性的**关键指标**。

| 机制 | 识别特征 | 覆盖方式 | 适合模式 |
|------|---------|---------|---------|
| `pragma_weak` | `#pragma weak Handler = default_func` | 提供非 weak 同名函数 | merge |
| `attribute_weak` | `void __attribute__((weak)) Handler(void)` | 同上 | merge |
| `dot_weak` | 汇编中 `.weak Handler; .thumb_set Handler, Default` | 同上（汇编层） | merge |
| `none` | handler 是强符号 | 必须修改 SDK 文件（patch） | merge 或重写 |

检测方法：读 SDK 启动代码，找所有异常 handler 定义，判断 weak 类型，统计覆盖率（full/partial/none）。

**`handlers[].oh_target` 落笔前逐个 grep 内核 arch 目录验收**——幻觉名要到 GIV 的检查脚本才炸，迟到 3 个节点：

```bash
for t in <候选 oh_target>; do grep -rq "\b$t\b" <kernel_source>/arch/ || echo "幻觉名: $t"; done
```

> **riscv32 无此维度**——单 trap 入口由内核 arch 提供，不存在
> "向量表期望名 ≠ 内核函数名"的覆盖问题。SDK 启动只要 `mtvec` 指向可写、
> 未被锁定，merge/generate 取舍退化为「SDK 启动整体可否复用」。
> weak_mechanism 仍照填（`type: none` + reason 注明 arch），让下游读到确定值。

#### reset_handler 依赖分析

分析 SDK reset_handler 引用的所有符号和段——这些是 .ld 必须提供的。每个拷贝循环 → 对应一个 .ld 硬依赖段。

检查 OH 必需步骤是否在 SDK reset_handler 中存在——**步骤清单按 profile
`startup.steps`**：cortex-m 为（设 MSP / 拷 .data / 清 .bss / 使能 FPU /
调 SystemInit / 调 main）；riscv32 为（设 mstatus.MPP / 关 mie / 写 mtvec /
初始化 gp / **拷 .data（LMA≠VMA 时）** / 清 .bss / 设 sp / `tail main`）。

**特殊步骤的 RAM 副作用**：如果 reset_handler 有直接写 RAM 地址的操作
（非 .data/.bss 拷贝），标记 `ram_side_effect: true`。这类操作在 merge 模式
下可能与 OH 段冲突，linker skill 需据此决定是否加偏移。

#### 编译兼容性评估

两个关键检查：

1. **stack protector 冲突**：`reset_handler` 声明为 `naked` 且 OH 全局注入
   `-fstack-protector-all` 时，canary 在 .data 拷贝前后不一致 → `__stack_chk_fail`。
   标记 `stack_protector_conflict: true`，下游在启动文件的 kernel_module 加
   `cflags = [ "-fno-stack-protector" ]`。
   🚨 **不要用 `configs -= ["//build/lite/config:stack_protector"]`**——
   set_defaults 的 configs 列表不含此 config，`-=` 报 GN "Item not found"。

2. **预编译库依赖**（管**链接**与 **stub**）：
   `reset_handler` 调用预编译库函数且 `source_available: false` → 标记 `precompiled_lib_needed: true`（IK 步骤 5 链接 .a）。
   库内引用但无提供方的符号 → 记入 `precompiled_lib_symbols_to_stub`（GKI 补 stub）。
   🚨 stub 清单必须 `"<toolchain 前缀>"nm <全部预编译库>.a` 实测验证（在任何一个 .a 中有定义即移除），
   不能凭源码目录无定义判断。

字段规范见 [`yaml_schema.md`](yaml_schema.md) 的 `startup_code` 段。

---

### 步骤 4：找 linker_script

基于步骤 3 的 `reset_handler` 依赖分析，评估 SDK `.ld` 的可复用性。

#### 硬依赖段 vs 性能优化段

- **硬依赖段**：reset_handler 拷贝循环引用的段。缺了 → 链接报 undefined reference。
- **性能优化段**：SDK .ld 有但 OH 不依赖的段。**默认保留**（merge 不动 SDK 原版布局）；
  只有实测 RAM 不足时才写 `recommendation: 清空`，且清空方式是注释掉段内那一行、保留段定义让拷贝循环空转。

#### OH 必需段检查

OH 必需段的**架构差异项读 profile**（`linker.sections_keep` / `linker.required_symbols`）；通用项如下：

| OH 必需段 | SDK 通常有无 | 处理 |
|----------|-------------|------|
| .zinitcall（10类×5级） | 无 | 注入（两架构一致） |
| .ARM.exidx（单独段）——**cortex-m 专属** | 可能混在 .text | 修正为单独段 |
| .start.text / .interrupt.*（KEEP）——**riscv32 专属** | 无 | 注入/对齐（HalTrapVector 所在段） |
| .heap（ALIGN 0x40） | 可能 size=0 或符号名不同 | 修改 |
| /DISCARD/ | 通常无 | 注入 |

#### 符号差异分析

对比 SDK 符号名与 OH 期望符号名——**期望集读 profile `linker` 块**。
不同名需添加别名（SDK 原符号保留，别名对齐）。

🚨 **不要产出 `reset_handler → Reset_Handler` 别名**：L0 用 `LOSCFG_USE_SYSTEM_DEFINED_INTERRUPT=0`，内核
`HalHwiInit()` 里 `hwiForm[1] = Reset_Handler` 那一段被条件编译掉，内核不引用该符号；merge 模式入口由
SDK `.ld` 的 `ENTRY()` 决定，加别名反而可能报 `undefined symbol`。

#### RAM 预算计算

算出 `total_ram` / `hard_dependent_overhead` / `performance_overhead_if_kept` / `stack_size` /
`oh_required_size` 五项：

- `stack_size` 取 SDK `.ld` 的 `_system_stack_size` 等原值；若判断可下调（如主栈只在初始化链+ISR 上跑），
  给出目标值并说明依据，下游 `generate_linker_script` 步骤 2g 直接消费。
- 性能段的 `recommendation` 只在满足"保留值 + stack + .data + .bss 已逼近 total_ram"时才写 `清空`，
  否则写 `保留`——它是下游是否动 SDK 性能段的唯一依据。
- `oh_required_size` **查下表得到，不自行估算**；heap 落法按 RAM 档二选一（写进 `oh_heap_strategy`），
  表值在两种落法下含义不同：
  - ≤ 32K：**吃全部余量**（`__heap_end = ORIGIN(RAM) + LENGTH(RAM)`），表值是**下限**，落 `.ld` 的 `ASSERT`；
  - ≥ 64K：**定值**（`_FIXED_HEAP_SIZE`），表值就是 heap 大小，RAM 剩余部分留给静态增长。

**heap 表**（按总 RAM 档查）：

| `memory_regions.ram.length` | `sdk_heap_config.oh_required_size` | `oh_heap_strategy` |
|---|---|---|
| ≤ `0x8000`（32K 档） | `0x5A80` | `bss后全RAM` |
| > `0x8000`（64K 及以上） | `0xA000` | `固定值` |

> 32K 不能定值：六镜像余量 23168~25664，而 singletask 需要 >24.6K、最紧镜像只有 23.1K，定值无解；
> 全余量后各镜像自然够用，`0x5A80` 只作"静态段吃太多"的链接期红线。
> 64K 留余量：堆只要 ~40K，定值后 RAM 还余十几 K，XTS 的 ~8K 静态增量由这块吸收，堆大小不随阶段变。
> merge 模式沿用 SDK 自身的堆模型，表值只作产物侧（map / `arm-none-eabi-size`）的下限校验。

字段规范见 [`yaml_schema.md`](yaml_schema.md) 的 `linker_script` 段。

---

### 步骤 5：找 mode_decision

综合业务约束（来自 task-intake）+ 技术分析（来自步骤 3/4），决策适配模式。

**完整决策树见 [`decision_tree.md`](decision_tree.md)**，此处只概述：

```
读取 task-intake 的 sdk_startup_policy：
  ├─ sdk_required → 强制 SDK-first（merge）
  ├─ oh_preferred → 强制 OH-first（generate）
  └─ auto → 走完整技术决策树
      SDK 启动可用？→ 有 weak 机制？→ 有硬依赖段？
      → generate 或 merge

冲突检测：
  sdk_required + SDK 不可用 → error（阻塞）
  oh_preferred + 有硬依赖段 → error（阻塞）
  sdk_required + 无 weak → warning（需 patch）
  RAM 极度紧张 → warning
```

字段规范见 [`yaml_schema.md`](yaml_schema.md) 的 `mode_decision` 段。

---

### 步骤 6：找 porting_decision

分析 SDK 的内核适配特性，产出 `porting_decision` section。

| 检测项 | 方法 | 产出字段 |
|--------|------|---------|
| C 库 | `sdk_index.toolchain` 为 gcc/mixed 且 `toolchain_libc` 为 newlib 系 → `libc: newlib`（`newlib-nano` → `newlib_variant: nano`，否则 `full`；`libc_source: sdk`）；其余 → `libc: musl`（`libc_source: oh_default`；无法判定则 `unknown`） | `libc` / `newlib_variant` / `libc_source` |
| Tick 源 | grep 注册 API；custom 时确认**实际硬件频率**（禁猜，见问题 4）；SDK 有 `porting/` 即强信号；riscv32 恒 `core_timer`（见问题 4 特则） | `tick_source` + API + 频率 |
| 内核 arch 来源 | 读 `sdk_arch_dirs.txt`：SDK 带 arch 且 rv32* → `sdk`；rv32* 无 → `in_tree`；皆无 → `none`。cortex-m 恒 `in_tree`（规则见 profile） | `arch_source: sdk \| in_tree \| none` |
| 驱动源码编译必要性 | 逐文件标记在**步骤 1** 完成（比对全部 `.a`）；本步骤只做汇总 | `porting_decision.needs_compile_summary.skip_files` |
| BLE RTOS 适配 | grep SDK 头文件是否有 `rwip_schedule_rtos()` 等 RTOS 适配版调度函数 | `ble_rtos_api: true \| false` |
| heap 符号名 | grep SDK .ld 的 heap 段 | `heap_symbols: {addr_symbol, size_symbol, limit_symbol}` |
| CMSIS-RTOS2 适配层 | 检查 `kal/cmsis/` 目录是否有 `cmsis_liteos2.c` | `cmsis_rtos2: true \| false` |
| third_party 模块 | 检查 `third_party/` 子目录是否有被引用的编译单元 | `third_party_modules: [{name, path, needs_copy}]` |

字段规范见 [`yaml_schema.md`](yaml_schema.md) 的 `porting_decision` 段。

---

## 参考文件

| 文件 | 内容 |
|------|------|
| [`yaml_schema.md`](yaml_schema.md) | 完整 YAML 产出规范（12 个区块的字段定义） |
| [`decision_tree.md`](decision_tree.md) | 模式决策树详解（含冲突检测） |
示例覆盖 L0 芯片的主要差异场景，分析新芯片时可参考其判断逻辑和 YAML 结构：

| 文件 | 模式 | 场景 |
|------|------|------|
| [`../../assets/examples/nrf52832.yml`](../../assets/examples/nrf52832.yml) | generate | OH-first，SDK 简单（内部 flash + RTT + 标准 CMSIS） |
| [`../../assets/examples/cst92f42.yml`](../../assets/examples/cst92f42.yml) | merge | SDK-first，SDK 复杂（SPI flash + UART + ROM 函数 + 厂商向量表字段） |
