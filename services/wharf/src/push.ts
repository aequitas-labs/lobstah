import { personSessionLive } from './auth.js';
import { digest, object, requireThat } from './protocol.js';

export type PushPlatform = 'android' | 'ios';
export type PushEnv = Env & { FCM_SERVICE_ACCOUNT?: string; APNS_AUTH_KEY?: string; APNS_KEY_ID?: string; APNS_TEAM_ID?: string; APNS_TOPIC?: string; APNS_HOST?: string };
export type Delivery = 'sent' | 'stale-token' | 'failed' | 'unconfigured';
export interface PushDevice { token: string; platform: PushPlatform }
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

const DEVICE_TOKEN: Record<PushPlatform, RegExp> = { android: /^[A-Za-z0-9_:-]{20,4096}$/, ios: /^[0-9a-f]{64,200}$/i };
const ANDROID_DECISION_CHANNEL = 'decisions';
export const WIDGET_REFRESH_DATA = { widget: 'refresh' } as const;
const FCM_SCOPE = 'https://www.googleapis.com/auth/firebase.messaging';
const APNS_PRODUCTION_HOST = 'api.push.apple.com';
const APNS_TOKEN_LIFETIME_MS = 40 * 60_000;
const RSA_SIGNING = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' } as const;
const EC_SIGNING = { name: 'ECDSA', namedCurve: 'P-256', hash: 'SHA-256' } as const;

export function pushDeviceInput(body: unknown): PushDevice {
  const b = object(body);
  const platform = b.platform;
  requireThat(platform === 'android' || platform === 'ios', 400, 'platform must be android or ios');
  requireThat(typeof b.token === 'string' && DEVICE_TOKEN[platform].test(b.token), 400, 'invalid device token');
  return { token: platform === 'ios' ? b.token.toLowerCase() : b.token, platform };
}

export async function registerPushDevice(env: Env, person: Person, device: PushDevice, now = Date.now()): Promise<void> {
  await env.AUTH_DB.prepare('INSERT INTO pushDevice (token, platform, personId, sessionId, createdAt) VALUES (?,?,?,?,?) ON CONFLICT(token) DO UPDATE SET platform=excluded.platform, personId=excluded.personId, sessionId=excluded.sessionId, createdAt=excluded.createdAt')
    .bind(device.token, device.platform, person.id, person.sessionId, now).run();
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
  const { results } = await env.AUTH_DB.prepare('SELECT token, platform, sessionId FROM pushDevice WHERE personId=?').bind(personId).all<StoredDevice>();
  const live = [];
  for (const device of results) if (await personSessionLive(env, personId, device.sessionId)) live.push(device);
  if (!live.length) return [];
  const notice = await decisionNotice(alert);
  return Promise.all(live.map(async (device) => {
    const delivery = await send({ token: device.token, platform: device.platform }, notice).catch((): Delivery => 'failed');
    if (delivery === 'stale-token') await env.AUTH_DB.prepare('DELETE FROM pushDevice WHERE token=?').bind(device.token).run();
    return delivery;
  }));
}

export function pushSender(env: PushEnv, fetcher: Fetcher = fetch): PushSender {
  return (device, notice) => device.platform === 'android' ? sendFcm(env, device.token, notice, fetcher) : sendApns(env, device.token, notice, fetcher);
}

let fcmAccess: IssuedToken | undefined;
let apnsAuthorization: IssuedToken | undefined;

export function forgetIssuedPushTokens(): void {
  fcmAccess = undefined;
  apnsAuthorization = undefined;
}

async function sendFcm(env: PushEnv, token: string, notice: DecisionNotice, fetcher: Fetcher): Promise<Delivery> {
  if (!env.FCM_SERVICE_ACCOUNT) return 'unconfigured';
  const account = JSON.parse(env.FCM_SERVICE_ACCOUNT) as ServiceAccount;
  const delivery = await postFcm(account, fetcher, {
    token,
    notification: { title: notice.title, body: notice.body },
    data: { route: notice.route },
    android: { priority: 'HIGH', collapse_key: notice.collapseId, notification: { tag: notice.collapseId, channel_id: ANDROID_DECISION_CHANNEL } },
  });
  if (delivery === 'sent') await postFcm(account, fetcher, { token, data: WIDGET_REFRESH_DATA, android: { priority: 'NORMAL' } }).catch(() => 'failed');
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

async function sendApns(env: PushEnv, token: string, notice: DecisionNotice, fetcher: Fetcher): Promise<Delivery> {
  if (!env.APNS_AUTH_KEY || !env.APNS_KEY_ID || !env.APNS_TEAM_ID || !env.APNS_TOPIC) return 'unconfigured';
  const authorization = await apnsToken(env.APNS_AUTH_KEY, env.APNS_KEY_ID, env.APNS_TEAM_ID);
  const response = await fetcher(`https://${env.APNS_HOST || APNS_PRODUCTION_HOST}/3/device/${token}`, {
    method: 'POST',
    headers: {
      authorization: `bearer ${authorization}`,
      'apns-topic': env.APNS_TOPIC,
      'apns-push-type': 'alert',
      'apns-priority': '10',
      'apns-collapse-id': notice.collapseId,
    },
    body: JSON.stringify({ aps: { alert: { title: notice.title, body: notice.body }, sound: 'default', 'content-available': 1 }, route: notice.route }),
  });
  if (response.ok) return 'sent';
  if (response.status === 410) return 'stale-token';
  const reason = (await response.json().catch(() => ({})) as { reason?: string }).reason;
  return reason === 'BadDeviceToken' || reason === 'Unregistered' ? 'stale-token' : 'failed';
}

async function apnsToken(key: string, keyId: string, teamId: string, now = Date.now()): Promise<string> {
  if (apnsAuthorization && apnsAuthorization.issuer === `${teamId}.${keyId}` && apnsAuthorization.until > now) return apnsAuthorization.token;
  const token = await signedJwt({ alg: 'ES256', kid: keyId }, { iss: teamId, iat: Math.floor(now / 1000) }, await signingKey(key, EC_SIGNING), EC_SIGNING);
  apnsAuthorization = { token, until: now + APNS_TOKEN_LIFETIME_MS, issuer: `${teamId}.${keyId}` };
  return token;
}

async function signingKey(pem: string, algorithm: typeof RSA_SIGNING | typeof EC_SIGNING): Promise<CryptoKey> {
  const der = Uint8Array.from(atob(pem.replace(/-----[A-Z ]+-----/g, '').replace(/\s+/g, '')), (c) => c.charCodeAt(0));
  return crypto.subtle.importKey('pkcs8', der, algorithm, false, ['sign']);
}

async function signedJwt(header: object, claims: object, key: CryptoKey, algorithm: typeof RSA_SIGNING | typeof EC_SIGNING): Promise<string> {
  const unsigned = `${base64Url(JSON.stringify(header))}.${base64Url(JSON.stringify(claims))}`;
  const signature = await crypto.subtle.sign(algorithm.name === 'ECDSA' ? { name: 'ECDSA', hash: 'SHA-256' } : algorithm, key, new TextEncoder().encode(unsigned));
  return `${unsigned}.${base64Url(new Uint8Array(signature))}`;
}

function base64Url(value: string | Uint8Array): string {
  const bytes = typeof value === 'string' ? new TextEncoder().encode(value) : value;
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
