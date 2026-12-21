# merge 模式：SDK 启动代码原样编译 + 创建 handler 桥接

> 本文档对应 `mode_decision.startup_mode: merge` 且 arch 为 **cortex-m\***。
> 由 [interrupt_vector.md](interrupt_vector.md)（generate_interrupt_vector 任务主文档）路由进入。
> **riscv32（rv32*）不走本文**——走 [`interrupt_vector_riscv.md`](interrupt_vector_riscv.md)（merge＝把 SDK 启动的 `mtvec` 指向 `HalTrapVector`，无桥接产物）。

桥接机制见 [interrupt_vector.md](interrupt_vector.md)。下图展示 merge 产物 `oh_exception_handlers.c` 的来由：

```
SDK sys_vectors.c:                     LiteOS-M 内核:
  #pragma weak PendSV_Handler            void HalPendSV(void) { ... }  ← los_dispatch.S
            = null_handler               ↑ 名字不同，不会自动覆盖

oh_exception_handlers.c:                链接结果:
  void PendSV_Handler(void) {           PendSV_Handler ← 本文件的强符号
    ldr r0, =HalPendSV                  （覆盖 SDK 的 weak null_handler）
    bx  r0
  }
```

## 前置（开始前必须成立）

| 项 | 要求 | 不满足时 |
|----|------|---------|
| 前序任务 | `import_kernel` 已完成（SDK 启动文件已复制到 soc 层）；`generate_linker_script` 已完成 | 回对应任务 |
| YAML | `startup_code.weak_mechanism`——`coverage` 须为 `full`/`partial` | `none` → 走文末「无 weak 机制的 fallback」 |
| 落点目录 | `device/soc/<vendor>/<chip>/liteos_m/kernel_adapt/` 不存在就 `mkdir -p`；YAML `sdk_file` 必须先在 `sdk/` 下 glob 成功再动手 | glob 失败 = `import_kernel` 复制层数错，回其步骤 2 |

## 本配置的产出物

| 文件 | 操作 |
|------|------|
| `device/soc/<vendor>/<chip>/liteos_m/kernel_adapt/oh_exception_handlers.c` | 创建 |
| `startup_<chip>.S` | **不创建**——SDK 启动代码原样使用 |
| 任何 `BUILD.gn` | **不修改**（挂载归 GKI / `import_kernel`，见「挂载归属」） |

> 放 **SoC 层 `kernel_adapt/`** 而非 board 层——handler 函数名取决于 SDK（**芯片特定**而非板级特定），且该目录与 `dprintf.c` 共用（sources 由 `generate_kernel_init` 统一挂载）。目录不存在就地创建。

## 步骤

### 步骤 1：识别 SDK 的 weak handler（函数名 + 大小写）

从 YAML 契约读取：

```yaml
# sdk_analysis_<chip>.yml
startup_code:
  sdk_file: "lib/gcc/sys_vectors.c"       # SDK 启动文件路径（SDK 包内路径；落盘为 sdk/<SDK内路径>）
  language: c                              # c 或 asm

  weak_mechanism:
    type: pragma_weak                      # 或 attribute_weak / dot_weak
    coverage: full                         # 或 partial / none
    handlers:
      - { name: "PendSV_Handler", sdk_default: "null_handler", oh_target: "HalPendSV" }
      - { name: "SysTick_Handler", sdk_default: "null_handler", oh_target: "OsTickHandler" }
      - { name: "hard_fault_handler", sdk_default: "blocking_handler", oh_target: "HalExcHardFault" }
      # ... 完整列表从 YAML 读取
```

> 📍 **路径语义**：YAML 的 `sdk_file` 记录的是 **SDK 包内路径**（部分 SDK 带前缀，如 `Software/sw/lib/gcc/sys_vectors.c`）。`import_kernel` 全量复制后落盘到 soc 层，实际路径以 `glob` 在 `device/soc/<vendor>/<chip>/sdk/` 下搜索确认。
>
> **函数名（含大小写）一律从 YAML `handlers[].name` 读，不按命名风格猜**——SDK 混用 `PendSV_Handler`（CMSIS 风格）与 `hard_fault_handler`（小写）是常态，猜错会静默落到 SDK 的 weak 死循环。

**判据**：`handlers` 清单齐备（每条有 `name` / `oh_target`）；`sdk_file` 在 soc 层能 `glob` 到；`coverage` 是 `full`/`partial`（`none` 走文末 fallback）。

**失败 →**：启动文件定位不到 = `import_kernel` 的 `sdk_index.code_root` 取错（多/少一层）；`coverage: none` = 见文末 fallback。

### 步骤 2：写 `oh_exception_handlers.c`

为每个 `handlers` 中 `needs_override: true` 的 handler 提供非 weak 版本，跳转到 LiteOS-M 对应函数。

**关键**：handler 函数名必须与 SDK 的 weak 定义**完全一致**（包括大小写）。不同 SDK 的命名风格不同：

| 命名风格 | 例子 | 说明 |
|---------|------|------|
| CMSIS 驼峰 | `HardFault_Handler` / `PendSV_Handler` | 内核 HAL 也用这套 |
| 全小写下划线 | `hard_fault_handler` / `nmi_handler` | 部分 SDK 全小写 |
| 同一 SDK 内混合 | 驼峰与大写并存 | **常见**，必须逐个从 YAML `handlers[].name` 读 |

**模板**（函数名从 YAML 读取，此处用通用占位）：

```c
/*
 * OpenHarmony LiteOS-M exception handler bridges.
 *
 * These non-weak functions override the weak defaults in SDK's startup
 * code (sys_vectors.c / startup_*.s), redirecting exceptions to LiteOS-M
 * Hal* functions.
 *
 * SDK startup code is compiled unmodified. Only this file is added.
 */

/* LiteOS-M exception functions (declared in kernel headers) */
extern void HalExcNMI(void);
extern void HalExcHardFault(void);
extern void HalExcMemFault(void);
extern void HalExcBusFault(void);
extern void HalExcUsageFault(void);
extern void HalExcSvcCall(void);
extern void HalPendSV(void);
extern void OsTickHandler(void);

/*
 * Each handler is a naked function that does ldr+bx.
 * Naked attribute prevents prologue/epilogue — required because these
 * are exception handlers entered with hardware-saved context on stack.
 *
 * ldr+bx (not b) because LiteOS-M Hal* addresses may exceed b's ±16MB range.
 */

/* ★ 函数名必须与 SDK 的 weak 定义完全一致（从 YAML handlers 读取） */

void __attribute__((naked)) PendSV_Handler(void)
{
    __asm volatile("ldr r0, =HalPendSV\n"
                   "bx  r0\n");
}

void __attribute__((naked)) SysTick_Handler(void)
{
    __asm volatile("ldr r0, =OsTickHandler\n"
                   "bx  r0\n");
}

void __attribute__((naked)) HardFault_Handler(void)
{
    __asm volatile("ldr r0, =HalExcHardFault\n"
                   "bx  r0\n");
}

/* NMI / MemManage / BusFault / UsageFault / SVC 同理 */
/* 函数名从 YAML handlers 读取，逐个生成 */
```

**关键约束**：
1. `__attribute__((naked))` 必须有——防止编译器生成 prologue/epilogue，异常 handler 需要原始硬件上下文
2. `ldr+bx` 不用 `b`——LiteOS-M 函数地址可能超出 `b` 范围
3. 函数名严格匹配 SDK weak 定义——大小写敏感，错了不会链接报错而是静默不覆盖
4. 不需要 `.thumb_func` 声明——C 编译器自动处理 Thumb bit

#### 挂载归属（本任务**不改** BUILD.gn）

本任务的**唯一产物是 `oh_exception_handlers.c`**——不改任何 BUILD.gn。通用边界（产物挂载归 GKI / 启动文件 `-fno-stack-protector` 归 IK / 越权后果）见 [interrupt_vector.md](interrupt_vector.md) §任务边界。merge 特有：

| 改动 | 归属 |
|------|------|
| `oh_exception_handlers.c` 挂进 `kernel_adapt/BUILD.gn` sources | **`generate_kernel_init`**（kernel_adapt 的 sources 由它统一挂载；该目录只有 `dprintf.c`(serial) 与 `oh_exception_handlers.c`(merge) 两条件产出，tick 驱动 `los_pmutimer.c` 属 SDK porting 模块、不在 `kernel_adapt/`） |

**本任务只核对（不改）**：启动文件所在子模块的 `kernel_module` 含 `-fno-stack-protector`；`oh_exception_handlers.c` 已被 GKI 列入 `kernel_adapt` 挂载清单。两项都由语义检查脚本核对（见「怎么校验」）。

**DebugMon_Handler 不覆盖**：SDK 的 weak 定义通常把它指向 `null_handler`（`while(1)`）。LiteOS-M 没有 `HalExcDebugMon`，保留 SDK 默认即可；YAML 的 `handlers` 若不含 DebugMon，说明分析阶段已判定不需要覆盖。

#### 入口符号

SDK 的 reset_handler 函数名未必叫 OH 内核期望的 `Reset_Handler`（可能全小写）。**merge 模式不需要统一**：

- L0 芯片适配用 `LOSCFG_USE_SYSTEM_DEFINED_INTERRUPT=0`（理由见 [`../prepare/decision_tree.md`](../prepare/decision_tree.md) §LOSCFG_USE_SYSTEM_DEFINED_INTERRUPT）→ 内核不引用 `Reset_Handler`。
- 入口由 SDK `.ld` 的 `ENTRY()` 控制，merge 模式**不需要 `-e` 参数**，也**不要**加 `Reset_Handler = reset_handler` 别名（weak 符号出现在 `.ld` 表达式右值会报 `undefined symbol`）。

> generate 模式才需要 `-e` 参数，归属 `import_kernel` 步骤 6（`board_ld_flags`）——本任务不写 `config.gni`。

**判据**：契约 `generate_interrupt_vector_merge` 全量跑通——脚本按 YAML `handlers` 逐条断言函数名、非 weak、`naked`、`ldr+bx`、`extern`，并核对桥接目标在内核本 arch 目录真实存在、产物已挂进 `kernel_adapt` sources、启动文件子模块带 `-fno-stack-protector`；未创建 `startup_<chip>.S`；未改动**已跟踪**的 `BUILD.gn`（未跟踪的 `.gn` 可能是上游节点新建，脚本只给 ⚠）。

## 怎么校验

> 契约文件：`../../contracts/interrupt_vector_merge.contract.yml`。

### 契约校验（机器执行）

```bash
# 第一轮：快速校验（仅 critical）
bun run dsh-deveco-device/tools/shared/contract-engine.ts -- --worktree . \
  --task generate_interrupt_vector_merge --filter critical \
  --vars '{"vendor":"<vendor>","chip":"<chip>","product":"<product>","board":"<board>"}'

# 第二轮：全量校验（--filter all，全部完成后执行）
bun run dsh-deveco-device/tools/shared/contract-engine.ts -- --worktree . \
  --task generate_interrupt_vector_merge --filter all \
  --vars '{"vendor":"<vendor>","chip":"<chip>","product":"<product>","board":"<board>"}'
```

契约只有 2 项：产物存在 + 调用语义检查脚本。函数名大小写、数量、`naked`、`ldr+bx`、`extern`
这些**逐条依赖上游 `handlers`** 的判断在脚本里——上游列几条就查几条，写错一条即失败，且失败详情会
带进契约输出的 `detail`。

### 语义检查（脚本，已在契约里）

本节点要校验的性质都要按 YAML `handlers[]` 逐条求值，通用契约引擎表达不了，全部收在
`scripts/interrupt_vector_check.sh`，**由契约 `generate_interrupt_vector_merge` 调用**——
只需跑契约，要单独复跑见契约头部注释。

脚本检查项：S1 handlers 可读 / `sdk_file` 可定位；S2 每个 handler 非 weak + `naked` + 函数体内
`ldr`→`bx`、每个 `oh_target` 有 `extern` 且在内核本 arch 目录真实存在、未覆盖 newlib、未创建
`startup_<chip>.S`；S3 生效性——产物已挂进 `kernel_adapt` sources、启动文件子模块带
`-fno-stack-protector`（两项只核对不改，改动归属 `generate_kernel_init` / `import_kernel`）；
S4 未改任何 `BUILD.gn`。退出码 0 = 全过（允许 ⚠）。

## 无 weak 机制的 fallback（patch SDK 文件）

如果 YAML `startup_code.weak_mechanism.coverage` 为 `none`，说明 SDK 启动代码没有 weak 机制——异常 handler 是强符号，无法通过非弱符号覆盖。**先按 `SKILL.md` 的模式决策分叉**：

| 条件 | 走法 |
|------|------|
| `auto` 模式 | **改走 generate**（重写启动代码，更简洁，无需 patch SDK）——本任务退出，由 `generate_interrupt_vector` 接手 |
| `sdk_required` | patch SDK 启动文件（下表的步骤），并在 `mode_decision.conflicts` 记 `warning` |
| `sdk_required` 且启动代码不可用 | 阻塞（`conflict=error`），用 `ask_user_question` 工具向用户确认 |

`auto` 走 generate 不需要 patch；`sdk_required` 的 patch 步骤：

1. **复制 SDK 启动文件**到 SoC 层 `liteos_m/kernel_adapt/` 目录（不修改 SDK 原文件）
2. **修改副本**：将异常 handler 的函数体替换为 `ldr+bx Hal*`
3. 副本的挂载（BUILD.gn sources）**归属 `generate_kernel_init`**——本任务不碰 `BUILD.gn`，名单见「挂载归属」

这种情况下 YAML `startup_code.exception_handlers.override_method` 为 `patch` 而非 `weak_override`。

> patch 模式增加了维护成本（SDK 升级时需重新 patch），应优先选择有 weak 机制的 SDK 版本。
