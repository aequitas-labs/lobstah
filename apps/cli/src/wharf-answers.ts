import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  BackendError, DecisionError, GrantError, cardScopes, latestRound, lobstahHome, loadConfig, readDecision, readDecisionAnswer, readReview, readRoundDraft, reviewAttention,
  unansweredReviewDecisions, uniqueTempPath, wharfFor,
} from '@lobstah/core';
import type { BackendScope, CardAnswerReceipt, Config, GlassReviewEvent, TendAttention } from '@lobstah/core';
import { draftComments, postReview } from '@lobstah/pick';
import { answerKey } from './decision-answer.js';
import { applyPermissionAnswer } from './grants-cli.js';
import { writeAck } from './acks.js';
import { buildTendReport } from './tend.js';
import { channelFor, sendCommand } from './wharf-channel.js';

export interface ReceiptOutcome { state: 'applied' | 'refused'; outcome: string }
export const ANSWERS_CHECK_MS = 10_000;
export const ALLOW_HERE_ONLY = 'This boat takes Allow only in its own glass';
export const REVIEWS_HERE_ONLY = 'This boat posts reviews only from its own glass';
export const REVIEW_CHANGED = 'The PR changed since this draft. Open it in the glass.';
const CHANGED_SINCE = 'This card changed on its boat since; answer it as it stands now';

type Ledger = { state: 'applying' | 'applied' | 'refused'; outcome?: string };
function ledgerFile(wharf: string, id: string): string {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(wharf) || !/^[A-Za-z0-9-]{1,64}$/.test(id)) throw new Error('invalid answer receipt');
  return path.join(lobstahHome(), 'wharf-answers', wharf, `${id}.json`);
}
function readLedger(file: string): Ledger | undefined {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) as Ledger; } catch { return undefined; }
}
function writeLedger(file: string, entry: Ledger) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = uniqueTempPath(file);
  fs.writeFileSync(tmp, `${JSON.stringify(entry)}\n`);
  fs.renameSync(tmp, file);
}
function optionOf(r: CardAnswerReceipt): string | undefined {
  switch (r.action.kind) {
    case 'allow-once': return 'Allow once';
    case 'allow-always': return 'Allow always';
    case 'deny': return 'No';
    case 'answer': return r.action.option;
    default: return undefined;
  }
}

export function applyReceipt(cfg: Pick<Config, 'wharfRemoteAnswers'>, wharf: string, r: CardAnswerReceipt, attention: TendAttention[]): ReceiptOutcome {
  const file = ledgerFile(wharf, r.id);
  const prior = readLedger(file);
  if (prior && prior.state !== 'applying') return { state: prior.state, outcome: prior.outcome ?? '' };
  const finish = (state: ReceiptOutcome['state'], outcome: string): ReceiptOutcome => { writeLedger(file, { state, outcome }); return { state, outcome }; };
  if (prior?.state === 'applying' && r.key.startsWith('decision:')) {
    const answered = readDecisionAnswer(r.key);
    if (answered?.receipt === r.id) {
      const decision = readDecision(r.key)!;
      const grant = decision.permission ? applyPermissionAnswer(decision, answered) : undefined;
      return finish('applied', grant ? `grant ${grant.id}` : 'answered');
    }
  }
  const option = optionOf(r);
  const grants = r.family === 'permission' && !!option?.startsWith('Allow');
  if (grants && cfg.wharfRemoteAnswers?.[wharf] === false) return finish('refused', ALLOW_HERE_ONLY);
  const item = attention.find((a) => a.key === r.key);
  if (!item || item.stateHash !== r.stateHash) return finish('refused', CHANGED_SINCE);
  writeLedger(file, { state: 'applying' });
  try {
    if (r.action.kind === 'seen') {
      writeAck({ key: r.key, kind: item.kind, stateHash: item.stateHash, at: new Date().toISOString(), by: 'slack' });
      return finish('applied', 'seen');
    }
    if (option === undefined && (r.action.kind !== 'answer-text' || !r.text)) return finish('refused', 'This card takes no such answer');
    const { grant } = answerKey(r.key, { ...(option !== undefined ? { option } : { text: r.text }), by: 'wharf', receipt: r.id });
    return finish('applied', grant ? `grant ${grant.id}` : 'answered');
  } catch (e) {
    if (e instanceof DecisionError || e instanceof GrantError) return finish('refused', e.message);
    throw e;
  }
}

export interface DraftedReview { round: string; event: GlassReviewEvent; pr: number; comments: number; body: string }
export function draftedReview(key: string): DraftedReview | undefined {
  const item = readReview(key);
  const r = item && latestRound(item);
  if (!item || !r || r.state !== 'drafted' || r.headSha !== item.pr.headSha) return undefined;
  const draft = readRoundDraft(key, r.id);
  if ('error' in draft || unansweredReviewDecisions({ ...r, decisions: draft.decisions }).length) return undefined;
  const event = draft.verdict === 'approve' ? 'APPROVE' : draft.blocking.length ? 'REQUEST_CHANGES' : 'COMMENT';
  return { round: r.id, event, pr: item.pr.number, comments: draftComments(draft).length, body: draft.body };
}

export function boatAttention(cfg: Pick<Config, 'reviews'>, now: number): TendAttention[] {
  return [...buildTendReport(now).attention, ...(cfg.reviews.enabled ? reviewAttention(now) : [])];
}

export async function applyReviewPost(
  cfg: Pick<Config, 'wharfRemoteAnswers'>, wharf: string, r: CardAnswerReceipt, attention: TendAttention[], post: typeof postReview = postReview,
): Promise<ReceiptOutcome> {
  const file = ledgerFile(wharf, r.id);
  const prior = readLedger(file);
  if (prior && prior.state !== 'applying') return { state: prior.state, outcome: prior.outcome ?? '' };
  const finish = (state: ReceiptOutcome['state'], outcome: string): ReceiptOutcome => { writeLedger(file, { state, outcome }); return { state, outcome }; };
  if (cfg.wharfRemoteAnswers?.[wharf] === false) return finish('refused', REVIEWS_HERE_ONLY);
  const stored = readReview(r.key);
  const round = stored && latestRound(stored);
  if (prior?.state === 'applying' && round?.state === 'posted' && round.by === 'slack') return finish('applied', 'posted');
  const item = attention.find((a) => a.key === r.key);
  if (!item || item.stateHash !== r.stateHash) return finish('refused', CHANGED_SINCE);
  const event = r.action.kind === 'review-approve' ? 'APPROVE' : r.action.kind === 'review-submit' ? r.action.event : undefined;
  const draft = draftedReview(r.key);
  if (!event || !draft || draft.event !== event) return finish('refused', REVIEW_CHANGED);
  writeLedger(file, { state: 'applying' });
  const out = await post(r.key, { by: 'slack', event });
  if (out.posted) return finish('applied', 'posted');
  return finish('refused', draftedReview(r.key) ? out.why : REVIEW_CHANGED);
}
const postsReview = (r: CardAnswerReceipt) => r.action.kind === 'review-submit' || r.action.kind === 'review-approve';

let checkedAt = 0;
export async function applyWharfAnswers(now = Date.now(), log: (m: string) => void = () => {}): Promise<number> {
  const timed = now - checkedAt >= ANSWERS_CHECK_MS;
  if (timed) checkedAt = now;
  const cfg = loadConfig();
  const byWharf = new Map<string, Extract<BackendScope, { kind: 'wharf' }>>();
  for (const s of cardScopes(cfg)) if (!byWharf.has(s.wharf)) byWharf.set(s.wharf, s);
  let attention: TendAttention[] | undefined;
  let applied = 0;
  for (const [wharf, scope] of byWharf) {
    const channel = channelFor(scope), reader = `answers:${wharf}`;
    if (channel ? !channel.due('answers', reader) : !timed) continue;
    const backend = wharfFor(scope);
    let receipts: CardAnswerReceipt[];
    try {
      receipts = await backend.request('cards/answers') as CardAnswerReceipt[];
    } catch (e) {
      channel?.forget('answers', reader);
      if (!(e instanceof BackendError && e.status === 404)) log(`wharf ${wharf} answers: ${e instanceof Error ? e.message : String(e)}`);
      continue;
    }
    for (const r of Array.isArray(receipts) ? receipts : []) {
      attention ??= boatAttention(cfg, now);
      const outcome = postsReview(r) ? await applyReviewPost(cfg, wharf, r, attention) : applyReceipt(cfg, wharf, r, attention);
      if (outcome.state === 'applied') applied++;
      try {
        await sendCommand(scope, `cards/answers/${encodeURIComponent(r.id)}`, outcome, `answer-${r.id}`);
      } catch (e) {
        log(`wharf ${wharf} answer ${r.id}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  }
  return applied;
}
