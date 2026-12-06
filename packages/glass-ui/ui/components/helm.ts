import { WithdrawalNote } from './decision-withdrawal.js';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { ThreadSummary, ThreadView, ThreadEntry, ThreadAttachment, ThreadTrackedItem } from '@lobstah/core';
import type { ComponentChildren } from 'preact';
import { html } from '../html.js';
import { backend, fileUrl } from '../backend.js';
import { getState, viewOf } from '../store.js';
import type { PendingMessage } from '../store.js';
import { openDecision, openLightbox } from '../actions.js';
import { MarkdownElements } from './markdown.js';
import { closeThreadSheet, markThreadResponseSeen, openThread, reopenConversation, settlePendingMessages } from '../thread-actions.js';
import { safeHref } from '../../src/glass-markdown.js';
import { ThreadComposer } from './thread-composer.js';
import { Button } from './button.js';
import { SectionHead } from './section-head.js';
import { LinkedText } from './links.js';
import { Age, dispatchContext, ImageThumb } from './common.js';
import { DecisionRow } from './decision-row.js';
import { InlineDecisionAnswer } from './decisions.js';
import { isIconVerb, VerbIcon, WorkStateIcon, WorkStatePill, type WorkStateIconState } from './run-status.js';
import { dispatchHeadCard } from './dispatches.js';
import { ReportEmbed } from './decision-embeds.js';
import { HelmIcon, PersonIcon, WORK_ICON } from './icons.js';
import type { WorkKind } from './icons.js';
import { Sheet } from './sheet.js';

function useThread(id: string | undefined) {
  const [loaded, setLoaded] = useState<{ id: string; view: ThreadView }>(),
    [error, setError] = useState('');
  const snapshot = getState().snapshot;
  const revision = snapshot?.threads?.find((t) => t.id === id)?.updatedAt;
  const cards = snapshot?.decisions?.map((c) => c.key).join(',');
  useEffect(() => {
    setError('');
  }, [id]);
  useEffect(() => {
    let live = true;
    if (id && backend().thread)
      backend().thread!(id).then(
        (r) => {
          if (!live) return;
          if (r.ok) {
            setLoaded({ id, view: r.data });
            setError('');
          } else setError('This conversation is unavailable');
        },
        () => live && setError('The conversation could not be loaded'),
      );
    else if (id) setError('This conversation is unavailable');
    return () => {
      live = false;
    };
  }, [id, revision, cards]);
  const started: ThreadView | undefined = id ? getState().startedThreads?.[id] : undefined;
  return { view: loaded && loaded.id === id ? loaded.view : started, error };
}
function useSeen(view: ThreadView) {
  const box = useRef<HTMLDivElement>(null);
  const state = getState(),
    covered = !!(state.reportSheet || state.lightbox || state.messageSheet);
  useEffect(() => {
    let marked = false,
      busy = false,
      visible = typeof IntersectionObserver !== 'function';
    const seen = async () => {
      if (covered || document.hidden || !visible || marked || busy || !view.unreadResponse || !view.responseSeq) return;
      busy = true;
      marked = await markThreadResponseSeen(view.id, view.responseSeq);
      busy = false;
    };
    const observer =
      typeof IntersectionObserver === 'function'
        ? new IntersectionObserver((entries) => {
            visible = entries.some((entry) => entry.isIntersecting);
            void seen();
          })
        : undefined;
    if (box.current) observer?.observe(box.current);
    void seen();
    document.addEventListener('visibilitychange', seen);
    return () => {
      observer?.disconnect();
      document.removeEventListener('visibilitychange', seen);
    };
  }, [view.id, view.responseSeq, view.unreadResponse, covered]);
  return box;
}
function ThreadResponse({ view }: { view: ThreadView }) {
  const box = useSeen(view);
  return html`<div class="thread-response" ref=${box}>${outcome(view)}${
    view.responseText &&
    html`<div class="thread-msg from-helm"><div class="thread-bubble"><p class="thread-meta"><${Avatar} by="helm" /><span>${view.responseAt ? html`Helm · ${Age(view.responseAt)} ago` : 'Helm'}</span></p><div class="thread-text">${LinkedText(view.responseText)}</div></div></div>`
  }</div>`;
}
function Avatar({ by }: { by: 'helm' | 'person' }) {
  return html`<span class=${`thread-avatar ${by}`} aria-hidden="true">${by === 'helm' ? HelmIcon : PersonIcon}</span>`;
}
function SeenMark({ view }: { view: ThreadView }) {
  const box = useSeen(view);
  return html`<div class="thread-seen" ref=${box} aria-hidden="true"></div>`;
}
export function ThreadNotes({ id }: { id: string }) {
  const { view, error } = useThread(id);
  return html`<aside class="thread-notes"><p class="thread-notes-title"><${Avatar} by="helm" /><a href=${`#thread/${id}`}>${view?.title ?? 'Conversation'}</a></p>${error && html`<p class="dim">${error}</p>`}${view && html`<${ThreadResponse} view=${view} />`}${view && Notes(view)}</aside>`;
}
function Notes(view: Pick<ThreadView, 'notes' | 'notesAt'>) {
  const notes = [
    ...view.notes.decided.map((text) => ({ text, decided: true })),
    ...view.notes.open.map((text) => ({ text, decided: false })),
  ];
  return (
    notes.length > 0 &&
    html`<section class="thread-notes-box" aria-label="Notes">
      <p class="thread-notes-head">Notes · helm${view.notesAt && html` · updated ${Age(view.notesAt)} ago`}</p>
      <ul>${notes.map(
        ({ text, decided }) =>
          html`<li class=${decided ? 'decided' : 'open'}><span class="thread-note-mark" aria-hidden="true">${decided ? '✓' : '?'}</span><span class="sr-only">${decided ? 'Decided: ' : 'Open: '}</span><span>${LinkedText(text)}</span></li>`,
      )}</ul>
    </section>`
  );
}

const WORK_LABEL: Record<WorkKind, string> = { dispatch: 'Dispatch', pr: 'PR', card: 'Card', todo: 'Todo', report: 'Report', plan: 'Plan' };
function WorkIcon({ kind }: { kind: WorkKind }) {
  return html`<span class=${`thread-work-icon work-kind-${kind}`} title=${WORK_LABEL[kind]}>${WORK_ICON[kind]}<span class="sr-only">${WORK_LABEL[kind]}: </span></span>`;
}
function WorkCard({
  kind,
  title,
  href,
  external = false,
  meta,
  state,
}: {
  kind: WorkKind;
  title: ComponentChildren;
  href?: string;
  external?: boolean;
  meta?: ComponentChildren[];
  state?: { state: WorkStateIconState; label: string };
}) {
  const removed = state?.state === 'removed';
  const muted = removed || state?.state === 'withdrawn';
  const name =
    href && !removed
      ? html`<a class="thread-work-title" href=${safeHref(href)} target=${external ? '_blank' : undefined} rel=${external ? 'noopener' : undefined}>${title}</a>`
      : html`<span class="thread-work-title">${title}</span>`;
  const line = [WORK_LABEL[kind], ...(meta ?? [])].flatMap((part, i) => (i ? [' · ', part] : [part]));
  return html`<div class=${`thread-work thread-work-${kind}${muted ? ' removed' : ''}`}><${WorkIcon} kind=${kind} /><div class="thread-work-body">${name}<span class="thread-work-meta dim">${line}</span></div>${state && html`<${WorkStatePill} state=${state.state} label=${state.label} />`}</div>`;
}
function Work({ kind, children }: { kind: WorkKind; children: ComponentChildren }) {
  return html`<div class=${`thread-work thread-work-embed thread-work-${kind}`}><${WorkIcon} kind=${kind} /><div class="thread-work-body">${children}</div></div>`;
}
const linkedAt = (at: string | undefined): ComponentChildren[] => (at ? [html`linked ${Age(at)} ago`] : []);
const trackedItem = (view: ThreadView | undefined, kind: ThreadTrackedItem['kind'], ...refs: Array<string | undefined>) =>
  view?.tracked?.find((t) => t.kind === kind && refs.some((ref) => ref && (t.ref === ref || t.href === ref)));
function prStatus(pr: { state: string; draft: boolean; checks: { failed: number } }): string {
  if (pr.state === 'MERGED') return 'merged';
  if (pr.state === 'CLOSED') return 'closed without merging';
  return pr.draft ? 'draft' : pr.checks.failed > 0 ? 'checks failing' : 'open';
}
function prUrl(ref: string): string {
  const m = /^(?:pr:)?([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)#(\d+)$/.exec(ref.trim());
  return m ? `https://github.com/${m[1]}/${m[2]}/pull/${m[3]}` : ref;
}
function ThreadLink({
  kind,
  reference: ref,
  text,
  view,
  at,
}: {
  kind: string;
  reference: string;
  text: string;
  view?: ThreadView;
  at?: string;
}) {
  const snapshot = viewOf(getState());
  if (kind === 'report') {
    const key = ref.startsWith('report:') ? ref : `report:${ref}`;
    return html`<${Work} kind="report"><div class="thread-links cards"><${ReportEmbed} reference=${{ kind: 'report', key }} /></div><//>`;
  }
  if (kind === 'dispatched') return html`<${ThreadDispatch} id=${ref} text=${text} view=${view} at=${at} />`;
  const pr = snapshot?.prs.find((p) => p.url === ref || p.key === ref);
  if (pr) {
    const status = prStatus(pr);
    const tracked = trackedItem(view, 'pr', pr.key, pr.url, ref);
    return html`<${WorkCard} kind="pr" title=${pr.title ? LinkedText(pr.title) : `#${pr.number}`} href=${`#pr/${encodeURIComponent(pr.key)}`}
      meta=${[`${pr.repo}#${pr.number}`, ...linkedAt(at)]} state=${trackedStateIcon({ state: tracked?.state ?? 'open', status })} />`;
  }
  if (kind === 'pr') {
    const tracked = trackedItem(view, 'pr', ref, prUrl(ref));
    return html`<${WorkCard} kind="pr" title=${tracked?.title ?? LinkedText(text)} href=${prUrl(ref)} external meta=${linkedAt(at)} state=${tracked && trackedStateIcon(tracked)} />`;
  }
  return html`<${WorkCard} kind="plan" title=${LinkedText(text)} href=${ref} external meta=${linkedAt(at)} />`;
}
function useDispatch(id: string) {
  const key = id.replace(/^(work|chore):/, '');
  const cached = viewOf(getState())?.dispatches.find((d) => d.id === key);
  const [loaded, setLoaded] = useState<typeof cached>();
  useEffect(() => {
    let live = true;
    if (!cached)
      void backend()
        .dispatch(id)
        .then((r) => {
          if (live && r.ok) setLoaded(r.data);
        })
        .catch(() => {});
    return () => {
      live = false;
    };
  }, [id, !!cached]);
  return cached ?? loaded;
}
function AboutDispatch({ id }: { id: string }) {
  const dispatch = useDispatch(id);
  if (!dispatch) return html`<p class="thread-about"><a href=${`#dispatch/${encodeURIComponent(id)}`}>Open dispatch</a></p>`;
  const snapshot = viewOf(getState());
  const prs = dispatch.prList?.length
    ? dispatch.prList
    : dispatch.prHead
      ? [dispatch.prHead]
      : (snapshot?.prs ?? []).filter((pr) => pr.dispatchIds.includes(dispatch.id));
  return html`<div class="thread-about cards">${dispatchHeadCard(dispatch, prs)}</div>`;
}
function ThreadDispatch({ id, text, view, at }: { id: string; text: string; view?: ThreadView; at?: string }) {
  const dispatch = useDispatch(id);
  const key = id.replace(/^(work|chore):/, '');
  const tracked = trackedItem(view, 'dispatch', key);
  const href = `#dispatch/${encodeURIComponent(key)}`;
  if (tracked && isRemoved(tracked))
    return html`<${WorkCard} kind="dispatch" title="Removed dispatch" meta=${linkedAt(at)} state=${trackedStateIcon(tracked)} />`;
  if (dispatch) {
    const trap = [dispatch.for, dispatch.claimedBy].find((a) => a?.startsWith('wt:'));
    const where = dispatch.repo || trap ? [dispatchContext(dispatch.repo, trap)] : [];
    return html`<${WorkCard} kind="dispatch" title=${dispatch.title || tracked?.title || text} href=${href}
      meta=${[...where, ...linkedAt(at)]}
      state=${trackedStateIcon({ state: tracked?.state ?? 'open', status: dispatch.verb })} />`;
  }
  return html`<${WorkCard} kind="dispatch" title=${tracked?.title ?? LinkedText(text)} href=${href} meta=${linkedAt(at)} state=${tracked && trackedStateIcon(tracked)} />`;
}
function outcome(item: ThreadSummary | ThreadView) {
  const result = item.outcome;
  if (!result) return null;
  const chip = html`<span class="badge">${result.kind}</span>`;
  return html`<div class="thread-outcome">${
    result.ref && (result.kind === 'planned' || result.kind === 'dispatched')
      ? html`<${ThreadLink} kind=${result.kind} reference=${result.ref} text=${result.note} view=${'rounds' in item ? item : undefined} at=${result.at} />`
      : [chip, ' ', LinkedText(result.note)]
  }</div>`;
}
function Files({ view, files }: { view: ThreadView; files: readonly ThreadAttachment[] }) {
  if (!files.length) return null;
  const owner = { kind: 'thread' as const, id: view.id };
  return html`<div class="dfiles">${files.map((a) => (/\.(png|jpe?g|webp|gif)$/i.test(a.name) ? ImageThumb(fileUrl(owner, a.name), a.name, 'dimg') : html`<a href=${fileUrl(owner, a.name)} download=${a.name}>${a.name}</a>`))}</div>`;
}
function MessageText({ text, thread }: { text: string; thread?: string }) {
  const image = (name: string, alt: string): ComponentChildren =>
    thread ? ImageThumb(fileUrl({ kind: 'thread', id: thread }, name), alt, 'mdimg') : alt;
  return html`<div class="thread-text mdpage"><${MarkdownElements} text=${text} image=${image} lineBreaks="typed" glassLinks copyCode openImage=${openLightbox} /></div>`;
}
const SYSTEM_EVENT: Record<string, string> = { thread: 'Discussion started', bait: 'Bait received' };
function Entry({ entry, view, at }: { entry: ThreadEntry; view: ThreadView; at: string }) {
  if ('card' in entry) {
    const card = view.cards.find((c) => c.key === entry.card);
    if (!card) return null;
    const standing = card.standing && !card.withdrawal;
    const answer = card.withdrawal
      ? html`<${WithdrawalNote} withdrawal=${card.withdrawal} />`
      : card.answer
        ? html`<p class="thread-answer">${LinkedText([card.answer.option, card.answer.text].filter(Boolean).join(' · '))}</p>`
        : standing
          ? html`<${InlineDecisionAnswer} cardKey=${card.key} />`
          : html`<p class="dim">Closed card</p>`;
    return html`<article class=${'thread-entry thread-card-entry' + (card.withdrawal ? ' dim' : '')} style=${card.withdrawal ? { borderLeftColor: 'var(--dim)' } : undefined}><${WorkIcon} kind="card" />${standing ? html`<span class="badge warn">Card for you</span>` : null}<${Button} class=${'thread-card-title' + (card.withdrawal ? ' dim' : '')} onClick=${() => openDecision(card.key)}>${card.title}<//>${answer}${card.answer?.attachments.map((a) => html`<span class="dchip">${a.name}</span>`)}</article>`;
  }
  if ('link' in entry)
    return html`<div class="thread-entry thread-linked"><${ThreadLink} kind=${entry.link} reference=${entry.ref} text=${entry.text} view=${view} at=${at} /></div>`;
  if ('event' in entry)
    return html`<p class="thread-entry thread-system dim">${entry.event === 'tracked' ? entry.text : (SYSTEM_EVENT[entry.kind] ?? 'Classified')} · ${Age(at)} ago</p>`;
  if (entry.by === 'helm') {
    const unread = entry.seq > (view.seenThrough ?? 0);
    return html`<article class=${'thread-entry thread-msg from-helm' + (unread ? ' unread' : '')}><div class="thread-bubble"><p class="thread-meta"><${Avatar} by="helm" /><span>Helm · ${Age(at)} ago${unread && html` · <span class="thread-new">New</span>`}</span></p>${entry.text && html`<${MessageText} text=${entry.text} thread=${view.id} />`}<${Files} view=${view} files=${entry.attachments} /></div></article>`;
  }
  return html`<article class="thread-entry thread-msg from-person"><div class="thread-bubble"><p class="thread-meta"><${Avatar} by="person" /><span>You${entry.via === 'chat' ? ' · in chat' : entry.via === 'slack' ? ' · in Slack' : ''} · ${Age(at)} ago</span></p>${entry.text && html`<${MessageText} text=${entry.text} thread=${view.id} />`}<${Files} view=${view} files=${entry.attachments} /></div></article>`;
}
function Timeline({ view }: { view: ThreadView }) {
  return html`<div class="thread-timeline">${view.rounds.flatMap((round, r) =>
    round.entries.map(
      (entry, i) => html`<${Entry} key=${`${r}:${i}`} entry=${entry} view=${view} at=${('at' in entry && entry.at) || round.at} />`,
    ),
  )}</div>`;
}
const AT_NEWEST_MESSAGE_SLACK_PX = 24;
function usePinnedBottom(id: string, ready: boolean) {
  const body = useRef<HTMLDivElement>(null),
    pinned = useRef(true);
  const scroller = () => body.current?.closest<HTMLElement>('.rbody') ?? undefined;
  const stick = () => {
    const box = scroller();
    if (box && pinned.current && box.scrollTop !== box.scrollHeight - box.clientHeight) box.scrollTop = box.scrollHeight;
  };
  useLayoutEffect(() => {
    pinned.current = true;
  }, [id]);
  useLayoutEffect(stick);
  useLayoutEffect(() => {
    const box = scroller();
    if (!box || !ready) return;
    const onScroll = () => {
      pinned.current = box.scrollHeight - box.scrollTop - box.clientHeight <= AT_NEWEST_MESSAGE_SLACK_PX;
    };
    box.addEventListener('scroll', onScroll, { passive: true });
    const grown = typeof ResizeObserver === 'function' ? new ResizeObserver(stick) : undefined;
    if (body.current) grown?.observe(body.current);
    return () => {
      box.removeEventListener('scroll', onScroll);
      grown?.disconnect();
    };
  }, [id, ready]);
  return body;
}
export function ThreadSheet({ id }: { id: string }) {
  const { view, error } = useThread(id);
  const sent = (getState().pendingMessages ?? []).filter((m) => m.thread === id);
  useEffect(() => {
    if (view) settlePendingMessages(view);
  }, [view]);
  const pending = view ? sent.filter((m) => !holdsSubmission(view, m.submission)) : sent;
  const body = usePinnedBottom(id, !!view || pending.length > 0);
  const title =
    view?.title ?? getState().snapshot?.threads?.find((t) => t.id === id)?.title ?? (pending[0] && firstLine(pending[0])) ?? 'Conversation';
  const content = view
    ? html`<${Conversation} view=${view} pending=${pending} />`
    : pending.length > 0
      ? html`<div class="thread-view"><${SectionHead} title=${title} page /><div class="thread-timeline">${pending.map((m) => html`<${PendingEntry} key=${m.submission} message=${m} />`)}</div></div>`
      : error
        ? html`<p role="status">${error}</p>`
        : html`<p class="dim">Loading conversation</p>`;
  return html`<${Sheet} page=${id} title=${title} titleId="tsheet-title" cls="tsheet" onBack=${closeThreadSheet}>
    <div class="thread-sheet-body" ref=${body}>${content}</div>
  <//>`;
}
const firstLine = (m: PendingMessage) => (m.text.split('\n')[0] || m.files[0]?.name || 'Attachment').slice(0, 200);
const holdsSubmission = (view: ThreadView, submission: string) =>
  view.rounds.some((round) => round.entries.some((entry) => 'by' in entry && entry.by === 'person' && entry.submission === submission));
const PENDING_STATE: Record<PendingMessage['state'], string> = { sending: 'Sending', sent: 'Sent' };
function PendingEntry({ message }: { message: PendingMessage }) {
  return html`<article class=${`thread-entry thread-msg from-person pending-msg ${message.state}`} aria-busy=${message.state === 'sending'}>
    <div class="thread-bubble"><p class="thread-meta"><${Avatar} by="person" /><span>You · ${PENDING_STATE[message.state]}</span></p>${message.text && html`<${MessageText} text=${message.text} />`}${message.files.map((f) => html`<span class="dchip">${f.name}</span>`)}</div>
  </article>`;
}
const TRACKED_STATUS: Record<string, WorkStateIconState> = {
  merged: 'merged',
  open: 'open',
  draft: 'open',
  'closed without merging': 'closed',
  'checks failing': 'failed',
  'not watched yet': 'unknown',
  gone: 'removed',
  removed: 'removed',
  answered: 'done',
  'waiting for you': 'needs-decision',
  withdrawn: 'withdrawn',
  dropped: 'closed',
  overdue: 'limited',
  stale: 'paused',
};
const TRACKED_FALLBACK: Record<ThreadTrackedItem['state'], WorkStateIconState> = { done: 'done', stalled: 'blocked', open: 'open' };

export function trackedStateIcon(item: Pick<ThreadTrackedItem, 'state' | 'status'>): { state: WorkStateIconState; label: string } {
  const state = TRACKED_STATUS[item.status] ?? (isIconVerb(item.status) ? item.status : TRACKED_FALLBACK[item.state]);
  if (state === 'removed') return { state, label: 'Removed' };
  const words = item.status.replace(/-/g, ' ');
  return { state, label: words.charAt(0).toUpperCase() + words.slice(1) };
}
const isRemoved = (item: Pick<ThreadTrackedItem, 'state' | 'status'>) => trackedStateIcon(item).state === 'removed';

type WorkGroup = 'needs' | 'stuck' | 'running' | 'done' | 'withdrawn' | 'removed';
function workGroup(item: ThreadTrackedItem): WorkGroup {
  if (isRemoved(item)) return 'removed';
  if (item.status === 'withdrawn') return 'withdrawn';
  if (item.status === 'needs-decision' || item.status === 'waiting for you') return 'needs';
  if (item.state === 'stalled') return 'stuck';
  return item.state === 'open' ? 'running' : 'done';
}
const WORK_GROUPS: ReadonlyArray<{ group: WorkGroup; state: WorkStateIconState; words: (n: number) => string }> = [
  { group: 'needs', state: 'needs-decision', words: (n) => (n === 1 ? '1 needs you' : `${n} need you`) },
  { group: 'stuck', state: 'blocked', words: (n) => `${n} stuck` },
  { group: 'running', state: 'working', words: (n) => `${n} in progress` },
  { group: 'done', state: 'done', words: (n) => `${n} done` },
  { group: 'withdrawn', state: 'withdrawn', words: (n) => `${n} withdrawn` },
  { group: 'removed', state: 'removed', words: (n) => `${n} removed` },
];
function WorkBox({ view }: { view: ThreadView }) {
  const items = view.tracked ?? [];
  if (!items.length) return null;
  const rank = (item: ThreadTrackedItem) => WORK_GROUPS.findIndex((g) => g.group === workGroup(item));
  const sorted = [...items].sort((a, b) => rank(a) - rank(b));
  const counts = WORK_GROUPS.map((g) => ({ ...g, n: items.filter((item) => workGroup(item) === g.group).length })).filter((g) => g.n > 0);
  return html`<details class="thread-tracked" open aria-label="Linked work">
    <summary><span class="thread-notes-head">${view.state === 'tracking' ? 'Tracking · closes when this work finishes' : 'Work'}</span>${counts.map((g) => html`<${WorkStatePill} state=${g.state} label=${g.words(g.n)} />`)}</summary>
    <ul>${sorted.map((item) => {
      const icon = trackedStateIcon(item);
      const removed = isRemoved(item);
      const muted = removed || icon.state === 'withdrawn';
      const title = removed
        ? `Removed ${WORK_LABEL[item.kind].toLowerCase()}`
        : item.status === 'archived' || item.status === 'withdrawn'
          ? `${item.title} · ${icon.label}`
          : item.title;
      return html`<li class=${muted ? 'removed' : undefined}><${WorkIcon} kind=${item.kind} />${item.href && !removed ? html`<a href=${safeHref(item.href)}>${title}</a>` : html`<span>${title}</span>`}<${WorkStateIcon} state=${icon.state} label=${icon.label} /></li>`;
    })}</ul>
  </details>`;
}
function Conversation({ view, pending = [] }: { view: ThreadView; pending?: readonly PendingMessage[] }) {
  return html`<div class="thread-view"><${SectionHead} title=${view.title} page />
    ${view.about && html`<${AboutDispatch} id=${view.about} />`}${Notes(view)}<${WorkBox} view=${view} />
    ${view.rounds.length >= 6 && html`<p class="thread-hint dim">This is a long thread · A report can fill in missing facts or a plan can settle the approach</p>`}
    <${Timeline} view=${view} />${pending.length > 0 && html`<div class="thread-timeline">${pending.map((m) => html`<${PendingEntry} key=${m.submission} message=${m} />`)}</div>`}
    ${outcome(view)}<${SeenMark} view=${view} />
    ${view.state === 'resolved' ? html`<${Button} action=${() => reopenConversation(view.id)} done="Conversation reopened">Reopen<//>` : html`<${ThreadComposer} id=${view.id} />`}
  </div>`;
}
export function threadSections(items: readonly ThreadSummary[]) {
  const newest = [...items].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id));
  return {
    open: newest.filter((t) => t.state === 'open'),
    tracking: newest.filter((t) => t.state === 'tracking'),
    resolved: newest.filter((t) => t.state === 'resolved'),
  };
}
export function threadStatus(item: ThreadSummary) {
  if (item.state === 'resolved') return { verb: 'done' as const, label: 'Resolved' };
  if (item.state === 'tracking') return { verb: 'working' as const, label: 'Tracking' };
  if (item.cards.length) return { verb: 'needs-decision' as const, label: 'Waiting for you' };
  if (item.waitingForHelm) return { verb: 'queued' as const, label: 'Waiting for helm' };
  return { verb: 'done' as const, label: 'Acknowledged' };
}
const HELM_STARTED = 'Started by the helm';
function ThreadCard({ item }: { item: ThreadSummary }) {
  const status = threadStatus(item);
  const preview =
    item.responseText === 'Notes updated' ? (item.openLine ?? item.responseText) : (item.responseText ?? item.openLine ?? status.label);
  const byHelm = item.startedBy === 'helm';
  return html`<${DecisionRow} title=${item.title} label=${`${item.unreadResponse ? 'Unread response: ' : ''}${item.title}${byHelm ? `, ${HELM_STARTED}` : ''}`} state=${item.unreadResponse ? 'unread' : 'read'}
    attrs=${{ 'data-thread': item.id, class: `drow thread-card ${item.unreadResponse ? 'unread' : 'read'}` }}
    prefix=${html`<span class="thread-state" role="img" aria-label=${status.label} title=${status.label}><span aria-hidden="true"><${VerbIcon} verb=${status.verb} /></span></span>`}
    preview=${preview} meta=${[byHelm && html`<span class="thread-starter">${HelmIcon}${HELM_STARTED}</span>`, byHelm && ' · ', item.grounds, ' · ', Age(item.updatedAt), ' ago']}
    onOpen=${() => openThread(item.id)} />`;
}
export function Threads() {
  const state = getState();
  const query = state.prefs.q.toLowerCase();
  const items = (state.snapshot?.threads ?? []).filter(
    (t) => !query || `${t.title} ${t.openLine ?? ''} ${t.responseText ?? ''}`.toLowerCase().includes(query),
  );
  const sections = threadSections(items);
  const list = (items: ThreadSummary[]) =>
    html`<ul class="dlist">${items.map((item) => html`<${ThreadCard} key=${item.id} item=${item} />`)}</ul>`;
  return html`<section class="threads-page"><${SectionHead} title="Threads" page />
    ${sections.open.length ? list(sections.open) : html`<p class="empty">No open threads</p>`}
    ${sections.tracking.length > 0 && html`<details class="thread-resolved thread-tracking"><summary>Tracking (${sections.tracking.length})</summary>${list(sections.tracking)}</details>`}
    ${sections.resolved.length > 0 && html`<details class="thread-resolved"><summary>Resolved (${sections.resolved.length})</summary>${list(sections.resolved)}</details>`}
  </section>`;
}
