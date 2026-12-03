import { messageMetas, queuedAt, readSessionClaim, readStatusLog } from '@lobstah/core';
import type { Lane, StatusEntry } from '@lobstah/core';

export interface DispatchUpdateTimes {
  queuedAt?: string;
  claimedAt?: string;
  lastStatusAt?: string;
  lastSendAt?: string;
}

export interface OrderedDispatch {
  id: string;
  sort: number;
}

const ms = (iso: string | undefined): number => {
  const at = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(at) ? at : 0;
};

export function lastRealUpdateMs(times: DispatchUpdateTimes, fallbackMs = 0): number {
  const latest = Math.max(ms(times.queuedAt), ms(times.claimedAt), ms(times.lastStatusAt), ms(times.lastSendAt));
  return latest > 0 ? latest : fallbackMs;
}

export function dispatchUpdateTimes(
  id: string,
  lane: Lane,
  bucket: 'queued' | 'active' | 'done',
  log: readonly StatusEntry[] = readStatusLog(id, lane),
): DispatchUpdateTimes {
  const sends = messageMetas(id, lane).map((m) => m.at).filter((at) => ms(at) > 0).sort();
  return {
    ...(bucket === 'queued' ? { queuedAt: queuedAt(id, lane) } : {}),
    ...(bucket === 'active' ? { claimedAt: readSessionClaim(id, lane)?.at } : {}),
    ...(log.length ? { lastStatusAt: log.at(-1)!.at } : {}),
    ...(sends.length ? { lastSendAt: sends.at(-1) } : {}),
  };
}

export function compareByLastUpdate(a: OrderedDispatch, b: OrderedDispatch): number {
  return b.sort - a.sort || a.id.localeCompare(b.id);
}
