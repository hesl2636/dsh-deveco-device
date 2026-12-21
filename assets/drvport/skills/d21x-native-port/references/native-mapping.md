# KB-N 直映射表（rt_* → LOS_*/HAL/BSP，route N 原生移植）

> **种子版（v4.0.1 回灌，与 knowledge-base/atomic/native/native-mapping.md 同源）**；
> 项目活件在 `.drvport/kb-native.md`（R-fix-7），首用时由 profile/kernel-port 步从种子初始化。
>
> 版式：`| src | dst | 语义 | ISR 安全 | verified |`。verified 取值：实证指针
> （`d211db 上板 <日期> <场景>`——保留 run id、不保留路径）或 `待批次实证`（计划态，
> 批次 A/B 通过后回灌）。用途：六步法 ②map 的唯一判定源；表内没有的符号先补条目
> （verified 写「待批次实证」）再继续改写。

## 通用映射（75 条：50 实证 / 25 计划态——R-Z5 增补 pr_* 日志宏行；活件按 closeout 回灌对齐 2026-12-05 快照）

| src | dst | 语义 | ISR 安全 | verified |
|---|---|---|---|---|
| `rt_thread_mdelay(ms)` | `LOS_TaskDelay(ms)` | 阻塞当前任务 tick 数；tick=1000Hz 下等值 | 否（任务域） | d211db 上板 2026-12-02 S5 喂狗 200ms 循环 |
| `rt_mdelay(ms)` | `LOS_TaskDelay(ms)` | 同上（`rt_thread_mdelay` 短名） | 否（任务域） | 同上（同一实现） |
| `rt_hw_us_delay(us)` | BSP 忙等（`aicos_udelay`/hal 级 us 延时） | 微秒级忙等，不切任务 | 是（短延时可用） | 待批次实证 |
| `INIT_DEVICE_EXPORT(f)` / `INIT_*_EXPORT(f)` | 惰性幂等 init（首次 API 调用执行 `aic_<x>_native_init()`） | 免自初始化机制；inited 标志防重入；全 API 入口先确保 init | n/a | d211db 上板 2026-12-02 S4 惰性初始化首调 loaded |
| `rt_device_register/find/open/close/control` | 具名 C API（`aic_<class>_native.h`，每控制码一函数） | 框架 ops → 直调函数面；A/B 输出串一致 | 按函数体判定 | d211db 上板 2026-12-02 S1/S2 set/get 输出串 |
| `rt_sem_init/take/release/detach` | `LOS_SemCreate`/`LOS_SemPend`/`LOS_SemPost`/`LOS_SemDelete` | 计数信号量；`RT_WAITING_FOREVER`→`LOS_WAIT_FOREVER` | take 仅任务域（ISR 内禁 pend）；post 可 ISR | d211db 上板 2026-12-05 can-loopback-selftest/i2c-scan-i2c3/i2s-loopback（S1/S5/S7：can rx_sem 收帧事件 L3 PASS、i2c xfer sem 有界返回（样板）、i2s 驱动侧 sem 面 A/B L1 PASS） |
| `rt_mutex_init/take/release/detach` | `LOS_MuxCreate`/`LOS_MuxPend`/`LOS_MuxPost`/`LOS_MuxDelete` | 互斥量；递归语义差异（LiteOS-M mux 默认非递归，需递归时核对内核配置） | 否（任务域） | d211db 上板 2026-12-05 ce-all/cir-send-nec（S2/S3：ce 三窗口持锁核对无同线程重入——非递归直换安全，61 行 A/B 逐字全等；cir 驱动 mux 面 A/B 等价） |
| `rt_completion_init/done/wait` | 信号量替代：初值 0 的 `LOS_Sem`，`done`→`LOS_SemPost`，`wait`→`LOS_SemPend(FOREVER)`；一次性语义用计数钳位或重建保证 | 等待/完成同步；多播唤醒语义差异（rt completion 唤醒全部等待者）在 i2c dma 场景核对 | wait 否（任务域）；done 可在 ISR | d211db 上板 2026-12-05 i2c-scan-i2c3（S5：i2c 样板实证——B 侧 LOS_SemPend 全 128 地址有界返回不挂起（AIC_I2C_NATIVE_XFER_TIMEOUT_TICKS=1000）+prompt 归位=样板判据达成，A/B L1 PASS；A 侧混编 rt_completion 挂起三度复现为对照输入；run#2 c1 实测：hal 侧完成信号量在混编内为 aicos(rt 币种)对象——tsen 侧 boot 期创建不删（S1-b 直过）、psadc 侧用例期创建即删（S4 需 A 轴 rt_adc_enable 武装，diagnose id=1）；run#3 c2 A 侧关键实测 2026-12-04：混编形态 rt_completion_wait 路径不超时——c2base 上 `i2c scan i2c3` 第 1 次 probe（drv_i2c.c:372 rt_completion_wait(...,1000)）确定性挂起（两连复现，tshell 阻塞、reboot 不被处理、断电重上恢复，无 'message xfer timeout' 打印；同镜像 CAN rt_sem 路径全 PASS 印证 IRQ 通道正常；证据 run R20261204T114224Z-d69649），A 侧（兼容形态）i2c 功能即此缺陷——c2 批 i2c native rewrite 的 completion→sem 样板以本挂起实录为 A 侧基线行为，B 侧 2026-12-05 实证不挂） |
| `rt_kprintf(fmt,...)` | `printf`（仅任务域）；ISR 域见下行 | 格式化输出；输出串与原版对齐 | 否 | d211db 上板 2026-12-02（任务域用法） |
| `LOG_D/LOG_I/LOG_W/LOG_E` | `printf` 带 `[<TAG>][I]` 级前缀（任务域） | ulog 宏 → 裸 printf；前缀格式与原版实际串对齐 | 否 | d211db 上板 2026-12-02 `[WDT][I] ... loaded` |
| `pr_info/pr_err/pr_warn`（厂商 aic_log 宏） | `printf` 带 `"[<L>] %s()%d "` 前缀（L∈{I,E,W}；%s=`__func__`、%d=`__LINE__`；fmt 与 msg 拼成单条 printf） | **日志宏展开形态——判据串字节形态的决定因素**：A 侧宏展开串与 B 侧 printf 须逐字节同构（`__LINE__` 行号差走 patterns-ab §1 volatile）；收编款对象级 `rt_kprintf` 残留走纯度豁免类，重写款零豁免直改 | 否（任务域；ISR 域走 H-01） | d211db 上板 2026-12-04 rtc-alarm-5s（S3：`[E]`/`[I]` 判据行 A/B 等价）+ 2026-12-05 rtp-adc-softtrigger（S6：`[E]` 前缀行严格同串同计数） |
| ISR 域内任何打印（`rt_kprintf`/`printf`/`LOG_*`） | 禁用；用 `aic_console_putc/puts`（H-01）或延迟打印 | newlib fslock 在 IRQ 取锁失败被忽略 → 交错+噪声（F1） | **是（仅此通道）** | d211db 上板 2026-12-02 S6/S7（负例实证） |
| `rt_malloc(sz)` / `rt_free(p)` | `aicos_malloc`/`aicos_free`（编译树现状优先）或 `LOS_MemAlloc`/`LOS_MemFree`（sys heap） | 判定依据：编译树 bsp 组已广泛暴露 `aicos_*`（含 `aic_osal.h`），优先用之；内核堆直调仅在 aicos 不可达时 | 否（任务域） | 待批次实证 |
| `rt_hw_interrupt_disable()` / `rt_hw_interrupt_enable()` | `LOS_IntLock()` / `LOS_IntUnlock()`（或 BSP 等价；以 kernel/liteos_m 实际导出为准，kernel-port 步核对） | 临界区开关；lock 返回 status、unlock 传回恢复，语义一致 | 是 | d211db 上板 2026-12-04 hrtimer-oneshot-2s（S7：native hwtimer 记账临界区 LOS_IntLock/Restore 路径实测） |
| `rt_thread_create/Startup` | `LOS_TaskCreate`（仅消费层/测试需要建任务时；「注册即完事」类驱动不建任务） | 任务创建；栈/优先级参数按 LOS 域换算（rt 优先级小=高，LOS 同向数值域不同，逐驱动核对） | 否（任务域） | d211db 上板 2026-12-04 qep-open-read（S8：LOS_TaskCreate 洪泛线程运行；tsen 轮询线程走 aicos_thread_create 混编面） |
| `aicos_request_irq(irq,handler,flags,name,arg)` | 保留（BSP 中立，内联展开 `drv_irq_register`+`drv_irq_enable`） | 两路共用件，零改动 | n/a | d211db 上板 2026-12-02 S6/S7 IRQ 触发 |
| `rt_device_t` 等框架类型/`rt_size_t`/`rt_err_t` | `stdint` 类型 + 本地 `struct`（如 `struct aic_<x>_native`） | 类型去框架化；错误码 → `0/-1` 本地约定（与原版返回值语义对齐） | n/a | d211db 上板（wdt 头文件） |
| `rt_hw_watchdog_register`/类注册宏族 | 删除（框架注册被 C API 取代） | 注册即完事款的注册面整体消失 | n/a | d211db 上板 2026-12-02（wdt 注册宏删除） |
| `rt_timer_create/start/stop/delete` | `LOS_SwtmrCreate/Start/Stop/Delete`（oneshot/period 模式换算） | 软定时器（tick=1000Hz 等值） | 回调运行于 Swtmr 任务域 | 待批次实证（c2 消费层） |
| `rt_tick_from_millisecond(ms)` / `rt_tick_get()` | ms 数值直用（tick=1000Hz）+ `LOS_TickCountGet()` | tick 时间源换算 | 是（读侧） | d211db 上板 2026-12-04 hrtimer-oneshot-2s（S7：B 侧 Elapsed 以 LOS_TickCountGet×1000 计量，2000000 us 实测） |
| `rt_mq_create/send/recv/delete` | `LOS_QueueCreate/WriteCopy/ReadCopy/Delete` | 消息队列（深度×宽度换算） | 否 | 待批次实证 |
| `rt_event_create/send/recv/delete` | `LOS_EventCreate/Write/Read/Clear` | 事件组（AND/OR/位域语义核对） | 否 | 待批次实证 |
| `rt_slist/rt_list 双向链表族` | `LOS_DL_LIST` 原语（同构双向链表）或本地实现 | 容器/遍历原语 | 是 | 待批次实证 |
| `rt_str* 族（rt_strcmp/rt_strlen/rt_strncpy…）` | libc 直替（strcmp/strlen/strncpy…） | kservice 字符串面 | 是 | 待批次实证 |
| `rt_snprintf/rt_sprintf/rt_vsnprintf` | newlib `vsnprintf` 族 | 格式化（返回值语义一致） | 否 | 待批次实证 |
| `rt_ringbuffer 族` | 本地 ringbuffer 实现（公共域算法随用随抄进 TU） | 环形缓冲（串流消费层） | 视实现 | 待批次实证 |
| `rt_atomic_*` | GCC `__atomic` 内建（单核 d21x 可退化为 IntLock 域） | 原子操作 | 是 | 待批次实证 |
| `rt_hw_spin_lock/unlock` | `LOS_SpinLock`（单核退化临界区） | 自旋锁 | 是 | 待批次实证 |
| `rt_object_find/allocate/init/detach` | 删除（native 无对象系统，具名 C API 即查找面） | 对象注册/查找面整体消失 | n/a | d211db 上板 2026-12-04 c1 批 9 场景（B 路径全程无对象系统运行） |
| `rt_device_set_rx_indicate / set_tx_complete`（上行回调注册族） | 具名回调注册 C API（aic_{<x>}_native_start(ch, cb, arg) 形参） | 框架回调挂接 → 函数形参 | 回调域视驱动 | d211db 上板 2026-12-04 qep-open-read（S8：注册面运行；触发面无接线未证） |
| `rt_hw_console_output` | `aic_console_putc/puts`（H-01）或 printf（任务域） | 控制台直出 | ISR 域仅 H-01 | 待批次实证 |
| `rt_pm_* / PM 框架面` | 面不编译（native 不启 RT_USING_PM；门控面整体不进） | 同 RT_USING_ALARM 处置口径 | n/a | d211db 上板 2026-12-04 c1native 构建实证（driver-port-compile.log：native 路径零 PM 面）+ 上板启动 |
| `rt_uint8_t..rt_uint64_t / rt_size_t / rt_err_t 等 typedef 族` | stdint 直替（uint32_t/int/0/-1） | 类型面 | n/a | d211db 上板 2026-12-04 c1 批 10 款 native 源面全换+板测 |
| `rt_memcpy` | libc `memcpy` 直替 | 内存拷贝 | 是 | 待批次实证（锚点行：osapi-map 引用在档） |
| `rt_adc_enable/disable/control`（adc 框架面） | `aic_psadc_native_enable/disable/read`（QC 队列 C API） | adc 框架 ops → 直调 | — | d211db 上板 2026-12-04 psadc-read（S4：B 侧武装后 10 次读数走 native enable/read） |
| `rt_sensor_create/register/fetch_data`（sensor 框架面） | `aic_tsen_native_read/status_show`（sensor 通道 C API 化） | sensor 框架 ops → 直读 | — | d211db 上板 2026-12-04 tsen-read（S1：B 侧 10 次读数全走 native read） |
| `rt_pwm_set/enable/disable`（测试激励面） | 保留（测试薄壳 A/B 轴对称糖胶，驱动路径零 rt_） | PWM 激励非被测面 | n/a | d211db 上板 2026-12-04 qep-open-read（S8：两侧对称经 rt_pwm 激励，qep 驱动 nm 零 rt_） |
| `rt_pin_mode/read/write/attach_irq/detach_irq`（pin 框架面） | `aic_gpio_native_set_dir/read/write/irq_register/irq_enable` | pin 框架 ops → C API | 回调域 | d211db 上板 2026-12-04 gpio-pin-set（S6：pin set×2 经 native set_dir/pin_write） |
| `rt_device_hwtimer_register/start/stop/ctrl`（hwtimer 框架面） | `aic_hrtimer_native_init/start/stop/read_elapsed`（timeout_calc 与 isr 记账逐行移植） | hwtimer 框架 → C API | ISR 域（禁 printf） | d211db 上板 2026-12-04 hrtimer-oneshot-2s（S7：oneshot 到点→ch_stop→回调全链） |
| `rt_rtc_open/close/control + alarm ops`（rtc 框架面） | `aic_rtc_native_get/set_datetime + set_alarm` | rtc 框架 ops → C API | — | d211db 上板 2026-12-04 rtc-set-get/rtc-alarm-5s（S2/S3） |
| `rt_video_* / mpp vin 框架面（dvp 侧）` | `aic_dvp_native_probe/open/vb_init`（bring-up 链 C API；无摄像头板走镜像失败链） | vin 框架 → C API | — | 待批次实证（S9 仅镜像失败链上板：Capture/DVP out format/Failed to find camera；bring-up 链未及） |
| A/B 判定 volatile 豁免规则 | 数值行/时间戳/`__LINE__` 差异行按场景判据表声明（judgeL1 内建 LEADING_TIMESTAMP 先行剥离 `[插入编号]`） | 判定层归一规则（非映射） | n/a | d211db 上板 2026-12-04 c1 批 9 场景（ab-judge-S{1..9} 声明生效） |
| A/B 判定输入通道噪声归一规则 | [hub] 行/提示符行 ignore、粘连提示符拆行、rtt2los 行内片段剥离、ISR printf 碎片拼合 | 判定层规则（非映射） | n/a | d211db 上板 2026-12-04 c1 批 9 场景（S1-S9 判定输入全按此归一） |
| 【陷阱】mux 递归语义差异（LiteOS-M mux 默认非递归） | 同一任务重复 take 需核对 LOSCFG 递归配置或改设计（分层加锁） | run#1 closeout 陷阱清单项 | 否 | d211db 上板 2026-12-05 ce-all（S2：c2 ce 持锁链核对——原版恰三窗口持锁（drv_aes_crypt/drv_hash_update/drv_hash_finish）锁体不重入任一入口点，非递归 mux 直换安全；另原版两错误路径持锁返回被 rt 递归掩蔽，native 先释放再返回；61 行 A/B 逐字全等佐证。网络持锁链 mac 树外编译无板面，如实留计划态核对） |
| `rt_hw_<x>_isr / rt_device_<class>_isr`（框架 ISR 上行通知族） | C API 化 ISR 回调分发（aic_<class>_native isr notify） | IRQ handler 通知面 C API 化 | ISR 域（禁 printf，走 H-01） | d211db 上板 2026-12-04 cap0-open/hrtimer-oneshot-2s（S5/S7；d21x V10 cap/hrtimer 共享单 PWMCS_CAP_IRQn last-registrant-wins——混编 A/B 会话顺序约束见行 52） |
| `rt_alarm_update`（RT_USING_ALARM 门控面） | 面不编译（native 不启 RT_USING_ALARM，同 PM 面处置） | 框架门控面不进 native | n/a | d211db 上板 2026-12-04 rtc-alarm-5s（S3：c1native 无该面编译+alarm A/B PASS） |
| `rt_set_errno`（kservice errno 面） | 删除（返回值本地约定 0/-1） | errno 面消失 | n/a | 待批次实证（mac 树外编译对象级佐证） |
| `rt_sfud_flash_probe_ex`（SFUD 探测面） | native init 直读 JEDEC ID（SFUD 不进 native 编译） | 探测中间件旁路 | — | 待批次实证（spinor 树外编译；T3 mini-native 直驱 qspi 见 GOAL c3） |
| `rt_sensor_get_ts()`（sensor 时间戳宏） | `time(NULL)`（RT_USING_RTC 分支）；非 RTC 分支 `LOS_TickCountGet` 换算 | 宏双分支 | — | d211db 上板 2026-12-04 tsen-read（S1：B 侧 timestamp=1798217624 即 time(NULL) 实测） |
| `rt_*_ops / rt_device_ops 分发表族` | 删除 ops 表（函数体保留为具名 C API） | 框架分发表 → 直调 | n/a | d211db 上板 2026-12-04 c1 批 9 场景（B 路径全部 C API 直调） |
| `#include <rtdevice.h>/<rtthread.h> 框架头行` | 换 aic_drv_<x>_native.h（树内相对路径） | 头面替换 | n/a | d211db 上板 2026-12-04 c1 批 10 款（源面全换+板测） |
| `rt_alarm_create/set/start`（rt_alarm 服务族） | `LOS_SwtmrCreate/Start`（oneshot 到点回调，任务域延迟打印）+ `aic_rtc_native_set_alarm`（HW 闹钟） | rt_alarm 服务线程 → Swtmr；A 侧回调在 rt_alarm 服务线程、B 侧在 Swtmr 任务域，5s 到点行为等价 | 回调任务域 | d211db 上板 2026-12-04 rtc-alarm-5s（S3：A/B 到点回调判据行等价） |
| 【平台约束】d21x V10 cap/hrtimer 共享单 PWMCS_CAP_IRQn（单 handler、last-registrant-wins） | 混编 A/B 会话须排顺序（hrtimer 对先于 cap native 惰性 init，或之间 reboot）；纯 LiteOS 无共存 | aicos_request_irq 同线四驱动（drv_cap/drv_cap_native/drv_hrtimer/drv_hrtimer_native） | n/a | d211db 上板 2026-12-04 hrtimer-oneshot-2s（S7 首试抢线复现+reboot 成对重跑 PASS，diagnose id=2） |
| 【混编约束】hal/QC 完成信号量生命周期（aicos_sem_create 在 bsp TU 内联 rt_sem_create，native 纯度不得自建） | tsen 类：boot 期创建不删（直过）；psadc 类用例期创建即删：B 侧需 A 轴 `rt_adc_enable` 框架命令武装（adc enable 0），纯 LiteOS 构建约束消解（aicos 面 LOS 币种） | 信号量币种与生命周期约束 | n/a | d211db 上板 2026-12-04 psadc-read（S4：武装协议前后对照（失败尝试 raw 留痕）+武装后 10 次读数 PASS，diagnose id=1） |
| `rt_audio_device/caps/ops/buf_info/register` + `rt_audio_rx_done/rt_audio_tx_complete`（audio 框架面，audio/i2s 共用） | `aic_drv_audio_native.h`/`aic_drv_i2s_native.h` 具名 C API（注册/配置/流控；rx_done/tx_complete 上行通知 C API 化） | audio 框架 ops → 直调；事件回调挂 hal DMA 周期回调（ISR 域）→ notify C API | 事件回调路径 ISR 域（禁 printf，走 H-01）；start 路径任务域 | d211db 上板 2026-12-05 i2s-loopback（S7：i2s 样板 A/B L1 PASS——内部回环数据流，B 侧任务域延迟打印+DMA 周期回调计数 1:1；audio 面无 CLI 消费者（aplay/arecord 仅 Usage 框架路径，实播/实录需 wav+声卡回环 env_limited），audio 样板待终验/环境补齐，如实记） |
| `rt_data_queue_len`（audio dataqueue 查询面） | 本地环形队列计数 C API（dataqueue 框架不进 native 编译） | replay 可用空间计算（队列块数） | 任务域 | 待批次实证（c2 audio/i2s） |
| `rt_can_device/ops/msg/status/filter_config`（CAN 框架面） | `aic_drv_can_native.h` 具名 C API（filter 配置/收发/状态读） | can 框架 ops → 直调；isr 通知走行 44 | — | d211db 上板 2026-12-05 can-loopback-selftest（S1：A/B L1+L3 PASS——自回环收帧事件判据行 can0 received msg: + ID 行逐字对证，A 走 rt 框架 rx 线程+rx_ind 信号量、B 走 LOS_TaskCreate+驱动侧信号量） |
| `rt_hwcrypto_ctx/device/ops/register`（hwcrypto 框架面） | `aic_drv_ce_native.h` 具名 C API（aes/sha/rsa 算法对象 C API 化） | 加密框架 ops → 直调；并发锁走行 7 | — | d211db 上板 2026-12-05 ce-all（S2：A/B 61 行逐字全等——hash×6+AES×4 确定性测试向量，0 volatile 严格相等；三窗口 mux 非递归直换核对安全（行 48）；ce 纯度修复 17 调用点改道 MEM_CMA 同批闭合） |
| `rt_i2c_bus_device/ops/register/msg`（i2c 总线框架面） | `aic_drv_i2c_native.h` 具名 C API（msg xfer 序列直调；bus 注册/锁面消失） | 总线 controller-client 面 → C API 分发；completion→sem 样板走行 8 | — | d211db 上板 2026-12-05 i2c-scan-i2c3（S5：A/B L1 PASS——表头逐字一致+B 侧全 128 地址有界返回（8 行地址行+prompt 归位）与 A 侧正常路径格式对齐；A 侧混编挂起三度复现为 env_limited 对照输入（行 8 note），B 侧样板判据达成；read16 0x5d 补充实证 i2c3 无应答器件） |
| `rt_i2c_bit_add_bus / rt_i2c_bit_ops`（bit-bang 软总线面） | gpio 位序列实现（SCL/SDA 翻转走 `aic_gpio_native_*`，行 37 pin 面口径） | 软总线注册面消失，位操作回调 → gpio C API 直调 | — | 待批次实证（c2 i2c soft） |
| `rt_mmcsd_host/cmd/data/req/io_cfg/host_ops` + `rt_sdio_function`（mmcsd 框架面） | `aic_drv_sdmc_native.h` 具名 C API（host 请求/IO 配置直调；卡探测与热插拔线程走行 14） | mmcsd 框架 ops → 直调 | — | 待批次实证（c2 sdmc） |
| `rt_touch_device/ops/data`（touch 框架面） | `aic_drv_rtp_native.h` 具名 C API（readpoint/control 直调） | touch 框架 ops → 直调；isr 通知走行 44 | — | d211db 上板 2026-12-05 rtp-adc-softtrigger（S6：A/B L1+L3 PASS——超时读数事件串 [E] hal_rtp_adc_soft_trigger ×5 严格同串同计数+读数行数值 volatile；软触发读全链 aic_rtp_native_get_adc 直调） |
| `rt_device_pwm_register / rt_device_pwm / rt_pwm_configuration / rt_pwm_ops`（PWM 框架面，epwm/pwm 同族） | `aic_drv_pwm_native.h` 具名 C API（set/enable/disable/get 直调） | pwm 框架 ops → 直调；测试激励面走行 36 对称糖胶口径 | — | 待批次实证（c2 epwm/pwm） |
| `rt_pin_get()/GET_PIN`（pin 名→号解析面） | 编译期静态引脚号（板级宏直接展开常量；native 不带 pin 名解析表） | 消费层引脚解析本地化 | — | 待批次实证（c2 i2c/sdmc） |
| `rt_memset`（kservice 内存面） | libc `memset` 直替 | 同 rt_memcpy 行 33 口径（kservice 复刻 libc 同源语义） | 是 | d211db 上板 2026-12-05 spinand-read-page（S5：native 读路径 memset 与 A 侧 rt_memset 同位面——2048B 页+OOB 数据 A/B 逐字节一致；c2 can 面沿编译树 libc 直替在链） |
| `rt_container_of`（内核容器宏） | 本地 `container_of` 宏（offsetof 实现；或去容器化直传指针） | 容器宏本地化 | n/a | 待批次实证（c2 audio/can/cir/i2s/mtop） |
| `rt_tick_get_millisecond()`（tick→ms 时间源） | `LOS_TickCountGet()`（tick=1000Hz 下数值即 ms；行 19 同族换算） | 超时/时间戳取值换算 | 是（读侧） | 待批次实证（c2 sdmc） |
| `rt_serial_device / rt_serial_rx_fifo / rt_hw_serial_register / rt_uart_ops`（rt_hw_serial 串口框架面，uart） | `aic_drv_uart_native.h` 具名 C API（open/close/read/write/config 直调；rx FIFO 环形缓冲本地实现；ISR 事件分发走行 44；注册面删除走行 17） | 串口框架 ops → C API；**console 解耦红线：console=uart0（CONFIG_RT_CONSOLE_DEVICE_NAME）走 A 侧 RTT 框架不动，native 只服务 uart1/3/5 实例、不碰 uart0 IRQ/寄存器初始化** | ISR 事件路径禁 printf（走 H-01） | d211db 上板 2026-12-05 uart1-open-rx-thread（S1：A/B 同 CLI 同参数等待态同输出串 L1 PASS——A 侧 rt_sem_take(1000)/B 侧 LOS_SemPend(1000) 等待循环同构；console=uart0 解耦红线三重实证：burn 后 shell 应答+双路径后 console 正常+B 会话末 version 应答；uart1 无对端接线 rx 事件类 env_limited，收发数据面待对端） |
| `rt_spi_device / rt_spi_message / rt_spi_configuration / rt_spi_bus / rt_spi_ops / rt_spi_bus_register / rt_spi_bus_attach_device / rt_hw_spi_bus_init` + `rt_qspi_device / rt_qspi_message / rt_qspi_configuration / rt_qspi_bus_register / rt_hw_qspi_bus_init`（rt_spi/rt_qspi 框架面，spi/qspi 同族） | `aic_drv_spi_native.h` / `aic_drv_qspi_native.h` 具名 C API（msg 链式消息序列直调——消息队列面在 native C API 内建链表实现；bus 注册/锁面消失；completion→sem 走行 8（i2c 样板同构：done 在 IRQ 内 post、wait 在 xfer 任务域带 1000ms 超时）；xfer_sem 走行 6） | SPI/QSPI 总线框架 ops → C API；**T3 启动链：qspi0 为启动控制器，mini-native 变体先行、bootloader 零改动、变砖 BROM 兜底重烧** | 完成路径 IRQ 域（post 可 ISR；禁 printf 走 H-01） | d211db 上板 2026-12-05 spi-usage/qspi-usage + spinand-read-id/read-page（S2/S3：usage 面 A/B L1 PASS 10/26 行逐字一致（本板无 SPI 模式总线数据面 env_limited）；qspi native 数据面经 spinand 消费链板测——aic_qspi_native_transfer_message 完成路径（completion→sem 同构：LOS_SemPend xfer_sem）2048B 页+OOB 逐字节与 A 侧一致；T3 启动链 qspi0 经 A 侧两度完整 boot（find raw ID/nftl ok!/fs 挂载/finish OHOS_SystemInit），native 零自动注册惰性 init（B 首调 init banner 实录），变砖兜底未触发） |
| `rt_interrupt_enter() / rt_interrupt_leave()`（中断嵌套计数面） | 删除对（内核 vectors.S 已围 handler 做 g_intCount 记账与退出调度（`OsLubanIntEnter`/`OsLubanIntExit`，arch/risc-v/c906/los_interrupt.c:82/88）；驱动 ISR 内调用属冗余重复计数；rtt2los adapter 保留同名为 A 侧兼容，native 不带；不可换 LOS_IntLock——语义不同） | rt 中断嵌套标记 → 内核侧已内建（删除） | n/a | d211db 上板 2026-12-05（c3 板测：native uart rx IRQ 使能等待+qspi native xfer 完成路径（drv_qspi_native.c:523 回调 ISR 域 LOS_SemPost）实测通过——native ISR 不带 enter/leave 对，内核 vectors.S 侧记账承载；同镜像 23 对 A/B 命令无中断域异常） |
| `rt_mtd_nand_device / rt_mtd_nand_register_device / rt_mtd_nand_driver_ops / rt_device_blk_geometry / rt_blk_nand_register_device / rt_hw_mtd_spinand_register`（rt_mtd 框架面，spinand） | MTD 框架面 C API 化（`aic_drv_spinand_native.h`：分区表/块设备几何/读写擦直调；块设备注册面消失——消费者改调 native 面；注册面走行 17、INIT 走行 4） | mtd 框架 ops → C API；**T3 敏感：MTD/NFTL 消费链（uffs/nftl、test_mtd、rootfs/data 挂载链）——native 坏→boot 挂→BROM 兜底重烧** | — | d211db 上板 2026-12-05 spinand-read-id/read-page（S4/S5：A 侧 mtd 框架路径 vs B 侧 native C API 同判据串 Id: 0x91c891c8/read page, rc=0——L1 全 PASS（[I] 前缀 __LINE__ 类 volatile 锚定 ID 精确值），2048B 页+OOB 逐字节一致；T3 reboot 隔离协议（A 会话→断电重上→B 会话）两度完整 boot 链+NFTL 消费链 A 侧持续在役） |
| `rt_spinand_init / read / write / control / close`（+ `_nonftl` / `_nftl` 变体）（spinand 自有公开 API——MTD/NFTL 消费链入口） | `aic_drv_spinand_native.h` 具名 C API（同构面重命名：init/读写/控制/关闭与非 NFTL/NFTL 两形态；ops 表走行 49 删除后为具名函数；消费者（spinand_block 自环+uffs+test_mtd）改调 native 面） | 驱动自有 rt_ 前缀公开 API → native C API（重命名面，语义不改） | — | d211db 上板 2026-12-05 spinand-read-id/read-page（S4/S5：同 S4 判据——native 具名面 init/read 板测与 A 侧 rt_spinand_* 同行为，ops 表删除后具名函数直调实证） |
| `rt_device_graphic_info / RTGRAPHIC_CTRL_* / rt_device_register("aicfb") / rt_device_ops`（rt_graphic/framebuffer 框架面，display） | `aic_drv_display_native.h`/fb C API（graphic_info 本地结构；控制码 WAIT_VSYNC/GET_INFO/PAN_DISPLAY/POWERON/POWEROFF/SET_BRIGHTNESS → 具名函数；power_lock 走行 7；panel 消费面 i2c 走行 58、backlight PWM 走行 62） | graphic/fb 框架 ops → C API；fb 接口签名冻结（display 四子批共用）；某层无法对齐时显式标注残余 rt 依赖另列验收（不静默豁免） | — | 待批次实证（c3 子批 1+2（panel 层+FB 层）已交付：编译链接集成+纯度/hal-seq PASS（driver-port）；fb native 无 CLI 消费者经 -Wl,-gc-sections 裁剪，B 面 C API 未上板执行——A 侧 test_fb 会话+boot 显示链完整性作 L3 记录（2026-12-05）；子批 3/4 消费者补齐后转实证） |
| `rt_pm / rt_pm_ops / rt_system_pm_init / rt_pm_default_set / rt_pm_request / rt_pm_pin_* 族 / rt_pm_board_level_power_on/off`（rt_pm 框架提供方面——pm 驱动本体，区别于行 31 消费面） | pm C API 化（`aic_drv_pm_native.h`：电源模式请求/默认模式设置/睡眠定时器（tick 走行 19）/唤醒源配置（pm_pin 位图本地化）/板级电源钩子（RT_WEAK 自有定义）直调；suspend 汇编 v10/v14.S 序列 1:1 保留（.S 零 rt_ 符号，实测）；ops 表走行 49 删除） | pm 框架 ops → C API；行 31「RT_USING_PM 消费面不编译」口径不变——native 无 PM 框架注册面，模式管理为 native C API | — | d211db 上板 2026-12-05 pm-usage/pm-dump（S6/S7：PM_TEST_HELP 6 行 A/B 逐字一致+pm_dump 15 判定行 A/B 等价（模式表行 volatile：A rt_kprintf %021s 空格填充/B newlib 补零同格式串差异，数值逐行一致）——native manager 初始化同态实证（modes[NONE]=1/timer_mask=3<<LIGHT/module req_status=1）；sleep/wake 循环（test_pm TIME）console 风险未实跑 env_limited） |
| `rt_calloc / rt_strdup / rt_memcmp / rt_malloc_align / rt_free_align`（kservice 内存/字符串族扩展） | libc 直替（calloc/strdup/memcmp）+ `aicos_malloc_align`/`aicos_free`（编译树 aic_osal.h 现状优先；或 `LOS_MemAllocAlign`） | kservice 复刻 libc 同源语义（行 33/64 同族） | 是 | d211db 上板 2026-12-05 spinand-read-id/read-page（S4/S5：init 路径 calloc/strdup（首调 init banner 实录）+读路径 malloc_align/memset（2048B 页缓冲逐字节一致）板测；memcmp 面随数据链扩展） |

## A 侧消费链镜像（摘要条）

通式：**B 侧须镜像 A 框架消费链的语义等价面，逐款列条目**（读改写次序、回读点、回调
派发域三要素对齐，条目落 `logs/map/<x>.txt` 消费链节）。rtc 款条目（set_date/time 的
read-modify-write、time(NULL)→GET_TIME→hal_rtc_read_time 读链、alarm SET+GET 回读）
全文见 knowledge-base/atomic/native/native-mapping.md「A 侧消费链镜像」节
（冷启动 Z-A4b 提炼，板测 2026-12-04 rtc-set-get/rtc-alarm-5s S2/S3）。

## 纯度豁免类（收编款专用）

摘要条（口径全文见 knowledge-base/atomic/native/native-mapping.md）：驱动源码级零 rt_
且对象级 `nm -u` 唯一允许残留 = 平台契约 `evidence.nativePort.purityExemptions` 集内
符号（当前仅 `rt_kprintf`，来源为厂商日志宏在混编构建下的展开）；工具
`native-purity.mjs --exempt`、门禁 `exempt_symbols[]`/`exempted_rt_symbols[]`；
**重写款不得使用日志宏豁免**；佐证三件成对入库（srcgrep/purity-exempt JSON/原始 nm）。

## verified 证据指针规范

- 实证态：`d211db 上板 <YYYY-MM-DD> <场景或日志指针>`（保留 run id、不保留路径）。
- 计划态：`待批次实证`——osapi-map 步允许写入；closeout 步回灌前不得虚标实证。
- 负例（证明「不能这么干」）：标 `（负例）`，如 ISR printf 行——它约束的是「dst 不许用」。

## 判定纪律

- 每条 entry 必须归入四类动作之一：`los` 直调 / `hal` 复用 / `bsp` 中立保留 / `h03` 框架 C API。
- 内核 API 存在性以 `kernel-port` 步的导出面核对为前提；`LOS_*` 不存在时改 BSP 等价并记 note。
- ISR 安全列是改写时的调用域约束；ISR 域只有 H-01 通道与 post 例外可用。
- 语义有损的映射（completion 多播、mux 递归）必须在 note 写差异与核对场景，A/B 实证通过后
  差异条目升级为「语义等价已证」。

## 原样 HAL 信号量适配

保留 H-02 `aic_los.h` 的纯聚合契约。需要编译调用 `aicos_sem_*` 的原样 HAL（如 GPAI、RTP、PSADC）时，优先将 `aic_los_hal_sem.h` 模板放到 `kernel/liteos_m/port/`。仅在对应 HAL 编译单元中，在厂商 aicos 头之后、HAL 实现之前引入，按厂商 SDK 核对句柄类型、超时单位及 ISR 调用约束。对照 `nm -u`，适配后的对象应为零 `rt_sem_*`。

仍有原样厂商 HAL 引入的信号量符号时，只能按 `halSemExemptSymbols` 声明 `exempt_symbols`，如实列出 `exempted_rt_symbols`，并附非空 `hal_sem_sources`（项目内原样厂商 HAL 源／头路径，例如 `sdk/bsp/artinchip/hal/hal_gpai.c`）。保留驱动源 grep、原始 nm 和对象调试行号。门禁将 HAL 文件与取码锁定的 Git 版本对比，再用 GNU `riscv64-unknown-elf-objdump` 核对对象中每处符号引用。可通过 `HM2B_D21X_OBJDUMP` 指定工具。没有可核验的版本或调试行号时使用 LiteOS-M 适配头。日志宏 `rt_kprintf` 沿用收编款规则。
