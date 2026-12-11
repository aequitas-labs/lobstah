import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ensureLayout, laneDirs, readUnfinishedReviewTests } from '@lobstah/core';
import type { Descriptor } from '@lobstah/core';
import { REVIEW_TEST_STOPPED_EXIT, reviewTestCommand } from '../src/review-test.js';
import { removeTempDir } from '../../../test/temp-dir.js';

let home: string;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'lobstah-review-test-cli-'));
  process.env.LOBSTAH_HOME = home;
  ensureLayout();
});
afterEach(() => {
  vi.restoreAllMocks();
  removeTempDir(home);
  delete process.env.LOBSTAH_HOME;
});

function activeReviewJob(id: string, wallClock: { elapsedMs: number; windowMs: number }): string {
  const draftDir = path.join(home, 'draft');
  const dir = path.join(laneDirs('chore').active, id);
  fs.mkdirSync(dir, { recursive: true });
  const descriptor: Descriptor = { id, repo: 'web', brief: 'Draft a review.', readOnly: true, reviewTests: { commandSecs: 180, draftReserveSecs: 120, draftDir } };
  fs.writeFileSync(path.join(dir, 'descriptor.json'), JSON.stringify(descriptor));
  fs.writeFileSync(path.join(dir, 'wallclock.json'), JSON.stringify(wallClock));
  return draftDir;
}

describe('lobstah review-test', () => {
  it('stops a test that starts inside the drafting reserve, records it for the review, and tells the job to draft', async () => {
    const draftDir = activeReviewJob('review-job', { elapsedMs: 800_000, windowMs: 900_000 });
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);

    const command = [process.execPath, '-e', 'setTimeout(() => {}, 30000)'];
    const exit = await reviewTestCommand(['review-job', ...command]);

    expect(exit).toBe(REVIEW_TEST_STOPPED_EXIT);
    expect(readUnfinishedReviewTests(draftDir)).toMatchObject([{ command: command.join(' ') }]);
    const said = stderr.mock.calls.map(([text]) => String(text)).join('');
    expect(said).toContain('the review is near the end of its time');
    expect(said).toContain('Write the review files now with what you know, then run `lobstah report review-job done "<one line>"`.');
  });

  it('passes through the exit code of a test that finishes in time', async () => {
    const draftDir = activeReviewJob('review-job', { elapsedMs: 0, windowMs: 900_000 });
    expect(await reviewTestCommand(['review-job', process.execPath, '-e', 'process.exit(2)'])).toBe(2);
    expect(readUnfinishedReviewTests(draftDir)).toEqual([]);
  });

  it('refuses a dispatch that is not a review job', async () => {
    await expect(reviewTestCommand(['nobody', 'true'])).rejects.toThrow('nobody is not a running review job');
  });
});
