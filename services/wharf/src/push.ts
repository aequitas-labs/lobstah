import { personSessionLive } from './auth.js';
import { digest, object, requireThat } from './protocol.js';

export type PushPlatform = 'android' | 'ios';
export type PushEnv = Env & { FCM_SERVICE_ACCOUNT?: string };
export type Delivery = 'sent' | 'stale-token' | 'failed' | 'unconfigured';
export interface PushToken { provider: 'fcm'; token: string; platform: PushPlatform }
export type PushDevice = PushToken;
export interface DecisionAlert { decisionKey: string; boat?: string }
export interface DecisionNotice { title: string; body: string; route: string; collapseId: string }
export type PushSender = (device: PushDevice, notice: DecisionNotice) => Promise<Delivery>;
type Fetcher = typeof fetch;
type Person = { id: string; sessionId: string };
type StoredDevice = PushDevice & { sessionId: string };
interface ServiceAccount { project_id: string; client_email: string; private_key: string; token_uri: string }
interface IssuedToken { token: string; until: number; issuer: string }

export const decisionAlertSchema = 'CREATE TABLE IF NOT EXISTS decision_alerts (key TEXT PRIMARY KEY, at INTEGER NOT NULL);';
export const decisionAlertTables = ['decision_alerts'];
export const DECISION_ALERT_KEEP_MS = 30 * 24 * 60 * 60_000;

const FCM_TOKEN = /^[A-Za-z0-9_:-]{20,4096}$/;
const LEGACY_APNS_TOKEN = /^[0-9a-f]{64,200}$/i;
const ANDROID_DECISION_CHANNEL = 'decisions';
export const WIDGET_REFRESH_DATA = { widget: 'refresh' } as const;
const FCM_SCOPE = 'https://www.googleapis.com/auth/firebase.messaging';
const RSA_SIGNING = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' } as const;

export function pushDeviceInput(body: unknown): PushDevice {
  const b = object(body);
  const platform = b.platform;
  requireThat(platform === 'android' || platform === 'ios', 400, 'platform must be android or ios');
  requireThat(b.provider === 'fcm', 400, 'provider must be fcm');
  requireThat(typeof b.token === 'string' && FCM_TOKEN.test(b.token) && !(platform === 'ios' && LEGACY_APNS_TOKEN.test(b.token)), 400, 'invalid device token');
  return { provider: 'fcm', token: b.token, platform };
}

export async function registerPushDevice(env: Env, person: Person, device: PushDevice, now = Date.now()): Promise<void> {
  await env.AUTH_DB.prepare('INSERT INTO pushDevice (token, provider, platform, personId, sessionId, createdAt) VALUES (?,?,?,?,?,?) ON CONFLICT(token) DO UPDATE SET provider=excluded.provider, platform=excluded.platform, personId=excluded.personId, sessionId=excluded.sessionId, createdAt=excluded.createdAt')
    .bind(device.token, device.provider, device.platform, person.id, person.sessionId, now).run();
}

export async function removePushDevice(env: Env, person: Person, token: string): Promise<void> {
  await env.AUTH_DB.prepare('DELETE FROM pushDevice WHERE token=? AND personId=?').bind(token, person.id).run();
}

export const decisionRoute = (decisionKey: string): string => `#decision/${encodeURIComponent(decisionKey)}`;

export async function decisionNotice(alert: DecisionAlert): Promise<DecisionNotice> {
  return {
    title: 'Decision waiting',
    body: alert.boat ? `${alert.boat} is waiting for your answer` : 'A run is waiting for your answer',
    route: decisionRoute(alert.decisionKey),
    collapseId: await digest(`decision:${alert.decisionKey}`),
  };
}

export async function notifyDecision(env: PushEnv, personId: string, alert: DecisionAlert, send: PushSender = pushSender(env)): Promise<Delivery[]> {
  const { results } = await env.AUTH_DB.prepare("SELECT token, provider, platform, sessionId FROM pushDevice WHERE personId=? AND provider='fcm'").bind(personId).all<StoredDevice>();
  const live = [];
  for (const device of results) if (await personSessionLive(env, personId, device.sessionId)) live.push(device);
  if (!live.length) return [];
  const notice = await decisionNotice(alert);
  return Promise.all(live.map(async (device) => {
    const delivery = await send({ provider: device.provider, token: device.token, platform: device.platform }, notice).catch((): Delivery => 'failed');
    if (delivery === 'stale-token') await env.AUTH_DB.prepare('DELETE FROM pushDevice WHERE token=?').bind(device.token).run();
    return delivery;
  }));
}

export function pushSender(env: PushEnv, fetcher: Fetcher = fetch): PushSender {
  return (device, notice) => sendFcm(env, device, notice, fetcher);
}

let fcmAccess: IssuedToken | undefined;

export function forgetIssuedPushTokens(): void {
  fcmAccess = undefined;
}

async function sendFcm(env: PushEnv, device: PushDevice, notice: DecisionNotice, fetcher: Fetcher): Promise<Delivery> {
  if (!env.FCM_SERVICE_ACCOUNT) return 'unconfigured';
  const account = JSON.parse(env.FCM_SERVICE_ACCOUNT) as ServiceAccount;
  const delivery = await postFcm(account, fetcher, {
    token: device.token,
    notification: { title: notice.title, body: notice.body },
    data: { route: notice.route },
    ...(device.platform === 'android'
      ? { android: { priority: 'HIGH', collapse_key: notice.collapseId, notification: { tag: notice.collapseId, channel_id: ANDROID_DECISION_CHANNEL } } }
      : { apns: {
        headers: { 'apns-push-type': 'alert', 'apns-priority': '10', 'apns-collapse-id': notice.collapseId },
        payload: { aps: { alert: { title: notice.title, body: notice.body }, badge: 1, sound: 'default', 'content-available': 1, 'mutable-content': 1, 'thread-id': notice.collapseId, category: 'decisions' } },
      } }),
  });
  if (delivery === 'sent' && device.platform === 'android') await postFcm(account, fetcher, { token: device.token, data: WIDGET_REFRESH_DATA, android: { priority: 'NORMAL' } }).catch(() => 'failed');
  return delivery;
}

async function postFcm(account: ServiceAccount, fetcher: Fetcher, message: Record<string, unknown>): Promise<Delivery> {
  const access = await fcmAccessToken(account, fetcher);
  const response = await fetcher(`https://fcm.googleapis.com/v1/projects/${encodeURIComponent(account.project_id)}/messages:send`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${access}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ message }),
  });
  if (response.ok) return 'sent';
  return response.status === 404 || fcmErrorCodes(await response.json().catch(() => ({}))).includes('UNREGISTERED') ? 'stale-token' : 'failed';
}

function fcmErrorCodes(body: unknown): string[] {
  const details = (body as { error?: { details?: { errorCode?: unknown }[] } }).error?.details;
  return Array.isArray(details) ? details.flatMap((d) => (typeof d?.errorCode === 'string' ? [d.errorCode] : [])) : [];
}

async function fcmAccessToken(account: ServiceAccount, fetcher: Fetcher, now = Date.now()): Promise<string> {
  if (fcmAccess && fcmAccess.issuer === account.client_email && fcmAccess.until > now + 60_000) return fcmAccess.token;
  const issuedAt = Math.floor(now / 1000);
  const assertion = await signedJwt({ alg: 'RS256', typ: 'JWT' }, { iss: account.client_email, scope: FCM_SCOPE, aud: account.token_uri, iat: issuedAt, exp: issuedAt + 3600 },
    await signingKey(account.private_key, RSA_SIGNING), RSA_SIGNING);
  const response = await fetcher(account.token_uri, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }),
  });
  if (!response.ok) throw new Error(`FCM sign-in failed with ${response.status}`);
  const granted = await response.json() as { access_token: string; expires_in: number };
  fcmAccess = { token: granted.access_token, until: now + granted.expires_in * 1000, issuer: account.client_email };
  return granted.access_token;
}

async function signingKey(pem: string, algorithm: typeof RSA_SIGNING): Promise<CryptoKey> {
  const der = Uint8Array.from(atob(pem.replace(/-----[A-Z ]+-----/g, '').replace(/\s+/g, '')), (c) => c.charCodeAt(0));
  return crypto.subtle.importKey('pkcs8', der, algorithm, false, ['sign']);
}

async function signedJwt(header: object, claims: object, key: CryptoKey, algorithm: typeof RSA_SIGNING): Promise<string> {
  const unsigned = `${base64Url(JSON.stringify(header))}.${base64Url(JSON.stringify(claims))}`;
  const signature = await crypto.subtle.sign(algorithm, key, new TextEncoder().encode(unsigned));
  return `${unsigned}.${base64Url(new Uint8Array(signature))}`;
}

function base64Url(value: string | Uint8Array): string {
  const bytes = typeof value === 'string' ? new TextEncoder().encode(value) : value;
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
