#!/usr/bin/env bash
# test.sh — 案例库质量门：把库的每条架构断言变成机器检查
#
# 设计依据（cases/README.md §检索架构）：
#   A 结构完整性    frontmatter 是全库唯一机器数据源（--similar/--sig/--index 依赖它）
#   B 核心一·可检索  签名直扫往返命中 / 晋升即生效（零索引维护）/ 索引零漂移 / 负例不误报
#   C 核心二·可复制  adaptation 五分区 / port-map / 任务覆盖 / level 门与排序正确性
#   D 纪律一致性    命名纪律 / 引用断链 / gitignore 契约 / 设计层残留为零
#   E 工具健康      脚本语法 / search.sh 全入口 / gen-lib.sh 全命令 dryrun
#
# 判定两级：FAIL = 破坏两条链，退出码 1；[债] = 已登记内容债（清单见汇总），不计失败。
# 原则：新芯片/新文件必须全绿；[债] 清偿后从下方 debt 登记表删除对应条目，测试自动收紧。
#
# 用法: ./scripts/test.sh   （任意目录可运行；无外部依赖，git 缺失时跳过 git 类检查）

SELF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CASES="$(dirname "$SELF_DIR")"
REPO="$(dirname "$CASES")"
SCRIPTS="$CASES/scripts"

PASS=0; FAILS=0; DEBTS=0
pass() { echo "  ok   $*"; PASS=$((PASS+1)); }
fail() { echo "  FAIL $*"; FAILS=$((FAILS+1)); }
warn() { echo "  债   $*"; DEBTS=$((DEBTS+1)); }
sect() { echo; echo "== $1 =="; }

# 已登记内容债（清偿后删除条目，测试自动收紧）
# 格式: <类型>:<范围>   类型 = link | family-card | sdk-analysis | env-todo | entity | gitignored
# （task-coverage 债已清偿：三芯片去向表补齐 create_project/validate_flash 行；缺行现在直接 FAIL）
is_known_debt() {
  case "$1" in
    family-card:fm-fl|family-card:chipsea) return 0 ;;
    sdk-analysis:nrf52832|sdk-analysis:fm33lg0|sdk-analysis:cst92f42) return 0 ;;
    env-todo:nrf52832|env-todo:fm33lg0|env-todo:cst92f42) return 0 ;;
    entity:debug-checklist:*) return 0 ;;
    gitignored:fm33lg0|gitignored:cst92f42) return 0 ;;
    *) return 1 ;;
  esac
}
debt() {  # $1=债键 $2=说明
  if is_known_debt "$1"; then warn "$2"; else fail "$2"; fi
}

chips() {
  local d c
  for d in "$CASES"/*/; do
    c="$(basename "$d")"
    case "$c" in _*|templates|scripts|.qa-tmp) continue ;; esac
    [[ -f "$d/platforms/$c.md" ]] || continue
    echo "$c"
  done
}

frontmatter() { sed -n '/^---$/,/^---$/p' "$1"; }

# task（DAG 全名）→ adaptation 文件名映射（templates/README.md §5 任务清单为真源，DAG 变更时同步）
task_adaptation_file() {
  case "$1" in
    create_project)           echo "create_project.md" ;;
    import_kernel)            echo "import_kernel.md" ;;
    generate_linker_script)   echo "linker_script.md" ;;
    generate_interrupt_vector) echo "interrupt_vector.md" ;;
    generate_kernel_init)     echo "kernel_init.md" ;;
    adapt_driver)             echo "adapt_driver.md" ;;
    validate_flash)           echo "validate_flash.md" ;;
    xts_config)               echo "xts_config.md" ;;
    *) return 1 ;;
  esac
}

cleanup() { rm -rf "$CASES/.qa-tmp"; }
trap cleanup EXIT
cleanup

echo "案例库质量门：$CASES"

# ============================================================
sect "A. 结构完整性（frontmatter = 机器数据源）"

for c in $(chips); do
  p="$CASES/$c/platforms/$c.md"
  fm="$(frontmatter "$p")"
  # A1 匹配键齐全（--similar/--list/--index 消费）
  ok=1; missing=""
  for key in chip vendor arch levels ram flash sdk_family log_channel flash_method; do
    echo "$fm" | grep -q "^$key:" || { ok=0; missing="$missing $key"; }
  done
  if [[ $ok -eq 1 ]]; then pass "$c/platforms 匹配键齐全"; else fail "$c/platforms 缺匹配键:$missing"; fi
  # A2 chip 字段 = 目录名（检索归属键）
  v="$(echo "$fm" | grep -m1 '^chip:' | sed 's/chip: *//; s/ *#.*//')"
  [[ "$v" == "$c" ]] && pass "$c chip 字段=目录名" || fail "$c chip 字段 '$v' ≠ 目录名"
  # A3 ram 的 size_kb 可被 --similar 解析
  echo "$fm" | grep -m1 '^ram:' | grep -q 'size_kb: [0-9]' && pass "$c ram.size_kb 可解析" || fail "$c ram.size_kb 不可解析"
  # A4 全文件无 TODO（匹配键 + 工程注记环境版本行都不容含糊值；env-todo 按芯片键登记，回填后删键即收紧）
  if grep -q 'TODO' "$p"; then
    debt "env-todo:$c" "$c/platforms 含 TODO（环境版本待补——复用短路对照项）"
  else pass "$c/platforms 无 TODO"; fi
done

# A5 issues：文件名模式 + 头部字段 + 扁平
for c in $(chips); do
  d="$CASES/$c/issues"
  [[ -d "$d" ]] || continue
  n_flat=$(find "$d" -mindepth 2 | wc -l)
  [[ $n_flat -eq 0 ]] && pass "$c/issues 扁平无子目录" || fail "$c/issues 含子目录 $n_flat 处"
  for f in "$d"/*.md; do
    [[ -e "$f" ]] || continue
    b="$(basename "$f")"
    rel="$c/issues/$b"
    if [[ "$b" =~ ^(compile|runtime|flash|xts|common)-[a-z0-9][a-z0-9-]*\.md$ ]]; then
      pass "$rel 文件名模式"
    else fail "$rel 文件名不符 {phase}-{kw1}-{kw2}.md"; continue; fi
    fm="$(frontmatter "$f")"
    nsig=$(echo "$fm" | grep -cE '^[[:space:]]*-[[:space:]]*".+"$')
    [[ $nsig -ge 1 ]] && pass "$rel signature 非空（$nsig 条）" || fail "$rel signature 为空"
    v="$(echo "$fm" | grep -m1 '^chip:' | sed 's/chip: *//; s/ *#.*//')"
    [[ "$v" == "$c" ]] || fail "$rel chip 字段 '$v' ≠ $c"
    v="$(echo "$fm" | grep -m1 '^phase:' | sed 's/phase: *//; s/ *#.*//')"
    [[ "$v" == "${b%%-*}" ]] || fail "$rel phase '$v' ≠ 文件名前缀 ${b%%-*}"
  done
done

# A6 _generic：谓词可判定 + 出处强制
for f in $(find "$CASES/_generic" -name '*.md' | sort); do
  rel="${f#$CASES/}"
  fm="$(frontmatter "$f")"
  echo "$fm" | grep -q '^applies_when:' && pass "$rel applies_when 存在" || fail "$rel 缺 applies_when（谓词不可判定）"
  echo "$fm" | grep -q '^source:' && pass "$rel source 存在" || fail "$rel 缺 source（出处强制）"
  echo "$fm" | grep -q '^verified_on:' && pass "$rel verified_on 存在" || fail "$rel 缺 verified_on"
done

# A7 adaptation：frontmatter 三键 + task↔文件名映射一致
for c in $(chips); do
  for f in "$CASES/$c/adaptation/"*.md; do
    [[ -e "$f" ]] || continue
    rel="$c/adaptation/$(basename "$f")"
    fm="$(frontmatter "$f")"
    echo "$fm" | grep -q '^chip:' || fail "$rel 缺 chip"
    echo "$fm" | grep -q '^task:' || fail "$rel 缺 task"
    if echo "$fm" | grep -q '^mode: *\(generate\|merge\) *$'; then pass "$rel mode 合法"; else fail "$rel mode 缺失或不合法"; fi
    # task 字段 = DAG 全名且与文件名符合 §5 映射（去向表/覆盖度按此查表）
    t="$(echo "$fm" | grep -m1 '^task:' | sed 's/task: *//; s/ *#.*//')"
    m="$(task_adaptation_file "$t")"
    if [[ "$m" == "$(basename "$f")" ]]; then
      pass "$rel task↔文件名映射一致（$t）"
    else
      fail "$rel task '$t' 与文件名不符（§5 映射期望 ${m:-<未知 task>}）"
    fi
  done
done

# ============================================================
sect "B. 核心一·可检索（签名直扫 / 晋升即生效 / 零漂移）"

# B1 签名往返：每条 signature 喂给 --sig 必须命中其所属文件
for c in $(chips); do
  for f in "$CASES/$c/issues/"*.md; do
    [[ -e "$f" ]] || continue
    rel="$c/issues/$(basename "$f")"
    while IFS= read -r sig; do
      [[ -z "$sig" ]] && continue
      out="$("$SCRIPTS/search.sh" --sig "$sig" 2>/dev/null)"
      if echo "$out" | grep -qF "$rel"; then pass "$rel 签名往返: ${sig:0:40}"; else fail "$rel 签名未命中: $sig"; fi
    done < <(frontmatter "$f" | sed -n 's/^[[:space:]]*-[[:space:]]*"\(.*\)"$/\1/p')
  done
done

# B2 晋升即生效：新建案例文件（零索引维护的架构断言）
mkdir -p "$CASES/.qa-tmp/issues"
cat > "$CASES/.qa-tmp/issues/compile-qa-roundtrip.md" <<'EOF'
# 质量门临时探针（晋升即生效测试）
```yaml
---
signature:
  - "QAROUNDTIP-1a2b-probe"
chip: .qa-tmp
phase: compile
---
```
EOF
out="$("$SCRIPTS/search.sh" --sig "QAROUNDTIP-1a2b-probe" 2>/dev/null)"
echo "$out" | grep -q ".qa-tmp/issues/compile-qa-roundtrip.md" && pass "晋升即生效（新案例即刻可 --sig 检索）" || fail "新建案例未被 --sig 检索到"
rm -rf "$CASES/.qa-tmp"

# B3 负例：未知签名不误报（匹配真实路径而非节标题字样）
out="$("$SCRIPTS/search.sh" --sig "ZZUNMATCHED-Q7X no-such-sig" 2>/dev/null)"
if echo "$out" | grep -qE '[a-z0-9-]+/issues/[a-z0-9-]+\.md'; then fail "负例误报（未知签名命中 issues）"; else pass "负例：未知签名零命中"; fi

# B5 元字符负例：报错原文含 * [ ] ( 等元字符 → 不触发检索器错误、无命中可判定（三态区分）
sig_sec_of() { sed -n '/signature 命中/,/^== \[CASE\]/p'; }
errout="$("$SCRIPTS/search.sh" --sig "make: *** [Error 1] no rule to make target" 2>&1 >/dev/null)"
out="$("$SCRIPTS/search.sh" --sig "make: *** [Error 1] no rule to make target" 2>/dev/null)"
if [[ -z "$errout" ]] && echo "$out" | sig_sec_of | grep -q "（无命中）"; then
  pass "元字符查询：零检索器错误、无命中可判定"
else
  fail "元字符查询异常（stderr: ${errout:-空}）"
fi

# B6 frontmatter 词碰撞负例：元数据字段值（task/phase 名）不得伪造 [SIG] 最高置信命中（锚点包组）
out="$("$SCRIPTS/search.sh" --sig "xts_config" 2>/dev/null)"
sig_hits="$(echo "$out" | sig_sec_of | grep '^\[SIG\] ')"
if [[ -z "$sig_hits" ]]; then
  pass "词碰撞负例：frontmatter 元数据不伪造 [SIG]"
else
  fail "frontmatter 元数据伪造 [SIG]: $sig_hits"
fi

# B7 参数序容忍：--chip 后置于 --sig 仍生效（限定芯片的命中数 ≤ 全库）
full="$("$SCRIPTS/search.sh" --sig "multiple definition" 2>/dev/null | grep -c '^\[SIG\] ' || true)"
scoped="$("$SCRIPTS/search.sh" --sig "multiple definition" --chip nrf52832 2>/dev/null | grep -c '^\[SIG\] ' || true)"
if [[ "${scoped:-0}" -le "${full:-0}" && "${scoped:-0}" -gt 0 ]]; then
  pass "参数序容忍：--chip 后置生效（scoped=$scoped ≤ full=$full）"
else
  fail "参数序：--chip 后置未生效（scoped=$scoped, full=$full）"
fi

# B4 索引零漂移：--index 重生成与 INDEX.md §1/§2 一致
gen="$("$SCRIPTS/search.sh" --index 2>/dev/null | grep -v '^$')"
cur="$(sed -n '/^## 1\. _generic 索引/,/^## 3\./p' "$CASES/INDEX.md" | sed '$d' | grep -v '^$')"
if [[ "$gen" == "$cur" ]]; then pass "INDEX §1/§2 与生成器零漂移"; else fail "INDEX §1/§2 漂移（重跑 ./scripts/search.sh --index 或核对）"; fi

# ============================================================
sect "C. 核心二·可复制（五分区 / port-map / 任务覆盖 / level 门）"

# C1 adaptation 五分区 + C2 port-map 目录结构行
for c in $(chips); do
  for f in "$CASES/$c/adaptation/"*.md; do
    [[ -e "$f" ]] || continue
    rel="$c/adaptation/$(basename "$f")"
    ok=1; missing=""
    for h in "概述" "路径基准" "最终配置与代码" "port-map" "关联"; do
      grep -q "^## $h" "$f" || { ok=0; missing="$missing $h"; }
    done
    [[ $ok -eq 1 ]] && pass "$rel 五分区齐全" || fail "$rel 缺分区:$missing"
    # port-map 首行必为目录结构
    pm="$(sed -n '/^## port-map/,/^## /p' "$f" | head -8)"
    echo "$pm" | grep -q "目录结构" && pass "$rel port-map 含目录结构行" || fail "$rel port-map 缺目录结构行"
  done
done

# C3 任务覆盖：去向表行名 = 完整 DAG 任务名（命名契约），覆盖 §5 任务清单该 level 适用集。
# 正则用 ERE + 转义竖线（BRE `\|` 尾部空交替永真——旧版把缺行也判为覆盖）
L0_TASKS="create_project import_kernel generate_linker_script generate_interrupt_vector generate_kernel_init adapt_driver validate_flash xts_config"
for c in $(chips); do
  tbl="$(sed -n '/^## task 去向/,/^## /p' "$CASES/$c/platforms/$c.md")"
  for t in $L0_TASKS; do
    if echo "$tbl" | grep -qE "^\|[[:space:]]*$t[[:space:]]*\|"; then
      pass "$c 去向表覆盖 $t"
    else
      fail "$c 去向表缺 $t 行（行名须为 DAG 全名，缺行视同 ⚠欠沉淀）"
    fi
  done
  # C3b 覆盖度交叉校验：去向表是覆盖度唯一真源——"有/并入"声明的知识实体必须存在
  while IFS= read -r row; do
    t="$(echo "$row" | cut -d'|' -f2 | tr -d '[:space:]')"
    dest="$(echo "$row" | cut -d'|' -f3-)"
    state="$(echo "$dest" | sed 's/^[[:space:]]*//; s/[·（(:：].*//; s/[[:space:]]*$//')"
    [[ "$state" == "有" || "$state" == "并入" ]] || continue
    ref="$(echo "$dest" | grep -oE '\]\([^)]+\)' | head -1 | sed 's/](//; s/)$//')"
    [[ -z "$ref" ]] && ref="$(echo "$dest" | grep -oE '`\.\./[^`]+`' | head -1 | tr -d '`')"
    if [[ -n "$ref" ]]; then
      [[ -e "$CASES/$c/platforms/$ref" ]] || fail "$c 去向表 $t 行指向不存在: $ref"
    else
      m="$(task_adaptation_file "$t")"
      [[ -n "$m" && -f "$CASES/$c/adaptation/$m" ]] || fail "$c 去向表 $t 标'$state'但 adaptation/${m:-<映射未知>} 不存在"
    fi
  done < <(echo "$tbl" | grep -E '^\|' | grep -v '^| *task *|')
  pass "$c 去向表 有/并入 交叉校验完成（断链明细见上）"
done

# C4 level 门：跨 level 不得互荐（L0 方案对 L2 不可抄）
out="$("$SCRIPTS/search.sh" --similar level=L2,arch=cortex-m4f,ram=64 2>/dev/null)"
if echo "$out" | grep -q "分]"; then fail "level 门失效（L2 查询推荐了 L0 芯片）"; else pass "level 门：L2 查询不推荐 L0 芯片"; fi

# C5 排序正确性：与查询键全同（level+arch+ram+sdk）的芯片应居首且得满分（4+4+3+2=13）
first="$(chips | head -1)"
v_lv="$(frontmatter "$CASES/$first/platforms/$first.md" | grep -m1 '^levels:' | sed 's/levels: *//; s/ *#.*//; s/[][]//g')"
v_arch="$(frontmatter "$CASES/$first/platforms/$first.md" | grep -m1 '^arch:' | sed 's/arch: *//; s/ *#.*//')"
v_ram="$(frontmatter "$CASES/$first/platforms/$first.md" | grep -m1 '^ram:' | grep -oE 'size_kb: [0-9]+' | grep -oE '[0-9]+')"
v_sdk="$(frontmatter "$CASES/$first/platforms/$first.md" | grep -m1 '^sdk_family:' | sed 's/sdk_family: *//; s/ *#.*//')"
out="$("$SCRIPTS/search.sh" --similar "level=$v_lv,arch=$v_arch,ram=$v_ram,sdk=$v_sdk" 2>/dev/null | grep -m1 '分]')"
echo "$out" | grep -q "\[13 分\] $first " && pass "排序：全同键芯片居首且满分（$first 13 分）" || fail "排序异常：$out（期望 $first 13 分）"

# C6 计分回归：RAM 等值应 +3 而非 +6（&& || 链左结合回归；期望分 = levels4+arch4+ram3）
out="$("$SCRIPTS/search.sh" --similar "level=$v_lv,arch=$v_arch,ram=$v_ram" 2>/dev/null | grep -m1 "$first")"
echo "$out" | grep -q "\[11 分\]" && pass "计分回归：RAM 等值=+3（全同芯片 11 分）" || fail "计分异常：$out（期望 11 分）"

# C7 家族卡：每芯片 sdk_family 应有 _generic/sdk/<family>.md
for c in $(chips); do
  fam="$(frontmatter "$CASES/$c/platforms/$c.md" | grep -m1 '^sdk_family:' | sed 's/sdk_family: *//; s/ *#.*//')"
  [[ -f "$CASES/_generic/sdk/$fam.md" ]] && pass "$c 家族卡 _generic/sdk/$fam.md" || debt "family-card:$fam" "$c 缺家族卡 _generic/sdk/$fam.md"
done

# C8 configs 两腿快照（口径收缩：.ld + target_config.h 必有；config.gni/config.json 片段随收录不强求整文件）
for c in $(chips); do
  ok=1; missing=""
  for leg in "$c.ld" "target_config.h"; do
    [[ -f "$CASES/$c/configs/$leg" ]] || { ok=0; missing="$missing $leg"; }
  done
  [[ $ok -eq 1 ]] && pass "$c configs 两腿快照（.ld + target_config.h）" || fail "$c configs 缺:$missing（diff 复核的对照基准）"
done

# ============================================================
sect "D. 纪律一致性（命名 / 断链 / git 契约 / 设计层残留）"

# D1 绰号禁用（命名纪律：一律文件路径名；排除本测试自身的检查文案）
n=$(grep -r -n "登记卡\|案例卡\|规范卡" "$CASES" --include='*.md' --include='*.sh' --exclude='test.sh' 2>/dev/null | grep -v '.qa-tmp' | wc -l)
[[ $n -eq 0 ]] && pass "绰号零残留" || fail "绰号残留 $n 处（登记卡/案例卡/规范卡）"

# D2 设计层 debug-checklist 引用为零；实体文件存在=债
n=$(grep -r -n "debug-checklist" "$CASES/README.md" "$CASES/INDEX.md" "$CASES/templates" "$CASES/scripts" --exclude='test.sh' 2>/dev/null | wc -l)
[[ $n -eq 0 ]] && pass "设计层 debug-checklist 引用为零" || fail "设计层 debug-checklist 引用 $n 处"
for c in $(chips); do
  [[ -f "$CASES/$c/debug-checklist.md" ]] && debt "entity:debug-checklist:$c" "$c/debug-checklist.md 实体待迁 validate_flash 后删除"
done

# D3 引用断链：实例层全部相对 .md 链接可解析
for c in $(chips); do
  for f in $(find "$CASES/$c" -name '*.md' -not -path '*/.drafts/*' -not -path '*/.skill-feedback/*'); do
    rel="${f#$CASES/}"
    while IFS= read -r ref; do
      [[ -z "$ref" ]] && continue
      tgt="$(dirname "$f")/$ref"
      if [[ -e "$tgt" ]]; then : # ok，不逐条打印（噪音）
      else
        debt "link:$rel -> $ref" "$rel 断链 → $ref"
      fi
    done < <(grep -oE '\]\([^)#]+\.md\)' "$f" | sed 's/](//; s/)$//' | grep -v '^http' || true)
  done
done
pass "断链扫描完成（断链明细见上）"

# D4 gitignore 契约：.drafts/.skill-feedback 必须被忽略
gi="$REPO/.gitignore"
if [[ -f "$gi" ]]; then
  grep -q '^cases/\*/\.drafts/' "$gi" && pass ".gitignore 覆盖 .drafts" || fail ".gitignore 缺 cases/*/.drafts/"
  grep -q '^cases/\*/\.skill-feedback/' "$gi" && pass ".gitignore 覆盖 .skill-feedback" || fail ".gitignore 缺 cases/*/.skill-feedback/"
  # D5 入库芯片不应整体被 ignore
  for c in $(chips); do
    if git -C "$REPO" check-ignore -q "cases/$c/" 2>/dev/null; then
      debt "gitignored:$c" "$c 被 .gitignore 整体排除（M4/M5 成熟度应入库）"
    else pass "$c 未被 gitignore 排除"; fi
  done
else
  warn "无 .gitignore（非 git 语境，跳过 git 类检查）"
fi

# D6 sdk-analysis 实例（按需文件，缺=债）
for c in $(chips); do
  [[ -f "$CASES/$c/sdk-analysis.md" ]] && pass "$c sdk-analysis.md 已实例化" || debt "sdk-analysis:$c" "$c 缺 sdk-analysis.md（yaml 蒸馏入口）"
done

# ============================================================
sect "E. 工具健康"

# E1 语法
bash -n "$SCRIPTS/search.sh" && pass "search.sh 语法" || fail "search.sh 语法错误"
bash -n "$SCRIPTS/gen-lib.sh" && pass "gen-lib.sh 语法" || fail "gen-lib.sh 语法错误"

# E2 search.sh 全入口退出码
for t in "--sig multiple definition" "--list" "--phase runtime" "--index" "--similar nrf52832" "--similar level=L0,arch=cortex-m0,ram=32"; do
  "$SCRIPTS/search.sh" $t >/dev/null 2>&1 && pass "入口: --${t%% *}" || fail "入口异常: $t"
done

# E3 gen-lib.sh 全命令 dryrun
if command -v opencode >/dev/null 2>&1; then
  for args in "init" "project" "adaptation linker_script" "configs" "checklist" "case compile" "spec-card sdk" "sdk-analysis" "designs linker_script"; do
    out="$(GEN_DRYRUN=1 "$SCRIPTS/gen-lib.sh" nrf52832 $args 2>&1)"
    if [[ $? -eq 0 ]] && echo "$out" | grep -q "DRY RUN"; then pass "gen-lib dryrun: $args"; else fail "gen-lib dryrun 异常: $args"; fi
  done
else
  warn "opencode CLI 不在 PATH，跳过 gen-lib dryrun"
fi

# ============================================================
echo
echo "=========================================="
echo "汇总: PASS=$PASS  FAIL=$FAILS  债=$DEBTS"
[[ $FAILS -eq 0 ]] && echo "结论: 质量门通过（[债] 见上方明细，清偿后删除 test.sh 债登记表对应条目）" || echo "结论: 存在 FAIL，须修复"
echo "=========================================="
exit $(( FAILS > 0 ? 1 : 0 ))
