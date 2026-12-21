#!/usr/bin/env bash
# import_kernel_check.sh — import_kernel 节点的语义检查
#
# 契约引擎表达不了的检查都在这里：跨文件求值、模式分叉、去注释视图、排他断言。
# 检查按**步骤**分组，编号 IK<步骤>-<序号>，与 import_kernel.md 各步骤末尾的「判据」行对应。
#
# arch 语义（单一真源）：family 由 config.gni 的 board_arch 前缀自推（回退 PROJECT.md 的 arch），
# 架构差异值（合法 board_arch / arch 目录 / cflags 类别）读 arch profile——不硬编码 ARM。
# arch 不可判定时 exit 2（fail-closed）。
#
# 用法:
#   import_kernel_check.sh --vendor <v> --chip <c> [--board <b>] [--product <p>] [--arch <a>] [--root .]
#   import_kernel_check.sh --vendor <v> --chip <c> --scalars    # 只打印决策标量
#
# 退出码: 0 = 全部通过（允许 ⚠）；1 = 存在 ✗；2 = 用法/环境错误
# 注：步骤 6.2 的全量 .c 编译验证不在本脚本（太慢）——由 agent 在节点内执行并记 notes
set -uo pipefail

# arch profile 库（source 于 cd 之前——$0 相对路径在此刻才有效）
# shellcheck source=arch_profile.sh
source "$(dirname "$0")/arch_profile.sh"

VENDOR=""; CHIP=""; PRODUCT=""; BOARD=""; ARCH=""; GLUE=""; ROOT="."; SCALARS_ONLY=0
while [ $# -gt 0 ]; do
  case "$1" in
    --vendor)  VENDOR="$2";  shift 2 ;;
    --chip)    CHIP="$2";    shift 2 ;;
    --product) PRODUCT="$2"; shift 2 ;;
    --board)   BOARD="$2";   shift 2 ;;
    --arch)    ARCH="$2";    shift 2 ;;
    --glue)    GLUE="$2";    shift 2 ;;
    --root)    ROOT="$2";    shift 2 ;;
    --scalars) SCALARS_ONLY=1; shift ;;
    -h|--help) sed -n '2,12p' "$0"; exit 0 ;;
    *) echo "未知参数: $1" >&2; exit 2 ;;
  esac
done
[ -n "$VENDOR" ] && [ -n "$CHIP" ] || { echo "ERROR: 至少需要 --vendor 与 --chip" >&2; exit 2; }
PRODUCT="${PRODUCT:-$CHIP}"; BOARD="${BOARD:-$PRODUCT}"
case "$GLUE" in *'{'*) GLUE="";; esac   # 契约里 {{glue}} 未被替换 = 调用方没传，按"未指定"处理（降级 ⚠，不报 ✗）
GLUE="${GLUE%.h}"          # 允许 --glue 传 sdk_config.h 或 sdk_config 两种写法
cd "$ROOT" || { echo "ERROR: 无法进入 --root=$ROOT" >&2; exit 2; }

YML=".conductor/contracts/sdk_analysis_${CHIP}.yml"
SDK_ROOT="device/soc/${VENDOR}/${CHIP}/sdk"
CFG_GNI="device/board/${VENDOR}/${BOARD}/liteos_m/config.gni"
SOC_CHIP_GN="device/soc/${VENDOR}/${CHIP}/BUILD.gn"
SOC_VENDOR_GN="device/soc/${VENDOR}/BUILD.gn"
BRD_VENDOR_GN="device/board/${VENDOR}/BUILD.gn"
BRD_CHIP_GN="device/board/${VENDOR}/${BOARD}/BUILD.gn"

# arch 探测：--arch 显式 > config.gni board_arch（生成产物权威）> PROJECT.md arch
[ -n "$ARCH" ] && AP_ARCH_OVERRIDE="$ARCH"
AP_GNI="$CFG_GNI"
ap_detect_arch   # 失败 exit 2

yaml_get() {  # yaml_get <dotted.path>
  python3 - "$YML" "$1" <<'PY' 2>/dev/null
import sys, yaml
try: d = yaml.safe_load(open(sys.argv[1])) or {}
except Exception: sys.exit(0)
cur = d
for k in sys.argv[2].split('.'):
    cur = (cur or {}).get(k) if isinstance(cur, dict) else None
print('' if cur is None else cur)
PY
}

MODE=$(yaml_get mode_decision.linker_mode)
LIBC=$(yaml_get porting_decision.libc)
NEWLIB_VARIANT=$(yaml_get porting_decision.newlib_variant)
LIBC_SOURCE=$(yaml_get porting_decision.libc_source)
TOOLCHAIN_LIBC=$(yaml_get sdk_index.toolchain_libc)
SCHEME_SRC=$(yaml_get sdk_index.scheme_source)
SDK_REL=$(yaml_get sdk_index.base_path)
SDK_LD=$(yaml_get linker_script.sdk_file)
ARCH_SOURCE=$(yaml_get porting_decision.arch_source)   # riscv32 的 arch 来源判定（sdk|in_tree|none）

if [ "$SCALARS_ONLY" = "1" ]; then
  echo "linker_mode        = $MODE       # 决定步骤 2/4/5/6 的全部形态"
  echo "libc               = $LIBC       # 决定 -nostdlib / --specs / --wrap"
  echo "newlib_variant     = $NEWLIB_VARIANT # full | nano"
  echo "libc_source        = $LIBC_SOURCE   # sdk | oh_default | unknown"
  echo "toolchain_libc     = $TOOLCHAIN_LIBC # 方案 C 库（自由文本，如 newlib）"
  echo "sdk_index.base_path= $SDK_REL    # 复制源根"
  echo "linker_script.sdk_file = $SDK_LD # merge 的 .ld"
  echo "arch_family        = $AP_FAMILY  # $(basename "$AP_PROFILE")（board_arch=${AP_BOARD_ARCH}）"
  [ "$AP_FAMILY" = "riscv32" ] && echo "arch_source        = ${ARCH_SOURCE:-?}  # sdk|in_tree|none"
  exit 0
fi

[ -f "$YML" ] || echo "⚠ 未找到 $YML——依赖 YAML 的检查将跳过"
if [ -z "$MODE" ]; then
  echo "⚠ linker_mode 读不到（YAML 缺失或字段为空）——所有按模式分叉的检查将跳过，而不是按 generate 误判"
fi

# 去注释视图（config.gni / BUILD.gn 的注释里常出现 board_arch、-T、force_link_libs 等字样）
gni() { sed 's/#.*//' "$1" 2>/dev/null; }
GNI_VIEW="$(gni "$CFG_GNI")"

ARCH="${ARCH:-$(grep -m1 '^arch:' PROJECT.md 2>/dev/null | sed 's/.*: *//' | tr -d ' \r')}"
KSRC="$(grep -m1 '^kernel_source:' PROJECT.md 2>/dev/null | sed 's/.*: *//' | tr -d ' \r')"
KSRC="${KSRC:-kernel/liteos_m}"

FAILS=0; SECTION=""; SEC_HAD=0; CUR=""
bad() { printf '   %-8s ✗ %s\n' "$CUR" "$*"; FAILS=$((FAILS+1)); }
ok()  { printf '   %-8s ✓ %s\n' "$CUR" "$*"; }
warn(){ printf '   %-8s ⚠ %s\n' "$CUR" "$*"; }
sec() { [ -n "$SECTION" ] && [ "$SEC_HAD" = "0" ] && echo "           （全通过）"; SECTION="$1"; SEC_HAD=0; echo; echo "== $1 =="; }
mark(){ CUR="$1"; SEC_HAD=1; }

echo "== 环境 =="
echo "  mode=$MODE  libc=$LIBC  arch=${ARCH:-?}  kernel_source=$KSRC"

# ══ 步骤 0  决策一致性（v4） ══════════════════════════════════════════
sec "步骤 0  决策一致性（v4）"
mark IK0-1
if [ -z "$LIBC" ]; then
  bad "porting_decision.libc 为空——禁止静默按 musl 继续（先补 sdk_analysis 步骤 6）"
elif [ "$LIBC" = "newlib" ]; then
  mark IK0-2
  [ "$LIBC_SOURCE" = "sdk" ] || warn "libc=newlib 但 libc_source=${LIBC_SOURCE:-空}（应为 sdk）"
  case "$TOOLCHAIN_LIBC" in
    newlib*) ok "方案 C 库=$TOOLCHAIN_LIBC（sdk 方案可用）" ;;
    *) bad "libc=newlib 但 sdk_index.toolchain_libc=${TOOLCHAIN_LIBC:-空}（应为 newlib 系）" ;;
  esac
  case "$NEWLIB_VARIANT" in
    full|nano) ok "newlib_variant=$NEWLIB_VARIANT" ;;
    "") warn "newlib 方案缺 newlib_variant（full|nano），按 full 处理" ;;
    *) bad "newlib_variant=$NEWLIB_VARIANT（只接受 full|nano）" ;;
  esac
  [ -n "$SCHEME_SRC" ] || warn "sdk 方案缺 sdk_index.scheme_source（方案出处不可复核）"
elif [ "$LIBC" = "musl" ]; then
  mark IK0-2
  [ -z "$NEWLIB_VARIANT" ] || warn "musl 方案不应填 newlib_variant=$NEWLIB_VARIANT"
  case "$LIBC_SOURCE" in
    oh_default|unknown|"") ok "libc=musl（无可用 GCC 方案 / 兜底）" ;;
    *) warn "libc=musl 但 libc_source=$LIBC_SOURCE（应为 oh_default/unknown）" ;;
  esac
else
  bad "porting_decision.libc=$LIBC（只接受 newlib|musl）"
fi

# ══ 步骤 1  内核导入 ═════════════════════════════════════════════════
sec "步骤 1  内核导入"

mark IK1-1
[ -d "$KSRC" ] && ok "$KSRC/ 存在" || bad "$KSRC/ 不存在——本任务须导入内核源码并接通 BUILD.gn/Kconfig"

mark IK1-2
# arch 目录检查按 family 分叉（import_kernel.md 步骤 1 的 arch 来源规则）
if [ -z "$ARCH" ] && [ -z "$AP_BOARD_ARCH" ]; then
  warn "读不到 arch（--arch / config.gni board_arch / PROJECT.md arch 均缺）——无法校验内核 arch 目录"
elif [ "$AP_FAMILY" = "cortex-m" ]; then
  # cortex-m（in-tree-first）——树内须有该变体目录（gcc 或 keil）
  if [ -d "$KSRC/arch/arm/$ARCH/gcc" ] || [ -d "$KSRC/arch/arm/$ARCH/keil" ] || [ -d "$KSRC/arch/arm/$ARCH" ]; then
    ok "$KSRC/arch/arm/$ARCH/ 存在"
  else
    bad "$KSRC/arch/arm/$ARCH/ 不存在——须参照最相近架构新增目录并实现 porting，再挂进 arch/arm/BUILD.gn"
  fi
elif [ "$AP_FAMILY" = "arm9" ]; then
  # arm9（in-tree-first）——目录由 profile board_config.arch_dir + variants.arm9.arch_subdir 给出
  ARCH_ROOT=$(ap_scalar board_config arch_dir)
  ARCH_SUB=$(ap_variant_field arm9 arch_subdir)
  [ "$ARCH_SUB" = "null" ] && ARCH_SUB=""
  ARM9_DIR=$(sed 's/#.*//' "$CFG_GNI" 2>/dev/null \
    | grep -oE 'board_cpu[[:space:]]*=[[:space:]]*"[^"]+"' | head -1 | sed 's/.*"\(.*\)"/\1/')
  ARM9_DIR="${ARM9_DIR:-arm9}"
  [ -n "$ARCH_SUB" ] || ARCH_SUB="$ARM9_DIR/gcc"
  if [ -n "$ARCH_ROOT" ]; then
    ARCH_PATH="$ARCH_ROOT/$ARCH_SUB"
  else
    ARCH_PATH="$KSRC/arch/arm/$ARM9_DIR/gcc"
  fi
  if [ -d "$ARCH_PATH" ]; then
    ok "$ARCH_PATH/ 存在（in_tree）"
  else
    bad "$ARCH_PATH/ 不存在——须补 porting（los_dispatch.S/los_exc.S/los_context.c/los_arch_context.h/los_timer.c/los_interrupt.c），再挂进 arch/arm/BUILD.gn"
  fi
elif [ "$AP_FAMILY" = "riscv32" ]; then
  case "$ARCH_SOURCE" in
    sdk)
      # SDK arch（SDK-first）随步骤 2 复制进 soc 层——查落盘 + board_cpu 两种取值（import_kernel.md 步骤 6）
      SDK_ARCH_DIR=$(find "$SDK_ROOT" -type d -path "*kernel_liteos_m/arch*" -name gcc 2>/dev/null | head -1)
      if [ -n "$SDK_ARCH_DIR" ]; then
        ok "SDK arch 就位：${SDK_ARCH_DIR#"$SDK_ROOT"/}"
        CPU_V=$(printf '%s\n' "$GNI_VIEW" | grep -E '^[[:space:]]*board_cpu[[:space:]]*=' | head -1 | sed 's/.*=[[:space:]]*"//;s/".*//')
        ARCH_V=$(printf '%s\n' "$GNI_VIEW" | grep -E '^[[:space:]]*board_arch[[:space:]]*=' | head -1 | sed 's/.*=[[:space:]]*"//;s/".*//')
        MARCH=$(printf '%s\n' "$GNI_VIEW" | grep -oE '\-march=[a-z0-9_]+' | head -1)
        if [ -z "$CPU_V" ] && [ -z "$ARCH_V" ]; then
          if printf '%s\n' "$GNI_VIEW" | grep -qE '^board[[:space:]]*='; then
            [ -n "$MARCH" ] \
              && ok "board_cpu/board_arch 均留空（arch_source=sdk）——树内 arch 不入选，-march 由 cflags 提供（$MARCH）" \
              || bad "arch_source=sdk 双空但 cflags 缺 -march/-mabi（架构参数无人提供）"
          else
            bad 'board_cpu/board_arch 双空时必须写 board = "<board>"（arch/BUILD.gn:48 惰性求值）'
          fi
        else
          bad "arch_source=sdk 时 board_cpu/board_arch 必须都留空（当前 cpu='$CPU_V' arch='$ARCH_V'）——见 import_kernel.md 步骤 6"
        fi
      else
        bad "arch_source=sdk 但 sdk/ 下未找到 kernel_liteos_m/arch/*/gcc——回步骤 2 核对复制范围"
      fi ;;
    in_tree)
      [ -d "$KSRC/arch/risc-v/riscv32/gcc" ] \
        && ok "$KSRC/arch/risc-v/riscv32/gcc/ 存在（in_tree）" \
        || bad "$KSRC/arch/risc-v/riscv32/gcc/ 不存在——arch_source=in_tree 但树内缺目录" ;;
    none)
      bad "arch_source=none（SDK 与树内皆无 arch）——超出支持边界，回报用户
        （唯一出路是内核扩展，不在适配范围）" ;;
    *)
      warn "porting_decision.arch_source 读不到（YAML 缺失或字段为空）——回 sdk_analysis 步骤 6 补该字段" ;;
  esac
fi

# ══ 步骤 2  复制 SDK ═════════════════════════════════════════════════
sec "步骤 2  复制 SDK"

mark IK2-1
if [ ! -d "$SDK_ROOT" ]; then
  bad "$SDK_ROOT/ 不存在——SDK 未复制"
elif [ -n "$SDK_REL" ]; then
  # 复制语义是 `cp -r <src>/${SDK_ROOT}/*  sdk/`——即 sdk/ 装的是 base_path 的**内容**，
  # 不保留 base_path 本身。所以先看内容，其次才看整目录被拷进去的情形。
  LEAF=$(basename "$SDK_REL")
  if find "$SDK_ROOT" -maxdepth 1 -type d -name "$LEAF" 2>/dev/null | grep . >/dev/null; then
    ok "sdk/$LEAF/ 存在（整目录复制）"
  elif [ -n "$(ls -A "$SDK_ROOT" 2>/dev/null)" ]; then
    ok "sdk/ 非空（base_path 内容已复制：$(ls -A "$SDK_ROOT" | head -3 | tr '\n' ' '))"
  else
    bad "sdk/ 为空——SDK 未复制"
  fi
else
  ok "$SDK_ROOT/ 存在（YAML 无 base_path，跳过内容核对）"
fi

mark IK2-2
if [ "$MODE" = "merge" ]; then
  if [ -z "$SDK_LD" ]; then
    warn "merge 但 YAML 的 linker_script.sdk_file 为空——无法核对 .ld"
  elif [ -f "$SDK_ROOT/$SDK_LD" ]; then
    ok "SDK .ld 已复制：$SDK_LD"
  else
    bad "merge 模式 .ld 未复制（$SDK_ROOT/$SDK_LD）——后续 GLS 要 edit 它"
  fi
fi

# ══ 步骤 3  建 SDK 集成配置层 ════════════════════════════════════════
sec "步骤 3  建 SDK 桥接头文件"

mark IK3-1
GLUE_CLI="$GLUE"      # --glue 显式指定的才做硬判定；探测结果只作提示，不覆盖 GLUE
if [ -z "$GLUE_CLI" ]; then
  # 探测候选：SDK 里 #include 了但文件不存在的 config/glue 头名（多数是 SDK 内部头，靠别的 -I 找到）
  DETECT=$(python3 - "$SDK_ROOT" <<'PY' 2>/dev/null
import os, re, sys
root = sys.argv[1]; want = set()
inc = re.compile(rb'#\s*include\s*[<"]([A-Za-z0-9_]*(?:config|glue)[A-Za-z0-9_]*)\.h[">]')
have = set()
for dp, _, fns in os.walk(root):
    for fn in fns:
        have.add(fn)
        if fn.endswith(('.c', '.h', '.s', '.S')):
            try: txt = open(os.path.join(dp, fn), 'rb').read()
            except Exception: continue
            for m in inc.finditer(txt): want.add(m.group(1).decode())
missing = sorted(n for n in want if n + '.h' not in have)
print(', '.join(missing[:5]))
PY
)
fi
if [ -z "$GLUE_CLI" ]; then
  warn "未指定 --glue——跳过配置头硬判定（按步骤 3.1 的 grep 结果传 --glue <名>）${DETECT:+；探测到的候选: $DETECT}"
else
  [ -f "$SDK_ROOT/$GLUE_CLI.h" ] && ok "配置头存在：$GLUE_CLI.h" \
    || bad "配置头 $SDK_ROOT/$GLUE_CLI.h 不存在（多期望名 SDK 还需各自的 3 行重定向包装）"
fi

mark IK3-2
[ -f "$SDK_ROOT/${VENDOR}_config/${VENDOR}_config.h" ] \
  && ok "兼容头存在：${VENDOR}_config/${VENDOR}_config.h" \
  || bad "兼容头 $SDK_ROOT/${VENDOR}_config/${VENDOR}_config.h 不存在"

mark IK3-3
if [ -f "$SDK_ROOT/$GLUE.h" ]; then
  grep -qE '#define[[:space:]]+__[A-Za-z0-9_]+_H__' "$SDK_ROOT/$GLUE.h" \
    && bad "配置头定义了 __*_H__ 形态守卫——预占他头守卫会使该头声明整体丢失且无诊断（改用 SDK_CONFIG_H 风格）" \
    || ok "配置头未预占他头守卫"
fi

# ══ 步骤 4  建 SDK BUILD.gn ══════════════════════════════════════════
sec "步骤 4  建 SDK BUILD.gn"

mark IK4-1
SDK_GN="$SDK_ROOT/BUILD.gn"
if [ ! -f "$SDK_GN" ]; then
  bad "$SDK_GN 不存在"
elif [ "$MODE" = "merge" ]; then
  grep -q 'module_group' "$SDK_GN" && ok "sdk/BUILD.gn 用 module_group（merge）" \
    || bad "merge 的 sdk/BUILD.gn 应是 module_group"
elif [ "$MODE" = "generate" ]; then
  grep -q 'static_library' "$SDK_GN" && ok "sdk/BUILD.gn 用 static_library（generate）" \
    || bad "generate 的 sdk/BUILD.gn 应是 static_library"
else
  warn "linker_mode 未知——跳过 sdk/BUILD.gn 的结构判定"
fi

mark IK4-2
if [ "$LIBC" = "musl" ] || [ "$LIBC" = "newlib" ]; then
  # needs_compile:false 的文件进 sources = 编了即 multiple definition（与 OH 冲突/重复定义）
  # newlib/musl 方案都适用：排除清单由 sdk_analysis 的 skip_files 决定
  if [ -f "$YML" ]; then
    NF=""
    while IFS= read -r p; do
      [ -z "$p" ] && continue
      b=$(basename "$p")
      # 精确 basename 匹配（非子串）——子串匹配下 los_pmutimer.c ⊃ timer.c 误报
      find "$SDK_ROOT" -name BUILD.gn -exec grep -Hv '^[[:space:]]*#' {} + 2>/dev/null \
        | grep -E "[\"/]${b}[\"']" >/dev/null && NF="$NF $b"
    done < <(sed -n 's/.*path: *"\?\([^",}]*\)"\?.*needs_compile: *false.*/\1/p' "$YML")
    [ -z "$NF" ] && ok "needs_compile:false 的文件均未进 sources" \
      || bad "sources 含 needs_compile:false 的文件:$NF（编了即 multiple definition / 与 OH 冲突）"
  else
    warn "未找到 $YML——跳过 needs_compile 校验"
  fi
fi

mark IK4-3
if [ -z "$MODE" ]; then
  warn "linker_mode 未知——跳过启动文件归属判定"
elif [ "$MODE" = "generate" ]; then
  grep -rq 'sys_vectors\|startup' "$SDK_ROOT" --include=BUILD.gn 2>/dev/null \
    && bad "generate 模式不应在 SDK BUILD.gn 引用启动文件（后续任务新写）" \
    || ok "generate 模式 SDK BUILD.gn 无启动文件"
fi

mark IK4-4
if [ "$MODE" = "merge" ] && [ -f "$SDK_GN" ]; then
  MISSING=""
  for m in $(sed -n '/modules[[:space:]]*=/,/]/p' "$SDK_GN" | grep -oE '"[^"]+"' | tr -d '"'); do
    [ "$m" = "liteos_m" ] && continue
    [ -d "$SDK_ROOT/$m" ] || { MISSING="$MISSING $m(目录不存在)"; continue; }
    [ -f "$SDK_ROOT/$m/BUILD.gn" ] || MISSING="$MISSING $m(无 BUILD.gn)"
  done
  [ -z "$MISSING" ] && ok "module_group 引用的子模块都有 BUILD.gn" \
    || bad "module_group 引用的子模块缺 BUILD.gn：$MISSING → GN internal error"
fi

# ══ 步骤 5  改三层 BUILD.gn 依赖 ═════════════════════════════════════
sec "步骤 5  改三层 BUILD.gn 依赖"

mark IK5-1
grep -q 'module_group' "$BRD_CHIP_GN" 2>/dev/null && ok "板级 chip 层用 module_group" \
  || bad "$BRD_CHIP_GN 应使用 module_group"

mark IK5-2
for gn in "$SOC_VENDOR_GN" "$BRD_VENDOR_GN"; do
  [ -f "$gn" ] || { bad "$gn 不存在"; continue; }
  if [ "$MODE" = "merge" ]; then
    grep -q 'module_group' "$gn" && ok "$(basename $(dirname $gn)) 厂商层用 module_group（merge）" \
      || bad "merge 的 $gn 应使用 module_group（自动提供 config(\"public\")）"
  elif [ "$MODE" = "generate" ]; then
    grep -q 'config("public")' "$gn" && ok "$(basename $(dirname $gn)) 厂商层自造 config(\"public\")（generate）" \
      || bad "generate 的 $gn 必须自造 config(\"public\")——构建系统硬引用 <vendor>:public，而 chip 层是纯 group 提供不了"
  else
    warn "linker_mode 未知——跳过 $gn 的结构判定"
  fi
done

mark IK5-3
if [ -f "$SOC_CHIP_GN" ]; then
  if [ "$MODE" = "merge" ]; then
    grep -q 'module_group' "$SOC_CHIP_GN" && grep -q 'board_config' "$SOC_CHIP_GN" \
      && ok "SoC chip 层 module_group + board_config（merge）" \
      || bad "merge 的 SoC chip 层应是 module_group + config(\"board_config\")"
  elif [ "$MODE" = "generate" ]; then
    if grep -q 'board_config' "$SOC_CHIP_GN"; then
      bad "generate 的 SoC chip 层不应有 board_config（不在 SoC 层集中链接）"
    elif grep -qE '^\s*group\(' "$SOC_CHIP_GN" && grep -q 'deps' "$SOC_CHIP_GN"; then
      ok "SoC chip 层 group + deps（generate）"
    else
      bad "generate 的 SoC chip 层应是 group + deps"
    fi
  else
    warn "linker_mode 未知——跳过 SoC chip 层的结构判定"
  fi
fi

mark IK5-4
grep -q 'sdk' "$SOC_CHIP_GN" 2>/dev/null && ok "SoC chip 层引用了 sdk" \
  || bad "$SOC_CHIP_GN 未引用 sdk 模块"

mark IK5-5
grep -q 'import.*liteos\.gni' "$SOC_CHIP_GN" 2>/dev/null && ok "SoC chip 层 import liteos.gni" \
  || bad "SoC chip 层必须 import liteos.gni"
for gn in "$SOC_VENDOR_GN" "$BRD_VENDOR_GN" "$BRD_CHIP_GN"; do
  grep -q 'import.*liteos\.gni' "$gn" 2>/dev/null \
    || warn "$gn 未 import liteos.gni——用 module_group/kernel_module 时必须（纯 group 布局可豁免）"
done

# ══ 步骤 6  补 config.gni ════════════════════════════════════════════
sec "步骤 6  补 config.gni"

if [ ! -f "$CFG_GNI" ]; then
  mark IK6-1; bad "$CFG_GNI 不存在"
else
  mark IK6-1
  A=$(printf '%s\n' "$GNI_VIEW" | grep -E '^[[:space:]]*board_arch' | head -1 | sed 's/.*= *"//;s/".*//')
  # 合法值按 profile（cortex-m：variants 字面值 armv6-m/armv7-m/armv7e-m；riscv32：rv32* 前缀；
  # riscv32·sdk 下留空合法——架构参数由 cflags -march 提供，import_kernel.md 步骤 6）
  if ap_board_arch_legal "$A"; then
    ok "board_arch=$A（$AP_FAMILY，profile 合法值）"
  elif [ "$AP_FAMILY" = "riscv32" ] && [ -z "$A" ] && [ "$ARCH_SOURCE" = "sdk" ] \
       && printf '%s\n' "$GNI_VIEW" | grep -qE '\-march='; then
    # 两者都留空 → arch/BUILD.gn:48 对 $board 惰性求值（esp32 分支）——board 变量缺失即 gn gen 中止
    if printf '%s\n' "$GNI_VIEW" | grep -qE '^board_cpu[[:space:]]*=[[:space:]]*""'; then
      printf '%s\n' "$GNI_VIEW" | grep -qE '^board[[:space:]]*=' \
        && ok "board_arch 留空（riscv32·sdk）——架构参数由 cflags -march 提供；两者都留空时必须的 board= 已定义" \
        || bad '两者都留空时必须同时写 board = "<board>"（arch/BUILD.gn:48 惰性求值 $board，缺了 gn gen 报 Undefined identifier）'
    else
      bad "board_arch 留空但 board_cpu 非空（arch_source=sdk 应双空）"
    fi
  else
    bad "board_arch 非法：'$A'（$AP_FAMILY 的合法值见 $(basename "$AP_PROFILE")；cortex-m 不是 \"arm\"，riscv32 须 rv32 前缀或 sdk 下留空）"
  fi

  mark IK6-2
  # 必需 include 项按 family：CMSIS 与 arch/arm/common 是 cortex-m 专属；riscv32 换 arch/risc-v/common
  D=""
  REQUIRED_INC=("liteos_m/include" "soc/${VENDOR}/${CHIP}/liteos_m" "utils_lite/include" "liteos_m/kernel/include")
  if [ "$AP_FAMILY" = "cortex-m" ]; then
    REQUIRED_INC+=("cmsis/CMSIS/Core/Include" "arch/arm/common")
  elif [ "$AP_FAMILY" = "arm9" ]; then
    # ARM9 无 CMSIS/NVIC：只要内核 arch 公共层；路径由 profile board_config.arch_dir 推导
    ARCH_ROOT=$(ap_scalar board_config arch_dir)
    ARCH_REL=${ARCH_ROOT#kernel/liteos_m/}
    [ "$ARCH_REL" = "$ARCH_ROOT" ] && ARCH_REL="arch/arm"
    REQUIRED_INC+=("$ARCH_REL/common")
  else
    REQUIRED_INC+=("arch/risc-v/common")
  fi
  for d in "${REQUIRED_INC[@]}"; do
    printf '%s\n' "$GNI_VIEW" | grep -q "$d" || D="$D $d"
  done
  [ -z "$D" ] && ok "board_include_dirs 必需项齐备（$AP_FAMILY）" || bad "board_include_dirs 缺少:$D"

  mark IK6-3
  # 架构标志类别按 profile toolchain.arch_flags：cortex-m 查 -mthumb，riscv32 查 -march/-mabi
  C=""
  if [ "$AP_FAMILY" = "cortex-m" ]; then
    ARCH_PAT='\-mthumb'
  elif [ "$AP_FAMILY" = "arm9" ]; then
    # 架构标志从 profile toolchain.arch_flags 推导（-march/-mabi 存在性），不再写死类别
    ARCH_FLAGS=$(ap_list toolchain arch_flags)
    ARCH_PAT=""
    printf '%s\n' "$ARCH_FLAGS" | grep -q -- '-march' && ARCH_PAT='-march='
    printf '%s\n' "$ARCH_FLAGS" | grep -q -- '-mabi'  && ARCH_PAT="${ARCH_PAT}${ARCH_PAT:+|}-mabi="
    [ -n "$ARCH_PAT" ] || ARCH_PAT='-march='
  else
    ARCH_PAT='-march=|-mabi='
  fi
  for pat in "$ARCH_PAT" '\-D__LITEOS_M__' 'NFILE_DESCRIPTORS=16' 'ffunction-sections' '\-O2' 'board_adapter_dir'; do
    printf '%s\n' "$GNI_VIEW" | grep -qE -- "$pat" || C="$C $pat"
  done
  # arm9：-marm 硬约束来自 profile toolchain.arch_flags；-mthumb 禁止仍是 Scope B（yml 只有 notes 文本）
  if [ "$AP_FAMILY" = "arm9" ]; then
    ARCH_FLAGS=${ARCH_FLAGS:-$(ap_list toolchain arch_flags)}
    printf '%s\n' "$ARCH_FLAGS" | grep -qx -- '-marm' \
      && { printf '%s\n' "$GNI_VIEW" | grep -qE -- '\-marm' || C="$C -marm"; }
    printf '%s\n' "$GNI_VIEW" | grep -qE -- '\-mthumb([^-]|$)' && C="$C -mthumb(与 -marm 冲突：musl optimized-routines 按 ARM 模式内联汇编)"
  fi
  # ABI 阻塞（profile toolchain.abi.blocked）：硬浮点 ABI（ilp32f/ilp32d）走 OH 内核 risc-v arch 是
  # 编译期+运行期双坑（MSTATUS_FS 不使能、TaskContext 无 FP 寄存器）——出现即报，不给"改 ABI 绕开"留门
  for b in $(ap_sublist toolchain abi blocked); do
    printf '%s\n' "$GNI_VIEW" | grep -q -- "-mabi=$b" && C="$C -mabi=$b(硬浮点 ABI 走 OH 内核，超出支持边界)"
  done
  [ -z "$C" ] && ok "board_cflags 类别齐备（$AP_FAMILY 架构标志）" || bad "config.gni 缺少:$C"

  # 工具链路径（import_kernel.md 步骤 6：自装工具链须绝对路径；prebuilts 内置可留空）
  TP=$(printf '%s\n' "$GNI_VIEW" | grep -E '^[[:space:]]*board_toolchain_path[[:space:]]*=' | head -1 | sed 's/.*=[[:space:]]*"//;s/".*//')
  case "$TP" in
    /*) [ -d "$TP" ] && ok "board_toolchain_path 绝对路径且存在" || bad "board_toolchain_path 目录不存在：$TP" ;;
    "") warn "board_toolchain_path 留空（靠 PATH 找工具链）——prebuilts 内置合法；自装工具链须绝对路径" ;;
    *) bad "board_toolchain_path 须绝对路径（GN 不展开 ~）：$TP" ;;
  esac
  if [ "$AP_FAMILY" = "cortex-m" ]; then
    printf '%s\n' "$GNI_VIEW" | grep -q '__VTOR_PRESENT' || warn "缺 -D__VTOR_PRESENT（厂商 CMSIS 头已提供则豁免）"
  elif [ "$AP_FAMILY" = "arm9" ]; then
    # -mcpu 覆盖要求由 profile toolchain.arch_flags 声明（-mcpu 在列表中）
    ARCH_FLAGS=${ARCH_FLAGS:-$(ap_list toolchain arch_flags)}
    if printf '%s\n' "$ARCH_FLAGS" | grep -qx -- '-mcpu'; then
      printf '%s\n' "$GNI_VIEW" | grep -qE -- '\-mcpu=' \
        || warn "缺 -mcpu=<核型号>（BUILDCONFIG 由 board_cpu=arm9 生成的 -mcpu=arm9 非实际核，须 board_cflags 覆盖为 arm968e-s 等）"
    fi
  else
    printf '%s\n' "$GNI_VIEW" | grep -q '__RISC_V__' || warn "缺 -D__RISC_V__（profile toolchain.defines；qemu config.gni:77 实证）"
  fi
  printf '%s\n' "$GNI_VIEW" | grep -q '_POSIX_VERSION' || warn "缺 -D_POSIX_VERSION=200809L（仅特定 musl 版本组合需要）"

  mark IK6-4
  # build/lite/config/BUILD.gn 的 config("board_config") 对这 4 个变量**无 defined() 保护**，
  # 任一未定义 → gn gen 直接 Undefined identifier。create_project 只给空值，内容在本任务补齐。
  MISSV=""
  for v in board_cflags board_cxx_flags board_ld_flags board_include_dirs; do
    printf '%s\n' "$GNI_VIEW" | grep -qE "^[[:space:]]*${v}[[:space:]]*=" || MISSV="$MISSV $v"
  done
  [ -z "$MISSV" ] && ok "4 个 load-bearing 变量均已定义（board_cflags/board_cxx_flags/board_ld_flags/board_include_dirs）" \
    || bad "config.gni 未定义:$MISSV —— build/lite/config/BUILD.gn 无 defined() 保护，gn gen 直接失败"
  printf '%s\n' "$GNI_VIEW" | grep -qE '^[[:space:]]*board_cxx_flags[[:space:]]*=[[:space:]]*\[\]' \
    && warn "board_cxx_flags 仍为空列表——应为同 cflags 但用 -std=c++17 替代 -std=c99（见步骤 6）"

  mark IK6-5
  if printf '%s\n' "$GNI_VIEW" | grep -q 'board_ld_flags'; then
    L=""
    printf '%s\n' "$GNI_VIEW" | grep -q 'gc-sections'   || L="$L gc-sections"
    printf '%s\n' "$GNI_VIEW" | grep -q 'build-id=none' || L="$L build-id=none"
    if [ "$LIBC" = "musl" ]; then
      printf '%s\n' "$GNI_VIEW" | grep -q 'nostdlib' || L="$L -nostdlib"
    elif [ "$LIBC" = "newlib" ]; then
      printf '%s\n' "$GNI_VIEW" | grep -q 'nosys.specs' || L="$L --specs=nosys.specs"
      if [ "$NEWLIB_VARIANT" = "nano" ]; then
        printf '%s\n' "$GNI_VIEW" | grep -q 'nano.specs' || L="$L --specs=nano.specs"
      fi
    fi
    [ -z "$L" ] && ok "board_ld_flags 段齐备" || bad "board_ld_flags 缺少:$L"
  else
    bad "config.gni 无 board_ld_flags——build/lite/config/BUILD.gn 无 defined() 保护，未定义即 GN gen 失败"
  fi

  mark IK6-6
  if printf '%s\n' "$GNI_VIEW" | grep -q 'force_link_libs'; then
    printf '%s\n' "$GNI_VIEW" | grep -q 'read_file' \
      && ok "force_link_libs 由 read_file(config.json) 动态生成" \
      || bad "force_link_libs 应来自 read_file(\"\${product_path}/config.json\")，不能硬编码"
  else
    bad "config.gni 无 force_link_libs（XTS bootstrap 强链清单，本任务一次成型）"
  fi

  mark IK6-7
  if [ "$LIBC" = "newlib" ]; then
    W=""
    for s in _malloc_r _free_r _realloc_r _calloc_r _memalign_r _malloc_usable_size_r; do
      printf '%s\n' "$GNI_VIEW" | grep -q -- "--wrap=$s" || W="$W $s"
    done
    [ -z "$W" ] && ok "newlib 的 --wrap 六连齐备" || bad "newlib 缺少 --wrap:$W"
  fi
fi

# ══ 跨步骤 ══════════════════════════════════════════════════════════
sec "跨步骤  -T 归属排他（双挂 = MEMORY region 重定义）"

mark IKX-1
if [ -f "$SOC_CHIP_GN" ]; then
  if [ "$MODE" = "merge" ]; then
    printf '%s\n' "$GNI_VIEW" | grep -qE '\-T.*\.ld' \
      && bad "merge 的 config.gni 不应有 -T（唯一归属 SoC board_config，双挂 = MEMORY region 重定义）" \
      || ok "merge：config.gni 无 -T（归属 SoC board_config）"
  elif [ "$MODE" = "generate" ]; then
    printf '%s\n' "$GNI_VIEW" | grep -qE '\-T.*linker/' \
      && ok "generate：config.gni 有 -T 指向 linker/<chip>.ld" \
      || bad "generate 的 config.gni 缺 -T 指向 //device/board/…/linker/<chip>.ld"
  else
    warn "linker_mode 未知——跳过 -T 归属排他检查"
  fi
fi

[ "$SEC_HAD" = "0" ] && echo "           （全通过）"

echo
if [ "$FAILS" -gt 0 ]; then
  echo "== 结果：$FAILS 项 ✗ —— 交付前必须清零 =="
  exit 1
fi
echo "== 结果：全部通过 =="
