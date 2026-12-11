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
const compiledConfig = await build({
  entryPoints: [path.join(app, 'glass-app-config.ts')],
  bundle: true,
  format: 'esm',
  platform: 'node',
  write: false,
});
const { GLASS_OFFLINE_PAGE, glassServerOrigin } = await import(`data:text/javascript;base64,${Buffer.from(compiledConfig.outputFiles[0].text).toString('base64')}`);
const retryDestination = new URL('/', glassServerOrigin(process.env.GLASS_APP_SERVER_URL)).href;
await fs.writeFile(
  path.join(output, GLASS_OFFLINE_PAGE),
  `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<meta name="color-scheme" content="dark"><title>Can't reach spyglass</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0e1116;color:#e6edf3;font:16px/1.5 ui-monospace,Menlo,monospace}main{padding:24px;max-width:28rem}h1{font-size:1.5rem;margin:0 0 8px}p{color:#9da7b3;margin:0 0 24px}a{display:inline-block;padding:12px 20px;border:1px solid #3d444d;border-radius:8px;color:#e6edf3;text-decoration:none}</style></head>
<body><main><h1>Can't reach spyglass</h1><p>Check your connection, then try again</p><a href="${retryDestination}">Try again</a></main></body></html>`,
);
await fs.writeFile(
  path.join(output, 'index.html'),
  `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'none'; base-uri 'none'; form-action 'none'">
<meta name="color-scheme" content="dark"><title>Glass Fixture</title><link rel="stylesheet" href="fixture.css"></head>
<body><script src="fixture.js"></script></body></html>`,
);
