import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { addWatch, muteReview, readReviewIntake, appendStatus, claimNext, complete, dismissReview, dispatchWasCancelled, ensureLayout, latestRound, listReviews, readReviewHealth, newReviewRound, pendingIds, queuedDescriptor, readReview, recordGitHubRateLimit, reviewAsker, reviewAttention, reviewRoundDir, writeReview } from '@lobstah/core';
import { runPickup } from '../src/run.js';
import { REVIEW_SEARCH, reviewsLoop } from '../src/loops/reviews.js';
import type { GhGraphql } from '../src/loops/reviews.js';
import { removeTempDir } from '../../../test/temp-dir.js';

let home: string;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'lobstah-reviews-loop-'));
  process.env.LOBSTAH_HOME = home;
  ensureLayout();
  vi.stubGlobal('fetch', vi.fn(async (url: string) => new Response(`diff --git a/code.ts b/code.ts\n--- a/code.ts\n+++ b/code.ts\n@@ -1 +1 @@\n-old\n+${url.split('...').at(-1)}\n`)));
});
afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.LOBSTAH_TEST_REVIEW_TOKEN;
  removeTempDir(home);
  delete process.env.LOBSTAH_HOME;
});

const ME = 'chris';
const CONFIG = ['[reviews]', 'enabled = true', 'work = "off"', '[repos.web]', 'path = "/w"', 'origin = "git@github.com:acme/web.git"'];

interface Pr {
  number: number;
  repo?: string;
  author?: string;
  labels?: string[];
  head?: string;
  requester?: string;
  automatic?: boolean;
  state?: 'OPEN' | 'MERGED' | 'CLOSED';
  reviews?: Array<{ id: number; state: 'APPROVED' | 'CHANGES_REQUESTED' | 'COMMENTED'; head: string; at: string }>;
  requests?: Array<{ id: string; at: string; to: string; team?: boolean; actor?: { login: string; __typename?: string; name?: string; avatarUrl?: string } }>;
  reviewers?: Array<{ user: string } | { team: string[]; slug?: string }>;
}

function node(pr: Pr) {
  return {
    number: pr.number,
    url: `https://github.com/${pr.repo ?? 'acme/web'}/pull/${pr.number}`,
    title: `pr ${pr.number}`,
    isDraft: false,
    headRefOid: pr.head ?? 'aaaaaaa1',
    baseRefOid: 'ccccccc3',
    author: { login: pr.author ?? 'dana', name: 'Dana Developer', avatarUrl: 'https://avatars.githubusercontent.com/u/7?v=4' },
    repository: { nameWithOwner: pr.repo ?? 'acme/web' },
    labels: { nodes: (pr.labels ?? []).map((name) => ({ name })) },
    reviews: { nodes: (pr.reviews ?? []).map((review) => ({ databaseId: review.id, state: review.state, submittedAt: review.at, commit: { oid: review.head } })) },
    timelineItems: {
      nodes: (pr.requests ?? [{ id: `RRE_${pr.number}`, at: '2026-10-15T09:00:00Z', to: ME }]).map((r) => ({
        id: r.id,
        createdAt: r.at,
        actor: r.actor ?? { login: pr.requester ?? 'dana', __typename: pr.automatic ? 'Bot' : 'User', name: pr.automatic ? undefined : 'Dana Developer', avatarUrl: 'https://avatars.githubusercontent.com/u/8?v=4' },
        requestedReviewer: r.team ? { __typename: 'Team', combinedSlug: r.to } : { __typename: 'User', login: r.to },
      })),
    },
  };
}

function gh(prs: Pr[], calls: Array<{ query: string; q: string }>, issueCount?: number, missing: Pr[] = []): GhGraphql {
  return (body) => {
    calls.push({ query: body.query, q: String(body.variables.q) });
    const headers = 'HTTP/2.0 200 OK\nX-Ratelimit-Resource: graphql\nX-Ratelimit-Limit: 5000\nX-Ratelimit-Remaining: 4990\nX-Ratelimit-Reset: 9999999999\n\n';
    const data = body.query === REVIEW_SEARCH
      ? { rateLimit: { cost: 1 }, search: { issueCount: issueCount ?? prs.length, nodes: prs.map(node) } }
      : Object.fromEntries(Object.keys(body.variables).filter((key) => key.startsWith('number')).map((key) => {
          const pr = missing.find((candidate) => candidate.number === body.variables[key]);
          const reviewers = pr?.reviewers ?? [];
          if (body.query.includes('members(')) return [`pr${key.slice('number'.length)}`, { pullRequest: { reviewRequests: { nodes: reviewers.map((r) =>
            ({ requestedReviewer: 'team' in r ? { members: { nodes: r.team.map((login) => ({ login })) } } : {} })) } } }];
          return [`pr${key.slice('number'.length)}`, { pullRequest: { state: pr?.state ?? 'OPEN', reviews: node(pr ?? { number: Number(body.variables[key]) }).reviews,
            ...(pr ? { headRefOid: node(pr).headRefOid, baseRefOid: node(pr).baseRefOid, isDraft: node(pr).isDraft } : {}),
            reviewRequests: { nodes: reviewers.map((r) => ({ requestedReviewer: 'team' in r ? { __typename: 'Team', combinedSlug: r.slug } : { __typename: 'User', login: r.user } })) } } }];
        }));
    return { status: 0, stdout: headers + JSON.stringify({ data }) };
  };
}

const config = (...extra: string[]) => fs.writeFileSync(path.join(home, 'config.toml'), [...CONFIG, ...extra].join('\n'));
const tok = () => 'token';

describe('automatic follow-up reviews', () => {
  const key = 'review:acme/web#1';
  const reviewedHead = 'a'.repeat(40);
  const newHead = 'b'.repeat(40);
  const now = Date.parse('2026-10-15T11:05:00Z');

  async function reviewedPr(mode: string, sameDiff = false, extra: string[] = [], verdict: 'APPROVED' | 'CHANGES_REQUESTED' | 'COMMENTED' = 'COMMENTED'): Promise<Pr> {
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: { method?: string }) => {
      if (url.includes('/compare/')) return new Response(`diff --git a/code.ts b/code.ts\n--- a/code.ts\n+++ b/code.ts\n@@ -1 +1 @@\n-old\n+${sameDiff ? 'new' : url.split('...').at(-1)}\n`);
      if (init?.method === 'POST') return new Response(JSON.stringify({ id: 31 }));
      if (url.includes('/reviews?')) return new Response(JSON.stringify([{ id: 9, state: verdict, submitted_at: '2026-10-15T10:00:00Z', commit_id: reviewedHead, user: { login: ME } }]));
      return new Response('[]');
    }));
    config();
    await reviewsLoop(ME, tok, () => {}, { run: gh([{ number: 1, head: reviewedHead }], []), now: now - 3600000 });
    const item = readReview(key)!;
    Object.assign(latestRound(item)!, { state: 'posted', verdict: 'comment', postedAt: '2026-10-15T10:00:00Z' });
    delete latestRound(item)!.diffId;
    writeReview(item);
    fs.writeFileSync(path.join(home, 'config.toml'), ['[reviews]', 'enabled = true', 'mode = "auto-review"', ...extra,
      ...CONFIG.slice(3), '[repos.web.reviews]', `mode = "${mode}"`, 'autoReapproveBaseOnly = false', 'requestedAfter = "1970-01-01T00:00:00Z"'].join('\n'));
    return { number: 1, head: newHead, reviews: [{ id: 9, state: verdict, head: reviewedHead, at: '2026-10-15T10:00:00Z' }] };
  }

  it.each(['APPROVED', 'CHANGES_REQUESTED', 'COMMENTED'] as const)('starts one incremental follow-up without a fresh request after %s, including after a failure', async verdict => {
    const pr = await reviewedPr('auto-review', false, ['maxRetries = 0'], verdict);
    const poll = (elapsed: number) => reviewsLoop(ME, tok, () => {}, { run: gh([], [], undefined, [pr]), now: now + elapsed });
    await poll(0);
    expect(readReview(key)!.rounds).toHaveLength(2);
    expect(latestRound(readReview(key)!)).toMatchObject({ state: 'requested', headSha: newHead, localRequest: true });
    expect(readReview(key)!.rounds[0]!.diffId).toMatch(/^v2:/);
    await poll(31_000);
    const round = latestRound(readReview(key)!)!;
    expect(round).toMatchObject({ state: 'drafting', headSha: newHead, onDemand: false });
    const job = queuedDescriptor(round.dispatch!, 'chore')!;
    expect(job.brief).toContain(`Last reviewed head: ${reviewedHead}`);
    expect(job.brief).toContain(`compare/${reviewedHead}...${newHead}`);
    await poll(62_000);
    expect(readReview(key)!.rounds).toHaveLength(2);
    expect(latestRound(readReview(key)!)!.reReview).toBeUndefined();
    expect(reviewAttention(now + 62_000)).toEqual([]);
    expect(pendingIds('chore')).toEqual([round.dispatch]);
    const failed = readReview(key)!;
    latestRound(failed)!.state = 'failed';
    writeReview(failed);
    await poll(93_000);
    expect(readReview(key)!.rounds).toHaveLength(2);
    expect(latestRound(readReview(key)!)).toMatchObject({ state: 'failed', dispatch: round.dispatch });
  });

  it('starts an incremental follow-up in auto-draft mode and stages it without publishing', async () => {
    const pr = await reviewedPr('auto-draft');
    const poll = (elapsed: number) => reviewsLoop(ME, tok, () => {}, { run: gh([], [], undefined, [pr]), now: now + elapsed });
    await poll(0);
    await poll(31_000);
    const round = latestRound(readReview(key)!)!;
    expect(round).toMatchObject({ state: 'drafting', headSha: newHead, draftOnly: true, publish: false, onDemand: false });
    expect(queuedDescriptor(round.dispatch!, 'chore')!.brief).toContain(`compare/${reviewedHead}...${newHead}`);
    expect(claimNext('chore')).toBe(round.dispatch);
    const directory = reviewRoundDir(key, round.id)!;
    fs.writeFileSync(path.join(directory, 'review.md'), '');
    fs.writeFileSync(path.join(directory, 'comments.json'), '[]');
    fs.writeFileSync(path.join(directory, 'verdict.json'), JSON.stringify({ verdict: 'approve', blocking: [] }));
    appendStatus(round.dispatch!, 'chore', 'done', 'draft ready');
    complete(round.dispatch!, 'chore');
    await poll(62_000);
    expect(readReview(key)!.rounds).toHaveLength(2);
    expect(latestRound(readReview(key)!)).toMatchObject({ state: 'drafted', staged: { reviewId: '31' }, publish: false });
    const posts = vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === 'POST');
    expect(posts).toHaveLength(1);
    expect(JSON.parse(posts[0]![1]!.body as string)).not.toHaveProperty('event');
  });

  it('does not publish an unchanged automatic follow-up in auto-draft mode', async () => {
    const pr = await reviewedPr('auto-draft', true);
    for (let poll = 0; poll < 3; poll++) await reviewsLoop(ME, tok, () => {}, { run: gh([], [], undefined, [pr]), now: now + poll * 31_000 });
    expect(readReview(key)!.rounds).toHaveLength(2);
    expect(latestRound(readReview(key)!)).toMatchObject({ state: 'returned', headSha: newHead, unchanged: { notice: 'off' } });
    expect(vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === 'POST')).toEqual([]);
  });

  it.each(['notify', 'on-demand'])('keeps the re-review attention item with a %s repo override', async mode => {
    const pr = await reviewedPr(mode);
    await reviewsLoop(ME, tok, () => {}, { run: gh([], [], undefined, [pr]), now });
    const item = readReview(key)!;
    expect(item.rounds).toHaveLength(1);
    expect(latestRound(item)!.reReview?.headSha).toBe(newHead);
    expect(reviewAttention(now, [item])[0]?.kind).toBe('review:rereview');
    expect(pendingIds('chore')).toEqual([]);
  });

  it.each([false, true])('returns an unchanged follow-up once (request still listed: %s)', async listed => {
    const pr = await reviewedPr('auto-review', true);
    for (let poll = 0; poll < 3; poll++) await reviewsLoop(ME, tok, () => {}, { run: gh(listed ? [pr] : [], [], undefined, [pr]), now: now + poll * 31_000 });
    expect(readReview(key)!.rounds).toHaveLength(2);
    expect(latestRound(readReview(key)!)).toMatchObject({ state: 'returned', headSha: newHead, unchanged: { sinceHeadSha: reviewedHead, notice: 'posted' } });
    const posts = vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === 'POST');
    expect(posts).toHaveLength(1);
    expect(pendingIds('chore')).toEqual([]);
  });

  it('keeps the follow-up under the daily job cap', async () => {
    const pr = await reviewedPr('auto-review', false, ['maxPerDay = 0']);
    for (let poll = 0; poll < 2; poll++) await reviewsLoop(ME, tok, () => {}, { run: gh([], [], undefined, [pr]), now: now + poll * 31_000 });
    expect(readReview(key)!.rounds).toHaveLength(2);
    expect(latestRound(readReview(key)!)).toMatchObject({ state: 'requested', reason: expect.stringContaining('maxPerDay = 0') });
    expect(pendingIds('chore')).toEqual([]);
  });

  it('waits for the GitHub budget before opening the follow-up', async () => {
    const pr = await reviewedPr('auto-review');
    const item = readReview(key)!;
    item.pr.headSha = newHead;
    latestRound(item)!.reReview = { headSha: newHead, at: new Date(now).toISOString() };
    writeReview(item);
    recordGitHubRateLimit(now, now + 60_000);
    await reviewsLoop(ME, tok, () => {}, { run: gh([], [], undefined, [pr]), now });
    expect(readReview(key)!.rounds).toHaveLength(1);
    expect(pendingIds('chore')).toEqual([]);
  });
});

describe('the reviews loop', () => {
  it('keeps a New review request open when an earlier submitted review covers the same head', async () => {
    config();
    const pr: Pr = { number: 1 };
    await reviewsLoop(ME, tok, () => {}, { run: gh([pr], []) });
    const key = 'review:acme/web#1';
    const item = readReview(key)!; latestRound(item)!.state = 'dismissed'; writeReview(item);
    const at = Date.parse('2026-11-16T12:00:00Z');
    expect(typeof newReviewRound(key, at)).toBe('object');
    pr.reviews = [{ id: 77, state: 'COMMENTED', head: 'aaaaaaa1', at: '2026-10-15T10:00:00Z' }];
    await reviewsLoop(ME, tok, () => {}, { run: gh([pr], []), now: at });
    expect(latestRound(readReview(key)!)).toMatchObject({ state: 'requested', localRequest: true, requestedAt: new Date(at).toISOString() });
    pr.reviews.push({ id: 78, state: 'APPROVED', head: 'aaaaaaa1', at: new Date(at + 1000).toISOString() });
    await reviewsLoop(ME, tok, () => {}, { run: gh([pr], []), now: at + 2000 });
    expect(latestRound(readReview(key)!)).toMatchObject({ state: 'posted', postedReviewId: '78' });
    expect(readReview(key)!.rounds[0]!.state).toBe('dismissed');
  });
  it.each(['same', 'changed'] as const)('a bot re-request after a posted review at a new head with the %s diff', async (diff) => {
    const posts: Array<{ url: string; body: { commit_id: string; event: string; body: string } }> = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
      if (url.includes('/compare/')) return new Response(`diff --git a/code.ts b/code.ts\n--- a/code.ts\n+++ b/code.ts\n@@ -1 +1 @@\n-old\n+${diff === 'same' ? 'new' : url.split('...').at(-1)}\n`);
      if (init?.method === 'POST') { posts.push({ url, body: JSON.parse(init.body!) }); return new Response(JSON.stringify({ id: 31 })); }
      return new Response('[]');
    }));
    config();
    const posted = Date.parse('2026-10-15T10:00:00Z');
    await reviewsLoop(ME, tok, () => {}, { run: gh([{ number: 1 }], []), now: posted - 60_000 });
    const key = 'review:acme/web#1';
    const item = readReview(key)!;
    Object.assign(latestRound(item)!, { state: 'posted', verdict: 'request_changes', postedAt: new Date(posted).toISOString() });
    writeReview(item);
    config('[repos.web.reviews]', 'mode = "auto-draft"', 'requestedAfter = "1970-01-01T00:00:00Z"');
    const restacked: Pr = { number: 1, head: 'bbbbbbb2', automatic: true, requester: 'github-actions',
      reviews: [{ id: 9, state: 'CHANGES_REQUESTED', head: 'aaaaaaa1', at: '2026-10-15T10:00:00Z' }],
      requests: [{ id: 'RRE_1', at: '2026-10-15T09:00:00Z', to: ME }, { id: 'again', at: '2026-10-15T11:00:00Z', to: ME }] };
    const now = Date.parse('2026-10-15T11:05:00Z');
    await reviewsLoop(ME, tok, () => {}, { run: gh([restacked], []), now });
    await reviewsLoop(ME, tok, () => {}, { run: gh([restacked], []), now: now + 31_000 });
    const rounds = readReview(key)!.rounds;
    if (diff === 'changed') {
      expect(rounds.map((round) => [round.state, round.headSha])).toEqual([['posted', 'aaaaaaa1'], ['drafting', 'bbbbbbb2']]);
      expect(pendingIds('chore')).toEqual([latestRound(readReview(key)!)!.dispatch]);
      expect(posts).toEqual([]);
      return;
    }
    expect(rounds.map((round) => [round.state, round.headSha])).toEqual([['posted', 'aaaaaaa1'], ['returned', 'bbbbbbb2']]);
    expect(rounds[1]).toMatchObject({ unchanged: { sinceHeadSha: 'aaaaaaa1', notice: 'posted' }, postedReviewId: '31', postedEvent: 'COMMENT' });
    expect(posts).toHaveLength(1);
    expect(posts[0]!.url).toBe('https://api.github.com/repos/acme/web/pulls/1/reviews');
    expect(posts[0]!.body).toMatchObject({ commit_id: 'bbbbbbb2', event: 'COMMENT' });
    expect(posts[0]!.body.body).toMatch(/^No changes since my review on aaaaaaa; my earlier comments still stand\.\n\n<!-- lobstah:reply install=[^ ]+ review-unchanged=/);
    expect(pendingIds('chore')).toEqual([]);
  });

  it('only marks a same-diff re-request returned in on-demand mode, posting nothing', async () => {
    const posts: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: { method?: string }) => {
      if (url.includes('/compare/')) return new Response('diff --git a/code.ts b/code.ts\n--- a/code.ts\n+++ b/code.ts\n@@ -1 +1 @@\n-old\n+new\n');
      if (init?.method === 'POST') posts.push(url);
      return new Response('[]');
    }));
    config('[repos.web.reviews]', 'mode = "on-demand"');
    await reviewsLoop(ME, tok, () => {}, { run: gh([{ number: 1 }], []), now: Date.parse('2026-10-15T09:30:00Z') });
    const key = 'review:acme/web#1';
    const item = readReview(key)!;
    Object.assign(latestRound(item)!, { state: 'posted', postedAt: '2026-10-15T10:00:00Z' });
    writeReview(item);
    const restacked: Pr = { number: 1, head: 'bbbbbbb2', requests: [{ id: 'again', at: '2026-10-15T11:00:00Z', to: ME }] };
    await reviewsLoop(ME, tok, () => {}, { run: gh([restacked], []), now: Date.parse('2026-10-15T11:05:00Z') });
    expect(latestRound(readReview(key)!)).toMatchObject({ state: 'returned', unchanged: { notice: 'off' } });
    expect(posts).toEqual([]);
  });
  it.each([
    { requester: 'codeclaw', automatic: true },
    { requester: 'maya', automatic: false },
  ])('keeps the existing draft when $requester re-requests at the same SHA', async (requester) => {
    config();
    await reviewsLoop(ME, tok, () => {}, { run: gh([{ number: 1 }], []) });
    const item = readReview('review:acme/web#1')!;
    Object.assign(latestRound(item)!, { state: 'drafted', draftedAt: '2026-10-15T10:00:00Z' });
    writeReview(item);
    fs.writeFileSync(path.join(home, 'config.toml'), ['[reviews]', 'enabled = true', 'mode = "auto-draft"', 'requestedAfter = "1970-01-01T00:00:00Z"', ...CONFIG.slice(3)].join('\n'));
    const requests = [{ id: 'again', at: '2026-10-15T11:00:00Z', to: ME }];
    for (let i = 0; i < 2; i++) await reviewsLoop(ME, tok, () => {}, { run: gh([{ number: 1, ...requester, requests }], []) });
    const after = readReview(item.key)!;
    expect(after.rounds).toHaveLength(1);
    expect(latestRound(after)).toMatchObject({ id: 'RRE_1', requestEventId: 'again', state: 'drafted', draftedAt: '2026-10-15T10:00:00Z' });
    expect(pendingIds('chore')).toEqual([]);
  });

  it('opens a same-head round for a new author request without reusing the earlier submitted review', async () => {
    fs.writeFileSync(path.join(home, 'config.toml'), ['[reviews]', 'enabled = true', 'mode = "auto-draft"', 'requestedAfter = "1970-01-01T00:00:00Z"', ...CONFIG.slice(3)].join('\n'));
    const pr: Pr = { number: 1, reviews: [{ id: 77, state: 'APPROVED', head: 'aaaaaaa1', at: '2026-10-15T10:00:00Z' }] };
    await reviewsLoop(ME, tok, () => {}, { run: gh([pr], []) });
    pr.requests = [{ id: 'author-again', at: '2026-10-15T11:00:00Z', to: ME, actor: { login: 'dana', __typename: 'User' } }];
    for (let i = 0; i < 2; i++) await reviewsLoop(ME, tok, () => {}, { run: gh([pr], []) });
    const after = readReview('review:acme/web#1')!;
    expect(after.rounds).toHaveLength(2);
    expect(latestRound(after)).toMatchObject({ id: 'author-again', state: 'drafting', headSha: 'aaaaaaa1' });
    expect(pendingIds('chore')).toHaveLength(1);
  });

  it('drafts the latest push once after a 30-second quiet period', async () => {
    config();
    const start = Date.parse('2026-11-17T12:00:00Z');
    const pr: Pr = { number: 1 };
    const poll = (elapsed: number) => reviewsLoop(ME, tok, () => {}, { run: gh([pr], []), now: start + elapsed });
    await poll(0);
    const item = readReview('review:acme/web#1')!;
    Object.assign(latestRound(item)!, { state: 'posted', verdict: 'approve', postedAt: new Date(start).toISOString() });
    writeReview(item);
    fs.writeFileSync(path.join(home, 'config.toml'), ['[reviews]', 'enabled = true', 'mode = "auto-draft"', 'requestedAfter = "1970-01-01T00:00:00Z"', ...CONFIG.slice(3)].join('\n'));
    pr.head = 'bbbbbbb2'; await poll(1000);
    pr.head = 'ccccccc3'; await poll(20_000);
    await poll(49_999);
    expect(pendingIds('chore')).toEqual([]);
    await poll(50_000);
    expect(readReview(item.key)!.rounds).toHaveLength(2);
    expect(latestRound(readReview(item.key)!)).toMatchObject({ state: 'drafting', headSha: 'ccccccc3' });
    expect(pendingIds('chore')).toHaveLength(1);
  });

  it('starts one new draft when a push is followed by a re-request', async () => {
    config();
    await reviewsLoop(ME, tok, () => {}, { run: gh([{ number: 1 }], []) });
    const item = readReview('review:acme/web#1')!;
    latestRound(item)!.state = 'drafted';
    writeReview(item);
    fs.writeFileSync(path.join(home, 'config.toml'), ['[reviews]', 'enabled = true', 'mode = "auto-draft"', 'requestedAfter = "1970-01-01T00:00:00Z"', ...CONFIG.slice(3)].join('\n'));
    const pr = { number: 1, head: 'bbbbbbb2', requests: [{ id: 'after-push', at: '2026-10-15T11:00:00Z', to: ME }] };
    for (let i = 0; i < 2; i++) await reviewsLoop(ME, tok, () => {}, { run: gh([pr], []), now: Date.now() + i * 30_000 });
    expect(readReview(item.key)!.rounds.map((round) => round.state)).toEqual(['withdrawn', 'drafting']);
    expect(latestRound(readReview(item.key)!)).toMatchObject({ id: 'after-push', headSha: 'bbbbbbb2' });
    expect(pendingIds('chore')).toHaveLength(1);
  });

  it.each(['on-demand', 'auto-draft', 'auto-review'] as const)(
    '%s opens a new round after Skip and a push while the same request stands', async (mode) => {
      config();
      const pr: Pr = { number: 1 };
      await reviewsLoop(ME, tok, () => {}, { run: gh([pr], []) });
      dismissReview('review:acme/web#1', 'glass');
      fs.writeFileSync(path.join(home, 'config.toml'), ['[reviews]', 'enabled = true', `mode = "${mode}"`, 'requestedAfter = "1970-01-01T00:00:00Z"', ...CONFIG.slice(3)].join('\n'));
      await reviewsLoop(ME, tok, () => {}, { run: gh([pr], []) });
      expect(latestRound(readReview('review:acme/web#1')!)!.state).toBe('dismissed');
      pr.head = 'bbbbbbb2';
      for (let i = 0; i < 2; i++) await reviewsLoop(ME, tok, () => {}, { run: gh([pr], []), now: Date.now() + i * 30_000 });
      const after = readReview('review:acme/web#1')!;
      expect(after.rounds).toHaveLength(2);
      expect(after.rounds[0]!.state).toBe('dismissed');
      expect(latestRound(after)).toMatchObject({ requestEventId: 'RRE_1', headSha: 'bbbbbbb2', state: mode === 'on-demand' ? 'requested' : 'drafting' });
      expect(pendingIds('chore')).toHaveLength(mode === 'on-demand' ? 0 : 1);
    },
  );

  it('a new head waits when the daily automatic limit is reached', async () => {
    fs.writeFileSync(path.join(home, 'config.toml'), ['[reviews]', 'enabled = true', 'mode = "auto-draft"', 'maxPerDay = 1', 'requestedAfter = "1970-01-01T00:00:00Z"', ...CONFIG.slice(3)].join('\n'));
    const pr: Pr = { number: 1 };
    await reviewsLoop(ME, tok, () => {}, { run: gh([pr], []) });
    dismissReview('review:acme/web#1', 'glass');
    pr.head = 'bbbbbbb2';
    await reviewsLoop(ME, tok, () => {}, { run: gh([pr], []) });
    await reviewsLoop(ME, tok, () => {}, { run: gh([pr], []), now: Date.now() + 30_000 });
    expect(latestRound(readReview('review:acme/web#1')!)).toMatchObject({ state: 'requested', headSha: 'bbbbbbb2', reason: expect.stringContaining('daily cap') });
  });

  it.each(['dismissed', 'posted', 'stale'] as const)('a push after a %s round opens nothing when the request is removed', async (state) => {
    config();
    await reviewsLoop(ME, tok, () => {}, { run: gh([{ number: 1 }], []) });
    const item = readReview('review:acme/web#1')!;
    latestRound(item)!.state = state;
    writeReview(item);
    await reviewsLoop(ME, tok, () => {}, { run: gh([], [], undefined, [{ number: 1, head: 'bbbbbbb2' }]) });
    expect(readReview(item.key)!.rounds).toHaveLength(1);
    expect(pendingIds('chore')).toEqual([]);
  });

  it.each(['COMMENTED', 'CHANGES_REQUESTED', 'APPROVED'] as const)('a submitted %s review completes its head and drafts again only after a push', async (state) => {
    fs.writeFileSync(path.join(home, 'config.toml'), ['[reviews]', 'enabled = true', 'mode = "auto-draft"', 'requestedAfter = "1970-01-01T00:00:00Z"', ...CONFIG.slice(3)].join('\n'));
    const pr: Pr = { number: 1, reviews: [{ id: 77, state, head: 'aaaaaaa1', at: '2026-10-15T10:00:00Z' }] };
    await reviewsLoop(ME, tok, () => {}, { run: gh([pr], []) });
    expect(latestRound(readReview('review:acme/web#1')!)).toMatchObject({ state: 'posted', postedReviewId: '77', by: 'review tool', verdict: state === 'COMMENTED' ? 'comment' : state === 'APPROVED' ? 'approve' : 'request_changes' });
    pr.requests = [{ id: 'again', at: '2026-10-15T11:00:00Z', to: ME, actor: { login: 'github-actions', __typename: 'Bot' } }];
    await reviewsLoop(ME, tok, () => {}, { run: gh([pr], []) });
    expect(readReview('review:acme/web#1')!.rounds).toHaveLength(1);
    expect(pendingIds('chore')).toEqual([]);
    pr.head = 'bbbbbbb2';
    await reviewsLoop(ME, tok, () => {}, { run: gh([pr], []) });
    await reviewsLoop(ME, tok, () => {}, { run: gh([pr], []), now: Date.now() + 30_000 });
    expect(latestRound(readReview('review:acme/web#1')!)).toMatchObject({ state: 'drafting', headSha: 'bbbbbbb2' });
    expect(pendingIds('chore')).toHaveLength(1);
  });

  it.each([
    ['MERGED', 'merged'], ['CLOSED', 'closed'], ['OPEN', 'withdrawn'],
  ] as const)('a vanished request on a %s PR becomes %s', async (state, expected) => {
    config();
    await reviewsLoop(ME, tok, () => {}, { run: gh([{ number: 1 }], []) });
    await reviewsLoop(ME, tok, () => {}, { run: gh([], [], undefined, [{ number: 1, state }]) });
    expect(latestRound(readReview('review:acme/web#1')!)!.state).toBe(expected);
  });

  it('records an unstaged COMMENTED review when the request disappears', async () => {
    config();
    await reviewsLoop(ME, tok, () => {}, { run: gh([{ number: 1 }], []) });
    await reviewsLoop(ME, tok, () => {}, { run: gh([], [], undefined, [{ number: 1,
      reviews: [{ id: 77, state: 'COMMENTED', head: 'aaaaaaa1', at: '2026-10-15T10:00:00Z' }] }]) });
    expect(latestRound(readReview('review:acme/web#1')!)).toMatchObject({ state: 'posted', postedReviewId: '77', verdict: 'comment' });
  });

  it('cancels a running draft after Chris submits a review of its head', async () => {
    fs.writeFileSync(path.join(home, 'config.toml'), ['[reviews]', 'enabled = true', 'work = "headless"', 'requestedAfter = "1970-01-01T00:00:00Z"', ...CONFIG.slice(3)].join('\n'));
    await reviewsLoop(ME, tok, () => {}, { run: gh([{ number: 1 }], []) });
    const dispatch = latestRound(readReview('review:acme/web#1')!)!.dispatch!;
    claimNext('chore');
    await reviewsLoop(ME, tok, () => {}, { run: gh([{ number: 1,
      reviews: [{ id: 77, state: 'COMMENTED', head: 'aaaaaaa1', at: '2026-10-15T10:00:00Z' }] }], []) });
    expect(latestRound(readReview('review:acme/web#1')!)!.state).toBe('posted');
    expect(dispatchWasCancelled(dispatch, 'chore')).toBe(true);
  });

  it('repairs an already withdrawn row when the PR later merges', async () => {
    config();
    await reviewsLoop(ME, tok, () => {}, { run: gh([{ number: 1 }], []) });
    await reviewsLoop(ME, tok, () => {}, { run: gh([], []) });
    await reviewsLoop(ME, tok, () => {}, { run: gh([], [], undefined, [{ number: 1, state: 'MERGED' }]) });
    expect(latestRound(readReview('review:acme/web#1')!)!.state).toBe('merged');
  });

  it('leaves a missing request alone when its PR state cannot be confirmed', async () => {
    config();
    await reviewsLoop(ME, tok, () => {}, { run: gh([{ number: 1 }], []) });
    const search = gh([], []);
    const run: GhGraphql = (body, token) => body.query === REVIEW_SEARCH ? search(body, token) : { status: 1, stdout: '', stderr: 'HTTP 502' };
    await reviewsLoop(ME, tok, () => {}, { run });
    expect(latestRound(readReview('review:acme/web#1')!)!.state).toBe('requested');
  });

  it.each([
    { requester: 'github-actions', automatic: false },
    { requester: 'github-actions[bot]', automatic: false },
    { requester: 'approval-gate[bot]', automatic: false },
    { requester: 'approval-gate', automatic: true },
  ])('attributes a bot-only request to the PR author: $requester', async (requester) => {
    config();
    await reviewsLoop(ME, tok, () => {}, { run: gh([{ number: 1, ...requester }], []) });
    const item = readReview('review:acme/web#1')!;
    expect(reviewAsker(item, latestRound(item)!)).toEqual({ login: 'dana', name: 'Dana Developer', avatarUrl: 'https://avatars.githubusercontent.com/u/7?v=4' });
    expect(latestRound(item)).toMatchObject({ id: 'RRE_1', requestedBy: requester.requester, requestedAutomatically: true });
  });

  it('keeps the latest human requester for this reviewer when a bot re-requests, across later polls', async () => {
    config();
    const requests = [
      { id: 'old-human', at: '2026-10-15T07:00:00Z', to: ME, actor: { login: 'alex', __typename: 'User' } },
      { id: 'human', at: '2026-10-15T08:00:00Z', to: ME, actor: { login: 'maya', __typename: 'User', name: 'Maya Maintainer', avatarUrl: 'https://avatars.githubusercontent.com/u/9?v=4' } },
      { id: 'unrelated-human', at: '2026-10-15T08:30:00Z', to: 'someone-else', actor: { login: 'other', __typename: 'User' } },
      { id: 'bot', at: '2026-10-15T09:00:00Z', to: ME, actor: { login: 'github-actions', __typename: 'Bot' } },
    ];
    await reviewsLoop(ME, tok, () => {}, { run: gh([{ number: 1, requests }], []) });
    let item = readReview('review:acme/web#1')!;
    expect(latestRound(item)).toMatchObject({ id: 'bot', requestedAutomatically: true, humanRequester: { login: 'maya' } });
    expect(reviewAsker(item, latestRound(item)!)).toEqual({ login: 'maya', name: 'Maya Maintainer', avatarUrl: 'https://avatars.githubusercontent.com/u/9?v=4' });
    await reviewsLoop(ME, tok, () => {}, { run: gh([{ number: 1, requests: [requests[3]!] }], []) });
    await reviewsLoop(ME, tok, () => {}, { run: gh([{ number: 1, requests: [{ ...requests[3]!, id: 'bot-again', at: '2026-10-15T10:00:00Z' }] }], []) });
    item = readReview('review:acme/web#1')!;
    expect(item.rounds).toHaveLength(1);
    expect(latestRound(item)).toMatchObject({ id: 'bot', requestEventId: 'bot-again' });
    expect(reviewAsker(item, latestRound(item)!)).toMatchObject({ login: 'maya' });
  });
  it('new requests remain silent across polls, with no notification callbacks', async () => {
    config(); const notify = vi.fn();
    for (let i = 0; i < 2; i++) await reviewsLoop(ME, tok, () => {}, { run: gh([{ number: 1 }], []), notify });
    expect(listReviews()).toHaveLength(1);
    expect(notify).not.toHaveBeenCalled();
    expect(latestRound(readReview('review:acme/web#1')!)?.notification).toBeUndefined();
  });

  it('fetches and caches requester and author names/avatars in the same gh search', async () => {
    config();
    const calls: Array<{ query: string; q: string }> = [];
    await reviewsLoop(ME, tok, () => {}, { run: gh([{ number: 1, requester: 'github-actions', automatic: true }], calls) });
    expect(calls).toHaveLength(1);
    expect(readReview('review:acme/web#1')).toMatchObject({
      pr: { authorName: 'Dana Developer', authorAvatarUrl: 'https://avatars.githubusercontent.com/u/7?v=4' },
      rounds: [{ requestedBy: 'github-actions', requestedAutomatically: true, requestedByAvatarUrl: 'https://avatars.githubusercontent.com/u/8?v=4' }],
    });
  });

  it('a self-contained reviews block needs no pickup table and notify mode dispatches nothing', async () => {
    fs.writeFileSync(path.join(home, 'config.toml'), '[reviews]\nenabled = true\nidentity = "chris"\ntokenEnv = "LOBSTAH_TEST_REVIEW_TOKEN"\nrepos = "any"\n');
    process.env.LOBSTAH_TEST_REVIEW_TOKEN = 'fixture';
    const checked = path.join(home, 'unexpected-watch-check');
    const script = path.join(home, 'watch.cjs');
    fs.writeFileSync(script, `require('fs').writeFileSync(${JSON.stringify(checked)}, 'ran'); console.log('{"cursor":"1","events":[]}');`);
    addWatch('fixture:unrelated', `node "${script}"`);
    await runPickup('once', { reviewRun: gh([{ number: 2 }], []) });
    expect(fs.existsSync(checked)).toBe(false);
    expect(listReviews()).toHaveLength(1);
    expect(pendingIds('work')).toEqual([]);
    expect(pendingIds('chore')).toEqual([]);
  });
  it('a reviews-only pick cycle files requests without polling authored PR feedback or dispatching jobs', async () => {
    config();
    fs.appendFileSync(path.join(home, 'config.toml'), '\n[pickup.github]\nidentity = "chris"\ntokenEnv = "LOBSTAH_TEST_REVIEW_TOKEN"\n');
    process.env.LOBSTAH_TEST_REVIEW_TOKEN = 'fixture';
    const fetcher = vi.fn(async (url: string) => url.includes('/compare/')
      ? new Response('diff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -1 +1 @@\n-old\n+new\n')
      : new Response(JSON.stringify([{
      number: 99, html_url: 'https://github.com/acme/web/pull/99', user: { login: ME },
      head: { ref: 'lobstah/11111111-1111-4111-8111-111111111111', sha: 'aaaaaaa1' },
      body: 'Please fix the new review comments',
    }])));
    vi.stubGlobal('fetch', fetcher);
    await runPickup('once', { reviewRun: gh([{ number: 1, author: ME }], []) });
    expect(listReviews()).toHaveLength(1);
    expect(latestRound(listReviews()[0]!)?.state).toBe('requested');
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0]![0]).toContain('/compare/');
    expect(pendingIds('work')).toEqual([]);
    expect(pendingIds('chore')).toEqual([]);
  });
  it('with no [reviews] table makes no call and files nothing', async () => {
    const calls: Array<{ query: string; q: string }> = [];
    await reviewsLoop(ME, tok, () => {}, { run: gh([{ number: 1 }], calls) });
    expect(calls).toEqual([]);
    expect(fs.existsSync(path.join(home, 'reviews'))).toBe(false);
  });

  it('searches once per cycle for direct requests, on the shared budget', async () => {
    config();
    const calls: Array<{ query: string; q: string }> = [];
    await reviewsLoop(ME, tok, () => {}, { run: gh([{ number: 1 }, { number: 2 }], calls) });
    expect(calls).toEqual([{ query: REVIEW_SEARCH, q: 'is:pr is:open user-review-requested:chris archived:false sort:created-asc' }]);
    expect(JSON.parse(fs.readFileSync(path.join(home, 'github-budget.json'), 'utf8')).resources.graphql).toMatchObject({ remaining: 4990 });
    expect(listReviews().map((r) => r.key).sort()).toEqual(['review:acme/web#1', 'review:acme/web#2']);
    expect(readReview('review:acme/web#1')).toMatchObject({ pr: { repoKey: 'web', author: 'dana' }, rounds: [{ id: 'RRE_1', requestedBy: 'dana', state: 'requested' }] });
  });

  it('makes no call while the GitHub budget is blocked', async () => {
    config();
    recordGitHubRateLimit(Date.now(), Date.now() + 60_000);
    const calls: Array<{ query: string; q: string }> = [];
    await reviewsLoop(ME, tok, () => {}, { run: gh([{ number: 1 }], calls) });
    expect(calls).toEqual([]);
  });

  it('a PR whose only request names a team files nothing; the newest direct request is the round', async () => {
    config();
    const calls: Array<{ query: string; q: string }> = [];
    await reviewsLoop(ME, tok, () => {}, {
      run: gh(
        [
          { number: 3, requests: [{ id: 'RRE_t', at: '2026-10-15T09:00:00Z', to: '', team: true }] },
          {
            number: 4,
            requests: [
              { id: 'RRE_a', at: '2026-10-15T08:00:00Z', to: ME },
              { id: 'RRE_b', at: '2026-10-15T09:00:00Z', to: ME },
              { id: 'RRE_c', at: '2026-10-15T10:00:00Z', to: 'someone-else' },
            ],
          },
        ],
        calls,
      ),
    });
    expect(listReviews().map((r) => r.key)).toEqual(['review:acme/web#4']);
    expect(latestRound(readReview('review:acme/web#4')!)!.id).toBe('RRE_b');
  });

  it('keeps to configured repos unless repos = "any"; skip rules file with a reason', async () => {
    fs.writeFileSync(path.join(home, 'config.toml'), ['[reviews]', 'enabled = true', 'skipLabels = ["deps"]', ...CONFIG.slice(3)].join('\n'));
    const prs = [{ number: 5, repo: 'other/lib' }, { number: 6, labels: ['deps'] }];
    await reviewsLoop(ME, tok, () => {}, { run: gh(prs, []) });
    expect(listReviews().map((r) => r.key)).toEqual(['review:acme/web#6']);
    expect(latestRound(readReview('review:acme/web#6')!)!.reason).toBe('skipped: label deps is in skipLabels');

    fs.writeFileSync(path.join(home, 'config.toml'), ['[reviews]', 'enabled = true', 'repos = "any"', ...CONFIG.slice(3)].join('\n'));
    await reviewsLoop(ME, tok, () => {}, { run: gh(prs, []) });
    expect(readReview('review:other/lib#5')!.pr.repoKey).toBeUndefined();
  });

  it('audit 14: confirms current requests before withdrawing during a truncated search', async () => {
    config();
    await reviewsLoop(ME, tok, () => {}, { run: gh([{ number: 1 }, { number: 2 }], []) });
    await reviewsLoop(ME, tok, () => {}, { run: gh([{ number: 2 }], [], 60, [{ number: 1, reviewers: [{ user: ME }] }]) });
    expect(latestRound(readReview('review:acme/web#1')!)!.state).toBe('requested');
    const logs: string[] = [];
    await reviewsLoop(ME, tok, (m) => logs.push(m), { run: gh([{ number: 2 }], []) });
    expect(latestRound(readReview('review:acme/web#1')!)!.state).toBe('withdrawn');
    expect(logs).toEqual(['review:acme/web#1: review request gone; round withdrawn']);
  });

  it.each([
    { reviewers: [{ user: ME }], expected: 'requested' },
    { reviewers: [{ team: ['dana', ME] }], expected: 'requested' },
    { reviewers: [{ team: ['dana'] }], expected: 'withdrawn' },
    { reviewers: [{ user: 'dana' }], expected: 'withdrawn' },
  ] as const)('re-checks the PR\'s current requests before withdrawing: $reviewers', async ({ reviewers, expected }) => {
    config();
    await reviewsLoop(ME, tok, () => {}, { run: gh([{ number: 1 }], []) });
    await reviewsLoop(ME, tok, () => {}, { run: gh([], [], undefined, [{ number: 1, reviewers: [...reviewers] }]) });
    const item = readReview('review:acme/web#1')!;
    expect(latestRound(item)!.state).toBe(expected);
    expect(item.unseenAt !== undefined).toBe(expected === 'withdrawn');
  });

  it('keeps a team request as asked when its members cannot be read', async () => {
    config();
    await reviewsLoop(ME, tok, () => {}, { run: gh([{ number: 1 }], []) });
    const fake = gh([], [], undefined, [{ number: 1, reviewers: [{ team: ['dana'] }] }]);
    const run: GhGraphql = (body, token) => body.query.includes('members(') ? { status: 1, stdout: '', stderr: 'read:org scope required' } : fake(body, token);
    await reviewsLoop(ME, tok, () => {}, { run });
    expect(latestRound(readReview('review:acme/web#1')!)!.state).toBe('requested');
    expect(readReview('review:acme/web#1')!.unseenAt).toBeUndefined();
  });

  it.each([
    { round: 'an automatic refresh', refresh: true, drafts: false },
    { round: 'a New review the person asked for', refresh: false, drafts: true },
  ])('after the request is removed, $round drafts: $drafts', async ({ refresh, drafts }) => {
    config();
    await reviewsLoop(ME, tok, () => {}, { run: gh([{ number: 1 }], []) });
    const item = readReview('review:acme/web#1')!;
    Object.assign(latestRound(item)!, { localRequest: true, ...(refresh ? { refresh: { attempts: 1, retryAt: '2026-10-15T09:00:00Z' } } : {}) });
    writeReview(item);
    fs.writeFileSync(path.join(home, 'config.toml'), ['[reviews]', 'enabled = true', 'work = "headless"', 'requestedAfter = "1970-01-01T00:00:00Z"', ...CONFIG.slice(3)].join('\n'));
    await reviewsLoop(ME, tok, () => {}, { run: gh([], [], undefined, [{ number: 1 }]) });
    expect(readReview('review:acme/web#1')!.unseenAt).toBeDefined();
    expect(latestRound(readReview('review:acme/web#1')!)!.state).toBe(drafts ? 'drafting' : 'requested');
    expect(pendingIds('chore')).toHaveLength(drafts ? 1 : 0);
  });

  it('a request that returns clears the removed mark', async () => {
    config();
    await reviewsLoop(ME, tok, () => {}, { run: gh([{ number: 1 }], []) });
    const item = readReview('review:acme/web#1')!;
    latestRound(item)!.localRequest = true;
    writeReview(item);
    await reviewsLoop(ME, tok, () => {}, { run: gh([], [], undefined, [{ number: 1 }]) });
    expect(readReview('review:acme/web#1')!.unseenAt).toBeDefined();
    await reviewsLoop(ME, tok, () => {}, { run: gh([{ number: 1 }], []) });
    expect(readReview('review:acme/web#1')!.unseenAt).toBeUndefined();
  });

  it('a failed search changes nothing', async () => {
    config();
    await reviewsLoop(ME, tok, () => {}, { run: gh([{ number: 1 }], []) });
    const logs: string[] = [];
    await reviewsLoop(ME, tok, (m) => logs.push(m), { run: () => ({ status: 1, stdout: '', stderr: 'HTTP 502: bad gateway' }) });
    expect(latestRound(readReview('review:acme/web#1')!)!.state).toBe('requested');
    expect(logs[0]).toContain('reviews: search failed: HTTP 502');
  });
});

it('files historical requests without jobs on enable and starts only requests after the cutoff', async () => {
  const now = Date.parse('2026-11-11T12:00:00Z');
  fs.writeFileSync(path.join(home, 'config.toml'), '[reviews]\nenabled = true\nmode = "auto-review"\n[repos.web]\npath = "/w"\norigin = "https://github.com/acme/web.git"\n');
  const { loadConfig, reviewAutomationCutoff } = await import('@lobstah/core');
  reviewAutomationCutoff(loadConfig().reviews, undefined, now - 3600000);
  const prs = [
    { number: 1, requests: [{ id: 'old', at: '2026-10-15T09:00:00Z', to: ME }] },
    { number: 2, requests: [{ id: 'new', at: '2026-11-11T11:30:00Z', to: ME }] },
  ];
  for (let i = 0; i < 2; i++) await reviewsLoop(ME, tok, () => {}, { now: now + i, run: gh(prs, []) });
  expect(listReviews()).toHaveLength(2);
  expect(latestRound(readReview('review:acme/web#1')!)).toMatchObject({ state: 'requested', reason: expect.stringContaining('requested before') });
  expect(latestRound(readReview('review:acme/web#1')!)?.dispatch).toBeUndefined();
  expect(latestRound(readReview('review:acme/web#2')!)?.state).toBe('drafting');
  expect(pendingIds('chore')).toHaveLength(1);
});

describe('the review opt-in identity', () => {
  const BOT = 'codeclaw[bot]';
  const TEAM = 'acme/reviewers';
  const optInConfig = (reviews: string[], ...repo: string[]) =>
    fs.writeFileSync(path.join(home, 'config.toml'), ['[reviews]', 'enabled = true', 'work = "off"', ...reviews, ...CONFIG.slice(3), ...repo].join('\n'));
  const searches = (run: GhGraphql, seen: Array<{ q: string; identity: unknown }>): GhGraphql => (body, token) => {
    if (body.query === REVIEW_SEARCH) seen.push({ q: String(body.variables.q), identity: body.variables.identity });
    return run(body, token);
  };

  it('unset, a review request for the reviewing identity opts the PR in', async () => {
    config();
    const seen: Array<{ q: string; identity: unknown }> = [];
    await reviewsLoop(ME, tok, () => {}, { run: searches(gh([{ number: 1 }], []), seen) });
    expect(seen).toEqual([{ q: 'is:pr is:open user-review-requested:chris archived:false sort:created-asc', identity: ME }]);
    expect(listReviews().map((r) => r.key)).toEqual(['review:acme/web#1']);
  });

  it('a login opts PRs in by its request, while reviews are still read as the reviewing identity', async () => {
    optInConfig([`reviewRequestedIdentity = "${ME}"`]);
    const seen: Array<{ q: string; identity: unknown }> = [];
    const prs: Pr[] = [{ number: 1 }, { number: 2, requests: [{ id: 'RRE_bot', at: '2026-10-15T09:00:00Z', to: BOT }] }];
    await reviewsLoop(BOT, tok, () => {}, { run: searches(gh(prs, []), seen) });
    expect(seen).toEqual([{ q: 'is:pr is:open user-review-requested:chris archived:false sort:created-asc', identity: BOT }]);
    expect(listReviews().map((r) => r.key)).toEqual(['review:acme/web#1']);
  });

  it('a team opts PRs in by its team request, matched by org and slug', async () => {
    optInConfig([`reviewRequestedIdentity = "${TEAM}"`]);
    const seen: Array<{ q: string; identity: unknown }> = [];
    const asked = (id: string, team: string) => [{ id, at: '2026-10-15T09:00:00Z', to: team, team: true }];
    const prs: Pr[] = [{ number: 1, requests: asked('RRE_team', 'Acme/Reviewers') }, { number: 2, requests: asked('RRE_other', 'acme/other') }];
    await reviewsLoop(BOT, tok, () => {}, { run: searches(gh(prs, []), seen) });
    expect(seen).toEqual([{ q: `is:pr is:open team-review-requested:${TEAM} archived:false sort:created-asc`, identity: BOT }]);
    expect(listReviews().map((r) => r.key)).toEqual(['review:acme/web#1']);
    expect(readReview('review:acme/web#1')).toMatchObject({ rounds: [{ id: 'RRE_team', requestedBy: 'dana' }] });
  });

  it.each([
    { optIn: ME, reviewers: [{ user: ME }], expected: 'requested' },
    { optIn: ME, reviewers: [{ user: BOT }], expected: 'withdrawn' },
    { optIn: ME, reviewers: [{ team: ['dana', ME], slug: 'acme/other' }], expected: 'requested' },
    { optIn: TEAM, reviewers: [{ team: [], slug: TEAM }], expected: 'requested' },
    { optIn: TEAM, reviewers: [{ team: [BOT], slug: 'acme/other' }], expected: 'withdrawn' },
    { optIn: TEAM, reviewers: [{ user: ME }], expected: 'withdrawn' },
  ] as const)('a PR stays in scope only while $optIn is still requested: $reviewers', async ({ optIn, reviewers, expected }) => {
    optInConfig([`reviewRequestedIdentity = "${optIn}"`]);
    const requests = optIn === TEAM ? [{ id: 'RRE_1', at: '2026-10-15T09:00:00Z', to: TEAM, team: true }] : undefined;
    await reviewsLoop(BOT, tok, () => {}, { run: gh([{ number: 1, requests }], []) });
    expect(latestRound(readReview('review:acme/web#1')!)!.state).toBe('requested');
    await reviewsLoop(BOT, tok, () => {}, { run: gh([], [], undefined, [{ number: 1, reviewers: [...reviewers] }]) });
    expect(latestRound(readReview('review:acme/web#1')!)!.state).toBe(expected);
  });

  it('a repo can opt in through its own identity, searched alongside the default', async () => {
    optInConfig([], '[repos.web.reviews]', `reviewRequestedIdentity = "${TEAM}"`);
    const seen: Array<{ q: string; identity: unknown }> = [];
    const prs: Pr[] = [{ number: 1 }, { number: 2, requests: [{ id: 'RRE_team', at: '2026-10-15T09:00:00Z', to: TEAM, team: true }] }];
    await reviewsLoop(ME, tok, () => {}, { run: searches(gh(prs, []), seen) });
    expect(seen.map((s) => s.q)).toEqual(['is:pr is:open user-review-requested:chris archived:false sort:created-asc', `is:pr is:open team-review-requested:${TEAM} archived:false sort:created-asc`]);
    expect(listReviews().map((r) => r.key)).toEqual(['review:acme/web#2']);
  });

  it('audit 16: records requests it ignores for an unconfigured repo or another identity, for doctor and status', async () => {
    optInConfig([], '[repos.web.reviews]', `reviewRequestedIdentity = "${TEAM}"`);
    const run: GhGraphql = (body, token) => body.query === REVIEW_SEARCH && String(body.variables.q).includes('team-review-requested')
      ? gh([], [])(body, token)
      : gh([{ number: 1 }, { number: 5, repo: 'other/lib' }], [])(body, token);
    await reviewsLoop(ME, tok, () => {}, { run });
    expect(listReviews()).toEqual([]);
    expect(readReviewIntake()!.ignored).toEqual([
      { url: 'https://github.com/acme/web/pull/1', reason: `requested from chris, but acme/web reviews requests to team ${TEAM}` },
      { url: 'https://github.com/other/lib/pull/5', reason: 'other/lib is not one of lobstah\'s repos and [reviews].repos is "configured"' },
    ]);
    await reviewsLoop(ME, tok, () => {}, { run: gh([], []) });
    expect(readReviewIntake()!.ignored).toEqual([]);
  });

  it('audit 18: a request while muted is remembered until GitHub withdraws it', async () => {
    config();
    await reviewsLoop(ME, tok, () => {}, { run: gh([{ number: 1 }], []) });
    muteReview('review:acme/web#1');
    const again = [{ id: 'RRE_1', at: '2026-10-15T09:00:00Z', to: ME }, { id: 'RRE_again', at: '2026-10-15T10:00:00Z', to: ME }];
    await reviewsLoop(ME, tok, () => {}, { run: gh([{ number: 1, requests: again }], []) });
    expect(readReview('review:acme/web#1')!.mutedRequest).toMatchObject({ id: 'RRE_again', requestedAt: '2026-10-15T10:00:00Z' });
    await reviewsLoop(ME, tok, () => {}, { run: gh([{ number: 2 }], [], 60, [{ number: 1, reviewers: [{ user: ME }] }]) });
    expect(readReview('review:acme/web#1')!.mutedRequest).toMatchObject({ id: 'RRE_again' });
    await reviewsLoop(ME, tok, () => {}, { run: gh([], [], undefined, [{ number: 1, reviewers: [] }]) });
    expect(readReview('review:acme/web#1')!.mutedRequest).toBeUndefined();
  });

  it.each(['', 'acme/', 'acme/team/extra', 7])('refuses reviewRequestedIdentity = %j', async (value) => {
    const { parseReviews } = await import('@lobstah/core');
    expect(() => parseReviews({ reviewRequestedIdentity: value })).toThrow('[reviews].reviewRequestedIdentity must be a GitHub login or "org/team-slug"');
  });
});


it('audit 11: records successful request search without treating a failed search as success', async () => {
  config();
  const now = Date.parse('2026-12-10T12:00:00Z');
  await reviewsLoop(ME, tok, () => {}, { run: () => ({ status: 1, stdout: '', stderr: 'Bad credentials' }), now });
  expect(readReviewHealth().lastSearchAt).toBeUndefined();
  await reviewsLoop(ME, tok, () => {}, { run: gh([], []), now });
  expect(readReviewHealth().lastSearchAt).toBe('2026-12-10T12:00:00.000Z');
});
