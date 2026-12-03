import {
  activeIds,
  appendStatus,
  chainPr,
  dispatchPrUrls,
  ghPrView,
  githubBlockedUntil,
  isPrPresetWatch,
  laneOf,
  listWatches,
  mergeEvidence,
  parsePrRef,
  quietWait,
  readEvidence,
  readPr,
  readStatusLog,
  readWatch,
  removePr,
  withPrLock,
  writePr,
} from '@lobstah/core';
import type { GhPrView, Lane, PrRecord, PrRef, StatusEntry, Watch } from '@lobstah/core';
import { autoRegisterPrWatch, observePr } from './pr-watch.js';

const PR_WAITS = new Set(['pr', 'review']);

export function waitedPrs(id: string, lane: Lane, entry: StatusEntry): PrRef[] {
  const link = entry.link ? parsePrRef(entry.link) : undefined;
  const own = ownPrs(id, lane);
  if (link && !own.some((r) => r.key === link.key)) return [link];
  return own;
}

function ownPrs(id: string, lane: Lane): PrRef[] {
  const evidence = readEvidence(id, lane);
  let urls = dispatchPrUrls(evidence);
  if (urls.length === 0) {
    const chain = chainPr(id, lane)?.url;
    urls = chain
      ? [chain]
      : listWatches()
          .filter((w) => w.key.startsWith('pr:') && w.owner === `dispatch:${id}`)
          .map((w) => w.key);
  }
  return urls.map((u) => parsePrRef(u)).filter((r): r is PrRef => !!r);
}

export function waitWarning(id: string, lane: Lane, entry: StatusEntry): string | undefined {
  if (entry.verb !== 'paused' || !entry.waitingOn || !PR_WAITS.has(entry.waitingOn)) return undefined;
  if (quietWait(entry)) return undefined;
  if (waitedPrs(id, lane, entry).length > 0) return undefined;
  return (
    `no PR known for this wait: --link names no GitHub PR and the dispatch has no PR. ` +
    `A merge or close will not finish it. Report again with --link <PR url>, or report --pr <url> first.`
  );
}

export function registerWaitWatches(id: string, lane: Lane, entry: StatusEntry): Watch[] {
  try {
    if (entry.verb !== 'paused' || !entry.waitingOn || !PR_WAITS.has(entry.waitingOn)) return [];
    const own = ownPrs(id, lane);
    const link = entry.link ? parsePrRef(entry.link) : undefined;
    if (own.length === 0 || (link && !own.some((r) => r.key === link.key))) return [];
    return own.map((r) => autoRegisterPrWatch(id, r.url)).filter((w): w is Watch => !!w);
  } catch {
    return [];
  }
}

export function observeWaitedPrs(opts: { everySecs?: number; now?: number; view?: (ref: PrRef) => GhPrView } = {}): string[] {
  const now = opts.now ?? Date.now();
  const everyMs = (opts.everySecs ?? 45) * 1000;
  const view = opts.view ?? ghPrView;
  const observed: string[] = [];
  let daemonWatched: Set<string>;
  try {
    daemonWatched = new Set(
      listWatches()
        .filter(
          (w) =>
            !w.done &&
            (isPrPresetWatch(w) ||
              (w.key.startsWith('pr:') && w.owner.startsWith('dispatch:') && laneOf(w.owner.slice('dispatch:'.length)))),
        )
        .map((w) => w.key),
    );
  } catch {
    return observed;
  }
  const done = new Set<string>();
  for (const lane of ['work', 'chore'] as Lane[]) {
    let ids: string[];
    try {
      ids = activeIds(lane);
    } catch {
      continue;
    }
    for (const id of ids) {
      try {
        const last = readStatusLog(id, lane).at(-1);
        if (last?.verb !== 'paused' || !last.waitingOn || !PR_WAITS.has(last.waitingOn)) continue;
        const own = new Set(ownPrs(id, lane).map((r) => r.key));
        for (const ref of waitedPrs(id, lane, last)) {
          if (done.has(ref.key) || daemonWatched.has(ref.key)) continue;
          done.add(ref.key);
          const record = readPr(ref.key);
          if (record && (record.state === 'MERGED' || record.state === 'CLOSED')) continue;
          if (record && now - Date.parse(record.observedAt) < everyMs) continue;
          if (!opts.view && githubBlockedUntil(now)) continue;
          try {
            observePr(ref, view(ref), { ...(own.has(ref.key) ? { dispatchId: id } : {}), now: new Date(now) });
            if (!own.has(ref.key)) markWaitedOn(ref.key, id);
            observed.push(ref.key);
          } catch {
          }
        }
      } catch {
      }
    }
  }
  return observed;
}

export function currentlyWaitedPrKeys(): Set<string> {
  const keys = new Set<string>();
  for (const lane of ['work', 'chore'] as Lane[]) {
    let ids: string[];
    try {
      ids = activeIds(lane);
    } catch {
      continue;
    }
    for (const id of ids) {
      try {
        const last = readStatusLog(id, lane).at(-1);
        if (last?.verb !== 'paused' || !last.waitingOn || !PR_WAITS.has(last.waitingOn)) continue;
        for (const ref of waitedPrs(id, lane, last)) keys.add(ref.key);
      } catch {
      }
    }
  }
  return keys;
}

function markWaitedOn(key: string, dispatchId: string): void {
  withPrLock(key, () => {
    const record = readPr(key);
    if (record && record.waitedOnBy !== dispatchId) writePr({ ...record, waitedOnBy: dispatchId });
  });
}

export function isUntrackedPrRecord(record: PrRecord, waited: ReadonlySet<string> = currentlyWaitedPrKeys()): boolean {
  if (record.state !== 'OPEN') return false;
  const watch = readWatch(record.key);
  return (!watch || !!watch.done) && !waited.has(record.key);
}

export function isAbandonedWaitRecord(record: PrRecord, waited: ReadonlySet<string> = currentlyWaitedPrKeys()): boolean {
  return record.waitedOnBy !== undefined && isUntrackedPrRecord(record, waited);
}

export function clearUntrackedPrRecord(key: string): boolean {
  const record = readPr(key);
  if (!record || !isUntrackedPrRecord(record)) return false;
  return removePr(key);
}

export interface FinishedWait {
  id: string;
  lane: Lane;
  pr: string;
  verb: 'done' | 'failed';
}

export function finishResolvedWaits(log: (message: string) => void = () => {}): FinishedWait[] {
  const out: FinishedWait[] = [];
  for (const lane of ['work', 'chore'] as Lane[]) {
    let ids: string[];
    try {
      ids = activeIds(lane);
    } catch {
      continue;
    }
    for (const id of ids) {
      const last = readStatusLog(id, lane).at(-1);
      if (last?.verb !== 'paused' || !last.waitingOn || !PR_WAITS.has(last.waitingOn)) continue;
      const refs = waitedPrs(id, lane, last);
      const states = refs.map((r) => readPr(r.key)?.state);
      if (refs.length === 0 || !states.every((st) => st === 'MERGED' || st === 'CLOSED')) continue;
      const merged = refs.filter((_, i) => states[i] === 'MERGED');
      const closed = refs.filter((_, i) => states[i] === 'CLOSED');
      const verb = merged.length > 0 ? 'done' : 'failed';
      const urls = (rs: PrRef[]) => rs.map((r) => r.url).join(', ');
      const note =
        refs.length === 1
          ? merged.length
            ? `the PR merged: ${refs[0]!.url}`
            : `the PR closed without merge: ${refs[0]!.url}`
          : closed.length === 0
            ? `the PRs merged: ${urls(merged)}`
            : merged.length === 0
              ? `the PRs closed without merge: ${urls(closed)}`
              : `the PRs ended — merged: ${urls(merged)}; closed without merge: ${urls(closed)}`;
      appendStatus(id, lane, verb, note);
      if (!readEvidence(id, lane).prUrl) mergeEvidence(id, lane, { prUrl: refs[0]!.url });
      const keys = refs.map((r) => r.key).join(', ');
      out.push({ id, lane, pr: keys, verb });
      log(`${id}: waited on ${keys}, which ${verb === 'done' ? 'merged' : 'closed without merge'} — ${verb}`);
    }
  }
  return out;
}
