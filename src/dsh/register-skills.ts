/**
 * Registers all bundled OpenHarmony skills and 7 specialist Agent role skills
 * into DSH's native `ctx.skills` registry with directory `resourceBase`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { load as yamlLoad } from 'js-yaml';
import type { Context } from '@deepseek-ai/cordis';
import type { SkillRegistry } from '@deepseek-ai/dsh-skill';
import {
  resolveBundledAgentsDir,
  resolveBundledDrvportSkillsDir,
  resolveBundledSkillsDir,
} from '../core/runtime-paths.js';
import { getActiveConfig } from '../config.js';

interface ParsedSkillFile {
  name: string;
  description: string;
  whenToUse?: string;
  body: string;
  metadata?: Record<string, unknown>;
}

const FRONTMATTER_RE = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/;

function parseMarkdownWithFrontmatter(
  filePath: string,
  fallbackName: string,
): ParsedSkillFile | null {
  let raw: string;
  try {
    raw = fs.readFileSync(filePath, 'utf-8');
  } catch {
    return null;
  }
  const m = raw.match(FRONTMATTER_RE);
  if (!m) {
    return {
      name: fallbackName,
      description: `OpenHarmony skill: ${fallbackName}`,
      body: raw.trim(),
    };
  }
  let fm: Record<string, unknown> = {};
  try {
    const loaded = yamlLoad(m[1]);
    if (loaded && typeof loaded === 'object' && !Array.isArray(loaded)) {
      fm = loaded as Record<string, unknown>;
    }
  } catch { /* fall back to defaults */ }

  const name = typeof fm.name === 'string' && fm.name.trim() ? fm.name.trim() : fallbackName;
  const description =
    typeof fm.description === 'string' && fm.description.trim()
      ? fm.description.trim()
      : `OpenHarmony skill: ${name}`;
  const whenToUse = typeof fm.whenToUse === 'string' ? fm.whenToUse.trim() : undefined;

  return {
    name,
    description,
    whenToUse,
    body: m[2].trim(),
    metadata: fm,
  };
}

export function registerAllSkills(ctx: Context): () => void {
  const skills = (ctx as unknown as { skills?: SkillRegistry }).skills;
  if (!skills || typeof skills.register !== 'function') {
    return () => {};
  }

  const disposers: Array<() => void> = [];
  const registeredSkillNames = new Set<string>();

  const registerSkillDirectoryTree = (rootDir: string, options?: { wslBridgeNotice?: boolean }) => {
    if (!fs.existsSync(rootDir)) return;
    const entries = fs.readdirSync(rootDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    const addWslNotice =
      options?.wslBridgeNotice === true &&
      process.platform === 'win32' &&
      getActiveConfig().enableWslBridge !== false;
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const skillDir = path.join(rootDir, entry.name);
      const skillMd = path.join(skillDir, 'SKILL.md');
      if (!fs.existsSync(skillMd)) continue;
      const parsed = parseMarkdownWithFrontmatter(skillMd, entry.name);
      if (!parsed || registeredSkillNames.has(parsed.name)) continue;
      const wslPrefix = addWslNotice
        ? `> **Windows→WSL 桥接路径提示**：若当前会话运行在 WSL 目录 \`<linuxWorkdir>\`，本技能引用的 \`scripts/\`、\`references/\`、\`templates/\`、\`assets/\` 相对路径均位于 WSL 工作目录下的 \`skills/${entry.name}/...\`（例如 \`skills/${entry.name}/scripts/...\`）。请一律通过 \`oh_wsl_exec\` / \`oh_wsl_fs\` 访问 WSL 侧副本，**切勿**把本技能在 Windows 宿主机上的 \`resourceBase\` 路径直接传给 Linux 命令。\n\n`
        : '';
      try {
        const dispose = skills.register({
          name: parsed.name,
          description: parsed.description,
          ...(parsed.whenToUse ? { whenToUse: parsed.whenToUse } : {}),
          content: `${wslPrefix}${parsed.body}`,
          path: skillMd,
          source: 'bundled',
          provider: 'dsh-deveco-device',
          resourceBase: { kind: 'directory', path: skillDir },
          invocation: { modelInvocable: true, userInvocable: true },
          ...(parsed.metadata ? { metadata: parsed.metadata } : {}),
        });
        registeredSkillNames.add(parsed.name);
        if (typeof dispose === 'function') disposers.push(dispose);
      } catch (error) {
        ctx.logger?.warn?.(
          'dsh-deveco-device: failed to register skill %s (%s)',
          parsed.name,
          error instanceof Error ? error.message : String(error),
        );
      }
    }
  };

  // 1. Register bundled business skills from assets/skills/*/SKILL.md
  registerSkillDirectoryTree(resolveBundledSkillsDir());

  // 2. Register all 28 L1-AI-Adapter drvport skills from assets/drvport/skills/*/SKILL.md
  registerSkillDirectoryTree(resolveBundledDrvportSkillsDir(), { wslBridgeNotice: true });

  // 3. Register specialist Agent role definitions as model-invocable role skills (`oh-role-*`)
  const agentsRoot = resolveBundledAgentsDir();
  if (fs.existsSync(agentsRoot)) {
    const files = fs.readdirSync(agentsRoot).filter((f) => f.endsWith('.md')).sort();
    for (const file of files) {
      const base = path.basename(file, '.md');
      const roleSkillName = `oh-role-${base}`;
      const agentMd = path.join(agentsRoot, file);
      const parsed = parseMarkdownWithFrontmatter(agentMd, roleSkillName);
      if (!parsed) continue;
      try {
        const dispose = skills.register({
          name: roleSkillName,
          description: parsed.description,
          content: parsed.body,
          path: agentMd,
          source: 'bundled',
          provider: 'dsh-deveco-device',
          resourceBase: { kind: 'directory', path: agentsRoot },
          invocation: {
            modelInvocable: true,
            userInvocable: base === 'conductor' || base === 'drvport-architect',
          },
          ...(parsed.metadata ? { metadata: parsed.metadata } : {}),
        });
        if (typeof dispose === 'function') disposers.push(dispose);
      } catch (error) {
        ctx.logger?.warn?.(
          'dsh-deveco-device: failed to register role skill %s (%s)',
          roleSkillName,
          error instanceof Error ? error.message : String(error),
        );
      }
    }
  }

  return () => {
    for (const d of disposers.splice(0).reverse()) {
      try {
        d();
      } catch { /* ignore teardown errors */ }
    }
  };
}
