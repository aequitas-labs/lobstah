import * as fs from 'node:fs';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  appendWatchEvents,
  checkRoundKey,
  enqueue,
  humanGatesFor,
  isFailingConclusion,
  matchesGate,
  recordCheckRounds,
  holdWatch,
  laneDirs,
  loadConfig,
  withBriefHooks,
  lastEventAt,
  listWatches,
  markFollowUp,
  markWatchSeen,
  pendingWatchEvents,
  postNotice,
  readWatch,
  readWatchEvents,
  readStatusLog,
  readEvidence,
  readPr,
  reconcile,
  removeWatch,
  runWatchCheck,
  setWatchCursor,
  watchDue,
  watchFailureLogLine,
  preparePrWatchBatch,
} from '@lobstah/core';
import { readSessionClaim, readTrap } from '@lobstah/core';
import type { Descriptor, Lane, Watch, WatchEvent } from '@lobstah/core';
import type { ReportNotification } from './report.js';

const DEFAULT_BRIEF = `You are resuming earlier work. The watched source {key} produced new events:

{events}

Read them, act on what they ask, and report the outcome.`;

const TRAP_ADDRESS_PREFIX = 'wt:';
const DEFAULT_MAX_FORKS_PER_CYCLE = 3;

function laneOf(id: string): Lane | undefined {
  for (const lane of ['work', 'chore'] as Lane[]) {
    const d = laneDirs(lane);
    if (
      fs.existsSync(path.join(d.active, id)) ||
      fs.existsSync(path.join(d.queue, `${id}.json`)) ||
      fs.existsSync(path.join(d.done, id)) ||
      fs.existsSync(path.join(d.state, `${id}.status`))
    ) {
      return lane;
    }
  }
  return undefined;
}

function descriptorOf(id: string, lane: Lane): Descriptor | undefined {
  const d = laneDirs(lane);
  for (const bucket of ['active', 'done'] as const) {
    const f = path.join(d[bucket], id, 'descriptor.json');
    if (fs.existsSync(f)) return JSON.parse(fs.readFileSync(f, 'utf8')) as Descriptor;
  }
  const q = path.join(d.queue, `${id}.json`);
  if (fs.existsSync(q)) return JSON.parse(fs.readFileSync(q, 'utf8')) as Descriptor;
  return undefined;
}

function isTerminal(id: string): boolean {
  const lane = laneOf(id);
  if (!lane) return true;
  const state = reconcile({ log: readStatusLog(id, lane), lastEventAt: lastEventAt(id, lane) });
  return state === 'done' || state === 'failed';
}

function spawnContinuation(
  w: Watch,
  pending: WatchEvent[],
  log: (m: string) => void,
  fixedBrief?: string,
  targetOverride?: string,
): string | undefined {
  const owner = w.owner.slice('dispatch:'.length);
  const target = targetOverride ?? (w.lastFollowUpId && !laneOf(w.lastFollowUpId) ? owner : (w.lastFollowUpId ?? owner));
  const targetLane = laneOf(target);
  if (!targetLane) {
    log(`watch ${w.key}: owner dispatch ${target} is gone — dropping watch`);
    removeWatch(w.key);
    return undefined;
  }
  const descriptor = descriptorOf(target, targetLane);
  if (!descriptor) {
    log(`watch ${w.key}: no descriptor for ${target} — dropping watch`);
    removeWatch(w.key);
    return undefined;
  }
  const id = randomUUID();
  const filled = (fixedBrief ?? w.brief ?? DEFAULT_BRIEF)
    .replaceAll('{key}', w.key)
    .replaceAll('{summaries}', pending.map((e) => `- ${e.summary ?? `event ${String(e.seq)}`}`).join('\n'))
    .replaceAll('{events}', JSON.stringify(pending, null, 2));
  const brief = w.key.startsWith('pr:') ? withBriefHooks(filled, loadConfig(), descriptor.repo, 'ciFix') : filled;
  const claim = readSessionClaim(target, targetLane);
  const deliveredTo = readEvidence(target, targetLane).deliveredTo;
  const trapAddress = claim?.by.startsWith(TRAP_ADDRESS_PREFIX) ? claim.by : deliveredTo?.startsWith(TRAP_ADDRESS_PREFIX) ? deliveredTo : undefined;
  const claimant = trapAddress?.slice(TRAP_ADDRESS_PREFIX.length);
  const live = claimant !== undefined && readTrap(claimant) !== undefined;
  enqueue({ id, repo: descriptor.repo, brief, followUp: target, ...(live ? { for: trapAddress } : {}) }, 'work');
  markFollowUp(w.key, id, readWatchEvents(w.key).length);
  log(
    `watch ${w.key}: ${pending.length} event(s) → continuation ${id} ` +
      (live ? `(addressed to soaking ${claimant!.slice(0, 8)})` : `(forks ${target})`),
  );
  return id;
}

export function ciFixWork(w: Watch, events: WatchEvent[]): { work: WatchEvent[]; rounds: string[]; skipped: string[] } {
  if (!w.key.startsWith('pr:') || !w.owner.startsWith('dispatch:')) return { work: events, rounds: [], skipped: [] };
  const owner = w.owner.slice('dispatch:'.length);
  const ownerLane = laneOf(owner);
  const repo = ownerLane ? descriptorOf(owner, ownerLane)?.repo : undefined;
  const gates = humanGatesFor(readPr(w.key), repo, [owner, ...(w.lastFollowUpId ? [w.lastFollowUpId] : [])]);
  const done = new Set(w.checkRounds ?? []);
  const rounds: string[] = [];
  const skipped: string[] = [];
  const work = events.filter((e) => {
    if (e.kind !== 'check-completed' || !isFailingConclusion(e.conclusion as string | undefined) || typeof e.name !== 'string') return true;
    if (matchesGate(e.name, gates)) {
      skipped.push(`${e.name} (human gate)`);
      return false;
    }
    const round = checkRoundKey(String(e.headSha ?? ''), e.name);
    if (done.has(round)) {
      skipped.push(`${e.name} (had its round at ${String(e.headSha ?? '').slice(0, 7)})`);
      return false;
    }
    done.add(round);
    rounds.push(round);
    return true;
  });
  return { work, rounds, skipped };
}

function maxForksPerCycle(): number {
  try {
    const n = Number(loadConfig().watch.maxForksPerCycle);
    return Number.isFinite(n) && n >= 0 ? Math.floor(n) : DEFAULT_MAX_FORKS_PER_CYCLE;
  } catch {
    return DEFAULT_MAX_FORKS_PER_CYCLE;
  }
}

function notifyMan(watch: Watch, fresh: WatchEvent[], notify: (n: ReportNotification) => void): void {
  if (fresh.length === 0 || watch.owner !== 'man') return;
  notify({
    key: watch.key,
    uuid: 'watch',
    verb: 'watch',
    note: fresh[0]?.summary ?? `${fresh.length} new event(s)`,
  });
}

export function deliverDispatchOwned(log: (m: string) => void, cap = maxForksPerCycle()): void {
  let forks = 0;
  const autoRepair = loadConfig().watch.autoRepair;
  const held: string[] = [];
  for (const { watch, events } of pendingWatchEvents(false, 'dispatch')) {
    const daemonDeliversPrRepair = autoRepair && watch.key.startsWith('pr:') && readPr(watch.key);
    if (daemonDeliversPrRepair) {
      markWatchSeen(watch.key);
      continue;
    }
    if (watch.heldAt) continue;
    const continuationInFlight = watch.lastFollowUpId && !isTerminal(watch.lastFollowUpId);
    if (continuationInFlight) continue;
    const { work, rounds, skipped } = ciFixWork(watch, events);
    if (work.length === 0) {
      markWatchSeen(watch.key);
      log(`watch ${watch.key}: no continuation for ${skipped.join(', ')}`);
      continue;
    }
    if (forks >= cap) {
      holdWatch(watch.key, new Date(), { reason: 'fork cap reached ([watch].maxForksPerCycle)' });
      held.push(watch.key);
      continue;
    }
    if (spawnContinuation(watch, work, log)) {
      recordCheckRounds(watch.key, rounds);
      forks++;
    }
  }
  if (held.length > 0) {
    log(`watch: fork cap ${cap} reached — held ${held.join(', ')}`);
    postNotice({
      kind: 'watch-held',
      text: `watch cycle reached its fork cap (${cap}); held ${held.length}: ${held.join(', ')} — \`lobstah watch release <key>\` or \`--all\` to let them fork`,
      refId: held[0],
    });
  }
  for (const w of listWatches()) {
    const retiredWithNothingLeftToDeliver = w.done && w.owner !== 'man' && readWatchEvents(w.key).length <= w.seen;
    if (retiredWithNothingLeftToDeliver) removeWatch(w.key);
  }
}

export async function watchLoop(
  defaultEverySecs: number,
  log: (m: string) => void,
  notify: (n: ReportNotification) => void = () => {},
): Promise<void> {
  const autoRepair = loadConfig().watch.autoRepair;
  preparePrWatchBatch(defaultEverySecs);
  for (const w of listWatches()) {
    const daemonRepairsThisPr = autoRepair && w.key.startsWith('pr:') && w.owner.startsWith('dispatch:');
    if (daemonRepairsThisPr) continue;
    if (watchDue(w, defaultEverySecs)) {
      const { watch, fresh } = runWatchCheck(w);
      if (watch.lastError) log(watchFailureLogLine(watch));
      notifyMan(watch, fresh, notify);
    }
  }
  deliverDispatchOwned(log);
}

export function handleStreamLine(key: string, line: string, log: (m: string) => void, notify: (n: ReportNotification) => void): void {
  const watch = readWatch(key);
  if (!watch) return;
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(line) as Record<string, unknown>;
  } catch {
    log(`watch ${key}: unparseable stream line — ${line.slice(0, 120)}`);
    return;
  }
  if (parsed.seq === undefined) {
    if (parsed.cursor !== undefined) setWatchCursor(key, String(parsed.cursor));
    return;
  }
  const event: WatchEvent = {
    seq: parsed.seq as number | string,
    summary: parsed.summary !== undefined ? String(parsed.summary) : undefined,
    ...parsed,
    at: new Date().toISOString(),
  };
  const fresh = appendWatchEvents(key, event.seq !== undefined ? [event] : []);
  setWatchCursor(key, String(parsed.cursor ?? event.seq));
  notifyMan(watch, fresh, notify);
  if (fresh.length > 0) deliverDispatchOwned(log);
}
