---
name: "hm2b-workspace"
description: "hm2B 工作区地图与一轮活儿的收尾流程：代码树/配置/板上用例源码/skill 回归用例/原始日志/报告各在哪， 镜像与日志怎么命名，证据多大可以入库，收尾要回写哪几处再提交推送。 用户问「用例在哪」「日志放哪」「这个报告写哪」「镜像怎么命名」「收尾还差什么」 「这个改动该记到哪个文件」时使用。不编译、不烧录、不跑用例、不写报告正文。"
placeholder: false
---

# hm2b-workspace（SK-29）— 工作区地图与收尾流程

## 用途

回答「东西放哪、叫什么名字、做完一轮还要补什么」，让不同的人（和不同窗口）产出可互相追溯的资产。
本 skill 只给位置和规则，不产出证据本身。

## 输入 / 输出

- 输入：一个待落地的产物（日志、报告、配置、补丁、skill 改动）。
- 输出：该产物应落的具体路径 + 文件名（按 §2 命名规则）+ 收尾清单里必须回写的条目。
- 本 skill 不写文件；产出由对应动作的 skill 或人完成。

## 步骤

1. **定位资产**（`references/map.md` §1 是全表）：

   | 要找的东西 | 在哪 |
   |---|---|
   | 板卡接口/接线/丝印 | `docs/board_d211db_demo_v3_0.md` |
   | 编译、下载、报错修法 | `docs/d213_build_guide.md` |
   | 串口实时通道说明 | `docs/uart_live_view.md` |
   | 板上用例**源码** | `<SDK>/bsp/examples/test-*/`（命令名 ≠ 目录名，以板上 `help` 为准） |
   | skill 回归**用例** | 资产仓 `evals/<skill-id>/`（prompt-based，`evals.json`） |
   | 报告（结论与归属） | 本仓 `docs/reports/<YYYY-MM-DD>_<主题>/` 或单文件 `docs/reports/<日期>_<主题>.md` |
   | 原始证据（串口日志等） | 本仓 `docs/refs/<主题>-<MMDD>/` |
   | 配置快照与源码补丁 | `code-patches/<repo>/` + `README.md` 记基线 sha |
   | 一次性脚本、镜像 | `tmp/`、`tmp/img/`（不进 git） |
   | 代码树 | `code/`（不入 git） |

2. **守命名规则**：

   | 类型 | 规则 | 例 |
   |---|---|---|
   | 可烧写镜像 | `<类>-<标识>_<MM-DD_HHMM>.img`，类只用 `rtos`/`linux` | `rtos-s5b_11-09_2135.img` |
   | 串口日志 | `run-<MMDD>-<HHMM>.log` 或 `<主题>-<序号>.log` | `run-1109-1611.log` |
   | 报告章节 | `P<n>-<topic>.md`，序号不跳 | `P6-boardtest-results.md` |
   | 证据目录 | `<主题>-<MMDD>/` | `boardtest-1109/` |

   镜像命名是硬红线：`current.img` / `new.img` / 裸 `d21x.img` 一律不用——已经造成过一次诊断混乱。
   改名后若 AiBurn 正加载该镜像，同步改 `AiBurn.ini` 的 `image_path`，否则烧的是旧固件。

3. **判断能不能入库**：

   | 内容 | 入库 |
   |---|---|
   | `docs/`（报告、refs 日志、板卡事实） | 可以，单份日志 < 1 MB 为宜 |
   | `code-patches/`、`bin/`、`AGENTS.md` | 可以 |
   | `code/`、`tmp/`、`output/`、`.vscode/`、`compile_commands.json`、`*.log`（临时） | 不入库 |
   | Windows 侧 `C:\Users\Public\uartlog\` 的实时日志 | 不入库；需要留证时先拷一份进 `docs/refs/` |

4. **走收尾清单**（六步，缺一步就会让下一个人重新考古）：

   | # | 动作 | 落到哪 |
   |---|---|---|
   | 1 | 证据落盘 | `docs/refs/<主题>-<MMDD>/`，同步拷一份原始日志 |
   | 2 | 结论与归属 | 报告对应 `P<n>` 追加一节：现象 / 判据 / 归属（用例问题·配置问题·代码问题·环境受限） |
   | 3 | 目标文档进度 | `docs/reports/<目标>.md` 的进度表改状态，不重写全篇 |
   | 4 | 经验回写 | 能改变下次行为的写进对应 skill；单个坑写进 skill 的「已知限制」表 |
   | 5 | 提交 | 本仓 `git add -A && git commit`；资产仓单独提交 skill 改动 |
   | 6 | 推送 | 本仓与自建 skill 直推 `main`；共享仓只推分支/MR（见 `drive-adapt-handoff`） |

5. **累计真源只增不删**：交付给别人反复看的报告是累计真源，更新方式是**追加新节或就地改状态**，
   禁止整篇重写变薄。删旧内容要用户明确指令。

6. **跨窗口协作**：盘上文件是唯一真源，会话里的注入快照可能过期。写报告前先 `rg` 看当前状态，
   别按记忆改；同一份文档两处口径冲突时停下报告，不挑一份执行。

7. **判读 hook trace（观察面语义，I-002）**：run 报告/事件流水里的 `pre-tool-use`
   行带 `delivered` 字段，语义按 `.hm2b/shims/hook.mjs` 的实现判读——
   `delivered: false = 守卫放行`（工具调用未被拦截，正常执行，不是异常）；
   `delivered: true = 拒绝并投递`（守卫以 exit code 2 拒绝该工具调用并投递了
   拒绝理由，`delivered` 判定就是 `exitCode===2`）。即：exit 0 → false → 放行；
   exit 2 → true → 拒绝。不要把 `delivered:false` 记成「守卫没工作」的疑点。

## 验收

- 每个产物都能在 §1 表里指出唯一落点，且文件名符合 §2 规则。
- 收尾六步每步都有对应文件或提交；无法完成的步骤写明原因（例：缺硬件 → 记「环境受限」）。
- 镜像名符合 `<类>-<标识>_<MM-DD_HHMM>.img`，且 `upgcmd -i` 的 platform/product/media 与目标板一致。
- `git status --porcelain` 里没有 `code/`、`tmp/`、`.vscode/`、`compile_commands.json` 之类的误入库项。
- 回归：`evals/hm2b-workspace/evals.json`。
