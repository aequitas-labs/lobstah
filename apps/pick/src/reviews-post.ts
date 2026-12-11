import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  dismissReview,
  answeredAt,
  listReviews as storedReviews,
  readStatusLog,
  standingQuestion,
  reviewSettings,
  reviewRefreshPolicy,
  reviewDraftFingerprint,
  roleMarker,
  reviewDir,
  tryDirLock,
  newReviewRound,
  dispatchWasCancelled,
  loadConfig,
  reviewCanPublish,
  reviewDraftCoversHead,
  latestRound,
  markReviewPosted,
  recordReviewSuccess,
  readReview,
  readRoundDraft,
  recordGitHubResponse,
  redraftReview,
  reviewMarker,
  hasReviewMarker,
  reviewRoundDir,
  unchangedReviewMarker,
  writeReview,
  acknowledgeReview,
  reviewDecisionBody,
  reviewThreadReplies,
  sameGithubLogin,
  unansweredReviewDecisions,
  heldDecisionNoticeBody,
  answerReviewDecision,
  reviewDecisionGeneration,
  heldDecisionNoticeMarker,
  reviewHeldOnDecisions,
  reviewMechanicsDiagnostics,
} from '@lobstah/core';
import type { PublishRetry, HeldDecisionNotice, ReviewCallFailure, ReviewComment, ReviewDecision, ReviewDecisionAnswer, ReviewItem, ReviewRound, ReviewMemory, ReviewThreadCall } from '@lobstah/core';
import { configuredReviewApprovers, loadPickupConfig } from './config.js';
import { reviewReplyAnswers } from './review-reply.js';
import { notifyReview } from './review-notify.js';
import type { ReviewNotifyOptions } from './review-notify.js';
import { resolveViewerLogin } from './viewer-login.js';
import { GITHUB_CALL_DEADLINE_MS, recordRateLimitedResponse, responseHeaders } from './github-rate-limit.js';
import { reviewIntakeHold, reviewIntakeHoldText } from './review-intake-holds.js';

const API = 'https://api.github.com';

export type ReviewEvent = 'COMMENT' | 'REQUEST_CHANGES' | 'APPROVE';

export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<Response>;

export type PostResult = { posted: true; reviewId: string; by: string } | { posted: false; why: string; failure?: ReviewCallFailure };

export type StageResult = { staged: true; reviewId: string } | { staged: false; why: string; failure?: ReviewCallFailure };

export type PostBy = 'cli' | 'auto' | 'glass' | 'slack';

type Opts = ReviewNotifyOptions & { identity?: string; token?: () => string; fetch?: FetchLike; now?: number; callDeadlineMs?: number };

class GitHubError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export const GITHUB_UNREACHABLE = "GitHub couldn't be reached. Try again in a moment.";

const READ_RETRY_MS = 500;
const MAX_FETCH_CAUSE_DEPTH = 4;
const REVIEWS_PER_PAGE = 100;
const MIN_DESCRIPTIVE_TITLE_CHARS = 24;
const MIN_DESCRIPTIVE_TITLE_WORDS = 4;
const MIN_REPEATED_EXPLANATION_CHARS = 40;

export class GitHubUnreachable extends Error {
  constructor(
    public readonly call: string,
    public readonly networkCause: string,
  ) {
    super(GITHUB_UNREACHABLE);
  }
}

export function fetchFailureCause(err: unknown): string {
  let current: unknown = err;
  for (let depth = 0; depth < MAX_FETCH_CAUSE_DEPTH && current instanceof Error && current.message === 'fetch failed' && current.cause !== undefined; depth++)
    current = current.cause;
  return describeError(current);
}

function describeError(err: unknown): string {
  if (!(err instanceof Error)) return String(err);
  const code = (err as Error & { code?: unknown }).code;
  const message = err.message || err.name;
  const own = typeof code === 'string' && code !== message ? `${code}: ${message}` : message;
  const members = err instanceof AggregateError ? [...new Set(err.errors.map(describeError))] : [];
  return members.length ? `${own} (${members.join('; ')})` : own;
}

export function reviewFailureLogText(out: { why: string; failure?: ReviewCallFailure }): string {
  return out.failure ? `${out.why} (${out.failure.call}: ${out.failure.cause})` : out.why;
}

function callFailure(err: unknown, step: ReviewCallFailure['step'], at: string): ReviewCallFailure | undefined {
  return err instanceof GitHubUnreachable ? { at, step, call: err.call, cause: err.networkCause } : undefined;
}

export class GitHubRateLimited extends GitHubError {
  constructor(status: number, message: string, public readonly retryAt: number | undefined) {
    super(status, message);
  }
}

export function withCallDeadline(f: FetchLike, deadlineMs: number = GITHUB_CALL_DEADLINE_MS): FetchLike {
  return (url, init) => f(url, { ...init, signal: AbortSignal.timeout(deadlineMs) });
}

async function github<T>(f: FetchLike, token: string, method: string, url: string, body?: unknown): Promise<T> {
  const init = {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      accept: 'application/vnd.github+json',
      'user-agent': 'lobstah-pick',
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  };
  let res: Response;
  for (let attempt = 1; ; attempt++) {
    try {
      res = await f(`${API}${url}`, init);
      break;
    } catch (err) {
      const readMayRetryOnce = method === 'GET' && attempt === 1;
      if (readMayRetryOnce) {
        await new Promise(resolve => setTimeout(resolve, READ_RETRY_MS));
        continue;
      }
      throw new GitHubUnreachable(`${method} ${url}`, fetchFailureCause(err));
    }
  }
  const headers = responseHeaders(res);
  recordGitHubResponse(headers, { success: res.ok });
  try {
    if (!res.ok) {
      const text = await res.text();
      const message = `GitHub ${method} ${url}: ${res.status} ${text.slice(0, 300)}`;
      const limited = recordRateLimitedResponse(res.status, headers, text);
      throw limited ? new GitHubRateLimited(res.status, message, limited.retryAt) : new GitHubError(res.status, message);
    }
    const result = (res.status === 204 ? undefined : await res.json()) as T;
    if (method === 'POST' && /\/reviews(?:\/\d+\/events)?$/.test(url) && (body as { event?: string } | undefined)?.event) recordReviewSuccess('post');
    return result;
  } catch (err) {
    if (err instanceof GitHubError) throw err;
    throw new GitHubUnreachable(`${method} ${url}`, fetchFailureCause(err));
  }
}

const MAX_PUBLISH_ATTEMPTS = 5;
const FIRST_PUBLISH_RETRY_MS = 60_000;
const LONGEST_PUBLISH_RETRY_MS = 30 * 60_000;

function transientFailure(err: unknown): boolean {
  return err instanceof GitHubUnreachable || err instanceof GitHubRateLimited || (err instanceof GitHubError && (err.status >= 500 || err.status === 408));
}

function nextPublishRetry(round: ReviewRound, step: PublishRetry['step'], err: unknown, now: number): PublishRetry | undefined {
  if (!transientFailure(err)) return undefined;
  const attempts = (round.publishRetry?.step === step ? round.publishRetry.attempts : 0) + 1;
  if (attempts >= MAX_PUBLISH_ATTEMPTS) return { step, attempts, maxAttempts: MAX_PUBLISH_ATTEMPTS };
  const backoff = Math.min(FIRST_PUBLISH_RETRY_MS * 2 ** (attempts - 1), LONGEST_PUBLISH_RETRY_MS);
  const rateLimitEnds = err instanceof GitHubRateLimited ? err.retryAt ?? 0 : 0;
  return { step, attempts, maxAttempts: MAX_PUBLISH_ATTEMPTS, retryAt: new Date(Math.max(now + backoff, rateLimitEnds)).toISOString() };
}

function publishFailureReason(step: PublishRetry['step'], why: string, retry: PublishRetry | undefined): string {
  return retry && !retry.retryAt ? `${step} failed after ${retry.attempts} attempts: ${why}` : `${step} failed: ${why}`;
}

function recordPublishFailure(round: ReviewRound, retry: PublishRetry | undefined, step: PublishRetry['step'], why: string, failure: ReviewCallFailure | undefined): void {
  round.reason = publishFailureReason(step, why, retry);
  if (failure) round.lastFailure = failure;
  if (retry) round.publishRetry = retry;
  else delete round.publishRetry;
}

interface GitHubReview { id: number; html_url?: string; state: string; body?: string | null; user?: { login: string } }

function isLobstahReview(review: GitHubReview): boolean {
  return /<!-- lobstah:review [^\r\n]+? -->/.test(review.body ?? '');
}

async function listReviews(f: FetchLike, token: () => string, base: string): Promise<GitHubReview[]> {
  const reviews: GitHubReview[] = [];
  for (let page = 1; ; page++) {
    const batch = await github<GitHubReview[]>(f, token(), 'GET', `${base}?per_page=${REVIEWS_PER_PAGE}${page > 1 ? `&page=${page}` : ''}`);
    reviews.push(...batch);
    if (batch.length < REVIEWS_PER_PAGE) return reviews;
  }
}

function context(key: string, opts: Opts): { r: ReviewRound; token: () => string; tokenSource: string; f: FetchLike; at: string; base: string } | string {
  const item = readReview(key);
  const r = item && latestRound(item);
  if (!item || !r) return `no review item ${key}`;
  const config = opts.token ? undefined : loadPickupConfig();
  const token = opts.token ?? config?.reviews?.token ?? config?.githubIdentity?.token;
  if (!token) return 'reviews need an identity and token source';
  const tokenSource = opts.token ? 'supplied' : config?.reviews ? 'reviews' : 'pickup.github';
  return { r, token, tokenSource, f: withCallDeadline(opts.fetch ?? (fetch as FetchLike), opts.callDeadlineMs), at: new Date(opts.now ?? Date.now()).toISOString(), base: `/repos/${item.pr.owner}/${item.pr.repo}/pulls/${item.pr.number}/reviews` };
}

function saveRound(key: string, roundId: string, change: (r: ReviewRound) => void, at: string): void {
  const fresh = readReview(key);
  const round = fresh?.rounds.find((x) => x.id === roundId);
  if (!fresh || !round) return;
  change(round);
  writeReview({ ...fresh, updatedAt: at });
}

function recordReviewerIdentityHold(key: string, roundId: string, why: string, at: string): void {
  saveRound(key, roundId, round => {
    if (!round.reason || round.reason === round.identityHold) round.reason = why;
    round.identityHold = why;
  }, at);
}

function clearReviewerIdentityHold(key: string, roundId: string, at: string): void {
  saveRound(key, roundId, round => {
    if (round.reason === round.identityHold) delete round.reason;
    delete round.identityHold;
  }, at);
}

export const RECEIPT_LEASE_MS = 15 * 60_000;

interface ReceiptRecord {
  by: string;
  startedAt: string;
  pid?: number;
  reviewId?: string;
  recoveredFrom?: Omit<ReceiptRecord, 'recoveredFrom'>;
}

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function readReceipt(file: string): ReceiptRecord | undefined {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as ReceiptRecord;
  } catch {
    return undefined;
  }
}

function writeNewReceipt(file: string, record: ReceiptRecord): boolean {
  try {
    fs.writeFileSync(file, JSON.stringify(record), { flag: 'wx' });
    return true;
  } catch {
    return false;
  }
}

function receiptOrphaned(file: string, record: ReceiptRecord | undefined, completedCounts: boolean, now: number): boolean {
  if (!record) return Date.now() - (fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? Date.now()) >= RECEIPT_LEASE_MS;
  if (record.reviewId) return !completedCounts;
  const startedAt = Date.parse(record.startedAt);
  if (!Number.isFinite(startedAt) || now - startedAt >= RECEIPT_LEASE_MS) return true;
  return record.pid !== undefined && !processAlive(record.pid);
}

function claimOnceOnlyReceipt(key: string, roundId: string, name: string, by: string, at: string, completedCounts = false): string | undefined {
  const file = path.join(reviewRoundDir(key, roundId)!, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const claim: ReceiptRecord = { by, startedAt: at, pid: process.pid };
  if (writeNewReceipt(file, claim)) return file;
  const orphan = readReceipt(file);
  if (!fs.existsSync(file) || !receiptOrphaned(file, orphan, completedCounts, Date.parse(at))) return undefined;
  const parked = `${file}.orphan-${process.pid}-${Date.now()}`;
  try { fs.renameSync(file, parked); }
  catch { return undefined; }
  fs.rmSync(parked, { force: true });
  return writeNewReceipt(file, { ...claim, ...(orphan ? { recoveredFrom: { by: orphan.by, startedAt: orphan.startedAt, ...(orphan.pid ? { pid: orphan.pid } : {}), ...(orphan.reviewId ? { reviewId: orphan.reviewId } : {}) } } : {}) }) ? file : undefined;
}

interface InlineComment { path: string; line: number; side: 'LEFT' | 'RIGHT'; body: string }

function inlineComments(comments: ReviewComment[], r: ReviewRound): InlineComment[] {
  return comments.map((x) => ({ path: x.path, line: x.line, side: x.side ?? 'RIGHT', body: `${publishableBody(x.body)}\n\n${reviewMarker(r.id)}` }));
}

const UNPLACEABLE_COMMENT = /\b(?:path|line|position|start_line|start line) could not be resolved\b/i;
const MAX_PR_FILE_PAGES = 30;

function commentCouldNotBePlaced(err: unknown): boolean {
  return err instanceof GitHubError && err.status === 422 && UNPLACEABLE_COMMENT.test(err.message);
}

interface PullFile { filename: string; patch?: string }
type DiffLines = Record<'LEFT' | 'RIGHT', Set<number>>;

function diffLines(patch: string): DiffLines {
  const lines: DiffLines = { LEFT: new Set(), RIGHT: new Set() };
  let left = 0, right = 0;
  for (const text of patch.split('\n')) {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(text);
    if (hunk) { left = Number(hunk[1]); right = Number(hunk[2]); continue; }
    if (text.startsWith('-')) lines.LEFT.add(left++);
    else if (text.startsWith('+')) lines.RIGHT.add(right++);
    else if (!text.startsWith('\\')) { lines.LEFT.add(left++); lines.RIGHT.add(right++); }
  }
  return lines;
}

async function placeableInDiff(gh: { f: FetchLike; token: () => string; base: string }): Promise<(comment: ReviewComment) => boolean> {
  const files = new Map<string, DiffLines>();
  try {
    for (let page = 1; page <= MAX_PR_FILE_PAGES; page++) {
      const batch = await github<PullFile[]>(gh.f, gh.token(), 'GET', `${gh.base.replace(/\/reviews$/, '/files')}?per_page=100&page=${page}`);
      for (const file of batch) if (file.patch) files.set(file.filename, diffLines(file.patch));
      if (batch.length < 100) break;
    }
  } catch {
    return () => false;
  }
  return (comment) => files.get(comment.path)?.[comment.side ?? 'RIGHT'].has(comment.line) === true;
}

function unplacedCommentNotes(comments: readonly ReviewComment[]): string {
  return comments.map((comment) => `\`${comment.path}:${comment.line}\` ${publishableBody(comment.body)}`).join('\n\n');
}

async function sendPlacingComments<T>(
  comments: ReviewComment[],
  gh: { f: FetchLike; token: () => string; base: string },
  send: (placed: ReviewComment[], unplaced: ReviewComment[]) => Promise<T>,
): Promise<T> {
  try {
    return await send(comments, []);
  } catch (err) {
    if (!commentCouldNotBePlaced(err) || !comments.length) throw err;
    const placeable = await placeableInDiff(gh);
    const misplaced = comments.filter((comment) => !placeable(comment));
    const unplaced = misplaced.length ? misplaced : comments;
    return send(comments.filter((comment) => !unplaced.includes(comment)), unplaced);
  }
}

function publishableBody(body: string): string {
  return body.replace(/(?:\*\*|__|\*)?draft only\s*[;:.—–-]\s*nothing (?:was|has been) posted(?: to github)?\.?(?:\*\*|__|\*)?/gi, '').trim();
}

function sameFinding(left: ReviewComment, right: ReviewComment): boolean {
  if (left.path !== right.path || left.line !== right.line || (left.side ?? 'RIGHT') !== (right.side ?? 'RIGHT')) return false;
  if (left.findingId && right.findingId) return left.findingId === right.findingId;
  const normalize = (body: string): string => publishableBody(body).toLowerCase()
    .replace(/\[(?:p[0-3]|blocking)\]|\bblocking\s*:/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const a = normalize(left.body), b = normalize(right.body);
  if (a === b) return true;
  const title = (body: string): string | undefined => /^\s*(?:\*\*|#+\s+)([^\n]+?)(?:\*\*|\n|$)/.exec(body)?.[1];
  const leftTitle = title(left.body), rightTitle = title(right.body);
  if (leftTitle && rightTitle) {
    const description = normalize(leftTitle);
    const descriptive = description.length >= MIN_DESCRIPTIVE_TITLE_CHARS && description.split(' ').length >= MIN_DESCRIPTIVE_TITLE_WORDS;
    return descriptive && description === normalize(rightTitle);
  }
  const substantiallyRepeated = Math.min(a.length, b.length) >= MIN_REPEATED_EXPLANATION_CHARS && (a.includes(b) || b.includes(a));
  if (substantiallyRepeated) return true;
  return false;
}

export function draftComments(draft: { comments: ReviewComment[]; blocking: ReviewComment[] }): ReviewComment[] {
  return [
    ...draft.comments.filter(comment => !draft.blocking.some(blocker => sameFinding(comment, blocker))),
    ...draft.blocking.filter((blocker, index) => !draft.blocking.slice(0, index).some(previous => sameFinding(previous, blocker)))
      .map(blocker => ({ ...blocker, body: `**Blocking:** ${publishableBody(blocker.body)}` })),
  ];
}

function reviewBody(body: string, r: ReviewRound, decisions: ReviewDecision[], threads?: readonly ReviewThreadCall[], unplaced: readonly ReviewComment[] = []): string {
  const staleLine = r.state === 'stale' ? `\n\n_Drafted at ${r.headSha.slice(0, 7)}; the PR has moved since._` : '';
  const replies = reviewThreadReplies(r, threads, loadConfig().reviews.identity);
  const parts = [publishableBody(body), reviewDecisionBody(decisions, r.decisionAnswers), replies, unplacedCommentNotes(unplaced)];
  return `${parts.filter(Boolean).join('\n\n')}${staleLine}\n\n${reviewMarker(r.id)}`;
}

function generatedDraftContent(key: string): { bodies: string[]; comments: Set<string> } {
  const item = readReview(key)!;
  const bodies: string[] = [];
  const comments = new Set<string>();
  for (const round of item.rounds) {
    for (const receipt of [round.staged, round.pendingReview]) {
      if (receipt?.generatedBody) bodies.push(receipt.generatedBody);
      for (const body of receipt?.generatedComments ?? []) comments.add(body.trim());
    }
    const current = readRoundDraft(key, round.id);
    const drafts: Array<Pick<ReviewMemory, 'body' | 'comments' | 'blocking' | 'decisions' | 'decisionAnswers'> & { threads?: ReviewThreadCall[] }> = [
      ...(round.previousReviews ?? []), ...('error' in current ? [] : [current]),
    ];
    for (const draft of drafts) {
      bodies.push(reviewBody(draft.body, { ...round, state: 'drafted', decisionAnswers: draft.decisionAnswers }, draft.decisions ?? [], draft.threads));
      bodies.push(draftComments(draft).map(comment => `${comment.path}:${comment.line}\n\n${publishableBody(comment.body)}`).join('\n\n'));
      for (const comment of inlineComments(draftComments(draft), round)) comments.add(comment.body.trim());
    }
  }
  return { bodies: [...new Set(bodies.filter(Boolean))].sort((left, right) => right.length - left.length), comments };
}

function replaceGeneratedDraft(body: string, generated: readonly string[], replacement: string): string {
  let retained = body;
  for (const passage of generated) retained = retained.split(passage).join('');
  retained = retained.replace(/^(?:\s*---\s*)+|(?:\s*---\s*)+$/g, '').trim();
  return [retained, replacement].filter(Boolean).join('\n\n---\n\n');
}

interface PendingComment { id: number; body: string; path: string; line?: number | null; original_line?: number | null }

async function pendingComments(reviewId: number, gh: { f: FetchLike; token: () => string; base: string }): Promise<PendingComment[]> {
  const comments: PendingComment[] = [];
  for (let page = 1; ; page++) {
    const batch = await github<PendingComment[]>(gh.f, gh.token(), 'GET', `${gh.base}/${reviewId}/comments?per_page=100&page=${page}`);
    comments.push(...batch);
    if (batch.length < 100) return comments;
  }
}

function pendingReviewHasHumanEdits(key: string, reviewId: number, body: string, comments: readonly PendingComment[]): boolean {
  const generated = generatedDraftContent(key);
  const item = readReview(key)!;
  const receipt = item.rounds.flatMap(round => [round.staged, round.pendingReview]).find(candidate => candidate?.reviewId === String(reviewId));
  const bodies = receipt?.generatedBody === undefined ? generated.bodies : [receipt.generatedBody];
  if (!bodies.some(candidate => candidate.trim() === body.trim())) return true;
  if (comments.some(comment => !generated.comments.has(comment.body.trim()))) return true;
  const expected = receipt?.generatedComments;
  return expected !== undefined && JSON.stringify(expected.map(text => text.trim()).sort()) !== JSON.stringify(comments.map(comment => comment.body.trim()).sort());
}

function holdEditedReview(key: string, roundId: string, at: string): void {
  saveRound(key, roundId, round => {
    round.humanEditedDraft = true;
    Object.assign(round, reviewRefreshPolicy(round));
  }, at);
}

async function clearGeneratedComments(key: string, round: ReviewRound, reviewId: number, known: ReadonlySet<string>,
  gh: { f: FetchLike; token: () => string; base: string }): Promise<void> {
  const endpoint = gh.base.replace(/\/pulls\/\d+\/reviews$/, '/pulls/comments');
  for (const comment of await pendingComments(reviewId, gh)) {
    if (!comment.path || !known.has(comment.body?.trim())) continue;
    const pending = await github<{ state: string }>(gh.f, gh.token(), 'GET', `${gh.base}/${reviewId}`);
    if (pending.state !== 'PENDING') throw new Error('This review was already sent from the review tool.');
    const current = await github<{ body: string }>(gh.f, gh.token(), 'GET', `${endpoint}/${comment.id}`);
    if (current.body?.trim() !== comment.body.trim()) continue;
    const refused = postRefusal(key, round, 'cli');
    if (refused) throw new Error(refused);
    await github(gh.f, gh.token(), 'DELETE', `${endpoint}/${comment.id}`);
  }
}

export async function stageReview(key: string, opts: Opts = {}): Promise<StageResult> {
  const c = context(key, opts);
  if (typeof c === 'string') return { staged: false, why: c };
  const { r, token, tokenSource, f, at, base } = c;
  if (r.staged) return { staged: false, why: `${key}: this round is already staged` };
  if (r.state !== 'drafted') return { staged: false, why: `${key}: the newest round is ${r.state}; only a fresh draft is staged` };
  const refused = postRefusal(key, r, 'cli');
  if (refused) return { staged: false, why: refused };
  const draft = readRoundDraft(key, r.id);
  if ('error' in draft) return { staged: false, why: `${key}: ${draft.error}` };
  const lock = claimOnceOnlyReceipt(key, r.id, 'staged.json', 'stage', at);
  if (!lock) return { staged: false, why: `${key}: staging this round is already in flight or done` };
  try {
    const existing = await listReviews(f, token, base);
    const prior = existing.find((x) => String(x.id) === r.pendingReview?.reviewId) ?? existing.find((x) => hasReviewMarker(x.body, r.id));
    if (prior && prior.state !== 'PENDING') {
      markReviewPosted(key, r.id, { reviewId: String(prior.id), by: 'review tool', at });
      return { staged: false, why: `${key}: already sent (review ${prior.id})` };
    }
    const refused = postRefusal(key, r, 'cli');
    if (refused) { fs.rmSync(lock, { force: true }); return { staged: false, why: refused }; }
    const drafts = existing.filter(review => review.state === 'PENDING');
    const personal = drafts.filter(review => !isLobstahReview(review));
    if (personal.length) {
      let identity: string;
      try { identity = loadConfig().reviews.identity ?? await resolveViewerLogin(token(), tokenSource, f); }
      catch (error) {
        const why = `Reviewer identity lookup failed: ${error instanceof Error ? error.message : String(error)}`;
        saveRound(key, r.id, round => {
          round.stagingHold = { cause: 'identity-lookup', recovery: 'Restore reviewer credentials, then wait for staging to retry. Keep the personal pending review.' };
          round.reason = why;
        }, at);
        fs.rmSync(lock, { force: true });
        return { staged: false, why };
      }
      if (personal.some(review => review.user && sameGithubLogin(review.user.login, identity))) {
        fs.rmSync(lock, { force: true });
        const why = 'You have a pending review on this PR. Send or delete it before staging a new draft.';
        saveRound(key, r.id, round => {
          round.stagingHold = { cause: 'pending-review-conflict', recovery: 'The reviewer must explicitly send or delete the personal pending review on GitHub. Staging retries afterwards.' };
          round.reason = why;
        }, at);
        return { staged: false, why };
      }
    }
    if (r.stagingHold) saveRound(key, r.id, round => {
      delete round.stagingHold;
      delete round.reason;
    }, at);
    const pending = prior && isLobstahReview(prior) ? prior : drafts.find(isLobstahReview);
    let generatedBody = reviewBody(draft.body, r, draft.decisions, draft.threads);
    let created = false;
    let placedComments: ReviewComment[] = draftComments(draft);
    let id: number;
    const createPending = async (preservedBody = ''): Promise<number> => {
      const refused = postRefusal(key, r, 'cli');
      if (refused) throw new Error(refused);
      created = true;
      return sendPlacingComments(draftComments(draft), { f, token, base }, async (placed, unplaced) => {
        const body = reviewBody(draft.body, r, draft.decisions, draft.threads, unplaced);
        const pendingId = (await github<{ id: number }>(f, token(), 'POST', base, {
          commit_id: readReview(key)!.pr.headSha,
          body: [preservedBody, body].filter(Boolean).join('\n\n---\n\n'),
          comments: inlineComments(placed, r),
        })).id;
        generatedBody = body;
        placedComments = placed;
        return pendingId;
      });
    };
    if (pending) {
      const live = await github<{ state: string; body?: string | null; commit_id?: string }>(f, token(), 'GET', `${base}/${pending.id}`);
      if (live.state !== 'PENDING') {
        markReviewPosted(key, r.id, { reviewId: String(pending.id), by: 'review tool', at });
        return { staged: false, why: `${key}: already sent (review ${pending.id})` };
      }
      const generated = generatedDraftContent(key);
      if (r.refresh && !r.manualPublishOnly && pendingReviewHasHumanEdits(key, pending.id, live.body ?? '', await pendingComments(pending.id, { f, token, base })))
        holdEditedReview(key, r.id, at);
      if (live.commit_id && live.commit_id !== readReview(key)!.pr.headSha) {
        const comments = await pendingComments(pending.id, { f, token, base });
        const handwritten = comments.filter(comment => comment.path && !generated.comments.has(comment.body.trim()));
        const preservedBody = [replaceGeneratedDraft(live.body ?? '', generated.bodies, ''),
          ...handwritten.map(comment => `${comment.path}:${comment.line ?? comment.original_line ?? '?'}\n\n${comment.body}`),
        ].filter(Boolean).join('\n\n---\n\n');
        saveRound(key, r.id, round => { round.pendingReview = { reviewId: String(pending.id), at, preservedBody }; }, at);
        const confirmed = await github<{ state: string; body?: string | null }>(f, token(), 'GET', `${base}/${pending.id}`);
        const currentComments = await pendingComments(pending.id, { f, token, base });
        if (confirmed.state !== 'PENDING' || confirmed.body !== live.body || JSON.stringify(currentComments) !== JSON.stringify(comments))
          throw new Error('The pending review changed during refresh. It will be checked again.');
        const refused = postRefusal(key, r, 'cli');
        if (refused) throw new Error(refused);
        await github(f, token(), 'DELETE', `${base}/${pending.id}`);
        id = await createPending(preservedBody);
      } else {
        const findings = draftComments(draft).map(comment => `${comment.path}:${comment.line}\n\n${publishableBody(comment.body)}`).join('\n\n');
        generatedBody = [generatedBody, findings].filter(Boolean).join('\n\n');
        const body = replaceGeneratedDraft(live.body ?? '', generated.bodies, generatedBody);
        const refused = postRefusal(key, r, 'cli');
        if (refused) throw new Error(refused);
        if (body !== live.body) await github(f, token(), 'PUT', `${base}/${pending.id}`, { body });
        await clearGeneratedComments(key, r, pending.id, generated.comments, { f, token, base });
        id = pending.id;
      }
    } else id = await createPending(r.pendingReview?.preservedBody);
    fs.writeFileSync(lock, JSON.stringify({ reviewId: String(id), at }));
    saveRound(
      key,
      r.id,
      (x) => {
        x.staged = { reviewId: String(id), at, generatedBody, generatedComments: !created ? [] : inlineComments(placedComments, r).map(comment => comment.body) };
        delete x.pendingReview;
        delete x.stagingHold;
        delete x.refresh;
        delete x.reason;
        delete x.publishRetry;
      },
      at,
    );
    return { staged: true, reviewId: String(id) };
  } catch (err) {
    fs.rmSync(lock, { force: true });
    const why = err instanceof Error ? err.message : String(err);
    const failure = callFailure(err, 'stage', at);
    const retry = nextPublishRetry(r, 'stage', err, Date.parse(at));
    saveRound(key, r.id, (x) => recordPublishFailure(x, retry, 'stage', why, failure), at);
    return { staged: false, why, ...(failure ? { failure } : {}) };
  }
}

function postRefusal(key: string, round: ReviewRound, by: PostBy): string | undefined {
  const item = readReview(key);
  const current = item && latestRound(item);
  if (!item || !current || current.id !== round.id || current.state !== 'drafted')
    return `${key}: this round is no longer ready to publish`;
  const draft = readRoundDraft(key, current.id);
  if ('error' in draft) return `${key}: ${draft.error}`;
  if (!reviewDraftCoversHead(item, current, draft)) return `${key}: this round is no longer ready to publish`;
  if (unansweredReviewDecisions({ ...current, decisions: draft.decisions }).length) return 'Answer every decision before posting this review.';
  if (by === 'auto' && item.mutedAt) return `${key}: automatic posting is disabled while this PR is muted`;
  if (current.dispatch && dispatchWasCancelled(current.dispatch, 'chore')) return `${key}: the review job was cancelled`;
  if (by === 'auto' && !reviewCanPublish(loadConfig().reviews, item.pr.repoKey, current)) return `${key}: automatic publishing is off for this round`;
  return undefined;
}

async function approveWithoutDraft(key: string, opts: Opts & { by: PostBy }): Promise<PostResult> {
  if (opts.by !== 'glass') return { posted: false, why: 'Approve anyway requires your click in the glass' };
  const c = context(key, opts);
  if (typeof c === 'string') return { posted: false, why: c };
  const { r, token, f, at, base } = c;
  const item = readReview(key)!;
  if (['CLOSED', 'MERGED'].includes(item.pr.state ?? '')) return { posted: false, why: 'This PR is closed or merged.' };
  const lock = claimOnceOnlyReceipt(key, r.id, 'approved.json', 'glass', at, true);
  if (!lock) return { posted: false, why: 'An approval of this round is already in flight or done.' };
  const marker = reviewMarker(`${r.id}-approve`);
  const finish = (reviewId: string, head: string, htmlUrl?: string): PostResult => {
    const fresh = readReview(key)!;
    const round = fresh.rounds.find(round => round.id === r.id)!;
    if (fresh.pr.headSha !== head) { delete fresh.pr.diffId; delete fresh.pr.baseSha; }
    fresh.pr.headSha = head;
    Object.assign(round, { headSha: head, verdict: 'approve', blocking: [] });
    round.diffId = fresh.pr.diffId;
    round.baseSha = fresh.pr.baseSha;
    writeReview(fresh);
    fs.writeFileSync(lock, JSON.stringify({ reviewId, by: 'glass', at }));
    markReviewPosted(key, r.id, { reviewId, by: 'glass', at, verdict: 'approve', event: 'APPROVE' });
    notifyPublishedReview(key, r.id, reviewId, 'APPROVE', at, opts, htmlUrl);
    return { posted: true, reviewId, by: 'glass' };
  };
  try {
    const existing = await github<Array<{ id: number; html_url?: string; state: string; body?: string; commit_id?: string }>>(f, token(), 'GET', `${base}?per_page=100`);
    const approved = existing.find(review => review.state === 'APPROVED' && review.body?.includes(marker));
    if (approved) return finish(String(approved.id), approved.commit_id ?? r.headSha, approved.html_url);
    let current = await github<{ state: string; head: { sha: string } }>(f, token(), 'GET', base.replace(/\/reviews$/, ''));
    if (current.state !== 'open' || !current.head?.sha) throw new Error('This PR is closed or merged.');
    const pendingIds = new Set([
      ...(r.staged ? [r.staged.reviewId] : []),
      ...(r.pendingReview ? [r.pendingReview.reviewId] : []),
      ...existing.filter(review => review.state === 'PENDING' && hasReviewMarker(review.body, r.id)).map(review => String(review.id)),
    ]);
    for (const reviewId of pendingIds) {
      try {
        const pending = await github<{ state: string }>(f, token(), 'GET', `${base}/${reviewId}`);
        if (pending.state === 'PENDING') await github(f, token(), 'DELETE', `${base}/${reviewId}`);
      } catch (error) {
        if (!(error instanceof GitHubError && error.status === 404)) throw error;
      }
    }
    if (pendingIds.size) {
      current = await github<{ state: string; head: { sha: string } }>(f, token(), 'GET', base.replace(/\/reviews$/, ''));
      if (current.state !== 'open' || !current.head?.sha) throw new Error('This PR is closed or merged.');
    }
    if (latestRound(readReview(key)!)?.id !== r.id) throw new Error('A new review round opened. Approve it from the updated row.');
    const posted = await github<{ id: number; html_url?: string }>(f, token(), 'POST', base, { commit_id: current.head.sha, event: 'APPROVE', body: marker });
    return finish(String(posted.id), current.head.sha, posted.html_url);
  } catch (error) {
    fs.rmSync(lock, { force: true });
    const failure = callFailure(error, 'post', at);
    if (failure) saveRound(key, r.id, (x) => { x.lastFailure = failure; }, at);
    return { posted: false, why: error instanceof Error ? error.message : String(error), ...(failure ? { failure } : {}) };
  }
}

export function unchangedNoticeBody(round: ReviewRound, sinceHeadSha: string): string {
  return `No changes since my review on ${sinceHeadSha.slice(0, 7)}; my earlier comments still stand.\n\n${unchangedReviewMarker(round.id)}`;
}

export async function postUnchangedNotice(key: string, opts: Opts = {}): Promise<PostResult> {
  const c = context(key, opts);
  if (typeof c === 'string') return { posted: false, why: c };
  const { r, token, f, at, base } = c;
  if (r.state !== 'returned' || r.unchanged?.notice !== 'pending') return { posted: false, why: `${key}: no notice is waiting to be posted` };
  const sinceHeadSha: string = r.unchanged.sinceHeadSha;
  const lock = claimOnceOnlyReceipt(key, r.id, 'unchanged.json', 'auto', at);
  if (!lock) return { posted: false, why: `${key}: the notice is already being posted` };
  const finish = (reviewId: string): PostResult => {
    fs.writeFileSync(lock, JSON.stringify({ reviewId, by: 'auto', at }));
    saveRound(key, r.id, (round) => {
      Object.assign(round, { postedAt: at, postedReviewId: reviewId, postedEvent: 'COMMENT', by: 'auto' });
      round.unchanged = { sinceHeadSha, notice: 'posted' };
      delete round.lastFailure;
    }, at);
    return { posted: true, reviewId, by: 'auto' };
  };
  try {
    const marker = unchangedReviewMarker(r.id);
    const sent =(await listReviews(f, token, base)).find(review => review.state !== 'PENDING' && review.body?.includes(marker));
    if (sent) return finish(String(sent.id));
    const posted = await github<{ id: number }>(f, token(), 'POST', base, { commit_id: r.headSha, event: 'COMMENT', body: unchangedNoticeBody(r, sinceHeadSha) });
    return finish(String(posted.id));
  } catch (error) {
    fs.rmSync(lock, { force: true });
    const failure = callFailure(error, 'post', at);
    if (failure) saveRound(key, r.id, (x) => { x.lastFailure = failure; }, at);
    return { posted: false, why: error instanceof Error ? error.message : String(error), ...(failure ? { failure } : {}) };
  }
}

function notifyPublishedReview(key: string, roundId: string, reviewId: string, event: ReviewEvent, at: string, opts: Opts, htmlUrl?: string): void {
  const item = readReview(key);
  const round = item?.rounds.find(round => round.id === roundId);
  if (!item || !round || !claimOnceOnlyReceipt(key, roundId, 'published-notified.json', round.by ?? '', at)) return;
  const draft = readRoundDraft(key, roundId);
  const blockingCount = event === 'APPROVE' ? 0 : 'error' in draft ? round.blocking?.length ?? 0 : draft.blocking.length;
  const verdict = event === 'APPROVE' ? 'approve' : event === 'REQUEST_CHANGES' ? 'request changes' : 'comment';
  notifyReview(key, { kind: 'published', at, text: `Reviewed ${item.pr.owner}/${item.pr.repo}#${item.pr.number}: ${verdict} · ${blockingCount} blocking` }, 'published', opts, htmlUrl ?? `${item.pr.url}#pullrequestreview-${reviewId}`);
}

export async function postReview(key: string, opts: Opts & { by: PostBy; stale?: boolean; event?: ReviewEvent; approveAnyway?: boolean }): Promise<PostResult> {
  if (opts.approveAnyway) return approveWithoutDraft(key, opts);
  const c = context(key, opts);
  if (typeof c === 'string') return { posted: false, why: c };
  const { r, token, tokenSource, f, at, base } = c;
  if (r.state === 'posted') return { posted: false, why: `${key}: this round is already posted` };
  if (r.state === 'stale') return { posted: false, why: `${key}: the draft is stale; re-draft it before publishing` };
  if (r.state !== 'drafted') return { posted: false, why: `${key}: the newest round is ${r.state}; there is no draft to post` };
  const refused = postRefusal(key, r, opts.by);
  if (refused) return { posted: false, why: refused };
  const draft = readRoundDraft(key, r.id);
  if ('error' in draft) return { posted: false, why: `${key}: ${draft.error}` };
  const item = readReview(key)!;
  if (!reviewDraftCoversHead(item, r, draft)) return { posted: false, why: `${key}: the draft is stale; re-draft it before publishing` };
  const targetHead = item.pr.headSha;
  const event = opts.event ?? (opts.by === 'auto' && draft.verdict === 'approve' ? 'APPROVE' : draft.blocking.length ? 'REQUEST_CHANGES' : 'COMMENT');
  if (!['COMMENT', 'REQUEST_CHANGES', 'APPROVE'].includes(event)) return { posted: false, why: 'invalid review event' };
  const expected = draft.verdict === 'approve' ? 'APPROVE' : draft.blocking.length ? 'REQUEST_CHANGES' : 'COMMENT';
  if ((opts.by === 'glass' || opts.by === 'slack' || opts.by === 'cli') && event !== expected) return { posted: false, why: 'the action does not match the draft verdict' };
  if (opts.by === 'auto' && event !== expected) return { posted: false, why: 'automatic posting must follow the draft verdict' };
  if (event === 'APPROVE' && (!['glass', 'slack', 'auto', ...(opts.event === 'APPROVE' ? ['cli'] : [])].includes(opts.by) || draft.verdict !== 'approve' || draft.blocking.length)) return { posted: false, why: 'approval requires an approve verdict with no blocking findings' };
  if (event === 'REQUEST_CHANGES' && !draft.blocking.length) return { posted: false, why: 'request changes requires blocking findings' };
  if (opts.by === 'auto' && r.draftFingerprint && reviewDraftFingerprint(key, r.id) !== r.draftFingerprint) {
    holdEditedReview(key, r.id, at);
    return { posted: false, why: 'The local draft was edited. Inspect and send it manually.' };
  }
  if (opts.by === 'auto') {
    const holdIdentity = (why: string): PostResult => {
      recordReviewerIdentityHold(key, r.id, why, at);
      return { posted: false, why };
    };
    try {
      const identity = loadConfig().reviews.identity ?? opts.identity ?? loadPickupConfig().reviews?.identity;
      if (!identity) return holdIdentity('Automatic posting needs a reviewer identity. Configure reviews.identity and retry.');
      const author = await resolveViewerLogin(token(), tokenSource, f);
      if (!sameGithubLogin(author, identity)) return holdIdentity(`automatic posting is disabled because the GitHub token belongs to ${author}, not ${identity}. Configure a token for ${identity} to resume.`);
      clearReviewerIdentityHold(key, r.id, at);
    } catch (err) {
      return holdIdentity(`automatic posting could not confirm the configured reviewer identity: ${err instanceof Error ? err.message : String(err)}. Restore reviewer credentials to resume.`);
    }
  }
  const lock = claimOnceOnlyReceipt(key, r.id, 'posted.json', opts.by, at);
  if (!lock) return { posted: false, why: `${key}: a post of this round is already in flight or done` };
  try {
    const existing = await github<Array<{ id: number; html_url?: string; state?: string; body?: string | null }>>(f, token(), 'GET', `${base}?per_page=100`);
    const pending = r.staged && existing.find(review => String(review.id) === r.staged!.reviewId && review.state === 'PENDING');
    if (opts.by === 'auto' && pending && pendingReviewHasHumanEdits(key, Number(pending.id), pending.body ?? '', await pendingComments(Number(pending.id), { f, token, base }))) {
      holdEditedReview(key, r.id, at);
      fs.rmSync(lock, { force: true });
      return { posted: false, why: 'The pending review was edited. Inspect and send it manually.' };
    }
    const prior = existing.find((x) => hasReviewMarker(x.body, r.id) && x.state !== 'PENDING');
    if (prior) {
      fs.writeFileSync(lock, JSON.stringify({ reviewId: String(prior.id), by: 'another boat', at }));
      markReviewPosted(key, r.id, { reviewId: String(prior.id), by: 'another boat', at });
      notifyPublishedReview(key, r.id, String(prior.id), event, at, opts, prior.html_url);
      return { posted: true, reviewId: String(prior.id), by: 'another boat' };
    }
    const current = await github<{ head?: { sha?: string }; state?: string }>(f, token(), 'GET', base.replace(/\/reviews$/, ''));
    if (current.head?.sha !== targetHead || (current.state !== undefined && current.state !== 'open')) {
      fs.rmSync(lock, { force: true });
      saveRound(key, r.id, (x) => { x.state = 'stale'; x.reason = 'the PR head changed or closed before publishing; re-draft it'; delete x.publishRetry; }, at);
      return { posted: false, why: `${key}: the PR head changed or closed before publishing; re-draft it` };
    }
    const refused = postRefusal(key, r, opts.by);
    if (refused) {
      fs.rmSync(lock, { force: true });
      return { posted: false, why: refused };
    }
    const pendingBody = r.staged && existing.find(review => String(review.id) === r.staged!.reviewId)?.body;
    const decisions = reviewDecisionBody(draft.decisions, latestRound(readReview(key)!)!.decisionAnswers);
    const body = typeof pendingBody === 'string'
      ? [pendingBody, ...(decisions && !pendingBody.includes(decisions) ? [decisions] : [])].join('\n\n')
      : reviewBody(draft.body, latestRound(readReview(key)!)!, draft.decisions, draft.threads);
    const posted = r.staged
      ? await github<{ id: number; html_url?: string }>(f, token(), 'POST', `${base}/${r.staged.reviewId}/events`, { event, body })
      : await sendPlacingComments(draftComments(draft), { f, token, base }, (placed, unplaced) =>
          github<{ id: number; html_url?: string }>(f, token(), 'POST', base, {
            commit_id: targetHead,
            event,
            body: reviewBody(draft.body, latestRound(readReview(key)!)!, draft.decisions, draft.threads, unplaced),
            comments: inlineComments(placed, r),
          }));
    fs.writeFileSync(lock, JSON.stringify({ reviewId: String(posted.id), by: opts.by, at }));
    markReviewPosted(key, r.id, { reviewId: String(posted.id), by: opts.by, at, event });
    if (opts.by !== 'auto') acknowledgeReview(key, opts.now);
    notifyPublishedReview(key, r.id, String(posted.id), event, at, opts, posted.html_url);
    return { posted: true, reviewId: String(posted.id), by: opts.by };
  } catch (err) {
    fs.rmSync(lock, { force: true });
    const why = err instanceof Error ? err.message : String(err);
    const failure = callFailure(err, 'post', at);
    const retry = opts.by === 'auto' ? nextPublishRetry(r, 'post', err, Date.parse(at)) : undefined;
    saveRound(key, r.id, (x) => recordPublishFailure(x, retry, 'post', why, failure), at);
    return { posted: false, why, ...(failure ? { failure } : {}) };
  }
}

export async function settleStagedReview(key: string, opts: Opts = {}): Promise<'posted' | 'pending' | 'deleted' | 'unknown'> {
  const c = context(key, opts);
  if (typeof c === 'string' || !c.r.staged) return 'unknown';
  const { r, token, f, at, base } = c;
  try {
    const review = await github<{ id: number; state: string }>(f, token(), 'GET', `${base}/${r.staged!.reviewId}`);
    if (review.state === 'PENDING') return 'pending';
    if (review.state === 'DISMISSED') { dismissReview(key, 'review tool', opts.now); return 'deleted'; }
    markReviewPosted(key, r.id, { reviewId: String(review.id), by: 'review tool', at });
    return 'posted';
  } catch (err) {
    if (err instanceof GitHubError && err.status === 404) {
      dismissReview(key, 'review tool', opts.now);
      return 'deleted';
    }
    return 'unknown';
  }
}

async function discardStaged(key: string, opts: Opts): Promise<string | undefined> {
  const item = readReview(key);
  const newest = item && latestRound(item);
  if (!newest) return undefined;
  const c = context(key, opts);
  if (typeof c === 'string') return c;
  const { r, token, f, at, base } = c;
  const pending = r.staged ?? r.pendingReview;
  try {
    if (pending) {
      try {
        const review = await github<GitHubReview>(f, token(), 'GET', `${base}/${pending.reviewId}`);
        if (review.state !== 'PENDING') {
          markReviewPosted(key, r.id, { reviewId: pending.reviewId, by: 'review tool', at });
          return `${key}: this review was already sent from the review tool`;
        }
      } catch (err) {
        if (!(err instanceof GitHubError && err.status === 404)) throw err;
      }
    }
    for (const review of await listReviews(f, token, base)) {
      if (review.state === 'PENDING' && isLobstahReview(review))
        await github(f, token(), 'DELETE', `${base}/${review.id}`);
    }
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
  fs.rmSync(path.join(reviewRoundDir(key, r.id)!, 'staged.json'), { force: true });
  saveRound(key, r.id, (x) => { delete x.staged; delete x.pendingReview; delete x.refresh; }, at);
  return undefined;
}

export async function dismissReviewRound(key: string, by: string, opts: Opts = {}): Promise<string | undefined> {
  const why = await discardStaged(key, opts);
  if (why) return why;
  const out = dismissReview(key, by, opts.now);
  if (typeof out !== 'string') acknowledgeReview(key, opts.now);
  return typeof out === 'string' ? out : undefined;
}

export async function redraftReviewRound(key: string, opts: Opts & { newRound?: boolean; reviewerNotes?: string } = {}): Promise<string | undefined> {
  if (opts.newRound) {
    const out = newReviewRound(key, opts.now);
    return typeof out === 'string' ? out : undefined;
  }
  const item = readReview(key);
  const r = item && latestRound(item);
  if (r && !['drafted', 'stale', 'failed'].includes(r.state)) return `${key}: the newest round is ${r.state}; only a drafted, stale or failed round re-drafts`;
  if (r?.staged) fs.rmSync(path.join(reviewRoundDir(key, r.id)!, 'staged.json'), { force: true });
  const out = redraftReview(key, opts.now, opts.reviewerNotes);
  return typeof out === 'string' ? out : undefined;
}

export type HeldDecisionNoticeResult = 'posted' | 'updated' | 'removed' | 'unchanged' | { why: string };

const ROUNDS_STILL_DRAFTING: readonly ReviewRound['state'][] = ['requested', 'drafting', 'stale', 'failed'];

interface GitHubIssueComment { id: number; body?: string | null; user?: { login: string; type?: string } }

function saveHeldDecisionNotice(key: string, notice: HeldDecisionNotice | undefined, at: string): void {
  const fresh = readReview(key);
  if (!fresh) return;
  if (notice) fresh.heldDecisionNotice = notice;
  else delete fresh.heldDecisionNotice;
  writeReview({ ...fresh, updatedAt: at });
}

async function listDecisionComments(f: FetchLike, token: () => string, issue: string): Promise<GitHubIssueComment[]> {
  const comments: GitHubIssueComment[] = [];
  for (let page = 1; ; page++) {
    const batch = await github<GitHubIssueComment[]>(f, token(), 'GET', `${issue}/comments?per_page=${REVIEWS_PER_PAGE}${page > 1 ? `&page=${page}` : ''}`);
    comments.push(...batch);
    if (batch.length < REVIEWS_PER_PAGE) return comments;
  }
}

function decisionAnswerText(decision: ReviewDecision, answer: ReviewDecisionAnswer): string {
  return answer.text ?? decision.options.find(option => option.id === answer.optionId)?.label ?? '';
}

function recordedDecisionBody(notice: HeldDecisionNotice, decisions: readonly ReviewDecision[], round: ReviewRound): string {
  const open = unansweredReviewDecisions({ decisions: [...decisions], decisionAnswers: round.decisionAnswers });
  const recorded = decisions.flatMap(decision => {
    const answer = round.decisionAnswers?.[decision.id];
    if (!answer) return [];
    const login = round.decisionAnsweredBy?.[decision.id];
    return [`**${decision.question}**\n\nRecorded: ${decisionAnswerText(decision, answer)}${login ? ` from @${login}` : ' (already answered)'}.`];
  });
  return [
    ...recorded,
    ...(notice.clarification && open.length ? ['Please answer the open question below with your choice or a written answer.'] : []),
    open.length ? heldDecisionNoticeBody(open).replace(heldDecisionNoticeMarker(), '').trim() : 'Every question is answered.',
    heldDecisionNoticeMarker(),
  ].join('\n\n');
}

async function eligibleDecisionAuthor(item: ReviewItem, comment: GitHubIssueComment, f: FetchLike, token: () => string): Promise<boolean> {
  const login = comment.user?.login;
  if (!login || comment.user?.type === 'Bot') return false;
  if (sameGithubLogin(login, item.pr.author)) return true;
  const configured = configuredReviewApprovers(`${item.pr.owner}/${item.pr.repo}`, item.pr.repoKey);
  if (configured.some(approver => sameGithubLogin(approver, login))) return true;
  try {
    const permission = await github<{ permission: string }>(f, token(), 'GET', `/repos/${item.pr.owner}/${item.pr.repo}/collaborators/${encodeURIComponent(login)}/permission`);
    return ['admin', 'maintain', 'write'].includes(permission.permission);
  } catch (error) {
    if (error instanceof GitHubError && [403, 404].includes(error.status)) return false;
    throw error;
  }
}

async function recordDecisionReplies(item: ReviewItem, round: ReviewRound, decisions: readonly ReviewDecision[], notice: HeldDecisionNotice, comments: GitHubIssueComment[], f: FetchLike, token: () => string, now: number): Promise<void> {
  for (const comment of comments.filter(comment => comment.id > (notice.lastCommentId ?? Number(notice.commentId))).sort((a, b) => a.id - b.id)) {
    if (!comment.body?.includes(heldDecisionNoticeMarker()) && await eligibleDecisionAuthor(item, comment, f, token)) {
      const open = unansweredReviewDecisions({ decisions: [...decisions], decisionAnswers: latestRound(readReview(item.key)!)?.decisionAnswers });
      const answers = reviewReplyAnswers(comment.body ?? '', open);
      notice.clarification = open.length > 0 && answers.length === 0;
      for (const { decisionId, answer } of answers) {
        const why = answerReviewDecision(item.key, { roundId: round.id, headSha: round.headSha, draftedAt: round.draftedAt! }, decisionId, answer, now, comment.user!.login);
        if (why) throw new Error(why);
      }
    }
    notice.lastCommentId = comment.id;
  }
}

export async function syncHeldDecisionNotice(key: string, glassRunning: () => Promise<boolean>, opts: Opts = {}): Promise<HeldDecisionNoticeResult> {
  const item = readReview(key);
  if (!item) return 'unchanged';
  let notice = item.heldDecisionNotice;
  const round = latestRound(item);
  if (round?.wharf?.mine === false) return 'unchanged';
  const prOpen = (item.pr.state ?? 'OPEN') === 'OPEN';
  const held = !item.mutedAt && prOpen ? reviewHeldOnDecisions(item) : undefined;
  const stillDrafting = !item.mutedAt && prOpen && ROUNDS_STILL_DRAFTING.includes(round?.state ?? 'posted');
  if (!notice && !held) return 'unchanged';
  if (notice && !held && stillDrafting) return 'unchanged';
  if (!notice && await glassRunning()) return 'unchanged';
  const c = context(key, opts);
  if (typeof c === 'string') return { why: c };
  const { token, f, at } = c;
  const repo = `/repos/${item.pr.owner}/${item.pr.repo}`;
  const issue = `${repo}/issues/${item.pr.number}`;
  try {
    const draft = round && readRoundDraft(key, round.id);
    const decisions = draft && !('error' in draft) ? draft.decisions : round?.decisions ?? [];
    const answered = round && decisions.some(decision => round.decisionAnswers?.[decision.id]);
    if (!held && (!answered || item.mutedAt || !prOpen)) {
      try { await github(f, token(), 'DELETE', `${repo}/issues/comments/${notice!.commentId}`); }
      catch (err) { if (!(err instanceof GitHubError && err.status === 404)) throw err; }
      saveHeldDecisionNotice(key, undefined, at);
      return 'removed';
    }
    const comments = held ? await listDecisionComments(f, token, issue) : [];
    const existing = comments.find(comment => comment.body?.includes(heldDecisionNoticeMarker()));
    if (!notice && existing) notice = { commentId: String(existing.id), body: existing.body ?? '' };
    const generation = reviewDecisionGeneration(round!, decisions);
    if (notice && notice.generation && notice.generation !== generation) {
      notice = { commentId: notice.commentId, body: notice.body, lastCommentId: Math.max(Number(notice.commentId), ...comments.map(comment => comment.id)) };
    }
    if (notice && held) await recordDecisionReplies(item, round!, decisions, notice, comments, f, token, opts.now ?? Date.now());
    const current = latestRound(readReview(key)!)!;
    const body = notice ? recordedDecisionBody(notice, decisions, current) : heldDecisionNoticeBody(held!.unanswered);
    if (notice?.body === body) {
      saveHeldDecisionNotice(key, { ...notice, generation }, at);
      return 'unchanged';
    }
    if (notice) {
      try {
        await github(f, token(), 'PATCH', `${repo}/issues/comments/${notice.commentId}`, { body });
        saveHeldDecisionNotice(key, { ...notice, body, generation }, at);
        return 'updated';
      } catch (err) {
        if (!(err instanceof GitHubError && err.status === 404)) throw err;
      }
    }
    const posted = await github<GitHubIssueComment>(f, token(), 'POST', `${issue}/comments`, { body });
    saveHeldDecisionNotice(key, { commentId: String(posted.id), body, generation, lastCommentId: posted.id }, at);
    return 'posted';
  } catch (err) {
    return { why: err instanceof Error ? err.message : String(err) };
  }
}

export function reviewHoldText(item: ReviewItem): string | undefined {
  const hold = reviewStateHoldText(item);
  if (item.mutedAt) return hold;
  const diagnostics = reviewMechanicsDiagnostics(item).map(diagnostic => [
    `${diagnostic.cause}: ${diagnostic.detail}`,
    diagnostic.owner ? `Owner: ${diagnostic.owner}.` : undefined,
    diagnostic.link ? `Link: ${diagnostic.link}` : undefined,
    diagnostic.until ? `Until: ${diagnostic.until}.` : undefined,
    diagnostic.recovery,
  ].filter(Boolean).join(' '));
  return [hold, ...diagnostics].filter(Boolean).join('\n\n') || undefined;
}

function reviewStateHoldText(item: ReviewItem): string | undefined {
  const intakeHold = reviewIntakeHold(item, loadConfig().reviews);
  if (intakeHold) return reviewIntakeHoldText(item, intakeHold);
  if (item.mutedAt) return undefined;
  const round = latestRound(item);
  if (!round || !['requested', 'drafting', 'drafted', 'stale', 'failed'].includes(round.state)) return undefined;
  if (round.state === 'drafting' && round.dispatch) {
    const log = readStatusLog(round.dispatch, 'chore');
    const latest = log.at(-1);
    const permission = latest?.permissionRequest && !answeredAt(round.dispatch, 'chore', latest.at, { permissionAnswers: true }) ? latest : undefined;
    const question = permission ?? standingQuestion(round.dispatch, 'chore')?.entry;
    if (question) {
      const action = question.permissionRequest
        ? `A repository operator must resolve the permission request for draft job ${round.dispatch} in glass, or approve it at a terminal with lobstah grant. A PR reply cannot grant permission.`
        : `Answer the draft job with \`lobstah send ${round.dispatch} "<answer>"\` to resume.`;
      return `Review drafting waits for ${question.permissionRequest ? 'permission' : 'an answer'}: ${question.note ?? 'The draft worker needs help.'}\n\n${action}`;
    }
  }
  if (round.state === 'failed' && !round.retryAt && round.attempts !== undefined) {
    return `Review drafting stopped after ${round.attempts} ${round.attempts === 1 ? 'attempt' : 'attempts'}: ${round.reason ?? 'No usable draft was produced.'}\n\nAfter fixing the cause, retry with \`lobstah reviews redraft ${item.key}\`.`;
  }
  if (round.identityHold) return `Review publication waits for reviewer credentials. ${round.identityHold}`;
  if (round.humanEditedDraft) return 'This draft was edited. The reviewer must inspect and send it manually on GitHub or from Reviews.';
  if (round.manualPublishOnly) {
    return 'The PR changed while this review was being drafted. This round requires manual publication. The reviewer must inspect the refreshed draft and send the pending review on GitHub, or publish it from Reviews.';
  }
  if (round.state !== 'drafted' || unansweredReviewDecisions(round).length) return undefined;
  const settings = reviewSettings(loadConfig().reviews, item.pr.repoKey);
  const verdict = round.verdict;
  const gate = verdict === 'approve' ? 'autoPostApprove' : verdict === 'request_changes' ? 'autoPostRequestChanges' : 'autoPostComment';
  if (settings.mode !== 'auto-review' || (settings[gate] === 'auto-post' && round[gate] === 'auto-post')) return undefined;
  return `Review publication waits for approval of the ${verdict ?? 'comment'} verdict. The current or captured ${gate} policy is ask. The reviewer must inspect and send the pending review on GitHub, or publish it from Reviews. Changing policy does not approve this existing draft.`;
}

interface ReviewHoldComment { id: number; body: string; user?: { login: string } }

export async function syncReviewHolds(identity: string, opts: Opts, log: (message: string) => void = () => {}): Promise<void> {
  const reviewerIdentity = loadConfig().reviews.identity ?? identity;
  for (const item of storedReviews()) {
    if (latestRound(item)?.wharf && !latestRound(item)?.wharf?.mine) continue;
    let text = reviewHoldText(item);
    if (!text && !item.holdComment) continue;
    const c = context(item.key, opts);
    if (typeof c === 'string') { log(c); continue; }
    const { token, tokenSource, f } = c;
    const lock = tryDirLock(path.join(reviewDir(item.key)!, 'hold-comment-lock'), { staleMs: 30_000 });
    if (!lock) continue;
    try {
      const author = await resolveViewerLogin(token(), tokenSource, f);
      if (!sameGithubLogin(author, reviewerIdentity)) {
        recordReviewerIdentityHold(item.key, c.r.id, `The GitHub token belongs to ${author}, not ${reviewerIdentity}. Configure a token for ${reviewerIdentity} to resume.`, c.at);
        log(`${item.key}: cannot publish the review hold as ${reviewerIdentity} with the token for ${author}`);
        continue;
      }
      if (c.r.identityHold) {
        clearReviewerIdentityHold(item.key, c.r.id, c.at);
        text = reviewHoldText(readReview(item.key)!);
      }
      const marker = roleMarker('reply', `review-hold=${item.key}`);
      const body = text ? `Review on hold\n\n${text.replace(/@/g, '＠')}\n\n${marker}` : undefined;
      if (body && !item.holdComment) {
        const fresh = readReview(item.key);
        if (fresh) { fresh.holdComment = { body }; writeReview(fresh); }
      }
      const base = `/repos/${item.pr.owner}/${item.pr.repo}/issues`;
      const comments: ReviewHoldComment[] = [];
      for (let page = 1; ; page++) {
        const batch = await github<ReviewHoldComment[]>(f, token(), 'GET', `${base}/${item.pr.number}/comments?per_page=100&page=${page}`);
        comments.push(...batch);
        if (batch.length < 100) break;
      }
      const own = comments.filter(comment => comment.body?.includes(marker) && sameGithubLogin(comment.user?.login ?? '', reviewerIdentity));
      let receipt: ReviewItem['holdComment'];
      if (body) {
        const existing = own[0];
        const id = existing ? existing.id : (await github<{ id: number }>(f, token(), 'POST', `${base}/${item.pr.number}/comments`, { body })).id;
        if (existing && existing.body !== body) await github(f, token(), 'PATCH', `${base}/comments/${id}`, { body });
        receipt = { id, body };
      }
      for (const comment of body ? own.slice(1) : own) await github(f, token(), 'DELETE', `${base}/comments/${comment.id}`);
      const fresh = readReview(item.key);
      if (fresh) {
        if (receipt) fresh.holdComment = receipt;
        else delete fresh.holdComment;
        writeReview(fresh);
      }
    } catch (error) {
      log(`${item.key}: review hold comment failed: ${describeError(error)}`);
    } finally { lock.release(); }
  }
}
