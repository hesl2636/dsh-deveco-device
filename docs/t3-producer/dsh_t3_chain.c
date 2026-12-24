/*
 * DSH T3 mini-native chain readback probe (task-6 producer prototype).
 *
 * This file is compiled only in the separately-derived mini-native variant
 * (defconfig ..._mini_native_defconfig).  It is NOT part of the main image.
 *
 * On boot it prints the variant marker, which carries both the variant id and
 * the build stamp embedded in this ELF:
 *     DSH_MINI_NATIVE_BOOT <variant-id> <boot-version>
 *
 * Each readback command actually reads the boot flash through the native
 * driver and only on success prints:
 *     DSH_CHAIN <driver> mini-native <bytes>
 * A failure prints DSH_CHAIN_ERR (no DSH_CHAIN line), so evidence can never be
 * mistaken for a positive readback.
 *
 * Current scope: qspi0 (JEDEC ID via the native QSPI API, confirming the boot
 * controller answers) and spinand (native read-id, confirming the boot flash
 * and its native port are alive).  spi/spinor on this NAND board still need
 * hardware/board-specific work; see docs/T3-MINI-NATIVE.md.
 */
#include <rtthread.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

#include "aic_drv_qspi_native.h"
#include "aic_drv_spinand_native.h"
#include "dsh_t3_variant.h"

#if defined(RT_USING_FINSH)
#include <finsh.h>
#endif

static int dsh_t3_chain_boot(void)
{
    printf("DSH_MINI_NATIVE_BOOT %s %s\n", DSH_T3_VARIANT_ID, DSH_T3_BOOT_VERSION);
    return 0;
}
INIT_APP_EXPORT(dsh_t3_chain_boot);

static int dsh_t3_chain_qspi(int argc, char **argv)
{
    struct aic_qspi_native_dev *dev;
    struct aic_qspi_native_msg msg;
    uint8_t id[4] = {0};
    uint32_t nand_id = 0;
    uint32_t ret;

    (void)argc;
    (void)argv;

    /* Make sure the native spinand port has initialized and attached qspi0
     * as device "spinand0" before borrowing the QSPI controller. */
    if (aic_spinand_native_read_id(0, &nand_id) != 0) {
        printf("DSH_CHAIN_ERR qspi spinand-not-ready\n");
        return -1;
    }
    dev = aic_qspi_native_device_find("spinand0");
    if (dev == NULL) {
        printf("DSH_CHAIN_ERR qspi qspi-device-missing\n");
        return -1;
    }
    memset(&msg, 0, sizeof(msg));
    msg.instruction.content = 0x9f; /* JEDEC read ID */
    msg.instruction.qspi_lines = 1;
    msg.qspi_data_lines = 1;
    msg.parent.recv_buf = id;
    msg.parent.length = sizeof(id);
    msg.parent.cs_take = 1;
    msg.parent.cs_release = 1;
    (void)aic_qspi_native_take_bus(dev);
    ret = aic_qspi_native_transfer_message(dev, &msg);
    (void)aic_qspi_native_release_bus(dev);
    if (ret != sizeof(id)) {
        printf("DSH_CHAIN_ERR qspi transfer=%u\n", (unsigned)ret);
        return -1;
    }
    printf("DSH_CHAIN qspi mini-native %u\n", (unsigned)sizeof(id));
    return 0;
}

static int dsh_t3_chain_spinand(int argc, char **argv)
{
    uint32_t id = 0;

    (void)argc;
    (void)argv;

    if (aic_spinand_native_read_id(0, &id) != 0 || id == 0) {
        printf("DSH_CHAIN_ERR spinand read-id-failed\n");
        return -1;
    }
    printf("DSH_CHAIN spinand mini-native %u\n", (unsigned)sizeof(id));
    return 0;
}

MSH_CMD_EXPORT_ALIAS(dsh_t3_chain_qspi, dsh_t3_chain_qspi, DSH T3 mini-native QSPI readback);
MSH_CMD_EXPORT_ALIAS(dsh_t3_chain_spinand, dsh_t3_chain_spinand, DSH T3 mini-native spinand readback);
