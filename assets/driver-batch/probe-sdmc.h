/* CMD52, function 0, CCCR revision (address 0). Bit 31 is clear: never write. */
#include "aic_core.h"
#include <drivers/mmcsd_core.h>
#include <drivers/sdio.h>
#include "hal_sdmc.h"
#include "aic_drv_sdmc_native.h"
extern void *g_irqvector[], *g_irqdata[];
extern irqreturn_t aic_sdmc_irq(int, void *);
extern struct aic_sdmc_native_host *aic_sdmc_native_active_host(uint32_t);
extern uint32_t aic_sdmc_native_cmd52_done_count(uint32_t);
static struct rt_mmcsd_host *dsh_sdio_claim(void)
{
    /* The vendor host outlives Wi-Fi registration. Its IRQ context starts
     * with rthost on this SDK. Check the handler and the reverse link before
     * taking the lock. A rescan may free the card, so fetch it only inside. */
    if (g_irqvector[DSH_SDIO_IRQ] != (void *)aic_sdmc_irq) return NULL;
    void *context = g_irqdata[DSH_SDIO_IRQ];
    if (!context) return NULL;
    struct rt_mmcsd_host *host = *(struct rt_mmcsd_host **)context;
    if (!host || host->private_data != context || host->id != DSH_SDIO_INDEX ||
        rt_mutex_take(&host->bus_lock, RT_TICK_PER_SECOND) != RT_EOK) return NULL;
    struct rt_mmcsd_card *card = host->card;
    if (g_irqvector[DSH_SDIO_IRQ] != (void *)aic_sdmc_irq || g_irqdata[DSH_SDIO_IRQ] != context ||
        !card || card->host != host ||
        (card->card_type != CARD_TYPE_SDIO && card->card_type != CARD_TYPE_SDIO_COMBO)) {
        mmcsd_host_unlock(host);
        return NULL;
    }
    return host;
}

static int dsh_sdio_r5_valid(u32 response, u32 status)
{
    return response == status && !R5_STATUS(status) && (status & 0xff) != 0xff;
}

static unsigned long dsh_mmcsd_completion_count(struct rt_mmcsd_host *host)
{
    return host->sem_ack.value;
}

static int probe_original(struct dsh_sample *out)
{
    struct rt_mmcsd_host *host = dsh_sdio_claim();
    struct rt_mmcsd_cmd cmd = {0};
    if (!host) return -1;
    cmd.cmd_code = SD_IO_RW_DIRECT;
    cmd.flags = RESP_R5 | CMD_AC;
    /* The original synchronous request posts sem_ack after polling CMD_DONE.
     * Observe the real post before consuming it, with the host still locked. */
    struct rt_mmcsd_req req = {0};
    req.cmd = &cmd;
    cmd.mrq = &req;
    unsigned long before = dsh_mmcsd_completion_count(host);
    if (before || !host->ops || !host->ops->request) {
        mmcsd_host_unlock(host);
        return -1;
    }
    host->ops->request(host, &req);
    out->events = dsh_mmcsd_completion_count(host) - before;
    int rc = rt_sem_take(&host->sem_ack, 0);
    u32 status = readl(DSH_SDIO_BASE + SDMC_RESP0);
    mmcsd_host_unlock(host);
    if (rc || cmd.err || !dsh_sdio_r5_valid(cmd.resp[0], status)) return -1;
    out->readback = status & 0xff;
    return out->events ? 0 : -1;
}

static int probe_native(struct dsh_sample *out)
{
    struct aic_sdmc_native_host *native = aic_sdmc_native_active_host(DSH_SDIO_INDEX);
    struct aic_sdmc_native_cmd cmd = {0};
    if (!native) return -1;
    struct rt_mmcsd_host *host = dsh_sdio_claim();
    if (!host) return -1;
    cmd.cmd_code = SD_IO_RW_DIRECT;
    cmd.flags = AIC_SDMC_NATIVE_RESP_R5 | AIC_SDMC_NATIVE_CMD_AC;
    uint32_t before = aic_sdmc_native_cmd52_done_count(DSH_SDIO_INDEX);
    int rc = aic_sdmc_native_send_cmd(native, &cmd, 1);
    out->events = aic_sdmc_native_cmd52_done_count(DSH_SDIO_INDEX) - before;
    u32 reply = readl(DSH_SDIO_BASE + SDMC_RESP0);
    mmcsd_host_unlock(host);
    if (rc || cmd.err || !out->events || !dsh_sdio_r5_valid(cmd.resp[0], reply)) return -1;
    out->readback = cmd.resp[0] & 0xff;
    return 0;
}
DSH_AB_EXPORT(sdmc, probe_original, probe_native);
