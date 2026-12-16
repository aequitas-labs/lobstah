import * as fs from 'node:fs';
import { parse } from 'smol-toml';
import {
  addWatch,
  answerPrLinkedCards,
  COMPILED_BINARY,
  configPath,
  derivePrEvents,
  derivePrStacks,
  evidencePath,
  ghPrTitle,
  ghPrView,
  ghPrViewDirect,
  dispatchPrUrls,
  githubBlockedUntil,
  lobstahHome,
  isFailingConclusion,
  laneDirs,
  listWatches,
  loadConfig,
  mergeEvidence,
  parsePrRef,
  prKeyLabel,
  pendingIds,
  queuedDescriptor,
  cancelQueued,
  postNotice,
  prEvidence,
  prFixBrief,
  readEvidence,
  readPr,
  readPrs,
  readPrWatchSnapshot,
  readStatusLog,
  readWatch,
  removeWatch,
  runWatchCheck,
  isPrPresetWatch,
  setPrTitle,
  storedDescriptor,
  upsertPr,
  watchDue,
  withPrLock,
  syncStackReadiness,
  preparePrWatchBatch,
} from '@lobstah/core';
import type { GhPrView, Lane, PrEvent, PrRecord, PrRef, Watch, PrBatchRun, WatchCheckExec } from '@lobstah/core';
import { githubRepoFromOrigin } from '@lobstah/pick';
import { repoOf } from './digest.js';
import { discoverPrStack, ghStackLink } from './pr-stack-watch.js';
import { githubViewer, mayAutoWatch, prAuthorship } from './pr-ownership.js';
import type { FetchStackLink } from './pr-stack-watch.js';

const shq = (s: string) => (process.platform === 'win32' ? `"${s.replaceAll('"', '""')}"` : `'${s.replace(/'/g, `'\\''`)}'`);

function selfCommand(): string {
  if (COMPILED_BINARY) return shq(process.execPath);
  const entry = process.argv[1] ? fs.realpathSync(process.argv[1]) : 'lobstah';
  return `${shq(process.execPath)} ${shq(entry)}`;
}

export function prCheckCommand(ref: PrRef, forId?: string): string {
  return `${selfCommand()} watch check-pr ${shq(ref.key)}${forId ? ` --for ${shq(forId)}` : ''} --cursor {cursor}`;
}

export function addPrWatch(ref: PrRef, opts: { forId?: string; everySecs?: number } = {}): Watch {
  return addWatch(ref.key, prCheckCommand(ref, opts.forId), {
    owner: opts.forId ? `dispatch:${opts.forId}` : 'man',
    everySecs: opts.everySecs,
    brief: opts.forId ? prFixBrief(ref) : undefined,
  });
}

export function autoRegisterPrWatch(id: string, prUrl: string): Watch | undefined {
  try {
    const ref = parsePrRef(prUrl);
    if (!ref || readWatch(ref.key)) return undefined;
    return addPrWatch(ref, { forId: id });
  } catch {
    return undefined;
  }
}

export function registerWharfPrWatch(prUrl: string): Watch | undefined {
  try {
    const ref = parsePrRef(prUrl);
    if (!ref || readWatch(ref.key)) return undefined;
    return addPrWatch(ref);
  } catch {
    return undefined;
  }
}

export function refreshMissingDispatchPrs(view: (reference: PrRef) => GhPrView = ghPrViewDirect): void {
  if (githubBlockedUntil()) return;
  for (const lane of ['work', 'chore'] as Lane[]) {
    let files: string[];
    try { files = fs.readdirSync(laneDirs(lane).state).filter((file) => file.endsWith('.evidence')); } catch { continue; }
    for (const file of files) {
      const dispatchId = file.slice(0, -'.evidence'.length);
      const evidence = readEvidence(dispatchId, lane);
      const urls = dispatchPrUrls(evidence);
      if (urls.length < 2) continue;
      for (const url of urls) {
        const reference = parsePrRef(url);
        if (!reference || ['OPEN', 'MERGED', 'CLOSED'].includes(readPr(reference.key)?.state ?? '')) continue;
        const attempt = `${lobstahHome()}:${reference.key}`;
        if (missingPrRefreshes.has(attempt)) continue;
        missingPrRefreshes.add(attempt);
        try {
          const observation = view(reference);
          if (!['OPEN', 'MERGED', 'CLOSED'].includes(observation.state)) continue;
          observePr(reference, observation, { dispatchId });
        } catch { }
      }
    }
  }
}

const missingPrRefreshes = new Set<string>();

export interface BackfillRow {
  key: string;
  action: 'register' | 'retire' | 'title';
  owner: string;
  error?: string;
}

export function backfillPrWatches(
  opts: { apply?: boolean; fetchTitle?: (ref: PrRef) => string; viewer?: () => string | undefined } = {},
): BackfillRow[] {
  const apply = opts.apply === true;
  const fetchTitle = opts.fetchTitle ?? ghPrTitle;
  let login: string | undefined | null = null;
  const viewer = (): string | undefined => (login === null ? (login = (opts.viewer ?? githubViewer)()) : login);
  const rows: BackfillRow[] = [];
  type Member = { id: string; followUp?: string; at: string };
  const members = new Map<string, Member>();
  const known = new Map<string, { terminal?: boolean; observedAt?: string; ids: Set<string> }>();
  const add = (url: string | undefined, id?: string, terminal?: boolean, observedAt?: string) => {
    const ref = url && parsePrRef(url);
    if (!ref) return;
    const row = known.get(ref.key) ?? { ids: new Set<string>() };
    if (id) row.ids.add(id);
    if (terminal !== undefined && (!row.observedAt || (observedAt ?? '') > row.observedAt)) {
      row.terminal = terminal;
      row.observedAt = observedAt;
    }
    known.set(ref.key, row);
  };
  const records = readPrs();
  const recordKeys = new Set(records.map((r) => r.key));
  for (const r of records) {
    add(r.url, undefined, r.state === 'MERGED' || r.state === 'CLOSED', r.observedAt);
    for (const id of r.dispatches) add(r.url, id);
  }
  for (const lane of ['work', 'chore'] as Lane[]) {
    const dirs = laneDirs(lane);
    for (const bucket of ['active', 'done'] as const) {
      let ids: string[];
      try {
        ids = fs.readdirSync(dirs[bucket]).filter((id) => !id.startsWith('.'));
      } catch {
        continue;
      }
      for (const id of ids) {
        const descriptor = storedDescriptor(id, lane);
        const at = readStatusLog(id, lane).at(-1)?.at ?? '';
        members.set(id, { id, followUp: descriptor?.followUp, at });
      }
    }
    let files: string[];
    try {
      files = fs.readdirSync(dirs.state).filter((f) => f.endsWith('.evidence'));
    } catch {
      continue;
    }
    for (const file of files) {
      const id = file.slice(0, -'.evidence'.length);
      const ev = readEvidence(id, lane);
      add(ev.prUrl, id);
      if (ev.pr) {
        const ref = parsePrRef(ev.pr.url);
        add(
          ev.pr.url,
          id,
          ref && !recordKeys.has(ref.key) ? ev.pr.state === 'MERGED' || ev.pr.state === 'CLOSED' : undefined,
          ev.pr.observedAt,
        );
      }
    }
  }
  for (const [key, row] of known) {
    if (row.terminal) {
      const existing = readWatch(key);
      if (existing) {
        rows.push({ key, action: 'retire', owner: existing.owner });
        if (apply) removeWatch(key);
      }
      continue;
    }
    if (readWatch(key)) continue;
    const ref = parsePrRef(key)!;
    const chain = new Set(row.ids);
    let changed = true;
    while (changed) {
      changed = false;
      for (const member of members.values()) {
        if (member.followUp && chain.has(member.followUp) && !chain.has(member.id)) {
          chain.add(member.id);
          changed = true;
        }
      }
    }
    const owner = [...chain]
      .map((id) => members.get(id))
      .filter((m): m is Member => m !== undefined)
      .sort((a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id))[0];
    const record = records.find((r) => r.key === key);
    if (!owner && record && !mayAutoWatch(prAuthorship(record, viewer))) continue;
    rows.push({ key, action: 'register', owner: owner ? `dispatch:${owner.id}` : 'man' });
    if (apply) addPrWatch(ref, owner ? { forId: owner.id } : {});
  }
  for (const r of records) {
    if (r.title) continue;
    const ref = parsePrRef(r.key);
    if (!ref) continue;
    const row: BackfillRow = { key: r.key, action: 'title', owner: readWatch(r.key)?.owner ?? '' };
    if (apply) {
      try {
        setPrTitle(r.key, fetchTitle(ref));
      } catch (err) {
        row.error = (err as Error).message;
      }
    }
    rows.push(row);
  }
  return rows;
}

export function syncPrWatches(at = Date.now(), opts: { run?: PrBatchRun } = {}): { refreshed: number } {
  const observedBefore = new Map(readPrs().map((record) => [record.key, record.observedAt]));
  const every = pollSecs();
  const now = new Date(at);
  preparePrWatchBatch(every, at, opts);
  observeWatchedPrSnapshot(now);
  for (const w of listWatches()) {
    if (!w.key.startsWith('pr:') || !watchDue(w, every, now.getTime())) continue;
    const { watch } = runWatchCheck(w, now, inProcessPrCheck);
    if (watch.done) removeWatch(w.key);
  }
  syncStackReadiness(loadConfig(), at);
  return { refreshed: readPrs().filter((record) => record.observedAt !== observedBefore.get(record.key)).length };
}

function observeWatchedPrSnapshot(now: Date): void {
  const observations: PrObservation[] = [];
  for (const watch of listWatches()) {
    if (!isPrPresetWatch(watch) || watch.done) continue;
    const ref = parsePrRef(watch.key)!;
    try {
      const view = readPrWatchSnapshot(ref);
      if (view) observations.push({ ref, view, dispatchId: checkForId(watch.check) });
    } catch { }
  }
  observePrSnapshot(observations, now);
}

function checkForId(check: string): string | undefined {
  const m = /\s--for\s+(?:'((?:[^']|'\\'')*)'|"((?:[^"]|"")*)")/.exec(check);
  return m ? (m[1] !== undefined ? m[1].replace(/'\\''/g, "'") : m[2]!.replace(/""/g, '"')) : undefined;
}

export const inProcessPrCheck: WatchCheckExec = (w) => {
  if (!isPrPresetWatch(w)) return undefined;
  const batch = process.env.LOBSTAH_PR_BATCH;
  process.env.LOBSTAH_PR_BATCH = '1';
  try {
    return { status: 0, stdout: runPrCheck(w.key, w.cursor, checkForId(w.check), { stacks: false }) };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { status: 1, stdout: `error: ${message}`, stderr: message };
  } finally {
    if (batch === undefined) delete process.env.LOBSTAH_PR_BATCH;
    else process.env.LOBSTAH_PR_BATCH = batch;
  }
};

export function runDueManWatches(log: (message: string) => void = (m) => console.error(m)): void {
  try {
    const every = pollSecs();
    syncPrWatches();
    for (const w of listWatches()) {
      if (w.owner === 'man' && !w.key.startsWith('pr:') && watchDue(w, every)) runWatchCheck(w);
    }
  } catch (err) {
    log(`lobstah: watch poll failed: ${err instanceof Error ? err.message : String(err)}; still waiting`);
  }
}

function laneOf(id: string): Lane | undefined {
  return (['work', 'chore'] as Lane[]).find((l) => fs.existsSync(evidencePath(id, l)) || readStatusLog(id, l).length > 0);
}

export const FIRST_SIGHT_NOTICE_MS = 24 * 60 * 60 * 1000;

interface PrObservation {
  ref: PrRef;
  view: GhPrView;
  dispatchId?: string;
}

function observePrSnapshot(observations: readonly PrObservation[], now: Date): void {
  withPrLock('pr:lobstah/watch-snapshot#0', () => applyPrSnapshot(observations, now));
}

function applyPrSnapshot(observations: readonly PrObservation[], now: Date): void {
  const previous = readPrs();
  const stacks = derivePrStacks(previous);
  const observed = new Map(observations.map((observation) => [observation.ref.key, observation]));
  const mergedStacks = stacks.filter((stack) => stack.members.every((member) =>
    observed.get(parsePrRef(member.url)!.key)?.view.state === 'MERGED'));
  const mergedKeys = new Set(mergedStacks.flatMap((stack) => stack.members.map((member) => parsePrRef(member.url)!.key)));
  for (const { ref, view, dispatchId } of observations) {
    observePr(ref, view, { dispatchId, now, terminalNotice: !mergedKeys.has(ref.key) });
  }
  for (const stack of mergedStacks) {
    const members = stack.members.map((member) => readPr(member.url)!);
    if (!members.every((member) => member.state === 'MERGED')) continue;
    postNotice({ kind: 'stack-merged',
      text: `stack merged: ${stack.title ?? stack.repo} (${members.map((member) => `#${member.number}`).join(' → ')}, ${members.length} PRs)`,
      refId: stack.id, repo: stack.repo, url: members.at(-1)!.url,
      dedupeKey: `stack-merged-${members.map((member) => `${member.key}-${member.mergedAt ?? ''}`).join(':')}` });
  }
}

export function observePr(ref: PrRef, view: GhPrView, opts: { dispatchId?: string; now?: Date; discovered?: boolean; terminalNotice?: boolean } = {}): PrRecord {
  const now = opts.now ?? new Date();
  const pr = prEvidence(ref, view, now.toISOString());
  pr.discoveryPending = opts.discovered ? true : undefined;
  const id = opts.dispatchId;
  const lane = id ? laneOf(id) : undefined;
  const ev = id && lane ? readEvidence(id, lane) : undefined;
  const other = ev?.prUrls?.some((u) => parsePrRef(u)?.key === ref.key) && parsePrRef(ev.prUrl ?? '')?.key !== ref.key;
  const current = view.fetchedAt ? readPr(ref.key) : undefined;
  if (current && Date.parse(current.observedAt) >= Date.parse(pr.observedAt)) {
    if (id && lane && !current.dispatches.includes(id)) {
      const { after } = upsertPr(current, id);
      if (!other) mergeEvidence(id, lane, { pr: after });
      return after;
    }
    return current;
  }
  const legacyBefore = ev?.pr && parsePrRef(ev.pr.url)?.key === ref.key ? ev.pr : undefined;
  const { before, after } = upsertPr(pr, lane ? id : undefined);
  if (id && lane && !other) mergeEvidence(id, lane, { pr });
  if (pr.state === 'OPEN' && pr.autoMerge) {
    answerPrLinkedCards(ref.key, { from: 'github', ...(pr.autoMerge.enabledBy ? { who: pr.autoMerge.enabledBy } : {}), at: pr.autoMerge.enabledAt ?? pr.observedAt });
  }
  const was = before?.state ?? legacyBefore?.state;
  const terminal = pr.state === 'MERGED' || pr.state === 'CLOSED';
  if (terminal) cancelQueuedRepairs(ref.key);
  const endedAt = Date.parse(view.mergedAt ?? view.closedAt ?? '');
  const recentEnd = Number.isFinite(endedAt) && now.getTime() - endedAt <= FIRST_SIGHT_NOTICE_MS;
  if (opts.terminalNotice !== false && terminal && (was === 'OPEN' || (was === undefined && recentEnd))) {
    const merged = pr.state === 'MERGED';
    const owner = after.dispatches.at(-1);
    const ownerLane = owner ? laneOf(owner) : undefined;
    postNotice({
      kind: merged ? 'pr-merged' : 'pr-closed',
      text: `${prKeyLabel(ref.key, view.title ?? after.title)} ${merged ? 'merged' : 'closed without merge'} — ${owner ? `dispatch ${owner.slice(0, 8)}` : 'no dispatch (watched by the helm)'} (${ref.url})`,
      refId: owner ?? ref.key,
      ...(owner && ownerLane ? { repo: repoOf(owner, ownerLane) } : {}),
      dedupeKey: `${merged ? 'pr-merged' : 'pr-closed'}-${ref.key}-${view.mergedAt ?? view.closedAt ?? ''}`,
    });
  }
  return after;
}

export function cancelQueuedRepairs(key: string): string[] {
  const cancelled: string[] = [];
  for (const id of pendingIds('chore')) {
    const d = queuedDescriptor(id, 'chore');
    if (!d?.systemRepair || !d.pr?.url || parsePrRef(d.pr.url)?.key !== key) continue;
    if (cancelQueued(id, 'chore')) cancelled.push(id);
  }
  return cancelled;
}

export function stampPrEvidence(id: string, ref: PrRef, view: GhPrView, now = new Date()): void {
  if (!laneOf(id)) return;
  observePr(ref, view, { dispatchId: id, now });
}

function rawConfig(): Record<string, unknown> {
  try {
    return parse(fs.readFileSync(configPath(), 'utf8')) as Record<string, unknown>;
  } catch {
    return {};
  }
}

export function pickupOwnsReviewFeedback(forgeRepo: string): boolean {
  const gh = ((rawConfig().pickup ?? {}) as Record<string, unknown>).github as Record<string, unknown> | undefined;
  if (!gh) return false;
  if (gh.repo || gh.key) return String(gh.repo ?? '') === forgeRepo;
  return Object.values(loadConfig().repos).some(
    (r) => r.pickup === true && r.origin !== undefined && githubRepoFromOrigin(r.origin) === forgeRepo,
  );
}

export function workEvents(
  ref: PrRef,
  events: PrEvent[],
  pickupOwnsReview = pickupOwnsReviewFeedback(`${ref.owner}/${ref.repo}`),
): PrEvent[] {
  return events.filter((e) => !e.notice && (e.kind !== 'review-decision' || !pickupOwnsReview));
}

export function manEvents(events: PrEvent[]): PrEvent[] {
  return events.filter(
    (e) =>
      (e.kind === 'check-completed' && isFailingConclusion(e.conclusion)) ||
      (e.kind === 'review-decision' && e.value === 'CHANGES_REQUESTED'),
  );
}

export function runPrCheck(refArg: string, cursor: string | undefined, forId: string | undefined, opts: { stacks?: boolean } = {}): string {
  const ref = parsePrRef(refArg);
  if (!ref) throw new Error(`not a PR reference: ${refArg} (want pr:<owner>/<repo>#<n> or a github.com PR URL)`);
  const view = ghPrView(ref);
  const out = derivePrEvents(ref, view, cursor);
  const recordedAt = readPr(ref.key)?.observedAt;
  if (view.fetchedAt && (!recordedAt || Date.parse(recordedAt) < Date.parse(view.fetchedAt))) {
    observeWatchedPrSnapshot(new Date());
  }
  observePr(ref, view, { dispatchId: forId });
  discoverPrStack(ref, { everySecs: readWatch(ref.key)?.everySecs });
  if (opts.stacks !== false) syncStackReadiness();
  const events = forId ? workEvents(ref, out.events) : manEvents(out.events);
  const error = view.checksError ? `${view.checksError} (reading check results; checks unknown, PR state recorded)` : undefined;
  return JSON.stringify({ cursor: out.cursor, events, ...(out.done ? { done: true } : {}), ...(error ? { error } : {}) });
}

export function removePrWatch(ref: PrRef, view: (ref: PrRef) => GhPrView = ghPrView): { removed: boolean; stale?: string } {
  const w = readWatch(ref.key);
  if (!w) return { removed: false };
  let stale: string | undefined;
  try {
    const owner = w.owner.startsWith('dispatch:') ? w.owner.slice('dispatch:'.length) : undefined;
    observePr(ref, view(ref), { dispatchId: owner });
  } catch (err) {
    stale = err instanceof Error ? err.message : String(err);
  }
  return { removed: removeWatch(ref.key), ...(stale ? { stale } : {}) };
}

export function pollSecs(): number {
  const n = Number(((rawConfig().pickup ?? {}) as Record<string, unknown>).pollSecs ?? 45);
  return Number.isFinite(n) && n > 0 ? n : 45;
}

export function observeDispatchPrWatches(
  defaultEverySecs = pollSecs(),
  now = Date.now(),
  view: (ref: PrRef) => GhPrView = ghPrView,
  stackLink: FetchStackLink = ghStackLink,
): void {
  const observations: PrObservation[] = [];
  for (const w of listWatches()) {
    if (!w.key.startsWith('pr:') || !w.owner.startsWith('dispatch:') || w.done) continue;
    const id = w.owner.slice('dispatch:'.length);
    const ref = parsePrRef(w.key);
    const lane = laneOf(id);
    if (!ref || !lane) continue;
    const own = readEvidence(id, lane).pr;
    const seen = readPr(ref.key) ?? (own && parsePrRef(own.url)?.key === ref.key ? own : undefined);
    if (seen && (seen.state === 'MERGED' || seen.state === 'CLOSED')) continue;
    if (seen && now - Date.parse(seen.observedAt) < (w.everySecs ?? defaultEverySecs) * 1000) continue;
    if (w.failures && !watchDue(w, defaultEverySecs, now)) continue;
    try {
      observations.push({ ref, view: view(ref), dispatchId: id });
    } catch {
    }
  }
  observePrSnapshot(observations, new Date(now));
  for (const { ref } of observations) {
    try {
      const record = readPr(ref.key)!;
      const w = readWatch(ref.key);
      if (record.state === 'OPEN') discoverPrStack(ref, { now, everySecs: w?.everySecs ?? defaultEverySecs, fetch: stackLink });
      if (record.state === 'MERGED' || record.state === 'CLOSED') removeWatch(ref.key);
    } catch {
    }
  }
  syncStackReadiness(loadConfig(), now);
}
