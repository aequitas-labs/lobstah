import * as fs from 'node:fs';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  uniqueTempPath,
  ghPrView,
  parsePrRef,
  readPr,
  acknowledge,
  appendEvent,
  appendStatus,
  complete,
  droppedModelNote,
  handoffNote,
  isUnresumable,
  isTrapCatch,
  loadConfig,
  lobstahHome,
  mergeEvidence,
  modelForHarness,
  originProgress,
  liveHeavyTickets,
  workClockWaiting,
  questionPark,
  isFinished,
  readActivity,
  readEvidence,
  chainPr,
  readStatusLog,
  releaseWorktreeLock,
  acquireWorktreeLock,
  resolveDispatch,
  configPath,
  cancelRequested,
  poolSlotLabel,
  poolSlotOf,
  requeue,
  reviewDraftNowNote,
  reviewDraftReserveReached,
  unhandled,
  worktreeProgress,
  workerMetadata,
} from '@lobstah/core';
import type { ChainPr, Config, Descriptor, Lane, RepoConfig, RunnerInfo, Verb } from '@lobstah/core';
import { loadAdapter } from '@lobstah/adapters';
import type { Adapter, AdapterRun } from '@lobstah/adapters';
import { allocate, chooseWorktree, claimPoolSlot, collectEvidence, prepareReuse, recoverWorktree, resetPoolWorktree, releaseChoreWorktree, worktreePath } from '@lobstah/worktree';
import type { ChooseInput, ClaimPoolInput, PoolClaim, WorktreeChoice } from '@lobstah/worktree';
import { buildPrompt } from './contract.js';
import { drive, settle } from './drive.js';
import { planStart } from './plan.js';
import { startWallClock } from './wallclock.js';
import { keepRemote } from './remote.js';
import type { StartPlan } from './plan.js';

export interface RunnerDeps {
  loadAdapter: (name: string) => Adapter;
  allocate: (repo: RepoConfig, id: string, fromRemoteBranch?: string) => Promise<string>;
  chooseWorktree: (input: ChooseInput) => Promise<WorktreeChoice>;
  prepareReuse: (repo: RepoConfig, dir: string) => Promise<{ setupRan: boolean }>;
  collectEvidence: (repo: RepoConfig, dir: string) => Promise<{ branch: string; commits: string[] }>;
  claimPool: (input: ClaimPoolInput) => Promise<PoolClaim>;
  resetPool: (repo: RepoConfig, dir: string, id: string, fromRemoteBranch?: string) => Promise<void>;
  reap: () => Promise<number>;
  prState: (url: string) => string | undefined;
}

function livePrState(url: string): string | undefined {
  const ref = parsePrRef(url);
  if (!ref) return undefined;
  try {
    return ghPrView(ref).state;
  } catch {
    return undefined;
  }
}

const defaultDeps: RunnerDeps = {
  loadAdapter,
  allocate,
  chooseWorktree,
  prepareReuse,
  collectEvidence,
  claimPool: claimPoolSlot,
  resetPool: resetPoolWorktree,
  reap: async () => 0,
  prState: livePrState,
};

const ADAPTER_SETTLE_AFTER_FINAL_REPORT_MS = 2000;
const DEFAULT_QUESTION_WAIT_SECS = 24 * 60 * 60;
const DEFAULT_EXIT_GRACE_SECS = 30;

function settledOrFallbackAfter<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<T>((resolve) => (timer = setTimeout(() => resolve(fallback), ms)));
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

const short = (s: string) => s.slice(0, 8);

export function boundPr(descriptor: Descriptor, lane: Lane): ChainPr | undefined {
  if (descriptor.pr?.url) {
    const chain = descriptor.followUp ? chainPr(descriptor.followUp, lane) : undefined;
    return { url: descriptor.pr.url, headRefName: descriptor.pr.headRefName ?? (chain?.url === descriptor.pr.url ? chain.headRefName : undefined) };
  }
  return descriptor.followUp ? chainPr(descriptor.followUp, lane) : undefined;
}

export function remotePolicyFor(
  descriptor: Pick<Descriptor, 'readOnly'>,
  repo: Pick<RepoConfig, 'pushEarly' | 'draftPr' | 'checkpointOnStop'>,
  cfg: Pick<Config, 'limits'>,
): { pushEarly: boolean; draftPr: boolean; checkpointOnStop: boolean } {
  if (descriptor.readOnly) return { pushEarly: false, draftPr: false, checkpointOnStop: false };
  return {
    pushEarly: repo.pushEarly ?? cfg.limits.pushEarly,
    draftPr: repo.draftPr ?? cfg.limits.draftPr,
    checkpointOnStop: repo.checkpointOnStop ?? cfg.limits.checkpointOnStop,
  };
}

export function draftPrTitle(id: string): string {
  return `lobstah ${short(id)}`;
}

function coldNote(cold: NonNullable<StartPlan['cold']>, cwd: string, trunk: string): string {
  const parts = [worktreeProgress(cwd, trunk)];
  if (cold.origin) parts.push(originProgress(cold.origin.id, cold.origin.lane));
  return handoffNote(cold.fromHarness ?? 'unknown', parts.join('\n\n'), cold.why);
}

export async function main(activeDir: string, lane: Lane, seams: Partial<RunnerDeps> = {}): Promise<void> {
  try {
    await runMain(activeDir, lane, seams);
  } catch (error) {
    let preparing = false;
    try { preparing = !!JSON.parse(fs.readFileSync(path.join(activeDir, 'runner.json'), 'utf8')).preparationDeadline; } catch {}
    if (preparing) throw new Error(`runner preparation failed: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
    throw error;
  } finally {
    await releaseChoreWorktree(path.basename(activeDir), lane, console.log);
  }
}

async function runMain(activeDir: string, lane: Lane, seams: Partial<RunnerDeps>): Promise<void> {
  const deps: RunnerDeps = { ...defaultDeps, ...seams };
  const id = path.basename(activeDir);
  if (isTrapCatch(id, lane)) throw new Error(`refusing headless runner for trap catch ${id}`);
  const status = (verb: Verb, note?: string) => appendStatus(id, lane, verb, note);

  const cfg = loadConfig();
  const descriptor = JSON.parse(fs.readFileSync(path.join(activeDir, 'descriptor.json'), 'utf8')) as Descriptor;
  if (descriptor.target || !descriptor.repo) throw new Error('configured trap work cannot launch headless');
  const resolved = resolveDispatch(descriptor, cfg);
  const repo = cfg.repos[descriptor.repo]!;

  const briefFile = path.join(activeDir, 'brief.md');
  if (!fs.existsSync(briefFile)) fs.writeFileSync(briefFile, descriptor.brief);
  const brief = fs.readFileSync(briefFile, 'utf8');

  const attempts = Number(process.env.LOBSTAH_ATTEMPTS ?? '1');
  const parkedWakeReason = process.env.LOBSTAH_WAKE;
  const questionWake = questionPark(id, lane);
  const runnerInfo: RunnerInfo = {
    pid: process.pid,
    startedAt: new Date().toISOString(),
    attempts,
    preparationDeadline: new Date(Date.now() + Math.max(1, resolved.limits.wallClockSecs || 900) * 1000).toISOString(),
  };
  fs.writeFileSync(path.join(activeDir, 'runner.json'), JSON.stringify(runnerInfo, null, 2));

  if (descriptor.systemRepair && descriptor.pr?.url) {
    const state = deps.prState(descriptor.pr.url) ?? readPr(parsePrRef(descriptor.pr.url)?.key ?? '')?.state;
    if (state === 'MERGED' || state === 'CLOSED') {
      status('failed', `cancelled: ${descriptor.pr.url} is ${state.toLowerCase()}; nothing to repair`);
      complete(id, lane);
      return;
    }
  }

  const plan = planStart({
    id,
    lane,
    descriptor,
    cfg,
    resolvedHarness: resolved.harness,
    envResume: process.env.LOBSTAH_RESUME,
  });
  const wtFile = path.join(activeDir, 'worktree.json');
  let recorded: string | undefined;
  let recovered = false;
  let choice: WorktreeChoice | undefined;
  if (fs.existsSync(wtFile)) {
    recorded = (JSON.parse(fs.readFileSync(wtFile, 'utf8')) as { path: string }).path;
    if (!fs.existsSync(recorded)) throw new Error(`recorded worktree ${recorded} is gone`);
  } else if (fs.existsSync(worktreePath(id))) {
    recorded = await recoverWorktree(repo, id);
    recovered = true;
  } else if (descriptor.followUp && cfg.limits.reuseWorktree !== false) {
    choice = await deps.chooseWorktree({ id, lane, repoKey: descriptor.repo, repo, followUp: descriptor.followUp });
  }
  let poolClaim: Extract<PoolClaim, { claimed: true }> | undefined;
  let poolNote: string | undefined;
  if (!recorded && !choice?.reuse && descriptor.pool) {
    const pool = cfg.pools[descriptor.pool];
    if (!pool) throw new Error(`unknown pool "${descriptor.pool}" — add [pools.${descriptor.pool}] to ${configPath()}`);
    if (pool.repo !== descriptor.repo) throw new Error(`pool ${descriptor.pool} serves repo ${pool.repo}, not ${descriptor.repo}`);
    const got = await deps.claimPool({ name: descriptor.pool, pool, repo, id, lane });
    if (got.claimed) {
      poolClaim = got;
      poolNote = `pool worktree ${got.label}`;
    } else if (pool.overflow === 'queue') {
      if (cancelRequested(id, lane)) {
        status('failed', `cancelled by request while waiting for a pool ${descriptor.pool} worktree`);
        complete(id, lane);
        return;
      }
      requeue(id, lane);
      console.log(`[runner] pool ${descriptor.pool} has no free worktree: back in the queue`);
      return;
    } else {
      poolNote = `pool ${descriptor.pool} full${got.refused.length ? ` (${got.refused.join('; ')})` : ''}: cold worktree`;
    }
  }
  const worktreeNote = [
    choice
      ? choice.reuse
        ? `reusing worktree of ${short(choice.from)}`
        : `fresh worktree (${choice.reason})`
      : recovered ? 'recovered own unrecorded worktree' : undefined,
    poolNote,
  ].filter(Boolean).join('; ') || undefined;

  const firstModel = modelForHarness(plan.harness, resolveDispatch({ ...descriptor, harness: plan.harness }, cfg).model);
  const firstNote = [
    parkedWakeReason ? `woke from pause: ${parkedWakeReason}` : attempts > 1 ? `attempt ${attempts}` : undefined,
    plan.note,
    firstModel.dropped ? droppedModelNote(plan.harness, firstModel.dropped) : undefined,
    worktreeNote,
  ]
    .filter(Boolean)
    .join('; ');
  status('working', firstNote || undefined);
  appendEvent(id, lane, {
    at: new Date().toISOString(),
    type: 'runner',
    data: { pid: process.pid, attempts, harness: plan.harness, ...(plan.resume ? { resume: plan.resume.sessionId } : {}) },
  });
  const recordedSessionId = readEvidence(id, lane).sessionId;
  const sessionIdStillOurs = plan.resume?.own ? recordedSessionId : undefined;
  mergeEvidence(id, lane, { harness: plan.harness, sessionId: sessionIdStillOurs });

  const repairStartsAtPrHead = descriptor.systemRepair ? descriptor.pr?.headRefName : undefined;
  let cwd: string;
  if (recorded) {
    cwd = recorded;
    const held = acquireWorktreeLock(cwd, id, lane);
    if (held) throw new Error(`worktree at ${cwd} is in use by ${held.id} — wait for that dispatch to release it before retrying`);
    if (recovered) {
      await deps.prepareReuse(repo, cwd);
      fs.writeFileSync(wtFile, JSON.stringify({ path: cwd }, null, 2));
    }
  } else if (choice?.reuse) {
    cwd = choice.path;
    const { setupRan } = await deps.prepareReuse(repo, cwd);
    if (setupRan) console.log(`[runner] lockfile changed since setup last ran in ${cwd}: setup re-run`);
    appendEvent(id, lane, {
      at: new Date().toISOString(),
      type: 'runner',
      data: { worktree: cwd, worktreeOf: choice.owner, setupRan },
    });
    fs.writeFileSync(wtFile, JSON.stringify({ path: cwd, of: choice.owner }, null, 2));
  } else if (poolClaim) {
    cwd = poolClaim.dir;
    await deps.resetPool(repo, cwd, id, repairStartsAtPrHead);
    fs.writeFileSync(wtFile, JSON.stringify({ path: cwd, pool: poolClaim.label }, null, 2));
  } else {
    cwd = await deps.allocate(repo, id, repairStartsAtPrHead);
    acquireWorktreeLock(cwd, id, lane);
    fs.writeFileSync(wtFile, JSON.stringify({ path: cwd }, null, 2));
  }
  delete runnerInfo.preparationDeadline;
  fs.writeFileSync(path.join(activeDir, 'runner.json'), JSON.stringify(runnerInfo, null, 2));
  const worktreeOf = (JSON.parse(fs.readFileSync(wtFile, 'utf8')) as { of?: string }).of;
  const inPool = poolSlotOf(cwd);
  mergeEvidence(id, lane, { worktree: cwd, worktreeOf, ...(inPool ? { pool: poolSlotLabel(inPool.pool, inPool.slot) } : {}) });

  const existingPr = boundPr(descriptor, lane);
  if (existingPr) mergeEvidence(id, lane, { prUrl: existingPr.url });

  const remotePolicy = remotePolicyFor(descriptor, repo, cfg);
  const remoteEnabled = Object.values(remotePolicy).some(Boolean);
  const remote = keepRemote({
    id, lane, cwd, trunk: repo.trunk,
    title: draftPrTitle(id),
    policy: remotePolicy,
    existingPrUrl: existingPr?.url,
  });

  const wakeNote = (): string | undefined => {
    if (!parkedWakeReason) return undefined;
    const messagesWhileParked = unhandled(id, lane);
    for (const message of messagesWhileParked) acknowledge(id, lane, message.file);
    return [
      `You were ${questionWake ? "waiting on a person" : "paused"} and this dispatch was parked. The wait ended: ${parkedWakeReason}. Continue the work, and report as before.`,
      ...messagesWhileParked.map((message) => message.text),
    ].join('\n\n');
  };
  const envNudge = [process.env.LOBSTAH_NUDGE, wakeNote()].filter(Boolean).join('\n\n') || undefined;
  const planNudge = plan.cold && !envNudge ? coldNote(plan.cold, cwd, repo.trunk) : undefined;
  const promptWith = (nudge: string | undefined) =>
    buildPrompt(brief, { id, nudge, attachments: descriptor.attachments, existingPr, reviewJob: descriptor.reviewTests !== undefined });

  const repoLayoutBinDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'bin');
  const pathWithRepoCliForWorker = fs.existsSync(path.join(repoLayoutBinDir, 'lobstah'))
    ? `${repoLayoutBinDir}${path.delimiter}${process.env.PATH ?? ''}`
    : undefined;

  let wallClockHit = false;
  let current: AdapterRun | undefined;
  const wallFile = path.join(activeDir, 'wallclock.json');
  const wallState = (() => {
    try {
      return JSON.parse(fs.readFileSync(wallFile, 'utf8')) as {
        elapsedMs: number; windowMs: number; lastProgressAt?: string; lastHead?: string;
      };
    } catch { return { elapsedMs: 0, windowMs: resolved.limits.wallClockSecs! * 1000 }; }
  })();
  const head = () => {
    try { return execFileSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); }
    catch { return undefined; }
  };
  wallState.lastHead ??= head();
  const maxWallMs = Math.max(resolved.limits.wallClockSecs ?? 0,
    cfg.limits.maxWallClockSecs ?? (resolved.limits.wallClockSecs ?? 0) * 4) * 1000;
  const persistWall = (elapsedMs: number, windowMs: number) => {
    const tmp = uniqueTempPath(wallFile);
    fs.writeFileSync(tmp, JSON.stringify({ ...wallState, elapsedMs, windowMs }));
    fs.renameSync(tmp, wallFile);
  };
  const madeProgress = () => {
    const activity = readActivity(id, lane);
    const recent = activity && Date.now() - Date.parse(activity.at) <= cfg.limits.wedgeThresholdSecs * 1000;
    if (recent && activity.at !== wallState.lastProgressAt) {
      wallState.lastProgressAt = activity.at;
      wallState.lastHead = head();
      return true;
    }
    const currentHead = head();
    if (currentHead && currentHead !== wallState.lastHead) {
      wallState.lastHead = currentHead;
      return true;
    }
    return false;
  };
  const reviewTests = descriptor.reviewTests;
  let reviewToldToDraft = false;
  const tellReviewToDraftAtReserve = (elapsedMs: number, windowMs: number): void => {
    if (!reviewTests || reviewToldToDraft || !reviewDraftReserveReached(windowMs - elapsedMs, reviewTests)) return;
    reviewToldToDraft = true;
    appendEvent(id, lane, { at: new Date().toISOString(), type: 'runner', data: { reviewDraftReserve: 'reached' } });
    current?.send(reviewDraftNowNote(id));
  };
  const wallTimer = resolved.limits.wallClockSecs
    ? startWallClock({
        limitMs: resolved.limits.wallClockSecs * 1000,
        maxMs: maxWallMs,
        initialElapsedMs: wallState.elapsedMs,
        initialWindowMs: wallState.windowMs,
        paused: () => {
          const last = readStatusLog(id, lane).at(-1);
          const waitingInHeavyLine = liveHeavyTickets({ dispatch: id }).some((ticket) => ticket.state === 'waiting');
          return workClockWaiting(id, lane, last) || isFinished(id, lane) || waitingInHeavyLine;
        },
        progress: madeProgress,
        onTick: (elapsedMs, windowMs) => {
          persistWall(elapsedMs, windowMs);
          tellReviewToDraftAtReserve(elapsedMs, windowMs);
        },
        onExpire: () => {
          if (isFinished(id, lane)) return;
          wallClockHit = true;
          current?.kill();
        },
      })
    : undefined;

  if (wallTimer && wallState.elapsedMs >= maxWallMs) {
    wallTimer.stop();
    const saved = remoteEnabled ? await remote.saveBeforeStop() : undefined;
    settle(id, lane, { cancelled: false, wallClockHit: true, budgetNote: saved });
    releaseWorktreeLock(cwd, id);
    complete(id, lane);
    return;
  }

  const runOnce = async (harness: string, prompt: string, resumeSession: string | undefined) => {
    const launch = resolveDispatch({ ...descriptor, harness }, cfg);
    const noRawFlagsOverrideLaunch = resolved.flags.length === 0;
    mergeEvidence(id, lane, { worker: workerMetadata({ harness,
      observedAt: new Date().toISOString(),
      model: noRawFlagsOverrideLaunch ? modelForHarness(harness, launch.model).model : undefined,
      config: {
        effort: noRawFlagsOverrideLaunch ? resolved.effort : null,
        permissionMode: noRawFlagsOverrideLaunch && harness === 'claude' ? 'bypassPermissions' : null,
      },
    }) });
    const run = await deps.loadAdapter(harness).start({
      id,
      cwd,
      prompt,
      model: modelForHarness(harness, launch.model).model,
      effort: resolved.effort,
      codexSandbox: launch.codexSandbox,
      codexCliPath: launch.codexCliPath,
      limits: resolved.limits,
      env: {
        ...resolved.env,
        LOBSTAH_HOME: lobstahHome(),
        ...(pathWithRepoCliForWorker ? { PATH: pathWithRepoCliForWorker } : {}),
      },
      flags: resolved.flags,
      resumeSession,
    });
    current = run;
    const driven = await drive(run, {
      id,
      lane,
      cwd,
      stopped: () => wallClockHit,
      backgroundWaitMs: (reviewTests ? Math.min(reviewTests.commandSecs, cfg.limits.backgroundWaitSecs) : cfg.limits.backgroundWaitSecs) * 1000,
      ...(reviewTests ? { unreportedNudge: reviewDraftNowNote(id) } : {}),
      questionWaitMs: (cfg.limits.questionWaitSecs ?? DEFAULT_QUESTION_WAIT_SECS) * 1000,
      exitGraceMs: (cfg.limits.exitGraceSecs ?? DEFAULT_EXIT_GRACE_SECS) * 1000,
      onFinal: () => wallTimer?.stop(),
      onPark: () => wallTimer?.stop(),
    });
    const { cancelled, activity, parked } = driven;
    if (driven.stopped) {
      const reaped = await deps.reap();
      console.log(`[runner] harness stopped (${driven.stopped.reason}) ${Math.round(driven.stopped.afterMs / 1000)}s after the final report; ${reaped} process(es) stopped`);
      mergeEvidence(id, lane, {
        harnessStopped: {
          reason: driven.stopped.reason,
          afterSecs: Math.round(driven.stopped.afterMs / 1000),
          at: new Date().toISOString(),
        },
      });
    }
    const result = driven.final || parked ? await settledOrFallbackAfter(run.done, ADAPTER_SETTLE_AFTER_FINAL_REPORT_MS, {}) : await run.done;
    return { cancelled, activity, parked: parked === true, result };
  };

  let finalReport = false;
  let parkedExit = false;
  try {
    let outcome = await runOnce(plan.harness, promptWith(envNudge ?? planNudge), plan.resume?.sessionId);

    const resumeRefusedBeforeAnyWork =
      plan.resume &&
      !outcome.cancelled &&
      !wallClockHit &&
      outcome.activity === 0 &&
      isUnresumable(outcome.result.error)
        ? plan.resume
        : undefined;
    if (resumeRefusedBeforeAnyWork) {
      const reason = outcome.result.error!.replace(/\s+/g, ' ').slice(0, 200).trim();
      const coldHarness = resolved.harness;
      const coldModel = modelForHarness(coldHarness, resolved.model);
      status(
        'working',
        `resume-fallback: ${reason} — starting cold on ${coldHarness}` +
          (coldModel.dropped ? `; ${droppedModelNote(coldHarness, coldModel.dropped)}` : ''),
      );
      appendEvent(id, lane, {
        at: new Date().toISOString(),
        type: 'runner',
        data: { resumeFallback: reason, harness: coldHarness },
      });
      mergeEvidence(id, lane, { resumeFallback: reason, sessionId: undefined, harness: coldHarness });
      const note = coldNote(
        {
          why: `resume of session ${resumeRefusedBeforeAnyWork.sessionId} failed`,
          fromHarness: plan.harness,
          ...(resumeRefusedBeforeAnyWork.origin ? { origin: resumeRefusedBeforeAnyWork.origin } : {}),
        },
        cwd,
        repo.trunk,
      );
      outcome = await runOnce(coldHarness, promptWith([envNudge, note].filter(Boolean).join('\n\n')), undefined);
    }

    wallTimer?.stop();
    const { cancelled, result } = outcome;

    const workerParkedForAWait =
      outcome.parked && !cancelled && !wallClockHit && (readStatusLog(id, lane).at(-1)?.verb === 'paused' || questionPark(id, lane));
    if (workerParkedForAWait) {
      parkedExit = true;
      await remote.stop();
      const gitEvidence = await deps.collectEvidence(repo, cwd).catch(() => ({}));
      mergeEvidence(id, lane, { ...gitEvidence, sessionId: result.sessionId ?? readEvidence(id, lane).sessionId });
      console.log(`[runner] ${questionPark(id, lane) ? 'unanswered question' : 'worker paused'}: session ended, dispatch parked`);
      return;
    }

    const workerReportStandsAsFinal = isFinished(id, lane);
    finalReport = workerReportStandsAsFinal;
    let savedNote: string | undefined;
    if (remoteEnabled && !workerReportStandsAsFinal) {
      savedNote = await remote.saveBeforeStop();
      status('working', `work saved before stop: ${savedNote}`);
    } else {
      await remote.stop();
    }

    try {
      const gitEvidence = await deps.collectEvidence(repo, cwd);
      console.log(`[runner] git evidence: ${JSON.stringify(gitEvidence)}`);
      mergeEvidence(id, lane, { ...gitEvidence, sessionId: result.sessionId ?? readEvidence(id, lane).sessionId });
      console.log(`[runner] evidence after merge: ${JSON.stringify(readEvidence(id, lane))}`);
    } catch (err) {
      mergeEvidence(id, lane, {
        note: `evidence collection failed: ${err instanceof Error ? err.message : String(err)}`.slice(0, 300),
      });
    }

    settle(id, lane, { cancelled, wallClockHit, error: result.error, budgetNote: savedNote });
  } finally {
    wallTimer?.stop();
    if (finalReport || parkedExit) {
      const reaped = await deps.reap().catch(() => 0);
      if (reaped > 0) console.log(`[runner] ${reaped} leftover process(es) stopped`);
    }
    if (!parkedExit) {
      releaseWorktreeLock(cwd, id);
      complete(id, lane);
    }
  }
}
