/*
 * Copyright (c) 2026 OpenHarmony Community
 *
 * L0 + newlib 的 mbedtls 时间 port。
 *
 * 触发条件：config.json 的 init 组件 feature
 *   init_lite_use_thirdparty_mbedtls = true
 * 时，mbedtls 的 MBEDTLS_HAVE_TIME 生效；newlib-nano 不定义 _POSIX_VERSION，
 * platform_util.c 会报 #error "No mbedtls_ms_time available"。
 *
 * 处置：board_cflags 加 -DMBEDTLS_PLATFORM_MS_TIME_ALT，本文件提供唯一实现。
 * 注意：board 模块拿不到 mbedtls 的 include 目录，因此不 include mbedtls 头，
 * 只用与 mbedtls_ms_time_t（int64_t）等价的签名。
 */
#include <stdint.h>

#include "los_config.h"
#include "los_tick.h"

int64_t mbedtls_ms_time(void)
{
    return (int64_t)LOS_TickCountGet() * 1000 / (int64_t)LOSCFG_BASE_CORE_TICK_PER_SECOND;
}
