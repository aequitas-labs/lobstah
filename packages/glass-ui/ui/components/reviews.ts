import { useState } from 'preact/hooks';
import { createPortal } from 'preact/compat';
import type { GlassReview, GlassSnapshot, ReviewerRequirementCheck } from '@lobstah/core';
import type { SectionInputs } from '../../src/glass-diff.js';
import { dismissReview, hideLob, muteReviewPr, reviewRequest, setPrefs, showModal, unmuteReviewPr } from '../actions.js';
import type { ReviewRequestKind } from '../actions.js';
import { html, type Children } from '../html.js';
import { Age, Table, ageText } from './common.js';
import { can } from '../backend.js';
import { getState, setState } from '../store.js';
import { ActionIcon, Avatar, githubAvatarUrl, SplitButton } from './card.js';
import type { CardPerson, CardTone, MenuAction } from './card.js';
import { MergeIntent, MergeWhenGreen, PrStateIcon, PrTags, StatusChip, StackCard, dispatchTrap } from './prs.js';
import { ItemCard } from './item-card.js';
import { GITHUB_REVIEW_SOURCE, REVIEWER_NOTES_MAX_CHARS } from '../../../core/src/review-item.js';
import type { ReviewAttention, ReviewRequestItem, ReviewLifecyclePhase, ReviewStatusMeaning } from '@lobstah/core';
import type { PrIconState } from './prs.js';
import { Button } from './button.js';
import { showToast } from './toast.js';
import { Dialog } from './dialog.js';
import { unansweredReviewDecisions } from '../../../core/src/review-decisions.js';
import { nextRetryLabel, reviewAttemptLabel, reviewOutOfRetries } from '../../../core/src/review-retry.js';
import type { ReviewRetryProgress } from '../../../core/src/review-retry.js';
import { reviewDeliveryFailure, reviewUnreadReason, reviewUpdating } from '../review-attention.js';

function showReviewError(reason: string): void {
  const why = reason.replace(/^review:[^\s]+:\s*/, '');
  if (/draft is stale|PR head changed|re-draft it before publishing/i.test(why)) {
    const key = /^(review:[^\s]+):\s/.exec(reason)?.[1];
    const snapshot = getState().snapshot;
    if (snapshot && key)
      setState({
        snapshot: {
          ...snapshot,
          reviews: (snapshot.reviews ?? []).map((review) => (review.key === key ? { ...review, updating: true } : review)),
        },
      });
    return;
  }
  const message = /newest round is drafting/i.test(why)
    ? 'This draft is being prepared. Wait for it to finish before publishing.'
    : /already posted|already sent/i.test(why)
      ? 'This review has already been published.'
      : /there is no draft to post/i.test(why)
        ? 'There is no draft to publish. Request a new draft first.'
        : /does not match the draft verdict/i.test(why)
          ? 'The draft verdict has changed. Refresh the page before publishing.'
          : /requires blocking findings/i.test(why)
            ? 'This draft has no blocking findings. Re-draft it before requesting changes.'
            : 'This review could not be changed. Try again.';
  showToast(message);
}

const OPEN = new Set(['requested', 'drafting', 'drafted', 'stale', 'failed']);
export const reviewState = (r: Pick<GlassReview, 'state' | 'decisions' | 'decisionAnswers'>): string =>
  r.state === 'drafted' && unansweredReviewDecisions(r).length ? 'needs your call' : r.state;

export { reviewUpdating } from '../review-attention.js';

export function reviewReasonText(r: Pick<GlassReview, 'state' | 'updating' | 'reason'>): string | undefined {
  return reviewUpdating(r) || reviewDeliveryFailure(r) ? undefined : r.reason;
}

export function reviewPrState(r: Pick<GlassReview, 'prState' | 'prDraft' | 'state'>, draft = false): PrIconState {
  const state = r.prState ?? (r.state === 'merged' ? 'MERGED' : r.state === 'closed' ? 'CLOSED' : 'OPEN');
  return state === 'MERGED' ? 'merged' : state === 'CLOSED' ? 'closed' : (r.prDraft ?? draft) ? 'draft' : 'open';
}

export const openReview = (r: Pick<GlassReview, 'reviewUrl'> & { key?: string }) => () => {
  window.open(r.reviewUrl, '_blank', 'noopener');
};

type ReviewRetryTiming = Pick<ReviewRetryProgress, 'attempts' | 'maxAttempts' | 'retryAt'>;

const nextRetryText = (r: ReviewRetryTiming): string => (r.retryAt ? nextRetryLabel(r.retryAt, Date.now()) : '');

export function reviewRetryText(r: ReviewRetryTiming): string {
  return [reviewAttemptLabel(r), nextRetryText(r)].filter(Boolean).join(' · ');
}

export function ReviewRetry({ r }: { r: ReviewRetryTiming }): Children {
  const attempt = reviewAttemptLabel(r);
  const nextRetry = nextRetryText(r);
  return html`${attempt}${attempt && nextRetry ? ' · ' : ''}${nextRetry && html`<span title=${new Date(r.retryAt!).toLocaleString()}>${nextRetry}</span>`}`;
}

export function reviewMeta(r: GlassReview): { nodes: unknown[]; text: string } {
  const asked =
    r.askerName || r.asker || r.requestedBy
      ? `asked by ${r.askerName ?? r.asker ?? r.requestedBy}${r.automatic ? ' (automatic)' : ''}`
      : 'review requested';
  return {
    nodes: [
      r.repo,
      '#',
      String(r.number),
      ' · ',
      asked,
      ' · ',
      Age(r.requestedAt),
      ' ago',
      reviewRetryText(r) ? [' · ', html`<${ReviewRetry} r=${r} />`] : '',
      reviewReasonText(r) ? ` · ${reviewReasonText(r)}` : '',
    ],
    text: [`${r.repo}#${r.number}`, asked, `${ageText(r.requestedAt)} ago`, reviewRetryText(r), reviewReasonText(r) ?? '']
      .filter(Boolean)
      .join(' · '),
  };
}

const DISMISSABLE = ['requested', 'drafting', 'drafted', 'stale', 'failed'];

function Dismiss({ r }: { r: GlassReview }) {
  if (!DISMISSABLE.includes(r.state)) return null;
  const dismiss = async (e: Event) => {
    e.stopPropagation();
    return dismissReview(r.key);
  };
  return html`<${Button} onError=${showReviewError} action=${dismiss} done="Sent to the boat that drafted it">Dismiss<//>`;
}

function MuteAction({ r }: { r: GlassReview }) {
  if (r.mutedAt ? !can('review-unmute') : !can('review-mute')) return null;
  const change = async (e: Event) => {
    e.stopPropagation();
    return r.mutedAt ? unmuteReviewPr(r.key) : muteReviewPr(r.key);
  };
  return html`<${Button} onError=${showReviewError} action=${change} done=${r.mutedAt ? 'Unmuted' : 'Muted'}>${r.mutedAt && ActionIcon.unmute}${r.mutedAt ? 'Unmute' : 'Mute this PR'}<//>`;
}

function muteMenuAction(r: GlassReview): MenuAction | undefined {
  if (r.mutedAt || !can('review-mute')) return undefined;
  return {
    label: 'Mute PR',
    icon: ActionIcon.mute,
    title: 'Stop new review requests until you unmute this PR',
    action: async (e) => {
      e.stopPropagation();
      return muteReviewPr(r.key);
    },
    sending: 'Muting…',
    done: 'Muted',
  };
}

function RedraftNotesDialog({ r, pending, onClose }: { r: GlassReview; pending?: ReviewRequestKind; onClose: () => void }): Children {
  const [reviewerNotes, setReviewerNotes] = useState('');
  const redraft = async (event: Event): Promise<string | undefined> => {
    event.stopPropagation();
    const notes = reviewerNotes.trim();
    const why = await reviewRequest('review-redraft', { key: r.key, ...(notes ? { notes } : {}) });
    if (!why) onClose();
    return why;
  };
  return html`<${Dialog} title=${`Re-draft #${r.number}`} cls="redraft-dialog" onClose=${onClose}>
    <div class="redraft-form">
      <label>What should this review focus on? (optional)
        <textarea class="danswer" name="notes" rows="4" maxlength=${REVIEWER_NOTES_MAX_CHARS} value=${reviewerNotes} onInput=${(event: Event) => setReviewerNotes((event.currentTarget as HTMLTextAreaElement).value)}></textarea>
      </label>
      <div class="dialog-actions"><${Button} type="button" onClick=${onClose}>Cancel<//><${Button} variant="primary" onError=${showReviewError} pending=${pending === 'review-redraft'} disabled=${!!pending} sending="Sending…" done="Draft requested" action=${redraft}>Re-draft<//></div>
    </div>
  <//>`;
}

const SEND = {
  approve: { kind: 'review-approve', label: 'Approve', posts: 'approval' },
  request_changes: { kind: 'review-request-changes', label: 'Request changes', posts: 'changes request' },
  comment: { kind: 'review-comment', label: 'Publish comment', posts: 'comment' },
} as const satisfies Record<string, { kind: ReviewRequestKind; label: string; posts: string }>;

const SEND_ICON = { approve: ActionIcon.approve, request_changes: ActionIcon.changes, comment: ActionIcon.publish } as const;

export function ReviewActions({
  r,
  canDraft,
  publish,
  split = false,
  inView = false,
  decisionSaving = false,
}: {
  r: GlassReview;
  canDraft: boolean;
  publish: boolean;
  split?: boolean;
  inView?: boolean;
  decisionSaving?: boolean;
}) {
  const [confirmApproval, setConfirmApproval] = useState(false);
  const [askingRedraftNotes, setAskingRedraftNotes] = useState(false);
  const pending = getState().reviewActions?.[r.key];
  if (!can('review-request')) {
    if (r.mutedAt) return html`<span class="rv-actions"><${MuteAction} r=${r} /></span>`;
    if (!split) return html`<${MuteAction} r=${r} />${can('review-dismiss') && html`<${Dismiss} r=${r} />`}`;
    const more: MenuAction[] = [];
    if (can('review-dismiss') && DISMISSABLE.includes(r.state)) {
      more.push({
        label: 'Dismiss',
        icon: ActionIcon.skip,
        title: 'Send the dismissal to the boat that drafted this review',
        action: async (e) => {
          e.stopPropagation();
          return dismissReview(r.key);
        },
        sending: 'Dismissing…',
        done: 'Sent to the boat that drafted it',
      });
    }
    const mute = muteMenuAction(r);
    if (mute) more.push(mute);
    return html`<span class=${'rv-actions' + (more.length ? ' rv-menu-only' : '')}>${more.length && html`<${SplitButton} more=${more.map((action) => ({ ...action, onError: showReviewError }))} />`}</span>`;
  }
  const act = (kind: ReviewRequestKind) => async (e: Event) => {
    e.stopPropagation();
    return reviewRequest(kind, { key: r.key });
  };
  const approve: MenuAction = {
    label: 'Approve anyway',
    pending: pending === 'review-approve-anyway',
    disabled: !!pending,
    sending: 'Approving…',
    icon: ActionIcon.approve,
    onClick: (event: Event): void => {
      event.stopPropagation();
      setConfirmApproval(true);
    },
  };
  const updating = reviewUpdating(r);
  const drafting = r.state === 'drafting' || updating;
  const preparing = updating ? 'Updating…' : 'Preparing draft…';
  const canApprove = !drafting && ['open', 'draft'].includes(reviewPrState(r));
  const approvalMenu = canApprove ? [approve] : [];
  const confirmation =
    confirmApproval &&
    createPortal(
      html`<${Dialog} title=${`Approve #${r.number}?`} onClose=${() => setConfirmApproval(false)}>
    <p>Approve this PR without the draft’s comments or findings.</p>
    <div class="dialog-actions"><${Button} onClick=${() => setConfirmApproval(false)}>Cancel<//>
    <${Button} onError=${showReviewError} variant="primary" pending=${pending === 'review-approve-anyway'} disabled=${drafting || !!pending} sending="Approving…" action=${async (
      event: Event,
    ): Promise<string | undefined> => {
      event.stopPropagation();
      const why = await reviewRequest('review-approve-anyway', { key: r.key });
      if (!why) setConfirmApproval(false);
      return why;
    }}>Approve anyway<//></div>
  <//>`,
      document.body,
    );
  const askRedraftNotes = (event: Event): void => {
    event.stopPropagation();
    setAskingRedraftNotes(true);
  };
  const redraftNotesSheet =
    askingRedraftNotes &&
    createPortal(html`<${RedraftNotesDialog} r=${r} pending=${pending} onClose=${() => setAskingRedraftNotes(false)} />`, document.body);
  const send = SEND[r.verdict ?? 'comment'];
  const verdictDone =
    send.kind === 'review-approve'
      ? `Approved #${r.number}`
      : send.kind === 'review-request-changes'
        ? `Requested changes on #${r.number}`
        : `Published a comment on #${r.number}`;
  const done = (kind: ReviewRequestKind): string | undefined => {
    if (kind === 'review-approve' || kind === 'review-request-changes' || kind === 'review-comment') return verdictDone;
    if (kind === 'review-draft') return 'Draft ready';
    if (kind === 'review-redraft') return 'Draft requested';
    if (kind === 'review-skip') return 'Dismissed';
    if (kind === 'review-stage') return 'Saved as your pending review';
    return undefined;
  };
  const sending = (kind: ReviewRequestKind): string =>
    kind === 'review-approve'
      ? 'Approving…'
      : kind === 'review-request-changes'
        ? 'Requesting changes…'
        : kind === 'review-comment'
          ? 'Publishing…'
          : kind === 'review-skip'
            ? 'Skipping…'
            : kind === 'review-stage'
              ? 'Saving…'
              : 'Sending…';
  if (r.mutedAt)
    return html`<${MuteAction} r=${r} /><span class="rv-actions rv-menu-only"><${SplitButton} more=${approvalMenu} />${confirmation}</span>`;
  const postBlocked = r.state === 'drafted' && (decisionSaving || unansweredReviewDecisions(r).length > 0);
  const hasPublishAction = r.state === 'drafted' || drafting;
  const draftKind = r.state === 'stale' ? 'review-redraft' : 'review-draft';
  const startDraft = draftKind === 'review-redraft' ? { onClick: askRedraftNotes } : { action: act(draftKind), done: done(draftKind) };
  const deliveryFailure = reviewDeliveryFailure(r);
  const retryKind: ReviewRequestKind = deliveryFailure?.step === 'stage' ? 'review-stage' : send.kind;
  const retryButton = (variant?: 'primary', size?: 'lg' | 'md') =>
    html`<${Button} onError=${showReviewError} size=${size} variant=${variant} disabled=${postBlocked || !!pending} title=${deliveryFailure?.step === 'stage' ? 'Save this draft as your pending review again' : `Publish ${send.posts} again`} pending=${pending === retryKind} action=${act(retryKind)} sending=${sending(retryKind)} done=${done(retryKind)}>Retry<//>`;
  const sendButton =
    hasPublishAction &&
    (deliveryFailure
      ? retryButton()
      : html`<${Button} onError=${showReviewError} disabled=${drafting || postBlocked || !!pending} title=${drafting ? preparing : `Publish ${send.posts}`}  pending=${pending === send.kind} action=${act(send.kind)} sending=${sending(send.kind)} done=${done(send.kind)}>${drafting ? preparing : send.label}<//>`);
  if (split) {
    const drafts = (canDraft && ['requested', 'failed'].includes(r.state)) || r.state === 'stale';
    const skips = OPEN.has(r.state) || !!r.notification;
    const skipTitle =
      "Handle it yourself; removes lobstah's draft. Deletes its staged pending review; does not decline the review on GitHub.";
    const main = deliveryFailure
      ? retryButton('primary', inView ? 'lg' : 'md')
      : hasPublishAction
        ? html`<${Button} onError=${showReviewError} size=${inView ? 'lg' : 'md'} variant="primary" disabled=${drafting || postBlocked || !!pending} title=${drafting ? preparing : `Publish ${send.posts}`}  pending=${pending === send.kind} action=${act(send.kind)} sending=${sending(send.kind)} done=${done(send.kind)}>${SEND_ICON[r.verdict ?? 'comment']}${drafting ? preparing : send.label}<//>`
        : drafts
          ? html`<${Button} onError=${showReviewError} size=${inView ? 'lg' : 'md'} variant="primary" pending=${pending === draftKind} disabled=${!!pending} ...${startDraft} title=${publish ? 'Review this round and publish by verdict if fresh; approve needs your click; respects the daily limit' : 'Draft this round as your pending review; respects the daily limit'}>${ActionIcon.draft}${r.retryAt ? 'Retry now' : r.state === 'stale' ? 'Re-draft' : publish ? 'Review (publish)' : 'Review (draft)'}<//>`
          : null;
    const more: MenuAction[] = [...approvalMenu];
    if (inView && r.state === 'dismissed')
      more.push({ label: 'New review', icon: ActionIcon.draft, action: act('review-new'), done: 'New review requested' });
    if (skips)
      more.push({
        label: r.retryAt ? 'Cancel retry' : inView || deliveryFailure ? 'Dismiss' : 'Skip',
        icon: ActionIcon.skip,
        title: skipTitle,
        action: act('review-skip'),
        pending: pending === 'review-skip',
        disabled: !!pending,
        sending: sending('review-skip'),
        done: done('review-skip'),
      });
    if (r.state === 'drafted' && !updating) more.push({ label: 'Re-draft', icon: ActionIcon.draft, onClick: askRedraftNotes });
    const mute = muteMenuAction(r);
    if (mute) more.push(mute);
    return html`<span class=${'rv-actions' + (!main && more.length ? ' rv-menu-only' : '')}>${(main || more.length) && html`<${SplitButton} main=${main} more=${more.map((action) => ({ ...action, onError: showReviewError }))} />`}${confirmation}${redraftNotesSheet}</span>`;
  }
  return html`<span class="rv-actions">
    ${!updating && ((canDraft && ['requested', 'failed'].includes(r.state)) || r.state === 'stale') && html`<${Button} onError=${showReviewError} pending=${pending === draftKind} disabled=${!!pending} ...${startDraft} title=${publish ? 'Review this round and publish by verdict if fresh; approve needs your click; respects the daily limit' : 'Draft this round as your pending review; respects the daily limit'}>${ActionIcon.draft}${r.retryAt ? 'Retry now' : r.state === 'stale' ? 'Re-draft' : publish ? 'Review (publish)' : 'Review (draft)'}<//>`}
    ${sendButton}
    ${r.state === 'drafted' && !updating && html`<${Button} onError=${showReviewError} pending=${pending === 'review-redraft'} disabled=${!!pending} onClick=${askRedraftNotes}>Re-draft<//>`}
    <${SplitButton} more=${approvalMenu} />${confirmation}${redraftNotesSheet}
    <${MuteAction} r=${r} />
    ${(OPEN.has(r.state) || r.notification) && html`<${Button} onError=${showReviewError} pending=${pending === 'review-skip'} disabled=${!!pending} sending=${sending('review-skip')} action=${act('review-skip')} done=${done('review-skip')} title="Handle it yourself; removes lobstah's draft. Deletes its staged pending review; does not decline the review on GitHub.">${r.retryAt ? 'Cancel retry' : 'Dismiss'}<//>`}
  </span>`;
}

export function ReviewTags({ r, state = reviewPrState(r) }: { r: GlassReview; state?: PrIconState }): Children {
  const status = reviewStatus(r);
  return html`<${PrTags} state=${state} tags=${[
    { ...status, unread: !reviewUpdating(r) && !!reviewUnreadReason(r) },
    ...(r.mutedAt ? [{ word: 'muted', tone: 'dim' as const }] : []),
  ]} />`;
}

const badge = (r: GlassReview): Children => html`<${ReviewTags} r=${r} />`;
const requirementCheckLine = (check: ReviewerRequirementCheck) =>
  html`<div class="rv-reason rv-note-check ${check.met ? 'ok' : 'bad'}" title=${check.reason}>${check.met ? 'Met' : 'Not met'}: ${check.note} — ${check.reason}</div>`;
const reviewerNotesLine = (r: GlassReview) =>
  r.reviewerNotes &&
  (r.requirements?.length
    ? html`<div class="rv-reason rv-notes" title=${r.reviewerNotes}>Your notes:</div>${r.requirements.map(requirementCheckLine)}`
    : html`<div class="rv-reason rv-notes" title=${r.reviewerNotes}>Your notes: ${r.reviewerNotes}</div>`);
const findings = (r: GlassReview) =>
  html`${reviewerNotesLine(r)}${r.summary && html`<details onClick=${(e: Event) => e.stopPropagation()}><summary>Summary</summary><div class="rv-reason">${r.summary}</div></details>`}${r.blocking?.map((b) => html`<div class="rv-reason bad">${b.path}:${b.line} · ${b.body}</div>`)}`;

export { initials } from './card.js';

export function reviewPerson(r: GlassReview): CardPerson {
  const login = r.asker ?? r.requestedBy ?? r.author;
  return {
    login,
    ...(r.askerName ? { name: r.askerName } : {}),
    ...(r.askerAvatarUrl ? { avatarUrl: r.askerAvatarUrl } : githubAvatarUrl(login) ? { avatarUrl: githubAvatarUrl(login) } : {}),
    role: 'requested by',
  };
}

const asker = (r: GlassReview) => html`<span class="rv-person" title=${r.asker ?? r.requestedBy ?? r.author}>
  ${r.askerAvatarUrl && html`<${Avatar} url=${r.askerAvatarUrl} name=${r.askerName ?? r.asker ?? r.requestedBy ?? r.author} />`}
  <span>${r.askerName ?? r.asker ?? r.requestedBy ?? r.author}</span>
  ${r.automatic && html`${StatusChip('automatic', 'dim', 'A bot re-requested this review')}`}
</span>`;

const staged = (r: GlassReview) =>
  r.staged &&
  html`<a class="rv-staged" href=${r.stagedReviewUrl ?? r.reviewUrl} target="_blank" rel="noopener" onClick=${(event: Event) => event.stopPropagation()}>Open draft</a>`;

const mergePr = (r: GlassReview) => getState().snapshot?.prs.find((p) => p.key === r.key.replace(/^review:/, 'pr:'));

function row(r: GlassReview, canDraft: boolean, publish: boolean) {
  return html`<tr key=${r.key} id=${'review-' + encodeURIComponent(r.key)} data-review=${r.key} class=${'rowhead' + (r.seenAt || r.acknowledgedAt ? ' seen' : !OPEN.has(r.state) ? ' acked' : '')} onClick=${showReview(r)}>
    <td><a href=${r.reviewUrl} target="_blank" rel="noopener" onClick=${(e: Event) => {
      e.stopPropagation();
      showReview(r)();
      e.preventDefault();
    }}><${PrStateIcon} state=${reviewPrState(r)} /> ${r.repo}#${r.number}</a></td>
    <td class="grow">${r.title}${findings(r)}</td>
    <td>${r.author}</td>
    <td>${asker(r)}</td>
    <td>${Age(r.requestedAt)}</td>
    <td>${badge(r)} ${posted(r)}${reviewRetryText(r) && html`<div class="dim"><${ReviewRetry} r=${r} /></div>`}<${MergeIntent} p=${mergePr(r)} />${mergePr(r)?.mergeRequest && html`<${MergeWhenGreen} p=${mergePr(r)} />`}</td>
    <td><${ReviewActions} r=${r} canDraft=${r.mode ? r.mode !== 'notify' : canDraft} publish=${r.publish ?? publish} /></td>
  </tr>`;
}

const POSTED: Record<string, string> = { approve: 'approved', request_changes: 'changes requested' };
const posted = (r: GlassReview) =>
  r.postedAt &&
  html`<a href=${r.postedReviewUrl ?? r.reviewUrl} target="_blank" rel="noopener" onClick=${(e: Event) => e.stopPropagation()}>Posted ${Age(r.postedAt)}</a>`;

export function reviewStatus(
  r: Pick<
    GlassReview,
    | 'state'
    | 'staged'
    | 'verdict'
    | 'decisions'
    | 'decisionAnswers'
    | 'reReview'
    | 'autoReapproved'
    | 'updating'
    | 'reason'
    | 'retryAt'
    | 'attempts'
    | 'maxAttempts'
  >,
): {
  word: string;
  tone: CardTone;
} {
  if (reviewUpdating(r)) return { word: r.state === 'stale' ? 'stale: re-drafting' : 'Updating', tone: 'dim' };
  const deliveryFailure = reviewDeliveryFailure(r);
  if (deliveryFailure) return { word: deliveryFailure.label, tone: 'bad' };
  if (r.reReview) return { word: 're-review needed', tone: 'bad' };
  if (r.autoReapproved) return { word: 'automatically re-approved', tone: 'ok' };
  if (reviewState(r) === 'needs your call') return { word: 'needs your call', tone: 'bad' };
  if (r.state === 'drafted') return { word: 'Ready to post', tone: 'ok' };
  if (r.state === 'posted')
    return { word: (r.verdict && POSTED[r.verdict]) || 'posted', tone: r.verdict === 'request_changes' ? 'warn' : 'ok' };
  if (r.state === 'returned') return { word: 'no new changes', tone: 'ok' };
  if (r.retryAt) return { word: 'Waiting to retry', tone: 'dim' };
  if (reviewOutOfRetries(r)) return { word: 'Out of retries', tone: 'bad' };
  if (r.state === 'failed') return { word: 'failed', tone: 'bad' };
  if (['dismissed', 'withdrawn', 'merged', 'closed'].includes(r.state)) return { word: r.state, tone: 'dim' };
  return { word: reviewState(r), tone: 'warn' };
}

function reviewTone(r: GlassReview): CardTone {
  if (reviewUpdating(r)) return 'dim';
  if (r.reReview || reviewDeliveryFailure(r)) return 'bad';
  if (r.state === 'posted' || r.state === 'returned') return 'ok';
  if (['dismissed', 'withdrawn', 'merged', 'closed'].includes(r.state)) return 'dim';
  if (unansweredReviewDecisions(r).length || r.needsYou || r.stands || r.state === 'failed') return 'bad';
  return 'warn';
}

export function markReviewOpened(r: GlassReview): void {
  if (!reviewUnreadReason(r)) return;
  const attention = getState().snapshot?.attention.find((a) => (a.kind === 'review' || a.kind === 'review:rereview') && a.key === r.key);
  if (attention && !attention.acked) hideLob(attention.key, attention.stateHash);
  else void reviewRequest('review-seen', { key: r.key });
}

const showReview = (r: GlassReview) => () => {
  showModal('review', r.key);
};

const PHASE: Record<PrIconState, ReviewLifecyclePhase> = { open: 'active', draft: 'draft', merged: 'completed', closed: 'closed' };
const PHASE_LABEL: Record<PrIconState, string> = { open: 'Open', draft: 'Draft', merged: 'Merged', closed: 'Closed' };
const ATTENTION: Record<CardTone, ReviewAttention> = { bad: 'needs-you', warn: 'working', ok: 'ready', dim: 'none', info: 'none' };
const MEANING: Record<CardTone, ReviewStatusMeaning> = { bad: 'needs-you', warn: 'pending', ok: 'done', dim: 'neutral', info: 'neutral' };

export function githubReviewRequestItem(r: GlassReview): ReviewRequestItem {
  const state = reviewPrState(r);
  const status = reviewStatus(r);
  const trap = dispatchTrap([r.dispatch]);
  const draft = r.staged ? (r.stagedReviewUrl ?? r.reviewUrl) : undefined;
  const person = reviewPerson(r);
  return {
    id: r.key,
    source: GITHUB_REVIEW_SOURCE,
    title: r.title,
    kind: 'pull request',
    glyph: { kind: 'pull-request' },
    lifecycle: { phase: PHASE[state], label: PHASE_LABEL[state] },
    statuses: [
      ...(status.word.toLowerCase() === state
        ? []
        : [{ label: status.word, meaning: MEANING[status.tone], unread: !reviewUpdating(r) && !!reviewUnreadReason(r) }]),
      ...(r.mutedAt ? [{ label: 'muted', meaning: 'neutral' as const }] : []),
    ],
    attention: ATTENTION[reviewTone(r)],
    person: {
      id: person.login,
      ...(person.name ? { name: person.name } : {}),
      ...(person.avatarUrl ? { avatarUrl: person.avatarUrl } : {}),
      role: person.role,
    },
    context: [
      { kind: 'project', value: r.repo },
      { kind: 'time', value: r.requestedAt },
      { kind: 'reference', value: `#${r.number}` },
      ...(trap ? [{ kind: 'owner' as const, value: trap }] : []),
    ],
    requestedAt: r.requestedAt,
    target: r.reviewUrl,
    actions: [{ label: draft ? 'Open draft' : 'Open', href: draft ?? r.reviewUrl, placement: 'open' }],
    resolved: !OPEN.has(r.state),
  };
}

function card(r: GlassReview, canDraft: boolean, publish: boolean) {
  return html`<${ItemCard}
    key=${r.key}
    item=${githubReviewRequestItem(r)}
    status=${[reviewRetryText(r) && html`<span class="dim"><${ReviewRetry} r=${r} /></span>`, posted(r), html`<${MergeIntent} p=${mergePr(r)} />`, reviewerNotesLine(r)]}
    controls=${[
      mergePr(r)?.mergeRequest && html`<${MergeWhenGreen} p=${mergePr(r)} />`,
      html`<${ReviewActions} r=${r} canDraft=${r.mode ? r.mode !== 'notify' : canDraft} publish=${r.publish ?? publish} split />`,
    ]}
    onFollow=${() => markReviewOpened(r)}
    onOpen=${showReview(r)}
    cls=${'rv-card' + (r.seenAt || r.acknowledgedAt ? ' seen' : '')}
    attrs=${{ id: 'review-' + encodeURIComponent(r.key), 'data-review': r.key }}
  />`;
}

export function reviewModal(r: GlassReview) {
  const setup = getState().snapshot?.reviewSetup;
  const effective = (r.repoKey && setup?.perRepo?.[r.repoKey]) || setup;
  const meta = reviewMeta(r);
  return [
    html`<h3><a href=${r.reviewUrl} target="_blank" rel="noopener" onClick=${() => void reviewRequest('review-seen', { key: r.key })}>${r.repo}#${r.number}</a> ${r.title} ${badge(r)}</h3>`,
    html`<div class="sub" title=${meta.text}>${meta.nodes}</div>`,
    html`<div class="sec">asked by</div><div class="rv-asker">${asker(r)}</div>`,
    (r.summary || r.blocking?.length || r.reviewerNotes) && html`<div class="sec">findings</div>${findings(r)}`,
    r.staged && html`<div class="sec">pending review</div><div>${staged(r)}</div>`,
    r.postedAt && html`<div class="sec">posted review</div><div>${posted(r)}</div>`,
    html`<div class="sec">actions</div><div class="rv-modal-actions"><${ReviewActions} r=${r} canDraft=${r.mode ? r.mode !== 'notify' : effective?.mode !== 'notify'} publish=${r.publish ?? effective?.publish ?? false} /></div>`,
  ];
}

const REVIEW_MODE_LABELS: Record<NonNullable<GlassSnapshot['reviewSetup']>['mode'], string> = {
  notify: 'Notify',
  'on-demand': 'On-demand',
  'auto-draft': 'Auto draft',
  'auto-review': 'Auto review',
};

export function Reviews({ inp, setup, repo = '' }: { inp: SectionInputs['reviews']; setup?: GlassSnapshot['reviewSetup']; repo?: string }) {
  const effective = (repo && setup?.perRepo?.[repo]) || setup;
  const canDraft = effective?.mode !== 'notify';
  const publish = effective?.publish ?? false;
  return [
    setup?.enabled
      ? html`<div class="rv-controls"><span>Review mode · ${repo || 'default'}: ${REVIEW_MODE_LABELS[effective?.mode ?? 'notify']}</span><span>Publish: ${publish ? 'on' : 'off'}</span><span class="dim">${setup.identity ?? 'GitHub identity'} · pick ${setup.running ? 'running' : 'not running'} · read-only</span></div>`
      : html`<div class="empty">Enable review notifications: <code>lobstah setup reviews</code></div>`,
    ...reviewSections(inp.list).map(({ id, title, groups, count }) => {
      const heading = count === undefined ? title : `${title} (${count})`;
      const stackCard = (stack: NonNullable<GlassReview['stack']>, reviews: GlassReview[]) =>
        html`<${StackCard}
          key=${`review-stack:${stack.id}`}
          id=${`review-stack:${stack.id}`}
          prState=${reviews.some((review) => ['open', 'draft'].includes(reviewPrState(review))) ? 'open' : reviews.some((review) => reviewPrState(review) === 'merged') ? 'merged' : 'closed'}
          repo=${reviews[0]!.repoKey ?? reviews[0]!.repo}
          updatedAt=${reviews
            .map((review) => review.updatedAt ?? review.postedAt ?? review.draftedAt ?? review.requestedAt)
            .sort()
            .at(-1)}
          range=${reviews.length === 1 ? `#${reviews[0]!.number}` : `#${reviews[0]!.number} → #${reviews.at(-1)!.number}`}
          header=${{
            title: stack.title ?? reviews.at(-1)!.title,
            titleAttr: stack.title ?? reviews.at(-1)!.title,
            attrs: { 'data-review-stack': stack.id, 'aria-label': stack.title ?? reviews.at(-1)!.title },
          }}
          members=${() => reviews.map((review) => card(review, canDraft, publish))}
        />`;
      const contents =
        inp.view === 'cards'
          ? html`<section class="rv-group"><div class="cards">${groups.flatMap(({ stack, reviews }) =>
              stack ? [stackCard(stack, reviews)] : reviews.map((review) => card(review, canDraft, publish)),
            )}</div></section>`
          : groups.map(
              ({ stack, reviews }) =>
                html`<section class="rv-group">${
                  stack
                    ? html`<div class="cards">${stackCard(stack, reviews)}</div>`
                    : Table(
                        ['PR', 'title', 'author', 'asked by', 'asked', 'state', ''],
                        reviews.map((review) => row(review, canDraft, publish)),
                        'no review requests match',
                      )
                }</section>`,
            );
      return id === 'needs'
        ? html`<section class="rv-section" data-review-section=${id}><h2>${heading}</h2>${groups.length ? contents : html`<p class="empty">No reviews need you</p>`}</section>`
        : html`<details class="rv-section" data-review-section=${id} open=${inp.expanded?.[id] === true} onToggle=${(event: Event) => {
            const expanded = (event.currentTarget as HTMLDetailsElement).open;
            if ((getState().prefs.reviewSections?.[id] === true) !== expanded)
              setPrefs({ reviewSections: { ...getState().prefs.reviewSections, [id]: expanded } });
          }}><summary>${heading}</summary>${contents}</details>`;
    }),
  ];
}

export function reviewGroups(reviews: readonly GlassReview[]): Array<{ stack?: GlassReview['stack']; reviews: GlassReview[] }> {
  const groups: Array<{ stack?: GlassReview['stack']; reviews: GlassReview[] }> = [];
  const seen = new Set<string>();
  for (const review of reviews) {
    if (seen.has(review.key)) continue;
    const members = review.stack ? review.stack.keys.flatMap((key) => reviews.filter((candidate) => candidate.key === key)) : [review];
    members.forEach((member) => seen.add(member.key));
    const previous = groups.at(-1);
    if (!review.stack && previous && !previous.stack) previous.reviews.push(review);
    else groups.push({ stack: review.stack, reviews: members });
  }
  return groups;
}

export type ReviewSectionId = 'needs' | 'waiting' | 'done';

export interface ReviewSection {
  id: ReviewSectionId;
  title: string;
  groups: ReturnType<typeof reviewGroups>;
  count?: number;
}

export function reviewSections(reviews: readonly GlassReview[]): ReviewSection[] {
  const needs: ReviewSection = { id: 'needs', title: 'Needs your review', groups: [] };
  const waiting: ReviewSection = { id: 'waiting', title: 'Waiting on response', groups: [] };
  const done: ReviewSection = { id: 'done', title: 'Done', groups: [] };
  const sections = [needs, waiting, done];
  const urgency = (review: GlassReview): number => {
    if (review.requestRemoved) return 2;
    if (['MERGED', 'CLOSED'].includes(review.prState ?? '') || ['merged', 'closed'].includes(review.state)) return 2;
    return ['posted', 'returned'].includes(review.state) && !review.reReview ? 1 : 0;
  };
  const recent = (review: GlassReview): string => review.updatedAt ?? review.postedAt ?? review.requestedAt;
  const groups = reviewGroups(reviews).flatMap((group) => (group.stack ? [group] : group.reviews.map((review) => ({ reviews: [review] }))));
  groups.sort((left, right) => {
    const latest = (group: { reviews: GlassReview[] }): string => group.reviews.map(recent).sort().at(-1) ?? '';
    return latest(right).localeCompare(latest(left));
  });
  for (const group of groups) {
    const section = sections[Math.min(...group.reviews.map(urgency))]!;
    const previous = section.groups.at(-1);
    if (!('stack' in group && group.stack) && previous && !previous.stack) previous.reviews.push(...group.reviews);
    else section.groups.push(group);
  }
  const rows = (section: ReviewSection): number => section.groups.reduce((total, group) => total + group.reviews.length, 0);
  needs.count = rows(needs);
  waiting.count = rows(waiting);
  return sections;
}
