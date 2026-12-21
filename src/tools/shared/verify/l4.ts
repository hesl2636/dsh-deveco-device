import path from 'path';
import fs from 'fs';
import type { Check } from '../contract-engine';
import { parseXtsReport } from './xts-parse';

// L4 兼容性验证：委托 shared/verify/xts-parse 解析真实 XTS 报告
export async function verifyL4(args: unknown, worktree: string): Promise<Check[]> {
  const checks: Check[] = [];
  const outDir = path.join(worktree, 'out');

  // 查找 XTS 结果目录
  const xtsDirs = ['suites/xts/results', 'xts_report', 'test/xts'];
  let xtsResultDir: string | null = null;
  for (const d of xtsDirs) {
    const full = path.join(outDir, d);
    if (fs.existsSync(full)) {
      xtsResultDir = full;
      break;
    }
  }

  if (!xtsResultDir) {
    checks.push({
      name: 'XTS 结果目录',
      passed: false,
      detail: '未找到 XTS 结果目录（out/suites/xts/results 等）',
      section: 'pre',
      severity: 'normal',
    });
    return checks;
  }

  // 优先解析 XML/JSON（L1L2），无则回退日志文本（L0）
  const xmlJson = fs.existsSync(xtsResultDir)
    ? fs.readdirSync(xtsResultDir).filter((f) => /\.(xml|json)$/i.test(f))
    : [];
  const level = xmlJson.length > 0 ? 'L1L2' : 'L0';
  const parsed = parseXtsReport(xtsResultDir, level as 'L0' | 'L1L2');

  if (!parsed.ok || !parsed.result) {
    checks.push({
      name: 'XTS 报告解析',
      passed: false,
      detail: parsed.error ?? '解析失败',
      section: 'pre',
      severity: 'normal',
    });
    return checks;
  }

  const { total, passed, failed, skipped } = parsed.result;
  const passRate = total > 0 ? ((passed / total) * 100).toFixed(1) : '0.0';
  checks.push({ name: 'XTS 结果目录', passed: true, detail: xtsResultDir, section: 'pre', severity: 'normal' });
  checks.push({
    name: `XTS 报告 (${path.basename(parsed.reportFile!)})`,
    passed: failed === 0 && total > 0,
    detail: `total=${total} passed=${passed} failed=${failed} skipped=${skipped} 通过率=${passRate}%`,
    section: 'pre',
    severity: 'normal',
  });
  if (failed > 0) {
    const failedCases = parsed.result.cases.filter((c) => c.result === 'fail' || c.result === 'error').slice(0, 5);
    for (const c of failedCases) {
      checks.push({ name: `失败用例: ${c.name}`, passed: false, detail: c.message ?? '无消息', section: 'pre', severity: 'normal' });
    }
  }

  return checks;
}
