import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import * as os from 'node:os';
import * as path from 'node:path';
import { ensureLayout, executorPath, loadConfig, recordReviewIntake, latestRound, observeReviewRequest, readReview, reviewBrief, reviewRoundDir, writeReview, withdrawUnseenReviews } from '@lobstah/core';
import { buildTendReport } from '../src/tend.js';
import { ignoredReviewRequestRows, reviewRows, glassReviews, statusReviewRows, explainReview } from '../src/reviews.js';
import { reviewIntakeDoctorRow } from '../src/review-intake-doctor.js';
import { removeTempDir } from '../../../test/temp-dir.js';

let home: string;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'lobstah-cli-reviews-'));
  process.env.LOBSTAH_HOME = home;
  ensureLayout();
  fs.writeFileSync(executorPath(), JSON.stringify({ heartbeat: new Date().toISOString() }));
});
afterEach(() => {
  removeTempDir(home);
  delete process.env.LOBSTAH_HOME;
});

function request(number: number, id = `RRE_${number}`): void {
  observeReviewRequest({
    pr: { owner: 'acme', repo: 'web', number, url: `https://github.com/acme/web/pull/${number}`, title: `pr ${number}`, author: 'dana', headSha: 'aaaaaaa1' },
    round: { id, requestedAt: new Date().toISOString(), requestedBy: 'dana' },
  });
}

const reviewKeys = () => buildTendReport().attention.filter((a) => a.kind === 'review').map((a) => a.key);

describe('review attention in tend', () => {
  it('never adds review requests to tend, even with review in attentionKinds', () => {
    request(7);
    fs.writeFileSync(path.join(home, 'config.toml'), '[reviews]\nenabled = true\n');
    expect(reviewKeys()).toEqual([]);
    fs.writeFileSync(path.join(home, 'config.toml'), 'attentionKinds = ["question"]\n[reviews]\nenabled = true\n');
    expect(reviewKeys()).toEqual([]);
    fs.writeFileSync(path.join(home, 'config.toml'), 'attentionKinds = ["review"]\n[reviews]\nenabled = true\n');
    expect(reviewKeys()).toEqual([]);
    fs.writeFileSync(path.join(home, 'config.toml'), 'attentionKinds = ["review"]\n[reviews]\nenabled = false\n');
    expect(reviewKeys()).toEqual([]);
  });
});

describe('lobstah reviews', () => {
  it('shows attempts and the next retry in terminal and glass data', () => {
    request(7);
    const item = readReview('review:acme/web#7')!;
    Object.assign(latestRound(item)!, { state: 'failed', attempts: 2, retryAt: '2026-12-09T15:00:00.000Z', refresh: { attempts: 1, retryAt: '2026-12-09T14:00:00.000Z' } });
    writeReview(item);
    const now = Date.parse('2026-12-09T14:57:00.000Z');
    expect(reviewRows(false, now)).toMatchObject([{ attempts: '2 of 4', nextRetry: 'Retry in 3 min', retryAt: '2026-12-09T15:00:00.000Z' }]);
    expect(glassReviews()).toMatchObject([{ attempts: 2, maxAttempts: 4, retryAt: '2026-12-09T15:00:00.000Z' }]);
    expect(glassReviews()[0]!.updating).toBeUndefined();
  });
  it.each([
    ['minutes', '2026-12-09T14:57:00.000Z', 'Retry in 3 min'],
    ['seconds', '2026-12-09T14:59:15.000Z', 'Retry in 45 sec'],
    ['now', '2026-12-09T15:00:00.000Z', 'Retrying now'],
    ['overdue', '2026-12-09T15:01:00.000Z', 'Retrying now'],
  ])('shows the next retry in %s', (_unit, at, label) => {
    request(7);
    const item = readReview('review:acme/web#7')!;
    Object.assign(latestRound(item)!, { state: 'failed', attempts: 1, retryAt: '2026-12-09T15:00:00.000Z' });
    writeReview(item);
    expect(reviewRows(false, Date.parse(at))[0]!.nextRetry).toBe(label);
  });
  it('counts attempts against the configured retry limit', () => {
    fs.writeFileSync(path.join(home, 'config.toml'), '[reviews]\nenabled = true\nmaxRetries = 1\n');
    request(7);
    const item = readReview('review:acme/web#7')!;
    Object.assign(latestRound(item)!, { state: 'failed', attempts: 1, retryAt: '2026-12-09T15:00:00.000Z' });
    writeReview(item);
    expect(reviewRows()[0]!.attempts).toBe('1 of 2');
    expect(glassReviews()[0]!.maxAttempts).toBe(2);
  });
  it('marks a review that used all its retries as out of retries', () => {
    request(7);
    const item = readReview('review:acme/web#7')!;
    Object.assign(latestRound(item)!, { state: 'failed', attempts: 4, reason: 'the review job failed: wall clock limit (900s) reached' });
    writeReview(item);
    expect(reviewRows()).toMatchObject([{ state: 'out of retries', attempts: '4 of 4', nextRetry: '', reason: 'the review job failed: wall clock limit (900s) reached' }]);
    Object.assign(latestRound(item)!, { attempts: 3 });
    writeReview(item);
    expect(reviewRows()[0]!.state).toBe('failed');
  });
  it('keeps the original draft visible in CLI and glass after a human re-requests the same head', () => {
    request(7);
    const key = 'review:acme/web#7';
    const item = readReview(key)!;
    latestRound(item)!.state = 'drafted';
    writeReview(item);
    const dir = reviewRoundDir(key, 'RRE_7')!;
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'review.md'), 'Original review findings');
    fs.writeFileSync(path.join(dir, 'comments.json'), JSON.stringify([{ path: 'a.ts', line: 1, body: 'Consider a retry.' }]));
    request(7, 're-request');
    expect(readReview(key)!.rounds).toHaveLength(1);
    expect(reviewRows()).toMatchObject([{ key, state: 'drafted' }]);
    expect(glassReviews()).toMatchObject([{ key, state: 'drafted', summary: 'Original review findings' }]);
  });
  it.each(['github-actions', 'github-actions[bot]', 'approval-gate[bot]'])('uses the author consistently for a cached bot request from %s', (bot) => {
    const { item } = observeReviewRequest({
      pr: { owner: 'acme', repo: 'web', number: 7, url: 'https://github.com/acme/web/pull/7', title: 't', author: 'dana', authorName: 'Dana Developer', authorAvatarUrl: 'https://avatars.githubusercontent.com/u/7?v=4', headSha: 'aaaaaaa1' },
      round: { id: 'bot', requestedAt: '2026-10-15T09:00:00Z', requestedBy: bot },
    });
    expect(reviewRows()[0]!.requestedBy).toBe('dana');
    expect(glassReviews()[0]).toMatchObject({ requestedBy: 'dana', asker: 'dana', askerName: 'Dana Developer', askerAvatarUrl: 'https://avatars.githubusercontent.com/u/7?v=4', automatic: true });
    expect(reviewBrief(item, item.rounds[0]!, { identity: 'chris', id: 'd', outDir: '/out', checkout: '/checkout' })).toContain('dana asked chris');
  });
  it('preserves a human requester in CLI and glass data after an automated re-request', () => {
    const pr = { owner: 'acme', repo: 'web', number: 7, url: 'https://github.com/acme/web/pull/7', title: 't', author: 'dana', headSha: 'aaaaaaa1' };
    observeReviewRequest({ pr, round: { id: 'human', requestedAt: '2026-10-15T08:00:00Z', requestedBy: 'maya', requestedByName: 'Maya Maintainer' } });
    observeReviewRequest({ pr, round: { id: 'bot', requestedAt: '2026-10-15T09:00:00Z', requestedBy: 'workflow', requestedAutomatically: true } });
    expect(reviewRows()[0]!.requestedBy).toBe('maya');
    expect(glassReviews()[0]).toMatchObject({ requestedBy: 'maya', asker: 'maya', askerName: 'Maya Maintainer', automatic: true });
  });
  it('lists open rounds; --all adds closed ones', () => {
    request(7);
    request(8);
    request(8, 'RRE_8b');
    expect(reviewRows().map((r) => [r.key, r.state])).toEqual(
      expect.arrayContaining([
        ['review:acme/web#7', 'requested'],
        ['review:acme/web#8', 'requested'],
      ]),
    );
    expect(reviewRows()).toHaveLength(2);
    expect(reviewRows(true)[0]).toMatchObject({ title: expect.stringMatching(/^pr /), author: 'dana', requestedBy: 'dana' });
  });
});


it('keeps a staged draft in the CLI and glass after the review request disappears', () => {
  request(7);
  const item = readReview('review:acme/web#7')!;
  item.pr.state = 'OPEN';
  Object.assign(latestRound(item)!, { state: 'drafted', staged: { reviewId: '77', at: new Date().toISOString() } });
  writeReview(item);
  expect(withdrawUnseenReviews(new Set(), () => true)).toEqual([]);
  expect(reviewRows()).toMatchObject([{ state: 'drafted', stagedReviewUrl: expect.stringContaining('pullrequestreview-77') }]);
  expect(glassReviews()).toMatchObject([{ state: 'drafted', staged: true }]);
});

it('uses branch stack order for review requests without requiring PR watches', () => {
  for (const number of [9, 7, 8]) {
    request(number);
    const item = readReview(`review:acme/web#${number}`)!;
    item.pr.headRefName = `branch-${number}`;
    item.pr.baseRefName = number === 7 ? 'main' : `branch-${number - 1}`;
    writeReview(item);
  }
  const keys = [7, 8, 9].map(number => `review:acme/web#${number}`);
  expect(glassReviews()).toHaveLength(3);
  for (const row of glassReviews()) expect(row.stack?.keys).toEqual(keys);
  for (const key of keys) { const item = readReview(key)!; item.pr.state = 'MERGED'; latestRound(item)!.state = 'merged'; writeReview(item); }
  for (const row of glassReviews()) expect(row.stack?.keys).toEqual(keys);
});

describe('held and ignored review requests in status and doctor', () => {
  it('audit 16, 17 and 18: status and doctor list held, muted and ignored requests with the action that resumes them', () => {
    fs.writeFileSync(path.join(home, 'config.toml'), '[reviews]\nenabled = true\nmode = "auto-review"\n[repos.web]\npath = "/w"\n');
    request(1);
    request(2);
    request(3);
    const held = readReview('review:acme/web#2')!;
    latestRound(held)!.reason = 'no job: requested before automatic reviews started at 2026-10-15T12:00:00.000Z; start it with lobstah reviews draft review:acme/web#2';
    writeReview(held);
    const muted = readReview('review:acme/web#3')!;
    latestRound(muted)!.state = 'posted';
    writeReview({ ...muted, mutedAt: '2026-10-15T12:00:00.000Z', mutedRequest: { id: 'RRE_again', requestedAt: '2026-10-15T13:00:00.000Z', requestedBy: 'dana' } });
    recordReviewIntake([{ url: 'https://github.com/other/lib/pull/5', reason: 'other/lib is not one of lobstah\'s repos and [reviews].repos is "configured"' }]);

    expect(statusReviewRows().map(row => [row.key, row.state, row.reason])).toEqual(expect.arrayContaining([
      ['review:acme/web#2', 'requested', expect.stringContaining('lobstah reviews draft review:acme/web#2')],
      ['review:acme/web#3', 'muted', 'muted, so this request did not start; resume with lobstah reviews unmute review:acme/web#3'],
    ]));
    expect(statusReviewRows().find(row => row.key === 'review:acme/web#1')?.reason).toContain('pick-unavailable');
    expect(ignoredReviewRequestRows()).toEqual([{ url: 'https://github.com/other/lib/pull/5', reason: 'other/lib is not one of lobstah\'s repos and [reviews].repos is "configured"' }]);

    const doctor = reviewIntakeDoctorRow(loadConfig());
    expect(doctor.status).toBe('warn');
    expect(doctor.detail).toContain('review:acme/web#2 held: no job: requested before automatic reviews started');
    expect(doctor.detail).toContain('review:acme/web#3 held: muted');
    expect(doctor.detail).toContain('https://github.com/other/lib/pull/5 ignored: other/lib is not one of lobstah\'s repos');
  });

  it('audit 16: doctor names repos whose requests start only by hand without warning about them', () => {
    fs.writeFileSync(path.join(home, 'config.toml'), '[reviews]\nenabled = true\n[repos.web]\npath = "/w"\n');
    expect(reviewIntakeDoctorRow(loadConfig())).toEqual({ status: 'ok', detail: 'requests in web start only by hand (lobstah reviews draft <key>)' });
    fs.writeFileSync(path.join(home, 'config.toml'), '[reviews]\nenabled = true\nmode = "auto-review"\nmaxPerDay = 0\n[repos.web]\npath = "/w"\n');
    expect(reviewIntakeDoctorRow(loadConfig())).toEqual({ status: 'warn', detail: '[reviews].maxPerDay = 0 starts no review automatically' });
  });
});

it('audit 30 explains captured and current policy, unanswered decisions, owner and manual holds', () => {
  request(7);
  const item = readReview('review:acme/web#7')!;
  Object.assign(latestRound(item)!, { manualPublishOnly: true, publish: false, autoPostApprove: 'ask', wharf: { doc: 'doc', mine: false }, dispatch: 'draft', verdict: 'approve' });
  item.mutedAt = new Date().toISOString();
  writeReview(item);
  expect(explainReview(item.key)).toMatchObject({ roundId: 'RRE_7', dispatch: 'draft', manualPublishOnly: true, muted: true,
    wharf: { mine: false }, capturedPolicy: { publish: false, autoPostApprove: 'ask' }, currentPolicy: { autoPostApprove: 'ask' },
    automaticPublicationPolicyAllows: false, recovery: { publish: `lobstah reviews post ${item.key} --event APPROVE` } });
  expect(reviewRows()).toMatchObject([{ roundId: 'RRE_7', dispatch: 'draft', manualPublishOnly: 'true', muted: 'true', wharfOwner: 'another installation' }]);
});

it('audit 30 exposes explain as a CLI command with structured JSON', () => {
  request(7);
  const text = execFileSync(process.execPath, ['apps/cli/dist/main.js', 'reviews', 'explain', 'review:acme/web#7', '--json'], { encoding: 'utf8' });
  expect(JSON.parse(text)).toMatchObject({ key: 'review:acme/web#7', roundId: 'RRE_7', state: 'requested', capturedPolicy: {}, currentPolicy: { mode: 'notify' }, unansweredDecisions: [] });
});
