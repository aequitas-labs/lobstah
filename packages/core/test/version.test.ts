import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, expect, it } from 'vitest';
import { removeTempDir } from '../../../test/temp-dir.js';

let dir: string | undefined;
afterEach(() => {
  if (dir) removeTempDir(dir);
  dir = undefined;
});

it('a running process keeps reporting the version it started with after an upgrade replaces package.json', async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lobstah-version-'));
  fs.mkdirSync(path.join(dir, 'dist'));
  fs.copyFileSync(new URL('../dist/version.js', import.meta.url), path.join(dir, 'dist', 'version.js'));
  const pkg = (version: string) => fs.writeFileSync(path.join(dir!, 'package.json'), JSON.stringify({ name: 'lobstah', version }));
  pkg('0.8.5');

  const saved = process.env.LOBSTAH_BUILD_VERSION;
  delete process.env.LOBSTAH_BUILD_VERSION;
  try {
    const { lobstahVersion } = (await import(pathToFileURL(path.join(dir, 'dist', 'version.js')).href)) as { lobstahVersion: () => string };
    expect(lobstahVersion()).toBe('0.8.5');
    pkg('0.8.6');
    expect(lobstahVersion()).toBe('0.8.5');
  } finally {
    if (saved !== undefined) process.env.LOBSTAH_BUILD_VERSION = saved;
  }
});
