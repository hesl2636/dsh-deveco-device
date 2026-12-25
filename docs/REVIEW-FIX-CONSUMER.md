# H-06 consumer migration: removing the `aic_consumer_compat.h` rt_* fallback

Date: 2026-12-24 (UTC+8)
Owner: `consumer-migration` (task-5)
SDK workspace: `/root/work/d21x-clean-test`, SDK = `code/luban-lite-d21x/luban/luban-lite`
Scope: review P1 item 5 — "40 macros map to rt_*; confirm the consumer surface migration has removed the fallback".

This file is an engineering report, not hm2b acceptance evidence. No commit, no scons/flash/hm2b runs were made by this task; the lead owns the build/board evidence.

## 1. What was wrong before

`bsp/artinchip/include/drv/aic_consumer_compat.h` was a 68-line facade: 40 `#define aic_... rt_...` macros. Every consumer in `.drvport/consumer-surface.json` (87 files) had only been textually renamed to "native-looking" names and included that header, so it still called RT-Thread for everything. The consume gate could not see this because the macro target names only appear in the header, which is outside the consumer-surface whitelist.

The fallback is now gone:

- `aic_consumer_compat.h` is a 36-line umbrella header with **zero** `#define ... rt_*` mappings (only the include guard is defined).
- `grep -nE '^#define .*rt_' bsp/artinchip/include/drv/aic_consumer_compat.h` → no matches.
- All 87 consumer files still include the same header path, so no include churn was needed.

## 2. Audit of the 87 files

`consumer-surface.json` has 87 entries. Compat macros actually referenced by consumers: **23 of the 40** (the other 17 were never called by any consumer and were simply deleted, not replaced).

| family | used compat entries | files using them |
| --- | --- | --- |
| pin | `aic_pin_native_set_mode` 27, `write` 24, `get` 13, `attach_irq` 3, `irq_enable` 3, `read` 1 | 31 files |
| i2c | `aic_i2c_bus_device` 39, `aic_i2c_msg` 21, `aic_i2c_native_transfer` 21 | 20 files |
| blk / mtd | `aic_mtd_nand_device` 5, `aic_blk_native_geometry` 4 | 7 files |
| misc | `aic_native_dev_find` 55, `open` 37, `ioctl` 25, `close` 16, `aic_adc_native_*` 3 each, `aic_pwm_native_set` 2 / `enable` 1 / `disable` 1, `aic_spi_device` 1, `aic_spi_native_bus_attach_device` 1 | 63 files |

Unused and deleted: `aic_pin_native_detach_irq`; `aic_i2c_native_master_send/recv`; `aic_spi_message`, `aic_spi_native_transfer_message`; `aic_blk_native_read/write/erase/sectors`, `aic_blk_nand_register_device`, `aic_mtd_nand_register_device`; `aic_hwtimer_native_register/start/stop/ctrl`; `aic_watchdog_native_register/control`.

Which files are actually compiled (verified with a `scons -n` dry run after touching the header — all 18 queued for rebuild):

- **Current `.config` compiles 18 consumer TUs that include the compat header** (verified: after the header edit, a `scons -n` dry run queued exactly these 18 plus the 2 new adapter files for rebuild): `application/rt-thread/helloworld/{wdt_feed,boot_version_fixup}.c`, `.../helloworld/mcu_data_parser/{app_mcu_interface,mcu_data_parser}.c`, `.../helloworld/src/{knob_screen_control,wdt_hang_dump}.c`, `packages/artinchip/env/env.c`, `packages/artinchip/aic-startup-ui/startup_ui.c`, `packages/artinchip/mpp/fb/mpp_fb.c`, `packages/artinchip/mpp/middle_media/{mini_audio_player/mini_audio_player_demo.c,player/player_demo.c,base/render/aic_video_render.c,base/render/aic_audio_render_device.c}`, `packages/artinchip/ota/burn.c`, `bsp/peripheral/codec/tlv320aic3101/tlv320aic3101.c`, `bsp/peripheral/wireless/aic8800/platform/wifi/wifi_if_drv.c`, `bsp/peripheral/nftl/{nftl_api/src/nftl_test.c,nftl_port/rtos/src/nftl_port_hw.c}`. (`packages/artinchip/mpp/vin/mpp_vin.c` is in the 87 list but does not include the compat header, so it is not part of this count.)
- **4 additional files have stale `.o` files** from earlier configs but are not compiled by the current config (`CONFIG_AIC_USING_CAMERA is not set`, `CONFIG_AIC_TOUCH_PANEL_NAME="aic-rtp"`): `bsp/peripheral/touch/gt911/src/gt911.c`, `bsp/peripheral/touch/common/touch_common.c`, `bsp/peripheral/camera/common/camera.c`, `bsp/peripheral/camera/ov5640/drv_ov5640.c`. They were migrated and syntax-checked with the old-config include dirs/Kconfig macros.
- The remaining **65 files are not compiled** in the current image; they were only updated mechanically where the transformation was unambiguous (bridge rename / mtd typedef).

Note: the "18 compiled" list derived from pre-existing `.o` files in the brief is not the same set as the current-config compile set; the table above distinguishes them.

## 3. New native adapter layer (zero rt_*)

New files (all auto-built: `bsp/artinchip/SConscript` has `src = Glob('*.c')`; SConscript was **not** modified):

| file | role | rt_* symbols |
| --- | --- | --- |
| `bsp/artinchip/aic_consumer_native.c` | real adapters: `aic_pin_native_get` → `aic_gpio_native_get`; `aic_i2c_bus_device_find` → `aic_i2c_native_init/bus_find`; `aic_adc_native_enable/disable/read` → `aic_gpai_native_enable_ch/disable_ch/convert` | none |
| `bsp/artinchip/aic_consumer_rtbridge.c` | residual RT-framework device bridge: `aic_rt_dev_find/open/close/ioctl` → `rt_device_find/open/close/control` | intentionally calls rt_device_* |
| `bsp/artinchip/include/drv/aic_consumer_native.h` | lightweight native declarations (no HAL/driver headers) | none |
| `bsp/artinchip/include/drv/aic_consumer_rtbridge.h` | residual bridge declarations + `aic_mtd_nand_device` typedef + ABI-identical `struct aic_blk_native_geometry` | includes `<rtdevice.h>` |
| `bsp/artinchip/include/drv/aic_consumer_compat.h` | umbrella: includes the two headers above; no defines | none |

`aic_consumer_native.h` deliberately includes only `<stdint.h>` and `../../aic_native_dev.h` and repeats the exact minimal prototypes of the real native functions. Pulling `aic_drv_gpai_native.h` → `hal_gpai.h` → `aic_osal.h` → `aic_core.h` → `aic_list.h` into every consumer collided with `aic8800_list.h` (`struct list_head` redefinition) in `app_mcu_interface.c` and other WiFi TUs; only `aic_consumer_native.c` includes the heavy driver headers now (real headers first, so the guarded minimal copies are skipped).

Real native paths behind the consumer names:

- **pin**: `aic_pin_native_set_mode/write/read/attach_irq/detach_irq/irq_enable` are the real functions in `bsp/artinchip/drv/gpio/drv_gpio_native.c`. Added `aic_pin_native_get()` (wrapper over `aic_gpio_native_get()`).
- **i2c**: genuinely native. Consumers resolve the bus with `aic_i2c_bus_device_find()` (returns a handle carrying the bus name + channel index) and call the real `aic_i2c_native_transfer(bus->name, struct aic_i2c_native_msg *, n)` from `drv_i2c_native.c`; `AIC_I2C_NATIVE_WR/RD` flags are the native ones.
- **adc**: adapter over the real GPAI native API (`aic_gpai_native_enable_ch/disable_ch/convert`).
- **devmgr**: `aic_native_dev_find/init/open/close/ioctl` from H-06 `aic_native_dev.h` (name-based `ioctl(dev->name, ...)`).
- **blk/mtd**: still RT-framework. `aic_mtd_nand_device` is `typedef struct rt_mtd_nand_device`; `struct aic_blk_native_geometry` is an ABI-identical native-tagged struct filled by the RT block ioctl. `env.c`, `ota/burn.c`, `nftl_test.c`, `nftl_port_hw.c`, `userid/*` continue to call `rt_mtd_nand_*` and RT block ioctls — **residual, not native-migrated**.

## 4. What changed per consumer

### Genuinely native

- `application/rt-thread/helloworld/wdt_feed.c` — **H-06 registry consumer**. `struct aic_native_dev *g_wdt_dev`; `aic_native_dev_find("wdt")`; `aic_native_dev_init(dev)`; `aic_native_dev_ioctl(dev->name, RT_DEVICE_CTRL_WDT_SET_TIMEOUT/START/STOP/KEEPALIVE/GET_TIMELEFT, ...)`; no `rt_device_*` token remains. `timeleft` is `uint16_t` and the SET_TIMEOUT arg is `uint32_t *`, matching `aic_native_ctl_wdt`.
  This is the only consumer that can honestly be cited in `facts.consumer.files` for `via: aic_native_dev_ioctl`.
- `bsp/peripheral/codec/tlv320aic3101/tlv320aic3101.c` — real native I2C (`aic_i2c_bus_device_find`, `aic_i2c_native_transfer(bus->name, aic_i2c_native_msg)`) + real `aic_pin_native_*`; no bridge calls.
- `bsp/peripheral/camera/common/camera.c` + `bsp/peripheral/camera/ov5640/drv_ov5640.c` — `camera_i2c_get()` now uses `aic_i2c_bus_device_find`; the 4 `rt_i2c_{write,read}_reg16` calls were replaced with local native `ov5640_i2c_*_reg16` helpers over `aic_i2c_native_transfer`; pin calls are the real native ones. (Camera itself is still an RT device class; only its i2c/pin access became native.)
- `bsp/peripheral/touch/gt911/src/gt911.c` — `aic_i2c_client` + `aic_i2c_bus_device_find` + `aic_i2c_native_transfer` (native I2C/pin). Its touch-class control calls (`RT_TOUCH_CTRL_*`) stay on the residual bridge because the touch framework is still RT-only.

### Residual bridge (explicitly not native-migrated)

56 of the 87 files now call `aic_rt_dev_find/open/close/ioctl` (declared in `aic_consumer_rtbridge.h`). This is a rename of the old `aic_native_dev_*` facade to an explicitly residual, measurable boundary; it keeps the old runtime behaviour for RT-framework devices. 15 of the 18 current-config consumers use it: `boot_version_fixup.c`, `app_mcu_interface.c`, `mcu_data_parser.c`, `knob_screen_control.c`, `wdt_hang_dump.c`, `env.c`, `startup_ui.c`, `mini_audio_player_demo.c`, `player_demo.c`, `aic_audio_render_device.c`, `aic_video_render.c`, `mpp_fb.c`, `burn.c`, `wifi_if_drv.c`, `nftl_test.c` (plus `touch_common.c` and `gt911.c` touch control). None may be cited as H-06/native evidence.

`mpp_fb.c`: fixed a pre-existing dead `#if defined(KERNEL_RTTHREAD)` at the top of the file (the macro only comes from `rtconfig.h`, which is first included later) to `defined(KERNEL_RTTHREAD) || defined(__RTTHREAD__)`, so the compat/rtdevice header is actually included in RT builds — previously the `aic_native_dev_find/ioctl` calls there were implicit declarations linking to the H-06 symbol with handle-based arguments, i.e. broken at runtime. It now compiles clean against `aic_rt_dev_*`.

`wdt_hang_dump.c` stays on the bridge: after `find("wdt")` it sends `RT_DEVICE_CTRL_WDT_SET_IRQ_TIMEOUT` / `RT_DEVICE_CTRL_WDT_IRQ_ENABLE`, which `aic_native_ctl_wdt` does not support (only SET/GET_TIMEOUT, GET_TIMELEFT, KEEPALIVE, START/STOP). Moving it to H-06 requires ctl_wdt support for those two commands; it is uncompiled in the current config.

## 5. Residual reliance (honest list)

Compiled current-config files:

- H-06 native: `wdt_feed.c` only.
- Native I2C/pin only: `tlv320aic3101.c`; `nftl_port_hw.c` is mtd-only residual (calls `rt_mtd_nand_*` directly on `aic_mtd_nand_device`).
- RT-framework device bridge: the other 15.
- `boot_version_fixup.c` still calls `rt_device_read()` on the block partition `blk_os`/`blk_os_r`; `env.c`/`burn.c` still call `rt_mtd_nand_*` + RT block ioctls; `startup_ui.c`/`mpp_fb.c`/render/player still control `aicfb` and `sound` RT devices; `burn.c`/`nftl_test.c` still use RT MTD/NFTL; `wifi_if_drv.c` looks up `wlan0`-family RT devices. These are not native-migrated.

Uncompiled 65 files (not revalidated; will need work before enabling):

- 2 PWM consumers reference removed names `aic_pwm_native_set/enable/disable`: `packages/artinchip/barcode/barcode.c`, `packages/artinchip/lvgl-ui/aic_demo/usb_osd_demo/settings/event_handler.c`.
- 1 SPI consumer references removed `aic_spi_device` / `aic_spi_native_bus_attach_device`: `packages/artinchip/lvgl-ui/aic_widgets/aic_spi/lv_aic_spi.c` (it also drives `rt_spi_*` directly).
- 19 I2C consumers still call the old handle-style `aic_i2c_native_transfer(handle, msgs, n)` and use `struct aic_i2c_msg` (now the `hal_i2c.h` type) while the real native function takes `(const char *bus_name, struct aic_i2c_native_msg *, n)`: 16 touch drivers (`cst3240`, `ft7411`, `gsl3676`, `ft6336`, `c123hax022`, `tw31xx`, `st77922`, `gsl1680`, `c145hax01`, `chsc5xxx`, `ili2511`, `jd9366`, `c826`, `chsc6xxx`, `st16xx`, `axs15260`), `codec/es8388`, `rtc/pcf8563`, `rtc/rx8010`. They also still find the bus with `rt_i2c_bus_device_find`/`aic_rt_dev_find`; these must be migrated to `aic_i2c_bus_device_find` + `aic_i2c_native_transfer(bus->name, native_msg)` before being enabled.
- 3 ADC demo files (`lv_port_encoder.c`, two `input_button_adc_drv.c`) use the new real `aic_adc_native_*` GPAI adapter (signature-compatible; not compiled/revalidated).
- The rest use the explicit residual bridge for RT-framework devices (aicfb/uart/touch/block/mtd/wlan/etc.).

## 6. Files changed in the SDK (no SConscript change; no drv/vendor file touched)

New: `bsp/artinchip/aic_consumer_native.c`, `bsp/artinchip/aic_consumer_rtbridge.c`, `bsp/artinchip/include/drv/aic_consumer_native.h`, `bsp/artinchip/include/drv/aic_consumer_rtbridge.h`.

Modified (consumers): `application/rt-thread/helloworld/{wdt_feed.c,boot_version_fixup.c}`, `.../helloworld/mcu_data_parser/{app_mcu_interface.c,mcu_data_parser.c}`, `.../helloworld/src/{knob_screen_control.c,wdt_hang_dump.c}`, `packages/artinchip/env/env.c`, `packages/artinchip/aic-startup-ui/startup_ui.c`, `packages/artinchip/ota/burn.c`, `packages/artinchip/mpp/fb/mpp_fb.c`, `packages/artinchip/mpp/middle_media/{mini_audio_player/mini_audio_player_demo.c,player/player_demo.c,base/render/aic_video_render.c,base/render/aic_audio_render_device.c}`, `bsp/peripheral/codec/tlv320aic3101/tlv320aic3101.c`, `bsp/peripheral/touch/gt911/src/gt911.c`, `bsp/peripheral/touch/common/touch_common.c`, `bsp/peripheral/camera/common/camera.c`, `bsp/peripheral/camera/ov5640/drv_ov5640.c`, `bsp/peripheral/wireless/aic8800/platform/wifi/wifi_if_drv.c`, `bsp/peripheral/nftl/nftl_api/src/nftl_test.c`, `bsp/peripheral/nftl/nftl_port/rtos/src/nftl_port_hw.c`, plus the other consumer files that only received the bulk `aic_native_dev_*` → `aic_rt_dev_*` rename and/or `struct aic_mtd_nand_device` → `aic_mtd_nand_device` (56 + 5 files; full list is the diff of the 87 consumer files). `bsp/artinchip/include/drv/aic_consumer_compat.h` rewritten. No `bsp/artinchip/drv/*`, `aic_native_dev.*`, `aic_native_init.c`, `bsp/examples/*`, `.drvport/*`, `.hm2b/*` or Q evidence touched.

## 7. Checks performed

- `scons -n` dry runs (with `CCCOMSTR` temporarily blanked and immediately restored; `building.py` md5 back to `92188898eefd77dccd02bc731cdf2cd3`; no compile executed) to capture the real per-TU command lines. Saved under `/root/work/d21x-clean-test/tmp/consumer-migration/`.
- `-fsyntax-only` with those exact flags: the 18 current-config consumer TUs + `aic_consumer_native.c` + `aic_consumer_rtbridge.c` → **0 errors** (pre-existing warnings only: startup_ui unused vars, burn unused `page`, app_mcu_interface/knob/mcu_data_parser macro-redef, mcu_data_parser implicit `pet_current_state_restore_to_mcu`).
- Stale-config TUs with their old-config includes/Kconfig defines: `touch_common.c`, `camera.c`, `drv_ov5640.c`, `gt911.c` → 0 errors.
- Forbidden-token scan of all 87 consumers against `consumerForbid` from `.drvport/platforms/d21x.json` (pin/bus/blk/misc): 0 hits.
- `wdt_feed.c` contains no `rt_device_*` token.
- No consumer references `aic_native_dev_*` except `wdt_feed.c`; the old `aic_native_dev_*` handle-style calls were all moved to the residual bridge.

## 8. What the lead must build / verify

1. Run the main `scons` build: expect two new objects `bsp/artinchip/aic_consumer_native.o` and `bsp/artinchip/aic_consumer_rtbridge.o` (both glob-built; no SConscript edit needed) and the 18 current-config consumer objects rebuilt.
2. Do **not** add `aic_consumer_rtbridge.o` to `purity_objects` (it intentionally references `rt_device_*`). `aic_consumer_native.o` has no `U rt_*` and may be included as a pure native adapter if desired.
3. `facts.consumer.files` (integrate gate, `via: aic_native_dev_ioctl`) can honestly cite `application/rt-thread/helloworld/wdt_feed.c` only. Bridged aicfb/sound/console/touch/block/mtd/wlan consumers must not be claimed as native.
4. Board-verify the wdt path via `wdt_feed` / `wdt_get_timeleft` (H-06 registry `wdt` plus ctl_wdt real `aic_wdt_native_*` ops). Also re-confirm the two native I2C consumers remain correct on board if the codec/touch path is exercised.
5. If a future config enables camera/GT911 or any of the 65 uncompiled consumers, first migrate the 19 I2C handle-style files and the PWM/SPI files listed in §5.
