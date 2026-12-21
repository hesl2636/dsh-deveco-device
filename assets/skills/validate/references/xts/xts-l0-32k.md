# XTS 分镜像（RAM ≤ 32K）

> 32K RAM 芯片无法单镜像装下全部 XTS 套件（官方 Samgr 约需 40K heap）。
> 方法：把套件按内存需求与工作区状态分组，每组编译一个镜像、烧录验证一次，最后合并结果。

## 适用条件

- RAM < 48KB，或
- 单镜像烧录后 OOM（heap 不足，SAMGR 服务任务未创建，0 套件运行）

## heap（取余量，只核不改）

> 32K 档 heap 取余量（`.bss/.stack` 之后到 RAM 顶全给 heap），下限 `sdk_heap_config.oh_required_size` 写在 `.ld` 的 `ASSERT` 里；
> **全部镜像共用同一取法，本阶段不改**。各镜像余量不同是正常的（实测 23168~25664），余量掉到下限以下会在**链接期**报错，
> 不再是烧板后 OOM。处置按 `xts-l0.md` §heap 的顺序压非 heap 项（RTT 2048→1024、workspace、hctest 栈/队列），
> 仍不足才回 `sdk_analysis` 复核下限。

## 套件分组

### 1. 扫描可用套件

```bash
grep -rn "LITE_TEST_SUIT" test/xts/acts/ --include="*.c" | grep -o '[A-Za-z]*TestSuite' | sort -u
```

### 2. 分层原则

| 层 | 套件 | 每镜像数量 | 原因 |
|---|---|---|---|
| 轻量 | bootstrap / dfx / hievent | 全部合并 | 内存开销小 |
| 中量 | common / defaultfeatureapi / feature / featureapi | 4 个 | heap 约 20.6K 稳定 |
| 中量 | service / notask / sharedtask / specifiedtask | 4 个 | 同上 |
| 重组 | iunknown / sendrequest / sendresponse / sendshare | 4 个一镜 | 内存密集；OOM/崩溃先核 hiview=2048（1024 错值时本组必崩，判例），仍不行拆 2+2（iunknown+sendrequest / sendresponse+sendshare） |
| 特殊 | singletask | 单独 | 与其他套件合并即 OOM；heap 到墙时 RTT 降 1024（判例） |
| 中量 | broadcast_publish / broadcast_subscribe | 合并 | force_link_libs 须加 `broadcast` 库 |
| 中量 | deviceinfo / parameter_func（ActsParameterTest） | 合并 | param 工作区 8704(8.5K) 内只读 + 写运行时参数；**LTS 用例多+SetParameter 写入多时 8704 不够（workspace 满→SetParameter 5F），需扩 10240**（见 §内存配置 差异表 + 激进压缩方案） |
| 特殊 | parameter_reli（ActsParameterTest） | 单独 | 前序 SetParameter 填满工作区，reli 需干净工作区 |

> Samgr 子套件在不同 OH 版本可能增减——以上是分组原则，不是固定清单。
> ActsParameterTest 仅 LTS 最小集含，Release 不含（以 `xts-l0.md` §最小集模块为准）。
> 前置：参数子系统集成（步骤 1 · 7）。
> 分组判据：param 工作区写入状态，而非 heap 峰值。

### 3. 模块内拆分（xts_exclude_sources）

分层表切到套件级时（多个套件在同一 `module_Acts*` 内，如 ActsSamgrTest / ActsParameterTest 的子套件），先给该模块 BUILD.gn 加一次性底座（`xts-l0.md` 步骤 1 · 8）：

```gn
declare_args() {
  xts_exclude_sources = ""
}
# target 内、sources 赋值之后：
if (xts_exclude_sources != "") {
  sources -= string_split(xts_exclude_sources, ",")
}
```

每轮编译时在 gnArgs 追加一对 `["--gn-args", "xts_exclude_sources=<逗号串>"]`（仍一次一对；hb 会给值再包引号，故传逗号串而非数组）。
排除条目须与 `sources` 完全一致——多写/拼错直接 `Item not found`。

## 内存配置（32K 档）

全部参数按 `xts-l0.md` 各步骤取值表的 32K 列设定（1.2 features/RTT、1.3 内核、1.4 `.stack`、1.6 文件描述符、2 任务栈）——
xts_config 阶段（步骤 1）一次设定，**全镜像共用**（随镜像变的只有链接清单，见 §每轮流程）。

**RTT**：取值见 `xts-l0.md` 步骤 1.2 表 32K 列。singletask 镜像是降 1024 的判例（2048 时 heap 差 196B）；
降档后 `Start to run test suite` 行可能被环形缓冲吞掉，判读见 `xts-l0.md` §通过标准 第 1 条。

**ParameterTest 镜像**（含 ActsParameterTest 时只对该镜像生效，其余镜像仍按上面的 32K 列）：

| 项 | 32K 列默认 | ParameterTest 镜像 | 理由 |
|---|---|---|---|
| `init_lite_memory_size` | 512 | **8704（下限）/ 10240（LTS 用例多+激进压缩）** | 常量参数 35 条≈6.6K 需 8704；LTS 用例多+SetParameter 写入多时 9216 仍满，需 10240。**workspace 从 heap malloc（param_osadp.c:218），扩容减运行时 heap 不影响 ASSERT** |
| `shared_task_size` | 2560 | **1024** | 无 samgr 套件 |
| `SystemInitTask` 栈 | 4096 | **2048** | 无 samgr 链；停在 `hilog will init` 则回 4096 并拆镜像 |
| `LOSCFG_BASE_IPC_QUEUE_LIMIT` | 16 | **8** | 服务少；**IPC 红线 QUEUE≥16 仅约束 SAMGR 镜像**（多套件多队列），ParameterTest 服务少 8 够。QUEUE 8→16 +384B .bss（LosQueueCB ~48B×8）是 OOM tipping point |
| hctest `TASK_QUEUE_SIZE` | 20 | **5** | 改 `hctest_service.c` |
| hctest 栈 `HCTEST_TASK_STACK_SIZE` | 0x800 | **0x600(1536)** | 1024/1280 溢出（SetParameter 调用链深）；`--gn-args hctest_task_stack_size=1536` 覆盖（#ifndef 守卫，不改文件）|
| `hiview_lite_stack_size` | 2048 | **1536** | 峰值~1020B 余量~500B；1024 有 heap corruption 风险（见 §已知限制） |
| `TSK_DEFAULT_STACK_SIZE` | 0x200 | **0x100** | 压默认栈省 heap；无 HardFault 实测 |
| RTT `BUFFER_SIZE_UP` | 1024 | **256** | ≥256 红线；降 .bss 增 heap pool |
| hilog cache / buf | 512 / 256 | **128 / 64** | 压 .bss；cache 128 可能 writeToCache error（非阻塞，日志丢弃非崩溃）|

> **workspace 分配机制**：workspace 从 heap 运行时 malloc（`param_osadp.c:218`），非 .bss——扩 `init_lite_memory_size` 减运行时 heap，**不影响链接 ASSERT**，需运行时验证 maxNode ≥ max(任务栈)。workspace 满 → SetParameter 返回 -14700104（PARAM_CODE_REACHED_MAX）。单份（`PARAM_SUPPORT_SELINUX` 未定义时不建两份），8192 挂 `testSetParameter013/019`。
>
> **省 RAM（参数子系统）——32K 集成参数子系统时必开**：`const_flash_only` + `dynamic_alloc` 同开
> （语义与取舍见 `xts-l0.md`）；realloc 增长失败时上调 `init_lite_memory_size` 或退回仅 `const_flash_only`。
>
> **workspace 10240 仍 OOM 时**：按差异表 ParameterTest 列全调 + QUEUE=8（释放 384B .bss，IPC 红线≥16 仅 SAMGR）→ free > hctest 栈 → 创建成功（实测判例 204/0/204）。32K 矛盾：workspace≤9216→5F / ≥10240+QUEUE16→OOM，无重叠——QUEUE=8 + 激进压缩（最大压缩后可解）。

## 每轮流程

首个镜像的 ①~③ 由步骤 3 完成（本步骤从 ④ 起）；其余镜像每轮走完整 ①~⑦。

```
① 换批次（三处）：config.json force_link_libs、--test 白名单（步骤 3）、xts_exclude_sources（§套件分组 3）
   （broadcast 镜像 force_link_libs 加 broadcast 库；ParameterTest 镜像按差异表改 features）
② 切镜像用增量清理（实测 2~12s vs 全量 ~3min）：
   默认 rm -f out/<product>/<product>/libs/libmodule_Acts*.a（ar 追加不删旧成员，被排除套件的 .o 残留会进镜像）
   改了 SEGGER_RTT_Conf.h 时加 rm -f out/<product>/<product>/obj/**/rtt/*.o（rule cc 无 depfile，头文件改动 ninja 不感知）
   全量 rm -rf out/<product> 仅在 build_xts 翻转 / 子系统增删时需要
③ oh_compile(mode=full, product="<product>",
             gnArgs=["--gn-args", "build_xts=true", "--test", "<本批 GN target 逗号串>", "xts"])
   模块内拆分（两对 --gn-args）时 build target 必须夹在两对之间，写成完整数组：
             ["--gn-args", "build_xts=true", "--test", "<逗号串>", "xts", "--gn-args", "xts_exclude_sources=<逗号串>"]
   （hb 把最后一个 --gn-args 之后的非 flag 项收作该组；target 放末尾会被当成 gn 参数 → Invalid gn args: xts）
④ 烧录：oh_jlink_flash(image="<镜像>", device="<JLink器件名>", interface="SWD", speed=4000)
   （device 必传——JLink 器件库名常与芯片名不同，如 HC32L190 → HC32L19x；
    erase 默认 auto＝按需擦除被覆盖扇区；整片擦除在本板会 RAMCode 超时，需空片时才写 erase="chip"）
⑤ oh_l0_logs(source="rtt", device="<同④>", resetBefore=true, follow=true,
             stopOn="All the test suites finished!", tag="xts")
   （resetBefore 走停机序列：复位停机 → 读端挂载 → 起跑，无探针冲突）
⑥ 记录结果：套件数 / PASS / FAIL / heap 峰值；PASS 后补一次 60s 保活采集（无 ALIVE 记 C 类）；
   任一轮判定失败按 xts-l0.md §判定失败 → 交接 debug-agent；
   归档实烧镜像到 out/xts_mirrors/<镜像名>.bin/.hex
   （② 只删 out/<product>，归档目录在其外留存——复烧与复核用）
   含 IUnknown 套件的镜像加验：nm OHOS_Image | grep -w g_api == _sdata+8（陷阱 J）
⑦ 本轮 OOM → 先降 RTT 档，仍不够把最重套件移到下一批，回到 ①
```

> 每轮烧录前仍须 `question` 确认（不可逆操作规则不变）。
> force_link_libs 在部分树不裁剪镜像（GN 依赖 whole-archive 已含全部库），但板级 config.gni 会读它——
> 仍须与批次同步，XTS 结束后恢复 `["bootstrap"]`（否则 build_xts=false 构建链接失败）。

## 结果汇总

所有镜像完成后合并：

```
镜像 1: 18/18 PASS（heap 21.7K）
镜像 2: 55/55 PASS（heap 20.6K）
...
合计: <总用例数>/<总用例数> PASS / 0 FAIL
```

> 总用例数 = 各镜像用例数之和，随 OH 版本与模块集变化。
> 取值：`xts-l0.md` §已知版本参考值——版本匹配用表值，不匹配扫描源码。
> 最终报告以所有镜像的总通过率判定。单个镜像部分失败时记录失败用例和根因，不阻塞其他镜像。

## 已知限制

| 问题 | 原因 | 处置 |
|---|---|---|
| send* 组 HardFault（PC=0）或整组不启动 | shared_task_size 裁到 512——共享任务栈溢出踩坏 HCTest TaskPool（SendRequest 返回 EC_BUSBUSY；PC=0 的 LR 落在 HIVIEW 取时路径） | 回退栈裁剪：shared_task_size ≥1024（实测 17/17 PASS）；非测试与框架不配套 |
| taskpool 组可能差几百字节 heap | 早期配置下余量不足（Oct-22 探索期判例） | 已稳定并入 service 组（三 run 判例）；OOM 先降 RTT、核 hiview 2048 |
| hctest 服务在无套件的镜像中不启动 | 正常——无测试模块 | 不算失败 |
| hiview 栈 1024 触发 heap corruption | ohos.para 完整时 hiview 消息密集期栈深超 1024，踩堆触发 OsMemIntegrityCheckSub | ParameterTest 镜像 hiview≥1536（峰值~1020B）；SAMGR 镜像 hiview≥2048 |
