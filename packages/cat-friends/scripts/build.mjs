import { build } from 'esbuild';
import { rm } from 'node:fs/promises';

const root = new URL('../', import.meta.url);
await rm(new URL('dist/', root), { recursive: true, force: true });
await build({
  entryPoints: [new URL('src/index.ts', root).pathname],
  outfile: new URL('dist/index.js', root).pathname,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  logLevel: 'warning',
});
