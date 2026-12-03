import { goalDate } from './goals.js';
import { TodoError, type TodoRecurrence, type TodoWeekday } from './todos.js';

const BARE_DAY_HOUR = 9;
const GOAL_DAY_START_HOUR = 4;

const DAY_NAMES = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'] as const;
const DURATION = /^(\d+(?:\.\d+)?)\s*(s|m|h|d)$/i;
const UNIT_MS: Record<string, number> = { s: 1000, m: 60_000, h: 3600_000, d: 86400_000 };
const CLOCK = /^(\d{1,2}):(\d{2})$/;
const CALENDAR_DAY = /^\d{4}-\d{2}-\d{2}$/;
const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/i;
const TWELVE_HOUR = /(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/i;

interface ClockTime {
  hour: number;
  minute: number;
}

export function todoZoneName(timezone?: string): string {
  return new Intl.DateTimeFormat('en-US', { timeZone: timezone }).resolvedOptions().timeZone;
}

function wallClockMs(instant: number, timezone?: string): number {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(instant));
  const part = (key: string) => Number(parts.find((p) => p.type === key)!.value);
  return Date.UTC(part('year'), part('month') - 1, part('day'), part('hour'), part('minute'), part('second'));
}

function zoneOffsetMs(instant: number, timezone?: string): number {
  return wallClockMs(instant, timezone) - Math.floor(instant / 1000) * 1000;
}

export function addCalendarDays(day: string, days: number): string {
  return new Date(Date.parse(`${day}T12:00:00Z`) + days * 86400_000).toISOString().slice(0, 10);
}

function nextOffsetChange(from: number, to: number, timezone?: string): number {
  const startOffset = zoneOffsetMs(from, timezone);
  let low = from;
  let high = to;
  while (high - low > 1000) {
    const middle = Math.floor((low + high) / 2);
    if (zoneOffsetMs(middle, timezone) === startOffset) low = middle;
    else high = middle;
  }
  return high;
}

export function wallClockInstant(day: string, time: ClockTime, timezone?: string): number {
  const wanted = Date.parse(`${day}T00:00:00Z`) + (time.hour * 3600 + time.minute * 60) * 1000;
  const before = wanted - 86400_000;
  const after = wanted + 86400_000;
  const matches = [zoneOffsetMs(before, timezone), zoneOffsetMs(after, timezone)]
    .map((offset) => wanted - offset)
    .filter((instant) => wallClockMs(instant, timezone) === wanted)
    .sort((a, b) => a - b);
  return matches[0] ?? nextOffsetChange(before, after, timezone);
}

export function goalDayInstant(goalDay: string, time: ClockTime, timezone?: string): number {
  const calendarDay = time.hour < GOAL_DAY_START_HOUR ? addCalendarDays(goalDay, 1) : goalDay;
  return wallClockInstant(calendarDay, time, timezone);
}

export function calendarWeekday(day: string): number {
  return new Date(`${day}T12:00:00Z`).getUTCDay();
}

export function parseClockTime(text: string): ClockTime | undefined {
  const match = CLOCK.exec(text);
  if (!match) return undefined;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  return hour <= 23 && minute <= 59 ? { hour, minute } : undefined;
}

export function parseWeekday(text: string): number | undefined {
  const word = text.toLowerCase();
  if (word.length < 3) return undefined;
  const index = DAY_NAMES.findIndex((name) => name === word || name.slice(0, 3) === word);
  return index < 0 ? undefined : index;
}

function refuseUnreadable(input: string): never {
  throw new TodoError(`can't read "${input}" as a time: try "fri 09:00", "tomorrow 09:00", "2026-11-06 09:00" or --in 2h`);
}

function refuseTwelveHour(input: string, match: RegExpExecArray): never {
  const twelve = Number(match[1]) % 12;
  const hour = match[3]!.toLowerCase() === 'pm' ? twelve + 12 : twelve;
  const clock = `${String(hour).padStart(2, '0')}:${match[2] ?? '00'}`;
  throw new TodoError(`use 24-hour time: "${input.replace(match[0], clock)}"`);
}

function refusePast(input: string, timezone?: string): never {
  throw new TodoError(`${input} ${todoZoneName(timezone)} has passed: give a time ahead`);
}

function checkedAhead(instant: number, input: string, now: number, timezone?: string): string {
  if (instant <= now) refusePast(input, timezone);
  return new Date(instant).toISOString();
}

export function parseTodoDuration(input: string, now = Date.now()): string {
  const text = input.trim();
  const match = DURATION.exec(text);
  if (!match) throw new TodoError(`can't read "${input}" as a duration: try 30m, 2h or 3d`);
  const ms = Number(match[1]) * UNIT_MS[match[2]!.toLowerCase()]!;
  if (!(ms > 0)) throw new TodoError(`${text} has passed: give a time ahead`);
  return new Date(now + ms).toISOString();
}

export function parseTodoTime(input: string, now = Date.now(), timezone?: string): string {
  const text = input.trim().replace(/\s+/g, ' ');
  if (!text) refuseUnreadable(input);
  if (ISO_INSTANT.test(text)) {
    const instant = Date.parse(text);
    if (!Number.isFinite(instant)) refuseUnreadable(input);
    if (instant <= now) throw new TodoError(`${text} has passed: give a time ahead`);
    return new Date(instant).toISOString();
  }
  const twelveHour = TWELVE_HOUR.exec(text);
  if (twelveHour) refuseTwelveHour(text, twelveHour);

  const words = text.split(' ');
  const first = words[0]!;
  if (words.length > 2) refuseUnreadable(input);
  const named = words.length === 2 ? parseClockTime(words[1]!) : { hour: BARE_DAY_HOUR, minute: 0 };

  if (words.length === 1) {
    const clock = parseClockTime(first);
    if (clock) {
      const today = new Date(wallClockMs(now, timezone)).toISOString().slice(0, 10);
      const reading = wallClockInstant(today, clock, timezone);
      return new Date(reading > now ? reading : wallClockInstant(addCalendarDays(today, 1), clock, timezone)).toISOString();
    }
  }
  if (!named) refuseUnreadable(input);

  if (CALENDAR_DAY.test(first) && words.length === 2) {
    if (new Date(`${first}T12:00:00Z`).toISOString().slice(0, 10) !== first) refuseUnreadable(input);
    return checkedAhead(wallClockInstant(first, named, timezone), text, now, timezone);
  }

  const goalDay = goalDate(new Date(now), timezone);
  const relative = first.toLowerCase();
  if (relative === 'today') return checkedAhead(goalDayInstant(goalDay, named, timezone), text, now, timezone);
  if (relative === 'tomorrow') return checkedAhead(goalDayInstant(addCalendarDays(goalDay, 1), named, timezone), text, now, timezone);

  const weekday = parseWeekday(first);
  if (weekday === undefined) refuseUnreadable(input);
  for (let ahead = 0; ahead <= 7; ahead += 1) {
    const day = addCalendarDays(goalDay, ahead);
    if (calendarWeekday(day) !== weekday) continue;
    const instant = goalDayInstant(day, named, timezone);
    if (instant > now) return new Date(instant).toISOString();
  }
  return refuseUnreadable(input);
}

export function parseTodoUntil(input: string, now = Date.now(), timezone?: string): string {
  return DURATION.test(input.trim()) ? parseTodoDuration(input, now) : parseTodoTime(input, now, timezone);
}

const WEEKDAY_NAMES: readonly TodoWeekday[] = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

function refuseSchedule(): never {
  throw new TodoError(`--every needs a schedule and a time: "daily 09:00", "weekdays 09:00" or "weekly fri 09:00"`);
}

export function parseTodoRecurrence(input: string): TodoRecurrence {
  const text = input.trim().replace(/\s+/g, ' ');
  const twelveHour = TWELVE_HOUR.exec(text);
  if (twelveHour) refuseTwelveHour(text, twelveHour);
  const words = text.toLowerCase().split(' ');
  const clockText = words.at(-1) ?? '';
  const clock = parseClockTime(clockText);
  if (!clock) refuseSchedule();
  const at = `${String(clock.hour).padStart(2, '0')}:${String(clock.minute).padStart(2, '0')}`;
  if (words.length === 2 && (words[0] === 'daily' || words[0] === 'weekdays')) return { cadence: words[0], at };
  if (words.length === 3 && words[0] === 'weekly') {
    const weekday = parseWeekday(words[1]!);
    if (weekday !== undefined) return { cadence: 'weekly', day: WEEKDAY_NAMES[weekday]!, at };
  }
  return refuseSchedule();
}

export function formatTodoRecurrence(every: TodoRecurrence): string {
  return every.cadence === 'weekly' ? `weekly ${every.day} ${every.at}` : `${every.cadence} ${every.at}`;
}

function occursOn(every: TodoRecurrence, goalDay: string): boolean {
  const weekday = calendarWeekday(goalDay);
  if (every.cadence === 'weekly') return WEEKDAY_NAMES[weekday] === every.day;
  return every.cadence === 'daily' || (weekday >= 1 && weekday <= 5);
}

function occurrenceInstant(every: TodoRecurrence, goalDay: string, timezone?: string): number {
  return goalDayInstant(goalDay, parseClockTime(every.at)!, timezone);
}

export function nextOccurrenceAfter(every: TodoRecurrence, after: number, timezone?: string): number {
  const start = goalDate(new Date(after), timezone);
  for (let ahead = -1; ahead <= 8; ahead += 1) {
    const day = addCalendarDays(start, ahead);
    if (!occursOn(every, day)) continue;
    const instant = occurrenceInstant(every, day, timezone);
    if (instant > after) return instant;
  }
  throw new TodoError(`no occurrence of "${formatTodoRecurrence(every)}" after ${new Date(after).toISOString()}`);
}

export function latestOccurrenceBy(every: TodoRecurrence, by: number, timezone?: string): number {
  const start = goalDate(new Date(by), timezone);
  for (let ahead = 1; ahead >= -8; ahead -= 1) {
    const day = addCalendarDays(start, ahead);
    if (!occursOn(every, day)) continue;
    const instant = occurrenceInstant(every, day, timezone);
    if (instant <= by) return instant;
  }
  throw new TodoError(`no occurrence of "${formatTodoRecurrence(every)}" by ${new Date(by).toISOString()}`);
}

export function formatTodoTime(at: string, timezone?: string): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZoneName: 'short',
  }).formatToParts(new Date(at));
  const part = (key: string) => parts.find((p) => p.type === key)?.value ?? '';
  return `${part('weekday')} ${part('month')} ${part('day')}, ${part('hour')}:${part('minute')} ${part('timeZoneName')}`;
}

export function shortTodoTime(at: string, now = Date.now(), timezone?: string): string {
  const instant = Date.parse(at);
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(instant));
  const part = (key: string) => parts.find((p) => p.type === key)?.value ?? '';
  const clock = `${part('hour')}:${part('minute')}`;
  const withinWeek = instant - now < 6 * 86400_000;
  return (withinWeek ? `${part('weekday')} ${clock}` : `${part('month')} ${part('day')} ${clock}`).toLowerCase();
}
