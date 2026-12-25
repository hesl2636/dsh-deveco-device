/*
 * Copyright (c) 2026 ArtInChip Technology Co., Ltd
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Native (LiteOS-M) collection header for the ArtInChip VE driver.
 *
 * C0 pure-HAL disposition: bsp/artinchip/drv/ve/aic_drv_ve.c has no rt_*
 * calls and its compiled object is kept unchanged. No drv_ve_native.c is
 * added; the header-only pass-throughs below give the existing vendor C
 * API the common native naming. They add no register accesses, locks or
 * delays of their own.
 *
 * Vendor API correspondence (all 1:1):
 *   aic_ve_native_open()    -> drv_ve_open()    -> hal_ve_open()
 *   aic_ve_native_close()   -> drv_ve_close()   -> hal_ve_close()
 *   aic_ve_native_control() -> drv_ve_control() -> hal_ve_control()
 *   aic_ve_native_probe()   -> hal_ve_probe()
 *
 * The vendor driver normally runs hal_ve_probe() from its
 * INIT_DEVICE_EXPORT(hal_ve_probe) hook. aic_ve_native_probe() is exposed
 * for configurations where that boot hook is not built; call it once
 * before open only in that case, because the vendor probe re-creates the
 * wait event, lock and IRQ registration.
 */

#ifndef _AIC_DRV_VE_NATIVE_H_
#define _AIC_DRV_VE_NATIVE_H_

#include "aic_hal_ve.h"
#include "aic_drv_ve.h"

#ifdef __cplusplus
extern "C" {
#endif

static inline struct aic_ve_client *aic_ve_native_open(void)
{
    return drv_ve_open();
}

static inline int aic_ve_native_close(struct aic_ve_client *client)
{
    return drv_ve_close(client);
}

static inline int aic_ve_native_control(struct aic_ve_client *client,
                                        int cmd, void *arg)
{
    return drv_ve_control(client, cmd, arg);
}

static inline int aic_ve_native_probe(void)
{
    return hal_ve_probe();
}

#ifdef __cplusplus
}
#endif

#endif /* _AIC_DRV_VE_NATIVE_H_ */
