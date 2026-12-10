import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { resolveTokenSource } from '../src/config.js';
import { duringPickOperation, readPickHeartbeat, writePickHeartbeat } from '../src/pick-health.js';
import { removeTempDir } from '../../../test/temp-dir.js';

let home: string;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'lobstah-pick-health-'));
  process.env.LOBSTAH_HOME = home;
});
afterEach(() => {
  removeTempDir(home);
  delete process.env.LOBSTAH_HOME;
});

describe('pick deadlines and cycle health', () => {
  it('audit 12: a token command past its deadline fails instead of hanging the cycle', () => {
    const token = resolveTokenSource({ tokenCommand: `"${process.execPath}" -e "setTimeout(() => {}, 60000)"` }, 'reviews', 200);
    const started = Date.now();
    expect(() => token()).toThrow('reviews: tokenCommand did not finish within 0.2s');
    expect(Date.now() - started).toBeLessThan(10_000);
  });

  it('audit 12: the heartbeat names the running operation and restores the outer one when it ends', async () => {
    writePickHeartbeat(45, Date.parse('2026-12-10T12:00:00Z'));
    let inner: string | undefined;
    await duringPickOperation('reviews', async () => {
      const outerStartedAt = readPickHeartbeat()!.operationStartedAt;
      await duringPickOperation('reviews: posting review:acme/web#7', async () => { inner = readPickHeartbeat()!.operation; });
      expect(readPickHeartbeat()).toMatchObject({ operation: 'reviews', operationStartedAt: outerStartedAt });
    });
    expect(inner).toBe('reviews: posting review:acme/web#7');
    expect(readPickHeartbeat()).toEqual({ pid: process.pid, heartbeat: '2026-12-10T12:00:00.000Z', pollSecs: 45 });
  });

  it('audit 12: a heartbeat owned by another process is left untouched', async () => {
    fs.writeFileSync(path.join(home, 'pick.json'), JSON.stringify({ pid: process.pid + 1, heartbeat: '2026-12-10T12:00:00.000Z', pollSecs: 45 }));
    await duringPickOperation('reviews', async () => {});
    expect(readPickHeartbeat()?.operation).toBeUndefined();
  });
});
