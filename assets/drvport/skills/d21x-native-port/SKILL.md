---
name: "d21x-native-port"
description: "把 RT-Thread 风格驱动逐款重写为零 rt_* 依赖、直调 LOS_*/HAL 的原生 LiteOS-M 驱动（route N 原生移植，六步法）：scan 引用清单 → map 查 KB-N 映射 → rewrite 新增 *_native.c/h → verify-static 纯度门禁（nm 零 rt_*）+ hal 调用序列 1:1 diff → 派生 defconfig A/B 同镜像共存 → 上板 A/B 三层等价判定。 用户说「原生移植」「零 rt 依赖」「六步法」「纯度门禁」「A/B 等价」「native 驱动」「把驱动重写成 LiteOS 原生」时使用。 不用于：兼容层路线（驱动零改动跑 rtt2los，走 d21x-driver-port）、编镜像（走 d21x-image-build）、烧录（走 d21x-image-burn）、无输出定性（走 d21x-boot-diagnose）。"
placeholder: false
---

# d21x-native-port — D21x 驱动原生移植（RT-Thread → LiteOS-M，route N）

## 用途

把一整款驱动从「RT-Thread 框架消费者」重写成「LiteOS-M 原生驱动」：**零 `rt_*` 引用**（nm 实证）、
OS 依赖直调 `LOS_*`、设备框架 C API 化（`aic_<class>_native.h`）、HAL/BSP 中断层全量复用、
**寄存器行为零漂移**（hal 调用序列 1:1）。行为语义用 A/B 等价验证：同一镜像里 A 侧（原 rt
驱动经 rtt2los）与 B 侧（native）同 CLI 同参数跑，三层判据全等价才算成。

与 route X 的分工：route X（`d21x-driver-port`）管「零改动跑起来」，本 skill 管「重写为原生资产」。
试点已证明全流程可行（wdt：298→224 行，nm 零 `rt_*`，9 场景 A/B 全等价）。

## 输入 / 输出

- 输入：编译树 `bsp/artinchip/drv/<x>/drv_<x>.c`（参考实现，不改动）；KB-N 直映射表
  （`knowledge-base/atomic/native/native-mapping.md` 或本 skill `references/native-mapping.md`）；
  当前批次清单（GOAL.md / goal 证据）；H-01/H-02 基建（`kernel-port` 步落地）。

- 输出：

  | 产物 | 位置 |
  |---|---|
  | 原生驱动 | `bsp/artinchip/drv/<x>/drv_<x>_native.c`（同目录 glob 自动编译） |
  | 原生 C API 头 | `bsp/artinchip/include/drv/aic_drv_<x>_native.h` |
  | A/B 测试 | `bsp/examples/test-<x>/test_<x>_native.c`（CLI/输出串与原版对齐） |
  | 纯度证据 | `logs/purity/<x>.nm` + 判定 JSON（`native-purity.mjs`） |
  | hal 序列证据 | `logs/halseq/<x>.diff`（`hal-seq-diff.mjs`） |
  | 派生配置 | `target/configs/<基线>_<批>_defconfig`（原配置 + `AIC_<X>_DRV_TEST=y`） |
  | A/B 证据 | `logs/ab/<x>/<场景>-{a,b,snap-a,snap-b}.log`（cases 步落盘） |
  | 终态行 | `.drvport/native-final-state.json` 每款一行（closeout 步汇总） |

- 退出码：工具门禁（purity/hal-seq/ab-judge）退出码即判定；流程本身人机协作，判活以
  串口 `aic />` + 命令回显为准。

## 六步法（每驱动 TU 逐款执行）

> 完整 worked example 见 `knowledge-base/atomic/native/examples/wdt-native-worked-example.md`
> （冷启动首单照此模板）。

1. **①scan**：`nm -u output/.../drv_<x>.o | grep ' U rt_'`（链接级）+ 源码
   `grep -n 'rt_\|RT_'`（源级含宏）→ 引用清单落 `logs/scan/<x>.txt`（符号/文件/行号）。
   原版 .o 没有就先增量编译取产物；引用清单是 ②map 的唯一输入，不靠记忆。

2. **②map**：逐符号查 KB-N 直映射表取 dst；四类动作——`los`（LOS_Task*/Sem*/Mux*/IntLock）、
   `hal`（1:1 保留）、`bsp`（aicos_request_irq 等中立件保留）、`h03`（框架 → 具名 C API）。
   层目标候选核对 KB-01（`knowledge-base/os-api-mapping/rtthread-to-liteos-m.json` 的
   cmsis/posix/osal/dst 候选字段与 L1-L7 层规则：驱动 OS 原语 CMSIS 优先、硬件能力走 OSAL、
   HAL 保持）；与 KB-N 结论冲突时以 KB-N 为准（route N 语义）并记 note。
   表内没有的符号先补 KB 条目（verified 写「待批次实证」）再继续。判定对照表落
   `logs/map/<x>.txt`。

3. **③rewrite**：新增 `drv_<x>_native.c` + `aic_drv_<x>_native.h` + `test_<x>_native.c`
   三个文件，**全部新增、零修改厂商既有文件**：
   - hal 调用序列 1:1：`hal_<x>_*`、CMU 时钟/复位序列、参数钳位原样保留；
   - **C+E 集成**（惰性幂等 init 兜底不变，新增 boot-init 挂载点 + devmgr 注册）：
     - 惰性幂等 init 替代 `INIT_*_EXPORT`：`aic_<x>_native_init()` 首调执行 + inited 防重入（兜底）；
     - `AIC_NATIVE_DEVICE_INIT(aic_<x>_native_init, 3)` 挂 `.rti_fn.3` 段随系统启动初始化（复用 `.rti_fn`
       段纯 section 放置，零 rt 依赖）；
     - init 末尾 `aic_native_dev_register(&dev_<x>)` 注册 name/ops/priv/ioctl 进 devmgr 注册表
       （H-06 `aic_native_dev` 微库，见 ⑦integration）；
   - ISR 域禁 printf（见 ISR 红线）；
   - `rt_device_*` → 具名 C API（每控制码一函数，签名按 class-recipes 的类约定）；
   - 同步原语直调：`rt_mutex_*`→`LOS_Mux*`、`rt_sem_*`→`LOS_Sem*`、`rt_completion_*`→
     信号量替代、`rt_hw_interrupt_disable/enable`→`LOS_IntLock/Unlock`；
   - 测试的 CLI 参数与输出串与原版逐字节对齐，喂狗/轮询延时直调 `LOS_TaskDelay`。

4. **④verify-static**：
   ```bash
   native-purity.mjs --obj output/.../drv_<x>_native.o     # nm 含 ' U rt_' 即 FAIL
   hal-seq-diff.mjs --orig drv_<x>.c --native drv_<x>_native.c  # hal 序列不一致即 FAIL
   ```
   nm 输出与判定 JSON 落 `logs/purity/`、分叉点落 `logs/halseq/`；`test_<x>_native.c` 的
   finsh 注册胶接行按平台声明豁免，驱动路径零豁免。FAIL 回 ③，不带病前进。

5. **⑤build**：派生 defconfig（原配置 + `CONFIG_AIC_<X>_DRV_TEST=y`，第一行指向自己），
   **A 侧原驱动与 test_<x> 命令保留**（A/B 同镜像共存）；构镜像走 `d21x-image-build`，
   构建级纯度（全部 native .o）+ strings 验证 `test_<x>` 与 `test_<x>_native` 双串共存。

7. **⑦integration**（C+E 集成验证，静态先行）：
   - 静态 boot 表断言：`nm d21x.elf | grep __rt_init_` 查到 `__rt_init_aic_<x>_native_init`
     且状态位 `T`（文本符号，非 `w`/`U`）——native init 已入 `.rti_fn` 表；
   - devmgr 枚举：`aic_native_dev_list` 输出与 survey inventory 对账（每款一行 `[aic_native_dev] <name>`）；
   - 幂等：`aic_native_initcall_run()` 二次调用零副作用（init `inited` 防重入 + register 同名幂等）；
   - 统一服务接口 A/B 等价：消费方改走 `aic_native_dev_ioctl(name, cmd, arg)`，与原版 A/B 等价（判据 4）；
   - 模板：`knowledge-base/atomic/native/templates/aic_native_dev.{h,c}`、`aic_native_init.c`（H-06），
     起步样例：`knowledge-base/atomic/native/examples/wdt-native-ce-integration.md`。

6. **⑥board A/B**：烧录后同 CLI 同参数双路径（A=`test_<x>`，B=`test_<x>_native`），L1 归一化
   串口比对 + L2 寄存器快照比对（status/-g 回读）+ L3 行为事件比对（IRQ/复位/恢复），判定走
   `ab-judge.mjs`（H-04）；T1 款三层全 PASS，T2 款构建+启动+审查，T3 款启动链 mini-native 先行。

## ISR 红线（F1 实证，不可协商）

- ISR 域（IRQ handler / 中断回调）**禁 printf/LOG_***：newlib stdout 锁在 IRQ 中取锁失败被
  忽略 → 输出交错 + 日志噪声（试点 S7 实证：`rtt2los: mutex take in interrupt (fslock, ...)`）。
- 必须立即输出：用 H-01 `aic_console_putc/puts`（HAL poll，不进 newlib、不取锁）。
- 默认做法：handler 只做清中断源 + 记事件 + 延迟打印（任务上下文补输出）。
- 详见 `references/isr-rules.md`；归类为基建问题（回 H-01），不当驱动缺陷修。

## 幂等与红线

- **只新增文件**：`*_native.c/h`、`test_*_native.c`、派生 defconfig、H-01/H-02 白名单文件之外
  零落笔；`git status --porcelain` 只允许 `??` 白名单行，任何 `M `/`D ` 即违规回退。幂等：
   重跑六步法不产生重复文件（文件名固定，内容以门禁为准重写）。
- **C+E 幂等**：init `inited` 防重入（遍历器 + API 首调只执行一次）、`aic_native_dev_register`
  同名幂等复用（返回 0 不重复建表不泄漏）、`aic_native_initcall_run()` 可重入（依赖前两条零副作用）；
  只新增文件红线不变（`aic_native_dev.{c,h}`、`aic_native_init.c` 为 H-06 白名单新增）。
- **hal 序列 1:1**：寄存器行为零漂移的保证；重排/合并/省略 hal 调用 = 违规。
- **A 侧保留**：A/B 同镜像共存直至验收；裁剪开关是 closeout 的交付物，不在移植期动。
- 门禁 FAIL 不许提交；先修后重跑。
- 证据只写事实不写结论词（nm 输出、判定日志指针、退出码）。

## 已知限制

| 限制 | 说明 | 处置 |
|---|---|---|
| finsh 胶接仍用 rt 宏 | `test_<x>_native.c` 命令注册行（MSH_CMD_EXPORT）在混合系统里走 rt shell | 平台声明豁免，仅限注册行；纯度门禁只查驱动 TU |
| los 头私有性 | bsp 组直 `#include <los_task.h>` 会被 SConscript 门控挡 | 走 H-02 `aic_los.h` 聚合通道（kernel/liteos_m/port/） |
| US 级延时 | LiteOS-M 无原生 us 延时 API | `rt_hw_us_delay`→BSP 忙等（KB-N 条目） |
| display 规模 | 46 文件 13.4k loc | 分四批（panel→DE→FB→辅助），残余 rt 依赖显式标注另列验收 |
| uart 与 console 耦合 | console 走 bare drv | 原生 uart 驱动独立 A/B，console 不动 |
| T3 启动链 | spinand/qspi/spi 变砖风险 | bootloader 零改动红线 + mini-native 变体先行 + BROM 兜底 |
| devmgr 消费面迁移 | 140+ 文件从 `rt_device_find`/`rt_device_control` 分批改到 `aic_native_dev_ioctl`；判据 4 只要求 peripheral/packages 各 ≥1 代表组件先行 | 设备注册走自建 `aic_native_dev`（非 rt_device、非 HDF）；消费面按批迁移，不整片重写 |

## 回归

- `evals/d21x-native-port/evals.json`（技能回归用例，蓝军执行）。

## 原样 HAL 信号量适配

保留 H-02 `aic_los.h` 的纯聚合契约。需要编译调用 `aicos_sem_*` 的原样 HAL（如 GPAI、RTP、PSADC）时，优先将 `aic_los_hal_sem.h` 模板放到 `kernel/liteos_m/port/`。仅在对应 HAL 编译单元中，在厂商 aicos 头之后、HAL 实现之前引入，按厂商 SDK 核对句柄类型、超时单位及 ISR 调用约束。对照 `nm -u`，适配后的对象应为零 `rt_sem_*`。

仍有原样厂商 HAL 引入的信号量符号时，只能按 `halSemExemptSymbols` 声明 `exempt_symbols`，如实列出 `exempted_rt_symbols`，并附非空 `hal_sem_sources`（项目内原样厂商 HAL 源／头路径，例如 `sdk/bsp/artinchip/hal/hal_gpai.c`）。保留驱动源 grep、原始 nm 和对象调试行号。门禁将 HAL 文件与取码锁定的 Git 版本对比，再用 GNU `riscv64-unknown-elf-objdump` 核对对象中每处符号引用。可通过 `HM2B_D21X_OBJDUMP` 指定工具。没有可核验的版本或调试行号时使用 LiteOS-M 适配头。日志宏 `rt_kprintf` 沿用收编款规则。
