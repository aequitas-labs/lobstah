import { afterEach, beforeEach, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { enqueue, ensureLayout, latestRound, observeReviewRequest, readReview, writeReview } from '@lobstah/core';
import { reviewRows } from '../src/reviews.js';
import { removeTempDir } from '../../../test/temp-dir.js';

let home: string;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'lobstah-review-status-'));
  process.env.LOBSTAH_HOME = home;
  ensureLayout();
  fs.writeFileSync(path.join(home, 'config.toml'), '[reviews]\nenabled = true\n[limits]\nchoreConcurrent = 0\n');
});
afterEach(() => { removeTempDir(home); delete process.env.LOBSTAH_HOME; });

it('audit 20 shows queued execution and its named cause in review status', () => {
  observeReviewRequest({ pr: { owner: 'acme', repo: 'web', number: 7, url: 'https://github.com/acme/web/pull/7', title: 'A review', author: 'author', headSha: 'a' },
    round: { id: 'round', requestedAt: new Date().toISOString(), requestedBy: 'author' } });
  const item = readReview('review:acme/web#7')!;
  Object.assign(latestRound(item)!, { state: 'drafting', dispatch: 'review' });
  writeReview(item);
  enqueue({ id: 'review', repo: 'r', brief: 'review' }, 'chore');
  expect(reviewRows()[0]).toMatchObject({ state: 'drafting', execution: 'queued', reason: expect.stringContaining('chore-capacity-disabled') });
});
