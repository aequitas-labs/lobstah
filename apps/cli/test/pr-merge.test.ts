import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ensureLayout, listNotices, loadConfig, pendingIds, prMergeStatus, prMergeStep, queuedDescriptor, readPr, readWatch, upsertPr, writePr } from '@lobstah/core';
import type { PrEvidence, PrMergeMethod, PrRecord } from '@lobstah/core';
import type { GithubApi, PrMergeDeps } from '../src/pr-merge.js';
import { PrMergeRefused, cancelPrMerge, mergeRequestedPrs as runMergeLoop, prMergeMethod, repoKeyForForge, requestPrMerge } from '../src/pr-merge.js';
import { deriveGlassPrs } from '../src/glass-prs.js';
import { removeTempDir } from '../../../test/temp-dir.js';
import { githubAgreesWithRecords } from './live-heads.js';

const mergeRequestedPrs = (log: (message: string) => void, deps: PrMergeDeps = {}) =>
  runMergeLoop(log, { heads: githubAgreesWithRecords(), ...deps });

let home: string;
const config = (extra = '') =>
  fs.writeFileSync(path.join(home, 'config.toml'), `readySettleSecs = 0\n[repos.web]\npath = "/missing"\norigin = "git@github.com:acme/web.git"\n${extra}`);
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'lobstah-prmerge-'));
  process.env.LOBSTAH_HOME = home;
  ensureLayout();
  config();
});
afterEach(() => {
  removeTempDir(home);
  delete process.env.LOBSTAH_HOME;
});

const url = (n: number) => `https://github.com/acme/web/pull/${n}`;
const key = (n: number) => `pr:acme/web#${n}`;
const obs = (n: number, over: Partial<PrEvidence> = {}): PrEvidence => ({
  url: url(n),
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
  observedAt: new Date().toISOString(),
  author: 'chris',
  mergeQueue: { enabled: false, pullRequestId: `PR_${n}`, entry: null },
  ...over,
});
const me = () => 'chris';
const record = (over: Partial<PrRecord> = {}): PrRecord => ({ ...upsertPr(obs(1)).after, ...over });

describe('prMergeStep', () => {
  it('merges a green, clean PR and waits on drafts, running checks, the PR below and GitHub', () => {
    expect(prMergeStep(record(), false)).toEqual({ kind: 'merge' });
    expect(prMergeStep(record({ draft: true }), false)).toMatchObject({ kind: 'wait', why: 'a draft' });
    expect(prMergeStep(record({ checks: { total: 2, passed: 1, failed: 0, pending: 1 } }), false)).toMatchObject({ kind: 'wait' });
    expect(prMergeStep(record(), true)).toMatchObject({ kind: 'wait', why: 'a PR below it in its stack merges first' });
    expect(prMergeStep(record({ mergeStateStatus: 'BLOCKED' }), false)).toMatchObject({ kind: 'wait', why: 'GitHub says blocked' });
  });

  it('repairs a conflict or failing checks, and is stuck once that head’s repair gave up', () => {
    expect(prMergeStep(record({ mergeStateStatus: 'DIRTY' }), false)).toEqual({ kind: 'repair', why: 'conflict' });
    expect(prMergeStep(record({ checks: { total: 2, passed: 1, failed: 1, pending: 0 } }), false)).toEqual({ kind: 'repair', why: 'checks' });
    const gaveUp = { kind: 'checks' as const, attempts: 3, status: 'gave-up' as const, reason: 'three rounds', headSha: 'sha1' };
    expect(prMergeStep(record({ mergeStateStatus: 'DIRTY', repair: gaveUp }), false)).toEqual({ kind: 'stuck', why: 'three rounds' });
    expect(prMergeStep(record({ mergeStateStatus: 'DIRTY', repair: { ...gaveUp, headSha: 'older' } }), false)).toMatchObject({ kind: 'repair' });
  });

  it('merges once a failure its repair gave up on passes on a re-run of the same head', () => {
    const gaveUp = { kind: 'checks' as const, attempts: 2, status: 'gave-up' as const, reason: 'repair limit reached (2 of 2)', headSha: 'sha1' };
    expect(prMergeStep(record({ checks: { total: 2, passed: 1, failed: 1, pending: 0 }, repair: gaveUp }), false)).toMatchObject({ kind: 'stuck' });
    expect(prMergeStep(record({ repair: gaveUp }), false)).toEqual({ kind: 'merge' });
    expect(prMergeStep(record({ repair: { ...gaveUp, status: 'blocked' } }), false)).toEqual({ kind: 'merge' });
    expect(prMergeStep(record({ review: { changesRequested: true }, repair: { ...gaveUp, kind: 'review' } }), false)).toMatchObject({ kind: 'stuck' });
  });

  it('is done once the PR merges or closes', () => {
    expect(prMergeStep(record({ state: 'MERGED' }), false)).toEqual({ kind: 'done' });
    expect(prMergeStep(record({ state: 'CLOSED' }), false)).toEqual({ kind: 'done' });
  });

  it('waits for review feedback to be addressed before merging a clean PR', () => {
    for (const review of [{ changesRequested: true }, { changesRequested: false, unresolvedThreads: 2 }]) {
      expect(prMergeStep(record({ review }), false)).toEqual({ kind: 'wait', why: 'review feedback' });
    }
  });
});

describe('merge method', () => {
  it('takes the repo’s method, then pick’s, then squash', () => {
    expect(repoKeyForForge({ repos: { web: { origin: 'git@github.com:Acme/Web.git' } as never } }, 'acme/web')).toBe('web');
    const repos = { web: { origin: 'git@github.com:acme/web.git', mergeMethod: 'merge' } } as never;
    expect(prMergeMethod({ repos }, 'acme/web', () => 'rebase')).toBe('merge');
    expect(prMergeMethod({ repos }, 'acme/other', () => 'rebase')).toBe('rebase');
    expect(prMergeMethod({ repos }, 'acme/other', () => undefined)).toBe('squash');
    expect(prMergeMethod({ repos: {} }, 'aequitas-labs/lobstah', () => 'squash')).toBe('merge');
  });

  it('reads a repo’s mergeMethod and refuses anything else', () => {
    config('mergeMethod = "rebase"\n');
    expect(loadConfig().repos.web!.mergeMethod).toBe('rebase');
    config('mergeMethod = "fast-forward"\n');
    expect(() => loadConfig()).toThrow('repos.web.mergeMethod must be');
  });
});

describe('requestPrMerge', () => {
  it('refuses a PR it has no record of, a closed one, and someone else’s', () => {
    const refusal = (fn: () => unknown) => {
      try {
        fn();
      } catch (error) {
        return error instanceof PrMergeRefused ? error.status : error;
      }
      return 'no refusal';
    };
    expect(refusal(() => requestPrMerge(key(9), 'glass', { viewer: me }))).toBe(404);
    upsertPr(obs(2, { state: 'CLOSED' }));
    expect(refusal(() => requestPrMerge(key(2), 'glass', { viewer: me }))).toBe(409);
    upsertPr(obs(3, { author: 'someone-else' }));
    expect(refusal(() => requestPrMerge(key(3), 'glass', { viewer: me }))).toBe(403);
    expect(readPr(key(3))!.mergeRequest).toBeUndefined();
  });

  it('stores the request with the repo’s method, adds a watch, and cancels', () => {
    config('mergeMethod = "merge"\n');
    upsertPr(obs(4));
    const request = requestPrMerge(key(4), 'wharf', { viewer: me, now: Date.parse('2026-11-11T10:00:00Z') });
    expect(request).toEqual({ at: '2026-11-11T10:00:00.000Z', by: 'wharf', method: 'merge' });
    expect(readPr(key(4))!.mergeRequest).toEqual(request);
    expect(readWatch(key(4))).toBeDefined();
    expect(requestPrMerge(key(4), 'glass', { viewer: me })).toEqual(request);
    expect(cancelPrMerge(key(4))).toBe(true);
    expect(readPr(key(4))!.mergeRequest).toBeUndefined();
    expect(cancelPrMerge(key(4))).toBe(false);
  });

  it('takes a dispatch’s PR when gh can’t say who signs in', () => {
    upsertPr(obs(5, { author: undefined }), 'dispatch-a');
    expect(requestPrMerge(key(5), 'glass', { viewer: () => undefined }).method).toBe('squash');
  });
});

describe('mergeRequestedPrs', () => {
  const ask = (n: number, over: Partial<PrEvidence> = {}, dispatch?: string) => {
    upsertPr(obs(n, over), dispatch);
    return requestPrMerge(key(n), 'glass', { viewer: me });
  };
  const merges: Array<[string, PrMergeMethod]> = [];
  const merge = (pr: PrRecord, method: PrMergeMethod) => {
    merges.push([pr.key, method]);
    return { ok: true as const, sha: `merged-${pr.headSha}` };
  };
  beforeEach(() => {
    merges.length = 0;
  });
  const logs: string[] = [];
  const log = (m: string) => logs.push(m);

  it('merges a green PR once and retains its authorization and merge SHA', () => {
    ask(1);
    mergeRequestedPrs(log, { merge });
    expect(merges).toEqual([[key(1), 'squash']]);
    expect(readPr(key(1))!.mergeRequest).toMatchObject({ status: 'merged', mergeSha: 'merged-sha1' });
    mergeRequestedPrs(log, { merge });
    expect(merges).toHaveLength(1);
    upsertPr(obs(1));
    mergeRequestedPrs(log, { merge });
    expect(merges).toHaveLength(1);
    expect(readPr(key(1))!.mergeRequest!.mergeSha).toBe('merged-sha1');
    expect(listNotices(50).filter((n) => n.kind === 'pr-merged')).toHaveLength(1);
  });

  it('keeps the request when gh refuses, to try again next tick', () => {
    ask(1);
    mergeRequestedPrs(log, { merge: () => ({ ok: false, why: 'Head branch was modified' }) });
    expect(readPr(key(1))!.mergeRequest).toBeDefined();
    expect(logs.at(-1)).toContain('Head branch was modified');
  });

  it('merges a stack from the bottom', () => {
    ask(1);
    ask(2, { baseRefName: 'branch-1' });
    const retargets: string[] = [];
    mergeRequestedPrs(log, { merge, retarget: (pr, base) => { retargets.push(`${pr.key}:${base}`); return { ok: true }; } });
    expect(retargets).toEqual([`${key(2)}:main`]);
    expect(merges.map(([k]) => k)).toEqual([key(1)]);
    expect(readPr(key(2))!.mergeRequest).toBeDefined();
    expect(readPr(key(2))!.checks.unknown).toBe('latest run');
    mergeRequestedPrs(log, { merge });
    mergeRequestedPrs(log, { merge });
    expect(merges).toHaveLength(1);
    upsertPr(obs(2, { baseRefName: 'main' }));
    mergeRequestedPrs(log, { merge });
    expect(merges.map(([k]) => k)).toEqual([key(1), key(2)]);
    mergeRequestedPrs(log, { merge });
    expect(readPr(key(2))!.mergeRequest).toMatchObject({ status: 'merged', stack: { numbers: [1, 2] } });
    mergeRequestedPrs(log, { merge });
    expect(readPr(key(1))!.mergeRequest).toMatchObject({ status: 'merged' });
  });

  it('files one repair dispatch per head for a PR no dispatch owns, on its branch', () => {
    ask(1, { mergeStateStatus: 'DIRTY' });
    mergeRequestedPrs(log, { merge });
    mergeRequestedPrs(log, { merge });
    const queued = pendingIds('work');
    expect(queued).toHaveLength(1);
    const d = queuedDescriptor(queued[0]!, 'work')!;
    expect(d).toMatchObject({ repo: 'web', trapAny: true });
    expect(d.brief).toContain('Merge `main` into it with a merge commit');
    expect(d.brief).toContain('`branch-1`');
    expect(readPr(key(1))!.mergeRequest!.repair).toEqual({ dispatchId: queued[0], headSha: 'sha1' });
    expect(merges).toEqual([]);

    upsertPr(obs(1, { mergeStateStatus: 'DIRTY', headSha: 'sha1b' }));
    mergeRequestedPrs(log, { merge });
    expect(pendingIds('work')).toHaveLength(2);
  });

  it('leaves a dispatch’s PR to the PR repair it already has', () => {
    ask(1, { checks: { total: 1, passed: 0, failed: 1, pending: 0 } }, 'dispatch-a');
    mergeRequestedPrs(log, { merge });
    expect(pendingIds('work')).toEqual([]);
  });

  it('tells the helm once per head when its repair stopped', () => {
    ask(1, { mergeStateStatus: 'DIRTY' }, 'dispatch-a');
    const pr = readPr(key(1))!;
    writePr({ ...pr, repair: { kind: 'conflict', attempts: 3, status: 'gave-up', reason: 'three rounds without progress', headSha: 'sha1' } });
    mergeRequestedPrs(log, { merge });
    mergeRequestedPrs(log, { merge });
    const stuck = listNotices(50).filter((n) => n.kind === 'repair-stopped' && n.refId === key(1));
    expect(stuck).toHaveLength(1);
    expect(stuck[0]!.text).toContain('three rounds without progress');
  });

  it('retains the intent when an observation confirms a merge', () => {
    ask(1);
    upsertPr(obs(1, { state: 'MERGED' }));
    mergeRequestedPrs(log, { merge });
    expect(merges).toEqual([]);
    expect(readPr(key(1))!.mergeRequest).toMatchObject({ status: 'merged' });
  });
});


describe('merge authorization holds and failure notices', () => {
  it('waits through a hold, persists it across observations, and merges after explicit release', () => {
    upsertPr(obs(1));
    requestPrMerge(key(1), 'chat', { authorized: true, method: 'merge', hold: 'Run the production DB step', note: 'standing go' });
    upsertPr(obs(1));
    let calls = 0;
    const merge = () => { calls++; return { ok: true as const, sha: 'merge-sha' }; };
    mergeRequestedPrs(() => {}, { merge });
    expect(calls).toBe(0);
    expect(readPr(key(1))!.mergeRequest).toMatchObject({ by: 'chat', hold: 'Run the production DB step', note: 'standing go' });
    requestPrMerge(key(1), 'chat', { authorized: true, releaseHold: true });
    mergeRequestedPrs(() => {}, { merge });
    expect(calls).toBe(1);
    expect(readPr(key(1))!.mergeRequest).toMatchObject({ method: 'merge', mergeSha: 'merge-sha' });
  });

  it.each(['checks', 'conflict'] as const)('notifies once for %s and does not merge', (kind) => {
    upsertPr(obs(1, kind === 'conflict' ? { mergeStateStatus: 'DIRTY' } : { checks: { total: 1, passed: 0, pending: 0, failed: 1 } }), 'dispatch');
    requestPrMerge(key(1), 'decision:merge-card', { authorized: true });
    const merge = () => { throw new Error('must not merge'); };
    mergeRequestedPrs(() => {}, { merge });
    mergeRequestedPrs(() => {}, { merge });
    expect(listNotices(50).filter((n) => n.kind === 'stack-stopped' && n.refId === key(1))).toHaveLength(1);
  });

  it('waits when checks are unknown even if GitHub reports CLEAN', () => {
    expect(prMergeStep(record({ checks: { total: 0, passed: 0, pending: 0, failed: 0, unknown: 'no permission' } }), false)).toMatchObject({ kind: 'wait' });
  });

  it('retries a failed stack retarget without merging either PR twice', () => {
    upsertPr(obs(1)); upsertPr(obs(2, { baseRefName: 'branch-1' }));
    requestPrMerge(key(1), 'chat', { authorized: true });
    requestPrMerge(key(2), 'chat', { authorized: true });
    let calls = 0;
    const merge = () => { calls++; return { ok: true as const, sha: 'done' }; };
    const api: GithubApi = () => ({ ok: true, json: { status: 'diverged' } });
    mergeRequestedPrs(() => {}, { merge, api, retarget: () => ({ ok: false, why: 'network down' }) });
    expect(listNotices(50).some((n) => n.text === `Could not retarget ${key(2)}: network down`)).toBe(true);
    expect(readPr(key(2))!.baseRefName).toBe('branch-1');
    mergeRequestedPrs(() => {}, { merge, api, retarget: () => ({ ok: true }) });
    mergeRequestedPrs(() => {}, { merge, api, retarget: () => ({ ok: true }) });
    expect(calls).toBe(1);
    expect(readPr(key(2))!.baseRefName).toBe('main');
    expect(readPr(key(2))!.checks.unknown).toBe('latest run');
  });
});


it('projects the same provenance, hold, and live check status to Glass and tend', () => {
  upsertPr(obs(1, { checks: { total: 1, passed: 0, failed: 1, pending: 0 } }));
  const request = requestPrMerge(key(1), 'chat', { authorized: true, hold: 'DB steps', note: 'Both environments' });
  const pr = readPr(key(1))!;
  expect(prMergeStatus(pr)).toBe('CI failed');
  expect(deriveGlassPrs([], [], [pr]).prs[0]!.mergeRequest).toEqual({ ...request, summary: 'CI failed' });
});


it('submits only an immediate merge of the checked head and retains the confirmed SHA', () => {
  upsertPr(obs(1));
  requestPrMerge(key(1), 'chat', { authorized: true, method: 'merge' });
  const calls: unknown[] = [];
  mergeRequestedPrs(() => {}, { api: (method, path, body) => {
    calls.push([method, path, body]);
    return { ok: true, json: { merged: true, sha: 'confirmed-sha' } };
  } });
  expect(calls).toEqual([['PUT', 'repos/acme/web/pulls/1/merge', { sha: 'sha1', merge_method: 'merge' }]]);
  expect(readPr(key(1))!.mergeRequest!.mergeSha).toBe('confirmed-sha');
});

it('does not record a merge if GitHub refuses or does not confirm it', () => {
  upsertPr(obs(1));
  requestPrMerge(key(1), 'chat', { authorized: true });
  mergeRequestedPrs(() => {}, { api: () => ({ ok: true, json: { merged: false, message: 'Required checks are pending' } }) });
  expect(readPr(key(1))!.state).toBe('OPEN');
  expect(readPr(key(1))!.mergeRequest).toMatchObject({ status: 'failed', error: 'Required checks are pending' });
  expect(listNotices(50).some((n) => n.text.includes('Required checks are pending'))).toBe(true);
});

it.each(['pending', 'enqueued', 'merged'])('falls back for stacked PRs and waits for the watch after async %s', (status) => {
  const requestId = status === 'pending' ? 'request/1' : undefined;
  upsertPr(obs(1));
  requestPrMerge(key(1), 'decision:70f8e700', { authorized: true, method: 'squash' });
  upsertPr(obs(2, { baseRefName: 'branch-1' }));
  const calls: unknown[] = [];
  const api: GithubApi = (method, path, body) => {
    calls.push([method, path, body]);
    if (path.endsWith('/merge')) return { ok: false, why: 'gh: Merging stacked PRs via this endpoint is not supported. Use the asynchronous merge endpoint instead. (HTTP 403)' };
    if (method === 'PUT') return { ok: true, json: { status, details: { uuid: requestId } } };
    return { ok: true, json: { status: 'merged', details: {} } };
  };
  const logs: string[] = [];
  mergeRequestedPrs((line) => logs.push(line), { api });
  expect(calls).toEqual([
    ['PUT', 'repos/acme/web/pulls/1/merge', { sha: 'sha1', merge_method: 'squash' }],
    ['PUT', 'repos/acme/web/pulls/1/merge-async', { sha: 'sha1', merge_method: 'squash', merge_action: 'default' }],
  ]);
  expect(readPr(key(1))).toMatchObject({ state: 'OPEN', mergeRequest: {
    by: 'decision:70f8e700', status: 'merging', asyncMerge: { expectedHeadSha: 'sha1' },
  } });
  expect(readPr(key(2))!.baseRefName).toBe('branch-1');
  expect(logs.some((line) => line.startsWith('merged '))).toBe(false);
  expect(listNotices(50).filter((n) => n.kind === 'pr-merged')).toHaveLength(0);
  upsertPr(obs(1, { headSha: 'new-head', mergeStateStatus: 'BLOCKED' }));
  mergeRequestedPrs(() => {}, { api });
  if (requestId) expect(calls.at(-1)).toEqual(['GET', 'repos/acme/web/pulls/1/merge-async/request%2F1', undefined]);
  expect(calls).toHaveLength(requestId ? 3 : 2);
  expect(readPr(key(1))!.mergeRequest!.status).toBe('merging');
  upsertPr(obs(1, { state: 'MERGED', mergedAt: '2026-11-30T20:00:00Z' }));
  mergeRequestedPrs(() => {}, { api });
  expect(calls).toHaveLength(requestId ? 3 : 2);
  expect(readPr(key(1))!.mergeRequest).toMatchObject({ by: 'decision:70f8e700', status: 'merged', mergedAt: '2026-11-30T20:00:00Z' });
  expect(readPr(key(1))!.mergeRequest!.asyncMerge).toBeUndefined();
});

it('keeps unrelated permission refusals on the normal merge path', () => {
  upsertPr(obs(1));
  requestPrMerge(key(1), 'chat', { authorized: true });
  const calls: string[] = [];
  mergeRequestedPrs(() => {}, { api: (_method, path) => {
    calls.push(path);
    return { ok: false, why: 'gh: Resource not accessible by integration (HTTP 403)' };
  } });
  expect(calls).toEqual(['repos/acme/web/pulls/1/merge']);
  expect(readPr(key(1))!.mergeRequest!.status).toBe('failed');
});

it('records an async failure without reporting a merge and checks a new head before retrying', () => {
  upsertPr(obs(1));
  requestPrMerge(key(1), 'decision:deploy', { authorized: true });
  mergeRequestedPrs(() => {}, { merge: () => ({ ok: true, queued: true, id: 'request' }) });
  upsertPr(obs(1, { checks: { total: 2, passed: 1, failed: 0, pending: 1 } }));
  mergeRequestedPrs(() => {}, { api: () => ({ ok: true, json: { status: 'failed', details: { message: 'Head branch was modified' } } }) });
  expect(readPr(key(1))!.mergeRequest).toMatchObject({ by: 'decision:deploy', status: 'failed', error: 'Head branch was modified' });
  expect(readPr(key(1))!.mergeRequest!.asyncMerge).toBeUndefined();
  mergeRequestedPrs(() => {}, { merge: () => { throw new Error('checks are pending'); } });
  expect(readPr(key(1))!.state).toBe('OPEN');
  expect(listNotices(50).some((n) => n.kind === 'pr-merged')).toBe(false);
});

it('notifies about failed checks while a non-CI hold still prevents merging', () => {
  upsertPr(obs(1, { checks: { total: 1, passed: 0, failed: 1, pending: 0 } }));
  requestPrMerge(key(1), 'chat', { authorized: true, hold: 'DB steps' });
  mergeRequestedPrs(() => {}, { merge: () => { throw new Error('held'); } });
  expect(listNotices(50).some((n) => n.text.includes('waiting on checks'))).toBe(true);
});
