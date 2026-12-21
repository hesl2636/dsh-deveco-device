/*
 * Copyright (c) 2013-2019 Huawei Technologies Co., Ltd. All rights reserved.
 * Copyright (c) 2020-2024 Huawei Device Co., Ltd. All rights reserved.
 *
 * Redistribution and use in source and binary forms, with or without modification,
 * are permitted provided that the following conditions are met:
 *
 * 1. Redistributions of source code must retain the above copyright notice, this list of
 *    conditions and the following disclaimer.
 *
 * 2. Redistributions in binary form must reproduce the above copyright notice, this list
 *    of the conditions and the following disclaimer in the documentation and/or other materials
 *    provided with the distribution.
 *
 * 3. Neither the name of the copyright holder nor the names of its contributors may be used
 *    to endorse or promote products derived from this software without specific prior written
 *    permission.
 *
 * THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS
 * "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO,
 * THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR
 * PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR
 * CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL,
 * EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO,
 * PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS;
 * OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY,
 * WHETHER IN CONTRACT, STRICT LIABILITY OR TORT (INCLUDING NEGLIGENCE OR
 * OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF
 * ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
 */

/*
 * Cortex-M0 (ARMv6-M) exception handlers.
 *
 * ARMv6-M constraints: STMIA/LDMIA only R0-R7; PUSH/POP only R0-R7+LR/PC;
 * LDR/STR Rt=R0-R7, no negative imm, no shifted reg offset;
 * ADDS/SUBS/CMP/MOVS/LSRS imm only R0-R7; ORRS/TST reg-reg only R0-R7;
 * MOV (register) supports high regs (T1, 16-bit).
 *
 * 上下文判定（对齐上游 kernel_liteos_m PR #1166 的 cortex-m0plus 实现）：
 *   用 EXC_RETURN(LR) bit2 判 PSP / MSP，不再用 g_taskScheduled。
 *   - bit2 = 1：Thread 模式 PSP（任务）——8 字硬件帧在 PSP，需拷到 MSP 拼成连续 EXC_CONTEXT_S；
 *   - bit2 = 0：Handler 模式或 Thread + MSP（init）——帧已在 MSP，无需拷。
 *   原实现的两个坑：① NVIC active 不覆盖 PendSV/SysTick/SVC，且 g_taskScheduled 是 BOOL(0/1)，
 *   按位测试恒不命中 → 任务异常被当 MSP 处理，dump 里 PC/LR 是 handler 栈上的伪帧；
 *   ② NVIC 扫描在保存 R4-R7 之前，会把任务的 R4-R7 写坏。
 *
 * 保存顺序：先保存 R4-R11 / PRIMASK / SP，再扫 NVIC（此后 R4-R7 可自由使用）。
 * EXC_CONTEXT_S = {R4-R11, PRIMASK, SP, R0-R3, R12, LR, PC, xPSR}（软件 10 字 + 硬件 8 字）。
 */

.syntax unified
.arch armv6-m
.thumb

.equ OS_EXC_CAUSE_NMI,        16
.equ OS_EXC_CAUSE_HARDFAULT,  17
.equ FLAG_HWI_ACTIVE,   0x20000
.equ FLAG_NO_FLOAT,     0x10000000
.equ OS_NVIC_ACT_BASE,  0xE000E300

    .section .text
    .thumb

    .type HalExcNMI, %function
    .global HalExcNMI
HalExcNMI:
    .fnstart
    .cantunwind
    movs    r0, #OS_EXC_CAUSE_NMI
    movs    r1, #0
    b       osExcDispatch
    .fnend

    .type HalExcHardFault, %function
    .global HalExcHardFault
HalExcHardFault:
    .fnstart
    .cantunwind
    movs    r0, #OS_EXC_CAUSE_HARDFAULT
    movs    r1, #0
    b       osExcDispatch
    .fnend

    .type HalExcSvcCall, %function
    .global HalExcSvcCall
HalExcSvcCall:
    .fnstart
    .cantunwind
    /* SVC 号 = 返回地址前的 SVC 指令立即数；返回地址在哪个栈由 EXC_RETURN bit2 决定 */
    mov     r2, lr
    movs    r3, #4
    tst     r2, r3
    beq     _svcFromMSP
    mrs     r1, psp
    b       _svcDone
_svcFromMSP:
    mrs     r1, msp
_svcDone:
    ldr     r0, [r1, #24]
    subs    r0, r0, #2
    ldrb    r0, [r0]
    movs    r1, #0
    b       osExcDispatch
    .fnend

    .type osExcDispatch, %function
    .global osExcDispatch
osExcDispatch:
    .fnstart
    .cantunwind

    /* r0 = excType, r1 = faultAddr(0), r2/r3 = 临时 */

    /* ---------- 1) 上下文判定：EXC_RETURN bit2 ---------- */
    mov     r2, lr
    movs    r3, #4
    tst     r2, r3
    bne     _ExcFromTask

    /* ---------- 2a) MSP 上下文（handler / init） ---------- */
    mov     r3, sp                  /* 硬件帧起点 */
    sub     sp, sp, #40
    str     r4, [sp, #0]
    str     r5, [sp, #4]
    str     r6, [sp, #8]
    str     r7, [sp, #12]
    mov     r4, r8
    str     r4, [sp, #16]
    mov     r4, r9
    str     r4, [sp, #20]
    mov     r4, r10
    str     r4, [sp, #24]
    mov     r4, r11
    str     r4, [sp, #28]
    mrs     r4, primask
    str     r4, [sp, #32]
    adds    r3, r3, #32             /* 硬件压栈前的 SP */
    str     r3, [sp, #36]

    /* R4-R7 已保存，可以自由用于 NVIC 扫描 */
    movs    r2, #0                  /* pid 初值 0（非外部中断） */
    ldr     r4, =OS_NVIC_ACT_BASE
    movs    r5, #0
_hwiActiveLoop:
    lsls    r6, r5, #2
    adds    r6, r6, r4
    ldr     r6, [r6]
    cmp     r6, #0
    bne     _hwiActiveFound
    adds    r5, r5, #1
    cmp     r5, #8
    bne     _hwiActiveLoop

    /* 不是外部中断：调度器已启动 ⇒ 系统异常（PendSV/SysTick/SVC/嵌套），打 HWI 标志 */
    ldr     r4, =g_taskScheduled
    ldr     r4, [r4]
    cmp     r4, #1
    bne     _handleEntry
    ldr     r4, =FLAG_HWI_ACTIVE
    orrs    r0, r0, r4
    b       _handleEntry

_hwiActiveFound:
    /* r6 = active 值，r5 = 寄存器索引 */
    movs    r7, #0
_findBit:
    lsrs    r6, r6, #1
    bcs     _bitFound
    adds    r7, r7, #1
    cmp     r7, #32
    bne     _findBit
_bitFound:
    lsls    r5, r5, #5
    adds    r5, r5, r7              /* r5 = IRQ 号 */
    mov     r2, r5                  /* pid = IRQ 号 */
    ldr     r4, =FLAG_HWI_ACTIVE
    orrs    r0, r0, r4
    b       _handleEntry

    /* ---------- 2b) PSP 上下文（任务） ---------- */
_ExcFromTask:
    mrs     r3, psp                 /* 硬件帧起点 */
    /* 一次留出 72B（40 软件 + 32 帧），帧拷到 sp+40 —— 全部落在当前 MSP 以下。
       不要照抄上游"先留 40B、帧写到 sp+40"的写法：那会写到当前 MSP 之上
       （任务用 PSP 时 MSP 停在 _estack，而上游 .stack 常是 RAM 最高段），越界风险。 */
    sub     sp, sp, #72
    str     r4, [sp, #0]
    str     r5, [sp, #4]
    str     r6, [sp, #8]
    str     r7, [sp, #12]
    mov     r4, r8
    str     r4, [sp, #16]
    mov     r4, r9
    str     r4, [sp, #20]
    mov     r4, r10
    str     r4, [sp, #24]
    mov     r4, r11
    str     r4, [sp, #28]
    mrs     r4, primask
    str     r4, [sp, #32]
    mov     r4, r3
    adds    r4, #32                 /* 任务被打断时的 SP */
    str     r4, [sp, #36]

    movs    r2, #0                  /* pid = 0（任务上下文） */

    /* 把 PSP 上的 8 字硬件帧拷到 sp+40：EXC_CONTEXT_S 必须连续，否则 dump 读到 handler 栈 */
    ldmia   r3!, {r4-r7}
    str     r4, [sp, #40]
    str     r5, [sp, #44]
    str     r6, [sp, #48]
    str     r7, [sp, #52]
    ldmia   r3!, {r4-r7}
    str     r4, [sp, #56]
    str     r5, [sp, #60]
    str     r6, [sp, #64]
    str     r7, [sp, #68]

_handleEntry:
    /* HalExcHandleEntry(excType, faultAddr, pid, excBufAddr) */
    ldr     r4, =FLAG_NO_FLOAT
    orrs    r0, r0, r4
    mov     r3, sp                  /* excBufAddr = 上下文起点 */
    cpsid   i
    ldr     r4, =HalExcHandleEntry
    bx      r4

    .fnend

    /* ARMv6-M LDR(literal) 只有 0-1020B 前向范围：字面量池就地落，别留到 .text 末尾 */
    .ltorg
