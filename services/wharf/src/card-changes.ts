export const DISPATCH_WINDOW = 100;
const WINDOW_KEY = 'card-dispatch-window';
const HELM_LIVE_KEY = 'card-helm-live';
const FULL_AT_KEY = 'card-projected-at';
const FULL_PROJECTION_EVERY_MS = 24 * 60 * 60_000;

export type CardChanges = { full: boolean; window: number; dispatches: Set<string>; documents: boolean; requests: boolean };
type DispatchWindow = { oldest: number; newest: number };

export class CardChangeLog {
  private dispatches = new Set<string>();
  private inserted = 0;
  private documents = false;
  private requests = false;
  private everything = false;
  constructor(private sql: SqlStorage) {}

  dispatch(id: string): void { this.dispatches.add(id); }
  dispatchInserted(id: string): void { this.inserted += 1; this.dispatches.add(id); }
  document(dispatch: string | undefined): void { this.documents = true; if (dispatch) this.dispatches.add(dispatch); }
  request(): void { this.requests = true; }
  projectEverything(): void { this.everything = true; }
  projectEverythingOnceADay(now: number): void {
    if (now - Number(this.meta(FULL_AT_KEY) ?? 0) >= FULL_PROJECTION_EVERY_MS) this.everything = true;
  }

  take(helmLive: boolean, now: number): CardChanges {
    const recorded = JSON.parse(this.meta(WINDOW_KEY) ?? 'null') as DispatchWindow | null;
    const newest = this.sql.exec<{ n: number | null }>('SELECT max(rowid) AS n FROM dispatches').toArray()[0]?.n ?? 0;
    const accounted = !!recorded && recorded.newest + this.inserted === newest;
    const changes: CardChanges = { full: this.everything || !accounted, window: recorded?.oldest ?? 0, dispatches: this.dispatches, documents: this.documents, requests: this.requests };
    if (changes.full) {
      changes.window = this.measureWindow(newest);
      this.setMeta(FULL_AT_KEY, String(now));
    }
    else if (this.inserted) this.shiftWindow(changes, newest);
    if (this.meta(HELM_LIVE_KEY) !== String(helmLive)) {
      changes.requests = true;
      this.setMeta(HELM_LIVE_KEY, String(helmLive));
    }
    this.dispatches = new Set(); this.inserted = 0; this.documents = false; this.requests = false; this.everything = false;
    return changes;
  }

  private shiftWindow(changes: CardChanges, newest: number): void {
    const leaving = changes.window
      ? this.sql.exec<{ n: number; id: string }>('SELECT rowid AS n,id FROM dispatches WHERE rowid>=? ORDER BY rowid LIMIT ?', changes.window, this.inserted).toArray()
      : [];
    if (changes.window) {
      changes.window = this.sql.exec<{ n: number | null }>('SELECT min(rowid) AS n FROM dispatches WHERE rowid>?', leaving.at(-1)?.n ?? changes.window).toArray()[0]?.n ?? 0;
      this.record({ oldest: changes.window, newest });
    } else {
      changes.window = this.measureWindow(newest);
      if (changes.window) leaving.push(...this.sql.exec<{ n: number; id: string }>('SELECT rowid AS n,id FROM dispatches WHERE rowid<? ORDER BY rowid DESC LIMIT ?', changes.window, this.inserted).toArray());
    }
    for (const { id } of leaving) this.leave(id, changes);
  }

  private leave(dispatch: string, changes: CardChanges): void {
    changes.dispatches.add(dispatch);
    if (this.sql.exec("SELECT 1 FROM documents WHERE json_extract(data,'$.dispatch')=? LIMIT 1", dispatch).toArray().length) changes.documents = true;
    if (this.sql.exec("SELECT 1 FROM human_requests WHERE json_extract(data,'$.dispatch')=? LIMIT 1", dispatch).toArray().length) changes.requests = true;
  }

  private measureWindow(newest: number): number {
    const oldest = this.sql.exec<{ n: number }>('SELECT rowid AS n FROM dispatches ORDER BY rowid DESC LIMIT 1 OFFSET ?', DISPATCH_WINDOW - 1).toArray()[0]?.n ?? 0;
    this.record({ oldest, newest });
    return oldest;
  }

  private record(window: DispatchWindow): void { this.setMeta(WINDOW_KEY, JSON.stringify(window)); }
  private meta(key: string): string | undefined { return this.sql.exec<{ value: string }>('SELECT value FROM meta WHERE key=?', key).toArray()[0]?.value; }
  private setMeta(key: string, value: string): void { this.sql.exec('INSERT OR REPLACE INTO meta VALUES (?,?)', key, value); }
}
