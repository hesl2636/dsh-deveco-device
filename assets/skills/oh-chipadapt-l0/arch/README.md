# arch profile（架构差异值的唯一真源）

`arch/<family>.yml` 是**架构级差异的唯一机读事实源**：ARM 与 RISC-V 不同的一切，只允许写在这里；契约、检查脚本、scaffold、参考文档**只消费、不重复**。

## 文件与命名

| 文件 | arch_family | 对应内核目录 | 人读知识（不在控制通路上） |
|---|---|---|---|
| `riscv32.yml` | `riscv32` | `kernel/liteos_m/arch/risc-v` | `cases/_generic/arch/risc-v.md`（待建） |
| `cortex-m.yml` | `cortex-m` | `kernel/liteos_m/arch/arm` | `cases/_generic/arch/cortex-m.md`（已有） |
| `arm9.yml` | `arm9` | `kernel/liteos_m/arch/arm` | `cases/_generic/arch/arm9.md`（待建；bk7238 实测沉淀） |

> 命名注意：family 名 `riscv32` 与内核目录名 `risc-v` 不同——family 是 TaskContext 维度的标识，内核目录在 `board_config.arch_dir` 里给。

## 为什么是静态的，不是运行时收集的

1. **它是门禁真源**：运行时生成 = 用 agent 刚产出的内容校验 agent 刚写的代码，自证循环，丧失约束力。
2. **它表达架构级不变量**（如 `los_exc.S:149/181` 需要 `__except_stack_top`），只随内核 arch 代码变化，不随芯片变化。
3. **芯片级事实另有归属**：`.conductor/contracts/sdk_analysis_<chip>.yml`（运行时产出）。两者是常数 vs 变量的关系，不能混。

## 读取方式（已接线）

**脚本消费**：`../scripts/arch_profile.sh` 是共享读取库（被各 `*_check.sh` `source`），提供 `ap_detect_arch / ap_scalar / ap_subscalar / ap_list / ap_sublist / ap_map / ap_variant_field / ap_board_arch_legal`；arch 探测按各 profile 的 `match.arch_prefixes`（前缀）与 `variants.*.board_arch`（字面值）匹配——**新增 family ＝ 新增 profile 文件 + `ap_board_arch_legal` 一个 case（其余脚本零改动）**。探测失败 exit 2（fail-closed）。

**文档消费**（agent 执行任务时 grep，不起解释器）：

```bash
# 工具链前缀与 arch 目录
sed -n '/^toolchain:/,/^board_config:/p' arch/riscv32.yml | grep -m1 'prefix:'
grep -m1 '^  arch_dir:'   arch/riscv32.yml
```

**效率约束**：热路径（检查脚本/agent 每节点都读）一律 `grep`/`sed`/`awk`，**禁止 python-yaml**——一次解释器启动就是秒级，×6 节点 ×N 轮回归不划算。为此本目录的 YAML 刻意写成 grep 友好形态：标量单行、列表块序列（`- item`）、行尾 `#` 注释（读取库视注释行为透明）。

## 维护规则

- **由人维护**，谁改内核 arch 代码谁更新 profile，与 `contracts/*.yml` 一起走 code review。
- **每条带载荷的值必须有 `# 证据:` 注释**（file:line，指向 OH 内核树），保证可追溯。
- **对齐自检**：改任一 profile 后必须重跑 `bash scripts/arch_profile.sh --check`（各文件顶层键集 + `arch_source` 子键对齐校验），防止渐进漂移。
- **不做**：不从 SDK 扫描生成；不由 `sdk_analysis` 节点产出；不写回本目录（运行时缓存进 `.conductor/`）。

## schema（v1）字段速览 —— 消费方索引

> 消费分三类：**[脚本]**＝检查脚本经 `arch_profile.sh` 机读；**[文档]**＝agent 执行任务时 grep；**[索引]**＝人读知识 / 文档写作素材（不在控制通路）。

| 块 | 键 | 消费方 |
|---|---|---|
| `match` | `arch_prefixes` / `arch_normalize` | [脚本] `ap_detect_arch`（family 匹配）、scaffold（型号归一） |
| `supported` | `default` / `blocked_when[]` | [文档] check_environment 步骤 1 的 ABI 预检与步骤 2 的阻塞判定；[脚本] import_kernel_check（arch_source=none 分支即 ECLIC 阻塞的落地） |
| `toolchain` | `prefix` / `probe_binary` / `probe_candidates` / `abi.{default,blocked,note}` / `arch_flags` / `defines` | [脚本] scaffold（prefix）、import_kernel_check（abi.blocked 断言）；[文档] task-intake 探测表、check_environment（安装说明/ABI 预检）、import_kernel 步骤 6（arch_flags/defines）、validate 命令前缀。**prefix 是默认值——工具链是芯片/SDK 属性，可覆盖** |
| `board_config` | `arch_dir` / `variants.<变体>.*` / `arch_source.*` / `variant_gaps` | [脚本] scaffold（variants：board_cpu/board_arch/select_kconfig）、import_kernel_check（合法 board_arch）；[文档] check_environment 步骤 2、import_kernel 步骤 1（arch_source 规则：RISC-V＝SDK-first，ARM＝in-tree-first——同键不同值） |
| `kconfig` | `required` / `forbidden` / `tick_knob` / `notes` | [脚本] kernel_init_check S3-8（required 映射 / forbidden / tick 旋钮，两架构同一段代码）；[文档] kernel_init 步骤 3/7 |
| `startup` | `model` / `generate_file` / `entry_symbol` / `entry_section` / `steps` / `final_call` / `merge_action` / `fpu` / `vector` / `model_notes` | [脚本] interrupt_vector_generate_check（generate_file/entry_*/vector.entry_symbol/final_call，riscv 分支）；[文档] interrupt_vector_riscv.md（骨架蓝本）、sdk_analysis 步骤 3（OH 必需步骤清单）、kernel_init S3-7（fpu 帧） |
| `interrupt` | `model` / `handler_bridge` / `bridge_jump_style` / `controller` / `controller_unsupported` / `prio` / `irqs` / `board_glue.*` | [脚本] interrupt_vector 两个检查脚本（board_glue.api_required / soc_defines）；[文档] interrupt_vector.md（桥接映射真源）、interrupt_vector_merge（handler 语义）、task-design-planner（中断控制器决策点） |
| `linker` | `entry` / `output_format` / `sections_keep` / `required_symbols.{kernel,convention}` / `data_copy` / `gp` / `heap` / `stack` / `forbidden_in_generate` / `merge_rules` | [脚本] linker_generate_check（全块驱动，两架构同一段代码）；[文档] linker_generate（骨架+符号共享节）、linker_merge（merge_rules/heap 形态）、linker_script（红线） |
| `tick` | `source` / `max_response` / `knob` / `board_registers` | [文档] sdk_analysis 问题 4（core_timer 特则）、kernel_init 步骤 3（TICK_RESPONSE_MAX/knob）、interrupt_vector_riscv（asm/soc.h 的 MTIMER） |
| `known_traps` | （列表，一行一坑 + 证据指针） | [索引] SKILL.md 禁止表（RISC-V 行）、kernel_init 陷阱 |

## 对齐三原则（各 profile 的硬约束）

**为什么必须对齐**：若各 profile schema 不同型，消费者（脚本/scaffold）就得"先判 arch 再取键"——等于把架构分支从文档层搬进读取层，单一真源名存实亡。

| # | 原则 | 含义 | 反例（禁止） |
|---|------|------|-------------|
| 1 | **同概念 → 同键同型** | 值可以不同（甚至语义相反，如 `prio` 方向），键名与类型必须一致 | `heap.size` vs `heap.end`；`fault_csrs` vs `fault_regs` |
| 2 | **缺概念 → 键仍在，值为 `null`/`{}`/`[]`** | 保证 schema 完整，消费者永不 KeyError；配一行注释说明为何缺 | 单侧删键（cortex-m 曾缺 `kconfig.forbidden`） |
| 3 | **模型差异 → 收进同名子块** | 子块两边都存在，**子键随同级的 `model` 判别字段而变**；这些子块只被 arch 感知的文档/检查消费 | 把模型差异摊平到顶层（导致键集合漂移） |

**模型子块清单（规则 3 适用）**：`startup/vector`、`startup/fpu`、`interrupt/board_glue`、`linker/gp`、`linker/stack`——判别字段为 `startup.model` 与 `interrupt.model`（`hardware_vector_table` / `single_trap_entry`）。

**数据容器清单（键名是数据不是 schema，不必跨架构一致）**：`match/arch_normalize`、`board_config/variants`、`kconfig/required`、`interrupt/handler_bridge`、`interrupt/irqs` 及 `known_traps` 自由文本列表。

**对齐校验**：`bash scripts/arch_profile.sh --check`（顶层键集 + `arch_source` 子键一致）——**改任一 profile 后必须重跑**。

## 符号冻结说明（linker.required_symbols）

`required_symbols.kernel` 是**内核硬依赖**（改不了，改了链接失败/崩溃）；`required_symbols.convention` 是本 skill **一次性冻结的约定**——generate 模式下 `los_start.S`/`startup_<chip>.S` 与 `<chip>.ld` 由本 skill 同时刻写，符号名是它自己定的契约。改动任一侧须同步另一侧 + `linker_generate_check.sh` + `linker_generate.md` 符号共享节。
