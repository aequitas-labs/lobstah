import { acquireDesktopLease, releaseDesktopLease } from './desktop-lease.js';
import { reconcileAssistance } from './assistance.js';
import * as fs from 'node:fs';
import { VERBS, TERMINAL_VERBS, WAITING_ON, WAITING_ON_VERBS } from './types.js';
import type { Lane, StatusEntry, Verb, WaitingOn } from './types.js';
import { statusPath } from './paths.js';
import { ageLabel } from './activity.js';
import { recordCatch } from './stats.js';
import { parsePrRef } from './pr.js';
import { observeLocalCatch } from './catch-context.js';
import { readSessionClaim, readTrap, recoverTrapClaim } from './soak.js';
import { withTrapCacheLock } from './cache-paths.js';
import { clearFinishedTrapCaches, repoCachesConfigured } from './cache-cleanup.js';
import { wakeHeavyWait } from './heavy-waits.js';
import { withdrawFinishedWorkerCards } from './decisions.js';
import { answeredAt } from './inbox.js';
import { protectTrapRevision } from './worktree-safety.js';
import { recordRosterRevision } from './roster.js';

export function isVerb(v: string): v is Verb {
  return (VERBS as readonly string[]).includes(v);
}

export function isWaitingOn(v: string): v is WaitingOn {
  return (WAITING_ON as readonly string[]).includes(v);
}

export interface WaitingFields {
  waitingOn?: string;
  link?: string;
  until?: string;
}

const DURATION = /^(\d+(?:\.\d+)?)\s*(s|m|h|d)$/i;
const UNIT_MS: Record<string, number> = { s: 1000, m: 60_000, h: 3600_000, d: 86400_000 };

export function parseUntil(v: string, now = Date.now()): string {
  const d = DURATION.exec(v.trim());
  if (d) return new Date(now + Number(d[1]) * UNIT_MS[d[2]!.toLowerCase()]!).toISOString();
  const t = Date.parse(v);
  if (Number.isNaN(t)) throw new Error(`invalid --until "${v}" — an ISO time (2026-10-01T09:00Z) or a duration (30m, 4h, 2d)`);
  return new Date(t).toISOString();
}

export function waitingFields(verb: Verb, w: WaitingFields, now = Date.now()): Pick<StatusEntry, 'waitingOn' | 'link' | 'until'> {
  const out: Pick<StatusEntry, 'waitingOn' | 'link' | 'until'> = {};
  if ((w.waitingOn !== undefined || w.link !== undefined) && !WAITING_ON_VERBS.includes(verb)) {
    throw new Error(`--waiting-on and --link are valid only with ${WAITING_ON_VERBS.join(', ')} — not ${verb}`);
  }
  if (w.until !== undefined && verb !== 'paused') throw new Error(`--until is valid only with paused — not ${verb}`);
  if (w.waitingOn !== undefined) {
    if (!isWaitingOn(w.waitingOn)) {
      throw new Error(`invalid --waiting-on "${w.waitingOn}" — must be one of: ${WAITING_ON.join(', ')}`);
    }
    out.waitingOn = w.waitingOn;
  }
  if (w.link !== undefined) {
    let url: URL | undefined;
    try {
      url = new URL(w.link);
    } catch {
      url = undefined;
    }
    if (!url || (url.protocol !== 'http:' && url.protocol !== 'https:')) {
      throw new Error(`invalid --link "${w.link}" — must be an http or https URL`);
    }
    out.link = url.href;
  }
  if (w.until !== undefined) out.until = parseUntil(w.until, now);
  if (verb === 'paused' && out.waitingOn === 'person') {
    throw new Error('Waiting on a human requires needs-decision: report needs-decision with the question or the thing to look at.');
  }
  return out;
}

export function quietWait(entry: Pick<StatusEntry, 'waitingOn' | 'link'>): boolean {
  if (entry.waitingOn === 'heavy') return true;
  return entry.waitingOn === 'review' && entry.link !== undefined && !parsePrRef(entry.link);
}

export function appendStatus(
  id: string,
  lane: Lane,
  verb: string,
  note?: string,
  at?: string,
  waiting?: WaitingFields,
  reported = false,
  permissionRequest = false,
  reporter?: StatusEntry['reportedBy'],
): StatusEntry {
  if (!isVerb(verb)) {
    throw new Error(`invalid status verb "${verb}" — must be one of: ${VERBS.join(', ')}`);
  }
  const extra = waiting ? waitingFields(verb, waiting) : {};
  const reportingTrap = reporter && readTrap(reporter.trapId)?.sessionId === reporter.sessionId
    ? { trapId: reporter.trapId, sessionId: reporter.sessionId } : undefined;
  const personQuestion = verb === 'needs-decision' || verb === 'blocked';
  const previousQuestion = personQuestion && at === undefined
    ? readStatusLog(id, lane).reduce((latest, status) => status.verb === 'needs-decision' || status.verb === 'blocked' ? Math.max(latest, Date.parse(status.at) || 0) : latest, 0)
    : 0;
  const entry: StatusEntry = {
    at: at ?? new Date(Math.max(Date.now(), previousQuestion + 1)).toISOString(),
    verb,
    ...(note ? { note } : {}),
    ...extra,
    ...(reported ? { reported: true as const } : {}),
    ...(reported && reportingTrap ? { reportedBy: reportingTrap } : {}),
    ...(permissionRequest ? { permissionRequest: true as const } : {}),
  };
  if (verb === 'done') {
    try { observeLocalCatch(id, lane, 'finish'); } catch { }
  }
  const claim = readSessionClaim(id, lane);
  const trap = claim?.by.startsWith('wt:') ? readTrap(claim.by.slice(3)) : undefined;
  if (trap?.configured?.surface === 'claude-desktop' && verb === 'working' && !acquireDesktopLease(trap)) throw new Error('another configured desk owns the host UI; retry working when it finishes');
  const write = (): void => { fs.appendFileSync(statusPath(id, lane), `${JSON.stringify(entry)}\n`); };
  if (trap && repoCachesConfigured(trap.repo)) withTrapCacheLock(trap.trapId, write);
  else write();
  if (reported && reportingTrap && !TERMINAL_VERBS.includes(verb)) recoverTrapClaim(reportingTrap, id, lane, entry.at);
  if (entry.verb === 'paused' && entry.waitingOn === 'heavy') {
    try { wakeHeavyWait(id, lane); } catch { }
  }
  if (trap?.configured?.surface === 'claude-desktop' && ['done', 'failed', 'paused', 'needs-decision', 'blocked'].includes(verb)) releaseDesktopLease(trap.trapId);
  if (trap && trap.claimed === id && (verb === 'done' || verb === 'failed')) clearFinishedTrapCaches(trap, verb);
  if (verb === 'done') {
    if (trap && trap.claimed === id && !trap.configured) {
      recordRosterRevision(trap.trapId, protectTrapRevision(trap.worktree, trap.trapId));
    }
    try {
      recordCatch(id, lane);
    } catch {
    }
  }
  if (verb === 'done' || verb === 'failed') {
    withdrawFinishedWorkerCards(id, lane, new Date(entry.at));
    reconcileAssistance();
  }
  return entry;
}

export function readStatusLog(id: string, lane: Lane): StatusEntry[] {
  const file = statusPath(id, lane);
  if (!fs.existsSync(file)) return [];
  return fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .flatMap((line) => {
      try {
        const parsed = JSON.parse(line) as StatusEntry;
        return isVerb(parsed.verb) ? [parsed] : [];
      } catch {
        return [];
      }
    });
}

export function questionEntry(log: readonly StatusEntry[]): StatusEntry | undefined {
  let entry: StatusEntry | undefined;
  for (let i = log.length - 1; i >= 0 && !entry; i--) if (!log[i]!.permissionRequest) entry = log[i];
  return entry && (entry.verb === 'needs-decision' || entry.verb === 'blocked') ? entry : undefined;
}

export type ReconciledState = Verb | 'unknown';

export interface ReconcileInput {
  log: StatusEntry[];
  lastEventAt?: number;
  now?: number;
  busyThresholdMs?: number;
}

export function reconcile({ log, lastEventAt, now = Date.now(), busyThresholdMs = 120_000 }: ReconcileInput): ReconciledState {
  const last = log[log.length - 1];
  if (last && TERMINAL_VERBS.includes(last.verb)) return last.verb;
  const busy = lastEventAt !== undefined && now - lastEventAt < busyThresholdMs;
  if (busy) return last && last.verb !== 'working' ? last.verb : 'working';
  if (last) return last.verb;
  return 'unknown';
}

export type DisplayState = ReconciledState | 'queued';

export interface DisplayInput extends ReconcileInput {
  queued: boolean;
  claimedAt?: string;
}

export function displayState(input: DisplayInput): DisplayState {
  if (input.queued && input.log.length === 0) return 'queued';
  if (input.queued && input.log.at(-1)?.verb === 'working') return 'queued';
  if (!input.queued && input.claimedAt !== undefined && input.log.length === 0) return 'working';
  return reconcile(input);
}

export function pausedWaiting(entry: StatusEntry | undefined): boolean {
  return entry?.verb === 'paused' && entry.waitingOn !== undefined;
}

export function personWaiting(id: string, lane: Lane, entry = readStatusLog(id, lane).at(-1)): boolean {
  return !!entry && (entry.verb === 'needs-decision' || entry.verb === 'blocked') &&
    !answeredAt(id, lane, entry.at, { permissionAnswers: !!entry.permissionRequest });
}

export function workClockWaiting(id: string, lane: Lane, entry = readStatusLog(id, lane).at(-1)): boolean {
  return pausedWaiting(entry) || personWaiting(id, lane, entry);
}

export function waitingLabel(entry: StatusEntry | undefined): string | undefined {
  return entry?.waitingOn ? `waiting on ${entry.waitingOn}` : undefined;
}

export interface WaitingView {
  on: WaitingOn;
  link?: string;
  until?: string;
  since: string;
  waitedSecs: number;
}

export function waitingView(entry: StatusEntry | undefined, now = Date.now()): WaitingView | undefined {
  if (!entry || !WAITING_ON_VERBS.includes(entry.verb)) return undefined;
  const on = entry.waitingOn ?? (entry.verb === 'needs-decision' || entry.verb === 'blocked' ? 'person' : undefined);
  if (!on) return undefined;
  return {
    on,
    ...(entry.link ? { link: entry.link } : {}),
    ...(entry.until ? { until: entry.until } : {}),
    since: entry.at,
    waitedSecs: Math.max(0, Math.round((now - (Date.parse(entry.at) || 0)) / 1000)),
  };
}

export function waitingText(v: WaitingView): string {
  return `waiting on ${v.on} for ${ageLabel(v.waitedSecs * 1000)}${v.link ? ` ${v.link}` : ''}`;
}
