# 任务卡与最小提示词

两条路都能启动一次迁移：**给客户填空的模板**，和**我们自己用过的完整示例**。
填空模板只留三项必填，其余由 `scripts/probe-env.sh` 探测或取默认画像。

---

## 一、最小提示词（客户直接复制，填三处）

```
<芯片/板卡> 平台适配 LiteOS-M 内核：基础内核适配 + 外设驱动迁移。
参考代码：<可 clone 的仓库地址> @ <commit sha>，拉取到 <本地目录>
起点状态：<A 厂商原始代码，无任何目标 OS 适配 / B 已有目标 OS 内核移植，需完成驱动适配>
LiteOS-M 代码：<可 clone 的仓库地址> @ <commit sha>
要求：复用参考代码里的驱动框架（不改驱动源码），所有驱动需有用例覆盖，
      正常编译构建、系统正常启动、驱动功能与 OS 功能都要验证。
交付：<推到哪个仓 / 只给补丁>
```

给 agent 的第一条指令（**必须带，否则它会跳过 skill 自己发明流程**）：

```
先加载 driver-migration skill，按它的路由表执行；每个阶段说明本轮调用哪个子 skill。
```

在支持 `/skill:` 语法的 harness 里（pi / dsh / opencode），直接写成提示词第一行：

```
/skill:driver-migration <其余内容照抄>
```

三项必填：**参考代码（仓库地址 + commit + 拉取目录）**、**起点状态**、**LiteOS-M（仓库地址 + commit）**。

### 为什么必须写「起点状态」

同一棵树，两种起点的工作量差一个数量级。agent 自己判断会出错，而且有两个陷阱：

| 陷阱 | 后果 |
|---|---|
| 看 commit message 判断 | 「port: 移植与适配改动」这种信息会让人误判「已完成」，实际只开了部分开关 |
| 看到目标 OS 的配置存在就认为已完成 | 配置在 ≠ 驱动全开 ≠ 用例跑通 |

起点状态选 A 时，第一件事不是驱动，是内核层（内核本体 + arch port + 兼容层 + 构建接入）。
arch 清单、复用判定、工作量分级见 `driver-adapt-layer/references/kernel-port.md`；
**判定结果第一轮就要写进目标真源**。

判定「已完成多少」只能统计，不能看名字：

```bash
# 目标 OS 配置里，实际打开了几路外设
grep -cE '^CONFIG_AIC_USING_[A-Z0-9_]+=y' "$SDK_ROOT"/target/configs/<目标配置>
# 用例门控打开几个（决定能跑几个用例）
grep -cE '^CONFIG_.*_TEST=y' "$SDK_ROOT"/target/configs/<目标配置>
# 驱动目录总数（分母）
ls -d "$SDK_ROOT"/bsp/*/drv/*/ | wc -l
```

三者对照才能说出「起点进度」。**统计之外的一切（commit message、文档标题）都不算依据。**

| 不用客户写的东西 | agent 怎么定 |
|---|---|
| 分支名 | 自己起 `drvport-<芯片>-<主题>-<日期>`，记进目标真源，需要改时再改 |
| 验收人 | 不设。agent 跑用例、按判据串判 PASS/FAIL、把证据落盘出终态表 |
| 串口 / 工具链 / 烧录方式 | `probe-env.sh` 探测 |
| 驱动清单 / 用例清单 | 扫 `bsp/*/drv/` 与 `bsp/examples/`，不让客户列 |
| 板上实际外设 | 启动日志的设备表 + 网表，仍不确定才问 |
| 交付仓 | 没给就默认「只给补丁，不推远端」 |

### 为什么给仓库地址，而不是本地路径

客户场景是**本地还没有任何代码**。写成本地路径等于假定「已经放好了」，agent 没法开工。
所以任务卡只收仓库地址，并配一个「拉取到哪」。

### 仓库地址要附带的三件事

| 项 | 为什么 | 例 |
|---|---|---|
| 协议与凭据 | 私有仓 clone 会卡在认证 | SSH 密钥已配 / HTTPS + 令牌 / 公开 |
| 仓形态 | 单仓、多仓（repo manifest）、还是压缩包 | 单仓 / `repo init -u <manifest>` / 内网 zip |
| 体积 | 大仓必须用浅克隆 + 断点续传 | `--filter=blob:none`、`--depth 1` |

凭据**不要写在提示词里**。只写「用哪个密钥/令牌」，由客户自己在环境里配。

### 为什么必须带 commit

分支会漂。同一个 URL，两周后拉下来的代码可能已经变了，迁移结论无法复现。
commit 同时是「基准线」的锚点：出问题时能回到原样对比。
只给分支名（如 `OpenHarmony_liteos_evolve_20260924`）时，agent 先把分支名落成 commit sha 写回任务卡。

---

## 二、完整示例（我们实际用过的，可作为范本）

```
D21x（D211DB-DEMO-V3-0）平台适配 LiteOS-M 内核：基础内核适配 + 外设驱动迁移。
参考代码：git@gitcode.com:xinhongqiang/drive_adapt_demo.git @ 44e0043f
         （厂商原始代码，未做任何迁移；SSH 密钥已配；拉取到 <本地目录>）
LiteOS-M 代码：https://gitcode.com/openharmony/kernel_liteos_m.git
         分支 OpenHarmony_liteos_evolve_20260924 → 落成 commit sha 后写回本卡
要求：复用 RT-Thread 驱动框架（兼容层路线，不改 bsp/**/drv/ 源码），
      38 个驱动目录逐个判定归属，有硬件的必须跑出用例判据串；
      正常编译构建、启动到 shell、驱动功能与 OS 功能都要验证。
交付：共享仓只推分支、不直推 main；同时留补丁集
```

---

## 二点五、阶段 -1：取代码（客户本地还没有任何东西）

这一步在探测之前。没代码就没法探测，所以顺序是：**取码 → 校验 → 探测**。

### 1 单仓

```bash
# 大仓必用浅克隆 + blob 过滤，否则内网会 early EOF
git clone --filter=blob:none <URL> <目标目录>
cd <目标目录> && git checkout <commit sha>

# 校验：得到的就是任务卡写的那个 commit
git rev-parse HEAD          # 必须等于任务卡里的 sha
```

### 2 多仓（repo manifest）

```bash
repo init -u <manifest 仓地址> -b <分支> --depth=1
repo sync -c --no-tags -j4        # -c 只拉当前分支，-cone 模式
repo forall -c 'git rev-parse HEAD > /tmp/sub-repos.txt'   # 记下全部子仓 sha
```
子仓 sha 必须归档：多仓的下游只改一个子仓，交付时得知道基线是什么。

### 3 压缩包 / 内网分享目录

解压后立刻做两件事：

```bash
tar -tzf <包>.tar.gz | wc -l        # 确认完整性（与提供方给的文件数对得上）
rm -rf .git 2>/dev/null || true      # 如果里面有别人的 .git，先移出视野再自己 init
```

### 4 取完码的三个校验（缺一不可）

| # | 校验 | 命令 | 不过怎么办 |
|---|---|---|---|
| 1 | commit 对得上 | `git rev-parse HEAD` | 回客户要对的 sha，不要自己挑分支 |
| 2 | **能编出基准固件** | 用厂商默认配置编一次 | 编不出就得先修环境（工具链/Python/依赖），**不能带着不能编的树往下走** |
| 3 | 具录板卡与形态 | 看 `target/*/`、配置文件、原理图 | 对不上就回客户确认型号，不要猜 |

第 2 条是整条链的基准线。**源代码能编能跑**是后续所有对比的前提；
没有它，迁移后出现的问题无法区分「本来就这样」和「迁移引入的」。

### 5 取码失败的三类原因

| 现象 | 原因 | 修法 |
|---|---|---|
| `Permission denied (publickey)` | SSH 密钥未配或没权限 | 客户把公钥加进仓，或改 HTTPS + 令牌 |
| `could not read Username` | HTTPS 无凭据通道 | 配 credential helper，或换 SSH |
| `early EOF` / `RPC failed` | 大仓 + 弱网 | `--filter=blob:none`、`--depth 1`、重试、分段 clone |

凭据不进提示词、不进日志、不进 argv。只进环境变量或 credential helper。

## 三、默认画像（客户不填时用这套）

| 字段 | 默认值 | 来源 |
|---|---|---|
| 硬件 | 当前在板的那块（探测出 `BOARD`） | `probe-env.sh` |
| 基准固件 | 官方原厂固件（厂商出厂或原厂 SDK 编出的镜像） | 客户给或原厂 SDK 编 |
| 驱动范围 | 参考代码 `bsp/*/drv/` 下全部目录 | 探测，不让客户列清单 |
| 用例范围 | 参考代码 `bsp/examples/test-*` | 探测 |
| 路线 | 兼容层（客户说「复用现有驱动框架」即等于选定） | 提示词语义 |
| OS 功能验证 | LiteOS-M 仓自带 `testsuites/` | 该仓自带，无需另写 |

**「复用当前 RT-Thread 的驱动框架」这句话，等于替客户选了路线 X（兼容层）。**
所以 `driver-adapt-layer` 的「选路线」步骤降级为「验证路线前提是否成立」，不再重新讨论。

---

## 四、缺项处理分级

| 缺什么 | 行为 |
|---|---|
| 串口、工具链、构建入口、驱动清单、用例清单、板级文件 | **自动探测**，写进 profile，不问 |
| 板上有哪些外设（焊接了什么） | 先看启动日志的设备注册表 + 网表；仍不确定就把「疑似没有」列出来问 |
| 基准固件 | **阻塞**。没有它无法区分「本来就这样」和「迁移弄坏的」 |
| 交付仓（推到哪） | **不阻塞**。没给就默认「只给补丁，不推远端」；给了才推，且只推分支不直推 main |
| 判定口径（什么算 PASS） | **不阻塞**。用判据串：用例日志里出现成功标志串才算 PASS |
| LiteOS-M 的确切 commit | **阻塞**。只给分支名就停下来要 sha |

---

## 五、探测结果长什么样

```bash
$ <skill>/scripts/probe-env.sh --out .drvport/profile.env
===== 环境画像 =====
  SDK_ROOT=/path/to/luban-lite
  CHIP=d21x
  BOARD=d211db-v3-nand
  DRV_DIR=.../bsp/artinchip/drv          DRV_COUNT=38
  EXAMPLES_DIR=.../bsp/examples          EXAMPLES_COUNT=43
  COMPAT_DIR=.../adapter/rtt2los         COMPAT_LINES=3420
  TOOLCHAIN_BIN=.../toolchain/bin
  SERIAL_PORT=COM5                        SERIAL_BAUD=115200   # 例：COM5 为本机探测值
  BURN_TOOL=C:\Program Files\AiBurn\upgcmd.exe
  FW_BASELINE=.../images/*.img
===== 需人工补（探不到，必须问客户） =====
  （无，全部探测成功）
```

`profile.env` 是**跨轮次的参数真源**：后续每一步从它取路径与端口，
skill 正文不写死任何本机绝对路径。换机器只重跑一次探测。
