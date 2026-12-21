#!/usr/bin/env bash
# ============================================================================
#  d211-flash-auto.sh (SC-05) -- D211 单板全自动烧录流水线（免按键、免 GUI
#  人工点击），并管理台架配置文件。
#
#  用途: 配置加载/探测 -> 拷镜像 -> UIA 重载镜像(重新解析) -> 串口发 aicupg
#        (免按键进 BROM) -> AiBurn 自动连接 -> UIA 点「开始」-> 盯日志
#        -> 串口周期探测 shell 完成启动验证
#  兜底: 串口不可用或 --no-serial 时提示用户按 K2+K1 进 BROM（唯一人工介入）
#
#  用法:
#    d211-flash-auto.sh <镜像路径> [--com COMn] [--no-serial] [--skip-bootcheck]
#                                  [--brom-wait 60] [--burn-wait 600]
#    d211-flash-auto.sh --check [--no-serial]    只做环境与配置检查，不烧录
#    d211-flash-auto.sh --set KEY=VALUE [...]    校验并写入台架配置（可多次）
#
#  台架配置 ($HOME/.config/d21x-flash/bench.env, KEY=value, bash source
#  格式, 纯 ASCII; 值含空格时本脚本写入单引号包裹，保持 source 安全):
#    AIBURN_DIR   AiBurn 安装目录（WSL 路径，须含 AiBurn.exe）
#    SERIAL_COM   串口号（COMn 形式）
#  配置机制: 启动时加载; 文件不存在/为空/数据错误 -> 自动探测（AiBurn 目录:
#    /mnt/c/Program Files/AiBurn -> /mnt/c/Users/*/AiBurn（排除 Public）——探测顺序
#    为本机实测，可被 bench.env AIBURN_DIR 覆盖;
#    串口: powershell 枚举 PnP 中 Prolific/CH340/CP210x 适配器）-> 探测成功
#    写入配置后继续; 探测不到 -> 打印 MISSING:<key>:<含义> 并以退出码 5
#    停止并升级（用 --set KEY=VALUE 写入后重跑）; 配置已有值但校验无效 ->
#    同样 MISSING 停止（不静默猜测，用 --set 修正）。
#
#  依赖: WSL2; powershell interop 或 wps 包装（见下）; AiBurn GUI 已在 Windows
#        侧运行（勿杀）; 本脚本同目录须有 aiburn-uia.ps1（SC-06）与
#        d211-uart.ps1（SC-07）。
#  interop: 部分 WSL2 会话里直接 exec powershell.exe 报 Invalid argument。脚本
#        自检原生 interop，不可用时自动改用 wps 包装（sudo systemd-run），可用
#        D211_PS_WRAP=<wps 路径> 指定。
#  串口单占: 若本机 serialhub（bin/serial start）正持有 COM 口，烧录前自动停掉，
#        烧完不自动重启（重新 start 由人工决定）。可用 D211_SERIAL_HUB 指定。
#  烧前自处置: 开烧前读串口 hub 状态文件 uartlog/status.txt（目录默认公共目录下
#        uartlog，可被 D211_UARTLOG_DIR 覆盖），open=1 时先停 hub 受控释放串口
#        再继续烧录（I-032）；open=0 直接继续。
#  离线决策: FLASH_DRYRUN=1 时进入决策模式——只打印 [DRYRUN] 决策行，不执行任何
#        真实 Windows 侧动作（不拷公共目录、不改 ini、不重启、不发串口、不烧录、
#        不做长等待）；决策输入（UIA 重载探测、hub 停口）经 D211_PS_WRAP/
#        D211_SERIAL_HUB/PATH 注入桩承接（蓝军 mock 协议）。
#  镜像预检: 烧前用 upgcmd -i 核对 platform/product/media 三要素，platform 非
#        d21x 直接拒绝（--skip-image-check 可跳过）。
#  幂等: 镜像按 sha256 跳过重拷; 配置合并写入; 流水线整流程可重跑。
#  退出码: 0 烧录成功（含启动验证通过或按要求跳过）
#          1 环境/参数错误
#          2 设备未进升级模式（等待连接超时）
#          3 烧录失败
#          4 烧录成功但 shell 未应答
#          5 台架配置缺失或无效（已打印 MISSING:<key>:<含义>）
# ============================================================================
set -euo pipefail

PROG=d211-flash-auto.sh
SC_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CONF_DIR="$HOME/.config/d21x-flash"
CONF_FILE="$CONF_DIR/bench.env"
PUB=/mnt/c/Users/Public          # Windows 侧纯 ASCII 中转目录（标准公共目录）
DRYRUN=0
if [ "${FLASH_DRYRUN:-}" = 1 ]; then DRYRUN=1; fi
# serialhub 状态文件目录（status.txt 所在；默认公共目录下 uartlog，可被 D211_UARTLOG_DIR 覆盖）
UARTLOG_DIR=${D211_UARTLOG_DIR:-$PUB/uartlog}

log() { printf '[%s] %s\n' "$(date '+%H:%M:%S')" "$*"; }
die() { log "ERROR: $1"; exit "${2:-1}"; }
missing() {                       # <KEY> <含义> —— 专用退出码 5
    log "MISSING:$1:$2"
    log "停止并升级：请用户提供 $1 的值，执行 $PROG --set $1=<值> 后重新运行"
    exit 5
}

# ---------- interop 适配（原生 powershell.exe 或 wps 包装） ----------
PS_WRAP=""
if [ -n "${D211_PS_WRAP:-}" ] && [ -x "$D211_PS_WRAP" ]; then
    PS_WRAP=$D211_PS_WRAP        # 显式指定包装（可测性注入位）：优先于原生 interop
elif ! powershell.exe -NoProfile -Command 'exit 0' >/dev/null 2>&1; then
    PS_WRAP=$(command -v wps 2>/dev/null || true)
    [ -n "$PS_WRAP" ] && [ -x "$PS_WRAP" ] || PS_WRAP=""
fi
ps_cmd() {                        # ps_cmd '<powershell 命令>'
    if [ -n "$PS_WRAP" ]; then "$PS_WRAP" -Command "$1"
    else powershell.exe -NoProfile -Command "$1"; fi
}

usage() {
    cat <<'EOF'
用法:
  d211-flash-auto.sh <镜像路径> [--com COMn] [--no-serial] [--skip-bootcheck]
                                [--reload-mode ini|uia] [--skip-reload]
                                [--brom-wait 60] [--burn-wait 600]
  d211-flash-auto.sh --check [--no-serial]    只做环境与配置检查，不烧录
  d211-flash-auto.sh --set KEY=VALUE [...]    校验并写入台架配置（可多次）
配置键: AIBURN_DIR（AiBurn 目录，须含 AiBurn.exe）/ SERIAL_COM（COMn）
  --reload-mode  换镜像的方式，默认 ini（改 AiBurn.ini 的 image_path → 重启 AiBurn → 自动加载）
                 ini = 不依赖界面历史列表，任何镜像名都能用（推荐）
                 uia = 在界面历史列表里双击同名条目（仅当该镜像已被 AiBurn 烧过）
  --skip-reload  镜像已由人工/cua 在 AiBurn 里加载好了，跳过换镜像与 Parse 日志校验
配置文件: $HOME/.config/d21x-flash/bench.env（缺失/为空/数据错误时自动探测生成）
退出码: 0 成功 / 1 环境 / 2 未进升级模式 / 3 烧录失败
        / 4 shell 未应答 / 5 配置缺失或无效（MISSING:<key>）
EOF
}

# ---------- 参数 ----------
IMG_SRC="" COM_OVERRIDE="" NO_SERIAL=0 SKIP_BOOTCHECK=0 SKIP_IMAGE_CHECK=0 SKIP_RELOAD=0
RELOAD_MODE=ini
BROM_WAIT=60 BURN_WAIT=600
MODE=burn; SET_ARGS=()
while [ $# -gt 0 ]; do
    case "$1" in
        --check)        [ "$MODE" = burn ] || die "参数冲突: --check 与 --set 互斥"
                        MODE=check; shift ;;
        --set)          [ "$MODE" = burn ] || die "参数冲突: --set 与 --check 互斥"
                        [ $# -ge 2 ] || die "--set 需要 KEY=VALUE 参数"
                        MODE=set; SET_ARGS+=("$2"); shift 2 ;;
        --com)          [ $# -ge 2 ] || die "--com 需要 COMn 参数"
                        COM_OVERRIDE=$2; shift 2 ;;
        --no-serial)    NO_SERIAL=1; shift ;;
        --skip-bootcheck) SKIP_BOOTCHECK=1; shift ;;
        --skip-image-check) SKIP_IMAGE_CHECK=1; shift ;;
        --skip-reload)  SKIP_RELOAD=1; shift ;;
        --reload-mode)  [ $# -ge 2 ] || die "--reload-mode 需要 ini 或 uia"
                        case "$2" in ini|uia) RELOAD_MODE=$2 ;; *) die "--reload-mode 只接受 ini 或 uia" ;; esac
                        shift 2 ;;
        --brom-wait)    [ $# -ge 2 ] || die "--brom-wait 需要秒数"
                        BROM_WAIT=$2; shift 2 ;;
        --burn-wait)    [ $# -ge 2 ] || die "--burn-wait 需要秒数"
                        BURN_WAIT=$2; shift 2 ;;
        -h|--help)      usage; exit 0 ;;
        -*)             die "未知选项: $1" ;;
        *)              if [ -n "$IMG_SRC" ]; then die "镜像参数只能给一个"; fi
                        IMG_SRC=$1; shift ;;
    esac
done
case "$BROM_WAIT$BURN_WAIT" in *[!0-9]*|'') die "--brom-wait/--burn-wait 须为正整数";; esac
[ "$BROM_WAIT" -ge 1 ] && [ "$BURN_WAIT" -ge 1 ] || die "--brom-wait/--burn-wait 须为正整数"
if [ "$MODE" = check ] && [ -n "$IMG_SRC" ]; then die "参数冲突: --check 不接镜像路径"; fi

# ---------- 台架配置 ----------
declare -A CONF
AIBURN_DIR="" SERIAL_COM=""

load_conf() {
    [ -f "$CONF_FILE" ] || return 0
    local line key val
    while IFS= read -r line || [ -n "$line" ]; do
        line=${line%$'\r'}
        case "$line" in
            AIBURN_DIR=*|SERIAL_COM=*)
                key=${line%%=*}; val=${line#*=}
                case "$val" in
                    "'"*"'") val=${val#\'}; val=${val%\'} ;;
                esac
                CONF[$key]=$val
                ;;
        esac
    done < "$CONF_FILE"
}

save_conf_key() {                  # <KEY> <VALUE> —— 合并写入（保留注释与其他键）
    local key=$1 val=$2 line found=0 tmp="$CONF_FILE.tmp"
    case "$val" in *\'*) die "配置值含单引号，拒绝写入: $val" ;; esac
    printf '%s' "$val" | LC_ALL=C grep -qE '^[ -~]+$' \
        || die "配置值须为可打印 ASCII（无换行）: $val"
    mkdir -p "$CONF_DIR" || die "无法创建配置目录: $CONF_DIR"
    : > "$tmp"
    if [ -f "$CONF_FILE" ]; then
        while IFS= read -r line || [ -n "$line" ]; do
            line=${line%$'\r'}
            case "$line" in
                "$key="*)  printf "%s='%s'\n" "$key" "$val" >> "$tmp"; found=1 ;;
                '#'*|AIBURN_DIR=*|SERIAL_COM=*) printf '%s\n' "$line" >> "$tmp" ;;
            esac
        done < "$CONF_FILE"
    fi
    if [ "$found" -eq 0 ]; then printf "%s='%s'\n" "$key" "$val" >> "$tmp"; fi
    mv -f "$tmp" "$CONF_FILE"
}

resolve_aiburn_dir() {
    local v=${CONF[AIBURN_DIR]:-}
    if [ -n "$v" ]; then
        [ -f "$v/AiBurn.exe" ] || missing AIBURN_DIR "配置值无效（目录不含 AiBurn.exe）: $v"
        AIBURN_DIR=$v
        log "配置  AIBURN_DIR=$v"
        return 0
    fi
    log "bench.env 缺 AIBURN_DIR，自动探测（/mnt/c/Program Files/AiBurn -> /mnt/c/Users/*/AiBurn，排除 Public；本机实测探测顺序，可覆盖）"
    local d="" f
    if [ -f "/mnt/c/Program Files/AiBurn/AiBurn.exe" ]; then
        d="/mnt/c/Program Files/AiBurn"
    else
        # 用户目录探测（本机实测布局，可覆盖）：跳过 Public 公共目录
        for f in /mnt/c/Users/*/AiBurn/AiBurn.exe; do
            [ -f "$f" ] || continue
            case "$f" in /mnt/c/Users/Public/*) continue ;; esac  # 跳过 Public 公共目录
            d=$(dirname "$f"); break
        done
    fi
    if [ -n "$d" ]; then
        AIBURN_DIR=$d
        save_conf_key AIBURN_DIR "$d"
        log "探测  AIBURN_DIR=$d（已写入 $CONF_FILE）"
    else
        missing AIBURN_DIR "AiBurn 安装目录（WSL 路径，须含 AiBurn.exe）"
    fi
}

resolve_serial_com() {
    if [ -n "$COM_OVERRIDE" ]; then
        printf '%s' "$COM_OVERRIDE" | grep -qE '^COM[0-9]+$' \
            || die "--com 无效（须为 COMn 形式）: $COM_OVERRIDE"
        SERIAL_COM=$COM_OVERRIDE
        log "参数  SERIAL_COM=$SERIAL_COM（--com 覆盖本次运行，不写入配置）"
        return 0
    fi
    local v=${CONF[SERIAL_COM]:-}
    if [ -n "$v" ]; then
        printf '%s' "$v" | grep -qE '^COM[0-9]+$' \
            || missing SERIAL_COM "配置值无效（须为 COMn 形式）: $v"
        SERIAL_COM=$v
        log "配置  SERIAL_COM=$v"
        return 0
    fi
    log "bench.env 缺 SERIAL_COM，自动探测（powershell 枚举 PnP 中 Prolific/CH340/CP210x 适配器）"
    local d
    d=$(ps_cmd \
        'Get-CimInstance Win32_PnPEntity | Where-Object { $_.Name -match "Prolific|CH340|CP210" } | ForEach-Object { if ($_.Name -match "\((COM[0-9]+)\)") { $Matches[1] } } | Select-Object -First 1' \
        2>/dev/null | tr -d '\r' | grep -E '^COM[0-9]+$' | head -1 || true)
    if [ -n "$d" ]; then
        SERIAL_COM=$d
        save_conf_key SERIAL_COM "$d"
        log "探测  SERIAL_COM=$d（已写入 $CONF_FILE）"
    else
        missing SERIAL_COM "串口号（COMn；串口适配器 Prolific/CH340/CP210x 之一）"
    fi
}

# ---------- 环境检查 ----------
basic_env_check() {
    if [ "$DRYRUN" -eq 1 ]; then
        log "[DRYRUN] 决策模式：跳过 /mnt/c 与 powershell interop 存在性检查（不依赖真实 Windows 侧）"
        return 0
    fi
    if ! command -v powershell.exe >/dev/null 2>&1 && [ -z "$PS_WRAP" ]; then
        die "需要 WSL2；既无 powershell.exe interop 也找不到 wps 包装（D211_PS_WRAP 可指定）"
    fi
    [ -d /mnt/c ] || die "没有 /mnt/c：不在 WSL 环境"
    [ -d "$PUB" ]  || die "公共目录不存在: $PUB"
}

aiburn_running_check() {
    if [ "$DRYRUN" -eq 1 ]; then
        ps_cmd "Get-Process AiBurn -ErrorAction Stop | Out-Null" >/dev/null 2>&1 \
            || log "[DRYRUN] 决策模式：AiBurn 进程检查未过（真实模式会在此停止并给出拉起指引）"
        return 0
    fi
    ps_cmd "Get-Process AiBurn -ErrorAction Stop | Out-Null" >/dev/null 2>&1 \
        || die "AiBurn 未运行。两种拉起方式：① 用户在 Windows 侧双击；② 代理用 cua：cua launch_app '{\"path\":\"C:\\\\Program Files\\\\AiBurn\\\\AiBurn.exe\"}'（后台启动不抢焦点，见 SKILL.md「AiBurn 没运行时」）"
}

# AiBurn 日志目录：先找安装目录/log，再找 VirtualStore/用户目录的回落位
# （回落地均为本机实测值，AIBURN_DIR/log 口径优先，可覆盖）
resolve_aiburn_log_dir() {
    local d f
    for d in "$AIBURN_DIR/log" /mnt/c/Users/*/AppData/Local/VirtualStore/Program\ Files/AiBurn/log \
             /mnt/c/Users/*/AiBurn/log /mnt/c/Users/*/log; do  # 本机实测回落路径（可覆盖）
        [ -d "$d" ] || continue
        f=$(ls -t "$d"/AiBurn_log_*.log 2>/dev/null | head -1 || true)
        if [ -n "$f" ]; then LOG_DIR=$d; return 0; fi
    done
    die "找不到 AiBurn 日志：试过 $AIBURN_DIR/log、VirtualStore 下的 log、/mnt/c/Users/*/AiBurn/log、/mnt/c/Users/*/log（均为本机实测回落路径）"
}

helpers_present_check() {
    local f
    for f in aiburn-uia.ps1 d211-uart.ps1 restart_aiburn.ps1; do
        [ -f "$SC_DIR/$f" ] || die "脚本资产缺失: $SC_DIR/$f（应与 $PROG 同目录）"
    done
}

# ---------- 串口单占互斥（烧前自处置 I-032） ----------
# 本机 serialhub（bin/serial start）常驻占用 COM 口，烧录发 aicupg 需独占：
# 开烧前读状态文件 status.txt，open=1 时先停 hub（受控释放）再继续。
# hub CLI 解析顺序（R9，蓝军 R8 ④ 处置——原默认路径缺失时静默跳过导致 aicupg 打不开口）：
#   1. D211_SERIAL_HUB（可测性注入位；设了但不可执行时打点并降级探测）
#   2. 同安装树兄弟技能 d21x-serial/scripts/serial（相对探测，无绝对路径；serial CLI 一律环境变量注入，不写死本机绝对路径）
#   两处皆不可得且 status open=1 时响亮报错（继续烧必然 aicupg open 失败，提前给处置）。
stop_serial_hub() {
    local hub=${D211_SERIAL_HUB:-}
    if [ ! -x "$hub" ]; then
        local probe
        for probe in "$SC_DIR/../../d21x-serial/scripts/serial"; do
            if [ -x "$probe" ]; then hub="$probe"; break; fi
        done
        if [ -n "$hub" ] && [ -x "$hub" ]; then log "hub CLI 自动探测命中：$hub"; fi
    fi
    grep -q 'open=1' "$UARTLOG_DIR/status.txt" 2>/dev/null || return 0
    if [ ! -x "$hub" ]; then
        log "ERROR: serialhub 状态显示正占用串口（$UARTLOG_DIR/status.txt open=1），但 serial CLI 不可得（D211_SERIAL_HUB 未设/无效；$SC_DIR/../../d21x-serial/scripts/serial 不存在或不可执行）"
        log "ERROR: 继续烧录 aicupg 将打不开 COM 口（R8 实测 EXIT=2 形态）——设 D211_SERIAL_HUB=<serial CLI 路径> 或安装 d21x-serial 技能后重试；若 hub 进程已死为状态文件残留，可人工核对 COM 口占用后继续"
        return 0
    fi
    log "serialhub 正占用串口（$UARTLOG_DIR/status.txt open=1），先停掉腾给烧录（烧完不会自动重启）"
    "$hub" stop >/dev/null 2>&1 || log "  停止 serialhub 失败，串口可能仍被占用"
    if [ "$DRYRUN" -eq 0 ]; then sleep 1; fi
}

# ---------- 镜像三要素预检 ----------
check_image_head() {
    local wsl_dir upg win_dir out
    wsl_dir="${AIBURN_DIR#/mnt/c}"
    win_dir="C:$wsl_dir"
    upg="$win_dir/upgcmd.exe"
    [ -f "${AIBURN_DIR}/upgcmd.exe" ] || { log "跳过镜像预检：$AIBURN_DIR 下没有 upgcmd.exe"; return 0; }
    log "镜像预检（upgcmd -i 核对 platform/product/media）"
    if [ -n "$PS_WRAP" ]; then
        out=$("$PS_WRAP" -Exe "$upg" -i "C:/Users/Public/$IMG_NAME" 2>&1 || true)
    else
        out=$(powershell.exe -NoProfile -Command "& '$upg' -i 'C:/Users/Public/$IMG_NAME'" 2>&1 || true)
    fi
    printf '%s\n' "$out" | grep -aE "platform|product|media type|media id" | sed 's/^/  /'
    printf '%s\n' "$out" | grep -aqE 'platform[[:space:]]*:[[:space:]]*d21' || die "镜像 platform 不是 d21 系列，拒绝烧录（--skip-image-check 可跳过）"
}

# ---------- 子命令 ----------
do_check() {
    basic_env_check
    helpers_present_check
    resolve_aiburn_dir
    if [ "$NO_SERIAL" -eq 0 ]; then resolve_serial_com; fi
    aiburn_running_check
    resolve_aiburn_log_dir
    local logf
    logf=$(ls -t "$LOG_DIR"/AiBurn_log_*.log 2>/dev/null | head -1 || true)
    [ -n "$logf" ] || die "找不到 AiBurn 日志: $LOG_DIR/AiBurn_log_*.log"
    log "CHECK OK  AIBURN_DIR=$AIBURN_DIR  SERIAL_COM=${SERIAL_COM:-未启用（--no-serial）}"
    log "CHECK OK  配置=$CONF_FILE  日志=$logf"
    exit 0
}

do_set() {                         # KEY=VALUE ...
    local kv key val
    for kv in "$@"; do
        key=${kv%%=*}; val=${kv#*=}
        [ "$key" != "$kv" ] || die "--set 需要 KEY=VALUE 形式: $kv"
        case "$key" in
            AIBURN_DIR)
                [ -f "$val/AiBurn.exe" ] || die "--set AIBURN_DIR 无效（目录不含 AiBurn.exe）: $val"
                save_conf_key AIBURN_DIR "$val" ;;
            SERIAL_COM)
                printf '%s' "$val" | grep -qE '^COM[0-9]+$' \
                    || die "--set SERIAL_COM 无效（须为 COMn 形式）: $val"
                save_conf_key SERIAL_COM "$val" ;;
            *) die "未知配置键: $key（可用: AIBURN_DIR SERIAL_COM）" ;;
        esac
        log "已保存 $key 到 $CONF_FILE"
    done
    exit 0
}

load_conf
case "$MODE" in
    check) do_check ;;
    set)   [ ${#SET_ARGS[@]} -gt 0 ] || die "--set 需要 KEY=VALUE 参数"; do_set "${SET_ARGS[@]}" ;;
esac

# ---------- 以下为全自动烧录流水线（逻辑已实弹验证） ----------
[ -n "$IMG_SRC" ] || { usage; die "缺少镜像路径参数"; }
[ -f "$IMG_SRC" ] || die "镜像不存在: $IMG_SRC"

basic_env_check
helpers_present_check
resolve_aiburn_dir
if [ "$NO_SERIAL" -eq 0 ]; then resolve_serial_com; fi
aiburn_running_check

LOG_DIR=$AIBURN_DIR/log
resolve_aiburn_log_dir
LOG=$(ls -t "$LOG_DIR"/AiBurn_log_*.log 2>/dev/null | head -1 || true)
[ -n "$LOG" ] || die "找不到 AiBurn 日志: $LOG_DIR/AiBurn_log_*.log"

IMG_NAME=$(basename "$IMG_SRC")
IMG_BASE=$(printf '%s' "$IMG_NAME" | sed -E 's/_v[0-9.]+\.img$//')   # 如 d21x_d211db_v3_nand_page_2k_block_128k
case "$IMG_NAME" in *[!A-Za-z0-9._-]*) die "镜像名含特殊字符: $IMG_NAME";; esac
log "镜像  : $IMG_NAME"
log "日志  : $LOG"

# 脚本就位（Windows 侧）
for f in aiburn-uia.ps1 d211-uart.ps1 restart_aiburn.ps1; do
    if [ "$DRYRUN" -eq 1 ]; then
        log "[DRYRUN] 脚本就位决策: cp $f -> $PUB/（未执行）"
    else
        cp -f "$SC_DIR/$f" "$PUB/" 2>/dev/null || true
    fi
done
ps_run() {                        # ps_run <win 侧脚本名> [参数...]
    if [ -n "$PS_WRAP" ]; then "$PS_WRAP" -File "C:\\Users\\Public\\$1" "${@:2}"
    else powershell.exe -NoProfile -ExecutionPolicy Bypass -File "C:\\Users\\Public\\$1" "${@:2}"; fi
}

# 记住起始行号，后续只看新增日志
BASE_LINE=$(wc -l < "$LOG" | tr -d ' ')

# ---------- 1. 镜像拷贝（同名覆盖，幂等） ----------
if [ "$DRYRUN" -eq 1 ]; then
    log "[DRYRUN] 镜像拷贝决策: $IMG_SRC -> $PUB/$IMG_NAME（sha256 一致则跳过；未执行）"
elif [ -f "$PUB/$IMG_NAME" ] && [ "$(sha256sum "$PUB/$IMG_NAME" | awk '{print $1}')" = "$(sha256sum "$IMG_SRC" | awk '{print $1}')" ]; then
    log "镜像已是最新，跳过拷贝"
else
    cp -f "$IMG_SRC" "$PUB/$IMG_NAME"
    log "镜像已拷贝: $PUB/$IMG_NAME"
fi
if [ "$SKIP_IMAGE_CHECK" -eq 0 ]; then
    if [ "$DRYRUN" -eq 1 ]; then
        log "[DRYRUN] 镜像预检决策: upgcmd -i 核对 platform/product/media 三要素（未执行）"
    else
        check_image_head
    fi
fi

# ---------- 2. 换镜像 ----------
# ini 模式：改 AiBurn.ini 的 image_path → 重启 AiBurn → 启动即加载，不依赖界面历史列表。
# uia 模式：在界面历史列表里双击同名条目（只有烧过的镜像才在列表里）；RELOAD FAIL
# （历史列表无条目，冷启动 I-010）时不再 die，自动转 ini 直载兜底。
find_ini() {
    if [ -n "${AIBURN_DIR:-}" ] && [ -f "$AIBURN_DIR/AiBurn.ini" ]; then
        printf '%s' "$AIBURN_DIR/AiBurn.ini"
        return 0
    fi
    # ini 回落探测（本机实测布局，VirtualStore 优先，可覆盖）
    for d in /mnt/c/Users/*/AppData/Local/VirtualStore/Program\ Files/AiBurn \
             /mnt/c/ProgramData/AiBurn /mnt/c/Program\ Files/AiBurn; do
        [ -f "$d/AiBurn.ini" ] && { printf '%s' "$d/AiBurn.ini"; return 0; }
    done
    return 1
}

ini_direct_load() {                # [UIA 重载失败原始输出（不回显，含兜底提示文案）]
    local ini
    if [ -n "${1:-}" ]; then
        case "$1" in
            *RELOAD\ FAIL*) log "UIA 重载失败：RELOAD FAIL（历史列表无 $IMG_BASE 条目——冷启动，AiBurn 未烧过该镜像名）" ;;
            *)              log "UIA 重载未确认 RELOAD OK（原始输出不回显，避免兜底提示文案刷屏）" ;;
        esac
        log "自动转 ini 直载兜底（I-010）"
    else
        log "转 ini 直载（默认换镜像方式）"
    fi
    if [ "$DRYRUN" -eq 1 ]; then
        log "[DRYRUN] ini 直载（未执行）：备份 AiBurn.ini 为 .bak，sed image_path=C:/Users/Public/$IMG_NAME，restart_aiburn.ps1 重启后按 --skip-reload 语义继续"
        return 0
    fi
    ini=$(find_ini) || die "找不到 AiBurn.ini，ini 直载不可用（改用 --reload-mode uia 或 --skip-reload + cua 预加载）" 1
    [ -f "$ini.bak" ] || cp -f "$ini" "$ini.bak"
    log "  改动: $ini 的 image_path -> C:/Users/Public/$IMG_NAME"
    sed -i "s#^image_path=.*#image_path=C:/Users/Public/$IMG_NAME#" "$ini"
    log "  备份: $ini.bak"
    out=$(ps_run restart_aiburn.ps1 2>&1 | tr -d '\r') || true
    log "  重启 AiBurn: $(printf '%s' "$out" | tr '\n' ' ' | head -c 200)"
    # 重启后 AiBurn 启动即解析 ini 新镜像；日志文件会换新的
    resolve_aiburn_log_dir
    LOG=$(ls -t "$LOG_DIR"/AiBurn_log_*.log 2>/dev/null | head -1 || true)
    [ -n "$LOG" ] || die "重启后找不到 AiBurn 日志: $LOG_DIR/AiBurn_log_*.log"
    BASE_LINE=0
}

if [ "$SKIP_RELOAD" -eq 1 ]; then
    log "跳过换镜像（--skip-reload：镜像须已在 AiBurn 里加载并解析完）"
    ini=$(find_ini 2>/dev/null || true)
    cur_path=$(sed -n 's#^image_path=##p' "$ini" 2>/dev/null | tr -d '\r' || true)
    if [ -n "$ini" ] && [ "$cur_path" != "C:/Users/Public/$IMG_NAME" ]; then
        case "$DRYRUN" in
            1) log "[DRYRUN] --skip-reload ini 校正决策：$ini image_path=$cur_path -> C:/Users/Public/$IMG_NAME（未执行）" ;;
            *) log "告警：--skip-reload 下 $ini image_path=$cur_path 与 C:/Users/Public/$IMG_NAME 不一致，sed 校正为一致" && sed -i "s#^image_path=.*#image_path=C:/Users/Public/$IMG_NAME#" "$ini" ;;
        esac
    fi
elif [ "$RELOAD_MODE" = ini ]; then
    ini_direct_load
else
    out=$(ps_run aiburn-uia.ps1 -Action reload -Name "C:\Users\Public\$IMG_NAME" 2>&1 | tr -d '\r') || true
    case "$out" in
        *RELOAD\ OK*) log "UIA 重载: $out" ;;
        *) ini_direct_load "$out" ;;
    esac
fi

# 等日志出现本次 Parse 确认
PARSE_OK=""
[ "$SKIP_RELOAD" -eq 1 ] && PARSE_OK=1
if [ "$DRYRUN" -eq 1 ]; then
    PARSE_OK=1
    log "[DRYRUN] 跳过 Parse 日志确认等待（决策模式）"
fi
for _ in $(seq 1 10); do
    [ -n "$PARSE_OK" ] && break
    CUR=$(wc -l < "$LOG" | tr -d ' ')
    if [ "$CUR" -gt "$BASE_LINE" ]; then
        if sed -n "$((BASE_LINE+1)),${CUR}p" "$LOG" | tr -d '\r' | grep -aq "Parse the image header from .*${IMG_NAME}"; then
            sed -n "$((BASE_LINE+1)),${CUR}p" "$LOG" | tr -d '\r' \
                | grep -aE "Parse the image header|Board type|Meta count" | sed 's/^/  /'
            PARSE_OK=1; break
        fi
    fi
    sleep 1
done
[ -n "$PARSE_OK" ] || die "AiBurn 未重新解析镜像（看日志确认）"
BASE_LINE=$(wc -l < "$LOG" | tr -d ' ')

# ---------- 3. 让板子进升级模式 ----------
if [ "$NO_SERIAL" -eq 0 ]; then
    stop_serial_hub
    log "串口 $SERIAL_COM 发送 aicupg（板子自动重启进 BROM 升级模式，免按键）"
    if [ "$DRYRUN" -eq 1 ]; then
        log "[DRYRUN] 串口发送决策: d211-uart.ps1 -Action send -Com $SERIAL_COM -Cmd aicupg（未执行）"
    else
        out=$(ps_run d211-uart.ps1 -Action send -Com "$SERIAL_COM" -Cmd "aicupg" -WaitSec 3 -Out 'C:\Users\Public\uart_tx.log' 2>&1 | tr -d '\r') || true
        log "串口输出: $(printf '%s' "$out" | tr '\n' ' ' | head -c 200)"
        case "$out" in
            *TX\ FAIL*|*OPEN\ FAIL*|*IO\ ERROR*) log "串口发送失败，转入人工兜底"; NO_SERIAL=1 ;;
            *) log "已发送 aicupg，等待设备出现在 USB" ;;
        esac
    fi
fi
if [ "$NO_SERIAL" -eq 1 ]; then
    log "=============================================================="
    log "请人工进 BROM：按住 K2(U-Boot 键) -> 按一下 K1(RESET) -> 松开 K2"
    log "=============================================================="
fi

# ---------- 决策模式收尾（FLASH_DRYRUN=1） ----------
if [ "$DRYRUN" -eq 1 ]; then
    log "[DRYRUN] 决策模式收尾：后续阶段（连接等待/点开始/盯烧录/启动验证）只列决策不执行"
    log "[DRYRUN] 连接等待 ${BROM_WAIT}s → UIA 点开始 → 盯烧录 ${BURN_WAIT}s 至 Burn online successfully! → 串口探测 aic /> shell"
    log "[DRYRUN] 决策模式结束：exit 0（未执行任何真实烧录动作）"
    exit 0
fi

# ---------- 4. 等 AiBurn 自动连接设备 ----------
log "等待设备进升级模式并连接（最长 ${BROM_WAIT}s）"
CONN_OK=""
for _ in $(seq 1 $((BROM_WAIT/3))); do
    CUR=$(wc -l < "$LOG" | tr -d ' ')
    if [ "$CUR" -gt "$BASE_LINE" ]; then
        NEW=$(sed -n "$((BASE_LINE+1)),${CUR}p" "$LOG" | tr -d '\r')
        if printf '%s\n' "$NEW" | grep -aq "Try to connect the ArtInChip device"; then
            printf '%s\n' "$NEW" | grep -aE "device available|Try to connect|Boot stage" | sed 's/^/  /'
            CONN_OK=1; break
        fi
        if printf '%s\n' "$NEW" | grep -aq "There are \"1\" device available"; then
            printf '%s\n' "$NEW" | grep -aE "device available" | sed 's/^/  /'
            CONN_OK=1; break
        fi
    fi
    sleep 3
done
[ -n "$CONN_OK" ] || { log "未等到设备（若用串口方式，检查板子是否正常运行/串口是否接对）"; exit 2; }
BASE_LINE=$(wc -l < "$LOG" | tr -d ' ')

# ---------- 5. UIA 点开始（设备刚连接，按钮可能延迟使能，重试） ----------
log "UIA 点击「开始」"
STARTED=""
for i in $(seq 1 15); do
    out=$(ps_run aiburn-uia.ps1 -Action start 2>&1 | tr -d '\r') || true
    CUR=$(wc -l < "$LOG" | tr -d ' ')
    if [ "$CUR" -gt "$BASE_LINE" ]; then
        if sed -n "$((BASE_LINE+1)),${CUR}p" "$LOG" | tr -d '\r' | grep -aq "Start burn online"; then
            log "烧录已启动（第 $i 次尝试）"; STARTED=1; break
        fi
    fi
    case "$out" in *START\ OK*) ;; *START\ DISABLED*) log "  按钮未使能，等待重试";; *) log "  $out";; esac
    sleep 2
done
[ -n "$STARTED" ] || die "「开始」点击未生效（看 AiBurn 窗口设备状态；必要时 K1 复位后重跑）" 3
BASE_LINE=$(wc -l < "$LOG" | tr -d ' ')

# ---------- 6. 盯烧录日志 ----------
log "盯烧录进度（最长 ${BURN_WAIT}s）"
BURN_MARK="Burn Image file"
OK=""
LAST_N=""
for _ in $(seq 1 $((BURN_WAIT/3))); do
    sleep 3
    CUR=$(wc -l < "$LOG" | tr -d ' ')
    [ "$CUR" -le "$BASE_LINE" ] && continue
    BODY=$(sed -n "$((BASE_LINE+1)),${CUR}p" "$LOG" | tr -d '\r')
    if printf '%s\n' "$BODY" | grep -aq "Burn online successfully!"; then OK=1; break; fi
    if printf '%s\n' "$BODY" | grep -aq "Reboot the device"; then OK=1; break; fi
    line_no=$(printf '%s\n' "$BODY" | grep -n "$BURN_MARK" | head -1 | cut -d: -f1 || true)
    if [ -n "$line_no" ]; then
        fails=$(printf '%s\n' "$BODY" | sed -n "${line_no},\$p" | grep -aiE "fail" || true)
        if [ -n "$fails" ]; then
            log "烧录失败:"; printf '%s\n' "$fails" | head -5 | sed 's/^/  /'; exit 3
        fi
    fi
    n=$(printf '%s\n' "$BODY" | grep -acE "Meta [0-9]+ image" || true)
    if [ "$n" != "$LAST_N" ]; then log "进度: Meta ${n}/9 段已下发"; LAST_N=$n; fi
done
if [ -z "$OK" ]; then log "${BURN_WAIT}s 内未见成功标记，日志尾部:"; tail -12 "$LOG" | tr -d '\r' | sed 's/^/  /'; exit 3; fi
log ">>> 烧录成功！"
sed -n "$((BASE_LINE+1)),\$p" "$LOG" | tr -d '\r' | grep -aE "Meta [0-9]+ image|Burn online successfully|Reboot the device" | sed 's/^/  /' | tail -12

# ---------- 7. 启动验证（串口周期探测 shell 提示符） ----------
if [ "$NO_SERIAL" -eq 1 ] || [ "$SKIP_BOOTCHECK" -eq 1 ]; then
    log "跳过启动日志验证（请看屏幕确认开机动画/UI）"
    exit 0
fi
log "串口探测 shell（每 10s 一次回车，最长 120s）"
BOOT_OK=""
for i in $(seq 1 12); do
    sleep 10
    out=$(ps_run d211-uart.ps1 -Action probe -Com "$SERIAL_COM" -WaitSec 3 -Out 'C:\Users\Public\uart_boot.log' 2>&1 | tr -d '\r') || true
    if printf '%s' "$out" | grep -aq "aic />"; then
        log "启动验证通过：shell 提示符应答（aic />），系统已正常启动（第 $i 次探测）"
        BOOT_OK=1; break
    fi
    log "  第 $i 次探测未响应，继续等待..."
done
if [ -n "$BOOT_OK" ]; then
    if grep -aq "liteos\|LiteOS\|lvds\|panel\|startup_ui" "$PUB/uart_tx.log" 2>/dev/null; then
        grep -aE "LiteOS|lvds|panel|startup_ui|backlight" "$PUB/uart_tx.log" 2>/dev/null | head -6 | sed 's/^/  /'
    fi
    log "请看屏幕做最终确认（开机动画/UI）"
    exit 0
else
    log "烧录成功但 shell 120s 未应答——请看屏幕确认；必要时按 K1 复位后重试"
    exit 4
fi
