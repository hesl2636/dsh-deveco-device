---
name: oh-deveco-device
description: >-
  DeepSeek Harness (DSH) native skill for OpenHarmony southbound chip adaptation and device development.
  Use whenever the user mentions: 芯片适配, 移植, bring up, 跑起来, L0, LiteOS-M, OpenHarmony 南向, XTS 兼容性测试,
  代码检视, CR, 故障调测, 崩溃, HardFault, 卡死, 编译失败, 经验沉淀, 案例反馈, OHOS 转 Keil, 转 MDK, uvprojx,
  串口扫描, 源码拉取, hb 编译, JLink 烧录/调试.
---

# OpenHarmony 南向开发插件（`dsh-deveco-device`）

本插件已将 OpenHarmony 南向芯片适配、XTS 验证、故障调测、代码检视、案例沉淀及 Keil 转换能力**原生注册为 DSH 工具、斜杠命令与内置 Skills**，无需 `dsh-deveco-device` 软链或外部 `deveco-device-cli` 命令行。

## 意图路由表

| 用户场景 | 推荐入口 / 加载 Skill | 核心 DSH 工具 |
| --- | --- | --- |
| **芯片适配 / 移植 / Bring-up / 跑 XTS** | 加载 `oh-role-conductor` + `task-intake`（或 `/chipadapt`） | `intake_form` → `conductor_plan` → `conductor_dispatch` → `conductor_status` / `conductor_checkpoint` |
| **代码规范与架构检视** | 加载 `oh-conventions-review` + `oh-role-code-reviewer`（或 `/oh-review`） | 文件读取/diff + 报告落盘 `.conductor/reviews/` |
| **L0 故障调测 / 崩溃 / 卡死 / 编译失败** | 加载 `validate` + `oh-role-debug-agent`（或 `/oh-debug`） | `oh_compile`, `oh_verify`, `oh_jlink_flash`, `oh_jlink_debug`, `oh_l0_logs`, `log_parser` |
| **经验沉淀 / 案例库反馈** | `/oh-feedback` 或直接走 preview→确认→execute | `oh_feedback`（写入双层案例库用户持久化层 `~/.dsh/deveco-device/cases/`） |
| **OHOS 工程转 Keil MDK / 打开工程** | 加载 `oh-keil`（或 `/oh-keil`） | `oh_keil(action="convert" \| "open")` |
| **环境与工具链自检 / 配置** | 直接调用 | `oh_env(action="check" \| "install")` |
| **OpenHarmony 源码初始化与同步** | 直接调用 | `oh_source(action="init" \| "sync")` |
| **串口设备枚举与日志采集** | 直接调用 | `oh_serial(action="list" \| "read")` |

## DSH 原生交互与委派约定

1. **门控确认（门 1 / 门 2 / 门 4 / 风险确认）**：统一调用 DSH 原生 **`ask_user_question`** 工具获取用户明确确认，禁止用纯文本伪选项替代。
2. **信息收集问卷**：芯片适配首步必须通过 `intake_form(op="start")` 启动本地 HTML 问卷，将 URL 展示给用户，再调用 `intake_form(op="wait")` 获取结果。
3. **多 Agent 专业子任务委派**：通过 DSH 原生 `subagent` 工具委派，并在子任务指令首行要求子 Agent 加载对应角色 Skill：
   - 编码实现：`oh-role-code-agent`
   - 代码检视：`oh-role-code-reviewer`
   - 编译修复：`oh-role-build-fix`
   - 故障定位：`oh-role-debug-agent`
   - 故障修复：`oh-role-debug-fixer`
   - 烧录与板级验证：`oh-role-test-verifier`
4. **双层案例库**：
   - 检索时自动合并「用户持久化目录（`~/.dsh/deveco-device/cases/` 或 `config.casesDir`）+ 插件内置只读基线」；
   - `log_parser` 在解析编译报错时会自动触发跨平台双层签名检索；
   - `oh_feedback` 沉淀写入用户持久化目录，插件升级不会丢失沉淀数据。
