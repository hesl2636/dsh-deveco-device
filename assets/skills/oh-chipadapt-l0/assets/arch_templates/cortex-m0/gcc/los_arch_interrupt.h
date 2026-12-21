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

#ifndef _LOS_ARCH_INTERRUPT_H
#define _LOS_ARCH_INTERRUPT_H

#include "los_common_interrupt.h"

#ifdef __cplusplus
#if __cplusplus
extern "C" {
#endif /* __cplusplus */
#endif /* __cplusplus */

#ifndef OS_HWI_PRIO_HIGHEST
#define OS_HWI_PRIO_HIGHEST                   0
#endif

#ifndef OS_HWI_PRIO_LOWEST
#define OS_HWI_PRIO_LOWEST                    3
#endif

/*
 * Cortex-M0 implements only 2 priority bits → 4 priority levels (0-3).
 * No NVIC_SetPriorityGrouping (ARMv7-M only).
 */
#define OS_NVIC_AIRCR_PRIGROUP                7

extern UINT32 _BootVectors[];

#define OS_SYS_VECTOR_CNT                     16
#define OS_VECTOR_CNT                         (OS_SYS_VECTOR_CNT + OS_HWI_MAX_NUM)

#define OS_ERRNO_HWI_NUM_INVALID              LOS_ERRNO_OS_ERROR(LOS_MOD_HWI, 0x00)
#define OS_ERRNO_HWI_PROC_FUNC_NULL           LOS_ERRNO_OS_ERROR(LOS_MOD_HWI, 0x01)
#define OS_ERRNO_HWI_CB_UNAVAILABLE           LOS_ERRNO_OS_ERROR(LOS_MOD_HWI, 0x02)
#define OS_ERRNO_HWI_NO_MEMORY                LOS_ERRNO_OS_ERROR(LOS_MOD_HWI, 0x03)
#define OS_ERRNO_HWI_ALREADY_CREATED          LOS_ERRNO_OS_ERROR(LOS_MOD_HWI, 0x04)
#define OS_ERRNO_HWI_PRIO_INVALID             LOS_ERRNO_OS_ERROR(LOS_MOD_HWI, 0x05)
#define OS_ERRNO_HWI_MODE_INVALID             LOS_ERRNO_OS_ERROR(LOS_MOD_HWI, 0x06)
#define OS_ERRNO_HWI_FASTMODE_ALREADY_CREATED LOS_ERRNO_OS_ERROR(LOS_MOD_HWI, 0x07)
#define OS_ERRNO_HWI_OPS_FUNC_NULL            LOS_ERRNO_OS_ERROR(LOS_MOD_HWI, 0x0c)

#define OS_SYSTICK_CONTROL_REG                0xE000E010
#define OS_SYSTICK_CURRENT_REG                0xE000E018

#define OS_NVIC_PRI_BASE                      0xE000E400
#define OS_NVIC_SETENA_BASE                   0xE000E100
#define OS_NVIC_SETPEND_BASE                  0xE000E200
#define OS_NVIC_INT_ACT_BASE                  0xE000E300
#define OS_NVIC_CLRENA_BASE                   0xE000E180
#define OS_NVIC_INT_CTRL                      0xE000ED04
#define OS_NVIC_VTOR                          0xE000ED08
#define OS_NVIC_AIRCR                         0xE000ED0C
#define OS_NVIC_EXCPRI_BASE                   0xE000ED18

#define OS_EXC_RESET                          1
#define OS_EXC_NMI                            2
#define OS_EXC_HARD_FAULT                     3
/* Cortex-M0 has no MemManage/BusFault/UsageFault/DebugMon */
#define OS_EXC_SVC_CALL                       11
#define OS_EXC_PEND_SV                        14
#define OS_EXC_SYS_TICK                       15

extern VOID HalInterrupt(VOID);
extern VOID Reset_Handler(VOID);
extern VOID HalPendSV(VOID);

#define OS_EXC_MAX_BUF_LEN                  25
#define OS_EXC_MAX_NEST_DEPTH               1
#define OS_EXC_FLAG_NO_FLOAT                0x10000000

#define OS_NVIC_SHCSR                       0xE000ED24
#define OS_NVIC_CCR                         0xE000ED14
#define OS_NVIC_INT_ENABLE_SIZE             0x20
#define OS_NVIC_INT_PRI_SIZE                0xF0
#define OS_NVIC_EXCPRI_SIZE                 0xC
#define OS_NVIC_INT_CTRL_SIZE               4
#define OS_NVIC_SHCSR_SIZE                  4
#define OS_NVIC_INT_PEND_SIZE               OS_NVIC_INT_ACT_SIZE
#define OS_NVIC_INT_ACT_SIZE                OS_NVIC_INT_ENABLE_SIZE

/*
 * Cortex-M0 exception context — no FPU registers.
 * Hardware auto-saves R0-R3, R12, LR, PC, xPSR.
 * Software saves R4-R11 and PRIMASK.
 */
typedef struct TagExcContext {
    UINT32 uwR4;
    UINT32 uwR5;
    UINT32 uwR6;
    UINT32 uwR7;
    UINT32 uwR8;
    UINT32 uwR9;
    UINT32 uwR10;
    UINT32 uwR11;
    UINT32 uwPriMask;
    /* auto save */
    UINT32 uwSP;
    UINT32 uwR0;
    UINT32 uwR1;
    UINT32 uwR2;
    UINT32 uwR3;
    UINT32 uwR12;
    UINT32 uwLR;
    UINT32 uwPC;
    UINT32 uwxPSR;
} EXC_CONTEXT_S;

typedef VOID (*EXC_PROC_FUNC)(UINT32, EXC_CONTEXT_S *);
VOID HalExcHandleEntry(UINT32 excType, UINT32 faultAddr, UINT32 pid, EXC_CONTEXT_S *excBufAddr);
VOID HalExcNMI(VOID);
VOID HalExcHardFault(VOID);
VOID HalExcSvcCall(VOID);
VOID HalHwiInit(VOID);

/* Cortex-M0 has no separate MemManage/BusFault/UsageFault exceptions */
#define OS_EXC_BF_STKERR           1
#define OS_EXC_BF_UNSTKERR         2
#define OS_EXC_BF_IMPRECISERR      3
#define OS_EXC_BF_PRECISERR        4
#define OS_EXC_BF_IBUSERR          5
#define OS_EXC_MF_MSTKERR          6
#define OS_EXC_MF_MUNSTKERR        7
#define OS_EXC_MF_DACCVIOL         8
#define OS_EXC_MF_IACCVIOL         9
#define OS_EXC_UF_DIVBYZERO        10
#define OS_EXC_UF_UNALIGNED        11
#define OS_EXC_UF_NOCP             12
#define OS_EXC_UF_INVPC            13
#define OS_EXC_UF_INVSTATE         14
#define OS_EXC_UF_UNDEFINSTR       15
#define OS_EXC_CAUSE_NMI           16
#define OS_EXC_CAUSE_HARDFAULT     17
#define OS_EXC_CAUSE_TASK_EXIT     18
#define OS_EXC_CAUSE_FATAL_ERR     19
#define OS_EXC_CAUSE_DEBUGEVT      20
#define OS_EXC_CAUSE_VECTBL        21

typedef struct TagExcInfo {
    UINT16 phase;
    UINT16 type;
    UINT32 faultAddr;
    UINT32 thrdPid;
    UINT16 nestCnt;
    UINT16 reserved;
    EXC_CONTEXT_S *context;
} ExcInfo;

extern ExcInfo g_excInfo;
extern UINT32 g_curNestCount;
extern UINT8 g_uwExcTbl[32];

#define MAX_INT_INFO_SIZE       (8 + 0x164)

#ifdef __cplusplus
#if __cplusplus
}
#endif /* __cplusplus */
#endif /* __cplusplus */

#endif /* _LOS_ARCH_INTERRUPT_H */
