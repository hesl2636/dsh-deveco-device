# OpenHarmony XTS 规范（L0）

```yaml
---
applies_when: {levels: [L0]}          # 跑 XTS/hctest 的所有 L0 芯片
levels: [L0]
source:
  - "OpenHarmony XTS 测试框架（docs/zh-cn/application-dev/xts + test/xts 源码组织）"
  - "test/xts/tools/lite/hctest 源码（hctest_service.c 任务栈/注册机制）"
  - "OpenHarmony 轻量系统开发指南 — 测试子系统章节"
verified_on: [nrf52832, fm33lg0, cst92f42]
---
```

## 规范主体

### XTS 组织结构（mini/L0 侧）

| 层 | 内容 | 位置 |
|---|---|---|
| 测试框架 | hctest（c 语言测试运行器） | `test/xts/tools/lite/hctest/` |
| 测试套件 | ActsLite 系（ActsSamgrTest/ActsDfxFuncTest/ActsBootstrapTest…） | `test/xts/acts/*/` |
| 工具链 | xtstool（编译期生成测试注册表） | `test/xts/tools/` |

- 用例宏：`LITE_TEST_SUIT(func/subsuit/name, level, ...)` + `ItSuite(...)`——**由 xtstool 扫描源文件生成 SuiteManager 注册代码**（改了测试文件若发现没生效，同 ninja 缓存排查）
- 测试套件 = 一个 `module_Acts*Test` 静态库；套件内源文件各自注册 TestSuite/TestCase

### hctest 运行规范

- **hctest 任务栈默认 0x1800 (6K)**（hctest_service.c `TaskConfig`，SINGLE_TASK）：任务栈从 heap **单次连续分配**，`require 0x180C` 失败有两种成因，解法二选一：
  - **碎片化**（heap 总空闲充足但最大连续块 < 0x180C）：调栈 0x800~0xC00（TaskConfig 档位，配置类许可），**编译验证通过后禁回 0x1800**
  - **真耗尽**（池 dump 总 free < 0x180C）：零 test 修改扩堆预算——链接脚本 `_system_stack_size` 4K→2K（MSP 仅服务调度器前初始化+ISR，厂商原生 0x800）+ `config_ohos_systemabilitymgr_samgr_lite_shared_task_size = 1024`；61K RAM 堆 46384→48432 实证 0x180C 可分配、139/139 全过（cst92f42）。**堆 ≥ ~47K 可保留 0x1800；38-40K 堆走调栈路径**（260907/260909 判例）
- **hctest 启动特征**：日志 `Start to run test suite:<SuiteName>`；结束特征 `All the test suites finished!`；单用例 `PASS/FAIL/ERROR` 行
- 用例执行顺序按注册表（模块内源文件序）；失败不中断后续用例

### 镜像集成规范（测试模块怎么进产物）

1. 编译开关：`hb build --gn-args build_xts=true`（生成测试目标）
2. **测试套选择（ohos_xts_test_args）**：`build_lite/BUILD.gn` 的 all_features 无条件含全集（含 ActsLwipTest 等子系统依赖套件，未集成即编译失败）。用白名单只编译最小集 4 套：`--gn-args "ohos_xts_test_args=//test/xts/acts/startup_lite/bootstrap_hal:ActsBootstrapTest,//test/xts/acts/hiviewdfx_lite/hilog_hal:ActsDfxFuncTest,//test/xts/acts/hiviewdfx_lite/hievent_hal:ActsHieventLiteTest,//test/xts/acts/distributed_schedule_lite/system_ability_manager_hal:ActsSamgrTest"`
3. **force_link_libs**（vendor config.json 的 test features）：列出要进镜像的 `module_Acts*`/`hctest`——**静态库无人引用即被裁**，必须 force_link 拉入；漏一项 = 该套件整个无输出；与 ohos_xts_test_args 白名单一一对应
4. 日志通道缓冲要够长输出（RTT 512B 档会截断套件结果，见 fm33lg0 checklist）
5. XTS 产物与报告：结果打在日志（L0 无独立报告文件；L2 才有 xml 上报）

### 内存裁剪规范（官方入口）

XTS 带来的 bss/heap 成本的官方裁剪入口（config.json features / config.gni cflags）：

| 入口 | 参数 | 作用 |
|---|---|---|
| hilog_lite | `hilog_lite_log_static_cache_size` / `hilog_lite_hiview_hilog_file_buf_size` | 日志静态缓存（默认 1K/1K） |
| hiview_lite | `hiview_lite_stack_size` | hiview 任务栈——**组件默认 4096**（BUILD.gn declare_args，小 RAM 占用大头）；**L0 跑 XTS（含最小集）统一显式设 2048**：全 18 套件消息密集期实测栈深 ~2K，2048 为 139 用例验证值；1024 会溢出——表象是远端症状：踩相邻 heap → samgr 消息损坏 → TaskEntry 分发崩溃（其余套件正常、dump 含 stack overflow 警告） |
| samgr_lite | `config_ohos_systemabilitymgr_samgr_lite_shared_task_size` | samgr 共享任务池栈 |
| config.gni | `CONFIG_NFILE/NQUEUE_DESCRIPTORS`（默认 64/64） | vfs 描述符表（bss 大头，~10K） |
| init（参数子系统时） | `init_lite_memory_size` | param workspace（默认 10K） |
| target_config.h（IPC 池，非 feature） | `LOSCFG_BASE_IPC_{SEM,MUX,QUEUE}_LIMIT` | 内核启动从 heap 分配三池：SEM×16B + MUX×24B + QUEUE×48B（32 位 CB 尺寸，反汇编实测；DEBUG 配置 CB 更大）——32/32/20 = 2240B 计入 ram_budget。**下限 16/16/12**（默认 6/6/6：zinitcall 组件 mutex 即耗尽 → samgr vector 反复清空 → "failed to register feature or api"，cst92f42 实证；错名同症——正确宏名无 CORE_ 段，kernel_init ⓪ 全量宏校验兜底） |

- **测试源文件按平台排除**（测试套件 BUILD.gn `sources -=` + board_name 条件）是 XTS 文档认可的裁剪手段：**判据 = 该文件注册的独立任务/服务数**（taskpool/SYSEX_SERVICE_INIT 类每文件注册独立 task 栈，成本高；common/iunknown 类无额外注册，保留）
- 排除即覆盖率损失：须在芯片 adaptation/xts_config.md 记录排除清单与理由
- 内存不足的报错形态：链接期 RAM 溢出（.bss 超）vs 运行期 malloc 失败（heap 碎片化或真耗尽）——两者解法不同（前者排除源文件；后者按成因二选一：碎片化调 hctest 栈/裁 features，真耗尽扩堆预算（MSP 2K + shared 1024，零 test 修改），用 LOS_MemInfoGet 总 free vs maxFreeNode 判别）

### XTS 通过基线（成熟度锚点）

- 最小集（bootstrap/hctest/2-4 个 Acts 模块）验证框架活 → 全集（18 套件/L0 mini 典型 139 用例）验证系统完整——分两阶段，勿直接跑全集定位问题

## 实例化（每芯片必填项）

| 变量 | 取值依据 |
|---|---|
| hctest 栈 | RAM 档双路径：调栈 0x800~0xC00（碎片化）/ 零修改保 0x1800（真耗尽，需堆 ≥ ~47K） |
| force_link_libs 集合 | XTS 目标集（最小集/全集）× RAM 档 |
| 排除的源文件 | 逐文件评估注册的任务/服务数 |
| features 裁剪值 | RAM 档（32K/61K/64K 三档实例见各芯片 adaptation） |
| 日志缓冲 | 套件结果可见性需求 × RAM 预算 |

## 陷阱签名（附表）

| 签名 | 指向 |
|---|---|
| `fatal error: lwip/sockets.h: No such file or directory` | all_features 无条件全集——用 ohos_xts_test_args 白名单只编译最小集 4 套（镜像集成第 2 条） |
| malloc 失败 `require 0x180C` | hctest 栈 0x1800 分配失败——碎片化（调栈 0x800~0xC00）或真耗尽（扩堆零 test 修改），按池 dump 总 free vs maxFreeNode 判别（运行规范） |
| 链接了模块却无测试输出 | force_link_libs 漏项（镜像集成） |
| RAM 溢出（链接期） | 测试模块 .bss 超预算，按判据排除源文件（裁剪规范） |
| 改 BUILD.gn/测试源后套件行为不变 | ninja 缓存或 xtstool 注册表未重生（编译管线，见 oh/build.md） |
| 套件结果不可见（日志截断） | 日志缓冲不足（镜像集成第 3 条） |
| 用例全 FAIL 但系统正常 | 注册表错乱/顺序依赖——检查 xtstool 扫描（组织结构） |
| 单套件崩溃 + dump 'stack overflow' 警告 / heap broken node（其余套件正常） | hiview_lite 服务栈溢出踩堆（内存裁剪规范）——崩溃套件是受害现场非根因 |

## 已知例外

- 32K RAM 档跑不全 15 文件的 ActsSamgrTest（须排除 ~60%）——覆盖损失已在 adaptation 记录
- L2（标准系统）XTS 走全不同机制（xdevice/hypium，xml 报告），另建卡

## 验证

- 启动日志 `Start to run test suite:` 出现（框架活）
- `All the test suites finished!` + 通过数 = 预期基线（全量跑通）
- map 中 force_link 模块齐全、被排除源文件符号消失
- MEM 水位在 XTS 运行期达标（kernel/liteos-m 卡判据）

## 实例化偏差记录

（无。32K 最小集 / 61K 全集 139 用例两档实例见 fm33lg0、cst92f42 adaptation/xts_config.md）
