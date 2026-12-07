import { env, runInDurableObject } from 'cloudflare:test';
import { expect, it } from 'vitest';
import { Account } from '../src/account.js';
import type { Command } from '../src/account.js';
import { digest } from '../src/protocol.js';
import { WHARF_SOCKET_PROTOCOL } from '../../../packages/core/src/wharf-socket.js';
import { INDEXED_LOOKUPS_SCHEMA } from '../src/schema.js';
import type { SlackOutbox } from '../src/slack-outbox.js';
import { rowCounts, statementsRun } from './rows.js';

const ACCOUNT = 'call-read-cost';
const TOKEN = 'call-read-cost-token';
const stub = () => env.ACCOUNTS.getByName(ACCOUNT);
let sequence = 0;
const command = (path: string, body?: unknown): Command => ({ account: ACCOUNT, helm: true, personId: ACCOUNT, token: TOKEN, session: 'helm',
  method: body === undefined ? 'GET' : 'POST', path, body: body ?? {}, key: `read-cost-${++sequence}` });
const call = (path: string, body?: unknown) => stub().handle(JSON.stringify(command(path, body)));
async function expectSuccess(result: Promise<string>): Promise<void> {
  const response = JSON.parse(await result) as { status: number; value: unknown };
  expect(response.status, JSON.stringify(response.value)).toBe(200);
}

it('bounds common calls after Slack history accumulates, including instance initialization', async () => {
  const hash = await digest(TOKEN);
  await runInDurableObject(stub(), (_instance: Account, state) => {
    const sql = state.storage.sql;
    sql.exec("INSERT INTO boats VALUES ('mirror','mirror',?,0)", hash);
    sql.exec("INSERT INTO boat_permissions VALUES ('mirror',?)", JSON.stringify(['read', 'mirror', 'helm']));
    for (let i = 0; i < 900; i++) {
      sql.exec("INSERT INTO slack_deliveries(card,person,want,sent,next_at) VALUES (?,'reader',1,1,0)", i);
      sql.exec("INSERT INTO slack_reposts(request,key,want,sent,next_at) VALUES (?,'update',1,1,0)", `request-${i}`);
    }
  });
  const boatCommand = (path: string, body?: unknown): Command => ({ ...command(path, body), helm: false, personId: undefined, token: `b.${ACCOUNT}.mirror.${TOKEN}` });
  const mirrorCall = (path: string, body?: unknown) => stub().handle(JSON.stringify(boatCommand(path, body)));
  expect(JSON.parse(await call('helm/take', { session: 'helm', grounds: 'harbor' })).status).toBe(200);
  const taken = JSON.parse(await mirrorCall('helm/take', { session: 'mac', grounds: 'dock', mirror: true }));
  expect(taken.status, JSON.stringify(taken)).toBe(200);
  const routes: Array<[string, () => Promise<unknown>]> = [
    ['POST helm/renew', () => expectSuccess(call('helm/renew', { grounds: 'harbor' }))],
    ['POST mirror helm/take', () => expectSuccess(mirrorCall('helm/take', { session: 'mac', grounds: 'dock', mirror: true }))],
    ['GET cards/answers', () => expectSuccess(mirrorCall('cards/answers'))],
    ['internal/wake', () => runInDurableObject(stub(), (instance: Account) => instance.fetch(new Request('https://account/wake', {
      headers: { Upgrade: 'websocket', 'Sec-WebSocket-Protocol': WHARF_SOCKET_PROTOCOL, 'X-Wharf-Command': JSON.stringify(boatCommand('wake')) },
    })).then((response) => { expect(response.status).toBe(101); response.webSocket!.accept(); response.webSocket!.close(); }))],
    ['instance initialization', () => runInDurableObject(stub(), (_instance: Account, state) => { new Account(state, env); })],
  ];
  const reads: Record<string, number> = {};
  for (const [route, invoke] of routes) {
    const counted = await rowCounts(stub(), invoke);
    reads[route] = counted.read;
  }
  console.log(JSON.stringify({ reads }));
  for (const [route, read] of Object.entries(reads)) expect(read, route).toBeLessThanOrEqual(60);
});

it('finds the first pending Slack deadline without scanning future or suspended retries', async () => {
  const deadlineStub = env.ACCOUNTS.getByName('slack-deadline-reads');
  const now = Date.now();
  const outbox = (instance: Account) => (instance as unknown as { outbox: Pick<SlackOutbox, 'nextDue' | 'due'> }).outbox;
  await runInDurableObject(deadlineStub, (_instance: Account, state) => {
    const sql = state.storage.sql;
    for (let i = 0; i < 900; i++) {
      sql.exec("INSERT INTO slack_deliveries(card,person,want,next_at) VALUES (?,'reader',1,?)", i, i % 2 ? Number.MAX_SAFE_INTEGER : now + 60_000);
      sql.exec("INSERT INTO slack_reposts(request,key,want,next_at) VALUES (?,'update',1,?)", `request-${i}`, i % 2 ? Number.MAX_SAFE_INTEGER : now + 120_000);
    }
  });
  const checked = await rowCounts(deadlineStub, () => runInDurableObject(deadlineStub, (instance: Account) => {
    expect(outbox(instance).nextDue()).toBe(now + 60_000);
    expect(outbox(instance).due(now)).toBe(false);
  }));
  expect(checked.read, JSON.stringify(checked.heaviest)).toBeLessThanOrEqual(6);
  await runInDurableObject(deadlineStub, (instance: Account, state) => {
    state.storage.sql.exec('UPDATE slack_reposts SET next_at=? WHERE request=?', now - 1, 'request-0');
    expect(outbox(instance).nextDue()).toBe(now - 1);
    expect(outbox(instance).due(now)).toBe(true);
    state.storage.sql.exec('UPDATE slack_reposts SET sent=want; UPDATE slack_deliveries SET sent=want');
    expect(outbox(instance).nextDue()).toBeUndefined();
    expect(outbox(instance).due(now)).toBe(false);
  });
});

it('migrates existing accounts once and skips schema work on subsequent instance starts', async () => {
  const migratingStub = env.ACCOUNTS.getByName('slack-schema-migration');
  await runInDurableObject(migratingStub, (_instance: Account, state) => {
    state.storage.sql.exec('DROP INDEX slack_delivery_pending; DROP INDEX slack_repost_pending');
    state.storage.sql.exec("UPDATE meta SET value='indexed-lookups-2' WHERE key='schema'");
    new Account(state, env);
    expect(state.storage.sql.exec<{ value: string }>("SELECT value FROM meta WHERE key='schema'").one().value).toBe(INDEXED_LOOKUPS_SCHEMA);
    expect(state.storage.sql.exec("SELECT name FROM sqlite_schema WHERE name IN ('slack_delivery_pending','slack_repost_pending')").toArray()).toHaveLength(2);
  });
  const queries = await statementsRun(migratingStub, () => runInDurableObject(migratingStub, (_instance: Account, state) => { new Account(state, env); }));
  expect(queries.filter((query) => /^(CREATE|DROP|ALTER|DELETE|INSERT)/.test(query))).toEqual([
    'CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)',
  ]);
});
