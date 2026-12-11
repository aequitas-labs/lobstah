import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { appendStatus, claimNext, complete, ensureLayout, latestRound, observeReviewRequest, pendingIds, queuedDescriptor, readReview, reviewRoundDir, writeReview } from '@lobstah/core';
import { REVIEW_SEARCH, reviewsLoop } from '../src/loops/reviews.js';
import type { GhGraphql } from '../src/loops/reviews.js';
import { removeTempDir } from '../../../test/temp-dir.js';

const KEY = 'review:acme/web#7';
const REVIEWER = 'reviewer[bot]';
const SEARCH_IDENTITY = 'review-requests';
const HEAD = 'a'.repeat(40);
const NOW = Date.parse('2026-11-18T12:00:00Z');
const REVIEWED_AT = '2026-11-18T11:00:00Z';
const page = <T>(nodes: T[], endCursor: string | null = null) => ({ nodes, pageInfo: { hasNextPage: endCursor !== null, endCursor } });
const round = () => latestRound(readReview(KEY)!)!;

interface Comment {
  id: string;
  createdAt: string;
  author: { login: string; __typename: string };
  body: string;
  url: string;
}

interface Thread {
  id: string;
  path: string;
  line: number;
  isResolved: boolean;
  isOutdated: boolean;
  comments: ReturnType<typeof page<Comment>>;
}

const comment = (id: string, login = 'dana', createdAt = '2026-11-18T11:30:00Z', type = 'User'): Comment => ({
  id, createdAt, author: { login, __typename: type }, body: 'The caller serializes retries; the contract needs no change.', url: `https://github.com/acme/web/pull/7#${id}`,
});
const thread = (id = 'T_one', replies = [comment('reply')], author = REVIEWER): Thread => ({
  id, path: 'a.ts', line: 4, isResolved: false, isOutdated: false,
  comments: page([{ ...comment(`root-${id}`, author, '2026-11-18T10:59:00Z', 'Bot'), body: 'Possible race.' }, ...replies]),
});

let home: string;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'lobstah-thread-replies-'));
  process.env.LOBSTAH_HOME = home;
  ensureLayout();
  fs.writeFileSync(path.join(home, 'config.toml'), ['[reviews]', 'enabled = true', 'requestedAfter = "1970-01-01T00:00:00Z"',
    `identity = "${REVIEWER}"`, `reviewRequestedIdentity = "${SEARCH_IDENTITY}"`, 'mode = "auto-review"', 'work = "headless"', 'autoPostApprove = "auto-post"',
    '[repos.web]', 'path = "/w"', 'origin = "git@github.com:acme/web.git"'].join('\n'));
  const item = observeReviewRequest({
    pr: { owner: 'acme', repo: 'web', number: 7, url: 'https://github.com/acme/web/pull/7', title: 'Retry', author: 'dana', headSha: HEAD,
      baseSha: 'b'.repeat(40), diffId: 'v2:patch', repoKey: 'web', state: 'OPEN' },
    round: { id: 'RRE_1', requestedAt: '2026-11-18T10:00:00Z', requestedBy: 'dana' },
  }, NOW - 7200_000).item;
  Object.assign(latestRound(item)!, { state: 'posted', verdict: 'comment', postedAt: REVIEWED_AT });
  writeReview(item);
  const dir = reviewRoundDir(KEY, 'RRE_1')!;
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'review.md'), 'Possible race.');
  fs.writeFileSync(path.join(dir, 'comments.json'), '[]');
  fs.writeFileSync(path.join(dir, 'verdict.json'), JSON.stringify({ verdict: 'comment', blocking: [] }));
  vi.stubGlobal('fetch', vi.fn(async () => Response.json([])));
});
afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.LOBSTAH_HOME;
  removeTempDir(home);
});

function github(threads: Thread[], opts: { listed?: boolean; failContext?: boolean } = {}) {
  const queries: string[] = [];
  const resolved: string[] = [];
  const run: GhGraphql = ({ query, variables }) => {
    queries.push(query);
    const ok = (data: unknown) => ({ status: 0, stdout: JSON.stringify({ data }) });
    if (query.includes('resolveReviewThread')) {
      const id = String(variables.id);
      resolved.push(id);
      threads.find(thread => thread.id === id)!.isResolved = true;
      return ok({ resolveReviewThread: { thread: { isResolved: true } } });
    }
    if (variables.id) return ok({ node: {
      isResolved: false, pullRequest: { number: 7, repository: { nameWithOwner: 'acme/web' } },
      comments: { nodes: [{ author: { login: REVIEWER } }] },
    } });
    const threadLimit = Number(query.match(/reviewThreads\(first: (\d+)\)/)?.[1] ?? 1);
    const snapshot = {
      totalCount: threads.length,
      ...page(threads.slice(0, threadLimit).map(thread => ({ comments: page(thread.comments.nodes.slice(0, 1)), latest: page(thread.comments.nodes.slice(-1)) }))),
      pageInfo: { hasNextPage: threads.length > threadLimit },
    };
    const pr = {
      number: 7, url: 'https://github.com/acme/web/pull/7', title: 'Retry', author: { login: 'dana' }, repository: { nameWithOwner: 'acme/web' },
      state: 'OPEN', headRefOid: HEAD, baseRefOid: 'b'.repeat(40), isDraft: false,
      reviews: page([{ databaseId: 9, state: 'COMMENTED', submittedAt: REVIEWED_AT, commit: { oid: HEAD } }]),
      reviewThreads: snapshot, reviewRequests: page([]),
      timelineItems: page([{ id: 'RRE_1', createdAt: '2026-11-18T10:00:00Z', actor: { login: 'dana' }, requestedReviewer: { __typename: 'User', login: SEARCH_IDENTITY } }]),
    };
    if (query === REVIEW_SEARCH) {
      expect(variables).toEqual({ identity: REVIEWER, cursor: null, q: `is:pr is:open user-review-requested:${SEARCH_IDENTITY} archived:false sort:created-asc` });
      return ok({ search: { issueCount: opts.listed ? 1 : 0, nodes: opts.listed ? [pr] : [] } });
    }
    if (variables.number0) return ok({ pr0: { pullRequest: pr } });
    if (opts.failContext) return { status: 1, stdout: '', stderr: 'unavailable' };
    return ok({ repository: { pullRequest: { reviewThreads: page(threads) } } });
  };
  return { run, queries, resolved, poll: (elapsed = 0) => reviewsLoop(REVIEWER, () => 'token', () => {}, { run, now: NOW + elapsed }) };
}

const contextQueries = (queries: string[]) => queries.filter(query => query.includes('isOutdated resolvedBy'));

describe('replies in the reviewer’s threads', () => {
  it.each([false, true])('starts one round on the same head with prior review and reply context (request listed: %s)', async listed => {
    const gh = github([thread()], { listed });
    await gh.poll();
    expect(readReview(KEY)!.rounds).toHaveLength(2);
    expect(round()).toMatchObject({ state: 'drafting', headSha: HEAD, localRequest: true, replyIds: ['reply'] });
    const brief = queuedDescriptor(round().dispatch!, 'chore')!.brief;
    expect(brief).toContain(`Last reviewed head: ${HEAD}`);
    expect(brief).toContain('The caller serializes retries; the contract needs no change.');
    expect(brief).toContain('"id":"T_one"');
    await gh.poll(31_000);
    expect(readReview(KEY)!.rounds).toHaveLength(2);
    expect(pendingIds('chore')).toEqual([round().dispatch]);
    expect(contextQueries(gh.queries)).toHaveLength(1);
  });

  it.each([
    ['before the latest review', comment('reply', 'dana', '2026-11-18T10:59:30Z')],
    ['at the latest review', comment('reply', 'dana', REVIEWED_AT)],
    ['from the reviewer', comment('reply', REVIEWER, undefined, 'Bot')],
    ['from another bot', comment('reply', 'other[bot]', undefined, 'Bot')],
    ['from a bot without a suffix', comment('reply', 'automation', undefined, 'Bot')],
  ] as const)('ignores a reply %s', async (_, reply) => {
    const gh = github([thread('T_one', [reply])]);
    await gh.poll();
    await gh.poll(31_000);
    expect(readReview(KEY)!.rounds).toHaveLength(1);
    expect(pendingIds('chore')).toEqual([]);
    expect(contextQueries(gh.queries)).toHaveLength(Date.parse(reply.createdAt) > Date.parse(REVIEWED_AT) ? 1 : 0);
  });

  it('ignores replies on threads someone else opened, including the search identity', async () => {
    const gh = github([thread('T_other', [comment('reply')], SEARCH_IDENTITY)]);
    await gh.poll();
    expect(readReview(KEY)!.rounds).toHaveLength(1);
    expect(contextQueries(gh.queries)).toHaveLength(0);
  });

  it.each([REVIEWER, 'dana'])('carries replies on an already resolved thread (resolved by %s)', async resolvedBy => {
    const resolved = { ...thread(), isResolved: true, resolvedBy: { login: resolvedBy } };
    const item = readReview(KEY)!;
    latestRound(item)!.confirmedThreads = [{ id: resolved.id, headSha: HEAD, at: REVIEWED_AT }];
    writeReview(item);
    const gh = github([resolved]);
    await gh.poll();
    expect(round().resolvedThreads).toMatchObject([{ id: 'T_one', resolvedBy, comments: [{ body: 'Possible race.' }, { id: 'reply' }] }]);
    expect(queuedDescriptor(round().dispatch!, 'chore')!.brief).toContain('The caller serializes retries; the contract needs no change.');
  });

  it('finds a human reply even when the latest reply is from a bot', async () => {
    const gh = github([thread('T_one', [comment('reply'), comment('bot-reply', 'other[bot]', '2026-11-18T11:31:00Z', 'Bot')])]);
    await gh.poll();
    expect(round().replyIds).toEqual(['reply']);
  });

  it('audit 26 does not consume replies when their context could not be read', async () => {
    const options = { failContext: true };
    const gh = github([thread()], options);
    await gh.poll();
    expect(readReview(KEY)!.rounds).toHaveLength(1);
    options.failContext = false;
    await gh.poll(31_000);
    expect(round().replyIds).toBeUndefined();
    await gh.poll(60_000);
    expect(round().replyIds).toEqual(['reply']);
  });

  it('checks beyond the snapshot’s first page of threads', async () => {
    const gh = github([thread('T_other', [], 'sam'), thread()]);
    await gh.poll();
    expect(round().replyIds).toEqual(['reply']);
  });

  it('does not retry the same reply set after its round is dismissed, but starts a round for another reply', async () => {
    const threads = [thread()];
    const gh = github(threads);
    await gh.poll();
    const item = readReview(KEY)!;
    latestRound(item)!.state = 'dismissed';
    writeReview(item);
    await gh.poll(31_000);
    expect(readReview(KEY)!.rounds).toHaveLength(2);
    threads[0]!.comments.nodes.push(comment('reply-two', 'dana', '2026-11-18T12:01:00Z'));
    await gh.poll(62_000);
    expect(readReview(KEY)!.rounds).toHaveLength(3);
    expect(round().replyIds).toEqual(['reply-two']);
  });

  it('resolves every settled thread and approves without another push or review request', async () => {
    const threads = [thread(), thread('T_two', [comment('reply-two')])];
    const gh = github(threads);
    const events: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (target: string, init?: RequestInit) => {
      if (target.endsWith('/graphql')) return Response.json({ data: { viewer: { login: REVIEWER } } });
      if (init?.method === 'POST') {
        events.push(JSON.parse(String(init.body)).event);
        return Response.json({ id: 99 });
      }
      if (target.endsWith('/reviews?per_page=100')) return Response.json([]);
      return Response.json({ head: { sha: HEAD }, state: 'open' });
    }));
    await gh.poll();
    const r = round();
    expect(claimNext('chore')).toBe(r.dispatch);
    const dir = reviewRoundDir(KEY, r.id)!;
    fs.writeFileSync(path.join(dir, 'review.md'), '');
    fs.writeFileSync(path.join(dir, 'comments.json'), '[]');
    fs.writeFileSync(path.join(dir, 'verdict.json'), JSON.stringify({ verdict: 'approve', blocking: [], threads: threads.map(thread => ({
      id: thread.id, status: 'addressed', reason: 'The caller serializes retries.',
    })) }));
    appendStatus(r.dispatch!, 'chore', 'done', 'draft ready', new Date(NOW + 20_000).toISOString());
    complete(r.dispatch!, 'chore');
    await gh.poll(31_000);
    expect(gh.resolved).toEqual(['T_one', 'T_two']);
    expect(threads.every(thread => thread.isResolved)).toBe(true);
    expect(events).toEqual(['APPROVE']);
    expect(round()).toMatchObject({ state: 'posted', verdict: 'approve', headSha: HEAD });
    await gh.poll(62_000);
    expect(readReview(KEY)!.rounds).toHaveLength(2);
    expect(events).toEqual(['APPROVE']);
  });
});
