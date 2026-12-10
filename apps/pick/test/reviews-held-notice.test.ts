import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { answerReviewDecision, ensureLayout, heldDecisionNoticeMarker, latestRound, observeReviewRequest, readReview, reviewRoundDir, writeReview } from '@lobstah/core';
import type { FetchLike } from '../src/reviews-post.js';
import { reviewsLoop } from '../src/loops/reviews.js';
import type { GhGraphql } from '../src/loops/reviews.js';
import { removeTempDir } from '../../../test/temp-dir.js';
import { REVIEW_DECISIONS } from '../../../test/review-decisions.js';

const KEY = 'review:acme/web#7';
const ROUND = 'RRE_7';
const COMMENT_ID = 501;

let home: string;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'lobstah-held-notice-'));
  process.env.LOBSTAH_HOME = home;
  ensureLayout();
  fs.writeFileSync(path.join(home, 'config.toml'), '[reviews]\nenabled = true\nidentity = "chris"\nmode = "auto-draft"\nautoPostRequestChanges = "auto-post"\n');
});
afterEach(() => {
  removeTempDir(home);
  delete process.env.LOBSTAH_HOME;
});

interface Call { method: string; url: string; body?: { body?: string; event?: string } }

function heldDraft(decisions = REVIEW_DECISIONS): void {
  observeReviewRequest({
    pr: { owner: 'acme', repo: 'web', number: 7, url: 'https://github.com/acme/web/pull/7', title: 'Cap contractor outreach', author: 'dana', headSha: 'aaaaaaa1', repoKey: 'web' },
    round: { id: ROUND, requestedAt: '2026-12-10T09:00:00Z', requestedBy: 'dana' },
  });
  const dir = reviewRoundDir(KEY, ROUND)!;
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'review.md'), 'One blocker inline.\n');
  fs.writeFileSync(path.join(dir, 'comments.json'), '[]');
  fs.writeFileSync(path.join(dir, 'verdict.json'), JSON.stringify({ verdict: 'request_changes', blocking: [{ path: 'src/a.ts', line: 3, body: 'Race' }], decisions }));
  const item = readReview(KEY)!;
  Object.assign(item.rounds[0]!, { state: 'drafted', dispatch: 'd1', draftedAt: '2026-12-10T09:10:00Z', verdict: 'request_changes', autoPostRequestChanges: 'auto-post' });
  writeReview(item);
}

function github(calls: Call[]): FetchLike {
  return async (url, init) => {
    calls.push({ method: init.method, url, ...(init.body ? { body: JSON.parse(init.body) } : {}) });
    if (/\/user$/.test(url)) return new Response('Resource not accessible by integration', { status: 403 });
    if (url.endsWith('/graphql')) return new Response(JSON.stringify({ data: { viewer: { login: 'chris' } } }));
    if (init.method === 'GET' && /\/pulls\/7$/.test(url)) return new Response(JSON.stringify({ head: { sha: 'aaaaaaa1' }, state: 'open' }));
    if (init.method === 'GET') return new Response('[]');
    if (init.method === 'DELETE') return new Response(null, { status: 204 });
    if (/\/issues\/7\/comments$/.test(url) || /\/issues\/comments\/\d+$/.test(url)) return new Response(JSON.stringify({ id: COMMENT_ID }));
    return new Response(JSON.stringify({ id: 99 }));
  };
}

const run: GhGraphql = () => ({ status: 0, stdout: JSON.stringify({ data: { search: { issueCount: 1, nodes: [] } } }) });
const poll = (calls: Call[], glassRunning: boolean) => reviewsLoop('chris', () => 'token', () => {}, { run, fetch: github(calls), glassRunning: async () => glassRunning });
const noticeCalls = (calls: Call[]) => calls.filter(call => call.url.includes('/issues/'));
const reviewPosts = (calls: Call[]) => calls.filter(call => call.method === 'POST' && /\/pulls\/7\/reviews$/.test(call.url));

function answerEvery(): void {
  const round = latestRound(readReview(KEY)!)!;
  const draft = { roundId: round.id, headSha: round.headSha, draftedAt: round.draftedAt! };
  expect(answerReviewDecision(KEY, draft, 'rollout-owner', { optionId: 'product' })).toBeUndefined();
  expect(answerReviewDecision(KEY, draft, 'existing-users', { text: 'Ask each user before migrating.' })).toBeUndefined();
}

describe('held-decision comment', () => {
  it('posts one plain comment with each question and its options when no glass runs', async () => {
    heldDraft();
    const calls: Call[] = [];
    await poll(calls, false);
    await poll(calls, false);
    expect(reviewPosts(calls)).toEqual([]);
    const posted = noticeCalls(calls).filter(call => call.method === 'POST');
    expect(posted).toHaveLength(1);
    expect(posted[0]!.url).toBe('https://api.github.com/repos/acme/web/issues/7/comments');
    const body = posted[0]!.body!.body!;
    expect(body).toContain('This review posts once these decisions are answered:');
    expect(body).toContain('**Who should own the rollout?**');
    expect(body).toContain('- Product team (recommended): Product chooses when the feature goes live.');
    expect(body).toContain('- Platform team: Platform schedules the release with infrastructure changes.');
    expect(body).not.toContain('@');
    expect(body.endsWith(heldDecisionNoticeMarker())).toBe(true);
    expect(readReview(KEY)!.heldDecisionNotice).toEqual({ commentId: String(COMMENT_ID), body });
  });

  it('posts nothing while the glass is running', async () => {
    heldDraft();
    const calls: Call[] = [];
    await poll(calls, true);
    expect(noticeCalls(calls)).toEqual([]);
    expect(readReview(KEY)!.heldDecisionNotice).toBeUndefined();
  });

  it('updates the comment in place when the open decisions change', async () => {
    heldDraft();
    const calls: Call[] = [];
    await poll(calls, false);
    const round = latestRound(readReview(KEY)!)!;
    expect(answerReviewDecision(KEY, { roundId: round.id, headSha: round.headSha, draftedAt: round.draftedAt! }, 'rollout-owner', { optionId: 'platform' })).toBeUndefined();
    await poll(calls, true);
    const patched = noticeCalls(calls).filter(call => call.method === 'PATCH');
    expect(patched).toHaveLength(1);
    expect(patched[0]!.url).toBe(`https://api.github.com/repos/acme/web/issues/comments/${COMMENT_ID}`);
    expect(patched[0]!.body!.body).toContain('This review posts once this decision is answered:');
    expect(patched[0]!.body!.body).not.toContain('Who should own the rollout?');
  });

  it('reuses a marked comment it finds on the PR instead of posting a second one', async () => {
    heldDraft();
    const calls: Call[] = [];
    const existing: FetchLike = async (url, init) => /\/issues\/7\/comments\?/.test(url)
      ? (calls.push({ method: init.method, url }), new Response(JSON.stringify([{ id: 777, body: `old\n\n${heldDecisionNoticeMarker()}` }])))
      : github(calls)(url, init);
    await reviewsLoop('chris', () => 'token', () => {}, { run, fetch: existing, glassRunning: async () => false });
    expect(noticeCalls(calls).filter(call => call.method === 'POST')).toEqual([]);
    expect(noticeCalls(calls).find(call => call.method === 'PATCH')!.url).toBe('https://api.github.com/repos/acme/web/issues/comments/777');
    expect(readReview(KEY)!.heldDecisionNotice?.commentId).toBe('777');
  });

  it('removes the comment once the answered review posts', async () => {
    heldDraft();
    const calls: Call[] = [];
    await poll(calls, false);
    answerEvery();
    await poll(calls, false);
    expect(reviewPosts(calls)).toHaveLength(1);
    expect(reviewPosts(calls)[0]!.body!.body).toContain('Ask each user before migrating.');
    expect(noticeCalls(calls).filter(call => call.method === 'DELETE').map(call => call.url)).toEqual([`https://api.github.com/repos/acme/web/issues/comments/${COMMENT_ID}`]);
    expect(readReview(KEY)!.heldDecisionNotice).toBeUndefined();
  });

  it('keeps the comment while the review is drafted again', async () => {
    heldDraft();
    const calls: Call[] = [];
    await poll(calls, false);
    const item = readReview(KEY)!;
    item.rounds[0]!.state = 'drafting';
    writeReview(item);
    await poll(calls, false);
    expect(noticeCalls(calls).filter(call => call.method === 'DELETE')).toEqual([]);
    expect(readReview(KEY)!.heldDecisionNotice?.commentId).toBe(String(COMMENT_ID));
  });
});
