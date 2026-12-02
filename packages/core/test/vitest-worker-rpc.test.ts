import { expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import * as path from 'node:path';

// The dependency patch targets this runtime in the locked Vitest 3.2.7.
const runtime = path.join(path.dirname(createRequire(import.meta.url).resolve('vitest/package.json')), 'dist/chunks/rpc.-pEldfrD.js');

it.each(['win32', 'linux'])('keeps the worker RPC deadline policy on %s', (platform) => {
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { pathToFileURL } from 'node:url';
    const realTimeout = globalThis.setTimeout;
    // Model an acknowledgement after the 60s deadline without a minute-long test.
    globalThis.setTimeout = (fn, ms, ...args) => realTimeout(fn, ms === 60000 ? 10 : ms, ...args);
    Object.defineProperty(process, 'platform', { value: ${JSON.stringify(platform)} });
    const { c: createRuntimeRpc } = await import(pathToFileURL(${JSON.stringify(runtime)}));
    let receive;
    const { rpc } = createRuntimeRpc({
      post(request) { realTimeout(() => receive({ t: 's', i: request.i, r: 'acknowledged' }), 50); },
      on(fn) { receive = fn; },
    });
    try { console.log(await rpc.onTaskUpdate([])); }
    catch (error) { console.error(error.message); process.exitCode = 1; }
  `], { encoding: 'utf8', timeout: 5000 });
  expect(result.error).toBeUndefined();
  if (platform === 'win32') {
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout.trim()).toBe('acknowledged');
  } else {
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Timeout calling "onTaskUpdate"');
  }
});
