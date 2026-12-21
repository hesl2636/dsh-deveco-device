# import_kernel — 内核与 SDK 导入

**职责**：把内核与 SDK 导入 SoC 层——内核缺失时导入内核/补齐架构，导入 SDK 源码，建胶水层与兼容层，接通三层 BUILD.gn 依赖，补齐板级
config.gni 架构字段。

**本文档是 `import_kernel` 任务的唯一执行文档**。`create_project` / `sdk_analysis` 的产出是本任务输入，不在本文重复。

## 前置（开始前必须成立）

| 项 | 要求 | 不满足时 |
|----|------|---------|
| 前序任务 | `sdk_analysis` 已完成（`.conductor/contracts/sdk_analysis_<chip>.yml` 存在）；`create_project` 已完成（三层骨架存在） | 回对应任务 |
| `PROJECT.md` | 下列 TaskContext 字段齐备 | 走 `task-intake` 补齐 |
| 平台文档 | `cases/<chip>/platforms/<chip>.md` 可读 | 按本文默认值执行，并在 notes 记录 |

**TaskContext 字段**（`PROJECT.md` frontmatter）：

| 字段 | 用途 |
|------|------|
| `kernel_source` | 内核源码路径（如 `kernel/liteos_m`）——**该路径不存在则本任务负责导入**（步骤 1） |
| `arch` | 芯片架构（如 `cortex-m4`）——决定内核 arch 目录（步骤 1）与 `board_arch`（步骤 6） |
| `chip_sdk_source` | SDK 根目录——复制来源（步骤 2） |
| `vendor` / `chip` | 决定 `device/soc/<vendor>/<chip>/` 落点 |

### 动手前：读「决策标量」（别读整个 YAML）

`.conductor/contracts/sdk_analysis_<chip>.yml` **按 section 精确读**：

| section | 用途 |
|---------|------|
| `mode_decision.linker_mode` | 定模式（步骤 0），后续所有步骤只消费这一个值 |
| `sdk_index` | 各模块文件清单 + 逐文件 `needs_compile` + `include_deps` / `problem_files` / `header_conflicts` / `cmsis_compat` |
| `porting_decision.needs_compile_summary` | 不需编译的文件汇总（`skip_files`） |
| `porting_decision.third_party_modules` | 需复制的 third_party 模块 |

**两种模式的差异**（总览，各步骤的 `**条件**` 会再具体化）：

| 步骤 | generate | merge |
|------|----------|-------|
| SDK 复制 | 复制驱动源码（**不含**启动代码和 .ld） | **全量复制**（含一切：驱动、启动代码、.ld、examples） |
| 胶水层 | 创建 | 创建（SDK examples 里的配置不能直接用） |
| 驱动配置/兼容层 | 创建 | 创建 |
| BUILD.gn sources | 只含 `needs_compile: true` 的源码（不含启动文件） | 按 `needs_compile` 选择 + 含启动文件 |
| .ld 文件 | 不复制（后续任务新写） | **已复制**（后续任务直接 edit SDK .ld） |
| SoC BUILD.gn 结构 | `group + deps`（无 board_config） | `module_group + config("board_config")`（见步骤 5） |
| `-T` 位置 | config.gni `board_ld_flags`（**本任务一次成型**，见步骤 6） | SoC `board_config` 的 `ldflags`（见步骤 5） |
| `board_ld_flags`/`force_link_libs` | **本任务一次成型，唯一写入点**（后续节点禁改禁追加） | 同左 |

> **配置头两种模式都要建**：SDK 的配置文件通常在 `examples/` 下（每个 demo 一份），
> 不是 SDK 框架的一部分。OH 适配需要独立的配置头放在 `sdk/` 顶层。

### 本配置的产出物（创建/修改的文件清单）

**SoC 层**，基准目录：`device/soc/<vendor>/<chip>/`

| 文件 | 操作 | 适用模式 | 说明 |
|------|------|---------|------|
| `sdk/` 目录 | 复制 | 全部 | SDK 源码（复制范围按模式不同，见步骤 2） |
| `sdk/<sdk_glue_filename>` | 创建 | 全部 | SDK 配置头（文件名匹配 SDK 的 #include，见步骤 3.1） |
| `sdk/<vendor>_config/<vendor>_config.h` | 创建 | 全部 | 符号冲突修复（CoreDebug→DCB 等兼容宏 + 缺失宏补全，见步骤 3.2） |
| `sdk/BUILD.gn` | 创建 | 全部 | SDK 编译规则：merge 用 `module_group`（引用各子目录），generate 用 `static_library` |
| `sdk/<subdir>/BUILD.gn` | 创建 | merge | SDK 子模块编译规则：`kernel_module`（source_set）+ `config("public")`（include_dirs）。generate 模式不需要（SDK 源码在 `static_library` 中编译） |
| `BUILD.gn` | 修改 | 全部 | SoC chip 层 BUILD.gn。**结构按模式不同**（见步骤 5）：generate 用 `group + deps`，merge 用 `module_group + config("board_config")` |

**SoC 厂商层**，基准目录：`device/soc/<vendor>/`

| 文件 | 操作 | 适用模式 | 说明 |
|------|------|---------|------|
| `BUILD.gn` | merge：保留<br>generate：修改 | 全部 | SoC 厂商层。**必须提供 `config("public")`**：merge 的 `module_group` 自动创建；generate 的 chip 层是纯 group，只能改成 `group + config("public")` 自造（见步骤 5） |

**板级层**，基准目录：`device/board/<vendor>/`

| 文件 | 操作 | 适用模式 | 说明 |
|------|------|---------|------|
| `<vendor>/BUILD.gn` | merge：保留<br>generate：修改 | 全部 | board 厂商层。同 SoC 厂商层——generate 需 `group + config("public")` |
| `<vendor>/<board>/BUILD.gn` | 保留 | 全部 | board chip 层。scaffold 建的 `module_group` 已提供 `config("public")`，两模式都适用 |
| `<vendor>/<board>/liteos_m/config.gni` | 修改 | 全部 | 架构字段 + **`board_ld_flags` / `force_link_libs` 一次成型**（本任务唯一写入点，见步骤 6） |

## 步骤

### 步骤 0：定 mode

**文件**：无（只读 YAML，不产生产物）

**条件**：无

**动作**：读 `mode_decision.linker_mode` 得 `merge` / `generate`，**只判定一次**，后续所有步骤只消费这一个值。

**判据**：取到 `merge` 或 `generate`，并记入 notes。

**失败 →**：取不到或是别的值 → 回 `sdk_analysis` 重跑该 section，不要就地猜。

### 步骤 1：内核导入

**文件**：`<kernel_source>/`（`PROJECT.md` 的 `kernel_source`，通常 `kernel/liteos_m`）

**条件**：`kernel_source` 路径是否存在；内核 arch 目录是否存在（探测路径按 profile `board_config`：cortex-m 为
`arch/arm/<arch>/`，riscv32 为 `arch/risc-v/riscv32/gcc`）。**两条分支可同时成立**

**动作**：

1. **`<kernel_source>/` 不存在** → 导入完整内核源码到该路径，并接通 `BUILD.gn` / Kconfig。
2. **arch 来源按 profile `board_config.arch_source` 分叉（两架构规则相反）**：
   - **cortex-m（in-tree-first）**——内核在、但缺该芯片架构（如 `arch/arm/cortex-m3/gcc/` 不存在）→ 参照**最相近的架构**新增目录并实现
porting：`los_dispatch.S` / `los_exc.S` / `los_context.c` / `los_arch_context.h`，挂进 `arch/arm/BUILD.gn`。**SDK 自带的 arch（若有）
仅作参照材料，不直接采用**。

     **cortex-m0/m0+ 有现成模板**：复制 [`../../assets/arch_templates/cortex-m0/gcc/`](../../assets/arch_templates/cortex-m0/gcc/) 到 `//kernel/liteos_m/arch/arm/cortex-m0/gcc/`（保持 `cortex-m0/gcc/` 目录结构），无需从 cortex-m4 改。复制后还需改两处内核配置：

     - `//kernel/liteos_m/arch/BUILD.gn`：gate 名单 `if` 条件加 `"$board_cpu" == "cortex-m0"`
     - `//kernel/liteos_m/arch/arm/Kconfig`：新增 `ARCH_ARM_V6M`(bool) + `ARCH_CORTEX_M0`(bool, select `ARCH_ARM_V6M`+`ARCH_ARM_AARCH32`)；`ARCH_ARM_VER` 追加 `default "armv6-m" if ARCH_ARM_V6M`；`ARCH_CPU` 追加 `default "cortex-m0" if ARCH_CORTEX_M0 && !COMPILER_ICCARM` + `default "Cortex-M0" if ARCH_CORTEX_M0 && COMPILER_ICCARM`

     ```kconfig
     # arch/arm/Kconfig 新增项（插入位置对照同档已有 ARCH_CORTEX_M3）
     config ARCH_ARM_V6M
         bool

     config ARCH_CORTEX_M0
         bool
         select ARCH_ARM_V6M
         select ARCH_ARM_AARCH32

     # ARCH_ARM_VER string 追加 default（在已有 armv7-m 之前）
     default "armv6-m" if ARCH_ARM_V6M

     # ARCH_CPU string 追加 default（在已有 cortex-m3 之前）
     default "cortex-m0" if ARCH_CORTEX_M0 && !COMPILER_ICCARM
     default "Cortex-M0" if ARCH_CORTEX_M0 && COMPILER_ICCARM
     ```
   - **riscv32（SDK-first）**——读 `porting_decision.arch_source`：
     - `sdk`（SDK 带 `**/kernel_liteos_m/arch/**/gcc/`）→ **不动内核树**：SDK arch 目录随步骤 2 复制进 SoC 层，在步骤 4/5 编译（cst92f42
kernel_adapt 同款机制），include 用 SDK 自带 `arch/include`；步骤 6 的 `board_cpu` 填**核型号**（非空 → 树内选路全分支落空 →
`modules=[]`，零内核侵入）
     - `in_tree`（SDK 没有）→ 树内 `arch/risc-v/riscv32/gcc` 直接可用（`board_cpu=""` + `board_arch=rv32*`）
     - `none`（皆无，如 ECLIC 类核）→ **阻塞**（超出本 skill 支持边界——唯一出路是内核扩展，不在适配范围；判定依据 profile
`supported.blocked_when`）

```bash
# 目录名用连字符不是下划线；且不是每个架构都有 gcc 子目录（OH 树里 cortex-m3 只有 keil）
ls <kernel_source>/arch/arm/<arch>/gcc/          # cortex-m
ls <kernel_source>/arch/risc-v/riscv32/gcc/      # riscv32（in_tree 时）
find device/soc/<vendor>/<chip>/sdk -type d -path "*kernel_liteos_m/arch*" -name gcc   # riscv32（sdk 时，步骤 2 复制后）
```

两条都无需处理 → 跳过（仅 `ls` 确认）。

**判据**：cortex-m：`<kernel_source>/` 与 `<kernel_source>/arch/arm/<arch>/`（gcc 或 keil）均存在，新增架构时 `arch/arm/BUILD.gn`
已挂上该目录且 porting 文件与参照架构逐个对齐（m0 补目录时须同时把 `cortex-m0` 加进 gate 名单——`arch/BUILD.gn:37-38` 只列
m3/m4/m7/m33/m55）。riscv32：`arch_source=sdk` 时 SDK arch 目录在 soc 层就位；`in_tree` 时 `arch/risc-v/riscv32/gcc/` 存在。

**失败 →**：cortex-m 无可参照的相近架构 → 终止并回报，**不要凭猜写 porting 汇编**；riscv32 `arch_source=none` → 终止（阻塞项，回报用户）。

### 步骤 2：复制 SDK

**文件**：`device/soc/<vendor>/<chip>/sdk/`

**条件**：`linker_mode` 决定复制范围（`sdk_index.base_path` 给出 SDK 包内根路径）

**动作**：

**merge**——把 `sdk_index.code_root`（SDK 代码根）的内容复制到 `sdk/`：

```bash
cp -r "<chip_sdk_source>/<code_root>"/. device/soc/<vendor>/<chip>/sdk/
```

`sdk/` 下直接是代码树顶层（`lib/` `hardware/` `stack/` `third_party/` …）。契约里所有 `sdk_file` / `files[].path` 都相对
`code_root`，一律按 `sdk/<path>` 解析。

> **不要重新组织目录结构**——BUILD.gn 按 `needs_compile` 选择性引用 sources，不移动文件。

**generate**——只复制 `needs_compile: true` 的驱动源码（peripheral / clock / log 等）。**不含**启动文件与 `.ld`——后续任务全新写。

**判据**：`test -f "sdk/<linker_script.sdk_file>"` 通过（merge）。

**失败 →**：`sdk/` 下多出一层目录 → `code_root` 取错。

### 步骤 3：建 SDK 桥接头文件

**文件**：`device/soc/<vendor>/<chip>/sdk/` 下的头文件（路径与名字见下）

**条件**：无（两种模式都要做）。内容多寡由 SA 契约的
`header_conflicts` / `cmsis_compat` / `problem_files` / `include_deps` 决定

SDK 源码在 OH 环境编译时会遇到两类问题，解法不同，产物不同：

#### 3.1 给 SDK 填配置（SDK 缺什么才编译过）

**先查**（在**原始 SDK 源码目录**上跑，不是 `sdk/` 副本——
generate 模式 `sdk/` 里只有桥接文件，查不到）：

```bash
grep -rIhoE '#include *[<"][a-z_0-9]*(config|glue)[a-z_0-9]*\.h[">]' <chip_sdk_source>/ \
  | sort -u | grep -oE '[a-z_0-9]+\.h' | sort -u
```

🚨 查出十几个名字时需两轮过滤：
① SDK 已有同名文件且内容 >10 行的跳过（SDK 自带配置）；
② 消费者不在编译范围内的跳过——查到候选后，看谁在 `#include` 它，
如果消费者全部是 `needs_compile: false`（BLE 栈 .a、FreeRTOS、SDK 内核
porting 等），该头不用建。

**按过滤结果建文件**：

| 情况 | 做法 |
|------|------|
| SDK 缺这个文件 | 用该名建文件，填配置宏 |
| SDK 有模板但内容不适配 OH | 用同名建 OH 版（include 路径序遮蔽 SDK 模板） |
| SDK 无配置头机制 | 不建，notes 记排查结论 |
| 多个期望名、内容可合并 | 主内容放一个，其余建 3 行 `#include` 重定向包装 |

**填什么内容**（按需，不是每个文件都全有）：

| 内容类型 | 什么时候写 | 从哪取值 |
|---|---|---|
| 芯片配置宏（睡眠/时钟/日志/驱动使能） | SDK 驱动需要这些宏才编译过 | SA 契约 + SDK 示例多数一致 |
| API 桥接（SDK 的断言/延时/信号量 → OH 原语） | SDK 有 RTOS 适配钩子 | SDK 头声明的 API 签名 |
| 驱动使能宏 | 仅"使能制"SDK（配置头有 `*_ENABLED` 形态宏） | 本节点代码实际调用的驱动 |

**守卫名规则**：与文件名一致（`SDK_CONFIG_H`），不用 `__SDK_CONFIG_H__`——
SDK 用 `__X_H__` 形态判"是否已包含"，重名会让 SDK 提前跳过该配置。

**取值基线**：有示例配置抄默认，多示例分歧取多数一致；测试/调试开关一律关。

#### 3.2 解决符号冲突（SDK 和 OH 撞了怎么解）

**查** SA 契约逐项核对：
- `cmsis_compat`：CMSIS 符号冲突（如 `CoreDebug` 在 OH 被移除）
  → `#define CoreDebug DCB`
- `problem_files`：缺失宏补全（SDK 头定义了 `_MASK` 但缺 `_POS`）
  → 补全
- `include_deps`：结构体前置声明（禁用了 SDK 某模块但其他模块引用其类型）
  → 声明
- `header_conflicts`：同名头文件冲突（如 SDK 的 `features.h` 与 musl 同名）
  → include 路径序规避（不建文件，调 `board_include_dirs` 顺序）

**冲突宏放哪**：跟着 SDK 期望名走——SDK include 的配置头里有现成位置的
就写在那里；没有合适位置的建独立 `<vendor>_config/<vendor>_config.h`。

**无冲突时**也建 `<vendor>_config.h`（守卫 + 逐项排查结论注释），留排查痕。

> 🚨 兼容宏写在头文件里（只对包含它的编译单元生效），
> 不经 cflags `-D` 全局传入（会与 SDK 自身 `#define` 冲突）。
> SDK 原始头文件中的宏保持不动。

**判据**：查到的每个期望名都有对应文件且文件名逐字一致（或记了跳过理由）；
`cmsis_compat` / `problem_files` / `include_deps` / `header_conflicts`
每项都有处置（写了宏或记了结论）；未改 SDK 原始头文件。



### 步骤 4：建 SDK BUILD.gn

**文件**：`device/soc/<vendor>/<chip>/sdk/BUILD.gn`（merge 另需各子目录的 `BUILD.gn`）

**条件**：`linker_mode` 决定结构；有预编译库时才有 `needs_compile` 取舍

**动作**（四步，按顺序做）：

1. **选模式**——读契约 `mode_decision.linker_mode`：
   - merge → `sdk/BUILD.gn` 用 `module_group`，每个子目录建 `kernel_module`（source_set）
   - generate → `sdk/BUILD.gn` 用单个 `static_library`，sources 内联，不需要子目录 BUILD.gn
2. **填 sources**——从步骤 1 的 `needs_compile: true` 抄（不重新推导）：
   - 只收 `.c` 源码；Keil/IAR 的 `lib/keil`、armasm 语法的 `.s` 不进
   - `problem_files` 中 `action: exclude` 的不进
   - 协议栈源码：符号已由 ROM/库提供 → `false`；两处都没有且产品需要 → 改回 `true` 回写契约
   - 🚨 编译报 `unknown type name` = 聚合头循环包含 → 该 .c 标 `needs_compile: false`，
     函数从预编译库链接；porting 文件改 `#include "peripheral.h"` 让头完整展开
3. **补 include_dirs**——从 `sdk_index.modules.*.include_deps` 读，胶水层和兼容层目录排前；
   冲突目录按 `header_conflicts` 规则处理
4. **嵌套超 2 级时加 visibility**——`visibility += [ "//device/soc/<vendor>/<chip>/sdk:*" ]`

**merge 模式要点**：
- 每个子模块**显式写** `config("public") { include_dirs = [ "." ] }`（不依赖模板的 grep 启发式）
- 该模块 `#include` 的内核非导出目录（如 `//kernel/liteos_m/components/power`）也写进 `include_dirs`
- 启动文件在它所在的 SDK 子目录建一个 `kernel_module`，加 `-fno-stack-protector`（naked reset_handler）
- `third_party_modules` 中 `needs_copy: true` 的模块复制到 `sdk/third_party/` 并建 `kernel_module`

**generate 模式要点**：
- 不需要 `import liteos.gni`、不需要子目录 `config("public")`（板级 BUILD.gn 处理）

**merge 模板**（`sdk/BUILD.gn`）：

```gni
import("//kernel/liteos_m/liteos.gni")

module_group("sdk") {
  modules = [
    "lib/gcc",           # 启动文件 + .ld 所在子目录
    "hardware/peripheral",  # 驱动源码
    # … 按 SDK 实际子目录列
  ]
}
```

每个子目录的 `BUILD.gn`：

```gni
import("//kernel/liteos_m/liteos.gni")

kernel_module("gcc") {          # 名字 = 子目录名
  sources = [ "startup.c", ... ]  # 从 needs_compile: true 抄
  cflags = [ "-fno-stack-protector" ]  # 仅启动文件子目录（naked）
}

config("public") {
  include_dirs = [ ".", "//kernel/liteos_m/components/power" ]
}
```

**generate 模板**（`sdk/BUILD.gn`）：

```gni
static_library("nrfx_sdk") {
  sources = [ ... ]    # needs_compile: true 的全部源码
  include_dirs = [ "nrfx_config", ".", "//nRF5_SDK_17.1.0/modules/nrfx/..." ]
}
```

**判据**：`sdk/BUILD.gn` 按模式成形（merge `module_group` / generate `static_library`）；
`sources` 只含 `needs_compile: true` 的文件；`include_dirs` 覆盖桥接头文件目录。

### 步骤 5：改三层 BUILD.gn 依赖

**先读契约** `mode_decision.linker_mode`（merge / generate）——**只走一个分支**。

**文件与改法速查**（构建系统强制引用 `device/soc/<vendor>:public` 与 `device/board/<vendor>:public`）：

| 文件 | merge（常见路径） | generate |
|------|-----------------|----------|
| SoC chip `BUILD.gn` | `module_group` + `config("board_config")` | `group` + `deps` |
| 厂商层 ×2 `BUILD.gn` | 不动（scaffold 已建 `module_group`） | 改 `group` + 自造 `config("public")` |
| board `BUILD.gn` | 不动 | 不动 |

#### merge 模式（常见路径）

`device/soc/<vendor>/<chip>/BUILD.gn`：`module_group + config("board_config")`，集中管理 -T/libs/include_dirs。

```gni
import("//kernel/liteos_m/liteos.gni")

config("board_config") {
  PLF_LIB_PATH = "sdk/lib/gcc"
  ldflags = [
    "-Wl,-T" + rebase_path("${PLF_LIB_PATH}/<flash_ld>"),
    "-Wl,-T" + rebase_path("${PLF_LIB_PATH}/<rom_ld>"),
    "-L" + rebase_path("${PLF_LIB_PATH}"),
  ]
  libs = [
    "gcc",
    # newlib 方案追加 "c","m"（musl 方案严禁）；其余由 precompiled_libs 生成
    "<precompiled_lib_name>",
  ]
  include_dirs = [
    "./liteos_m",
    "./sdk",
    "./sdk/include",
    "${PLF_LIB_PATH}",
    "//commonlibrary/utils_lite/include",
  ]
}

module_name = get_path_info(rebase_path("."), "name")
module_group(module_name) {
  modules = [
    "sdk",
    # "liteos_m",  # generate_kernel_init 任务创建后取消注释
  ]
}
```

> `config("board_config")` 的 include_dirs 只需顶层路径。
> SDK 各子目录的 include_dirs 通过子模块 `config("public")` 递归汇总。

> 🚨 **`libs` 从 SA 的 `precompiled_libs` 生成，不手工反扫**（ch585 实证：漏挂 `libISP585.a` 会报 undefined）：
> 取本适配模块的 `precompiled_libs[]`：`link_method: libs` 的每个 `file` 用 `rebase_path` 全路径写进 `libs`；
> `ldflags` 的写进 `board_config`。反扫仅作验证：发现 SA 未记录的 `.a` 回 `sdk_analysis` 补录。

#### generate 模式

`device/soc/<vendor>/<chip>/BUILD.gn`：`group + deps`（不能用 `module_group`——sdk 是 `static_library`
无 `config("public")`，`module_group` 会引用不存在的 target）。

```gni
import("//kernel/liteos_m/liteos.gni")

group("<chip>") {
  deps = [ "sdk:<lib>" ]
}
```

厂商层 `BUILD.gn` 改成 `group + config("public")`——子模块是纯 group 提供不了，只能自造。

**判据**：SoC chip 层按模式成形；厂商层都能提供 `config("public")`；
`board_config` 的 `include_dirs` 覆盖 SDK 设备头依赖链；
sdk/ 每个 `.a` 已扫描：被引用的挂载、不挂的记理由。


### 步骤 6：补 config.gni（架构字段）

**文件**：`device/board/<vendor>/<board>/liteos_m/config.gni`

**条件**：`linker_mode` 决定 SDK 设备头路径放哪（merge → 步骤 5 的 `board_config`；generate → 本文件的 `board_include_dirs`）；`arch`
决定架构字段。

**动作**：在 create_project 创建的占位基础上补充：
- `board_arch` / `board_fpu` / `board_float_abi`
- `board_toolchain` / `board_toolchain_prefix` / `board_toolchain_path`（与 TaskContext.toolchain 的实际安装一致——profile
默认值可能不符，如默认 `riscv32-` 前缀而实装 `riscv64-`）
- `board_cflags` / `board_cxx_flags` / `board_asmflags`
- `board_include_dirs`
- `board_adapter_dir` / `board_configed_sysroot` / `storage_type`

> 🚨 **board_cpu/board_arch 分工**：
> - `board_cpu`：保持 scaffold 生成值（ARM 核型号；RISC-V `""`）。
> - `board_arch`：RISC-V 保持 scaffold 生成值；**ARM 由本步骤按 `arch/<family>.yml` 的 `variants` 补**（如 `cortex-m4→armv7e-m`、`arm9→armv5te`）——scaffold 对 ARM 不生成该行。
> - `arch_source=sdk`：清空两者，写 `board = "<board>"`，架构标志放进 `board_cflags`。
>
> 🚨 **board_toolchain_path**：自装工具链（不在构建系统 prebuilts 内）必须填 bin 目录**绝对路径**——
> GN 不展开 `~`；留空靠 PATH 时，构建调用的 ccache 子进程可能找不到编译器
> （ch585 实证，到 generate_kernel_init 才暴露）。prebuilts 内置工具链（arm-none-eabi 等）可留空。

> 🚨 **board_include_dirs 只保留板级和内核必需目录**——SDK 子目录已由步骤 5 的 `board_config` / 各子模块 `config("public")`
导出，**不要在这里重复**：
> - `"//device/board/<vendor>/<board>/liteos_m/include"` — board.h
> - `"//device/soc/<vendor>/<chip>/liteos_m"` — target_config.h（generate_kernel_init 任务创建）
> - `"//third_party/cmsis/CMSIS/Core/Include"`（**cortex-m 专属**）/ `"//commonlibrary/utils_lite/include"` /
`"//kernel/liteos_m/kernel/include"` / `"//kernel/liteos_m/arch/arm/common"`（**cortex-m**；riscv32 换
`//kernel/liteos_m/arch/risc-v/common`，CMSIS 目录不要）
>
> **例外：`target_config.h` 包含 SDK 设备头文件时**（如 `#include "cst92f42.h"` / `#include "nrf.h"`），其依赖链路径**必须**在全局可见。
因为 `target_config.h` 被 `los_config.h` 包含，`los_config.h` 被几乎所有 OH 组件包含（hilog/hiview/init/samgr 等）
，该路径必须在所有编译单元中可解析。按步骤 5 已定的形态放：
> - **merge**：放 SoC `config("board_config")` 的 `include_dirs`（随 `module_group` 传给所有编译单元）
> - **generate**：放这里的 `board_include_dirs`

**board_cflags 必须包含以下类别的 flag**（具体值从 `sdk_index` 读取；架构类别的取值按 profile `toolchain.arch_flags`）：
1. **架构标志**：与 board_arch/board_fpu/board_float_abi 一致——cortex-m 为 `-mthumb -mcpu -mfpu -mfloat-abi`；riscv32 为 `-march=rv32…
-mabi=ilp32`（`-march` 取值＝board_arch 原样，`-mabi`＝profile `abi.default`）
2. **平台宏**：SDK 头文件要求的芯片型号宏（如 -DCONFIG_CST92F42 / -DNRF52832_XXAA），从 `sdk_index` 各模块的 `special_cflags` 或 SDK
头文件分析获取
3. **-D__LITEOS_M__**：OH 内核头文件区分内核类型，所有 L0 必有
4. **-DCONFIG_NFILE_DESCRIPTORS=16**：`NR_OPEN_DEFAULT` / `TIMER_FD_OFFSET` 由它派生，默认 256 在小内存下过大。**不要传
`-DCONFIG_NQUEUE_DESCRIPTORS`**——`vfs_config.h:70` 的 `#define` 无 `#ifndef` 保护，传了必 redefinition，且 LiteOS-M 无 mqueue 描述符消费者
5. **-ffunction-sections -fdata-sections**：配合 board_ld_flags 的 --gc-sections 删除未用代码
6. **-O2 -std=c99**：嵌入式标准优化级别，C 标准统一 `-std=c99`
7. **-D__VTOR_PRESENT（cortex-m 的 M3/M4/M7）**：target_config.h 包含 SDK 设备头文件 → core_cm4.h 检查此宏，未定义时发 `#warning`，内核
arch 代码用 `-Werror` 编译，warning 变 error。**riscv32 换 profile `toolchain.defines`：`-D__RISC_V__` + `-D__LITEOS_M__`**（证据: qemu
config.gni:77-78）
> POSIX 可见性由构建系统全局 `_XOPEN_SOURCE=700` 保证（`build/lite/config/BUILD.gn:63`），
> 不需要自己加 `_POSIX_C_SOURCE` 或 `_POSIX_VERSION`。

> musl 方案下 `stdlib.h` 对 `abort/exit` 使用 C11 `_Noreturn`，g++ 不识别。**优先在 config.json 的 hilog_lite 组件设
`hilog_lite_disable_hilog_static = true`**（不编译 C++ 版 hilog.cpp，用 mini 纯 C 实现），仅在确需 featured C++ hilog 时才加
`-D_Noreturn=`。此 feature 由 `scaffold` 写进 config.json（`create_project` 阶段已配齐），本任务只校验（见 kernel_init.md §5.2）。

> ⚠️ **CMSIS 兼容宏**：若 `sdk_index.cmsis_compat` 记录了符号冲突（如 CoreDebug→DCB），兼容宏定义在 `<vendor>_config.h` 中（**步骤 3b**）
，**不**通过 cflags 传 -D。原因：cflags 的 -D 宏是全局的，可能与 SDK 自身的 #define 冲突（redefinition error）；兼容层头文件中的 #define
只在使用它的编译单元生效。

#### 6.1 SDK 头文件依赖闭包提取

`target_config.h` → SDK 设备头的 include 链可能很深（典型 BLE SoC 会拉入整个 stack 目录）。不要逐个报错补目录，一次性提取闭包。编译器名从 PROJECT.md 的 `toolchain` 读；`-isystem` 与 `-nostdinc` 恒配对。

```bash
ARCH_FLAGS="-mcpu=cortex-m4 -mthumb -mfpu=fpv4-sp-d16 -mfloat-abi=hard"   # 按 board_cflags 替换
DEFS="-D__LITEOS__ -D__LITEOS_M__ -D<该模块 defines>"
INC="<已确认目录...>"

# musl 方案
"<toolchain>" -H -fsyntax-only -std=c99 -nostdinc \
  -isystem <工具链>/lib/gcc/<target>/<ver>/include $ARCH_FLAGS $DEFS \
  -I<third_party/musl/porting/liteos_m/kernel/include> $INC \
  -x c - <<< '#include "<入口头>"' > /tmp/h.txt 2>&1

# newlib 方案
"<toolchain>" -H -fsyntax-only -std=c99 $ARCH_FLAGS $DEFS \
  $INC -x c - <<< '#include "<入口头>"' > /tmp/h.txt 2>&1

# 缺头 / 已解析目录
grep -oE 'fatal error: [^:]+: No such file or directory' /tmp/h.txt | sort -u
grep -E '^\.' /tmp/h.txt | sed 's/^\. *//' | xargs -n1 dirname | sort -u
```

> **探针红了的高发根因与修法**（修在**模块 BUILD.gn 的 defines**，不进全局 cflags）：
> SDK `features.h` 被 musl 同名头截获致宏链断（`__STATIC_FORCEINLINE` 未定义类）
> → defines 直接加芯片宏（如 `CONFIG_CST92F42=1`）。
> POSIX 可见性（off_t 等）由构建系统全局 `_XOPEN_SOURCE=700` 保证
> （`build/lite/config/BUILD.gn:63`），不需要自己定义 `_POSIX_C_SOURCE`。

#### 6.2 全量 .c 编译验证（闭包就位后必做，交付判据）

闭包探针只查语法（`-fsyntax-only`），**不编函数体**——厂商私有指令只有实际编译才暴露
（ch585 实证：`__wrap_memcpy` 内的 WCH 私有指令，syntax-only 全绿，
到 generate_kernel_init 才报 unrecognized opcode）。
闭包目录就位后，把步骤 4 sources 的**每个 .c** 逐个用 `-c` 编译——flag 与闭包探针相同，仅两处变化：
`-fsyntax-only` 换 `-c`，编译对象从入口头换成该 .c 文件：

```bash
ARCH_FLAGS="<架构标志：cortex-m -mcpu/-mthumb/-mfpu/-mfloat-abi；rv32 -march/-mabi>"
DEFS="-D__LITEOS_M__ -D<模块 defines>"
FILES="<步骤 4 BUILD.gn sources 的每个 .c>"

# musl 方案
for f in $FILES; do
  "<toolchain>" -c -std=c99 -nostdinc \
    -isystem <工具链>/lib/gcc/<target>/<ver>/include $ARCH_FLAGS $DEFS \
    -I<third_party/musl/porting/liteos_m/kernel/include> -I<闭包目录...> \
    -o /tmp/tu.o "$f" || echo "FAIL: $f"
done

# newlib 方案
for f in $FILES; do
  "<toolchain>" -c -std=c99 $ARCH_FLAGS $DEFS \
    -I<闭包目录...> -o /tmp/tu.o "$f" || echo "FAIL: $f"
done
```

- 全过 → 记 notes（文件数 + 零失败）
- 有 FAIL → 私有指令、冲突函数按 `problem_files` 机制做函数级裁剪（注释函数体、保留声明，与 `_sbrk` 的处理相同）；缺头文件 →
回闭包提取补目录后重跑

提取后按上表的 merge/generate 归属一次性加入。`examples/` 目录的 include 不抄。

`board_cxx_flags`：同 cflags 但用 `-std=c++17` 替代 `-std=c99`，去掉 C 专用告警抑制。
`board_asmflags`：同架构标志 + `"-x", "assembler-with-cpp"`（两个独立列表项）+ 平台宏 + `-D__LITEOS_M__`，不需要优化级别和标准。

**board_adapter_dir**：指向 SoC 层 `device/soc/<vendor>` 目录。

**`board_ld_flags` —— 本任务一次成型，唯一写入点（后续节点禁改禁追加）**，五段：

| 段 | 取值 |
|---|---|
| 架构标志 | `-mthumb` / `-mcpu` / `-mfpu` / `-mfloat-abi`，与 `board_arch`/`board_fpu`/`board_float_abi` 一致（链接器调汇编处理 `.S` 时也需要） |
| libc | `musl` → `"-nostdlib"`（防工具链 libc.a 混入 → multiple definition）；`newlib` → `"--specs=nosys.specs"`（`newlib_variant: nano` 时再加 `"--specs=nano.specs"`） |
| 入口 | merge → 空（SDK `.ld` 的 `ENTRY()` 控制入口）；generate → `"-e", "<entry_symbol>"`（符号名取 `startup_code.reset_handler.function_name`；**必须两个独立列表项**，不能合成 `"-e Reset_Handler"`） |
| `-T` | **merge → 空**（唯一归属步骤 5 的 SoC `board_config`；**双挂 = MEMORY region 重定义**）；**generate →** `"-Wl,-T" + rebase_path("//device/board/<vendor>/<board>/liteos_m/linker/<chip>.ld")` |
| 裁剪 | `-Wl,--gc-sections`、`-Wl,--build-id=none`（省 flash，避免 ROM bootloader 误读 note 段） |

> 🚨 **`-T` 放 SoC `board_config`（merge）须经依赖链传播到链接目标才生效**：`config("board_config")` 的 ldflags 经 `module_group`→deps 链传给链接目标；若链接目标未消费 board_config（public_configs 断链），`-T` **静默不生效**（镜像能编出，但运行时地址排布错位）。**保险做法：直接放 config.gni `board_ld_flags`**——`build/lite/config/BUILD.gn:173-179` 对它无 `defined()` 保护、全局应用，必有消费者。两者二选一，**勿双挂**（双挂 = MEMORY region 重定义，见上方 `-T` 行）。

**`--wrap`（仅 newlib）**：`_malloc_r` / `_free_r` / `_realloc_r` / `_calloc_r` / `_memalign_r` / `_malloc_usable_size_r` 六连 +
`_reallocf_r`。**musl 留空**——malloc 由 kal/posix 原生桥接，`__wrap_*` 在 map 里零命中。

**`force_link_libs`**：XTS bootstrap 强链清单，**从 `config.json` 动态读，不硬编码**。
本任务只管**写入侧**（config.gni 定义）；**消费方**（`--whole-archive + foreach -l`）
在 board `BUILD.gn` 的 `config("public")`——归 `generate_kernel_init` 步骤 6.1。

```gn
if (product_path != "") {
  product_conf = read_file("${product_path}/config.json", "json")
  force_link_libs = []
  foreach(bin, product_conf.bin_list) {
    if (bin.enable == "true") { force_link_libs += bin.force_link_libs }
  }
}
```

> **为什么必须在本任务一次成型**：`build/lite/config/BUILD.gn:173-179` 对 `board_cflags` / `board_cxx_flags` / `board_ld_flags` /
`board_include_dirs` **无 `defined()` 保护**——未定义即 GN gen 直接失败；而 `board_ld_flags` 的五段（架构标志 / libc / 入口 / `-T` / 裁剪）
在本任务**已全部可知**（`-T` 路径是 GLS 生成位置的确定约定）。拆给后续节点"追加"会产生**多写者 `+=` 链**，且第一个写者用 `+=`
对未定义变量会报 `Undefined identifier`。

**判据**：架构字段与 `arch` 一致；`board_cflags` 八类 flag 齐备；`board_include_dirs` 不含步骤 5 已导出的 SDK 子目录；`board_ld_flags`
五段齐备且 `-T` 归属正确（merge 无、generate 有）；`force_link_libs` 由 `read_file` 动态生成；`board_toolchain_path` 符合上述规则；
**sources 每个 .c 逐一 `-c` 编译零失败**。


## 怎么校验

> **完整构建**统一在 `validate_compile` 任务，本文不做；但**模块级验证**（sources 全量 `-c` 编译、
> sdk `.a` 引用扫描）是本任务的交付判据——工具链路径、`-mcpu`、私有指令、预编译库四类问题
> 在本任务就要暴露，不留到 `generate_kernel_init`。

契约 `import_kernel` 是唯一门禁（1 项：调本节点语义检查脚本，覆盖步骤 1~6 全部判据）。
**要把步骤 3.1 查出的配置头名传进去**——它是节点运行中才发现的产出，契约拿不到；不传该项降级为 ⚠：

```bash
bun run dsh-deveco-device/tools/shared/contract-engine.ts -- --worktree . \
  --task import_kernel --filter all \
  --vars '{"vendor":"<vendor>","chip":"<chip>","board":"<board>","glue":"<胶水层名，不含 .h>"}'
```

单独复跑/调试见契约头部注释。只看本配置的决策标量：

```bash
bash assets/skills/oh-chipadapt-l0/scripts/import_kernel_check.sh \
  --vendor <vendor> --chip <chip> --scalars
```

脚本覆盖步骤 1~6 全部判据 + 跨步骤排他检查（`-T` 归属），逐项 ✓/✗ 输出。

> **平台宏与 CMSIS 兼容宏不在脚本内**——宏名因芯片而异（`-DCONFIG_<CHIP>` vs `-D<CHIP>_XXAA`），按 `sdk_index` 的 `special_cflags` /
`cmsis_compat` 逐项人工核对。
