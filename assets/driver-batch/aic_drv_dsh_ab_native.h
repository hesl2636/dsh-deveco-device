/* Added to migrated test TUs only. The A and B callbacks exercise different
 * APIs (original vendor path vs native path). Both wait for completion, sample
 * real hardware state and restore the initial configuration.
 *
 * Probe contract (docs D21X-38-CONTINUATION §4.1):
 *   int probe_original(struct dsh_sample *out);
 *   int probe_native(struct dsh_sample *out);
 * - A and B must call different driver APIs and implement independent bodies;
 *   do not forward both sides to the same helper/API and do not copy B from A.
 * - out->readback must be an actually read register/status value.
 * - out->events must be an observed completion/interrupt count (> 0), not the
 *   return value of the API under test and not a hard-coded constant.
 * - Return 0 only after the operation and its readback/check succeeded. Return
 *   non-zero on timeout or mismatch; dsh_measure then prints DSH_FAIL and the
 *   pair is rejected. Do not print from an ISR; run the callback in task
 *   context with a bounded wait and always restore state.
 *
 * DSH_AB_EXPORT(dma, probe_original, probe_native) registers ab_dma_a and
 * ab_dma_b. Extra scenarios use the same macro with first argument
 * dma_boundary / dma_timeout / dma_repeat (scenario boundary/timeout/repeat).
 * Explicit registrations in registrations.json or a `dsh-ab` Markdown block may
 * map other CLI commands (and legacy raw-text output parsed by regexes) instead;
 * those do not require DSH_AB_EXPORT or this header.
 */
#ifndef AIC_DRV_DSH_AB_NATIVE_H
#define AIC_DRV_DSH_AB_NATIVE_H
#include <stdio.h>
#include <finsh.h>
struct dsh_sample {
    unsigned long readback;
    unsigned long events;
};
typedef int (*dsh_probe)(struct dsh_sample *);
static inline int dsh_measure(const char *name, dsh_probe probe)
{
    struct dsh_sample data = { ~0UL, 0 };
    int rc = probe(&data);
    if (rc || data.readback == ~0UL || !data.events) {
        printf("DSH_FAIL %s rc=%d\n", name, rc);
        return -1;
    }
    printf("DSH_RESULT %s ok\nDSH_SNAP %s %lu\nDSH_EVENT %s %lu\n",
           name, name, data.readback, name, data.events);
    return 0;
}
#define DSH_AB_EXPORT(name, original, native_fn)                            \
    static int ab_##name##_a(int argc, char **argv)                        \
    { (void)argc; (void)argv; return dsh_measure(#name, original); }        \
    static int ab_##name##_b(int argc, char **argv)                        \
    { (void)argc; (void)argv; return dsh_measure(#name, native_fn); }       \
    MSH_CMD_EXPORT(ab_##name##_a, Original driver measurement);             \
    MSH_CMD_EXPORT(ab_##name##_b, Native driver measurement)
#endif
