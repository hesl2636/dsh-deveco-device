import {
  truncateOutput,
  persistLog,
  findCrashLines,
  type PersistStrategy,
  type TruncateMode,
} from './log_persist';
import { parseL0Log } from './verify/xts-parse';

/** V2 工具执行 context 类型 */
export type V2ToolContext = {
  sessionID?: string;
  agent?: string;
  messageID?: string;
  id?: string;
  signal?: AbortSignal;
  progress?: (opts: { status?: string }) => void;
};

/** 工具失败结果（各工具统一形状：title + 原文 + error 元数据） */
export function errorResult(
  message: string,
  title = 'conductor_dispatch 失败',
): { title: string; output: string; metadata: Record<string, unknown> } {
  return {
    title,
    output: message,
    metadata: { action: 'error', success: false, error: message },
  };
}

/** {title,output,metadata} → {content} 转换 */
export function toContent(r: { title?: string; output: string; metadata?: Record<string, unknown> }): { content: string } {
  let metaStr = '';
  if (r.metadata) {
    try { metaStr = JSON.stringify(r.metadata); } catch { metaStr = '[unserializable]'; }
  }
  const parts = [r.title, r.output, metaStr].filter(Boolean);
  return { content: parts.join('\n\n') };
}

export interface FlowContext {
  worktree: string
  start: number
  collectMs: number
  lineLimit: number | undefined
  truncateMode: TruncateMode
  persistStrategy: PersistStrategy
  /** UI 进度更新（metadata title——主会话 TUI 不渲染，仅子代理视图可见；勿作为用户唯一时序指引） */
  notify?: (title: string) => void
  /** TaskContext 芯片名（JLink device 默认值来源） */
  chip?: string
  /** 工具链前缀（从 TaskContext.toolchain 推导，如 arm-none-eabi- / riscv64-unknown-elf-）；RTT 地址解析 nm 工具用 */
  toolchainPrefix?: string
  /** RAM 基址（从 TaskContext.ram_base，RTT ramdump 默认地址用；缺省 0x20000000 为 ARM Cortex-M 典型 SRAM） */
  ramBase?: string
}

export interface LogResult {
  title: string
  output: string
  metadata: Record<string, unknown>
}

export function makeContext(
  args: {
    duration?: number
    lines?: number
    truncate?: string
    persist?: string
  },
  worktree: string,
  start: number,
  notify?: (title: string) => void,
  chip?: string,
  toolchainPrefix?: string,
  ramBase?: string,
): FlowContext {
  return {
    worktree,
    start,
    collectMs: args.duration ?? 5000,
    lineLimit: args.lines,
    truncateMode: (args.truncate as TruncateMode) ?? 'tail',
    persistStrategy: (args.persist as PersistStrategy) ?? 'auto',
    notify,
    chip,
    toolchainPrefix,
    ramBase,
  };
}

const SOURCE_LABEL: Record<string, string> = {
  serial: '串口',
  rtt: 'RTT',
};

/** tail 截断时附带的开头上下文行数——启动特征（B1/K1/T1）是判定要点，仅看尾部判不了 */
const HEAD_CONTEXT_LINES = 6;

/** 展示净化（只影响返回值，不影响统计/落盘）：
 *  1) 过滤传输层噪声：RTTClient banner 与断连重连打点（`###RTT Client:` 行）；
 *     stopOn 命中后 JLinkExe 退出导致的 `Connection lost` 是正常收尾，不是板子故障
 *  2) stopOn 命中后截到完成标志：目标已完成，之后的拖尾（SAMGR 消息超时/噪声）无判定价值 */
export function cleanDisplayText(output: string, extra?: Record<string, unknown>): string {
  const lines = output.split('\n');
  const kept: string[] = [];

  // 截断用的完成标志取自调用方传入的 stopOn 真值（extra.stopOn），不在本通用路径里写死某类日志的字符串
  const stopOn = typeof extra?.stopOn === 'string' && extra.stopOn && extra.stoppedOnKeyword === true
    ? extra.stopOn
    : null;

  for (const line of lines) {
    if (line.includes('###RTT Client:')) {
      continue; // 传输层 banner / 断连打点
    }
    kept.push(line);
    if (stopOn && line.includes(stopOn)) {
      break; // 完成标志后的拖尾不进展示
    }
  }

  // 连续空行合一（RTTClient 的 \r\n 转换残留）
  const compact: string[] = [];
  for (const line of kept) {
    if (!line.trim() && compact.length > 0 && !compact[compact.length - 1].trim()) {
      continue;
    }
    compact.push(line);
  }
  return compact.join('\n').replace(/\r/g, '').trimEnd();
}

function buildEmptyResult(
  source: string,
  portOrPath: string,
  duration: number,
  extra?: Record<string, unknown>,
): { title: string; output: string; metadata: Record<string, unknown> } {
  return {
    title: `${SOURCE_LABEL[source] ?? source} 日志 (0 行)`,
    output: '未采集到日志输出\n请确认开发板已连接且正在输出日志',
    metadata: {
      lineCount: 0,
      duration,
      [source === 'serial' ? 'port' : 'logFile']: portOrPath,
      success: false,
      error: 'no_output',
      ...extra,
    },
  };
}

function buildCrashFooter(output: string): { footer: string; crashCount: number } {
  // 崩溃指纹命中行内联呈现（警告行优先协议）：只追加到采集输出，落盘文件保持原始日志。
  // 采集结果即自含警告提示，无需二次调 log_parser；修复方向查 pitfalls.md（此处只出事实）。
  const crashLines = findCrashLines(output);
  if (crashLines.length === 0) {
    return { footer: '', crashCount: 0 };
  }
  const shown = crashLines.slice(0, 8);
  const more = crashLines.length - shown.length;
  const footer = `\n\n━━━ ⚠ 崩溃指纹命中（警告行优先——先看这些行，修复方向查 pitfalls.md 运行时段）━━━\n` +
    shown.map((c) => `  L${c.lineNo}: ${c.line.slice(0, 120)}`).join('\n') +
    (more > 0 ? `\n  …另 ${more} 行命中` : '');
  return { footer, crashCount: crashLines.length };
}

export function finalizeOutput(
  rawOutput: string,
  source: string,
  portOrPath: string,
  ctx: FlowContext,
  tag?: string,
  extra?: Record<string, unknown>,
): { title: string; output: string; metadata: Record<string, unknown> } {
  const duration = Date.now() - ctx.start;
  const output = rawOutput.trim();

  if (!output) {
    return buildEmptyResult(source, portOrPath, duration, extra);
  }

  // 展示净化：传输层噪声（RTTClient banner / 断连重连打点）与完成标志后的拖尾
  // 不进返回值——统计（parseL0Log）与落盘（persistLog）仍用原文，采集语义不变
  const display = cleanDisplayText(output, extra);

  const truncated = truncateOutput(display, ctx.lineLimit, ctx.truncateMode, HEAD_CONTEXT_LINES);
  const lineCount = truncated.split('\n').length;

  // 落盘全文：truncated 只用于返回值展示（lines 截断不影响计数与档案完整性）
  const persistResult = persistLog(output, {
    worktree: ctx.worktree,
    source,
    tag,
    persist: ctx.persistStrategy,
  });

  // 崩溃统计按全文（output）：展示层 lines 截断只影响可读性，统计若基于截断文本，
  // 出现在被省略中段的崩溃会漏计——与"落盘全文/统计按全文"的口径保持一致
  let { footer, crashCount } = buildCrashFooter(output);

  // XTS 统计（Unity 日志格式）：按未截断全文计数，避免 lines 截断影响判定。
  // 仅 XTS 日志附带；期望套件/用例数随 OH 版本变化，由调用方按 validate skill 基线表核对。
  // 快筛门控：无套件/汇总/完成标志/行首 PASS|FAIL 任何特征的日志跳过全文正则扫描——
  // 大日志省一遍解析，也避免业务行 `foo:IGNORE` 被误计为用例污染 xtsMeta
  const XTS_QUICK_RE = /Start to run test suite:|All the test suites finished!|\d+\s+Tests\s+\d+\s+Failures|^(?:OK|PASS(?:ED)?|FAIL)\b/m;
  const xts = XTS_QUICK_RE.test(rawOutput) ? parseL0Log(rawOutput) : undefined;
  const isXtsLog = xts !== undefined && ((xts.suites ?? 0) > 0 || (xts.suiteSummaries ?? 0) > 0 || xts.total > 0);
  const failedCases = xts ? xts.cases.filter((c) => c.result === 'fail').map((c) => c.name) : [];
  let xtsMeta: Record<string, unknown> | undefined;
  if (isXtsLog) {
    xtsMeta = {
      suites: xts.suites ?? 0,
      suiteSummaries: xts.suiteSummaries ?? 0,
      total: xts.total,
      passed: xts.passed,
      failed: xts.failed,
      ignored: xts.skipped,
      finished: xts.finished ?? false,
      failedCases: failedCases.slice(0, 10),
    };
    footer += `\n\n━━━ XTS 统计（hctest/Unity 日志解析，全文计数）━━━\n` +
      `  套件 ${xtsMeta.suites} / 汇总行 ${xtsMeta.suiteSummaries} / 用例 ${xts.total}` +
      `（PASS ${xts.passed}, FAIL ${xts.failed}, IGNORE ${xts.skipped}）/ ` +
      `完成标志 ${xts.finished ? '✓' : '✗ 未见 All the test suites finished!'}` +
      (failedCases.length > 0
        ? `\n  失败用例: ${failedCases.slice(0, 10).join(', ')}${failedCases.length > 10 ? ` …另 ${failedCases.length - 10} 条` : ''}`
        : '')
      // 双口径提示：计数按汇总行（权威账本），清单按用例行——环形缓冲截断丢行时两者背离，
      // 不标注会被误读为"无失败用例"
      + (xts.cases.length !== xts.total
        ? `\n  ⚠ 用例行 ${xts.cases.length} ≠ 汇总计数 ${xts.total}（已按汇总计数；失败清单可能因日志截断缺失）`
        : '')
      + (xts.failed > 0 && failedCases.length === 0
        ? '\n  ⚠ FAIL > 0 但未解析出失败用例行——日志可能被截断，请核对完整日志'
        : '');
  }

  const titleSuffix = persistResult?.importance === 'important'
    ? ` ⚠ ${persistResult.reason}`
    : '';

  return {
    title: `${SOURCE_LABEL[source] ?? source} 日志 (${lineCount} 行)${titleSuffix}`,
    output: truncated + footer,
    metadata: {
      lineCount,
      duration,
      logPath: persistResult?.logPath,
      importance: persistResult?.importance ?? 'normal',
      importanceReason: persistResult?.reason,
      crashHitCount: crashCount,
      source,
      [source === 'serial' ? 'port' : 'logFile']: portOrPath,
      success: true,
      ...(xtsMeta ? { xts: xtsMeta } : {}),
      ...extra,
    },
  };
}
