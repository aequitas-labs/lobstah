import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { answerReviewDecision, ensureLayout, heldDecisionNoticeMarker, latestRound, observeReviewRequest, readReview, reviewRoundDir, writeReview } from '@lobstah/core';
import { syncHeldDecisionNotice } from '../src/reviews-post.js';
import type { ReviewNotifyEvent } from '../src/review-notify.js';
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

interface Reply { id: number; body: string; user: { login: string; type?: string } }

function github(calls: Call[], replies: Reply[] = [], permissions: Record<string, string> = {}): FetchLike {
  return async (url, init) => {
    calls.push({ method: init.method, url, ...(init.body ? { body: JSON.parse(init.body) } : {}) });
    if (/\/user$/.test(url)) return new Response('Resource not accessible by integration', { status: 403 });
    if (url.endsWith('/graphql')) return new Response(JSON.stringify({ data: { viewer: { login: 'chris' } } }));
    if (init.method === 'GET' && /\/pulls\/7$/.test(url)) return new Response(JSON.stringify({ head: { sha: 'aaaaaaa1' }, state: 'open' }));
    if (init.method === 'GET' && url.includes('/permission')) return new Response(JSON.stringify({ permission: permissions[url.split('/').at(-2)!] ?? 'read' }));
    if (init.method === 'GET' && url.includes('/issues/7/comments?')) return new Response(JSON.stringify(replies));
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
    expect(readReview(KEY)!.heldDecisionNotice).toMatchObject({ commentId: String(COMMENT_ID), body });
    expect(body).toContain('Reply with your choice or write an answer.');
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
    expect(patched[0]!.body!.body).toContain('Recorded: Platform team (already answered).');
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

  it('keeps the recorded answers once the review posts', async () => {
    heldDraft();
    const calls: Call[] = [];
    await poll(calls, false);
    answerEvery();
    await poll(calls, false);
    expect(reviewPosts(calls)).toHaveLength(1);
    expect(reviewPosts(calls)[0]!.body!.body).toContain('Ask each user before migrating.');
    expect(noticeCalls(calls).filter(call => call.method === 'DELETE')).toEqual([]);
    expect(readReview(KEY)!.heldDecisionNotice?.body).toContain('Every question is answered.');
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


describe('held-decision replies', () => {
  const reply = (id: number, body: string, login = 'dana'): Reply => ({ id, body, user: { login } });
  const sync = (calls: Call[], replies: Reply[] = [], permissions: Record<string, string> = {}) => syncHeldDecisionNotice(KEY, async () => false, { token: () => 'token', fetch: github(calls, replies, permissions) });

  it('records the author’s option in the author’s words, then a written answer to the remaining question', async () => {
    heldDraft();
    const calls: Call[] = [];
    await sync(calls);
    await sync(calls, [reply(502, 'I think the product team should own the rollout.')]);
    expect(latestRound(readReview(KEY)!)?.decisionAnswers).toEqual({ 'rollout-owner': { optionId: 'product' } });
    expect(readReview(KEY)!.heldDecisionNotice?.body).toContain('Recorded: Product team from @dana');
    await sync(calls, [reply(502, 'I think the product team should own the rollout.'), reply(503, 'Ask each user before migrating.')]);
    expect(latestRound(readReview(KEY)!)?.decisionAnswers?.['existing-users']).toEqual({ text: 'Ask each user before migrating.' });
    expect(readReview(KEY)!.heldDecisionNotice?.body).toContain('Recorded: Ask each user before migrating. from @dana');
    await poll(calls, false);
    expect(reviewPosts(calls)).toHaveLength(1);
  });

  it('accepts an eligible approver and ignores outsiders, bots, and comments older than the notice', async () => {
    heldDraft();
    fs.appendFileSync(path.join(home, 'config.toml'), 'tokenCommand = "node -e process.exit(1)"\n');
    const calls: Call[] = [];
    await sync(calls);
    await sync(calls, [reply(499, 'Product team'), reply(502, 'Product team', 'outsider'), { ...reply(503, 'Product team', 'release[bot]'), user: { login: 'release[bot]', type: 'Bot' } }, reply(504, 'Platform team', 'maintainer')], { maintainer: 'write' });
    expect(latestRound(readReview(KEY)!)?.decisionAnswers).toEqual({ 'rollout-owner': { optionId: 'platform' } });
    expect(readReview(KEY)!.heldDecisionNotice?.body).toContain('from @maintainer');
  });

  it.each(['single repository', 'repository override'])('accepts a configured approver for a %s without resolving credentials', async mode => {
    heldDraft();
    fs.appendFileSync(path.join(home, 'config.toml'), mode === 'single repository'
      ? 'tokenCommand = "node -e process.exit(1)"\n[pickup.github]\nrepo = "acme/web"\nkey = "web"\nidentity = "chris"\n[pickup.github.merge]\napprovers = ["release-owner"]\n'
      : 'tokenCommand = "node -e process.exit(1)"\n[repos.web]\npath = "/w"\norigin = "git@github.com:acme/web.git"\npickup = true\n[pickup.github]\nidentity = "chris"\n[pickup.github.merge]\napprovers = ["other-owner"]\n[pickup.github.overrides.web.merge]\napprovers = ["release-owner"]\n');
    const calls: Call[] = [];
    await sync(calls);
    await sync(calls, [reply(502, 'Platform team', 'release-owner')]);
    expect(latestRound(readReview(KEY)!)?.decisionAnswers?.['rollout-owner']).toEqual({ optionId: 'platform' });
    expect(calls.some(call => call.url.includes('/permission'))).toBe(false);
  });

  it('asks again for an unclear answer and consumes each comment only once', async () => {
    heldDraft([REVIEW_DECISIONS[0]!]);
    const calls: Call[] = [];
    await sync(calls);
    await sync(calls, [reply(502, 'Thanks, I will take a look.')]);
    expect(latestRound(readReview(KEY)!)?.decisionAnswers ?? {}).toEqual({});
    expect(readReview(KEY)!.heldDecisionNotice?.body).toContain('Please answer the open question');
    const patches = calls.filter(call => call.method === 'PATCH').length;
    await sync(calls, [reply(502, 'Thanks, I will take a look.')]);
    expect(calls.filter(call => call.method === 'PATCH')).toHaveLength(patches);
  });

  it('takes the first PR answer and ignores a later glass answer', async () => {
    heldDraft();
    const calls: Call[] = [];
    await sync(calls);
    await sync(calls, [reply(503, 'Platform team'), reply(502, 'Product team')]);
    const round = latestRound(readReview(KEY)!)!;
    answerReviewDecision(KEY, { roundId: round.id, headSha: round.headSha, draftedAt: round.draftedAt! }, 'rollout-owner', { optionId: 'platform' });
    expect(latestRound(readReview(KEY)!)?.decisionAnswers?.['rollout-owner']).toEqual({ optionId: 'product' });
    expect(readReview(KEY)!.heldDecisionNotice?.body).toContain('Recorded: Product team from @dana');
  });

  it('keeps a glass answer when a later PR reply chooses something else', async () => {
    heldDraft();
    const calls: Call[] = [];
    await sync(calls);
    const round = latestRound(readReview(KEY)!)!;
    answerReviewDecision(KEY, { roundId: round.id, headSha: round.headSha, draftedAt: round.draftedAt! }, 'rollout-owner', { optionId: 'platform' });
    await sync(calls, [reply(502, 'Product team')]);
    expect(latestRound(readReview(KEY)!)?.decisionAnswers?.['rollout-owner']).toEqual({ optionId: 'platform' });
    expect(readReview(KEY)!.heldDecisionNotice?.body).toContain('Recorded: Platform team (already answered)');
  });

  it('does not reuse replies from the previous decision generation', async () => {
    heldDraft();
    const calls: Call[] = [];
    await sync(calls);
    const item = readReview(KEY)!;
    item.rounds[0]!.draftedAt = '2026-12-10T10:00:00Z';
    writeReview(item);
    await sync(calls, [reply(502, 'Product team')]);
    expect(latestRound(readReview(KEY)!)?.decisionAnswers ?? {}).toEqual({});
    await sync(calls, [reply(502, 'Product team'), reply(503, 'Platform team')]);
    expect(latestRound(readReview(KEY)!)?.decisionAnswers?.['rollout-owner']).toEqual({ optionId: 'platform' });
  });
});

describe('held-decision notify event', () => {
  it('notifies once per generation even with glass running, includes questions, and does not repeat for partial answers', async () => {
    heldDraft();
    const calls: Call[] = [];
    const events: ReviewNotifyEvent[] = [];
    const tick = () => reviewsLoop('chris', () => 'token', () => {}, { run, fetch: github(calls), glassRunning: async () => true, notify: event => events.push(event) });
    await tick();
    await tick();
    expect(events).toHaveLength(1);
    expect(events[0]!.env).toMatchObject({ LOBSTAH_VERB: 'needs-decision', LOBSTAH_KEY: KEY, LOBSTAH_PR_URL: 'https://github.com/acme/web/pull/7', LOBSTAH_PR_AUTHOR: 'dana', LOBSTAH_REQUESTED_BY: 'dana' });
    expect(JSON.parse(events[0]!.env.LOBSTAH_DECISIONS!)).toEqual(REVIEW_DECISIONS.map(decision => ({ id: decision.id, question: decision.question, options: decision.options.map(option => ({ ...option, recommended: option.id === decision.recommendation })) })));
    const item = readReview(KEY)!;
    const round = latestRound(item)!;
    answerReviewDecision(KEY, { roundId: round.id, headSha: round.headSha, draftedAt: round.draftedAt! }, 'rollout-owner', { optionId: 'product' });
    await tick();
    expect(events).toHaveLength(1);
    const fresh = readReview(KEY)!;
    fresh.rounds[0]!.draftedAt = '2026-12-10T11:00:00Z';
    writeReview(fresh);
    await tick();
    expect(events).toHaveLength(2);
    expect(JSON.parse(events[1]!.env.LOBSTAH_DECISIONS!)).toHaveLength(1);
  });
});
