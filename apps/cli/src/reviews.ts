import { latestRound, listReviews, loadConfig, prReviewUrl, reviewSettings, reviewStands, readRoundDraft, reviewAsker, isReviewBot, derivePrStacks, reviewDraftCoversHead, nextRetryLabel, reviewOutOfRetries, readReviewIntake } from '@lobstah/core';
import type { GlassReview, PrEvidence, ReviewsConfig } from '@lobstah/core';

const OPEN = new Set(['requested', 'drafting', 'drafted', 'stale', 'failed']);

const maxReviewAttempts = (config: ReviewsConfig, repoKey?: string): number => reviewSettings(config, repoKey).maxRetries + 1;

export function reviewRows(all: boolean = false, now: number = Date.now()): Array<Record<string, string>> {
  const rows: Array<Record<string, string>> = [];
  const config = loadConfig().reviews;
  for (const item of listReviews()) {
    const r = latestRound(item);
    const mutedRequest = item.mutedAt ? item.mutedRequest : undefined;
    if (!r || (!all && !OPEN.has(r.state) && !mutedRequest)) continue;
    const maxAttempts = maxReviewAttempts(config, item.pr.repoKey);
    if (mutedRequest) {
      rows.push({
        key: item.key, url: item.pr.url, title: item.pr.title, author: item.pr.author,
        requestedBy: mutedRequest.requestedBy ?? item.pr.author, state: 'muted', attempts: '', nextRetry: '', retryAt: '',
        requestedAt: mutedRequest.requestedAt, mutedAt: item.mutedAt!,
        reason: `muted, so this request did not start; resume with lobstah reviews unmute ${item.key}`,
      });
      continue;
    }
    rows.push({
      key: item.key,
      url: item.pr.url,
      title: item.pr.title,
      author: item.pr.author,
      requestedBy: reviewAsker(item, r).login,
      state: reviewOutOfRetries({ ...r, maxAttempts }) ? 'out of retries' : r.state,
      attempts: `${r.attempts ?? 0} of ${maxAttempts}`,
      nextRetry: r.retryAt ? nextRetryLabel(r.retryAt, now) : '',
      retryAt: r.retryAt ?? '',
      requestedAt: r.requestedAt,
      reason: r.reason ?? '',
      ...(item.mutedAt ? { mutedAt: item.mutedAt } : {}),
      ...(r.staged ? { stagedReviewUrl: `${item.pr.url}#pullrequestreview-${r.staged.reviewId}` } : {}),
    });
  }
  return rows;
}

export function statusReviewRows(now: number = Date.now()): Array<Record<string, string>> {
  return reviewRows(false, now).filter(row => row.state === 'drafting' || row.retryAt || row.state === 'muted' || (row.state === 'requested' && row.reason));
}

export function ignoredReviewRequestRows(): Array<Record<string, string>> {
  return (readReviewIntake()?.ignored ?? []).map(request => ({ url: request.url, reason: request.reason }));
}

export function glassReviews(tools: Readonly<Record<string, string>> = {}): GlassReview[] {
  const out: GlassReview[] = [];
  const config = loadConfig().reviews;
  const items = listReviews();
  const evidence: PrEvidence[] = items.map(({ pr }) => ({
    ...pr, state: pr.state ?? 'OPEN', draft: pr.draft ?? false,
    reviewDecision: '', mergeStateStatus: '', observedAt: '',
    checks: { total: 0, passed: 0, failed: 0, pending: 0 },
  }));
  const stacks = derivePrStacks(evidence);
  const historical = derivePrStacks(evidence.map(pr => ({ ...pr, state: 'OPEN' })));
  for (const stack of historical) {
    if (!stack.members.some(member => stacks.some(live => live.members.some(pr => pr.url === member.url)))) stacks.push(stack);
  }
  for (const item of items) {
    const r = latestRound(item);
    if (!r) continue;
    const stack = stacks.find(stack => stack.members.some(member => member.url === item.pr.url));
    const automatic = r.requestedAutomatically || isReviewBot(r.requestedBy);
    const person = reviewAsker(item, r);
    const asker = person.login;
    const name = person.name;
    const avatar = person.avatarUrl;
    const draft = ['drafted', 'stale'].includes(r.state) ? readRoundDraft(item.key, r.id) : undefined;
    const staleDraft: boolean = r.state === 'drafted' && r.headSha !== item.pr.headSha &&
      (!draft || 'error' in draft || !reviewDraftCoversHead(item, r, draft));
    const requestRemoved = !!item.unseenAt && item.pr.state === 'OPEN' && !['posted', 'returned'].includes(r.state) && !r.reReview;
    const threadHistory = item.rounds.flatMap(round => round.threadResolutions ?? []).sort((a, b) => b.at.localeCompare(a.at));
    out.push({
      ...(stack ? { stack: { id: stack.id, title: stack.title, keys: stack.members.map(member => items.find(item => item.pr.url === member.url)!.key) } } : {}),
      updatedAt: item.updatedAt,
      attempts: r.attempts,
      maxAttempts: maxReviewAttempts(config, item.pr.repoKey),
      retryAt: r.retryAt,
      ...((r.refresh && r.state !== 'failed') || staleDraft ? { updating: true } : {}),
      reReview: r.reReview, autoReapproved: r.autoReapprovals?.at(-1)?.headSha === item.pr.headSha,
      roundId: r.id, decisions: r.decisions, decisionAnswers: r.decisionAnswers,
      ...(r.reviewerNotes ? { reviewerNotes: r.reviewerNotes } : {}),
      verdict: r.verdict, blocking: r.blocking, needsYou: r.needsYou, seenAt: r.seenAt, acknowledgedAt: r.acknowledgedAt, notification: r.notification,
      ...(draft && !('error' in draft) ? { summary: draft.body, comments: draft.comments, decisions: draft.decisions, ...(draft.requirements.length ? { requirements: draft.requirements } : {}) } : {}),
      ...(threadHistory.length ? { threadHistory } : {}),
      mode: reviewSettings(config, item.pr.repoKey).mode,
      publish: reviewSettings(config, item.pr.repoKey).publish,
      key: item.key,
      url: item.pr.url,
      reviewUrl: prReviewUrl(item.pr.url, tools),
      repo: `${item.pr.owner}/${item.pr.repo}`,
      number: item.pr.number,
      title: item.pr.title,
      author: item.pr.author,
      asker,
      ...(item.pr.state ? { prState: item.pr.state } : {}),
      ...(item.pr.draft !== undefined ? { prDraft: item.pr.draft } : {}),
      ...(name ? { askerName: name } : {}),
      ...(avatar ? { askerAvatarUrl: avatar } : {}),
      ...(automatic ? { automatic: true } : {}),
      ...(r.staged ? { stagedReviewUrl: `${item.pr.url}#pullrequestreview-${r.staged.reviewId}` } : {}),
      ...(item.pr.repoKey ? { repoKey: item.pr.repoKey } : {}),
      requestedBy: asker,
      requestedAt: r.requestedAt,
      state: staleDraft ? 'stale' : r.state,
      ...(requestRemoved ? { requestRemoved } : {}),
      stands: !requestRemoved && !staleDraft && reviewStands(r),
      ...(staleDraft ? { reason: 'The PR changed. Re-drafting.' } : !r.refresh && r.reason ? { reason: r.reason } : {}),
      headSha: r.headSha,
      prHeadSha: item.pr.headSha,
      ...(r.draftedAt ? { draftedAt: r.draftedAt } : {}),
      ...(r.postedAt ? { postedAt: r.postedAt } : {}),
      ...(r.postedReviewId ? { postedReviewUrl: `${item.pr.url}#pullrequestreview-${r.postedReviewId}` } : {}),
      ...(r.by ? { by: r.by } : {}),
      ...(item.mutedAt ? { mutedAt: item.mutedAt } : {}),
      ...(r.staged ? { staged: true } : {}),
      ...(r.dispatch ? { dispatch: r.dispatch } : {}),
    });
  }
  return out;
}
