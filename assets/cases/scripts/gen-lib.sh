#!/usr/bin/env bash
# gen-lib.sh — 芯片案例库 Prompt 生成器
# 用法: 在 OpenCode 界面内执行，输出 Prompt 供 Agent 使用。
#
# 命令:
#   ./gen-lib.sh <chip> init              # 新芯片起步：读 README 规范，生成 platforms/<chip>.md 身份卡（+已有材料时顺带生成更多）
#   ./gen-lib.sh <chip> project           # 生成/更新 platforms/<chip>.md 身份卡（frontmatter 匹配键 + 差异表 + 适配要点表）
#   ./gen-lib.sh <chip> adaptation <task> # 生成 adaptation/<task>.md（需源工程路径或参考芯片名，抄跑通配置）
#   ./gen-lib.sh <chip> configs           # 生成 configs/ 真实配置快照（从源工程提取 .ld/target_config.h/config.gni/config.json）
#   ./gen-lib.sh <chip> checklist         # 生成 checklist.md 进度清单（从 ledger 台账聚合：阶段勾选/时间线/卡点索引）
#   ./gen-lib.sh <chip> case <phase>      # 生成一条案例草稿到 cases/<chip>/.drafts/<phase>/（需症状/根因/修复素材）
#   ./gen-lib.sh <chip> spec-card <layer> # 生成 _generic/ 文件（arch|kernel|oh|sdk，需官方文档来源）
#   ./gen-lib.sh <chip> sdk-analysis      # 生成 sdk-analysis.md 蒸馏摘要（从 yaml 契约蒸馏，横向对比）
#   ./gen-lib.sh <chip> designs <task>    # 生成 designs/<task>/ SDD 四文档（需决策素材）
#
# 通用选项（环境变量）:
#   GEN_WORKTREE  源工程根（默认当前目录；生成 adaptation/case 时从中提取实际配置）
#   GEN_MATERIAL  补充素材路径（datasheet/调试日志/SDD 原文，空格分隔）

#
set -euo pipefail

CHIP="${1:-}"; CMD="${2:-}"; ARG3="${3:-}"
SELF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CASES_DIR="$(dirname "$SELF_DIR")"          # 案例库根（支持仓库根或 cases/ 内运行）
TEMPLATES="$CASES_DIR/templates"
WORKTREE="${GEN_WORKTREE:-$(dirname "$CASES_DIR")}"   # 源工程根默认仓库根

die() { echo "ERROR: $*" >&2; exit 1; }
usage() { awk '/^set -euo/{exit} NR>1 && /^#/' "$0" | sed 's/^# \{0,1\}//'; exit 1; }

[[ -n "$CHIP" && -n "$CMD" ]] || usage
[[ -d "$TEMPLATES" ]] || die "未找到 $TEMPLATES（请在仓库根运行）"

# ---------- 共享上下文（每个 prompt 前置） ----------
COMMON_CTX() {
  cat <<EOF
【任务】你是 OpenHarmony 芯片适配案例库的生成器。仓库的案例库结构规范在 cases/templates/README.md（必读）。

【目标芯片】$CHIP
【案例库根】$CASES_DIR/
【源工程根（提取真实配置用）】$WORKTREE
EOF
  [[ -n "${GEN_MATERIAL:-}" ]] && echo "【补充素材】$GEN_MATERIAL"
  echo
}

# ---------- 各命令的 prompt ----------
prompt_project() {
  COMMON_CTX
  # 注入已有 adaptation 清单（4.2③：task 去向表必须感知已沉淀的 adaptation，防漂移为「欠沉淀」）
  if compgen -G "$CASES_DIR/$CHIP/adaptation/"*.md >/dev/null 2>&1; then
    echo "【已有 adaptation 清单】task 去向表据此标「有」，禁止标「欠沉淀」："
    for f in "$CASES_DIR/$CHIP/adaptation/"*.md; do echo "  - $(basename "$f" .md)"; done
  else
    echo "【已有 adaptation 清单】无（该芯片尚未沉淀 adaptation/<task>.md）"
  fi
  echo
  cat <<'EOF'
【命令】为该芯片生成/更新 cases/<chip>/platforms/<chip>.md（芯片身份卡：frontmatter 匹配键 + 两张决策表）

步骤：
1. 读 cases/templates/README.md 掌握库结构；读 cases/templates/platform-info.md 模板
2. 读 cases/INDEX.md §3 相似度矩阵，为 similar_to 匹配最相似芯片（arch+RAM+sdk_family+has_mmu+boot_chain），读其 platforms/<chip>.md 确认差异表述准确
3. 收集芯片信息（来源优先级：GEN_MATERIAL > 源工程 WORKTREE 实际配置 > 向用户提问）。frontmatter 无法确认的字段标 TODO 待用户确认，禁止编造
4. 按模板生成（platforms/<chip>.md 定位：头部匹配键 + 档案，不在检索主路径上）：
   frontmatter（匹配键）+ 工程注记（frontmatter 增量：版本号/频率推导）
   + 差异谱系表（维度×邻居值×本芯片值×差异影响——档案性质，供下一块芯片选邻居追溯，非复制路标）
   + task 去向表（task×去向：有/并入/无需·抄谁/⚠欠沉淀——目录语义空白的填补，不写雷汇总）
5. 若芯片是全新架构/SDK 家族（_generic/ 无对应文件），提示先运行 ./gen-lib.sh <chip> spec-card <layer>
6. task-intake 数据通路：frontmatter 静态字段（arch/ram/flash/flash_method/log_source）即 TaskContext 预填源

【纪律】值必须有依据；本文件只放决策层（改什么/能抄什么/怕什么），不放参数层（参数值以 adaptation 为准，勿做速览副本）；新芯片从 platforms/<chip>.md + issues/ 起步，不生成空壳 adaptation/configs/checklist；task 去向表以「已有 adaptation 清单」为准——清单内 task 必须标「有」，禁止标「欠沉淀」；更新 cases/INDEX.md §3 相似度表同步加行
EOF
}

prompt_adaptation() {
  local task="$ARG3"
  [[ -n "$task" ]] || die "用法: gen-lib.sh <chip> adaptation <task>（如 linker_script / kernel_init / interrupt_vector / xts_config / import_kernel）"
  COMMON_CTX
  cat <<EOF
【命令】为该芯片生成 cases/$CHIP/adaptation/$task.md

步骤：
1. 读 cases/templates/README.md + cases/templates/adaptation.md 模板（五分区：概述/路径基准/最终配置与代码/port-map/值依据）
2. 读 cases/INDEX.md（无则读 INDEX.template.md 结构说明） 找相似芯片，读其 adaptation/$task.md 作参考
3. 从 WORKTREE 提取该任务在源工程中的**实际跑通配置**（文件路径写进"路径基准"，配置值进"最终配置与代码"，每个可抄单元带 > 文件： 寻址行）
4. frontmatter 的 task 字段用完整 DAG 任务名（$task 若不含 generate_ 前缀且是 kernel_porting 类任务，补全为 generate_$task）
5. port-map 逐项给"复制后须重算依据"（可执行的重算来源，禁止"按需调整"）；芯片实测数据/水位/调参史放"值依据（只读）"
6. 若正文引用了规范（架构/内核/OH/SDK），在"关联"节链到 _generic/ 对应文件（先读 cases/INDEX.md §1 确认存在）

【纪律】只放跑通的最终值；不放决策过程（designs 管）、不放踩坑叙事（cases 管）；陷阱只允许单行指针"🚨 …（案例 <phase>/<name>）"且案例文件必须已存在，否则删掉该指针
EOF
}

prompt_configs() {
  COMMON_CTX
  cat <<'EOF'
【命令】为该芯片生成 cases/<chip>/configs/ 真实配置快照

步骤：
1. 从源工程（GEN_WORKTREE）提取实际跑通的整文件级配置：{chip}.ld（最终链接脚本）、target_config.h（内核参数）、config.gni（编译配置 cflags/defines）、config.json 片段（产品配置 features/force_link_libs）
2. 每个快照文件头加注释：提取来源路径 + 日期（快照语义：与源工程有出入以源工程为准）
3. 只收最终跑通版本；不放对比过程（差异表归 adaptation 正文）

【纪律】素材只取源工程实际文件 + 用户材料，禁止编造；快照已存在时仅当源工程变更才覆盖（diff 后更新）
EOF
}

prompt_checklist() {
  COMMON_CTX
  cat <<'EOF'
【命令】为该芯片生成 cases/<chip>/checklist.md（适配进度清单——ledger 台账的输出视图）

数据源（按优先级）：
1. conductor/runs/<run_id>/ledger.md（累积台账：节点完成序列/状态/里程碑）+ ledger/<node_id>-<task>.md（单节点详情：fail/rework/检视/修复记录）——本芯片相关 run 的台账是一手记录，从中聚合
2. 无 run 存量（台账不存在）时：允许按模板手工首建（用户提供的适配素材），文件头标注"过渡态：ledger 接入后由本命令重新生成取代"

步骤：
1. 读 cases/templates/checklist.md 模板（注意头部数据源声明与各节数据映射）
2. 聚合台账 → 填模板：
   - 阶段勾选：graph 节点状态（done 的任务勾选；check_environment/create_project 等环境与工程类按 ledger status）
   - 时间线：ledger 节点完成序列一行一事，里程碑标 M?（M2=boot 跑通/M4=XTS 最小集/M5=XTS 全集——据 completion_check 与 XTS 结果推导）
   - 卡点索引：ledger 中 fail→修复、rejected/rework 记录按阶段聚合，详情列链 issues/<phase>-<name>.md（已晋升的）或 ledger 节点文件（未晋升的）
3. 文件头保留"数据源声明"段（模板头部，勿删）

【纪律】本文件是台账输出视图，勿编造台账中不存在的记录（过渡态手工内容须可溯源到用户素材）；重新生成覆盖旧文件
EOF
}

prompt_case() {
  local phase="$ARG3"
  [[ "$phase" =~ ^(compile|runtime|flash|xts|common)$ ]] || die "phase 须为 compile/runtime/flash/xts/common"
  COMMON_CTX
  cat <<EOF
【命令】为该芯片生成一条案例**草稿**，落 cases/$CHIP/.drafts/$phase/<name>.md

步骤：
1. 读 cases/templates/README.md + cases/templates/case.md 模板（速查卡纪律：签名强制/根因≤3行/修复可执行/验证可 grep）
2. 从用户素材（GEN_MATERIAL：报错日志/调试记录/修复 diff）提取：signature（报错原文关键片段或崩溃特征值，数组）→ 症状（粘贴原文）→ 根因 → 修复（diff/命令/具体值）→ 验证（1 条 grep/日志特征）
3. frontmatter：phase=$phase；task 按 bug 出处填 DAG 任务名；arch/sdk_family/layer 如实标注；verified_on=$CHIP
4. skill 覆盖检查：grep skills/ 目录确认该问题未被 skill 文档覆盖（已覆盖则不生成，改输出到 cases/.skill-feedback/ 的线索）
5. 案例文件名 = 症状短横线命名（如 rtt-uninit-hardfault.md）

【纪律】只存 skill 未覆盖的问题；草稿不进 cases/$CHIP/cases/ 正式区（晋升走 /feedback 流程）
EOF
}

prompt_spec_card() {
  local layer="$ARG3"
  [[ "$layer" =~ ^(arch|kernel|oh|sdk)$ ]] || die "layer 须为 arch|kernel|oh|sdk"
  COMMON_CTX
  cat <<EOF
【命令】生成 _generic/$layer/ 文件

步骤：
1. 读 cases/templates/README.md §4 收录门槛 + cases/templates/spec-card.md 模板（四条纪律：出处强制/谓词强制/不含芯片实现/证据链）
2. 读 cases/_generic/$layer/ 现有卡避免重复；确定文件名（一层一文件：arch/cortex-m.md、kernel/liteos-m.md、oh/build.md、sdk/nrfx.md…）
3. 知识只能来自官方文档（GEN_MATERIAL 提供文档来源/链接/本地路径）。逐条蒸馏"不变量"并保证可回溯 source；无官方出处的经验内容 → 拒绝写入，明确告诉用户"此内容属经验碎片，归芯片层案例/adaptation"
4. 陷阱签名表 + 实例化必填项（只登记变量名与取值依据，值不进卡）+ 已知例外 + 验证
5. verified_on 从 cases/INDEX.md（无则读 INDEX.template.md 结构说明） §4 查已验证芯片回填；生成后在 cases/INDEX.md（无则读 INDEX.template.md 结构说明） §3 泛化路由表追加一行（手工维护）

【纪律】source 缺失 = 不得生成；卡内不得出现芯片实测值或具体代码实现
EOF
}

prompt_sdk_analysis() {
  COMMON_CTX
  cat <<'EOF'
【命令】为该芯片生成 cases/<chip>/sdk-analysis.md（SDK 集成方式蒸馏摘要）

步骤：
1. 读 cases/templates/sdk-analysis.md 模板（本文件是蒸馏摘要，不是全量分析）
2. 数据来源（按优先级）：
   a. `.opencode/contracts/sdk_analysis_<chip>.yml`（sdk_analysis 任务产出的 yaml 契约——若存在，从中蒸馏，禁止重新做分析）
   b. 库内同 SDK 家族邻居芯片的 sdk-analysis.md（对比段参考）
   c. WORKTREE 的 SDK 实际结构（yaml 不存在且任务未跑过时，提示用户先跑 sdk_analysis 任务，或按模板字段做轻量分析并标注来源）
3. 按模板逐节蒸馏（模板每节标注了 yaml 来源 section，字段值原样取，不二次加工）：
   SDK 身份（sdk_index：toolchain/SystemInit 源码可得性/ROM 函数库/头文件冲突）
   启动特性（flash/xip/vtor/clock/log：映射基址/XIP/VTOR/时钟路径/printf guard）
   启动代码与向量表（startup_code：可复用性/特殊步骤/厂商专有字段——保留字段是 merge 的最硬理由）
   链接脚本依赖（linker_script：可复用度/硬依赖段/性能段/ROM 符号表/RAM 预算）
   适配模式决策（mode_decision：reason 原文保留——横向对比的核心证据）
   内核挂接（porting_decision：libc/tick/heap 符号/BLE RTOS/CMSIS-RTOS2）
   与邻居 SDK 对比表（库内 ≥2 家族后填）
4. 与 adaptation/import_kernel.md 不重叠：集成方案细节在那边，本文件只做横向对比入口

【纪律】蒸馏而非重分析；全量数据以 yaml 契约为准；跑通的集成方案以 adaptation 为准
EOF
}

prompt_designs() {
  local task="$ARG3"
  [[ -n "$task" ]] || die "用法: gen-lib.sh <chip> designs <task>"
  COMMON_CTX
  cat <<EOF
【命令】为该芯片生成 cases/$CHIP/designs/$task/ SDD 文档

步骤：
1. 读 cases/templates/design/ 四模板（spec/design/tasks/plan）
2. 参考 skills/task-design-planner/references/sdd-templates.md 的填写指导
3. 从 GEN_MATERIAL（决策记录/调参会话记录/ledger）提取：参数约束（spec）、决策与权衡（design）、步骤（tasks）、实施计划与静态校验（plan）
4. 只晋升有决策价值的内容；无素材支撑的段落留 TODO 而非编造

【纪律】SDD 记"为什么这么决策"，与 adaptation/$task.md（记结果）成对互补，不复制其内容
EOF
}

prompt_init() {
  COMMON_CTX
  cat <<'EOF'
【命令】新芯片案例库起步（init）

步骤：
1. 读 cases/templates/README.md（重点 §1 目录结构、§4 收录纪律：从 platforms + issues 起步，禁止空壳文件）
2. 执行 project 流程：收集信息 → 生成 cases/<chip>/platforms/<chip>.md 身份卡（frontmatter 无法确认的字段标 TODO 并向用户提问）
3. 检查 WORKTREE：若已是完成适配的工程（存在 device/board/**、链接脚本、target_config.h、config.json、XTS 产物），向用户列出可顺带生成的文件清单（adaptation 按任务逐个 / sdk-analysis / designs），经确认后逐个生成（每个文件走各自命令的纪律）
4. 若为全新架构/SDK 家族，提示先生成对应 _generic/ 文件
5. 结束时输出：已生成文件清单 + 建议的下一步命令（./gen-lib.sh <chip> adaptation <task> 等）

【纪律】不生成空 adaptation/checklist（素材不足时明确说缺什么）；全部落盘文件路径打印给用户
EOF
}

# ---------- 分发：仅输出 Prompt，不调用模型 ----------
case "$CMD" in
  init)         PROMPT="$(prompt_init)" ;;
  project)      PROMPT="$(prompt_project)" ;;
  adaptation)   PROMPT="$(prompt_adaptation)" ;;
  configs)      PROMPT="$(prompt_configs)" ;;
  checklist)    PROMPT="$(prompt_checklist)" ;;
  case)         PROMPT="$(prompt_case)" ;;
  spec-card)    PROMPT="$(prompt_spec_card)" ;;
  sdk-analysis) PROMPT="$(prompt_sdk_analysis)" ;;
  designs)      PROMPT="$(prompt_designs)" ;;
  *)            usage ;;
esac

# 始终输出 Prompt（原 dry-run 行为）
echo "$PROMPT"
