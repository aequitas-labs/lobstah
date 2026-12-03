type Cursor = { rowsRead: number; rowsWritten: number };
type CallRows = { calls: number; read: number; written: number };
export type DayRows = { day: string; read: number; written: number; warned?: true; calls: Record<string, CallRows> };

export const FREE_TIER_DAY = { read: 5_000_000, written: 100_000 };
const SAVE_EVERY_MS = 15 * 60_000;
const CALL_KINDS_MAX = 48;
const LOGGED_CALLS = 12;
const KEPT_SEGMENT = /^[a-z]+(-[a-z]+)*$/;

export function callLabel(method: string, path: string): string {
  const [first = '', ...rest] = path.split('/');
  return [method, [first, ...rest.map((part) => (part.length <= 24 && KEPT_SEGMENT.test(part) ? part : '*'))].join('/')].join(' ');
}

function utcDay(now: number): string { return new Date(now).toISOString().slice(0, 10); }

export function busiestCalls(day: DayRows, limit = LOGGED_CALLS): Array<CallRows & { call: string }> {
  return Object.entries(day.calls).map(([call, rows]) => ({ call, ...rows })).sort((a, b) => b.read - a.read || b.written - a.written).slice(0, limit);
}

export class RowMeter {
  private pending: Cursor[] = [];
  private label = 'other';
  private savedAt: number;
  private day: DayRows;
  constructor(private store: { load(): DayRows | undefined; save(day: DayRows): void }, private log: (line: Record<string, unknown>) => void, now = Date.now()) {
    const saved = store.load();
    this.day = saved ?? { day: utcDay(now), read: 0, written: 0, calls: {} };
    this.savedAt = now;
  }
  watch(sql: SqlStorage): void {
    const exec = sql.exec;
    const pending = this.pending;
    sql.exec = function (this: SqlStorage, ...args: Parameters<SqlStorage['exec']>) {
      const cursor = exec.apply(this, args);
      pending.push(cursor);
      return cursor;
    } as SqlStorage['exec'];
  }
  begin(label: string, now = Date.now()): void {
    this.settle(now);
    this.label = label;
  }
  today(now = Date.now()): DayRows {
    this.settle(now);
    return this.day;
  }
  private settle(now: number): void {
    const cursors = this.pending.splice(0);
    if (utcDay(now) !== this.day.day) this.rollOver(now);
    if (cursors.length) {
      const read = cursors.reduce((n, c) => n + c.rowsRead, 0), written = cursors.reduce((n, c) => n + c.rowsWritten, 0);
      this.day.read += read; this.day.written += written;
      const label = this.day.calls[this.label] || Object.keys(this.day.calls).length < CALL_KINDS_MAX ? this.label : 'other';
      const call = this.day.calls[label] ??= { calls: 0, read: 0, written: 0 };
      call.calls += 1; call.read += read; call.written += written;
    }
    if (!this.day.warned && (this.day.read >= FREE_TIER_DAY.read / 2 || this.day.written >= FREE_TIER_DAY.written / 2)) {
      this.day.warned = true;
      this.log({ rows: 'half of the free daily allowance', day: this.day.day, read: this.day.read, written: this.day.written, busiest: busiestCalls(this.day) });
      this.save(now);
    }
    if (now - this.savedAt >= SAVE_EVERY_MS) this.save(now);
  }
  private rollOver(now: number): void {
    this.log({ rows: 'day', day: this.day.day, read: this.day.read, written: this.day.written, busiest: busiestCalls(this.day) });
    this.day = { day: utcDay(now), read: 0, written: 0, calls: {} };
    this.save(now);
  }
  private save(now: number): void {
    this.savedAt = now;
    this.store.save(this.day);
    this.pending.splice(0);
  }
}
