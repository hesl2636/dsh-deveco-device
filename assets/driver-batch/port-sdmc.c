/*
 * Copyright (c) 2022-2026 ArtInChip Technology Co., Ltd
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Native (LiteOS-M) rewrite of bsp/artinchip/drv/sdmc/drv_sdmc.c.
 *
 * The vendor SDMC host controller driver was plugged into the RT-Thread mmcsd
 * core through rt_mmcsd_host_ops.  This object keeps the register/DMA/clock
 * sequence of the vendor driver textually unchanged (hal-seq exact mode) and
 * replaces only the OS-facing framework:
 *   - rt_mmcsd_host/cmd/data/req/io_cfg -> native structs in
 *     aic_drv_sdmc_native.h (same field layout and flags);
 *   - host ops request/set_iocfg/enable_sdio_irq -> named C API functions;
 *   - mmcsd_send_cmd/req_complete -> aic_sdmc_native_send_cmd() and the
 *     synchronous return of aic_sdmc_native_request();
 *   - sdio_irq_wakeup / mmcsd_change -> registered notification callbacks;
 *   - INIT_DEVICE_EXPORT(drv_sdmc_init) -> lazy, idempotent init;
 *   - rt_tick_get_millisecond() -> LOS_TickCountGet() (1000 Hz tick = 1 ms);
 *   - rt_free -> free; pr_xxx/LOG_xxx -> plain printf (task context only).
 * The ISR (aic_sdmc_native_irq) prints nothing.
 *
 * drv_sdcard.c (AIC_SDMC1_USING_HOTPLUG) is a small GPIO polling thread: it
 * is folded in at the bottom of this file behind the same configuration
 * macro, using aic_gpio_native_* + LOS_TaskCreate.
 */

#include <string.h>
#include <stdio.h>
#include <stdlib.h>
#include <stdint.h>

#include "aic_core.h"
#include "aic_hal.h"

#include "bouncebuf.h"
#include "hal_sdmc.h"

#include "../../../../kernel/liteos_m/port/aic_los.h"
#include "aic_drv_sdmc_native.h"

#ifdef AIC_SDMC1_USING_HOTPLUG
#include "aic_drv_gpio_native.h"
#endif

#define MSEC_PER_SEC        1000

#define MAX_MMC_DEV_NUM  3
static struct aic_sdmc *g_aic_sdmc_host[MAX_MMC_DEV_NUM] = {NULL};

static uint8_t g_aic_sdmc_native_inited;
static volatile uint32_t sdio_cmd52_done[MAX_MMC_DEV_NUM];

uint32_t aic_sdmc_native_cmd52_done_count(uint32_t id)
{
    return id < MAX_MMC_DEV_NUM ? sdio_cmd52_done[id] : 0;
}

struct aic_sdmc_native_host *aic_sdmc_native_active_host(uint32_t id)
{
    return g_aic_sdmc_native_inited ? aic_sdmc_native_host_get(id) : NULL;
}

/*
 * The vendor included rtdbg/ulog and aic_log, whose LOG_* and pr_* macros
 * expand to rt_kprintf in the KERNEL_RTTHREAD hybrid build.  Use plain printf
 * here.  Every call site is task context; the IRQ handler prints nothing.
 */
#define AIC_SDMC_NATIVE_LOG_I(fmt, ...) printf("[SDMC][I] " fmt, ##__VA_ARGS__)
#define AIC_SDMC_NATIVE_LOG_W(fmt, ...) printf("[SDMC][W] " fmt, ##__VA_ARGS__)
#define AIC_SDMC_NATIVE_LOG_E(fmt, ...) printf("[SDMC][E] " fmt, ##__VA_ARGS__)
#define AIC_SDMC_NATIVE_PR_I(fmt, ...) \
    printf("[I] %s()%d " fmt, __func__, __LINE__, ##__VA_ARGS__)
#define AIC_SDMC_NATIVE_PR_W(fmt, ...) \
    printf("[W] %s()%d " fmt, __func__, __LINE__, ##__VA_ARGS__)
#define AIC_SDMC_NATIVE_PR_E(fmt, ...) \
    printf("[E] %s()%d " fmt, __func__, __LINE__, ##__VA_ARGS__)

/* Forward declaration for the helpers defined before the controller struct. */
struct aic_sdmc;

/* rt_tick_get_millisecond(): tick=1000Hz on d21x, so one LiteOS tick is 1 ms. */
static inline u32 aic_sdmc_native_tick_ms(void)
{
    return (u32)LOS_TickCountGet();
}

/*
 * Posting the HAL's completion semaphore from the ISR.
 *
 * hal_sdmc_init() creates host->complete through aicos_sem_create().  In the
 * KERNEL_RTTHREAD hybrid build that is an rt_semaphore allocated by
 * rt_sem_create(); its 16-bit "reserved" field is the LiteOS sem slot index
 * (see kernel/liteos_m/adapter/rtt2los/rtt2los_ipc.c and los_shim.c).
 * Calling aicos_sem_give() here would inline rt_sem_release() and put an
 * undefined rt_* symbol into this native object, so the plain-C LiteOS shim
 * entry is called directly with that slot index.  No RT-Thread API is called.
 * This layout mirrors the 64-bit RT-Thread rt_semaphore of this build
 * (RT_NAME_MAX is taken from rtconfig.h); it has to be revisited if the
 * kernel form changes to a native LiteOS-M OSAL build.
 */
struct aic_sdmc_native_rt_sem_layout {
    char     name[RT_NAME_MAX];
    uint8_t  type;
    uint8_t  flag;
    void    *list_next;
    void    *list_prev;
    void    *suspend_next;
    void    *suspend_prev;
    uint16_t value;
    uint16_t reserved;
};

extern int lsh_sem_post(unsigned int id);

struct aic_sdmc_pdata {
    ulong base;
    int irq;
    int clk;
    int clk_freq;
    u32 is_sdio;
    u32 is_hotplug;
    u8 id;
    u8 buswidth;
    u8 drv_phase;
    u8 smp_phase;
    u8 data_rate;
};

/**
 * struct aic_sdmc_native_host - native replacement of struct rt_mmcsd_host
 *
 * The fields mirrored here are the ones the vendor host driver and its
 * consumers used (frequency range, OCR mask, capability flags, limits, id,
 * hotplug flag and private_data).  The RT-Thread mutex/semaphore/event/thread
 * members of rt_mmcsd_host are not needed: the native request path is
 * synchronous and callers serialise requests themselves.
 */
struct aic_sdmc_native_host {
    uint32_t  freq_min;
    uint32_t  freq_max;
    struct aic_sdmc_native_io_cfg io_cfg;
    uint32_t  valid_ocr;
    uint32_t  flags;
    uint32_t  max_seg_size;
    uint32_t  max_dma_segs;
    uint32_t  max_blk_size;
    uint32_t  max_blk_count;
    uint32_t  id;
    uint32_t  sd_hotplug;
    void     *private_data;

    /* Native extension: SDIO interrupt notification (was sdio_irq_wakeup()). */
    aic_sdmc_native_notify_t sdio_irq_notify;
    void *sdio_irq_arg;
    /* Native extension: slot-change notification (was mmcsd_change()). */
    aic_sdmc_native_notify_t change_notify;
    void *change_arg;
};

/**
 * struct aic_sdmc - Information about a ArtInChip SDMC host
 *
 * @quirks:     Quick flags - see SDMC_QUIRK_...
 * @caps:       Capabilities - see MMC_MODE_...
 * @sclk_rate:  The rate of SDMC clk in Hz. It's the basis clk for SDMC.
 * @div:        Clock divider value for use by controller
 * @buswidth:   Bus width in bits (8 or 4)
 */
struct aic_sdmc {
    struct aic_sdmc_native_host *rthost;
    struct aic_sdmc_native_req *req;
    struct aic_sdmc_native_cmd *cmd;
    struct aic_sdmc_host host;

    uint32_t *buf;
    u32 clk;
    u32 irq;
    u32 index;
    u32 cid[4];

    unsigned int quirks;
    unsigned int caps;
    unsigned int version;
    unsigned int clock;
    unsigned int sclk_rate;
    unsigned int div;
    int buswidth;
    int ddr_mode;

    /* use fifo mode to read and write data */
    int fifo_mode;

    struct aic_sdmc_pdata *pdata;

    u8 is_enable;
};

static void aic_sdmc_native_sem_post(struct aic_sdmc *host)
{
    struct aic_sdmc_native_rt_sem_layout *sem =
        (struct aic_sdmc_native_rt_sem_layout *)host->host.complete;

    if (sem)
        (void)lsh_sem_post(sem->reserved);
}


static inline int resp_crc_type(struct aic_sdmc_native_cmd *cmd)
{
    u32 type = AIC_SDMC_NATIVE_RESP_TYPE(cmd);

    if ((type == AIC_SDMC_NATIVE_RESP_R1) || (type == AIC_SDMC_NATIVE_RESP_R1B) ||
        (type == AIC_SDMC_NATIVE_RESP_R2) || (type == AIC_SDMC_NATIVE_RESP_R5) ||
        (type == AIC_SDMC_NATIVE_RESP_R6) || (type == AIC_SDMC_NATIVE_RESP_R7))
        return 1;
    else
        return 0;
}

#ifndef AIC_SDMC_IRQ_MODE
static u32 aic_sdmc_get_timeout(struct aic_sdmc *host, const u32 size)
{
    unsigned int timeout;

    timeout = size * 8;
    timeout /= (host->buswidth == 0) ? 1 : (host->buswidth == 1) ? 4 : (host->buswidth == 2) ? 8 : 1;
    timeout *= 10;      /* wait 10 times as long */
    timeout /= (host->clock / MSEC_PER_SEC);
    timeout /= host->ddr_mode ? 2 : 1;
    timeout = (timeout < MSEC_PER_SEC) ? MSEC_PER_SEC : timeout;
    return timeout;
}

static int aic_sdmc_data_transfer(struct aic_sdmc *host,
                                  struct aic_sdmc_native_data *data)
{
    int ret = 0;
    u32 mask, size, total;
    u32 timeout, end, start = aic_sdmc_native_tick_ms();

    total = data->blksize * data->blks;
    timeout = aic_sdmc_get_timeout(host, total);

    size = total / 4;
    for (;;) {
        mask = hal_sdmc_int_stat(&host->host);
        if (mask & (SDMC_DATA_ERR | SDMC_DATA_TOUT)) {
            AIC_SDMC_NATIVE_PR_E("Data error! size %d/%d, mode %s-%s, status 0x%x\n",
                   size * 4, total,
                   host->fifo_mode ? "FIFO" : "IDMA",
                   data->flags == AIC_SDMC_NATIVE_DATA_DIR_READ ? "Read" : "Write", mask);
            ret = -EINVAL;
            break;
        }

        if (host->fifo_mode && size) {
            if (data->flags == AIC_SDMC_NATIVE_DATA_DIR_READ &&
                    (mask & (SDMC_INT_RXDR | SDMC_INT_DAT_DONE)))
                size = hal_sdmc_data_rx(&host->host, (u32 *)data->buf, size);
            else if (data->flags == AIC_SDMC_NATIVE_DATA_DIR_WRITE &&
                     (mask & SDMC_INT_TXDR))
                size = hal_sdmc_data_tx(&host->host, (u32 *)data->buf, size);
        }

        if (mask & SDMC_INT_DAT_DONE) {
            ret = 0;
            break;
        }

        end = aic_sdmc_native_tick_ms();
        if (end - start > timeout) {
            AIC_SDMC_NATIVE_LOG_W("Data timeout %d - %d > %d! size %d/%d, mode %s-%s, status 0x%x\n",
                    end, start,
                    timeout, size * 4, total,
                    host->fifo_mode ? "FIFO" : "IDMA",
                    data->flags == AIC_SDMC_NATIVE_DATA_DIR_READ ? "Read" : "Write", mask);
            data->err = -AIC_SDMC_NATIVE_ETIMEOUT;
            ret = -AIC_SDMC_NATIVE_ETIMEOUT;
            break;
        }
    }

    hal_sdmc_int_clr(&host->host, mask);
    return ret;
}
#endif

static int aic_sdmc_set_transfer_mode(struct aic_sdmc *host,
                                      struct aic_sdmc_native_data *data)
{
    unsigned long mode = SDMC_CMD_DAT_EXP;

    (void)host;
    if (data->flags & AIC_SDMC_NATIVE_DATA_DIR_WRITE)
        mode |= SDMC_CMD_DAT_WR;

    return mode;
}

/*
 * rt_mmcsd_host_ops.request.  Synchronous: returns cmd->err, which also
 * replaces the vendor's mmcsd_req_complete(rthost) wake-up.
 */
int aic_sdmc_native_request(struct aic_sdmc_native_host *rthost,
                            struct aic_sdmc_native_req *req)
{
    struct aic_sdmc *host;
    struct aic_sdmc_native_cmd *cmd;
    struct aic_sdmc_native_data *data;
    s32 ret = 0, flags = 0, i;
    u32 retry = SDMC_TIMEOUT;
    u32 mask;
    u32 timeout = 500;
    u32 start;
    struct bounce_buffer bbstate;

    if (rthost == NULL || req == NULL || req->cmd == NULL)
        return -AIC_SDMC_NATIVE_EINVAL;
    if (aic_sdmc_native_init())
        return -AIC_SDMC_NATIVE_ERROR;

    cmd = req->cmd;
    data = req->data;
    ALLOC_CACHE_ALIGN_BUFFER(struct aic_sdmc_idma_desc, cur_idma,
                             data ? DIV_ROUND_UP(data->blks, 8) : 0);
    start = aic_sdmc_native_tick_ms();

    host = (struct aic_sdmc *)rthost->private_data;
    if (host == NULL)
        return -AIC_SDMC_NATIVE_EINVAL;

    if (cmd->cmd_code != AIC_SDMC_NATIVE_STOP_TRANSMISSION) {
        while (hal_sdmc_is_busy(&host->host)) {
            if (aic_sdmc_native_tick_ms() - start > timeout) {
                AIC_SDMC_NATIVE_PR_W("Data transfer is busy\n");
                cmd->err = -AIC_SDMC_NATIVE_EBUSY;
                goto out;
            }
        }
    }

    const int cccr_read = host->host.is_sdio && !data && cmd->cmd_code == 52 && !cmd->arg;
    hal_sdmc_int_clr(&host->host, cccr_read ? (SDMC_INT_ALL & ~SDMC_INT_FROM_SDIO) : SDMC_INT_ALL);
    if (data) {
    #ifdef AIC_SDMC_IRQ_MODE    /* SDIO card always enable AIC_SDMC_IRQ_MODE */
        host->fifo_mode = 0;
    #else
        if ((data->blksize * data->blks) < 512)
            host->fifo_mode = 1;
        else
            host->fifo_mode = 0;
    #endif

        hal_sdmc_set_blk(&host->host, data->blksize, data->blks);
        hal_sdmc_reset(&host->host, SDMC_HCTRL1_FIFO_RESET);
        if (!host->fifo_mode) {
            ret = hal_sdmc_idma_start(&host->host, data->blksize * data->blks,
                                      data->flags == AIC_SDMC_NATIVE_DATA_DIR_READ,
                                      (u32 *)data->buf, &bbstate);
            if (ret) {
                cmd->err = -AIC_SDMC_NATIVE_ERROR;
                goto out;
            }

            hal_sdmc_idma_prepare(&host->host, data->blksize, data->blks,
                                  cur_idma, bbstate.bounce_buffer);
        } else {
            if (hal_sdmc_get_idma_status(&host->host))
                hal_sdmc_idma_disable(&host->host);
        }
    }

    hal_sdmc_set_arg(&host->host, cmd->arg);
    if (data)
        flags = aic_sdmc_set_transfer_mode(host, data);

    if (cmd->cmd_code == AIC_SDMC_NATIVE_GO_IDLE_STATE)
        flags |= SDMC_CMD_INIT;

    if (cmd->cmd_code == AIC_SDMC_NATIVE_STOP_TRANSMISSION)
        flags |= SDMC_CMD_STOP;
    else
        flags |= SDMC_CMD_PRV_DAT_WAIT;

    if (AIC_SDMC_NATIVE_RESP_TYPE(cmd) != AIC_SDMC_NATIVE_RESP_NONE) {
        flags |= SDMC_CMD_RESP_EXP;
        if (AIC_SDMC_NATIVE_RESP_TYPE(cmd) == AIC_SDMC_NATIVE_RESP_R2)
            flags |= SDMC_CMD_RESP_LEN;
    }

    if (resp_crc_type(cmd))
        flags |= SDMC_CMD_RESP_CRC;

    flags |= (cmd->cmd_code | SDMC_CMD_START | SDMC_CMD_USE_HOLD_REG);
    hal_sdmc_set_cmd(&host->host, flags);

    for (i = 0; i < retry; i++) {
        mask = hal_sdmc_int_stat(&host->host);
        if (mask & SDMC_INT_CMD_DONE) {
            if (cccr_read && rthost->id < MAX_MMC_DEV_NUM &&
                !(mask & (SDMC_INT_RTO | SDMC_INT_RESP_ERR | SDMC_INT_RCRC)))
                ++sdio_cmd52_done[rthost->id];
            if (!data)
                hal_sdmc_int_clr(&host->host, cccr_read ? (mask & ~SDMC_INT_FROM_SDIO) : mask);
            break;
        }
    }

    if (i == retry) {
        AIC_SDMC_NATIVE_LOG_W("CMD%d done timeout.\n", cmd->cmd_code);
        cmd->err = -AIC_SDMC_NATIVE_ETIMEOUT;
        goto out;
    }

    if (mask & SDMC_INT_RTO) {
        cmd->err = -AIC_SDMC_NATIVE_ETIMEOUT;
        goto out;
    } else if (mask & SDMC_INT_RESP_ERR) {
        AIC_SDMC_NATIVE_PR_E("CMD%d Response Error.\n", cmd->cmd_code);
        cmd->err = -AIC_SDMC_NATIVE_EIO;
        goto out;
    } else if (resp_crc_type(cmd) && (mask & SDMC_INT_RCRC)) {
        AIC_SDMC_NATIVE_PR_E("CMD%d Response CRC Error.\n", cmd->cmd_code);
        cmd->err = -AIC_SDMC_NATIVE_EINVAL;
        goto out;
    }

    if (AIC_SDMC_NATIVE_RESP_TYPE(cmd) != AIC_SDMC_NATIVE_RESP_NONE)
        hal_sdmc_get_rsp(&host->host, (u32 *)cmd->resp,
                         AIC_SDMC_NATIVE_RESP_TYPE(cmd) == AIC_SDMC_NATIVE_RESP_R2);

    if (data) {
#ifndef AIC_SDMC_IRQ_MODE
        aic_sdmc_data_transfer(host, data);
        if (!(host->fifo_mode))
            hal_sdmc_idma_stop(&host->host, &bbstate,
                               data->flags == AIC_SDMC_NATIVE_DATA_DIR_READ);
#else
        hal_sdmc_idma_stop(&host->host, &bbstate,data->flags == AIC_SDMC_NATIVE_DATA_DIR_READ);
#endif
    }

out:
    /* Vendor: mmcsd_req_complete(rthost).  Native requests are synchronous. */
    return cmd->err;
}

/* mmcsd_send_cmd(): reset state per attempt and retry while err & retries. */
int aic_sdmc_native_send_cmd(struct aic_sdmc_native_host *host,
                             struct aic_sdmc_native_cmd *cmd, int32_t retries)
{
    struct aic_sdmc_native_req req;

    if (host == NULL || cmd == NULL)
        return -AIC_SDMC_NATIVE_EINVAL;

    memset(&req, 0, sizeof(req));
    memset(cmd->resp, 0, sizeof(cmd->resp));
    cmd->retries = retries;
    req.cmd = cmd;

    do {
        cmd->retries--;
        cmd->err = 0;
        aic_sdmc_native_request(host, &req);
    } while (cmd->err && (cmd->retries > 0));

    return cmd->err;
}

static u32 aic_sdmc_get_best_div(u32 sclk, u32 target_freq)
{
    u32 down, up, f_down, f_up;

    down = sclk / target_freq;
    up = DIV_ROUND_UP(sclk, target_freq);

    f_down = down == 0 ? sclk : sclk / down;
    f_up = up == 0 ? sclk : sclk / up;

    /* Select the closest div parameter */
    if ((f_down - target_freq) < (target_freq - f_up))
        return down;
    return up;
}

static int aic_sdmc_setup_bus(struct aic_sdmc *host, u32 freq)
{
    u32 mux, div, sclk = host->sclk_rate;

    if ((freq == host->clock && host->ddr_mode == 0) || (freq == 0))
        return 0;

    if (sclk == freq) {
        /* bypass mode */
        mux = 1;
        div = 0;
    } else {
        div = aic_sdmc_get_best_div(sclk, freq);

        if (div <= 4) {
            mux = DIV_ROUND_UP(div, 2);
        } else {
            if (div % 8)
                mux = 2;
            else
                mux = 4;
        }
        div /= mux * 2;
        if (div > SDMC_CLKCTRL_DIV_MAX)
            div = SDMC_CLKCTRL_DIV_MAX;
    }

    if (host->ddr_mode) {
        /* ddr mode div must set 0 */
        div = 0;
        mux = aic_sdmc_get_best_div(sclk * 2, freq);
    }

    aic_sdmc_set_ext_clk_mux(&host->host, mux);
    AIC_SDMC_NATIVE_LOG_I("SDMC%d, sclk %d KHz, clk expt %d KHz(act %d KHz), div %d-%d\n",
            host->index, sclk / 1000, freq / 1000,
            div ? sclk / mux / div / 2 / 1000 : sclk / mux / 1000,
            mux, div * 2);

    hal_sdmc_set_div(&host->host, div);
    hal_sdmc_set_cmd(&host->host,
                    SDMC_CMD_PRV_DAT_WAIT | SDMC_CMD_UPD_CLK | SDMC_CMD_START);

    if (hal_sdmc_wait_cmd_started(&host->host))
        return -AIC_SDMC_NATIVE_ETIMEOUT;

    hal_sdmc_clk_enable(&host->host);
    hal_sdmc_set_cmd(&host->host,
                    SDMC_CMD_PRV_DAT_WAIT | SDMC_CMD_UPD_CLK | SDMC_CMD_START);

    if (hal_sdmc_wait_cmd_started(&host->host))
        return -AIC_SDMC_NATIVE_ETIMEOUT;

    host->clock = freq;
    return 0;
}

static int aic_sdmc_init(struct aic_sdmc *host)
{
    if (hal_sdmc_reset(&host->host, SDMC_HCTRL1_RESET_ALL)) {
        AIC_SDMC_NATIVE_PR_E("Failed to reset!\n");
        return -AIC_SDMC_NATIVE_EIO;
    }

    aic_sdmc_setup_bus(host, host->rthost->freq_min);

    hal_sdmc_init(&host->host);
    hal_sdmc_fifo_init(&host->host, &host->host.fifoth_val);
    hal_sdmc_set_phase(&host->host,
                       host->pdata->drv_phase, host->pdata->smp_phase);
    hal_sdmc_clk_enable(&host->host);
    return 0;
}

/* rt_mmcsd_host_ops.set_iocfg. */
int aic_sdmc_native_set_iocfg(struct aic_sdmc_native_host *rthost,
                              const struct aic_sdmc_native_io_cfg *io_cfg)
{
    struct aic_sdmc *host;

    if (rthost == NULL || rthost->private_data == NULL || io_cfg == NULL)
        return -AIC_SDMC_NATIVE_EINVAL;
    if (aic_sdmc_native_init())
        return -AIC_SDMC_NATIVE_ERROR;

    host = (struct aic_sdmc *)rthost->private_data;

    switch (io_cfg->bus_width) {
    case AIC_SDMC_NATIVE_DDR_BUS_WIDTH_8:
        /* host->ddr_mode = 1; */
    case AIC_SDMC_NATIVE_BUS_WIDTH_8:
        host->buswidth = SDMC_CTYPE_8BIT;
        break;
    case AIC_SDMC_NATIVE_DDR_BUS_WIDTH_4:
        host->ddr_mode = 1;
    case AIC_SDMC_NATIVE_BUS_WIDTH_4:
        host->buswidth = SDMC_CTYPE_4BIT;
        break;
    default:
        host->buswidth = SDMC_CTYPE_1BIT;
        break;
    }

    hal_sdmc_set_buswidth(&host->host, host->buswidth);
    hal_sdmc_set_ddrmode(&host->host, host->ddr_mode);

    switch (io_cfg->power_mode) {
    case AIC_SDMC_NATIVE_POWER_UP:
        break;
    case AIC_SDMC_NATIVE_POWER_ON:
        if (!host->is_enable) {
            host->is_enable = 1;
            hal_sdmc_reset(&host->host, SDMC_HCTRL1_RESET_ALL);
            host->clock = 0;
            aic_sdmc_setup_bus(host, io_cfg->clock);
        } else {
            aic_sdmc_setup_bus(host, io_cfg->clock);
        }
        break;
    case AIC_SDMC_NATIVE_POWER_OFF:
        host->is_enable = 0;
        hal_sdmc_clk_disable(&host->host);
        hal_sdmc_set_cmd(&host->host,
                    SDMC_CMD_PRV_DAT_WAIT | SDMC_CMD_UPD_CLK | SDMC_CMD_START);
        break;
    }
    return 0;
}

/* rt_mmcsd_host_ops.enable_sdio_irq. */
int aic_sdmc_native_enable_sdio_irq(struct aic_sdmc_native_host *rthost,
                                    int32_t en)
{
    struct aic_sdmc *host;

    if (rthost == NULL || rthost->private_data == NULL)
        return -AIC_SDMC_NATIVE_EINVAL;
    if (aic_sdmc_native_init())
        return -AIC_SDMC_NATIVE_ERROR;

    host = (struct aic_sdmc *)rthost->private_data;

    hal_sdmc_sdio_irq_enable(&host->host, en);
    return 0;
}

/*
 * SDMC interrupt handler.  Only enable two types of interrupt: SDIO and DTO.
 * ISR context: never print here; SDIO notification goes through the callback.
 */
irqreturn_t aic_sdmc_native_irq(int irq, void *arg)
{
#ifdef AIC_SDMC_IRQ_MODE
    struct aic_sdmc *host = (struct aic_sdmc *)arg;
    u32 stat = 0;

    stat = hal_sdmc_int_stat(&host->host);

    if (stat & SDMC_INT_FROM_SDIO) {
        hal_sdmc_int_clr(&host->host, SDMC_INT_FROM_SDIO);
        if (host->rthost && host->rthost->sdio_irq_notify)
            host->rthost->sdio_irq_notify(host->rthost,
                                          host->rthost->sdio_irq_arg);
    }

    /* Then, check the DMA status */
    if (stat & SDMC_INT_DAT_DONE) {
        hal_sdmc_int_clr(&host->host, SDMC_INT_DAT_DONE);
        hal_sdmc_idma_update_intstat(&host->host);
        aic_sdmc_native_sem_post(host);
    }
#endif
    return IRQ_HANDLED;
}

static void aic_sdmc_native_setup_cfg(struct aic_sdmc_native_host *rthost)
{
    struct aic_sdmc *host = (struct aic_sdmc *)rthost->private_data;

    rthost->freq_min = SDMC_CLOCK_MIN;
    rthost->freq_max = host->sclk_rate;
    rthost->valid_ocr = AIC_SDMC_NATIVE_VDD_32_33 | AIC_SDMC_NATIVE_VDD_33_34;
    rthost->flags = AIC_SDMC_NATIVE_MUTBLKWRITE |
                    AIC_SDMC_NATIVE_SUP_HIGHSPEED |
                    AIC_SDMC_NATIVE_SUP_SDIO_IRQ;

    if (host->pdata->data_rate == SDMC_DDR_MODE)
        rthost->flags |= AIC_SDMC_NATIVE_SUP_HIGHSPEED_DDR;

    if (host->pdata->buswidth == SDMC_CTYPE_4BIT)
        rthost->flags |= AIC_SDMC_NATIVE_BUSWIDTH_4;
    else if (host->pdata->buswidth == SDMC_CTYPE_8BIT)
        rthost->flags |= AIC_SDMC_NATIVE_BUSWIDTH_8;

    rthost->max_seg_size = 4096;
    rthost->max_dma_segs = 256;
    rthost->max_blk_size = 512;
    rthost->max_blk_count = 65535;
}

static int aic_sdmc_native_clk_init(struct aic_sdmc *host)
{
    s32 ret = 0;

    /* First, disable SDMC controller to reset FIFO status */
    hal_clk_disable_assertrst(host->clk);
    hal_clk_disable(host->clk);

    ret = hal_clk_get_freq(hal_clk_get_parent(host->clk));
    hal_clk_set_freq(host->clk, host->pdata->clk_freq);
    host->sclk_rate = hal_clk_get_freq(host->clk) / 2;
    AIC_SDMC_NATIVE_PR_I("SDMC%d sclk: %d KHz, parent clk %d KHz\n",
            host->index, host->sclk_rate / 1000, ret / 1000);

    ret = hal_clk_enable(host->clk);
    if (ret < 0) {
        AIC_SDMC_NATIVE_PR_E("SDMC%d clk enable failed!\n", host->index);
        return -1;
    }

    ret = hal_clk_enable_deassertrst(host->clk);
    if (ret < 0) {
        AIC_SDMC_NATIVE_PR_E("SDMC%d reset deassert failed!\n", host->index);
        return -1;
    }

    return 0;
}

static struct aic_sdmc_pdata sdmc_pdata[] = {
#ifdef AIC_USING_SDMC0
    {
        .id = 0,
        .base = SDMC0_BASE,
        .irq = SDMC0_IRQn,
        .clk = CLK_SDMC0,
#ifdef AIC_SDMC0_BUSWIDTH1
        .buswidth = SDMC_CTYPE_1BIT,
#endif
#ifdef AIC_SDMC0_BUSWIDTH4
        .buswidth = SDMC_CTYPE_4BIT,
#endif
#ifdef AIC_SDMC0_BUSWIDTH8
        .buswidth = SDMC_CTYPE_8BIT,
#endif
#ifdef AIC_SDMC0_IS_SDIO
        .is_sdio = 1,
#endif
        .drv_phase = AIC_SDMC0_DRV_PHASE,
        .smp_phase = AIC_SDMC0_SMP_PHASE,
#ifdef AIC_SDMC0_DDR_MODE
        .data_rate = SDMC_DDR_MODE,
#endif
        .clk_freq = AIC_SDMC0_CLK_FREQ,
    },
#endif
#ifdef AIC_USING_SDMC1
    {
        .id = 1,
        .base = SDMC1_BASE,
        .irq = SDMC1_IRQn,
        .clk = CLK_SDMC1,
#ifdef AIC_SDMC1_BUSWIDTH1
        .buswidth = SDMC_CTYPE_1BIT,
#endif
#ifdef AIC_SDMC1_BUSWIDTH4
        .buswidth = SDMC_CTYPE_4BIT,
#endif
#ifdef AIC_SDMC1_BUSWIDTH8
        .buswidth = SDMC_CTYPE_8BIT,
#endif
#ifdef AIC_SDMC1_IS_SDIO
        .is_sdio = 1,
#endif
#ifdef AIC_SDMC1_USING_HOTPLUG
        .is_hotplug = 1,
#endif
        .drv_phase = AIC_SDMC1_DRV_PHASE,
        .smp_phase = AIC_SDMC1_SMP_PHASE,
        .clk_freq = AIC_SDMC1_CLK_FREQ,
    },
#endif
#ifdef AIC_USING_SDMC2
    {
        .id = 2,
        .base = SDMC2_BASE,
        .irq = SDMC2_IRQn,
        .clk = CLK_SDMC2,
#ifdef AIC_SDMC2_BUSWIDTH1
        .buswidth = SDMC_CTYPE_1BIT,
#endif
#ifdef AIC_SDMC2_BUSWIDTH4
        .buswidth = SDMC_CTYPE_4BIT,
#endif
#ifdef AIC_SDMC2_BUSWIDTH8
        .buswidth = SDMC_CTYPE_8BIT,
#endif
#ifdef AIC_SDMC2_IS_SDIO
        .is_sdio = 1,
#endif
        .drv_phase = AIC_SDMC2_DRV_PHASE,
        .smp_phase = AIC_SDMC2_SMP_PHASE,
        .clk_freq = AIC_SDMC2_CLK_FREQ,
    },
#endif
};

static int aic_sdmc_native_probe(struct aic_sdmc_pdata *pdata)
{
    struct aic_sdmc_native_host *rthost = NULL;
    struct aic_sdmc *host = NULL;

    rthost = malloc(sizeof(struct aic_sdmc_native_host));
    if (!rthost)
        return -1;
    memset(rthost, 0, sizeof(struct aic_sdmc_native_host));

    host = malloc(sizeof(struct aic_sdmc));
    if (!host) {
        AIC_SDMC_NATIVE_PR_E("Failed to malloc(%d)\n", (u32)sizeof(struct aic_sdmc));
        goto err;
    }

    memset(host, 0, sizeof(struct aic_sdmc));
    host->index = pdata->id;
    host->irq = pdata->irq;
    host->clk = pdata->clk;
    host->host.base = (volatile void *)pdata->base;
    host->pdata = pdata;
    if (aic_sdmc_native_clk_init(host) < 0)
        goto err;

    aicos_request_irq(host->irq, aic_sdmc_native_irq, 0, NULL, host);

    host->host.fifoth_val = MSIZE(2) | RX_WMARK(7) | TX_WMARK(8);
    host->host.is_sdio = pdata->is_sdio;
    host->rthost = rthost;
    host->rthost->sd_hotplug = pdata->is_hotplug;
    rthost->id = pdata->id;
    rthost->private_data = host;
    aic_sdmc_native_setup_cfg(rthost);

    aic_sdmc_init(host);
    AIC_SDMC_NATIVE_PR_I("SDMC%d driver loaded\n", pdata->id);

    g_aic_sdmc_host[pdata->id] = host;
    return 0;

err:
    if (host)
        free(host);

    if (rthost)
        free(rthost);

    return -AIC_SDMC_NATIVE_ENOMEM;
}

/* aic_mmcsd_change(id): notify the host change callback when hotplug is on. */
int aic_sdmc_native_change(uint8_t id)
{
    struct aic_sdmc *host;

    if (aic_sdmc_native_init())
        return -AIC_SDMC_NATIVE_ERROR;
    if (id >= MAX_MMC_DEV_NUM || !g_aic_sdmc_host[id] || !g_aic_sdmc_host[id]->rthost)
        return 0;

    host = g_aic_sdmc_host[id];
    if (host->rthost->sd_hotplug && host->rthost->change_notify)
        host->rthost->change_notify(host->rthost, host->rthost->change_arg);
    return 0;
}

void aic_sdmc_native_set_sdio_irq_callback(struct aic_sdmc_native_host *host,
                                           aic_sdmc_native_notify_t cb,
                                           void *arg)
{
    if (!host)
        return;
    host->sdio_irq_notify = cb;
    host->sdio_irq_arg = arg;
}

void aic_sdmc_native_set_change_callback(struct aic_sdmc_native_host *host,
                                         aic_sdmc_native_notify_t cb,
                                         void *arg)
{
    if (!host)
        return;
    host->change_notify = cb;
    host->change_arg = arg;
}

/* Port of bsp/artinchip/drv/sdmc/drv_sdcard.c (only when hotplug is enabled). */
#ifdef AIC_SDMC1_USING_HOTPLUG
#define AIC_SDMC_NATIVE_HOTPLUG_SDMC 1

static VOID *aic_sdmc_native_hotplug_thread(UINT32 parameter)
{
    u8 re_sd_check_pin = 1;
    long sd_check_pin = aic_gpio_native_get(AIC_SDMC1_HOTPLUG_PIN);

    (void)parameter;
    if (sd_check_pin < 0) {
        printf("invalid SD hotplug pin %s\n", AIC_SDMC1_HOTPLUG_PIN);
        return NULL;
    }

    LOS_TaskDelay(500);

    while (1) {
        LOS_TaskDelay(200);
        if (re_sd_check_pin &&
            (re_sd_check_pin = (u8)(aic_gpio_native_read((uint32_t)sd_check_pin) == 0 ? 0 : 1)) == 0) {
            printf("card insertion detected!\n");
            aic_sdmc_native_change(AIC_SDMC_NATIVE_HOTPLUG_SDMC);
        }
        if (!re_sd_check_pin &&
            (re_sd_check_pin = (u8)(aic_gpio_native_read((uint32_t)sd_check_pin) == 0 ? 0 : 1)) != 0) {
            printf("card removal detected!\n");
            aic_sdmc_native_change(AIC_SDMC_NATIVE_HOTPLUG_SDMC);
        }
    }
}

int aic_sdmc_native_hotplug_init(void)
{
    long sd_check_pin;
    TSK_INIT_PARAM_S task_init = {0};
    UINT32 task_id = 0;

    sd_check_pin = aic_gpio_native_get(AIC_SDMC1_HOTPLUG_PIN);
    if (sd_check_pin < 0) {
        printf("invalid SD hotplug pin %s\n", AIC_SDMC1_HOTPLUG_PIN);
        return -1;
    }
    aic_gpio_native_init();
    aic_gpio_native_set_dir((uint32_t)sd_check_pin,
                            AIC_GPIO_MODE_INPUT_PULLUP);

    task_init.pfnTaskEntry = (TSK_ENTRY_FUNC)aic_sdmc_native_hotplug_thread;
    task_init.usTaskPrio = 30;      /* vendor: RT_THREAD_PRIORITY_MAX - 2 */
    task_init.uwStackSize = 2048;
    task_init.pcName = "sd_hotplug_detection";
    LOS_TASK_PARAM_INIT_ARG(task_init, 0);
    if (LOS_TaskCreate(&task_id, &task_init) != LOS_OK) {
        printf("create sd_hotplug_detection thread err!\n");
        return -1;
    }
    return 0;
}
#else
int aic_sdmc_native_hotplug_init(void)
{
    return 0;
}
#endif

/* Lazy, idempotent replacement of INIT_DEVICE_EXPORT(drv_sdmc_init). */
int aic_sdmc_native_init(void)
{
    int i, ret;

    if (g_aic_sdmc_native_inited)
        return 0;

    for (i = 0; i < (int)ARRAY_SIZE(sdmc_pdata); i++) {
        ret = aic_sdmc_native_probe(&sdmc_pdata[i]);
        if (ret)
            return ret;
    }

    g_aic_sdmc_native_inited = 1;
    return 0;
}

struct aic_sdmc_native_host *aic_sdmc_native_host_get(uint32_t id)
{
    if (aic_sdmc_native_init())
        return NULL;
    if (id >= MAX_MMC_DEV_NUM || !g_aic_sdmc_host[id])
        return NULL;
    return g_aic_sdmc_host[id]->rthost;
}

int aic_sdmc_native_get_info(struct aic_sdmc_native_host *host,
                             struct aic_sdmc_native_info *info)
{
    if (host == NULL || info == NULL)
        return -AIC_SDMC_NATIVE_EINVAL;

    info->id = host->id;
    info->freq_min = host->freq_min;
    info->freq_max = host->freq_max;
    info->valid_ocr = host->valid_ocr;
    info->flags = host->flags;
    info->max_seg_size = host->max_seg_size;
    info->max_dma_segs = host->max_dma_segs;
    info->max_blk_size = host->max_blk_size;
    info->max_blk_count = host->max_blk_count;
    return 0;
}
