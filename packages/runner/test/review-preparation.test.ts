import { afterEach, beforeEach, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { claimNext, enqueue, ensureLayout, laneDirs } from '@lobstah/core';
import { main } from '../src/run.js';
import { removeTempDir } from '../../../test/temp-dir.js';

let home: string;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'lobstah-preparation-'));
  process.env.LOBSTAH_HOME = home;
  ensureLayout();
  fs.writeFileSync(path.join(home, 'config.toml'), '[repos.r]\npath = "/missing"\ntrunk = "main"\n');
});
afterEach(() => { removeTempDir(home); delete process.env.LOBSTAH_HOME; });

it.each([60, 0])('audit 22 bounds preparation independently of the work clock (%s seconds)', async wallClockSecs => {
  enqueue({ id: 'review', repo: 'r', brief: 'review', readOnly: true, limits: { wallClockSecs } }, 'chore');
  claimNext('chore');
  const dir = path.join(laneDirs('chore').active, 'review');
  await expect(main(dir, 'chore', {
    allocate: async () => {
      const runner = JSON.parse(fs.readFileSync(path.join(dir, 'runner.json'), 'utf8'));
      expect(Date.parse(runner.preparationDeadline) - Date.parse(runner.startedAt)).toBeGreaterThanOrEqual((wallClockSecs || 900) * 1000);
      throw new Error('checkout unavailable');
    },
  })).rejects.toThrow('runner preparation failed: checkout unavailable');
});
