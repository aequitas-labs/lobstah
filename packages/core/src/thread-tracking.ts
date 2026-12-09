import * as fs from 'node:fs';
import { decisionDir, readDecision, readDecisionAnswer, readArchivedDecision } from './decisions.js';
import { readRecordArchive } from './record-archive.js';
import { parsePrRef } from './pr.js';
import { readPr } from './prs.js';
import { dispatchWasCancelled, storedDescriptor } from './queue.js';
import { briefTitle } from './reports.js';
import { readStatusLog } from './status.js';
import { listTodos, staleTodos, todoOverdue } from './todos.js';
import { laneOf } from './worktrees.js';
import { loadConfig } from './config.js';
import { storageGrounds } from './grounds-name.js';
import { DISPATCH_CANCELLED, type HelmThread, type ThreadTrackedItem } from './thread-model.js';
import type { Lane, StatusEntry } from './types.js';

const STALLED_VERBS = new Set(['failed', 'blocked', 'needs-decision']);

function unavailable(kind: 'dispatch' | 'card' | 'pr', ref: string, keys: string[], text?: string): ThreadTrackedItem {
  const label = kind === 'pr' ? 'PR' : kind === 'card' ? 'Card' : 'Dispatch';
  const title = text && text !== ref && !keys.includes(text) ? text : label;
  return { kind, ref, title, state: 'done', status: keys.some((key) => readRecordArchive(key)) ? 'archived' : 'removed' };
}

function dispatchCancelled(id: string, lane: Lane, last: StatusEntry | undefined): boolean {
  return last?.verb === 'failed' && (dispatchWasCancelled(id, lane) || /^cancelled\b/.test(last.note ?? ''));
}

function settledByResolve(last: StatusEntry | undefined, cancelled: boolean, resolvedAt: string | undefined): boolean {
  if (resolvedAt === undefined) return false;
  return cancelled || (last?.verb === 'failed' && last.at <= resolvedAt);
}

function dispatchItem(ref: string, text: string, resolvedAt: string | undefined): ThreadTrackedItem {
  const id = ref.replace(/^(work|chore):/, '');
  const lane = laneOf(id);
  const href = `#dispatch/${encodeURIComponent(id)}`;
  if (!lane) return unavailable('dispatch', id, [`work:${id}`, `chore:${id}`], text);
  let title = text === ref || text === id ? 'Dispatch' : text;
  try {
    const brief = storedDescriptor(id, lane)?.brief;
    if (brief) title = briefTitle(brief);
  } catch {
  }
  const last = readStatusLog(id, lane).at(-1);
  const cancelled = dispatchCancelled(id, lane, last);
  const status = cancelled ? DISPATCH_CANCELLED : last?.verb ?? 'queued';
  const state = last?.verb === 'done' || settledByResolve(last, cancelled, resolvedAt) ? 'done' : last && STALLED_VERBS.has(last.verb) ? 'stalled' : 'open';
  return { kind: 'dispatch', ref: id, title, state, status, href };
}

function cardItem(key: string): ThreadTrackedItem {
  const card = readDecision(key) ?? readArchivedDecision(key);
  const href = `#decision/${encodeURIComponent(key)}`;
  if (readDecisionAnswer(key)) return { kind: 'card', ref: key, title: card?.title ?? 'Card', state: 'done', status: 'answered', href };
  const dir = decisionDir(key);
  if (!card) return unavailable('card', key, [key]);
  if (!dir || !fs.existsSync(dir)) return { kind: 'card', ref: key, title: card.title, state: 'done', status: 'withdrawn', href };
  return { kind: 'card', ref: key, title: card.title, state: 'open', status: 'waiting for you', href };
}

function prItem(ref: string, text: string): ThreadTrackedItem {
  const key = parsePrRef(ref)?.key ?? ref;
  const pr = readPr(key);
  const href = ref.startsWith('https://') ? ref : undefined;
  const title = pr?.title ?? text;
  if (!pr) {
    if (readRecordArchive(key)) return unavailable('pr', key, [key], text);
    return { kind: 'pr', ref: key, title: title === ref || title === key ? 'PR' : title, state: 'open', status: 'removed', ...(href ? { href } : {}) };
  }
  if (pr.state === 'MERGED') return { kind: 'pr', ref: key, title, state: 'done', status: 'merged', ...(href ? { href } : {}) };
  if (pr.state === 'CLOSED') return { kind: 'pr', ref: key, title, state: 'stalled', status: 'closed without merging', ...(href ? { href } : {}) };
  return { kind: 'pr', ref: key, title, state: 'open', status: pr.draft ? 'draft' : pr.checks.failed > 0 ? 'checks failing' : 'open', ...(href ? { href } : {}) };
}

export function threadTrackedItems(item: HelmThread, opts: { now?: number; todoStaleDays?: number } = {}): ThreadTrackedItem[] {
  const now = opts.now ?? Date.now();
  const seen = new Set<string>();
  const items: ThreadTrackedItem[] = [];
  const add = (key: string, read: () => ThreadTrackedItem) => {
    if (seen.has(key)) return;
    seen.add(key);
    items.push(read());
  };
  const resolvedAt = item.outcome?.kind === 'answered' || item.outcome?.kind === 'dropped' ? item.outcome.at : undefined;
  for (const round of item.rounds) {
    for (const entry of round.entries) {
      if ('card' in entry) add(`card:${entry.card}`, () => cardItem(entry.card));
      else if ('link' in entry && entry.link === 'dispatched') add(`dispatch:${entry.ref.replace(/^(work|chore):/, '')}`, () => dispatchItem(entry.ref, entry.text, resolvedAt));
      else if ('link' in entry && entry.link === 'pr') add(`pr:${parsePrRef(entry.ref)?.key ?? entry.ref}`, () => prItem(entry.ref, entry.text));
    }
  }
  if (item.outcome?.kind === 'dispatched' && item.outcome.ref) {
    const ref = item.outcome.ref;
    add(`dispatch:${ref.replace(/^(work|chore):/, '')}`, () => dispatchItem(ref, item.outcome!.note, resolvedAt));
  }
  let todos: ReturnType<typeof listTodos> = [], staleDays = opts.todoStaleDays ?? 3;
  try {
    const config = loadConfig();
    staleDays = opts.todoStaleDays ?? config.helm.todoStaleDays;
    todos = listTodos(storageGrounds(item.grounds, config), { all: true }).filter((todo) => todo.thread === item.id);
  } catch {
  }
  const stale = new Set(staleTodos(todos, staleDays, now).map((todo) => todo.id));
  for (const todo of todos) {
    const title = todo.text.split('\n')[0]!.slice(0, 200);
    if (todo.state !== 'open') items.push({ kind: 'todo', ref: String(todo.id), title, state: 'done', status: todo.state });
    else if (todoOverdue(todo, now)) items.push({ kind: 'todo', ref: String(todo.id), title, state: 'stalled', status: 'overdue' });
    else if (stale.has(todo.id)) items.push({ kind: 'todo', ref: String(todo.id), title, state: 'stalled', status: 'stale' });
    else items.push({ kind: 'todo', ref: String(todo.id), title, state: 'open', status: 'open' });
  }
  return items.map((tracked) => tracked.kind === 'dispatch' && item.supersessions?.some((replacement) => replacement.dispatch === tracked.ref)
    ? { ...tracked, state: 'done', status: 'superseded' }
    : tracked);
}
