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
 * Cortex-M0 (ARMv6-M) dispatch — PendSV / context switch / interrupt lock.
 *
 * ARMv6-M ISA constraints (vs ARMv7e-M):
 * - STMIA/LDMIA/PUSH/POP: only R0-R7 (+ LR/PC for PUSH/POP)
 * - LDR/STR: Rt must be R0-R7 (immediate offset), no LDR.W
 * - LDR reg offset: no shift (LDR Rt, [Rn, Rm] only)
 * - ADDS/SUBS/CMP/MOVS/LSRS immediate: only R0-R7
 * - ORRS/TST/ANDS: register-register only, R0-R7
 * - MOV (register): supports high registers (T1 encoding, 16-bit)
 * - No CLZ, no IT/ITE, no MOVW/MOVT, no RBIT
 *
 * Strategy: use R0-R7 for operations; MOV to/from R8-R12/LR via MOV T1.
 * Context save/restore splits R4-R7 (STMIA) from R8-R11 (individual STR/LDR).
 */

.syntax unified
.arch armv6-m
.thumb

.equ    OS_NVIC_INT_CTRL,            0xE000ED04
.equ    OS_NVIC_SYSPRI2,             0xE000ED20
.equ    OS_NVIC_PENDSV_PRI,          0xC0C00000
.equ    OS_NVIC_PENDSVSET,           0x10000000
.equ    OS_CONTROL_KERNEL_MODE,      0x2

    .section .text
    .thumb

    .type HalStartToRun, %function
    .global HalStartToRun
HalStartToRun:
    .fnstart
    .cantunwind

    /* Set PendSV priority to lowest (Cortex-M0: 2 priority bits, 0xC0) */
    ldr     r4, =OS_NVIC_SYSPRI2
    ldr     r5, =OS_NVIC_PENDSV_PRI
    str     r5, [r4]

    /* Set CONTROL to kernel mode (use MSP, privileged) */
    movs    r0, #OS_CONTROL_KERNEL_MODE
    msr     CONTROL, r0
    isb

    /* Load first task: g_losTask.newTask->stackPointer */
    ldr     r1, =g_losTask
    ldr     r0, [r1, #4]         /* r0 = g_losTask.newTask */
    ldr     r0, [r0]             /* r0 = newTask->stackPointer (points to R4) */

    /* Skip R4-R11 + PriMask (9 words = 36 bytes) to reach R0 field */
    adds    r0, r0, #36

    /* Compute top of stack (base + 32) and save in r8 */
    /* ARMv6-M: ldmia with base reg in list + writeback is UNPREDICTABLE */
    mov     r1, r0               /* r1 = base */
    adds    r1, r1, #32          /* r1 = base + 32 = top of stack */
    mov     r8, r1               /* r8 = top of stack (saved in high reg) */
    mov     r1, r0               /* r1 = base again */

    /* Load R0-R3, R12, LR, PC, xPSR via individual LDR */
    /* Load r1 last (it's the base register, LDR Rt,[Rn,#imm] with Rt==Rn is safe) */
    ldr     r0, [r1, #0]         /* r0 = context[0] = uwR0 */
    ldr     r2, [r1, #8]         /* r2 = context[2] = uwR2 */
    ldr     r3, [r1, #12]        /* r3 = context[3] = uwR3 */
    ldr     r4, [r1, #16]        /* r4 = context[4] = uwR12 */
    ldr     r5, [r1, #20]        /* r5 = context[5] = uwLR(ArchSysExit) */
    ldr     r6, [r1, #24]        /* r6 = context[6] = uwPC(OsTaskEntry) */
    ldr     r7, [r1, #28]        /* r7 = context[7] = uwxPSR */
    ldr     r1, [r1, #4]         /* r1 = context[1] = uwR1 (base no longer needed) */

    /* Set PSP from saved top of stack (use r8 directly to preserve R0=uwR0) */
    msr     psp, r8

    /* LR = ArchSysExit (task exit handler), R5 holds it */
    mov     lr, r5               /* MOV supports high reg LR */

    /* Enable interrupts */
    cpsie   i

    /* Branch to OsTaskEntry (R6 holds it) */
    bx      r6

    .fnend

    .type ArchIntLock, %function
    .global ArchIntLock
ArchIntLock:
    .fnstart
    .cantunwind
    mrs     r0, PRIMASK
    cpsid   i
    bx      lr
    .fnend

    .type ArchIntUnLock, %function
    .global ArchIntUnLock
ArchIntUnLock:
    .fnstart
    .cantunwind
    mrs     r0, PRIMASK
    cpsie   i
    bx      lr
    .fnend

    .type ArchIntRestore, %function
    .global ArchIntRestore
ArchIntRestore:
    .fnstart
    .cantunwind
    msr     PRIMASK, r0
    bx      lr
    .fnend

    .type ArchTaskSchedule, %function
    .global ArchTaskSchedule
ArchTaskSchedule:
    .fnstart
    .cantunwind
    ldr     r0, =OS_NVIC_INT_CTRL
    ldr     r1, =OS_NVIC_PENDSVSET
    str     r1, [r0]
    dsb
    bx      lr
    .fnend

    .type HalPendSV, %function
    .global HalPendSV
HalPendSV:
    .fnstart
    .cantunwind

    /* Save PRIMASK to R12, disable interrupts */
    mrs     r12, PRIMASK
    cpsid   i

    /* Save R12(PRIMASK) and LR(EXC_RETURN) to stack, call scheduler */
    /* ARMv6-M: PUSH supports R0-R7+LR, POP supports R0-R7+PC (not LR) */
    /* Use r2/r3 (not r0/r1!) to preserve R0 = OsSchedTaskSwitch return value */
    mov     r2, r12              /* r2 = PRIMASK (MOV high-to-low) */
    mov     r3, lr               /* r3 = EXC_RETURN (MOV high-to-low) */
    push    {r2, r3}             /* save PRIMASK + EXC_RETURN */

    blx     OsSchedTaskSwitch

    pop     {r2, r3}             /* r2 = PRIMASK, r3 = EXC_RETURN */
    mov     lr, r3               /* LR = EXC_RETURN (MOV low-to-high) */
    mov     r12, r2              /* r12 = PRIMASK (MOV low-to-high) */

    /* Check if context switch is needed (R0 = OsSchedTaskSwitch return value) */
    cmp     r0, #0
    bne     TaskContextSwitch
    /* No switch: restore PRIMASK and return */
    msr     PRIMASK, r12
    bx      lr

TaskContextSwitch:
    /* LR = EXC_RETURN (already restored) */
    /* Get PSP (points to auto-saved R0-R3,R12,LR,PC,xPSR) */
    mrs     r0, psp

    /* Save R4-R11 + PRIMASK(R12) to PSP stack */
    /* ARMv6-M: STMIA only R0-R7; split into low + high reg saves */
    subs    r0, r0, #36          /* allocate 9 words (R4-R11 + PriMask) */
    stmia   r0!, {r4-r7}         /* save R4-R7 (4 words) */
    /* Save R8-R11 individually (high regs → MOV to low, then STR) */
    mov     r1, r8               /* MOV high-to-low */
    str     r1, [r0, #0]         /* save R8 */
    mov     r1, r9
    str     r1, [r0, #4]         /* save R9 */
    mov     r1, r10
    str     r1, [r0, #8]         /* save R10 */
    mov     r1, r11
    str     r1, [r0, #12]        /* save R11 */
    mov     r1, r12              /* r1 = PRIMASK */
    str     r1, [r0, #16]        /* save PriMask */
    subs    r0, r0, #16          /* r0 = base+16-16 = base (points to R4) */

    /* Save old task stack pointer */
    ldr     r5, =g_losTask
    ldr     r6, [r5]             /* g_losTask.runTask */
    str     r0, [r6]            /* runTask->stackPointer = r0 */

    /* Load new task */
    ldr     r0, [r5, #4]        /* g_losTask.newTask */
    str     r0, [r5]            /* g_losTask.runTask = newTask */
    ldr     r1, [r0]            /* r1 = newTask->stackPointer (points to R4) */

    /* Restore R4-R11 + PRIMASK(R12) from new task context */
    ldmia   r1!, {r4-r7}        /* restore R4-R7 (4 words) */
    /* Restore R8-R11 individually (LDR to low, MOV to high) */
    ldr     r0, [r1, #0]        /* load R8 value */
    mov     r8, r0              /* MOV low-to-high */
    ldr     r0, [r1, #4]        /* load R9 value */
    mov     r9, r0
    ldr     r0, [r1, #8]        /* load R10 value */
    mov     r10, r0
    ldr     r0, [r1, #12]       /* load R11 value */
    mov     r11, r0
    ldr     r0, [r1, #16]       /* load PriMask value */
    mov     r12, r0             /* r12 = PRIMASK */
    adds    r1, r1, #20         /* r1 = past PriMask (points to R0 field) */

    /* Set PSP to point to auto-saved frame */
    mov     r0, r1              /* MOV any reg */
    msr     psp, r0

    /* Restore PRIMASK from R12 */
    msr     PRIMASK, r12

    /* Return: hardware pops R0-R3,R12,LR,PC,xPSR from PSP */
    bx      lr

    .fnend
