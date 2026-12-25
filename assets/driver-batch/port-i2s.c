/*
 * Copyright (c) 2022-2026, ArtInChip Technology Co., Ltd
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Native LiteOS-M D21x I2S sound driver.
 *
 * Rewrite of bsp/artinchip/drv/i2s/drv_i2s_sound.c.  All hal_i2s_* and
 * hal_dma_* call sites (including both sides of the original #ifdef blocks)
 * are kept in the same text order.  The audio device / ops / data-queue /
 * notification framework is replaced by the aic_i2s_native_* C API.
 */

#include <stdint.h>
#include <stddef.h>
#include <stdio.h>
#include <stdarg.h>
#include <string.h>

#include "aic_core.h"
#include "aic_drv_i2s_native.h"
#include "hal_i2s.h"
#include "codec.h"
#include "../../../../kernel/liteos_m/port/aic_los.h"

#ifndef RT_AUDIO_REPLAY_MP_BLOCK_SIZE
#define RT_AUDIO_REPLAY_MP_BLOCK_SIZE 192
#endif
#ifndef RT_AUDIO_RECORD_PIPE_SIZE
#define RT_AUDIO_RECORD_PIPE_SIZE 2048
#endif

#define TX_FIFO_PERIOD_COUNT        2
#define TX_FIFO_SIZE                (RT_AUDIO_REPLAY_MP_BLOCK_SIZE *\
                                     TX_FIFO_PERIOD_COUNT)
#define RX_FIFO_PERIOD_COUNT        2
#define RX_FIFO_SIZE                (RT_AUDIO_RECORD_PIPE_SIZE *\
                                     RX_FIFO_PERIOD_COUNT)

#define AIC_I2S_NATIVE_CONTAINER_OF(ptr, type, member) \
    ((type *)((char *)(ptr) - offsetof(type, member)))

static uint8_t i2s_tx_fifo[TX_FIFO_SIZE] __attribute__((aligned(64)));
static uint8_t i2s_rx_fifo[RX_FIFO_SIZE] __attribute__((aligned(64)));

/*
 * The original file prints hal_log_err() from three sites, two in task
 * context and one in the DMA-period callback.  Keep the hal_log_err call
 * sites textually unchanged (hal_seq is 1:1) but route the aic_log printf
 * backend through this helper: the ISR occurrence only records an event
 * counter, while task context prints normally.
 */
static volatile int g_aic_i2s_native_in_callback;
static volatile uint32_t g_aic_i2s_native_isr_log_events;

static int aic_i2s_native_log_printf(const char *fmt, ...)
{
    va_list ap;

    if (g_aic_i2s_native_in_callback) {
        g_aic_i2s_native_isr_log_events++;
        return 0;
    }
    va_start(ap, fmt);
    vprintf(fmt, ap);
    va_end(ap);
    return 0;
}

#undef PRINTF_API
#define PRINTF_API aic_i2s_native_log_printf
#undef AIC_LOG_RUN_LVL
#define AIC_LOG_RUN_LVL AIC_LOG_ERR

struct aic_i2s_native_sound
{
    aic_i2s_ctrl i2s;
    struct codec *codec;
    i2s_format_t format;
    uint8_t volume;
    const char *name;
    uint32_t i2s_idx;
    uint8_t record_idx;

    /* Local replay / data-queue accounting (instead of rt_audio_replay). */
    volatile uint16_t replay_queue_len;
    volatile uint16_t replay_write_index;
    volatile uint8_t replay_transfer_mode;

    /* Consumer notification callbacks instead of the rt_audio framework. */
    aic_i2s_native_tx_complete_cb_t tx_complete_cb;
    aic_i2s_native_rx_done_cb_t rx_done_cb;
    void *callback_arg;
    volatile uint32_t tx_complete_count;
    volatile uint32_t rx_done_count;
};

static struct aic_i2s_native_sound snd_dev[] =
{
#ifdef AIC_USING_I2S0
    {
        .name = "i2s0_sound",
        .i2s_idx = 0,
    },
#endif
#ifdef AIC_USING_I2S1
    {
        .name = "i2s1_sound",
        .i2s_idx = 1,
    },
#endif
};

static int g_aic_i2s_native_inited;

static void aic_i2s_native_callback(aic_i2s_ctrl *pi2s, void *arg);

static int aic_i2s_native_check_index(int index)
{
    return (index >= 0 && index < (int)ARRAY_SIZE(snd_dev)) ? 0 : -1;
}

/* Original drv_i2s_sound_init(): rt_audio_ops.init. */
static int aic_i2s_native_device_init_raw(int index)
{
    struct aic_i2s_native_sound *p_snd_dev;
    aic_i2s_ctrl *pi2s;

    if (aic_i2s_native_check_index(index) != 0)
        return -1;

    p_snd_dev = &snd_dev[index];
    pi2s = &p_snd_dev->i2s;

    pi2s->tx_info.buf_info.buf = (void *)i2s_tx_fifo;
    pi2s->tx_info.buf_info.buf_len = TX_FIFO_SIZE;
    pi2s->tx_info.buf_info.period_len = TX_FIFO_SIZE / TX_FIFO_PERIOD_COUNT;

    pi2s->rx_info.buf_info.buf = (void *)i2s_rx_fifo;
    pi2s->rx_info.buf_info.buf_len = RX_FIFO_SIZE;
    pi2s->rx_info.buf_info.period_len = RX_FIFO_SIZE / RX_FIFO_PERIOD_COUNT;

    /* Controller loopback remains independent of a missing external codec.
     * Never call a codec operation through an uninitialised I2C handle. */
    if (p_snd_dev->codec && codec_init(p_snd_dev->codec) != 0)
        p_snd_dev->codec = NULL;

    return 0;
}

/* Original drv_i2s_sound_buffer_info(): rt_audio_ops.buffer_info. */
int aic_i2s_native_buffer_info(int index, struct aic_audio_native_buf_info *info)
{
    struct aic_i2s_native_sound *p_snd_dev;
    aic_i2s_ctrl *pi2s;

    if (aic_i2s_native_init() != 0)
        return -1;
    if (aic_i2s_native_check_index(index) != 0 || !info)
        return -1;

    p_snd_dev = &snd_dev[index];
    pi2s = &p_snd_dev->i2s;

    info->buffer = pi2s->tx_info.buf_info.buf;
    info->block_size = pi2s->tx_info.buf_info.period_len;
    info->block_count = TX_FIFO_PERIOD_COUNT;
    info->total_size = pi2s->tx_info.buf_info.buf_len;
    return 0;
}

int aic_i2s_native_rx_buffer_info(int index, struct aic_audio_native_buf_info *info)
{
    struct aic_i2s_native_sound *p_snd_dev;
    aic_i2s_ctrl *pi2s;

    if (aic_i2s_native_init() != 0)
        return -1;
    if (aic_i2s_native_check_index(index) != 0 || !info)
        return -1;

    p_snd_dev = &snd_dev[index];
    pi2s = &p_snd_dev->i2s;

    info->buffer = pi2s->rx_info.buf_info.buf;
    info->block_size = pi2s->rx_info.buf_info.period_len;
    info->block_count = RX_FIFO_PERIOD_COUNT;
    info->total_size = pi2s->rx_info.buf_info.buf_len;
    return 0;
}

/* Original drv_i2s_sound_start(): rt_audio_ops.start / AUDIO_CTL_START. */
int aic_i2s_native_start(int index, int stream)
{
    struct aic_i2s_native_sound *p_snd_dev;
    aic_i2s_ctrl *pi2s;
    i2s_format_t *pformat;

    if (aic_i2s_native_init() != 0)
        return -1;
    if (aic_i2s_native_check_index(index) != 0)
        return -1;

    p_snd_dev = &snd_dev[index];
    if (!p_snd_dev->codec) return -1;
    pi2s = &p_snd_dev->i2s;
    pformat = &p_snd_dev->format;

    if (!p_snd_dev->replay_transfer_mode)
        hal_i2s_attach_callback(pi2s, aic_i2s_native_callback, NULL);

    if (stream == AIC_AUDIO_NATIVE_STREAM_REPLAY)
    {
        aic_i2s_native_tx_complete(index);
        if (!p_snd_dev->replay_transfer_mode) {
            hal_i2s_playback_start(pi2s, pformat);
        }
        codec_start(p_snd_dev->codec, I2S_STREAM_PLAYBACK);
        /* for debug */
        // codec_dump_reg(p_snd_dev->codec);
        /* Enable PA */
#ifdef AIC_I2S_CODEC_PA_ENABLE_HIGH
        codec_pa_power(p_snd_dev->codec, 1);
#else
        codec_pa_power(p_snd_dev->codec, 0);
#endif
    }
    else if (stream == AIC_AUDIO_NATIVE_STREAM_RECORD)
    {
        /* May be need to do something for future */
    }
    else
    {
        hal_log_err("stream error\n");
        return -1;
    }

    return 0;
}

/* Original drv_i2s_sound_stop(): rt_audio_ops.stop / AUDIO_CTL_STOP. */
int aic_i2s_native_stop(int index, int stream)
{
    struct aic_i2s_native_sound *p_snd_dev;
    aic_i2s_ctrl *pi2s;

    if (aic_i2s_native_init() != 0)
        return -1;
    if (aic_i2s_native_check_index(index) != 0)
        return -1;

    p_snd_dev = &snd_dev[index];
    pi2s = &p_snd_dev->i2s;

    if (!p_snd_dev->codec) return -1;
    if (stream == AIC_AUDIO_NATIVE_STREAM_REPLAY)
    {
        /* Disable PA first */
#ifdef AIC_I2S_CODEC_PA_ENABLE_HIGH
        codec_pa_power(p_snd_dev->codec, 0);
#else
        codec_pa_power(p_snd_dev->codec, 1);
#endif
        hal_i2s_playback_stop(pi2s);
    }
    else if (stream == AIC_AUDIO_NATIVE_STREAM_RECORD)
    {
        hal_i2s_record_stop(pi2s);
    }
    else
    {
        hal_log_err("stream error\n");
        return -1;
    }

    return 0;
}

/* Original drv_i2s_sound_configure(): rt_audio_ops.configure. */
int aic_i2s_native_configure(int index, struct aic_audio_native_caps *caps)
{
    int ret = 0;
    struct aic_i2s_native_sound *p_snd_dev;
    aic_i2s_ctrl *pi2s;
    i2s_format_t *pformat;
    struct codec *codec;
    uint32_t volume;

    if (aic_i2s_native_init() != 0)
        return -1;
    if (aic_i2s_native_check_index(index) != 0 || !caps)
        return -1;

    p_snd_dev = &snd_dev[index];
    if (!p_snd_dev->codec) return -1;
    pi2s = &p_snd_dev->i2s;
    pformat = &p_snd_dev->format;
    codec = p_snd_dev->codec;

    switch (caps->main_type)
    {
    case AIC_AUDIO_NATIVE_TYPE_MIXER:
    {
        switch (caps->sub_type)
        {
        case AIC_AUDIO_NATIVE_MIXER_VOLUME:
            volume = (uint32_t)caps->udata.value;
            codec_set_volume(codec, (uint8_t)volume);
            p_snd_dev->volume = (uint8_t)volume;
            break;

        case AIC_AUDIO_NATIVE_MIXER_EXTEND:
            p_snd_dev->replay_transfer_mode = (uint8_t)caps->udata.value;
            break;

        default:
            ret = -1;
            break;
        }

        break;
    }

    case AIC_AUDIO_NATIVE_TYPE_OUTPUT:
    case AIC_AUDIO_NATIVE_TYPE_INPUT:
    {
        if (caps->main_type == AIC_AUDIO_NATIVE_TYPE_OUTPUT)
            pformat->stream = I2S_STREAM_PLAYBACK;
        else if (caps->main_type == AIC_AUDIO_NATIVE_TYPE_INPUT)
            pformat->stream = I2S_STREAM_RECORD;
        pformat->mclk_nfs = AIC_I2S_CODEC_MCLK_NFS;
        pformat->sclk_nfs = AIC_I2S_CODEC_SCLK_NFS;
        pformat->protocol = I2S_PROTOCOL_I2S;
        pformat->polarity = I2S_LEFT_POLARITY_LOW;

        hal_i2s_protocol_select(pi2s, pformat->protocol);
        hal_i2s_polarity_set(pi2s, pformat->polarity);
        codec_set_protocol(codec, pformat);
        codec_set_polarity(codec, pformat);

        switch (caps->sub_type)
        {
        case AIC_AUDIO_NATIVE_DSP_PARAM:
            pformat->rate = caps->udata.config.samplerate;
            pformat->channel = caps->udata.config.channels;
            pformat->width = caps->udata.config.samplebits;
            pformat->slot_width = caps->udata.config.samplebits;

            /* Configure channel */
            hal_i2s_channel_select(pi2s, pformat->channel, pformat->stream);
            codec_set_channel(codec, pformat);
            /* Configure samplebits */
            hal_i2s_sample_width_select(pi2s, pformat->width);
            hal_i2s_slot_width_select(pi2s, pformat->slot_width);
            codec_set_sample_width(codec, pformat);
            /* Configure sample rate */
            hal_i2s_mclk_set(pi2s, pformat->rate, pformat->mclk_nfs);
            hal_i2s_sclk_set(pi2s, pformat->rate, pformat->sclk_nfs);
            codec_set_mclk(codec, pformat);
            codec_set_sclk(codec, pformat);

            printf("set samplerate %d, channel: %d, samplebits: %d\n",
                   pformat->rate, pformat->channel, pformat->width);
            break;

        case AIC_AUDIO_NATIVE_DSP_SAMPLERATE:
            pformat->rate = caps->udata.config.samplerate;

            /* Configure sample rate */
            hal_i2s_mclk_set(pi2s, pformat->rate, pformat->mclk_nfs);
            hal_i2s_sclk_set(pi2s, pformat->rate, pformat->sclk_nfs);
            codec_set_mclk(codec, pformat);
            codec_set_sclk(codec, pformat);

            printf("set samplerate %d\n", pformat->rate);
            break;

        case AIC_AUDIO_NATIVE_DSP_CHANNELS:
            pformat->channel = caps->udata.config.channels;

            hal_i2s_channel_select(pi2s, pformat->channel, pformat->stream);
            codec_set_channel(codec, pformat);

            printf("set channel: %d\n", pformat->channel);
            break;

        case AIC_AUDIO_NATIVE_DSP_SAMPLEBITS:
            pformat->width = caps->udata.config.samplebits;
            /* Configure samplebits */
            hal_i2s_sample_width_select(pi2s, pformat->width);
            hal_i2s_slot_width_select(pi2s, pformat->slot_width);
            codec_set_sample_width(codec, pformat);

            printf("set samplebits: %d\n", pformat->width);
            break;

        default:
            ret = -1;
        }

        if (caps->main_type == AIC_AUDIO_NATIVE_TYPE_INPUT)
        {
            hal_i2s_record_start(pi2s, pformat);
            codec_start(codec, I2S_STREAM_RECORD);
            /* for debug */
            //codec_dump_reg(codec);
        }

        break;
    }

    default:
        break;
    }

    return ret;
}

/* Original drv_i2s_sound_getcaps(): rt_audio_ops.getcaps. */
int aic_i2s_native_getcaps(int index, struct aic_audio_native_caps *caps)
{
    int ret = 0;
    struct aic_i2s_native_sound *p_snd_dev;
    i2s_format_t *pformat;

    if (aic_i2s_native_init() != 0)
        return -1;
    if (aic_i2s_native_check_index(index) != 0 || !caps)
        return -1;

    p_snd_dev = &snd_dev[index];
    pformat = &p_snd_dev->format;

    switch (caps->main_type)
    {
    case AIC_AUDIO_NATIVE_TYPE_QUERY:
    {
        switch (caps->sub_type)
        {
        case AIC_AUDIO_NATIVE_TYPE_QUERY:
            caps->udata.mask = AIC_AUDIO_NATIVE_TYPE_OUTPUT | AIC_AUDIO_NATIVE_TYPE_MIXER;
            break;

        default:
            ret = -1;
            break;
        }

        break;
    }

    case AIC_AUDIO_NATIVE_TYPE_OUTPUT:
    case AIC_AUDIO_NATIVE_TYPE_INPUT:
    {
        switch (caps->sub_type)
        {
        case AIC_AUDIO_NATIVE_DSP_PARAM:
            caps->udata.config.samplerate = pformat->rate;
            caps->udata.config.channels = pformat->channel;
            caps->udata.config.samplebits = pformat->width;
            break;

        case AIC_AUDIO_NATIVE_DSP_SAMPLERATE:
            caps->udata.config.samplerate = pformat->rate;
            break;

        case AIC_AUDIO_NATIVE_DSP_CHANNELS:
            caps->udata.config.channels = pformat->channel;
            break;

        case AIC_AUDIO_NATIVE_DSP_SAMPLEBITS:
            caps->udata.config.samplebits = pformat->width;
            break;

        default:
            ret = -1;
            break;
        }

        break;
    }

    case AIC_AUDIO_NATIVE_TYPE_MIXER:
    {
        switch (caps->sub_type)
        {
        case AIC_AUDIO_NATIVE_MIXER_QUERY:
            caps->udata.mask = AIC_AUDIO_NATIVE_MIXER_VOLUME;
            break;

        case AIC_AUDIO_NATIVE_MIXER_VOLUME:
            caps->udata.value = p_snd_dev->volume;
            break;

        case AIC_AUDIO_NATIVE_MIXER_EXTEND:
            caps->udata.value = p_snd_dev->replay_transfer_mode;
            break;

        default:
            ret = -1;
            break;
        }

        break;
    }

    default:
        ret = -1;
        break;
    }

    return ret;
}

/* Original drv_i2s_sound_callback(): runs in DMA IRQ context, no printing. */
static void aic_i2s_native_callback(aic_i2s_ctrl *pi2s, void *arg)
{
    uint32_t event = (uint32_t)(uintptr_t)arg;
    struct aic_i2s_native_sound *p_snd_dev;
    int index;
    uint32_t period_len = 0;

    (void)arg;

    p_snd_dev = AIC_I2S_NATIVE_CONTAINER_OF(pi2s, struct aic_i2s_native_sound, i2s);
    index = (int)(p_snd_dev - snd_dev);

    g_aic_i2s_native_in_callback = 1;

    switch (event)
    {
    case I2S_TX_PERIOD_INT:
        aic_i2s_native_tx_complete(index);
        aicos_dcache_clean_range((void *)i2s_tx_fifo, TX_FIFO_SIZE);
        break;

    case I2S_RX_PERIOD_INT:
        aicos_dcache_invalid_range((void *)i2s_rx_fifo, RX_FIFO_SIZE);
        period_len = pi2s->rx_info.buf_info.period_len;
        if (!p_snd_dev->record_idx)
        {
            aic_i2s_native_rx_done(index, &i2s_rx_fifo[0], period_len);
            p_snd_dev->record_idx = 1;
        }
        else
        {
            aic_i2s_native_rx_done(index, &i2s_rx_fifo[period_len], period_len);
            p_snd_dev->record_idx = 0;
        }
        break;

    default:
        hal_log_err("not support event\n");
        break;
    }

    g_aic_i2s_native_in_callback = 0;
}

/* Get the queued space for playback (original drv_i2s_sound_get_playback_avail). */
uint32_t aic_i2s_native_get_playback_avail(int index)
{
    uint16_t data_queue_item;
    u32 dma_pos;
    struct aic_i2s_native_sound *p_snd_dev;
    aic_i2s_ctrl *pi2s;
    uint32_t cache_in_tx_buf, cache_in_data_queue, cache_in_mempool;

    if (aic_i2s_native_init() != 0)
        return 0;
    if (aic_i2s_native_check_index(index) != 0)
        return 0;

    p_snd_dev = &snd_dev[index];
    pi2s = &p_snd_dev->i2s;

    data_queue_item = p_snd_dev->replay_queue_len;

    hal_dma_chan_tx_status(pi2s->tx_info.dma_chan, &dma_pos);

    cache_in_data_queue = RT_AUDIO_REPLAY_MP_BLOCK_SIZE * data_queue_item;
    cache_in_mempool = p_snd_dev->replay_write_index;
    cache_in_tx_buf = TX_FIFO_SIZE -
                      (pi2s->tx_info.buf_info.period_len - dma_pos);

    return cache_in_data_queue + cache_in_mempool + cache_in_tx_buf;
}

/* Original drv_i2s_sound_pause(): rt_audio_ops.pause. */
int aic_i2s_native_pause(int index, int enable)
{
    struct aic_i2s_native_sound *p_snd_dev;
    aic_i2s_ctrl *pi2s;

    if (aic_i2s_native_init() != 0)
        return -1;
    if (aic_i2s_native_check_index(index) != 0)
        return -1;

    p_snd_dev = &snd_dev[index];
    pi2s = &p_snd_dev->i2s;

    if (enable)
        hal_dma_chan_pause(pi2s->tx_info.dma_chan);
    else
        hal_dma_chan_resume(pi2s->tx_info.dma_chan);

    return 0;
}

/* Original drv_i2s_sound_direct_transfer(): rt_audio_ops.direct_transfer. */
void aic_i2s_native_direct_transfer(int index)
{
    struct aic_i2s_native_sound *p_snd_dev;
    aic_i2s_ctrl *pi2s;
    i2s_format_t *pformat;

    if (aic_i2s_native_init() != 0)
        return;
    if (aic_i2s_native_check_index(index) != 0)
        return;

    p_snd_dev = &snd_dev[index];
    pi2s = &p_snd_dev->i2s;
    pformat = &p_snd_dev->format;

    hal_i2s_playback_start_single(pi2s, pformat);
}

/*
 * Original rt_hw_i2s_sound_init() / INIT_DEVICE_EXPORT -> lazy idempotent
 * aic_i2s_native_init().  hal_i2s_init() is still the last hal_* call site.
 */
int aic_i2s_native_init(void)
{
    int ret = 0;
    int i;

    if (g_aic_i2s_native_inited)
        return 0;

    for (i = 0; i < (int)ARRAY_SIZE(snd_dev); i++)
    {
        if (hal_i2s_init(&snd_dev[i].i2s, snd_dev[i].i2s_idx)) return -1;

        snd_dev[i].record_idx = 0;
        snd_dev[i].codec = register_codec;

        /* Original rt_audio_register(): make the local device ready and
         * perform the later rt_audio_ops.init / buffer_info work now. */
        snd_dev[i].replay_queue_len = 0;
        snd_dev[i].replay_write_index = 0;
        snd_dev[i].replay_transfer_mode = 0;
        ret = aic_i2s_native_device_init_raw(i);
        if (ret != 0)
            return ret;
    }

    g_aic_i2s_native_inited = 1;
    return ret;
}

int aic_i2s_native_count(void)
{
    return (int)ARRAY_SIZE(snd_dev);
}

const char *aic_i2s_native_name(int index)
{
    if (aic_i2s_native_check_index(index) != 0)
        return NULL;
    return snd_dev[index].name;
}

int aic_i2s_native_find(const char *name)
{
    if (!name)
        return -1;
    for (int i = 0; i < (int)ARRAY_SIZE(snd_dev); i++) {
        if (snd_dev[i].name && strcmp(snd_dev[i].name, name) == 0)
            return i;
    }
    return -1;
}

/* Public wrapper for the original rt_audio_ops.init. */
int aic_i2s_native_device_init(int index)
{
    if (aic_i2s_native_init() != 0)
        return -1;
    return aic_i2s_native_device_init_raw(index);
}

/* ISR-safe replacements of rt_audio_tx_complete / rt_audio_rx_done. */
void aic_i2s_native_tx_complete(int index)
{
    struct aic_i2s_native_sound *p_snd_dev;

    if (aic_i2s_native_check_index(index) != 0)
        return;
    p_snd_dev = &snd_dev[index];
    p_snd_dev->tx_complete_count++;
    if (p_snd_dev->tx_complete_cb)
        p_snd_dev->tx_complete_cb(index, p_snd_dev->callback_arg);
}

void aic_i2s_native_rx_done(int index, uint8_t *pbuf, uint32_t len)
{
    struct aic_i2s_native_sound *p_snd_dev;

    if (aic_i2s_native_check_index(index) != 0)
        return;
    p_snd_dev = &snd_dev[index];
    p_snd_dev->rx_done_count++;
    if (p_snd_dev->rx_done_cb)
        p_snd_dev->rx_done_cb(index, pbuf, len, p_snd_dev->callback_arg);
}

void aic_i2s_native_set_callbacks(int index,
                                  aic_i2s_native_tx_complete_cb_t tx_cb,
                                  aic_i2s_native_rx_done_cb_t rx_cb,
                                  void *arg)
{
    if (aic_i2s_native_check_index(index) != 0)
        return;
    snd_dev[index].tx_complete_cb = tx_cb;
    snd_dev[index].rx_done_cb = rx_cb;
    snd_dev[index].callback_arg = arg;
}

uint32_t aic_i2s_native_tx_complete_count(int index)
{
    if (aic_i2s_native_check_index(index) != 0)
        return 0;
    return snd_dev[index].tx_complete_count;
}

uint32_t aic_i2s_native_rx_done_count(int index)
{
    if (aic_i2s_native_check_index(index) != 0)
        return 0;
    return snd_dev[index].rx_done_count;
}

/* Local replay data-queue accounting API (no rt_data_queue). */
void aic_i2s_native_replay_set_transfer_mode(int index, uint8_t mode)
{
    if (aic_i2s_native_check_index(index) != 0)
        return;
    snd_dev[index].replay_transfer_mode = mode;
}

uint8_t aic_i2s_native_replay_get_transfer_mode(int index)
{
    if (aic_i2s_native_check_index(index) != 0)
        return 0;
    return snd_dev[index].replay_transfer_mode;
}

void aic_i2s_native_replay_set_queue_len(int index, uint16_t len)
{
    if (aic_i2s_native_check_index(index) != 0)
        return;
    snd_dev[index].replay_queue_len = len;
}

uint16_t aic_i2s_native_replay_get_queue_len(int index)
{
    if (aic_i2s_native_check_index(index) != 0)
        return 0;
    return snd_dev[index].replay_queue_len;
}

void aic_i2s_native_replay_set_write_index(int index, uint16_t index_val)
{
    if (aic_i2s_native_check_index(index) != 0)
        return;
    snd_dev[index].replay_write_index = index_val;
}

uint16_t aic_i2s_native_replay_get_write_index(int index)
{
    if (aic_i2s_native_check_index(index) != 0)
        return 0;
    return snd_dev[index].replay_write_index;
}
