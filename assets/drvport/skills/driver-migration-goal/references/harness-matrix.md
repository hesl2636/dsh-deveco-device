# 跨 harness 能力映射

本 skill 只用「能力」描述动作。落到具体 harness 时按下表找等价工具；表里没有的，用最接近的原始手段
（多数情况是：执行一条 shell 命令）。

## 1 五种能力

| 能力 | 用途 | 缺失时的退路 |
|---|---|---|
| 读文件 | 看配置、看驱动、看日志 | 用命令读（`sed -n`、`head`） |
| 写/改文件 | 写配置变体、写目标真源、追加日志 | 用命令写（`cat >`、`printf >>`） |
| 执行命令 | 编译、烧录、发串口、跑用例 | 无退路，必须有 |
| 维护待办 | 跟踪阶梯进度 | 把批次表写进目标真源文件，每轮勾一行 |
| 派生子代理 | 并行做互不重叠的工作面 | 串行做，按「编 → 烧 → 跑」排队 |

**关键**：待办与子代理都是加速器，不是前提。只有「执行命令」是不可替代的。

## 2 常见 harness 的对应关系

| 能力 | pi | dsh（ACP） | Claude Code | Codex CLI | opencode |
|---|---|---|---|---|---|
| 读文件 | `read` | 文件读取工具 | `Read` | shell + `sed`/`cat` 等 | `read` |
| 写/改文件 | `write` / `edit` | 文件写入工具 | `Write` / `Edit` | `apply_patch` | `write` / `edit` |
| 执行命令 | `bash` | shell 工具 | `Bash` | shell（默认能力） | `bash` |
| 维护待办 | todo 类工具 | 视配置 | `TodoWrite` | 无，用文件清单 | `todowrite` |
| 派生子代理 | `subagent` | 视配置 | `Task` | 无，串行 | `task` |

以你所在 harness 的**实际工具列表**为准，不要照抄表里的名字硬调。名字对不上时用等价能力。

## 3 技能安装位置

skill 目录（`<id>/SKILL.md` + 私有 `references/`、`scripts/`）是自包含单元，装到 harness 读的目录即可。

| harness | 常见技能目录 |
|---|---|
| opencode | `$HOME/.config/opencode/skills/`（项目：`<proj>/.opencode/skills/`） |
| Claude Code | `$HOME/.claude/skills/` |
| pi | `$HOME/.pi/skills/`（用户级软链）或共享目录 `$HOME/.agents/skills/` |
| dsh | `$HOME/.dsh/skills/` |
| Codex CLI | 无原生技能目录；把 SKILL.md 内容并入 `AGENTS.md`，或用一个入口文件按需引用 |

装法是复制整个 skill 目录（保留可执行位），不要只复制 SKILL.md。

## 4 跨 harness 落地检查

接手一个已经开过工的目标时，先跑这四条，确认能接着干：

1. 目标真源文件能读到，且最后一行的进度对得上当前分支。
2. 证据日志目录存在，最新一份日志的顶层有板子状态。
3. 当前配置变体在仓库里（不在某个只存在于会话里的临时路径）。
4. 板子/设备的实时通道能起来（串口能收到字节）。

四条全过就继续；缺哪条先补哪条，**不要**在缺证据的状态下推进新批次。
