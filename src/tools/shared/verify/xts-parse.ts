import path from 'path';
import fs from 'fs';

export type TestCase = { name: string; result: 'pass' | 'fail' | 'skip' | 'error'; message?: string; duration?: number };
export type XtsParseResult = {
  total: number;
  passed: number;
  failed: number;
  skipped: number;
  cases: TestCase[];
  summary: string;
  /** L0 hctest：`Start to run test suite:` 次数 */
  suites?: number;
  /** L0 hctest：`N Tests M Failures K Ignored` 汇总行数（套件重跑 times>1 时会多于 suites） */
  suiteSummaries?: number;
  /** L0 hctest：`All the test suites finished!` 是否出现 */
  finished?: boolean;
};

/**
 * 解析 XTS 报告（供 oh_verify L4 复用）。
 * - 路径为文件：直接解析
 * - 路径为目录：自动挑选 summary/result/report 命名优先的报告文件
 * @returns ok=false 表示路径不存在或无报告文件
 */
export function parseXtsReport(absPath: string, level: 'L0' | 'L1L2'): {
  ok: boolean
  result?: XtsParseResult
  reportFile?: string
  error?: string
} {
  if (!fs.existsSync(absPath)) {
    return { ok: false, error: `路径 ${absPath} 不存在` };
  }

  let reportFile = absPath;
  if (fs.statSync(absPath).isDirectory()) {
    const candidates = fs.readdirSync(absPath)
      .filter((f) => /\.(xml|json|csv|log)$/i.test(f))
      .sort((a, b) => {
        const score = (f: string) => /summary/i.test(f) ? 0 : /result/i.test(f) ? 1 : /report/i.test(f) ? 2 : 3;
        return score(a) - score(b);
      });
    if (candidates.length === 0) {
      return { ok: false, error: `目录 ${absPath} 中未找到 .xml/.json/.csv/.log 文件` };
    }
    reportFile = path.join(absPath, candidates[0]);
  }

  const content = fs.readFileSync(reportFile, 'utf-8').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const ext = path.extname(reportFile).toLowerCase();

  let result: XtsParseResult;
  if (level === 'L0') {
    result = parseL0Log(content);
  } else if (ext === '.xml') {
    result = parseL1L2Xml(content);
  } else if (ext === '.json') {
    result = parseL1L2Json(content);
  } else {
    result = parseL0Log(content);
  }

  return { ok: true, result, reportFile };
}

function classifyResult(rawStatus: string): TestCase['result'] {
  // i 标志必须保留：L0 路径传入 toUpperCase 后的状态词（FAIL/SKIP），XML/JSON 路径传入 toLowerCase 后的值
  if (/fail|error/i.test(rawStatus)) {
    return 'fail';
  }
  if (/skip|ignore|notrun/i.test(rawStatus)) {
    return 'skip';
  }
  return 'pass';
}

function summarize(prefix: string, cases: TestCase[], emptyHint = '未匹配到用例'): XtsParseResult {
  let passed = 0;
  let failed = 0;
  let skipped = 0;
  for (const c of cases) {
    if (c.result === 'pass') {
      passed++;
    }
    else if (c.result === 'fail') {
      failed++;
    }
    else if (c.result === 'skip') {
      skipped++;
    }
  }
  const total = cases.length;
  const summary = total === 0
    ? `${prefix}: ${emptyHint}`
    : `${prefix}: ${total} 个用例，${passed} 通过，${failed} 失败，${skipped} 跳过`;
  return { total, passed, failed, skipped, cases, summary };
}

// L0: 从日志文本解析 XTS 结果
// hctest 链接 third_party/unity，实际日志格式为：
//   Start to run test suite:<Suite>            （hctest.c RunTestSuite）
//   <TestCaseName>:PASS | :FAIL: <msg> | :IGNORE
//   <N> Tests <M> Failures <K> Ignored  +  OK  （unity.c UnityEnd，每套件一次）
//   All the test suites finished!              （全部套件跑完）
// 兼容另一类 lite 运行器格式（OK /system/lib/xxx_test (case) 等），见 LEGACY_PATTERNS。
const ANSI_RE = /\x1b\[[0-9;]*m/g;
const SUITE_START_RE = /Start to run test suite:\s*(\S+)/;
// 用例行：`path/file.c:line:CaseName:PASS`（hctest 真实形态，名字前是 `:` 不是空白/斜杠）；
// FAIL 行带 `: 消息` 后缀（如 `...:FAIL: Expected Non-NULL`）。行尾锚定天然排除汇总行与交错噪声行
const UNITY_CASE_RE = /(?:^|[\s\/\\:])([A-Za-z_][A-Za-z0-9_]*):(PASS|FAIL|IGNORE)(?::\s*(.*))?$/;
const UNITY_SUMMARY_RE = /(\d+)\s+Tests\s+(\d+)\s+Failures\s+(\d+)\s+Ignored/;
const FINISH_RE = /All the test suites finished!/;

const LEGACY_PATTERNS = [
  /^(OK|PASS(?:ED)?)\s+.*?\(?([^()]+)\)?\s*$/,
  /^(FAIL(?:ED)?|ERROR)\s+.*?\(?([^()]+)\)?\s*$/,
  /^\[(PASS|FAIL|SKIP|ERROR)\]\s+(.+)$/,
  /^(PASSED)\s+(\S+)\s*$/,
  /^(FAILED)\s+(\S+)\s*$/,
];

export function parseL0Log(content: string): XtsParseResult {
  const cases: TestCase[] = [];
  const lines = content.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');

  let suites = 0;
  let suiteSummaries = 0;
  let finished = false;
  let sumTests = 0;
  let sumFailures = 0;
  let sumIgnored = 0;

  for (const raw of lines) {
    const line = raw.replace(ANSI_RE, '').trim();
    if (!line) {
      continue;
    }

    if (FINISH_RE.test(line)) {
      finished = true;
    }
    if (SUITE_START_RE.test(line)) {
      suites++;
    }

    const summary = UNITY_SUMMARY_RE.exec(line);
    if (summary) {
      suiteSummaries++;
      sumTests += parseInt(summary[1], 10);
      sumFailures += parseInt(summary[2], 10);
      sumIgnored += parseInt(summary[3], 10);
    }

    const unity = UNITY_CASE_RE.exec(line);
    if (unity) {
      const status = unity[2].toUpperCase();
      cases.push({
        name: unity[1],
        result: classifyResult(status),
        message: unity[3]?.trim() || undefined,
      });
      continue;
    }

    for (const pattern of LEGACY_PATTERNS) {
      const m = line.match(pattern);
      if (m) {
        const status = m[1].toUpperCase();
        cases.push({ name: m[2].trim(), result: classifyResult(status) });
        break;
      }
    }
  }

  // 计数权威：用例行与汇总行互为校验，不一致时信汇总（sumTests）——
  // 两个不一致来源都是"用例行不全"：环形缓冲截断丢行（保住汇总）或格式漂移漏匹配；
  // 汇总行是框架的权威账本（UnityEnd 输出）。两者都没有时按无用例行处理
  const haveSummaries = suiteSummaries > 0 && sumTests > 0;
  const casesMatchSum = haveSummaries && cases.length === sumTests;
  const fromCases = cases.length > 0 && (!haveSummaries || casesMatchSum);
  let passed = fromCases
    ? cases.filter((c) => c.result === 'pass').length
    : sumTests - sumFailures - sumIgnored;
  let failed = fromCases ? cases.filter((c) => c.result === 'fail').length : sumFailures;
  let skipped = fromCases ? cases.filter((c) => c.result === 'skip').length : sumIgnored;
  let total = fromCases ? cases.length : sumTests;

  const parts = [`${total} 个用例，${passed} 通过，${failed} 失败，${skipped} 跳过`];
  if (suites > 0 || suiteSummaries > 0) {
    parts.unshift(`${suites} 个套件 / ${suiteSummaries} 份汇总`);
  }
  if (suites > 0 || suiteSummaries > 0 || finished) {
    parts.push(finished ? '已跑完' : '未见完成标志');
  }
  const summary = total === 0 && suites === 0
    ? 'L0 日志解析完成: 未找到用例结果'
    : `L0 日志解析完成: ${parts.join('，')}`;

  return { total, passed, failed, skipped, cases, summary, suites, suiteSummaries, finished };
}

function parseTestsuiteFallback(content: string): XtsParseResult | null {
  const suiteTagMatch = content.match(/<testsuite\s+([^>]*)>/i);
  if (!suiteTagMatch) {
    return null;
  }
  const suiteAttrs = suiteTagMatch[1];
  const testsMatch = suiteAttrs.match(/tests\s*=\s*"(\d+)"/i);
  if (!testsMatch) {
    return null;
  }
  const total = parseInt(testsMatch[1], 10);
  const failuresMatch = suiteAttrs.match(/failures\s*=\s*"(\d+)"/i);
  const skippedMatch = suiteAttrs.match(/skipped\s*=\s*"(\d+)"/i);
  const failed = failuresMatch ? parseInt(failuresMatch[1], 10) : 0;
  const skipped = skippedMatch ? parseInt(skippedMatch[1], 10) : 0;
  const passed = Math.max(0, total - failed - skipped);
  const summary = `L1L2 XML 解析完成（testsuite 级统计）: ${total} 个用例，${passed} 通过，${failed} 失败，${skipped} 跳过`;
  return { total, passed, failed, skipped, cases: [], summary };
}

// L1L2: 从 XML 报告解析 XTS 结果
export function parseL1L2Xml(content: string): XtsParseResult {
  const cases: TestCase[] = [];
  const caseTagPattern = /<testcase\s+([^>]*)\/?>/gi;
  let match: RegExpExecArray | null;

  match = caseTagPattern.exec(content);
  while (match !== null) {
    const attrs = match[1];
    const nameMatch = attrs.match(/name\s*=\s*"([^"]*)"/i);
    if (!nameMatch) {
      match = caseTagPattern.exec(content);
      continue;
    }

    const name = nameMatch[1];
    const afterTag = content.slice(match.index! + match[0].length);
    const failChild = afterTag.match(/^\s*<(failure|error)[^>]*>([\s\S]*?)<\/(failure|error)>/i);
    const hasFailChild = /^\s*<(failure|error)[^>]*>/i.test(afterTag) && !/^\s*<\/(testcase|testsuite)[^>]*>/i.test(afterTag);

    const statusMatch = attrs.match(/(?:status|result)\s*=\s*"([^"]*)"/i);
    const rawStatus = (statusMatch?.[1] ?? (hasFailChild ? 'failed' : 'pass')).toLowerCase();
    const message = failChild?.[2]?.trim();

    cases.push({ name, result: classifyResult(rawStatus), message: message || undefined });
    match = caseTagPattern.exec(content);
  }

  if (cases.length === 0) {
    const fallback = parseTestsuiteFallback(content);
    if (fallback) {
      return fallback;
    }
  }

  return summarize('L1L2 XML 解析完成', cases);
}

function extractRawCases(root: Record<string, unknown>): Record<string, unknown>[] {
  if (Array.isArray(root.tests)) {
    return root.tests as Record<string, unknown>[];
  }
  if (Array.isArray(root.cases)) {
    return root.cases as Record<string, unknown>[];
  }
  if (Array.isArray(root.suites)) {
    const suites = root.suites as Record<string, unknown>[];
    const out: Record<string, unknown>[] = [];
    for (const suite of suites) {
      if (Array.isArray(suite.cases)) {
        out.push(...(suite.cases as Record<string, unknown>[]));
      }
    }
    return out;
  }
  return [];
}

function parseTestCase(tc: Record<string, unknown>): TestCase {
  const name = String(tc.name ?? tc.testName ?? tc.classname ?? 'unknown');
  const rawStatus = String(tc.result ?? tc.status ?? tc.state ?? 'pass').toLowerCase();
  return {
    name,
    result: classifyResult(rawStatus),
    message: (tc.message ?? tc.failure ?? tc.error) as string | undefined,
    duration: (tc.duration ?? tc.time) as number | undefined,
  };
}

// L1L2: 从 JSON 报告解析 XTS 结果
export function parseL1L2Json(content: string): XtsParseResult {
  const cases: TestCase[] = [];

  try {
    const data: unknown = JSON.parse(content);
    const root = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
    const rawCases = extractRawCases(root);
    for (const tc of rawCases) {
      cases.push(parseTestCase(tc));
    }
  } catch {
    // JSON 解析失败，返回空结果
  }

  return summarize('L1L2 JSON 解析完成', cases, '未匹配到用例或 JSON 格式不正确');
}
