import { ackPrAttention, requestPrMerge, requestStackMerge, setPrefs } from '../actions.js';
import type { DeckAttention } from '../../src/glass-diff.js';
import type { GlassPr, GlassStack } from '@lobstah/core';
import { shownPrAttention } from '../../src/glass-diff.js';
import type { PrsInputs } from '../../src/glass-diff.js';
import { html } from '../html.js';
import {
  Age,
  Table,
  TRAP_MARK,
  WorkerAddress,
  ageText,
  namedText,
  opener,
  prChecks,
  prLink,
  prMerge,
  prReview,
  reviewLink,
  ShowOlder,
  stackNumbers,
  stackTitle,
  watchCell,
  RepoName,
} from './common.js';
import type { OlderControl } from './common.js';
import { LinkedText } from './links.js';
import { can } from '../backend.js';
import { getState, setState } from '../store.js';
import type { Children } from '../html.js';
import { ActionIcon, Card, CardLink, PrIcon, githubAvatarUrl } from './card.js';
import type { CardPerson, CardProps, CardTone } from './card.js';
import { Button, type ButtonSize } from './button.js';
import { reviewStatus } from './reviews.js';

export function prGroups(inp: Pick<PrsInputs, 'prs' | 'stacks'>): Array<{ s: GlassStack; prs: GlassPr[] }> {
  const byStack = new Map<string, GlassPr[]>();
  for (const p of inp.prs) {
    if (!p.mine) continue;
    const members = byStack.get(p.stackId) ?? [];
    members.push(p);
    byStack.set(p.stackId, members);
  }
  return inp.stacks.flatMap((s) => {
    const prs = byStack.get(s.id);
    return prs?.length
      ? [
          {
            s: {
              ...s,
              open: prs.some((pr) => pr.state === 'OPEN'),
              numbers: s.numbers.filter((number) => prs.some((p) => p.number === number)),
            },
            prs,
          },
        ]
      : [];
  });
}

export function openPrCount(prs: readonly GlassPr[]): number {
  return prs.filter((p) => p.mine && p.state === 'OPEN').length;
}

export function prsNeedingYou(prs: readonly GlassPr[]): number {
  return prs.filter((p) => p.mine && p.state === 'OPEN' && p.badge.tone === 'bad').length;
}

const chainText = (s: GlassStack, prs: GlassPr[]) => stackNumbers(s.numbers, new Map(prs.map((p) => [p.number, p.title])));
function otherWatches(inp: Pick<PrsInputs, 'watches'>) {
  const short = (c: unknown): string => {
    const s = String(c ?? '');
    return s.length > 24 ? s.slice(0, 23) + '…' : s;
  };
  const rows = inp.watches.map(
    (w) =>
      html`<tr key=${w.key}><td>${w.key}</td><td>${w.owner}</td><td title=${w.cursor}>${short(w.cursor)}</td><td>${w.lastCheckedAt && Age(w.lastCheckedAt)}</td><td>${LinkedText(w.lastError)}</td></tr>`,
  );
  return [html`<h2>Other watches</h2>`, Table(['key', 'owner', 'cursor', 'last check', 'error'], rows, 'no other watches')];
}

function prTable(inp: PrsInputs, older: unknown, hasOlder: boolean) {
  const rowsOf = (groups: ReturnType<typeof prGroups>) =>
    groups.flatMap(({ s, prs }) => [
      html`<tr key=${'stack:' + s.id}><th colspan="8">${stackTitle(s)}${chainText(s, prs)} · floor ${s.floor}${s.open ? ' · open' : ' · history'}<${PrAck} stack=${s} prs=${prs} attention=${inp.prAttention} />${s.readiness && html`<div class=${s.readiness.allReady ? 'ok' : 'dim'}>${s.readiness.state}</div>`}</th></tr>`,
      ...prs.map(
        (p) =>
          html`<tr key=${p.key} class="rowhead" onClick=${opener('pr', p.key)}><td>${prLink(p)}</td><td class="grow">${LinkedText(p.title)}</td><td><${PrTags} state=${p.badge.state} tags=${prBadgeTags(p)} /></td><td>${prChecks(p)}</td><td>${prReview(p)}</td><td>${prMerge(p)}${p.mergeRequest && [' · ', mergeNote(p)]} <${MergeWhenGreen} p=${p} /></td><td>${watchCell(p.watch)}</td><td>${p.gate || ''}</td></tr>`,
      ),
    ]);
  const cols = ['PR', 'title', 'state', 'checks', 'review', 'merge', 'watch', 'gate'];
  const table = (groups: ReturnType<typeof prGroups>) => Table(cols, rowsOf(groups), PRS_NONE_OPEN);
  return [prSections(inp, table, older, hasOlder), otherWatches(inp)];
}

export function prSectionGroups(inp: Pick<PrsInputs, 'prs' | 'stacks'>): {
  open: ReturnType<typeof prGroups>;
  closed: ReturnType<typeof prGroups>;
} {
  const groups = prGroups(inp);
  return { open: groups.filter(({ s }) => s.open), closed: groups.filter(({ s }) => !s.open) };
}

function prSections(
  inp: PrsInputs,
  render: (groups: ReturnType<typeof prGroups>) => Children,
  older: unknown,
  hasOlder: boolean,
): Children {
  const { open, closed } = prSectionGroups(inp);
  if (!open.length && !closed.length && !hasOlder) return html`<div class="empty">${PRS_EMPTY}</div>`;
  const onToggle = (event: Event) => {
    const expanded = (event.currentTarget as HTMLDetailsElement).open;
    if ((getState().prefs.prSections?.closed === true) !== expanded)
      setPrefs({ prSections: { ...getState().prefs.prSections, closed: expanded } });
  };
  return [
    html`<section class="pr-section" data-pr-section="open"><h2>Open</h2>${open.length ? render(open) : html`<p class="empty">${PRS_NONE_OPEN}</p>`}</section>`,
    (closed.length || hasOlder) &&
      html`<details class="pr-section" data-pr-section="closed" open=${inp.expanded?.closed === true} onToggle=${onToggle}><summary>Closed</summary>${closed.length ? render(closed) : null}${older}</details>`,
  ];
}

const PRS_EMPTY = 'no PRs of yours are watched: a trap’s PR shows here, and `lobstah watch add <url>` adds one you opened';
const PRS_NONE_OPEN = 'No open PRs';

const METHOD_WORDS = { merge: 'a merge commit', squash: 'one squashed commit', rebase: 'rebased commits' } as const;

export function MergeWhenGreen({ p, size = 'md' }: { p: GlassPr; size?: ButtonSize }) {
  if (!can('pr-merge') || (!p.mine && !p.mergeRequest) || p.state !== 'OPEN') return null;
  const send = (cancel: boolean) => async (e: Event) => {
    e.stopPropagation();
    await requestPrMerge(p.key, cancel);
  };
  const method = p.mergeRequest?.method ?? p.mergeMethod;
  const how = `#${p.number} into ${p.baseRefName ?? 'its base'}${method ? ` as ${METHOD_WORDS[method]}` : ''}`;
  const queued = p.mergeRequest?.queue || p.mergeRequest?.stack?.merging?.queueEntryId || p.mergeQueue?.entry;
  const button = queued
    ? html`<${Button} size=${size} variant="primary" disabled title="Remove this PR from the queue on GitHub to cancel">In merge queue<//>`
    : p.mergeRequest
      ? html`<${Button} size=${size} variant="primary" class="on" aria-pressed="true" title=${`Merges ${how} once green; click to cancel`} action=${send(true)} sending="Cancelling merge…" done="Merge cancelled">${ActionIcon.merge}Cancel merge<//>`
      : html`<${Button} size=${size} variant="primary" aria-pressed="false" title=${`Merges ${how} once green`} action=${send(false)} sending="Requesting merge…" done=${`Merges #${p.number} when green`}>${ActionIcon.merge}Merge when green<//>`;
  return html`<span class="prmerge" onClick=${(e: Event) => e.stopPropagation()}>${button}</span>`;
}

const numberList = (numbers: readonly number[]): string => {
  const words = numbers.map((n) => `#${n}`);
  return words.length > 1 ? `${words.slice(0, -1).join(', ')} and ${words.at(-1)}` : (words[0] ?? '');
};

export function MergeStackWhenGreen({ s, prs }: { s: GlassStack; prs: GlassPr[] }) {
  if (!can('stack-merge') || !s.mine || !s.open || prs.length < 2) return null;
  const send = (cancel: boolean) => async (e: Event) => {
    e.stopPropagation();
    await requestStackMerge(s.id, cancel);
  };
  const open = prs.filter((p) => p.state === 'OPEN');
  const method = s.mergeRequest?.method ?? open[0]?.mergeMethod;
  const how = `${numberList(open.map((p) => p.number))} into ${s.floor} in order${method ? `, as ${METHOD_WORDS[method]}` : ''}`;
  const button = s.mergeRequest?.merging
    ? html`<${Button} variant="primary" class="on" aria-pressed="true" disabled title=${`GitHub is merging ${how}`}>${ActionIcon.merge}Merging<//>`
    : s.mergeRequest
      ? html`<${Button} variant="primary" class="on" aria-pressed="true" title=${`Merges ${how}, once all are green; click to cancel`} action=${send(true)} sending="Cancelling merge…" done="Merge cancelled">${ActionIcon.merge}Cancel merge<//>`
      : html`<${Button} variant="primary" aria-pressed="false" title=${`Merges ${how}, once all are green`} action=${send(false)} sending="Requesting merge…" done=${`Merges ${numberList(open.map((p) => p.number))} when green`}>${ActionIcon.merge}Merge stack when green<//>`;
  return html`<span class="prmerge stackmerge" onClick=${(e: Event) => e.stopPropagation()}>${button}</span>`;
}

export function MergeIntent({ p }: { p?: GlassPr }): Children {
  const request = p?.mergeRequest;
  if (!request) return null;
  const status = p.state === 'MERGED' ? 'Merged' : request.hold ? `On hold · ${request.hold}` : (request.summary ?? 'Waiting on CI');
  return html`<div class="merge-intent">${StatusChip('Merge when green', 'warn')}<span> · ${status}</span></div>`;
}

const mergeNote = (p: GlassPr) => html`<${MergeIntent} p=${p} />`;

export function dispatchTrap(ids: readonly (string | undefined)[]): string | undefined {
  const dispatches = getState().snapshot?.dispatches ?? [];
  for (const id of ids) {
    const x = id && dispatches.find((d) => d.id === id);
    const trap = x && [x.for, x.claimedBy].find((a) => a?.startsWith('wt:'));
    if (trap) return trap;
  }
  return undefined;
}

export type PrIconState = 'open' | 'draft' | 'merged' | 'closed';

export function PrStateIcon({ state = 'open' }: { state?: PrIconState }): Children {
  return html`<span class=${'prstate pr-' + state}>${PrIcon}</span>`;
}

export interface PrCardParts {
  key: string;
  title: Children;
  titleAttr?: string;
  prState?: PrIconState;
  status: Children;
  tone: CardTone;
  repo: string;
  number: number;
  at?: string;
  trap?: string;

  tail?: Children;
  actions: Children;
  quiet?: boolean;
  cls?: string;
  attrs?: Record<string, unknown>;
  person?: CardPerson;
  onClick: () => void;
}

export const StatusChip = (word: string, cls: string, hover?: string): Children =>
  html`<span class=${'gchip ' + cls + (word.length > 12 ? ' long' : '')} title=${hover ?? (word.length > 12 ? word : undefined)}>${word}</span>`;

export function prShapedCard(c: PrCardParts) {
  const trap = c.trap && [`${TRAP_MARK} `, WorkerAddress(c.trap)];
  const parts: Children[] = [RepoName(c.repo), c.at && [Age(c.at), ' ago'], `#${c.number}`, trap].filter(Boolean);
  const meta = parts.flatMap((part, i) => (i ? [' · ', part] : [part]));
  const text = [c.repo, c.at && `${ageText(c.at)} ago`, `#${c.number}`, c.trap && `${TRAP_MARK} ${namedText(c.trap)}`]
    .filter(Boolean)
    .join(' · ');
  return html`<${Card}
    key=${c.key}
    title=${c.title}
    titleAttr=${c.titleAttr}
    icon=${html`<${PrStateIcon} state=${c.prState} />`}
    iconFirst
    state=${c.prState === 'merged' || c.prState === 'closed' ? undefined : { word: '', tone: c.tone, mark: 'edge' }}
    status=${[c.status, c.tail]}
    context=${meta}
    contextTitle=${text}
    actions=${c.actions}
    quiet=${c.quiet}
    cls=${['prcard', c.cls].filter(Boolean).join(' ')}
    attrs=${c.attrs}
    person=${c.person}
    onClick=${c.onClick}
  />`;
}

export function prAuthor(p: Pick<GlassPr, 'author'>): CardPerson | undefined {
  if (!p.author) return undefined;
  const avatarUrl = githubAvatarUrl(p.author);
  return { login: p.author, ...(avatarUrl ? { avatarUrl } : {}), role: 'author' };
}

const PR_STATE_WORD = { open: 'Open', draft: 'Draft', merged: 'Merged', closed: 'Closed' } as const;

export interface PrStatusTag {
  word: string;
  tone: CardTone;
  hover?: string;
  unread?: boolean;
}

export function PrTags({ state, tags = [] }: { state?: PrIconState; tags?: readonly PrStatusTag[] }): Children {
  return [
    state && StatusChip(PR_STATE_WORD[state], 'pr-' + state),
    ...tags
      .filter((tag) => tag.word.toLowerCase() !== state)
      .map(
        (tag) =>
          html`<span data-review-unread=${tag.unread || undefined} aria-label=${tag.unread ? 'Needs attention' : undefined}>${StatusChip((tag.unread ? '● ' : '') + tag.word, tag.tone, tag.hover)}</span>`,
      ),
  ];
}

export function prBadgeTags(p: GlassPr): PrStatusTag[] {
  const review = getState().snapshot?.reviews?.find((review) => review.key.replace(/^review:/, 'pr:') === p.key);
  const reviewTags = review?.reReview || review?.autoReapproved ? [reviewStatus(review)] : [];
  return p.state === 'OPEN' && !p.draft && p.badge.tone !== 'ok'
    ? [
        { word: p.badge.text.toLowerCase(), tone: p.badge.tone, hover: /^checks\b/.test(p.badge.text) ? prChecks(p) : undefined },
        ...reviewTags,
      ]
    : reviewTags;
}

export function prCardPending(p: GlassPr, attention: readonly DeckAttention[], stack?: GlassStack): DeckAttention[] {
  return shownPrAttention(attention, [p], stack ? [stack] : []).filter((a) => !a.acked && (a.key === p.key || !!stack));
}

export function prCard(
  p: GlassPr,
  opts: { quiet?: boolean; attention?: readonly DeckAttention[]; stack?: GlassStack; onOpen?: () => void } = {},
) {
  const state = p.badge.state;
  const pending = prCardPending(p, opts.attention ?? [], opts.stack);
  return prShapedCard({
    key: p.key,
    title: p.title ? LinkedText(p.title) : '#' + p.number,
    titleAttr: p.title || undefined,
    prState: state,
    status: html`<${PrTags} state=${state} tags=${prBadgeTags(p)} />`,
    tail: mergeNote(p),
    tone: p.badge.tone,
    repo: p.repo,
    number: p.number,
    at: p.mergedAt || p.closedAt || p.updatedAt || p.firstSeenAt || p.observedAt,
    trap: dispatchTrap(p.dispatchIds),
    person: prAuthor(p),
    actions: [html`<${MergeWhenGreen} p=${p} />`, html`<${CardLink} href=${reviewLink(p.url)} onOpen=${() => ackOnOpen(pending)} />`],
    quiet: opts.quiet,
    cls: opts.quiet ? 'acked' : undefined,
    onClick: () => {
      opts.onOpen?.();
      ackOnOpen(pending);
      opener('pr', p.key)();
    },
  });
}

export function stackMembers(s: Pick<GlassStack, 'numbers'>, prs: readonly GlassPr[]): GlassPr[] {
  const order = new Map(s.numbers.map((n, i) => [n, i]));
  return [...prs].sort((a, b) => (order.get(a.number) ?? Infinity) - (order.get(b.number) ?? Infinity) || a.number - b.number);
}

const prChangedAt = (p: GlassPr): string | undefined => p.mergedAt || p.closedAt || p.updatedAt || p.firstSeenAt || p.observedAt;

export function stackUpdatedAt(prs: readonly GlassPr[]): string | undefined {
  return prs
    .map(prChangedAt)
    .filter((at): at is string => !!at)
    .sort()
    .at(-1);
}

export function stackSummary(s: Pick<GlassStack, 'readiness'>, prs: readonly GlassPr[]): { text: string; tone: CardTone } {
  const open = prs.filter((p) => p.state === 'OPEN');
  if (!open.length) return prs.some((p) => p.state === 'MERGED') ? { text: 'merged', tone: 'dim' } : { text: 'closed', tone: 'dim' };
  if (s.readiness?.allReady) return { text: 'ready to merge', tone: 'ok' };
  const failing = open.filter((p) => p.badge.tone === 'bad').length;
  if (failing) return { text: `${failing} failing`, tone: 'bad' };
  const green = open.filter((p) => p.badge.tone === 'ok').length;
  return { text: `${green} of ${open.length} green`, tone: green === open.length ? 'ok' : 'warn' };
}

const stackOpen = (id: string): boolean => !!getState().openStacks?.[id];

export function toggleStack(id: string): void {
  const open = { ...(getState().openStacks ?? {}) };
  if (open[id]) delete open[id];
  else open[id] = true;
  setState({ openStacks: open });
}

const StackIcon = html`<svg class="pricon" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" fill="currentColor"><path d="M7.122.392a1.75 1.75 0 0 1 1.756 0l5.003 2.902c.83.481.83 1.68 0 2.162L8.878 8.358a1.75 1.75 0 0 1-1.756 0L2.119 5.456a1.251 1.251 0 0 1 0-2.162ZM8.125 1.69a.248.248 0 0 0-.25 0l-4.63 2.685 4.63 2.685a.248.248 0 0 0 .25 0l4.63-2.685ZM1.601 7.789a.75.75 0 0 1 1.025-.273l5.249 3.044a.248.248 0 0 0 .25 0l5.249-3.044a.75.75 0 0 1 .752 1.298l-5.248 3.044a1.75 1.75 0 0 1-1.756 0L1.874 8.814A.75.75 0 0 1 1.6 7.789Zm0 3.5a.75.75 0 0 1 1.025-.273l5.249 3.044a.248.248 0 0 0 .25 0l5.249-3.044a.75.75 0 0 1 .752 1.298l-5.248 3.044a1.75 1.75 0 0 1-1.756 0l-5.248-3.044a.75.75 0 0 1-.273-1.025Z" /></svg>`;

export interface StackCardProps {
  id: string;
  prState: PrIconState;
  repo: string;
  updatedAt?: string;
  range?: string;
  header: Omit<CardProps, 'icon' | 'iconFirst' | 'extra' | 'cls' | 'onClick' | 'context' | 'contextTitle' | 'now' | 'nowTitle'>;
  members: () => Children;
  onOpen?: () => void;
}

export function StackCard({ id, prState, repo, updatedAt, range, header, members, onOpen }: StackCardProps): Children {
  const context: Children = [RepoName(repo), updatedAt && [' · updated ', Age(updatedAt), ' ago']];
  const contextTitle = [repo, updatedAt && `updated ${ageText(updatedAt)} ago`].filter(Boolean).join(' · ');
  const open = stackOpen(id);
  const toggle = (): void => {
    if (!open) onOpen?.();
    toggleStack(id);
  };
  return Card({
    ...header,
    context: range ?? context,
    contextTitle: range ?? contextTitle,
    now: range ? context : undefined,
    nowTitle: range ? contextTitle : undefined,
    icon: html`<span class=${'prstate pr-' + prState}>${StackIcon}</span>`,
    iconFirst: true,
    cls: ['prcard stackcard', open && 'open'].filter(Boolean).join(' '),
    attrs: {
      ...header.attrs,
      'data-stack': id,
      role: 'button',
      tabindex: '0',
      'aria-expanded': String(open),
      onKeyDown: (event: KeyboardEvent): void => {
        if ((event.key === 'Enter' || event.key === ' ') && event.target === event.currentTarget) {
          event.preventDefault();
          toggle();
        }
      },
    },
    onClick: toggle,
    extra: open && html`<div class="stackmembers" onClick=${(event: Event) => event.stopPropagation()}>${members()}</div>`,
  });
}

export function PrStackCard({ s, prs, attention }: { s: GlassStack; prs: GlassPr[]; attention: readonly DeckAttention[] }) {
  const members = stackMembers(s, prs);
  const top = members.at(-1)!;
  const summary = stackSummary(s, prs);
  const prState: PrIconState = prs.some((pr) => pr.state === 'OPEN')
    ? 'open'
    : prs.some((pr) => pr.state === 'MERGED')
      ? 'merged'
      : 'closed';
  const actionable = prState === 'open';
  const at = stackUpdatedAt(prs);
  const title = s.title || top.title || `#${top.number}`;
  const pending = shownPrAttention(attention, prs, [s]).filter((a) => !a.acked);
  return StackCard({
    id: s.id,
    prState,
    repo: s.repo,
    updatedAt: at,
    onOpen: () => ackOnOpen(pending),
    members: () => members.map((p) => prCard(p, { attention })),
    header: {
      title: s.title ? html`<span class="stacktitle">${LinkedText(s.title)}</span>` : LinkedText(title),
      titleAttr: title,
      state: actionable ? { word: '', tone: summary.tone, mark: 'edge' } : undefined,
      status: [
        s.mergeRequest && StatusChip(s.mergeRequest.merging ? 'merging' : 'merges when green', s.mergeRequest.merging ? 'warn' : 'dim'),
        html`<${PrTags} state=${!actionable ? prState : undefined} tags=${actionable ? [{ word: summary.text, tone: summary.tone }] : []} />`,
        StatusChip(`${members.length} PRs`, 'dim'),
      ],
      actions: [
        html`<${MergeStackWhenGreen} s=${s} prs=${members} />`,
        html`<${CardLink} href=${reviewLink(top.url)} onOpen=${() => ackOnOpen(pending)} />`,
      ],
      person: prAuthor(top),
    },
  });
}

function prCards(inp: PrsInputs, older: unknown, hasOlder: boolean) {
  const stacksOf = (groups: ReturnType<typeof prGroups>) =>
    html`<div class="cards">${groups.map(({ s, prs }) =>
      prs.length > 1
        ? html`<${PrStackCard} key=${'stack:' + s.id} s=${s} prs=${prs} attention=${inp.prAttention} />`
        : prCard(prs[0]!, { attention: inp.prAttention, stack: s }),
    )}</div>`;
  return [prSections(inp, stacksOf, older, hasOlder), otherWatches(inp)];
}

export function PrAck({ stack, prs, attention }: { stack: GlassStack; prs: GlassPr[]; attention: readonly DeckAttention[] }) {
  const pending = shownPrAttention(attention, prs, [stack]).filter((a) => !a.acked);
  if (!pending.length) return null;
  return html`<${AckButton} pending=${pending} label=${prs.length > 1 ? 'Ack stack' : 'Ack'} stack=${stack.id} />`;
}

export function ackOnOpen(pending: DeckAttention[]): void {
  if (!pending.length || !can('pr-ack')) return;
  void ackPrAttention(pending).catch(() => {});
}

function AckButton({ pending, label, stack }: { pending: DeckAttention[]; label: string; stack?: string }) {
  if (!can('pr-ack')) return null;
  const ack = async (e: Event) => {
    e.stopPropagation();
    await ackPrAttention(pending);
  };
  return html`<span class="prack" onClick=${(e: Event) => e.stopPropagation()}><${Button} data-stack=${stack} action=${ack} sending="Acknowledging…">${label}<//></span>`;
}

export function PRs({ inp, more }: { inp: PrsInputs; more?: OlderControl }) {
  const older = more && html`<${ShowOlder} kind="prs" more=${more} />`;
  const hasOlder = !!more && can('older') && (more.left > 0 || !!more.error);
  return inp.view === 'cards' ? prCards(inp, older, hasOlder) : prTable(inp, older, hasOlder);
}
