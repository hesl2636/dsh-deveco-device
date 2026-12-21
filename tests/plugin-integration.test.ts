import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, afterEach } from 'vitest';
import { Context } from '@deepseek-ai/cordis';
import { assertObjectJsonSchema, assertSupportedJsonSchema, type ToolDefinition } from '@deepseek-ai/dsh-tools';
import type { CommandDefinition } from '@deepseek-ai/dsh-commands';
import type { SkillRegistration } from '@deepseek-ai/dsh-skill';
import * as plugin from '../src/index.js';
import { REGISTERED_TOOL_NAMES } from '../src/index.js';

function createMockHost() {
  const ctx = new Context();
  const registeredTools = new Map<string, ToolDefinition>();
  const registeredCommands = new Map<string, CommandDefinition>();
  const registeredSkills = new Map<string, SkillRegistration>();

  const toolsService = {
    register(tool: ToolDefinition) {
      assertObjectJsonSchema(tool.parameters);
      assertSupportedJsonSchema(tool.output.schema);
      registeredTools.set(tool.name, tool);
      return () => {
        registeredTools.delete(tool.name);
      };
    },
  };

  const commandsService = {
    register(cmd: CommandDefinition) {
      registeredCommands.set(cmd.name, cmd);
      return () => {
        registeredCommands.delete(cmd.name);
      };
    },
  };

  const skillsService = {
    register(skill: SkillRegistration) {
      registeredSkills.set(skill.name, skill);
      return () => {
        registeredSkills.delete(skill.name);
      };
    },
  };

  ctx.provide('tools' as never);
  ctx.provide('commands' as never);
  ctx.provide('skills' as never);
  ctx.set('tools' as never, toolsService as never);
  ctx.set('commands' as never, commandsService as never);
  ctx.set('skills' as never, skillsService as never);

  return { ctx, registeredTools, registeredCommands, registeredSkills };
}

describe('dsh-deveco-device Cordis plugin integration', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const d of tempDirs.splice(0)) {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });

  it('registers all 25 tools with valid DSH JSON Schemas, 44 skills, and 16 commands, then cleanly disposes', async () => {
    const { ctx, registeredTools, registeredCommands, registeredSkills } = createMockHost();
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-deveco-int-'));
    tempDirs.push(tmpDir);

    const fork = ctx.plugin(plugin, {
      projectDir: tmpDir,
      casesDir: path.join(tmpDir, 'user-cases'),
      enableLegacyCommandAliases: true,
    });
    await new Promise((r) => setImmediate(r));

    // 1. All 19 tools registered with validated schemas
    expect(registeredTools.size).toBe(REGISTERED_TOOL_NAMES.length);
    for (const toolName of REGISTERED_TOOL_NAMES) {
      expect(registeredTools.has(toolName)).toBe(true);
    }

    // 2. Core business skills + L1 drvport skills + 8 agent role skills registered with valid resourceBase paths
    const expectedSkills = [
      'oh-deveco-device',
      'oh-chipadapt-l0',
      'oh-conventions-review',
      'oh-keil',
      'task-design-planner',
      'task-intake',
      'validate',
      'driver-migration',
      'hm2b-workspace',
      'd21x-driver-port',
      'd21x-native-port',
      'oh-role-conductor',
      'oh-role-drvport-architect',
      'oh-role-drvport-worker',
      'oh-role-code-agent',
      'oh-role-code-reviewer',
      'oh-role-build-fix',
      'oh-role-debug-agent',
      'oh-role-debug-fixer',
      'oh-role-test-verifier',
    ];
    for (const skillName of expectedSkills) {
      const s = registeredSkills.get(skillName);
      expect(s, `missing skill ${skillName}`).toBeDefined();
      expect(s!.resourceBase?.kind).toBe('directory');
      if (s!.resourceBase?.kind === 'directory') {
        expect(fs.existsSync(s!.resourceBase.path)).toBe(true);
      }
    }

    // 3. Slash commands avoid built-in /feedback collision and include all 7 /hm2b-* commands
    expect(registeredCommands.has('feedback')).toBe(false);
    for (const cmd of [
      'hm2b-run',
      'hm2b-status',
      'hm2b-pause',
      'hm2b-resume',
      'hm2b-cancel',
      'hm2b-wsl',
      'hm2b-ui',
      'hm2b-parallel',
      'chipadapt',
      'oh-review',
      'oh-debug',
      'oh-feedback',
      'oh-keil',
      'oh-status',
      'code-review',
      'debug',
    ]) {
      expect(registeredCommands.has(cmd), `missing command /${cmd}`).toBe(true);
    }

    // 4. /oh-status runs directly without LLM
    const statusCmd = registeredCommands.get('oh-status')!;
    const statusRes = await statusCmd.handler({
      commandId: 'cmd-1' as never,
      agent: { id: 'sess-1' } as never,
      rawInput: 'list',
      attachments: [],
      signal: new AbortController().signal,
    });
    expect(statusRes.kind).toBe('success');
    expect(statusRes.text).toBeTruthy();

    // 5. Unloading plugin cleans up all registrations
    await fork.dispose();
    expect(registeredTools.size).toBe(0);
    expect(registeredCommands.size).toBe(0);
    expect(registeredSkills.size).toBe(0);
  });

  it('respects enableLegacyCommandAliases: false', async () => {
    const { ctx, registeredCommands } = createMockHost();
    const fork = ctx.plugin(plugin, { enableLegacyCommandAliases: false });
    await new Promise((r) => setImmediate(r));

    expect(registeredCommands.has('oh-review')).toBe(true);
    expect(registeredCommands.has('oh-debug')).toBe(true);
    expect(registeredCommands.has('code-review')).toBe(false);
    expect(registeredCommands.has('debug')).toBe(false);

    await fork.dispose();
  });

  it('satisfies DSH 0.3 plugin bundle manifest, locale, icon, and zero-lifecycle-script rules', () => {
    const pkgPath = path.resolve(process.cwd(), 'package.json');
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8')) as Record<string, any>;

    expect(pkg.dsh?.manifestVersion).toBe(1);
    expect(pkg.dsh?.bundle?.patch).toBe('./cordis.patch.yml');
    expect(pkg.engines?.dsh).toBe('>=0.3.0-rc.1 <0.4.0');

    // No install-time build scripts (avoids pnpm 11 / DSH build-script blocking)
    for (const hook of ['prepare', 'preinstall', 'install', 'postinstall']) {
      expect(pkg.scripts?.[hook]).toBeUndefined();
    }

    // Standard exports required by @deepseek-ai/dsh-app-boot readPluginMeta & dsh-client-modules
    expect(pkg.exports?.['./locale/*.json']).toBe('./locale/*.json');
    expect(pkg.exports?.['./package.json']).toBe('./package.json');
    expect(pkg.exports?.['./icon']).toBe('./assets/icon.svg');
    expect(pkg.exports?.['./client']?.default).toBe('./lib/client.js');
    expect(pkg.dsh?.client?.platform).toBe('web');

    // Locale metadata and icon file verification
    for (const loc of ['en.json', 'zh.json']) {
      const locJson = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'locale', loc), 'utf-8'));
      expect(typeof locJson.meta?.title).toBe('string');
      expect(locJson.meta.title.length).toBeGreaterThan(0);
      expect(typeof locJson.meta?.description).toBe('string');
      expect(locJson.meta.description.length).toBeGreaterThan(0);
    }
    const iconStat = fs.statSync(path.resolve(process.cwd(), 'assets', 'icon.svg'));
    expect(iconStat.size).toBeGreaterThan(0);
    expect(iconStat.size).toBeLessThan(256 * 1024);
  });
});
