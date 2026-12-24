import { build, transform } from 'esbuild';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';

const root = new URL('../', import.meta.url);
const file = (path) => new URL(path, root).pathname;
await rm(file('dist/'), { recursive: true, force: true });
await build({
  entryPoints: [file('src/index.ts')],
  outfile: file('dist/index.js'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  logLevel: 'warning',
});

// The Host shows the page without a network, so it is one file.
const page = await build({ entryPoints: [file('page/main.ts')], bundle: true, write: false, minify: true, format: 'iife', target: 'es2022', charset: 'utf8', logLevel: 'warning' });
const css = await transform(await readFile(file('page/page.css'), 'utf8'), { loader: 'css', minify: true, charset: 'utf8' });
const html = (await readFile(file('page/page.html'), 'utf8'))
  .replace('/*css*/', () => css.code)
  .replace('/*js*/', () => page.outputFiles[0].text.replaceAll('</script', '<\\/script'));
await mkdir(file('dist/'), { recursive: true });
await writeFile(file('dist/page.html'), html);
