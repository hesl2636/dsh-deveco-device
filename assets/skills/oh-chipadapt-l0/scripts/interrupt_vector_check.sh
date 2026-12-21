#!/usr/bin/env bash
# interrupt_vector_check.sh — generate_interrupt_vector（merge 模式）节点的语义检查
#
# 契约（contracts/interrupt_vector_merge.contract.yml）只放调用本脚本（产物路径因
# arch 而异：oh_exception_handlers.c 是 cortex-m 专属，原契约 ①「file_exists」已下沉本脚本 S0）。
# 检查编号 S<组>-<序号>，与 interrupt_vector_merge.md（cortex-m）/ interrupt_vector_riscv.md
#（riscv32 单篇）「怎么校验」对应。riscv32 分支按 SA 契约 porting_decision.arch_source 再分叉：
#   in_tree → mtvec 改指内核 HalTrapVector + 板级胶水（树内 arch 消费清单）；
#   sdk     → mtvec 不改 + 不建胶水文件（SDK arch 自带中断实现，零修改只核对）。
#
# ── 契约→脚本迁移映射（critical→✗(bad)；ARM/RISC-V 双向回归的对照表）──
# | 原契约断言                              | 原严重级 | 本脚本落点               |
# |-----------------------------------------|----------|-------------------------|
# | ① oh_exception_handlers.c 存在 [cortex-m] | critical | S0（cortex-m 分支，bad）|
# | ② 语义检查脚本                           | critical | 本体（两 arch 分叉）    |
#
# 用法:
#   interrupt_vector_check.sh --vendor <v> --chip <c> [--arch <a>] [--root .]
#
# 退出码: 0 = 全部通过（允许 ⚠）；1 = 存在 ✗；2 = 用法/环境/arch 不可判定
set -uo pipefail

# arch profile 库（source 于 cd 之前——$0 相对路径在此刻才有效）
# shellcheck source=arch_profile.sh
source "$(dirname "$0")/arch_profile.sh"

VENDOR=""; CHIP=""; ARCH=""; ROOT="."
while [ $# -gt 0 ]; do
  case "$1" in
    --vendor) VENDOR="$2"; shift 2 ;;
    --chip)   CHIP="$2";   shift 2 ;;
    --arch)   ARCH="$2";   shift 2 ;;
    --root)   ROOT="$2";   shift 2 ;;
    -h|--help) sed -n '2,24p' "$0"; exit 0 ;;
    *) echo "未知参数: $1" >&2; exit 2 ;;
  esac
done
[ -n "$VENDOR" ] && [ -n "$CHIP" ] || { echo "ERROR: 至少需要 --vendor 与 --chip" >&2; exit 2; }
cd "$ROOT" || { echo "ERROR: 无法进入 --root=$ROOT" >&2; exit 2; }

YML=".conductor/contracts/sdk_analysis_${CHIP}.yml"
SOC="device/soc/${VENDOR}/${CHIP}"
BOARD_GNI="device/board/${VENDOR}/${CHIP}/liteos_m/config.gni"
C="$SOC/liteos_m/kernel_adapt/oh_exception_handlers.c"

FAILS=0; PASSES=0; WARNS=0
ok()   { echo "  ✓ $*"; PASSES=$((PASSES+1)); }
bad()  { echo "  ✗ $*"; FAILS=$((FAILS+1)); }
warn() { echo "  ⚠ $*"; WARNS=$((WARNS+1)); }

# arch 探测：--arch 显式 > config.gni board_arch > PROJECT.md arch
[ -n "$ARCH" ] && AP_ARCH_OVERRIDE="$ARCH"
AP_GNI="$BOARD_GNI"
ap_detect_arch   # 失败 exit 2（fail-closed）

echo "== 架构：$AP_FAMILY（board_arch=${AP_BOARD_ARCH:-?}，profile=$(basename "$AP_PROFILE")） =="

# ── arm9 桥接定位（A-S0/A-S1 共用）────────────────────────────────────────
# 不按「首个 grep 命中」猜文件：先用真实指令序列筛（排除 .quad/注释/.extern），
# 再优先 BUILD.gn sources 内的编译变体，再看 profile interrupt.handler_bridge 的指令级引用数。
# 背景：bk7238 SDK 有 4 个 .S 含 "0x400000"（liteos/FreeRTOS/alios 变体 + chacha 的
# .quad 0x400000004），head -1 会随目录遍历顺序偶发选错。
_iv_has_ram_dispatch() { # <file> <table>：LDR Rn,=表 → LDR Rm,[Rn] → BX Rm
  awk -v tbl="$(printf '%s' "$2" | tr '[:lower:]' '[:upper:]')" '
    function code(s) { sub(/[@;].*/, "", s); sub(/\/\/.*/, "", s); return s }
    {
      raw = $0; sub(/^[ \t]+/, "", raw)
      if (raw ~ /^([@;#]|\/\/|\/\*|\*)/) next
      line = toupper(code($0))
      if (line ~ /^[ \t]*$/) next
      if (stage == 0) {
        re = "LDR[ \t]+R[0-9A-Z]+[ \t]*,[ \t]*=[ \t]*" tbl "([^0-9A-F]|$)"
        if (match(line, re)) {
          rest = substr(line, RSTART); match(rest, /R[0-9A-Z]+/)
          base = substr(rest, RSTART, RLENGTH); stage = 1; next
        }
      } else if (stage == 1) {
        if (line ~ ("LDR[ \t]+R[0-9A-Z]+[ \t]*,[ \t]*\\[" base "\\]")) { stage = 2; next }
        stage = 0
      } else if (stage == 2) {
        if (line ~ /BX[ \t]+R[0-9A-Z]+/) { found = 1; exit }
        stage = 0
      }
    }
    END { exit !found }
  ' "$1"
}

_iv_bridge_has_ref() { # <file> <symbol>：只认指令级引用（B/BL/条件跳转/LDR），排除声明与注释
  awk -v s="$(printf '%s' "$2" | tr '[:lower:]' '[:upper:]')" '
    function code(x) { sub(/[@;].*/, "", x); sub(/\/\/.*/, "", x); sub(/\/\*.*/, "", x); return x }
    {
      raw = $0; sub(/^[ \t]+/, "", raw)
      if (raw ~ /^([@;#]|\/\/|\/\*|\*)/) next
      line = toupper(code($0))
      if (line !~ /^[ \t]*(B|LDR)/) next
      if (line ~ ("(^|[^A-Z0-9_])" s "([^A-Z0-9_]|$)")) { found = 1; exit }
    }
    END { exit !found }
  ' "$1"
}

_iv_bridge_ref_count() { # <file> <map lines>：命中 profile 桥接符号的个数
  local n=0 k sym
  while IFS='=' read -r k sym; do
    [ -n "$sym" ] || continue
    case "$sym" in null|NULL) continue ;; esac
    _iv_bridge_has_ref "$1" "$sym" && n=$((n + 1))
  done <<< "$2"
  printf '%s' "$n"
}

_iv_is_build_source() { # <file.S>：是否出现在非注释的 BUILD.gn sources 行
  local base gn
  base=$(basename "$1")
  while IFS= read -r gn; do
    [ -n "$gn" ] || continue
    grep -vE '^[[:space:]]*#' "$gn" 2>/dev/null | grep -qF "$base\"" && return 0
  done < <(grep -rlF "$base\"" "$SOC/sdk" --include=BUILD.gn 2>/dev/null)
  return 1
}

_iv_pick_bridge_file() { # <table> <map lines> → 命中文件（空=无真实分发表跳转）
  local best="" best_score=-1 best_listed=0 f score listed
  while IFS= read -r f; do
    [ -n "$f" ] || continue
    _iv_has_ram_dispatch "$f" "$1" || continue
    score=$(_iv_bridge_ref_count "$f" "$2")
    listed=0
    _iv_is_build_source "$f" && listed=1
    # 先比「是否进编译清单」（FreeRTOS/alios 变体通常不在），再比 profile 桥接符号命中数
    if [ "$listed" -gt "$best_listed" ] || { [ "$listed" -eq "$best_listed" ] && [ "$score" -gt "$best_score" ]; }; then
      best="$f"; best_score="$score"; best_listed="$listed"
    fi
  done < <(grep -rliE "LDR[[:space:]]+[A-Za-z0-9_]+[[:space:]]*,[[:space:]]*=${1}([^0-9A-Fa-f]|$)" "$SOC/sdk" --include='*.S' 2>/dev/null)
  printf '%s' "$best"
}

# ════════════════════════ arm9 分支：厂商向量表 + RAM 分发表（merge，无 OH 侧桥接产物）═══
# ARM9 经典异常模型：0x0 的 8 槽向量表（B 复位 + 7×ldr pc）+ 0x20 字面量池 + 0x3C magic；
# handler 经 RAM 分发表（0x400000 起）间接跳转。启动/向量全为厂商汇编，OH 侧无产物。
if [ "$AP_FAMILY" = "arm9" ]; then
  RD_TBL=$(ap_subscalar startup vector ram_dispatch_table)   # 0x400000
  MAGIC=$(ap_subscalar startup vector magic_word)            # 0xDEADBEEF
  SLOTS=$(ap_subscalar startup vector system_slots)          # 8
  BRIDGE=$(ap_map interrupt handler_bridge)                  # swi=HalExceptSwiHdl ...
  ENTRY_SYM=$(ap_scalar linker entry)                        # _vector_start
  TABLE_SEC=$(ap_subscalar startup vector table_section)     # .vectors
  RESET_SYM=$(ap_scalar startup entry_symbol)                # boot_reset
  ENTRY_SEC=$(ap_scalar startup entry_section)               # .boot
  GEN_FILE=$(ap_scalar startup generate_file)                # null（本 family 无 OH 生成启动文件）
  API_NAMES=$(ap_sublist interrupt board_glue api_names)     # intc_*
  TABLE_SEC_RE=$(printf '%s' "$TABLE_SEC" | sed 's/\./\\./g')
  BR_FILE=""
  [ -n "$RD_TBL" ] && BR_FILE=$(_iv_pick_bridge_file "$RD_TBL" "$BRIDGE")
  [ -n "$ENTRY_SYM" ] || bad "profile 缺 linker.entry"
  [ -n "$TABLE_SEC" ] || bad "profile 缺 startup.vector.table_section"
  [ -n "$RESET_SYM" ] || bad "profile 缺 startup.entry_symbol"
  [ -n "$ENTRY_SEC" ] || bad "profile 缺 startup.entry_section"

  echo "== A-S0 产物（merge：厂商 $TABLE_SEC + $RESET_SYM，无 OH 启动文件） =="
  # 向量表定位：优先与「OH 桥接 handler（RAM 分发表 + profile 桥接符号）」同目录的 .vectors 文件——
  # 厂商启动模块通常把 vectors 与 handlers 放在一起；SDK 自带的参考 arch port 在同树但不在编译链上。
  if [ -n "$BR_FILE" ]; then
    VEC_S=$(grep -rls "\\.section[[:space:]]*\"${TABLE_SEC_RE}\"" "$(dirname "$BR_FILE")" --include='*.S' 2>/dev/null | head -1)
  fi
  [ -n "${VEC_S:-}" ] || VEC_S=$(grep -rls "\\.section[[:space:]]*\"${TABLE_SEC_RE}\"" "$SOC/sdk" --include='*.S' 2>/dev/null | head -1)
  if [ -z "$VEC_S" ]; then
    bad "$SOC/sdk/ 下找不到 $TABLE_SEC 段定义——ARM9 异常向量表缺失，启动即跑飞"
  else
    ok "厂商向量表：${VEC_S#"$SOC/sdk"/}"
    grep -qE "^[[:space:]]*${ENTRY_SYM}:" "$VEC_S" && ok "向量表标签 $ENTRY_SYM" \
      || bad "缺 $ENTRY_SYM 标签（.ld 的 ENTRY 依赖）"
    grep -qiE "^[[:space:]]*b[[:space:]]+${RESET_SYM}" "$VEC_S" && ok "首槽 B $RESET_SYM（复位跳转，不是初始 SP）" \
      || bad "首槽不是 B $RESET_SYM——ARM9 首槽是跳转指令，写成 SP/ldr 即启动失败"
    N=$(grep -cE '^[[:space:]]*ldr[[:space:]]+pc' "$VEC_S")
    EXPECT=7
    case "${SLOTS:-}" in ''|*[!0-9]*) : ;; *) EXPECT=$((SLOTS - 1)) ;; esac
    [ "$N" -ge "$EXPECT" ] && ok "向量槽 ldr pc 数量 $N（≥$EXPECT，总槽位 ${SLOTS}）" \
      || bad "向量槽 ldr pc 仅 $N 处（<$EXPECT——总槽位 ${SLOTS} 的布局不完整，异常号错位）"
    _iv_is_build_source "$VEC_S" \
      && ok "$(basename "$VEC_S") 已进 BUILD.gn sources" \
      || bad "$(basename "$VEC_S") 未进任何 BUILD.gn——向量表不会被编译"
  fi
  if [ -n "$MAGIC" ]; then
    MH=$(printf '%s' "$MAGIC" | sed 's/^0[xX]//')
    grep -rqis "$MH" "$SOC/sdk" --include='*.S' 2>/dev/null && ok "厂商 magic $MAGIC 在位" \
      || bad "未见 magic $MAGIC——打包器/工具链体检可能依赖（profile startup.vector.magic_word）"
  fi

  echo "== A-S1 handler 桥接（向量 → RAM 分发表 $RD_TBL → 内核 HalExcept*） =="
  if [ -z "$RD_TBL" ]; then
    warn "profile 未给 startup.vector.ram_dispatch_table——跳过桥接检查"
  elif [ -z "$BR_FILE" ]; then
    bad "找不到对 RAM 分发表 $RD_TBL 的真实间接跳转（LDR Rn,=$RD_TBL → LDR Rm,[Rn] → BX Rm）——SWI/IRQ/FIQ 无法到达内核 handler"
  else
    ok "RAM 分发表间接跳转：${BR_FILE#"$SOC/sdk"/}（LDR → LDR → BX）"
    if [ -z "$BRIDGE" ]; then
      warn "profile 未给 interrupt.handler_bridge——桥接目标无法按 profile 求值"
    else
      # 逐项读 profile 的 handler_bridge（不再硬编码 HalExceptSwiHdl/IrqHdl/FiqHdl）；
      # 只认指令级引用，.extern/.globl/注释不算
      MISS=""; NB=0
      while IFS='=' read -r k sym; do
        [ -n "$sym" ] || continue
        case "$sym" in null|NULL) continue ;; esac
        NB=$((NB + 1))
        _iv_bridge_has_ref "$BR_FILE" "$sym" || MISS="$MISS $k=$sym"
      done <<< "$BRIDGE"
      [ -z "$MISS" ] && ok "profile handler_bridge $NB 项均在位（向量 → RAM 表 → 目标）" \
        || bad "桥接缺:$MISS（对应异常落到默认死循环）"
    fi
  fi

  echo "== A-S2 板级胶水（RAM 分发表填充 + 厂商 ISR 链表分发） =="
  BOARD_SRC="device/board/${VENDOR}/${CHIP}/liteos_m/src"
  INIT_FN=$(printf '%s\n' "$API_NAMES" | grep -m1 '^intc_init$')
  IRQ_FN=$(printf '%s\n' "$API_NAMES" | grep -m1 '^intc_irq$')
  if [ -z "$INIT_FN" ] || [ -z "$IRQ_FN" ]; then
    bad "profile interrupt.board_glue.api_names 缺 intc_init/intc_irq——无法校验板级胶水"
  else
    if grep -rqs 'HalPreInterruptHandler' "$BOARD_SRC" 2>/dev/null; then
      grep -rqs "$IRQ_FN" "$BOARD_SRC" 2>/dev/null \
        && ok "HalPreInterruptHandler → ${IRQ_FN}()（厂商 ISR 链表分发）" \
        || bad "HalPreInterruptHandler 存在但未调 ${IRQ_FN}()——预编译驱动注册的 ISR 永不执行"
    else
      warn "未见 HalPreInterruptHandler 覆盖（内核 arch/arm/common 的弱符号只覆盖内核注册者，厂商 ISR 链表会断）"
    fi
    if grep -rqs "$INIT_FN" "$BOARD_SRC" "$SOC/liteos_m" 2>/dev/null; then
      ok "$INIT_FN 有调用点（填 RAM 分发表 + 开全局 IRQ）"
    elif grep -rqs "${INIT_FN}[[:space:]]*(" "$SOC/sdk" --include='*.c' 2>/dev/null; then
      ok "$INIT_FN 由厂商 SDK 调用（func_init_basic 链）——确认未被移植 stub 掉"
    else
      bad "找不到 $INIT_FN 调用——RAM 分发表全 0，SWI/IRQ 跳 0 重进 bootloader（表现为『Entering scheduler 后静默』）"
    fi
  fi

  echo "== A-S3 边界：无 OH 生成产物、.vectors 段被链接脚本保留 =="
  [ -f "$C" ] && bad "不应创建 oh_exception_handlers.c（cortex-m 专属桥接产物）" \
    || ok "未创建 oh_exception_handlers.c"
  GEN=""
  for f in "device/board/${VENDOR}/${CHIP}/liteos_m/src/startup_${CHIP}.S" \
           "device/board/${VENDOR}/${CHIP}/liteos_m/src/los_start.S"; do
    [ -f "$f" ] && GEN="$GEN $(basename "$f")"
  done
  [ -z "$GEN" ] && ok "未创建 startup_*.S / los_start.S（arm9：startup.generate_file=${GEN_FILE:-空}）" \
    || bad "不应创建$GEN（arm9 启动/向量唯一来源是厂商汇编）"
  LDK=""
  [ -n "$TABLE_SEC_RE" ] && LDK=$(grep -rls "KEEP.*${TABLE_SEC_RE}" "device/soc/${VENDOR}/${CHIP}/sdk" --include='*.ld' --include='*.lds' 2>/dev/null | head -1)
  if [ -n "$LDK" ]; then
    ok "$TABLE_SEC 段被 KEEP 保留（${LDK#"$SOC/sdk"/}）"
    if [ -n "$ENTRY_SEC" ] && grep -qF -- "$ENTRY_SEC" "$LDK"; then
      ok "$ENTRY_SEC 段已保留（厂商 $RESET_SYM 落点）"
    else
      warn ".ld 未见 $ENTRY_SEC 段（$RESET_SYM 无落点）"
    fi
  else
    bad "未找到 KEEP($TABLE_SEC) 的链接脚本——--gc-sections 会删掉向量表"
  fi

  echo
  if [ "$FAILS" -gt 0 ]; then
    echo "== 结果：$FAILS 项 ✗ —— 交付前必须清零 =="; exit 1
  fi
  SUM="== 结果：全部通过（$PASSES 项 ✓"
  [ "$WARNS" -gt 0 ] && SUM="$SUM, $WARNS 项 ⚠"
  echo "$SUM）=="
  exit 0
fi

# ════════════════════════ riscv32 分支：mtvec + 板级胶水（merge，按 arch_source 分叉）════════════════════════
if [ "$AP_FAMILY" = "riscv32" ]; then
  AS=$(ap_arch_source "$YML")   # sdk → SDK arch 自洽模型；in_tree/空 → 树内 arch 模型
  SDK_REL=$(python3 - "$YML" <<'PY' 2>/dev/null
import sys, yaml
try: d = yaml.safe_load(open(sys.argv[1])) or {}
except Exception: sys.exit(0)
print(((d.get('startup_code') or {}).get('sdk_file')) or '')
PY
)
  STARTUP="$SOC/sdk/${SDK_REL}"
  if [ ! -f "$STARTUP" ]; then
    STARTUP=$(find "$SOC/sdk" -name "$(basename "${SDK_REL:-startup}")" -o -name "*.S" -o -name "*.s" 2>/dev/null | head -1)
  fi
  HAL="device/board/${VENDOR}/${CHIP}/liteos_m/src/$(ap_subscalar interrupt board_glue file)"
  SOC_H="device/board/${VENDOR}/${CHIP}/liteos_m/$(ap_subscalar interrupt board_glue soc_header)"

  if [ "$AS" = "sdk" ]; then
    # ── arch_source=sdk：SDK 自带向量模型（g_archHwiOps/g_archTickTimer），零修改只核对 ──
    echo "== R-S1 mtvec 不改（arch_source=sdk——SDK 向量表原样保留） =="
    if [ -z "$STARTUP" ] || [ ! -f "$STARTUP" ]; then
      bad "sdk/ 下找不到 SDK 启动文件（YAML sdk_file=${SDK_REL:-空}）——回 import_kernel 步骤 2 核对"
    elif grep -qF -- 'HalTrapVector' "$STARTUP"; then
      bad "SDK 启动出现 HalTrapVector——树内 arch 专属符号（SDK arch 不编译树内 los_exc.S，链接必 undefined；应保留 SDK 自己的向量设置）"
    elif grep -q 'mtvec' "$STARTUP"; then
      ok "mtvec 保持 SDK 原样（未被改指树内符号，$(basename "$STARTUP")）"
    else
      bad "SDK 启动未见 mtvec 写入——向量模型存疑，回 SA 契约 vector 块核对"
    fi

    echo "== R-S2 板级胶水不创建（arch_source=sdk——api_required 是树内 arch 的消费清单，SDK arch 无消费者） =="
    [ -f "$HAL" ] && bad "不应创建 $HAL（树内 arch 的板级胶水；SDK arch 中断/tick 自供）" \
      || ok "未创建 $(basename "$HAL")"
    [ -f "$SOC_H" ] && bad "不应创建 $SOC_H（树内 los_timer.c 的板级依赖；SDK arch tick 源自供）" \
      || ok "未创建 $SOC_H"
  else
    # ── arch_source=in_tree：mtvec 改指内核 + 板级胶水（树内 arch 消费清单） ──
    echo "== R-S1 SDK 启动的 mtvec 指向（in_tree：唯一改动点，1–2 步） =="
    if [ -z "$STARTUP" ] || [ ! -f "$STARTUP" ]; then
      bad "sdk/ 下找不到 SDK 启动文件（YAML sdk_file=${SDK_REL:-空}）——回 import_kernel 步骤 2 核对"
    elif grep -qF -- 'HalTrapVector' "$STARTUP" && grep -qE 'csrw\s+mtvec|mtvec' "$STARTUP"; then
      ok "SDK 启动已把 mtvec 指向内核 HalTrapVector（$(basename "$STARTUP")）"
    else
      bad "SDK 启动未见 HalTrapVector 的 mtvec 写入——merge 模式的唯一必改点（interrupt_vector_riscv.md「merge 模式（arch_source=in_tree）
」节）"
    fi

    echo "== R-S2 板级胶水（断言清单读 profile interrupt.board_glue，与 generate 模式相同产物） =="
    if [ ! -f "$HAL" ]; then
      bad "$HAL 不存在"
    else
      MISS=""
      for fn in $(ap_sublist interrupt board_glue api_required); do
        grep -qE "(VOID|void)[[:space:]]+${fn}[[:space:]]*\(" "$HAL" || MISS="$MISS $fn"
      done
      [ -z "$MISS" ] && ok "$(basename "$HAL") 内核硬依赖函数齐备" || bad "$(basename "$HAL") 缺:$MISS"
    fi
    if [ ! -f "$SOC_H" ]; then
      bad "$SOC_H 不存在"
    else
      MISS=""
      for m in $(ap_sublist interrupt board_glue soc_defines); do
        grep -qE "#define[[:space:]]+${m}\b" "$SOC_H" || MISS="$MISS $m"
      done
      [ -z "$MISS" ] && ok "$(basename "$SOC_H") 地址宏齐备" || bad "$(basename "$SOC_H") 缺:$MISS"
    fi
  fi

  echo "== R-S3 边界：无 ARM 对偶产物、无 los_start.S（merge 特征） =="
  [ -f "$C" ] && bad "不应创建 oh_exception_handlers.c（cortex-m 专属桥接产物）" \
    || ok "未创建 oh_exception_handlers.c"
  LS="device/board/${VENDOR}/${CHIP}/liteos_m/src/los_start.S"
  [ -f "$LS" ] && bad "不应创建 los_start.S（merge 用 SDK 启动）" || ok "未创建 los_start.S"

  echo
  if [ "$FAILS" -gt 0 ]; then
    echo "== 结果：$FAILS 项 ✗ —— 交付前必须清零 =="; exit 1
  fi
  SUM="== 结果：全部通过（$PASSES 项 ✓"
  [ "$WARNS" -gt 0 ] && SUM="$SUM, $WARNS 项 ⚠"
  echo "$SUM）=="
  exit 0
fi

# ════════════════════════ cortex-m 分支（既有逻辑，S0 承接原契约 file_exists）════════════════════════

echo "== S0 产物（原契约 ①，cortex-m 专属路径） =="
[ -f "$C" ] && ok "oh_exception_handlers.c 存在" || bad "$C 不存在"

# 本芯片 arch 目录：board_cpu（config.gni）是权威，与内核 arch 目录同名
if [ -z "$ARCH" ]; then
  ARCH=$(grep -oE 'board_cpu[[:space:]]*=[[:space:]]*"[^"]+"' "$BOARD_GNI" 2>/dev/null | head -1 | sed 's/.*"\(.*\)"/\1/')
  [ -n "$ARCH" ] || ARCH=$(ls kernel/liteos_m/arch/arm/ 2>/dev/null | grep -m1 '^cortex-')
fi
[ -n "$ARCH" ] || warn "无法确定 arch——桥接目标存在性检查将退化为全 arch 目录搜索"
ARCH_DIR="kernel/liteos_m/arch/arm/$ARCH"

# 一次 python 解析取三样：handler 名 / 桥接目标 / sdk_file（避免重复起解释器）
NAMES=""; TARGETS=""; SDK_REL=""
if [ -f "$YML" ]; then
  mapfile -t Y < <(python3 - "$YML" <<'PY' 2>/dev/null
import sys, yaml
d = yaml.safe_load(open(sys.argv[1])) or {}
sc = d.get('startup_code', {}) or {}
hs = (sc.get('weak_mechanism', {}) or {}).get('handlers', []) or []
keep = [x for x in hs if x.get('needs_override', True) and x.get('oh_target') not in (None, 'null')]
print(' '.join(x['name'] for x in keep))
print(' '.join(x['oh_target'] for x in keep))
print(sc.get('sdk_file') or '')
PY
  )
  NAMES=${Y[0]:-}; TARGETS=${Y[1]:-}; SDK_REL=${Y[2]:-}
fi

echo "== S1 前置：YAML / 启动文件 =="
if [ ! -f "$YML" ]; then
  bad "缺少 $YML"
elif [ -z "$NAMES" ]; then
  bad "$YML 的 startup_code.weak_mechanism.handlers 无 needs_override 项"
else
  ok "handlers 取到 $(wc -w <<< "$NAMES") 个 needs_override 项"
  if ls "$SOC/sdk"/*"$SDK_REL" >/dev/null 2>&1; then
    ok "sdk_file 在 soc 层可定位：$SDK_REL"
  else
    warn "sdk_file=$SDK_REL 未在 sdk/ 下直接命中——确认 import_kernel 落盘层数"
  fi
fi

echo "== S2 产物内容：oh_exception_handlers.c（存在性已在 S0 断言） =="
if [ ! -f "$C" ]; then
  warn "S0 已报不存在，跳过内容检查"
else
  # 逐 handler：非 weak 的 naked 定义，函数体内 ldr 后 bx
  for h in $NAMES; do
    if awk -v h="$h" '
      $0 ~ "naked.*"h"[[:space:]]*\\(" {infn=1; if ($0 ~ /[Ww][Ee][Aa][Kk]/) weakdef=1}
      infn && /ldr/ {hasldr=1}
      infn && /bx/  {hasbx=1}
      infn && /^}/  {if (hasldr && hasbx) ok=1; infn=0}
      END {exit !(ok && !weakdef)}
    ' "$C"; then
      ok "$h：naked + ldr + bx"
    else
      bad "$h：缺少 naked / ldr / bx，或定义仍带 WEAK（大小写敏感，写错会静默不覆盖）"
    fi
  done

  # 一次抓齐：文件里所有 extern 的函数名 + 内核侧实际存在的符号名
  EXTERNS=$(grep -oE 'extern[[:space:]]+void[[:space:]]+[A-Za-z_][A-Za-z0-9_]*' "$C" | awk '{print $NF}' | sort -u)
  FOUND=""
  if [ -n "$TARGETS" ]; then
    PAT=$(printf '%s\n' "$TARGETS" \
      | tr -s '[:space:]' '\n' \
      | grep -E '^[A-Za-z_][A-Za-z0-9_]*$' \
      | paste -sd '|')
  fi
  [ -n "${PAT:-}" ] && FOUND=$(grep -rhoE "$PAT" \
    "$ARCH_DIR" kernel/liteos_m/kernel/src/los_tick.c 2>/dev/null | sort -u)
  for fn in $TARGETS; do
    grep -qx "$fn" <<< "$EXTERNS" || bad "缺少 extern void $fn(void)"
    if [ -n "$ARCH_DIR" ] && ! grep -qx "$fn" <<< "$FOUND"; then
      bad "$fn 不在 $ARCH_DIR / los_tick.c 中——幻觉名，链接期才暴露"
    fi
  done

  n_ok=$(( $(wc -w <<< "$TARGETS") ))
  [ "$n_ok" -gt 0 ] && ok "每个 oh_target 都有 extern 且在内核真实存在（$n_ok 个）"
  if grep -qE 'printf|memcpy|memset|malloc|_sbrk' "$C"; then
    bad "覆盖了 newlib 函数"
  else
    ok "未覆盖 newlib 函数"
  fi
fi

[ -f "$SOC/liteos_m/kernel_adapt/startup_${CHIP}.S" ] \
  && bad "不应创建 startup_${CHIP}.S（merge 模式 SDK 启动代码原样使用）" \
  || ok "未创建 startup_${CHIP}.S"

echo "== S3 生效性：产物真的被编译、启动文件不受 stack protector 影响（只核对不改） =="
# 没挂进 kernel_adapt 的 sources = 桥接根本没编译，弱覆盖不会生效
# 只看非注释行，避免命中文件头说明里的同名文字
if grep -v '^[[:space:]]*#' "$SOC/liteos_m/kernel_adapt/BUILD.gn" 2>/dev/null \
     | grep '"oh_exception_handlers\.c"' >/dev/null; then
  ok "oh_exception_handlers.c 已挂进 kernel_adapt sources"
else
  bad "kernel_adapt/BUILD.gn 未列 oh_exception_handlers.c（挂载归 generate_kernel_init）→ 桥接不会被编译"
fi
# 启动文件实际路径：YAML startup_code.sdk_file 是权威；同名 find 兜底（别写死 sys_vectors.c）
STARTUP_C="$SOC/sdk/${SDK_REL}"
if [ ! -f "$STARTUP_C" ]; then
  STARTUP_C=$(find "$SOC/sdk" -name "$(basename "${SDK_REL:-sys_vectors.c}")" 2>/dev/null | head -1)
fi
if [ -z "$STARTUP_C" ]; then
  bad "sdk/ 下找不到启动文件（YAML sdk_file=${SDK_REL:-空}）——回 import_kernel 步骤 2 核对，启动文件的 stack protector 无法核对"
elif grep -q -- '-fno-stack-protector' "$(dirname "$STARTUP_C")/BUILD.gn" 2>/dev/null; then
  ok "启动文件子模块带 -fno-stack-protector"
else
  bad "启动文件子模块 $(dirname "$STARTUP_C")/BUILD.gn 缺 -fno-stack-protector → __stack_chk_fail（归属 import_kernel 步骤 4）"
fi

echo "== S4 边界：未改任何 BUILD.gn =="
if git rev-parse --git-dir >/dev/null 2>&1; then
  GN=$(git status --porcelain -- '*.gn' 2>/dev/null)
  MODIFIED=$(grep -v '^??' <<< "$GN")
  UNTRACKED=$(grep '^??' <<< "$GN")
  [ -z "$MODIFIED" ] && ok "无已跟踪 BUILD.gn 被改动" || bad "BUILD.gn 被改动：$MODIFIED"
  [ -n "$UNTRACKED" ] && warn "存在未跟踪的 .gn（可能是上游节点新建，非本任务）：$UNTRACKED"
  true
else
  warn "非 git 工作树，请人工确认未改任何 BUILD.gn（挂载归 generate_kernel_init）"
fi

echo
if [ "$FAILS" -gt 0 ]; then
  echo "== 结果：$FAILS 项 ✗ —— 交付前必须清零 =="
  exit 1
fi
SUM="== 结果：全部通过（$PASSES 项 ✓"
[ "$WARNS" -gt 0 ] && SUM="$SUM, $WARNS 项 ⚠"
echo "$SUM）=="
