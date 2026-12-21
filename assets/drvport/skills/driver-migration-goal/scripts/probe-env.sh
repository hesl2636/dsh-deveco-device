#!/usr/bin/env bash
# probe-env.sh —— 迁移环境画像探测（driver-migration-goal 私有脚本）
#
# 目的：把「仓在哪、工具链在哪、板子怎么连、驱动有哪些、用例有哪些」一次探出来，
#       落成 profile。后续所有步骤从 profile 取参数，不在 skill 正文里写死本机路径。
#
# 用法：
#   probe-env.sh                 # 从当前目录向上找 SDK 根，自动探测
#   probe-env.sh --sdk <路径>    # 显式指定 SDK 根（含 SConstruct 的目录）
#   probe-env.sh --out <文件>    # 写入文件（默认 ./drvport-profile.env）
#   probe-env.sh --json          # 输出 JSON 而非 KEY=VALUE
#
# 输出：每行 KEY=VALUE，可 `source` 进 shell；或 --json 输出单个 JSON 对象。
# 探不到的项写 unknown，并在末尾列出「需人工补」清单——这些才是要问客户的。
#
# 退出码：0 探测完成（即使有 unknown）；1 找不到 SDK 根；2 用法错误。

set -uo pipefail

SDK_ROOT=""
OUT="./drvport-profile.env"
JSON=0

while [ $# -gt 0 ]; do
  case $1 in
    --sdk) SDK_ROOT=${2:-}; shift 2 2>/dev/null || shift ;;
    --out) OUT=${2:-}; shift 2 2>/dev/null || shift ;;
    --json) JSON=1; shift ;;
    -h|--help) sed -n '2,20p' "$0"; exit 0 ;;
    *) echo "未知参数：$1" >&2; exit 2 ;;
  esac
done

# ---------- SDK 根定位 ----------
if [ -z "$SDK_ROOT" ]; then
  d=$(pwd)
  while [ "$d" != "/" ]; do
    if [ -f "$d/SConstruct" ]; then SDK_ROOT=$d; break; fi
    d=$(dirname "$d")
  done
fi
if [ -z "$SDK_ROOT" ] || [ ! -f "$SDK_ROOT/SConstruct" ]; then
  cat >&2 <<'EOM'
错误：找不到 SDK 根（含 SConstruct 的目录）。

如果代码还没下载（客户场景），先按 task-card.md「阶段 -1 取代码」做：

  git clone --filter=blob:none <仓库地址> <目标目录>
  cd <目标目录> && git checkout <commit sha>
  git rev-parse HEAD            # 必须等于任务卡里的 sha

取完码再用 --sdk <目标目录> 跑本脚本。
EOM
  exit 1
fi
SDK_ROOT=$(cd "$SDK_ROOT" && pwd)

# ---------- 芯片 / 板卡 ----------
# 芯片：读工程配置 .config 的 CONFIG_PRJ_CHIP（唯一权威口径）。没有 .config 时
# 不从 target/ 目录猜（I-006：多芯片目录并存时取首目录会误选，如 d12x/d21x 并存
# 时误选 d12x）——置 unknown 并在摘要里提示先生成 .config。
CHIP=$(grep -oP '(?<=^CONFIG_PRJ_CHIP=").*(?=")' "$SDK_ROOT/.config" 2>/dev/null | head -1)
CHIP_HINT=""
if [ -z "${CHIP:-}" ]; then
  CHIP=unknown
  CHIP_HINT="无 .config（或其中无 CONFIG_PRJ_CHIP）：先跑 scons --apply-def <defconfig> 生成 .config 再探测，CONFIG_PRJ_CHIP 是唯一权威口径；不从 target/ 目录取首目录猜测（I-006）"
fi

CFG_DIR="$SDK_ROOT/target/configs"
BOARD=unknown
CONFIG_FILE=unknown
if [ -f "$SDK_ROOT/.config" ]; then
  CONFIG_FILE="$SDK_ROOT/.config"
  BOARD=$(grep -oP '(?<=^CONFIG_PRJ_BOARD=").*(?=")' "$CONFIG_FILE" 2>/dev/null | head -1)
fi
if [ -z "${BOARD:-}" ] || [ "$BOARD" = "" ]; then
  # 退化：取最近修改过的目标 OS 配置推断板名
  BOARD=$(ls -t "$CFG_DIR"/*liteos*_defconfig "$CFG_DIR"/*rt-thread*_defconfig 2>/dev/null \
          | head -1 | xargs -r basename | sed -E 's/^[a-z0-9]+_//; s/_(rt-thread|liteos).*$//')
  [ -z "${BOARD:-}" ] && BOARD=unknown
fi

# ---------- 内核 / 兼容层 ----------
KERNEL_CORE_DIR=unknown
[ -d "$SDK_ROOT/kernel/liteos_m" ] && KERNEL_CORE_DIR="$SDK_ROOT/kernel/liteos_m"
COMPAT_DIR=unknown
for c in "$SDK_ROOT/kernel/liteos_m/adapter/rtt2los" \
         "$SDK_ROOT/kernel/liteos_m/adapter/osal"; do
  [ -d "$c" ] && { COMPAT_DIR=$c; break; }
done
COMPAT_LOC=$( [ "$COMPAT_DIR" != unknown ] && cat "$COMPAT_DIR"/*.c 2>/dev/null | wc -l || echo 0 )

# ---------- 驱动 / 用例 ----------
DRV_DIR=unknown
for c in "$SDK_ROOT/bsp/artinchip/drv" "$SDK_ROOT/bsp"/*/drv; do
  [ -d "$c" ] && { DRV_DIR=$c; break; }
done
DRV_COUNT=$( [ "$DRV_DIR" != unknown ] && ls -d "$DRV_DIR"/*/ 2>/dev/null | wc -l || echo 0 )
EX_DIR=unknown
for c in "$SDK_ROOT/bsp/examples" "$SDK_ROOT/bsp"/*/examples; do
  [ -d "$c" ] && { EX_DIR=$c; break; }
done
EX_COUNT=$( [ "$EX_DIR" != unknown ] && ls -d "$EX_DIR"/*/ 2>/dev/null | wc -l || echo 0 )

# ---------- 板级文件 ----------
BOARD_DIR=unknown
if [ "$CHIP" != unknown ] && [ "$BOARD" != unknown ] && [ -d "$SDK_ROOT/target/$CHIP/$BOARD" ]; then
  BOARD_DIR="$SDK_ROOT/target/$CHIP/$BOARD"
fi
PINMUX=unknown
[ "$BOARD_DIR" != unknown ] && [ -f "$BOARD_DIR/pinmux.c" ] && PINMUX="$BOARD_DIR/pinmux.c"

# ---------- 工具链 / 构建 ----------
TC_BIN=unknown
if [ -x "$SDK_ROOT/toolchain/bin/riscv64-unknown-elf-gcc" ]; then
  TC_BIN="$SDK_ROOT/toolchain/bin"
else
  g=$(command -v riscv64-unknown-elf-gcc 2>/dev/null) && TC_BIN=$(dirname "$g")
fi
SCONS=$(command -v scons 2>/dev/null || echo unknown)
PY_VER=$(python3 -V 2>&1 | tr -d '\n' || echo unknown)

# ---------- 物理通道 ----------
SERIAL_PORT=unknown
SERIAL_PORT_CANDIDATES=unknown
SERIAL_PORT_NOTE=""
SERIAL_BAUD=115200
# 优先级：真实 USB 串口 > 宿主枚举的 COM > 主板串口（ttyS 常是假设备，最后才用）
for p in /dev/ttyUSB0 /dev/ttyUSB1 /dev/ttyACM0 /dev/ttyACM1; do
  [ -e "$p" ] && { SERIAL_PORT=$p; SERIAL_PORT_NOTE="直选本机 USB 串口设备 $p"; break; }
done
if [ "$SERIAL_PORT" = unknown ] && command -v powershell.exe >/dev/null 2>&1; then
  # 全枚举（I-005）：Win32_PnPEntity 列全部串口适配器候选并带设备描述，不再
  # head -1 盲选首口；单口直选，多口留 unknown 给人工/serialhub 裁决。
  cand=""; ncand=0
  pnp=$(powershell.exe -NoProfile -Command \
        "Get-CimInstance Win32_PnPEntity | Where-Object { \$_.Name -match 'Prolific|CH340|CP210' } | ForEach-Object { \$_.Name }" \
        2>/dev/null | tr -d '\r' | grep -aE '\(COM[0-9]+\)')
  while IFS= read -r line; do
    [ -n "$line" ] || continue
    port=$(printf '%s' "$line" | grep -oE '\(COM[0-9]+\)' | tr -d '()' | head -1)
    [ -n "$port" ] || continue
    desc=$(printf '%s' "$line" | sed -E 's/[[:space:]]*\(COM[0-9]+\)[[:space:]]*$//')
    ncand=$((ncand+1))
    if [ -z "$cand" ]; then cand="${port} (${desc})"; else cand="${cand}; ${port} (${desc})"; fi
  done <<EOF
$pnp
EOF
  if [ "$ncand" -eq 0 ]; then
    # PnP 枚举无果（非 WSL / 无适配器描述）→ 裸端口名兜底（无描述）
    for port in $(powershell.exe -NoProfile -Command "[System.IO.Ports.SerialPort]::getportnames()" \
                 2>/dev/null | tr -d '\r' | grep -E '^COM[0-9]+$' | sort -V); do
      ncand=$((ncand+1))
      if [ -z "$cand" ]; then cand="$port"; else cand="${cand}; $port"; fi
    done
  fi
  if [ "$ncand" -ge 1 ]; then
    SERIAL_PORT_CANDIDATES=$cand
    if [ "$ncand" -eq 1 ]; then
      SERIAL_PORT=$(printf '%s' "$cand" | grep -oE 'COM[0-9]+' | head -1)
      SERIAL_PORT_NOTE="单口直选：仅枚举到一个串口适配器（$cand）"
    else
      SERIAL_PORT_NOTE="多口并存（$ncand 个候选）：$cand —— 不盲选首口（I-005），SERIAL_PORT 留 unknown，请人工指定或以 serialhub 当前持口为准"
    fi
  fi
fi
# 项目自带 serial 通道（如 serialhub）：它能直接报当前连接的端口
if [ "$SERIAL_PORT" = unknown ]; then
  d="$SDK_ROOT"
  for _ in 1 2 3 4 5 6; do
    d=$(dirname "$d")
    if [ -x "$d/bin/serial" ]; then
      sp=$("$d/bin/serial" status 2>/dev/null | grep -oP '(?<=^com=)\S+' | head -1)
      [ -n "${sp:-}" ] && { SERIAL_PORT=$sp; SERIAL_CHANNEL="$d/bin/serial"; break; }
    fi
  done
fi
# 注意：/dev/ttyS* 在虚拟化环境里常是假设备，不做兜底——探不到就留 unknown 让人填
BURN_TOOL=unknown
for p in "/mnt/c/Program Files/AiBurn/upgcmd.exe" "$SDK_ROOT/tools/upgcmd" ; do
  [ -e "$p" ] && { BURN_TOOL=$p; break; }
done

# ---------- 基准固件 ----------
FW_BASELINE=unknown
# 优先与本板匹配的产物目录，其次任意一个
for p in "$SDK_ROOT"/output/*"$BOARD"*/images/*.img "$SDK_ROOT"/output/*/images/*.img; do
  [ -f "$p" ] && { FW_BASELINE=$p; break; }
done

# ---------- 运行时脱敏（W2）：落盘前剥离用户名/家目录 ----------
# 通用原则：profile.env / external_supplies 不得带具体用户名/家目录；探测到的绝对
# 路径在写盘前一律剥离为环境变量间接（$HOME / $WINUSER_HOME / %USERPROFILE%），并置
# DESENSITIZED=1 留痕；原始探测值仅用于探测，不进盘（示例，可覆盖，非本机唯一口径）。
# 换机/漂移后重跑本脚本即可由环境变量重新解析（重枚举），不写死任何机器号/用户名。
DESENSITIZED=0
desensitize() {
  local v=$1 out=$1
  # /home/<名> → $HOME（剥离家目录；示例，可覆盖，漂移后重枚举）
  out=$(printf '%s' "$out" | sed -E 's#^/home/[A-Za-z0-9._-]+#$HOME#g')
  # /mnt/c/Users/<名> → $WINUSER_HOME（剥离 Windows 用户目录；示例，可覆盖）
  out=$(printf '%s' "$out" | sed -E 's#^/mnt/c/Users/[A-Za-z0-9._-]+#$WINUSER_HOME#g')
  # C:\Users\<名> → %USERPROFILE%（剥离 Windows 盘符家目录；示例，可覆盖）
  out=$(printf '%s' "$out" | sed -E 's#^C:\\Users\\[A-Za-z0-9._-]+#%USERPROFILE%#g')
  printf '%s' "$out"
}

# ---------- 产出 ----------
# 写盘前统一脱敏并留痕：先在父 shell 里算间接值 + 比出是否命中 token（避免命令替换
# 子 shell 丢标志），再写进 profile。
TC_BIN_D=$(desensitize "$TC_BIN"); [ "$TC_BIN_D" != "$TC_BIN" ] && DESENSITIZED=1
SCONS_D=$(desensitize "$SCONS"); [ "$SCONS_D" != "$SCONS" ] && DESENSITIZED=1
BURN_TOOL_D=$(desensitize "$BURN_TOOL"); [ "$BURN_TOOL_D" != "$BURN_TOOL" ] && DESENSITIZED=1
FW_BASELINE_D=$(desensitize "$FW_BASELINE"); [ "$FW_BASELINE_D" != "$FW_BASELINE" ] && DESENSITIZED=1
{
  echo "# drvport profile —— 由 probe-env.sh 生成 $(date '+%F %T')"
  echo "# 重新生成：probe-env.sh --sdk $SDK_ROOT"
  echo "SDK_ROOT=$SDK_ROOT"
  echo "CHIP=$CHIP"
  echo "BOARD=$BOARD"
  echo "CONFIG_FILE=$CONFIG_FILE"
  echo "KERNEL_CORE_DIR=$KERNEL_CORE_DIR"
  echo "COMPAT_DIR=$COMPAT_DIR"
  echo "COMPAT_LINES=$COMPAT_LOC"
  echo "DRV_DIR=$DRV_DIR"
  echo "DRV_COUNT=$DRV_COUNT"
  echo "EXAMPLES_DIR=$EX_DIR"
  echo "EXAMPLES_COUNT=$EX_COUNT"
  echo "BOARD_DIR=$BOARD_DIR"
  echo "PINMUX=$PINMUX"
  echo "TOOLCHAIN_BIN=$TC_BIN_D"
  echo "SCONS=$SCONS_D"
  echo "PYTHON=$PY_VER"
  echo "SERIAL_PORT=$SERIAL_PORT"
  echo "SERIAL_PORT_CANDIDATES=$SERIAL_PORT_CANDIDATES"
  echo "SERIAL_PORT_NOTE=$SERIAL_PORT_NOTE"
  echo "SERIAL_BAUD=$SERIAL_BAUD"
  echo "BURN_TOOL=$BURN_TOOL_D"
  echo "FW_BASELINE=$FW_BASELINE_D"
  echo "DESENSITIZED=$DESENSITIZED"
} > /tmp/_drvport_profile.$$ 2>/dev/null

if [ "$JSON" -eq 1 ]; then
  python3 - "$OUT" /tmp/_drvport_profile.$$ <<'PY'
import json, sys
out, src = sys.argv[1], sys.argv[2]
d = {}
for line in open(src):
    line = line.strip()
    if not line or line.startswith('#') or '=' not in line:
        continue
    k, v = line.split('=', 1)
    d[k] = v
open(out, 'w').write(json.dumps(d, ensure_ascii=False, indent=2) + '\n')
PY
else
  cp /tmp/_drvport_profile.$$ "$OUT"
fi

# ---------- 人读摘要 + 需人工补 ----------
echo "===== 环境画像 ====="
grep -v '^#' "$OUT" 2>/dev/null | sed 's/^/  /' || cat "$OUT"
echo
if [ -n "$SERIAL_PORT_NOTE" ]; then
  echo "串口枚举：$SERIAL_PORT_NOTE"
  echo
fi
echo "===== 需人工补（探不到，必须问客户） ====="
n=0
for kv in "SERIAL_PORT=$SERIAL_PORT" "BURN_TOOL=$BURN_TOOL" "FW_BASELINE=$FW_BASELINE" \
          "TOOLCHAIN_BIN=$TC_BIN" "CONFIG_FILE=$CONFIG_FILE"; do
  k=${kv%%=*}; v=${kv#*=}
  if [ "$v" = unknown ] || [ -z "$v" ]; then echo "  - $k"; n=$((n+1)); fi
done
if [ "$CHIP" = unknown ]; then
  echo "  - CHIP：$CHIP_HINT"
  n=$((n+1))
fi
[ "$n" -eq 0 ] && echo "  （无，全部探测成功）"
echo
echo "profile 已写入：$OUT"
echo "用法：source $OUT  # 之后 \$SDK_ROOT \$SERIAL_PORT 等变量可用"
