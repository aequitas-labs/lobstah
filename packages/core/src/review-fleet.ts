import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { parse } from 'smol-toml';
import { configPath, loadConfig } from './config.js';
import type { Config } from './config.js';
import { executorPath, laneDirs, lobstahHome } from './paths.js';
import { latestRound, reviewSettings } from './reviews.js';
import type { ReviewItem } from './reviews.js';
import { queuedAt, queuedDescriptor } from './queue.js';
import { readHold, formatGB } from './disk.js';
import { isParked, slotUsage } from './slots.js';
import { readStatusLog } from './status.js';
import { readSessionClaim } from './soak.js';
import type { RunnerInfo } from './types.js';

export type ReviewFleetCauseCode = 'wharf-owner-unverified' | 'wharf-owner-stale' | 'wharf-document-unavailable'
  | 'chore-capacity-disabled' | 'chore-capacity-full' | 'review-queue-aged' | 'trap-fallback-overdue'
  | 'disk-held' | 'review-preparation' | 'review-preparation-expired' | 'review-preparation-failed'
  | 'pick-unavailable' | 'daemon-unavailable' | 'pick-config-drift' | 'pick-review-disabled' | 'review-intake-stale'
  | 'review-parked' | 'review-session-claimed' | 'review-liveness-unknown' | 'review-recovery-exhausted';

export interface ReviewFleetCause {
  code: ReviewFleetCauseCode;
  detail: string;
  since?: string;
}

export interface PickReviewHealth {
  configFingerprint: string;
  enabled: boolean;
  identity?: string;
  lastIntakeAt?: string;
  startedAt: string;
}

interface ServiceHeartbeat {
  pid?: number;
  heartbeat?: string;
  pollSecs?: number;
  reviews?: PickReviewHealth;
}

function readJson<T>(file: string): T | undefined {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) as T; }
  catch { return undefined; }
}

export function reviewPickupFingerprint(): string {
  try {
    const raw = parse(fs.readFileSync(configPath(), 'utf8'));
    return createHash('sha256').update(JSON.stringify([raw.pickup, raw.reviews, raw.repos])).digest('hex');
  } catch { return 'unreadable'; }
}

export function recordReviewIntakeSuccess(now = Date.now()): void {
  const file = path.join(lobstahHome(), 'pick.json');
  const heartbeat = readJson<ServiceHeartbeat>(file);
  if (!heartbeat?.reviews || heartbeat.pid !== process.pid) return;
  heartbeat.reviews.lastIntakeAt = new Date(now).toISOString();
  fs.writeFileSync(file, JSON.stringify(heartbeat));
}

function serviceAvailable(beat: ServiceHeartbeat | undefined, now: number): boolean {
  if (!beat || !Number.isFinite(Date.parse(beat.heartbeat ?? '')) ||
    now - Date.parse(beat.heartbeat!) > Math.max(90_000, (beat.pollSecs ?? 30) * 3000)) return false;
  if (beat.pid === undefined) return true;
  if (!Number.isInteger(beat.pid) || beat.pid <= 0) return false;
  try { process.kill(beat.pid, 0); return true; }
  catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM'; }
}

export function reviewFleetServiceCauses(cfg: Config = loadConfig(), now = Date.now()): ReviewFleetCause[] {
  if (!cfg.reviews.enabled) return [];
  const causes: ReviewFleetCause[] = [];
  const pick = readJson<ServiceHeartbeat>(path.join(lobstahHome(), 'pick.json'));
  if (!serviceAvailable(pick, now)) causes.push({ code: 'pick-unavailable', detail: 'Review intake and publication are stopped. Run lobstah pick restart.' });
  else {
    if (!pick?.reviews || pick.reviews.configFingerprint !== reviewPickupFingerprint())
      causes.push({ code: 'pick-config-drift', detail: 'The poller has not loaded the current review configuration. Run lobstah pick restart.' });
    if (pick?.reviews && !pick.reviews.enabled)
      causes.push({ code: 'pick-review-disabled', detail: 'The running poller has review intake disabled. Run lobstah pick restart.' });
    if (pick?.reviews?.enabled && now - Date.parse(pick.reviews.lastIntakeAt ?? pick.reviews.startedAt) > Math.max(90_000, (pick.pollSecs ?? 30) * 3000))
      causes.push({ code: 'review-intake-stale', detail: 'Review intake has not completed successfully. Check the pick log and GitHub credentials.', since: pick.reviews.lastIntakeAt ?? pick.reviews.startedAt });
  }
  if (!serviceAvailable(readJson<ServiceHeartbeat>(executorPath()), now))
    causes.push({ code: 'daemon-unavailable', detail: 'The review runner service is stopped. Run lobstah daemon restart.' });
  return causes;
}

export function reviewFleetCauses(item: ReviewItem, cfg: Config = loadConfig(), now = Date.now()): ReviewFleetCause[] {
  const r = latestRound(item);
  if (!r || !['requested', 'drafting', 'failed'].includes(r.state) || item.mutedAt) return [];
  const causes = reviewFleetServiceCauses(cfg, now);
  const threshold = Math.max(1, cfg.helm.queuedNoticeSecs) * 1000;
  if (r.wharf && !r.wharf.mine) causes.push({
    code: now - Date.parse(r.requestedAt) >= threshold ? 'wharf-owner-stale' : 'wharf-owner-unverified',
    detail: r.reason ?? `Another boat owns document ${r.wharf.doc}. Owner liveness is unverified; ask the wharf operator to check the owner before reassigning this review.`, since: r.requestedAt,
  });
  if (r.reason?.startsWith('wharf-document-unavailable:')) causes.push({ code: 'wharf-document-unavailable', detail: r.reason });
  if (!r.dispatch) return causes;
  const queued = queuedDescriptor(r.dispatch, 'chore');
  if (queued) {
    const since = queuedAt(r.dispatch, 'chore') ?? r.dispatchedAt;
    const until = queued.systemRepair?.trapWaitUntil;
    if (queued.trapAny && until && now >= Date.parse(until)) causes.push({ code: 'trap-fallback-overdue', detail: 'The trap wait expired. The daemon will run this review when a chore slot is free.', since: until });
    const waitingForTrap = queued.trapAny && (!until || now < Date.parse(until));
    if (!waitingForTrap && cfg.limits.choreConcurrent === 0) causes.push({ code: 'chore-capacity-disabled', detail: 'Headless chores are disabled. Set limits.choreConcurrent above zero.', since });
    else if (!waitingForTrap && slotUsage('chore').headless >= cfg.limits.choreConcurrent)
      causes.push({ code: 'chore-capacity-full', detail: `Review queued behind running chores; all ${cfg.limits.choreConcurrent} chore slots are occupied. Check lobstah status.`, since });
    if (since && now - Date.parse(since) >= threshold) causes.push({ code: 'review-queue-aged', detail: waitingForTrap ? `The review is still queued for a trap${until ? ` until ${until}` : ''}. Check trap availability.` : 'The review is still queued and has not started executing. Check chore capacity and the daemon.', since });
    const hold = readHold();
    if (hold && !waitingForTrap) causes.push({ code: 'disk-held', detail: `Review queued for disk space: ${formatGB(hold.freeBytes)} free, ${formatGB(hold.needBytes)} required. Free space or run lobstah cull.`, since: hold.since });
    return causes;
  }
  const last = readStatusLog(r.dispatch, 'chore').at(-1);
  if (r.state === 'failed' || last?.verb === 'failed') {
    const detail = r.reason ?? last?.note ?? 'The review runner failed.';
    if (/preparation|setup|checkout|worktree/i.test(detail)) causes.push({ code: 'review-preparation-failed', detail, since: last?.at });
    if (last?.verb === 'failed' && /runner died repeatedly|wedged repeatedly/.test(last.note ?? ''))
      causes.push({ code: 'review-recovery-exhausted', detail: `${last.note} Automatic runner restarts ended. Check the failure and review retry status.`, since: last.at });
    else if (!r.retryAt && r.state === 'failed' && (r.attempts ?? 0) > reviewSettings(cfg.reviews, item.pr.repoKey).maxRetries)
      causes.push({ code: 'review-recovery-exhausted', detail: `${detail} Automatic retries are exhausted. Fix the cause, then request a new draft.`, since: last?.at });
    return causes;
  }
  if (isParked(r.dispatch, 'chore') || last?.verb === 'needs-decision' || last?.verb === 'blocked')
    causes.push({ code: 'review-parked', detail: `Review held on ${last?.waitingOn ?? last?.verb ?? 'a wait'}${last?.note ? `: ${last.note}` : ''}. Answer or resolve the wait; restarting preserves it.`, since: last?.at });
  const claim = readSessionClaim(r.dispatch, 'chore');
  if (claim) {
    if (now - Date.parse(last?.at ?? claim.at) >= threshold)
      causes.push({ code: 'review-session-claimed', detail: `Review belongs to ${claim.by}. Check that session; restarting the daemon preserves its claim.`, since: claim.at });
    return causes;
  }
  const runnerFile = path.join(laneDirs('chore').active, r.dispatch, 'runner.json');
  const runner = readJson<RunnerInfo>(runnerFile);
  if (runner?.preparationDeadline) causes.push({
    code: now >= Date.parse(runner.preparationDeadline) ? 'review-preparation-expired' : 'review-preparation',
    detail: `The runner is preparing the checkout and setup; deadline ${runner.preparationDeadline}. Check the runner log if preparation fails.`, since: runner.startedAt,
  });
  if ((!runner && fs.existsSync(runnerFile)) || (runner && (!Number.isFinite(Date.parse(runner.startedAt)) || !Number.isInteger(runner.pid) || runner.pid <= 0)))
    causes.push({ code: 'review-liveness-unknown', detail: 'The review runner has unknown liveness. Inspect its process and runner log before recovering it; restarting preserves this state.', since: last?.at });
  return causes;
}

export function reviewFleetCauseText(causes: ReviewFleetCause[]): string {
  return causes.map(cause => `${cause.code}: ${cause.detail}${cause.since ? ` Since ${cause.since}.` : ''}`).join('\n');
}
