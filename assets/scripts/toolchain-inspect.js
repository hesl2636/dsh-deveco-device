#!/usr/bin/env node
'use strict';
/**
 * 「重新检测」脚本：扫描工具仓的 prebuilts，再探测本机工具版本。
 *
 * 这是一个单文件脚本：只依赖 Node 内置模块，不 import 任何项目源码，
 * 也不参与扩展的打包；直接拿这一个文件（配合同目录的 .bat 外壳）就能跑。
 * 面板点「重新检测」时，dist/toolchain-inspect.bat 找到 Node 后执行它。
 *
 * 用法：
 *   node toolchain-inspect.js --root <工程目录> [--env-paths '["目录1","目录2"]'] [--format json|default]
 *   node toolchain-inspect.js --help
 *
 * 环境变量（.bat 外壳用它们传参，命令行也可以省略对应参数）：
 *   DEVECO_INSPECT_ROOT       工程目录
 *   DEVECO_INSPECT_ENV_PATHS  环境脚本写入 PATH 的目录，用系统路径分隔符隔开
 *
 * 输出：--format json（默认）时 stdout 只有一行 JSON 信封 { ok, data, errors, next_actions }；
 * 探测过程的日志写 stderr。退出码：成功 0，参数错误 2，执行失败 1。
 */

const { execFile } = require('node:child_process');
const fs = require('node:fs');
const fsp = fs.promises;
const os = require('node:os');
const path = require('node:path');

/** 必装项 */
const TOOLCHAIN_REQUIRED = ['gn', 'ninja', 'hb', 'python3'];
/** 工具仓目录名固定，不做配置 */
const DEVECO_REPO_DIR = 'deveco-device-code';
/** 单个工具的版本探测超时 */
const PROBE_MS = 1500;
const SCAN_MAX_DEPTH = 6;
const SCAN_MAX_ENTRIES = 40000;
const WINDOWS = process.platform === 'win32';
/** 必装项的期望主次版本：python 的 ABI 与 site-packages 绑定，只认 major.minor */
const EXPECTED_MAJOR_MINOR = { python3: '3.11' };
/** Windows 应用执行别名目录：里面是同名 0 字节桩，绝不能当作已安装 */
const APP_ALIAS_DIR = /[\\/]WindowsApps[\\/]/i;

/** 这些目录里不会有工具可执行文件，跳过可以显著加快扫描 */
const SCAN_SKIP_DIRS = new Set(['.git', 'venv', '__pycache__', 'node_modules', 'include', 'lib', 'lib64', 'share', 'man', 'doc', 'docs']);

/** prebuilts 里可识别的可执行文件（文件名 → 工具） */
const FILE_TABLE = [
  { id: 'gn', names: ['gn.exe', 'gn'] },
  { id: 'ninja', names: ['ninja.exe', 'ninja'] },
  { id: 'hb', names: ['hb.exe', 'hb'] },
  { id: 'clang', names: ['clang.exe', 'clang'] },
  { id: 'lld', names: ['ld.lld.exe', 'ld.lld', 'lld.exe', 'lld'] },
  { id: 'cmake', names: ['cmake.exe', 'cmake'] },
  { id: 'make', names: ['make.exe', 'gmake.exe', 'make', 'gmake'] },
  { id: 'python3', names: ['python.exe', 'python3.exe', 'python3'] },
  { id: 'ccache', names: ['ccache.exe', 'ccache'] },
];

/** 别的系统的平台目录名：工具仓常按平台分子目录放不同系统的工具，这些工具本机跑不了，扫描时直接跳过 */
const FOREIGN_PLATFORM = /^(linux|linux-gnu|darwin|macos|macosx|freebsd|openbsd|netbsd|solaris|android|musl)/i;
/** 本机能直接用的可执行文件：Windows 上是 .exe/.bat/.cmd，其余平台不带扩展名 */
const HOST_EXECUTABLE = /\.(exe|bat|cmd)$/i;

/** 在 PATH 上查找工具时使用的文件名 */
const PATH_NAMES = {
  gn: ['gn.exe', 'gn'],
  ninja: ['ninja.exe', 'ninja'],
  hb: ['hb.exe', 'hb'],
  clang: ['clang.exe', 'clang'],
  lld: ['ld.lld.exe', 'ld.lld', 'lld.exe', 'lld'],
  cmake: ['cmake.exe', 'cmake'],
  make: ['make.exe', 'gmake.exe'],
  python3: ['python.exe', 'python3.exe', 'python3'],
  gcc: ['arm-none-eabi-gcc.exe', 'arm-none-eabi-gcc'],
  ccache: ['ccache.exe', 'ccache'],
};

function isRequired(id) {
  return TOOLCHAIN_REQUIRED.includes(id);
}

function matchToolId(base) {
  const lower = base.toLowerCase();
  for (const entry of FILE_TABLE) {
    if (entry.names.some((name) => name.toLowerCase() === lower)) return entry.id;
  }
  return undefined;
}

async function isFile(file) {
  try {
    return (await fsp.stat(file)).isFile();
  } catch {
    return false;
  }
}

async function isDirectory(dir) {
  try {
    return (await fsp.stat(dir)).isDirectory();
  } catch {
    return false;
  }
}

/** 可执行文件判定：排除 0 字节的应用执行别名（WindowsApps\python.exe 实测为 0 字节） */
async function isRunnable(file) {
  if (!file || APP_ALIAS_DIR.test(file)) return false;
  try {
    const stats = await fsp.stat(file);
    if (!stats.isFile() || stats.size === 0) return false;
  } catch {
    return false;
  }
  return WINDOWS ? HOST_EXECUTABLE.test(file) : true;
}

/** child 是否位于 parent 之内；用于区分「工程内工具」与「外部 PATH 工具」 */
function isUnder(child, parent) {
  if (!child || !parent) return false;
  const relative = path.relative(path.resolve(parent), path.resolve(child));
  return relative.length > 0 && !relative.startsWith('..') && !path.isAbsolute(relative);
}

/** ARM GNU 工具链目录（arm-none-eabi-<版本>）里的可执行文件数量；可执行文件通常在 bin 子目录下 */
async function countExecutables(dir) {
  try {
    const entries = await fsp.readdir(dir, { withFileTypes: true });
    let total = entries.filter((entry) => entry.isFile() && HOST_EXECUTABLE.test(entry.name)).length;
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const sub = await fsp.readdir(path.join(dir, entry.name), { withFileTypes: true }).catch(() => []);
      total += sub.filter((item) => item.isFile() && HOST_EXECUTABLE.test(item.name)).length;
    }
    return total;
  } catch {
    return 0;
  }
}

/** 递归扫描目录，收集匹配到的工具文件（层级越浅越优先） */
async function walk(dir, depth, found, budget) {
  if (depth > SCAN_MAX_DEPTH || budget.left <= 0) return;
  let entries;
  try {
    entries = await fsp.readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (budget.left-- <= 0) return;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const lower = entry.name.toLowerCase();
      if (SCAN_SKIP_DIRS.has(lower)) continue;
      // 别的系统的平台目录（linux-x86_64、darwin…）里全是本机跑不了的工具，直接跳过
      if (FOREIGN_PLATFORM.test(entry.name)) continue;
      // ARM GNU 工具链是一整个目录，按一组工具统计
      if (lower.startsWith('arm-none-eabi-')) {
        const count = await countExecutables(full);
        if (count > 0) {
          const current = found.get('gcc');
          if (!current || depth < current.depth) {
            found.set('gcc', { file: full, depth: depth, count: count, version: entry.name.slice('arm-none-eabi-'.length) });
          }
        }
        continue;
      }
      await walk(full, depth + 1, found, budget);
      continue;
    }
    if (!entry.isFile() && !entry.isSymbolicLink()) continue;
    // 清单只收本机能执行的工具：Windows 上只认 .exe/.bat/.cmd，别的主机上不认 .exe
    if (HOST_EXECUTABLE.test(entry.name) !== WINDOWS) continue;
    const id = matchToolId(entry.name);
    if (!id) continue;
    const current = found.get(id);
    if (!current || depth < current.depth) {
      // 顺带记下路径里的版本目录名（prebuilts/python/windows-x86/3.11.9/bin/python.exe → 3.11.9）
      const parts = full.split(/[\\/]/);
      const versionDir = parts.find((part) => /^\d+\.\d+(\.\d+)?$/.test(part));
      found.set(id, { file: full, depth: depth, version: versionDir });
    }
  }
}

/** hb 是 Python 源码包，不在 prebuilts 里；工具仓中位于 build/hb 或 ohos/build/hb */
async function findHbPackage(repoPath) {
  for (const rel of ['build/hb', 'ohos/build/hb']) {
    const root = path.join(repoPath, rel);
    if (!(await isFile(path.join(root, 'hb', '__main__.py')))) continue;
    let version;
    try {
      const text = await fsp.readFile(path.join(root, 'resources', 'global_var.py'), 'utf8');
      const match = /^VERSION\s*=\s*['"]([\w.+-]+)['"]/m.exec(text);
      version = match ? match[1] : undefined;
    } catch {
      // 读不到版本也不影响列出该工具
    }
    return { file: root, version: version };
  }
  return undefined;
}

/** 扫描工具仓的 prebuilts，得到工具清单 */
async function scanPrebuilts(repoPath) {
  const found = new Map();
  const prebuilts = path.join(repoPath, 'prebuilts');
  if (await isDirectory(prebuilts)) {
    // 只列本机可用的工具：别的系统的版本（例如只有 Linux 版的 clang）不进清单
    await walk(prebuilts, 0, found, { left: SCAN_MAX_ENTRIES });
  }
  const hb = await findHbPackage(repoPath);
  if (hb && !found.has('hb')) found.set('hb', { file: hb.file, depth: 0, version: hb.version });
  return found;
}

function versionFrom(id, text) {
  switch (id) {
    case 'gn':
      return /^(\d+(?:\s*\([^)]+\))?)\s*$/m.exec(text)?.[1];
    case 'ninja':
      return /^(\d+\.\d+(?:\.\d+)?[-+\w.]*)\s*$/m.exec(text)?.[1];
    case 'hb':
      return /^(?:hb\s*(?:version\s*)?)?(\d+\.\d+[\w.+-]*)\s*$/im.exec(text)?.[1];
    case 'clang':
      return /\bclang version\s+([\w.+-]+)/i.exec(text)?.[1];
    case 'lld':
      return /\bLLD\s+([\w.+-]+)/.exec(text)?.[1];
    case 'python3':
      return /\bPython\s+(3\.\d+[\w.+-]*)/.exec(text)?.[1];
    case 'cmake':
      return /\bcmake version\s+([\w.+-]+)/i.exec(text)?.[1];
    case 'make':
      return /\bGNU Make\s+([\w.+-]+)/.exec(text)?.[1];
    case 'gcc':
      return /arm-none-eabi-gcc[^\d]*(\d+\.\d+[\w.+-]*)/i.exec(text)?.[1];
    case 'ccache':
      return /\bccache\s+version\s+v?(\d+\.\d+[\w.+-]*)/i.exec(text)?.[1];
    default:
      return undefined;
  }
}

/** 执行版本探测，返回 { version, broken }；broken 表示文件在但根本跑不起来（0 字节桩、被杀软拦、架构不符） */
function probeVersionDetailed(file, id) {
  // hb 不支持 --version / -v（实测报 "There is no such option"），它的版本由 findHbPackage 从 global_var.py 读出
  if (id === 'hb') return Promise.resolve({ version: undefined, broken: false });
  const args = id === 'lld' ? ['-flavor', 'gnu', '--version'] : ['--version'];
  return new Promise((resolve) => {
    try {
      execFile(file, args, { cwd: os.tmpdir(), timeout: PROBE_MS, windowsHide: true, maxBuffer: 32 * 1024 }, function (error, stdout, stderr) {
        const output = String(stdout) + '\n' + String(stderr);
        const version = versionFrom(id, output);
        // 有输出说明程序能跑（哪怕参数不被接受），无输出且报错才算不可用
        resolve({ version: version, broken: Boolean(error) && output.trim().length === 0 });
      });
    } catch {
      resolve({ version: undefined, broken: true });
    }
  });
}

/** 兼容原调用方：只返回版本字符串 */
async function probeVersion(file, id) {
  const detail = await probeVersionDetailed(file, id);
  return detail.version;
}

function pathDirs(value) {
  return (value || '')
    .split(path.delimiter)
    .map((entry) => entry.replace(/^"|"$/g, '').trim())
    .filter((entry) => entry.length > 0 && path.isAbsolute(entry));
}

async function findOnPaths(id, dirs) {
  for (const dir of dirs) {
    for (const name of PATH_NAMES[id]) {
      const file = path.join(dir, name);
      if (await isFile(file)) return file;
    }
  }
  return undefined;
}

/** 探测本机是否装有某个工具；extraPaths 用于传入环境脚本设置过的 PATH（保留原语义，供「只看本机」场景调用） */
async function probeTool(id, extraPaths) {
  const dirs = (extraPaths || []).concat(pathDirs(process.env.PATH));
  const file = await findOnPaths(id, dirs);
  if (!file) return {};
  return { file: file, version: await probeVersion(file, id) };
}

/** 工具仓扫描结果 → 可直接执行的文件路径（ARM GCC 记的是目录，需要再拼 bin） */
function repoToolFilePath(id, repoTool) {
  if (!repoTool || !repoTool.file) return undefined;
  if (id !== 'gcc') return repoTool.file;
  const exe = WINDOWS ? 'arm-none-eabi-gcc.exe' : 'arm-none-eabi-gcc';
  return path.join(repoTool.file, 'bin', exe);
}

/**
 * 解析工具的真实落点：工程内 → 环境脚本目录 → 系统 PATH。
 * 这是修掉「python3 误命中系统 Python312」的关键——工程 prebuilts 里已有的工具不再被 PATH 抢先命中。
 */
async function resolveTool(id, repoPath, repoTool, extraPaths) {
  const inRepo = repoToolFilePath(id, repoTool);
  if (inRepo && (await isRunnable(inRepo))) {
    const detail = await probeVersionDetailed(inRepo, id);
    return { file: inRepo, version: detail.version || (repoTool && repoTool.version), source: 'project', broken: detail.broken };
  }
  const scopes = [['env', extraPaths || []], ['path', pathDirs(process.env.PATH)]];
  for (const [scope, dirs] of scopes) {
    for (const dir of dirs) {
      for (const name of (PATH_NAMES[id] || [])) {
        const file = path.join(dir, name);
        if (!(await isRunnable(file))) continue;   // 跳过 0 字节商店桩等不可执行文件
        const detail = await probeVersionDetailed(file, id);
        return { file: file, version: detail.version, source: isUnder(file, repoPath) ? 'project' : scope, broken: detail.broken };
      }
    }
  }
  return {};
}

/** 版本是否满足期望；python 只比 major.minor，其余用目录名里的版本精确比 */
function checkVersion(id, version, repoVersion) {
  const minor = EXPECTED_MAJOR_MINOR[id];
  const expected = minor ? minor + '.x' : repoVersion;
  if (!expected) return { ok: true, expected: undefined };
  if (!version) return { ok: false, expected: expected };
  if (minor) return { ok: version === minor || version.startsWith(minor + '.'), expected: expected };
  const normalize = (value) => String(value).toLowerCase().replace(/[^0-9a-z.]/g, '');
  return { ok: normalize(version) === normalize(expected), expected: expected };
}

/**
 * 必装项的本机状态。
 * hb 是 Python 源码包，工具仓里没有 hb.exe，只在 PATH 上找是找不到的；
 * 它是否可用取决于「工具仓里有 hb 源码包」且「工程内 Python 可用」。
 */
async function probeDependencies(extraPaths, hbPackageAvailable, repoPath, repoTools) {
  const deps = [];
  const tools = repoTools instanceof Map ? repoTools : new Map();
  // 没有工程上下文时（例如还没打开工程）保持旧语义：只判存在，不判来源与版本
  const hasRepoContext = Boolean(repoPath) && tools.size > 0;
  const python = await resolveTool('python3', repoPath, tools.get('python3'), extraPaths);
  const pythonCheck = checkVersion('python3', python.version, tools.get('python3') && tools.get('python3').version);
  const pythonOk = Boolean(python.file) && python.source === 'project' && pythonCheck.ok && !python.broken;
  for (const id of TOOLCHAIN_REQUIRED) {
    if (id === 'hb') {
      // 独立 hb 命令优先；否则看工具仓里的 hb 源码包 + 工程内 Python
      const hbProbe = await resolveTool('hb', repoPath, tools.get('hb'), extraPaths);
      if (hbProbe.file) {
        deps.push({ id: id, installed: true, version: hbProbe.version, source: hbProbe.source });
      } else {
        deps.push({ id: id, installed: Boolean(hbPackageAvailable && pythonOk), source: pythonOk ? 'project' : undefined });
      }
      continue;
    }
    const found = id === 'python3' ? python : await resolveTool(id, repoPath, tools.get(id), extraPaths);
    const check = id === 'python3' ? pythonCheck : checkVersion(id, found.version, tools.get(id) && tools.get(id).version);
    const installed = hasRepoContext
      ? Boolean(found.file) && found.source === 'project' && check.ok && !found.broken
      : Boolean(found.file);
    deps.push({ id: id, installed: installed, version: found.version, source: found.source, version_ok: check.ok, expected: check.expected });
  }
  return deps;
}

/** 工具仓是否已经就绪（存在 prebuilts） */
async function toolchainRepoReady(repoPath) {
  return await isDirectory(path.join(repoPath, 'prebuilts'));
}

/** 扫描 + 探测：得到工具清单与版本状态 */
async function inspectToolchain(repoPath, extraPaths) {
  const found = await scanPrebuilts(repoPath);
  const tools = [];
  // python 同样走工程内优先，hb 的就绪判定才不会被系统 Python 带偏
  const pythonProbe = await resolveTool('python3', repoPath, found.get('python3'), extraPaths);
  const pythonUsable = Boolean(pythonProbe.file) && pythonProbe.source === 'project' && !pythonProbe.broken;
  for (const [id, repo] of found) {
    const required = isRequired(id);
    // hb 有两种形态：独立的 hb 命令，或工具仓自带的 hb 源码包（需要本机 Python）
    if (id === 'hb') {
      const hbProbe = await resolveTool('hb', repoPath, repo, extraPaths);
      if (hbProbe.file) {
        tools.push({ id: id, required: required, status: 'installed', version: hbProbe.version || repo.version, file: hbProbe.file, count: repo.count, message: hbProbe.file, source: hbProbe.source, version_ok: true });
        continue;
      }
      const ready = pythonUsable;
      tools.push({
        id: id,
        required: required,
        status: ready ? 'installed' : 'downloaded',
        version: repo.version,
        file: repo.file,
        count: repo.count,
        message: ready ? '工具仓自带 hb 源码包' : '工具仓已包含 hb 源码包，但工程内 Python 不可用',
      });
      continue;
    }
    const resolved = await resolveTool(id, repoPath, repo, extraPaths);
    if (resolved.file) {
      const check = checkVersion(id, resolved.version, repo.version);
      const status = resolved.broken
        ? 'broken'
        : resolved.source !== 'project'
          ? (check.ok ? 'installed-external' : 'mismatch')
          : (check.ok ? 'installed' : 'mismatch');
      tools.push({
        id: id,
        required: required,
        status: status,
        version: resolved.version || repo.version,
        file: resolved.file,
        count: repo.count,
        message: resolved.source === 'project' ? resolved.file : resolved.file + '（非本工程）',
        source: resolved.source,
        version_ok: check.ok,
        expected: check.expected,
        repo_file: repo.file,
      });
      continue;
    }
    tools.push({
      id: id,
      required: required,
      status: 'downloaded',
      version: repo.version,
      file: repo.file,
      count: repo.count,
      message: repo.count ? '工具仓已下载 ' + repo.count + ' 个可执行文件，执行环境脚本后生效' : '工具仓已下载，执行环境脚本后生效：' + repo.file,
    });
  }
  // 必装项即使工具仓里没有也要列出来，用户才知道缺什么
  for (const id of TOOLCHAIN_REQUIRED) {
    if (found.has(id)) continue;
    const resolved = await resolveTool(id, repoPath, undefined, extraPaths);
    const check = checkVersion(id, resolved.version, undefined);
    tools.push({
      id: id,
      required: true,
      status: resolved.file
        ? (resolved.broken ? 'broken' : (resolved.source === 'project' ? (check.ok ? 'installed' : 'mismatch') : 'installed-external'))
        : 'missing',
      version: resolved.version,
      file: resolved.file,
      message: resolved.file ? resolved.file : '工具仓中未找到该工具',
      source: resolved.source,
      version_ok: check.ok,
      expected: check.expected,
    });
  }
  tools.sort((a, b) => {
    const left = a.required ? 0 : 1;
    const right = b.required ? 0 : 1;
    return left - right || a.id.localeCompare(b.id, 'en');
  });
  const prebuilts = path.join(repoPath, 'prebuilts');
  const hasPrebuilts = await isDirectory(prebuilts);
  return {
    repo: repoPath,
    prebuilts: hasPrebuilts ? prebuilts : undefined,
    tools: tools,
    // hb 只有工具仓里有源码包时才谈得上可用
    deps: await probeDependencies(extraPaths, found.has('hb'), repoPath, found),
  };
}

/** 判断目录本身是否就是工具仓（用户直接把工具仓根当工作区打开时） */
function isEnvRepoRoot(dir) {
  if (!fs.existsSync(dir)) return false;
  if (fs.existsSync(path.join(dir, 'prebuilts')) || fs.existsSync(path.join(dir, 'root-files'))) return true;
  return path.basename(path.resolve(dir)).toLowerCase() === DEVECO_REPO_DIR && fs.existsSync(path.join(dir, '.git'));
}

/** 工作区根对应的工具仓位置：默认是 <根>/deveco-device-code；若该子目录不存在而工作区根本身就是工具仓，则直接用工作区根 */
function resolveEnvRepoPath(workspaceRoot) {
  const nested = path.join(workspaceRoot, DEVECO_REPO_DIR);
  if (fs.existsSync(nested)) return nested;
  return isEnvRepoRoot(workspaceRoot) ? workspaceRoot : nested;
}

/** 「重新检测」的全部逻辑：扫描工具仓的 prebuilts，再探测本机安装情况 */
async function inspectToolchainLocally(options) {
  const opts = options || {};
  const envPaths = opts.envPaths || [];
  const log = opts.onLog || function () {};
  const workspaceRoot = opts.workspaceRoot;
  if (!workspaceRoot) {
    // 还没有工程目录：工具仓无从谈起，但本机 PATH 上的必装项仍要如实探测
    log('[检测] 还没有工程目录：只探测本机工具');
    return { ready: false, tools: [], deps: await probeDependencies(envPaths, false) };
  }
  const repo = resolveEnvRepoPath(workspaceRoot);
  if (!(await toolchainRepoReady(repo))) {
    // 工具仓还没拉下来：列表留空，等用户点「安装工具链」
    log('[检测] 工具仓尚未就绪：' + repo);
    return { workspaceRoot: workspaceRoot, repo: repo, ready: false, tools: [], deps: await probeDependencies(envPaths, false) };
  }
  log('[检测] 扫描工具仓：' + repo);
  const snapshot = await inspectToolchain(repo, envPaths);
  const installed = snapshot.deps.filter((dep) => dep.installed).length;
  log('[检测] 扫描完成：' + snapshot.tools.length + ' 个工具，必装项 ' + installed + '/' + snapshot.deps.length + ' 就绪');
  return {
    workspaceRoot: workspaceRoot,
    repo: snapshot.repo || repo,
    prebuilts: snapshot.prebuilts,
    ready: true,
    tools: snapshot.tools,
    deps: snapshot.deps,
  };
}

const USAGE = [
  '用法：toolchain-inspect.bat --root <工程目录> [选项]',
  '',
  '选项：',
  '  --root <目录>       用户打开的工程目录；省略时看环境变量 DEVECO_INSPECT_ROOT',
  '  --env-paths <JSON>  环境脚本写入 PATH 的目录，JSON 数组；省略时看环境变量 DEVECO_INSPECT_ENV_PATHS',
  '  --format <格式>     json（默认，一行信封）或 default（人读）',
  '  -h, --help          显示本帮助',
].join('\n');

/** 环境变量里的目录列表：用系统路径分隔符隔开，便于 .bat 直接透传而不必拼 JSON */
function envPathsFromEnv() {
  const raw = process.env.DEVECO_INSPECT_ENV_PATHS;
  if (!raw) return [];
  return raw
    .split(path.delimiter)
    .map((entry) => entry.replace(/^"|"$/g, '').trim())
    .filter((entry) => entry.length > 0 && path.isAbsolute(entry));
}

function parseArgs(argv) {
  const options = { envPaths: [], format: 'json', help: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const readValue = function (name) {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith('--')) throw new Error(name + ' 缺少取值');
      index += 1;
      return value;
    };
    switch (arg) {
      case '--root':
        options.root = readValue('--root');
        break;
      case '--env-paths': {
        const raw = readValue('--env-paths');
        let parsed;
        try {
          parsed = JSON.parse(raw);
        } catch {
          throw new Error('--env-paths 需要 JSON 数组，例如 ["D:/a","D:/b"]');
        }
        if (!Array.isArray(parsed)) throw new Error('--env-paths 需要 JSON 数组，例如 ["D:/a","D:/b"]');
        options.envPaths = parsed
          .map((entry) => (typeof entry === 'string' ? entry.trim() : ''))
          .filter((entry) => entry.length > 0 && path.isAbsolute(entry));
        break;
      }
      case '--format': {
        const value = readValue('--format');
        if (value !== 'json' && value !== 'default') throw new Error('--format 只能是 json 或 default');
        options.format = value;
        break;
      }
      case '-h':
      case '--help':
        options.help = true;
        break;
      default:
        throw new Error('未知参数：' + arg);
    }
  }
  return options;
}

/** 人读格式：一行一个工具，最后一行必装项 */
function renderDefault(payload) {
  const lines = [];
  if (payload.workspaceRoot) lines.push('工程目录：' + payload.workspaceRoot);
  lines.push('工具仓：' + (payload.repo || '未找到') + '（' + (payload.ready ? '已就绪' : '未就绪') + '）');
  if (payload.prebuilts) lines.push('prebuilts：' + payload.prebuilts);
  for (const tool of payload.tools) {
    const marks = [tool.required ? '必装' : '', tool.status, tool.version || ''].filter((part) => part.length > 0);
    const extra = [];
    if (tool.expected && tool.version_ok === false) extra.push('期望 ' + tool.expected);
    if (tool.source && tool.source !== 'project') extra.push('来自 ' + (tool.source === 'env' ? '环境变量' : '系统 PATH') + '，非本工程');
    lines.push('  ' + tool.id.padEnd(8) + ' ' + marks.join(' · ') + (extra.length ? '（' + extra.join('；') + '）' : '') + (tool.file ? ' ' + tool.file : ''));
  }
  lines.push('必装项：' + payload.deps.map((dep) => {
    if (dep.installed) return dep.id + '=已安装';
    if (dep.version_ok === false) return dep.id + '=版本不符(' + (dep.version || '未知') + '→期望 ' + (dep.expected || '未知') + ')';
    if (dep.source) return dep.id + '=未就绪(' + dep.source + ')';
    return dep.id + '=未安装';
  }).join(' '));
  return lines.join('\n');
}

function emit(payload, errors, format) {
  if (format === 'default') {
    if (payload) process.stdout.write(renderDefault(payload) + '\n');
    for (const error of errors) process.stderr.write(error + '\n');
    return;
  }
  const envelope = { ok: errors.length === 0 && payload !== null, data: payload, errors: errors, next_actions: [] };
  process.stdout.write(JSON.stringify(envelope) + '\n');
}

function errorText(error) {
  return error instanceof Error ? error.message : String(error);
}

async function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(errorText(error) + '\n' + USAGE + '\n');
    return 2;
  }
  if (options.help) {
    process.stdout.write(USAGE + '\n');
    return 0;
  }
  const log = function (line) {
    process.stderr.write(line + '\n');
  };
  // .bat 外壳用环境变量传参，命令行也可以直接传 --root / --env-paths
  const workspaceRoot = (options.root && options.root.trim()) || (process.env.DEVECO_INSPECT_ROOT || '').trim() || undefined;
  const envPaths = options.envPaths.length > 0 ? options.envPaths : envPathsFromEnv();
  try {
    const payload = await inspectToolchainLocally({ workspaceRoot: workspaceRoot, envPaths: envPaths, onLog: log });
    emit(payload, [], options.format);
    return 0;
  } catch (error) {
    const message = '重新检测失败：' + errorText(error);
    log(message);
    emit(null, [message], options.format);
    return 1;
  }
}

// 直接执行时跑 CLI；被 require 时只导出函数（测试里在同进程内调用，复用同一套逻辑）
if (require.main === module) {
  main().then(function (code) {
    process.exitCode = code;
  });
}

module.exports = {
  inspectToolchainLocally,
  inspectToolchain,
  scanPrebuilts,
  probeDependencies,
  resolveEnvRepoPath,
  isEnvRepoRoot,
  resolveTool,
  checkVersion,
  TOOLCHAIN_REQUIRED,
};
