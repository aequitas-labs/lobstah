import { HIDDEN_MARKER, hiddenMarker } from '@lobstah/core';
import type { DescriptorPr, Evidence, Verb } from '@lobstah/core';

export interface WorkItem {
  /** The existing PR and precise originating thread for a feedback round. */
  pr?: DescriptorPr;
  /** Stable tracker key, e.g. "linear:BAS-12" or "gh:owner/repo#pr34@rv567". */
  key: string;
  kind: 'issue' | 'review';
  /**
   * For review items: what the rounds are about (e.g. "gh:owner/repo#pr34").
   * Rounds sharing a subject serialize — the dispatch loop holds a new round
   * while a prior one is in flight, and forks the newest finished round so
   * feedback lands on the latest session in the chain.
   */
  subject?: string;
  /** Lobstah repo key, resolved by the source from its routing config. */
  repoKey: string;
  title: string;
  brief: string;
  /** For review items: the implementation dispatch to fork (from the branch name or reported evidence). */
  followUp?: string;
  /**
   * For review items: every event that opened this round is the configured
   * identity's own comment, held while an earlier lobstah run on the PR
   * worked. The round drops the identity's unmarked comments made during its
   * own run, so a worker that forgets the marker costs one round, not a loop.
   */
  heldOnly?: boolean;
}

/** A lobstah run on a PR (the implementation dispatch or a feedback round) and when it worked. */
export interface PrRun {
  start: string;
  /** When it finished; absent while it still runs. */
  end?: string;
  /** The round was opened only by held identity comments. */
  heldOnly?: boolean;
}

/** What the dispatch loop tells a poll about the runs already on a PR. */
export interface PollContext {
  /** The runs on a review subject: its implementation dispatch, then its rounds. */
  runs(subject: string, followUp: string): PrRun[];
}

export interface TrackedItem {
  key: string;
  open: boolean;
}

/** A source translates tracker vocabulary to lobstah vocabulary and nothing else. */
export interface Source {
  name: string;
  /**
   * Whether a pickup-ledger key is this source's. Every source shares one
   * ledger, so a loop that walks it must skip the keys another source wrote.
   */
  owns(key: string): boolean;
  poll(ctx?: PollContext): Promise<WorkItem[]>;
  /** Tracker-side state transition — the cross-machine mutex. */
  claim(item: WorkItem): Promise<boolean>;
  /** Report embeds the dispatch UUID in the tracker trail, making the mapping reconstructible. */
  report(key: string, verb: Verb, evidence: Evidence & { uuid: string }): Promise<void>;
  /** Sources without comment editing omit these and keep transition comments. */
  createLiveComment?(key: string, body: string): Promise<string>;
  editLiveComment?(key: string, commentId: string, body: string): Promise<void>;
  inbound(key: string, since?: string): Promise<string[]>;
  /** Items the tracker currently attributes to pickup — the reconcile surface. */
  inProgress(): Promise<TrackedItem[]>;
  /** Rebuild path: recover a UUID from the tracker trail (report markers). */
  recoverUuid(key: string): Promise<string | undefined>;
  /** Orphan reset: put the item back in its start state with a note. */
  reset(key: string, note: string): Promise<void>;
}

export interface PrCandidate {
  number: number;
  url: string;
  author: string;
  headSha: string;
  headRef: string;
  /** The branch the PR merges into. */
  baseRef?: string;
  /** Same-repository default branch and GitHub's linked stack, when present. */
  defaultBranch?: string;
  linkedStack?: { number: number; position: number; size: number; base: string };
  /** Other authors remain visible as stack boundaries but cannot be merged by pickup. */
  eligible?: boolean;
  labels: string[];
  assignees: string[];
  /** Latest review per author. */
  reviews: Array<{ id: number; author: string; state: 'APPROVED' | 'CHANGES_REQUESTED' | string; sha: string;
    /** The forge adapter verified that this review's PR patch matches the current head. */
    unchanged?: boolean }>;
  /** GitHub mergeable_state: clean | unstable | behind | dirty | blocked | ... */
  mergeableState: string;
}

export interface MergeSource {
  name: string;
  mergeCandidates(): Promise<PrCandidate[]>;
  refresh(number: number): Promise<PrCandidate | undefined>;
  /** How a PR that left the open set left it — for the persisted merge view. */
  disposition(number: number): Promise<'open' | 'merged' | 'closed'>;
  /** "owner/name" for the persisted merge view. */
  forgeRepo(): string;
  updateBranch(number: number): Promise<void>;
  /** Ask previous approvers to review the current head again. */
  requestReview(number: number, reviewers: string[]): Promise<void>;
  /** An async result is accepted, but disposition must still confirm the merge. */
  merge(number: number, method: string, expectedHeadSha?: string): Promise<void | AsyncMergeResult>;
  /** Retarget without rewriting commits. */
  retarget?(number: number, branch: string): Promise<void>;
  /** Refresh the current head's checks; absent checks wait after a stack update. */
  checks?(number: number, head: string): Promise<'green' | 'pending' | 'red'>;
  /** Whether the default branch is already included in this head. */
  includesBase?(number: number): Promise<boolean>;
  linkedMembers?(stack: number): Promise<number[]>;
  mergeLinked?(number: number, method: string, head: string): Promise<AsyncMergeResult>;
  linkedResult?(number: number, uuid: string): Promise<AsyncMergeResult>;
  comment(number: number, text: string): Promise<void>;
  addLabel(number: number, label: string): Promise<void>;
  /** Lobstah repo key for rebase chores against this forge repo. */
  repoKey(): string;
}

export interface MergePolicy {
  enabled: boolean;
  method: string;
  approvers: string[];
  assigneeApproves: boolean;
  restrictedLabels: string[];
  scope: 'own' | 'all';
}

export const DEFAULT_MERGE_POLICY: MergePolicy = {
  enabled: false,
  method: 'squash',
  approvers: [],
  assigneeApproves: true,
  restrictedLabels: [],
  scope: 'own',
};

export const MARKER = /\[lobstah:([0-9a-f-]{36})\]/;
export function marker(uuid: string): string {
  return `[lobstah:${uuid}]`;
}

/** Whether lobstah wrote this comment: it carries either marker. */
export function lobstahWrote(body: string | null | undefined): boolean {
  return !!body && (MARKER.test(body) || HIDDEN_MARKER.test(body));
}

/** A note lobstah posts, marked: led by the dispatch marker when one backs it, else ending with the hidden one. */
export function markedNote(text: string, uuid?: string): string {
  return uuid ? `${marker(uuid)} ${text}` : `${text}\n\n${hiddenMarker()}`;
}

/** A native stack merge is accepted before GitHub has evaluated all rules. */
export interface AsyncMergeResult {
  status: 'pending' | 'merged' | 'enqueued' | 'failed';
  details: { uuid?: string; message?: string; sha?: string; expected_head_sha?: string; merge_method?: string };
}
