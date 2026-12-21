import { defineConfig, type Options } from 'tsdown';

// tsdown 0.12 still sends these as top-level keys. Rolldown 1.x reads them under transform.
const inputOptions: Options['inputOptions'] = (options) => {
  const legacy = options as typeof options & Pick<NonNullable<typeof options.transform>, 'define' | 'inject'>;
  const { define, inject } = legacy;
  if (define || inject) {
    options.transform = { define, inject, ...options.transform };
    delete legacy.define;
    delete legacy.inject;
  }
};

export default defineConfig([
  {
    inputOptions,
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
    inputOptions,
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
