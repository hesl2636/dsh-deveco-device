#!/usr/bin/env bash
# search.sh — 芯片案例知识库检索器（纯本地 grep，零大模型，零索引维护）
#
# 设计：签名/谓词/相似度的数据真源在各文件头部字段（issues/ 的 signature:、
# _generic/ 的 applies_when:、platforms/<chip>.md 的匹配键），本脚本直接扫源文件——不存在需要
# 人工同步的索引副本（INDEX §1 签名表已废，INDEX 只留导读）。
#
# 用法（参数序任意——--sig/--phase 不吞后续参数）:
#   ./search.sh --sig <报错原文> [--chip <chip>]  # 核心一入口：signature 精确匹配，无索引表
#   ./search.sh <query> [query...] [--chip <chip>] # 全库检索：signature 精确命中 → issues/ → _generic//adaptation
#   ./search.sh --list                           # 库概况：芯片矩阵 + _generic/ 谓词清单
#   ./search.sh --similar <chip|level=...,arch=...,ram=...> # 核心二入口：实时计算相似度排序（levels/arch > RAM 档 > SDK 家族；levels 不相交不入榜）
#   ./search.sh --phase <compile|runtime|flash|xts|common> [query]  # 全库同阶段 issues 内检索（无 query 列清单）
#   ./search.sh --index                          # 生成 INDEX.md 的 generic/芯片两段（INDEX 嵌入此输出）
#
# 结果分级:
#   [SIG]  signature/陷阱签名 精确命中（最高置信，直接读命中文件抄修复；命中行附 verified_on）
#   [CASE] issues/ 案例正文命中
#   [SPEC/ADPT]  _generic/·adaptation 正文命中
#
# 检索器契约（B 链的一切前置）：
#   锚点包组   [SIG] 只扫 issues 头部 signature 数组项与 _generic 陷阱签名表行——frontmatter
#              其他字段（task:/phase:）不构成签名，不得伪造最高置信命中
#   转义       报错原文含 * [ ] ( 等元字符不炸 grep、不静默零命中（[SIG] 走 -F 字面通道，正文走转义 ERE）
#   排序       短语命中先于 token 命中；verified_on 含 --chip 目标芯片者优先（R₀ 判据直接可读）
#   三态       无库（ERROR 退出）≠ 无命中（（无命中））≠ 检索器错误（stderr 计数 + 收尾警示）
#   ANSI       非交互终端（管道/工具调用）自动剥离着色
set -euo pipefail

SELF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CASES="$(dirname "$SELF_DIR")"
[[ -d "$CASES/templates" ]] || { echo "ERROR: 未找到案例库（$CASES）" >&2; exit 1; }

# ANSI 仅交互终端着色（log_parser/dispatch 等工具消费者拿到纯文本）
if [[ -t 1 ]]; then
  c_grep='\033[32m'; c_sig='\033[31m'; c_head='\033[1m'; c_off='\033[0m'
else
  c_grep=''; c_sig=''; c_head=''; c_off=''
fi
say() { printf '%b\n' "$*"; }
hit() { local msg; local tag; msg="$1"; tag="$2"; printf '%b\n' "${c_sig}[${tag}]${c_off} ${msg}"; }
die() { echo "ERROR: $*" >&2; exit 1; }

# ERE 转义：报错原文安全进入 -E 模式（元字符按字面匹配）
esc() { printf '%s' "$1" | sed -e 's/[][\.^$*(){}?+|\\]/\\&/g'; }

# grep 包装：退出码 2（模式/IO 错误）不静默——计数 + stderr 提示 + 收尾警示（三态区分）
GREP_ERRS=0
g() {
  local out rc=0
  out=$(grep "$@" 2>/dev/null) || rc=$?
  if [[ $rc -eq 2 ]]; then
    GREP_ERRS=$((GREP_ERRS+1))
    echo "  （检索器错误 #$GREP_ERRS：grep $1 …，该文件结果缺失）" >&2
  fi
  printf '%s\n' "$out"
}

# ---------- --list：frontmatter 聚合芯片矩阵（替代 INDEX §3 手维护表） ----------
do_list() {
  say "${c_head}== 芯片矩阵（frontmatter 聚合）==${c_off}"
  say "  芯片 | 层级 | 架构 | RAM | SDK | 成熟度(M1-M6) | adaptation/configs/issues 计数"
  for d in "$CASES"/*/; do
    local chip; chip="$(basename "$d")"
    [[ "$chip" == _* || "$chip" == "templates" || "$chip" == "scripts" ]] && continue
    local proj="$d/platforms/$chip.md"
    [[ -f "$proj" ]] || continue
    local arch ram sdk mat lv
    arch=$(grep -m1 '^arch:' "$proj" | sed 's/arch: *//; s/ *#.*//')
    lv=$(grep -m1 '^levels:' "$proj" | sed 's/levels: *//; s/ *#.*//; s/[][]//g')
    ram=$(grep -m1 '^ram:' "$proj" | grep -oE 'size_kb: [0-9]+' | grep -oE '[0-9]+')
    sdk=$(grep -m1 '^sdk_family:' "$proj" | sed 's/sdk_family: *//; s/ *#.*//')
    mat=$(grep -m1 '^maturity:' "$proj" | sed 's/maturity: *//; s/ *#.*//')
    local ncase nadpt ncfg
    ncase=$(find "$d/issues" -name '*.md' 2>/dev/null | wc -l)
    nadpt=$(ls "$d/adaptation" 2>/dev/null | wc -l)
    ncfg=$(find "$d/configs" -type f 2>/dev/null | wc -l)
    say "  $chip | ${lv:-?} | ${arch:-?} | ${ram:-?}K | ${sdk:-?} | ${mat:-?} | adpt×$nadpt cfg×$ncfg issue×$ncase"
  done
  say "${c_head}== _generic/（[谓词]=头部字段匹配条件）==${c_off}"
  for f in $(find "$CASES/_generic" -name '*.md' | sort); do
    local pred; pred=$(sed -n '/^---$/,/^---$/p' "$f" | grep -m1 'applies_when:' | sed 's/applies_when: *//; s/ *#.*//')
    say "  $(echo "$f" | sed "s|$CASES/||")  [${pred:-?}]"
  done
}

# ---------- --similar：实时计算相似度排序（核心二入口） ----------
# 键权重：levels 同（不相交不入榜，跨 level 方案不可抄）≈ arch 同 > RAM 同档 > SDK 家族同
# 用法：--similar <chip>（取该芯片键） 或 --similar level=L0,arch=cortex-m0,ram=32,sdk=fm-fl（直接给键；不传 level 则不做门）
score_chip() {   # $1=目标键串(arch|ram|sdk|levels) $2=候选芯片
  local ta tr ts tl ca cr cs cl score
  ta=$(echo "$1" | cut -d'|' -f1); tr=$(echo "$1" | cut -d'|' -f2); ts=$(echo "$1" | cut -d'|' -f3); tl=$(echo "$1" | cut -d'|' -f4)
  local proj="$CASES/$2/platforms/$2.md"
  [[ -f "$proj" ]] || return
  ca=$(grep -m1 '^arch:' "$proj" | sed 's/arch: *//; s/ *#.*//')
  cr=$(grep -m1 '^ram:' "$proj" | grep -oE 'size_kb: [0-9]+' | grep -oE '[0-9]+')
  cs=$(grep -m1 '^sdk_family:' "$proj" | sed 's/sdk_family: *//; s/ *#.*//')
  cl=$(grep -m1 '^levels:' "$proj" | sed 's/levels: *//; s/ *#.*//; s/[][]//g; s/,/ /g')
  score=0
  if [[ -n "$tl" && -n "$cl" ]]; then
    local lhit=0 t
    for t in $tl; do [[ " $cl " == *" $t "* ]] && lhit=1; done
    [[ $lhit -eq 0 ]] && return          # levels 不相交：不入榜
    score=$((score+4))
  fi
  [[ -n "$ta" && "$ta" == "$ca" ]] && score=$((score+4))
  if [[ -n "$tr" && -n "$cr" ]]; then
    local diff=$(( tr > cr ? tr - cr : cr - tr ))
    if   (( diff == 0 ));  then score=$((score+3))
    elif (( diff <= 16 )); then score=$((score+2))
    elif (( diff <= 32 )); then score=$((score+1))
    fi
  fi
  [[ -n "$ts" && "$ts" == "$cs" ]] && score=$((score+2))
  echo "$score"
}

do_similar() {
  local arg="$1"
  local ta="" tr="" ts="" tl=""
  if [[ "$arg" == *=* ]]; then
    IFS=',' read -ra kv <<< "$arg"
    for p in "${kv[@]}"; do
      case "$p" in arch=*) ta="${p#arch=}" ;; ram=*) tr="${p#ram=}" ;; sdk=*) ts="${p#sdk=}" ;; level=*) tl="${p#level=}" ;; esac
    done
  else
    local proj="$CASES/$arg/platforms/$arg.md"
    [[ -f "$proj" ]] || die "无 $arg 的 platforms/$arg.md"
    ta=$(grep -m1 '^arch:' "$proj" | sed 's/arch: *//; s/ *#.*//')
    tr=$(grep -m1 '^ram:' "$proj" | grep -oE 'size_kb: [0-9]+' | grep -oE '[0-9]+')
    ts=$(grep -m1 '^sdk_family:' "$proj" | sed 's/sdk_family: *//; s/ *#.*//')
    tl=$(grep -m1 '^levels:' "$proj" | sed 's/levels: *//; s/ *#.*//; s/[][]//g; s/,/ /g')
  fi
  say "${c_head}== 相似度计算（键：level=${tl:-?} arch=${ta:-?} ram=${tr:-?}K sdk=${ts:-?}）==${c_off}"
  if [[ "$arg" != *=* && -d "$CASES/$arg" ]]; then
    say "  [相同芯片] $arg 在库内 → 复用短路：adaptation/configs 直接复用，仅对照工程注记环境版本校验"
  fi
  local results=""
  for d in "$CASES"/*/; do
    local chip; chip="$(basename "$d")"
    [[ "$chip" == _* || "$chip" == "templates" || "$chip" == "scripts" || "$chip" == "$arg" ]] && continue
    [[ -f "$d/platforms/$chip.md" ]] || continue
    local s; s=$(score_chip "$ta|$tr|$ts|$tl" "$chip")
    [[ -z "$s" || "$s" -eq 0 ]] && continue
    results+="$s $chip
"
  done
  if [[ -n "$results" ]]; then
    echo "$results" | sort -r -n | while read -r s c; do
      [[ -z "$c" ]] && continue
      local nadpt; nadpt=$(ls "$CASES/$c/adaptation" 2>/dev/null | wc -l)
      say "  [$s 分] $c → 直读 adaptation/（$nadpt 个 task）+ configs/，port-map 重算；缺 task 查 platforms/$c/task 去向表"
    done
  else
    say "  （无相似芯片 → 走无邻居路径：_generic/ + 任一 adaptation 代码单元作结构参考）"
  fi
}


# ---------- 参数解析（参数序容忍：--sig/--phase 不吞后续参数，--chip 前置后置皆可） ----------
MODE="search"; CHIP=""; QUERIES=()
while [[ $# -gt 0 ]]; do
  case "$1" in
    --list)    MODE="list"; shift ;;
    --sig)     MODE="sig"; shift ;;
    --similar) MODE="similar"; shift; CHIP="$1"; shift ;;
    --index)   MODE="index"; shift ;;
    --phase)   MODE="phase"; PHASE="$2"; shift 2 ;;
    --chip)    CHIP="$2"; shift 2 ;;
    -h|--help) awk '/^set -euo/{exit} NR>1 && /^#/' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *)         QUERIES+=("$1"); shift ;;
  esac
done

# ---------- --index：生成 INDEX.md §1/§2（gen_index_md） + 落盘 splice（do_index） ----------
gen_index_md() {
  say "## 1. _generic 索引"
  say ""
  say "<!-- ./scripts/search.sh --index 生成，勿手改 -->"
  say ""
  say "| 文件 | 谓词 | 出处 |"
  say "|---|---|---|"
  for f in $(find "$CASES/_generic" -name '*.md' | sort); do
    local pred; pred=$(sed -n '/^---$/,/^---$/p' "$f" | grep -m1 'applies_when:' | sed 's/applies_when: *//; s/ *#.*//')
    local desc; desc=$(grep -m1 '^# ' "$f" | sed 's/^# //')
    say "| [\`$(echo "$f" | sed "s|$CASES/_generic/||")\`]($(echo "$f" | sed "s|$CASES/||")) | \`${pred}\` | ${desc} |"
  done
  say ""
  say "## 2. 芯片案例库索引"
  say ""
  say "<!-- ./scripts/search.sh --index 生成，勿手改 -->"
  say ""
  say "| 芯片 | 层级 | 架构 | RAM | SDK | 成熟度 | 计数（adpt/cfg/issue） |"
  say "|---|---|---|---|---|---|---|"
  for d in "$CASES"/*/; do
    local chip; chip="$(basename "$d")"
    [[ "$chip" == _* || "$chip" == "templates" || "$chip" == "scripts" ]] && continue
    local proj="$d/platforms/$chip.md"
    [[ -f "$proj" ]] || continue
    local lv arch ram sdk mat
    lv=$(grep -m1 '^levels:' "$proj" | sed 's/levels: *//; s/ *#.*//; s/[][]//g')
    arch=$(grep -m1 '^arch:' "$proj" | sed 's/arch: *//; s/ *#.*//')
    ram=$(grep -m1 '^ram:' "$proj" | grep -oE 'size_kb: [0-9]+' | grep -oE '[0-9]+')
    sdk=$(grep -m1 '^sdk_family:' "$proj" | sed 's/sdk_family: *//; s/ *#.*//')
    mat=$(grep -m1 '^maturity:' "$proj" | sed 's/maturity: *//; s/ *#.*//')
    local ncase nadpt ncfg
    ncase=$(find "$d/issues" -name '*.md' 2>/dev/null | wc -l)
    nadpt=$(ls "$d/adaptation" 2>/dev/null | wc -l)
    ncfg=$(find "$d/configs" -type f 2>/dev/null | wc -l)
    say "| [$chip]($chip/platforms/$chip.md) | ${lv:-TODO} | $arch | ${ram}K | $sdk | $mat | $nadpt/$ncfg/$ncase |"
  done
}

do_index() {
  local GEN; GEN="$(gen_index_md)"
  # 1) 仍打印到 stdout（保留可见性 / 管道用法）
  printf '%s\n' "$GEN"
  # 2) splice 进 INDEX.md：保留 header + §3 手维护段，替换 §1/§2
  local idx="$CASES/INDEX.md"
  [[ -w "$CASES" ]] || { echo "  (INDEX 未落盘：$CASES 不可写)" >&2; return 0; }
  local tmp; tmp="$(mktemp)"
  if [[ -f "$idx" ]]; then
    local n1=$(grep -n '^## 1\. _generic 索引' "$idx" | head -1 | cut -d: -f1)
    local n3=$(grep -n '^## 3\. 快速检索' "$idx" | head -1 | cut -d: -f1)
    if [[ -n "$n1" ]]; then
      head -n $((n1 - 1)) "$idx" > "$tmp"
      printf '%s\n\n' "$GEN" >> "$tmp"
      [[ -n "$n3" ]] && tail -n +$n3 "$idx" >> "$tmp"
    else
      # 无 §1 marker：保留原文 + 追加（降级兜底）
      cat "$idx" > "$tmp"
      printf '\n%s\n' "$GEN" >> "$tmp"
    fi
  else
    printf '# 芯片适配案例索引\n\n' > "$tmp"
    printf '%s\n' "$GEN" >> "$tmp"
  fi
  mv "$tmp" "$idx"
  echo "  (INDEX 已刷新：$idx)" >&2
}

# ---------- --phase：全库同阶段 issues 检索 ----------
do_phase() {
  local ph="$1"; shift
  say "${c_head}== 阶段 $ph（全库跨芯片 issues）==${c_off}"
  local files
  files=$(find "$CASES" -path '*/issues/*' -name "$ph-*.md" | sort)
  [[ -z "$files" ]] && { say "  （无案例）"; return; }
  if [[ $# -eq 0 ]]; then
    # 无 query：列清单（芯片 — 标题）
    for f in $files; do
      local c; c=$(echo "$f" | sed "s|$CASES/||" | cut -d/ -f1)
      local title; title=$(grep -m1 '^# ' "$f" | sed 's/^# //' | awk '{print substr($0,1,48)}')
      say "  ${c_grep}$c${c_off} — ${title}  ($(basename "$f"))"
    done
  else
    local q QRE=""
    for q in "$@"; do QRE+="$(esc "$q")|"; done
    QRE="${QRE%|}"
    local found=0
    for f in $files; do
      local m; m=$(g -i -m3 -E "$QRE" "$f" | head -3)
      [[ -n "$m" ]] && { found=1; say "  ${c_grep}$(echo "$f" | sed "s|$CASES/||")${c_off}"; echo "$m" | sed 's/^/    /'; }
    done
    [[ $found -eq 0 ]] && say "  （阶段 $ph 内无命中；试试 --sig 或不限阶段的全文检索）"
  fi
  return 0
}

case "$MODE" in
  list)    do_list; exit 0 ;;
  similar) do_similar "$CHIP"; exit 0 ;;
  index)   do_index; exit 0 ;;
  phase)   do_phase "$PHASE" "${QUERIES[@]}"; exit 0 ;;
esac

[[ ${#QUERIES[@]} -gt 0 ]] || { awk '/^set -euo/{exit} NR>1 && /^#/' "$0" | sed 's/^# \{0,1\}//'; exit 1; }

# 长 query 自动拆词：含空格的报错串按分隔符切 token（≥3 字符）；短语与 token 均转义进 ERE
QRE=""; TOKQRE=""
for q in "${QUERIES[@]}"; do
  QRE+="$(esc "$q")|"
  if [[ "$q" == *" "* ]]; then
    while IFS= read -r t; do
      [[ -n "$t" ]] && TOKQRE+="$(esc "$t")|"
    done < <(printf '%s' "$q" | tr ' ,:;()\`'"'"'\n' '\n' | awk 'length($0)>=3')
  fi
done
QRE="${QRE%|}"; TOKQRE="${TOKQRE%|}"

# ---------- 1. [SIG] signature 精确命中（锚点包组 + 排序：短语>token、verified_on 含目标芯片优先） ----------
# 锚点：issues 只取 frontmatter signature 数组项，_generic 只取陷阱签名表行——
# frontmatter 其他字段（task:/phase:）不构成签名，杜绝元数据伪造最高置信命中
say "${c_head}== [SIG] signature 命中（直扫 issues/ signature 数组 + _generic/ 陷阱签名表）==${c_off}"
sig_lines_of() {
  if [[ "$1" == */issues/* ]]; then
    sed -n '/^---$/,/^---$/p' "$1" | awk '/^signature:/{f=1;next} f&&!/^[[:space:]]*-[[:space:]]*"/{exit} f{print}'
  else
    awk '/^## 陷阱签名/{f=1;next} /^## /{f=0} f&&/^\|/' "$1" | grep -v '^| *签名'
  fi
}
sig_verified_of() { sed -n '/^---$/,/^---$/p' "$1" | grep -m1 '^verified_on:' | sed 's/verified_on: *//; s/ *#.*//'; }
SIG_FARGS=(); for q in "${QUERIES[@]}"; do SIG_FARGS+=(-e "$q"); done
SIG_B1R=(); SIG_B1=(); SIG_B2R=(); SIG_B2=()   # 桶序 = 短语·本芯片 / 短语 / token·本芯片 / token
for f in $(find "$CASES" -path '*/issues/*' -name '*.md' ! -path '*/.drafts/*' ${CHIP:+-path "*$CHIP*"} 2>/dev/null) \
         $(find "$CASES/_generic" -name '*.md' 2>/dev/null | sort); do
  blk="$(sig_lines_of "$f")" || true
  [[ -z "$blk" ]] && continue
  m=""; tier=1
  m=$(grep -iF "${SIG_FARGS[@]}" <<<"$blk" | head -2) || true          # 短语通道：-F 字面，元字符安全
  if [[ -z "$m" && -n "$TOKQRE" ]]; then
    m=$(grep -iE "$TOKQRE" <<<"$blk" | head -2) || true                # token 降级通道
    tier=2
  fi
  [[ -z "$m" ]] && continue
  rel="$(echo "$f" | sed "s|$CASES/||")"
  vo="$(sig_verified_of "$f")" || true
  out="${c_sig}[SIG]${c_off} ${rel}  （verified_on: ${vo:-?}）"$'\n'"$(printf '%s\n' "$m" | sed 's/^/    /')"
  if [[ $tier -eq 1 ]]; then
    if [[ -n "$CHIP" && "$vo" == *"$CHIP"* ]]; then SIG_B1R+=("$out"); else SIG_B1+=("$out"); fi
  else
    if [[ -n "$CHIP" && "$vo" == *"$CHIP"* ]]; then SIG_B2R+=("$out"); else SIG_B2+=("$out"); fi
  fi
done
sig_total=$(( ${#SIG_B1R[@]} + ${#SIG_B1[@]} + ${#SIG_B2R[@]} + ${#SIG_B2[@]} ))
if [[ $sig_total -eq 0 ]]; then
  say "  （无命中）"
else
  print_bucket() { local el; for el in "$@"; do printf '%b\n' "$el"; done; }
  [[ ${#SIG_B1R[@]} -gt 0 ]] && print_bucket "${SIG_B1R[@]}"
  [[ ${#SIG_B1[@]}  -gt 0 ]] && print_bucket "${SIG_B1[@]}"
  [[ ${#SIG_B2R[@]} -gt 0 ]] && print_bucket "${SIG_B2R[@]}"
  [[ ${#SIG_B2[@]}  -gt 0 ]] && print_bucket "${SIG_B2[@]}"
fi

# ---------- 2. [CASE] issues/ 案例 ----------
say "${c_head}== [CASE] issues/ 案例 ==${c_off}"
found=0
for f in $(find "$CASES" -path '*/issues/*' -name '*.md' ! -path '*/.drafts/*' ${CHIP:+-path "*$CHIP*"} 2>/dev/null); do
  m=$(g -i -m3 -E "$QRE" "$f" | head -3)
  [[ -n "$m" ]] && { found=1; say "  ${c_grep}$(echo "$f" | sed "s|$CASES/||")${c_off}"; echo "$m" | sed 's/^/    /'; }
done
[[ $found -eq 0 ]] && say "  （无命中）"

# ---------- 3. [SPEC/ADPT/CHK] _generic/·adaptation ----------
say "${c_head}== [SPEC/ADPT/CHK] _generic/·adaptation ==${c_off}"
found=0
for f in $(find "$CASES" -name '*.md' ! -path '*/.drafts/*' ! -path '*/issues/*' ! -name 'INDEX.md' ${CHIP:+-path "*$CHIP*"} 2>/dev/null); do
  case "$f" in */_generic/*|*/adaptation/*|*/platforms/*) ;; *) continue ;; esac
  m=$(g -i -m2 -E "$QRE" "$f" | head -2)
  [[ -n "$m" ]] && { found=1; say "  ${c_grep}$(echo "$f" | sed "s|$CASES/||")${c_off}"; echo "$m" | sed 's/^/    /'; }
done
[[ $found -eq 0 ]] && say "  （无命中）"

if [[ $GREP_ERRS -gt 0 ]]; then
  say "\n⚠ 检索器错误 ${GREP_ERRS} 处（模式/IO，见 stderr）——以上结果可能不完整，勿当作「无命中」处理"
fi
say "\n提示: [SIG] 命中读文件按「修复」抄执行——verified_on 含本芯片时，修复后以案例「验证」段 grep 确认即可（R₀，省一轮验证回合）；跨芯片命中只作修复方向参考。节点验证义务（VC/VF/XV 四重判定）不因命中豁免；全无命中走 validate skill 通用流程"
