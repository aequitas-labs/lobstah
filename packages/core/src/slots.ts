import * as fs from 'node:fs';
import * as path from 'node:path';
import { laneDirs } from './paths.js';
import { activeIds } from './queue.js';
import { readSessionClaim } from './soak.js';
import { readStatusLog, waitingView } from './status.js';
import type { WaitingView } from './status.js';
import { TERMINAL_VERBS } from './types.js';
import { questionPark } from './question-waits.js';
import type { Lane, RunnerInfo } from './types.js';

export function isTrapCatch(id: string, lane: Lane): boolean {
  return readSessionClaim(id, lane)?.by.startsWith('wt:') ?? false;
}

export function isFinished(id: string, lane: Lane): boolean {
  const verb = readStatusLog(id, lane).at(-1)?.verb;
  return verb !== undefined && TERMINAL_VERBS.includes(verb);
}

export function isParked(id: string, lane: Lane): boolean {
  const last = readStatusLog(id, lane).at(-1);
  const parked = questionPark(id, lane, last);
  if (last?.verb !== 'paused' && !parked) return false;
  return !(runnerStartedAt(id, lane) > (parked?.parkedAt ?? last!.at));
}

function runnerStartedAt(id: string, lane: Lane): string {
  try {
    const info = JSON.parse(fs.readFileSync(path.join(laneDirs(lane).active, id, 'runner.json'), 'utf8')) as Partial<RunnerInfo>;
    return typeof info.startedAt === 'string' ? info.startedAt : '';
  } catch {
    return '';
  }
}

export interface SlotUsage {
  headless: number;
  traps: number;
  parked: number;
}

export function slotUsage(lane: Lane): SlotUsage {
  let ids: string[];
  try { ids = activeIds(lane); } catch { return { headless: 0, traps: 0, parked: 0 }; }
  ids = ids.filter((id) => !isFinished(id, lane));
  const traps = ids.filter((id) => isTrapCatch(id, lane) && !questionPark(id, lane)).length;
  const parked = ids.filter((id) => isParked(id, lane) && (!isTrapCatch(id, lane) || questionPark(id, lane))).length;
  return { headless: ids.length - traps - parked, traps, parked };
}

export interface ParkedDispatch {
  id: string;
  lane: Lane;
  trap: boolean;
  since: string;
  parkedSecs: number;
  note?: string;
  waiting?: WaitingView;
}

export function parkedDispatches(now = Date.now()): ParkedDispatch[] {
  const out: ParkedDispatch[] = [];
  for (const lane of ['work', 'chore'] as Lane[]) {
    let ids: string[];
    try { ids = activeIds(lane); } catch { continue; }
    for (const id of ids) {
      const last = readStatusLog(id, lane).at(-1);
      const question = questionPark(id, lane, last);
      if (!last || (last.verb !== 'paused' && !question) || (!isTrapCatch(id, lane) && !isParked(id, lane))) continue;
      const waiting = waitingView(last, now);
      out.push({
        id,
        lane,
        trap: isTrapCatch(id, lane),
        since: question?.parkedAt ?? last.at,
        parkedSecs: Math.max(0, Math.round((now - (Date.parse(question?.parkedAt ?? last.at) || now)) / 1000)),
        ...(question?.note || last.note ? { note: question?.note ?? last.note } : {}),
        ...(waiting ? { waiting } : {}),
      });
    }
  }
  return out.sort((a, b) => a.since.localeCompare(b.since));
}
