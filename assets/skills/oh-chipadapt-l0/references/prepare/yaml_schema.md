# YAML 产出规范

本文档定义 `sdk_analysis_<chip>.yml` 的完整字段规范。sdk_analysis.md 引用本文档，不在正文重复。

## 顶层结构

```yaml
chip: <chip>
vendor: <vendor>
sdk_path: <chip_sdk_source>
analyzed_at: <date>

sdk_index: { ... }           # 步骤 1：SDK 模块扫描
flash: { ... }               # 步骤 2：启动特性分析
xip: { ... }
vtor: { ... }
clock: { ... }
log: { ... }
startup_code: { ... }        # 步骤 3：启动代码可复用性（含 vector_table）
linker_script: { ... }       # 步骤 4：链接脚本可复用性
mode_decision: { ... }       # 步骤 5：决策结论 + 综合推理链
porting_decision: { ... }    # 步骤 6：内核 porting 决策
```

> **下游 skill 按 section 读取**（不要读整个文件）：
> - import_kernel → `sdk_index` + `porting_decision.needs_compile_summary` + `porting_decision.third_party_modules`
> - generate_linker_script → `linker_script` + `mode_decision` + `porting_decision.heap_symbols`
> - generate_interrupt_vector → `startup_code` + `mode_decision`
> - generate_kernel_init → `flash` + `xip` + `vtor` + `clock` + `log` + `startup_code` + `mode_decision` + `sdk_index.modules.system_init` + `porting_decision`
> - adapt_driver（BLE）→ `porting_decision.ble_rtos_api`

---

## sdk_index

```yaml
sdk_index:
  base_path: <SDK 分发根目录>
  code_root: <SDK 代码根，相对 base_path；缺省 "">    # sdk/ 的内容就是它；所有 path / sdk_file 相对它解析
  toolchain: <gcc | keil | iar | mixed>
  toolchain_libc: <自由文本：newlib / newlib-nano / picolibc / 厂商 C 库名…>
                                       # SDK 构建方案的 C 库；只判断是否 newlib 系，不穷举
                                       # newlib-nano 时链接需 --specs=nano.specs
  scheme_source: <Makefile / *.uvprojx / CMakeLists 路径>
                                       # GCC 构建入口（方案出处，可复核）
  modules:
    startup:
      description: <描述>
      files:
        # path 相对 code_root；needs_compile 的判据见 sdk_analysis.md 步骤 1，evidence 记提供该符号的来源
        - { path: <相对路径>, type: <c|asm|ld|h|dir|makefile|keil>, purpose: <用途>, source: <true|false>, needs_compile: <true|false>, evidence: <命中的符号名 / 冲突说明> }
    system_init:
      description: <描述>
      functions: [<函数名列表>]
      source_available: <true|false>
      precompiled_libs:                    # 预编译库路径和链接方式（GKI 的 BUILD.gn 需要）
        - { name: <库名>, path: <相对路径>, files: [<.a 文件>], link_method: <libs|ldflags> }
    clock:
      description: <描述>
      files: [ ... ]
      source_available: <true|false>
    peripheral:
      description: <描述>
      files: [ ... ]                      # 外设驱动 + 协程库源文件（协程被 peripheral.h 间接依赖）
      source_available: <true|false>
      include_deps:                       # 头文件依赖链（import_kernel 一次性设全 include_dirs）
        - { header: <头文件名>, deps: [<依赖头文件>], location: <SDK 内相对路径> }
      problem_files:                      # 有编译问题的源文件（import_kernel 排除或 stub）
        - { file: <相对路径>, issue: <问题描述>, action: <exclude|stub> }
      special_cflags:                     # 某些源文件需要特殊编译选项
        - { file: <文件名>, cflags: [<flag 列表>], reason: <说明> }
    ble:
      description: <描述>
      source_available: <true|false>
      depends_on: <说明>
    rom:
      description: <描述>
      symbol_files: [<路径…>]              # ROM 符号表可能有多张，全部列出（needs_compile 对账用）
      function_count: <int>
      # 启动相关的 ROM 函数地址见 xip.rom_func / clock.rom_addr
      # 完整列表见 ROM .ld 文件，不在 YAML 中复述
    log:
      description: <描述>
      files: [ ... ]
    toolchain:
      description: <描述>
      files: [ ... ]
    misc:                                   # 不归属上述模块的文件（文档/脚本/协程库等）
      description: <描述>
      files: [ ... ]
  header_conflicts:                       # SDK 与 OH/musl 的头文件同名冲突
    - { sdk: <SDK 头文件路径>, oh: <OH 头文件路径>, impact: <对适配的影响> }
  cmsis_compat:                           # CMSIS 符号冲突
    - { sdk_symbol: <SDK 符号>, oh_symbol: <OH 符号>, sdk_file: <SDK 文件>, resolution: <解决方式> }
```

---

## flash / xip / vtor / clock

```yaml
flash:
  origin: <地址>
  length: <大小>
  mapped_at_zero: <bool>
  type: <internal | spi_external | memory_mapped_nor>
  reason: <说明>

xip:
  needed: <bool | deferred>
  rom_func: <函数名 | null>
  rom_addr: <地址 | null>
  call_timing: <before_data_copy | after_data_copy | not_needed>
  reason: <说明>

vtor:
  # OH 的启动代码是否需要写 VTOR（判据：向量表段 VMA 在 RAM 则需要，在 FLASH 则不需要）
  needed: <bool | deferred>
  set_timing: <before_data_copy | not_needed>
  target: <flash_vector_table | not_needed>
  reason: <说明>

clock:
  default_source: <rc32m | xtal32m | internal | unknown>
  target_source: <xtal32m | hfclk | not_needed>
  needs_startup: <bool>
  rom_func: <函数名 | null>
  rom_addr: <地址 | null>
  top_clock: <频率 Hz>
  os_sys_clock: <频率 Hz>
  reason: <说明>
```

---

## log

```yaml
log:
  channel: <uart | rtt | none>

  # UART 特有字段（channel=uart 时）：
  uart_instance: <名称>
  uart_base: <地址>
  baudrate: <波特率>
  tx_pin: <引脚号>
  rx_pin: <引脚号>
  tx_pinmux_func: <功能号>
  rx_pinmux_func: <功能号>
  tx_pin_mode: <pp | od>
  rx_pin_mode: <pu | pd | float>

  # printf 安全（所有 channel）：
  printf_needs_mutex_guard: <bool | deferred>
  printf_guard_symbol: <符号名 | null>
  printf_guard_condition: <条件 | null>
  printf_bypass_func: <函数名 | null>
  printf_buffer_placement: <static_global | 无>   # static_global：格式化缓冲必须放全局——函数内 buf[N] 会踩小栈任务的堆（kernel_init 步骤 4 消费）
  reason: <说明>
```

---

## startup_code

```yaml
startup_code:
  sdk_file: <路径 | null>
  language: <c | asm | null>

  reset_handler:
    function_name: <SDK 中的函数名>       # 注意大小写！OH 用 Reset_Handler，SDK 可能是 reset_handler
    reusable: <bool>
    naked: <bool>                          # 是否声明为 naked（影响 stack protector 兼容性）
    special_steps:
      - { name: <步骤名>, desc: <描述>, symbols: [<符号列表>], ram_side_effect: <bool | false> }
    oh_required_steps:
      - { name: <步骤名>, present: <bool>, note: <说明> }

  weak_mechanism:
    type: <pragma_weak | attribute_weak | dot_weak | none>
    coverage: <full | partial | none>
    handlers:
      # generate_interrupt_vector 任务读这里生成 oh_exception_handlers.c
      - { name: <handler名>, sdk_default: <默认行为>, needs_override: <bool>, oh_target: <OH目标函数> }

  exception_handlers:
    reusable: <bool>
    override_method: <weak_override | patch | regenerate>
    reason: <说明>

  vector_table:
    reusable: <bool>
    section_name: <段名>
    sdk_vma: <ram | flash>
    irq_count: <int>
    special_fields:
      - { offset: <0x?? >, value: <值>, desc: <描述> }
    preserve_special_fields: <bool>
    reason: <说明>

  compile_compatibility:
    stack_protector_conflict: <bool>
    precompiled_lib_needed: <bool>
    precompiled_lib_symbols_to_stub: [<函数名>]
```

---

## linker_script

```yaml
linker_script:
  sdk_file: <路径 | null>
  reusable: <full | partial | none>

  memory_regions:
    flash: { origin: <地址>, length: <大小> }
    ram: { origin: <地址>, length: <大小> }

  hard_dependent_sections:
    - { name: <段名>, vma: <区域>, lma: <区域>, symbols: [<符号列表>], ram_cost: <bytes>, content: <内容描述> }

  performance_sections:
    - { name: <段名>, original_content: <原始内容>, ram_cost_if_kept: <bytes或说明>, oh_benefit: <收益描述>, recommendation: <保留|清空> }

  oh_required_sections:
    - { name: <段名>, action: <inject|fix|modify>, reason: <说明> }

  symbol_aliases:
    # 只列"OH 代码/board.c 明确引用的名字"与 SDK 原版名的差异。
    # 🚨 不得列 reset_handler → Reset_Handler：L0 用 LOSCFG_USE_SYSTEM_DEFINED_INTERRUPT=0，
    #    内核 HalHwiInit() 的 hwiForm[1]=Reset_Handler 分支被条件编译掉，内核不引用该符号，
    #    merge 模式入口由 SDK .ld 的 ENTRY() 决定（加了反而可能 undefined symbol）。
    - { sdk: <SDK符号>, oh: <OH符号>, reason: <说明> }

  rom_symbol_files:
    # ROM 函数符号表需要 -T 链接到固件中（GKI 的 board_ld_flags 需要）
    - { path: <相对路径>, link_flag: "-T", purpose: <说明> }

  sdk_heap_config:
    size: <bytes>                            # SDK 原 heap 大小（仅分析用，OH 不消费）
    oh_required_size: <bytes>                # 由 sdk_analysis「RAM 预算计算」的 heap 表按 total_ram 档查出，非估算。
                                             # ≤32K 档：heap 下限（写进 .ld 的 ASSERT）；≥64K 档：heap 定值
    oh_heap_strategy: <bss后全RAM | 固定值>   # heap 落法：≤32K 档「bss后全RAM」（吃全部余量）；
                                             # ≥64K 档「固定值」（RAM 剩余作静态增长缓冲）；
                                             # merge 沿用 SDK 自身的堆模型

  ram_budget:
    total_ram: <bytes>
    hard_dependent_overhead: <bytes>
    performance_overhead_if_kept: <bytes>
    stack_size: <bytes>          # .stack/主栈大小；沿用 SDK 原值也照填，供 generate_linker_script 步骤 2g 消费
```

---

## mode_decision

```yaml
mode_decision:
  startup_mode: <generate | merge>
  linker_mode: <generate | merge>
  conflicts: <none | warning | error>
  reason: <跨 section 综合推理链 + 冲突说明>
```

> mode_decision 保留决策结论和综合推理链。
> `reason` 是跨 startup_code + linker_script + ram_budget 的综合推理，不属于任何单一 section（各 section 的 `reason` 只解释局部字段）。
> conflicts=warning/error 时，`reason` 需包含冲突原因和影响（据此判断是否阻塞/需用户介入）。

---

## porting_decision

```yaml
porting_decision:
  libc: <newlib | musl>               # 方案可用（GCC + newlib/newlib-nano）→newlib；否则→musl
  newlib_variant: <full | nano | null>  # newlib 方案：full=默认 libc.a；nano=--specs=nano.specs；musl 填 null
  libc_source: <sdk | oh_default | unknown>   # 决策来源：跟 SDK 方案 / OH 默认(musl) / 探测失败兜底
  libc_reason: <说明>                  # 引用 sdk_index.scheme_source / toolchain_libc

  tick_source: <systick | custom | core_timer>
                                       # core_timer：核内定时器（riscv32 的 CLINT mtime）——
                                       # 内核 arch 自带实现，无需注册（区别于 custom）
  tick_api: <函数名 | null>          # custom 时的 Tick 注册 API
  tick_frequency: <Hz | null>          # tick 定时器的实际硬件频率
  tick_per_second: <int>              # LOSCFG_BASE_CORE_TICK_PER_SECOND；必须整除 tick_frequency（否则计数漂移）——kernel_init 消费
  tick_reason: <说明>

  arch_source: <sdk | in_tree | none>  # 内核 arch 来源（规则见 profile board_config.arch_source——两架构相反：rv32＝SDK-first，cortex-m＝in-tree-first）：
                                       # sdk＝SDK 自带 arch（rv32 且 SDK 命中 gcc 目录，board_cpu 填核型号）
                                       # in_tree＝树内（cortex-m 恒此值；rv32 的 riscv32/gcc）
                                       # none＝两者皆无（rv32 的 ECLIC 类核）→ 阻塞
  arch_source_path: <路径 | null>      # sdk 时记录 SDK arch 目录；in_tree 记树内变体目录

  needs_compile_summary:             # 汇总，逐文件标记在 sdk_index.modules.*.files[].needs_compile
    skip_files: [<不进 sources 的文件路径>]   # 符号已由 ROM/预编译库提供，或与 OH 冲突

  kernel_include_dirs: [<绝对路径…>]   # porting .c 需要的内核非导出目录（如 //kernel/liteos_m/components/power）；generate_kernel_init 并入对应模块 include_dirs

  ble_rtos_api: <bool>
  ble_rtos_schedule_func: <函数名 | null>

  heap_symbols:
    addr_symbol: <符号名 | null>
    size_symbol: <符号名 | null>
    limit_symbol: <符号名 | null>

  cmsis_rtos2: <bool>
  cmsis_rtos2_reason: <说明>

  third_party_modules:
    - { name: <模块名>, path: <相对路径>, needs_copy: <bool> }
```
