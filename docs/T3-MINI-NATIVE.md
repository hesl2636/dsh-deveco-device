# T3 mini-native 变体证据：`dsh.mini-native/v1` 记录、校验、当前轮构建与真板采集

> 实现：`assets/driver-batch/t3.mjs` · 测试：`tests/driver-t3.test.ts` · 生产者/采集样例：`docs/t3-producer/`
> 关联契约：`docs/D21X-38-CONTINUATION.md` §4.2、§8.6；`HANDOFF-D21X-38.md` P0 第 5 条；复核记录 `D21X-38-REVIEW-ddceb7c.md` P0 第 4 条（T3 status_basis）与 P1 剩余工作
> 当前轮隔离副本：`/root/work/d21x-t3-r2`（由 `/root/work/d21x-clean-test` 复制；不改 clean-test、不写主 run 状态/Q，不烧录）

## 1. 结论与证据边界

**已实现/已验证（代码 + 单测 + 当前轮真实构建）**

| 项 | 结果 |
| --- | --- |
| `dsh.mini-native/v1` 独立变体记录与重校验 | `assets/driver-batch/t3.mjs` 导出 `recordVariant(ctx, plan, artifactDir)`、`validateMiniNative(ctx, plan, build, options)`（均同步；校验不抛异常，按驱动返回 `issues`） |
| 主镜像 boot 日志带 `DSH_CHAIN` 标记 | 拒绝；T3 不再从 `burn.boot_log` 取标记 |
| 主镜像/主 ELF/主 map/主 defconfig 复用 | 记录时抛错、校验时拒绝（哈希 + 路径双重比对） |
| 主构建漂移（记录后主镜像重建） | 新增：`variant.main_build` 的 image/ELF sha 必须等于当前 `build` 证据；否则全局 issue，需用当前源码重建变体并重新记录 |
| 本轮 burn/serial 证据绑定 | 新增：记录与校验都要求**同 run** 的 `burn`（`boot_version`/`boot_log`/`serial_port`）与 `serial` 证据；缺任一即 T3 失败（避免旧 run 证据让启动戳/日志/串口核对被静默跳过） |
| 独立 defconfig / image / ELF / map 哈希 | 记录并逐项校验；变体 defconfig 必须含 `mini_native`、以 `_defconfig` 结尾且首行 `CONFIG_PRJ_DEFCONFIG_FILENAME` 指向自身 |
| 启动日志归属 | `boot_log` 须含同时带 `variant_id` 与 `boot_version` 的标记行、摘要一致、非主镜像 boot 日志（路径/内容） |
| 逐 T3 读回 | 每款唯一 `DSH_CHAIN <driver> mini-native <正整数>`，捕获日志须在标记行之后，摘要/字节数/行文本一致；缺行/0 字节/重复/旧会话标记/复用主日志均拒绝；`DSH_CHAIN_ERR` 不是读回 |
| 串口 | `serial.port`/`baud` 必填并与本轮 `serial`/`burn` 证据一致 |
| ELF 读回入口 | 变体 ELF 须含 `boot_version`、`variant_id`、每款 `__fsym_dsh_t3_chain_<driver>` 与 `DSH_CHAIN <driver> mini-native ` 输出格式串 |
| closeout 消费字段 | 每驱动 PASS 结果含 `chain_marker`（`DSH_CHAIN <driver>`）、`readback_line` 与 `evidence_contains`（精确捕获行 `DSH_CHAIN <driver> mini-native <n>`）、`bytes`、`command`、`evidence`；`verify.mjs` row 用 `status_basis='mini_native_boot_chain'` + 独立 `row.mini_native` |
| 当前轮真实构建 | `/root/work/d21x-t3-r2` 用当前 clean-test SDK（含 H-06、T1 callback、consumer 迁移）构建出独立 `..._mini_native` 产物（见 §7）；主 clean-test 产物未变 |
| 构建级记录/校验 | 用真实变体产物 + **模拟**启动/捕获日志（`simulated:true`）跑通 `recordVariant`/`validateMiniNative`；默认 closeout 拒绝 simulated；结果见 `docs/t3-producer/build-validation.json` |
| 真板采集助手 | `docs/t3-producer/t3-capture.mjs`：`arm` 记录 reset 前 `live.log` 偏移，`capture` 等待变体标记+提示符→`version` 核对构建戳→逐款发命令并保存**同会话连续原始切片**；已用假 hub 干跑全链路（tmp，非证据） |
| 单测 | `tests/driver-t3.test.ts` 16 项通过（见 §10） |

**未验证 / PENDING-HW（不得据此宣称 T3 真板通过）**

- 变体镜像**未由本任务烧录**；真实启动日志与读回由 lead 在授权窗口烧录变体后，用 `t3-capture.mjs` 采集。当前 `artifacts/t3-mini-native/` 只有构建产物与模拟自检，`boot_evidence.status` 仍为 PENDING-HW。
- `dsh_t3_chain_qspi` 在 spinand/NFTL 已挂载时借 qspi0 做 JEDEC ID 读回的运行时正确性（总线互斥、时序、与 H-06 新 `spinor` 集成对 qspi0 的配置影响）未上板验证，可能需要调整。
- `spi`：目标板仅 QSPI0+SPINAND 启动；`spi_controller[]` 由 `AIC_USING_QSPIx && AIC_QSPIx_BUS_SPI` 条件编译，本板 defconfig 未设任何 BUS_SPI → 无可用 SPI 硬件/配置。变体无 `dsh_t3_chain_spi` 命令。必须按 `board_variant` 归类为 blocked/SKIP，不得 PASS（证据：`docs/t3-producer/hardware-evidence/hardware-spi.txt`）。
- `spinor`：目标板为 SPI NAND（QSPI0 接 GD5F1GM7UE），未装 SPI NOR，`AIC_QSPI0_DEVICE_SPINOR` 未设；有 `aic_spinor_native_*` 源码不代表板上有 NOR 芯片。变体无 `dsh_t3_chain_spinor` 命令。必须按 `board_variant` 归类为 blocked/SKIP，不得 PASS（证据：`docs/t3-producer/hardware-evidence/hardware-spinor.txt`）。
- 真实 run 端到端 closeout（新 run 的 burn 证据 + 真板 boot/capture + `--mini-native` + closeout + pack 门禁）尚未执行；需要 spi/spinor 在新 run 的 `driver-port` 证据 `facts.blocked_drivers` 中先按硬件限制登记，`progress.rows` 才会是 `blocked`，closeout 的 `exclude` 才合法。

## 2. 数据流与文件位置

```
/root/work/d21x-t3-r2/                      # 隔离副本（当前轮）
  code/luban-lite-d21x/luban/luban-lite/    # 当前 clean-test SDK 的副本（含变体产物）
    output/d21x_d211db-v3-nand_rt-thread_liteos_native_mini_native/images/
  artifacts/t3-mini-native/                 # 生产者暂存（manifest/日志/证据），可长期保留
    manifest.json                           # schema: dsh.mini-native-input/v1
    boot.log, captures/<d>.log              # 仅真板 capture 后存在
    capture-state.json, capture-result.json # t3-capture.mjs 产出
    evidence/{build-summary.json,build-validation.json,hardware-*.txt,...}
  logs/t3-mini-native/                      # 构建日志/哈希/摘要
        │  node "<Q>/main.mjs" --mini-native <artifactDir>   （cwd=/root/work/d21x-clean-test）
        ▼
logs/hm2b/<run_id>/driver-batch/mini-native/
  variant.json                              # schema: dsh.mini-native/v1（唯一权威记录）
  boot.log, captures/<driver>.log           # recordVariant 复制的日志副本（摘要写入 variant.json）
        │
        ▼  closeout（verify.mjs）调用 validateMiniNative(ctx, plan, build, { exclude })
  T3 非 excluded 行：verdict=PASS, status_basis='mini_native_boot_chain',
      equivalence='N/A (mini-native boot chain)',
      evidence_contains=<verdict.readback_line> 即 'DSH_CHAIN <driver> mini-native <n>',
      mini_native={ variant_id, image_sha256, boot_version, variant_file, boot_log,
                    capture_log, chain_marker:'DSH_CHAIN <driver>', readback_line,
                    bytes, command, evidence }
  T3 excluded 行（progress.rows[d].status==='blocked' 且 blocker 通过硬件分类）：
      verdict=SKIP / status_basis='env_limited_recorded'（不计 PASS）
```

- `t3.mjs` 只依赖 Node 内置模块，不 import `main.mjs`/`ledger.mjs`/`verify.mjs`。
- `node main.mjs --mini-native <artifactDir>` 的 `ctx.root` 取 `process.cwd()`：**必须 `cd /root/work/d21x-clean-test` 后执行**，否则读不到本轮 `.drvport/evidence/*`。
- `variant.json` 内路径：项目根内用**项目相对路径**；项目根外（如 `/root/work/d21x-t3-r2` 的变体产物）保留绝对路径。校验按同规则解析，相对路径禁止 `..`。
- 变体产物在项目根外是刻意的：它不属于 clean-test 主构建，不参与 `main.mjs` 的主 build 步骤。

## 3. 数据格式

### 3.1 `dsh.mini-native/v1` —— `variant.json`（`recordVariant` 实际写出）

```jsonc
{
  "schema": "dsh.mini-native/v1",
  "run_id": "R...",
  "variant": "mini-native",
  "variant_id": "mini-native-20261224T070131Z",   // ^mini-native-[A-Za-z0-9][A-Za-z0-9._-]*$
  "defconfig": "/root/work/d21x-t3-r2/code/.../target/configs/d21x_d211db-v3-nand_rt-thread_liteos_native_mini_native_defconfig",
  "defconfig_name": "d21x_d211db-v3-nand_rt-thread_liteos_native_mini_native_defconfig",
  "defconfig_sha256": "<64hex>",
  "image": "/root/work/d21x-t3-r2/code/.../output/d21x_d211db-v3-nand_rt-thread_liteos_native_mini_native/images/d21x_d211db_v3_nand_page_2k_block_128k_v1.0.0.img",
  "image_sha256": "<64hex>",
  "image_size": 3262xxxx,
  "elf": "/root/work/d21x-t3-r2/code/.../output/..._mini_native/images/d21x.elf",
  "elf_sha256": "<64hex>",
  "map": "/root/work/d21x-t3-r2/code/.../output/..._mini_native/images/d21x.map",
  "map_sha256": "<64hex>",
  "boot_version": "Dec 24 2026 15:xx:xx",         // 非空单行、<=96 字符；须与主构建/主烧录戳不同
  "built_at": "2026-12-24T07:xx:xxZ",
  "drivers": ["qspi", "spinand"],                 // 实际进入变体读回的 T3 子集；非 T3 拒绝
  "commands": { "qspi": "dsh_t3_chain_qspi", "spinand": "dsh_t3_chain_spinand" },
  "boot_log": "logs/hm2b/<run>/driver-batch/mini-native/boot.log",
  "boot_log_sha256": "<64hex>",
  "serial": { "port": "COM7", "baud": 115200 },
  "captures": {
    "qspi": {
      "log": "logs/hm2b/<run>/driver-batch/mini-native/captures/qspi.log",
      "sha256": "<64hex>",
      "bytes": 4,                                  // 必须等于捕获行正整数且 >0
      "line": "DSH_CHAIN qspi mini-native 4"
    }
    // spinand ...
  },
  "main_build": { "image_sha256": "<记录时本轮 build 镜像 sha>", "elf_sha256": "<本轮 build ELF sha>" },
  "recorded_at": "2026-12-24T07:xx:xxZ",
  "simulated": true                                // 仅当输入 manifest 显式 simulated:true 时出现；默认 closeout 拒绝
}
```

- `boot_version` 必须是**本变体构建**的唯一构建戳；记录/校验都会与同 run `.drvport/evidence/burn.json` 的 `boot_version` 及 `build.boot_version`（若有）比较，相同即拒。
- `variant_id` 是变体标记（`mini-native-<UTC 构建戳>`），编进 ELF 并出现在 boot log 与每条捕获日志中。
- `main_build` 在 `recordVariant` 时由本轮 build 证据写入；`validateMiniNative` 会用当前 build 证据复核（不符 → 全局 issue），因此主镜像重建后旧变体记录必须重做。
- 额外字段（`defconfig_name`、`commands`、`image_size`、`main_build`、`recorded_at`）用于审计，校验器容忍缺失，但核心字段（schema/run_id/variant/variant_id/defconfig*/image*/elf*/map*/boot_version/built_at/drivers/boot_log*/serial/captures）必须齐全且一致。

### 3.2 `dsh.mini-native-input/v1` —— `artifactDir/manifest.json`

`recordVariant(ctx, plan, artifactDir)` 读取 `artifactDir/manifest.json`（也接受 `mini-native.json`；`artifactDir` 可直接是 manifest 文件）。路径按 `artifactDir` 相对解析，找不到再按项目根解析；绝对路径可用。

```jsonc
{
  "schema": "dsh.mini-native-input/v1",
  "variant_id": "mini-native-20261224T070131Z",
  "defconfig": "/root/work/d21x-t3-r2/..._mini_native_defconfig",
  "image": "/root/work/d21x-t3-r2/.../d21x_d211db_v3_nand_page_2k_block_128k_v1.0.0.img",
  "elf": "/root/work/d21x-t3-r2/.../d21x.elf",
  "map": "/root/work/d21x-t3-r2/.../d21x.map",
  "boot_version": "Dec 24 2026 15:xx:xx",
  "built_at": "2026-12-24T07:xx:xxZ",
  "drivers": ["qspi", "spinand"],
  "boot_log": "boot.log",                          // 相对 artifactDir
  "captures": {
    "qspi": { "log": "captures/qspi.log" },        // capture 后可带 sha256/bytes/line（stage 自动填）
    "spinand": { "log": "captures/spinand.log" }
  }
  // 不写 "serial"：recordVariant 缺省取本轮 serial 证据；t3-capture 也如此
  // 不写 "simulated"，除非离线构建验证（默认 closeout 必拒）
}
```

`stage-artifacts.mjs` 自动生成该 manifest；`recordVariant` 不信任 manifest 自报哈希：自己读文件算 sha256；manifest 若带 `bytes`/`line`/`sha256` 则额外比对，不符即失败。**记录失败不会写出/覆盖 `variant.json`**（先校验、复制、最后临时文件 + rename 原子写）。

### 3.3 启动/捕获日志文本约定

启动标记（boot log 任意一行，且每条 capture 中必须出现在 `DSH_CHAIN` 行之前）：

```
DSH_MINI_NATIVE_BOOT <variant_id> <boot_version>
```

一行只要同时包含 `variant_id` 与 `boot_version` 即被认作标记（允许串口/ulog 前缀），但推荐上面的显式格式。

`captures/<driver>.log` 必须是**该变体启动会话**的采集（含标记行，再含读回行），不能是主镜像 boot 日志或变体 boot 日志本身；每个驱动的 capture 文件内容须互不相同。**真实采集由 `t3-capture.mjs` 写成 `live.log` 从 boot 起点到命令完成后的连续原始切片**：boot 段（含标记与提示符）+ `version` 交互 + 各 `[hub …] >>> dsh_t3_chain_<driver>` 交互。因此 qspi 捕获只含 qspi 读回，spinand 捕获含 qspi+spinand 两次交互（`scanCapture` 只匹配本驱动行，合法）。

读回行（去首尾空白后精确匹配）：

```
DSH_CHAIN <driver> mini-native <正整数>
```

- 只接受 `[1-9][0-9]*`，**0 / 负数 / 带单位 / 多余文本**均拒绝；
- 同一驱动在它的 capture 中必须**恰好一行**；缺行、多行、字节数与记录不符均拒绝；
- 采集中的 `DSH_CHAIN_ERR ...` 等失败输出不算读回（探针仅在真实读回成功时打印读回行）。

## 4. 校验规则（`validateMiniNative(ctx, plan, build, options?)`）

返回结构（同步、不抛异常；坏证据进入 `issues`）：

```ts
{
  ok: boolean,                         // 无全局 issue，且每个非 excluded T3 驱动 passed
  variant_file: string,                // 记录路径（项目相对）
  variant: object | null,
  issues: string[],                    // 全局 issue
  drivers: {
    [driver]: {
      passed: boolean,
      skipped?: true,                  // 仅 exclude 的 T3；passed 恒 false
      issues: string[],                // 该驱动 issue（含全局 issue 的拷贝）
      evidence: string[],              // passed 时 [variant.json, boot_log, capture.log]
      chain: 'DSH_CHAIN <driver> mini-native <n>',  // 模板（含占位符，不用于 evidence_contains）
      chain_marker: 'DSH_CHAIN <driver>',
      command: 'dsh_t3_chain_<driver>',
      bytes?: number, readback_line?: string,       // 精确捕获行
      evidence_contains?: string                     // == readback_line（仅 pass）
    }
  },
  evidence: string[],                  // 全局：仅 ok 时填 [variant_file, boot_log, ...capture logs]
  skipped_all?: true                   // 全部 T3 被 exclude 时为 true（不要求 variant）
}
```

全局校验清单（逐项都会报 issue）：

1. `variant.json` 存在、可解析；`schema==='dsh.mini-native/v1'`、`run_id===ctx.id`、`variant==='mini-native'`、`variant_id` 合法、`boot_version` 合法单行、`built_at` 为 ISO 时间、`drivers` 非空/无重复/不含计划外驱动。
2. 本轮 `build` 证据（入参或 `.drvport/evidence/build.json` 同 run）存在且含 `sha256` 与 `elf_sha256`；缺失则全部 T3 失败。
3. 产物存在且摘要匹配：`image`、`elf`、`map`、`defconfig` 各自 sha256（`image_size` 若记录也比对）。
4. 与主构建独立：镜像 sha ≠ `build.sha256`（及 `image_sha256`）且路径不同；ELF sha ≠ `build.elf_sha256` 且路径不同；map sha ≠ `build.map_sha256`（若 build 记录）且路径不同；defconfig 内容 sha ≠ 主构建 defconfig sha、文件名不同、文件名含 `mini_native`、首行指向自身。
5. **本轮 burn/serial**：同 run `burn` 必须存在且含 `boot_version`、`boot_log`、`serial_port`；同 run `serial` 必须存在；`boot_version` ≠ `burn.boot_version` 及 `build.boot_version`；变体 ELF 字节中同时包含 `boot_version` 与 `variant_id`。
6. **main_build 绑定**：`variant.main_build.image_sha256`/`elf_sha256` 若存在必须等于当前 build 证据（不符→变体来自旧构建）。
7. ELF 针对 `variant.drivers` 每款包含 `__fsym_dsh_t3_chain_<driver>` 符号名与 `DSH_CHAIN <driver> mini-native ` 格式串（`MSH_CMD_EXPORT_ALIAS` 生成 `__fsym_<alias>`）。
8. `serial` 合法（端口白名单字符、baud 正整数）且与同 run `serial.json` 的 port/baud、`burn.serial_port` 一致。
9. `boot_log` 存在、摘要匹配；含标记行；不是主镜像 `burn.boot_log`（同路径或同 sha）。
10. 每条 capture：存在、摘要匹配（`sha256` 或 `log_sha256` 至少一个且一致）、不是变体/主镜像 boot log、各 capture 内容互不相同、含标记行且在唯一读回行之前、读回行合法正整数且与记录 `bytes`/`line` 一致。
11. `variant.drivers` 必须覆盖所有未被 `exclude` 的 T3 计划驱动；`captures` 不得含未列入 `drivers` 的驱动。
12. `simulated === true` 且未显式传 `{allowSimulated:true}` → 全局 issue，不能用于真实 T3 PASS。

`options.exclude` 语义：

- 只应由 closeout 传入**已通过硬件 blocker 分类且有证据**的 T3 驱动（`progress.rows[d].status==='blocked'`，来自新 run `driver-port` 证据 `facts.blocked_drivers`）。
- excluded 驱动返回 `{passed:false, skipped:true}`，**永不计 PASS**；`ok` 忽略它们。
- 全部 T3 被 exclude 时返回 `ok:true, skipped_all:true`，不要求存在 variant。
- 未被 exclude 但 `variant.drivers` 未覆盖的 T3（如只建了 qspi/spinand 变体）仍失败。

## 5. 独立变体构建配方（当前 clean-test 源）

> 只在隔离副本执行；不改 `/root/work/d21x-clean-test`、不写 `.hm2b`、不烧录。
> 脚本：`docs/t3-producer/{prepare-variant.sh,build-variant.sh,stage-artifacts.mjs,build-validation.mjs,t3-capture.mjs}`。

### 5.1 副本同步（源冻结后必须做）

```bash
SRC=/root/work/d21x-clean-test/code/luban-lite-d21x/luban/luban-lite
DST=/root/work/d21x-t3-r2/code/luban-lite-d21x/luban/luban-lite
rsync -a --delete --exclude 'output/' --exclude 'toolchain/' --exclude '.sconsign.dblite' \
  --exclude 'bsp/examples/dsh_t3_chain.c' --exclude 'bsp/examples/dsh_t3_variant.h' \
  --exclude 'target/configs/d21x_d211db-v3-nand_rt-thread_liteos_native_mini_native_defconfig' \
  "$SRC/" "$DST/"
```

- `output/` 保留副本里的主构建基线（构建前后校验用）与既有变体产物；源码全部同步。
- 每次源码变化后都重新 `prepare`（生成新 `variant_id`/`boot_version`）再构建，确保变体构建戳唯一且与最终主镜像源码一致。
- `stage-artifacts.mjs` 会对比副本源码与 clean-test 当前源码：除变体专属 3 个文件（`bsp/examples/dsh_t3_chain.c`、`dsh_t3_variant.h`、派生 defconfig）外必须零差异，否则报 drift。`source.digest` 是 `bsp/artinchip`、`bsp/examples`、`target/configs`、`SConstruct` 全部 `*.c/*.h/*_defconfig/...` 的 sha256 指纹。

### 5.2 派生 defconfig 与探针

```bash
REPO=/mnt/c/Users/wuheng/Desktop/private/workspace/antigravity/dsh-deveco-device
bash "$REPO/docs/t3-producer/prepare-variant.sh" /root/work/d21x-t3-r2
```

- `prepare-variant.sh` 生成 `variant_id=mini-native-<UTC>`、`boot_version=<LC_ALL=C date '+%b %e %Y %H:%M:%S'>`，写 `bsp/examples/dsh_t3_variant.h`、复制 `dsh_t3_chain.c`，并 `mk-variant.py --base d21x_d211db-v3-nand_rt-thread_liteos_native_defconfig --suffix mini_native --force`（产品 defconfig 零修改；派生文件首行指向自身）。
- 探针（`docs/t3-producer/dsh_t3_chain.c`）：
  - `INIT_APP_EXPORT(dsh_t3_chain_boot)` 打印 `DSH_MINI_NATIVE_BOOT <variant_id> <boot_version>`；
  - `dsh_t3_chain_qspi`：先 `aic_spinand_native_read_id(0, …)` 确保 native spinand 已初始化，再经 `aic_qspi_native_device_find("spinand0")` + `take_bus` + `transfer_message` 发 `0x9F` 读 4 字节 JEDEC ID，成功才打印 `DSH_CHAIN qspi mini-native 4`；
  - `dsh_t3_chain_spinand`：`aic_spinand_native_read_id(0, &id)` 成功且 id≠0 才打印 `DSH_CHAIN spinand mini-native 4`；
  - `MSH_CMD_EXPORT_ALIAS` → ELF 出现 `__fsym_dsh_t3_chain_qspi` / `__fsym_dsh_t3_chain_spinand`；
  - 失败打印 `DSH_CHAIN_ERR ...`，**不打印** `DSH_CHAIN` 行。
- `bsp/examples/SConscript` 的 `Glob('*.c')` 自动编入；变体独有，主 `output/..._native/` 不重链。

### 5.3 构建与 E2BIG

```bash
bash "$REPO/docs/t3-producer/build-variant.sh" /root/work/d21x-t3-r2
```

- 脚本先记录 `main-before.sha256`（主 image/ELF/map、产品 defconfig、主 `.config`），`scons --apply-def=…_mini_native_defconfig` + `scons -j16`（`PATH` 带 toolchain，`PYTHONPATH` 带 scons），随后 `sha256sum -c` 逐项必须 OK。
- **Linux TEMPFILE**：D21x 整机链接参数超过 128 KiB；SCons 3.1.2 在 Linux 分支把 `LINKCOM` 作为单个 `sh -c` 字符串执行会 `sh: Argument list too long`（E2BIG）。当前 clean-test `SConstruct` 约 101 行已统一为 `TEMPFILE`（`if False: ... else: TEMPFILE(...)`），副本直接可用；旧树才需要按旧版文档打补丁（备份 `logs/t3-mini-native/SConstruct.orig`）。
- 构建日志：`logs/t3-mini-native/{build-apply.log,build-variant.log}`（后者应含 `Luban-Lite is built successfully` / `scons: done building targets.`）。

### 5.4 暂存、自检与硬件证据

```bash
node "$REPO/docs/t3-producer/stage-artifacts.mjs" --root /root/work/d21x-t3-r2 --main-root /root/work/d21x-clean-test
node "$REPO/docs/t3-producer/build-validation.mjs" --root /root/work/d21x-t3-r2 --main-root /root/work/d21x-clean-test
```

- `stage-artifacts.mjs`：写 `logs/t3-mini-native/build-summary.json`、`artifacts/t3-mini-native/manifest.json`、`artifacts/t3-mini-native/evidence/*`；检查 `main-after-check.txt` 全 OK、主产物与 `main-before` 一致、变体 ELF 含符号/格式串/`variant_id`/`boot_version`/`DSH_MINI_NATIVE_BOOT`、源码指纹与 clean-test 的差异仅限变体专属文件。
- `build-validation.mjs`：在 `tmp/t3-build-validation` 沙箱用**真实产物** + `simulated:true` 的模拟 boot/capture 走 `recordVariant` → 校验；检查 `default_closeout_rejects_simulated`、`strict_without_exclude_fails_uncovered`（spi/spinor）、`offline_allowSimulated_qspi_spinand_pass`、`offline_readback`（`evidence_contains` 精确行）等。**这不是真板证据**。
- 硬件证据：`docs/t3-producer/hardware-evidence/hardware-{spi,spinor}.txt`（副本在 `artifacts/t3-mini-native/evidence/`）。

## 6. 当前轮构建结果

<!-- BUILD_RESULT_START -->
- 副本：`/root/work/d21x-t3-r2`（2026-12-24T10:04:57Z 由 clean-test 当前源码 rsync 同步；含 H-06 `OK_OR_IO` 宏修复、GT911 CTP defconfig 修复、wdt raw-counter / display disp_prop / audio+i2s / T1 callback 修订）
- 变体：`variant_id=mini-native-20261224T100457Z`，探针 `boot_version=Dec 24 2026 18:04:57`（prepare 时刻），SDK 编译期 `version`/`Built on` = `Dec 24 2026 18:08:41`；`built_at=2026-12-24T10:04:57Z`
- 构建：首次 `--apply-def` 在 10:04:57Z 后因 16:33 defconfig 的 CTP/RTP 组合被 Kconfig 重算丢掉 `CONFIG_AIC_RTP_DRV=y` 而链接失败（`aic_rtp_native_init`/`aic_rtp_native_get_info` undefined）；改用 clean-test 有效 `.config` 复制到副本、仅把 `CONFIG_PRJ_DEFCONFIG_FILENAME` 改为变体名后 `scons -j16`（10:08:27Z–10:09:32Z，rc=0，`Luban-Lite is built successfully`）。`build-variant.sh` 支持 `T3_CONFIG_FROM=<clean-test>/.config` 做同样处理；日志 `logs/t3-mini-native/build-variant.log`。
- 源码指纹：`f1cfa2b962135e68233c4d3963eb89b7c0c42e8e060c5e5e0baae63011688705`（742 文件）；与 clean-test 当前源码差异仅变体专属文件，`unexpected_differences=[]`；`main matches clean-test build: true`

| 产物 | 变体（`output/..._native_mini_native/`） | clean-test 最终主构建 build18（`output/..._native/`） |
| --- | --- | --- |
| image `.img` | `99be4b4a27b5fa1107b398f9b6fff9a17d1fe0082aedd17632777158878e5598`（32,633,344 B） | `4d56393d8ab1de75bc4999bafdb0434c9d5010f2c4c9aa218ea004cf06d81adc` |
| `d21x.elf` | `bd6bf7213f0483880149cdbe4e0ae3c470126d2ff06d365aedfd431c6a87bd14` | `387dc7cbe25794c92bd0c7b68422c49da776aea87b2d67a04981c917c429aa3e` |
| `d21x.map` | `6794be014975ef0bc2693fa4f30a091b627f86566edaad69207ca9a93e68250a` | `2feb040eec47fb558d8c7163f742b8691fe530e772cca1a44c7541bb52289d19` |
| defconfig | `6cd1c3ce2bb1383a8f03673be9db52abadb223a9950d3fa1e1af795d26a64fd4` | 产品 defconfig 未改（16:33 版） |

- 主基线（隔离副本复制时刻的 `335da2a8…` 旧主构建、旧 `main-before`）：构建前后 image/elf/map/主 defconfig/主 `.config` 核对全 OK（`main-after-check.txt`；defconfig 基线已随 10:04 源码同步刷新，image/elf/map/.config 未变）。`build-summary.json` 中 `clean_test` 显示 `main_matches_current_build: true`、`isolated_main_matches_clean_test: false`（副本主基线是旧副本，仅作 canary）。
- ELF：`nm` 含 `__fsym_dsh_t3_chain_qspi/spinand`、`__rt_init_dsh_t3_chain_boot`；内嵌 `DSH_MINI_NATIVE_BOOT`、两条 `DSH_CHAIN … mini-native ` 格式串、`variant_id`、`boot_version`。
- **真板采集（2026-12-24T10:21:37Z 完成，10:21:52Z 记录）**：`capture --reboot` 借 burn 锁 → 发 `version`（SDK 戳 `18:08:41` ≠ 主镜像 `16:33:49`）→ 发 `reboot` → 首次重启后卡在 `[WDT-HANG]`（无提示符）；`aiburn --power-cycle` 重试（两次）后于 18:21:30 左右到达 `aic />`；随后自动发 `version`、`dsh_t3_chain_qspi`、`dsh_t3_chain_spinand`。`boot.log` 704,896 B sha256 `f71853b6ebaef5559ce3e4d6a074518c8d26990d6b80a6900a97bc138c1f3620`（原始切片含 reboot、卡住的一次启动与电源循环重试后的成功启动）；qspi capture 705,115 B sha256 `548ddbe357ef46e932c5c1da69adf53d5f5d80f371dd9dce0ed1c3ee993dc5a3`，读回 **`DSH_CHAIN qspi mini-native 4`**；spinand capture 705,227 B sha256 `67aebb4e6f4d93118c9a0cbe1dc72c27b7a9595a99e8157cb5544aeffa92969b`，读回 **`DSH_CHAIN spinand mini-native 4`**。`capture-result.json` 记录 `version_stamp: Dec 24 2026 18:08:41`、`probe_boot_version: Dec 24 2026 18:04:57`、`main_burn_stamp: Dec 24 2026 16:33:49`（探针标记/ELF 用 18:04:57；SDK `version` 是编译期戳，二者均可接受，t3.mjs 只认标记+ELF 且要求 ≠ 主镜像戳）。
- **记录**：`cd /root/work/d21x-clean-test && node Q/main.mjs --mini-native /root/work/d21x-t3-r2/artifacts/t3-mini-native` → 写出 `Q/mini-native/{variant.json,boot.log,captures/*.log}`（`variant.json` 的 `main_build` = 最终主构建 `4d56393d…/387dc7cb…`）。用 Q/t3.mjs `validateMiniNative(..., {exclude:['spinor','spi']})` 复核：`ok=true`、`issues=[]`；qspi/spinand `passed=true`（`bytes=4`、`readback_line == evidence_contains`）；spi/spinor `skipped=true`。
- 构建级自检：`docs/t3-producer/build-validation.json`（`all_ok=true`；其余同前）。
- 说明：`main.mjs --mini-native` 只写 `Q/mini-native/`，不写 `.drvport/evidence/mini-native.json`；由 closeout publish 生成 closeout/native-final-state 证据。
<!-- BUILD_RESULT_END -->

## 7. 真板烧录、启动与采集流程（PENDING-HW，须 lead 授权 + flash-gate）

> 本任务不烧录、不写主 run 的 `.hm2b`/Q。以下由 lead 在**新 run** 的主镜像 burn + cases 之后、获授权窗口内执行。

前置（缺一不可）：

1. 新 run 已有同 run 的 `.drvport/evidence/build.json`（当前最终主镜像 sha/elf_sha）、`burn.json`（主镜像烧录：`boot_version`/`boot_log`/`serial_port`）、`serial.json`（port/baud），且 run 处于 active/running。
2. **不要用变体烧录覆盖 `burn.json`**：`burn.json` 始终描述主镜像（其 `boot_version` 必须与变体戳不同）。变体烧录/启动/读回证据只放 `artifactDir`，由 `variant.json` 绑定。
3. 新 run 的 `driver-port` 证据 `facts.blocked_drivers` 已按硬件限制登记 `spi`、`spinor`（见 §9），且 cases 之后 `progress.rows.spi/spinor.status==='blocked'`；否则 closeout 的 `exclude` 不含它们，qspi+spinand 变体会正确失败“未覆盖 T3 驱动 spi/spinor”。
4. 变体构建已完成且 `stage-artifacts.mjs` 显示：主产物与 clean-test 当前 build 一致、源码除变体专属文件外零 drift。`ART=/root/work/d21x-t3-r2/artifacts/t3-mini-native`；`manifest.json` 中 `image` 的 sha 与 `build-summary.json` 一致。

操作序列（均 `cd /root/work/d21x-clean-test`；`REPO` 为仓库路径）：

```bash
REPO=/mnt/c/Users/wuheng/Desktop/private/workspace/antigravity/dsh-deveco-device
ART=/root/work/d21x-t3-r2/artifacts/t3-mini-native
RUN=<新 run id>
Q=logs/hm2b/$RUN/driver-batch
cd /root/work/d21x-clean-test

# (0) 记录变体镜像绝对路径与 sha，供 lead 烧录取用（不要改文件名；与主镜像同名但路径/sha 不同）
python3 - <<'PY'
import json; m=json.load(open('/root/work/d21x-t3-r2/artifacts/t3-mini-native/manifest.json'))
print(m['image']); print('variant_id',m['variant_id'],'boot_version',m['boot_version'])
PY
sha256sum /root/work/d21x-t3-r2/code/luban-lite-d21x/luban/luban-lite/output/d21x_d211db-v3-nand_rt-thread_liteos_native_mini_native/images/d21x_d211db_v3_nand_page_2k_block_128k_v1.0.0.img

# (1) lead：用现有授权烧录流程烧录【变体镜像】（见下），等待 Burn online successfully + Reboot；
#     恢复/启动 serialhub（COM7 115200）并确认 open=1、板子已到 aic /> 提示符。
#     - 变体 image 路径：/root/work/d21x-t3-r2/code/.../output/d21x_d211db-v3-nand_rt-thread_liteos_native_mini_native/images/d21x_d211db_v3_nand_page_2k_block_128k_v1.0.0.img
#       （d211-flash-auto.sh <该路径>，参数/--skip-reload 等按 lead 现有烧录流程；勿改 burn.json）
#     - 注意：现有烧录 helper 在烧录期间会停 serialhub、重启后才恢复，因此“烧录那次”的 boot 输出可能没有进 live.log。

# (2) 采集（首选 --reboot）：脚本记录当前偏移 → 经 serialhub 发 reboot（hub 保持占用 COM7，能收到完整
#     重启输出）→ 等真实重启后的 DSH_MINI_NATIVE_BOOT <variant_id> <boot_version> + aic /> 提示符 →
#     发 version 核对构建戳 → 依次发 dsh_t3_chain_qspi / dsh_t3_chain_spinand → 写连续原始切片。
#     产出 $ART/boot.log、$ART/captures/{qspi,spinand}.log、$ART/capture-result.json
node "$REPO/docs/t3-producer/t3-capture.mjs" capture --reboot --artifact-dir "$ART" --project-root /root/work/d21x-clean-test

# 备选（serialhub 在复位期间一直持口，例如外部复位键/未停 hub 的烧录）：先 arm 记录 boot 起点，复位后 capture
# node "$REPO/docs/t3-producer/t3-capture.mjs" arm --artifact-dir "$ART" --project-root /root/work/d21x-clean-test
# ...外部复位，等变体启动...
# node "$REPO/docs/t3-producer/t3-capture.mjs" capture --artifact-dir "$ART" --project-root /root/work/d21x-clean-test

# (4) 把 capture-result 的 bytes/line/sha256 写入 manifest（并刷新 summary）
node "$REPO/docs/t3-producer/stage-artifacts.mjs" --root /root/work/d21x-t3-r2 --main-root /root/work/d21x-clean-test

# (5) 在活动 run 内记录（cwd 必须是 /root/work/d21x-clean-test；会写 Q/mini-native/ 并复制日志）
node "$Q/main.mjs" --mini-native "$ART"
#     成功输出：已记录独立 mini-native 变体 logs/hm2b/<RUN>/driver-batch/mini-native/variant.json（…）
#     失败会抛中文错误且不改写 variant.json；按提示补证据/重采，不得手写读回或复制主日志。

# (6) closeout（按 lead 既有流程）：T3 行由 verify.mjs 重新调用 validateMiniNative(ctx, plan, build, {exclude})
#     期望 qspi/spinand: verdict=PASS, status_basis='mini_native_boot_chain',
#          evidence_contains='DSH_CHAIN qspi mini-native 4' / 'DSH_CHAIN spinand mini-native 4', row.mini_native 完整；
#          spi/spinor: verdict=SKIP, status_basis='env_limited_recorded'（不计 PASS）。
```

采集细节与失败处理：

- `t3-capture.mjs` 只写 `live.log` 自 boot 起点起的**连续原始切片**；不合成标记/读回行、不编辑字节。若未看到 `DSH_MINI_NATIVE_BOOT <variant_id> <boot_version>` + `aic />`：超时报错，保留现场（tail `live.log`、`status.txt`）并如实记 PENDING-HW/失败，不手写日志。
- `capture --reboot` 发送 `reboot` 前会先经 serialhub 发 `version`（未应答则每 10s 重试，默认最多等 300s），要求当前会话 `version` 的 `Built on <stamp>` **等于变体 `boot_version`**——若烧录后板子仍是主镜像/旧镜像（或未到 shell），脚本直接报错且**不发送 reboot、不写证据**。确认后把 boot 起点定在 `reboot` 发送标记之前；因此 `boot.log` 以 `[hub …] >>> reboot` 开头、随后是真实重启输出与变体启动标记。若烧录后板子已停在 shell，这是最稳妥的采集方式（不依赖烧录 helper 是否停过 serialhub）。
- 这块板的 app 启动很慢（WiFi/tsync 超时 + 大量 `hal_spienc_attach_bus` 告警，可达数分钟），`capture --reboot` 默认 `--boot-timeout-ms 600000`（重置后等标记+提示符最多 10 分钟）、`--ready-timeout-ms 300000`；如启动更慢可显式加大。若 shell 提示符很久才出现，可先用 `--skip-version` 只等标记+提示符。
- 若 `dsh_t3_chain_qspi` 输出 `DSH_CHAIN_ERR ...`（无 `DSH_CHAIN` 行）：脚本超时报错；保留 `DSH_CHAIN_ERR` 原始日志，qspi 记为失败/待修，不得改成 PASS。`spinand` 同理。
- 脚本自动取 `.drvport/checks/bench-lock.mjs` 锁（holder `t3-capture-<variant_id>`，TTL 900s）并建/删 `uartlog/.verification-plan.lock`；如锁被占用会明确报错，等 lead 释放后重跑（arm 起点仍有效，只要 `live.log` 未轮转；轮转时脚本按 inode 追 `live.1.log`，两次轮转则报错要求重新 arm+重启）。
- 若 `version` 输出不含本变体 `boot_version`（例如烧成了主镜像/旧镜像），脚本报错不写 `boot.log`——这正是“主镜像 boot 日志/旧会话不能算 T3”的现场拦截。可先只读确认 `version`：`grep -a 'Built on ' /mnt/c/Users/Public/uartlog/live.log | tail -3`。
- 若中途用主镜像重新烧录：本次 T3 采集作废；需要重新 arm + 烧变体 + capture（`--force` 覆盖旧 capture 文件前确认不再需要旧证据）。
- 采完/记录后，`Q/mini-native/{variant.json,boot.log,captures/*.log}` 由 `recordVariant` 生成；`variant.json` 含 `main_build`、`boot_log_sha256`、`captures[*].sha256/bytes/line`。`validateMiniNative` 在 closeout 会再次校验 artifact 文件（`/root/work/d21x-t3-r2/...`）仍存在且哈希一致——**采完到 closeout 之间不要重建/覆盖 `d21x-t3-r2` 的变体产物或 manifest**。

## 8. 硬件结论矩阵（当前板：d21x，QSPI0=SPI NAND GD5F1GM7UE）

| 驱动 | 计划层 | 板上硬件/配置 | 变体命令 | 诚实验收结论 |
| --- | --- | --- | --- | --- |
| `qspi` | T3 chain | QSPI0 控制器存在；`AIC_USING_QSPI0=y`、`AIC_QSPI0_DEVICE_SPINAND=y`，板载 SPI NAND | `dsh_t3_chain_qspi`（0x9F 读 4 字节 JEDEC ID） | **PENDING-HW**：硬件在板；待真板变体启动后真实读回。成功 → PASS；失败/超时 → 如实失败/待修，不得手写 |
| `spinand` | T3 chain | 板载 GD5F1GM7UE on QSPI0；`CONFIG_SPI_NAND_GIGADEVICE=y` | `dsh_t3_chain_spinand`（native read-id） | **PENDING-HW**：硬件在板；待真板变体启动后真实读回。成功 → PASS；失败 → 如实失败/待修 |
| `spi` | T3 chain | **无**：仅 QSPI0+SPINAND 启动；`spi_controller[]` 由 `AIC_USING_QSPIx && AIC_QSPIx_BUS_SPI` 条件编译，defconfig 无任何 BUS_SPI；`AIC_QSPI_DRV_TEST` 未开 | 无（变体未编入；无硬件可测） | **PENDING-HW / 硬件受限 → SKIP（env_limited_recorded）**：driver-port `blocked_drivers` 以 `kind=board_variant` 登记（证据 `hardware-spi.txt`）；closeout `exclude`。**不得 PASS** |
| `spinor` | T3 chain | **无**：板为 SPI NAND（QSPI0 接 spinand），未装 SPI NOR；`AIC_QSPI0_DEVICE_SPINOR` 未设；`RT_USING_SFUD/RT_USING_FAL` 未开；有 `aic_spinor_native_*` 源码不改变无 NOR 硬件 | 无（变体未编入；无硬件可测） | **PENDING-HW / 硬件受限 → SKIP（env_limited_recorded）**：driver-port `blocked_drivers` 以 `kind=board_variant` 登记（证据 `hardware-spinor.txt`）；closeout `exclude`。**不得 PASS** |

`blocked_drivers` 条目（供新 run driver-port 证据；`common.isHardwareBlocker` 与 probes 镜像均接受显式 `kind` + 存在证据文件；reason 不含“需重写/未完成/残余/占位”等软件语义）：

```json
[
  {"driver":"spi","kind":"board_variant","reason":"目标板仅 QSPI0+SPINAND 启动；QSPI1-4 的 BUS_SPI 未配置，板上无对应 SPI 硬件，本板不实际可测。","evidence":["/root/work/d21x-t3-r2/artifacts/t3-mini-native/evidence/hardware-spi.txt"]},
  {"driver":"spinor","kind":"board_variant","reason":"目标板为 SPI NAND（QSPI0 接 spinand），板上未装 SPI NOR，AIC_QSPI0_DEVICE_SPINOR 未设，无 SPI NOR 硬件。","evidence":["/root/work/d21x-t3-r2/artifacts/t3-mini-native/evidence/hardware-spinor.txt"]}
]
```

- 若 spi/spinor 未在 driver-port 证据中 blocked：`validateMiniNative(..., {exclude: []})` 对 qspi+spinand 变体报“未覆盖 T3 驱动 spi/spinor”，closeout 失败——这是预期的诚实结果，不能通过伪造读回或扩 drivers 绕过。
- 变体探针**不包含** spi/spinor 命令；即使 H-06 新 `aic_spinor_native_init`/`aic_spi_native_init` 在无硬件板上返回 0 并注册进 registry，也不代表 T3 启动链读回可测；最终状态必须按硬件受限 SKIP。

## 9. t3.mjs 复核发现与修订（本轮）

**已加固（`tests/driver-t3.test.ts` 覆盖）**

1. **同 run burn/serial 证据由可选改为必需**：原实现用 `runFacts(root,'burn'|'serial',ctx.id)`，若本轮 burn/serial 缺失（如复核时 run 的 burn.json 仍是旧 run）则 `boot_version` 与主镜像启动戳比较、主 boot 日志复用检查、串口 port/baud 核对全部静默跳过。现 record/validate 均要求同 run burn 含 `boot_version`/`boot_log`/`serial_port` 与同 run serial，否则 T3 失败。
2. **`main_build` 从审计字段变为强绑定**：原 validate 只比当前 build 与变体产物哈希，不核对记录时绑定的主构建；主镜像重建后旧变体记录仍可能通过。现 `main_build.image_sha256`/`elf_sha256` 与当前 build 不符即全局 issue（并提示用当前源码重建/重新记录）。
3. **closeout 机器字段**：原 per-driver `chain` 是 `DSH_CHAIN <d> mini-native <n>` 模板（含 `<n>` 占位符，不能直接做 `evidence_contains`）。现新增 `chain_marker`（`DSH_CHAIN <d>`）与 `evidence_contains`（精确捕获行，即 `readback_line`）；保留 `chain`/`bytes`/`readback_line`/`evidence`/`command` 不变（与 verify-gates 契约一致）。
4. **夹具 defconfig 名修正**：`DEFCONFIG_NAME` 原缺 `_native` 段（只影响 `createMiniNativeFixture` 夹具名，现与真实派生名一致）。
5. **真实捕获形状**：原文档要求 capture 含启动标记，但 `verify.withBoard.exchange` 的交换切片不含启动标记；新增 `t3-capture.mjs` 以 `live.log` 连续原始切片落盘，并新增测试覆盖“boot 标记 + hub 标记 + echo + version + readback”的真实形状（`DSH_CHAIN_ERR` 不算读回）。

**仍存在的限制（诚实声明）**

- 标记/读回是串口文本成员+顺序校验，不是设备侧密码学挑战应答；恶意操作者仍可伪造整套日志。防伪依赖：真实变体的 image/ELF/map/defconfig 哈希、ELF 内嵌 `variant_id`/`boot_version`/符号/格式串、与主构建不同的构建戳、逐驱动唯一捕获、真实 `live.log` 连续切片与人工复核。不得将其表述为“不可伪造”。
- `boot_version` 只做非空/单行/长度与“不等于主烧录/主构建戳”检查；不解析日期格式，不校验与 `built_at` 的时间关系（实际由 `prepare-variant.sh` 同次生成并编入 ELF）。
- 变体探针只证明 QSPI0 上 `0x9F` JEDEC 读回 / native spinand read-id 成功，不覆盖 qspi 数据读写、spinand 擦写或全部 T3 驱动功能。
- `createMiniNativeFixture` 仍是导出给测试的夹具生成器（不接 CLI、不标 simulated）；真实 T3 证据只能来自真板采集，人工/评审需确认 `simulated` 未出现且 boot/capture 来自真串口。
- 捕获是 boot 起点到命令完成后的整段 `live.log` 切片，可能包含启动期大量告警（例如 `hal_spienc_attach_bus` 反复告警），文件可达数 MB；t3.mjs 读取/哈希整文件，实测需注意内存与 Q 体积。若 `live.log` 在采集中轮转两次以上，`t3-capture.mjs` 会明确报错要求重新 arm + 重启。

## 10. 测试与集成

- `tests/driver-t3.test.ts`（**16 项**，`pnpm exec vitest run tests/driver-t3.test.ts` 全过）覆盖：完整独立变体通过（哈希/符号/归属/读回/证据指针/`chain_marker`/`evidence_contains`/`main_build`）；仅主镜像 boot 日志标记拒绝；record 与 validate 两阶段主镜像/主 ELF/主 map 复用拒绝；defconfig 非独立拒绝；产物/日志/defconfig 摘要篡改拒绝；`boot_version` 不符/主构建戳复用/ELF 未内嵌/启动标记缺失拒绝；主 boot 日志或捕获日志复用拒绝；无标记/标记在读回之后/捕获=boot log/跨驱动重复捕获拒绝；缺行/0/重复/字节数/行文本不符/缺捕获/缺摘要拒绝；ELF 缺 `__fsym_*` 或格式串拒绝；T3 覆盖与 `exclude`（子集变体、全部 exclude、skipped 恒不 PASS）；run_id/schema/失败记录不落盘；`simulated` 默认拒绝；串口 port/baud 不符、缺 `elf_sha256`、缺 build 证据拒绝；**同 run burn/serial 缺失/缺字段拒绝、`main_build` 陈旧拒绝、真实 serialhub 风格切片接受、DSH_CHAIN_ERR 拒绝**；T1/T2 不受影响。
- `tests/driver-batch.test.ts` closeout 端到端测试（2 项）在本轮 t3.mjs 加固后仍通过：其 fixture 含同 run burn（`boot_version='version-1'`、`boot_log`、`serial_port`）与 serial 证据、`main_build` 与 build 一致。
- 已联跑：`pnpm exec vitest run tests/driver-t3.test.ts tests/driver-batch.test.ts tests/review-verify-gates.test.ts tests/driver-coverage.test.ts tests/driver-policy.test.ts` → 5 文件 53 项全过（2026-12-24 15:12 本机；`review-verify-gates.test.ts` 8/8 与 verify-gates 的 closeout T3 契约对齐）。
- 构建级记录/校验：`docs/t3-producer/build-validation.json`（真实产物 + 模拟日志，`simulated:true`；离线 `allowSimulated` 下 qspi/spinand PASS、spi/spinor skipped；默认 closeout 拒绝 simulated）。
- 真板端到端（`--mini-native` + closeout）PENDING-HW，未执行。

## 11. 复现与证据索引

- 代码：`assets/driver-batch/t3.mjs`；测试：`tests/driver-t3.test.ts`；生产者样例：`docs/t3-producer/`
- 当前轮摘要/自检（构建后拷入仓库）：`docs/t3-producer/build-summary.json`、`docs/t3-producer/build-validation.json`
- 当前轮构建现场（WSL，隔离副本）：`/root/work/d21x-t3-r2`
  - 日志与汇总：`/root/work/d21x-t3-r2/logs/t3-mini-native/`
    （`build-variant.log`、`build-apply.log`、`build-summary.json`、`build-validation.json`、`main-before.sha256`、`main-after-check.txt`、`variant-id.txt`、`boot-version.txt`、`prepared-at.txt`）
  - 产物：`/root/work/d21x-t3-r2/code/luban-lite-d21x/luban/luban-lite/output/d21x_d211db-v3-nand_rt-thread_liteos_native_mini_native/images/`
  - 变体 defconfig：`.../target/configs/d21x_d211db-v3-nand_rt-thread_liteos_native_mini_native_defconfig`
  - 探针：`.../bsp/examples/dsh_t3_chain.c`、`dsh_t3_variant.h`
  - 暂存/manifest：`/root/work/d21x-t3-r2/artifacts/t3-mini-native/`
- 历史（上一轮 02:33Z，仅构建级、未烧录；已由当前轮取代）：`/root/work/d21x-t3`、旧 §6 记录（`git show` 可得）；历史产物不得当作本轮板端证据。
- 复现：

  ```bash
  bash docs/t3-producer/prepare-variant.sh /root/work/d21x-t3-r2
  bash docs/t3-producer/build-variant.sh /root/work/d21x-t3-r2
  node docs/t3-producer/stage-artifacts.mjs --root /root/work/d21x-t3-r2 --main-root /root/work/d21x-clean-test
  node docs/t3-producer/build-validation.mjs --root /root/work/d21x-t3-r2 --main-root /root/work/d21x-clean-test
  pnpm exec vitest run tests/driver-t3.test.ts
  ```
