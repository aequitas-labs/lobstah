import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { appendWatchEvents, ensureLayout, headCheckGate, latestCheckOutcomes, listNotices, parsePrRef, prMergeStatus, prStandingKinds, readPr, upsertPr, writePr } from '@lobstah/core';
import type { GhPrView, GhRollupItem, PrEvidence, PrMergeMethod, PrRecord } from '@lobstah/core';
import { mergeRequestedPrs, requestPrMerge, type GithubApi, type PullRequestMergeResult } from '../src/pr-merge.js';
import { githubLiveHeads, pacedLiveHeads, type ReadLiveHeads } from '../src/pr-merge-heads.js';
import { removeTempDir } from '../../../test/temp-dir.js';
import { observePr } from '../src/pr-watch.js';
import { buildTendReport } from '../src/tend.js';

let home: string;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'lobstah-mwg-heads-'));
  process.env.LOBSTAH_HOME = home;
  ensureLayout();
  fs.writeFileSync(path.join(home, 'config.toml'), 'readySettleSecs = 0\n[repos.web]\npath = "/missing"\norigin = "git@github.com:acme/web.git"\n');
});
afterEach(() => {
  removeTempDir(home);
  delete process.env.LOBSTAH_HOME;
});

const key = (n: number) => `pr:acme/web#${n}`;
const recorded = (n: number, over: Partial<PrEvidence> = {}, dispatch?: string): PrRecord =>
  upsertPr({
    url: `https://github.com/acme/web/pull/${n}`,
    number: n,
    title: `PR ${n}`,
    state: 'OPEN',
    draft: false,
    reviewDecision: '',
    mergeStateStatus: 'CLEAN',
    headSha: `sha${n}`,
    baseRefName: 'main',
    headRefName: `branch-${n}`,
    checks: { total: 2, passed: 2, failed: 0, pending: 0 },
    review: { unresolvedThreads: 0, changesRequested: false },
    observedAt: '2026-12-02T23:00:00.000Z',
    author: 'chris',
    ...over,
  }, dispatch).after;

const checkRun = (name: string, conclusion: string | null, completedAt: string, isRequired = true): GhRollupItem => ({
  __typename: 'CheckRun', name, status: conclusion ? 'COMPLETED' : 'IN_PROGRESS', conclusion, isRequired,
  startedAt: completedAt, completedAt, workflowName: name,
});
const green: GhRollupItem[] = [checkRun('test (ubuntu-latest)', 'SUCCESS', '2026-12-02T23:40:00Z'), checkRun('lint', 'SUCCESS', '2026-12-02T23:41:00Z')];

interface FakePull {
  number: number;
  state: 'OPEN' | 'MERGED' | 'CLOSED';
  base: string;
  head: string;
  headSha: string;
  mergeStateStatus: string;
  rollup: GhRollupItem[];
}

function fakeGithub(pulls: Array<Partial<FakePull> & { number: number }>, refusals: Record<number, string> = {}) {
  const byNumber = new Map<number, FakePull>(pulls.map((p) => [p.number, {
    state: 'OPEN', base: 'main', head: `branch-${p.number}`, headSha: `sha${p.number}`, mergeStateStatus: 'CLEAN', rollup: green, ...p,
  }]));
  const merged: Array<{ number: number; base: string; sha: string; method: PrMergeMethod }> = [];
  const heads: ReadLiveHeads = (_repo, numbers) => ({
    defaultBranch: 'main',
    heads: new Map(numbers.flatMap((n) => {
      const p = byNumber.get(n);
      return p ? [[n, {
        number: n, state: p.state, draft: false, headSha: p.headSha, baseRefName: p.base, headRefName: p.head,
        mergeStateStatus: p.mergeStateStatus, rollup: p.rollup, rollupReadInFull: true,
      }] as const] : [];
    })),
  });
  const merge = (pr: PrRecord, method: PrMergeMethod): PullRequestMergeResult => {
    const p = byNumber.get(pr.number)!;
    if (refusals[pr.number]) return { ok: false, why: refusals[pr.number]! };
    if (pr.headSha !== p.headSha) return { ok: false, why: 'Head branch was modified. Review and try the merge again.' };
    p.state = 'MERGED';
    merged.push({ number: pr.number, base: p.base, sha: pr.headSha, method });
    return { ok: true, sha: `merge-of-${pr.number}` };
  };
  const retarget = (pr: PrRecord, base: string) => {
    const p = byNumber.get(pr.number)!;
    p.base = base;
    return { ok: true };
  };
  const api: GithubApi = (method, p) => (method === 'GET' && p.includes('/compare/') ? { ok: true, json: { status: 'behind' } } : { ok: false, why: `unexpected ${method} ${p}` });
  return { heads, merge, retarget, api, merged, pulls: byNumber };
}

const passes = (n: number, github: ReturnType<typeof fakeGithub>, log: (m: string) => void = () => {}) => {
  for (let i = 0; i < n; i++) mergeRequestedPrs(log, github);
};

describe('merge when green reads the current head on every pass', () => {
  it.each(['CLEAN', 'UNSTABLE', 'HAS_HOOKS'])('merges homebase #3409 with nine passed checks when GitHub reports %s', (mergeStateStatus) => {
    const captured = JSON.parse(fs.readFileSync(new URL('./fixtures/homebase-3409.json', import.meta.url), 'utf8')) as GhPrView;
    const ref = parsePrRef('pr:base-research-ai/homebase#3409')!;
    const view: GhPrView = { ...captured, state: 'OPEN', isDraft: false, mergeStateStatus };
    const watched = observePr(ref, view);
    expect(watched.checks).toEqual({ total: 9, passed: 9, failed: 0, pending: 0 });
    expect(prStandingKinds(watched)).toContain('pr:ready');
    requestPrMerge(ref.key, 'chat', { authorized: true });
    appendWatchEvents(ref.key, captured.statusCheckRollup!.filter((c) => c.conclusion === 'FAILURE').slice(0, 4)
      .map((c, seq) => ({ seq, summary: `${c.name} FAILURE`, at: c.completedAt! })));
    expect(buildTendReport().watches.find((w) => w.key === ref.key)?.pendingEvents).toBe(4);

    const api: GithubApi = () => ({ ok: true, json: { data: { repository: {
      defaultBranchRef: { name: 'main' },
      pr3409: { ...view, number: 3409, baseRefName: 'main', headRefName: 'chris/speed-up-pre-push', commits: { nodes: [{ commit: {
        oid: captured.headRefOid,
        statusCheckRollup: { contexts: { pageInfo: { hasNextPage: false }, nodes: captured.statusCheckRollup!.map((c) => ({
          ...c, isRequired: false,
          ...(c.name ? { checkSuite: { app: { slug: c.workflowName ? 'github-actions' : 'vercel' },
            workflowRun: c.workflowName ? { workflow: { name: c.workflowName } } : null } } : { createdAt: c.startedAt }),
        })) } },
      } }] } },
    } } } });
    const mergedHeads: string[] = [];
    mergeRequestedPrs(() => {}, { heads: githubLiveHeads(api), merge: (pr) => {
      mergedHeads.push(pr.headSha);
      return { ok: true, queued: true, id: 'merge-3409' };
    } });
    expect(mergedHeads).toEqual([captured.headRefOid]);
    expect(readPr(ref.key)!.checks).toEqual(watched.checks);
    expect(prMergeStatus(readPr(ref.key)!)).toBe('Merging');
  });

  it('keeps a failure from another workflow with the same job name', () => {
    recorded(9);
    requestPrMerge(key(9), 'chat', { authorized: true });
    const github = fakeGithub([{ number: 9, mergeStateStatus: 'UNSTABLE', rollup: [
      { ...checkRun('test', 'FAILURE', '2026-12-02T23:40:00Z'), workflowName: 'CI' },
      { ...checkRun('test', 'SUCCESS', '2026-12-02T23:50:00Z'), workflowName: 'Deploy' },
    ] }]);
    mergeRequestedPrs(() => {}, github);
    expect(github.merged).toEqual([]);
    expect(readPr(key(9))!.checks).toEqual({ total: 2, passed: 1, failed: 1, pending: 0 });
  });

  it('merges once the new head is green, though the record kept a failure from the old head (#648)', () => {
    recorded(648, {
      headSha: '8fbfc44',
      checks: { total: 3, passed: 2, failed: 1, pending: 0 },
      failingChecks: [{ name: 'test (ubuntu-latest)' }],
    }, 'dispatch-53977b80');
    requestPrMerge(key(648), 'decision:50c68be8', { authorized: true, method: 'merge' });
    const github = fakeGithub([{ number: 648, headSha: '21e796cc' }]);

    mergeRequestedPrs(() => {}, github);

    expect(github.merged).toEqual([{ number: 648, base: 'main', sha: '21e796cc', method: 'merge' }]);
    expect(readPr(key(648))).toMatchObject({ headSha: '21e796cc', checks: { failed: 0 }, mergeRequest: { status: 'merged', by: 'decision:50c68be8' } });
  });

  it('does not merge on a stored green result when it could not read the current head', () => {
    recorded(7);
    requestPrMerge(key(7), 'chat', { authorized: true });
    const logs: string[] = [];
    let merges = 0;
    mergeRequestedPrs((m) => logs.push(m), { heads: () => ({ error: 'timed out' }), merge: () => { merges++; return { ok: true, sha: 'x' }; } });
    mergeRequestedPrs(() => {}, { heads: () => undefined, merge: () => { merges++; return { ok: true, sha: 'x' }; } });
    expect(merges).toBe(0);
    expect(logs.some((m) => m.includes('timed out'))).toBe(true);
  });

  it('waits while the new head’s checks run, then merges that head', () => {
    recorded(8);
    requestPrMerge(key(8), 'chat', { authorized: true });
    const github = fakeGithub([{ number: 8, headSha: 'sha8b', rollup: [checkRun('test', null, '2026-12-02T23:50:00Z')] }]);
    mergeRequestedPrs(() => {}, github);
    expect(github.merged).toEqual([]);
    expect(prMergeStatus(readPr(key(8))!)).toBe('Waiting on CI');
    github.pulls.get(8)!.rollup = [checkRun('test', 'SUCCESS', '2026-12-02T23:55:00Z')];
    mergeRequestedPrs(() => {}, github);
    expect(github.merged.map((m) => m.sha)).toEqual(['sha8b']);
  });

  it('counts only what GitHub reports as required when a check has no clear outcome', () => {
    const outcomes = (rollup: GhRollupItem[]) => headCheckGate(latestCheckOutcomes(rollup), true);
    expect(outcomes([...green, checkRun('preview deploy', 'CANCELLED', '2026-12-02T23:42:00Z', false)]).unknown).toBeUndefined();
    expect(outcomes([...green, checkRun('preview deploy', 'CANCELLED', '2026-12-02T23:42:00Z', true)]).unknown).toBe('latest run');
    expect(headCheckGate(latestCheckOutcomes(green), false).unknown).toBe('latest run');
  });
});

describe('a chained-branch stack asked to merge from its top PR', () => {
  const chain = (numbers: number[], over: Partial<PrEvidence> = {}) =>
    numbers.map((n, i) => recorded(n, { baseRefName: i === 0 ? 'main' : `branch-${numbers[i - 1]}`, ...over }, 'dispatch-35eaa72e'));
  const chainOnGithub = (numbers: number[], over: Partial<FakePull> = {}, refusals: Record<number, string> = {}) =>
    fakeGithub(numbers.map((n, i) => ({ number: n, base: i === 0 ? 'main' : `branch-${numbers[i - 1]}`, ...over })), refusals);

  it('merges a green stack whose gate passed on a re-run, bottom first, into the default branch (#3197)', () => {
    chain([3194, 3195, 3196, 3197], { checks: { total: 3, passed: 2, failed: 0, pending: 1 } });
    requestPrMerge(key(3197), 'decision:inbox-stack', { authorized: true, method: 'squash' });
    const approvalGateRerun = [
      ...green,
      checkRun('Approval Gate', 'FAILURE', '2026-12-02T20:01:00Z'),
      checkRun('Approval Gate', 'SUCCESS', '2026-12-02T22:01:00Z'),
    ];
    const github = chainOnGithub([3194, 3195, 3196, 3197], { rollup: approvalGateRerun });

    passes(10, github);

    expect(github.merged.map((m) => [m.number, m.base, m.method])).toEqual([
      [3194, 'main', 'squash'], [3195, 'main', 'squash'], [3196, 'main', 'squash'], [3197, 'main', 'squash'],
    ]);
    expect(readPr(key(3197))!.mergeRequest).toMatchObject({ status: 'merged', by: 'decision:inbox-stack', stack: { numbers: [3194, 3195, 3196, 3197] } });
    expect(listNotices(50).filter((n) => n.kind === 'pr-merged').map((n) => n.refId)).toEqual([key(3194), key(3195), key(3196), key(3197)]);
  });

  it('merges a three-PR stack in order, one PR per pass, each after the next one’s base moves to main', () => {
    chain([1, 2, 3]);
    requestPrMerge(key(3), 'decision:three', { authorized: true, method: 'merge' });
    const github = chainOnGithub([1, 2, 3]);
    const mergedAfterEachPass: number[][] = [];
    for (let i = 0; i < 6; i++) {
      mergeRequestedPrs(() => {}, github);
      mergedAfterEachPass.push(github.merged.map((m) => m.number));
    }
    expect(mergedAfterEachPass).toEqual([[1], [1], [1, 2], [1, 2], [1, 2, 3], [1, 2, 3]]);
    expect(github.merged.every((m) => m.base === 'main')).toBe(true);
    expect(readPr(key(3))!.mergeRequest!.status).toBe('merged');
  });

  it('merges nothing until every PR in it is green at its current head', () => {
    chain([1, 2, 3]);
    requestPrMerge(key(3), 'chat', { authorized: true });
    const github = chainOnGithub([1, 2, 3]);
    github.pulls.get(2)!.rollup = [checkRun('test', null, '2026-12-02T23:50:00Z')];
    passes(3, github);
    expect(github.merged).toEqual([]);
    github.pulls.get(2)!.rollup = green;
    passes(6, github);
    expect(github.merged.map((m) => m.number)).toEqual([1, 2, 3]);
  });

  it('stops where a merge fails partway, says which PR and why, and merges nothing after it', () => {
    chain([1, 2, 3]);
    requestPrMerge(key(3), 'decision:three', { authorized: true, method: 'merge' });
    const github = chainOnGithub([1, 2, 3], {}, { 2: 'Base branch was modified. Review and try the merge again.' });
    const logs: string[] = [];

    passes(8, github, (m) => logs.push(m));

    expect(github.merged.map((m) => m.number)).toEqual([1]);
    const request = readPr(key(3))!.mergeRequest!;
    expect(request).toMatchObject({ status: 'failed', stack: { stopped: { number: 2, why: 'Base branch was modified. Review and try the merge again.' } } });
    expect(prMergeStatus(readPr(key(3))!)).toBe('Stack merge stopped at #2: Base branch was modified. Review and try the merge again.');
    const stopped = listNotices(50).filter((n) => n.kind === 'stack-stopped' && n.refId === key(3));
    expect(stopped).toHaveLength(1);
    expect(stopped[0]!.text).toBe('Stack through #3 (acme/web) stopped at #2: Base branch was modified. Review and try the merge again.');
    expect(logs.filter((m) => m.startsWith('Stack through #3'))).toHaveLength(1);

    requestPrMerge(key(3), 'decision:three', { authorized: true });
    expect(readPr(key(3))!.mergeRequest!.stack).toBeUndefined();
  });

  it('covers the PRs below the one asked, and none above it', () => {
    chain([1, 2, 3]);
    requestPrMerge(key(2), 'decision:two', { authorized: true, method: 'merge' });
    const github = chainOnGithub([1, 2, 3]);
    passes(6, github);
    expect(github.merged.map((m) => m.number)).toEqual([1, 2]);
    expect(github.pulls.get(3)!.state).toBe('OPEN');
    expect(readPr(key(3))!.mergeRequest).toBeUndefined();
  });
});

describe('reading heads from GitHub', () => {
  it('asks for every PR’s head, rollup and required checks in one query, and marks a partial rollup', () => {
    const bodies: unknown[] = [];
    const api: GithubApi = (_method, _path, body) => {
      bodies.push(body);
      const pull = (n: number, oid: string, hasNextPage = false) => ({
        number: n, state: 'OPEN', isDraft: false, headRefOid: `sha${n}`, baseRefName: 'main', headRefName: `branch-${n}`, mergeStateStatus: 'CLEAN',
        commits: { nodes: [{ commit: { oid, statusCheckRollup: { contexts: {
          nodes: [{ __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS', isRequired: true,
            checkSuite: { app: { slug: 'github-actions' }, workflowRun: { workflow: { name: 'CI' } } } }],
          pageInfo: { hasNextPage },
        } } } }] },
      });
      return { ok: true, json: { data: { repository: { defaultBranchRef: { name: 'trunk' }, pr1: pull(1, 'sha1'), pr2: pull(2, 'older'), pr3: pull(3, 'sha3', true), pr4: null } } } };
    };
    const answer = githubLiveHeads(api)('acme/web', [1, 2, 3, 4]);
    expect(bodies).toHaveLength(1);
    expect(JSON.stringify(bodies[0])).toContain('isRequired(pullRequestNumber:1)');
    if (!answer || 'error' in answer) throw new Error('expected heads');
    expect(answer.defaultBranch).toBe('trunk');
    expect([...answer.heads.keys()]).toEqual([1, 2, 3]);
    expect(answer.heads.get(1)).toMatchObject({ rollupReadInFull: true, rollup: [{ name: 'test', isRequired: true, workflowName: 'CI', app: { slug: 'github-actions' } }] });
    expect(answer.heads.get(2)!.rollupReadInFull).toBe(false);
    expect(answer.heads.get(3)!.rollupReadInFull).toBe(false);
  });

  it('reads each repo at most once per spacing', () => {
    let reads = 0;
    let now = 1_000_000;
    const paced = pacedLiveHeads(() => { reads++; return { defaultBranch: 'main', heads: new Map() }; }, 15_000, () => now);
    paced('acme/web', [1]);
    paced('acme/web', [1]);
    paced('acme/api', [1]);
    now += 15_000;
    paced('acme/web', [1]);
    expect(reads).toBe(3);
  });
});

describe('homebase #3408, as lobstah recorded it on 16 Dec 2026', () => {
  const ref = parsePrRef('pr:base-research-ai/homebase#3408')!;
  const head = '9ebeb34c13ecbb0b135136c37cca351e5a51262c';
  const gaveUp = 'repair limit reached (2 of 2); address the PR by hand';
  const record = () => writePr({
    ...upsertPr({
      url: ref.url, number: 3408, title: 'Retire legacy email address routing', state: 'OPEN', draft: false,
      reviewDecision: 'CHANGES_REQUESTED', mergeStateStatus: 'CLEAN', headSha: head, baseRefName: 'main', headRefName: 'retire-legacy-email',
      headCommittedAt: '2026-12-16T02:18:40Z', author: 'chrishsu', observedAt: '2026-12-16T01:56:11.000Z',
      checks: { total: 12, passed: 12, failed: 0, pending: 0 },
      review: {
        unresolvedThreads: 1, changesRequested: true, lastUnresolvedCommentAt: '2026-12-16T01:52:29Z', lastInlineCommentAt: '2026-12-16T01:52:29Z',
        lastChangesRequestedAt: '2026-12-15T23:06:35Z', lastReviewAt: '2026-12-16T01:52:29Z',
        latestReviews: [{ login: 'base-research-codeclaw', state: 'CHANGES_REQUESTED', submittedAt: '2026-12-15T23:06:35Z', lastReviewAt: '2026-12-16T01:52:29Z' }],
      },
    }).after,
    repair: { headSha: head, kind: 'review', attempts: 2, maxAttempts: 2, status: 'gave-up', reason: gaveUp, stoppedAt: '2026-12-16T02:28:08.538Z', alerted: true },
    mergeRequest: { at: '2026-12-15T04:39:10.629Z', by: 'decision:90ea9c34', method: 'squash' },
  });
  const gate = (completedAt: string, conclusion: string): GhRollupItem => ({ ...checkRun('Approval Gate', conclusion, completedAt), app: { slug: 'github-actions' } });
  const rollup: GhRollupItem[] = [
    gate('2026-12-16T02:19:47Z', 'FAILURE'),
    gate('2026-12-16T02:22:10Z', 'SUCCESS'),
    { ...checkRun('Vercel Preview Comments', 'SKIPPED', '2026-12-16T02:19:05Z'), app: { slug: 'vercel' } },
    ...Array.from({ length: 11 }, (_, i) => ({ ...checkRun(`check ${i + 1}`, 'SUCCESS', '2026-12-16T02:20:00Z'), app: { slug: 'github-actions' } })),
  ];
  const github = (reviewThreads: { nodes: Array<{ isResolved: boolean }>; pageInfo: { hasNextPage: boolean } }) => {
    const pull = {
      id: 'PR_3408', isMergeQueueEnabled: false, mergeQueueEntry: null, number: 3408, state: 'OPEN', isDraft: false, headRefOid: head,
      baseRefName: 'main', headRefName: 'retire-legacy-email', mergeStateStatus: 'CLEAN', mergedAt: null, reviewDecision: 'APPROVED',
      reviews: { nodes: [
        { author: { login: 'base-research-codeclaw' }, state: 'CHANGES_REQUESTED', submittedAt: '2026-12-15T23:06:35Z' },
        { author: { login: 'chrishsu' }, state: 'COMMENTED', submittedAt: '2026-12-16T02:19:20Z' },
        { author: { login: 'base-research-codeclaw' }, state: 'APPROVED', submittedAt: '2026-12-16T02:21:39Z' },
      ], pageInfo: { hasPreviousPage: false } },
      reviewThreads,
      commits: { nodes: [{ commit: { oid: head, statusCheckRollup: { contexts: {
        nodes: rollup.map(({ app, workflowName, ...context }) => ({ ...context, checkSuite: { app, workflowRun: { workflow: { name: workflowName } } } })),
        pageInfo: { hasNextPage: false },
      } } } }] },
    };
    const api: GithubApi = () => ({ ok: true, json: { data: { repository: { defaultBranchRef: { name: 'main' }, pr3408: pull } } } });
    const merged: Array<{ sha: string; method: PrMergeMethod }> = [];
    const merge = (pr: PrRecord, method: PrMergeMethod): PullRequestMergeResult => {
      merged.push({ sha: pr.headSha, method });
      return { ok: true, sha: '152d66fd41e62ee13ed577991188bf15a24fb7f4' };
    };
    return { heads: githubLiveHeads(api), merge, merged };
  };

  it('stops on the stale review only while GitHub\'s reviews are unread, and merges once they are read', () => {
    record();
    const partial = github({ nodes: Array.from({ length: 100 }, () => ({ isResolved: true })), pageInfo: { hasNextPage: true } });
    mergeRequestedPrs(() => {}, partial);
    expect(partial.merged).toEqual([]);
    expect(readPr(ref.key)!.checks).toEqual({ total: 13, passed: 13, failed: 0, pending: 0 });
    expect(prMergeStatus(readPr(ref.key)!)).toBe(`Repair stopped: ${gaveUp}`);
    expect(listNotices(50).filter((n) => n.kind === 'repair-stopped' && n.refId === ref.key).map((n) => n.text))
      .toEqual([`#3408 Retire legacy email address routing: asked to merge when green, but its repair stopped (${gaveUp}). It needs you. (${ref.url})`]);

    const read = github({ nodes: [{ isResolved: true }, { isResolved: true }], pageInfo: { hasNextPage: false } });
    mergeRequestedPrs(() => {}, read);
    expect(readPr(ref.key)!.review).toMatchObject({ changesRequested: false, unresolvedThreads: 0, lastApprovalAt: '2026-12-16T02:21:39Z' });
    expect(readPr(ref.key)!.review!.lastUnresolvedCommentAt).toBeUndefined();
    expect(read.merged).toEqual([{ sha: head, method: 'squash' }]);
    expect(readPr(ref.key)).toMatchObject({ state: 'MERGED', mergeRequest: { status: 'merged', by: 'decision:90ea9c34', mergeSha: '152d66fd41e62ee13ed577991188bf15a24fb7f4' } });
  });
});
