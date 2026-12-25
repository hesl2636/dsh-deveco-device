/* Read once before the native (device) and original (env) initcalls clear W1C. */
#include <rtthread.h>
#include "aic_core.h"
#include "aic_drv_wri_native.h"
static volatile u32 dsh_wri_boot_flags;

static int dsh_wri_capture_boot(void)
{
    dsh_wri_boot_flags = readl(WRI_RST_FLAG);
    return 0;
}
INIT_PREV_EXPORT(dsh_wri_capture_boot);

static unsigned long dsh_wri_flag_count(void)
{
    u32 value = dsh_wri_boot_flags, known = 0;
    for (int i = 0; i < WRI_TYPE_MAX; ++i)
        known |= wri_ops.wri_bit[i];
    if (!value || value == 0xffffffffU || !known)
        return 0;
    return __builtin_popcount(value & known);
}

static int probe_original(struct dsh_sample *out)
{
    enum aic_reboot_reason reason = aic_get_reboot_reason();
    enum aic_warm_reset_type type = aic_wr_type_get();
    if (reason == REBOOT_REASON_INVALID || (unsigned)type >= WRI_TYPE_MAX ||
        !(dsh_wri_boot_flags & wri_ops.wri_bit[type])) return -1;
    out->readback = ((unsigned long)dsh_wri_boot_flags << 8) | (unsigned)reason;
    out->events = dsh_wri_flag_count();
    return out->events ? 0 : -1;
}

static int probe_native(struct dsh_sample *out)
{
    enum aic_reboot_reason reason = aic_wri_native_get_reboot_reason();
    u32 flags = dsh_wri_boot_flags;
    if (reason == REBOOT_REASON_INVALID || !flags || flags == 0xffffffffU) return -1;
    int type = WRI_TYPE_MAX - 1;
    while (type >= 0 && !(flags & wri_ops.wri_bit[type])) --type;
    if (type < 0 || type != (int)aic_wr_type_get()) return -1;
    out->events = dsh_wri_flag_count();
    out->readback = ((unsigned long)flags << 8) | (unsigned)reason;
    return out->events ? 0 : -1;
}
DSH_AB_EXPORT(wri, probe_original, probe_native);
