import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ensureLayout, latestRound, listReviews, readReview, writeReview } from '@lobstah/core';
import { REVIEW_SEARCH, reviewsLoop } from '../src/loops/reviews.js';
import type { GhGraphql } from '../src/loops/reviews.js';
import { readReviewIntakeProgress } from '../src/reviews-intake.js';
import { removeTempDir } from '../../../test/temp-dir.js';

const IDENTITY = 'reviewer';
const NOW = Date.parse('2026-12-01T12:00:00Z');
let home: string;

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'lobstah-review-pagination-'));
  process.env.LOBSTAH_HOME = home;
  ensureLayout();
  fs.writeFileSync(path.join(home, 'config.toml'), '[reviews]\nenabled = true\nmode = "on-demand"\n[repos.web]\npath = "/w"\norigin = "https://github.com/acme/web.git"\n');
  vi.stubGlobal('fetch', vi.fn(async () => Response.json([])));
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.LOBSTAH_HOME;
  removeTempDir(home);
});

function requestEvent(number: number, reviewer = IDENTITY) {
  return { id: `request-${number}`, createdAt: '2026-11-30T10:00:00Z',
    actor: { __typename: 'User', login: 'dana' }, requestedReviewer: { __typename: 'User', login: reviewer } };
}

function pr(number: number, matching = true) {
  return { number, url: `https://github.com/acme/web/pull/${number}`, title: `Change ${number}`,
    headRefOid: 'a'.repeat(40), author: { login: 'dana' }, repository: { nameWithOwner: 'acme/web' },
    timelineItems: { nodes: [requestEvent(number, matching ? IDENTITY : 'someone-else')],
      pageInfo: { hasPreviousPage: !matching, startCursor: matching ? null : `history-${number}-1` } } };
}

function ok(data: unknown) {
  return { status: 0, stdout: JSON.stringify({ data }) };
}

function search(nodes: ReturnType<typeof pr>[], hasNextPage = false, endCursor: string | null = null, issueCount = nodes.length) {
  return ok({ search: { nodes, issueCount, pageInfo: { hasNextPage, endCursor } } });
}

function history(number: number, matching: boolean, cursor: string | null, requested = true) {
  return ok({ repository: { pullRequest: { ...pr(number, matching), state: 'OPEN',
    reviewRequests: { nodes: requested ? [{ requestedReviewer: { __typename: 'User', login: IDENTITY } }] : [] },
    latestRequests: { nodes: [requestEvent(number, 'someone-else')] },
    timelineItems: { nodes: [requestEvent(number, matching ? IDENTITY : 'someone-else')],
      pageInfo: { hasPreviousPage: cursor !== null, startCursor: cursor } } } } });
}

const poll = (run: GhGraphql, log: (message: string) => void = () => {}) =>
  reviewsLoop(IDENTITY, () => 'token', log, { run, now: NOW });

describe('review intake pagination', () => {
  it('audit 14: resumes search pages from disk and starts a new sweep after the last page', async () => {
    const cursors: unknown[] = [];
    const logs: string[] = [];
    const run: GhGraphql = ({ query, variables }) => {
      if (query !== REVIEW_SEARCH) return ok({});
      cursors.push(variables.cursor);
      const offset = variables.cursor === 'page-2' ? 50 : variables.cursor === 'page-3' ? 100 : 0;
      return search(Array.from({ length: offset === 100 ? 1 : 50 }, (_, index) => pr(offset + index + 1)),
        offset < 100, offset === 0 ? 'page-2' : offset === 50 ? 'page-3' : null, 101);
    };
    await poll(run, (message) => logs.push(message));
    expect(cursors).toEqual([null]);
    expect(listReviews()).toHaveLength(50);
    expect(Object.values(readReviewIntakeProgress(IDENTITY).searches)).toEqual(['page-2']);
    await poll(run);
    expect(cursors).toEqual([null, 'page-2']);
    expect(listReviews()).toHaveLength(100);
    await poll(run);
    expect(listReviews()).toHaveLength(101);
    expect(readReviewIntakeProgress(IDENTITY).searches).toEqual({});
    await poll(run);
    expect(cursors).toEqual([null, 'page-2', 'page-3', null]);
    expect(logs).toContainEqual(expect.stringContaining('101 PRs'));
    expect(logs).toContainEqual(expect.stringContaining('next cycle'));
  });

  it('audit 14: settles submitted and closed PRs while the search has more pages', async () => {
    await poll(({ query }) => query === REVIEW_SEARCH ? search([pr(1), pr(2), pr(3)]) : ok({}));
    const staged = readReview('review:acme/web#3')!;
    Object.assign(latestRound(staged)!, { state: 'drafted', staged: { reviewId: '33', at: new Date(NOW).toISOString() } });
    writeReview(staged);
    const fetch = vi.fn(async () => Response.json({ state: 'COMMENTED', submitted_at: new Date(NOW).toISOString() }));
    const run: GhGraphql = ({ query, variables }) => {
      if (query === REVIEW_SEARCH) return search([pr(4)], true, 'next', 75);
      return ok(Object.fromEntries(Object.entries(variables).filter(([name]) => name.startsWith('number')).map(([name, number]) =>
        [`pr${name.slice(6)}`, { pullRequest: { state: number === 2 ? 'CLOSED' : 'OPEN', reviewRequests: { nodes: [] },
          reviews: { nodes: number === 1 ? [{ databaseId: 99, state: 'COMMENTED', submittedAt: new Date(NOW).toISOString(), commit: { oid: pr(1).headRefOid } }] : [] } } }])));
    };
    await reviewsLoop(IDENTITY, () => 'token', () => {}, { run, fetch, now: NOW });
    expect(latestRound(readReview('review:acme/web#1')!)!.state).toBe('posted');
    expect(latestRound(readReview('review:acme/web#2')!)!.state).toBe('closed');
    expect(latestRound(readReview('review:acme/web#3')!)!.state).toBe('posted');
    expect(fetch).toHaveBeenCalled();
  });

  it('audit 14: preserves the search cursor after a failed page', async () => {
    await poll(() => search([pr(1)], true, 'next', 75));
    await poll(() => ({ status: 1, stdout: '', stderr: 'HTTP 502' }));
    const cursors: unknown[] = [];
    await poll(({ query, variables }) => {
      if (query !== REVIEW_SEARCH) return ok({});
      cursors.push(variables.cursor);
      return search([pr(2)]);
    });
    expect(cursors).toEqual(['next']);
    expect(readReview('review:acme/web#2')).toBeDefined();
  });

  it('audit 14: keeps a separate search cursor for each opt-in identity', async () => {
    fs.appendFileSync(path.join(home, 'config.toml'), '[repos.web.reviews]\nreviewRequestedIdentity = "acme/reviewers"\n');
    const searches: Array<[unknown, unknown]> = [];
    const run: GhGraphql = ({ query, variables }) => {
      if (query !== REVIEW_SEARCH) return ok({});
      searches.push([variables.q, variables.cursor]);
      return search([], true, String(variables.q).includes('team-review') ? 'team-next' : 'user-next', 75);
    };
    await poll(run);
    await poll(run);
    expect(searches.map(([, cursor]) => cursor)).toEqual([null, null, 'user-next', 'team-next']);
  });

  it('audit 15: resumes older request events even when the PR leaves the search page', async () => {
    await poll(({ query }) => query === REVIEW_SEARCH ? search([pr(1, false)]) : ok({}));
    expect(readReview('review:acme/web#1')).toBeUndefined();
    const cursors: unknown[] = [];
    const run: GhGraphql = ({ query, variables }) => {
      if (query === REVIEW_SEARCH) return search([]);
      cursors.push(variables.before);
      return variables.before === 'history-1-1' ? history(1, false, 'history-1-2') : history(1, true, null);
    };
    await poll(run);
    expect(readReviewIntakeProgress(IDENTITY).requests[0]!.before).toBe('history-1-2');
    await poll(run);
    expect(cursors).toEqual(['history-1-1', 'history-1-2']);
    expect(latestRound(readReview('review:acme/web#1')!)!).toMatchObject({ id: 'request-1', requestedBy: 'dana' });
    expect(readReviewIntakeProgress(IDENTITY).requests).toEqual([]);
  });

  it('audit 15: bounds history work and lets later requests progress past a deep history', async () => {
    const logs: string[] = [];
    const numbers: unknown[] = [];
    await poll(({ query }) => query === REVIEW_SEARCH ? search(Array.from({ length: 7 }, (_, index) => pr(index + 1, false))) : ok({}), (message) => logs.push(message));
    const run: GhGraphql = ({ query, variables }) => {
      if (query === REVIEW_SEARCH) return search([]);
      numbers.push(variables.number);
      return history(Number(variables.number), false, `older-${variables.before}`);
    };
    await poll(run, (message) => logs.push(message));
    expect(numbers).toEqual([1, 2, 3, 4, 5]);
    await poll(run);
    expect(numbers).toEqual([1, 2, 3, 4, 5, 6, 7, 1, 2, 3]);
    expect(logs).toContainEqual(expect.stringContaining('7 review request histories need more pages'));
  });

  it('audit 15: retries a failed history page without losing its cursor', async () => {
    await poll(() => search([pr(1, false)]));
    await poll(({ query }) => query === REVIEW_SEARCH ? search([]) : { status: 1, stdout: '', stderr: 'HTTP 502' });
    expect(readReviewIntakeProgress(IDENTITY).requests[0]!.before).toBe('history-1-1');
    await poll(({ query }) => query === REVIEW_SEARCH ? search([]) : history(1, true, null));
    expect(readReview('review:acme/web#1')).toBeDefined();
  });

  it('audit 15: discards a queued request that is no longer requested', async () => {
    await poll(() => search([pr(1, false)]));
    await poll(({ query }) => query === REVIEW_SEARCH ? search([]) : history(1, true, null, false));
    expect(readReview('review:acme/web#1')).toBeUndefined();
    expect(readReviewIntakeProgress(IDENTITY).requests).toEqual([]);
  });

  it('audit 15: uses a newer matching event found while paging older requests', async () => {
    await poll(() => search([pr(1, false)]));
    const latest = { ...requestEvent(2), createdAt: '2026-12-01T10:00:00Z' };
    await poll(({ query }) => query === REVIEW_SEARCH ? search([]) : ok({ repository: { pullRequest: {
      ...pr(1), state: 'OPEN', reviewRequests: { nodes: [{ requestedReviewer: { __typename: 'User', login: IDENTITY } }] },
      latestRequests: { nodes: [latest] },
    } } }));
    expect(latestRound(readReview('review:acme/web#1')!)!.id).toBe(latest.id);
  });

  it('audit 15: warns when history has no matching event instead of inventing a request', async () => {
    const logs: string[] = [];
    await poll(() => search([pr(1, false)]));
    await poll(({ query }) => query === REVIEW_SEARCH ? search([]) : history(1, false, null), (message) => logs.push(message));
    expect(readReview('review:acme/web#1')).toBeUndefined();
    expect(logs).toContainEqual(expect.stringContaining('current review request has no matching request event'));
  });
});
