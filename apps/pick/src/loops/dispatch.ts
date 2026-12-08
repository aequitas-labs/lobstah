import { randomUUID } from 'node:crypto';
import {
  activeIds,
  answeredAt,
  appendStatus,
  cancelRequested,
  commitQuestionAnswer,
  enqueue,
  lastEventAt,
  loadConfig,
  queuedDescriptor,
  readEvidence,
  readSessionClaim,
  readStatusLog,
  readTrap,
  reconcile,
  storedDescriptor,
  trapLastSeen,
} from '@lobstah/core';
import type { Descriptor, Lane } from '@lobstah/core';
import type { PollContext, PrRun, Source, WorkItem } from '../types.js';
import type { MapEntry, PickupState } from '../state.js';
import { dispatchLane } from './report.js';
import { pickupPool } from '../config.js';

export const REVIEWER_WAITS: readonly string[] = ['review', 'pr'];

const TRAP_ADDRESS_PREFIX = 'wt:';
const DEFAULT_REPAIR_TRAP_WAIT_SECS = 600;

function outOfTheNextRoundsWay(uuid: string): boolean {
  const lane = dispatchLane(uuid);
  const culled = !lane;
  if (culled) return true;
  const log = readStatusLog(uuid, lane);
  const verb = reconcile({ log, lastEventAt: lastEventAt(uuid, lane) });
  if (verb === 'done' || verb === 'failed') return true;
  const last = log.at(-1);
  return verb === 'paused' && last?.verb === 'paused' && REVIEWER_WAITS.includes(last.waitingOn ?? '');
}

function runOf(uuid: string, start: string, heldOnly?: boolean): PrRun {
  const lane = dispatchLane(uuid);
  const culled = !lane;
  const end = culled ? start : outOfTheNextRoundsWay(uuid) ? (readStatusLog(uuid, lane).at(-1)?.at ?? start) : undefined;
  return { start, ...(end !== undefined ? { end } : {}), ...(heldOnly ? { heldOnly } : {}) };
}

function pollContext(state: PickupState): PollContext {
  return {
    runs(subject, followUp) {
      const runs: PrRun[] = [];
      const lane = dispatchLane(followUp);
      const start = lane ? (storedDescriptor(followUp, lane)?.queuedAt ?? readStatusLog(followUp, lane)[0]?.at) : undefined;
      if (start) runs.push(runOf(followUp, start));
      for (const [key, e] of state.entries()) if (key.startsWith(`${subject}@`)) runs.push(runOf(e.uuid, e.createdAt, e.heldOnly));
      return runs;
    },
  };
}

function liveTrapOf(uuid: string | undefined, ttlSecs: number, now: number): string | undefined {
  const lane = uuid ? dispatchLane(uuid) : undefined;
  if (!uuid || !lane) return undefined;
  const claimed = readSessionClaim(uuid, lane)?.by;
  const delivered = readEvidence(uuid, lane).deliveredTo;
  const address = claimed?.startsWith(TRAP_ADDRESS_PREFIX) ? claimed : delivered?.startsWith(TRAP_ADDRESS_PREFIX) ? delivered : undefined;
  const trap = address ? readTrap(address.slice(TRAP_ADDRESS_PREFIX.length)) : undefined;
  return trap && now - trapLastSeen(trap) <= ttlSecs * 1000 ? address : undefined;
}

function releaseExpiredRounds(state: PickupState, now: number, log: (m: string) => void): void {
  for (const [key, e] of state.entries()) {
    if (e.kind !== 'review') continue;
    const queued: Descriptor | undefined = queuedDescriptor(e.uuid, 'work');
    const until = queued?.systemRepair?.trapWaitUntil;
    if (!queued?.for || !until || now < Date.parse(until)) continue;
    enqueue({ ...queued, for: undefined, systemRepair: {} }, 'work');
    log(`${key}: ${queued.for} did not take the round in time; any worker may now`);
  }
}

interface RoundPlan {
  hold: boolean;
  heldRounds: string[];
  followUp?: string;
}

interface AskingRound {
  uuid: string;
  lane: Lane;
  questionAt: string;
}

type HeldFeedbackOutcome = 'held' | 'answered' | 'reopened';

function askingRound(uuid: string): AskingRound | undefined {
  const lane = dispatchLane(uuid);
  if (!lane) return undefined;
  const standing = readStatusLog(uuid, lane).at(-1);
  if (standing?.verb !== 'needs-decision' || standing.permissionRequest || answeredAt(uuid, lane, standing.at)) return undefined;
  return { uuid, lane, questionAt: standing.at };
}

function askingWorkerTakesAnswer(round: AskingRound): boolean {
  if (cancelRequested(round.uuid, round.lane)) return false;
  return activeIds(round.lane).includes(round.uuid) || queuedDescriptor(round.uuid, round.lane) !== undefined;
}

function answerHeldQuestions(item: WorkItem, heldRounds: readonly string[], state: PickupState, log: (m: string) => void): HeldFeedbackOutcome {
  const answer = item.personFeedback;
  const rounds: AskingRound[] = heldRounds.map(askingRound).filter((round): round is AskingRound => round !== undefined);
  if (!answer || rounds.length === 0 || rounds.length !== heldRounds.length) return 'held';
  const reachable: AskingRound[] = rounds.filter(askingWorkerTakesAnswer);
  for (const round of rounds.filter((candidate) => !reachable.includes(candidate))) {
    appendStatus(round.uuid, round.lane, 'failed', 'The question was answered on the PR after this worker stopped; a fresh round takes the answer.');
    log(`${item.key}: ${round.uuid} can no longer take the answer — closed its round`);
  }
  if (reachable.length === 0) return 'reopened';
  const text = `Answer posted on ${item.pr?.url ?? 'the PR'}:\n\n${answer}`;
  const delivered: AskingRound[] = reachable.filter((round) =>
    commitQuestionAnswer(round.uuid, round.lane, round.questionAt, () => ({ value: undefined, from: 'github', text })).accepted);
  const recipient = delivered.at(-1);
  if (!recipient) return 'held';
  state.set(item.key, { uuid: recipient.uuid, kind: 'review', createdAt: new Date().toISOString(), deliveredAsAnswer: true });
  for (const round of delivered) log(`${item.key}: delivered as the answer to ${round.uuid}'s question`);
  return 'answered';
}

function roundPlan(item: WorkItem, state: PickupState): RoundPlan {
  const rounds: MapEntry[] = item.subject
    ? state
        .entries()
        .filter(([k]) => k.startsWith(`${item.subject}@`))
        .map(([, e]) => e)
    : [];
  const chain = [...rounds.map((e) => e.uuid), ...(item.followUp ? [item.followUp] : [])];
  const heldRounds = [...new Set(chain.filter((uuid) => !outOfTheNextRoundsWay(uuid)))];
  if (heldRounds.length > 0) return { hold: true, heldRounds };
  const newestRoundOnDisk = rounds
    .filter((e) => dispatchLane(e.uuid))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .at(-1)?.uuid;
  const forkTarget = newestRoundOnDisk ?? item.followUp;
  return { hold: false, heldRounds: [], followUp: forkTarget && dispatchLane(forkTarget) ? forkTarget : undefined };
}

export async function dispatchLoop(
  source: Source,
  state: PickupState,
  log: (m: string) => void = () => {},
  pools: string[] = [],
): Promise<void> {
  const cfg = loadConfig();
  const now = Date.now();
  releaseExpiredRounds(state, now, log);
  const items: WorkItem[] = await source.poll(pollContext(state));
  const maxAttempts = 1 + cfg.limits.maxRestartAttempts;
  for (const item of items) {
    const previous = state.get(item.key);
    if (previous) {
      if (item.kind !== 'issue' || previous.kind !== 'issue' || !previous.released) continue;
      if ((previous.attempts ?? 1) >= maxAttempts) {
        log(`${item.key}: issue attempt limit (${maxAttempts}) reached — holding for a human`);
        continue;
      }
    }
    let plan: RoundPlan = item.kind === 'review' ? roundPlan(item, state) : { hold: false, heldRounds: [] };
    let brief: string = item.brief;
    if (plan.hold) {
      const outcome: HeldFeedbackOutcome = answerHeldQuestions(item, plan.heldRounds, state, log);
      if (outcome === 'answered') continue;
      if (outcome === 'reopened') {
        plan = roundPlan(item, state);
        brief = `${item.brief}\n\nThe earlier round stopped on a question, and it was answered on the PR:\n\n${item.personFeedback}`;
      }
    }
    if (plan.hold) {
      log(`${item.key}: a prior round is still in flight — holding`);
      continue;
    }
    if (!(await source.claim(item))) {
      log(`${item.key}: claim lost — another machine has it`);
      continue;
    }
    const id = randomUUID();
    const pool = pickupPool(pools, item.repoKey);
    const waitSecs = Math.max(0, Number.isFinite(cfg.watch.repairTrapWaitSecs) ? cfg.watch.repairTrapWaitSecs : DEFAULT_REPAIR_TRAP_WAIT_SECS);
    const trap = item.kind === 'review' && waitSecs > 0 ? liveTrapOf(plan.followUp ?? item.followUp, cfg.soak.ttlSecs, now) : undefined;
    enqueue(
      {
        id,
        repo: item.repoKey,
        brief,
        ...(item.pr ? { pr: item.pr } : {}),
        ...(plan.followUp ? { followUp: plan.followUp } : {}),
        ...(item.kind === 'issue' && pool ? { pool } : {}),
        ...(trap ? { for: trap, systemRepair: { trapWaitUntil: new Date(now + waitSecs * 1000).toISOString() } } : {}),
      },
      'work',
    );
    state.set(item.key, {
      uuid: id,
      kind: item.kind,
      createdAt: new Date().toISOString(),
      ...(item.kind === 'issue' ? { attempts: previous ? (previous.attempts ?? 1) + 1 : 1 } : {}),
      ...(item.heldOnly ? { heldOnly: true } : {}),
    });
    log(`${item.key}: dispatched as ${id}${trap ? ` for ${trap}` : ''}`);
  }
}
