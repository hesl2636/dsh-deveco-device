#!/usr/bin/env bash
# kernel_init_check.sh — generate_kernel_init 节点的语义检查
#
# 契约引擎（contracts/kernel_init.contract.yml）表达不了的检查都在这里：
# 跨文件求值、精确计数、组合断言、时序、以及需要"去注释视图"的语义判定。
# 检查按**步骤**分组，编号 S<步骤>-<序号>，与 kernel_init.md 各步骤末尾的「判据」行对应。
#
# 🚨 管道末级禁用 grep -q/-m：早退出使上游写进程（awk/sed/find/grep）吃 SIGPIPE，
#    pipefail 下 141 误报；需静默判定用 grep <pat> >/dev/null（读全量，退出码语义相同）。
#
# arch 语义（单一真源）：family 由 config.gni 的 board_arch 前缀自推（回退 PROJECT.md arch）；
# Kconfig 红线（required/forbidden/tick_knob）读 profile 的 kconfig 块——不硬编码 ARM。
# arch_source 语义：SA 契约 porting_decision.arch_source（sdk/in_tree）——S3-8 消费：
# required/tick_knob 是树内 arch 约束，sdk 分支跳过（SDK arch 自有约束见契约）。
#
# ── 契约→脚本迁移映射（critical→✗(bad)；ARM/RISC-V 双向回归的对照表）──
# | 原契约断言                                     | 适用 arch | 本脚本落点        |
# |------------------------------------------------|-----------|-------------------|
# | target_config.h 含 USE_SYSTEM_DEFINED_INTERRUPT | cortex-m  | S3-8 required 映射 |
# | debug.config 关闭 LOSCFG_ARCH_UNALIGNED_EXC     | cortex-m  | S3-8（=n/未设两形态）|
# | （riscv32）HWI_WITH_ARG=1 / forbidden / WTIMER  | riscv32   | S3-8 profile 驱动  |
#
# 用法:
#   kernel_init_check.sh --vendor <v> --chip <c> [--product <p>] [--board <b>] [--arch <a>] [--root .]
#   kernel_init_check.sh --vendor <v> --chip <c> --scalars     # 只打印决策标量
#
# 退出码: 0 = 全部通过（允许 ⚠）；1 = 存在 ✗；2 = 用法/环境/arch 不可判定
set -uo pipefail

# arch profile 库（source 于 cd 之前——$0 相对路径在此刻才有效）
# shellcheck source=arch_profile.sh
source "$(dirname "$0")/arch_profile.sh"

VENDOR=""; CHIP=""; PRODUCT=""; BOARD=""; ARCH=""; ROOT="."; SCALARS_ONLY=0
while [ $# -gt 0 ]; do
  case "$1" in
    --vendor)  VENDOR="$2";  shift 2 ;;
    --chip)    CHIP="$2";    shift 2 ;;
    --product) PRODUCT="$2"; shift 2 ;;
    --board)   BOARD="$2";   shift 2 ;;
    --arch)    ARCH="$2";    shift 2 ;;
    --root)    ROOT="$2";    shift 2 ;;
    --scalars) SCALARS_ONLY=1; shift ;;
    -h|--help) sed -n '2,12p' "$0"; exit 0 ;;
    *) echo "未知参数: $1" >&2; exit 2 ;;
  esac
done
[ -n "$VENDOR" ] && [ -n "$CHIP" ] || { echo "ERROR: 至少需要 --vendor 与 --chip" >&2; exit 2; }
PRODUCT="${PRODUCT:-$CHIP}"; BOARD="${BOARD:-$PRODUCT}"
cd "$ROOT" || { echo "ERROR: 无法进入 --root=$ROOT" >&2; exit 2; }

YML=".conductor/contracts/sdk_analysis_${CHIP}.yml"
BASE="device/board/${VENDOR}/${BOARD}/liteos_m"
SOC_BASE="device/soc/${VENDOR}/${CHIP}/liteos_m"
SOC_GN="device/soc/${VENDOR}/${CHIP}/BUILD.gn"
CFG_JSON="vendor/${VENDOR}/${PRODUCT}/config.json"
DEBUG_CFG="vendor/${VENDOR}/${PRODUCT}/kernel_configs/debug.config"

# arch 探测：--arch 显式 > config.gni board_arch（生成产物权威）> PROJECT.md arch
[ -n "$ARCH" ] && AP_ARCH_OVERRIDE="$ARCH"
AP_GNI="${BASE}/config.gni"
ap_detect_arch   # 失败 exit 2

yaml_get() {  # yaml_get <dotted.path>  —— 读 sdk_analysis 契约
  python3 - "$YML" "$1" <<'PY' 2>/dev/null
import sys, yaml
try:
    d = yaml.safe_load(open(sys.argv[1])) or {}
except Exception:
    sys.exit(0)
cur = d
for k in sys.argv[2].split('.'):
    cur = (cur or {}).get(k) if isinstance(cur, dict) else None
print('' if cur is None else cur)
PY
}

# ── 决策标量（前置第一步用；也是后续检查的输入）──────────────────────────
LIBC=$(yaml_get porting_decision.libc)
NEWLIB_VARIANT=$(yaml_get porting_decision.newlib_variant)
LIBC_SOURCE=$(yaml_get porting_decision.libc_source)
TOOLCHAIN_LIBC=$(yaml_get sdk_index.toolchain_libc)
SCHEME_SRC=$(yaml_get sdk_index.scheme_source)
TICK=$(yaml_get porting_decision.tick_source)
TICK_API=$(yaml_get porting_decision.tick_api)
MODE=$(yaml_get mode_decision.startup_mode)
CMSIS=$(yaml_get porting_decision.cmsis_rtos2)
ARCH_SOURCE=$(ap_arch_source "$YML")   # sdk / in_tree / 空（缺契约按 in_tree）——S3-8/S5-3 消费

if [ "$SCALARS_ONLY" = "1" ]; then
  echo "cmsis_rtos2              = $CMSIS      # 仅 KAL 可用性，不是启动模式选择器"
  echo "tick_source              = $TICK"
  echo "tick_api                 = $TICK_API"
  echo "tick_frequency           = $(yaml_get porting_decision.tick_frequency)"
  echo "clock.os_sys_clock       = $(yaml_get clock.os_sys_clock)"
  echo "libc                     = $LIBC"
  echo "newlib_variant           = $NEWLIB_VARIANT"
  echo "libc_source              = $LIBC_SOURCE"
  echo "toolchain_libc           = $TOOLCHAIN_LIBC"
  echo "startup_mode             = $MODE"
  echo "arch_family              = $AP_FAMILY  # $(basename "$AP_PROFILE")（board_arch=${AP_BOARD_ARCH}）"
  python3 - "$YML" <<'PY' 2>/dev/null
import sys, yaml
d = yaml.safe_load(open(sys.argv[1])) or {}
rh = ((d.get('startup_code') or {}).get('reset_handler')) or {}
steps = rh.get('oh_required_steps') or []          # list！按 name 查，不是 dict
p = next((s.get('present') for s in steps if s.get('name') == 'call_system_init'), None)
hs = (d.get('porting_decision') or {}).get('heap_symbols') or {}
print('call_system_init.present =', p)
print('heap_symbols             =', hs.get('addr_symbol'), '/', hs.get('limit_symbol'))
PY
  exit 0
fi

[ -f "$YML" ] || echo "⚠ 未找到 $YML——依赖 YAML 的检查将跳过"

# ── 去注释视图 ────────────────────────────────────────────────────────
# 配置/源码里常有 "Do NOT use --specs=nosys.specs"、"# board_arch: ..."、
# "co_power_sleep_enable(false) at runtime"（头部说明注释）这类文字，直接 grep 会把注释
# 当成"已配置/已调用"→ 假通过 / 假告警。
# strip_c 必须**跨行**跟踪 /* */ 状态——只按行处理会漏掉多行块注释。
strip_c() { awk 'BEGIN{inb=0} { line=$0; out=""; i=1; while (i<=length(line)) { if (inb) { p=index(substr(line,i),"*/"); if (p==0) { i=length(line)+1 } else { inb=0; i=i+p+1 } } else { p=index(substr(line,i),"/*"); if (p==0) { out=out substr(line,i); i=length(line)+1 } else { out=out substr(line,i,p-1); inb=1; i=i+p+1 } } } print out }' "$1" 2>/dev/null | sed 's|//.*||'; }
GNI=$(sed 's/#.*//' "$BASE/config.gni" 2>/dev/null)
MAIN_C=$(strip_c "$BASE/src/main.c")
BOARD_C=$(strip_c "$BASE/src/board.c")
DPRINTF_C=$(strip_c "$SOC_BASE/kernel_adapt/dprintf.c")
# target_config.h 落点：board 层（步骤 3.9 唯一指定）
TC_FILE="$BASE/include/target_config.h"
TC=$(strip_c "$TC_FILE")
LOG_SOURCE=$(grep -m1 'log_source' PROJECT.md 2>/dev/null | sed 's/.*: *//' | tr -d ' \r')

FAILS=0; SECTION=""; SEC_HAD=0; CUR=""
bad() { printf '   %-7s ✗ %s\n' "$CUR" "$*"; FAILS=$((FAILS+1)); }
ok()  { printf '   %-7s ✓ %s\n' "$CUR" "$*"; }
warn(){ printf '   %-7s ⚠ %s\n' "$CUR" "$*"; }
sec() { [ -n "$SECTION" ] && [ "$SEC_HAD" = "0" ] && echo "           （全通过）"; SECTION="$1"; SEC_HAD=0; echo; echo "== $1 =="; }
mark(){ CUR="$1"; SEC_HAD=1; }

echo "== 环境 =="
echo "  libc=$LIBC  tick=$TICK($TICK_API)  mode=$MODE  log=$LOG_SOURCE  cmsis_rtos2=$CMSIS  arch_source=${ARCH_SOURCE:-in_tree}"

# ══ 步骤 0  决策一致性（v4） ══════════════════════════════════════════
sec "步骤 0  决策一致性（v4）"
mark S0-1
if [ -z "$LIBC" ]; then
  bad "porting_decision.libc 为空——禁止静默按 musl 继续（先补 sdk_analysis 步骤 6）"
else
  case "$LIBC" in
    newlib)
      mark S0-2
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
      ;;
    musl)
      mark S0-2
      [ -z "$NEWLIB_VARIANT" ] || warn "musl 方案不应填 newlib_variant=$NEWLIB_VARIANT"
      case "$LIBC_SOURCE" in
        oh_default|unknown|"") ok "libc=musl（无可用 GCC 方案 / 兜底）" ;;
        *) warn "libc=musl 但 libc_source=$LIBC_SOURCE（应为 oh_default/unknown）" ;;
      esac
      ;;
    *) bad "porting_decision.libc=$LIBC（只接受 newlib|musl）" ;;
  esac
fi

# ══ 步骤 1  main.c ═══════════════════════════════════════════════════
sec "步骤 1  main.c"

# S1-1 tick 注册必须早于内核初始化（匹配"调用点"带左括号，否则会命中头部注释里的时序说明）
mark S1-1
if [ "$TICK" = "custom" ]; then
  INIT_LINE=$(grep -n "osKernelInitialize(\|LOS_KernelInit(" <<< "$MAIN_C" | head -1 | cut -d: -f1)
  if [ -z "$INIT_LINE" ]; then
    bad "main.c 未找到 osKernelInitialize(/LOS_KernelInit( 调用——内核未初始化，tick 时序校验无意义"
  elif [ -z "$TICK_API" ]; then
    warn "tick_source=custom 但 YAML 的 tick_api 为空——无法校验注册时序，人工确认"
  else
    TICK_LINE=$(grep -n "${TICK_API}(" <<< "$MAIN_C" | head -1 | cut -d: -f1)
    if   [ -z "$TICK_LINE" ];  then bad "未调用 ${TICK_API}（主线内核不会自己注册 tick 源）"
    elif [ "$TICK_LINE" -gt "$INIT_LINE" ]; then bad "${TICK_API} 在第 $TICK_LINE 行，晚于内核初始化（第 $INIT_LINE 行）——必须在之前"
    else ok "tick 注册早于内核初始化（$TICK_LINE < $INIT_LINE）"; fi
  fi
elif [ "$TICK" = "core_timer" ]; then
  ok "tick_source=core_timer（riscv32 CLINT mtime——内核 arch 自带实现，无需注册）"
else
  ok "tick_source=systick，无需注册"
fi

# S1-2 OHOS_SystemInit 在 main() 体内不得先于内核初始化
# 只摘 main() 函数体：sit 模式下该调用在任务函数里（定义位置可能在 main 之前），
# 若按全文行号比较会误报。
mark S1-2
MAIN_BODY=$(awk '/^[A-Za-z_].*[[:space:]]main[[:space:]]*\(/{f=1} f{print; if(f && /^\}/) exit}' <<< "$MAIN_C")
if [ -n "$MAIN_BODY" ] && grep -q "OHOS_SystemInit" <<< "$MAIN_BODY"; then
  KI=$(grep -n "osKernelInitialize(\|LOS_KernelInit(" <<< "$MAIN_BODY" | head -1 | cut -d: -f1)
  OS=$(grep -n "OHOS_SystemInit(" <<< "$MAIN_BODY" | head -1 | cut -d: -f1)
  if [ -n "$KI" ] && [ -n "$OS" ] && [ "$OS" -lt "$KI" ]; then
    bad "main() 体内 OHOS_SystemInit 在第 $OS 行，早于内核初始化（第 $KI 行）——内存池未初始化 → MSP 溢出 HardFault"
  else
    ok "OHOS_SystemInit 位置正确（main 体内晚于内核初始化）"
  fi
else
  ok "OHOS_SystemInit 不在 main() 体内（sit 模式任务上下文）"
fi

# S1-3 阶段日志纪律
mark S1-3
grep -qE "BOARD_LOG|BoardUartPuts\(|SEGGER_RTT_WriteString\(" <<< "$MAIN_C" \
  && ok "阶段日志存在" \
  || bad "缺阶段日志（每阶段一行；nrf 实证 B1/K1/S1/T1/T2 纪律）"

# ══ 步骤 2  board.c / board.h ════════════════════════════════════════
sec "步骤 2  board.c / board.h"

# S2-1 不得 stub 真服务（组件缺席是 scaffold 缺陷；stub 让它静默化）
#   实测芯片曾踩：LiteParamService 无法解析 → 本节点绕行 ~1400 行推理 → 落成 weak stub，
#   被下游判为反模式（与真服务共存即 multiple definition）。正解是 config.json feature（S7-2）。
#   注意：FUN_ARG_S / HiLogPrintf stub 是有条件的合法形态，不在此列。
mark S2-1
STUB=$(grep -nE 'LiteParamService' <<< "$BOARD_C" | head -3)
[ -z "$STUB" ] && ok "未 stub 真服务（组件缺席应回报 scaffold）" \
  || bad "board.c 里 stub 了真服务：$STUB"

# S2-2 不得调用 SystemInit（call_system_init.present=false 时才是 board.c 实现）；
#      riscv32 无 SystemInit 概念（时钟/PLIC 内联 BoardInit/main）——出现即错
mark S2-2
if [ "$AP_FAMILY" = "riscv32" ] && grep -qE "SystemInit[[:space:]]*\(" <<< "$BOARD_C"; then
  bad "board.c 出现 SystemInit——riscv32 无此概念（时钟/PLIC 初始化内联 BoardInit/main，profile startup.model_notes）"
elif grep -qE "SystemInit[[:space:]]*\(" <<< "$BOARD_C"; then
  grep -qE "(void|int)[[:space:]]+SystemInit[[:space:]]*\(" <<< "$BOARD_C" \
    && ok "board.c 自行实现 SystemInit（present=false 分支）" \
    || bad "调用了 SystemInit()——应由 startup 汇编调用，board.c 重复初始化"
else
  ok "未调用 SystemInit"
fi

# S2-3 __stack_chk_fail 体内禁 printf/LOS_Panic（异常期二次崩溃，直写后端安全）；
#      musl porting 自供该符号——不定义为正解，定义了只验体内语义。
mark S2-3
if grep -q "__stack_chk_fail" <<< "$BOARD_C"; then
  SC_BODY=$(awk '/__stack_chk_fail/{f=1} f{print} f&&/\}/{exit}' <<< "$BOARD_C")
  grep -qE "\bprintf[[:space:]]*\(|LOS_Panic" <<< "$SC_BODY" \
    && bad "__stack_chk_fail 体内有 printf/LOS_Panic——改直写后端函数或裸 while(1)" \
    || ok "__stack_chk_fail 语义正确（定义了——若链接报 multiple definition 则移除，musl 自供）"
else
  ok "未定义 __stack_chk_fail——musl porting 自供（不定义是安全侧；链接报 undefined 才需补）"
fi

# S2-4 WDT 禁用
mark S2-4
grep -qE "wdt_enable[[:space:]]*\(|WDT_Disable|wdt_disable" <<< "$BOARD_C" \
  && ok "BoardInit 含 WDT 禁用" \
  || warn "BoardInit 未见 WDT 禁用（bring-up 期无喂狗者 → 周期性复位，易误判为栈溢出）"

# S2-5 sleep 禁用——仅 SDK 提供 sleep API 时适用（探针＝SDK 头文件）
mark S2-5
SOC_SDK="device/soc/${VENDOR}/${CHIP}/sdk"
if [ -d "$SOC_SDK" ] && ! grep -rqE 'sleep_enable|sleep_disable|CFG_SLEEP' "$SOC_SDK" --include='*.h' 2>/dev/null; then
  ok "SDK 无 sleep API——禁用项不适用"
elif grep -qE "sleep_enable|sleep_disable|CFG_SLEEP" <<< "$BOARD_C"; then
  ok "BoardInit 含 sleep 禁用"
else
  bad "缺 sleep 禁用（SDK ROM ultra-sleep 与 LiteOS-M idle(WFI) 冲突 → 调度器后冻结）"
fi

# ══ 步骤 3  target_config.h ═════════════════════════════════════════
sec "步骤 3  target_config.h"

# S3-1 全量 LOSCFG 宏正名（错名 = 无消费者 → 内核静默回退默认值）
# ⚠️ 必须在含 kernel/liteos_m 的完整工作区根执行（脚本用 cwd 相对 glob 读"合法域"）；
#    只含 device/vendor 的裁剪目录会把所有宏误判为"错名"。
mark S3-1
if [ -d kernel/liteos_m ]; then
  SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
  LOSGCFG_PY="$SCRIPT_DIR/losgcfg_check.py"
  [ -f "$LOSGCFG_PY" ] || LOSGCFG_PY=".opencode/skills/oh-chipadapt-l0/scripts/losgcfg_check.py"
  python3 "$LOSGCFG_PY" \
    "$BASE/include/target_config.h" "$VENDOR" \
    && ok "LOSCFG 宏全部正名" || bad "存在错名 LOSCFG 宏（见上）"
else
  warn "跳过：当前目录无 kernel/liteos_m（需完整工作区根）——不是失败"
fi

# S3-2 IPC 池值预算
mark S3-2
IPC=$(grep -E "LOSCFG_BASE_IPC_(SEM|MUX|QUEUE)_LIMIT" "$TC_FILE" 2>/dev/null)
sem=$(echo "$IPC" | grep -oE 'SEM_LIMIT[[:space:]]+[0-9]+'   | grep -oE '[0-9]+$'); sem=${sem:-0}
mux=$(echo "$IPC" | grep -oE 'MUX_LIMIT[[:space:]]+[0-9]+'   | grep -oE '[0-9]+$'); mux=${mux:-0}
que=$(echo "$IPC" | grep -oE 'QUEUE_LIMIT[[:space:]]+[0-9]+' | grep -oE '[0-9]+$'); que=${que:-0}
{ [ "$sem" -ge 16 ] && [ "$mux" -ge 16 ] && [ "$que" -ge 12 ]; } \
  && ok "IPC 池 $sem/$mux/$que（≥16/16/12）" \
  || bad "IPC 池 $sem/$mux/$que 低于下限 16/16/12（默认 6/6/6 → mutex 池耗尽 → samgr 服务注册失败）"

# S3-3 ARCH_ARM_VER 覆写（cortex-m 专属；仅 libc=musl 需要——musl 靠该 arch 串决定编译哪些源文件；
#      newlib 不需要，厂家仓 newlib 版就没有覆写。riscv32 无此符号——profile kconfig.forbidden）
# 只匹配赋值行——config.gni 常在赋值前写 "# board_arch: ..." 注释。
mark S3-3
if [ "$AP_FAMILY" = "riscv32" ]; then
  if printf '%s' "$TC" | grep -q 'LOSCFG_ARCH_ARM_VER' || grep -q 'LOSCFG_ARCH_ARM_VER' <<< "$GNI"; then
    bad "riscv32 出现 LOSCFG_ARCH_ARM_VER（ARM/musl 专属覆写，profile kconfig.forbidden——写了也无意义）"
  else
    ok "riscv32：无 ARCH_ARM_VER 概念，跳过"
  fi
else
ARCH=$(grep -E '^[[:space:]]*board_arch[[:space:]]*=' <<< "$GNI" | head -1 | sed 's/.*=[[:space:]]*"//' | sed 's/".*//')
ARM9_BOARD_ARCH=$(ap_variant_field arm9 board_arch)
case "$ARCH" in
  armv7e-m)
    if [ "$LIBC" = "musl" ]; then
      grep -q 'undef LOSCFG_ARCH_ARM_VER' "$TC_FILE" 2>/dev/null \
        && grep -q 'define LOSCFG_ARCH_ARM_VER.*armv7e-m' "$TC_FILE" \
        && ok "musl：LOSCFG_ARCH_ARM_VER 已覆写为 armv7e-m" \
        || bad 'musl 需覆写 LOSCFG_ARCH_ARM_VER 为 "armv7e-m"（否则 config.h 生成 armv7-m → musl 选错 string 例程集合）'
    else
      ok "newlib（$LIBC）：无需 ARCH_ARM_VER 覆写"
    fi ;;
  armv6-m|armv7-m) ok "board_arch=$ARCH，无需覆写" ;;
  "$ARM9_BOARD_ARCH")
    if [ "$LIBC" = "musl" ]; then
      grep -qE '#[[:space:]]*undef[[:space:]]+LOSCFG_ARCH_ARM_VER' "$TC_FILE" 2>/dev/null \
        && grep -qE "#[[:space:]]*define[[:space:]]+LOSCFG_ARCH_ARM_VER[[:space:]]+\"?$ARCH" "$TC_FILE" \
        && ok "musl：LOSCFG_ARCH_ARM_VER 已覆写为 $ARCH" \
        || bad "musl 需覆写 LOSCFG_ARCH_ARM_VER 为 \"$ARCH\"（$ARCH 对应 musl 的 ARMv5 string 例程集）"
    else
      ok "newlib（$LIBC）：无需 ARCH_ARM_VER 覆写"
    fi ;;
  *) warn "board_arch='$ARCH' 非法（应为 armv6-m/armv7-m/armv7e-m）" ;;
esac
fi

# S3-4 target_config.h 只能放一处
mark S3-4
if [ -f "$BASE/include/target_config.h" ] && [ -f "$SOC_BASE/target_config.h" ]; then
  bad "同时存在于 board 层与 SoC 层——只能放一处（两处会各编译一份，行为不可预期）"
else
  ok "target_config.h 位置唯一"
fi

# S3-5 heap 块类型纪律（此文件在 los_typedef.h 之前被 include，旧类型/ADDR 非指针都会编译失败）。
#   两种堆模型均合法（ADDR 外部地址 / SIZE 静态数组·链接符号），按实际所写宏校验。
mark S3-5
TYPE_BAD=$(grep -nE '\b(UINT32|UINTPTR)\b' <<< "$TC" | head -3)
ADDR=$(grep -E 'define[[:space:]]+LOSCFG_SYS_HEAP_ADDR' <<< "$TC")
SIZE=$(grep -E 'define[[:space:]]+LOSCFG_SYS_HEAP_SIZE' <<< "$TC")
if [ -n "$TYPE_BAD" ]; then
  bad "用了 LiteOS 旧类型 UINT32/UINTPTR（此文件在 los_typedef.h 之前被 include）→ 改 uint32_t/uintptr_t：$TYPE_BAD"
elif [ -n "$ADDR" ]; then
  grep -q '((void \*)' <<< "$ADDR" \
    && ok "heap 块类型纪律（ADDR 模型：(void*) 强转 + stdint 类型）" \
    || bad "LOSCFG_SYS_HEAP_ADDR 必须以 (void*) 强转——内核接口预期指针，整数直传 -Werror=int-conversion"
elif [ -n "$SIZE" ]; then
  ok "heap 块类型纪律（SIZE 模型：静态数组/链接符号上限）"
else
  bad "缺堆配置宏——LOSCFG_SYS_HEAP_ADDR（外部地址模型）或 LOSCFG_SYS_HEAP_SIZE（静态数组/链接符号模型）二选一"
fi

# S3-6 tick 整除性（TICK_PER_SECOND 不整除 OS_SYS_CLOCK → 截断漂移/初始化失败）
mark S3-6
CLK=$(grep -oE 'OS_SYS_CLOCK[[:space:]]+[0-9xXa-fA-F]+' <<< "$TC" | grep -oE '[0-9][0-9xXa-fA-F]*$' | head -1)
TPS=$(grep -oE 'LOSCFG_BASE_CORE_TICK_PER_SECOND[[:space:]]+[0-9xXa-fA-F]+' <<< "$TC" | grep -oE '[0-9][0-9xXa-fA-F]*$' | head -1)
if [ -z "$CLK" ] || [ -z "$TPS" ]; then
  warn "未同时取到 OS_SYS_CLOCK(${CLK:-?}) 与 TICK_PER_SECOND(${TPS:-?})——无法算整除性，人工核对"
elif [ "$((TPS))" -eq 0 ] 2>/dev/null; then
  bad "LOSCFG_BASE_CORE_TICK_PER_SECOND=0"
elif [ "$((CLK % TPS))" -eq 0 ] 2>/dev/null; then
  ok "tick 整除：OS_SYS_CLOCK=$CLK % TICK_PER_SECOND=$TPS == 0"
else
  bad "OS_SYS_CLOCK=$CLK 不被 TICK_PER_SECOND=$TPS 整除——截断漂移"
fi

# S3-7 FPU 帧链路（cortex-m 专属；riscv32 硬浮点被 supported.blocked_when 阻塞，天然豁免）
mark S3-7
if [ "$AP_FAMILY" = "riscv32" ]; then
  ok "riscv32：硬浮点 ABI 走阻塞边界（profile supported.blocked_when），FPU 帧检查豁免"
else
ABI=$(grep -E '^[[:space:]]*board_float_abi[[:space:]]*=' <<< "$GNI" | head -1 | sed 's/.*=[[:space:]]*"//' | sed 's/".*//')
if [ "$ABI" != "hard" ]; then
  ok "board_float_abi=${ABI:-未声明}——非 hard-float，FPU 帧天然豁免"
elif grep -qE '#define[[:space:]]+__FPU_USED' <<< "$TC"; then
  ok "FPU 帧：本文件显式 #define __FPU_USED"
else
  FPU_OK=""
  for h in $(grep -oE '#include[[:space:]]+"[A-Za-z0-9_.]+\.h"' <<< "$TC" | sed 's/.*"\(.*\)"/\1/'); do
    P=$(find "device/soc/${VENDOR}/${CHIP}" "$BASE/include" -name "$h" 2>/dev/null | head -1)
    [ -n "$P" ] || continue
    grep -rqE 'define[[:space:]]+__FPU_PRESENT[[:space:]]+1' "$(dirname "$P")" 2>/dev/null && FPU_OK="$h"
  done
  [ -n "$FPU_OK" ] && ok "FPU 帧：include 链（$FPU_OK）定义 __FPU_PRESENT=1" \
    || bad "hard-float 但 include 链未定义 __FPU_PRESENT——CMSIS fallback 取 0U，FPU 帧不入上下文，首次任务切换 PC=0xCACACACA（补芯片头 include 或显式 #define __FPU_USED）"
fi
fi


# S3-8 Kconfig 红线（profile 驱动：kconfig.required / forbidden / tick_knob）
#   契约下沉项（映射 critical→bad）：
#   - cortex-m：USE_SYSTEM_DEFINED_INTERRUPT（target_config.h）+ ARCH_UNALIGNED_EXC 关闭（debug.config）
#   - riscv32：LOSCFG_PLATFORM_HWI_WITH_ARG=1（编译期 #error 级）+ forbidden 三符号 + TICK_WTIMER=1
#   ⚠ required / tick_knob 是树内 arch 的约束，arch_source=sdk 时跳过（SDK arch 的约束见 SA 契约）；
#   forbidden 是架构级死宏，两个分支都查。
mark S3-8
DBG_CFG_VIEW=$(sed 's/#.*//' "$DEBUG_CFG" 2>/dev/null)
if [ "$ARCH_SOURCE" = "sdk" ]; then
  ok "arch_source=sdk：树内 Kconfig 红线不适用（required/tick_knob 随 SDK arch——按 SA 契约 porting_decision 核对）"
else
KREQ_FAIL=""
while IFS='=' read -r kname kval; do
  [ -z "$kname" ] && continue
  case "$kval" in
    1) kform_n="=y";; 0) kform_n="=n";; *) kform_n="=$kval";;
  esac
  # 通过判据：target_config.h 的 #define（任意值先看存在）或 debug.config 的 =y/=n；值不符另报
  tc_hit=$(printf '%s' "$TC" | grep -E "#define[[:space:]]+${kname}\b" | head -1)
  dbg_hit=$(printf '%s' "$DBG_CFG_VIEW" | grep -E "^${kname}[[:space:]]*=" | head -1)
  if [ -z "$tc_hit" ] && [ -z "$dbg_hit" ]; then
    KREQ_FAIL="$KREQ_FAIL $kname(缺)"
  else
    # 值校验：#define 值或 =y/=n 形态须与 profile 一致
    tc_val=$(printf '%s' "$tc_hit" | sed 's/.*#define[[:space:]]*//' | awk '{print $2}')
    case "$tc_val" in
      1|01) tc_num=1;; 0|00|"") tc_num="";; *) tc_num="$tc_val";;
    esac
    dbg_val=$(printf '%s' "$dbg_hit" | sed "s/.*${kname}[[:space:]]*=//" | tr -d '[:space:]')
    [ "$dbg_val" = "y" ] && dbg_num=1
    [ "$dbg_val" = "n" ] && dbg_num=0
    v_ok=""
    [ "${tc_num:-}" = "$kval" ] && v_ok=1
    [ "${dbg_num:-}" = "$kval" ] && v_ok=1
    [ "$kval" = "0" ] && [ -n "$dbg_hit" ] && [ "$dbg_val" = "n" ] && v_ok=1
    [ -z "$v_ok" ] && KREQ_FAIL="$KREQ_FAIL $kname(值应为 $kval)"
  fi
done < <(ap_map kconfig required)
if [ -z "$KREQ_FAIL" ]; then
  ok "Kconfig 红线齐备（$AP_FAMILY：$(ap_map kconfig required | cut -d= -f1 | tr '\n' ' ')）"
else
  bad "Kconfig 红线缺失/错值:$KREQ_FAIL（$(basename "$AP_PROFILE") kconfig.required——cortex-m 为 USE_SYSTEM_DEFINED_INTERRUPT=0/UNALIGNED_EXC=0，riscv32 为 HWI_WITH_ARG=1）"
fi
fi

KFORB_FAIL=""
for kname in $(ap_list kconfig forbidden); do
  if printf '%s' "$TC" | grep -qE "#define[[:space:]]+${kname}\b" || printf '%s' "$DBG_CFG_VIEW" | grep -qE "^${kname}[[:space:]]*="; then
    KFORB_FAIL="$KFORB_FAIL $kname"
  fi
done
if [ -n "$(ap_list kconfig forbidden)" ]; then
  [ -z "$KFORB_FAIL" ] && ok "本架构无效符号未出现（forbidden：$(ap_list kconfig forbidden | tr '\n' ' ')）"     || bad "出现本架构无效/死宏:$KFORB_FAIL（profile kconfig.forbidden——写了也不生效，掩盖配置缺口）"
fi

# tick 旋钮：WTIMER（树内 arch 约束——64 位 mtime=1 / 32 位 SysTick=0；arch_source=sdk 时
# 位宽随 SDK 定时器实现，跳过并按 SA 契约核对）
TK=$(ap_scalar kconfig tick_knob)
TK_NAME=${TK%%=*}; TK_VAL=${TK##*=}
if [ "$ARCH_SOURCE" = "sdk" ]; then
  ok "${TK_NAME} 旋钮随 SDK 定时器位宽（arch_source=sdk）——按 SA 契约 tick 描述核对"
elif [ -n "$TK_NAME" ] && [ "$TK_VAL" = "1" ]; then
  # 匹配行形如「#define NAME 1」——值在第 3 列（$2 是宏名）
  tk_hit=$(printf '%s' "$TC" | grep -E "#define[[:space:]]+${TK_NAME}\b" | head -1 | awk '{print $3}')
  [ "$tk_hit" = "1" ] && ok "${TK_NAME}=1（64 位 wtimer——los_tick.c 消费）"     || bad "缺 ${TK_NAME}=1（默认 0——tick 计数按 32 位回绕，riscv32 mtime 是 64 位）"
elif [ -n "$TK_NAME" ]; then
  # 匹配行形如「#define NAME 1」——值在第 3 列（$2 是宏名）
  tk_hit=$(printf '%s' "$TC" | grep -E "#define[[:space:]]+${TK_NAME}\b" | head -1 | awk '{print $3}')
  if [ -z "$tk_hit" ]; then
    if [ "$AP_FAMILY" = "arm9" ]; then
      ok "${TK_NAME} 缺省（=0，$(ap_scalar tick source) 定时器语义）"
    else
      ok "${TK_NAME} 缺省（=0，SysTick 24 位语义）"
    fi
  elif [ "$tk_hit" = "0" ]; then
    ok "${TK_NAME}=0"
  else
    bad "${TK_NAME}=$tk_hit（应为 0——24 位 SysTick）"
  fi
fi

# ══ 步骤 4  日志后端 ════════════════════════════════════════════════
sec "步骤 4  日志后端（serial → dprintf.c / rtt → SEGGER_RTT）"

if [ "$LOG_SOURCE" = "rtt" ]; then
  mark S4-1
  MISS=""
  for f in src/rtt/SEGGER_RTT.c src/rtt/SEGGER_RTT.h src/rtt/SEGGER_RTT_Conf.h src/rtt/SEGGER_RTT_printf.c; do
    [ -f "$BASE/$f" ] || MISS="$MISS $f"
  done
  [ -z "$MISS" ] && ok "4 个 SEGGER_RTT 文件齐备" || bad "缺少:$MISS"
  mark S4-2
  grep -q "4096\|512" "$BASE/src/rtt/SEGGER_RTT_Conf.h" 2>/dev/null \
    && ok "BUFFER_SIZE_UP 已按 RAM 档设置" \
    || warn "SEGGER_RTT_Conf.h 未见 BUFFER_SIZE_UP 档位值（64K→4096 / 32K→512）"
else
  mark S4-1
  grep -q "BoardUartPuts" <<< "$BOARD_C" && ok "board.c 含 BoardUartPuts" \
    || bad "board.c 缺少 BoardUartPuts（serial 模式日志输出函数）"
  if [ "$LIBC" = "musl" ]; then
  mark S4-2
  if [ ! -f "$SOC_BASE/kernel_adapt/dprintf.c" ]; then
    bad "缺少 kernel_adapt/dprintf.c"
  else
    MISS=""
    # musl porting 不提供 printf.c，适配层要自己实现 printf/puts/putchar。
    # 不要加 dprintf：L0 无消费者（libmusl-c.a 不定义、最终镜像既无该符号也无未定义引用），
    # 参照实现同样没有——要求它只会假红。
    for fn in "int printf" "int puts" "int putchar"; do
      grep -q "$fn" <<< "$DPRINTF_C" || MISS="$MISS ${fn#int }"
    done
    [ -z "$MISS" ] && ok "dprintf.c 实现 3 个函数（printf/puts/putchar）" \
      || bad "dprintf.c 缺少:$MISS（musl porting 不提供 printf.c）"
    mark S4-3
    if grep -q "g_taskScheduled" <<< "$DPRINTF_C"; then
      warn "dprintf 带 g_taskScheduled 检查（旧形态）：调度器启动前丢格式化内容（%s 原样输出）；应改 vsnprintf_s（步骤 4）"
    elif grep -q "vsnprintf_s" <<< "$DPRINTF_C"; then
      ok "格式化走 vsnprintf_s（securec 实现，内核启动前后均可用，无需 g_taskScheduled 检查）"
    else
      bad "dprintf 应以 vsnprintf_s 格式化——musl vsnprintf 在内核启动早期取不到当前任务（步骤 4）"
    fi
    mark S4-4
    awk '/char[ \t]+buf[ \t]*\[/ && !/static/' <<< "$DPRINTF_C" | grep . >/dev/null \
      && bad "格式化缓冲在栈上——小栈任务（hiview 2K / 测试 1.6K）会溢出破坏堆；改 static/全局" \
      || ok "格式化缓冲不在栈上"
  fi
  else
    ok "newlib 方案：日志 printf 由方案提供（SDK printf / __wrap_printf；不要求 dprintf.c）"
  fi
fi

# ══ 步骤 5  config.gni ══════════════════════════════════════════════
sec "步骤 5  config.gni"

# 步骤 5 的 config.gni 字段完整性（board_ld_flags / force_link_libs / --wrap / -nostdlib /
# 架构变量）归 import_kernel 节点（一次成型，见 import_kernel_check.sh 步骤 6）——
# 本节点只消费，不重复那套语义检查；这里只留本节点自己写的那两处。

# S5-1 GN 列表参数必须拆项
mark S5-1
GN_SPLIT=$(grep -nE '"-(e|x|I) [^"]+"' "$BASE/config.gni" "$BASE/BUILD.gn" 2>/dev/null)
[ -z "$GN_SPLIT" ] && ok "GN 参数已拆项" \
  || bad "GN 列表里有未拆项的参数（GN 会当成单个参数）：$GN_SPLIT"

# S5-2 禁 --allow-multiple-definition 救场
mark S5-2
grep -q 'allow-multiple-definition' <<< "$GNI" \
  && bad "含 --allow-multiple-definition——全局掩蔽所有符号碰撞，真错误会静默溜过上板" \
  || ok "未使用 --allow-multiple-definition"

# S5-3 porting .c 的内核非导出头必须能在 include_dirs 里解析
#   实测芯片曾踩：los_pm.h（components/power/）未并入 → 编译期 fatal error，多花一轮编译。
#   ① 同名头在树内多处时任一所在目录已入 include_dirs 即算解析；
#   ② 扫描面排除 **/kernel_liteos_m/arch/（SDK arch 模块自带 include 配置，归 import_kernel 探针管）。
mark S5-3
if [ ! -d kernel/liteos_m ]; then
  warn "跳过：当前目录无 kernel/liteos_m（需完整工作区根）"
else
  GN_FILES=$(find "device/soc/${VENDOR}/${CHIP}" -name BUILD.gn 2>/dev/null; echo "$BASE/config.gni")
  INC_SET=$(grep -rhoE '"[^"]*//[^"]*"' $GN_FILES 2>/dev/null | tr -d '"' | sed 's|/*$||' | sort -u)
  INC_MISS=""
  for c in $(grep -rlE '#include[[:space:]]*[<"]los_[a-z0-9_]+\.h' \
               "device/soc/${VENDOR}/${CHIP}" --include='*.c' 2>/dev/null | grep kernel_liteos_m | grep -v '/arch/'); do
    grep -qF "$(basename "$c")" $GN_FILES 2>/dev/null || continue    # 未进 sources 的不判
    for h in $(strip_c "$c" | grep -oE '#include[[:space:]]*[<"]los_[a-z0-9_]+\.h' | grep -oE 'los_[a-z0-9_]+\.h'); do
      CAND=$(find kernel/liteos_m -name "$h" 2>/dev/null)
      [ -n "$CAND" ] || continue
      RES=""
      while IFS= read -r P; do
        grep -qxF "//$(dirname "$P")" <<< "$INC_SET" && { RES=1; break; }
      done <<< "$CAND"
      [ -n "$RES" ] || INC_MISS="$INC_MISS $h"
    done
  done
  [ -z "$INC_MISS" ] && ok "porting .c 的内核头均可由 include_dirs 解析" \
    || bad "porting .c 的内核头不在 include_dirs：$INC_MISS（并入 config.gni 的 board_include_dirs 或该模块 BUILD.gn）"
fi

# S5-4 rv32 真机字符串对齐保护——musl porting memcmp.c 按字比较，严格对齐硬件遇非对齐键即崩
#   （参数系统 trie 键，从零适配第一次烧录即 mcause=4，实证）；此宏只能经 cflags -D（Kconfig depends ARCH_ARM）。
#   cortex-m 不适用：M3+ LDR 容忍非对齐，且该宏在 ARM 上会置 CCR.UNALIGN_TRP（步骤 3 红线 6）。
mark S5-4
if [ "$AP_FAMILY" = "arm9" ]; then
  # 该宏的期望值来自 profile kconfig.required（arm9: LOSCFG_ARCH_UNALIGNED_EXC=1）
  REQ_UNALIGNED=$(ap_map kconfig required | grep -m1 '^LOSCFG_ARCH_UNALIGNED_EXC=')
  UNALIGNED_KEY=${REQ_UNALIGNED%%=*}
  UNALIGNED_VAL=${REQ_UNALIGNED##*=}
  if [ -z "$REQ_UNALIGNED" ] || [ "$UNALIGNED_VAL" != "1" ]; then
    warn "profile kconfig.required 未声明 LOSCFG_ARCH_UNALIGNED_EXC=1——跳过对齐保护检查"
  else
    KC_HIT=$(grep -ls "^[[:space:]]*${UNALIGNED_KEY}[[:space:]]*=[[:space:]]*y" \
               "vendor/${VENDOR}/${PRODUCT}/kernel_configs/"*.config 2>/dev/null | head -1)
    if grep -qE "^[[:space:]]*#[[:space:]]*define[[:space:]]+${UNALIGNED_KEY}[[:space:]]+1" <<< "$TC"; then
      ok "$AP_FAMILY 对齐保护已启用（target_config.h #define ${UNALIGNED_KEY} 1）"
    elif [ -n "$KC_HIT" ]; then
      ok "$AP_FAMILY 对齐保护已启用（Kconfig：${KC_HIT#vendor/}）"
    else
      bad "$AP_FAMILY 缺 ${UNALIGNED_KEY}=1——ARMv5TE 无硬件非对齐 LDR，musl memcmp 字比较在非对齐指针上 data abort（写 target_config.h 或 kernel_configs/*.config，步骤 5）"
    fi
  fi
elif [ "$AP_FAMILY" != "riscv32" ]; then
  ok "对齐保护不适用（$AP_FAMILY）"
elif [ "$LIBC" = "newlib" ]; then
  warn "newlib+rv32 的 memcmp 对齐行为未实证——第一次烧录若 mcause=4，参照 musl 的处理办法（步骤 5）"
elif printf '%s\n' "$GNI" | grep -q 'LOSCFG_ARCH_UNALIGNED_EXC'; then
  ok "musl memcmp 对齐保护已启用（board_cflags -D）"
elif printf '%s\n' "$GNI" | grep -q -- '--wrap=memcmp'; then
  ok "对齐保护由 --wrap=memcmp 等效提供"
else
  bad 'board_cflags 缺 -DLOSCFG_ARCH_UNALIGNED_EXC——musl memcmp 按字比较，真机第一次烧录即 mcause=4 崩（步骤 5）'
fi

# ══ 步骤 6  BUILD.gn ════════════════════════════════════════════════
sec "步骤 6  BUILD.gn（board / kernel_adapt / SDK 启动子模块 / SoC）"

# S6-1 -L./libs 必须在 config("public") 内
mark S6-1
grep -q '"-L./libs"' "$BASE/BUILD.gn" && grep -q 'config("public")' "$BASE/BUILD.gn" \
  && ok '-L./libs 在 config("public") 内' \
  || bad '-L./libs 应在 config("public") 中（缺失报 cannot find -lbootstrap）'

# S6-2 whole-archive 开闭成对
mark S6-2
if grep -q 'whole-archive' "$BASE/BUILD.gn"; then
  grep -q 'no-whole-archive' "$BASE/BUILD.gn" \
    && ok "whole-archive 开闭成对" \
    || bad "开了 --whole-archive 未闭合——start-group 段全部 inputs（含 libmusl-c.a）被强链 → musl remove 与 vfs_fs 双定义"
else
  warn "board BUILD.gn 未见 whole-archive（force_link_libs 为空时可不写）"
fi

# S6-3 naked 模块的 -fno-stack-protector（cortex-m merge 专属——oh_exception_handlers.c 是 naked；
#      riscv32 无 naked C 产物：merge 只改 mtvec，generate 的 los_start.S 是汇编不吃 stack protector）
mark S6-3
if [ "$MODE" = "merge" ] && [ "$AP_FAMILY" = "cortex-m" ]; then
  grep -q 'fno-stack-protector' "$SOC_BASE/kernel_adapt/BUILD.gn" \
    && ok "kernel_adapt 已关栈保护" \
    || bad "kernel_adapt/BUILD.gn 缺 -fno-stack-protector（oh_exception_handlers.c 是 naked 函数）"
  grep -rq 'fno-stack-protector' "device/soc/${VENDOR}/${CHIP}/sdk/" 2>/dev/null \
    || warn "SDK 启动文件所在 kernel_module 未找到 -fno-stack-protector（naked reset_handler 需要）"
elif [ "$MODE" = "merge" ] && [ "$AP_FAMILY" = "arm9" ]; then
  ok "arm9 merge：无 naked C 产物（厂商向量/启动全为汇编），栈保护检查豁免"
elif [ "$MODE" = "merge" ]; then
  ok "riscv32 merge：无 naked C 产物（mtvec 指向 + riscv_hal.c），栈保护检查豁免"
else
  ok "generate 模式无 SDK 启动子模块"
fi

# S6-4 kernel_adapt 不得重复 SDK 自带的 porting 目录
mark S6-4
SDK_PORTING="device/soc/${VENDOR}/${CHIP}/sdk/third_party/kernel_liteos_m/porting"
DUP=""
if [ -d "$SDK_PORTING" ]; then
  for d in pmu_timer low_power; do
    [ -d "$SDK_PORTING/$d" ] && [ -d "$SOC_BASE/kernel_adapt/$d" ] && DUP="$DUP $d"
  done
fi
[ -z "$DUP" ] && ok "未重复 SDK 自带 porting" \
  || bad "kernel_adapt 下与 SDK 自带 porting 重复:$DUP——应直接引用 SDK 资产，不要重写一份"

# S6-5 oh_exception_handlers.c 恰好挂载一次（GIV 只产出 .c，挂载归本步）
#   实测芯片曾踩：GIV 挂进 SDK 启动子模块 + 本步挂进 kernel_adapt → 7 个 handler multiple definition
mark S6-5
if [ "$MODE" = "merge" ] && [ "$AP_FAMILY" = "arm9" ]; then
  ok "arm9 merge：无 oh_exception_handlers.c（异常入口是厂商 boot_handlers，OH 侧只补板级 intc_init）"
elif [ "$MODE" = "merge" ] && [ "$AP_FAMILY" != "cortex-m" ]; then
  ok "riscv32 merge：无 oh_exception_handlers.c（挂载对象是 riscv_hal.c，归 6.1 board sources）"
elif [ "$MODE" = "merge" ]; then
  KA="$SOC_BASE/kernel_adapt/BUILD.gn"
  OTHERS=$(find "device/soc/${VENDOR}/${CHIP}" -name BUILD.gn \
             -exec grep -lE -- '"[^"]*oh_exception_handlers\.c"' {} + 2>/dev/null \
           | grep -v "^$KA$")
  if ! grep -qE -- '"[^"]*oh_exception_handlers\.c"' "$KA" 2>/dev/null; then
    bad "kernel_adapt/BUILD.gn 未挂载 oh_exception_handlers.c（挂载归本任务）→ 桥接不会被编译"
  elif [ -n "$OTHERS" ]; then
    bad "oh_exception_handlers.c 被重复挂载：$OTHERS ⊕ kernel_adapt → multiple definition"
  else
    ok "oh_exception_handlers.c 唯一挂载（kernel_adapt）"
  fi
else
  ok "generate 模式无 oh_exception_handlers.c（桥接在 startup.S）"
fi

# S6-6 merge 时 SoC chip BUILD.gn 必须启用 liteos_m 模块（IK 期是注释态，本步创建目录后启用）
mark S6-6
if [ "$MODE" = "merge" ]; then
  sed 's/#.*//' "$SOC_GN" 2>/dev/null | grep '"liteos_m"' >/dev/null \
    && ok "SoC chip BUILD.gn 已启用 liteos_m 模块" \
    || bad 'SoC chip BUILD.gn 的 modules 未含 "liteos_m"——适配层不编译（IK 期注释态，本步启用）'
else
  ok "generate 模式无 SoC liteos_m 模块"
fi

# ══ 步骤 7  debug.config / config.json ══════════════════════════════
sec "步骤 7  debug.config / config.json"

# S7-1 debug.config 不得落在 device/board/
mark S7-1
find device/board -name debug.config 2>/dev/null | grep . >/dev/null \
  && bad "debug.config 出现在 device/board/ 下——构建系统只读 vendor/，放错会致 ninja 无限循环 manifest still dirty" \
  || ok "debug.config 未落在 device/board/"

# S7-2 config.json 组件 feature 成对（bootstrap 连带依赖）
mark S7-2
FEAT=""
grep -q 'init_feature_begetctl_liteos = true' "$CFG_JSON" || FEAT="$FEAT init_feature_begetctl_liteos(LiteParamService undefined)"
grep -q 'utils_lite_feature_file = true'      "$CFG_JSON" || FEAT="$FEAT utils_lite_feature_file(UtilsFile* undefined)"
if grep -q 'init_lite_use_thirdparty_mbedtls = true' "$CFG_JSON" 2>/dev/null; then
  grep -q 'MBEDTLS_PLATFORM_MS_TIME_ALT' "$BASE/config.gni" 2>/dev/null || FEAT="$FEAT MBEDTLS_PLATFORM_MS_TIME_ALT"
  grep -q 'mbedtls_port.c' "$BASE/BUILD.gn" 2>/dev/null || FEAT="$FEAT mbedtls_port.c"
fi
[ -z "$FEAT" ] && ok "config.json 组件 feature/配套齐备" || bad "缺少:$FEAT"

# ══ 步骤 8  异常现场打印（DFX，条件产物）══════════════════════════════
sec "步骤 8  异常现场打印（DFX）"

# S8-1 步骤 8 产物检查——建了就查；未建且 riscv32 时提醒记判定结论（条件见 kernel_init.md 步骤 8）
mark S8-1
EXC_S="$BASE/src/los_exc_entry.S"; EXC_C="$BASE/src/los_exc_dump.c"
if [ -f "$EXC_S" ] || [ -f "$EXC_C" ]; then
  D8=""
  { [ -f "$EXC_S" ] && [ -f "$EXC_C" ]; } || D8="$D8 两文件须成对"
  if [ -f "$EXC_S" ]; then
    grep -q '\.weak' "$EXC_S" && D8="$D8 入口含 .weak"
    grep -q 'OsCrashDumpC' "$EXC_S" || D8="$D8 入口未调 OsCrashDumpC"
  fi
  if [ -f "$EXC_C" ]; then
    strip_c "$EXC_C" | grep -E '\b(printf|sprintf|snprintf|vsnprintf)[[:space:]]*\(' >/dev/null \
      && D8="$D8 dump 用了 printf 族（异常期不可用）"
    strip_c "$EXC_C" | grep -E 'BoardUartPuts|uart_send_block|SEGGER_RTT_WriteString' >/dev/null \
      || D8="$D8 dump 未见轮询发送"
    case "$AP_FAMILY" in
      cortex-m) D8_REGS="CFSR HFSR DFSR MMFAR BFAR" ;;
      riscv32)  D8_REGS="mcause mtval mepc mstatus" ;;
      *) D8_REGS="" ;;
    esac
    for r in $D8_REGS; do
      grep -qw "$r" "$EXC_C" || D8="$D8 dump 缺 $r"
    done
  fi
  grep -q 'los_exc_entry' "$BASE/BUILD.gn" 2>/dev/null && grep -q 'los_exc_dump' "$BASE/BUILD.gn" 2>/dev/null \
    || D8="$D8 未挂载进 bsp_config sources"
  [ -z "$D8" ] && ok "DFX 齐备（强符号入口 + fault_regs 全覆盖 + 无 printf 族 + 已挂载）" \
    || bad "DFX 缺陷:$D8（步骤 8）"
elif [ "$AP_FAMILY" = "arm9" ]; then
  ok "DFX 不适用（arm9：厂商 boot_handlers 的 bk_trap_* 承担现场 dump——undef/pabt/dabt 打印 LR/PC/MODE）"
elif [ "$AP_FAMILY" = "riscv32" ] && [ -n "$LOG_SOURCE" ]; then
  warn "未见 DFX 产物——步骤 8 的判定结论（创建/跳过原因）应记 notes"
else
  ok "DFX 不适用（cortex-m：SWD/JLink 调试标配，现场经调试器查看；或无日志通道）"
fi

# ══ 跨步骤 ══════════════════════════════════════════════════════════
sec "跨步骤  三处 libc 配置矩阵一致（§5.1）"
mark X-1
if [ "$LIBC" = "musl" ]; then
  if ! grep -q 'libs = \[' "$BASE/BUILD.gn"; then
    bad 'musl 模式 config("public") 必须有 libs（漏 libgcc 报 __aeabi_* undefined）'
  elif ! grep -A2 'libs = \[' "$BASE/BUILD.gn" | grep '"gcc"' >/dev/null; then
    bad 'config("public") libs 缺少 "gcc"（__aeabi_* undefined）'
  elif grep -A8 'config("board_config")' "$SOC_GN" 2>/dev/null | grep '"c"' >/dev/null; then
    bad 'SoC board_config libs 含 "c"（与 musl 报 multiple definition of vfprintf）'
  else
    ok 'config("public") / board_config 与 §5.1 一致'
    # SDK 预编译库必须在 libs（--start-group 内）；写在 ldflags 会落在 start-group 之前，
    # sys_vectors.o 引用的 system_init/system_init_run2sf 解析不到（实测芯片曾踩，一轮编译）
    BC=$(awk '/config\("board_config"\)/{f=1} f{print} f&&/^}/{exit}' "$SOC_GN" 2>/dev/null)
    if sed -n '/ldflags = \[/,/\]/p' <<< "$BC" | grep '\.a"' >/dev/null; then
      bad "SDK 预编译库写在 board_config 的 ldflags 里——移到 libs（start-group 内），否则 system_init 类符号解析不到"
    else
      ok "SDK 预编译库不在 ldflags"
    fi
    grep -A8 'config("board_config")' "$SOC_GN" 2>/dev/null | grep -E '\-l|lib[a-z0-9_]+\.a' >/dev/null \
      && warn "SoC board_config 的 SDK 预编译库建议 rebase_path 全路径（-l 名不在标准搜索路径）"
    grep -q 'hilog_lite_disable_hilog_static = true' "$CFG_JSON" || grep -q '_Noreturn' <<< "$GNI" \
      || warn "musl + featured hilog.cpp 需 hilog_lite_disable_hilog_static=true 或 board_cflags 加 -D_Noreturn="
  fi
elif [ "$LIBC" = "newlib" ]; then
  SOC_LIBS=$(awk '/config\("board_config"\)/{f=1} f{print} f&&/^}/{exit}' "$SOC_GN" 2>/dev/null)
  if ! grep -q -- '--specs=nosys.specs' <<< "$GNI"; then
    bad 'newlib 方案 board_ld_flags 缺 --specs=nosys.specs（不链 libc.a → memset/printf undefined）'
  elif [ "$NEWLIB_VARIANT" = "nano" ] && ! grep -q -- '--specs=nano.specs' <<< "$GNI"; then
    bad 'newlib_variant=nano 但 board_ld_flags 缺 --specs=nano.specs（会链 full newlib）'
  elif ! grep -q '"c"' <<< "$SOC_LIBS" || ! grep -q '"m"' <<< "$SOC_LIBS"; then
    bad 'newlib 方案 SoC board_config libs 应含 "c" 与 "m"（newlib/数学库）'
  else
    ok 'newlib 方案：--specs=nosys.specs + SoC libs c/m 一致'
  fi
  W=$(printf '%s' "$GNI" | grep -oE -- '--wrap=_(malloc|free|calloc|realloc|reallocf|memalign|malloc_usable_size)_r' | sort -u | wc -l)
  [ "$W" -ge 7 ] && ok "newlib --wrap 六连+_reallocf_r 齐备" || bad "newlib 缺 --wrap（仅 $W/7）"
fi

[ "$SEC_HAD" = "0" ] && echo "           （全通过）"

echo
if [ "$FAILS" -gt 0 ]; then
  echo "== 结果：$FAILS 项 ✗ —— 交付前必须清零 =="
  exit 1
fi
echo "== 结果：全部通过 =="
