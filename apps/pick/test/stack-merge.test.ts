import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ensureLayout, listNotices, laneDirs } from '@lobstah/core';
import { mergeLoop } from '../src/loops/merge.js';
import { readMergeView } from '../src/merge-view.js';
import { PickupState } from '../src/state.js';
import { DEFAULT_MERGE_POLICY } from '../src/types.js';
import type { AsyncMergeResult, MergeSource, PrCandidate } from '../src/types.js';
import { removeTempDir } from '../../../test/temp-dir.js';
let home: string;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'lobstah-stack-merge-'));
  process.env.LOBSTAH_HOME = home;
  ensureLayout();
});
afterEach(() => {
  vi.useRealTimers();
  delete process.env.LOBSTAH_HOME;
  removeTempDir(home);
});
const policy = { ...DEFAULT_MERGE_POLICY, enabled: true, approvers: ['reviewer'] };
const candidate = (number: number, base = 'main'): PrCandidate => ({
  number,
  url: `https://github.com/o/r/pull/${number}`,
  author: 'bot',
  headSha: `sha${number}`,
  headRef: `b${number}`,
  baseRef: base,
  defaultBranch: 'main',
  eligible: true,
  labels: [],
  assignees: [],
  reviews: [{ id: number, author: 'reviewer', state: 'APPROVED', sha: `sha${number}` }],
  mergeableState: 'clean',
});
class Forge implements MergeSource {
  name = 'gh:o/r';
  open: PrCandidate[] = [candidate(3, 'b2'), candidate(2, 'b1'), candidate(1)];
  events: string[] = [];
  merged = new Set<number>();
  closed = new Set<number>();
  included = new Set<number>([1]);
  status: Record<number, 'green' | 'pending' | 'red'> = { 1: 'green', 2: 'green', 3: 'green' };
  result: AsyncMergeResult = { status: 'pending', details: { uuid: 'request' } };
  mergeCandidates = async (): Promise<PrCandidate[]> => [...this.open];
  refresh = async (number: number): Promise<PrCandidate | undefined> => this.open.find((pr) => pr.number === number);
  disposition = async (number: number): Promise<'open' | 'merged' | 'closed'> =>
    this.merged.has(number) ? 'merged' : this.closed.has(number) ? 'closed' : 'open';
  forgeRepo = (): string => 'o/r';
  repoKey = (): string => 'demo';
  requestReview = async (): Promise<void> => {};
  comment = async (): Promise<void> => {};
  addLabel = async (): Promise<void> => {};
  includesBase = async (number: number): Promise<boolean> => this.included.has(number);
  checks = async (number: number): Promise<'green' | 'pending' | 'red'> => this.status[number]!;
  linkedMembers = async (): Promise<number[]> => [1, 2, 3];
  linkedResult = async (): Promise<AsyncMergeResult> => this.result;
  mergeLinked = async (number: number, method: string, head: string): Promise<AsyncMergeResult> => {
    this.events.push(`linked:${number}:${method}:${head}`);
    return this.result;
  };
  retarget = async (number: number, base: string): Promise<void> => {
    this.events.push(`retarget:${number}:${base}`);
    (await this.refresh(number))!.baseRef = base;
  };
  updateBranch = async (number: number): Promise<void> => {
    this.events.push(`update:${number}`);
    const pr = (await this.refresh(number))!;
    pr.headSha += '-updated';
    this.status[number] = 'pending';
    this.included.add(number);
  };
  merge = async (number: number, method: string, head?: string): Promise<void | AsyncMergeResult> => {
    const pr = (await this.refresh(number))!;
    expect(pr.baseRef).toBe('main');
    expect(head).toBe(pr.headSha);
    this.events.push(`merge:${number}:${method}`);
    this.merged.add(number);
    this.open = this.open.filter((member) => member.number !== number);
  };
}
const tick = async (forge: Forge): Promise<void> => mergeLoop(forge, policy, new PickupState());

it('persists a fallback async merge across ticks and confirms it by disposition', async () => {
  const forge = new Forge();
  forge.open = [candidate(1)];
  const merge = vi.spyOn(forge, 'merge').mockResolvedValue({ status: 'pending', details: { uuid: 'request' } });
  const logs: string[] = [];
  await mergeLoop(forge, policy, new PickupState(), (line) => logs.push(line));
  expect(new PickupState().stackMerge('gh:o/r:stack:pr:1')).toMatchObject({ number: 1, members: [1], uuid: 'request' });
  expect(logs.some((line) => line.includes(': merged '))).toBe(false);
  await tick(forge);
  expect(merge).toHaveBeenCalledTimes(1);
  forge.result = { status: 'merged', details: {} };
  await tick(forge);
  expect(new PickupState().stackMerge('gh:o/r:stack:pr:1')).toBeDefined();
  forge.merged.add(1);
  forge.open = [];
  await tick(forge);
  expect(new PickupState().stackMerge('gh:o/r:stack:pr:1')).toBeUndefined();
});

it('merges an unlinked three-PR stack bottom-up, retargets and merges the default branch normally, and waits for new checks and approvals', async () => {
  const forge = new Forge();
  await tick(forge);
  expect(forge.events).toEqual(['merge:1:squash']);
  await tick(forge);
  expect(forge.events.at(-1)).toBe('retarget:2:main');
  await tick(forge);
  expect(forge.events.at(-1)).toBe('update:2');
  await tick(forge);
  expect([...forge.merged]).toEqual([1]);
  forge.status[2] = 'green';
  await tick(forge);
  expect([...forge.merged]).toEqual([1]);
  (await forge.refresh(2))!.reviews[0]!.sha = (await forge.refresh(2))!.headSha;
  await tick(forge);
  expect([...forge.merged]).toEqual([1, 2]);
  await tick(forge);
  await tick(forge);
  expect(forge.events.slice(-2)).toEqual(['retarget:3:main', 'update:3']);
  forge.status[3] = 'green';
  (await forge.refresh(3))!.reviews[0]!.sha = (await forge.refresh(3))!.headSha;
  await tick(forge);
  expect([...forge.merged]).toEqual([1, 2, 3]);
});

it.each(['dirty', 'red'] as const)('stops the stack on %s without dispatching a rebase or merging another member', async (failure) => {
  const forge = new Forge();
  await tick(forge);
  await tick(forge);
  if (failure === 'dirty') (await forge.refresh(2))!.mergeableState = 'dirty';
  else {
    forge.included.add(2);
    forge.status[2] = 'red';
  }
  await tick(forge);
  await tick(forge);
  expect([...forge.merged]).toEqual([1]);
  expect(listNotices().filter((notice) => notice.kind === 'stack-stopped')).toHaveLength(1);
  expect(fs.readdirSync(laneDirs('chore').queue)).toEqual([]);
});

it('does not merge a PR whose non-default base has no observed parent', async () => {
  const forge = new Forge();
  forge.open = [candidate(3, 'missing-parent')];
  await tick(forge);
  expect(forge.events).toEqual([]);
});

it('holds branching stacks and out-of-scope members', async () => {
  const forge = new Forge();
  forge.open = [candidate(1), candidate(2, 'b1'), candidate(3, 'b1')];
  await tick(forge);
  expect(forge.events).toEqual([]);
  forge.open = [candidate(1), { ...candidate(2, 'b1'), eligible: false }];
  await tick(forge);
  expect(forge.events).toEqual([]);
});

it('uses native merge-async once for the top and polls the saved request across restarts', async () => {
  const forge = new Forge();
  forge.open.forEach((pr) => {
    pr.linkedStack = { number: 9, position: pr.number, size: 3, base: 'main' };
  });
  await tick(forge);
  expect(forge.events).toEqual(['linked:3:squash:sha3']);
  await tick(forge);
  expect(forge.events).toHaveLength(1);
  forge.result = { status: 'enqueued', details: {} };
  await tick(forge);
  expect(forge.events).toHaveLength(1);
  expect(new PickupState().stackMerge('gh:o/r:stack:9')).toBeDefined();
  forge.merged = new Set([1, 2, 3]);
  forge.open = [];
  await tick(forge);
  expect(new PickupState().stackMerge('gh:o/r:stack:9')).toBeUndefined();
});

it('reports asynchronous native failure and never retries the consumed approval', async () => {
  const forge = new Forge();
  forge.open.forEach((pr) => {
    pr.linkedStack = { number: 9, position: pr.number, size: 3, base: 'main' };
  });
  await tick(forge);
  forge.result = { status: 'failed', details: { message: 'Required check failed' } };
  await tick(forge);
  await tick(forge);
  expect(forge.events).toHaveLength(1);
  expect(listNotices().some((notice) => notice.text.includes('Required check failed'))).toBe(true);
});

it('does not submit a native stack when a member is red, missing or unapproved', async () => {
  for (const failure of ['red', 'missing', 'approval']) {
    const forge = new Forge();
    forge.open.forEach((pr) => {
      pr.linkedStack = { number: 9, position: pr.number, size: 3, base: 'main' };
    });
    if (failure === 'red') forge.status[1] = 'red';
    if (failure === 'missing') forge.open = forge.open.filter((pr) => pr.number !== 1);
    if (failure === 'approval') forge.open[0]!.reviews = [];
    await tick(forge);
    expect(forge.events).toEqual([]);
  }
});

it('reports a red queued native stack without calling it merged or submitting it again', async () => {
  const forge = new Forge();
  forge.result = { status: 'enqueued', details: {} };
  forge.open.forEach((pr) => {
    pr.linkedStack = { number: 9, position: pr.number, size: 3, base: 'main' };
  });
  await tick(forge);
  forge.status[1] = 'red';
  await tick(forge);
  expect(forge.events).toHaveLength(1);
  expect(new PickupState().stackMerge('gh:o/r:stack:9')).toBeDefined();
  expect(listNotices().some((notice) => notice.text.includes('failing check'))).toBe(true);
});

it('holds the initial bottom PR on a red check and reports it', async () => {
  const forge = new Forge();
  forge.status[1] = 'red';
  await tick(forge);
  expect(forge.events).toEqual([]);
  expect(listNotices().some((notice) => notice.kind === 'stack-stopped')).toBe(true);
});

it('stops when native membership order changes between listing and the merge gate', async () => {
  const forge = new Forge();
  forge.open.forEach((pr) => {
    pr.linkedStack = { number: 9, position: pr.number, size: 3, base: 'main' };
  });
  forge.linkedMembers = async () => [3, 2, 1];
  await tick(forge);
  expect(forge.events).toEqual([]);
  expect(listNotices().some((notice) => notice.text.includes('changed order'))).toBe(true);
});

function linkedForge(): Forge {
  const forge = new Forge();
  forge.open.forEach((pr) => { pr.linkedStack = { number: 9, position: pr.number, size: 3, base: 'main' }; });
  return forge;
}

it('ignores native stacks owned by other authors before any stack or member call', async () => {
  const forge = linkedForge();
  forge.open.forEach((pr) => { pr.author = 'someone-else'; pr.eligible = false; });
  const membership = vi.spyOn(forge, 'linkedMembers');
  const refresh = vi.spyOn(forge, 'refresh');
  const disposition = vi.spyOn(forge, 'disposition');
  const checks = vi.spyOn(forge, 'checks');
  const merge = vi.spyOn(forge, 'mergeLinked');
  const log = vi.fn();
  for (let cycle = 0; cycle < 3; cycle++) await mergeLoop(forge, policy, new PickupState(), log);
  expect(membership).not.toHaveBeenCalled();
  expect(refresh).not.toHaveBeenCalled();
  expect(disposition).not.toHaveBeenCalled();
  expect(checks).not.toHaveBeenCalled();
  expect(merge).not.toHaveBeenCalled();
  expect(log).not.toHaveBeenCalled();
  expect(readMergeView()!.open).toEqual([]);
});

it.each([
  { member: 'ineligible', reason: undefined, gate: 'stack-ineligible', message: 'Stack #9 includes #2, which pick may not merge. Merge it by hand or bring it into scope.' },
  { member: 'ineligible', reason: 'outside the merge scope', gate: 'stack-ineligible', message: 'Stack #9 includes #2, which pick may not merge (outside the merge scope). Merge it by hand or bring it into scope.' },
  { member: 'missing', reason: undefined, gate: 'stack-incomplete', message: 'Stack #9 has an unobserved member. Refresh the stack before merging.' },
] as const)('holds a native stack with a $member member ($reason) without refreshing it', async ({ member, reason, gate, message }) => {
  const forge = linkedForge();
  if (member === 'missing') forge.open = forge.open.filter((pr) => pr.number !== 2);
  else {
    const ineligibleMember: PrCandidate = forge.open.find((pr) => pr.number === 2)!;
    ineligibleMember.eligible = false;
    ineligibleMember.ineligibleReason = reason;
  }
  const membership = vi.spyOn(forge, 'linkedMembers');
  const refresh = vi.spyOn(forge, 'refresh');
  const log = vi.fn();
  await mergeLoop(forge, policy, new PickupState(), log);
  expect(readMergeView()!.open.map((pr) => ({ number: pr.number, gate: pr.gate })).sort((left, right) => left.number - right.number))
    .toEqual([{ number: 1, gate }, { number: 3, gate }]);
  expect(new PickupState().stackRetry('gh:o/r:stack:9:1@sha1,3@sha3')).toEqual({ failures: 0, retryAt: 0, stopped: true });
  await mergeLoop(forge, policy, new PickupState(), log);
  expect(membership).toHaveBeenCalledTimes(1);
  expect(refresh).not.toHaveBeenCalled();
  expect(forge.events).toEqual([]);
  expect(readMergeView()!.open.map((pr) => pr.number).sort()).toEqual([1, 3]);
  expect(listNotices().filter((notice) => notice.kind === 'stack-stopped')).toHaveLength(1);
  expect(listNotices().find((notice) => notice.kind === 'stack-stopped')!.text).toBe(message);
  expect(readMergeView()!.open.every((pr) => pr.gate === 'stack-stopped')).toBe(true);
  expect(log.mock.calls.filter(([message]) => message.includes('stack attempt'))).toEqual([]);

  const changedMember: PrCandidate = forge.open.find((pr) => pr.number === 3)!;
  changedMember.headSha = 'sha3-updated';
  changedMember.reviews[0]!.sha = changedMember.headSha;
  await tick(forge);
  expect(membership).toHaveBeenCalledTimes(2);
  expect(refresh).not.toHaveBeenCalled();
  expect(forge.events).toEqual([]);
  expect(listNotices().filter((notice) => notice.kind === 'stack-stopped')).toHaveLength(2);
});

it('waits for unconsumed current-head approvals before reading native stacks', async () => {
  const forge = linkedForge();
  forge.open[0]!.reviews = [];
  const membership = vi.spyOn(forge, 'linkedMembers');
  const refresh = vi.spyOn(forge, 'refresh');
  const log = vi.fn();
  await mergeLoop(forge, policy, new PickupState(), log);
  expect(membership).not.toHaveBeenCalled();
  expect(refresh).not.toHaveBeenCalled();
  expect(log).not.toHaveBeenCalled();
  forge.open[0]!.reviews = [candidate(3).reviews[0]!];
  await tick(forge);
  expect(forge.events).toEqual(['linked:3:squash:sha3']);
});

it('keeps waiting for native checks without logging failed attempts or exhausting retries', async () => {
  const forge = linkedForge();
  forge.status[1] = 'pending';
  const log = vi.fn();
  for (let cycle = 0; cycle < 6; cycle++) await mergeLoop(forge, policy, new PickupState(), log);
  expect(log).not.toHaveBeenCalled();
  expect(forge.events).toEqual([]);
  forge.status[1] = 'green';
  await tick(forge);
  expect(forge.events).toEqual(['linked:3:squash:sha3']);
});

it('stops polling a pending native merge if its members leave the eligible set', async () => {
  const forge = linkedForge();
  await tick(forge);
  forge.open.forEach((pr) => { pr.eligible = false; });
  const result = vi.spyOn(forge, 'linkedResult');
  const disposition = vi.spyOn(forge, 'disposition');
  const log = vi.fn();
  await mergeLoop(forge, policy, new PickupState(), log);
  expect(result).not.toHaveBeenCalled();
  expect(disposition).not.toHaveBeenCalled();
  expect(log).not.toHaveBeenCalled();
});

it.each(['membership', 'merge-result'] as const)('stops after five %s failures across restarts', async (failure) => {
  vi.useFakeTimers({ toFake: ['Date'] });
  const forge = linkedForge();
  const membership = vi.spyOn(forge, 'linkedMembers');
  const merge = vi.spyOn(forge, 'mergeLinked');
  const refresh = vi.spyOn(forge, 'refresh');
  if (failure === 'membership') membership.mockRejectedValue(new TypeError('fetch failed'));
  else forge.result = { status: 'failed', details: { message: 'GitHub refused the merge' } };
  const log = vi.fn();
  for (const delay of [0, 40_000, 80_000, 160_000, 320_000, 3600_000, 3600_000]) {
    vi.setSystemTime(Date.now() + delay);
    await mergeLoop(forge, policy, new PickupState(), log);
  }
  expect(membership).toHaveBeenCalledTimes(5);
  expect(merge).toHaveBeenCalledTimes(failure === 'membership' ? 0 : 5);
  expect(refresh).toHaveBeenCalledTimes(failure === 'membership' ? 0 : 15);
  expect(log.mock.calls.filter(([message]) => /stack attempt \d\/5$/.test(message)).map(([message]) => message.at(-3))).toEqual(['1', '2', '3', '4', '5']);
  expect(listNotices().filter((notice) => notice.kind === 'stack-stopped')).toHaveLength(1);
});

it.each([503, 409, 422])('refreshes the whole stack before retrying a %s response', async (status) => {
  vi.useFakeTimers({ toFake: ['Date'] });
  const forge = linkedForge();
  const merge = vi.spyOn(forge, 'mergeLinked').mockRejectedValueOnce(new Error(`github PUT /merge-async: ${status} base modified`));
  const refresh = vi.spyOn(forge, 'refresh');
  const membership = vi.spyOn(forge, 'linkedMembers');
  await tick(forge);
  expect(merge).toHaveBeenCalledTimes(1);
  expect(listNotices().filter((notice) => notice.kind === 'stack-stopped')).toHaveLength(0);
  await tick(forge);
  expect(merge).toHaveBeenCalledTimes(1);
  vi.setSystemTime(Date.now() + 40_000);
  await tick(forge);
  expect(merge).toHaveBeenCalledTimes(2);
  expect(refresh).toHaveBeenCalledTimes(6);
  expect(membership).toHaveBeenCalledTimes(2);
});

it('recognizes a merge committed before a 503 instead of submitting it twice', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  const forge = linkedForge();
  const merge = vi.spyOn(forge, 'mergeLinked').mockImplementation(async () => {
    forge.merged = new Set([1, 2, 3]);
    throw new Error('github PUT /merge-async: 503');
  });
  await tick(forge);
  vi.setSystemTime(Date.now() + 40_000);
  await tick(forge);
  await tick(forge);
  expect(merge).toHaveBeenCalledTimes(1);
  expect(listNotices().filter((notice) => notice.kind === 'stack-stopped')).toHaveLength(0);
});

it('stops on a terminal 403 and never retries that head', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  const forge = linkedForge();
  const merge = vi.spyOn(forge, 'mergeLinked').mockRejectedValue(new Error('github PUT /merge-async: 403 Forbidden'));
  await tick(forge);
  vi.setSystemTime(Date.now() + 3600_000);
  await tick(forge);
  expect(merge).toHaveBeenCalledTimes(1);
  expect(listNotices().filter((notice) => notice.kind === 'stack-stopped')).toHaveLength(1);
});

it('stops after five network failures across ten minutes and logs every attempt', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  const forge = linkedForge();
  const merge = vi.spyOn(forge, 'mergeLinked').mockRejectedValue(new TypeError('fetch failed'));
  const log = vi.fn();
  for (const delay of [0, 40_000, 80_000, 160_000, 320_000, 3600_000]) {
    vi.setSystemTime(Date.now() + delay);
    await mergeLoop(forge, policy, new PickupState(), log);
  }
  expect(merge).toHaveBeenCalledTimes(5);
  expect(log.mock.calls.filter(([message]) => /stack attempt \d\/5$/.test(message))).toHaveLength(5);
  expect(listNotices().filter((notice) => notice.kind === 'stack-stopped')).toHaveLength(1);
});

it('retries a failed stack read and a failed bottom-up merge after refreshing', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  const forge = new Forge();
  const refresh = vi.spyOn(forge, 'refresh').mockRejectedValueOnce(new Error('github GET /pulls/1: 503'));
  await tick(forge);
  expect(forge.events).toEqual([]);
  vi.setSystemTime(Date.now() + 40_000);
  const merge = vi.spyOn(forge, 'merge').mockRejectedValueOnce(new Error('github PUT /merge: 503'));
  await tick(forge);
  vi.setSystemTime(Date.now() + 80_000);
  await tick(forge);
  expect(merge).toHaveBeenCalledTimes(2);
  expect(refresh.mock.calls.filter(([number]) => number === 1).length).toBeGreaterThanOrEqual(3);
  expect(forge.merged.has(1)).toBe(true);
});
