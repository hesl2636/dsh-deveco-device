/*
 * Copyright (c) 2026 ArtInChip Technology Co., Ltd
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Native (LiteOS-M) SDMC host-controller C API for ArtInChip D21x.
 *
 * Ported from bsp/artinchip/drv/sdmc/drv_sdmc.c.  The RT-Thread mmcsd host
 * framework face used by the vendor driver is replaced by direct C functions:
 *
 *   rt_device_* / mmcsd ops lookup       -> aic_sdmc_native_init() +
 *                                           aic_sdmc_native_host_get()
 *   rt_mmcsd_host_ops.request            -> aic_sdmc_native_request()
 *   mmcsd_send_cmd()                     -> aic_sdmc_native_send_cmd()
 *   rt_mmcsd_host_ops.set_iocfg          -> aic_sdmc_native_set_iocfg()
 *   rt_mmcsd_host_ops.enable_sdio_irq    -> aic_sdmc_native_enable_sdio_irq()
 *   sdio_irq_wakeup()                    -> SDIO IRQ notification callback
 *   mmcsd_change()                       -> card-change notification callback
 *   INIT_DEVICE_EXPORT(drv_sdmc_init)    -> aic_sdmc_native_init()
 *
 * The request / command / data / io_cfg payload layouts and the RESP_* /
 * DATA_* / BUS_WIDTH_* numbers mirror the original mmcsd structures so the
 * controller-facing behaviour is unchanged; no RT-Thread type or header is
 * required.  Card probing, the block device and the SDIO protocol stack are
 * consumers of this host API (not part of this driver).
 */

#ifndef _AIC_DRV_SDMC_NATIVE_H_
#define _AIC_DRV_SDMC_NATIVE_H_

#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/* ---- command/response flags (numeric values identical to mmcsd_core.h) ---- */
#define AIC_SDMC_NATIVE_RESP_MASK        (0xF)
#define AIC_SDMC_NATIVE_RESP_NONE        (0)
#define AIC_SDMC_NATIVE_RESP_R1          (1 << 0)
#define AIC_SDMC_NATIVE_RESP_R1B         (2 << 0)
#define AIC_SDMC_NATIVE_RESP_R2          (3 << 0)
#define AIC_SDMC_NATIVE_RESP_R3          (4 << 0)
#define AIC_SDMC_NATIVE_RESP_R4          (5 << 0)
#define AIC_SDMC_NATIVE_RESP_R6          (6 << 0)
#define AIC_SDMC_NATIVE_RESP_R7          (7 << 0)
#define AIC_SDMC_NATIVE_RESP_R5          (8 << 0)

#define AIC_SDMC_NATIVE_CMD_MASK         (3 << 4)
#define AIC_SDMC_NATIVE_CMD_AC           (0 << 4)
#define AIC_SDMC_NATIVE_CMD_ADTC         (1 << 4)
#define AIC_SDMC_NATIVE_CMD_BC           (2 << 4)
#define AIC_SDMC_NATIVE_CMD_BCR          (3 << 4)
#define AIC_SDMC_NATIVE_RESP_TYPE(cmd)   ((cmd)->flags & AIC_SDMC_NATIVE_RESP_MASK)

/* ---- data direction flags ---- */
#define AIC_SDMC_NATIVE_DATA_DIR_WRITE   (1 << 0)
#define AIC_SDMC_NATIVE_DATA_DIR_READ    (1 << 1)
#define AIC_SDMC_NATIVE_DATA_STREAM      (1 << 2)

/* ---- io_cfg enumerations ---- */
#define AIC_SDMC_NATIVE_BUSMODE_OPENDRAIN 1
#define AIC_SDMC_NATIVE_BUSMODE_PUSHPULL  2
#define AIC_SDMC_NATIVE_CS_IGNORE         0
#define AIC_SDMC_NATIVE_CS_HIGH           1
#define AIC_SDMC_NATIVE_CS_LOW            2
#define AIC_SDMC_NATIVE_POWER_OFF         0
#define AIC_SDMC_NATIVE_POWER_UP          1
#define AIC_SDMC_NATIVE_POWER_ON          2
#define AIC_SDMC_NATIVE_BUS_WIDTH_1       0
#define AIC_SDMC_NATIVE_BUS_WIDTH_4       2
#define AIC_SDMC_NATIVE_BUS_WIDTH_8       3
#define AIC_SDMC_NATIVE_DDR_BUS_WIDTH_4   4
#define AIC_SDMC_NATIVE_DDR_BUS_WIDTH_8   5

/* ---- host capability flags ---- */
#define AIC_SDMC_NATIVE_BUSWIDTH_4         (1 << 0)
#define AIC_SDMC_NATIVE_BUSWIDTH_8         (1 << 1)
#define AIC_SDMC_NATIVE_MUTBLKWRITE        (1 << 2)
#define AIC_SDMC_NATIVE_HOST_IS_SPI        (1 << 3)
#define AIC_SDMC_NATIVE_SUP_SDIO_IRQ       (1 << 4)
#define AIC_SDMC_NATIVE_SUP_HIGHSPEED      (1 << 5)
#define AIC_SDMC_NATIVE_SUP_HIGHSPEED_DDR  (1 << 6)
#define AIC_SDMC_NATIVE_VDD_32_33          (1 << 20)
#define AIC_SDMC_NATIVE_VDD_33_34          (1 << 21)

/* ---- error values returned in cmd->err / data->err (same as RT_* codes) ---- */
#define AIC_SDMC_NATIVE_EOK               0
#define AIC_SDMC_NATIVE_ERROR             1
#define AIC_SDMC_NATIVE_ETIMEOUT          2
#define AIC_SDMC_NATIVE_ENOMEM            5
#define AIC_SDMC_NATIVE_EBUSY             7
#define AIC_SDMC_NATIVE_EIO               8
#define AIC_SDMC_NATIVE_EINVAL            10

/* ---- a few command codes used by the native smoke test ---- */
#define AIC_SDMC_NATIVE_GO_IDLE_STATE     0
#define AIC_SDMC_NATIVE_SD_SEND_IF_COND   8
#define AIC_SDMC_NATIVE_STOP_TRANSMISSION 12
#define AIC_SDMC_NATIVE_SEND_STATUS       13

struct aic_sdmc_native_host;

/* Mirror of struct rt_mmcsd_io_cfg (clock rate / power / bus width). */
struct aic_sdmc_native_io_cfg {
    uint32_t clock;
    uint16_t vdd;
    uint8_t  bus_mode;
    uint8_t  chip_select;
    uint8_t  power_mode;
    uint8_t  bus_width;
};

/* Mirror of struct rt_mmcsd_cmd. */
struct aic_sdmc_native_cmd {
    uint32_t cmd_code;
    uint32_t arg;
    uint32_t resp[4];
    uint32_t flags;
    int32_t  retries;
    int32_t  err;
};

/* Mirror of struct rt_mmcsd_data. */
struct aic_sdmc_native_data {
    uint32_t  blksize;
    uint32_t  blks;
    uint32_t *buf;
    int32_t   err;
    uint32_t  flags;
    uint32_t  bytes_xfered;
};

/* Mirror of struct rt_mmcsd_req. */
struct aic_sdmc_native_req {
    struct aic_sdmc_native_data *data;
    struct aic_sdmc_native_cmd  *cmd;
    struct aic_sdmc_native_cmd  *stop;
};

/* Host configuration snapshot (replaces reading rt_mmcsd_host fields). */
struct aic_sdmc_native_info {
    uint32_t id;
    uint32_t freq_min;
    uint32_t freq_max;
    uint32_t valid_ocr;
    uint32_t flags;
    uint32_t max_seg_size;
    uint32_t max_dma_segs;
    uint32_t max_blk_size;
    uint32_t max_blk_count;
};

/*
 * Notification callback.  Both SDIO-IRQ and card-change notifications run in
 * the context chosen by the caller (the SDIO IRQ notification is invoked from
 * the SDMC IRQ handler): do not print or block there.
 */
typedef void (*aic_sdmc_native_notify_t)(struct aic_sdmc_native_host *host,
                                         void *arg);

/*
 * Lazy, idempotent replacement of INIT_DEVICE_EXPORT(drv_sdmc_init): probe
 * every configured controller (sdmc_pdata[]) once.  Returns 0 on success.
 */
int aic_sdmc_native_init(void);

/* Look up a probed controller by index (0..2); NULL when not configured. */
struct aic_sdmc_native_host *aic_sdmc_native_host_get(uint32_t id);

/* Snapshot of the host configuration (freq range, OCR mask, capabilities). */
int aic_sdmc_native_get_info(struct aic_sdmc_native_host *host,
                             struct aic_sdmc_native_info *info);

/*
 * rt_mmcsd_host_ops.request: execute one request synchronously and return
 * cmd->err.  The caller clears cmd->err before each attempt, exactly like
 * mmcsd_send_request() did; the vendor's mmcsd_req_complete() wake-up is
 * replaced by this synchronous return.
 */
int aic_sdmc_native_request(struct aic_sdmc_native_host *host,
                            struct aic_sdmc_native_req *req);

/*
 * mmcsd_send_cmd(): wrap cmd in a request and retry while cmd->err is set and
 * cmd->retries remains (0 = single attempt, like the original argument).
 */
int aic_sdmc_native_send_cmd(struct aic_sdmc_native_host *host,
                             struct aic_sdmc_native_cmd *cmd, int32_t retries);

/* rt_mmcsd_host_ops.set_iocfg: apply clock / bus width / power settings. */
int aic_sdmc_native_set_iocfg(struct aic_sdmc_native_host *host,
                              const struct aic_sdmc_native_io_cfg *io_cfg);

/* rt_mmcsd_host_ops.enable_sdio_irq: gate the SDIO interrupt notification. */
int aic_sdmc_native_enable_sdio_irq(struct aic_sdmc_native_host *host,
                                    int32_t en);

/* sdio_irq_wakeup() replacement: callback invoked by the SDMC IRQ handler. */
void aic_sdmc_native_set_sdio_irq_callback(struct aic_sdmc_native_host *host,
                                           aic_sdmc_native_notify_t cb,
                                           void *arg);

/*
 * mmcsd_change() replacement: register the "slot changed, probe again"
 * notification.  The native driver has no mmcsd detect thread / mailbox; the
 * consumer performs its own card detection from the callback.
 */
void aic_sdmc_native_set_change_callback(struct aic_sdmc_native_host *host,
                                         aic_sdmc_native_notify_t cb,
                                         void *arg);

/*
 * aic_mmcsd_change(id) replacement used by the hotplug detector: notify the
 * registered change callback when the host has hotplug enabled
 * (sd_hotplug).  Returns 0 when no host exists for id as well.
 */
int aic_sdmc_native_change(uint8_t id);

/*
 * Native port of drv_sdcard.c's hotplug detection thread.  Only available
 * when AIC_SDMC1_USING_HOTPLUG is enabled; starts one LOS task that polls the
 * hotplug pin via aic_gpio_native_read() and calls aic_sdmc_native_change(1).
 */
int aic_sdmc_native_hotplug_init(void);

#ifdef __cplusplus
}
#endif

#endif /* _AIC_DRV_SDMC_NATIVE_H_ */
