import { GLASS_CARD_FAMILIES } from '../../../packages/core/src/backend-model.js';
import type {
  BoatCardChanges, CardAnswerReceipt, DispatchView, GlassCard, GlassCardAction, GlassCardFamily, GlassCardInput, GlassCardItem, GlassCardLink, GlassCardRef, GlassCardRelay, GlassCardSource, GlassCardTerminal,
  GlassReviewEvent, WharfAck, WharfDocument, WharfHumanRequest,
} from '../../../packages/core/src/backend-model.js';
import { LEASE_MS, identifier, object, requireThat, text } from './protocol.js';
import type { Actor, Command } from './account.js';
import type { CardChanges } from './card-changes.js';

export const cardSchema = `
  CREATE TABLE IF NOT EXISTS cards (seq INTEGER PRIMARY KEY AUTOINCREMENT, source TEXT NOT NULL, family TEXT NOT NULL, key TEXT NOT NULL, data TEXT NOT NULL, UNIQUE(source,family,key));
  CREATE TABLE IF NOT EXISTS card_answers (id TEXT PRIMARY KEY, card INTEGER NOT NULL, source TEXT NOT NULL, data TEXT NOT NULL, state TEXT, at TEXT);
  CREATE TABLE IF NOT EXISTS card_sources (source TEXT PRIMARY KEY, at INTEGER NOT NULL, hash TEXT);
  CREATE INDEX IF NOT EXISTS card_end ON cards(json_extract(data,'$.terminal.at'));
  CREATE INDEX IF NOT EXISTS card_source_end ON cards(source, json_extract(data,'$.terminal.at'));
  CREATE INDEX IF NOT EXISTS card_open ON cards(json_extract(data,'$.observedAt')) WHERE json_extract(data,'$.terminal.at') IS NULL;
`;
export const cardTables = ['cards', 'card_answers', 'card_sources'];
export const ANSWER_RECEIPT_MS = 15 * 60_000;
export function answerLabel(action: GlassCardAction, words?: string): string {
  switch (action.kind) {
    case 'answer': return action.option;
    case 'answer-text': return words ? `"${words.length > 80 ? `${words.slice(0, 79)}…` : words}"` : 'an answer';
    case 'allow-once': return 'Allow once';
    case 'allow-always': return 'Allow always';
    case 'deny': return 'No';
    case 'seen': return 'seen';
    case 'review-mute': return 'Mute this PR';
    case 'review-unmute': return 'Unmute';
    case 'review-submit': return 'Submit review';
    case 'review-approve': return 'Approve';
    default: return action.kind;
  }
}
export const ENDED_CARD_MS = 7 * 86400_000;
export const MIRRORED_CARD_MS = 7 * 86400_000;
export const LAPSED_CLOSE_MS = 60 * 60_000;
const RESTATED_STEP_MS = 60 * 60_000;
export const BOAT_CARDS_MAX = 100;
const LISTED_CARDS_MAX = 200;
const ONLINE_WITHIN_CLAIM_LEASE_MS = LEASE_MS;

type Worker = { id: string; boatName: string; repoRemote: string; lastCheckIn: string; current: string | null; harness?: string };
type Boat = { id: string; name: string; revoked: number; permissions: string[]; lastCheckIn: string | null; repos: string[] };
export interface CardRecords {
  dispatches(): DispatchView[];
  documents(): WharfDocument[];
  requests(now: number): WharfHumanRequest[];
  workers(): Worker[];
  boats(): Boat[];
  changes(now: number): CardChanges;
  dispatch(id: string, window: number): DispatchView | undefined;
  dispatchGrounds(id: string, window: number): string | undefined;
  waitingOnAnswer(): string[];
}
const DOCUMENT_FAMILIES: GlassCardFamily[] = ['decision', 'report', 'review'];
const REQUEST_FAMILIES: GlassCardFamily[] = ['request'];
const FLEET_FAMILIES: GlassCardFamily[] = ['trap', 'boat'];
export type ProjectedCard = GlassCardInput & { item?: GlassCardItem };

const firstLine = (s: string, max = 150) => {
  const line = s.split('\n')[0]!.trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};
const prLinks = (urls: string[] | undefined): GlassCardLink[] =>
  (urls ?? []).slice(0, 4).map((url) => ({ label: `PR #${url.split('/').at(-1)}`, url }));
const seenAction = (seen: WharfAck | undefined): GlassCardAction[] => (seen ? [] : [{ kind: 'seen' }]);

export function decisionCard(d: WharfDocument): ProjectedCard {
  const terminal: GlassCardTerminal | undefined = d.answer
    ? { state: 'answered', at: d.answer.at, by: d.answer.by, outcome: d.answer.option ?? firstLine(d.answer.text ?? '', 300) }
    : d.withdrawn ? { state: 'withdrawn', at: d.withdrawal?.at ?? d.at, ...(d.withdrawal ? { outcome: d.withdrawal.reason } : {}) } : undefined;
  return {
    family: 'decision', key: d.id, stateHash: `${d.at}:${d.answer?.at ?? ''}:${d.withdrawn ? 'withdrawn' : ''}`, sourceAt: d.answer?.at ?? d.at, ...(d.grounds ? { grounds: d.grounds } : {}),
    title: firstLine(d.title, 300), item: { kind: 'decision', id: d.id },
    actions: terminal ? [] : [...(d.options ?? []).map((option): GlassCardAction => ({ kind: 'answer', option })), { kind: 'answer-text' }, ...seenAction(d.ack)],
    ...(d.ack ? { seen: d.ack } : {}), ...(terminal ? { terminal } : {}),
  };
}
export function reportCard(d: WharfDocument): ProjectedCard {
  return {
    family: 'report', key: d.id, stateHash: `${d.at}:${d.withdrawn ? 'withdrawn' : ''}`, sourceAt: d.at, ...(d.grounds ? { grounds: d.grounds } : {}), title: firstLine(d.title, 300),
    item: { kind: 'report', id: d.id }, actions: d.withdrawn ? [] : seenAction(d.ack),
    ...(d.ack ? { seen: d.ack } : {}), ...(d.withdrawn ? { terminal: { state: 'withdrawn', at: d.at } } : {}),
  };
}
const REVIEW_ENDED: Record<string, GlassCardTerminal['state']> = { posted: 'resolved', dismissed: 'resolved', withdrawn: 'withdrawn' };
export function reviewCard(d: WharfDocument): ProjectedCard {
  const r = d.review!;
  const ended = d.withdrawn ? 'withdrawn' : REVIEW_ENDED[r.state];
  return {
    family: 'review', key: d.id, stateHash: `${r.round}:${r.state}:${r.headSha ?? ''}:${r.stands ? 'stands' : ''}:${r.muted ? 'muted' : ''}:${d.withdrawn ? 'withdrawn' : ''}`, sourceAt: d.at, ...(d.grounds ? { grounds: d.grounds } : {}),
    title: firstLine(d.title, 300), ...(r.reason ? { summary: r.reason } : {}), item: { kind: 'review', id: d.id },
    links: [...(r.open ? [{ label: 'Open review', url: r.open }] : []), { label: 'Open PR', url: r.pr }],
    actions: [...(!ended && r.stands ? [{ kind: 'review-dismiss' as const }] : []), { kind: r.muted ? 'review-unmute' as const : 'review-mute' as const }],
    quiet: !r.stands,
    ...(ended ? { terminal: { state: ended, at: d.at, outcome: r.state } } : {}),
  };
}
export function dispatchCard(v: DispatchView): ProjectedCard {
  const s = v.status;
  const terminal: GlassCardTerminal | undefined = v.state === 'cancelled' ? { state: 'cancelled', at: '' }
    : v.state === 'done' ? { state: 'landed', at: s?.at ?? '', outcome: s?.verb } : undefined;
  const waits = s?.waitingOn ? `waiting on ${s.waitingOn}${s.until ? ` until ${s.until}` : ''}` : undefined;
  const summary = [s?.note, waits, v.unservable?.note].filter(Boolean).join('\n');
  return {
    family: 'dispatch', key: v.id, stateHash: `${v.state}:${s?.at ?? ''}:${s?.verb ?? ''}:${v.unservable ? 'unservable' : ''}`, sourceAt: s?.at ?? '', ...(v.grounds ? { grounds: v.grounds } : {}),
    title: firstLine(v.brief), ...(summary ? { summary } : {}), item: { kind: 'job', id: v.id },
    links: [...prLinks(s?.evidence?.prUrls), ...(s?.link ? [{ label: 'Open link', url: s.link }] : [])],
    actions: terminal ? [] : [{ kind: 'message-helm' }, { kind: 'cancel' }],
    quiet: !s || ['working', 'paused'].includes(s.verb),
    ...(terminal ? { terminal } : {}),
  };
}
export function questionCard(v: DispatchView, framed: boolean): ProjectedCard | undefined {
  const s = v.status;
  if (v.state !== 'active' || !s || !['needs-decision', 'blocked'].includes(s.verb) || framed) return undefined;
  const seen = v.ack?.status === s.at ? { at: v.ack.at, by: v.ack.by } : undefined;
  return {
    family: 'question', key: `${v.id}@${s.at}`, stateHash: `${s.at}:${s.verb}`, sourceAt: s.at, ...(v.grounds ? { grounds: v.grounds } : {}),
    title: firstLine(v.brief), ...(s.note ? { summary: s.note } : {}), item: { kind: 'job', id: v.id },
    links: s.link ? [{ label: 'Open link', url: s.link }] : [], actions: [{ kind: 'message-helm' }, ...seenAction(seen)],
    ...(seen ? { seen } : {}),
  };
}
export function landedCard(v: DispatchView): ProjectedCard | undefined {
  const s = v.status;
  if (v.state === 'cancelled' || !s || !['done', 'failed'].includes(s.verb)) return undefined;
  const seen = v.ack?.status === s.at ? { at: v.ack.at, by: v.ack.by } : undefined;
  return {
    family: 'landed', key: v.id, stateHash: `${s.at}:${s.verb}`, sourceAt: s.at, ...(v.grounds ? { grounds: v.grounds } : {}), title: firstLine(v.brief),
    summary: [s.verb, s.note].filter(Boolean).join(' · '), item: { kind: 'job', id: v.id },
    links: [...prLinks(s.evidence?.prUrls), ...(s.link ? [{ label: 'Open link', url: s.link }] : [])], actions: seenAction(seen),
    ...(seen ? { seen } : {}),
  };
}
export function requestCard(r: WharfHumanRequest): ProjectedCard {
  if (r.kind === 'work') return workRequestCard(r);
  const ended = r.state === 'fulfilled' || r.state === 'expired';
  const waiting = r.state === 'queued' && r.waitingForHelm;
  return {
    family: 'request', key: r.id, stateHash: `${r.state}:${r.outcome ?? ''}:${waiting ? 'waiting' : ''}`, sourceAt: r.at, ...(r.grounds ? { grounds: r.grounds } : {}),
    title: r.kind === 'message' ? 'Message to the helm' : r.kind === 'trap-request' ? 'Trap request' : 'Review dismissal',
    summary: [r.text ? firstLine(r.text, 300) : r.repo, waiting ? 'waiting for helm' : r.state, r.outcome].filter(Boolean).join(' · '),
    ...(r.dispatch ? { item: { kind: 'job', id: r.dispatch } } : {}), quiet: true,
    ...(ended ? { terminal: { state: r.state as 'fulfilled' | 'expired', at: r.state === 'expired' ? r.expiresAt : '', ...(r.outcome ? { outcome: r.outcome } : {}) } } : {}),
  };
}
export function workRequestCard(r: WharfHumanRequest): ProjectedCard {
  const waiting = r.state === 'queued' && r.waitingForHelm;
  const boat = r.mirror;
  const thread = r.thread ?? boat?.thread;
  const stands = r.state === 'fulfilled' ? `Dispatched as ${r.dispatch}`
    : boat?.state === 'offline' ? `${boat.name} is offline. Send this again when it’s back.`
    : boat?.state === 'refused' ? `${boat.name} couldn’t take this request. Send it again, or check the glass.`
    : r.state === 'expired' ? 'Expired before the helm took it'
    : boat?.state === 'queued' ? 'Queued — the helm will pick this up when it’s back'
    : boat ? `Sent to ${[r.grounds, boat.name].filter(Boolean).join(' · ')}`
    : r.state === 'received' ? 'Received · the helm has it'
    : waiting ? 'Queued — the helm will pick this up when it’s back' : 'Received · queued for the helm';
  const notes = r.followUps?.length ? `${r.followUps.length} more in this thread` : '';
  const ended = r.state === 'fulfilled' || r.state === 'expired';
  return {
    family: 'request', key: r.id, sourceAt: r.at, ...(r.grounds ? { grounds: r.grounds } : {}),
    stateHash: `${r.state}:${r.dispatch ?? ''}:${r.followUps?.length ?? 0}:${waiting ? 'waiting' : ''}:${boat?.state ?? ''}:${thread ?? ''}`,
    title: firstLine(r.text ?? '', 150) || 'Work request', summary: [stands, notes].filter(Boolean).join('\n'),
    ...(r.dispatch ? { item: { kind: 'job', id: r.dispatch } } : thread ? { item: { kind: 'thread', id: thread } } : {}),
    quiet: true,
    ...(ended ? { terminal: { state: r.state as 'fulfilled' | 'expired', at: r.state === 'expired' ? r.expiresAt : '', ...(r.outcome ? { outcome: r.outcome } : {}) } } : {}),
  };
}
const online = (lastCheckIn: string | null, now: number) => !!lastCheckIn && now - Date.parse(lastCheckIn) < ONLINE_WITHIN_CLAIM_LEASE_MS;
export function trapCard(w: Worker, now: number): ProjectedCard {
  const live = online(w.lastCheckIn, now);
  return {
    family: 'trap', key: w.id, stateHash: `${live ? 'online' : 'offline'}:${w.current ?? ''}:${w.harness ?? ''}`, sourceAt: w.lastCheckIn,
    title: w.id, summary: [w.boatName, w.repoRemote, live ? (w.current ? `job ${w.current}` : 'no current job') : 'offline'].join(' · '),
    item: { kind: 'trap', id: w.id }, quiet: true,
  };
}
export function boatCard(b: Boat, now: number): ProjectedCard {
  const state = b.revoked ? 'revoked' : online(b.lastCheckIn, now) ? 'online' : 'offline';
  return {
    family: 'boat', key: b.id, stateHash: `${state}:${b.permissions.join(',')}`, sourceAt: b.lastCheckIn ?? '',
    title: b.name, summary: [state, b.permissions.join(', '), ...b.repos.slice(0, 4)].join(' · '), quiet: true,
  };
}
type GroundsOf = (dispatch: string | undefined) => string | undefined;
const withGrounds = <T extends { grounds?: string; dispatch?: string }>(items: T[], groundsOf: GroundsOf): T[] =>
  items.map((item) => ({ ...item, grounds: item.grounds ?? groundsOf(item.dispatch) }));
const framedBy = (documents: WharfDocument[]) => new Set(documents.filter((d) => d.kind === 'decision' && !d.answer && !d.withdrawn && d.dispatch).map((d) => d.dispatch!));
const documentCard = (d: WharfDocument) => (d.kind === 'decision' ? decisionCard(d) : d.kind === 'report' ? reportCard(d) : reviewCard(d));
const cardsOfDispatch = (v: DispatchView, framed: Set<string>) => [dispatchCard(v), questionCard(v, framed.has(v.id)), landedCard(v)].filter((c): c is ProjectedCard => !!c);
const fleetCards = (records: CardRecords, now: number) => [...records.workers().map((w) => trapCard(w, now)), ...records.boats().map((b) => boatCard(b, now))];

export function wharfCards(records: CardRecords, now: number): ProjectedCard[] {
  const dispatches = records.dispatches();
  const groundsOf: GroundsOf = (id) => dispatches.find((dispatch) => dispatch.id === id)?.grounds;
  const documents = withGrounds(records.documents(), groundsOf);
  const framed = framedBy(documents);
  return [
    ...documents.map(documentCard),
    ...dispatches.flatMap((v) => cardsOfDispatch(v, framed)),
    ...withGrounds(records.requests(now), groundsOf).map(requestCard),
    ...fleetCards(records, now),
  ];
}

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
const isoTime = (value: unknown): string => {
  const s = text(value, 40); requireThat(ISO.test(s) && Number.isFinite(Date.parse(s)), 400, 'card times are ISO UTC timestamps'); return s;
};
function cardLink(value: unknown): GlassCardLink {
  const l = object(value), url = text(l.url, 2048);
  let parsed: URL | undefined;
  try { parsed = new URL(url); } catch { parsed = undefined; }
  requireThat(parsed?.protocol === 'https:' && !parsed.username && !parsed.password, 400, 'card links must be https URLs');
  return { label: text(l.label, 75), url };
}
const ACTION_KINDS = ['answer', 'answer-text', 'allow-once', 'allow-always', 'deny', 'seen', 'message-helm', 'cancel', 'review-dismiss', 'review-mute', 'review-unmute', 'review-submit', 'review-approve'];
const REVIEW_EVENTS: GlassReviewEvent[] = ['APPROVE', 'REQUEST_CHANGES', 'COMMENT'];
const prNumber = (value: unknown): number => {
  requireThat(Number.isSafeInteger(value) && (value as number) > 0, 400, 'a review action names its PR number'); return value as number;
};
function cardAction(value: unknown): GlassCardAction {
  const a = object(value);
  requireThat(ACTION_KINDS.includes(String(a.kind)), 400, 'unknown card action');
  if (a.kind === 'answer') return { kind: 'answer', option: text(a.option, 2000) };
  if (a.kind === 'review-submit') {
    requireThat(REVIEW_EVENTS.includes(a.event as GlassReviewEvent), 400, 'unknown review verdict');
    return { kind: 'review-submit', event: a.event as GlassReviewEvent, pr: prNumber(a.pr) };
  }
  if (a.kind === 'review-approve') return { kind: 'review-approve', pr: prNumber(a.pr) };
  return { kind: a.kind } as GlassCardAction;
}
const TERMINAL_STATES = ['answered', 'withdrawn', 'resolved', 'landed', 'cancelled', 'expired', 'fulfilled'];
export function boatCardInput(value: unknown): GlassCardInput {
  const c = object(value);
  requireThat(Object.keys(c).every((k) => ['family', 'key', 'stateHash', 'sourceAt', 'title', 'summary', 'grounds', 'links', 'actions', 'quiet', 'seen', 'terminal'].includes(k)), 400, 'unexpected card field');
  requireThat(GLASS_CARD_FAMILIES.includes(c.family as GlassCardFamily), 400, 'unknown card family');
  const links = c.links ?? [], actions = c.actions ?? [];
  requireThat(Array.isArray(links) && links.length <= 8 && Array.isArray(actions) && actions.length <= 12, 400, 'at most 8 links and 12 actions per card');
  const card: GlassCardInput = {
    family: c.family as GlassCardFamily, key: text(c.key, 300), stateHash: text(c.stateHash, 200), sourceAt: isoTime(c.sourceAt),
    title: text(c.title, 300), links: links.map(cardLink), actions: actions.map(cardAction),
  };
  if (c.summary !== undefined) card.summary = text(c.summary, 2400);
  if (c.grounds !== undefined) card.grounds = identifier(c.grounds);
  if (c.quiet !== undefined) { requireThat(typeof c.quiet === 'boolean', 400, 'quiet is true or false'); card.quiet = c.quiet; }
  if (c.seen !== undefined) { const s = object(c.seen); card.seen = { at: isoTime(s.at), by: text(s.by, 100) }; }
  if (c.terminal !== undefined) {
    const t = object(c.terminal);
    requireThat(TERMINAL_STATES.includes(String(t.state)), 400, 'unknown card end state');
    card.terminal = { state: t.state as GlassCardTerminal['state'], at: isoTime(t.at), ...(t.by !== undefined ? { by: text(t.by, 100) } : {}), ...(t.outcome !== undefined ? { outcome: text(t.outcome, 300) } : {}) };
  }
  return card;
}

const CARD_SET_HASH = /^[0-9a-f]{64}$/;
const cardSetHash = (value: unknown): string => {
  const hash = text(value, 64); requireThat(CARD_SET_HASH.test(hash), 400, 'a card set hash is 64 hex digits'); return hash;
};
function boatCardRef(value: unknown): GlassCardRef {
  const r = object(value);
  requireThat(Object.keys(r).every((k) => k === 'family' || k === 'key'), 400, 'unexpected card field');
  requireThat(GLASS_CARD_FAMILIES.includes(r.family as GlassCardFamily), 400, 'unknown card family');
  return { family: r.family as GlassCardFamily, key: text(r.key, 300) };
}
export function boatCardChanges(value: unknown): BoatCardChanges {
  const b = object(value);
  requireThat(Object.keys(b).every((k) => ['base', 'hash', 'cards', 'ended'].includes(k)), 400, 'unexpected field');
  requireThat(Array.isArray(b.cards) && b.cards.length <= BOAT_CARDS_MAX && Array.isArray(b.ended) && b.ended.length <= BOAT_CARDS_MAX, 400,
    `at most ${BOAT_CARDS_MAX} changed and ${BOAT_CARDS_MAX} ended cards`);
  const cards = b.cards.map(boatCardInput), ended = b.ended.map(boatCardRef);
  const keys = [...cards, ...ended].map((c) => `${c.family}\n${c.key}`);
  requireThat(new Set(keys).size === keys.length, 400, 'duplicate card');
  return { base: cardSetHash(b.base), hash: cardSetHash(b.hash), cards, ended };
}

type CardRow = { seq: number; data: string };
type StoredCardRow = CardRow & { family: string; key: string };
export class CardStore {
  constructor(private sql: SqlStorage) {}
  private row(source: GlassCardSource, family: string, key: string): CardRow | undefined {
    return this.sql.exec<CardRow>('SELECT seq,data FROM cards WHERE source=? AND family=? AND key=?', source, family, key).toArray()[0];
  }
  upsert(source: GlassCardSource, input: ProjectedCard, now: number): GlassCard | undefined {
    return this.write(source, input, now, this.row(source, input.family, input.key));
  }
  private write(source: GlassCardSource, input: ProjectedCard, now: number, row: CardRow | undefined): GlassCard | undefined {
    const before = row ? (JSON.parse(row.data) as GlassCard) : undefined;
    const wharfSawItNow = new Date(now).toISOString();
    const endAtFirstSeen = !input.terminal ? undefined
      : before?.terminal?.state === input.terminal.state ? { ...input.terminal, at: before.terminal.at }
      : { ...input.terminal, at: input.terminal.at || wharfSawItNow };
    const restated = before && before.stateHash === input.stateHash && before.grounds === input.grounds;
    const relayOfTheStateAnswered = restated ? before.relay : undefined;
    const card: GlassCard = {
      ...input, links: input.links ?? [], actions: input.actions ?? [], ...(endAtFirstSeen ? { terminal: endAtFirstSeen } : {}),
      id: before?.id ?? '', source, revision: restated ? before.revision : (before?.revision ?? 0) + 1,
      observedAt: restated ? before.observedAt : new Date(now).toISOString(), ...(relayOfTheStateAnswered ? { relay: relayOfTheStateAnswered } : {}),
    };
    if (before && JSON.stringify(before) === JSON.stringify({ ...card, id: before.id })) return undefined;
    if (row) {
      card.id = before!.id;
      this.sql.exec('UPDATE cards SET data=? WHERE seq=?', JSON.stringify(card), row.seq);
    } else {
      const seq = this.sql.exec<{ seq: number }>('INSERT INTO cards(source,family,key,data) VALUES (?,?,?,?) RETURNING seq', source, input.family, input.key, '{}').one().seq;
      card.id = `c${seq}`;
      this.sql.exec('UPDATE cards SET data=? WHERE seq=?', JSON.stringify(card), seq);
    }
    return card;
  }
  replace(source: GlassCardSource, cards: ProjectedCard[], now: number): GlassCard[] {
    return this.reconcile(source, cards, this.sql.exec<StoredCardRow>('SELECT seq,family,key,data FROM cards WHERE source=?', source).toArray(), now);
  }
  replaceFamilies(source: GlassCardSource, families: GlassCardFamily[], cards: ProjectedCard[], now: number): GlassCard[] {
    const stored = families.flatMap((family) => this.sql.exec<StoredCardRow>('SELECT seq,family,key,data FROM cards WHERE source=? AND family=?', source, family).toArray());
    return this.reconcile(source, cards, stored, now);
  }
  replaceDispatch(id: string, cards: ProjectedCard[], now: number): GlassCard[] {
    const stored = [
      ...this.sql.exec<StoredCardRow>("SELECT seq,family,key,data FROM cards WHERE source='wharf' AND family IN ('dispatch','landed') AND key=?", id).toArray(),
      ...this.sql.exec<StoredCardRow>("SELECT seq,family,key,data FROM cards WHERE source='wharf' AND family='question' AND key>=? AND key<?", `${id}@`, `${id}A`).toArray(),
    ];
    return this.reconcile('wharf', cards, stored, now);
  }
  applyChanges(source: GlassCardSource, cards: ProjectedCard[], ended: GlassCardRef[], now: number): GlassCard[] {
    const changed: GlassCard[] = [];
    for (const card of cards) { const c = this.upsert(source, card, now); if (c) changed.push(c); }
    for (const { family, key } of ended) {
      const row = this.row(source, family, key);
      const resolved = row && this.endUnstated(row, now);
      if (resolved) changed.push(resolved);
    }
    this.sql.exec("DELETE FROM cards WHERE source=? AND json_extract(data,'$.terminal.at')<?", source, new Date(now - ENDED_CARD_MS).toISOString());
    return changed;
  }
  private reconcile(source: GlassCardSource, cards: ProjectedCard[], rows: StoredCardRow[], now: number): GlassCard[] {
    const changed: GlassCard[] = [];
    const stated = new Set(cards.map((c) => `${c.family}\n${c.key}`));
    const stored = new Map(rows.map((row) => [`${row.family}\n${row.key}`, row]));
    for (const card of cards) { const c = this.write(source, card, now, stored.get(`${card.family}\n${card.key}`)); if (c) changed.push(c); }
    for (const [key, row] of stored) {
      if (stated.has(key)) continue;
      const resolved = this.endUnstated(row, now);
      if (resolved) changed.push(resolved);
    }
    return changed;
  }
  private endUnstated(row: CardRow, now: number): GlassCard | undefined {
    const card = JSON.parse(row.data) as GlassCard;
    if (card.terminal) {
      if (now - Date.parse(card.terminal.at) > ENDED_CARD_MS || !Number.isFinite(Date.parse(card.terminal.at))) this.sql.exec('DELETE FROM cards WHERE seq=?', row.seq);
      return undefined;
    }
    const ended: GlassCard = { ...card, stateHash: `${card.stateHash}:resolved`, revision: card.revision + 1, observedAt: new Date(now).toISOString(),
      actions: [], terminal: { state: 'resolved', at: new Date(now).toISOString() } };
    this.sql.exec('UPDATE cards SET data=? WHERE seq=?', JSON.stringify(ended), row.seq);
    return ended;
  }
  setRelay(card: GlassCard, relay: GlassCardRelay): GlassCard {
    const changed: GlassCard = { ...card, relay };
    this.sql.exec('UPDATE cards SET data=? WHERE seq=?', JSON.stringify(changed), Number(card.id.slice(1)));
    return changed;
  }
  get(id: string): GlassCard | undefined {
    const seq = /^c(\d{1,15})$/.exec(id)?.[1];
    const row = seq ? this.sql.exec<CardRow>('SELECT seq,data FROM cards WHERE seq=?', Number(seq)).toArray()[0] : undefined;
    return row ? JSON.parse(row.data) : undefined;
  }
  list(now: number): GlassCard[] {
    const since = new Date(now - 86400_000).toISOString();
    const open = this.sql.exec<CardRow>(`SELECT seq,data FROM cards INDEXED BY card_open WHERE json_extract(data,'$.terminal.at') IS NULL
      ORDER BY json_extract(data,'$.observedAt') DESC LIMIT ?`, LISTED_CARDS_MAX).toArray();
    const recentlyEnded = this.sql.exec<CardRow>(`SELECT seq,data FROM cards INDEXED BY card_end WHERE json_extract(data,'$.terminal.at')>=?
      ORDER BY json_extract(data,'$.terminal.at') DESC LIMIT ?`, since, LISTED_CARDS_MAX).toArray();
    return [...open, ...recentlyEnded].map((r) => JSON.parse(r.data) as GlassCard)
      .sort((a, b) => b.observedAt.localeCompare(a.observedAt)).slice(0, LISTED_CARDS_MAX);
  }
}

type Hooks = {
  read: (actor: Actor) => void; publish: (actor: Actor) => void; changed: (cards: GlassCard[], now: number) => void;
  answered?: (source: GlassCardSource) => void;
  mirrored?: (source: GlassCardSource) => boolean;
  forgotten?: (cards: number[]) => void;
};
export class Cards {
  readonly store: CardStore;
  constructor(private sql: SqlStorage, private records: CardRecords, private hooks: Hooks) { this.store = new CardStore(sql); }
  project(now: number): GlassCard[] {
    const changes = this.records.changes(now);
    const changed = changes.full ? this.store.replace('wharf', wharfCards(this.records, now), now) : this.projectChanges(changes, now);
    this.expireAnswers(now, changed);
    this.lapse(now, changed);
    if (changed.length) this.hooks.changed(changed, now);
    return changed;
  }
  private projectChanges(changes: CardChanges, now: number): GlassCard[] {
    const groundsOf: GroundsOf = (id) => (id ? this.records.dispatchGrounds(id, changes.window) : undefined);
    const dispatches = new Set(changes.dispatches);
    if (changes.documents) for (const id of this.records.waitingOnAnswer()) dispatches.add(id);
    const views = [...dispatches].map((id) => ({ id, view: this.records.dispatch(id, changes.window) }));
    const asks = views.some(({ view }) => view && questionCard(view, false));
    const documents = changes.documents || asks ? withGrounds(this.records.documents(), groundsOf) : [];
    const framed = framedBy(documents);
    return [
      ...(changes.documents ? this.store.replaceFamilies('wharf', DOCUMENT_FAMILIES, documents.map(documentCard), now) : []),
      ...views.flatMap(({ id, view }) => this.store.replaceDispatch(id, view ? cardsOfDispatch(view, framed) : [], now)),
      ...(changes.requests ? this.store.replaceFamilies('wharf', REQUEST_FAMILIES, withGrounds(this.records.requests(now), groundsOf).map(requestCard), now) : []),
      ...this.store.replaceFamilies('wharf', FLEET_FAMILIES, fleetCards(this.records, now), now),
    ];
  }
  nextExpiry(now: number): number | undefined {
    const row = this.sql.exec<{ at: string | null }>("SELECT min(at) AS at FROM card_answers WHERE state='pending'").toArray()[0];
    const times = [...(row?.at ? [Date.parse(row.at) + ANSWER_RECEIPT_MS] : []), ...this.lapses(now)];
    return times.length ? Math.max(Math.min(...times), now) : undefined;
  }
  private mirroredSources(): Array<{ source: GlassCardSource; at: number }> {
    return this.sql.exec<{ source: GlassCardSource; at: number }>('SELECT s.source,s.at FROM card_sources s WHERE EXISTS (SELECT 1 FROM cards c WHERE c.source=s.source)').toArray()
      .filter((s) => this.hooks.mirrored?.(s.source));
  }
  private lapses(now: number): number[] {
    return this.mirroredSources().map(({ source, at: restatedAt }) => {
      const lapsesAt = restatedAt + MIRRORED_CARD_MS;
      if (lapsesAt > now) return lapsesAt;
      const firstEndedAt = this.sql.exec<{ at: string | null }>("SELECT min(json_extract(data,'$.terminal.at')) AS at FROM cards WHERE source=?", source).one().at;
      const closesAt = Date.parse(firstEndedAt ?? '') + LAPSED_CLOSE_MS;
      return Number.isFinite(closesAt) ? closesAt : now;
    });
  }
  private lapse(now: number, changed: GlassCard[]) {
    const forgotten: number[] = [], iso = new Date(now).toISOString();
    for (const { source, at } of this.mirroredSources()) {
      if (at + MIRRORED_CARD_MS > now) continue;
      for (const row of this.sql.exec<CardRow>('SELECT seq,data FROM cards WHERE source=?', source).toArray()) {
        const card = JSON.parse(row.data) as GlassCard;
        if (!card.terminal) {
          const ended: GlassCard = { ...card, stateHash: `${card.stateHash}:expired`, revision: card.revision + 1, observedAt: iso, actions: [], terminal: { state: 'expired', at: iso } };
          this.sql.exec('UPDATE cards SET data=? WHERE seq=?', JSON.stringify(ended), row.seq);
          changed.push(ended);
        } else if (!(now - Date.parse(card.terminal.at) < LAPSED_CLOSE_MS)) {
          this.sql.exec('DELETE FROM cards WHERE seq=?', row.seq);
          this.sql.exec('DELETE FROM card_answers WHERE card=?', row.seq);
          forgotten.push(row.seq);
        }
      }
      this.sql.exec('UPDATE card_sources SET hash=NULL WHERE source=? AND hash IS NOT NULL', source);
    }
    if (forgotten.length) this.hooks.forgotten?.(forgotten);
  }
  private expireAnswers(now: number, changed: GlassCard[]) {
    const lapsedBefore = new Date(now - ANSWER_RECEIPT_MS).toISOString();
    for (const row of this.sql.exec<{ card: number; data: string }>("SELECT card,data FROM card_answers WHERE state='pending' AND at<=?", lapsedBefore).toArray()) {
      this.settleReceipt(JSON.parse(row.data) as CardAnswerReceipt, row.card, 'expired', 'its boat did not take it in time; answer again', now, changed);
    }
  }
  answerForBoat(card: GlassCard, action: GlassCardAction, words: string | undefined, person: string, now: number): { done: true } | { refused: string } {
    const seq = Number(card.id.slice(1));
    const prior = this.sql.exec<{ data: string }>("SELECT data FROM card_answers WHERE card=? AND state IN ('pending','applied') AND json_extract(data,'$.revision')=?",
      seq, card.revision).toArray()[0];
    if (prior) {
      const r = JSON.parse(prior.data) as CardAnswerReceipt;
      return JSON.stringify(r.action) === JSON.stringify(action) && r.text === words ? { done: true } : { refused: 'This card was already answered; its message shows where that stands.' };
    }
    const at = new Date(now).toISOString();
    const receipt: CardAnswerReceipt = { id: crypto.randomUUID(), family: card.family, key: card.key, stateHash: card.stateHash, revision: card.revision,
      action, ...(words ? { text: words } : {}), by: person, at, state: 'pending' };
    this.sql.exec('INSERT INTO card_answers(id,card,source,data,state,at) VALUES (?,?,?,?,?,?)', receipt.id, seq, card.source, JSON.stringify(receipt), receipt.state, receipt.at);
    this.hooks.changed([this.store.setRelay(card, { state: 'awaiting boat', answer: answerLabel(action, words), at })], now);
    this.hooks.answered?.(card.source);
    return { done: true };
  }
  private settleReceipt(r: CardAnswerReceipt, seq: number, state: 'applied' | 'refused' | 'expired', outcome: string | undefined, now: number, changed: GlassCard[]) {
    const settled: CardAnswerReceipt = { ...r, state, ...(outcome ? { outcome } : {}) };
    this.sql.exec('UPDATE card_answers SET data=?, state=? WHERE id=?', JSON.stringify(settled), state, r.id);
    const card = this.store.get(`c${seq}`);
    if (card?.relay && card.relay.state === 'awaiting boat' && card.stateHash.startsWith(r.stateHash)) {
      changed.push(this.store.setRelay(card, { ...card.relay, state: state === 'applied' ? 'applied' : state, at: new Date(now).toISOString(), ...(outcome ? { outcome } : {}) }));
    }
  }
  refuseSlackAnswers(person: string, now: number): void {
    const changed: GlassCard[] = [];
    for (const row of this.sql.exec<{ card: number; data: string }>("SELECT card,data FROM card_answers WHERE state='pending' AND json_extract(data,'$.by')=?", person).toArray()) {
      this.settleReceipt(JSON.parse(row.data) as CardAnswerReceipt, row.card, 'refused', 'Slack was disconnected', now, changed);
    }
    if (changed.length) this.hooks.changed(changed, now);
  }
  execute(c: Command, actor: Actor, now: number): { status: number; value: unknown } | undefined {
    const parts = c.path.split('/');
    if (parts[0] !== 'cards') return undefined;
    if (parts[1] === 'answers') return this.boatAnswers(c, actor, parts, now);
    if (parts.length === 1 && c.method === 'GET') { this.hooks.read(actor); this.project(now); return { status: 200, value: this.store.list(now) }; }
    if (parts.length === 2 && c.method === 'GET') {
      this.hooks.read(actor); this.project(now);
      const card = this.store.get(text(parts[1], 20)); requireThat(card, 404, 'card not found'); return { status: 200, value: card };
    }
    if (parts.length === 1 && c.method === 'POST') {
      this.hooks.publish(actor); requireThat(actor.kind === 'boat', 403, 'boat credential required');
      const b = object(c.body);
      requireThat(Array.isArray(b.cards) && b.cards.length <= BOAT_CARDS_MAX, 400, `at most ${BOAT_CARDS_MAX} cards`);
      const cards = b.cards.map(boatCardInput);
      requireThat(new Set(cards.map((x) => `${x.family}\n${x.key}`)).size === cards.length, 400, 'duplicate card');
      const hash = b.hash === undefined ? null : cardSetHash(b.hash);
      const changed = this.store.replace(`boat:${actor.id}`, cards, now);
      this.noteRestated(`boat:${actor.id}`, hash, now);
      if (changed.length) this.hooks.changed(changed, now);
      return { status: 200, value: { changed: changed.length } };
    }
    if (parts.length === 2 && parts[1] === 'changes' && c.method === 'POST') return this.boatChanges(c, actor, now);
    return undefined;
  }
  private boatChanges(c: Command, actor: Actor, now: number): { status: number; value: unknown } {
    this.hooks.publish(actor); requireThat(actor.kind === 'boat', 403, 'boat credential required');
    const source: GlassCardSource = `boat:${actor.id}`;
    const changes = boatCardChanges(c.body);
    const restated = this.sql.exec<{ hash: string | null }>('SELECT hash FROM card_sources WHERE source=?', source).toArray()[0];
    requireThat(restated?.hash === changes.base, 409, 'restate every card');
    const changed = changes.cards.length || changes.ended.length ? this.store.applyChanges(source, changes.cards, changes.ended, now) : [];
    this.noteRestated(source, changes.hash, now);
    if (changed.length) this.hooks.changed(changed, now);
    return { status: 200, value: { changed: changed.length } };
  }
  private noteRestated(source: GlassCardSource, hash: string | null, now: number): void {
    this.sql.exec(`INSERT INTO card_sources(source,at,hash) VALUES (?,?,?) ON CONFLICT(source) DO UPDATE SET
      at=CASE WHEN excluded.at-card_sources.at>=?4 THEN excluded.at ELSE card_sources.at END, hash=excluded.hash
      WHERE excluded.at-card_sources.at>=?4 OR card_sources.hash IS NOT excluded.hash`, source, now, hash, RESTATED_STEP_MS);
  }
  private boatAnswers(c: Command, actor: Actor, parts: string[], now: number): { status: number; value: unknown } {
    this.hooks.publish(actor); requireThat(actor.kind === 'boat', 403, 'boat credential required');
    const source = `boat:${actor.id}`;
    const expired: GlassCard[] = [];
    this.expireAnswers(now, expired);
    if (expired.length) this.hooks.changed(expired, now);
    if (parts.length === 2 && c.method === 'GET') {
      return { status: 200, value: this.sql.exec<{ data: string }>("SELECT data FROM card_answers WHERE source=? AND state='pending' ORDER BY at LIMIT 50", source)
        .toArray().map((r) => JSON.parse(r.data) as CardAnswerReceipt) };
    }
    requireThat(parts.length === 3 && c.method === 'POST', 404, 'route not found');
    const row = this.sql.exec<{ card: number; data: string }>('SELECT card,data FROM card_answers WHERE id=? AND source=?', text(parts[2], 64), source).toArray()[0];
    requireThat(row, 404, 'answer not found');
    const b = object(c.body), state = b.state;
    requireThat(state === 'applied' || state === 'refused', 400, 'an answer is applied or refused');
    const outcome = b.outcome === undefined ? undefined : text(b.outcome, 300);
    const r = JSON.parse(row.data) as CardAnswerReceipt;
    if (r.state !== 'pending') { requireThat(r.state === state, 409, `this answer was already ${r.state}`); return { status: 200, value: r }; }
    const changed: GlassCard[] = [];
    this.settleReceipt(r, row.card, state, outcome, now, changed);
    if (changed.length) this.hooks.changed(changed, now);
    return { status: 200, value: { ...r, state, ...(outcome ? { outcome } : {}) } };
  }
}
