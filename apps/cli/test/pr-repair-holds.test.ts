import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  addWatch,
  appendStatus,
  beatTrap,
  cancelQueued,
  claimNext,
  enqueue,
  ensureLayout,
  gitPushTargets,
  hiddenMarker,
  laneDirs,
  loadConfig,
  listNotices,
  mergeEvidence,
  observeReviewRequest,
  parsePrRef,
  prEvidence,
  readEvidence,
  readPr,
  readWatch,
  recordPush,
  releaseHeldWatches,
  resetRepairStreaks,
  sendMessage,
  sendTrapMessage,
  soakingDir,
  upsertPr,
  writePr,
  writeReview,
} from '@lobstah/core';
import type { Descriptor, PrEvidence, PrRecord, ReviewItem, ReviewRoundState } from '@lobstah/core';
import { pumpClaudeMessage } from '../../../packages/adapters/src/claude.js';
import { alertRepairStopped, deliverPrRepairs, holdCancelledRepair, stampRepairerBeat } from '../src/pr-repair.js';
import type { LatestChecks } from '../src/pr-repair.js';
import { buildTendReport, humanPrAttention, renderTend } from '../src/tend.js';
import { prStateHash } from '../src/acks.js';
import { removeTempDir } from '../../../test/temp-dir.js';
import { cancelPrMerge, requestPrMerge } from '../src/pr-merge.js';

const cli = fileURLToPath(new URL('../dist/main.js', import.meta.url));
const T0 = Date.parse('2026-09-29T14:00:00.000Z');
const iso = (ms: number) => new Date(ms).toISOString();
const sha = (c: string) => c.repeat(40);
const uuid = (c: string) => `${c.repeat(8)}-${c.repeat(4)}-${c.repeat(4)}-${c.repeat(4)}-${c.repeat(12)}`;

interface Pr {
  n: number;
  base: string;
  head: string;
  sha: string;
  owner: string;
}
const STACK: Pr[] = [
  { n: 1, base: 'main', head: 'b1', sha: sha('1'), owner: uuid('1') },
  { n: 2, base: 'b1', head: 'b2', sha: sha('2'), owner: uuid('2') },
  { n: 3, base: 'b2', head: 'b3', sha: sha('3'), owner: uuid('3') },
];
const key = (n: number) => `pr:acme/web#${n}`;

let dir: string;

function observed(p: Pr, over: Partial<PrEvidence> = {}): PrEvidence {
  return {
    url: `https://github.com/acme/web/pull/${p.n}`,
    number: p.n,
    state: 'OPEN',
    draft: false,
    reviewDecision: '',
    mergeStateStatus: 'DIRTY',
    headSha: p.sha,
    baseRefName: p.base,
    baseSha: sha('b'),
    headRefName: p.head,
    checks: { total: 1, passed: 1, failed: 0, pending: 0 },
    observedAt: iso(T0),
    ...over,
  };
}

function doneDispatch(id: string, commits: string[]): void {
  const done = path.join(laneDirs('work').done, id);
  fs.mkdirSync(done, { recursive: true });
  fs.writeFileSync(path.join(done, 'descriptor.json'), JSON.stringify({ id, repo: 'web', brief: 'make PR' } satisfies Descriptor));
  appendStatus(id, 'work', 'done', 'PR sent');
  mergeEvidence(id, 'work', { commits });
}

function activeDispatch(id: string, evidence: Parameters<typeof mergeEvidence>[2] = {}): void {
  const active = path.join(laneDirs('work').active, id);
  fs.mkdirSync(active, { recursive: true });
  fs.writeFileSync(path.join(active, 'descriptor.json'), JSON.stringify({ id, repo: 'web', brief: 'work' } satisfies Descriptor));
  appendStatus(id, 'work', 'working', 'on it');
  mergeEvidence(id, 'work', evidence);
}

function stand(p: Pr, over: Partial<PrEvidence> = {}): void {
  doneDispatch(p.owner, [p.sha, sha('9')]);
  addWatch(key(p.n), 'echo {}', { owner: `dispatch:${p.owner}` });
  upsertPr(observed(p, { ...over, observedAt: iso(T0 - 3_600_000) }), p.owner);
  upsertPr(observed(p, over), p.owner);
}

function standFresh(p: Pr): void {
  doneDispatch(p.owner, [p.sha]);
  addWatch(key(p.n), 'echo {}', { owner: `dispatch:${p.owner}` });
  upsertPr(observed(p), p.owner);
  upsertPr(observed(p, { observedAt: iso(T0 + 1_000) }), p.owner);
}

function checkout(name: string, branch: string): string {
  const wt = path.join(dir, name);
  fs.mkdirSync(path.join(wt, '.git'), { recursive: true });
  fs.writeFileSync(path.join(wt, '.git', 'HEAD'), `ref: refs/heads/${branch}\n`);
  return wt;
}

function trap(trapId: string, name: string, worktree: string, claimed: string): void {
  activeDispatch(claimed);
  fs.writeFileSync(
    path.join(laneDirs('work').active, claimed, 'claim.json'),
    JSON.stringify({ by: `wt:${trapId}`, sessionId: 's1', harness: 'claude', worktree, at: iso(T0) }),
  );
  fs.mkdirSync(soakingDir(), { recursive: true });
  fs.writeFileSync(
    path.join(soakingDir(), `${trapId}.json`),
    JSON.stringify({ trapId, name, worktree, cwd: worktree, harness: 'claude', sessionId: 's1', signedOnAt: iso(T0), heartbeatAt: new Date().toISOString(), claimed }),
  );
}

function queued(): Descriptor[] {
  return fs
    .readdirSync(laneDirs('chore').queue)
    .filter((f) => f.endsWith('.json'))
    .map((f) => JSON.parse(fs.readFileSync(path.join(laneDirs('chore').queue, f), 'utf8')) as Descriptor);
}

const later = T0 + 3_600_000;
const repair = (cap = 3, opts: Parameters<typeof deliverPrRepairs>[2] = {}) => deliverPrRepairs(() => {}, cap, { now: later, alertStopped: () => true, ...opts });

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lobstah-pr-holds-'));
  process.env.LOBSTAH_HOME = dir;
  ensureLayout();
});
afterEach(() => {
  delete process.env.LOBSTAH_HOME;
  removeTempDir(dir);
});

describe('conflict repairs before approval', () => {
  const P = STACK[0]!;
  const review = (state: ReviewRoundState): ReviewItem => {
    const { item } = observeReviewRequest({
      pr: { owner: 'acme', repo: 'web', number: P.n, url: observed(P).url, title: 'Change', author: 'author', headSha: P.sha },
      round: { id: 'round', requestedAt: iso(T0) },
    });
    item.rounds[0]!.state = state;
    return writeReview(item);
  };

  it.each(['requested', 'drafted'] as const)('queues a settled conflict with a %s review before approval, using a normal push', (state) => {
    stand(P, { reviewDecision: 'REVIEW_REQUIRED' });
    review(state);
    fs.writeFileSync(path.join(dir, 'config.toml'), '[repos.web]\npath = "/w"\ntrunk = "main"\n');
    expect(repair()).toBe(1);
    expect(readPr(key(P.n))?.repair).toMatchObject({ status: 'repairing', kind: 'conflict', attempts: 1 });
    expect(queued()[0]!.brief).toContain('Never force-push.');
    expect(queued()[0]!.brief).not.toContain('--force-with-lease');
  });

  it('keeps the settle time before approval', () => {
    standFresh(P);
    review('requested');
    expect(repair(3, { now: T0 + 599_000 })).toBe(0);
    expect(readPr(key(P.n))?.repair).toMatchObject({ status: 'waiting', heldBy: 'settle', attempts: 0 });
    expect(repair(3, { now: T0 + 600_000 })).toBe(1);
  });

  it('waits for an active draft, then queues the conflict without spending an attempt while waiting', () => {
    stand(P, { reviewDecision: 'REVIEW_REQUIRED' });
    const item = review('drafting');
    expect(repair()).toBe(0);
    expect(queued()).toHaveLength(0);
    expect(readPr(key(P.n))?.repair).toMatchObject({ status: 'waiting', heldBy: 'review', attempts: 0 });
    item.rounds[0]!.state = 'drafted';
    writeReview(item);
    expect(repair()).toBe(1);
    expect(readPr(key(P.n))?.repair).toMatchObject({ status: 'repairing', attempts: 1 });
  });
});

describe('merge-when-green repair waits', () => {
  const P = STACK[0]!;
  const configure = (extra = '', settle = 120) => fs.writeFileSync(path.join(dir, 'config.toml'),
    `[watch]\nrepairSettleSecs = 3600\nrepairCooldownSecs = 3600\n${extra}\n[repairs]\nmergeWhenGreenSettleSecs = ${settle}\n`);
  const authorize = () => requestPrMerge(key(P.n), 'decision:merge', { authorized: true, method: 'merge', now: T0 });
  const recentRepair = () => writePr({ ...readPr(key(P.n))!, repairCooldown: { dispatchId: uuid('f'), endedAt: iso(T0) } });
  const feedback: Partial<PrEvidence> = { mergeStateStatus: 'CLEAN', review: {
    changesRequested: false, unresolvedThreads: 2, lastReviewAt: iso(T0), lastInlineCommentAt: iso(T0),
  } };

  it('uses the short settle and skips the cooldown for conflicts, showing the wait in tend and the record', () => {
    configure('', 30);
    standFresh(P);
    authorize();
    recentRepair();
    expect(repair(3, { now: T0 + 29_000 })).toBe(0);
    expect(readPr(key(P.n))?.repair).toMatchObject({ heldBy: 'settle', until: iso(T0 + 30_000), reason: expect.stringContaining('merge-when-green settle 0.5m') });
    expect(renderTend(buildTendReport())).toContain('merge-when-green settle 0.5m');
    expect(repair(3, { now: T0 + 30_000 })).toBe(1);
  });

  it('keeps the normal settle and cooldown without merge-when-green', () => {
    configure();
    standFresh(P);
    writePr({ ...readPr(key(P.n))!, repairCooldown: { dispatchId: uuid('f'), endedAt: iso(T0 + 3_500_000) } });
    expect(repair(3, { now: T0 + 120_000 })).toBe(0);
    expect(readPr(key(P.n))?.repair).toMatchObject({ heldBy: 'settle', until: iso(T0 + 3_600_000) });
    expect(repair(3, { now: T0 + 3_600_000 })).toBe(0);
    expect(readPr(key(P.n))?.repair).toMatchObject({ heldBy: 'cooldown', until: iso(T0 + 7_100_000) });
    expect(repair(3, { now: T0 + 7_100_000 })).toBe(1);
  });

  it('queues one repair after a burst of base changes settles', () => {
    configure();
    standFresh(P);
    authorize();
    for (const [offset, base, probe] of [[30_000, 'c', 99_000], [100_000, 'd', 199_000], [200_000, 'e', 319_000]] as const) {
      upsertPr(observed(P, { baseSha: sha(base), observedAt: iso(T0 + offset) }), P.owner);
      expect(repair(3, { now: T0 + probe })).toBe(0);
    }
    expect(repair(3, { now: T0 + 320_000 })).toBe(1);
    expect(repair(3, { now: T0 + 321_000 })).toBe(0);
    expect(queued()).toHaveLength(1);
  });

  it('restores the normal waits when the merge request is cleared', () => {
    configure();
    standFresh(P);
    authorize();
    recentRepair();
    expect(repair(3, { now: T0 + 119_000 })).toBe(0);
    expect(cancelPrMerge(key(P.n))).toBe(true);
    expect(repair(3, { now: T0 + 120_000 })).toBe(0);
    expect(readPr(key(P.n))?.repair?.until).toBe(iso(T0 + 3_600_000));
    writePr({ ...readPr(key(P.n))!, headSince: iso(T0 - 3_600_000), baseSince: iso(T0 - 3_600_000) });
    expect(repair(3, { now: T0 + 120_000 })).toBe(0);
    expect(readPr(key(P.n))?.repair?.heldBy).toBe('cooldown');
  });

  it.each([false, true])('repairs inline COMMENTED feedback with reviews disabled and autoRepair = %s', (autoRepair) => {
    configure(`reviews = false\nautoRepair = ${autoRepair}\n`);
    stand(P, feedback);
    authorize();
    recentRepair();
    expect(repair(3, { now: T0 + 119_000 })).toBe(0);
    stampRepairerBeat(T0 + 119_000);
    expect(humanPrAttention(readPr(key(P.n))!, 'pr:review', loadConfig(), true, T0 + 119_000)).toMatchObject({
      show: false, reason: expect.stringContaining('repair waits: merge-when-green settle 2m'),
    });
    expect(repair(3, { now: T0 + 120_000 })).toBe(1);
    expect(readPr(key(P.n))?.repair).toMatchObject({ kind: 'review', attempts: 1 });
    expect(queued()[0]?.brief).toContain('gh api --paginate repos/acme/web/pulls/1/comments');
  });

  it('also expedites submitted changes requests', () => {
    configure('reviews = false\n');
    stand(P, { ...feedback, review: { changesRequested: true, lastChangesRequestedAt: iso(T0) } });
    authorize();
    recentRepair();
    expect(repair(3, { now: T0 + 120_000 })).toBe(1);
    expect(readPr(key(P.n))?.repair?.kind).toBe('review');
  });

  it('queues the homebase#3463 CodeClaw COMMENTED review with two inline comments after two minutes', () => {
    configure('reviews = false\n');
    const at = Date.parse('2026-12-10T16:49:38Z');
    const ref = parsePrRef('https://github.com/base-research-ai/homebase/pull/3463')!;
    const view = { state: 'OPEN', isDraft: false, headRefOid: P.sha, headRefName: P.head, baseRefName: 'main',
      baseRefOid: sha('b'), mergeStateStatus: 'CLEAN', unresolvedThreads: 2, lastInlineCommentAt: iso(at),
      reviews: [{ author: { login: 'base-research-codeclaw[bot]' }, state: 'COMMENTED', submittedAt: iso(at) }] };
    doneDispatch(P.owner, [P.sha]);
    addWatch(ref.key, 'echo {}', { owner: `dispatch:${P.owner}` });
    upsertPr(prEvidence(ref, { ...view, reviews: [], unresolvedThreads: 0, lastInlineCommentAt: undefined }, iso(at - 3_600_000)), P.owner);
    upsertPr(prEvidence(ref, view, iso(at)), P.owner);
    requestPrMerge(ref.key, 'decision:b4d7a8d3', { authorized: true, method: 'merge', now: at });
    writePr({ ...readPr(ref.key)!, repairCooldown: { dispatchId: uuid('f'), endedAt: iso(at - 60_000) } });
    expect(readPr(ref.key)?.review?.changesRequested).toBe(false);
    expect(repair(3, { now: at + 119_000 })).toBe(0);
    expect(repair(3, { now: at + 120_000 })).toBe(1);
    expect(readPr(ref.key)?.repair).toMatchObject({ kind: 'review', status: 'repairing', attempts: 1 });
  });

  it.each([false, true])('respects watch.reviews = %s without a merge request', (reviews) => {
    configure(`reviews = ${reviews}\n`);
    stand(P, feedback);
    expect(repair(3, { now: T0 + 120_000 })).toBe(0);
    expect(repair(3, { now: T0 + 3_600_000 })).toBe(reviews ? 1 : 0);
  });

  it('ignores resolved inline comments and approval-only reviews', () => {
    configure('reviews = true\n');
    stand(P, { ...feedback, review: { ...feedback.review!, unresolvedThreads: 0 } });
    authorize();
    expect(repair()).toBe(0);
    upsertPr(observed(P, { mergeStateStatus: 'CLEAN', reviewDecision: 'APPROVED', review: { changesRequested: false, lastReviewAt: iso(T0) } }), P.owner);
    expect(repair()).toBe(0);
  });

  it.each(['conflict', 'review'] as const)('retains the active review draft and worker guards for %s', (kind) => {
    configure();
    stand(P, kind === 'review' ? feedback : {});
    authorize();
    const { item } = observeReviewRequest({ pr: { owner: 'acme', repo: 'web', number: P.n, url: observed(P).url,
      title: 'Change', author: 'author', headSha: P.sha }, round: { id: 'round', requestedAt: iso(T0) } });
    item.rounds[0]!.state = 'drafting';
    writeReview(item);
    expect(repair()).toBe(0);
    expect(readPr(key(P.n))?.repair).toMatchObject({ heldBy: 'review', attempts: 0 });
    item.rounds[0]!.state = 'drafted';
    writeReview(item);
    activeDispatch(uuid('e'), { prUrl: observed(P).url });
    expect(repair()).toBe(0);
    expect(readPr(key(P.n))?.repair?.heldBy).toBe('dispatch:eeeeeeee');
    appendStatus(uuid('e'), 'work', 'done', 'finished');
    expect(repair()).toBe(1);
  });

  it.each(['conflict', 'review'] as const)('retains both repair limits for %s', (kind) => {
    configure('maxRepairsPerPr = 1\nmaxRepairsWithoutProgress = 1\n');
    stand(P, kind === 'review' ? feedback : {});
    authorize();
    writePr({ ...readPr(key(P.n))!, repair: { headSha: P.sha, kind, attempts: 1, status: 'waiting' } });
    expect(repair()).toBe(0);
    expect(readPr(key(P.n))?.repair?.status).toBe('gave-up');
    writePr({ ...readPr(key(P.n))!, repair: undefined, repairStreak: { count: 1 } });
    expect(repair()).toBe(0);
    expect(readPr(key(P.n))?.repair).toMatchObject({ status: 'gave-up', reason: expect.stringContaining('no merge progress') });
  });

  it('keeps check-failure waits even with merge-when-green', () => {
    configure();
    standFresh(P);
    upsertPr(observed(P, { mergeStateStatus: 'BLOCKED', checks: { total: 1, passed: 0, pending: 0, failed: 1 },
      failingChecks: [{ name: 'test' }], observedAt: iso(T0) }), P.owner);
    authorize();
    expect(repair(3, { now: T0 + 120_000 })).toBe(0);
    expect(readPr(key(P.n))?.repair).toMatchObject({ kind: 'checks', heldBy: 'settle', until: iso(T0 + 3_600_000) });
    writePr({ ...readPr(key(P.n))!, repairCooldown: { dispatchId: uuid('f'), endedAt: iso(T0 + 3_500_000) } });
    expect(repair(3, { now: T0 + 3_600_000, readChecks: p => ({ headSha: p.headSha, checks: [{ name: 'test', outcome: 'failed' }] }) })).toBe(0);
    expect(readPr(key(P.n))?.repair).toMatchObject({ kind: 'checks', heldBy: 'cooldown' });
  });

  it('keeps conflict opt-outs and the cycle repair cap', () => {
    configure('conflicts = false\n');
    stand(P);
    authorize();
    expect(repair()).toBe(0);
    configure();
    expect(repair(0)).toBe(0);
    expect(queued()).toHaveLength(0);
    expect(repair(1)).toBe(1);
  });
});

describe('the per-PR repair cooldown', () => {
  const P = STACK[0]!;
  const end = later + 60_000;
  const configure = (extra = '') => fs.writeFileSync(path.join(dir, 'config.toml'), `[watch]\nrepairSettleSecs = 0\nrepairCooldownSecs = 120\n${extra}`);
  const finish = (head: string, at = end, verb: 'done' | 'failed' = 'done') => {
    const id = readPr(key(1))!.repair!.dispatchId!;
    expect(claimNext('chore')).toBe(id);
    mergeEvidence(id, 'chore', { commits: [`${head.slice(0, 7)} repair`] });
    appendStatus(id, 'chore', verb, 'repair ended', iso(at));
    fs.renameSync(path.join(laneDirs('chore').active, id), path.join(laneDirs('chore').done, id));
    upsertPr(observed(P, { headSha: head, observedAt: iso(at + 1_000) }), P.owner);
    upsertPr(observed(P, { headSha: head, observedAt: iso(at + 2_000) }), P.owner);
  };

  it('waits across head changes from the repair end, shows tend reason without attention, then queues at expiry', () => {
    configure();
    stand(P);
    expect(repair()).toBe(1);
    finish(sha('9'));
    stampRepairerBeat();
    expect(repair(3, { now: end + 119_000 })).toBe(0);
    expect(readPr(key(1))?.repairCooldown?.endedAt).toBe(iso(end));
    expect(readPr(key(1))?.repair).toMatchObject({ status: 'waiting', heldBy: 'cooldown', attempts: 0, until: iso(end + 120_000), reason: `cooldown until ${iso(end + 120_000)}` });
    const tend = buildTendReport();
    expect(renderTend(tend)).toContain(`cooldown until ${iso(end + 120_000)}`);
    expect(humanPrAttention(readPr(key(1))!, 'pr:conflict', loadConfig())).toEqual({ show: false, reason: `repair waits: cooldown until ${iso(end + 120_000)}` });
    expect(tend.attention.some((a) => a.key === key(1))).toBe(false);
    expect(listNotices()).toEqual([]);
    expect(repair(3, { now: end + 120_000 })).toBe(1);
  });

  it('watch release skips the window once; the next completed repair has its own cooldown', () => {
    configure('maxRepairsWithoutProgress = 10\n');
    stand(P);
    expect(repair()).toBe(1);
    finish(sha('9'));
    expect(repair(3, { now: end + 10_000 })).toBe(0);
    const out = spawnSync(process.execPath, [cli, 'watch', 'release', key(1)], { env: { ...process.env, LOBSTAH_HOME: dir }, encoding: 'utf8' });
    expect(out.status, out.stderr).toBe(0);
    expect(readPr(key(1))?.repairCooldown?.released).toBe(true);
    expect(repair(3, { now: end + 11_000 })).toBe(1);
    expect(readPr(key(1))?.repairCooldown?.released).toBeUndefined();
    finish(sha('9'), end + 12_000);
    expect(repair(3, { now: end + 13_000 })).toBe(0);
    expect(readPr(key(1))?.repair?.heldBy).toBe('cooldown');
  });

  it.each(['checks', 'review'] as const)('also measures a completed %s repair before a subsequent conflict', (kind) => {
    configure();
    const over = kind === 'checks'
      ? { mergeStateStatus: 'BLOCKED', checks: { total: 1, passed: 0, failed: 1, pending: 0 }, failingChecks: [{ name: 'test' }] }
      : { mergeStateStatus: 'CLEAN', review: { changesRequested: true } };
    stand(P, over);
    expect(repair(3, { readChecks: (p) => ({ headSha: p.headSha, checks: [{ name: 'test', outcome: 'failed' }] }) })).toBe(1);
    expect(readPr(key(1))?.repair?.kind).toBe(kind);
    finish(sha('9'));
    expect(repair(3, { now: end + 30_000 })).toBe(0);
    expect(readPr(key(1))?.repair?.heldBy).toBe('cooldown');
  });

  it('a failed repair also starts the cooldown', () => {
    configure();
    stand(P);
    expect(repair()).toBe(1);
    finish(sha('9'), end, 'failed');
    expect(repair(3, { now: end + 30_000 })).toBe(0);
    expect(readPr(key(1))?.repair?.heldBy).toBe('cooldown');
  });

  it('default zero changes no scheduling', () => {
    fs.writeFileSync(path.join(dir, 'config.toml'), '[watch]\nrepairSettleSecs = 0\n');
    stand(P);
    expect(repair()).toBe(1);
    finish(sha('9'));
    expect(repair(3, { now: end + 3_000 })).toBe(1);
  });

  it('hand-dispatched repairs ignore an active daemon cooldown', () => {
    configure();
    stand(P);
    expect(repair()).toBe(1);
    finish(sha('9'));
    expect(repair(3, { now: end + 10_000 })).toBe(0);
    expect(readPr(key(1))?.repair?.heldBy).toBe('cooldown');
    enqueue({ id: uuid('a'), repo: 'web', brief: 'repair by hand', pr: { url: observed(P).url } }, 'chore');
    expect(claimNext('chore')).toBe(uuid('a'));
  });

  it('recovers older repair history and honors a release before that recovery', () => {
    configure();
    stand(P);
    expect(repair()).toBe(1);
    finish(sha('9'));
    const { repairCooldown: _old, ...legacy } = readPr(key(1))!;
    writePr(legacy);
    expect(repair(3, { now: end + 10_000 })).toBe(0);
    expect(readPr(key(1))?.repairCooldown?.endedAt).toBe(iso(end));
    writePr(legacy);
    expect(resetRepairStreaks(key(1))).toEqual([key(1)]);
    expect(repair(3, { now: end + 11_000 })).toBe(1);
  });

  it('release bypasses neither settle time nor the per-head attempt cap', () => {
    configure('maxRepairsPerPr = 1\n');
    stand(P);
    expect(repair()).toBe(1);
    finish(P.sha);
    expect(resetRepairStreaks(key(1))).toEqual([key(1)]);
    expect(repair(3, { now: end + 10_000 })).toBe(0);
    expect(readPr(key(1))?.repair?.status).toBe('gave-up');
    fs.writeFileSync(path.join(dir, 'config.toml'), '[watch]\nrepairSettleSecs = 60\nrepairCooldownSecs = 120\n');
    upsertPr(observed(P, { headSha: sha('9'), observedAt: iso(end + 11_000) }), P.owner);
    expect(repair(3, { now: end + 20_000 })).toBe(0);
    expect(readPr(key(1))?.repair?.heldBy).toBe('settle');
  });

  it('the no-progress cap still applies after a cooldown expires', () => {
    configure('maxRepairsWithoutProgress = 1\n');
    stand(P);
    expect(repair()).toBe(1);
    finish(sha('9'));
    expect(repair(3, { now: end + 120_000 })).toBe(0);
    expect(readPr(key(1))?.repair).toMatchObject({ status: 'gave-up', reason: expect.stringContaining('no merge progress') });
  });
});

describe('the repair circuit breaker', () => {
  const P = STACK[0]!;
  const repairedAt = (head: string, at: number) => {
    const id = readPr(key(1))!.repair!.dispatchId!;
    mergeEvidence(id, 'chore', { commits: [`${head.slice(0, 7)} resolve conflicts`] });
    appendStatus(id, 'chore', 'done', 'repaired');
    upsertPr(observed(P, { headSha: head, observedAt: iso(at) }), P.owner);
    upsertPr(observed(P, { headSha: head, observedAt: iso(at + 1000) }), P.owner);
    return id;
  };
  const step = 7_200_000;

  it('stops after [watch].maxRepairsWithoutProgress repairs that left the PR conflicting, with attention and a notice', () => {
    stand(P);
    expect(repair()).toBe(1);
    repairedAt(sha('4'), T0 + 100_000);
    expect(repair(3, { now: later + step })).toBe(1);
    expect(readPr(key(1))?.repairStreak?.count).toBe(1);
    repairedAt(sha('5'), T0 + step + 100_000);
    expect(repair(3, { now: later + 2 * step })).toBe(0);
    expect(queued()).toHaveLength(2);
    const rec = readPr(key(1))!;
    expect(rec.repair).toMatchObject({ status: 'gave-up', kind: 'conflict' });
    expect(rec.repair?.reason).toContain('no merge progress after 2 repair(s) in a row ([watch].maxRepairsWithoutProgress = 2)');
    expect(listNotices(50).filter((n) => n.kind === 'repair-stopped')).toHaveLength(1);
    const tend = buildTendReport();
    expect(tend.attention.find((a) => a.kind === 'pr:conflict' && a.key === key(1))?.note ?? JSON.stringify(tend.attention)).toContain('no merge progress');
    expect(repair(3, { now: later + 2 * step + 60_000 })).toBe(0);
  });

  it.each(['lastChangesRequestedAt', 'lastInlineCommentAt'] as const)('new %s resets a stopped budget only once, including at the same head', (field) => {
    fs.writeFileSync(path.join(dir, 'config.toml'), '[watch]\nmaxRepairsWithoutProgress = 1\n');
    stand(P);
    expect(repair()).toBe(1);
    repairedAt(sha('4'), T0 + 100_000);
    expect(repair(3, { now: later + step })).toBe(0);
    const review = { changesRequested: true, [field]: iso(later + step) };
    upsertPr(observed(P, { headSha: sha('4'), review, observedAt: iso(later + step + 1000) }), P.owner);
    expect(readPr(key(1))?.repairStreak).toBeUndefined();
    expect(repair(3, { now: later + step + 2000 })).toBe(1);
    repairedAt(sha('5'), later + step + 3000);
    upsertPr(observed(P, { headSha: sha('5'), review, observedAt: iso(later + step + 4000) }), P.owner);
    expect(repair(3, { now: later + 2 * step })).toBe(0);
    expect(readPr(key(1))?.repair?.status).toBe('gave-up');
  });

  it('retains a live repair claim and does not charge its completion to new reviewer input', () => {
    fs.writeFileSync(path.join(dir, 'config.toml'), '[watch]\nmaxRepairsWithoutProgress = 1\n');
    stand(P);
    expect(repair()).toBe(1);
    const id = readPr(key(1))!.repair!.dispatchId!;
    upsertPr(observed(P, { review: { changesRequested: true, lastInlineCommentAt: iso(later) } }), P.owner);
    expect(readPr(key(1))?.repair).toMatchObject({ status: 'repairing', dispatchId: id, attempts: 0 });
    expect(readPr(key(1))?.repairStreak).toBeUndefined();
    expect(repair()).toBe(0);
    repairedAt(P.sha, later + 1000);
    expect(repair(3, { now: later + step })).toBe(1);
    expect(readPr(key(1))?.repairStreak?.count).toBe(0);
  });

  it('keeps reviewer timestamps through missing or older metadata without resetting a stop', () => {
    const review = { changesRequested: true, lastChangesRequestedAt: iso(T0), lastInlineCommentAt: iso(T0) };
    stand(P, { review });
    writePr({ ...readPr(key(1))!, repairStreak: { count: 2, stoppedHead: P.sha },
      repair: { headSha: P.sha, kind: 'review', attempts: 2, status: 'gave-up' } });
    for (const input of [{ changesRequested: true }, { ...review, lastInlineCommentAt: iso(T0 - 1000) }, review]) {
      upsertPr(observed(P, { review: input }), P.owner);
      expect(readPr(key(1))?.review).toMatchObject(review);
      expect(readPr(key(1))?.repairStreak?.count).toBe(2);
      expect(readPr(key(1))?.repair?.status).toBe('gave-up');
    }
  });

  it('new reviewer input lifts the per-head limit but keeps an ownership block', () => {
    stand(P);
    const stopped = { headSha: P.sha, kind: 'conflict' as const, attempts: 2, status: 'gave-up' as const };
    writePr({ ...readPr(key(1))!, repair: stopped });
    upsertPr(observed(P, { review: { changesRequested: true, lastChangesRequestedAt: iso(later) } }), P.owner);
    expect(readPr(key(1))?.repair).toBeUndefined();
    writePr({ ...readPr(key(1))!, repair: { ...stopped, status: 'blocked', reason: 'commit ownership unknown' } });
    upsertPr(observed(P, { review: { changesRequested: true, lastChangesRequestedAt: iso(later + 1000) } }), P.owner);
    expect(readPr(key(1))?.repair).toMatchObject({ status: 'blocked', reason: 'commit ownership unknown' });
  });

  it('raises a new alert and attention state if another review round stops at the same head', () => {
    fs.writeFileSync(path.join(dir, 'config.toml'), '[watch]\nmaxRepairsWithoutProgress = 1\n');
    stand(P);
    repair();
    repairedAt(P.sha, T0 + 100_000);
    expect(repair(3, { now: later + step })).toBe(0);
    const first = prStateHash(readPr(key(1))!);
    upsertPr(observed(P, { review: { changesRequested: true, lastInlineCommentAt: iso(later + step) },
      observedAt: iso(later + step + 1000) }), P.owner);
    expect(repair(3, { now: later + step + 2000 })).toBe(1);
    repairedAt(P.sha, later + step + 3000);
    expect(repair(3, { now: later + 2 * step })).toBe(0);
    expect(prStateHash(readPr(key(1))!)).not.toBe(first);
    expect(listNotices(50).filter((n) => n.kind === 'repair-stopped')).toHaveLength(2);
  });

  it('allows successive reviewer rounds while unchanged reviews and approvals keep the streak', () => {
    fs.writeFileSync(path.join(dir, 'config.toml'), '[watch]\nmaxRepairsWithoutProgress = 1\n');
    stand(P);
    expect(repair()).toBe(1);
    for (const [i, head] of ['4', '5', '6'].entries()) {
      repairedAt(sha(head), later + i * step);
      upsertPr(observed(P, { headSha: sha(head), review: { changesRequested: true,
        lastChangesRequestedAt: iso(later + i * step + 1000) }, observedAt: iso(later + i * step + 2000) }), P.owner);
      expect(repair(3, { now: later + (i + 1) * step })).toBe(1);
      expect(readPr(key(1))?.repairStreak?.count).toBe(0);
    }
    repairedAt(sha('7'), later + 4 * step);
    upsertPr(observed(P, { headSha: sha('7'), review: { changesRequested: false,
      lastReviewAt: iso(later + 4 * step), lastApprovalAt: iso(later + 4 * step) }, observedAt: iso(later + 4 * step) }), P.owner);
    expect(repair(3, { now: later + 5 * step })).toBe(0);
    expect(readPr(key(1))?.repair?.status).toBe('gave-up');
  });

  it('keeps a queued repair claim when a new observation changes its head', () => {
    stand(P);
    expect(repair()).toBe(1);
    const id = readPr(key(1))!.repair!.dispatchId!;
    upsertPr(observed(P, { headSha: sha('9'), observedAt: iso(later) }), P.owner);
    expect(repair(3, { now: later + step })).toBe(0);
    expect(queued()).toHaveLength(1);
    expect(readPr(key(1))?.repair?.reason).toContain(id.slice(0, 8));
  });

  it('keeps stopping a CI loop without new reviewer input', () => {
    const failure = { mergeStateStatus: 'CLEAN', checks: { total: 1, passed: 0, failed: 1, pending: 0 }, failingChecks: [{ name: 'test' }] };
    stand(P, failure);
    const run = (now: number) => repair(3, { now, readChecks: (pr) => ({ headSha: pr.headSha, checks: [{ name: 'test', outcome: 'failed' }] }) });
    expect(run(later)).toBe(1);
    repairedAt(sha('4'), T0 + 100_000);
    upsertPr(observed(P, { ...failure, headSha: sha('4'), observedAt: iso(T0 + 101_000) }), P.owner);
    expect(run(later + step)).toBe(1);
    repairedAt(sha('5'), later + step + 1000);
    upsertPr(observed(P, { ...failure, headSha: sha('5'), observedAt: iso(later + step + 2000) }), P.owner);
    expect(run(later + 2 * step)).toBe(0);
    expect(readPr(key(1))?.repair).toMatchObject({ status: 'gave-up', kind: 'checks' });
  });

  it('retries a failed stop alert, then sends no more alerts for that stop', () => {
    fs.writeFileSync(path.join(dir, 'config.toml'), '[watch]\nmaxRepairsWithoutProgress = 1\n');
    stand(P);
    repair();
    repairedAt(sha('4'), T0 + 100_000);
    const alertStopped = vi.fn().mockReturnValueOnce(false).mockReturnValue(true);
    for (let i = 0; i < 3; i++) repair(3, { now: later + step + i * 1000, alertStopped });
    expect(alertStopped).toHaveBeenCalledTimes(2);
    expect(alertStopped.mock.calls[0]![0].repair.reason).toContain('lobstah watch release');
    expect(readPr(key(1))?.repair?.alerted).toBe(true);
    expect(listNotices(50).filter((n) => n.kind === 'repair-stopped')).toHaveLength(1);
  });

  it.each(['reviewer', 'owner'])('posts a PR alert naming the %s with the recovery command', (who) => {
    stand(P);
    const run = vi.fn().mockReturnValueOnce({ status: 0, stdout: JSON.stringify({ author: { login: 'owner' }, reviewRequests: who === 'reviewer' ? [{ login: 'reviewer' }] : [] }) })
      .mockReturnValueOnce({ status: 0 });
    expect(alertRepairStopped({ ...readPr(key(1))!, repairStreak: { count: 2, stoppedHead: P.sha } }, run as unknown as typeof spawnSync)).toBe(true);
    const body = JSON.parse(run.mock.calls[1]![2].input).body;
    expect(body).toContain(`@${who}`);
    expect(body).toContain(`lobstah watch release ${key(1)}`);
    expect(body).toContain('by hand');
    expect(body.endsWith(hiddenMarker())).toBe(true);
  });

  it.each(['active', 'queued', 'same-branch'])('release cannot duplicate %s PR-bound work in another chain', (state) => {
    stand(P);
    writePr({ ...readPr(key(1))!, repairStreak: { count: 2, stoppedHead: P.sha },
      repair: { headSha: P.sha, kind: 'conflict', attempts: 0, status: 'gave-up' } });
    const id = uuid('e');
    enqueue({ id, repo: 'web', brief: 'manual repair', pr: { url: state === 'same-branch' ? observed(STACK[1]!).url : observed(P).url, headRefName: P.head } }, 'work');
    if (state === 'active') expect(claimNext('work')).toBe(id);
    const out = spawnSync(process.execPath, [cli, 'watch', 'release', key(1)], { env: { ...process.env, LOBSTAH_HOME: dir }, encoding: 'utf8' });
    expect(out.status, out.stderr).toBe(0);
    expect(out.stdout).toContain('repairsHeld:');
    expect(out.stdout).toContain(`dispatch ${id.slice(0, 8)}`);
    expect(repair()).toBe(0);
    expect(queued()).toHaveLength(0);
    expect(readPr(key(1))?.repair?.reason).toContain(id.slice(0, 8));
    appendStatus(id, 'work', 'done', 'manual repair finished');
    expect(repair()).toBe(1);
  });

  it('[watch].maxRepairsWithoutProgress sets the cap', () => {
    fs.writeFileSync(path.join(dir, 'config.toml'), '[watch]\nmaxRepairsWithoutProgress = 1\n');
    stand(P);
    expect(repair()).toBe(1);
    repairedAt(sha('4'), T0 + 100_000);
    expect(repair(3, { now: later + step })).toBe(0);
    expect(readPr(key(1))?.repair?.status).toBe('gave-up');
  });

  it('a push that is not the repair\'s resets the run; so does watch release after a stop', () => {
    stand(P);
    expect(repair()).toBe(1);
    const id = readPr(key(1))!.repair!.dispatchId!;
    mergeEvidence(id, 'chore', { commits: [`${sha('4').slice(0, 7)} resolve conflicts`] });
    appendStatus(id, 'chore', 'done', 'repaired');
    mergeEvidence(P.owner, 'work', { commits: [sha('6')] });
    upsertPr(observed(P, { headSha: sha('6'), observedAt: iso(T0 + 100_000) }), P.owner);
    upsertPr(observed(P, { headSha: sha('6'), observedAt: iso(T0 + 101_000) }), P.owner);
    expect(repair(3, { now: later + step })).toBe(1);
    expect(readPr(key(1))?.repairStreak?.count).toBe(0);

    repairedAt(sha('7'), T0 + step + 100_000);
    expect(repair(3, { now: later + 2 * step })).toBe(1);
    repairedAt(sha('8'), T0 + 2 * step + 100_000);
    expect(repair(3, { now: later + 3 * step })).toBe(0);
    expect(readPr(key(1))?.repair?.status).toBe('gave-up');
    const out = spawnSync(process.execPath, [cli, 'watch', 'release', key(1)], { env: { ...process.env, LOBSTAH_HOME: dir }, encoding: 'utf8' });
    expect(out.status, out.stderr).toBe(0);
    expect(out.stdout).toContain(`repairsResumed: ${key(1)}`);
    expect(readPr(key(1))?.repairStreak).toBeUndefined();
    expect(resetRepairStreaks(key(1))).toEqual([]);
    expect(repair(3, { now: later + 3 * step + 60_000 })).toBe(1);
  });

  it('a merge or close ends the run', () => {
    fs.writeFileSync(path.join(dir, 'config.toml'), '[watch]\nmaxRepairsWithoutProgress = 1\n');
    stand(P);
    expect(repair()).toBe(1);
    repairedAt(sha('4'), T0 + 100_000);
    expect(repair(3, { now: later + step })).toBe(0);
    expect(readPr(key(1))?.repairStreak).toBeDefined();
    upsertPr(observed(P, { headSha: sha('4'), state: 'MERGED', observedAt: iso(T0 + step + 200_000) }), P.owner);
    expect(readPr(key(1))?.repairStreak).toBeUndefined();
  });

  it('a conflict repair never starts within the settle time of an approval', () => {
    stand(P, { review: { changesRequested: false, lastApprovalAt: iso(later - 8_000) } });
    expect(repair()).toBe(0);
    expect(readPr(key(1))?.repair).toMatchObject({ status: 'waiting', heldBy: 'settle' });
    expect(readPr(key(1))?.repair?.reason).toContain('the PR was approved at');
    expect(repair(3, { now: later + 600_000 })).toBe(1);
  });
});

describe('repairing the bottom of a stack updates the PRs above it', () => {
  const [bottom, top] = [STACK[0]!, STACK[1]!];
  const trunk = () => fs.writeFileSync(path.join(dir, 'config.toml'), '[repos.web]\npath = "/w"\ntrunk = "main"\n');

  it('a two-PR stack whose bottom gets a merge repair: the brief merges the base into the top too, never force-pushing', () => {
    trunk();
    stand(bottom);
    stand(top, { mergeStateStatus: 'BEHIND' });
    expect(repair()).toBe(1);
    const brief = queued()[0]!.brief;
    expect(brief).toContain('Fetch origin/main and merge it into b1 with a merge commit');
    expect(brief).toContain('Push only to the existing branch b1 and the branches of the PRs stacked on it named below.');
    expect(brief).toContain('PRs are stacked on this PR: #2 (https://github.com/acme/web/pull/2, branch b2 on b1).');
    expect(brief).toContain('merge its updated base into it with a merge commit (`git merge origin/<its base>`), and push with a normal push. Never force-push.');
    expect(brief).not.toContain('--force-with-lease');
    expect(brief).toContain('lobstah repairs a conflicting PR as its own repair');
  });

  it('a stacked bottom repaired by rebase: the PRs above rebase with a lease', () => {
    stand(top);
    stand(STACK[2]!, { mergeStateStatus: 'BEHIND' });
    expect(repair()).toBe(1);
    const brief = queued()[0]!.brief;
    expect(brief).toContain('PRs are stacked on this PR: #3 (');
    expect(brief).toContain('git rebase --onto origin/<its base>');
    expect(brief).toContain('--force-with-lease=<its branch>:<its head you started from>');
  });

  it('a conflict in the top PR becomes that PR\'s own repair, after the bottom\'s', () => {
    trunk();
    stand(bottom);
    stand(top);
    expect(repair()).toBe(1);
    const bottomRepair = readPr(key(1))!.repair!.dispatchId!;
    expect(readPr(key(2))?.repair).toMatchObject({ status: 'waiting', heldBy: 'stack' });
    appendStatus(bottomRepair, 'chore', 'done', 'merged main; #2 conflicts, left for its own repair');
    expect(repair(3, { now: later + 600_000 })).toBe(1);
    const topRepair = queued().find((d) => d.followUp === top.owner)!;
    expect(topRepair.pr?.url).toBe('https://github.com/acme/web/pull/2');
    expect(readPr(key(2))?.repair).toMatchObject({ status: 'repairing', kind: 'conflict' });
    expect(topRepair.brief).toContain('This PR is stacked on its base branch b1.');
  });
});

describe('brief hooks', () => {
  it("a conflict repair's brief ends with the repo's conflict hook, then its all hook", () => {
    fs.writeFileSync(path.join(dir, 'config.toml'), '[repos.web]\npath = "/w"\n[repos.web.hooks.brief]\nconflict = "Run the conflict refresh."\nall = "Run /pr-refresh."\nchecks = "not this one"\n');
    stand(STACK[0]!);
    expect(repair()).toBe(1);
    const [chore] = queued();
    expect(chore!.brief.endsWith('\n\nRun the conflict refresh.\n\nRun /pr-refresh.')).toBe(true);
    expect(chore!.brief).not.toContain('not this one');
  });
});

describe('a live worker holds the branch', () => {
  it('a trap with a claimed dispatch has the head branch checked out: no repair, and the record says who holds it', () => {
    stand(STACK[0]!);
    trap('t1', 'brave-otter', checkout('wt-trap', 'b1'), uuid('a'));
    expect(repair()).toBe(0);
    expect(queued()).toHaveLength(0);
    expect(readPr(key(1))?.repair).toMatchObject({ status: 'waiting', heldBy: 'wt:brave-otter', attempts: 0 });
    expect(readPr(key(1))?.repair?.reason).toContain('has b1 checked out');
  });

  it('a worker whose branch tracks the head branch holds it; one in another forge repo does not', () => {
    stand(STACK[0]!);
    const repo = (name: string, origin: string): string => {
      const wt = path.join(dir, name);
      fs.mkdirSync(wt);
      const git = (...args: string[]) => {
        const res = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: wt, encoding: 'utf8' });
        expect(res.status, res.stderr).toBe(0);
      };
      git('init', '-q');
      git('checkout', '-q', '-b', 'local-work');
      git('commit', '-q', '--allow-empty', '-m', 'start');
      git('remote', 'add', 'origin', origin);
      git('update-ref', 'refs/remotes/origin/b1', 'HEAD');
      git('branch', '-q', '--set-upstream-to=origin/b1');
      return wt;
    };
    trap('t3', 'quiet-crab', repo('wt-other', 'https://github.com/other/web.git'), uuid('7'));
    expect(repair()).toBe(1);
    appendStatus(readPr(key(1))!.repair!.dispatchId!, 'chore', 'done', 'repaired');
    upsertPr(observed(STACK[0]!, { observedAt: iso(T0) }), STACK[0]!.owner);
    trap('t4', 'slow-gull', repo('wt-same', 'git@github.com:acme/web.git'), uuid('8'));
    expect(repair()).toBe(0);
    expect(readPr(key(1))?.repair).toMatchObject({ status: 'waiting', heldBy: 'wt:slow-gull', attempts: 1 });
    expect(readPr(key(1))?.repair?.reason).toContain('tracks origin/b1');
  });

  it('a signed-on trap between catches still holds the branch its worktree has checked out', () => {
    stand(STACK[0]!);
    trap('t1', 'brave-otter', checkout('wt-trap', 'b1'), uuid('a'));
    appendStatus(uuid('a'), 'work', 'done', 'finished');
    expect(repair()).toBe(0);
    expect(readPr(key(1))?.repair).toMatchObject({ status: 'waiting', heldBy: 'wt:brave-otter' });
    expect(readPr(key(1))?.repair?.reason).toBe('wt:brave-otter has b1 checked out');
  });

  it('a signed-on trap between catches on another branch holds nothing', () => {
    stand(STACK[0]!);
    trap('t1', 'brave-otter', checkout('wt-trap', 'lobstah/soak-t1'), uuid('a'));
    appendStatus(uuid('a'), 'work', 'done', 'finished');
    expect(repair()).toBe(1);
  });
  it('a live dispatch holds the base PR of a stack of three: no repair for the two PRs above it', () => {
    for (const p of STACK) stand(p);
    activeDispatch(uuid('b'));
    recordPush(uuid('b'), 'work', ['b1'], iso(T0));
    expect(repair()).toBe(0);
    expect(queued()).toHaveLength(0);
    for (const n of [2, 3]) {
      expect(readPr(key(n))?.repair).toMatchObject({ status: 'waiting', heldBy: 'dispatch:bbbbbbbb' });
      expect(readPr(key(n))?.repair?.reason).toContain('pushed b1');
      expect(readPr(key(n))?.repair?.reason).toContain('#1 is below this PR');
    }
    expect(readPr(key(1))?.repair?.status).toBe('waiting');
  });

  it('the same stack with no live worker: the bottom is repaired, and the PRs above wait for it (it updates them)', () => {
    for (const p of STACK) stand(p);
    expect(repair()).toBe(1);
    expect(queued().map((d) => d.followUp)).toEqual([STACK[0]!.owner]);
    expect(queued()[0]!.brief).toMatch(/PRs are stacked on this PR: #2 \(.*\), #3 \(/);
    for (const n of [2, 3]) {
      expect(readPr(key(n))?.repair).toMatchObject({ status: 'waiting', heldBy: 'stack' });
      expect(readPr(key(n))?.repair?.reason).toContain('a repair of #');
    }
  });

  it('a worker on a PR above does not hold the PR below it', () => {
    for (const p of STACK) stand(p);
    activeDispatch(uuid('c'), { prUrl: 'https://github.com/acme/web/pull/3' });
    expect(repair()).toBe(1);
    expect(readPr(key(1))?.repair?.status).toBe('repairing');
    const brief = queued()[0]!.brief;
    expect(brief).toContain('PRs are stacked on this PR: #2 (');
    expect(brief).not.toContain('#3 (');
    expect(readPr(key(2))?.repair).toMatchObject({ status: 'waiting', heldBy: 'stack' });
    expect(readPr(key(3))?.repair).toMatchObject({ status: 'waiting', heldBy: 'dispatch:cccccccc' });
    expect(readPr(key(3))?.repair?.reason).toContain('works on this PR');
  });

  it('after the hold ends, the repair is queued', () => {
    stand(STACK[0]!);
    activeDispatch(uuid('d'));
    recordPush(uuid('d'), 'work', ['b1'], iso(T0));
    expect(repair()).toBe(0);
    appendStatus(uuid('d'), 'work', 'done', 'pushed');
    expect(repair()).toBe(1);
    expect(readPr(key(1))?.repair).toMatchObject({ status: 'repairing', attempts: 1 });
  });
});

describe('a trap told to work on the PR holds it', () => {
  it("its current dispatch's inbox names the PR: no repair", () => {
    stand(STACK[0]!);
    trap('t1', 'crisp-crab', checkout('wt-trap', 'lobstah/soak-t1'), uuid('a'));
    sendMessage(uuid('a'), 'work', 'Also rebase https://github.com/acme/web/pull/1 onto main.', 'helm');
    expect(repair()).toBe(0);
    expect(readPr(key(1))?.repair).toMatchObject({ status: 'waiting', heldBy: 'wt:crisp-crab' });
    expect(readPr(key(1))?.repair?.reason).toContain('was told to work on this PR');
  });

  it("its current dispatch's brief names the PR as owner/repo#n: no repair; another PR's number does not count", () => {
    stand(STACK[0]!);
    trap('t1', 'crisp-crab', checkout('wt-trap', 'lobstah/soak-t1'), uuid('a'));
    const file = path.join(laneDirs('work').active, uuid('a'), 'descriptor.json');
    fs.writeFileSync(file, JSON.stringify({ id: uuid('a'), repo: 'web', brief: 'Rebase acme/web#11 onto main.' } satisfies Descriptor));
    expect(repair()).toBe(1);
    appendStatus(readPr(key(1))!.repair!.dispatchId!, 'chore', 'done', 'repaired');
    upsertPr(observed(STACK[0]!, { observedAt: iso(T0) }), STACK[0]!.owner);
    fs.writeFileSync(file, JSON.stringify({ id: uuid('a'), repo: 'web', brief: 'Rebase acme/web#1 onto main.' } satisfies Descriptor));
    expect(repair()).toBe(0);
    expect(readPr(key(1))?.repair?.heldBy).toBe('wt:crisp-crab');
  });

  it('a message sent to the trap itself in the last day names the PR, between catches too; an older one does not', () => {
    stand(STACK[0]!);
    trap('t1', 'crisp-crab', checkout('wt-trap', 'lobstah/soak-t1'), uuid('a'));
    appendStatus(uuid('a'), 'work', 'done', 'finished');
    sendMessage('trap-t1', 'work', JSON.stringify({ from: 'helm', at: iso(Date.now() - 2 * 86_400_000), text: 'rebase acme/web#1' }), 'helm');
    expect(repair()).toBe(1);
    appendStatus(readPr(key(1))!.repair!.dispatchId!, 'chore', 'done', 'repaired');
    upsertPr(observed(STACK[0]!, { observedAt: iso(T0) }), STACK[0]!.owner);
    sendTrapMessage('t1', 'helm', 'Please rebase https://github.com/acme/web/pull/1 now.');
    expect(repair()).toBe(0);
    expect(readPr(key(1))?.repair).toMatchObject({ status: 'waiting', heldBy: 'wt:crisp-crab', reason: 'wt:crisp-crab was told to work on this PR' });
  });
});

describe('the settle time', () => {
  it('the head moved 60 seconds ago: no repair; after the settle time with no change: repair', () => {
    const p = STACK[0]!;
    doneDispatch(p.owner, [p.sha, sha('4')]);
    addWatch(key(1), 'echo {}', { owner: `dispatch:${p.owner}` });
    upsertPr(observed(p, { headSha: sha('4'), observedAt: iso(T0 - 3_600_000) }), p.owner);
    upsertPr(observed(p, { observedAt: iso(T0 - 60_000) }), p.owner);
    upsertPr(observed(p, { observedAt: iso(T0) }), p.owner);
    expect(readPr(key(1))?.headSince).toBe(iso(T0 - 60_000));
    expect(deliverPrRepairs(() => {}, 3, { now: T0 })).toBe(0);
    expect(readPr(key(1))?.repair).toMatchObject({ status: 'waiting', heldBy: 'settle', until: iso(T0 - 60_000 + 600_000) });
    expect(deliverPrRepairs(() => {}, 3, { now: T0 + 540_001 })).toBe(1);
  });

  it('a base head that moved restarts the settle time', () => {
    const p = STACK[1]!;
    stand(p);
    upsertPr(observed(p, { baseSha: sha('c'), observedAt: iso(later - 30_000) }), p.owner);
    expect(repair()).toBe(0);
    expect(readPr(key(2))?.repair?.until).toBe(iso(later - 30_000 + 600_000));
  });

  it('[watch].repairSettleSecs sets the settle time', () => {
    fs.writeFileSync(path.join(dir, 'config.toml'), '[watch]\nrepairSettleSecs = 30\n');
    standFresh(STACK[0]!);
    expect(deliverPrRepairs(() => {}, 3, { now: T0 + 10_000 })).toBe(0);
    expect(deliverPrRepairs(() => {}, 3, { now: T0 + 31_000 })).toBe(1);
  });
});

describe('a checks repair looks again', () => {
  const failing = { mergeStateStatus: 'BLOCKED', checks: { total: 1, passed: 0, failed: 1, pending: 0 }, failingChecks: [{ name: 'test' }] };
  const latest = (outcome: 'failed' | 'passed' | 'pending') => (p: PrRecord): LatestChecks => ({ headSha: p.headSha, checks: [{ name: 'test', outcome }] });

  it('the latest run is in progress: no repair', () => {
    stand(STACK[0]!, failing);
    expect(repair(3, { readChecks: latest('pending') })).toBe(0);
    expect(readPr(key(1))?.repair).toMatchObject({ status: 'waiting', heldBy: 'checks', reason: 'the latest run of test is in progress' });
  });

  it('the latest run passes: no repair', () => {
    stand(STACK[0]!, failing);
    expect(repair(3, { readChecks: latest('passed') })).toBe(0);
    expect(readPr(key(1))?.repair).toMatchObject({ status: 'waiting', reason: 'the latest run of test passed' });
  });

  it('the latest run still fails: repair', () => {
    stand(STACK[0]!, failing);
    expect(repair(3, { readChecks: latest('failed') })).toBe(1);
    expect(readPr(key(1))?.repair).toMatchObject({ status: 'repairing', kind: 'checks', attempts: 1 });
  });
});

describe('holds on the watch', () => {
  it('the helm cancels a repair: no second repair for the same PR until watch release', () => {
    stand(STACK[0]!);
    expect(repair()).toBe(1);
    const first = readPr(key(1))!.repair!.dispatchId!;
    expect(holdCancelledRepair(first)).toEqual([key(1)]);
    expect(cancelQueued(first, 'chore')).toBe(true);
    upsertPr(observed(STACK[0]!, { observedAt: iso(later) }), STACK[0]!.owner);
    expect(repair()).toBe(0);
    expect(readPr(key(1))?.repair).toMatchObject({ status: 'waiting', heldBy: 'helm', attempts: 1 });
    expect(readPr(key(1))?.repair?.reason).toContain(`the helm cancelled repair ${first.slice(0, 8)}`);
    expect(repair()).toBe(0);
    releaseHeldWatches(key(1));
    expect(repair()).toBe(1);
    expect(readPr(key(1))?.repair).toMatchObject({ status: 'repairing', attempts: 2 });
  });

  it('watch hold --for holds, and the hold ends when the dispatch ends', () => {
    stand(STACK[0]!);
    const holder = uuid('e');
    activeDispatch(holder);
    const out = spawnSync(process.execPath, [cli, 'watch', 'hold', 'acme/web#1', '--for', holder], {
      env: { ...process.env, LOBSTAH_HOME: dir },
      encoding: 'utf8',
    });
    expect(out.status).toBe(0);
    expect(readWatch(key(1))).toMatchObject({ heldFor: holder, heldReason: 'held for dispatch eeeeeeee', heldBy: 'dispatch:eeeeeeee' });
    const removedReason = spawnSync(process.execPath, [cli, 'watch', 'hold', 'acme/web#1', '--reason', 'custom'], {
      env: { ...process.env, LOBSTAH_HOME: dir }, encoding: 'utf8',
    });
    expect(removedReason.status).toBe(2);
    expect(removedReason.stdout).toContain('unknown flag --reason');
    expect(repair()).toBe(0);
    expect(readPr(key(1))?.repair).toMatchObject({ status: 'waiting', heldBy: 'dispatch:eeeeeeee' });
    appendStatus(holder, 'work', 'done', 'finished');
    expect(repair()).toBe(1);
    expect(readWatch(key(1))?.heldAt).toBeUndefined();
  });

  it('a wait does not raise the attempt count', () => {
    fs.writeFileSync(path.join(dir, 'config.toml'), '[watch]\nmaxRepairsPerPr = 1\n');
    standFresh(STACK[0]!);
    for (const at of [T0 + 1_000, T0 + 2_000, T0 + 3_000]) expect(deliverPrRepairs(() => {}, 3, { now: at })).toBe(0);
    expect(readPr(key(1))?.repair).toMatchObject({ status: 'waiting', attempts: 0 });
    expect(repair()).toBe(1);
    expect(readPr(key(1))?.repair).toMatchObject({ status: 'repairing', attempts: 1, maxAttempts: 1 });
  });

  it('man tend shows a waiting repair and raises no attention item for it', () => {
    stand(STACK[0]!);
    trap('t1', 'brave-otter', checkout('wt-trap', 'b1'), uuid('a'));
    stampRepairerBeat();
    repair();
    const report = buildTendReport();
    expect(report.repairsWaiting).toEqual([expect.objectContaining({ key: key(1), kind: 'conflict', heldBy: 'wt:brave-otter' })]);
    expect(renderTend(report)).toContain('repairs waiting');
    expect(report.attention.some((a) => a.kind === 'pr:conflict')).toBe(false);
  });
});

describe('pushes lobstah sees', () => {
  it('reads the branches of a git push command', () => {
    expect(gitPushTargets('npm test')).toBeUndefined();
    expect(gitPushTargets('git push')).toEqual(['HEAD']);
    expect(gitPushTargets('git push -u origin feature')).toEqual(['feature']);
    expect(gitPushTargets('git push --force-with-lease origin HEAD:refs/heads/stack-child')).toEqual(['stack-child']);
    expect(gitPushTargets('cd x && git -C y push -o ci.skip origin a +b:c; echo ok')).toEqual(['a', 'c']);
  });

  it('a trap beat records a push on its catch', () => {
    const wt = checkout('wt-beat', 'b2');
    fs.writeFileSync(path.join(wt, '.lobstah-trap'), JSON.stringify({ trapId: 't2' }));
    trap('t2', 'calm-heron', wt, uuid('f'));
    beatTrap({ cwd: wt, sessionId: 's1', toolName: 'Bash', toolInput: { command: 'git push origin HEAD' }, now: later });
    expect(readEvidence(uuid('f'), 'work').pushes).toEqual([{ branch: 'b2', at: iso(later) }]);
  });

  it('a headless worker push reaches the event stream as branch names only', () => {
    const events: Array<{ type: string; data?: Record<string, unknown> }> = [];
    pumpClaudeMessage(
      { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: 'git push origin HEAD:b3 --token=secret' } }] } },
      (e) => events.push(e),
      () => {},
    );
    expect(events[0]?.data).toMatchObject({ name: 'Bash', pushes: ['b3'] });
    expect(JSON.stringify(events)).not.toContain('secret');
  });
});
