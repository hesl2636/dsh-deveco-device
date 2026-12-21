---
name: "osapi-map"
description: "按 OS API 映射表（KB-01，rt_*、xTask*/xSem*/xQueue* 等）与「源码不保留源 OS 定义、优先标准接口」原则，把 osapi-scan 扫描结果逐调用点判定改写目标：按调用方所在层选 POSIX、CMSIS-RTOS2、厂商 OSAL 或目标 OS 接口，标准接口没有的按五级兜底（另一标准、OH 框架接口、产品公共库、产品平台层、改设计）；输出改写计划、OSAL 待补接口、已有 LOS_* 调用的语义复核清单、适配层最小保留集（仅供无源码预编译库）、ABI 风险与符号冲突；也用于校验映射表。当用户要求评估或规划源 OS 替换为 LiteOS 的改写工作、查某个源 OS API 该改成什么、标准接口没有时怎么办、OH 里已有的 LOS 调用要不要改、确定适配层保留哪些符号、校验或扩充映射表时使用。不扫描源码（交 osapi-scan）、不生成代码、不修改映射表。"
placeholder: false
---

# osapi-map（SK-18）

## 用途

以 knowledge-base/os-api-mapping/ 下的映射表（KB-01）为唯一依据完成两件确定动作：校验映射表（结构、规则引用、层规则、族规则 tier、LOS_*/LOSCFG_* 在目标 OS 头文件中存在、osal 字段在 OSAL 头文件中存在、cmsis/posix 字段在标准头文件中存在且 CMSIS 函数已被目标 OS 实现）；把 osapi-scan（SK-17）产物按 KB-01 principle 转成按层的改写计划。执行本 skill 私有脚本 osapi_map.py（SC-02），归类 atomic（docs/naming.md（RE-02）§3）。不扫描源码、不生成 OSAL/平台层/适配层代码、不增删改映射表条目（扩充由人工按报告完成后重跑）。

## 输入 / 输出

- 输入：
  - 映射表：`knowledge-base/os-api-mapping/<源OS>-to-<目标OS>.json`（schema os-api-mapping/v1；现有 rtthread-to-liteos-m.json、freertos-to-liteos-m.json）。条目字段 cmsis/posix/osal/dst 给出各层可选目标；`layer_rules` 把源码路径归到 app/driver/hal/arch 四层；族规则带 `tier`（T1~T5、L5）。
  - 头文件/实现目录：目标 OS 头文件（LiteOS-M：`kernel/include`、`utils`、`arch/include`、`targets/<board>`）、OSAL 头文件（luban：`kernel/common/include/osal`、`kernel/common/osal`）、CMSIS 标准头文件（`third_party/cmsis/CMSIS/RTOS2/Include`）与目标 OS 的 CMSIS 实现（LiteOS-M：`kernel/liteos_m/compat/cmsis`）、POSIX 实现（LiteOS-M：`kernel/liteos_m/lib/posix`）。
  - apply 时：osapi-scan 产物，须含 hits，profile 含映射表 source_os 与 liteos；须带 `--os-impl`（区分产品自有符号）与 `--link-map`（实际链接库与编译范围）。
- 输出：
  - check：每个映射表一行摘要与逐条错误（含各类标识符核对数、CMSIS 实现核对数）。
  - apply：`<OUT>/osapi-map.json`（schema osapi-map/v1：summary 含 uses_by_layer、los_review_calls；plan 按「层/动作」；每个 api 的 layers 给出各层调用点数、动作与目标；los_review；adapter_keep；other_os_binaries；ABI 风险等）与 `<OUT>/osapi-map.md`。

## 步骤

私有脚本位于本 SKILL.md 所在目录的 scripts/ 子目录；下文 <skill-dir> = 本 SKILL.md 所在目录。

1. 选映射表
   - `ls knowledge-base/os-api-mapping/` 取 `<源OS>-to-<目标OS>.json`；无对应文件 → **停止并升级**（新建映射表属 KB-01 扩充）。
2. 校验映射表
   ```
   python3 <skill-dir>/scripts/osapi_map.py check --kb knowledge-base/os-api-mapping/<表>.json \
     --target-headers <LiteOS>/kernel/include --target-headers <LiteOS>/utils --target-headers <LiteOS>/arch/include \
     [--target-headers <LiteOS>/targets/<board>] --osal-headers <OSAL 头文件目录> \
     --cmsis-headers <LiteOS>/compat/cmsis --cmsis-headers <OH>/third_party/cmsis/CMSIS/RTOS2/Include \
     --cmsis-impl <LiteOS>/compat/cmsis --posix-headers <LiteOS>/lib/posix
   ```
   - 退出码 0 → 继续。4（结构非法：缺字段、id/src 重复、kind/action/tier/层名非法、规则或 treatment 未定义）→ 报告逐条错误，**停止并升级**。
   - 5（标识符不存在，或 CMSIS 函数目标 OS 未实现，如 LiteOS-M 无 osMessageQueueReset）→ 核对目录是否漏给；补齐仍缺 → 映射表引用了不可用的接口，**停止并升级**。
   - 6（task/semaphore/mutex/queue 条目合计 <30）→ **停止并升级**。
3. 生成改写计划
   ```
   python3 <skill-dir>/scripts/osapi_map.py apply --scan <OUT>/osapi-scan.json \
     --kb knowledge-base/os-api-mapping/<表>.json [--target-profile liteos] \
     [--unavailable <函数,...>] -o <OUT>/osapi-map.json --md <OUT>/osapi-map.md
   ```
   - 退出码 2 或 4 → 回步骤 2 或重做 osapi-scan，仍失败 → **停止并升级**。
   - `--unavailable`：目标配置下头文件有声明、实际编不出来的标准函数，选层目标时跳到下一个标准（L1 POSIX → CMSIS）。LiteOS-M 0924 + newlib 必须给 `pthread_create,pthread_exit,pthread_join,pthread_detach,pthread_cancel,pthread_rwlock_init`（KB-01 M26）；目标 libc 为 musl 时不给。判定法：用目标内核头与产品编译选项单独编 `lib/posix/src/*.c`，编不过的文件里的接口即不可用。
   - 产品目录布局与默认 `layer_rules`（luban：bsp/artinchip/hal、bsp/artinchip/sys、bsp/artinchip/drv*、bsp/peripheral）不符 → 层归属会错：把映射表复制到 `<OUT>/kb-<产品>.json`，只改其中 `layer_rules`（hal=厂商标准外设库与 CMSIS/Device；arch=OS 移植目录与内核；driver=厂商组件与 BSP；其余 app），用副本 apply，KB 原件不动；无法判定哪些目录属于驱动 → **停止并升级**。
4. 判读（只读报告，不改映射表）
   - 接口按调用方所在层选（KB-01 principle L1~L7）：应用/中间件 POSIX，其次 CMSIS-RTOS2；驱动的 OS 原语 CMSIS-RTOS2，其次 POSIX；驱动的硬件能力（中断、cache、DMA、内存类型）用厂商 OSAL；HAL 保持原样；内核移植层用 LOS_*；标准接口吸收不了的语义差异补进 OSAL 后端（M23：OSAL 必须走目标 OS 原生后端）；无源码预编译库的源 OS 符号进适配层最小保留集。
   - OSAL 与适配层不是一回事：OSAL（如 aicos_*）是厂商的中立抽象、每个 OS 一个后端，可保留；rtt2los 这类适配层用目标 OS 模拟源 OS 接口，只为预编译库保留。
   - 标准接口没有对应能力时按族规则 tier 兜底：T1 另一标准（CMSIS 与 POSIX 互查、C 标准库）→ T2 OpenHarmony 框架接口（初始化、hilog、驱动导出接口/HDF、VFS、socket、param/KV、shell）→ T3 用标准接口拼成产品公共库 → T4 产品级平台层（每 OS 一个后端，应用不直接调 LOS_*）→ T5 改设计不用它。报告中 `app/platform` 即需放进 T4 平台层的调用点。
   - 已有 LOS_* 调用（OH 应用/适配层原先面向 kal 模拟层编写）：不改接口，对真 LiteOS 头文件重编，按 los_review 清单逐条按 M 规则复核（M24：任务入口参数截断 M18、队列传地址 M9、定时器回调/锁内 Pend 失败 M16、删除有等待者 M14、事件 bit25 M12、优先级范围 M4）；kal 中模拟 LiteOS 的调用随 kal 删除（kal_los_calls_dropped）；新代码一律用 CMSIS/POSIX。
   - 标准接口自身的坑（M25）：POSIX 同步原语不可在中断中调用、超时为 CLOCK_REALTIME 绝对时间；CMSIS 只有标注 ISR 可用的函数能在中断里调。
   - 工作量以 summary.rewrite_scope.in_build 为准；`hal/keep-hal` 调用点与「HAL 零修改」红线相关，是否改 **停止并升级** 由人工裁决。
   - CMSIS/POSIX 改写路径若尚未在目标板验证（KB-01 principle.status），报告首行标注，按 evals/osapi-map/case-02-d213-board-rewrite.md 的方法补测后再大规模改写。
   - 改写完成后用目标构建的 link map 重跑 osapi-scan（SK-17 步骤 7），在编源码的源 OS 命中须为 0，作为改写完成的判据。
   - adapter_keep 是适配层允许保留的全部源 OS 符号；other_os_binaries（如 libstdc++/libgcc/kit 库依赖 pthread_*）由目标侧按相同 ABI 提供（M20）；abi_risk_binaries 非空 → 引 M20；symbol_conflict_binaries 非空 → 迁移前处理重复定义。
   - 预编译库落地方法（M27）：对库做 `objcopy --redefine-sym` 改名副本，改名集合 = 该库 `nm -u` 中的源 OS 符号（含宏展开出的内部入口），适配函数用新前缀实现；镜像中不出现源 OS 原名，产品源码残留调用必然链接失败。
   - ABI 核对（M28）：以库编译时实际生效的头为准——用源 OS 构建的 `.d` 文件确认生效的头副本，同名同 guard 的副本会截断 `#include_next`；对 abi_risk_binaries 中被链接的成员反汇编调用点核对结构体偏移（已证实：4.1→0924 的 TSK_INIT_PARAM_S 去掉 stackAddr，需改名为 `*_kal` 并转换结构体）。
   - FreeRTOS 源：优先级 `tskIDLE_PRIORITY+N` → `osPriorityBelowNormal3+N`、栈深字×4=字节（M29）；CMSIS 无 peek/任务通知/定时器周期参数的替代写法见 M30。
   - summary.core_use_coverage <0.95 或 unmapped 中有调用点 ≥5 的源 OS 公开接口 → 列「待补 KB-01 条目」清单，**停止并升级**由人工补表后从步骤 2 重跑；族规则指向的目标机制在目标树不存在 → **停止并升级**。
5. 交付报告
   - 产物路径；check 摘要；apply summary；按层的改写动作汇总；核心接口按层的目标；T4 平台层清单；OSAL 待补接口；已有 LOS_* 复核清单；适配层最小保留集；其他 OS 依赖；ABI 风险与符号冲突；待补条目清单。

## 验收

- check 退出码 0：两张映射表核心类别条目合计各 ≥30（现为 42、44），每条有 action 与 cmsis/posix 字段（无标准对应时为空），LOS_*/LOSCFG_*、osal、CMSIS、POSIX 标识符缺失 0，CMSIS 函数未实现 0。
- apply 退出码 0；D213（rtthread→liteos-m，demo128-nand_rt-thread_oh）基准：core_use_coverage ≥0.95（实测 0.997）；调用点按层 app 21142 / driver 8274 / arch 1487 / hal 13；rt_sem_take 在 app 层为 sem_timedwait、driver 层为 osSemaphoreAcquire；rt_hw_interrupt_disable 在 driver 层为 aicos_enter_critical_section、app 层进平台层；adapter_keep 10 个符号；los_review 592 处（kal 中 314 处随 kal 删除）；abi_risk_binaries 含 libabilityms.a、libmap_lite.a、libui.a、libparam_client_lite.a。
- 全程未修改映射表、扫描产物与源码树。
- MH2457（freertos→liteos-m 0924，Makefile 工程）基准：check 对 0924 头/CMSIS 实现/POSIX 退出码 0；apply 用产品 layer_rules 副本 + `--unavailable` 后 core_use_coverage ≥0.93（实测 0.935），xTaskCreate 在 app 层为 osThreadNew（不给 `--unavailable` 时为 pthread_create），uxTaskGetSystemState/vPortGetHeapStats 进平台层，adapter_keep 25 个符号（全部来自 libniu_app.a），abi_risk_binaries 7 个库。
- 回归：evals/osapi-map/case-01-d213-plan.md（工具与映射表）；evals/osapi-map/case-02-d213-board-rewrite.md（OSAL 改写法上板实测；CMSIS/POSIX 路径待补测）；evals/osapi-map/case-03-mh2457-freertos.md（FreeRTOS 表、`--unavailable`、产品 layer_rules、构建级改写闭环）。
