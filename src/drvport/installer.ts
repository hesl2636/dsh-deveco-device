/**
 * Native DSH drvport pack installer & runner helper.
 *
 * Faithful port of `packages/cli/src/commands/drvport.ts` (L1-AI-Adapter) without
 * modifying any file, step, machine gate, platform contract, or `.sha256` sidecar
 * inside the 23-step `atomic-drvport` workflow pack.
 */
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  resolveBundledDrvportArchivePath,
  resolveBundledDrvportManifestPath,
  resolvePluginRoot,
} from '../core/runtime-paths.js';
import { toContent } from '../tools/shared/result.js';
import { readTarGzEntries } from './tar-extract.js';
import {
  installDrvportPackInTarget,
  runHm2bInTarget,
} from '../wsl/bridge.js';
import { resolveDrvportTarget } from '../wsl/target.js';

export const RUNNER_LAUNCHER = path.join('.hm2b', 'bin', 'hm2b.js');
export const INSTALL_RECORD = path.join('.drvport', 'deveco-install.json');
export const SKILLS_MIRROR = path.join('.agents', 'skills');
export const RUNNER_RECEIPTS_DIR = path.join('.hm2b', 'install', 'receipts');
export const RUNNER_RECEIPT_SCHEMA = 'hm2b.install/v2';

export interface PackManifestEntry {
  path: string;
  sha256: string;
  bytes: number;
  mode: string;
}

export interface PackManifest {
  schema: string;
  bundle: { id: string; version: string };
  engine: string;
  source?: { repo?: string; tag?: string };
  files: PackManifestEntry[];
}

export interface RunnerReceiptResync {
  receipt: string;
  pack_entries: number;
  resynced: number;
  updated_at: string;
}

export interface DrvportInstallResult {
  ok: boolean;
  code?: string;
  message?: string;
  project: string;
  bundle?: { id: string; version: string };
  engine?: string;
  files?: number;
  mirroredSkills?: number;
  receiptResync?: RunnerReceiptResync[];
  runner?: string;
  alreadyInstalled?: boolean;
}

function sha256Buffer(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex');
}

function sha256File(file: string): string {
  return sha256Buffer(fs.readFileSync(file));
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const keys = Object.keys(value as Record<string, unknown>).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson((value as Record<string, unknown>)[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function copyTree(src: string, dest: string): number {
  if (!fs.existsSync(src)) return 0;
  let count = 0;
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      count += copyTree(s, d);
    } else if (entry.isFile()) {
      fs.mkdirSync(path.dirname(d), { recursive: true });
      fs.copyFileSync(s, d);
      count += 1;
    }
  }
  return count;
}

export function loadBundledDrvportManifest(): PackManifest {
  const manifestPath = resolveBundledDrvportManifestPath();
  return JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as PackManifest;
}

export function isDrvportInstalled(projectRoot: string): {
  installed: boolean;
  engine?: string;
  bundle?: string;
} {
  const launcher = path.join(projectRoot, RUNNER_LAUNCHER);
  const runtimeFile = path.join(projectRoot, '.hm2b', 'install', 'runtime.json');
  if (!fs.existsSync(launcher) || !fs.existsSync(runtimeFile)) {
    return { installed: false };
  }
  try {
    const runtime = JSON.parse(fs.readFileSync(runtimeFile, 'utf8')) as {
      engine?: { version?: string };
      bundle?: { id?: string; version?: string };
    };
    return {
      installed: true,
      engine: typeof runtime?.engine?.version === 'string' ? runtime.engine.version : undefined,
      bundle:
        typeof runtime?.bundle?.id === 'string' && typeof runtime?.bundle?.version === 'string'
          ? `${runtime.bundle.id}@${runtime.bundle.version}`
          : undefined,
    };
  } catch {
    return { installed: true };
  }
}

function snapshotRunnerReceipts(
  project: string,
  manifest: PackManifest,
): Map<string, Record<string, unknown>> {
  const snapshot = new Map<string, Record<string, unknown>>();
  let projections: fs.Dirent[];
  try {
    projections = fs
      .readdirSync(path.join(project, RUNNER_RECEIPTS_DIR), { withFileTypes: true })
      .filter((entry) => entry.isDirectory());
  } catch {
    return snapshot;
  }
  for (const projection of projections) {
    const receiptPath = path.join(project, RUNNER_RECEIPTS_DIR, projection.name, `${manifest.bundle.id}.json`);
    if (!fs.existsSync(receiptPath)) continue;
    try {
      const parsed = JSON.parse(fs.readFileSync(receiptPath, 'utf8')) as unknown;
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
        snapshot.set(receiptPath, parsed as Record<string, unknown>);
      }
    } catch {
      // Corrupted receipt treated as absent
    }
  }
  return snapshot;
}

function refreshRunnerReceipts(
  project: string,
  manifest: PackManifest,
  before: Map<string, Record<string, unknown>>,
): RunnerReceiptResync[] {
  let projections: fs.Dirent[];
  try {
    projections = fs
      .readdirSync(path.join(project, RUNNER_RECEIPTS_DIR), { withFileTypes: true })
      .filter((entry) => entry.isDirectory());
  } catch {
    return [];
  }
  const packPaths = new Set(manifest.files.map((entry) => entry.path));
  const out: RunnerReceiptResync[] = [];
  for (const projection of projections) {
    const receiptPath = path.join(project, RUNNER_RECEIPTS_DIR, projection.name, `${manifest.bundle.id}.json`);
    if (!fs.existsSync(receiptPath)) continue;
    let receipt: Record<string, unknown>;
    try {
      receipt = JSON.parse(fs.readFileSync(receiptPath, 'utf8')) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (receipt.schema !== RUNNER_RECEIPT_SCHEMA || !Array.isArray(receipt.files)) continue;
    const entries = receipt.files as Array<Record<string, unknown>>;
    let packEntries = 0;
    let resynced = 0;
    let changed = false;
    for (const entry of entries) {
      if (typeof entry.path !== 'string' || typeof entry.sha256 !== 'string') continue;
      if (!packPaths.has(entry.path)) continue;
      packEntries += 1;
      const disk = path.join(project, entry.path);
      if (!fs.existsSync(disk) || !fs.statSync(disk).isFile()) continue;
      const actual = sha256File(disk);
      if (actual !== entry.sha256) {
        entry.sha256 = actual;
        resynced += 1;
        changed = true;
      }
    }
    if (!changed) continue;
    const previous = before.get(receiptPath);
    let updatedAt = new Date().toISOString();
    if (previous && typeof previous.updated_at === 'string') {
      const candidate = { ...receipt, updated_at: previous.updated_at };
      if (canonicalJson(candidate) === canonicalJson(previous)) updatedAt = previous.updated_at;
    }
    receipt.updated_at = updatedAt;
    fs.writeFileSync(receiptPath, `${JSON.stringify(receipt, null, 2)}\n`);
    out.push({
      receipt: path.relative(project, receiptPath),
      pack_entries: packEntries,
      resynced,
      updated_at: updatedAt,
    });
  }
  return out;
}

/**
 * Install the verbatim `drvport/pack` (23-step `atomic-drvport` workflow, `.hm2b` runner,
 * `.drvport` machine gates & `d21x` contracts, skills, tasks, workflows) into `projectRoot`.
 */
export function installDrvportPack(
  projectRoot: string,
  options?: { force?: boolean },
): DrvportInstallResult {
  const project = path.resolve(projectRoot);
  if (!fs.existsSync(project) || !fs.statSync(project).isDirectory()) {
    return {
      ok: false,
      code: 'PROJECT_NOT_FOUND',
      message: `目标项目根不存在或不是目录：${project}`,
      project,
    };
  }

  const pluginRoot = path.resolve(resolvePluginRoot());
  if (project === pluginRoot) {
    return {
      ok: false,
      code: 'SAME_AS_PLUGIN_ROOT',
      message: '目标项目根不能是 dsh-deveco-device 插件包自身目录',
      project,
    };
  }

  let manifest: PackManifest;
  try {
    manifest = loadBundledDrvportManifest();
  } catch (error) {
    return {
      ok: false,
      code: 'MANIFEST_INVALID',
      message: `读取内置 drvport/manifest.json 失败：${error instanceof Error ? error.message : String(error)}`,
      project,
    };
  }

  const archivePath = resolveBundledDrvportArchivePath();
  if (!fs.existsSync(archivePath)) {
    return {
      ok: false,
      code: 'ARCHIVE_MISSING',
      message: `内置能力包归档缺失：${archivePath}`,
      project,
    };
  }

  let entries: ReturnType<typeof readTarGzEntries>;
  try {
    entries = readTarGzEntries(archivePath);
  } catch (error) {
    return {
      ok: false,
      code: 'ARCHIVE_INVALID',
      message: `解压 drvport 能力包归档失败：${error instanceof Error ? error.message : String(error)}`,
      project,
    };
  }

  const bad: string[] = [];
  for (const entry of manifest.files) {
    const key = entry.path.replace(/\\/g, '/');
    const tarEntry = entries.get(key);
    if (!tarEntry || sha256Buffer(tarEntry.content) !== entry.sha256) {
      bad.push(entry.path);
    }
  }
  if (bad.length > 0) {
    return {
      ok: false,
      code: 'PACK_VERIFY_FAILED',
      message: `能力包 SHA-256 校验失败（${bad.length} 个文件缺失或哈希不符）：${bad.slice(0, 5).join('、')}${bad.length > 5 ? ' …' : ''}`,
      project,
    };
  }

  const existing = isDrvportInstalled(project);
  if (existing.installed && existing.engine && existing.engine !== manifest.engine && !options?.force) {
    return {
      ok: false,
      code: 'VERSION_CONFLICT',
      message: `项目已安装 engine ${existing.engine}，与能力包 ${manifest.engine} 不一致；传 force=true 覆盖安装（运行态 .hm2b/runs 与证据目录不受影响）`,
      project,
    };
  }

  const receiptsBefore = snapshotRunnerReceipts(project, manifest);
  for (const entry of manifest.files) {
    const key = entry.path.replace(/\\/g, '/');
    const tarEntry = entries.get(key)!;
    const dest = path.join(project, entry.path);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, tarEntry.content);
    try {
      fs.chmodSync(dest, entry.mode === '0755' ? 0o755 : 0o644);
    } catch {
      // Ignore chmod errors on filesystems that don't support POSIX mode bits
    }
  }

  const mirroredSkills = copyTree(path.join(project, 'skills'), path.join(project, SKILLS_MIRROR));

  const portableRepo =
    manifest.source?.repo && manifest.source?.tag
      ? `${manifest.source.repo}@${manifest.source.tag}`
      : `${manifest.bundle.id}@${manifest.bundle.version}`;

  const record = {
    schema: 'deveco.drvport-install/v1',
    bundle: manifest.bundle,
    engine: manifest.engine,
    files: manifest.files.length,
    mirrored_skills_dir: SKILLS_MIRROR,
    repo: portableRepo,
    local_checkout: pluginRoot,
    local_checkout_note: 'local，非运行依赖：仅记录本次安装源的本地插件绝对路径，不参与 repo 便携判断',
    installed_at: new Date().toISOString(),
  };
  fs.mkdirSync(path.join(project, '.drvport'), { recursive: true });
  fs.writeFileSync(path.join(project, INSTALL_RECORD), `${JSON.stringify(record, null, 2)}\n`);

  const receiptResync = refreshRunnerReceipts(project, manifest, receiptsBefore);

  return {
    ok: true,
    project,
    bundle: manifest.bundle,
    engine: manifest.engine,
    files: manifest.files.length,
    mirroredSkills,
    receiptResync,
    runner: path.join(project, RUNNER_LAUNCHER),
  };
}

export function resolveNodeInvocation(): { command: string; env?: NodeJS.ProcessEnv } {
  const custom = process.env.HM2B_NODE_BIN?.trim();
  if (custom) {
    return { command: custom };
  }
  const exeBase = path.basename(process.execPath).toLowerCase();
  if (exeBase === 'node' || exeBase === 'node.exe') {
    return { command: process.execPath };
  }
  // Inside Electron (DeepSeek Harness Desktop), prefer `node` on PATH so child scripts
  // spawned by `hook.mjs` inherit a standard Node binary; fall back gracefully.
  return { command: 'node' };
}

export function runHm2bRunner(
  projectRoot: string,
  runnerArgs: string[],
  options?: { timeoutMs?: number; input?: string },
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  const timeoutMs = options?.timeoutMs ?? 30_000;
  const launcher = path.join(projectRoot, RUNNER_LAUNCHER);
  const { command, env } = resolveNodeInvocation();

  return new Promise((resolve) => {
    let settled = false;
    let timer: NodeJS.Timeout | undefined;
    const finish = (value: { exitCode: number; stdout: string; stderr: string }) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(value);
    };

    let child;
    try {
      child = spawn(command, [launcher, ...runnerArgs], {
        cwd: projectRoot,
        env: env ? { ...process.env, ...env } : process.env,
        shell: false,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (error) {
      finish({ exitCode: 1, stdout: '', stderr: error instanceof Error ? error.message : String(error) });
      return;
    }

    let stdout = '';
    let stderr = '';
    timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        // ignore
      }
      finish({ exitCode: 1, stdout, stderr: `${stderr}\ntimeout after ${timeoutMs}ms` });
    }, timeoutMs);
    timer.unref?.();

    child.stdout?.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', (error) => {
      finish({ exitCode: 1, stdout, stderr: `${stderr}${error.message}` });
    });
    child.on('close', (code) => {
      finish({ exitCode: code ?? 1, stdout, stderr });
    });
    try {
      child.stdin.end(options?.input ?? '');
    } catch {
      // ignore
    }
  });
}

interface DrvportInstallToolArgs {
  project?: string;
  force?: boolean;
  verify_platform?: string;
}

/**
 * DSH tool factory `oh_drvport_install`: installs the verbatim 23-step `atomic-drvport`
 * capability pack into the target workspace (DSH equivalent of `deveco-device-cli drvport install`).
 */
export function createTool(location: string) {
  return {
    name: 'oh_drvport_install',
    description:
      '将内置的 drvport 驱动迁移 23 步流水线能力包（.hm2b 运行器、21 道机器门禁、d21x 平台契约、技能与工作流）原样校验并安装到目标工作区根。可选安装后直接执行 `hm2b platform check <platform>` 验证平台就绪。',
    input: {
      type: 'object' as const,
      properties: {
        project: {
          type: 'string',
          description: '目标工作区根路径；省略时默认使用当前 DSH 会话工作目录。',
        },
        force: {
          type: 'boolean',
          description: '当项目已安装不同 engine 版本时是否强制覆盖安装（运行态 .hm2b/runs 与证据目录不受影响），默认 false。',
        },
        verify_platform: {
          type: 'string',
          description: '安装后可选执行平台就绪检查（如 "d21x"），调用 `node .hm2b/bin/hm2b.js platform check <platform>`。',
        },
      },
      required: [],
      additionalProperties: false,
    },
    async execute(args: DrvportInstallToolArgs) {
      const targetRoot = args.project?.trim() ? path.resolve(location, args.project.trim()) : path.resolve(location);
      const execTarget = resolveDrvportTarget(targetRoot);
      const res = await installDrvportPackInTarget(execTarget, { force: args.force === true });
      if (!res.ok) {
        return toContent({
          title: `drvport 安装失败（${res.code ?? 'ERROR'}）`,
          output: res.message ?? '未知安装错误',
          metadata: { action: 'oh_drvport_install', target: execTarget, ...res },
        });
      }

      const targetLabel =
        execTarget.mode === 'wsl'
          ? `WSL (${execTarget.distro}) ${res.project}`
          : res.project;
      const lines = [
        `已校验并原样安装 drvport 能力包到：${targetLabel}`,
        `- Bundle: ${res.bundle?.id}@${res.bundle?.version}`,
        `- Engine: ${res.engine}`,
        `- 文件数: ${res.files}（SHA-256 全量校验通过），镜像技能文件: ${res.mirroredSkills}`,
        `- Runner: ${res.runner}`,
      ];

      let platformCheck: { platform: string; exitCode: number; output: string } | undefined;
      const platform = args.verify_platform?.trim();
      if (platform) {
        const check = await runHm2bInTarget(execTarget, ['platform', 'check', platform], { timeoutMs: 30_000 });
        const output = [check.stdout.trim(), check.stderr.trim()].filter(Boolean).join('\n');
        platformCheck = { platform, exitCode: check.exitCode, output };
        lines.push(
          '',
          `平台检查 \`node .hm2b/bin/hm2b.js platform check ${platform}\`（exit=${check.exitCode}）：`,
          output || '(无输出)',
        );
      } else {
        lines.push(
          '',
          '下一步：',
          '- 校验平台就绪：`node .hm2b/bin/hm2b.js platform check d21x`',
          '- 启动流水线：`/hm2b-run d21x <厂商原始代码链接（含驱动）> <目标 LiteOS 代码链接>`',
        );
      }

      return toContent({
        title: `drvport 能力包安装完成（${res.bundle?.id}@${res.bundle?.version}）`,
        output: lines.join('\n'),
        metadata: {
          action: 'oh_drvport_install',
          target: execTarget,
          ...res,
          ...(platformCheck ? { platformCheck } : {}),
        },
      });
    },
  };
}
