---
name: "set-goal"
description: "设目标 + 跑到底，两件事一起做：先给这次任务定「算不算完」（四门预检 + 一页 GOAL.md 的可机判 done-when），再用宿主原生 goal 循环让它不停直到满足。 也用于判断某个 harness 到底有没有 goal 能力、没能力时该换成什么。 用户说「设定目标xxx」「给这个 tab 设个目标」「开 goal 模式」「让他一直做到完成为止」 「设个 goal」「方案定了开始干」「一口气跑完」「loop 到全 PASS」「别再问我了，跑到完」 「先确认板子能连上再开工」时使用。 不用于普通待办拆分（走 todo），不用于定时推进（走 my-paseo 的 heartbeat / schedule）。"
placeholder: false
---

# set-goal

设目标这件事有两半，缺一半就跑不完：

| 一半 | 解决的问题 | 在哪 |
|---|---|---|
| **A 机制** | 谁负责「不停止」：宿主原生 goal 循环 / heartbeat / 只能人工敲 | 本文「A 宿主 goal 能力」 |
| **B 判据** | 「算不算完」：一句话目标 + 可机判 done-when + 证据形态 | 本文「B 运行目标」 |

只做 A，会出现「goal 一直 active 但没人知道什么时候算完」；只做 B，会在每一轮结束时停下等人。
**推荐顺序**：先 B 的四门预检 → 写 GOAL.md → 再把 done-when 当 objective 设 A 的 goal。

---

# A 宿主 goal 能力

结论：**一句话「设定目标xxx」不能稳定触发 goal。** 按下面的分派表逐个 harness 走，设完必须有落盘证据。

## 先分清谁在设

| 场景 | 做法 |
| --- | --- |
| 我在 pi 或别的 tab 里，给某个 Paseo agent 设目标 | 外部派发：`paseo send <id> '/goal <目标>'` |
| 我自己这个 harness 自带 goal 工具（codex / dsh / kimi / pi） | 自设：调用它的 goal 工具，并在指令里点名工具名 |
| 目标 harness 没有 goal 能力 | 先看「缺插件就装」，装不了再降成 heartbeat / schedule，不要假装设了 |

## 实测分派表（2026-11-11，Paseo 0.15.3）

| harness | 原生 goal | 外部 `paseo send '/goal …'` | 自设（点名工具） | 证据落点 |
| --- | --- | --- | --- | --- |
| codex | 有（Goals，feature stable） | 有效，回执 `Goal set: …` | `create_goal(objective)` | `$HOME/.codex/goals_1.sqlite` |
| grok | 有（人侧 `/goal`） | 有效，goal 落盘且 objective 精确 | 无创建工具，只有 `update_goal`（报进度） | `$HOME/.grok/sessions/%2F…/<sid>/goal/state.json` |
| dsh | 有（goal 服务 + `get_goal`/`create_goal`/`update_goal`） | 无效，当普通文本 | `create_goal(objective, max_goal_rounds?)` | `$HOME/.dsh/storages/session_projcache/sessions/<sid>.json` 的 `goal.val.current.goal` |
| kimi | 有（`CreateGoal` / `UpdateGoal`） | 无效，报 `Unknown ACP command: /goal` | `CreateGoal` | 会话回执出现 `CreateGoal` |
| devin | 有，但只在 TUI 生效 | 无效，当普通文本 | 无创建工具，只能 `update_goal` | 无（`sessions.db` 没有 goal 字段） |
| antigravity / antigravity-cli | 未证实 | 模型会自称成功，实际查不到状态 | 无 | 无 |
| pi | 核心没有；装 `@fyeeme/pi-goal` 后有三件套工具 | 无效，`/goal` 只是纯文本 | `create_goal(objective, token_budget?)` | 会话 jsonl 里的 `goal` custom entry |
| cursor / claude / claude-cpa | claude 有（官方 `/goal`，本机 2.1.318 已带）；cursor 本机 build 没有 | 未实测，按纯文本准备 | claude 未证实有创建工具 | claude：回执 `Goal active`；cursor：无 |

同一句话「设定目标xxx」的实测：dsh 装了 goal 服务就直接建；codex、kimi 判断任务太简单，直接做完不建 goal；
grok 明说找不到工具；devin 当普通任务做；antigravity 编了个「已注入 metadata」；pi 装上 `@fyeeme/pi-goal`
后会自己调 `create_goal`。所以自然语言不能当唯一手段。

## 四条路径

### A1 外部派发（最稳，优先用）

```bash
paseo ls --global --json          # 先拿到 agent id，不要猜
paseo send <agent-id> --no-wait '/goal <可验收的目标>'
```

- 只对 codex、grok 有效。
- 目标写成能验收的一句话（例如「把 X 写到 Y，写完读回确认」），因为 goal 循环会自己判定完成。
- 首次开 tab 时同样可以直接把 `/goal <目标>` 当 `paseo run` 的首个 prompt。

### A2 自设：点名工具，不要只说「设定目标」

- codex：`create_goal(objective="…")`。这个 thread 已有未完成 goal 会被拒，先 `update_goal` 标 complete。
- dsh：`create_goal(objective="…", max_goal_rounds=…)`；必须在人类直接发起的顶层轮次里调用。
- kimi：`CreateGoal`。指令要写死「调用 CreateGoal 工具把目标设为 X，只调用工具」，否则它会自己判断没必要。

### A3 pi：`@fyeeme/pi-goal`

pi 本体没有 goal。装 `@fyeeme/pi-goal` 后模型侧有三个工具：

| 工具 | 用途 |
| --- | --- |
| `create_goal(objective, token_budget?)` | 建目标；已有未完成目标会报错，已完成的会被替换 |
| `update_goal(status)` | 只能标 `complete` 或 `blocked`，暂停/恢复留给用户 |
| `get_goal()` | 查状态、预算、已用 token、剩余预算 |

- 只能在用户明确要求时调用；`token_budget` 只在用户点了预算时才传。
- 自动续跑：一轮结束目标还 active，扩展塞一条隐藏 continuation 接着干，直到 complete / blocked / 预算耗尽。
  不需要额外配 heartbeat。**这就是 B 的循环引擎。**
- 状态写在会话日志里（custom entry type `goal`），重载和切换会话树时会重放。
- `/goal …` 只在 pi 的 TUI 里是命令；Paseo 送进去是纯文本，不要用。
- 兜底：`pi-subagents` 的 goal mission 也能记目标，但只发提醒、不自己续跑，只在 fyeeme 装不上时用。
- 装完怎么验（不用等 TUI）：`pi -p "你现在的工具列表里有没有 create_goal/update_goal/get_goal"`。
  新进程答「三者齐全」即装好；当前已开的 tab 仍没有，要 `/reload` 或新开。
  （本机 2026-11-11 实测：1.0.7，包内无网络请求、无 `child_process`、无文件写入，只有三个 tool handler。）

### A4 交回用户敲命令

grok / devin / kimi / claude 的 `/goal <目标>` 是人侧命令。ACP 送不进去时，把命令原样给用户，
让他在那个 tab 里自己敲。claude 还支持 `/goal clear`、`/goal` 查看当前状态。

## A 的验证（不许只报「已设定」）

- codex：`sqlite3 "$HOME/.codex/goals_1.sqlite" "select objective,status from thread_goals order by created_at_ms desc limit 1;"`
- grok：读 `goal/state.json` 的 `objective`、`status`
- dsh：读会话 projcache 的 `goal.val.current.goal`（`phase` 为 `complete` 表示已收尾）
- kimi：回执里必须出现 `CreateGoal`
- pi：会话 jsonl 里找 type 为 `goal` 的 custom entry；实时查可以调 `get_goal()`
- 查不到状态就算没设成。antigravity 声称「metadata 注入成功」但没有任何状态文件，这就是反例。

## 缺插件就装

| harness | 缺什么 | 装法 | 生效条件 |
| --- | --- | --- | --- |
| pi | goal 三件套工具 | `pi install npm:@fyeeme/pi-goal` | 写进 `$HOME/.pi/agent/settings.json`；**必须新开 tab 才加载**，已开的 tab 要 `/reload` |
| codex / grok / dsh / kimi / devin / claude | 内建，不用装 | — | claude 的 `/goal` 只能用户在 TUI 里敲 |
| cursor | 官方 `/goal` 还在灰度；社区有 `@philau2512/cursor-goal`（npm，未审查） | 先看版本带不带 `/goal`，不带再考虑 | 装前必读源码 |
| antigravity | 没有可用插件 | 不装，改走 heartbeat / schedule | — |

装之前三件事：只认 npm 官方包，先 `npm pack` 解包读源码，确认没有网络请求、没有 `exec`/`spawn`、
不读写凭据；装完 `pi list` 能看到包；装完必须用真 tab 跑一遍验证。

不要装重复的同类：`@narumitw/pi-goal`、`@schovest/pi-goal`、`@amaster.ai/pi-goal` 都注册 `/goal`，
会和 `@fyeeme/pi-goal` 抢命令。换之前先 `pi remove`。

---

# B 运行目标（这次任务算不算完）

## 铁律：没跑通「能连上板」就不许设目标

目标一旦设下就是无人值守地跑，中途靠板上证据判前进。板子连不上时设目标，
等于让 agent 在黑暗里连跑几小时，最后交一堆「环境受限」。

**四门预检全过才写 GOAL.md。** 不过就停在预检，修环境，不设目标、不进循环。

```bash
<skill>/scripts/preflight.sh                       # 从当前目录上溯找 .drvport/profile.env
<skill>/scripts/preflight.sh --profile <路径> --json
```

| 门 | 检查什么 | 不过时先做什么 |
|---|---|---|
| G1 串口通道 | 能打开、最近有字节、能发命令且**有回显** | 起通道（hub / 包装脚本 / 直连），确认不是「只有发送没有接收」 |
| G2 烧录链路 | 烧录工具在、基准镜像可读、工具能识别镜像的板卡与介质 | 修工具或换通道；镜像三要素对不上就别烧 |
| G3 单板在线 | 复位后能看到启动日志第一行 | 查电源、接线、适配器电平（3.3V / 交叉） |
| G4 用例清单 | 固件里 `help` 能列出真实命令名，或用例目录能枚举 | 拿不到就先让固件跑起来，**不许按目录名猜命令** |

输出每门 `PASS / FAIL / UNKNOWN` 与「下一步动作」。退出码：`0` 全过（G4 允许 UNKNOWN），
`10` 有门 FAIL。

G1 与 G3 的区别是实测最容易混的一点：

- **G1** 是通道本身通不通（USB 转串口、hub、权限）。**G3** 是板子在不在说话。
- 「能发命令但收不到任何字节」= G1 未过，不是板子死。反过来「有字节但全是乱码」= G1 波特率/电平问题。
- 两者都过之后，才允许把「板子没反应」当成固件问题去查。

## 写 GOAL.md

模板与判据写法见 `references/goal-contract.md`。硬要求四条：

1. **objective 只能一句话。** 说不成一句，说明这是两个目标，拆开先做第一个。
2. **done-when 必须机判**，每条指明**证据形态**（命令 + 期望输出 / 日志路径 / 文件路径）。
   人读着「差不多完成」不算。
3. **必须有 not-doing 一行**：这次故意不做的事，写最近的那个诱惑。
4. **必须有交接**：交给哪个领域 skill、它的目标真源放哪。

上板类任务的 done-when 至少含两条板上级证据（判据串命中 + 日志落盘），不许只有「编译通过」。

写完 GOAL.md 就去设 A 的 goal：objective 用 GOAL.md 的一句话目标，done-when 写进 objective 的
验收描述里（各 harness 的 objective 长度上限不同，超了就只留前两条最硬的）。

## 分层：两份文件不重叠

| 文件 | 管什么 | 谁维护 |
|---|---|---|
| `GOAL.md`（一页） | **算不算完**：done-when、证据形态、不做什么、预算、交接 | 本 skill，一次运行只写一次，只在结账时标状态 |
| 目标真源（如 `docs/goal/*.md`） | **做到哪**：阶段、逐项终态、证据路径 | 领域 skill，每轮就地更新 |

## 循环（每轮五步，一步不跳）

1. 取下一个未达成项（不是下一个阶段——阶段是领域 skill 的内部概念）。
2. 动作（改配置 / 改代码 / 补框架）。
3. 编 + 烧 + 判活（三条：出现提示符、能发命令、有回显）。
4. 跑对应用例，按判据串判 PASS / FAIL。
5. 证据落盘 + 目标真源就地改一行。

然后立刻回到第 1 步。纪律完整版见 `references/loop-discipline.md`，核心一句：

> **每轮结束只允许改目标真源一行。不写阶段汇报、不问「要不要继续」。**

循环终止只有三种：done-when 全部满足、触发停手条件、预算耗尽。

## 结账

不许凭印象宣布达成。逐条核 done-when：

| 检查 | 做法 |
|---|---|
| 每条 done-when 的证据**现在重新取一次** | 命令重跑 / 日志 grep 判据串 / `ls` 产物 |
| 证据路径写进 GOAL.md 的结账区 | 一行一条 |
| 未达成的写归属 | 环境受限 / 已知限制 / 本板 N/A |
| GOAL.md 标状态 | `reached` / `blocked` / `cancelled`，附证据行 |
| 宿主 goal 标状态 | codex/dsh/pi 用 `update_goal(complete\|blocked)`；grok `/goal clear`；claude `/goal clear` |

`blocked` 只能出现在触发停手条件时。**「做完了但不完全」不是 blocked，是没做完。**
不标 complete 的 goal 会一直跑、一直烧 token。

---

# 反模式

| 反模式 | 后果 |
|---|---|
| 板子/串口没验就先设目标 | 循环空转几小时，交一堆「环境受限」 |
| done-when 写成「迁移完成」「功能 OK」 | 无机器判据，永远结不了帐 |
| 只写「编译通过」就当完成 | 驱动没用过；上板才发现一行输出都没有 |
| 拿「设定目标xxx」这一句当唯一手段 | 有的 harness 直接当普通任务做完，不建 goal |
| 转述模型的「已设定成功」 | antigravity 就这么骗过人；必须查状态文件 |
| 每轮写阶段汇报 | 无人值守失效，人要不停回「继续」 |
| GOAL.md 里记进度 | 两份真源，改一份忘另一份 |
| 完事不标 complete | tab 永远在跑，烧钱 |

# 验收

- `scripts/preflight.sh` 四门结果都有记录，G1/G2/G3 全 PASS 才设目标。
- `GOAL.md` 存在，objective 一句话，done-when 每条有命令 + 期望输出，有一行 not-doing。
- 交接的领域 skill 与目标真源路径写死在里面。
- 宿主 goal 已设且**查到了状态文件**（按 A 的验证表）。
- 循环轮次与每轮证据可追溯（日志目录）。
- 结账区每条 done-when 都有重取过的证据；状态只能是 `reached` / `blocked` / `cancelled`。
- 回归：`evals/set-goal/evals.json`。
