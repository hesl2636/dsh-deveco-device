# Cortex-M 架构规范（移植相关）

```yaml
---
applies_when: {arch: [cortex-m0, cortex-m3, cortex-m4, cortex-m4f]}
levels: [L0]
source:
  - "ARMv6-M / ARMv7-M Architecture Reference Manual（DDI 0419 / DDI 0403）— 指令集、异常模型、系统控制"
  - "Arm Cortex-M0/M3/M4 Technical Reference Manual"
  - "ARM Cortex-M Programming Guide to Memory Barrier Instructions"
verified_on: [nrf52832, fm33lg0, cst92f42]
---
```

## 规范主体

### 指令集分级（决定启动汇编可抄范围）

| 特性 | M0 (ARMv6-M) | M3/M4 (ARMv7-M) | 移植影响 |
|---|---|---|---|
| 指令集 | 仅 Thumb-1（16 位，多数指令）| Thumb-2（16/32 位混合） | M0 禁用 stmdb/ldmia/IT 块/大立即数（imm>7）3 操作数运算 |
| 多寄存器存取 | `stm/ldm` 仅 R0-R7 寻址 | 全寄存器组 | M0 访问 R8-R11 须低寄存器中转，**中转寄存器须最后恢复** |
| 乘除 | mul 有，**无除法指令** | mls/mla/udiv/sdiv | M0 除法走 `__aeabi_uidiv` 库调用（链接器自动补，勿手写） |
| 位域操作 | 无 BFI/BFC | 有 | M0 位域用 移位+或 实现 |
| FPU | 无 | 仅 M4F（CPACR 使能） | 无 FPU 核禁浮点（软仿或裁剪）；M4F 需 startup 使能 CPACR 后才有硬浮点。**ROM bootloader 已开 CPACR 时**：dispatch 运行时读 CPACR 走 FPU 恢复路径（0xCC 帧），帧布局编译期由 `__FPU_PRESENT && __FPU_USED` 决定——**标准链路：target_config.h include 芯片头 → SDK core_cm4.h 的 CMSIS 探测段在 hard-float（`__VFP_FP__`）下自动定义 `__FPU_USED=1U`**（cst92f42/nrf52832 双芯片实机验证，含 139/139 XTS）；链路断裂（target_config.h 未 include 芯片头）时编译为 0x44 基本帧 → 136 字节错位，首次任务切换即崩，显式补宏仅为链路缺失时的兜底（与链路二进制等价） |
| IT 块 | ❌ | ✅ | M0 用 `cmp; b<cond>` 条件分支替代 |

### Kconfig 架构映射缺陷（M4，主线缺陷）

`kernel/liteos_m/arch/arm/Kconfig` 中 `ARCH_CORTEX_M4 select ARCH_ARM_V7M`（主线无 `ARCH_ARM_V7EM` 定义）→ config.h 生成 `LOSCFG_ARCH_ARM_VER "armv7-m"`，而 M4 实际架构是 **armv7e-m**（E=DSP/浮点指令扩展）。影响：musl BUILD.gn 按 ARM_VER 分派优化汇编（armv7-m 用 Thumb-2 基础版 strcpy/strlen 汇编）——M4 拿的是 M3 兼容优化集，**功能正确但性能非最优**，不崩溃（写反方向才致命）。kernel/ 是受保护目录不能改 Kconfig，适配层绕法：target_config.h 中 `#undef LOSCFG_ARCH_ARM_VER` + `#define LOSCFG_ARCH_ARM_VER "armv7e-m"`（C 宏层面覆盖；GN 层面 musl 分支仍读 config.h 的 armv7-m，属半绕过，可接受）。根治需向上游提 PR 增加 ARCH_ARM_V7EM。注意 board_arch（config.gni）必须写 `armv7e-m`（决定 arch 目录选择），与 Kconfig 的 ARM_VER 是两套体系。

### musl libc 缺口（M0，主线缺陷）

**现象**：两段式失败——

- 编译期：memcpy_le.S 汇编报 `selected processor does not support 'stmfd/it ...'`
- 链接期（BUILD.gn 排除汇编后）：报 `undefined reference to 'memcpy'`，首见于 bootstrap 强链的 GetTaskConfig 结构体拷贝

**成因**：musl 对 ARM 小端 memcpy 的供给是"汇编替代 C"，两头落空——

- C 版 `porting/liteos_m/kernel/src/string/memcpy.c` 全文包在 `#if !__ARMEL__` 里，ARM 小端编译为**空文件**
- 汇编版 `src/string/arch/arm/memcpy_le.S` 是 Thumb-2（optimized-routines 移植，Gitee I589MX），M0 汇编直接报错。BUILD.gn 须加 M0 排除——原始树无此守卫，参考树用 `!defined(LOSCFG_ARCH_CORTEX_M0)` 等效

`memcmp.c`/`memset.c` 无此守卫，不受影响。

**修法**（操作步骤在 kernel_porting/kernel_init.md §5.1）：BUILD.gn 加 M0 排除 + memcpy.c 守卫放行（键 `__ARM_ARCH_6M__`）——

- **守卫放行**：让 M0 也编译通用 C 版。键用编译器自带宏，不依赖 config.h——LOSCFG_ARCH_* 有交叉污染（HC32L190 实测同时定义 CORTEX_M7）。
- **C 版在 M0 上本就安全，无需再改**：先对齐 src；dest 对齐走 u32 块拷贝；dest 不对齐走移位路径，其前导字节拷贝（1~3 次）使后续所有字访问落回 4B 边界。HC32L190 上板穷举验证：非对齐用例 2064 例 + XTS 22/22 PASS。

**验证**：链接干净；map 中 memcpy 来自 `libmusl-c.a`、无 `libc.a(lib_a-*)` 成员（HC32L190 实证：newlib 零成员）。

**上游状态**（勿等修复）：

- musl 1.2.5→1.2.6→master 的 `src/string/arm/` 自 2020-06 零改动
- 2016 年 thumb 走 C 版的逃生门（9067a30）：2020-01 thumb2 提交（91e662d）删除，2020-06 BE 统一（9dce93a）删掉 C 包装文件
- musl 是 Linux 用户态 libc，thumb-1 场景不存在，无人报告
- OH 主线 liteos_m `arch/arm/` 各版本均无 cortex-m0 目录——M0 支持属本地新增

### IUnknown 裸注册越界（主线测试缺陷，布局依赖）

**现象**：IUnknownTestSuite 首例 HardFault（读 `iUnknown-4` 越 RAM 下界，本板实测 `r3=0x1FFFFFFC`）或 `testQueryInterface0030` FAIL（-9）。

**成因**：samgr 契约要求注册的 `IUnknown*` 指向 `IUnknownEntry.iUnknown` 成员——前 4B 是 `ver/ref` 头，
框架 `GET_OBJECT` 回退读、`AddRef` 回退写。`iunknown_func_test.c` 注册裸 `DemoApi g_api`（无头），头落在前序内存：

- 段首 + `.data` 从 RAM 基址开始 → 越界 HardFault
- NOLOAD 守卫 / 未初始化 RAM → 热复位残值当 ver → `EC_INVALID`(-9)
- 前序对象尾巴 → ver 看运气；`ref++` 还会改写前序对象末 2B（尾部多为 padding，实测良性）
- ver=0 查询的通过条件（`iunknown.c`）：`entry->ver == 0` 或含 `DEFAULT_VERSION(0x20)` 位

**修法**（操作见 validate/references/xts/xts-l0.md 陷阱 J）：`.data` 段首 `LONG(0) LONG(0)` 零守卫
+ 含 IUnknown 套件镜像 nm 必检 `g_api == _sdata+8`。

**上游状态**：同仓正确写法是 `GET_IUNKNOWN(g_feature)`（feature/featureapi 套件即如此）；
defaultfeatureapi 同样裸注册但未被 QueryInterface，仅注册不触发。
64K 板无守卫也过——前序对象尾巴恰好满足条件，属布局侥幸（FM33 判例 g_api 在 .data+0x0C）。
正确修法在测试侧（包 IUnknownEntry 头）或框架侧，本地以守卫规避。

### 寄存器与特殊寄存器

- 通用：R0-R12（低 R0-R7 / 高 R8-R11 + IP R12）；SP 分 MSP/PSP（`CONTROL[1]` 选择）
- 特殊寄存器访问指令：MRS/MSR（如 `msr psp, r0`）；M0 的 MSR 仅支持 APSR/IPSR/EPSR/PSP/MSP/PRIMASK/CONTROL
- **PRIMASK**（全局中断屏蔽）：`cpsid i` / `cpsie i` / `mrs/msr primask`——临界区实现基础
- **xPSR 组**（APSR/IPSR/EPSR）：异常返回时硬件压栈的 xPSR 帧含 ISR 编号（IPSR），调试定位用

### 异常模型（进入/返回）

- **异常进入硬件自动压栈 8 字帧**（R0-R3, R12, LR, PC, xPSR）到**当前 SP**（线程态=PSP，handler 态=MSP），**8 字节对齐**（STKALIGN，帧尾可能补 4 字节 padding）
- 软件只管 R4-R11——上下文切换在 PSP 上进行，MSP 留给 handler（内核移植要求）
- **EXC_RETURN**（LR 值）：`0xFFFFFFF1`（返回 handler/MSP）、`0xFFFFFFF9`（返回线程/MSP）、`0xFFFFFFFD`（返回线程/PSP）——`0xFFFFFFFE` 等 bit0=0 值为**非法**（INVSTATE），是栈被破坏/帧损坏的典型 PC 值
- 异常返回：`bx lr`（EXC_RETURN 值）触发硬件弹帧，不普通跳转
- **FPU 上下文帧契约（M4F）**：TaskContext 帧布局编译期由 `__FPU_PRESENT && __FPU_USED` 决定（los_arch_context.h），恢复路径运行时由 CPACR 决定（los_dispatch.S HalStartToRun 读 CPACR）——**三者不一致 = 帧错位**，首次任务切换（Swt_Task，prio 0）PC 弹出栈填充值即崩

**M0 上下文切换/异常汇编红线**（los_dispatch.S / los_exc.S，Thumb-1 无块存取）：

- PendSV 保存：手动 `sub r0,#36` + `str` 逐个写，**严禁 `stmia`**（M0 无 `stmdb`/`ldmfd`，stmia 递增覆盖 PSP 异常帧）
- PendSV 恢复 R4：在 PSP 计算之后（R4 被 `movs r4,#36` 占用中转 R8-R11）
- HardFault handler `mov r2,sp`：在 `sub sp,#32` 之后，否则 `stmia r2!` 越界 → Lockup（PC=0xFFFFFFFE）

### 故障与诊断能力分级

| 能力 | M0 | M3/M4 |
|---|---|---|
| 可配置 fault（MemManage/BusFault/UsageFault） | ❌ 全映射 HardFault | ✅ 独立向量 |
| CFSR/HFSR/MMFAR/BFAR | ❌ 无 | ✅（SCB 偏移 0xED-0xEF 附近，enable 位在 SHCSR） |
| fault 后诊断路径 | 栈回溯异常帧（PC/LR 为填充值=帧被覆盖） | 读 CFSR 精确定位（见 validate skill `debug/l0/crash-arm.md`） |
| Lockup | 二次 fault（如 handler 内再 fault）→ PC=0xFFFFFFFE | 同 |

### 向量表

- 结构：MSP 初值 → Reset → NMI → HardFault →（M3/M4: MemManage/BusFault/UsageFault + 保留）→ **保留项（count 视架构）** → SVCall → DebugMonitor(M3/M4) → 保留 → PendSV → SysTick → 外部中断
- **未使用的外部中断也必须占位**（datasheet 中断号表逐项排布；缺项 = 向量错位，后续中断全错）
- **VTOR**：M3/M4 可重定位（写入要求：**表地址向量数对齐**，典型 128/256 字节）；M0 存在 VTOR 但实现通常固定 0x0（个别厂商 remap），不可运行时移动则 boot 到 RAM 方案不可行
- 向量表读取向量时硬件自动同步（不需 ISB 除非后续立即依赖，稳妥起见 VTOR 更新后加 `dsb; isb`）

### 中断行为（NVIC）

- 使能顺序规范：先设优先级（若需）→ 清 pending → enable（NVIC ISER）→ **handler 必须已定义**——未定义则跳启动文件默认 weak 处理 `b .` 死循环
- 优先级：M0 固定 4 级（2 位，与 PRIGROUP 无关）；M3/M4 3-8 位（厂商实现），PRIGROUP 分组决定抢占/子优先级切分
- 中断嵌套规则：仅更高抢占优先级可打断；**同抢占级不嵌套**（tail-chain）
- **异常激活与 PSP**：handler 一律用 MSP；FreeRTOS/LiteOS 任务切换依赖 PendSV（最低优先级，保证切换原子性）——**PendSV 优先级设最低是内核移植要求**

### 内存模型与屏障

- 内存序较 x86 弱：**不对齐访问**（M0 完全不支持，M3/M4 支持 UNP 有性能代价；STR/LDR 默认对齐）
- **pack(1)/packed 契约**（实证：arm-none-eabi-gcc 10.3 + M4F hard-float 反汇编）：编译器知情成员对齐=1 → 只发生对齐安全序列——packed float 走 `ldr+vmov` 桥**不走 VLDR**、packed uint64 拆两条 LDR **不用 LDRD**（VLDR/LDRD 仅在可证明对齐时使用）；LDM/STM/LDRD/STRD 永远要求字对齐。**非对齐是否 fault 由 UNALIGN_TRP 决定**（CCR bit3，LiteOS-M 经 `LOSCFG_ARCH_UNALIGNED_EXC` 控制，默认不开 → M3/M4 非对齐单字 LDR/STR 对 Normal memory 合法不 fault——hiview_lite `#pragma pack(1)` 结构体因此安然无恙）。真正的雷是**对齐信息丢失**：char 缓冲 cast 成自然对齐 struct 指针（消息 payload 偏移、memcpy 后强转）→ 编译器按自然对齐优化可发 LDM/VLDR → M4 UsageFault / M0 UNDEFINED；GCC 对 `&packed成员` 有告警（-Waddress-of-packed-member）但裸 cast 绕过告警。另：Device/SO 内存（外设寄存器）非对齐一律 fault（与 UNALIGN_TRP 无关）；非对齐访问可能拆两个总线事务（DMA/ISR 共享结构有撕裂风险）
- Bit-banding：M3/M4 有（别名区原子位访问），M0 无（用 读-改-写 + PRIMASK 临界区替代）
- 屏障：`dmb/dsb/isb`（M0 仅 dsb/isb 无 dmb 语法别名差异）；VTOR/SCB 写后、自修改代码后需 dsb+isb

### ABI（与编译器协作）

- ATPCS/AAEABI：R0-R3 传参/返回值，R4-R11 被调用者保存——上下文切换保存集的依据
- 栈 8 字节对齐（公共接口）；`__aeabi_*` 运行时（除法/memcpy 等）由 libgcc/编译器 RTS 提供
- startup 需 `.data` 初始化（LMA→VMA 拷贝）与 `.bss` 清零——**跳过的症状是全局变量随机值**（链接脚本须提供 _sidata/_sdata/_edata/_sbss/_ebss 类符号）

## 实例化（每芯片必填项）

| 变量 | 取值依据 |
|---|---|
| 指令集档位（M0 Thumb-1 / M4 Thumb-2） | 芯片内核型号 → 决定启动汇编可抄范围 |
| 上下文切换汇编 | 内核移植要求（PSP/PendSV 最低优先级/异常帧）× 指令集档位；M0 正确骨架实例见 fm33lg0 adaptation |
| M0 + musl：musl 侧两处改动 | 操作步骤在 kernel_init §5.1（BUILD.gn M0 排除 + memcpy.c 守卫放行，键 `__ARM_ARCH_6M__`） |
| 外部中断号表 | 芯片 datasheet 中断章节，逐项排布 |
| fault 诊断路径 | 有无 CFSR（M3/M4 读寄存器 / M0 栈回溯，见 validate skill） |
| FPU 使能（M4F） | startup 中 CPACR 段（厂商 SystemInit 常已含）＋ ROM 已开 CPACR 时 target_config.h 显式 `__FPU_USED=1U`（帧契约）＋ 反汇编 ArchTskStackInit 验 `subs r1,#204`（0xCC 帧）确认真重编 |
| .data/.bss 初始化符号 | 链接脚本与 startup 的符号契约（LMA/VMA） |

## 陷阱签名（附表）

| 签名 | 指向 |
|---|---|
| 汇编期 illegal instruction | M0 用了 M4 指令（指令集分级） |
| PC=0xFFFFFFFE（Lockup） | handler 内二次 fault，常见栈帧写越界（异常模型/故障分级） |
| PC=0x10101010/0x11111111 填充值 | 异常帧被上下文切换代码覆盖（stmia 递增写穿 PSP 帧，见异常模型） |
| 全局变量随机值 | startup 未做 .data 拷贝/.bss 清零（ABI/startup 职责） |
| EXC_RETURN 0xFFFFFFF* 值异常 / INVSTATE | 帧损坏或 LR 被改写（异常模型 EXC_RETURN） |
| 中断触发后死机在 `b .` | handler 未定义（NVIC 使能顺序） |
| packed 缓冲区 cast 成自然对齐 struct 指针后访问，偶发 UsageFault/数据错 | 对齐信息丢失——编译器按自然对齐优化（LDM/VLDR 要求对齐）；改 memcpy 或保持 packed 属性传递（内存模型 pack(1) 契约） |
| 某中断之后所有中断错乱 | 向量表缺项错位（向量表规范） |
| M4F 浮点指令 HardFault | CPACR 未使能 FPU（指令集分级 FPU 行） |
| config.h 中 `LOSCFG_ARCH_ARM_VER "armv7-m"`（M4 芯片） | Kconfig ARCH_CORTEX_M4→V7M 映射缺陷——target_config.h #undef+#define 覆盖为 armv7e-m（Kconfig 架构映射缺陷节） |
| musl + M0 编译报 `selected processor does not support 'stmfd/it ...'` | musl libc 缺口——BUILD.gn 加 M0 排除（操作见 kernel_init §5.1） |
| musl + M0 链接报 `undefined reference to 'memcpy'` | musl libc 缺口——BUILD.gn 排除 + 守卫放行（操作见 kernel_init §5.1） |
| 首次任务切换（Swt_Task）PC=0xCACACACA + Task SP=栈顶-0x44 | TaskContext FPU 帧错配——`__FPU_USED` 未定义（指令集分级 FPU 行） |

## 已知例外

- M23/M33（ARMv8-M）：TrustZone 引入，向量表/栈寄存器语义有扩展——本卡不覆盖，需另建卡
- 厂商 remap（如某些 M0 的 VTOR 重映射到 RAM）以芯片手册为准

## 验证

- `grep -E "stmdb|ldmia|\.it\b" <启动汇编>`：M0 目标无输出
- 汇编编译零 error（非法指令汇编期报错）
- 首次任务切换后 R4-R11 与任务初值一致（上下文切换正确性）
- .data/.bss 初始化后全局变量初值正确（grep 或运行时打印核对）

## 实例化偏差记录

（无。架构规范层无芯片偏差；M0 具体实现坑见 fm33lg0 issues）
