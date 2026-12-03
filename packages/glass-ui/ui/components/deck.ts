import type { GlassSnapshot, LandedCatch, WorkerMetadata } from '@lobstah/core';
import { INFLIGHT_MAX, LANDED_MAX, REPORTS_MAX, goalLine, reportPageUrl } from '../../src/glass-diff.js';
import type { DeckInputs, GlassPrefs } from '../../src/glass-diff.js';
import { html } from '../html.js';
import type { Children } from '../html.js';
import {
  Age,
  lastPassText,
  Harness,
  NamedText,
  WorkerAddress,
  namedText,
  ageText,
  badgeLong,
  badgeTitle,
  opener,
  dispatchContext,
  verbState,
  VerbChip,
  verbTone,
} from './common.js';
import { TrapOverview } from './trap-overview.js';
import { dispatchCard } from './dispatches.js';
import { Card } from './card.js';
import { getState } from '../store.js';
import { openReport, reportCard, reportMeta, ReportChevron } from './reports.js';
import { DeckDecisions } from './decisions.js';
import { LinkedText } from './links.js';
import { SectionHead } from './section-head.js';
import { Todos } from './todos.js';
import type { DecisionDraft } from '../store.js';
import { visibleTabs } from '../backend.js';
import type { GlassTab } from '../../src/glass-diff.js';

interface DeckItem {
  key: string;
  title: Children;
  trap?: { address: string; scope: string };
  badge?: { text: string; tone?: string; worker?: Partial<WorkerMetadata> };
  worker?: WorkerMetadata;
  meta?: Children;
  metaText?: string;
  action?: Children;
  href?: string;
  here?: (e: Event) => void;
  extra?: Children;
  card?: Children;
  row?: Children;
  open?: () => void;
  acked?: boolean;
}

type View = GlassPrefs['view'] | undefined;

function dispatchRow(p: {
  key: string;
  title: Children;
  titleAttr: string;
  verb: string;
  context: Children;
  at?: string;
  waitingOn?: string;
  open: () => void;
}) {
  return html`<div key=${p.key} class="deckrow click" onClick=${p.open}>
    <div class="gline"><b class="gtitle" title=${p.titleAttr}>${p.title}</b><span class="gfill"></span>${VerbChip(p.verb, p.at, p.waitingOn)}</div>
    <div class="gline dim"><span class="gtext">${p.context}</span>${p.at && html`<span class="gright">${Age(p.at)} ago</span>`}</div>
  </div>`;
}

const landedTitle = (x: LandedCatch): string =>
  getState().snapshot?.dispatches.find((d) => d.id === x.id)?.title || (x.note ?? '').split('\n')[0]!.trim() || x.id.slice(0, 8);

function deckItem(it: DeckItem, view: View) {
  const badge =
    it.badge &&
    (it.badge.worker
      ? html`<${Harness} worker=${it.badge.worker} label=${it.badge.text} cls=${'badge ' + (it.badge.tone || 'dim')} compact />`
      : html`<span class=${'badge ' + (it.badge.tone || 'dim') + badgeLong(it.badge.text)} title=${badgeTitle(it.badge.text)}>${it.badge.text}</span>`);
  const worker = it.worker && html`<${Harness} worker=${it.worker} />`;
  if (view === 'cards' && it.card) return it.card;
  if (it.href) {
    const cls = (view === 'cards' ? 'card' : 'deckline click') + (it.acked ? ' acked' : '');
    return view === 'cards'
      ? html`<a key=${it.key} class=${cls} href=${it.href} target="_blank" rel="noopener" onClick=${it.here}><div class="top"><b>${it.title}</b>${badge}</div>${it.meta && html`<div class="meta" title=${it.metaText}>${it.meta}</div>`}</a>`
      : html`<a key=${it.key} class=${cls} href=${it.href} target="_blank" rel="noopener" onClick=${it.here}><b>${it.title}</b>${it.meta && html`<span class="dim"> · ${it.meta}</span>`}<${ReportChevron} /></a>`;
  }
  if (view !== 'cards' && it.row) return it.row;
  if (view === 'cards')
    return html`<div key=${it.key} class=${'card' + (it.acked ? ' acked' : '')} onClick=${it.open} style=${it.open ? undefined : 'cursor:default'}><div class="top"><b title=${it.trap?.address}>${it.title}</b>${worker}${badge}</div>${it.meta && html`<div class="meta" title=${it.metaText}>${it.meta}</div>`}${it.extra}${(it.action || it.trap?.scope) && html`<div class="foot">${it.trap?.scope && html`<span class="trap-scope" title=${it.trap.scope}>${it.trap.scope}</span>`}<span class="footact">${it.action}</span></div>`}</div>`;
  if (it.trap)
    return html`<div key=${it.key} class="deckline trap-deckline click" onClick=${it.open}><div class="trap-heading"><b title=${it.trap.address}>${it.title}</b>${badge}${it.meta && html`<span class="dim">${it.meta}</span>`}</div><div class="trap-secondary">${it.trap.scope && html`<span class="trap-scope" title=${it.trap.scope}>${it.trap.scope}</span>`}<span class="footact">${it.action}</span></div>${it.extra}</div>`;
  return html`<div key=${it.key} class=${'deckline' + (it.open ? ' click' : '') + (it.acked ? ' acked' : '')} onClick=${it.open}>${badge && [badge, ' ']}<b>${it.title}</b>${worker && [' ', worker]}${it.meta && [' ', html`<span class="dim">· ${it.meta}</span>`]}${it.action && [' ', html`<span class="dim">· </span>`, it.action]}${it.extra}</div>`;
}

const more = (n: number, tab: string) => n > 0 && html`<a class="deckmore" href=${'#' + tab}>+${n} more →</a>`;

const EMPTY: Record<string, string> = { 'In flight': 'nothing in flight', Reports: 'no reports yet' };

function deckBlock(title: string, items: DeckItem[], tab: GlassTab, max: number, view: View, headAction?: Children) {
  if (!visibleTabs().includes(tab)) return null;
  const shown = items.slice(0, max);
  const lines = shown.map((i) => deckItem(i, view));
  const body = shown.length
    ? view === 'cards'
      ? html`<div class="cards">${lines}</div>`
      : lines
    : html`<div class="empty">${EMPTY[title] ?? 'none'}</div>`;
  const headTitle = title === 'Landed · 24h' ? title : title[0]!.toUpperCase() + title.slice(1);
  return html`<section><${SectionHead} title=${headTitle} count=${items.length} href=${'#' + tab} action=${headAction} />${body}${more(items.length - shown.length, tab)}</section>`;
}

function trapBlock(traps: DeckInputs['activeTraps']): Children {
  if (!visibleTabs().includes('traps')) return null;
  return html`<section class="deck-traps"><${SectionHead} title="Traps" count=${traps.length} href="#traps" /><${TrapOverview} traps=${traps} /></section>`;
}

export function Deck({
  inp,
  goals = [],
  passes = [],
  drafts,
  focus,
  viewedHere,
  unread,
}: {
  inp: DeckInputs;
  goals?: GlassSnapshot['goals'];
  passes?: GlassSnapshot['helmPasses'];
  drafts: Record<string, DecisionDraft>;
  focus: string | null;
  viewedHere: Record<string, true>;
  unread: number;
}) {
  const shownGoals = goals.filter((g) => g.lines.length);
  const view = inp.view;
  const flight = inp.inflight.map((x): DeckItem => ({
    card: dispatchCard(x),
    row: dispatchRow({
      key: x.lane + ':' + x.id,
      title: x.title || x.id.slice(0, 8),
      titleAttr: `${x.id.slice(0, 8)} · ${x.title}`,
      verb: x.verb,
      context: dispatchContext(x.repo, x.for || x.claimedBy),
      at: x.verbAt,
      waitingOn: x.waiting?.on,
      open: opener('dispatch', x.lane + ':' + x.id),
    }),
    key: x.lane + ':' + x.id,
    title: [x.id.slice(0, 8), ' ', x.repo || ''],
    worker: x.worker,
    badge: { text: x.verb, tone: verbTone(x.verb) },
    meta: [
      NamedText(x.note || '', 90),
      x.verbAt && [' · ', Age(x.verbAt), ' ago'],
      (x.for || x.claimedBy) && [' · ', WorkerAddress((x.for || x.claimedBy)!)],
    ],
    metaText: [namedText(x.note || ''), x.verbAt && `${ageText(x.verbAt)} ago`, namedText(x.for || x.claimedBy || '')]
      .filter(Boolean)
      .join(' · '),
    open: opener('dispatch', x.lane + ':' + x.id),
  }));
  const landed = inp.landed.map((x): DeckItem => {
    const title = landedTitle(x);
    const trap = getState().snapshot?.dispatches.find((d) => d.id === x.id);
    const context = [
      dispatchContext(x.repo, trap?.for || trap?.claimedBy),
      x.unreported && [' ', html`<span class="badge warn unreported">unreported</span>`],
    ];
    const open = opener('dispatch', x.lane + ':' + x.id);
    return {
      card: html`<${Card}
      key=${x.key}
      title=${title}
      titleAttr=${`${x.id.slice(0, 8)} · ${title}`}
      state=${verbState(x.verb, x.at)}
      context=${[context, ' · ', Age(x.at), ' ago']}
      onClick=${open}
    />`,
      row: dispatchRow({ key: x.key, title, titleAttr: `${x.id.slice(0, 8)} · ${title}`, verb: x.verb, context, at: x.at, open }),
      key: x.key,
      title: [x.id.slice(0, 8), ' ', x.repo || '', x.unreported && [' ', html`<span class="badge warn unreported">unreported</span>`]],
      badge: { text: x.verb, tone: verbTone(x.verb) },
      meta: [NamedText(x.note || '', 90), ' · ', Age(x.at), ' ago'],
      metaText: `${namedText(x.note || '')} · ${ageText(x.at)} ago`,
      open,
    };
  });
  const reports = inp.reports.map((r): DeckItem => {
    const meta = reportMeta(r);
    return {
      card: reportCard(r),
      key: r.key,
      title: r.title,
      meta: meta.nodes,
      metaText: meta.text,
      href: reportPageUrl(r.key),
      here: openReport(r),
      acked: !!r.acked,
    };
  });
  return [
    shownGoals.length > 0 &&
      html`<div id="daily-goals" aria-label="Today's goals">${shownGoals.map(
        (g) =>
          html`<section key=${g.grounds} class="goals-callout"><h2>Today's goals · ${g.grounds} · ${g.date}</h2><div class="dim">${lastPassText(passes.find((pass) => pass.grounds === g.grounds)?.lastPassAt)}</div><ol>${g.lines.map(
            (line, i) => {
              const goal = goalLine(line);
              return html`<li class=${goal.done ? 'done' : undefined}><label class="goal-check"><input type="checkbox" checked=${goal.done} disabled aria-label=${`Goal ${i + 1}: ${goal.text}`} title=${`Read-only; use lobstah goals ${goal.done ? 'undo' : 'done'} ${i + 1} --grounds ${g.grounds}`} /><span>${goal.done ? html`<s>${LinkedText(goal.text)}</s>` : LinkedText(goal.text)}</span></label></li>`;
            },
          )}</ol></section>`,
      )}</div>`,
    html`<div class="deckgrid"><${DeckDecisions} cards=${inp.decisions} drafts=${drafts} focus=${focus} viewedHere=${viewedHere} unread=${unread} recentRuns=${inp.recentRuns} />${deckBlock('In flight', flight, 'dispatches', INFLIGHT_MAX, view)}${deckBlock('Landed · 24h', landed, 'dispatches', LANDED_MAX, view)}${deckBlock('Reports', reports, 'reports', REPORTS_MAX, view)}<${Todos} passes=${passes} todos=${inp.todos} note=${inp.todoNote} preview />${trapBlock(inp.activeTraps)}</div>`,
  ];
}
