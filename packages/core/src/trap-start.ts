import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { uniqueTempPath, atomicRenameSync, soakingDir } from './paths.js';
import type { WindowRef } from './window.js';
import { withDirLock } from './dir-lock.js';
import { postNotice } from './notices.js';
import { pendingIds, queuedDescriptor } from './queue.js';
import { newTrapId, readTrap, listTraps, trapLabel, trapRepoLabel } from './soak.js';
import { reserveTrapName, trapIdForName } from './trap-names.js';
import { captureLaunchedHarness, endHarnessProcess, type HarnessProcess } from './harness-process.js';
import { rememberTrapPane, retireTrapPane } from './tmux-panes.js';

export interface TrapReservation {
  trapId: string;
  name: string;
  repo: string;
  harness?: string;
  ticketHash: string;
  reservedAt: string;
  deadline: string;
  launchedAt?: string;
  failedAt?: string;
  reason?: string;
  creationReason?: string;
  by?: string;
  request?: string;
  worktree?: string;
  batch?: string;
  startMode?: string;
  remoteControlSince?: string;
  codexServer?: true;
  window?: WindowRef;
  launcherProcess?: HarnessProcess;
  harnessProcess?: HarnessProcess;
}

export const TRAP_TICKET_RE = /^([0-9a-f]{8})-[0-9a-f]{32}$/;

export const TRAP_TICKET_ENV = 'LOBSTAH_TRAP_TICKET';

export const DEFAULT_TRAP_START_SECS = 180;

function startPath(trapId: string): string {
  return path.join(soakingDir(), `${trapId}.starting`);
}

function ticketPath(trapId: string): string {
  return path.join(soakingDir(), `${trapId}.ticket`);
}

export function readReservationTicket(trapId: string): string | undefined {
  if (!/^[0-9a-f]{8}$/.test(trapId)) return undefined;
  try {
    const ticket = fs.readFileSync(ticketPath(trapId), 'utf8').trim();
    return TRAP_TICKET_RE.exec(ticket)?.[1] === trapId ? ticket : undefined;
  } catch {
    return undefined;
  }
}

export function shellQuote(value: string): string {
  return /^[A-Za-z0-9_./:@%+,-][A-Za-z0-9_./:@%+=,-]*$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`;
}

export function trapStartCommands(repoPath: string, ticket: string, harness?: string, remoteControl?: string): Array<{ harness: 'claude' | 'codex'; command: string }> {
  const cd = `cd ${shellQuote(repoPath)} && `;
  const remote = remoteControl ? `--remote-control ${shellQuote(remoteControl)} ` : '';
  const all: Array<{ harness: 'claude' | 'codex'; command: string }> = [
    { harness: 'claude', command: `${cd}CLAUDE_CODE_DISABLE_TERMINAL_TITLE=1 claude ${remote}"/lobstah:trap soak --ticket ${ticket}"` },
    { harness: 'codex', command: `${cd}codex -c 'tui.terminal_title=[]' '$lobstah:trap soak --ticket ${ticket}'` },
  ];
  return harness === 'claude' || harness === 'codex' ? all.filter((c) => c.harness === harness) : all;
}

function writeReservation(r: TrapReservation): void {
  fs.mkdirSync(soakingDir(), { recursive: true });
  const file = startPath(r.trapId);
  const tmp = uniqueTempPath(file);
  fs.writeFileSync(tmp, JSON.stringify(r, null, 2));
  atomicRenameSync(tmp, file);
}

const hashTicket = (ticket: string): string => createHash('sha256').update(ticket).digest('hex');

export function readReservation(trapId: string): TrapReservation | undefined {
  if (!/^[0-9a-f]{8}$/.test(trapId)) return undefined;
  try {
    const parsed = JSON.parse(fs.readFileSync(startPath(trapId), 'utf8')) as TrapReservation;
    return typeof parsed.trapId === 'string' && parsed.trapId === trapId ? parsed : undefined;
  } catch {
    return undefined;
  }
}

export function listReservations(): TrapReservation[] {
  let files: string[];
  try {
    files = fs.readdirSync(soakingDir()).filter((f) => f.endsWith('.starting'));
  } catch {
    return [];
  }
  return files
    .map((f) => readReservation(f.slice(0, -'.starting'.length)))
    .filter((r): r is TrapReservation => r !== undefined)
    .sort((a, b) => a.reservedAt.localeCompare(b.reservedAt));
}

export function reservationByAddress(address: string): TrapReservation | undefined {
  const value = address.startsWith('wt:') ? address.slice(3) : address;
  if (!/^[a-z0-9-]+$/.test(value)) return undefined;
  return readReservation(trapIdForName(value) ?? value);
}

export class TrapStartingError extends Error {}
export class TrapCapError extends Error {}

export function reserveTrap(opts: {
  repo: string;
  harness?: string;
  name?: string;
  startSecs?: number;
  by?: string;
  request?: string;
  returning?: { trapId: string; worktree: string };
  creationReason?: string;
  batch?: string;
  startMode?: string;
  remoteControl?: boolean;
  codexServer?: boolean;
  maxTraps?: number;
  now?: number;
}): { reservation: TrapReservation; ticket: string } {
  if (opts.maxTraps !== undefined) {
    fs.mkdirSync(soakingDir(), { recursive: true });
    const lock = path.join(soakingDir(), `${hashTicket(opts.repo)}.capacity-lock`);
    const max = opts.maxTraps;
    return withDirLock(lock, () => {
      const inUse = new Map([...listTraps(), ...listReservations()].filter((r) => r.repo === opts.repo).map((r) => [r.trapId, r.name ?? `wt:${r.trapId}`]));
      if (inUse.size >= max)
        throw new TrapCapError(`${opts.repo}: ${inUse.size}/${max} traps in use; cannot bring another into use. In use: ${[...inUse.values()].join(', ') || '(none)'}. Use dispatch --trap-any, which waits for a free one, or stow a trap in use.`);
      const { maxTraps: _cap, ...unguarded } = opts;
      return reserveTrap(unguarded);
    }, { staleMs: 120_000, waitMs: 10_000, busy: () => new Error(`trap capacity locked for repo ${opts.repo}; try again`) });
  }
  const now = opts.now ?? Date.now();
  let trapId = opts.returning?.trapId ?? newTrapId();
  if (opts.returning) {
    if (readTrap(trapId)) throw new TrapStartingError(`trap wt:${trapId} is signed on — it is not stowed`);
    fs.mkdirSync(soakingDir(), { recursive: true });
    const claim = (): void => fs.writeFileSync(startPath(trapId), '{}', { flag: 'wx' });
    try {
      try {
        claim();
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'EEXIST' || readReservation(trapId) || now - fs.statSync(startPath(trapId)).mtimeMs < 60_000) throw err;
        fs.rmSync(startPath(trapId), { force: true });
        claim();
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      const held = readReservation(trapId);
      throw new TrapStartingError(
        held
          ? `trap ${trapLabel(held)} is already starting (reserved ${held.reservedAt}${held.failedAt ? `, start failed: ${held.reason ?? 'unknown'}` : `, sign-on due by ${held.deadline}`})`
          : `trap wt:${trapId} is already starting`,
      );
    }
  } else {
    while (readTrap(trapId) || readReservation(trapId)) trapId = newTrapId();
  }
  let name: string;
  try {
    name = reserveTrapName(trapId, opts.name);
  } catch (err) {
    if (opts.returning) fs.rmSync(startPath(trapId), { force: true });
    throw err;
  }
  const ticket = `${trapId}-${randomBytes(16).toString('hex')}`;
  const reservation: TrapReservation = {
    trapId,
    name,
    repo: opts.repo,
    ...(opts.harness ? { harness: opts.harness } : {}),
    ticketHash: hashTicket(ticket),
    reservedAt: new Date(now).toISOString(),
    deadline: new Date(now + (opts.startSecs ?? DEFAULT_TRAP_START_SECS) * 1000).toISOString(),
    ...(opts.by ? { by: opts.by } : {}),
    ...(opts.request ? { request: opts.request } : {}),
    ...(opts.creationReason ? { creationReason: opts.creationReason } : {}),
    ...(opts.startMode ? { startMode: opts.startMode } : {}),
    ...(opts.remoteControl ? { remoteControlSince: new Date(now).toISOString() } : {}),
    ...(opts.codexServer ? { codexServer: true as const } : {}),
    ...(opts.returning ? { worktree: opts.returning.worktree } : {}),
    ...(opts.batch ? { batch: opts.batch } : {}),
  };
  writeReservation(reservation);
  fs.writeFileSync(ticketPath(trapId), ticket, { mode: 0o600 });
  postNotice({
    kind: 'trap-starting',
    text: opts.returning
      ? `trap ${trapRepoLabel(reservation)} thrown back — starting, sign-on due by ${reservation.deadline}`
      : `trap ${trapRepoLabel(reservation)} reserved — starting, sign-on due by ${reservation.deadline}; address work with \`--for ${name}\``,
    refId: trapId,
    repo: opts.repo,
    by: opts.by,
  });
  return { reservation, ticket };
}

export function rememberReservationWindow(ticket: string, window: WindowRef | undefined, launcherProcess?: HarnessProcess): boolean {
  const reservation = reservationForTicket(ticket);
  if (!reservation) return false;
  writeReservation({ ...reservation, ...(window ? { window } : {}), ...(launcherProcess ? { launcherProcess } : {}) });
  rememberTrapPane(reservation.trapId, window);
  return true;
}

export function rememberReservationHarness(ticket: string): void {
  const reservation = reservationForTicket(ticket);
  if (!reservation || reservation.harnessProcess || !reservation.launcherProcess) return;
  const harnessProcess = captureLaunchedHarness(reservation.launcherProcess);
  if (harnessProcess && reservationForTicket(ticket)?.ticketHash === reservation.ticketHash) writeReservation({ ...reservation, harnessProcess });
}

export async function endReservationLaunch(reservation: TrapReservation): Promise<void> {
  const harnessProcess = reservation.harnessProcess ?? (reservation.launcherProcess ? captureLaunchedHarness(reservation.launcherProcess) : undefined);
  const signedOn = readTrap(reservation.trapId)?.harnessProcess;
  if (harnessProcess && signedOn?.pid === harnessProcess.pid && signedOn.startedAt === harnessProcess.startedAt) return;
  if (harnessProcess && await endHarnessProcess(harnessProcess) === 'survived') return;
  retireTrapPane(reservation.trapId, reservation.window);
}

export type ReservationRenewal =
  | { kind: 'launched'; at: number; startSecs: number }
  | { kind: 'slept'; asleepMs: number };

export function renewReservationDeadline(trapId: string, renewal: ReservationRenewal): TrapReservation | undefined {
  const current = readReservation(trapId);
  if (!current) return undefined;
  const { failedAt: _failedAt, reason: _reason, ...pending } = current;
  const deadline = renewal.kind === 'launched'
    ? renewal.at + renewal.startSecs * 1000
    : (Date.parse(current.deadline) || Date.now()) + renewal.asleepMs;
  const renewed: TrapReservation = {
    ...pending,
    deadline: new Date(deadline).toISOString(),
    ...(renewal.kind === 'launched' ? { launchedAt: new Date(renewal.at).toISOString() } : {}),
  };
  if (readReservation(trapId)?.ticketHash !== current.ticketHash) return undefined;
  writeReservation(renewed);
  return renewed;
}

export function reservationForTicket(ticket: string): TrapReservation | undefined {
  const m = TRAP_TICKET_RE.exec(ticket);
  if (!m) return undefined;
  const r = readReservation(m[1]!);
  if (!r) return undefined;
  const want = Buffer.from(r.ticketHash, 'hex');
  const got = Buffer.from(hashTicket(ticket), 'hex');
  return want.length === got.length && timingSafeEqual(want, got) ? r : undefined;
}

export function dropReservation(trapId: string): TrapReservation | undefined {
  const r = readReservation(trapId);
  if (r) fs.rmSync(startPath(trapId), { force: true });
  fs.rmSync(ticketPath(trapId), { force: true });
  return r;
}

export async function withdrawReservation(trapId: string, by?: string): Promise<TrapReservation | undefined> {
  const r = dropReservation(trapId);
  if (!r) return undefined;
  await endReservationLaunch(r);
  postNotice({
    kind: 'trap-stowed',
    text: `trap ${trapRepoLabel(r)} reservation withdrawn before sign-on — work addressed to it stays queued`,
    refId: trapId,
    repo: r.repo,
    by,
  });
  return r;
}

function addressedCount(trapId: string): number {
  return pendingIds('work').filter((id) => queuedDescriptor(id, 'work')?.for === `wt:${trapId}`).length;
}

export async function expireReservations(now = Date.now()): Promise<TrapReservation[]> {
  const failed: TrapReservation[] = [];
  for (const r of listReservations()) {
    if (r.failedAt || now <= (Date.parse(r.deadline) || 0)) continue;
    const reason = `no session signed on by ${r.deadline}`;
    const next: TrapReservation = { ...r, failedAt: new Date(now).toISOString(), reason };
    writeReservation(next);
    const waiting = addressedCount(r.trapId);
    postNotice({
      kind: 'trap-start-failed',
      text:
        `trap ${trapRepoLabel(r)} did not start: ${reason}. ` +
        (waiting ? `${waiting} dispatch(es) addressed to it stay queued. ` : '') +
        `A session can still redeem its ticket; \`lobstah stow --wt ${r.name}\` withdraws the reservation.`,
      refId: r.trapId,
      repo: r.repo,
      dedupeKey: `start-failed-${r.trapId}-${r.reservedAt}`,
    });
    failed.push(next);
  }
  await Promise.all(failed.map(endReservationLaunch));
  return failed;
}
