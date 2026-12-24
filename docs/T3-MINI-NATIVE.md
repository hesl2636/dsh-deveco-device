# T3 mini-native 变体证据：`dsh.mini-native/v1` 记录、校验与真实构建配方

> 实现：`assets/driver-batch/t3.mjs` · 测试：`tests/driver-t3.test.ts` · 生产者样例：`docs/t3-producer/`
> 关联契约：`docs/D21X-38-CONTINUATION.md` §4.2、§8.6；`HANDOFF-D21X-38.md` P0 第 5 条
> 实测副本：`/root/work/d21x-t3`（由 `/root/work/d21x-clean-test` 复制；不改 clean-test、不改 autoloop、不烧录）

## 1. 结论与证据边界

**已实现/已验证（构建级 + 单测）**

| 项 | 结果 |
| --- | --- |
| `dsh.mini-native/v1` 独立变体记录与重校验 | `assets/driver-batch/t3.mjs` 导出 `recordVariant(ctx, plan, artifactDir)`、`validateMiniNative(ctx, plan, build, options)`（均同步；校验不抛异常，按驱动返回 `issues`） |
| 仅主镜像 boot 日志带 `DSH_CHAIN` 标记 | 拒绝；T3 不再从 `burn.boot_log` 取标记 |
| 主镜像/主 ELF/主 map/主 defconfig 复用 | 记录时抛错、校验时拒绝（哈希 + 路径双重比对） |
| 独立 defconfig / image / ELF / map 哈希 | 记录并逐项校验；变体 defconfig 必须含 `mini_native`、以 `_defconfig` 结尾且首行 `CONFIG_PRJ_DEFCONFIG_FILENAME` 指向自身 |
| 启动日志归属 | `boot_log` 须含同时带 `variant_id` 与 `boot_version` 的标记行、摘要一致、非主镜像 boot 日志（路径/内容） |
| 逐 T3 读回 | 每款唯一 `DSH_CHAIN <driver> mini-native <正整数>`，捕获日志须在标记行之后，摘要/字节数/行文本一致；缺行/0 字节/重复/旧会话标记/复用主日志均拒绝 |
| 串口 | `serial.port`/`baud` 必填并与本轮 `serial`/`burn` 证据一致 |
| ELF 读回入口 | 变体 ELF 须含 `boot_version`、`variant_id`、每款 `__fsym_dsh_t3_chain_<driver>` 与 `DSH_CHAIN <driver> mini-native ` 输出格式串 |
| 单测 | `tests/driver-t3.test.ts` 13 项通过（见 §8） |
| 真实 SDK 独立变体构建 | 在 `/root/work/d21x-t3` 用派生 `..._native_mini_native_defconfig` + 探针文件真实编译链接；变体 image/ELF/map 与主构建全部不同，主构建哈希前后一致（见 §6） |
| 构建级记录/校验 | 用真实变体产物 + **模拟**启动/捕获日志（`simulated: true`）跑通 `recordVariant`；`validateMiniNative(..., {exclude:['spi','spinor'], allowSimulated:true})` 返回 qspi/spinand PASS、spi/spinor SKIP；默认 closeout 拒绝 simulated 记录 |

**未验证 / PENDING-HW（不得据此宣称 T3 真板通过）**

- 变体镜像**未烧录**、**未启动**；`boot.log` 与各 `captures/*.log` 在本次构建级验证中是模拟文本，明确标 `simulated: true`。
- `dsh_t3_chain_qspi` 在 spinand/NFTL 文件系统已挂载时借用 qspi0 做 JEDEC ID 读回的运行时正确性（总线互斥、时序、缓存）未上板验证，可能需要调整。
- `spi`：旧 run 的 `driver-port` 记录目标板无 QSPI1-4 BUS_SPI 硬件（硬件缺失），本原型没有可用的 spi 读回命令。
- `spinor`：目标板是 SPI NAND（无 SPI NOR），且当前 SDK/副本没有 native spinor 驱动（旧 run 记录“需重写”）；既缺软件也缺硬件。
- 在真实 hm2b run 内通过 `main.mjs --mini-native` + `closeout` 走完整闭环（含真板启动日志、真实捕获、真板授权与 flash-gate）未执行。
- 构建期 `SConstruct` 的 Linux `TEMPFILE` 补丁只是本副本的构建 workaround（见 §5.3），是否回灌上游需 lead 决定；未改产品 defconfig 和主镜像。

## 2. 数据流与文件位置

```
artifactDir/                      # 生产者暂存（任意路径；manifest 内相对路径按 artifactDir 解析，找不到再按项目根解析）
  manifest.json                   # schema: dsh.mini-native-input/v1（输入清单，见 §3.2）
  boot.log / captures/<d>.log     # 真实启动日志、按驱动采集日志；或指向项目内路径
        │
        ▼  node "<run>/driver-batch/main.mjs" --mini-native <artifactDir>
logs/hm2b/<run_id>/driver-batch/mini-native/
  variant.json                    # schema: dsh.mini-native/v1（唯一权威记录，见 §3.1）
  boot.log                        # recordVariant 复制的 boot_log 副本（摘要写入 variant.json）
  captures/<driver>.log           # recordVariant 复制的逐款捕获副本
        │
        ▼  closeout（verify.mjs）
  validateMiniNative(ctx, plan, build, { exclude })   # 重新校验哈希/归属/符号/读回
  T3 非 excluded 行：verdict=PASS，status_basis='mini_native_boot_chain'，
      equivalence='N/A (mini-native boot chain)'，
      evidence=[..., variant.json, boot_log, captures/<driver>.log]
  T3 excluded 行（progress.rows[d].status==='blocked' 且 blocker 通过硬件分类）：
      verdict=SKIP / status_basis='env_limited_recorded'（保持 SKIP，不计 PASS）
```

- `t3.mjs` 只依赖 Node 内置模块，不 import `main.mjs`/`ledger.mjs`/`verify.mjs`。
- 资产安装：`src/drvport/driver-batch.ts` 现按目录动态枚举 `assets/driver-batch/*.mjs`（`t3.mjs` 自动安装）。
- `variant.json` 内路径：项目根内用**项目相对路径**（正斜杠）；项目根外（例如绝对路径引用的 SDK 产物）保留绝对路径。校验按同样规则解析，相对路径禁止 `..`。

## 3. 数据格式

### 3.1 `dsh.mini-native/v1` —— `variant.json`（`recordVariant` 实际写出）

```jsonc
{
  "schema": "dsh.mini-native/v1",
  "run_id": "R...",
  "variant": "mini-native",
  "variant_id": "mini-native-20261224T023332Z",   // ^mini-native-[A-Za-z0-9][A-Za-z0-9._-]*$
  "defconfig": "code/.../target/configs/d21x_..._mini_native_defconfig",
  "defconfig_name": "d21x_..._mini_native_defconfig",
  "defconfig_sha256": "<64hex>",
  "image": "code/.../output/d21x_..._mini_native/images/....img",
  "image_sha256": "<64hex>",
  "image_size": 32555520,
  "elf": "code/.../output/d21x_..._mini_native/images/d21x.elf",
  "elf_sha256": "<64hex>",
  "map": "code/.../output/d21x_..._mini_native/images/d21x.map",
  "map_sha256": "<64hex>",
  "boot_version": "Dec 24 2026 10:33:32",        // 非空单行、<=96 字符；须与主构建/主烧录戳不同
  "built_at": "2026-12-24T02:38:59Z",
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
  "main_build": { "image_sha256": "<主构建镜像 sha>", "elf_sha256": "<主构建 ELF sha>" },
  "recorded_at": "2026-12-24T02:44:00Z",
  "simulated": true                                // 仅当输入 manifest 显式 simulated:true 时出现；默认 closeout 拒绝
}
```

- `boot_version` 必须是**本变体构建**的唯一构建戳；记录/校验都会与 `.drvport/evidence/burn.json` 的
  `boot_version`（同 run）及 `build.boot_version`（若有）比较，相同即拒。实际配方用编译期生成并打印的
  `Dec 24 2026 10:33:32` 格式构建戳；`__DATE__/__TIME__` 也可。
- `variant_id` 是变体标记（建议 `mini-native-<UTC 构建戳>`），必须编进 ELF 并出现在 boot log 与每条捕获日志中。
- `drivers` 可为 T3 子集（如本次真实构建只有 `qspi`、`spinand`）。closeout 对未列入且未 `exclude` 的 T3 驱动
  （如 `spi`、`spinor`）会以“未覆盖 T3 驱动”拒绝；这些驱动只有在 closeout 中按硬件 blocker 归为 blocked/SKIP
  后才可 `exclude`。
- 额外字段（`defconfig_name`、`commands`、`image_size`、`main_build`、`recorded_at`）用于审计，校验器容忍缺失，
  但核心字段（schema/run_id/variant/variant_id/defconfig*/image*/elf*/map*/boot_version/built_at/drivers/
  boot_log*/serial/captures）必须齐全且一致。

### 3.2 `dsh.mini-native-input/v1` —— `artifactDir/manifest.json` 输入清单

`recordVariant(ctx, plan, artifactDir)` 读取 `artifactDir/manifest.json`（也接受 `mini-native.json`；
`artifactDir` 可直接是 manifest 文件）。路径按 `artifactDir` 相对解析，找不到再按项目根解析；绝对路径可用。

```jsonc
{
  "schema": "dsh.mini-native-input/v1",
  "variant_id": "mini-native-20261224T023332Z",
  "defconfig": "target/configs/..._mini_native_defconfig",   // 或绝对/项目相对路径
  "image": "images/....img", "elf": "images/d21x.elf", "map": "images/d21x.map",
  "boot_version": "Dec 24 2026 10:33:32",
  "built_at": "2026-12-24T02:38:59Z",                        // 可选；缺省 record 时刻
  "drivers": ["qspi", "spinand"],                            // 可选；缺省=计划内全部 T3
  "serial": { "port": "COM7", "baud": 115200 },              // 可选；缺省取 serial 证据
  "boot_log": "boot.log",
  "captures": {
    "qspi": { "log": "captures/qspi.log" },                  // 可选 bytes/line/sha256：若给出必须与日志一致
    "spinand": { "log": "captures/spinand.log" }
  },
  "simulated": true                                          // 仅离线构建验证；不得用于真实 T3 PASS
}
```

`recordVariant` 不信任 manifest 自报的哈希：它自己读文件算 sha256；manifest 中若带 `bytes`/`line`/`sha256`
则额外比对，不符即失败。**记录失败不会写出/覆盖 `variant.json`**（先校验、复制、最后临时文件 + rename 原子写）。

### 3.3 启动/捕获日志文本约定

启动标记（boot log 任意一行，且每条 capture 中必须出现在 `DSH_CHAIN` 行之前）：

```
DSH_MINI_NATIVE_BOOT <variant_id> <boot_version>
```

一行只要同时包含 `variant_id` 与 `boot_version` 即被认作标记（允许串口/ulog 前缀），但推荐上面的显式格式。
`captures/<driver>.log` 必须是**该变体启动会话**的采集（含标记行，再含读回行），不能是主镜像 boot 日志或变体
boot 日志本身；每个驱动的 capture 文件内容须互不相同（同一内容复制给多款会因重复被拒）。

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
      chain: 'DSH_CHAIN <driver> mini-native <n>',  // 模板
      command: 'dsh_t3_chain_<driver>',
      bytes?: number, readback_line?: string
    }
  },
  evidence: string[],                  // 全局：仅 ok 时填 [variant.json, boot_log, ...capture logs]
  skipped_all?: true                   // 全部 T3 被 exclude 时为 true（不要求 variant）
}
```

全局校验清单（逐项都会报 issue）：

1. `variant.json` 存在、可解析；`schema==='dsh.mini-native/v1'`、`run_id===ctx.id`、`variant==='mini-native'`、
   `variant_id` 合法、`boot_version` 合法单行、`built_at` 为 ISO 时间、`drivers` 非空/无重复/不含计划外驱动。
2. 本轮 `build` 证据（入参或 `.drvport/evidence/build.json` 同 run）存在且含 `sha256` 与 `elf_sha256`；
   缺失则无法证明镜像/ELF 独立 → 全部 T3 失败。
3. 产物存在且摘要匹配：`image`、`elf`、`map`、`defconfig` 各自 sha256（`image_size` 若记录也比对）。
4. 与主构建独立：镜像 sha ≠ `build.sha256`（及 `image_sha256`）且路径不同；ELF sha ≠ `build.elf_sha256`
   且路径不同；map sha ≠ `build.map_sha256`（若 build 记录）且路径不同；defconfig 内容 sha ≠ 主构建
   defconfig sha、文件名不同、文件名含 `mini_native`、首行指向自身。
5. `boot_version` ≠ 主镜像 `burn.boot_version`（同 run）及 `build.boot_version`；变体 ELF 字节中同时包含
   `boot_version` 与 `variant_id`。
6. ELF 针对 `variant.drivers` 每款包含 `__fsym_dsh_t3_chain_<driver>` 符号名与 `DSH_CHAIN <driver> mini-native `
   格式串（`MSH_CMD_EXPORT_ALIAS` 生成 `__fsym_<alias>`）。
7. `serial` 合法（端口白名单字符、baud 正整数）且与 `.drvport/evidence/serial.json`（同 run）的 port/baud、
   `burn.serial_port` 一致。
8. `boot_log` 存在、摘要匹配；含标记行；不是主镜像 `burn.boot_log`（同路径或同 sha）。
9. 每条 capture：存在、摘要匹配（`sha256` 或 `log_sha256` 至少一个且一致）、不是变体/主镜像 boot log、
   各 capture 内容互不相同、含标记行且在唯一读回行之前、读回行合法正整数且与记录 `bytes`/`line` 一致。
10. `variant.drivers` 必须覆盖所有未被 `exclude` 的 T3 计划驱动；`captures` 不得含未列入 `drivers` 的驱动。
11. `simulated === true` 且未显式传 `{allowSimulated:true}` → 全局 issue，不能用于真实 T3 PASS。

`options.exclude` 语义：

- 只应由 closeout 传入**已通过硬件 blocker 分类且有证据**的 T3 驱动（`progress.rows[d].status==='blocked'`，
  verify.closeout 当前即如此计算）。
- excluded 驱动返回 `{passed:false, skipped:true}`，**永不计 PASS**；`ok` 忽略它们。
- 全部 T3 被 exclude 时返回 `ok:true, skipped_all:true`，不要求存在 variant。
- 未被 exclude 但 `variant.drivers` 未覆盖的 T3（如只建了 qspi/spinand 变体）仍失败。

## 5. 独立变体构建配方（真实 SDK，已在本副本验证）

> 只在隔离副本执行；不改 `/root/work/d21x-clean-test`、不改 `/root/work/d21x-autoloop`、不烧录。
> 可直接使用 `docs/t3-producer/` 的 `prepare-variant.sh`、`build-variant.sh`、`dsh_t3_chain.c`、`dsh_t3_variant.h.in`。

### 5.1 派生 defconfig（产品 defconfig 零修改）

```bash
cd /root/work/d21x-t3/code/luban-lite-d21x/luban/luban-lite
python3 /root/work/d21x-t3/skills/d21x-image-build/scripts/mk-variant.py \
  --base d21x_d211db-v3-nand_rt-thread_liteos_native_defconfig --suffix mini_native
# 产物：target/configs/d21x_d211db-v3-nand_rt-thread_liteos_native_mini_native_defconfig
```

- 第一行必须是 `CONFIG_PRJ_DEFCONFIG_FILENAME="d21x_d211db-v3-nand_rt-thread_liteos_native_mini_native_defconfig"`；
- 名称含 `mini_native` 且以 `_defconfig` 结尾；与主 defconfig 哈希/文件名不同；
- 本原型从已验证可启动的 native defconfig 派生（非裁剪版），以保证构建级验证的可信度；进一步裁剪
  属于 PENDING-HW 可选项。产物目录自动变为 `output/d21x_d211db-v3-nand_rt-thread_liteos_native_mini_native/`。

### 5.2 探针文件（`bsp/examples/`）

- `dsh_t3_variant.h`（由 `dsh_t3_variant.h.in` 生成）：`DSH_T3_VARIANT_ID`、`DSH_T3_BOOT_VERSION` 宏。
- `dsh_t3_chain.c`（见 `docs/t3-producer/dsh_t3_chain.c`）：
  - `INIT_APP_EXPORT(dsh_t3_chain_boot)` 打印 `DSH_MINI_NATIVE_BOOT <variant_id> <boot_version>`；
  - `dsh_t3_chain_qspi`：先确保 `aic_spinand_native_read_id(0, ...)` 已把 qspi0 作为 `spinand0` 挂接，
    再经 `aic_qspi_native_take_bus` + `aic_qspi_native_transfer_message` 发 `0x9F` 读 JEDEC ID（4 字节），
    成功才打印 `DSH_CHAIN qspi mini-native 4`；
  - `dsh_t3_chain_spinand`：`aic_spinand_native_read_id(0, &id)` 成功且非 0 才打印
    `DSH_CHAIN spinand mini-native 4`；
  - `MSH_CMD_EXPORT_ALIAS(dsh_t3_chain_qspi, dsh_t3_chain_qspi, ...)` 等 → ELF 出现
    `__fsym_dsh_t3_chain_qspi` / `__fsym_dsh_t3_chain_spinand`；
  - 失败打印 `DSH_CHAIN_ERR ...`，**不打印** `DSH_CHAIN` 行。
- 该文件在 `bsp/examples/SConscript` 的 `Glob('*.c')` 内自动编入；变体独有（主镜像的 `output/..._native/`
  不重新链接，所以主构建产物不受影响）。

### 5.3 构建命令与 E2BIG 处理

```bash
ROOT=/root/work/d21x-t3
SDK=$ROOT/code/luban-lite-d21x/luban/luban-lite
cd "$SDK"
export PATH="$SDK/toolchain/bin:$PATH"
export PYTHONPATH="$SDK/tools/env/tools/Python27/Lib/site-packages/scons"
python3 -c 'import SCons.Script; SCons.Script.main()' \
  --apply-def=d21x_d211db-v3-nand_rt-thread_liteos_native_mini_native_defconfig
python3 -c 'import SCons.Script; SCons.Script.main()' -j16
```

**必须的构建 workaround**：D21x 整机链接对象参数超过 128 KiB；SCons 3.1.2 在 Linux 分支把 `LINKCOM`
作为单个 `sh -c` 字符串执行，直接报 `sh: Argument list too long`（E2BIG）。上游 `SConstruct` 只在
`win32` 分支用 `TEMPFILE`。本副本把 Linux 分支也改成 `TEMPFILE`（`git diff SConstruct`，备份在
`logs/t3-mini-native/SConstruct.orig`）：

```python
# SConstruct: 约 97-101 行；两分支统一为
env['LINKCOM'] = "${TEMPFILE('$LINK -o $TARGET $LINKFLAGS $__RPATH $SOURCES $_LIBDIRFLAGS -Wl,--whole-archive -Wl,--start-group $_LIBFLAGS -Wl,--end-group -Wl,--no-whole-archive','$LINKCOMSTR')}"
```

- 只改构建命令行传递方式，不改编译选项/源码语义；构建日志：`logs/t3-mini-native/build-variant3.log`；
- 首次尝试（未打补丁）在链接阶段失败：`logs/t3-mini-native/build-variant.log`，exit 2，`sh: Argument list too long`；
- 验证主构建未被替换：`sha256sum -c logs/t3-mini-native/main-before.sha256` → 5 项全 OK
  （主 image/ELF/map、产品 defconfig、主 output `.config`）。`--apply-def` 更新的是 SDK 根 `.config`；
  变体 output 目录不生成 `.config` 副本（与主 output 的旧 `.config` 无关）。

### 5.4 构建后自检（记录前）

```bash
V=$SDK/output/d21x_d211db-v3-nand_rt-thread_liteos_native_mini_native/images
toolchain/bin/riscv64-unknown-elf-nm "$V/d21x.elf" | grep -E '__fsym_dsh_t3_chain_(qspi|spinand)(_name)?$'
grep -aoc 'DSH_MINI_NATIVE_BOOT' "$V/d21x.elf"
grep -aoc "$(cat $ROOT/logs/t3-mini-native/variant-id.txt)" "$V/d21x.elf"
grep -aoc "$(cat $ROOT/logs/t3-mini-native/boot-version.txt)" "$V/d21x.elf"
```

## 6. 本次真实构建结果（2026-12-24，`/root/work/d21x-t3`）

- 变体：`variant_id=mini-native-20261224T023332Z`，`boot_version=Dec 24 2026 10:33:32`，`built_at=2026-12-24T02:38:59Z`
- 构建：`build-variant3.log` exit 0（`Luban-Lite is built successfully` / `scons: done building targets.`），
  02:38:44Z–02:39:04Z（增量重链；首次全量编译 02:33:44Z–02:34:46Z 后卡在 E2BIG 链接）。
- 证据汇总：`/root/work/d21x-t3/logs/t3-mini-native/build-summary.json`；主构建哈希核对：`main-after-check.txt`。

| 产物 | 主构建 sha256 | 变体 sha256 |
| --- | --- | --- |
| image `.img` | `627b4a00369fa8932194be9e28f974891434a3ea8ee90da036ba2ad6a9cd21a0` | `3573641d2e7ee2ba1075af0fdce59a03f0944c3e9a154b25e34d53575199479a` |
| `d21x.elf` | `0b7a6fda6cc569ffbdc0c41b5fd6aefb4a773ab4cb0b2dc9c398dc43695f6b05` | `0ada8e7919e7a6016f38960f065f9ef569a7e557906a7b10e1c51717998283b5` |
| `d21x.map` | `16651814b4e87f0e4722a84fad71c1d5afbefcae4042e88a5c457c77c9336505` | `cbbd8252250508ca2b0796a8e389bf8ff81f77119c8f13577d9cee2de95e95c4` |
| defconfig | `ddbac29197e02eb8afc226a76b51bcec3f871f476479d920f10d8ace521252b5` | `537c81ed5d659815388e08e5b182e41e51dea5c234c09020a3a255897db5d8ca` |

- 变体 ELF 符号（`nm`）：`__fsym_dsh_t3_chain_qspi`、`__fsym_dsh_t3_chain_qspi_name`/`_desc`、
  `__fsym_dsh_t3_chain_spinand`、`__fsym_dsh_t3_chain_spinand_name`/`_desc`；ELF 字节含 `variant_id`、
  `boot_version`、`DSH_MINI_NATIVE_BOOT`、`DSH_CHAIN qspi mini-native `、`DSH_CHAIN spinand mini-native `。
- 主构建保护：构建前后 `sha256sum -c main-before.sha256` 5 项全部 `OK`（未烧录、未改主产物）。
- **构建级记录/校验（模拟日志）**：`/root/work/d21x-t3/tmp/t3-build-validation/`（独立沙箱 run
  `RT3-BUILD-VALIDATION`；manifest `simulated:true`，把真实变体产物与模拟 boot/capture 日志交给
  `recordVariant`）：
  - `recordVariant` 成功写出 `tmp/t3-build-validation/logs/hm2b/RT3-BUILD-VALIDATION/driver-batch/mini-native/variant.json`
    （drivers `['qspi','spinand']`；image/ELF/map/defconfig 哈希与上表一致）；
  - `validateMiniNative(..., {exclude:['spi','spinor'], allowSimulated:true})` → `ok:true`，
    qspi/spinand `passed:true`，spi/spinor `skipped:true`；
  - 不 exclude 时严格校验因 spi/spinor 未被变体覆盖而 `ok:false`；
  - 默认 closeout 不带 `allowSimulated` → 拒绝（“变体记录标注为 simulated…”）。汇总：
    `logs/t3-mini-native/build-validation.json`。

## 7. 真板烧录、启动与采集流程（PENDING-HW，须用户授权 + flash-gate）

> 当前**未执行**。仅在用户明确授权烧录且完成 flash-gate 后，由新 hm2b run 的真板步骤执行。

1. **归档 + 预检**：把变体 `.img`
   `output/d21x_d211db-v3-nand_rt-thread_liteos_native_mini_native/images/d21x_d211db_v3_nand_page_2k_block_128k_v1.0.0.img`
   （sha `3573641d…`）按既有流程归档并跑 `upgcmd -i` 预检；确认 platform/product/media 正确、sha 一致。
2. **烧录变体**：通过授权烧录通道烧到目标板（记录 burn 日志、镜像 sha、启动戳/时间）。**不得**把变体镜像
   当作主构建镜像提交 build/burn 证据；run 的主 `build.sha256` 仍是主镜像 `627b4a00…`。
3. **启动日志**：复位板子，COM7 115200 采集完整启动日志到 `artifactDir/boot.log`。必须包含
   `DSH_MINI_NATIVE_BOOT <variant_id> <boot_version>`（或同一行含两者）且能到达 shell 提示符/`version` 输出匹配
   `boot_version`；同时确认启动链无回退、文件系统可挂载。
4. **逐款读回**：在同一变体会话依次发送 `dsh_t3_chain_qspi`、`dsh_t3_chain_spinand`，每次采集保存为
   `artifactDir/captures/<driver>.log`（含该会话的启动标记行，再含唯一的
   `DSH_CHAIN <driver> mini-native <n>`）。`n` 必须为实测正整数（当前探针为 4）；失败/`DSH_CHAIN_ERR` 不记读回。
   - `spi`/`spinor` 在本板若仍为硬件/软件受限，由 closeout 的硬件 blocker 归为 SKIP 并 `exclude`；不得伪造读回。
5. **写 manifest + 记录**：在活动 run 的 `build`/`cases`/`closeout` 步骤内执行：

   ```bash
   Q="logs/hm2b/<run_id>/driver-batch"
   node "$Q/main.mjs" --mini-native <artifactDir>
   # 成功：已记录独立 mini-native 变体 logs/hm2b/<run_id>/driver-batch/mini-native/variant.json（…）
   ```

   manifest 使用 §3.2；`image`/`elf`/`map`/`defconfig` 指向真实变体产物（可绝对或项目相对），
   `boot_log`/`captures` 指向真实采集。**不要**写 `simulated:true`。
6. **closeout**：`verify.mjs` 对 T3 行调用 `validateMiniNative(ctx, plan, facts('build', id), {exclude})`；
   通过后 T3 行写 `verdict=PASS`、`status_basis='mini_native_boot_chain'`，evidence 含
   `variant.json`、`boot.log`、`captures/<driver>.log`。`submission.ts` 的 T3 防伪还会复核变体记录指针。
7. 若任一项缺失/不符：closeout 失败并列出 issue；不得为过门而改小证据、复制主镜像哈希或手写读回。

## 8. 测试与集成

- `tests/driver-t3.test.ts`（13 项，`pnpm exec vitest run tests/driver-t3.test.ts` 全过）：
  完整独立变体通过（哈希/符号/归属/读回/证据指针）；仅主镜像 boot 日志标记拒绝；record 与 validate
  两个阶段的主镜像/主 ELF/主 map 复用拒绝；defconfig 非独立拒绝；产物/日志/defconfig 摘要篡改拒绝；
  `boot_version` 不符/主构建戳复用/ELF 未内嵌/启动标记缺失拒绝；主 boot 日志或捕获日志复用拒绝；
  捕获无标记/标记在读回之后/捕获=变体 boot log/跨驱动重复捕获拒绝；缺行/0 字节/重复行/字节数不符/
  行文本不符/缺驱动捕获/缺捕获摘要拒绝；ELF 缺 `__fsym_*` 或格式串拒绝；T3 覆盖与 `exclude`
  （子集变体、全部 exclude、skipped 恒不 PASS）；run_id/schema/失败记录不落盘；`simulated` 默认拒绝；
  串口 port/baud 不符、缺 `elf_sha256`、缺 build 证据拒绝；T1/T2 不受影响。
- `tests/driver-batch.test.ts` closeout 段已改为用 `createMiniNativeFixture({root,id,dir},{bootVersion})`
  生成**测试夹具**（4 款 T3、独立 defconfig/image/ELF/map、标记+读回），并把 mock `build` 补上
  `elf/elf_sha256/map/map_sha256/defconfig/defconfig_sha256`；主镜像 boot 日志中的旧 `DSH_CHAIN` 标记不再用于 T3。
- `createMiniNativeFixture(ctx, options)` 是**仅测试/离线演示**的夹具生成器（放在 `t3.mjs` 导出，不接 CLI）：
  需已有本轮 build 证据（含 `sha256`+`elf_sha256`）；写入 `ctx.dir/mini-native/fixture/` 并调用 `recordVariant`；
  不设置 `simulated`，只用于测试。真实 T3 证据必须来自真板采集。
- 集成接线（其他 owner 已落地）：`main.mjs --mini-native <artifactDir>` 调 `recordVariant`；
  `verify.closeout` 对 T3 调 `validateMiniNative` 并按驱动记 PASS/evidence；`src/drvport/driver-batch.ts`
  动态枚举安装 `assets/driver-batch/*.mjs`（含 `t3.mjs`）。
- 已联跑：`pnpm exec vitest run tests/driver-t3.test.ts tests/driver-batch.test.ts tests/driver-coverage.test.ts tests/driver-policy.test.ts`
  → 4 文件 41 项全过（本机 2026-12-24）。

## 9. 剩余 PENDING-HW / 风险

| 项 | 状态 | 说明 |
| --- | --- | --- |
| 变体真实烧录/启动 | PENDING-HW | 未烧录、未启动；本次 boot/capture 为 `simulated:true` 的构建级验证 |
| qspi0 JEDEC 读回运行时正确性 | PENDING-HW | 挂载文件系统后借 qspi0 读 ID 可能与 spinand/NFTL 争用；需真板确认，必要时在 spinand 锁内或改读安全寄存器 |
| `spi` T3 | 硬件受限（旧证据） | 目标板无 QSPI1-4 BUS_SPI；无读回命令；应走硬件 blocker → SKIP/exclude，不得 PASS |
| `spinor` T3 | 软件+硬件受限 | 无 native spinor 驱动（需重写），板为 NAND 无 SPI NOR；不得 PASS |
| 真实 run 端到端 closeout | PENDING-HW | 需新 run 授权烧录 + 真板采集 + `--mini-native` + closeout 实测 |
| SConstruct Linux TEMPFILE | 待 lead/上游决定 | 仅本副本构建 workaround；不改它则新机器上可能 E2BIG；日志与 diff 已留 |
| `dsh_t3_chain_*` 读回字节数 | 原型 | 现为 ID 读回 4 字节（>0 且真实）；若验收要求更大读回，可扩展为分页读（需真板验证） |
| 变体裁剪 | 可选 | 本次从 native defconfig 派生（保证可启动）；真正“最小”裁剪未做，属 PENDING-HW |

## 10. 复现与证据索引

- 代码：`assets/driver-batch/t3.mjs`；测试：`tests/driver-t3.test.ts`；夹具/生产者样例：`docs/t3-producer/`
- 证据副本（已拷入仓库）：`docs/t3-producer/build-summary.json`（构建/哈希/符号/未变核对）、
  `docs/t3-producer/build-validation.json`（构建级沙箱 record + validate 结果，`simulated:true`）
- 构建现场（WSL，隔离副本）：`/root/work/d21x-t3`
  - 日志与汇总：`/root/work/d21x-t3/logs/t3-mini-native/`
    （`build-variant3.log`、`build-summary.json`、`build-validation.json`、`main-before.sha256`、`main-after-check.txt`、
    `variant-id.txt`、`boot-version.txt`、`SConstruct.orig`）
  - 变体产物：`code/luban-lite-d21x/luban/luban-lite/output/d21x_d211db-v3-nand_rt-thread_liteos_native_mini_native/images/`
  - 变体 defconfig：`code/luban-lite-d21x/luban/luban-lite/target/configs/d21x_d211db-v3-nand_rt-thread_liteos_native_mini_native_defconfig`
  - 探针：`code/luban-lite-d21x/luban/luban-lite/bsp/examples/dsh_t3_chain.c`、`dsh_t3_variant.h`
  - 构建级沙箱记录：`tmp/t3-build-validation/logs/hm2b/RT3-BUILD-VALIDATION/driver-batch/mini-native/variant.json`
- 复现命令（详见 §5 与 `docs/t3-producer/README.md`）：

  ```bash
  bash docs/t3-producer/prepare-variant.sh /root/work/d21x-t3
  # 应用 §5.3 的 SConstruct TEMPFILE 补丁后：
  bash docs/t3-producer/build-variant.sh /root/work/d21x-t3
  pnpm exec vitest run tests/driver-t3.test.ts
  ```
