import { latestRound, reviewSettings } from '@lobstah/core';
import type { ReviewItem, ReviewsConfig } from '@lobstah/core';

export type ReviewIntakeHold =
  | { kind: 'muted'; requestedAt: string }
  | { kind: 'skipped-label'; label: string }
  | { kind: 'skipped-author'; author: string }
  | { kind: 'requested-before-activation'; cutoff: string }
  | { kind: 'daily-cap'; maxPerDay: number; startsAfter: string }
  | { kind: 'automatic-starts-off' }
  | { kind: 'no-checkout' };

export const NO_CHECKOUT_REASON = 'no job: not a configured repo, so there is no checkout to review in';
const BEFORE_ACTIVATION = /^no job: requested before automatic reviews started at (\S+);/;
const DAILY_CAP = /^no job: the daily cap on automatic reviews \(\[reviews\]\.maxPerDay = (\d+)\) is reached; it starts after (\S+),/;
const AUTOMATIC_STARTS_OFF = 'no job: automatic reviews are off because [reviews].maxPerDay = 0';
const SKIPPED_LABEL = /^skipped: label (.+) is in skipLabels$/;
const SKIPPED_AUTHOR = /^skipped: author (.+) is in skipAuthors$/;

export function skipReason(skip: { author: string } | { label: string }): string {
  return 'author' in skip ? `skipped: author ${skip.author} is in skipAuthors` : `skipped: label ${skip.label} is in skipLabels`;
}

export function requestedBeforeActivationReason(cutoff: string, key: string): string {
  return `no job: requested before automatic reviews started at ${cutoff}; start it with lobstah reviews draft ${key}`;
}

export function nextUtcDayStart(now: number): string {
  const day = new Date(now);
  return new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate() + 1)).toISOString();
}

export function dailyCapReason(maxPerDay: number, key: string, now: number): string {
  if (maxPerDay === 0) return `${AUTOMATIC_STARTS_OFF}; start it with lobstah reviews draft ${key}`;
  return `no job: the daily cap on automatic reviews ([reviews].maxPerDay = ${maxPerDay}) is reached; it starts after ${nextUtcDayStart(now)}, or start it now with lobstah reviews draft ${key}`;
}

export function reviewIntakeHold(item: ReviewItem, config: ReviewsConfig): ReviewIntakeHold | undefined {
  if (!reviewSettings(config, item.pr.repoKey).mode.startsWith('auto-')) return undefined;
  if (item.mutedAt) return item.mutedRequest ? { kind: 'muted', requestedAt: item.mutedRequest.requestedAt } : undefined;
  const round = latestRound(item);
  const reason = round?.reason;
  if (!round || round.state !== 'requested' || round.dispatch || !reason) return undefined;
  const label = SKIPPED_LABEL.exec(reason)?.[1];
  if (label) return { kind: 'skipped-label', label };
  const author = SKIPPED_AUTHOR.exec(reason)?.[1];
  if (author) return { kind: 'skipped-author', author };
  const cutoff = BEFORE_ACTIVATION.exec(reason)?.[1];
  if (cutoff) return { kind: 'requested-before-activation', cutoff };
  const cap = DAILY_CAP.exec(reason);
  if (cap) return { kind: 'daily-cap', maxPerDay: Number(cap[1]), startsAfter: cap[2]! };
  if (reason.startsWith(AUTOMATIC_STARTS_OFF)) return { kind: 'automatic-starts-off' };
  if (reason === NO_CHECKOUT_REASON) return { kind: 'no-checkout' };
  return undefined;
}

function utcTime(iso: string): string {
  return `${iso.slice(11, 16)} UTC on ${iso.slice(0, 10)}`;
}

export function reviewIntakeHoldText(item: ReviewItem, hold: ReviewIntakeHold): string {
  const start = `The reviewer can start it with \`lobstah reviews draft ${item.key}\`.`;
  switch (hold.kind) {
    case 'muted':
      return `Reviews of this PR are muted, so the review requested at ${utcTime(hold.requestedAt)} did not start. The reviewer can resume reviews with \`lobstah reviews unmute ${item.key}\`.`;
    case 'skipped-label':
      return `This review was skipped because the PR has the label \`${hold.label}\`. Remove the label to start the review.`;
    case 'skipped-author':
      return `This review was skipped because reviews of PRs by ${hold.author} are turned off. ${start}`;
    case 'requested-before-activation':
      return `This review was requested before automatic reviews were turned on at ${utcTime(hold.cutoff)}, so it did not start. ${start}`;
    case 'daily-cap':
      return `The reviewer's daily limit of ${hold.maxPerDay} automatic reviews is reached. This review starts after ${utcTime(hold.startsAfter)}, or the reviewer can start it now with \`lobstah reviews draft ${item.key}\`.`;
    case 'automatic-starts-off':
      return `Automatic reviews are turned off. ${start}`;
    case 'no-checkout':
      return `The reviewer's machine has no copy of ${item.pr.owner}/${item.pr.repo}, so it can't review this PR. The reviewer must add the repository with \`lobstah repos add\`.`;
  }
}
