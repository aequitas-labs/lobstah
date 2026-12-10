import { readEvidence } from './evidence.js';
import { loadConfig } from './config.js';
import { readStatusLog } from './status.js';
import { readTurnWaits } from './turn-owner.js';
import { hasLiveReviewWait } from './review-waits.js';
import { latestRound, readRoundDraft, reviewSettings, writeReview } from './reviews.js';
import type { ReviewDependency, ReviewItem } from './reviews.js';

export interface ReviewMechanicsDiagnostic {
  cause: string;
  detail: string;
  recovery: string;
  retryAt?: string;
  owner?: string;
  link?: string;
  until?: string;
}

export function reviewDependencyReady(item: ReviewItem, dependency: ReviewDependency, now: number): boolean {
  const failure = latestRound(item)?.dependencyFailures?.[dependency];
  return !failure || now >= Date.parse(failure.retryAt);
}

export function recordReviewDependencyFailure(item: ReviewItem, dependency: ReviewDependency, cause: string, now: number): void {
  const round = latestRound(item);
  if (!round) return;
  const at = new Date(now).toISOString();
  const previous = round.dependencyFailures?.[dependency];
  const attempts = (previous?.attempts ?? 0) + 1;
  const retryAt = new Date(now + Math.min(60_000 * 2 ** Math.min(attempts - 1, 4), 15 * 60_000)).toISOString();
  (round.dependencyFailures ??= {})[dependency] = { cause, firstAt: previous?.firstAt ?? at, lastAt: at, retryAt, attempts };
  writeReview({ ...item, updatedAt: at });
}

export function clearReviewDependencyFailure(item: ReviewItem, dependency: ReviewDependency, now: number): void {
  const round = latestRound(item);
  if (!round?.dependencyFailures?.[dependency]) return;
  delete round.dependencyFailures[dependency];
  if (!Object.keys(round.dependencyFailures).length) delete round.dependencyFailures;
  writeReview({ ...item, updatedAt: new Date(now).toISOString() });
}

export function reviewMechanicsDiagnostics(item: ReviewItem): ReviewMechanicsDiagnostic[] {
  const round = latestRound(item);
  if (!round) return [];
  const diagnostics: ReviewMechanicsDiagnostic[] = [];
  for (const dependency of ['comparison', 'threads'] as const) {
    const failure = round.dependencyFailures?.[dependency];
    if (failure) diagnostics.push({ cause: `review-${dependency}-unavailable`, detail: failure.cause, retryAt: failure.retryAt,
      recovery: `Restore GitHub access and wait for the retry at ${failure.retryAt}. Run lobstah reviews explain ${item.key} to check progress.` });
  }
  if (round.suppressedRequest) diagnostics.push({ cause: `renewed-request-${round.suppressedRequest.cause}`, detail: `Request ${round.suppressedRequest.id} was coalesced with round ${round.id}.`,
    recovery: ['dismissed', 'returned'].includes(round.state) || (round.state === 'posted' && round.headSha !== item.pr.headSha)
      ? `Run lobstah reviews redraft ${item.key} --new to deliberately start a new round.`
      : ['failed', 'drafted', 'stale'].includes(round.state)
        ? `Run lobstah reviews redraft ${item.key} to retry this round.`
        : round.state === 'posted' ? 'The posted review still stands. Ask the PR author to re-request review for a deliberate same-head review.'
          : `Run lobstah reviews explain ${item.key} to inspect the existing round; repeated bot requests do not start another round.` });
  if (round.artifactFailure) diagnostics.push({ cause: 'draft-artifact-unusable', detail: round.artifactFailure,
    recovery: `Restore the draft files or run lobstah reviews redraft ${item.key}. Keep publication receipts so a retry cannot duplicate a sent review.` });
  else if (['drafted', 'stale'].includes(round.state)) {
    const draft = readRoundDraft(item.key, round.id);
    if ('error' in draft) diagnostics.push({ cause: 'draft-artifact-unusable', detail: draft.error,
      recovery: `Restore the draft files or run lobstah reviews redraft ${item.key}. Keep publication receipts.` });
  }
  if (round.stagingHold) diagnostics.push({ cause: round.stagingHold.cause, detail: round.reason ?? 'Review staging is held.', recovery: round.stagingHold.recovery });
  if (round.state === 'drafting' && round.dispatch) {
    const log = readStatusLog(round.dispatch, 'chore');
    const status = log.at(-1);
    const evidence = readEvidence(round.dispatch, 'chore');
    const waits = evidence.sessionId ? readTurnWaits(evidence.sessionId) : [];
    if (status?.verb === 'paused' || hasLiveReviewWait(evidence.sessionId, evidence.worktree)) {
      diagnostics.push({ cause: 'external-review-wait', detail: status?.note ?? 'The draft worker is waiting for document review.',
        owner: waits.map(wait => wait.from).join(', ') || status?.waitingOn || 'draft worker; owner not reported',
        ...(status?.link ? { link: status.link } : {}), until: status?.until ?? 'No expiry reported',
        recovery: `Complete the named external review, or send the worker an instruction with lobstah send ${round.dispatch} "<instruction>". Expiry never grants approval.` });
    }
  }
  return diagnostics;
}

export function reviewHookDiagnostics(): ReviewMechanicsDiagnostic[] {
  const config = loadConfig();
  return Object.keys(config.repos).flatMap(repo => {
    const hooks = [config.hooks.brief.prReview, config.hooks.brief.all, config.repos[repo]?.hooks?.brief?.prReview, config.repos[repo]?.hooks?.brief?.all].filter(Boolean);
    return hooks.length && reviewSettings(config.reviews, repo).work === 'headless'
      ? [{ cause: 'unattended-review-hooks', detail: `${repo}: appended review hooks can request external approval.`,
        recovery: 'Inspect prReview brief hooks before unattended use. Keep required product decisions in verdict.json; name the owner, link and expiry of any external wait.' }]
      : [];
  });
}
