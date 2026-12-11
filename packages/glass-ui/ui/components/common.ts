import type { Attachment, GlassDispatch, GlassDispatchSummary, GlassOlderKind, GlassPr, GlassStack, TendAttention } from '@lobstah/core';
import { RepoIcon } from './card.js';
import type { CardState } from './card.js';
import type { GlassTrapView as GlassTrap } from '../../src/glass-diff.js';
import { useState } from 'preact/hooks';
import { desktopSession, isImageName, prBadgeClass, resumeCommand, watchState } from '../../src/glass-diff.js';
import type { ResumeSession } from '../../src/glass-diff.js';
import type { DispatchDetail, ModalType } from '../../src/glass-diff.js';
import { copyText, loadOlder, openLightbox, openTrapWindow, READ_ONLY_REASON, requestTrap, showModal } from '../actions.js';
import { getState } from '../store.js';
import { prReviewUrl } from '../../../core/src/pr-review.js';
import { html } from '../html.js';
import type { Children } from '../html.js';
import { linkParts } from '../../src/glass-links.js';
import { LinkedText, UrlLink } from './links.js';
import { HarnessIcon, harnessLabel } from './harness-icon.js';
import { workerMetadata } from '../../../core/src/worker-metadata.js';
import type { WorkerMetadata, WorkerConfig } from '@lobstah/core';
import { can, fileUrl } from '../backend.js';
import { ageText } from './age.js';
import { VERB_TONE, VerbIcon, isIconVerb } from './run-status.js';
import type { VerbTone } from './run-status.js';
import { Button } from './button.js';
import { Dialog } from './dialog.js';
import { ITEM_ICON } from './icons.js';

export { ageText };

export const Age = (iso: string | undefined | null) => html`<span data-age=${iso ?? ''} title=${iso || undefined}>${ageText(iso)}</span>`;

export function lastPassText(at: string | undefined): string {
  return at ? `last pass ${Math.max(0, Math.floor((Date.now() - Date.parse(at)) / 60000))} min ago` : 'No pass recorded';
}

export function HoverInfo({
  text,
  label = text,
  title,
  cls = '',
  focusable = true,
  children,
}: {
  text: string;
  label?: string;
  title?: string;
  cls?: string;
  focusable?: boolean;
  children?: Children;
}): Children {
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const show = (event: Event): void => {
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
    setPos({ left: Math.max(8, Math.min(rect.left, window.innerWidth - 280)), top: rect.bottom + 6 });
  };
  const fit = (tooltip: HTMLSpanElement | null): void => {
    if (!tooltip) return;
    const bounds = tooltip.getBoundingClientRect();
    if (bounds.bottom > window.innerHeight - 8) {
      const trigger = tooltip.parentElement!.getBoundingClientRect();
      tooltip.style.top = `${Math.max(8, trigger.top - bounds.height - 6)}px`;
    }
  };
  return html`<span class=${cls} tabindex=${focusable ? '0' : undefined} aria-label=${focusable ? label : undefined} title=${title}
    onMouseEnter=${show} onFocus=${show} onClick=${show} onBlur=${() => setPos(null)}
    onMouseLeave=${(event: Event): void => {
      if (!(event.currentTarget as HTMLElement).contains(document.activeElement)) setPos(null);
    }}
    onKeyDown=${(event: KeyboardEvent): void => {
      if (event.key === 'Escape') setPos(null);
    }}>
    ${children}${pos && !getState().modal && html`<span ref=${fit} class="worker-tooltip" role="tooltip" aria-hidden="true" style=${pos}>${text}</span>`}
  </span>`;
}

type WorkerInfo = { harness?: string | null; model?: string | null; config?: WorkerConfig; observedAt?: string };

export function Harness({
  worker,
  label,
  cls = 'badge',
  compact = false,
  withIcon = false,
}: {
  worker: WorkerInfo;
  label?: Children;
  cls?: string;
  compact?: boolean;
  withIcon?: boolean;
}): Children {
  const w = workerMetadata(worker);
  const text = [w.model ?? 'model unknown', w.config.effort].filter(Boolean).join(' · ');
  return html`<${HoverInfo} cls=${cls + ' worker-harness' + (compact ? ' worker-compact' : '')} text=${text} label=${compact || withIcon ? harnessLabel(w.harness) + ' · ' + text : text} title=${compact ? harnessLabel(w.harness) + ' · ' + text : undefined}>
    ${compact ? html`<${HarnessIcon} harness=${w.harness} />` : withIcon ? html`<${HarnessIcon} harness=${w.harness} /> ${harnessLabel(w.harness)}` : (label ?? w.harness ?? 'unknown harness')}
  <//>`;
}
export const WorkerIndicator = (x: Pick<GlassDispatchSummary, 'worker'>) => x.worker && html`<${Harness} worker=${x.worker} />`;

export function WorkerDetails({ worker, headless = false }: { worker: WorkerInfo | WorkerMetadata; headless?: boolean }) {
  const w = workerMetadata(worker);
  return html`<section class="worker-details"><div class="sec">${headless ? 'headless worker · launch / observation' : 'worker observation'}</div><dl>
    <dt>harness</dt><dd>${w.harness ?? 'unknown'}</dd>
    <dt>model</dt><dd>${w.model ?? 'model unknown'}</dd>
    <dt>effort</dt><dd>${w.config.effort ?? 'unknown'}</dd>
    <dt>permission mode</dt><dd>${w.config.permissionMode ?? 'unknown'}</dd>
    <dt>observed</dt><dd>${w.observedAt ?? 'unknown'}</dd>
  </dl></section>`;
}

export const ActivityLine = (x: Pick<GlassDispatchSummary, 'activity'>) =>
  x.activity &&
  html`<div class=${'activity' + (x.activity.stale ? ' stale' : '')} title=${x.activity.stale ? 'no activity past the wedge threshold' : x.activity.kind}>${x.activity.stale ? 'stale · ' : ''}${LinkedText(x.activity.summary)} · ${Age(x.activity.at)} ago</div>`;

const safeHref = (u: string | undefined): string | undefined => (u && /^https?:\/\//i.test(u) ? u : undefined);

export const WaitingLine = (x: Pick<GlassDispatchSummary, 'waiting' | 'verb'>, ago = false) => {
  const w = x.waiting;
  if (!w) return undefined;
  const href = safeHref(w.link);
  let label = href;
  try {
    if (href) label = new URL(href).host + new URL(href).pathname.replace(/\/$/, '');
  } catch {
    label = href;
  }
  return html`<div class="waiting">${x.verb}: waiting on ${w.on} · ${Age(w.since)}${ago ? ' ago' : ''}${
    href && [' · ', html`<a href=${href} target="_blank" rel="noopener noreferrer" onClick=${stop}>${label}</a>`]
  }</div>`;
};

export const BADGE_WHOLE_CHARS = 12;
const longBadge = (text: string | undefined): boolean => text !== undefined && text.length > BADGE_WHOLE_CHARS;
export const badgeTitle = (text: string | undefined): string | undefined => (longBadge(text) ? text : undefined);
export const badgeLong = (text: string | undefined): string => (longBadge(text) ? ' long' : '');

export const opener = (type: ModalType, key: string) => () => showModal(type, key);
export const stop = (e: Event) => e.stopPropagation();

export function viewerHasTerminal(): boolean {
  const viewer = getState().snapshot?.viewer;
  return !!viewer && (viewer.onMachine ? viewer.device !== 'phone' : viewer.device === 'desktop');
}

export function sessionLinkOpens(): boolean {
  const viewer = getState().snapshot?.viewer;
  return !!viewer?.onMachine && viewer.device !== 'phone';
}

export function DesktopStartAction({ url, decision = false }: { url: string; decision?: boolean }): Children {
  return html`<div class="desktop-start" onClick=${stop}>
    ${
      sessionLinkOpens()
        ? html`<${Button} class="dopt open" href=${url}>Open Claude Code<//>`
        : html`<div class="dim">${decision ? 'Open this start card on the Mac to open Claude Code' : 'Open Claude Code on the Mac to sign on'}</div>`
    }
    ${decision && html`<div class="dim">The card clears after the configured session signs on and parks.</div>`}
  </div>`;
}

export function readOnlyNotice(): Children {
  const snapshot = getState().snapshot;
  return snapshot?.viewer?.onMachine === false && !snapshot.focusToken && html`<div class="dim">${READ_ONLY_REASON}</div>`;
}

export function liveLinkNote(t: GlassTrap): Children {
  if (t.live && t.sessionWriters)
    return html`<div class="bad">Processes ${t.sessionWriters.join(' and ')} both hold this session, so its live link is hidden. End one to get it back</div>`;
  return (
    t.live &&
    t.liveLink &&
    html`<div class="dim">Opens in the Claude app or a browser, signed in to the same account. The trap keeps running on its machine</div>`
  );
}

export interface TrapRoute {
  kind: 'raise' | 'live' | 'link';
  name: string;
  where: string;
  control: (text: Children) => Children;
}

export function trapRoutes(t: GlassTrap): TrapRoute[] {
  if (t.requested || t.starting || !t.live) return [];
  const viewer = getState().snapshot?.viewer;
  const here = onThisMachine(t);
  const routes: TrapRoute[] = [];
  if (here && can('focus') && (viewer!.windowFocus || t.link)) {
    const clicked = async (e: Event) => {
      stop(e);
      return openTrapWindow(t.trapId);
    };
    routes.push({
      kind: 'raise',
      name: 'Raise window',
      where: 'on this Mac',
      control: (text) =>
        html`<${Button} class="open" title="Raise this trap's window on this Mac" aria-label="Raise this trap's window on this Mac" action=${clicked} sending="Raising…" done="Window raised">${text}<//>`,
    });
  }
  if (t.liveLink) {
    const href = t.liveLink;
    routes.push({
      kind: 'live',
      name: 'Open live in Claude',
      where: 'any device',
      control: (text) =>
        html`<${Button} class="open" href=${href} target="_blank" rel="noopener noreferrer" title="Open this live session in Claude" aria-label="Open this live session in Claude" onClick=${stop}>${text}<//>`,
    });
  }
  if (t.link && !desktopSession(t) && here && sessionLinkOpens()) {
    const href = t.link;
    routes.push({
      kind: 'link',
      name: 'Session link',
      where: 'opens its app on this Mac',
      control: (text) =>
        html`<${Button} class="open" href=${href} title="Open this session's link in its app" aria-label="Open this session's link in its app" onClick=${stop}>${text}<//>`,
    });
  }
  return routes;
}

const onThisMachine = (t: GlassTrap): boolean => !!getState().snapshot?.viewer?.onMachine && !t.boat;

const runningOn = (t: GlassTrap): string => `Running on ${t.boat ?? getState().snapshot?.viewer?.machine ?? 'its machine'}`;

function offMachineNote(t: GlassTrap): Children {
  if (location.hostname === 'localhost') {
    const address = `127.0.0.1${location.port ? ':' + location.port : ''}`;
    return html`<span class="winaction"><span class="dim">Open controls need</span> <a href=${'http://' + address} onClick=${stop}>${address}</a></span>`;
  }
  return html`<span class="dim offmachine">${t.attachCommand && viewerHasTerminal() ? runningOn(t) : `${runningOn(t)}, only reachable from there`}</span>`;
}

function noRouteNote(t: GlassTrap): Children {
  const viewer = getState().snapshot?.viewer;
  if (!onThisMachine(t)) return offMachineNote(t);
  return can('focus') && !viewer!.windowFocus && !t.link ? html`<span class="dim">Window focus is not supported here</span>` : null;
}

const focusResult = (t: GlassTrap): Children => {
  const result = getState().focusResults[t.trapId];
  return result && [' ', html`<span class="dim">${result}</span>`];
};

export function windowAction(t: GlassTrap): Children {
  if (t.requested) return html`<span class="dim">Requested — no window yet</span>`;
  if (t.starting) return html`<span class="dim">${t.starting.failedAt ? 'Did not start' : 'Starting — no window yet'}</span>`;
  if (!t.live) {
    if (!(desktopSession(t) && t.link) || !sessionLinkOpens()) return null;
    return html`<span class="winaction"><${Button} class="open" href=${t.link} title="Open this session in its app" onClick=${stop}>↗ Open<//></span>`;
  }
  const [best] = trapRoutes(t);
  if (!best) return noRouteNote(t);
  const where = !onThisMachine(t) && html`<span class="dim">${runningOn(t)}</span> `;
  return html`<span class=${'winaction' + (where ? ' offmachine' : '')}>${where}${best.control('↗ Open')}${focusResult(t)}</span>`;
}

export function trapOpenRoutes(t: GlassTrap): Children {
  const routes = trapRoutes(t);
  if (!routes.length) return windowAction(t) ?? html`<span class="dim">Signed off — no window</span>`;
  return [
    !onThisMachine(t) && html`<div class="dim offmachine">${runningOn(t)}</div>`,
    html`<div class="routes">${routes.map(
      (r) =>
        html`<div key=${r.kind} class="route">${r.control(r.name)} <span class="dim">${r.where}</span>${r.kind === 'raise' && focusResult(t)}</div>`,
    )}</div>`,
  ];
}

export function Table(headers: readonly string[], rows: Children[], empty: string) {
  if (!rows.length) return html`<div class="empty">${empty}</div>`;
  return html`<div class="wrap"><table><tbody><tr>${headers.map((h) => html`<th>${h}</th>`)}</tr>${rows}</tbody></table></div>`;
}

export interface OlderControl {
  left: number;
  loading: boolean;
  error?: string;
}

export function ShowOlder({ kind, more }: { kind: GlassOlderKind; more: OlderControl }) {
  if (!can('older') || (!more.left && !more.error)) return null;
  return html`<div class="older">${
    more.left > 0 &&
    html`<${Button} disabled=${more.loading} onClick=${() => void loadOlder(kind)}>${
      more.loading ? 'loading…' : `show ${Math.min(more.left, 50)} older (of ${more.left})`
    }<//>`
  }${more.error && html` <span class="bad">${more.error}</span>`}</div>`;
}

function CmdRow({ text, label, href }: { text: string; label?: string; href?: string }) {
  const [copied, setCopied] = useState<'code' | 'button' | null>(null);
  const copy = (which: 'code' | 'button') => async (e: Event) => {
    stop(e);
    if (!(await copyText(text))) return;
    setCopied(which);
    setTimeout(() => setCopied(null), 1000);
  };
  const content = [
    label && html`<span class="dim">${label}</span>`,
    href
      ? html`<code><a href=${href} onClick=${stop}>${text}</a></code>`
      : html`<code class=${copied === 'code' ? 'copied' : undefined} title="click to copy" onClick=${copy('code')}>${text}</code>`,
    html`<${Button} variant="icon" label="copy" onClick=${copy('button')}>${copied === 'button' ? '✓' : '⧉'}<//>`,
  ];
  return label ? html`<span class="cmd inline">${content}</span>` : html`<div class="cmd">${content}</div>`;
}
export const cmdRow = (text: string, key?: string, label?: string, href?: string) =>
  html`<${CmdRow} key=${key} text=${text} label=${label} href=${href} />`;

export const trapSessionRow = (t: GlassTrap): Children => {
  if (t.live && !desktopSession(t)) return t.attachCommand && viewerHasTerminal() ? cmdRow(t.attachCommand, undefined, 'attach:') : null;
  return t.sessionId || (t.link && desktopSession(t)) ? resumeRow(t, 'resume:') : null;
};

export const resumeRow = (session: ResumeSession, label?: string): Children => {
  if (desktopSession(session)) {
    if (!sessionLinkOpens()) return null;
    return session.link
      ? cmdRow(session.link, undefined, 'desktop thread:', session.link)
      : html`<span class="dim">desktop thread — open in the app</span>`;
  }
  if (!viewerHasTerminal()) return null;
  const command = resumeCommand(session);
  return command ? cmdRow(command, undefined, label) : html`<span class="dim">Resume command unavailable</span>`;
};

export const ImageThumb = (src: string, name: string, cls = 'thumb') =>
  html`<button
    type="button"
    class=${cls}
    title=${'view ' + name}
    onClick=${(e: Event) => {
      stop(e);
      openLightbox(src, name, e.currentTarget as Element);
    }}
  >
    <img src=${src} alt=${name} loading="lazy" />
  </button>`;

export const attachmentRows = (items: readonly Attachment[], fileUrl?: (name: string) => string) =>
  items.map((a) => [
    html`<div class="sub">${a.name} · ${a.type} · ${a.bytes} bytes</div>`,
    fileUrl && isImageName(a.name) && ImageThumb(fileUrl(a.name), a.name),
    cmdRow(a.path),
  ]);

const TRAP_ADDRESS = /\bwt:([a-z0-9][a-z0-9-]*)/g;

const knownTrapName = (trapId: string): string | undefined =>
  getState().snapshot?.trapNames?.[trapId] ?? getState().snapshot?.traps.find((trap) => trap.trapId === trapId)?.name;

export const namedText = (text: string): string =>
  text.replace(TRAP_ADDRESS, (whole: string, id: string, at: number) => {
    const name = knownTrapName(id);
    return name && !labelled(text, at, whole.length, name) ? name : whole;
  });

const labelled = (text: string, at: number, length: number, name: string): boolean =>
  text.slice(Math.max(0, at - name.length - 2), at) === `${name} (` && text[at + length] === ')';

export function trapDisplayName(trap: Pick<GlassTrap, 'trapId' | 'name' | 'label'>): string {
  return trap.name ?? knownTrapName(trap.trapId) ?? trap.label?.replace(/\s*\(wt:[^)]+\)$/, '') ?? `wt:${trap.trapId}`;
}

export function trapScope(trap: Pick<GlassTrap, 'repo' | 'configured'>): string {
  return trap.configured ? `trap:${trap.configured.profile} · ${trap.configured.grounds}` : (trap.repo ?? '');
}

export const TRAP_MARK = '🪤';
export const RepoName = (repo: string): Children => html`<span class="reponame">${RepoIcon}${repo}</span>`;

export function TrapName(trapId: string): Children {
  const address = 'wt:' + trapId;
  const name = knownTrapName(trapId) ?? address;
  if (!getState().snapshot?.traps.some((t) => t.trapId === trapId)) return html`<span class="trapname" title=${address}>${name}</span>`;
  const open = (e: Event) => {
    e.preventDefault();
    stop(e);
    showModal('trap', trapId);
  };
  return html`<a class="trapname" href="#traps" title=${address} onClick=${open}>${name}</a>`;
}

export const verbWord = (verb: string): string => verb.replace(/-/g, ' ');

export function verbTone(verb: string): VerbTone {
  if (verb === 'limited') return 'bad';
  return isIconVerb(verb) ? VERB_TONE[verb] : 'dim';
}

export function verbState(verb: string, at?: string, waitingOn?: string): CardState {
  const icon = isIconVerb(verb) ? html`<${VerbIcon} verb=${verb} at=${at} waitingOn=${waitingOn} />` : undefined;
  return { word: verbWord(verb), tone: verbTone(verb), mark: 'chip', icon };
}

export function VerbChip(verb: string, at?: string, waitingOn?: string): Children {
  const s = verbState(verb, at, waitingOn);
  return s.icon ?? html`<span class=${'gchip ' + s.tone}>${s.word}</span>`;
}

export function dispatchContext(repo: string | undefined, trap: string | undefined, at?: string): Children {
  const parts: Children[] = [repo && RepoName(repo), trap && [`${TRAP_MARK} `, WorkerAddress(trap)], at && [Age(at), ' ago']].filter(
    Boolean,
  );
  return parts.flatMap((p, i) => (i ? [' · ', p] : [p]));
}

export const WorkerAddress = (address: string): Children => {
  const m = /^wt:([a-z0-9][a-z0-9-]*)$/.exec(address);
  return m ? TrapName(m[1]!) : address;
};

export function NamedText(text: string, max = Infinity): Children[] {
  const parts: Array<{ text: string; trapId?: string; url?: string }> = [];
  for (const seg of linkParts(text)) {
    if (typeof seg !== 'string') {
      parts.push({ text: seg.url, url: seg.url });
      continue;
    }
    let last = 0;
    for (const m of seg.matchAll(TRAP_ADDRESS)) {
      if (m.index! > last) parts.push({ text: seg.slice(last, m.index) });
      const name = knownTrapName(m[1]!);
      parts.push(name && labelled(seg, m.index!, m[0].length, name) ? { text: m[0] } : { text: name ?? m[0], trapId: m[1] });
      last = m.index! + m[0].length;
    }
    if (last < seg.length) parts.push({ text: seg.slice(last) });
  }
  const total = parts.reduce((n, p) => n + p.text.length, 0);
  let budget = total > max ? max - 1 : Infinity;
  const out: Children[] = [];
  for (const p of parts) {
    if (budget <= 0) break;
    const whole = p.text.length <= budget;
    const shown = whole ? p.text : p.text.slice(0, budget);
    if (p.url) out.push(UrlLink(p.url, shown));
    else out.push(whole && p.trapId ? TrapName(p.trapId) : shown);
    budget -= p.text.length;
  }
  if (total > max) out.push('…');
  return out;
}

export const LogLines = (x: Pick<GlassDispatch, 'log'>): Children[] =>
  x.log.flatMap((e, i) => [i ? '\n' : '', e.at + '  ' + e.verb, ...(e.note ? ['  ', ...NamedText(e.note)] : [])]);

export const hasDetail = (x: GlassDispatchSummary | GlassDispatch): x is GlassDispatch => 'brief' in x;

export function detailBody(x: GlassDispatchSummary | GlassDispatch, detail?: DispatchDetail | null) {
  const progress = [
    x.elapsed && `elapsed: ${x.elapsed}`,
    x.attempt && `attempt: ${x.attempt}`,
    x.branch && `branch: ${x.branch}`,
    x.lastCommit && `last commit: ${x.lastCommit}`,
    x.aheadTrunk && `commits: ${x.aheadTrunk}`,
    x.draftPr && `draft PR: ${x.draftPr}`,
    x.updated && `updated: ${x.updated}`,
  ]
    .filter(Boolean)
    .join('\n');
  const head = html`${x.waiting && [html`<div class="sec">waiting</div>`, WaitingLine(x)]}${x.activity && [html`<div class="sec">activity</div>`, ActivityLine(x)]}${progress && [html`<div class="sec">progress</div>`, html`<pre>${LinkedText(progress)}</pre>`]}`;
  const evidence: Record<string, unknown> | undefined = x.evidence && { ...x.evidence };
  if (evidence?.worker) {
    delete evidence.worker;
    delete evidence.harness;
  }
  if (!hasDetail(x))
    return html`${head}<div class="sec">brief</div><div class=${detail?.error ? 'bad' : 'dim'}>${detail?.error ?? 'loading…'}</div>${
      x.followUp && [html`<div class="sec">forks</div>`, html`<pre>${LinkedText(x.followUp)}</pre>`]
    }${x.note && [html`<div class="sec">last note</div>`, html`<div class="loglines">${NamedText(x.note)}</div>`]}`;
  return html`${head}<div class="sec">brief</div><pre>${LinkedText(x.brief)}</pre>${
    x.attachments.length > 0 && [
      html`<div class="sec">attachments (${x.attachments.length})</div>`,
      attachmentRows(x.attachments, (name) => fileUrl({ kind: 'dispatch', lane: x.lane, id: x.id }, name)),
    ]
  }${
    x.messageAttachments.length > 0 && [
      html`<div class="sec">message attachments (${x.messageAttachments.length})</div>`,
      attachmentRows(x.messageAttachments, (name) => fileUrl({ kind: 'dispatch', lane: x.lane, id: x.id }, name)),
    ]
  }${x.followUp && [html`<div class="sec">forks</div>`, html`<pre>${LinkedText(x.followUp)}</pre>`]}<div class="sec">log</div><div class="loglines">${
    x.log.length ? LogLines(x) : 'no entries yet'
  }</div>${x.inbox.length > 0 && [html`<div class="sec">inbox</div>`, html`<div class="loglines">${LinkedText(x.inbox.join('\n---\n'))}</div>`]}${
    x.awaitingReply && [
      html`<div class="sec">awaiting reply</div>`,
      html`<div>${LinkedText(x.awaitingReply.line)} · from ${x.awaitingReply.from} · ${Age(x.awaitingReply.sentAt)} ago</div>`,
    ]
  }${evidence && [html`<div class="sec">evidence</div>`, html`<div class="loglines">${LinkedText(JSON.stringify(evidence))}</div>`]}`;
}

export function addrCell(x: GlassDispatchSummary) {
  if (x.for)
    return [
      WorkerAddress(x.for),
      x.evidence && x.evidence.deliveredTo
        ? [' ', html`<span class="ok">✓delivered</span>`]
        : [' ', html`<span class="warn">waiting</span>`],
    ];
  return x.claimedBy ? WorkerAddress(x.claimedBy) : '';
}

export function prHeadCell(x: GlassDispatchSummary) {
  const h = x.prHead;
  if (!h) return '';
  return [
    html`<a href=${reviewLink(h.url)} target="_blank" rel="noopener" onClick=${stop}>${h.several ? `#${h.number}` : 'PR'}</a>`,
    h.badge && [
      ' ',
      html`<span class=${'badge ' + prBadgeClass(h.badge)} title=${'observed ' + h.badge.observedAt}>${h.badge.text}</span>`,
    ],
    h.open > 1 && [' ', html`<span class="dim" title=${`${h.open} open PRs`}>+${h.open - 1} open</span>`],
    x.prGate && [' ', html`<span class="badge dim" title="merge gate (pick)">${x.prGate}</span>`],
  ];
}

export function prCell(x: GlassDispatchSummary) {
  if (x.prList && x.prList.length > 1) {
    return [
      x.prList.map((p, i) => [
        i ? ' → ' : '',
        p.position && p.size ? `${p.position}/${p.size} ` : '',
        html`<a href=${reviewLink(p.url)} target="_blank" rel="noopener" title=${p.title} onClick=${stop}>#${p.number}</a>`,
        p.badge && [' ', html`<span class=${'badge ' + prBadgeClass(p.badge)}>${p.badge.text}</span>`],
      ]),
      x.prGate && [' ', html`<span class="badge dim" title="merge gate (pick)">${x.prGate}</span>`],
    ];
  }
  const url = x.evidence && (x.evidence.prUrl || (x.evidence.pr && x.evidence.pr.url));
  if (!url) return '';
  const b = x.prBadge;
  const many = x.evidence && x.evidence.prUrls && x.evidence.prUrls.length > 1 ? x.evidence.prUrls : undefined;
  return [
    many
      ? many.map((u, i) => [
          i ? ' ' : '',
          html`<a href=${reviewLink(u)} target="_blank" rel="noopener" onClick=${stop}>#${u.split('/').pop()}</a>`,
        ])
      : html`<a href=${reviewLink(url)} target="_blank" rel="noopener" onClick=${stop}>PR</a>`,
    b && [' ', html`<span class=${'badge ' + prBadgeClass(b)} title=${'observed ' + b.observedAt}>${b.text}</span>`],
    x.prGate && [' ', html`<span class="badge dim" title="merge gate (pick)">${x.prGate}</span>`],
  ];
}

export const KIND_LABEL: Record<string, string> = {
  'pr:draft': 'draft',
  'pr:review': 'review',
  'pr:checks': 'checks',
  'pr:conflict': 'conflicts',
  'pr:ready': 'ready',
  'stack-ready': 'stack ready',
  review: 'review request',
  landed: 'landed',
  watch: 'watch',
};
export const KIND_TONE: Record<string, string> = {
  'pr:review': 'bad',
  'pr:checks': 'bad',
  'pr:conflict': 'pr-conflicts',
  'pr:ready': 'ok',
  'stack-ready': 'ok',
  'pr:draft': 'dim',
  watch: 'warn',
};
export const kindLabel = (k: string): string => KIND_LABEL[k] || '';

export function kindCell(x: Pick<TendAttention, 'kind' | 'verb'>) {
  if (x.kind === 'question') return html`<span class=${'v-' + x.verb}>${x.verb}</span>`;
  const tone = x.kind === 'landed' ? (x.verb === 'failed' ? 'bad' : 'ok') : KIND_TONE[x.kind] || 'dim';
  return [
    html`<span class=${'badge ' + tone}>${kindLabel(x.kind) || x.kind}</span>`,
    x.kind === 'landed' && [' ', html`<span class="dim">${x.verb}</span>`],
  ];
}

export const prLink = (p: Pick<GlassPr, 'url' | 'number'>) =>
  html`<a href=${reviewLink(p.url)} target="_blank" rel="noopener" onClick=${stop}>#${p.number}</a>`;

export const reviewLink = (url: string) => prReviewUrl(url, getState().snapshot?.reviewTools);

export const prName = (p: Pick<GlassPr, 'number' | 'title'>) =>
  html`<span class="prname" title=${p.title || undefined}><b>#${p.number}</b>${p.title && [' ', LinkedText(p.title)]}</span>`;

export const stackTitle = (s: GlassStack) => s.title && [html`<b class="stacktitle">${LinkedText(s.title)}</b>`, ' '];

export function stackNumbers(numbers: number[], titles: Map<number, string | undefined>, bold?: number) {
  return numbers.flatMap((n, i) => {
    const t = titles.get(n) || undefined;
    const num = n === bold ? html`<b title=${t}>#${n}</b>` : html`<span title=${t}>#${n}</span>`;
    return i ? [' → ', num] : [num];
  });
}

export function prChecks(p: Pick<GlassPr, 'checks'>): string {
  const c = p.checks;
  return (
    c.passed +
    '/' +
    c.total +
    ' passed' +
    (c.failed ? ' · ' + c.failed + ' failed' : '') +
    (c.pending ? ' · ' + c.pending + ' pending' : '')
  );
}

export function prReview(p: Pick<GlassPr, 'review' | 'reviewDecision'>): string {
  const r: Partial<NonNullable<GlassPr['review']>> = p.review || {};
  return (
    (p.reviewDecision || '') +
    (r.unresolvedThreads ? ' · ' + r.unresolvedThreads + ' unresolved' : '') +
    (r.changesRequested ? ' · changes requested' : '')
  );
}

export function prMerge(p: Pick<GlassPr, 'mergeStateStatus' | 'nextMergeable' | 'blockedBy' | 'mergeQueue'>) {
  if (p.mergeQueue?.entry) return 'In merge queue';
  return [
    p.mergeStateStatus,
    p.nextMergeable ? [' · ', html`<span class="ok">next mergeable</span>`] : p.blockedBy ? ' · blocked by #' + p.blockedBy : '',
  ];
}

export function watchCell(w: GlassPr['watch']) {
  const ws = watchState(w);
  return w ? [ws.text, ' · ', ws.at ? [Age(ws.at), ' ago'] : 'never checked'] : html`<span class="dim">${ws.text}</span>`;
}

export interface TrapRowView {
  stale: boolean;
  listen: Children;
  hb: Children;
}

export function trapRow(t: GlassTrap): TrapRowView {
  if (t.requested)
    return {
      stale: false,
      listen: [html`<span class="dot"></span>`, html`<span class="dim">requested</span>`],
      hb: html`<span class="dim">—</span>`,
    };
  if (t.starting)
    return {
      stale: false,
      listen: t.starting.failedAt
        ? [html`<span class="dot bad"></span>`, html`<span class="bad">start failed</span>`]
        : [html`<span class="dot warn"></span>`, 'starting'],
      hb: html`<span class="dim">—</span>`,
    };
  if (!t.live)
    return {
      stale: false,
      listen: [html`<span class="dot"></span>`, html`<span class="dim">signed off</span>`],
      hb: html`<span class="dim">—</span>`,
    };
  const stale = Date.now() - Date.parse(t.heartbeatAt!) > 1800000;
  const listening = t.listening ?? (!!t.firstParkedAt && !stale);
  return {
    stale,
    listen: listening ? [html`<span class="dot ok"></span>`, 'listening'] : [html`<span class="dot dim"></span>`, 'not listening'],
    hb: html`<span class=${stale ? 'bad' : 'ok'}>${stale && 'stale '}${Age(t.heartbeatAt)} ago</span>`,
  };
}

type TrapState =
  | { kind: 'limited'; reason: string; resetAt?: string }
  | { kind: 'requested'; helmOn: boolean }
  | { kind: 'starting'; deadline: string }
  | { kind: 'start failed'; reason: string }
  | { kind: 'signed off' }
  | { kind: 'idle'; listening: boolean }
  | { kind: 'parked'; current: GlassDispatchSummary }
  | { kind: 'working'; current: GlassDispatchSummary };

function trapState(t: GlassTrap): TrapState {
  if (t.usageLimit) return { kind: 'limited', reason: t.usageLimit.reason, resetAt: t.usageLimit.resetAt };
  if (t.requested) return { kind: 'requested', helmOn: !!getState().snapshot?.helmOn };
  if (t.starting)
    return t.starting.failedAt
      ? { kind: 'start failed', reason: t.starting.reason ?? 'no session signed on in time' }
      : { kind: 'starting', deadline: t.starting.deadline };
  if (!t.live) return { kind: 'signed off' };
  const current = t.claimed ? t.catches.find((c) => c.id === t.claimed && c.bucket === 'active') : undefined;
  if (!current)
    return { kind: 'idle', listening: t.listening ?? (!!t.firstParkedAt && Date.now() - Date.parse(t.heartbeatAt ?? '') <= 1800000) };
  if (current.waiting || current.verb === 'paused') return { kind: 'parked', current };
  return { kind: 'working', current };
}

export function trapDotTone(t: GlassTrap): 'ok' | 'warn' | 'bad' | 'dim' {
  const s = trapState(t);
  if (s.kind === 'limited') return 'bad';
  if (s.kind === 'working' || s.kind === 'starting') return 'warn';
  if (s.kind === 'idle' && s.listening) return 'ok';
  if (s.kind === 'start failed') return 'bad';
  return 'dim';
}

export function trapStatus(t: GlassTrap): { word: string; tone: 'ok' | 'warn' | 'bad' | 'dim' } {
  const s = trapState(t);
  return { word: s.kind === 'parked' ? 'waiting' : s.kind, tone: trapDotTone(t) };
}

export function trapWork(t: GlassTrap): Children {
  const s = trapState(t);
  if (s.kind === 'limited')
    return html`<span class="bad">Usage limit${s.resetAt ? ` · resets ${new Date(s.resetAt).toLocaleString()}` : ` · ${s.reason}`}</span>`;
  if (s.kind === 'requested') return s.helmOn ? 'waiting for the helm' : 'waiting for a helm';
  if (s.kind === 'starting') return 'waiting for its session to sign on';
  if (s.kind === 'start failed') return html`<span class="bad">${LinkedText(s.reason)}</span>`;
  if (s.kind === 'signed off') return t.heartbeatAt ? ['last seen ', Age(t.heartbeatAt), ' ago'] : null;
  if (s.kind === 'idle') return s.listening ? 'listening for work' : 'not listening';
  const place = heavyPlace({ trap: t.trapId, dispatch: s.current.id });
  if (place) return place;
  if (s.kind === 'parked') return NamedText(parkedText(s.current));
  const current = s.current;
  return [
    current.title ? LinkedText(current.title, 40) : workTitle(current),
    current.activity && [' · ', LinkedText(current.activity.summary), ' ', Age(current.activity.at), ' ago'],
  ];
}

export function trapWorkText(t: GlassTrap): string {
  const s = trapState(t);
  if (s.kind === 'limited') return `${s.reason}${s.resetAt ? ` · resets ${s.resetAt}` : ''}`;
  if (s.kind === 'requested') return s.helmOn ? 'waiting for the helm' : 'waiting for a helm';
  if (s.kind === 'starting') return `waiting for its session to sign on by ${s.deadline}`;
  if (s.kind === 'start failed') return s.reason;
  if (s.kind === 'signed off') return t.heartbeatAt ? `last seen ${ageText(t.heartbeatAt)} ago` : '';
  if (s.kind === 'idle') return s.listening ? 'listening for work' : 'not listening';
  const place = heavyPlace({ trap: t.trapId, dispatch: s.current.id });
  if (place) return place;
  if (s.kind === 'parked') return parkedText(s.current);
  return [workTitle(s.current), s.current.activity && `${s.current.activity.summary} ${ageText(s.current.activity.at)} ago`]
    .filter(Boolean)
    .join(' · ');
}

export function trapBoat(t: GlassTrap): string | undefined {
  return t.boat ?? getState().snapshot?.viewer?.machine;
}

export function trapOpen(t: GlassTrap, label: Children = '↗ Open'): Children {
  if (t.requested || t.starting) return null;
  if (!t.live) {
    if (!(desktopSession(t) && t.link) || !sessionLinkOpens()) return null;
    return html`<span class="winaction gopenbtn"><${Button} class="open" href=${t.link} title="Open this session in its app" aria-label="Open this session in its app" onClick=${stop}>${label}<//></span>`;
  }
  const [best] = trapRoutes(t);
  if (!best) return null;
  return html`<span class="winaction gopenbtn">${best.control(label)}${focusResult(t)}</span>`;
}

export function heavyPlace(match: { trap?: string; dispatch?: string }): string | undefined {
  const tickets = getState().snapshot?.heavy?.tickets ?? [];
  const t = tickets.find((x) => (match.dispatch && x.dispatch === match.dispatch) || (match.trap && x.trap === match.trap));
  if (!t) return undefined;
  if (t.state === 'over') return `${t.command} · over limit`;
  if (t.state === 'running') return `${t.command} · running, ${minutesSince(t.since)}m`;
  return `${t.command} · in line, ${ordinal(t.position ?? 1)}`;
}

const ordinal = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? 'th' : (['th', 'st', 'nd', 'rd'][n % 10] ?? 'th')}`;
const minutesSince = (iso?: string) => (iso ? Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 60_000)) : 0);

const parkedText = (c: GlassDispatchSummary) => (c.waiting ? `waiting on ${c.waiting.on}` : c.note || 'waiting');
const WORK_TITLE_MAX = 40;
const workTitle = (c: GlassDispatchSummary) => c.title.slice(0, WORK_TITLE_MAX) || '(no title)';

export function trapNow(t: GlassTrap): Children {
  const s = trapState(t);
  const dot = html`<span class=${'dot trapdot ' + trapDotTone(t)}></span>`;
  if (s.kind === 'limited') return [dot, html`<span class="bad">limited</span>`, ' · ', trapWork(t)];
  if (s.kind === 'requested') return [dot, html`<span class="dim">${requestedText(t, s.helmOn)}</span>`];
  if (s.kind === 'starting') return [dot, 'starting · waiting for its session to sign on'];
  if (s.kind === 'start failed') return [dot, html`<span class="bad">start failed</span>`, ' · ', LinkedText(s.reason)];
  if (s.kind === 'signed off') return [dot, html`<span class="dim">signed off</span>`];
  if (s.kind === 'idle') return [dot, 'idle · ', s.listening ? 'listening' : 'not listening'];
  const current = s.current;
  const place = heavyPlace({ trap: t.trapId, dispatch: current.id });
  if (place) return [dot, place];
  if (s.kind === 'parked') return [dot, 'parked · ', NamedText(parkedText(current))];
  const openDispatch = (event: MouseEvent) => {
    event.preventDefault();
    stop(event);
    showModal('dispatch', `${current.lane}:${current.id}`);
  };
  return [
    dot,
    'working · ',
    html`<a href="#dispatches" onClick=${openDispatch}>${current.id.slice(0, 8)}</a>`,
    ' · ',
    current.title ? LinkedText(current.title, 40) : workTitle(current),
    current.activity && [' · ', LinkedText(current.activity.summary), ' ', Age(current.activity.at), ' ago'],
  ];
}

const requestedText = (t: GlassTrap, helmOn: boolean): string =>
  `requested · ${t.repo ?? ''} · ${t.harness ?? ''} · ${helmOn ? 'waiting for the helm' : 'waiting for a helm'}`;

export function startCommands(t: GlassTrap): Children {
  const commands = t.starting?.commands;
  if (!commands?.length) return null;
  return html`<div class="startcmds" onClick=${stop}><div class="dim">start it: run one in a terminal</div>${commands.map((c) => cmdRow(c.command, c.harness))}</div>`;
}

export function NewTrap() {
  if (!can('trap-request')) return null;
  const d = getState().snapshot;
  const repos = d?.repoKeys ?? [];
  const [open, setOpen] = useState(false);
  const [repo, setRepo] = useState('');
  const [harness, setHarness] = useState('claude');
  const [result, setResult] = useState<string | null>(null);
  const chosen = repo || repos[0] || '';
  const submit = async (e: Event) => {
    e.preventDefault();
    const error = await requestTrap(chosen, harness);
    setResult(error ?? null);
    if (!error) setOpen(false);
    return error;
  };
  const trigger = html`<${Button} variant="icon" class="new-trap" label="New trap" onClick=${(e: Event) => (stop(e), setOpen(true), setResult(null))}>+<//>`;
  return html`<span class="newtrap">${trigger}${
    open &&
    html`<${Dialog} title="New trap" icon=${ITEM_ICON.newTrap} onClose=${() => setOpen(false)}>
      <form class="newtrap-form" onSubmit=${submit}>
        <label>repo <select name="repo" value=${chosen} onChange=${(e: Event) => setRepo((e.target as HTMLSelectElement).value)}>${repos.map((r) => html`<option value=${r}>${r}</option>`)}</select></label>
        <label>harness <select name="harness" value=${harness} onChange=${(e: Event) => setHarness((e.target as HTMLSelectElement).value)}><option value="claude">Claude</option><option value="codex">Codex</option></select></label>
        ${result && html`<div class="bad">${result}</div>`}
        <div class="dialog-actions"><${Button} type="button" onClick=${() => setOpen(false)}>Cancel<//><${Button} variant="primary" type="submit" disabled=${!chosen} action=${submit} showError=${false}>Request<//></div>
      </form>
    <//>`
  }</span>`;
}

export function trapNowText(t: GlassTrap): string {
  const s = trapState(t);
  if (s.kind === 'limited') return `limited · ${trapWorkText(t)}`;
  if (s.kind === 'requested') return requestedText(t, s.helmOn);
  if (s.kind === 'starting') return `starting · sign-on due by ${s.deadline}`;
  if (s.kind === 'start failed') return `start failed · ${s.reason}`;
  if (s.kind === 'signed off') return 'signed off';
  if (s.kind === 'idle') return `idle · ${s.listening ? 'listening' : 'not listening'}`;
  if (s.kind === 'parked' && s.current.waiting?.on === 'heavy')
    return heavyPlace({ trap: t.trapId, dispatch: s.current.id }) ?? 'waiting in the heavy line';
  if (s.kind === 'parked') return `parked · ${parkedText(s.current)}`;
  const current = s.current;
  return [
    `working · ${current.id.slice(0, 8)} · ${workTitle(current)}`,
    current.activity && `${current.activity.summary} ${ageText(current.activity.at)} ago`,
  ]
    .filter(Boolean)
    .join(' · ');
}

export function mailCell(t: GlassTrap) {
  const p = t.messages.filter((m) => m.state === 'pending').length;
  return t.messages.length ? ['✉ ' + t.messages.length, p > 0 && [' ', html`<span class="warn">(${p} pending)</span>`]] : null;
}
