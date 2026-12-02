import { dispatchPrUrls, parsePrRef, readEvidence, readSessionClaim, storedDescriptor } from '@lobstah/core';
import type { Lane } from '@lobstah/core';

const PR_WAITS = ['pr', 'review'];

export function trapPrWaitAsDone(
  id: string,
  lane: Lane,
  verb: string,
  waiting: { waitingOn?: string; link?: string },
  reportedPrs: readonly string[],
): { prs: string[] } | undefined {
  if (verb !== 'paused' || !waiting.waitingOn || !PR_WAITS.includes(waiting.waitingOn)) return undefined;
  if (!readSessionClaim(id, lane)?.by.startsWith('wt:') || storedDescriptor(id, lane)?.target) return undefined;
  const own = [...reportedPrs, ...dispatchPrUrls(readEvidence(id, lane))];
  const ownKeys = new Set(own.flatMap((u) => parsePrRef(u)?.key ?? []));
  const linked = waiting.link ? parsePrRef(waiting.link) : undefined;
  if (waiting.link && !(linked && ownKeys.has(linked.key))) return undefined;
  const prs = [...new Set(reportedPrs.length ? reportedPrs : linked ? [waiting.link!] : own)];
  return prs.length ? { prs } : undefined;
}
