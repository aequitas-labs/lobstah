import { readDecision, readDecisionAnswer } from './decisions.js';
import { formatTodoTime, latestOccurrenceBy, nextOccurrenceAfter } from './todo-time.js';
import { readTodoTrigger, todoTriggerLabel } from './todo-triggers.js';
import { openTodo, readTodoFile, todoGrounds, updateTodoFile, TodoError, type Todo, type TodoFireCause, type TodoTrigger } from './todos.js';

export interface TodoCardAnswer {
  card: string;
  option?: string;
  text?: string;
  thread?: string;
}

export interface TodoDueEvent {
  grounds: string;
  id: number;
  text: string;
  firedAt: string;
  firedBy: string;
  repeats: boolean;
  cardAnswers?: TodoCardAnswer[];
}

export interface TodoFireResult {
  fired: number;
  errors: string[];
}

function timeCause(todo: Todo, now: number, timezone?: string): TodoFireCause | undefined {
  if (todo.dueAt === undefined) return undefined;
  const dueAt = Date.parse(todo.dueAt);
  if (dueAt > now) return undefined;
  if (!todo.every) return todo.firing ? undefined : { kind: 'time', dueAt: todo.dueAt };
  const newest = Math.max(dueAt, latestOccurrenceBy(todo.every, now, timezone));
  if (todo.firing?.cause.kind === 'time' && newest <= Date.parse(todo.firing.cause.dueAt)) return undefined;
  return { kind: 'time', dueAt: new Date(newest).toISOString() };
}

function latchTriggers(todo: Todo, now: number): { latched: boolean; cause?: TodoFireCause } {
  const triggers = todo.triggers;
  if (!triggers || todo.firing) return { latched: false };
  const at = new Date(now).toISOString();
  const newly: string[] = [];
  let lost: string | undefined;
  for (const item of triggers.items) {
    if (item.metAt) continue;
    const reading = readTodoTrigger(item, todo.createdAt);
    if (reading.state === 'waiting') continue;
    item.metAt = at;
    item.metAs = reading.state === 'met' ? reading.as : 'lost';
    if (reading.state === 'lost') lost ??= todoTriggerLabel(item);
    else newly.push(triggerHappened(item, reading.as));
  }
  if (lost) return { latched: true, cause: { kind: 'lost', trigger: lost } };
  if (newly.length === 0) return { latched: false };
  if (triggers.mode === 'any') return { latched: true, cause: { kind: 'event', triggers: newly } };
  if (triggers.items.some((item) => !item.metAt)) return { latched: true };
  return { latched: true, cause: { kind: 'event', triggers: triggers.items.map((item) => triggerHappened(item, item.metAs!)) } };
}

function triggerHappened(item: TodoTrigger, as: string): string {
  if (item.kind === 'pr') return `${item.key} ${as}`;
  if (item.kind === 'dispatch') return `dispatch:${item.id} ${as}`;
  return item.kind === 'card' ? `${todoTriggerLabel(item)} ${as}` : todoTriggerLabel(item);
}

function advanceTodo(todo: Todo, now: number, timezone?: string): { changed: boolean; fired: boolean } {
  if (todo.state !== 'open') return { changed: false, fired: false };
  const { latched, cause: triggerCause } = latchTriggers(todo, now);
  const cause = triggerCause ?? timeCause(todo, now, timezone);
  if (!cause) return { changed: latched, fired: false };
  if (cause.kind === 'time') todo.dueAt = cause.dueAt;
  todo.firing = { firedAt: new Date(now).toISOString(), cause };
  return { changed: true, fired: true };
}

export function fireDueTodos(now = Date.now(), timezone?: string): TodoFireResult {
  const result: TodoFireResult = { fired: 0, errors: [] };
  for (const grounds of todoGrounds()) {
    try {
      if (!readTodoFile(grounds).items.some((todo) => advanceTodo(todo, now, timezone).changed)) continue;
      result.fired += updateTodoFile(grounds, now, (data) => {
        const outcomes = data.items.map((todo) => advanceTodo(todo, now, timezone));
        return outcomes.some((outcome) => outcome.changed) ? outcomes.filter((outcome) => outcome.fired).length : undefined;
      }) ?? 0;
    } catch (err) {
      result.errors.push(`todos for ${grounds}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return result;
}

export function todoFiredBy(cause: TodoFireCause, timezone?: string): string {
  if (cause.kind === 'time') return `due ${formatTodoTime(cause.dueAt, timezone)}`;
  if (cause.kind === 'event') return cause.triggers.join(' · ');
  return `gone: ${cause.trigger}`;
}

function answeredCards(todo: Todo): TodoCardAnswer[] {
  if (todo.firing?.cause.kind !== 'event') return [];
  return (todo.triggers?.items ?? []).flatMap((item): TodoCardAnswer[] => {
    if (item.kind !== 'card' || item.metAs !== 'answered') return [];
    const answer = readDecisionAnswer(item.key);
    if (!answer) return [];
    const thread = readDecision(item.key)?.thread;
    return [{
      card: item.key,
      ...(answer.option !== undefined ? { option: answer.option } : {}),
      ...(answer.text?.trim() ? { text: answer.text } : {}),
      ...(thread ? { thread } : {}),
    }];
  });
}

function dueEvent(grounds: string, todo: Todo, timezone?: string): TodoDueEvent {
  const cardAnswers = answeredCards(todo);
  return {
    grounds,
    id: todo.id,
    text: todo.text,
    firedAt: todo.firing!.firedAt,
    firedBy: todoFiredBy(todo.firing!.cause, timezone),
    repeats: todo.every !== undefined,
    ...(cardAnswers.length > 0 ? { cardAnswers } : {}),
  };
}

const undelivered = (todo: Todo): boolean => todo.state === 'open' && todo.firing !== undefined && todo.firing.deliveredAt === undefined;

export function peekTodoFirings(grounds: string, timezone?: string): TodoDueEvent[] {
  return readTodoFile(grounds).items.filter(undelivered).map((todo) => dueEvent(grounds, todo, timezone));
}

export function claimTodoFirings(grounds: string, now = Date.now(), timezone?: string): TodoDueEvent[] {
  if (!readTodoFile(grounds).items.some(undelivered)) return [];
  return updateTodoFile(grounds, now, (data) => {
    const claimed = data.items.filter(undelivered);
    for (const todo of claimed) todo.firing!.deliveredAt = new Date(now).toISOString();
    return claimed.length > 0 ? claimed.map((todo) => dueEvent(grounds, todo, timezone)) : undefined;
  }) ?? [];
}

function advanceSeries(todo: Todo, now: number, timezone?: string): void {
  const from = Math.max(now, Date.parse(todo.dueAt ?? '') || now);
  todo.dueAt = new Date(nextOccurrenceAfter(todo.every!, from, timezone)).toISOString();
  delete todo.firing;
  todo.updatedAt = new Date(now).toISOString();
}

export function completeTodo(grounds: string, id: number, now = Date.now(), timezone?: string): Todo {
  return updateTodoFile(grounds, now, (data) => {
    const todo = openTodo(data, id);
    if (todo.every) {
      advanceSeries(todo, now, timezone);
      todo.lastDoneAt = new Date(now).toISOString();
    } else {
      todo.state = 'done';
      todo.updatedAt = new Date(now).toISOString();
    }
    return todo;
  })!;
}

export function skipTodo(grounds: string, id: number, now = Date.now(), timezone?: string): Todo {
  return updateTodoFile(grounds, now, (data) => {
    const todo = openTodo(data, id);
    if (!todo.every) throw new TodoError(`todo ${id} doesn't repeat: snooze it or drop it`);
    advanceSeries(todo, now, timezone);
    return todo;
  })!;
}
