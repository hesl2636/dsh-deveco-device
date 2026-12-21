import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, afterEach } from 'vitest';
import { loadTemplates, matchTemplates } from '../src/conductor/core/templates.js';
import { createTool as createScaffold } from '../src/tools/scaffold.js';
import { createTool as createOhKeil } from '../src/native-tools/oh_keil.js';
import { createTool as createOhSource } from '../src/native-tools/oh_source.js';
import { createTool as createOhSerial } from '../src/native-tools/oh_serial.js';
import { createTool as createOhEnv } from '../src/native-tools/oh_env.js';
import { yamlParse } from '../src/tools/shared/proc.js';

describe('conductor templates, scaffold YAML parsing, and native-ported CLI tools', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const d of tempDirs.splice(0)) {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });

  it('loads bundled DAG templates in a clean workspace with no .opencode directory', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-tpl-'));
    tempDirs.push(tmpDir);

    const templates = loadTemplates(tmpDir);
    expect(templates.length).toBeGreaterThanOrEqual(2);
    expect(templates.map((t) => t.name)).toContain('chip-adapt-l0');
    expect(templates.map((t) => t.name)).toContain('xts-l0');

    const matched = matchTemplates('适配 nrf52832 并通过 XTS 测试', 'L0', templates);
    expect(matched.length).toBeGreaterThanOrEqual(1);
  });

  it('parses YAML natively in Node ESM via js-yaml and scaffolds Cortex-M L0 structure', async () => {
    const parsed = yamlParse('foo: bar\nlist:\n  - a\n  - b\n') as Record<string, unknown>;
    expect(parsed).toEqual({ foo: 'bar', list: ['a', 'b'] });

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-scaffold-'));
    tempDirs.push(tmpDir);

    const scaffold = createScaffold(tmpDir);
    const res = await scaffold.execute(
      {
        socVendor: 'nordic',
        socName: 'nrf52832',
        prodVendor: 'nordic',
        prodName: 'nrf52832',
        boardName: 'nrf52832_dk',
        systemLevel: 'L0',
        archType: 'cortex-m4',
      } as never,
      {},
    );
    expect(res.content).toContain('nordic');
    expect(res.content).toContain('nrf52832');
    expect(fs.existsSync(path.join(tmpDir, 'vendor', 'nordic', 'nrf52832', 'config.json'))).toBe(true);
    expect(fs.existsSync(path.join(tmpDir, 'device', 'soc', 'nordic', 'nrf52832', 'BUILD.gn'))).toBe(true);
  });

  it('validates oh_keil, oh_source, oh_serial, and oh_env cleanly without calling process.exit', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-native-'));
    tempDirs.push(tmpDir);

    const keil = createOhKeil(tmpDir);
    const keilRes = await keil.execute({ action: 'open' }, {});
    expect(keilRes.content).toContain('project_required');

    const source = createOhSource(tmpDir);
    const sourceRes = await source.execute({ action: 'sync', directory: tmpDir }, {});
    expect(sourceRes.content).toContain('not_initialized');

    const serial = createOhSerial(tmpDir);
    const serialReadRes = await serial.execute({ action: 'read' }, {});
    expect(serialReadRes.content).toContain('port_required');

    const env = createOhEnv(tmpDir);
    const envRes = await env.execute({ action: 'check', root: tmpDir }, {});
    expect(envRes.content).toBeTruthy();
  });
});
