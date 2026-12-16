import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { addWatch, appendStatus, appendWatchEvents, claimBait, daemonSkip, enqueue, ensureLayout, laneDirs, listTraps, mergeEvidence, readEvidence, readPr, readTrap, slotUsage, upsertPr, writePr } from '@lobstah/core';
import type { Descriptor, PrEvidence, PrRecord } from '@lobstah/core';
import { branchOwnership, repairBrief, prEvidence, parsePrRef, prBadge } from '@lobstah/core';
import { tick } from '@lobstah/supervisor';
import { deliverDispatchOwned } from '../../pick/src/loops/watch.js';
import { deliverPrRepairs, stampRepairerBeat } from '../src/pr-repair.js';
import { observeDispatchPrWatches } from '../src/pr-watch.js';
import { removeTempDir } from '../../../test/temp-dir.js';

const OWNER = '11111111-1111-1111-1111-111111111111';
const SHA = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const URL = 'https://github.com/acme/web/pull/17';
const KEY = 'pr:acme/web#17';
const SETTLED = '[watch]\nrepairSettleSecs = 0\n';
const stillFailing = { readChecks: (p: PrRecord) => ({ headSha: p.headSha, checks: (p.failingChecks ?? []).map((c) => ({ name: c.name, outcome: 'failed' as const })) }) };
let dir: string;

const pr = (over: Partial<PrEvidence> = {}): PrEvidence => ({
  url: URL,
  number: 17,
  state: 'OPEN',
  draft: false,
  reviewDecision: '',
  mergeStateStatus: 'DIRTY',
  headSha: SHA,
  baseRefName: 'stack-parent',
  headRefName: 'stack-child',
  checks: { total: 1, passed: 1, failed: 0, pending: 0 },
  observedAt: new Date().toISOString(),
  ...over,
});

function owner(): void {
  const done = path.join(laneDirs('work').done, OWNER);
  fs.mkdirSync(done, { recursive: true });
  fs.writeFileSync(path.join(done, 'descriptor.json'), JSON.stringify({ id: OWNER, repo: 'web', brief: 'make PR' } satisfies Descriptor));
  appendStatus(OWNER, 'work', 'done', 'PR sent');
  mergeEvidence(OWNER, 'work', { commits: [SHA], deliveredTo: 'wt:gone' });
  addWatch(KEY, 'echo {}', { owner: `dispatch:${OWNER}` });
}

function queued(): Descriptor[] {
  return (['work', 'chore'] as const).flatMap((lane) => fs
    .readdirSync(laneDirs(lane).queue)
    .filter((f) => f.endsWith('.json'))
    .map((f) => JSON.parse(fs.readFileSync(path.join(laneDirs(lane).queue, f), 'utf8')) as Descriptor));
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lobstah-pr-repair-'));
  process.env.LOBSTAH_HOME = dir;
  ensureLayout();
  fs.writeFileSync(path.join(dir, 'config.toml'), SETTLED);
  owner();
});
afterEach(() => {
  delete process.env.LOBSTAH_HOME;
  removeTempDir(dir);
});

describe('PR watch repairs', () => {
  it('starts one repair from the daemon with no pickup configured, after the first-observation baseline', () => {
    upsertPr(pr(), OWNER);
    const daemonTick = () =>
      tick(() => {}, {
        prWatches: (now, log) => {
          deliverPrRepairs(log, 3);
          stampRepairerBeat(now);
        },
        spawnRunner: () => {},
      });
    daemonTick();
    expect(readPr(KEY)?.repair).toBeUndefined();
    upsertPr(pr(), OWNER);
    daemonTick();
    const id = readPr(KEY)?.repair?.dispatchId;
    expect(id).toBeTruthy();
    expect(fs.existsSync(path.join(laneDirs('chore').active, id!, 'descriptor.json'))).toBe(true);
    daemonTick();
    expect(readPr(KEY)?.repair?.dispatchId).toBe(id);
  });

  it.skipIf(process.platform === 'win32')('the daemon observes and repairs a PR without pickup or a helm', () => {
    const bin = path.join(dir, 'bin');
    fs.mkdirSync(bin);
    const gh = path.join(bin, 'gh');
    const view = {
      state: 'OPEN',
      isDraft: false,
      headRefOid: SHA,
      baseRefName: 'main',
      headRefName: 'feature',
      mergeStateStatus: 'DIRTY',
      reviewDecision: '',
      statusCheckRollup: [],
    };
    fs.writeFileSync(
      gh,
      `#!/bin/sh\nif [ "$1" = "pr" ]; then echo '${JSON.stringify(view)}'; else echo '{"data":{"repository":{"pullRequest":{"reviewThreads":{"nodes":[]}}}}}'; fi\n`,
    );
    fs.chmodSync(gh, 0o755);
    const oldPath = process.env.PATH;
    process.env.PATH = `${bin}:${oldPath}`;
    try {
      let now = Date.now();
      const daemonTick = () =>
        tick(() => {}, {
          now: () => now,
          prWatches: (at, log) => {
            observeDispatchPrWatches(45, at);
            deliverPrRepairs(log, 3);
            stampRepairerBeat(at);
          },
          spawnRunner: () => {},
        });
      daemonTick();
      expect(readPr(KEY)?.observations).toBe(1);
      expect(readPr(KEY)?.repair).toBeUndefined();
      now += 46_000;
      daemonTick();
      expect(readPr(KEY)?.observations).toBe(2);
      expect(readPr(KEY)?.repair?.status).toBe('repairing');
    } finally {
      process.env.PATH = oldPath;
    }
  });

  it('two repairer processes claim only one follow-up', async () => {
    upsertPr(pr(), OWNER);
    upsertPr(pr(), OWNER);
    const moduleUrl = pathToFileURL(path.resolve('apps/cli/dist/pr-repair.js')).href;
    const code = `import { deliverPrRepairs } from ${JSON.stringify(moduleUrl)}; deliverPrRepairs(() => {}, 3);`;
    const run = () =>
      new Promise<number>((resolve, reject) => {
        const child = spawn(process.execPath, ['--input-type=module', '-e', code], { env: { ...process.env, LOBSTAH_HOME: dir } });
        child.once('error', reject);
        child.once('exit', (status) => resolve(status ?? -1));
      });
    expect(await Promise.all([run(), run()])).toEqual([0, 0]);
    expect(queued()).toHaveLength(1);
    expect(readPr(KEY)?.repair?.dispatchId).toBe(queued()[0]?.id);
  });

  it('pickup and the daemon do not start two repairs or spend the generic fork cap twice', () => {
    upsertPr(pr(), OWNER);
    upsertPr(pr(), OWNER);
    expect(deliverPrRepairs(() => {}, 1)).toBe(1);
    const OTHER = '22222222-2222-2222-2222-222222222222';
    const done = path.join(laneDirs('work').done, OTHER);
    fs.mkdirSync(done, { recursive: true });
    fs.writeFileSync(path.join(done, 'descriptor.json'), JSON.stringify({ id: OTHER, repo: 'web', brief: 'watch' } satisfies Descriptor));
    appendStatus(OTHER, 'work', 'done', 'watched');
    addWatch('ci:other', 'echo {}', { owner: `dispatch:${OTHER}` });
    appendWatchEvents('ci:other', [{ seq: 1, summary: 'failed', at: new Date().toISOString() }]);
    deliverDispatchOwned(() => {}, 1);
    expect(queued()).toHaveLength(2);
    expect(deliverPrRepairs(() => {}, 1)).toBe(0);
    expect(queued()).toHaveLength(2);
  });

  it('addresses a repair to its signed-on trap even when the trap has not parked', () => {
    const trap = {
      trapId: 'gone',
      worktree: '/tmp/gone',
      cwd: '/tmp/gone',
      harness: 'codex',
      sessionId: 'session',
      signedOnAt: new Date().toISOString(),
      heartbeatAt: new Date().toISOString(),
    };
    fs.writeFileSync(path.join(dir, 'soaking', 'gone.json'), JSON.stringify(trap));
    upsertPr(pr(), OWNER);
    upsertPr(pr(), OWNER);
    expect(deliverPrRepairs(() => {}, 3)).toBe(1);
    expect(queued()[0]?.for).toBe('wt:gone');
    expect(queued()[0]?.systemRepair?.trapWaitUntil).toBeTruthy();
    const caught = claimBait(readTrap('gone')!);
    expect(caught).toMatchObject({ lane: 'chore', descriptor: { pr: { url: URL } } });
    expect(readEvidence(caught!.id, 'chore').deliveredTo).toBe('wt:gone');
  });

  it('waits for a busy trap, then releases only the daemon repair as a headless chore', () => {
    const now = Date.now();
    const busy = '33333333-3333-3333-3333-333333333333';
    const active = path.join(laneDirs('work').active, busy);
    fs.mkdirSync(active, { recursive: true });
    fs.writeFileSync(path.join(active, 'descriptor.json'), JSON.stringify({ id: busy, repo: 'web', brief: 'person task' } satisfies Descriptor));
    appendStatus(busy, 'work', 'working', 'busy');
    fs.writeFileSync(path.join(dir, 'soaking', 'gone.json'), JSON.stringify({
      trapId: 'gone', worktree: '/tmp/gone', cwd: '/tmp/gone', harness: 'codex',
      sessionId: 'session', claimed: busy, signedOnAt: new Date(now).toISOString(), heartbeatAt: new Date(now).toISOString(),
    }));
    fs.writeFileSync(path.join(dir, 'config.toml'), `${SETTLED}repairTrapWaitSecs = 2\n`);
    upsertPr(pr(), OWNER);
    upsertPr(pr(), OWNER);
    const queuedAt = Date.now() + 10;
    expect(deliverPrRepairs(() => {}, 3, { now: queuedAt })).toBe(1);
    const repair = queued().find((d) => d.systemRepair)!;
    expect(repair.for).toBe('wt:gone');
    expect(claimBait(readTrap('gone')!)).toBeNull();
    expect(deliverPrRepairs(() => {}, 3, { now: queuedAt + 1_000 })).toBe(0);
    expect(queued().find((d) => d.id === repair.id)?.for).toBe('wt:gone');
    expect(deliverPrRepairs(() => {}, 3, { now: queuedAt + 2_001 })).toBe(0);
    expect(queued().find((d) => d.id === repair.id)?.for).toBeUndefined();
    expect(queued().find((d) => d.id === repair.id)?.systemRepair).toEqual({});
    expect(readPr(KEY)?.repair?.dispatchId).toBe(repair.id);
    enqueue({ id: 'person', repo: 'web', brief: 'person task', for: 'wt:gone' });
    expect(daemonSkip(listTraps(), 0, now + 10_000)(queued().find((d) => d.id === 'person')!)).toBe(true);
  });

  it('serializes headless repairs against choreConcurrent, not maxConcurrent', () => {
    fs.writeFileSync(path.join(dir, 'config.toml'), `${SETTLED}[limits]\nmaxConcurrent = 0\nchoreConcurrent = 1\n`);
    for (const id of ['repair-one', 'repair-two']) enqueue({
      id, repo: 'web', brief: 'repair existing PR', pr: { url: URL, headRefName: 'stack-child' },
      systemRepair: {},
    }, 'chore');
    tick(() => {}, { spawnRunner: () => {} });
    expect(slotUsage('work').headless).toBe(0);
    expect(slotUsage('chore').headless).toBe(1);
    expect(fs.readdirSync(laneDirs('chore').queue).filter((f) => f.endsWith('.json'))).toHaveLength(1);
    tick(() => {}, { spawnRunner: () => {} });
    expect(slotUsage('chore').headless).toBe(1);
  });

  it('does not repair a first observation, then follows up a conflict against the PR base', () => {
    upsertPr(pr(), OWNER);
    expect(deliverPrRepairs(() => {}, 3)).toBe(0);
    expect(queued()).toHaveLength(0);
    upsertPr(pr(), OWNER);
    expect(deliverPrRepairs(() => {}, 3)).toBe(1);
    const dispatch = queued()[0]!;
    expect(dispatch.followUp).toBe(OWNER);
    expect(readEvidence(dispatch.id, 'chore').prUrl).toBe(URL);
    expect(dispatch.brief).toContain('base branch stack-parent');
    expect(dispatch.brief).toContain('Push only to the existing branch stack-child.');
    expect(dispatch.pr).toEqual({ url: URL, headRefName: 'stack-child', headSha: SHA });
    expect(readPr(KEY)?.repair).toMatchObject({
      kind: 'conflict',
      status: 'repairing',
      attempts: 1,
      maxAttempts: 2,
      dispatchId: dispatch.id,
    });
    expect(deliverPrRepairs(() => {}, 3)).toBe(0);
  });

  it("never repairs a PR someone else authored, even one a dispatch reported", () => {
    const me = { viewer: () => 'chrishsu' };
    upsertPr(pr({ author: 'basetim' }), OWNER);
    upsertPr(pr({ author: 'basetim' }), OWNER);
    expect(deliverPrRepairs(() => {}, 3, me)).toBe(0);
    expect(queued()).toHaveLength(0);
    expect(readPr(KEY)?.repair).toBeUndefined();
    upsertPr(pr({ author: 'ChrisHsu' }), OWNER);
    expect(deliverPrRepairs(() => {}, 3, me)).toBe(1);
  });

  it('does not repair a stray PR owned by a repair child of a different PR', () => {
    upsertPr(pr({ mergeStateStatus: 'CLEAN' }), OWNER);
    const child = '33333333-3333-3333-3333-333333333333';
    const done = path.join(laneDirs('work').done, child);
    fs.mkdirSync(done, { recursive: true });
    fs.writeFileSync(path.join(done, 'descriptor.json'), JSON.stringify({
      id: child, repo: 'web', brief: 'repair', followUp: OWNER,
    } satisfies Descriptor));
    appendStatus(child, 'work', 'done', 'repair finished');
    const strayUrl = 'https://github.com/acme/web/pull/18';
    const strayKey = 'pr:acme/web#18';
    addWatch(strayKey, 'echo {}', { owner: `dispatch:${child}` });
    const stray = pr({ url: strayUrl, number: 18, headSha: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' });
    upsertPr(stray, child);
    upsertPr(stray, child);
    expect(deliverPrRepairs(() => {}, 3)).toBe(0);
    expect(readPr(strayKey)?.repair).toBeUndefined();
    expect(queued()).toHaveLength(0);
  });

  it('includes failing check names and URLs in a single repair follow-up', () => {
    const bad = pr({
      mergeStateStatus: 'BLOCKED',
      checks: { total: 2, passed: 1, failed: 1, pending: 0 },
      failingChecks: [{ name: 'test', detailsUrl: 'https://ci/run/1' }],
    });
    upsertPr(bad, OWNER);
    upsertPr(bad, OWNER);
    expect(deliverPrRepairs(() => {}, 3, stillFailing)).toBe(1);
    expect(queued()[0]!.brief).toContain('test — https://ci/run/1');
    expect(queued()[0]!.brief).toContain('rerun it at most once');
  });

  it('stops after the per-head cap and records why', () => {
    upsertPr(pr(), OWNER);
    upsertPr(pr(), OWNER);
    expect(deliverPrRepairs(() => {}, 3)).toBe(1);
    appendStatus(readPr(KEY)!.repair!.dispatchId!, 'chore', 'done', 'tried');
    upsertPr(pr(), OWNER);
    expect(deliverPrRepairs(() => {}, 3)).toBe(1);
    appendStatus(readPr(KEY)!.repair!.dispatchId!, 'chore', 'done', 'tried again');
    upsertPr(pr(), OWNER);
    expect(deliverPrRepairs(() => {}, 3, { alertStopped: () => true })).toBe(0);
    expect(readPr(KEY)?.repair).toMatchObject({ status: 'gave-up', attempts: 2, reason: 'repair limit reached (2 of 2); address the PR by hand' });
  });

  it('clears a repair that gave up on a failed check once a re-run of that head passes, so its budget is not spent', () => {
    const failing = pr({ mergeStateStatus: 'BLOCKED', checks: { total: 1, passed: 0, failed: 1, pending: 0 }, failingChecks: [{ name: 'Approval Gate' }] });
    upsertPr(failing, OWNER);
    upsertPr(failing, OWNER);
    writePr({ ...readPr(KEY)!, repair: { headSha: SHA, kind: 'checks', attempts: 2, maxAttempts: 2, status: 'gave-up', reason: 'repair limit reached (2 of 2); address the PR by hand', alerted: true } });
    upsertPr(pr({ mergeStateStatus: 'CLEAN' }), OWNER);
    expect(deliverPrRepairs(() => {}, 3)).toBe(0);
    expect(readPr(KEY)?.repair).toBeUndefined();
    upsertPr(failing, OWNER);
    expect(deliverPrRepairs(() => {}, 3, stillFailing)).toBe(1);
    expect(readPr(KEY)?.repair).toMatchObject({ kind: 'checks', status: 'repairing', attempts: 1 });
  });

  it('autoRepair off leaves the old watch behavior', () => {
    fs.writeFileSync(path.join(dir, 'config.toml'), `${SETTLED}autoRepair = false\n`);
    upsertPr(pr(), OWNER);
    upsertPr(pr(), OWNER);
    expect(deliverPrRepairs(() => {}, 3)).toBe(0);
    expect(queued()).toHaveLength(0);
  });

  it('can turn conflict repair off while leaving check repair on', () => {
    fs.writeFileSync(path.join(dir, 'config.toml'), `${SETTLED}conflicts = false\nchecks = true\n`);
    upsertPr(pr(), OWNER);
    upsertPr(pr(), OWNER);
    expect(deliverPrRepairs(() => {}, 3)).toBe(0);
    const failed = pr({
      mergeStateStatus: 'BLOCKED',
      checks: { total: 1, passed: 0, failed: 1, pending: 0 },
      failingChecks: [{ name: 'test' }],
    });
    upsertPr(failed, OWNER);
    expect(deliverPrRepairs(() => {}, 3, stillFailing)).toBe(1);
    expect(readPr(KEY)?.repair?.kind).toBe('checks');
  });

  it('does not repair when a person committed after the last dispatch commit', () => {
    const known = { sha: SHA, author: { login: 'lobstah' }, committer: { login: 'lobstah' } };
    const person = { sha: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', author: { login: 'person' }, committer: { login: 'person' } };
    expect(branchOwnership([known, person], new Set([SHA]))).toMatchObject({
      safe: false,
      reason: 'person commits since the last lobstah commit',
    });
    expect(branchOwnership([known], new Set([SHA]))).toEqual({ safe: true });
    expect(branchOwnership([person], new Set([SHA])).safe).toBe(false);
  });

  it.skipIf(process.platform === 'win32')('records a person commit as a blocked repair', () => {
    const newer = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
    const bin = path.join(dir, 'bin');
    fs.mkdirSync(bin);
    const gh = path.join(bin, 'gh');
    fs.writeFileSync(
      gh,
      `#!/bin/sh\necho '${JSON.stringify([
        { sha: SHA, author: { login: 'lobstah' }, committer: { login: 'lobstah' } },
        { sha: newer, author: { login: 'person' }, committer: { login: 'person' } },
      ])}'\n`,
    );
    fs.chmodSync(gh, 0o755);
    const prior = process.env.PATH;
    process.env.PATH = `${bin}:${prior}`;
    try {
      upsertPr(pr({ headSha: newer }), OWNER);
      upsertPr(pr({ headSha: newer }), OWNER);
      expect(deliverPrRepairs(() => {}, 3)).toBe(0);
      expect(queued()).toHaveLength(0);
      expect(readPr(KEY)?.repair).toMatchObject({ status: 'blocked', reason: 'person commits since the last lobstah commit' });
    } finally {
      process.env.PATH = prior;
    }
  });

  it('caps repairs by the remaining cycle fork budget', () => {
    upsertPr(pr(), OWNER);
    upsertPr(pr(), OWNER);
    expect(deliverPrRepairs(() => {}, 0)).toBe(0);
    expect(queued()).toHaveLength(0);
  });

  it('does not fork beside a queued member of the owning chain', () => {
    upsertPr(pr(), OWNER);
    upsertPr(pr(), OWNER);
    enqueue({ id: '22222222-2222-2222-2222-222222222222', repo: 'web', brief: 'manual follow-up', followUp: OWNER }, 'work');
    expect(deliverPrRepairs(() => {}, 3)).toBe(0);
    expect(queued()).toHaveLength(1);
    expect(readPr(KEY)?.repair).toBeUndefined();
  });

  it.each([
    ['an older requested-changes review', '2026-12-09T10:00:00Z', undefined, 0],
    ['a newer requested-changes review', '2026-12-09T12:00:00Z', undefined, 1],
    ['a new unresolved thread after the push', '2026-12-09T10:00:00Z', '2026-12-09T12:00:00Z', 1],
  ] as const)('%s chooses whether to repair', (_name, submittedAt, lastUnresolvedCommentAt, expected) => {
    const evidence = prEvidence(parsePrRef(URL)!, {
      state: 'OPEN', isDraft: false, headRefOid: SHA, mergeStateStatus: 'CLEAN',
      headCommittedAt: '2026-12-09T11:00:00Z', reviewDecision: 'CHANGES_REQUESTED',
      reviews: [{ author: { login: 'reviewer' }, state: 'CHANGES_REQUESTED', submittedAt }],
      unresolvedThreads: lastUnresolvedCommentAt ? 1 : 0, lastUnresolvedCommentAt,
    }, new Date().toISOString());
    upsertPr(evidence, OWNER);
    upsertPr(evidence, OWNER);
    expect(deliverPrRepairs(() => {}, 3)).toBe(expected);
    expect(deliverPrRepairs(() => {}, 3)).toBe(0);
    const record = readPr(KEY)!;
    expect(record.repair?.attempts).toBe(expected);
    expect(queued()).toHaveLength(expected);
    if (!expected) {
      expect(record.repair).toMatchObject({ status: 'waiting', heldBy: 'reviewer' });
      expect(record.repairStreak?.count ?? 0).toBe(0);
      expect(prBadge(record).text).toBe('waiting on reviewer');
    }
  });

  it('uses the requested review changes as work, but not approval', () => {
    const review = pr({ mergeStateStatus: 'CLEAN', review: { changesRequested: true } });
    upsertPr(review, OWNER);
    upsertPr(review, OWNER);
    expect(deliverPrRepairs(() => {}, 3)).toBe(1);
    expect(queued()[0]!.brief).toContain('requested review changes');
    expect(repairBrief(readPr(KEY)!, 'review')).toContain('gh pr view --comments');
  });
});
