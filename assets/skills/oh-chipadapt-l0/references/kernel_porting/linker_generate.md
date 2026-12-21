# generate 模式：链接脚本全新生成

> 对应 `mode_decision.linker_mode: generate`，由 [linker_script.md](linker_script.md) 按 `linker_mode=generate` 路由进入。
>
> **两架构同构工作流**（MEMORY → 段序 → zinitcall → data/bss/heap/stack），骨架按 arch 分节：cortex-m 用下方既有骨架；riscv32（rv32*）用「RISC-V 骨架」节。架构差异值（符号集/段名/对齐/入口）见 profile `linker` 块（[`../../arch/cortex-m.yml`](../../arch/cortex-m.yml) / [`../../arch/riscv32.yml`](../../arch/riscv32.yml)）；符号契约见文末共享节。

## 前置（开始前必须成立）

| 项 | 要求 |
|----|------|
| 前序任务 | `create_project` 已完成（三层骨架存在） |
| YAML | `linker_script.memory_regions` / `linker_script.sdk_heap_config` 可读 |
| 平台文档 | `cases/<chip>/platforms/<chip>.md` §链接脚本（内存地址与大小） |

**只需替换这 4 个值**，其余照骨架抄：

| 占位 | 来源 |
|------|------|
| `<flash_origin>` / `<flash_size>` | `linker_script.memory_regions.flash.{origin,length}` |
| `<ram_origin>` / `<ram_size>` | `linker_script.memory_regions.ram.{origin,length}` |
| `<stack_size>` | `linker_script.ram_budget.stack_size`（SA 已定：SDK 原值或下调后值）——**本步骤不设默认、不调值** |
| `<heap_floor>` | `linker_script.sdk_heap_config.oh_required_size`（SA 按 RAM 档查表）——**本步骤不估、不改** |

**heap 落法按 RAM 档二选一**（YAML `sdk_heap_config.oh_heap_strategy`，骨架正文给的是 ≤32K 的余量档）：

| 档 | 落法 | `.ld` 差异 |
|---|---|---|
| ≤ 32K | `bss后全RAM` | `.stack` 在 `.heap` 之前；`__heap_end = ORIGIN(RAM) + LENGTH(RAM)`；`ASSERT((__heap_end - __heap_start) >= <heap_floor>)` |
| ≥ 64K | `固定值` | 顶部 `_FIXED_HEAP_SIZE = <heap_floor>`；`.heap` 段内 `. = . + _FIXED_HEAP_SIZE;`；`.stack` 排在 `.heap` 之后；余下的 RAM 就是留给静态增长的缓冲，不需要 `ASSERT` |

> 档位取值与理由见 [`sdk_analysis` §RAM 预算计算](../prepare/sdk_analysis.md)；本步骤只按 `oh_heap_strategy` 落写法。

## 本配置的产出物

| 文件 | 操作 |
|------|------|
| `device/board/<vendor>/<board>/liteos_m/linker/<chip>.ld` | 创建 |
| `config.gni` | **不修改**——`-T` 已由 `import_kernel` 一次成型（步骤 6） |

## 步骤 1：写 `linker/<chip>.ld`

**文件**：`device/board/<vendor>/<board>/liteos_m/linker/<chip>.ld`

**条件**：`linker_mode=generate`（本任务前提）

**动作**：照下面骨架抄，只替换上表 4 个值。**段顺序不可变**。

```ld
/* ═══ 顶部定义 ═══ */
MEMORY {
    FLASH (rx)  : ORIGIN = <flash_origin>, LENGTH = <flash_size>
    RAM   (rwx) : ORIGIN = <ram_origin>,   LENGTH = <ram_size>
}

ENTRY(Reset_Handler)

_STACK_SIZE      = <stack_size>;
/* heap 落法见"heap 落法按 RAM 档二选一"表：≤32K 不写尺寸（余量）；≥64K 加 _FIXED_HEAP_SIZE = <heap_floor>; */

SECTIONS {
    /* ═══ .text：向量表与 Reset_Handler 必须 KEEP ═══ */
    .text : ALIGN(4) {
        _stext = .;
        KEEP(*(.vector_table))
        KEEP(*(.text.Reset_Handler))
        *(.text*)
        *(.glue_7)
        *(.glue_7t)
    } > FLASH

    .rodata : ALIGN(4) {
        *(.rodata*)
        *(.ARM.extab*)
        . = ALIGN(4);
    } > FLASH

    /* .ARM.exidx 单独一段：导出符号供 __stack_chk_fail 回溯 */
    .ARM.exidx : ALIGN(4) {
        __exidx_start = .;
        *(.ARM.exidx*)
        __exidx_end = .;
    } > FLASH

    /* ═══ .zinitcall：OHOS_SystemInit 注册表，10 类 × 5 级全部 KEEP ═══
       🚨 4 个多词类（sys.service / sys.feature / app.service / app.feature）
          段名必须用点号；写成下划线会让该段为空 → 服务不初始化且无报错
       符号名用下划线（__zinitcall_sys_service_start），段名用点号，两者不同 */
    __zinitcall_bsp_start = .;
    KEEP(*(.zinitcall.bsp0.init))
    KEEP(*(.zinitcall.bsp1.init))
    KEEP(*(.zinitcall.bsp2.init))
    KEEP(*(.zinitcall.bsp3.init))
    KEEP(*(.zinitcall.bsp4.init))
    __zinitcall_bsp_end = .;
    . = ALIGN(4);

    __zinitcall_device_start = .;
    KEEP(*(.zinitcall.device0.init))
    KEEP(*(.zinitcall.device1.init))
    KEEP(*(.zinitcall.device2.init))
    KEEP(*(.zinitcall.device3.init))
    KEEP(*(.zinitcall.device4.init))
    __zinitcall_device_end = .;
    . = ALIGN(4);

    __zinitcall_core_start = .;
    KEEP(*(.zinitcall.core0.init))
    KEEP(*(.zinitcall.core1.init))
    KEEP(*(.zinitcall.core2.init))
    KEEP(*(.zinitcall.core3.init))
    KEEP(*(.zinitcall.core4.init))
    __zinitcall_core_end = .;
    . = ALIGN(4);

    __zinitcall_sys_service_start = .;
    KEEP(*(.zinitcall.sys.service0.init))
    KEEP(*(.zinitcall.sys.service1.init))
    KEEP(*(.zinitcall.sys.service2.init))
    KEEP(*(.zinitcall.sys.service3.init))
    KEEP(*(.zinitcall.sys.service4.init))
    __zinitcall_sys_service_end = .;
    . = ALIGN(4);

    __zinitcall_sys_feature_start = .;
    KEEP(*(.zinitcall.sys.feature0.init))
    KEEP(*(.zinitcall.sys.feature1.init))
    KEEP(*(.zinitcall.sys.feature2.init))
    KEEP(*(.zinitcall.sys.feature3.init))
    KEEP(*(.zinitcall.sys.feature4.init))
    __zinitcall_sys_feature_end = .;
    . = ALIGN(4);

    __zinitcall_run_start = .;
    KEEP(*(.zinitcall.run0.init))
    KEEP(*(.zinitcall.run1.init))
    KEEP(*(.zinitcall.run2.init))
    KEEP(*(.zinitcall.run3.init))
    KEEP(*(.zinitcall.run4.init))
    __zinitcall_run_end = .;
    . = ALIGN(4);

    __zinitcall_test_start = .;
    KEEP(*(.zinitcall.test0.init))
    KEEP(*(.zinitcall.test1.init))
    KEEP(*(.zinitcall.test2.init))
    KEEP(*(.zinitcall.test3.init))
    KEEP(*(.zinitcall.test4.init))
    __zinitcall_test_end = .;
    . = ALIGN(4);

    __zinitcall_app_service_start = .;
    KEEP(*(.zinitcall.app.service0.init))
    KEEP(*(.zinitcall.app.service1.init))
    KEEP(*(.zinitcall.app.service2.init))
    KEEP(*(.zinitcall.app.service3.init))
    KEEP(*(.zinitcall.app.service4.init))
    __zinitcall_app_service_end = .;
    . = ALIGN(4);

    __zinitcall_app_feature_start = .;
    KEEP(*(.zinitcall.app.feature0.init))
    KEEP(*(.zinitcall.app.feature1.init))
    KEEP(*(.zinitcall.app.feature2.init))
    KEEP(*(.zinitcall.app.feature3.init))
    KEEP(*(.zinitcall.app.feature4.init))
    __zinitcall_app_feature_end = .;
    . = ALIGN(4);

    __zinitcall_exit_start = .;
    KEEP(*(.zinitcall.exit0.init))
    KEEP(*(.zinitcall.exit1.init))
    KEEP(*(.zinitcall.exit2.init))
    KEEP(*(.zinitcall.exit3.init))
    KEEP(*(.zinitcall.exit4.init))
    __zinitcall_exit_end = .;
    . = ALIGN(4);

    /* ═══ .data：运行时拷贝，LMA 在 FLASH ═══
       🚨 > RAM AT> FLASH + _sidata = LOADADDR(.data) */
    _sidata = LOADADDR(.data);
    .data : ALIGN(4) {
        _sdata = .;
        *(.data*)
        _edata = .;
    } > RAM AT> FLASH

    .bss : ALIGN(4) {
        _sbss = .;
        *(.bss*)
        *(COMMON)
        _ebss = .;
    } > RAM

    /* .stack（MSP）必须排在 .heap 之前：堆顶要吃到 RAM 顶，栈不能落进堆里 */
    .stack (NOLOAD) : ALIGN(8) {
        . = ALIGN(8);
        _sstack = .;
        . = . + _STACK_SIZE;
        . = ALIGN(8);
        _estack = .;
    } > RAM

    /* 🚨 heap = 余量：只定起点，上界是 RAM 顶。ALIGN(0x40) 是 LOS_MemInit 的硬要求 */
    .heap (NOLOAD) : ALIGN(0x40) {
        . = ALIGN(0x40);
        __heap_start = .;
    } > RAM

    /* 堆界（end 语义）：.heap 必须是最后一个映射到 RAM 的段 */
    __heap_end = ORIGIN(RAM) + LENGTH(RAM);

    /* heap 下限：静态段意外增长会压低余量，链接期即报错，不等烧板后 heap 不足 */
    ASSERT((__heap_end - __heap_start) >= <heap_floor>, "heap below floor - check RAM budget")

    /* ═══ ≥64K 档（固定值）替换上面 stack/heap 三段 ═══
       1) 顶部加  _FIXED_HEAP_SIZE = <heap_floor>;
       2) .heap 段内写  . = . + _FIXED_HEAP_SIZE;  __heap_end = .;
       3) 删掉 __heap_end = ORIGIN(...) 与 ASSERT 两行，.stack 段移回 .heap 之后
       —— 堆恒为定值，RAM 剩下那截就是留给静态增长的缓冲，静态超了由 region overflow 兜住 */

    /DISCARD/ : {
        *(.comment*)
        *(.note*)
        *(.debug*)
    }
}
```

**判据**：契约 `generate_linker_script_generate` 的 arch 中立 critical（文件存在 / `AT> FLASH` / `LOADADDR(.data)` / KEEP≥50 /
`ALIGN(0x40)` / `__heap_start` / `-T` 指向 linker）+ 语义检查脚本 `linker_generate_check.sh` 的架构断言（按 profile：符号集 / 段 KEEP /
入口 / 栈顶 / 堆界 / 反向断言）。

## 怎么校验

```bash
# 第一轮：仅 critical
bun run dsh-deveco-device/tools/shared/contract-engine.ts -- --worktree . \
  --task generate_linker_script_generate --filter critical \
  --vars '{"vendor":"<vendor>","chip":"<chip>","product":"<product>","board":"<board>"}'

# 第二轮：全量（完成后执行）
bun run dsh-deveco-device/tools/shared/contract-engine.ts -- --worktree . \
  --task generate_linker_script_generate --filter all \
  --vars '{"vendor":"<vendor>","chip":"<chip>","product":"<product>","board":"<board>"}'

# 段名完整性由 linker_generate_check.sh 断言：KEEP 的 .init 段名与期望集（10 类 × 0-4 级）
# 逐一比对，缺失=✗、乱码/意外名=⚠。不要用"抽查 0 级"自检——实测曾 3/50 行中段损坏
# 照样通过 KEEP≥50 和 0 级抽查，漏到 XTS 运行期才暴露。

# heap 落法与值同样由该脚本断言（S6.1），按 YAML oh_heap_strategy 分两支：
#   bss后全RAM：堆界必须绑 RAM 顶/栈底，且 ASSERT 下限 == YAML oh_required_size；
#   固定值：_FIXED_HEAP_SIZE / _HEAP_SIZE 必须 == YAML oh_required_size。
# 不一致即值漂移，以 YAML 为准改写 .ld。
```

## RISC-V（rv32*）骨架

> 蓝本取 qemu 板 `liteos.ld` 的**内容**（段序/符号名），不取其**布局**（qemu flash/ram 同址是虚拟机特性；真实芯片 FLASH/RAM 分离，LMA≠VMA
必须真拷贝）。替换值同 ARM 的 4 个占位（`<flash_origin>`/`<flash_size>`/`<ram_origin>`/`<ram_size>`/`<stack_size>`/`<heap_floor>`）。

```ld
/* ═══ 顶部定义 ═══ */
OUTPUT_FORMAT("elf32-littleriscv", "elf32-littleriscv", "elf32-littleriscv")
OUTPUT_ARCH("riscv")

MEMORY {
    FLASH (rx)  : ORIGIN = <flash_origin>, LENGTH = <flash_size>
    RAM   (rwx) : ORIGIN = <ram_origin>,   LENGTH = <ram_size>
}

ENTRY(_start)                        /* 不是 Reset_Handler（profile linker.entry） */

_EXCEPT_STACK_SIZE        = 2K;      /* 异常栈：内核 arch 直接引用 __except_stack_top */
_START_AND_IRQ_STACK_SIZE = <stack_size>;
/* heap 落法同 ARM：≤32K 不写尺寸（余量）；≥64K 加 _HEAP_SIZE = <heap_floor>; */

SECTIONS {
    /* ═══ .text：_start 与 HalTrapVector 必须 KEEP（对侧 ARM 是 .vector_table/.text.Reset_Handler）═══ */
    .text : ALIGN(0x20) {
        __text_start = .;
        . = ALIGN(0x10);
        KEEP(*(.start.text))
        KEEP(*(.interrupt.*))
        *(.text .text.*)
        . = ALIGN(0x20);
        __rodata_start = .;
        . = ALIGN(0x10);
        *(.rodata .rodata.* .srodata .srodata.*)   /* srodata 是 RISC-V 小数据段，别漏 */
        . = ALIGN(0x20);
        __text_end = .;
    } > FLASH

    /* ═══ .zinitcall：与 ARM 完全一致（两架构无差异），复制上文 ARM 骨架的 .zinitcall 全部 50 行 KEEP ═══ */
    __zinitcall_bsp_start = .;
    KEEP(*(.zinitcall.bsp0.init))
    /* ……10 类逐级 KEEP（同 ARM 骨架，此处省略——抄上文，不要少类）…… */
    __zinitcall_exit_end = .;
    . = ALIGN(4);

    /* ═══ .data：LMA 在 FLASH；gp 指针在本段顶部定义 ═══
       🚨 __global_pointer$ = . + 0x800 必须在 .data 段内（sdata 相对 gp 寻址）
       🚨 拷贝协议用 size：__data_load_size = SIZEOF(.data)（ARM 用 _edata end 形态） */
    __data_load_start = LOADADDR(.data);
    .data : ALIGN(0x20) {
        __global_pointer$ = . + 0x800;
        __data_start = .;
        . = ALIGN(0x10);
        *(.data .data.* .sdata .sdata.*)    /* sdata 并入（gp 松弛区） */
        . = ALIGN(0x20);
        __data_end = .;
    } > RAM AT > FLASH
    __data_load_size = SIZEOF(.data);

    .bss (NOLOAD) : ALIGN(0x20) {
        __bss_start = .;                    /* los_start.S 清零区间起点 */
        . = ALIGN(0x10);
        *(.bss.* .sbss.*)
        . = ALIGN(0x20);
        __bss_end = .;
    } > RAM

    /* 🚨 双栈形态（ARM 是单 _estack）：异常栈在前、启动+IRQ 栈在后，
       两个栈顶符号都是内核硬依赖（los_exc.S:149/181） */
    .stack (NOLOAD) : ALIGN(0x40) {
        . = ALIGN(0x40);
        . += _EXCEPT_STACK_SIZE;
        __except_stack_top = .;
        . += _START_AND_IRQ_STACK_SIZE;
        __start_and_irq_stack_top = .;
    } > RAM

    /* heap：ALIGN(0x40) 同 ARM；余量取法，界符号 __heap_size（size 语义） */
    .heap (NOLOAD) : ALIGN(0x40) {
        . = ALIGN(0x40);
        __heap_start = .;
    } > RAM
    /* 堆界：.heap 必须是最后一个映射 RAM 的段，heap = 到 RAM 顶的全部剩余（size 绝对符号） */
    __heap_size = ORIGIN(RAM) + LENGTH(RAM) - __heap_start;   /* target_config.h: LOSCFG_SYS_HEAP_SIZE = (UINTPTR)&__heap_size */
    /* heap 下限：静态段意外增长会压低余量，链接期即报错 */
    ASSERT(__heap_size >= <heap_floor>, "heap below floor - check RAM budget")
    /* ≥64K 档（固定值）：删上面两行，改 __heap_size = _HEAP_SIZE;（顶部 _HEAP_SIZE = <heap_floor>）——
       堆恒为定值，RAM 剩余即静态增长缓冲，超了由 region overflow 兜住 */

    /DISCARD/ : {
        *(.comment*)
        *(.note*)
        *(.debug*)
        *(.riscv.attributes*)               /* ARM 对侧是 .ARM.attributes */
    }
}
```

**RISC-V 专属判据**（脚本 `linker_generate_check.sh` 按 profile 求值）：`ENTRY(_start)` / `OUTPUT_FORMAT("elf32-littleriscv")` /
`__global_pointer$` + `. + 0x800` / `__data_load_start = LOADADDR(.data)` + `__data_load_size = SIZEOF(.data)` /
`__bss_start`/`__bss_end` / `__except_stack_top` + `__start_and_irq_stack_top` / `__heap_size` / `KEEP(.start.text)` + `KEEP(.interrupt.*)
` / **反向断言**：产物中不得出现 ARM 记号（`.thumb_func` / `VTOR` / `0xE000ED88` / `.ARM.exidx` / `_sidata` / `_estack` /
`__heap_end`——profile `linker.forbidden_in_generate`）。

## 符号契约（两架构共享；机读形态＝profile `linker` 块）

generate 模式下 `.S` 与 `.ld` **同一任务链内对刻**（interrupt_vector_riscv.md 写 `los_start.S` 引用这里的符号），契约四要素：

| 要素 | cortex-m | riscv32 | 消费方 |
|------|----------|---------|--------|
| 入口 | `ENTRY(Reset_Handler)` | `ENTRY(_start)` | 链接器 |
| .data 拷贝 | `_sidata = LOADADDR(.data)`，end 判界（`_edata`） | `__data_load_start = LOADADDR(.data)`，size 判界（`__data_load_size`） | 启动汇编拷贝循环 |
| heap 界 | `__heap_end`（end 语义） | `__heap_size`（size 语义，绝对符号） | target_config.h `LOSCFG_SYS_HEAP_ADDR/SIZE` |
| 栈顶 | `_estack`（单栈） | `__start_and_irq_stack_top` + `__except_stack_top`（双栈） | 启动汇编设 sp / 内核 arch 异常栈 |

> **字段值以 profile 为唯一真源**（本文表格是导读，改 profile 不改这里）。merge 模式不适用本契约——SDK `.ld` 保留原符号，按别名对齐（见
linker_merge.md）。
