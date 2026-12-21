/*
 * Copyright (c) 2026 Huawei Device Co., Ltd.
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import type { TaskNode } from '../../conductor/core/dag';
import { appendAgentTrace } from '../../conductor/core/persist';
import { errorResult } from './result';
import { shell } from './proc';

export const SCOPE_GUARD_ALLOW = [
  /^test\/xts\/.*BUILD\.gn$/,
  /^test\/xts\/tools\/lite\/hctest\/src\/hctest_service\.c$/,
  /^kernel\/liteos_m\/arch\/arm\/[^/]+\/gcc\/.*$/,
  /^kernel\/liteos_m\/arch\/arm\/BUILD\.gn$/,
  /^kernel\/liteos_m\/arch\/arm\/Kconfig$/,
  /^kernel\/liteos_m\/arch\/BUILD\.gn$/,
  /^third_party\/musl\/porting\/liteos_m\/kernel\/BUILD\.gn$/,
  /^third_party\/musl\/porting\/liteos_m\/kernel\/src\/string\/memcpy\.c$/,
  /^third_party\/musl\/porting\/liteos_m\/kernel\/src\/string\/memcmp\.c$/,
  /^third_party\/musl\/porting\/liteos_m\/kernel\/src\/string\/memset\.c$/,
];

// ── 写入作用域（负向白名单）：白名单外任何变化 → 拒绝 complete ──
// 设计：不枚举受保护目录，只允许下列范围；其余（base/ foundation/ commonlibrary/
// third_party/ test/ kernel/ ...）一律拦截。这样新增/遗漏目录无需维护清单。
// 允许范围 = 三层写入目录 + 受控底座白名单路径（复用 SCOPE_GUARD_ALLOW：
//   kernel/liteos_m/arch/arm|arch 的 cortex-m porting 路径、
//   third_party/musl/porting/liteos_m 的 4 个受控文件、
//   test/xts 的 **/BUILD.gn 与 hctest_service.c）。
// allow 列表硬编码（与 SCOPE_GUARD_ALLOW 同级纪律：JSON 不参与判定，防部署层就地放宽）。
const WRITE_SCOPE_ALLOW = [
  'device/soc/',
  'device/board/',
  'vendor/',
  'out/',
];
/** 允许写入的根级文件（编排/工具配置，非 OH 源码） */
const WRITE_SCOPE_ALLOW_FILES = [
  'PROJECT.md',
  'flash_config.json',
];
/** 扫描排除：产物 / 编排元数据 / 超大非源码目录（这些目录内的变化不计入违规） */
const WRITE_SCOPE_EXCLUDE = new Set([
  '.git', '.repo', '.conductor', '.opencode',
  'oh_venv', 'prebuilts', 'node_modules', 'out',
]);
const WRITE_SCOPE_BASELINE = 'write-scope-baseline.json';

/** 受检目录（负向方案只判 OH 底座代码目录；SDK/工具等根级目录不参与判定，避免把 SDK 仓库改动当越界） */
const WRITE_SCOPE_SCAN_DIRS = [
  'base',
  'commonlibrary',
  'driver',
  'foundation',
  'kernel',
  'test',
  'third_party',
];

/** 相对路径是否落在受检目录内（按目录边界匹配，避免 base 误命中 base_xxx） */
function isScanScope(rel: string): boolean {
  return WRITE_SCOPE_SCAN_DIRS.some((d) => rel === d || rel.startsWith(`${d}/`));
}

/** 嵌套仓库是否与受检目录相交：仓库在受检目录内，或受检目录在仓库内（根仓库一律保留） */
function isRepoInScope(repo: string): boolean {
  if (!repo) {
    return true;
  }
  return WRITE_SCOPE_SCAN_DIRS.some((d) => repo === d || repo.startsWith(`${d}/`) || d.startsWith(`${repo}/`));
}

/** 受控底座白名单（负向方案）：复用 4 面守卫的允许路径 + 额外放行的底座配置点 */
const WRITE_SCOPE_CONTROLLED_ALLOW: RegExp[] = [
  ...SCOPE_GUARD_ALLOW,
  // hiview_lite 的 LiteOS-M 适配点（仅该 BUILD.gn；同目录其它文件仍禁止）
  /^base\/hiviewdfx\/hiview_lite\/KAL\/liteos_m\/BUILD\.gn$/,
];

/** 相对路径是否落在允许写入范围内（三层目录 + 根文件 + 受控底座路径） */
function isWriteAllowed(rel: string): boolean {
  if (WRITE_SCOPE_ALLOW.some((p) => rel.startsWith(p)) || WRITE_SCOPE_ALLOW_FILES.includes(rel)) {
    return true;
  }
  // 受控底座：仅在 common-rules 指定的路径上放行（kernel ARM porting / musl 4 文件 / XTS 配置 / hiview_lite KAL）
  return WRITE_SCOPE_CONTROLLED_ALLOW.some((re) => re.test(rel));
}

// ── 写入作用域（负向白名单）实现：嵌套 git 仓库走 git status，非仓库文件走 size+mtime 基线 ──

/** 处理一个目录项：命中排除跳过；是仓库根则记录；是目录则入栈待遍历 */
function scanDirEntry(relDir: string, ent: fs.Dirent, repos: string[], stack: string[]): void {
  const rel = relDir ? `${relDir}/${ent.name}` : ent.name;
  if (WRITE_SCOPE_EXCLUDE.has(rel)) {
    return;
  }
  if (ent.name === '.git') {
    if (relDir) {
      repos.push(relDir);
    }
    return;
  }
  if (ent.isDirectory()) {
    stack.push(rel);
  }
}

/** 递归列出 worktree 内的嵌套 git 仓库（相对路径，如 third_party/mbedtls）；排除 WRITE_SCOPE_EXCLUDE 顶层目录 */
function listGitRepos(worktree: string): string[] {
  const repos: string[] = [];
  const stack: string[] = [''];
  while (stack.length > 0) {
    const relDir = stack.pop() as string;
    const absDir = relDir ? path.join(worktree, relDir) : worktree;
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(absDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      scanDirEntry(relDir, ent, repos, stack);
    }
  }
  return Array.from(new Set(repos)).sort();
}

/** 文件内容哈希（截断 128bit，足够做变更判定且缩短基线体积） */
function hashFile(abs: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(abs)).digest('hex').slice(0, 32);
}

/** 非仓库文件快照：相对路径 → "size:mtimeMs[:sha256]"；跳过 exclude、嵌套仓库目录与允许写入路径。
 *  withHash=true 仅用于建基线（一次性成本）；complete 校验用 false，mtime 不一致时才按需哈希。 */
function snapshotNonRepo(worktree: string, repoDirs: string[], withHash: boolean): Record<string, string> {
  const skip = new Set<string>([...WRITE_SCOPE_EXCLUDE, ...repoDirs]);
  const snap: Record<string, string> = {};
  const stack: string[] = [''];
  while (stack.length > 0) {
    const relDir = stack.pop() as string;
    const absDir = relDir ? path.join(worktree, relDir) : worktree;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(absDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      const rel = relDir ? `${relDir}/${ent.name}` : ent.name;
      if (skip.has(rel)) {
        continue;
      }
      if (ent.isDirectory()) {
        stack.push(rel);
        continue;
      }
      if (!ent.isFile()) {
        continue; // 符号链接/设备文件不计
      }
      if (isWriteAllowed(rel) || !isScanScope(rel)) {
        continue;
      }
      try {
        const abs = path.join(worktree, rel);
        const st = fs.statSync(abs);
        const sig = `${st.size}:${Math.floor(st.mtimeMs)}`;
        snap[rel] = withHash ? `${sig}:${hashFile(abs)}` : sig;
      } catch {
        /* 读取失败按不存在处理 */
      }
    }
  }
  return snap;
}

function writeScopeBaselinePath(worktree: string, runId: string): string {
  return path.join(worktree, '.conductor', 'runs', runId, WRITE_SCOPE_BASELINE);
}

/** run 首次 next 时生成写入作用域基线（跨会话 resume 复用已有基线） */
export async function ensureWriteScopeBaseline(worktree: string, runId: string): Promise<void> {
  const file = writeScopeBaselinePath(worktree, runId);
  if (fs.existsSync(file)) {
    return;
  }
  const repos = listGitRepos(worktree);
  const files = snapshotNonRepo(worktree, repos, true);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ created_at: new Date().toISOString(), repos, files }));
}

/** 单个嵌套 git 仓库的已跟踪改动 → 白名单外违规行 */
async function collectRepoViolations(worktree: string, repo: string): Promise<string[]> {
  const out: string[] = [];
  const abs = path.join(worktree, repo);
  const r = await shell.cwd(abs)`git status --porcelain -uno`;
  if (r.exitCode !== 0) {
    return out;
  }
  for (const line of String(r.stdout ?? '').split(/\r?\n/)) {
    const m = line.match(/^(.{1,2})\s+(.+)$/);
    if (!m) {
      continue;
    }
    const rel = path.relative(worktree, path.join(abs, m[2].trim())).split(path.sep).join('/');
    if (isScanScope(rel) && !isWriteAllowed(rel)) {
      out.push(`${m[1].trim()} ${rel}`);
    }
  }
  return out;
}

/** 单个非仓库文件的变更判定：返回 null=未变，或 "A/M <rel>" */
function diffOneFile(worktree: string, rel: string, sig: string, baseSig: string | undefined): string | null {
  if (!baseSig) {
    return `A ${rel}`;
  }
  const [bsize, bmtime, bhash] = baseSig.split(':');
  if (!bhash) {
    return baseSig === sig ? null : `M ${rel}`; // 旧基线（无哈希）
  }
  if (sig === `${bsize}:${bmtime}`) {
    return null; // 快路径：大小与 mtime 都未变
  }
  try {
    const csize = sig.split(':')[0];
    return csize !== bsize || hashFile(path.join(worktree, rel)) !== bhash ? `M ${rel}` : null;
  } catch {
    return `M ${rel}`;
  }
}

/** 非仓库文件的新增/修改/删除 → 违规行 */
function collectFileViolations(
  worktree: string,
  repos: string[],
  baseline: Record<string, string>,
): string[] {
  const out: string[] = [];
  const cur = snapshotNonRepo(worktree, repos, false);
  for (const [rel, sig] of Object.entries(cur)) {
    if (!isScanScope(rel)) {
      continue;
    }
    const v = diffOneFile(worktree, rel, sig, baseline[rel]);
    if (v) {
      out.push(v);
    }
  }
  for (const rel of Object.keys(baseline)) {
    if (isScanScope(rel) && !(rel in cur)) {
      out.push(`D ${rel}`);
    }
  }
  return out;
}

/** 违规结果格式化（含清单与处置建议） */
function formatWriteScopeError(
  node: TaskNode,
  violations: string[],
): { title: string; output: string; metadata: Record<string, unknown> } {
  const shown = violations.slice(0, 20).map((l) => `  ${l}`).join('\n');
  const more = violations.length > 20 ? '\n  …' : '';
  const allowRoot = WRITE_SCOPE_ALLOW_FILES.length ? `；根文件 ${WRITE_SCOPE_ALLOW_FILES.join(', ')}` : '';
  return errorResult(`🚨 写入作用域冲突：节点 ${node.id}（${node.task}）complete 被拒绝——存在白名单外改动。

改动清单（${violations.length} 处）:
${shown}${more}

允许写入（负向白名单）: ${WRITE_SCOPE_ALLOW.join(', ')}${allowRoot}
受检目录（仅这些目录参与判定）: ${WRITE_SCOPE_SCAN_DIRS.join(', ')}
处置:
① 还原越界改动（git checkout -- <file> / rm <file>）后重新验证再 complete；
② 修复落点改走 device/soc|device/board|vendor 三层；无法落点 → STOP 并报告用户；
③ 确属合法新底座改动 → 走规则评审更新 WRITE_SCOPE_ALLOW（勿就地放宽）。`);
}

/** 负向白名单校验：白名单外任何新增/修改/删除 → 拒绝 complete */
export async function enforceWriteScope(
  worktree: string,
  runId: string,
  node: TaskNode,
): Promise<{ title: string; output: string; metadata: Record<string, unknown> } | null> {
  const file = writeScopeBaselinePath(worktree, runId);
  if (!fs.existsSync(file)) {
    return null; // 特性上线前创建的旧 run 无基线 → 放行，避免误拦
  }
  const base = JSON.parse(fs.readFileSync(file, 'utf-8')) as {
    repos: string[];
    files: Record<string, string>;
  };
  const violations: string[] = [];
  for (const repo of base.repos) {
    if (!isRepoInScope(repo)) {
      continue; // SDK / 工具等非 OH 底座仓库：不检测（防超范围拦截）
    }
    violations.push(...(await collectRepoViolations(worktree, repo)));
  }
  violations.push(...collectFileViolations(worktree, base.repos, base.files));
  if (violations.length === 0) {
    return null;
  }
  const uniq = Array.from(new Set(violations)).sort();
  appendAgentTrace(
    worktree,
    runId,
    `- 🚨 node=${node.id} ${node.task} 写入作用域拦截: 白名单外改动 ${uniq.length} 处（worktree 当前状态，含本节点及遗留）`,
  );
  return formatWriteScopeError(node, uniq);
}
