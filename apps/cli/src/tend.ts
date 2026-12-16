import { prMergeStatus } from '@lobstah/core';
import { questionParkNote } from '@lobstah/core';
import { configuredTrapViews, orderedDispatchPrUrls, reviewAttention } from '@lobstah/core';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { reviewTools } from './review-tools.js';
import { visibleGoals } from './goals.js';
import { trapRows, repoTrapRows } from './trap-list.js';
import {
  workerLabel,
  questionViewedAt,
  activeIds,
  activeMergeWhenGreen,
  hasRepairableReview,
  questionHeld,
  waitingText,
  waitingView,
  activityLine,
  dispatchProgress,
  hasOpenCatch,
  dispatchQueueReason,
  activityView,
  readActivity,
  answeredAt,
  awaitingReply,
  ageLabel,
  displayState,
  displayGrounds,
  listDecisions,
  executorPath,
  laneDirs,
  lastEventAt,
  helmLabel,
  helmChat,
  listHelms,
  listNotices,
  listTraps,
  trapRepoLabel,
  trapNamer,
  nameTrapsIn,
  listWatches,
  watchErrorCell,
  loadConfig,
  prReviewUrl,
  parsePrRef,
  pendingIds,
  cutPrTitle,
  prBadge,
  prKeyLabel,
  prLabel,
  prNote,
  prNewestFirst,
  prStandingKinds,
  prStackSnapshotCurrent,
  queuedDescriptor,
  storedDescriptor,
  storageGrounds,
  groundsList,
  standingDecisions,
  awaitingAckDecisions,
  readDecisionAnswer,
  readEvidence,
  readPr,
  readPrs,
  readSessionClaim,
  readTrap,
  cardCoversQuestion,
  questionEntry,
  readStatusLog,
  queuedAt,
  readWatch,
  readWatchEvents,
  toonKV,
  toonTable,
  holdReason,
  readHold,
  slotUsage,
  parkedDispatches,
  isFinished,
  derivePrStacks,
  readStackEpochs,
  stackReadyEnabled,
  stackStateHash,
  identifyPrStacks,
  humanGatesFor,
  matchesGate,
  repoKey as forgeRepoKey,
  poolViews,
  poolWaits,
  formatHeavyView,
  heavyView,
  listThreads,
} from '@lobstah/core';
import type {
  AttentionKind,
  ActivityView,
  WaitingView,
  DiskHold,
  Config,
  Descriptor,
  LandedCatch,
  Lane,
  MergeView,
  PrEvidence,
  PrRecord,
  TendAttention,
  TendAttentionKind,
  PoolView,
  HeavyView,
  DecisionMeta,
} from '@lobstah/core';
import { readMergeView, readPickupMap } from '@lobstah/pick';
import { readCursor, reportedThroughMs } from './reported.js';
import { currentAck, prStateHash, statusStateHash } from './acks.js';
import { reportAttention } from './report-file.js';
import { decisionAttention, decisionDiscussionNext, hideFramedQuestions, threadReplyOffer } from './decisions.js';
import { worktreeView } from './worktree-view.js';
import { backendViews, hostedAttention, hostedDecisionFrames } from './hosted-view.js';
import { otherBoatsAttention } from './wharf-attention.js';
import { livenessView } from './liveness-view.js';
import { dispatchUsageLimit } from '@lobstah/core';
import { deriveGlassPrs } from './glass-prs.js';
import { refreshMissingDispatchPrs } from './pr-watch.js';
import { currentlyWaitedPrKeys, isAbandonedWaitRecord } from './pr-waits.js';
import { liveRepairer, repairChores, waitingRepairs } from './pr-repair.js';
import type { RepairChore } from './pr-repair.js';
import type { GlassStack } from './glass-prs.js';
import { decisionHash } from '@lobstah/glass-ui';
import { glassPort, glassUrl } from './glass-lifecycle.js';
import { todoOverdueLine, todoStaleLine, todoTable, todoViews, type TodoView } from './todo.js';

export const HEARTBEAT_STALE_MS = 90_000;
const CLAIM_STALE_MS = 120_000;
const DAY_MS = 24 * 3600_000;

export interface TendDispatch {
  id: string;
  lane: Lane;
  bucket: 'queued' | 'active' | 'done';
  state: string;
  sessionMode?: Descriptor['sessionMode'];
  outOfTimeWorkSaved?: boolean;
  note?: string;
  queueReason?: string;
  at?: string;
  answeredAt?: string;
  prUrl?: string;
  prUrls?: string[];
  prPositions?: import('@lobstah/core').Evidence['prPositions'];
  pr?: PrEvidence;
  worktree?: string;
  worktreeOf?: string;
  worktreeKept?: string;
  elapsed?: string;
  attempt?: number;
  branch?: string;
  lastCommit?: string;
  aheadTrunk?: string;
  draftPr?: string;
  updated?: string;
  activity?: ActivityView;
  waiting?: WaitingView;
  awaitingReply?: { sentAt: string; from: string; line: string };
}

export interface TendStory {
  key: string;
  dispatches: TendDispatch[];
  prUrl?: string;
  prs?: string[];
  prState?: string;
  gate?: string;
  watch?: string;
}

export interface TendWatch {
  key: string;
  owner: string;
  cursor: string;
  pendingEvents: number;
  heldAt?: string;
  heldReason?: string;
  lastSummary?: string;
  lastAt?: string;
  error?: string;
}

export interface TendRepairWaiting {
  key: string;
  url: string;
  title?: string;
  kind: string;
  heldBy: string;
  reason: string;
  until?: string;
}

export interface TendTrap {
  worker?: string;
  trap: string;
  name?: string;
  label: string;
  session: string;
  repo: string;
  worktree: string;
  claimed?: string;
  availability?: string;
  listening: string;
  state?: 'limited' | 'starting' | 'start-failed' | 'stowed' | 'ghosted';
}

export interface TendAwaiting {
  id: string;
  for: string;
  ageMins: number;
}

export interface TendNotice {
  kind: string;
  ageMins: number;
  text: string;
  url?: string;
}

export type { TendAttention, TendAttentionKind } from '@lobstah/core';

export interface ChainMember {
  id: string;
  bucket: TendDispatch['bucket'];
}

export function onTheHook(
  kind: TendAttentionKind,
  chain: ChainMember[],
  owners: { reviewRounds: ReadonlySet<string>; watchFollowUp?: string },
): string | undefined {
  if (kind !== 'pr:review' && kind !== 'pr:checks') return undefined;
  return chain.find((m) => m.bucket !== 'done' && (owners.reviewRounds.has(m.id) || m.id === owners.watchFollowUp))?.id;
}

export const prKinds = prStandingKinds;

const PR_KIND_NOTE: Record<string, (pr: PrEvidence) => string> = {
  'pr:draft': (pr) => prNote(pr, 'draft'),
  'pr:review': (pr) =>
    prNote(pr, `review: ${[
      pr.review?.unresolvedThreads ? `${pr.review.unresolvedThreads} unresolved` : '',
      pr.review?.changesRequested ? 'changes requested' : '',
    ]
      .filter(Boolean)
      .join(', ')}`),
  'pr:checks': (pr) => prNote(pr, `checks ${pr.checks.failed}/${pr.checks.total} failed`),
  'pr:conflict': (pr) => prNote(pr, `conflicts with ${pr.baseRefName ?? 'its base'}`),
  'pr:ready': (pr) => prNote(pr, 'ready to merge'),
};

const STACK_HEADLINE_TITLE_MAX = 40;

function mergeViewWithTitles(view: MergeView, records: readonly PrEvidence[]): MergeView {
  const titles = new Map(records.map((pr) => [pr.url, pr.title]));
  const titled = <T extends { url: string }>(p: T): T => {
    const title = titles.get(p.url);
    return title ? { ...p, title } : p;
  };
  return { ...view, open: view.open.map(titled), recent: view.recent.map(titled) };
}

export function humanPrAttention(
  pr: PrEvidence,
  kind: TendAttentionKind,
  cfg: Config,
  watchAvailable = true,
  now = Date.now(),
): { show: boolean; reason?: string } {
  if (kind !== 'pr:conflict' && kind !== 'pr:checks' && kind !== 'pr:review') return { show: true };
  const repairableReview = kind === 'pr:review' && hasRepairableReview(pr);
  const unresolvedQuestionForPerson = kind === 'pr:review' && !repairableReview;
  if (unresolvedQuestionForPerson) return { show: true };
  if (pr.repair?.status === 'gave-up' && pr.repair.headSha === pr.headSha) return { show: true, reason: pr.repair.reason };
  const mergeWhenGreenReview = kind === 'pr:review' && activeMergeWhenGreen(pr);
  const enabled = mergeWhenGreenReview || (cfg.watch.autoRepair && (kind !== 'pr:conflict' || cfg.watch.conflicts) &&
    (kind !== 'pr:checks' || cfg.watch.checks) && (kind !== 'pr:review' || cfg.watch.reviews));
  if (!enabled) return { show: true, reason: 'auto-repair is off' };
  const owned = 'dispatches' in pr && Array.isArray(pr.dispatches) && pr.dispatches.length > 0;
  if (!owned) return { show: true, reason: 'not owned by lobstah' };
  const matchingRepair =
    pr.repair?.headSha === pr.headSha &&
    pr.repair.kind === (kind === 'pr:review' ? 'review' : kind === 'pr:conflict' ? 'conflict' : 'checks');
  if (matchingRepair && (pr.repair!.status === 'blocked' || pr.repair!.status === 'gave-up'))
    return { show: true, reason: pr.repair!.reason };
  if (!watchAvailable) return { show: true, reason: 'no active PR watch' };
  if (!liveRepairer(now)) return { show: true, reason: 'no repairer is running' };
  const stillFailsAfterItsRound = matchingRepair && pr.repair!.status === 'waiting' && pr.repair!.heldBy === 'repaired';
  if (stillFailsAfterItsRound) return { show: true, reason: pr.repair!.reason };
  const shownInRepairsWaiting = matchingRepair && pr.repair!.status === 'waiting';
  if (shownInRepairsWaiting) return { show: false, reason: `repair waits: ${pr.repair!.reason ?? ''}` };
  if (!matchingRepair || pr.repair?.status !== 'repairing' || !pr.repair.dispatchId)
    return { show: true, reason: 'repair not yet claimed' };
  const queued = queuedDescriptor(pr.repair.dispatchId, 'work');
  const active = fs.existsSync(path.join(laneDirs('work').active, pr.repair.dispatchId));
  const last = readStatusLog(pr.repair.dispatchId, 'work').at(-1)?.verb;
  if ((!queued && !active) || last === 'done' || last === 'failed') return { show: true, reason: 'repair awaiting next observation' };
  if (queued?.for?.startsWith('wt:')) {
    const trap = readTrap(queued.for.slice(3));
    if (!trap || !!trap.claimed || !trap.firstParkedAt || now - Date.parse(trap.heartbeatAt) > cfg.soak.deferSecs * 1000) {
      return { show: true, reason: `trap ${trap ? trapRepoLabel(trap) : queued.for} not listening` };
    }
  }
  return { show: false };
}

function chainOf(root: string): ChainMember[] {
  const out: ChainMember[] = [];
  const seen = new Set<string>();
  const walk = (id: string, bucket: TendDispatch['bucket']) => {
    if (seen.has(id)) return;
    seen.add(id);
    out.push({ id, bucket });
    for (const f of followUps(id)) walk(f.id, f.bucket);
  };
  walk(root, bucketOf(root) ?? 'done');
  return out;
}

function groundsCursorFor(cfg: Config, repo: string | undefined): string {
  if (repo === undefined) return 'fleet';
  return Object.entries(cfg.grounds).find(([, g]) => g.repos.includes(repo))?.[0] ?? 'fleet';
}

function evidencePrs(): Array<{ id: string; lane: Lane; pr: PrEvidence }> {
  const newest = new Map<string, { id: string; lane: Lane; pr: PrEvidence }>();
  for (const lane of ['work', 'chore'] as Lane[]) {
    let files: string[];
    try {
      files = fs.readdirSync(laneDirs(lane).state).filter((f) => f.endsWith('.evidence'));
    } catch {
      continue;
    }
    for (const f of files) {
      const id = f.slice(0, -'.evidence'.length);
      const evidence = readEvidence(id, lane);
      const pr = evidence.pr;
      if (!pr) continue;
      if ((evidence.prUrls?.length ?? 0) > 1 && !readPr(parsePrRef(pr.url)?.key ?? pr.url)?.state) continue;
      const prev = newest.get(pr.url);
      if (!prev || prev.pr.observedAt < pr.observedAt) newest.set(pr.url, { id, lane, pr });
    }
  }
  return [...newest.values()];
}

const dispatchLane = (id: string): Lane | undefined =>
  (['work', 'chore'] as Lane[]).find((l) => fs.existsSync(path.join(laneDirs(l).state, `${id}.status`)));

interface ObservedPr {
  id: string;
  lane: Lane;
  pr: PrEvidence;
  dispatch: boolean;
  record?: PrRecord;
}

function observedPrs(records = readPrs(), legacy = evidencePrs()): ObservedPr[] {
  const out: ObservedPr[] = [];
  const seen = new Set<string>();
  for (const r of records) {
    seen.add(r.url);
    const owner = [...r.dispatches].reverse().find((id) => dispatchLane(id) !== undefined);
    out.push(
      owner
        ? { id: owner, lane: dispatchLane(owner)!, pr: r, dispatch: true, record: r }
        : { id: r.key, lane: 'work', pr: r, dispatch: false, record: r },
    );
  }
  for (const e of legacy) if (!seen.has(e.pr.url)) out.push({ ...e, dispatch: true });
  return out;
}

function prAttention(now: number, observed = observedPrs(), cfg = loadConfig()): TendAttention[] {
  const reviewRounds = new Set(
    Object.values(readPickupMap())
      .filter((e) => e.kind === 'review')
      .map((e) => e.uuid),
  );
  const out: TendAttention[] = [];
  const stacks = identifyPrStacks(derivePrStacks(observed.map((x) => x.pr), {
    readySettleSecs: cfg.readySettleSecs, now,
  }).filter((stack) => prStackSnapshotCurrent(stack.members)));
  const epochs = readStackEpochs();
  const waited = currentlyWaitedPrKeys();
  for (const { id, lane, pr, dispatch, record } of observed) {
    if (record && isAbandonedWaitRecord(record, waited)) continue;
    const kinds = prKinds(pr, { readySettleSecs: cfg.readySettleSecs, now });
    if (kinds.length === 0) continue;
    const ref = parsePrRef(pr.url);
    const prWatch = ref ? readWatch(ref.key) : undefined;
    const watchFollowUp = prWatch?.lastFollowUpId;
    const chain = dispatch ? chainOf(id) : [];
    for (const kind of kinds) {
      if (kind === 'pr:checks' && stacks.some((s) => s.members.some((p) => p.url === pr.url))) {
        const gates = ['Approval Gate', ...humanGatesFor(readPr(pr.url), ref ? forgeRepoKey(cfg, `${ref.owner}/${ref.repo}`) : undefined)];
        if (pr.failingChecks?.length === pr.checks.failed && pr.failingChecks.every((c) => matchesGate(c.name, gates))) continue;
      }
      const stopped = pr.repair?.status === 'gave-up' && pr.repair.headSha === pr.headSha;
      if (!stopped && kind === 'pr:review' && onTheHook(kind, chain, { reviewRounds })) continue;
      const human = humanPrAttention(pr, kind, cfg, !!prWatch && !prWatch.done, now);
      if (!human.show) continue;
      const repairCannotAct =
        human.reason !== undefined && !['auto-repair is off', 'not owned by lobstah', 'no active PR watch'].includes(human.reason);
      if (!repairCannotAct && onTheHook(kind, chain, { reviewRounds, watchFollowUp })) continue;
      const conditionSince = pr.standingSince?.[kind] ?? pr.observedAt;
      const standingSince = kind === 'pr:ready'
        ? new Date(Date.parse(conditionSince) + cfg.readySettleSecs * 1000).toISOString()
        : conditionSince;
      out.push({
        kind,
        key: ref?.key ?? pr.url,
        stateHash: prStateHash(pr),
        id,
        lane,
        verb: kind,
        ageSecs: Math.max(0, Math.round((now - Date.parse(standingSince)) / 1000)),
        at: standingSince,
        standingSince,
        note: `${PR_KIND_NOTE[kind]!(pr)}${human.reason ? ` — ${human.reason}` : ''}`,
        repo: dispatch ? repoOf(id, lane) : ref ? `${ref.owner}/${ref.repo}` : undefined,
        prUrl: pr.url,
        number: pr.number,
        state: pr.state,
        draft: pr.draft,
        reviewDecision: pr.reviewDecision,
        mergeStateStatus: pr.mergeStateStatus,
        headSha: pr.headSha,
        checks: pr.checks,
        ...(pr.review ? { review: pr.review } : {}),
      });
    }
  }
  for (const s of stacks) {
    const members = s.members.map((pr) => {
      const items = out.filter((a) => a.prUrl === pr.url);
      return { key: parsePrRef(pr.url)!.key, url: pr.url, number: pr.number, ...(pr.title ? { title: pr.title } : {}),
        note: items.map((a) => a.note).join('; ') || prNote(pr, prBadge(pr).text),
        kinds: items.map((a) => a.kind) };
    });
    for (let i = out.length - 1; i >= 0; i--) if (out[i]!.kind === 'pr:ready' && s.members.some((p) => p.url === out[i]!.prUrl)) out.splice(i, 1);
    const top = s.members.at(-1)!, source = observed.find((x) => x.pr.url === top.url)!;
    const at = epochs[s.id]?.at ?? s.members[0]!.observedAt;
    out.push({ kind: 'stack-ready', key: `stack:${s.id}`,
      stateHash: stackStateHash(s, epochs[s.id]?.epoch),
      id: source.id, lane: source.lane, verb: 'stack-ready', at, standingSince: at,
      ageSecs: Math.max(0, Math.round((now - Date.parse(at)) / 1000)), note: s.text,
      ...(s.title ? { headline: `${cutPrTitle(s.title, STACK_HEADLINE_TITLE_MAX)} (${s.allReady ? `${members.length} PRs, all green` : `${s.ready} of ${members.length} ready`})` } : {}),
      quiet: !s.allReady || !!epochs[s.id]?.silent || !!s.legacy,
      stack: { ...(s.title ? { title: s.title } : {}), ready: s.ready, total: members.length, allReady: s.allReady, members },
      repo: forgeRepoKey(cfg, s.repo), prUrl: top.url });
  }
  return out;
}

export function attentionKindLabel(a: Pick<TendAttention, 'kind' | 'stack'>): string {
  return a.kind === 'stack-ready' && a.stack && !a.stack.allReady ? 'stack-waiting' : a.kind;
}

export function landedAttention(cfg: Config, now: number): TendAttention[] {
  const out: TendAttention[] = [];
  for (const lane of ['work', 'chore'] as Lane[]) {
    for (const id of doneIds(lane)) {
      const last = readStatusLog(id, lane).at(-1);
      if (!last || (last.verb !== 'done' && last.verb !== 'failed')) continue;
      const at = Date.parse(last.at) || 0;
      const repo = repoOf(id, lane);
      if (at <= reportedThroughMs(groundsCursorFor(cfg, repo), now) || at > now) continue;
      const ev = readEvidence(id, lane);
      out.push({
        kind: 'landed',
        key: `${lane}:${id}`,
        stateHash: statusStateHash(last.verb, last.at),
        id,
        lane,
        verb: last.verb,
        ageSecs: Math.max(0, Math.round((now - at) / 1000)),
        at: last.at,
        standingSince: last.at,
        note: last.note,
        repo,
        ...(ev.prUrl ? { prUrl: ev.prUrl } : {}),
      });
    }
  }
  return out.sort((a, b) => b.ageSecs - a.ageSecs);
}

export type { LandedCatch } from '@lobstah/core';

export function landedCatches(cfg: Config): LandedCatch[] {
  const out: LandedCatch[] = [];
  const cursors = new Map<string, number>();
  const cursorMs = (name: string): number => {
    if (!cursors.has(name)) cursors.set(name, Date.parse(readCursor(name) ?? '') || 0);
    return cursors.get(name)!;
  };
  for (const lane of ['work', 'chore'] as Lane[]) {
    for (const id of doneIds(lane)) {
      const last = readStatusLog(id, lane).at(-1);
      if (!last || (last.verb !== 'done' && last.verb !== 'failed')) continue;
      const at = Date.parse(last.at) || 0;
      const repo = repoOf(id, lane);
      const ev = readEvidence(id, lane);
      out.push({
        key: `${lane}:${id}`,
        id,
        lane,
        verb: last.verb,
        at: last.at,
        note: last.note,
        repo,
        ...(ev.prUrl ? { prUrl: ev.prUrl } : {}),
        unreported: at > cursorMs(groundsCursorFor(cfg, repo)),
      });
    }
  }
  return out.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}

export function repoOf(id: string, lane: Lane): string | undefined {
  const dirs = laneDirs(lane);
  for (const file of [
    path.join(dirs.done, id, 'descriptor.json'),
    path.join(dirs.active, id, 'descriptor.json'),
    path.join(dirs.queue, `${id}.json`),
  ]) {
    const d = readJson<Descriptor>(file);
    if (d) return d.repo;
  }
  return undefined;
}

export function poolRows(pools: PoolView[]): Array<Record<string, string | number>> {
  const list = (p: PoolView, state: PoolView['slots'][number]['state'], text: (s: PoolView['slots'][number]) => string) =>
    p.slots.filter((s) => s.state === state).map((s) => `${s.slot}: ${text(s)}`).join('; ');
  return pools.map((p) => ({
    pool: p.name,
    repo: p.repo,
    size: p.size,
    free: p.free,
    overflow: p.overflow,
    claimed: list(p, 'claimed', (s) => (s.dispatch ?? '').slice(0, 8)),
    out: list(p, 'out', (s) => `${s.reason ?? 'out of rotation'}${s.dispatch ? ` (after ${s.dispatch.slice(0, 8)})` : ''}`),
    warming: [list(p, 'warming', (s) => s.reason ?? 'setting up'), list(p, 'missing', (s) => s.reason ?? 'not created yet')].filter(Boolean).join('; '),
  }));
}

export const POOL_COLUMNS = ['pool', 'repo', 'size', 'free', 'overflow', 'claimed', 'out', 'warming'];

export interface TendReport {
  configuredTraps?: ReturnType<typeof configuredTrapViews>;
  goals?: ReturnType<typeof visibleGoals>;
  backends?: ReturnType<typeof backendViews>;
  verdict: 'daemon-down' | 'stalled' | 'needs-attention' | 'working' | 'idle';
  heavy?: HeavyView;
  daemon: { up: boolean; lastHeartbeat?: string };
  counts: {
    queued: number;
    active: number;
    headlessActive: number;
    trapActive: number;
    headlessLimit: number;
    parked?: number;
    choresActive: number;
    done24h: number;
    failed24h: number;
  };
  queueWait?: string;
  queuedChores?: Array<{ id: string; reason: string }>;
  attention: TendAttention[];
  stories: TendStory[];
  watches: TendWatch[];
  traps: TendTrap[];
  repoTraps?: Array<{ repo: string; traps: string }>;
  awaiting: TendAwaiting[];
  notices: TendNotice[];
  helms: Array<{ grounds: string; man: string; session: string; heartbeatAgeSecs: number; worker?: string; chat: 'full' | 'brief' }>;
  merge?: MergeView;
  stacks: GlassStack[];
  mergeWhenGreen?: MergeWhenGreenRow[];
  parked?: Array<{ id: string; lane: Lane; trap: boolean; since: string; parkedSecs: number; note?: string; waiting?: WaitingView }>;
  repairsWaiting: TendRepairWaiting[];
  repairChores?: RepairChore[];
  hold?: DiskHold & { reason: string };
  pools?: PoolView[];
  todos?: TodoView[];
  todoNote?: string;
  openCards?: TendOpenCard[];
  answeredCards?: TendAnsweredCard[];
  openThreads?: TendOpenThread[];
}

export interface MergeWhenGreenRow {
  pr: string;
  by: string;
  at: string;
  method: string;
  status: string;
  hold?: string;
  note?: string;
  sha?: string;
  mergedAt?: string;
}

export interface TendAnsweredCard {
  key: string;
  title: string;
  grounds?: string;
  dispatch?: string;
  answer: string;
  answeredAt: string;
  ageSecs: number;
  discussionNext?: string;
  replyNext?: string;
}

export interface TendOpenCard {
  kind: 'card' | 'run';
  waitingDispatches?: string[];
  key: string;
  title: string;
  grounds?: string;
  askedAt: string;
  ageSecs: number;
  link: string;
  stateHash: string;
}

export interface TendOpenThread {
  id: string;
  title: string;
  grounds: string;
  updatedAt: string;
  ageSecs: number;
  link: string;
}

export function openThreadRows(now: number = Date.now(), grounds?: string): TendOpenThread[] {
  const base = glassUrl(glassPort());
  return listThreads(grounds)
    .filter((thread) => thread.state === 'open')
    .map((thread): TendOpenThread => ({
      id: thread.id,
      title: thread.title.replace(/\s+/g, ' '),
      grounds: thread.grounds,
      updatedAt: thread.updatedAt,
      ageSecs: Math.max(0, Math.round((now - Date.parse(thread.updatedAt)) / 1000)),
      link: `${base}/#thread/${thread.id}`,
    }));
}

export function renderOpenThreads(threads: readonly TendOpenThread[]): string {
  if (!threads.length) return '';
  const withGrounds = new Set(threads.map((thread) => thread.grounds)).size > 1;
  return toonTable(
    'open-threads',
    threads.map((thread) => ({
      id: thread.id.slice(0, 8),
      ...(withGrounds ? { grounds: thread.grounds } : {}),
      title: thread.title,
      age: ageLabel(thread.ageSecs * 1000),
      link: thread.link,
    })),
    ['id', ...(withGrounds ? ['grounds'] : []), 'title', 'age', 'link'],
  );
}

export function cardGrounds(card: DecisionMeta, cfg: Config): string | undefined {
  const descriptor = card.dispatch ? storedDescriptor(card.dispatch, card.lane ?? 'work') : undefined;
  const grounds = card.grounds ?? descriptor?.target?.grounds;
  if (grounds) return storageGrounds(grounds, cfg);
  const scopes = groundsList(cfg);
  const repo = card.repo ?? descriptor?.repo;
  if (repo) return scopes.find((scope) => scope.repos.includes(repo))?.name;
  return scopes.length === 1 ? scopes[0]!.name : undefined;
}

export function openCardRows(cfg: Config, now: number = Date.now()): TendOpenCard[] {
  const base = glassUrl(glassPort());
  const cards = standingDecisions(now);
  const waiting = new Map<string, string[]>();
  for (const lane of ['work', 'chore'] as Lane[]) for (const id of activeIds(lane)) {
    const entry = questionEntry(readStatusLog(id, lane));
    if (!entry || answeredAt(id, lane, entry.at)) continue;
    for (const card of cards.filter(card => cardCoversQuestion(card, id, lane, entry))) {
      waiting.set(card.key, [...(waiting.get(card.key) ?? []), id]);
    }
  }
  return cards
    .map((card): TendOpenCard => {
      const grounds = cardGrounds(card, cfg);
      return {
        kind: card.run ? 'run' : 'card',
        ...(waiting.has(card.key) ? { waitingDispatches: waiting.get(card.key)! } : {}),
        key: card.key,
        title: card.title.replace(/\s+/g, ' '),
        ...(grounds ? { grounds: displayGrounds(grounds, cfg) } : {}),
        askedAt: card.askedAt,
        ageSecs: Math.max(0, Math.round((now - Date.parse(card.askedAt)) / 1000)),
        link: `${base}/${decisionHash(card.key)}`,
        stateHash: card.stateHash,
      };
    })
    .sort((a, b) => a.askedAt.localeCompare(b.askedAt));
}

export function answeredCardRows(cfg: Config, now: number = Date.now()): TendAnsweredCard[] {
  return awaitingAckDecisions().flatMap((card): TendAnsweredCard[] => {
    const answer = readDecisionAnswer(card.key);
    if (!answer) return [];
    const grounds = cardGrounds(card, cfg);
    const files = answer.attachments.length;
    return [{
      key: card.key,
      title: card.title.replace(/\s+/g, ' '),
      ...(grounds ? { grounds: displayGrounds(grounds, cfg) } : {}),
      ...(card.dispatch ? { dispatch: card.dispatch } : {}),
      answer: [answer.option && `"${answer.option}"`, answer.text, files > 0 && `${files} file${files === 1 ? '' : 's'}`].filter(Boolean).join(' · '),
      answeredAt: answer.answeredAt,
      ageSecs: Math.max(0, Math.round((now - Date.parse(answer.answeredAt)) / 1000)),
      discussionNext: decisionDiscussionNext({ key: card.key, thread: card.thread, text: answer.text, option: answer.option }),
      replyNext: threadReplyOffer({ text: answer.text, thread: card.thread }),
    }];
  });
}

export function renderAnsweredCards(cards: readonly TendAnsweredCard[]): string {
  if (!cards.length) return '';
  return [
    toonTable(
      'answered-cards',
      cards.map((card) => ({ key: card.key, title: card.title, answer: card.answer, age: ageLabel(card.ageSecs * 1000) })),
      ['key', 'title', 'answer', 'age'],
    ),
    'next: act on each answer, then `lobstah man ack <key> "<what you did>"`. An answered card blocks your turn end until acked; `man report` never acks it.',
    ...cards.flatMap((card) => card.discussionNext ? [`next: ${card.key}: ${card.discussionNext}.`] : []),
    ...cards.flatMap((card) => card.replyNext ? [`next: ${card.key}: ${card.replyNext}.`] : []),
  ].join('\n');
}

export function renderWaitingCards(cards: readonly TendOpenCard[]): string {
  const waiting = new Map<string, string>();
  for (const card of cards) for (const id of card.waitingDispatches ?? []) waiting.set(id, card.key);
  return [...waiting].map(([id, key]) => `- ${id} · waiting on human · card ${key}`).join('\n');
}

export function renderOpenCards(cards: readonly TendOpenCard[]): string {
  const waiting = renderWaitingCards(cards);
  if (!cards.length) return waiting;
  const withGrounds = new Set(cards.map((card) => card.grounds)).size > 1;
  return [waiting, toonTable(
    'open-cards',
    cards.map((card) => ({
      kind: card.kind,
      key: card.key,
      ...(withGrounds ? { grounds: card.grounds ?? '' } : {}),
      title: card.title,
      age: ageLabel(card.ageSecs * 1000),
      link: card.link,
    })),
    ['kind', 'key', ...(withGrounds ? ['grounds'] : []), 'title', 'age', 'link'],
  )].filter(Boolean).join('\n');
}

function readJson<T>(file: string): T | undefined {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
  } catch {
    return undefined;
  }
}

function doneIds(lane: Lane): string[] {
  try {
    return fs.readdirSync(laneDirs(lane).done).filter((f) => !f.startsWith('.'));
  } catch {
    return [];
  }
}

export function heldReason(id: string, lane: Lane, hold = readHold()): string | undefined {
  if (!hold) return undefined;
  const d = queuedDescriptor(id, lane);
  return d && d.for === undefined ? holdReason(hold) : undefined;
}

function describeDispatch(id: string, lane: Lane, bucket: TendDispatch['bucket'], staleSecs: number): TendDispatch {
  const descriptor = storedDescriptor(id, lane);
  const log = readStatusLog(id, lane);
  const last = log.at(-1);
  const claimedAt = bucket === 'active' ? readSessionClaim(id, lane)?.at : undefined;
  const held = bucket === 'queued' ? heldReason(id, lane) : undefined;
  const limited = dispatchUsageLimit(id, lane);
  const state = limited ? 'limited' : held
    ? 'held'
    : bucket === 'queued'
      ? 'queued'
      : displayState({ log, lastEventAt: lastEventAt(id, lane), queued: false, claimedAt });
  const evidence = readEvidence(id, lane);
  const asked = questionEntry(log);
  const answered = asked
    ? answeredAt(id, lane, asked.at)
    : last?.permissionRequest && last.verb === 'needs-decision'
      ? answeredAt(id, lane, last.at, { permissionAnswers: true })
      : undefined;
  return {
    id,
    lane,
    bucket,
    state,
    sessionMode: descriptor?.sessionMode ?? 'continue',
    ...(last?.verb === 'failed' && last.note?.startsWith('budget:') ? { outOfTimeWorkSaved: true } : {}),
    note: limited ? `${limited.account} usage limit${limited.resetAt ? ` · resets ${limited.resetAt}` : ''}` : held ?? questionParkNote(id, lane, last) ?? last?.note,
    ...(bucket === 'queued' && descriptor ? { queueReason: dispatchQueueReason(descriptor, lane) } : {}),
    at: last?.at ?? (bucket === 'queued' ? queuedAt(id, lane) : claimedAt),
    ...(answered ? { answeredAt: answered } : {}),
    prUrl: evidence.prUrl,
    ...(evidence.prUrls && evidence.prUrls.length > 1 ? { prUrls: evidence.prUrls } : {}),
    prPositions: evidence.prPositions,
    pr: evidence.pr,
    ...(bucket === 'queued' ? {} : worktreeView(id, lane)),
    ...(bucket === 'queued' ? {} : livenessView(id, lane)),
    ...(bucket === 'active' ? { activity: activityView(readActivity(id, lane), staleSecs) } : {}),
    ...(bucket === 'active' && waitingView(last) ? { waiting: waitingView(last) } : {}),
    ...awaitingView(id),
  };
}

function awaitingView(id: string): Pick<TendDispatch, 'awaitingReply'> {
  const e = awaitingReply(id);
  return e ? { awaitingReply: { sentAt: e.sentAt, from: e.from, line: e.line } } : {};
}

function prsOf(chain: TendDispatch[]): string[] | undefined {
  const urls = [...new Set(chain.flatMap((d) => d.prUrls ?? []))]
    .filter((url) => readPr(parsePrRef(url)?.key ?? url)?.state !== 'CLOSED');
  if (urls.length < 2) return undefined;
  const positions = Object.assign({}, ...chain.map((dispatch) => dispatch.prPositions ?? {})) as NonNullable<import('@lobstah/core').Evidence['prPositions']>;
  const ordered = orderedDispatchPrUrls({ prUrls: urls, prPositions: positions });
  return ordered.map((u) => {
    const ref = parsePrRef(u);
    const record = ref ? readPr(ref.key) : undefined;
    const prefix = positions[u] ? `${positions[u]!.position}/${positions[u]!.size} ` : '';
    return prefix + (record ? `${prBadge(record).text} ${u}` : u);
  });
}

function prStateOf(chain: TendDispatch[]): string | undefined {
  const records = chain
    .map((d) => parsePrRef(d.prUrl ?? d.pr?.url ?? ''))
    .filter((ref) => ref !== undefined)
    .map((ref) => readPr(ref.key))
    .filter((pr): pr is NonNullable<typeof pr> => pr !== undefined && ['OPEN', 'MERGED', 'CLOSED'].includes(pr.state));
  const record = records.sort(prNewestFirst(records))[0];
  if (record) return prBadge(record).text;
  const observed = chain
    .filter((dispatch) => (dispatch.prUrls?.length ?? 0) < 2)
    .map((d) => d.pr)
    .filter((p): p is PrEvidence => p !== undefined)
    .sort((a, b) => b.number - a.number || b.observedAt.localeCompare(a.observedAt))[0];
  return observed ? prBadge(observed).text : undefined;
}

function followUps(uuid: string): Array<{ id: string; bucket: TendDispatch['bucket'] }> {
  const out: Array<{ id: string; bucket: TendDispatch['bucket'] }> = [];
  const d = laneDirs('work');
  const scan = (id: string, bucket: TendDispatch['bucket'], file: string) => {
    const desc = readJson<Descriptor>(file);
    if (desc?.followUp === uuid) out.push({ id, bucket });
  };
  for (const id of pendingIds('work')) scan(id, 'queued', path.join(d.queue, `${id}.json`));
  for (const id of activeIds('work')) scan(id, 'active', path.join(d.active, id, 'descriptor.json'));
  for (const id of doneIds('work')) scan(id, 'done', path.join(d.done, id, 'descriptor.json'));
  return out;
}

function bucketOf(uuid: string): TendDispatch['bucket'] | undefined {
  const d = laneDirs('work');
  if (fs.existsSync(path.join(d.active, uuid))) return 'active';
  if (fs.existsSync(path.join(d.done, uuid))) return 'done';
  if (fs.existsSync(path.join(d.queue, `${uuid}.json`))) return 'queued';
  return undefined;
}

export function walkingAttention(report: TendReport, now: number = Date.now(), opts: { boats?: boolean } = {}): TendAttention[] {
  const cfg = loadConfig();
  const own = report.attention.filter((a) => !a.held);
  return opts.boats ? [...own, ...otherBoatsAttention(cfg, own, now)] : own;
}

export function buildTendReport(now: number = Date.now()): TendReport {
  const cfg = loadConfig();
  refreshMissingDispatchPrs();

  const heartbeat = readJson<{ heartbeat?: string }>(executorPath())?.heartbeat;
  const daemonUp = heartbeat !== undefined && now - Date.parse(heartbeat) < HEARTBEAT_STALE_MS;

  const queued = pendingIds('work');
  const active = activeIds('work');
  const inFlight = active.filter((id) => !isFinished(id, 'work'));
  const slots = slotUsage('work');
  const parked = parkedDispatches(now);
  const choresActive = activeIds('chore').length + pendingIds('chore').length;

  let done24h = 0;
  let failed24h = 0;
  for (const lane of ['work', 'chore'] as Lane[]) {
    for (const id of doneIds(lane)) {
      const last = readStatusLog(id, lane).at(-1);
      if (!last || now - Date.parse(last.at) > DAY_MS) continue;
      if (last.verb === 'failed') failed24h += 1;
      else if (last.verb === 'done') done24h += 1;
    }
  }

  const attention: TendReport['attention'] = [];
  for (const lane of ['work', 'chore'] as Lane[]) {
    for (const id of [...pendingIds(lane), ...activeIds(lane)]) {
      const last = questionEntry(readStatusLog(id, lane));
      if (!last) continue;
      if (answeredAt(id, lane, last.at) !== undefined) continue;
      const key = `${lane}:${id}`;
      const stateHash = statusStateHash(last.verb, last.at);
      const repo = repoOf(id, lane);
      attention.push({
        kind: 'question',
        key,
        stateHash,
        id,
        lane,
        verb: last.verb,
        ageSecs: Math.max(0, Math.round((now - Date.parse(last.at)) / 1000)),
        at: last.at,
        standingSince: last.at,
        note: last.note,
        ...(last.link ? { link: last.link } : {}),
        ...(repo ? { repo } : {}),
        ...(questionHeld({ key, stateHash, repo }, now) ? { held: true } : {}),
      });
    }
  }

  const watches: TendWatch[] = [];
  const watchByDispatch = new Map<string, string>();
  for (const w of listWatches()) {
    const events = readWatchEvents(w.key);
    const pending = events.slice(w.seen);
    const last = events.at(-1);
    watches.push({
      key: w.key,
      owner: w.owner,
      cursor: w.cursor,
      pendingEvents: pending.length,
      ...(w.heldAt ? { heldAt: w.heldAt } : {}),
      ...(w.heldAt && w.heldReason ? { heldReason: w.heldReason } : {}),
      lastSummary: last?.summary,
      lastAt: last?.at,
      error: w.lastError ? watchErrorCell(w) : undefined,
    });
    if (w.owner.startsWith('dispatch:')) {
      const label = `${w.key}${pending.length > 0 ? ` (${pending.length} pending)` : ''}`;
      watchByDispatch.set(w.owner.slice('dispatch:'.length), label);
      if (w.lastFollowUpId) watchByDispatch.set(w.lastFollowUpId, label);
    }
    if (w.owner === 'man' && pending.length > 0) {
      const oldest = pending[0];
      attention.push({
        kind: 'watch',
        key: `watch:${w.key}`,
        stateHash: statusStateHash('watch', String(pending.at(-1)?.seq ?? '')),
        id: w.key,
        lane: 'work',
        verb: 'watch',
        ageSecs: oldest?.at ? Math.max(0, Math.round((now - Date.parse(oldest.at)) / 1000)) : 0,
        at: oldest?.at,
        standingSince: oldest?.at,
        note: pending.at(-1)?.summary,
      });
    }
  }

  const awaiting: TendAwaiting[] = [];
  const unaddressedQueued: string[] = [];
  const poolQueued = new Set<string>();
  for (const id of queued) {
    const d = queuedDescriptor(id, 'work');
    const st = fs.statSync(path.join(laneDirs('work').queue, `${id}.json`), { throwIfNoEntry: false });
    const ageMins = st ? Math.max(0, Math.round((now - st.mtimeMs) / 60_000)) : 0;
    if (d?.for) awaiting.push({ id, for: d.for, ageMins });
    else if (d && poolWaits(d, cfg)) poolQueued.add(d.pool!);
    else unaddressedQueued.push(id);
  }
  const oldestQueuedAge = unaddressedQueued.reduce((max, id) => {
    const st = fs.statSync(path.join(laneDirs('work').queue, `${id}.json`), { throwIfNoEntry: false });
    return st ? Math.max(max, now - st.mtimeMs) : max;
  }, 0);
  const hold = readHold();
  const stalled =
    !hold && daemonUp && unaddressedQueued.length > 0 && slots.headless === 0 && oldestQueuedAge > CLAIM_STALE_MS;

  let queueWait: string | undefined;
  if (unaddressedQueued.length > 0 && slots.headless >= cfg.limits.maxConcurrent) {
    queueWait = `queued work waits: all ${cfg.limits.maxConcurrent} headless slots are in use`;
  } else if (queued.length > 0 && unaddressedQueued.length === 0) {
    const registered = listTraps();
    const notListening = [...new Set(awaiting.map((a) => a.for))].filter((address) => {
      const reg = registered.find((r) => address === `wt:${r.trapId}`);
      return !reg || (!hasOpenCatch(reg) && (!reg.firstParkedAt || now - Date.parse(reg.heartbeatAt) > cfg.soak.deferSecs * 1000));
    });
    if (notListening.length) queueWait = `queued work waits: trap ${notListening.map((address) => {
      const reg = registered.find((r) => address === `wt:${r.trapId}`);
      return reg ? trapRepoLabel(reg) : address;
    }).join(', ')} not listening`;
  }
  if (!queueWait && poolQueued.size > 0) queueWait = `queued work waits: no free worktree in pool ${[...poolQueued].join(', ')} (overflow = "queue")`;

  const merge = readMergeView();
  const gateFor = (uuid: string, prUrl?: string): string | undefined => {
    const open = merge?.open.find((p) => p.uuid === uuid || (prUrl !== undefined && p.url === prUrl));
    if (open) return open.gate;
    const recent = merge?.recent.find((r) => prUrl !== undefined && r.url === prUrl);
    return recent?.disposition;
  };

  const staleSecs = cfg.limits.wedgeThresholdSecs;
  const storied = new Set<string>();
  const stories: TendStory[] = [];
  for (const [key, entry] of Object.entries(readPickupMap())) {
    const bucket = bucketOf(entry.uuid);
    if (!bucket) continue;
    const chain = [describeDispatch(entry.uuid, 'work', bucket, staleSecs)];
    for (const f of followUps(entry.uuid)) chain.push(describeDispatch(f.id, 'work', f.bucket, staleSecs));
    for (const d of chain) storied.add(d.id);
    const fresh = chain.some((d) => d.bucket !== 'done' || (d.at !== undefined && now - Date.parse(d.at) < DAY_MS));
    if (!fresh) continue;
    const prUrl = chain.map((d) => d.prUrl).find((u) => u !== undefined);
    const watch = chain.map((d) => watchByDispatch.get(d.id)).find((w) => w !== undefined);
    const prs = prsOf(chain);
    stories.push({ key, dispatches: chain, prUrl, ...(prs ? { prs } : {}), prState: prStateOf(chain), gate: gateFor(entry.uuid, prUrl), watch });
  }
  const direct = (d: TendDispatch): TendStory => ({
    key: '(direct)',
    dispatches: [d],
    prUrl: d.prUrl,
    ...(prsOf([d]) ? { prs: prsOf([d]) } : {}),
    prState: prStateOf([d]),
    gate: gateFor(d.id, d.prUrl),
    watch: watchByDispatch.get(d.id),
  });
  for (const id of [...active, ...queued]) {
    if (storied.has(id)) continue;
    stories.push(direct(describeDispatch(id, 'work', bucketOf(id) ?? 'active', staleSecs)));
  }
  for (const id of doneIds('work')) {
    if (storied.has(id)) continue;
    const d = describeDispatch(id, 'work', 'done', staleSecs);
    if (d.prUrl && d.at !== undefined && now - Date.parse(d.at) < DAY_MS) stories.push(direct(d));
  }

  const records = readPrs();
  const legacy = evidencePrs();
  const observed = observedPrs(records, legacy);
  const byPrUrl = new Map(observed.map(({ pr }) => [pr.url, pr]));
  const newestFirst = prNewestFirst(observed.map(({ pr }) => pr));
  const prStories = stories.filter((s) => s.prUrl).sort((a, b) => {
    const pa = byPrUrl.get(a.prUrl!), pb = byPrUrl.get(b.prUrl!);
    return pa && pb ? newestFirst(pa, pb) : Number(!pa) - Number(!pb);
  });
  let prIndex = 0;
  stories.forEach((s, i) => {
    if (s.prUrl) stories[i] = prStories[prIndex++]!;
  });
  const stacks = deriveGlassPrs(
    legacy.map(({ id, pr }) => ({ id, pr })),
    [],
    records,
    { readySettleSecs: cfg.readySettleSecs, now },
  ).stacks.filter((s) => s.open);
  attention.push(...landedAttention(cfg, now), ...prAttention(now, observed, cfg), ...reportAttention(now), ...decisionAttention(now), ...hostedAttention(cfg, now).filter(a => a.kind !== 'review'));
  if (cfg.reviews.enabled) attention.push(...reviewAttention(now));
  attention.push(...dispatchProgress(now, cfg).map((p): TendAttention => ({
    kind: 'dispatch-progress', key: `progress:${p.lane}:${p.id}`, stateHash: p.stateHash,
    id: p.id, lane: p.lane, verb: p.state, ageSecs: p.ageSecs, at: p.since,
    note: p.text, repo: p.repo,
    ...(cfg.attentionKinds.includes('dispatch-progress') ? {} : { quiet: true }),
  })));
  const stackKeys = new Set(attention.flatMap((a) => a.stack?.members.map((m) => `watch:${m.key}`) ?? []));
  for (let i = attention.length - 1; i >= 0; i--) if (attention[i]!.kind === 'watch' && stackKeys.has(attention[i]!.key)) attention.splice(i, 1);
  const enabled = new Set<string>(cfg.attentionKinds);
  const walking = attention.filter((a) => a.kind === 'watch' || a.kind === 'dispatch-progress' ||
    (a.kind === 'stack-ready' ? stackReadyEnabled(cfg) : enabled.has(a.kind)));
  const shown = enabled.has('decision') ? hideFramedQuestions(walking, [...listDecisions(), ...hostedDecisionFrames(cfg)]) : walking;
  attention.length = 0;
  attention.push(
    ...shown.map((a) => {
      const ack = currentAck(a.key, a.stateHash);
      const viewedAt = a.kind === 'question' && a.at ? questionViewedAt(a.key, a.at) : undefined;
      const seen = viewedAt ? { ...a, viewedAt } : a;
      return ack ? { ...seen, acked: { at: ack.at, by: ack.by } } : seen;
    }),
  );
  attention.sort((a, b) => (a.standingSince ?? a.at ?? '').localeCompare(b.standingSince ?? b.at ?? '') || a.key.localeCompare(b.key));

  const verdict: TendReport['verdict'] = !daemonUp
    ? 'daemon-down'
    : stalled
      ? 'stalled'
      : attention.some((a) => a.kind === 'question' || a.kind === 'decision' || a.kind === 'watch' || a.kind === 'dispatch-progress')
        ? 'needs-attention'
        : inFlight.length + queued.length > 0
          ? 'working'
          : 'idle';

  const traps: TendTrap[] = trapRows(now);

  const notices: TendNotice[] = listNotices(5).map((n) => ({
    kind: n.kind,
    ageMins: Math.max(0, Math.round((now - (Date.parse(n.at) || 0)) / 60_000)),
    text: n.text,
    ...(n.url ? { url: n.url } : {}),
  }));

  const pools = poolViews(cfg);
  const tools = reviewTools(cfg);
  for (const item of attention) {
    if (item.kind === 'report' || item.kind === 'decision') item.petOpen = cfg.pet.open;
    if (item.prUrl) item.reviewUrl = prReviewUrl(item.prUrl, tools);
  }
  let todos: TodoView[] = [];
  try {
    todos = todoViews(now);
  } catch {
  }
  const todoNote = [todoOverdueLine(todos), todoStaleLine(todos)].filter(Boolean).join('\n') || undefined;
  let openCards: TendOpenCard[] = [];
  let answeredCards: TendAnsweredCard[] = [];
  let openThreads: TendOpenThread[] = [];
  try {
    openCards = openCardRows(cfg, now);
    answeredCards = answeredCardRows(cfg, now);
    openThreads = openThreadRows(now);
  } catch {
  }
  const helms = listHelms().map((h) => ({
    chat: helmChat(h, cfg),
    grounds: displayGrounds(h.grounds, cfg),
    man: helmLabel(h),
    session: h.sessionId.slice(0, 8),
    worker: workerLabel(h),
    heartbeatAgeSecs: Math.max(0, Math.round((now - (Date.parse(h.heartbeatAt) || 0)) / 1000)),
  }));

  const heavy = (() => {
    try {
      return heavyView(now, cfg);
    } catch {
      return undefined;
    }
  })();
  return {
    verdict,
    ...(heavy && heavy.running.length + heavy.over.length + heavy.waiting.length > 0 ? { heavy } : {}),
    goals: visibleGoals(cfg, new Date(now)),
    backends: backendViews(cfg),
    daemon: { up: daemonUp, lastHeartbeat: heartbeat },
    counts: {
      queued: queued.length,
      active: inFlight.length,
      headlessActive: slots.headless,
      trapActive: slots.traps,
      headlessLimit: cfg.limits.maxConcurrent,
      parked: parked.length,
      choresActive,
      done24h,
      failed24h,
    },
    queueWait,
    queuedChores: pendingIds('chore').flatMap((id) => {
      const descriptor: Descriptor | undefined = storedDescriptor(id, 'chore');
      return descriptor ? [{ id, reason: dispatchQueueReason(descriptor, 'chore', cfg, now) }] : [];
    }),
    attention,
    stories,
    watches,
    traps,
    repoTraps: repoTrapRows(cfg),
    configuredTraps: configuredTrapViews(cfg),
    awaiting,
    notices,
    helms,
    ...(merge ? { merge: mergeViewWithTitles(merge, records) } : {}),
    stacks,
    mergeWhenGreen: records.filter((pr) => pr.mergeRequest).map((pr) => ({
      pr: pr.key, by: pr.mergeRequest!.by, at: pr.mergeRequest!.at, method: pr.mergeRequest!.method,
      status: prMergeStatus(pr), hold: pr.mergeRequest!.hold, note: pr.mergeRequest!.note, sha: pr.mergeRequest!.mergeSha,
      mergedAt: pr.mergedAt ?? pr.mergeRequest!.mergedAt,
    })),
    parked: parked.map((p) => ({
      id: p.id,
      lane: p.lane,
      trap: p.trap,
      since: p.since,
      parkedSecs: p.parkedSecs,
      ...(p.note ? { note: p.note } : {}),
      ...(p.waiting ? { waiting: p.waiting } : {}),
    })),
    repairsWaiting: waitingRepairs(records).map((pr) => ({
      key: pr.key,
      url: pr.url,
      ...(pr.title ? { title: pr.title } : {}),
      kind: pr.repair!.kind,
      heldBy: pr.repair!.heldBy ?? '',
      reason: pr.repair!.reason ?? '',
      ...(pr.repair!.until ? { until: pr.repair!.until } : {}),
    })),
    repairChores: repairChores(records),
    ...(hold ? { hold: { ...hold, reason: holdReason(hold) } } : {}),
    ...(pools.length > 0 ? { pools } : {}),
    ...(todos.length > 0 ? { todos } : {}),
    ...(todoNote ? { todoNote } : {}),
    ...(openCards.length > 0 ? { openCards } : {}),
    ...(answeredCards.length > 0 ? { answeredCards } : {}),
    ...(openThreads.length > 0 ? { openThreads } : {}),
  };
}

const RECENTLY_MERGED_WINDOW_MS: number = 24 * 60 * 60 * 1000;

export function openOrRecentlyMergedRequests(rows: readonly MergeWhenGreenRow[], now: number): MergeWhenGreenRow[] {
  return rows.filter((row) => row.status !== 'Merged' || (row.mergedAt !== undefined && now - Date.parse(row.mergedAt) < RECENTLY_MERGED_WINDOW_MS));
}

export function renderTend(r: TendReport, now: number = Date.now()): string {
  const lines: string[] = [];
  for (const g of r.goals ?? []) lines.push(`goals — ${g.grounds} · ${g.date}\n${g.lines.map((s) => `- ${s}`).join('\n')}`);
  for (const b of r.backends ?? []) lines.push(toonKV({ grounds: b.grounds, backend: b.wharf ?? 'local', ...(b.unavailable ? { state: 'unknown', note: b.unavailable } : {}) }));
  const names = trapNamer();
  const named = (text: string) => nameTrapsIn(text, 'name', names);
  lines.push(
    toonKV({
      verdict: r.verdict,
      daemon: r.daemon.up ? 'up' : `down (last heartbeat ${r.daemon.lastHeartbeat ?? 'never'})`,
      queued: r.counts.queued,
      active: `headless: ${r.counts.headlessActive} of ${r.counts.headlessLimit}; traps: ${r.counts.trapActive}${r.counts.parked ? `; parked: ${r.counts.parked} (no slot)` : ''}`,
      chores: r.counts.choresActive,
      done24h: r.counts.done24h,
      failed24h: r.counts.failed24h,
      ...(r.hold ? { diskHold: `${r.hold.reason} on ${r.hold.dir} (since ${r.hold.since})` } : {}),
    }),
  );
  const mergeRequests = r.mergeWhenGreen ?? [];
  const shownMergeRequests = openOrRecentlyMergedRequests(mergeRequests, now);
  if (shownMergeRequests.length) lines.push(toonTable('merge when green', shownMergeRequests.map((m) => ({ ...m })), ['pr', 'by', 'at', 'method', 'status', 'hold', 'note', 'sha']));
  const hiddenMergedCount = mergeRequests.length - shownMergeRequests.length;
  if (hiddenMergedCount) lines.push(`merge when green: ${hiddenMergedCount} merged over 24h ago hidden (man tend --json lists all)`);
  if (r.heavy) lines.push(formatHeavyView(r.heavy));
  if (r.queueWait) lines.push(r.queueWait);
  if (r.queuedChores?.length) lines.push(toonTable('queued chores', r.queuedChores, ['id', 'reason']));
  if (r.todoNote) lines.push(r.todoNote);
  for (const stack of r.stacks) {
    lines.push(`stack ${stack.title ? `${stack.title} · ` : ''}${stack.numbers.map((n) => `#${n}`).join(' → ')}: next ${stack.nextNumber ? `#${stack.nextNumber}` : 'none'}`);
    if (stack.readiness) lines.push(`${stack.readiness.text} ${stack.readiness.url}`);
    const item = r.attention.find((a) => a.key === `stack:${stack.readiness?.id}`);
    if (item?.stack) for (const member of item.stack.members) lines.push(`  ${member.note} ${member.url}`);
  }
  if (r.attention.length > 0) {
    lines.push('');
    lines.push(
      toonTable(
        'attention',
        r.attention.map((a) => ({
          id: a.id,
          verb: a.kind === 'question' || a.kind === 'watch' ? a.verb : a.kind === 'landed' ? `landed (${a.verb})` : attentionKindLabel(a),
          waitingMins: Math.round(a.ageSecs / 60),
          held: a.held ? 'yes' : '',
          viewed:
            a.kind === 'decision' || a.kind === 'question'
              ? a.viewedAt ? `yes ${a.viewedAt}` : 'no'
              : a.kind === 'report'
                ? a.acked ? `yes ${a.acked.at}` : 'no'
                : '',
          note: named(a.prUrl ? `${a.note ?? ''} ${a.prUrl}`.trim() : (a.note ?? '')),
        })),
        ['id', 'verb', 'waitingMins', 'held', 'viewed', 'note'],
      ),
    );
  }
  if (r.stories.length > 0) {
    lines.push('');
    lines.push(
      toonTable(
        'work',
        r.stories.map((s) => ({
          key: s.key,
          dispatches: s.dispatches
            .map(
              (d) =>
                `${d.id.slice(0, 8)}:${d.outOfTimeWorkSaved ? 'out of time, work saved' : d.state}` +
                (d.state === 'held' && d.note ? ` (${named(d.note.replace(/^held: /, ''))})` : '') +
                (d.queueReason ? ` (${named(d.queueReason)})` : '') +
                (d.answeredAt ? ` (answered ${Math.max(0, Math.round((Date.now() - Date.parse(d.answeredAt)) / 60_000))}m ago)` : '') +
                (d.waiting ? ` (${waitingText(d.waiting)})` : '') +
                (d.state === 'paused' ? ` — ${named(d.note ?? '(no note)')}${!d.waiting && d.at ? ` (paused for ${ageLabel(Date.now() - Date.parse(d.at))})` : ''}` : '') +
                (d.awaitingReply ? ` (awaiting reply · ${ageLabel(Date.now() - (Date.parse(d.awaitingReply.sentAt) || Date.now()))})` : ''),
            )
            .join(' → '),
          session: s.dispatches.map(d => `${d.sessionMode ?? 'continue'} session`).join(' → '),
          pr: s.prs ? s.prs.join('; ') : s.prState ? `${s.prState} ${s.prUrl ?? ''}`.trim() : (s.prUrl ?? ''),
          gate: s.gate ?? '',
          watch: s.watch ?? '',
          activity: s.dispatches
            .filter((d) => d.activity)
            .map((d) => (s.dispatches.length > 1 ? `${d.id.slice(0, 8)}: ` : '') + activityLine(d.activity!))
            .join('; '),
          progress: s.dispatches
            .map((d) => [d.elapsed, d.attempt ? `attempt ${d.attempt}` : '', d.branch, d.lastCommit, d.aheadTrunk, d.draftPr]
              .filter(Boolean).join(' · '))
            .filter(Boolean).join('; '),
        })),
        ['key', 'dispatches', 'session', 'pr', 'gate', 'watch', 'activity', 'progress'],
      ),
    );
  }
  if (r.parked?.length) {
    lines.push('');
    lines.push(
      toonTable(
        'parked (no slot)',
        r.parked.map((p) => ({
          id: p.id.slice(0, 8),
          waitingOn: p.waiting?.on ?? '',
          for: ageLabel(p.parkedSecs * 1000),
          link: p.waiting?.link ?? '',
          note: named(`${p.note ?? ''}${p.trap ? ' (trap)' : ''}`.trim()),
        })),
        ['id', 'waitingOn', 'for', 'link', 'note'],
      ),
    );
  }
  if (r.repairsWaiting?.length) {
    lines.push('');
    lines.push(
      toonTable(
        'repairs waiting',
        r.repairsWaiting.map((w) => ({ pr: prKeyLabel(w.key, w.title), kind: w.kind, heldBy: named(w.heldBy), reason: named(w.reason), until: w.until ?? '' })),
        ['pr', 'kind', 'heldBy', 'reason', 'until'],
      ),
    );
  }
  if (r.repairChores?.length) {
    lines.push('');
    lines.push(toonTable('repair chores', r.repairChores.map((c) => ({
      id: c.id.slice(0, 8), pr: prKeyLabel(c.pr, c.title), lane: c.lane, state: c.state,
      worker: named(c.worker), waitingForTrap: c.waitingForTrap ? `until ${c.until ?? '?'}` : '',
    })), ['id', 'pr', 'lane', 'state', 'worker', 'waitingForTrap']));
  }
  if (r.pools?.length) {
    lines.push('');
    lines.push(toonTable('pools', poolRows(r.pools), POOL_COLUMNS));
  }
  if (r.configuredTraps?.length) lines.push('', toonTable('configured-traps', r.configuredTraps.map((profile) => ({ ...profile })), ['profile', 'grounds', 'surface', 'harness', 'capacity', 'state', 'cwd']));
  if (r.repoTraps?.length) {
    lines.push('', toonTable('repo-traps', r.repoTraps, ['repo', 'traps']));
  }
  if (r.watches.length > 0) {
    lines.push('');
    lines.push(
      toonTable(
        'watches',
        r.watches.map((w) => ({
          key: w.key,
          owner: w.owner,
          pending: w.pendingEvents,
          held: w.heldAt ? `held: ${w.heldReason ?? 'held'}` : '',
          last: w.lastSummary ?? '',
          error: w.error ?? '',
        })),
        ['key', 'owner', 'pending', 'held', 'last', 'error'],
      ),
    );
  }
  if (r.traps.length > 0) {
    lines.push('');
    lines.push(
      toonTable(
        'traps',
        r.traps.map((s) => ({
          name: s.name ?? '',
          trap: s.trap,
          session: s.session,
          worker: s.worker ?? '',
          repo: s.repo,
          availability: s.availability ?? (s.claimed ? `busy on ${s.claimed}` : 'free'),
          listening: s.listening,
          worktree: s.worktree,
        })),
        ['name', 'trap', 'session', 'worker', 'repo', 'availability', 'listening', 'worktree'],
      ),
    );
  }
  if (r.awaiting.length > 0) {
    lines.push('');
    lines.push(
      toonTable(
        'awaiting-trap (sticky — never claimed headless)',
        r.awaiting.map((a) => ({ id: a.id.slice(0, 8), for: named(a.for), waitingMins: a.ageMins })),
        ['id', 'for', 'waitingMins'],
      ),
    );
  }
  if (r.notices.length > 0) {
    lines.push('');
    lines.push(
      toonTable(
        'notices (recent)',
        r.notices.map((n) => ({ kind: n.kind, ageMins: n.ageMins, text: `${n.text}${n.url ? ` ${n.url}` : ''}` })),
        ['kind', 'ageMins', 'text'],
      ),
    );
  }
  if (r.openCards?.length) {
    lines.push('');
    lines.push(renderOpenCards(r.openCards));
  }
  if (r.openThreads?.length) {
    lines.push('');
    lines.push(renderOpenThreads(r.openThreads));
  }
  if (r.answeredCards?.length) {
    lines.push('');
    lines.push(renderAnsweredCards(r.answeredCards));
  }
  if (r.todos?.length) {
    lines.push('');
    lines.push(todoTable(r.todos, new Set(r.todos.map((t) => t.grounds)).size > 1));
  }
  if (r.helms.length > 0) {
    lines.push('');
    lines.push(
      toonKV({
        helm: r.helms.map((h) => `${h.grounds}=${h.man} [${h.session}] ${h.worker ?? ''} (chat: ${h.chat}; ${h.heartbeatAgeSecs}s ago)`).join(', '),
      }),
    );
  }
  if (r.merge && (r.merge.open.length > 0 || r.merge.recent.length > 0)) {
    lines.push('');
    lines.push(
      toonTable(
        `prs (${r.merge.repo}, observed ${r.merge.updatedAt})`,
        [
          ...r.merge.open.map((p) => ({ pr: prLabel(p), state: p.mergeableState, gate: p.gate, url: p.url })),
          ...r.merge.recent.map((p) => ({ pr: prLabel(p), state: p.disposition, gate: '', url: p.url })),
        ],
        ['pr', 'state', 'gate', 'url'],
      ),
    );
  }
  return lines.join('\n');
}
