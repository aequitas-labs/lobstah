import { reconcileConfiguredProfiles, reconcileAssistance } from '@lobstah/core';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { startTelemetrySchedule } from './telemetry-schedule.js';
import {
  uniqueTempPath,
  reviewFleetCauses,
  reviewFleetCauseText,
  listReviews,
  appendStatus,
  codexThreadHolders,
  endHarnessProcess,
  bounceExpiredSignOffs,
  cancelRequested,
  claimNext,
  clearHold,
  recoverTrapCaches,
  formatGB,
  GB,
  lastCullPassAt,
  pendingIds,
  postNotice,
  queuedDescriptor,
  readHold,
  stampCullPass,
  statfsFreeBytes,
  worktreesDir,
  writeHold,
  COMPILED_BINARY,
  detectHarnesses,
  ensureLayout,
  sweepWorktreeTrash,
  executorPath,
  laneDirs,
  lastEventAt,
  loadConfig,
  lobstahHome,
  lobstahVersion,
  listTraps,
  trapLabel,
  trapNameForId,
  noticeOrphanedBait,
  noticeStalledTraps,
  noticeIdleTrapClaims,
  noticeDispatchProgress,
  readSessionClaim,
  isTrapCatch,
  isFinished,
  isParked,
  slotUsage,
  unhandled,
  readStatusLog,
  releaseDispatchLock,
  daemonSkip,
  sweepGhostTraps,
  expireReservations,
  heavyDaemonPass,
  liveHeavyTickets,
  workClockWaiting,
  reconcileTrapQuestions,
  poolDir,
  poolWaits,
  poolWarmDue,
  refreshHostedViews,
} from '@lobstah/core';
import type { Config, Descriptor, FreeBytesReader, Lane, RunnerInfo } from '@lobstah/core';
import { classify, killGroup, pidAlive, processStartTime } from './liveness.js';
import { DEFAULT_NOTIFY_VERBS, execNotify, notifiableIds, pendingNotifications } from './notify.js';

const require_ = createRequire(import.meta.url);

const CRASHED_CLAIM_STALE_MS = 5 * 60_000;
const DEFAULT_EXIT_GRACE_SECS = 30;
const DEFAULT_QUESTION_WAIT_SECS = 24 * 60 * 60;
const QUEUE_WRITE_BURST_SETTLE_MS = 50;

function runnerEntry(): string {
  try {
    return require_.resolve('@lobstah/runner');
  } catch {
    return fileURLToPath(new URL('./runner.js', import.meta.url));
  }
}

export interface ActiveState {
  id: string;
  lane: Lane;
  dir: string;
  runner?: RunnerInfo;
}

function readRunnerInfo(dir: string): RunnerInfo | undefined {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, 'runner.json'), 'utf8')) as RunnerInfo;
  } catch {
    return undefined;
  }
}

function listActive(lane: Lane): ActiveState[] {
  const dir = laneDirs(lane).active;
  return fs
    .readdirSync(dir)
    .filter((f) => !f.startsWith('.'))
    .map((id) => {
      const d = path.join(dir, id);
      return { id, lane, dir: d, runner: readRunnerInfo(d) };
    });
}

function finalize(st: ActiveState): void {
  try {
    releaseDispatchLock(st.dir, st.id);
  } catch {
  }
  try {
    fs.renameSync(st.dir, path.join(laneDirs(st.lane).done, st.id));
  } catch {
  }
}

function consumeSwapHandoffNote(st: ActiveState): string | undefined {
  const handoffFile = path.join(st.dir, 'handoff');
  if (!fs.existsSync(handoffFile)) return undefined;
  const handoffNote = fs.readFileSync(handoffFile, 'utf8');
  fs.unlinkSync(handoffFile);
  return handoffNote;
}

export function spawnRunner(st: ActiveState, opts: { attempts: number; resume?: string; nudge?: string; wake?: string }): void {
  const nudge = opts.nudge || consumeSwapHandoffNote(st);
  const logPath = path.join(laneDirs(st.lane).state, `${st.id}.runner.log`);
  const log = fs.openSync(logPath, 'a');
  const runnerArgv = COMPILED_BINARY ? ['__runner', st.dir, st.lane] : [runnerEntry(), st.dir, st.lane];
  const child = spawn(process.execPath, runnerArgv, {
    detached: true,
    stdio: ['ignore', log, log],
    env: {
      ...process.env,
      LOBSTAH_ATTEMPTS: String(opts.attempts),
      ...(opts.resume ? { LOBSTAH_RESUME: opts.resume } : {}),
      ...(nudge ? { LOBSTAH_NUDGE: nudge } : {}),
      ...(opts.wake ? { LOBSTAH_WAKE: opts.wake } : {}),
    },
  });
  fs.closeSync(log);
  child.unref();
  const info: RunnerInfo = {
    pid: child.pid ?? -1,
    startedAt: new Date().toISOString(),
    processStartTime: child.pid ? processStartTime(child.pid) : undefined,
    attempts: opts.attempts,
  };
  fs.writeFileSync(path.join(st.dir, 'runner.json'), JSON.stringify(info, null, 2));
}

function sessionOf(st: ActiveState): string | undefined {
  try {
    const ev = JSON.parse(fs.readFileSync(path.join(laneDirs(st.lane).state, `${st.id}.evidence`), 'utf8')) as { sessionId?: string };
    return ev.sessionId;
  } catch {
    return undefined;
  }
}

export function reconcileOne(
  st: ActiveState,
  cfg: Config,
  log: (m: string) => void,
  spawnHeadless: typeof spawnRunner = spawnRunner,
  resumeGrace = false,
): void {
  const hasDescriptor = fs.existsSync(path.join(st.dir, 'descriptor.json'));
  if (!hasDescriptor) {
    let claimDirectoryModifiedAt: number;
    try {
      claimDirectoryModifiedAt = fs.statSync(st.dir).mtimeMs;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw error;
    }
    const crashedClaimAgeMs = Date.now() - claimDirectoryModifiedAt;
    if (crashedClaimAgeMs > CRASHED_CLAIM_STALE_MS) fs.rmSync(st.dir, { recursive: true, force: true });
    return;
  }

  const statusLog = readStatusLog(st.id, st.lane);
  const lastVerb = statusLog.at(-1)?.verb;
  const alive = st.runner ? pidAlive(st.runner.pid, st.runner.processStartTime) : undefined;

  const sessionClaim = readSessionClaim(st.id, st.lane);
  if (sessionClaim) {
    if (lastVerb === 'done' || lastVerb === 'failed') {
      finalize(st);
      log(`${st.id}: ${lastVerb} (claimed by ${sessionClaim.by}), finalized`);
    }
    return;
  }

  if (cancelRequested(st.id, st.lane)) {
    if (st.runner && alive) {
      log(`${st.id}: cancel requested, killing group ${st.runner.pid}`);
      killGroup(st.runner.pid);
      return;
    }
    if (lastVerb !== 'done' && lastVerb !== 'failed') {
      appendStatus(st.id, st.lane, 'failed', 'cancelled by request; work preserved');
    }
    finalize(st);
    log(`${st.id}: cancelled, finalized`);
    return;
  }

  const runnerRecordUnknown = st.runner
    ? !Number.isInteger(st.runner.pid) || st.runner.pid <= 0 || !Number.isFinite(Date.parse(st.runner.startedAt))
    : fs.existsSync(path.join(st.dir, 'runner.json'));
  if (!isFinished(st.id, st.lane) && runnerRecordUnknown) {
    log(`${st.id}: state unknown — leaving untouched`);
    return;
  }

  if (!isFinished(st.id, st.lane) && st.runner?.preparationDeadline && Date.now() >= Date.parse(st.runner.preparationDeadline) && !isParked(st.id, st.lane)) {
    if (lastVerb !== 'failed') appendStatus(st.id, st.lane, 'failed', 'runner preparation deadline expired during checkout or setup; check the runner log and repository setup before retrying');
    if (alive) killGroup(st.runner.pid, 'SIGKILL');
    else finalize(st);
    log(`${st.id}: preparation deadline expired; stopping runner and preserving work`);
    return;
  }

  const seen = classify({
    parked: isParked(st.id, st.lane),
    hasRunner: st.runner !== undefined,
    alive,
    lastVerb,
    pausedWaiting: workClockWaiting(st.id, st.lane, statusLog.at(-1)) || liveHeavyTickets({ dispatch: st.id }).length > 0,
    lastEventAt: lastEventAt(st.id, st.lane),
    startedAt: st.runner ? Date.parse(st.runner.startedAt) : undefined,
    now: Date.now(),
    wedgeThresholdMs: cfg.limits.wedgeThresholdSecs * 1000,
  });
  const wokenRunnerDiedBeforeReporting = seen === 'parked' && !isParked(st.id, st.lane);
  const classification = wokenRunnerDiedBeforeReporting ? 'dead' : seen;

  switch (classification) {
    case 'unclaimed':
      spawnHeadless(st, { attempts: 1 });
      log(`${st.id}: spawned runner`);
      break;
    case 'terminal': {
      if (!alive) {
        finalize(st);
        break;
      }
      const finishedAt = Date.parse(statusLog.at(-1)?.at ?? '') || 0;
      const exitGraceThenWedgeMs = ((cfg.limits.exitGraceSecs ?? DEFAULT_EXIT_GRACE_SECS) + cfg.limits.wedgeThresholdSecs) * 1000;
      const lateMs = Date.now() - finishedAt;
      if (st.runner && finishedAt > 0 && lateMs > exitGraceThenWedgeMs) {
        const outlivedSigterm = lateMs > 2 * exitGraceThenWedgeMs;
        killGroup(st.runner.pid, outlivedSigterm ? 'SIGKILL' : 'SIGTERM');
        log(`${st.id}: ${lastVerb} ${Math.round(lateMs / 1000)}s ago but its runner is alive — stopping group ${st.runner.pid}`);
      }
      break;
    }
    case 'busy':
      break;
    case 'parked':
      break;
    case 'dead': {
      const attempts = (st.runner?.attempts ?? 0) + 1;
      if (attempts <= cfg.limits.maxRestartAttempts + 1) {
        log(`${st.id}: runner died, respawning (attempt ${attempts})`);
        spawnHeadless(st, { attempts, resume: sessionOf(st) });
      } else {
        appendStatus(st.id, st.lane, 'failed', 'runner died repeatedly; work preserved');
        finalize(st);
        log(`${st.id}: failed after ${attempts - 1} restarts`);
      }
      break;
    }
    case 'wedged': {
      if (resumeGrace) break;
      const attempts = (st.runner?.attempts ?? 0) + 1;
      if (st.runner) killGroup(st.runner.pid, 'SIGKILL');
      if (attempts <= cfg.limits.maxRestartAttempts + 1) {
        log(`${st.id}: wedged (no activity), forking session with a nudge (attempt ${attempts})`);
        spawnHeadless(st, {
          attempts,
          resume: sessionOf(st),
          nudge:
            'The previous attempt stalled with no tool activity. Review git log and git status in this worktree, then continue the brief from where it stopped.',
        });
      } else {
        appendStatus(st.id, st.lane, 'failed', 'wedged repeatedly; work preserved');
        finalize(st);
        log(`${st.id}: failed after repeated wedges`);
      }
      break;
    }
    case 'unknown':
      log(`${st.id}: state unknown — leaving untouched`);
      break;
  }
}

export function wakeReason(id: string, lane: Lane, now = Date.now()): string | undefined {
  const messages = unhandled(id, lane).length;
  if (messages > 0) return `${messages} operator message(s) arrived`;
  const until = Date.parse(readStatusLog(id, lane).at(-1)?.until ?? '');
  if (Number.isFinite(until) && now >= until) return 'the pause reached its --until time';
  return undefined;
}

export function wakeParked(
  lane: Lane,
  freeSlots: number,
  log: (m: string) => void,
  spawnHeadless: typeof spawnRunner = spawnRunner,
  now = Date.now(),
): number {
  let woke = 0;
  const parked = listActive(lane).filter(
    (st) => st.runner && !isTrapCatch(st.id, lane) && isParked(st.id, lane) && !cancelRequested(st.id, lane) &&
      !pidAlive(st.runner.pid, st.runner.processStartTime),
  );
  for (const st of parked) {
    if (woke >= freeSlots) break;
    const why = wakeReason(st.id, lane, now);
    if (!why) continue;
    spawnHeadless(st, { attempts: st.runner?.attempts ?? 1, resume: sessionOf(st), wake: why });
    woke++;
    log(`${st.id}: parked, woke (${why})`);
  }
  return woke;
}

function writeHeartbeat(cfg: Config): void {
  const payload = {
    machineId: os.hostname(),
    repos: Object.keys(cfg.repos),
    harnesses: detectHarnesses(),
    maxConcurrent: cfg.limits.maxConcurrent,
    version: lobstahVersion(),
    pid: process.pid,
    heartbeat: new Date().toISOString(),
  };
  const tmp = uniqueTempPath(executorPath());
  fs.writeFileSync(tmp, JSON.stringify(payload, null, 2));
  fs.renameSync(tmp, executorPath());
}

export interface DaemonCuller {
  start?(log: (m: string) => void): boolean;
  retention(days: number, now: number, log: (m: string) => void): number;
  release?(now: number, log: (m: string) => void): string[];
  pressure(enough: () => boolean, now: number, log: (m: string) => void): number;
}

export function spawnPoolWarm(name: string): void {
  const dir = poolDir(name);
  fs.mkdirSync(dir, { recursive: true });
  const log = fs.openSync(path.join(dir, 'warm.log'), 'a');
  const argv = COMPILED_BINARY ? ['__pool-warm', name] : [runnerEntry(), '--pool-warm', name];
  const child = spawn(process.execPath, argv, { detached: true, stdio: ['ignore', log, log], env: process.env });
  fs.closeSync(log);
  child.unref();
}

export const POOL_WARM_SPAWN_MS = 30_000;
const warmSpawnedAt = new Map<string, number>();

export function poolPass(cfg: Config, hooks: DaemonHooks, log: (m: string) => void): string[] {
  const now = hooks.now?.() ?? Date.now();
  const started: string[] = [];
  for (const [name, pool] of Object.entries(cfg.pools ?? {})) {
    const key = `${lobstahHome()}\0${name}`;
    if (now - (warmSpawnedAt.get(key) ?? -Infinity) < POOL_WARM_SPAWN_MS) continue;
    let why: string | undefined;
    try {
      why = poolWarmDue(name, pool, now);
    } catch (err) {
      log(`pool ${name}: ${err instanceof Error ? err.message : String(err)}`);
      continue;
    }
    if (!why) continue;
    warmSpawnedAt.set(key, now);
    (hooks.spawnPoolWarm ?? spawnPoolWarm)(name);
    started.push(name);
    log(`pool ${name}: warm-up started (${why})`);
  }
  return started;
}

export interface ChoreWorktreeHooks {
  finished(id: string, log: (m: string) => void): void;
  retry(log: (m: string) => void): void;
}

export interface DaemonHooks {
  automaticUpgrade?: (now: number, log: (message: string) => void) => Promise<void>;
  prQuestions?: (now: number, log: (message: string) => void) => void;
  usageLimits?: (now: number, log: (message: string) => void) => void;
  culler?: DaemonCuller;
  choreWorktrees?: ChoreWorktreeHooks;
  freeBytes?: FreeBytesReader;
  now?: () => number;
  spawnRunner?: typeof spawnRunner;
  spawnPoolWarm?: (name: string) => void;
  prWatches?: (now: number, log: (message: string) => void) => void;
  todoFiring?: (now: number, log: (message: string) => void) => void;
  runCleanup?: (now: number, log: (message: string) => void) => void;
  codexServerWatch?: (now: number, log: (message: string) => void) => void;
  codexTrapWatch?: (now: number, log: (message: string) => void) => void;
  codexClaimWatch?: (now: number, log: (message: string) => void) => void;
  codexHookWatch?: (now: number, log: (message: string) => void) => void;
  turnWaits?: (now: number, log: (message: string) => void) => void;
  idleTraps?: (cfg: Config, now: number, log: (message: string) => void) => void;
  trapPanes?: (now: number, log: (message: string) => void) => void;
  trapStarts?: (cfg: Config, now: number, log: (message: string) => void) => void;
  hostedStart?: () => Promise<void>;
  hostedPoll?: () => Promise<void>;
  hostedRefresh?: () => Promise<void>;
}

export const CULL_INTERVAL_MS = 3_600_000;

export function retentionPass(cfg: Config, hooks: DaemonHooks, log: (m: string) => void): boolean {
  const days = cfg.limits.retentionDays;
  const release = cfg.limits.releaseOnMerge === true && hooks.culler?.release !== undefined;
  const records = cfg.limits.recordRetentionDays > 0;
  const caches = Object.values(cfg.repos).some((repo) => repo.caches?.length);
  if (!hooks.culler || (!(days > 0) && !records && !release && !caches)) return false;
  const now = hooks.now?.() ?? Date.now();
  const last = lastCullPassAt();
  if (last !== undefined && now - last < CULL_INTERVAL_MS) return false;
  if (hooks.culler.start) return hooks.culler.start(log);
  stampCullPass(now);
  if (release) {
    try {
      const ids = hooks.culler.release!(now, log);
      if (ids.length > 0) {
        const text = `released on merge: ${ids.length} worktree(s) of merged PRs removed (${ids.map((id) => id.slice(0, 8)).join(', ')}); branches kept`;
        postNotice({ kind: 'worktree-released', text });
        log(text);
      }
    } catch (err) {
      log(`release on merge error: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  if (days > 0 || records) {
    try {
      const n = hooks.culler.retention(days, now, log);
      if (n > 0) log(`retention cull: ${n} finished dispatch(es) cleaned up; records archived after ${cfg.limits.recordRetentionDays}d`);
    } catch (err) {
      log(`retention cull error: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return true;
}

function liftHold(log: (m: string) => void, text: string): void {
  if (!readHold()) return;
  clearHold();
  postNotice({ kind: 'disk-cleared', text });
  log(text);
}

export const DISK_HOLD_NOTICE_INTERVAL_MS = 30 * 60_000;

function recoverCachesUnderPressure(cfg: Config, hooks: DaemonHooks, log: (m: string) => void): void {
  const read = hooks.freeBytes ?? statfsFreeBytes;
  if (!hooks.culler?.start) {
    recoverTrapCaches(cfg, worktreesDir(), read, log);
    return;
  }
  const threshold = Math.max(cfg.limits.cacheMinFreeGB ?? 0, cfg.limits.minFreeGB ?? 0) * GB;
  try { if (threshold > 0 && read(worktreesDir()) < threshold) hooks.culler.start(log); }
  catch { }
}

export function spaceGuard(cfg: Config, hooks: DaemonHooks, log: (m: string) => void): boolean {
  if (!hooks.culler?.start) recoverTrapCaches(cfg, worktreesDir(), hooks.freeBytes ?? statfsFreeBytes, log);
  const need = (cfg.limits.minFreeGB ?? 0) * GB;
  const cacheThreshold = (cfg.limits.cacheMinFreeGB ?? 0) * GB;
  if (!(need > 0)) {
    if (cacheThreshold > 0 && hooks.culler?.start) {
      try { if ((hooks.freeBytes ?? statfsFreeBytes)(worktreesDir()) < cacheThreshold) hooks.culler.start(log); }
      catch { }
    }
    liftHold(log, 'free-space hold cleared: [limits].minFreeGB is off');
    return true;
  }
  const dir = worktreesDir();
  const read = hooks.freeBytes ?? statfsFreeBytes;
  const now = hooks.now?.() ?? Date.now();
  let free: number;
  try {
    free = read(dir);
  } catch (err) {
    log(`free-space check failed (${err instanceof Error ? err.message : String(err)}); claiming anyway`);
    return true;
  }
  if (free < Math.max(need, cacheThreshold) && hooks.culler?.start) {
    hooks.culler.start(log);
  } else if (free < need && hooks.culler) {
    try {
      const n = hooks.culler.pressure(() => (free = read(dir)) >= need, now, log);
      if (n > 0) free = read(dir);
      if (n > 0) log(`free-space cull: ${n} finished worktree(s) removed, ${formatGB(free)} free`);
    } catch (err) {
      log(`free-space cull error: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  if (free >= need) {
    liftHold(log, `free-space hold cleared: ${formatGB(free)} free, needs ${formatGB(need)} — claiming resumes`);
    return true;
  }
  const prior = readHold();
  const at = new Date(now).toISOString();
  const since = prior?.since ?? at;
  const lastNotice = Date.parse(prior?.lastNoticedAt ?? since);
  const announce = !prior || now - lastNotice >= DISK_HOLD_NOTICE_INTERVAL_MS;
  writeHold({ since, checkedAt: at, lastNoticedAt: announce ? at : prior?.lastNoticedAt ?? since, freeBytes: free, needBytes: need, dir });
  if (announce) {
    const minutes = Math.max(0, Math.floor((now - Date.parse(since)) / 60_000));
    const count = pendingIds('work').length + pendingIds('chore').length;
    const text = `${count} queued dispatch(es) held for ${minutes} min: ${formatGB(free)} free on ${dir}, needs ${formatGB(need)}. Free disk space to resume dispatches · old worktrees: \`lobstah cull\`.`;
    postNotice({ kind: 'disk-held', text, quiet: false });
    log(text);
  }
  return false;
}

function claimable(lane: Lane, skip?: (d: Descriptor) => boolean): boolean {
  return pendingIds(lane).some((id) => {
    const d = queuedDescriptor(id, lane);
    return d !== undefined && !skip?.(d);
  });
}

const daemonStartedAt = Date.now();
const tickTimes = new Map<string, { last: number; resumed?: number; ticksSinceResume: number }>();

export function tick(log: (m: string) => void = () => {}, hooks: DaemonHooks = {}): void {
  const cfg = loadConfig();
  ensureLayout();
  reconcileAssistance();
  reconcileConfiguredProfiles(cfg);
  const now = hooks.now?.() ?? Date.now();
  const ttl = cfg.soak.ttlSecs * 1000;
  const wedgeMs = cfg.limits.wedgeThresholdSecs * 1000;
  const home = lobstahHome();
  const timing = tickTimes.get(home);
  const tickDelayedPastLivenessLimit = timing && now - timing.last > Math.min(ttl, wedgeMs);
  const machineResumedAt = tickDelayedPastLivenessLimit ? now : timing?.resumed;
  const ticksSinceResume = tickDelayedPastLivenessLimit ? 0 : (timing?.ticksSinceResume ?? 0) + 1;
  tickTimes.set(home, { last: now, resumed: machineResumedAt, ticksSinceResume });
  const inWedgeGraceAfterResume = machineResumedAt !== undefined && now - machineResumedAt <= wedgeMs;
  writeHeartbeat(cfg);
  try { reconcileTrapQuestions(now, cfg.limits.questionWaitSecs ?? DEFAULT_QUESTION_WAIT_SECS); }
  catch (error) { log(`person questions: ${error instanceof Error ? error.message : String(error)}`); }
  try { hooks.prQuestions?.(now, log); }
  catch (error) { log(`PR questions: ${error instanceof Error ? error.message : String(error)}`); }
  try { hooks.usageLimits?.(now, log); }
  catch (error) { log(`usage limits: ${error instanceof Error ? error.message : String(error)}`); }
  try {
    hooks.prWatches?.(hooks.now?.() ?? Date.now(), log);
  } catch (err) {
    log(`pr watches: ${err instanceof Error ? err.message : String(err)}`);
  }
  try {
    hooks.todoFiring?.(hooks.now?.() ?? Date.now(), log);
  } catch (err) {
    log(`todo firing: ${err instanceof Error ? err.message : String(err)}`);
  }
  try { hooks.choreWorktrees?.retry(log); }
  catch (err) { log(`chore worktrees: ${err instanceof Error ? err.message : String(err)}`); }
  try {
    hooks.runCleanup?.(hooks.now?.() ?? Date.now(), log);
  } catch (err) {
    log(`run cleanup: ${err instanceof Error ? err.message : String(err)}`);
  }
  try {
    hooks.codexServerWatch?.(hooks.now?.() ?? Date.now(), log);
  } catch (err) {
    log(`codex server watch: ${err instanceof Error ? err.message : String(err)}`);
  }
  try {
    hooks.codexClaimWatch?.(hooks.now?.() ?? Date.now(), log);
  } catch (err) {
    log(`codex claim watch: ${err instanceof Error ? err.message : String(err)}`);
  }
  try {
    hooks.codexHookWatch?.(hooks.now?.() ?? Date.now(), log);
  } catch (err) {
    log(`codex hook watch: ${err instanceof Error ? err.message : String(err)}`);
  }
  try {
    hooks.turnWaits?.(hooks.now?.() ?? Date.now(), log);
  } catch (err) {
    log(`turn waits: ${err instanceof Error ? err.message : String(err)}`);
  }

  try { hooks.idleTraps?.(cfg, now, log); }
  catch (err) { log(`idle traps: ${err instanceof Error ? err.message : String(err)}`); }

  noticeStalledTraps(now, cfg, { machineResumedAt, ticksSinceResume });

  for (const action of sweepGhostTraps(ttl, now, cfg.soak.pausedTtlSecs * 1000, { deadOnly: machineResumedAt !== undefined && now - machineResumedAt <= ttl })) {
    const label = trapLabel({ trapId: action.trapId, name: trapNameForId(action.trapId) });
    log(
      action.defective
        ? `trap ${label} never parked — defective enlistment noticed to the helm`
        : `ghost trap ${label} swept` +
            (action.pauseExpired ? ' (pause expired)' : '') +
            (action.requeued ? ` — work ${action.requeued} back in the queue` : '') +
            (action.finalized ? ` — work ${action.finalized} finalized` : '') +
            (action.worktree ? ` — worktree ${action.worktree}` : ''),
    );
    const proc = action.codexProcess;
    if (proc && codexThreadHolders(proc.threadId).includes(proc.pid)) {
      void endHarnessProcess(proc).then((ending) => log(`ghost trap ${label}: its Codex process ${proc.pid} ${ending}`));
    }
  }
  try { hooks.trapPanes?.(now, log); }
  catch (error) { log(`trap panes: ${error instanceof Error ? error.message : String(error)}`); }
  void expireReservations(now).then(
    (failed) => { for (const r of failed) log(`trap ${trapLabel(r)} did not start — ${r.reason}`); },
    (error: unknown) => log(`trap start cleanup: ${error instanceof Error ? error.message : String(error)}`),
  );
  try { hooks.trapStarts?.(cfg, now, log); }
  catch (err) { log(`trap starts: ${err instanceof Error ? err.message : String(err)}`); }
  const signOffGraceMs = cfg.soak.signOffGraceSecs * 1000;
  for (const t of bounceExpiredSignOffs(signOffGraceMs)) log(`trap wt:${t} did not re-soak within the sign-off grace — its messages bounced to the helm`);
  noticeOrphanedBait(Date.now(), signOffGraceMs);
  noticeIdleTrapClaims(now, cfg.soak.claimIdleNoticeSecs * 1000);
  try {
    heavyDaemonPass(now);
  } catch (err) {
    log(`heavy line: ${err instanceof Error ? err.message : String(err)}`);
  }
  const trapSkip = daemonSkip(listTraps(), cfg.soak.deferSecs * 1000);
  const workSkip = (d: Descriptor) => trapSkip(d) || poolWaits(d, cfg);
  const trapFallbackDue = (d: Descriptor): boolean => {
    const deadline = Date.parse(d.systemRepair?.trapWaitUntil ?? '');
    return Number.isFinite(deadline) && now >= deadline;
  };
  const choreSkip = (d: Descriptor) => ((d.trapAny === true || d.for !== undefined) && !trapFallbackDue(d)) || poolWaits(d, cfg);
  const skipFor = (lane: Lane) => (lane === 'work' ? workSkip : choreSkip);
  for (const lane of ['chore', 'work'] as Lane[]) {
    for (const st of listActive(lane)) {
      reconcileOne(st, cfg, log, hooks.spawnRunner, inWedgeGraceAfterResume);
      if (lane === 'chore' && fs.existsSync(path.join(laneDirs(lane).done, st.id))) hooks.choreWorktrees?.finished(st.id, log);
    }
  }
  retentionPass(cfg, hooks, log);
  poolPass(cfg, hooks, log);
  const hasHeadlessSlot = (lane: Lane) =>
    slotUsage(lane).headless < (lane === 'work' ? cfg.limits.maxConcurrent : cfg.limits.choreConcurrent);
  const spaceToClaimHeadless = (['chore', 'work'] as Lane[]).some((lane) => hasHeadlessSlot(lane) && claimable(lane, skipFor(lane)))
    ? spaceGuard(cfg, hooks, log)
    : (recoverCachesUnderPressure(cfg, hooks, log),
      liftHold(log, 'free-space hold cleared: no headless slot has claimable work'), true);

  for (const lane of ['chore', 'work'] as Lane[]) {
    const ceiling = lane === 'work' ? cfg.limits.maxConcurrent : cfg.limits.choreConcurrent;
    const holdsHeadlessSlot = (st: ActiveState) => !isTrapCatch(st.id, lane) && !isFinished(st.id, lane) && !isParked(st.id, lane);
    let inFlight = listActive(lane).filter(holdsHeadlessSlot).length;
    if (inFlight < ceiling) inFlight += wakeParked(lane, ceiling - inFlight, log, hooks.spawnRunner, hooks.now?.() ?? Date.now());
    if (!spaceToClaimHeadless) continue;
    while (inFlight < ceiling) {
      const id = claimNext(lane, skipFor(lane));
      if (!id) break;
      if (lane === 'chore') {
        const file = path.join(laneDirs(lane).active, id, 'descriptor.json');
        const d = JSON.parse(fs.readFileSync(file, 'utf8')) as Descriptor;
        if ((d.for || d.trapAny) && d.systemRepair && trapFallbackDue(d)) {
          delete d.for;
          delete d.trapAny;
          delete d.systemRepair.trapWaitUntil;
          fs.writeFileSync(file, JSON.stringify(d, null, 2));
        }
      }
      log(`${id}: claimed (${lane})`);
      inFlight++;
      const st = listActive(lane).find((s) => s.id === id);
      if (st) reconcileOne(st, cfg, log, hooks.spawnRunner, inWedgeGraceAfterResume);
    }
  }

  try { hooks.codexTrapWatch?.(now, log); }
  catch (error) { log(`codex trap watch: ${error instanceof Error ? error.message : String(error)}`); }
  noticeDispatchProgress(now, cfg);
  for (const item of listReviews()) {
    const aged = reviewFleetCauses(item, cfg, now).filter(cause => cause.code === 'review-queue-aged' || cause.code === 'review-recovery-exhausted');
    if (aged.length) postNotice({ kind: 'review-fleet-held', refId: item.key, repo: item.pr.repoKey, url: item.pr.url,
      text: `${item.key}: ${reviewFleetCauseText(aged)}`, stateHash: JSON.stringify(aged.map(cause => [cause.code, cause.since])), dedupeKey: `review-fleet-${item.key}-${aged.map(cause => `${cause.code}-${cause.since}`).join('-')}` });
  }

  const notify = cfg.hooks.notify;
  if (notify) {
    const verbs = notify.verbs ?? DEFAULT_NOTIFY_VERBS;
    for (const lane of ['work', 'chore'] as Lane[]) {
      for (const id of notifiableIds(lane)) {
        for (const ev of pendingNotifications(id, lane, verbs, daemonStartedAt)) {
          execNotify(notify.command, ev, log);
          log(`${id}: notified ${ev.entry.verb}`);
        }
      }
    }
  }
}

function acquireDaemonLock(): void {
  const lockPath = path.join(lobstahHome(), 'daemon.lock');
  try {
    const prior = JSON.parse(fs.readFileSync(lockPath, 'utf8')) as { pid: number; processStartTime?: string };
    if (pidAlive(prior.pid, prior.processStartTime)) {
      throw new Error(
        `another daemon (pid ${prior.pid}) already supervises ${lobstahHome()} — ` +
          `run a second instance against its own LOBSTAH_HOME instead`,
      );
    }
  } catch (err) {
    if (err instanceof Error && err.message.includes('already supervises')) throw err;
  }
  fs.writeFileSync(
    lockPath,
    JSON.stringify({ pid: process.pid, processStartTime: processStartTime(process.pid), startedAt: new Date().toISOString() }, null, 2),
  );
  const release = () => {
    try {
      fs.unlinkSync(lockPath);
    } catch {
    }
  };
  process.on('exit', release);
  for (const sig of ['SIGINT', 'SIGTERM'] as const) {
    process.on(sig, () => {
      release();
      process.exit(0);
    });
  }
}

export function watchQueues(onChange: () => void): () => void {
  const watchers: fs.FSWatcher[] = [];
  for (const lane of ['work', 'chore'] as Lane[]) {
    try {
      watchers.push(fs.watch(laneDirs(lane).queue, onChange));
    } catch {
    }
  }
  return () => {
    for (const w of watchers) w.close();
  };
}

export async function daemon(intervalMs = 5000, log: (m: string) => void = console.log, hooks: DaemonHooks = {}): Promise<never> {
  ensureLayout();
  acquireDaemonLock();
  sweepWorktreeTrash();
  startTelemetrySchedule();
  await hooks.hostedStart?.();
  log(`lobstah daemon: watching ${laneDirs('work').queue} every ${intervalMs}ms`);
  let wake: (() => void) | undefined;
  let remoteRead: Promise<void> | undefined;
  watchQueues(() => wake?.());
  while (true) {
    try {
      await hooks.automaticUpgrade?.(Date.now(), log);
      tick(log, hooks);
    } catch (err) {
      log(`tick error: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (!remoteRead) remoteRead = Promise.resolve().then(async () => {
      await (hooks.hostedRefresh ?? (() => refreshHostedViews(loadConfig())))();
      await hooks.hostedPoll?.();
    }).catch((e) => log(`wharf poll: ${e instanceof Error ? e.message : String(e)}`)).finally(() => { remoteRead = undefined; });
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        wake = undefined;
        resolve();
      }, intervalMs);
      wake = () => {
        wake = undefined;
        clearTimeout(timer);
        setTimeout(resolve, QUEUE_WRITE_BURST_SETTLE_MS);
      };
    });
  }
}
