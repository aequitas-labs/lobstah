import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ensureLayout, githubBlockedUntil, latestRound, observeReviewRequest, readReview, reviewMarker, reviewRoundDir, writeReview } from '@lobstah/core';
import type { ReviewRound } from '@lobstah/core';
import { postReview, RECEIPT_LEASE_MS, stageReview } from '../src/reviews-post.js';
import type { FetchLike } from '../src/reviews-post.js';
import { reviewsLoop } from '../src/loops/reviews.js';
import type { GhGraphql } from '../src/loops/reviews.js';
import { resolveViewerLogin } from '../src/viewer-login.js';
import { removeTempDir } from '../../../test/temp-dir.js';

const KEY = 'review:acme/web#7';
const ROUND = 'RRE_7';
const NOW = Date.parse('2026-12-10T12:00:00Z');
const MINUTE = 60_000;

let home: string;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'lobstah-publish-recovery-'));
  process.env.LOBSTAH_HOME = home;
  ensureLayout();
});
afterEach(() => {
  removeTempDir(home);
  delete process.env.LOBSTAH_HOME;
});

interface Call { method: string; url: string; body?: { body?: string; event?: string } }
interface GitHubScript { reviewWrites: number[]; existing?: Array<{ id: number; state: string; body: string }>; writeHeaders?: Record<string, string> }

function autoPostConfig(): void {
  fs.writeFileSync(path.join(home, 'config.toml'), '[reviews]\nenabled = true\nidentity = "chris"\nmode = "auto-draft"\nautoPostRequestChanges = "auto-post"\n');
}

function stageOnlyConfig(): void {
  fs.writeFileSync(path.join(home, 'config.toml'), '[reviews]\nenabled = true\nidentity = "chris"\nmode = "auto-draft"\n');
}

function drafted(): void {
  observeReviewRequest({
    pr: { owner: 'acme', repo: 'web', number: 7, url: 'https://github.com/acme/web/pull/7', title: 'Retry the webhook', author: 'dana', headSha: 'aaaaaaa1', repoKey: 'web' },
    round: { id: ROUND, requestedAt: '2026-12-10T11:00:00Z', requestedBy: 'dana' },
  });
  const dir = reviewRoundDir(KEY, ROUND)!;
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'review.md'), 'One blocker inline.\n');
  fs.writeFileSync(path.join(dir, 'comments.json'), '[]');
  fs.writeFileSync(path.join(dir, 'verdict.json'), JSON.stringify({ verdict: 'request_changes', blocking: [{ path: 'src/a.ts', line: 3, body: 'A retry charges twice.' }] }));
  const item = readReview(KEY)!;
  Object.assign(item.rounds[0]!, { state: 'drafted', dispatch: 'd1', draftedAt: '2026-12-10T11:30:00Z', verdict: 'request_changes', autoPostRequestChanges: 'auto-post' });
  writeReview(item);
}

function github(calls: Call[], script: GitHubScript): FetchLike {
  return async (url, init) => {
    calls.push({ method: init.method, url, ...(init.body ? { body: JSON.parse(init.body) } : {}) });
    if (/\/user$/.test(url)) return new Response('Resource not accessible by integration', { status: 403 });
    if (url.endsWith('/graphql')) return new Response(JSON.stringify({ data: { viewer: { login: 'chris' } } }));
    if (init.method === 'GET' && /\/pulls\/7$/.test(url)) return new Response(JSON.stringify({ head: { sha: 'aaaaaaa1' }, state: 'open' }));
    if (init.method === 'GET' && /\/reviews\/\d+\/comments/.test(url)) return new Response('[]');
    const single = /\/reviews\/(\d+)$/.exec(url);
    if (init.method === 'GET' && single) return new Response(JSON.stringify({ commit_id: 'aaaaaaa1', ...(script.existing ?? []).find(review => review.id === Number(single[1])) }));
    if (init.method === 'GET') return new Response(JSON.stringify(script.existing ?? []));
    const status = script.reviewWrites.shift() ?? 200;
    return status === 200
      ? new Response(JSON.stringify({ id: 99 }))
      : new Response(status === 403 ? 'You have exceeded a secondary rate limit.' : 'Bad gateway', { status, headers: script.writeHeaders ?? {} });
  };
}

const search: GhGraphql = () => ({ status: 0, stdout: JSON.stringify({ data: { search: { issueCount: 1, nodes: [] } } }) });
const poll = (calls: Call[], script: GitHubScript, now: number) => reviewsLoop('chris', () => 'token', () => {}, { run: search, fetch: github(calls, script), now });
const reviewWrites = (calls: Call[]) => calls.filter(call => call.method === 'POST' && /\/pulls\/7\/reviews$/.test(call.url));
const round = (): ReviewRound => latestRound(readReview(KEY)!)!;

describe('publication retries', () => {
  it('audit 3: a transient post failure retries with backoff and posts once GitHub recovers', async () => {
    autoPostConfig();
    drafted();
    const calls: Call[] = [];
    await poll(calls, { reviewWrites: [502] }, NOW);
    expect(round()).toMatchObject({ state: 'drafted', reason: expect.stringMatching(/^post failed: .*502/),
      publishRetry: { step: 'post', attempts: 1, maxAttempts: 5, retryAt: new Date(NOW + MINUTE).toISOString() } });
    await poll(calls, { reviewWrites: [] }, NOW + 30_000);
    expect(reviewWrites(calls)).toHaveLength(1);
    await poll(calls, { reviewWrites: [] }, NOW + MINUTE);
    expect(reviewWrites(calls)).toHaveLength(2);
    expect(round()).toMatchObject({ state: 'posted', postedReviewId: '99' });
    expect(round().publishRetry).toBeUndefined();
  });

  it('audit 3: a retry finds the review a lost response already posted and does not post it again', async () => {
    autoPostConfig();
    drafted();
    const calls: Call[] = [];
    await poll(calls, { reviewWrites: [502] }, NOW);
    await poll(calls, { reviewWrites: [], existing: [{ id: 41, state: 'CHANGES_REQUESTED', body: `One blocker inline.\n\n${reviewMarker(ROUND)}` }] }, NOW + MINUTE);
    expect(reviewWrites(calls)).toHaveLength(1);
    expect(round()).toMatchObject({ state: 'posted', postedReviewId: '41' });
  });

  it('audit 3: retries stop after five attempts and leave a visible terminal reason', async () => {
    autoPostConfig();
    drafted();
    const calls: Call[] = [];
    let at = NOW;
    for (let attempt = 1; attempt <= 5; attempt++) {
      await poll(calls, { reviewWrites: [503] }, at);
      at = round().publishRetry?.retryAt ? Date.parse(round().publishRetry!.retryAt!) : at + 60 * MINUTE;
    }
    expect(reviewWrites(calls)).toHaveLength(5);
    expect(round()).toMatchObject({ state: 'drafted', reason: expect.stringMatching(/^post failed after 5 attempts: /), publishRetry: { step: 'post', attempts: 5, maxAttempts: 5 } });
    expect(round().publishRetry!.retryAt).toBeUndefined();
    await poll(calls, { reviewWrites: [] }, at + 24 * 60 * MINUTE);
    expect(reviewWrites(calls)).toHaveLength(5);
  });

  it('audit 3: a manual post that fails is not retried by the loop', async () => {
    autoPostConfig();
    drafted();
    const calls: Call[] = [];
    expect(await postReview(KEY, { by: 'glass', token: () => 'token', fetch: github(calls, { reviewWrites: [502] }), now: NOW })).toMatchObject({ posted: false });
    expect(round().publishRetry).toBeUndefined();
  });

  it('audit 4: a transient stage failure retries without re-drafting', async () => {
    stageOnlyConfig();
    drafted();
    const calls: Call[] = [];
    await poll(calls, { reviewWrites: [500] }, NOW);
    expect(round()).toMatchObject({ reason: expect.stringMatching(/^stage failed: /), publishRetry: { step: 'stage', attempts: 1 } });
    await poll(calls, { reviewWrites: [] }, NOW + MINUTE);
    expect(round()).toMatchObject({ id: ROUND, state: 'drafted', staged: { reviewId: '99' } });
    expect(round().reason).toBeUndefined();
    expect(round().publishRetry).toBeUndefined();
    expect(readReview(KEY)!.rounds).toHaveLength(1);
  });
});

describe('orphan receipts', () => {
  const receipt = (name: string) => path.join(reviewRoundDir(KEY, ROUND)!, name);
  const deadPid = 2 ** 22 + 17;

  it('audit 8: a post receipt left by a dead process is reconciled against GitHub instead of blocking forever', async () => {
    autoPostConfig();
    drafted();
    fs.writeFileSync(receipt('posted.json'), JSON.stringify({ by: 'auto', startedAt: new Date(NOW - MINUTE).toISOString(), pid: deadPid }));
    const calls: Call[] = [];
    await poll(calls, { reviewWrites: [], existing: [{ id: 41, state: 'CHANGES_REQUESTED', body: reviewMarker(ROUND) }] }, NOW);
    expect(reviewWrites(calls)).toEqual([]);
    expect(round()).toMatchObject({ state: 'posted', postedReviewId: '41' });
    expect(JSON.parse(fs.readFileSync(receipt('posted.json'), 'utf8'))).toMatchObject({ reviewId: '41' });
  });

  it('audit 8: an orphan post receipt with nothing on GitHub posts once', async () => {
    autoPostConfig();
    drafted();
    fs.writeFileSync(receipt('posted.json'), JSON.stringify({ by: 'auto', startedAt: new Date(NOW - RECEIPT_LEASE_MS).toISOString() }));
    const calls: Call[] = [];
    await poll(calls, { reviewWrites: [] }, NOW);
    expect(reviewWrites(calls)).toHaveLength(1);
    expect(round().state).toBe('posted');
  });

  it('audit 8: a receipt held by a live process inside its lease is left alone', async () => {
    autoPostConfig();
    drafted();
    fs.writeFileSync(receipt('posted.json'), JSON.stringify({ by: 'glass', startedAt: new Date(NOW - MINUTE).toISOString(), pid: process.pid }));
    const calls: Call[] = [];
    const out = await postReview(KEY, { by: 'auto', token: () => 'token', fetch: github(calls, { reviewWrites: [] }), now: NOW });
    expect(out).toMatchObject({ posted: false, why: expect.stringContaining('already in flight or done') });
    expect(reviewWrites(calls)).toEqual([]);
  });

  it('audit 8: a stage receipt whose round never recorded the stage reuses the pending review on GitHub', async () => {
    stageOnlyConfig();
    drafted();
    fs.writeFileSync(receipt('staged.json'), JSON.stringify({ reviewId: '55', at: new Date(NOW - MINUTE).toISOString() }));
    const calls: Call[] = [];
    const out = await stageReview(KEY, { token: () => 'token', fetch: github(calls, { reviewWrites: [], existing: [{ id: 55, state: 'PENDING', body: reviewMarker(ROUND) }] }), now: NOW });
    expect(out).toEqual({ staged: true, reviewId: '55' });
    expect(reviewWrites(calls)).toEqual([]);
    expect(round().staged?.reviewId).toBe('55');
  });
});

describe('deadlines and rate limits', () => {
  const hangsUntilAborted: FetchLike = (url, init) => url.endsWith('/graphql')
    ? Promise.resolve(new Response(JSON.stringify({ data: { viewer: { login: 'chris' } } })))
    : new Promise((_resolve, reject) => init.signal?.addEventListener('abort', () => reject(init.signal!.reason)));

  it('audit 12: a GitHub call past its deadline fails as unreachable and schedules a retry', async () => {
    stageOnlyConfig();
    drafted();
    const out = await stageReview(KEY, { token: () => 'token', fetch: hangsUntilAborted, callDeadlineMs: 50, now: NOW });
    expect(out).toMatchObject({ staged: false, failure: { step: 'stage', call: 'GET /repos/acme/web/pulls/7/reviews?per_page=100' } });
    expect(round()).toMatchObject({ reason: expect.stringMatching(/^stage failed: /), publishRetry: { step: 'stage', attempts: 1 } });
  });

  it('audit 13: a rate-limited post honours Retry-After and keeps the review retry ETA', async () => {
    autoPostConfig();
    drafted();
    const calls: Call[] = [];
    const before = Date.now();
    await poll(calls, { reviewWrites: [403], writeHeaders: { 'retry-after': '3600' } }, before);
    const retryAt = Date.parse(round().publishRetry!.retryAt!);
    expect(retryAt).toBeGreaterThanOrEqual(before + 3600_000);
    expect(retryAt).toBeLessThan(Date.now() + 3600_000 + 1000);
    expect(githubBlockedUntil()).toBeGreaterThanOrEqual(before + 3600_000);
    expect(round().reason).toMatch(/^post failed: .*403/);
  });

  it('audit 13: a rate-limited viewer lookup is recorded and says so', async () => {
    const limited: FetchLike = async () => new Response('API rate limit exceeded', { status: 429, headers: { 'retry-after': '120' } });
    await expect(resolveViewerLogin('token', 'reviews', limited)).rejects.toThrow('GitHub rate limit (HTTP 429)');
    expect(githubBlockedUntil()).toBeGreaterThan(Date.now() + 100_000);
  });
});
