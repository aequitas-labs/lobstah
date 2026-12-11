import { env, SELF, runInDurableObject } from 'cloudflare:test';
import { beforeEach, expect, it, vi } from 'vitest';
import type { Account } from '../src/account.js';
import { glassTables } from '../src/glass-state.js';
import { MirrorState, mirrorTables } from '../src/mirror-state.js';
import { decisionAlertTables, decisionNotice, forgetIssuedPushTokens, notifyDecision, pushDeviceInput, pushSender, registerPushDevice } from '../src/push.js';
import type { DecisionNotice, PushDevice, PushEnv } from '../src/push.js';
import legacyDeviceSchema from '../migrations/0006_push_devices.sql?raw';
import fcmDeviceSchema from '../migrations/0010_fcm_push_devices.sql?raw';
import { slackMigrations } from './auth-fixture.js';
import { authFixtures } from './auth-fixture.js';

const IOS_TOKEN = `fcm-ios-${'a1'.repeat(32)}:APA91b`;
const LEGACY_APNS_TOKEN = 'a1'.repeat(32);
const ANDROID_TOKEN = `fcm-device-${'x'.repeat(20)}:APA91b${'Q'.repeat(120)}`;
const QUESTION = 'Ship the release to everyone?';
const person = 'test-helm-a';
let sequence = 0;

interface SentRequest { url: string; headers: Headers; body: string }
type Reply = (request: SentRequest) => Response;

const call = (path: string, body: unknown, token: string, session = 'seat') => SELF.fetch(`https://state.test/v1/accounts/a/${path}`, {
  method: 'POST', headers: { Authorization: `Bearer ${token}`, 'X-Lobstah-Helm': session, 'Idempotency-Key': `push-${++sequence}` }, body: JSON.stringify(body),
});

function recordingFetch(reply: Reply): { fetcher: typeof fetch; sent: SentRequest[] } {
  const sent: SentRequest[] = [];
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request: SentRequest = { url: String(input), headers: new Headers(init?.headers), body: String(init?.body ?? '') };
    sent.push(request);
    return reply(request);
  }) as typeof fetch;
  return { fetcher, sent };
}

async function privateKeyPem(key: CryptoKey): Promise<string> {
  const der = new Uint8Array(await crypto.subtle.exportKey('pkcs8', key) as ArrayBuffer);
  return `-----BEGIN PRIVATE KEY-----\n${btoa(String.fromCharCode(...der))}\n-----END PRIVATE KEY-----\n`;
}

const fromBase64Url = (part: string): Uint8Array => Uint8Array.from(atob(part.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const jwtClaims = (jwt: string): Record<string, unknown> => JSON.parse(new TextDecoder().decode(fromBase64Url(jwt.split('.')[1]!)));

async function jwtVerifies(jwt: string, key: CryptoKey, algorithm: AlgorithmIdentifier | EcdsaParams): Promise<boolean> {
  const [header, claims, signature] = jwt.split('.');
  return crypto.subtle.verify(algorithm, key, fromBase64Url(signature!), new TextEncoder().encode(`${header}.${claims}`));
}

async function fcmCredentials() {
  const pair = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']) as CryptoKeyPair;
  const account = { project_id: 'lobstah-glass', client_email: 'push@lobstah-glass.iam.gserviceaccount.com', private_key: await privateKeyPem(pair.privateKey), token_uri: 'https://oauth2.googleapis.com/token' };
  return { pair, env: { FCM_SERVICE_ACCOUNT: JSON.stringify(account) } };
}

const fixtureSession = async (): Promise<string> => (await env.AUTH_DB.prepare('SELECT id FROM session WHERE token=?').bind(person).first<{ id: string }>())!.id;
const storedTokens = async (): Promise<string[]> => (await env.AUTH_DB.prepare('SELECT token FROM pushDevice ORDER BY token').all<{ token: string }>()).results.map((r) => r.token);

beforeEach(async () => {
  await authFixtures();
  forgetIssuedPushTokens();
  vi.restoreAllMocks();
  await runInDurableObject(env.ACCOUNTS.getByName('a'), (_instance: Account, state) => {
    for (const table of ['boats', 'boat_permissions', 'workers', 'dispatches', 'events', 'event_details', 'idem', ...glassTables, ...mirrorTables, ...decisionAlertTables]) state.storage.sql.exec(`DELETE FROM ${table}`);
    state.storage.sql.exec("DELETE FROM meta WHERE key<>'generation'");
    (_instance as unknown as { budgets: Map<string, unknown> }).budgets.clear();
  });
});

it('accepts only FCM tokens for both platforms', () => {
  expect(pushDeviceInput({ provider: 'fcm', platform: 'ios', token: IOS_TOKEN })).toEqual({ provider: 'fcm', platform: 'ios', token: IOS_TOKEN });
  expect(pushDeviceInput({ provider: 'fcm', platform: 'android', token: ANDROID_TOKEN })).toEqual({ provider: 'fcm', platform: 'android', token: ANDROID_TOKEN });
  for (const body of [{ provider: 'apns', platform: 'ios', token: LEGACY_APNS_TOKEN }, { platform: 'ios', token: IOS_TOKEN }, { provider: 'fcm', platform: 'ios', token: LEGACY_APNS_TOKEN }, { provider: 'fcm', platform: 'ios', token: LEGACY_APNS_TOKEN.toUpperCase() }, { provider: 'fcm', platform: 'android', token: 'short' }, { platform: 'web', token: IOS_TOKEN }, { provider: 'fcm', platform: 'ios', token: `${IOS_TOKEN}/../x` }]) {
    expect(() => pushDeviceInput(body)).toThrow();
  }
});

it('migrates Android tokens to FCM and drops raw iOS tokens', async () => {
  const session = await fixtureSession();
  await env.AUTH_DB.exec('DROP TABLE pushDevice');
  await env.AUTH_DB.batch(slackMigrations(legacyDeviceSchema).map((sql) => env.AUTH_DB.prepare(sql)));
  for (const [token, platform] of [[LEGACY_APNS_TOKEN, 'ios'], [ANDROID_TOKEN, 'android']]) {
    await env.AUTH_DB.prepare('INSERT INTO pushDevice (token, platform, personId, sessionId, createdAt) VALUES (?,?,?,?,?)').bind(token, platform, 'a', session, 1).run();
  }
  await env.AUTH_DB.batch(slackMigrations(fcmDeviceSchema).map((sql) => env.AUTH_DB.prepare(sql)));
  expect((await env.AUTH_DB.prepare('SELECT token, provider, platform FROM pushDevice').all()).results).toEqual([{ token: ANDROID_TOKEN, provider: 'fcm', platform: 'android' }]);
  await env.AUTH_DB.prepare('DELETE FROM session WHERE id=?').bind(session).run();
  expect(await storedTokens()).toEqual([]);
});

it('names the boat and that a decision is waiting, and routes the tap to that decision only', async () => {
  const notice = await decisionNotice({ decisionKey: 'decision:home1', boat: 'mac' });
  expect(notice).toMatchObject({ title: 'Decision waiting', body: 'mac is waiting for your answer', route: '#decision/decision%3Ahome1' });
  expect(notice.collapseId).toMatch(/^[0-9a-f]{64}$/);
  expect((await decisionNotice({ decisionKey: 'which-way' })).body).toBe('A run is waiting for your answer');
});

it('notifies each device of a live session once, and skips a device whose session has ended', async () => {
  const session = await fixtureSession();
  await registerPushDevice(env, { id: 'a', sessionId: session }, { provider: 'fcm', platform: 'ios', token: IOS_TOKEN });
  await registerPushDevice(env, { id: 'a', sessionId: session }, { provider: 'fcm', platform: 'android', token: ANDROID_TOKEN });
  const context = await (await import('../src/auth.js')).wharfAuth(env).$context;
  const ended = await context.adapter.create<{ id: string }>({ model: 'session', data: { token: 'ended-session', userId: 'a', expiresAt: new Date(Date.now() - 1000), createdAt: new Date(), updatedAt: new Date() } });
  const endedToken = `fcm-ended-${'b2'.repeat(32)}`;
  await registerPushDevice(env, { id: 'a', sessionId: ended.id }, { provider: 'fcm', platform: 'ios', token: endedToken });
  const delivered: Array<[PushDevice, DecisionNotice]> = [];
  const deliveries = await notifyDecision(env, 'a', { decisionKey: 'decision:home1', boat: 'mac' }, async (device, notice) => { delivered.push([device, notice]); return 'sent'; });
  expect(deliveries).toEqual(['sent', 'sent']);
  expect(delivered.map(([device]) => device.token).sort()).toEqual([IOS_TOKEN, ANDROID_TOKEN].sort());
  expect(await notifyDecision(env, 'b', { decisionKey: 'decision:home1' }, async () => 'sent')).toEqual([]);
});

it('deletes a token the push service reports as invalid, and keeps one that failed for another reason', async () => {
  const session = await fixtureSession();
  await registerPushDevice(env, { id: 'a', sessionId: session }, { provider: 'fcm', platform: 'ios', token: IOS_TOKEN });
  await registerPushDevice(env, { id: 'a', sessionId: session }, { provider: 'fcm', platform: 'android', token: ANDROID_TOKEN });
  await notifyDecision(env, 'a', { decisionKey: 'k' }, async (device) => (device.platform === 'ios' ? 'stale-token' : 'failed'));
  expect(await storedTokens()).toEqual([ANDROID_TOKEN]);
});

it('sends iOS through FCM with its alert, badge, sound, widget wake, thread and category', async () => {
  const { env: fcm } = await fcmCredentials();
  const { fetcher, sent } = recordingFetch((request) => request.url.includes('oauth2')
    ? Response.json({ access_token: 'fcm-access', expires_in: 3600 })
    : Response.json({ name: 'projects/lobstah-glass/messages/1' }));
  const notice = await decisionNotice({ decisionKey: 'decision:home1', boat: 'mac' });
  expect(await pushSender({ ...env, ...fcm }, fetcher)({ provider: 'fcm', platform: 'ios', token: IOS_TOKEN }, notice)).toBe('sent');
  expect(sent).toHaveLength(2);
  expect(sent[1]!.url).toBe('https://fcm.googleapis.com/v1/projects/lobstah-glass/messages:send');
  expect(JSON.parse(sent[1]!.body)).toEqual({ message: {
    token: IOS_TOKEN,
    notification: { title: 'Decision waiting', body: 'mac is waiting for your answer' },
    data: { route: '#decision/decision%3Ahome1' },
    apns: {
      headers: { 'apns-push-type': 'alert', 'apns-priority': '10', 'apns-collapse-id': notice.collapseId },
      payload: { aps: { alert: { title: 'Decision waiting', body: 'mac is waiting for your answer' }, badge: 1, sound: 'default', 'content-available': 1, 'mutable-content': 1, 'thread-id': notice.collapseId, category: 'decisions' } },
    },
  } });
});

it('keeps an iOS token when FCM rejects missing APNs credentials, and removes an unregistered token', async () => {
  const { env: fcm } = await fcmCredentials();
  const replies = [
    Response.json({ access_token: 'fcm-access', expires_in: 3600 }),
    Response.json({ error: { details: [{ errorCode: 'THIRD_PARTY_AUTH_ERROR' }] } }, { status: 401 }),
    Response.json({ error: { details: [{ errorCode: 'UNREGISTERED' }] } }, { status: 404 }),
  ];
  const { fetcher } = recordingFetch(() => replies.shift()!);
  const send = pushSender({ ...env, ...fcm }, fetcher);
  const session = await fixtureSession();
  await registerPushDevice(env, { id: 'a', sessionId: session }, { provider: 'fcm', platform: 'ios', token: IOS_TOKEN });
  expect(await notifyDecision(env, 'a', { decisionKey: 'k' }, send)).toEqual(['failed']);
  expect(await storedTokens()).toEqual([IOS_TOKEN]);
  expect(await notifyDecision(env, 'a', { decisionKey: 'k' }, send)).toEqual(['stale-token']);
  expect(await storedTokens()).toEqual([]);
});

it('signs in to FCM with the service account, sends the decision notice and a widget refresh, and treats an unregistered token as stale', async () => {
  const { pair, env: fcm } = await fcmCredentials();
  const replies: Reply[] = [
    () => Response.json({ access_token: 'fcm-access', expires_in: 3600 }),
    () => Response.json({ name: 'projects/lobstah-glass/messages/1' }),
    () => Response.json({ name: 'projects/lobstah-glass/messages/2' }),
    () => Response.json({ error: { status: 'NOT_FOUND', details: [{ errorCode: 'UNREGISTERED' }] } }, { status: 404 }),
  ];
  const { fetcher, sent } = recordingFetch((request) => replies.shift()!(request));
  const send = pushSender({ ...env, ...fcm } as PushEnv, fetcher);
  const notice = await decisionNotice({ decisionKey: 'which-way', boat: 'fisher' });
  expect(await send({ provider: 'fcm', platform: 'android', token: ANDROID_TOKEN }, notice)).toBe('sent');
  expect(await send({ provider: 'fcm', platform: 'android', token: ANDROID_TOKEN }, notice)).toBe('stale-token');
  const fcmSend = 'https://fcm.googleapis.com/v1/projects/lobstah-glass/messages:send';
  expect(sent.map((r) => r.url)).toEqual(['https://oauth2.googleapis.com/token', fcmSend, fcmSend, fcmSend]);
  const assertion = new URLSearchParams(sent[0]!.body).get('assertion')!;
  expect(await jwtVerifies(assertion, pair.publicKey, { name: 'RSASSA-PKCS1-v1_5' })).toBe(true);
  expect(jwtClaims(assertion)).toMatchObject({ iss: 'push@lobstah-glass.iam.gserviceaccount.com', scope: 'https://www.googleapis.com/auth/firebase.messaging', aud: 'https://oauth2.googleapis.com/token' });
  expect(sent[1]!.headers.get('authorization')).toBe('Bearer fcm-access');
  expect(JSON.parse(sent[1]!.body)).toEqual({ message: {
    token: ANDROID_TOKEN,
    notification: { title: 'Decision waiting', body: 'fisher is waiting for your answer' },
    data: { route: '#decision/which-way' },
    android: { priority: 'HIGH', collapse_key: notice.collapseId, notification: { tag: notice.collapseId, channel_id: 'decisions' } },
  } });
  expect(JSON.parse(sent[2]!.body)).toEqual({ message: { token: ANDROID_TOKEN, data: { widget: 'refresh' }, android: { priority: 'NORMAL' } } });
});

it('sends nothing while the push service credentials are missing', async () => {
  const { fetcher, sent } = recordingFetch(() => new Response(null));
  const send = pushSender(env as PushEnv, fetcher);
  const notice = await decisionNotice({ decisionKey: 'k' });
  expect(await send({ provider: 'fcm', platform: 'ios', token: IOS_TOKEN }, notice)).toBe('unconfigured');
  expect(await send({ provider: 'fcm', platform: 'android', token: ANDROID_TOKEN }, notice)).toBe('unconfigured');
  expect(sent).toEqual([]);
});

it('notifies the signed-in phone once when a run publishes a decision, without its question or options', async () => {
  const { env: fcm } = await fcmCredentials();
  await runInDurableObject(env.ACCOUNTS.getByName('a'), (instance: Account) => {
    const holder = instance as unknown as { env: PushEnv };
    holder.env = { ...holder.env, ...fcm };
  });
  await registerPushDevice(env, { id: 'a', sessionId: await fixtureSession() }, { provider: 'fcm', platform: 'ios', token: IOS_TOKEN });
  const fcmRequests: SentRequest[] = [];
  const real = globalThis.fetch;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url === 'https://oauth2.googleapis.com/token') return Response.json({ access_token: 'fcm-access', expires_in: 3600 });
    if (!url.startsWith('https://fcm.googleapis.com/')) return real(input, init);
    fcmRequests.push({ url, headers: new Headers(init?.headers), body: String(init?.body) });
    return new Response(null, { status: 200 });
  });
  const helm = JSON.parse(await env.ACCOUNTS.getByName('a').handle(JSON.stringify({ account: 'a', helm: true, personId: 'a', token: person, method: 'POST', path: 'boats', key: 'push-boat',
    body: { name: 'fisher', permissions: ['work', 'helm', 'read'] } }))).value as { token: string };
  expect((await call('helm/take', { session: 'seat', grounds: 'harbor' }, helm.token)).status).toBe(200);
  expect((await call('documents', { id: 'ship-it', kind: 'decision', title: QUESTION, options: ['Ship it', 'Hold'], grounds: 'harbor' }, helm.token)).status).toBe(200);
  expect((await call('documents/ship-it/publish', {}, helm.token)).status).toBe(200);
  expect((await call('documents/ship-it/publish', {}, helm.token)).status).not.toBe(200);
  await vi.waitFor(() => expect(fcmRequests).toHaveLength(1));
  expect(JSON.parse(fcmRequests[0]!.body)).toMatchObject({ message: { token: IOS_TOKEN, notification: { title: 'Decision waiting', body: 'A run is waiting for your answer' }, data: { route: '#decision/ship-it' }, apns: { payload: { aps: { 'content-available': 1 } } } } });
  expect(fcmRequests[0]!.body).not.toContain('Ship');
});

it('reports a mirrored decision as opened only the first time its key appears in a boat’s list', async () => {
  const opened = await runInDurableObject(env.ACCOUNTS.getByName('a'), (_instance: Account, state) => {
    const mirror = new MirrorState(state.storage.sql, { read: () => {}, mirror: () => {} });
    const boat = { kind: 'boat', id: 'mac', permissions: ['mirror'] } as unknown as Parameters<MirrorState['putAttention']>[0];
    const list = (...keys: string[]) => JSON.stringify([...keys.map((key) => ({ kind: 'decision', key })), { kind: 'question', key: 'q@1' }]);
    return [
      mirror.putAttention(boat, list('decision:one'), 'e1', 1).openedDecisions,
      mirror.putAttention(boat, list('decision:one'), 'e1', 2).openedDecisions,
      mirror.putAttention(boat, list('decision:one', 'decision:two'), 'e2', 3).openedDecisions,
      mirror.putAttention(boat, list('decision:two'), 'e3', 4).openedDecisions,
    ];
  });
  expect(opened).toEqual([['decision:one'], [], ['decision:two'], []]);
});
