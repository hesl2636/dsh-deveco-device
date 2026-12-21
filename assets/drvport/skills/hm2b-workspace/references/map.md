# hm2B 工作区全表

## 1 目录与职责

| 路径 | 内容 | 入 git |
|---|---|---|
| `AGENTS.md` | agent 入口真源（目录约定、构建命令、红线、已知坑） | 是 |
| `docs/AGENTS.md` | 文档逐篇索引 | 是 |
| `docs/board_d211db_demo_v3_0.md` | 板卡形态、接口、接线、验证状态 | 是 |
| `docs/d213_build_guide.md` | 下载 §2、编译 §4、问题 §7、命令速查 §8 | 是 |
| `docs/uart_live_view.md` | serialhub 方案与用法 | 是 |
| `docs/refs/aicdoc/` | 厂商文档站存档（5341 页） | 是（体积大，谨慎） |
| `docs/refs/<主题>-<MMDD>/` | 原始证据：串口日志、截图 | 是 |
| `docs/reports/<日期>_<主题>.md` | 单篇报告 | 是 |
| `docs/reports/<日期>_<主题>/` | 多篇报告：`P1..Pn` + 目标文档 | 是 |
| `code/` | 全部代码树（按 `build_lite` 期望布局） | **否** |
| `code/luban/luban-lite` | 匠芯创 SDK（RT-Thread + HAL + LiteOS 适配） | 否（自带 git） |
| `code/openharmony` | OpenHarmony 4.1，68 仓，repo 管理 | 否 |
| `code/mh1000_code` | MH1000（MH2457）产品线快照 + D211DB-V3 LiteOS 树 | 否 |
| `code-patches/<repo>/` | 对供应商 SDK 的补丁集 + 配置快照 + `apply.sh` | 是 |
| `bin/` | `serial` / `boardtest-run.sh` / `cua` / `wps` 等壳 | 是 |
| `tmp/` | 一次性脚本、`tmp/img/` 镜像 | **否** |
| `.agents/skills/` | skill 入口（软链到资产仓真源） | 软链 |
| `hmtoB_harness_assets/` | skill / 知识库 / 评测资产真源仓 | 独立仓 |

## 2 四类「用例」别混

| 说法 | 指什么 | 位置 | 谁用 |
|---|---|---|---|
| 板上用例 | 固件里的 `test_*` / `mtd_nand` / `i2c` 等 msh 命令，源码在 `bsp/examples/test-*/` | 板上 shell | 板测（`d21x-case-run`） |
| skill 回归用例 | prompt-based 评测：给 agent 一段真实请求，看它是否按 skill 行事 | 资产仓 `evals/<skill-id>/evals.json` | skill 维护 |
| 报告 | 结论、归属判定、已知限制 | `docs/reports/...` | 人 / 交接 |
| 原始证据 | 串口日志原文、`upgcmd -l` 输出、截图 | `docs/refs/...` | 复核 |

规则：报告里的每条结论要能指到一份原始证据；原始证据不能只存在 `C:\Users\Public\uartlog\`。

## 3 命名

| 类型 | 规则 | 反例 |
|---|---|---|
| 可烧写镜像 | `<类>-<标识>_<MM-DD_HHMM>.img`（类：`rtos`/`linux`；无改动用 `base`；时间取 mtime） | `current.img`、`new.img`、`d21x.img` |
| 变体 defconfig | `<base>_<sN>.conf` / `target/configs/<...>_liteos_sN_defconfig` | 改产品 defconfig 本体 |
| 串口日志 | `run-<MMDD>-<HHMM>.log`、`<主题>-<n>.log` | `log.txt`、`1.log` |
| 报告 | `P<n>-<topic>.md`，序号连续不跳 | `report-final-v2.md` |
| 证据目录 | `<主题>-<MMDD>/` | `tmp1/` |

镜像改名后必须同步：`upgcmd -i <img>` 核对 platform/product/media，AiBurn 正加载时改 `AiBurn.ini` 的 `image_path`。

## 4 收尾时容易漏的三件事

1. **目标文档只改状态不改全篇**：进度表里把 `待做` 改成 `PASS + 证据路径`，别重写整篇。
2. **skill 回写与文档同步**：坑写进 skill 的「已知限制」或「坑」表；只写进报告等于没写（下次没人翻报告）。
3. **资产仓与本仓分开提交**：本仓（文档/脚本）和资产仓（skill）是两个 git 仓，各提各的；
   资产仓推前 `git fetch`，落后就 `rebase`。
