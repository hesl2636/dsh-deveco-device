<div align="center">

<img src="./assets/icon.svg" alt="dsh-deveco-device logo" width="84" height="84" />

# dsh-deveco-device

**DeepSeek Harness (DSH) 原生全栈插件 — OpenHarmony 驱动迁移（23 步 `drvport`）与南向芯片适配工作台**

[![DSH Compatibility](https://img.shields.io/badge/DSH-0.3.0--rc.1%2B-2563eb.svg)](https://github.com/hesl2636/dsh-deveco-device)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D22.0.0-339933.svg)](https://nodejs.org/)
[![drvport](https://img.shields.io/badge/atomic--drvport-4.4.0%20(611%20files)-10b981.svg)](#驱动迁移-drvport-快速上手)
[![Runtime Deps](https://img.shields.io/badge/runtime%20deps-0-0ea5e9.svg)](#为什么选择-dsh-deveco-device)
[![License](https://img.shields.io/badge/License-Apache--2.0-orange.svg)](./LICENSE)

[快速上手](#驱动迁移-drvport-快速上手) ·
[架构总览](#架构总览) ·
[右侧栏控制台](#原生右侧栏控制台) ·
[步骤内并发](#步骤内可控并发-subagent) ·
[命令与工具](#命令与工具参考) ·
[配置说明](#插件配置参考) ·
[常见问题](#常见问题)

</div>

---

`dsh-deveco-device` 将上游 [`gcw_xMTB3PXk/deveco-device-cli`](https://gitcode.com/gcw_xMTB3PXk/deveco-device-cli)（`L1-AI-Adapter` 分支）完整改造为 **DeepSeek Harness 原生全栈插件**。它以零修改方式内嵌 `atomic-drvport@4.4.0` 全部 **611 个工作流与门禁资产**，通过 **Windows → WSL 透明执行桥接**与 **DSH Desktop 原生右侧栏控制台**，让开发者在 Windows 桌面端开箱完成从源码拉取、原生驱动移植、交叉编译到串口烧录验证的全链路工作。

---

## 为什么选择 `dsh-deveco-device`

| 维度 | 传统 CLI / OpenCode 方式 | `dsh-deveco-device`（DSH 原生全栈） |
| --- | --- | --- |
| **跨环境体验** | 需在 WSL 内单独安装配置 Agent 运行环境 | **Windows DSH Desktop 直接桥接 WSL**，Linux 构建走 WSL，串口与烧录走 Windows 宿主机 |
| **自包含安装** | 依赖外部仓库、手动软链 `.opencode/` 与多步 CLI 初始化 | **零三方运行时依赖**，插件内置全部技能、案例库与 611 个 SHA-256 校验的 `drvport` 文件，`/hm2b-run` 自动展开 |
| **可视化掌控** | 纯终端日志与命令行查询 | **DSH 原生右侧栏控制台**（与文件/终端/浏览器平级），实时呈现 23 步进度、21 道门禁、并发分片、WSL 与本机串口 |
| **多驱动提速** | 38 款驱动单代理逐个串行 | 内置**步骤内分片并发 Subagent**（`oh_drvport_parallel`），带代码级写域隔离锁、防重与反作弊审计 |
| **能力完整性** | 仅命令行脚本 | 完整覆盖 L1 23 步驱动迁移 + L0 芯片适配 Conductor DAG + XTS 验证 + JLink/UART 调测 + Keil MDK 转换 |

---

## 架构总览

```mermaid
flowchart LR
    subgraph WIN["Windows 宿主机（DSH Desktop）"]
        UI["原生右侧栏控制台<br/>lib/client.js · Typert RPC"]
        HOST["dsh-deveco-device Host<br/>25 工具 · 44 技能 · 16 命令"]
        GUARD["生命周期守卫<br/>turn-stopping · pre-execute 写域锁"]
        PAR["步骤内并发调度器<br/>ctx.subagents (1–8 Workers)"]
        HW["宿主机硬件直连<br/>oh_serial · AiBurn · JLink · Keil"]
    end

    subgraph WSL["WSL2 Linux ext4 工作区（~/dsh-drvport/...）"]
        BRIDGE["oh_wsl_exec / oh_wsl_fs<br/>Base64 零注入桥接"]
        HM2B["hm2b Runner · 23 步状态机<br/>21 道机器门禁 · 611 原样文件"]
        BUILD["源码拉取 · 交叉编译 · 纯度检查<br/>.drvport/evidence/*.json"]
    end

    UI <-->|Typert IPC / Stream| HOST
    HOST --> GUARD
    HOST --> PAR
    PAR -->|写域强隔离| GUARD
    HOST --> HW
    HOST -->|透明桥接| BRIDGE
    BRIDGE --> HM2B
    HM2B --> BUILD
```

---

## 驱动迁移（`drvport`）快速上手

> 以下流程遵循上游 [`drvport` 快速上手](https://gitcode.com/ohos-devplatform/deveco-device-cli/issues/28) 极简约定：复制即用，无需手工初始化 `.opencode` 或在 WSL 内重装 DSH。

### 一、前提条件

- **DeepSeek Harness**：`>= 0.3.0-rc.1`（支持 Desktop / Web / TUI）
- **Windows 用户**：已启用 **WSL2**，目标发行版内具备 `node >= 20` 与 `git`（宿主机 COM 串口与烧录工具继续使用 Windows 本地设备）
- **Linux / 原生 WSL 用户**：本地具备 `node >= 20` 与 `git`（自动降级为本地模式，零额外配置）

### 二、安装插件

- **DSH Desktop（推荐）**：打开 **DeepSeek Harness Desktop** → 左侧 **Plugins（插件）** → **Add plugin（添加插件）** → 输入本插件目录的绝对路径、`.tgz` 路径或包名 `dsh-deveco-device` 并启用。
- **DSH Web / TUI（Linux / WSL）**：
  ```bash
  dsh plugin --profile web add <插件目录或.tgz路径>
  ```

### 三、确认 WSL 工作区（可选）

Windows 下不配置也会自动探测默认 WSL 发行版并在 Linux ext4 目录 `~/dsh-drvport/<工作区>` 中执行（避开 `/mnt/c` 性能与软链问题）。如需绑定特定发行版或先做环境自检，在会话中输入：

```text
/hm2b-wsl status                         # 查看当前解析的 WSL 发行版与 Linux 目录
/hm2b-wsl list                           # 列出本机可用 WSL 发行版
/hm2b-wsl set Ubuntu-24.04 ~/work/d21x   # 持久化绑定指定发行版与 Linux ext4 目录
/hm2b-wsl check                          # 一键检测 Node / Git / Python / SCons 与 d21x 就绪状态
```

### 四、启动驱动迁移

在会话框（或右侧栏「控制与证据」表单）直接执行原版入口命令：

```text
/hm2b-run d21x <厂商原始代码链接（含驱动）> <目标 LiteOS 代码链接>
```

示例：

```text
/hm2b-run d21x https://gitcode.com/gcw_xMTB3PXk/luban-lite-d21x https://gitcode.com/openharmony/kernel_liteos_m/tree/74db625042a6b2a75d63b6f5d7aff8e7f1e214de
```

常用参数（与上游完全兼容）：
- `--drivers <d1,d2>`：限定本次迁移的驱动列表
- `--reuse-baseline <run-id>`：复用已完成前 12 步的基线 run，直接从 `driver-port` 启动新批次
- `--allow-local-gates`：启用本地平台门禁信任链（校验 `.mjs.sha256` 边车）
- `--new`：允许在已有 run 的工作区开启新 run

> [!TIP]
> 首次执行 `/hm2b-run` 时，若目标目录尚未初始化，插件会自动校验并原样展开全部 611 个 `drvport` 文件（`.hm2b/`、`.drvport/`、`skills/`、`tasks/`），并自动呼出右侧栏「驱动迁移」控制台。启动后由 `drvport-architect` 主控按 `analysis → migration → validation` 23 步自动续推，每步经 `hm2b submit --step <id>` 过机器门禁，直至收尾。

### 五、进度控制与结果位置

| 操作 | 命令 / 入口 |
| --- | --- |
| 打开可视化控制台 | 会话右上角展开右侧栏选择「驱动迁移控制台」，或输入 `/hm2b-ui` |
| 查进度（阶段 / 步骤 / 等待原因） | `/hm2b-status`（零模型调用，或查看右侧栏「23 步流水线」） |
| 暂停 / 恢复 / 重试 / 取消 | `/hm2b-pause`、`/hm2b-resume`（失败加 `--retry`）、`/hm2b-cancel` |
| 中断续传 | 重开会话执行 `/hm2b-resume` 或直接说「继续驱动迁移」 |
| 步骤内并发调节与中止 | `/hm2b-parallel [status \| on \| off \| max <1-8> \| timeout <秒> \| stop [分片ID]]` |

**主要产物位置（位于绑定的 WSL / 本地工作区）**：
- 每步证据：`.drvport/evidence/<step>.json`
- 运行状态与日志：`.hm2b/runs/<run_id>/`、`logs/hm2b/<run_id>/`
- 取码结果（锁定 commit）：`code/`
- 镜像与串口日志：`tmp/img/*.img`、`docs/refs/*.log`

---

## 原生右侧栏控制台

插件通过官方 `@deepseek-ai/dsh-client-ui-sidebar-right` 与 Typert RPC 协议注册与「文件 / 终端 / 浏览器」平级的原生标签页，支持停靠、分栏、浮窗、全屏与自动明暗主题适配：

| 标签页 | 核心功能 |
| --- | --- |
| **23 步流水线** | `analysis` / `migration` / `validation` 三阶段进度条、23 步状态、21 道门禁通过/拒签详情、当前步骤任务卡摘要与人工等待原因 |
| **驱动矩阵** | 按批次和验证层展示每款驱动的状态。可筛选「待补验」查看缺项，悬停查看原始覆盖缺口说明 |
| **控制与证据** | 表单式启动 `/hm2b-run`、暂停 / 恢复 / 重试 / 二次确认取消、**并发子代理实时监控与中止**、Hook 轨迹与工作区证据清单 |
| **WSL 环境** | WSL 发行版切换、Linux 工作目录绑定、能力包一键校验/安装、Node / Git / Python / SCons / `hm2b platform check d21x` 一键自检 |
| **串口与烧录** | Windows 宿主机 COM 串口列表（与设备管理器同源，含设备名与 `VID:PID`）、一键刷新、最近 `.img` 镜像与串口日志 |

> 在无 GUI 的 TUI 环境下执行 `/hm2b-ui` 时，插件会自动启动带随机 Token 鉴权的本地环回仪表盘页面供浏览器查看。

### 如何核对验收结果

`23/23` 表示流水线步骤已结束。驱动矩阵单列静态检查和构建进度，「已通过」只统计上板通过与非上板终态通过。L1、L2、L3 分别按驱动去重，同一款的快照和事件可来自不同场景。旧记录中的 `batch incomplete` 和 `batch-coverage-gap` 归为待补验，原始文件保持不变。

DSH 在执行 `hm2b submit` 前核对已落盘的证据。先保存文件，再单独提交当前步骤。指定 `--drivers` 时只要求本批驱动交接计划。

| 步骤 | 缺项处理 |
| --- | --- |
| `driver-port` | 逐款写 `logs/ab-plan/<驱动>.md`，记录双侧命令、参数、判据、快照点、事件或该层的替代验证方法。硬件或源码阻塞要逐款留证 |
| `build` / `integrate` / `consume` | 核对同一镜像中的 A/B 命令和 H-06 注册符号，从真实注册结果导出注册表。检查兼容头是否将原生调用转发到 `rt_*` |
| `cases` / `green-compare` | 按场景核对 A/B 日志与快照，补测缺失场景。T1 需有 L1 输出、L2 快照和 L3 行为事件 |
| `closeout` | T2 核对构建、启动和 HAL 审查，T3 在终态表中指明 mini-native 与启动链证据。诊断失败或证据不足时按报告复验 |

### 逐款自动执行器（`driver-batch` v2）

一次启动后，插件把逐款迁移、编译、板测、比对、失败修复与续测串成一个队列。执行器随当前 run 安装到
`logs/hm2b/<run_id>/driver-batch/`（不改动 611 文件能力包；`hm2b.js run/resume/submit` 后由钩子自动触发，
`/hm2b-resume` 或跨会话恢复会重装同一份资产）。主控只需按每次输出末尾的 `[DSH_NEXT]` 工作单写源码/探针，
再执行返回的 `main.mjs --compile`；完成一款后自动继续下一款。

| 模式 | 作用 |
| --- | --- |
| 默认 / `--auto` | 分析全部驱动 → 自动增量编译所有就绪款 → 重新分析 → 写台账 → 输出下一工作单（不写源码） |
| `--compile` | 主控完成源码/回调/登记后调用；与 `--auto` 相同地自动编译并继续下一款 |
| `--review` | 只读复核（不编译、不改源码/证据；不抢锁），供 turn-stopping 续推与人工检查 |
| `--status [--json]` | 查看 `ledger.json` 摘要或原始 JSON |
| `--requeue <driver>` | 清零 attempts 并把被延后/误判的驱动重新入队 |
| `--prepare` | 提交前自动跑推进循环，合并 `driver-port` 的 purity/hal_seq 或 `build` 的 `ab_coexist` 字段；未完成时非零退出并拒绝提交 |
| `--mini-native <artifactDir>` | 记录独立 mini-native 变体构建/启动归属，生成 `mini-native/variant.json`（用于 T3） |

关键文件：`plan.json`（按当前 run 的 38 款清单与 `--drivers` 生成）、`plans/<driver>.md`（工作单）、
`static/<driver>/map.txt`（原版引用/映射）、`migration.json`（逐款结构化问题）、`ledger.json`（持久台账）、
`compile-<driver>.log`、`progress.json`（案件/场景采集断点）、`native-final-state` 草稿等。
`ledger.json` 记录每款 `status`（`verified|needs_author|needs_compile|compile_failed|deferred|hardware_blocked`）、
`attempts/max_attempts`、`failure_class/codes/issues`、`source_sig`、产物指针与 `next` 工作单：

- **不卡在首个缺件**：同一 `source_sig` 连续 `max_attempts`（默认 3，可用 `--max-attempts N` 或
  `DSH_BATCH_MAX_ATTEMPTS` 调整）无进展 → `deferred`，队列轮到下一款；源码/登记/计划变化会自动重新入队。
- **已完成款保留**：`verified` 且 `source_sig` 未变不重复编译；`--review` 不递增 attempts。
- **并发保护**：`.drive.lock` 防止 hook 与手动 `--compile` 重复推进；台账原子落盘。
- `ledger.verified` 仅表示**当前步骤的源码/静态/编译/纯度等检查通过**，不等于上板验收；`cases/green-compare`
  与 `build`/`burn` 的真实证据另行门禁，驱动矩阵明确区分「执行器在途」与「已验收」。

#### D21x 全量迁移与板测

D21x 全量以移植全部 38 款驱动为目标。执行器对每款检查真实对象、纯度、HAL（C0 收编除外）和构建链接段，并在 `migration_coverage.drivers` 记录通过名单。`integrate` 与 `closeout` 还会核对本轮的 H-06 注册日志。重复注册和初始化失败的行不能补足数量。指定子集的 `--drivers` 任务仍按选定范围执行。

- `board_limited` 只影响板测。CAP 缺脉冲源或 SPI 缺对端时，仍须完成驱动迁移与真实注册。NAND 板上有 NOR 驱动源码时仍须迁移。硬件隔离需要 SDK 与板级证据。
- `--auto`、`--compile`、`--prepare` 会在编译前匹配 Luban-Lite 原版驱动的源码摘要与当前配置，在改写计划指定的位置补齐缺少的 VE/WRI 原生头、SDMC/I2S 原生驱动及四款的测试文件。旧版已知错误探针会备份后替换，手工登记、未知实现和只读复核均保留原件。SDK 与模板不匹配时由 DSH 按工作单适配。
- VE 使用内存 JPEG 解码，WRI 在清除前只读采样，SDMC 对已枚举的 AIC8800 SDIO 设备持锁读取 CCCR，I2S 经内部 DMA 环回核对样本。缺少设备、超时、无事件、回读不一致仍会失败。`probe_repair` 会把无效测量路径交回 DSH，工作单给出 SDK 依据和修复方法。修复后执行 `--compile`，提交准备时清除已失效的受限声明。自动调整生成的 TLV320 初始化顺序时，原件保存在本轮 `driver-batch/previous/`，自定义初始化由工作单处理。
- 板测独立计数。T1 的真实读回与事件、T2 的构建启动与 HAL、T3 的独立 mini-native 启动链要求均保留。存在 SKIP 时不得标记 `final: true`。

> 此前试点接管时 16/38 已过 T2 源级检查；加入 5 款 T1 legacy 登记与 3 条结构化硬件限制后，
> 合成 run 达到 23 verified（16 T2 + 5 T1 + qspi/spinand 源级）+ 12 needs_author + 3 hardware_blocked。
> 12 款 T1 仍需真实探针/配置（见 [`docs/REAL-PILOT.md`](./docs/REAL-PILOT.md)），T3 仍须独立变体 + 真板启动链。
> 审计与修复清单见 [`docs/D21X-38-REAL-AUDIT.md`](./docs/D21X-38-REAL-AUDIT.md)。

#### 显式命令登记（旧 CLI / 别名 / 多场景）

默认 `DSH_AB_EXPORT(driver, probe_original, probe_native)` 生成 `ab_<driver>_a/b`。已有可用 CLI 时可不改测试源码，
用显式登记复用（优先级：run 内 `registrations.json` > 项目 `.drvport/native-ab-registrations.json` >
`logs/ab-plan/<driver>.md` 中 ```` ```dsh-ab ```` 代码块 > `DSH_AB_EXPORT` 推导 > 默认 `ab_<x>_a/b`）：

```json
{
  "schema": "dsh.driver-ab-registrations/v1",
  "drivers": {
    "dma": { "probes": [{
      "name": "dma_memcpy", "scenario": "readback-event", "protocol": "legacy",
      "a_cmd": "test_dma_memcpy 4096", "b_cmd": "test_dma_native memcpy 4096",
      "a_readback": "len (\\d+)/\\d+", "b_readback": "len (\\d+)/\\d+",
      "a_event": "^DMA complete, callback", "b_event": "^DMA complete, callback",
      "ignore_patterns": ["^rtt2los: .*$"], "volatile_patterns": ["^DMA memcpy test:.*$"]
    }] }
  }
}
```

- 命令首 token 必须不同且都在本轮 ELF 的 `__fsym_*` 中；命令只按空白分词、禁止 shell 元字符；串口只发送计划内命令。
- `protocol:"dsh"`（默认）仍要求真实 `DSH_RESULT/DSH_SNAP/DSH_EVENT` 标记；`protocol:"legacy"` 从真实回显提取：
  readback 正则恰好 1 个捕获组且只匹配一次；event 正则 0 组=**匹配次数**（推荐的真实行为事件计数），1 组=唯一正整数捕获；
  `post_prompt_ms`（≤15000）可等待提示符后的异步事件（如 RTC 闹钟回调）。
- 探针静态审查会拒绝：缺回调、签名不符、两侧函数体归一化后相同、只调同一 API、只填常量、缺读回/事件；
  审查问题进入 `registration` 失败码，`cases` 发布前还会再次拦截。
- 事件计数必须是真实行为事件（回调/中断/样本/应答），不得拿时钟、行号、传输长度或带宽值充数。
  完整示例与 5 款真实日志验证见 [`docs/real-migration/native-ab-registrations.json`](./docs/real-migration/native-ab-registrations.json)。

#### 硬件限制 vs 软件缺口

`blocked_drivers` 只有在 **硬件类** 且 **有可回查 evidence 文件** 时才隔离：`kind` 为
`hardware_missing | board_variant | unsupported_in_sdk`，reason 不得含 `占位/残余/部分/未完成/需重写/placeholder/stub/...`。
覆盖缺口（`batch incomplete`、`batch-coverage-gap`）永远不是硬件限制；旧历史数据没有 `kind` 时按保守规则推断，
`display`（残余改写）、`dce`（旧理由含占位）、`spinor`（旧理由含需重写）会**重新入队**。真源复核后的新 run 建议：

- `dce` → `kind:"unsupported_in_sdk"`（D21x SDK/硬件无 DCE：`AIC_DCE_DRV`、DCE 时钟/复位仅 d12x）；
- `spinor` → `kind:"board_variant"`（本板 NAND-only，QSPI0=SPINAND，无 d211 NOR 板型）；
- `spi` → `kind:"board_variant"`（仅 QSPI1-4 且 BUS_SPI 才注册 SPI 总线，本板未启）；
- `display` → 软件缺口，不得登记硬件限制。

结构化 JSON 建议与证据见 [`docs/real-migration/blocked-drivers.json`](./docs/real-migration/blocked-drivers.json) 与
[`docs/audit/blocked-drivers.suggested.json`](./docs/audit/blocked-drivers.suggested.json)。

#### T3 独立 mini-native 变体

T3 不再凭主镜像启动日志中的一行 `DSH_CHAIN` 通过。`closeout` 对 T3 强制校验 `mini-native/variant.json`：
独立 defconfig/镜像/ELF/map 摘要且不同于主构建、唯一 `boot_version`、`DSH_MINI_NATIVE_BOOT <variant_id> <boot_version>`
启动标记、变体 ELF 内 `__fsym_dsh_t3_chain_<driver>` 与格式串、每款唯一正字节 `DSH_CHAIN <driver> mini-native <N>`
读回、捕获日志摘要/归属与串口端口一致；模拟（`simulated:true`）记录默认拒绝。真板未验证时只能构建级校验，
不得宣称 T3 通过。构建配方、schema 与真板流程见 [`docs/T3-MINI-NATIVE.md`](./docs/T3-MINI-NATIVE.md) 与
[`docs/t3-producer/`](./docs/t3-producer/)。

#### 失败修复与恢复边界

- `cases` 在发布前即对每对 A/B 重新判定 L1/L2/L3；失败对自动定向重测一次，仍失败则不发布并保留断点；
  因此真实 `hm2b` 无需重开已完成的 `cases` 步骤即可修复比对失败。
- 真实 `hm2b 0.3.0` 没有 reopen/rollback：gate 拒绝时当前步骤仍 active，修好证据后直接再 `submit` 即可；
  `resume --retry` 只用于 paused 且当前步骤 failed 的场景；已完成步骤不可重开，必要时
  `/hm2b-run --reuse-baseline <run-id>` 新建 run 或 `/hm2b-run --new`，**不得直接改 `.hm2b` 状态或手写事件**。
- 串口：租约到期/心跳短暂为空/`live.log` 轮转/serialhub 重启（烧录后新 pid）、超时、SIGINT/SIGTERM/Abort
  均有清理与重连处理；命令队列、claim 与锁不会泄漏；失败对从 A 重跑、完好对校验摘要后复用。
- `--reuse-baseline`/复制项目：`native-inventory.json` 中绝对 `drv_dir` 会按当前项目重定位；`tmp/bin/scons`
  的硬编码 ROOT 若不属于当前项目则改用当前 SDK 的 SCons；旧版执行器写过的
  `aic_drv_dsh_ab_native.h` 会在备份后升级（仅工具生成的旧版本）。

#### 共享判定与面板

`src/drvport/coverage.ts` 统一导出 `classifyBlocker` / `isHardwareBlocker` / `looksLikeHardwareReason`，被
`submission.ts`、`anti-fraud.ts`、驱动矩阵与执行器镜像使用。面板在驱动矩阵上叠加 `ledger` 在途状态
（当前工作单、attempt、失败分类、deferred、hardware_blocked、更新时间），不改变原有基于证据的
verified/incomplete/skipped 统计，也不把在途显示当作验收。

---

## 步骤内可控并发 Subagent

为解决多驱动/多模块步骤串行耗时过长的问题，同时保持 `hm2b` 23 步状态机与 21 道门禁的严格因果链，插件提供原生**步骤内分片并发**工具 `oh_drvport_parallel` 与专用角色 `oh-role-drvport-worker`：

- **分片适用范围**
  - **只读分析（`readonly`）**：推荐用于 `survey`、`osapi-scan`、`osapi-map`；
  - **独占写域（`scoped_write`）**：仅允许用于 `driver-port`、`consume`，每波次最多 16 个分片，派发前强制校验驱动不重复、写域路径两两不相交。`integrate` 与 `cases` 由主控串行执行。
  - **硬件与全局构建独占步**（`fetch` / `flash-gate` / `kernel-port` / `baseline-build` / `build` / `serial` / `burn` / `closeout` 等）：严禁并发写。
- **代码级安全护栏（`tools/pre-execute` + 目标端路径校验）**
  - 分片子代理仅能通过 `oh_wsl_fs`（`write`/`edit`）操作自身声明的 `write_paths`，自动拒绝符号链接/硬链接、越界路径、`.hm2b/`、`.drvport/evidence/`、`workflows/`、`.git/` 与跨发行版覆盖；
  - 禁止分片直接执行 Shell、`git fetch`/`commit`（防 `.git/index.lock` 竞争）、全量构建（`scons`）、烧录、递归派发或 `hm2b submit`；
  - `agent/turn-stopping` 自动续推自动跳过托管分片，汇总后插件还会做轻量反作弊扫描（如检测 `#define ... rt_*` 宏别名），统一交由主控合入共享文件并提交。
- **容错与实时控制**
  - 局部失败采用 **`collect_all`** 策略：健康分片继续完成并保留成果，主控只需单独处理失败/超时分片；
  - 每波次结束会把逐波次/逐驱动耗时持久化到 `.hm2b/runs/.hooks/telemetry-<runId>.json`，重启 DSH 后仍可在驱动矩阵查看累计耗时；多驱动分片按比例均摊并标 `~`（0 秒不虚增）；
  - 驱动矩阵区分「受限跳过」（有诊断依据的受限终态 `SKIP`）、「终态 PASS（非上板）」（T2 `t2_build_only` / C0 `c0_absorb_no_axis` / `no_cli_face`）与「上板 PASS」（`board_ab_pass` 或板上证据）；批次模式里「批次未到」的 `SKIP` 仍计入「待开始」；
  - 随时可通过命令或右侧栏「控制与证据」调整并发度或中止单个/全部分片：

```text
/hm2b-parallel status           # 查看当前并发配置、活跃分片与护栏拦截数
/hm2b-parallel max 2            # 设置并发上限（1–8，自动不超过宿主 maxActiveSubagents）
/hm2b-parallel timeout 900      # 设置单分片超时（>=60 秒，无上限；默认 1200 秒）
/hm2b-parallel timeout 0        # 不限时（0 / off / none / unlimited 均可）
/hm2b-parallel off              # 关闭并发（不中断已运行分片，后续回退串行）
/hm2b-parallel stop drv-uart    # 中止单个分片；省略 ID 则中止整波次
```

---

## 命令与工具参考

### 斜杠命令（16 个）

| 分组 | 命令 | 用途 |
| --- | --- | --- |
| **驱动迁移（L1）** | `/hm2b-run <平台> <厂商源码> <目标源码>` | 启动 23 步驱动迁移（自动安装能力包、桥接 WSL、打开侧边栏） |
| | `/hm2b-status` | 零模型调用查询当前步骤、耗时与等待原因 |
| | `/hm2b-pause` / `/hm2b-resume` / `/hm2b-cancel` | 暂停、恢复（支持 `--retry`）与取消当前 run |
| | `/hm2b-wsl [status \| list \| set \| clear \| check]` | 管理 WSL 发行版/目录绑定与执行环境自检 |
| | `/hm2b-parallel [status \| on \| off \| max \| timeout \| stop]` | 查看、调整与中止步骤内并发子代理 |
| | `/hm2b-ui` | 呼出原生右侧栏控制台（TUI 下提供备用浏览器链接） |
| **芯片适配（L0）** | `/chipadapt [目标]` | 启动 L0 芯片适配与 XTS Conductor DAG 编排 |
| | `/oh-review` / `/oh-debug` | OpenHarmony 南向代码检视 / JLink 与 UART 调测（含 `/code-review`、`/debug` 别名） |
| | `/oh-feedback` / `/oh-keil` / `/oh-status` | 双层案例库沉淀 / Keil MDK 工程转换 / Conductor DAG 台账 |

<details>
<summary><strong>展开查看全部 25 个原生工具与 44 份内置技能/角色</strong></summary>

#### 25 个原生工具
- **WSL 桥接与驱动迁移（6）**：`oh_wsl_exec`（终端富卡片）、`oh_wsl_fs`（Diff/读写富卡片）、`oh_wsl_env`、`oh_drvport_install`、`oh_drvport_parallel`、`route_form`
- **编译 / 验证 / 烧录 / 调测（10）**：`oh_compile`、`oh_verify`、`oh_set`、`oh_flash_device`、`oh_jlink_flash`、`oh_jlink_debug`、`oh_l0_logs`、`log_parser`、`scaffold`、`intake_form`
- **Conductor DAG 编排（4）**：`conductor_plan`、`conductor_dispatch`、`conductor_status`、`conductor_checkpoint`
- **外围与案例库工具（5）**：`oh_feedback`、`oh_keil`、`oh_source`、`oh_serial`、`oh_env`

#### 44 份内置技能与角色
- **L1 `drvport` 技能（28）**：`driver-migration`、`d21x-native-port`、`d21x-driver-port`、`d21x-image-build`、`d21x-image-burn`、`d21x-case-run`、`hm2b-workspace` 等全套技能
- **L0 业务技能（7）**：`oh-deveco-device`、`oh-chipadapt-l0`、`oh-conventions-review`、`oh-keil`、`task-design-planner`、`task-intake`、`validate`
- **专家角色技能（9）**：`oh-role-drvport-architect`、`oh-role-drvport-worker`、`oh-role-conductor`、`oh-role-code-agent`、`oh-role-code-reviewer`、`oh-role-build-fix`、`oh-role-debug-agent`、`oh-role-debug-fixer`、`oh-role-test-verifier`

</details>

---

## 插件配置参考

可在 DSH 插件设置面板或 profile 的 `cordis.patch.yml` 中按需覆盖配置项：

```yaml
- id: dsh-deveco-device
  config:
    wslDistro: Ubuntu-24.04
    wslWorkdir: ~/work/d21x
    autoOpenSidebarPanel: true
    enableParallelSubagents: true
    parallelMaxConcurrency: 4
    parallelTimeoutSec: 1200
```

| 配置项 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `enableWslBridge` | `boolean` | `true` | Windows 下自动桥接 `drvport` 23 步流水线至 WSL |
| `wslDistro` | `string` | 自动探测 | 固定目标 WSL 发行版名称（如 `Ubuntu-24.04`） |
| `wslWorkdir` | `string` | `~/dsh-drvport/<slug>` | 固定 WSL 内的 Linux 工作目录 |
| `autoOpenSidebarPanel` | `boolean` | `true` | 调用 `/hm2b-run` 时自动展开右侧栏控制台 |
| `enableParallelSubagents` | `boolean` | `true` | 允许新波次步骤内并发（关闭不打断已有分片） |
| `parallelMaxConcurrency` | `number` | `4` | 并发上限（范围 `1–8`，自动夹紧至宿主上限） |
| `parallelTimeoutSec` | `number` | `1200` | 单个分片超时秒数（`0` 表示不限时；`>= 60` 无上限，按安全整数；默认 1200） |
| `casesDir` | `string` | `~/.dsh/deveco-device/cases` | `/oh-feedback` 用户案例库可写目录 |
| `projectDir` | `string` | 当前会话目录 | 显式覆盖 OpenHarmony 工作区根目录 |
| `enableLegacyCommandAliases` | `boolean` | `true` | 未冲突时注册 `/code-review` 与 `/debug` 别名 |
| `keilWorkRoot` / `keilConverterUrl` | `string` | 默认内置 | 自定义 Keil MDK 转换工作目录或离线模板仓库地址 |

---

## 环境体检、AiBurn 防重启与完整测试流程（2026-12-24）

真实板测遇到的两类环境问题已经有专门脚本与流程（详见
[`docs/DSH-FULL-TEST-RUNBOOK.md`](./docs/DSH-FULL-TEST-RUNBOOK.md) 与
[`docs/AIBURN-RECOVERY.md`](./docs/AIBURN-RECOVERY.md)）：

- **DSH 环境体检**：`powershell -NoProfile -ExecutionPolicy Bypass -File scripts/dsh-env-preflight.ps1`
  （只读核对 lib/DSH 进程是否加载最新构建、WSL 绑定、旧 run 是否可复用、COM7/serialhub/AiBurn 状态）。
  构建后完全重启 DSH 才会加载新插件；可用 `scripts/dsh-restart.ps1` 在外部 PowerShell 一键重启。
- **AiBurn 频繁重启/掉设备**：根因是 `d211-flash-auto.sh` 默认 `RELOAD_MODE=ini` 每次强杀重开 AiBurn，
  且重启后连接日志可能早于脚本基线，导致误报「未等到设备」并触发重试循环。现在：
  1. 随 run 安装的 `logs/hm2b/<run>/driver-batch/aiburn.mjs` 提供 `--check`（只读诊断）、
     `--recover --start`（不重启 AiBurn 的恢复续烧）、`--start-burn`（复用已连接实例 UIA 开始）、
     `--reenter-brom`；**永不调用 `restart_aiburn.ps1` / 杀 AiBurn**。
  2. `guardAiBurnRestartCommand` 增加 10 分钟重启预算：同一 agent 首次可控制性 reload 一次，之后
     默认 ini / `--reload-mode uia` 兜底 / 直接 `Stop-Process AiBurn` 全被拦截并给出安全替代；
     `--skip-reload` 始终允许，强制重启用 `DEVECO_ALLOW_AIBURN_RESTART=1`。
  3. `oh_wsl_exec` 在 `d211-flash-auto.sh` 退出 2 /「未等到设备」后追加恢复指令，不再让 Agent
     盲目重跑默认 ini。
  4. 烧完自动恢复 serialhub（`--start-burn`/`--recover`）并提示核对 `serialhub open=1`、
     `deviceConnected` 与 `boot_version`。

> 首次换镜像允许一次控制性 reload；失败/重试阶段只走 `--skip-reload` 或 `aiburn.mjs`。
> 仍无法枚举 USB 时才人工短按 K1；再不行才按住 K2(iBOOT) 短按 K1(RESET)。**无论如何都不要再重启 AiBurn**。

## 常见问题

<details>
<summary><strong>Q1：为什么本地修改或升级插件后，右侧栏没有立刻生效？</strong></summary>

DSH Desktop 会在启动时加载插件的 `lib/index.js`（Host）与 `lib/client.js`（右侧栏 UI）。更新源码或重编后，**完全退出并重启一次 DSH Desktop** 即可加载最新版本。可用 `scripts/dsh-restart.ps1`（外部 PowerShell 运行）并随后执行 `scripts/dsh-env-preflight.ps1` 确认 `loaded build OK`；在重启前，旧进程仍运行旧构建。

</details>

<details>
<summary><strong>Q2：WSL 中已经用 nvm / fnm / volta 安装了 Node，自检仍提示未找到？</strong></summary>

`oh_wsl_exec` 与桥接脚本已内置 `nvm` / `fnm` / `volta` / `~/.local/bin` 的 `PATH` 兜底探测。若 Node 安装在自定义路径，请将其加入 WSL 对应用户的 `~/.profile` 或 `~/.bashrc`，再点击右侧栏「一键环境 & d21x 自检」。

</details>

<details>
<summary><strong>Q3：为什么子代理报错 <code>DRVPORT_PROTECTED_PATH</code> 或 <code>PARALLEL_SCOPE_VIOLATION</code>？</strong></summary>

这是插件的写保护守卫正常工作：
- `.hm2b/runs/**`、`.hm2b/latest.json`、`workflows/*.yaml` 只能由 `hm2b` 运行器维护，禁止 Agent 直接改写；
- 并发分片子代理只能修改派发时声明的 `write_paths`，如需改动顶层 `Kconfig` / 公共 `SConscript` 等共享文件，应交由主控代理在汇总阶段统一合入。

</details>

<details>
<summary><strong>Q4：为什么右侧栏「串口与烧录」里的串口和设备管理器不一致？</strong></summary>

面板直接读取 Windows `Win32_PnPEntity (PNPClass='Ports')` 与 `Win32_SerialPort` 元数据（被动刷新不会打开/复位开发板串口）。插拔 USB 转串口线后，点击面板右上角「刷新串口」即可立即重扫。

</details>

---

## 目录结构与开发指南

<details>
<summary><strong>项目目录结构</strong></summary>

```text
dsh-deveco-device/
├── assets/
│   ├── agents/               # 9 份专家角色定义（含 drvport-architect / drvport-worker）
│   ├── cases/                # 预置南向芯片适配只读基线案例库
│   ├── drvport/              # 原样打包的 611 文件 pack.tar.gz + manifest.json + 28 技能
│   ├── intake-form/          # 信息采集与路由 HTML 表单资源
│   ├── scripts/              # Windows 工具链探测与源码同步脚本
│   ├── skills/               # 7 份 L0 南向业务技能与契约
│   └── icon.svg              # 插件图标
├── src/
│   ├── client/               # DSH Desktop 原生右侧栏面板（React + Typert RPC 客户端）
│   ├── conductor/            # L0 Conductor DAG 调度与状态持久化引擎
│   ├── core/                 # 插件路径解析与双层案例库检索
│   ├── drvport/              # 能力包安装、生命周期钩子、步骤内并发调度与写域策略
│   ├── dsh/                  # Cordis 工具/命令/技能适配器
│   ├── native-tools/         # oh_env / oh_serial / oh_source / oh_keil 原生实现
│   ├── panel/                # Host 侧快照聚合、Typert RPC 描述符与 TUI 兜底服务
│   ├── tools/                # 芯片适配、编译、验证、烧录、日志与表单工具
│   └── wsl/                  # 三级 WSL 目标解析、Base64 桥接与 WSL 工具
├── tests/                    # 9 套自动化测试（Cordis 隔离、WSL 端到端、并发护栏与回归）
├── cordis.patch.yml          # DSH 标准 Bundle 挂载声明（含防双挂载守卫）
└── package.json              # DSH Manifest v1（含 exports["./client"]，零运行时依赖）
```

</details>

### 本地构建与验证

```bash
pnpm install
pnpm run typecheck   # TypeScript 严格类型检查
pnpm run build       # 构建 Host (lib/index.js)、Client (lib/client.js) 与 .d.ts
pnpm run test        # 运行全量 Vitest 测试（含真实 WSL ext4 与 Cordis v4 隔离测试）
pnpm run check       # 一键执行 typecheck + build + test
pnpm run pack:tgz    # 生成可分发给 DSH Plugin Manager 的零依赖 .tgz 包
```

---

## 致谢与开源许可

- 本项目基于 [Huawei Device Co., Ltd.](https://gitcode.com/ohos-devplatform/deveco-device-cli) 与 [`gcw_xMTB3PXk/deveco-device-cli`](https://gitcode.com/gcw_xMTB3PXk/deveco-device-cli)（`L1-AI-Adapter` 分支）改造适配 DeepSeek Harness 生态。
- 采用 [Apache-2.0](./LICENSE) 开源许可证发布。
