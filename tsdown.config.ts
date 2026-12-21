import { defineConfig } from 'tsdown';

export default defineConfig([
  {
    entry: { index: 'src/index.ts' },
    format: ['esm'],
    outDir: 'lib',
    dts: false,
    clean: true,
    target: 'node22',
    platform: 'node',
    noExternal: ['js-yaml'],
    external: [/^@deepseek-ai\//, /^node:/],
  },
  {
    entry: { 'client.raw': 'src/client/index.ts' },
    format: ['cjs'],
    outDir: 'lib',
    dts: false,
    clean: false,
    target: 'es2022',
    platform: 'browser',
    external: ['react', /^@deepseek-ai\//],
  },
]);
