import {
  acknowledge,
  ActivityTracker,
  appendEvent,
  appendStatus,
  cancelRequested,
  mergeEvidence,
  readEvidence,
  workerMetadata,
  readStatusLog,
  recordPush,
  resolvePushTargets,
  TERMINAL_VERBS,
  touchEvents,
  unhandled,
  writeActivity,
  liveHeavyTickets,
  parkQuestion,
  questionPark,
  hasLiveReviewWait,
} from '@lobstah/core';
import type { Lane, NormalizedEvent, Verb } from '@lobstah/core';
import type { AdapterRun } from '@lobstah/adapters';

export const WAITING_VERBS: readonly Verb[] = ['needs-decision', 'blocked', 'paused'];

const DEFAULT_INBOX_POLL_MS = 3000;
const DEFAULT_BACKGROUND_WAIT_MS = 30 * 60_000;
const DEFAULT_SETTLE_GRACE_MS = 120_000;
const DEFAULT_EXIT_GRACE_MS = 30_000;
const DEFAULT_QUESTION_WAIT_MS = 24 * 60 * 60_000;

export interface DriveOpts {
  questionWaitMs?: number;
  id: string;
  lane: Lane;
  pollMs?: number;
  stopped?: () => boolean;
  backgroundWaitMs?: number;
  unreportedNudge?: string;
  settleGraceMs?: number;
  cwd?: string;
  activityThrottleMs?: number;
  exitGraceMs?: number;
  onFinal?: () => void;
  onPark?: () => void;
}

export function unreportedNudge(id: string): string {
  return (
    `Your turn ended without a status report, so this dispatch is not finished. ` +
    `If the work is complete, run \`lobstah report ${id} done "<what you did>"\`, adding \`--pr <url>\` if you opened a PR. ` +
    `If no change was needed, report \`done\` with a note saying why. ` +
    `If a human has to answer a question, or you are blocked, report \`needs-decision\` or \`blocked\` with it. ` +
    `If you are waiting on something, run it in the background: you are woken when it finishes.`
  );
}

export interface DriveResult {
  cancelled: boolean;
  activity: number;
  final: boolean;
  parked?: boolean;
  stopped?: { reason: 'exit-grace' | 'cancel'; afterMs: number };
}

async function* itemsUntilStopped<T>(source: AsyncIterable<T>, stop: Promise<void>): AsyncGenerator<T> {
  const it = source[Symbol.asyncIterator]();
  const stopped = stop.then((): IteratorResult<T> => ({ done: true, value: undefined }));
  while (true) {
    const next = await Promise.race([it.next(), stopped]);
    if (next.done) {
      void it.return?.()?.catch?.(() => {});
      return;
    }
    yield next.value;
  }
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function deliverQueuedMessagesToNextTurn(run: AdapterRun, id: string, lane: Lane): number {
  const queuedMessages = unhandled(id, lane);
  for (const message of queuedMessages) {
    run.send(message.text);
    acknowledge(id, lane, message.file);
  }
  return queuedMessages.length;
}

export async function drive(run: AdapterRun, opts: DriveOpts): Promise<DriveResult> {
  const {
    id,
    lane,
    pollMs = DEFAULT_INBOX_POLL_MS,
    stopped = () => false,
    backgroundWaitMs = DEFAULT_BACKGROUND_WAIT_MS,
    settleGraceMs = DEFAULT_SETTLE_GRACE_MS,
    exitGraceMs = DEFAULT_EXIT_GRACE_MS,
  } = opts;
  const tracker = new ActivityTracker((a) => writeActivity(id, lane, a), {
    root: opts.cwd,
    throttleMs: opts.activityThrottleMs,
  });
  const record = (ev: NormalizedEvent) => {
    appendEvent(id, lane, ev);
    tracker.observe(ev);
  };
  let cancelled = false;
  let activity = 0;
  let harnessExitedOnItsOwn = false;
  void run.done.then(() => (harnessExitedOnItsOwn = true));

  let harnessKilled = false;
  const killHarnessOnce = () => {
    if (harnessKilled) return;
    harnessKilled = true;
    run.kill();
  };
  const cancel = () => {
    cancelled = true;
    killHarnessOnce();
  };

  let final = false;
  let stoppedHarness: DriveResult['stopped'];
  let finalAt = 0;
  let exit: { poll: ReturnType<typeof setInterval>; expiry: ReturnType<typeof setTimeout> } | undefined;
  let abandonEventStream!: () => void;
  const eventStreamAbandoned = new Promise<void>((resolve) => (abandonEventStream = resolve));
  const clearExit = () => {
    if (!exit) return;
    clearInterval(exit.poll);
    clearTimeout(exit.expiry);
    exit = undefined;
  };
  const stopHarness = (reason: 'exit-grace' | 'cancel') => {
    clearExit();
    const afterMs = Date.now() - finalAt;
    stoppedHarness = { reason, afterMs };
    record({ at: new Date().toISOString(), type: 'runner', data: { stopped: reason, afterSecs: Math.round(afterMs / 1000) } });
    killHarnessOnce();
    abandonEventStream();
  };
  let parked = false;
  const reviewWaitPending = () => hasLiveReviewWait(readEvidence(id, lane).sessionId, opts.cwd);
  let awaitingReview = reviewWaitPending();
  const endSession = (ending: 'final-report' | 'park') => {
    if (final || parked) return;
    if (ending === 'park') {
      parked = true;
      const on = readStatusLog(id, lane).at(-1)?.waitingOn;
      const question = questionPark(id, lane);
      record({ at: new Date().toISOString(), type: 'runner', data: { parked: question ? 'question' : 'paused', ...(question ? { note: question.note } : {}), ...(on ? { on } : {}) } });
      opts.onPark?.();
    } else {
      final = true;
      opts.onFinal?.();
    }
    finalAt = Date.now();
    run.end();
    const poll = setInterval(() => {
      if (cancelRequested(id, lane)) stopHarness('cancel');
    }, Math.min(pollMs, exitGraceMs));
    const expiry = setTimeout(() => stopHarness('exit-grace'), exitGraceMs);
    exit = { poll, expiry };
  };

  const answerSupersedesQuestion = (verb: Verb) => {
    appendStatus(id, lane, 'working', 'operator message delivered');
    appendEvent(id, lane, { at: new Date().toISOString(), type: 'runner', data: { resumed: verb } });
  };

  const awaitInboxAnswerWithHeartbeat = async (verb: Verb): Promise<void> => {
    const on = readStatusLog(id, lane).at(-1)?.waitingOn;
    record({ at: new Date().toISOString(), type: 'runner', data: { waiting: verb, ...(on ? { on } : {}) } });
    while (true) {
      if (stopped() || harnessExitedOnItsOwn) return;
      if (cancelRequested(id, lane)) return cancel();
      if (deliverQueuedMessagesToNextTurn(run, id, lane) > 0) return answerSupersedesQuestion(verb);
      if (parkQuestion(id, lane, (opts.questionWaitMs ?? DEFAULT_QUESTION_WAIT_MS) / 1000)) {
        endSession('park');
        return;
      }
      touchEvents(id, lane);
      await sleep(pollMs);
    }
  };

  let liveBackgroundTasks = 0;
  let nudgedToReport = false;
  let hold:{ heartbeat: ReturnType<typeof setInterval>; expiry: ReturnType<typeof setTimeout> } | undefined;
  const runnerEvent = (data: Record<string, unknown>) =>
    record({ at: new Date().toISOString(), type: 'runner', data });

  const inHeavyLine = () => {
    try {
      return liveHeavyTickets({ dispatch: id }).length > 0;
    } catch {
      return false;
    }
  };

  const releaseHold = () => {
    if (!hold) return;
    clearInterval(hold.heartbeat);
    clearTimeout(hold.expiry);
    hold = undefined;
  };

  const askOnceToReportThenFail = () => {
    if (!nudgedToReport) {
      nudgedToReport = true;
      runnerEvent({ nudged: 'unreported' });
      run.send(opts.unreportedNudge ?? unreportedNudge(id));
      return;
    }
    appendStatus(id, lane, 'failed', 'ended without reporting a result, after being asked to');
    run.end();
  };

  const holdQuietTurnOpen = (ms: number) => {
    releaseHold();
    const heartbeat = setInterval(() => {
      if (cancelRequested(id, lane)) {
        releaseHold();
        cancel();
        return;
      }
      touchEvents(id, lane);
    }, pollMs);
    const expiry = setTimeout(() => {
      releaseHold();
      awaitingReview ||= reviewWaitPending();
      if (inHeavyLine() || awaitingReview) {
        runnerEvent({ holding: awaitingReview ? 'review' : 'heavy', forSecs: Math.round(ms / 1000) });
        holdQuietTurnOpen(ms);
        return;
      }
      runnerEvent({ backgroundWait: 'expired', live: liveBackgroundTasks });
      askOnceToReportThenFail();
    }, ms);
    hold = { heartbeat, expiry };
  };
  const workerIsAwake = releaseHold;

  for await (const ev of itemsUntilStopped(run.events, eventStreamAbandoned)) {
    record(ev);
    const liveReviewWait = reviewWaitPending();
    if (liveReviewWait || ev.type === 'tool-start' || ev.type === 'text') awaitingReview = liveReviewWait;
    if (ev.type === 'background') {
      liveBackgroundTasks = Number(ev.data?.live ?? 0);
      const backgroundWorkSettled = liveBackgroundTasks === 0;
      if (hold && backgroundWorkSettled) holdQuietTurnOpen(settleGraceMs);
      continue;
    }
    workerIsAwake();
    if (ev.type === 'tool-start' || ev.type === 'text') activity++;
    if (ev.type === 'tool-start' && Array.isArray(ev.data?.pushes)) {
      recordPush(id, lane, resolvePushTargets(ev.data.pushes.map(String), opts.cwd), ev.at);
    }
    if (ev.type === 'session' && ev.data?.sessionId) {
      const prior = readEvidence(id, lane).worker;
      mergeEvidence(id, lane, { sessionId: String(ev.data.sessionId),
        ...(ev.data.model === undefined ? {} : { worker: workerMetadata({ ...prior, model: ev.data.model, observedAt: ev.at }) }),
      });
    }
    if (ev.type !== 'turn-end' || cancelled || stopped() || final || parked) continue;
    const lastVerb = readStatusLog(id, lane).at(-1)?.verb;
    const workerReportedFinal = lastVerb !== undefined && TERMINAL_VERBS.includes(lastVerb);
    if (workerReportedFinal) {
      endSession('final-report');
      continue;
    }
    if (cancelRequested(id, lane)) {
      cancel();
      continue;
    }
    const waiting = lastVerb !== undefined && WAITING_VERBS.includes(lastVerb);
    if (deliverQueuedMessagesToNextTurn(run, id, lane) > 0) {
      if (waiting) answerSupersedesQuestion(lastVerb);
      continue;
    }
    const parkingWouldKillHeavyPush = lastVerb === 'paused' && readStatusLog(id, lane).at(-1)?.waitingOn === 'heavy';
    if (lastVerb === 'paused' && !parkingWouldKillHeavyPush) {
      endSession('park');
      continue;
    }
    if (waiting && !parkingWouldKillHeavyPush) {
      await awaitInboxAnswerWithHeartbeat(lastVerb);
      continue;
    }
    const subtype = ev.data?.subtype;
    const harnessEndedTurnInError = subtype !== undefined && subtype !== 'success';
    if (harnessEndedTurnInError) {
      run.end();
      continue;
    }
    const backgroundWorkStillRunning = liveBackgroundTasks > 0 || inHeavyLine() || awaitingReview;
    if (backgroundWorkStillRunning) {
      runnerEvent({ holding: 'background', live: liveBackgroundTasks, forSecs: Math.round(backgroundWaitMs / 1000) });
      holdQuietTurnOpen(backgroundWaitMs);
      continue;
    }
    askOnceToReportThenFail();
  }
  releaseHold();
  clearExit();
  tracker.flush();
  tracker.stop();
  const lastVerb = readStatusLog(id, lane).at(-1)?.verb;
  if (!cancelled && !stopped() && !final && !parked && awaitingReview &&
    !(lastVerb !== undefined && TERMINAL_VERBS.includes(lastVerb))) {
    appendStatus(id, lane, 'paused', 'Waiting for review', undefined, { waitingOn: 'review' });
    parked = true;
    opts.onPark?.();
  }
  return { cancelled, activity, final, ...(parked ? { parked } : {}), ...(stoppedHarness ? { stopped: stoppedHarness } : {}) };
}

export interface SettleInput {
  cancelled: boolean;
  wallClockHit: boolean;
  error?: string;
  budgetNote?: string;
}

export function settle(id: string, lane: Lane, stoppedRun: SettleInput): void {
  const lastVerb = readStatusLog(id, lane).at(-1)?.verb;
  const workerReportStandsAsFinal = lastVerb !== undefined && TERMINAL_VERBS.includes(lastVerb);
  if (workerReportStandsAsFinal) return;
  if (stoppedRun.cancelled) appendStatus(id, lane, 'failed', 'cancelled by operator');
  else if (stoppedRun.wallClockHit) appendStatus(id, lane, 'failed', `budget: out of time${stoppedRun.budgetNote ? `; ${stoppedRun.budgetNote}` : ''}; send continue to resume`);
  else if (stoppedRun.error) appendStatus(id, lane, 'failed', stoppedRun.error.slice(0, 500));
  else appendStatus(id, lane, 'failed', 'stopped without reporting a result');
}
