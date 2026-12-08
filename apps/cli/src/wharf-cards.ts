import { createHash, randomUUID } from 'node:crypto';
import { BackendError, cardScopes, displayGrounds, listNotices, loadConfig, repoKey, standingDecisions, storageGrounds } from '@lobstah/core';
import type {
  BackendScope, BoatCardChanges, Config, DecisionMeta, GlassCardAction, GlassCardFamily, GlassCardInput, GlassCardLink, GlassCardRef, Notice, TendAttention,
} from '@lobstah/core';
import { isHostedKey } from './hosted-view.js';
import { applyWharfAnswers, boatAttention, draftedReview } from './wharf-answers.js';
import type { DraftedReview } from './wharf-answers.js';
import { sendCommand } from './wharf-channel.js';

export const BOAT_CARDS_MAX = 100;
export const CARDS_CHECK_MS = 15_000;
export const CARDS_RESTATE_MS = 600_000;

export interface BoatCardSet {
  wharf: string;
  scope: BackendScope;
  cards: GlassCardInput[];
}

const FAMILY: Record<string, GlassCardFamily> = {
  question: 'question', decision: 'decision', landed: 'landed', report: 'report', review: 'review', 'review:rereview': 'review',
  'stack-ready': 'stack', watch: 'notice', 'dispatch-progress': 'dispatch',
};
const iso = (value: string | undefined, now: number) => {
  const ms = value ? Date.parse(value) : NaN;
  return new Date(Number.isFinite(ms) ? ms : now).toISOString();
};
const firstLine = (s: string, max: number) => {
  const line = s.split('\n')[0]!.trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};
const https = (label: string, url: string | undefined): GlassCardLink[] => (url && /^https:\/\//.test(url) ? [{ label, url }] : []);

function permissionSummary(d: DecisionMeta): string {
  const p = d.permission!;
  const asked = p.command ? `Run: ${p.command}` : p.path ? `Write: ${p.path}` : p.sessionGrant ? `Use ${p.sessionGrant.tools} for this session: ${p.sessionGrant.reason}` : '';
  const who = [p.trap && `trap ${p.trap}`, p.harness !== 'any' && p.harness, d.repo].filter(Boolean).join(' · ');
  const always = d.optionNotes?.['Allow always'];
  return [asked, who, always && `Allow always: ${always}`].filter(Boolean).join('\n');
}

const VERDICT: Record<DraftedReview['event'], string> = { APPROVE: 'Approve', REQUEST_CHANGES: 'Request changes', COMMENT: 'Comment' };
export function reviewSummary(d: DraftedReview): string {
  const comments = d.comments === 0 ? 'no comments' : d.comments === 1 ? '1 comment' : `${d.comments} comments`;
  const body = d.body.split('\n').filter((l) => l.trim()).slice(0, 3).join('\n');
  return [`Ready to post: ${VERDICT[d.event]} · ${comments}`, body.length > 600 ? `${body.slice(0, 599)}…` : body].filter(Boolean).join('\n\n');
}
function reviewActions(d: DraftedReview): GlassCardAction[] {
  return [{ kind: 'review-submit', event: d.event, pr: d.pr }, ...(d.event === 'APPROVE' ? [{ kind: 'review-approve' as const, pr: d.pr }] : [])];
}

export function permissionAction(option: string): GlassCardAction {
  return option === 'Allow once' ? { kind: 'allow-once' } : option === 'Allow always' ? { kind: 'allow-always' } : option === 'No' ? { kind: 'deny' } : { kind: 'answer', option };
}
export function attentionCard(a: TendAttention, decision: DecisionMeta | undefined, grounds: string, now: number, review?: DraftedReview): GlassCardInput | undefined {
  if (isHostedKey(a.key) || a.wharf) return undefined;
  const permission = !!decision?.permission;
  const family: GlassCardFamily | undefined = a.kind.startsWith('pr:') ? 'pr' : permission ? 'permission' : FAMILY[a.kind];
  if (!family) return undefined;
  const drafted = family === 'review' ? review : undefined;
  const actions: GlassCardAction[] = permission ? (decision!.options ?? []).map(permissionAction)
    : family === 'decision' ? [...(decision?.options ?? []).map((option): GlassCardAction => ({ kind: 'answer', option })), { kind: 'answer-text' }]
    : family === 'question' ? [{ kind: 'answer-text' }]
    : [...(drafted ? reviewActions(drafted) : []), ...(a.acked || family === 'dispatch' ? [] : [{ kind: 'seen' as const }])];
  const summary = permission ? permissionSummary(decision!) : drafted ? reviewSummary(drafted) : a.note && a.note.includes('\n') ? a.note : undefined;
  return {
    family, key: a.key, stateHash: a.stateHash, sourceAt: iso(a.at ?? a.standingSince, now),
    title: firstLine(decision?.title ?? a.note ?? a.verb, 300) || a.kind, grounds,
    ...(summary ? { summary: summary.slice(0, 2400) } : {}),
    links: [...https('Open PR', a.prUrl), ...https('Open review', a.reviewUrl)],
    actions, ...(a.quiet ? { quiet: true } : {}), ...(a.acked ? { seen: a.acked } : {}),
  };
}
export function noticeCard(n: Notice, grounds: string, now: number): GlassCardInput {
  return {
    family: 'notice', key: `notice:${n.seq}`, stateHash: n.stateHash ?? n.seq, sourceAt: iso(n.at, now), title: firstLine(n.text, 300) || n.kind,
    grounds, ...(n.text.includes('\n') ? { summary: n.text.slice(0, 2400) } : {}), links: https('Open', n.url), actions: [], quiet: !!n.quiet,
  };
}

export function boatCards(cfg: Pick<Config, 'grounds' | 'wharves' | 'repos' | 'glass'>, attention: TendAttention[], decisions: DecisionMeta[], notices: Notice[], now: number): BoatCardSet[] {
  const scopes = cardScopes(cfg);
  const configured = (repo: string) => (cfg.repos[repo] ? repo : repoKey(cfg as Config, repo));
  const named = (grounds: string) => displayGrounds(storageGrounds(grounds, cfg), cfg);
  const scopeOf = (repo: string | undefined, grounds?: string) =>
    (repo ? scopes.find((s) => s.repos.includes(configured(repo))) : undefined) ?? (grounds ? scopes.find((s) => s.grounds === named(grounds)) : undefined);
  const byKey = new Map(decisions.map((d) => [d.key, d]));
  const sets = new Map<string, BoatCardSet>();
  const add = (scope: BackendScope, card: GlassCardInput) => {
    const set = sets.get(scope.wharf!) ?? { wharf: scope.wharf!, scope, cards: [] };
    if (!set.cards.some((c) => c.family === card.family && c.key === card.key)) set.cards.push(card);
    sets.set(scope.wharf!, set);
  };
  for (const a of attention) {
    const decision = a.kind === 'decision' ? byKey.get(a.key) : undefined;
    const scope = scopeOf(a.repo ?? decision?.repo, decision?.grounds);
    const card = scope && attentionCard(a, decision, scope.grounds, now, a.kind === 'review' ? draftedReview(a.key) : undefined);
    if (card) add(scope, card);
  }
  for (const n of notices) {
    const scope = scopeOf(n.repo);
    if (scope) add(scope, noticeCard(n, scope.grounds, now));
  }
  for (const set of sets.values()) {
    set.cards.sort((x, y) => Number(!!x.quiet) - Number(!!y.quiet) || y.sourceAt.localeCompare(x.sourceAt));
    set.cards.length = Math.min(set.cards.length, BOAT_CARDS_MAX);
  }
  return [...sets.values()];
}

interface AcknowledgedCardSet { hash: string; cards: Map<string, { ref: GlassCardRef; json: string }> }
const cardRef = (card: GlassCardRef) => `${card.family}\n${card.key}`;
function acknowledged(hash: string, cards: GlassCardInput[]): AcknowledgedCardSet {
  return { hash, cards: new Map(cards.map((card) => [cardRef(card), { ref: { family: card.family, key: card.key }, json: JSON.stringify(card) }])) };
}
export function cardChanges(acked: AcknowledgedCardSet, cards: GlassCardInput[], hash: string): BoatCardChanges {
  const stated = new Set(cards.map(cardRef));
  return {
    base: acked.hash, hash,
    cards: cards.filter((card) => acked.cards.get(cardRef(card))?.json !== JSON.stringify(card)),
    ended: [...acked.cards].filter(([ref]) => !stated.has(ref)).map(([, card]) => card.ref),
  };
}
type WharfScope = Extract<BackendScope, { kind: 'wharf' }>;
const RESTATE_EVERY_CARD: number[] = [404, 409];
async function restateCards(scope: WharfScope, acked: AcknowledgedCardSet | undefined, cards: GlassCardInput[], hash: string): Promise<void> {
  if (acked) {
    try {
      await sendCommand(scope, 'cards/changes', cardChanges(acked, cards, hash), `cards-${randomUUID()}`);
      return;
    } catch (e) {
      if (!(e instanceof BackendError && RESTATE_EVERY_CARD.includes(e.status))) throw e;
    }
  }
  await sendCommand(scope, 'cards', { cards, hash }, `cards-${randomUUID()}`);
}

const restated = new Map<string, { acked?: AcknowledgedCardSet; at: number; retryAt: number }>();
export const CARDS_RETRY_MS = 60_000;
let checkedAt = 0;
export async function publishBoatCards(now = Date.now(), log: (m: string) => void = () => {}): Promise<void> {
  const applied = await applyWharfAnswers(now, log);
  if (!applied && now - checkedAt < CARDS_CHECK_MS) return;
  checkedAt = now;
  const cfg = loadConfig();
  const scopes = cardScopes(cfg);
  if (!scopes.length) return;
  const sets = boatCards(cfg, boatAttention(cfg, now), standingDecisions(), listNotices(20), now);
  const all = new Map<string, BoatCardSet>(scopes.map((s) => [s.wharf!, { wharf: s.wharf!, scope: s, cards: [] }]));
  for (const set of sets) all.set(set.wharf, set);
  for (const set of all.values()) {
    const hash = createHash('sha256').update(JSON.stringify(set.cards)).digest('hex');
    const last = restated.get(set.wharf);
    if (last && (now < last.retryAt || (last.acked?.hash === hash && now - last.at < CARDS_RESTATE_MS))) continue;
    try {
      await restateCards(set.scope as WharfScope, last?.acked, set.cards, hash);
      restated.set(set.wharf, { acked: acknowledged(hash, set.cards), at: now, retryAt: 0 });
    } catch (e) {
      restated.set(set.wharf, { acked: last?.acked, at: last?.at ?? 0, retryAt: now + CARDS_RETRY_MS });
      log(`wharf ${set.wharf} cards: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
}
