#!/usr/bin/env bash
# linker_check.sh — generate_linker_script（merge 模式）节点的语义检查
#
# 契约（contracts/linker_merge.contract.yml）只留"路径能确定"的断言 + 调用本脚本；
# 凡要先定位 SDK .ld、或要按上游 YAML 逐项求值的检查都收在这里（SDK 目录层数
# 因厂商而异，契约里写不死也不该猜）。
# 检查编号 S<组>-<序号>，与 linker_merge.md 「怎么校验」对应。
#
# 用法:
#   linker_check.sh --vendor <v> --chip <c> [--board <b>] [--root .]
#
# 退出码: 0 = 全部通过（允许 ⚠）；1 = 存在 ✗；2 = 用法/环境错误
set -uo pipefail

# arch_profile 库（source 于 cd 之前）：本脚本走 merge 路径、arch 中立——只用其中的
# ap_zinitcall_expected（OH 框架段名期望集，与 arch 无关的共享检查助手）
# shellcheck source=arch_profile.sh
source "$(dirname "$0")/arch_profile.sh"

VENDOR=""; CHIP=""; BOARD=""; ROOT="."
while [ $# -gt 0 ]; do
  case "$1" in
    --vendor) VENDOR="$2"; shift 2 ;;
    --chip)   CHIP="$2";   shift 2 ;;
    --board)  BOARD="$2";  shift 2 ;;
    --root)   ROOT="$2";   shift 2 ;;
    -h|--help) sed -n '2,12p' "$0"; exit 0 ;;
    *) echo "未知参数: $1" >&2; exit 2 ;;
  esac
done
[ -n "$VENDOR" ] && [ -n "$CHIP" ] || { echo "ERROR: 至少需要 --vendor 与 --chip" >&2; exit 2; }
BOARD="${BOARD:-$CHIP}"
cd "$ROOT" || { echo "ERROR: 无法进入 --root=$ROOT" >&2; exit 2; }

YML=".conductor/contracts/sdk_analysis_${CHIP}.yml"
SOC="device/soc/${VENDOR}/${CHIP}"
BOARD_DIR="device/board/${VENDOR}/${BOARD}"
TC="$BOARD_DIR/liteos_m/include/target_config.h"

FAILS=0; PASSES=0; WARNS=0
ok()   { echo "  ✓ $*"; PASSES=$((PASSES+1)); }
bad()  { echo "  ✗ $*"; FAILS=$((FAILS+1)); }
warn() { echo "  ⚠ $*"; WARNS=$((WARNS+1)); }

# 一次 python 解析取五样：SDK .ld / 硬依赖段名 / heap 策略 / 启动文件 / 堆顶符号名（避免重复起解释器）
SDK_REL=""; SECS=""; STRATEGY=""; SEC_SDK_FILE=""; LIMIT_SYM=""; HEAP_FLOOR=""
if [ -f "$YML" ]; then
  mapfile -t Y < <(python3 - "$YML" <<'PY' 2>/dev/null
import sys, yaml
d = yaml.safe_load(open(sys.argv[1])) or {}
ls = d.get('linker_script', {}) or {}
pd = d.get('porting_decision', {}) or {}
hs = pd.get('heap_symbols', {}) or {}
v = (ls.get('sdk_heap_config') or {}).get('oh_required_size')
print(ls.get('sdk_file') or '')
print(' '.join(s.get('name', '') for s in (ls.get('hard_dependent_sections') or []) if s.get('name')))
print((ls.get('sdk_heap_config') or {}).get('oh_heap_strategy') or '')
print((d.get('startup_code') or {}).get('sdk_file') or '')
print(hs.get('limit_symbol') or hs.get('size_symbol') or '')
print('' if v in (None, '') else hex(int(v, 0) if isinstance(v, str) else int(v)))
PY
  )
  SDK_REL=${Y[0]:-}; SECS=${Y[1]:-}; STRATEGY=${Y[2]:-}; SEC_SDK_FILE=${Y[3]:-}; LIMIT_SYM=${Y[4]:-}; HEAP_FLOOR=${Y[5]:-}
fi

echo "== S1 定位 SDK .ld =="
# 权威来源：YAML linker_script.sdk_file（SDK 包内路径）；import_kernel 按该相对路径落盘
LD="$SOC/sdk/${SDK_REL}"
if [ -f "$LD" ]; then
  ok "SDK .ld = ${LD#"$SOC/"}"
else
  CAND=$(find "$SOC/sdk" -name '*.ld' 2>/dev/null | xargs grep -ln '^SECTIONS' 2>/dev/null | head -1)
  if [ -n "$CAND" ]; then
    bad "YAML linker_script.sdk_file=$SDK_REL 与实际落盘不符（实际在 ${CAND#"$SOC/"}）——回 import_kernel 步骤 2 核对"
    LD="$CAND"
  else
    bad "sdk/ 下找不到链接脚本（sdk_file=$SDK_REL）"
  fi
fi
# 启动文件实际路径（步骤 2 要用；YAML sdk_file 是权威，同名 find 兜底）
STARTUP_C="$SOC/sdk/${SEC_SDK_FILE}"
if [ ! -f "$STARTUP_C" ]; then
  STARTUP_C=$(find "$SOC/sdk" -name "$(basename "${SEC_SDK_FILE:-sys_vectors.c}")" 2>/dev/null | head -1)
fi

echo "== S2 SDK 原版段保留（YAML hard_dependent_sections） =="
if [ ! -f "$LD" ]; then
  bad "无 .ld，跳过内容检查"
else
  [ -z "$SECS" ] && warn "YAML 未列 hard_dependent_sections"
  for s in $SECS; do
    grep -q -- "$s" "$LD" && ok "原版段保留：$s" || bad "缺少原版段 $s（SDK 段必须原样保留）"
  done
  # .data LMA 两形态：LOADADDR(.data)（模板式）或 _data_lma（WCH 锚定式，语义等价）——只认前者误报整族
  if grep -q 'LOADADDR(.data)' "$LD"; then
    ok ".data 加载地址用 LOADADDR"
  elif grep -qE '\b_data_lma\b' "$LD"; then
    ok ".data 加载地址用锚定式（_data_lma，SDK 原生形态）"
  else
    bad ".data 缺少加载地址机制（LOADADDR(.data) 或锚定式 _data_lma 二选一）"
  fi

  echo "== S3 OH 注入段与符号 =="
  grep -q '\.zinitcall' "$LD" && ok "含 .zinitcall" || bad "缺少 .zinitcall（OH 注册表，必需）"
  # 必须落 flash 区：放 RAM 区 = 链接过但运行崩 / 被 gc-sections 丢
  if awk '/\.zinitcall/{f=1} f&&/> *[Ff][Ll][Aa][Ss][Hh]/{found=1} f&&/\}/{if(found)ok=1; f=0} END{exit !ok}' "$LD"; then
    ok ".zinitcall 落在 flash 区"
  else
    bad ".zinitcall 未确认落在 flash 区（放 RAM 会链接过但运行崩）"
  fi
  n=$(grep -c 'KEEP' "$LD")
  [ "$n" -ge 50 ] && ok "KEEP $n 处（≥50）" || bad "KEEP 仅 $n 处（<50，注册项会被链接器丢弃）"
  grep -qE 'zinitcall\.(sys_service|sys_feature|app_service|app_feature)' "$LD" \
    && bad "多词段名用了下划线——OH 框架生成点号段名（sys.service / app.feature）" \
    || ok "多词段名用点号"
  # 段名集合比对（防中段损坏）：提取 KEEP 行里的 .init 段名与期望集（10 类×5 级）逐一比对。
  # 计数/下划线反例/前缀存在对"名字中段丢字符"（如 .zinirviceN.init）全部失明——实测芯片曾踩坑
  # 漏网到 XTS 运行期。乱码名不含 .zinitcall 前缀、前缀正则抓不到，故提取网放宽到所有 KEEP 的 .init。
  local_z=$(grep 'KEEP' "$LD" | grep -oE '\.[a-z.0-9]+\.init\b' | sort -u)
  zmiss=$(comm -23 <(ap_zinitcall_expected) <(echo "$local_z"))
  zextra=$(comm -13 <(ap_zinitcall_expected) <(echo "$local_z"))
  if [ -n "$zmiss" ]; then
    bad "zinitcall 段名缺失（该类注册会被 gc 裁剪→服务静默不初始化）:${zmiss//$'\n'/ }"
  else
    ok "zinitcall 段名集合完整（50/50 逐一比对）"
  fi
  [ -n "$zextra" ] && warn "KEEP 了非预期 .init 段（乱码残留或自定义段——OH 框架只有 10 类×5 级）:${zextra//$'\n'/ }" || true
  # 符号闭环：已存在的消费方（board.c / target_config.h / SDK 启动文件）引用到的
  # 链接符号必须在 .ld 中定义。全新 run 时只有启动文件存在（board.c/target_config.h
  # 归 GKI），重跑时可全量验证。不写死惯例名——SDK 原版命名同样合法。
  BOARD_C="$BOARD_DIR/liteos_m/src/board.c"
  CREF=$(grep -ohE '&[a-zA-Z_][a-zA-Z0-9_]*' "$BOARD_C" "$TC" "$STARTUP_C" 2>/dev/null \
         | tr -d '&' | sort -u)
  if [ -z "$CREF" ]; then
    warn "未能从 board.c / target_config.h / 启动文件提取链接符号引用"
  else
    MISS=""
    for s in $CREF; do grep -q "\b$s\b" "$LD" || MISS="$MISS $s"; done
    [ -z "$MISS" ] && ok "引用到的链接符号都在 .ld 中（$(wc -w <<< "$CREF") 个）" \
      || bad "board.c/target_config.h/启动文件引用但 .ld 缺失:$MISS"
    grep -qiE 'heap' <<< "$CREF" || warn "未见任何 heap 符号引用——确认是否走外部堆"
  fi

  # 条件性：backtrace 未使能时 .ARM.exidx 可省；读不到值就按"该注入"要求
  BT=$(grep -hoE 'LOSCFG_(KERNEL_BACKTRACE|BACKTRACE_TYPE) +[01]' "$TC" out/*/*/config.h 2>/dev/null \
       | grep -oE '[01]$' | sort -u | tr '\n' ' ')
  if grep -q '__exidx_start' "$LD"; then ok "含 __exidx_start"
  elif [ "${BT//[^1]/}" != "" ]; then bad "backtrace 使能（$BT）但 .ld 无 __exidx_start"
  else warn "无 __exidx_start（backtrace 未使能，可接受）"; fi

  # heap 取法必须与 YAML 声明一致：声明"bss 后全 RAM"时堆顶必须绑 RAM 顶或栈底，否则堆被截短
  if [[ "$STRATEGY" == *"bss"*"RAM"* ]]; then
    if grep -qE '__heap_(end|limit)[^;]*= *[^;]*(ORIGIN\(ram\) *\+ *LENGTH\(ram\)|_stack_base|_sstack)' "$LD"; then
      ok "堆顶按余量取（RAM 顶/栈底）"
    else
      warn "YAML oh_heap_strategy=$STRATEGY，但 .ld 的堆顶没绑 RAM 顶/栈底（余量会被截短）"
    fi
  fi

  # 堆栈不重叠（静态形态判据，见 linker_merge.md 2e）：
  #   堆顶取 RAM 顶 ⇒ 必须存在 .stack 真实段且排在 .heap 之前；否则堆会覆盖 MSP 窗口
  #   （典型判例：SDK 用 _stack_base = _estack - _Stack_Size 符号算术、无 .stack 段，
  #    却把 __heap_end 取成 ORIGIN(ram)+LENGTH(ram) → 运行期随机 HardFault/0xabababab）
  #   堆顶引用栈底符号（_stack_base/_sstack）或定长 ⇒ 与栈位置解耦，合法
  # 符号名优先取 YAML porting_decision.heap_symbols.limit_symbol（SDK 可能用无下划线命名），
  # 取该符号的【最后一次】赋值（SDK 常在段内先给 = .，再在 bss 后覆盖为真实上界）
  if [ -n "$LIMIT_SYM" ]; then
    HTOP=$(grep -oE "${LIMIT_SYM}[[:space:]]*=[[:space:]]*[^;]*" "$LD" | tail -1)
  fi
  [ -n "${HTOP:-}" ] || HTOP=$(grep -oE '__?(heap_limit|heap_end|heap_size)[[:space:]]*=[[:space:]]*[^;]*' "$LD" | tail -1)
  if [ -z "$HTOP" ]; then
    warn "未找到堆顶赋值（YAML limit_symbol=${LIMIT_SYM:-未声明}）——确认堆界定义方式"
  elif grep -q 'ORIGIN' <<< "$HTOP"; then
    h_line=$(grep -nE '^[[:space:]]*\.heap' "$LD" | head -1 | cut -d: -f1)
    s_line=$(grep -nE '^[[:space:]]*\.stack' "$LD" | head -1 | cut -d: -f1)
    if [ -z "$s_line" ]; then
      bad "堆顶取 RAM 顶，但 .ld 无 .stack 真实段（栈为 _estack - _Stack_Size 符号算术）→ 堆必覆盖 MSP 窗口"
    elif [ -n "$h_line" ] && [ "$s_line" -gt "$h_line" ]; then
      bad "堆顶取 RAM 顶，但 .stack 段排在 .heap 之后 → 堆栈重叠"
    else
      ok "堆顶取 RAM 顶，且 .stack 段位于 .heap 之前（合法）"
    fi
  elif grep -qE '(_stack_base|_sstack|__start_and_irq_stack_base|_Stack_Size|_stack_size)' <<< "$HTOP"; then
    ok "堆顶引用栈底符号（与栈位置解耦）"
  else
    ok "堆顶为定长/自定义取值（未绑定 RAM 顶，不与 MSP 冲突）"
  fi

  # 堆够不够不在本节点断（改的是厂商 .ld，不塞 ASSERT）——产物侧按 map 核，见 linker_merge.md 2e
  if [[ "$STRATEGY" == *bss* && -n "$HEAP_FLOOR" ]]; then
    warn "heap 下限 ${HEAP_FLOOR} 由产物侧（map / arm-none-eabi-size）核对，本脚本不查"
  fi
fi

echo "== S4 边界：-T 挂载 + merge 不创建新 .ld =="
# -T 可在 board 层 config.gni 或 SoC BUILD.gn board_config（兼容两种厂商布局）
if grep -qE 'sdk/.*\.ld' "$BOARD_DIR/liteos_m/config.gni" 2>/dev/null; then
  ok "-T 指向 SDK .ld（board config.gni）"
elif grep -qE -- '-T.*\.ld|-Wl,-T.*\.ld' "$SOC/BUILD.gn" 2>/dev/null; then
  ok "-T 指向 SDK .ld（SoC BUILD.gn board_config）"
else
  bad "未见 -T 指向 SDK .ld（board config.gni 与 SoC BUILD.gn 都没有）"
fi
NEWLD=$(ls "$BOARD_DIR"/liteos_m/linker/*.ld 2>/dev/null)
[ -z "$NEWLD" ] && ok "board 层无新 .ld（merge 特征）" || bad "board 层不应有 .ld：$NEWLD"

echo
if [ "$FAILS" -gt 0 ]; then
  echo "== 结果：$FAILS 项 ✗ —— 交付前必须清零 =="
  exit 1
fi
SUM="== 结果：全部通过（$PASSES 项 ✓"
[ "$WARNS" -gt 0 ] && SUM="$SUM, $WARNS 项 ⚠"
echo "$SUM）=="
