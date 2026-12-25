# D21X-38 review remediation — final delivery & board validation (run R20261224T085203Z-a9b8d2)

Date: 2026-12-24 (Asia/Shanghai). Workflow: `atomic-drvport` 4.4.0 / runner 0.3.0, route N (native), platform d21x (D211DB-DEMO-V3-0).

## Result at a glance

- All 23 workflow steps completed for run **`R20261224T085203Z-a9b8d2`** (status `completed`, batch-mode closeout; no `final:true` claim).
- Final board image sha256 `4d56393d8ab1de75bc4999bafdb0434c9d5010f2c4c9aa218ea004cf06d81adc`, boot stamp `Dec 24 2026 16:33:49`.
- `aic_native_dev_selftest`: `checks=44 ok=42 restricted=2 failed=0 PASS`; registry 37 entries (36 at boot + i2s on first initcall replay), second replay 37→37 unchanged (idempotent); duplicate register reuse proven.
- T1 board A/B (12 pairs, L1+L2+L3 PASS): legacy `dma, psadc, tsen, i2c, rtc` + dsh `ge, pwm, uart, mtop, audio, display, wdt`.
- T3 mini-native independent variant `mini-native-20261224T100457Z`: `qspi` → `DSH_CHAIN qspi mini-native 4`, `spinand` → `DSH_CHAIN spinand mini-native 4` (variant image sha256 `99be4b4a27b5fa1107b398f9b6fff9a17d1fe0082aedd17632777158878e5598`).
- Honest environment-limited rows (8, `env_limited_recorded`): `dce, ve, wri, cap, spinor, i2s, sdmc, spi` — evidence in `logs/scan/*boundary.txt` of the WSL project.
- Closeout: 30 PASS rows (T1 board A/B 12, T2 build/integration 16, T3 mini-native 2) + 8 SKIP rows; T2/T3 coverage per survey; `closeout-collect --check` and `gate-native-closeout` pass. No final-mode trim-switch delivery (batch mode note present).

## What was fixed from the review findings

1. **Pack / gates** — `scripts/repack-drvport.mjs` produces a byte-verified pack (`assets/drvport/pack.tar.gz`, 611 files); `d21x.json` kept byte-identical to baseline so `--reuse-baseline` works; H-06/consumer allowlist and `mini_native_boot_chain` statusBasis added to the pack gates; `gate-native-driver-port.mjs` accepts the reviewed new files via `H06_ALLOWLIST`. Tests: `tests/review-verify-gates.test.ts` (8), `tests/review-probe-audit.test.ts`, `tests/driver-t3.test.ts` (16), full suite 24 files / 264 tests green.
2. **Probe audit** — static event/readback taint audit in `assets/driver-batch/probes.mjs`; all 12 DSH callbacks pass with real event/readback sources; `plan.mjs` rewritten to 17 T1 measurement contracts; see `docs/REVIEW-FIX-PROBES.md`.
3. **T1 measurement callbacks** — all 12 `test_*_native.c` rewritten to measure real events/readbacks; results in `docs/REAL-PILOT.md` §4.0.1. Board-discovered fixes: display A/B use `AICFB_GET_DISP_PROP & 0xFFFF` ↔ `aic_display_native_get_display_prop` (readback bright=50; raw ioctl-number macro differed because `sys/ioctl.h` encodes 32-bit vs drv_fb.c's 16-bit table); audio A no longer depends on the RT audio framework's unimplemented `AUDIO_CTL_GETBUFFERINFO`; i2s B guards `aic_i2c_native_bus_find("i2c1")` (avoids load fault when TLV320 codec cannot attach); wdt observes the raw 32 kHz counter (threshold 300 counts / 20 ms) because `hal_wdt_remain` is quantised to seconds.
4. **H-06 native registry & consumers** — 64-slot registry (interrupt-lock protected), 37 mounted drivers, 37 QUERY/CTL handlers; `wdt_feed.c` and `wdt_hang_dump.c` migrated to `aic_native_dev_ioctl` (zero `rt_device_control`/`rt_device_find`); consumer migration removes every `#define ... rt_*` from `aic_consumer_compat.h`; native pin/i2c/adc adapters in `aic_consumer_native.c`; residual framework devices call the explicit `aic_rt_dev_*` bridge in `aic_consumer_rtbridge.c` (documented in `docs/REVIEW-FIX-CONSUMER.md`).
5. **Board-found H-06 defect (critical)** — `OK_OR_IO(rc)` in `aic_native_dev_ctl.c` returned from the handler on success, so every getter writeback (`*p = timeout`, `OUT_U32`) was unreachable dead code: wdt QUERY/GET_TIMEOUT/GET_TIMELEFT all returned 0 (`[WDT-HANG] rst_thd 0s`). Fixed to `if (__rc != 0) return AIC_NATIVE_DEV_EIO;`; now QUERY=`0x10`, GET_TIMELEFT=`16`, `[WDT-HANG] armed: irq@8s reset@16s`, and `ab_wdt` A/B PASS (SNAP 16 / EVENT 1).
6. **Touch config restore** — the earlier no-shell hang was a config regression: `AIC_TOUCH_PANEL_NAME="aic-rtp"` with both CTP/RTP choice symbols unset, blocking OH touch initialization. Restored GT911 CTP in `.config` and `target/configs/d21x_d211db-v3-nand_rt-thread_liteos_native_defconfig` (`CONFIG_AIC_USING_CTP=y`, `CONFIG_AIC_TOUCH_PANEL_GT911=y`, `AIC_TOUCH_PANEL_NAME="gt911"`, I2C3, RST PA.8 / INT PA.9, ranges 1024×600). Boot now reaches `success to open dev gt911`, `UiMainTask begin`, `aic />`.
7. **T3 mini-native** — variant build from the final source tree (source drift 0), independent variant image/ELF/map/defconfig + boot slice + per-driver captures; `validateMiniNative` ok for `qspi`/`spinand`; `spi`/`spinor` remain blocked (`board_variant`). See `docs/T3-MINI-NATIVE.md`.
8. **Test infra** — vitest shebang/config/maxWorkers, timeout hardening in unattended-resilience/anti-fraud/parallel-regressions/wsl-and-panel, `driver-aiburn` guard; `docs/REVIEW-FIX-VERIFY.md`.
9. **AiBurn unattended relaunch** — the vendor UIA "reload" path requires a manual history click and a cold history list falls back to `restart_aiburn.ps1` (Desktop shortcut → UAC). For unattended operation the lead relaunched AiBurn through the pre-existing limited scheduled task `ArtInChipAiBurnLaunch` and started the burn with `aiburn.mjs --start-burn`; `aiburn-uia.ps1` was hardened to select the newest AiBurn window with a non-zero HWND and ignore windowless duplicate instances (patched in `assets/drvport/skills/d21x-{flash,image-burn}/scripts/aiburn-uia.ps1` and the project copies).

## Board evidence (all under WSL project `/root/work/d21x-clean-test`)

- Run evidence: `.drvport/evidence/{driver-port,build,integrate,consume,serial,burn,cases,green-compare,diagnose,handoff,closeout}.json` (archived by closeout under `.drvport/evidence/archive/R20261224T085203Z-a9b8d2/`); raw logs `logs/hm2b/R20261224T085203Z-a9b8d2/` (`burn/`, `integrate/`, `cases/manual*`, `driver-batch/attempt-*`, `driver-batch/mini-native/`, `closeout`).
- Final artifacts: `.drvport/native-final-state.json` (38 rows), `.drvport/closeout/final-table.md`, `.drvport/closeout/rerun-plan.md`, `.drvport/GOAL.md` (batch table rolled back to final PASS/SKIP).
- Handoff patch: `logs/handoff/fix.patch` (235 sections, 115 new files; sha256 `e1c7f0632b8e40f36f379d177cd4e07807b8ff4782fe443f536091e249ad5158`; `git apply --check --reverse` exit 0); summary `logs/handoff/HANDOFF.md`.
- Repro: `git apply -p1 logs/handoff/fix.patch` on SDK baseline `a00b384cebf87fc2377e14532da51ecb29e120e1`; apply native defconfig; `scons -j16`; flash image with AiBurn; `node logs/hm2b/<run>/driver-batch/main.mjs --auto` for cases/green-compare; closeout collector.

## Known limitations / honest notes

- The board intermittently stalls during boot (UI/NFTL init: `hal_spienc_attach_bus` warnings) and needs a power-cycle retry; a successful boot reaches shell in ~5–20 s. This was observed repeatedly and is recorded in the diagnose report; it is a board/SoC quirk, not masked.
- `wdt_hang_dump` reset-threshold readback was a casualty of the `OK_OR_IO` bug and is now correct (`reset@16s`); `wdt_hang_dump.c` also keeps its explicit "armed" log line.
- 8 drivers remain genuinely untestable on this board/SDK and are declared as `env_limited_recorded` (not PASS): dce (unsupported), ve (no job/complete API), wri (W1C flag cleared at boot, no readable latch), cap (CAP0–2 unset), spinor (no SPI NOR fitted), i2s (TLV320 codec needs i2c1, which is not enabled), sdmc (SDMC1 is SDIO-only, no card block device), spi (BUS_SPI not configured).
- T3 variant probe marker is `Dec 24 2026 18:04:57` (compiled `DSH_T3_BOOT_VERSION`) while the SDK's own `version` prints `Dec 24 2026 18:08:41` (compile time of the same final variant build); both belong to the same variant image and differ from the main stamp `16:33:49` (accepted by `t3-capture`/`validateMiniNative`).
- Full final-mode acceptance (all 38 PASS, trim-switch delivery, XTS Level 1) is NOT claimed; this is the batch-mode closeout of the executed matrix. No commit or push was made (user approval not given); the working-tree patch is the handoff artifact.

## Repo verification (Windows side, 2026-12-24 18:24–18:25 CST)

- `tsc --noEmit`: exit 0.
- `vitest run --configLoader runner`: 24 test files, **264 tests passed** (64.7 s).
- `node scripts/repack-drvport.mjs --check`: `pack ok: 611 manifest files, 611 tar entries, sidecars synced`.
- Working tree: 386 modified + 17 untracked repo paths (review remediation across assets/tests/docs/scripts + skills hardening); nothing committed or pushed — `logs/handoff/fix.patch` (WSL project) is the SDK handoff artifact.
