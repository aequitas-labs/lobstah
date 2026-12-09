import { afterEach, beforeEach, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { hiddenMarker, installId, markerRole } from '../src/marker.js';
import { removeTempDir } from '../../../test/temp-dir.js';

let home: string;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'lobstah-markers-'));
  process.env.LOBSTAH_HOME = home;
});
afterEach(() => {
  delete process.env.LOBSTAH_HOME;
  removeTempDir(home);
});

it('keeps one random install id per home across processes', async () => {
  const module = new URL('../dist/marker.js', import.meta.url).href;
  const run = promisify(execFile);
  const results = await Promise.all(Array.from({ length: 4 }, () => run(process.execPath, ['--input-type=module', '-e', `import { installId } from ${JSON.stringify(module)}; console.log(installId());`])));
  const id = installId();
  expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  expect(results.map(result => result.stdout.trim())).toEqual([id, id, id, id]);
  expect(fs.readFileSync(path.join(home, 'install-id'), 'utf8').trim()).toBe(id);
  expect(fs.readdirSync(home)).toEqual(['install-id']);
  process.env.LOBSTAH_HOME = path.join(home, 'other');
  expect(installId()).not.toBe(id);
  process.env.LOBSTAH_HOME = home;
  expect(installId()).toBe(id);
});

it('marks replies with their role, install and dispatch in one hidden comment', () => {
  const marker = hiddenMarker('dispatch-1');
  expect(marker).toBe(`<!-- lobstah:reply install=${installId()} dispatch=dispatch-1 -->`);
  expect(markerRole(marker)).toEqual({ role: 'reply', install: installId() });
  expect(markerRole('<!-- lobstah:dispatch-1 -->')).toBeUndefined();
});
