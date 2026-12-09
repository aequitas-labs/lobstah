import {
  DEFAULT_HELM,
  ageLabel,
  claimHelmGoalsNudge,
  claimTodoFirings,
  displayGrounds,
  fireDueTodos,
  formatTodoRecurrence,
  goalDate,
  goalLine,
  listTodos,
  loadConfig,
  overdueTodoNote,
  peekTodoFirings,
  readGoals,
  readPr,
  shortTodoTime,
  TodoError,
  shownTodos,
  shownTodosByGrounds,
  parsePrRef,
  parseTodoTrigger,
  prEvidence,
  readTodoTrigger,
  readWatch,
  resolveTodoTrigger,
  staleTodoNote,
  staleTodos,
  todoFiredBy,
  todoLine,
  todoOverdue,
  todoScheduled,
  todoWaitingOn,
  ghPrViewDirect,
  upsertPr,
  toonTable,
  toonKV,
  type Todo,
  type TodoDueEvent,
  type TodoTriggerSet,
  type TodoTriggerTarget,
  type TodoView,
  type HelmConfig,
} from '@lobstah/core';
import { cardAnswerEvent, cardAnswerLine } from './decisions.js';
import { addPrWatch } from './pr-watch.js';

export type { TodoView };

export function todoStaleDays(): number {
  try {
    return loadConfig().helm.todoStaleDays;
  } catch {
    return DEFAULT_HELM.todoStaleDays;
  }
}

function view(grounds: string, todos: Todo[], days: number, now: number, display: (g: string) => string): TodoView[] {
  const stale = new Set(staleTodos(todos, days, now).map((t) => t.id));
  const tz = helmTimezone();
  return todos.map((t) => ({
    grounds: display(grounds),
    groundsKey: grounds,
    id: t.id,
    text: t.text,
    createdAt: t.createdAt,
    done: t.state === 'done',
    stale: stale.has(t.id),
    ...(t.dueAt ? { dueAt: t.dueAt } : {}),
    overdue: todoOverdue(t, now),
    ...(t.state === 'open' && t.firing && t.firing.cause.kind !== 'time' ? { firedBy: todoFiredBy(t.firing.cause, tz) } : {}),
    ...(t.state === 'open' && t.triggers ? { waitingOn: todoWaitingOn(t.triggers) } : {}),
    ...(t.every ? { every: formatTodoRecurrence(t.every) } : {}),
    ...(t.snoozes ? { snoozes: t.snoozes } : {}),
    ...(t.lastDoneAt ? { lastDoneAt: t.lastDoneAt } : {}),
  }));
}

function displayName(): (g: string) => string {
  try {
    const cfg = loadConfig();
    return (g) => displayGrounds(g, cfg);
  } catch {
    return (g) => g;
  }
}

export function helmTimezone(): string | undefined {
  try {
    return loadConfig().helm.timezone;
  } catch {
    return undefined;
  }
}

export function todoViews(now = Date.now(), grounds?: string, opts: { openOnly?: boolean } = {}): TodoView[] {
  const days = todoStaleDays();
  const display = displayName();
  const tz = helmTimezone();
  if (grounds !== undefined) return view(grounds, opts.openOnly ? listTodos(grounds) : shownTodos(grounds, now, tz), days, now, display);
  return shownTodosByGrounds(now, tz).flatMap((g) => view(g.grounds, g.todos, days, now, display));
}

export function todoStaleLine(todos: TodoView[]): string | undefined {
  return staleTodoNote(todos.filter((t) => t.stale).length, todoStaleDays());
}

export function todoOverdueLine(todos: TodoView[]): string | undefined {
  return overdueTodoNote(todos.filter((t) => t.overdue).length);
}

function todoRank(t: TodoView): number {
  if (t.overdue) return 0;
  return t.dueAt !== undefined && !t.done ? 2 : 1;
}

function dueCell(t: TodoView, now: number): string {
  if (t.firedBy) return `fired: ${t.firedBy}`;
  if (t.done || t.dueAt === undefined) return '';
  return t.overdue ? `overdue ${ageLabel(now - Date.parse(t.dueAt))}` : shortTodoTime(t.dueAt, now, helmTimezone());
}

export function todoTable(todos: TodoView[], withGrounds: boolean, now = Date.now()): string {
  const anyDone = todos.some((t) => t.done);
  const anyDue = todos.some((t) => !t.done && (t.dueAt !== undefined || t.firedBy !== undefined));
  const anyWaiting = todos.some((t) => t.waitingOn !== undefined);
  const anyRepeating = todos.some((t) => t.every !== undefined);
  const anySnoozed = todos.some((t) => t.snoozes !== undefined);
  const cols = [
    ...(withGrounds ? ['grounds'] : []),
    'id',
    ...(anyDone ? ['state'] : []),
    'text',
    ...(anyDue ? ['due'] : []),
    ...(anyRepeating ? ['every'] : []),
    ...(anyWaiting ? ['waiting'] : []),
    ...(anySnoozed ? ['snoozes'] : []),
    'added',
  ];
  const ranked = [...todos].sort((a, b) => todoRank(a) - todoRank(b));
  return toonTable(
    'todos',
    ranked.map((t) => ({
      grounds: t.grounds,
      id: t.id,
      state: t.done ? 'done' : 'open',
      text: t.text,
      due: dueCell(t, now),
      every: t.every ?? '',
      waiting: t.waitingOn ?? '',
      snoozes: t.snoozes ?? 0,
      added: t.createdAt.slice(0, 10),
    })),
    cols,
  );
}

export function takeTodoDue(grounds: string, claim: boolean, now = Date.now()): TodoDueEvent[] {
  const tz = helmTimezone();
  fireDueTodos(now, tz);
  try {
    return claim ? claimTodoFirings(grounds, now, tz) : peekTodoFirings(grounds, tz);
  } catch {
    return [];
  }
}

export function createTodoFiring(): (now: number, log: (message: string) => void) => void {
  let logged = new Set<string>();
  return (now, log) => {
    const { errors } = fireDueTodos(now, helmTimezone());
    for (const error of errors) if (!logged.has(error)) log(error);
    logged = new Set(errors);
  };
}

export interface PreparedTodoTriggers {
  triggers: TodoTriggerSet;
  already: string[];
  unwatched: string[];
}

function readyTrigger(input: string): TodoTriggerTarget {
  const target = resolveTodoTrigger(parseTodoTrigger(input));
  if (target.kind !== 'pr') return target;
  const ref = parsePrRef(target.key)!;
  if (readWatch(ref.key) && readPr(ref.key)) return target;
  try {
    upsertPr(prEvidence(ref, ghPrViewDirect(ref), new Date().toISOString()));
  } catch (err) {
    throw new TodoError(`GitHub can't read ${ref.key}: ${err instanceof Error ? err.message : String(err)}`);
  }
  return target;
}

export function prepareTodoTriggers(values: readonly string[], mode: TodoTriggerSet['mode'], createdAt: string): PreparedTodoTriggers {
  const targets = values.map(readyTrigger);
  const already: string[] = [];
  const unwatched: string[] = [];
  for (const target of targets) {
    const reading = readTodoTrigger(target, createdAt);
    if (reading.state === 'met') already.push(reading.as);
    if (target.kind !== 'pr' || readWatch(target.key)) continue;
    const state = readPr(target.key)?.state;
    if (state !== 'MERGED' && state !== 'CLOSED' && !unwatched.includes(target.key)) unwatched.push(target.key);
  }
  return { triggers: { mode, items: targets }, already, unwatched };
}

export function watchTriggerPr(key: string): string {
  addPrWatch(parsePrRef(key)!);
  return `watching ${key}: also wakes the helm on failing checks and requested changes`;
}

function todoDueNext(event: TodoDueEvent): string {
  const skip = event.repeats ? `\`lobstah todo skip ${event.id}\` to pass this one; ` : '';
  return `do it, then \`lobstah todo done ${event.id}\`; ${skip}\`lobstah todo snooze ${event.id} --until <time>\` to retry later; then re-arm \`lobstah man wait\`.`;
}

export function emitTodoDue(events: readonly TodoDueEvent[], display: (grounds: string) => string): void {
  for (const event of events) {
    console.log(toonKV({ event: 'todo-due', todo: event.id, grounds: display(event.grounds), text: event.text, firedBy: event.firedBy }));
    for (const answer of event.cardAnswers ?? []) console.log(cardAnswerEvent(answer));
    console.log(`next: ${todoDueNext(event)}`);
  }
}

export function todoDueLine(event: TodoDueEvent): string {
  return [
    `- todo-due ${event.id}: ${event.text} (${event.firedBy}). Next: ${todoDueNext(event)}`,
    ...(event.cardAnswers ?? []).map(cardAnswerLine),
  ].join('\n');
}

export function todoContext(grounds: string, now: number = Date.now()): string {
  let todos: Todo[];
  let helm: HelmConfig;
  try {
    todos = listTodos(grounds);
    helm = loadConfig().helm;
  } catch {
    return '';
  }
  if (todos.length === 0) return '';
  todos.sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt) || a.id - b.id);
  const overdue = todos.filter((todo) => todoOverdue(todo, now));
  const scheduled = todos.filter((todo) => todoScheduled(todo, now));
  const others = todos.filter((todo) => !todoOverdue(todo, now) && !todoScheduled(todo, now));
  const shown: Todo[] = others.slice(0, Math.max(0, helm.briefTodoLimit - overdue.length));
  const staleIds = new Set(staleTodos(todos, helm.todoStaleDays, now).map((todo) => todo.id));
  const note = staleTodoNote(staleIds.size, helm.todoStaleDays);
  const remaining: number = others.length - shown.length;
  return [
    `Your todos (\`lobstah todo done <id>\` when finished, \`lobstah todo drop <id>\` when no longer needed):`,
    'Todos are for the helm or the user, for the next few days. A repeating todo can run longer. For anything longer, or work someone else could pick up, use your issue tracker.',
    ...overdue.map((todo) => `${todoLine(todo)} [overdue]`),
    ...shown.map((todo) => `${todoLine(todo)}${todo.triggers ? ` [waiting on ${todoWaitingOn(todo.triggers)}]` : ''}${staleIds.has(todo.id) ? ' [stale]' : ''}`),
    ...(remaining > 0 ? [`… and ${remaining} more (lobstah todo ls)`] : []),
    ...scheduled.map((todo) => `${todoLine(todo)} [due ${shortTodoTime(todo.dueAt!, now, helm.timezone)}${todo.snoozes ? `; snoozed ${todo.snoozes}` : ''}]${todo.triggers ? ` [waiting on ${todoWaitingOn(todo.triggers)}]` : ''}`),
    ...(note ? [note] : []),
  ].join('\n');
}

export function goalsContext(grounds: string, now = Date.now()): string {
  try {
    const date: string = goalDate(new Date(now), loadConfig().helm.timezone);
    const goals = readGoals(grounds, date);
    if (goals.lines.length === 0) return '';
    return [
      `Today's goals (${date}):`,
      ...goals.lines.map((line, index) => {
        const goal = goalLine(line);
        return `${index + 1}. [${goal.done ? 'x' : ' '}] ${goal.text}`;
      }),
      '`lobstah goals done <n>` as soon as one is met; `lobstah goals undo <n>` if not.',
    ].join('\n');
  } catch {
    return '';
  }
}

export function quietGoalsNudge(grounds: string, sessionId: string, now = Date.now()): string | undefined {
  const helm: HelmConfig = loadConfig().helm;
  const date: string = goalDate(new Date(now), helm.timezone);
  const goals = readGoals(grounds, date).lines.map((line, index) => ({ ...goalLine(line), number: index + 1 }));
  const open = goals.filter((goal) => !goal.done);
  if (open.length === 0 || !claimHelmGoalsNudge(grounds, sessionId, date, helm.goalsNudgeSecs, now)) return undefined;
  const line = `goals ${goals.length - open.length}/${goals.length} · open: ${open.map((goal) => `${goal.number}. ${goal.text}`).join('; ')}`.replace(/\s+/g, ' ');
  return line.length <= 200 ? line : `${line.slice(0, 199)}…`;
}

export function renderTodoList(grounds: string, now: number = Date.now()): string {
  const todos = todoViews(now, grounds, { openOnly: true }).sort((a, b) => Number(b.stale) - Number(a.stale) || a.createdAt.localeCompare(b.createdAt) || a.id - b.id);
  return todos.length > 0 ? todoTable(todos, false, now) : toonKV({ todos: 'none', grounds: displayName()(grounds) });
}
