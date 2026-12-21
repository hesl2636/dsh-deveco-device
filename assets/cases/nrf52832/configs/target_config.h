/* nrf52832 target_config.h 关键宏快照（64K RAM 档，提取自适配实测跑通值）
 * 快照语义：仅含平台特化宏，与源工程如有出入以源工程为准；取值依据见 ../adaptation/kernel_init.md
 */
#ifndef NRF52832_TARGET_CONFIG_H
#define NRF52832_TARGET_CONFIG_H

#define OS_SYS_CLOCK                                64000000   /* 64MHz（外部 32MHz × 2） */
#define OS_SYS_MEM_SIZE                             0xA400     /* 42K 堆，与链接脚本 _FIXED_HEAP_SIZE 一致 */
#define LOSCFG_PLATFORM_HWI_LIMIT                   39         /* 中断号表项数折算 */
#define LOSCFG_BASE_CORE_TSK_LIMIT                  32
#define LOSCFG_BASE_CORE_TSK_DEFAULT_STACK_SIZE     0x400      /* 默认任务栈 1K */
#define LOSCFG_BASE_CORE_TSK_IDLE_STACK_SIZE        0x200      /* 空闲任务栈 512B */
#define LOSCFG_BASE_CORE_TSK_SWTMR_STACK_SIZE       0x200      /* 软定时器任务栈 512B */
#define LOSCFG_BASE_IPC_SEM_LIMIT                   32
#define LOSCFG_BASE_IPC_MUX_LIMIT                   32
#define LOSCFG_BASE_IPC_QUEUE_LIMIT                 20
#define LOSCFG_BASE_CORE_SWTMR_LIMIT                8

#endif /* NRF52832_TARGET_CONFIG_H */
