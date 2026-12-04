import { reviewUnreadReason } from './review-attention.js';
export { goalLine } from '@lobstah/core/dist/goal-line.js';
import type {
  Attachment,
  PermissionsProposal,
  GlassBeats,
  GlassDecision,
  GlassHandoff,
  GlassRunCard,
  GlassDispatch,
  GlassDispatchSummary,
  GlassHelm,
  GlassOlderKind,
  GlassOlderPage,
  GlassPr,
  GlassReport,
  GlassReview,
  GlassSnapshot,
  GlassStack,
  GlassTrap,
  LandedCatch,
  Notice,
  PrBadge,
  RecentRun,
  TendAttention,
  TodoView,
  Watch,
} from '@lobstah/core';

export const LANDED_MAX = 5;
export const LANDED_WINDOW_MS = 24 * 60 * 60 * 1000;
export const INFLIGHT_MAX = 8;
export const DECK_TRAPS_MAX = 8;
export const REVIEWS_MAX = 5;
export const REPORTS_MAX = 8;
export const STALE_DAEMON_MS = 90 * 1000;
export const STALE_SEAT_MS = 30 * 60 * 1000;
const CATCH_BADGE_MAX = 999;
export const catchCount = (count: number): string => (count > CATCH_BADGE_MAX ? '999+' : String(count));

export function isActiveTrap(trap: Pick<GlassTrap, 'live'>): boolean {
  return trap.live;
}

export type TrapGrouping = 'repo' | 'harness' | 'status';

export type TrapAttentionReason = 'ghosted' | 'start failed' | 'needs decision' | 'blocked' | 'permission' | 'stalled' | 'not listening';

export function deckTrapAttention(trap: GlassTrapView, snapshot: Pick<GlassSnapshot, 'decisions' | 'attention'>): TrapAttentionReason | undefined {
  if (trap.starting?.failedAt) return 'start failed';
  const lifecycle = trap.notices.find((notice) => ['trap-signed-on', 'trap-stowed', 'trap-ghosted'].includes(notice.kind));
  if (!trap.live && (trap.rosterState === 'ghosted' || (!trap.rosterState && lifecycle?.kind === 'trap-ghosted'))) return 'ghosted';
  if (!trap.live) return undefined;
  const current = trap.catches.find((dispatch) => dispatch.id === trap.claimed && dispatch.bucket === 'active');
  if (!current) return undefined;
  if (current.verb === 'blocked') return 'blocked';
  if (current.verb === 'needs-decision' || current.waiting?.on === 'person') return 'needs decision';
  if (snapshot.decisions?.some((card) => card.permission && !card.readOnly && card.dispatch === current.id)) return 'permission';
  const progress = snapshot.attention.find((item) => item.kind === 'dispatch-progress' && item.id === current.id && item.lane === current.lane);
  if (progress?.verb === 'stalled') return 'stalled';
  if (progress?.verb === 'idle-while-working') return 'not listening';
  return undefined;
}

export function trapPageUrl(trapId: string): string {
  return `#trap/${encodeURIComponent(trapId)}`;
}

export function trapFromHash(hash: string): string | undefined {
  const match = /^#trap\/([A-Za-z0-9_-]{1,128})$/.exec(hash);
  return match?.[1];
}

export interface GlassPrefs {
  view: 'table' | 'cards';
  lane: string;
  repo: string;
  verb: string;
  q: string;
  lobs: boolean;
  chain: boolean;
  noticeKind: string;
  trapGroup?: TrapGrouping;
  reviewSections?: { waiting?: boolean; done?: boolean };
  prSections?: { closed?: boolean };
}

export type ModalType = 'dispatch' | 'trap' | 'helm' | 'pr' | 'review' | 'settings';
export interface ModalRef {
  type: ModalType;
  key: string;
}

export interface GlassUi {
  st: Partial<GlassPrefs>;
  modal: ModalRef | null;
  detail?: DispatchDetail | null;
}

export interface Seat<T> {
  x: T;
  stale: boolean;
}

export interface SettingsItem {
  attentionKinds: string[];
  attentionError?: string;
  helms: GlassHelm[];
}
export type ModalItem = GlassHelm | GlassDispatchSummary | GlassDispatch | GlassPr | GlassReview | GlassTrapView | SettingsItem;

export type GlassTrapView = Omit<GlassTrap, 'catches'> & { catches: GlassDispatchSummary[] };

export interface ResumeSession {
  harness?: string;
  sessionId?: string;
  link?: string;
  window?: { bundleId?: string; entrypoint?: string };
  desktopThread?: boolean;
}

export function desktopSession(session: ResumeSession): boolean {
  if (session.harness === 'codex')
    return (
      !!session.desktopThread || session.link?.startsWith('codex://threads/') === true || session.window?.bundleId === 'com.openai.codex'
    );
  if (session.harness === 'claude')
    return (
      session.window?.entrypoint === 'claude-desktop' ||
      (!session.window?.entrypoint && session.link?.startsWith('claude://claude.ai/') === true)
    );
  return false;
}

export function resumeCommand(session: ResumeSession): string | undefined {
  const { harness, sessionId } = session;
  if (desktopSession(session)) return undefined;
  if (!sessionId) return undefined;
  if (harness === 'codex') return 'codex resume ' + sessionId;
  if (harness === 'claude') return 'claude --resume ' + sessionId;
  return undefined;
}

export function missingCatch(id: string): GlassDispatchSummary {
  return { id, lane: 'work', bucket: 'done', repo: '', title: '', verb: 'unknown', sort: 0 };
}

const dispatchIndex = new WeakMap<GlassDispatchSummary[], Map<string, GlassDispatchSummary>>();

export function trapView(snapshot: Pick<GlassSnapshot, 'dispatches'>, trap: GlassTrap): GlassTrapView {
  const dispatches = snapshot.dispatches || [];
  let dispatchById = dispatchIndex.get(dispatches);
  if (!dispatchById) dispatchIndex.set(dispatches, (dispatchById = new Map(dispatches.map((dispatch) => [dispatch.id, dispatch]))));
  return { ...trap, catches: (trap.catches || []).map((id) => dispatchById!.get(id) ?? missingCatch(id)) };
}

export function prBadgeClass(b: Partial<PrBadge> | undefined | null): string {
  if (!b) return 'dim';
  const state = b.state || 'open';
  if (state === 'open' && b.merge) return 'pr-' + b.merge;
  return state === 'open' && b.tone && b.tone !== 'ok' ? b.tone : 'pr-' + state;
}

export const GLASS_TABS = [
  'deck',
  'helm',
  'dispatches',
  'traps',
  'boats',
  'prs',
  'reviews',
  'reports',
  'grants',
  'todos',
  'notices',
  'stats',
  'settings',
] as const;
export type GlassTab = (typeof GLASS_TABS)[number];
export type GlassRoute = GlassTab | 'decisions';

export function tabFromHash(hash: string | undefined | null): GlassTab {
  const tab = String(hash || '').replace(/^#/, '');
  if (tab.startsWith('thread/')) return 'helm';
  if (tab.startsWith('review-')) return 'reviews';
  if (tab.startsWith('pr/')) return 'prs';
  if (tab.startsWith('dispatch/')) return 'dispatches';
  if (tab.startsWith('trap-view/')) return 'traps';
  return (GLASS_TABS as readonly string[]).includes(tab) ? (tab as GlassTab) : 'deck';
}

export function threadFromHash(hash: string | undefined | null): string | null {
  return /^#thread\/([0-9a-f-]{36})$/.exec(hash ?? '')?.[1] ?? null;
}

export const prHash = (key: string): string => `#pr/${encodeURIComponent(key)}`;
export function prFromHash(hash: string | undefined | null): string | null {
  const match = /^#pr\/(.+)$/.exec(hash ?? '');
  if (!match) return null;
  try { return decodeURIComponent(match[1]!); } catch { return null; }
}

export function detailFromHash(hash: string | undefined | null): ModalRef | null {
  const match = /^#(pr|dispatch|trap-view)\/(.+)$/.exec(hash ?? '');
  if (!match) return null;
  try { return { type: (match[1] === 'trap-view' ? 'trap' : match[1]) as 'pr' | 'dispatch' | 'trap', key: decodeURIComponent(match[2]!) }; } catch { return null; }
}
export const detailHash = (modal: ModalRef): string => `#${modal.type === 'trap' ? 'trap-view' : modal.type}/${encodeURIComponent(modal.key)}`;

export const decisionHash = (key: string): string => `#decision/${encodeURIComponent(key)}`;

export function decisionFromHash(hash: string | undefined | null): string | null {
  const m = /^#?decision\/(.+)$/.exec(String(hash || ''));
  if (!m) return null;
  try {
    return decodeURIComponent(m[1]!);
  } catch {
    return null;
  }
}

export const dispatchFileUrl = (lane: string, id: string, name: string): string =>
  `/attachment/dispatch/${encodeURIComponent(lane)}/${encodeURIComponent(id)}/${encodeURIComponent(name)}`;
export const trapFileUrl = (trapId: string, name: string): string =>
  `/attachment/trap/${encodeURIComponent(trapId)}/${encodeURIComponent(name)}`;

export const isImageName = (name: string): boolean => /\.(png|jpe?g|gif|webp)$/i.test(name);

export const decisionFileUrl = (key: string, name: string): string =>
  `/decision/${encodeURIComponent(key)}/files/${encodeURIComponent(name)}`;

export type DecisionCard =
  | {
      kind: 'decision';
      thread?: string;
      readOnly?: boolean;
      withdrawal?: import('@lobstah/core').DecisionWithdrawal;
      appStart?: import('@lobstah/core').DesktopAppStart;
      key: string;
      title: string;
      detail: string;
      options: string[];
      optionNotes?: Record<string, string>;
      references?: import('@lobstah/core').DecisionReference[];
      permission?: boolean;
      permissionsProposal?: PermissionsProposal;
      run?: GlassRunCard;
      attachments: Attachment[];
      dispatch?: string;
      lane?: string;
      repo?: string;
      at: string;
      viewedAt?: string;
      handoff?: GlassHandoff;
    }
  | {
      kind: 'question';
      key: string;
      verb: string;
      note: string;
      dispatch: string;
      lane: string;
      repo?: string;
      at: string;
      viewedAt?: string;
    };

export function decisionCards(
  attention: readonly TendAttention[],
  decisions: readonly GlassDecision[],
  dispatches: readonly GlassDispatchSummary[] = [],
): DecisionCard[] {
  const byKey = new Map(decisions.map((d) => [d.key, d]));
  const repos = dispatchRepos(dispatches);
  const cards: DecisionCard[] = [];
  for (const a of attention) {
    if (a.kind === 'decision') {
      const d = byKey.get(a.key);
      if (!d || d.withdrawal) continue;
      cards.push(decisionCard(d, linkedRepo(d, repos) ?? a.repo, d.viewedAt ?? a.viewedAt));
    } else if (a.kind === 'question') {
      const repo = linkedRepo({ ...a, dispatch: a.id }, repos);
      cards.push({
        kind: 'question',
        key: a.key,
        verb: a.verb,
        note: a.note || a.verb,
        dispatch: a.id,
        lane: a.lane,
        ...(repo ? { repo } : {}),
        at: a.at ?? '',
        ...(a.viewedAt ? { viewedAt: a.viewedAt } : {}),
      });
    }
  }
  const answeredButStillWithTheHelm = (d: GlassDecision) => d.handoff && !cards.some((c) => c.key === d.key);
  for (const d of decisions) if (answeredButStillWithTheHelm(d)) cards.push(decisionCard(d, linkedRepo(d, repos), d.viewedAt));
  return cards.sort((a, b) => b.at.localeCompare(a.at) || a.key.localeCompare(b.key));
}

function decisionCard(d: GlassDecision, repo: string | undefined, viewedAt: string | undefined): DecisionCard {
  return {
    kind: 'decision',
    key: d.key,
    title: d.title,
    ...(d.thread ? { thread: d.thread } : {}),
    ...(d.readOnly || d.withdrawal ? { readOnly: true } : {}),
    ...(d.withdrawal ? { withdrawal: d.withdrawal } : {}),
    detail: d.detail,
    options: d.options,
    ...(d.permission ? { permission: true } : {}),
    ...(d.appStart ? { appStart: d.appStart } : {}),
    ...(d.permissionsProposal ? { permissionsProposal: d.permissionsProposal } : {}),
    ...(d.run ? { run: d.run } : {}),
    ...(d.optionNotes ? { optionNotes: d.optionNotes } : {}),
    ...(d.references?.length ? { references: d.references } : {}),
    attachments: d.attachments,
    ...(d.dispatch ? { dispatch: d.dispatch, lane: d.lane ?? 'work' } : {}),
    ...(repo ? { repo } : {}),
    at: d.askedAt,
    ...(viewedAt ? { viewedAt } : {}),
    ...(d.handoff ? { handoff: d.handoff } : {}),
  };
}

export const isOpenDecision = (c: DecisionCard): boolean => !(c.kind === 'decision' && (c.handoff || c.withdrawal));

export function answerSummary(a: { option?: string; text?: string; files?: number }): string {
  const line =
    (a.text ?? '')
      .split('\n')
      .map((l) => l.trim())
      .find(Boolean) ?? '';
  return [
    a.option,
    line && (line.length > 80 ? line.slice(0, 79) + '…' : line),
    a.files ? `${a.files} file${a.files === 1 ? '' : 's'}` : '',
  ]
    .filter(Boolean)
    .join(' · ');
}

export function dispatchReport(d: Pick<GlassSnapshot, 'reports'>, x: Pick<GlassDispatch, 'lane' | 'id'>): GlassReport | undefined {
  return (d.reports || []).find((r) => r.key === `report:${x.lane}:${x.id}`);
}

export function reportFrom(r: Pick<GlassReport, 'author' | 'trap' | 'dispatch'>): string {
  if (r.author === 'helm') return '';
  if (r.trap) return r.trap;
  if (r.author === 'headless') return r.dispatch ? r.dispatch.slice(0, 8) : '';
  return r.author;
}

export function reviewNeedsAttention(review: GlassReview): boolean {
  return reviewUnreadReason(review) !== undefined;
}

export const reviewOrder = (a: GlassReview, b: GlassReview): number =>
  Number(reviewNeedsAttention(b)) - Number(reviewNeedsAttention(a)) || b.requestedAt.localeCompare(a.requestedAt);

export const reportOrder = (a: GlassReport, b: GlassReport): number => b.filedAt.localeCompare(a.filedAt);

export const reportPageUrl = (key: string): string => `/report/${encodeURIComponent(key)}`;

export function reportFromHash(hash: string | undefined | null): string | null {
  const m = /^#?report\/(.+)$/.exec(String(hash || ''));
  if (!m) return null;
  try {
    return decodeURIComponent(m[1]!);
  } catch {
    return null;
  }
}

export function validShowHash(hash: unknown): hash is string {
  if (typeof hash !== 'string') return false;
  if (hash === '') return true;
  if (hash.length > 1024 || !hash.startsWith('#') || /[\s\x00-\x1f\x7f]/.test(hash)) return false;
  if (/^#review-.+/.test(hash)) {
    try {
      return /^review:[^\s]+\/[^\s]+#\d+$/.test(decodeURIComponent(hash.slice(8)));
    } catch {
      return false;
    }
  }
  return threadFromHash(hash) !== null || hash === '#decisions' || (GLASS_TABS as readonly string[]).includes(hash.slice(1)) || decisionFromHash(hash) !== null || reportFromHash(hash) !== null;
}

export function reportFromPath(pathname: string): string | null {
  const m = /^\/report\/([^/?#]+)\/?$/.exec(pathname);
  if (!m) return null;
  try {
    return decodeURIComponent(m[1]!);
  } catch {
    return null;
  }
}

export const GLASS_DIAGRAM_SCRIPT_PATH = '/glass/mermaid.js';
export const reportMarkdownUrl = (key: string): string => `/report/${encodeURIComponent(key)}/md`;
export const reportFileUrl = (key: string, name: string): string => `/report/${encodeURIComponent(key)}/files/${encodeURIComponent(name)}`;

export interface GlassOlder {
  dispatches: GlassDispatchSummary[];
  notices: Notice[];
  prs: GlassPr[];
  stacks: GlassStack[];
}
export const NO_OLDER: GlassOlder = { dispatches: [], notices: [], prs: [], stacks: [] };

export function addOlder(o: GlassOlder, page: GlassOlderPage): GlassOlder {
  if (page.kind === 'dispatches') {
    const seen = new Set(o.dispatches.map((x) => x.lane + ':' + x.id));
    return { ...o, dispatches: [...o.dispatches, ...page.items.filter((x) => !seen.has(x.lane + ':' + x.id))] };
  }
  if (page.kind === 'notices') {
    const seen = new Set(o.notices.map((n) => n.seq));
    return { ...o, notices: [...o.notices, ...page.items.filter((n) => !seen.has(n.seq))] };
  }
  const seen = new Set(o.prs.map((p) => p.key));
  const stacks = new Set(o.stacks.map((s) => s.id));
  return {
    ...o,
    prs: [...o.prs, ...page.items.filter((p) => !seen.has(p.key))],
    stacks: [...o.stacks, ...page.stacks.filter((s) => !stacks.has(s.id))],
  };
}

export function withOlder(d: GlassSnapshot, o: GlassOlder): GlassSnapshot {
  if (o === NO_OLDER || (!o.dispatches.length && !o.notices.length && !o.prs.length)) return d;
  const ids = new Set(d.dispatches.map((x) => x.lane + ':' + x.id));
  const seqs = new Set(d.notices.map((n) => n.seq));
  const keys = new Set(d.prs.map((p) => p.key));
  const stackIds = new Set(d.stacks.map((s) => s.id));
  return {
    ...d,
    dispatches: [...d.dispatches, ...o.dispatches.filter((x) => !ids.has(x.lane + ':' + x.id))],
    notices: [...d.notices, ...o.notices.filter((n) => !seqs.has(n.seq))],
    prs: [...d.prs, ...o.prs.filter((p) => !keys.has(p.key))],
    stacks: [...d.stacks, ...o.stacks.filter((s) => !stackIds.has(s.id))],
  };
}

export function olderLeft(d: GlassSnapshot, o: GlassOlder, kind: GlassOlderKind): number {
  return Math.max(0, (d.older?.[kind] ?? 0) - o[kind].length);
}

export function applyBeats(d: GlassSnapshot, b: GlassBeats): GlassSnapshot {
  return {
    ...d,
    now: b.now,
    daemon: d.daemon && b.daemon !== undefined ? { ...d.daemon, heartbeat: b.daemon } : d.daemon,
    helms: d.helms.map((h) => (b.helms[h.grounds] !== undefined ? { ...h, heartbeatAt: b.helms[h.grounds]! } : h)),
    traps: d.traps.map((t) => (b.traps[t.trapId] ? { ...t, ...b.traps[t.trapId] } : t)),
  };
}

export function isStale(iso: string | undefined, ms: number, now: number): boolean {
  return !!iso && now - Date.parse(iso) > ms;
}

type Filterable = Pick<GlassDispatchSummary, 'id' | 'lane' | 'repo' | 'verb' | 'note' | 'title' | 'for'>;
const matchesRepo = (repo: string | undefined, st: Partial<GlassPrefs>, global = false): boolean =>
  !st.repo || repo === st.repo || (global && !repo);

const dispatchRepos = (dispatches: readonly GlassDispatchSummary[]) => new Map(dispatches.map((x) => [`${x.lane}:${x.id}`, x.repo]));
const linkedRepo = (x: { repo?: string; dispatch?: string; lane?: string }, repos: Map<string, string | undefined>): string | undefined =>
  x.repo || (x.dispatch ? repos.get(`${x.lane ?? 'work'}:${x.dispatch}`) : undefined);

export function filteredDecisionCards(d: GlassSnapshot, st: Partial<GlassPrefs>): DecisionCard[] {
  const query = String(st.q || '').toLowerCase();
  return decisionCards(d.attention || [], d.decisions || [], d.dispatches).filter(
    (c) =>
      matchesRepo(c.repo, st) &&
      (!query ||
        [c.kind, c.repo, c.dispatch, c.kind === 'decision' ? `${c.title} ${c.detail}` : c.note].join(' ').toLowerCase().includes(query)),
  );
}

export function matches(x: Filterable, st: Partial<GlassPrefs>): boolean {
  if (st.lane && x.lane !== st.lane) return false;
  if (!matchesRepo(x.repo, st)) return false;
  if (st.verb && x.verb !== st.verb) return false;
  if (st.q) {
    const q = st.q.toLowerCase();
    if (!(x.id + ' ' + (x.note || '') + ' ' + (x.title || '') + ' ' + (x.repo || '') + ' ' + (x.for || '')).toLowerCase().includes(q))
      return false;
  }
  return true;
}

export interface DispatchDetail {
  key: string;
  data?: GlassDispatch;
  error?: string;
}

export function modalItem(d: GlassSnapshot, modal: ModalRef | null, detail?: DispatchDetail | null): ModalItem | null {
  if (!modal) return null;
  if (modal.type === 'helm') return d.helms.find((v) => v.grounds === modal.key) || null;
  if (modal.type === 'dispatch') {
    const summary = d.dispatches.find((v) => v.lane + ':' + v.id === modal.key);
    const detailWithBriefLogAndWholeNote = detail && detail.key === modal.key ? detail.data : undefined;
    if (summary && detailWithBriefLogAndWholeNote) return { ...summary, ...detailWithBriefLogAndWholeNote };
    return summary ?? detailWithBriefLogAndWholeNote ?? null;
  }
  if (modal.type === 'pr') return (d.prs || []).find((v) => v.key === modal.key) || (d.reviews || []).find(v => v.key.replace('review:', 'pr:') === modal.key) || null;
  if (modal.type === 'review') return (d.reviews || []).find((v) => v.key === modal.key) || null;
  if (modal.type === 'settings') return { attentionKinds: d.attentionKinds || [], attentionError: d.attentionError, helms: d.helms };
  const t = d.traps.find((v) => v.trapId === modal.key);
  return t ? trapView(d, t) : null;
}

export type DeckAttention = Omit<TendAttention, 'ageSecs'>;

export interface DeckInputs {
  view: GlassPrefs['view'] | undefined;
  decisions: DecisionCard[];
  recentRuns: RecentRun[];
  prAttention: DeckAttention[];
  landed: LandedCatch[];
  reports: GlassReport[];
  reviews: GlassReview[];
  inflight: GlassDispatchSummary[];
  traps: Seat<GlassTrapView>[];
  activeTraps: GlassTrapView[];
  repoTraps?: GlassSnapshot['repoTraps'];
  stacks: GlassStack[];
  prs: GlassPr[];
  todos: TodoView[];
  todoNote: string | undefined;
  error: string | undefined;
}

export interface PrsInputs {
  view: GlassPrefs['view'] | undefined;
  stacks: GlassStack[];
  prs: GlassPr[];
  watches: Watch[];
  prAttention: DeckAttention[];
  expanded?: GlassPrefs['prSections'];
}

export function shownPrAttention(
  attention: readonly DeckAttention[],
  prs: readonly GlassPr[],
  stacks: readonly GlassStack[],
): DeckAttention[] {
  const keys = new Set(prs.map((p) => p.key));
  const stackIds = new Set(prs.map((p) => p.stackId));
  for (const s of stacks) if (stackIds.has(s.id)) keys.add('stack:' + s.id);
  return attention.filter((a) => keys.has(a.key) && (a.kind.startsWith('pr:') || a.kind === 'stack-ready'));
}

export interface SectionInputs {
  chips: {
    daemon: GlassSnapshot['daemon'];
    daemonStale: boolean;
    helms: Seat<GlassHelm>[];
    stats: GlassSnapshot['stats'];
    backends?: GlassSnapshot['backends'];
  };
  deck: DeckInputs;
  dispatches: { view: GlassPrefs['view'] | undefined; chain: boolean | undefined; list: GlassDispatchSummary[] };
  traps: { view: GlassPrefs['view'] | undefined; list: Seat<GlassTrapView>[]; configured?: GlassSnapshot['configuredTraps']; groupBy?: TrapGrouping };
  prs: PrsInputs;
  reports: { view: GlassPrefs['view'] | undefined; list: GlassReport[] };
  reviews: { view: GlassPrefs['view'] | undefined; list: GlassReview[]; expanded?: GlassPrefs['reviewSections'] };
  notices: { list: Notice[] };
  foot: { version: string; repoUrl: string };
  modal: {
    modal: ModalRef | null;
    item: Seat<ModalItem> | null;
    prefs: { view: GlassPrefs['view'] | undefined; lobs: boolean | undefined } | undefined;
  };
}

export function sectionInputs(d: GlassSnapshot, ui: GlassUi, now: number): SectionInputs {
  const st = ui.st;
  const query = String(st.q || '').toLowerCase();
  const hasQuery = (...parts: unknown[]) => !query || parts.join(' ').toLowerCase().includes(query);
  const seat = <T>(x: T): Seat<T> => ({ x, stale: isStale((x as { heartbeatAt?: string }).heartbeatAt, STALE_SEAT_MS, now) });
  const item = modalItem(d, ui.modal, ui.detail);
  const recent = (iso: string | undefined, ms: number) => !!iso && now - Date.parse(iso) <= ms;
  const signedOffAt = (t: GlassTrap) =>
    Math.max(
      0,
      ...(t.notices || []).filter((n) => n.kind === 'trap-stowed' || n.kind === 'trap-ghosted').map((n) => Date.parse(n.at) || 0),
    );
  const seated = (t: GlassTrap) => t.live || !!t.starting || !!t.requested;
  const orderedTraps = [...(d.traps || [])].sort(
    (a, b) =>
      Number(seated(b)) - Number(seated(a)) ||
      Number(b.live) - Number(a.live) ||
      (a.live ? (Date.parse(a.signedOnAt || '') || 0) - (Date.parse(b.signedOnAt || '') || 0) : signedOffAt(b) - signedOffAt(a)) ||
      (a.name ?? a.trapId).localeCompare(b.name ?? b.trapId),
  );
  const repos = dispatchRepos(d.dispatches);
  const inRepo = (x: { repo?: string; dispatch?: string; lane?: string }) => matchesRepo(linkedRepo(x, repos), st);
  const traps = orderedTraps.filter((t) => inRepo(t) && hasQuery(t.name, t.trapId, t.repo, t.worktree, t.harness));
  const reports = (d.reports || [])
    .filter((r) => inRepo(r) && hasQuery(r.title, r.author, r.dispatch, linkedRepo(r, repos)))
    .sort(reportOrder);
  const reviews = (d.reviews || [])
    .filter((r) => matchesRepo(r.repoKey, st, true) && hasQuery(r.repo, r.number, r.title, r.author, r.requestedBy, r.state))
    .sort(reviewOrder);
  const stacks = (d.stacks || []).filter(inRepo);
  const prs = (d.prs || []).filter(inRepo);
  const deckTraps = traps.map((trap) => trapView(d, trap)).filter((trap) => deckTrapAttention(trap, d) !== undefined);
  const noAge = ({ ageSecs, ...a }: TendAttention): DeckAttention => a;
  return {
    chips: {
      daemon: d.daemon,
      daemonStale: !!d.daemon && isStale(d.daemon.heartbeat, STALE_DAEMON_MS, now),
      helms: d.helms.map(seat),
      stats: d.stats,
      backends: d.backends,
    },
    deck: {
      view: st.view,
      decisions: filteredDecisionCards(d, st),
      recentRuns: (d.recentRuns || []).filter((r) => hasQuery(r.repo, r.title, r.dispatch)),
      prAttention: shownPrAttention((d.attention || []).map(noAge), prs, stacks),
      landed: (d.landed || [])
        .filter((a) => inRepo({ ...a, dispatch: a.id }) && recent(a.at, LANDED_WINDOW_MS) && hasQuery(a.repo, a.note, a.id))
        .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
        .slice(0, LANDED_MAX),
      reports,
      reviews: [],
      inflight: d.dispatches.filter((x) => x.bucket !== 'done' && matches(x, { ...st, lane: '', verb: '' })),
      traps: deckTraps.map(seat),
      activeTraps: traps.filter(isActiveTrap).map((trap) => trapView(d, trap)),
      repoTraps: d.repoTraps?.filter((row) => matchesRepo(row.repo, st)),
      stacks: stacks.filter((s) => s.open && hasQuery(s.repo, s.numbers.join(' '))),
      prs: prs.filter((p) => p.state === 'OPEN'),
      todos: (d.todos || []).filter((t) => hasQuery(t.grounds, t.id, t.text)),
      todoNote: d.todoNote,
      error: d.attentionError,
    },
    dispatches: { view: st.view, chain: st.chain, list: d.dispatches.filter((x) => matches(x, st)) },
    traps: {
      configured: d.configuredTraps,
      groupBy: st.trapGroup,
      view: st.view,
      list: traps.map((t) => seat(trapView(d, t))),
    },
    prs: {
      expanded: st.prSections,
      view: st.view,
      stacks,
      prs: prs.filter((p) => hasQuery(p.number, p.title, p.url, p.state, p.baseRefName, p.headRefName)),
      prAttention: shownPrAttention(
        (d.attention || []).map(noAge),
        prs.filter((p) => hasQuery(p.number, p.title, p.url, p.state, p.baseRefName, p.headRefName)),
        stacks,
      ),
      watches: (d.watches || []).filter((w) => !String(w.key).startsWith('pr:')),
    },
    reports: {
      view: st.view,
      list: reports,
    },
    reviews: {
      expanded: st.reviewSections,
      view: st.view,
      list: reviews,
    },
    notices: {
      list: (d.notices || []).filter(
        (n) => matchesRepo(n.repo, st, true) && (!st.noticeKind || n.kind === st.noticeKind) && hasQuery(n.kind, n.text, n.repo),
      ),
    },
    foot: { version: d.version, repoUrl: d.repoUrl },
    modal: {
      modal: ui.modal,
      item: item && seat(item),
      prefs: ui.modal && ui.modal.type === 'settings' ? { view: st.view, lobs: st.lobs } : undefined,
    },
  };
}

export interface PrModalView {
  pr: GlassPr;
  stack: {
    title?: string;
    numbers: number[];
    titles: string[];
    position: number;
    size: number;
    floor: string;
    nextNumber?: number;
    nextMergeable: boolean;
    blockedBy?: number;
  } | null;
  chain: Array<{ id: string; verb?: string; modalKey?: string; culled?: boolean }>;
  watch: { key: string; owner: string; lastCheckedAt: string | null; lastError: string | null; cursor: string } | null;
}

export function prModalView(d: Pick<GlassSnapshot, 'prs' | 'stacks' | 'dispatches'>, key: string): PrModalView | null {
  const p = (d.prs || []).find((x) => x.key === key);
  if (!p) return null;
  const s = (d.stacks || []).find((x) => x.id === p.stackId);
  const byId = new Map((d.dispatches || []).map((x) => [x.id, x]));
  const chain = (p.dispatchIds || []).map((id) => {
    const x = byId.get(id);
    return x ? { id, verb: x.verb, modalKey: x.lane + ':' + x.id } : { id, culled: true };
  });
  const w = p.watch;
  return {
    pr: p,
    stack: s
      ? {
          ...(s.title ? { title: s.title } : {}),
          numbers: s.numbers,
          titles: s.numbers.map((n) => (d.prs || []).find((x) => x.stackId === s.id && x.number === n)?.title || ''),
          position: p.position + 1,
          size: s.numbers.length,
          floor: s.floor,
          nextNumber: s.nextNumber,
          nextMergeable: !!p.nextMergeable,
          blockedBy: p.blockedBy,
        }
      : null,
    chain,
    watch: w
      ? { key: w.key, owner: w.owner || '', lastCheckedAt: w.lastCheckedAt || null, lastError: w.lastError || null, cursor: w.cursor }
      : null,
  };
}

export function watchState(w: { lastCheckedAt?: string; lastError?: string } | undefined | null): { text: string; at: string | null } {
  if (!w) return { text: 'no watch', at: null };
  return { text: w.lastError ? 'failing' : 'watching', at: w.lastCheckedAt || null };
}

export function openDecisionOrder(cards: readonly DecisionCard[], sent: (key: string) => boolean): DecisionCard[] {
  return cards.filter((c) => isOpenDecision(c) && !sent(c.key)).sort((a, b) => a.at.localeCompare(b.at) || a.key.localeCompare(b.key));
}

export function decisionNeighbours(
  order: readonly DecisionCard[],
  card: Pick<DecisionCard, 'key' | 'at'>,
): { listed: boolean; index: number; prev?: DecisionCard; next?: DecisionCard } {
  const i = order.findIndex((c) => c.key === card.key);
  if (i >= 0) return { listed: true, index: i, prev: order[i - 1], next: order[i + 1] };
  const after = order.findIndex((c) => (c.at.localeCompare(card.at) || c.key.localeCompare(card.key)) > 0);
  const at = after < 0 ? order.length : after;
  return { listed: false, index: at, prev: order[at - 1], next: order[at] };
}

export function unreadDecisions(
  cards: readonly DecisionCard[],
  sent: (key: string) => boolean,
  viewedHere: (key: string) => boolean,
): DecisionCard[] {
  return openDecisionOrder(cards, sent).filter((c) => !c.viewedAt && !viewedHere(c.key));
}
