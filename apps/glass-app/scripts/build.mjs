import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const app = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const root = path.resolve(app, '../..');
const output = path.join(app, 'dist');
await fs.mkdir(output, { recursive: true });
await build({
  entryPoints: [path.join(app, 'src/main.ts')],
  outfile: path.join(output, 'fixture.js'),
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: 'es2022',
  minify: true,
  legalComments: 'none',
  loader: { '.png': 'dataurl', '.webp': 'dataurl' },
});
const styles = await Promise.all([
  fs.readFile(path.join(root, 'packages/glass-ui/ui/glass.css'), 'utf8'),
  fs.readFile(path.join(app, 'src/fixture.css'), 'utf8'),
]);
await fs.writeFile(path.join(output, 'fixture.css'), styles.join('\n'));
await fs.writeFile(
  path.join(output, 'index.html'),
  `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'none'; base-uri 'none'; form-action 'none'">
<meta name="color-scheme" content="dark"><title>Glass Fixture</title><link rel="stylesheet" href="fixture.css"></head>
<body><script src="fixture.js"></script></body></html>`,
);
