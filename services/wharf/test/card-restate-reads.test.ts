import { env, runInDurableObject } from 'cloudflare:test';
import { beforeAll, expect, it } from 'vitest';
import type { Account, Command } from '../src/account.js';
import type { Cards } from '../src/cards.js';
import { digest } from '../src/protocol.js';
import type { GlassCard } from '../../../packages/core/src/backend-model.js';
import { rowCounts, statementsRun } from './rows.js';

const ACCOUNT = 'card-restate-reads';
const TOKEN = 'card-restate-reads-token';
const BOAT = 'mac';
const ENDED_PER_SOURCE = 1500;
const STATED = 60;
const stub = () => env.ACCOUNTS.getByName(ACCOUNT);
let sequence = 0;
const boatCommand = (path: string, body: unknown): Command => ({ account: ACCOUNT, helm: false, token: `b.${ACCOUNT}.${BOAT}.${TOKEN}`, session: 'mac',
  method: 'POST', path, body, key: `restate-${++sequence}` });
async function send(command: Command): Promise<{ status: number; value: unknown }> {
  return JSON.parse(await stub().handle(JSON.stringify(command)));
}
const hashOf = (n: number) => n.toString(16).padStart(64, '0');
const prCard = (i: number, stateHash = 'ready') => ({ family: 'pr', key: `pr:github.com/test/repo#${i}`, stateHash, sourceAt: '2026-12-01T12:00:00.000Z', title: `PR ${i}`, actions: [{ kind: 'seen' }] });
const stated = Array.from({ length: STATED }, (_, i) => prCard(i));
const cardsOf = (instance: Account) => (instance as unknown as { cards: Cards }).cards;
const storedCard = (key: string) => runInDurableObject(stub(), (instance: Account) => cardsOf(instance).store.list(Date.now()).find((c) => c.key === key));

beforeAll(async () => {
  const hash = await digest(TOKEN);
  const now = Date.now();
  await runInDurableObject(stub(), (_instance: Account, state) => {
    const sql = state.storage.sql;
    sql.exec('INSERT INTO boats VALUES (?,?,?,0)', BOAT, BOAT, hash);
    sql.exec('INSERT INTO boat_permissions VALUES (?,?)', BOAT, JSON.stringify(['read', 'work']));
    for (const source of ['wharf', `boat:${BOAT}`]) {
      for (let i = 0; i < ENDED_PER_SOURCE; i++) {
        const at = new Date(now - (1 + (i % 6)) * 86400_000).toISOString();
        sql.exec('INSERT INTO cards(source,family,key,data) VALUES (?,?,?,?)', source, 'notice', `ended-${i}`,
          JSON.stringify({ id: '', family: 'notice', key: `ended-${i}`, source, observedAt: at, terminal: { state: 'resolved', at } }));
      }
    }
  });
  expect((await send(boatCommand('cards', { cards: stated, hash: hashOf(0) }))).status).toBe(200);
});

it('a restate with no changes reads its stored hash and writes nothing', async () => {
  let answer: { status: number; value: unknown } | undefined;
  const check = await rowCounts(stub(), async () => { answer = await send(boatCommand('cards/changes', { base: hashOf(0), hash: hashOf(0), cards: [], ended: [] })); });
  expect(answer).toEqual({ status: 200, value: { changed: 0 } });
  expect(check.written).toBe(0);
  expect(check.read, JSON.stringify(check.heaviest)).toBeLessThanOrEqual(10);
  const full = await rowCounts(stub(), () => send(boatCommand('cards', { cards: stated, hash: hashOf(0) })));
  expect(full.read).toBeGreaterThan(ENDED_PER_SOURCE);
});

it('a changed card and an ended card each cost their own rows, and a stale base asks for every card', async () => {
  let answer: { status: number; value: unknown } | undefined;
  const changed = await rowCounts(stub(), async () => {
    answer = await send(boatCommand('cards/changes', { base: hashOf(0), hash: hashOf(1), cards: [prCard(0, 'merged')], ended: [] }));
  });
  expect(answer).toEqual({ status: 200, value: { changed: 1 } });
  expect(changed.read, JSON.stringify(changed.heaviest)).toBeLessThanOrEqual(60);
  expect(await storedCard('pr:github.com/test/repo#0')).toMatchObject({ stateHash: 'merged', revision: 2 });
  expect(await send(boatCommand('cards/changes', { base: hashOf(1), hash: hashOf(2), cards: [], ended: [{ family: 'pr', key: 'pr:github.com/test/repo#1' }] })))
    .toEqual({ status: 200, value: { changed: 1 } });
  expect(await storedCard('pr:github.com/test/repo#1')).toMatchObject({ actions: [], terminal: { state: 'resolved' } });
  expect((await send(boatCommand('cards/changes', { base: hashOf(1), hash: hashOf(3), cards: [prCard(2, 'merged')], ended: [] }))).status).toBe(409);
  expect(await storedCard('pr:github.com/test/repo#2')).toMatchObject({ stateHash: 'ready' });
  expect((await send(boatCommand('cards', { cards: [prCard(2, 'merged')], hash: hashOf(3) }))).status).toBe(200);
  expect(await storedCard('pr:github.com/test/repo#2')).toMatchObject({ stateHash: 'merged' });
  expect(await storedCard('pr:github.com/test/repo#3')).toMatchObject({ terminal: { state: 'resolved' } });
  expect(await send(boatCommand('cards/changes', { base: hashOf(3), hash: hashOf(3), cards: [], ended: [] }))).toEqual({ status: 200, value: { changed: 0 } });
  expect((await send(boatCommand('cards/changes', { base: hashOf(3), hash: hashOf(4), cards: [prCard(2)], ended: [{ family: 'pr', key: prCard(2).key }] }))).status).toBe(400);
});

it('the glass list reads its cards through indexes, not every ended card', async () => {
  let listed: GlassCard[] = [];
  const list = await rowCounts(stub(), () => runInDurableObject(stub(), (instance: Account) => { listed = cardsOf(instance).store.list(Date.now()); }));
  expect(listed.length).toBeGreaterThan(0);
  expect(listed.every((c) => !c.terminal || Date.now() - Date.parse(c.terminal.at) < 86400_000)).toBe(true);
  const rangeEnds = 2;
  expect(list.read, JSON.stringify(list.heaviest)).toBeLessThanOrEqual(listed.length + rangeEnds);
  const [open, recentlyEnded] = await statementsRun(stub(), () => runInDurableObject(stub(), (instance: Account) => cardsOf(instance).store.list(Date.now())));
  const plan = (query: string, ...bindings: SqlStorageValue[]) => runInDurableObject(stub(), (_instance: Account, state) =>
    state.storage.sql.exec<{ detail: string }>(`EXPLAIN QUERY PLAN ${query}`, ...bindings).toArray().map((r) => r.detail).join('\n'));
  expect(await plan(open!, 200)).toBe('SCAN cards USING INDEX card_open');
  expect(await plan(recentlyEnded!, new Date().toISOString(), 200)).toBe('SEARCH cards USING INDEX card_end (<expr>>?)');
});
