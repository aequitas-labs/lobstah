import * as fs from 'node:fs';
import * as path from 'node:path';
import { loadConfig, type Config, type HelmChat } from './config.js';
import { displayGrounds, storageGrounds } from './grounds-name.js';
import { readHold } from './disk.js';
import type { Notice } from './notices.js';
import { threadNoticeStands } from './threads.js';
import { standingDecisions } from './decisions.js';
import { staleThreadNoticeStands } from './stale-threads.js';
import { dispatchProgress } from './dispatch-progress.js';
import { uniqueTempPath, atomicRenameSync, lobstahHome } from './paths.js';
import type { WindowRef } from './window.js';
import { withDirLock } from './dir-lock.js';
import { listWatches } from './watch.js';
import { readRequest } from './requests.js';
import { cancelRequested } from './queue.js';
import { poolSlotIsOut } from './pools.js';
import { listTraps, unreportedTrapBait } from './soak.js';
import { sessionWorker } from './session-workers.js';
import { workerMetadata } from './worker-metadata.js';
import type { WorkerConfig, WorkerMetadata } from './worker-metadata.js';

const isOpenRequest = (id: string): boolean => {
  const r = readRequest(id);
  return r !== undefined && r.closedAt === undefined;
};

/**
 * The helm: one orchestrator session per grounds. `lobstah man helm` writes
 * the registration, the session's park (`man haul`) and brief heartbeat it,
 * and `man relieve` (or a deliberate `--take` by another session) removes it.
 * One file per grounds is the enforcement — the data model cannot hold two.
 */
export interface HelmRegistration {
  /** Runtime chat override for these grounds, retained on re-sign or takeover. */
  chat?: HelmChat;
  /** One-shot mode announcement for a toggle made while the helm is active. */
  chatPending?: HelmChat;
  /** Last quiet-timeout goals reminder for this session, reset at the goals-day boundary. */
  goalsNudge?: { date: string; at: string };
  sessionId: string;
  grounds: string;
  /** The repo keys this helm oversees, resolved from config at sign-on. */
  repos: string[];
  signedOnAt: string;
  heartbeatAt: string;
  /** Who the man is, captured at sign-on: harness, working directory, host. */
  harness?: string;
  model?: string | null;
  config?: WorkerConfig;
  observedAt?: string;
  cwd?: string;
  host?: string;
  /** Human-friendly name; helmLabel() derives one when absent. */
  label?: string;
  /** Where the session's window lives — a companion app's focus target. */
  window?: WindowRef;
  /** The last heartbeat of a park in the Stop hook: fresh while the helm listens there. */
  parkedAt?: string;
  /**
   * The wake cursor's start. Notices and watch events recorded before it are
   * not wakes for this helm; `man tend` and the glass still list them.
   * Set to the sign-on time when the grounds had no live helm; inherited on
   * a `--take` from a live helm and on a re-sign by the same session.
   * Absent on registrations written before it existed: no floor.
   */
  wakesFrom?: string;
  /** Set when this registration displaced a live predecessor via --take. */
  tookFrom?: { sessionId: string; at: string };
}

/** Left for a displaced session so its next park tells it to stand down. */
export interface RelievedNotice {
  sessionId: string;
  grounds: string;
  by: string;
  at: string;
}

/** A named territory resolved from config: grounds name plus its repo keys. */
export interface Grounds {
  name: string;
  repos: string[];
}

function helmDir(): string {
  return path.join(lobstahHome(), 'helm');
}

function relievedDir(): string {
  return path.join(helmDir(), '.relieved');
}

function helmPath(grounds: string): string {
  return path.join(helmDir(), `${grounds}.json`);
}

function atomicWrite(file: string, content: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = uniqueTempPath(file);
  fs.writeFileSync(tmp, content);
  atomicRenameSync(tmp, file);
}

/** Seat updates also race the waiter's heartbeat in other processes. */
function withHelmLock<T>(grounds: string, action: () => T): T {
  fs.mkdirSync(helmDir(), { recursive: true });
  return withDirLock(`${helmPath(grounds)}.lock`, action, {
    staleMs: 5000, waitMs: 5000,
    busy: () => new Error(`helm seat "${grounds}" is busy; try again`),
  });
}

export function readHelm(grounds: string): HelmRegistration | undefined {
  try {
    return JSON.parse(fs.readFileSync(helmPath(grounds), 'utf8')) as HelmRegistration;
  } catch {
    return undefined;
  }
}

/** Old seats and seats without an override use the configured default. */
export function helmChat(reg: HelmRegistration | undefined, cfg = loadConfig()): HelmChat {
  return reg?.chat ?? cfg.helm.chat;
}

export function setHelmChat(grounds: string, chat: HelmChat): HelmRegistration {
  return withHelmLock(grounds, () => {
    if (chat !== 'full' && chat !== 'brief') throw new Error('chat must be "full" or "brief"');
    const reg = readHelm(grounds);
    if (!reg) throw new Error(`no helm signed on for grounds "${grounds}"`);
    const next = { ...reg, chat, ...(helmChat(reg) !== chat ? { chatPending: chat } : {}) };
    atomicWrite(helmPath(grounds), JSON.stringify(next, null, 2));
    return next;
  });
}

/** Announce a runtime change once, including full, so earlier brief context can be retired. */
export function consumeHelmChatChange(grounds: string): HelmChat | undefined {
  return withHelmLock(grounds, () => {
    const reg = readHelm(grounds);
    if (!reg?.chatPending) return undefined;
    const { chatPending, ...next } = reg;
    atomicWrite(helmPath(grounds), JSON.stringify(next, null, 2));
    return chatPending;
  });
}

export function listHelms(): HelmRegistration[] {
  try {
    return fs
      .readdirSync(helmDir())
      .filter((f) => f.endsWith('.json'))
      .map((f) => JSON.parse(fs.readFileSync(path.join(helmDir(), f), 'utf8')) as HelmRegistration);
  } catch {
    return [];
  }
}

/** Atomically reserve one goals reminder; a displaced session cannot consume the new helm's allowance. */
export function claimHelmGoalsNudge(grounds: string, sessionId: string, date: string, intervalSecs: number, now = Date.now()): boolean {
  if (intervalSecs <= 0) return false;
  return withHelmLock(grounds, () => {
    const reg = readHelm(grounds);
    if (!reg || reg.sessionId !== sessionId) return false;
    if (reg.goalsNudge?.date === date && now - Date.parse(reg.goalsNudge.at) < intervalSecs * 1000) return false;
    const next: HelmRegistration = { ...reg, goalsNudge: { date, at: new Date(now).toISOString() } };
    atomicWrite(helmPath(grounds), JSON.stringify(next, null, 2));
    return true;
  });
}

/** The helm registration held by this session, if any. */
export function helmOf(sessionId: string): HelmRegistration | undefined {
  return listHelms().find((h) => h.sessionId === sessionId);
}

/** Helm registrations whose heartbeat is within ttl — the claimed seats. */
export function liveHelms(ttlMs: number, now = Date.now()): HelmRegistration[] {
  return listHelms().filter((h) => now - (Date.parse(h.heartbeatAt) || 0) <= ttlMs);
}

/**
 * The strict helm rule: once a lobstah man has signed on, the orchestrator
 * verbs that consume helm state are theirs alone. Returns the refusal
 * message for an unidentified or foreign caller, or undefined when the call
 * is allowed (no live helm anywhere, or the caller is one). A call that
 * targets a specific grounds is stricter still: when that grounds has a
 * live helm, only that helm's session may make it — one helm must never
 * consume another's cursor or wakes.
 */
export function helmGate(live: HelmRegistration[], sessionId?: string, grounds?: string, cfg: Pick<Config, 'grounds'> = { grounds: {} }): string | undefined {
  if (grounds !== undefined) {
    const holder = live.find((h) => h.grounds === storageGrounds(grounds, cfg));
    if (holder && holder.sessionId !== sessionId) {
      return (
        `grounds "${displayGrounds(holder.grounds, cfg)}" is helmed by session ${holder.sessionId.slice(0, 8)} — its verbs are that ` +
        'session\'s alone. Run this from that session (--session), or take its helm (`lobstah man helm --take`).'
      );
    }
    if (holder) return undefined;
  }
  if (live.length === 0) return undefined; // no claimed lobstah man — open water
  if (sessionId !== undefined && live.some((h) => h.sessionId === sessionId)) return undefined;
  const holders = live.map((h) => `${displayGrounds(h.grounds, cfg)}=${h.sessionId.slice(0, 8)}`).join(', ');
  return (
    `the helm is claimed (${holders}) — this verb is reserved for the helm session. ` +
    'Run it there with --session <helm-session-id>, or take the helm (`lobstah man helm --take`).'
  );
}

export type TakeHelmResult = { ok: HelmRegistration } | { held: HelmRegistration };

/**
 * Take the helm for one grounds. A foreign holder with a fresh heartbeat
 * refuses unless `take` is explicit; a stale holder (past ttl) is claimable
 * outright. A displaced holder gets a relieved notice either way — a resumed
 * ghost session deserves to learn it lost the helm.
 */
/** The human-facing name of a helm: its label, else harness @ directory. */
export function helmLabel(h: HelmRegistration): string {
  if (h.label) return h.label;
  const where = h.cwd ? path.basename(h.cwd) : undefined;
  if (!h.harness && !where) return `session ${h.sessionId.slice(0, 8)}`;
  return `${h.harness ?? 'session'}${where ? ` @ ${where}` : ''}`;
}

export function takeHelm(opts: {
  sessionId: string;
  grounds: Grounds;
  ttlMs: number;
  take?: boolean;
  now?: number;
  identity?: { harness?: string; cwd?: string; host?: string; label?: string; window?: WindowRef };
}): TakeHelmResult {
  return withHelmLock(opts.grounds.name, () => {
    const now = opts.now ?? Date.now();
    const existing = readHelm(opts.grounds.name);
    if (existing && existing.sessionId !== opts.sessionId) {
      const fresh = now - (Date.parse(existing.heartbeatAt) || 0) <= opts.ttlMs;
      if (fresh && !opts.take) return { held: existing };
      atomicWrite(
        path.join(relievedDir(), `${existing.sessionId}.json`),
        JSON.stringify(
          {
            sessionId: existing.sessionId,
            grounds: opts.grounds.name,
            by: opts.sessionId,
            at: new Date(now).toISOString(),
          } satisfies RelievedNotice,
          null,
          2,
        ),
      );
    }
    const iso = new Date(now).toISOString();
    const same = existing?.sessionId === opts.sessionId;
    const live = existing !== undefined && now - (Date.parse(existing.heartbeatAt) || 0) <= opts.ttlMs;
    const reg: HelmRegistration = {
      chat: existing?.chat,
      chatPending: existing?.chatPending,
      goalsNudge: same ? existing.goalsNudge : undefined,
      sessionId: opts.sessionId,
      grounds: opts.grounds.name,
      repos: opts.grounds.repos,
      signedOnAt: same ? existing.signedOnAt : iso,
      heartbeatAt: iso,
      // A new helm on empty grounds starts its cursor now: a notice delivered
      // to nobody while no helm was signed on is not news. A take from a live
      // helm, or the same session signing on again, keeps the cursor, so
      // nothing in flight is dropped.
      wakesFrom: same || live ? existing!.wakesFrom : iso,
      // Identity refreshes on every sign-on; a re-sign without one keeps what
      // the registration already knows.
      harness: opts.identity?.harness ?? (same ? existing.harness : undefined),
      model: sessionWorker(opts.sessionId, opts.identity?.harness ?? (same ? existing.harness : undefined)).model,
      config: sessionWorker(opts.sessionId).config,
      observedAt: sessionWorker(opts.sessionId).observedAt,
      cwd: opts.identity?.cwd ?? (same ? existing.cwd : undefined),
      host: opts.identity?.host ?? (same ? existing.host : undefined),
      label: opts.identity?.label ?? (same ? existing.label : undefined),
      window: opts.identity?.window ?? (same ? existing.window : undefined),
      tookFrom:
        existing && existing.sessionId !== opts.sessionId
          ? { sessionId: existing.sessionId, at: iso }
          : existing?.tookFrom,
    };
    atomicWrite(helmPath(opts.grounds.name), JSON.stringify(reg, null, 2));
    return { ok: reg };
  });
}

export function updateHelmWorker(session: string, observation: WorkerMetadata): void {
  for (const seat of listHelms().filter((h) => h.sessionId === session)) {
    withHelmLock(seat.grounds, () => {
      const reg = readHelm(seat.grounds);
      if (!reg || reg.sessionId !== session) return;
      const next = workerMetadata({ ...observation, harness: reg.harness ?? observation.harness });
      if (reg.model === next.model && reg.observedAt === next.observedAt && reg.harness === next.harness && JSON.stringify(reg.config) === JSON.stringify(next.config)) return;
      atomicWrite(helmPath(reg.grounds), JSON.stringify({ ...reg, harness: next.harness ?? undefined, model: next.model, config: next.config, observedAt: next.observedAt }, null, 2));
    });
  }
}

/** The helm's wake floor in epoch ms; 0 when it has none. */
export function wakeFloorMs(h: HelmRegistration | undefined): number {
  return h?.wakesFrom ? Date.parse(h.wakesFrom) || 0 : 0;
}

/**
 * True while the condition a notice announced still stands: a free-space
 * hold on queued dispatches, a watch still failing, or a trap request not
 * yet closed. Such a notice wakes a
 * helm even when it predates the helm's sign-on, because the condition is
 * current, not old news.
 */
export function noticeStands(n: Notice): boolean {
  switch (n.kind) {
    case 'thread-stale':
      return staleThreadNoticeStands(n);
    case 'thread':
      return threadNoticeStands(n);
    case 'decision-reminder':
      return standingDecisions().some((card) => card.key === n.refId && card.stateHash === n.stateHash);
    case 'dispatch-progress':
    case 'trap-idle-working':
      return dispatchProgress().some((p) => p.id === n.refId && p.stateHash === n.stateHash);
    case 'disk-held':
      return readHold() !== undefined;
    case 'watch-failing':
    case 'watch-held':
      return listWatches().some(
        (w) =>
          (w.key === n.refId || w.owner === `dispatch:${n.refId}`) &&
          (n.kind === 'watch-failing' ? w.failingNoticed === true : true),
      );
    case 'trap-request':
      return n.refId !== undefined && isOpenRequest(n.refId);
    case 'pool-out':
      return n.refId !== undefined && poolSlotIsOut(n.refId);
    case 'trap-claim-idle':
      return listTraps().some((reg) => {
        if (reg.claimed !== n.refId) return false;
        const bait = unreportedTrapBait(reg);
        return bait !== undefined && !cancelRequested(bait.id, bait.lane) && Date.parse(bait.claim.at) <= Date.parse(n.at);
      });
    default:
      return false;
  }
}

/** The wake predicate for a helm: notices from its sign-on on, plus standing conditions. */
export function noticeWakes(h: HelmRegistration | undefined): ((n: Notice) => boolean) | undefined {
  const floor = wakeFloorMs(h);
  if (floor === 0) return undefined;
  return (n) => (Date.parse(n.at) || 0) >= floor || noticeStands(n);
}

/** Step down from every helm this session holds; returns the grounds names. */
export function relieveHelm(sessionId: string): string[] {
  const relieved: string[] = [];
  for (const h of listHelms()) {
    if (h.sessionId !== sessionId) continue;
    withHelmLock(h.grounds, () => {
      if (readHelm(h.grounds)?.sessionId !== sessionId) return;
      fs.rmSync(helmPath(h.grounds), { force: true });
      relieved.push(h.grounds);
    });
  }
  // Stepping down voluntarily clears any stand-down notice left for us.
  fs.rmSync(path.join(relievedDir(), `${sessionId}.json`), { force: true });
  return relieved;
}

/** Stand down only the displaced grounds lease, under its lock. */
export function standDownHelm(sessionId: string, by: string, grounds: string, now = Date.now()): string[] {
  return withHelmLock(grounds, () => {
    if (readHelm(grounds)?.sessionId !== sessionId) return [];
    fs.rmSync(helmPath(grounds), { force: true });
    const notice: RelievedNotice = { sessionId, grounds, by, at: new Date(now).toISOString() };
    atomicWrite(path.join(relievedDir(), `${sessionId}.json`), JSON.stringify(notice, null, 2));
    return [grounds];
  });
}

export function heartbeatHelm(sessionId: string, opts: { parked?: boolean } = {}): HelmRegistration | undefined {
  const seat = helmOf(sessionId);
  if (!seat) return undefined;
  return withHelmLock(seat.grounds, () => {
    const reg = readHelm(seat.grounds);
    if (!reg || reg.sessionId !== sessionId) return undefined;
    const now = new Date().toISOString();
    const next = { ...reg, heartbeatAt: now, ...(opts.parked ? { parkedAt: now } : {}) };
    atomicWrite(helmPath(reg.grounds), JSON.stringify(next, null, 2));
    return next;
  });
}

/** Read and remove this session's stand-down notice, if one waits. */
export function consumeRelievedNotice(sessionId: string): RelievedNotice | undefined {
  const file = path.join(relievedDir(), `${sessionId}.json`);
  try {
    const notice = JSON.parse(fs.readFileSync(file, 'utf8')) as RelievedNotice;
    fs.rmSync(file, { force: true });
    return notice;
  } catch {
    return undefined;
  }
}

/**
 * Internal grounds identities: configured names, or fleet (displayed as home)
 * covering every repo. The implicit grounds exists only when none are configured.
 */
export function groundsList(cfg: Config): Grounds[] {
  const entries = Object.entries(cfg.grounds);
  if (entries.length === 0) return [{ name: storageGrounds('home', cfg), repos: Object.keys(cfg.repos) }];
  return entries.map(([name, g]) => ({ name, repos: g.repos }));
}

/** Config mistakes: a repo in two grounds, or a grounds naming an unknown repo. */
export function groundsErrors(cfg: Config): string[] {
  const errors: string[] = [];
  const seen = new Map<string, string>();
  for (const [name, g] of Object.entries(cfg.grounds)) {
    for (const repo of g.repos) {
      if (cfg.repos[repo] === undefined) errors.push(`grounds.${name} names unknown repo "${repo}"`);
      const location = g.wharf ? cfg.wharves?.[g.wharf] : undefined;
      const scope = location ? JSON.stringify([location.url, location.account, repo]) : `local:${repo}`;
      const other = seen.get(scope);
      if (other !== undefined) errors.push(`repo "${repo}" is in both grounds.${other} and grounds.${name} — a repo belongs to at most one grounds`);
      else seen.set(scope, name);
    }
  }
  return errors;
}

/** Resolve one grounds by name, or the only one when the name is omitted. */
export function resolveGrounds(cfg: Config, name?: string): Grounds {
  const all = groundsList(cfg);
  if (name === undefined) {
    if (all.length === 1) return all[0]!;
    throw new Error(`multiple grounds configured — pass --grounds <${all.map((g) => displayGrounds(g.name, cfg)).join('|')}>`);
  }
  const found = all.find((g) => g.name === storageGrounds(name, cfg));
  if (!found) throw new Error(`unknown grounds "${name}" (configured: ${all.map((g) => displayGrounds(g.name, cfg)).join(', ')})`);
  return found;
}
