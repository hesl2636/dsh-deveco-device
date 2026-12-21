#!/usr/bin/env bash
# interrupt_vector_generate_check.sh — generate_interrupt_vector（generate 模式）节点的架构断言
#
# 契约（contracts/interrupt_vector_generate.contract.yml）瘦身后只放 arch 中立断言 + 调用本脚本；
# 架构断言全部在此，按 arch profile（cortex-m / riscv32）自推导后逐项求值。
# riscv32 的执行文档是 interrupt_vector_riscv.md（riscv32 单篇）；cortex-m 是 interrupt_vector_generate.md。
#
# ── 契约→脚本迁移映射（critical→✗(bad) / normal→⚠(warn)；ARM/RISC-V 双向回归的对照表）──
# | 原契约断言（cortex-m 版）            | 原严重级 | 本脚本落点                        |
# |--------------------------------------|----------|----------------------------------|
# | ① startup_<chip>.S 存在              | critical | S1（cortex-m 分支）              |
# | ② .data 拷贝用 _sidata               | critical | S2                              |
# | ③ Reset_Handler 调 SystemInit / main | critical | S2                              |
# | ④ HardFault/PendSV 用 ldr+bx         | critical | S2                              |
# | ⑤ .vector_table / .text.Reset_Handler| critical | S2                              |
# | ⑥ 设置栈指针 _estack                 | critical | S2                              |
# | ⑦ 含 .thumb_func                     | critical | S2                              |
# | ⑧ .word 0 数量 ≥ 5                   | normal   | S2（warn）                      |
# | ⑨ DebugMon_Handler 存在              | normal   | S2（warn）                      |
# | ⑩ 含 .thumb_set                      | normal   | S2（warn）                      |
# | ⑪ FPU 使能 CPACR                     | normal   | S2（warn）                      |
# | 文档「补查」8 handler 逐个 .thumb_func | bad     | S3                              |
# | （riscv32 新增）los_start.S 全套 + riscv_hal.c + asm/soc.h + 反向断言 | bad/warn | S4~S6 |
#
# 用法:
#   interrupt_vector_generate_check.sh --vendor <v> --chip <c> [--board <b>] [--arch <a>] [--root .]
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
    -h|--help) sed -n '2,32p' "$0"; exit 0 ;;
    *) echo "未知参数: $1" >&2; exit 2 ;;
  esac
done
[ -n "$VENDOR" ] && [ -n "$CHIP" ] || { echo "ERROR: 至少需要 --vendor 与 --chip" >&2; exit 2; }
BOARD="${BOARD:-$CHIP}"
cd "$ROOT" || { echo "ERROR: 无法进入 --root=$ROOT" >&2; exit 2; }

BASE="device/board/${VENDOR}/${BOARD}/liteos_m"
CFG_GNI="${BASE}/config.gni"
[ -n "$ARCH" ] && AP_ARCH_OVERRIDE="$ARCH"
AP_GNI="$CFG_GNI"
ap_detect_arch   # 失败 exit 2

FAILS=0; PASSES=0; WARNS=0
ok()   { echo "  ✓ $*"; PASSES=$((PASSES+1)); }
bad()  { echo "  ✗ $*"; FAILS=$((FAILS+1)); }
warn() { echo "  ⚠ $*"; WARNS=$((WARNS+1)); }

echo "== 架构：$AP_FAMILY（board_arch=${AP_BOARD_ARCH:-?}，profile=$(basename "$AP_PROFILE")） =="

# arm9 不适用 generate：profile startup.generate_file 为空/null（向量/启动全为厂商汇编）
if [ "$AP_FAMILY" = "arm9" ]; then
  GEN_FILE=$(ap_scalar startup generate_file)
  SLOTS=$(ap_subscalar startup vector system_slots)
  echo "✗ arm9 不适用 generate 断言：profile startup.generate_file=${GEN_FILE:-空}（硬件 ${SLOTS:-?} 槽向量表 + 厂商 boot_*.S）"
  echo "  启动/向量校验走 merge 契约：bash .opencode/skills/oh-chipadapt-l0/scripts/interrupt_vector_check.sh --vendor $VENDOR --chip $CHIP"
  echo "  （若本节点被实例化为 generate 模式，属 DAG/SA 配置错误：arm9 的 startup_mode 只能是 merge）"
  exit 2
fi

if [ "$AP_FAMILY" = "cortex-m" ]; then
  # ════════════════════════ cortex-m：startup_<chip>.S ════════════════════════
  S="${BASE}/src/startup_${CHIP}.S"
  echo "== S1 产物（cortex-m：startup_<chip>.S） =="
  if [ ! -f "$S" ]; then
    bad "$S 不存在"
    echo "== 结果：$FAILS 项 ✗ =="; exit 1
  fi
  ok "startup_${CHIP}.S 存在"

  echo "== S2 契约迁移断言（原 critical→bad / normal→warn） =="
  grep -qF -- '_sidata' "$S" && ok ".data 拷贝用 _sidata" || bad "缺 _sidata（拷贝源，数据段错乱）"
  grep -qE 'bl[[:space:]]+SystemInit' "$S" && ok "Reset_Handler 调 SystemInit" || bad "缺 bl SystemInit"
  grep -qE 'bl[[:space:]]+main' "$S" && ok "Reset_Handler 调 main" || bad "缺 bl main"
  grep -qE 'ldr.*HalExcHardFault' "$S" && ok "HardFault 用 ldr+bx" || bad "缺 ldr HalExcHardFault（跳 Default 即静默死循环）"
  grep -qE 'ldr.*HalPendSV' "$S" && ok "PendSV 用 ldr+bx" || bad "缺 ldr HalPendSV（LOS_Start 后不调度）"
  grep -qF -- '.vector_table' "$S" && ok "含 .vector_table 段" || bad "缺 .vector_table 段（与 .ld 的 KEEP 对不上）"
  grep -qF -- '.text.Reset_Handler' "$S" && ok "含 .text.Reset_Handler 段" || bad "缺 .text.Reset_Handler 段"
  grep -qF -- '_estack' "$S" && ok "设置栈指针 _estack" || bad "缺 _estack（无初始栈）"
  grep -qF -- '.thumb_func' "$S" && ok "含 .thumb_func 声明" || bad "缺 .thumb_func（PendSV 触发即 INVSTATE）"
  N=$(grep -cE '^\s*\.word\s+0\s*$' "$S"); [ "$N" -ge 5 ] && ok ".word 0 数量 $N（≥5）" \
    || warn ".word 0 仅 $N 处（<5——Reserved 槽位不足会让外部中断整体错位）"
  grep -q 'DebugMon' "$S" && ok "含 DebugMon_Handler" || warn "缺 DebugMon_Handler"
  grep -q 'thumb_set' "$S" && ok "含 .thumb_set（外部中断 weak）" || warn "缺 .thumb_set"
  grep -qF -- '0xE000ED88' "$S" && ok "FPU 使能 CPACR" || warn "未见 CPACR 0xE000ED88（M0/M3 无 FPU 合法）"

  echo "== S3 补查：8 个系统异常 handler 逐个 .thumb_func（契约是单条 contains，覆盖不到「逐个」） =="
  MISS=""
  for h in NMI_Handler HardFault_Handler MemManage_Handler BusFault_Handler \
           UsageFault_Handler SVC_Handler DebugMon_Handler PendSV_Handler SysTick_Handler; do
    grep -B1 "^${h}:" "$S" | grep '\.thumb_func' >/dev/null || MISS="$MISS $h"
  done
  [ -z "$MISS" ] && ok "8 个系统异常 handler 均有 .thumb_func" || bad "缺 .thumb_func:$MISS（INVSTATE）"

else
  # ════════════════════════ riscv32：断言值读 profile（startup / interrupt.board_glue）════════════════════════
  # arch_source=sdk 时不适用：generate 断言针对树内 arch 的入口模型（SDK arch 走 merge 检查）
  AS=$(ap_arch_source ".conductor/contracts/sdk_analysis_${CHIP}.yml")
  if [ "$AS" = "sdk" ]; then
    echo "✗ arch_source=sdk 不适用 generate 断言（入口模型随 SDK）——走 merge 检查（interrupt_vector_check.sh /
interrupt_vector_riscv.md「merge 模式（arch_source=sdk）」节）"
    exit 2
  fi
  GEN_FILE=$(ap_scalar startup generate_file)                       # los_start.S
  ENTRY_SEC=$(ap_scalar startup entry_section)                      # .start.text
  ENTRY_SYM=$(ap_scalar startup entry_symbol)                       # _start
  TRAP_SYM=$(ap_subscalar startup vector entry_symbol)              # HalTrapVector（内核 arch 提供）
  FINAL_CALL=$(ap_scalar startup final_call)                        # "tail main"
  GLUE_FILE=$(ap_subscalar interrupt board_glue file)               # riscv_hal.c
  SOC_HEADER=$(ap_subscalar interrupt board_glue soc_header)        # include/asm/soc.h
  S="${BASE}/src/${GEN_FILE}"
  HAL="${BASE}/src/${GLUE_FILE}"
  SOC_H="${BASE}/${SOC_HEADER}"
  echo "== S4 产物（riscv32：${GEN_FILE}，蓝本 qemu） =="
  if [ ! -f "$S" ]; then
    bad "$S 不存在"
  else
    ok "${GEN_FILE} 存在"
    grep -qF -- "${ENTRY_SEC}" "$S" && ok "段名 ${ENTRY_SEC}（与 .ld KEEP 对应）" || bad "缺 .section ${ENTRY_SEC}"
    grep -qE "^\s*\.global\s+${ENTRY_SYM}" "$S" && ok "${ENTRY_SYM} 全局符号" || bad "缺 .global ${ENTRY_SYM}"
    grep -qE 'csrw\s+mtvec' "$S" && grep -qF -- "${TRAP_SYM}" "$S" \
      && ok "csrw mtvec → ${TRAP_SYM}（direct mode）" || bad "缺 mtvec 写入或未指向 ${TRAP_SYM}（单 trap 入口）"
    grep -qF -- '.option norelax' "$S" && grep -qF -- '__global_pointer$' "$S" \
      && ok "gp 初始化带 .option norelax" || bad "缺 norelax/gp（sdata 访问错乱）"
    grep -qF -- '__bss_start' "$S" && grep -qF -- '__bss_end' "$S" \
      && ok "清 bss 区间 __bss_start..__bss_end" || bad "缺 __bss_start/__bss_end"
    grep -qF -- '__start_and_irq_stack_top' "$S" && ok "设栈 __start_and_irq_stack_top" \
      || bad "缺 __start_and_irq_stack_top（初始栈未设）"
    FC1=${FINAL_CALL%% *}; FC2=${FINAL_CALL##* }
    grep -qE "${FC1}[[:space:]]+${FC2}" "$S" && ok "${FINAL_CALL}" || bad "缺 ${FINAL_CALL}"
    grep -qF -- '__data_load_start' "$S" \
      && ok "含 .data 拷贝循环（__data_load_start）" \
      || warn "未引用 __data_load_start——LMA≠VMA 芯片必须拷贝（qemu 同址可豁免）"
    echo "== S5 反向断言（cortex-m 记号不得出现） =="
    HIT=""
    for tok in Reset_Handler '.thumb_func' 'SystemInit' '0xE000ED88' 'ldr' 'bx r0'; do
      grep -qF -- "$tok" "$S" && HIT="$HIT $tok"
    done
    [ -z "$HIT" ] && ok "无 cortex-m 记号" || bad "出现 cortex-m 记号:$HIT（串档）"
  fi

  echo "== S6 板级胶水（${GLUE_FILE} + ${SOC_HEADER}，本节点产物；断言清单读 profile board_glue） =="
  API_REQ=$(ap_sublist interrupt board_glue api_required | tr '\n' ' ')
  if [ ! -f "$HAL" ]; then
    bad "$HAL 不存在"
  else
    ok "${GLUE_FILE} 存在"
    MISS=""
    for fn in $API_REQ; do
      # 定义形态：非 weak、非 static 的函数定义（VOID HalXxx( 或 void HalXxx(）
      grep -qE "(VOID|void)[[:space:]]+${fn}[[:space:]]*\(" "$HAL" || MISS="$MISS $fn(未定义)"
      grep -E "(VOID|void)[[:space:]]+${fn}[[:space:]]*\(" "$HAL" \
        | grep -E '\bweak\b|\bstatic\b' >/dev/null && MISS="$MISS $fn(weak/static)"
    done
    [ -z "$MISS" ] && ok "内核硬依赖函数齐备且非 weak/static：${API_REQ}" \
      || bad "${GLUE_FILE} 缺陷:$MISS（链接期 undefined reference）"
  fi
  SOC_DEFS=$(ap_sublist interrupt board_glue soc_defines | tr '\n' ' ')
  if [ ! -f "$SOC_H" ]; then
    bad "$SOC_H 不存在（内核 los_timer.c 直接引用其地址宏）"
  else
    ok "${SOC_HEADER} 存在"
    MISS=""
    for m in $SOC_DEFS; do
      grep -qE "#define[[:space:]]+${m}\b" "$SOC_H" || MISS="$MISS $m"
    done
    [ -z "$MISS" ] && ok "地址宏齐备：${SOC_DEFS}" \
      || bad "${SOC_HEADER} 缺宏:$MISS（tick 源与 OS_HWI_MAX_NUM 的来源）"
    grep -q 'soc_common.h' "$SOC_H" && ok "包含内核 soc_common.h（RISCV_MSTATUS_MPP 等来源）" \
      || warn "未见 #include \"soc_common.h\"（los_start.S 的 RISCV_MSTATUS_MPP 依赖此链）"
  fi
fi

echo
if [ "$FAILS" -gt 0 ]; then
  echo "== 结果：$FAILS 项 ✗ —— 交付前必须清零 =="
  exit 1
fi
SUM="== 结果：全部通过（$PASSES 项 ✓"
[ "$WARNS" -gt 0 ] && SUM="$SUM, $WARNS 项 ⚠"
echo "$SUM）=="
