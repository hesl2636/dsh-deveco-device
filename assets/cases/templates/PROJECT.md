---
# TaskContext（task-intake 产出）
chip: <芯片型号>
vendor: <厂商>
arch: <架构，如 cortex-m4>              # 静态字段：优先取 .opencode/cases/{chip}/platforms/{chip}.md frontmatter
toolchain: <L0 必填：交叉工具链，arch 决定（arm-none-eabi-gcc / riscv32-unknown-elf-gcc）>
product_name: <产品名>
prod_vendor: <产品厂商>
ram_size: <数字 KB，如 64>              # 静态字段，同上
flash_size: <数字 KB，如 512>           # 静态字段，同上
solution_tier: <32k | 64k>              # 适配方案档位：必须 ≤ ram_size；可低于物理 RAM（如 64K 芯片选 32k → 本次按 32K 基线适配）
kernel_source: <内核源码路径，如 kernel/liteos_m>
chip_sdk_source: <SDK 路径>
task_type: <chip-adapt | xts | chip-adapt+xts>   # 任务态字段：每次任务可不同
system_level: <L0>                      # 当前仅支持 L0
flash_method: <烧录方式，如 jlink>      # 静态字段，同上
jlink_device: <JLink 器件库名，如 nRF52832_xxAA>   # flash_method=jlink 时必填：器件库名≠芯片名，静态字段同上
log_source: <日志源，如 rtt>            # 静态字段，同上（platforms 对应字段名为 log_channel，预填时映射）
board_name: <板名，可选，缺省 = product_name>
sdk_startup_policy: <auto | sdk_required | oh_preferred>
multicore: <false | true | unknown>     # 多核判定（task-intake H 类）
target_core: <运行 OpenHarmony 的核，如 AP 核；仅 multicore=true 时填写>
adapt_mode: <reuse | fresh，问卷默认 fresh；task_type=xts 时自动 reuse——reuse 仅在有可复用产品（vendor/<vendor>/<product>/config.json）时才有意义，DAG 裁剪为编译烧录>
task_context_confirmed: false           # 门 1 确认后由 conductor_plan(confirm_context) 置 true
updated_at: <日期>
---

# OpenHarmony 芯片适配工程（<项目名>）

> 本文件是 task-intake 的 TaskContext 持久化落点（conductor 门 1 复用）。任务态信息每次 run 动态变化；适配完成后静态字段沉淀回 `.opencode/cases/{chip}/platforms/{chip}.md` frontmatter。
> **静态字段优先来源**：`.opencode/cases/{chip}/platforms/{chip}.md` frontmatter（arch/ram/flash/flash_method/log_channel 等，芯片已入库时 task-intake 直接预填）。

## 适配信息总结
<!-- 1-2 段：当前适配状态、已完成阶段、关键里程碑、遗留问题 -->

## 架构决策
<!-- 关键选择及理由：堆栈分配方案、IPC 限制值、SDK 集成方式、RTT 缓冲大小等。
     有决策价值的沉淀到 .opencode/cases/{chip}/designs/{task}/（SDD），此处只留任务期速记 -->

## 任务范围
<!-- 本次边界：包含/排除的子系统、XTS 测试范围、验收标准 -->
