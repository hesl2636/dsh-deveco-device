# dsh-deveco-device

**DeepSeek Harness (DSH) 原生全栈插件（Host + 原生右侧栏面板 + Windows→WSL 透明桥接）** — 基于 `gcw_xMTB3PXk/deveco-device-cli`（`L1-AI-Adapter` 分支）改造，完整保留 **23 步驱动迁移流水线（`drvport` / `.hm2b`、`atomic-drvport@4.4.0`、21 道机器门禁与 `d21x` 契约 611 个文件零修改）**，同时内置 **Windows→WSL 透明执行桥接**与 **DSH Desktop 原生右侧栏控制台**，无需在 WSL 中重复安装 DSH 或 `.opencode` 软链。

---

## 核心特性

1. **Windows DSH Desktop 直接桥接 WSL（免在 WSL 重装 DSH）**
   - **三级自动解析**：
     1. 若在 DSH Desktop 中直接打开了 `\\wsl.localhost\<发行版>\...` 目录，自动提取发行版与 Linux 路径；
     2. 否则读取持久化绑定（`/hm2b-wsl set` 或右侧栏面板设置）或插件配置（`wslDistro` / `wslWorkdir`）；
     3. 未配置时自动选择本机默认 WSL 发行版，并在 WSL 原生 ext4 目录 `~/dsh-drvport/<项目名>` 下运行（避免 `/mnt/c` 交叉编译慢与软链问题）。
   - **双轨分工**：23 步 `hm2b` 运行器、自动续推钩子、写保护门禁、源码拉取与 `Xuantie-900` 交叉编译全部通过 `oh_wsl_exec` / `oh_wsl_fs` 在 **WSL** 执行；串口读取（`oh_serial`）与烧录（AiBurn）照常使用 **Windows 宿主机**能力。
   - **全平台兼容**：在 Linux / 原生 WSL 中运行时自动退化为本地模式，零配置切换。

2. **DSH Desktop 原生右侧栏控制台（与「文件 / 终端 / 浏览器」平级）**
   - 遵循官方 `@deepseek-ai/dsh-client-ui-sidebar-right` + `exports["./client"]` + Typert RPC 协议，支持停靠、分栏、浮窗、全屏与自动明暗主题适配。
   - 4 个实时视图：
     - **23 步流水线**：`analysis / migration / validation` 三阶段进度条、23 步状态、21 道机器门禁状态、当前步骤任务书与耗时/等待提示；
     - **控制与证据**：表单式一键启动 `/hm2b-run`、暂停 / 恢复 / 重试 / 二次确认取消、最近 hook trace 与证据文件清单；
     - **WSL 环境**：发行版下拉切换、Linux 目录绑定、一键安装/校验能力包、Node/Git/Python/SCons/`hm2b platform check d21x` 一键自检；
     - **串口与烧录**：本机 COM 串口实时列表、最近镜像产物与串口日志摘要。
   - 首次执行 `/hm2b-run` 时自动呼出右侧栏面板（可通过配置 `autoOpenSidebarPanel: false` 关闭），也可随时在右侧栏引导页点击「驱动迁移控制台」或输入 `/hm2b-ui` 打开。

---

## 快速上手（Windows DSH Desktop）

### 1. 安装插件

1. 打开 **DeepSeek Harness Desktop** → 左侧 **Plugins（插件）** → **Add plugin（添加插件）**。
2. 填入本插件目录的绝对路径（或打包生成的 `.tgz` 路径 / npm 包名 `dsh-deveco-device`）并启用。
   > 若在 Linux / WSL 中使用 `dsh tui` / `dsh web`，可执行 `dsh plugin --profile web add <目录或.tgz>`。

### 2. 确认 WSL 桥接目标（可选，不配也会自动选择默认发行版）

```text
/hm2b-wsl status                         # 查看当前解析到的 WSL 发行版与 Linux 目录
/hm2b-wsl list                           # 列出本机所有 WSL 发行版
/hm2b-wsl set Ubuntu-24.04 ~/work/d21x   # 切换到指定发行版与 Linux ext4 工作目录
/hm2b-wsl check                          # 一键探测 Node/Git/Python/SCons 与 d21x 就绪状态
```

### 3. 直接启动 23 步驱动迁移（`/hm2b-run`）

在 DSH 聊天框（或右侧栏「控制与证据」表单）直接输入原版入口命令（若目标 WSL 目录尚未安装 `.hm2b/`，会自动校验全部 611 个文件 SHA-256 并原样展开）：

```text
/hm2b-run d21x https://gitcode.com/gcw_xMTB3PXk/luban-lite-d21x https://gitcode.com/openharmony/kernel_liteos_m/tree/74db625042a6b2a75d63b6f5d7aff8e7f1e214de
```

支持全部原版参数：`--drivers <d1,d2>`、`--reuse-baseline <run-id>`、`--allow-local-gates`、`--new`。

---

## 步骤内并发

主控在当前会话已启动、正在执行的步骤中调用 `oh_drvport_parallel`。手动启动 runner 时，给 `run`、`status` 和 `submit` 传入相同的 DSH `--session-id`。没有匹配的活动步骤、宿主禁止委派或未挂载可预留子会话的本地 Provider 时，按串行方式执行。

- `survey`、`osapi-scan`、`osapi-map` 推荐只读分析。仅 `driver-port`、`integrate`、`consume`、`cases` 支持 `scoped_write`。每批最多 16 个分片，驱动和写入路径不能交叉。
- 分片通过 `oh_wsl_fs` 访问派发时绑定的工作目录，写入只允许 `write` 和 `edit`，禁止链接、受保护路径和发行版覆盖。Shell、安装、构建、硬件操作、再次派发和流水线提交由主控负责。
- 在右侧栏「控制与证据」查看进度、阻塞原因和审计告警，可中止单个分片或整批任务。已完成的成果会保留。主控复核证据草稿并处理未完成项后再推进步骤。

| 插件配置 | 默认值 | 说明 |
| --- | --- | --- |
| `enableParallelSubagents` | `true` | 允许新波次，关闭时不打断已有分片 |
| `parallelMaxConcurrency` | `4` | 范围 1–8，实际并发取会话上限、单次请求、宿主上限和分片数的最小值 |
| `parallelTimeoutSec` | `600` | 单个分片的默认超时秒数，范围 60–1800 |

```text
/hm2b-parallel status
/hm2b-parallel max 2
/hm2b-parallel timeout 900
/hm2b-parallel stop drv-uart
/hm2b-parallel stop
```

## 斜杠命令一览

| 斜杠命令 | 用途 |
| --- | --- |
| `/hm2b-run <平台> <厂商源码> <目标 LiteOS 源码>` | 启动 23 步驱动迁移流水线（自动桥接 WSL、自动安装能力包、自动呼出右侧栏） |
| `/hm2b-status` | 即时查看当前步骤、耗时与等待原因（零 LLM 调用） |
| `/hm2b-pause` | 暂停当前 run（支持 `--wait-for-user --reason-code <code?> --note "..."`） |
| `/hm2b-resume` | 恢复已暂停的 run（失败步骤可加 `--retry`） |
| `/hm2b-cancel` | 经用户确认后取消当前 run 并置为终态 |
| `/hm2b-wsl [status \| list \| set \| clear \| check]` | 查看/切换 WSL 桥接目标并执行 WSL 环境与 `d21x` 自检 |
| `/hm2b-parallel [status \| on \| off \| max <n> \| timeout <秒> \| stop [分片ID]]` | 查看、配置和中止当前会话的分片任务 |
| `/hm2b-ui` | 打开原生右侧栏控制台（TUI/无 GUI 模式下提供备用浏览器链接） |
| `/chipadapt [目标]` | 启动 L0 芯片适配 / XTS Conductor DAG 编排流程 |
| `/oh-review` / `/oh-debug` / `/oh-feedback` / `/oh-keil` / `/oh-status` | L0 代码检视、调测、双层案例沉淀、Keil MDK 转换与 DAG 台账 |

---

## 25 个原生注册工具

- **WSL 透明桥接与驱动迁移（L1-AI-Adapter）**：`oh_wsl_exec`（终端富卡片）、`oh_wsl_fs`（Diff/读写富卡片）、`oh_wsl_env`、`oh_drvport_install`、`oh_drvport_parallel`、`route_form`
- **构建 / 验证 / 烧录 / 调测**：`oh_compile`、`oh_verify`、`oh_set`、`oh_flash_device`、`oh_jlink_flash`、`oh_jlink_debug`、`oh_l0_logs`、`log_parser`、`scaffold`、`intake_form`
- **Conductor 编排**：`conductor_plan`、`conductor_dispatch`、`conductor_status`、`conductor_checkpoint`
- **案例沉淀与外围工具**：`oh_feedback`、`oh_keil`、`oh_source`、`oh_serial`、`oh_env`

## 开发者构建与测试

```bash
pnpm install
pnpm run check       # typecheck + Host/Client build + vitest (含 WSL 端到端实测)
pnpm run pack:tgz    # 生成可分发给 DSH Plugin Manager 的 .tgz 包
```

## 开源许可

Apache-2.0（保留上游 Huawei Device Co., Ltd. 与 `gcw_xMTB3PXk/deveco-device-cli` 版权声明）。
