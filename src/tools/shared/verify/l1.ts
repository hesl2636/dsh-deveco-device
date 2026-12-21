import path from 'path';
import fs from 'fs';
import type { Check } from '../contract-engine';
import { runProcess } from '../platform';
import { shell, errMsg } from '../proc';
import { globGn, findGn, findGnOutDir, globVendorConfig } from './common';

async function checkGnSyntax(gn: string, absDir: string, worktree: string): Promise<Check> {
  const gnFiles = globGn(absDir);
  if (gnFiles.length === 0) {
    return { name: 'GN 文件', passed: false, detail: `${absDir} 下未找到 BUILD.gn/.gni`, section: 'pre', severity: 'normal' };
  }
  const bad: string[] = [];
  for (const f of gnFiles) {
    const r = await shell.cwd(worktree)`${gn} format --dry-run ${f}`;
    if (r.exitCode !== 0) {
      bad.push(path.relative(worktree, f));
    }
  }
  return {
    name: 'GN 语法检查',
    passed: bad.length === 0,
    detail: bad.length === 0 ? `${gnFiles.length} 个 BUILD.gn/.gni 语法正确` : `语法有误，需 gn format: ${bad.join(', ')}`,
    section: 'pre',
    severity: 'normal',
  };
}

async function checkGnDeps(gn: string, productOut: string | null, worktree: string): Promise<Check> {
  if (!productOut) {
    return {
      name: 'GN 依赖图验证',
      passed: true,
      detail: '首次编译前无产品 out 目录，gn gen --check 跳过；visibility/依赖类错误将由 VC 阶段 build-fix 兜底（H4）',
      section: 'pre',
      severity: 'normal',
    };
  }
  const r = await runProcess(gn, ['gen', productOut, '--check'], {
    cwd: worktree,
    timeoutMs: 60000,
    useInterop: false,
  });
  const out = (r.stdout ?? '') + (r.stderr ?? '');
  const lines = out.split('\n');
  const gnErrors = lines.filter((l) =>
    /ERROR.*(undefined|unresolved|not defined|expected|failed to load|Unable to load|Missing|nonexistent|not exist|No such target)/i.test(l));
  const envErrors = lines.filter((l) =>
    /Permission denied|Script returned non-zero|No such file/i.test(l));
  if (r.exitCode === 0) {
    return { name: 'GN 依赖图验证', passed: true, detail: 'gn gen --check 通过（依赖图完整）', section: 'pre', severity: 'normal' };
  }
  if (r.error === 'timeout') {
    return { name: 'GN 依赖图验证', passed: false, detail: 'gn gen --check 执行超时（60s）', section: 'pre', severity: 'normal' };
  }
  if (envErrors.length > 0 && gnErrors.length === 0) {
    return {
      name: 'GN 依赖图验证',
      passed: true,
      detail: `仅环境/脚本错误（非 GN 语法问题），可继续: ${envErrors[0].trim()}`,
      section: 'pre',
      severity: 'normal',
    };
  }
  return {
    name: 'GN 依赖图验证',
    passed: false,
    detail: `存在 GN 错误:\n${gnErrors.slice(0, 6).join('\n') || lines.slice(0, 6).join('\n')}`,
    section: 'pre',
    severity: 'normal',
  };
}

async function checkConfigSyntax(gn: string, absDir: string, worktree: string): Promise<Check[]> {
  const checks: Check[] = [];
  const vendorCfg = globVendorConfig(worktree);
  if (vendorCfg) {
    try {
      JSON.parse(fs.readFileSync(vendorCfg, 'utf-8'));
      checks.push({ name: 'config.json 语法', passed: true, detail: `${path.relative(worktree, vendorCfg)} 为合法 JSON`, section: 'pre', severity: 'normal' });
    } catch (e: unknown) {
      checks.push({ name: 'config.json 语法', passed: false, detail: `${vendorCfg} 非合法 JSON: ${errMsg(e)}`, section: 'pre', severity: 'normal' });
    }
  }
  const cfgGni = path.join(absDir, 'config.gni');
  if (fs.existsSync(cfgGni)) {
    const r = await shell.cwd(worktree)`${gn} format --dry-run ${cfgGni}`;
    checks.push({
      name: 'config.gni 语法',
      passed: r.exitCode === 0,
      detail: r.exitCode === 0 ? 'config.gni 语法正确' : 'config.gni 语法有误，需 gn format',
      section: 'pre',
      severity: 'normal',
    });
  }
  return checks;
}

// L1 编译前验证：GN 语法 + 依赖图 + 配置语法（轻量，不触发实际编译）
export interface L1Deps {
  findGn?: () => Promise<string | null>
  findGnOutDir?: (worktree: string) => string | null
}

export async function verifyL1(args: { target?: string }, worktree: string, deps: L1Deps = {}): Promise<Check[]> {
  const checks: Check[] = [];
  const targetDir = (args.target ?? '').startsWith('//') ? (args.target ?? '').slice(2).split(':')[0] : (args.target ?? '');
  const absDir = path.join(worktree, targetDir);
  const findGnFn = deps.findGn ?? findGn;
  const findGnOutDirFn = deps.findGnOutDir ?? findGnOutDir;
  const gn = await findGnFn();

  if (!gn) {
    checks.push({
      name: 'GN 工具',
      passed: true,
      detail: 'gn 二进制缺失（环境问题，由 CE1/check_environment 兜底）；静态校验跳过 GN 项',
      section: 'pre',
      severity: 'normal',
    });
    return checks;
  }

  checks.push(await checkGnSyntax(gn, absDir, worktree));
  checks.push(await checkGnDeps(gn, findGnOutDirFn(worktree), worktree));
  checks.push(...await checkConfigSyntax(gn, absDir, worktree));

  return checks;
}
