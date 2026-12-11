import { afterEach, beforeEach, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { appendStatus, ensureLayout, latestRound, observeReviewRequest, readReview, reviewRoundDir, roleMarker, writeReview, type ReviewRound } from '@lobstah/core';
import { reviewHoldText, syncReviewHolds, type FetchLike } from '../src/reviews-post.js';
import { removeTempDir } from '../../../test/temp-dir.js';

let home: string;
const KEY = 'review:acme/web#7';
const round = () => latestRound(readReview(KEY)!)!;
function change(change: Partial<ReviewRound>): void {
  const item = readReview(KEY)!;
  Object.assign(latestRound(item)!, change);
  writeReview(item);
}

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'lobstah-review-holds-'));
  process.env.LOBSTAH_HOME = home;
  ensureLayout();
  fs.writeFileSync(path.join(home, 'config.toml'), '[reviews]\nenabled = true\nidentity = "reviewer"\nmode = "auto-review"\n');
  observeReviewRequest({
    pr: { owner: 'acme', repo: 'web', number: 7, url: 'https://github.com/acme/web/pull/7', title: 'Review', author: 'author', headSha: 'abc', state: 'OPEN' },
    round: { id: 'round', requestedAt: new Date().toISOString() },
  });
  const dir = reviewRoundDir(KEY, 'round')!;
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'review.md'), 'Review summary');
  fs.writeFileSync(path.join(dir, 'comments.json'), '[]');
  fs.writeFileSync(path.join(dir, 'verdict.json'), JSON.stringify({ verdict: 'approve', blocking: [] }));
});
afterEach(() => {
  delete process.env.LOBSTAH_HOME;
  removeTempDir(home);
});

function github(login = 'reviewer') {
  const comments: Array<{ id: number; body: string; user: { login: string } }> = [];
  const writes: Array<{ method: string; body?: string }> = [];
  const fetch: FetchLike = async (url, init) => {
    if (url.endsWith('/graphql')) return Response.json({ data: { viewer: { login } } });
    if (init.method === 'GET') return Response.json(comments);
    const body = init.body ? JSON.parse(init.body).body as string : undefined;
    writes.push({ method: init.method, body });
    if (init.method === 'POST') comments.push({ id: comments.length + 1, body: body!, user: { login } });
    if (init.method === 'PATCH') comments.find(comment => url.endsWith(`/${comment.id}`))!.body = body!;
    if (init.method === 'DELETE') comments.splice(comments.findIndex(comment => url.endsWith(`/${comment.id}`)), 1);
    return init.method === 'DELETE' ? new Response(null, { status: 204 }) : Response.json({ id: comments.at(-1)?.id });
  };
  return { comments, writes, fetch };
}

it('audit 1: updates one refresh hold and removes it when the review posts', async () => {
  change({ state: 'drafted', manualPublishOnly: true });
  const gh = github();
  const tick = () => syncReviewHolds('reviewer', { token: () => 'token', fetch: gh.fetch });
  await tick(); await tick();
  expect(gh.comments).toHaveLength(1);
  expect(gh.comments[0]!.body).toContain('requires manual publication');
  expect(gh.writes).toHaveLength(1);
  change({ state: 'failed', attempts: 4, reason: 'Provider quota exhausted' });
  await tick();
  expect(gh.comments).toHaveLength(1);
  expect(gh.comments[0]!.body).toContain('reviews redraft');
  change({ state: 'posted' });
  await tick();
  expect(gh.comments).toEqual([]);
  expect(readReview(KEY)!.holdComment).toBeUndefined();
});

it.each(['autoPostApprove', 'autoPostRequestChanges', 'autoPostComment'] as const)('audit 2: explains current and captured %s ask gates without granting approval', gate => {
  const verdict = gate === 'autoPostApprove' ? 'approve' : gate === 'autoPostRequestChanges' ? 'request_changes' : 'comment';
  change({ state: 'drafted', verdict, [gate]: 'auto-post' });
  expect(reviewHoldText(readReview(KEY)!)).toContain(gate);
  fs.appendFileSync(path.join(home, 'config.toml'), `${gate} = "auto-post"\n`);
  change({ [gate]: 'ask' });
  expect(reviewHoldText(readReview(KEY)!)).toContain('Changing policy does not approve');
  expect(round()[gate]).toBe('ask');
  change({ [gate]: 'auto-post' });
  expect(reviewHoldText(readReview(KEY)!)).toBeUndefined();
});

it('audit 5: explains exhausted drafting with a retry action but does not call a pending retry exhausted', () => {
  change({ state: 'failed', attempts: 4, reason: 'Provider quota exhausted' });
  expect(reviewHoldText(readReview(KEY)!)).toContain('lobstah reviews redraft review:acme/web#7');
  expect(reviewHoldText(readReview(KEY)!)).toContain('Provider quota exhausted');
  change({ retryAt: new Date().toISOString() });
  expect(reviewHoldText(readReview(KEY)!)).toBeUndefined();
});

it.each(['needs-decision', 'blocked', 'permission'] as const)('audit 7: publishes a parked %s hold without mentions or permission approval', async kind => {
  change({ state: 'drafting', dispatch: 'draft' });
  appendStatus('draft', 'chore', kind === 'blocked' ? 'blocked' : 'needs-decision', 'Ask @owner for help', undefined, undefined, false, kind === 'permission');
  const gh = github();
  await syncReviewHolds('reviewer', { token: () => 'token', fetch: gh.fetch });
  expect(gh.comments).toHaveLength(1);
  expect(gh.comments[0]!.body).not.toContain('@');
  expect(gh.comments[0]!.body).toContain(kind === 'permission' ? 'A PR reply cannot grant permission' : 'lobstah send draft');
  appendStatus('draft', 'chore', 'working');
  await syncReviewHolds('reviewer', { token: () => 'token', fetch: gh.fetch });
  expect(gh.comments).toEqual([]);
});

it('audit 9: stores an identity mismatch and never posts a hold from the wrong identity', async () => {
  change({ state: 'drafted', manualPublishOnly: true });
  const wrong = github('wrong');
  await syncReviewHolds('reviewer', { token: () => 'token', fetch: wrong.fetch });
  expect(round().identityHold).toContain('wrong, not reviewer');
  expect(wrong.writes).toEqual([]);
  const right = github();
  await syncReviewHolds('reviewer', { token: () => 'token', fetch: right.fetch });
  expect(round().identityHold).toBeUndefined();
  expect(right.comments[0]!.user.login).toBe('reviewer');
});

it('audit 1: recovers a marker comment after a missing local receipt without duplicating it', async () => {
  change({ state: 'drafted', manualPublishOnly: true });
  const gh = github();
  gh.comments.push({ id: 19, body: roleMarker('reply', `review-hold=${KEY}`), user: { login: 'reviewer' } });
  await syncReviewHolds('reviewer', { token: () => 'token', fetch: gh.fetch });
  expect(gh.comments).toHaveLength(1);
  expect(gh.writes.map(write => write.method)).toEqual(['PATCH']);
});

it('audit 1: reconciles an ambiguous hold write before removing it after publication', async () => {
  change({ state: 'drafted', manualPublishOnly: true });
  const gh = github();
  let lostResponse = false;
  const fetch: FetchLike = async (url, init) => {
    const response = await gh.fetch(url, init);
    if (!lostResponse && init.method === 'POST' && url.endsWith('/comments')) {
      lostResponse = true;
      throw new Error('Connection lost after GitHub accepted the comment');
    }
    return response;
  };
  await syncReviewHolds('reviewer', { token: () => 'token', fetch });
  expect(readReview(KEY)!.holdComment).toBeDefined();
  expect(gh.comments).toHaveLength(1);
  change({ state: 'posted' });
  await syncReviewHolds('reviewer', { token: () => 'token', fetch });
  expect(gh.comments).toEqual([]);
});

it('audit 9: preserves the draft failure while recording an identity hold', async () => {
  change({ state: 'failed', attempts: 4, reason: 'Provider quota exhausted' });
  const gh = github('wrong');
  await syncReviewHolds('reviewer', { token: () => 'token', fetch: gh.fetch });
  expect(round().reason).toBe('Provider quota exhausted');
  expect(round().identityHold).toContain('wrong, not reviewer');
  const right = github();
  await syncReviewHolds('reviewer', { token: () => 'token', fetch: right.fetch });
  expect(round().reason).toBe('Provider quota exhausted');
  expect(round().identityHold).toBeUndefined();
});

it('audit 1: concurrent hold reconciliation creates one marker comment', async () => {
  change({ state: 'drafted', manualPublishOnly: true });
  const gh = github();
  await Promise.all([
    syncReviewHolds('reviewer', { token: () => 'token', fetch: gh.fetch }),
    syncReviewHolds('reviewer', { token: () => 'token', fetch: gh.fetch }),
  ]);
  expect(gh.comments).toHaveLength(1);
});

it('includes mechanics causes and recovery in the existing hold comment and clears them after recovery', async () => {
  const retryAt = '2026-12-11T12:00:00Z';
  change({ state: 'drafted', manualPublishOnly: true, dependencyFailures: {
    threads: { cause: 'GitHub did not return all replies.', firstAt: retryAt, lastAt: retryAt, retryAt, attempts: 1 },
  } });
  const gh = github();
  const tick = () => syncReviewHolds('reviewer', { token: () => 'token', fetch: gh.fetch });
  await tick();
  await tick();
  expect(gh.comments).toHaveLength(1);
  expect(gh.writes).toHaveLength(1);
  expect(gh.comments[0]!.body).toContain('requires manual publication');
  expect(gh.comments[0]!.body).toContain('review-threads-unavailable: GitHub did not return all replies.');
  expect(gh.comments[0]!.body).toContain(`Restore GitHub access and wait for the retry at ${retryAt}`);
  expect(gh.comments[0]!.body).toContain(`lobstah reviews explain ${KEY}`);
  change({ dependencyFailures: undefined, manualPublishOnly: false, state: 'posted' });
  await tick();
  expect(gh.comments).toEqual([]);
});
