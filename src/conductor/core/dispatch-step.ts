import fs from 'fs';
import path from 'path';
import { execFileSync } from 'child_process';
import { reconcileGraph, type TaskGraph, type TaskNode, type SystemLevel } from './dag';
import { pickNext, type ProgressStats } from './scheduler';
import { resolveRunDir, nodeLedgerPath } from './persist';
import { CONDUCTOR_DIR, resolveWorktree, findInCaseLayers } from './paths';
import { TEXT_ENCODING, SKILL_ENTRY_FILE, DISPATCH_TOOL, HIGH_RISK_LEVELS, PERCENT } from './constants';
import { resolveBundledSkillsDir, resolveBundledCasesDir, resolveSkillDir } from '../../core/runtime-paths.js';

/** ledger 读取上限：超过视为异常文件，跳过而非整份读入内存 */
const LEDGER_MAX_BYTES = 2 * 1024 * 1024;

const CHIPADAPT_SKILL = 'oh-chipadapt-l0';
const VALIDATE_SKILL = 'validate';
const CONTRACTS_DIR = `${CONDUCTOR_DIR}/contracts`;

function skillDocPath(skillName: string, ...relSegments: string[]): string {
  return path.join(resolveBundledSkillsDir(), skillName, ...relSegments);
}
const DESIGNS_DIR = 'designs';
const DESIGN_SPEC_FILE = 'spec.md';
const CODE_AGENT_EXECUTOR = 'code-agent';
const XTS_SPLIT_RAM_KB_MAX = 48;
/** 适配方案档位 → 对应 RAM 上限（KB）；档位是适配基线，可低于芯片物理 RAM */
const SOLUTION_TIER_KB: Readonly<Record<string, number>> = { '32k': 32, '64k': 64 };
const DEFAULT_TASK_STACK = 4096;
const DEFAULT_JLINK_SPEED = 4000;
const DEFAULT_FINISH_FLAG = 'All the test suites finished!';
const SCALAR_EXTRACT_TIMEOUT_MS = 5000;
const PYTHON_BIN = 'python3';
const RATE_DECIMALS = 1;

function isHighRisk(risk: TaskNode['risk']): boolean {
  return HIGH_RISK_LEVELS.includes(risk);
}

function sdkAnalysisContractPath(chip: string): string {
  return `${CONTRACTS_DIR}/sdk_analysis_${chip}.yml`;
}

function designDirName(node: TaskNode): string {
  return `${node.id}-${node.name}`;
}

/**
 * worktree 解析缓存（按 cwd 失效）。
 * formatExecutionInstruction 一次调用内会经 codeAgentTaskPrompt 等
 * 多次请求同一 worktree，缓存后避免重复走路径解析。
 *
 * 失效策略：cwd 变化即失效；命中时附带校验锚点目录（.opencode/）仍存在，
 * 防同进程内工作区被删/迁移后读到过期解析结果（廉价 existsSync，无 stat 开销）。
 */
function currentWorktree(): string {
  return resolveWorktree({ directory: process.cwd() });
}

/**
 * 标识符白名单校验：chip/vendor 来自 PROJECT.md，会进入 shell 命令、prompt 与路径拼接，不可直接信任。
 * 拒绝空串、非字母数字开头（排除 . / - 开头）与含 '..' 的路径穿越形态。
 */
function safeToken(value: unknown, fallback: string): string {
  const s = typeof value === 'string' ? value.trim() : '';
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(s) || s.includes('..')) {
    return fallback;
  }
  return s;
}

function safeChip(chip: unknown): string {
  return safeToken(chip, '<chip>');
}

/** 根据节点 executor + task 给出明确执行指令 */
export function formatExecutionInstruction(node: TaskNode, graph: TaskGraph): string {
  const lines: string[] = [];
  const params: Record<string, unknown> = node.params ?? {};
  pushReworkNotice(lines, node, graph);
  pushRiskNotice(lines, node);
  pushTaskInstruction(lines, node, graph, params);
  pushFollowUpNotice(lines, node, graph);
  return lines.join('\n');
}

/** 人工驳回/修复请求注入（门 4 reject 后重开）：第一眼看到未达预期的原因 */
function pushReworkNotice(lines: string[], node: TaskNode, graph: TaskGraph): void {
  // 根因节点带 rework_request；症状节点带 rejection_feedback；两者互斥
  if (node.rework_request) {
    lines.push(`🚨 修复请求（源自下游人工驳回）：`);
    lines.push(`   ${node.rework_request}`);
    lines.push(`   针对根因修复后重新 complete，并视情况 captureCase 沉淀教训。`);
    pushDownstreamFixHintSafe(lines, graph, node);
    lines.push('');
  } else if (node.review_status === 'rejected' && node.rejection_feedback) {
    lines.push(`🚨 人工复检未通过，本节点为驳回重开：`);
    lines.push(`   ${node.rejection_feedback}`);
    lines.push(`   针对上述反馈修复后重新 complete，并视情况 captureCase 沉淀教训。`);
    lines.push('');
  }
}

/** H3-stopgap：注入下游修改回灌（worktree 解析失败不阻塞） */
function pushDownstreamFixHintSafe(lines: string[], graph: TaskGraph, node: TaskNode): void {
  try {
    const wt = currentWorktree();
    const hint = formatDownstreamFixHint(collectDownstreamFixes(wt, graph, node));
    if (hint) {
      lines.push('');
      lines.push(hint);
    }
  } catch {
    /* worktree 解析失败不阻塞 */
  }
}

/** 高风险（不可逆）节点提示 */
function pushRiskNotice(lines: string[], node: TaskNode): void {
  if (!isHighRisk(node.risk)) {
    return;
  }
  lines.push(`⚠️ 风险等级 ${node.risk}（不可逆操作）`);
  lines.push(`   用 ask_user_question 工具向用户确认是否执行（选项：确认执行 / 跳过此节点 / 取消）。`);
  lines.push(`   用户确认 → 执行；用户拒绝 → ${DISPATCH_TOOL}(action=block, node_id=${node.id}) 阻塞。`);
  lines.push('');
}

/** 按 task 给出工具调用建议 */
function pushTaskInstruction(lines: string[], node: TaskNode, graph: TaskGraph, params: Record<string, unknown>): void {
  switch (node.task) {
    case 'check_environment':
      pushCheckEnvironment(lines, graph, params);
      break;
    case 'create_project':
      pushCreateProject(lines, graph, params);
      break;
    case 'sdk_analysis':
    case 'import_kernel':
    case 'generate_linker_script':
    case 'generate_interrupt_vector':
    case 'generate_kernel_init':
      pushCodeAgentTask(lines, node, graph, params);
      break;
    case 'adapt_driver':
      pushAdaptDriver(lines, graph, params);
      break;
    case 'validate_compile':
      pushValidateCompile(lines, graph);
      break;
    case 'validate_flash':
      pushValidateFlash(lines);
      break;
    // XTS 任务组（与芯片适配同层级，phase=xts）——统一三段式轻量指令
    case 'xts_config':
    case 'xts_init':
    case 'xts_compile':
    case 'xts_verify':
      pushXtsTask(lines, node, graph, params);
      break;
    default:
      lines.push(`未知 task: ${node.task}，请由 conductor agent 决定调用哪个工具`);
  }
}

function pushCheckEnvironment(lines: string[], graph: TaskGraph, params: Record<string, unknown>): void {
  lines.push(`调用工具: shell（只读探测，不产生文件；本节点不调 oh_set）`);
  lines.push(`执行前 read ${skillDocPath(CHIPADAPT_SKILL, 'references', 'prepare', 'check_environment.md')}`);
  lines.push(`  （步骤 1 工具链与构建工具 → 步骤 2 源码就绪 → 步骤 3 宿主环境与串口通道；判据与失败处置以该文件为准）`);
  lines.push(`  系统层级 ${graph.system_level} 要点: ${envCheckHint(graph.system_level)}`);
  if (params.xts) {
    lines.push(`  XTS 运行追加检查: test/xts/tools/lite/hctest 源码就位 + 最小集模块路径存在（validate xts-l0.md §最小集模块表）`);
  }
}

function pushCreateProject(lines: string[], graph: TaskGraph, params: Record<string, unknown>): void {
  lines.push(`调用工具: scaffold → 然后 oh_set(op=set) 验收`);
  lines.push(`  参数（scaffold 真参名，勿用 soc/board/product 简写）:`);
  lines.push(`    socName: ${params.soc ?? params.socName ?? '<芯片型号>'}`);
  lines.push(`    socVendor: ${params.socVendor ?? graph.params?.vendor ?? '<芯片厂商>'}`);
  lines.push(`    prodName: ${params.product ?? graph.params?.product_name ?? '<产品名>'}`);
  lines.push(`    prodVendor: ${params.prodVendor ?? graph.params?.prod_vendor ?? '<产品厂商>'}`);
  lines.push(`    boardName: ${params.board ?? graph.params?.board_name ?? params.product ?? '<板卡名>'}`);
  lines.push(`    systemLevel: ${graph.system_level}`);
  lines.push(`执行前 read ${skillDocPath(CHIPADAPT_SKILL, 'references', 'prepare', 'create_project.md')}`);
  lines.push(`  （TaskContext → scaffold 参数映射表见其 §输入与依赖；骨架内容以 tools/scaffold.ts 为唯一真源）`);
}

function pushCodeAgentTask(lines: string[], node: TaskNode, graph: TaskGraph, params: Record<string, unknown>): void {
  lines.push(`⚠️ 此节点 executor=code-agent，必须通过 subagent 工具委派，不要自己执行。`);
  lines.push(``);
  lines.push(`调用方式：通过 DSH subagent 工具委派（先在子 Agent 任务中声明加载 role skill "oh-role-code-agent"，名称 "${node.id}-${node.task}"，prompt=<下方内容>）`);
  lines.push(`prompt 内容：`);
  lines.push(codeAgentTaskPrompt(node, graph, params));
}

function pushAdaptDriver(lines: string[], graph: TaskGraph, params: Record<string, unknown>): void {
  lines.push(`驱动类型: ${params.driver_type ?? '<未指定>'}`);
  lines.push(`系统层级 ${graph.system_level} 的驱动适配:`);
  lines.push(`  ${driverAdaptHint(graph.system_level, params.driver_type)}`);
  lines.push(`调用工具: scaffold（生成驱动骨架） + edit（实现驱动）`);
  lines.push(caseLookupLine(safeChip(params.chip ?? graph.params?.chip)));
}

function pushValidateCompile(lines: string[], graph: TaskGraph): void {
  lines.push(`编译验证（无风险，不需设备）`);
  lines.push(`调用工具: oh_compile`);
  lines.push(`  参数:`);
  lines.push(`    mode: full`);
  lines.push(`    product: ${graph.params?.product_name ?? '<product>'}`);
  lines.push(`  ⚠️ 不传 build_xts=true，只验证基线系统`);
  lines.push(`  判断: metadata.exitCode === 0`);
  lines.push(`  产物检查: arm-none-eabi-size / grep zinitcall / grep _sidata`);
  lines.push(`  失败时: 调 log_parser(type=compile) 分析编译错误`);
  lines.push(
    `  ⚠️ 大面积 undefined reference 时先诊断 Kconfig: grep LOSCFG_SOC_COMPANY/LOSCFG_ARCH_ARM_VER out/<product>/<product>/config.h`,
  );
  lines.push(
    `     （SOC_COMPANY 错值→SoC 模块静默不编译；ARCH_ARM_VER 错值→musl 不编译 memcpy——症状像链接配置问题，实为 Kconfig 断链）`,
  );
}

function pushValidateFlash(lines: string[]): void {
  lines.push(`烧录验证（⚠️ L3 不可逆，需设备）`);
  lines.push(`调用工具: oh_jlink_flash → oh_l0_logs`);
  lines.push(`  ⚠️ 风险等级 L3（不可逆），用 ask_user_question 工具向用户确认后再执行`);
  lines.push(`  烧录后设备自动复位运行，通过 RTT 日志验证:`);
  lines.push(`    B1 → BoardInit / K1 → LOS_KernelInit / S1 → sys_init / T1 → SystemInitTask`);
  lines.push(`  判断: 日志出现 T1 且无异常信息`);
  lines.push(`  委派前 conductor 先 question 一次：本节点重烧授权（allow_reflash/burn_budget）与 system_change 是否预授权，`);
  lines.push(`    结果写进交接 JSON 的 constraints（debug-agent 子会话内无法向用户提问）`);
  lines.push(`  失败时: 交接 debug-agent（分类由它做）`);
  lines.push(`    通过 DSH subagent 工具委派（先加载 role skill "oh-role-debug-agent"，名称 "flash-boot-r<round>"，prompt=<handoff: debug-agent/1 JSON>）`);
  lines.push(`    交接物/返回/回归: ${skillDocPath(VALIDATE_SKILL, 'references', 'debug', 'handoff.md')}`);
}

/** XTS 任务指令 = 结构模板 + 参数填充。
 *  结构（固定）：任务行 → [委派壳 | 直做] → 工具/args → 执行文档(steps) → warn → ram 路由 → 循环/案例检索。
 *  填充源：XTS_TASK_META（每任务静态数据）+ node.params / graph.params（运行时值）。
 *  executor=code-agent 时套委派壳（XTS 自己的轻量壳：prompt = 同一份三段式内容 + 循环说明）；
 *  执行文档路径按 validate SKILL.md 既有路由（xts/xts-<level>.md）从 system_level 派生。 */
interface XtsTaskSpec {
  /** 中文短名（任务行） */
  name: string
  /** 调用工具行 */
  tools: string
  /** 工具参数行（工具行之后；接收 node/graph/params 填运行时值） */
  args?: (node: TaskNode, g: TaskGraph, p: Record<string, unknown>) => string[]
  /** 执行文档的步骤导航（自动拼接「判据以该文件为准」） */
  steps: string
  /** 警告行（可选） */
  warn?: string
  /** ram 路由行（undefined = 不路由）；值作为路由行的后缀 */
  ram?: string
  /** 委派前 conductor 需 question 确认（子会话无法向用户提问，一次问清本节点全部不可逆动作） */
  confirm?: boolean
  /** 判定失败时的交接指令（可选） */
  fail?: string
  /** 追加案例检索协议行 */
  caseLookup?: boolean
}

const XTS_TASK_META: Record<string, XtsTaskSpec> = {
  xts_config: {
    name: '工程配置',
    tools: 'read + edit + oh_set',
    steps: '步骤 1（1.1 force_link_libs + xts 子系统 → 1.2 分档表 → 1.3 内核参数 → 1.4 链接脚本 → 1.6 文件描述符 → 1.7 参数子系统 → 1.8 xts_exclude_sources 底座（仅分镜像）；取值按 RAM 档取列）',
    warn: '⚠️ config.json 必须含 xts 子系统（components: acts + tools）——不加则 build_xts=true 不产生任何测试模块',
    ram: '',
  },
  xts_init: {
    name: '依赖初始化',
    tools: 'read + edit',
    steps: '步骤 2（SystemInitTask 模式 + hctest 栈）',
    args: (_node, _g, p) => [`  SystemInitTask 栈: ${p.task_stack ?? DEFAULT_TASK_STACK}`],
  },
  xts_compile: {
    name: '编译',
    tools: 'oh_compile',
    args: (_node, g) => [
      `  参数: mode=full, product=${g.params?.product_name ?? '<product>'},`,
      `        gnArgs=['--gn-args', 'build_xts=true', '--test', '<最小集 GN target 逗号串>', 'xts']`,
    ],
    steps: '步骤 3（--test 白名单 = §最小集模块表路径 + :模块名；--gn-args 一次一对）',
    ram: '（分镜像时本节点只编译首个镜像，产出交接 XV）',
    caseLookup: true,
  },
  xts_verify: {
    name: '验证',
    tools: 'test-verifier（烧录+采集+XTS五重校验 | manual 时 deploy_method=none 跳过烧录只采集+校验）',
    args: (node, g, p) => {
      // 烧录参数随模板参数化（xts-l0.json 的 {{flash_method}}/{{jlink_device}}/{{log_source}}），不再硬编码 jlink/rtt
      const rawMethod = String(p.flash_method ?? g.params?.flash_method ?? 'manual');
      const method = rawMethod.toLowerCase();
      const isManual = method === 'manual';
      const isJLink = method === 'jlink';
      const deployMethod = isManual ? 'none' : 'flash';
      // JLink 通信接口按 arch 决定：cortex-m → SWD，rv32/riscv32 → JTAG（见 flash-l0.md §路径 A）
      const arch = String(g.params?.arch ?? '').toLowerCase();
      const isRiscv = arch.startsWith('rv32') || arch.startsWith('riscv');
      const jlinkInterface = isRiscv ? 'JTAG' : 'SWD';
      // 保留参数化烧录指令（JLink 分支：device/interface/speed 参数化；非 JLink 分支：oh_flash_device + flash_config.json）
      const burnParams = isManual
        ? '（用户已手动烧录，跳过烧录直接采集）'
        : isJLink
          ? ` device: "${p.device ?? '<JLink器件名>'}", interface: "${jlinkInterface}", speed: ${Number(p.speed ?? p.jlink_speed) || DEFAULT_JLINK_SPEED}, image: "<镜像>"`
          : ` flash_method: "${method}"（非 JLink，走 oh_flash_device + flash_config.json）, image: "<镜像>"`;
      const flashLine = isManual
        ? `  flash_method=manual → 用户手动烧录（conductor question 确认烧录完成后委派），test-verifier deploy_method=none 跳过烧录，只采集+XTS五重校验`
        : isJLink
          ? `  flash_method=jlink → test-verifier 调 oh_jlink_flash 烧录 + oh_l0_logs 采集 + XTS五重校验`
          : `  flash_method=${method}（非 JLink）→ test-verifier 调 oh_flash_device(flash_config.json) 烧录 + oh_l0_logs 采集 + XTS五重校验`;
      return [
        flashLine,
        `  ⚠️ 禁止直接调 oh_jlink_flash/oh_l0_logs，必须通过 test-verifier`,
        `  通过 DSH subagent 工具委派（先加载 role skill "oh-role-test-verifier"，名称 "${node.id}-${node.task}"），prompt={`,
        `    test_type: "xts", system_level: "${g.system_level}", node: "${node.id}",`,
        `    deploy_method: "${deployMethod}",${burnParams}`,
        `    log_source: "${p.log_source ?? g.params?.log_source ?? 'rtt'}",`,
        `    expected_total, expected_suites, finish_flag: "${p.finish_flag ?? DEFAULT_FINISH_FLAG}",`,
        `    constraints: {allow_reflash, burn_budget, system_change_approved}`,
        `  })`,
        `  test-verifier 返回 JSON → 五重校验 → 按以下处理：`,
        `    result=pass → 交接`,
        `    result=fail + device_connected=false → 无设备，不重试不修代码，返回 conductor（conductor question 提醒用户设备未连接/连接异常，用户重新连接并确认成功识别到设备后，conductor 重新委派 code-agent → test-verifier）`,
        `    result=fail + device_connected=true + deploy_status≠success → 烧录失败（非代码问题），不修代码，返回 conductor（conductor question 提醒用户烧录失败/连接异常，用户排查烧录工具/连接/镜像后确认重试，conductor 重新委派 code-agent → test-verifier）`,
        `    result=fail + device_connected=true + deploy_status=success → 代码/XTS 问题（烧录成功但启动/XTS 失败），修复或交接 debug-agent`,
      ];
    },
    steps: '步骤 4 + §通过标准（expected_total/expected_suites 按 §已知版本参考值 取，版本匹配用表值、不匹配扫描源码，勿假设固定值）',
    ram: '（分镜像时本节点是循环体：从首个镜像的烧录验证开始，逐镜像执行每轮流程（含再编译）至全部完成）',
    confirm: true,
    fail: '判定失败 → 交接 debug-agent（分类由它做；交接物与回归见 references/debug/handoff.md）；⚠️ 无设备（device_connected=false）或烧录失败（device_connected=true + deploy_status≠success）除外——不交接 debug-agent，返回 conductor（conductor question 提醒用户设备/烧录问题，用户排查并确认后，conductor 重新委派 code-agent → test-verifier）',
    caseLookup: true,
  },
}

function pushXtsTask(lines: string[], node: TaskNode, graph: TaskGraph, params: Record<string, unknown>): void {
  const m = XTS_TASK_META[node.task];
  if (!m) {
    lines.push(`未知 XTS task: ${node.task}`);
    return;
  }
  const doc = skillDocPath(VALIDATE_SKILL, 'references', 'xts', `xts-${graph.system_level.toLowerCase()}.md`);
  const sections: string[] = [`调用工具: ${m.tools}`];
  for (const a of m.args?.(node, graph, params) ?? []) {
    sections.push(a);
  }
  sections.push(`执行文档: ${doc} ${m.steps}（判据以该文件为准）`);
  if (m.warn) {
    sections.push(`  ${m.warn}`);
  }
  if (m.fail) {
    sections.push(`  ${m.fail}`);
  }
  if (m.ram !== undefined) {
    const ram = xtsRamHint(graph);
    sections.push(`  ${ram.text}${ram.split ? m.ram : ''}`); // 分镜像专属说明只在 RAM 档命中时出现
  }

  lines.push(`XTS ${m.name}（phase=xts）`);
  if (node.executor === CODE_AGENT_EXECUTOR) {
    lines.push(`执行方: code-agent——通过 DSH subagent 工具委派（加载 role skill "oh-role-code-agent"，名称 "${node.id}-${node.task}"，prompt=<下方内容>）`);
    lines.push(`委派 prompt（复制以下内容）:`);
    for (const s of sections) {
      lines.push(`  ${s}`);
    }
    if (m.confirm) {
      lines.push(`  ⚠️ 委派前 conductor 先 question 一次问清本节点全部不可逆动作（子会话内无法向用户提问）`)
      lines.push(`     同一次一并问清 debug 预授权：allow_reflash / burn_budget / system_change_approved → 写进交接 JSON 的 constraints`)
    }
    if (m.caseLookup) {
      lines.push(caseLookupLine(safeChip(graph.params?.chip)).trimStart());
    }
  } else {
    for (const s of sections) {
      lines.push(s);
    }
    if (m.caseLookup) {
      lines.push(caseLookupLine(safeChip(graph.params?.chip)));
    }
  }
}

/** 后续动作建议（complete/fail 调用方式） */
function pushFollowUpNotice(lines: string[], node: TaskNode, graph: TaskGraph): void {
  lines.push('');
  lines.push(`完成后：`);
  lines.push(`  ${DISPATCH_TOOL}(action=complete, run_id=${graph.id}, node_id=${node.id}, result='<产物路径或摘要>')`);
  if (node.retryable) {
    lines.push(`失败时：`);
    lines.push(`  ${DISPATCH_TOOL}(action=fail, run_id=${graph.id}, node_id=${node.id}, result='<错误信息>')`);
  }
}

/** 每个任务的 code-agent 委派元数据（goal = 一行目标摘要；scalars = 从 SA 契约提取的决策标量键） */
const CODE_AGENT_TASK_META: Record<string, { goal: string; scalars: string[] }> = {
  sdk_analysis: {
    goal: `分析 SDK，产出 ${CONTRACTS_DIR}/sdk_analysis_<chip>.yml（模块索引 / 启动特性 / 模式决策 / porting 决策）`,
    scalars: [],
  },
  import_kernel: {
    goal: 'SoC 层 SDK 落盘 + 胶水/兼容层 + 三层 BUILD.gn 依赖 + config.gni 架构字段',
    scalars: ['mode_decision.linker_mode', 'porting_decision.libc', 'porting_decision.arch_source'],
  },
  generate_linker_script: {
    goal: '链接脚本（generate 新建 / merge edit SDK .ld 注入 OH 段——形态由 linker_mode 决定）',
    scalars: ['mode_decision.linker_mode', 'linker_script.sdk_file'],
  },
  generate_interrupt_vector: {
    goal: '启动代码（形态由 startup_mode × arch 决定）',
    scalars: ['mode_decision.startup_mode', 'startup_code.sdk_file'],
  },
  generate_kernel_init: {
    goal: 'main.c / board.c / target_config.h / 日志后端 / BUILD.gn / debug.config——把骨架补成能起来的内核',
    scalars: ['mode_decision.startup_mode', 'porting_decision.tick_source', 'porting_decision.libc', 'porting_decision.cmsis_rtos2'],
  },
};

/** 从 SKILL.md 任务导航表提取 task 的执行文档路径；按表头「执行文档/文档」列定位，含「模式路由」则标注为路由入口 */
function extractTaskRef(worktree: string, skillMdPath: string, task: string): { ref: string; isRoutingHub: boolean } | null {
  try {
    const absPath = path.isAbsolute(skillMdPath) ? skillMdPath : path.join(worktree, skillMdPath);
    const lines = fs.readFileSync(absPath, TEXT_ENCODING).split('\n');
    // 按表头定位执行文档列：行内可能有多个链接列（参考/前置排在前面时，首链接会取错文档）
    let docCol = -1;
    for (const line of lines) {
      if (!/^\s*\|/.test(line) || /^\s*\|[\s:|-]+\|?\s*$/.test(line)) {
        continue; // 跳过分隔行 |---|---|
      }
      const cells = line.split('|').map((c) => c.trim());
      const idx = cells.findIndex((c) => c.includes('执行文档') || c === '文档');
      if (idx >= 0) {
        docCol = idx;
        break;
      }
    }
    for (const line of lines) {
      if (!/^\|\s*`/.test(line) || !line.includes(`\`${task}\``)) {
        continue;
      }
      // 有表头 → 取执行文档列；无表头（旧版表结构）→ 退回行内首个链接（此时列语义未知，best-effort）
      const cells = line.split('|').map((c) => c.trim());
      const target = docCol >= 0 && docCol < cells.length ? cells[docCol] : line;
      const m = target.match(/\]\(([^)]+)\)/);
      if (m) {
        return { ref: m[1], isRoutingHub: line.includes('模式路由') };
      }
    }
  } catch { /* 读取失败走回退 */ }
  return null;
}

/** 派发时从 YAML 契约提取决策标量真值（一次 python 调用；派发每节点一次，非热路径） */
/** extractScalars 结果缓存（按 路径+mtime+keys 失效；YAML 契约在派发期间不变，单条足够） */
let extractScalarsCache: { key: string; value: Record<string, string> } | null = null;

function extractScalars(worktree: string, yamlPath: string, keys: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  const abs = path.join(worktree, yamlPath);
  if (keys.length === 0 || !fs.existsSync(abs)) return out;
  // 按 路径+mtime 缓存：派发主路径每次都同步起 python3 子进程，SMB 盘上代价显著
  let mtimeMs = 0;
  try { mtimeMs = fs.statSync(abs).mtimeMs; } catch { return out; }
  const cacheKey = `${abs}|${mtimeMs}|${keys.join(',')}`;
  if (extractScalarsCache && extractScalarsCache.key === cacheKey) {
    return extractScalarsCache.value;
  }
  const py = [
    'import sys, yaml',
    `d = yaml.safe_load(open(${JSON.stringify(yamlPath)})) or {}`,
    `for k in ${JSON.stringify(keys)}:`,
    '    cur = d',
    '    for part in k.split("."):',
    '        cur = (cur or {}).get(part) if isinstance(cur, dict) else None',
    '    if isinstance(cur, bool): cur = str(cur).lower()',
    '    else: cur = "" if cur is None else str(cur)',
    '    print(k + "=" + cur)',
  ].join('\n');

  try {
    const stdout = execFileSync(PYTHON_BIN, ['-c', py], { cwd: worktree, encoding: TEXT_ENCODING, stdio: ['ignore', 'pipe', 'pipe'], timeout: SCALAR_EXTRACT_TIMEOUT_MS });
    for (const line of stdout.trim().split('\n')) {
      const i = line.indexOf('=');
      if (i > 0) out[line.slice(0, i)] = line.slice(i + 1);
    }
    extractScalarsCache = { key: cacheKey, value: out };
  } catch (error: unknown) {
    // 区分失败原因写 stderr：python3 缺失(ENOENT) / PyYAML 未装(非零退出) / 超时(ETIMEDOUT)，
    // 否则四种情形输出相同，排障信息全丢
    const e = error as { message?: string; status?: number };
    console.warn(`[dispatch-step] 决策标量提取失败（将提示 agent 自行读取 YAML）: ${String(e.message ?? error).split('\n')[0]}`);
  }
  return out;
}

/** 构建 code-agent 委派的 TaskContext 行 */
function taskContextLine(tcAll: Record<string, unknown>): string {
  return ['chip', 'vendor', 'arch', 'toolchain', 'log_source', 'ram_size', 'flash_size', 'solution_tier', 'chip_sdk_source']
    .filter((k) => tcAll[k] !== undefined && tcAll[k] !== null && tcAll[k] !== '')
    .map((k) => `${k}=${tcAll[k]}`)
    .join(' · ');
}

/** 构建 code-agent 委派的信息源白名单 */
function buildSourceWhitelist(worktree: string, task: string, chip: string, skillName: string): string[] {
  const mainSource = task === 'sdk_analysis'
    ? 'SDK 源码（TaskContext 的 chip_sdk_source）'
    : sdkAnalysisContractPath(chip);
  const skillDir = resolveSkillDir(skillName, worktree) ?? path.join(resolveBundledSkillsDir(), skillName);
  const wl = ['执行文档', `arch profile（${path.join(skillDir, 'arch')}）`, mainSource];
  if (findInCaseLayers(chip, worktree)) wl.push(`cases/${chip}/`);
  return wl;
}

/** 为 code-agent 节点生成 task prompt（skill 路径从 node.skill 直接读，不查 routing 表） */
export function codeAgentTaskPrompt(node: TaskNode, graph: TaskGraph, params: Record<string, unknown>): string {
  const worktree = currentWorktree();
  const hasSkill = Boolean(node.skill);
  const skillName = node.skill ?? '<节点未声明 skill，请在模板 JSON 中声明 skill 字段>';
  const resolvedSkillDir = hasSkill ? (resolveSkillDir(node.skill!, worktree) ?? path.join(resolveBundledSkillsDir(), node.skill!)) : '';
  const skillPath = hasSkill ? path.join(resolvedSkillDir, SKILL_ENTRY_FILE) : skillName;

  // TaskContext 真值：node.params（已渲染）覆盖 graph.params（TaskContext 快照）
  const tcAll: Record<string, unknown> = { ...(graph.params ?? {}), ...(params ?? {}) };
  const chip = safeChip(String(tcAll.chip ?? '<chip>'));
  const vendor = safeToken(String(tcAll.vendor ?? '<vendor>'), '<vendor>');

  const meta = CODE_AGENT_TASK_META[node.task];
  const taskRef = hasSkill ? extractTaskRef(worktree, skillPath, node.task) : null;
  const designDir = node.complexity === 'complex' ? `${CONDUCTOR_DIR}/runs/${graph.id}/${DESIGNS_DIR}/${designDirName(node)}/` : null;

  const L: string[] = [];
  L.push(`【任务】${node.task} —— ${node.name}`);

  // 输入：TaskContext + 上游产物 + 决策标量
  L.push('【输入】');
  L.push(`  TaskContext: ${taskContextLine(tcAll) || '（TaskContext 字段缺失——终止并回报，不要猜）'}`);
  if (node.task === 'sdk_analysis') {
    L.push(`  上游产物: 三层工程骨架（create_project 已建：device/soc/${vendor}/${chip}/ · device/board/${vendor}/）`);
  } else {
    L.push(`  上游产物: ${sdkAnalysisContractPath(chip)}（按 section 精确读）`);
  }
  if (designDir) L.push(`  设计方案: ${designDir}（complex 节点）`);
  if (meta && meta.scalars.length > 0) {
    const scalars = extractScalars(worktree, sdkAnalysisContractPath(chip), meta.scalars);
    const got = meta.scalars.filter((k) => scalars[k]);
    if (got.length > 0) {
      L.push(`  决策标量: ${got.map((k) => `${k.split('.').pop()}=${scalars[k]}`).join(' · ')}`);
    } else {
      L.push('  决策标量: （YAML 契约缺失或标量读不到——终止并回报，不要自行猜测模式）');
    }
  }

  // 目标
  if (meta) {
    L.push(`【目标】${meta.goal}`);
  }

  // 约束
  L.push('【约束】');
  L.push(`  信息源白名单: ${buildSourceWhitelist(worktree, node.task, chip, skillName).join(' · ')}`);
  L.push('  红线: 执行文档的步骤序列是唯一计划（不自创 / 不重排 / 不跳过）；判据不满足只走「失败 →」分支；架构差异值只查 arch profile');

  // 同芯片在库时 adaptation/configs 即执行文档
  const caseEntry = caseLibraryEntry(worktree, chip);
  if (caseEntry) {
    L.push(caseEntry);
  }

  // 执行文档指向
  if (!hasSkill) {
    L.push('【执行文档】（缺失——节点未声明 skill 字段，终止并回报，不要猜路径）');
  } else {
    const refLine = taskRef ? `${path.dirname(skillPath)}/${taskRef.ref}` : skillPath;
    L.push(`【执行文档】${refLine}（唯一权威${taskRef?.isRoutingHub ? '；模式路由入口——决策标量已给，按其路由表进入' : ''}）`);
  }
  return L.join('\n');
}

/** 案例库复用入口注入（双层案例库检索：用户层优先，内置基线兜底）。 */
export function caseLibraryEntry(worktree: string, chip: string): string {
  const safe = safeChip(chip);
  const platformFile = findInCaseLayers(path.join(safe, 'platforms', `${safe}.md`), worktree);
  if (!platformFile) {
    return '';
  }
  const chipCaseDir = path.dirname(path.dirname(platformFile));
  return `\n案例库（同芯片在库）: ${chipCaseDir} ——执行文档 = adaptation/（路径基准+最终配置与代码）+ configs/ 快照，经 platforms/${safe}.md「task 去向」表导航（行名=DAG 任务名；有/并入=已覆盖，照抄后过静态校验；⚠欠沉淀/缺行=走 skill 方法论现做）。`;
}

/** 案例检索协议行（B 链 T1·prompt 注入——确定性追加进每个 code-agent 委派，不靠自觉） */
export function caseLookupLine(chip: string): string {
  const c = safeChip(chip);
  const casesDir = resolveBundledCasesDir();
  return `\n失败第一动作（根因不自明的编译/链接/烧录/运行错误）: 优先通过 log_parser 自动检索双层案例库（或查阅 ${casesDir} 与用户持久化案例目录 ~/.dsh/deveco-device/cases/）。[SIG] 命中→症状核对→按「修复」段执行，修复后以案例「验证」段确认（verified_on 含 ${c} 时 R₀ 生效——省一轮验证回合）；测试判定与节点验证义务不因命中豁免；机械小错直接修不检索；未命中→走 skill 诊断决策树。`;
}

/** 工具链检查要点（仅本文件内部使用，不对外暴露） */
function envCheckHint(level: SystemLevel): string {
  if (level === 'L0') {
    return '检查 arm-none-eabi-gcc, openocd, hb, gn, ninja';
  }
  if (level === 'L1') {
    return '检查 arm-linux-gnueabi-gcc, hb, gn, ninja';
  }
  return '检查 gcc, make, hb, gn, ninja, hdc';
}

export function driverAdaptHint(level: string, driverType: unknown): string {
  if (level === 'L0') {
    return `直接寄存器 / 厂商 HAL（${driverType}）`;
  }
  if (level === 'L1') {
    return `部分驱动框架（${driverType}）`;
  }
  return `HDF 驱动框架（${driverType}）: HCS 配置 + 驱动注册 + 设备树`;
}

/** XTS RAM 档提示（优先按 TaskContext.solution_tier 路由，缺失时回退 ram_size）；split 供调用方决定是否附分镜像说明 */
function xtsRamHint(graph: TaskGraph): { text: string; split: boolean } {
  const tier = String(graph.params?.solution_tier ?? '').toLowerCase();
  const tierKb = SOLUTION_TIER_KB[tier] ?? 0;
  const ram = Number(graph.params?.ram_size ?? 0);
  // 用户显式选择的方案档位是适配基线：64K 芯片选 32K 方案时，XTS 也必须按 ≤32K 分镜像跑
  const effective = tierKb || ram;
  const label = tierKb
    ? `方案 ${tier.toUpperCase()}${ram && tierKb < ram ? `（芯片 RAM ${ram}K）` : ''}`
    : `RAM ${ram}K`;
  if (effective > 0 && effective <= XTS_SPLIT_RAM_KB_MAX) {
    return {
      split: true,
      text: `${label} ≤ ${XTS_SPLIT_RAM_KB_MAX}K 分镜像——分组方法与每轮流程 read ${skillDocPath(VALIDATE_SKILL, 'references', 'xts', 'xts-l0-32k.md')}`,
    };
  }
  return {
    split: false,
    text: `${label} ≥ ${XTS_SPLIT_RAM_KB_MAX}K 单镜像——RAM 布局与探针基线 read ${skillDocPath(VALIDATE_SKILL, 'references', 'xts', 'xts-l0-64k.md')}`,
  };
}

export function formatNodeLine(node: TaskNode, idx: number): string {
  const riskTag = isHighRisk(node.risk) ? ` [⚠${node.risk}]` : '';
  return `  ${idx}. [${node.id}] ${node.name} (${node.task} / ${node.executor})${riskTag}`;
}

export function formatStats(runId: string, name: string, stats: ProgressStats): string {
  return `run: ${runId} | ${name}
进度: ${(stats.completionRate * PERCENT).toFixed(RATE_DECIMALS)}% (done ${stats.done}/${stats.total}) | running ${stats.running} | reviewing ${stats.reviewing} | ready ${stats.ready} | failed ${stats.failed} | blocked ${stats.blocked}`;
}

export interface GateBlocks {
  gate2Ok: boolean
  gate3Missing: string[]
}

export interface PlanResult {
  node: TaskNode | null
  instruction: string
  gateBlocks: GateBlocks
  reconcile: { requeued: string[]; promoted: string[]; blockedKept: string[] }
  /**
   * 本次调用是否真的改动了 graph（reconcile 纠偏了中断残留状态）。
   * true → 调用方必须 saveGraph，否则纠偏结果丢失，下次调度重复纠偏。
   */
  mutated: boolean
}

/**
 * 规划下一步：reconcile（in-memory 纠偏）+ pickNext + 门2/门3 检查 + 组装执行指令。
 *
 * ⚠️ 名称保留为 plan*，但它**不是纯函数**：reconcileGraph 会就地修正 graph 的状态
 * （running→ready、pending→ready 等）。副作用范围仅限内存，不落盘——
 * transition running 与 saveGraph 仍由调用方负责。
 * 需要判断'是否该落盘'时读返回值 mutated，不要靠猜。
 */
export function planNextStep(graph: TaskGraph, worktree: string): PlanResult {
  const reconcile = reconcileGraph(graph);
  const gateBlocks: GateBlocks = { gate2Ok: graph.confirmed, gate3Missing: [] };
  const node = pickNext(graph);
  let instruction = '';
  if (node && node.complexity === 'complex') {
    const specFile = path.join(resolveRunDir(worktree, graph.id), DESIGNS_DIR, designDirName(node), DESIGN_SPEC_FILE);
    if (!fs.existsSync(specFile)) {
      gateBlocks.gate3Missing.push(node.id);
    }
  }
  if (node) {
    instruction = formatExecutionInstruction(node, graph);
  }
  // requeued/promoted 覆盖了 reconcileGraph 的两类状态改动；blockedKept 只是快照，不算改动
  const mutated = reconcile.requeued.length > 0 || reconcile.promoted.length > 0;
  return { node, instruction, gateBlocks, reconcile, mutated };
}

export function formatRequeueNotice(requeued: { id: string; task: string }[]): string {
  if (requeued.length === 0) {
    return '';
  }
  const items = requeued.map(n => `${n.id}(${n.task})`).join(' / ');
  return `⚠ 以下节点因中断被重排队，执行前先核对其 ledger/checkpoint 与预期产物；\n  已做完可直接 dispatch(action=complete, node_id=…) 跳过重做：\n  - ${items}`;
}
// H3-stopgap：跨节点修改回灌（无 schema 变更，纯只读扫描）

export interface DownstreamFix {
  downstreamId: string
  path: string
  summary: string
}

/** 从 ledger markdown 的'修改文件'表解析 {path, summary} 条目 */
function parseLedgerFiles(md: string): { path: string; summary: string }[] {
  const out: { path: string; summary: string }[] = [];
  for (const line of md.split('\n')) {
    // 表行：| path | action | summary | reason |
    const m = line.match(/^\s*\|\s*([^|]+?)\s*\|\s*([^|]*?)\s*\|\s*([^|]*?)\s*\|\s*([^|]*?)\s*\|\s*$/);
    if (!m) {
      continue;
    }
    const p = m[1].trim();
    if (!p || /文件路径|---/.test(p)) {
      continue;
    }
    out.push({ path: p, summary: m[3].trim() });
  }
  return out;
}

/** 图的传递后继（deps[].task 存的是前置节点 id） */
function transitiveSuccessors(graph: TaskGraph, nodeId: string): string[] {
  const visited = new Set<string>([nodeId]);
  const queue = [nodeId];
  const result: string[] = [];
  // 游标出队：queue 只增长不搬移，避免 Array.shift() 的 O(n) 位移
  for (let head = 0; head < queue.length; head += 1) {
    enqueueDirectSuccessors(graph, queue[head], result, queue, visited);
  }
  return result;
}

/** 把 cur 的直接后继（依赖 cur 的节点）加入结果与队列；visited 兼作去重集合，保持 O(n·m) */
function enqueueDirectSuccessors(
  graph: TaskGraph,
  cur: string,
  result: string[],
  queue: string[],
  visited: Set<string>,
): void {
  for (const [nid, node] of graph.nodes) {
    if (visited.has(nid)) {
      continue;
    }
    if (!dependsOnTask(node, cur)) {
      continue;
    }
    visited.add(nid);
    result.push(nid);
    queue.push(nid);
  }
}

/** node 是否依赖 taskId（任意依赖类型） */
function dependsOnTask(node: TaskNode, taskId: string): boolean {
  for (const d of node.deps ?? []) {
    if (d.task === taskId) {
      return true;
    }
  }
  return false;
}

/**
 * 收集下游节点对本节点产物的修改（rework 回灌用）。
 * - 读本节点 ledger '修改文件'表得产物路径集 P
 * - 扫下游 ledger，挑 path ∈ P 条目
 * - 下游 ledger 不存在 → 跳过（不报错）
 */
export function collectDownstreamFixes(worktree: string, graph: TaskGraph, node: TaskNode): DownstreamFix[] {
  const ownPaths = ownLedgerPaths(worktree, graph, node);
  if (ownPaths.size === 0) {
    return [];
  }

  const fixes: DownstreamFix[] = [];
  for (const did of transitiveSuccessors(graph, node.id)) {
    collectDownstreamNodeFixes(worktree, graph, did, ownPaths, fixes);
  }
  return fixes;
}

/** 本节点 ledger '修改文件'表中的产物路径集；ledger 缺失返回空集 */
function ownLedgerPaths(worktree: string, graph: TaskGraph, node: TaskNode): Set<string> {
  const ownLedger = nodeLedgerPath(worktree, graph.id, node.id, node.task);
  const md = readLedgerSafe(ownLedger);
  if (md === null) {
    return new Set();
  }
  const files = parseLedgerFiles(md);
  return new Set(files.map(f => f.path));
}

/** 读取 ledger：不存在或超过上限返回 null（回灌提示属增强信息，不因异常文件中断调度） */
function readLedgerSafe(file: string): string | null {
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size > LEDGER_MAX_BYTES) {
      return null;
    }
    return fs.readFileSync(file, TEXT_ENCODING);
  } catch {
    return null;
  }
}

/** 收集单个下游节点 ledger 中对本节点产物的修改 */
function collectDownstreamNodeFixes(
  worktree: string,
  graph: TaskGraph,
  did: string,
  ownPaths: Set<string>,
  fixes: DownstreamFix[],
): void {
  const dn = graph.nodes.get(did);
  if (!dn) {
    return;
  }
  // ledger 缺失（下游未执行）/ 超限 → 跳过，不报错
  const md = readLedgerSafe(nodeLedgerPath(worktree, graph.id, dn.id, dn.task));
  if (md === null) {
    return;
  }
  for (const e of parseLedgerFiles(md)) {
    if (ownPaths.has(e.path)) {
      fixes.push({ downstreamId: dn.id, path: e.path, summary: e.summary });
    }
  }
}

/** 渲染回灌提示（含操作约束三步） */
export function formatDownstreamFixHint(fixes: DownstreamFix[]): string {
  if (fixes.length === 0) {
    return '';
  }
  const lines: string[] = [];
  lines.push('🚨 下游修改回灌（重跑须保留，勿覆盖）：');
  for (const f of fixes) {
    lines.push(`  下游 ${f.downstreamId} 曾修改本节点产物 ${f.path}: ${f.summary}`);
  }
  lines.push('重跑操作约束：');
  lines.push('  1. 先 read 每个被下游修改过的文件（见上）');
  lines.push('  2. 只用 edit 定点修改需重做的部分');
  lines.push('  3. 禁止用 write 覆盖这些文件');
  return lines.join('\n');
}
