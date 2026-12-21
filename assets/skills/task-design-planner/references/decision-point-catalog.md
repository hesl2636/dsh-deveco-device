# 设计决策点目录

> 帮助 agent 识别 skill 文档中的设计决策点。不是穷举，是常见模式参考。

## 决策点识别规则

skill 文档中出现以下模式时标记为决策点：

| 模式 | 例子 | 处理方式 |
|------|------|---------|
| 占位符 `<xxx>` | `<flash_origin>`, `<stack_size>` | 从平台文档/TaskContext 推导建议值，批量呈现 |
| 多种可选方案 | "用 AT> FLASH 或 AT(_etext)" | 列出选项+优缺点，单独提问 |
| 条件分支 | "若 X 则 A，若 Y 则 B" | 确认当前上下文属于哪种情况 |
| 用户偏好参数 | heap 大小、stack 大小 | 提供默认值+调整范围 |
| 标注"必须"/"禁止" | "必须用外部晶振" | 不问，直接采用 |

## 按任务类型的常见决策点

### generate_linker_script（链接脚本）

| 决策点 | 来源 | 典型选项 |
|--------|------|---------|
| flash_origin | 平台文档 | 固定值（如 0x00000000） |
| ram_origin | 平台文档 | 固定值（如 0x20000000） |
| stack_size | 平台文档/用户偏好 | 0x1000（默认）/ 0x800（小 RAM） |
| heap_size | 平台文档/用户偏好 | 0x4000（默认）/ 0x800（小 RAM） |
| .data 定位方式 | skill 文档 | AT> FLASH（推荐） vs AT(_etext)（有坑） |
| heap/stack 对齐 | skill 文档 | heap ALIGN(0x40), stack ALIGN(8) |

### generate_interrupt_vector（中断向量）

| 决策点 | 来源 | 典型选项 |
|--------|------|---------|
| 异常表大小（cortex-m） | 芯片架构 | 16（系统异常）+ N（外部 IRQ）；riscv32 无向量表（单 trap 入口） |
| PendSV/SysTick 优先级（cortex-m） | skill 文档 | PendSV 最低（推荐）；SysTick 低于 PendSV |
| .thumb_func 声明（cortex-m） | skill 文档 | 必须（不问） |
| **中断控制器类型（riscv32）** | SDK/芯片手册 | PLIC（标准，qemu/CH585）vs ECLIC（Nuclei 类——`supported.blocked_when`，阻塞项直接上报不设计）vs PFIC（WCH，PLIC 变体——地址宏按 asm/soc.h） |
| **数据拷贝协议** | arch profile `linker.data_copy` | cortex-m：`_sidata`+end 判界；riscv32：`__data_load_start/__data_load_size` size 判界——LMA≠VMA 必拷贝，qemu 同址可豁免 |

### generate_kernel_init（内核初始化）

| 决策点 | 来源 | 典型选项 |
|--------|------|---------|
| OHOS_SystemInit 调用方式 | skill 文档 | SystemInitTask（推荐）vs main()直接调用（禁止） |
| SystemInitTask 栈大小 | skill 文档/用户偏好 | 4096（默认）/ 2048（小 RAM） |
| 任务上限 TSK_LIMIT | 用户偏好 | 15（XTS）/ 8（非 XTS） |
| 信号量上限 MUX_LIMIT | 用户偏好 | 16（XTS）/ 8（非 XTS） |
| 外部堆配置 | skill 文档 | LOSCFG_SYS_EXTERNAL_HEAP=1（必须） |

### import_kernel（内核导入）

| 决策点 | 来源 | 典型选项 |
|--------|------|---------|
| defconfig 基线 | skill 文档 | 从平台文档提取 |
| Kconfig 前缀 | skill 文档 | LOSCFG_（必须，不问） |
| C 库选择 | skill 文档 | musl（默认）/ newlib-nano（bss>58K） |
| 编译器 | arch profile `toolchain`（必须，不问） | cortex-m → arm-none-eabi-gcc；rv32* → riscv32-unknown-elf-gcc / riscv-wch-elf-gcc（probe_candidates 命中者）——是芯片/SDK 属性，非架构属性 |
| 内核 arch 来源 | arch profile `board_config.arch_source` | cortex-m：树内（缺变体补 porting）；rv32*：SDK 自带优先，否则树内，皆无则阻塞——不问，按 profile 规则推导 |

### adapt_driver（驱动适配）

| 决策点 | 来源 | 典型选项 |
|--------|------|---------|
| 驱动类型 | 用户输入 | UART/SPI/I2C/Display/WiFi/BLE |
| 驱动框架 | 系统层级 | L0: 直接寄存器 / L2: HDF |
| 中断号 | 平台文档 | 从芯片 datasheet 提取 |
| DMA 使用 | 用户偏好 | 是/否（影响内存布局） |
