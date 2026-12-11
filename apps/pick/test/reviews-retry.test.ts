import { afterEach, beforeEach, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  appendStatus, claimNext, complete, dismissReview, dispatchQuestionPr, ensureLayout, latestRound,
  observeReviewRequest, queuedDescriptor, readReview, requestCancel, reviewRoundDir, writeReview,
} from '@lobstah/core';
import { draftReviews, refreshReviewDrafts, reviewsLoop } from '../src/loops/reviews.js';
import type { GhGraphql } from '../src/loops/reviews.js';
import { removeTempDir } from '../../../test/temp-dir.js';

let home: string;
const KEY = 'review:acme/web#7';
const NOW = Date.parse('2026-11-16T12:00:00Z');
const round = () => latestRound(readReview(KEY)!)!;
const config = (...lines: string[]) => fs.writeFileSync(path.join(home, 'config.toml'), [
  '[reviews]', 'enabled = true', 'identity = "chris"',
  ...(lines.some(line => line.startsWith('mode')) ? [] : ['mode = "auto-review"']),
  ...(lines.some(line => line.startsWith('autoPostApprove')) ? [] : ['autoPostApprove = "auto-post"']),
  'requestedAfter = "1970-01-01T00:00:00Z"', ...lines,
  '[repos.web]', 'path = "/w"', 'origin = "https://github.com/acme/web.git"',
].join('\n'));
const current: GhGraphql = () => ({ status: 0, stdout: JSON.stringify({ data: {
  repository: { pullRequest: { state: 'OPEN', headRefOid: 'aaaaaaa1' } },
} }) });
const tick = (now = NOW, run = current, manualKey?: string) => draftReviews('chris', () => {}, now, manualKey, { token: () => 'token', run });
const fail = (now = NOW) => {
  const id = round().dispatch!;
  expect(claimNext('chore')).toBe(id);
  appendStatus(id, 'chore', 'failed', 'model timed out', new Date(now).toISOString());
  complete(id, 'chore');
  tick(now);
};

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'lobstah-review-retry-'));
  process.env.LOBSTAH_HOME = home;
  ensureLayout(); config();
  observeReviewRequest({
    pr: { owner: 'acme', repo: 'web', number: 7, url: 'https://github.com/acme/web/pull/7', title: 'Review', author: 'dana', headSha: 'aaaaaaa1', diffId: 'aaaaaaa1', state: 'OPEN', repoKey: 'web' },
    round: { id: 'round', requestedAt: new Date(NOW).toISOString(), requestedBy: 'dana' },
  }, NOW);
  tick();
});
afterEach(() => {
  delete process.env.LOBSTAH_HOME;
  removeTempDir(home);
});

it('starts attempt two immediately, doubles later waits, and stops at the default three retries', () => {
  const first = round().dispatch;
  fail();
  expect(round()).toMatchObject({ id: 'round', state: 'drafting', headSha: 'aaaaaaa1', attempts: 2, dispatchedAt: new Date(NOW).toISOString() });
  expect(round().dispatch).not.toBe(first);
  expect(round().retryAt).toBeUndefined();
  fail();
  expect(round()).toMatchObject({ state: 'failed', attempts: 2, retryAt: new Date(NOW + 120_000).toISOString() });
  tick(NOW + 119_999);
  expect(round().state).toBe('failed');
  tick(NOW + 120_000);
  expect(round()).toMatchObject({ state: 'drafting', attempts: 3 });
  fail(NOW + 120_000);
  expect(round().retryAt).toBe(new Date(NOW + 360_000).toISOString());
  tick(NOW + 359_999);
  expect(round().state).toBe('failed');
  tick(NOW + 360_000);
  expect(round()).toMatchObject({ state: 'drafting', attempts: 4 });
  fail(NOW + 360_000);
  tick(NOW + 9_000_000);
  expect(round()).toMatchObject({ state: 'failed', attempts: 4, reason: 'the review job failed: model timed out' });
  expect(round().retryAt).toBeUndefined();
});

it.each([0, 1])('allows exactly %i retries', maxRetries => {
  config(`maxRetries = ${maxRetries}`);
  fail();
  if (maxRetries) fail();
  tick(NOW + 900_000);
  expect(round()).toMatchObject({ state: 'failed', attempts: maxRetries + 1 });
  expect(round().retryAt).toBeUndefined();
});

it('uses the configured backoff and allows Retry now without replacing publishing choices', () => {
  config('retryBackoffSecs = 7');
  fail(); fail();
  expect(round().retryAt).toBe(new Date(NOW + 7000).toISOString());
  config('mode = "on-demand"', 'publish = false', 'autoPostApprove = "ask"');
  tick(NOW + 1, current, KEY);
  expect(round()).toMatchObject({ state: 'drafting', attempts: 3, publish: true, draftOnly: false, autoPostApprove: 'auto-post', onDemand: false });
  expect(round().retryAt).toBeUndefined();
});

it.each(['head', 'CLOSED', 'MERGED'])('drops a pending retry when GitHub reports %s', change => {
  fail(); fail();
  const id = round().dispatch;
  const changed: GhGraphql = () => ({ status: 0, stdout: JSON.stringify({ data: { repository: { pullRequest: {
    state: change === 'head' ? 'OPEN' : change, headRefOid: change === 'head' ? 'bbbbbbb2' : 'aaaaaaa1',
  } } } }) });
  tick(NOW + 120_000, changed);
  expect(round().dispatch).toBe(id);
  expect(round().retryAt).toBeUndefined();
  expect(round().state).toBe(change === 'head' ? 'withdrawn' : change.toLowerCase());
});

it('clears an old round retry when a new head opens another round', () => {
  fail(); fail();
  const item = readReview(KEY)!;
  observeReviewRequest({ pr: { ...item.pr, headSha: 'bbbbbbb2', diffId: 'bbbbbbb2' }, round: { id: 'round', requestedAt: new Date(NOW).toISOString() } }, NOW + 1000);
  expect(readReview(KEY)!.rounds[0]).toMatchObject({ state: 'withdrawn' });
  expect(readReview(KEY)!.rounds[0]!.retryAt).toBeUndefined();
});

it('waits if the live head cannot be read', () => {
  fail(); fail();
  const id = round().dispatch;
  tick(NOW + 120_000, () => ({ status: 0, stdout: JSON.stringify({ data: {} }) }));
  expect(round()).toMatchObject({ state: 'failed', attempts: 2, dispatch: id });
  expect(round().retryAt).toBeDefined();
});

it.each(['cancel', 'dismiss'])('%s clears a pending retry', action => {
  fail();
  const id = round().dispatch!;
  expect(claimNext('chore')).toBe(id);
  appendStatus(id, 'chore', 'failed', 'timeout');
  tick();
  if (action === 'cancel') requestCancel(id, 'chore');
  else expect(typeof dismissReview(KEY, 'glass', NOW)).toBe('object');
  tick(NOW + 120_000);
  expect(round().retryAt).toBeUndefined();
  expect(round().attempts).toBe(2);
  expect(round().state).toBe(action === 'cancel' ? 'failed' : 'dismissed');
});

it('does not turn an exhausted refresh job into another unbounded retry', async () => {
  config('maxRetries = 0');
  const item = readReview(KEY)!;
  item.rounds[0]!.refresh = { attempts: 1, retryAt: new Date(NOW).toISOString() };
  writeReview(item);
  fail();
  await refreshReviewDrafts({ now: NOW + 900_000 });
  tick(NOW + 900_000);
  expect(round()).toMatchObject({ state: 'failed', attempts: 1 });
});

it('auto-posts after a successful retry with the original permission and posting choices', async () => {
  fail();
  expect(round()).toMatchObject({ publish: true, draftOnly: false, autoPostApprove: 'auto-post' });
  const id = round().dispatch!;
  expect(claimNext('chore')).toBe(id);
  const dir = reviewRoundDir(KEY, 'round')!;
  fs.writeFileSync(path.join(dir, 'review.md'), '');
  fs.writeFileSync(path.join(dir, 'comments.json'), '[]');
  fs.writeFileSync(path.join(dir, 'verdict.json'), JSON.stringify({ verdict: 'approve', blocking: [] }));
  appendStatus(id, 'chore', 'done', 'reviewed', new Date(NOW + 1000).toISOString());
  complete(id, 'chore');
  const posts: unknown[] = [];
  const run: GhGraphql = body => ({ status: 0, stdout: JSON.stringify({ data: body.query.includes('search(')
    ? { search: { nodes: [] } }
    : { pr0: { pullRequest: { state: 'OPEN', headRefOid: 'aaaaaaa1', reviewRequests: { nodes: [{ requestedReviewer: { __typename: 'User', login: 'chris' } }] } } } },
  }) });
  await reviewsLoop('chris', () => 'token', () => {}, { now: NOW + 1000, run, fetch: async (url, init) => {
    if (url.endsWith('/graphql')) return new Response(JSON.stringify({ data: { viewer: { login: 'chris' } } }));
    if (init.method === 'POST') { posts.push(JSON.parse(init.body!)); return new Response(JSON.stringify({ id: 99 })); }
    if (/\/pulls\/7$/.test(url)) return new Response(JSON.stringify({ state: 'open', head: { sha: 'aaaaaaa1' } }));
    return new Response('[]');
  } });
  expect(posts).toMatchObject([{ event: 'APPROVE', commit_id: 'aaaaaaa1' }]);
  expect(round()).toMatchObject({ state: 'posted', attempts: 2, postedReviewId: '99' });
});

it('audit 7: attaches the PR reference to each draft dispatch for question routing', () => {
  expect(dispatchQuestionPr(round().dispatch!, 'chore')?.url).toBe('https://github.com/acme/web/pull/7');
  expect(queuedDescriptor(round().dispatch!, 'chore')?.pr).toMatchObject({ url: 'https://github.com/acme/web/pull/7', headSha: 'aaaaaaa1' });
  fail();
  expect(dispatchQuestionPr(round().dispatch!, 'chore')?.url).toBe('https://github.com/acme/web/pull/7');
  expect(queuedDescriptor(round().dispatch!, 'chore')?.pr).toMatchObject({ url: 'https://github.com/acme/web/pull/7', headSha: 'aaaaaaa1' });
});
