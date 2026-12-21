# OpenHarmony 构建与镜像诊断（L0）

```yaml
---
applies_when: {levels: [L0]}          # 使用 OH 轻量系统构建（hb/gn/ninja）的所有芯片
levels: [L0]
source:
  - "OpenHarmony 轻量系统构建指南（docs/zh-cn/device-dev/liteos）— hb 工具、开发环境、编译指导"
  - "OpenHarmony 轻量系统 porting 无线芯片 — vendor/device 目录结构规范"
  - "GNU Binutils 文档 — objcopy ihex 格式（type 00/01/02/04/05 记录）"
  - "GN Quick Start / ninja 手册 — 构建规则与增量机制"
verified_on: [nrf52832, fm33lg0, cst92f42]
---
```

## 陷阱签名（附表）

| 签名 | 指向 |
|---|---|
| 烧录器拒收镜像（"file invalid"类） | bin→hex 地址归零（镜像格式规范） |
| hex 首行 `:02000002…`（type 0x02） | 同上（bin 转 hex 标志特征） |
| 烧录"成功"但不启动 | 镜像基址与链接 ORIGIN 不一致（镜像格式规范） |
| 双 libc 混链的未定义崩溃（异常上下文 printf 二次 fault / `_svfprintf_r`） | 链接 -lc / 覆盖 newlib（libc 供给规范） |
| 修改 BUILD.gn 后行为/体积不变 | ninja 增量缓存不重 gn（编译管线） |
| 编译找不到头文件（占位符宏全空） | include_dirs 顺序错，命中 SDK templates 占位（编译管线 gn 部分） |
| hb set 无产品可选 | config.json 产品名/路径不符三层契约（目录契约） |
| `May only use "." for identifiers` | → 诊断 GN#1（链式取值） |
| `Replacing nonempty list`（configs） | → 诊断 GN#2（kernel_module configs=） |
| `Item not found`（`configs -=`） | → 诊断 GN#3（cflags 覆盖） |
| `Duplicate definition of` / `Duplicate definition of 'public'` | → 诊断 GN#4（换名） |
| `Dependency not allowed` | → 诊断 GN#5（visibility） |
| `asm` 处语法报错 | → 诊断 GN#6（defines asm=__asm） |
| GN 参数含空格未拆项（`"-e Reset_Handler"`） | → 诊断 GN#7（拆列表项） |
| `undefined reference to 'memset'`（newlib） | → 诊断 SDK#1（-nostdlib） |
| 编译报宏未定义、但配置头里已定义 | → 诊断 SDK#2（胶水层文件名） |
| `multiple definition`（重复符号；按目录批量引用 SDK） | → 诊断 SDK#3（needs_compile） |
| `unknown type name`（porting 文件） | → 诊断 SDK#4（循环包含） |
| `sdk/` 下多出一层目录 | → 诊断 SDK#5（code_root） |
| GN gen `no BUILD.gn`（SDK 子目录有 .c 无构建文件） | → 诊断 SDK#6（子目录缺 BUILD.gn） |
| GN 报 `//device/soc/<vendor>:public` 找不到 | → 诊断 BUILD#1（config("public")） |
| GN 报 `Undefined identifier board_ld_flags` | → 诊断 BUILD#2（一次成型） |
| `MEMORY region ... redefined` | → 诊断 BUILD#3（-T 双挂） |
| `undefined reference`（漏挂预编译 .a） | → 诊断 BUILD#4（nm 扫描挂 libs） |
| ccache 子进程找不到编译器 | → 诊断 BUILD#5（toolchain_path 绝对） |
| 探针全绿但真机构建炸 | → 诊断 PROBE#1（假绿灯） |
| 服务不初始化（hctest 等服务不初始化；`__zinitcall_sys_service_start == _end`） | → 诊断 LD#1（多词段名点号） |
| `.zinitcall` 被 `--gc-sections` 删除 | → 诊断 LD#2（注入位置） |
| `section .zinitcall already defined` | → 诊断 LD#3（SDK 已有同名段） |
| `undefined reference to __heap_start` | → 诊断 LD#4（heap 符号名） |
| `cannot find entry symbol`（generate） | → 诊断 LD#5（-e 符号名） |
| `dprintf` 签名冲突（musl） | → 诊断 LIBC#1（禁定义 dprintf） |
| `SEGGER_RTT_vprintf` 编译期找不到原型 | → 诊断 LIBC#2（extern 声明） |
| `__stack_chk_fail` multiple definition（board.c） | → 诊断 LIBC#3（board.c 禁定义） |
| `FUN_ARG_S`/`HiLogPrintf` multiple definition 或 HardFault | → 诊断 LIBC#4（hilog_lite stub 条件） |
| `multiple definition of remove`（whole-archive） | → 诊断 LDFLAGS#1（开闭成对） |
| `-Wl,--allow-multiple-definition` 救场 | → 诊断 LDFLAGS#2（禁用） |
| choice `=n` 不生效（config.h 残留 ARM 宏链） | → 诊断 KCFG#1（choice 显式 =y） |
| `LOSCFG_SOC_COMPANY` 落错误默认值 → 大面积 `undefined reference` | → 诊断 KCFG#2（ID 链前缀） |
| ninja 无限循环 `manifest still dirty` | → 诊断 KCFG#3（debug.config 目录） |
| Kconfig 不生效（裸名被静默忽略） | → 诊断 KCFG#4（LOSCFG_ 前缀） |
| `cannot find -lbootstrap` | → 诊断 SYMS#1（-L./libs） |
| `__aeabi_uldivmod` undefined | → 诊断 SYMS#2（libs 漏 gcc） |
| `undefined reference to SDK 内部函数`（rtos_* / shell_* / soc_*_handler 等，非 C 库 / libgcc / 预编译库） | → 诊断 SYMS#3（SDK 排除模块 weak stub） |
| `multiple definition`（SDK common/ 与 chip/ 重复源） | → 诊断 SYMS#4（SDK 重复源） |
| `hb --version` → `OHOSException` exit 255 | → 诊断 ENV#1（用 hb help） |
| WSL `reg.exe` 无法执行 | → 诊断 ENV#2（wsl --shutdown） |

## 诊断（调测期症状→根因→修复）

> 报错时按签名表跳本节对应条目；本节只收录**构建系统诊断类**陷阱（GN/ninja/链接器/Kconfig/环境），内核启动期陷阱（OHOS_SystemInit 栈溢出/Tick 初始化/HWI 覆盖等）见 `kernel_init.md` 陷阱 A~F。

### 子索引

| 组 | 范围 | 主题 |
|---|------|------|
| [GN#1~7](#gn-表达式错误gn17) | GN 表达式错误 | 链式取值 / 列表默认 / configs -= / 重复定义 / visibility / asm / 拆项 |
| [SDK#1~6](#sdk-集成sdk16) | SDK 集成 | -nostdlib / 胶水层文件名 / needs_compile / 循环包含 / code_root / 子目录缺 BUILD.gn |
| [BUILD#1~5](#buildgn-配置build15) | BUILD.gn 配置 | config("public") / board_ld_flags / -T 双挂 / 漏 .a / toolchain_path |
| [PROBE#1](#探针probe1) | 探针 | 假绿灯（默认方言掩盖） |
| [LD#1~5](#链接器ld15) | 链接器 | zinitcall 段名 / 注入位置 / 同名段 / heap 符号 / 入口符号 |
| [LIBC#1~4](#libc--符号libc14) | libc / 符号 | dprintf / RTT_vprintf / __stack_chk_fail / stub |
| [LDFLAGS#1~2](#链接标志ldflags12) | 链接标志 | whole-archive 未闭合 / allow-multiple-definition |
| [KCFG#1~4](#kconfig--debugconfigkcfg14) | Kconfig / debug.config | choice=不生效 / SOC_COMPANY / manifest dirty / 前缀 |
| [SYMS#1~4](#链接符号syms14) | 链接符号 | -lbootstrap / __aeabi_uldivmod / SDK排除模块weak stub / SDK重复源 |
| [ENV#1~2](#环境env12) | 环境 | hb --version / WSL reg.exe |

### GN 表达式错误（GN#1~7）

| # | 症状 | 修法 |
|---|------|------|
| GN#1 | `May only use "." for identifiers` | 链式访问拆临时变量：`_c = read_file(...)` → `_l = _c.a` → `result = _l[0].b` |
| GN#2 | `Replacing nonempty list`（configs） | kernel_module **不写 `configs =`**——`set_defaults` 已带非空默认表，`config("public")` 由模板自动挂；追加额外项才用 `configs +=` |
| GN#3 | `Item not found`（`configs -=`） | 移除不在列表中的 config → 改用 `cflags = ["-fno-stack-protector"]`（不要 `configs -= ["//build/lite/config:stack_protector"]`——`set_defaults` 里没有该 config，`-=` 直接报错） |
| GN#4 | `Duplicate definition of 'x'` | 不手写与 kernel_module 同名的 group，换名；`Duplicate definition of 'public'` → 子 BUILD.gn 不显式写 `config("public")`，自定义 config 换名传入 |
| GN#5 | `Dependency not allowed` | 子模块距 `sdk/` ≥3 级时加 `visibility += [ "//device/soc/<vendor>/<chip>/sdk:*" ]` |
| GN#6 | `asm` 处语法报错 | 模块 `defines` 加 `asm=__asm` |
| GN#7 | GN 参数含空格未拆项 | 含空格的 GCC 参数必须拆为多个列表项：`"-e", "Reset_Handler"`（不是 `"-e Reset_Handler"`），`"-x", "assembler-with-cpp"`（不是 `"-x assembler-with-cpp"`） |

### SDK 集成（SDK#1~6）

#### SDK#1 newlib 误用 `-nostdlib`

**症状**：newlib 下 `undefined reference to 'memset'` / `'memcpy'` / `'printf'`（链接行无 `-lc`）。

**根因**：newlib 误用 `-nostdlib`——它不链接 `libc.a`，导致 C 库函数全 undefined。

**修复**：newlib 用 `--specs=nosys.specs`（明确链接 `-lc` + `-lnosys` syscall stub，**只 stub syscall 不阻止 C 库**；`nosys.specs` 原文 `*nosys_libc: %{!specs=nano.specs:-lc} ...`）；**musl 才用 `-nostdlib`**（阻止工具链 libc.a 混入，避免与 musl porting 符号冲突）。反之 musl 误用 `--specs=nosys.specs` 会隐式链接 libc.a 致 `multiple definition of vfprintf`。

> 来源：`kernel_init.md` §5.1 矩阵 + 🚨 注。

#### SDK#2 胶水层文件名不匹配

**症状**：编译报某宏未定义、但配置头里明明定义了。

**根因**：胶水层文件名没对上 SDK `#include` 期望名，编译器用了 SDK 自带的空模板。

**修复**：先在**原始 SDK 源码目录**（不是 `sdk/` 副本——generate 模式 `sdk/` 里只有桥接文件，查不到）grep 期望名：

```bash
grep -rIhoE '#include *[<"][a-z_0-9]*(config|glue)[a-z_0-9]*\.h[">]' <chip_sdk_source>/ \
  | sort -u | grep -oE '[a-z_0-9]+\.h' | sort -u
```

按过滤结果建文件，**文件名逐字一致**；守卫名与文件名一致（`SDK_CONFIG_H`，不用 `__SDK_CONFIG_H__`——SDK 用 `__X_H__` 形态判"是否已包含"，重名会让 SDK 提前跳过该配置）。

> 来源：`import_kernel.md` 步骤 3.1 + 失败→。

#### SDK#3 按目录批量引用不读 needs_compile

**症状**：`multiple definition`（按目录批量引用 SDK 源码）。

**根因**：未读 `needs_compile`，把协议栈源码（符号已由 ROM/库提供）也编进镜像。

**修复**：`sources` 只收 `needs_compile: true` 的 `.c`；`problem_files` 中 `action: exclude` 的不进；Keil/IAR 的 `lib/keil`、armasm 语法的 `.s` 不进。协议栈源码：符号已由 ROM/库提供 → `false`；两处都没有且产品需要 → 改回 `true` 回写契约。

> 来源：`import_kernel.md` 步骤 4 动作 2。

#### SDK#4 porting 文件循环包含

**症状**：编译报 `unknown type name`。

**根因**：porting 聚合头循环包含。

**修复**：该 .c 标 `needs_compile: false`，函数从预编译库链接；porting 文件改 `#include "peripheral.h"` 让头完整展开。

> 来源：`import_kernel.md` 步骤 4 动作 2 🚨 + 失败→。

#### SDK#5 code_root 取错

**症状**：`sdk/` 下多出一层目录。

**根因**：`code_root` 取错。

**修复**：回 `sdk_analysis` 确认 `code_root`；复制用 `/.` 使 `sdk/` 下直接是代码树顶层：

```bash
cp -r "<chip_sdk_source>/<code_root>"/. device/soc/<vendor>/<chip>/sdk/
```

契约里所有 `sdk_file` / `files[].path` 都相对 `code_root`，按 `sdk/<path>` 解析；**不要重新组织目录结构**——BUILD.gn 按 `needs_compile` 选择性引用 sources，不移动文件。

> 来源：`import_kernel.md` 步骤 2 + 失败→。

#### SDK#6 子目录缺 BUILD.gn

**症状**：GN gen 失败 `no BUILD.gn`（含 .c 源文件的 SDK 子目录无 GN 构建文件）。

**根因**：厂商 SDK（scons/cmake/Keil 等非 GN 构建系统）导入 OH 时，初始导入只创建顶层 BUILD.gn，遗漏含编译目标的子模块目录。

**修复**：导入 vendor SDK 时，扫描所有含 `.c` 文件的子目录并逐个创建 BUILD.gn。检查 GN gen 输出的 `no BUILD.gn` / `missing BUILD.gn` 错误逐个补齐。

> 来源：BK7259 run，已上升泛化。

### BUILD.gn 配置（BUILD#1~5）

#### BUILD#1 config("public") 缺失

**症状**：GN 报 `//device/soc/<vendor>:public` 找不到（或 `//device/board/<vendor>:public`）。

**根因**：generate 模式下厂商层（SoC `<vendor>/BUILD.gn` 与 board `<vendor>/BUILD.gn`）是纯 `group`，提供不了 `config("public")`——构建系统强制引用 `device/soc/<vendor>:public` 与 `device/board/<vendor>:public`。

**修复**：generate 厂商层 `BUILD.gn` 改 `group + config("public")` 自造：

```gni
group("<vendor>") {
  deps = [ ... ]
}
config("public") {
  include_dirs = [ ... ]
}
```

merge 模式 scaffold 已建 `module_group`（自动提供 `config("public")`），不动。

> 来源：`import_kernel.md` 步骤 5 失败→ + 产出物表。

#### BUILD#2 board_ld_flags 未写

**症状**：GN gen 报 `Undefined identifier board_ld_flags`。

**根因**：本任务（`import_kernel` 步骤 6）没写——`build/lite/config/BUILD.gn:173-179` 对 `board_ld_flags` / `board_cflags` / `board_cxx_flags` / `board_include_dirs` **无 `defined()` 保护**，未定义即 GN gen 直接失败。

**修复**：本任务**一次成型**写入五段（架构标志 / libc / 入口 / `-T` / 裁剪）；**后续节点禁改禁追加**——拆给后续节点会产生多写者 `+=` 链，且第一个写者用 `+=` 对未定义变量也会报 `Undefined identifier`。

> 来源：`import_kernel.md` 步骤 6 🚨 + 失败→。

#### BUILD#3 -T 双挂

**症状**：链接报 `MEMORY region ... redefined`。

**根因**：`-T` 在 config.gni 与 SoC `board_config` 各挂一次。

**修复**：`-T` 归属按模式严格分——

| 模式 | `-T` 归属 | 另一处 |
|------|----------|--------|
| merge | SoC `config("board_config")` 的 `ldflags` | config.gni `board_ld_flags` 留空 |
| generate | config.gni `board_ld_flags`：`"-Wl,-T" + rebase_path("//device/board/<vendor>/<board>/liteos_m/linker/<chip>.ld")` | SoC `board_config` 不挂 |

两模式都不在另一处挂。

> 来源：`import_kernel.md` 步骤 5/6 + `linker_merge.md` 失败→。

#### BUILD#4 漏挂预编译库 .a

**症状**：链接报 `undefined reference`（被引用的预编译库没挂）。

**根因**：`.a` 逐个扫描判定遗漏（ch585 实证：漏挂 libISP585.a，链接才报 undefined）。

**修复**：nm 交叉引用扫描，有命中即挂 `libs`：

```bash
for a in $(find device/soc/<vendor>/<chip>/sdk -name '*.a'); do
  nm --defined-only "$a" | awk '$2 ~ /[TDBR]/{print $NF}' | sort -u > /tmp/a_syms.txt
  grep -rlwF -f /tmp/a_syms.txt --include='*.c' --include='*.S' <步骤 4 进 sources 的文件>
done
```

有命中 → 挂载；无命中 → 不挂，notes 记理由。SDK 预编译库必须用 `rebase_path` 全路径放 `libs`——不在链接器标准搜索路径，`-l` 名找不到；写进 `ldflags` 会落在 `--start-group` 之前，`sys_vectors.o` 引用的 `system_init` 解析不到（cst92f42 实证）。

> 来源：`import_kernel.md` 步骤 5 🚨 + `kernel_init.md` §5.1 矩阵。

#### BUILD#5 board_toolchain_path 非绝对路径

**症状**：ccache 子进程找不到编译器（到 `generate_kernel_init` 才暴露）。

**根因**：自装工具链（不在构建系统 prebuilts 内）`board_toolchain_path` 留空或写 `~`，GN 不展开 `~`；留空靠 PATH 时构建调用的 ccache 子进程可能找不到编译器。

**修复**：填 bin 目录**绝对路径**。prebuilts 内置工具链（arm-none-eabi 等）可留空。

> 来源：`import_kernel.md` 步骤 6 🚨。

### 探针（PROBE#1）

#### PROBE#1 探针假绿灯（默认方言掩盖）

**症状**：闭包探针（`-fsyntax-only`）全绿，真机构建炸（POSIX 可见性 / SDK `features.h` 被 musl 同名头截获）。

**根因**：默认方言（gnu17 + 工具链头）是假绿灯——`off_t` 被 `__STRICT_ANSI__` 藏、SDK `features.h` 被 musl 同名头截获，都只在真实构建形态下暴露。`-std=c99` / `-nostdinc` / musl `-I` 前置是 `LOSCFG_LIBC_MUSL` 的内核级机制（`kernel/liteos_m/config.gni:74-76/168`）。

**修复**：探针必须用真实构建形态：

```bash
"<toolchain>" -H -fsyntax-only -std=c99 -nostdinc -isystem <工具链>/lib/gcc/<target>/<ver>/include <架构标志> \
  -D__LITEOS__ -D__LITEOS_M__ -D<模块 defines——从刚写的 BUILD.gn 抄> \
  -I<third_party/musl/porting/liteos_m/kernel/include> \
  -I<已确认目录...（musl -I 必须前置于全部 SDK 目录）> \
  -x c - <<< '#include "<入口头>"' > /tmp/h.txt 2>&1
```

- 编译器名从 `PROJECT.md` 的 toolchain 读，不硬编码；`-isystem` 与 `-nostdinc` 恒配对（内建头如 `arm_acle.h` 靠它）
- 先看本轮缺的头：`grep -oE 'fatal error: [^:]+: No such file or directory' /tmp/h.txt | sort -u`
- 已解析目录：`grep -E '^\.' /tmp/h.txt | sed 's/^\. *//' | xargs -n1 dirname | sort -u`，补进 `-I` 后重跑直到无 fatal error
- 编译过一次后优先从 `out/<product>/<product>/obj/<模块>/<模块>.ninja` 抄 cflags/defines/include_dirs 三行
- **newlib 分支无 `-nostdinc` 与 musl -I**
- 探针红的高发根因：SDK `features.h` 被 musl 同名头截获致宏链断（`__STATIC_FORCEINLINE` 未定义类）→ defines 直接加芯片宏（如 `CONFIG_CST92F42=1`，修在模块 BUILD.gn 的 defines，不进全局 cflags）

> 来源：`import_kernel.md` 步骤 6.1 + `kernel_init.md` 语法探针。

### 链接器（LD#1~5）

#### LD#1 zinitcall 多词段名下划线 → 服务不初始化

**症状**：基线启动正常（`core`/`run` 是单词段，不受影响），但 `SYSEX_SERVICE_INIT` 注册的服务不初始化；`__zinitcall_sys_service_start == ..._end`。

**根因**：`.ld` 写 `.zinitcall.sys_service0.init`（下划线），而 OHOS 的 `SYS_NAME("service", 0)` 生成 `.zinitcall.sys.service0.init`（点号）→ 不匹配。

**诊断**：

```bash
arm-none-eabi-nm OHOS_Image | grep zinitcall_sys_service   # 看 start≠end
```

**修复**：4 个多词类用点号——`sys.service` / `sys.feature` / `app.service` / `app.feature`（符号名仍是下划线 `__zinitcall_sys_service_*`）。单词段类（`bsp`/`device`/`core`/`run`/`test`/`exit`）不受影响。

> 来源：`linker_generate.md` 陷阱 B + `linker_merge.md` 步骤 2a 🚨。

#### LD#2 merge 注入段位置错误

**症状**：链接通过但运行时崩溃，或 `.zinitcall` 段被 `--gc-sections` 删除。

**根因**：`.zinitcall` 注入位置不对——放在了 `.data` 之后（RAM 区域），或放在了 `/DISCARD/` 之后。

**修复**：`.zinitcall` 必须在 flash 区域（`.text` 之后、`.data` 之前），且在 `/DISCARD/` 之前。

> 来源：`linker_merge.md` 陷阱「注入段位置错误」。

#### LD#3 SDK .ld 已有同名段

**症状**：链接报 `section .zinitcall already defined` 或段重复。

**根因**：SDK .ld 已经有 `.zinitcall` 或类似段（部分 OH-aware 的 SDK 可能已预置 OH 段）。

**修复**：先 `read` SDK .ld 检查是否已有 OH 段。已有则只补缺失的符号别名，不重复注入。

> 来源：`linker_merge.md` 陷阱「SDK .ld 已有同名段」。

#### LD#4 heap 符号名不匹配

**症状**：链接报 `undefined reference to __heap_start` 或 `LOSCFG_SYS_HEAP_ADDR` 指向错误地址。

**根因**：SDK .ld 用自定义 heap 符号名（如 `__<chip>_los_heap_*`），而 target_config.h 引用了不同的符号名。

**修复**：heap 符号名以 `.ld` 实际符号为准（GKI 读 .ld 写 target_config.h 对齐）。优先沿用 SDK 原版自定义符号，或统一改为 OH 惯例名——**不要混用两套命名**。界语义按 profile：

- cortex-m：**end** 形态（`__heap_limit`/`__heap_end`，SIZE 由两址相减）
- riscv32：**size** 形态（`__heap_size` 绝对符号，`qemu board/target_config.h:78-82` 实证）

> 来源：`linker_merge.md` 陷阱「heap 符号名不匹配」+ 步骤 2e。

#### LD#5 链接器入口符号不匹配（generate）

**症状**：generate 模式链接报 `cannot find entry symbol`。

**根因**：`-e` 入口符号名与 YAML `startup_code.reset_handler.function_name` 不一致，或写成单列表项 `"-e Reset_Handler"`（见 GN#7）。

**修复**：`-e` 符号名取 `startup_code.reset_handler.function_name`，且必须两个独立列表项 `"-e", "<entry_symbol>"`。**merge 不遇到**——SDK `.ld` 的 `ENTRY()` 控制入口，不设 `-e`；且 `LOSCFG_USE_SYSTEM_DEFINED_INTERRUPT=0` 使内核不引用 `Reset_Handler`，无需别名。

> 来源：`import_kernel.md` 步骤 6 board_ld_flags 入口段 + `linker_merge.md` 步骤 2c。

### libc / 符号（LIBC#1~4）

#### LIBC#1 dprintf 签名冲突（musl）

**症状**：musl 下自定义 `dprintf` → 签名冲突（实证：定义后被 `validate_compile` 撤销，记为跨节点 upstream_debt）。

**根因**：musl 下 `dprintf` 是 POSIX 的 `int dprintf(int fd, const char *fmt, ...)`（`stdio.h` 已声明）；自定义 `dprintf(const char*, va_list)` 直接冲突。

**修复**：**禁止定义 `dprintf`**。serial 日志后端实现 `printf`/`putchar`/`puts`（musl porting **不提供** `printf.c`，需在此补齐），格式化用 `vsnprintf_s`（securec，不用 musl 的 `vsnprintf`——后者内部加锁要经 `pthread_mutex_lock` 取当前任务，内核启动日志在任务初始化前调用会异常）。`hook_adapt.c` 只在 newlib porting 下存在，musl 不需要。

> 来源：`kernel_init.md` 步骤 4 🚨。

#### LIBC#2 SEGGER_RTT_vprintf 头文件未声明

**症状**：rtt 分支使用 `SEGGER_RTT_vprintf` 处编译期找不到原型。

**根因**：该函数在 `.c` 里定义但**头文件未声明**。

**修复**：使用处自己 `extern` 声明。printf 由 `SEGGER_RTT_printf.c` 提供，走 `SEGGER_RTT_vprintf`（不经 C 库格式化函数，所以 libc 选择不影响它）。

> 来源：`kernel_init.md` 步骤 4 rtt 分支 🚨。

#### LIBC#3 __stack_chk_fail multiple definition（board.c）

**症状**：链接报 `__stack_chk_fail` multiple definition（ch585 实证）。

**根因**：构建系统给所有 target 全局加 `-fstack-protector-all`（musl / OH 组件恒引用该符号），musl porting 无条件编入提供者（`musl.gni` 的 `src/env/__stack_chk_fail.c`）；board.c 再定义即冲突。

**修复**：board.c **不要定义 `__stack_chk_fail`**。仅当链接报 `undefined reference to __stack_chk_fail` 才补，且体内禁 `printf`/`LOS_Panic`（走锁与格式化链会二次崩溃）——直接写后端函数（`BoardUartPuts`/`SEGGER_RTT_WriteString`）。

> 来源：`kernel_init.md` 步骤 2 动作 4。

#### LIBC#4 FUN_ARG_S / HiLogPrintf stub（陷阱 D）

**症状**：链接时 multiple definition 或运行时 HardFault。

**根因**：config.json 包含 hilog_lite 时 board.c 仍定义 stub → multiple definition；未包含时 board.c 不定义 stub → 未解析符号。

**修复**：根据 config.json 是否包含 hilog_lite 决定——

| config.json hilog_lite | board.c stub |
|---|---|
| **包含** | **不定义**（否则 multiple definition） |
| **未包含** | 定义 `FUN_ARG_S` 和 `HiLogPrintf` stub |

不要用 stub 兜底真服务（如 LiteParamService），与真服务共存即 multiple definition——那是 config.json 缺组件（见 config.json features 三组：`init_feature_begetctl_liteos` / `utils_lite_feature_file` / `hilog_lite_disable_hilog_static`，由 scaffold 写齐）。

> 来源：`kernel_init.md` 步骤 2 动作 5 + 陷阱 D。

### 链接标志（LDFLAGS#1~2）

#### LDFLAGS#1 --whole-archive 未闭合

**症状**：`multiple definition of remove`。

**根因**：`--whole-archive` 未闭合罩住后面全部 inputs 与 libs（含 `libmusl-c.a`），而 `remove` 在 musl（`porting/liteos_m/kernel/src/stdio/remove.c`）与内核（`components/fs/vfs/vfs_fs.c`）**各有一份定义**。

**修复**：必须开闭成对、只包 `force_link_libs`：

```gni
ldflags += [ "-Wl,--whole-archive" ]
foreach(force_link_lib, force_link_libs) {
  ldflags += [ "-l${force_link_lib}" ]
}
ldflags += [ "-Wl,--no-whole-archive" ]   # ← 开闭成对，只包 force_link_libs
```

背景：liteos 链接规则是 `$ld {{ldflags}} $extra_ldflags -Wl,--start-group {{inputs}} {{libs}} -Wl,--end-group`（`build/lite/toolchain/gcc.gni`）——`--whole-archive` 落在 `{{ldflags}}` 里、在 `--start-group` **之前**，未闭合就会罩住后面全部 inputs 与 libs。

> 来源：`kernel_init.md` §6.1 🚨。

#### LDFLAGS#2 --allow-multiple-definition 救场

**症状**：用 `-Wl,--allow-multiple-definition` 让链接过，但真错误（`needs_compile` 误标类）静默溜过上板。

**根因**：全局掩蔽所有符号碰撞。

**修复**：**禁用** `-Wl,--allow-multiple-definition`。

> 来源：`kernel_init.md` §6.1 🚨。

### Kconfig / debug.config（KCFG#1~4）

| # | 症状 | 修法 |
|---|------|------|
| KCFG#1 | choice `=n` 不生效（如 `LOSCFG_PLATFORM_QEMU_ARM_VIRT_CM7=n` 写了等于没写，choice 仍默认选 CM7 → config.h 残留 ARM 宏链：riscv32 污染 musl 文件选择、ARM 芯片串成 armv7-m） | choice 成员**不可 `=n` 取消**；唯一正解是显式 `=y` 选与本芯片 arch 匹配的成员（riscv32 例：`LOSCFG_PLATFORM_QEMU_RISCV32_VIRT=y`；cortex-m4 例：`LOSCFG_PLATFORM_QEMU_ARM_VIRT_CM4=y`） |
| KCFG#2 | `LOSCFG_SOC_COMPANY` 落到错误默认值（如 `fmd`）→ SoC 全部 kernel_module 不编译 → 大面积 `undefined reference` | ID 链缺 `LOSCFG_` 前缀（裸名被静默忽略，走默认值）。诊断：`grep LOSCFG_SOC_COMPANY out/<product>/<product>/config.h` 应匹配目标厂商；同时 grep `LOSCFG_SOC_SERIES` / `LOSCFG_SOC_` 应匹配目标芯片 |
| KCFG#3 | ninja 无限循环 `manifest still dirty` | debug.config 放错目录——**必须在 `vendor/<vendor>/<product>/kernel_configs/`**（不是 `device/board/`） |
| KCFG#4 | Kconfig 不生效（裸名被静默忽略，走默认值） | 内核符号必须 `LOSCFG_` 前缀（仅 `CONFIG_NFILE_DESCRIPTORS` 用 `CONFIG_`）；裸写如 `CC_NO_STACKPROTECTOR=y` 无效（cst92f42 实证：栈保护一直按默认 STRONG 编）。写错名字**不会报错**——Kconfig 把未知符号当没写 |

### 链接符号（SYMS#1~4）

#### SYMS#1 cannot find -lbootstrap

**症状**：链接报 `cannot find -lbootstrap`。

**根因**：board `config("public")` 缺 `-L./libs`（`force_link_libs` 的库文件在 `libs/` 目录）。

**修复**：`config("public")` 的 `ldflags` 加 `"-L./libs"`（必填）。

> 来源：`kernel_init.md` §6.1 + §5 失败→。

#### SYMS#2 __aeabi_uldivmod undefined

**症状**：cortex-m 链接报 `undefined reference to __aeabi_uldivmod`（及同类 `__aeabi_*` 除法/浮点 intrinsics）。

**根因**：libs 漏 `"gcc"`——`"gcc"` 是 `__aeabi_*` intrinsics 的唯一来源（libgcc.a）。

**修复**：`config("public")` 的 `libs` 加 `"gcc"`（musl: `["gcc"]`；newlib: `["nosys", "gcc"]`）。riscv32 同类症状（`__mulsi3` 等 libgcc 符号 undefined）= `-march`/`-mabi` 与核扩展不符。

> 来源：`kernel_init.md` §5.1 矩阵 + §5 失败→。


#### SYMS#3 SDK 排除模块符号缺失 → weak stub 桥接

**症状**：链接报 `undefined reference to '<symbol>'`，符号是 SDK 内部函数（RTOS 抽象层 `rtos_*` / `shell_*` / `os_*` / `soc_*_handler` / `arch_*` / `bk_*` / `pm_*` 等），非 C 库函数、非 libgcc intrinsic、非预编译库符号。

**根因**：SDK 选择性编译（按 `needs_compile` 排除模块）时，被排除模块（driver/PM/coredump/FreeRTOS portasm/fault 等）的导出符号被保留模块（boot chain `soc_init`/`prep_c`/`startup`/`core_init`/`vt_relocate`/`exception`）引用 → undefined reference。常见于 FreeRTOS/nuttx/RT-Thread based SDK 导入到 LiteOS-M 时 RTOS 抽象层符号缺失。

**排查步骤（固定路径）**：

1. **判定符号来源**——先排除其他 undefined reference 诊断：
   - C 库函数（`memset`/`memcpy`/`printf`）→ SDK#1（-nostdlib）
   - 预编译库符号（SDK `.a` 中的函数）→ BUILD#4（nm 扫描挂 libs）
   - `__aeabi_*` intrinsics → SYMS#2（libs 漏 gcc）
   - heap 符号（`__heap_start`）→ LD#4（符号名）
   - 大面积 undefined → KCFG#2（SOC_COMPANY）
   - 以上都不是 → 本条 SYMS#3

2. **定位符号定义位置**：
   ```bash
   grep -rn '<symbol_name>' device/soc/<vendor>/<chip>/sdk/ --include='*.c' --include='*.h'
   ```
   - 定义在被 exclude 的模块中（如 `freertos/`、`pm/`、`coredump/`）→ 确认是排除模块符号缺失
   - 定义在已编译模块中但 BUILD.gn 没收 → 补进 sources
   - 完全找不到 → SDK ROM 符号或预编译库，转 BUILD#4

3. **创建 weak stub 桩文件**（命名如 `link_stubs.c`），按符号语义分类提供桩：
   - **void 返回函数**（shell_assert_out/pm_hardware_init/mpu_enable/soc_isr_init）：空体 {}``
   - **返回值函数**（`rtos_get_time`/`rtos_enter_critical`/`shell_get_cpu_id`）：`return 0`（多核芯片 `get_cpu_id` 类须返回正确 core_id）
   - **handler 类**（`soc_svc_handler`/`soc_pendsv_handler`/`soc_systick_handler`）：空体 weak，后续由 OH 异常处理器强符号覆盖
   - **noreturn 类**（`soc_securefault_handler`/`soc_debugmon_handler`）：`while(1)`
   - **全局变量**（如 g_<module>_<context>_address）：= 0``

4. **桩文件加入 BUILD.gn sources**（kernel_adapt 或 sdk 模块）

5. **后续覆盖验证**：部分桩会被真实实现覆盖（强符号优先于 weak），验证：
   ```bash
   arm-none-eabi-nm out/<product>/<product>/OHOS_Image | grep '<symbol>'
   # W = weak 桩仍在（未被覆盖）；T = 强符号已覆盖
   ```

**修复**：`link_stubs.c` 中 `__attribute__((weak))` 桩 + BUILD.gn sources 收入。⚠️ handler 类桩后续必须被 OH 强符号覆盖（如 `oh_exception_handlers.c` naked 强符号桥接），否则调度器/中断不工作。

> 来源：BK7259 run，已上升泛化。

#### SYMS#4 SDK 重复源 → multiple definition

**症状**：链接报 `multiple definition of '<symbol>'`，符号在 SDK 的 `common/hal/` 与 `chip/hal/`（或类似分层）各有定义。

**根因**：SDK 多层目录结构中，`common/` 提供通用实现，`chip/` 提供芯片专属实现，两者源码同时编译进镜像 → 同名符号重复定义。NTZ（Non-TrustZone）模式下 `*_s.c`（Secure 变体）与 `*.c`（Non-Secure 变体）也会冲突。

**排查步骤**：

1. **定位重复定义位置**：
   ```bash
   grep -rn '<symbol_name>' device/soc/<vendor>/<chip>/sdk/ --include='*.c'
   # 找到两个以上定义位置
   ```

2. **判定保留哪个**：
   - `common/hal/` vs `chip/hal/`：保留 chip 专属实现（`chip/hal/`），排除 common 通用版
   - `*_s.c`（Secure）vs `*.c`（Non-Secure）：NTZ 模式排除 `*_s.c`

3. **BUILD.gn sources 移除重复源**（在定义重复的模块 BUILD.gn 中 `sources -=`）

4. **验证**：
   ```bash
   arm-none-eabi-nm out/<product>/<product>/OHOS_Image | grep '<symbol>'
   # 应只有一个定义（T 或 D 符号）
   ```

**修复**：BUILD.gn `sources -=` 排除重复源。⚠️ 与 SDK#3（needs_compile 批量引用）区分：SDK#3 是协议栈源码符号已由 ROM/库提供不该编进镜像；本条是两个真实实现重复编译。

> 来源：BK7259 run，已上升泛化。

### 环境（ENV#1~2）

#### ENV#1 hb --version → OHOSException exit 255

**症状**：`hb --version` / `hb -v` → `OHOSException` 并退回 **255**。

**根因**：`hb set` 之前 `out/ohos_config.json` 不存在，hb 的错误格式化路径会抛 `OHOSException`——属未设置产品时的正常现象。

**修复**：用 `hb help`，不要用 `hb --version`/`hb -v`。gn/ninja 不在 PATH 也正常（构建系统按固定路径引用，不要用 `which gn` 判失败）。

> 来源：`check_environment.md` 步骤 1 🚨。

#### ENV#2 WSL reg.exe 无法执行

**症状**：WSL 下 `reg.exe`/`powershell.exe` 无法执行（`WSL interop` 不可用）。

**根因**：interop 不通——烧录工具与串口日志都在 Windows 侧，interop 不通则 VF 必失败。

**修复**：Windows 侧 `wsl --shutdown` 后重开终端，并检查 `/etc/wsl.conf` 是否 `[interop] enabled = false`。

> 来源：`check_environment.md` 步骤 3 失败→。

