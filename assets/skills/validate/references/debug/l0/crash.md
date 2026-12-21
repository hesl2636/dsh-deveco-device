# 崩溃

> 本类判据：系统进入异常/panic，且能取到出错上下文（PC、故障原因、栈）。
> 采集可信性见层卡 §3.1、内核状态见层卡 §5。

## 1. 证据清单（先采这些）

- `SCENE src=fault` 全文：PC/LR/SP/xPSR/CFSR/HFSR/TASK/FRAME（缺哪个就靠下一行补）
- JLink halt 真帧：`PSP`/`MSP` 指向的 8 字硬件帧 + `IPSR`——**日志里的 PC 可能是伪帧，一律用 halt 复核**
- 反汇编/`addr2line`：崩溃 PC 落在哪个函数、出错指令访问的是哪个地址
- `nm`/map：故障地址是否落在合法段内（`.data/.bss/heap/stack` 之外 = 越界）
- 最近改动：本轮 diff（栈/堆/链接脚本/组件开关优先）+ 是否换过镜像
- 崩后复位的情况：复位原因寄存器、`DBG v1 boot n=` 是否增长

## 2. 判断树

1. **现场完整吗？**（`nest` 是否大于 1、是否被复位打断）
   - 不完整 → 用 `oh_jlink_debug(action="first_fault")` 只读地读 RAM 里的第一次异常记录
     `g_dbgFirstFault`，确认 PC 与故障寄存器后，回到第 1 步（不要用会复位或烧录的动作）；
   - 完整 → 第 2 步。
2. **崩在哪个上下文？**（`ph`）
   - `init` → 启动期崩溃：按「流程未完成」§2 停点表逐级检查（复位判断见该类 §4），此时可能没有日志；
   - `task` / `hwi` → 第 3 步。
3. **故障地址可信吗？**（`FAULTADDR`；`MMFAR` 看 CFSR bit7，`BFAR` 看 bit15）
   - 可信且接近 0 → 空指针，见 2.1；
   - 可信且落在栈的范围 → 第 7 步；
   - 可信且落在 RAM 或 flash 之外、或落在只读区 → 越界或写了只读区，见 2.2；
   - 不可信（包括 `0xABABABAB`）→ 第 4 步。
4. **故障寄存器属于哪一类？**（Cortex-M 看 CFSR 子域，RISC-V 看 `mcause`）
   - 访问违例（IACCVIOL / DACCVIOL）→ 回到第 3 步；
   - 精确总线错误（PRECISERR）→ 用 BFAR 回到第 3 步；
   - 非精确总线错误（IMPRECISERR）→ 见 2.3；
   - 入栈或出栈错误（STKERR / UNSTKERR / MSTKERR / MUNSTKERR）→ 第 7 步；
   - 非法状态（INVSTATE）→ 第 5 步；
   - 其他指令类（UNDEFINSTR / INVPC / NOCP / UNALIGNED / DIVBYZERO）→ 见 2.4~2.7；
   - 向量表错误（HFSR VECTTBL）→ 见 2.8；
   - 没有 CFSR（M0/M0+、RISC-V）→ 第 6 步。
5. **INVSTATE 的 PC 在什么位置？**
   - PC 在 `bl` 指令上 → 异常帧被改过（内核打印链里发生了二次异常），见 2.9；
   - PC 在 `tbh`/`tbb` 上 → 跳转表越界，见 2.10；
   - PC 在函数第一条指令 → 函数指针缺 Thumb 位，见 2.11。
6. **异常帧和任务栈里的填充值说明了什么？**
   - 大量填充值还在 → 任务没有真正运行，查调度与栈创建；
   - 只有少量填充值 → 运行到一定深度后崩溃，按第 3 步继续。
7. **崩在任务栈还是中断栈？**
   - SP 在任务栈 → 看栈已用量、栈底字是否被改写、相邻任务栈是否被踩，见 2.12；
   - SP 在 MSP → 中断栈：中断嵌套层数、中断风暴，见 2.13；
   - M4F 且异常帧是 26 个字 → 检查 FPU 帧是否匹配，见 2.14。
8. **定位到源码**：`addr2line -f -C -e <elf> <PC/LR>`，再用一条证伪实验确认，见第 4 节。

## 3. 分支处理（常见现象 → 处置）

| 分支 | 处理 |
|---|---|
| 2.1 空指针 | 定位 PC 所在函数，看该函数第一个解引用；确认指针来源（未初始化、已释放、返回 NULL 未判） |
| 2.2 越界或写了只读区 | 对比地址与链接脚本的段边界、heap 界；写只读区多为越界写或指针算错 |
| 2.3 非精确总线错误 | PC 不是故障点：用观察点（`SetWP`）盯可疑缓冲，或从崩溃点向前找最近的写操作 |
| 2.4 未定义指令或异常返回地址非法 | `objdump` 反汇编 PC 附近：确认是数据被当成代码执行（函数指针或返回地址错），还是指令本身非法；
INVPC 时查 EXC_RETURN 是否被改过 |
| 2.5 非对齐访问 | 查 `pack(1)` 结构体、强制指针转换；确认 `CCR.UNALIGN_TRP` 是否被打开 |
| 2.6 协处理器不可用（NOCP） | 用了 FPU 指令但 `CPACR` 没开；确认编译选项与启动代码是否使能 FPU |
| 2.7 除零 | 打开 `CCR.DIV_0_TRP` 后才会进异常；检查除数来源 |
| 2.8 向量表错误 | 读 `VTOR` 与向量表首地址是否一致；确认向量表被谁安装（内核或 SDK） |
| 2.9 `bl` 上的 INVSTATE | 原始异常发生在内核打印链：查 board.c 是否覆盖 `memcpy`/`vsprintf`，BUILD.gn 是否链接了 `c` |
| 2.10 `tbh`/`tbb` 越界 | 查跳转索引值（常见于 `_svfprintf_r` 内部跳转表） |
| 2.11 缺 Thumb 位 | 打印 `FRAME` 里的目标地址，偶数说明函数指针丢了 bit0；查上下文保存的 PC |
| 2.12 栈溢出 | 看栈已用量占栈大小的比例、栈底字是否被改写、相邻任务栈是否被踩；先加栈，再减调用链上的大局部变量 |
| 2.13 中断栈溢出 | 数中断嵌套层数、看是否有高频中断；缩小中断里的调用链，或加大 MSP |
| 2.14 FPU 帧不匹配 | 确认 `__FPU_USED` 与编译选项一致；反汇编 `ArchTskStackInit`，帧大小应与实际一致 |

> **向量表异常（halt 后 IPSR 是外部中断号、PC 停在 0x100 附近）**：`.bin` 前 0x48 字节里
> index 7-10 的四个 Reserved 必须为 0——少写一个，所有外部中断入口整体偏移 4 字节。
> 核对：`objcopy -O binary` 后按 word 打印 0x1C~0x28。

## 4. 按架构读故障信息

| arch | 现场判读（深挖） | 最小读法 |
|---|---|---|
| `armv6-m`（M0/M0+，无 CFSR） | [`crash-arm.md`](crash-arm.md) §Cortex-M0 无 CFSR | `oh_jlink_debug(action="crash")`；异常帧 `mem32 <PSP> 8` |
| `armv7-m` / `armv7e-m`（M3/M4/M7；M4F 含 FPU 帧） | [`crash-arm.md`](crash-arm.md)（CFSR/HFSR 分支树 + FPU 帧） | `mem32 0xE000ED28 6` + 异常帧 |
| `riscv32` | [`crash-riscv.md`](crash-riscv.md)（mcause 编码 + 逐寄存器指纹表） | `reg mcause/mepc/mtval/mstatus`（CSR 非内存映射） |

- 统一落点：`addr2line -f -C -e OHOS_Image <PC>`；`nm` / `map` 核对故障地址落在哪个段（越界 = 段外）；
- ARMv6-M 的 `FaultAddr`/`CFSR` 打印值不可信（无 BFAR，常见 `0xABABABAB` 哨兵）——以异常帧 PC/LR 与填充值为准；
- 静态排除清单（board.c 覆盖 libc、BUILD.gn 链 libc、向量表/宏缺失）见层卡 §3.3。

## 5. 假设与证伪

| H（一句话因果） | 若成立的预期 | 反证/探针 |
|---|---|---|
| 栈溢出踩坏任务上下文 | SP 落在自身栈区间外、相邻区域被写坏 | 读帧里 SP 与任务栈界比较 + 看相邻任务栈水位 |
| 空指针/越界读（静态对象在段首） | 故障地址为 0 或 RAM 基址−4、CFSR=PRECISERR | `nm` 查该符号地址 + 反汇编出错指令（IUnknown 判例） |
| 异常嵌套/用错栈 | `nest>1` 或 `ph=hwi`，PSP/MSP 与 IPSR 不匹配 | halt 读 IPSR + EXC_RETURN，对比两个 SP 指向的帧 |
| 日志帧是伪帧（判据不可信） | 日志 PC 反汇编对不上任何访问指令 | halt 读 PSP 真帧复核（M0+ 判例：g_taskScheduled 选错栈） |
| 任务栈太小（首切即崩） | PC 落在 `ArchTskStackInit`/PendSV 附近、SP 贴栈顶 | 该任务栈 +512B 复测 |

## 6. 反例（怎么证伪）

- 同一 PC 复跑不再出现、只是输出位置变了 → 先查日志通道或二次异常，不是根因；
- 放宽断言或检查后崩溃消失 → 是掩盖，不是修复；
- 换已知能跑的镜像也崩 → 根因在环境、硬件或烧录，不在本次改动。

## 7. 结案条件

根因落到 file:line + 一条可复现的证伪实验（before/after）+ 修复分级（root/workaround/system）+
草稿（`../drafts.md`）。
