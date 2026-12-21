import { resolveWorktree } from '../conductor/core/paths';
import { toContent, type V2ToolContext } from './shared/result';
import { verify, VERIFY_LEVELS, type Check, type VerifyLevel } from './shared/verify';

interface OhVerifyArgs {
  target: string;
  level?: string;
  contract?: string;
  task?: string;
  vars?: string;
}

export function createTool(location: string) {
  return {
    name: 'oh_verify',
    description: `对南向开发关键节点进行 L1-L4 分层验证，按 level 参数选择验证深度：
- L1 编译前验证: GN 语法 + 依赖图（gn gen --check）+ 配置语法检查（轻量，不触发实际编译）
- L2 契约验证: 加载 skill 目录下 contracts/*.contract.yml（或旧位置 .conductor/contracts/），
  按 task 参数匹配 apply_to 执行断言（file_exists/text_contains/text_absent/count_at_least/value_matches/param_equals/any_of/command_succeeds 等）
- L3 集成验证: 端到端检查——设备连接、启动状态、服务运行（需设备）
- L4 兼容性验证: 解析 XTS 报告，按 failed 数判定（需设备和 XTS 报告）
返回 passed 总体结论与 checks 明细。连续 3 次失败建议触发 Doom Loop 升级。`,
    input: {
      type: 'object' as const,
      properties: {
        target: { type: 'string', description: '编译目标或产物路径，如 //vendor/foo:bar 或 out/<board>。L1 用于定位检查范围' },
        level: { type: 'string', enum: [...VERIFY_LEVELS], description: '验证层级: L1=编译前, L2=契约, L3=集成, L4=兼容性，默认 L2' },
        contract: { type: 'string', description: 'L2 契约验证时指定契约任务名或文件名（如 create_project），未指定则按 task 参数匹配' },
        task: { type: 'string', description: 'L2 契约验证时绑定的任务类型（apply_to），如 create_project/import_kernel。与 contract 二选一' },
        vars: { type: 'string', description: 'L2 契约验证的模板变量 JSON，如 {"vendor":"nordic","chip":"nrf52832","product":"nrf52832","board":"nrf52832"}' },
      },
      required: ['target'],
      additionalProperties: false,
    },
    async execute(args: OhVerifyArgs, context: V2ToolContext) {
      const level = (args.level ?? 'L2') as VerifyLevel;
      const worktree = resolveWorktree({ directory: location });
      context.progress?.({ status: `验证 [${level}] 进行中...` });

      const checks = await verify(level, { target: args.target, contract: args.contract, task: args.task, vars: args.vars }, worktree);
      const passed = checks.every((c) => c.passed);

      return toContent({
        title: `验证 [${level}] ${passed ? '通过' : '未通过'}`,
        output: renderResult(level, passed, checks, {
          task: args.task,
          contract: args.contract,
        }),
        metadata: {
          passed,
          level,
          target: args.target,
          checks,
          failCount: checks.filter((c) => !c.passed).length,
        },
      });
    },
  };
}

/**
 * 用户友好的验证结果渲染：
 * - 汇总头（契约名 + 断言计数）
 * - 失败项置顶（带修复提示），成功项折叠
 * - 未知断言类型单独提示
 */
function renderResult(
  level: string,
  passed: boolean,
  checks: Check[],
  ctx: { task?: string; contract?: string },
): string {
  const fail = checks.filter((c) => !c.passed);
  const ok = checks.filter((c) => c.passed);
  const unknown = checks.filter((c) => !c.passed && /未知断言类型/.test(c.detail));

  const header: string[] = [];
  if (level === 'L2') {
    header.push(`范围: ${formatVerifyScope(ctx)}`);
  }
  header.push(`断言 ${checks.length} 项 → ${ok.length} 通过 / ${fail.length} 失败`);

  const lines: string[] = [];
  // 失败项置顶
  lines.push(...renderFailedItems(fail));
  // 未知断言类型提示（契约需要扩展断言注册表）
  lines.push(...renderUnknownItems(unknown));
  // 成功项折叠（只列前 5，其余计数）
  lines.push(...renderPassedItems(ok));

  return header.join('\n') + lines.join('\n');
}

function formatVerifyScope(ctx: { task?: string; contract?: string }): string {
  if (ctx.task) {
    return `task=${ctx.task}`;
  }
  if (ctx.contract) {
    return `契约=${ctx.contract}`;
  }
  return '全部契约';
}

function renderFailedItems(fail: Check[]): string[] {
  if (fail.length === 0) {
    return [];
  }
  const lines: string[] = ['', '✗ 失败项:'];
  for (const c of fail) {
    lines.push(`  ${c.name}\n    ${c.detail}`);
  }
  return lines;
}

function renderUnknownItems(unknown: Check[]): string[] {
  if (unknown.length === 0) {
    return [];
  }
  const names = [...new Set(unknown.map((c) => c.name))];
  return ['', `ℹ 未知断言类型（请向 contract-engine 注册对应 check type 后重试）: ${names.join(', ')}`];
}

function renderPassedItems(ok: Check[]): string[] {
  if (ok.length === 0) {
    return [];
  }
  const lines: string[] = ['', '✓ 通过项:'];
  for (const c of ok.slice(0, 5)) {
    lines.push(`  ${c.name}`);
  }
  if (ok.length > 5) {
    lines.push(`  … 其余 ${ok.length - 5} 项通过`);
  }
  return lines;
}
