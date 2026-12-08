import * as fs from 'node:fs';
import * as path from 'node:path';
import { uniqueTempPath, lobstahHome } from '@lobstah/core';
import type { Verb } from '@lobstah/core';

export interface MapEntry {
  uuid: string;
  kind: 'issue' | 'review';
  createdAt: string;
  heldOnly?: boolean;
  deliveredAsAnswer?: boolean;
  lastReported?: Verb;
  reportedPrs?: string;
  lastInboundAt?: string;
  recovered?: boolean;
  attempts?: number;
  released?: boolean;
  liveCommentId?: string;
  liveCommentAt?: string;
  liveCommentBody?: string;
  liveCommentFingerprint?: string;
  liveCommentVerb?: Verb;
  liveCommentUnavailable?: boolean;
}

export interface StackAdvance {
  parent: number;
  from: string;
  updateHead?: string;
}

export interface PendingStackMerge {
  number: number;
  uuid?: string;
  enqueued?: boolean;
  members: number[];
}

export interface StackRetry {
  failures: number;
  retryAt: number;
  stopped: boolean;
}

interface StateFile {
  map: Record<string, MapEntry>;
  consumedApprovals: Record<string, string>;
  requestedReviews: Record<string, string>;
  stackHolds?: Record<string, string>;
  stackRetries?: Record<string, StackRetry>;
  stackAdvances?: Record<string, StackAdvance>;
  stackMerges?: Record<string, PendingStackMerge>;
  rebases: Record<string, { uuid: string; failed?: boolean }>;
}

export class PickupState {
  private file: string;
  private data: StateFile;

  constructor(dir = path.join(lobstahHome(), 'pickup')) {
    fs.mkdirSync(dir, { recursive: true });
    this.file = path.join(dir, 'state.json');
    this.data = fs.existsSync(this.file)
      ? (JSON.parse(fs.readFileSync(this.file, 'utf8')) as StateFile)
      : { map: {}, consumedApprovals: {}, requestedReviews: {}, rebases: {} };
    this.data.map ??= {};
    this.data.consumedApprovals ??= {};
    this.data.requestedReviews ??= {};
    this.data.rebases ??= {};
  }

  private save(): void {
    const tmp = uniqueTempPath(this.file);
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    fs.renameSync(tmp, this.file);
  }

  get(key: string): MapEntry | undefined {
    return this.data.map[key];
  }
  entries(): Array<[string, MapEntry]> {
    return Object.entries(this.data.map);
  }
  set(key: string, entry: MapEntry): void {
    this.data.map[key] = entry;
    this.save();
  }
  update(key: string, patch: Partial<MapEntry>): void {
    const cur = this.data.map[key];
    if (!cur) return;
    this.data.map[key] = { ...cur, ...patch };
    this.save();
  }

  releaseIssue(key: string): void {
    const entry = this.get(key);
    if (entry?.kind !== 'issue' || entry.lastReported !== 'failed') return;
    this.update(key, { released: true, attempts: entry.attempts ?? 1 });
  }

  approvalConsumed(dedupKey: string): boolean {
    return dedupKey in this.data.consumedApprovals;
  }
  consumeApproval(dedupKey: string): void {
    this.data.consumedApprovals[dedupKey] = new Date().toISOString();
    this.save();
  }

  reviewRequested(prKey: string, headSha: string): boolean {
    return this.data.requestedReviews[prKey] === headSha;
  }
  markReviewRequested(prKey: string, headSha: string): void {
    this.data.requestedReviews[prKey] = headSha;
    this.save();
  }

  stackRetry(key: string): StackRetry | undefined { return this.data.stackRetries?.[key]; }
  setStackRetry(key: string, retry: StackRetry): void { (this.data.stackRetries ??= {})[key] = retry; this.save(); }
  clearStackRetry(key: string): void { delete this.data.stackRetries?.[key]; this.save(); }

  newStackHold(key: string, reason: string): boolean {
    if (this.data.stackHolds?.[key] === reason) return false;
    (this.data.stackHolds ??= {})[key] = reason; this.save(); return true;
  }
  stackMergeEntries(source: string): Array<[string, PendingStackMerge]> {
    return Object.entries(this.data.stackMerges ?? {}).filter(([key]) => key.startsWith(source + ':stack:'));
  }

  stackAdvance(key: string): StackAdvance | undefined { return this.data.stackAdvances?.[key]; }
  setStackAdvance(key: string, step: StackAdvance): void {
    (this.data.stackAdvances ??= {})[key] = step; this.save();
  }
  clearStackAdvance(key: string): void { delete this.data.stackAdvances?.[key]; this.save(); }
  stackMerge(key: string): PendingStackMerge | undefined { return this.data.stackMerges?.[key]; }
  setStackMerge(key: string, pending: PendingStackMerge): void { (this.data.stackMerges ??= {})[key] = pending; this.save(); }
  clearStackMerge(key: string): void { delete this.data.stackMerges?.[key]; this.save(); }

  rebase(prKey: string): { uuid: string; failed?: boolean } | undefined {
    return this.data.rebases[prKey];
  }
  setRebase(prKey: string, uuid: string): void {
    this.data.rebases[prKey] = { uuid };
    this.save();
  }
  failRebase(prKey: string): void {
    const cur = this.data.rebases[prKey];
    if (cur) {
      cur.failed = true;
      this.save();
    }
  }
  clearRebase(prKey: string): void {
    delete this.data.rebases[prKey];
    this.save();
  }
}
