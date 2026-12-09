import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { appendStatus, claimNext, ensureLayout, latestRound, loadConfig, observeReviewRequest, queuedDescriptor, readReview, reviewCanPublish, reviewRoundDir, writeReview } from '@lobstah/core';
import { draftReviews, reopenUnaddressedThreads } from '../src/loops/reviews.js';
import type { GhGraphql } from '../src/loops/reviews.js';
import { postReview } from '../src/reviews-post.js';
import type { FetchLike } from '../src/reviews-post.js';
import { removeTempDir } from '../../../test/temp-dir.js';

let home: string;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'lobstah-recheck-threads-'));
  process.env.LOBSTAH_HOME = home;
  ensureLayout();
  fs.writeFileSync(path.join(home, 'config.toml'), ['[reviews]', 'enabled = true', 'requestedAfter = "1970-01-01T00:00:00Z"', 'identity = "chris"',
    'mode = "auto-draft"', 'work = "headless"', 'autoPostComment = "ask"', '[repos.web]', 'path = "/w"'].join('\n'));
});
afterEach(() => {
  removeTempDir(home);
  delete process.env.LOBSTAH_HOME;
});

const NOW = Date.parse('2026-11-18T12:00:00Z');
const KEY = 'review:acme/web#7';
const round = () => latestRound(readReview(KEY)!)!;
const url = (id: string) => `https://github.com/acme/web/pull/7#${id}`;

interface LiveThread { opener: string; resolvedBy: string | null }
const LIVE: Record<string, LiveThread> = {
  T_fixed: { opener: 'chris', resolvedBy: 'dana' },
  T_unfixed: { opener: 'chris', resolvedBy: 'dana' },
  T_self: { opener: 'chris', resolvedBy: 'chris' },
  T_other: { opener: 'sam', resolvedBy: 'dana' },
  T_open: { opener: 'chris', resolvedBy: null },
};

type Call = { kind: 'list' | 'check' | 'unresolve' | 'resolve'; id?: string };

function github(calls: Call[], live: Record<string, LiveThread> = LIVE): GhGraphql {
  const ok = (data: unknown) => ({ status: 0, stdout: JSON.stringify({ data }) });
  return (request) => {
    if (request.query.includes('unresolveReviewThread')) {
      calls.push({ kind: 'unresolve', id: String(request.variables.id) });
      live[String(request.variables.id)]!.resolvedBy = null;
      return ok({ unresolveReviewThread: { thread: { isResolved: false } } });
    }
    if (request.query.includes('resolveReviewThread')) {
      calls.push({ kind: 'resolve', id: String(request.variables.id) });
      return ok({ resolveReviewThread: { thread: { isResolved: true } } });
    }
    if (request.variables.id) {
      const id = String(request.variables.id);
      calls.push({ kind: 'check', id });
      const thread = live[id]!;
      return ok({ node: { isResolved: thread.resolvedBy !== null, resolvedBy: thread.resolvedBy ? { login: thread.resolvedBy } : null,
        pullRequest: { number: 7, repository: { nameWithOwner: 'acme/web' } }, comments: { nodes: [{ author: { login: thread.opener } }] } } });
    }
    calls.push({ kind: 'list' });
    const nodes = Object.entries(live).map(([id, thread]) => ({
      id, path: 'src/a.ts', line: 4, isOutdated: false, isResolved: thread.resolvedBy !== null,
      resolvedBy: thread.resolvedBy ? { login: thread.resolvedBy } : null,
      comments: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [
        { author: { login: thread.opener }, body: `Possible race in ${id}`, url: url(id) },
        { author: { login: 'dana' }, body: 'Fixed.', url: `${url(id)}-reply` },
      ] },
    }));
    return ok({ repository: { pullRequest: { reviewThreads: { pageInfo: { hasNextPage: false, endCursor: null }, nodes } } } });
  };
}

function requestReview(headSha: string, id: string, at: number): void {
  observeReviewRequest({
    pr: { owner: 'acme', repo: 'web', number: 7, url: 'https://github.com/acme/web/pull/7', title: 't', author: 'dana', headSha, diffId: headSha, repoKey: 'web' },
    round: { id, requestedAt: new Date(at).toISOString(), requestedBy: 'dana' },
  }, at);
  const item = readReview(KEY)!;
  latestRound(item)!.previousReviews ??= [{ headSha: 'aaa', body: 'Earlier review.', comments: [], blocking: [] }];
  writeReview(item);
}

function finishDraft(threads: unknown[], at: number): void {
  const r = round();
  claimNext('chore');
  const dir = reviewRoundDir(KEY, r.id)!;
  fs.writeFileSync(path.join(dir, 'review.md'), 'One more thing.');
  fs.writeFileSync(path.join(dir, 'comments.json'), JSON.stringify([{ path: 'src/b.ts', line: 2, body: 'Name this.' }]));
  fs.writeFileSync(path.join(dir, 'verdict.json'), JSON.stringify({ verdict: 'comment', blocking: [], threads }));
  appendStatus(r.dispatch!, 'chore', 'done', 'drafted', new Date(at).toISOString());
}

const VERDICTS = [
  { id: 'T_fixed', status: 'addressed', reason: 'The lock is held now.', reply: 'Thanks!' },
  { id: 'T_unfixed', status: 'not', reason: 'Only one caller takes the lock.', reply: 'b.ts still calls retry without the lock.' },
];

function publishByHand(posted: string[]): Promise<unknown> {
  const fetch: FetchLike = async (target, init) => {
    if (init.method === 'POST') { posted.push(JSON.parse(init.body!).body); return Response.json({ id: 99 }); }
    if (target.endsWith('/reviews?per_page=100')) return Response.json([]);
    return Response.json({ head: { sha: 'bbb' }, state: 'open' });
  };
  return postReview(KEY, { by: 'glass', token: () => 'token', fetch, now: NOW + 700_000 });
}

describe('rechecking threads someone else resolved', () => {
  it('gives the agent only the reviewer’s threads that someone else resolved, with replies, resolver and link', () => {
    requestReview('bbb', 'RRE_2', NOW);
    const calls: Call[] = [];
    draftReviews('chris', () => {}, NOW, undefined, { token: () => 'token', run: github(calls, structuredClone(LIVE)) });
    expect(round().resolvedThreads!.map(thread => thread.id)).toEqual(['T_fixed', 'T_unfixed']);
    expect(round().openThreads!.map(thread => thread.id)).toEqual(['T_open']);
    const brief = queuedDescriptor(round().dispatch!, 'chore')!.brief;
    const recheck = brief.split('\n').find(line => line.startsWith('Threads chris opened that someone else resolved'))!;
    expect(recheck).toContain('"resolvedBy":"dana"');
    expect(recheck).toContain(url('T_unfixed'));
    expect(recheck).toContain('Fixed.');
    expect(recheck).not.toContain('T_self');
    expect(recheck).not.toContain('T_other');
  });

  it('leaves a fixed thread resolved with no reply, and reopens an unfixed one with a reply once the review is published', async () => {
    requestReview('bbb', 'RRE_2', NOW);
    const live = structuredClone(LIVE);
    const calls: Call[] = [];
    draftReviews('chris', () => {}, NOW, undefined, { token: () => 'token', run: github(calls, live) });
    finishDraft(VERDICTS, NOW + 600_000);
    draftReviews('chris', () => {}, NOW + 600_000, undefined, { token: () => 'token', run: github(calls, live) });
    expect(round().state).toBe('drafted');
    expect(round().confirmedThreads).toEqual([{ id: 'T_fixed', headSha: 'bbb', at: '2026-11-18T12:10:00.000Z' }]);

    const posted: string[] = [];
    expect(await publishByHand(posted)).toMatchObject({ posted: true });
    expect(posted[0]).toContain(`(${url('T_unfixed')}): b.ts still calls retry without the lock.`);
    expect(posted[0]).not.toContain(url('T_fixed'));
    expect(posted[0]).not.toContain('Thanks!');

    calls.length = 0;
    const log: string[] = [];
    reopenUnaddressedThreads('chris', { token: () => 'token', run: github(calls, live) }, NOW + 800_000, line => log.push(line));
    expect(calls).toEqual([{ kind: 'check', id: 'T_unfixed' }, { kind: 'unresolve', id: 'T_unfixed' }]);
    expect(round().threadReopenings).toEqual([{ id: 'T_unfixed', path: 'src/a.ts', line: 4, url: url('T_unfixed'), reason: 'Only one caller takes the lock.', at: '2026-11-18T12:13:20.000Z' }]);
    expect(log).toEqual([`${KEY}: reopened ${url('T_unfixed')}: Only one caller takes the lock.`]);

    calls.length = 0;
    reopenUnaddressedThreads('chris', { token: () => 'token', run: github(calls, live) }, NOW + 900_000, () => {});
    expect(calls).toEqual([]);
  });

  it('never touches a thread the reviewer resolved itself or one someone else started, even if the draft names them', async () => {
    requestReview('bbb', 'RRE_2', NOW);
    const live = structuredClone(LIVE);
    const calls: Call[] = [];
    draftReviews('chris', () => {}, NOW, undefined, { token: () => 'token', run: github(calls, live) });
    finishDraft([
      { id: 'T_self', status: 'not', reason: 'Still racy.', reply: 'Still racy.' },
      { id: 'T_other', status: 'not', reason: 'Still racy.', reply: 'Still racy.' },
      { id: 'T_unfixed', status: 'not', reason: 'Only one caller takes the lock.', reply: 'b.ts still races.' },
    ], NOW + 600_000);
    draftReviews('chris', () => {}, NOW + 600_000, undefined, { token: () => 'token', run: github(calls, live) });
    const posted: string[] = [];
    await publishByHand(posted);
    expect(posted[0]).not.toContain(url('T_self'));
    expect(posted[0]).not.toContain(url('T_other'));

    calls.length = 0;
    reopenUnaddressedThreads('chris', { token: () => 'token', run: github(calls, live) }, NOW + 800_000, () => {});
    expect(calls.filter(call => call.kind === 'unresolve')).toEqual([{ kind: 'unresolve', id: 'T_unfixed' }]);
    expect(calls.some(call => call.id === 'T_self' || call.id === 'T_other')).toBe(false);
    expect(live.T_self!.resolvedBy).toBe('chris');
    expect(live.T_other!.resolvedBy).toBe('dana');
  });

  it('with ask posting, the reopen waits until a person publishes the draft', async () => {
    requestReview('bbb', 'RRE_2', NOW);
    const live = structuredClone(LIVE);
    const calls: Call[] = [];
    draftReviews('chris', () => {}, NOW, undefined, { token: () => 'token', run: github(calls, live) });
    finishDraft(VERDICTS, NOW + 600_000);
    draftReviews('chris', () => {}, NOW + 600_000, undefined, { token: () => 'token', run: github(calls, live) });
    expect(reviewCanPublish(loadConfig().reviews, 'web', round(), 'comment')).toBe(false);

    calls.length = 0;
    reopenUnaddressedThreads('chris', { token: () => 'token', run: github(calls, live) }, NOW + 650_000, () => {});
    expect(calls).toEqual([]);
    expect(round().threadReopenings).toBeUndefined();
    expect(live.T_unfixed!.resolvedBy).toBe('dana');

    await publishByHand([]);
    reopenUnaddressedThreads('chris', { token: () => 'token', run: github(calls, live) }, NOW + 800_000, () => {});
    expect(calls.filter(call => call.kind === 'unresolve')).toEqual([{ kind: 'unresolve', id: 'T_unfixed' }]);
    expect(live.T_unfixed!.resolvedBy).toBeNull();
  });

  it('does not recheck a confirmed thread on the same head, and rechecks it once the head moves', () => {
    requestReview('bbb', 'RRE_2', NOW);
    const live = structuredClone(LIVE);
    const calls: Call[] = [];
    draftReviews('chris', () => {}, NOW, undefined, { token: () => 'token', run: github(calls, live) });
    finishDraft(VERDICTS, NOW + 600_000);
    draftReviews('chris', () => {}, NOW + 600_000, undefined, { token: () => 'token', run: github(calls, live) });
    const item = readReview(KEY)!;
    latestRound(item)!.state = 'dismissed';
    writeReview(item);

    requestReview('bbb', 'RRE_3', NOW + 700_000);
    draftReviews('chris', () => {}, NOW + 700_000, undefined, { token: () => 'token', run: github(calls, live) });
    expect(round().id).toBe('RRE_3');
    expect(round().resolvedThreads!.map(thread => thread.id)).toEqual(['T_unfixed']);

    const moved = readReview(KEY)!;
    latestRound(moved)!.state = 'dismissed';
    writeReview(moved);
    requestReview('ccc', 'RRE_4', NOW + 800_000);
    draftReviews('chris', () => {}, NOW + 900_000, undefined, { token: () => 'token', run: github(calls, live) });
    expect(round().id).toBe('RRE_4');
    expect(round().state).toBe('drafting');
    expect(round().resolvedThreads!.map(thread => thread.id)).toEqual(['T_fixed', 'T_unfixed']);
  });
});
