import { env, runInDurableObject } from 'cloudflare:test';
import { beforeEach, expect, it } from 'vitest';
import type { Account } from '../src/account.js';
import { IDEM_WINDOW_MS } from '../src/account.js';
import { RETENTION } from '../src/retention.js';
import type { PruneRun, Retention } from '../src/retention.js';
import { glassTables } from '../src/glass-state.js';
import { mirrorTables } from '../src/mirror-state.js';
import { rowCounts } from './rows.js';

const DAY_MS = 86400_000;
const ACCOUNT_TABLES = ['boats', 'boat_permissions', 'workers', 'configured_workers', 'worker_nicknames', 'unservable', 'dispatches', 'reports', 'events', 'event_details',
  'idem', 'recoveries', 'claims', 'catch_context', 'messages', 'assistance_results', 'assistance_stops', 'files', ...glassTables, ...mirrorTables];
const STEADY_ROWS = 6000;

let account = 0;
let stub: DurableObjectStub<Account>;
beforeEach(() => { stub = env.ACCOUNTS.getByName(`retained-${++account}`); });

const iso = (at: number) => new Date(at).toISOString();
const inAccount = <T>(fn: (sql: SqlStorage, retention: Retention) => T) =>
  runInDurableObject(stub, (instance: Account, state) => fn(state.storage.sql, (instance as unknown as { retention: Retention }).retention));
const rows = (sql: SqlStorage, query: string, ...bindings: SqlStorageValue[]) => sql.exec(query, ...bindings).toArray();
const ids = (sql: SqlStorage, query: string, ...bindings: SqlStorageValue[]) => sql.exec<{ id: string }>(query, ...bindings).toArray().map((r) => r.id);
const total = (sql: SqlStorage) => ACCOUNT_TABLES.reduce((n, table) => n + sql.exec<{ n: number }>(`SELECT count(*) AS n FROM ${table}`).one().n, 0);

function pruneUntilSettled(retention: Retention, now: number): PruneRun[] {
  const runs: PruneRun[] = [];
  for (;;) {
    const run = retention.prune(now);
    runs.push(run);
    if (run.caughtUp) return runs;
  }
}

function addDispatch(sql: SqlStorage, id: string, state: string, at: number, extra: { parent?: string; reports?: number; events?: number } = {}) {
  sql.exec('INSERT INTO dispatches(id,data,state,parent) VALUES (?,?,?,?)', id, JSON.stringify({ id, brief: id, repo: 'repo', repoRemote: 'github.com/test/repo' }), state, extra.parent ?? null);
  for (let r = 0; r < (extra.reports ?? 2); r++) sql.exec('INSERT INTO reports(dispatch,data) VALUES (?,?)', id, JSON.stringify({ verb: 'working', note: `step ${r}`, at: iso(at) }));
  sql.exec('INSERT INTO claims VALUES (?,1,?)', id, 'hash');
  sql.exec('INSERT INTO messages(dispatch,text,received) VALUES (?,?,1)', id, 'hello');
  sql.exec('INSERT INTO dispatch_acks VALUES (?,?)', id, '{}');
  for (let e = 0; e < (extra.events ?? 0); e++) {
    sql.exec('INSERT INTO events(kind,dispatch,at) VALUES (?,?,?)', 'working', id, iso(at));
    sql.exec('INSERT INTO event_details VALUES (last_insert_rowid(),?)', 'note');
  }
}

function addRequest(sql: SqlStorage, id: string, state: string, expiresAt: number) {
  sql.exec('INSERT INTO human_requests VALUES (?,?)', id, JSON.stringify({ id, kind: 'message', state, at: iso(expiresAt), expiresAt: iso(expiresAt), text: id }));
}

function addAnswer(sql: SqlStorage, id: string, state: string, at: number) {
  sql.exec('INSERT INTO card_answers(id,card,source,data,state,at) VALUES (?,?,?,?,?,?)', id, 1, 'boat:north', JSON.stringify({ id, state, at: iso(at) }), state, iso(at));
}

it('keeps what the boat and glass still read and drops the rest', async () => {
  const now = Date.now();
  await inAccount((sql, retention) => {
    addDispatch(sql, 'open-parent', 'active', now - 40 * DAY_MS);
    addDispatch(sql, 'queued-old', 'queued', now - 40 * DAY_MS);
    addDispatch(sql, 'helper-of-open-parent', 'done', now - 40 * DAY_MS, { parent: 'open-parent' });
    addDispatch(sql, 'finished-parent', 'done', now - 40 * DAY_MS);
    addDispatch(sql, 'open-helper', 'active', now - 40 * DAY_MS, { parent: 'finished-parent' });
    for (let i = 0; i < 260; i++) addDispatch(sql, `finished-${i}`, i % 10 ? 'done' : 'cancelled', now - DAY_MS);
    sql.exec("INSERT INTO files(id,dispatch,name,size,hash,ready) VALUES ('evidence','finished-0','log.txt',3,'h',1)");
    for (let i = 0; i < 1700; i++) sql.exec('INSERT INTO events(kind,at) VALUES (?,?)', 'working', iso(now - (i < 100 ? 10 * DAY_MS : 0)));
    sql.exec("INSERT INTO event_details SELECT seq,'note' FROM events");
    addRequest(sql, 'open', 'queued', now + DAY_MS);
    addRequest(sql, 'expired-long-ago', 'expired', now - 8 * DAY_MS);
    addRequest(sql, 'fulfilled-long-ago', 'fulfilled', now - 8 * DAY_MS);
    addRequest(sql, 'expired-yesterday', 'expired', now - DAY_MS);
    addAnswer(sql, 'pending-old', 'pending', now - 8 * DAY_MS);
    addAnswer(sql, 'applied-old', 'applied', now - 8 * DAY_MS);
    addAnswer(sql, 'applied-recent', 'applied', now - DAY_MS);
    sql.exec("INSERT INTO idem(actor,key,fingerprint,result,at) VALUES ('boat:x','stale','f','{}',?),('boat:x','untimed','f','{}',NULL)", now - IDEM_WINDOW_MS - 1);
    sql.exec("UPDATE idem SET at=NULL WHERE key='untimed'");
    sql.exec("INSERT INTO idem(actor,key,fingerprint,result,at) VALUES ('boat:x','fresh','f','{}',?)", now);

    pruneUntilSettled(retention, now);

    const dispatches = ids(sql, 'SELECT id FROM dispatches');
    expect(dispatches).toEqual(expect.arrayContaining(['open-parent', 'queued-old', 'helper-of-open-parent', 'finished-parent', 'open-helper', 'finished-259']));
    expect(dispatches).not.toContain('finished-0');
    expect(dispatches.length).toBeLessThanOrEqual(RETENTION.dispatchesKept + 5);
    for (const table of ['reports', 'claims', 'messages', 'files']) expect(rows(sql, `SELECT 1 FROM ${table} WHERE dispatch='finished-0'`), table).toEqual([]);
    expect(rows(sql, "SELECT 1 FROM dispatch_acks WHERE id='finished-0'")).toEqual([]);
    expect(rows(sql, "SELECT 1 FROM reports WHERE dispatch='finished-259'")).toHaveLength(2);

    const events = sql.exec<{ n: number; oldest: string }>('SELECT count(*) AS n, min(at) AS oldest FROM events').one();
    expect(events.n).toBe(RETENTION.eventsMax);
    expect(Date.parse(events.oldest)).toBeGreaterThan(now - RETENTION.eventsMs);
    expect(sql.exec<{ n: number }>('SELECT count(*) AS n FROM event_details').one().n).toBe(RETENTION.eventsMax);

    expect(ids(sql, 'SELECT id FROM human_requests ORDER BY id')).toEqual(['expired-yesterday', 'open']);
    expect(ids(sql, 'SELECT id FROM card_answers ORDER BY id')).toEqual(['applied-recent', 'pending-old']);
    expect(rows(sql, 'SELECT key FROM idem')).toEqual([{ key: 'fresh' }]);
  });
});

it('takes a pruned dispatch’s files off the stored file bytes', async () => {
  await inAccount((sql, retention) => {
    for (let i = 0; i <= RETENTION.dispatchesKept; i++) addDispatch(sql, `finished-${i}`, 'done', Date.now());
    sql.exec("INSERT INTO files(id,dispatch,name,size,hash,ready) VALUES ('evidence','finished-0','log.txt',30,'h',1)");
    sql.exec("INSERT INTO meta VALUES ('file-bytes','100')");
    retention.prune(Date.now());
    expect(ids(sql, "SELECT id FROM dispatches WHERE id='finished-0'")).toEqual([]);
    expect(rows(sql, "SELECT value FROM meta WHERE key='file-bytes'")).toEqual([{ value: '70' }]);
  });
});

it('keeps the newest reports of a long-running dispatch', async () => {
  await inAccount((sql, retention) => {
    addDispatch(sql, 'long', 'active', Date.now(), { reports: RETENTION.reportsPerDispatch + 12 });
    retention.trimReports('long');
    const notes = sql.exec<{ note: string }>("SELECT json_extract(data,'$.note') AS note FROM reports WHERE dispatch='long' ORDER BY seq").toArray().map((r) => r.note);
    expect(notes).toHaveLength(RETENTION.reportsPerDispatch);
    expect(notes[0]).toBe('step 12');
    expect(notes.at(-1)).toBe(`step ${RETENTION.reportsPerDispatch + 11}`);
  });
});

it('forgets traps unseen for a day, with their names and details, unless one still holds a job', async () => {
  const now = Date.now();
  await inAccount((sql, retention) => {
    const addWorker = (id: string, seen: number) => {
      sql.exec("INSERT INTO workers VALUES (?,'boat-1','github.com/test/repo',?)", id, seen);
      sql.exec("INSERT INTO worker_nicknames VALUES (?,'repo')", id);
      sql.exec("INSERT INTO worker_details VALUES (?,'{}')", id);
    };
    addWorker('signed-on', now - 60_000);
    addWorker('left-hours-ago', now - RETENTION.departedWorkerMs + 3_600_000);
    addWorker('left-last-week', now - 7 * DAY_MS);
    addWorker('holds-a-job', now - 7 * DAY_MS);
    addDispatch(sql, 'open', 'active', now);
    sql.exec("UPDATE dispatches SET worker='holds-a-job' WHERE id='open'");
    sql.exec("INSERT INTO configured_workers VALUES ('desktop-gone','boat-1','{}',?),('desktop-on','boat-1','{}',?)", now - 2 * DAY_MS, now);

    expect(pruneUntilSettled(retention, now).reduce((n, run) => n + run.workers, 0)).toBe(2);

    expect(ids(sql, 'SELECT id FROM workers ORDER BY id')).toEqual(['holds-a-job', 'left-hours-ago', 'signed-on']);
    expect(ids(sql, 'SELECT id FROM configured_workers')).toEqual(['desktop-on']);
    expect(rows(sql, "SELECT 1 FROM worker_nicknames WHERE worker='left-last-week'")).toEqual([]);
    expect(rows(sql, "SELECT 1 FROM worker_details WHERE id IN ('left-last-week','desktop-gone')")).toEqual([]);
    expect(rows(sql, "SELECT 1 FROM worker_details WHERE id='signed-on'")).toHaveLength(1);
  });
});

it('holds a busy account steady through a month of hourly pruning', async () => {
  const start = Date.now() - 30 * DAY_MS;
  const dayStart = (day: number) => start + day * DAY_MS;
  const busyDay = (sql: SqlStorage, day: number) => {
    for (let i = 0; i < 30; i++) addDispatch(sql, `d${day}-${i}`, 'done', dayStart(day), { reports: 8, events: 15 });
    for (let i = 0; i < 10; i++) addRequest(sql, `r${day}-${i}`, 'expired', dayStart(day));
    for (let i = 0; i < 40; i++) addAnswer(sql, `a${day}-${i}`, 'applied', dayStart(day));
    for (let i = 0; i < 1000; i++) sql.exec('INSERT INTO idem(actor,key,fingerprint,result,at) VALUES (?,?,?,?,?)', 'boat:x', `k${day}-${i}`, 'f', '{}', dayStart(day));
  };
  const pruneDay = (retention: Retention, day: number) => {
    for (let pass = 0; pass < DAY_MS / RETENTION.pruneEveryMs; pass++) retention.prune(dayStart(day) + pass * RETENTION.pruneEveryMs);
  };
  const peak = await inAccount((sql, retention) => {
    let highest = 0;
    for (let day = 0; day < 29; day++) {
      busyDay(sql, day);
      pruneDay(retention, day);
      highest = Math.max(highest, total(sql));
    }
    busyDay(sql, 29);
    return highest;
  });
  const lastDay = await rowCounts(stub, () => inAccount((_sql, retention) => pruneDay(retention, 29)));
  const settled = await inAccount(total);
  expect(Math.max(peak, settled)).toBeLessThan(STEADY_ROWS);
  expect(lastDay.read).toBeLessThan(25_000);
  console.log(JSON.stringify({ peak: Math.max(peak, settled), prunedDay: { read: lastDay.read, written: lastDay.written } }));
}, 120_000);

it('clears a backlog several hours deep over successive hourly runs, each under its read cap', async () => {
  const now = Date.now();
  await inAccount((sql) => {
    for (let i = 0; i < 400; i++) addDispatch(sql, `stale-${i}`, 'done', now - 10 * DAY_MS, { events: 10 });
    for (let i = 0; i < 2000; i++) addAnswer(sql, `stale-${i}`, 'applied', now - 10 * DAY_MS);
    for (let i = 0; i < 20_000; i++) sql.exec('INSERT INTO idem(actor,key,fingerprint,result,at) VALUES (?,?,?,?,?)', 'boat:x', `stale-${i}`, 'f', '{}', now - IDEM_WINDOW_MS - 1);
  });
  const runs: Array<PruneRun & { measured: number }> = [];
  for (let hour = 0; hour < 24 && !runs.at(-1)?.caughtUp; hour++) {
    let run: PruneRun | undefined;
    const counted = await rowCounts(stub, () => inAccount((_sql, retention) => { run = retention.pruneWhenDue(now + hour * RETENTION.pruneEveryMs); }));
    runs.push({ ...run!, measured: counted.read });
  }
  console.log(JSON.stringify(runs.map(({ passes, read, measured, caughtUp }) => ({ passes, read, measured, caughtUp }))));
  expect(runs.length).toBeGreaterThanOrEqual(3);
  expect(runs.at(-1)!.caughtUp).toBe(true);
  for (const run of runs.slice(0, -1)) expect(run.read).toBeGreaterThanOrEqual(RETENTION.readsPerRun);
  for (const run of runs) expect(run.measured).toBeLessThanOrEqual(RETENTION.readsPerRun * 1.5);
  await inAccount((sql) => {
    expect(rows(sql, 'SELECT 1 FROM idem')).toEqual([]);
    expect(rows(sql, 'SELECT 1 FROM card_answers')).toEqual([]);
    expect(ids(sql, 'SELECT id FROM dispatches')).toHaveLength(RETENTION.dispatchesKept);
    expect(rows(sql, 'SELECT 1 FROM events')).toEqual([]);
  });
}, 120_000);

it('skips a run when nothing prunable was written since a run that caught up', async () => {
  const hour = RETENTION.pruneEveryMs, now = Date.now();
  await inAccount((sql) => { for (let i = 0; i < 300; i++) addDispatch(sql, `kept-${i}`, 'done', now); });
  const first = await inAccount((_sql, retention) => retention.pruneWhenDue(now + hour));
  expect(first?.caughtUp).toBe(true);
  let skipped: PruneRun | undefined;
  const idle = await rowCounts(stub, () => inAccount((_sql, retention) => { skipped = retention.pruneWhenDue(now + 2 * hour); }));
  expect(skipped).toBeUndefined();
  expect(idle).toEqual({ read: 0, written: 0, heaviest: [] });
  const resumed = await inAccount((_sql, retention) => { retention.noteWrite(); return retention.pruneWhenDue(now + 3 * hour); });
  expect(resumed?.passes).toBe(1);
});

it('costs a few rows when there is nothing to prune, and a bounded batch when there is', async () => {
  const now = Date.now();
  await inAccount((sql) => {
    for (let i = 0; i < 300; i++) addDispatch(sql, `kept-${i}`, 'done', now, { events: 4 });
  });
  await inAccount((_sql, retention) => pruneUntilSettled(retention, now));
  const idle = await rowCounts(stub, () => inAccount((_sql, retention) => retention.prune(now)));
  expect(idle.read, idle.heaviest.map((h) => `${h.read}: ${h.query}`).join('\n')).toBeLessThanOrEqual(25);
  expect(idle.written).toBe(0);

  await inAccount((sql) => {
    for (let i = 0; i < 300; i++) addDispatch(sql, `more-${i}`, 'done', now - 10 * DAY_MS, { events: 4 });
    for (let i = 0; i < 300; i++) addRequest(sql, `old-${i}`, 'expired', now - 10 * DAY_MS);
    for (let i = 0; i < 300; i++) addAnswer(sql, `old-${i}`, 'applied', now - 10 * DAY_MS);
    for (let i = 0; i < 300; i++) sql.exec('INSERT INTO idem(actor,key,fingerprint,result,at) VALUES (?,?,?,?,?)', 'boat:x', `old-${i}`, 'f', '{}', now - IDEM_WINDOW_MS - 1);
  });
  const before = await inAccount(total);
  const full = await rowCounts(stub, () => inAccount((_sql, retention) => retention.prune(now)));
  const deleted = before - await inAccount(total);
  expect(deleted).toBeGreaterThan(0);
  expect(full.read, full.heaviest.map((h) => `${h.read}: ${h.query}`).join('\n')).toBeLessThanOrEqual(6 * deleted);
  expect(full.written).toBeLessThanOrEqual(4 * deleted);
  console.log(JSON.stringify({ idle: { read: idle.read, written: idle.written }, full: { deleted, read: full.read, written: full.written } }));
});
