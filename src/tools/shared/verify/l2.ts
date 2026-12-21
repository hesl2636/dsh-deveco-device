import type { Check } from '../contract-engine';
import { findContracts, verifyByTask } from '../contract-engine';
import { parseVars } from './common';

// L2 契约验证：由 contract-engine 加载 skill 目录下的契约并执行
// 薄封装——契约加载/断言执行逻辑全在 contract-engine，本层只做参数路由
export async function verifyL2(
  args: { contract?: string; task?: string; vars?: string },
  worktree: string,
): Promise<Check[]> {
  const checks: Check[] = [];
  const vars = parseVars(args.vars);

  // 1) 按 task 匹配（apply_to）——优先，支持 dispatch 门禁传参
  if (args.task) {
    const result = await verifyByTask(worktree, args.task, vars);
    if (!result.ref) {
      checks.push({ name: `契约(${args.task})`, passed: false, detail: `未找到 apply_to=${args.task} 的契约`, section: 'pre', severity: 'normal' });
      return checks;
    }
    return result.checks;
  }

  // 2) 按 contract 名匹配（文件名 <name>.contract.yml 或 apply_to==name）
  if (args.contract) {
    const ref = findContracts(worktree).find(
      (r) => r.task === args.contract || r.contract.name === args.contract,
    );
    if (!ref) {
      checks.push({ name: `契约(${args.contract})`, passed: false, detail: `未找到契约: ${args.contract}`, section: 'pre', severity: 'normal' });
      return checks;
    }
    const result = await verifyByTask(worktree, ref.task, vars);
    return result.checks;
  }

  // 3) 未指定契约 → 加载全部（只做汇总报告）
  const refs = findContracts(worktree);
  if (refs.length === 0) {
    checks.push({
      name: '契约文件',
      passed: false,
      detail: '未找到任何 .contract.yml 契约（期望位于 skill 的 contracts/ 目录）',
      section: 'pre',
      severity: 'normal',
    });
    return checks;
  }
  for (const ref of refs) {
    const result = await verifyByTask(worktree, ref.task, vars);
    result.checks.forEach((c) => checks.push({ ...c, name: `[${ref.task}] ${c.name}` }));
  }
  return checks;
}
