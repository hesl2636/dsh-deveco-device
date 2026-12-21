# C0-C3 分类配方 + T1-T3 验收判据（route N 原生移植）

> 用途：survey 步分类判据 + driver-port 步逐类改写配方 + green-compare 步逐层验收动作。
> 分类数据源：`native-inventory.json`（38 款主数据，rt_n × 规模 × 验证层）。

## 分类矩阵（rt 依赖 × 规模 × 验证层）

| 类 | 款数 | 特征 | 预估/款 |
|---|---|---|---|
| C0 纯 HAL | 8 | 零 `rt_*`，已是 C API 风格（adcim/dce/dma/efuse/spienc/syscfg/ve/wri） | 0.1 天（收编+门禁） |
| C1 轻框架 | 10 | 1-3 个 `rt_*`（注册/中断原语）（cap/dvp/gpio/hrtimer/mac/psadc/qep/rtc/spinor/tsen） | 0.3 天 |
| C2 框架+IPC | 14 | 4-10 个 `rt_*`（completion/mutex/总线框架）（audio/can/ce/cir/epwm/ge/gpai/i2c/i2s/mtop/pwm/rtp/sdmc/wdt✔） | 0.6 天 |
| C3 重度 | 6 | 11+ `rt_*` 或 40+ 文件；启动链/消费链复杂（display/pm/qspi/spi/spinand/uart） | 1.5 天（display 2.5 天） |

## 验证分层（验收判据，design §8.2）

| 层 | 判据 | 款数 |
|---|---|---|
| T1 上板 | L1+L2+L3 全 PASS + 纯度 + 构建集成 | ~20（uart0/1/3/5, i2c3, pwm3, qspi0, sdmc1, dma, rtc, wdt✔, tsen, psadc, de/ge, ve, audio+i2s, mtop, wri, cap…） |
| T2 构建+集成 | 编译链接通过 + 全镜像启动无回退 + 纯度 + 代码审查（hal 序列 diff） | ~18（can/cir/qep/dvp/epwm/hrtimer/mac/rtp/spienc/gpai/ce…） |
| T3 启动链 | bootloader 共用链（spinand/spinor/qspi/spi）：mini-native 变体先行 + 链上验证 | 4 |

## 逐类移植配方

### C0 纯 HAL（收编配方）

零 `rt_*` 的款不改写驱动本体。动作：①scan 确认 rt_n=0（nm + grep 双证）；把既有 `.c/.h`
纳入纯度门禁对象清单（C0 款的 `.o` 同样跑 `native-purity.mjs`）；缺 native 测试命令的款
（如 dma 有 `test_dma`，syscfg/adcim 无）补 `test_<x>_native.c` 薄壳（直调既有 C API，CLI 与
原版对齐；无原版用例的按类约定新造并记 note）。产物三件套里 `drv_<x>_native.c` 可能缺席
（无改写需求时记 `kind: passthrough`），头文件与测试按需。

### C1 轻框架（摘框架配方）

1-3 个 `rt_*` 集中在注册与中断原语。动作：`INIT_*_EXPORT` → 惰性 init；`rt_device_register`
→ 删除注册面，C API 直调（`aic_<class>_native.h` 按 H-03 类签名）；`rt_kprintf/LOG_*` →
printf；IRQ 注册走 `aicos_request_irq` 保留。hal 序列天然 1:1（原驱动主体不动结构）。
风险最低，作为每类首批练手款（tsen/rtc/psadc/qep 走查模式）。

### C2 框架+IPC（同步原语替换配方）

4-10 个 `rt_*` 含 completion/mutex/总线框架。动作在 C1 基础上加：`rt_completion_*` → 信号量
替代（等待/完成语义映射，见 i2c 样板）；`rt_mutex_*` → `LOS_Mux*`（临界区保护 hal 序列不
变）；总线框架（i2c/sdmc 的 controller-client 面改为 C API 分发）。每款必须含一个并发/超时
场景的 A/B（不只 happy path）。

### C3 重度（分批+解耦配方）

11+ `rt_*` 或 40+ 文件。动作按特例分款处理（见四个特例）；共同纪律：先摘消费面（上层
框架）再摘注册面，hal 层最后核对；每子批独立过④门禁再进下一子批，不许整款一把梭。

## 每验证层验收动作

- **T1（上板实测）**：`cases` 步逐场景 A/B 成对日志 → `green-compare` 步跑 ab-judge：
  L1 归一化比对 + L2 快照比对 + L3 事件比对，三层全 PASS；纯度 `.o` 级证据；构建集成证据。
  缺一不可（三层判据是硬标准）。
- **T2（构建+集成）**：`build` 步编译链接过 + 全镜像启动无回退（boot→shell→应用）+ 纯度
  `.o` 证据 + `hal-seq-diff.mjs` 输出人审记录（首个分叉点为空的 PASS）。板上无硬件的场景
  不造证据，边界写明「构建+启动+审查」。
- **T3（启动链）**：mini-native 变体系统先行（bootloader 共用链最小集），链上验证启动
  ok 后再上完整款；bootloader 侧零改动红线；变砖回退 BROM 兜底烧录。T3 是 T1 的子集
  额外要求，不替代 T1 场景。

## 四个特例

### i2c：completion → sem 样板（C2 关键样板）

`drv_i2c.c` 的 DMA 等待用 `rt_completion`（wait = 阻塞发起线程，done = ISR 里完成）。
替代：初值 0 的 `LOS_Sem`——发起侧 `LOS_SemPend(LOS_WAIT_FOREVER)`，ISR 侧 `LOS_SemPost`
（post 可在 ISR，pend 禁 ISR，语义正好覆盖 completion 的单向完成）。陷阱：rt completion
天然一次性（重复 done 幂等忽略），裸 sem 会累积计数——done 路径加计数钳位或每次传输
delete/create（按时延预算选，写进款级 note）。超时场景（总线 hang）用带超时 pend + 超时
路径 hal 复位序列，A/B 必测超时场景。

### display：分四批（C3 规模管控）

46 文件 13.4k loc 不整款移植：批 1 panel（LVDS/RGB 参数面）→ 批 2 DE 核心 → 批 3 FB 接口
（保 fb 消费者 LVGL/ACE 接口不变）→ 批 4 辅助层。红线：fb 对外接口签名冻结，消费者零感知；
某批 hal 序列无法对齐时显式标注「该层保留 rt 依赖」另列验收，不静默豁免纯度门禁
（保留 rt 的 .o 不进 native 纯度清单，终态表记残余）。

### uart：console 解耦（C3 特例）

console 走 bare drv（`drv_console.c` 不动）；原生 uart 驱动独立移植、独立 A/B（uart0/1/3/5
四通道）。陷阱：console 与 uart0 共用 UART0 时，B 侧输出经 console 通道，测试通道用 1/3/5
避免自证循环；`RT_CONSOLE_DEVICE_NAME` 不动。flow 控制与 DMA 收发场景按用例逐对跑。

### pm：框架 C API 化（C3 特例）

`rt_pm` 框架（808 loc，13 个 rt_*）不迁框架本体：power 模式面改 C API
（`aic_pm_native.h`：mode get/set、suspend/resume 回调注册、tick 计频切换），消费侧
（sleep 阈值策略）直调。A/B 场景：进/出 sleep 模式的 L3 行为事件比对（唤醒源、恢复路径），
CMU 时钟切换序列 1:1 核对。
