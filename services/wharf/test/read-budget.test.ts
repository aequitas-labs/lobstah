import { env, SELF, runInDurableObject } from 'cloudflare:test';
import { beforeAll, expect, it } from 'vitest';
import type { Account } from '../src/account.js';
import { WHARF_SOCKET_PROTOCOL, encodeFrame } from '../../../packages/core/src/wharf-socket.js';
import { authFixtures } from './auth-fixture.js';
import { rowCounts, statementsRun } from './rows.js';

const ACCOUNT = 'b';
const HELM = 'test-helm-b';
const RENEWAL_READS = 35;
const HOT_CALL_READS = 100;
const CARD_PROJECTION_READS = 150;
const PAGE_READS = 1500;
const GROWTH_READS = 25;
const BASELINE = { dispatches: 250, answers: 300, requests: 250, threads: 60, events: 400, idem: 300, documents: 150, cards: 250 };
const LARGE = { dispatches: 1500, answers: 10_000, requests: 1000, threads: 500, events: 6000, idem: 3000, documents: 500, cards: 1500 };

let sequence = 0;
const stub = () => env.ACCOUNTS.getByName(ACCOUNT);
const api = (path: string, body?: unknown, token = HELM) => SELF.fetch(`https://state.test/v1/accounts/${ACCOUNT}/${path}`, {
  method: body === undefined ? 'GET' : 'POST', headers: { Authorization: `Bearer ${token}`, 'Idempotency-Key': `budget-${++sequence}`, 'X-Lobstah-Helm': 'helm' },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});
const gzip = async (text: string) => new Uint8Array(await new Response(new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer());

async function grow(to: typeof LARGE) {
  await runInDurableObject(stub(), (_instance: Account, state) => {
    const sql = state.storage.sql;
    const count = (table: string) => sql.exec<{ n: number }>(`SELECT count(*) AS n FROM ${table}`).one().n;
    const long = new Date(Date.now() - 30 * 86400_000).toISOString();
    for (let i = count("dispatches WHERE id LIKE 'old-%'"); i < to.dispatches; i++) {
      const id = `old-${i}`;
      sql.exec("INSERT INTO dispatches(id,data,state) VALUES (?,?,'done')", id, JSON.stringify({ id, brief: `landed ${i}`, repo: 'repo', repoRemote: 'github.com/test/repo', grounds: 'harbor' }));
      sql.exec('INSERT INTO reports(dispatch,data) VALUES (?,?)', id, JSON.stringify({ verb: 'working', note: 'on it', at: long }));
      sql.exec('INSERT INTO reports(dispatch,data) VALUES (?,?)', id, JSON.stringify({ verb: 'done', note: 'landed', at: long }));
    }
    for (let i = count('card_answers'); i < to.answers; i++) {
      sql.exec('INSERT INTO card_answers(id,card,source,data,state,at) VALUES (?,?,?,?,?,?)', `answer-${i}`, i, 'boat:gone', JSON.stringify({ id: `answer-${i}`, state: 'applied', at: long, revision: 1 }), 'applied', long);
    }
    for (let i = count('human_requests'); i < to.requests; i++) {
      sql.exec('INSERT INTO human_requests VALUES (?,?)', `request-${i}`, JSON.stringify({ id: `request-${i}`, kind: 'message', state: 'expired', at: long, expiresAt: long, text: 'old' }));
    }
    for (let i = count('helm_threads'); i < to.threads; i++) {
      sql.exec('INSERT INTO helm_threads VALUES (?,?)', `thread-${i}`, JSON.stringify({ id: `thread-${i}`, grounds: 'harbor', kind: 'thread', title: 'old', state: 'resolved', updatedAt: long, rounds: [], notes: { decided: [], open: [] } }));
    }
    for (let i = count("events WHERE kind='old'"); i < to.events; i++) {
      sql.exec("INSERT INTO events(kind,dispatch,at) VALUES ('old',NULL,?)", long);
      sql.exec('INSERT INTO event_details VALUES (last_insert_rowid(),?)', 'old note');
    }
    for (let i = count("idem WHERE actor='boat:gone'"); i < to.idem; i++) {
      sql.exec("INSERT INTO idem(actor,key,fingerprint,result,at) VALUES ('boat:gone',?,'f','{}',?)", `old-${i}`, Date.now());
    }
    for (let i = count('documents'); i < to.documents; i++) {
      sql.exec('INSERT INTO documents VALUES (?,?)', `doc-${i}`, JSON.stringify({ id: `doc-${i}`, title: 'old', kind: 'report', options: [], attachments: [], published: true, withdrawn: true, at: long, author: 'person:b' }));
    }
    for (let i = count("cards WHERE source='boat:gone'"); i < to.cards; i++) {
      sql.exec("INSERT INTO cards(source,family,key,data) VALUES ('boat:gone','review',?,?)", `card-${i}`,
        JSON.stringify({ id: `c${i}`, family: 'review', key: `card-${i}`, source: 'boat:gone', title: 'old', stateHash: 'h', sourceAt: long, observedAt: long, revision: 1, links: [], actions: [], terminal: { state: 'resolved', at: long } }));
    }
  });
  await runInDurableObject(stub(), (instance: Account, state) => {
    const { cards, cardChanges } = instance as unknown as { cards: { project(now: number): unknown }; cardChanges: { projectEverything(): void } };
    cardChanges.projectEverything();
    cards.project(Date.now());
    state.storage.sql.exec("UPDATE cards SET data=json_set(data,'$.terminal.at',?) WHERE source='wharf' AND json_extract(data,'$.terminal.state')='resolved'", new Date(Date.now() - 30 * 86400_000).toISOString());
    cardChanges.projectEverything();
    cards.project(Date.now());
  });
  await runInDurableObject(stub(), (instance: Account) => (instance as unknown as { budgets: Map<string, unknown> }).budgets.clear());
}

type Socket = { send(message: unknown): void; round(message: unknown, reply: string): Promise<void> };
let boat: { id: string; token: string };
let socket: Socket;
let dispatchToken: string;

beforeAll(async () => {
  await authFixtures();
  expect((await api('helm/take', { session: 'helm', grounds: 'harbor' })).status).toBe(200);
  const issued = JSON.parse(await stub().handle(JSON.stringify({ account: ACCOUNT, helm: true, personId: ACCOUNT, token: HELM, method: 'POST', path: 'boats', key: 'budget-boat',
    body: { name: 'budget', permissions: ['work', 'read', 'mirror', 'attention'] } }))) as { value: { id: string; token: string } };
  boat = issued.value;
  expect((await api('workers/sign-on', { worker: 'w1', repo: 'repo', repoRemote: 'github.com/test/repo' }, boat.token)).status).toBe(200);
  expect((await api('dispatches', { id: 'live', repo: 'repo', repoRemote: 'github.com/test/repo', brief: 'stay open', grounds: 'harbor' })).status).toBe(200);
  dispatchToken = (await (await api('claims', { worker: 'w1' }, boat.token)).json<{ token: string }>()).token;
  const opened = await SELF.fetch(`https://state.test/v1/accounts/${ACCOUNT}/wake`, { headers: { Upgrade: 'websocket', Authorization: `Bearer ${boat.token}`, 'Sec-WebSocket-Protocol': WHARF_SOCKET_PROTOCOL } });
  const ws = opened.webSocket!; ws.accept();
  const received: string[] = [];
  ws.addEventListener('message', (e) => received.push(String(e.data)));
  socket = {
    send: (message) => ws.send(message instanceof Uint8Array ? message : JSON.stringify(message)),
    round: async (message, reply) => {
      const from = received.length;
      ws.send(JSON.stringify(message));
      for (let i = 0; i < 300 && !received.slice(from).some((m) => m.includes(`"t":"${reply}"`)); i++) await new Promise((r) => setTimeout(r, 10));
    },
  };
});

const ownBoat = () => socket.round({ t: 'command', id: `own-${++sequence}`, method: 'GET', path: '_boat' }, 'result');
const newestCursor = () => runInDurableObject(stub(), (_instance: Account, state) => {
  const sql = state.storage.sql;
  return `${sql.exec<{ value: string }>("SELECT value FROM meta WHERE key='generation'").one().value}.${sql.exec<{ seq: number }>('SELECT max(seq) AS seq FROM events').one().seq}`;
});
type Calls = Array<[string, () => Promise<unknown>]>;
const renewals: Calls = [
  ['POST workers/renew', () => api('workers/renew', { worker: 'w1' }, boat.token)],
  ['POST dispatches/live/heartbeat', () => api('dispatches/live/heartbeat', {}, dispatchToken)],
  ['POST helm/renew', () => api('helm/renew', { grounds: 'harbor' })],
];
const hotCalls: Calls = [
  ['GET _boat', () => api('_boat', undefined, boat.token)],
  ['GET cards/answers', () => api('cards/answers', undefined, boat.token)],
  ['GET dispatches/live/messages', () => api('dispatches/live/messages', undefined, dispatchToken)],
  ['POST claims with nothing queued', () => api('claims', { worker: 'w1' }, boat.token)],
  ['POST cards from the boat', () => api('cards', { cards: [] }, boat.token)],
  ['POST helm/take from the Mac mirror', () => api('helm/take', { session: 'mac', grounds: 'dock', mirror: true }, boat.token)],
  ['GET events from the newest cursor', async () => SELF.fetch(`https://state.test/v1/accounts/${ACCOUNT}/events?after=${await newestCursor()}`, { headers: { Authorization: `Bearer ${HELM}`, 'X-Lobstah-Helm': 'helm' } })],
  ['socket resume', () => socket.round({ t: 'resume' }, 'hello')],
  ['socket command', ownBoat],
  ['socket snapshot frame', async () => {
    socket.send(encodeFrame({ t: 'snapshot', boat: boat.id, name: '', at: '', etag: '' }, await gzip(JSON.stringify({ attention: [] }))));
    await ownBoat();
  }],
  ['socket attention list', async () => {
    socket.send({ t: 'attention', attention: [] });
    await ownBoat();
  }],
];
const cardProjections: Calls = [
  ['POST dispatches/live/report', () => api('dispatches/live/report', { verb: 'working', note: 'still going' }, dispatchToken)],
  ['POST dispatches', () => api('dispatches', { id: `queued-${++sequence}`, repo: 'repo', repoRemote: 'github.com/test/elsewhere', brief: 'wait', grounds: 'harbor' })],
  ['alarm', () => runInDurableObject(stub(), (instance: Account) => instance.alarm())],
];
const pageReads: Calls = [
  ['GET glass', () => api('glass')],
  ['GET cards', () => api('cards')],
  ['GET threads', () => api('threads')],
  ['GET dispatches', () => api('dispatches')],
  ['GET dispatches/live/detail', () => api('dispatches/live/detail')],
  ['GET documents', () => api('documents')],
];
const BUDGETS: Array<[Calls, number]> = [[renewals, RENEWAL_READS], [hotCalls, HOT_CALL_READS], [cardProjections, CARD_PROJECTION_READS], [pageReads, PAGE_READS]];

async function readsPerCall(calls: Calls): Promise<Map<string, { read: number; heaviest: string }>> {
  const reads = new Map<string, { read: number; heaviest: string }>();
  for (const [name, call] of calls) {
    await call();
    const counted = await rowCounts(stub(), call);
    reads.set(name, { read: counted.read, heaviest: counted.heaviest.map((h) => `${h.read} rows: ${h.query.slice(0, 160)}`).join('\n') });
  }
  return reads;
}

async function readsOfEveryCall() {
  const groups = [];
  for (const [calls] of BUDGETS) groups.push(await readsPerCall(calls));
  return groups;
}

it('keeps every hot call, card projection and page read to a fixed number of rows as the account grows well past 10k rows', async () => {
  await grow(BASELINE);
  const baseline = await readsOfEveryCall();
  await grow(LARGE);
  const large = await readsOfEveryCall();
  const rows = await runInDurableObject(stub(), (_instance: Account, state) => state.storage.sql.exec<{ name: string }>("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'").toArray()
    .reduce((n, { name }) => n + state.storage.sql.exec<{ n: number }>(`SELECT count(*) AS n FROM "${name}"`).one().n, 0));
  expect(rows).toBeGreaterThan(30_000);
  console.log(JSON.stringify({ rows, reads: Object.fromEntries(large.flatMap((group, g) => [...group].map(([name, { read }]) => [name, { baseline: baseline[g]!.get(name)!.read, large: read }]))) }));
  BUDGETS.forEach(([, budget], g) => {
    for (const [name, { read, heaviest }] of large[g]!) {
      const before = baseline[g]!.get(name)!.read;
      expect(read, `${name} read ${read} rows on an account of ${rows} rows:\n${heaviest}`).toBeLessThanOrEqual(budget);
      expect(read - before, `${name} grew from ${before} to ${read} rows:\n${heaviest}`).toBeLessThanOrEqual(GROWTH_READS);
    }
  });
}, 240_000);

it('reads no more rows per call for traps that came and went, and forgets them within a day', async () => {
  const departedTraps = 400, departedDesktopTraps = 40;
  const expectNoGrowth = (before: Map<string, { read: number }>, after: Map<string, { read: number; heaviest: string }>) => {
    for (const [name, { read, heaviest }] of after) expect(read - before.get(name)!.read, `${name} grew from ${before.get(name)!.read} to ${read} rows:\n${heaviest}`).toBeLessThanOrEqual(GROWTH_READS);
  };
  const projections: Calls = [...cardProjections, ['GET glass', () => api('glass')]];
  const renewalsBefore = await readsPerCall(renewals);
  const projectionsBefore = await readsPerCall(projections);
  await runInDurableObject(stub(), (_instance: Account, state) => {
    const sql = state.storage.sql, now = Date.now();
    for (let i = 0; i < departedTraps; i++) {
      sql.exec("INSERT INTO workers VALUES (?,?,'github.com/test/repo',?)", `departed-${i}`, boat.id, now - 86400_000 * (2 + i % 20));
      sql.exec("INSERT INTO worker_nicknames VALUES (?,'repo')", `departed-${i}`);
    }
    for (let i = 0; i < departedDesktopTraps; i++) sql.exec("INSERT INTO configured_workers VALUES (?,?,'{}',?)", `departed-desktop-${i}`, boat.id, now - 2 * 86400_000);
  });
  expectNoGrowth(renewalsBefore, await readsPerCall(renewals));
  await runInDurableObject(stub(), (instance: Account) => {
    const retention = (instance as unknown as { retention: { prune(now: number): { caughtUp: boolean; workers: number } } }).retention;
    let forgotten = 0;
    for (let caughtUp = false; !caughtUp;) { const run = retention.prune(Date.now()); forgotten += run.workers; caughtUp = run.caughtUp; }
    expect(forgotten).toBe(departedTraps + departedDesktopTraps);
  });
  expectNoGrowth(projectionsBefore, await readsPerCall(projections));
});

it('prunes after a write, then starts no pruning run while only keepalives arrive', async () => {
  type Pruning = { prunedAt: number; noteWrite(): void; pruneWhenDue(now: number): { caughtUp: boolean } | undefined };
  const retention = (instance: Account) => (instance as unknown as { retention: Pruning }).retention;
  const pruneDue = () => runInDurableObject(stub(), (instance: Account) => { retention(instance).prunedAt = 0; });
  const pruned = (queries: string[]) => queries.some((q) => q.startsWith('SELECT at FROM idem ORDER BY rowid'));
  await runInDurableObject(stub(), (instance: Account) => {
    for (let caughtUp = false; !caughtUp;) {
      retention(instance).prunedAt = 0; retention(instance).noteWrite();
      caughtUp = retention(instance).pruneWhenDue(Date.now())!.caughtUp;
    }
  });
  await pruneDue();
  expect(pruned(await statementsRun(stub(), () => api('dispatches', { id: `prune-${++sequence}`, repo: 'repo', repoRemote: 'github.com/test/elsewhere', brief: 'wait', grounds: 'harbor' })))).toBe(true);
  await pruneDue();
  const keepalive = await statementsRun(stub(), () => api('workers/renew', { worker: 'w1' }, boat.token));
  expect(pruned(keepalive)).toBe(false);
  expect(keepalive.some((q) => q.includes('ORDER BY rowid DESC LIMIT 1 OFFSET'))).toBe(false);
});

it('checks the storage cap without reading a row', async () => {
  const checked = await rowCounts(stub(), () => runInDurableObject(stub(), (instance: Account) => (instance as unknown as { capacity(): void }).capacity()));
  expect(checked).toEqual({ read: 0, written: 0, heaviest: [] });
});

it('keeps a running total of stored file bytes instead of summing every file on each upload', async () => {
  const fileBytes = () => runInDurableObject(stub(), (_instance: Account, state) => state.storage.sql.exec<{ value: string }>("SELECT value FROM meta WHERE key='file-bytes'").toArray()[0]?.value);
  await runInDurableObject(stub(), (_instance: Account, state) => {
    state.storage.sql.exec("DELETE FROM meta WHERE key='file-bytes'");
    for (let i = 0; i < 2000; i++) state.storage.sql.exec("INSERT INTO files(id,dispatch,name,size,hash,ready) VALUES (?,'thread:old','old.txt',10,'h',1)", `old-file-${i}`);
  });
  const before = await runInDurableObject(stub(), (_instance: Account, state) => state.storage.sql.exec<{ n: number }>('SELECT sum(size) AS n FROM files').one().n);
  const upload = (body: string) => SELF.fetch(`https://state.test/v1/accounts/${ACCOUNT}/dispatches/live/files`, {
    method: 'POST', headers: { Authorization: `Bearer ${dispatchToken}`, 'Idempotency-Key': `file-${++sequence}`, 'X-File-Name': 'notes.txt' }, body,
  });
  expect((await upload('first')).status).toBe(200);
  expect(await fileBytes()).toBe(String(before + 5));
  const second = await rowCounts(stub(), () => upload('second'));
  expect(await fileBytes()).toBe(String(before + 11));
  expect(second.read, second.heaviest.map((h) => `${h.read} rows: ${h.query}`).join('\n')).toBeLessThanOrEqual(CARD_PROJECTION_READS);
});

it('refuses writes once the account database reaches its byte cap', async () => {
  const full = (bytes: number | undefined) => runInDurableObject(stub(), (_instance: Account, state) => {
    if (bytes === undefined) delete (state.storage.sql as { databaseSize?: number }).databaseSize;
    else Object.defineProperty(state.storage.sql, 'databaseSize', { value: bytes, configurable: true });
  });
  await full(Number(env.MAX_ACCOUNT_BYTES));
  try {
    const refused = await api('dispatches', { id: 'over-cap', repo: 'repo', repoRemote: 'github.com/test/repo', brief: 'too much', grounds: 'harbor' });
    expect(refused.status).toBe(507);
    expect(await refused.json()).toEqual({ error: 'account storage limit' });
  } finally {
    await full(undefined);
  }
  expect((await api('dispatches', { id: 'under-cap', repo: 'repo', repoRemote: 'github.com/test/repo', brief: 'fits', grounds: 'harbor' })).status).toBe(200);
});
