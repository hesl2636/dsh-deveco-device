# D21x 38 款驱动真实状态审计（task-5）

> 审计对象：`/root/work/d21x-clean-test`（原项目，**只读**）与 `/root/work/d21x-autoloop`（隔离副本，用于合成 run 与实测）。
> 审计时间：2026-12-24（UTC+8）。
> 证据产物：`docs/audit/`（`driver-state.tsv`、`driver-state.json`、`driver-state-table.md`、`blocked-drivers.suggested.json`、`classifier-demo.txt`、`executor-run/`）。
> 约束：未烧录、未向 COM7 旧固件发送任何命令、未修改 `/root/work/d21x-clean-test`；`/root/work/d21x-autoloop` 仅做合成 run、rebuild 验证与两处无害注释追加（见 §8.1）。
> 事实与推断分开标注：`【事实】`=有文件/命令/输出可回查；`【推断】`=基于事实的判断或尚未复现的说明。

---

## 1. 结论摘要

1. **真实 38 款不是「38 款同构、只跑了 10 款」。** 盘点 38 款（C0 8 / C1 10 / C2 14 / C3 6；T1 17 / T2 17 / T3 4）目前只有 **29 个 native `.c`、36 个 `test_*_native.c`、36 个 native 头**；最终 ELF 只链接了 **31/38** 个驱动目标文件（缺 `cap`、`dvp`、`mac`、`rtp`、`spienc`、`dce`、`spinor`）。`build.purity_objects` 的 35 条里有 **4 条对象实际不在最终 map 中**（`drv_cap_native.o`、`drv_dvp_native.o`、`drv_mac_native.o`、`drv_spienc.o`）。
2. **旧 run 的 10/38 是调度与证据模型断链，不是硬件上限。** `logs/verification/plan.json` 的 driver 层只有 4 个 `kind=static` 的批量项（外加 K-H02），`specialized`/`xts_level1` 为空；`logs/ab-plan/` 为空；现场自建的 `tmp/cases-ab-manifest.json` 只有 10 对、`tmp/check-ab.mjs` 只有 10 个 driver 键，三个文件都不在插件/能力包里。`diagnose` 明确写 `insufficient`，`closeout.final=false`，28 款 `SKIP` 的理由统一是 `batch incomplete: only 10 A/B scenarios were executed`——不是「板上不可测」。
3. **旧镜像本身也不具备 38 对可执行命令。** 最终 ELF 的 `__fsym_*` 真正同名前缀两条都有的只有 **10 款**（`can/cir/gpai/gpio/hrtimer/psadc/qep/rtc/tsen/wdt`）；有 native test 命令的 31 款；`cap/dvp/mac/rtp/spienc` 的 test 源码存在但命令不在 ELF；**`ab_<driver>_a/b` 符号 0 个**。旧 run 实际 10 对里只有 `psadc`、`tsen`、`can` 用的是同名对，其余 7 对是别名（`test_dma_memcpy`、`test_alarm`、`efuse`、`epwm_status`、`pwm_status`、`nid`、`i2c scan`）。
4. **最重的真实缺陷是「看起来有、其实没接通」：**
   - `integrate` 的 38 条 registry/init 是 `logs/integrate/init_probe.c` 生成的静态 fixture（38 个返回 0 的假 `__rt_init_aic_*`），`README.txt` 自认「未链入上次构建」，不是板上输出。
   - H-06 的 `aic_native_dev_register` 与 `aic_native_initcall_run` **被链接器 GC**（map 里地址 `0x0000000000000000`），ELF 只剩 `aic_native_dev_find`/`aic_native_dev_ioctl`；没有任何驱动调用 `AIC_NATIVE_DEVICE_INIT`，`__rt_init_aic_*_native_init` 在 ELF 中为 0。
   - `aic_consumer_compat.h` 用 **40 条宏**把 native 消费名转发回 `rt_*`（`aic_native_dev_find → rt_device_find`、`aic_native_dev_ioctl → rt_device_control` 等），87 个消费文件 include 它（`consume.json` 自己写明「adapter boundary, not an independent native implementation」）。
   - `rtp` 因 `# CONFIG_AIC_USING_RTP is not set` 被整条裁掉（对象是 13:56 的旧物，map/nm/test 命令都没有）；`build.json` note 说开它会挂 `openharmony-adaptor/.../touch_input.cpp`【推断/仅 notes 记录，未重跑对照】。
   - `consume` 的「冲突守卫」把 `CONFIG_AIC_USING_CAP0 / DVP / GMAC0 / GPAI0 / SPIENC_QSPI0` 关掉，导致 `cap`（T1 需 A/B）、`dvp`、`mac`、`spienc` 的 native 驱动与 test 对象从最终 ELF 消失或没有注册命令；`build.json` 的 purity/ab_coexist 没有完全随最终镜像刷新。
   - `display` 只做了 DE core/UI 的部分 native（1203 行，含 `video layer enable ... ENOSYS`），`drv_fb / drv_fb_helper / drv_de_core / drv_de_ui_layer / drv_de_vi_layer / drv_lvds / panel_com / panel_simple` 仍以原版 `rt_*` 对象链接；T1 没有 `test_display` 原侧命令。
   - `integrate`/`build` 的 `ab_coexist` 证据是**过期**的：它引用的 `logs/build-elf-strings.txt` 是 15:30 的（最终 ELF 21:16:58、`build-elf-nm.txt` 21:17），报告头写的还是另一个 run `R20261222T035139Z-55dc68`；其 `13 对` 中的 `test_cap/test_dvp/test_mtop` 在最终 ELF 中不存在（`test-mtop` 目录只有 `test_mtop_native.c`）。
5. **硬件 vs 软件（建议的最终分类，见 §6 与 `docs/audit/blocked-drivers.suggested.json`）：**
   - `dce`：`unsupported_in_sdk`（D21x 无 DCE；`AIC_DCE_DRV` 只存在于 `sys/d12x/Kconfig.chip:484`，d21x 无 DCE Kconfig/时钟/复位；`drv_dce.c` 只是 8 行占位，CE 的 DCE 分支是 `#ifdef AIC_DCE_DRV` 死代码）。
   - `spinor`：`board_variant`（本板 NAND-only：QSPI0=SPINAND、QSPI1-4 未选、SFUD/FAL/MTD_NOR 未开；d211 各 defconfig 只选 SPINAND；D21x 的 NOR 板型只有 `d215-demo88-nor` / `demo100-nor`；native 源缺失是次要）。
   - `spi`：`board_variant`/硬件（仅 QSPI0 接 SPINAND，QSPI1-4 与 `AIC_QSPI?_BUS_SPI` 未启用，无 SPI 总线外设）。
   - `qspi`、`spinand`：硬件在位，**不是 blocker**；T3 缺独立 mini-native 变体与启动链读回，`PENDING-HW`。
   - `display`：软件未完成（residual），必须留队重写，不能算硬件限制；`rtp`、`cap/dvp/mac/spienc` 的断链都是软件/配置缺陷。
   - 旧 `blocked_drivers` 过分类器实测：只有 `spi` 被判硬件；`dce`/`spinor`/`display` 因旧 reason 含「占位/需重写/residual/部分」被判 `software_gap`（安全默认）。新 run 必须用新 `kind` + 去掉软件词 + 真实 evidence 文件（见 §6.2）。
6. **T3 mini-native：目前不存在。** SDK/pack 只有 `d21x_d211db-v3-nand_rt-thread_liteos_native_defconfig`，无 `_mini_native` defconfig、无 chain 探针、无独立输出目录/镜像；`logs/verification/plan.json` 的 T3 证据要求 `DSH_CHAIN <driver> mini-native <正字节数>` 与独立变体构建记录。本轮只做了构建级证据校验准备（由 T3 团队在独立副本 `/root/work/d21x-t3` 做），**无烧录授权则启动链不能验证，不能宣称 T3 通过**。
7. **执行器 v2 在真实 autoloop 副本上已实跑通过（未烧录/未发串口）：** `--review`（只读，除 ledger）16 verified / 22 needs_author；`--auto` 自动尝试编译 `dce`/`spinor` 并如实记 `compile_failed`（SCons `Do not know how to make File target`），随后 `dce`/`spinor` 达 3 次后 deferred、队列轮转；内容修改 `aic_drv_gpio_native.h` 后 `--compile` 在 4.69s 内自动 `CC drv_gpio_native.c` + `CC test_gpio_native.c` 并恢复 16/38 verified、ledger 记录 compile_log。此外发现 3 个副本可移植性问题（`native-inventory.json` 绝对 `drv_dir`、`tmp/bin/scons` 仍指向 clean-test、旧版本已写入的 `aic_drv_dsh_ab_native.h` 冲突）与 2 个执行器待改进点（mtime vs SCons 内容判定；driver-port `verified` 不等于 build 链接通过）。
8. **hm2b 0.3.0 恢复：没有 reopen/rollback 命令。** `submit` 只接受当前 active 步骤；gate 拒绝时步骤仍 active/running、`retry_count++`，修证据后直接重跑 `hm2b submit` 即可，**不需要**也不应改 `.hm2b` 状态；`resume --retry` 只用于 paused 且当前步骤 failed（非阻塞 added step 或 shell 失败）；已 completed 的步骤不能重开，需新 run（`hm2b run --reuse-baseline` 只复用 driver-port 之前的步骤，不含 cases）；`hm2b next`/`status`/`check`（`--step` 只读预判）是受支持的查询/预判入口；`diagnose` 是工作流步骤不是命令（gate `gate-diagnose.mjs`）。

---

## 2. 数据来源与复现

原项目证据（全部位于 `/root/work/d21x-clean-test`，只读）：

| 证据 | 关键内容 |
| --- | --- |
| `.drvport/native-inventory.json` | 38 款，`summary.by_verify={T1:17,T2:17,T3:4}`、`by_class={C0:8,C1:10,C2:14,C3:6}`、`test_present:31` |
| `.drvport/native-rewrite-plans.json` | 38 条改写计划（`outputs`/`entries`/`pending`/`refs`） |
| `.drvport/evidence/driver-port.json` | `batch=union`；`purity` 36 条、`hal_seq` 29 条、`blocked_drivers` 4 条、`native_files` 102 条、`static_check` 0 error/13 warning |
| `.drvport/evidence/build.json` | `purity_objects` 35 条；`ab_coexist.pass=false`、`commands` 26 条；`image_sha256=627b4a00…`、`elf_sha256=0b7a6fda…` |
| `.drvport/evidence/{integrate,consume}.json` | registry/init fixture、compat header、重建说明、`config_edges_disabled` |
| `.drvport/evidence/{burn,serial,cases,green-compare,diagnose,closeout}.json` | 10 对板测、L1 PASS、L2/L3 N/A、insufficient、final=false |
| `.drvport/native-final-state.json` | 38 行；`board_ab_pass` 10、`env_limited_recorded` 28 |
| `logs/build-elf-nm.txt` / `logs/build-elf-strings.txt` | 21:17 最终 nm / 15:30 旧 strings（不一致，见 §5.10） |
| SDK `output/d21x_d211db-v3-nand_rt-thread_liteos_native/` | 最终 `d21x.elf`、`d21x.map`、`.config`、驱动与 examples `.o` |
| `logs/integrate/` | README、registry.txt、init_table.txt、init_probe.c（fixture） |
| `logs/purity/*`、`logs/halseq/*`、`logs/scan/*`、`logs/ab-final/*` | 逐款原始证据 |

复现命令（Windows PowerShell → WSL；脚本均以 LF 写在 `C:\Users\wuheng\AppData\Local\Temp\d21x-work\` 用 bash 执行）：

```powershell
wsl.exe -d Ubuntu-24.04 -u root -- python3 /mnt/c/Users/wuheng/AppData/Local/Temp/d21x-work/extract.py
wsl.exe -d Ubuntu-24.04 -u root -- python3 /mnt/c/Users/wuheng/AppData/Local/Temp/d21x-work/gen_tsv.py
```

> 说明：`extract.py`/`gen_tsv.py` 只是读取证据与最终 ELF/map/nm 后生成 `docs/audit/driver-state.{tsv,json}`；执行器实测的命令与产物见 §8 与 `docs/audit/executor-run/`。

---

## 3. 逐款真实状态（38 款）

### 3.1 分波次量化

| 波次 | 款数 | native `.c` | test `.c` | 最终链接 | driver-port 纯度 | HAL | build 纯度 | ELF 同名前缀对 | ELF 有 native test 命令 | 旧 run 实际 AB | v2 driver-port verified |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| C0 | 8 | 0（7 款收编原厂 `.c`） | 7 | 6 | 7 | 0 | 7 | 0 | 6 | 2 | 4 |
| C1 | 10 | 9 | 9 | 6 | 9 | 9 | 9 | 6 | 6 | 3 | 5 |
| C2 | 14 | 14 | 14 | 13 | 14 | 14 | 13 | 4 | 13 | 4 | 6 |
| C3 | 6 | 6 | 6 | 6 | 6 | 6 | 6 | 0 | 6 | 1 | 1 |
| **合计** | **38** | **29** | **36** | **31** | **36** | **29** | **35** | **10** | **31** | **10** | **16** |

- `native .c` 缺 9 款：C0 的 7 款（`adcim/dma/efuse/spienc/syscfg/ve/wri` 以原厂 `.c` + native 头 + `test_*_native.c` 收编，**没有** `drv_<x>_native.c`）、`dce`、`spinor`。
- `test .c` 缺 2 款：`dce`、`spinor`（其余 36 款均有 `bsp/examples/test-<x>/test_<x>_native.c`）。
- 最终链接缺 7 款：`cap`、`dvp`、`mac`、`rtp`、`spienc`、`dce`、`spinor`（前 4 个 native `.c` 在但 map 中无有效段；`spienc` 是 C0 原厂对象未链接；`dce`/`spinor` 无对象）。`test_mac_native.o` 虽被 LOAD，但 `.text` 长度 0（源文件被 `#if defined(AIC_GMAC_DRV) && defined(RT_USING_LWIP)` 包住，`AIC_GMAC_DRV` 未定义→空对象）。
- `test_*_native.c` 存在但**最终 ELF 无对应命令**的 5 款：`cap`、`dvp`、`mac`、`rtp`、`spienc`。
- `ab_<driver>_a/b`（新 `DSH_AB_EXPORT` 约定）在最终 ELF 中 **0 个**；v2 实测所有 T1 及 `display` 均为 `missing_callbacks, registration`。
- 旧终态：10 款 `PASS`（`dma, efuse, psadc, rtc, tsen, can, epwm, i2c, pwm, spinand`），28 款 `SKIP`（reason 均为 `batch incomplete…`，`status_basis=env_limited_recorded`）；`closeout.final=false`。

### 3.2 38 款总表

列说明：`native.c`：`Y`=有 `drv_<x>_native.c`；`C0收编`=无 native `.c`，用原厂 `.c` + native 头/test；`-`=无。`最终链接`：最终 `d21x.map` 中该驱动目录有非零地址段。`dp纯度/HAL`：driver-port 的 purity 条数 / hal_seq 模式（`-` 无）。`ELF命令`：`同名前缀对`=`test_<x>` 与 `test_<x>_native` 两条 FinSH 命令都在；`仅native`=只有 `test_<x>_native`（或别名）；`无`=没有该驱动 native test 命令。`旧AB`：旧 run 实际跑过的配对数。`v2执行器`：`d21x-autoloop` 合成 run 的最终 driver-port ledger 状态（`verified` / `needs_author` / `deferred`；括号内为 failure codes：`cb`=missing_callbacks、`reg`=registration、`chain`=missing_chain、`cm`=compile_missing、`mf`=missing_files）。**driver-port 的 `verified` 只表示源码/对象/纯度/HAL 通过，不等于 build 链接通过**（如 `rtp`、`mac` 在 driver-port 为 verified，但最终 map 中未链接；见 §5）。

<!-- 下表由 docs/audit/driver-state-table.md 同步；如字段冲突以 driver-state.tsv 为准 -->

| 驱动 | 波次 | 层 | native.c | test.c | 最终链接 | dp纯度/HAL | build纯度 | ELF命令 | 旧AB | 旧终态 | v2执行器 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| adcim | C0 | T2 | C0收编 | Y | Y | 1/- | 1 | 仅native | 0 | SKIP | verified |
| dce | C0 | T2 | - | - | **-** | 0/- | 0 | 无 | 0 | SKIP | deferred(cm,mf) |
| dma | C0 | T1 | C0收编 | Y | Y | 1/- | 1 | 仅native | 1 | PASS | needs_author(cb,reg) |
| efuse | C0 | T2 | C0收编 | Y | Y | 1/- | 1 | 仅native | 1 | PASS | verified |
| spienc | C0 | T2 | C0收编 | Y | **-** | 1/- | 1 | 无 | 0 | SKIP | verified |
| syscfg | C0 | T2 | C0收编 | Y | Y | 1/- | 1 | 仅native | 0 | SKIP | verified |
| ve | C0 | T1 | C0收编 | Y | Y | 1/- | 1 | 仅native | 0 | SKIP | needs_author(cb,reg) |
| wri | C0 | T1 | C0收编 | Y | Y | 1/- | 1 | 仅native | 0 | SKIP | needs_author(cb,reg) |
| cap | C1 | T1 | Y | Y | **-** | 1/exact | 1 | 无 | 0 | SKIP | needs_author(cb,reg) |
| dvp | C1 | T2 | Y | Y | **-** | 1/exact | 1 | 无 | 0 | SKIP | verified |
| gpio | C1 | T2 | Y | Y | Y | 1/exact | 1 | 同名前缀对 | 0 | SKIP | verified |
| hrtimer | C1 | T2 | Y | Y | Y | 1/exact | 1 | 同名前缀对 | 0 | SKIP | verified |
| mac | C1 | T2 | Y | Y | **-** | 1/exact | 1 | 无 | 0 | SKIP | verified |
| psadc | C1 | T1 | Y | Y | Y | 1/exact | 1 | 同名前缀对 | 1 | PASS | needs_author(cb,reg) |
| qep | C1 | T2 | Y | Y | Y | 1/exact | 1 | 同名前缀对 | 0 | SKIP | verified |
| rtc | C1 | T1 | Y | Y | Y | 1/exact | 1 | 同名前缀对 | 1 | PASS | needs_author(cb,reg) |
| spinor | C1 | T3 | - | - | **-** | 0/- | 0 | 无 | 0 | SKIP | deferred(cm,mf) |
| tsen | C1 | T1 | Y | Y | Y | 1/exact | 1 | 同名前缀对 | 1 | PASS | needs_author(cb,reg) |
| audio | C2 | T1 | Y | Y | Y | 1/exact | 1 | 仅native | 0 | SKIP | needs_author(cb,reg) |
| can | C2 | T2 | Y | Y | Y | 1/exact | 1 | 同名前缀对 | 1 | PASS | verified |
| ce | C2 | T2 | Y | Y | Y | 1/exact | 1 | 仅native | 0 | SKIP | verified |
| cir | C2 | T2 | Y | Y | Y | 1/exact | 1 | 同名前缀对 | 0 | SKIP | verified |
| epwm | C2 | T2 | Y | Y | Y | 1/exact | 1 | 仅native | 1 | PASS | verified |
| ge | C2 | T1 | Y | Y | Y | 1/exact | 1 | 仅native | 0 | SKIP | needs_author(cb,reg) |
| gpai | C2 | T2 | Y | Y | Y | 1/exact | 1 | 同名前缀对 | 0 | SKIP | verified |
| i2c | C2 | T1 | Y | Y | Y | 1/exact | 1 | 仅native | 1 | PASS | needs_author(cb,reg) |
| i2s | C2 | T1 | Y | Y | Y | 1/exact | 1 | 仅native | 0 | SKIP | needs_author(cb,reg) |
| mtop | C2 | T1 | Y | Y | Y | 1/exact | 1 | 仅native | 0 | SKIP | needs_author(cb,reg) |
| pwm | C2 | T1 | Y | Y | Y | 1/exact | 1 | 仅native | 1 | PASS | needs_author(cb,reg) |
| rtp | C2 | T2 | Y | Y | **-** | 1/exact | 0 | 无 | 0 | SKIP | verified |
| sdmc | C2 | T1 | Y | Y | Y | 1/exact | 1 | 仅native | 0 | SKIP | needs_author(cb,reg) |
| wdt | C2 | T1 | Y | Y | Y | 1/exact | 1 | 同名前缀对 | 0 | SKIP | needs_author(cb,reg) |
| display | C3 | T1 | Y | Y | Y | 1/exact | 1 | 仅native | 0 | SKIP | needs_author(cb,reg) |
| pm | C3 | T2 | Y | Y | Y | 1/exact | 1 | 仅native | 0 | SKIP | verified |
| qspi | C3 | T3 | Y | Y | Y | 1/exact | 1 | 仅native | 0 | SKIP | needs_author(chain) |
| spi | C3 | T3 | Y | Y | Y | 1/exact | 1 | 仅native | 0 | SKIP | needs_author(chain) |
| spinand | C3 | T3 | Y | Y | Y | 1/exact | 1 | 仅native | 1 | PASS | needs_author(chain) |
| uart | C3 | T1 | Y | Y | Y | 1/exact | 1 | 仅native | 0 | SKIP | needs_author(cb,reg) |

> 完整字段（`files`/`loc`/`rt_n`/`linked_objs`/`test_cmd`/`test_native_cmd`/`exec_codes` 等）见 `docs/audit/driver-state.tsv` / `driver-state.json`。
>
> `v2执行器` 是 `d21x-autoloop` 合成 run `R20261224T023800Z-audit2` 在 `--auto`×8 + `--compile` 后的 ledger 最终状态：16 verified、20 needs_author、2 deferred（`dce`、`spinor`）；首次 `--auto` 后为 16 verified / 22 needs_author。`dce`/`spinor` 的 `deferred` 是达到 3 次无进展后的延后，不是硬件结论。

### 3.3 「缺什么」按类别汇总

| 缺口 | 款 | 说明 |
| --- | --- | --- |
| 无 native `.c`（C0 收编） | `adcim,dma,efuse,spienc,syscfg,ve,wri` | 有 native 头 + `test_*_native.c`，驱动对象为原厂 `drv_<x>.o`（`ve` 为 `aic_drv_ve.o`） |
| 无 native `.c` 且无占位实现（非 C0） | `dce, spinor` | `dce` 仅 `drv_dce.c` 8 行注释；`spinor` 仅 `spinor_sfud.c`/`spinor_fal.c` |
| 无 `test_*_native.c` | `dce, spinor` | 其余 36 款都有 test 源 |
| native 驱动对象未进入最终 map | `cap,dvp,mac,rtp,spienc,dce,spinor` | 前 4 个是 native `.c` 存在但被配置裁掉；`spienc` 是 C0 原厂对象；后 2 个无源 |
| `build.purity_objects` 有但不在最终 map | `drv_cap_native.o, drv_dvp_native.o, drv_mac_native.o, drv_spienc.o` | 35 条中 31 条链接；4 条是冲突守卫重建前留下的旧对象（打包进 build 证据但未链接） |
| test 源存在但 ELF 无命令 | `cap,dvp,mac,rtp,spienc` | `cap/dvp` 因 `AIC_CAP_DRV_TEST`/`AIC_DVP_TEST` 分支未开；`mac` 因 `AIC_GMAC_DRV` 未定义；`spienc` 因 `AIC_USING_SPIENC` 未开；`rtp` 因 `AIC_USING_RTP` 未开 |
| T1 缺原/新双侧命令 | 17 款 T1 全部 | 其中 `psadc/rtc/tsen/wdt` 已有同名前缀对但旧 run 没跑；`dma/cap/pwm/i2c/mtop/sdmc/uart/display/ve/wri/audio/ge/i2s` 只有 native 或别名；`ab_*` 全 0 |
| T3 缺独立 mini-native 链 | `qspi,spi,spinand,spinor` | 最终 ELF 无 `DSH_CHAIN` 探针/读回；无 mini-native defconfig/镜像 |

---

## 4. 旧 10/38 根因链（证据）

1. **计划层没有逐驱动运行时项。** `logs/verification/plan.json` 的 `layers` 只有 kernel 与 driver；driver 层 `cases` 是 4 个 `kind=static` 的 `D-BATCH-C0-COLLECT / C1-LIGHT / C2-FRAMEWORK / C3-HEAVY`（另有 `K-H02-AIC-LOS-ABI`），没有逐款 A/B 用例；`specialized` 与 `xts_level1` 为空（`cases.json.facts.specialized=[]`、`xts_level1=[]`）。`plan.mode=batch`。
2. **交接文件不存在。** `logs/ab-plan/` 在原项目中为空；`cases.json.scenario_gaps` 写明「No logs/ab-plan handoff existed; this batch executed 10 paired A/B scenarios only」。`diagnose-report.md` 第 9 行同样写明「There were no `logs/ab-plan/*.md` scenario handoff files; only 10 of the 38 drivers had a paired scenario executed」。
3. **现场自建 10 条清单。** `tmp/cases-ab-manifest.json` 只有 10 条；`tmp/check-ab.mjs` 的 `extra` 只有 10 个 driver 键；`tmp/run-cases-ab.py` 迭代该清单且通道异常会 break，进度文件无可靠断点恢复；三者均不在插件仓库/能力包。
4. **旧镜像能力本身不够做 38 对。** 旧 ELF 的 `__fsym_*` 同名前缀对只有 10 款；`ab_*` 0 个；5 款 native test 源没有命令；4 款 native 驱动对象不在 map。即便计划列了 38 对，旧镜像也只能跑「已有该驱动旧/新命令」的有限集合。
5. **终态把「批量未测」写成环境受限。** `.drvport/native-final-state.json` 28 条 `SKIP` 的 reason 都是 `batch incomplete: only 10 A/B scenarios were executed on this image; driver '<x>' was not board-verified in this run`，`status_basis=env_limited_recorded`；旧面板/汇总把它当成硬件受限，是错误归类。`closeout.json.final=false`、`leftovers` 第一条即「28 drivers remain SKIP: only 10 A/B scenarios run」。
6. **旧 run 实际 10 对与同名前缀对不是同一集合。** 执行 10 对 = `dma, psadc, tsen, rtc, efuse, epwm, pwm, spinand, i2c, can`；其中只有 `psadc`、`tsen`、`can` 使用 `test_<x>`/`test_<x>_native` 同名对；`rtc` 用 `test_alarm*/test_alarm_native`、`dma` 用 `test_dma_memcpy*/test_dma_native`、`efuse` 用 `efuse dump`/`test_efuse_native dump`、`epwm` 用 `epwm_status`/`test_epwm_native`、`pwm` 用 `pwm_status`/`test_pwm_native`、`spinand` 用 `nid`/`test_spinand_native`、`i2c` 用 `i2c scan i2c3`/`test_i2c_native`。旧 ELF 的 10 个同名前缀对 = `gpio,hrtimer,psadc,qep,rtc,tsen,can,cir,gpai,wdt`。
7. **旧 run 没有 L2/L3。** `green-compare.equivalence[*].l2/l3` 全部 `N/A`；`all_pass=true` 仅表示 L1 的 10 对通过（且用声明式 ignore/volatile 归一化），不是 38 款或整机验收。`diagnose.classification=insufficient_evidence`、`conclusion=insufficient`。

---

## 5. 真实缺陷（路径/行号/命令）

> 以下行号以 `/root/work/d21x-autoloop` 副本（与 clean-test 同源）为准；`$SDK=code/luban-lite-d21x/luban/luban-lite`，`$OUT=$SDK/output/d21x_d211db-v3-nand_rt-thread_liteos_native`。

### 5.1 `integrate` 的 registry/init 是静态 fixture，不是运行时证据

- `logs/integrate/README.txt`（2026-12-22 15:41）原文：`integration status note: H-06 template files were added but not linked into the last build; registry.txt is a static expected-name fixture, init_probe.o is a compile probe, board/task runtime evidence not available.`
- `logs/integrate/init_probe.c`：38 行 `__attribute__((used, section(".rti_fn.3"))) int __rt_init_aic_<x>_native_init(void) { return 0; }`——**假的空函数**，包括 `dce`、`spinor`、`rtp` 等没有实现/未链接的款；`init_table.txt` 只是它的 `nm`。
- `logs/integrate/registry.txt` 抬头：`# static expected-name registry fixture for integrate gate (not board output)`；`integrate.json.facts.registry_count=38` 即来自它，`expected_names` 是 38 款并集，`init_symbols` 是 38 个期望名。
- `integrate.json.facts.notes` 同时承认「NOT a final image/board integration … gate evidence logs are static fixtures/compile probes」，但 `notes[3]` 又写「Final image built after remediation includes the H-06 devmgr integration」——与 map/ELF 不符（见 5.2）。`diagnose-report.md` 第 10 行也写明「`aic_native_dev_*` registration is not populated by the driver build (the integrate evidence registry is a static expected-name fixture)」。
- 结论：`integrate` 步骤 `status=pass` 不能作为「38 款已注册/已初始化」的证据。

### 5.2 H-06 初始化/注册未入链（`aic_native_dev_register`、`aic_native_initcall_run` 被 GC）

- `$OUT/images/d21x.map:3891-3913`：

```
 .text.aic_native_dev_register
                0x0000000000000000      0x140 output/.../aic_native_dev.o
...
 .text.aic_native_initcall_run
                0x0000000000000000       0x40 output/.../aic_native_init.o
```

  地址 0、`--gc-sections` 丢弃；`aic_native_dev.o` 的 `.text` 总量也是 0。`$OUT/bsp/artinchip/aic_native_dev.o`、`aic_native_init.o` 在盘上存在（mtime 17:00）但未真正入链。
- `logs/build-elf-nm.txt`：`aic_native_dev_register`、`aic_native_initcall_run` **均无**；仅 `aic_native_dev_find`（`0x40086490`）与 `aic_native_dev_ioctl`（`0x40086560`）存在（`build-elf-nm.txt:17914-17915`）。
- `bsp/artinchip/SConscript` 首行 `src = Glob('*.c')` 会把 `aic_native_dev.c`/`aic_native_init.c` 编译进对象；但没有任何消费者引用 `aic_native_dev_register`/`aic_native_initcall_run`，也没有驱动使用 `AIC_NATIVE_DEVICE_INIT`（`grep -rn 'AIC_NATIVE_DEVICE_INIT' $SDK/bsp` 只命中 `aic_native_dev.h` 的宏定义与注释）。
- `grep -n '__rt_init_aic_' logs/build-elf-nm.txt` 只有 7 个非 native 的 `__rt_init_aic_*`（如 `__rt_init_aic_ge_probe`），**没有** `__rt_init_aic_*_native_init`；`init_table.txt` 的 38 条不在 ELF 中。
- `aic_native_dev.o` 中 `register`/`list` 被 GC，`find`/`ioctl` 保留，说明消费侧通过 compat 宏（5.3）或其它路径引用了 find/ioctl，但 H-06 的「device 注册 → 统一 ioctl」链路没有建立。
- **后果**：consumer 不经过 `aic_native_dev_*` 分发；`aic_native_dev` registry 运行期为空；`integrate` 的 `consumer.via=aic_native_dev_ioctl` 与 `tasks`（`pm_native_thread`、`i2s_native_thread`、`display_native_vsync`）都没有运行期证据。

### 5.3 `aic_consumer_compat.h` 把 native 消费调用转发回 `rt_*`

- `$SDK/bsp/artinchip/include/drv/aic_consumer_compat.h`（68 行）第 19–66 行有 **40 条** `#define aic_*_native_* → rt_*` 宏，例如：
  - `aic_native_dev_find → rt_device_find`、`aic_native_dev_ioctl → rt_device_control`、`aic_native_dev_open/close → rt_device_open/close`
  - `aic_pin_native_* → rt_pin_*`、`aic_i2c_native_* → rt_i2c_*`、`aic_spi_native_* → rt_spi_*`
  - `aic_blk_native_* / aic_mtd_nand_* → rt_device_blk_* / rt_mtd_nand_*`、`aic_adc_native_* → rt_adc_*`、`aic_pwm_native_* → rt_pwm_*`、`aic_watchdog_native_* → rt_watchdog_*`
- `consume.json.facts.migrated_count=87`，`.drvport/consumer-surface.json` 87 条（`aic_native_dev_find/ioctl` 等 4 个 family 的调用点改名）；`grep -rl 'aic_consumer_compat.h'`（排除 output）为 **88**（87 个消费文件 + 头文件自身）。
- `consume.json.facts.notes[0]` 原文：`The compat header maps those names to the established rtt2los/RT device implementation while the H-06 device-manager routing is pending; this preserves existing behavior for the rebuilt image but is an adapter boundary, not an independent native implementation.`
- `diagnose-report.md` 第 10 行同样标注：这是 API adapter boundary，不是独立验证的 H-06 运行时覆盖。
- **结论**：消费面「改名完成」不等于「原生消费完成」；最终镜像里消费路径仍走 RT。这是软件未完成，不是硬件限制。

### 5.4 RTP 链接缺失（配置开关未开）

- `$SDK/target/configs/d21x_d211db-v3-nand_rt-thread_liteos_native_defconfig:181-182` 写了 `CONFIG_AIC_RTP_TEST=y`、`CONFIG_AIC_RTP_DRV=y`，但 `$OUT/.config:1975` 是 `# CONFIG_AIC_USING_RTP is not set`。
- 真实开关在 `$SDK/bsp/peripheral/Kconfig:22-24`：`config AIC_USING_RTP`（`select AIC_RTP_DRV`）；`$SDK/bsp/Kconfig:382` `depends on AIC_RTP_DRV`；`$SDK/bsp/artinchip/SConscript:401` `if GetDepend('AIC_RTP_DRV'): src += Glob('drv/rtp/*.c')`。衍生 defconfig 只有 `AIC_RTP_DRV`/`AIC_RTP_TEST` 而没有 `AIC_USING_RTP`，所以 RTP 驱动/测试/HAL 都被裁。
- 结果：`$OUT/bsp/artinchip/drv/rtp/` 里 `drv_rtp.o`、`drv_rtp_native.o` 仍是 **13:56** 旧物；`grep -nE 'drv_rtp|aic_rtp_native' logs/build-elf-nm.txt` 为空；`d21x.map` 中 `drv_rtp_native.o` 0 处；`test_rtp_native` 命令不在 ELF；`build.purity_objects` 没有 rtp（所以 35 而非 36）。`driver-port` 的 `purity` 36 条包含 rtp（对象存在过），与最终构建不一致。
- `build.json.facts.notes[0]` 记录：`RTP native object excluded: config depends on AIC_USING_RTP which breaks openharmony-adaptor touch_input.cpp compile; not linked in final ELF.`——**该因果只来自 notes，未在本次审计重跑对照**；`logs/build-safe-retry.log:2539`/`logs/consume/rebuild2.log:2809` 只有 `touch_input.cpp` 编译+警告，没有失败记录。可确定的事实是：`AIC_USING_RTP` 未开 → RTP 未链接。
- **判定**：软件/配置未完成（T2 需构建+启动+HAL 审查；RTP 需在解决 touch_input 冲突或改用原生 touch 后重新入链）。

### 5.5 冲突守卫关掉 5 个开关，连带裁掉 `cap/dvp/mac/spienc`

- `consume.json.facts.config_edges_disabled = [CONFIG_AIC_USING_GPAI0, CONFIG_AIC_USING_DVP, CONFIG_AIC_USING_GMAC0, CONFIG_AIC_USING_CAP0, CONFIG_AIC_SPIENC_QSPI0]`；最终 `$OUT/.config`：`324:# CONFIG_AIC_USING_CAP0 is not set`、`352:# CONFIG_AIC_USING_GMAC0 is not set`、`460:# CONFIG_AIC_USING_GPAI0 is not set`、`552:# CONFIG_AIC_USING_DVP is not set`、`637:# CONFIG_AIC_USING_SPIENC is not set`。
- 最终 map 中 `drv_cap.o`/`drv_cap_native.o`、`drv_dvp.o`/`drv_dvp_native.o`、`drv_mac.o`/`drv_mac_native.o`、`drv_spienc.o` 均为 **0 命中**；nm 中 `aic_cap_native_init`、`aic_dvp_native_init`、`aic_mac_native_init`、`aic_spienc_native_init` 为 0。
- `test_cap.o`/`test_cap_native.o`、`test_dvp.o`/`test_dvp_native.o` 在盘上（17:28/17:00 编译），但最终 map 0 命中、命令不存在；`test_mac_native.o` 被 LOAD 但 `.text` 0 字节（`test_mac_native.c` 末尾 `#if defined(AIC_GMAC_DRV) && defined(RT_USING_LWIP)`，`AIC_GMAC_DRV` 未定义 → 空对象）；`test_spienc` 源在 `bsp/examples/SConscript:12-13` 受 `AIC_USING_SPIENC` 控制（未开），无对象。
- 这解释了最终 ELF 的「同名前缀对从早期 13 对降到 10 对」「`cap,dvp,mac,spienc` native test 命令缺失」「`drv_cap_native.o` 等 4 个对象在 build.purity_objects 但不在 map」。
- **影响**：`cap` 是 T1（需原/新双侧命令）→ 当前直接缺 A 侧/B 侧；`dvp`、`mac`、`spienc` 是 T2 → 构建缺对象，不能算通过。守卫本身是为解决 pinmux/Flash 冲突（`consume.json.notes[3]`）；需要在不动受保护引脚（UART0/QSPI0）前提下恢复这些外设配置，或明确用替代板型。**软件/配置缺陷，非硬件限制。**

### 5.6 `display` 只完成 DE core/UI 的部分 native，FB/panel/DSI/RGB/LVDS/video 仍是原版残量

- `$SDK/bsp/artinchip/drv/display/drv_display_native.c` 1203 行：第 21–23 行注释 `Declared residual: video-layer pixel-format programming lives in ... native shard. Enabling a video layer returns -ENOSYS; ...`；第 930–931 行 `pr_err("video layer enable is not ported to native display (ENOSYS)"); return -ENOSYS;`。
- 最终 map 中该目录同时链接原版对象：`drv_fb.o`(map 61 处, `nm -u` 含 8 个 `rt_*`)、`drv_fb_helper.o`(41, 1)、`drv_de_core.o`(64, 6)、`drv_de_ui_layer.o`(23, 1)、`drv_de_vi_layer.o`(28, 1)、`drv_lvds.o`(28, 2)、`aic_hal_de.o`、`panel/panel_com.o`（rt_u=5）、`panel/panel_simple.o`（rt_u=0），以及 `drv_display_native.o`；`drv_dsi.o`/`drv_rgb.o` 未编（config 未开，map 0 命中）。
- `driver-port` 对 display 只给 `drv_display_native.o` 记 1 条 purity；**8 个原版/残留对象不在纯度审查范围**。`blocked_drivers` 旧 reason 自己写「已完成 DE core/UI 层 8 次 hal 序列 1:1 的部分 native 实现；FB/panel/DSI/RGB/LVDS/视频层仍 residual」。
- ELF 只有 `test_display_native`（`__fsym_test_display_native`），没有 `test_display`，旧 run 未跑 display 任何配对；T1 需要原/新双侧与 L2/L3。
- **判定**：软件未完成，旧 blocked reason 因 `residual/部分` 被分类器判 software → 必须留队；不能作为硬件受限。

### 5.7 DCE：D21x 平台不支持（不是「占位待重写」）

- `$SDK/bsp/artinchip/drv/dce/drv_dce.c` 仅 8 行/230 B：`/* do nothing, dce drv is implemented in ce drv */`；`drv/dce/Kconfig` 4 行只有注释（`#----------------------------- # devices local parameter`）；`drv/ce/Kconfig` 同样只有注释。
- `AIC_DCE_DRV` **只在** `$SDK/bsp/artinchip/sys/d12x/Kconfig.chip:484-494` 定义（`AIC_DCE_DRV_V10/VER`）；`sys/d21x/Kconfig.chip` 无 `DCE`；`grep -rn 'DCE' sys/d21x` 为空；`grep -rln 'CLK_DCE|DCE_CLK|DCE_BASE' sys/*/Kconfig.chip sys/*/*.h` 无任何命中（d12x 也没有时钟宏命中，但 Kconfig 有）；`$SDK/bsp/artinchip/SConscript:493-499` `if GetDepend('AIC_DCE_DRV'): ... Glob('drv/dce/*.c')`。
- `drv_ce_native.c`/`drv_ce.c` 中 DCE/CRC 代码都在 `#ifdef AIC_DCE_DRV` 内（`drv_ce_native.c:23,75,807-869,900,933,990,1208-1310`；`drv_ce.c:19,720,808,840,895`），d21x 构建永远不进入；最终 `.config` 无 `AIC_DCE_DRV`。
- 旧 `blocked_drivers` 的 reason 含「仅占位」→ 分类器判 software 并要求重新入队核查（安全默认）。本轮核查结论：**`unsupported_in_sdk`（硬件/平台不具备）**，新结构化 blocker reason 必须去掉「占位/待重写」等软件词（见 §6.2）。

### 5.8 SPI NOR：本板为 NAND-only，NOR 只存在于其他板型

- `$SDK/bsp/artinchip/drv/spinor/` 只有 `Kconfig.dev`、`Kconfig.drv`、`spinor_fal.c`(1242 B)、`spinor_sfud.c`(3939 B)——都依赖 `RT_USING_FAL`/`RT_USING_SFUD` 的 RT 注册胶水；`logs/scan/spinor.txt` 列出的 refs 是 `RT_SFUD_*`/`rt_spi_*`/`rt_hw_spi_flash_with_sfud_init` 等。
- 当前板 `d211db-v3-nand` defconfig:24-25 `CONFIG_AIC_USING_QSPI0=y`、`CONFIG_AIC_QSPI0_DEVICE_SPINAND=y`；`.config:374-375` `# CONFIG_AIC_QSPI0_DEVICE_SPINOR is not set`、`CONFIG_AIC_QSPI0_DEVICE_SPINAND=y`；`.config:832/860/886` `# CONFIG_RT_USING_FAL/RT_USING_MTD_NOR/RT_USING_SFUD is not set`；`.config:370-372` QSPI1–3 均 `not set`（无 QSPI4 选项，同样未启用）。
- `d21x_d211*` 的全部 defconfig 只选 `SPINAND`；D21x 中启用 `SPINOR` 的只有 `target/configs/d21x_d215-demo88-nor_rt-thread_helloworld_defconfig`（`CONFIG_AIC_QSPI0_DEVICE_SPINOR=y`、`CONFIG_RT_USING_FAL=y`、`CONFIG_RT_USING_SFUD` 相关）与 `d21x_demo100-nor_rt-thread_helloworld_defconfig`，以及若干 bootloader defconfig；**没有 d211 NOR 板型**。
- 结论：**`board_variant`**（目标板无 NOR 硬件/启动配置）；此外即使换 NOR 板，`spinor` 还需要从 RT-SFUD/FAL 胶水重写为 native（当前 0 native 源/0 test/0 对象）。旧 reason 同时含真实板型事实与「需重写」→ 分类器判 software；新结构化 blocker 用 `board_variant`，说明文字不再带软件词。

### 5.9 `spi`（T3）总线配置：仅 QSPI0 + SPINAND，无 SPI 总线外设

- `drv/spi/drv_spi.c`/`drv_spi_native.c` 是 RT SPI 总线驱动；`grep` `QSPI[1-4]` 发现在 `drv*qspi.c:61-115` 只有 `#if defined(AIC_USING_QSPI1) && !defined(AIC_QSPI1_BUS_SPI)` 这类条件；defconfig 里只有 `CONFIG_AIC_USING_QSPI0=y`（24 行），`.config:370-372` QSPI1–3 均 `not set`（无 QSPI4 项）；`target/d21x/d211db-v3-nand/pinmux.c` 只有 `#ifdef AIC_USING_QSPI0`（第 88 行），没有 SPI1-4 引脚。
- `logs/halseq/spi.json`、`logs/purity/spi.json` 存在（源码/HAL/纯度 PASS），`drv_spi_native.o` 已链接（map 有），`test_spi_native` 命令存在（`__fsym_test_spi_native`）；缺的是 T3 独立启动链。
- 结论：`spi` 在本板 = **`board_variant`/硬件缺失**（无 QSPI1-4 BUS_SPI 外设），维持隔离；`qspi`/`spinand` 硬件在位，不隔离，T3 仍 `PENDING-HW`。

### 5.10 证据一致性问题（build/ab_coexist/purity/integrate）

1. **`ab_coexist` 用过期 strings。** `logs/build-ab-coexist-report.txt` 头写 `# run: R20261222T035139Z-55dc68`、mtime 15:37；`logs/build-elf-strings.txt` mtime 15:30；最终 `d21x.elf` 21:16:58、`logs/build-elf-nm.txt` 21:17:13。报告称 13 对（`can,cap,cir,dvp,gpai,gpio,hrtimer,mtop,psadc,qep,rtc,tsen,wdt`）；但最终 nm 的 ` T __fsym_*` 中 `test_cap`、`test_dvp`、`test_mtop` **不存在**（`test_mtop` 目录只有 `test_mtop_native.c`；`test_cap`/`test_dvp` 对象在但 map 无）；最终真同名前缀对只有 10 款。`build.json.facts.ab_coexist.commands` 与 `note`（13/36）沿用了这份过期报告 → 不可作为最终镜像注册证明。
2. **`build.purity_objects` 未随最终 map 刷新。** 35 条中 4 条（`drv_cap_native.o`、`drv_dvp_native.o`、`drv_mac_native.o`、`drv_spienc.o`）在最终 map 无有效段（见 5.5）；31/35 链接。`driver-port.purity` 36 条中的 `rtp` 对象不在最终构建；`build.purity_objects` 35 条中的 4 条是旧构建残留。
3. **`integrate` fixture 与「已包含 H-06」自述矛盾**（5.1/5.2）。
4. **image hash 表述**：`consume.json.facts.image_sha256` 与 `build.json.facts.sha256` 都是最终 `627b4a00…`（`d21x.elf` 0b7a6fda…、map 16651814…）；`consume.json.notes[1]` 还保留「新镜像 2dc140d4…」的历史 note，`build.json.notes[6-8]` 记录 3f9be… → 2dc140d4… → 627b4a… 的重建链。以最终事实字段 + 实算 sha 为准（本次实算与 627b4a/0b7a6fda/16651814 一致）。
5. `logs/build-elf-strings.txt` 是 15:30 的旧文件，但 `build.json.artifacts` 仍把它列为最终 build 产物；原始 `strings` 可用当前 ELF 重跑替代。

---

## 6. 硬件 vs 软件：最终分类与 blocker JSON

### 6.1 分类表

| 驱动 | 结论 | kind | 证据（项目根相对，均存在） | 后续动作 |
| --- | --- | --- | --- | --- |
| `dce` | 硬件/平台不支持 D21x（`AIC_DCE_DRV` 仅 d12x） | `unsupported_in_sdk` | `…/sys/d12x/Kconfig.chip`, `…/sys/d21x/Kconfig.chip`, `…/bsp/artinchip/SConscript`, `…/drv/dce/drv_dce.c`, `logs/scan/dce.txt` | 新 run 结构化隔离；不再按软件缺口反复入队 |
| `spinor` | 本板 NAND-only，无 NOR 硬件/启动配置；native 源亦缺（次要） | `board_variant` | `…/target/configs/d21x_d211db-v3-nand_rt-thread_liteos_native_defconfig`, `…/target/configs/d21x_d215-demo88-nor_rt-thread_helloworld_defconfig`, `…/output/…_native/.config`, `…/drv/spinor/spinor_sfud.c`, `logs/scan/spinor.txt` | 换 NOR 板（d215-demo88-nor/demo100-nor）或标记板型限制；换板后仍需 native 重写与 T3 |
| `spi` | 本板无 QSPI1-4 BUS_SPI 外设（仅 QSPI0+SPINAND） | `board_variant`/`hardware_missing` | `…/target/configs/d21x_d211db-v3-nand_rt-thread_liteos_native_defconfig`, `…/drv/spi/drv_spi.c`, `logs/purity/spi.json`, `logs/halseq/spi.json`, `logs/scan/spi.txt` | 隔离并保留证据；T3 需带 SPI 总线的替代板型 |
| `qspi` | 硬件在位；缺 T3 mini-native 启动链 | —（不隔离） | `…/drv/qspi/*`, `.config:358` QSPI0、`logs/scan/qspi.txt`, `logs/halseq/qspi.json` | 做独立 mini-native 变体 + 链读回（PENDING-HW） |
| `spinand` | 硬件在位（GD5F1GM7UE，QSPI0）；旧 run 有 `nid` 对但无 T3 变体 | —（不隔离） | 同上 | 同上 |
| `rtp` | 软件/配置：`AIC_USING_RTP` 未开→未链接；test 无命令 | —（不隔离） | `.config:1975`, defconfig:181-182, `bsp/peripheral/Kconfig:22-24`, `build.json` notes, `logs/scan/rtp.txt` | 解决 touch_input 冲突/原生 touch，打开 `AIC_USING_RTP`，重新编译链接+登记 test |
| `cap,dvp,mac,spienc` | 软件/配置：冲突守卫关闭外设开关→对象/命令被裁 | —（不隔离） | `.config:324/352/552/637`, `consume.json.config_edges_disabled`, `decode map/nm` | 恢复配置（避开 UART0/QSPI0 受保护引脚），重建并刷新 build 证据 |
| `display` | 软件未完成：仅 DE/UI 部分 native；FB/panel/LVDS/video 残量 | —（不隔离） | `drv_display_native.c:21-23,930-931`, `logs/scan/display.txt`, map 链接对象 | 继续重写 FB/panel/DSI/RGB/LVDS/video，T1 补双侧回调与 L2/L3 |
| 其余 T1/T2 | 软件未完成：缺 `ab_*` 回调/登记（T1 全部；T2 已在 driver-port 16 款源码级通过，但 build 仍需验证链接） | — | v2 ledger / `migration.json` | 按 `[DSH_NEXT]` 工作单逐款补 `DSH_AB_EXPORT` + `probe_original/probe_native`（真实不同路径、读回/事件） |
| `qspi/spi/spinand` T3 | 缺独立 mini-native 变体与 `DSH_CHAIN` 读回 | — | `plan.json`/`migration.json` | 见 §7 |

### 6.2 旧 blocked 分类实测与最终 blocker JSON

- 实测（`docs/audit/classifier-demo.txt`）：把旧 `driver-port.facts.blocked_drivers` 原样喂给执行器 `common.mjs` 的 `classifyBlocker`/`hardwareBlockers` → 仅 `spi` 命中硬件；`dce`/`spinor`/`display` 均 `software_gap`（旧 reason 含「占位/需重写/residual/部分」）；`display` 同时未命中硬件正则。插件侧 `src/drvport/coverage.ts:63-91,173+` 用同一规则。
- 因此新 run 必须按 `docs/audit/blocked-drivers.suggested.json` 写 `kind` + 去掉软件词的 reason + 真实存在的 evidence 路径（建议直接复制其 `blocked_drivers` 数组）：

```jsonc
{
  "driver": "dce", "kind": "unsupported_in_sdk",
  "reason": "D21x 不支持 DCE：AIC_DCE_DRV 只在 sys/d12x/Kconfig.chip 定义，SConscript 仅在该开关开启时编 drv/dce，d21x 的 Kconfig.chip 与当前 .config 均无此开关，d21x 也无 DCE 时钟/复位定义；drv_dce.c 说明 DCE 由 CE 驱动的 AIC_DCE_DRV 分支实现，而 d21x 构建不进入该分支。",
  "evidence": "…/sys/d12x/Kconfig.chip, …/sys/d21x/Kconfig.chip, …/bsp/artinchip/SConscript, …/drv/dce/drv_dce.c, logs/scan/dce.txt"
}
```

  完整三条（dce / spinor / spi）见 JSON 文件；`qspi/spinand` 不列入 `blocked_drivers`。分类器要求：`kind ∈ {hardware_missing, board_variant, unsupported_in_sdk}`；reason 非空且不命中 `SOFTWARE_INCOMPLETE_RE`（占位|placeholder|stub|residual|残余|部分|未完成|需重写|待实现|待补|incomplete|partial|TODO 等）；evidence 至少一个候选路径真实存在；`coverage_gap` 永不硬件。
- **已实测**：用 Node 24 直接导入 `src/drvport/coverage.ts` 的 `classifyBlocker` 校验建议 JSON，三条均返回 `hardware:true`（`unsupported_in_sdk`/`board_variant`/`board_variant`）；三条的 evidence 候选（各 5 个路径，项目根相对）在 clean-test 全部存在（`missing=[]`）。详见 `docs/audit/classifier-demo.txt`。

---

## 7. T3 mini-native：现状、真实变体需要什么、无板时能验证什么

**SDK/pack 现状（【事实】）**
- `$SDK/target/configs/` 只有 `d21x_d211db-v3-nand_rt-thread_liteos_native_defconfig` 与 `.bak`（加一个非 native 的 `…rt-thread_liteos_defconfig`）；**没有** `*_mini_native*` defconfig、没有 mini-native 专用源/构建脚本；`$SDK/output/` 只有 `…_native`（加 bootloader、非 native `…liteos`），没有第二个独立变体输出目录。`find $SDK -maxdepth 4 -iname '*mini*native*'` 为空。
- 最终 ELF/nm 中没有 `DSH_CHAIN` 或 T3 链读回探针；`build.boot_log`（`logs/burn-boot2.log`）只用于主镜像；`plan.json` 里 T3 只有 `DSH_CHAIN <driver> mini-native` 的字符串要求，没有实际证据。
- 盘点 `summary.boot_chain = [qspi, spi, spinand, spinor]`；`summary.notes` 说明 T3 里 `qspi/spinand` 是真实 QSPI0 启动链（SPINAND GD5F1GM7UE），`spi/spinor` 为 advisory（本板无 QSPI1-4 BUS_SPI / SPINOR 关）。
- 因此旧 run 对 T3 **没有任何真实板测/启动链证据**；`spinand` 的 `nid` 配对是 T3 驱动但走的是普通 FinSH 命令，不构成「mini-native 变体启动链」。
- 说明：T3 团队（task-6）正在独立副本 `/root/work/d21x-t3` 设计 `dsh_t3_chain` 探针 + 派生 `_mini_native` defconfig + `DSH_MINI_NATIVE_BOOT <variant_id> <boot_version>` 启动标记（我在本轮未使用/未验证它们的构建）。本审计的 `d21x-autoloop` 没有这些文件。审计进行后段工作区新增了 `docs/T3-MINI-NATIVE.md`、`docs/t3-producer/`（副本构建级产物/脚本），以及 `docs/real-migration/`（legacy 登记验证，`legacy-validation-report.json` 报告 5 drivers/5 probes PASS，均来自真实抓取日志）；这些是队友产物，**本审计未独立复验**，只作索引。

**一个真实独立 mini-native 变体需要（【推断】/契约要求）**
1. 独立 defconfig（从 native 派生，例如 `d21x_d211db-v3-nand_rt-thread_liteos_native_mini_native_defconfig`），独立 `output/<suffix>` 输出目录，不与主镜像共用产物。
2. 编译进 T3 链读回入口（启动/初始化期输出 `DSH_MINI_NATIVE_BOOT <variant_id> <boot_version>`，并对 `qspi/spinand`（及在对应板型上的 `spi/spinor`）输出 `DSH_CHAIN <driver> mini-native <正字节数>`）；ELF 中可查到链探针符号。
3. 独立 `variant.json`：`variant_id`、defconfig、image/ELF/map 路径与 sha256、唯一 `boot_version`、构建时间、`drivers`、`boot_log` 路径与 sha、串口 port/baud、逐款 `captures`（log 路径、bytes 正整数、line）。
4. 启动日志必须属于该变体（含 `variant_id` 与唯一 `boot_version`，主镜像 boot log 不可复用）；逐款 capture 日志摘要与 `captures[driver].log` 一致且归属该变体会话。
5. 上板：烧录该独立镜像（`flash-gate`/授权）、串口采集启动链与读回；当前 `burn.json` 的镜像/启动戳只属于主镜像。
6. `qspi`/`spinand` 的硬件链在本板可做；`spi`/`spinor` 需要替代板型（见 §5.8/5.9），否则只能记 `PENDING-HW`/`board_variant`，不能通过。

**无烧录授权时能验证/不能验证**
- 能：defconfig/源/探针是否存在；独立输出目录、独立 ELF/map/image 及其 sha；ELF 符号含 `DSH_CHAIN` 读回入口；`variant.json` 结构/哈希自洽；不烧录条件下的 build-level 变体隔离。
- 不能：真实启动链是否走到、串口读回字节数、boot log 归属与变体启动戳、T3 实板 PASS。必须标 `PENDING-HW`，不得用主镜像 boot log 或静态标记冒充。

---

## 8. 执行器在真实 autoloop 副本上的实测

### 8.1 环境与隔离（做了哪些改动、没做什么）

- 副本 `/root/work/d21x-autoloop` 从 clean-test 复制；`/root/work/d21x-clean-test` 全程只读（实测前后 `find … -printf '%T@'` 最新 mtime 均为旧 trace 文件，未变）。
- 合成 run：`R20261224T023800Z-audit2` / `session-audit-20261224b`（另有 v1 试跑 `R20261224T023000Z-audit1`）；state=driver-port/running；`platform.json` 复制自旧 run（run_id=null）；`latest.json` 指向该合成 run；`logs/hm2b/<run>/driver-batch` 放执行器快照 + `binding.json {id,sid}`。
- 执行器快照：`assets/driver-batch` 在 10:37 复制（`docs/audit/executor-run/` 输出；哈希见 `logs/audit-harness/executor-1033.sha256`：`main.mjs 406d438f…`、`migrate.mjs 94938885…`、`plan.mjs ce0057c4…`、`probes.mjs 2389ac8c…`(10:36 取到)、`verify.mjs f60b856f…`、`t3.mjs a8c2a412…`、`ledger.mjs 116748cc…`、`common.mjs e277fa8e…`、`serial.mjs 25dc6d72…`、`aic_drv_dsh_ab_native.h 9f192282…`）。本轮还先测了 09:57–10:04 的 v1 版。
- 副本改动（均为副本本地、非原项目）：① `native-inventory.json.drv_dir` 从 `/root/work/d21x-clean-test/...` 改为 `/root/work/d21x-autoloop/...`（否则 `plan.mjs` 的 `local(path.resolve(inv.drv_dir,'../../..'))` 抛「路径越出项目」）；② `tmp/bin/scons` 第 2 行 `ROOT=` 从 `/root/work/d21x-clean-test` 改为 autoloop（否则执行器 `compile()` 选它会在 **clean-test** 里跑 SCons）；③ 两处无害注释追加（`aic_drv_adcim_native.h` 与 `aic_drv_gpio_native.h`，仅 mtime/内容注释用于验证增量编译）；④ v1 写下的 1400B `aic_drv_dsh_ab_native.h` 备份后移除（见 8.3）；⑤ 合成 run 状态/ledger/compile 日志/plans 写入 `logs/hm2b/<run>/`、`logs/ab-plan/`、`.hm2b/runs/<run>/`。**没有**修改驱动 `.c` 逻辑或原项目任何文件。

### 8.2 v1 版（09:57–10:04）：16/38，能编译但会写文件、review 非只读

- 命令（cwd=/root/work/d21x-autoloop）：
  `node logs/hm2b/R20261224T023000Z-audit1/driver-batch/main.mjs --review`
  → 输出：`已排程 38 款，T1 17 / T2 17 / T3 4`；`源码和构建复核 16/38`；下一项 `C0 dce 补编原版对象并扫描…`。
- 实际结果：OK 16 = `adcim, efuse, spienc, syscfg, dvp, gpio, hrtimer, mac, qep, can, ce, cir, epwm, gpai, rtp, pm`（T2 除 dce）。其余 22：T1 缺 `DSH_AB_EXPORT`；T3 `qspi/spi/spinand` 缺 `DSH_CHAIN`；`dce/spinor` 缺文件。`--review` 仍写入 `logs/ab-plan/*.md`、`plans/`、SDK 头、`driver-port-fields.json`、`migration.json`（v2 已改为只写 ledger）。
- 编译实测（v1）：`--compile` 首次先尝试编 `dce` 的原厂对象 → SCons 报 `scons: *** Do not know how to make File target 'bsp/artinchip/drv/dce/drv_dce.o'`（`compile-dce.log`），记录「增量编译失败」；`compileNext` 被消耗。对 `aic_drv_adcim_native.h` 只 `touch`（内容不变）后 `--compile`：SCons 说 `'…drv_adcim.o' is up to date` / `'…test_adcim_native.o' is up to date`（mtime 变了但内容没变→SCons 判未变），执行器仍报 `增量编译 adcim`（16→15）。
- **真实增量编译成功**：对 `aic_drv_adcim_native.h` 追加无害注释（内容改变）后 `--compile`：

```
  CC bsp/examples/test-adcim/test_adcim_native.c
scons: done building targets.
```

  `test_adcim_native.o` mtime → 10:32:20，`d21x.elf` 不变（只编对象不链接）；复核恢复 16/38 OK；耗时约 1.9s（`--compile` 整体）。证据：`docs/audit/executor-run/v1-compile-adcim-content.out`、`v1-compile-adcim.log`。

### 8.3 v2（10:33 快照）：真实副本上的 review / auto / compile / 重试 / defer

**（a）`--review`（只读）**
- 命令：`node logs/hm2b/R20261224T023800Z-audit2/driver-batch/main.mjs --review`
- 输出（`docs/audit/executor-run/v2-review.out`）：`源码和构建复核 16/38（只读，未写入文件）`；`只读复核 逐款队列（driver-port）：已核验 16/38 · 待实现 22 · 待编译 0 · 编译失败 0 · 延后 0 · 硬件受限 0`；下一项 `dce`（attempt 1/3，`action=author`，`failure_class=missing_files`，codes `compile_missing, missing_files`）；末尾一行 `[DSH_NEXT] {"driver":"dce",...}`。
- 目录检查：review 后 run 目录只新增 `ledger.json`（没有 plans/static/fields），无 SDK 写入。**符合「review 只读，除 ledger」**。

**（b）旧版头文件冲突（重要）**
- autoloop 的 SDK 已被 v1 写入 1400B `aic_drv_dsh_ab_native.h`；v2 资产头是 2652B。`--review` 跳过 handoff 所以正常；`--auto` 调 `handoff()` 时 `check(read(header)===src, '同名头文件内容不同，已保留原件 …')` → **exit 1**：

```
逐款执行未完成 同名头文件内容不同，已保留原件 code/luban-lite-d21x/luban/luban-lite/bsp/artinchip/include/drv/aic_drv_dsh_ab_native.h
```

  （`v2-auto-conflict.out`）。把旧头备份为 `logs/audit-harness/stale-aic_drv_dsh_ab_native.h.v1`（等同归档）后再 `--auto` 成功。
- 结论：**从旧执行器版本升级/复用被 v1 写过头文件的 SDK 时，v2 没有自动替换或明确迁移命令，直接失败**；全新 run/未写过头文件的副本不受影响（clean-test 无该头）。这是代码级可改进点（源码侧 owner 可处理：比较内容若为旧版生成物则覆盖/备份或提示）。

**（c）`--auto` 首轮：16 verified / 22 needs_author，尝试编译 dce+spinor 失败**
- 命令：`node logs/hm2b/R20261224T023800Z-audit2/driver-batch/main.mjs --auto`
- 输出：`源码和构建复核 16/38` 两次（编译尝试后又复核一次）；`逐款队列（driver-port）：已核验 16/38 · 待实现 22 · 待编译 0 · 编译失败 0 · 延后 0 · 硬件受限 0`；下一项 dce，issues `增量编译失败，见 …/compile-dce.log；按计划实现 test_dce_native.c aic_drv_dce_native.h`，codes `compile_failed, missing_files`。
- `compile-dce.log` 末尾：`scons: *** Do not know how to make File target 'bsp/artinchip/drv/dce/drv_dce.o' … Stop.`；`compile-spinor.log`：`scons: *** Do not know how to make File target 'bsp/artinchip/drv/spinor/spinor_sfud.o' … Stop.`（`docs/audit/executor-run/compile-dce.log` / `compile-spinor.log`）。
- 即：**auto 仍会对 `dce`/`spinor` 的「原厂对象」发起编译**（这两个原厂 `.c` 根本不在 SConscript 构建图里），每次都真实跑一遍 SCons 并失败，再记为 `compile_failed + missing_files`。这不会卡住队列（随后能 defer），但浪费 2 次 SCons（约数秒/次）且把「平台不支持/板型缺失」误记为 `compile_failed`；建议 v2 在尝试编译前先看 `r.orig` 是否在 SConscript 依赖图上（或存在已知硬件/平台 blocker 时跳过）。

**（d）尝试次数与 deferred（真实数据）**
- 不改任何源码连续 `--auto`：第 1 次 next=dce(a1)；第 2 次 next=dma(a1)，dce attempts=2；第 3 次 next=ve(a1)，dce attempts=3、`attempts_exhausted=true` 但尚未 deferred；第 4 次 `deferred=["dce","spinor"]`、next=wri；第 5 次 next=cap；第 6 次 next=psadc；第 7 次 next=rtc；第 8 次 next=tsen；dce/spinor 保持 deferred，其余 attempts 轮转递增（dma/ve/wri/cap/psadc/rtc… attempts=2）。计数：`16 verified / 20 needs_author / 2 deferred / 0 hardware_blocked`。符合「不反复卡同一款、到上限 defer 后继续、无进展才递增、source_sig 不变」的设计；deferred 在达到上限后的下一次选择生效（晚一轮，可接受）。
- 证据：`v2-auto-{1,2,3,4,8}.out`、`ledger-after-auto8-and-gpio-compile.json`。

**（e）`--compile` 自动编译 ready 驱动（成功）**
- 内容修改 `aic_drv_gpio_native.h`（追加注释）后 `node …/main.mjs --compile`（cwd 项目根）：
  - 输出：`源码和构建复核 16/38` 两次；`逐款队列… 已核验 16/38 · 待实现 20 · 待编译 0 · 编译失败 0 · 延后 2 · 硬件受限 0`；下一项 audio；`[DSH_NEXT]`；耗时 **4.69s**。
  - `compile-gpio.log`：`CC bsp/artinchip/drv/gpio/drv_gpio_native.c`、`CC bsp/examples/test-gpio/test_gpio_native.c`、`scons: done building targets.`
  - 对象 mtime 更新（10:39:21）；`d21x.elf` 未变（仅编对象；需要另行链接/构建镜像）；ledger `drivers.gpio.status=verified`、`artifacts.compile_log=…/compile-gpio.log`；`migration.json` 仍 16/38 通过。
- 证据：`v2-compile-gpio.out`、`compile-gpio.log`、`ledger-after-auto8-and-gpio-compile.json`。

**（f）其它实测注意点**
- **cwd 必须是项目根**：从其它 cwd 用绝对路径调用 → `common.mjs local()` 抛 `路径越出项目 …/logs/hm2b/<run>/driver-batch/`（`node main.mjs` 设计上依赖相对 cwd，插件从项目根调用；脚本/包装器需先 `cd`）。
- `--status --json` 可用，输出完整 ledger（`v2-status-1.json`）。
- 未测：`--prepare`（需要 driver-port 草稿证据，未伪造）、`--requeue`（未触发；代码路径存在）、cases/green-compare/closeout（无新 build 证据与烧录授权）。**本轮没有烧录、没有向 COM7 发命令**；旧 run 的 10 对结果仅作历史审计对象。
- 快照里 `probes.mjs` 在复制瞬间更新到 10:36 版（其余 10:30–10:33），`node --check` 全部通过且运行正常；最终集成时应以团队最终版本重跑。

### 8.4 执行器实测的代码级问题清单（交给 owner）

| # | 现象 | 证据 | 建议 | 严重度 |
| --- | --- | --- | --- | --- |
| E1 | 副本 `native-inventory.json.drv_dir` 仍指 clean-test → plan 报「路径越出项目」 | 文件 `drv_dir`；本审计 patch 后正常 | 执行器/复用基线做路径 rebase（或按项目根重写 drv_dir）；文档提示 | P0（真实副本） |
| E2 | 副本 `tmp/bin/scons` 硬编码 `ROOT=/root/work/d21x-clean-test`；执行器优先用 `tmp/bin/scons` → **可能编到只读原项目** | `cat tmp/bin/scons`；`migrate.mjs compile()` 的 `exists('tmp/bin/scons')` 分支 | 执行器不信任项目内 wrapper，或先校验 ROOT/改用 SDK 内 `python3 -m SCons`；副本建 run 时重写 wrapper | P0（安全） |
| E3 | 升级/复用被旧版写过 `aic_drv_dsh_ab_native.h` 的 SDK 时 `--auto` 直接失败（内容不同） | `v2-auto-conflict.out`；`plan.mjs handoff()` | 若旧头是生成物（含旧 marker/注释），自动备份并替换；或给出明确修复命令 | P1 |
| E4 | `--auto` 对 dce/spinor 的 `r.orig` 发起 SCons 编译 → `Do not know how to make File target`，记 `compile_failed` | `compile-dce.log`、`compile-spinor.log` | 编译前检查 `r.orig` 是否在 SConscript 构建图/存在已知 blocker 时跳过编译，按 missing_files/platform 分类 | P1 |
| E5 | 执行器用 mtime 判 `needsCompile`，SCons 用内容判定：只手改 mtime 不触发重建但执行器仍报 `增量编译`（永不消失） | `compile-adcim.out`（“up to date” 仍记 issue） | 编译后用对象/源内容哈希或允许“SCons up-to-date”视为通过；或记录 `compile.ok` 并清除 issue | P2 |
| E6 | driver-port `verified` 含 `rtp/mac/dvp/spienc`（对象在盘但最终未链接）；build 前不应把它们当「已验收」 | TSV：rtp/mac/dvp/spienc `verified` 但 `linked=-`；`build.purity_objects`/map | build 步骤必须用最终 map 重新核验（v2 `inspect` 已有 `本次 map 缺有效链接段` 检查）；面板/汇总不要把 driver-port verified 展示成最终通过 | P1（口径） |
| E7 | 旧 `build` 证据 `ab_coexist` 13 对来自过期 strings；`purity_objects` 4 条未链接 | §5.10 | `--prepare`/重跑 build 时用最终 ELF 的 `__fsym_` T 符号（而非旧 strings）重算 `ab_coexist` 并刷新 purity_objects | P0（真实 SDK 证据） |
| E8 | 旧 `integrate`/`consume` 证据与最终 ELF 不一致（fixture、H-06 GC、compat 转发） | §5.1–5.3 | 重新生成 integrate 证据前先真正链接 init/register；否则不得 pass / 用新 blocker/残留字段（见 §10） | P0（真实 SDK） |

> E1–E3 是「副本/复用」路径的算子问题；E4–E6 是执行器逻辑；E7–E8 是旧 run 的 SDK 证据问题。前三者已在 autoloop 复现；E7/E8 在 clean-test 只读验证。

---

## 9. hm2b runner 0.3.0 的恢复语义（不直接改状态）

依据：`/root/work/d21x-autoloop/.hm2b/engine/0.3.0/runtime/runner/engine/src/`（只读）；以及 `workflow.yaml` 中 cases/green-compare/diagnose/closeout 的 gate。

### 9.1 命令事实

| 入口 | 语义（源码位置） | 恢复含义 |
| --- | --- | --- |
| `hm2b submit` | 只对当前 active 步骤（`submit.js:103-119`：`--step` 必须等于 `current_step_id` 且步骤 `status==='active'`）；gate 拒绝时 `retry_count += 1`、写 `gate rejected` 事件，**不改变 step 状态/不暂停**（`submit.js:260-319`，非阻塞 added step 才 `failed` 并前进）；成功才 `submitted`/`completed` 并清空 current、自动跑后续 shell 步骤（`submit.js:321-350`） | gate 失败后步骤仍 active/running：**修证据后直接再次 `hm2b submit`** 即可；无需改状态 |
| `hm2b resume` | 仅当 run `status==='paused'`；当前步骤 `failed` 时必须带 `--retry`；`--retry` 只把**当前** failed 步骤置 `active` 并追加 `step started`；`retry_count` 不重置（`resume.js:81-116`）。`retry_count` 仅在 `submit` 的 gate 拒绝时递增（`submit.js:264-265`）；非阻塞 added step 被标 `failed`（`submit.js:290`）、runner shell 步骤失败也会置 `failed`（`shell.js:357`） | 用于「暂停后恢复」或「当前失败步骤重试」；**不能重开已 completed 的旧步骤**；不适用于 gate 拒绝后仍然 running 的 cases（直接 submit 即可） |
| `hm2b next` | 只读：run running 且当前步骤 active 时输出下一步提示；否则退出 4（`commands/next.js:1-60`） | 查询「下一步」；不能回退 |
| `hm2b status [--json]` | 状态/重试计数/证据/下一步（`commands/status.js`） | 查看，不推进 |
| `hm2b check [--step ID]` | 只跑 expect.outputs + gate 命令；**不写 state/events，不增加 retry_count**；无 `--step` 用当前 active 步骤（`cli.js:66-69`，`commands/check.js` 顶部注释） | cases/green-compare 的**只读预判**：先 `hm2b check --step cases`/`--step green-compare`，通过后再 `submit`，避免无谓 `retry_count++`；`--step` 仅 `check` 支持，`submit` 只接受当前步骤 |
| `hm2b pause` / `cancel` | pause→paused（当前步骤保留 active）；cancel→cancelled | pause→resume 可回到同一步；cancel 不是恢复 |
| `hm2b run [--new] [--reuse-baseline R...] [--drivers ...]` | 新建 run；`--reuse-baseline` 校验基线是 `atomic-drvport` 且 driver-port 之前步骤（fetch/profile/flash-gate/kernel-build/survey/osapi/target-red/osapi-map/adapt-layer/goal 等，`baseline.js:12-15,55-70`）全部 completed，仅复用这些前置步骤；**不含 driver-port 及之后的 cases/green-compare/closeout** | 已 completed 的 cases 想重做：只能**新 run**（可 `--reuse-baseline R20261222T121645Z-4092ef` 省前置）；新 run 从 driver-port 重走，需重新生成计划/驱动证据/构建/烧录/板测 |
| `diagnose` | 没有 `hm2b diagnose` 命令（`hm2b --help` 命令列表无，`commands/` 无 diagnose.js）；它是 workflow 的 prompt 步骤，gate = `node .drvport/platforms/d21x/checks/gate-diagnose.mjs diagnose`，输出 `.drvport/evidence/diagnose.json` | 运行期异常归类靠 `hm2b status`/`next`/`check` + 读 `events.jsonl`/`state.json`；不是恢复命令。`retry` 字段是失败提示里给的人工命令建议（`cli.js:161-185` 的 `retry` 输出） |
| 直接改 `.hm2b/runs/<id>/state.json` | **不支持**：`loadRun` → `replayDerived(state, events)` 从 `events.jsonl` 重放派生 status/current_step_id/step 状态/retry（`state.js:535-614`），并对漂移进行 repair；状态是事件派生的 | 不要手改 state/events 来「重开步骤」；必须走 submit/resume/新 run |

### 9.2 推荐恢复路径（按场景）

1. **cases 提交被 gate 拒绝（串口/判定失败、缺证据）**：步骤仍 active/running。修复（重测/补证据/修正 `retry-<scenario>.json` 对应的采集）→ 先 `hm2b check --step cases`（可选用，只读预判；注意 gate 可能较慢）→ `hm2b submit`。`retry_count` 会递增属于正常审计；不需要 `--retry`、不需要 `pause`。若需要等待人工/设备，可 `hm2b pause`，之后 `hm2b resume` 回到同一 active 步骤；若期间步骤被标 `failed`（只有非阻塞 added step 或 shell 步骤会），才用 `hm2b resume --retry`。
2. **green-compare gate 拒绝，但 cases 已 completed**：green-compare 是当前 active 步骤 → 修 green-compare 证据/判定（**不要**把 cases 证据改回未完成）→ `hm2b check --step green-compare` → `hm2b submit`。若根因是 cases 证据本身错误/需要补跑：**同 run 不能重开 cases**（submit 只接受 current；resume 只作用于 current failed），只能 `hm2b run --new` 新 run（可 `--reuse-baseline` 复用前置），从 driver-port 重新走并在新 run 重做 cases（或至少在新 run 的 cases/green-compare 链上重采证据）。禁止直接编辑 `.hm2b` state/events。
3. **closeout gate 拒绝**：closeout 当前 active → 修 closeout/终态/证据后 `hm2b submit`；若需要重做之前已 completed 的 build/cases → 新 run。
4. **串口/板测临时失败**：旧 run 的 `cases` 已有 `retry-<scenario>.json` 概念（执行器 `verify.mjs` 生成）但 hm2b 本身状态不变；受支持做法仍是修证据后重新 `submit`（gate 拒绝不前进）；不要修改 `retry_count` 或伪造 PASS。
5. **只读预判（推荐给执行器）**：在 `cases` 阶段把「配对判定/回归」放在 `hm2b submit` **之前**的本地检查（执行器 `verify` 的预判 + `hm2b check --step cases`），避免 gate 拒绝后 `retry_count++` 与污染 events；提交时只提交完整通过证据。

> 注意：`--allow-check-drift <reason>` 仅用于 pack 的 checks 与安装 receipt 不一致时记录 override；`--allow-local-gates` 是 run/check/submit 运行本地 gate 的信任选项；均不改变上面的状态语义。

---

## 10. 真实 SDK 修复优先级（具体到文件/函数）

**P0（先让镜像/证据自洽，否则 38 款验收没有意义）**
1. **H-06 真正入链**（`bsp/artinchip/aic_native_dev.c`/`aic_native_init.c`）：让某处（`main`/`board_init` 或一个被引用的 init 调用）调用 `aic_native_initcall_run()`，并让至少每款 native init 调用 `aic_native_dev_register()`（或改为 driver 自己的 init 注册）；保证 `aic_native_dev_register`、`aic_native_initcall_run`、`__rt_init_aic_*_native_init` 在最终 `d21x.map` 非零地址、`nm` T 符号存在，且 `AIC_NATIVE_DEVICE_INIT` 不再只停留在头文件。当前 `aic_native_dev_find/ioctl` 已链接而 `register/initcall_run` 被 GC，是「有消费外壳、无注册入口」。
2. **替换 compat 转发**：`bsp/artinchip/include/drv/aic_consumer_compat.h` 40 条 `#define aic_* → rt_*` 逐族改为真实 native 实现/直接调用（`aic_native_dev_*` 走刚建立的 H-06 dispatch；pin/i2c/spi/blk/mtd/adc/pwm/watchdog 各族接对应 native API），完成后让 87 个消费文件不再依赖该头；重新扫描 `consumerForbid` 并要求 0 命中；`consume.json` 的 adapter 说明与 `diagnose` 对应条目随之更新。
3. **重做 `integrate` 证据**：删除/停止使用 `logs/integrate/{expected_names.json,registry.txt,init_table.txt,init_probe.c}` fixture；用真实启动日志/运行时 registry dump 替代（或把 integrate 改为不 pass 的步骤/降级），`registry_count` 必须是真实注册数而非 38 预期并集。
4. **RTP 重新入链**：在衍生 defconfig 打开 `CONFIG_AIC_USING_RTP=y`（或直接把 `AIC_USING_RTP` 写进 native defconfig，确保 `select AIC_RTP_DRV`），并解决/绕过 `openharmony-adaptor/adaptor/ui/src/touch_input.cpp` 编译冲突（让触屏走 native RTP 或条件编译）；重新编译/链接，使 `drv_rtp_native.o` 进 map、`test_rtp_native` 注册；刷新 `build.purity_objects`（36 条）与 `ab_coexist`。
5. **恢复被冲突守卫裁掉的外设**：`CONFIG_AIC_USING_CAP0`、`CONFIG_AIC_USING_DVP`、`CONFIG_AIC_USING_GMAC0`、`CONFIG_AIC_SPIENC_QSPI0`（及 `AIC_USING_SPIENC`）需在不触碰 UART0/QSPI0 受保护引脚（`nativeStaticCheck.protectedPins`/`protectedPeripherals`）前提下恢复，或选用不冲突的通道；否则 `cap`（T1）、`dvp/mac/spienc`（T2）只能标为「配置裁掉」，不能算通过；重新编译/链接，使 `drv_cap_native.o`、`drv_dvp_native.o`、`drv_mac_native.o`、`drv_spienc.o` 真正入 map、对应 test 命令注册。
6. **刷新 build 证据**：用最终 ELF 的 `nm` T `__fsym_*` 重算 `ab_coexist`（当前 10 对，不是 13 对），用最终 map 重算 `purity_objects`（31/35 链接，rtp/cap/dvp/mac/spienc 待修）；废弃 15:30 的 `build-elf-strings.txt` 与 `build-ab-coexist-report.txt`（run id 不符）；`--prepare` 前必须能解释 `build.purity_objects` 全部在 map 中。

**P1（逐款闭环与 T1/T3 证据）**
7. **T1 17 款补双侧探针**：按 `assets/driver-batch/plans/<x>.md` 实现 `probe_original`/`probe_native`（真实不同路径、读回+事件；禁止同 API/常量），`DSH_AB_EXPORT(<x>, ...)`；T7 已用真实旧日志验证 5 款 legacy（`dma/psadc/tsen/i2c/rtc`，L1/L2/L3 PASS，`docs/real-migration/native-ab-registrations.json`，见 §13.2）；`pwm` 有单侧状态但缺行为事件，已移出 manifest；其余 T1（含 `wdt`、`display` 等）仍需 probe。注意 `ve/wri` 的结构性问题（§13.2，C0 纯 HAL 收编 → 旧侧无独立 API，需 lead 裁决），不要伪造第二 API 过 T1。
8. **display 残量**：继续 `drv_display_native.c` 的 FB/panel/DSI/RGB/LVDS/video（`-ENOSYS` 的第 930-931 行、注释 21-23 行）；把原版 `drv_fb*`/`drv_de_*`/`drv_lvds*`/`panel_*` 替换为 native 后从 map 移除原版对象，纯度对象覆盖全部 display 对象；T1 补 `test_display`/`test_display_native` 双侧与 L2/L3。
9. **T3 独立变体**：做 `_mini_native` defconfig + `dsh_t3_chain` 探针 + 独立输出/镜像/地图/哈希 + `DSH_MINI_NATIVE_BOOT`/`DSH_CHAIN` 启动读回 + `variant.json`；`qspi/spinand` 可在本板验证（需烧录授权）；`spi/spinor` 需替代板型或标 `PENDING-HW`。
10. **build/cases/green-compare 预判**：执行器在 `hm2b submit` 前用 `verify` 的预判 + `hm2b check --step cases`；`cases` 失败后按 §9 直接修证据重交，不要改状态。

**P2**
11. 把 `build-elf-strings` 改为对最终 ELF 即时生成；`ab_coexist` 改用 `nm` T 符号而非字符串；`purity_objects` 做 map 交叉校验。
12. 面板/汇总显示 `driver-port verified` 与最终 `build verified` 区分（E6）；`deferred`/`hardware_blocked` 不混入 verified。
13. 清理旧 `tmp/` 10 对脚本与 `logs/ab-final` 的历史归属；新 run 不能拿来历不明的 `logs/ab` 其他镜像记录。

---

## 11. 新真实 run 还需要什么（剩余事项）

| 事项 | 现状 | 需要 |
| --- | --- | --- |
| 新 run | 合成 run 仅在 autoloop；旧 run 已 completed | 用插件 `/hm2b-run --reuse-baseline R20261222T121645Z-4092ef`（或 `hm2b run`）新建；确保 baseline 前置步骤完成、平台 snapshot sha 一致；注意副本路径/SDK `.config` 与 git 改动 |
| 烧录授权 / flash-gate | 本轮**无**烧录；旧 `burn.json` 只属旧 run | 用户明确授权后按新 run `flash-gate` 流程；不得把旧 run 的 burn/serial/cases 搬入新 run；COM7/COM5 现状以新 run 查询为准（不要复用旧坐标） |
| 新镜像 | autoloop 最终为 627b4a…（含 4 个对象缺失/H-06 未链/compat 转发） | 先完成 §10 P0 修复再构建新镜像；重新烧录/启动查 `boot_version` |
| mini-native 镜像 | SDK/pack 无；T3 团队在独立副本做构建级变体 | 需要 `_mini_native` defconfig/探针/独立产物；**必须另行烧录/启动采集**才能过 T3 |
| `ab_<x>_a/b` 回调 | 0/38（全部；T1 17 + display + T2 16 源码级已过但不等于 AB） | T7 已用真实旧日志验证 5 款 legacy（dma/psadc/tsen/i2c/rtc，§13.2），其余 T1 需真实 `probe_original/probe_native`（或显式登记/legacy 映射）；`ve/wri` 需先裁决；`build.ab_coexist` 需真实 pass |
| 38 对板测 | 旧 run 10 对 L1；L2/L3 N/A | 新 run `cases`：版本核对 → 逐款 A/B → L2 快照/L3 事件；`green-compare` 全量；`diagnose`；`closeout final=true`（只有全量通过才可） |
| 串口/仪器 | serialhub 在 COM7（本轮未用）；旧板 115200 | 新 run 重新确认端口/心跳；不向旧固件发命令；bench lock；烧录后重连；长耗时/超时重试与断点续测 |
| 硬件限制声明 | 旧 blocked 4 条会被分类器重排 | 新 run 用 `docs/audit/blocked-drivers.suggested.json`（dce=unsupported_in_sdk、spinor=board_variant、spi=board_variant）并去掉软件词；`qspi/spinand` 不列 blocker；面板/closeout 只把结构化硬件 blocker 算作硬件受限 |
| 真板结果 | **0 项新板测**（本轮只做只读审计+副本执行器） | 38 款验收必须由新 run 的 burn/serial/cases/green-compare 证据给出；本轮所有 `verified` 均指 driver-port 源码/对象级 |

---

## 12. 未验证/假设与风险

- **未烧录、未向旧固件发串口命令**；旧 run 的 10 对结果、COM7 旧固件状态只作为历史证据。任何「新镜像可启动/硬件正常」的结论都未在本轮验证。
- `RTP` 与 `touch_input.cpp` 的因果仅来自 `build.json` notes；未重跑 `AIC_USING_RTP=y` 对照（旧 `.config` 已把它关了）。
- `integrate`/`consume` 的「final image includes H-06」自述被 map/ELF 证伪；但 `aic_native_dev_find/ioctl` 为何仍在 ELF（哪条消费路径引用）未逐一追踪（不影响结论：`register/initcall_run` 不在）。
- 执行器 v2 快照是 10:37 从工作区读的（`probes.mjs` 10:36，其他 10:30–10:33）；队友在快照后可能继续改；最终 `pnpm run check` 与最终版实测由 lead/owner 复跑。本轮 `autoloop` 的合成 run 没有执行 `--prepare`、cases、green-compare、closeout、`--mini-native`、`--requeue`；这些只按源码与契约核对，未作为实测结论。
- `blocked-drivers.suggested.json` 的 evidence 路径在 clean-test 已逐个 `test -f` 验证存在；但新 run 若改变目录布局/清理旧 logs，需同步更新。`kind=unsupported_in_sdk`/`board_variant` 需 TS 分类器与执行器 `common.mjs` 同时识别（已核对两边常量一致：`src/drvport/coverage.ts:63`、`assets/driver-batch/common.mjs:115`）。
- T3 的 T3 团队设计（`dsh_t3_chain`、`DSH_MINI_NATIVE_BOOT`、`_mini_native` defconfig）仅据 lead 消息记录，本审计**未**检查/验证 `/root/work/d21x-t3` 的产物；`docs/T3-MINI-NATIVE.md` 由 T3 owner 负责。
- `hm2b` 恢复建议基于 0.3.0 引擎源码与 `workflow.yaml`；未在真实 run 上执行 `resume --retry`/`pause`/`check --step` 实验（避免改动 autoloop 合成状态之外的生产状态；合成 run 只做了静态/只读核对）。如 lead 需要，可在 autoloop 另建独立副本验证 `check --step cases` 行为。

---

## 13. 与 T7 real-migrate 交付的交叉核对（2026-12-24 后段补充）

> 来源：`docs/REAL-PILOT.md`、`docs/real-migration/*`（real-migrate 在 `/root/work/d21x-real` 的独立合成 run；未动 clean-test、未烧录/未发串口）。以下为对账结果；标「未独立复验」的条目沿用其交付，不改变本审计 §1–§12 的结论。

### 13.1 一致项（本审计已独立核实）

- dce/spinor/spi 分类与本审计 §5.7/5.8/5.9、§6 一致：dce=`unsupported_in_sdk`，spinor/spi=`board_variant`；qspi/spinand 硬件在位不隔离、T3 PENDING-HW。
- T7 补充的 d12x 细证据（本审计未逐行复验）：`sys/d12x/Kconfig.chip:484`、`sys/d12x/include/aic_clk_id.h:36`、`aic_hal_clk.c:55`、`aic_hal_reset.c:14`；`sys/d21x/Kconfig.chip` 仅 `AIC_CE_DRV`(605)；`SConscript:493`。这些加强「D21x 无 DCE」结论。
- T7 的 `docs/real-migration/blocked-drivers.json` 与本审计 `docs/audit/blocked-drivers.suggested.json` 都是同 3 个 driver/kind；两份 JSON 的 evidence 路径在 clean-test 全部存在；用真实 TS `classifyBlocker` 实测 6 条均 `hardware:true`（`hardware_blocked`）。任一可复制，差异仅在 evidence 写法/补充路径（本审计版含 `logs/scan`、`purity/halseq` 等）。
- 旧 blocked 分类：T7 用 `common.mjs` 实测同样只有 `spi` 硬件、`dce/spinor/display` 判 software、display 留队；与本审计 `docs/audit/classifier-demo.txt` 一致。
- T3：T7 确认全 SDK 无 `DSH_CHAIN` 代码、缺独立 mini-native 变体/链读回/启动归属；qspi/spinand 硬件在位（`logs/ab-final/spinand/nid-{a,b}.log`，`nid=0x91c891c8`），spinor/spi 硬件不可达；与本审计 §7 一致。

### 13.2 T7 新增/更新（本审计未独立复验，供 lead 定稿引用）

- **T1 legacy 5 款真实旧日志验证**：`dma`、`psadc`、`tsen`、`i2c`、`rtc`，L1/L2/L3 全 PASS（事件为真实计数）；manifest=`docs/real-migration/native-ab-registrations.json`、校验=`validate-legacy.mjs` + `legacy-validation-report.json`（summary 5 drivers/5 probes PASS）；`pwm` 有真实单侧状态但缺行为事件，已移出 manifest；`wdt` 等仍需 probe。
- **T7 合成 run**（`/root/work/d21x-real`，与本审计 `/root/work/d21x-autoloop` 相互独立）：run1 `R20261224T060000Z-real01` `--auto` + 完整 manifest → **24/38 verified**（16 T2 + 5 T1 legacy + 3 T3 源级 `qspi/spi/spinand`），14 needs_author；run2 `R20261224T070000Z-real02` 加结构化 blockers `--review` → **23 verified + 12 needs_author + 3 hardware_blocked（dce/spi/spinor）**；摘要 `docs/real-migration/executor-runs.json`。注意：本审计 §8 的 16/38 是**不含** legacy 登记的默认宏推导结果；加入 T7 manifest 后源码级通过面扩大到 24/38，但 T3 3 款只是源/编译/纯度（仍需 mini-native 与板测），**不等于板测**；`rtp` 在 T7 run 的状态以最终集成为准（本审计未核对）。
- **`ve`/`wri` 结构性问题**：T7 指出 `ve`、`wri` 是 C0 纯 HAL 收编，`aic_drv_ve_native.h:39-55` 的 inline 直接调用 `drv_ve_*`/`hal_ve_probe`，`aic_drv_wri_native.h:46-49` 直接调用 `aic_get_reboot_reason`，旧侧没有独立 API → T1「原/新双侧不同 API」无法诚实满足。本审计抽查两处头文件确认 inline 直通存在。这是合同层需 lead 裁决的问题（C0/T2 例外，或补独立旧侧只读路径），不应通过伪造第二 API 过 T1。
- 执行器实测互补：T7 run1/run2 体现 legacy 显式登记 + 硬件 blocker 在真实数据上的效果（24→23 verified + 3 blocked）；与 §8 的默认宏推导 run 对账。T7 的 run1/run2 与我的 run 使用不同副本/快照版本，最终以集成版复跑为准。

---

## 附录 A：证据索引

| 文件 | 内容 |
| --- | --- |
| `docs/audit/driver-state.tsv` | 38 款完整状态表（tsv，机器可读） |
| `docs/audit/driver-state.json` | 同上 JSON |
| `docs/audit/driver-state-table.md` | 38 款 Markdown 表（与正文 §3.2 同步） |
| `docs/audit/blocked-drivers.suggested.json` | 新 run 最终 blockers 建议（dce/spinor/spi + kind/reason/evidence） |
| `docs/audit/classifier-demo.txt` | 旧 blocked 4 条在真实副本上的分类输出 + 规则行号 |
| `docs/audit/executor-run/v2-review.out` | v2 `--review` 输出（16/38、`[DSH_NEXT]`） |
| `docs/audit/executor-run/v2-auto-{1,2,3,4,8}.out` | v2 `--auto` 迭代（attempts/defer/next） |
| `docs/audit/executor-run/v2-compile-gpio.out` + `compile-gpio.log` | 真实增量编译成功（CC 两个对象） |
| `docs/audit/executor-run/compile-dce.log` / `compile-spinor.log` | SCons 无法构建原厂 `.o` 的真实失败 |
| `docs/audit/executor-run/v2-auto-conflict.out` | 旧版头文件冲突导致 `--auto` exit 1 |
| `docs/audit/executor-run/ledger-after-auto8-and-gpio-compile.json` | 最终 ledger（16 verified / 20 needs_author / 2 deferred） |
| `docs/audit/executor-run/migration-after-gpio-compile.json` | 逐款 issues/purity/hal |
| `docs/audit/executor-run/v1-*.out/.log` | v1 `--review`、touch 无效、内容变更后增量编译成功 |
| `docs/audit/executor-run/old-tmp-cases-ab-manifest.json` | 旧 run 现场 10 对清单（根因证据） |

## 附录 B：autoloop 副本合成 run 的复现命令（节选）

```bash
# 前提：cwd=/root/work/d21x-autoloop（autoloop 副本），已把 native-inventory.json 的 drv_dir 与 tmp/bin/scons 的 ROOT 指到本副本
RUN=R20261224T023800Z-audit2

# 只读 review
node logs/hm2b/$RUN/driver-batch/main.mjs --review

# auto / compile（--auto 首次会尝试 dce/spinor 的原厂对象编译并失败）
node logs/hm2b/$RUN/driver-batch/main.mjs --auto
node logs/hm2b/$RUN/driver-batch/main.mjs --compile

# 内容修改 ready 驱动（示例 gpio）后增量编译
printf '\n/* touch */\n' >> code/luban-lite-d21x/luban/luban-lite/bsp/artinchip/include/drv/aic_drv_gpio_native.h
node logs/hm2b/$RUN/driver-batch/main.mjs --compile

# 状态 / 工作单
node logs/hm2b/$RUN/driver-batch/main.mjs --status --json
```

> 副本 run 的 `.hm2b/latest.json`、`.hm2b/runs/R20261224T023800Z-audit2/{state,platform}.json` 为合成状态，不属于用户原项目；原项目 clean-test 未触碰。`/root/work/d21x-autoloop` 中残留的 `logs/ab-plan/*.md`、`logs/hm2b/R20261224T023000Z-audit1`、`R20261224T023800Z-audit2`、`logs/audit-harness/` 为审计产物，不是验收证据。
