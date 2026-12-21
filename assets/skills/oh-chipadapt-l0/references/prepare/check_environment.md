# check_environment — 环境检查

> 确认"这台机器能开始适配"：交叉编译器、构建工具、内核源码、芯片 SDK 四样就绪。
> 本节点**只读不写**。
> 下文 `<field>` 一律替换为 TaskContext 实际值。

## 输入与依赖

- **字段真源**：`PROJECT.md` frontmatter。
- **架构差异真源**：`skills/oh-chipadapt-l0/arch/<family>.yml`（按 `arch` 前缀选：`cortex-m*` → cortex-m，`rv32*` → riscv32）。
- 无前序任务。

| 字段 | 本节点用途 |
|------|-----------|
| `arch` | 探测主线内核是否已支持（决定 IK 是否需补 arch / 走 SDK arch）；本文件所有架构差异值的来源 |
| `toolchain` | 交叉编译器命令名，**不硬编码** |
| `kernel_source` | 内核源码根 |
| `chip_sdk_source` | 芯片 SDK 根，绝对路径，必须落地 |
| `chip` / `vendor` | 仅记 notes |

## 步骤

### 1. 工具链与构建工具

**文件**：无（只读探测）

**条件**：无

**动作**：

```bash
command -v "<toolchain>" && "<toolchain>" --version | head -1   # 交叉编译器（名从 PROJECT.md 读，不硬编码）
hb help                                                          # hb
ls prebuilts/build-tools/linux-x86/bin/gn prebuilts/build-tools/linux-x86/bin/ninja
python3 --version                                                # hb 的运行时依赖
```

**判据**：四条命令各自退出码 0；版本号/路径记入 notes。

**失败 →**：任一条 ✗ → 终止本节点，把 ✗ 项与原始报错写 notes，环境修好后重跑本节点。

> 🚨 **hb 用 `hb help`，不要用 `hb --version` / `hb -v`**——`hb set` 之前
> `out/ohos_config.json` 不存在，hb 的错误格式化路径会抛 `OHOSException`
> 并退回 **255**，属未设置产品时的正常现象。
> **gn / ninja 不在 PATH 也正常**：构建系统按固定路径引用，不要用 `which gn` 判失败。
>
> 🚨 **RISC-V 工具链预装说明（rv32\*）**：OH 树 `prebuilts/gcc/` 只有
> `arm`/`aarch64`，**不含 riscv32**——需自行安装。L0 用 **32 位**工具链
> （`riscv32-unknown-elf-`，不是 riscv64）：
> ```bash
> # 方式一：xPack 发行版（免源码编译，推荐）——解压后 bin/ 加入 PATH
> #   https://github.com/xpack-dev-tools/riscv-none-elf-gcc-xpack/releases
> #   （xPack 名为 riscv-none-elf-，语义等同 riscv32-unknown-elf-）
> # 方式二：源码构建 riscv32-unknown-elf-（newlib 多版本，慢）
> ```
> 探测按 profile `toolchain.probe_candidates` 逐个 `command -v`
> （riscv32-unknown-elf-gcc → riscv-wch-elf-gcc → riscv-none-embed-gcc），
> 命中即记 notes。qemu 链路自测用方式一即可。
>
> 🚨 **riscv 工具链**：建议直接装带 newlib 的版本。自检 `"<toolchain>" -print-file-name=libc.a`
> 必须返回真实路径（裸 `libc.a` = 没有 newlib）；sdk_analysis 判定为 newlib 方案时这是硬要求，否则链接期才报 `undefined`。

**工具链驱动自检**（探测命中后立即做——2 秒完成，任何安装方式都可能踩坑）：

```bash
AS=$("<toolchain>" -print-prog-name=as)   # 期望带前缀路径；返回裸 "as" ＝ gcc 找不到自己的 as，会误用宿主 x86 as
"$AS" --version | head -1                  # 目标架构须是本工具链（riscv/arm）；出现 x86_64 即错
```

> 🚨 **报 `invalid -march option` 先查这个，再怀疑 march 值**——gcc 按非前缀名查找 as/ld，
> deb 布局解压安装（`dpkg -x` 到用户目录）缺符号链接时会静默误用宿主 x86 as，
> 报错伪装成 march 非法（误导排障）。
> 修法：在 gcc 私有目录（`usr/lib/gcc/<target>/<ver>/`）建 `as`/`ld`/`ar` 符号链接
> 指向 `<prefix>-as` 等。
>
> **无 root 安装路径**（推荐路径全堵时的可行解）：
> `apt download <交叉 gcc 包>` → `dpkg -x <deb> ~/toolchains/<name>/` → 按上行修符号链接 →
> PATH 写 `~/.bashrc`；GN 的 `board_toolchain_path` 用该 bin 目录**绝对路径**
> （import_kernel.md 步骤 6）。

**rv32\* 专属：ABI 阻塞预检**（工具链就绪后立即做；判定依据 profile `supported.blocked_when[hard_float_abi]` + `toolchain.abi.blocked`）：

```bash
"<toolchain>" -Q --help=target 2>/dev/null | grep -m1 -i 'mabi'    # 记录工具链默认 ABI
```

- 默认 ABI 为 `ilp32f` / `ilp32d` 且内核走 OH 树 → **终止本节点**（超出支持边界）：
  内核 risc-v arch 无 FP 上下文——`mstatus.FS` 不使能（FP 指令即非法指令异常）
  且 `TaskContext` 无 f0-f31/fcsr（切换丢浮点状态）。
  带 FPU 的核用软浮点 ABI（`ilp32`）不受限；SDK 自带整套内核的芯片亦不受限。
- 探测不到默认 ABI → ⚠ 记 notes，VC 阶段首次链接时再看。
- 🚨 **不可通过换 `-mabi` 绕开**——SDK 预编译库按既定 ABI 编译，
  擅自改 ABI 链接期不匹配（profile `toolchain.abi.note`）。

### 2. 源码就绪（含 arch 来源探测）

**文件**：`<kernel_source>/`、`<chip_sdk_source>/`

**条件**：无

**动作**：

```bash
ls "<kernel_source>/BUILD.gn"                  # 内核源码根
ls "<chip_sdk_source>"                         # SDK 根（TaskContext 声明的路径）
# 主线是否已支持本 arch：arch_dir 与变体目录都取自 profile（board_config.arch_dir / variants）
ls "<kernel_source>/<arch_dir>/<变体目录>"      # ARM 例：kernel/liteos_m/arch/arm/cortex-m4/gcc
                                               # RISC-V 例：kernel/liteos_m/arch/risc-v/riscv32/gcc
# 仅 RISC-V（arch 来源走 SDK-first）——SDK 是否自带内核 arch port
find "<chip_sdk_source>" -type d -path "*kernel_liteos_m/arch*" -name "gcc" 2>/dev/null
```

**判据**：前两条**存在**；第三、四条**只记录、不判失败**。

**失败 →**：`kernel_source` 或 `chip_sdk_source` 不存在 → 终止（路径错则后续全部作废）。

**arch 来源结论**（探测结果写进 notes 交 IK，规则取自 profile `board_config.arch_source`）：

| family | 本节点记录 | IK 如何消费 |
|---|---|---|
| cortex-m | 树内 arch 目录有无 | 按 [`import_kernel.md`](../kernel_porting/import_kernel.md) 步骤 1 的 in-tree-first 分叉（规则真源＝profile `board_config.arch_source`） |
| riscv32 | SDK arch 命中路径 + 树内目录有无 | 按 [`import_kernel.md`](../kernel_porting/import_kernel.md) 步骤 1 的 SDK-first 分叉（规则真源＝profile `board_config.arch_source`） |

## notes 必含

- 四类工具的版本/路径，`hb help` 的退出码
- 内核 arch 探测结果 + arch 来源结论（cortex-m：树内有无；riscv32：SDK arch 命中路径 + 树内有无）+ IK 应走的分支
