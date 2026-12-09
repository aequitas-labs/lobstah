import fs from 'node:fs';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import { uniqueTempPath, atomicRenameSync, lobstahHome, readDirIfPresent } from './paths.js';
import { withDirLock } from './dir-lock.js';
import { classifyGhError, firstMeaningfulLine, isBackoffKind } from './gh-errors.js';
import type { GhErrorKind } from './gh-errors.js';
import { postNotice } from './notices.js';
import { isPrPresetWatch, prBatchInFlight } from './pr-poll.js';
import { recordGitHubRateLimit } from './github-budget.js';

export interface Watch {
  key: string;
  owner: 'man' | `dispatch:${string}`;
  check: string;
  stream?: string;
  cursor: string;
  everySecs?: number;
  brief?: string;
  createdAt: string;
  lastCheckedAt?: string;
  lastError?: string;
  lastExit?: number;
  failures?: number;
  failingSince?: string;
  errorKind?: GhErrorKind;
  remedy?: string;
  failingNoticed?: boolean;
  seen: number;
  seenAt: number;
  lastFollowUpId?: string;
  done?: boolean;
  heldAt?: string;
  heldReason?: string;
  heldFor?: string;
  heldBy?: string;
  checkRounds?: string[];
}

export interface WatchEvent {
  seq: number | string;
  summary?: string;
  at: string;
  [k: string]: unknown;
}

export function watchesDir(): string {
  return path.join(lobstahHome(), 'watches');
}

function slug(key: string): string {
  return key.replace(/[^A-Za-z0-9._-]+/g, '-');
}
function watchPath(key: string): string {
  return path.join(watchesDir(), `${slug(key)}.json`);
}
function eventsPath(key: string): string {
  return path.join(watchesDir(), `${slug(key)}.events`);
}

function withWatchLock<T>(key: string, action: (deadline: number) => T): T {
  fs.mkdirSync(watchesDir(), { recursive: true });
  const deadline = Date.now() + 10_000;
  return withDirLock(`${watchPath(key)}.lock`, () => action(deadline), {
    staleMs: 120_000,
    waitMs: 10_000,
    busy: () => new Error(`Watch locked: ${key}`),
  });
}

function writeWatchUnlocked(w: Watch, deadline: number): void {
  const file = watchPath(w.key);
  const tmp = uniqueTempPath(file);
  try {
    fs.writeFileSync(tmp, JSON.stringify(w, null, 2));
    atomicRenameSync(tmp, file, deadline);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

function currentWatch(w: Watch): boolean {
  return readWatch(w.key)?.createdAt === w.createdAt;
}

function writeWatch(w: Watch, create = false): boolean {
  return withWatchLock(w.key, (deadline) => {
    if (!create && !currentWatch(w)) return false;
    writeWatchUnlocked(w, deadline);
    return true;
  });
}

export function readWatch(key: string): Watch | undefined {
  try {
    return JSON.parse(fs.readFileSync(watchPath(key), 'utf8')) as Watch;
  } catch {
    return undefined;
  }
}

export function listWatches(): Watch[] {
  return readDirIfPresent(watchesDir())
    .filter((f) => f.endsWith('.json'))
    .map((f) => {
      try {
        return JSON.parse(fs.readFileSync(path.join(watchesDir(), f), 'utf8')) as Watch;
      } catch {
        return undefined;
      }
    })
    .filter((w): w is Watch => w !== undefined);
}

export function addWatch(
  key: string,
  check: string,
  opts: { owner?: Watch['owner']; cursor?: string; everySecs?: number; brief?: string; stream?: string } = {},
): Watch {
  if (!key || !check) throw new Error('watch add requires a key and a --check command');
  const existing = readWatch(key);
  const w: Watch = {
    key,
    owner: opts.owner ?? existing?.owner ?? 'man',
    check,
    stream: opts.stream ?? existing?.stream,
    cursor: existing?.cursor ?? opts.cursor ?? '0',
    everySecs: opts.everySecs ?? existing?.everySecs,
    brief: opts.brief ?? existing?.brief,
    createdAt: existing?.createdAt ?? new Date().toISOString(),
    lastCheckedAt: existing?.lastCheckedAt,
    lastError: existing?.lastError,
    lastExit: existing?.lastExit,
    failures: existing?.failures,
    failingSince: existing?.failingSince,
    errorKind: existing?.errorKind,
    remedy: existing?.remedy,
    failingNoticed: existing?.failingNoticed,
    seen: existing?.seen ?? 0,
    seenAt: existing?.seenAt ?? 0,
    lastFollowUpId: existing?.lastFollowUpId,
    heldAt: existing?.heldAt,
    heldReason: existing?.heldReason,
    heldFor: existing?.heldFor,
    heldBy: existing?.heldBy,
    checkRounds: existing?.checkRounds,
  };
  writeWatch(w, true);
  return w;
}

export function holdWatch(key: string, now = new Date(), opts: { reason?: string; forId?: string; by?: string } = {}): Watch | undefined {
  const w = readWatch(key);
  if (!w) return undefined;
  if (w.heldAt && opts.reason === undefined && opts.forId === undefined && opts.by === undefined) return w;
  w.heldAt ??= now.toISOString();
  if (opts.reason !== undefined) w.heldReason = opts.reason;
  if (opts.forId !== undefined) w.heldFor = opts.forId;
  if (opts.by !== undefined) w.heldBy = opts.by;
  writeWatch(w);
  return w;
}

export function releaseHeldWatches(key?: string): string[] {
  const out: string[] = [];
  for (const w of key === undefined ? listWatches() : [readWatch(key)].filter((x): x is Watch => x !== undefined)) {
    if (!w.heldAt) continue;
    w.heldAt = undefined;
    w.heldReason = undefined;
    w.heldFor = undefined;
    w.heldBy = undefined;
    writeWatch(w);
    out.push(w.key);
  }
  return out;
}

export function removeWatch(key: string): boolean {
  return withWatchLock(key, () => {
    const existed = fs.existsSync(watchPath(key));
    fs.rmSync(watchPath(key), { force: true });
    fs.rmSync(eventsPath(key), { force: true });
    return existed;
  });
}

export function readWatchEvents(key: string): WatchEvent[] {
  try {
    return fs
      .readFileSync(eventsPath(key), 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l) as WatchEvent);
  } catch {
    return [];
  }
}

export function appendWatchEvents(key: string, events: WatchEvent[]): WatchEvent[] {
  const seen = new Set(readWatchEvents(key).map((e) => String(e.seq)));
  const fresh = events.filter((e) => !seen.has(String(e.seq)));
  if (fresh.length > 0) {
    fs.appendFileSync(eventsPath(key), fresh.map((e) => JSON.stringify(e)).join('\n') + '\n');
  }
  return fresh;
}

export function setWatchCursor(key: string, cursor: string): void {
  const w = readWatch(key);
  if (!w || w.cursor === cursor) return;
  w.cursor = cursor;
  writeWatch(w);
}

export const WATCH_BACKOFF_CAP_SECS = 3600;
export const WATCH_FAILING_NOTICE_AT = 3;

export function watchIntervalSecs(w: Pick<Watch, 'everySecs' | 'failures' | 'errorKind'>, defaultEverySecs: number): number {
  const base = w.everySecs ?? defaultEverySecs;
  const n = w.failures ?? 0;
  if (n <= 0 || !isBackoffKind(w.errorKind)) return base;
  return Math.min(base * 2 ** Math.min(n, 30), Math.max(base, WATCH_BACKOFF_CAP_SECS));
}

export function watchDue(w: Watch, defaultEverySecs: number, now = Date.now()): boolean {
  const every = watchIntervalSecs(w, defaultEverySecs) * 1000;
  const last = w.lastCheckedAt ? Date.parse(w.lastCheckedAt) : 0;
  return now - last >= every;
}

const CHECK_TIMEOUT_MS = 90_000;

export interface WatchCheckResult {
  status: number | null;
  stdout: string;
  stderr?: string;
  error?: Error;
}
export type WatchCheckExec = (w: Watch, cmd: string) => WatchCheckResult | undefined;

export function runWatchCheck(w: Watch, now = new Date(), exec?: WatchCheckExec): { watch: Watch; fresh: WatchEvent[] } {
  if (isPrPresetWatch(w) && prBatchInFlight(w.key)) return { watch: w, fresh: [] };
  w.lastCheckedAt = now.toISOString();
  if (!writeWatch(w)) return { watch: w, fresh: [] };
  const cmd = w.check.replaceAll('{cursor}', w.cursor);
  const res = exec?.(w, cmd) ?? spawnSync(cmd, {
    shell: true,
    encoding: 'utf8',
    timeout: CHECK_TIMEOUT_MS,
    maxBuffer: 8 * 1024 * 1024,
    env: { ...process.env, ...(isPrPresetWatch(w) ? { LOBSTAH_PR_BATCH: '1' } : {}) },
  });
  return withWatchLock(w.key, (deadline) => {
    if (!currentWatch(w)) return { watch: w, fresh: [] };
    if (res.status !== 0 || res.error) {
      const toonError = /^error:.*$/m.exec(res.stdout ?? '')?.[0];
      const reason = res.error?.message || firstMeaningfulLine(toonError, res.stderr, res.stdout) || 'no output';
      recordWatchFailure(w, reason, res.status ?? undefined, now);
      writeWatchUnlocked(w, deadline);
      return { watch: w, fresh: [] };
    }
    let parsed: { cursor?: unknown; events?: unknown; done?: unknown; error?: unknown };
    try {
      parsed = JSON.parse(res.stdout) as typeof parsed;
    } catch {
      recordWatchFailure(w, `unparseable check output: ${res.stdout.slice(0, 200).trim()}`, undefined, now);
      writeWatchUnlocked(w, deadline);
      return { watch: w, fresh: [] };
    }
    if (typeof parsed.error === 'string' && parsed.error) recordWatchFailure(w, parsed.error, undefined, now);
    else recordWatchSuccess(w);
    const events: WatchEvent[] = Array.isArray(parsed.events)
      ? (parsed.events as Array<Record<string, unknown>>).map((e) => ({
          seq: (e.seq ?? w.cursor) as number | string,
          summary: e.summary !== undefined ? String(e.summary) : undefined,
          ...e,
          at: now.toISOString(),
        }))
      : [];
    const fresh = appendWatchEvents(w.key, events);
    if (parsed.cursor !== undefined) w.cursor = String(parsed.cursor);
    if (parsed.done === true) w.done = true;
    writeWatchUnlocked(w, deadline);
    return { watch: w, fresh };
  });
}

export function recordWatchFailure(w: Watch, reason: string, exit: number | undefined, now = new Date()): void {
  const cls = classifyGhError(reason);
  if (cls.kind === 'rate-limit') {
    recordGitHubRateLimit(now.getTime());
    if (w.errorKind === 'rate-limit') {
      w.failures = undefined;
      w.failingSince = undefined;
      w.failingNoticed = undefined;
    }
    return;
  }
  w.lastError = reason.slice(0, 500);
  w.lastExit = exit;
  w.errorKind = cls.kind;
  w.remedy = cls.remedy;
  w.failures = (w.failures ?? 0) + 1;
  w.failingSince ??= now.toISOString();
  if (w.failures >= WATCH_FAILING_NOTICE_AT && !w.failingNoticed) {
    w.failingNoticed = true;
    postNotice({
      kind: 'watch-failing',
      text: `${w.key} failing ${w.failures}× since ${w.failingSince}: ${watchErrorText(w)} · \`lobstah watch ls\` shows it; \`lobstah watch rm ${w.key}\` stops it.`,
      refId: w.owner.startsWith('dispatch:') ? w.owner.slice('dispatch:'.length) : w.key,
      dedupeKey: `watch-failing-${w.key}-${w.failingSince}`,
    });
  }
}

export function recordWatchSuccess(w: Watch): void {
  if (w.failingNoticed && w.errorKind !== 'rate-limit') {
    postNotice({
      kind: 'watch-recovered',
      text: `${w.key} recovered after ${w.failures ?? 0} failed check(s) since ${w.failingSince ?? '?'}`,
      refId: w.owner.startsWith('dispatch:') ? w.owner.slice('dispatch:'.length) : w.key,
      dedupeKey: `watch-recovered-${w.key}-${w.failingSince ?? ''}`,
    });
  }
  w.lastError = undefined;
  w.lastExit = undefined;
  w.errorKind = undefined;
  w.remedy = undefined;
  w.failures = undefined;
  w.failingSince = undefined;
  w.failingNoticed = undefined;
}

export function clearWatchRateLimitFailures(): void {
  for (const w of listWatches()) {
    if (w.errorKind !== 'rate-limit') continue;
    recordWatchSuccess(w);
    writeWatch(w);
  }
}

export function watchErrorText(w: Pick<Watch, 'lastError' | 'lastExit' | 'remedy'>): string {
  if (!w.lastError) return '';
  return `${w.lastError}${w.lastExit !== undefined ? ` (exit ${w.lastExit})` : ''}${w.remedy ? ` — ${w.remedy}` : ''}`;
}

export function watchFailureLogLine(w: Watch): string {
  return `${w.key} check failed: ${watchErrorText(w)}`;
}

export function watchErrorCell(w: Pick<Watch, 'lastError' | 'lastExit' | 'remedy' | 'failures' | 'failingSince'>): string {
  if (!w.lastError) return '';
  return `${watchErrorText(w)} · failing since ${w.failingSince ?? '?'}${w.failures && w.failures > 1 ? ` (${w.failures}×)` : ''}`;
}

export interface WatchAttention {
  watch: Watch;
  events: WatchEvent[];
}

export function pendingWatchEvents(
  consume: boolean,
  owner: 'man' | 'dispatch' = 'man',
  now = Date.now(),
  sinceMs = 0,
): WatchAttention[] {
  const out: WatchAttention[] = [];
  for (const w of listWatches()) {
    const isMan = w.owner === 'man';
    if ((owner === 'man') !== isMan) continue;
    const events = readWatchEvents(w.key);
    const unseen = events.slice(w.seen);
    if (unseen.length === 0) {
      if (w.done && consume) removeWatch(w.key);
      continue;
    }
    const fresh = sinceMs > 0 ? unseen.filter((e) => (Date.parse(e.at) || 0) >= sinceMs) : unseen;
    if (fresh.length > 0) out.push({ watch: w, events: fresh });
    if (consume) {
      w.seen = events.length;
      w.seenAt = now;
      if (w.done) removeWatch(w.key);
      else writeWatch(w);
    }
  }
  return out;
}

export function markFollowUp(key: string, followUpId: string, deliveredThrough: number): void {
  const w = readWatch(key);
  if (!w) return;
  w.lastFollowUpId = followUpId;
  w.seen = deliveredThrough;
  w.seenAt = Date.now();
  if (w.done) removeWatch(w.key);
  else writeWatch(w);
}

export function markWatchSeen(key: string): void {
  const w = readWatch(key);
  if (!w) return;
  w.seen = readWatchEvents(key).length;
  w.seenAt = Date.now();
  writeWatch(w);
}

const CHECK_ROUNDS_KEPT = 100;

export function checkRoundKey(headSha: string, name: string): string {
  return `${headSha}:${name}`;
}

export function recordCheckRounds(key: string, rounds: readonly string[]): void {
  if (rounds.length === 0) return;
  const w = readWatch(key);
  if (!w) return;
  w.checkRounds = [...new Set([...(w.checkRounds ?? []), ...rounds])].slice(-CHECK_ROUNDS_KEPT);
  writeWatch(w);
}
