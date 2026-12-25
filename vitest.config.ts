import { defineConfig } from 'vitest/config';

/**
 * Vite's SSR transform prepends its module-runner helpers before esbuild sees
 * the module, so a leading `#!/usr/bin/env node` shebang is no longer on line
 * 1 of the transformed source and Node rejects it with
 * `SyntaxError: Invalid or unexpected token` (Vite 7.3.8, seen with
 * assets/driver-batch/aiburn.mjs). Strip the shebang before the SSR transform
 * runs the same way Node's own loader would; the file on disk is untouched.
 */
const stripDriverBatchShebang = () => ({
  name: 'dsh:strip-driver-batch-shebang',
  enforce: 'pre' as const,
  transform(code: string, id: string) {
    const cleanId = id.split('?')[0].replaceAll('\\', '/');
    if (!cleanId.endsWith('.mjs') || !cleanId.includes('/assets/driver-batch/')) return null;
    if (!code.startsWith('#!')) return null;
    return { code: '//' + code.slice(2), map: null };
  },
});

export default defineConfig({
  plugins: [stripDriverBatchShebang()],
  test: {
    environment: 'node',
    setupFiles: ['tests/setup.ts'],
    include: ['tests/**/*.test.ts'],
    testTimeout: 15000,
    // The suite mixes several real-WSL files (each wsl.exe round-trip is
    // ~1s and they share one WSL VM), node-spawning driver-loop tests and
    // tight real-timer tests. With Vitest's default of one worker per logical
    // CPU (16 here) those contend: a 10.9s unattended-resilience test blew its
    // 30s budget and its late spies then poisoned the next test. Cap at 4
    // workers so default `pnpm run test` is deterministic; use
    // `--maxWorkers=N` to override locally.
    maxWorkers: 4,
  },
});
