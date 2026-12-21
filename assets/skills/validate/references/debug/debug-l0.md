# L0 层卡：调测分析手册（LiteOS-M 芯片级）

> debug-agent 按本文执行：**先分类（§2），再按类分析（§3）**——未定类不得动代码、不得盲试配置。
> 分类与各类判断树是主线，采集检查/信号只是分析阶段的取证手段。
> 交接协议（JSON、调用、回归）在 `handoff.md`，调测分析时不读它。

## 1. 前置：调测模块挂载（一次性）

启动节点只挂保活最小集（`dbg.h`、`dbg_conf.h`、`dbg_put.c`、`dbg_alive.c`）。
调测需要崩溃现场/检查点时，补一次完整挂载，由 `debug-fixer` 执行并记入 `changes.json`。

1. **判定**：`src/debug/` 已有 `dbg_scene.c`、`crash_dump.c` 和一个崩溃入口 → 已挂载，进入 §2；
   只做日志判定（如纯 XTS 计数）也可以不补，直接进 §2；
2. **补文件**：从 `../../assets/debug/` 加 `dbg_scene.c`、`crash_dump.c`，入口二选一
   （`crash_hook.c` 内核向量表 / `crash_entry_arm.S` SDK 向量表），`BUILD.gn` 的 `sources` 同步；
3. **补调用**：main.c 里 `BoardInit → DebugInit → DebugCheckpoint("B1") → … → DebugCrashInit（仅 hook）
   → … → DebugCheckpoint("T2")`（完整顺序见 `../../assets/debug/` 的 README）；
4. **确认**：采一次日志看到 `DBG v1 boot` 与 `SCENE ... m=B1` 即挂载成功，进入 §2。

## 2. 分类（第一步：先定类）

> 定类只需要**最小观测**：交接 JSON 的 `reason` / `signals` / `scene_excerpt`，必要时加一次 JLink halt。
> 定类结果写进 `changes.json` 的 `class` 字段——它是本 session 的第一个产出，写不出类就不要往下走。

| 观测 | 类 | 类文件 |
|---|---|---|
| 有崩溃打印，或 halt 看到异常（IPSR≠0 / mcause≠0）；**取不到上下文也算崩溃**（先按类文件 §2 兜） | 崩溃 | `l0/crash.md` |
| 没有完成标志，采集正常，且没有复位 | 流程未完成 | `l0/not-finished.md` |
| 完成标志已出现，观察窗内没有心跳，也没有崩溃 | 完成后失联 | `l0/lost-after-finish.md` |
| 完成标志与心跳正常，但计数/断言/资源不符 | 结果不符 | `l0/result-mismatch.md` |
| 完成标志前**反复重启**（`DBG v1 boot n=` 增长 / 日志从头重来） | 流程未完成（复位循环） | `l0/not-finished.md` §复位循环 |
| 0 行 / 工具报错 / 连不通 | 采集不可用——不是故障类 | 先做 §3.1 的证据核对 |

- **定不了类**：先做 §3.1（观测是否可信）；观测可信仍定不了 → 在返回里写清"还缺什么证据"，由主流程问用户补，
  不要靠"换个配置烧一版看看"来猜；
- **疑似多类**：按"最先出现的异常"归类（例：崩溃后重启 → 崩溃；跑完但无心跳 → 完成后失联），
  其余类作为候选写进 `changes.json` 的 `notes`，不要同时开两条分析线。

## 3. 分析（定类后按 3.1→3.5 走）

> 类文件给本类的判断树与检查项；下面五步是所有类共用的分析纪律，**不许跳步、不许并行开假设**。

### 3.1 证据核对（先确认观测可信）

日志从哪来：

| 来源 | 落盘位置 | 说明 |
|---|---|---|
| 运行日志 | `out/logs/rtt_<tag>_<ts>.log` / `serial_...` | stopOn=完成标志，全量落盘 |
| 保活日志 | `out/logs/rtt_alive_<ts>.log` | OK 后另起一次 60s 采集 |
| 最新副本 | `out/logs/latest.log` | 快速查看 |

- 路径从 `oh_l0_logs` 的 `metadata.logPath` 取；
- 调测期建议 `persist=always`；0 行不落盘，用工具错误码判断；
- 文件名不含 run_id，调测会话自己把 `logPath` 绑到 session。

检查观测是否可用：

| 观测 | 判定 |
|---|---|
| 0 行 / 无 B1 / 工具报错 | 采集不可用：就地修通道，不进分析 |
| 有 JLink，halt 能看到 PC 且系统在跑 | 同上（通道问题） |
| 有 JLink，halt 看到 IPSR≠0 / mcause≠0 | 已崩溃但没有崩溃打印 → 按「崩溃」处理 |
| 无 JLink，无法区分 | 子会话不能提问：把"缺 JLink / 缺基线镜像"写进返回，回主流程补证据后再交接 |

通道自检清单（逐项过）：

- `log_source` 与实际接线是否一致（RTT / UART）；
- 串口：port、波特率、pinmux、电平与共地；
- RTT：`_SEGGER_RTT` 控制块是否初始化、器件名、rttAddress、缓冲区大小；
- 权限与探针占用。

> `main` 之前崩溃（startup / SystemInit / scatter）时日志后端还没初始化，现象与“没有日志”相同；
> 只能按上表用 halt 判断，不要当通道问题反复重烧。

修好后重新采集，回到本节。

### 3.2 信号与现场（本层实例）

| 概念 | L0 实例 |
|---|---|
| 完成标志 | boot：`hiview init success`；XTS：`All the test suites finished!` |
| 心跳 | `ALIVE v1 seq= tick= task=`（30s 一行，`dbg_alive.c` 产出） |
| 崩溃现场 | `SCENE src=fault ... SCENE_END`；拿不到时用 JLink halt 读 IPSR（ARM）/ mcause（RISC-V） |
| 里程碑 | 阶段行 B1/K1/S1/T1/T2 + `SCENE src=checkpoint m=...` |
| 采集不可用 | 0 行 / 无 B1 / `oh_l0_logs` 错误码（no_output、vsock、no_port、permission） |
| 观测设备 | JLink（SWD 或 JTAG），或串口 UART；都拿不到 → 返回"需要 JLink"，由主流程问用户 |

格式：

```
DBG v1 boot arch=cm0 [n=2] [rst=WDT]

SCENE v1 src=fault arch=cm0 m=K1 nest=1 ph=task
FAULTADDR=20003F10
TYPE=17
FAULT_CFSR=PRECISERR
CFSR=00008200 HFSR=40000000 MMFAR=00000000 BFAR=20003F10
PC=... LR=... SP=... xPSR=...
FRAME=r0,r1,r2,r3,r12,lr,pc,xpsr
TASK=3
SCENE_END

SCENE v1 src=checkpoint m=B1
SCENE_END

ALIVE v1 seq=0 tick=... task=...
```

- `SCENE src=fault`：`ph` 上下文、`FAULTADDR`（非精确访问时不打印）、`TYPE`、`FAULT_CFSR` 译名、
  故障寄存器、`FRAME`、`TASK`；`nest>1` 打 `SCENE_NESTED` 并附第一次异常摘要 `SCENE_FIRST`；
- 故障寄存器按架构只打一组（Cortex-M 打 CFSR/HFSR，RISC-V 打 MCAUSE/MEPC/MTVAL/MSTATUS）；
  `MMFAR`/`BFAR` 在对应 VALID 位为 0 时打 `invalid`；
- 第一次异常现场同时写进 RAM 符号 `g_dbgFirstFault`（用 `-DDBG_USE_NOINIT` 时可跨复位保留），
  打印中途被打断也能用 JLink 读回来；
- 检查点：`B1` / `K1` / `T1` / `T2` 各一行 `SCENE src=checkpoint`；
- `ALIVE`：周期 30s，**不看首拍**，看 OK 之后观察窗内有没有；
- 已知噪声（如 `OsMemFree check error`）不参与判定。

### 3.3 假设与证伪

一条假设必须写成三件事，缺一条就不算假设：

| 字段 | 写什么 | 反例（不合格） |
|---|---|---|
| `H` | 一句话因果：<现象> 因为 <根因> | "可能是内存问题" |
| 预期 | 若 H 成立，**必然**看到什么（日志行 / 寄存器值 / map 符号 / 反汇编） | "再跑一次看看" |
| 反证 | 一次探针就能否掉 H 的最小动作（改 1 处 / 加 1 行 / halt 读 1 次） | "改 5 个配置再烧" |

纪律：

- **一次只推一条**；当前 H 没被证伪或证实之前，不换假设、不改第二处；
- 探针按代价排序：先读（halt/日志/nm/map），再改代码，最后才动配置重烧；
- 每轮 ≤3 探针、≤20 分钟；超了就记 `blockers` 而不是继续烧；
- 探针必须带 `DEBUG-PROBE` 标记，收敛前清掉。

**静态排除（先 grep 再烧）**——能在源码层排除的怀疑点，不要用烧录验证：

| 怀疑点 | 检查 | 排除条件 |
|---|---|---|
| board.c 覆盖 libc | `grep "void \*memcpy\|vsprintf" board.c` | 无输出 |
| BUILD.gn 链接 libc | `grep '"c"' BUILD.gn` | 无输出 |
| 缺 `--wrap` | `grep "wrap=" config.gni` | 6 处 |
| target_config 红线宏 | `grep USE_SYSTEM_DEFINED_INTERRUPT target_config.h` | 有输出 |
| 地址沿用旧值 | 每次编译后 `nm` 重取（见 §5） | — |

### 3.4 修与复验

- 修由 `debug-fixer` 执行（debug-agent 不直接 edit）；一次只交一处根因 + file:line + 期望证据；
- 复验=**同一判据**：改前怎么判定失败，改后就用同一条日志行/同一个计数判定消失，
  不做"看着像是好了"；改一个镜像后换回原镜像再跑一次，防止改动只在特定组合成立；
- 判据不消失 → 回 §3.3 记"已排除"，换下一条假设，**不回滚、不推倒重来**。

### 3.5 结案

按类文件的「结案条件」收口；产物是 `changes.json`（class / 根因 / 证据 / 反证 before-after /
`kept` 条目 / 复验记录）+ 草稿（`drafts.md`）。拿不到证据就写 `confidence: low` + 还缺什么，不给猜测结论。

## 4. 设备与命令

### JLink（attach 不重烧）

| 命令 | 用途 |
|---|---|
| `SetBP <addr> [A/T] [S/H]` | 代码断点 |
| `SetWP <Addr> [R/W] ...` | 数据观察点 |
| `h` / `g` / `s` | halt / 运行 / 单步 |
| `regs` / `mem32` / `savebin` | 读寄存器 / 读内存 / 存现场 |
| `sleep` / `r` / `exit` | 等待 / 复位 / 结束 |

- 一次会话一把探针锁（pidfile）；状态优先走 JLink，日志只作上下文；
- 典型会话：`open → halt → regs → 读帧 → 读任务/队列 → 断点/观察点 → 采证 → close`。

**读故障记录必须只读**：烧录脚本里的 `erase`、`loadbin`、`r` 会冲掉 RAM 里的第一次异常记录。

| 动作 | 允许 | 说明 |
|---|---|---|
| `connect` + `h` | 是 | 连接后立即 halt |
| `mem32` / `regs` / `savebin` | 是 | 只读 |
| 读 `g_dbgFirstFault` | 是 | 地址由 `oh_jlink_debug` 自动从 ELF 取；布局见其输出 |
| `r` / `erase` / `loadbin` | 否 | 复位或写 flash，会把记录和现场冲掉 |
| `g` / `go` | 否 | 继续运行；handler 死循环虽安全，但看门狗可能复位 |

用工具一次完成：

```
oh_jlink_debug(action="first_fault", device="<JLink 器件名>")   # 只读，读 g_dbgFirstFault
oh_jlink_debug(action="crash", device="<JLink 器件名>")         # 记录 + live 寄存器 + SCB
```

`oh_jlink_debug` 不 erase、不 loadbin、不复位；`regs` 读到的是异常处理器的寄存器，
出错时的寄存器在 `g_dbgFirstFault` 和 SCENE 里。

批处理原语（脚本仍在 `assets/skills/validate/scripts/`）：

```bash
eval $(python3 assets/skills/validate/scripts/detect_jlink.py --read)
bash assets/skills/validate/scripts/diag_combined.sh out/<product>/<product>/OHOS_Image.bin "$JLINK_DEVICE" [sleep_ms] [flash_base] | tee /mnt/c/Temp/diag.txt
python3 assets/skills/validate/scripts/diag_parse.py /mnt/c/Temp/diag.txt 0x<g_losTask地址>
arm-none-eabi-addr2line -f -C -e out/<product>/<product>/OHOS_Image <PC>
```

### 串口

- WSL 下端口是 Windows 的 `COM<n>`；`port` 留空时 `oh_l0_logs` 自动枚举；
- 采集参数与通道排查见 `../flash/flash-l0.md` 步骤 2（同一套硬件连接/串口通道检查）。

### 无 JLink 时能判什么

| 类 | 可判 | 依据 |
|---|---|---|
| 崩溃 | 是 | fault dump + 符号化 |
| 流程未完成 | 部分 | 最后里程碑 + 案例 |
| 完成后失联 | 仅 idle 型 | idle 钩子场景 |
| 结果不符 | 是 | 计数 / 断言 |

自旋型、关中断型、半启动静默、时序偶发 → 明确写“证据不足，需要带探针复现”，不猜。

## 5. 内核状态（JLink 可读）

地址用 `nm OHOS_Image` 取，`mem32` 读；两架构变量同名：

| 变量 | 正常 | 异常含义 |
|---|---|---|
| `g_taskScheduled` | 1 | 0 → 调度器没启动 |
| `g_losTask.runTask` | 非 0 | 0 → 任务系统没初始化 |
| `g_losTask.newTask` | 与 runTask 不同 | 相同 → 没有待切换任务 |
| `g_sysTickTimer` | 非 0 | 0 → tick 定时器没初始化 |
| `g_sysClock` | `OS_SYS_CLOCK` | 0 → tick 源没启动 |

再看 PRIMASK（ARM）/ `mstatus.MIE`（RISC-V）是否被关，以及当前任务与队列状态。

```bash
# 地址每次编译后重取（_SEGGER_RTT 仅 log_source=rtt 存在）
arm-none-eabi-nm -n out/<product>/<product>/OHOS_Image | grep -E \
  "g_losTask$|g_sysClock$|g_taskScheduled$|g_taskCBArray$|g_sysTickTimer$|_SEGGER_RTT$|g_samgrImpl$|_estack$"
# halt 后读
regs                 # PC / IPSR / PSP / MSP
mem32 <PSP> 8        # ARM 异常帧 R0-R3,R12,LR,PC,xPSR
mem32 0xE000ED28 6   # CFSR/HFSR/DFSR/MMFAR/BFAR/AFSR（M3+）
```

## 6. 本层限制

- 32K 档：禁 printf；崩溃 dump 不打 heap/队列/栈水位；无文件系统，不做落盘 coredump；
- 日志通道坏是独立问题（采集检查处理），不要用“没日志”推断根因；
- 崩溃入口按向量表归属选：内核装 VTOR → `crash_hook.c`；SDK 弱槽 → `crash_entry_arm.S`；
  riscv32 沿用 ch585 的 `los_exc_entry.S` + `los_exc_dump.c`；
- 写域：`device/soc`、`device/board`、`vendor`；test 窄口见交接 JSON。
