import fs from 'fs';
import path from 'path';

const CRASH_KEYWORDS = [
  'HardFault',
  'BusFault',
  'MemManage',
  'UsageFault',
  'CFSR',
  'HFSR',
  'PSP',
  'Lockup',
  'LOS_Panic',
  'ASSERT',
  '__stack_chk_fail',
  'BackTrace',
  // L0 运行时指纹（实测原文形态；includes 大小写敏感，与 log_parser L0 格式/pitfalls.md 运行时段同源）
  'stack overflow',
  'memory check error',
  'is out of legal mem range',
  'CACACACA',
];

const XTS_PASS_KEYWORDS = [
  'All the test suites finished!',
];

const XTS_FAIL_KEYWORDS = [
  ':FAIL',
  'Tests ',
  'Failures',
  'test suite failed',
];

const BOOT_MILESTONES = [
  'Board init done',
  'Entering scheduler',
  'SystemInit',
];

export type LogImportance = 'important' | 'normal';
export type PersistStrategy = 'auto' | 'always' | 'never';
export type TruncateMode = 'head' | 'tail' | 'all';

export interface PersistOptions {
  worktree: string
  source: string
  tag?: string
  persist: PersistStrategy
  importanceOverride?: LogImportance
}

export interface PersistResult {
  logPath: string
  importance: LogImportance
  reason: string
}

export interface CrashLine {
  line: string
  lineNo: number
  keywords: string[]
}

/**
 * 扫描日志内容中命中崩溃指纹关键词的行（警告行优先协议的事实提取层）。
 * 关键词与 classifyLog 的 CRASH_KEYWORDS 同源；只出事实（行号+原文），不做诊断。
 * 供采集工具（finalizeOutput）内联呈现——落盘文件保持原始日志，不掺入扫描结果。
 */
export function findCrashLines(content: string, maxLines = 20): CrashLine[] {
  const hits: CrashLine[] = [];
  const lines = content.split('\n');
  for (let i = 0; i < lines.length && hits.length < maxLines; i++) {
    const kws = CRASH_KEYWORDS.filter((kw) => lines[i].includes(kw));
    if (kws.length > 0) {
      hits.push({ line: lines[i], lineNo: i + 1, keywords: kws });
    }
  }
  return hits;
}

export function classifyLog(content: string): { importance: LogImportance; reason: string } {
  for (const kw of CRASH_KEYWORDS) {
    if (content.includes(kw)) {
      return { importance: 'important', reason: `crash_keyword: ${kw}` };
    }
  }
  for (const kw of XTS_PASS_KEYWORDS) {
    if (content.includes(kw)) {
      return { importance: 'important', reason: `xts_milestone: ${kw}` };
    }
  }
  for (const kw of XTS_FAIL_KEYWORDS) {
    if (content.includes(kw)) {
      return { importance: 'important', reason: `xts_failure: ${kw}` };
    }
  }

  const missingMilestones = BOOT_MILESTONES.filter((m) => !content.includes(m));
  if (missingMilestones.length >= 2 && content.length > 50) {
    return {
      importance: 'important',
      reason: `boot_anomaly: missing ${missingMilestones.join(',')}`,
    };
  }

  return { importance: 'normal', reason: '' };
}

const MAX_NORMAL_LOGS = 20;
const MAX_IMPORTANT_LOGS = 50;

function deleteExcessLogs(files: { name: string; path: string; mtime: number }[], maxFiles: number): void {
  for (let i = maxFiles; i < files.length; i++) {
    try {
      fs.unlinkSync(files[i].path);
    } catch {
      /* ignore */
    }
  }
}

function cleanupOldLogs(dir: string, maxFiles: number): void {
  try {
    const files = fs
      .readdirSync(dir)
      .filter((f) => f.endsWith('.log'))
      .map((f) => ({
        name: f,
        path: path.join(dir, f),
        mtime: fs.statSync(path.join(dir, f)).mtimeMs,
      }))
      .sort((a, b) => b.mtime - a.mtime);

    if (files.length > maxFiles) {
      deleteExcessLogs(files, maxFiles);
    }
  } catch {
    /* ignore */
  }
}

export function persistLog(content: string, opts: PersistOptions): PersistResult | null {
  const { worktree, source, tag, persist, importanceOverride } = opts;

  if (persist === 'never') {
    return null;
  }

  let importance: LogImportance = 'normal';
  let reason = '';

  if (importanceOverride) {
    importance = importanceOverride;
    reason = 'manual_override';
  } else if (persist === 'always') {
    importance = 'normal';
    reason = 'persist_always';
  } else {
    const classification = classifyLog(content);
    importance = classification.importance;
    reason = classification.reason;
  }

  const baseDir = path.join(worktree, 'out', 'logs');
  const targetDir = importance === 'important'
    ? path.join(baseDir, 'important')
    : baseDir;

  fs.mkdirSync(targetDir, { recursive: true });

  const ts = Date.now();
  const tagPart = tag ? `${tag}_` : '';
  const prefix = `${source}_${tagPart}`;
  const fileName = `${prefix}${ts}.log`;
  const logPath = path.join(targetDir, fileName);

  fs.writeFileSync(logPath, content);

  if (importance === 'important') {
    cleanupOldLogs(targetDir, MAX_IMPORTANT_LOGS);
  } else {
    cleanupOldLogs(targetDir, MAX_NORMAL_LOGS);
  }

  const latestPath = path.join(baseDir, 'latest.log');
  try {
    fs.copyFileSync(logPath, latestPath);
  } catch {
    /* ignore */
  }

  return { logPath, importance, reason };
}

const DEFAULT_LINE_LIMIT = 60;

export function truncateOutput(
  output: string,
  lineLimit: number | undefined,
  mode: TruncateMode = 'tail',
  headContextLines: number = 0,
): string {
  // lines 缺省也给 60 行 tail（流水账不再全文铺开；全文归档走 persist，展示只留判定要点）
  const limit = lineLimit ?? DEFAULT_LINE_LIMIT;
  const allLines = output.split('\n');
  if (allLines.length <= limit) {
    return output;
  }

  switch (mode) {
    case 'head':
      return allLines.slice(0, limit).join('\n');
    case 'all':
      return output; // 显式 all = 用户要全文（配合 lines 控制其他场景）
    case 'tail':
    default: {
      const tail = allLines.slice(-limit);
      if (headContextLines <= 0) {
        return tail.join('\n');
      }
      // 头尾兼给：开头几行是启动特征（判定要点），……省略中段，尾部给足
      const head = allLines.slice(0, headContextLines);
      const omitted = Math.max(0, allLines.length - limit - headContextLines);
      return [...head, `…（省略 ${omitted} 行）`, ...tail].join('\n');
    }
  }
}
