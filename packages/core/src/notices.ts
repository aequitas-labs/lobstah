import fs from 'node:fs';
import * as path from 'node:path';
import { uniqueTempPath, atomicRenameSync, lobstahHome } from './paths.js';
import { readStackEpochs, repoKey, stackReadyEnabled, stackStateHash } from './pr-stacks.js';
import { loadConfig } from './config.js';
import type { Config } from './config.js';
import { dispatchProgress } from './dispatch-progress.js';
import { groundsList } from './helm.js';
import { storageGrounds } from './grounds-name.js';
import { storedDescriptor } from './queue.js';
import { parsePrRef } from './pr.js';
import { readPr } from './prs.js';
import { prStackSnapshotCurrent } from './pr-poll.js';
import { readWatch } from './watch.js';
import { withDirLock } from './dir-lock.js';
import { threadNoticeStands } from './threads.js';
import { staleThreadNoticeStands } from './stale-threads.js';
import { reviewFleetCauses } from './review-fleet.js';
import { readReview } from './reviews.js';

export type NoticeKind =
  | 'lobstah-upgraded'
  | 'usage-limit'
  | 'usage-limit-warning'
  | 'usage-limit-reset'
  | 'trap-profile-missing'
  | 'assistance-result'
  | 'trap-signed-on'
  | 'trap-listening'
  | 'trap-available'
  | 'trap-batch'
  | 'trap-claim-idle'
  | 'trap-claim-released'
  | 'trap-not-receiving'
  | 'trap-stalled'
  | 'codex-wake-blocked'
  | 'codex-hooks-stale'
  | 'codex-plugin-hooks'
  | 'dispatch-progress'
  | 'trap-idle-working'
  | 'trap-stowed'
  | 'trap-defective'
  | 'trap-ghosted'
  | 'trap-starting'
  | 'trap-start-failed'
  | 'trap-branch-rewritten'
  | 'trap-branch-held'
  | 'trap-request'
  | 'decision-answer'
  | 'thread'
  | 'thread-stale'
  | 'bait-orphaned'
  | 'message-bounced'
  | 'pr-merged'
  | 'pr-closed'
  | 'stack-ready'
  | 'stack-merged'
  | 'stack-stopped'
  | 'watch-held'
  | 'watch-failing'
  | 'watch-recovered'
  | 'rate-limited'
  | 'rate-limit-recovered'
  | 'review-fleet-held'
  | 'disk-held'
  | 'disk-cleared'
  | 'caches-cleared'
  | 'worktree-released'
  | 'worktree-repaired'
  | 'chore-worktree-kept'
  | 'push-failed'
  | 'repair-stopped'
  | 'pool-out'
  | 'pool-returned'
  | 'heavy-line-long'
  | 'wharf-mirror-stale'
  | 'heavy-over-limit';

export const QUIET_NOTICE_KINDS: readonly NoticeKind[] = ['trap-listening', 'trap-starting', 'trap-signed-on', 'trap-stowed', 'pool-returned', 'heavy-line-long'];

export interface Notice {
  seq: string;
  kind: NoticeKind;
  at: string;
  text: string;
  refId?: string;
  url?: string;
  repo?: string;
  grounds?: string;
  by?: string;
  quiet?: boolean;
  stateHash?: string;
}

export function noticesDir(): string {
  return path.join(lobstahHome(), 'notices');
}

function cursorFile(): string {
  return path.join(noticesDir(), '.cursor');
}

export function noticeFilterForGrounds(grounds: string, cfg: Config): (notice: Notice) => boolean {
  const configured = groundsList(cfg);
  const reader = storageGrounds(grounds, cfg);
  const groundsForRepo = (repo: string | undefined): string | undefined =>
    repo === undefined ? undefined : configured.find((entry) => entry.repos.includes(repoKey(cfg, repo)))?.name;
  return (notice: Notice): boolean => {
    const explicit = configured.find((entry) => entry.name === storageGrounds(notice.grounds ?? '', cfg))?.name;
    const owner = explicit ?? groundsForRepo(notice.repo);
    if (owner) return owner === reader;
    const dispatchIds: Array<string | undefined> = [notice.refId];
    for (const value of [notice.refId, notice.url]) {
      const ref = value ? parsePrRef(value) : undefined;
      if (!ref) continue;
      const watchOwner = readWatch(ref.key)?.owner;
      if (watchOwner?.startsWith('dispatch:')) dispatchIds.push(watchOwner.slice('dispatch:'.length));
      dispatchIds.push(...(readPr(ref.key)?.dispatches ?? []).slice().reverse());
    }
    for (const id of dispatchIds) {
      if (!id) continue;
      const dispatch = storedDescriptor(id, 'work') ?? storedDescriptor(id, 'chore');
      const target = configured.find((entry) => entry.name === dispatch?.target?.grounds)?.name;
      const dispatchGrounds = target ?? groundsForRepo(dispatch?.repo);
      if (dispatchGrounds) return dispatchGrounds === reader;
    }
    return true;
  };
}

function consumeNotices(filter: ((notice: Notice) => boolean) | undefined, consume: boolean): Notice[] {
  fs.mkdirSync(noticesDir(), { recursive: true });
  return withDirLock(`${cursorFile()}.lock`, () => {
    let seen = '';
    try {
      seen = fs.readFileSync(cursorFile(), 'utf8').trim();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    const consumedFile = path.join(noticesDir(), '.consumed');
    let consumed: Set<string>;
    try {
      const acknowledged = JSON.parse(fs.readFileSync(consumedFile, 'utf8')) as string[];
      consumed = new Set(acknowledged.filter((seq) => seq > seen));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      consumed = new Set();
    }
    const fresh = listNotices(Number.MAX_SAFE_INTEGER).filter((notice) => notice.seq > seen);
    const owned = fresh.filter((notice) => !consumed.has(notice.seq) && (!filter || filter(notice)));
    if (consume && owned.length > 0) {
      for (const notice of owned) consumed.add(notice.seq);
      const consumedTemp = uniqueTempPath(consumedFile);
      fs.writeFileSync(consumedTemp, JSON.stringify([...consumed]));
      atomicRenameSync(consumedTemp, consumedFile);
      let through = seen;
      for (const notice of fresh) {
        if (!consumed.has(notice.seq)) break;
        through = notice.seq;
      }
      if (through > seen) {
        const cursorTemp = uniqueTempPath(cursorFile());
        fs.writeFileSync(cursorTemp, through);
        atomicRenameSync(cursorTemp, cursorFile());
      }
    }
    return owned;
  }, { staleMs: 30_000, waitMs: 2000, busy: () => new Error('Notice delivery is busy. Try again.') });
}

let counter = 0;

export const NOTICE_KEEP_MS = 14 * 86400_000;
const PRUNE_EVERY_MS = 3600_000;
const SEQ_POSTED_MS_DIGITS = 15;

export function pruneNotices(now = Date.now(), keepMs = NOTICE_KEEP_MS): number {
  const dir = noticesDir();
  let removed = 0;
  let names: string[];
  try {
    names = fs.readdirSync(dir).filter((f) => f.endsWith('.json'));
  } catch {
    return 0;
  }
  const cutoff = now - keepMs;
  for (const name of names) {
    const postedMs = Number(name.slice(0, SEQ_POSTED_MS_DIGITS));
    if (!Number.isFinite(postedMs) || postedMs >= cutoff) continue;
    const file = path.join(dir, name);
    try {
      if ((JSON.parse(fs.readFileSync(file, 'utf8')) as Notice).kind === 'stack-ready') continue;
      fs.rmSync(file, { force: true });
      forgetNoticeListing(name.slice(0, -'.json'.length));
      removed++;
    } catch {
    }
  }
  return removed;
}

function createDedupeMarkerUnlessPosted(marker: string): boolean {
  try {
    fs.writeFileSync(marker, '', { flag: 'wx' });
    return true;
  } catch {
    return false;
  }
}

function pruneNoticesWhenDue(dir: string, now = Date.now()): void {
  const marker = path.join(dir, '.pruned');
  try {
    if (now - fs.statSync(marker).mtimeMs < PRUNE_EVERY_MS) return;
  } catch {
  }
  try {
    fs.writeFileSync(marker, '');
  } catch {
    return;
  }
  pruneNotices(now);
}

export function postNotice(n: {
  kind: NoticeKind;
  text: string;
  refId?: string;
  url?: string;
  repo?: string;
  grounds?: string;
  by?: string;
  dedupeKey?: string;
  quiet?: boolean;
  stateHash?: string;
}): Notice | undefined {
  const dir = noticesDir();
  fs.mkdirSync(dir, { recursive: true });
  pruneNoticesWhenDue(dir);
  if (n.dedupeKey) {
    const marker = path.join(dir, `.dedupe-${n.dedupeKey.replace(/[^A-Za-z0-9_-]/g, '_')}`);
    if (!createDedupeMarkerUnlessPosted(marker)) return undefined;
  }
  const seq = `${String(Date.now()).padStart(SEQ_POSTED_MS_DIGITS, '0')}-${process.pid}-${String(counter++).padStart(8, '0')}`;
  const notice: Notice = {
    seq,
    kind: n.kind,
    at: new Date().toISOString(),
    text: n.text,
    refId: n.refId,
    ...(n.url ? { url: n.url } : {}),
    repo: n.repo,
    ...(n.grounds ? { grounds: n.grounds } : {}),
    by: n.by,
    ...(n.quiet ? { quiet: true } : {}),
    ...(n.stateHash ? { stateHash: n.stateHash } : {}),
  };
  const file = path.join(dir, `${seq}.json`);
  const tmp = uniqueTempPath(file);
  fs.writeFileSync(tmp, JSON.stringify(notice, null, 2));
  atomicRenameSync(tmp, file);
  forgetNoticeListing(seq);
  return notice;
}

export function rewriteNotice(notice: Notice): void {
  const file = path.join(noticesDir(), `${notice.seq}.json`);
  const tmp = uniqueTempPath(file);
  fs.writeFileSync(tmp, JSON.stringify(notice));
  atomicRenameSync(tmp, file);
  forgetNoticeListing(notice.seq);
}

export function removeNotice(seq: string): void {
  fs.rmSync(path.join(noticesDir(), `${seq}.json`), { force: true });
  forgetNoticeListing(seq);
}

const noticeCache: { dir?: string; stamp?: string; names: string[]; files: Map<string, { stamp: string; notice: Notice }> } = { names: [], files: new Map() };
const dirStamp = (st: fs.Stats) => `${st.mtimeMs}:${st.ctimeMs}:${st.size}`;

function forgetNoticeListing(seq: string): void {
  noticeCache.stamp = undefined;
  noticeCache.files.delete(`${seq}.json`);
}

export function listNotices(limit = 20): Notice[] {
  const dir = noticesDir();
  let stamp: string;
  try {
    stamp = dirStamp(fs.statSync(dir));
  } catch {
    return [];
  }
  if (noticeCache.dir !== dir) {
    noticeCache.dir = dir;
    noticeCache.stamp = undefined;
    noticeCache.files.clear();
  }
  const fresh = noticeCache.stamp !== stamp;
  if (fresh) {
    try {
      noticeCache.names = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort();
    } catch {
      return [];
    }
    const names = new Set(noticeCache.names);
    for (const name of noticeCache.files.keys()) if (!names.has(name)) noticeCache.files.delete(name);
    noticeCache.stamp = stamp;
  }
  return noticeCache.names.slice(-limit).flatMap((f) => {
    const cached = noticeCache.files.get(f);
    if (cached && !fresh) return [{ ...cached.notice }];
    const file = path.join(dir, f);
    try {
      const st = fs.statSync(file);
      const fileStamp = `${st.mtimeMs}:${st.size}:${st.ino}`;
      if (cached?.stamp === fileStamp) return [{ ...cached.notice }];
      const notice = JSON.parse(fs.readFileSync(file, 'utf8')) as Notice;
      noticeCache.files.set(f, { stamp: fileStamp, notice });
      return [{ ...notice }];
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        noticeCache.files.delete(f);
        return [];
      }
      throw error;
    }
  });
}

export function unseenNotices(
  consume: boolean,
  filter?: (n: Notice) => boolean,
  wakes?: (n: Notice) => boolean,
  includeQuietKinds: readonly NoticeKind[] = [],
): Notice[] {
  const owned = consumeNotices(filter, consume);
  const progress = owned.some((n) => n.kind === 'dispatch-progress' || n.kind === 'trap-idle-working') ? dispatchProgress() : [];
  const waking = owned.filter((n) => {
    if (n.kind === 'review-fleet-held') {
      const review = n.refId ? readReview(n.refId) : undefined;
      const causes = review ? reviewFleetCauses(review).filter(cause => cause.code === 'review-queue-aged' || cause.code === 'review-recovery-exhausted') : [];
      return causes.length > 0 && JSON.stringify(causes.map(cause => [cause.code, cause.since])) === n.stateHash;
    }
    if (n.kind === 'thread-stale') return staleThreadNoticeStands(n);
    if (n.quiet || QUIET_NOTICE_KINDS.includes(n.kind)) return includeQuietKinds.includes(n.kind);
    if (n.kind === 'thread') return threadNoticeStands(n);
    if (n.kind === 'dispatch-progress' || n.kind === 'trap-idle-working') return progress.some((p) => p.id === n.refId && p.stateHash === n.stateHash);
    if (n.kind !== 'stack-ready') return true;
    const epoch = n.refId ? readStackEpochs()[n.refId] : undefined;
    if (!epoch?.ready || n.stateHash !== stackStateHash({ id: n.refId! }, epoch.epoch) || !stackReadyEnabled(loadConfig())) return false;
    const members = Object.keys(epoch.heads).map((key) => readPr(key));
    return members.every((member) => member?.state === 'OPEN') &&
      prStackSnapshotCurrent(members.filter((member) => member !== undefined));
  });
  return wakes ? waking.filter(wakes) : waking;
}
