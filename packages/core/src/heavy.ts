import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import * as path from 'node:path';
import { DEFAULT_HEAVY, loadConfig } from './config.js';
import type { Config, HeavyConfig } from './config.js';
import { isLockBusy, withDirLock } from './dir-lock.js';
import { processStartedAt } from './harness-process.js';
import type { GlassHeavy, GlassHeavyTicket } from './glass.js';
import { postNotice } from './notices.js';
import { atomicRenameSync, lobstahHome, uniqueTempPath } from './paths.js';
import type { Lane } from './types.js';
import { wakeHeavyWait, wakeHeavyWaits } from './heavy-waits.js';

export type HeavyState = 'waiting' | 'running' | 'over' | 'cancelled';

export interface HeavyTicket {
  seq: number;
  state: HeavyState;
  pid: number;
  startedAt?: string;
  group?: number;
  session?: string;
  dispatch?: string;
  lane?: Lane;
  trap?: string;
  label?: string;
  repo?: string;
  command: string;
  log?: string;
  joinedAt: string;
  runningAt?: string;
  activeMs: number;
  seenAt: number;
  deadAt?: number;
  reason?: string;
}

export type HeavyJoin = Pick<HeavyTicket, 'pid' | 'session' | 'dispatch' | 'lane' | 'trap' | 'label' | 'repo' | 'command' | 'log'>;

export interface HeavyRun {
  seq?: number;
  repo?: string;
  command: string;
  trap?: string;
  dispatch?: string;
  lane?: Lane;
  log?: string;
  joinedAt: string;
  runningAt?: string;
  endedAt: string;
  exit?: number;
}

export type HeavyStep =
  | { kind: 'run'; slot: number; slots: number }
  | { kind: 'wait'; position: number; running: HeavyTicket[] }
  | { kind: 'cancelled'; reason: string }
  | { kind: 'busy' }
  | { kind: 'lost' };

export interface HeavyView {
  slots: number;
  load: number;
  running: HeavyTicket[];
  over: HeavyTicket[];
  waiting: HeavyTicket[];
}

export const HEAVY_WAITER_GRACE_MS = 5 * 60_000;
const ACTIVE_TICK_CAP_MS = 30_000;
const UNVERIFIED_SEEN_MS = 30 * 60_000;
const START_CACHE_MS = 20_000;
const HISTORY_MAX_BYTES = 1024 * 1024;

export const heavyDir = (): string => path.join(lobstahHome(), 'heavy');
const lineDir = (): string => path.join(heavyDir(), 'line');
const ticketFile = (seq: number): string => path.join(lineDir(), `${String(seq).padStart(10, '0')}.json`);

export function heavyCores(): number {
  return os.availableParallelism();
}

export function heavySlots(cfg: HeavyConfig, cores = heavyCores()): number {
  if (cfg.slots !== 'auto') return cfg.slots;
  return cores < 14 ? 1 : 2;
}

export function heavyWorkers(cfg: HeavyConfig, cores = heavyCores()): number {
  if (cfg.workers !== 'auto') return cfg.workers;
  return Math.max(2, Math.floor(cores / 3));
}

export function heavyWorkerEnv(workers: number, env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of ['VITEST_MAX_WORKERS', 'VITEST_MAX_FORKS', 'VITEST_MAX_THREADS']) out[key] = env[key] ?? String(workers);
  return out;
}

function withLine<T>(action: () => T): T {
  fs.mkdirSync(lineDir(), { recursive: true });
  return withDirLock(path.join(heavyDir(), 'lock'), action, {
    staleMs: 30_000,
    waitMs: 15_000,
    pauseMs: 25,
    busy: () => new Error('the heavy line is locked'),
  });
}

function writeTicket(ticket: HeavyTicket): void {
  const file = ticketFile(ticket.seq);
  const tmp = uniqueTempPath(file);
  fs.writeFileSync(tmp, JSON.stringify(ticket, null, 2));
  atomicRenameSync(tmp, file);
}

function removeTicket(seq: number): void {
  fs.rmSync(ticketFile(seq), { force: true });
}

function readTicket(seq: number): HeavyTicket | undefined {
  try {
    return JSON.parse(fs.readFileSync(ticketFile(seq), 'utf8')) as HeavyTicket;
  } catch {
    return undefined;
  }
}

function readLine(): HeavyTicket[] {
  let names: string[];
  try {
    names = fs.readdirSync(lineDir());
  } catch {
    return [];
  }
  const out: HeavyTicket[] = [];
  for (const name of names.filter((n) => n.endsWith('.json'))) {
    const file = path.join(lineDir(), name);
    try {
      const t = JSON.parse(fs.readFileSync(file, 'utf8')) as HeavyTicket;
      if (!Number.isInteger(t.seq) || !Number.isInteger(t.pid)) throw new Error('not a ticket');
      out.push(t);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') fs.rmSync(file, { force: true });
    }
  }
  return out.sort((a, b) => a.seq - b.seq);
}

function signalable(target: number): boolean {
  try {
    process.kill(target, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function osStartTime(pid: number): string {
  if (process.platform === 'win32') return processStartedAt(pid) ?? 'unknown';
  try {
    const out = execFileSync('ps', ['-o', 'stat=,lstart=', '-p', String(pid)], {
      encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, LC_ALL: 'C' },
    }).trim();
    const match = /^(\S+)\s+(.+)$/.exec(out);
    return match && !match[1]!.startsWith('Z') ? match[2]! : 'gone';
  } catch (err) {
    return (err as { status?: number | null }).status === 1 ? 'gone' : 'unknown';
  }
}

const startCache = new Map<number, { at: number; start: string }>();

function cachedStart(pid: number, now: number): string {
  const hit = startCache.get(pid);
  if (hit && now - hit.at < START_CACHE_MS) return hit.start;
  const start = osStartTime(pid);
  startCache.set(pid, { at: now, start });
  return start;
}

export function heavyProcessStart(pid: number): string | undefined {
  const start = osStartTime(pid);
  return start === 'gone' || start === 'unknown' ? undefined : start;
}

function ownerAlive(t: HeavyTicket, now: number): boolean {
  if (!signalable(t.pid)) return false;
  if (!t.startedAt) return now - t.seenAt < UNVERIFIED_SEEN_MS;
  const start = cachedStart(t.pid, now);
  return start === 'unknown' || start === t.startedAt;
}

function groupAlive(t: HeavyTicket): boolean {
  return t.group !== undefined && process.platform !== 'win32' && signalable(-t.group);
}

function recordRun(t: HeavyTicket, exit: number | undefined, now: number): void {
  try {
    const file = path.join(heavyDir(), 'history.jsonl');
    const line = JSON.stringify({
      seq: t.seq, repo: t.repo, command: t.command, trap: t.trap, dispatch: t.dispatch, lane: t.lane, log: t.log,
      joinedAt: t.joinedAt, runningAt: t.runningAt, endedAt: new Date(now).toISOString(),
      activeMs: t.activeMs, overLimit: t.state === 'over', ...(exit === undefined ? {} : { exit }),
    });
    fs.appendFileSync(file, `${line}\n`);
    if (fs.statSync(file).size > HISTORY_MAX_BYTES) {
      const kept = fs.readFileSync(file, 'utf8').split('\n').slice(-2000).join('\n');
      const tmp = uniqueTempPath(file);
      fs.writeFileSync(tmp, kept);
      atomicRenameSync(tmp, file);
    }
  } catch {
  }
}

function settle(limitMs: number, now: number): HeavyTicket[] {
  const kept: HeavyTicket[] = [];
  for (const t of readLine()) {
    const alive = ownerAlive(t, now);
    if (t.state === 'waiting' || t.state === 'cancelled') {
      if (alive) {
        if (t.deadAt !== undefined || now - t.seenAt >= START_CACHE_MS) {
          delete t.deadAt;
          t.seenAt = now;
          writeTicket(t);
        }
      } else {
        if (t.state === 'cancelled' || (t.deadAt !== undefined && now - t.deadAt >= HEAVY_WAITER_GRACE_MS)) {
          removeTicket(t.seq);
          continue;
        }
        if (t.deadAt === undefined) {
          t.deadAt = now;
          writeTicket(t);
        }
      }
      kept.push(t);
      continue;
    }
    if (!alive && !groupAlive(t)) {
      recordRun(t, undefined, now);
      removeTicket(t.seq);
      continue;
    }
    if (!alive) advance(t, limitMs, now);
    kept.push(t);
  }
  return kept;
}

function advance(t: HeavyTicket, limitMs: number, now: number): boolean {
  t.activeMs += Math.max(0, Math.min(now - t.seenAt, ACTIVE_TICK_CAP_MS));
  t.seenAt = now;
  const over = t.state === 'running' && t.activeMs >= limitMs;
  if (over) t.state = 'over';
  writeTicket(t);
  return over;
}

let lastGood: HeavyConfig | undefined;

function settings(cfg?: Config): HeavyConfig {
  try {
    lastGood = (cfg ?? loadConfig()).heavy ?? DEFAULT_HEAVY;
  } catch {
  }
  return lastGood ?? DEFAULT_HEAVY;
}

export function joinHeavyLine(input: HeavyJoin, now = Date.now()): HeavyTicket {
  const startedAt = heavyProcessStart(input.pid);
  return withLine(() => {
    const line = settle(settings().holdLimitMins * 60_000, now);
    const sameOwner = (t: HeavyTicket) => (input.session !== undefined && t.session === input.session) || (input.trap !== undefined && t.trap === input.trap);
    const place = line.find((t) => t.state === 'waiting' && t.deadAt !== undefined && sameOwner(t) && t.repo === input.repo);
    const seqFile = path.join(heavyDir(), 'seq');
    let seq = place?.seq;
    if (seq === undefined) {
      let stored = 0;
      try {
        stored = Number(fs.readFileSync(seqFile, 'utf8')) || 0;
      } catch {
      }
      seq = Math.max(stored, ...line.map((t) => t.seq)) + 1;
      fs.writeFileSync(seqFile, String(seq));
    }
    const ticket: HeavyTicket = {
      ...input, seq, state: 'waiting', activeMs: 0, seenAt: now,
      joinedAt: place?.joinedAt ?? new Date(now).toISOString(),
      ...(startedAt ? { startedAt } : {}),
    };
    writeTicket(ticket);
    return ticket;
  });
}

export function checkHeavyLine(seq: number, now = Date.now()): HeavyStep {
  try {
    return stepInLine(seq, now);
  } catch (err) {
    if (isLockBusy(err)) return { kind: 'busy' };
    throw err;
  }
}

const UNSLOTTED_REASON = 'ran without a slot';

export function leaveHeavyLineUnslotted(seq: number, now = Date.now()): void {
  try {
    withLine(() => {
      const ticket = readTicket(seq);
      if (ticket?.state !== 'waiting') return;
      writeTicket({
        ...ticket, state: 'over', reason: UNSLOTTED_REASON,
        runningAt: new Date(now).toISOString(), seenAt: now, activeMs: 0,
      });
    });
  } catch {
    removeTicket(seq);
  }
}

function stepInLine(seq: number, now: number): HeavyStep {
  const cfg = settings();
  return withLine(() => {
    const line = settle(cfg.holdLimitMins * 60_000, now);
    const me = line.find((t) => t.seq === seq);
    if (!me) return { kind: 'lost' };
    if (me.state === 'cancelled') {
      removeTicket(seq);
      return { kind: 'cancelled', reason: me.reason ?? 'removed from the line' };
    }
    const running = line.filter((t) => t.state === 'running');
    const slots = heavySlots(cfg);
    const ahead = line.filter((t) => t.state === 'waiting' && t.deadAt === undefined && t.seq < seq);
    if (ahead.length === 0 && running.length < slots) {
      me.state = 'running';
      me.runningAt = new Date(now).toISOString();
      me.seenAt = now;
      me.activeMs = 0;
      writeTicket(me);
      return { kind: 'run', slot: running.length + 1, slots };
    }
    return { kind: 'wait', position: ahead.length + 1, running };
  });
}

export function setHeavyGroup(seq: number, group: number): void {
  withLine(() => {
    const t = readTicket(seq);
    if (t) writeTicket({ ...t, group });
  });
}

export function tickHeavyTicket(seq: number, now = Date.now()): boolean {
  const limitMs = settings().holdLimitMins * 60_000;
  return withLine(() => {
    const t = readTicket(seq);
    return t && t.state !== 'waiting' && t.state !== 'cancelled' ? advance(t, limitMs, now) : false;
  });
}

export function releaseHeavyTicket(seq: number, exit?: number, now = Date.now()): void {
  const ticket = withLine(() => {
    const t = readTicket(seq);
    if (!t) return;
    if (t.state === 'running' || t.state === 'over') recordRun(t, exit, now);
    removeTicket(seq);
    return t;
  });
  if (ticket?.dispatch && ticket.lane) wakeHeavyWait(ticket.dispatch, ticket.lane, now);
}

export function dropHeavyTickets(match: { dispatch?: string; trap?: string }, reason: string): number {
  return withLine(() => {
    let dropped = 0;
    for (const t of readLine()) {
      const mine = (match.dispatch !== undefined && t.dispatch === match.dispatch) || (match.trap !== undefined && t.trap === match.trap);
      if (!mine) continue;
      if (t.state === 'waiting') writeTicket({ ...t, state: 'cancelled', reason });
      else if (t.state === 'running') writeTicket({ ...t, state: 'over', reason });
      else continue;
      dropped++;
    }
    return dropped;
  });
}

export function liveHeavyTickets(match: { dispatch?: string; trap?: string }, now = Date.now()): HeavyTicket[] {
  return readLine().filter((t) =>
    ((match.dispatch !== undefined && t.dispatch === match.dispatch) || (match.trap !== undefined && t.trap === match.trap)) &&
    (t.state === 'waiting' ? t.deadAt === undefined && ownerAlive(t, now) : t.state !== 'cancelled' && (ownerAlive(t, now) || groupAlive(t))));
}

const HISTORY_TAIL_BYTES = 64 * 1024;

export function recentHeavyRuns(): HeavyRun[] {
  let text: string;
  try {
    const file = path.join(heavyDir(), 'history.jsonl');
    const size = fs.statSync(file).size;
    const fd = fs.openSync(file, 'r');
    try {
      const length = Math.min(size, HISTORY_TAIL_BYTES);
      const buffer = Buffer.alloc(length);
      fs.readSync(fd, buffer, 0, length, size - length);
      text = buffer.toString('utf8');
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return [];
  }
  const runs: HeavyRun[] = [];
  for (const line of text.split('\n')) {
    let run: Partial<HeavyRun>;
    try {
      run = JSON.parse(line) as typeof run;
    } catch {
      continue;
    }
    if (run && typeof run.endedAt === 'string' && Number.isFinite(Date.parse(run.endedAt))) {
      runs.push({ ...run, endedAt: run.endedAt, joinedAt: run.joinedAt ?? run.endedAt, command: run.command ?? 'heavy command' });
    }
  }
  return runs;
}

export function lastHeavyRunEnd(match: { dispatch?: string; trap?: string }): number | undefined {
  const ends = recentHeavyRuns()
    .filter(run => (match.dispatch !== undefined && run.dispatch === match.dispatch) || (match.trap !== undefined && run.trap === match.trap))
    .map(run => Date.parse(run.endedAt));
  return ends.length ? Math.max(...ends) : undefined;
}

export function heavyDaemonPass(now = Date.now()): void {
  const cfg = settings();
  const line = withLine(() => settle(cfg.holdLimitMins * 60_000, now));
  wakeHeavyWaits(now);
  for (const t of line) {
    if (t.state !== 'over' || t.reason) continue;
    postNotice({
      kind: 'heavy-over-limit',
      text: `${heavyWho(t)}: ${t.command} passed the ${cfg.holdLimitMins} minute limit. It lost its slot and keeps running.`,
      ...(t.dispatch ? { refId: t.dispatch } : {}),
      ...(t.repo ? { repo: t.repo } : {}),
      dedupeKey: `heavy-over-${t.seq}-${t.joinedAt}`,
    });
  }
  const waiters = line.filter((t) => t.state === 'waiting' && t.deadAt === undefined);
  const marker = path.join(heavyDir(), 'line-noticed');
  if (waiters.length === 0) {
    fs.rmSync(marker, { force: true });
    return;
  }
  const waited = now - Date.parse(waiters[0]!.joinedAt);
  if (waited < cfg.lineNoticeMins * 60_000 || fs.existsSync(marker)) return;
  fs.writeFileSync(marker, new Date(now).toISOString());
  postNotice({
    kind: 'heavy-line-long',
    text: `The heavy line is long: ${waiters.length} waiting, the oldest for ${Math.floor(waited / 60_000)} minutes.`,
    quiet: true,
  });
}

export function heavyGlassView(now = Date.now(), cfg?: Config): GlassHeavy {
  const view = heavyView(now, cfg);
  const row = (t: HeavyTicket, state: GlassHeavyTicket['state'], since: string | undefined, position?: number): GlassHeavyTicket => ({
    state, command: t.command,
    ...(t.trap ? { trap: t.trap } : {}),
    ...(t.dispatch ? { dispatch: t.dispatch } : {}),
    ...(since ? { since } : {}),
    ...(position ? { position } : {}),
  });
  return {
    slots: view.slots,
    running: view.running.length,
    waiting: view.waiting.length,
    tickets: [
      ...view.running.map((t) => row(t, 'running', t.runningAt)),
      ...view.over.map((t) => row(t, 'over', t.runningAt)),
      ...view.waiting.map((t, i) => row(t, 'waiting', t.joinedAt, i + 1)),
    ],
  };
}

export function heavyView(now = Date.now(), cfg?: Config): HeavyView {
  const line = readLine();
  const live = line.filter((t) => t.state === 'waiting' ? t.deadAt === undefined && ownerAlive(t, now) : t.state === 'cancelled' ? false : ownerAlive(t, now) || groupAlive(t));
  return {
    slots: heavySlots(settings(cfg)),
    load: os.loadavg()[0] ?? 0,
    running: live.filter((t) => t.state === 'running'),
    over: live.filter((t) => t.state === 'over'),
    waiting: live.filter((t) => t.state === 'waiting'),
  };
}

export function ordinal(n: number): string {
  const tens = n % 100;
  if (tens >= 11 && tens <= 13) return `${n}th`;
  return `${n}${['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'}`;
}

function minutes(fromIso: string | undefined, now: number): string {
  const from = fromIso ? Date.parse(fromIso) : NaN;
  return `${Number.isFinite(from) ? Math.max(0, Math.floor((now - from) / 60_000)) : 0}m`;
}

export function heavyWho(t: HeavyTicket): string {
  const who = t.label ?? (t.dispatch ? `worker ${t.dispatch.slice(0, 8)}` : undefined);
  return [t.repo, who].filter(Boolean).join(' · ') || `pid ${t.pid}`;
}

export function heavyRunningText(running: HeavyTicket[], now = Date.now()): string {
  return running.map((t) => `${heavyWho(t)} (${minutes(t.runningAt, now)})`).join(', ');
}

export function formatHeavyView(view: HeavyView, now = Date.now()): string {
  const rows = [
    ...view.running.map((t) => ({ state: 'running', t, since: t.runningAt, after: '' })),
    ...view.over.map((t) => ({ state: 'over limit', t, since: t.runningAt, after: '' })),
    ...view.waiting.map((t, i) => ({ state: 'waiting', t, since: t.joinedAt, after: ordinal(i + 1) })),
  ];
  const head = `heavy: ${view.running.length} of ${view.slots} running · ${view.waiting.length} waiting · load ${Math.round(view.load)}`;
  if (rows.length === 0) return head;
  const width = (pick: (r: (typeof rows)[number]) => string) => Math.max(...rows.map((r) => pick(r).length));
  const stateW = width((r) => r.state);
  const whoW = width((r) => heavyWho(r.t));
  const cmdW = width((r) => r.t.command);
  const body = rows.map((r) =>
    `  ${r.state.padEnd(stateW)}  ${heavyWho(r.t).padEnd(whoW)}  ${r.t.command.padEnd(cmdW)}  ${minutes(r.since, now).padStart(4)}${r.after ? `   ${r.after}` : ''}`);
  return [head, ...body].join('\n');
}
