import type { PrRecord } from './prs.js';
import type { LatestCheckOutcome, PrEvidence } from './pr.js';
import { isMergeable } from './pr.js';

export type PrMergeMethod = 'merge' | 'squash' | 'rebase';
export const PR_MERGE_METHODS: readonly PrMergeMethod[] = ['merge', 'squash', 'rebase'];

export function requiresStackedMergeEndpoint(message: string): boolean {
  return /\b403\b/.test(message) && /Merging stacked PRs via this endpoint is not supported/i.test(message);
}

export interface PrMergeRequest {
  at: string;
  by: string;
  method: PrMergeMethod;
  note?: string;
  hold?: string;
  status?: 'waiting' | 'failed' | 'conflict' | 'merging' | 'merged';
  queue?: { entryId: string; headSha: string };
  queueStopped?: boolean;
  asyncMerge?: { id?: string; expectedHeadSha: string };
  mergeSha?: string;
  mergedAt?: string;
  error?: string;
  retargetPending?: boolean;
  repair?: { dispatchId: string; headSha: string };
  stuckHeadSha?: string;
  stack?: ChainedStackRun;
}

export function activeMergeWhenGreen(pr: Pick<PrRecord, 'state' | 'mergeRequest'>): boolean {
  return pr.state === 'OPEN' && !!pr.mergeRequest && pr.mergeRequest.status !== 'merged';
}

export interface ChainedStackRun {
  defaultBranch: string;
  numbers: number[];
  merging?: { number: number; headSha: string; asyncId?: string; queueEntryId?: string };
  stopped?: { number: number; why: string };
}

export function headCheckGate(outcomes: readonly LatestCheckOutcome[], readInFull: boolean): PrEvidence['checks'] {
  const count = (outcome: LatestCheckOutcome['outcome']) => outcomes.filter((c) => c.outcome === outcome).length;
  const requiredOutcomeUnsettled = outcomes.some((c) => c.outcome === 'unknown' && c.required !== false);
  return {
    total: outcomes.length,
    passed: count('passed'),
    failed: count('failed'),
    pending: count('pending'),
    ...(!readInFull || requiredOutcomeUnsettled ? { unknown: 'latest run' as const } : {}),
  };
}

export interface StackMergeRequest {
  at: string;
  by: string;
  method: PrMergeMethod;
  numbers: number[];
  linked?: number;
  merging?: { id: string; number: number; headSha: string; at: string };
  repairs?: Record<string, string>;
  stuck?: string;
}

export type StackMergeStep =
  | { kind: 'merge' }
  | { kind: 'repair'; pr: PrRecord; why: 'checks' | 'conflict' }
  | { kind: 'stuck'; why: string }
  | { kind: 'wait'; why: string }
  | { kind: 'done' }
  | { kind: 'closed'; number: number };

export function stackMergeStep(members: readonly PrRecord[]): StackMergeStep {
  const closed = members.find((p) => p.state === 'CLOSED');
  if (closed) return { kind: 'closed', number: closed.number };
  const open = members.filter((p) => p.state === 'OPEN');
  if (!open.length) return { kind: 'done' };
  for (const pr of open) {
    const step = prMergeStep(pr, false);
    if (step.kind === 'stuck') return { kind: 'stuck', why: `#${pr.number}: ${step.why}` };
    if (step.kind === 'repair') return { kind: 'repair', pr, why: step.why };
    if (step.kind === 'wait') return { kind: 'wait', why: `#${pr.number} is ${step.why}` };
  }
  return { kind: 'merge' };
}

export type PrMergeStep =
  | { kind: 'merge' }
  | { kind: 'repair'; why: 'checks' | 'conflict' }
  | { kind: 'stuck'; why: string }
  | { kind: 'wait'; why: string }
  | { kind: 'done' };

export const STACK_BELOW_MERGES_FIRST = 'a PR below it in its stack merges first';

export function prMergeStep(pr: PrRecord, belowOpen: boolean): PrMergeStep {
  if (pr.state !== 'OPEN') return { kind: 'done' };
  if (pr.mergeRequest?.hold) return { kind: 'wait', why: `held: ${pr.mergeRequest.hold}` };
  if (pr.checks?.unknown) return { kind: 'wait', why: 'checks unknown' };
  const stoppedRepair = pr.repair && (pr.repair.status === 'gave-up' || pr.repair.status === 'blocked') && pr.repair.headSha === pr.headSha
    ? { kind: 'stuck' as const, why: pr.repair.reason ?? `repair ${pr.repair.status}` }
    : undefined;
  if (pr.mergeStateStatus === 'DIRTY') return stoppedRepair ?? { kind: 'repair', why: 'conflict' };
  if ((pr.checks?.failed ?? 0) > 0) return stoppedRepair ?? { kind: 'repair', why: 'checks' };
  const reviewFeedback = !!pr.review?.changesRequested || (pr.review?.unresolvedThreads ?? 0) > 0;
  if (reviewFeedback && stoppedRepair) return stoppedRepair;
  if (pr.draft) return { kind: 'wait', why: 'a draft' };
  if ((pr.checks?.pending ?? 0) > 0) return { kind: 'wait', why: 'checks running' };
  if (reviewFeedback) return { kind: 'wait', why: 'review feedback' };
  if (belowOpen) return { kind: 'wait', why: STACK_BELOW_MERGES_FIRST };
  if (!isMergeable(pr.mergeStateStatus) && !(pr.mergeQueue?.enabled && pr.mergeStateStatus === 'BLOCKED')) return { kind: 'wait', why: `GitHub says ${pr.mergeStateStatus.toLowerCase().replace(/_/g, ' ')}` };
  return { kind: 'merge' };
}

export function prMergeStatus(pr: PrRecord): string {
  const request = pr.mergeRequest;
  if (!request) return '';
  if (pr.state === 'MERGED' || request.status === 'merged') return 'Merged';
  if (request.stack?.stopped) return `Stack merge stopped at #${request.stack.stopped.number}: ${request.stack.stopped.why}`;
  if (request.queueStopped) return `Merge queue stopped: ${request.error}`;
  if (request.queue || request.stack?.merging?.queueEntryId || pr.mergeQueue?.entry) return 'In merge queue';
  if (pr.mergeStateStatus === 'DIRTY') return 'Conflict';
  if ((pr.checks?.failed ?? 0) > 0) return 'CI failed';
  if (request.status === 'merging') return 'Merging';
  const step = prMergeStep(pr, false);
  if (step.kind === 'stuck') return `Repair stopped: ${step.why}`;
  if (step.kind === 'wait' && step.why === 'review feedback') return 'Waiting on review feedback';
  if (request.stack) return 'Merging the stack';
  if (request.error) return `Merge failed: ${request.error}`;
  return 'Waiting on CI';
}
