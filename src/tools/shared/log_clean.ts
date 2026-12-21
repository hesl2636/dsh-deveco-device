/**
 * 编译日志清洗与错误提取共享纯函数。
 * log_parser（compile 类型）与 oh_compile（结构化摘要）共用，避免二者分歧。
 */

export type CompileError = {
  file: string
  line?: number
  column?: number
  severity: string
  code?: string
  message: string
};

export type GroupedError = {
  message: string
  files: string[]
  count: number
  sample: string
};

const ERROR_PATTERN = /^(.+?):(\d+):(?:(\d+):)?\s*(error|fatal error|warning):\s*(.+)$/;
const FAILED_PATTERN = /^FAILED:\s*(.+)$/;
// 无 ^ 锚点：链接器行带工具链路径前缀（/usr/lib/.../ld: 或 arm-none-eabi-ld:），行首非 ld
// 在 extractErrorLines 中位于 errorPattern/failedPattern 之后（continue），故 : error: 不会误吞 GCC 行
const STANDALONE_ERROR_RE = /^error:|:\s*error:|undefined reference to\b|ERROR at\s+\/\//;
const GN_PARSE_RE = /^ERROR at (\/\/[^:]+):(\d+):(\d+):\s*(.+)$/;

/** 剥 ANSI 转义序列（SGR 及其他 CSI） */
export function stripAnsi(s: string): string {
  return s.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');
}

/**
 * 剥 OHOS 严重级前缀 + 单个源标签（[NINJA]/[GN]/[HB] 等）。
 * gm：g=全局所有匹配；m=^ 匹配每行首（H5 对整段多行日志调用时每行均剥，
 * 否则 file 字段被 [OHOS ERROR] [NINJA] 前缀污染）。
 */
export function stripOhosPrefix(s: string): string {
  return s.replace(/^\[(?:OHOS (?:ERROR|WARNING|INFO))\]\s*(?:\[[A-Z]+\]\s*)?/gm, '');
}

/** 从已剥 ANSI+前缀的内容提取全部 error/warning 行 */
export function extractErrorLines(content: string): CompileError[] {
  const errors: CompileError[] = [];
  for (const line of content.split('\n')) {
    const m = line.match(ERROR_PATTERN);
    if (m) {
      errors.push({
        file: m[1],
        line: parseInt(m[2], 10),
        column: m[3] ? parseInt(m[3], 10) : undefined,
        severity: m[4],
        message: m[5],
      });
      continue;
    }
    const fm = line.match(FAILED_PATTERN);
    if (fm) {
      errors.push({ file: fm[1], severity: 'error', message: `编译失败: ${fm[1]}` });
      continue;
    }
    if (STANDALONE_ERROR_RE.test(line)) {
      const gm = line.match(GN_PARSE_RE);
      if (gm) {
        errors.push({
          file: gm[1],
          line: parseInt(gm[2], 10),
          column: parseInt(gm[3], 10),
          severity: 'error',
          message: gm[4],
        });
        continue;
      }
      errors.push({ file: 'unknown', severity: 'error', message: line });
    }
  }
  return errors;
}

/**
 * 编译日志解析：剥 ANSI + OHOS/源标签前缀 → 提取 error/warning → 汇总 summary。
 * 内部含 stripAnsi（自洽：测试/直接调用可传带 ANSI 原始日志；execute 预剥后幂等）。
 */
export function parseCompileLog(content: string): { errors: CompileError[]; summary: string } {
  const errors = extractErrorLines(stripOhosPrefix(stripAnsi(content)));
  const errorOnly = errors.filter((e) => e.severity.includes('error'));
  const warningCount = errors.filter((e) => e.severity === 'warning').length;
  const summary = errorOnly.length === 0
    ? `编译日志解析完成: 无错误，${warningCount} 个警告`
    : `编译日志解析完成: ${errorOnly.length} 个错误，${warningCount} 个警告`;
  return { errors, summary };
}

/**
 * 结构化编译错误摘要：前 N 个 FAILED target + 按错误消息去重的 error 组。
 * 供 oh_compile 失败分支调用，喂给 build-fix。
 */
export function summarizeCompileErrors(rawLog: string): { failedTargets: string[]; errors: GroupedError[] } {
  const cleaned = stripOhosPrefix(stripAnsi(rawLog));
  const errs = extractErrorLines(cleaned);

  // FAILED targets（去重，取路径末段，≤10）
  const seen = new Set<string>();
  const failedTargets: string[] = [];
  for (const e of errs) {
    if (!e.message.startsWith('编译失败:')) {
      continue;
    }
    const t = (e.file || '').split('/').pop() || e.file || '';
    if (t && !seen.has(t)) {
      seen.add(t);
      failedTargets.push(t);
    }
    if (failedTargets.length >= 10) {
      break;
    }
  }

  // 按消息去重（undefined reference 取该短语为 key），≤20 组
  const groups = new Map<string, GroupedError>();
  for (const e of errs) {
    if (e.message.startsWith('编译失败:')) {
      continue;
    }
    if (!e.severity.includes('error')) {
      continue;
    }
    let key = e.message;
    const ur = e.message.match(/undefined reference to '[^']+'/);
    if (ur) {
      key = ur[0];
    }
    const loc = e.file && e.file !== 'unknown' ? `${e.file}${e.line ? ':' + e.line : ''}` : '(unknown)';
    const g = groups.get(key);
    if (g) {
      g.count++;
      if (g.files.length < 8 && !g.files.includes(loc)) {
        g.files.push(loc);
      }
    } else {
      groups.set(key, { message: key, files: [loc], count: 1, sample: e.message });
    }
  }
  const errors = [...groups.values()].slice(0, 20);
  return { failedTargets, errors };
}
