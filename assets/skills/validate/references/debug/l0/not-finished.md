# 流程未完成

> 本类判据：未到达完成标志，且观测通道正常、未发生复位。

## 1. 证据清单（先采这些）

- 日志最后 20 行 + 最后一条里程碑（B0/B1/K1/S1/T1/T2）
- 是否复位：`DBG v1 boot n=` 是否增长、复位原因寄存器、日志是否从头重来
- JLink halt：PC 落点（idle / 死循环 / 异常入口）+ 当前任务 ID
- 资源：任务表（TSK 占用）、QUEUE/MUX/SEM 占用、内存池 free/maxFreeNode

## 2. 判断树

1. **观测通道可用吗？**
   - 不可用（0 行、工具报错）→ 按层卡「采集检查」修通道，不进本流程；
   - 可用 → 第 2 步。
2. **期间发生复位了吗？**（日志是否从头重复、`DBG v1 boot n=` 是否增长、能否读到复位原因）
   - 有复位 → 第 3 步；
   - 没有 → 第 4 步。
3. **按复位原因分支**
   - 看门狗 → 喂狗点是否在卡住的位置之后；先关看门狗复测，确认是不是喂狗被卡住；
   - 软件复位 → 查谁发起的复位（`__stack_chk_fail` 调了 `LOS_Panic`、业务主动复位）；
   - 欠压或上电 → 查电源与复位脚；
   - 复位前有崩溃打印 → 转「崩溃」第 1 步；
   - 复位前没有打印 → 把采集窗口缩到 1~2 秒，赶在复位前 halt 读 PC。
4. **最后一条里程碑停在哪一级？**
   - B0 / B1 / K1 / S1 / T1 / T2 → 按 §2 的对应行检查；
   - 一条里程碑都没有 → 先按 B0 处理。
5. **换已知能跑的镜像对照**
   - 换镜像也停 → 问题在硬件、环境或烧录；
   - 换镜像能跑 → 问题在本次改动：对比配置差异，用 §4 的表逐项排除。
6. **有 JLink 时看 PC 落点**
   - PC 在 idle 循环 → 没有崩溃，是某个任务或服务没起来，查任务表与资源；
   - PC 在死循环 → 用 `addr2line` 定位循环位置；
   - PC 在异常入口 → 转「崩溃」第 1 步。

## 3. 停点与检查项

| 停点 | 标志 | 先查什么 |
|---|---|---|
| B0 | 一条输出都没有 | 电源、时钟、复位脚、烧录地址；观测通道是否可用 |
| B1 | 出现 B1 之后没有输出 | 板级初始化：pinmux、时钟、看门狗；日志功能是否在 B1 之后才初始化 |
| K1 | 出现 K1 之后没有输出 | 内核参数：tick 源与频率、内存池、中断模型配置 |
| S1 | 服务或任务注册阶段停住 | 任务创建参数、栈大小、服务注册顺序 |
| T1 | `Entering scheduler` 之后没有输出 | 第一次任务切换：FPU 帧、PendSV、任务栈 |
| T2 | 到 T2 之后才停 | 服务初始化：SAMGR、IPC 限额、任务栈 |

停在 `Entering scheduler` 是高频分界：之前看内核初始化，之后看任务切换与栈。

## 4. 复位循环

| 检查 | 方向 |
|---|---|
| 复位原因 | 读芯片复位状态寄存器，或看 `DBG v1 boot n=` 是否增长 |
| 看门狗 | 板级初始化是否打开了看门狗、喂狗点是否在卡住的位置之后 |
| `__stack_chk_fail` | 是否调了 `LOS_Panic`（内部 printf 再崩）→ 临时改成 `while (1)` 确认 |
| 启动早期 HardFault | 缩小采集窗口，赶在复位前 halt 读 PC |
| 堆冲突 | `_sbrk` 与内核堆重叠会让内存写坏、随机复位 → 用 nosys 替代 syscall stub |

## 5. 两类静默（halt 后按 IPSR / mcause 判）

### 5.1 PendSV 卡死（ARM：halt 后 IPSR=0x0E）

| 变量（`nm` 取址、`mem32` 读） | 正常值 | 异常含义 |
|---|---|---|
| `g_sysTickTimer` / `g_sysClock` | 非 0 / `OS_SYS_CLOCK` | =0 → tick 定时器或 tick 源没起来 |
| `g_taskScheduled` / `g_losTask.runTask` | 1 / 非 0 | 0 → 调度器或任务系统没初始化 |
| `g_losTask.newTask` | ≠ runTask | 相同 → 没有待切换任务 |

常见原因：`TICK_RESPONSE_MAX=0`、SystemInitTask 未进就绪队列、`PendSV_Handler` 未跳到 `HalPendSV`、
`PRIMASK=1`、M0 的 PendSV 汇编覆盖异常帧（见 [`crash-arm.md`](crash-arm.md) §Cortex-M0 无 CFSR）。

### 5.2 服务未启动（IPSR=0，系统稳定停在 idle）

1. **SAMGR mutex**：`mem32 <g_samgrImpl+56> 1`，=0 → IPC 限制不足。偏移随版本变，
   先 `objdump -t OHOS_Image | grep -A 20 samgr` 核对 vtable 布局；
2. **日志停点**：停在 T2 / `hilog init` 后 → SAMGR 未执行（查 mutex）；`hiview init` 后崩 → 转「崩溃」类；
3. **IPC 下限**：`MUX/QUEUE/SEM_LIMIT` ≥16；XTS 最小集 `QUEUE_LIMIT` 推荐 20（`../../xts/xts-l0.md` 步骤 1.3）。

> 禁忌：不在 shared task 上加 printf（栈仅 1-2K）；不同时改多处；每次改动后 halt 复核。

## 6. 快速排除表

| 怀疑 | 一条命令 |
|---|---|
| board.c 覆盖了 libc | `grep -n "memcpy\|vsprintf\|memset" board.c` |
| BUILD.gn 链接了 libc | `grep -n 'libs' BUILD.gn` 里出现 `"c"` |
| 栈保护被打开 | `grep -n "stack_protector" *.gn` |
| 中断模型配置错 | `grep LOSCFG_USE_SYSTEM_DEFINED_INTERRUPT out/<product>/<product>/config.h` |
| tick 参数错 | `grep TICK_RESPONSE_MAX target_config.h` |
| 同一个 SDK 库被链接两次 | `grep -rn "rebase_path" BUILD.gn` |

## 7. 假设与证伪

| H（一句话因果） | 若成立的预期 | 反证/探针 |
|---|---|---|
| 资源耗尽（TSK/QUEUE/堆） | 卡在服务注册阶段、日志有 `Create Queue failed`/`OsMemAlloc` | 读任务表与池快照；减并发服务复测 |
| 看门狗未喂（复位循环） | 固定时间复位、复位原因是看门狗 | 临时关狗复测，定位喂狗点 |
| 任务切换/FPU 帧错 | 停在 `Entering scheduler` 之后、首切即崩 | 反汇编 `ArchTskStackInit` + 核 FPU 配置 |
| tick/时钟配置错 | 停在 K1，或延时类服务不返回 | 读 tick 计数是否增长 |
| 初始化链某步挂住 | 停在 B1/K1 且无后续打印 | 逐阶段加 checkpoint 二分 |

## 8. 反例（怎么证伪）

- 加打印后“好了” → 时序或栈用量变了，不是修好；
- 关掉某个服务能启动 → 是该服务的资源问题，不要直接删服务；
- 关看门狗能跑 → 只是藏住症状，要找喂狗点之前卡住的原因。

## 9. 结案条件

能指出“哪个阶段 + 哪个配置项或调用” + 修改前后证据 + 草稿（`../drafts.md`）。
