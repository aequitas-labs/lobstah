import * as fs from 'node:fs';
import * as path from 'node:path';
import { spawn } from 'node:child_process';
import { activeIds, answeredAt, reviewDispatchIds, laneDirs, lastEventAt, questionHeld, questionCard, quietWait, readDecision, readDecisionAnswer, readStatusLog, reconcile, runCardSettled, standingDecisions, standingQuestion } from '@lobstah/core';
import type { DecisionMeta, Lane, StatusEntry } from '@lobstah/core';

export interface NotifyEvent {
  id: string;
  lane: Lane;
  entry: StatusEntry;
}

export interface PausedDecisionWait {
  id: string;
  lane: Lane;
  card: string;
  seen: number;
}

export const DEFAULT_NOTIFY_VERBS = ['needs-decision', 'blocked', 'paused', 'done', 'failed'];

const RECENTLY_TOUCHED_STATUS_MS = 48 * 3600_000;
const DEFAULT_ATTENTION_REMIND_MS = 15 * 60_000;

const isQuestion = (entry: StatusEntry): boolean => entry.verb === 'needs-decision' || entry.verb === 'blocked';

function cursorPath(id: string, lane: Lane): string {
  return path.join(laneDirs(lane).state, `${id}.notified`);
}

export function pendingNotifications(
  id: string,
  lane: Lane,
  verbs = DEFAULT_NOTIFY_VERBS,
  sinceMs = 0,
): NotifyEvent[] {
  const log = readStatusLog(id, lane);
  let cursor: number | undefined;
  try {
    cursor = Number(fs.readFileSync(cursorPath(id, lane), 'utf8')) || 0;
  } catch {
    cursor = undefined;
  }
  const standing = standingQuestion(id, lane);
  const helmHoldsStandingQuestion = standing && questionHeld(standing);
  const end = helmHoldsStandingQuestion ? log.length - 1 : log.length;
  if (end <= (cursor ?? 0)) return [];
  let fresh = log.slice(cursor ?? 0, end);
  const firstSightOfDispatch = cursor === undefined;
  if (firstSightOfDispatch && sinceMs > 0) {
    const notBaselinedHistory = (e: StatusEntry) => Date.parse(e.at) >= sinceMs;
    fresh = fresh.filter(notBaselinedHistory);
  }
  fs.writeFileSync(cursorPath(id, lane), String(end));
  if (reviewDispatchIds().has(id)) fresh = fresh.filter(entry => ['needs-decision', 'blocked', 'failed'].includes(entry.verb));
  return fresh
    .filter((e) => verbs.includes(e.verb) && !quietWait(e) && !(isQuestion(e) && answeredAt(id, lane, e.at) !== undefined))
    .map((entry) => ({ id, lane, entry }));
}

export function notifiableIds(lane: Lane, maxAgeMs = RECENTLY_TOUCHED_STATUS_MS): string[] {
  const dir = laneDirs(lane).state;
  const cutoff = Date.now() - maxAgeMs;
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.status'))
    .filter((f) => fs.statSync(path.join(dir, f)).mtimeMs > cutoff)
    .map((f) => f.slice(0, -'.status'.length));
}

export function execNotify(command: string, ev: NotifyEvent, log: (m: string) => void = () => {}): void {
  const child = spawn(command, {
    shell: true,
    detached: true,
    stdio: 'ignore',
    env: {
      ...process.env,
      LOBSTAH_ID: ev.id,
      LOBSTAH_LANE: ev.lane,
      LOBSTAH_VERB: ev.entry.verb,
      LOBSTAH_NOTE: ev.entry.note ?? '',
      LOBSTAH_AT: ev.entry.at,
    },
  });
  child.on('error', (err) => log(`notify: ${err.message}`));
  child.unref();
}

export function captureWaitBaseline(): Record<string, number> {
  const lengths: Record<string, number> = {};
  for (const lane of ['work', 'chore'] as Lane[]) {
    for (const id of notifiableIds(lane, Number.POSITIVE_INFINITY)) {
      lengths[`${lane}:${id}`] = readStatusLog(id, lane).length;
    }
  }
  return lengths;
}

function attnCursorPath(id: string, lane: Lane): string {
  return path.join(laneDirs(lane).state, `${id}.attn`);
}

interface AttnCursor {
  seen: number;
  at: number;
  pausedCard?: string;
}

function readAttnCursor(file: string): AttnCursor {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as AttnCursor;
    return { seen: parsed.seen ?? 0, at: parsed.at ?? 0, pausedCard: parsed.pausedCard };
  } catch {
    return { seen: 0, at: 0 };
  }
}

function advanceAttentionCursor(id: string, lane: Lane, entriesSeen: number, at: number, pausedCard?: string): void {
  const file = attnCursorPath(id, lane);
  const cursor = readAttnCursor(file);
  fs.writeFileSync(file, JSON.stringify({ seen: Math.max(cursor.seen, entriesSeen), at, ...(pausedCard ? { pausedCard } : {}) }));
}

export function attentionNow(
  consume = true,
  remindMs = DEFAULT_ATTENTION_REMIND_MS,
  now = Date.now(),
  ownedByThisGrounds?: (id: string, lane: Lane) => boolean,
  pausedDecisions?: Map<string, PausedDecisionWait>,
): NotifyEvent[] {
  const out: NotifyEvent[] = [];
  let cards: DecisionMeta[] | undefined;
  const standingCards = (): DecisionMeta[] => cards ??= standingDecisions(now);
  let cardsByDispatch: Map<string, DecisionMeta[]> | undefined;
  const dispatchCards = (id: string, lane: Lane): readonly DecisionMeta[] => {
    if (!cardsByDispatch) {
      cardsByDispatch = new Map();
      for (const card of standingCards()) {
        if (!card.dispatch) continue;
        const key = `${card.lane ?? 'work'}:${card.dispatch}`;
        const cards = cardsByDispatch.get(key) ?? [];
        cards.push(card);
        cardsByDispatch.set(key, cards);
      }
    }
    return cardsByDispatch.get(`${lane}:${id}`) ?? [];
  };
  for (const lane of ['work', 'chore'] as Lane[]) {
    for (const id of activeIds(lane)) {
      if (ownedByThisGrounds && !ownedByThisGrounds(id, lane)) continue;
      const log = readStatusLog(id, lane);
      const latest = log.at(-1);
      if (latest && quietWait(latest)) continue;
      const state = reconcile({ log, lastEventAt: lastEventAt(id, lane) });
      const standing = state === 'needs-decision' || state === 'blocked' || state === 'paused';
      const wasPaused = log.some(entry => entry.verb === 'paused');
      if (!standing && !wasPaused) continue;
      const cursor = readAttnCursor(attnCursorPath(id, lane));
      const changedCardedPause = log.length > cursor.seen && wasPaused && (cursor.pausedCard !== undefined || dispatchCards(id, lane).some(card =>
        latest !== undefined && latest.at > card.askedAt &&
        log.filter(entry => entry.at <= card.askedAt).at(-1)?.verb === 'paused',
      ));
      if (!changedCardedPause && !standing) continue;
      const index = changedCardedPause ? log.length - 1 : log.length - 1 - [...log].reverse().findIndex((e) => e.verb === state);
      const entry = log[index];
      if (!entry) continue;
      if (quietWait(entry)) continue;
      const pausedCard = entry.verb === 'paused'
        ? dispatchCards(id, lane).find(card => card.askedAt >= entry.at)
        : undefined;
      if (pausedCard && !(changedCardedPause && pausedCard.key === cursor.pausedCard)) {
        if (consume && cursor.pausedCard !== pausedCard.key) advanceAttentionCursor(id, lane, index + 1, cursor.at, pausedCard.key);
        pausedDecisions?.set(`${lane}:${id}`, { id, lane, card: pausedCard.key, seen: log.length });
        continue;
      }
      const answeredSinceAsked = state !== 'paused' && answeredAt(id, lane, entry.at) !== undefined;
      if (answeredSinceAsked) continue;
      const fresh = index >= cursor.seen || cursor.pausedCard !== undefined;
      const remindersEnabled = remindMs > 0;
      const cardOwnsHumanWait = (): boolean => Boolean(questionCard(id, lane, entry, standingCards()));
      const remind = !fresh && remindersEnabled && now - cursor.at >= remindMs && !cardOwnsHumanWait();
      if (!fresh && !remind) continue;
      out.push({ id, lane, entry });
      if (consume) advanceAttentionCursor(id, lane, index + 1, now);
    }
  }
  return out;
}

export function pausedDecisionWakes(
  waiting: Map<string, PausedDecisionWait>,
  baseline: Record<string, number>,
  remindMs = DEFAULT_ATTENTION_REMIND_MS,
  now = Date.now(),
): NotifyEvent[] {
  const out: NotifyEvent[] = [];
  for (const [key, pause] of [...waiting]) {
    if (baseline[key] === pause.seen) {
      const card = readDecision(pause.card);
      if (card && !readDecisionAnswer(card.key) && !runCardSettled(card, now)) continue;
    }
    waiting.delete(key);
    out.push(...attentionNow(true, remindMs, now, (id, lane) => id === pause.id && lane === pause.lane, waiting));
  }
  return out;
}

export function freshWakeEvents(
  baseline: Record<string, number>,
  verbs = DEFAULT_NOTIFY_VERBS,
  ownedByThisGrounds?: (id: string, lane: Lane) => boolean,
): NotifyEvent[] {
  const out: NotifyEvent[] = [];
  const reviewJobs = reviewDispatchIds();
  for (const lane of ['work', 'chore'] as Lane[]) {
    for (const id of notifiableIds(lane, Number.POSITIVE_INFINITY)) {
      if (ownedByThisGrounds && !ownedByThisGrounds(id, lane)) continue;
      const key = `${lane}:${id}`;
      const log = readStatusLog(id, lane);
      const seen = baseline[key] ?? 0;
      if (log.length > seen) {
        baseline[key] = log.length;
        for (const [offset, entry] of log.slice(seen).entries()) {
          if (!verbs.includes(entry.verb)) continue;
          const draftAlreadyOnReviewsPage = lane === 'chore' && entry.verb === 'done' && reviewJobs.has(id);
          if (draftAlreadyOnReviewsPage) continue;
          if (quietWait(entry)) continue;
          const answeredBeforeWeLooked = isQuestion(entry) && answeredAt(id, lane, entry.at) !== undefined;
          if (answeredBeforeWeLooked) continue;
          out.push({ id, lane, entry });
          const attentionPathWouldReplayIt = entry.verb === 'paused' || isQuestion(entry);
          if (attentionPathWouldReplayIt) advanceAttentionCursor(id, lane, seen + offset + 1, Date.now());
        }
      }
    }
  }
  return out;
}
