import { HIDDEN_MARKER, hiddenMarker } from '@lobstah/core';
import type { DescriptorPr, Evidence, Verb } from '@lobstah/core';

export interface WorkItem {
  pr?: DescriptorPr;
  key: string;
  kind: 'issue' | 'review';
  subject?: string;
  repoKey: string;
  title: string;
  brief: string;
  followUp?: string;
  heldOnly?: boolean;
  personFeedback?: string;
}

export interface PrRun {
  start: string;
  end?: string;
  heldOnly?: boolean;
}

export interface PollContext {
  runs(subject: string, followUp: string): PrRun[];
}

export interface TrackedItem {
  key: string;
  open: boolean;
}

export interface Source {
  name: string;
  owns(key: string): boolean;
  poll(ctx?: PollContext): Promise<WorkItem[]>;
  claim(item: WorkItem): Promise<boolean>;
  report(key: string, verb: Verb, evidence: Evidence & { uuid: string }): Promise<void>;
  createLiveComment?(key: string, body: string): Promise<string>;
  editLiveComment?(key: string, commentId: string, body: string): Promise<void>;
  inbound(key: string, since?: string): Promise<string[]>;
  inProgress(): Promise<TrackedItem[]>;
  recoverUuid(key: string): Promise<string | undefined>;
  reset(key: string, note: string): Promise<void>;
}

type GithubMergeableState = 'clean' | 'unstable' | 'behind' | 'dirty' | 'blocked' | 'draft' | (string & {});

export interface PrCandidate {
  number: number;
  url: string;
  author: string;
  headSha: string;
  headRef: string;
  baseRef?: string;
  defaultBranch?: string;
  linkedStack?: { number: number; position: number; size: number; base: string };
  eligible?: boolean;
  labels: string[];
  assignees: string[];
  reviews: Array<{ id: number; author: string; state: 'APPROVED' | 'CHANGES_REQUESTED' | string; sha: string;
    unchanged?: boolean }>;
  mergeableState: GithubMergeableState;
}

export interface MergeSource {
  name: string;
  mergeCandidates(): Promise<PrCandidate[]>;
  refresh(number: number): Promise<PrCandidate | undefined>;
  disposition(number: number): Promise<'open' | 'merged' | 'closed'>;
  forgeRepo(): string;
  updateBranch(number: number): Promise<void>;
  requestReview(number: number, reviewers: string[]): Promise<void>;
  merge(number: number, method: string, expectedHeadSha?: string): Promise<void | AsyncMergeResult>;
  retarget?(number: number, branch: string): Promise<void>;
  checks?(number: number, head: string): Promise<'green' | 'pending' | 'red'>;
  includesBase?(number: number): Promise<boolean>;
  linkedMembers?(stack: number): Promise<number[]>;
  mergeLinked?(number: number, method: string, head: string): Promise<AsyncMergeResult>;
  linkedResult?(number: number, uuid: string): Promise<AsyncMergeResult>;
  comment(number: number, text: string): Promise<void>;
  addLabel(number: number, label: string): Promise<void>;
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

const REVIEW_TOOL_MARKER = /<!-- lobstah:review [^>]+ -->/;
const HIDDEN_MARKERS = new RegExp(HIDDEN_MARKER.source, 'g');

export function reviewToolWrote(body: string | null | undefined): boolean {
  return !!body && REVIEW_TOOL_MARKER.test(body);
}

export function lobstahWrote(body: string | null | undefined): boolean {
  if (!body) return false;
  const workerMarkers: string[] = [...body.matchAll(HIDDEN_MARKERS)].map(([found]) => found).filter((found) => !reviewToolWrote(found));
  return MARKER.test(body) || workerMarkers.length > 0;
}

export function markedNote(text: string, uuid?: string): string {
  return uuid ? `${marker(uuid)} ${text}` : `${text}\n\n${hiddenMarker()}`;
}

export interface AsyncMergeResult {
  status: 'pending' | 'merged' | 'enqueued' | 'failed';
  details: { uuid?: string; message?: string; sha?: string; expected_head_sha?: string; merge_method?: string };
}
