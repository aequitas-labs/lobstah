import * as fs from 'node:fs';
import type { PrMergeRequest, StackMergeRequest } from './pr-merge.js';
import * as path from 'node:path';
import { uniqueTempPath, atomicRenameSync, lobstahHome } from './paths.js';
import { withDirLock } from './dir-lock.js';
import { parsePrRef, prStandingKinds } from './pr.js';
import type { PrEvidence, PrStandingKind } from './pr.js';

export interface PrRecord extends PrEvidence {
  observedHeadShas?: string[];
  key: string;
  repo: string;
  dispatches: string[];
  standingSince: Partial<Record<PrStandingKind, string>>;
  observations?: number;
  firstSeenAt?: string;
  headSince?: string;
  baseSince?: string;
  failingSince?: string;
  humanGates?: string[];
  repairStreak?: RepairStreak;
  repairCooldown?: { dispatchId: string; endedAt?: string; released?: true };
  mergeRequest?: PrMergeRequest;
  stackMergeRequest?: StackMergeRequest;
  waitedOnBy?: string;
}

export interface RepairStreak {
  count: number;
  lastRepairId?: string;
  startHead?: string;
  stoppedHead?: string;
}

function failingKey(pr: PrEvidence): string {
  return (pr.failingChecks ?? [])
    .map((c) => `${c.name}\0${c.detailsUrl ?? ''}`)
    .sort()
    .join('\n');
}

function sinceOf(same: boolean, before: string | undefined, previousObservation: string | undefined, now: string): string {
  return same ? (before ?? previousObservation ?? now) : now;
}

export interface PrOrderable {
  url: string;
  number: number;
  firstSeenAt?: string;
}

export function prFirstSeenFloor(prs: readonly PrOrderable[]): string {
  let floor = '';
  for (const p of prs) if (p.firstSeenAt && (!floor || p.firstSeenAt < floor)) floor = p.firstSeenAt;
  return floor;
}

export function prNewestFirst(prs: readonly PrOrderable[]): (a: PrOrderable, b: PrOrderable) => number {
  const floor = prFirstSeenFloor(prs);
  const at = (p: PrOrderable) => p.firstSeenAt || floor;
  return (a, b) => at(b).localeCompare(at(a)) || b.number - a.number || a.url.localeCompare(b.url);
}

export function prsDir(): string {
  return path.join(lobstahHome(), 'prs');
}

export function prRecordFile(key: string): string {
  const ref = parsePrRef(key);
  if (!ref) throw new Error(`not a PR key: ${key}`);
  const safe = (s: string) => s.replace(/[^A-Za-z0-9._-]/g, '_');
  return path.join(prsDir(), `${safe(ref.owner)}__${safe(ref.repo)}__${ref.number}.json`);
}

export function readPr(key: string): PrRecord | undefined {
  try {
    return JSON.parse(fs.readFileSync(prRecordFile(key), 'utf8')) as PrRecord;
  } catch {
    return undefined;
  }
}

export function readPrs(): PrRecord[] {
  let files: string[];
  try {
    files = fs.readdirSync(prsDir()).filter((f) => f.endsWith('.json'));
  } catch {
    return [];
  }
  return files.flatMap((f) => {
    try {
      const r = JSON.parse(fs.readFileSync(path.join(prsDir(), f), 'utf8')) as PrRecord;
      return typeof r.key === 'string' && typeof r.url === 'string' ? [r] : [];
    } catch {
      return [];
    }
  });
}

export function withPrLock<T>(key: string, action: () => T): T {
  fs.mkdirSync(prsDir(), { recursive: true });
  return withDirLock(`${prRecordFile(key)}.lock`, action, {
    staleMs: 120_000,
    waitMs: 10_000,
    busy: () => new Error(`PR record locked: ${key}`),
  });
}

export function recordPrDispatch(key: string, dispatchId: string): void {
  if (!readPr(key)) return;
  withPrLock(key, () => {
    const record = readPr(key);
    if (record && !(record.dispatches ?? []).includes(dispatchId)) writePr({ ...record, dispatches: [...(record.dispatches ?? []), dispatchId] });
  });
}

function latestReviewTimestamp(observed?: string, recorded?: string): string | undefined {
  if (!observed) return recorded;
  return !recorded || Date.parse(observed) > Date.parse(recorded) ? observed : recorded;
}

function hasNewReviewerInput(observed: PrEvidence, recorded: PrRecord): boolean {
  const newer = (next?: string, previous?: string): boolean =>
    !!next && Date.parse(next) > Date.parse(previous ?? '1970-01-01');
  return newer(observed.review?.lastChangesRequestedAt, recorded.review?.lastChangesRequestedAt) ||
    newer(observed.review?.lastInlineCommentAt, recorded.review?.lastInlineCommentAt);
}

export function upsertPr(pr: PrEvidence, dispatchId?: string): { before?: PrRecord; after: PrRecord } {
  const ref = parsePrRef(pr.url);
  if (!ref) throw new Error(`not a PR url: ${pr.url}`);
  return withPrLock(ref.key, () => {
    const before = readPr(ref.key);
    const firstSeenAt = before?.firstSeenAt ?? (before ? prFirstSeenFloor(readPrs()) || pr.observedAt : pr.observedAt);
    const dispatches = [...(before?.dispatches ?? [])];
    if (dispatchId && !dispatches.includes(dispatchId)) dispatches.push(dispatchId);
    const merged = { ...(before ?? {}), ...pr, failingChecks: pr.failingChecks } as PrEvidence;
    const standingSince: PrRecord['standingSince'] = {};
    for (const kind of prStandingKinds(merged)) {
      standingSince[kind] = kind === 'pr:ready' && before?.headSha !== pr.headSha
        ? pr.observedAt
        : before?.standingSince?.[kind] ?? pr.observedAt;
    }
    const after: PrRecord = {
      ...merged,
      key: ref.key,
      repo: `${ref.owner}/${ref.repo}`,
      dispatches,
      observedHeadShas: [...new Set([...(before?.observedHeadShas ?? []), before?.headSha, pr.headSha].filter((s): s is string => !!s))],
      standingSince,
      ...(merged.review ? { review: { ...merged.review,
        lastChangesRequestedAt: latestReviewTimestamp(merged.review.lastChangesRequestedAt, before?.review?.lastChangesRequestedAt),
        lastInlineCommentAt: latestReviewTimestamp(merged.review.lastInlineCommentAt, before?.review?.lastInlineCommentAt),
      } } : {}),
      observations: (before?.observations ?? 0) + 1,
      firstSeenAt,
      headSince: sinceOf(before?.headSha === pr.headSha, before?.headSince, before?.observedAt, pr.observedAt),
      baseSince: sinceOf(
        !!before && before.baseRefName === pr.baseRefName && before.baseSha === (pr.baseSha ?? before.baseSha),
        before?.baseSince,
        before?.observedAt,
        pr.observedAt,
      ),
      ...(pr.failingChecks?.length
        ? { failingSince: sinceOf(!!before && failingKey(before) === failingKey(pr), before?.failingSince, before?.observedAt, pr.observedAt) }
        : { failingSince: undefined }),
      repair: before?.headSha === pr.headSha ? before?.repair : undefined,
      ...(pr.state === 'OPEN' ? {} : { repairStreak: undefined }),
    };
    if (before && hasNewReviewerInput(pr, before)) {
      after.repairStreak = undefined;
      if (after.repair?.status === 'repairing') after.repair = { ...after.repair, attempts: 0, checks: undefined, observationsAtRepair: undefined };
      else if (after.repair?.status !== 'blocked') after.repair = undefined;
    }
    writePr(after);
    return { before, after };
  });
}

export function setPrTitle(key: string, title: string): boolean {
  return withPrLock(key, () => {
    const record = readPr(key);
    if (!record) return false;
    writePr({ ...record, title });
    return true;
  });
}

export function writePr(pr: PrRecord): void {
  fs.mkdirSync(prsDir(), { recursive: true });
  const file = prRecordFile(pr.key);
  const tmp = uniqueTempPath(file);
  fs.writeFileSync(tmp, `${JSON.stringify(pr, null, 2)}\n`);
  atomicRenameSync(tmp, file);
}

export function removePr(key: string): boolean {
  const file = prRecordFile(key);
  const existed = fs.existsSync(file);
  fs.rmSync(file, { force: true });
  return existed;
}

export function resetRepairStreaks(key?: string): string[] {
  const reset: string[] = [];
  const lastRepair = (pr: PrRecord) => pr.repairCooldown?.dispatchId ?? pr.repairStreak?.lastRepairId ?? pr.repair?.dispatchId;
  for (const pr of key === undefined ? readPrs() : [readPr(key)].filter((p): p is PrRecord => p !== undefined)) {
    if (!pr.repairStreak && (!lastRepair(pr) || pr.repairCooldown?.released)) continue;
    withPrLock(pr.key, () => {
      const current = readPr(pr.key);
      if (!current || (!current.repairStreak && (!lastRepair(current) || current.repairCooldown?.released))) return;
      const stopped = current.repair?.status === 'gave-up' && current.repairStreak?.stoppedHead !== undefined;
      const cooldown = current.repairCooldown ?? (lastRepair(current) ? { dispatchId: lastRepair(current)! } : undefined);
      const { repairStreak: _streak, ...rest } = current;
      writePr({ ...rest, ...(cooldown ? { repairCooldown: { ...cooldown, released: true } } : {}), ...(stopped ? { repair: undefined } : {}) } as PrRecord);
      reset.push(pr.key);
    });
  }
  return reset;
}
