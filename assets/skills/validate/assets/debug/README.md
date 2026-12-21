# debug（板级调测模块）

> 放进 board 的 `src/debug/`，由板级 BUILD.gn 挂载；不改内核、不改 third_party。
> 能力：启动魔数、阶段里程碑、崩溃现场、保活任务。

## 文件

| 文件 | 作用 | 哪一级挂载 |
|---|---|---|
| `dbg_conf.h` `dbg.h` | 开关与接口 | 最小集 |
| `dbg_put.c` | 无 printf 的十进制/十六进制输出 | 最小集 |
| `dbg_scene.c` | boot 魔数 + `SCENE src=checkpoint` | 调测补充 |
| `crash_dump.c` | 崩溃现场 `SCENE src=fault` | 调测补充 |
| `crash_hook.c` | 内核向量表芯片：注册内核异常 hook | 调测补充（VTOR 归内核） |
| `crash_entry_arm.S` | SDK 向量表 + weak 槽：强符号尾跳内核入口 | 调测补充（VTOR 归 SDK） |
| `dbg_alive.c` | 30s 保活任务（`ALIVE` 行） | 最小集（`DBG_ALIVE_ENABLE=1`） |

RISC-V 芯片在调测补充挂载时，沿用 ch585 已实证的 `los_exc_entry.S` + `los_exc_dump.c`，
后续再并入本目录的统一实现。

## 入口选择

| 现象 | 选哪个 |
|---|---|
| 内核 `HalHwiInit` 安装 VTOR（`LOSCFG_USE_SYSTEM_DEFINED_INTERRUPT=1`） | `crash_hook.c` |
| SDK 自有向量表、故障槽是 weak 桩 | `crash_entry_arm.S` |

判据：`grep LOSCFG_USE_SYSTEM_DEFINED_INTERRUPT out/<product>/<product>/config.h`。

## 挂载时机（分两级）

- **启动节点（kernel_init 步骤 8）挂最小集**：`dbg.h`、`dbg_conf.h`、`dbg_put.c`、`dbg_alive.c`
  ——只产出保活任务，零手写骨架；
- **调测开始再补完整集**：加 `dbg_scene.c`、`crash_dump.c` 和一个崩溃入口（`crash_hook.c` 或
  `crash_entry_arm.S`），并在 main.c 补 `DebugInit` / `DebugCheckpoint` / `DebugCrashInit`；
  由 debug-fixer 执行并记 `changes.json`；
- 升级时不用改保活文件：`dbg_alive.c` 与 `dbg_put.c` 两级共用。

## 挂载

1. 拷贝到 `device/board/<vendor>/<board>/liteos_m/src/debug/`。
2. 板级 `BUILD.gn` 的 `sources` 按上表加入：**最小集**加 `dbg_put.c`、`dbg_alive.c`，
   `include_dirs` 加 `"src/debug"`；**调测补充**再加 `dbg_scene.c`、`crash_dump.c` 和入口二选一。
3. `config.gni` 的 `board_defines` 加：

   ```gn
   board_defines += [
     "-DDBG_ENABLE=1",
     "-DDBG_ARCH=\"cm0\"",        # M4 用 \"cm4\"；串口后端默认 BoardUartPuts
     # "-DDBG_USE_RTT",           # 走 RTT 的板子才加
     # "-DDBG_ALIVE_ENABLE=1",    # 验收/调测镜像才加
   ]
   ```

4. `main.c` 的调用顺序。**最小集**只加一行：

   ```c
   LOS_KernelInit();
   DebugAliveStart();   /* 内核初始化后、启动调度器前 */
   LOS_Start();
   ```

   **完整集**（调测挂载）顺序（sit / sit-inline）：

   ```c
   BoardInit();            /* 日志后端先就绪 */
   DebugInit();            /* DBG v1 boot arch=... */
   DebugCheckpoint("B1");
   LOS_KernelInit();
   DebugCheckpoint("K1");
   DebugCrashInit();       /* 只有 hook 路径需要；strong 路径不调 */
   OHOS_SystemInit();
   DebugCheckpoint("T2");
   DebugAliveStart();      /* 仅验收镜像 */
   LOS_Start();
   ```

   cmsis 模式把 `LOS_KernelInit/LOS_Start` 换成 `osKernelInitialize/osKernelStart`，
   并给 `dbg_alive.c` 加 `-DDBG_ALIVE_USE_CMSIS`。

## 32K 预算

| 项 | 占用 |
|---|---|
| 保活任务（192B 栈 + TCB） | 约 300B heap |
| 场景/崩溃代码 | .data + .rodata 小于 100B |
| 输出转换缓冲 | 每个函数不超过 12B 栈 |

## 崩溃行字段

```
SCENE v1 src=fault arch=cm0 m=K1 nest=1 ph=task
FAULTADDR=20003F10
TYPE=17
FAULT_CFSR=PRECISERR
CFSR=00008200 HFSR=40000000
MMFAR=invalid
BFAR=20003F10
PC=... LR=... SP=... xPSR=...
FRAME=r0,r1,r2,r3,r12,lr,pc,xpsr
TASK=3
SCENE_END
```

- `ph=`：`init`（调度器未启动）/ `task` / `hwi`；
- `FAULTADDR`：内核给出的精确故障地址；非精确访问时内核填 `0xABABABAB` 哨兵，此时不打印；
- `MMFAR`/`BFAR`：对应 VALID 位（CFSR bit7 / bit15）为 0 时打 `invalid`，不要当地址用；
- 第一次异常现场写入 RAM 符号 `g_dbgFirstFault`；打印中途再崩时打 `SCENE_NESTED` + `SCENE_FIRST` 摘要；
- `FAULT_CFSR`：置位位译名，`DBG_DUMP_DECODE=0` 可关（省约 150B rodata）。

## 启动行（可选）

```
DBG v1 boot arch=cm0 n=2 rst=WDT
```

- `n=` 跨复位启动计数：加 `-DDBG_USE_NOINIT`，并在链接脚本里保留 `.noinit (NOLOAD)` 段；
- `rst=` 复位原因：板级实现 `const char *DbgBoardResetReason(void)`（读芯片 RSTSR 之类），返回 0 则不打印；
- 复位循环不用再靠"日志从头出现"判断，一眼可见。

## 限制

- `main` 之前崩溃（startup / SystemInit / scatter）：日志后端还没初始化，没有打印；
  现象与"没有日志"相同，只能 JLink halt 定性（`flash-l0` 步骤 2 出口）。
- 嵌套异常（`nest>1`）：只打 `SCENE_NESTED`，不再展开现场。
- 崩溃 dump 不打 heap / 队列 / 栈水位（异常上下文禁锁与遍历）；这些指标从正常路径的
  checkpoint 或 `ALIVE` 行取。
- 不做栈扫描回溯：需要代码区间与额外 30 行代码，先用 PC + `addr2line`；有明确需求再加。

## 读故障记录（JLink，只读）

烧录脚本会 `erase`/`loadbin`/`r`，会把 RAM 里的第一次异常记录冲掉。读现场只用：

```
oh_jlink_debug(action="first_fault", device="<JLink 器件名>")
oh_jlink_debug(action="crash", device="<JLink 器件名>")
```

`first_fault` 只做 `connect → h → mem32 g_dbgFirstFault → exit`，不烧录、不复位、不执行 `g`；
`crash` 额外读 live 寄存器与 SCB。`regs` 是异常处理器的寄存器，出错时的寄存器在记录和 SCENE 里。

## 上板验证清单

| 步骤 | 操作 | 预期 |
|---|---|---|
| 1 正常启动 | 烧录验收镜像，采集 60s | `DBG v1 boot` → B1/K1/T2 → 至少一行 `ALIVE` |
| 2 注入崩溃 | 向非法地址写值，或调用空函数指针 | `SCENE src=fault` … `SCENE_END`，PC 可符号化 |
| 3 只读取现场 | `oh_jlink_debug(action="first_fault")` | 读到 `g_dbgFirstFault`，magic 与 PC/CFSR 与日志一致 |
| 4 二次异常 | 打印中途再次触发异常 | `SCENE_NESTED` + `SCENE_FIRST`，第一次值不丢 |
| 5 复位保留 | 崩溃后按复位键，再读记录 | 打开 `-DDBG_USE_NOINIT` 时记录仍在；关闭时丢失属预期 |
| 6 保活判据 | OK 后停 60s 采集 | 有 `ALIVE`；人为挂起后无 `ALIVE` |
| 7 栈溢出 | 深递归或大局部数组 | SCENE 里 SP 落在栈范围、栈底字被改写（`STACK=` 字段待实现） |
| 8 内存不足 | 调小 heap 重编 | 日志出现分配失败；启动不完整时归「流程未完成」 |

## 验证

- 上电：`DBG v1 boot arch=...` → `SCENE ... m=B1` → `m=K1` → `m=T2`；
- 注入一次 HardFault：`SCENE v1 src=fault ... SCENE_END`；
- OK 后 60s：至少一行 `ALIVE v1 seq=`。
