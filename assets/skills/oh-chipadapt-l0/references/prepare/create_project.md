# create_project — 工程创建（调 scaffold，不手写骨架）

> 复用模式（TaskContext `adapt_mode=reuse`）下本任务不出现在 DAG——生成时已裁剪为环境检查 → 编译 → 烧录。本文件仅适用于全新适配（fresh）路径。

## 定位

本任务**只做三件事**：调 `scaffold` 生成骨架 → 核对跳过清单 → 用 `hb set` 验收。

**骨架内容不由本任务编写**：`tools/scaffold.ts` 是唯一真源。

## 输入与依赖

**前置**：`check_environment` 已完成（工具链/构建工具可用、内核源码与 SDK 就绪）。
产品由**本节点自己** `hb set`——CE1 不设产品，scaffold 之前产品尚不存在。

### 要什么：TaskContext 的 8 个字段（= `scaffold` 的全部参数）

| TaskContext 字段 | scaffold 参数 | 必填 | 取值 / 作用 |
|---|---|---|---|
| `chip` | `socName` | ✓ | SoC 名，如 `cst92f42`；决定 `device/soc/<vendor>/<chip>/` |
| `vendor` | `socVendor` | ✓ | 决定 `device/soc/<vendor>/` 与 `device/board/<vendor>/` |
| `product_name` | `prodName` | ✓ | 产品名，如 `cst92f42_xts_demo`；决定 `vendor/<vendor>/<product>/`、`config.json` 的 `product_name`、镜像名、`out/<board>/<product>` **第二段** |
| `prod_vendor` | `prodVendor` | ✓ | 产品厂商（通常 = `vendor`） |
| `arch` | `archType` | ✓ | 按下方映射表转；决定 Kconfig 的 `ARCH_*` select、`board_cpu`/`board_arch`、工具链前缀（值真源＝`arch/<family>.yml`） |
| `toolchain` | `toolchain` | 可选 | 工具链完整名（如 `riscv-wch-elf-gcc`）。**有值就传**——profile 默认前缀可能与 SDK/实装不符；缺省用 profile 默认 |
| `system_level` | `systemLevel` | ✓ | `L0`（mini/liteos_m）/ `L2`（standard/linux）——**只支持这两个** |
| `board_name` | `boardName` | 可选 | 板级名，如 `cst92f4x_board`；决定 `device/board/<vendor>/<board>/`、`config.json` 的 `board`、`BOARD_*` Kconfig、`out/<board>/<product>` **第一段**。**缺省 = `product_name`** |

### 怎么解析（动手前做一次，先把 8 个值写下来）

1. 读 `PROJECT.md` frontmatter 取 `chip` / `vendor` / `product_name` / `prod_vendor` / `arch` / `toolchain` / `system_level` / `board_name`
2. `arch` → `archType` 按下表转（**别直接把 `arch` 的值填进去**；
   表与 `arch/<family>.yml` 的 `match.arch_normalize` + `variants` 一致）

   | TaskContext `arch` | `archType` | family |
   |---|---|---|
   | `cortex-m0` / `cortex-m0plus` | `cortex-m0` | cortex-m |
   | `cortex-m3` | `cortex-m3` | cortex-m |
   | `cortex-m4` / `cortex-m4f` | `cortex-m4` | cortex-m |
   | `cortex-m7` | `cortex-m7` | cortex-m |
   | `rv32imac` / `rv32imc` / 其他 `rv32*` | **原样透传**（如 `rv32imac`） | riscv32 |

3. `board_name` 缺失 → 缺省 = `product_name`
4. 同芯片在库时（`cases/<chip>/platforms/<chip>.md` 存在）核对其中 §基础规格 的 `arch` / `board_cpu` 与本次是否一致；不在库则跳过

### 缺了怎么办

| 情况 | 处置 |
|---|---|
| **必填缺失**（`chip`/`vendor`/`arch`/`product_name`/`prod_vendor`/`system_level`） | 走不到本节点——门 1 已按 `task-context.ts` 的 `REQUIRED_FIELDS` 拦掉。若确实缺 → 回 `task-intake`，**不要猜** |
| 可选缺失（仅 `board_name`） | 缺省 = `product_name`，notes 记录用了缺省 |
| `arch` 不在映射表内（前缀既非 `cortex-m*` 也非 `rv32*`） | 终止，回 `task-intake` 确认架构型号（`scaffold` 会直接报错，不会兜底） |

> **`scaffold` 对非法取值 fail-closed**：`archType` 前缀不受支持、
> family 的 variants 没有该档、`systemLevel` 不是 L0/L2 都直接报错。
>
> **RISC-V**：scaffold 生成的 `board_cpu`/`board_arch` 是骨架初始值，
> 后续由 `import_kernel` 步骤 6 按工具链/SDK 实际情况重写——本节点不预判。

## 步骤 1：调 scaffold

```
scaffold(socName     = <chip>,
         socVendor   = <vendor>,
         prodName    = <product_name>,
         prodVendor  = <prod_vendor>,
         boardName   = <board_name>,        # 可省略 → 等于 prodName
         archType   = <由 arch 推，见映射表>,
         systemLevel = "L0")
```

生成三层目录骨架：BUILD.gn + Kconfig + `config.json` + `ohos.build`
+ `config.gni` + `soc.gni` + `device_info.hcs` + `hals/BUILD.gn`。

- **文件清单与条数以 `metadata.files` 为唯一真源**——本文不列数字，列了就必然漂移
- `metadata.boardName` 是实际生效的板级名
- **骨架是"合法空壳"**：`config.gni` 给 4 个 load-bearing 变量空值，
  `BUILD.gn` 的两个 group `deps` 为空。**内容归后续任务**：
  - `config.gni` 架构/cflags/ld_flags → `import_kernel` 步骤 6
  - `BUILD.gn` module_name/kernel_module/sources/config → `generate_kernel_init` §6.1
- 组件注册用 **`ohos.build`**（L0 厂商惯例，结构轻量），不用 `bundle.json`（那是部件仓规范文件，需 name/license/version 元数据）
- `config.json` 的**子系统/组件**已整链配齐；`bin_list` 与 XTS feature
  是 `xts_config` 的追加项（见 §责任边界）

**判据**：`metadata.success === true`；`metadata.files`（新建文件）每个路径都能在盘上 `ls` 到；
`metadata.boardName` = `boardName`（未传时 = `prodName`）；`metadata.soc_reused === true` 时 SoC 层零文件属正常（复用已有适配）。

**失败 →**：报 `不支持的 archType/systemLevel` = 参数值非法 → 回「输入与依赖 → 缺了怎么办」。

## 步骤 2：核对跳过清单（返回无「已存在保留不覆盖」段时直接进步骤 3）

清单里的文件都是**厂商级聚合文件**。逐个核对，按路径查表处置；若清单里出现**板级/产品目录内的文件**，说明与已有板级/产品同名碰撞——**停止本任务**，与用户核对意图（换 board/product 名，或回 task-intake 选复用）。

| 文件路径 | 内容特征 | 处置 |
|---|---|---|
| `device/soc/<vendor>/BUILD.gn` | `modules = [...]` 列表 | 追加 `"<chip>"` 进数组 |
| `device/soc/<vendor>/Kconfig.liteos_m.series` | `config SOC_SERIES_*` 定义块 | 追加 `SOC_SERIES_<CHIP>` 定义块（样式照既有条目；select 按本芯片 arch，取 `skills/oh-chipadapt-l0/arch/` profile 的 `select_kconfig`） |
| `device/soc/<vendor>/Kconfig.liteos_m.soc` | 逐芯片 `orsource "<chip>/…"` 行 | 追加 `orsource "<chip>/Kconfig.liteos_m.soc"` |
| `device/soc/<vendor>/Kconfig.liteos_m.defconfig` | `rsource "*/…"` | 无需处理 |
| `device/board/<vendor>/BUILD.gn` | `modules = [...]` 列表 | 追加 `"<boardName>"` 进数组 |
| `device/board/<vendor>/Kconfig.liteos_m.boards` | `config BOARD_*` 定义块 | 追加 `BOARD_<BOARD>` 定义块（样式照既有条目） |
| `device/board/<vendor>/Kconfig.liteos_m.defconfig.boards` | `rsource "*/…"` | 无需处理 |

> 内容为通配 source（`rsource/orsource "*/…"`）的文件一律无需处理——通配已覆盖新芯片/板级（上表两个 defconfig 属此类；主线风格的 `.soc`/`.boards` 若是通配同样适用）。
> `<CHIP>`/`<BOARD>` = 芯片/板级名转大写、`-` 与 `.` 转 `_`（与 scaffold 生成规则一致）。
> 不补的后果：kernel 对 SoC/板级的依赖打到厂商目录（`//device/soc/<SOC_COMPANY>`、`//device/board/<device_company>`）再由其 modules/Kconfig 展开——缺条目的模块不进编译。

**SoC 层复用核对**（`metadata.soc_reused === true` 时）：新板级引用 SoC 层两处——`Kconfig.liteos_m.board` source SoC 厂商的 series 定义、kernel 依赖打到 `//device/soc/<SOC_COMPANY>`。核对 `device/soc/<vendor>/Kconfig.liteos_m.series` 存在且含 `SOC_SERIES_<CHIP>`、`device/soc/<vendor>/BUILD.gn` 存在；任一缺失说明已有 SoC 适配是旧式布局（无 Kconfig 体系），与新式板级骨架不兼容——**停止本任务**，缺失项写入 notes 交用户决策，不自动往已有厂商目录补文件。

**判据**：每个被跳过文件已按表处置；该补的补完后 `grep` 命中本芯片/板级条目（如 `grep '"<boardName>"' device/board/<vendor>/BUILD.gn`），通配 source 的保持原样；`soc_reused` 时上述 SoC 复用核对通过。

## 步骤 3：验收

```
oh_set(op="set", product=<product_name>, company=<prod_vendor>, os_level=<见下>)
```

`os_level` 与 `systemLevel` 对应：**L0 → `mini`；L2 → `standard`**（`oh_set` 会在设置后校验，传错返回 `success: false`）。

**判据**：`metadata.success === true`；`out/ohos_config.json` 的
`board` / `product` / `kernel` / `os_level` 与传入参数一致。

> `hb set` 校验 `vendor/<prod_vendor>/<product_name>/config.json` 与
> `device/board/<vendor>/<board>/<kernel>/config.gni`——**与 Kconfig 无关**。

**失败 →**：`invalid path` / `cannot find liteos_m` = 目录名不一致——
核对 `vendor/<prod_vendor>/` 与 `device/board/<socVendor>/` 下的实际目录名，
以及 `config.gni` 是否存在且含 `kernel_type = "liteos_m"`；
报 `不支持的 archType/systemLevel` = 参数非法 → 回「缺了怎么办」。
**不需要编译通过**——内容要等后续任务补齐。

## 责任边界（本任务不设，留给后续任务）

| 内容 | 归属 |
|---|---|
| SDK 胶水层、SDK `BUILD.gn`、`config.gni` 架构/编译字段 | `import_kernel` |
| 链接脚本 | `generate_linker_script` |
| 启动汇编 / `oh_exception_handlers.c` | `generate_interrupt_vector` |
| `main.c` / `board.c` / `board.h` / `target_config.h` / 日志后端 / `config.gni` 链接字段 | `generate_kernel_init` |
| `liteos_m/BUILD.gn` 的 `module_name`、`kernel_module`、sources、两个 group 的 `deps`、`config("public")` | `generate_kernel_init` |
| `board_include_dirs` 增量 | `import_kernel` + `generate_kernel_init` |
| `bin_list` 追加 XTS 库、XTS feature | XTS 阶段（`xts_config`） |
