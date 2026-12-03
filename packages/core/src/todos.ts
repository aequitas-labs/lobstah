import * as fs from 'node:fs';
import * as path from 'node:path';
import { withDirLock } from './dir-lock.js';
import { goalDate } from './goals.js';
import { atomicRenameSync, lobstahHome, uniqueTempPath } from './paths.js';

export type TodoState = 'open' | 'done' | 'dropped';

export interface Todo {
  id: number;
  text: string;
  state: TodoState;
  createdAt: string;
  updatedAt: string;
  dueAt?: string;
  every?: TodoRecurrence;
  triggers?: TodoTriggerSet;
  thread?: string;
  firing?: TodoFiring;
  lastDoneAt?: string;
  snoozes?: number;
}

export type TodoWeekday = 'sun' | 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat';

export type TodoRecurrence =
  | { cadence: 'daily' | 'weekdays'; at: string }
  | { cadence: 'weekly'; day: TodoWeekday; at: string };

export interface TodoTriggerSet {
  mode: 'any' | 'all';
  items: TodoTrigger[];
}

export type TodoTriggerTarget =
  | { kind: 'card'; key: string }
  | { kind: 'dispatch'; id: string; verb: 'done' | 'blocked' | 'needs-decision' | 'failed' }
  | { kind: 'pr'; key: string; on: 'merged' | 'closed' | 'green' }
  | { kind: 'trap'; trapId: string; name: string };

export type TodoTrigger = TodoTriggerTarget & {
  metAt?: string;
  metAs?: string;
};

export interface TodoFiring {
  firedAt: string;
  cause: TodoFireCause;
  deliveredAt?: string;
}

export type TodoFireCause =
  | { kind: 'time'; dueAt: string }
  | { kind: 'event'; triggers: string[] }
  | { kind: 'lost'; trigger: string };

export interface TodoView {
  grounds: string;
  groundsKey: string;
  id: number;
  text: string;
  createdAt: string;
  done: boolean;
  stale: boolean;
  dueAt?: string;
  overdue: boolean;
  every?: string;
  waitingOn?: string;
  firedBy?: string;
  snoozes?: number;
  lastDoneAt?: string;
}

export interface TodoFile {
  nextId: number;
  items: Todo[];
}

export class TodoError extends Error {}

const CLOSED_KEEP_MS = 30 * 24 * 3600 * 1000;
const GROUNDS_RE = /^[A-Za-z0-9._-]+$/;
const LOCK_STALE_MS = 30_000;
const LOCK_WAIT_MS = 2_000;

export function todosRoot(): string {
  return path.join(lobstahHome(), 'todos');
}

function todosFile(grounds: string): string {
  if (!GROUNDS_RE.test(grounds) || grounds.startsWith('.')) throw new TodoError(`not a grounds name: ${grounds}`);
  return path.join(todosRoot(), `${grounds}.json`);
}

function todoFileShape(parsed: unknown): TodoFile | undefined {
  if (typeof parsed !== 'object' || parsed === null || !Array.isArray((parsed as Partial<TodoFile>).items)) return undefined;
  const raw = parsed as Partial<TodoFile> & { items: Todo[] };
  const nextId = typeof raw.nextId === 'number' ? raw.nextId : Math.max(0, ...raw.items.map((t) => t.id)) + 1;
  return { nextId, items: raw.items };
}

function read(grounds: string): TodoFile {
  try {
    return todoFileShape(JSON.parse(fs.readFileSync(todosFile(grounds), 'utf8'))) ?? { nextId: 1, items: [] };
  } catch (err) {
    if (err instanceof TodoError) throw err;
    return { nextId: 1, items: [] };
  }
}

export function readTodoFile(grounds: string): TodoFile {
  const file = todosFile(grounds);
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { nextId: 1, items: [] };
    throw new TodoError(`can't read ${file}: ${err instanceof Error ? err.message : String(err)}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw new TodoError(`${file} is damaged, so nothing was changed: fix it by hand (${err instanceof Error ? err.message : String(err)})`);
  }
  const shaped = todoFileShape(parsed);
  if (!shaped) throw new TodoError(`${file} is damaged, so nothing was changed: fix it by hand (no items list)`);
  return shaped;
}

function write(grounds: string, data: TodoFile, now: number): void {
  const file = todosFile(grounds);
  data.items = data.items.filter((t) => t.state === 'open' || now - (Date.parse(t.updatedAt) || 0) < CLOSED_KEEP_MS);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = uniqueTempPath(file);
  fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`);
  atomicRenameSync(tmp, file);
}

export function updateTodoFile<T>(grounds: string, now: number, change: (data: TodoFile) => T | undefined): T | undefined {
  const file = todosFile(grounds);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  return withDirLock(
    `${file}.lock`,
    () => {
      const data = readTodoFile(grounds);
      const result = change(data);
      if (result !== undefined) write(grounds, data, now);
      return result;
    },
    { staleMs: LOCK_STALE_MS, waitMs: LOCK_WAIT_MS, busy: () => new TodoError(`the todos for ${grounds} are locked: try again`) },
  );
}

export function listTodos(grounds: string, opts: { all?: boolean } = {}): Todo[] {
  return read(grounds).items.filter((t) => opts.all || t.state === 'open');
}

export interface NewTodoFields {
  dueAt?: string;
  every?: TodoRecurrence;
  triggers?: TodoTriggerSet;
  thread?: string;
}

export function addTodo(grounds: string, text: string, now = Date.now(), fields: NewTodoFields = {}): Todo {
  text = text.trim();
  if (!text) throw new TodoError('a todo needs text');
  return updateTodoFile(grounds, now, (data) => {
    const at = new Date(now).toISOString();
    const todo: Todo = {
      id: data.nextId,
      text,
      state: 'open',
      createdAt: at,
      updatedAt: at,
      ...(fields.dueAt ? { dueAt: fields.dueAt } : {}),
      ...(fields.every ? { every: fields.every } : {}),
      ...(fields.triggers ? { triggers: fields.triggers } : {}),
      ...(fields.thread ? { thread: fields.thread } : {}),
    };
    data.items.push(todo);
    data.nextId += 1;
    return todo;
  })!;
}

export function openTodo(data: TodoFile, id: number): Todo {
  const todo = data.items.find((t) => t.id === id);
  if (!todo) throw new TodoError(`no todo ${id} — \`lobstah todo ls\` lists them`);
  if (todo.state !== 'open') throw new TodoError(`todo ${id} is already ${todo.state}`);
  return todo;
}

export function closeTodo(grounds: string, id: number, state: Exclude<TodoState, 'open'>, now = Date.now()): Todo {
  return updateTodoFile(grounds, now, (data) => {
    const todo = openTodo(data, id);
    todo.state = state;
    todo.updatedAt = new Date(now).toISOString();
    return todo;
  })!;
}

export function snoozeTodo(grounds: string, id: number, dueAt: string, now = Date.now()): Todo {
  return updateTodoFile(grounds, now, (data) => {
    const todo = openTodo(data, id);
    if (todo.dueAt !== undefined || todo.firing !== undefined) todo.snoozes = (todo.snoozes ?? 0) + 1;
    todo.dueAt = dueAt;
    delete todo.firing;
    todo.updatedAt = new Date(now).toISOString();
    return todo;
  })!;
}

export function shownTodo(t: Todo, now = Date.now(), timezone?: string): boolean {
  if (t.state === 'open') return true;
  if (t.state !== 'done') return false;
  const at = Date.parse(t.updatedAt);
  return Number.isFinite(at) && goalDate(new Date(at), timezone) === goalDate(new Date(now), timezone);
}

export function shownTodos(grounds: string, now = Date.now(), timezone?: string): Todo[] {
  return read(grounds).items.filter((t) => shownTodo(t, now, timezone));
}

export function todoGrounds(): string[] {
  let files: string[];
  try {
    files = fs.readdirSync(todosRoot());
  } catch {
    return [];
  }
  return files
    .filter((f) => f.endsWith('.json') && !f.startsWith('.'))
    .map((f) => f.slice(0, -'.json'.length))
    .filter((g) => GROUNDS_RE.test(g))
    .sort();
}

export function shownTodosByGrounds(now = Date.now(), timezone?: string): Array<{ grounds: string; todos: Todo[] }> {
  return todoGrounds()
    .map((grounds) => ({ grounds, todos: shownTodos(grounds, now, timezone) }))
    .filter((g) => g.todos.length > 0);
}

export function staleTodos(todos: Todo[], days: number, now = Date.now()): Todo[] {
  if (!(days > 0)) return [];
  return todos.filter((t) => t.state === 'open' && t.dueAt === undefined && now - (Date.parse(t.createdAt) || now) > days * 24 * 3600 * 1000);
}

export function todoOverdue(t: Todo, now = Date.now()): boolean {
  if (t.state !== 'open') return false;
  return t.firing !== undefined || (t.dueAt !== undefined && Date.parse(t.dueAt) <= now);
}

export function todoScheduled(t: Todo, now = Date.now()): boolean {
  return t.state === 'open' && !todoOverdue(t, now) && t.dueAt !== undefined;
}

export function overdueTodoNote(count: number): string | undefined {
  if (count === 0) return undefined;
  return `${count} todo${count === 1 ? '' : 's'} overdue: do, snooze or drop ${count === 1 ? 'it' : 'them'}`;
}

export function staleTodoNote(count: number, days: number): string | undefined {
  if (count === 0) return undefined;
  const d = `${days} day${days === 1 ? '' : 's'}`;
  return `${count} todo${count === 1 ? '' : 's'} older than ${d}: move to the issue tracker?`;
}

export function todoLine(t: Todo): string {
  return `- [${t.id}] ${t.text} — added ${t.createdAt.slice(0, 10)}`;
}
