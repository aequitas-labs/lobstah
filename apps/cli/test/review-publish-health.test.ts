import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ensureLayout, latestRound, observeReviewRequest, readReview, writeReview } from '@lobstah/core';
import { reviewRows } from '../src/reviews.js';
import { pickCycleHealth } from '../src/doctor.js';
import { removeTempDir } from '../../../test/temp-dir.js';

const KEY = 'review:acme/web#7';
const NOW = Date.parse('2026-12-10T12:00:00Z');

let home: string;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'lobstah-publish-health-'));
  process.env.LOBSTAH_HOME = home;
  ensureLayout();
  fs.writeFileSync(path.join(home, 'config.toml'), '[reviews]\nenabled = true\n');
  observeReviewRequest({
    pr: { owner: 'acme', repo: 'web', number: 7, url: 'https://github.com/acme/web/pull/7', title: 'Retry the webhook', author: 'dana', headSha: 'aaaaaaa1' },
    round: { id: 'RRE_7', requestedAt: '2026-12-10T11:00:00Z', requestedBy: 'dana' },
  });
});
afterEach(() => {
  removeTempDir(home);
  delete process.env.LOBSTAH_HOME;
});

function failedPublication(retryAt?: string, attempts = 2): void {
  const item = readReview(KEY)!;
  Object.assign(latestRound(item)!, {
    state: 'drafted', reason: retryAt ? 'post failed: GitHub POST: 502' : 'post failed after 5 attempts: GitHub POST: 502',
    publishRetry: { step: 'post', attempts, maxAttempts: 5, ...(retryAt ? { retryAt } : {}) },
  });
  writeReview(item);
}

describe('review publication health', () => {
  it('audit 13: lists a failed post with its retry ETA', () => {
    failedPublication('2026-12-10T12:04:00.000Z');
    expect(reviewRows(false, NOW)).toMatchObject([{ key: KEY, state: 'post retrying', publishAttempts: '2 of 5', nextRetry: 'Retry in 4 min', retryAt: '2026-12-10T12:04:00.000Z' }]);
  });

  it('audit 3: lists a post that ran out of retries as a terminal state', () => {
    failedPublication(undefined, 5);
    expect(reviewRows(false, NOW)).toMatchObject([{ state: 'post out of retries', publishAttempts: '5 of 5', nextRetry: '', reason: 'post failed after 5 attempts: GitHub POST: 502' }]);
  });

  it('audit 12: doctor names the operation a stuck pick cycle is in', () => {
    fs.writeFileSync(path.join(home, 'pick.json'), JSON.stringify({ pid: process.pid, heartbeat: new Date(NOW - 20 * 60_000).toISOString(), pollSecs: 45,
      operation: 'reviews: posting review:acme/web#7', operationStartedAt: new Date(NOW - 20 * 60_000).toISOString() }));
    expect(pickCycleHealth(NOW)).toBe('stuck in reviews: posting review:acme/web#7 for 20 min; restart it with lobstah pick restart');
    fs.writeFileSync(path.join(home, 'pick.json'), JSON.stringify({ pid: process.pid, heartbeat: new Date(NOW - 10_000).toISOString(), pollSecs: 45,
      operation: 'reviews', operationStartedAt: new Date(NOW - 10_000).toISOString() }));
    expect(pickCycleHealth(NOW)).toBe('running');
  });
});
