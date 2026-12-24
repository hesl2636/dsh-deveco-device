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
# long") unless SConstruct uses TEMPFILE on Linux too.  Apply the one-block
# change in docs/T3-MINI-NATIVE.md §5.3 before running this script.
if ! grep -q "T3 build workaround" SConstruct; then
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

python3 -c 'import SCons.Script; SCons.Script.main()' \
  --apply-def=d21x_d211db-v3-nand_rt-thread_liteos_native_mini_native_defconfig > "$OUT/build-apply.log" 2>&1
python3 -c 'import SCons.Script; SCons.Script.main()' -j16 > "$OUT/build-variant.log" 2>&1
sha256sum -c "$OUT/main-before.sha256" | tee "$OUT/main-after-check.txt"
echo "built: output/d21x_d211db-v3-nand_rt-thread_liteos_native_mini_native/images/"
