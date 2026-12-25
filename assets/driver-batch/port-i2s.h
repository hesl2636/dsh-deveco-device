/*
 * Copyright (c) 2022-2026, ArtInChip Technology Co., Ltd
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Native LiteOS-M C API for the D21x I2S sound driver (rewrite of
 * drv_i2s_sound.c).  The RT-Thread audio device/ops/data-queue framework is
 * replaced by the named C API below; the vendor hal_i2s_* / codec_* call
 * sequence of the original source is kept 1:1 in drv_i2s_native.c.
 */

#ifndef _AIC_DRV_I2S_NATIVE_H_
#define _AIC_DRV_I2S_NATIVE_H_

#include <stdint.h>
#include "hal_i2s.h"
#include "aic_drv_audio_native.h"

#ifdef __cplusplus
extern "C" {
#endif

/*
 * Device instance index.  Instances follow the vendor snd_dev[] order:
 * 0 = "i2s0_sound" when AIC_USING_I2S0, then "i2s1_sound" when
 * AIC_USING_I2S1.  The returned index is the array slot, not the SoC index.
 */
int aic_i2s_native_count(void);
const char *aic_i2s_native_name(int index);
int aic_i2s_native_find(const char *name);

/*
 * Lazy idempotent init, replacement of INIT_DEVICE_EXPORT(rt_hw_i2s_sound_init):
 * hal_i2s_init(), codec binding and the original register_codec check.
 * Returns 0 on success; -1 when no codec is registered or hal_i2s_init fails.
 * When AIC_USING_I2S0/AIC_USING_I2S1 are both disabled there is no instance
 * and the function returns -1 without touching hardware.
 */
int aic_i2s_native_init(void);

/*
 * Original rt_audio_ops.init / drv_i2s_sound_init(): assign the static tx/rx
 * ping-pong buffers to the controller and call codec_init().
 */
int aic_i2s_native_device_init(int index);

/* Original rt_audio_ops.buffer_info (AUDIO_CTL_GETBUFFERINFO). */
int aic_i2s_native_buffer_info(int index, struct aic_audio_native_buf_info *info);

/* Native getter for the record ping-pong buffer (not in the original ops). */
int aic_i2s_native_rx_buffer_info(int index, struct aic_audio_native_buf_info *info);

/* Original rt_audio_ops.start / AUDIO_CTL_START for REPLAY or RECORD. */
int aic_i2s_native_start(int index, int stream);

/* Original rt_audio_ops.stop / AUDIO_CTL_STOP for REPLAY or RECORD. */
int aic_i2s_native_stop(int index, int stream);

/* Original rt_audio_ops.configure / AUDIO_CTL_CONFIGURE (AUDIO_TYPE_* caps). */
int aic_i2s_native_configure(int index, struct aic_audio_native_caps *caps);

/* Original rt_audio_ops.getcaps / AUDIO_CTL_GETCAPS. */
int aic_i2s_native_getcaps(int index, struct aic_audio_native_caps *caps);

/* Original rt_audio_ops.get_avail / AUDIO_CTL_GETAVAIL. */
uint32_t aic_i2s_native_get_playback_avail(int index);

/* Original rt_audio_ops.pause / AUDIO_CTL_PAUSE. */
int aic_i2s_native_pause(int index, int enable);

/* Original rt_audio_ops.direct_transfer / AUDIO_CTL_DIRECT_TRANSFER. */
void aic_i2s_native_direct_transfer(int index);

/*
 * Framework notification replacements:
 *   rt_audio_tx_complete(audio) -> aic_i2s_native_tx_complete(index)
 *   rt_audio_rx_done(audio,..)  -> aic_i2s_native_rx_done(index, buf, len)
 * Both are called from the DMA period callback (interrupt context) and only
 * update counters / invoke the registered consumer callback; no printing.
 */
void aic_i2s_native_tx_complete(int index);
void aic_i2s_native_rx_done(int index, uint8_t *pbuf, uint32_t len);

typedef void (*aic_i2s_native_tx_complete_cb_t)(int index, void *arg);
typedef void (*aic_i2s_native_rx_done_cb_t)(int index, uint8_t *buf,
                                            uint32_t len, void *arg);
void aic_i2s_native_set_callbacks(int index,
                                  aic_i2s_native_tx_complete_cb_t tx_cb,
                                  aic_i2s_native_rx_done_cb_t rx_cb,
                                  void *arg);
uint32_t aic_i2s_native_tx_complete_count(int index);
uint32_t aic_i2s_native_rx_done_count(int index);

/*
 * Local replay data-queue accounting API (replacement of the RT data queue
 * fields used by rt_data_queue_len() and transfer_mode in the original file).
 */
void aic_i2s_native_replay_set_transfer_mode(int index, uint8_t mode);
uint8_t aic_i2s_native_replay_get_transfer_mode(int index);
void aic_i2s_native_replay_set_queue_len(int index, uint16_t len);
uint16_t aic_i2s_native_replay_get_queue_len(int index);
void aic_i2s_native_replay_set_write_index(int index, uint16_t index_val);
uint16_t aic_i2s_native_replay_get_write_index(int index);

#ifdef __cplusplus
}
#endif

#endif /* _AIC_DRV_I2S_NATIVE_H_ */
