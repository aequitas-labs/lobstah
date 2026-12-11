import type { ConfiguredTrapTarget, RepoDispatchTarget } from './configured-trap-model.js';
import type { PrEvidence } from './pr.js';
import type { WorkerMetadata } from './worker-metadata.js';
import type { PushRecord } from './pushes.js';
export const VERBS = ['working', 'needs-decision', 'blocked', 'paused', 'done', 'failed'] as const;
export type Verb = (typeof VERBS)[number];
export const TERMINAL_VERBS: readonly Verb[] = ['done', 'failed'];

export type Lane = 'work' | 'chore';

export interface DispatchLimits {
  maxTurns?: number;
  maxBudgetUsd?: number;
  wallClockSecs?: number;
}

export interface Attachment {
  name: string;
  path: string;
  bytes: number;
  type: string;
}

export interface DescriptorPr {
  url: string;
  headRefName?: string;
  headSha?: string;
  reviewThreadId?: number;
  feedbackReviewers?: string[];
}

export type DispatchSessionMode = 'fresh' | 'continue';

export interface ReviewTestLimits {
  commandSecs: number;
  draftReserveSecs: number;
  draftDir: string;
}

export interface Descriptor {
  id: string;
  repo?: string;
  target?: ConfiguredTrapTarget;
  brief: string;
  handoff?: string;
  parkContext?: string;
  sessionMode?: DispatchSessionMode;
  handoffFreshBranch?: boolean;
  harness?: string;
  harnessExplicit?: boolean;
  model?: string;
  modelExplicit?: boolean;
  effort?: string;
  limits?: DispatchLimits;
  flags?: string[];
  env?: Record<string, string>;
  followUp?: string;
  pool?: string;
  trapAny?: boolean;
  headless?: boolean;
  pr?: DescriptorPr;
  systemRepair?: { trapWaitUntil?: string };
  readOnly?: boolean;
  reviewTests?: ReviewTestLimits;
  attachments?: Attachment[];
  for?: string;
  queuedAt?: string;
}

export const WAITING_ON = ['review', 'pr', 'deploy', 'person', 'external', 'heavy'] as const;
export type WaitingOn = (typeof WAITING_ON)[number];
export const WAITING_ON_VERBS: readonly Verb[] = ['paused', 'needs-decision', 'blocked'];

export interface StatusEntry {
  at: string;
  verb: Verb;
  note?: string;
  waitingOn?: WaitingOn;
  link?: string;
  until?: string;
  reported?: true;
  reportedBy?: { trapId: string; sessionId: string };
  permissionRequest?: true;
}

export interface DispatchPrPosition {
  bottom: string;
  position: number;
  size: number;
}

export interface Evidence {
  worker?: WorkerMetadata;
  sessionId?: string;
  harness?: string;
  resumeFallback?: string;
  branch?: string;
  commits?: string[];
  prUrl?: string;
  prUrls?: string[];
  runnerPrUrl?: string;
  prPositions?: Record<string, DispatchPrPosition>;
  transcriptPath?: string;
  note?: string;
  deliveredTo?: string;
  deliveredAt?: string;
  pr?: PrEvidence;
  worktree?: string;
  worktreeOf?: string;
  pool?: string;
  worktreeReleased?: string;
  worktreeFreed?: string;
  pushes?: PushRecord[];
  harnessStopped?: { reason: 'exit-grace' | 'cancel'; afterSecs: number; at: string };
  humanGates?: string[];
}

export type EventType =
  | 'session'
  | 'turn-start'
  | 'turn-end'
  | 'background'
  | 'tool-start'
  | 'tool-end'
  | 'text'
  | 'thinking'
  | 'error'
  | 'runner';

export interface NormalizedEvent {
  at: string;
  type: EventType;
  data?: Record<string, unknown>;
}

export interface RunnerInfo {
  preparationDeadline?: string;
  pid: number;
  startedAt: string;
  processStartTime?: string;
  attempts: number;
}

export function dispatchTarget(descriptor: Descriptor): RepoDispatchTarget | ConfiguredTrapTarget {
  if (descriptor.target) {
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(descriptor.id)) throw new Error('invalid configured dispatch id');
    if (descriptor.target.kind !== 'configured-trap' || !/^[a-z][a-z0-9-]{0,63}$/.test(descriptor.target.profile) || !/^[A-Za-z0-9_-]+$/.test(descriptor.target.grounds) || !['terminal', 'claude-desktop'].includes(descriptor.target.surface) || descriptor.for !== `trap:${descriptor.target.profile}`) throw new Error('invalid configured trap target');
    if (descriptor.repo || descriptor.pool || descriptor.trapAny || descriptor.pr || descriptor.followUp) throw new Error('configured trap dispatches cannot carry repo, pool, PR or follow-up metadata');
    return descriptor.target;
  }
  if (!descriptor.repo) throw new Error('repo dispatch requires a repo');
  return { kind: 'repo', repo: descriptor.repo };
}
