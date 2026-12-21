#!/usr/bin/env bash
# linker_generate_check.sh — generate_linker_script（generate 模式）节点的架构断言
#
# 契约（contracts/linker_generate.contract.yml）瘦身后只放 arch 中立断言 + 调用本脚本；
# 架构断言全部在此，按 arch profile（cortex-m / riscv32）自推导后逐项求值。
#
# ── 契约→脚本迁移映射（critical→✗(bad) / normal→⚠(warn)；ARM/RISC-V 双向回归的对照表）──
# | 原契约断言（cortex-m 版）                | 原严重级 | 本脚本落点（profile 键）              |
# |-----------------------------------------|----------|--------------------------------------|
# | ② _sidata = LOADADDR(.data)             | critical | linker.data_copy.symbols.load_addr   |
# | ④ __exidx_start                         | critical | linker.required_symbols.convention   |
# | ⑤ _estack                               | critical | linker.stack.top                     |
# | ⑦ stack ALIGN(8)                        | normal   | linker.stack.align                   |
# | ⑧ __heap_end                            | normal   | linker.heap.bound_symbol             |
# | （riscv32 新增）entry/output_format/gp/双栈/sdata/段 KEEP/反向断言 | bad/warn | profile linker 块    |
#
# 用法:
#   linker_generate_check.sh --vendor <v> --chip <c> [--board <b>] [--arch <a>] [--root .]
#
# 退出码: 0 = 全部通过（允许 ⚠）；1 = 存在 ✗；2 = 用法/环境/arch 不可判定
set -uo pipefail

# arch profile 库（source 于 cd 之前——$0 相对路径在此刻才有效）
# shellcheck source=arch_profile.sh
source "$(dirname "$0")/arch_profile.sh"

VENDOR=""; CHIP=""; BOARD=""; ARCH=""; ROOT="."
while [ $# -gt 0 ]; do
  case "$1" in
    --vendor) VENDOR="$2"; shift 2 ;;
    --chip)   CHIP="$2";   shift 2 ;;
    --board)  BOARD="$2";  shift 2 ;;
    --arch)   ARCH="$2";   shift 2 ;;
    --root)   ROOT="$2";   shift 2 ;;
    -h|--help) sed -n '2,25p' "$0"; exit 0 ;;
    *) echo "未知参数: $1" >&2; exit 2 ;;
  esac
done
[ -n "$VENDOR" ] && [ -n "$CHIP" ] || { echo "ERROR: 至少需要 --vendor 与 --chip" >&2; exit 2; }
BOARD="${BOARD:-$CHIP}"
cd "$ROOT" || { echo "ERROR: 无法进入 --root=$ROOT" >&2; exit 2; }

LD="device/board/${VENDOR}/${BOARD}/liteos_m/linker/${CHIP}.ld"
CFG_GNI="device/board/${VENDOR}/${BOARD}/liteos_m/config.gni"

[ -n "$ARCH" ] && AP_ARCH_OVERRIDE="$ARCH"
AP_GNI="$CFG_GNI"
ap_detect_arch   # 失败 exit 2

FAILS=0; PASSES=0; WARNS=0
ok()   { echo "  ✓ $*"; PASSES=$((PASSES+1)); }
bad()  { echo "  ✗ $*"; FAILS=$((FAILS+1)); }
warn() { echo "  ⚠ $*"; WARNS=$((WARNS+1)); }

echo "== 架构：$AP_FAMILY（board_arch=${AP_BOARD_ARCH:-?}，profile=$(basename "$AP_PROFILE")） =="

echo "== S1 文件与通用红线（arch 中立，契约亦断言——此处兜底） =="
if [ ! -f "$LD" ]; then
  bad "$LD 不存在"
  echo "== 结果：$FAILS 项 ✗ =="; exit 1
fi
ok "linker/<chip>.ld 存在"
grep -qE 'AT *> *FLASH' "$LD" && ok ".data 用 AT> FLASH" || bad ".data 缺 AT> FLASH（LMA≠VMA 拷贝协议）"
grep -qE 'LOADADDR\(\.data\)' "$LD" && ok "拷贝源 = LOADADDR(.data)" || bad "缺 LOADADDR(.data)——拷贝源符号无法定位"
N=$(grep -c 'KEEP' "$LD"); [ "$N" -ge 50 ] && ok "KEEP $N 处（≥50）" || bad "KEEP 仅 $N 处（<50，zinitcall 会被 gc-sections 丢弃）"
grep -q 'ALIGN(0x40)' "$LD" && ok "heap ALIGN(0x40)" || bad "缺 ALIGN(0x40)（LOS_MemInit 要求 64 字节对齐）"
grep -qF -- '__heap_start' "$LD" && ok "含 __heap_start" || bad "缺 __heap_start"
grep -qE '\-T.*linker' "$CFG_GNI" 2>/dev/null && ok "config.gni 有 -T 指向 linker/" \
  || bad "config.gni 缺 -T 指向 //device/board/…/linker/<chip>.ld"

echo "== S2 入口与格式（profile：linker.entry / output_format） =="
ENTRY=$(ap_scalar linker entry)
grep -qE "ENTRY\\(${ENTRY}\\)" "$LD" && ok "ENTRY(${ENTRY})" || bad "缺 ENTRY(${ENTRY})（profile linker.entry）"
OF=$(ap_scalar linker output_format)
if [ -z "$OF" ] || [ "$OF" = "null" ]; then
  ok "output_format 无要求（cortex-m 骨架不带此行，勿凭空添加）"
else
  grep -qF -- "OUTPUT_FORMAT(\"${OF}\"" "$LD" && ok "OUTPUT_FORMAT(${OF})" \
    || warn "未见 OUTPUT_FORMAT(\"${OF}\")（qemu 蓝本带此行；缺了某些链接器会按默认 ELF 推）"
fi

echo "== S3 .data 拷贝协议（profile：linker.data_copy.symbols） =="
LOAD_ADDR=$(ap_subscalar linker data_copy load_addr)
[ -n "$LOAD_ADDR" ] && [ "$LOAD_ADDR" != "null" ] \
  && { grep -qE "${LOAD_ADDR} *= *LOADADDR" "$LD" && ok "拷贝源符号 ${LOAD_ADDR} = LOADADDR(.data)" \
       || bad "缺 ${LOAD_ADDR} = LOADADDR(.data)（profile data_copy.load_addr）"; } || true
VMA_END=$(ap_subscalar linker data_copy vma_end)
if [ -n "$VMA_END" ] && [ "$VMA_END" != "null" ]; then
  grep -qF -- "$VMA_END" "$LD" && ok "data 判界符号 ${VMA_END}（end 语义）" || bad "缺 ${VMA_END}（end 判界）"
fi
DSIZE=$(ap_subscalar linker data_copy size)
if [ -n "$DSIZE" ] && [ "$DSIZE" != "null" ]; then
  grep -qE "${DSIZE} *= *SIZEOF\(\\.data\\)" "$LD" && ok "data 判界符号 ${DSIZE} = SIZEOF(.data)（size 语义）" \
    || bad "缺 ${DSIZE} = SIZEOF(.data)（size 判界——对侧 ARM 用 end 形态，勿混）"
fi

echo "== S4 必需符号集（profile：linker.required_symbols.{kernel,convention}） =="
MISS=""
for sym in $(ap_sublist linker required_symbols kernel) $(ap_sublist linker required_symbols convention); do
  grep -qF -- "$sym" "$LD" || MISS="$MISS $sym"
done
[ -z "$MISS" ] && ok "必需符号集齐备（kernel+convention，$(ap_sublist linker required_symbols kernel | wc -l)+$(ap_sublist linker required_symbols convention | wc -l) 个）" \
  || bad "链接脚本缺符号:$MISS（内核硬依赖/启动汇编引用）"

echo "== S5 段 KEEP（profile：linker.sections_keep + zinitcall 段名集合比对） =="
MISS=""
for sec in $(ap_list linker sections_keep); do
  pat="${sec%.\*}"                       # ".zinitcall.*" → 前缀 ".zinitcall."；".vector_table" 原样
  grep -qF -- "KEEP(*(${pat}" "$LD" || MISS="$MISS $sec"
done
[ -z "$MISS" ] && ok "架构必需段全部 KEEP" || bad "缺 KEEP 的段:$MISS（被 gc-sections 删了启动即死）"
# 段名集合比对（防中段损坏）：前缀存在性检查抓不到名字中段丢字符——损坏名（.zinirviceN.init）
# 不含 .zinitcall 前缀，前缀正则根本提取不到它，故提取网放宽到所有 KEEP 的 .init 段名，
# 与期望集（10 类×5 级）逐一比对。实测芯片曾踩坑：3/50 行中段损坏通过了 KEEP≥50 与点号检查，
# 漏网到 XTS 运行期才暴露。
local_z=$(grep 'KEEP' "$LD" | grep -oE '\.[a-z.0-9]+\.init\b' | sort -u)
zmiss=$(comm -23 <(ap_zinitcall_expected) <(echo "$local_z"))
zextra=$(comm -13 <(ap_zinitcall_expected) <(echo "$local_z"))
if [ -n "$zmiss" ]; then
  bad "zinitcall 段名缺失（该类注册会被 gc 裁剪→服务静默不初始化）:${zmiss//$'\n'/ }"
else
  ok "zinitcall 段名集合完整（50/50 逐一比对）"
fi
[ -n "$zextra" ] && warn "KEEP 了非预期 .init 段（乱码残留或自定义段）:${zextra//$'\n'/ }" || true

echo "== S6 栈与堆界（profile：linker.stack / linker.heap） =="
STACK_TOP=$(ap_subscalar linker stack top)
[ -n "$STACK_TOP" ] && { grep -qF -- "$STACK_TOP" "$LD" && ok "栈顶符号 ${STACK_TOP}" || bad "缺栈顶符号 ${STACK_TOP}"; }
STACK_ALIGN=$(ap_subscalar linker stack align)
[ -n "$STACK_ALIGN" ] && { grep -qE "ALIGN\\(${STACK_ALIGN}\\)" "$LD" && ok "stack ALIGN(${STACK_ALIGN})" \
  || warn "未见 stack ALIGN(${STACK_ALIGN})（profile linker.stack.align；对侧架构值不同）"; }
BOUND=$(ap_subscalar linker heap bound_symbol)
[ -n "$BOUND" ] && { grep -qF -- "$BOUND" "$LD" && ok "堆界符号 ${BOUND}（$(ap_subscalar linker heap bound_semantics) 语义）" \
  || bad "缺堆界符号 ${BOUND}（target_config.h 消费）"; }

# heap 落法与值检测（S6.1），按 YAML oh_heap_strategy 分两支：
#   bss后全RAM（≤32K）：堆界必须绑 RAM 顶/栈底（吃满余量），且 ASSERT 下限 == YAML oh_required_size
#   固定值（≥64K）：必须定义 _FIXED_HEAP_SIZE（rv32 为 _HEAP_SIZE）且 == YAML 值；堆界不能绑 RAM 顶
echo "== S6.1 heap 落法与值（YAML oh_required_size / oh_heap_strategy ↔ .ld） =="
YML=".conductor/contracts/sdk_analysis_${CHIP}.yml"
read -r HEAP_YML STRATEGY_YML <<<"$( [ -f "$YML" ] && python3 - "$YML" <<'PY' 2>/dev/null
import sys, yaml
d = yaml.safe_load(open(sys.argv[1])) or {}
hs = ((d.get('linker_script') or {}).get('sdk_heap_config')) or {}
v = hs.get('oh_required_size')
print('' if v in (None, '') else hex(int(v, 0) if isinstance(v, str) else int(v)),
      hs.get('oh_heap_strategy') or '')
PY
)"
# 断言/定值两形态：ARM `__heap_end` end 语义；rv32 `__heap_size` size 语义
ASSERT_FLOOR=$(grep -oE 'ASSERT\(\(__heap_end[^,]*>= *0[xX][0-9A-Fa-f]+|ASSERT\(__heap_size[^,]*>= *0[xX][0-9A-Fa-f]+' "$LD" 2>/dev/null \
          | tail -1 | grep -oE '0[xX][0-9A-Fa-f]+$')
FIXED_DEF=$(grep -oE '_FIXED_HEAP_SIZE[[:space:]]*=[[:space:]]*0[xX][0-9A-Fa-f]+|_HEAP_SIZE[[:space:]]*=[[:space:]]*0[xX][0-9A-Fa-f]+' "$LD" 2>/dev/null \
          | tail -1 | grep -oE '0[xX][0-9A-Fa-f]+$')
if [ -z "$HEAP_YML" ]; then
  warn "YAML 未给出 sdk_heap_config.oh_required_size（回 sdk_analysis「RAM 预算计算」按档查表补）"
elif [[ "$STRATEGY_YML" == *bss* ]]; then
  if grep -qE '__heap_end *= *(ORIGIN\([Rr][Aa][Mm]\) *\+ *LENGTH\([Rr][Aa][Mm]\)|_sstack|_stack_base)' "$LD" \
     || grep -qE '__heap_size *= *ORIGIN\([Rr][Aa][Mm]\) *\+ *LENGTH\([Rr][Aa][Mm]\) *- *__heap_start' "$LD"; then
    ok "heap 吃满余量（堆界绑 RAM 顶/栈底）"
  else
    bad "heap 未吃满余量（堆界没绑 RAM 顶/栈底）——≤32K 档定值会让各镜像互相顶破"
  fi
  if [ -z "$ASSERT_FLOOR" ]; then
    bad "缺 heap 下限断言 ASSERT(... >= ${HEAP_YML})（静态段增长会静默吃堆）"
  elif [ "$((ASSERT_FLOOR))" -eq "$((HEAP_YML))" ]; then
    ok "heap 下限 ASSERT = ${ASSERT_FLOOR}（与 YAML oh_required_size 一致）"
  else
    bad "heap 下限 ASSERT=${ASSERT_FLOOR} ≠ YAML oh_required_size=${HEAP_YML}（值漂移——以 YAML 为准改写 .ld）"
  fi
  grep -qE '_FIXED_HEAP_SIZE|_HEAP_SIZE[[:space:]]*=' "$LD" \
    && warn "余量档仍定义了定值 heap 尺寸（该档应吃满余量，尺寸只作下限断言）" || true
elif [ -z "$FIXED_DEF" ]; then
  bad "缺定值 heap 尺寸（_FIXED_HEAP_SIZE / _HEAP_SIZE = ${HEAP_YML}）——≥64K 档按 YAML 写死"
elif [ "$((FIXED_DEF))" -eq "$((HEAP_YML))" ]; then
  ok "定值 heap = ${FIXED_DEF}（与 YAML oh_required_size 一致；RAM 剩余作静态增长缓冲）"
else
  bad "定值 heap=${FIXED_DEF} ≠ YAML oh_required_size=${HEAP_YML}（值漂移——以 YAML 为准改写 .ld）"
fi

echo "== S7 反向断言（profile：linker.forbidden_in_generate——串档检测） =="
HIT=""
for tok in $(ap_list linker forbidden_in_generate); do
  grep -qF -- "$tok" "$LD" && HIT="$HIT $tok"
done
[ -z "$HIT" ] && ok "无对侧架构记号" || bad "出现非本架构记号:$HIT（串档——查 $(basename "$AP_PROFILE") forbidden_in_generate）"

echo "== S8 RISC-V 专属补充（gp / sdata） =="
if [ "$AP_FAMILY" = "riscv32" ]; then
  # -F 固定串：符号名含 $（ERE 里是行尾锚点），赋值形态「= . + 0x800」也是字面量
  grep -qF -- '__global_pointer$ = . + 0x800' "$LD" && ok "__global_pointer\$ = . + 0x800（gp 松弛锚点）" \
    || bad "缺 __global_pointer\$ = . + 0x800（须在 .data 段内——sdata 相对 gp 寻址）"
  grep -qF -- '.sdata' "$LD" && ok ".sdata 已并入" || bad "缺 .sdata（gp 松弛区小数据段）"
  grep -qF -- '.srodata' "$LD" && ok ".srodata 已并入" || warn "未见 .srodata（qemu 蓝本并入 text 的 rodata 区）"
else
  ok "$AP_FAMILY：无 gp/sdata 概念，跳过"
fi

echo
if [ "$FAILS" -gt 0 ]; then
  echo "== 结果：$FAILS 项 ✗ —— 交付前必须清零 =="
  exit 1
fi
SUM="== 结果：全部通过（$PASSES 项 ✓"
[ "$WARNS" -gt 0 ] && SUM="$SUM, $WARNS 项 ⚠"
echo "$SUM）=="
