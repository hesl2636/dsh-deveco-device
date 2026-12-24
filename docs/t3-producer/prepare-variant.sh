#!/usr/bin/env bash
# Derive the T3 mini-native variant config and install the chain readback probe
# into an ISOLATED project copy (e.g. /root/work/d21x-t3).  Never run this
# against /root/work/d21x-clean-test, a live run, or the production project.
set -euo pipefail

ROOT=${1:?usage: prepare-variant.sh <isolated-project-root>}
case "$ROOT" in
  *d21x-clean-test*) echo "refuse: d21x-clean-test is read-only" >&2; exit 2 ;;
esac
SDK="$ROOT/code/luban-lite-d21x/luban/luban-lite"
HERE=$(cd "$(dirname "$0")" && pwd)
OUT="$ROOT/logs/t3-mini-native"
mkdir -p "$OUT"
cd "$SDK"

STAMP=$(date -u +%Y%m%dT%H%M%SZ)
VARIANT_ID="mini-native-$STAMP"
BOOT_VERSION=$(LC_ALL=C date '+%b %e %Y %H:%M:%S')
printf '%s\n' "$VARIANT_ID" > "$OUT/variant-id.txt"
printf '%s\n' "$BOOT_VERSION" > "$OUT/boot-version.txt"

# The stamp and the variant id are compiled into the variant ELF; the boot
# marker prints both, which is what binds a boot log/capture to this build.
sed -e "s/@VARIANT_ID@/$VARIANT_ID/" -e "s/@BOOT_VERSION@/$BOOT_VERSION/" \
  "$HERE/dsh_t3_variant.h.in" > bsp/examples/dsh_t3_variant.h
cp "$HERE/dsh_t3_chain.c" bsp/examples/dsh_t3_chain.c

if [ ! -f target/configs/d21x_d211db-v3-nand_rt-thread_liteos_native_mini_native_defconfig ]; then
  python3 "$ROOT/skills/d21x-image-build/scripts/mk-variant.py" \
    --base d21x_d211db-v3-nand_rt-thread_liteos_native_defconfig --suffix mini_native
fi
# The product defconfig is never edited; the derived variant's first line
# CONFIG_PRJ_DEFCONFIG_FILENAME must point at itself (mk-variant.py ensures it).
head -1 target/configs/d21x_d211db-v3-nand_rt-thread_liteos_native_mini_native_defconfig
echo "prepared variant_id=$VARIANT_ID boot_version=$BOOT_VERSION"
