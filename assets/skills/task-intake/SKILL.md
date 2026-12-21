---
name: "task-intake"
description: "OpenHarmony 芯片适配任务信息收集。用户请求适配/移植/bring up 芯片、跑 XTS 等芯片适配/测试任务时首个调用；只做信息收集：解析输入、匹配缺失字段、通过 intake_form 问卷产出 TaskContext 并写入 PROJECT.md，不执行适配/编译/烧录/编排。"
---

# OpenHarmony 芯片适配任务信息收集（仅收集，不执行）

## 技能定位

- **只做**：解析输入 → 匹配 schema → 找缺失 → 启动 HTML 问卷（`intake_form`）→ 输出 TaskContext → 持久化 PROJECT.md
- **收集入口只有一个**：`intake_form` 问卷（字段说明、必填/可选、默认值、档位联动都在页面里），不逐条追问
- **不填默认值**：默认值由后续执行型 Skill 按需应用；本技能只回填有实测或用户明确依据的值
- **不执行**：不生成适配代码、不编译/烧录、不跑 XTS、不分析日志、不编排 DAG、不调用其他 Agent

## 触发场景

用户输入含以下任一模式时**首个调用**：

| 触发词 | 示例 | 推断 task_type |
|--------|------|---------------|
| 适配 / 移植 / bring up / 跑起来 | "适配 nrf52832" | chip-adapt |
| 跑 XTS / 跑测试 / 兼容性测试 | "跑 XTS 看看通过率" | xts |
| 两者同时出现 | "适配 nrf52832 并跑 XTS" | chip-adapt+xts |

## 调用判定

1. 读 `PROJECT.md` 的 TaskContext
2. 解析用户输入，抽取已知字段
3. 按步骤 2 的公式算 `missing`；**为空则跳过收集**，直接返回 TaskContext（frontmatter + 预填）
4. 非空则执行步骤 1–5

## 必填信息（8 类）

`intake_form` 一次呈现全部字段；`task_type` 从用户输入推断，推断不确定时才问。

| 类别 | 字段 | 示例 |
|------|------|------|
| **A. 芯片身份** | chip, vendor, arch, toolchain | nrf52832, nordic, cortex-m4, arm-none-eabi-gcc |
| **B. 产品身份** | product_name, prod_vendor | nrf52832, nordic（板级目录名 = product_name） |
| **C. 内存规格** | ram_size, flash_size, **solution_tier** | 64, 512, 32k |
| **D. 源码** | kernel_source, chip_sdk_source | kernel/liteos_m, /path/nrfx |
| **E. 任务范围** | task_type, system_level | chip-adapt, L0 |
| **F. 烧录日志** | flash_method, log_source | jlink, rtt |
| **G. 适配偏好** | sdk_startup_policy | auto |
| **H. 多核判定** | multicore（true 时追加 target_core） | 单核 / 多核（AP+CP） |

**Agent 需要知道的字段语义**（用户侧取值与判断依据见问卷页面）：

- `arch`：多核/异构芯片（AP+CP、SMP、AMP、big.LITTLE）时必须填**运行 OpenHarmony 的目标核**架构（通常 AP/应用核），不是引导核/CP/无线协处理器核——判定见「arch 语义守门」
- `solution_tier`：本次适配基线档位（`32k` / `64k`），**必须由用户选择，Agent 不推断、不代选**；只能 ≤ `ram_size`，可选档位由问卷按 RAM 过滤。选低档即按低档适配，物理 RAM 更大也不回退
- `kernel_source`：默认 `kernel/liteos_m`，用户可在问卷中修改
- `chip_sdk_source`：用户必须明确给出（路径 / git URL / "尚无需要从头写"三选一）；选「尚无 SDK」时写入字面量 `none`（下游按从零实现处理，**不要当路径去 `ls`**）
- `toolchain`：Cortex-M / RISC-V 分别填 `arm-none-eabi-gcc` / `riscv32-unknown-elf-gcc`；其他架构填名称或可执行文件路径。路径场景建议把工具链 `bin` 加入 PATH，保证 `nm` / `objcopy` 可被找到
- `jlink_device`：JLink 器件库名，带封装后缀，与 chip 名不同（填模板前必须问到）

## 条件必填

仅在条件命中时追问，不预问：

| 条件 | 追加字段 | 说明 |
|------|---------|------|
| `task_type == chip-adapt` 且 `sdk_startup_policy == auto` | 问卷确认 | 适配方向的关键分叉点 |
| `chip` / `vendor` 已填（问卷自动显示） | `adapt_mode` | 默认 `fresh`；`task_type=xts` 时自动 `reuse` |
| `multicore == true` | `target_core` | 运行 OpenHarmony 的适配核（问卷确认） |
| `flash_method == jlink` | `jlink_device` | JLink 器件库名，非 chip 名 |

**adapt_mode 语义（由问卷决定，Agent 不自行推断）**：默认 `fresh`，用户把 `task_type` 改成 `xts` 且未手动改过时自动切 `reuse`；只有工具扫描到 `vendor/<vendor>/<product>/config.json` 才会出现「选择已有产品」下拉，选中后覆盖 `product_name` / `prod_vendor`（`reuse_product` 本身不落盘）。没有候选产品时即使选了 reuse 也只能按全新工程走。`reuse` 值供 conductor 裁剪 DAG 主链（只留 CE1 → VC → VF）。

## arch 语义守门（多核芯片）

问卷的「单核 / 多核」只回答核数，不回答"哪个核跑 OpenHarmony"。`multicore` 为 `true` 或 `unknown` 时，`arch` 必须是**运行 OpenHarmony 的目标核**架构（通常是 AP/应用核）：

- **采信顺序**：用户明确指定 → 案例库实测值 → 用户口述的 SDK 事实（OH/RTOS 移植层所在核、被引导核**最后释放拉起**的核、核名含 AP/APP/application）
- **不是目标核的判据**：SDK 文档列的 CPU0/第一个核、bootrom 直启核、跑 WiFi/BT 的 CP 无线核、主频标注更高的核
- **反例**：BK7259 = CP（cm52×2，引导核）+ AP（CPU2 cm55，跑 OpenHarmony LiteOS-M，由 CP 拉起）→ `arch` 应为 `cortex-m55`；误填 cm52 会让整个适配方向错误
- `unknown` 且证据表明单核 → 回填 `multicore: false`，不再追问目标核
- 证据不足时不猜也不留空：把推断值 + 理由放进问卷待确认，让用户纠正

## 信息收集流程（5 步，严格按序）

> 步骤 1–2 只做解析与预填，不向用户提问；步骤 3 只通过问卷收集。问卷不可用即 BLOCKED，不退回 `question`。

### 步骤 1：预填（只生成 defaults，不做环境探测）

不做 `ls` / `which` / `hb env` / `oh_set`。可填的值只有三处：

1. **用户输入**：自然语言里已明确给出的字段
2. **`PROJECT.md`**：复用已声明字段（旧格式「芯片适配规则」段先转写）；它同时是「调用判定」跳过收集的依据
3. **案例库**：`cases/<chip>/platforms/<chip>.md` 存在时读 frontmatter 预填 `arch`、`ram.size_kb→ram_size`、`flash.size_kb→flash_size`、`log_channel→log_source`、`flash_method`、`vendor`、`levels→system_level`、`multicore`（true 时含 `target_core`），与用户已给值取交集；标 L1/L2 直接按步骤 4 中止，不启动问卷。这是**跑通实测值，不是默认值**（对「必填缺失禁默认值」例外）

只填有依据的值，其余留空交问卷。**`arch` / `multicore` 不从模型知识猜测**——`arch` 填错会让工具链选择、启动分析、链接脚本方向全错；案例库有实测值时才预填，其余由用户在问卷里确认（判定规则见「arch 语义守门」）。

### 步骤 2：匹配 schema 找缺失

```
missing  = (必填字段 ∪ 条件必填) − (用户输入 ∪ PROJECT.md ∪ 案例库预填)
conflict = 字段间约束违反（如 ram=64K 且 heap>60K）
```

`missing` 为空且无 `conflict` → 直接跳到步骤 4。

### 步骤 3：问卷收集

只使用 `intake_form` HTML 问卷。工具不可用、超时或用户无法打开浏览器 → **标记 BLOCKED**，提示用户修复后重新 `start`；不退回 `question` 逐项收集。

1. **只预填与当前芯片相关的已知值**：确有依据的字段作为 `defaults` 传入（键 = TaskContext 字段名），来源用 `sources` 标注：
   ```
   intake_form(op="start",
     defaults={chip:"nrf52832", vendor:"nordic", arch:"cortex-m4", ram_size:64, flash_size:512, ...},
     sources={chip:"user_input", ram_size:"case_library", ...})
   ```
   - **不要**传与本芯片无关的环境信息（本机装的工具链、工作区路径、`device/soc` 里其他芯片）——这些不是 TaskContext 事实
   - 没把握的字段**留空**，让用户在问卷里直接填
2. **展示 URL**：`start` 会立即返回问卷 URL（并尝试自动打开浏览器）。原样展示给用户，说明「在浏览器填写并提交后，我这边会自动继续」
3. **等待提交**：紧接着调用 `intake_form(op="wait", timeout_sec=900)`——阻塞直到用户点「提交并返回给 Agent」，返回 `answers` / `sources` / 可直接写入 PROJECT.md 的 YAML
   - `start` 与 `wait` 是**两次独立调用，缺一不可**；只 start 不 wait 会拿不到答案
   - 用户已提前提交时 `wait` 立即返回，无额外等待
4. **收尾**：拿结果走步骤 4/5；`wait` 超时（默认 900s）时表单仍有效则再 `wait` 一次；确认用户无法使用浏览器 → `intake_form(op="cancel")` 关闭服务并标 BLOCKED。问卷结果里的 `notes` 只写入 PROJECT.md 正文，不落 frontmatter

### 步骤 4：支持性判定与输出 TaskContext

**输出前判支持性**：支持范围 = **L0 + cortex-m 系列 / risc-v32 系列 / arm9 系列（ARMv5TE，如 armv5te、arm968e-s）**（MCU 类，无 MMU）。`system_level` 非 L0，或 `arch` 前缀 ∉ `cortex-m*` ∪ `rv32*` ∪ `armv5*` ∪ `arm9*` → **中止**（BLOCKED，不输出 yaml、不落盘、不开始执行），向用户说明：

- 结论与依据：`芯片 X → 架构 Y / 层级 Z 不在支持范围`
- 出路：核对芯片型号是否输错；或换受支持芯片
- 纠正出口：架构判断有误时直接回复正确架构型号，重新判定后继续收集

变体未入 `arch/<family>.yml` 的 `variants`（cortex-m 按 `arch_normalize` 归一后对照）**不算不支持**——最多提示一句「该架构变体未铺垫，适配过程中需额外补齐内核 arch 移植」，照常继续收集。

支持 → 输出 task_context：

```yaml
task_context:
  # A. 芯片身份
  chip: nrf52832
  vendor: nordic
  arch: cortex-m4                # 多核芯片 = 运行 OH 的目标核架构（通常 AP 核），非引导/CP 核（见「arch 语义守门」）
  toolchain: arm-none-eabi-gcc   # L0 必填（arch 决定）；rv32* 例：riscv32-unknown-elf-gcc
  # arch_family（cortex-m / riscv32）：不收集、不落盘——由消费方按 arch 前缀惰性推导
  # B. 产品身份
  product_name: nrf52832
  prod_vendor: nordic
  # C. 内存规格
  ram_size: 64
  flash_size: 512
  solution_tier: 32k             # 32k | 64k；必须 ≤ ram_size；本次适配基线
  # D. 源码
  kernel_source: kernel/liteos_m
  chip_sdk_source: <SDK 路径>     # 或 none = 尚无 SDK（从零实现，不要当路径 ls）
  # E. 任务范围
  task_type: chip-adapt
  system_level: L0                # 当前仅支持 L0
  # F. 烧录日志
  flash_method: jlink
  jlink_device: nRF52832_xxAA     # flash_method=jlink 时必填：器件库名，带封装后缀
  log_source: rtt
  # G. 适配偏好
  sdk_startup_policy: auto        # auto | sdk_required | oh_preferred
  # H. 多核判定
  multicore: false                # false | true | unknown；true 时 arch = 目标核架构
  target_core: ~                  # 仅 multicore=true 必填；单核留 ~ 或不落盘——禁止裸 -（YAML 解析为序列条目标记，frontmatter 报错）
  # 适配方式（问卷默认 fresh；task_type=xts 自动 reuse）
  adapt_mode: fresh               # reuse=复用已有板级和产品配置（DAG 裁剪） | fresh=全新适配
```

### 步骤 5：持久化到 PROJECT.md

读 `cases/templates/PROJECT.md` 模板，实例化为工作区根 `PROJECT.md`：frontmatter 字段按步骤 4 的 task_context 填真值（`task_context_confirmed: false`、`updated_at` 当天），正文三段（适配信息总结 / 架构决策 / 任务范围）初始保留模板注释、随任务推进更新。复用已有 PROJECT.md 时只更新字段值，不动结构。

- `task_context_confirmed` 初始写 `false`，由 `conductor_plan(action=confirm_context)` 置 `true`
- 不确定的可选字段（board_name 等）不写
- 落盘后同芯片任务直接读 frontmatter 即可跳过本 Skill；conductor 工具与所有专项 Agent 共享这一份 TaskContext

交回主流程，由后续专项 Skill 消费。

## 收集策略（防发散）

1. **只用问卷**：工具不可用/超时/无浏览器 → BLOCKED，不退回 `question`
2. **只补缺失**：已知字段不重复问；预填只传与当前芯片相关且有依据的值
3. **不预问选填**：选填字段（heap_size/stack_size/drivers 等）由后续执行型 Skill 按默认值应用
4. **不解释下游用法**：不说后续 Skill 怎么消费这些字段，不解释 merge 技术差异
5. **不调用执行工具**：除读/写 PROJECT.md 外，不调用 compile/flash/verify/探测命令
6. **不编排其他 Agent**：不调用 conductor、不委派子任务
7. **BLOCKED 出口**：问卷不可用或信息仍不完整 → 输出「信息不足清单」交回用户；禁止猜测
8. **必填缺失禁默认**：必填字段缺失时禁止用默认值蒙混（G 类除外：`sdk_startup_policy` 默认 auto）

## 边界（明确不做什么）

- ❌ 不生成适配代码（交给 code-agent 通过路由表加载对应 skill）
- ❌ 不编译/烧录（交给 oh_compile / oh_jlink_flash 等执行型工具）
- ❌ 不跑 XTS（交给 validate skill）
- ❌ 不分析崩溃（交给 oh_l0_logs 等日志工具）
- ❌ 不填默认值、不编排 DAG（分别交给执行型 Skill / conductor）
- ✅ 只做：收集 8 类必填 + 条件必填 → 输出 TaskContext → 持久化 PROJECT.md
