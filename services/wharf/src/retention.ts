const DAY_MS = 86400_000;

export const RETENTION = {
  eventsMs: 7 * DAY_MS,
  eventsMax: 1000,
  dispatchesKept: 150,
  reportsPerDispatch: 50,
  closedRequestsMs: 7 * DAY_MS,
  settledAnswersMs: 7 * DAY_MS,
  departedWorkerMs: DAY_MS,
  pruneEveryMs: 60 * 60_000,
  readsPerRun: 10_000,
  rowsPerPass: 200,
  dispatchesPerPass: 25,
} as const;

export type PrunedRows = { events: number; dispatches: number; requests: number; answers: number; idempotency: number; workers: number };
export type PruneRun = PrunedRows & { passes: number; read: number; caughtUp: boolean };

const WORKER_TABLES: ReadonlyArray<'workers' | 'configured_workers'> = ['workers', 'configured_workers'];

const RECORDS_OF_A_DISPATCH: ReadonlyArray<string> = [
  'DELETE FROM reports WHERE dispatch=?',
  'DELETE FROM claims WHERE dispatch=?',
  'DELETE FROM catch_context WHERE dispatch=?',
  'DELETE FROM unservable WHERE dispatch=?',
  'DELETE FROM recoveries WHERE dispatch=?',
  'DELETE FROM messages WHERE dispatch=?',
  'DELETE FROM dispatch_acks WHERE id=?',
  'DELETE FROM assistance_results WHERE child=?',
  'DELETE FROM assistance_stops WHERE child=?',
  'DELETE FROM files WHERE dispatch=?',
  'DELETE FROM dispatches WHERE id=?',
];

export type StoredFile = { id: string; size: number };
type RetentionHooks = { dropFiles: (files: StoredFile[]) => void; idempotencyWindowMs: number };

export class Retention {
  private prunedAt: number | undefined;
  private read = 0;
  private caughtUp = false;
  private writtenSinceRun = true;
  constructor(private sql: SqlStorage, private hooks: RetentionHooks) {}

  noteWrite(): void { this.writtenSinceRun = true; }

  pruneWhenDue(now: number): PruneRun | undefined {
    if (this.caughtUp && !this.writtenSinceRun) return undefined;
    this.prunedAt ??= Number(this.sql.exec<{ value: string }>("SELECT value FROM meta WHERE key='pruned-at'").toArray()[0]?.value ?? 0);
    if (now - this.prunedAt < RETENTION.pruneEveryMs) return undefined;
    this.prunedAt = now;
    this.sql.exec("INSERT OR REPLACE INTO meta VALUES ('pruned-at',?)", String(now));
    this.writtenSinceRun = false;
    const run = this.prune(now);
    this.caughtUp = run.caughtUp;
    return run;
  }

  prune(now: number): PruneRun {
    this.read = 0;
    const run: PruneRun = { events: 0, dispatches: 0, requests: 0, answers: 0, idempotency: 0, workers: 0, passes: 0, read: 0, caughtUp: false };
    while (!run.caughtUp && this.read < RETENTION.readsPerRun) {
      const pass = this.pass(now);
      for (const table of Object.keys(pass) as Array<keyof PrunedRows>) run[table] += pass[table];
      run.passes += 1;
      run.caughtUp = Object.values(pass).every((n) => n === 0);
    }
    run.read = this.read;
    return run;
  }

  trimReports(dispatch: string): void {
    const oldestKept = this.sql.exec<{ seq: number }>('SELECT seq FROM reports WHERE dispatch=? ORDER BY seq DESC LIMIT 1 OFFSET ?', dispatch, RETENTION.reportsPerDispatch - 1).toArray()[0];
    if (oldestKept) this.sql.exec('DELETE FROM reports WHERE dispatch=? AND seq<?', dispatch, oldestKept.seq);
  }

  private pass(now: number): PrunedRows {
    return {
      events: this.pruneEvents(now),
      dispatches: this.pruneDispatches(),
      requests: this.pruneClosedRequests(now),
      answers: this.pruneSettledAnswers(now),
      idempotency: this.pruneIdempotency(now),
      workers: this.pruneDepartedWorkers(now),
    };
  }

  private exec<T extends Record<string, SqlStorageValue>>(query: string, ...bindings: SqlStorageValue[]): T[] {
    const cursor = this.sql.exec<T>(query, ...bindings);
    const rows = cursor.toArray();
    this.read += cursor.rowsRead;
    return rows;
  }

  private pruneEvents(now: number): number {
    const oldest = this.exec<{ seq: number; at: string }>('SELECT seq,at FROM events ORDER BY seq LIMIT 1')[0];
    if (!oldest) return 0;
    const newest = this.exec<{ seq: number }>('SELECT max(seq) AS seq FROM events')[0]!.seq;
    const firstKeptSeq = newest - RETENTION.eventsMax + 1;
    const keptSince = new Date(now - RETENTION.eventsMs).toISOString();
    if (oldest.seq >= firstKeptSeq && oldest.at >= keptSince) return 0;
    const deleted = this.exec('DELETE FROM events WHERE seq IN (SELECT seq FROM events ORDER BY seq LIMIT ?) AND (seq<? OR at<?) RETURNING seq', RETENTION.rowsPerPass, firstKeptSeq, keptSince).length;
    const remaining = this.exec<{ seq: number | null }>('SELECT min(seq) AS seq FROM events')[0]!.seq ?? newest + 1;
    this.exec('DELETE FROM event_details WHERE seq<?', remaining);
    return deleted;
  }

  private pruneDispatches(): number {
    const newest = this.exec<{ rowid: number | null }>('SELECT max(rowid) AS rowid FROM dispatches')[0]!.rowid ?? 0;
    const prunable = this.exec<{ id: string }>(`SELECT d.id FROM dispatches d NOT INDEXED WHERE d.rowid<=? AND d.state IN ('done','cancelled')
      AND NOT EXISTS (SELECT 1 FROM dispatches p WHERE p.id=d.parent AND p.state IN ('queued','active'))
      AND NOT EXISTS (SELECT 1 FROM dispatches c WHERE c.parent=d.id AND c.state IN ('queued','active')) ORDER BY d.rowid LIMIT ?`,
    newest - RETENTION.dispatchesKept, RETENTION.dispatchesPerPass);
    for (const { id } of prunable) {
      const files = this.exec<StoredFile>('SELECT id,size FROM files WHERE dispatch=?', id);
      for (const statement of RECORDS_OF_A_DISPATCH) this.exec(statement, id);
      if (files.length) this.hooks.dropFiles(files);
    }
    return prunable.length;
  }

  private pruneClosedRequests(now: number): number {
    return this.exec(`DELETE FROM human_requests WHERE id IN (SELECT id FROM human_requests
      WHERE json_extract(data,'$.state') IN ('fulfilled','expired') AND json_extract(data,'$.expiresAt')<? LIMIT ?) RETURNING id`,
    new Date(now - RETENTION.closedRequestsMs).toISOString(), RETENTION.rowsPerPass).length;
  }

  private pruneSettledAnswers(now: number): number {
    return this.exec("DELETE FROM card_answers WHERE id IN (SELECT id FROM card_answers WHERE state IN ('applied','refused','expired') AND at<? LIMIT ?) RETURNING id",
      new Date(now - RETENTION.settledAnswersMs).toISOString(), RETENTION.rowsPerPass).length;
  }

  private pruneIdempotency(now: number): number {
    const expiredBefore = now - this.hooks.idempotencyWindowMs;
    const oldest = this.exec<{ at: number | null }>('SELECT at FROM idem ORDER BY rowid LIMIT 1')[0];
    if (!oldest || (oldest.at !== null && oldest.at > expiredBefore)) return 0;
    return this.exec('DELETE FROM idem WHERE rowid IN (SELECT rowid FROM idem ORDER BY rowid LIMIT ?) AND (at IS NULL OR at<=?) RETURNING key',
      RETENTION.rowsPerPass, expiredBefore).length;
  }

  private pruneDepartedWorkers(now: number): number {
    const lastSeenBefore = now - RETENTION.departedWorkerMs;
    const departed = WORKER_TABLES.flatMap((table) => this.exec<{ id: string }>(`DELETE FROM ${table} WHERE id IN (SELECT w.id FROM ${table} w WHERE w.seen<?
      AND NOT EXISTS (SELECT 1 FROM dispatches d WHERE d.worker=w.id AND d.state='active') LIMIT ?) RETURNING id`, lastSeenBefore, RETENTION.rowsPerPass));
    for (const { id } of departed) {
      this.exec('DELETE FROM worker_nicknames WHERE worker=?', id);
      this.exec('DELETE FROM worker_details WHERE id=?', id);
    }
    return departed.length;
  }
}
