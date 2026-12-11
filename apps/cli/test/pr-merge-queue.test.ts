import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ensureLayout, listNotices, prMergeStatus, readPr, upsertPr, type PrEvidence, type PrRecord } from '@lobstah/core';
import { enqueuePullRequest, mergeQueueFailure, readMergeQueue } from '../src/pr-merge-queue.js';
import { cancelPrMerge, mergeRequestedPrs, mergeRequestedStacks, requestPrMerge, requestStackMerge, type GithubApi } from '../src/pr-merge.js';
import { deriveGlassPrs } from '../src/glass-prs.js';
import { buildTendReport, renderTend } from '../src/tend.js';
import { githubLiveHeads } from '../src/pr-merge-heads.js';
import { githubAgreesWithRecords } from './live-heads.js';
import { removeTempDir } from '../../../test/temp-dir.js';

let home: string;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'lobstah-merge-queue-'));
  process.env.LOBSTAH_HOME = home;
  ensureLayout();
});
afterEach(() => {
  delete process.env.LOBSTAH_HOME;
  removeTempDir(home);
});

const key = (number: number) => `pr:acme/web#${number}`;
const queue = (entry: NonNullable<PrRecord['mergeQueue']>['entry'] = null) => ({ enabled: true, pullRequestId: 'PR_1', entry });
function record(number = 1, overrides: Partial<PrEvidence> = {}): PrRecord {
  return upsertPr({ number, url: `https://github.com/acme/web/pull/${number}`, state: 'OPEN', draft: false,
    headSha: `head-${number}`, headRefName: `branch-${number}`, baseRefName: 'main', mergeStateStatus: 'BLOCKED',
    reviewDecision: '', checks: { total: 2, passed: 2, failed: 0, pending: 0 }, observedAt: new Date().toISOString(),
    mergeQueue: queue(), ...overrides }).after;
}
const run = (api: GithubApi) => mergeRequestedPrs(() => {}, { api, heads: githubAgreesWithRecords() });
const accepted: GithubApi = () => ({ ok: true, json: { data: { enqueuePullRequest: { mergeQueueEntry: { id: 'ENTRY_1' } } } } });

describe('GitHub merge queue API', () => {
  it.each([true, false])('detects a base branch with merge queue enabled=%s', (enabled) => {
    const pr = record();
    expect(readMergeQueue(pr, () => ({ ok: true, json: { data: { repository: { pullRequest: {
      id: 'PR_1', isMergeQueueEnabled: enabled, mergeQueueEntry: null,
    } } } } }))).toEqual({ ok: true, queue: { ...queue(), enabled } });
  });

  it('reads queue requirements and the entry with the current head, and rejects partial GraphQL errors', () => {
    const repository = { defaultBranchRef: { name: 'main' }, pr1: { id: 'PR_1', number: 1, state: 'OPEN', isDraft: false,
      headRefOid: 'head-1', baseRefName: 'main', headRefName: 'branch-1', mergeStateStatus: 'BLOCKED',
      isMergeQueueEnabled: true, mergeQueueEntry: { id: 'entry', state: 'AWAITING_CHECKS' },
      commits: { nodes: [{ commit: { oid: 'head-1', statusCheckRollup: { contexts: { nodes: [], pageInfo: { hasNextPage: false } } } } }] },
    } };
    const result = githubLiveHeads(() => ({ ok: true, json: { data: { repository } } }))('acme/web', [1]);
    expect(result && !('error' in result) && result.heads.get(1)?.mergeQueue).toEqual(queue({ id: 'entry', state: 'AWAITING_CHECKS' }));
    expect(githubLiveHeads(() => ({ ok: true, json: { data: { repository }, errors: [{ message: 'Queue unreadable' }] } }))('acme/web', [1]))
      .toEqual({ error: 'Queue unreadable' });
  });

  it('refuses an unreadable requirement instead of assuming there is no queue', () => {
    expect(readMergeQueue(record(), () => ({ ok: false, why: 'HTTP 403' }))).toEqual({ ok: false, why: 'HTTP 403' });
    expect(readMergeQueue(record(), () => ({ ok: true, json: { errors: [{ message: 'Denied' }], data: {} } })).ok).toBe(false);
  });

  it('enqueues the expected head and requires a confirmed entry', () => {
    const calls: unknown[] = [];
    expect(enqueuePullRequest(record(), queue(), (method, route, body) => {
      calls.push({ method, route, body });
      return accepted(method, route, body);
    })).toEqual({ ok: true, entryId: 'ENTRY_1' });
    expect(calls).toMatchObject([{ method: 'POST', route: 'graphql', body: {
      variables: { input: { pullRequestId: 'PR_1', expectedHeadOid: 'head-1' } },
    } }]);
    expect(enqueuePullRequest(record(), queue(), () => ({ ok: true, json: { errors: [{ message: 'Head changed' }] } })))
      .toEqual({ ok: false, why: 'Head changed' });
  });

  it('adopts an existing queue entry without enqueueing it again', () => {
    expect(enqueuePullRequest(record(), queue({ id: 'existing', state: 'QUEUED' }), () => { throw new Error('already queued'); }))
      .toEqual({ ok: true, entryId: 'existing' });
  });

  it('distinguishes a pending entry, a failed entry, and a removal', () => {
    expect(mergeQueueFailure(queue({ id: 'entry', state: 'AWAITING_CHECKS' }), 'entry')).toBeUndefined();
    expect(mergeQueueFailure(queue({ id: 'entry', state: 'UNMERGEABLE' }), 'entry')).toContain('checks failed');
    expect(mergeQueueFailure(queue(), 'entry')).toContain('without merging');
  });
});

describe('merge queue lifecycle', () => {
  it('enqueues a queue-protected PR, shows it in glass and tend, and waits without merging directly', () => {
    record();
    requestPrMerge(key(1), 'chat', { authorized: true });
    let calls = 0;
    run((method, route, body) => { calls++; return accepted(method, route, body); });
    expect(calls).toBe(1);
    expect(readPr(key(1))).toMatchObject({ state: 'OPEN', mergeRequest: { queue: { entryId: 'ENTRY_1', headSha: 'head-1' } } });
    record(1, { mergeQueue: queue({ id: 'ENTRY_1', state: 'AWAITING_CHECKS' }) });
    run(() => { throw new Error('already enqueued'); });
    const pr = readPr(key(1))!;
    expect(prMergeStatus(pr)).toBe('In merge queue');
    expect(deriveGlassPrs([], [], [pr]).prs[0]?.mergeRequest?.summary).toBe('In merge queue');
    expect(renderTend(buildTendReport())).toContain('In merge queue');
    expect(() => cancelPrMerge(key(1))).toThrow('Remove it on GitHub');
    expect(listNotices().some((notice) => notice.kind === 'pr-merged')).toBe(false);
  });

  it.each([null, { id: 'ENTRY_1', state: 'UNMERGEABLE' as const }])('stops after a dequeue or queue failure and requires a new request', (entry) => {
    record();
    requestPrMerge(key(1), 'chat', { authorized: true });
    run(accepted);
    record(1, { mergeQueue: queue(entry) });
    run(() => { throw new Error('queue must be observed'); });
    run(() => { throw new Error('must not retry automatically'); });
    expect(readPr(key(1))).toMatchObject({ state: 'OPEN', mergeRequest: { status: 'failed', queueStopped: true } });
    expect(prMergeStatus(readPr(key(1))!)).toContain('Merge queue stopped');
    expect(listNotices().filter((notice) => notice.kind === 'stack-stopped')).toHaveLength(1);
    expect(listNotices().some((notice) => notice.kind === 'pr-merged')).toBe(false);
    requestPrMerge(key(1), 'chat', { authorized: true });
    expect(readPr(key(1))?.mergeRequest?.queueStopped).toBeUndefined();
  });

  it('waits through an unavailable fresh observation', () => {
    record();
    requestPrMerge(key(1), 'chat', { authorized: true });
    run(accepted);
    mergeRequestedPrs(() => {}, { heads: () => undefined, api: () => { throw new Error('no fresh observation'); } });
    expect(readPr(key(1))?.mergeRequest?.queue?.entryId).toBe('ENTRY_1');
  });

  it('posts one pr-merged notice only after GitHub confirms the queue merge', () => {
    record();
    requestPrMerge(key(1), 'chat', { authorized: true });
    run(accepted);
    record(1, { state: 'MERGED', mergedAt: '2026-12-11T10:00:00Z', mergeQueue: queue() });
    run(() => { throw new Error('already merged'); });
    run(() => { throw new Error('already merged'); });
    expect(readPr(key(1))?.mergeRequest).toMatchObject({ status: 'merged', mergedAt: '2026-12-11T10:00:00Z' });
    expect(readPr(key(1))?.mergeRequest?.queue).toBeUndefined();
    expect(listNotices().filter((notice) => notice.kind === 'pr-merged')).toMatchObject([{ text: expect.stringContaining('via the merge queue') }]);
  });

  it('keeps the existing immediate merge behavior when the branch has no queue', () => {
    record(1, { mergeStateStatus: 'CLEAN', mergeQueue: { ...queue(), enabled: false } });
    requestPrMerge(key(1), 'chat', { authorized: true, method: 'rebase' });
    const calls: unknown[] = [];
    run((method, route, body) => { calls.push([method, route, body]); return { ok: true, json: { merged: true, sha: 'merged-head' } }; });
    expect(calls).toEqual([['PUT', 'repos/acme/web/pulls/1/merge', { sha: 'head-1', merge_method: 'rebase' }]]);
    expect(readPr(key(1))?.state).toBe('MERGED');
  });

  it('waits for a queue merge, retargets the next PR, and enqueues it only after a fresh green observation', () => {
    record(1, { author: 'chris' });
    record(2, { author: 'chris', baseRefName: 'branch-1', mergeStateStatus: 'CLEAN', mergeQueue: { ...queue(), enabled: false } });
    requestPrMerge(key(2), 'chat', { authorized: true });
    const enqueued: string[] = [];
    const api: GithubApi = (method, route, body) => {
      if (route === 'graphql') {
        const input = (body as { variables: { input: { expectedHeadOid: string } } }).variables.input;
        enqueued.push(input.expectedHeadOid);
        return { ok: true, json: { data: { enqueuePullRequest: { mergeQueueEntry: { id: `ENTRY_${enqueued.length}` } } } } };
      }
      if (method === 'PATCH') return { ok: true, json: {} };
      if (route.includes('/compare/')) return { ok: true, json: { status: 'ahead' } };
      throw new Error(`Unexpected ${method} ${route}`);
    };
    run(api);
    record(1, { mergeQueue: queue({ id: 'ENTRY_1', state: 'AWAITING_CHECKS' }) });
    run(api);
    expect(enqueued).toEqual(['head-1']);
    record(1, { state: 'MERGED', mergedAt: '2026-12-11T10:00:00Z' });
    run(api);
    expect(readPr(key(2))?.baseRefName).toBe('main');
    expect(enqueued).toEqual(['head-1']);
    record(2, { mergeQueue: { ...queue(), pullRequestId: 'PR_2' } });
    run(api);
    run(api);
    expect(enqueued).toEqual(['head-1', 'head-2']);
    record(2, { state: 'MERGED', mergedAt: '2026-12-11T10:01:00Z' });
    run(api);
    expect(readPr(key(2))?.mergeRequest?.status).toBe('merged');
    expect(listNotices().filter((notice) => notice.kind === 'pr-merged')).toHaveLength(2);
  });

  it('converts a glass stack request to bottom-up queue merges and stops on removal', () => {
    record(1, { author: 'chris' });
    record(2, { author: 'chris', baseRefName: 'branch-1', mergeStateStatus: 'CLEAN', mergeQueue: { ...queue(), enabled: false } });
    requestStackMerge(key(1), 'glass', { viewer: () => 'chris' });
    mergeRequestedStacks(() => {}, { api: () => { throw new Error('do not merge the native stack'); } });
    expect(readPr(key(1))?.stackMergeRequest).toBeUndefined();
    expect(readPr(key(2))?.mergeRequest?.stack).toMatchObject({ defaultBranch: 'main', numbers: [1, 2] });
    run(accepted);
    expect(readPr(key(2))?.mergeRequest?.stack?.merging).toMatchObject({ number: 1, queueEntryId: 'ENTRY_1' });
    run(() => { throw new Error('do not reenqueue a removed member'); });
    expect(readPr(key(2))?.mergeRequest?.stack?.stopped?.number).toBe(1);
    expect(listNotices().some((notice) => notice.kind === 'pr-merged')).toBe(false);
  });
});
