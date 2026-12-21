/**
 * Single source of truth for plugin asset directories, dual-layer case storage,
 * and dynamic OpenHarmony workspace resolution (no .opencode symlink required).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getActiveConfig } from '../config.js';

const DEFAULT_USER_DATA_SUBDIR = path.join('.dsh', 'deveco-device');
const DEFAULT_USER_CASES_SUBDIR = path.join(DEFAULT_USER_DATA_SUBDIR, 'cases');

let cachedPluginRoot: string | null = null;

/**
 * Locate the package root of `dsh-deveco-device` containing `assets/` and `package.json`.
 * Works identically from compiled `lib/index.js`, `src/`, and Vitest runs.
 */
export function resolvePluginRoot(): string {
  if (cachedPluginRoot && fs.existsSync(cachedPluginRoot)) {
    return cachedPluginRoot;
  }
  const envRoot = process.env.DSH_DEVECO_PLUGIN_ROOT?.trim();
  if (envRoot && fs.existsSync(path.join(envRoot, 'assets'))) {
    cachedPluginRoot = path.resolve(envRoot);
    return cachedPluginRoot;
  }
  let dir = path.dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 8; i++) {
    if (
      fs.existsSync(path.join(dir, 'package.json')) &&
      fs.existsSync(path.join(dir, 'assets'))
    ) {
      cachedPluginRoot = dir;
      return dir;
    }
    const parent = path.dirname(dir);
    if (parent === dir) {
      break;
    }
    dir = parent;
  }
  // Fallback to cwd if running inside the repo directly
  const fallback = process.cwd();
  cachedPluginRoot = fallback;
  return fallback;
}

/** Reset cached plugin root (used by tests). */
export function resetPluginRootCache(): void {
  cachedPluginRoot = null;
}

export function resolveAssetsDir(): string {
  return path.join(resolvePluginRoot(), 'assets');
}

export function resolveBundledSkillsDir(): string {
  return path.join(resolveAssetsDir(), 'skills');
}

export function resolveBundledAgentsDir(): string {
  return path.join(resolveAssetsDir(), 'agents');
}

export function resolveBundledTemplatesDir(): string {
  return path.join(resolveAssetsDir(), 'templates');
}

export function resolveBundledRulesDir(): string {
  return path.join(resolveAssetsDir(), 'rules');
}

export function resolveBundledCasesDir(): string {
  return path.join(resolveAssetsDir(), 'cases');
}

export function resolveIntakeFormAssetsDir(): string {
  return path.join(resolveAssetsDir(), 'intake-form');
}

export function resolveBundledScriptsDir(): string {
  return path.join(resolveAssetsDir(), 'scripts');
}

export function resolveBundledDrvportDir(): string {
  return path.join(resolveAssetsDir(), 'drvport');
}

export function resolveBundledDrvportManifestPath(): string {
  return path.join(resolveBundledDrvportDir(), 'manifest.json');
}

export function resolveBundledDrvportArchivePath(): string {
  return path.join(resolveBundledDrvportDir(), 'pack.tar.gz');
}

export function resolveBundledDrvportSkillsDir(): string {
  return path.join(resolveBundledDrvportDir(), 'skills');
}

/**
 * Resolve the persistent writable user case library directory.
 * Priority: plugin config.casesDir > DSH_DEVECO_CASES_DIR env > ~/.dsh/deveco-device/cases
 */
export function resolveUserCasesDir(): string {
  const cfgDir = getActiveConfig().casesDir?.trim();
  if (cfgDir) {
    return path.resolve(expandHome(cfgDir));
  }
  const envDir = process.env.DSH_DEVECO_CASES_DIR?.trim();
  if (envDir) {
    return path.resolve(expandHome(envDir));
  }
  const dshHome = process.env.DSH_HOME?.trim();
  if (dshHome) {
    return path.join(path.resolve(expandHome(dshHome)), 'deveco-device', 'cases');
  }
  return path.join(os.homedir(), DEFAULT_USER_CASES_SUBDIR);
}

/**
 * Ensure the user writable cases directory exists and has baseline templates copied
 * when missing so validation and /oh-feedback work seamlessly on a clean machine.
 */
export function ensureUserCasesDir(): string {
  const userDir = resolveUserCasesDir();
  fs.mkdirSync(userDir, { recursive: true });
  const userTemplates = path.join(userDir, 'templates');
  const bundledTemplates = path.join(resolveBundledCasesDir(), 'templates');
  if (!fs.existsSync(userTemplates) && fs.existsSync(bundledTemplates)) {
    fs.cpSync(bundledTemplates, userTemplates, { recursive: true });
  }
  return userDir;
}

/**
 * Resolve all readable case library layers in priority order:
 * 1. Writable user layer (promotions & custom overrides)
 * 2. Optional workspace-local cases/ directory (if it contains templates/ or chip dirs)
 * 3. Bundled read-only baseline cases/ packaged with dsh-deveco-device
 */
export function resolveCaseSearchRoots(worktree?: string): string[] {
  const roots: string[] = [];
  const seen = new Set<string>();
  const add = (dir: string | undefined) => {
    if (!dir) return;
    const abs = path.resolve(dir);
    if (!seen.has(abs) && fs.existsSync(abs)) {
      seen.add(abs);
      roots.push(abs);
    }
  };

  add(resolveUserCasesDir());
  if (worktree) {
    const wsCases = path.join(worktree, 'cases');
    if (fs.existsSync(path.join(wsCases, 'templates'))) {
      add(wsCases);
    }
  }
  add(resolveBundledCasesDir());
  return roots;
}

/**
 * Resolve writable cases root for /oh-feedback promotion.
 * If worktree explicitly hosts a full cases repo with templates/ AND user did not set casesDir,
 * keep writing to userCasesDir by default so plugin/OH repos remain clean unless configured.
 */
export function resolveWritableCasesRoot(): string {
  return ensureUserCasesDir();
}

/**
 * Resolve a skill directory by name from bundled skills first, then workspace/user skill locations.
 */
export function resolveSkillDir(skillName: string, worktree?: string): string | null {
  const candidates: string[] = [];
  if (worktree) {
    candidates.push(
      path.join(worktree, '.dsh', 'skills', skillName),
      path.join(worktree, '.agents', 'skills', skillName),
    );
  }
  candidates.push(
    path.join(resolveBundledSkillsDir(), skillName),
    path.join(resolveBundledDrvportSkillsDir(), skillName),
    path.join(os.homedir(), '.dsh', 'skills', skillName),
    path.join(os.homedir(), '.agents', 'skills', skillName),
  );
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'SKILL.md'))) {
      return dir;
    }
  }
  return null;
}

/**
 * Resolve an asset file from bundled skills (e.g. `oh-chipadapt-l0/contracts/import_kernel.contract.yml`).
 */
export function resolveBundledSkillPath(...segments: string[]): string {
  return path.join(resolveBundledSkillsDir(), ...segments);
}

/**
 * Resolve the active OpenHarmony workspace root.
 * Priority: explicit context.worktree/directory > plugin config.projectDir > DSH_DEVECO_WORKTREE > cwd
 */
export function resolveWorkspaceRoot(context?: { worktree?: string; directory?: string }): string {
  const explicit = context?.worktree?.trim() || context?.directory?.trim();
  if (explicit && fs.existsSync(explicit)) {
    return path.resolve(explicit);
  }
  const cfgProject = getActiveConfig().projectDir?.trim();
  if (cfgProject && fs.existsSync(expandHome(cfgProject))) {
    return path.resolve(expandHome(cfgProject));
  }
  const envWt = process.env.DSH_DEVECO_WORKTREE?.trim() || process.env.OPENCODE_WORKTREE?.trim();
  if (envWt && fs.existsSync(expandHome(envWt))) {
    return path.resolve(expandHome(envWt));
  }
  return process.cwd();
}

export function expandHome(p: string): string {
  if (p === '~') return os.homedir();
  if (p.startsWith('~/') || p.startsWith('~\\')) {
    return path.join(os.homedir(), p.slice(2));
  }
  return p;
}
