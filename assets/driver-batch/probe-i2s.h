/* One bounded RX period after priming the FIFO, with a known stereo pattern. */
#include "aic_core.h"
#include "hal_i2s.h"
#include "aic_drv_i2s_native.h"
#include "../../../kernel/liteos_m/port/aic_los.h"
#include <string.h>
extern aic_i2s_ctrl *aic_i2s_native_loop_acquire(int, i2s_callback *);
static volatile unsigned long dsh_i2s_rx_events, dsh_i2s_digest;
static volatile unsigned dsh_i2s_period;
static uint32_t dsh_i2s_tx[512] __attribute__((aligned(64)));
static uint32_t dsh_i2s_rx[512] __attribute__((aligned(64)));
static const u32 dsh_i2s_regs[] = {
    I2S_CTL_REG, I2S_FMT0_REG, I2S_FMT1_REG, I2S_FCTL_REG, I2S_INT_REG,
    I2S_CLKD_REG, I2S_CHCFG_REG, I2S_TXCHSEL_REG, I2S_TXCHMAP0_REG,
    I2S_TXCHMAP1_REG, I2S_RXCHSEL_REG, I2S_RXCHMAP0_REG, I2S_RXCHMAP1_REG
};
static u32 dsh_i2s_saved[sizeof(dsh_i2s_regs)/sizeof(u32)];

static int dsh_i2s_prepare(aic_i2s_ctrl *c, i2s_format_t *fmt)
{
    if (!c || !c->tx_info.buf_info.buf || !c->rx_info.buf_info.buf ||
        c->rx_info.buf_info.period_len < 128 || c->tx_info.buf_info.buf_len < 128 ||
        c->tx_info.buf_info.buf_len % 32 ||
        (readl(c->reg_base + I2S_CTL_REG) & (I2S_CTL_TXEN | I2S_CTL_RXEN))) return -1;
    for (unsigned i = 0; i < sizeof(dsh_i2s_regs)/sizeof(u32); ++i)
        dsh_i2s_saved[i] = readl(c->reg_base + dsh_i2s_regs[i]);
    dsh_i2s_rx_events = dsh_i2s_digest = dsh_i2s_period = 0;
    uint32_t *words = (uint32_t *)c->tx_info.buf_info.buf;
    for (unsigned i = 0; i < c->tx_info.buf_info.buf_len / 4; ++i)
        words[i] = 0x12540000U + ((i & 7) << 16);
    memset(c->rx_info.buf_info.buf, 0, c->rx_info.buf_info.buf_len);
    aicos_dcache_clean_range(c->rx_info.buf_info.buf, c->rx_info.buf_info.buf_len);
    aicos_dcache_clean_range(c->tx_info.buf_info.buf, c->tx_info.buf_info.buf_len);
    fmt->mode = I2S_MODE_MASTER;
    fmt->protocol = I2S_PROTOCOL_I2S;
    fmt->polarity = I2S_LEFT_POLARITY_LOW;
    fmt->rate = I2S_SAMPLE_RATE_48000;
    fmt->width = fmt->slot_width = I2S_SAMPLE_WIDTH_32BIT;
    fmt->channel = I2S_TDM_CHANNEL_2;
    fmt->sclk_nfs = 64;
    fmt->mclk_nfs = 256;
    c->tx_info.dma_chan = c->rx_info.dma_chan = NULL;
    return 0;
}

static int dsh_i2s_format(aic_i2s_ctrl *c, i2s_format_t *fmt)
{
    hal_i2s_enable_loopback(c);
    fmt->stream = I2S_STREAM_PLAYBACK;
    if (hal_i2s_set_format(c, fmt)) return -1;
    fmt->stream = I2S_STREAM_RECORD;
    return hal_i2s_set_format(c, fmt);
}

static void dsh_i2s_stop(aic_i2s_ctrl *c)
{
    hal_i2s_detach_callback(c);
    if (c->tx_info.dma_chan) hal_i2s_playback_stop(c);
    if (c->rx_info.dma_chan) hal_i2s_record_stop(c);
    c->tx_info.dma_chan = c->rx_info.dma_chan = NULL;
    for (int i = (int)(sizeof(dsh_i2s_regs)/sizeof(u32)) - 1; i >= 0; --i)
        writel(dsh_i2s_saved[i], c->reg_base + dsh_i2s_regs[i]);
}

/* Compare a complete block, allowing the RX stream to start at a different
 * word in the repeating pattern. Only the first matching DMA interrupt wins. */
static void dsh_i2s_check_rx(const uint32_t *words)
{
    if (dsh_i2s_rx_events) return;
    unsigned offset = (words[0] >> 16) & 7;
    unsigned long sum = 0;
    for (unsigned i = 0; i < 32; ++i) {
        u32 sample = words[i];
        if (sample != 0x12540000U + (((i + offset - 4) & 7) << 16)) return;
        sum += sample >> 16;
    }
    dsh_i2s_digest = sum;
    ++dsh_i2s_rx_events;
}

static void dsh_i2s_original_callback(aic_i2s_ctrl *c, void *arg)
{
    if ((uintptr_t)arg != I2S_RX_PERIOD_INT || dsh_i2s_rx_events) return;
    uint32_t *block = &dsh_i2s_rx[256 * (dsh_i2s_period++ & 1)];
    aicos_dcache_invalid_range(block, 1024);
    dsh_i2s_check_rx(block);
}

static void dsh_i2s_native_rx(int index, uint8_t *data, uint32_t len, void *arg)
{
    if (index == 0 && data && len >= 128) dsh_i2s_check_rx((const uint32_t *)data);
}

static int probe_original(struct dsh_sample *out)
{
    static aic_i2s_ctrl original;
    i2s_format_t fmt = {0};
    memset(&original, 0, sizeof(original));
    if (hal_i2s_init(&original, 0)) return -1;
    original.tx_info.buf_info.buf = (void *)dsh_i2s_tx;
    original.rx_info.buf_info.buf = (void *)dsh_i2s_rx;
    original.rx_info.buf_info.buf_len = original.tx_info.buf_info.buf_len = 2048;
    original.rx_info.buf_info.period_len = original.tx_info.buf_info.period_len = 1024;
    if (dsh_i2s_prepare(&original, &fmt)) return -1;
    if (!dsh_i2s_format(&original, &fmt)) {
        hal_i2s_attach_callback(&original, dsh_i2s_original_callback, NULL);
        hal_i2s_record_start(&original, &fmt);
        if (original.rx_info.dma_chan) hal_i2s_playback_start(&original, &fmt);
        for (unsigned i = 0; i < 100 && !dsh_i2s_rx_events; ++i) LOS_TaskDelay(1);
    }
    dsh_i2s_stop(&original);
    out->readback = dsh_i2s_digest;
    out->events = dsh_i2s_rx_events;
    return out->events && out->readback ? 0 : -1;
}

static int probe_native(struct dsh_sample *out)
{
    i2s_callback callback = NULL;
    i2s_format_t fmt = {0};
    aic_i2s_ctrl *c = aic_i2s_native_loop_acquire(0, &callback);
    if (!c || !callback || dsh_i2s_prepare(c, &fmt)) return -1;
    unsigned long start = aic_i2s_native_rx_done_count(0);
    if (!dsh_i2s_format(c, &fmt)) {
        aic_i2s_native_set_callbacks(0, NULL, dsh_i2s_native_rx, NULL);
        hal_i2s_attach_callback(c, callback, NULL);
        hal_i2s_record_start(c, &fmt);
        if (c->rx_info.dma_chan) hal_i2s_playback_start(c, &fmt);
        for (unsigned i = 0; i < 100 && !dsh_i2s_rx_events; ++i) LOS_TaskDelay(1);
    }
    dsh_i2s_stop(c);
    aic_i2s_native_set_callbacks(0, NULL, NULL, NULL);
    if (aic_i2s_native_rx_done_count(0) == start) return -1;
    out->events = dsh_i2s_rx_events;
    out->readback = dsh_i2s_digest;
    return out->events && out->readback ? 0 : -1;
}
DSH_AB_EXPORT(i2s, probe_original, probe_native);
