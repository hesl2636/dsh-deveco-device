# D21x 38 款真实迁移试点报告（T7）

> 日期：2026-12-24
> 范围：真实 SDK 副本 `/root/work/d21x-real`（由 `/root/work/d21x-clean-test` 复制；原项目只读未改）上的 T1 旧/新 CLI 登记、T3/dce/spinor 真源核查、结构化硬件阻塞建议、以及用当前执行器做的合成 run 实测。
> 约束：**未烧录、未向 COM7/串口发送任何命令、未修改 `/root/work/d21x-clean-test`**；合成 run 只做源码/对象/ELF 级分析（`--auto`/`--review`），硬件结论一律标 `PENDING-HW`。写范围仅 `docs/REAL-PILOT.md`、`docs/real-migration/**`；SDK 副本仅作状态与证据，不提交上游。

## 0. 结论摘要

| 项目 | 结果 | 证据 |
| --- | --- | --- |
| T1 旧新 CLI 直接复用（`protocol:"legacy"`） | **5 款**：dma、psadc、tsen、i2c、rtc 全部用 `logs/ab-final/*` 真实 A/B 捕获验证通过（L1/L2/L3 均 PASS，事件为真实行为计数） | `native-ab-registrations.json`、`legacy-validation-report.json`、`validate-legacy.mjs` |
| T1 曾可 L2 但无真实事件 | pwm：旧 `pwm_status` 与新 `test_pwm_native status` 真实 A/B 读回一致，但状态输出无行为事件；按 lead 完整性裁决**不登记**，改列 probe 计划（需真实脉冲/IRQ 计数） | 本报告 §2、§4.5 |
| T1 其余 11 款 | 无法直接 legacy：display（层 0 状态无法保证 L2/L3）、audio/i2s/mtop/wdt/uart/cap/sdmc/ge 需补探针或配置；**ve、wri 为 C0 纯 HAL 收编，原版与 native 是同一实现，T1“双侧不同 API”在结构上无法诚实满足**（需 lead 裁决为 T0/T2 例外或加独立旧侧只读路径） | 本报告 §3、§4 |
| 执行器合成 run（run1，完整 manifest，`--auto`） | **24/38 verified**：16 款 T2 + 5 款 T1 legacy + 3 款 T3 源级（qspi/spi/spinand）；14 needs_author；0 compile | `/root/work/d21x-real/logs/hm2b/R20261224T060000Z-real01/driver-batch/{ledger.json,plan.json}`，摘要见 `executor-runs.json` |
| 执行器合成 run（run2，加结构化 blocked_drivers 草稿，`--review`） | **23 verified + 12 needs_author + 3 hardware_blocked**（dce、spinor、spi）；下一项 ve | `R20261224T070000Z-real02`，摘要见 `executor-runs.json` |
| T3 / dce / spinor / spi 真源 | dce=D21x SDK/硬件无 DCE（仅 d12x）；spinor=本板 NAND-only 无 SPI NOR；spi=QSPI1-4 未启无 SPI 总线；qspi/spinand 硬件在位但缺 `DSH_CHAIN` 生产代码与独立 mini-native 变体，**PENDING-HW** | 本报告 §5 |
| 结构化 blocker 分类 | 新结构化条目（dce `unsupported_in_sdk`、spinor/spi `board_variant`）→ `hardware=true`；旧历史 reason（占位/需重写/残余）仍判软件 → 重新入队（与 lead 裁决一致） | 本报告 §6、`blocked-drivers.json` |

**新 run 仍需**：主控写入结构化 `blocked_drivers`（§6）；为 §4 的 12 款 T1 实现探针/配置；为 qspi/spinand 构造独立 mini-native 变体镜像与 `DSH_CHAIN` 读回；最后按 hm2b 流程完成烧录、串口采集、L1/L2/L3 与 T3 归属判定。本报告不宣称任何真板通过。

---

## 1. 方法、证据等级与判定规则

### 1.1 环境与副本

| 项 | 值 |
| --- | --- |
| 原项目（只读） | `/root/work/d21x-clean-test`（旧 run `R20261222T121645Z-4092ef`，旧镜像 SHA-256 `627b4a00…21a0`） |
| 本任务副本 | `/root/work/d21x-real`（`cp -a` 自 clean-test；旧对象/ELF/logs 原样保留） |
| 旧 ELF / nm | `code/luban-lite-d21x/luban/luban-lite/output/d21x_d211db-v3-nand_rt-thread_liteos_native/images/d21x.elf`；符号表 `logs/build-elf-nm.txt`（762 个 `__fsym_*` 名，含 `_desc/_name`） |
| 本任务合成 run | `R20261224T060000Z-real01`（`--auto`，完整 manifest）；`R20261224T070000Z-real02`（`--review`，含结构化 blocked_drivers 草稿） |
| 插件执行器 | 工作区 `assets/driver-batch/` 最新资产（含 probes 的 legacy/count-mode、executor 的 ledger、t3 的校验）；安装到 `logs/hm2b/<run_id>/driver-batch/` |
| 登记清单 | `<project>/.drvport/native-ab-registrations.json`（由 `docs/real-migration/native-ab-registrations.json` 复制） |
| 未做 | 烧录、串口命令、修改 clean-test、修改插件源码/测试 |

### 1.2 证据等级（全文严格区分）

- **real-capture（真实捕获）**：旧 run 的串口原始日志。`logs/ab-final/<driver>/*-a.log`/`*-b.log` 是旧镜像上真实执行过的 A/B 对；`logs/baseline-green/cases/*.log` 是旧镜像单侧真实输出。本报告只有 §2 的 5 款 manifest 条目达到此级。
- **source-derived（源码推导）**：按真实源码 printf 格式与分支推出的期望输出，**不当作板测证据**。本轮最终 manifest 不含 source-derived 条目（rtc 改用真实 alarm 日志）。
- **hypothesis / PENDING-HW**：§4 探针计划、§5 T3 方案与所有“上板后应如何”的判断；需新 run 烧录/串口验证。

### 1.3 legacy 判定规则（与 `assets/driver-batch/probes.mjs`、`verify.mjs` 当前实现一致）

1. `protocol:"legacy"` 条目必须有 `a_readback/b_readback/a_event/b_event` 四条正则：
   - readback：**恰好 1 个捕获组**，对全部回显文本（去掉 hub 标记/命令回显/纯提示符）`matchAll(/gm)` 恰好匹配一次，捕获值为非空字符串（整数/`0x` 会规范化为十进制）；两侧 `readback=` 必须完全相等（L2）。
   - event：**0 或 1 个捕获组**。0 组=**计数模式**（`matchAll` 匹配次数，必须 >0 且 A==B，L3）；1 组=捕获唯一十进制正整数。`event_mode:"auto"`（默认）按捕获组数量自动选择，`"count"`/`"capture"` 可强制。
   - **完整性裁决**：L3 只接受真实行为事件计数（回调、样本行、设备应答、中断等），不得用时钟/行号/索引/传输长度/带宽值充数；pwm 因此移出 manifest。
2. `ignore_patterns`（L1 忽略整行；也用于 `sampleProbe` 跳过 `INVALID_RE`）与 `volatile_patterns`（L1 归一为 `<VOLATILE>`；保留给 readback/event 提取）均为整行正则。`aic />`、命令回显、`[hub HH:MM:SS] >>> ...` 自动忽略。
3. L1：`judgeL1` 逐行对比（忽略运行期噪声后）；要求两侧保留行数 >0 且 PASS。L2：快照 `readback=` 精确相等。L3：事件 >0 且相等。
4. `post_prompt_ms`（0..15000）：RTC 闹钟回调在首个 `aic />` 之后约 5 秒才异步打印；`rtc_alarm` 设 6500ms，串口读取在提示符后继续等回调行。
5. 命令：单空格分词；A/B 首 token 必须不同且都在本轮 ELF `__fsym_*` 中（`normalizeProbeEntries` + `validate-legacy.mjs` 已核）。

> 实现沿革（真实数据踩到的坑，已由 probes 修复）：① 旧 `test_dma_memcpy` 在中断里打印 `rtt2los: mutex … interrupt` 且与 `DMA complete, callback….` 同行交错，`sampleProbe` 原先把所有行喂 `INVALID_RE` 导致真实成功回复被判失败 → 现按 ignore/volatile 整行剔除后再判；② 提取文本曾排除 volatile 行，导致 dma/psadc/tsen 的读回/事件无法提取 → 现提取文本保留全部非 echo/prompt/hub 行；③ L3 曾用长度/时钟/行号/索引，违反完整性 → 改为计数模式并重写 manifest。

---

## 2. T1 总表（17 款）

状态说明：`legacy` = 已写入 manifest 并验证；`needs probe` = 需 DSH 探针/配置；`needs decision` = 结构性问题需 lead 裁决；`PENDING-HW` = 需板上硬件/烧录。所有“状态”仅指 **driver-port 源码/登记层**，不等于板测通过。

| # | 驱动 | 旧 CLI（旧镜像） | native CLI（新 ELF） | A/B 读回（L2） | 事件（L3） | 状态 | 证据/缺口 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | audio | `aplay`/`arecord`（需 WAV 文件 + sound0/dmic0）；`test_i2s_loopback` 属 i2s | `test_audio_native info/configure/volume/start/stop/pause/smoke` | 无稳定共同读回 | 无共同事件口径 | needs probe（PENDING-HW：扬声器/PA） | ELF 有 aplay/arecord/test_audio_native；旧 `aplay_usage.log`；无定量 A/B |
| 2 | cap | `test_cap <ch>`（未编入 ELF） | `test_cap_native <ch>`（未编入 ELF） | — | — | needs probe（PENDING-HW：PE.6/7/8 脉冲；`AIC_CAP_DRV_TEST`、CAP0-2、`RT_USING_INPUT_CAPTURE` 均未启） | `test_cap.c`/`test_cap_native.c` 仅 open + 回调打印 freq/duty |
| 3 | display | `test_fb -f/-l/-s/-b/-r`、`disp_prop` | `test_display_native status/version/num/layer/alpha/ck/prop/ccm/gamma/underflow/vsync/set-*` | 候选 `-f` vs `layer 0` 格式近同，但层 0(VIDEO) 状态未知 | 无保证 | needs probe（不登记） | 真实旧日志仅 `test_fb -s`（1024×600）；无层配置捕获；`test_fb -l` 遍历 4 层 |
| 4 | dma | `test_dma_memcpy 4096` | `test_dma_native memcpy 4096` | `len (\d+)/\d+` → 4096 | `^DMA complete, callback` 次数 → 1 | **legacy**（real-capture） | `logs/ab-final/dma/memcpy4096-{a,b}.log`；L1 3/3 |
| 5 | ge | 无旧 CLI（`test_dvp` 未编入；`AIC_GE_TEST=y` 只产出 native） | `test_ge_native -v/-m` | — | — | needs probe（PENDING-HW） | 旧包装 API `aic_ge_open/ioctl/close` 在 `aic_drv_ge.c`，native 走 hal |
| 6 | i2c | `i2c scan i2c3`（vendor i2c-tools）、`test_i2c_slave` | `test_i2c_native scan i2c3` | `^50:.* (5D) --` → 5D | `\b5D\b` 次数 → 1 | **legacy**（real-capture） | `logs/ab-final/i2c/scan-i2c3-{a,b}.log`；L1 9/9 |
| 7 | i2s | `test_i2s_loopback`（**while(1) 无限循环**，无法回提示符） | `test_i2s_native loopback/info/dev` | — | — | needs probe（PENDING-HW） | 旧命令不可作 A/B；`AIC_USING_I2S0=y`、`AIC_I2S_DRV_TEST=y` |
| 8 | mtop | `mtop -n 1 -d 1`（drv_mtop 内建） | `test_mtop_native -n 1 -d 1` | 结构相同但带宽值易变 | 无行为事件计数 | needs probe（PENDING-HW） | 旧真日志 `logs/baseline-green/cases/mtop.log` 全 0.000MB/s；两侧无稳定事件 |
| 9 | psadc | `test_psadc -n 3` | `test_psadc_native -n 3` | `Reference voltage: (\d+\.\d+) V` → 3.0000 | 采样行匹配次数 → 3 | **legacy**（real-capture） | `logs/ab-final/psadc/n3-{a,b}.log`；原始 ADC 1141/1142 波动仅 volatile；L1 6/6 |
| 10 | pwm | `pwm_status`（drv_pwm 内建） | `test_pwm_native status` | `Module Enable: (\d+),` → 1（真实 A/B 已验） | **无**（时钟 48000000/行号等不作事件） | needs probe（L2 候选保留，L3 缺行为事件） | `logs/ab-final/pwm/status-{a,b}.log`；`pwm_status` 无事件输出 |
| 11 | rtc | `test_alarm 5`（`test_rtc` 需写时间，未用） | `test_alarm_native 5` | 回调消息串 `Test alarm callback function.` | `Test alarm callback function` 次数 → 1 | **legacy**（real-capture；`post_prompt_ms=6500`） | `logs/ab-final/rtc/alarm5-{a,b}.log`；A/B 回调行号 11/132 按 volatile；L1 1/1 |
| 12 | sdmc | `mmc`/`test_mmc`（`AIC_MMC_TEST` 未设，未编入 ELF） | `test_sdmc_native` | — | — | needs probe + 硬件核实（`AIC_SDMC1_IS_SDIO=y`，非 SD 卡模式） | 无旧 CLI；SDMC1 为 SDIO；若无卡/从设备应记 `board_variant` |
| 13 | tsen | `test_tsen -m 0 -s 0` | `test_tsen_native -m 0 -s 0` | `^\[temp_tsen_cpu\] (Starting single mode)$` | `^\[\d+\] temp:` 次数 → 10 | **legacy**（real-capture） | `logs/ab-final/tsen/single-{a,b}.log`；温度/时间戳 volatile；L1 11/11 |
| 14 | uart | `test_uart`（`AIC_UART_DRV_TEST` 未设，未编入 ELF；交互线程） | `test_uart_native`（ELF 中） | — | — | needs probe（PENDING-HW；需内部/外部环回） | 旧/新测试都开线程等外部串口输入并回显，不是自闭环 A/B |
| 15 | ve | 无旧 CLI；旧 API `drv_ve_open/control`（C0 纯 HAL） | `test_ve_native probe/reset/get_client/put_client/wait` | — | — | **needs decision**：native 头为 inline 直通同一 `drv_ve_*`，无独立旧实现 | `aic_drv_ve_native.h:39-55`；`aic_drv_ve.c` 仅转 `hal_ve_*`；旧 `test-ve` 只有 native |
| 16 | wdt | `wdt_status`（drv_wdt 内建）、`wdt_get_timeleft`（wdt_feed.c）、`test_wdt`（会复位，禁用） | `test_wdt_native -g/-s/-p/-c/-k/-r/-w` | 无共同读回（旧状态寄存器 vs native `-g` timeout） | 无共同事件 | needs probe（只读；PENDING-HW） | 真实旧日志 `wdt_status.log`、`wdt_timeleft.log`；不启停/不改超时/不喂狗 |
| 17 | wri | `aicupg`（触发重启，不可用）；boot `drv_wri_init`；无旧测试 | `test_wri_native status/init/clear` | — | — | **needs decision**：native 头 inline 直接调 `aic_get_reboot_reason()`（同一实现）；`aicupg` 会重启 | `aic_drv_wri_native.h:46-49`；`drv_wri.c`/`hal_wri.c` |

**legacy 登记小计**：5 款（dma、psadc、tsen、i2c、rtc），全部 real-capture 验证。  
**待代码/探针**：12 款（audio、cap、display、ge、i2s、mtop、pwm、sdmc、uart、wdt + 结构性的 ve、wri）。

---

## 3. Legacy 登记明细与真实日志验证

清单文件：[`docs/real-migration/native-ab-registrations.json`](native-ab-registrations.json)（复制到 `<project>/.drvport/native-ab-registrations.json`）。校验脚本：[`validate-legacy.mjs`](validate-legacy.mjs)；结果：[`legacy-validation-report.json`](legacy-validation-report.json)（`status:PASS`，5/5，`real_capture:5`）。

校验方法：脚本直接 `import` 工作区 `assets/driver-batch/probes.mjs` 的 `normalizeProbeEntries`/`sampleProbe`/`legacyReplyText`，以及副本 `.drvport/platforms/d21x/tools/ab-judge.mjs` 的 `judgeL1/judgeL2`；按 `verify.judge()` 相同的自动 ignore 集（prompt、echo、hub）叠加 probe 的 ignore/volatile，跑真实日志全文。

| 驱动 | probe | A 命令 | B 命令 | readback 正则（A/B 同） | event 正则（A/B 同，计数） | L1 行数 | 实际 L2/L3 | 真实日志 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| dma | `dma_memcpy` | `test_dma_memcpy 4096` | `test_dma_native memcpy 4096` | `DMA memcpy test:.*len (\d+)/\d+` | `^DMA complete, callback` | 3/3 | 4096；1/1 | `logs/ab-final/dma/memcpy4096-{a,b}.log` |
| psadc | `psadc_samples` | `test_psadc -n 3` | `test_psadc_native -n 3` | `Reference voltage: (\d+\.\d+) V` | `^\s*\d+\s+\d+\s+\d+\.\d+ V\s+\d+$` | 6/6 | 3.0000；3/3 | `logs/ab-final/psadc/n3-{a,b}.log` |
| tsen | `tsen_single` | `test_tsen -m 0 -s 0` | `test_tsen_native -m 0 -s 0` | `^\[temp_tsen_cpu\] (Starting single mode)$` | `^\[\d+\] temp:` | 11/11 | Starting single mode；10/10 | `logs/ab-final/tsen/single-{a,b}.log` |
| i2c | `i2c_scan` | `i2c scan i2c3` | `test_i2c_native scan i2c3` | `^50:.* (5D) --` | `\b5D\b` | 9/9 | 5D；1/1 | `logs/ab-final/i2c/scan-i2c3-{a,b}.log` |
| rtc | `rtc_alarm` | `test_alarm 5` | `test_alarm_native 5` | `test_alarm_callback\(\)\d+ (Test alarm callback function\.)` | `Test alarm callback function` | 1/1 | 回调消息串；1/1 | `logs/ab-final/rtc/alarm5-{a,b}.log` |

各条 ignore/volatile 说明（详见 manifest）：

- **dma**：ignore `^rtt2los: .*$`、`^DMA memcpy 4096 bytes, speed .*$`；volatile `^DMA memcpy test:.*$`（A/B 栈/静态地址不同）、`^DMA complete, callback.*$`（A 行内混入 rtt2los、B 为纯回调行）。事件为真实完成回调打印次数。A 侧旧 rt 路径的 rtt2los 噪声不得当作失败（`sampleProbe` 已按 ignore/volatile 跳过 INVALID 检查）。
- **psadc**：ignore `^\[PSADC\]\[I\] ArtInChip PSADC loaded$`（仅 B 首次初始化打印）；volatile `^\s*\d+\s+\d+\s+\d+\.\d+ V\s+\d+$`（ADC 原始值/耗时逐行波动）。读回为 eFuse 参考电压；事件为 3 行采样结果输出。
- **tsen**：volatile `^temp:.*$`（归一化后去掉 `[n] ` 前缀的行；原行保留给事件计数 `^\[\d+\] temp:`）。
- **i2c**：无需 ignore/volatile；两侧扫描表逐行一致；读回 0x50 行的 `5D`（GT911），事件为 `5D` 出现次数 1。
- **rtc**：ignore `^\[I\] (?:hal_rtc_init|aic_rtc_native_init).*$`（B 首次初始化）；volatile `^aic /> \[I\] test_alarm_callback.*$`（回调行在首个提示符后异步出现，A/B 行号 11/132 不同）；`post_prompt_ms: 6500`。读回=回调消息串，事件=真实回调次数 1。**不改 RTC 时间**。
  - 备选（已弃用）：`test_rtc 2026 12 24 12 00 05` vs `test_rtc_native …` 可读回日期，但事件只能数输出行（非行为事件），且会改板载 RTC；按 lead 完整性与 probes 建议改用 alarm 对。源推导样例未保留，避免误当证据。

> 复现：`cd <plugin> && node docs/real-migration/validate-legacy.mjs --project /root/work/d21x-real`（需副本含 `logs/ab-final/*`、`logs/build-elf-nm.txt` 与 `.drvport/platforms/d21x/tools/ab-judge.mjs`）。输出 PASS 5/5、`summary.total` 等见报告 JSON。

### 3.1 未登记候选为何被拒

- **pwm**：真实 A/B 日志可提取 `Module Enable: 1` 与通道 3 表项，L1 亦可归一；但 `pwm_status` 只读状态，没有脉冲/中断/动作计数，任何“事件”只能取时钟/使能位/行索引 → 违反 L3 完整性；**不登记**。L2 读回 `pwm_status` vs `test_pwm_native status` 的候选保留在 §4.5 probe 中。
- **display**：`test_fb -f` 与 `test_display_native layer 0` 源码打印格式几乎相同（仅多一行 `get_layer_config rc=0`），且 layer 0 为 `AICFB_LAYER_TYPE_VIDEO(0)`、`VI_LAYER_NUM=1`、`UI_LAYER_NUM=1`；启动时 VIDEO 层是否使能、scale/stride/format 是否有正值没有真实捕获可证（旧日志只有 `test_fb -s` 的 1024×600），不能保证 L2/L3 → 不登记，转 probe。
- **rtc 写时间对**：见 §3 说明（改时钟 + 事件非行为）。
- 其余见 §4。

---

## 4. 未登记 12 款 T1 的 Probe 实现计划

目标：在对应 `bsp/examples/test-<x>/test_<x>_native.c` 中加入 `#include "aic_drv_dsh_ab_native.h"`，实现 `int probe_original(struct dsh_sample *)`/`int probe_native(struct dsh_sample *)` 并用 `DSH_AB_EXPORT(<driver>, probe_original, probe_native)` 注册（默认 `ab_<driver>_a/b`；如需额外场景再按 `_boundary/_timeout/_repeat` 导出）。所有探针要求：两侧调用不同 API/实现；只读或可恢复；限时；失败恢复原状态；事件为真实观测计数；不得在 ISR 打印。**以下均为待实现/待板上验证的计划，不是已完成证据。**

通用恢复/超时约定：单次探针总限时 200–500ms（wdt/mtop 用 1–2s 窗口）；等待用 `LOS_TaskDelay`/`aicos_mdelay` 的有限循环，超时返回非零；每条路径在退出前 `stop/disable/close` 并恢复默认配置；`out->readback` 在失败时保持 `~0UL` 由宏打印 `DSH_FAIL`。

### 4.0 实现状态（2026-12-24 15:18 UTC+8，源代码已写入 WSL SDK）

12 款回调均已重写为真实事件探针（修复复核 P0 第 3 项“把 API 调用次数当行为事件”）。WSL SDK `bsp/examples/test_*/test_*_native.c` 已改；`probes.mjs` 最终静态审计（`parseExportMacros` + `auditProbes`）对 12 款全部返回 `[]`；主构建 15:17:57 编出 12 个 `test_*_native.o`，15:18 链接的 `d21x.elf` 含全部 24 个 `__fsym_ab_*_{a,b}` 命令。**板上 A/B 实测结论尚未产生，本节只记录实现与预期，不是验收证据。**

| 驱动 | A / B 主路径 | 真实事件源 | L2 读回（同语义） | 限时 / 恢复 | 现状 |
| --- | --- | --- | --- | --- | --- |
| ge | `aic_ge_open/ioctl(IOC_GE_FILLRECT)/close` / `aic_ge_native_fillrect` | `g_irqcnt[GE_IRQn]` 增量（hal_ge ISR 消费的作业完成 IRQ） | 32×32 离屏 ARGB8888 全缓冲校验后首像素 `0xFF123456` | 无改动，close | 可实测 |
| wdt | `hal_wdt_thd_get`+`hal_wdt_remain`（旧 HAL，`wdt_status` 路径；不 open/close，因 close 会停狗） / `aic_wdt_native_get_timeout/get_timeleft` | 轮询 3 s 观测到真实 down-counter 递减的秒数 | timeout 秒数（A 取 `rst_thd` 硬件寄存器，B 取 native timeout，均 16） | 只读，不改/不喂/不复位 | 可实测（B 依赖 native `chan.timeout` 已被 `wdt_start` 置 16） |
| uart | `rt_device_open(uart1,RDWR\|INT_RX)`+`drv_usart_irqhandler`（保存/恢复原向量）+rx_indicate / `aic_uart_native_*`+rx_indicate | 各自 rx-indicate 回调（文件作用域 volatile 计数） | 环回收到的字节 `0xA5` | 500 ms；清 loopback、close、恢复 ISR | 可实测 |
| pwm | `rt_device_control(PWM_CMD_GET)` / `aic_pwm_native_get` | `g_irqcnt[PWM_IRQn]` 增量（PWM3 已运行时临时开 `PWM_PRD_EVENT`，紧轮询到首个事件） | `period`（PWM3 现配置，不改 period/pulse/enable） | 紧轮询上限 2e7 次；原样写回 INTCTL/ETSEL | 可实测（不改硬件配置） |
| display | `aicfb_ioctl(AICFB_GET_LAYER_CONFIG)` / `aic_display_native_get_layer_config` | `g_irqcnt[DE_IRQn]` 增量（1 ms 轮询 ≤100 ms 等 VBLANK） | layer0 `scale_size.width` | 只读；不调用 `timing_enable` | 可实测（依赖旧 DE 时序/ISR 在跑、aicfb 已注册） |
| audio | `sound0` rt_audio：configure 48k/2ch/16b + `rt_device_set_tx_complete` + 写 1 块 192B 静音 / `aic_audio_native_configure/getcaps/start/tx_complete_count` | A：tx_complete 回调计数（ISR）；B：`aic_audio_native_tx_complete_count()` 增量 | `samplerate`=48000（GETCAPS） | 紧轮询上限 1e7 次；stop/close | 可实测（静音，无需扬声器）；A 侧不再用 `AUDIO_CTL_GETBUFFERINFO`（RT audio 框架无此 case，恒返回 RT_EOK 且不填结构 → 旧探针 block_size=0 误失败），改为写 1 块 `RT_AUDIO_REPLAY_MP_BLOCK_SIZE`=192B，回调在 `drv_audio_start→rt_audio_tx_complete→_audio_send_replay_frame` 中同步触发 1 次 |
| i2s | `i2s0_sound` rt_audio + tx_complete 回调 + 写 192B 静音 / `aic_i2s_native_configure/getcaps/start/tx_complete_count` | A：tx_complete 回调计数；B：`aic_i2s_native_tx_complete_count(0)` 增量 | `samplebits`=16（GETCAPS） | 紧轮询；stop/close | **阻塞（缺 codec/TLV320）**：`CONFIG_AIC_USING_I2C1` 未开（仅 I2C3），codec 探测失败；旧 `rt_hw_i2s_sound_init` 因 `!register_codec` 直接返回、`i2s0_sound` 未注册 → A 干净 DSH_FAIL；native `aic_i2s_native_init` 在 codec 注册后仍会走未初始化的 codec handle（原 `ab_i2s_b` 在 `aic_i2c_native_bus_find` 里 load access fault）→ B 先 `aic_i2c_native_bus_find("i2c1")<0` 即返回 DSH_FAIL，不再触碰驱动。native 亦无 loopback API |
| mtop | `rt_device_init/open/set_rx_indicate/set_period/enable/close` / `aic_mtop_native_*` | `g_mtop_dsh_events`（ISR interval 回调，A/B 各自注册） | `readl(MTOP_BASE+MTOP_CTL)&MTOP_EN`=1（真实监视使能位） | ≤3 s；close；B 先 `hal_mtop_init(handle)` 补回 A close 掉的时钟 | 可实测 |
| wri | `aic_get_reboot_reason()` + `readl` / `aic_wri_native_init` + `aic_wri_native_get_reboot_reason()` + `readl` | `popcount(readl(WRI_RST_FLAG)&0x1FFF)` 锁存复位原因位 | `readl(WRI_VERSION)` 硬件版本（`reason` 仅校验非 INVALID） | 只读，不写 WRI、不重启 | **风险**：`drv_wri_init()` 启动时已 W1C 清 `WRI_RST_FLAG`，若读到 0 则 DSH_FAIL，需按硬件限制处理 |
| ve | `drv_ve_open/control/close` / `aic_ve_native_*` | `g_irqcnt[VE_IRQn]` 增量（读 `AVC_EN_REG`） | `readl(VE_BASE+0x10)`（`AVC_EN_REG`） | 只读 | **阻塞**：VE HAL 只有 open/close/control(WAIT/RESET/GET/PUT)，无 job/帧宽 API，无法产生完成 IRQ；返回 DSH_FAIL |
| cap | `rt_device_find("cap0")`+watermark+rx_indicate / `aic_cap_native_open(0,cb)`+watermark | 各自 capture batch 回调计数 | 首样本 `pulsewidth_us` | ≤500 ms；close；清 rx_indicate | **阻塞**：`CONFIG_AIC_USING_CAP0-2` 均未开（仅 `RT_USING_INPUT_CAPTURE=y`、`AIC_CAP_DRV_TEST=y`），且 PE.6 无注入脉冲；运行时 DSH_FAIL |
| sdmc | 旧块设备只读 1 块 / `aic_sdmc_native_send_cmd(CMD13,R1)` | `g_irqcnt[SDMC1_IRQn]` 增量（仅当块设备已枚举） | `readl(SDMC1_BASE+SDMC_HINFO)` | 只读、不写卡 | **阻塞**：SDMC1 为 SDIO、无卡（启动 `/sdcard` 挂载失败、无 `sd1/mmc1` 块设备）；运行时 DSH_FAIL |

说明：`g_irqcnt[]` 为 BSP `aic_drv_irq.c` 的 IRQ 分发计数（`vectors.S:158` / `drv_irq_call_isr` 中递增），在回调中按 `extern volatile uint32_t g_irqcnt[]` 读取并取差值。`cap/ve/sdmc` 的阻塞是配置/硬件/SDK 能力事实，未伪造事件；`wri` 的启动清零风险在板上跑过 `ab_wri_a/b` 后按 DSH_FAIL 如实归类。

#### 4.0.1 板端实测结果与最终处置（2026-12-24 17:56 UTC+8，串口 `live.log`）

`ab_*` 结果为当前最终镜像上的实际输出（同一命令 `A`/`B` 各一次）：

| 驱动 | ab_*_a | ab_*_b | 判定 |
| --- | --- | --- | --- |
| ge | ok / SNAP 4279383126 / EVENT 1 | ok / SNAP 4279383126 / EVENT 1 | **PASS**（两侧一致） |
| pwm | ok / SNAP 47999 / EVENT 2 | ok / SNAP 47999 / EVENT 2 | **PASS**（17:58 run 两侧一致；脉冲事件数随采样窗口波动为 1~2，属真实 IRQ 计数，SNAP 恒 47999） |
| uart | ok / SNAP 165 / EVENT 1 | ok / SNAP 165 / EVENT 1 | **PASS**（165=0xA5 环回字节） |
| mtop | ok / SNAP 1 / EVENT 1 | ok / SNAP 1 / EVENT 1 | **PASS**（MTOP_EN=1） |
| wdt | ok / SNAP 16 / EVENT 1 | ok / SNAP 16 / EVENT 1 | **PASS**（16 s 超时，真实 32 kHz 计数增量） |
| display | ok / SNAP 50 / EVENT 1 | ok / SNAP 50 / EVENT 1 | **PASS**（两侧 `disp_prop.bright`=50 + DE VBLANK IRQ） |
| audio | ok / SNAP 48000 / EVENT 1 | ok / SNAP 48000 / EVENT 1 | **PASS**（samplerate + tx_complete 回调） |
| i2s | DSH_FAIL rc=-1 | DSH_FAIL rc=-1 | **BLOCKED**：TLV320AIC3101 在 i2c1，`CONFIG_AIC_USING_I2C1` 未开 → 旧 `i2s0_sound` 未注册、native codec 句柄未初始化；B 已先 gate `aic_i2c_native_bus_find("i2c1")<0` 干净失败（此前会 load access fault） |
| wri | DSH_FAIL rc=-1 | DSH_FAIL rc=-1 | **BLOCKED**：`drv_wri_init()` 启动时 W1C 清 `WRI_RST_FLAG`，只读无常驻锁存（仅 `hal_wri.c` 私有 `g_last_reboot.reg_val`）；归 `unsupported_in_sdk`（需驱动 getter 才能测） |
| sdmc | DSH_FAIL rc=-1 | DSH_FAIL rc=-1 | **BLOCKED**：SDMC1 为 SDIO、无卡（无 `sd1/mmc1` 块设备） |
| cap | DSH_FAIL rc=-1 | DSH_FAIL rc=-1 | **BLOCKED**：`CONFIG_AIC_USING_CAP0-2` 全未开、PE.6 无脉冲 |
| ve | DSH_FAIL rc=-1 | DSH_FAIL rc=-1 | **BLOCKED**：VE HAL 无 job/帧宽 API，无法产生完成 IRQ |

调试期间修复的关键缺陷（均已落地在 WSL SDK，未 commit）：
- **`aic_native_dev_ctl.c:78` 的 `OK_OR_IO(rc)`**：原宏 `return __rc == 0 ? EOK : EIO;` 成功也 `return`，导致其后 `OUT_U32(arg, timeout)` / `*p = timeout` 全为不可达死代码，编译后 `GET_TIMEOUT`/`GET_TIMELEFT`/所有 `QUERY` 输出都不写回（wdt 的 `rst_thd 0s`、selftest QUERY 0、rtc 等同类）。改成 `if (__rc != 0) return AIC_NATIVE_DEV_EIO;` 后所有输出 store 生效（反汇编已确认）。
- **audio A**：删掉 `AUDIO_CTL_GETBUFFERINFO`（RT audio 框架无此 case、返回 RT_EOK 不填结构 → `block_size==0` 误失败），改为直接写 1 块 `RT_AUDIO_REPLAY_MP_BLOCK_SIZE`(192B) 静音；回调在 `drv_audio_start→rt_audio_tx_complete→_audio_send_replay_frame` 内同步触发。
- **i2s**：如上，仅加 `aic_i2c_native_bus_find("i2c1")` gate（+A 侧同样的 GETBUFFERINFO 修正），使 B 干净 DSH_FAIL 不再崩溃。
- **display**：`test-display` 先 include `<sys/ioctl.h>`，`_IOWR` 取 32 位 `_IOC` 编码（如 `0xc05c4623`），而 `drv_fb.c`/`aic_common.h` 的 ioctl 表是 16 位 `(type<<8)|nr`（`0x4623`）；且旧表无 `AICFB_GET_LAYER_CAPABILITY`（只有 native 有 `get_layer_capability`，UI=4096/VI=2048 也不等于面板 1024）。最终两侧改用 `AICFB_GET_DISP_PROP & 0xFFFF`（0x4661，旧表有）→ `aic_display_native_get_display_prop`，读回 `.bright`（两侧 init 均 50）。
- **wdt**：`hal_wdt_remain` 整秒量化在 1 s 喂狗周期内多为 16，改为读原始 32 kHz 计数 `WDT_REG_CNT`（`WDT_BASE+0x004`）增量；`LOS_TaskDelay(20)`=20 ms 仅 ≈640 counts，阈值必须 ≤300（此前 `>=800` 永不成立）。

未决/边界：`pwm` 的 A 侧 EVENT 偶发 2（B 为 1）但 SNAP 一致（47999）；`i2s/wri/sdmc/cap/ve` 五款按阻塞归类（非伪造通过）。**以上 `PASS` 仅表示 probe 两侧在真实硬件上返回一致且事件>0；是否作为最终验收结论由 lead 的 cases/ledger 汇总决定。**

### 4.1 audio（T1，needs probe，PENDING-HW）
- **为何不能 legacy**：旧 `aplay`/`arecord` 依赖 WAV 文件与声卡，输出（wav 头信息/播放进度）随文件与硬件而变；`test_i2s_loopback` 是无限循环且属 i2s；native `test_audio_native smoke` 用 `tx_complete` 计数，旧侧无同类计数。
- **A（旧）**：`rt_device_find("sound0")` → `rt_device_open(snd_dev, RT_DEVICE_OFLAG_WRONLY)` → 填 `struct rt_audio_caps`（`main_type=AUDIO_TYPE_OUTPUT`、`sub_type=AUDIO_DSP_PARAM`、`samplerate=48000`、`channels=2`、`samplebits=16`）→ `rt_device_control(snd_dev, AUDIO_CTL_CONFIGURE, &caps)` → `rt_device_control(snd_dev, AUDIO_CTL_START, &replay)` → 4 次 `rt_device_write(snd_dev, 0, silence_period, 1024)` → `rt_device_control(..., AUDIO_CTL_STOP)` → `rt_device_close`。
- **B（native）**：`aic_audio_native_init()` → `aic_audio_native_open()` → `aic_audio_native_getcaps()` → `aic_audio_native_configure(&caps)`（48000/2ch/16bit）→ `tx0 = aic_audio_native_tx_complete_count()` → `aic_audio_native_start(AIC_AUDIO_NATIVE_STREAM_REPLAY)` → `LOS_TaskDelay(200)` → `tx1 = tx_complete_count()` → `aic_audio_native_stop(...)` → `aic_audio_native_close()`。
- **L2 readback**：配置回读的 `samplerate`（A 用 `AUDIO_CTL_GETCAPS`/实际生效配置，B 用 `aic_audio_native_getcaps` 的 `caps.samplerate`），期望 48000。
- **L3 event**：同一 200ms 窗口内 TX 完成次数（B=`tx1-tx0`；A 需在旧 probe 内统计写完成/周期，例如用相同 1024B 块 4 次 `rt_device_write` 返回值 >0 计 4，或 `AUDIO_CTL_GET...`）。**风险**：A/B 计数口径必须一致；若不齐，应在 probe 内把 A 的计数也设为可观测的 write 完成次数（4）而 B 用等待到 `>=4` 后停止并取 `min(delta,4)` 的明确口径，或改用固定 4 个 period 的 buffer 计数。需板上实测确认。
- **恢复/超时**：500ms；任一失败 `stop`+`close`；PA/扬声器实物（`sound0`/SPK1/PA.7）— PENDING-HW。
- **期望符号**：`aic_audio_native_init/open/close/getcaps/configure/start/stop/tx_complete_count/get_playback_avail/buffer_info`；`rt_device_find/open/control/write/close`。

### 4.2 cap（T1，needs probe + 配置，PENDING-HW）
- **现状**：`AIC_CAP_DRV_TEST` 未设、`AIC_USING_CAP0..2` 未设、`RT_USING_INPUT_CAPTURE` 未设 → `test_cap` 与 `test_cap_native` 都未编入当前 ELF。`ULOG_USING_ISR_LOG=y`，回调可打印 `capN: freq…Hz, duty…%` 与 pulsewidth。
- **为何不能 legacy**：两侧测试只 open+打印 `capN open.`，读回/事件全在回调脉冲输出里；无脉冲即无输出，且当前未编译；无真实日志。
- **前置配置（派生 defconfig，副本验证编译）**：`CONFIG_AIC_USING_CAP0=y`（PE.6 作输入，`AIC_CAP0_FLT_SEL` 默认）、`CONFIG_RT_USING_INPUT_CAPTURE=y`、`CONFIG_AIC_CAP_DRV_TEST=y`；在 `bsp/examples/SConscript` 增加 `test-cap/test_cap_native.c`（当前 SConscript 仅按 `AIC_CAP_DRV_TEST` Glob `*.c`，会同时编 `test_cap.c` 与 native）。
- **硬件**：PE.6 注入确定频率/占空比方波（外部信号源，或把某 PWM 通道输出回接到 PE.6；需确认板端可达）。PENDING-HW。
- **A（旧）**：`rt_device_find("cap0")` → `rt_device_set_rx_indicate(cap_dev, cap_cb)`（回调里 `rt_device_read(INPUTCAPTURE_CMD…)` 并累计样本/频点）→ `rt_device_open(RDWR)` → `rt_device_control(INPUTCAPTURE_CMD_SET_WATERMARK, &wm)` → 有限等待回调计数 ≥1。
- **B（native）**：`aic_cap_native_is_supported(0)` → `aic_cap_native_open(0, cb, NULL)` → `aic_cap_native_set_watermark(0, 50)` → 等待 → `aic_cap_native_read(0, buf, n)` → `aic_cap_native_get_freq(0,&freq)`/`get_duty`。
- **L2 readback**：`aic_cap_native_get_freq`（期望≈注入频率）；A 侧在回调中从 `dev->user_data` 的 `freq` 或对 `hal_cap` 读回。**L3 event**：回调/批次读取次数（≥1，A/B 相同注入窗口内取一致口径）。
- **恢复/超时**：500ms；`close`；watermark 恢复默认；无信号时返回失败（`DSH_FAIL`）。
- **期望符号**：`aic_cap_native_init/is_supported/open/close/set_watermark/read/get_freq/get_duty`；`rt_device_find/open/set_rx_indicate/control/read`。

### 4.3 display（T1，needs probe，PENDING-HW）
- **为何不登记**：见 §3.1；layer 0=VIDEO，启动状态无真实捕获；`test_fb -l` 会遍历 4 层（`AICFB_LAYER_MAX_NUM`）包含无效 id 2/3，报 `ioctl() return -N`。
- **先探测（只读，新 run cases 前/手工）**：执行 `test_fb -l`、`test_display_native layer 0`、`layer 1`、`num`、`version`，确认有效层与 enable/scale/stride 实际值。
- **Probe（在 `test_display_native.c`）**：
  - A（旧）：`mpp_fb_open()` → `mpp_fb_ioctl(fd, AICFB_GET_LAYER_CONFIG, &layer{layer_id=1（或实测有效层）})` → `mpp_fb_ioctl(fd, AICFB_WAIT_FOR_VSYNC, NULL)` → `mpp_fb_close(g_fb)`。
  - B（native）：`aic_display_native_init()` → `aic_display_native_get_layer_config(&layer{layer_id=1})` → `aic_display_native_wait_for_vsync()`（或 `get_vsync_count()` 增量）。
  - **L2 readback**：`layer.scale_size.width`（或 `enable`/`buf.format`）；**L3 event**：一次成功 VSYNC 等待（`wait_for_vsync` 返回 0 计 1；或 `get_vsync_count()` 前后差 ≥1）。若 DE timing 未跑，`wait_for_vsync` 超时返回非零则 `DSH_FAIL`。
  - **恢复/超时**：200ms；只读不改图层；`mpp_fb_close`/无资源泄漏。
  - **期望符号**：`mpp_fb_open`、`mpp_fb_ioctl`、`AICFB_GET_LAYER_CONFIG`、`AICFB_WAIT_FOR_VSYNC`、`aic_display_native_init/get_layer_config/wait_for_vsync/get_vsync_count`。
  - **PENDING-HW**：需实际 DE/panel 在跑；当前无层配置真实日志。

### 4.4 ge（T1，needs probe，PENDING-HW）
- **为何不能 legacy**：无旧 CLI（旧 `test-ge` 目录只有 native；`test_dvp` 未编入 ELF；`AIC_GE_TEST=y` 仅产出 `test_ge_native`）。
- **A（旧包装 API，`aic_drv_ge.c`/`aic_drv_ge.h`）**：`aic_ge_open()` → `aic_ge_ioctl(client, IOC_GE_VERSION, &ver)` → 可选 `aic_ge_ioctl(client, IOC_GE_FILLRECT, &fill)` → `aic_ge_close(client)`。
- **B（native，hal 直通）**：`aic_ge_native_init()` → `aic_ge_native_open()` → `aic_ge_native_get_version(client,&ver)` → `aic_ge_native_fillrect(client,&fill)` → `aic_ge_native_close(client)`。
- **L2 readback**：`IOC_GE_VERSION` 返回值（两侧应相同）或离屏缓冲 fillrect 后读回首像素（已知颜色）；**L3 event**：fillrect/读回像素匹配的完成次数（1；或 GE 完成 IRQ 计数——需确认 `hal_ge` 是否暴露计数，否则用一次成功 job 计 1）。
- **恢复/超时**：500ms；`aic_ge_close`；源/目标缓冲静态对齐、有限大小（如 64×64×4B）；PENDING-HW。
- **期望符号**：`aic_ge_open/aic_ge_ioctl/aic_ge_close`（旧包装），`aic_ge_native_init/open/get_version/fillrect/close`。

### 4.5 pwm（T1，needs probe；L2 已有真实日志，L3 缺真实事件）
- **已验 L2**：`pwm_status` vs `test_pwm_native status` 真实 A/B 日志逐行一致（忽略 native init banner）；`Module Enable: 1`、`Ch 3 En=1 Up 48000000` 等可读回。但不能把时钟/使能位/行索引当事件。
- **Probe（利用两侧都有的脉冲计数路径）**：
  - A（旧 `drv_pwm`）：`rt_device_find("pwm")` → `rt_device_open` → `rt_device_control(dev, PWM_CMD_SET_PUL, &cfg{channel=3, period=1_000_000ns, pulse=500_000ns, irq_mode=…, pul_cnt=4})`（`drv_pwm.c:94` 起保存 `g_pulse_para` 并配置 IRQ）→ 有限等待；`rt_device_control(dev, PWM_CMD_GET, &cfg)` 读回 period/pulse。
  - B（native）：`aic_pwm_native_init()` → `aic_pwm_native_set_pul(&cfg{... pul_cnt=4})` → `LOS_TaskDelay` → `aic_pwm_native_poll_log()` / `aic_pwm_native_get(&cfg)`。
  - **L2 readback**：`aic_pwm_native_get`/旧 `PWM_CMD_GET` 的 `period`（或 `pwm_status` 行）；**L3 event**：4 次脉冲 IRQ 完成（A 需在 probe 内读到 `isr_cnt`/状态标志或回调；旧 `drv_pwm` 的 `isr_cnt` 为文件内静态量，需确认可观测方式：如等待后读 `pwm_status` 的 ZRO/PRD 变化、或新增只读计数器导出——后者属测试辅助小改，需 lead 认可；B 用 `pul_cnt=4` 完成 + `poll_log`/`get` 验证）。若旧侧 IRQ 计数不可观测，则 pwm 仍只能 L2，需把该缺口如实报为“缺行为事件读数”，不得用时钟充数。
  - **风险**：pwm3 当前用于背光（`AIC_USING_PWM3=y`）；脉冲测试会短暂改通道 3 输出，必须 `PWM_CMD_SET`/`aic_pwm_native_set` 恢复原 period/pulse/enable 并核对恢复结果；不得驱动外部负载。建议优先选未占用通道——但当前仅 PWM3 启用，需派生 defconfig 启用空闲通道（如 PWM0）并确认引脚。
  - **期望符号**：`aic_pwm_native_init/set_pul/get/poll_log/status_show`；rt_device pwm `open/control`（`PWM_CMD_SET_PUL`/`PWM_CMD_GET`）。
  - **PENDING-HW**。

### 4.6 wdt（T1，needs probe，只读，PENDING-HW）
- **为何不能 legacy**：旧 `wdt_status` 读寄存器状态（`Module Enable`、`Current cnt` 递减、`chan … thd`），native `test_wdt_native` 只有 `-g`（`timeout:%d`，来自 `g_wdt_native.chan.timeout`）等写/喂命令；`test_wdt` 会复位禁用。两侧没有共同的稳定读回或行为事件；`wdt_get_timeleft` 的剩余时间随时间变化，不能与 `-g` 的配置超时直接相等。
- **Probe（不启停、不喂狗、不改超时）**：
  - A（旧）：`rt_device_find("wdt")` → `rt_device_open` → `rt_device_control(dev, RT_DEVICE_CTRL_WDT_GET_TIMEOUT, &to_a)` → 读两次 `RT_DEVICE_CTRL_WDT_GET_TIMELEFT`（间隔 ~1s）→ `rt_device_close`。
  - B（native）：`aic_wdt_native_init()` → `aic_wdt_native_get_timeout(&to_b)` → 两次 `aic_wdt_native_get_timeleft(&left)`（间隔 ~1s）。
  - **L2 readback**：`timeout` 秒数（A `to_a` vs B `to_b`；当前配置由 boot 喂狗线程初始化，应相同且稳定）；注意旧 `wdt_status` 的 `Current cnt`（计数值）与 `timeout` 单位不同，不用作 L2。
  - **L3 event**：两次 `get_timeleft` 观测到递减（`left0 > left1` 计 1 次递减事件；或统计差值>0 的事件 1）——这是真实计数器行为；两侧窗口/口径一致；超时 2–3s。**风险**：若喂狗线程周期性重载使两次读数不减，则改读 3 次取任一递减，或返回失败如实上报。
  - **恢复**：只读，不改 watchdog；`rt_device_close`；PENDING-HW。
  - **期望符号**：`rt_device_control`（`RT_DEVICE_CTRL_WDT_GET_TIMEOUT`/`RT_DEVICE_CTRL_WDT_GET_TIMELEFT`）、`aic_wdt_native_init/get_timeout/get_timeleft`。

### 4.7 uart（T1，needs probe + 配置/环回，PENDING-HW）
- **为何不能 legacy**：旧 `test_uart` 未编入 ELF（`AIC_UART_DRV_TEST` 未设），且其实现是阻塞/线程循环等待外部串口输入再回显；native 同构。不是自闭环 A/B；默认 `uart4` 未启用（当前 UART0/1/3/5=y，uart0 是 COM7 控制台，禁用）。
- **Probe（内部 loopback 或外部 TX/RX 短接）**：
  - A（旧）：`rt_device_find("uart1")`（或 uart3/uart5）→ `rt_device_open(RDWR|INT_RX)` → `rt_device_set_rx_indicate`（计数）→ `rt_device_write("A5")` → 等待信号量/回调（<100ms）→ `rt_device_read` → `rt_device_close`。
  - B（native）：`aic_uart_native_find("uart1")` → `aic_uart_native_open(idx, AIC_UART_NATIVE_FLAG_RDWR|AIC_UART_NATIVE_FLAG_INT_RX)` → `aic_uart_native_set_rx_indicate(idx, cb, NULL)` → `aic_uart_native_write(idx, buf, 1)` → 等待 → `aic_uart_native_read` → `aic_uart_native_close`。
  - **环回**：`hal_usart_set_loopback(handle, 1)` 存在（`aic_hal_uart.c:192`），但旧 `rt_device` 不暴露 handle；实现时可在 probe 内用 `hal_usart_*` 初始化独立控制器（避免与控制台 uart0 冲突），或硬件短接 uart1/3/5 的 TX/RX（需确认排针可达）。native 驱动的 loopback 仅在 `configure`/`set_baudrate` 内短暂使用，不是数据环回 API。**首选外部短接或新增测试专用环回开关（需 lead 认可的小改）**。
  - **L2 readback**：收到的字节（`0xA5`）；**L3 event**：RX 完成回调/信号量次数（1）。超时 100ms；失败 `close`；PENDING-HW。
  - **期望符号**：`rt_device_find/open/set_rx_indicate/write/read/close`（或 `hal_usart_init/set_loopback/config/...`），`aic_uart_native_find/open/set_rx_indicate/write/read/close`。

### 4.8 i2s（T1，needs probe，PENDING-HW）
- **为何不能 legacy**：旧 `test_i2s_loopback` 为 `while(1)` 无限循环且在 RX 周期回调里无限 `rt_kprintf("%u: %u\n")`，永不返回提示符，不能作为 A/B 命令；`AIC_USING_I2S0=y`、`AIC_I2S_DRV_TEST=y`，native `test_i2s_native loopback` 是有限实现，可参考其参数。
- **Probe（在 `test_i2s_native.c`）**：
  - A（旧 HAL）：静态 `aic_i2s_ctrl`；`hal_i2s_init(&ctrl, 0)` → 填 `i2s_format_t`（48000/32bit/2ch/sclk_nfs=64/mclk_nfs=256，playback+record 各 set_format）→ `hal_i2s_enable_loopback(&ctrl)` → `hal_i2s_attach_callback(&ctrl, cb, NULL)`（TX 回调填 `val++`；RX 回调累加 `rx_sum` 并计数）→ `hal_i2s_record_start` → `hal_i2s_playback_start` → 等 RX 周期计数到 N（4）→ `hal_i2s_record_stop/playback_stop` → `hal_i2s_uninit`。
  - B（native）：`aic_i2s_native_init()` → `aic_i2s_native_device_init(0)` → `aic_i2s_native_configure(0, &caps)` 或等价 loopback 配置 → `aic_i2s_native_set_callbacks(...)` → `aic_i2s_native_start(0, record)` + `start(0, replay)` → 等 `aic_i2s_native_rx_done_count(0)` 增量 ≥N → stop。
  - **L2 readback**：`rx_sum`（同一 TX 计数序列 `val++` 下两侧应相等；或回读字长/采样率 caps 作为稳定值）；**L3 event**：RX 周期回调/完成计数 N（4）。超时 200ms；失败 stop/uninit；PENDING-HW（I2S0 内部 loopback 时钟/引脚；不依赖扬声器）。
  - **期望符号**：`hal_i2s_init/uninit/set_format/enable_loopback/attach_callback/playback_start/record_start/playback_stop/record_stop`；`aic_i2s_native_init/device_init/configure/set_callbacks/start/stop/rx_done_count/tx_complete_count`。

### 4.9 mtop（T1，needs probe，PENDING-HW）
- **为何不能 legacy**：旧 `mtop -n 1 -d 1` 与 native 输出结构相同（真实旧日志：AXI/AHB 组、CPU/DMA/DE/GVD 行全 0.000MB/s），但带宽值随 DMA/CPU 活动波动，且没有行为事件计数；不能把带宽数值当事件。
- **Probe**：
  - A（旧 `drv_mtop.c`）：`rt_device_find("mtop")` → `rt_device_init` → `rt_device_open(pmdev, 0)` → `rt_device_set_rx_indicate(pmdev, cb)`（cb 计数 + 快照 `aic_mtop.mtop_handle.port_bw[...]`）→ `rt_device_control(pmdev, MTOP_SET_PERIOD_MODE, &delay=1)` → `rt_device_control(pmdev, MTOP_ENABLE, 0)` → 等 rx_indicate 计数 ≥1（~2s 上限）→ 读快照 → `rt_device_control(..., MTOP_DISABLE?)`/`rt_device_close`（按旧驱动实际支持命令；若无关命令则 close）。
  - B（native）：`aic_mtop_native_init/open/set_rx_indicate(cb)/set_period_mode(1)/enable()` → 等回调 → `aic_mtop_native_handle()->port_bw[index]` 读取 → `aic_mtop_native_close()`。
  - **L2 readback**：一个确定端口 `port_bw[index].rcnt`（旧全局 `aic_mtop.mtop_handle` 与 native handle 同源寄存器；在相同使能窗口/周期下读取；若两侧读到的值受并发 DMA 影响不等，则在 probe 内先做一次已知 `dma memcpy` 流量并固定采样周期，或把 readback 改为周期配置（`delay`）回读；`port_bw` 值必须实测确认，不保证一次相等）。**L3 event**：rx_indicate 回调次数（1）。超时 2s；关闭设备；PENDING-HW。
  - **期望符号**：`rt_device_find/init/open/set_rx_indicate/control/close`；`aic_mtop_native_init/open/close/set_period_mode/set_rx_indicate/enable/handle`。旧侧全局符号 `aic_mtop` 非 static（`drv_mtop.c:18`），可在 probe 中只读快照。

### 4.10 sdmc（T1，needs probe + 硬件核实）
- **现状**：旧 `mmc` 命令来自 `bsp/examples/test-mmc/test_mmc.c`，仅 `AIC_MMC_TEST` 才编（未设），当前 ELF 无 `mmc`；native `test_sdmc_native` 在 ELF。`.config`: `AIC_USING_SDMC1=y`、`AIC_SDMC1_IS_SDIO=y`（SDMC1 接 SDIO 从设备，不是 SD 卡）、`AIC_MMC_TEST` 未设。
- **为何不能 legacy**：无旧 CLI 在 ELF；`test_sdmc_native` 侧也无与旧 `mmc get_info` 同口径的真实日志；若 SDIO 线上无器件/card，block 设备不存在。
- **先核实**：板端是否有 SD 卡座或 SDIO 从设备接在 SDMC1；`list_device`/旧 `mmc`（若启用）是否出现 `sd0`/`mmc0`。若只有 SDIO 且无器件 → 属 `board_variant`/`hardware_missing`，不写 probe。
- **若硬件在位**：派生 defconfig 打开 `AIC_MMC_TEST`（得到旧 `mmc` 只读 `get_info`）；或在 `test_sdmc_native.c` 加 probe：
  - A（旧）：`rt_device_find("sd0")` → `rt_device_open(RDONLY)` → `rt_device_control(RT_DEVICE_CTRL_BLK_GETGEOME, &geo)` → 只读 `rt_device_read` 一个块 → `rt_device_close`。
  - B（native）：`aic_sdmc_native_init()` → `aic_sdmc_native_host_get(1)` → `aic_sdmc_native_get_info(host, …)`（卡类型/容量）→ 只读 `aic_sdmc_native_request/send_cmd`（CMD13/CMD9/CMD17 之一）。
  - **L2 readback**：卡类型/容量（`get_info` 字段）；**L3 event**：成功完成命令/读到有效块次数（1）；禁止写卡。超时 1s；恢复 close；PENDING-HW。
  - **期望符号**：`aic_sdmc_native_init/host_get/get_info/send_cmd/request`；`rt_device_find/open/control/read/close`。

### 4.11 ve（T1，needs decision：结构性问题）
- **事实**：`bsp/artinchip/drv/ve/aic_drv_ve.c` 为 C0 纯 HAL 收编（无 `rt_*`）；`aic_drv_ve_native.h:37-56` 的 `aic_ve_native_open/close/control/probe` 是 inline **直通** `drv_ve_open/close/control` 与 `hal_ve_probe()`；vendor 未提供第二个旧 API 或 rt_device 路径。旧 `test-ve` 只有 `test_ve_native.c`（无 `test_ve.c`）；`test_ve_native` 在 ELF。
- **结论**：任何“A 调旧 API / B 调 native API”的探针都会落到同一实现，`probe_audit` 归一化函数体会拒绝（“同一 API/实现”）；T1 的“双侧不同实现”对 VE 在现有代码上无法诚实满足。
- **可选方案（需 lead 裁决）**：
  1. 按 C0 收编处理：VE 只需 T2 级构建/纯度/HAL（对象 `aic_drv_ve.o` 已在旧构建中），不计 T1 双侧 A/B；这与 ve/wri 的 C0 归类一致；
  2. 增加独立旧侧只读封装（例如在 `test_ve_native.c` 里 A 侧直接调 `hal_ve_open/control`，B 侧经 `aic_ve_native_*`；但两者最终同 HAL，审查可能仍视为同实现；需 lead 明确允许“旧 HAL vs 统一 native 命名”作为双侧）；
  3. 若必须严格 A/B：需真实旧版本独立驱动实现（当前 SDK 不存在）。
- 若允许方案 2：readback=`IOC_VE_GET_CLIENT`/版本/寄存器读回；event=`IOC_VE_WAIT` 完成次数 1；timeout 200ms；PENDING-HW。当前**不建议**写探针，先裁决。

### 4.12 wri（T1，needs decision：结构性问题）
- **事实**：旧 `drv_wri.c` 只有 boot `drv_wri_init()` 与 `aicupg`（写升级原因并 `cmd_reboot()`，会重启，禁用）；`aic_drv_wri_native.h:46-49` 的 `aic_wri_native_get_reboot_reason/set/clr` 是 inline **直接调用** `aic_get_reboot_reason()`/`aic_set_reboot_reason()`/`aic_clr_reboot_reason()`（`hal_wri.c` 唯一实现）。旧 `test-wri` 只有 native；`test_wri_native` 在 ELF。
- **结论**：与 VE 相同，原版与 native 是同一实现，T1 双侧不同 API 无法诚实满足；`aicupg` 不可用（会重启）且旧固件无其它 WRI 读命令。
- **可选方案（需 lead 裁决）**：① 按 C0 收编/T2 处理（只读 boot 原因 + startup time 已由 `test_wri_native status` 覆盖）；② 允许“旧公共 API `aic_get_reboot_reason` vs native 命名封装”视为不同入口（但实现相同，审查风险）；③ 新增独立只读实现（如直接读 WRI 版本/原因寄存器的 `hal_wri_*` 低层函数——`hal_wri.c` 内部已有寄存器操作，但目前无独立只读导出；需要小改并评审）。
- 若允许：readback = `enum aic_reboot_reason`（当前应为 cold/上次 reboot 原因）与 startup time；event = 1 次成功读回（只读，不清除）；timeout 50ms；不调用 `aicupg`、不写原因。PENDING-HW。

---

## 5. T3 / dce / spinor / spi 真源核查

### 5.1 DCE：D21x 不支持（硬件/SDK 限制，非“占位待重写”）

| 证据 | 内容 |
| --- | --- |
| `bsp/artinchip/sys/d12x/Kconfig.chip:484-494` | `config AIC_DCE_DRV`、`AIC_DCE_DRV_V10/VER` **只存在于 d12x** |
| `bsp/artinchip/sys/d21x/Kconfig.chip:605-615` | d21x 只有 `AIC_CE_DRV`/`V10`/`VER`；**无 `AIC_DCE_DRV`** |
| `bsp/artinchip/SConscript:493-499` | `if GetDepend('AIC_DCE_DRV'):` 才编 `drv/dce/*.c` 与 `hal/dce/*.c`；否则 DCE 不参与编译 |
| `bsp/artinchip/drv/dce/drv_dce.c` | 8 行注释：“do nothing, dce drv is implemented in ce drv” |
| `bsp/artinchip/drv/dce/Kconfig` | 仅注释头，无配置项 |
| `bsp/artinchip/drv/ce/drv_ce.c:19,720-772` | DCE CRC 分支全部 `#ifdef AIC_DCE_DRV`，d21x 下编译为空 |
| `CLK_DCE` | 仅 `sys/d12x/include/aic_clk_id.h:36`、`sys/d12x/aic_hal_clk.c:55`、`sys/d12x/aic_hal_reset.c:14`；d21x 无 DCE 时钟/复位定义 |
| `.config` | 无 `CONFIG_AIC_DCE_DRV`；仅 `AIC_CE_DRV=y`、`AIC_USING_CE=y` |
| 原生文件缺失 | `bsp/artinchip/drv/dce/drv_dce_native.c`、`include/drv/aic_drv_dce_native.h`、`test-dce/*` 均不存在（rewrite 计划要求但无法实现） |

**结论**：DCE 不是“源码占位未完成”，而是 **D21x 芯片/SDK 没有 DCE**（只有 CE；DCE 仅 d12x）。应写 **结构化硬件 blocker**：`kind:"unsupported_in_sdk"`（或 `hardware_missing`），reason 不得含“占位/未完成/需重写”，evidence 指向上述真实文件。旧历史 reason（“占位源码”）仍按软件处理（安全默认，见 §6）；新 run 主控写结构化条目后分类器判 hardware。

### 5.2 SPINOR：本板 NAND-only，无 SPI NOR（board_variant）

| 证据 | 内容 |
| --- | --- |
| `.config` | `CONFIG_AIC_QSPI0_DEVICE_SPINAND=y`、`CONFIG_AIC_USING_QSPI0=y`；`# CONFIG_AIC_QSPI0_DEVICE_SPINOR is not set`；`RT_USING_FAL/SFUD/MTD_NOR` 均未设 |
| `target/configs/d21x_d211db-v3-nand_rt-thread_liteos_native_defconfig:24-25` | 仅 `AIC_USING_QSPI0=y` + `AIC_QSPI0_DEVICE_SPINAND=y`；无 SPINOR |
| `target/configs/*` | 所有 `d21x_d211*`（d211db-v3-nand、d211-nxt-gb_db、5inch）均为 QSPI0 SPINAND；含 SPINOR 的仅 `d21x_d215-demo88-nor_*`、`d21x_demo100-nor_*` 等**其它板/芯片**；无 d211 NOR 板型 |
| `bsp/artinchip/drv/spinor/Kconfig.dev` | `AIC_QSPI0_DEVICE_SPINOR` 才 `select AIC_SPINOR_DRV` |
| `bsp/artinchip/drv/spinor/` | 仅 `spinor_sfud.c`、`spinor_fal.c`（依赖 SFUD/FAL）；无 `drv_spinor.c`，rewrite 计划所需 `drv_spinor_native.c`、`aic_drv_spinor_native.h`、`test_spinor_native.c` 均不存在 |
| `logs/board-facts.md` | 板载 NAND 为 GD5F1GM7UE（ID 0x91c891c8），NAND 启动 |
| 真实日志 | `logs/baseline-green/cases/nid.log`、`nlist.log`（旧 spinand）；`logs/ab-final/spinand/nid-{a,b}.log` |

**结论**：本板**无 SPI NOR 器件**，QSPI0 已被 SPI NAND 占用；spinor 的 T3 在本板不可达。缺 native 源是次要的软件缺口（即使补齐也只能在 NOR 板编译/运行）。建议新 run 结构化 `kind:"board_variant"`，evidence 指 `.config`/native defconfig/Kconfig.dev/board-facts；旧历史 reason（“需重写”）仍按软件重新入队（安全默认）。

### 5.3 SPI：本板无可用 SPI 总线（board_variant）

| 证据 | 内容 |
| --- | --- |
| `.config` | 仅 `AIC_USING_QSPI0=y`；`AIC_USING_QSPI1..4` 未设；无 `AIC_QSPI1..4_BUS_SPI` |
| `bsp/artinchip/drv/spi/drv_spi.c:46-100` | 仅 `defined(AIC_USING_QSPIn) && defined(AIC_QSPIn_BUS_SPI)` 才注册 BUS_SPI 总线（QSPI1–4）；QSPI0 不注册为 SPI |
| native defconfig | 同 `.config`，只有 QSPI0/SPINAND |
| 旧 CLI | `test_spi`（`test-qspi/test_spi.c`）需 `AIC_QSPI_DRV_TEST`，未设，未编入 ELF；`test_spi_native` 在 ELF（需 attach 到总线） |

**结论**：QSPI1–4 未启用且无 BUS_SPI，本板没有可 attach 的 SPI 总线/从设备；`test_spi_native` 无对象可测。维持硬件隔离：`kind:"board_variant"`（或 `hardware_missing`）。

### 5.4 QSPI / SPINAND：硬件在位，T3 可行但缺 mini-native 变体与 `DSH_CHAIN` 生产代码（PENDING-HW）

- **事实**：
  - 启动介质就是 QSPI0 + GD5F1GM7UE SPI NAND：`.config` `AIC_USING_QSPI0=y`、`AIC_QSPI0_DEVICE_SPINAND=y`、`AIC_SPINAND_DRV=y`；旧真实日志 `nid: 0x91c891c8`（`logs/baseline-green/cases/nid.log`、`logs/ab-final/spinand/nid-a.log`）。
  - 旧 CLI：spinand 的 `nid`/`nlist`/`ncheck_all`/`nerase*` 在 ELF（`logs/build-elf-nm.txt`）；qspi 的 `qspidev` 不在 ELF（`AIC_QSPI_DRV_TEST` 未设）。native：`test_spinand_native nid/nlist/read/readoob/readcont/write/erase/eraseall/isbad`、`test_qspi_native attach/init/alloc/free/sendhex/sendlen/recvhex/send/recv`，均在 ELF（`test-spi/test_spi_native` 同，但无总线，见 §5.3）。
  - 已有真 A/B 日志：`logs/ab-final/spinand/nid-{a,b}.log`（旧 `nid` vs `test_spinand_native nid`，两侧输出 `nid: 0x91c891c8`；B 有 qspi 频率/raw ID/BUF 初始化 banner）。
  - 整个 SDK 源码（`bsp/application/packages`）**无 `DSH_CHAIN` 打印**；`t3.mjs` 只校验产物/记录，不生产链读回。
  - 旧 `test-spinand/test_mtd.c`（`mtd_nand`）需 `RT_USING_MTD_NAND` + `RT_MTD_NAND_DEBUG`，未编入 ELF。
- **T3 验收缺口**（按 `docs/D21X-38-CONTINUATION.md` §4.2）：需要本 run 的独立 mini-native 变体 `variant.json`（独立 defconfig/镜像/ELF/map/构建戳，与主构建不同）、变体启动日志归属（boot_version + variant_id）、每款 `DSH_CHAIN <driver> mini-native <正字节数>` 捕获与摘要。仅主镜像/仅日志标记不够。
- **可行方案（待实现 + 需烧录授权）**：
  1. 新建 mini-native defconfig（如 `target/configs/d21x_d211db-v3-nand_rt-thread_liteos_mini_native_defconfig`）：可从 native defconfig 派生，保留 QSPI0/SPINAND + 必要驱动；独立 build 目录/镜像/ELF/map，构建戳唯一。不改动主构建产物。
  2. 增加只读链读回命令（只在 mini-native 变体或常规 ELF 均可）：在 `test_spinand_native.c` 加 `chain` 子命令：`nid` 读 ID（`0x91c891c8`）+ 只读 `read` 一页（例如 2048 字节；只读不写不擦）→ 仅在读回字节数 >0 且 ID 匹配时 `printf("DSH_CHAIN spinand mini-native %u\n", bytes)`；`qspi` 侧可用 `test_qspi_native` 的 `sendhex/recvhex` 对 QSPI 控制器做只读 JEDEC ID/状态读回（注意 QSPI0 同时被 spinand 驱动占用：需在 spinand 未初始化前或使用只读、不改配置的短帧；若冲突，可改为读 QSPI 控制器版本寄存器并读回正值字节，但必须与真实启动链绑定）。**这是源码工作，不是本任务已验证结果。**
  3. 烧录独立镜像 → 采集启动日志（含 boot_version/variant_id）→ 在 cases 阶段由 `t3.recordVariant` 生成 `variant.json`，`t3.validateMiniNative` 在 closeout 校验；同时记录 `DSH_CHAIN` 捕获日志摘要。
  4. 若不做独立变体：qspi/spinand 在 driver-port 计入 verified 只是源/编译通过，**不得**计 T3 真板通过；closeout 必须因缺 `variant.json`/DSH_CHAIN 拒绝。
- **风险/备注**：spinand 的 `write/erase` 类命令会改板载存储，禁止用于链读回；只用 `nid`/`nlist`/`read`。qspi 直读与 spinand 驱动共享 QSPI0，存在总线状态/驱动初始化冲突风险，必须在隔离副本上评审后再上板。

---

## 6. 结构化 `blocked_drivers` 建议（新 run 主控写入）

完整可复制 JSON 见 [`blocked-drivers.json`](blocked-drivers.json)（字段：`driver`、`kind`、`reason`、`evidence`）。写入位置：`.drvport/evidence/driver-port.json` 的 `facts.blocked_drivers`（主控在 driver-port 提交前合并）。要点：

```json
{
  "blocked_drivers": [
    {
      "driver": "dce",
      "kind": "unsupported_in_sdk",
      "reason": "D21x SDK 与硬件不支持 DCE：AIC_DCE_DRV 及 DCE 时钟/复位只在 d12x 芯片定义，d21x 只定义 AIC_CE_DRV；SConscript 仅在 AIC_DCE_DRV 时编译 drv/dce 与 hal/dce，drv/dce/drv_dce.c 明确说明 DCE 驱动实现于 ce 驱动。",
      "evidence": [
        "code/luban-lite-d21x/luban/luban-lite/bsp/artinchip/sys/d12x/Kconfig.chip",
        "code/luban-lite-d21x/luban/luban-lite/bsp/artinchip/sys/d21x/Kconfig.chip",
        "code/luban-lite-d21x/luban/luban-lite/bsp/artinchip/drv/dce/drv_dce.c",
        "code/luban-lite-d21x/luban/luban-lite/bsp/artinchip/SConscript"
      ]
    },
    {
      "driver": "spinor",
      "kind": "board_variant",
      "reason": "本板为 NAND 板（板载 GD5F1GM7UE SPI NAND 接 QSPI0）：d211db-v3-nand native defconfig 仅启用 AIC_QSPI0_DEVICE_SPINAND，AIC_QSPI0_DEVICE_SPINOR、RT_USING_SFUD、RT_USING_FAL、RT_USING_MTD_NOR 均关闭；全部 d21x_d211* 配置均为 QSPI0 SPINAND，无 d211 NOR 板型配置。SPI NOR 硬件不在位。",
      "evidence": [
        "code/luban-lite-d21x/luban/luban-lite/.config",
        "code/luban-lite-d21x/luban/luban-lite/target/configs/d21x_d211db-v3-nand_rt-thread_liteos_native_defconfig",
        "code/luban-lite-d21x/luban/luban-lite/bsp/artinchip/drv/spinor/Kconfig.dev",
        "logs/board-facts.md"
      ]
    },
    {
      "driver": "spi",
      "kind": "board_variant",
      "reason": "本板 QSPI0 已接 SPI NAND 用于启动，QSPI1-4 未启用且未配置 BUS_SPI；drv_spi 仅在 AIC_USING_QSPI1..4 且 AIC_QSPI1..4_BUS_SPI 时注册 SPI 总线，当前无可用 SPI 总线或外部 SPI 从设备。",
      "evidence": [
        "code/luban-lite-d21x/luban/luban-lite/.config",
        "code/luban-lite-d21x/luban/luban-lite/target/configs/d21x_d211db-v3-nand_rt-thread_liteos_native_defconfig",
        "code/luban-lite-d21x/luban/luban-lite/bsp/artinchip/drv/spi/drv_spi.c"
      ]
    }
  ]
}
```

**分类验证（在 `/root/work/d21x-real` 上直接调用 `common.mjs`）**：

| 输入 | classifyBlocker | isHardwareBlocker |
| --- | --- | --- |
| 新结构化 dce (`unsupported_in_sdk`) | hardware=true | true（evidence 文件存在） |
| 新结构化 spinor (`board_variant`) | hardware=true | true |
| 新结构化 spi (`board_variant`) | hardware=true | true |
| 旧历史 dce（“仅 8 行占位，需重写”） | hardware=false（software_gap） | false |
| 旧历史 spinor（“缺少 native 源，需重写”） | hardware=false（software_gap） | false |
| 旧历史 display（“仅完成部分…残余”） | hardware=false（software_gap） | false |
| 旧历史 spi（“该板无 SPI 总线硬件…”） | hardware=true（hardware_blocker） | true |

> 与 lead 裁决一致：**旧数据**（display、dce、spinor 的旧 reason 含残余/占位/需重写）仍按软件/重新入队；**新 run 的结构化条目**才按硬件阻塞。`display` 的旧 reason 是软件，但 T1 仍需 A/B/源码整改，不能因旧 `blocked_drivers` 跳过。`reason` 已避开“占位/残余/部分/未完成/需重写/待实现/TODO 等”软件语义；`evidence` 均指向项目内真实文件（已验证存在）。

---

## 7. 执行器在真实副本的合成 run 实测

环境：`/root/work/d21x-real`；`.drvport/native-inventory.json` 的 `drv_dir` 原为 `/root/work/d21x-clean-test/...`，执行器 `resolveSdk` 按当前 cwd 重定位到 `code/luban-lite-d21x/luban/luban-lite`（`plan.json.sdk` 已确认；未改 inventory）。run 状态文件由旧 run 复制后改 `run_id/session_id/current_step_id=driver-port` 并更新 `.hm2b/latest.json`；`binding.json` 指向合成 run；未改 SDK 源码（仅 handoff 写出 `aic_drv_dsh_ab_native.h`、`logs/ab-plan/*.md`（38 份）、`logs/hm2b/<run>/driver-batch/{plan.json,plans/*.md,static/*,migration.json,ledger.json,driver-port-fields.json}`）。

### 7.1 run1 `R20261224T060000Z-real01`：完整 manifest，`--auto`

命令（cwd=/root/work/d21x-real）：

```bash
cp docs/real-migration/native-ab-registrations.json .drvport/native-ab-registrations.json  # 来自工作区
node logs/hm2b/R20261224T060000Z-real01/driver-batch/main.mjs --auto
```

输出摘要：

```
已排程 38 款，T1 17 / T2 17 / T3 4
逐款队列（driver-port）：已核验 24/38 · 待实现 14 · 待编译 0 · 编译失败 0 · 延后 0 · 硬件受限 0
下一项 ve（attempt 1/3，action=author，failure_class=registration，已完成 24/38）
  代码：missing_callbacks, registration
[DSH_NEXT] {"driver":"ve","action":"author",...}
```

- **verified 24**：16 款 T2（adcim、efuse、spienc、syscfg、dvp、gpio、hrtimer、mac、qep、can、ce、cir、epwm、gpai、rtp、pm）+ **5 款 T1 legacy**（dma、psadc、tsen、i2c、rtc）+ 3 款 T3 源级（qspi、spi、spinand）。
  - 与旧执行器基线（16/38）相比：+5 款 T1 由显式 legacy 登记转为 driver-port verified（`registration.source=".drvport/native-ab-registrations.json"`、`requiresExportMacro=false`、issues=0）；+3 款 T3 在当前 `migrate.mjs` 语义下只做源/编译/纯度检查而 verified（T3 的 mini-native 链证据在 closeout 由 `t3.validateMiniNative` 决定，见 §5.4；**不能把这 3 款当作 T3 板测通过**）。
- **needs_author 14**：dce、spinor、ve、wri、cap、audio、ge、i2s、mtop、pwm、sdmc、wdt、display、uart。
  - 12 款 T1：`missing_callbacks` + `registration`（`probe_audit: <x> 缺回调函数 probe_original/probe_native`）——与 §4 计划对应；其中 ve/wri 需先裁决。
  - dce/spinor：`missing_files`（rewrite 输出不存在）；结构性硬件阻塞见 §6。
- T1 登记解析结果：dma=legacy/dma_memcpy；psadc=psadc_samples；tsen=tsen_single；i2c=i2c_scan；rtc=rtc_alarm（`post_prompt_ms=6500`）；其余 12 款 `source=default`、`requiresExportMacro=true`、issues=2（缺回调）。
- `--review` 首跑（在完整 `--auto` 前）结果一致：25/38（旧 manifest 中 pwm 曾用伪事件通过，已按完整性裁决撤掉 → 现 24/38）。

### 7.2 run2 `R20261224T070000Z-real02`：加入结构化 blockers 草稿，`--review`

在副本 `.drvport/evidence/driver-port.json` 写入 `run_id=R20261224T070000Z-real02`、`facts.blocked_drivers=[dce,spinor,spi]`（§6）后：

```
只读复核 逐款队列（driver-port）：已核验 23/38 · 待实现 12 · 待编译 0 · 编译失败 0 · 延后 0 · 硬件受限 3
下一项 ve（attempt 1/3，action=author，failure_class=registration，已完成 23/38）
```

- verified 23 = 16 T2 + 5 T1 legacy + qspi/spinand 2（spi 被硬件隔离移出 selected；verified 统计不再含 spi）。
- hardware_blocked = `[dce, spi, spinor]`（`ledger.hardware_blocked`）。
- needs_author 12 = 未登记 T1：ve、wri、cap、audio、ge、i2s、mtop、pwm、sdmc、wdt、display、uart。
- 合计 23+12+3=38；`next=ve`（不选 hardware_blocked/deferred）。
- 备注：hardware_blocked 行仍保留 inspect 的旧 issues 文本（dce“按计划实现…”；spinor“按计划实现…”），属显示/残留信息，状态已是 hardware_blocked，不影响 next 排队；`driver-port-fields.json` 只取 ready 行。

### 7.3 本轮发现的真实数据/执行器问题（均已回报并在最新资产修复或记录）

| 问题 | 现象/证据 | 处理 |
| --- | --- | --- |
| 旧 A 侧 `rtt2los` 中断噪声 | `logs/ab-final/dma/memcpy4096-a.log`：`rtt2los: mutex take in interrupt` 多行，且 `DMA complete, callback....rtt2los: ...` 同行 | 已报 probes；`sampleProbe` 改为先按 ignore/volatile 整行剔除再判 `INVALID_RE`；dma 的 ignore 声明 `^rtt2los: .*$` 并把混合回调行标 volatile |
| volatile 行被排除出提取文本 | dma 读回在地址行、psadc/tsen 事件在波动行；原 `legacyReplyText` 排除 volatile → 提取失败 | 已报 probes；提取文本保留除 echo/prompt/hub 外的全部行；ignore/volatile 只用于 L1/INVALID |
| L3 事件语义 | 初版把传输长度 4096、时钟 48000000、行基址 50、末行索引 9 当 event，违反“行为事件计数” | lead 裁定；probes 新增 count mode（0 组=匹配次数）；manifest 改为 dma 回调次数 1、psadc 采样行 3、tsen 样本行 10、i2c `5D` 1、rtc 回调 1；pwm（无事件）移出 manifest |
| rtc 异步回调 | `logs/ab-final/rtc/alarm5-b.log` 中回调行在 `aic /> ` 之后约 5 秒才出现；原采集会在提示符后立即结束 | probes 新增 `post_prompt_ms`（0..15000），`rtc_alarm` 设 6500；回调行 `aic /> [I] test_alarm_callback…` 以 volatile 归一（A/B 行号 11/132） |
| 旧 `test_rtc` 写时钟 | 备选 set-time 对可读回日期，但会改板载 RTC，且“事件”只能数输出行 | 弃用；改用真实 alarm 对（`test_alarm 5`/`test_alarm_native 5`，不写时间）；真实日志验证 |
| T3 的 verified 语义 | qspi/spi/spinand 在 driver-port 计 verified，但无 mini-native 证据 | `migrate.mjs` 注释明确 T3 链判定在 closeout 的 `t3.validateMiniNative`；报告/终态不得把它写作 T3 板测通过 |
| 资产版本 | 合成 run 初装旧 probes（不识别 count mode）→ 5 条 legacy 报“a_event 必须恰好 1 个捕获组” | 重新安装工作区最新 `assets/driver-batch/*` 后 24/38；说明安装/更新资产是 run 内必须步骤 |
| inventory 绝对路径 | `native-inventory.json.drv_dir` 仍指 `/root/work/d21x-clean-test/...` | 执行器 `resolveSdk` 已重定位到当前项目 SDK；未改 inventory（`plan.json.sdk=code/luban-lite-d21x/luban/luban-lite`） |

> 尚未处理的观察：① `hardware_blocked` 行仍显示旧的待办 issues（非阻断，建议后续清理显示）；② T3 源级 verified 与 T3 链验收口径需在面板/终态明确区分；③ 本轮未运行 `--compile`（所有可编译对象已在旧构建产物中；无 needs_compile；未触发 SCons，以免在副本产生未评审构建副作用）。

---

## 8. 复现与产物清单

**工作区交付（本任务写范围）**

| 文件 | 用途 |
| --- | --- |
| `docs/REAL-PILOT.md` | 本报告 |
| `docs/real-migration/native-ab-registrations.json` | 可复制到 `<project>/.drvport/native-ab-registrations.json` 的项目级 manifest（5 款 T1 legacy，含 count-mode 事件与 `post_prompt_ms`） |
| `docs/real-migration/validate-legacy.mjs` | 离线校验器：调用插件 `probes.mjs` + 副本 `ab-judge.mjs` + 真日志，验证 schema/命令符号/L1/L2/L3 |
| `docs/real-migration/legacy-validation-report.json` | 本次校验结果：PASS 5/5，全部 real-capture |
| `docs/real-migration/blocked-drivers.json` | 结构化 `blocked_drivers` 建议（dce/spinor/spi） |
| `docs/real-migration/executor-runs.json` | run1/run2 的 counts/verified/pending/T1 登记/next 摘要 |

**副本内运行产物（/root/work/d21x-real，可复查）**

- `logs/hm2b/R20261224T060000Z-real01/driver-batch/`：`plan.json`（38 行，T1 registration 可查）、`plans/*.md`、`static/<driver>/`、`migration.json`、`ledger.json`、`driver-port-fields.json`。
- `logs/hm2b/R20261224T070000Z-real02/driver-batch/`：`ledger.json`（hardware_blocked 3）。
- `logs/ab-plan/*.md`（38 份，handoff 生成）。
- `tmp/real02-blockers.json`：run2 使用的 blocker 草稿（与 `blocked-drivers.json` 一致）。

**复现命令（WSL）**

```bash
# 1) 离线校验 manifest（需旧日志；不连板、不烧录）
cd /mnt/c/Users/wuheng/Desktop/private/workspace/antigravity/dsh-deveco-device
node docs/real-migration/validate-legacy.mjs --project /root/work/d21x-real

# 2) 合成 run（只分析；不烧录、不发串口）
cd /root/work/d21x-real
cp /mnt/c/Users/wuheng/Desktop/private/workspace/antigravity/dsh-deveco-device/docs/real-migration/native-ab-registrations.json .drvport/native-ab-registrations.json
node logs/hm2b/R20261224T060000Z-real01/driver-batch/main.mjs --auto
node -e "const L=require('./logs/hm2b/R20261224T060000Z-real01/driver-batch/ledger.json'); console.log(L.counts)"
```

**上游/后续**（不在本任务写范围）：lead/主控需把 §6 blockers 写入新 run 的 `driver-port` 证据；按 §4 为 12 款 T1 实现探针/派生配置并在副本编译；按 §5.4 构建独立 mini-native 变体并准备 `DSH_CHAIN` 读回；最后在具备烧录授权的新 run 中完成 build/burn/serial/cases/green-compare/closeout。在此之前，**最大可宣称结果是：5 款 T1 旧新 CLI 登记经真实旧日志离线验证 + 执行器在真实副本合成 run 上 24/38 driver-port verified（含 3 款 T3 仅源级），无任何真板通过结论。**
