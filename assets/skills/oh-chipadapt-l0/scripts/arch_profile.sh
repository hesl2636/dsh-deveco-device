#!/usr/bin/env bash
# arch_profile.sh — arch profile 读取库（被 *_check.sh source，不直接执行）
#
# 真源：../arch/<family>.yml（cortex-m / riscv32）。grep/awk 实现，**禁 python-yaml**——
# 检查脚本在每次节点校验都跑，解释器秒级开销 × 6 节点 × N 轮不可接受。
# profile 的书写约定（标量单行、列表块序列、行尾 # 注释）与本库的解析严格对应；
# 改 profile 结构须同步本库（README 对齐三原则的机读面）。
#
# ── 用法（source 后）────────────────────────────────────────────────────
#   ap_detect_arch                 # 探测 family；设置 AP_FAMILY/AP_PROFILE/AP_ARCH_RAW/AP_BOARD_ARCH
#                                  # 探测失败 exit 2（fail-closed：arch 未知则架构断言无意义）
#   ap_scalar   <top> <key>        # 2 级标量：    ap_scalar linker entry        → _start
#   ap_subscalar <top> <key> <sub> # 3 级标量：    ap_subscalar linker heap bound_symbol → __heap_size
#   ap_list     <top> <key>        # 2 级列表：    ap_list linker sections_keep  （每行一项）
#   ap_sublist  <top> <key> <sub>  # 3 级列表：    ap_sublist linker required_symbols kernel
#   ap_map      <top> <key>        # 2 级映射：    ap_map kconfig required       （每行 KEY=value）
#   ap_block    <top>              # 输出 section 原始行（自定义解析用）
#   ap_variant_field <key> <field> # 变体属性：    ap_variant_field arm9 arch_subdir → arm9/gcc
#   ap_board_arch_legal <value>    # board_arch 合法性（cortex-m：variants 字面值；riscv32：rv32 前缀规则）
#
# ── 调用方约定 ──────────────────────────────────────────────────────────
#   source 本库前/后设置（可选）：
#     AP_ARCH_OVERRIDE=<arch>   # 显式覆盖（--arch 参数），最高优先
#     AP_GNI=<config.gni 路径>  # 生成产物权威（board_arch）；在 cd 到 --root 后传相对路径即可
#   未设则回退 PROJECT.md 的 arch 字段（TaskContext）。
#
# 退出码：仅 ap_detect_arch 会 exit——2 = arch 不可判定 / profile 缺失；其余函数静默返回空串。

# source 时立即解析本库绝对路径（调用方此后可能 cd，相对路径会失效）
AP_HOME="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# ── 内部过滤器（stdin → stdout；mawk 兼容——不用 {n} 量词）──────────────

_ap_block() { # <top-key> [file]：从 ^top: 到下一个顶层键之间的行（缺省读 $AP_PROFILE）
  awk -v t="^${1}:" '
    $0 ~ t { on = 1; next }
    on && /^[A-Za-z0-9_-]+:/ { on = 0 }
    on { print }
  ' "${2:-$AP_PROFILE}"
}

_ap_narrow() { # <key>：缩进比 key 行更深的连续行（key 的子块）；纯注释行不算边界
  awk -v key="$1" '
    function ind(l) { match(l, /[^ \t]/); return RSTART - 1 }
    $0 ~ "^[[:space:]]*" key "[[:space:]]*:" { on = 1; lvl = ind($0); next }
    on && /^[[:space:]]*#/ { next }
    on && /^[[:space:]]*$/ { next }
    on && ind($0) <= lvl { on = 0 }
    on { print }
  '
}


_ap_value() { # <key>：块内第一个 "key: value" 行的 value
  awk -v key="$1" '
    $0 ~ "^[[:space:]]*" key "[[:space:]]*:" {
      line = $0; sub(/^[^:]*:[[:space:]]*/, "", line); sub(/[[:space:]]+#.*$/, "", line)
      gsub(/^"|"$/, "", line); print line; exit
    }'
}

_ap_values() { # <key>：块内所有 "key: value" 行的 value（每行一个）
  awk -v key="$1" '
    $0 ~ "^[[:space:]]*" key "[[:space:]]*:" {
      line = $0; sub(/^[^:]*:[[:space:]]*/, "", line); sub(/[[:space:]]+#.*$/, "", line)
      gsub(/^"|"$/, "", line); print line
    }'
}

_ap_items() { # <key>：key 行之后连续的 "- item" 列表项；纯注释行不算边界
  awk -v key="$1" '
    $0 ~ "^[[:space:]]*" key "[[:space:]]*:" { on = 1; next }
    on && /^[[:space:]]*#/ { next }
    on && /^[[:space:]]*-[[:space:]]/ {
      line = $0; sub(/^[[:space:]]*-[[:space:]]*/, "", line); sub(/[[:space:]]+#.*$/, "", line)
      gsub(/^"|"$/, "", line); print line; next
    }
    on && !/^[[:space:]]*$/ { on = 0 }
  '
}

_ap_entries() { # <key>：key 子块内（缩进比 key 行深）的 "NAME: value" 映射项 → NAME=value；纯注释行不算边界
  awk -v key="$1" '
    function ind(l) { match(l, /[^ \t]/); return RSTART - 1 }
    $0 ~ "^[[:space:]]*" key "[[:space:]]*:" { on = 1; lvl = ind($0); next }
    on && /^[[:space:]]*#/ { next }
    on && /^[[:space:]]*$/ { next }
    on && ind($0) > lvl && /^[[:space:]]+[A-Za-z_][A-Za-z0-9_]*[[:space:]]*:/ {
      line = $0; sub(/^[[:space:]]+/, "", line); sub(/[[:space:]]+#.*$/, "", line)
      sub(/[[:space:]]*:[[:space:]]*/, "=", line); print line; next
    }
    on { on = 0 }
  '
}

# ── 对外接口 ────────────────────────────────────────────────────────────

ap_block()      { _ap_block "$1"; }
ap_scalar()     { _ap_block "$1" | _ap_value  "$2"; }
ap_subscalar()  { _ap_block "$1" | _ap_narrow "$2" | _ap_value  "$3"; }
ap_list()       { _ap_block "$1" | _ap_items  "$2"; }
ap_sublist()    { _ap_block "$1" | _ap_narrow "$2" | _ap_items  "$3"; }
ap_map()        { _ap_block "$1" | _ap_entries "$2"; }

# 变体属性（board_config.variants.<key>.<field>）：新增 family 的脚本消费入口
ap_variant_field() { _ap_block board_config | _ap_narrow variants | _ap_narrow "$1" | _ap_value "$2"; }

# arch 探测：AP_ARCH_OVERRIDE > config.gni 的 board_arch（生成产物权威）> PROJECT.md 的 arch
# family 匹配＝读各 profile 的 match.arch_prefixes（前缀，覆盖 TaskContext.arch 词汇：cortex-m4/rv32imac）
#           ∪ variants.*.board_arch（字面值，覆盖 board_arch 词汇：armv7e-m）——新增 family 零改本库
ap_detect_arch() {
  local v=""
  if [ -n "${AP_ARCH_OVERRIDE:-}" ]; then
    v="$AP_ARCH_OVERRIDE"
  else
    if [ -n "${AP_GNI:-}" ] && [ -f "$AP_GNI" ]; then
      v=$(sed 's/#.*//' "$AP_GNI" 2>/dev/null \
        | grep -E '^[[:space:]]*board_arch[[:space:]]*=' | head -1 \
        | sed 's/.*=[[:space:]]*//; s/^"//; s/".*//')
    fi
    if [ -z "$v" ]; then
      v=$(grep -m1 '^arch:' PROJECT.md 2>/dev/null | sed 's/.*: *//' | tr -d ' \r')
    fi
  fi
  AP_ARCH_RAW="$v"; AP_BOARD_ARCH="$v"
  if [ -z "$v" ]; then
    echo "ERROR: 无法确定 arch（board_arch 与 PROJECT.md arch 均缺失）——arch 未知时架构断言无意义，拒绝猜测" >&2
    exit 2
  fi
  local p fam pre barch
  for p in "$AP_HOME"/../arch/*.yml; do
    [ -f "$p" ] || continue
    fam=$(basename "$p" .yml)
    # ① TaskContext.arch 词汇：前缀匹配（cortex-m4 ← cortex-m；rv32imac ← rv32）
    while IFS= read -r pre; do
      case "$v" in "$pre"*) AP_FAMILY="$fam"; AP_PROFILE="$p"; break 2 ;; esac
    done < <(_ap_block match "$p" | _ap_items arch_prefixes)
    # ② board_arch 词汇：字面值匹配（armv7e-m ← cortex-m 的 variants 档位值）
    while IFS= read -r barch; do
      if [ "$v" = "$barch" ]; then AP_FAMILY="$fam"; AP_PROFILE="$p"; break 2; fi
    done < <(_ap_block board_config "$p" | _ap_narrow variants | _ap_values board_arch)
  done
  if [ -z "${AP_FAMILY:-}" ]; then
    echo "ERROR: 无法识别 arch/board_arch=\"$v\"（无 profile 匹配：arch_prefixes 前缀与 variants.board_arch 字面值均未命中）" >&2
    exit 2
  fi
}

# zinitcall 期望段名集（OH 框架约定 10 类 × 5 级，两架构一致——非 arch 数据，两个 linker 检查脚本共用）。
# 集合比对防"中段损坏"：cst92f42 实证 50 行 KEEP 里 3 行被写成 KEEP(*(.zinirviceN.init))，
# KEEP 计数/下划线反例/前缀存在三类断言全部放行，XTS 运行期才暴露——必须逐名比对。
ap_zinitcall_expected() {
  local c i
  for c in bsp device core sys.service sys.feature run test app.service app.feature exit; do
    for i in 0 1 2 3 4; do echo ".zinitcall.${c}${i}.init"; done
  done | sort
}

# board_arch 合法性：cortex-m 取 profile variants 的字面值集；riscv32 按前缀规则（profile match.arch_prefixes：前缀即够）
ap_board_arch_legal() {
  case "$AP_FAMILY" in
    cortex-m)
      local v
      while IFS= read -r v; do
        [ "$v" = "$1" ] && return 0
      done < <(_ap_block board_config | _ap_narrow variants | _ap_values board_arch)
      return 1 ;;
    riscv32)
      case "$1" in rv32*) return 0 ;; *) return 1 ;; esac ;;
    arm9)
      local v
      while IFS= read -r v; do
        [ "$v" = "$1" ] && return 0
      done < <(_ap_block board_config | _ap_narrow variants | _ap_values board_arch)
      return 1 ;;
    *) return 2 ;;
  esac
}

# arch_source 判定（arch 层来自 SDK 还是树内）：读 SA 契约 porting_decision.arch_source，缺省按 in_tree。
# 只认 "arch_source:"（带冒号）——不误伤 arch_source_path: 与注释里的 "arch_source=xxx"。
ap_arch_source() { # <sdk_analysis 契约路径> → sdk | in_tree | 空串
  [ -f "$1" ] && grep -m1 -E '^[[:space:]]*arch_source:' "$1" \
    | sed 's/.*arch_source:[[:space:]]*//; s/[[:space:]]*#.*$//'
}

# ── 维护期自检（不进节点热路径）：两 profile 的顶层键集对齐 + arch_source 子键对齐 ──
# 用法：bash arch_profile.sh --check   （改任一 profile 后跑一次；README 对齐三原则的机读面）
if [ "${1:-}" = "--check" ]; then
  A_HOME="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" && pwd)"
  KEYS() { grep -E '^[a-z_]+:' "$1" | sed 's/:.*//' | sort; }
  SUBKEYS() { awk '/^  arch_source:/{f=1;next} f&&/^  [a-z_]+:/{f=0} f&&/^    [a-z_]+:/{sub(/:.*/,"");gsub(/^[[:space:]]+/,"");print}' "$1" | sort; }
  FAIL=0
  for pair in "cortex-m:riscv32" "cortex-m:arm9"; do
    A="${A_HOME}/../arch/${pair%%:*}.yml"; B="${A_HOME}/../arch/${pair##*:}.yml"
    [ -f "$A" ] && [ -f "$B" ] || { echo "✗ 缺 profile：$A / $B"; exit 1; }
    echo "-- ${pair%%:*} vs ${pair##*:}"
    D=$(diff <(KEYS "$A") <(KEYS "$B"))
    if [ -n "$D" ]; then echo "✗ 顶层键不对齐（README 原则 1/2：同概念同键、缺概念显式空）：" && echo "$D"; FAIL=1
    else echo "✓ 顶层键集一致（$(KEYS "$A" | wc -l) 个）"; fi
    DIF2=$(diff <(SUBKEYS "$A") <(SUBKEYS "$B"))
    if [ -n "$DIF2" ]; then echo "✗ arch_source 子键不对齐：" && echo "$DIF2"; FAIL=1
    else echo "✓ arch_source 子键一致（$(SUBKEYS "$A" | wc -l) 个）"; fi
  done
  exit $FAIL
fi
