# merge 模式：SDK .ld 直接用，注入 OH 段

> 对应 `mode_decision.linker_mode: merge`，由 [linker_script.md](linker_script.md) 按 `linker_mode=merge` 路由进入。

**核心原则**：**不创建新 `.ld`**，直接在 SDK 原文件上注入 OH 必需段——保留 SDK 所有原版段与段顺序。SDK 的 `.ld` 已由 `import_kernel`
随全量复制落到 `device/soc/<vendor>/<chip>/sdk/`。

| 维度 | generate（另一文档） | **merge（本文）** |
|------|---------|-------|
| `.ld` | 新建 `board/.../linker/<chip>.ld` | **不新建**，edit `soc/.../sdk/<sdk_ld>` |
| 段布局控制权 | OH | SDK 原版 + 注入 |
| 性能段 | 无 | **默认保留原版**；实测 RAM 不足时按 `performance_sections[].recommendation` 处置（步骤 2h） |
| handler 文件 | 在 `.S` 中定义 | 建 `oh_exception_handlers.c` |

## 前置（开始前必须成立）

| 项 | 要求 | 不满足时 |
|----|------|---------|
| 前序任务 | `import_kernel` 已完成（SDK 含 `.ld` 已复制到 soc 层） | 回 `import_kernel` |
| YAML | `linker_script`（`sdk_file` / `hard_dependent_sections` / `performance_sections` / `oh_required_sections` / `symbol_aliases` / `sdk_heap_config` / `ram_budget`）+ `porting_decision.heap_symbols` | 回 `sdk_analysis` |

> heap 符号名与堆模型的来源是上面 YAML 里的 `porting_decision.heap_symbols` / `sdk_heap_config`，
> **不是** board 层 target_config.h——它在下游 `generate_kernel_init` 才创建，且该节点写
> target_config.h 时的 heap 符号以本节点产出的 `.ld` 为准（依赖方向是 .ld → target_config.h）。

## 本配置的产出物

| 文件 | 操作 |
|------|------|
| `device/soc/<vendor>/<chip>/sdk/<sdk_ld>` | **edit**（注入 OH 段） |
| 新建 `.ld` | **禁止**——merge 不产生新 `.ld` |
| `config.gni` | **不修改**——`-T` 已由 `import_kernel` 挂在 SoC `board_config`（其步骤 5） |

## 步骤

### 步骤 1：定位 SDK `.ld` 与硬依赖段

**文件**：`device/soc/<vendor>/<chip>/sdk/<sdk_ld>`（只读）

**条件**：`linker_mode=merge`

**动作**：

1. `.ld` 路径 = `device/soc/<vendor>/<chip>/sdk/<sdk_ld>`
   （`<sdk_ld>` = 前置的 `linker_script.sdk_file`）。
   对不上时在 `sdk/` 下 glob 搜含 `SECTIONS` 的 `.ld`，用实际找到的。
2. `read` 该 `.ld`，记下三样（步骤 2 要用）：
   - **SDK 硬依赖段**（YAML `linker_script.hard_dependent_sections`，如 `.vectors` / `.ramtext`）——**原样保留**
   - **已有段名与顺序**——注入段必须落在正确位置
   - **heap / `.data` / `.bss` 的符号名**——记下（与 YAML `heap_symbols` 对照）
3. 从 YAML `porting_decision.heap_symbols` / `linker_script.sdk_heap_config` 取 SDK 原版
   heap 符号名与堆模型（步骤 2e 要用）；backtrace 是否需要 `.ARM.exidx` 段按步骤 2b
   自己的判定顺序（YAML `oh_required_sections` 优先，读不到值就注入）。

**判据**：`.ld` 可读；`hard_dependent_sections` 每项都能在文件里找到；heap/`.data`/`.bss` 符号名已记录且与 YAML
`porting_decision.heap_symbols` 一致；`.ARM.exidx` 的判定结论已留痕。

**失败 →**：`.ld` 定位不到，或 YAML `sdk_file` 与实际落盘不符 = `import_kernel` 的 `sdk_index.code_root` 取错（多/少一层）——回它的步骤 2
核对，不要就地拼路径。

### 步骤 2：在 SDK `.ld` 上注入 OH 段

**文件**：同步骤 1（**edit**）

**条件**：`linker_script.oh_required_sections` 列出的注入段；
heap 符号名以 YAML `porting_decision.heap_symbols` 为准（SDK 原版符号，步骤 2e 据此做别名对齐）

**动作**：用 `edit` 做**最小改动**——只注入 OH 必需段，保留 SDK 所有原版段与顺序。下面 2a~2h 逐段说明。

#### 2a. 注入 .zinitcall 段

在 SDK .text 段之后、.data 段之前，注入 OH 的 .zinitcall 段：

```ld
/* ===== OH 注入段（merge 模式） ===== */
.zinitcall : ALIGN(4) {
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
} > FLASH
```

> 🚨 **多词段名必须用点号**：`sys.service` 不是 `sys_service`，`app.feature` 不是 `app_feature`。OHOS 框架的 `SYS_NAME(name, step)`
宏生成点号段名。

> **注入位置**：在 SDK .text 段之后、.data 段之前（Flash 区域）。不能放在 .data 之后（RAM 区域），不能放在 /DISCARD/ 之后。

#### 2b. 注入 .ARM.exidx 段（仅 backtrace 使能时；**cortex-m 专属**——riscv32 无此段，跳过本步）

> **条件性**：`.ARM.exidx` 仅当 OH 使能栈回溯时才必需。判定按**唯一顺序**：
> 1. YAML `oh_required_sections` 含 `.ARM.exidx` → 注入；
> 2. 不含 → **也注入**（多注入无副作用，漏注入会让 unwind 段被链接器随机安置），notes 记"YAML 未列，按默认注入"

SDK .ld 可能没有单独的 .ARM.exidx 段。若需要，在 .zinitcall 之后注入：

```ld
.ARM.exidx : ALIGN(4) {
    __exidx_start = .;
    *(.ARM.exidx*)
    *(.ARM.extab*)
    __exidx_end = .;
} > FLASH
```

> 若 SDK `.text` 段里显式写了 `*(.ARM.exidx*)`：把它从 `.text` 删掉、交给本独立段——ld
只把输入段给**第一个**匹配的输出段，否则本段为空、`__exidx_start == __exidx_end`。`.text` 没写就不用管。

#### 2c. 入口符号处理

merge 模式下 SDK .ld 的 `ENTRY()` 和 OH 内核的关系：

- SDK .ld 已有 `ENTRY(reset_handler)`（或 `ENTRY(Reset_Handler)`），**保持不变**
- `LOSCFG_USE_SYSTEM_DEFINED_INTERRUPT=0`（generate_kernel_init 任务设置），OH 内核不引用 `Reset_Handler` 符号
- **不加 `Reset_Handler = reset_handler` 别名**——如果 `reset_handler` 是 `__attribute__((weak))` 的，链接器在 `.ld` 表达式 `A = B` 中引用
weak 符号 B 会报 `undefined symbol`
- 链接入口由 SDK .ld 的 `ENTRY()` 控制，不需要 `-e` 参数

> 不同 SDK 的 reset_handler 函数名大小写不同（`reset_handler` 小写 或 `Reset_Handler` 大写），从 YAML
`startup_code.reset_handler.function_name` 读取。merge 模式下不需要统一——SDK .ld 的 `ENTRY()` 已经指向正确的函数。

#### 2d. 符号别名（`.data` / `.bss`，可选）

> **条件性，先检查再追加**：先 `read` SDK `.ld` 看实际符号名。若 SDK 启动文件
> 引用的就是 SDK 原版名（厂商 merge 通常如此），**不需要补**；只在 OH 内核
> 明确引用 `_sidata/_sdata/_sbss` 时才追加别名。
>
> 脚本按**引用闭环**查：SDK 启动文件里 `&<符号>` 引用到的名字，
> 逐个必须在 `.ld` 中定义——**不强制 OH 惯例名**，SDK 原版命名同样合法。
> （board.c / target_config.h 的引用由 GKI 验证——它们此时还不存在）

`.data` 侧（从 `linker_script.symbol_aliases` 读别名清单）：

```ld
.data : {
    _data = .;
    _sdata = .;                        /* ★ OH 别名 */
    *(.data*)
    . = ALIGN(4);
    _edata = .;
} > ram AT > flash

/* SDK 原版保留，追加 OH 别名——必须在 .data 段定义之后（GNU ld 的段函数
   LOADADDR/ADDR/SIZEOF 引用尚未定义的段是未定义行为，段后放置才可靠） */
_data_loadaddr = LOADADDR(.data);
_sidata = _data_loadaddr;              /* ★ OH 别名 */
```

`.bss` 侧（仅当 OH 内核/board.c 引用 `_sbss` 时补；只引用 `_ebss` 就保留原版）：

```ld
.bss : {
    _sbss = .;                         /* ★ OH 补加 */
    *(.bss*)
    *(COMMON)
    . = ALIGN(4);
    _ebss = .;
} > ram
```

#### 2e. heap 段

> 🚨 **heap 符号名不强制 OH 惯例名**——SDK `.ld` 保留原符号，按 YAML `heap_symbols` 的记录做别名即可。
> 下游 `generate_kernel_init` 写 target_config.h 时会以 `.ld` 的实际符号为准（依赖方向：
> 本节点 `.ld` → 下游 target_config.h），不需要在本节点对齐一个还不存在的文件。
> **界语义按 profile**：cortex-m 是 **end** 形态（`__heap_limit`/`__heap_end`，SIZE 由两址相减）；
> riscv32 是 **size** 形态（`__heap_size` 绝对符号，qemu board/target_config.h:78-82 实证）。

**方案 A（沿用 SDK 原版符号，推荐）**——把符号定义**移到 `.bss` 之后**，`.heap` 段内不再重复定义：

```ld
/* SDK 原 .heap 段壳保留（_system_heap_size 通常为 0），段内不再写符号 */
.heap (NOLOAD) : {
    . = ALIGN(4);
    . = . + _system_heap_size;
    . = ALIGN(4);
} > ram

/* 紧跟 .bss 之后（SECTIONS 内），bss 尾到栈底作动态 heap；符号名以 YAML heap_symbols 为准 */
. = ALIGN(0x40);
__heap_base = .;
__heap_limit = <按布局取值>;
```

**方案 B（SDK 完全没有 heap 符号，改用 OH 惯例名）**：

```ld
.heap (NOLOAD) : ALIGN(0x40) {
    . = ALIGN(0x40);
    __heap_start = .;
    __heap_end = <按布局取值>;   /* cortex-m（end 语义）；riscv32 换 __heap_size = <按布局取值> - __heap_start; */
} > ram
```

> **`<按布局取值>` ：
> - 堆在栈下方（栈位于 RAM 顶端，SDK 用符号算术 `_stack_base = _estack - _Stack_Size`）：取 `_stack_base`——复旦微 SDK 原生即此写法，直接引用，不要改成 RAM 顶；
> - 堆在栈上方（SDK 的 `.stack` 是真实输出段且位于 `.heap` 之前）：取 `ORIGIN(ram) + LENGTH(ram)`——堆吃 bss 尾到 RAM 顶的全部剩余（HC32 ref、cst92f42 即此写法）；
> - SDK 的 `.heap` 段里只有一个长度变量（`_system_heap_size`，通常为 0）、或干脆没定义任何堆界符号：按栈的位置补上界——
>   栈在 `.heap` 之前就取 `ORIGIN(ram) + LENGTH(ram)`（吃 bss 尾到 RAM 顶的剩余），栈在 RAM 顶就取栈底（`_stack_base`/`_sstack`）。

> 只有 OH 代码明确引用 `__heap_start`/`__heap_end` 时，才额外加一行别名 `<OH名> = <SDK名>;`。
> ❌ 不要既在 `.heap` 段内定义 `__heap_base`/`__heap_limit`，又在段外再定义一次——会重复定义。
>
> 脚本同样按引用闭环查 heap（以 YAML `heap_symbols` 的记录为准），
> 不强制 `__heap_start`——方案 A / B 都合法。

**堆够不够不在 `.ld` 里断**：改的是厂商文件，往里塞 `ASSERT` 既别扭也没必要——统一放**产物侧**核（与现有校验逻辑一致）：
链接后用 `arm-none-eabi-size` / map 看 `__heap_end - __heap_start ≥ sdk_heap_config.oh_required_size`，且
`.data + .bss + heap + stack + 1KiB ≤ ram_budget.total_ram`。

不足时按序处置，**先不改 YAML 值**：清 `performance_sections` → 缩 `ram_budget.stack_size` →
仍不足才回 `sdk_analysis` 复核档位（是表值定错才改表，不是在这里迁就布局）。

#### 2f. 注入 /DISCARD/（可选优化）

> **条件性**：`/DISCARD/` 是尺寸优化项（丢弃 .comment/.note/.debug 等），**非链接必需**。
> 厂商 merge 通常不注入也链接正常。RAM/Flash 紧张时建议注入瘦身。

SDK .ld 通常没有 /DISCARD/，需要时在 SECTIONS 末尾注入：

```ld
/DISCARD/ : {
    *(.comment*)
    *(.note*)
    *(.debug*)
    *(.ARM.attributes*)      /* cortex-m；riscv32 换 *(.riscv.attributes*)——按 SDK .ld 实际出现的属性段名 */
}
```

#### 2g. 追加 stack 段（如果 SDK 没有）

SDK .ld 没有 `_estack`（cortex-m）或 `__start_and_irq_stack_top`（riscv32）时才追加——已有则保留原版。

```ld
_stack_size = <stack_size>;    /* 从 YAML linker_script.ram_budget.stack_size 读取；SA 未给则沿用 SDK 原值 */
.stack (NOLOAD) : ALIGN(8) {
    . = ALIGN(8);
    . = . + _stack_size;
    _estack = .;               /* riscv32：先 . += <except_stack_size>; __except_stack_top = .; 再主栈 + __start_and_irq_stack_top = .; */
} > ram
```

> 如果 SDK .ld 已有 stack 段，保留原版，只确保 `_estack` 符号存在。

#### 2h. 性能段内容处置

性能段（如 `.ramtext` 里的 `*main.o (.text* .rodata*)`）**默认保留原版**。

只有 YAML `linker_script.performance_sections[].recommendation` 写"清空"、且
`performance_overhead_if_kept + ram_budget.stack_size + .data + .bss` **≥ `total_ram` 的 90%** 时，
才把段内那一行**注释掉**（段定义不动）：

```ld
/* *main.o (.text* .rodata*)  — 清空性能段，main 改从 flash 执行（省 3KB RAM）*/
```

清空了就在 notes 写明 RAM 依据。

**判据**：`.vectors` / `.ramtext`（及 YAML `hard_dependent_sections` 全部项）在 `.ld` 中仍原样存在；
`board.c` / 启动文件引用到的链接符号在 `.ld` 中都能找到
（target_config.h 的符号由 GKI 读写时对齐，链接器最终验证）。


> **`-T` 与入口符号**：`-T` 由 `import_kernel` 挂在 SoC `board_config`（本任务**不碰 `config.gni`**）；merge **不设 `-e`**——SDK `.ld` 的
`ENTRY()` 已定义入口，且 `LOSCFG_USE_SYSTEM_DEFINED_INTERRUPT=0` 使内核不引用 `Reset_Handler`，无需别名。

## 怎么校验

> 契约文件：`../../contracts/linker_merge.contract.yml`。

### 契约校验（机器执行）

```bash
# 第一轮：快速校验（仅 critical）
bun run dsh-deveco-device/tools/shared/contract-engine.ts -- --worktree . \
  --task generate_linker_script_merge --filter critical \
  --vars '{"vendor":"<vendor>","chip":"<chip>","product":"<product>","board":"<board>"}'

# 第二轮：全量校验（--filter all，全部完成后执行）
bun run dsh-deveco-device/tools/shared/contract-engine.ts -- --worktree . \
  --task generate_linker_script_merge --filter all \
  --vars '{"vendor":"<vendor>","chip":"<chip>","product":"<product>","board":"<board>"}'
```

### 语义检查（脚本，已在契约里）

契约只有 1 项：调用语义检查脚本（本节点没有"路径能由 vars 拼出来"的确定断言——SDK `.ld` 落盘层数
因厂商而异，先定位再逐项查内容的事不放进契约。**只需跑契约**，要单独复跑见契约头部注释）。

脚本检查项：
- 按 YAML `sdk_file` 定位 SDK `.ld`（对不上即 ✗）
- `hard_dependent_sections` 原版段保留；`.data` 用 `LOADADDR`
- `.zinitcall` 存在且落 flash 区、KEEP ≥50、段名与期望集（10 类 × 0-4 级）逐一比对
  （计数/点号/前缀检查抓不到名字中段损坏——实测曾 3/50 行乱码漏网到 XTS 运行期）
- 多词段名用点号
- 引用闭环：SDK 启动文件引用的符号都在 `.ld` 中
- backtrace 条件性 `__exidx_start`；`oh_heap_strategy` 与堆顶一致
- **堆栈不重叠（形态判据）**：堆顶取 `ORIGIN(ram)+LENGTH(ram)` 时，必须有 `.stack` 真实段且排在 `.heap` 之前；
  否则（栈为 `_stack_base = _estack - _Stack_Size` 符号算术、无 `.stack` 段）即判定堆覆盖 MSP 窗口 → ✗。
  堆顶引用栈底符号或定长则与栈位置解耦，✓
- `-T` 指向 SDK `.ld`；board 层无新建 `.ld`

退出码 0 = 全过（允许 ⚠）。
