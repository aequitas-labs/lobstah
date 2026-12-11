import { env, SELF, runInDurableObject } from 'cloudflare:test';
import { beforeEach, expect, it } from 'vitest';
import type { Account } from '../src/account.js';
import { wharfAuth } from '../src/auth.js';
import { glassTables } from '../src/glass-state.js';
import { issueHelmMessageToken } from '../src/helm-message.js';
import { issueWidgetToken } from '../src/widget.js';
import type { ThreadView } from '../../../packages/core/src/thread-model.js';
import { authFixtures } from './auth-fixture.js';

const GLASS = 'https://glass.test';
const MESSAGES = `${GLASS}/api/helm/messages`;
const SHARED = 'abcdef01-1234-4000-8000-abcdef0aa001';
const SCREENSHOT = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]);
const person = 'test-helm-a';
let sequence = 0;

const fixtureSession = async (): Promise<string> => (await env.AUTH_DB.prepare('SELECT id FROM session WHERE token=?').bind(person).first<{ id: string }>())!.id;
const send = (token: string, url: string, init: RequestInit = {}) =>
  SELF.fetch(url, { method: 'POST', ...init, headers: { Authorization: `Bearer ${token}`, 'Idempotency-Key': `share-${++sequence}`, ...init.headers } });
const helmReads = async (id: string): Promise<ThreadView> =>
  (await SELF.fetch(`https://state.test/v1/accounts/a/threads/${id}`, { headers: { Authorization: `Bearer ${person}`, 'X-Lobstah-Helm': 'seat' } })).json<ThreadView>();

beforeEach(async () => {
  await authFixtures();
  await runInDurableObject(env.ACCOUNTS.getByName('a'), (_instance: Account, state) => {
    for (const table of ['events', 'event_details', 'idem', 'files', ...glassTables]) state.storage.sql.exec(`DELETE FROM ${table}`);
    state.storage.sql.exec("DELETE FROM meta WHERE key<>'generation'");
    (_instance as unknown as { budgets: Map<string, unknown> }).budgets.clear();
  });
});

it('sends a shared link and screenshot to the helm as one new message', async () => {
  const token = await issueHelmMessageToken(env, { id: 'a', sessionId: await fixtureSession() });
  expect(token).toMatch(/^h\.[A-Za-z0-9_-]{43}$/);
  const uploaded = await send(token, `${MESSAGES}/${SHARED}/files`, { headers: { 'X-File-Name': 'screenshot.png' }, body: SCREENSHOT });
  expect(uploaded.status).toBe(200);
  const file = (await uploaded.json<{ id: string }>()).id;
  const sent = await send(token, MESSAGES, { body: JSON.stringify({ id: SHARED, text: 'https://example.test/release-notes', files: [file] }) });
  expect(sent.status).toBe(201);
  expect(await sent.json()).toEqual({ id: SHARED, route: `#thread/${SHARED}` });
  const thread = await helmReads(SHARED);
  expect(thread).toMatchObject({ kind: 'untriaged', title: 'https://example.test/release-notes' });
  expect(thread.rounds[0]!.entries[0]).toMatchObject({ by: 'person', via: 'glass', text: 'https://example.test/release-notes', attachments: [{ name: 'screenshot.png', type: 'image/png' }] });
});

it('rejects the helm message token for anything but a new message to the helm', async () => {
  const token = await issueHelmMessageToken(env, { id: 'a', sessionId: await fixtureSession() });
  expect((await send(token, MESSAGES, { body: JSON.stringify({ id: SHARED, text: 'First' }) })).status).toBe(201);
  const refused: Array<[string, RequestInit?]> = [
    [MESSAGES, { method: 'GET' }], [`${MESSAGES}?grounds=away`, { body: '{}' }], [`${MESSAGES}/${SHARED}`, { body: '{}' }],
    [`${GLASS}/api/glass/threads`, { body: JSON.stringify({ id: 'abcdef01-1234-4000-8000-abcdef0aa002', text: 'Hi' }) }],
    [`${GLASS}/api/glass/threads/${SHARED}/post`, { body: JSON.stringify({ text: 'More' }) }], [`${GLASS}/api/glass`, { method: 'GET' }],
    [`${GLASS}/api/widget/attention`, { method: 'GET' }], [`${GLASS}/api/glass/helm-message-token`, { body: '{}' }],
    ['https://state.test/api/helm/messages', { body: '{}' }], ['https://state.test/v1/accounts/a/threads', { method: 'GET' }],
  ];
  for (const [url, init] of refused) expect((await send(token, url, init)).status, `${init?.method ?? 'POST'} ${url}`).toBe(403);
  expect((await send(token, MESSAGES, { body: JSON.stringify({ id: SHARED, text: 'Again' }) })).status).toBe(409);
  expect((await send(token, MESSAGES, { body: JSON.stringify({ id: 'abcdef01-1234-4000-8000-abcdef0aa003', text: 'Hi', via: 'chat' }) })).status).toBe(400);
  expect((await send(token, MESSAGES, { body: JSON.stringify({ id: 'abcdef01-1234-4000-8000-abcdef0aa004', text: 'Hi', about: 'job' }) })).status).toBe(400);
  const widget = await issueWidgetToken(env, { id: 'a', sessionId: await fixtureSession() });
  expect((await send(widget, MESSAGES, { body: JSON.stringify({ id: 'abcdef01-1234-4000-8000-abcdef0aa005', text: 'Hi' }) })).status).toBe(403);
});

it('rejects the helm message token once its session has ended, and an unknown token', async () => {
  const context = await wharfAuth(env).$context;
  const ending = await context.adapter.create<{ id: string; token: string }>({ model: 'session', data: { token: 'share-session', userId: 'a', expiresAt: new Date(Date.now() + 60_000), createdAt: new Date(), updatedAt: new Date() } });
  const token = await issueHelmMessageToken(env, { id: 'a', sessionId: ending.id });
  await context.adapter.delete({ model: 'session', where: [{ field: 'id', value: ending.id }] });
  expect((await send(token, MESSAGES, { body: JSON.stringify({ id: SHARED, text: 'Hi' }) })).status).toBe(401);
  expect((await send('h.unknown-token', MESSAGES, { body: JSON.stringify({ id: SHARED, text: 'Hi' }) })).status).toBe(401);
});
