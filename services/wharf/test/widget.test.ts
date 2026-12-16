import { env, SELF, runInDurableObject } from 'cloudflare:test';
import { beforeEach, expect, it } from 'vitest';
import type { Account } from '../src/account.js';
import { wharfAuth } from '../src/auth.js';
import { glassTables } from '../src/glass-state.js';
import { mirrorTables } from '../src/mirror-state.js';
import { decisionAlertTables } from '../src/push.js';
import { WIDGET_FEED_ITEMS_MAX, issueWidgetToken, widgetFeed } from '../src/widget.js';
import type { GlassCard } from '../../../packages/core/src/backend-model.js';
import { authFixtures } from './auth-fixture.js';

const GLASS = 'https://glass.test';
const FEED = `${GLASS}/api/widget/attention`;
const person = 'test-helm-a';
let sequence = 0;

const card = (id: string, overrides: Partial<GlassCard>): GlassCard => ({
  id, family: 'decision', key: id, stateHash: 's', sourceAt: '2026-12-01T00:00:00.000Z', observedAt: '2026-12-01T00:00:00.000Z',
  title: `Card ${id}`, source: 'wharf', revision: 1, links: [], actions: [], ...overrides,
});
const call = (path: string, body: unknown, token: string) => SELF.fetch(`https://state.test/v1/accounts/a/${path}`, {
  method: 'POST', headers: { Authorization: `Bearer ${token}`, 'X-Lobstah-Helm': 'seat', 'Idempotency-Key': `widget-${++sequence}` }, body: JSON.stringify(body),
});
const fixtureSession = async (): Promise<string> => (await env.AUTH_DB.prepare('SELECT id FROM session WHERE token=?').bind(person).first<{ id: string }>())!.id;
const read = (token: string, url = FEED, init: RequestInit = {}) => SELF.fetch(url, { ...init, headers: { Authorization: `Bearer ${token}`, ...init.headers } });

beforeEach(async () => {
  await authFixtures();
  await runInDurableObject(env.ACCOUNTS.getByName('a'), (_instance: Account, state) => {
    for (const table of ['boats', 'boat_permissions', 'workers', 'dispatches', 'events', 'event_details', 'idem', ...glassTables, ...mirrorTables, ...decisionAlertTables]) state.storage.sql.exec(`DELETE FROM ${table}`);
    state.storage.sql.exec("DELETE FROM meta WHERE key<>'generation'");
    (_instance as unknown as { budgets: Map<string, unknown> }).budgets.clear();
  });
});

it('lists only open cards that wait on you, oldest first, with their boat and card route', () => {
  const feed = widgetFeed([
    card('c1', { sourceAt: '2026-12-01T00:00:01.000Z' }),
    card('c2', { family: 'permission', source: 'boat:mac', sourceAt: '2026-12-01T00:00:03.000Z', summary: 'Approve the\n  build' }),
    card('c3', { family: 'report', sourceAt: '2026-12-01T00:00:02.000Z' }),
    card('c4', { family: 'report', seen: { by: 'person:a', at: '2026-12-01T00:00:00.000Z' } }),
    card('c5', { terminal: { state: 'answered', at: '2026-12-01T00:00:00.000Z' } }),
    card('c6', { family: 'dispatch' }),
    card('c7', { quiet: true }),
  ], (boat) => (boat === 'mac' ? 'chriss-mac' : undefined));
  const decisions = [
    { kind: 'decision', title: 'Card c1', detail: '', route: '#card/c1' },
    { kind: 'report', title: 'Card c3', detail: '', route: '#card/c3' },
    { kind: 'permission', title: 'Card c2', detail: 'Approve the build', boat: 'chriss-mac', route: '#card/c2' },
  ];
  expect(feed).toEqual({ total: 3, decisions, count: 3, items: decisions });
  const many = widgetFeed(Array.from({ length: WIDGET_FEED_ITEMS_MAX + 3 }, (_, i) => card(`c${i + 10}`, {})), () => undefined);
  expect(many.total).toBe(WIDGET_FEED_ITEMS_MAX + 3);
  expect(many.decisions).toHaveLength(WIDGET_FEED_ITEMS_MAX);
});

it('bounds details and keeps the oldest remaining card first after an answer', () => {
  const cards = [card('c1', { summary: 'a'.repeat(300) }), card('c2', { sourceAt: '2026-12-02T00:00:00Z' })];
  expect(widgetFeed(cards, () => undefined).decisions[0]!.detail).toHaveLength(180);
  cards[0]!.terminal = { state: 'answered', at: '2026-12-03T00:00:00Z' };
  const feed = widgetFeed(cards, () => undefined);
  expect(feed.total).toBe(1);
  expect(feed.decisions.map((decision) => decision.route)).toEqual(['#card/c2']);
});

it('reads the attention feed with the widget token, including a decision a run just published', async () => {
  const token = await issueWidgetToken(env, { id: 'a', sessionId: await fixtureSession() });
  expect(token).toMatch(/^w\.[A-Za-z0-9_-]{43}$/);
  expect(await (await read(token)).json()).toEqual({ total: 0, decisions: [], count: 0, items: [] });
  const helm = JSON.parse(await env.ACCOUNTS.getByName('a').handle(JSON.stringify({ account: 'a', helm: true, personId: 'a', token: person, method: 'POST', path: 'boats', key: 'widget-boat',
    body: { name: 'fisher', permissions: ['work', 'helm', 'read'] } }))).value as { token: string };
  expect((await call('helm/take', { session: 'seat', grounds: 'harbor' }, helm.token)).status).toBe(200);
  expect((await call('documents', { id: 'ship-it', kind: 'decision', title: 'Ship the release?', options: ['Ship it'], grounds: 'harbor' }, helm.token)).status).toBe(200);
  expect((await call('documents/ship-it/publish', {}, helm.token)).status).toBe(200);
  const feed = await (await read(token)).json<{ count: number; items: Array<{ title: string; route: string }> }>();
  expect(feed.count).toBe(1);
  expect(feed.items[0]).toMatchObject({ kind: 'decision', title: 'Ship the release?', detail: 'Ship it' });
  expect(feed.items[0]!.route).toMatch(/^#card\/c\d+$/);
});

it('rejects the widget token with 403 everywhere but the attention feed', async () => {
  const token = await issueWidgetToken(env, { id: 'a', sessionId: await fixtureSession() });
  const elsewhere: Array<[string, RequestInit?]> = [
    [`${GLASS}/api/glass`], [`${GLASS}/api/glass/dispatches`], [`${GLASS}/api/glass/widget-token`, { method: 'POST' }],
    [`${GLASS}/api/auth/get-session`], ['https://state.test/v1/accounts/a/glass'], ['https://state.test/api/widget/attention'],
    [FEED, { method: 'POST' }], [`${FEED}/more`],
  ];
  for (const [url, init] of elsewhere) expect((await read(token, url, init)).status, url).toBe(403);
});

it('rejects the widget token once its session has ended, and an unknown token', async () => {
  const context = await wharfAuth(env).$context;
  const ending = await context.adapter.create<{ id: string; token: string }>({ model: 'session', data: { token: 'widget-session', userId: 'a', expiresAt: new Date(Date.now() + 60_000), createdAt: new Date(), updatedAt: new Date() } });
  const token = await issueWidgetToken(env, { id: 'a', sessionId: ending.id });
  expect((await read(token)).status).toBe(200);
  await context.adapter.delete({ model: 'session', where: [{ field: 'id', value: ending.id }] });
  expect((await read(token)).status).toBe(401);
  expect((await read('w.unknown-token')).status).toBe(401);
});
