# D21x 38 款驱动自动迁移与验证交接

> **后续状态（2026-12-24）**：本交接已由后续工作接手完成，当前结果、验证与继续上板步骤见 `HANDOFF-D21X-38-V2.md`；
> 设计与契约见 `docs/D21X-38-CONTINUATION.md`，真实审计/试点/T3 见 `docs/`。以下保留原交接记录。

更新于 2026-12-24。接手时先看第 1、4、5 节。当前工作区有未提交改动，包含未跟踪的新文件，单独复制 `git diff` 会漏掉执行器和测试。

## 1. 目标和当前结论

用户希望一次启动后，插件能自动推进全部 38 款驱动的迁移、构建、上板、比对、失败修复与续测。用户明确指出仅增加拦截和显示缺口无法满足要求。

**已定位旧流程只跑 10 款的原因，已实现按全量清单调度的第一版执行器。尚未完成 38 款真实 SDK 迁移和真板验收。** 当前 98 项插件测试通过，模拟串口与独立编译样例已验证。没有对用户原项目重新烧录或运行 38 款真板测试。

接手后最重要的工作是把「队列发现缺源码或回调」接到「自动完成逐款改写、重编、修复、续测」。现有执行器能扫描、编译已生成源码、采集和判断结果，仍依赖 DSH 主控编写驱动与测量回调。不要直接向旧固件发送新命令。

### 工作区与历史运行

| 项目 | 值 |
| --- | --- |
| 插件根目录 | `C:\Users\wuheng\Desktop\private\workspace\antigravity\dsh-deveco-device` |
| 分支 / 当前 HEAD | `feat/opencode-parity-and-full-pinmux-guard` / `fa12e46` |
| DSH 桌面加载路径 | `C:\Users\wuheng\.dsh\profiles\desktop\node_modules\dsh-deveco-device` 是指向上述仓库的 Junction |
| 原工作区 | WSL `Ubuntu-24.04`，`/root/work/d21x-clean-test` |
| Windows 访问路径 | `\\wsl.localhost\Ubuntu-24.04\root\work\d21x-clean-test` |
| SDK 相对项目根目录 | `code/luban-lite-d21x/luban/luban-lite` |
| 历史 run | `R20261222T121645Z-4092ef`，已完成，`active_run_id=null` |
| 原 DSH 会话 | `session-aca9fb69-5ae1-43b8-a4f1-093b975a616c` |
| 旧镜像 SHA-256 | `627b4a00369fa8932194be9e28f974891434a3ea8ee90da036ba2ad6a9cd21a0` |
| 旧板测通道 | `COM7`，`115200`，启动戳 `Dec 22 2026 21:16:02`。下次以新 run 的 serial、burn 证据为准 |

## 2. 为什么旧流程只跑了 10 款

1. 原 run 没有指定 `--drivers`，盘点有 38 款，`driver-port.facts.batch` 为 `union`。计划与用例之间缺了机器可执行的逐款交接，现场没有完整的 `logs/ab-plan/`。
2. `logs/verification/plan.json` 的 driver 层只有 4 个 `kind=static` 的专项。能力包的 `skills/d21x-case-run/scripts/run-verification-plan.mjs` 负责冻结的专项及 XTS，未调度逐驱动 A/B。对这份计划实跑 `--dry-run`，`specialized` 和 `xts_level1` 都为空。
3. 上次执行在 **WSL 项目临时目录** 自行生成了 `tmp/cases-ab-manifest.json`，里面恰好 10 对命令。`tmp/run-cases-ab.py` 只迭代这份清单，通道异常会 break，进度文件没有可靠的断点恢复。`tmp/check-ab.mjs` 也只有 10 款的判定配置。三个文件都不属于插件仓库。
4. `.drvport/evidence/cases.json` 仅有 `dma psadc tsen rtc efuse epwm pwm spinand i2c can`。`green-compare.json` 的这 10 条全部只有 L1 PASS，L2/L3 都是 N/A。`diagnose.json` 的结论为 `insufficient / insufficient_evidence`。终态文件把其余 28 款统一写成 `batch incomplete`，面板曾将其算为硬件受限。
5. 旧固件也存在真实缺项。`build.facts.ab_coexist.pass=false`，纯度对象只有 35 个。已对照 `build.json` 校验旧 ELF、map、nm 文件摘要。按 `logs/build-elf-nm.txt` 的 `__fsym_*` 精确匹配 `test_x` 和 `test_x_native`，只有 10 款同名配对、21 款只有 native 同名入口，另 7 款没有同名 native 入口。**这 10 款同名配对与实际执行的 10 款不是同一集合。** 原版存在 `test_dma_memcpy 4096`、`nid`、`pwm_status` 等别名，`help` 还会截断长名称。不能根据同名字符串或 help 列表直接推断测试范围。
6. 另有旧的 `logs/ab/manifest-progress*.json`，属于其他镜像的执行记录。不可直接并入本轮。

优先阅读原项目的 `logs/diagnose-report.md`、`.drvport/closeout/final-table.md`、`.drvport/closeout/rerun-plan.md`、`.drvport/native-final-state.json` 和 `.drvport/evidence/{driver-port,build,integrate,consume,burn,cases,green-compare,diagnose}.json`。

### 38 款验收清单

以当前 run 的 `.hm2b/runs/<run_id>/platform.json` 内 `evidence.nativeSurvey.masterData` 和 `.drvport/native-inventory.json` 为准。默认全量，显式 `--drivers` 才缩小范围。

| 波次 | T1 共 17 款 | T2 共 17 款 | T3 共 4 款 |
| --- | --- | --- | --- |
| C0 | dma、ve、wri | adcim、dce、efuse、spienc、syscfg | — |
| C1 | cap、psadc、rtc、tsen | dvp、gpio、hrtimer、mac、qep | spinor |
| C2 | audio、ge、i2c、i2s、mtop、pwm、sdmc、wdt | can、ce、cir、epwm、gpai、rtp | — |
| C3 | display、uart | pm | qspi、spi、spinand |

- T1 需要原版与原生双路径，L1 输出、L2 快照和 L3 行为事件均需有依据。
- T2 需要本次构建对象、纯度、链接、启动和 HAL 审查。C0 收编原版时没有改写后的 HAL 序列需要比较。
- T3 需要 mini-native 变体及实际启动链验证。完整覆盖应分别统计三层，38 款验收不等同于 38 对相同模式的串口命令。

## 3. 已完成的改动

### 插件与面板

| 文件 | 已实现 |
| --- | --- |
| `src/drvport/coverage.ts`、`submission.ts`、`anti-fraud.ts` | 识别批量未测、校验逐款计划、双侧日志与快照配对、T1 分层、T2 构建与 HAL、T3 证据指针，检查 ELF 共存、静态注册样例、原生回调 RT 等问题 |
| `src/panel/driver-matrix.ts`、`snapshot.ts`、`types.ts`、`src/client/panel-ui.ts` | 区分未验、受限、构建和终态，显示分层覆盖与证据警告，历史数据不回写 |
| `src/drvport/driver-batch.ts` | 通过 Node stdin 将独立执行器送到 WSL 或本地活动项目。校验会话和 run，安装到 `logs/hm2b/<run_id>/driver-batch/`，不改 611 文件的签名能力包 |
| `src/wsl/tools.ts`、`src/drvport/hooks.ts` | `oh_wsl_exec` 成功执行直接的 `node …/hm2b.js run / resume / submit` 后调用执行器。turn-stopping 复查进度，driver-port/build 提交前准备证据。空闲复查不会主动发串口命令 |
| `src/drvport/register-drvport.ts`、`assets/agents/drvport-architect.md` | 把主控的逐款工作顺序、编译、注册、上板、续跑写入角色与启动说明 |
| `README.md` | 更新了验收与面板说明。新执行器的完整使用说明仍待补充 |
| `tests/driver-coverage.test.ts`、`tests/driver-batch.test.ts` | 旧 10/38 回放、异常证据、范围隔离、38 款调度、串口失败续跑、多场景、日志变化、事件不等、终态汇总等回归 |

### 新执行器 `assets/driver-batch/`

- `main.mjs` 是步骤入口，`common.mjs` 负责路径、运行状态、证据和原子落盘。`plan.mjs` 结合平台清单、盘点、`native-rewrite-plans.json`、基线命令生成 `plan.json`、`plans/<driver>.md`、`logs/ab-plan/<driver>.md`。保留已有人工计划。
- `migrate.mjs` 扫描原版源文件和 `nm -u`，写逐款映射，调用平台静态检查、纯度和 HAL 工具。`--compile` 用当前已应用的 native 配置调用 SCons 增量编译。若新测试源码已包含约定头且实现两个指定回调，可自动追加注册。生成 `migration.json` 和 `driver-port-fields.json`。`--elf` 从最终 ELF 查 FinSH 注册符号，并产生 `ab-coexist.json`。提交 build 时另核对链接 map 和构建对象。
- `aic_drv_dsh_ab_native.h` 是新增的测量接口。`DSH_AB_EXPORT(dma, probe_original, probe_native)` 导出 `ab_dma_a` 和 `ab_dma_b`。回调须实际执行不同路径，返回读回值和真实事件计数。可注册 `_boundary`、`_timeout`、`_repeat` 附加场景。**头文件只提供胶接，尚未在真实 SDK 中实现全部回调。**
- `serial.mjs` 使用 bench lock、hub 独占目录和命令队列，核对端口、波特率、进程、心跳、发送标记和提示符。`verify.mjs` 核对镜像和启动版本，按场景相邻采集双侧日志与快照，写 `progress.json`。单款返回异常后继续其他项。未完成的对从 A 重跑，已完成的对校验摘要后复用。沿用原包的专项/XTS 执行器和 `ab-judge.mjs`。
- 通过后可生成 cases、green-compare 证据及终态表草稿，并更新 GOAL 的批次进度。已有人工证据或终态表可能需要合并。最终 hm2b 提交仍依赖主控。

## 4. 未完成事项与接手顺序

### P0 先打通源码到镜像的实际自动执行

1. **实现逐款迁移闭环。** 当前 `inspect()` 输出下一项，主控仍需读映射、改写源码、补测试并再次调用 `--compile`。没有证明普通 DSH 会话能持续完成全部 38 款。为每款持久化工作状态、重试次数、实际产物与失败分类，把下一项自动交给已有主控，完成后重新编译并继续。保留已完成款，防止首个缺件无限占用队列。不要只增加拒绝提交的条件。
2. **落实新命令。** 旧镜像无 `ab_<driver>_a/b`。逐款检查原版 CLI、SConscript、Kconfig、原生 API 和真实硬件，复用已有可用测试。新入口需实现 `int probe_original(struct dsh_sample *out)` 与 `probe_native`，或使用明确的注册映射。回调须有超时、恢复措施和可核对的硬件读回。不得让两侧指向相同 API 或填常量。确认全部启用选项、边界、异常和压力场景。当前只识别约定宏，人工 Markdown、任意别名和旧 CLI 尚未完整接入。
3. **修复旧项目真实缺陷。** 旧 `integrate` 存在静态注册样例问题，需让 H-06 初始化和 `aic_native_dev_register` 真实入链。检查 `bsp/artinchip/include/drv/aic_consumer_compat.h` 把 native 调用转回 `rt_*` 的宏，改为真实原生消费实现。排查 RTP 未链接及其他被配置或链接裁掉的对象。`display` 仅完成部分 DE/UI，FB、panel、DSI、RGB、LVDS、视频层仍有残留。
4. **区分硬件限制和未完成代码。** 旧 `blocked_drivers` 含 dce、spinor、spi、display。DCE 目录只有占位源码，另查 CE 分支。旧目标为 NAND 板，缺 SPI NOR，SPI 总线配置也不完整，须核实可用板型、配置及替代板。不能用 display 残余改写等软件问题当成硬件限制。当前代码对有 reason/evidence 的 blocked 项处理偏宽，应让可修复项重新入队。
5. **T3 不能只靠标记。** 当前只检查源码及 boot log 中的 `DSH_CHAIN <driver> mini-native <正字节数>` 与构建戳。还要实现或接入独立 mini-native 变体构建、镜像绑定、启动链读回和日志归属。没有单独验证 mini-native 镜像，不能据此宣称 T3 真板通过。

### P1 联调、恢复及验收

- 用真实 DSH 主控验证启动、暂停、续跑、构建提交、烧录、cases 和比对。当前自动触发只匹配直接的 `node …hm2b.js` 命令，带 `cd … &&`、环境变量、包装脚本、其他工具或跨会话恢复可能漏触发。没有 plan 的旧 run 不能直接接入 cases。检查 `--reuse-baseline` 后 SDK 路径、仓库原有改动和每份证据的 run 归属。
- 串口重试目前依赖主控再次调用。要核实锁过期和中断清理、烧录后 serialhub 重连、真实分片与提示符、长耗时专项、主控超时和实时进度。测试出现过心跳文件重写时短暂为空，已加有限重读。
- 比对失败会写 `retry-<场景>.json`。本地测试通过切换测试状态来验证定向重测，真实 hm2b 的退回流程尚未打通。不要直接改生产 `.hm2b` 状态。查看实际 runner 的 submit/resume/diagnose 路径，设计受支持的修复重跑方式。
- 复核提交前自动补字段、人工证据合并和全量终态。明确保留人工场景、自定义判据、真实硬件阻塞、范围外条目及多镜像边界。检查面板能否显示执行器在途状态。补 README 和完整端到端测试。

## 5. 已验证到哪里

| 验证 | 结果与边界 |
| --- | --- |
| `pnpm run check` | 2026-12-24 最后一次执行通过。含 TypeScript、构建、15 个测试文件共 98 项测试 |
| 原项目副本 | 确认能列出 38 款和 17/17/4 三层，扫描真实 SDK 文件、对象、ELF 和旧证据。历史成果未计成本轮通过 |
| 交叉编译 | 使用原 SDK 的 RISC-V 工具链和 FinSH 头文件编译 17 对注册声明，生成 34 个符号。隔离的 DMA 样例验证自动追加注册、SCons 增量编译、最终链接、ELF 和 map 检查，未运行真实 DMA |
| Vitest 模拟串口 | 38 款、17 个基础测量对加一个 DMA 边界场景。验证错误版本不发用例、单款失败继续、只补失败对、日志被改后重测、事件不一致拒绝通过和定向重测。静态构建输入、锁脚本及判定函数在该测试中有替身 |
| WSL 隔离模拟 | 真实能力包的 `gate-native-cases.mjs`、`gate-native-ab.mjs` 与判定器通过。一次完整模拟收到 35 条命令，即 version 加 17 对，另一次故障后续跑只发 23 条。串口回复、T3 和前置迁移结果为测试输入，未接实体板 |
| 未验证 | 真实 38 款自动源码改写、全部硬件回调、实板编译烧录与完整 23 步无人值守运行、真实 T3、专项/XTS 有实际板测条目的全链路 |

**临时目录警告**：`/tmp/dsh-coverage-replay.HD4g1JOk` 是 WSL 隔离回放副本，约 278 MB，包含改过的测试状态和模拟证据。曾有一次自动审批拒绝清理该临时目录，当前保留。不可当作真实项目或基线，不可把其中结果复制回用户项目。真实项目仍在 `/root/work/d21x-clean-test`。

### 接手命令

在插件根目录运行以下 PowerShell 命令。

```powershell
git status --short
pnpm run test tests/driver-batch.test.ts tests/driver-coverage.test.ts
pnpm run check
wsl.exe -d Ubuntu-24.04 -u root --cd /root/work/d21x-clean-test
```

进入原项目后可以只读查看旧清单与冻结验证计划。

```bash
cat tmp/cases-ab-manifest.json
cat logs/diagnose-report.md
node skills/d21x-case-run/scripts/run-verification-plan.mjs --run-id R20261222T121645Z-4092ef --dry-run
```

通过 `pnpm run build` 或 `pnpm run check` 生成 `lib/index.js` 和 `lib/client.js` 后，重启或重载 DSH 桌面端才能保证加载新代码。原 run 已结束，接手者在确认基线可复用且保护好旧成果后，可从 DSH 命令 `/hm2b-run --reuse-baseline R20261222T121645Z-4092ef` 新建运行。该命令本次未执行。先在隔离环境验证，再按实际烧录授权和 flash-gate 结果上板。

执行器在新 run 进入 driver-port 后安装。以下命令用于定位问题，必须在正确的活动步骤内运行。

```bash
Q="logs/hm2b/<新run_id>/driver-batch"
node "$Q/main.mjs" --review
# driver-port，已派生并应用安全的 native defconfig 后
node "$Q/main.mjs" --compile
# build，提供实际已链接的可执行 ELF
node "$Q/main.mjs" --elf <实际ELF路径>
# cases，在烧录与串口证据齐全且获得板测授权后才调用，会向设备发送命令
node "$Q/main.mjs"
```

能力包的任务书 `tasks/plan-goal.md`、`tasks/migrate-driver-port.md`、`tasks/migrate-cases.md`、`tasks/migrate-green.md`、`tasks/deliver-closeout.md` 与 `.drvport/platforms/d21x/checks/` 是核对契约的首选。最终交付应列明每款实际改写、构建、比对及真板证据，单列尚未具备的硬件条件和剩余失败，避免以步骤完成数替代驱动验收数。
