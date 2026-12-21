#!/usr/bin/env bash
# 一键诊断：烧录+运行+halt+读三件套(CFSR/regs)+内核变量+RTT——合并为单次 powershell 调用，规避 WSL vsock 泄漏。
# 用法：bash .opencode/skills/validate/scripts/diag_combined.sh <固件.bin> <jlink_device> [sleep_ms] [flash_base] [speed]
#   固件:        out/<product>/<product>/OHOS_Image.bin
#   jlink_device: .opencode/cases/<chip>/platforms/<chip>.md，缺失则 question 问用户
#   sleep_ms:    运行后等待毫秒（默认 30000）
#   flash_base:  烧录基址 hex（默认 0x0；非零基址芯片填实际 flash ORIGIN）
#   speed:       JLink SWD 速度 kHz（默认 4000，按芯片调整）
# 输出可直接管道给 diag_parse.py：bash diag_combined.sh ... | tee /mnt/c/Temp/diag.txt
#   python3 .opencode/skills/validate/scripts/diag_parse.py /mnt/c/Temp/diag.txt 0x<g_losTask地址>
set -euo pipefail

# 平台边界：本脚本依赖 WSL 互操作（cmd.exe/powershell.exe/wslpath）。非 WSL 环境
# 在此显式报错，而不是一路执行到"未找到 JLink.exe"误导排查方向
if ! grep -qi microsoft /proc/version 2>/dev/null; then
  echo "错误: diag_combined.sh 仅支持 WSL 环境（依赖 cmd.exe/powershell.exe/wslpath 互操作）。" >&2
  exit 2
fi

FW="${1:?用法: diag_combined.sh <固件.bin> <jlink_device> [sleep_ms] [flash_base]}"
DEV="${2:?缺 jlink_device}"
SLEEP="${3:-30000}"
BASE="${4:-0x0}"
SPEED="${5:-4000}"

# JLink.exe 路径检测（JLink 在 Windows 侧）：优先 Windows PATH，fallback 到标准安装路径
# 兜底赋值必须显式吞掉非零退出（where 找不到 JLink / glob 无匹配时 ls 非零），
# 否则 pipefail + set -e 在此提前退出，下行友好报错永不可达
WHERE="$(cmd.exe /c where JLink.exe 2>/dev/null | head -1 | tr -d '\r')" || WHERE=""
JLINK="$(wslpath "$WHERE" 2>/dev/null)" || JLINK=""
[ -f "$JLINK" ] || JLINK="$(ls -d '/mnt/c/Program Files/SEGGER/JLink_'*/JLink.exe '/mnt/c/Program Files/SEGGER/JLink'/JLink.exe '/mnt/c/Program Files (x86)/SEGGER/JLink_'*/JLink.exe 2>/dev/null | head -1)" || JLINK=""
[ -f "$JLINK" ] || { echo "未找到 JLink.exe，请在 Windows 侧搜索 JLink.exe 实际路径"; exit 1; }
JLINK_WIN=$(wslpath -w "$JLINK")

# 固件复制到 Windows 侧（C:\Temp 可能不存在，先建）。
# Windows 侧临时目录可用 DIAG_WIN_TMP 覆盖（形如 C:/Temp；默认 C:/Temp）
WIN_TMP_BASE="${DIAG_WIN_TMP:-C:/Temp}"
LNX_TMP_BASE="$(wslpath -u "$WIN_TMP_BASE")"
# 临时文件用 mktemp 唯一名：固定路径（diag.jlink/<原固件名>）在并行运行或同名固件时互相覆盖
mkdir -p "$LNX_TMP_BASE"
TMPFW=$(mktemp "$LNX_TMP_BASE/diag-fw.XXXXXXXX.bin")
TMPDIAG=$(mktemp "$LNX_TMP_BASE/diag.XXXXXXXX.jlink")
cp "$FW" "$TMPFW"
FW_WIN="$(wslpath -w "$TMPFW")"

# 从 ELF 符号表提取地址（serial 芯片无 _SEGGER_RTT 符号，留空跳过 RTT 段）
ELF="${FW%.bin}"
RTT_ADDR=$(arm-none-eabi-nm -n "$ELF" 2>/dev/null | grep "_SEGGER_RTT$" | awk '{print $1}') || RTT_ADDR=""
LOSTASK_ADDR=$(arm-none-eabi-nm -n "$ELF" 2>/dev/null | grep "g_losTask$" | awk '{print $1}') || LOSTASK_ADDR=""

# 生成一键诊断脚本（> 首写截断，同一文件内分段追加）
cat > "$TMPDIAG" << EOF
device $DEV
si SWD
speed $SPEED
connect
erase
loadbin $FW_WIN $BASE
r
g
sleep $SLEEP
halt
regs
mem32 0xE000ED28 6
EOF
[ -n "$LOSTASK_ADDR" ] && cat >> "$TMPDIAG" << EOF
mem32 0x${LOSTASK_ADDR} 16
EOF
[ -n "$RTT_ADDR" ] && cat >> "$TMPDIAG" << EOF
mem32 0x${RTT_ADDR} 12
EOF
echo "exit" >> "$TMPDIAG"

# 输出 g_losTask 地址供 diag_parse.py 使用
[ -n "$LOSTASK_ADDR" ] && echo "# g_losTask=0x${LOSTASK_ADDR}（传给 diag_parse.py 第二参数）" >&2

# 单次 interop 调用完成全部操作（从 5-6 次降到 1 次，缓解 vsock 泄漏）
DIAG_WIN=$(wslpath -w "$TMPDIAG")
# 显式捕获失败状态（set -e 下裸命令失败会立即退出、跳过清理）；JLink 失败是常态路径
rc=0
powershell.exe -Command "& '$JLINK_WIN' '$DIAG_WIN'" 2>&1 || rc=$?

# JLink 执行完即清理本次唯一临时文件（stdout 已管道输出，诊断结果不依赖这两个文件）
rm -f "$TMPDIAG" "$TMPFW"
exit $rc
