import fs from 'node:fs';
import path from 'node:path';
import { atomicRenameSync, uniqueTempPath, lobstahHome } from './paths.js';
import { heartbeatTrap, hasOpenCatch, readSessionClaim, type TrapRegistration } from './soak.js';
import { laneOf } from './worktrees.js';
import { readStatusLog } from './status.js';
import { readSessionWatcher } from './session-watcher.js';
import { trapUsageLimit } from './usage-limits.js';

interface TrapTurn { sessionId: string; dispatchId: string; report: string; idleSince?: string }
const fileFor = (trapId: string) => path.join(lobstahHome(), 'trap-turns', `${encodeURIComponent(trapId)}.json`);
function read(reg: TrapRegistration): TrapTurn | undefined {
  try { return JSON.parse(fs.readFileSync(fileFor(reg.trapId), 'utf8')); } catch { return undefined; }
}
function write(reg: TrapRegistration, state: TrapTurn): void {
  const file = fileFor(reg.trapId);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = uniqueTempPath(file);
  fs.writeFileSync(tmp, JSON.stringify(state));
  atomicRenameSync(tmp, file);
}
function working(reg: TrapRegistration): { dispatchId: string; report: string; note: string } | undefined {
  if (!hasOpenCatch(reg)) return undefined;
  const dispatchId = reg.claimed!;
  const lane = laneOf(dispatchId) ?? 'work';
  const claim = readSessionClaim(dispatchId, lane);
  if (claim?.by !== `wt:${reg.trapId}`) return undefined;
  const log = readStatusLog(dispatchId, lane);
  const last = log.at(-1);
  const workerReportedWorking = last?.verb === 'working' && last.reported;
  if (!workerReportedWorking) return undefined;
  return { dispatchId, report: `${log.length}:${last.at}`, note: last.note ?? '(none)' };
}
const sameWorkingReport = (state: TrapTurn | undefined, reg: TrapRegistration, w: { dispatchId: string; report: string }) =>
  state?.sessionId === reg.sessionId && state.dispatchId === w.dispatchId && state.report === w.report;

export function trapHasBackgroundWait(reg: TrapRegistration, now = Date.now()): boolean {
  const watcher = readSessionWatcher(reg.sessionId, now);
  return watcher?.kind === 'trap' && watcher.trapId === reg.trapId;
}

export function trapWorkingStop(reg: TrapRegistration, stopHookActive = false, now = Date.now()): { reason?: string } | undefined {
  const w = working(reg);
  if (!w) return undefined;
  const old = read(reg);
  const state: TrapTurn = { sessionId: reg.sessionId, dispatchId: w.dispatchId, report: w.report };
  const deliberatelyArmedAwait = trapHasBackgroundWait(reg, now);
  if (deliberatelyArmedAwait) {
    if (old?.idleSince) write(reg, state);
    return {};
  }
  const stopHookProvesNudge = stopHookActive && reg.harness !== 'codex';
  const alreadyNudgedForThisReport = sameWorkingReport(old, reg, w);
  if (stopHookProvesNudge || alreadyNudgedForThisReport) {
    write(reg, { ...state, idleSince: alreadyNudgedForThisReport ?old?.idleSince ?? new Date(now).toISOString() : new Date(now).toISOString() });
    return {};
  }
  write(reg, state);
  return { reason: `You are about to go idle while dispatch ${w.dispatchId} still reports working. Report done, needs-decision (state the question and who must answer), blocked or paused first, or keep working. If you are waiting on an external await, report paused and name it. working means you are still executing and will report again. Never end a turn on working.` };
}

export function resumeTrapTurn(reg: TrapRegistration, newUserTurn = false): void {
  if (reg.idleSince) heartbeatTrap(reg.trapId, { active: true });
  const state = read(reg);
  if (state?.sessionId === reg.sessionId && (state.idleSince || newUserTurn)) {
    delete state.idleSince;
    if (newUserTurn) state.report = '';
    write(reg, state);
  }
}

export function idleWorkingTrap(reg: TrapRegistration, now = Date.now()): { since: string; note: string } | undefined {
  if (trapUsageLimit(reg)) return undefined;
  const w = working(reg);
  const state = read(reg);
  if (!w || !sameWorkingReport(state, reg, w) || !state?.idleSince || !Number.isFinite(Date.parse(state.idleSince)) || trapHasBackgroundWait(reg, now)) return undefined;
  return { since: state.idleSince, note: w.note };
}
