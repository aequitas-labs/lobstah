import { createHash, randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import {
  classifyGhError,
  recordReviewSuccess,
  recordReviewIntakeSuccess,
  cancelQueued,
  reviewAutomationCutoff,
  reviewCanPublish,
  reviewHeldOnDecisions,
  reviewRefreshPolicy,
  reviewDraftFingerprint,
  dispatchWasCancelled,
  backendScopes,
  enqueue,
  firstMeaningfulLine,
  githubBlockedUntil,
  lastEventAt,
  latestRound,
  markReviewPosted,
  isReviewBot,
  reviewAsker,
  listReviews,
  loadConfig,
  observeReviewRequest,
  readRoundDraft,
  readReview,
  reviewKey,
  readStatusLog,
  reconcile,
  recordGitHubRateLimit,
  recordGitHubResponse,
  requestCancel,
  reviewBrief,
  reviewDraftCoversHead,
  acknowledgeReview,
  refreshReviewNotifications,
  reviewCheckoutDir,
  reviewRoundDir,
  reviewSettings,
  splitGitHubResponse,
  withBriefHooks,
  withdrawUnseenReviews,
  writeReview,
  carryReviewDecisionAnswers,
  unansweredReviewDecisions,
  newReviewRound,
  NEW_ROUND_REFUSAL,
  fixedReviewThreads,
  threadsToRecheck,
  UNFINISHED_TESTS_FILE,
  confirmedResolvedThreads,
  unaddressedResolvedThreads,
  sameGithubLogin,
  reviewOptInFor,
  sameReviewOptIn,
  forgetWithdrawnMutedRequests,
  recordReviewIntake,
  publishFailed,
  publishRetryDue,
  reviewStorageProblems,
  reviewDir,
  reviewDependencyReady,
  recordReviewDependencyFailure,
  clearReviewDependencyFailure,
} from '@lobstah/core';
import { duringPickOperation } from '../pick-health.js';
import type { IgnoredReviewRequest, ReviewItem, ReviewOptInIdentity, ReviewRound, ReviewThread, ReviewThreadCall, ReviewVerdict } from '@lobstah/core';
import { githubRepoFromOrigin, loadPickupConfig } from '../config.js';
import { dispatchLane } from './report.js';
import { dailyCapReason, NO_CHECKOUT_REASON, requestedBeforeActivationReason, skipReason } from '../review-intake-holds.js';
import { dismissReviewRound, postReview, postUnchangedNotice, redraftReviewRound, reviewFailureLogText, settleStagedReview, stageReview, syncHeldDecisionNotice, syncReviewHolds } from '../reviews-post.js';
import { claimReviewDocs, publishReviewDocs, reviewScope, runReviewRequests } from '../reviews-wharf.js';
import type { ReviewWharfOptions } from '../reviews-wharf.js';
import type { FetchLike } from '../reviews-post.js';
import { reapproveBaseUpdate, verifiedBaseUpdate } from '../reviews-reapprove.js';
import { notifyReview } from '../review-notify.js';
import type { ReviewNotifyEvent, ReviewNotifyOptions } from '../review-notify.js';
import { currentReviewDiffId, reviewDiffId } from '../reviews-diff.js';
import { readReviewIntakeProgress, writeReviewIntakeProgress } from '../reviews-intake.js';

import { publishReviewFleetHolds } from '../review-fleet-holds.js';

const PRS_PER_GRAPHQL_BATCH = 50;
const REQUEST_HISTORY_PAGES_PER_CYCLE = 5;

function threadReplySnapshotFields(threadCount: number): string {
  return `reviewThreads(first: ${Math.max(1, Math.min(100, threadCount))}) {
  totalCount
  pageInfo { hasNextPage }
  nodes {
    comments(first: 1) { nodes { author { login } } }
    latest: comments(last: 1) { nodes { id createdAt } }
  }
}`;
}

interface ThreadReplySnapshot {
  totalCount: number;
  pageInfo: { hasNextPage: boolean };
  nodes: Array<{
    comments: { nodes: Array<{ author: { login: string } | null }> };
    latest: { nodes: Array<{ id: string; createdAt: string }> };
  }>;
}

const REQUEST_EVENT_FIELDS = `nodes { ... on ReviewRequestedEvent { id createdAt actor { __typename login avatarUrl ... on User { name } } requestedReviewer { __typename ... on User { login } ... on Team { combinedSlug } } } }`;
const REQUEST_HISTORY_FIELDS = `pageInfo { hasPreviousPage startCursor } ${REQUEST_EVENT_FIELDS}`;
const REVIEW_PR_FIELDS = `number url title isDraft headRefOid baseRefOid headRefName baseRefName isCrossRepository
  author { login avatarUrl ... on User { name } }
  repository { nameWithOwner }
  labels(first: 20) { nodes { name } }
  reviews(last: 100, author: $identity, states: [APPROVED, CHANGES_REQUESTED, COMMENTED]) {
    nodes { databaseId state submittedAt commit { oid } }
  }`;

export const REVIEW_SEARCH = `query($q: String!, $identity: String!, $cursor: String) {
  rateLimit { cost }
  search(query: $q, type: ISSUE, first: 50, after: $cursor) {
    issueCount
    pageInfo { hasNextPage endCursor }
    nodes {
      ... on PullRequest {
        ${REVIEW_PR_FIELDS}
        timelineItems(itemTypes: [REVIEW_REQUESTED_EVENT], last: 20) { ${REQUEST_HISTORY_FIELDS} }
      }
    }
  }
}`;

const REVIEW_REQUEST_HISTORY = `query($owner: String!, $repo: String!, $number: Int!, $identity: String!, $before: String!) {
  rateLimit { cost }
  repository(owner: $owner, name: $repo) { pullRequest(number: $number) {
    ${REVIEW_PR_FIELDS}
    state
    reviewRequests(first: 100) { nodes { requestedReviewer { __typename ... on User { login } ... on Team { combinedSlug } } } }
    latestRequests: timelineItems(itemTypes: [REVIEW_REQUESTED_EVENT], last: 20) { ${REQUEST_EVENT_FIELDS} }
    timelineItems(itemTypes: [REVIEW_REQUESTED_EVENT], last: 20, before: $before) { ${REQUEST_HISTORY_FIELDS} }
  } }
}`;

export function reviewSearchQuery(optIn: ReviewOptInIdentity): string {
  const requested = optIn.kind === 'team' ? `team-review-requested:${optIn.combinedSlug}` : `user-review-requested:${optIn.login}`;
  return `is:pr is:open ${requested} archived:false sort:created-asc`;
}

type RequestedReviewer = { __typename?: string; login?: string; combinedSlug?: string };

interface ReviewRequestEvent {
  id?: string;
  createdAt?: string;
  actor?: { __typename?: string; login?: string; name?: string; avatarUrl?: string } | null;
  requestedReviewer?: RequestedReviewer | null;
}

function requestsOptIn(reviewer: RequestedReviewer | null | undefined, optIn: ReviewOptInIdentity): boolean {
  if (optIn.kind === 'team') return reviewer?.__typename === 'Team' && reviewer.combinedSlug?.toLowerCase() === optIn.combinedSlug;
  return reviewer?.__typename === 'User' && reviewer.login?.toLowerCase() === optIn.login;
}

interface SearchPr {
  headRefName?: string;
  baseRefName?: string;
  isCrossRepository?: boolean;
  number?: number;
  url?: string;
  title?: string;
  isDraft?: boolean;
  headRefOid?: string;
  baseRefOid?: string;
  author?: { login?: string; name?: string; avatarUrl?: string } | null;
  repository?: { nameWithOwner?: string };
  labels?: { nodes?: Array<{ name?: string }> };
  reviews?: { nodes?: SubmittedReview[] };
  latestRequests?: SearchPr['timelineItems'];
  timelineItems?: {
    pageInfo?: { hasPreviousPage: boolean; startCursor: string | null };
    nodes?: ReviewRequestEvent[];
  };
}

interface SubmittedReview {
  databaseId: number;
  state: 'APPROVED' | 'CHANGES_REQUESTED' | 'COMMENTED';
  submittedAt: string;
  commit: { oid: string } | null;
}

interface ReviewPrSnapshot {
  state: NonNullable<ReviewItem['pr']['state']>;
  headRefOid?: string; baseRefOid?: string; isDraft?: boolean;
  headRefName?: string; baseRefName?: string; isCrossRepository?: boolean;
  reviews?: SearchPr['reviews'];
  reviewThreads?: ThreadReplySnapshot;
  reviewRequests?: { nodes?: Array<{ requestedReviewer?: RequestedReviewer | null }> };
}

type ReviewPrBatch = Record<string, { pullRequest?: ReviewPrSnapshot | null } | null>;

const SUBMITTED_VERDICTS: Record<SubmittedReview['state'], ReviewVerdict> = {
  APPROVED: 'approve',
  CHANGES_REQUESTED: 'request_changes',
  COMMENTED: 'comment',
};

export type GhGraphql = (
  body: { query: string; variables: Record<string, unknown> },
  token: string,
) => { status: number | null; stdout: string; stderr?: string; error?: Error };

const runGraphql: GhGraphql = (body, token) =>
  spawnSync('gh', ['api', 'graphql', '--include', '--input', '-'], {
    input: JSON.stringify(body),
    encoding: 'utf8',
    timeout: 90_000,
    maxBuffer: 32 * 1024 * 1024,
    windowsHide: true,
    env: { ...process.env, GH_TOKEN: token },
  });

function configuredRepos(): Map<string, string> {
  const out = new Map<string, string>();
  for (const [key, repo] of Object.entries(loadConfig().repos)) {
    const forge = repo.origin ? githubRepoFromOrigin(repo.origin) : undefined;
    if (forge && !out.has(forge.toLowerCase())) out.set(forge.toLowerCase(), key);
  }
  return out;
}

export async function reviewsLoop(
  identity: string,
  token: () => string,
  log: (m: string) => void = () => {},
  opts: { run?: GhGraphql; fetch?: FetchLike; now?: number; wharf?: ReviewWharfOptions; fleetHolds?: boolean; notify?: (event: ReviewNotifyEvent) => void; glassRunning?: () => Promise<boolean> } = {},
): Promise<void> {
  const cfg = loadConfig();
  reviewAutomationCutoff(cfg.reviews, undefined, opts.now ?? Date.now());
  if (!cfg.reviews.enabled) return;
  const now = opts.now ?? Date.now();
  const gh = { token, identity, ...(opts.fetch ? { fetch: opts.fetch } : {}), now, notify: opts.notify, log };
  const wharf = Object.values(cfg.grounds).some((g) => g.wharf);
  const w = { ...opts.wharf, now };
  if (!githubBlockedUntil(now)) {
    const found = await searchReviews(identity, token, log, opts.run ?? runGraphql, now, opts.fetch);
    if (found) {
      recordReviewSuccess('search', now);
      recordReviewIntakeSuccess(now);
      await settleGone(found, identity, gh, opts.run ?? runGraphql, log);
    }
  }
  await openAutomaticFollowupReviews(gh, log);
  if (wharf) await claimReviewDocs(log, w);
  await refreshReviewDrafts(gh, log);
  draftReviews(identity, log, now, undefined, { token, run: opts.run ?? runGraphql });
  if (!githubBlockedUntil(now)) await postOrStage(gh, log);
  if (!githubBlockedUntil(now)) await syncHeldDecisionNotices(gh, opts.glassRunning ?? glassAssumedRunning, log);
  if (!githubBlockedUntil(now)) reopenUnaddressedThreads(identity, { token, run: opts.run ?? runGraphql }, now, log);
  if (!githubBlockedUntil(now)) await postUnchangedNotices(gh, log);
  await refreshReviewDrafts(gh, log);
  if (!githubBlockedUntil(now)) await syncReviewHolds(identity, gh, log);
  for (const event of refreshReviewNotifications(now)) {
    const item = readReview(event.key);
    const held = item && reviewHeldOnDecisions(item);
    notifyReview(event.key, event.notification, event.kind, { notify: opts.notify, log }, undefined, held?.unanswered);
  }
  if (opts.fleetHolds) await publishReviewFleetHolds(identity, token, log, opts);
  if (wharf) {
    await runReviewRequests(log, { ...w, dismiss: (key) => dismissReviewRound(key, 'hosted', gh) });
    await publishReviewDocs(log, w);
  }
}

async function settleGone(found: { seen: Set<string>; inScope: (item: ReviewItem) => boolean }, identity: string, gh: { token: () => string; fetch?: FetchLike; now: number }, run: GhGraphql, log: (m: string) => void): Promise<void> {
  const toCheck = listReviews().filter((item) => (!found.seen.has(item.key) || latestRound(item)?.staged || item.rounds.some(round => round.postedAt)) && found.inScope(item) &&
    !['merged', 'closed'].includes(latestRound(item)?.state ?? ''));
  const confirmed = new Set<string>();
  const asked = new Set(found.seen);
  const teams: Array<{ item: ReviewItem; member: string }> = [];
  const reviews = loadConfig().reviews;
  for (let start = 0; start < toCheck.length; start += PRS_PER_GRAPHQL_BATCH) {
    if (githubBlockedUntil(gh.now)) break;
    const batch = toCheck.slice(start, start + PRS_PER_GRAPHQL_BATCH);
    const declarations = ['$identity: String!'];
    const fields: string[] = [];
    const variables: Record<string, unknown> = { identity };
    batch.forEach((item, index) => {
      declarations.push(`$owner${index}: String!`, `$repo${index}: String!`, `$number${index}: Int!`);
      Object.assign(variables, { [`owner${index}`]: item.pr.owner, [`repo${index}`]: item.pr.repo, [`number${index}`]: item.pr.number });
      fields.push(`pr${index}: repository(owner: $owner${index}, name: $repo${index}) { pullRequest(number: $number${index}) {
        state headRefOid baseRefOid isDraft headRefName baseRefName isCrossRepository reviews(last: 100, author: $identity, states: [APPROVED, CHANGES_REQUESTED, COMMENTED]) {
          nodes { databaseId state submittedAt commit { oid } }
        }
        ${item.rounds.some(round => round.postedAt) ? threadReplySnapshotFields(item.threadReplySnapshot?.threadCount ?? 1) : ''}
        reviewRequests(first: 100) { nodes { requestedReviewer { __typename ... on User { login } ... on Team { combinedSlug } } } }
      } }`);
    });
    const data = reviewQuery<ReviewPrBatch>(
      { query: `query(${declarations.join(', ')}) { rateLimit { cost } ${fields.join('\n')} }`, variables }, gh.token, run, gh.now, log, 'PR state check');
    if (!data) continue;
    for (const [index, item] of batch.entries()) {
      const pr = data[`pr${index}`]?.pullRequest;
      if (!pr || !['OPEN', 'MERGED', 'CLOSED'].includes(pr.state)) continue;
      confirmed.add(item.key);
      const reviewers = (pr.reviewRequests?.nodes ?? []).map((node) => node.requestedReviewer);
      const optIn = reviewOptInFor(reviews, identity, item.pr.repoKey);
      if (pr.state === 'OPEN' && reviewers.some((r) => requestsOptIn(r, optIn))) asked.add(item.key);
      else if (pr.state === 'OPEN' && optIn.kind === 'user' && reviewers.some((r) => r?.__typename === 'Team')) teams.push({ item, member: optIn.login });
      const observedPr = {
        ...item.pr, state: pr.state,
        ...(pr.headRefName !== undefined ? { headRefName: pr.headRefName } : {}),
        ...(pr.baseRefName !== undefined ? { baseRefName: pr.baseRefName } : {}),
        ...(pr.isCrossRepository !== undefined ? { isCrossRepository: pr.isCrossRepository } : {}),
      };
      if (JSON.stringify(item.pr) !== JSON.stringify(observedPr)) writeReview({ ...item, pr: observedPr, updatedAt: new Date(gh.now).toISOString() });
      settleSubmittedReview(item, pr.reviews);
      const submitted = [...(pr.reviews?.nodes ?? [])].sort((a, b) => a.submittedAt.localeCompare(b.submittedAt)).at(-1);
      if (pr.state === 'OPEN' && pr.headRefOid && pr.baseRefOid && submitted?.commit?.oid && submitted.commit.oid !== pr.headRefOid) {
        const fresh = readReview(item.key)!;
        const diffId = fresh.pr.headSha === pr.headRefOid && fresh.pr.baseSha === pr.baseRefOid ? fresh.pr.diffId : undefined;
        fresh.pr = { ...fresh.pr, headSha: pr.headRefOid, baseSha: pr.baseRefOid, diffId, draft: pr.isDraft };
        writeReview(fresh);
        await reapproveBaseUpdate(fresh, identity, { ...gh, log });
      }
      if (pr.state === 'OPEN') observeThreadReplies(readReview(item.key)!, pr, identity, gh.token, run, gh.now, log);
    }
  }
  for (const key of teamRequestsIncluding(teams, gh, run, log)) asked.add(key);
  for (const item of listReviews()) {
    const r = latestRound(item);
    if (!confirmed.has(item.key) || !r?.staged || !['drafted', 'stale', 'withdrawn'].includes(r.state) || item.pr.state !== 'OPEN') continue;
    const out = await settleStagedReview(item.key, gh);
    if (out === 'pending' && r.state === 'withdrawn') {
      const fresh = readReview(item.key)!;
      const round = latestRound(fresh)!;
      round.state = round.headSha === fresh.pr.headSha ? 'drafted' : 'stale';
      delete round.reason;
      writeReview(fresh);
    }
    if (out === 'posted') log(`${item.key}: review sent from the review tool`);
    if (out === 'deleted') log(`${item.key}: pending review deleted in the review tool; round dismissed`);
  }
  forgetWithdrawnMutedRequests(asked, item => confirmed.has(item.key), gh.now);
  for (const key of withdrawUnseenReviews(asked, (item) => confirmed.has(item.key), gh.now))
    log(`${key}: review request gone; round ${latestRound(readReview(key)!)!.state}`);
}

async function reviewDiffs(item: ReviewItem, base: string, head: string,
  gh: { token: () => string; fetch?: FetchLike; now: number }, log: (message: string) => void): Promise<{ previous?: string; current?: string }> {
  const round = latestRound(item)!;
  if (!reviewDependencyReady(item, 'comparison', gh.now)) return {};
  const repo = `${item.pr.owner}/${item.pr.repo}`;
  let failure: string | undefined;
  const onFailure = (cause: string) => { failure = cause; };
  const previous = currentReviewDiffId(round.diffId) ?? await reviewDiffId(repo, round.baseSha ?? base, round.headSha, { ...gh, log, onFailure });
  const current = item.pr.headSha === head && item.pr.baseSha === base ? currentReviewDiffId(item.pr.diffId) : undefined;
  const diffId = current ?? (round.headSha === head && (round.baseSha === undefined || round.baseSha === base) ? previous : undefined) ??
    await reviewDiffId(repo, base, head, { ...gh, log, onFailure });
  if (!previous || !diffId) recordReviewDependencyFailure(item, 'comparison', failure ?? 'The review diff could not be fingerprinted.', gh.now);
  else {
    round.diffId = previous;
    clearReviewDependencyFailure(item, 'comparison', gh.now);
  }
  return { previous, current: diffId };
}

async function openAutomaticFollowupReviews(gh: { token: () => string; fetch?: FetchLike; now: number }, log: (message: string) => void): Promise<void> {
  const reviews = loadConfig().reviews;
  for (const item of listReviews()) {
    if (githubBlockedUntil(gh.now)) break;
    const round = latestRound(item);
    const settings = reviewSettings(reviews, item.pr.repoKey);
    if (!round?.reReview || round.reReview.headSha !== item.pr.headSha || round.headSha === item.pr.headSha ||
        item.mutedAt || item.pr.state !== 'OPEN' || item.pr.draft || !item.pr.baseSha || (round.wharf && !round.wharf.mine) ||
        !settings.mode.startsWith('auto-')) continue;
    const { previous: previousDiffId, current: diffId } = await reviewDiffs(item, item.pr.baseSha, item.pr.headSha, gh, log);
    if (!previousDiffId || !diffId || githubBlockedUntil(gh.now)) continue;
    const followup = observeReviewRequest({
      pr: { ...item.pr, diffId },
      round: { id: `auto-review-${item.pr.headSha}`, requestedAt: new Date(gh.now).toISOString(), requestedAutomatically: true,
        ...(round.humanRequester ? { humanRequester: round.humanRequester } : {}) },
      previousDiff: { headSha: round.headSha, diffId: previousDiffId },
      ...(round.reason?.startsWith('skipped:') ? { skip: round.reason } : {}),
    }, gh.now);
    if (followup.opened) {
      const followupRound = latestRound(followup.item)!;
      followupRound.localRequest = true;
      if (settings.mode === 'auto-draft' && followupRound.unchanged) followupRound.unchanged.notice = 'off';
      writeReview(followup.item);
    }
  }
}

function teamRequestsIncluding(requests: Array<{ item: ReviewItem; member: string }>, gh: { token: () => string; now: number }, run: GhGraphql, log: (m: string) => void): string[] {
  const out: string[] = [];
  for (let start = 0; start < requests.length; start += PRS_PER_GRAPHQL_BATCH) {
    const batch = requests.slice(start, start + PRS_PER_GRAPHQL_BATCH);
    const declarations: string[] = [];
    const fields: string[] = [];
    const variables: Record<string, unknown> = {};
    batch.forEach(({ item, member }, index) => {
      declarations.push(`$owner${index}: String!`, `$repo${index}: String!`, `$number${index}: Int!`, `$member${index}: String!`);
      Object.assign(variables, { [`owner${index}`]: item.pr.owner, [`repo${index}`]: item.pr.repo, [`number${index}`]: item.pr.number, [`member${index}`]: member });
      fields.push(`pr${index}: repository(owner: $owner${index}, name: $repo${index}) { pullRequest(number: $number${index}) {
        reviewRequests(first: 100) { nodes { requestedReviewer { ... on Team { members(query: $member${index}, first: 10) { nodes { login } } } } } }
      } }`);
    });
    type TeamBatch = Record<string, { pullRequest?: { reviewRequests?: { nodes?: Array<{ requestedReviewer?: { members?: { nodes?: Array<{ login?: string }> } } | null }> } } | null } | null>;
    const data = githubBlockedUntil(gh.now) ? undefined : reviewQuery<TeamBatch>(
      { query: `query(${declarations.join(', ')}) { rateLimit { cost } ${fields.join('\n')} }`, variables }, gh.token, run, gh.now, log, 'team request check');
    for (const [index, { item, member }] of batch.entries()) {
      const teamRequests = data?.[`pr${index}`]?.pullRequest?.reviewRequests?.nodes;
      if (!teamRequests || teamRequests.some((request) => request.requestedReviewer?.members?.nodes?.some((m) => m.login?.toLowerCase() === member))) out.push(item.key);
    }
  }
  return out;
}

function observeThreadReplies(item: ReviewItem, pr: Pick<ReviewPrSnapshot, 'reviews' | 'reviewThreads'>, identity: string,
  token: () => string, run: GhGraphql, now: number, log: (message: string) => void): void {
  const round = latestRound(item);
  const submitted = [...(pr.reviews?.nodes ?? [])].sort((a, b) => a.submittedAt.localeCompare(b.submittedAt)).at(-1);
  const snapshot = pr.reviewThreads;
  if (!round || !submitted || !snapshot || item.mutedAt || item.pr.draft || (round.wharf && !round.wharf.mine) ||
      !['posted', 'returned', 'dismissed', 'failed'].includes(round.state)) return;
  const since = Math.max(Date.parse(submitted.submittedAt), ...item.rounds.map(candidate => Date.parse(candidate.postedAt ?? '') || 0));
  const recent = snapshot.nodes.filter(thread => sameGithubLogin(thread.comments.nodes[0]?.author?.login ?? '', identity))
    .flatMap(thread => thread.latest.nodes.filter(comment => Date.parse(comment.createdAt) > since));
  const signature = createHash('sha256').update(JSON.stringify([since, snapshot.totalCount, recent.map(comment => comment.id).sort()])).digest('hex');
  if (!recent.length && !snapshot.pageInfo.hasNextPage) {
    if (item.threadReplySnapshot?.signature !== signature) {
      item.threadReplySnapshot = { signature, threadCount: snapshot.totalCount };
      writeReview(item);
    }
    return;
  }
  if (!snapshot.pageInfo.hasNextPage && item.threadReplySnapshot?.signature === signature) return;
  const threads = readReviewThreads(item, token, run, now, log);
  if (!threads) return;
  const consumed = new Set(item.rounds.flatMap(candidate => candidate.replyIds ?? []));
  const replyIds = [...threads.open, ...threads.resolved]
    .filter(thread => sameGithubLogin(thread.comments[0]?.author ?? '', identity))
    .flatMap(thread => thread.comments.slice(1))
    .filter(comment => comment.id && !consumed.has(comment.id) && Date.parse(comment.createdAt ?? '') > since &&
      !sameGithubLogin(comment.author, identity) && !isReviewBot(comment.author, comment.authorType))
    .map(comment => comment.id!).sort();
  item.threadReplySnapshot = { signature, threadCount: snapshot.totalCount };
  writeReview(item);
  if (!replyIds.length) return;
  const id = `thread-replies-${createHash('sha256').update(JSON.stringify(replyIds)).digest('hex')}`;
  const followup = observeReviewRequest({
    pr: item.pr,
    round: { id, requestedAt: new Date(now).toISOString(), requestedAutomatically: true, replyIds,
      ...(round.humanRequester ? { humanRequester: round.humanRequester } : {}) },
    ...(round.reason?.startsWith('skipped:') ? { skip: round.reason } : {}),
  }, now);
  if (!followup.opened) return;
  const next = latestRound(followup.item)!;
  next.localRequest = true;
  next.openThreads = threads.open;
  const recheck = threadsToRecheck(threads.resolved, identity, next.headSha, item.rounds.flatMap(candidate => candidate.confirmedThreads ?? []));
  next.resolvedThreads = threads.resolved.filter(thread => recheck.some(candidate => candidate.id === thread.id) ||
    thread.comments.some(comment => comment.id && replyIds.includes(comment.id)));
  writeReview(followup.item);
  log(`${item.key}: review requested by ${replyIds.length} new thread ${replyIds.length === 1 ? 'reply' : 'replies'}`);
}

function settleSubmittedReview(item: ReviewItem, reviews: SearchPr['reviews']): void {
  const round = latestRound(item);
  if (!round || round.state === 'posted' || round.state === 'returned') return;
  const submitted = (reviews?.nodes ?? []).filter((review) => review.commit?.oid === round.headSha &&
    Date.parse(review.submittedAt) >= Date.parse(round.requestedAt))
    .sort((a, b) => a.submittedAt.localeCompare(b.submittedAt)).at(-1);
  if (submitted) markReviewPosted(item.key, round.id, { reviewId: String(submitted.databaseId), by: 'review tool', at: submitted.submittedAt,
    verdict: SUBMITTED_VERDICTS[submitted.state] });
}

export async function refreshReviewDrafts(gh: { now: number }, log: (message: string) => void = () => {}): Promise<void> {
  for (const item of listReviews()) {
    const round = latestRound(item);
    if (!round || item.mutedAt || item.unseenAt || ['MERGED', 'CLOSED'].includes(item.pr.state ?? '') ||
        (round.wharf && !round.wharf.mine)) continue;
    const stageFailed = round.state === 'drafted' && round.reason?.startsWith('stage failed');
    const draft = ['drafted', 'stale'].includes(round.state) ? readRoundDraft(item.key, round.id) : undefined;
    const headMoved: boolean = round.headSha !== item.pr.headSha;
    if (headMoved && draft && !('error' in draft) && reviewDraftCoversHead(item, round, draft) && !stageFailed) {
      Object.assign(round, { state: 'drafted', headSha: item.pr.headSha, baseSha: item.pr.baseSha, diffId: item.pr.diffId });
      delete round.reason;
      writeReview(item);
      continue;
    }
    if (round.retryAt || (round.state === 'failed' && round.attempts !== undefined)) continue;
    const staleDraft: boolean = round.state === 'stale' || (round.state === 'drafted' && headMoved);
    if (staleDraft) {
      round.state = 'stale';
      round.reason = 'The PR changed. Re-drafting.';
      writeReview(item);
    }
    const stageFailedWithoutDraft = stageFailed && (!draft || 'error' in draft);
    if (!staleDraft && !stageFailedWithoutDraft && !(round.refresh && round.state === 'failed')) continue;
    if (round.refresh && gh.now < Date.parse(round.refresh.retryAt)) continue;
    const job = round.dispatch ? verbOf(round.dispatch) : undefined;
    if (job && round.dispatch && dispatchWasCancelled(round.dispatch, job.lane) && round.refresh?.cancelledDispatch !== round.dispatch) {
      delete round.refresh;
      round.state = 'failed';
      round.reason = 'the review job was cancelled';
      writeReview(item);
      continue;
    }
    if (job && job.verb !== 'done' && job.verb !== 'failed' && !cancelQueued(round.dispatch!, job.lane)) {
      round.refresh ??= { attempts: 0, retryAt: new Date(gh.now).toISOString() };
      round.refresh.cancelledDispatch = round.dispatch;
      Object.assign(round, reviewRefreshPolicy(round, item.key));
      delete round.notification;
      delete round.needsYou;
      writeReview(item);
      try { if (!dispatchWasCancelled(round.dispatch!, job.lane)) requestCancel(round.dispatch!, job.lane); }
      catch { }
      continue;
    }
    const attempts = (round.refresh?.attempts ?? 0) + 1;
    const delay = stageFailed || round.state === 'failed' ? Math.min(30_000 * 2 ** Math.min(attempts - 1, 5), 15 * 60_000) : 0;
    const publicationPolicy = reviewRefreshPolicy(round, item.key);
    const why = await redraftReviewRound(item.key, gh);
    if (why) { log(`${item.key}: draft refresh deferred: ${why}`); continue; }
    const fresh = readReview(item.key)!;
    const next = latestRound(fresh)!;
    Object.assign(next, { refresh: { attempts, retryAt: new Date(gh.now + delay).toISOString() },
      ...publicationPolicy, localRequest: true });
    delete next.byHand;
    delete next.reReview;
    writeReview(fresh);
    log(`${item.key}: refreshing the pending draft (attempt ${attempts})`);
  }
}

async function postOrStage(gh: { identity?: string; token: () => string; fetch?: FetchLike; now: number } & ReviewNotifyOptions, log: (m: string) => void): Promise<void> {
  for (const item of listReviews()) {
    if (item.mutedAt) continue;
    const r = latestRound(item);
    if (r?.state !== 'drafted' || (publishFailed(r) && !publishRetryDue(r, gh.now))) continue;
    const retry = publishFailed(r) && r.publishRetry ? ` (retry ${r.publishRetry.attempts} of ${r.publishRetry.maxAttempts - 1})` : '';
    const draft = readRoundDraft(item.key, r.id);
    if ('error' in draft) {
      if (r.artifactFailure !== draft.error) {
        r.artifactFailure = draft.error;
        writeReview({ ...item, updatedAt: new Date(gh.now).toISOString() });
        log(`${item.key}: draft-artifact-unusable: ${draft.error}; restore the files or run lobstah reviews redraft ${item.key}`);
      }
      continue;
    }
    if (r.artifactFailure) { delete r.artifactFailure; writeReview(item); }
    if (r.verdict !== draft.verdict || JSON.stringify(r.blocking) !== JSON.stringify(draft.blocking) || JSON.stringify(r.decisions) !== JSON.stringify(draft.decisions)) {
      r.verdict = draft.verdict; r.blocking = draft.blocking; r.decisions = draft.decisions;
      r.decisionAnswers = carryReviewDecisionAnswers(draft.decisions, r.decisionAnswers);
      writeReview(item);
    }
    if (unansweredReviewDecisions(r).length) continue;
    const publish = reviewCanPublish(loadConfig().reviews, item.pr.repoKey, r, draft.verdict);
    if (publish) {
      const out = await duringPickOperation(`reviews: posting ${item.key}`, () => postReview(item.key, { by: 'auto', ...gh }));
      log(out.posted ? `${item.key}: review published${retry} (${out.reviewId})` : `${item.key}: not published${retry}: ${reviewFailureLogText(out)}`);
    } else if (!r.staged) {
      const out = await duringPickOperation(`reviews: staging ${item.key}`, () => stageReview(item.key, gh));
      log(out.staged ? `${item.key}: draft staged as your pending review${retry} (${out.reviewId})` : `${item.key}: not staged${retry}: ${reviewFailureLogText(out)}`);
    }
  }
}

const glassAssumedRunning = async (): Promise<boolean> => true;

async function syncHeldDecisionNotices(gh: { token: () => string; fetch?: FetchLike; now: number }, glassRunning: () => Promise<boolean>, log: (m: string) => void): Promise<void> {
  let probed: Promise<boolean> | undefined;
  const glassRunningOnce = (): Promise<boolean> => (probed ??= glassRunning());
  for (const item of listReviews()) {
    const out = await syncHeldDecisionNotice(item.key, glassRunningOnce, gh);
    if (typeof out === 'object') log(`${item.key}: held-decision comment not synced: ${out.why}`);
    else if (out !== 'unchanged') log(`${item.key}: held-decision comment ${out}`);
  }
}

async function postUnchangedNotices(gh: { token: () => string; fetch?: FetchLike; now: number }, log: (m: string) => void): Promise<void> {
  for (const item of listReviews()) {
    const round = latestRound(item);
    if (item.mutedAt || item.pr.state !== 'OPEN' || round?.state !== 'returned' || round.unchanged?.notice !== 'pending' || (round.wharf && !round.wharf.mine)) continue;
    const out = await postUnchangedNotice(item.key, gh);
    log(out.posted ? `${item.key}: no changes since the last review; said so on the PR (${out.reviewId})` : `${item.key}: no-changes notice not posted: ${reviewFailureLogText(out)}`);
  }
}

function reviewQuery<T>(request: { query: string; variables: Record<string, unknown> }, token: () => string, run: GhGraphql, now: number,
  log: (m: string) => void, operation: string): T | undefined {
  const out = reviewQueryResult<T>(request, token, run, now, log, operation);
  return 'data' in out ? out.data : undefined;
}

function reviewQueryResult<T>(request: { query: string; variables: Record<string, unknown> }, token: () => string, run: GhGraphql, now: number,
  log: (m: string) => void, operation: string): { data: T } | { why: string } {
  const res = run(request, token());
  const { headers, body } = splitGitHubResponse(res.stdout);
  let answer: { data?: T & { rateLimit?: { cost?: number } }; errors?: Array<{ message: string }> } = {};
  try {
    answer = JSON.parse(body);
  } catch {
  }
  const reason =
    res.error?.message ?? answer.errors?.map((e) => e.message).join('; ') ?? firstMeaningfulLine(res.stderr) ?? `gh exited ${res.status}`;
  const limited = classifyGhError(reason).kind === 'rate-limit' || headers['x-ratelimit-remaining'] === '0';
  recordGitHubResponse(headers, { now, cost: answer.data?.rateLimit?.cost, success: res.status === 0 && !limited && !!answer.data && !answer.errors?.length });
  if (limited) {
    const retry = Number(headers['retry-after']);
    recordGitHubRateLimit(now, Number.isFinite(retry) && retry > 0 ? now + retry * 1000 : undefined);
    log('reviews: GitHub rate limit reached; the search waits for the budget');
    return { why: 'GitHub rate limit reached' };
  }
  if (res.status !== 0 || !answer.data || answer.errors?.length) {
    log(`reviews: ${operation} failed: ${reason}`);
    return { why: reason };
  }
  return { data: answer.data };
}

const THREAD_CHECK = `query($id: ID!) { rateLimit { cost } node(id: $id) { ... on PullRequestReviewThread {
  isResolved resolvedBy { login } pullRequest { number repository { nameWithOwner } } comments(first: 1) { nodes { author { login } } } } } }`;
const RESOLVE_THREAD = 'mutation($id: ID!) { resolveReviewThread(input: { threadId: $id }) { thread { isResolved } } }';
const UNRESOLVE_THREAD = 'mutation($id: ID!) { unresolveReviewThread(input: { threadId: $id }) { thread { isResolved } } }';
interface ThreadCheck { node?: { isResolved?: boolean; resolvedBy?: { login: string } | null; pullRequest?: { number: number; repository: { nameWithOwner: string } };
  comments?: { nodes: Array<{ author: { login: string } | null }> } } | null }

export function reopenUnaddressedThreads(identity: string, github: { token: () => string; run: GhGraphql }, now: number, log: (m: string) => void): void {
  const at = new Date(now).toISOString();
  for (const item of listReviews()) {
    if (item.pr.state === 'MERGED' || item.pr.state === 'CLOSED') continue;
    for (const round of item.rounds) {
      if (round.state !== 'posted' || !round.resolvedThreads?.length || (round.wharf && !round.wharf.mine)) continue;
      const draft = readRoundDraft(item.key, round.id);
      if ('error' in draft) continue;
      const handled = new Set((round.threadReopenings ?? []).map(entry => entry.id));
      const pending = unaddressedResolvedThreads(round, draft.threads, identity).filter(thread => !handled.has(thread.id));
      if (!pending.length) continue;
      for (const thread of pending) {
        if (githubBlockedUntil(now)) break;
        const failed = reopenThread(item, thread.id, identity, github, now, log);
        if (githubBlockedUntil(now)) break;
        (round.threadReopenings ??= []).push({ ...thread, at, ...(failed ? { failed } : {}) });
        log(`${item.key}: ${failed ? `could not reopen ${thread.url}: ${failed}` : `reopened ${thread.url}: ${thread.reason}`}`);
      }
      writeReview(item);
    }
  }
}

function reopenThread(item: ReviewItem, id: string, identity: string, github: { token: () => string; run: GhGraphql }, now: number,
  log: (m: string) => void): string | undefined {
  const check = reviewQueryResult<ThreadCheck>({ query: THREAD_CHECK, variables: { id } }, github.token, github.run, now, log, 'thread check');
  if (!('data' in check)) return check.why;
  const node = check.data.node;
  if (!node?.pullRequest) return 'the thread is gone';
  if (node.pullRequest.number !== item.pr.number || node.pullRequest.repository.nameWithOwner.toLowerCase() !== `${item.pr.owner}/${item.pr.repo}`.toLowerCase())
    return 'the thread is not on this PR';
  if (!sameGithubLogin(node.comments?.nodes[0]?.author?.login ?? '', identity)) return 'someone else opened the thread';
  if (!node.isResolved) return undefined;
  if (node.resolvedBy && sameGithubLogin(node.resolvedBy.login, identity)) return `${identity} resolved the thread`;
  const reopened = reviewQueryResult<unknown>({ query: UNRESOLVE_THREAD, variables: { id } }, github.token, github.run, now, log, 'unresolve thread');
  return 'data' in reopened ? undefined : reopened.why;
}

export function resolveFixedThreads(item: ReviewItem, round: ReviewRound, calls: readonly ReviewThreadCall[], identity: string,
  github: { token: () => string; run: GhGraphql }, now: number, log: (m: string) => void): void {
  const at = new Date(now).toISOString();
  const done = new Set(item.rounds.flatMap(r => (r.threadResolutions ?? []).filter(entry => !entry.failed).map(entry => entry.id)));
  for (const thread of fixedReviewThreads(round, calls, identity)) {
    if (done.has(thread.id)) continue;
    let failed: string | undefined;
    if (githubBlockedUntil(now)) failed = 'GitHub rate limit reached';
    else {
      const check = reviewQueryResult<ThreadCheck>({ query: THREAD_CHECK, variables: { id: thread.id } }, github.token, github.run, now, log, 'thread check');
      const node = 'data' in check ? check.data.node : undefined;
      if (!('data' in check)) failed = check.why;
      else if (!node?.pullRequest) failed = 'the thread is gone';
      else if (node.pullRequest.number !== item.pr.number || node.pullRequest.repository.nameWithOwner.toLowerCase() !== `${item.pr.owner}/${item.pr.repo}`.toLowerCase())
        failed = 'the thread is not on this PR';
      else if (!sameGithubLogin(node.comments?.nodes[0]?.author?.login ?? '', identity)) failed = 'someone else opened the thread';
      else if (node.isResolved) continue;
      else {
        const resolved = reviewQueryResult<unknown>({ query: RESOLVE_THREAD, variables: { id: thread.id } }, github.token, github.run, now, log, 'resolve thread');
        if (!('data' in resolved)) failed = resolved.why;
      }
    }
    (round.threadResolutions ??= []).push({ ...thread, at, ...(failed ? { failed } : {}) });
    log(`${item.key}: ${failed ? `could not resolve ${thread.url}: ${failed}` : `resolved ${thread.url}: ${thread.reason}`}`);
  }
}

interface ReviewConnection<T> {
  nodes: T[];
  pageInfo: { hasNextPage: boolean; endCursor: string | null };
}
interface ThreadComment { id?: string; createdAt?: string; author: { login: string; __typename?: string } | null; body: string; url: string }
interface GitHubReviewThread {
  id: string;
  path: string;
  line: number | null;
  isResolved: boolean;
  isOutdated: boolean;
  resolvedBy?: { login: string } | null;
  comments: ReviewConnection<ThreadComment>;
}
interface ReviewThreadsResponse { repository?: { pullRequest?: { reviewThreads: ReviewConnection<GitHubReviewThread> } } }

export function readReviewThreads(item: ReviewItem, token: () => string, run: GhGraphql, now: number,
  log: (message: string) => void, opts: { trackDependency?: boolean } = {}): { open: ReviewThread[]; resolved: ReviewThread[] } | undefined {
  if (opts.trackDependency !== false && !reviewDependencyReady(item, 'threads', now)) return undefined;
  const failed = (cause: string): undefined => {
    if (opts.trackDependency !== false) recordReviewDependencyFailure(item, 'threads', cause, now);
    return undefined;
  };
  const threads = { open: [] as ReviewThread[], resolved: [] as ReviewThread[] };
  const commentFields = 'pageInfo { hasNextPage endCursor } nodes { id createdAt author { login __typename } body url }';
  let cursor: string | null = null;
  const visited = new Set<string>();
  do {
    if (githubBlockedUntil(now)) return failed('GitHub is rate limited; complete thread context is unavailable.');
    const data: ReviewThreadsResponse | undefined = reviewQuery<ReviewThreadsResponse>({
      query: `query($owner: String!, $repo: String!, $number: Int!, $cursor: String) { rateLimit { cost } repository(owner: $owner, name: $repo) { pullRequest(number: $number) {
        reviewThreads(first: 100, after: $cursor) { pageInfo { hasNextPage endCursor } nodes { id path line isResolved isOutdated resolvedBy { login } comments(first: 100) { ${commentFields} } } }
      } } }`,
      variables: { owner: item.pr.owner, repo: item.pr.repo, number: item.pr.number, cursor },
    }, token, run, now, log, 'review threads');
    const page: ReviewConnection<GitHubReviewThread> | undefined = data?.repository?.pullRequest?.reviewThreads;
    if (!page?.pageInfo || !Array.isArray(page.nodes)) return failed('GitHub did not return a complete review thread page. Restore access and retry.');
    for (const thread of page.nodes) {
      let comments = thread.comments;
      const replies: ThreadComment[] = [];
      const replyCursors = new Set<string>();
      while (comments?.pageInfo && Array.isArray(comments.nodes)) {
        replies.push(...comments.nodes);
        if (!comments.pageInfo.hasNextPage) break;
        const after = comments.pageInfo.endCursor;
        if (!after || replyCursors.has(after) || githubBlockedUntil(now)) return failed('Review reply pagination stopped before all replies were read.');
        replyCursors.add(after);
        const next = reviewQuery<{ node?: { comments: ReviewConnection<ThreadComment> } }>({
          query: `query($id: ID!, $cursor: String!) { rateLimit { cost } node(id: $id) { ... on PullRequestReviewThread { comments(first: 100, after: $cursor) { ${commentFields} } } } }`,
          variables: { id: thread.id, cursor: after },
        }, token, run, now, log, 'review replies');
        if (!next?.node?.comments) return failed('GitHub did not return the remaining review replies.');
        comments = next.node.comments;
      }
      if (!comments?.pageInfo || !Array.isArray(comments.nodes)) return failed('GitHub returned an invalid review reply page.');
      const read: ReviewThread = { id: thread.id, path: thread.path, line: thread.line, isOutdated: thread.isOutdated,
        comments: replies.map(comment => ({ author: comment.author?.login ?? 'deleted user', body: comment.body, url: comment.url,
          ...(comment.id ? { id: comment.id } : {}), ...(comment.createdAt ? { createdAt: comment.createdAt } : {}),
          ...(comment.author?.__typename ? { authorType: comment.author.__typename } : {}) })) };
      if (thread.isResolved) threads.resolved.push({ ...read, resolvedBy: thread.resolvedBy?.login ?? 'deleted user' });
      else threads.open.push(read);
    }
    if (!page.pageInfo.hasNextPage) {
      if (opts.trackDependency !== false) clearReviewDependencyFailure(item, 'threads', now);
      return threads;
    }
    cursor = page.pageInfo.endCursor;
    if (!cursor || visited.has(cursor)) return failed('Review thread pagination stopped before all threads were read.');
    visited.add(cursor);
  } while (cursor);
  return undefined;
}

function matchingRequestEvents(pr: SearchPr, optIn: ReviewOptInIdentity): ReviewRequestEvent[] {
  return [...(pr.timelineItems?.nodes ?? []), ...(pr.latestRequests?.nodes ?? [])]
    .filter((event) => event.id && event.createdAt && requestsOptIn(event.requestedReviewer, optIn))
    .sort((a, b) => a.createdAt!.localeCompare(b.createdAt!));
}

function reviewOptInLabel(optIn: ReviewOptInIdentity): string {
  return optIn.kind === 'user' ? optIn.login : `team ${optIn.combinedSlug}`;
}

async function searchReviews(identity: string, token: () => string, log: (m: string) => void, run: GhGraphql, now: number, fetch?: FetchLike): Promise<{ seen: Set<string>; inScope: (item: ReviewItem) => boolean } | undefined> {
  const rc = loadConfig().reviews;
  const optInOf = (repoKey?: string): ReviewOptInIdentity => reviewOptInFor(rc, identity, repoKey);
  const optIns: ReviewOptInIdentity[] = [];
  for (const optIn of [optInOf(), ...Object.keys(rc.perRepo).map(optInOf)]) if (!optIns.some((known) => sameReviewOptIn(known, optIn))) optIns.push(optIn);
  const requested: Array<{ pr: SearchPr; optIn: ReviewOptInIdentity }> = [];
  const progress = readReviewIntakeProgress(identity);
  const queries = optIns.map(reviewSearchQuery);
  progress.searches = Object.fromEntries(Object.entries(progress.searches).filter(([query]) => queries.includes(query)));
  progress.requests = progress.requests.filter((request) => optIns.some((optIn) => sameReviewOptIn(optIn, request.optIn)));
  for (const optIn of optIns) {
    if (githubBlockedUntil(now)) break;
    const q = reviewSearchQuery(optIn);
    const cursor = progress.searches[q] ?? null;
    const answer = reviewQuery<{ search?: { issueCount?: number; nodes?: SearchPr[]; pageInfo?: { hasNextPage: boolean; endCursor: string | null } } }>(
      { query: REVIEW_SEARCH, variables: { q, identity, cursor } }, token, run, now, log, 'search');
    const search = answer?.search;
    if (!search) return undefined;
    const nodes = search.nodes ?? [];
    if (search.pageInfo?.hasNextPage && search.pageInfo.endCursor && search.pageInfo.endCursor !== cursor)
      progress.searches[q] = search.pageInfo.endCursor;
    else delete progress.searches[q];
    if ((!cursor && (search.issueCount ?? nodes.length) > PRS_PER_GRAPHQL_BATCH) || search.pageInfo?.hasNextPage)
      log(`reviews: request search has ${search.issueCount ?? 'more than 50'} PRs for ${q}; reading 50 per cycle and saving progress for the next cycle`);
    for (const pr of nodes) requested.push({ pr, optIn });
  }

  const repos = configuredRepos();
  const inScope = (nwo: string): boolean => rc.repos === 'any' || repos.has(nwo.toLowerCase());
  const seen = new Set<string>();
  for (let page = 0, pendingCount = progress.requests.length; page < REQUEST_HISTORY_PAGES_PER_CYCLE && pendingCount > 0; page++, pendingCount--) {
    if (githubBlockedUntil(now)) break;
    const pending = progress.requests.shift()!;
    const repoKey = repos.get(`${pending.owner}/${pending.repo}`.toLowerCase());
    if (!inScope(`${pending.owner}/${pending.repo}`) || !sameReviewOptIn(optInOf(repoKey), pending.optIn)) continue;
    const answer = reviewQuery<{ repository?: { pullRequest?: SearchPr & Pick<ReviewPrSnapshot, 'state' | 'reviewRequests'> } }>(
      { query: REVIEW_REQUEST_HISTORY, variables: { owner: pending.owner, repo: pending.repo, number: pending.number, identity, before: pending.before } },
      token, run, now, log, 'request history');
    if (!answer) {
      progress.requests.push(pending);
      continue;
    }
    const pr = answer.repository?.pullRequest;
    if (!pr || pr.state !== 'OPEN' || !pr.reviewRequests?.nodes?.some((request) => requestsOptIn(request.requestedReviewer, pending.optIn))) continue;
    if (matchingRequestEvents(pr, pending.optIn).length) requested.push({ pr, optIn: pending.optIn });
    else if (pr.timelineItems?.pageInfo?.hasPreviousPage && pr.timelineItems.pageInfo.startCursor && pr.timelineItems.pageInfo.startCursor !== pending.before)
      progress.requests.push({ ...pending, before: pr.timelineItems.pageInfo.startCursor });
    else log(`${reviewKey(pending.owner, pending.repo, pending.number)}: current review request has no matching request event; retrying on the next search sweep`);
  }
  const ignored: IgnoredReviewRequest[] = [];
  const invalidFiles = new Set(reviewStorageProblems().map(problem => problem.file));
  for (const { pr, optIn } of requested) {
    const nwo = pr.repository?.nameWithOwner;
    const [owner, repo] = nwo?.split('/') ?? [];
    if (!nwo || !owner || !repo || !pr.number || !pr.url || !pr.headRefOid) continue;
    if (!inScope(nwo)) {
      ignored.push({ url: pr.url, reason: `${nwo} is not one of lobstah's repos and [reviews].repos is "configured"` });
      continue;
    }
    const repoKey = repos.get(nwo.toLowerCase());
    const routedOptIn = optInOf(repoKey);
    if (!sameReviewOptIn(routedOptIn, optIn)) {
      if (!requested.some(other => other.pr.url === pr.url && sameReviewOptIn(other.optIn, routedOptIn)))
        ignored.push({ url: pr.url, reason: `requested from ${reviewOptInLabel(optIn)}, but ${nwo} reviews requests to ${reviewOptInLabel(routedOptIn)}` });
      continue;
    }
    const key = reviewKey(owner, repo, pr.number);
    seen.add(key);
    const directRequests = matchingRequestEvents(pr, optIn);
    const request = directRequests.at(-1);
    const pendingIndex = progress.requests.findIndex((pending) => reviewKey(pending.owner, pending.repo, pending.number) === key && sameReviewOptIn(pending.optIn, optIn));
    if (!request) {
      const before = pr.timelineItems?.pageInfo?.startCursor;
      if (pr.timelineItems?.pageInfo?.hasPreviousPage && before) {
        if (pendingIndex < 0) progress.requests.push({ owner, repo, number: pr.number, optIn, before });
      } else log(`${key}: current review request has no matching request event; retrying on the next search sweep`);
      continue;
    }
    if (pendingIndex >= 0) progress.requests.splice(pendingIndex, 1);
    const humanRequester = directRequests.filter((event) => event.actor?.login && !isReviewBot(event.actor.login, event.actor.__typename)).at(-1)?.actor;
    const author = pr.author?.login ?? '';
    const labels = (pr.labels?.nodes ?? []).map((l) => l.name ?? '').filter(Boolean);
    const settings = reviewSettings(rc, repoKey);
    const skipLabel = labels.find((l) => settings.skipLabels.includes(l));
    const skip = settings.skipAuthors.includes(author) ? skipReason({ author }) : skipLabel ? skipReason({ label: skipLabel }) : undefined;
    if (invalidFiles.has(`${reviewDir(key)}/review.json`)) {
      log(`${key}: invalid review metadata; restore a verified backup before retrying`);
      continue;
    }
    const prior = readReview(key);
    const round = prior && latestRound(prior);
    let previousDiffId = currentReviewDiffId(round?.diffId);
    let diffId = prior?.pr.headSha === pr.headRefOid && prior.pr.baseSha === pr.baseRefOid ? currentReviewDiffId(prior.pr.diffId) : undefined;
    if (!prior?.mutedAt && pr.baseRefOid) {
      if (prior && round) {
        const diffs = await reviewDiffs(prior, pr.baseRefOid, pr.headRefOid, { token, fetch, now }, log);
        previousDiffId = diffs.previous;
        diffId = diffs.current;
      } else diffId ??= await reviewDiffId(nwo, pr.baseRefOid, pr.headRefOid, { token, fetch, now, log });
    }
    const submitted = [...(pr.reviews?.nodes ?? [])].sort((a, b) => a.submittedAt.localeCompare(b.submittedAt)).at(-1);
    const reapprovableBaseUpdate: boolean = prior && round && repoKey && settings.autoReapproveBaseOnly && pr.baseRefOid && round.headSha !== pr.headRefOid &&
        submitted?.state === 'APPROVED' && submitted.commit?.oid === round.headSha && Object.values(loadConfig().grounds).some(g => g.repos.includes(repoKey))
      ? await verifiedBaseUpdate({ ...prior, pr: { ...prior.pr, headSha: pr.headRefOid, baseSha: pr.baseRefOid } }, round.headSha, token())
      : false;
    if (reapprovableBaseUpdate && diffId && previousDiffId) previousDiffId = diffId;
    const { item, opened } = observeReviewRequest(
      {
        pr: {
          owner,
          repo,
          number: pr.number,
          url: pr.url,
          title: pr.title ?? '',
          author,
          ...(pr.author?.name ? { authorName: pr.author.name } : {}),
          ...(pr.author?.avatarUrl ? { authorAvatarUrl: pr.author.avatarUrl } : {}),
          headRefName: pr.headRefName,
          baseRefName: pr.baseRefName,
          isCrossRepository: pr.isCrossRepository,
          headSha: pr.headRefOid,
          ...(pr.baseRefOid ? { baseSha: pr.baseRefOid } : {}),
          ...(diffId ? { diffId } : {}),
          state: 'OPEN',
          ...(labels.length ? { labels } : {}),
          ...(pr.isDraft ? { draft: true } : {}),
          ...(repoKey ? { repoKey } : {}),
        },
        round: {
          id: request.id!, requestedAt: request.createdAt!,
          ...(request.actor?.login ? { requestedBy: request.actor.login } : {}),
          ...(request.actor?.name ? { requestedByName: request.actor.name } : {}),
          ...(request.actor?.avatarUrl ? { requestedByAvatarUrl: request.actor.avatarUrl } : {}),
          requestedAutomatically: isReviewBot(request.actor?.login, request.actor?.__typename),
          ...(humanRequester?.login ? { humanRequester: { login: humanRequester.login, name: humanRequester.name, avatarUrl: humanRequester.avatarUrl } } : {}),
        },
        ...(skip ? { skip } : {}),
        ...(previousDiffId && round ? { previousDiff: { headSha: round.headSha, diffId: previousDiffId } } : {}),
        ...(reapprovableBaseUpdate ? { reapprovableBaseUpdate } : {}),
      },
      now,
    );
    seen.add(item.key);
    settleSubmittedReview(item, pr.reviews);
    if (latestRound(readReview(item.key)!)?.reReview || (submitted?.commit?.oid && submitted.commit.oid !== item.pr.headSha))
      await reapproveBaseUpdate(readReview(item.key)!, identity, { token, fetch, now, log });
    if (opened) log(`${item.key}: review requested by ${reviewAsker(item, latestRound(item)!).login}${skip ? ` (${skip})` : ''}`);
  }
  if (progress.requests.length)
    log(`reviews: ${progress.requests.length} review request histories need more pages; reading up to ${REQUEST_HISTORY_PAGES_PER_CYCLE} per cycle and saving progress for the next cycle`);
  writeReviewIntakeProgress(identity, progress);
  recordReviewIntake(ignored, now);
  return { seen, inScope: (item: ReviewItem): boolean => inScope(`${item.pr.owner}/${item.pr.repo}`) };
}

function verbOf(id: string): { lane: 'work' | 'chore'; verb: string; note?: string; at?: string } | undefined {
  const lane = dispatchLane(id);
  if (!lane) return undefined;
  const log = readStatusLog(id, lane);
  return { lane, verb: reconcile({ log, lastEventAt: lastEventAt(id, lane) }), note: log.at(-1)?.note, at: log.at(-1)?.at };
}

function startedToday(items: ReviewItem[], now: number): number {
  const utcDayOf = (iso: string): string => iso.slice(0, 10);
  const today = utcDayOf(new Date(now).toISOString());
  return items.reduce((n, i) => n + i.rounds.reduce((m, r) => m + (r.draftStarts ?? (r.dispatchedAt ? [r.dispatchedAt] : [])).filter((at) => utcDayOf(at) === today).length, 0), 0);
}

function whyNoJob(item: ReviewItem, round: ReviewRound, jobsStartedToday: number, byHand: boolean, now: number): string | undefined {
  const rc = loadConfig().reviews;
  if (!byHand && round.reason?.startsWith('skipped:')) return round.reason;
  if (!item.pr.repoKey) return NO_CHECKOUT_REASON;
  if (!byHand && jobsStartedToday >= rc.maxPerDay) return dailyCapReason(rc.maxPerDay, item.key, now);
  return undefined;
}

function reviewRetryIsCurrent(item: ReviewItem, round: ReviewRound, github: { token: () => string; run: GhGraphql } | undefined, now: number, log: (message: string) => void): boolean {
  if (github) {
    if (githubBlockedUntil(now)) return false;
    const data = reviewQuery<{ repository?: { pullRequest?: { state: 'OPEN' | 'MERGED' | 'CLOSED'; headRefOid: string } } }>(
      { query: 'query($owner: String!, $repo: String!, $number: Int!) { rateLimit { cost } repository(owner: $owner, name: $repo) { pullRequest(number: $number) { state headRefOid } } }',
        variables: { owner: item.pr.owner, repo: item.pr.repo, number: item.pr.number } }, github.token, github.run, now, log, 'review retry head check');
    const pr = data?.repository?.pullRequest;
    if (!pr?.headRefOid) return false;
    if (item.pr.headSha !== pr.headRefOid) delete item.pr.diffId;
    item.pr.headSha = pr.headRefOid;
    item.pr.state = pr.state;
  }
  if (round.headSha === item.pr.headSha && !['CLOSED', 'MERGED'].includes(item.pr.state ?? '')) return true;
  delete round.retryAt;
  round.state = item.pr.state === 'CLOSED' ? 'closed' : item.pr.state === 'MERGED' ? 'merged' : 'withdrawn';
  return false;
}

export function draftReviews(identity: string, log: (m: string) => void = () => {}, now = Date.now(), manualKey?: string,
  github?: { token: () => string; run: GhGraphql }): void {
  const cfg = loadConfig();
  const items = listReviews();
  const scopes = backendScopes(cfg);
  let started = startedToday(items, now);
  for (const item of items) {
    if (item.mutedAt) continue;
    if (manualKey && item.key !== manualKey) continue;
    const r = latestRound(item);
    if (!r) continue;
    const manual = manualKey !== undefined || r.byHand === true;
    const repairing = r.refresh !== undefined;
    const settings = reviewSettings(cfg.reviews, item.pr.repoKey, manual || repairing || !!r.retryAt);
    const save = () => writeReview({ ...item, updatedAt: new Date(now).toISOString() });

    for (const old of item.rounds) {
      const noLongerWanted = ['withdrawn', 'dismissed', 'merged', 'closed'].includes(old.state) || old.state === 'posted' || (old.state === 'failed' && old.reason === 'the review job was cancelled');
      if (noLongerWanted && old.retryAt) { delete old.retryAt; save(); }
      if (!noLongerWanted || !old.dispatch) continue;
      const oldJob = verbOf(old.dispatch);
      if (oldJob && oldJob.verb !== 'done' && oldJob.verb !== 'failed') {
        try {
          if (!cancelQueued(old.dispatch, oldJob.lane)) requestCancel(old.dispatch, oldJob.lane);
          log(`${item.key}: round ${old.state}; cancelled the review job ${old.dispatch}`);
        } catch {
        }
      } else removeReviewCheckout(item, old, log);
    }

    const startReview = (retry = false): void => {
      if (!retry && item.unseenAt && !manual && (r.refresh || !r.localRequest)) return;
      if (!retry && r.refresh && now < Date.parse(r.refresh.retryAt)) return;
      if (!retry && !manual && r.changesObservedAt && now - Date.parse(r.changesObservedAt) < 30_000) return;
      if (reviewScope(item, scopes) && !r.wharf?.mine) return;
      const cutoff = reviewAutomationCutoff(cfg.reviews, item.pr.repoKey, now);
      const oldRequest = !retry && !manual && !repairing && settings.work !== 'off' && Date.parse(r.requestedAt) < Date.parse(cutoff);
      const why = oldRequest ? requestedBeforeActivationReason(cutoff, item.key) : settings.work === 'off' ? undefined : whyNoJob(item, r, started, manual || repairing || retry, now);
      if ((!retry && settings.work === 'off') || why) {
        if (why && r.reason !== why) {
          r.reason = why;
          save();
        }
        return;
      }
      if (github && (!r.replyIds?.length || retry) && (item.rounds.length > 1 || r.previousReviews?.length)) {
        const threads = readReviewThreads(item, github.token, github.run, now, log, { trackDependency: false });
        r.openThreads = threads?.open;
        r.resolvedThreads = threadsToRecheck(threads?.resolved, identity, r.headSha, item.rounds.flatMap(round => round.confirmedThreads ?? []));
      }
      if (retry && !reviewRetryIsCurrent(item, r, github, now, log)) { save(); return; }
      const outDir = reviewRoundDir(item.key, r.id);
      if (!outDir) return;
      fs.mkdirSync(outDir, { recursive: true });
      const staleDraftFiles: string[] = [...(retry ? ['review.md', 'comments.json', 'verdict.json'] : []), UNFINISHED_TESTS_FILE];
      for (const file of staleDraftFiles) fs.rmSync(`${outDir}/${file}`, { force: true });
      const id = randomUUID();
      const trap = settings.work === 'trap' && settings.trapWaitSecs > 0;
      enqueue(
        {
          id,
          repo: item.pr.repoKey!,
          brief: withBriefHooks(reviewBrief(item, r, { identity, id, outDir, checkout: reviewCheckoutDir(item.key, r.id)!, testCommandSecs: settings.testCommandSecs }), cfg, item.pr.repoKey, 'prReview'),
          pr: { url: item.pr.url, headSha: r.headSha, headRefName: item.pr.headRefName },
          readOnly: true,
          reviewTests: { commandSecs: settings.testCommandSecs, draftReserveSecs: settings.draftReserveSecs, draftDir: outDir },
          sessionMode: 'fresh',
          ...(settings.harness ? { harness: settings.harness } : {}),
          ...(settings.model ? { model: settings.model } : {}),
          ...(settings.effort ? { effort: settings.effort } : {}),
          limits: settings.limits,
          ...(trap ? { trapAny: true, systemRepair: { trapWaitUntil: new Date(now + settings.trapWaitSecs * 1000).toISOString() } } : {}),
        },
        'chore',
      );
      const at = new Date(now).toISOString();
      r.draftStarts = [...(r.draftStarts ?? (r.dispatchedAt ? [r.dispatchedAt] : [])), at];
      Object.assign(r, { state: 'drafting', dispatch: id, dispatchedAt: at });
      r.attempts = (r.attempts ?? 0) + 1;
      delete r.retryAt;
      delete r.draftFingerprint;
      if (!retry && !repairing) {
        r.onDemand = manual;
        delete r.byHand;
        r.publish = settings.publish;
        r.draftOnly = !settings.publish;
        r.autoPostApprove = settings.autoPostApprove;
        r.autoPostRequestChanges = settings.autoPostRequestChanges;
        r.autoPostComment = settings.autoPostComment;
      }
      delete r.reason;
      save();
      started++;
      log(`${item.key}: drafting the review as ${id}${trap ? ' (a free trap first)' : ''}`);
      return;
    };
    const failReview = (reason: string): void => {
      Object.assign(r, { state: 'failed', reason });
      delete r.retryAt;
      const attempts = r.attempts ?? r.draftStarts?.length ?? 1;
      r.attempts = attempts;
      if (attempts <= settings.maxRetries) {
        const delay = attempts === 1 ? 0 : settings.retryBackoffSecs * 1000 * 2 ** (attempts - 2);
        r.retryAt = new Date(now + delay).toISOString();
      }
      removeReviewCheckout(item, r, log);
      save();
      if (r.retryAt && Date.parse(r.retryAt) <= now) startReview(true);
    };

    if (r.retryAt && (r.state !== 'failed' || r.headSha !== item.pr.headSha || ['CLOSED', 'MERGED'].includes(item.pr.state ?? ''))) {
      delete r.retryAt;
      save();
    }
    if (r.retryAt && r.dispatch) {
      const previous = verbOf(r.dispatch);
      if (previous && dispatchWasCancelled(r.dispatch, previous.lane)) {
        delete r.retryAt;
        r.reason = 'the review job was cancelled';
        save();
      }
    }
    if (r.state === 'failed' && r.retryAt) {
      if (manualKey || now >= Date.parse(r.retryAt)) startReview(true);
      continue;
    }
    if (r.state === 'requested' && !r.dispatch) {
      startReview();
      continue;
    }

    const job = r.dispatch ? verbOf(r.dispatch) : undefined;
    if (r.dispatch && ['drafting', 'drafted', 'stale'].includes(r.state) && job && dispatchWasCancelled(r.dispatch, job.lane)) {
      Object.assign(r, { state: 'failed', reason: 'the review job was cancelled' });
      save();
      if (job.verb === 'done' || job.verb === 'failed') removeReviewCheckout(item, r, log);
      continue;
    }
    if (!r.dispatch || r.state !== 'drafting') continue;
    const ended = job?.verb === 'done' || job?.verb === 'failed';
    if (!job) {
      failReview('the review job is gone (culled before it finished)');
      continue;
    }
    if (!ended) continue;
    if (job.verb === 'failed') {
      failReview(`the review job failed${job.note ? `: ${job.note}` : ''}`);
      log(`${item.key}: review job failed`);
      continue;
    }
    const draft = readRoundDraft(item.key, r.id);
    if ('error' in draft) {
      failReview(`the review job finished without a usable draft: ${draft.error}`);
      continue;
    } else {
      Object.assign(r, { verdict: draft.verdict, blocking: draft.blocking, state: 'drafted', draftedAt: job.at ?? new Date(now).toISOString() });
      r.draftFingerprint = reviewDraftFingerprint(item.key, r.id);
      r.decisions = draft.decisions;
      r.decisionAnswers = carryReviewDecisionAnswers(draft.decisions, r.decisionAnswers);
      if (unansweredReviewDecisions(r).length) delete r.refresh;
      delete r.reason;
      const confirmedAt = job.at ?? new Date(now).toISOString();
      for (const id of confirmedResolvedThreads(r, draft.threads, identity))
        if (!r.confirmedThreads?.some(entry => entry.id === id && entry.headSha === r.headSha))
          (r.confirmedThreads ??= []).push({ id, headSha: r.headSha, at: confirmedAt });
      if (!reviewDraftCoversHead(item, r, draft)) Object.assign(r, { state: 'stale', reason: `the head moved to ${item.pr.headSha.slice(0, 7)} while the review was drafted` });
      else if (github && r.headSha === item.pr.headSha) resolveFixedThreads(item, r, draft.threads, identity, github, now, log);
    }
    save();
    removeReviewCheckout(item, r, log);
    log(`${item.key}: review ${r.state}`);
  }
}

export async function draftReviewOnDemand(key: string, now = Date.now()): Promise<string | undefined> {
  const item = readReview(key);
  const round = item && latestRound(item);
  if (!item || !round) return `no review item ${key}`;
  if (reviewSettings(loadConfig().reviews, item.pr.repoKey).mode === 'notify' && round.state === 'requested') return 'reviews are in notify mode; switch to on-demand or an automatic mode to review';
  if (!['requested', 'stale', 'failed'].includes(round.state) || (round.state === 'requested' && round.dispatch)) return `${key}: this round is already ${round.state}`;
  const why = whyNoJob(item, round, startedToday(listReviews(), now), true, now);
  if (why) return why;
  const identity = loadPickupConfig().reviews?.identity;
  if (!identity) return 'reviews are not enabled; run lobstah setup reviews';
  if (round.state !== 'requested' && !round.retryAt) {
    const why = await redraftReviewRound(key, { now });
    if (why) return why;
  }
  acknowledgeReview(key, now);
  draftReviews(identity, () => {}, now, key, { token: loadPickupConfig().reviews!.token, run: runGraphql });
  return latestRound(readReview(key)!)?.state === 'drafting' ? undefined : 'the round could not start drafting';
}

export function requestNewReview(key: string, now = Date.now(), run: GhGraphql = runGraphql): string | undefined {
  const item = readReview(key);
  if (!item || !['dismissed', 'posted', 'returned'].includes(latestRound(item)?.state ?? '')) return NEW_ROUND_REFUSAL;
  const config = loadPickupConfig().reviews;
  if (!config) return 'Reviews are not enabled. Run lobstah setup reviews.';
  if (githubBlockedUntil(now)) return 'GitHub is temporarily unavailable. Try again when the review can be refreshed.';
  const data = reviewQuery<{ repository?: { pullRequest?: { state: 'OPEN' | 'MERGED' | 'CLOSED'; headRefOid: string } } }>(
    { query: 'query($owner: String!, $repo: String!, $number: Int!) { rateLimit { cost } repository(owner: $owner, name: $repo) { pullRequest(number: $number) { state headRefOid } } }',
      variables: { owner: item.pr.owner, repo: item.pr.repo, number: item.pr.number } }, config.token, run, now, () => {}, 'new review head check');
  const current = data?.repository?.pullRequest;
  if (!current?.headRefOid || current.state !== 'OPEN') return current ? 'This PR is closed. Reopen it before requesting a new review.' : 'The current PR head could not be read. Try again.';
  if (item.pr.headSha !== current.headRefOid) delete item.pr.diffId;
  item.pr.headSha = current.headRefOid;
  item.pr.state = current.state;
  writeReview({ ...item, updatedAt: new Date(now).toISOString() });
  const result = newReviewRound(key, now);
  if (typeof result === 'string') return result;
  draftReviews(config.identity, () => {}, now, undefined, { token: config.token, run });
  return undefined;
}

export function removeReviewCheckout(item: ReviewItem, round: ReviewRound, log: (m: string) => void = () => {}): void {
  const dir = reviewCheckoutDir(item.key, round.id);
  if (!dir || !fs.existsSync(dir)) return;
  const repo = item.pr.repoKey ? loadConfig().repos[item.pr.repoKey]?.path : undefined;
  const git = (...args: string[]) => (repo ? spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8', timeout: 60_000, windowsHide: true }) : undefined);
  git('worktree', 'remove', '--force', dir);
  if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
  git('worktree', 'prune');
  log(`${item.key}: removed the review checkout of round ${round.id}`);
}
