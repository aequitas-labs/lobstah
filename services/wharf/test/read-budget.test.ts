import { env, SELF, runInDurableObject } from 'cloudflare:test';
import { beforeAll, expect, it } from 'vitest';
import type { Account } from '../src/account.js';
import { WHARF_SOCKET_PROTOCOL, encodeFrame } from '../../../packages/core/src/wharf-socket.js';
import { authFixtures } from './auth-fixture.js';
import { rowCounts } from './rows.js';

const ACCOUNT = 'b';
const HELM = 'test-helm-b';
const HOT_CALL_READS = 100;
const GROWTH_READS = 25;
const SMALL = { dispatches: 50, answers: 50, requests: 20, threads: 10 };
const LARGE = { dispatches: 1500, answers: 10_000, requests: 1000, threads: 500 };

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
    for (let i = count('dispatches'); i < to.dispatches; i++) {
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
      sql.exec('INSERT INTO helm_threads VALUES (?,?)', `thread-${i}`, JSON.stringify({ id: `thread-${i}`, state: 'resolved', updatedAt: long, rounds: [], notes: { decided: [], open: [] } }));
    }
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
const hotCalls: Array<[string, () => Promise<unknown>]> = [
  ['GET _boat', () => api('_boat', undefined, boat.token)],
  ['GET cards/answers', () => api('cards/answers', undefined, boat.token)],
  ['POST workers/renew', () => api('workers/renew', { worker: 'w1' }, boat.token)],
  ['POST dispatches/live/heartbeat', () => api('dispatches/live/heartbeat', {}, dispatchToken)],
  ['GET dispatches/live/messages', () => api('dispatches/live/messages', undefined, dispatchToken)],
  ['POST claims with nothing queued', () => api('claims', { worker: 'w1' }, boat.token)],
  ['POST cards from the boat', () => api('cards', { cards: [] }, boat.token)],
  ['POST helm/renew', () => api('helm/renew', { grounds: 'harbor' })],
  ['POST helm/take from the Mac mirror', () => api('helm/take', { session: 'mac', grounds: 'dock', mirror: true }, boat.token)],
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

async function readsPerCall(): Promise<Map<string, { read: number; heaviest: string }>> {
  const reads = new Map<string, { read: number; heaviest: string }>();
  for (const [name, call] of hotCalls) {
    await call();
    const counted = await rowCounts(stub(), call);
    reads.set(name, { read: counted.read, heaviest: counted.heaviest.map((h) => `${h.read} rows: ${h.query}`).join('\n') });
  }
  return reads;
}

it('keeps every hot call to a small, fixed number of rows read as the account grows', async () => {
  await grow(SMALL);
  const small = await readsPerCall();
  await grow(LARGE);
  const large = await readsPerCall();
  for (const [name, { read, heaviest }] of large) {
    expect(read, `${name} read ${read} rows with ${LARGE.answers} card answers:\n${heaviest}`).toBeLessThanOrEqual(HOT_CALL_READS);
    expect(read - small.get(name)!.read, `${name} grew from ${small.get(name)!.read} to ${read} rows:\n${heaviest}`).toBeLessThanOrEqual(GROWTH_READS);
  }
}, 120_000);
