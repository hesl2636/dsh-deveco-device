import path from 'path';
import { toContent, type V2ToolContext } from './shared/result';
import fs from 'fs';
import { resolveWorktree } from '../conductor/core/paths';
import { stripAnsi, parseCompileLog, type CompileError } from './shared/log_clean';
import { lookupCases, formatCaseHits } from './shared/case-lookup';

type StackFrame = { index: number; pc: string; symbol?: string; offset?: string; module?: string };
type RuntimeEvent = { timestamp?: string; tag: string; level: string; message: string };

interface LogParserArgs {
  logPath: string;
  type: 'compile' | 'runtime' | 'crash';
}

export function createTool(location: string) {
  return {
    name: 'log_parser',
    description: `结构化解析芯片适配中的编译日志、运行日志、崩溃栈。
- compile: 解析 hb build / ninja 编译日志，提取错误文件:行号、错误码、错误信息；**解析到错误时自动检索案例库（[SIG] 命中附进输出——覆盖面=compile 型；runtime/XTS 的 T1 检索由 agent 协议行承载）**
- runtime: 解析 hilog / dmesg 运行日志，提取关键事件、异常标签、时间线
- crash: 解析崩溃栈 / 串口日志，提取栈帧、符号、寄存器、故障地址
配合 oh_compile 失败后自动调用，也支持手动传入日志路径解析。`,
    input: {
      type: 'object' as const,
      properties: {
        logPath: { type: 'string', description: '日志文件路径，相对工程 worktree 解析。如 out/oh_compile.log、out/crash.log' },
        type: { type: 'string', enum: ['compile', 'runtime', 'crash'], description: '日志类型: compile=编译日志, runtime=运行日志(hilog/dmesg), crash=崩溃栈/串口日志' },
      },
      required: ['logPath', 'type'],
      additionalProperties: false,
    },
    async execute(args: LogParserArgs, context: V2ToolContext) {
      const worktree = resolveWorktree({ directory: location });
      const absLogPath = resolveAbsLogPath(worktree, args.logPath);

      const pathError = checkLogPath(absLogPath, args);
      if (pathError) {
        return toContent(pathError);
      }

      const content = stripAnsi(fs.readFileSync(absLogPath, 'utf-8')).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
      const result = parseLogByType(content, args.type);

      const { caseHits, sigBlock } = await lookupCompileCases(worktree, args.type, result);
      const output = formatLogOutput(result, sigBlock);

      return toContent({
        title: `日志解析 [${args.type}]: ${path.basename(args.logPath)}`,
        output,
        metadata: buildLogMetadata(args, result, caseHits),
      });
    },
  };
}

function resolveAbsLogPath(worktree: string, logPath: string): string {
  if (path.isAbsolute(logPath)) {
    return logPath;
  }
  return path.join(worktree, logPath);
}

function checkLogPath(
  absLogPath: string,
  args: { logPath: string; type: string },
): { title: string; output: string; metadata: Record<string, unknown> } | null {
  if (fs.existsSync(absLogPath)) {
    return null;
  }
  return {
    title: `日志解析失败: 文件不存在`,
    output: `路径 ${args.logPath} 不存在`,
    metadata: {
      logPath: args.logPath,
      type: args.type,
      success: false,
      error: 'file not found',
    },
  };
}

function parseLogByType(
  content: string,
  type: string,
): { errors?: CompileError[]; events?: RuntimeEvent[]; stack?: StackFrame[]; registers?: Record<string, string>; summary: string } {
  switch (type) {
    case 'compile':
      return parseCompileLog(content);
    case 'runtime':
      return parseRuntimeLog(content);
    case 'crash':
      return parseCrashLog(content);
    default:
      return { summary: '未知日志类型' };
  }
}

async function lookupCompileCases(
  worktree: string,
  type: string,
  result: { errors?: CompileError[] },
): Promise<{ caseHits: string[]; sigBlock: string }> {
  // T1·compile 型自动检索：错误在手时直接查库（B 链工具级强制——不靠 agent 记得）
  if (type !== 'compile' || !result.errors) {
    return { caseHits: [], sigBlock: '' };
  }
  const firstError = result.errors.find((e) => e.severity.includes('error'));
  if (!firstError) {
    return { caseHits: [], sigBlock: '' };
  }
  const lookup = await lookupCases(worktree, detectChip(worktree), firstError.message);
  if (!lookup.ran || lookup.hits.length === 0) {
    return { caseHits: [], sigBlock: '' };
  }
  const caseHits = lookup.hits.map((h) => h.file);
  const sigBlock = `\n\n[SIG] 案例库命中 ${lookup.hits.length} 条（读命中文件按「修复」段执行，修复后以案例「验证」段 grep 确认——verified_on 含本芯片时 R₀ 生效）:\n${formatCaseHits(lookup.hits)}`;
  return { caseHits, sigBlock };
}

function formatLogOutput(
  result: { errors?: CompileError[]; events?: RuntimeEvent[]; stack?: StackFrame[]; summary: string },
  sigBlock: string,
): string {
  let output = result.summary;
  if (sigBlock) {
    output += sigBlock;
  }
  if (result.errors && result.errors.length > 0) {
    output += `\n\n错误明细 (${result.errors.length}):\n` + result.errors
      .slice(0, 20)
      .map((e) => `  ${e.severity}: ${e.file}${e.line ? `:${e.line}` : ''} ${e.message}`)
      .join('\n');
  }
  if (result.stack && result.stack.length > 0) {
    output += `\n\n崩溃栈 (${result.stack.length}):\n` + result.stack
      .map((f) => `  #${f.index} ${f.pc} ${f.symbol ?? '???'} ${f.module ?? ''}`)
      .join('\n');
  }
  if (result.events && result.events.length > 0) {
    output += `\n\n关键事件 (${result.events.length}):\n` + result.events
      .slice(0, 20)
      .map((e) => `  [${e.level}] ${e.tag}: ${e.message}`)
      .join('\n');
  }
  return output;
}

function buildLogMetadata(
  args: { logPath: string; type: string },
  result: { errors?: CompileError[]; events?: RuntimeEvent[]; stack?: StackFrame[]; registers?: Record<string, string>; summary: string },
  caseHits: string[],
): {
  logPath: string;
  type: string;
  errors: CompileError[];
  events: RuntimeEvent[];
  stack: StackFrame[];
  registers: Record<string, string>;
  summary: string;
  case_hits: string[];
  errorCount: number;
  eventCount: number;
  stackCount: number;
  success: boolean;
} {
  return {
    logPath: args.logPath,
    type: args.type,
    errors: result.errors ?? [],
    events: result.events ?? [],
    stack: result.stack ?? [],
    registers: result.registers ?? {},
    summary: result.summary,
    case_hits: caseHits,
    errorCount: result.errors?.length ?? 0,
    eventCount: result.events?.length ?? 0,
    stackCount: result.stack?.length ?? 0,
    success: true,
  };
}

// ============================================================
// 从工作区 PROJECT.md frontmatter 读 chip（无则跨芯片全库检索）
// ============================================================
function detectChip(worktree: string): string | undefined {
  try {
    const p = path.join(worktree, 'PROJECT.md');
    if (!fs.existsSync(p)) {
      return undefined;
    }
    const m = fs.readFileSync(p, 'utf-8').match(/^chip:\s*(\S+)/m);
    return m?.[1];
  } catch {
    return undefined;
  }
}
// 编译日志解析：parseCompileLog 已移至 ./shared/log_clean（与 oh_compile 共用，可独立单测）

// ============================================================
// 运行日志解析（hilog / dmesg / L0 原始串口日志）
// ============================================================
function parseRuntimeLog(content: string): { events: RuntimeEvent[]; summary: string } {
  const events: RuntimeEvent[] = [];
  const lines = content.split('\n');

  // hilog 格式（多版本兼容）:
  //   01-01 00:00:00.123  1234  5678 I tag/message
  //   01-01 00:00:00.123 1234 5678 I tag/message
  //   I tag: message （简短格式）
  // dmesg 格式: [ 0.000000] tag: message
  // L0 原始串口日志（hilog_lite/LOS dump 方括号风格）:
  //   [ERR][Tag]message / [W][Tag]message / [I][Tag]message
  const hilogPattern = /^(?:\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}\.\d+\s+)?\d*\s*\d*\s*([FEDAWI])\s+([^/\s]+)[/:]\s*(.+)$/;
  const dmesgPattern = /^\[\s*[\d.]+\]\s+(.+)$/;
  // L0: [E]/[ERR]、[F]/[FATAL]、[W]/[WARN]、[I]/[INFO]、[D]/[DEBUG] + 第二层方括号 tag
  const l0Pattern = /^\[([FEWID])(?:RR|ATAL|ARN|NFO|EBUG)?\]\[([^\]]+)\]\s*(.+)$/;

  for (const line of lines) {
    const hm = line.match(hilogPattern);
    if (hm) {
      const level = hm[1];
      const tag = hm[2].trim();
      const message = hm[3];
      // 只提取 E(error)/F(fatal) 级别或包含关键词的事件
      if (/[EF]/.test(level) || /crash|panic|exception|fault|error|fail/i.test(message)) {
        events.push({ tag, level, message });
      }
      continue;
    }

    // L0 方括号风格：警告行优先协议的事实提取层（修复方向查 pitfalls.md，此处只出事实）
    const lm = line.match(l0Pattern);
    if (lm) {
      const level = lm[1];
      const tag = lm[2].trim();
      const message = lm[3].trim();
      if (/[EF]/.test(level) || /crash|panic|exception|fault|error|fail/i.test(message)) {
        events.push({ tag, level, message });
      }
      continue;
    }

    const dm = line.match(dmesgPattern);
    if (dm) {
      const msg = dm[1];
      if (/panic|crash|oops|bug|fault|error|fail/i.test(msg)) {
        events.push({ tag: 'dmesg', level: 'E', message: msg });
      }
    }
  }

  const summary = events.length === 0
    ? '运行日志解析完成: 未发现异常事件'
    : `运行日志解析完成: 发现 ${events.length} 个异常事件（含 ${events.filter((e) => /[EF]/.test(e.level)).length} 个严重级别）`;

  return { events, summary };
}

// 崩溃栈解析
function parseCrashLog(content: string): { stack: StackFrame[]; registers: Record<string, string>; summary: string } {
  const stack: StackFrame[] = [];
  const registers: Record<string, string> = {};
  const lines = content.split('\n');

  // 匹配栈帧格式（多版本兼容）:
  //   #0 pc 00000000abcdef00 /system/lib/libxxx.so (symbol+0x123)
  //   #00 00000000abcdef00 /system/lib/libxxx.so
  //   #0 pc 0xabcdef00  /system/lib/libxxx.so (symbol+0x123)
  //   #0 00000000abcdef00 /system/lib/libxxx.so
  const framePattern = /^#(\d+)\s+(?:pc\s+)?(0x[0-9a-fA-F]+|[0-9a-fA-F]{6,})\s+([^\s]+)(?:\s+\(([^+]+)\+?(0x[0-9a-fA-F]+|[0-9a-fA-F]+)?\))?/;

  // 匹配寄存器格式:
  // pc : 0x00000000abcdef00
  // lr : 0x0000000012345678
  // x0 : 0x0000000000000001
  const regPattern = /^(\w+)\s*:\s*(0x[0-9a-fA-F]+)/;

  // 匹配 panic / fault 信息
  let panicMsg = '';

  for (const line of lines) {
    const fm = line.match(framePattern);
    if (fm) {
      stack.push({
        index: parseInt(fm[1], 10),
        pc: fm[2],
        module: fm[3],
        symbol: fm[4],
        offset: fm[5],
      });
      continue;
    }

    const rm = line.match(regPattern);
    if (rm) {
      registers[rm[1]] = rm[2];
      continue;
    }

    // panic 信息
    if (/kernel panic|Oops|Unable to handle|Call trace/i.test(line)) {
      panicMsg = line.trim();
    }
  }

  let summary = `崩溃栈解析完成: ${stack.length} 个栈帧，${Object.keys(registers).length} 个寄存器`;
  if (panicMsg) {
    summary += `\n故障信息: ${panicMsg}`;
  }

  return { stack, registers, summary };
}
