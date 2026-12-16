import * as fs from 'node:fs';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import {
  uniqueTempPath, atomicRenameSync,
  activeMergeWhenGreen,
  hiddenMarker,
  branchOwnership,
  chainPr,
  enqueue,
  draftingReviewRound,
  laneDirs,
  lastEventAt,
  listWatches,
  loadConfig,
  lobstahHome,
  holdWatch,
  failingCheckNames,
  humanGatesFor,
  latestCheckOutcomes,
  matchesGate,
  markFollowUp,
  mergeEvidence,
  parsePrRef,
  prKeyLabel,
  postNotice,
  laneOf,
  PUSH_REJECTED,
  readEvidence,
  readPr,
  readPrs,
  readSessionClaim,
  readStatusLog,
  readTrap,
  trapLastSeen,
  readWatchEvents,
  recordHumanGates,
  reconcile,
  releaseHeldWatches,
  repairBrief,
  withBriefHooks,
  repairKind,
  reviewWaitState,
  repairLimit,
  repairableChecks,
  storedDescriptor,
  queuedDescriptor,
  unrepairedChecks,
  withPrLock,
  writePr,
} from '@lobstah/core';
import type { Descriptor, GhPrView, Lane, Outcome, PrCommit, PrRecord, PrRepair, RepairStreak, StackedPr, Watch } from '@lobstah/core';
import { readWorkerHolds, repairHold } from './repair-holds.js';
import { prsAbove, prsBelow } from './glass-prs.js';
import type { RepairHold, WorkerHold } from './repair-holds.js';
import { githubViewer, mayAutoRepair, prAuthorship } from './pr-ownership.js';

export interface RepairerBeat {
  process: string;
  pid: number;
  at: string;
}
const beatFile = () => path.join(lobstahHome(), 'repairer.json');

export function stampRepairerBeat(now = Date.now(), processName = 'daemon'): void {
  fs.mkdirSync(lobstahHome(), { recursive: true });
  const tmp = uniqueTempPath(beatFile());
  fs.writeFileSync(tmp, JSON.stringify({ process: processName, pid: process.pid, at: new Date(now).toISOString() } satisfies RepairerBeat));
  atomicRenameSync(tmp, beatFile());
}

export function readRepairerBeat(): RepairerBeat | undefined {
  try {
    const beat = JSON.parse(fs.readFileSync(beatFile(), 'utf8')) as RepairerBeat;
    return typeof beat.process === 'string' && typeof beat.at === 'string' ? beat : undefined;
  } catch {
    return undefined;
  }
}

export function liveRepairer(now = Date.now()): RepairerBeat | undefined {
  const beat = readRepairerBeat();
  return beat && now - Date.parse(beat.at) < 90_000 ? beat : undefined;
}

function bucketOf(id: string): { lane: Lane; bucket: 'queue' | 'active' | 'done' } | undefined {
  for (const lane of ['work', 'chore'] as Lane[]) {
    const dirs = laneDirs(lane);
    if (fs.existsSync(path.join(dirs.queue, `${id}.json`))) return { lane, bucket: 'queue' };
    if (fs.existsSync(path.join(dirs.active, id))) return { lane, bucket: 'active' };
    if (fs.existsSync(path.join(dirs.done, id))) return { lane, bucket: 'done' };
  }
  return undefined;
}

function isTerminal(id: string): boolean {
  const bucket = bucketOf(id);
  if (!bucket) return true;
  return ['done', 'failed'].includes(reconcile({ log: readStatusLog(id, bucket.lane), lastEventAt: lastEventAt(id, bucket.lane) }));
}

function chainState(owner: string): { latest: string; busy: boolean } {
  const dirs = laneDirs('work');
  const found: Array<{ descriptor: Descriptor; bucket: 'queue' | 'active' | 'done' }> = [];
  for (const bucket of ['queue', 'active', 'done'] as const) {
    let names: string[];
    try {
      names = fs.readdirSync(dirs[bucket]);
    } catch {
      continue;
    }
    for (const name of names) {
      if (bucket === 'queue' && !name.endsWith('.json')) continue;
      const id = bucket === 'queue' ? name.slice(0, -5) : name;
      const descriptor = storedDescriptor(id, 'work');
      if (descriptor) found.push({ descriptor, bucket });
    }
  }
  const chain = new Set([owner]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const row of found)
      if (row.descriptor.followUp && chain.has(row.descriptor.followUp) && !chain.has(row.descriptor.id)) {
        chain.add(row.descriptor.id);
        changed = true;
      }
  }
  const members = found.filter((row) => chain.has(row.descriptor.id));
  const byId = new Map(members.map((row) => [row.descriptor.id, row.descriptor]));
  const depth = (row: (typeof members)[number]): number => {
    let n = 0,
      at = row.descriptor.followUp;
    const seen = new Set<string>();
    while (at && byId.has(at) && !seen.has(at)) {
      seen.add(at);
      n++;
      at = byId.get(at)?.followUp;
    }
    return n;
  };
  const latest =
    members.sort((a, b) => depth(b) - depth(a) || (b.descriptor.queuedAt ?? '').localeCompare(a.descriptor.queuedAt ?? ''))[0]?.descriptor
      .id ?? owner;
  const busy = members.some((row) => row.bucket !== 'done' && !isTerminal(row.descriptor.id));
  return { latest, busy };
}

export function ghPrCommits(pr: PrRecord): string | undefined {
  const ref = parsePrRef(pr.key);
  if (!ref) return undefined;
  const result = spawnSync('gh', ['api', `repos/${ref.owner}/${ref.repo}/pulls/${ref.number}/commits?per_page=100`], {
    encoding: 'utf8',
    timeout: 60_000,
  });
  return result.error || result.status !== 0 ? undefined : result.stdout;
}

function repairOwnership(
  pr: PrRecord,
  w: Watch,
  latest: string,
  readCommits: (pr: PrRecord) => string | undefined,
): { safe: boolean; reason?: string } {
  const ids = new Set([...pr.dispatches, w.owner.slice('dispatch:'.length), latest, ...(w.lastFollowUpId ? [w.lastFollowUpId] : [])]);
  const knownShas = new Set<string>();
  for (const id of ids) {
    const bucket = bucketOf(id);
    if (bucket) for (const sha of readEvidence(id, bucket.lane).commits ?? []) knownShas.add(sha);
  }
  if ([...knownShas].some((sha) => pr.headSha.startsWith(sha.split(' ')[0]!))) return { safe: true };
  const ref = /^pr:([^/]+)\/([^#]+)#(\d+)$/.exec(pr.key);
  if (!ref) return { safe: false, reason: 'commit ownership unknown: invalid PR key' };
  const listed = readCommits(pr);
  if (listed === undefined) return { safe: false, reason: 'commit ownership unknown: GitHub commits could not be read' };
  try {
    const commits = JSON.parse(listed) as PrCommit[];
    if (!Array.isArray(commits) || commits.length >= 100 || commits.at(-1)?.sha !== pr.headSha) {
      return { safe: false, reason: 'commit ownership unknown: incomplete PR commit list' };
    }
    return branchOwnership(commits, knownShas);
  } catch {
    return { safe: false, reason: 'commit ownership unknown: invalid GitHub commit list' };
  }
}

export interface LatestChecks {
  headSha: string;
  checks: Array<{ name: string; outcome: Outcome }>;
}

export function ghLatestChecks(pr: PrRecord): LatestChecks | undefined {
  const ref = parsePrRef(pr.key);
  if (!ref) return undefined;
  const res = spawnSync(
    'gh',
    ['pr', 'view', String(ref.number), '--repo', `${ref.owner}/${ref.repo}`, '--json', 'headRefOid,statusCheckRollup'],
    { encoding: 'utf8', timeout: 60_000 },
  );
  if (res.error || res.status !== 0) return undefined;
  try {
    const view = JSON.parse(res.stdout) as Pick<GhPrView, 'headRefOid' | 'statusCheckRollup'>;
    return typeof view.headRefOid === 'string' ? { headSha: view.headRefOid, checks: latestCheckOutcomes(view.statusCheckRollup) } : undefined;
  } catch {
    return undefined;
  }
}

export function checksStillFailing(
  pr: PrRecord,
  latest: LatestChecks | undefined,
  names: readonly string[] = (pr.failingChecks ?? []).map((c) => c.name),
): string | undefined {
  if (!latest) return 'the latest check runs could not be read';
  if (latest.headSha !== pr.headSha) return `the head moved to ${latest.headSha.slice(0, 7)}; waiting for the next observation`;
  let failing = 0;
  for (const name of names) {
    const runs = latest.checks.filter((c) => c.name === name);
    if (runs.some((c) => c.outcome === 'failed')) {
      failing++;
      continue;
    }
    if (runs.some((c) => c.outcome === 'pending')) return `the latest run of ${name} is in progress`;
    if (runs.length > 0 && runs.every((c) => c.outcome === 'passed')) return `the latest run of ${name} passed`;
  }
  return failing > 0 || names.length === 0 ? undefined : 'no failing check on the latest runs';
}

export function alertRepairStopped(pr: PrRecord, run = spawnSync): boolean {
  const ref = parsePrRef(pr.key);
  if (!ref) return false;
  const read = run('gh', ['pr', 'view', String(ref.number), '--repo', pr.repo, '--json', 'author,reviewRequests'], { encoding: 'utf8', timeout: 30_000 });
  let logins: string[] = [];
  try {
    const view = JSON.parse(String(read.stdout)) as { author?: { login?: string }; reviewRequests?: Array<{ login?: string }> };
    logins = (view.reviewRequests ?? []).flatMap((r) => r.login ? [r.login] : []);
    if (!logins.length && view.author?.login) logins.push(view.author.login);
  } catch { }
  if (!logins.length && pr.author) logins.push(pr.author);
  if (!logins.length) return false;
  const streak = pr.repairStreak?.stoppedHead !== undefined;
  const why = streak ? `after ${pr.repairStreak!.count} rounds without merge progress` : `at the per-commit limit (${pr.repair?.attempts ?? 0} of ${pr.repair?.maxAttempts ?? 2})`;
  const next = streak ? `Run \`lobstah watch release ${pr.key}\` to resume, or address the PR by hand.` : 'Address the PR by hand. Automatic repairs resume after a new commit or reviewer input.';
  const body = `${[...new Set(logins)].map((login) => `@${login}`).join(' ')}: Automatic repairs stopped ${why}.\n\n${next}\n\n${hiddenMarker()}`;
  const result = run('gh', ['api', `repos/${pr.repo}/issues/${ref.number}/comments`, '--method', 'POST', '--input', '-'], {
    encoding: 'utf8', timeout: 30_000, input: JSON.stringify({ body }),
  });
  return !result.error && result.status === 0;
}

export interface RepairOptions {
  now?: number;
  alertStopped?: (pr: PrRecord) => boolean;
  readChecks?: (pr: PrRecord) => LatestChecks | undefined;
  readCommits?: (pr: PrRecord) => string | undefined;
  workerHolds?: () => WorkerHold[];
  viewer?: () => string | undefined;
}

function watchHold(w: Watch): RepairHold {
  const heldBy = w.heldBy ?? (w.heldFor ? `dispatch:${w.heldFor.slice(0, 8)}` : 'hold');
  const reason = w.heldReason ?? `held since ${w.heldAt}`;
  return { heldBy, reason: `${reason}; \`lobstah watch release ${w.key}\` frees it` };
}

export function holdCancelledRepair(id: string, now = new Date()): string[] {
  const held: string[] = [];
  for (const pr of readPrs()) {
    if (pr.repair?.dispatchId !== id) continue;
    if (holdWatch(pr.key, now, { reason: `the helm cancelled repair ${id.slice(0, 8)}`, by: 'helm' })) held.push(pr.key);
  }
  return held;
}

function progressStreak(pr: PrRecord): RepairStreak {
  const s = pr.repairStreak ?? { count: 0 };
  if (s.stoppedHead !== undefined) return s.stoppedHead === pr.headSha ? s : { count: 0 };
  const id = s.lastRepairId;
  if (!id) return { count: s.count };
  const lane = laneOf(id) ?? 'chore';
  if (readStatusLog(id, lane).at(-1)?.verb !== 'done') return { count: s.count };
  const own = (readEvidence(id, lane).commits ?? []).some((c) => pr.headSha.startsWith(c.split(' ')[0]!));
  if (!own && s.startHead !== undefined && s.startHead !== pr.headSha) return { count: 0 };
  return { count: s.count + 1 };
}

function completedRepair(pr: PrRecord, now: number): PrRecord {
  const id = pr.repairCooldown?.dispatchId ?? pr.repairStreak?.lastRepairId ?? pr.repair?.dispatchId;
  if (!id || pr.repairCooldown?.endedAt || !isTerminal(id)) return pr;
  const last = readStatusLog(id, laneOf(id) ?? 'chore').at(-1);
  const at = last && ['done', 'failed'].includes(last.verb) ? Date.parse(last.at) : NaN;
  const after = { ...pr, repairCooldown: { ...pr.repairCooldown, dispatchId: id, endedAt: new Date(Number.isFinite(at) ? at : now).toISOString() } };
  writePr(after);
  return after;
}

function stackedAbove(pr: PrRecord, records: readonly PrRecord[], workers: readonly WorkerHold[]): StackedPr[] {
  const out: StackedPr[] = [];
  for (const p of prsAbove(records, pr.key)) {
    if (!p.headRefName || !p.baseRefName) break;
    const rec = records.find((r) => r.key === p.key);
    if (rec && repairHold({ ...rec }, [], workers)) break;
    out.push({ url: p.url, number: p.number, headRefName: p.headRefName, baseRefName: p.baseRefName });
  }
  return out;
}

function trapAddressOf(id: string): string | undefined {
  const claim = readSessionClaim(id, 'work');
  const deliveredTo = readEvidence(id, 'work').deliveredTo;
  return claim?.by.startsWith('wt:') ? claim.by : deliveredTo?.startsWith('wt:') ? deliveredTo : undefined;
}

const DEFAULT_REPAIRS_PER_CYCLE = 3;
const DEFAULT_REPAIR_SETTLE_SECS = 600;
const DEFAULT_REPAIR_TRAP_WAIT_SECS = 600;
const DEFAULT_MAX_REPAIRS_WITHOUT_PROGRESS = 2;

export function deliverPrRepairs(log: (message: string) => void, cap = DEFAULT_REPAIRS_PER_CYCLE, opts: RepairOptions = {}): number {
  const config = loadConfig();
  const cfg = config.watch;
  const now = opts.now ?? Date.now();
  const limit = repairLimit(cfg.maxRepairsPerPr);
  const normalSettleSecs = Math.max(0, Number.isFinite(cfg.repairSettleSecs) ? cfg.repairSettleSecs : DEFAULT_REPAIR_SETTLE_SECS);
  const budget = Number.isFinite(cap) && cap >= 0 ? Math.floor(cap) : DEFAULT_REPAIRS_PER_CYCLE;
  let workers: WorkerHold[] | undefined;
  let records: PrRecord[] | undefined;
  let login: string | undefined | null = null;
  const viewer = (): string | undefined => (login === null ? (login = (opts.viewer ?? (() => githubViewer(now)))()) : login);
  let started = 0;
  for (let w of listWatches()) {
    if (started >= budget) break;
    if (!w.key.startsWith('pr:') || !w.owner.startsWith('dispatch:') || w.done) continue;
    if (w.heldAt && w.heldFor && isTerminal(w.heldFor)) {
      releaseHeldWatches(w.key);
      log(`repair ${w.key}: hold ended with dispatch ${w.heldFor.slice(0, 8)}`);
      w = { ...w, heldAt: undefined, heldReason: undefined, heldFor: undefined, heldBy: undefined };
    }
    const watch = w;
    withPrLock(watch.key, () => {
      let pr = readPr(watch.key);
      if (!pr || pr.state !== 'OPEN' || pr.dispatches.length === 0 || (pr.observations ?? 0) <= 1) return;
      if (!mayAutoRepair(prAuthorship(pr, viewer))) return;
      pr = completedRepair(pr, now);
      const owner = watch.owner.slice('dispatch:'.length);
      const origin = storedDescriptor(owner, 'work')?.followUp;
      const ancestorPr = origin && chainPr(origin, 'work');
      const strayPrOfAnotherChain = ancestorPr && ancestorPr.url !== pr.url;
      if (strayPrOfAnotherChain) return;
      const previous = pr.repair && (pr.repair.headSha === pr.headSha || pr.repair.fromHeadSha === pr.headSha) ? pr.repair : undefined;
      const gates = humanGatesFor(pr, storedDescriptor(owner, 'work')?.repo, [
        ...pr.dispatches,
        owner,
        ...(watch.lastFollowUpId ? [watch.lastFollowUpId] : []),
        ...(pr.repair?.dispatchId ? [pr.repair.dispatchId] : []),
      ]);
      const kind = repairKind(pr, gates);
      const mergeWhenGreenRepair = activeMergeWhenGreen(pr) && (kind === 'conflict' || kind === 'review');
      if (!cfg.autoRepair && !(mergeWhenGreenRepair && kind === 'review')) return;
      const settleSecs = mergeWhenGreenRepair ? config.repairs.mergeWhenGreenSettleSecs : normalSettleSecs;
      const settleMs = settleSecs * 1000;
      const repairable = kind === 'checks' ? repairableChecks(pr, gates) : [];
      const attempts = previous?.attempts ?? 0;
      const gated = !kind && cfg.checks ? failingCheckNames(pr).filter((name) => matchesGate(name, gates)) : [];
      if (gated.length > 0) {
        if (previous?.status === 'repairing' && previous.dispatchId && !isTerminal(previous.dispatchId)) return;
        const reason = `human gate: ${gated.join(', ')} passes only when a person approves`;
        if (previous?.status === 'waiting' && previous.heldBy === 'human-gate' && previous.reason === reason) return;
        const { until: _until, ...rest } = previous ?? { headSha: pr.headSha, kind: 'checks' as const, attempts };
        writePr({ ...pr, repair: { ...rest, headSha: pr.headSha, kind: 'checks', attempts, maxAttempts: limit, status: 'waiting', heldBy: 'human-gate', reason } });
        return;
      }
      const reviewWait = !kind && reviewWaitState(pr);
      if (reviewWait) {
        if (previous?.status === 'repairing' && previous.dispatchId && !isTerminal(previous.dispatchId)) return;
        writePr({ ...pr, repair: { headSha: pr.headSha, kind: 'review', attempts, status: 'waiting', heldBy: 'reviewer',
          reason: `waiting on ${reviewWait.reviewers.join(', ')}` } });
        return;
      }
      if (!kind && previous?.status === 'gave-up') {
        const { repair: _passedSinceItStopped, ...rest } = pr;
        writePr(rest);
        log(`repair ${watch.key}: nothing left to repair at ${pr.headSha.slice(0, 7)}; its stopped repair is cleared`);
        return;
      }
      if (!kind || (kind === 'conflict' && !cfg.conflicts) || (kind === 'checks' && !cfg.checks) || (kind === 'review' && !cfg.reviews && !mergeWhenGreenRepair)) {
        if (previous?.status === 'waiting') writePr({ ...pr, repair: endWait(previous) });
        return;
      }
      if (previous?.status === 'repairing' && previous.dispatchId && !isTerminal(previous.dispatchId)) {
        const queued = queuedDescriptor(previous.dispatchId, 'chore');
        if (queued?.for && queued.systemRepair?.trapWaitUntil && now >= Date.parse(queued.systemRepair.trapWaitUntil)) {
          enqueue({ ...queued, for: undefined, systemRepair: {} }, 'chore');
          log(`repair ${watch.key}: trap wait expired; ${previous.dispatchId} re-queued headless in its origin chain`);
        }
        return;
      }
      const alert = (stopped: PrRecord): void => {
        if (stopped.repair?.alerted) return;
        if ((opts.alertStopped ?? alertRepairStopped)(stopped)) writePr({ ...stopped, repair: { ...stopped.repair!, alerted: true } });
        else log(`repair ${watch.key}: PR alert failed; will retry`);
      };
      const stop = (reason: string, streak?: RepairStreak): void => {
        const stopped: PrRecord = { ...pr, ...(streak ? { repairStreak: streak } : {}),
          repair: { headSha: pr.headSha, kind, attempts, maxAttempts: limit, status: 'gave-up', reason, stoppedAt: new Date(now).toISOString() } };
        writePr(stopped);
        postNotice({ kind: 'repair-stopped', text: `${prKeyLabel(pr.key, pr.title)}: repairs stopped — ${reason} (${pr.url})`,
          refId: owner, repo: storedDescriptor(owner, 'work')?.repo, dedupeKey: `repair-stopped-${pr.key}-${pr.headSha}-${stopped.repair!.stoppedAt}` });
        alert(stopped);
        log(`repair ${watch.key}: stopped — ${reason}`);
      };
      if (previous?.status === 'gave-up') { alert(pr); return; }
      if (previous?.status === 'blocked') return;
      if (previous?.observationsAtRepair !== undefined && (pr.observations ?? 0) <= previous.observationsAtRepair) return;
      const fresh = unrepairedChecks(repairable, previous?.checks);
      if (previous && repairable.length > 0 && fresh.length === 0) {
        const reason = `one repair round per check and commit: ${repairable.join(', ')} had a round at ${pr.headSha.slice(0, 7)}; waits for a new commit`;
        if (previous.status === 'waiting' && previous.heldBy === 'repaired' && previous.reason === reason) return;
        const { until: _until, ...rest } = previous;
        writePr({ ...pr, repair: { ...rest, kind, status: 'waiting', heldBy: 'repaired', reason } });
        return;
      }
      if (attempts >= limit) {
        stop(`repair limit reached (${attempts} of ${limit}); address the PR by hand`);
        return;
      }
      const wait = (hold: RepairHold, until?: string): void => {
        if (previous?.status === 'waiting' && previous.kind === kind && previous.heldBy === hold.heldBy &&
          previous.reason === hold.reason && previous.until === until) return;
        writePr({
          ...pr,
          repair: {
            ...(previous?.dispatchId ? { dispatchId: previous.dispatchId } : {}),
            ...(previous?.observationsAtRepair !== undefined ? { observationsAtRepair: previous.observationsAtRepair } : {}),
            ...(previous?.checks ? { checks: previous.checks } : {}),
            headSha: pr.headSha,
            kind,
            attempts,
            maxAttempts: limit,
            status: 'waiting',
            heldBy: hold.heldBy,
            reason: hold.reason,
            ...(until ? { until } : {}),
          },
        });
      };
      if (watch.heldAt) return wait(watchHold(watch));
      if ((kind === 'conflict' || kind === 'review') && draftingReviewRound(pr.url)) {
        return wait({ heldBy: 'review', reason: 'a review is drafting for this PR' });
      }
      const ownerTrap = trapAddressOf(chainState(owner).latest);
      const holders = (workers ??= (opts.workerHolds ?? readWorkerHolds)()).filter((w) =>
        !(w.dispatchId === undefined && w.trapId !== undefined && `wt:${w.trapId}` === ownerTrap));
      const direct = repairHold(pr, [], holders);
      if (direct) return wait(direct);
      for (const below of prsBelow((records ??= readPrs()), pr.key)) {
        const r = readPr(below.key)?.repair;
        if (r?.status === 'repairing' && r.dispatchId && !isTerminal(r.dispatchId)) {
          return wait({ heldBy: 'stack', reason: `a repair of #${below.number} below this PR also updates it (dispatch ${r.dispatchId.slice(0, 8)})` });
        }
      }
      const held = repairHold(pr, (records ??= readPrs()), holders);
      if (held) return wait(held);
      const changed = Math.max(
        Date.parse(pr.headSince ?? pr.observedAt) || now,
        Date.parse(pr.baseSince ?? pr.observedAt) || now,
        kind === 'checks' ? Date.parse(pr.failingSince ?? pr.observedAt) || now : 0,
        kind === 'review' ? Date.parse(pr.review?.lastChangesRequestedAt ?? '') || 0 : 0,
        kind === 'review' ? Date.parse(pr.review?.lastInlineCommentAt ?? '') || 0 : 0,
      );
      const approvedAt = kind === 'conflict' ? Date.parse(pr.review?.lastApprovalAt ?? '') || 0 : 0;
      if (now < changed + settleMs) {
        const until = new Date(changed + settleMs).toISOString();
        const reason = mergeWhenGreenRepair
          ? `merge-when-green settle ${settleSecs / 60}m: the head, base, or review feedback changed at ${new Date(changed).toISOString()}`
          : `settling: the head, base, or failing checks changed at ${new Date(changed).toISOString()}`;
        return wait({ heldBy: 'settle', reason }, until);
      }
      if (now < approvedAt + settleMs) {
        const until = new Date(approvedAt + settleMs).toISOString();
        const reason = `${mergeWhenGreenRepair ? `merge-when-green settle ${settleSecs / 60}m` : 'settling'}: the PR was approved at ${new Date(approvedAt).toISOString()}`;
        return wait({ heldBy: 'settle', reason }, until);
      }
      const chain = chainState(owner);
      if (chain.busy) return;
      if (kind === 'checks') {
        const why = checksStillFailing(pr, (opts.readChecks ?? ghLatestChecks)(pr), repairable.length > 0 ? fresh : undefined);
        if (why) return wait({ heldBy: 'checks', reason: why });
      }
      const ownership = repairOwnership(pr, watch, chain.latest, opts.readCommits ?? ghPrCommits);
      if (!ownership.safe) {
        writePr({
          ...pr,
          repair: { headSha: pr.headSha, kind, attempts, maxAttempts: limit, status: 'blocked', reason: ownership.reason },
        });
        return;
      }
      const target = storedDescriptor(chain.latest, 'work');
      if (!target) return;
      const address = trapAddressOf(chain.latest);
      const trap = address ? readTrap(address.slice(3)) : undefined;
      const liveTrap = trap && now - trapLastSeen(trap) <= config.soak.ttlSecs * 1000 ? trap : undefined;
      const waitSecs = Math.max(0, Number.isFinite(cfg.repairTrapWaitSecs) ? cfg.repairTrapWaitSecs : DEFAULT_REPAIR_TRAP_WAIT_SECS);
      const streak = progressStreak(pr);
      const maxNoProgress = Number.isFinite(cfg.maxRepairsWithoutProgress) ? Math.max(1, Math.floor(cfg.maxRepairsWithoutProgress)) : DEFAULT_MAX_REPAIRS_WITHOUT_PROGRESS;
      if (streak.count >= maxNoProgress) {
        const reason = `no merge progress after ${streak.count} repair(s) in a row ([watch].maxRepairsWithoutProgress = ${maxNoProgress}); ` +
          `run \`lobstah watch release ${watch.key}\` or address the PR by hand`;
        stop(reason, { count: streak.count, stoppedHead: pr.headSha });
        return;
      }
      const end = Date.parse(pr.repairCooldown?.endedAt ?? '');
      const cooldownUntil = end + cfg.repairCooldownSecs * 1000;
      if (!mergeWhenGreenRepair && cfg.repairCooldownSecs > 0 && !pr.repairCooldown?.released && now < cooldownUntil) {
        const until = new Date(cooldownUntil).toISOString();
        return wait({ heldBy: 'cooldown', reason: `cooldown until ${until}` }, until);
      }
      const id = randomUUID();
      writePr({
        ...pr,
        repairCooldown: { dispatchId: id },
        repairStreak: { count: streak.count, lastRepairId: id, startHead: pr.headSha },
        repair: {
          headSha: pr.headSha,
          kind,
          attempts: attempts + 1,
          maxAttempts: limit,
          status: 'repairing',
          dispatchId: id,
          ...(fresh.length > 0 || previous?.checks ? { checks: [...(previous?.checks ?? []), ...fresh] } : {}),
          observationsAtRepair: pr.observations,
          startedAt: new Date(now).toISOString(),
          by: 'daemon',
        },
      });
      try {
        const brief = withBriefHooks(
          repairBrief(pr, kind, {
            id,
            gates,
            trunk: target.repo ? config.repos[target.repo]?.trunk : undefined,
            above: stackedAbove(pr, (records ??= readPrs()), workers ?? []),
            ...(kind === 'checks' && fresh.length > 0 ? { checks: fresh } : {}),
          }),
          config,
          target.repo,
          kind,
        );
        enqueue({
          id,
          repo: target.repo,
          brief,
          followUp: chain.latest,
          pr: { url: pr.url, headRefName: pr.headRefName, headSha: pr.headSha },
          systemRepair: liveTrap && waitSecs > 0 ? { trapWaitUntil: new Date(now + waitSecs * 1000).toISOString() } : {},
          ...(liveTrap && waitSecs > 0 ? { for: address } : {}),
        }, 'chore');
        mergeEvidence(id, 'chore', { prUrl: pr.url, pr });
        markFollowUp(watch.key, id, readWatchEvents(watch.key).length);
        started++;
        log(`repair ${watch.key}: ${kind} chore -> ${id}${liveTrap ? ` (waiting for ${address} up to ${waitSecs}s)` : ' (headless in origin chain)'}`);
      } catch (err) {
        writePr({
          ...pr,
          repair: {
            headSha: pr.headSha,
            kind,
            attempts,
            maxAttempts: limit,
            status: 'blocked',
            reason: `repair enqueue failed: ${err instanceof Error ? err.message : String(err)}`,
          },
        });
      }
    });
  }
  return started;
}

export function recordReportedGates(id: string, lane: Lane, names: readonly string[], prUrl?: string): string[] {
  const clean = [...new Set(names.map((n) => n.trim()).filter(Boolean))];
  if (clean.length === 0) return [];
  const evidence = readEvidence(id, lane);
  mergeEvidence(id, lane, { humanGates: [...new Set([...(evidence.humanGates ?? []), ...clean])] });
  const url = prUrl ?? evidence.prUrl ?? evidence.pr?.url ?? chainPr(id, lane)?.url;
  const ref = url ? parsePrRef(url) : undefined;
  if (ref) recordHumanGates(ref.key, clean);
  return clean;
}

function endWait(previous: PrRepair): PrRepair | undefined {
  if (!previous.dispatchId) return undefined;
  const { heldBy: _heldBy, until: _until, reason: _reason, ...rest } = previous;
  return { ...rest, status: 'repairing' };
}

export function waitingRepairs(records: readonly PrRecord[] = readPrs()): PrRecord[] {
  return records.filter((pr) => pr.state === 'OPEN' && pr.repair?.status === 'waiting' && pr.repair.headSha === pr.headSha);
}

export interface RepairChore {
  id: string;
  pr: string;
  title?: string;
  lane: 'chore';
  state: 'queued' | 'active';
  worker: string;
  waitingForTrap: boolean;
  until?: string;
}

export function repairChores(records: readonly PrRecord[] = readPrs()): RepairChore[] {
  const rows: RepairChore[] = [];
  for (const pr of records) {
    const id = pr.repair?.dispatchId;
    if (!id || pr.repair?.status !== 'repairing') continue;
    const bucket = bucketOf(id);
    if (!bucket || bucket.lane !== 'chore' || bucket.bucket === 'done') continue;
    const descriptor = storedDescriptor(id, 'chore');
    if (!descriptor?.systemRepair) continue;
    const claim = readSessionClaim(id, 'chore');
    const waitingForTrap = bucket.bucket === 'queue' && !!descriptor.for;
    rows.push({
      id, pr: pr.url, ...(pr.title ? { title: pr.title } : {}), lane: 'chore', state: bucket.bucket === 'queue' ? 'queued' : 'active',
      worker: claim?.by ?? descriptor.for ?? 'headless', waitingForTrap,
      ...(waitingForTrap && descriptor.systemRepair.trapWaitUntil ? { until: descriptor.systemRepair.trapWaitUntil } : {}),
    });
  }
  return rows;
}

export function recordPushFailure(id: string, lane: Lane, note: string | undefined): string | undefined {
  if (!note || !note.trim().toLowerCase().startsWith(PUSH_REJECTED)) return undefined;
  const descriptor = storedDescriptor(id, lane);
  if (!descriptor) return undefined;
  const url = descriptor.pr?.url ?? (descriptor.followUp ? chainPr(descriptor.followUp, lane)?.url : undefined);
  const ref = url ? parsePrRef(url) : undefined;
  if (!ref) return undefined;
  const moved = /\b[0-9a-f]{40}\b/.exec(note)?.[0];
  const reason = `push failed (dispatch ${id.slice(0, 8)}): ${note.trim().slice(0, 300)}`;
  withPrLock(ref.key, () => {
    const pr = readPr(ref.key);
    if (!pr) return;
    const head = moved ?? pr.headSha;
    writePr({
      ...pr,
      repair: {
        headSha: head,
        ...(head !== pr.headSha ? { fromHeadSha: pr.headSha } : {}),
        kind: pr.repair?.kind ?? repairKind(pr) ?? 'conflict',
        attempts: pr.repair?.attempts ?? 1,
        ...(pr.repair?.maxAttempts !== undefined ? { maxAttempts: pr.repair.maxAttempts } : {}),
        status: 'blocked',
        reason,
        dispatchId: id,
      },
    });
  });
  postNotice({
    kind: 'push-failed',
    text: `${ref.url}: dispatch ${id.slice(0, 8)} could not push${moved ? `; moved head ${moved.slice(0, 12)}` : ''}. The PR is left as it was. State: \`lobstah status ${id}\`.`,
    refId: id,
    repo: descriptor.repo,
    dedupeKey: `push-failed-${id}`,
  });
  return ref.key;
}
