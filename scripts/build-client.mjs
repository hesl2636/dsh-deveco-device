/**
 * Wraps the tsdown-compiled CJS client bundle (`lib/client.raw.cjs`) into DSH's
 * `window.__ModuleLoader__.load({ id: "dsh-deveco-device", factory })` format
 * (`lib/client.js`) required by `@deepseek-ai/dsh-client-modules`.
 */
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const rawPath = path.join(root, 'lib', 'client.raw.cjs');
const outPath = path.join(root, 'lib', 'client.js');

if (!fs.existsSync(rawPath)) {
  throw new Error(`Expected compiled client bundle at ${rawPath}`);
}

const rawCode = fs.readFileSync(rawPath, 'utf8');
const wrapped = [
  '/* Built for @deepseek-ai/dsh-client-modules */',
  'window.__ModuleLoader__.load({',
  '  id: "dsh-deveco-device",',
  '  factory: function(require) {',
  '    var module = { exports: {} };',
  '    var exports = module.exports;',
  '    Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });',
  rawCode,
  '    return module.exports;',
  '  }',
  '});',
  '',
].join('\n');

fs.writeFileSync(outPath, wrapped, 'utf8');
fs.rmSync(rawPath, { force: true });
console.log(`Wrapped DSH client bundle: ${path.relative(root, outPath)} (${(Buffer.byteLength(wrapped, 'utf8') / 1024).toFixed(1)} kB)`);
