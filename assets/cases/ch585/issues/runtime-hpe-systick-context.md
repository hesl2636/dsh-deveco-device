# SW_Handler 关 QingKe HPE 不恢复：首次任务切换后每次 SysTick 摧毁任务寄存器

```yaml
---
signature:
  - "mcause=0x00000003"
  - "__stack_chk_fail"
  - "TaskEntry 从不运行"
  - "WCH-Interrupt-fast"
chip: ch585
phase: runtime
levels: [L0]
task: xts_verify
arch: [risc-v]
sdk_family: [wch-qingke]
layer: sdk-glue
verified_on: ch585
---
```

## 症状

启动序列正常到 `S1: system init done` 后全部静默（探针实证：11 服务注册、7 任务 `THREAD_Create` 返回非 NULL、`SAMGR_StartTaskPool ret=0`，但 `TaskEntry` 零次运行）。加探针后症状随链接布局漂移：

```
=== RISC-V EXCEPTION ===
mcause=0x00000003 [breakpoint]
mepc=0x000235de        ← __stack_chk_fail 的 ebreak
ra=0x00032b28          ← 任意带 -fstack-protector 的 C 函数 epilogue（param FindTrieNode 等）
```

以及：打印函数执行中栈上局部变量 `vals[1]` 被改写为 `a0` 参数值（0x21）；给打印窗口加 `csrrci mstatus,8` 关中断后同段代码完整跑通（中断踩内存实锤）。

## 根因（≤3 行）

1. SDK `los_exc.S` SW_Handler 关 HPE（`csrs 0x804,0x20`）后 mret 前不恢复 → 首次任务切换后 HPE 永久关闭
2. `SysTick_Handler` 用 `interrupt("WCH-Interrupt-fast")` 软件序言仅存 s0/ra，caller-saved 寄存器全靠 HPE 硬件压栈 → HPE 关闭后每次 tick 摧毁被中断任务全部 a0-a7/t0-t6
3. 基线不暴露（S1 后无任务需运行）；XTS 是首个依赖切换后多任务的场景

## 修复（可直接执行）

SDK `arch/WCH/Qingke_V3C/gcc/los_timer.c` 中 `SysTick_Handler`：

```c
-__attribute__((interrupt("WCH-Interrupt-fast")))
+__attribute__((interrupt))
 __attribute__((section(".highcode")))
 void SysTick_Handler(void)
```

## 验证

1. `grep -c 'WCH-Interrupt-fast' <los_timer.c>` → `0`
2. 反汇编序言完整：`riscv64-unknown-elf-objdump -d OHOS_Image | grep -A4 "<SysTick_Handler>:"` → `addi sp,sp,-80` + `sw t0/t1/a0...`（非仅 s0/ra）
3. 上板：日志出现 samgr `Init service ... success`、HILOG 输出恢复、XTS `All the test suites finished!`（ch585 实测 231/231 PASS）

## 预防

QingKe V3/V4（HPE 核）移植必查两项：① `grep -rn "csrs\|csrc 0x804" <SDK arch>` 确认 HPE 开/关成对（WCH SDK SW_Handler 单向关闭是原生行为，勿指望厂商修）；② 所有 `interrupt("WCH-Interrupt-fast")` handler 一律改标准 `interrupt`（性能代价 ~15 寄存器/tick，换取与 HPE 状态解耦）。

**防误修**：① 不要改 `los_exc.S` 在 mret 前 re-enable HPE——硬件 epilogue 会从新任务 sp 弹出垃圾（下方无配对硬件帧），摧毁刚恢复的上下文。② 标准 GCC 把 `fast` 属性当普通函数编译（仅 `-Wattributes` 告警），这**不是**崩溃根因——HPE 开启时普通函数形态经硬件 epilogue 仍能正确返回；勿沿"ret 返回垃圾地址→加 asm wrapper+mret"方向修（wrapper 复刻无软件前奏语义，HPE 被关后同病）。

## 关联

- 残留风险：`unified_interrupt_entry`（外部中断，Startup.S）同样裸依赖 HPE——本产品未启用外部中断（仅 SysTick/SWI，UART 轮询）；启用前须同法处理
