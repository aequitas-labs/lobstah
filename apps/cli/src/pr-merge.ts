import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  answerPrLinkedCards,
  enqueue,
  loadConfig,
  parsePrRef,
  postNotice,
  prMergeStep,
  readPr,
  readPrs,
  readWatch,
  requiresStackedMergeEndpoint,
  withPrLock,
  writePr,
  type Config,
  stackMergeStep,
  STACK_BELOW_MERGES_FIRST,
  type ChainedStackRun,
  type PrMergeMethod,
  type PrMergeRequest,
  type PrMergeStep,
  type PrRecord,
  type StackMergeRequest,
  type MergeWhenGreenOrigin,
  type DecisionAnswer,
} from '@lobstah/core';
import { githubRepoFromOrigin, loadPickupConfig } from '@lobstah/pick';
import { githubViewer, mayAutoWatch, prAuthorship } from './pr-ownership.js';
import { addPrWatch } from './pr-watch.js';
import { githubLiveHeads, observeMergeHeads, pacedLiveHeads, type LiveHead, type ObservedMergeHeads, type ReadLiveHeads } from './pr-merge-heads.js';
import { enqueuePullRequest, mergeQueueFailure, readMergeQueue } from './pr-merge-queue.js';

export class PrMergeRefused extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export function repoKeyForForge(cfg: Pick<Config, 'repos'>, forgeRepo: string): string | undefined {
  const want = forgeRepo.toLowerCase();
  return Object.entries(cfg.repos).find(([, r]) => r.origin && githubRepoFromOrigin(r.origin)?.toLowerCase() === want)?.[0];
}

export function prMergeMethod(
  cfg: Pick<Config, 'repos'>,
  forgeRepo: string,
  pickup: () => PrMergeMethod | undefined = pickupMergeMethod,
): PrMergeMethod {
  const key = repoKeyForForge(cfg, forgeRepo);
  return (key && cfg.repos[key]?.mergeMethod) || (forgeRepo.split('/').at(-1) === 'lobstah' ? 'merge' : undefined) || pickup() || 'squash';
}

const PICKUP_METHOD_REUSE_MS = 60_000;
let pickupCache: { at: number; method: PrMergeMethod | undefined } | undefined;
function pickupMergeMethod(now = Date.now()): PrMergeMethod | undefined {
  if (pickupCache && now - pickupCache.at < PICKUP_METHOD_REUSE_MS) return pickupCache.method;
  let method: PrMergeMethod | undefined;
  try {
    const found = loadPickupConfig().github[0]?.merge.method;
    method = found === 'merge' || found === 'squash' || found === 'rebase' ? found : undefined;
  } catch {
  }
  pickupCache = { at: now, method };
  return method;
}

export interface PrMergeOptions {
  viewer?: () => string | undefined;
  now?: number;
  cfg?: Config;
  method?: PrMergeMethod;
  note?: string;
  hold?: string;
  releaseHold?: boolean;
  authorized?: boolean;
  from?: MergeWhenGreenOrigin;
  onAnswered?: (answers: DecisionAnswer[]) => void;
}

function mergeOrigin(by: string): MergeWhenGreenOrigin {
  return by === 'glass' || by === 'wharf' ? by : 'cli';
}

export function requestPrMerge(
  key: string,
  by: string,
  opts: PrMergeOptions = {},
): PrMergeRequest {
  const cfg = opts.cfg ?? loadConfig();
  const request = withPrLock(key, () => {
    const pr = readPr(key);
    if (!pr) throw new PrMergeRefused(404, 'lobstah has no record of that PR. Watch it first.');
    if (pr.state !== 'OPEN') throw new PrMergeRefused(409, `That PR is ${pr.state.toLowerCase()}.`);
    if (!opts.authorized && !mayAutoWatch(prAuthorship(pr, opts.viewer ?? (() => githubViewer())))) {
      throw new PrMergeRefused(403, 'Only your own PRs, or ones a dispatch opened, merge from the glass.');
    }
    const request: PrMergeRequest = pr.mergeRequest ?? {
      at: new Date(opts.now ?? Date.now()).toISOString(),
      by,
      method: opts.method ?? prMergeMethod(cfg, pr.repo),
    };
    if (request.queueStopped) {
      delete request.queueStopped;
      delete request.queue;
      delete request.error;
      delete request.status;
    }
    if (request.stack?.stopped) {
      delete request.stack;
      delete request.error;
      delete request.status;
    }
    if (opts.method) request.method = opts.method;
    if (opts.note !== undefined) request.note = opts.note;
    if (opts.hold !== undefined) request.hold = opts.hold;
    if (opts.releaseHold) delete request.hold;
    writePr({ ...pr, mergeRequest: request });
    const ref = parsePrRef(pr.url);
    if (ref && !readWatch(ref.key)) addPrWatch(ref);
    return request;
  });
  const from = opts.from ?? mergeOrigin(by);
  const answers = answerPrLinkedCards(key, { from, ...(from === 'cli' ? { who: by } : {}), at: request.at });
  if (answers.length) opts.onAnswered?.(answers);
  return request;
}

export function cancelPrMerge(key: string): boolean {
  return withPrLock(key, () => {
    const pr = readPr(key);
    if (!pr?.mergeRequest) return false;
    if (pr.mergeRequest.queue || pr.mergeRequest.stack?.merging?.queueEntryId || pr.mergeQueue?.entry) {
      throw new PrMergeRefused(409, 'That PR is in the merge queue. Remove it on GitHub to cancel.');
    }
    const { mergeRequest: _gone, ...rest } = pr;
    writePr(rest);
    return true;
  });
}

export function openPrBelow(pr: PrRecord, records: readonly PrRecord[]): boolean {
  return records.some((r) => r.key !== pr.key && r.repo === pr.repo && r.state === 'OPEN' && r.headRefName === pr.baseRefName);
}

export interface PrMergeDeps {
  api?: GithubApi;
  merge?: (pr: PrRecord, method: PrMergeMethod) => PullRequestMergeResult;
  retarget?: (pr: PrRecord, base: string) => { ok: boolean; why?: string };
  heads?: ReadLiveHeads;
  observed?: ObservedMergeHeads;
  now?: number;
}

export type PullRequestMergeResult =
  | { ok: true; sha?: string; queued?: false }
  | { ok: true; queued: true; id?: string; queueEntryId?: string }
  | { ok: false; why: string };

function mergeStackedPullRequest(pr: PrRecord, method: PrMergeMethod, api: GithubApi): PullRequestMergeResult {
  const expectedHeadSha = pr.headSha;
  const result = api('PUT', `repos/${pr.repo}/pulls/${pr.number}/merge-async`, {
    sha: expectedHeadSha, merge_method: method, merge_action: 'default',
  });
  if (!result.ok) return result;
  const details = result.json.details as { uuid?: string; message?: string } | undefined;
  if (result.json.status === 'pending' && !details?.uuid) {
    return { ok: false, why: 'GitHub accepted the merge without a request id.' };
  }
  const acceptedForWatchToConfirm = ['pending', 'enqueued', 'merged'].includes(String(result.json.status));
  if (acceptedForWatchToConfirm) {
    return { ok: true, queued: true, id: details?.uuid };
  }
  return { ok: false, why: details?.message ?? 'GitHub did not accept the merge.' };
}

function ghMerge(pr: PrRecord, method: PrMergeMethod, api: GithubApi = ghApi): PullRequestMergeResult {
  const observation = pr.mergeQueue ? { ok: true as const, queue: pr.mergeQueue } : readMergeQueue(pr, api);
  if (!observation.ok) return observation;
  if (observation.queue.enabled) {
    const result = enqueuePullRequest(pr, observation.queue, api);
    return result.ok ? { ok: true, queued: true, queueEntryId: result.entryId } : result;
  }
  const result = api('PUT', `repos/${pr.repo}/pulls/${pr.number}/merge`, { sha: pr.headSha, merge_method: method });
  if (!result.ok) return requiresStackedMergeEndpoint(result.why) ? mergeStackedPullRequest(pr, method, api) : result;
  if (result.json.merged !== true || typeof result.json.sha !== 'string') {
    return { ok: false, why: String(result.json.message ?? 'GitHub did not confirm the merge.') };
  }
  return { ok: true, sha: result.json.sha };
}

function ghRetarget(pr: PrRecord, base: string, api: GithubApi = ghApi): { ok: boolean; why?: string } {
  return api('PATCH', `repos/${pr.repo}/pulls/${pr.number}`, { base });
}

function withMemberLock<T>(key: string, heldKey: string, action: () => T): T {
  return key === heldKey ? action() : withPrLock(key, action);
}

function retargetTo(pr: PrRecord, base: string, deps: PrMergeDeps, heldKey: string): { ok: boolean; why?: string } {
  const result = (deps.retarget ?? ((pr, base) => ghRetarget(pr, base, deps.api)))(pr, base);
  if (!result.ok) return result;
  withMemberLock(pr.key, heldKey, () => {
    const current = readPr(pr.key);
    if (current) writePr({ ...current, baseRefName: base, mergeStateStatus: 'UNKNOWN', checks: { ...current.checks, unknown: 'latest run' } });
  });
  return result;
}

function retargetChildren(pr: PrRecord, base: string | undefined, deps: PrMergeDeps, heldKey: string): boolean {
  let complete = true;
  for (const child of readPrs().filter((p) => p.repo === pr.repo && p.state === 'OPEN' && !!pr.headRefName && p.baseRefName === pr.headRefName && p.key !== pr.key)) {
    if (!base) { complete = false; continue; }
    const result = retargetTo(child, base, deps, heldKey);
    if (!result.ok) {
      complete = false;
      postNotice({ kind: 'stack-stopped', text: `Could not retarget ${child.key}: ${result.why ?? 'GitHub refused'}`, refId: child.key,
        dedupeKey: `merge-retarget-${child.key}-${pr.headSha}` });
    }
  }
  return complete;
}

function noticeMergeWait(pr: PrRecord): void {
  const failure = pr.mergeStateStatus === 'DIRTY' ? 'conflict' : (pr.checks?.failed ?? 0) > 0 ? 'checks' : undefined;
  if (!failure) return;
  postNotice({ kind: 'stack-stopped', text: `${pr.key}: merge when green is waiting on ${failure}.`, refId: pr.key,
    dedupeKey: `merge-wait-${pr.key}-${pr.headSha}-${failure}` });
}

type UnreadyMergeStep = Extract<PrMergeStep, { kind: 'wait' | 'stuck' | 'repair' }>;

function actOnUnreadyStep(
  pr: PrRecord,
  step: UnreadyMergeStep,
  request: PrMergeRequest,
  saveRequest: (request: PrMergeRequest) => void,
  cfg: Config,
  log: (message: string) => void,
): void {
  if (step.kind === 'wait') {
    if (request.status !== 'waiting') saveRequest({ ...request, status: 'waiting', error: undefined });
    return;
  }
  if (step.kind === 'stuck') {
    if (request.stuckHeadSha === pr.headSha) return;
    saveRequest({ ...request, stuckHeadSha: pr.headSha });
    postNotice({
      kind: 'repair-stopped',
      text: `#${pr.number} ${pr.title ?? ''}: asked to merge when green, but its repair stopped (${step.why}). It needs you. (${pr.url})`.replace(
        / +/g,
        ' ',
      ),
      refId: pr.key,
      dedupeKey: `merge-stuck-${pr.key}-${pr.headSha}`,
    });
    return;
  }
  const dispatchRepairAlreadyWorksIt = pr.dispatches.length > 0;
  if (dispatchRepairAlreadyWorksIt) return;
  const repairFiledForThisHead = request.repair?.headSha === pr.headSha;
  if (repairFiledForThisHead) return;
  const repo = repoKeyForForge(cfg, pr.repo);
  if (!repo) {
    log(`cannot repair ${pr.key} for its merge: no configured repo has ${pr.repo} as its origin`);
    return;
  }
  const id = randomUUID();
  enqueue({ id, repo, trapAny: true, brief: repairBrief(pr, step.why) });
  saveRequest({ ...request, repair: { dispatchId: id, headSha: pr.headSha } });
  log(`filed repair ${id.slice(0, 8)} for ${pr.key} (${step.why}), so its merge can go ahead`);
}

function downstackChain(top: PrRecord, records: readonly PrRecord[]): PrRecord[] {
  const chain = [top];
  for (;;) {
    const lowest = chain[0]!;
    const below = records.filter((r) => r.repo === top.repo && r.state === 'OPEN' && !!r.headRefName && r.headRefName === lowest.baseRefName && !chain.includes(r));
    if (below.length !== 1) return chain;
    chain.unshift(below[0]!);
  }
}

function chainedStackOf(record: PrRecord, records: readonly PrRecord[]): string[] | undefined {
  const request = record.mergeRequest;
  if (!request || request.status === 'merged') return undefined;
  if (request.stack) return request.stack.numbers.map((n) => `pr:${record.repo}#${n}`);
  if (record.state !== 'OPEN' || !openPrBelow(record, records)) return undefined;
  return downstackChain(record, records).map((p) => p.key);
}

export function chainedStackTops(records: readonly PrRecord[]): Map<string, string[]> {
  const chains = new Map<string, string[]>();
  for (const record of records) {
    const chain = chainedStackOf(record, records);
    if (chain && chain.length > 1) chains.set(record.key, chain);
  }
  const coveredByUpperRequest = new Set([...chains].flatMap(([top, members]) => members.filter((key) => key !== top)));
  for (const top of [...chains.keys()]) if (coveredByUpperRequest.has(top)) chains.delete(top);
  return chains;
}

export function mergeWhenGreenKeys(records: readonly PrRecord[]): string[] {
  const keys = new Set<string>();
  for (const record of records) {
    if (record.mergeRequest && record.mergeRequest.status !== 'merged' && record.state === 'OPEN') keys.add(record.key);
    if (record.stackMergeRequest) for (const n of record.stackMergeRequest.numbers) keys.add(`pr:${record.repo}#${n}`);
  }
  for (const members of chainedStackTops(records).values()) for (const key of members) keys.add(key);
  return [...keys];
}

const daemonLiveHeads = pacedLiveHeads(githubLiveHeads((method, path, body) => ghApi(method, path, body)));

export function observeRequestedMergeHeads(log: (message: string) => void, deps: Pick<PrMergeDeps, 'heads' | 'now'> = {}): ObservedMergeHeads {
  return observeMergeHeads(mergeWhenGreenKeys(readPrs()), deps.heads ?? daemonLiveHeads, log, deps.now);
}

function reachableFromBranch(repo: string, branch: string, sha: string, api: GithubApi): boolean {
  const result = api('GET', `repos/${repo}/compare/${encodeURIComponent(branch)}...${sha}`);
  return result.ok && (result.json.status === 'behind' || result.json.status === 'identical');
}

function advanceChainedStack(
  topKey: string,
  memberKeys: readonly string[],
  observed: ObservedMergeHeads,
  deps: PrMergeDeps,
  cfg: Config,
  log: (message: string) => void,
): void {
  const top = readPr(topKey);
  const request = top?.mergeRequest;
  if (!top || !request || request.status === 'merged' || request.stack?.stopped) return;
  const api = deps.api ?? ghApi;
  const defaultBranch = request.stack?.defaultBranch ?? observed.defaultBranch(top.repo);
  if (!defaultBranch) return;
  const run: ChainedStackRun = request.stack ?? { defaultBranch, numbers: memberKeys.map((key) => parsePrRef(key)!.number) };
  const keyOf = (n: number) => `pr:${top.repo}#${n}`;
  const heads = run.numbers.map((n) => observed.head(keyOf(n)));
  if (heads.some((head) => !head)) return;
  const live = heads as LiveHead[];
  const saveRequest = (next: PrMergeRequest) => writePr({ ...readPr(topKey)!, mergeRequest: next });
  const current = () => readPr(topKey)!.mergeRequest!;
  const stop = (number: number, why: string) => {
    const text = `Stack through #${top.number} (${top.repo}) stopped at #${number}: ${why}`;
    saveRequest({ ...current(), status: 'failed', error: `#${number}: ${why}`, stack: { ...run, merging: undefined, stopped: { number, why } } });
    postNotice({ kind: 'stack-stopped', text, refId: top.key, dedupeKey: `chained-stack-stopped-${top.key}-${number}-${why}` });
    log(text);
  };
  const gated = (head: LiveHead): PrRecord => {
    const record = readPr(keyOf(head.number))!;
    return { ...record, mergeRequest: request, checks: observed.mergeGate(record.key) ?? record.checks };
  };

  const closed = live.find((head) => head.state === 'CLOSED');
  if (closed) return stop(closed.number, 'it closed without merging.');

  if (run.merging) {
    const mergingIndex = live.findIndex((head) => head.number === run.merging!.number);
    const merging = live[mergingIndex]!;
    if (merging.state === 'OPEN') {
      if (run.merging.queueEntryId) {
        const queue = observed.head(keyOf(merging.number))?.mergeQueue;
        if (!queue) return;
        const why = mergeQueueFailure(queue, run.merging.queueEntryId);
        if (why) return stop(merging.number, why);
        return;
      }
      if (!run.merging.asyncId) return;
      const result = api('GET', `repos/${top.repo}/pulls/${merging.number}/merge-async/${encodeURIComponent(run.merging.asyncId)}`);
      if (!result.ok) return log(`could not read the merge of #${merging.number} in the stack through #${top.number}, will try again: ${result.why}`);
      if (result.json.status === 'failed') {
        const details = result.json.details as { message?: string } | undefined;
        return stop(merging.number, `GitHub refused the merge: ${details?.message ?? 'no reason given'}.`);
      }
      return;
    }
    if (run.merging.queueEntryId && merging.state === 'MERGED') noticeQueueMerge(readPr(keyOf(merging.number))!);
    const next = live[mergingIndex + 1];
    if (next) {
      const confirmed = next.baseRefName === run.defaultBranch || reachableFromBranch(top.repo, run.defaultBranch, run.merging.headSha, api);
      if (!confirmed) {
        const result = retargetTo(readPr(keyOf(next.number))!, run.defaultBranch, deps, topKey);
        if (!result.ok) return stop(next.number, `GitHub would not move its base to ${run.defaultBranch}: ${result.why ?? 'no reason given'}.`);
        return;
      }
      saveRequest({ ...current(), stack: { ...run, merging: undefined } });
      return log(`#${merging.number} is in ${run.defaultBranch}; the stack through #${top.number} (${top.repo}) goes on with #${next.number}`);
    }
  }

  const open = live.filter((head) => head.state === 'OPEN');
  if (!open.length) {
    const merged = readPr(topKey)!;
    const complete = retargetChildren(merged, run.defaultBranch, deps, topKey);
    const mergedAt = merged.mergedAt ?? new Date(deps.now ?? Date.now()).toISOString();
    saveRequest({ ...current(), status: 'merged', error: undefined, mergedAt, retargetPending: !complete, stack: { ...run, merging: undefined } });
    return log(`merged the stack through #${top.number} (${top.repo}) into ${run.defaultBranch}, as authorized by ${request.by}`);
  }

  if (!request.stack) {
    if (open[0]!.baseRefName !== run.defaultBranch) {
      return stop(open[0]!.number, `its base is ${open[0]!.baseRefName}, not ${run.defaultBranch}. Watch the PR below it, then ask again.`);
    }
    for (const [index, head] of open.entries()) {
      const member = gated(head);
      const step = prMergeStep(member, index > 0);
      const readyOnceBelowMerges = step.kind === 'wait' && step.why === STACK_BELOW_MERGES_FIRST;
      if (step.kind === 'merge' || readyOnceBelowMerges) continue;
      if (step.kind === 'done') continue;
      noticeMergeWait(readPr(member.key)!);
      return actOnUnreadyStep(member, step, current(), saveRequest, cfg, log);
    }
    saveRequest({ ...current(), status: 'merging', error: undefined, stack: run });
    log(`every PR in the stack through #${top.number} (${top.repo}) is green; merging it into ${run.defaultBranch} from #${open[0]!.number} up`);
  }

  if (request.hold) return;
  const bottom = open[0]!;
  const bottomRecord = readPr(keyOf(bottom.number))!;
  if (bottom.baseRefName !== run.defaultBranch) {
    const result = retargetTo(bottomRecord, run.defaultBranch, deps, topKey);
    if (!result.ok) return stop(bottom.number, `GitHub would not move its base to ${run.defaultBranch}: ${result.why ?? 'no reason given'}.`);
    return;
  }
  const step = prMergeStep(gated(bottom), false);
  if (step.kind === 'repair') {
    const failing = bottomRecord.failingChecks?.map((c) => c.name).join(', ');
    return stop(bottom.number, step.why === 'conflict' ? `it conflicts with ${run.defaultBranch}.` : `its checks failed${failing ? `: ${failing}` : ''}.`);
  }
  if (step.kind === 'stuck') return stop(bottom.number, `its repair stopped (${step.why}).`);
  if (step.kind !== 'merge') return;
  const result = (deps.merge ?? ((pr, method) => ghMerge(pr, method, deps.api)))(bottomRecord, request.method);
  if (!result.ok) return stop(bottom.number, result.why);
  const merging = { number: bottom.number, headSha: bottomRecord.headSha, ...(result.queued && result.id ? { asyncId: result.id } : {}), ...(result.queued && result.queueEntryId ? { queueEntryId: result.queueEntryId } : {}) };
  saveRequest({ ...current(), status: 'merging', error: undefined, stack: { ...run, merging } });
  if (result.queued) {
    return log(`queued #${bottom.number} into ${run.defaultBranch} (${request.method}) for the stack through #${top.number} (${top.repo}), as authorized by ${request.by}`);
  }
  const mergedAt = new Date(deps.now ?? Date.now()).toISOString();
  withMemberLock(bottomRecord.key, topKey, () => {
    const latest = readPr(bottomRecord.key)!;
    writePr({ ...latest, state: 'MERGED', mergedAt, ...(latest.key === topKey ? { mergeRequest: { ...latest.mergeRequest!, mergeSha: result.sha } } : {}) });
  });
  retargetChildren(bottomRecord, run.defaultBranch, deps, topKey);
  log(`merged ${bottomRecord.key} (${request.method}) into ${run.defaultBranch}, as authorized by ${request.by} for the stack through #${top.number}`);
  postNotice({ kind: 'pr-merged', text: `Merged ${bottomRecord.key} (${request.method})${result.sha ? ` at ${result.sha}` : ''}, authorized by ${request.by}.`,
    refId: bottomRecord.key, dedupeKey: `merge-complete-${bottomRecord.key}-${bottomRecord.headSha}` });
}

function noticeQueueMerge(pr: PrRecord): void {
  postNotice({ kind: 'pr-merged', text: `${pr.key} merged via the merge queue. (${pr.url})`, refId: pr.key,
    dedupeKey: `pr-merged-${pr.key}-${pr.mergedAt ?? ''}` });
}

export function mergeRequestedPrs(log: (message: string) => void, deps: PrMergeDeps = {}): void {
  const observed = deps.observed ?? observeRequestedMergeHeads(log, deps);
  const records = readPrs();
  const cfg = loadConfig();
  const chains = chainedStackTops(records);
  const coveredByChain = new Set([...chains.values()].flat());
  for (const [top, members] of chains) withPrLock(top, () => advanceChainedStack(top, members, observed, deps, cfg, log));
  for (const record of records) {
    if (!record.mergeRequest || coveredByChain.has(record.key)) continue;
    withPrLock(record.key, () => {
      const pr = readPr(record.key);
      const request = pr?.mergeRequest;
      if (!pr || !request) return;
      const batchPredatesOurMerge = request.status === 'merged' && pr.state === 'OPEN';
      if (batchPredatesOurMerge) return;
      if (request.queueStopped) return;
      if (request.queue && pr.state === 'OPEN') {
        const queue = observed.head(pr.key)?.mergeQueue;
        if (!queue) return;
        const why = mergeQueueFailure(queue, request.queue.entryId);
        if (why) {
          writePr({ ...pr, mergeRequest: { ...request, status: 'failed', error: why, queue: undefined, queueStopped: true } });
          postNotice({ kind: 'stack-stopped', text: `${pr.key}: ${why}`, refId: pr.key, dedupeKey: `queue-stopped-${pr.key}-${request.queue.entryId}` });
          log(`${pr.key}: ${why}`);
        }
        return;
      }
      const headGate = observed.mergeGate(pr.key);
      if (pr.state === 'OPEN' && !headGate) return;
      if (request.asyncMerge && pr.state === 'OPEN') {
        if (!request.asyncMerge.id) return;
        const result = (deps.api ?? ghApi)('GET', `repos/${pr.repo}/pulls/${pr.number}/merge-async/${encodeURIComponent(request.asyncMerge.id)}`);
        if (!result.ok) return log(`could not read the merge for ${pr.key}, will try again: ${result.why}`);
        if (result.json.status === 'failed') {
          const details = result.json.details as { message?: string } | undefined;
          const why = details?.message ?? 'GitHub refused the merge.';
          writePr({ ...pr, mergeRequest: { ...request, asyncMerge: undefined, status: 'failed', error: why } });
          postNotice({ kind: 'stack-stopped', text: `Could not merge ${pr.key}: ${why}`, refId: pr.key,
            dedupeKey: `merge-refused-${pr.key}-${request.asyncMerge.expectedHeadSha}-${why}` });
        }
        return;
      }
      noticeMergeWait(pr);
      const step = prMergeStep({ ...pr, checks: headGate ?? pr.checks }, openPrBelow(pr, records));
      if (step.kind === 'done') {
        if (pr.state === 'MERGED') {
          if (request.queue) noticeQueueMerge(pr);
          const complete = request.retargetPending || request.queue ? retargetChildren(pr, pr.baseRefName, deps, pr.key) : true;
          writePr({ ...pr, mergeRequest: { ...request, status: 'merged', asyncMerge: undefined, queue: undefined, mergedAt: pr.mergedAt ?? request.mergedAt, retargetPending: !complete } });
        } else {
          const { mergeRequest: _done, ...rest } = pr;
          writePr(rest);
        }
        return;
      }
      if (step.kind === 'merge') {
        writePr({ ...pr, mergeRequest: { ...request, status: 'merging', error: undefined } });
        const result = (deps.merge ?? ((pr, method) => ghMerge(pr, method, deps.api)))(pr, request.method);
        if (result.ok && result.queued) {
          writePr({ ...pr, mergeRequest: { ...request, status: 'merging', error: undefined,
            ...(result.queueEntryId ? { queue: { entryId: result.queueEntryId, headSha: pr.headSha } } : { asyncMerge: { id: result.id, expectedHeadSha: pr.headSha } }) } });
          log(`queued ${pr.key} (${request.method}), as authorized by ${request.by}; waiting for GitHub to confirm the merge`);
          return;
        }
        if (result.ok) {
          log(`merged ${pr.key} (${request.method}), as authorized by ${request.by}`);
          const mergedAt = new Date(deps.now ?? Date.now()).toISOString();
          writePr({ ...pr, state: 'MERGED', mergedAt, mergeRequest: { ...request, status: 'merged', mergeSha: result.sha, mergedAt, retargetPending: true } });
          const complete = retargetChildren(pr, pr.baseRefName, deps, pr.key);
          const merged = readPr(pr.key)!;
          writePr({ ...merged, mergeRequest: { ...merged.mergeRequest!, retargetPending: !complete } });
          postNotice({ kind: 'pr-merged', text: `Merged ${pr.key} (${request.method})${result.sha ? ` at ${result.sha}` : ''}, authorized by ${request.by}.`,
            refId: pr.key, dedupeKey: `merge-complete-${pr.key}-${pr.headSha}` });
        } else {
          writePr({ ...pr, mergeRequest: { ...request, status: 'failed', error: result.why } });
          postNotice({ kind: 'stack-stopped', text: `Could not merge ${pr.key}: ${result.why}`, refId: pr.key,
            dedupeKey: `merge-refused-${pr.key}-${pr.headSha}-${result.why}` });
          log(`could not merge ${pr.key}, will try again: ${result.why}`);
        }
        return;
      }
      actOnUnreadyStep(pr, step, request, (next) => writePr({ ...pr, mergeRequest: next }), cfg, log);
    });
  }
}

export function repairBrief(pr: PrRecord, why: 'checks' | 'conflict'): string {
  const what =
    why === 'conflict'
      ? `It conflicts with its base, \`${pr.baseRefName}\`. Merge \`${pr.baseRefName}\` into it with a merge commit and resolve the conflicts.`
      : `Its checks fail${pr.failingChecks?.length ? `: ${pr.failingChecks.map((c) => c.name).join(', ')}` : ''}. Find why, and fix it.`;
  return [
    `# Get #${pr.number} green so it merges`,
    '',
    `Chris asked the glass to merge ${pr.url} (${pr.title ?? 'untitled'}) once it's green. ${what}`,
    '',
    `- Work on its branch, \`${pr.headRefName}\`, and push to it. Don't open a new PR, rebase or force-push.`,
    `- Keep the change to what makes it green.`,
    `- Report \`done --pr ${pr.url}\` once it's pushed. lobstah merges it when its checks pass.`,
  ].join('\n');
}

export function stackChain(root: PrRecord, records: readonly PrRecord[]): PrRecord[] {
  const chain = [root];
  for (;;) {
    const top = chain.at(-1)!;
    const next = records.filter((r) => r.repo === top.repo && !!top.headRefName && r.baseRefName === top.headRefName && !chain.includes(r));
    if (next.length !== 1) return chain;
    chain.push(next[0]!);
  }
}

export function requestStackMerge(
  stackKey: string,
  by: string,
  opts: { viewer?: () => string | undefined; now?: number; cfg?: Config; records?: PrRecord[] } = {},
): StackMergeRequest {
  const cfg = opts.cfg ?? loadConfig();
  const records = opts.records ?? readPrs();
  return withPrLock(stackKey, () => {
    const root = readPr(stackKey);
    if (!root) throw new PrMergeRefused(404, 'lobstah has no record of that stack.');
    const members = stackChain(root, records);
    const open = members.filter((p) => p.state === 'OPEN');
    if (members.length < 2) throw new PrMergeRefused(409, 'That is a lone PR: use Merge when green on it.');
    if (!open.length) throw new PrMergeRefused(409, 'That stack has nothing left to merge.');
    const viewer = opts.viewer ?? (() => githubViewer());
    if (!open.every((p) => mayAutoWatch(prAuthorship(p, viewer)))) {
      throw new PrMergeRefused(403, "Only stacks of your own PRs, or a dispatch's, merge from the glass.");
    }
    const request: StackMergeRequest = root.stackMergeRequest ?? {
      at: new Date(opts.now ?? Date.now()).toISOString(),
      by,
      method: prMergeMethod(cfg, root.repo),
      numbers: members.map((p) => p.number),
    };
    writePr({ ...root, stackMergeRequest: request });
    for (const p of open) {
      const ref = parsePrRef(p.url);
      if (ref && !readWatch(ref.key)) addPrWatch(ref);
    }
    return request;
  });
}

export function cancelStackMerge(stackKey: string): 'cancelled' | 'none' | 'merging' {
  return withPrLock(stackKey, () => {
    const pr = readPr(stackKey);
    if (!pr?.stackMergeRequest) return 'none';
    if (pr.stackMergeRequest.merging) return 'merging';
    const { stackMergeRequest: _gone, ...rest } = pr;
    writePr(rest);
    return 'cancelled';
  });
}

export type GithubApi = (
  method: 'GET' | 'POST' | 'PUT' | 'PATCH',
  path: string,
  body?: unknown,
) => { ok: true; json: Record<string, unknown> } | { ok: false; why: string };

function ghApi(method: 'GET' | 'POST' | 'PUT' | 'PATCH', path: string, body?: unknown): ReturnType<GithubApi> {
  const res = spawnSync('gh', ['api', '-X', method, path, ...(body === undefined ? [] : ['--input', '-'])], {
    encoding: 'utf8',
    input: body === undefined ? undefined : JSON.stringify(body),
    timeout: 60_000,
    windowsHide: true,
  });
  if (res.status !== 0) return { ok: false, why: (res.stderr || res.stdout || `gh exited ${res.status}`).trim().split('\n')[0]! };
  try {
    return { ok: true, json: res.stdout.trim() ? (JSON.parse(res.stdout) as Record<string, unknown>) : {} };
  } catch {
    return { ok: false, why: 'GitHub answered with something that is not JSON.' };
  }
}

export interface StackMergeDeps {
  api?: GithubApi;
  now?: number;
}

export function mergeRequestedStacks(log: (message: string) => void, deps: StackMergeDeps = {}): void {
  const api = deps.api ?? ghApi;
  const cfg = loadConfig();
  for (const record of readPrs()) {
    if (!record.stackMergeRequest) continue;
    withPrLock(record.key, () => {
      const root = readPr(record.key);
      const request = root?.stackMergeRequest;
      if (!root || !request) return;
      const save = (patch: Partial<StackMergeRequest>) => writePr({ ...root, stackMergeRequest: { ...request, ...patch } });
      const clear = () => {
        const { stackMergeRequest: _gone, ...rest } = root;
        writePr(rest);
      };
      const tell = (why: string, end: boolean) => {
        const text = `Stack through #${request.numbers.at(-1)} (${root.repo}): ${why}`;
        if (request.stuck !== why) {
          log(text);
          postNotice({ kind: 'stack-stopped', text, refId: root.key, dedupeKey: `stack-merge-${root.key}-${why}` });
        }
        if (end) clear();
        else if (request.stuck !== why) save({ stuck: why });
      };
      const members = request.numbers.map((n) => (n === root.number ? root : readPr(`pr:${root.repo}#${n}`)));
      if (members.some((m) => !m)) return tell('lobstah lost track of a PR in it; ask again from the glass.', true);
      const prs = members as PrRecord[];
      const step = stackMergeStep(prs);
      if (step.kind === 'done') {
        log(`merged the stack through #${request.numbers.at(-1)} (${root.repo}), as asked from the glass`);
        return clear();
      }
      if (step.kind === 'closed') return tell(`#${step.number} closed without merging, so the stack merge stopped.`, true);
      if (request.merging) {
        const result = api(
          'GET',
          `repos/${root.repo}/pulls/${request.merging.number}/merge-async/${encodeURIComponent(request.merging.id)}`,
        );
        if (!result.ok) return log(`could not read the stack merge through #${request.merging.number}, will try again: ${result.why}`);
        if (result.json.status === 'failed') {
          const details = result.json.details as { message?: string } | undefined;
          return tell(`GitHub refused the merge: ${details?.message ?? 'no reason given'}.`, true);
        }
        return;
      }
      if (step.kind === 'merge' || (step.kind === 'wait' && step.why.includes('GitHub says blocked'))) {
        const bottom = prs.find((pr) => pr.state === 'OPEN')!;
        const observation = bottom.mergeQueue ? { ok: true as const, queue: bottom.mergeQueue } : readMergeQueue(bottom, api);
        if (!observation.ok) return tell(observation.why, false);
        if (observation.queue.enabled) {
          const top = prs.filter((pr) => pr.state === 'OPEN').at(-1)!;
          const mergeRequest: PrMergeRequest = { at: request.at, by: request.by, method: request.method,
            stack: { defaultBranch: bottom.baseRefName!, numbers: request.numbers } };
          clear();
          withMemberLock(top.key, root.key, () => writePr({ ...readPr(top.key)!, mergeRequest }));
          log(`Merging the stack through #${top.number} (${root.repo}) via the merge queue, bottom first.`);
          return;
        }
      }
      if (step.kind === 'stuck') return tell(`${step.why}. It needs you.`, false);
      if (step.kind === 'wait') return;
      if (step.kind === 'repair') {
        const pr = step.pr;
        if (pr.dispatches.length > 0) return;
        if (request.repairs?.[pr.number] === pr.headSha) return;
        const repo = repoKeyForForge(cfg, pr.repo);
        if (!repo) return log(`cannot repair ${pr.key} for its stack's merge: no configured repo has ${pr.repo} as its origin`);
        const id = randomUUID();
        enqueue({ id, repo, trapAny: true, brief: repairBrief(pr, step.why) });
        save({ repairs: { ...request.repairs, [pr.number]: pr.headSha } });
        return log(`filed repair ${id.slice(0, 8)} for ${pr.key} (${step.why}), so its stack can merge`);
      }
      const top = prs.filter((p) => p.state === 'OPEN').at(-1)!;
      let linked = request.linked;
      if (!linked) {
        const pull = api('GET', `repos/${root.repo}/pulls/${top.number}`);
        linked = pull.ok ? stackNumber(pull.json.stack) : undefined;
        if (!linked) {
          const made = api('POST', `repos/${root.repo}/stacks`, {
            pull_requests: prs.filter((p) => p.state === 'OPEN').map((p) => p.number),
          });
          if (!made.ok) return tell(`it could not be linked as a stack on GitHub: ${made.why}`, true);
          linked = stackNumber(made.json) ?? stackNumber(made.json.stack);
          if (!linked) return tell('GitHub linked no stack for it.', true);
          log(`linked ${root.repo} #${prs[0]!.number}..#${top.number} as stack ${linked} on GitHub, to merge it`);
        }
      }
      const merge = api('PUT', `repos/${root.repo}/pulls/${top.number}/merge-async`, {
        merge_method: request.method,
        sha: top.headSha,
        merge_action: 'default',
      });
      if (!merge.ok) {
        if (linked !== request.linked) save({ linked });
        return log(`could not ask GitHub to merge the stack through #${top.number}, will try again: ${merge.why}`);
      }
      const details = merge.json.details as { uuid?: string; message?: string } | undefined;
      if (merge.json.status === 'failed') return tell(`GitHub refused the merge: ${details?.message ?? 'no reason given'}.`, true);
      if (merge.json.status === 'merged') {
        log(`GitHub merged the stack through #${top.number} (${root.repo}), as asked from the glass`);
        return save({
          linked,
          merging: {
            id: details?.uuid ?? 'merged',
            number: top.number,
            headSha: top.headSha,
            at: new Date(deps.now ?? Date.now()).toISOString(),
          },
        });
      }
      if (!details?.uuid) return log(`GitHub took the stack merge through #${top.number} but named no id; will ask again`);
      save({
        linked,
        merging: { id: details.uuid, number: top.number, headSha: top.headSha, at: new Date(deps.now ?? Date.now()).toISOString() },
      });
      log(`asked GitHub to merge the stack through #${top.number} (${root.repo}) as ${request.method}, as asked from the glass`);
    });
  }
}

function stackNumber(value: unknown): number | undefined {
  const n = (value as { number?: unknown } | null | undefined)?.number;
  return typeof n === 'number' && Number.isInteger(n) && n > 0 ? n : undefined;
}
