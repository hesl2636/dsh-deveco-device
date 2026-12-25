/* A uses the SDK MPP JPEG decoder. Instantiate the SDK JPEG frontend a
 * second time under private names so B can route the actual job (including
 * IOC_VE_WAIT) through the C0 native API without patching vendor sources. */
#include <string.h>
#include "aic_core.h"
#include "aic_drv_ve_native.h"
#include "mpp_decoder.h"
#include "ve.h"
extern int g_ve_ref;
extern volatile uint32_t g_irqcnt[];
static struct aic_ve_client *dsh_ve_client;
static unsigned int dsh_ve_frame_status;
static int dsh_ve_open(void)
{
    dsh_ve_client = aic_ve_native_open();
    return dsh_ve_client ? 0 : -1;
}
static void dsh_ve_close(void)
{
    if (dsh_ve_client) aic_ve_native_close(dsh_ve_client);
    dsh_ve_client = NULL;
}
static int dsh_ve_wait(unsigned int *status)
{
    struct wait_info info = { .wait_time = 2000 };
    int ret = aic_ve_native_control(dsh_ve_client, IOC_VE_WAIT, &info);
    *status = info.reg_status;
    if (ret || info.reg_status != 1) return -1;
    dsh_ve_frame_status = info.reg_status;
    return 0;
}

#define ve_open_device dsh_ve_open
#define ve_close_device dsh_ve_close
#define ve_get_reg_base() ((unsigned long)VE_BASE)
#define ve_wait dsh_ve_wait
/* The vendor JPEG HAL assumes ownership before resetting the engine. */
#define ve_get_client() do { \
    if (aic_ve_native_control(dsh_ve_client, IOC_VE_GET_CLIENT, NULL)) return -1; \
} while (0)
#define ve_put_client() aic_ve_native_control(dsh_ve_client, IOC_VE_PUT_CLIENT, NULL)
#define ve_reset() aic_ve_native_control(dsh_ve_client, IOC_VE_RESET, NULL)
#define ve_decode_jpeg dsh_native_decode_jpeg
#define mjpeg_decode_dqt dsh_native_decode_dqt
#define mjpeg_decode_dht dsh_native_decode_dht
#define mjpeg_decode_sof dsh_native_decode_sof
#define mjpeg_decode_sos dsh_native_decode_sos
#define mjpeg_find_marker dsh_native_find_marker
#define mjpeg_print_decoder_error dsh_native_print_decoder_error
#define __mjpeg_decode_frame dsh_native_decode_frame
#define __mjpeg_decode_init dsh_native_decode_init
#define __mjpeg_decode_destroy dsh_native_decode_destroy
#define __mjpeg_decode_control dsh_native_decode_control
#define __mjpeg_decode_reset dsh_native_decode_reset
#define mjpeg_decoder dsh_native_decoder_ops
#define create_jpeg_decoder dsh_native_create_decoder
#undef LOG_TAG
#include "../../../packages/artinchip/mpp/ve/decoder/jpeg/jpeg_hal.c"
#undef LOG_TAG
#include "../../../packages/artinchip/mpp/ve/decoder/jpeg/mjpeg_decoder.c"
#undef LOG_TAG
#undef ve_open_device
#undef ve_close_device
#undef ve_get_reg_base
#undef ve_wait
#undef ve_get_client
#undef ve_put_client
#undef ve_reset
#undef ve_decode_jpeg
#undef mjpeg_decode_dqt
#undef mjpeg_decode_dht
#undef mjpeg_decode_sof
#undef mjpeg_decode_sos
#undef mjpeg_find_marker
#undef mjpeg_print_decoder_error
#undef __mjpeg_decode_frame
#undef __mjpeg_decode_init
#undef __mjpeg_decode_destroy
#undef __mjpeg_decode_control
#undef __mjpeg_decode_reset
#undef mjpeg_decoder
#undef create_jpeg_decoder

/* 64x64 baseline 4:2:0, level-shifted zero DC and EOB in all 96 blocks. */
static const unsigned char dsh_ve_jpeg[] = {
    0xff,0xd8, 0xff,0xdb,0,67,0,
    1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1, 1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,
    1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1, 1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,
    0xff,0xc0,0,17,8,0,64,0,64,3,1,0x22,0,2,0x11,0,3,0x11,0,
    0xff,0xc4,0,38,
    0,1,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,
    16,1,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,
    0xff,0xda,0,12,3,1,0,2,0,3,0,0,63,0,
    0,0,0,0,0,0,0,0,0,0,0,0, 0,0,0,0,0,0,0,0,0,0,0,0, 0xff,0xd9
};
static int dsh_ve_submit(struct mpp_decoder *decoder)
{
    struct decode_config config = {
        .pix_fmt = MPP_FMT_YUV420P, .bitstream_buffer_size = 65536, .packet_count = 1
    };
    struct mpp_packet pkt = {0};
    if (mpp_decoder_init(decoder, &config) ||
        mpp_decoder_get_packet(decoder, &pkt, sizeof(dsh_ve_jpeg)) || !pkt.data) return -1;
    memcpy(pkt.data, dsh_ve_jpeg, sizeof(dsh_ve_jpeg));
    pkt.size = sizeof(dsh_ve_jpeg);
    pkt.flag = PACKET_FLAG_EOS;
    return mpp_decoder_put_packet(decoder, &pkt);
}

static unsigned long dsh_ve_irq_count(void) { return g_irqcnt[VE_IRQn]; }

static int probe_original(struct dsh_sample *out)
{
    if (g_ve_ref) return -1;
    struct mpp_decoder *decoder = mpp_decoder_create(MPP_CODEC_VIDEO_DECODER_MJPEG);
    struct mpp_frame frame = {0};
    int rc = -1;
    if (!decoder) return -1;
    if (!dsh_ve_submit(decoder)) {
        unsigned long before = dsh_ve_irq_count();
        if (!mpp_decoder_decode(decoder) && !mpp_decoder_get_frame(decoder, &frame)) {
            out->events = dsh_ve_irq_count() - before;
            out->readback = frame.buf.crop.width;
            if (out->events && out->readback == 64 && frame.buf.crop.height == 64 &&
                !(frame.flags & FRAME_FLAG_ERROR)) rc = 0;
            if (mpp_decoder_put_frame(decoder, &frame)) rc = -1;
        }
    }
    mpp_decoder_destory(decoder);
    return rc;
}

static int probe_native(struct dsh_sample *out)
{
    if (g_ve_ref || dsh_ve_client) return -1;
    struct mpp_decoder *decoder = dsh_native_create_decoder();
    struct mpp_frame frame = {0};
    int rc = -1;
    if (!decoder) return -1;
    dsh_ve_frame_status = 0;
    if (dsh_ve_submit(decoder)) goto cleanup;
    unsigned long start = dsh_ve_irq_count();
    if (dsh_native_decode_frame(decoder) || !dsh_ve_frame_status ||
        mpp_decoder_get_frame(decoder, &frame)) goto cleanup;
    out->events = dsh_ve_irq_count() - start;
    out->readback = frame.buf.crop.width;
    if (out->events && frame.buf.crop.height == 64 && out->readback == 64 &&
        !(frame.flags & FRAME_FLAG_ERROR)) rc = 0;
    if (mpp_decoder_put_frame(decoder, &frame)) rc = -1;
cleanup:
    mpp_decoder_destory(decoder);
    return rc;
}
DSH_AB_EXPORT(ve, probe_original, probe_native);
