#!/usr/bin/env bash
# preflight.sh —— set-goal 的四门预检
#
# 目的：设目标之前，先确认「板子连得上、镜像烧得进、串口收发得通、用例名单拿得到」。
#       任何一门不过就不要设目标——无人值守的循环会整轮空转在环境问题上。
#
# 用法：
#   preflight.sh                                  # 从当前目录上溯找 .drvport/profile.env
#   preflight.sh --profile <路径>                 # 显式指定环境画像
#   preflight.sh --json                           # JSON 输出
#   preflight.sh --image <镜像>                   # 指定基准镜像（覆盖 profile）
#
# 退出码：0 全过（G4 允许 UNKNOWN）；10 有门 FAIL；2 用法错误。
#
# 只读：不烧录、不发命令、不改任何文件（--json 也不落盘）。

set -uo pipefail

PROFILE=""
JSON=0
IMAGE=""
while [ $# -gt 0 ]; do
  case $1 in
    --profile) PROFILE=${2:-}; shift 2 2>/dev/null || shift ;;
    --image)   IMAGE=${2:-};   shift 2 2>/dev/null || shift ;;
    --json)    JSON=1; shift ;;
    -h|--help) sed -n '2,16p' "$0"; exit 0 ;;
    *) echo "未知参数：$1" >&2; exit 2 ;;
  esac
done

# ---------- 载入环境画像 ----------
if [ -z "$PROFILE" ]; then
  d=$(pwd)
  while [ "$d" != "/" ]; do
    [ -f "$d/.drvport/profile.env" ] && { PROFILE="$d/.drvport/profile.env"; break; }
    d=$(dirname "$d")
  done
fi
if [ -n "$PROFILE" ] && [ -f "$PROFILE" ]; then
  # shellcheck disable=SC1090
  . "$PROFILE" 2>/dev/null || true
fi

SERIAL_PORT=${SERIAL_PORT:-unknown}
SERIAL_BAUD=${SERIAL_BAUD:-115200}
SERIAL_CHANNEL=${SERIAL_CHANNEL:-}
BURN_TOOL=${BURN_TOOL:-unknown}
FW_BASELINE=${FW_BASELINE:-unknown}
SDK_ROOT=${SDK_ROOT:-.}
[ -n "$IMAGE" ] && FW_BASELINE="$IMAGE"

R=(); NX=();  # 结果与下一步动作

say() { R+=("$1=$2"); NX+=("$1=$3"); }

# ---------- G1 串口通道 ----------
g1=PASS; g1n=""
if [ -n "$SERIAL_CHANNEL" ] && [ -x "$SERIAL_CHANNEL" ]; then
  out=$("$SERIAL_CHANNEL" status 2>&1 | head -20)
  bytes=$(printf '%s' "$out" | grep -oE 'bytes[=: ]+[0-9]+' | grep -oE '[0-9]+' | head -1)
  if [ -n "$bytes" ] && [ "$bytes" -gt 0 ] 2>/dev/null; then
    g1n="项目包装通道 $SERIAL_CHANNEL 有字节（$bytes）"
  else
    g1=FAIL; g1n="通道在但零字节：起 hub / 查适配器 / 查板子是否上电"
  fi
elif curl -sf -m 3 "http://localhost:8765/api/status" >/dev/null 2>&1 \
  || curl -sf -m 3 "http://localhost:8765/" >/dev/null 2>&1; then
  g1n="串口 hub 在 http://localhost:8765 在线"
elif [ "$SERIAL_PORT" != unknown ] && [ -e "$SERIAL_PORT" ]; then
  if [ -r "$SERIAL_PORT" ] && [ -w "$SERIAL_PORT" ]; then
    g1n="$SERIAL_PORT 可读写（未验证字节流）"
  else
    g1=FAIL; g1n="$SERIAL_PORT 权限不足：加 dialout 组或 udev 规则"
  fi
else
  g1=FAIL; g1n="找不到串口通道：给 SERIAL_PORT / SERIAL_CHANNEL，或先起 hub"
fi
say G1_serial "$g1" "$g1n"

# ---------- G2 烧录链路 ----------
g2=FAIL; g2n=""
if [ "$FW_BASELINE" = unknown ] || [ ! -f "$FW_BASELINE" ]; then
  g2n="基准镜像不存在：$FW_BASELINE —— 先编出一张能烧的镜像"
else
  size=$(wc -c < "$FW_BASELINE" 2>/dev/null | tr -d ' ')
  if [ -z "$size" ] || [ "$size" -lt 1024 ] 2>/dev/null; then
    g2n="基准镜像异常（${size:-0} 字节）"
  elif [ "$BURN_TOOL" = unknown ]; then
    g2n="镜像在但不知道用什么烧：给 BURN_TOOL"
  elif command -v "$BURN_TOOL" >/dev/null 2>&1 || [ -x "$BURN_TOOL" ]; then
    g2=PASS
    g2n="工具 $BURN_TOOL 可用；镜像 $(basename "$FW_BASELINE") $((size/1024)) KB"
    # 能识别镜像三要素就顺带核一遍
    if timeout 30 "$BURN_TOOL" -i "$FW_BASELINE" >/tmp/pf-img.$$ 2>&1; then
      plat=$(grep -oiE '(platform|product|media)[^,;]*' /tmp/pf-img.$$ | head -3 | tr '\n' ' ')
      [ -n "$plat" ] && g2n="$g2n；识别：$plat"
    fi
    rm -f /tmp/pf-img.$$
  else
    g2n="烧录工具不可执行：$BURN_TOOL"
  fi
fi
say G2_flash "$g2" "$g2n"

# ---------- G3 单板在线 ----------
if [ "$g1" = PASS ]; then
  g3=PASS; g3n="通道通且有数据，判定板子在说话；若不确定，复位一次看启动首行"
  case "$g1n" in
    *"未验证字节流"*|*在线*) g3=UNKNOWN; g3n="通道在但没确认板子在说话：复位一次，看串口首行";;
  esac
else
  g3=UNKNOWN; g3n="G1 未过，板子在线与否无法判定"
fi
say G3_board "$g3" "$g3n"

# ---------- G4 用例清单 ----------
g4=UNKNOWN; g4n=""
cnt=0
if [ -d "$SDK_ROOT" ]; then
  cnt=$(find "$SDK_ROOT" -maxdepth 6 -type d -name 'test-*' -path '*/examples/*' \
        -not -path '*/output/*' 2>/dev/null | wc -l | tr -d ' ')
fi
if [ "${cnt:-0}" -gt 0 ] 2>/dev/null; then
  g4=PASS; g4n="用例目录 $cnt 个；固件跑起来后用 help 核对真实命令名，不按目录名猜"
else
  g4n="找不到用例目录：确认用例来源（厂商 examples / 客户提供），拿不到就先跑起固件再 help"
fi
say G4_cases "$g4" "$g4n"

# ---------- 汇总 ----------
OVERALL=PASS
for kv in "${R[@]}"; do
  case "$kv" in G1_*=FAIL|G2_*=FAIL|G3_*=FAIL|G4_*=FAIL) OVERALL=FAIL;; esac
done
# G3 未过也算没准备好：没有板上证据就没法无人值守
case "$OVERALL" in
  PASS) for kv in "${R[@]}"; do case "$kv" in G3_board=UNKNOWN) OVERALL=NOT_READY;; esac; done;;
esac

if [ "$JSON" = 1 ]; then
  printf '{"overall":"%s","profile":"%s","gates":{' "$OVERALL" "${PROFILE:-none}"
  first=1
  for i in "${!R[@]}"; do
    k=${R[$i]%%=*}; v=${R[$i]#*=}; n=${NX[$i]#*=}
    [ $first -eq 0 ] && printf ','
    first=0
    printf '"%s":{"result":"%s","detail":"%s"}' "$k" "$v" "${n//\"/\\\"}"
  done
  printf '}}\n'
else
  echo "四门预检（profile: ${PROFILE:-未找到}）"
  echo
  for i in "${!R[@]}"; do
    printf '%-12s %-9s %s\n' "${R[$i]%%=*}" "${R[$i]#*=}" "${NX[$i]#*=}"
  done
  echo
  echo "总结论：$OVERALL"
  case "$OVERALL" in
    PASS)      echo "→ 可以设目标。四门全过，进入 set-goal 第 1 步写 GOAL.md。" ;;
    NOT_READY) echo "→ 先补 G3：板子没确认在说话，现在设目标会整轮空转。复位一次看串口首行。" ;;
    FAIL)      echo "→ 不许设目标。先修上表里 FAIL 的门，修完重跑本脚本。" ;;
  esac
fi

[ "$OVERALL" = FAIL ] && exit 10
exit 0
