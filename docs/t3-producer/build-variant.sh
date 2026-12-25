#!/usr/bin/env bash
# Build the derived mini_native variant into its own output directory, leaving
# the main image/ELF/map untouched.  Run prepare-variant.sh first.
set -euo pipefail

ROOT=${1:?usage: build-variant.sh <isolated-project-root>}
case "$ROOT" in
  *d21x-clean-test*) echo "refuse: d21x-clean-test is read-only" >&2; exit 2 ;;
esac
SDK="$ROOT/code/luban-lite-d21x/luban/luban-lite"
OUT="$ROOT/logs/t3-mini-native"
mkdir -p "$OUT"
cd "$SDK"

# The D21x link has >128 KiB of object arguments.  SCons 3.1.2 on Linux passes
# LINKCOM through one sh -c string and fails with E2BIG ("Argument list too
# long") unless SConstruct uses TEMPFILE on Linux too.  The current
# d21x-clean-test SConstruct already has the unified TEMPFILE block (line ~101);
# an older tree must be patched as described in docs/T3-MINI-NATIVE.md §5.3.
if ! grep -q "TEMPFILE" SConstruct; then
  echo "SConstruct lacks the TEMPFILE workaround; see docs/T3-MINI-NATIVE.md §5.3" >&2
  exit 3
fi

export PATH="$SDK/toolchain/bin:$PATH"
export PYTHONPATH="$SDK/tools/env/tools/Python27/Lib/site-packages/scons"

# Capture the main build identity before touching the SDK .config so the run
# can prove the main image/ELF/map were not replaced.
if [ ! -f "$OUT/main-before.sha256" ]; then
  sha256sum \
    output/d21x_d211db-v3-nand_rt-thread_liteos_native/images/d21x.elf \
    output/d21x_d211db-v3-nand_rt-thread_liteos_native/images/d21x.map \
    output/d21x_d211db-v3-nand_rt-thread_liteos_native/images/d21x_d211db_v3_nand_page_2k_block_128k_v1.0.0.img \
    target/configs/d21x_d211db-v3-nand_rt-thread_liteos_native_defconfig \
    output/d21x_d211db-v3-nand_rt-thread_liteos_native/.config > "$OUT/main-before.sha256"
fi

date -u +%FT%TZ > "$OUT/build.start"
python3 -c 'import SCons.Script; SCons.Script.main()' \
  --apply-def=d21x_d211db-v3-nand_rt-thread_liteos_native_mini_native_defconfig > "$OUT/build-apply.log" 2>&1
# The base defconfig can be Kconfig-inconsistent (e.g. CTP=y + leftover
# RTP_DRV=y); --apply-def then regenerates .config and drops RTP_DRV although
# the main build uses the hand-fixed .config.  When T3_CONFIG_FROM points at
# the main tree's effective .config, use it verbatim and only rename the PRJ
# defconfig to the variant (so the variant is built from the same effective
# config as main, in its own output dir).
if [ -n "${T3_CONFIG_FROM:-}" ]; then
  cp -f "$T3_CONFIG_FROM" .config
  sed -i 's/^CONFIG_PRJ_DEFCONFIG_FILENAME=.*/CONFIG_PRJ_DEFCONFIG_FILENAME="d21x_d211db-v3-nand_rt-thread_liteos_native_mini_native_defconfig"/' .config
  echo "using effective main .config from $T3_CONFIG_FROM (PRJ renamed to variant)" >> "$OUT/build-apply.log"
fi
python3 -c 'import SCons.Script; SCons.Script.main()' -j16 > "$OUT/build-variant.log" 2>&1
date -u +%FT%TZ > "$OUT/build.end"
sha256sum -c "$OUT/main-before.sha256" | tee "$OUT/main-after-check.txt"
if grep -qv ': OK$' "$OUT/main-after-check.txt"; then
  echo "main build artifact changed during variant build; refusing" >&2
  exit 4
fi
echo "built: output/d21x_d211db-v3-nand_rt-thread_liteos_native_mini_native/images/"
