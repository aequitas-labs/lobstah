import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  derivePrEvents,
  ghPrView,
  isConflicting,
  isMergeable,
  parsePrRef,
  parseUnresolvedThreads,
  PR_VIEW_FIELDS,
  PR_VIEW_FIELDS_NO_CHECKS,
  prBadge,
  prEvidence,
  prReview,
  prStandingKinds,
  isFailingConclusion,
} from '../src/pr.js';
import type { GhPrView, GhRollupItem, PrEvidence } from '../src/pr.js';
import { removeTempDir } from '../../../test/temp-dir.js';

const ref = parsePrRef('pr:acme/web#26')!;
const SHA = 'b44dd399fd98058cc8f124054b0b49aae3655c82';

const run = (name: string, conclusion: string | null, status = 'COMPLETED') => ({
  __typename: 'CheckRun',
  name,
  status,
  conclusion,
  detailsUrl: `https://ci/${name}`,
});
const open: GhPrView = {
  state: 'OPEN',
  isDraft: false,
  headRefOid: SHA,
  mergeStateStatus: 'BLOCKED',
  reviewDecision: '',
  statusCheckRollup: [run('test (ubuntu)', 'SUCCESS'), run('test (windows)', null, 'IN_PROGRESS')],
};
const failedAndReviewed: GhPrView = {
  ...open,
  reviewDecision: 'CHANGES_REQUESTED',
  statusCheckRollup: [run('test (ubuntu)', 'SUCCESS'), run('test (windows)', 'FAILURE')],
};
const merged: GhPrView = { ...failedAndReviewed, state: 'MERGED', mergeStateStatus: 'UNKNOWN', mergedAt: '2026-09-23T03:00:00Z' };

describe('parsePrRef', () => {
  it('normalizes a key, a bare ref, and a PR URL to the same watch key', () => {
    for (const s of ['pr:acme/web#26', 'acme/web#26', 'https://github.com/acme/web/pull/26', 'https://github.com/acme/web/pull/26/files']) {
      expect(parsePrRef(s)?.key).toBe('pr:acme/web#26');
    }
    expect(parsePrRef('https://gitlab.com/acme/web/-/merge_requests/3')).toBeUndefined();
  });
});

describe('PR stack branch evidence', () => {
  it('reads both branch names in the existing view call and stamps them', () => {
    expect(PR_VIEW_FIELDS.split(',')).toEqual(expect.arrayContaining(['baseRefName', 'headRefName']));
    const pr = prEvidence(ref, { ...open, baseRefName: 'main', headRefName: 'glass' }, '2026-09-23T13:00:00Z');
    expect(pr).toMatchObject({ baseRefName: 'main', headRefName: 'glass' });
  });

  it('reads the title in the same view call and stamps it; no title stamps none', () => {
    expect(PR_VIEW_FIELDS.split(',')).toContain('title');
    expect(PR_VIEW_FIELDS_NO_CHECKS.split(',')).toContain('title');
    expect(prEvidence(ref, { ...open, title: 'Question hold' }, '2026-09-23T13:00:00Z').title).toBe('Question hold');
    expect(prEvidence(ref, open, '2026-09-23T13:00:00Z')).not.toHaveProperty('title');
  });

  it('keeps forge update and merge times from that same view call', () => {
    expect(PR_VIEW_FIELDS.split(',')).toContain('createdAt');
    expect(PR_VIEW_FIELDS.split(',')).toContain('updatedAt');
    const pr = prEvidence(ref, { ...merged, createdAt: '2026-09-22T12:00:00Z', updatedAt: '2026-09-23T04:00:00Z' }, '2026-09-23T05:00:00Z');
    expect(pr).toMatchObject({ openedAt: '2026-09-22T12:00:00Z', updatedAt: '2026-09-23T04:00:00Z', mergedAt: '2026-09-23T03:00:00Z' });
  });
});

describe('derivePrEvents', () => {
  it('names the PR by its title in a watch event, and by its key without one', () => {
    const before = derivePrEvents(ref, open, '0').cursor;
    const untitled = derivePrEvents(ref, { ...merged, title: undefined }, before);
    expect(untitled.events[0]?.summary).toMatch(/^pr:acme\/web#26 merged at /);
    const titled = derivePrEvents(ref, { ...merged, title: 'Put job photos first' }, before);
    expect(titled.events[0]?.summary).toMatch(/^pr:acme\/web#26 Put job photos first: merged at /);
  });
  it('first observation of an open PR is the baseline: no check events; merge state and draft are baseline too', () => {
    const r = derivePrEvents(ref, open, '0');
    expect(r.events).toEqual([]);
    expect(r.done).toBe(false);
  });

  it('first observation of an open PR with a failed check forks nothing; a later new failure on the same head is news once', () => {
    const withFailure: GhPrView = { ...open, statusCheckRollup: [run('lint', 'FAILURE'), run('test (ubuntu)', 'SUCCESS'), run('test (windows)', null, 'IN_PROGRESS')] };
    const first = derivePrEvents(ref, withFailure, '0');
    expect(first.events.filter((e) => e.kind === 'check-completed')).toEqual([]);
    const later: GhPrView = { ...withFailure, statusCheckRollup: [run('lint', 'FAILURE'), run('test (ubuntu)', 'SUCCESS'), run('test (windows)', 'FAILURE')] };
    const second = derivePrEvents(ref, later, first.cursor);
    expect(second.events.map((e) => [e.kind, e.name, e.notice])).toEqual([['check-completed', 'test (windows)', false]]);
    expect(derivePrEvents(ref, later, second.cursor).events).toEqual([]);
  });

  it.each([
    ['MERGED', merged],
    ['CLOSED', { ...failedAndReviewed, state: 'CLOSED', closedAt: '2026-09-23T03:00:00Z' } as GhPrView],
  ])('first observation of a %s PR with failed checks emits nothing and retires', (_state, view) => {
    const r = derivePrEvents(ref, view, '0');
    expect(r.events).toEqual([]);
    expect(r.done).toBe(true);
  });

  it('a terminal PR never emits check or review events, even after a baseline', () => {
    const c = derivePrEvents(ref, open, '0').cursor;
    const m = derivePrEvents(ref, { ...merged, headRefOid: 'c0ffee0000' }, c);
    expect(m.events.map((e) => e.kind)).toEqual(['merged']);
  });

  it('a check flipping to FAILURE and a review decision each emit one event, carrying the head sha', () => {
    const first = derivePrEvents(ref, open, '0');
    const second = derivePrEvents(ref, failedAndReviewed, first.cursor);
    expect(second.events.map((e) => e.kind)).toEqual(['check-completed', 'review-decision']);
    const [check, review] = second.events;
    expect(check).toMatchObject({ name: 'test (windows)', conclusion: 'FAILURE', detailsUrl: 'https://ci/test (windows)', headSha: SHA, notice: false });
    expect(review).toMatchObject({ value: 'CHANGES_REQUESTED', headSha: SHA });
    expect(second.cursor).not.toBe(first.cursor);
  });

  it('an unchanged PR emits nothing and returns the same cursor', () => {
    const first = derivePrEvents(ref, failedAndReviewed, '0');
    const again = derivePrEvents(ref, failedAndReviewed, first.cursor);
    expect(again.events).toEqual([]);
    expect(again.cursor).toBe(first.cursor);
  });

  it('replaying the same cursor yields the same seqs (dedupe-safe)', () => {
    const c = derivePrEvents(ref, open, '0').cursor;
    const a = derivePrEvents(ref, failedAndReviewed, c).events.map((e) => e.seq);
    const b = derivePrEvents(ref, failedAndReviewed, c).events.map((e) => e.seq);
    expect(a).toEqual(b);
  });

  it('merged emits one merged event and retires the watch; a re-run stays done and quiet', () => {
    const c = derivePrEvents(ref, failedAndReviewed, '0').cursor;
    const m = derivePrEvents(ref, merged, c);
    expect(m.events.map((e) => e.kind)).toEqual(['merged']);
    expect(m.done).toBe(true);
    const again = derivePrEvents(ref, merged, m.cursor);
    expect(again).toMatchObject({ events: [], done: true, cursor: m.cursor });
  });

  it('draft and merge-state flips are notices; a new head re-reports the same failing check', () => {
    const c = derivePrEvents(ref, failedAndReviewed, '0').cursor;
    const flipped = derivePrEvents(ref, { ...failedAndReviewed, isDraft: true, mergeStateStatus: 'DIRTY' }, c);
    expect(flipped.events.map((e) => [e.kind, e.notice])).toEqual([
      ['merge-state', true],
      ['draft', true],
    ]);
    const pushed = derivePrEvents(ref, { ...failedAndReviewed, headRefOid: 'c0ffee0000' }, c);
    expect(pushed.events.filter((e) => e.kind === 'check-completed').map((e) => e.name)).toEqual(['test (ubuntu)', 'test (windows)']);
  });

  it('a closed-without-merge PR emits closed and retires', () => {
    const c = derivePrEvents(ref, open, '0').cursor;
    const r = derivePrEvents(ref, { ...open, state: 'CLOSED', closedAt: '2026-09-23T03:00:00Z' }, c);
    expect(r.events.map((e) => e.kind)).toEqual(['closed']);
    expect(r.done).toBe(true);
  });
});

describe('latest check run', () => {
  const timed = (name: string, conclusion: string, time: number): GhRollupItem => ({
    ...run(name, conclusion),
    completedAt: `2026-09-28T00:${String(time).padStart(2, '0')}:00Z`,
    startedAt: `2026-09-28T00:${String(time - 1).padStart(2, '0')}:00Z`,
  });

  it('counts only the latest Approval Gate run, even when rollup order is mixed', () => {
    const rollup = [
      timed('Approval Gate', 'CANCELLED', 3),
      ...['build', 'lint', 'test', 'typecheck', 'security'].map((n) => timed(n, 'SUCCESS', 4)),
      timed('Approval Gate', 'SUCCESS', 4),
      timed('Approval Gate', 'FAILURE', 1),
      timed('Approval Gate', 'CANCELLED', 2),
    ];
    const view = { ...open, mergeStateStatus: 'CLEAN', statusCheckRollup: rollup };
    const evidence = prEvidence(ref, view, '2026-09-28T01:00:00Z');
    expect(evidence.checks).toEqual({ total: 6, passed: 6, failed: 0, pending: 0 });
    expect(prStandingKinds(evidence)).toContain('pr:ready');
    const prior = derivePrEvents(ref, { ...view, statusCheckRollup: [timed('Approval Gate', 'FAILURE', 1)] }, '0');
    expect(derivePrEvents(ref, view, prior.cursor).events.filter((e) => e.kind === 'check-completed' && e.name === 'Approval Gate'))
      .toMatchObject([{ conclusion: 'SUCCESS' }]);
  });

  it('uses startedAt before completedAt and groups runs by check name', () => {
    const checks = [
      { ...timed('ci', 'SUCCESS', 3), app: { slug: 'actions' }, workflowName: 'new workflow' },
      { ...timed('ci', 'FAILURE', 4), app: { slug: 'other' }, workflowName: 'old workflow', startedAt: '2026-09-28T00:00:00Z' },
    ];
    const evidence = prEvidence(ref, { ...open, mergeStateStatus: 'CLEAN', statusCheckRollup: checks }, '2026-09-28T01:00:00Z');
    expect(evidence.checks).toEqual({ total: 1, passed: 1, failed: 0, pending: 0 });
    expect(prStandingKinds(evidence)).toContain('pr:ready');
  });

  it.each([
    ['a newer failure supersedes success', [timed('ci', 'SUCCESS', 1), timed('ci', 'FAILURE', 2)], { total: 1, passed: 0, failed: 1, pending: 0 }],
    ['different names retain their outcomes', [timed('ci', 'SUCCESS', 2), timed('lint', 'FAILURE', 1)], { total: 2, passed: 1, failed: 1, pending: 0 }],
    ['completion time breaks start time ties', [timed('ci', 'SUCCESS', 2), { ...timed('ci', 'FAILURE', 1), startedAt: '2026-09-28T00:01:00Z' }], { total: 1, passed: 1, failed: 0, pending: 0 }],
  ])('%s', (_name, checks, expected) => {
    const evidence = prEvidence(ref, { ...open, statusCheckRollup: checks }, '2026-09-28T01:00:00Z');
    expect(evidence.checks).toEqual(expected);
  });

  it('uses the latest commit status per context regardless of rollup order', () => {
    const checks: GhRollupItem[] = [
      { __typename: 'StatusContext', context: 'legacy', state: 'SUCCESS', createdAt: '2026-09-28T00:02:00Z' },
      { __typename: 'StatusContext', context: 'legacy', state: 'FAILURE', createdAt: '2026-09-28T00:01:00Z' },
      { __typename: 'StatusContext', context: 'deploy', state: 'PENDING', createdAt: '2026-09-28T00:03:00Z' },
      { __typename: 'StatusContext', context: 'deploy', state: 'SUCCESS', createdAt: '2026-09-28T00:01:00Z' },
    ];
    expect(prEvidence(ref, { ...open, statusCheckRollup: checks }, '2026-09-28T01:00:00Z').checks)
      .toEqual({ total: 2, passed: 1, failed: 0, pending: 1 });
  });

  it('treats cancelled and stale latest runs as unknown, never as failures or ready', () => {
    for (const conclusion of ['CANCELLED', 'STALE']) {
      const view = { ...open, mergeStateStatus: 'CLEAN', statusCheckRollup: [timed('ci', conclusion, 2)] };
      const evidence = prEvidence(ref, view, '2026-09-28T01:00:00Z');
      expect(evidence.checks).toEqual({ total: 1, passed: 0, failed: 0, pending: 0, unknown: 'latest run' });
      expect(prStandingKinds(evidence)).not.toContain('pr:checks');
      expect(prStandingKinds(evidence)).not.toContain('pr:ready');
      expect(isFailingConclusion(conclusion)).toBe(false);
      const cursor = derivePrEvents(ref, open, '0').cursor;
      expect(derivePrEvents(ref, view, cursor).events.filter((e) => e.kind === 'check-completed')).toEqual([]);
    }
    for (const conclusion of ['FAILURE', 'TIMED_OUT', 'ACTION_REQUIRED', 'STARTUP_FAILURE']) {
      expect(isFailingConclusion(conclusion)).toBe(true);
    }
    for (const conclusion of ['SUCCESS', 'NEUTRAL', 'SKIPPED']) expect(isFailingConclusion(conclusion)).toBe(false);
  });

  it('a newer in-progress run supersedes an older completed run', () => {
    const view = { ...open, mergeStateStatus: 'CLEAN', statusCheckRollup: [
      { ...timed('ci', 'SUCCESS', 5), startedAt: '2026-09-28T00:01:00Z' },
      { ...run('ci', null, 'IN_PROGRESS'), startedAt: '2026-09-28T00:03:00Z' },
    ] };
    const evidence = prEvidence(ref, view, '2026-09-28T01:00:00Z');
    expect(evidence.checks).toEqual({ total: 1, passed: 0, failed: 0, pending: 1 });
    expect(prStandingKinds(evidence)).not.toContain('pr:ready');
  });
});

describe('prBadge — one derivation for tend, catch, and glass', () => {
  const at = '2026-09-23T03:00:00Z';
  const ev = (v: Partial<GhPrView>): PrEvidence => prEvidence(ref, { ...open, ...v }, at);
  const green = { statusCheckRollup: [run('a', 'SUCCESS'), run('b', 'SKIPPED')] };
  it.each([
    ['merged', ev({ ...green, state: 'MERGED' }), 'merged', 'ok', 'merged'],
    ['closed', ev({ ...green, state: 'CLOSED' }), 'closed', 'bad', 'closed'],
    ['draft', ev({ ...green, isDraft: true }), 'draft', 'dim', 'draft'],
    ['failed checks', ev(failedAndReviewed), 'checks 1/2 failed', 'bad', 'open'],
    ['changes requested', ev({ ...green, reviewDecision: 'CHANGES_REQUESTED' }), 'changes requested', 'bad', 'open'],
    ['pending checks', ev({}), 'checks 1/2', 'warn', 'open'],
    ['unresolved threads', { ...ev({ ...green }), review: { unresolvedThreads: 2, changesRequested: false } }, '2 unresolved', 'warn', 'open'],
    ['changes requested by a reviewer', { ...ev({ ...green }), review: { changesRequested: true } }, 'changes requested', 'bad', 'open'],
    ['review required', ev({ ...green, reviewDecision: 'REVIEW_REQUIRED', mergeStateStatus: 'CLEAN' }), 'review', 'warn', 'open'],
    ['green', ev({ ...green, reviewDecision: 'APPROVED', mergeStateStatus: 'CLEAN' }), 'green', 'ok', 'open'],
    ['green with hooks', ev({ ...green, reviewDecision: 'APPROVED', mergeStateStatus: 'HAS_HOOKS' }), 'green', 'ok', 'open'],
    ['green, non-required checks unstable', ev({ ...green, reviewDecision: 'APPROVED', mergeStateStatus: 'UNSTABLE' }), 'green', 'ok', 'open'],
    ['blocked', ev({ ...green, reviewDecision: 'APPROVED', mergeStateStatus: 'BLOCKED' }), 'blocked', 'warn', 'open'],
    ['merge unknown', ev({ ...green, reviewDecision: 'APPROVED', mergeStateStatus: 'UNKNOWN' }), 'merge unknown', 'dim', 'open'],
  ])('%s', (_label, pr, text, tone, state) => {
    expect(prBadge(pr)).toEqual({ text, tone, state });
  });

  it.each([
    ['conflicts', ev({ ...green, reviewDecision: 'APPROVED', mergeStateStatus: 'DIRTY' }), 'conflicts', 'bad', 'conflicts'],
    ['conflicts over failed checks', ev({ ...failedAndReviewed, mergeStateStatus: 'DIRTY' }), 'conflicts', 'bad', 'conflicts'],
    ['behind', ev({ ...green, reviewDecision: 'APPROVED', mergeStateStatus: 'BEHIND' }), 'behind', 'dim', 'behind'],
  ])('merge-state badge: %s', (_label, pr, text, tone, merge) => {
    expect(prBadge(pr)).toEqual({ text, tone, state: 'open', merge });
  });

  it('isMergeable / isConflicting', () => {
    expect(['CLEAN', 'HAS_HOOKS', 'UNSTABLE'].every(isMergeable)).toBe(true);
    expect(['DIRTY', 'BEHIND', 'BLOCKED', 'UNKNOWN', '', undefined].some(isMergeable)).toBe(false);
    expect(isConflicting('DIRTY')).toBe(true);
    expect(isConflicting('BEHIND')).toBe(false);
  });

  it('counts checks, with a StatusContext judged by its state', () => {
    const pr = ev({ statusCheckRollup: [run('a', 'SUCCESS'), { __typename: 'StatusContext', context: 'ci/legacy', state: 'PENDING' }, run('c', 'TIMED_OUT')] });
    expect(pr.checks).toEqual({ total: 3, passed: 1, failed: 1, pending: 1 });
  });

  it('shows the current repair attempt instead of a conflict badge', () => {
    const evidence = ev({ mergeStateStatus: 'DIRTY' });
    expect(prBadge({ ...evidence, repair: { headSha: evidence.headSha, kind: 'conflict', attempts: 1, maxAttempts: 2, status: 'repairing' } }).text)
      .toBe('repairing: conflict (attempt 1 of 2)');
  });
});

describe('review fields (gh pr view reviews + the reviewThreads GraphQL count)', () => {
  const reviews = [
    { author: { login: 'ana' }, state: 'COMMENTED', submittedAt: '2026-09-23T10:00:00Z', body: 'nit' },
    { author: { login: 'bo' }, state: 'CHANGES_REQUESTED', submittedAt: '2026-09-23T11:00:00Z', body: 'please fix' },
    { author: { login: 'ana' }, state: 'APPROVED', submittedAt: '2026-09-23T12:00:00Z', body: '' },
  ];
  const graphql = JSON.stringify({
    data: { repository: { pullRequest: { reviewThreads: { nodes: [{ isResolved: true }, { isResolved: false }, { isResolved: true }] } } } },
  });

  it('counts one unresolved thread and stamps it with changesRequested and lastReviewAt — no bodies', () => {
    expect(parseUnresolvedThreads(graphql)).toBe(1);
    const view: GhPrView = { ...open, reviews, unresolvedThreads: parseUnresolvedThreads(graphql) };
    const pr = prEvidence(ref, view, '2026-09-23T13:00:00Z');
    expect(pr.review).toEqual({ unresolvedThreads: 1, changesRequested: true, lastReviewAt: '2026-09-23T12:00:00Z', lastApprovalAt: '2026-09-23T12:00:00Z', lastChangesRequestedAt: '2026-09-23T11:00:00Z' });
    expect(JSON.stringify(pr)).not.toContain('please fix');
  });

  it("a reviewer's later approval clears their changes request; reviewDecision alone also counts", () => {
    const later = [...reviews, { author: { login: 'bo' }, state: 'APPROVED', submittedAt: '2026-09-23T14:00:00Z' }];
    expect(prReview({ ...open, reviews: later }).changesRequested).toBe(false);
    expect(prReview({ ...open, reviews: [], reviewDecision: 'CHANGES_REQUESTED' }).changesRequested).toBe(true);
  });

  it('records the latest approval time', () => {
    const approvals = [
      ...reviews,
      { author: { login: 'cy' }, state: 'APPROVED', submittedAt: '2026-09-23T15:00:00Z' },
      { author: { login: 'bo' }, state: 'APPROVED', submittedAt: '2026-09-23T14:00:00Z' },
    ];
    expect(prReview({ ...open, reviews: approvals }).lastApprovalAt).toBe('2026-09-23T15:00:00Z');
  });

  it('a failed or odd GraphQL answer omits unresolvedThreads rather than guessing', () => {
    expect(parseUnresolvedThreads('not json')).toBeUndefined();
    expect(parseUnresolvedThreads(JSON.stringify({ errors: [{ message: 'nope' }] }))).toBeUndefined();
    expect(prReview({ ...open, reviews })).toEqual({ changesRequested: true, lastReviewAt: '2026-09-23T12:00:00Z', lastApprovalAt: '2026-09-23T12:00:00Z', lastChangesRequestedAt: '2026-09-23T11:00:00Z' });
  });

  it('gh pr view requests reviews in the same call', () => {
    expect(PR_VIEW_FIELDS.split(',')).toContain('reviews');
  });
});

describe.skipIf(process.platform === 'win32')('degraded view: the App may not read check results', () => {
  let dir: string;
  let savedPath: string | undefined;
  const APPROVED_CLEAN = {
    state: 'OPEN',
    isDraft: false,
    headRefOid: SHA,
    baseRefName: 'main',
    headRefName: 'feat',
    mergeStateStatus: 'CLEAN',
    reviewDecision: 'APPROVED',
    reviews: [],
    updatedAt: '2026-09-28T00:00:00Z',
  };
  function stubGh(mode: 'checks-forbidden' | 'all-forbidden') {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lobstah-ghstub-'));
    const gh = path.join(dir, 'gh');
    fs.writeFileSync(
      gh,
      `#!/bin/sh
case "$*" in
  *"api graphql"*) echo '{"data":{"repository":{"pullRequest":{"reviewThreads":{"nodes":[]}}}}}'; exit 0 ;;
esac
case "$*" in
  *statusCheckRollup*) echo 'GraphQL: Resource not accessible by integration (repository.pullRequest.commits.nodes.0.commit.statusCheckRollup)' >&2; exit 1 ;;
esac
${mode === 'all-forbidden' ? `echo 'GraphQL: Resource not accessible by integration (repository.pullRequest)' >&2; exit 1` : `echo '${JSON.stringify(APPROVED_CLEAN)}'`}
`,
    );
    fs.chmodSync(gh, 0o755);
    savedPath = process.env.PATH;
    process.env.PATH = `${dir}:${process.env.PATH}`;
  }
  afterEach(() => {
    process.env.PATH = savedPath;
    removeTempDir(dir);
  });

  it('retries without statusCheckRollup, records the PR state, marks checks unknown, and never reports ready', () => {
    stubGh('checks-forbidden');
    const view = ghPrView(ref);
    expect(view.state).toBe('OPEN');
    expect(view.reviewDecision).toBe('APPROVED');
    expect(view.mergeStateStatus).toBe('CLEAN');
    expect(view.statusCheckRollup).toBeUndefined();
    expect(view.checksError).toMatch(/^Resource not accessible by integration/);
    const ev = prEvidence(ref, view, '2026-09-28T00:00:00Z');
    expect(ev.checks.unknown).toBe('no permission');
    expect(ev.state).toBe('OPEN');
    expect(ev.reviewDecision).toBe('APPROVED');
    expect(ev.mergeStateStatus).toBe('CLEAN');
    expect(prStandingKinds(ev)).not.toContain('pr:ready');
    expect(prStandingKinds({ ...ev, checks: { ...ev.checks, unknown: undefined } })).toContain('pr:ready');
    expect(prBadge(ev)).toMatchObject({ text: 'checks unknown', tone: 'warn' });
  });

  it('a view forbidden even without check results throws, and says so', () => {
    stubGh('all-forbidden');
    expect(() => ghPrView(ref)).toThrow(/Resource not accessible by integration .*fails even without check results/);
  });

});

describe('PR_VIEW_FIELDS_NO_CHECKS', () => {
  it('is the full list minus statusCheckRollup', () => {
    expect(PR_VIEW_FIELDS_NO_CHECKS.split(',')).toEqual(PR_VIEW_FIELDS.split(',').filter((f) => f !== 'statusCheckRollup'));
  });
});
