import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  addWatch,
  cachedPrStackLink,
  cachedPrView,
  ensureLayout,
  githubBlockedUntil,
  githubPollIntervalSecs,
  listNotices,
  parsePrRef,
  prBatchQuery,
  preparePrWatchBatch,
  readWatch,
  recordGitHubRateLimit,
  recordGitHubResponse,
  recordWatchFailure,
  recordWatchSuccess,
  retireTerminalPrWatches,
  splitGitHubResponse,
  upsertPr,
  prEvidence,
  watchesDir,
} from '../src/index.js';
import type { GhPrView, PrRef, PrBatchRun } from '../src/index.js';
import { removeTempDir } from '../../../test/temp-dir.js';

let home: string;
const T = Date.parse('2026-10-09T08:00:00Z');
const ref = (n: number, repo = 'web') => parsePrRef(`pr:acme/${repo}#${n}`)!;
const view = (n: number): GhPrView => ({
  state: 'OPEN',
  isDraft: false,
  headRefOid: `sha${n}`,
  baseRefName: 'main',
  baseRefOid: 'base',
  headRefName: `feature-${n}`,
  mergeStateStatus: 'CLEAN',
  reviewDecision: 'APPROVED',
  statusCheckRollup: [],
  reviews: [],
});
const snapshot = (n: number) => ({
  ...view(n),
  number: n,
  url: ref(n).url,
  reviews: { nodes: [], pageInfo: { endCursor: 'review-0' } },
  comments: { nodes: [], pageInfo: { endCursor: 'comment-0' } },
  reviewThreads: { nodes: [{ isResolved: false }], pageInfo: { hasNextPage: false } },
  commits: {
    nodes: [
      {
        commit: {
          statusCheckRollup: {
            contexts: {
              nodes: [
                {
                  __typename: 'CheckRun',
                  name: 'ci',
                  status: 'COMPLETED',
                  conclusion: 'SUCCESS',
                  checkSuite: { app: { slug: 'actions' } },
                },
              ],
              pageInfo: { hasNextPage: false },
            },
          },
        },
      },
    ],
  },
});
const response = (repository: Record<string, unknown>, remaining = 4000) => ({
  status: 0,
  stdout: `HTTP/2.0 200 OK\r\nX-Ratelimit-Resource: graphql\r\nX-Ratelimit-Limit: 5000\r\nX-Ratelimit-Remaining: ${remaining}\r\nX-Ratelimit-Reset: ${(T + 3600_000) / 1000}\r\n\r\n${JSON.stringify({ data: { repository, rateLimit: { cost: 1 } } })}`,
});
const register = (n: number, repo = 'web') => addWatch(ref(n, repo).key, `lobstah watch check-pr '${ref(n, repo).key}' --cursor {cursor}`);
const saveWatch = (w: ReturnType<typeof register>) =>
  fs.writeFileSync(path.join(watchesDir(), `${w.key.replace(/[^A-Za-z0-9._-]+/g, '-')}.json`), JSON.stringify(w));
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'lobstah-pr-poll-'));
  process.env.LOBSTAH_HOME = home;
  process.env.LOBSTAH_PR_BATCH = '1';
  ensureLayout();
  vi.useFakeTimers();
  vi.setSystemTime(T);
});
afterEach(() => {
  vi.useRealTimers();
  delete process.env.LOBSTAH_HOME;
  delete process.env.LOBSTAH_PR_BATCH;
  removeTempDir(home);
});

describe('repository PR batch', () => {
  it('records new inline reviewer comments on existing threads, excluding author replies', () => {
    register(1);
    const raw = { ...snapshot(1), author: { login: 'owner' }, reviewThreads: { nodes: [{ isResolved: false,
      comments: { nodes: [
        { createdAt: '2026-10-09T07:00:00Z', author: { login: 'reviewer' } },
        { createdAt: '2026-10-09T07:30:00Z', author: { login: 'owner' } },
      ] } }], pageInfo: { hasNextPage: false } } };
    preparePrWatchBatch(45, T, { run: () => response({ pr1: raw }) });
    expect(cachedPrView(ref(1))?.lastInlineCommentAt).toBe('2026-10-09T07:00:00Z');
    raw.reviewThreads.nodes[0]!.comments.nodes.push({ createdAt: '2026-10-09T08:00:00Z', author: { login: 'reviewer' } });
    preparePrWatchBatch(45, T + 60_000, { run: () => response({ pr1: raw }) });
    expect(cachedPrView(ref(1))?.lastInlineCommentAt).toBe('2026-10-09T08:00:00Z');
  });

  it('carries the head commit date and unresolved reviewer comment date in the existing batch', () => {
    register(1);
    const raw = snapshot(1);
    const commit = { ...raw.commits.nodes[0]!.commit, committedDate: '2026-10-09T07:00:00Z' };
    const run = vi.fn(() => response({ pr1: { ...raw, author: { login: 'worker' },
      reviews: { nodes: [{ author: { login: 'reviewer' }, state: 'CHANGES_REQUESTED', submittedAt: '2026-10-09T06:00:00Z' }] },
      commits: { nodes: [{ commit }] }, reviewThreads: { nodes: [{ isResolved: false, comments: { nodes: [
        { createdAt: '2026-10-09T06:00:00Z', author: { login: 'reviewer' } },
        { createdAt: '2026-10-09T08:00:00Z', author: { login: 'worker' } },
      ] } }] },
    } }));
    const detail = vi.fn(() => view(1));
    preparePrWatchBatch(45, T, { run, detail });
    expect(cachedPrView(ref(1))).toMatchObject({ headCommittedAt: '2026-10-09T07:00:00Z', lastUnresolvedCommentAt: '2026-10-09T06:00:00Z' });
    expect(run).toHaveBeenCalledOnce();
    expect(detail).not.toHaveBeenCalled();
  });

  it('40 watches make 80 batch calls/hour, not 6400 legacy view/thread calls; unchanged snapshots need no details', () => {
    const repo: Record<string, unknown> = {};
    for (let n = 1; n <= 40; n++) {
      register(n);
      repo[`pr${n}`] = snapshot(n);
    }
    const run = vi.fn(() => response(repo)),
      detail = vi.fn(() => view(1));
    for (let tick = 0; tick < 80; tick++) {
      vi.setSystemTime(T + tick * 45_000);
      preparePrWatchBatch(45, Date.now(), { run, detail });
      preparePrWatchBatch(45, Date.now(), { run, detail });
    }
    expect(run).toHaveBeenCalledTimes(80);
    expect(detail).not.toHaveBeenCalled();
    expect(cachedPrView(ref(40))).toMatchObject({
      headRefOid: 'sha40',
      unresolvedThreads: 1,
      statusCheckRollup: [{ name: 'ci', app: { slug: 'actions' } }],
    });
  });

  it('one query per repository; custom checks are not replaced', () => {
    register(1);
    register(2);
    register(3, 'api');
    addWatch(ref(4).key, 'echo custom');
    const run = vi.fn<PrBatchRun>((query, r) => response(Object.fromEntries([1, 2, 3].map((n) => [`pr${n}`, snapshot(n)]))));
    preparePrWatchBatch(45, T, { run });
    expect(run).toHaveBeenCalledTimes(2);
    const q = run.mock.calls.find(([, r]) => r.repo === 'web')![0];
    expect(q).toContain('pr1:pullRequest(number:1)');
    expect(q).toContain('pr2:pullRequest(number:2)');
    expect(q).not.toContain('pr4:');
    expect(q).toContain('comments(last:1)');
    expect(q).toContain('reviews(last:100)');
  });

  it('reads details only for changed/incomplete PRs, reusing detail on the next unchanged cycle', () => {
    register(1);
    register(2);
    const raw = snapshot(1);
    raw.commits.nodes[0]!.commit.statusCheckRollup.contexts.pageInfo.hasNextPage = true;
    const run = () => response({ pr1: raw, pr2: snapshot(2) });
    const detail = vi.fn(() => ({ ...view(1), unresolvedThreads: 4 }));
    preparePrWatchBatch(45, T, { run, detail });
    preparePrWatchBatch(45, T + 45_000, { run, detail });
    expect(detail).toHaveBeenCalledTimes(1);
    expect(cachedPrView(ref(1))?.unresolvedThreads).toBe(4);
    raw.comments.pageInfo.endCursor = 'new-comment';
    preparePrWatchBatch(45, T + 90_000, { run, detail });
    expect(detail).toHaveBeenCalledTimes(2);
  });

  it('caches positive and negative branch links so stack discovery does not poll per watch', () => {
    register(1);
    upsertPr(prEvidence(ref(1), view(1), new Date(T).toISOString()));
    const { query, links } = prBatchQuery([ref(1)]);
    expect(query).toContain('baseRefName:"feature-1"');
    const repository: Record<string, unknown> = { pr1: snapshot(1) };
    for (const link of links) repository[link.alias] = { nodes: link.key.endsWith(':base:feature-1') ? [snapshot(2)] : [] };
    preparePrWatchBatch(45, T, { run: () => response(repository) });
    expect(cachedPrStackLink(ref(1), 'feature-1', 'base')?.[0]?.number).toBe(2);
    expect(cachedPrStackLink(ref(1), 'main', 'head')).toEqual([]);
    expect(cachedPrStackLink(ref(1), 'unknown', 'head')).toBeUndefined();
  });

  it("does not bypass a watch backoff with detail calls from another watch's batch", () => {
    const w = register(1);
    register(2);
    const raw = snapshot(1);
    raw.reviews.pageInfo = { ...raw.reviews.pageInfo, hasPreviousPage: true };
    const run = () => response({ pr1: raw, pr2: snapshot(2) });
    const detail = vi.fn(() => view(1));
    preparePrWatchBatch(45, T, { run, detail });
    Object.assign(w, { lastCheckedAt: new Date(T).toISOString(), failures: 3, errorKind: 'auth' });
    saveWatch(w);
    raw.comments.pageInfo.endCursor = 'changed';
    preparePrWatchBatch(45, T + 45_000, { run, detail });
    expect(detail).toHaveBeenCalledTimes(1);
    preparePrWatchBatch(45, T + 360_000, { run, detail });
    expect(detail).toHaveBeenCalledTimes(2);
  });

  it('an incomplete changed snapshot does not masquerade as an old success or bypass detail backoff', () => {
    const w = register(1);
    register(2);
    const raw = snapshot(1);
    raw.reviews.pageInfo = { ...raw.reviews.pageInfo, hasPreviousPage: true };
    const run = () => response({ pr1: raw, pr2: snapshot(2) });
    const detail = vi.fn(() => ({ ...view(1), headRefOid: raw.headRefOid }));
    preparePrWatchBatch(45, T, { run, detail });
    Object.assign(w, { lastCheckedAt: new Date(T).toISOString(), failures: 3, errorKind: 'auth' });
    saveWatch(w);
    raw.headRefOid = 'changed-head';
    preparePrWatchBatch(45, T + 45_000, { run, detail });
    expect(() => cachedPrView(ref(1))).toThrow('details deferred');
    preparePrWatchBatch(45, T + 90_000, { run, detail });
    expect(() => cachedPrView(ref(1))).toThrow('details deferred');
    expect(detail).toHaveBeenCalledTimes(1);
    vi.setSystemTime(T + 360_000);
    preparePrWatchBatch(45, Date.now(), { run, detail });
    expect(cachedPrView(ref(1))).toMatchObject({ headRefOid: 'changed-head', fetchedAt: new Date(T + 360_000).toISOString() });
    expect(detail).toHaveBeenCalledTimes(2);
  });

  it('cache reads preserve fetch time; an unchanged new GitHub read advances it', () => {
    register(1);
    const run = vi.fn(() => response({ pr1: snapshot(1) }));
    preparePrWatchBatch(45, T, { run });
    vi.setSystemTime(T + 30_000);
    preparePrWatchBatch(45, Date.now(), { run });
    expect(cachedPrView(ref(1))?.fetchedAt).toBe(new Date(T).toISOString());
    expect(run).toHaveBeenCalledTimes(1);
    vi.setSystemTime(T + 45_000);
    preparePrWatchBatch(45, Date.now(), { run });
    expect(cachedPrView(ref(1))?.fetchedAt).toBe(new Date(T + 45_000).toISOString());
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('dates the snapshot when the repository response arrives, not at the start of a long polling pass', () => {
    register(1);
    preparePrWatchBatch(45, T, { run: () => {
      vi.setSystemTime(T + 2_000);
      return response({ pr1: snapshot(1) });
    } });
    expect(cachedPrView(ref(1))?.fetchedAt).toBe(new Date(T + 2_000).toISOString());
  });

  it('retires existing merged/closed watches at startup, without any API or duplicate notice', () => {
    for (const [n, state] of [
      [1, 'MERGED'],
      [2, 'CLOSED'],
    ] as const) {
      register(n);
      upsertPr(prEvidence(ref(n), { ...view(n), state }, new Date(T).toISOString()));
    }
    expect(retireTerminalPrWatches()).toHaveLength(2);
    expect(readWatch(ref(1).key)).toBeUndefined();
    expect(readWatch(ref(2).key)).toBeUndefined();
    const run = vi.fn(() => response({}));
    preparePrWatchBatch(45, T, { run });
    expect(run).not.toHaveBeenCalled();
    expect(listNotices()).toEqual([]);
  });
});

describe('shared GitHub budget', () => {
  it('reads response headers without another API request and stretches a low-budget cycle to leave half for workers', () => {
    const parsed = splitGitHubResponse(response({}, 100).stdout);
    expect(JSON.parse(parsed.body).data.repository).toEqual({});
    recordGitHubResponse(parsed.headers, { now: T, cost: 5 });
    expect(githubPollIntervalSecs(45, T)).toBe(360);
    expect(githubPollIntervalSecs(45, T, 2)).toBe(720);
    expect(githubPollIntervalSecs(45, T + 3600_000)).toBe(45);
  });

  it('one shared rate-limit notice and recovery, no per-watch streaks; waits until reset', () => {
    for (let n = 1; n <= 40; n++) register(n);
    const run = vi.fn(() => ({ ...response({}, 0), status: 1, stderr: 'API rate limit already exceeded' }));
    preparePrWatchBatch(45, T, { run });
    expect(githubBlockedUntil(T)).toBe(T + 3600_000);
    for (let n = 1; n <= 40; n++) {
      const w = readWatch(ref(n).key)!;
      recordWatchFailure(w, 'API rate limit exceeded', 1, new Date(T + 1000));
      expect(w.failures).toBeUndefined();
    }
    preparePrWatchBatch(45, T + 45_000, { run });
    expect(run).toHaveBeenCalledTimes(1);
    expect(listNotices(100).map((n) => n.kind)).toEqual(['rate-limited']);
    vi.setSystemTime(T + 3600_000);
    preparePrWatchBatch(45, Date.now(), {
      run: () => response(Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`pr${i + 1}`, snapshot(i + 1)]))),
    });
    expect(listNotices(100).map((n) => n.kind)).toEqual(['rate-limited', 'rate-limit-recovered']);
  });

  it('honors Retry-After and does not extend the window for each watch error', () => {
    recordGitHubRateLimit(T, T + 120_000);
    recordGitHubRateLimit(T + 90_000);
    expect(githubBlockedUntil(T + 90_000)).toBe(T + 120_000);
  });

  it('a secondary limit with healthy primary budgets waits one minute, not until the hourly reset', () => {
    recordGitHubResponse({ 'x-ratelimit-resource': 'core', 'x-ratelimit-limit': '5000', 'x-ratelimit-remaining': '4985', 'x-ratelimit-reset': String((T + 47 * 60_000) / 1000) }, { now: T });
    recordGitHubResponse(splitGitHubResponse(response({}, 4378).stdout).headers, { now: T });
    recordGitHubRateLimit(T);
    expect(githubBlockedUntil(T)).toBe(T + 60_000);
    expect(listNotices()[0]?.text).toContain('secondary rate limit');
  });

  it('doubles secondary retry delays up to fifteen minutes, without multiplying one batch across watches', () => {
    let now = T;
    for (const seconds of [60, 120, 240, 480, 900, 900]) {
      recordGitHubRateLimit(now);
      const until = now + seconds * 1000;
      expect(githubBlockedUntil(now)).toBe(until);
      for (let watch = 0; watch < 40; watch++) recordGitHubRateLimit(now + 1000);
      expect(githubBlockedUntil(now + 1000)).toBe(until);
      now = until;
    }
    expect(listNotices().filter(notice => notice.kind === 'rate-limited')).toHaveLength(1);
  });

  it('uses only an exhausted resource reset, not a healthy resource with a later reset', () => {
    recordGitHubResponse({ 'x-ratelimit-resource': 'core', 'x-ratelimit-limit': '5000', 'x-ratelimit-remaining': '4985', 'x-ratelimit-reset': String((T + 47 * 60_000) / 1000) }, { now: T });
    recordGitHubResponse({ 'x-ratelimit-resource': 'graphql', 'x-ratelimit-limit': '5000', 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String((T + 10 * 60_000) / 1000) }, { now: T });
    recordGitHubRateLimit(T);
    expect(githubBlockedUntil(T)).toBe(T + 10 * 60_000);
    expect(listNotices()[0]?.text).toContain('primary rate limit (graphql)');
  });

  it('a healthy in-flight response cannot cancel secondary backoff; a successful retry resets its exponent', () => {
    recordGitHubRateLimit(T);
    recordGitHubResponse(splitGitHubResponse(response({}, 4000).stdout).headers, { now: T + 1000, success: true });
    expect(githubBlockedUntil(T + 1000)).toBe(T + 60_000);
    recordGitHubResponse(splitGitHubResponse(response({}, 3999).stdout).headers, { now: T + 60_000, success: true });
    expect(githubBlockedUntil(T + 60_000)).toBeUndefined();
    recordGitHubRateLimit(T + 120_000);
    expect(githubBlockedUntil(T + 120_000)).toBe(T + 180_000);
  });

  it('legacy per-watch rate-limit failures recover silently; other failure streaks remain intact', () => {
    const w = register(1);
    Object.assign(w, { failures: 3, errorKind: 'rate-limit', failingNoticed: true });
    recordWatchSuccess(w);
    expect(listNotices()).toEqual([]);
    recordWatchFailure(w, 'bad credentials', 1, new Date(T));
    recordWatchFailure(w, 'API rate limit exceeded', 1, new Date(T));
    expect(w.failures).toBe(1);
    expect(w.errorKind).toBe('auth');
  });

  it('clears persisted legacy rate-limit backoff before polling, without a recovery storm', () => {
    const w = register(1);
    Object.assign(w, { lastCheckedAt: new Date(T - 45_000).toISOString(), failures: 3, errorKind: 'rate-limit', failingNoticed: true });
    saveWatch(w);
    const run = vi.fn(() => response({ pr1: snapshot(1) }));
    preparePrWatchBatch(45, T, { run });
    expect(run).toHaveBeenCalledTimes(1);
    expect(readWatch(w.key)?.failures).toBeUndefined();
    expect(readWatch(w.key)?.errorKind).toBeUndefined();
    expect(listNotices()).toEqual([]);
  });
});

describe('repository batch lock', () => {
  const lockOf = (repo: string) => path.join(home, 'pr-polls', `acme_${repo}.json.lock`);

  it('a batch outlasting the stale rule keeps its lock: a second poller cannot take it', () => {
    register(1);
    let second: ReturnType<PrBatchRun> | undefined;
    const run = vi.fn<PrBatchRun>(() => {
      fs.utimesSync(lockOf('web'), T / 1000, T / 1000);
      vi.setSystemTime(T + 10 * 60_000);
      const inner = vi.fn<PrBatchRun>(() => response({ pr1: snapshot(1) }));
      preparePrWatchBatch(45, Date.now(), { run: inner });
      expect(inner).not.toHaveBeenCalled();
      expect(fs.existsSync(lockOf('web'))).toBe(true);
      return (second = response({ pr1: snapshot(1) }));
    });
    expect(() => preparePrWatchBatch(45, T, { run })).not.toThrow();
    expect(second).toBeDefined();
    expect(fs.existsSync(lockOf('web'))).toBe(false);
    expect(cachedPrView(ref(1))).toMatchObject({ headRefOid: 'sha1' });
  });

  it('a batch whose lock was removed underneath it finishes without throwing', () => {
    register(1);
    const run = vi.fn<PrBatchRun>(() => {
      fs.rmSync(lockOf('web'), { recursive: true, force: true });
      return response({ pr1: snapshot(1) });
    });
    expect(() => preparePrWatchBatch(45, T, { run })).not.toThrow();
    expect(cachedPrView(ref(1))).toMatchObject({ headRefOid: 'sha1' });
  });
});
