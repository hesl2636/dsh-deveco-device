import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, afterEach } from 'vitest';
import { setActiveConfig } from '../src/config.js';
import {
  resolveAssetsDir,
  resolveBundledCasesDir,
  resolveBundledTemplatesDir,
  resolveIntakeFormAssetsDir,
  resolvePluginRoot,
} from '../src/core/runtime-paths.js';
import { searchCasesBySignature } from '../src/core/case-search.js';
import { executeFeedback } from '../src/tools/feedback.js';

describe('runtime paths and dual-layer case library', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    setActiveConfig({});
    for (const d of tempDirs.splice(0)) {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });

  it('resolves all bundled asset directories without .opencode symlink', () => {
    expect(fs.existsSync(path.join(resolvePluginRoot(), 'package.json'))).toBe(true);
    expect(fs.existsSync(resolveAssetsDir())).toBe(true);
    expect(fs.existsSync(path.join(resolveBundledTemplatesDir(), 'chip-adapt-l0.json'))).toBe(true);
    expect(fs.existsSync(path.join(resolveBundledCasesDir(), 'templates', 'case.md'))).toBe(true);
    expect(fs.existsSync(path.join(resolveIntakeFormAssetsDir(), 'intake-form.html'))).toBe(true);
  });

  it('searches bundled chip cases purely in TypeScript and ranks verified_on matches first', () => {
    const tmpCases = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-cases-search-'));
    tempDirs.push(tmpCases);
    setActiveConfig({ casesDir: tmpCases });

    const res = searchCasesBySignature('undefined reference to rwnx_cal_', { chip: 'bk7238' });
    expect(res.ran).toBe(true);
    expect(res.hits.length).toBeGreaterThan(0);
    expect(res.hits[0].file).toContain('bk7238');
    expect(res.hits[0].layer).toBe('bundled');
  });

  it('promotes new cases to isolated user casesDir via preview -> execute and shadows bundled baseline on search', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-cases-promo-'));
    const userCases = path.join(tmpRoot, 'user-cases');
    const worktree = path.join(tmpRoot, 'oh-workspace');
    fs.mkdirSync(worktree, { recursive: true });
    tempDirs.push(tmpRoot);
    setActiveConfig({ casesDir: userCases, projectDir: worktree });

    const content = `---
signature:
  - "undefined reference to demo_custom_sym_42"
chip: demo99
phase: compile
levels: [L0]
task: validate_compile
verified_on: demo99
---

# demo99 缺失 demo_custom_sym_42 链接修复

## 症状

链接时报 undefined reference to demo_custom_sym_42。

## 根因

BUILD.gn 未将 demo_stub.c 加入 sources。

## 修复（可直接执行）

1. 在 device/soc/demo/demo99/BUILD.gn 中添加 demo_stub.c。

## 验证

\`\`\`bash
hb build -f
\`\`\`
`;

    const op = {
      action: 'create' as const,
      kind: 'case' as const,
      chip: 'demo99',
      document_name: 'compile-demo-custom-sym',
      content,
    };

    const preview = await executeFeedback({ mode: 'preview', operations: [op] }, { directory: worktree });
    expect(preview.metadata.success).toBe(true);
    const previewId = String(preview.metadata.preview_id);
    expect(previewId).toBeTruthy();

    // Execute without user_confirmed must fail
    const denied = await executeFeedback(
      { mode: 'execute', operations: [op], preview_id: previewId, user_confirmed: false },
      { directory: worktree },
    );
    expect(denied.metadata.success).toBe(false);

    // Execute with user_confirmed succeeds and writes into userCases, NOT bundled assets/cases
    const executed = await executeFeedback(
      { mode: 'execute', operations: [op], preview_id: previewId, user_confirmed: true },
      { directory: worktree },
    );
    expect(executed.metadata.success).toBe(true);

    const writtenFile = path.join(userCases, 'demo99', 'issues', 'compile-demo-custom-sym.md');
    expect(fs.existsSync(writtenFile)).toBe(true);
    expect(fs.existsSync(path.join(userCases, 'INDEX.md'))).toBe(true);
    expect(fs.existsSync(path.join(resolveBundledCasesDir(), 'demo99'))).toBe(false);

    // Dual-layer search immediately finds the newly promoted user case
    const lookup = searchCasesBySignature('undefined reference to demo_custom_sym_42', {
      worktree,
      chip: 'demo99',
    });
    expect(lookup.ran).toBe(true);
    expect(lookup.hits[0]?.layer).toBe('user');
    expect(lookup.hits[0]?.file).toBe('cases/demo99/issues/compile-demo-custom-sym.md');
  });
});
