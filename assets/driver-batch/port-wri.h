/*
 * Copyright (c) 2026 ArtInChip Technology Co., Ltd
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Native (LiteOS-M) collection header for the ArtInChip WRI driver.
 *
 * C0 pure-HAL disposition: bsp/artinchip/drv/wri/drv_wri.c is kept
 * unchanged and contributes the original drv_wri.o object. This header
 * only adds inline pass-through names for the existing WRI / reboot-reason
 * public C API; it does not change the boot hook, the aicupg command, the
 * register sequence or any delay behaviour.
 *
 * Vendor API correspondence (all 1:1):
 *   aic_wri_native_init()               -> drv_wri_init()
 *   aic_wri_native_get_reboot_reason()  -> aic_get_reboot_reason()
 *   aic_wri_native_set_reboot_reason()  -> aic_set_reboot_reason()
 *   aic_wri_native_clr_reboot_reason()  -> aic_clr_reboot_reason()
 *   aic_wri_native_show_gtc_time()      -> aic_show_gtc_time()
 *   aic_wri_native_show_startup_time()  -> aic_show_startup_time()
 *
 * aic_wri_native_init() mirrors the vendor boot entry point. It is not a
 * new lazy/idempotent init: the original INIT_ENV_EXPORT(drv_wri_init)
 * remains in the vendor object and runs during system startup.
 */

#ifndef _AIC_DRV_WRI_NATIVE_H_
#define _AIC_DRV_WRI_NATIVE_H_

#include <stdint.h>
#include "aic_reboot_reason.h"
#include "hal_wri.h"

#ifdef __cplusplus
extern "C" {
#endif

/* Vendor boot entry point implemented in bsp/artinchip/drv/wri/drv_wri.c. */
extern int drv_wri_init(void);

static inline int aic_wri_native_init(void)
{
    return drv_wri_init();
}

static inline enum aic_reboot_reason aic_wri_native_get_reboot_reason(void)
{
    return aic_get_reboot_reason();
}

static inline void aic_wri_native_set_reboot_reason(
    enum aic_reboot_reason reason)
{
    aic_set_reboot_reason(reason);
}

static inline void aic_wri_native_clr_reboot_reason(void)
{
    aic_clr_reboot_reason();
}

static inline void aic_wri_native_show_gtc_time(char *tag, u32 val)
{
    aic_show_gtc_time(tag, val);
}

static inline void aic_wri_native_show_startup_time(void)
{
    aic_show_startup_time();
}

#ifdef __cplusplus
}
#endif

#endif /* _AIC_DRV_WRI_NATIVE_H_ */
