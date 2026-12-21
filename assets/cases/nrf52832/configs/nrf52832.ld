/* nrf52832 链接脚本快照（提取自适配实测跑通值）
 * 快照语义：与源工程如有出入以源工程为准；完整语境与 port-map 见 ../adaptation/linker_script.md
 */
MEMORY {
    FLASH (rx)  : ORIGIN = 0x00000000, LENGTH = 512K
    RAM   (rwx) : ORIGIN = 0x20000000, LENGTH = 64K
}

_STACK_HEAP_GUARD = 0x800;
_FIXED_HEAP_SIZE = 0xA400;   /* 42K heap（与 target_config.h 的 OS_SYS_MEM_SIZE 同值联动） */
_STACK_SIZE = 0x2000;        /* 8K MSP */
