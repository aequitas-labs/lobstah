import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import type { AttentionKind } from './config.js';
import { firstMeaningfulLine } from './gh-errors.js';
import { markRepliesRule } from './marker.js';
import { cachedPrView } from './pr-poll.js';

export interface PrRef {
  owner: string;
  repo: string;
  number: number;
  key: string;
  url: string;
}

export function dispatchPrUrls(ev: { prUrl?: string; prUrls?: string[]; pr?: { url: string } }): string[] {
  const out = new Map<string, string>();
  for (const u of [ev.prUrl, ...(ev.prUrls ?? [])]) {
    const ref = u ? parsePrRef(u) : undefined;
    if (ref && !out.has(ref.key)) out.set(ref.key, ref.url);
  }
  if (out.size === 0 && ev.pr?.url) {
    const ref = parsePrRef(ev.pr.url);
    if (ref) out.set(ref.key, ref.url);
  }
  return [...out.values()];
}

export function orderedDispatchPrUrls(evidence: import('./types.js').Evidence): string[] {
  const urls = dispatchPrUrls(evidence);
  if (!urls.length && evidence.prUrl) return [evidence.prUrl];
  const rows = urls.map((url, order) => ({ url, order, position: evidence.prPositions?.[url] }));
  const groups = new Map<string, number>();
  for (const row of rows) {
    const group = row.position?.bottom ?? row.url;
    if (!groups.has(group)) groups.set(group, row.order);
  }
  return rows.sort((left, right) =>
    groups.get(left.position?.bottom ?? left.url)! - groups.get(right.position?.bottom ?? right.url)! ||
    (left.position?.position ?? left.order) - (right.position?.position ?? right.order)).map((row) => row.url);
}

export function dispatchPrLines(evidence: import('./types.js').Evidence): string[] {
  return orderedDispatchPrUrls(evidence).map((url) => {
    const position = evidence.prPositions?.[url];
    return `PR${position ? ` ${position.position}/${position.size}` : ''}: ${url}`;
  });
}

export function parsePrRef(s: string): PrRef | undefined {
  const m =
    /^(?:pr:)?([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)#(\d+)$/.exec(s.trim()) ??
    /^https?:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/pull\/(\d+)(?:[/?#].*)?$/.exec(s.trim());
  if (!m) return undefined;
  const [, owner, repo, n] = m as unknown as [string, string, string, string];
  const number = Number(n);
  return { owner, repo, number, key: `pr:${owner}/${repo}#${number}`, url: `https://github.com/${owner}/${repo}/pull/${number}` };
}

export const PR_VIEW_FIELDS =
  'title,author,state,isDraft,isCrossRepository,headRefOid,baseRefName,baseRefOid,headRefName,mergeStateStatus,reviewDecision,statusCheckRollup,createdAt,mergedAt,closedAt,updatedAt,reviews,commits,autoMergeRequest';

export const PR_VIEW_FIELDS_NO_CHECKS = PR_VIEW_FIELDS.split(',')
  .filter((f) => f !== 'statusCheckRollup')
  .join(',');

const FORBIDDEN = /resource not accessible by (integration|personal access token)/i;

export interface GhRollupItem {
  __typename?: string;
  name?: string;
  status?: string;
  conclusion?: string | null;
  detailsUrl?: string;
  context?: string;
  state?: string;
  targetUrl?: string;
  startedAt?: string;
  completedAt?: string;
  createdAt?: string;
  workflowName?: string;
  app?: { name?: string; slug?: string };
  isRequired?: boolean;
}

export interface GhReview {
  author?: { login?: string };
  state?: string;
  submittedAt?: string;
}

export interface MergeQueueEntry {
  id: string;
  state: 'QUEUED' | 'AWAITING_CHECKS' | 'MERGEABLE' | 'UNMERGEABLE' | 'LOCKED';
}

export interface GhPrView {
  id?: string;
  isMergeQueueEnabled?: boolean;
  mergeQueueEntry?: MergeQueueEntry | null;
  author?: { login?: string };
  createdAt?: string;
  fetchedAt?: string;
  isCrossRepository?: boolean;
  title?: string;
  state: string;
  isDraft: boolean;
  headRefOid: string;
  baseRefName?: string;
  baseRefOid?: string;
  headRefName?: string;
  mergeStateStatus?: string;
  reviewDecision?: string | null;
  statusCheckRollup?: GhRollupItem[] | null;
  autoMergeRequest?: GhAutoMergeRequest | null;
  mergedAt?: string | null;
  closedAt?: string | null;
  updatedAt?: string;
  reviews?: GhReview[] | null;
  headCommittedAt?: string;
  commits?: Array<{ committedDate?: string }>;
  unresolvedThreads?: number;
  lastUnresolvedCommentAt?: string;
  lastInlineCommentAt?: string;
  checksError?: string;
}

export type Outcome = 'passed' | 'failed' | 'pending' | 'unknown';
interface Check {
  key: string;
  name: string;
  conclusion: string;
  outcome: Outcome;
  detailsUrl?: string;
  required?: boolean;
}

const PASSED = new Set(['SUCCESS', 'NEUTRAL', 'SKIPPED']);
const PENDING = new Set(['', 'PENDING', 'EXPECTED', 'QUEUED', 'IN_PROGRESS', 'WAITING', 'REQUESTED']);
const FAILED = new Set(['FAILURE', 'TIMED_OUT', 'ACTION_REQUIRED', 'STARTUP_FAILURE', 'ERROR']);

export interface LatestCheckOutcome {
  name: string;
  outcome: Outcome;
  required?: boolean;
}

export function latestCheckOutcomes(rollup: GhRollupItem[] | null | undefined): LatestCheckOutcome[] {
  return normalizeChecks(rollup).map((c) => ({ name: c.name, outcome: c.outcome, ...(c.required !== undefined ? { required: c.required } : {}) }));
}

const GITHUB_UNSET_TIME = /^0001-01-01T/;
const QUEUED_RUN_IS_NEWEST = '9999-12-31T23:59:59Z';

function recordedTime(at: string | undefined): string | undefined {
  return at && !GITHUB_UNSET_TIME.test(at) ? at : undefined;
}

function normalizeChecks(rollup: GhRollupItem[] | null | undefined): Check[] {
  const latest = new Map<string, { check: Check; at: string; startedAt: string; index: number }>();
  for (const [index, c] of (rollup ?? []).entries()) {
    const name = c.name ?? c.context ?? '?';
    const key = [name, c.app?.slug ?? c.app?.name ?? '', c.workflowName ?? ''].join('\0');
    const statusContextStateIsVerdict = c.__typename === 'StatusContext' || (c.conclusion === undefined && c.state !== undefined);
    const checkRunStillRunning = c.status && c.status !== 'COMPLETED';
    const conclusion = (
      statusContextStateIsVerdict
        ? (c.state ?? '')
        : checkRunStillRunning
          ? ''
          : (c.conclusion ?? '')
    ).toUpperCase();
    const outcome: Outcome = PENDING.has(conclusion)
      ? 'pending'
      : PASSED.has(conclusion)
        ? 'passed'
        : FAILED.has(conclusion)
          ? 'failed'
          : 'unknown';
    const startedAt = recordedTime(c.startedAt) ?? recordedTime(c.createdAt) ?? (outcome === 'pending' ? QUEUED_RUN_IS_NEWEST : '');
    const at = recordedTime(c.completedAt) ?? startedAt;
    const old = latest.get(key);
    if (!old || at > old.at || (at === old.at && (startedAt > old.startedAt || (startedAt === old.startedAt && index > old.index)))) {
      latest.set(key, {
        check: {
          key, name, conclusion: outcome === 'pending' ? '' : conclusion, outcome, detailsUrl: c.detailsUrl ?? c.targetUrl,
          ...(c.isRequired !== undefined ? { required: c.isRequired } : {}),
        },
        at,
        startedAt,
        index,
      });
    }
  }
  return [...latest.values()].map((v) => v.check).sort((a, b) => a.name.localeCompare(b.name));
}

export type PrStandingKind = Extract<AttentionKind, `pr:${string}`>;

export interface PrRepair {
  headSha: string;
  kind: 'conflict' | 'checks' | 'review';
  attempts: number;
  maxAttempts?: number;
  status: 'repairing' | 'gave-up' | 'blocked' | 'waiting';
  reason?: string;
  alerted?: boolean;
  stoppedAt?: string;
  heldBy?: string;
  until?: string;
  dispatchId?: string;
  fromHeadSha?: string;
  checks?: string[];
  observationsAtRepair?: number;
  startedAt?: string;
  by?: string;
}

export interface PrEvidence {
  isCrossRepository?: boolean;
  discoveryPending?: boolean;
  url: string;
  number: number;
  title?: string;
  author?: string;
  state: string;
  draft: boolean;
  reviewDecision: string;
  mergeStateStatus: string;
  headSha: string;
  headCommittedAt?: string;
  baseRefName?: string;
  baseSha?: string;
  headRefName?: string;
  checks: { total: number; passed: number; failed: number; pending: number; unknown?: 'no permission' | 'latest run' };
  failingChecks?: Array<{ name: string; detailsUrl?: string }>;
  repair?: PrRepair;
  review?: PrReview;
  observedAt: string;
  openedAt?: string;
  standingSince?: Partial<Record<PrStandingKind, string>>;
  updatedAt?: string;
  mergedAt?: string;
  closedAt?: string;
  autoMerge?: PrAutoMerge;
  mergeQueue?: { enabled: boolean; pullRequestId: string; entry: MergeQueueEntry | null };
}

export interface GhAutoMergeRequest {
  enabledAt?: string;
  enabledBy?: { login?: string } | null;
  mergeMethod?: string;
}

export interface PrAutoMerge {
  enabledAt?: string;
  enabledBy?: string;
  method?: string;
}

function prAutoMerge(request: GhAutoMergeRequest): PrAutoMerge {
  return {
    ...(request.enabledAt ? { enabledAt: request.enabledAt } : {}),
    ...(request.enabledBy?.login ? { enabledBy: request.enabledBy.login } : {}),
    ...(request.mergeMethod ? { method: request.mergeMethod } : {}),
  };
}

const PR_LABEL_MAX = 48;

export function cutPrTitle(title: string | undefined, max = 60): string {
  const chars = Array.from((title ?? '').replace(/\p{Cc}/gu, ' ').replace(/\s+/g, ' ').trim());
  return chars.length <= max ? chars.join('') : `${chars.slice(0, max - 1).join('').trimEnd()}…`;
}

export function prLabel(pr: Pick<PrEvidence, 'number' | 'title'>): string {
  const title = cutPrTitle(pr.title, PR_LABEL_MAX);
  return title ? `#${pr.number} ${title}` : `#${pr.number}`;
}

export function prNote(pr: Pick<PrEvidence, 'number' | 'title'>, state: string): string {
  const label = prLabel(pr);
  return `${label}${pr.title?.trim() ? ' ·' : ''} ${state}`;
}

export function prKeyLabel(key: string, title: string | undefined): string {
  const cut = cutPrTitle(title, PR_LABEL_MAX);
  return cut ? `${key} ${cut}` : key;
}

export function prStandingKinds(pr: PrEvidence, settle?: { readySettleSecs: number; now: number }): PrStandingKind[] {
  if (pr.state !== 'OPEN') return [];
  const out: PrStandingKind[] = [];
  const { failed, pending, total } = pr.checks;
  if (pr.draft) out.push('pr:draft');
  const review = (pr.review?.unresolvedThreads ?? 0) > 0 || pr.review?.changesRequested === true;
  if (review) out.push('pr:review');
  if (failed > 0) out.push('pr:checks');
  if (isConflicting(pr.mergeStateStatus)) out.push('pr:conflict');
  if (
    !pr.discoveryPending &&
    !pr.checks.unknown &&
    !pr.draft &&
    !review &&
    isMergeable(pr.mergeStateStatus) &&
    failed === 0 &&
    pending === 0 &&
    (pr.reviewDecision === 'APPROVED' || total > 0)
  ) {
    const since = Date.parse(pr.standingSince?.['pr:ready'] ?? pr.observedAt);
    if (!settle || settle.readySettleSecs === 0 || settle.now >= since + settle.readySettleSecs * 1000) out.push('pr:ready');
  }
  return out;
}

export interface ReviewerVerdict {
  login: string;
  state: string;
  submittedAt?: string;
  lastReviewAt?: string;
}

export interface ReviewWaitState {
  reviewers: string[];
  requestedChangesHandledAt: string;
}

export function reviewWaitState(pr: Pick<PrEvidence, 'headCommittedAt' | 'review'>): ReviewWaitState | undefined {
  const headAt = Date.parse(pr.headCommittedAt ?? '');
  if (!Number.isFinite(headAt) || !pr.review?.changesRequested) return undefined;
  const requested = pr.review.latestReviews?.filter((review) => review.state === 'CHANGES_REQUESTED') ?? [];
  if (!requested.length || requested.some((review) => !(Date.parse(review.submittedAt ?? '') < headAt) ||
    Date.parse(review.lastReviewAt ?? review.submittedAt ?? '') >= headAt)) return undefined;
  if ((pr.review.unresolvedThreads ?? 0) > 0 && !(Date.parse(pr.review.lastUnresolvedCommentAt ?? '') < headAt)) return undefined;
  return { reviewers: requested.map((review) => review.login), requestedChangesHandledAt: pr.headCommittedAt! };
}

export interface PrReview {
  latestReviews?: ReviewerVerdict[];
  lastUnresolvedCommentAt?: string;
  unresolvedThreads?: number;
  changesRequested: boolean;
  lastReviewAt?: string;
  lastChangesRequestedAt?: string;
  lastInlineCommentAt?: string;
  lastApprovalAt?: string;
}

export function prReview(view: GhPrView): PrReview {
  const latest = new Map<string, ReviewerVerdict>();
  let lastReviewAt: string | undefined;
  let lastApprovalAt: string | undefined;
  let lastChangesRequestedAt: string | undefined;
  const reviews = [...(view.reviews ?? [])].sort((a, b) => (a.submittedAt ?? '').localeCompare(b.submittedAt ?? ''));
  for (const r of reviews) {
    if (r.submittedAt && (!lastReviewAt || r.submittedAt > lastReviewAt)) lastReviewAt = r.submittedAt;
    const state = (r.state ?? '').toUpperCase();
    if (state === 'CHANGES_REQUESTED' && r.submittedAt) lastChangesRequestedAt = r.submittedAt;
    if (state === 'APPROVED' && r.submittedAt && (!lastApprovalAt || r.submittedAt > lastApprovalAt)) lastApprovalAt = r.submittedAt;
    const login = r.author?.login ?? '?';
    const previous = latest.get(login.toLowerCase());
    if (state === 'APPROVED' || state === 'CHANGES_REQUESTED' || state === 'DISMISSED') {
      latest.set(login.toLowerCase(), { login, state, submittedAt: r.submittedAt, lastReviewAt: r.submittedAt });
    } else if (previous && r.submittedAt) previous.lastReviewAt = r.submittedAt;
  }
  const changesRequested = view.reviewDecision === 'CHANGES_REQUESTED' || [...latest.values()].some((review) => review.state === 'CHANGES_REQUESTED');
  return {
    ...(view.unresolvedThreads !== undefined ? { unresolvedThreads: view.unresolvedThreads } : {}),
    changesRequested,
    latestReviews: [...latest.values()],
    ...(view.lastUnresolvedCommentAt ? { lastUnresolvedCommentAt: view.lastUnresolvedCommentAt } : {}),
    ...(lastReviewAt ? { lastReviewAt } : {}),
    ...(lastApprovalAt ? { lastApprovalAt } : {}),
    ...(lastChangesRequestedAt ? { lastChangesRequestedAt } : {}),
    ...(view.lastInlineCommentAt ? { lastInlineCommentAt: view.lastInlineCommentAt } : {}),
  };
}

export function prEvidence(ref: PrRef, view: GhPrView, observedAt: string): PrEvidence {
  const checks = normalizeChecks(view.statusCheckRollup);
  const count = (o: Outcome) => checks.filter((c) => c.outcome === o).length;
  return {
    url: ref.url,
    number: ref.number,
    ...(view.title ? { title: view.title } : {}),
    ...(view.author?.login ? { author: view.author.login } : {}),
    state: view.state,
    ...(view.isCrossRepository !== undefined ? { isCrossRepository: view.isCrossRepository } : {}),
    draft: view.isDraft,
    reviewDecision: view.reviewDecision ?? '',
    mergeStateStatus: view.mergeStateStatus ?? '',
    headSha: view.headRefOid,
    ...(view.id && typeof view.isMergeQueueEnabled === 'boolean' ? { mergeQueue: { enabled: view.isMergeQueueEnabled, pullRequestId: view.id, entry: view.mergeQueueEntry ?? null } } : {}),
    headCommittedAt: view.headCommittedAt ?? view.commits?.at(-1)?.committedDate,
    ...(view.baseRefName ? { baseRefName: view.baseRefName } : {}),
    ...(view.baseRefOid ? { baseSha: view.baseRefOid } : {}),
    ...(view.headRefName ? { headRefName: view.headRefName } : {}),
    checks: {
      total: checks.length,
      passed: count('passed'),
      failed: count('failed'),
      pending: count('pending'),
      ...(view.checksError ? { unknown: 'no permission' as const } : count('unknown') > 0 ? { unknown: 'latest run' as const } : {}),
    },
    ...(count('failed') > 0
      ? {
          failingChecks: checks
            .filter((c) => c.outcome === 'failed')
            .map((c) => ({ name: c.name, ...(c.detailsUrl ? { detailsUrl: c.detailsUrl } : {}) })),
        }
      : {}),
    review: prReview(view),
    observedAt: view.fetchedAt ?? observedAt,
    ...(view.createdAt ? { openedAt: view.createdAt } : {}),
    ...(view.updatedAt ? { updatedAt: view.updatedAt } : {}),
    ...(view.mergedAt ? { mergedAt: view.mergedAt } : {}),
    ...(view.closedAt ? { closedAt: view.closedAt } : {}),
    ...(view.autoMergeRequest !== undefined ? { autoMerge: view.autoMergeRequest ? prAutoMerge(view.autoMergeRequest) : undefined } : {}),
  };
}

interface Observed {
  h: string;
  s: string;
  d: boolean;
  r: string;
  m: string;
  c: Record<string, string>;
}

function encodeCursor(o: Observed): string {
  return Buffer.from(JSON.stringify(o)).toString('base64url');
}
function decodeCursor(cursor: string | undefined): Observed | undefined {
  if (!cursor || cursor === '0') return undefined;
  try {
    const o = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as Observed;
    return typeof o.h === 'string' && typeof o.c === 'object' ? o : undefined;
  } catch {
    return undefined;
  }
}

export type PrEventKind = 'check-completed' | 'review-decision' | 'merge-state' | 'draft' | 'merged' | 'closed';

export interface PrEvent {
  seq: string;
  kind: PrEventKind;
  summary: string;
  pr: string;
  url: string;
  headSha: string;
  name?: string;
  conclusion?: string;
  detailsUrl?: string;
  value?: string | boolean;
  notice: boolean;
}

export function isFailingConclusion(conclusion: string | undefined): boolean {
  return FAILED.has((conclusion ?? '').toUpperCase());
}

export function derivePrEvents(
  ref: PrRef,
  view: GhPrView,
  cursor: string | undefined,
): { cursor: string; events: PrEvent[]; done: boolean } {
  const prev = decodeCursor(cursor);
  const checks = normalizeChecks(view.statusCheckRollup);
  const now: Observed = {
    h: view.headRefOid,
    s: view.state,
    d: view.isDraft,
    r: view.reviewDecision ?? '',
    m: view.mergeStateStatus ?? '',
    c: Object.fromEntries(checks.map((c) => [c.key, c.conclusion])),
  };
  const next = encodeCursor(now);
  const epoch = createHash('sha1')
    .update(cursor ?? '0')
    .digest('hex')
    .slice(0, 10);
  const sha7 = view.headRefOid.slice(0, 7);
  const base = { pr: ref.key, url: ref.url, headSha: view.headRefOid };
  const titled = prKeyLabel(ref.key, view.title);
  const named = titled === ref.key ? ref.key : `${titled}:`;
  const events: PrEvent[] = [];
  const push = (kind: PrEventKind, detail: string, summary: string, extra: Partial<PrEvent>, notice: boolean) =>
    events.push({ seq: `${epoch}:${kind}:${detail}`, kind, summary: `${named} ${summary}`, ...base, ...extra, notice });

  const done = now.s === 'MERGED' || now.s === 'CLOSED';
  if (prev === undefined && done) return { cursor: next, events, done };

  const sameHead = prev !== undefined && prev.h === now.h;
  for (const c of prev === undefined || done ? [] : checks) {
    if (c.outcome === 'pending' || c.outcome === 'unknown') continue;
    if (sameHead && (prev!.c[c.key] ?? prev!.c[c.name]) === c.conclusion) continue;
    const failed = c.outcome === 'failed';
    push(
      'check-completed',
      `${c.key}:${c.conclusion}`,
      `check ${c.name} ${c.conclusion} at ${sha7}${c.detailsUrl ? ` — ${c.detailsUrl}` : ''}`,
      { name: c.name, conclusion: c.conclusion, detailsUrl: c.detailsUrl },
      !failed,
    );
  }
  if (!done && now.r !== '' && (prev === undefined || prev.r !== now.r)) {
    push('review-decision', now.r, `review decision ${now.r} at ${sha7}`, { value: now.r }, false);
  }
  if (prev !== undefined && prev.m !== now.m && now.s === 'OPEN') {
    push('merge-state', now.m, `merge state ${now.m || 'unknown'}`, { value: now.m }, true);
  }
  if (prev !== undefined && prev.d !== now.d) {
    push('draft', String(now.d), now.d ? 'converted to draft' : 'ready for review', { value: now.d }, true);
  }
  if (done && prev!.s !== now.s) {
    if (now.s === 'MERGED') push('merged', 'merged', `merged at ${sha7}`, {}, true);
    else push('closed', 'closed', 'closed without merge', {}, true);
  }
  return { cursor: next, events, done };
}

export function ghPrView(ref: PrRef): GhPrView {
  return cachedPrView(ref) ?? ghPrViewDirect(ref);
}

export function ghPrViewDirect(ref: PrRef): GhPrView {
  const view1 = (fields: string) =>
    spawnSync('gh', ['pr', 'view', String(ref.number), '--repo', `${ref.owner}/${ref.repo}`, '--json', fields], {
      encoding: 'utf8',
      timeout: 60_000,
    });
  const reason = (r: ReturnType<typeof view1>) => firstMeaningfulLine(r.stderr) ?? `gh exited ${r.status}`;
  const unknownBase = (r: ReturnType<typeof view1>) => r.status !== 0 && /unknown json field.*baseRefOid/i.test(r.stderr ?? '');
  const withoutBase = (fields: string) => fields.split(',').filter((f) => f !== 'baseRefOid').join(',');
  let fields = PR_VIEW_FIELDS;
  let res = view1(fields);
  if (unknownBase(res)) res = view1((fields = withoutBase(fields)));
  if (res.error) throw new Error(`gh: ${res.error.message}`);
  let checksError: string | undefined;
  if (res.status !== 0 && FORBIDDEN.test(res.stderr ?? '')) {
    checksError = reason(res);
    const retry = view1(fields === PR_VIEW_FIELDS ? PR_VIEW_FIELDS_NO_CHECKS : withoutBase(PR_VIEW_FIELDS_NO_CHECKS));
    if (retry.error) throw new Error(`gh: ${retry.error.message}`);
    if (retry.status !== 0) {
      throw new Error(FORBIDDEN.test(retry.stderr ?? '') ? `${reason(retry)} (fails even without check results)` : reason(retry));
    }
    res = retry;
  }
  if (res.status !== 0) throw new Error(reason(res));
  const view = JSON.parse(res.stdout) as GhPrView;
  if (checksError) view.checksError = checksError;
  if (view.state === 'OPEN') {
    view.headCommittedAt = view.commits?.at(-1)?.committedDate;
    const review = ghReviewThreadState(ref, view.author?.login);
    if (review) {
      view.unresolvedThreads = review.unresolvedThreads;
      view.lastInlineCommentAt = review.lastInlineCommentAt;
      view.lastUnresolvedCommentAt = review.lastUnresolvedCommentAt;
    }
  }
  view.fetchedAt = new Date().toISOString();
  return view;
}

export function ghPrTitle(ref: PrRef): string {
  const res = spawnSync('gh', ['pr', 'view', String(ref.number), '--repo', `${ref.owner}/${ref.repo}`, '--json', 'title'], {
    encoding: 'utf8',
    timeout: 60_000,
  });
  if (res.error) throw new Error(`gh: ${res.error.message}`);
  if (res.status !== 0) throw new Error(firstMeaningfulLine(res.stderr) ?? `gh exited ${res.status}`);
  const title = (JSON.parse(res.stdout) as { title?: unknown }).title;
  if (typeof title !== 'string') throw new Error('gh returned no title');
  return title;
}

export function ghLatestInlineCommentAt(ref: PrRef, author?: string): string | undefined {
  const res = spawnSync('gh', ['api', `repos/${ref.owner}/${ref.repo}/pulls/${ref.number}/comments?per_page=100`, '--paginate', '--jq',
    `.[] | select(.user.login != ${JSON.stringify(author ?? '')}) | .created_at`], { encoding: 'utf8', timeout: 60_000 });
  if (res.error || res.status !== 0) return undefined;
  return res.stdout.trim().split(/\s+/).filter((at) => Number.isFinite(Date.parse(at))).sort().at(-1);
}

const THREADS_QUERY =
  'query($owner:String!,$repo:String!,$n:Int!){repository(owner:$owner,name:$repo){pullRequest(number:$n){reviewThreads(first:100){nodes{isResolved comments(last:10){nodes{createdAt author{login}} pageInfo{hasPreviousPage}}} pageInfo{hasNextPage}}}}}';

export function ghUnresolvedThreads(ref: PrRef): number | undefined {
  return ghReviewThreadState(ref)?.unresolvedThreads;
}

function ghReviewThreadState(ref: PrRef, author?: string): { unresolvedThreads: number; lastInlineCommentAt?: string; lastUnresolvedCommentAt?: string } | undefined {
  const res = spawnSync(
    'gh',
    ['api', 'graphql', '-f', `query=${THREADS_QUERY}`, '-f', `owner=${ref.owner}`, '-f', `repo=${ref.repo}`, '-F', `n=${ref.number}`],
    { encoding: 'utf8', timeout: 60_000 },
  );
  if (res.error || res.status !== 0) return undefined;
  const unresolvedThreads = parseUnresolvedThreads(res.stdout);
  if (unresolvedThreads === undefined) return undefined;
  const threads = JSON.parse(res.stdout).data.repository.pullRequest.reviewThreads as {
    nodes: Array<{ isResolved?: boolean; comments?: { nodes?: Array<{ createdAt: string; author?: { login?: string } }>; pageInfo?: { hasPreviousPage?: boolean } } }>;
    pageInfo?: { hasNextPage?: boolean };
  };
  const incomplete = threads.pageInfo?.hasNextPage || threads.nodes.some((t) => t.comments?.pageInfo?.hasPreviousPage);
  const lastInlineCommentAt = incomplete ? ghLatestInlineCommentAt(ref, author) : threads.nodes.flatMap((t) => t.comments?.nodes ?? [])
    .filter((c) => !author || c.author?.login !== author).map((c) => c.createdAt).sort().at(-1);
  const lastUnresolvedCommentAt = incomplete ? undefined : threads.nodes.filter((t) => !t.isResolved).flatMap((t) => t.comments?.nodes ?? [])
    .filter((c) => !author || c.author?.login !== author).map((c) => c.createdAt).sort().at(-1);
  return { unresolvedThreads, lastInlineCommentAt, lastUnresolvedCommentAt };
}

export function parseUnresolvedThreads(stdout: string): number | undefined {
  try {
    const nodes = (
      JSON.parse(stdout) as {
        data?: { repository?: { pullRequest?: { reviewThreads?: { nodes?: Array<{ isResolved?: boolean }> } } } };
      }
    ).data?.repository?.pullRequest?.reviewThreads?.nodes;
    return Array.isArray(nodes) ? nodes.filter((t) => t.isResolved === false).length : undefined;
  } catch {
    return undefined;
  }
}

export const MERGEABLE_STATES: ReadonlySet<string> = new Set(['CLEAN', 'HAS_HOOKS', 'UNSTABLE']);

export function isMergeable(mergeStateStatus: string | undefined): boolean {
  return MERGEABLE_STATES.has((mergeStateStatus ?? '').toUpperCase());
}

export function isConflicting(mergeStateStatus: string | undefined): boolean {
  return (mergeStateStatus ?? '').toUpperCase() === 'DIRTY';
}

export interface PrBadge {
  text: string;
  tone: 'ok' | 'warn' | 'bad' | 'dim';
  state: 'open' | 'draft' | 'merged' | 'closed';
  merge?: 'conflicts' | 'behind';
}

export function prBadge(pr: PrEvidence): PrBadge {
  if (pr.state === 'MERGED') return { text: 'merged', tone: 'ok', state: 'merged' };
  if (pr.state === 'CLOSED') return { text: 'closed', tone: 'bad', state: 'closed' };
  if (pr.repair?.status === 'repairing' && pr.repair.headSha === pr.headSha) {
    const { kind, attempts, maxAttempts } = pr.repair;
    return { text: `repairing: ${kind} (attempt ${attempts} of ${maxAttempts ?? 2})`, tone: 'warn', state: 'open' };
  }
  const badge = openBadge(pr);
  if (pr.repair?.status === 'waiting' && pr.repair.headSha === pr.headSha && badge.state === 'open' && pr.repair.heldBy !== 'reviewer') {
    return { ...badge, text: `${badge.text} · repair waits: ${pr.repair.heldBy ?? 'held'}` };
  }
  return badge;
}

function openBadge(pr: PrEvidence): PrBadge {
  const { total, failed, pending, passed } = pr.checks;
  const merge = (pr.mergeStateStatus ?? '').toUpperCase();
  if (pr.draft) return { text: 'draft', tone: 'dim', state: 'draft' };
  if (merge === 'DIRTY') return { text: 'conflicts', tone: 'bad', state: 'open', merge: 'conflicts' };
  if (failed > 0) return { text: `checks ${failed}/${total} failed`, tone: 'bad', state: 'open' };
  const reviewWait = reviewWaitState(pr);
  if (reviewWait) return { text: `waiting on ${reviewWait.reviewers.join(', ')}`, tone: 'warn', state: 'open' };
  if (pr.reviewDecision === 'CHANGES_REQUESTED' || pr.review?.changesRequested)
    return { text: 'changes requested', tone: 'bad', state: 'open' };
  const threads = pr.review?.unresolvedThreads ?? 0;
  if (threads > 0) return { text: `${threads} unresolved`, tone: 'warn', state: 'open' };
  if (pr.checks.unknown) return { text: 'checks unknown', tone: 'warn', state: 'open' };
  if (pending > 0) return { text: `checks ${passed}/${total}`, tone: 'warn', state: 'open' };
  if (merge === 'BEHIND') return { text: 'behind', tone: 'dim', state: 'open', merge: 'behind' };
  if (pr.reviewDecision === 'REVIEW_REQUIRED') return { text: 'review', tone: 'warn', state: 'open' };
  if (MERGEABLE_STATES.has(merge)) return { text: 'green', tone: 'ok', state: 'open' };
  if (merge === 'BLOCKED') return { text: 'blocked', tone: 'warn', state: 'open' };
  return { text: 'merge unknown', tone: 'dim', state: 'open' };
}

export function prFixBrief(ref: PrRef): string {
  return `The pull request ${ref.url} (${ref.key}) needs work:

{summaries}

For a failed check: read its log (the details URL above, or \`gh run view\`), reproduce locally, fix it, and push to the PR's existing branch at the head sha named above — do not open a new PR.
If a failed check cannot pass until a person approves the change, do not try to fix it: name it with \`--human-gate "<check name>"\` on your report, once per check.
For a review decision: read the review with \`gh pr view ${ref.number} --repo ${ref.owner}/${ref.repo} --comments\`, address it, and push to the same branch. ${markRepliesRule()}
Then report done with the same PR: \`lobstah report <id> done "<note>" --pr ${ref.url}\`.

Raw events:
{events}`;
}
