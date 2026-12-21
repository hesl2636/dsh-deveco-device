#!/usr/bin/env bash
# boardtest-run.sh — D21x 板上用例批跑（安全顺序、按字节偏移截取回显、噪声过滤）
#
# 用法:
#   boardtest-run.sh [--batch auto|interactive|all] [--port uart3] [日志路径]
#   INTERACTIVE=1 boardtest-run.sh            # 等价 --batch interactive
#
# 设计原则（都是踩出来的）：
#   1) 只跑「不阻塞 console」的用例；`test_uart` 之类的阻塞型单独批次、最后跑、自动发 exit。
#   2) 每条命令先记 live.log 的字节偏移，发完只截取新增部分——不用猜 tail 多少行，
#      也不会把上一条的输出当成这一条的。
#   3) 三类已知噪声统一过滤：SPIENC 未接总线、rtt2los ISR fslock、hub 自己的 >>> 标记。
#   4) 每条命令带超时；某条卡住只跳过它，不拖死整批。
#
# 前置：hub 已在跑（由 d21x-serial-link 或 serialhub.ps1 提供），status.txt 里 open=1。
# 本脚本只读写 hub 的文件（status.txt / live.log / queue/），不依赖 serial 壳。
set -uo pipefail

# 默认落 Public 公共目录（本机实测，可用 UART_HUB_DIR 环境变量覆盖）
HUB_DIR=${UART_HUB_DIR:-/mnt/c/Users/Public/uartlog}
STATUS=$HUB_DIR/status.txt
LIVE=$HUB_DIR/live.log
QUEUE=$HUB_DIR/queue
NOISE=${NOISE:-'spienc_attach_bus|rtt2los: mutex|^\[hub'}
BATCH=${BATCH:-auto}
UART_PORT=${UART_PORT:-uart3}
LOG=

while [ $# -gt 0 ]; do
  case $1 in
    --batch) BATCH=$2; shift 2 ;;
    --port) UART_PORT=$2; shift 2 ;;
    -h|--help) sed -n '2,20p' "$0"; exit 0 ;;
    *) LOG=$1; shift ;;
  esac
done
[ "${INTERACTIVE:-0}" = "1" ] && BATCH=interactive
case $BATCH in auto|interactive|all) ;; *) echo "bad --batch: $BATCH" >&2; exit 2 ;; esac

LOG=${LOG:-docs/refs/boardtest-$(date +%m%d)/run-$(date +%m%d-%H%M).log}
mkdir -p "$(dirname "$LOG")" "$QUEUE"
: > "$LOG"

hub_ok() {
  [ -f "$STATUS" ] || return 1
  [ $(( $(date +%s) - $(stat -c %Y "$STATUS") )) -le 15 ] || return 1
  grep -q 'open=1' "$STATUS" 2>/dev/null
}

offset() { stat -c %s "$LIVE" 2>/dev/null || echo 0; }

# new_since <offset> — 只取 offset 之后的新增字节
new_since() {
  local off=$1
  [ -f "$LIVE" ] || return 0
  [ "$(stat -c %s "$LIVE")" -gt "$off" ] || return 0
  tail -c "+$((off + 1))" "$LIVE" 2>/dev/null | tr -d '\r' | grep -Ev "$NOISE"
}

send_line() {
  local tmp="$QUEUE/.bt$$.tmp"
  printf '%s\n' "$1" > "$tmp"
  mv "$tmp" "$QUEUE/c$(date +%s%N).cmd"
}

run() {                       # run <cmd> [wait_s] [show_lines]
  local cmd=$1 wait=${2:-8} show=${3:-12} off
  if ! hub_ok; then
    echo "##### $cmd  [SKIP: hub 未运行或串口未连上]" >> "$LOG"; return 0
  fi
  off=$(offset)
  echo "##### $cmd" >> "$LOG"
  send_line "$cmd"
  sleep "$wait"
  new_since "$off" | tail -"$show" >> "$LOG"
  echo >> "$LOG"
}

echo "== 串口状态 $(date '+%F %T')" >> "$LOG"
cat "$STATUS" 2>/dev/null | tr '\n' ' ' >> "$LOG"; echo >> "$LOG"

if ! hub_ok; then
  echo "hub 未就绪：先 serial start <COM 口，示例 COM5（本机实测值，以重枚举为准）>（或 serialhub.ps1），再重跑本脚本" >&2
  echo "日志: $LOG"; exit 1
fi

if [ "$BATCH" != "interactive" ]; then
  # ---- A 批：不需要人、不需要对端设备 ----
  run "test_clock"                 6
  run "test_psadc"                 8
  run "test_tsen -m 0 -s 0"       10
  run "test_ce all"               14
  run "test_dma_memcpy 4096"      10
  run "test_alarm 5"              10
  run "test_hrtimer -m oneshot -c 0 -s 2 -u 3 -d" 10
  run "test_wdt -g"                8
  run "test_gpai -c 2 -n 5"       10
  run "mtd_nand id os"             8
  run "mtd_nand read os 0 0"      12
  run "i2c scan i2c3"             10
  run "i2c read16 i2c3 0x5d 0x8140 4" 10
  run "fs write data/bt.txt 2048" 12
  run "fs read data/bt.txt"       10
  run "file_crc32 data/bt.txt"     8
  run "adc probe psadc"            8
  run "disp_prop"                  8
  run "epwm_status"                8
  run "efuse dump 0 16"            8
  run "pm_dump"                    8
fi

if [ "$BATCH" = "interactive" ] || [ "$BATCH" = "all" ]; then
  # ---- B 批：要人、要对端、要线、要卡 ----
  # 前置接线见 references/commands.md §3；缺件的那条会打错误，不影响后一条。
  run "test_gpio -t 200 -i PD.4 -o PD.5" 15 20   # 需 PD.4↔PD.5 短接
  run "test_msc"                  10 20           # 需 FAT32 SD 卡
  run "test_touch gt911"          12 20           # OH 独占，预期 open failed
  run "test_i2c_slave i2c3"       10 20           # 需主机端发数据
  run "test_i2s_loopback"         10 20           # 需回环线/喇叭
  # 阻塞型放最后，跑完发 exit 收尾
  run "test_uart -p $UART_PORT"   12 30
  run "exit"                       6 10
fi

echo "== 收尾状态 $(date '+%F %T')" >> "$LOG"
cat "$STATUS" 2>/dev/null | tr '\n' ' ' >> "$LOG"; echo >> "$LOG"
echo "日志: $LOG"
