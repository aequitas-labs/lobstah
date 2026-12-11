import { env, SELF, runInDurableObject } from 'cloudflare:test';
import { beforeEach, expect, it, vi } from 'vitest';
import type { Account } from '../src/account.js';
import { glassTables } from '../src/glass-state.js';
import { MirrorState, mirrorTables } from '../src/mirror-state.js';
import { decisionAlertTables, decisionNotice, forgetIssuedPushTokens, notifyDecision, pushDeviceInput, pushSender, registerPushDevice } from '../src/push.js';
import type { DecisionNotice, PushDevice, PushEnv } from '../src/push.js';
import { authFixtures } from './auth-fixture.js';

const IOS_TOKEN = 'a1'.repeat(32);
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

async function apnsCredentials() {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']) as CryptoKeyPair;
  return { pair, env: { APNS_AUTH_KEY: await privateKeyPem(pair.privateKey), APNS_KEY_ID: 'KEY1234567', APNS_TEAM_ID: 'TEAM123456', APNS_TOPIC: 'dev.lobstah.glass', APNS_HOST: 'api.sandbox.push.apple.com' } };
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

it('accepts a device token only in its platform’s shape', () => {
  expect(pushDeviceInput({ platform: 'ios', token: IOS_TOKEN })).toEqual({ platform: 'ios', token: IOS_TOKEN });
  expect(pushDeviceInput({ platform: 'ios', token: IOS_TOKEN.toUpperCase() })).toEqual({ platform: 'ios', token: IOS_TOKEN });
  expect(pushDeviceInput({ platform: 'android', token: ANDROID_TOKEN })).toEqual({ platform: 'android', token: ANDROID_TOKEN });
  for (const body of [{ platform: 'ios', token: ANDROID_TOKEN }, { platform: 'android', token: 'short' }, { platform: 'web', token: IOS_TOKEN }, { platform: 'ios', token: `${IOS_TOKEN}/../x` }]) {
    expect(() => pushDeviceInput(body)).toThrow();
  }
});

it('names the boat and that a decision is waiting, and routes the tap to that decision only', async () => {
  const notice = await decisionNotice({ decisionKey: 'decision:home1', boat: 'mac' });
  expect(notice).toMatchObject({ title: 'Decision waiting', body: 'mac is waiting for your answer', route: '#decision/decision%3Ahome1' });
  expect(notice.collapseId).toMatch(/^[0-9a-f]{64}$/);
  expect((await decisionNotice({ decisionKey: 'which-way' })).body).toBe('A run is waiting for your answer');
});

it('notifies each device of a live session once, and skips a device whose session has ended', async () => {
  const session = await fixtureSession();
  await registerPushDevice(env, { id: 'a', sessionId: session }, { platform: 'ios', token: IOS_TOKEN });
  await registerPushDevice(env, { id: 'a', sessionId: session }, { platform: 'android', token: ANDROID_TOKEN });
  const context = await (await import('../src/auth.js')).wharfAuth(env).$context;
  const ended = await context.adapter.create<{ id: string }>({ model: 'session', data: { token: 'ended-session', userId: 'a', expiresAt: new Date(Date.now() - 1000), createdAt: new Date(), updatedAt: new Date() } });
  const endedToken = 'b2'.repeat(32);
  await registerPushDevice(env, { id: 'a', sessionId: ended.id }, { platform: 'ios', token: endedToken });
  const delivered: Array<[PushDevice, DecisionNotice]> = [];
  const deliveries = await notifyDecision(env, 'a', { decisionKey: 'decision:home1', boat: 'mac' }, async (device, notice) => { delivered.push([device, notice]); return 'sent'; });
  expect(deliveries).toEqual(['sent', 'sent']);
  expect(delivered.map(([device]) => device.token).sort()).toEqual([IOS_TOKEN, ANDROID_TOKEN].sort());
  expect(await notifyDecision(env, 'b', { decisionKey: 'decision:home1' }, async () => 'sent')).toEqual([]);
});

it('deletes a token the push service reports as invalid, and keeps one that failed for another reason', async () => {
  const session = await fixtureSession();
  await registerPushDevice(env, { id: 'a', sessionId: session }, { platform: 'ios', token: IOS_TOKEN });
  await registerPushDevice(env, { id: 'a', sessionId: session }, { platform: 'android', token: ANDROID_TOKEN });
  await notifyDecision(env, 'a', { decisionKey: 'k' }, async (device) => (device.platform === 'ios' ? 'stale-token' : 'failed'));
  expect(await storedTokens()).toEqual([ANDROID_TOKEN]);
});

it('signs an APNs request with the team key and sends no decision content', async () => {
  const { pair, env: apns } = await apnsCredentials();
  const replies = [new Response(null, { status: 200 }), new Response(null, { status: 410 }), Response.json({ reason: 'BadDeviceToken' }, { status: 400 }), Response.json({ reason: 'InternalServerError' }, { status: 500 })];
  const { fetcher, sent } = recordingFetch(() => replies.shift()!);
  const send = pushSender({ ...env, ...apns } as PushEnv, fetcher);
  const notice = await decisionNotice({ decisionKey: 'decision:home1', boat: 'mac' });
  expect(await send({ platform: 'ios', token: IOS_TOKEN }, notice)).toBe('sent');
  expect(await send({ platform: 'ios', token: IOS_TOKEN }, notice)).toBe('stale-token');
  expect(await send({ platform: 'ios', token: IOS_TOKEN }, notice)).toBe('stale-token');
  expect(await send({ platform: 'ios', token: IOS_TOKEN }, notice)).toBe('failed');
  const [first] = sent;
  expect(first!.url).toBe(`https://api.sandbox.push.apple.com/3/device/${IOS_TOKEN}`);
  expect(Object.fromEntries(['apns-topic', 'apns-push-type', 'apns-priority', 'apns-collapse-id'].map((h) => [h, first!.headers.get(h)])))
    .toEqual({ 'apns-topic': 'dev.lobstah.glass', 'apns-push-type': 'alert', 'apns-priority': '10', 'apns-collapse-id': notice.collapseId });
  const jwt = first!.headers.get('authorization')!.replace(/^bearer /, '');
  expect(await jwtVerifies(jwt, pair.publicKey, { name: 'ECDSA', hash: 'SHA-256' })).toBe(true);
  expect(jwtClaims(jwt)).toMatchObject({ iss: 'TEAM123456' });
  expect(JSON.parse(first!.body)).toEqual({ aps: { alert: { title: 'Decision waiting', body: 'mac is waiting for your answer' }, sound: 'default', 'content-available': 1 }, route: '#decision/decision%3Ahome1' });
  expect(new Set(sent.map((r) => r.headers.get('authorization'))).size).toBe(1);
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
  expect(await send({ platform: 'android', token: ANDROID_TOKEN }, notice)).toBe('sent');
  expect(await send({ platform: 'android', token: ANDROID_TOKEN }, notice)).toBe('stale-token');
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
  expect(await send({ platform: 'ios', token: IOS_TOKEN }, notice)).toBe('unconfigured');
  expect(await send({ platform: 'android', token: ANDROID_TOKEN }, notice)).toBe('unconfigured');
  expect(sent).toEqual([]);
});

it('notifies the signed-in phone once when a run publishes a decision, without its question or options', async () => {
  const { env: apns } = await apnsCredentials();
  await runInDurableObject(env.ACCOUNTS.getByName('a'), (instance: Account) => {
    const holder = instance as unknown as { env: PushEnv };
    holder.env = { ...holder.env, ...apns };
  });
  await registerPushDevice(env, { id: 'a', sessionId: await fixtureSession() }, { platform: 'ios', token: IOS_TOKEN });
  const apnsRequests: SentRequest[] = [];
  const real = globalThis.fetch;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (!url.startsWith('https://api.sandbox.push.apple.com/')) return real(input, init);
    apnsRequests.push({ url, headers: new Headers(init?.headers), body: String(init?.body) });
    return new Response(null, { status: 200 });
  });
  const helm = JSON.parse(await env.ACCOUNTS.getByName('a').handle(JSON.stringify({ account: 'a', helm: true, personId: 'a', token: person, method: 'POST', path: 'boats', key: 'push-boat',
    body: { name: 'fisher', permissions: ['work', 'helm', 'read'] } }))).value as { token: string };
  expect((await call('helm/take', { session: 'seat', grounds: 'harbor' }, helm.token)).status).toBe(200);
  expect((await call('documents', { id: 'ship-it', kind: 'decision', title: QUESTION, options: ['Ship it', 'Hold'], grounds: 'harbor' }, helm.token)).status).toBe(200);
  expect((await call('documents/ship-it/publish', {}, helm.token)).status).toBe(200);
  expect((await call('documents/ship-it/publish', {}, helm.token)).status).not.toBe(200);
  await vi.waitFor(() => expect(apnsRequests).toHaveLength(1));
  expect(JSON.parse(apnsRequests[0]!.body)).toEqual({ aps: { alert: { title: 'Decision waiting', body: 'A run is waiting for your answer' }, sound: 'default', 'content-available': 1 }, route: '#decision/ship-it' });
  expect(apnsRequests[0]!.body).not.toContain('Ship');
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
