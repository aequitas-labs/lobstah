import type { GlassReview } from '@lobstah/core';
import { unansweredReviewDecisions } from '@lobstah/core/dist/review-decisions.js';

const FINISHED_ROUND_STATES: readonly string[] = ['posted', 'returned', 'dismissed', 'withdrawn', 'merged', 'closed'];
const OPEN_ROUND_STATES: readonly string[] = ['requested', 'drafting', 'drafted', 'stale', 'failed'];
const CLOSED_PR_STATES: readonly string[] = ['CLOSED', 'MERGED'];
const MAX_SHORT_REASON_CHARS = 80;

export type ReviewDeliveryStep = 'stage' | 'post';

export interface ReviewDeliveryFailure {
  step: ReviewDeliveryStep;
  label: string;
}

export function reviewUpdating(review: Pick<GlassReview, 'state' | 'updating'>): boolean {
  if (FINISHED_ROUND_STATES.includes(review.state)) return false;
  return review.updating === true || review.state === 'stale';
}

function shortDeliveryReason(detail: string): string {
  if (/could not be resolved/i.test(detail)) return "GitHub couldn't place an inline comment";
  if (/couldn't be reached/i.test(detail)) return "GitHub couldn't be reached";
  const gitHubError = /"errors":\["([^"]+)"/.exec(detail)?.[1] ?? /"message":"([^"]+)"/.exec(detail)?.[1];
  const reason = (gitHubError ?? detail.replace(/^GitHub [A-Z]+ \S+: \d{3}\s*/, '')).trim() || 'GitHub refused it';
  return reason.length > MAX_SHORT_REASON_CHARS ? `${reason.slice(0, MAX_SHORT_REASON_CHARS - 1)}…` : reason;
}

export function reviewDeliveryFailure(review: Pick<GlassReview, 'state' | 'updating' | 'reason'>): ReviewDeliveryFailure | undefined {
  if (review.state !== 'drafted' || review.updating === true) return undefined;
  const failed = /^(stage|post) failed:\s*(.*)$/s.exec(review.reason ?? '');
  if (!failed) return undefined;
  const step = failed[1] as ReviewDeliveryStep;
  return { step, label: `Couldn't ${step}: ${shortDeliveryReason(failed[2]!)}` };
}

export function reviewUnreadReason(review: GlassReview): string | undefined {
  if (reviewUpdating(review) || review.mutedAt || review.requestRemoved || CLOSED_PR_STATES.includes(review.prState ?? '') ||
      (!review.reReview && !OPEN_ROUND_STATES.includes(review.state))) return undefined;
  const since = review.reReview?.at ?? review.notification?.at ?? review.draftedAt ?? review.requestedAt;
  if ((review.seenAt && review.seenAt >= since) || (review.acknowledgedAt && review.acknowledgedAt >= since)) return undefined;
  if (review.reReview) return 'Re-review needed';
  if (review.state === 'drafted' && unansweredReviewDecisions(review).length) return 'Needs your call';
  if (review.notification?.kind === 'published') return 'New posted review';
  if (review.notification) return 'New draft';
  if (!review.stands && !review.needsYou) return undefined;
  if (review.state === 'requested') return 'Ready to draft';
  if (review.state === 'failed') return 'Draft failed';
  if (review.state === 'drafted') return 'Draft ready';
  return undefined;
}
