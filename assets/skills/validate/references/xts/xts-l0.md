# XTS 测试（L0）

> 目标：XTS 最小集合全 PASS + 日志 `All the test suites finished!`。
> 烧录/采集/halt 操作见 `../flash/flash-l0.md`，本文件不重复。

## 通过标准

`oh_l0_logs` 返回的 `metadata.xts` 字段判定（`{suites, total, passed, failed, finished}`）：

1. 套件完整：`xts.suites` = 最小集套件数（按下方参考值或源码扫描）
   RTT 降档镜像 suite 行可能被环形缓冲吞掉 → suites 偏小，按 `suiteSummaries/total/passed` 自洽判定
2. 全部通过：`xts.failed === 0 && xts.passed === xts.total`
3. 完成标志：`xts.finished === true`（日志含 `All the test suites finished!`）
4. 保活：上面 1~3 通过后**另起一次 60s 采集**（不 reset、无 stopOn），日志含 `ALIVE` 才算通过；
   有 OK 无 `ALIVE` → "跑完不活"（C 类），按 §判定失败 → 交接 debug-agent

> 采集必须用 `follow=true` + `stopOn="All the test suites finished!"`，否则固定 `duration` 截断会让计数偏小。

### 最小集模块

| 模块 | 源码路径 | Release | LTS | 备注 |
|------|---------|---------|-----|------|
| ActsBootstrapTest | `test/xts/acts/startup_lite/bootstrap_hal/` | ✅ | ✅ | |
| ActsDfxFuncTest | `test/xts/acts/hiviewdfx_lite/hilog_hal/` | ✅ | ✅ | |
| ActsHieventLiteTest | `test/xts/acts/hiviewdfx_lite/hievent_hal/` | ✅ | ✅ | |
| ActsSamgrTest | `test/xts/acts/distributed_schedule_lite/system_ability_manager_hal/` | ✅ | ✅ | 含 broadcast |
| ActsParameterTest | `test/xts/acts/startup_lite/syspara_hal/` | ❌ | ✅ | 需先集成参数子系统（见步骤 1 · 7） |

### 已知版本参考值

> 当前版本匹配时可直接使用；不匹配时用 `grep -rn "LITE_TEST_SUIT\|LITE_TEST_CASE" test/xts/acts/<module_dir>/` 扫描。

| 版本 | 模块数 | 套件数 | 用例数 |
|------|--------|--------|--------|
| OpenHarmony-6.1-Release | 4（前 4 行） | 18 | 139 |
| OpenHarmony-6.1-LTS | 5（全部） | 需扫描 | 需扫描 |

> 同一模块在不同版本的套件/用例数可能不同，LTS 下前 4 个模块的数量不一定是 18/139。
> 不含 `ActsLwipTest`（缺 lwip）、`ActsUpdaterFuncTest`（缺 updater）、`ActsUtilsFileTest`（非最小集）。

## 运行模式

| RAM | 模式 | 补充阅读 |
|-----|------|---------|
| ≥ 48K | 单镜像——步骤 1-4 一次执行 | `xts-l0-64k.md`（RAM 布局与探针基线） |
| ≤ 32K | 分镜像——步骤 1-2 一次执行；步骤 3 编首个镜像，步骤 4 内逐镜像循环（含再编译） | `xts-l0-32k.md`（分组方法与每轮流程） |

> 单镜像烧录后 OOM（heap 不足，SAMGR 服务任务未创建）时，无论 RAM 标称值，降级到分镜像。

## 核心约束

| 约束 | 要求 / 值 | 原因 |
|------|-----------|------|
| OHOS_SystemInit 调用时机 | SystemInitTask（栈 ≥4096），禁止 main() 直接调 | 调用链深 + osDelay 需调度器启动 |
| zinitcall.test 段 | 必须 `KEEP()` | 否则 `--gc-sections` 删测试注册函数 |
| RTT 初始化顺序（仅 rtt，可选） | `ConfigUpBuffer` 在首次 printf 前 | 否则控制块未初始化即写 → HardFault |

## 内存预算

步骤 1 配置各文件前先完成内存规划——heap 的取法已在启动适配阶段定死（取余量，见下方 §heap，本阶段不改），其余参数取值见下方分档规则与各步骤取值表。

### 分档规则

> 各参数取值表随步骤放置（单一真源，一参数只出现一次）：步骤 1.2 features/RTT、1.3 内核参数、
> 1.4 `.stack`、1.6 文件描述符、步骤 2 任务栈。
> 每表两列：64K 档（≥48K 单镜像）与 32K 档（分镜像，全镜像共用，见 `xts-l0-32k.md`）；
> 架构差异写在值列内，判据列给场景与下限理由。

### heap（取法已定，只核不改）

> heap 的取法在启动适配阶段就按 RAM 档定死了，本阶段**不改 heap、不逐镜像调**：
> - **≤32K**：吃满余量（`.data/.bss/.stack` 之后到 RAM 顶全给 heap）；`sdk_heap_config.oh_required_size` 是**下限**，写在 `.ld` 的 `ASSERT` 里；
> - **≥64K**：**定值**（RAM 剩余作静态增长缓冲）；XTS 库的 ~8K `.data/.bss` 由这块剩余吸收，堆大小不随阶段变。

核对（构建后，先试链接再看 map）：

| 手段 | 判据 |
|---|---|
| 链接 | 32K 档：`heap below floor`；64K 档：`region RAM overflowed`——静态段吃太多，编译期即暴露 |
| 产物符号表 | 堆栈不重叠 + `heap ≥ oh_required_size`，命令见 `../compile/compile-l0.md` 步骤 4b/4c（余量档判够不够，定值档判写没写对） |

> heap 值从 ELF 符号表算（`__heap_end - __heap_start`），别用 `arm-none-eabi-size` 的 bss 反推——bss 含 NOLOAD 的 heap/stack；`LOSCFG_SYS_EXTERNAL_HEAP=1` 时内核用外部 heap 符号，不读 `OS_SYS_MEM_SIZE`。
> 64K 档的 RAM 布局图和运行时探针基线见 `xts-l0-64k.md`。
> 🚨 改了 `.ld`/heap 或 `target_config.h` 一律 `rm -rf out/<product>` 全量重建（`../compile/compile-l0.md` 步骤 4；ccache 不随 `hb clean` 失效）。

**装不下时的处置顺序**（先减并发、动大项，别先压小值）：
拆镜像（每镜像 4→2~3 套件）→ 参数镜像三处（`SystemInitTask` 2048 / `QUEUE_LIMIT` 8 / hctest 队列 5，
见 `xts-l0-32k.md` §ParameterTest 镜像）→ RTT 降 1024 → 最后才动 hctest 栈与 `TSK_DEFAULT_STACK_SIZE`
（0x600 / 0x100 余量 ≤0x80，仅边界记录）→ 仍不足回 `sdk_analysis` 复核 heap 下限。

### 运行时内存探针

在 `main.c` SystemInitTask 内（T2 打印后）加临时探针：

> `assets/skills/validate/templates/xts/l0_xts_runtime.tpl` 段 2 → 替换占位符 → edit main.c（临时探针，验证后移除）

健康判据：waterLine 不接近 heap 总量、ovf=0。64K 档的基线值见 `xts-l0-64k.md`。

## 步骤 1 · xts_config

按以下顺序编辑各文件（段号对应 `templates/xts/l0_xts_config.tpl`）：

### 1. config.json — force_link_libs + XTS 子系统（段 1）

**前置**：`subsystems` 加入 xts 子系统（components: `acts` + `tools`）——不加则 `build_xts=true` 不产生任何测试模块（模板段 1 已含此块）。

**XTS 最小集模块随 OH 版本变化**：1) `repo info | grep 'Manifest branch'` 获取版本分支；2) 对照 §已知版本参考值——版本已列出则直接确认，未列出则按 §最小集模块扫描源码补全；3) `grep -rn "hctest_suite" test/xts/acts/` 确认模块存在，将 `module_Acts*` 加入 force_link_libs。

模块依赖的组件未集成时按下方子节 7（参数子系统集成）补齐。

**内存约束** 单镜像全量（64K 档）：heap 定值 `sdk_heap_config.oh_required_size`（本阶段不改），TSK/QUEUE/MUX 下限见步骤 1.3 表 64K 列；分镜像（≤32K）用 32K 列，heap 吃满余量、下限同值（见 `xts-l0-32k.md`）。

### 2. config.json — 组件 features 内存优化（段 2）

| 参数 | 64K 档 | 32K 档 | 判据 / 场景 |
|------|--------|--------|------------|
| `config_ohos_systemabilitymgr_samgr_lite_shared_task_size` | 2560（Cortex-M0/M0+）/ 2048（其他） | 2048（按 `xts-l0-32k.md` 覆盖） | 64K：M0/M0+ 无硬件除法/原子、调用链深 → 2560；其余 2048。32K 分镜像按档位文档覆盖 |
| `hiview_lite_stack_size` | 2048 | 2048 | 两档统一：消息密集期实测栈深 ~2K；1024 溢出踩堆 → samgr 消息损坏 → TaskEntry 分发崩溃（SpecifiedTask 判例，定位 3 轮） |
| `hilog_lite_log_static_cache_size` | 512 | 512 | 默认 1024 |
| `hilog_lite_hiview_hilog_file_buf_size` | 256 | 256 | 默认 1024 |
| `init_lite_memory_size`（仅参数子系统） | 5120 | 512；ParameterTest 镜像 8704 | 组件缺省 5120；装不下常量 → `const.product.*` 缺失（`xts-l0-32k.md` 差异表） |
| RTT `BUFFER_SIZE_UP`（位置：SEGGER 定义点，陷阱 E） | 4096 | 2048（heap 紧张镜像降 1024，singletask 判例） | 读端先挂后复位（工具内置）时 2048 足以吸收窗口突发；降 1024 后 suites 可能偏小（判读见 §通过标准） |

> 不在 shared task 上加 printf 调试——shared 栈仅 1-2K，printf 需 ~1.5K → 溢出。

> **可选省 RAM（参数子系统）**：
> · `const_flash_only`：const 参数读 Flash、不预载进工作区 → 省**工作区容量**，可单独开（压小 memory_size 的实用项）；
> · `dynamic_alloc`：**只与前者同开才有意义**——同开时 `INIT=256` 起、按 `GROW_SIZE=256` 涨到 memory_size 封顶，且首次参数 API 才懒加载（省启动峰值，代价 ~1KB flash + realloc 碎片）；
>   单独开是 `EAGER_INIT=6144` 起步、const 仍预载且不懒加载：`<6144` 直接初始化失败，`≥6144` 时初始即接近上限 → 无收益。
> 选型：RAM 充裕只开 `const_flash_only`；容量紧两者同开。

### 3. target_config.h — 内核参数（段 3）

| 参数 | 64K 档 | 32K 档 | 判据 / 场景 |
|------|--------|--------|------------|
| `LOSCFG_BASE_CORE_TSK_LIMIT` | ≥15 | 12 | ≥15 是单镜像全量 ActsSamgrTest 约束；分镜像 12 为 7 镜像验证值 |
| `LOSCFG_BASE_IPC_QUEUE_LIMIT` | 20 | 16 | <16 → 4 套件镜像 Create Queue failed（判例）；16 为分镜像验证值，单镜像全量取 20 |
| `LOSCFG_BASE_IPC_MUX_LIMIT` / `SEM_LIMIT` | ≥16 | 16 | 默认不足 → samgr mutex 耗尽、服务不启动 |
| `LOSCFG_BASE_CORE_TSK_DEFAULT_STACK_SIZE` | 0x800 | 0x200 | 32K 压默认栈省 heap |
| `LOSCFG_BASE_CORE_TSK_IDLE_STACK_SIZE` | — | 0x100 | 32K 档 |
| `LOSCFG_BASE_CORE_SWTMR` | 按需 | 0 | 开关宏关定时器；LIMIT 保持非 0——SWTMR=1 时 LIMIT=0 是除零编译错误 |

### 4. 链接脚本 — zinitcall.test KEEP + `.stack`（段 4）

`device/board/<vendor>/<board>/liteos_m/linker/<chip>.ld` 的 `.zinitcall` 段（merge: `device/soc/<vendor>/<chip>/sdk/lib/gcc/<chip>_flash.ld`）。

`.stack`（MSP）：64K 档用板级 `ram_budget.stack_size` 契约值；32K 档可压到 `0x700`，低于 `0x700` 须实测 MSP 峰值。
（32K 档 heap 吃余量，缩栈省下的 RAM **直接变成 heap**；64K 档 heap 定值，缩栈只加缓冲。）

### 5. BUILD.gn — --whole-archive（段 5）

> `templates/xts/l0_xts_config.tpl` 段 5 → 替换占位符 → edit BUILD.gn

完成后校验：`oh_verify(target="out/<product>", level=L2, task=xts_config, vars='{"vendor":"<vendor>","board":"<board>","product":"<product>","chip":"<chip>"}')`

### 6. config.gni — 文件描述符裁剪（段 6）

`board_cflags` 加 `"-DCONFIG_NFILE_DESCRIPTORS=16"`（默认 256 占 bss ~10K）。
不要加 `-DCONFIG_NQUEUE_DESCRIPTORS`——liteos-m 中无消费者且无守卫，会报宏重定义（陷阱 D）。

### 7. 参数子系统集成

> 最小集含 `module_ActsParameterTest` 时必须集成（如 6.1 LTS）。集成的不是完整 parameter 组件，而是让 hctest 参数链（`To Obtain Product Params` 段）能链接运行的服务层（`LiteParamService`）。

**集成步骤**：

1. **config.json — init 子系统开启参数服务 + 裁剪 workspace**：

```json
{ "component": "init", "features": [
    "init_feature_begetctl_liteos = true",
    "init_lite_memory_size = 5120"
] }
```
- `init_feature_begetctl_liteos = true`：链接 `param_service.c`（`CORE_INIT(LiteParamService)`）
- `init_lite_memory_size = 5120`：param workspace 从默认 10240 (10K) 裁到 5120 (5K)，**省 5K heap**

2. **新建 sys_param HAL**（`vendor/<vendor>/<product>/hals/utils/sys_param/`）：
- `vendor.para`：`const.ohos.serial=1234567890` 等默认参数
- `hal_sys_param.c`：仅覆盖必要 HAL（如 `HalGetSerial`），其余走 weak fallback
- `BUILD.gn`：`static_library("hal_sysparam")` + 编译宏（INCREMENTAL_VERSION/BUILD_TYPE/BUILD_USER/BUILD_TIME/BUILD_HOST/BUILD_ROOTHASH）

3. **验证链接**：编译后 map 须含 `LiteParamService`；HCTest 日志须出现参数链输出（`Device Type`/`DevUdid`/`serial` 等）。

> 内存模型、stack 特例等芯片专属实测见 `cases/<chip>/platforms/<chip>.md` 平台文档。

### 8. 模块 BUILD.gn — xts_exclude_sources 底座（仅分镜像）

文件：`test/xts/acts/<模块路径>/BUILD.gn`（需在模块内拆分套件时，如 ActsSamgrTest / ActsParameterTest）
动作：加一次性底座 `declare_args()` + `sources -= string_split(...)`，写法与每轮传参见 `xts-l0-32k.md` §套件分组 3
判据：`--gn-args xts_exclude_sources=...` 编译通过（无 `Unknown build argument`），镜像 runSuite 数等于预期套件数

## 步骤 2 · xts_init — SystemInitTask 模式

`main.c` 必须用 SystemInitTask 模式（**禁止 main() 直接调**——MSP 栈小 + 调度器未启动 + osDelay 会卡死）：

> `templates/xts/l0_xts_init.tpl` 段 1 → 替换占位符 → edit main.c

**SystemInitTask 栈**（main.c）：两档均 4096——调用链深（陷阱 A）；任务自删除后栈归还 heap，压小无收益。
（32k ParameterTest 镜像例外，见 `xts-l0-32k.md` §ParameterTest 镜像。）

确认 `hctest_service.c` 中 hctest 通过 `SYSEX_SERVICE_INIT_PRI(Init, 4)` 注册为 SAMGR 服务。

**hctest 栈优化**：

> `templates/xts/l0_xts_init.tpl` 段 2 → 替换 `{{hctest_stack}}`（cortex-m 64K→`0x800`，rv32→`0x1000`，大 RAM→`0x1800`）→ edit hctest_service.c

0x1800 (6KB) 栈在 40K heap 碎片化后分配失败（maxFreeNode < 0x180C）。备选：碎片化走调栈，真耗尽则扩堆（`_system_stack_size` 4K→2K；`shared_task_size` 保持档位值——M0 2560、其他 2048，不降到 1024）。

**SAMGR 服务栈源码默认**（两档统一——源码固定值与 RAM 档无关；可配置的 hiview / shared / hctest 三处差异见步骤 1.2 表与上文）：

| 服务 | 栈默认 | 任务类型 | 优先级 | 来源 |
|------|--------|---------|--------|------|
| BootstrapService | 0x800 | SHARED_TASK（用共享池） | PRI_NORMAL | bootstrap_service.c |
| BroadcastService | 0x800 | SPECIFIED_TASK | PRI_ABOVE_NORMAL | broadcast_service.c |
| HiviewService | 0x800 | SINGLE_TASK | 可配置 | hiview_service.c |

**验证**：
```
grep -E "TASK_STACK_SIZE\s+4096" device/board/<vendor>/<board>/liteos_m/src/main.c  # 宏名前缀随板级：SYSTEM_/SYS_
grep "SYSEX_SERVICE_INIT_PRI" test/xts/tools/lite/hctest/src/hctest_service.c
grep "OHOS_SystemInit" device/board/<vendor>/<board>/liteos_m/src/main.c  # 在 SystemInitTask_Entry 内
```

## 步骤 3 · xts_compile

```
oh_compile(mode=full, product="<product>",
           gnArgs=["--gn-args", "build_xts=true",
                   "--test", "<GN target 逗号串>", "xts"])
```

`<GN target 逗号串>` = 最小集各模块的 `//test/xts/acts/<模块路径>:<模块名>` 逗号连接，例如
`//test/xts/acts/startup_lite/bootstrap_hal:ActsBootstrapTest,…`（模块路径见 §最小集模块）。
分镜像且模块内拆分时再加一对 `--gn-args`；build target `xts` 夹在两对之间（完整顺序见 `xts-l0-32k.md` §每轮流程 ③）。

- `--test` 白名单必传——acts 默认拉全部 liteos_m 模块（lwip/wifi/kv/huks 未集成 → gn gen 失败）
- `--gn-args` 一次一对——多对拼一串 hb 报 `ValueError: too many values to unpack`（无指向）
- 多对 `--gn-args` 时 build target 放末尾会被并入该组 → `Invalid gn args: xts`；target 写在第一对之后
- `build_xts` 与上次不同 → `rm -rf out/<product>` 全量重建（规则见 `../compile/compile-l0.md` 步骤 4）
- 分镜像：本步骤只编首个镜像；其余镜像的编译在步骤 4 循环体内逐轮执行（每轮换链接三件套后重建，见 `xts-l0-32k.md` §每轮流程）

产物检查 = `../compile/compile-l0.md` 步骤 2 + XTS 追加项：`arm-none-eabi-nm OHOS_Image` 含测试符号（hctest/Acts*）、`OHOS_Image.map` 的 `.zinitcall_test` 段非空（排查见陷阱 C）。

## 步骤 4 · xts_verify

⚠️ 不可逆操作（烧录前 `question`——核心规则 #2；诊断修复后每次重烧都要重新确认）。
> 分镜像模式：本步骤是循环体——从首个镜像的烧录验证开始，逐镜像执行每轮流程（含再编译）至全部完成（见 `xts-l0-32k.md` §每轮流程）。

烧录前必读 `../flash/flash-l0.md` 步骤 1（镜像格式判定 + 烧录命令 + 烧录失败处理）；失败 fallback 见 `../flash/jlink-manual.md`。XTS 差异：

- 固件为步骤 3 编译的含测试库镜像（路径不变；本轮编译后重新转 hex，见 `../flash/flash-l0.md` 步骤 1）
- 采集命令与参数（follow + stopOn 必用）见 §报告解析
- rtt 设备前置：`BUFFER_SIZE_UP` 定义点已改（xts_config 阶段完成，`templates/xts/l0_xts_runtime.tpl` 段 1）
- 判定：§日志内容健康指标 → §报告解析（三重校验见 §通过标准）

> 厂家 SDK 提供工程内烧录脚本（如 `scripts/flash_<chip>.sh`）时可直接执行；芯片专属细节见 `cases/<chip>/platforms/<chip>.md`。

### 日志内容健康指标

- 启动段特征（B1→K1→S1→T1→T2）见 `../flash/flash-l0.md` 步骤 3；停点（B 类）交接后按 `../debug/l0/not-finished.md`
- XTS 段：`Start to run test suite:`（hctest 开始）→ `All the test suites finished!`（全部完成）
- 停在 `hilog will init` → 栈溢出（陷阱 A）；`No suitable free node size: 0x180C` → hctest 栈未优化（陷阱 B）

### 报告解析

L0 无 XML/JSON 报告文件，判据由**采集工具自身**给出——`oh_l0_logs` 按 hctest（Unity）日志格式全文计数并返回：

```
oh_l0_logs(source="<log_source: rtt|serial>", device="<JLink 器件名，rtt 必传>",
           resetBefore=true, follow=true,
           stopOn="All the test suites finished!", duration=120000, tag="xts")
```

- `metadata.xts` = `{suites, suiteSummaries, total, passed, failed, ignored, finished, failedCases}`；三重校验直接读这些字段（见 §通过标准）。
- 计数按未截断全文，`lines` 截断不影响结果。

> L0 判据来自 `oh_l0_logs` 的 `metadata.xts`，不使用 `oh_verify(level=L4)`（L4 解析 XML/JSON 报告，L0 无此产物）。

### 判定失败 → 交接 debug-agent

`metadata.xts` 不满足 §通过标准 1~4 时，带上证据交接；**分类由 debug-agent 完成**，
主流程只报失败现象和证据：

| 失败现象 | 交接时带上 |
|---|---|
| 日志含 `SCENE src=fault` | 场景行及前后各 20 行 |
| `finished=false` / 没有 `All the test suites finished!` | 最后一条套件汇总行 + 行号 |
| 1~3 通过、60s 保活没有 `ALIVE` | 两段日志路径 + 保活开关状态 |
| `finished=true` 但 `failed > 0` 或 `passed < total` | `metadata.xts`（含 `failedCases`） |
| 0 行 / 工具报错 / 连不通 | 不交接：就地修通道 |

```
subagent(role="oh-role-debug-agent", description="xts-r<round>",
     prompt=<交接 JSON>)
```

交接 JSON 字段 / 返回处理 / 回归与 3 轮上限：`../debug/handoff.md`。
回归 = 重新编译 → 重烧 → 重采重判；分镜像模式按 `xts-l0-32k.md` §每轮流程，`history` 里带镜像名。

### XTS 通过日志示例

```
Start to run test suite:SamgrApiTestSuite
Run test suite 1 times
TestStartBootstrapSamgr001:PASS
...
7 Tests 0 Failures 0 Ignored
OK
...（其余套件同构：每用例一行 PASS + 每套件 `N Tests 0 Failures 0 Ignored` + `OK`）
All the test suites finished!
```

> 套件/用例计数随 OH 版本变化——参考 §已知版本参考值，或自行扫描 `grep -rn "LITE_TEST_CASE" test/xts/acts/<module_dir>/`。

## L0 踩坑速查

| 陷阱 | 症状关键词 | 修复方向 |
|------|-----------|---------|
| A | 打印停在 `hilog will init` | SystemInitTask 模式，栈 ≥ 4096 |
| B | `require free node size: 0x180C` | hctest 栈降到 0x800 |
| C | 无 `Start to run test suite` | force_link_libs + zinitcall KEEP + build_xts |
| D | `macro redefinition` | vfs_config.h 加 `#ifndef` 保护 |
| E | RTT 日志截断 | BUFFER_SIZE_UP 定义点全改 |
| F | 上电立即 HardFault 无输出 | RTT_ConfigUpBuffer 前置 |
| G | JLink 路径/连接问题 | `../flash/jlink-manual.md` §3 故障排查 |
| H | 烧录 `The app data file is invalid` | hex 从 ELF 转：`../flash/flash-l0.md` 步骤 1 |
| I | 参数链输出 NULL/0（仅 serial 有值） | **正常**，参数子系统已集成；补 vendor.para 键即可 |
| J | IUnknown 套件 HardFault / testQueryInterface0030 FAIL(-9) | `.data` 段首 8B 零守卫 + nm 必检（陷阱 J） |
| — | `OsMemFree check error` 但全 PASS | **非阻塞**，可忽略 |

### 陷阱 A：OHOS_SystemInit() 调用时机错误（最常见！）

**症状**：RTT 日志打印到 `hilog will init` 或 `hilog first init` 后看似卡住，无错误信息，XTS 测试不运行。

**根因**：在 `main()` MSP（4KB）上调用 `OHOS_SystemInit()`，调用链深（`main → OHOS_SystemInit → MODULE_INIT(core) → HiLogInit → InitCoreLogOutput → printf`），MSP 溢出 → HardFault → `b .` 死循环。XTS 的 zinitcall.test 段根本没机会遍历。

**修复**：`assets/skills/validate/templates/xts/l0_xts_init.tpl` 段 1 → 替换占位符 → edit main.c（栈值见步骤 2）。

**定位手法**：在 InitCoreLogOutput 加步骤日志桩（step1/step2/step3）逐段缩小——桩用 `HIVIEW_UartPrint` 而非 printf
（printf 走同一 MSP 链，加剧溢出）；"简单赋值函数卡住"即按 HardFault 处理。
通用诊断流程见 `../debug/debug-l0.md`。

### 陷阱 B：hctest 栈分配失败

症状 `[ERR][Bootstrap][OsMemAlloc] No suitable free block, require free node size: 0x180C` → 见步骤 2 §hctest 栈优化（根因 + 修复 + 备选路径）。

### 陷阱 C：XTS 测试不运行（无 `Start to run test suite`）

**检查清单**（按序排查）：
1. `config.json` 中 `force_link_libs` 是否包含 `hctest` 和测试模块
2. 链接脚本中 `.zinitcall.test*` 段是否有 `KEEP()`
3. 编译是否传 `build_xts=true`
4. 用 `arm-none-eabi-nm` 检查固件中是否有测试符号
5. 查看 `OHOS_Image.map` 中 `.zinitcall_test` 段是否有内容
6. main.c 中 OHOS_SystemInit 是否在 SystemInitTask 内调用

### 陷阱 D：CONFIG_NQUEUE_DESCRIPTORS 宏重定义

**症状**：编译报 `macro redefinition` 错误。

**根因**：`vfs_config.h` 中 `#define CONFIG_NQUEUE_DESCRIPTORS` 没有 `#ifndef` 保护，与 `-D` 编译选项冲突。且该宏在 liteos-m 中无实际消费者（仅参与 fd_set 大小计算，不影响 bss）——**不需要通过 cflags 覆盖它**。

**修复**：不传 `-DCONFIG_NQUEUE_DESCRIPTORS`；只传 `-DCONFIG_NFILE_DESCRIPTORS=16`（有 #ifndef 守卫）。若仍报重定义，在 `vfs_config.h` 中加 `#ifndef` / `#endif` 保护。

### 陷阱 E：RTT BUFFER_SIZE_UP 不生效

**症状**：RTT 日志截断（SAMGR 初始化日志量大，1K 缓冲不够）。

**根因**：`BUFFER_SIZE_UP` 定义点可能不止一处——官方 SEGGER 包的 `SEGGER_RTT.c` 内另有 `#ifndef` 默认值（1K），
只改 `SEGGER_RTT_Conf.h` 时 `.c` 仍用自己的默认值；自研移植只在 `SEGGER_RTT_Conf.h` 一处。

**修复**：改前 `grep -rn "BUFFER_SIZE_UP" 板级 rtt 目录` 找全定义点，全部同改；自研移植仅一处。

### 陷阱 F：RTT 控制块未初始化即写入 → HardFault

**症状**：上电立即 HardFault，无任何 RTT 输出。

**根因**：`SEGGER_RTT_ConfigUpBuffer` 在首次 printf / SEGGER_RTT_WriteString 之后调用，控制块未初始化即写入。

**修复**：board.c 的 BoardInit 中，`SEGGER_RTT_ConfigUpBuffer` 必须在所有 RTT 输出之前调用。

### 陷阱 G / H：烧录与 JLink 通信类

非 XTS 专属：JLink 路径/WSL/vsock 见 `../flash/jlink-manual.md` §3 故障排查；hex 地址对齐见 `../flash/flash-l0.md` 步骤 1。

### 陷阱 I：参数子系统已集成但参数输出 NULL/0

**正常行为**：vendor.para 只配了 `serial`，其余返回 NULL/0。参数链输出段出现 + `serial` 有值即证明集成成功。整个参数链段缺失才是异常（检查 `init_feature_begetctl_liteos = true` + map 中 `LiteParamService`）。

### 陷阱 J：IUnknown 套件越界读（裸 DemoApi 注册 + .data 首对象在 RAM 基址）

**症状**：`IUnknownTestSuite` 首例 HardFault（读 `iUnknown-4` 越 RAM 下界）；或 `testQueryInterface0030` FAIL（-9）。

**根因**：`iunknown_func_test.c` 把裸 `DemoApi g_api`（无 `IUnknownEntry` 头）注册为 `IUnknown*`，
框架 `IUNKNOWN_QueryInterface/AddRef` 经 `GET_OBJECT` 读/写 `iUnknown-4/-2` 处的 `ver/ref` 头——
`g_api` 落 `.data` 首位且 `.data` 从 RAM 基址开始 → 头在 RAM 外。

**修复**：链接脚本 `.data` 段首加 `LONG(0) LONG(0)`——8B 零守卫随 .data 从 flash 拷贝，冷/热启动都确定（NOLOAD 版热复位读残值 → FAIL）。
含 IUnknown 套件的镜像必须 `nm OHOS_Image | grep -w g_api` 校验 == `_sdata+8`——守卫只保护段首对象，批次组成变了要重验。
原理与上游状态见 `cases/_generic/arch/cortex-m.md` IUnknown 裸注册节。

### 已知非阻塞问题：OsMemFree check error

ActsSamgrTest 子套件运行时可能出现 `[ERR][HCTEST]OsMemFree check error!`，但所有用例仍 PASS。**可忽略**。

## 参考文件索引

**测试框架与套件源码**（只读检查，不改测试体/断言/框架。唯一例外：`hctest_service.c` 的 `TaskConfig` 栈值，见步骤 2）：

路径见 §最小集模块表的"源码路径"列。hctest 框架在 `test/xts/tools/lite/hctest/`。
