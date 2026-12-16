import { env, SELF } from 'cloudflare:test';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { appAssociation } from '../src/app-links.js';
import { randomToken, s256 } from '../src/app-sign-in.js';
import { authFixtures } from './auth-fixture.js';

const GLASS = 'https://glass.test';

interface AppAttempt {
  state: string;
  verifier: string;
  binding: string;
  beginUrl: string;
}

const cookies = (response: Response): string => response.headers.getSetCookie().map((cookie) => cookie.split(';')[0]).join('; ');

function stubGitHub(): void {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url === 'https://github.com/login/oauth/access_token') return Response.json({ access_token: 'app-stub', token_type: 'bearer', scope: 'read:user,user:email' });
    if (url === 'https://api.github.com/user') return Response.json({ id: 123, login: 'app-test', name: 'App Test', email: 'a@example.test', avatar_url: null });
    if (url === 'https://api.github.com/user/emails') return Response.json([{ email: 'a@example.test', primary: true, verified: true }]);
    throw new Error('unexpected OAuth destination');
  });
}

async function startAttempt(destination = '/report/weekly#card/c12', origin = GLASS): Promise<AppAttempt> {
  const verifier = randomToken();
  const state = randomToken();
  const response = await SELF.fetch(`${GLASS}/api/auth/app/start`, {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ state, challenge: await s256(verifier), destination }),
  });
  expect(response.status).toBe(200);
  const { url } = await response.json<{ url: string }>();
  return { state, verifier, binding: cookies(response), beginUrl: url };
}

async function signInInBrowser(attempt: AppAttempt, githubError?: string): Promise<URL> {
  const begin = await SELF.fetch(attempt.beginUrl, { redirect: 'manual' });
  expect(begin.status).toBe(302);
  expect(begin.headers.get('cache-control')).toBe('no-store');
  expect(begin.headers.get('referrer-policy')).toBe('no-referrer');
  const github = new URL(begin.headers.get('Location')!);
  expect(github.origin + github.pathname).toBe('https://github.com/login/oauth/authorize');
  const oauthState = github.searchParams.get('state')!;
  const query = githubError ? `error=${githubError}&state=${encodeURIComponent(oauthState)}` : `code=stub&state=${encodeURIComponent(oauthState)}`;
  const callback = await SELF.fetch(`${GLASS}/api/auth/callback/github?${query}`, { redirect: 'manual', headers: { Cookie: cookies(begin) } });
  expect(callback.status).toBe(302);
  const complete = await SELF.fetch(new URL(callback.headers.get('Location')!, GLASS), { redirect: 'manual', headers: { Cookie: cookies(callback) } });
  expect(complete.status).toBe(302);
  return new URL(complete.headers.get('Location')!);
}

function redeem(attempt: Pick<AppAttempt, 'state' | 'verifier' | 'binding'>, code: string): Promise<Response> {
  return SELF.fetch(`${GLASS}/api/auth/app/redeem`, {
    method: 'POST',
    headers: { Origin: GLASS, 'Content-Type': 'application/json', Cookie: attempt.binding },
    body: JSON.stringify({ code, state: attempt.state, verifier: attempt.verifier }),
  });
}

const sessionCookies = (response: Response): string[] => response.headers.getSetCookie().filter((cookie) => /^(__Secure-)?better-auth\.session_token=/.test(cookie) && !/max-age=0/i.test(cookie));

beforeAll(authFixtures);
beforeEach(async () => {
  await env.AUTH_DB.exec('DELETE FROM appSignIn');
  await env.AUTH_DB.exec('DELETE FROM rateLimit');
  stubGitHub();
});
afterEach(() => {
  vi.restoreAllMocks();
});

it('returns a browser sign-in to the app as its own session at the intended destination', async () => {
  const attempt = await startAttempt();
  expect(new URL(attempt.beginUrl).pathname).toBe('/app-auth/begin');
  expect(attempt.binding).toMatch(/^glass_app_sign_in=/);
  const returned = await signInInBrowser(attempt);
  expect(returned.origin + returned.pathname).toBe(`${GLASS}/app-auth/return`);
  expect(returned.searchParams.get('state')).toBe(attempt.state);
  const response = await redeem(attempt, returned.searchParams.get('code')!);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ destination: '/report/weekly#card/c12' });
  const session = sessionCookies(response);
  expect(session).toHaveLength(1);
  expect(session[0]).toMatch(/HttpOnly/i);
  const glass = await SELF.fetch(`${GLASS}/api/glass`, { headers: { Cookie: session[0]!.split(';')[0]! } });
  expect(glass.status).toBe(200);
  const page = await SELF.fetch(returned.href);
  expect(page.status).toBe(200);
  expect(page.headers.get('referrer-policy')).toBe('no-referrer');
  expect(page.headers.get('cache-control')).toBe('no-store');
});

it('refuses a replayed code without creating a second session', async () => {
  const attempt = await startAttempt();
  const code = (await signInInBrowser(attempt)).searchParams.get('code')!;
  expect((await redeem(attempt, code)).status).toBe(200);
  const replay = await redeem(attempt, code);
  expect(replay.status).toBe(400);
  expect(sessionCookies(replay)).toEqual([]);
});

it('refuses a code with the wrong verifier, state or WebView binding', async () => {
  const attempt = await startAttempt();
  const code = (await signInInBrowser(attempt)).searchParams.get('code')!;
  for (const wrong of [
    { ...attempt, verifier: randomToken() },
    { ...attempt, state: randomToken() },
    { ...attempt, binding: `glass_app_sign_in=${randomToken()}` },
    { ...attempt, binding: '' },
  ]) {
    const response = await redeem(wrong, code);
    expect(response.status).toBe(400);
    expect(sessionCookies(response)).toEqual([]);
  }
  expect((await redeem(attempt, code)).status).toBe(200);
});

it('refuses a code bound to another attempt', async () => {
  const first = await startAttempt();
  const second = await startAttempt();
  const firstCode = (await signInInBrowser(first)).searchParams.get('code')!;
  const crossed = await redeem(second, firstCode);
  expect(crossed.status).toBe(400);
  expect(sessionCookies(crossed)).toEqual([]);
});

it('refuses an expired code', async () => {
  const attempt = await startAttempt();
  const code = (await signInInBrowser(attempt)).searchParams.get('code')!;
  await env.AUTH_DB.prepare('UPDATE appSignIn SET expiresAt=?').bind(Date.now() - 1).run();
  const response = await redeem(attempt, code);
  expect(response.status).toBe(400);
  expect(sessionCookies(response)).toEqual([]);
});

it('redeems a code once when the app sends it twice at the same time', async () => {
  const attempt = await startAttempt();
  const code = (await signInInBrowser(attempt)).searchParams.get('code')!;
  const responses = await Promise.all([redeem(attempt, code), redeem(attempt, code)]);
  expect(responses.map((response) => response.status).sort()).toEqual([200, 400]);
  expect(responses.flatMap(sessionCookies)).toHaveLength(1);
});

it('returns a cancelled browser sign-in to the app without a code', async () => {
  const attempt = await startAttempt();
  const returned = await signInInBrowser(attempt, 'access_denied');
  expect(Object.fromEntries(returned.searchParams)).toEqual({ state: attempt.state, error: 'cancelled' });
  const status = await env.AUTH_DB.prepare('SELECT status FROM appSignIn').first<{ status: string }>();
  expect(status?.status).toBe('failed');
});

it('sends an expired or unknown attempt back to the app instead of to GitHub', async () => {
  const unknown = await SELF.fetch(`${GLASS}/app-auth/begin?attempt=${randomToken()}`, { redirect: 'manual' });
  expect(new URL(unknown.headers.get('Location')!).search).toBe('?error=expired');
  const attempt = await startAttempt();
  await env.AUTH_DB.prepare('UPDATE appSignIn SET expiresAt=?').bind(Date.now() - 1).run();
  const expired = await SELF.fetch(attempt.beginUrl, { redirect: 'manual' });
  expect(new URL(expired.headers.get('Location')!).pathname).toBe('/app-auth/return');
});

it('keeps the destination on this glass', async () => {
  for (const [requested, stored] of [
    ['https://evil.test/report/weekly', '/'],
    ['/api/glass', '/'],
    ['//evil.test/', '/'],
    ['/passkey?boat=mac&pair=abc', '/passkey?boat=mac&pair=abc'],
    ['/#card/c7', '/#card/c7'],
  ]) {
    await startAttempt(requested);
    const row = await env.AUTH_DB.prepare('SELECT destination FROM appSignIn ORDER BY createdAt DESC LIMIT 1').first<{ destination: string }>();
    expect(row?.destination).toBe(stored);
    await env.AUTH_DB.exec('DELETE FROM appSignIn');
  }
});

it('starts an app sign-in only from the glass origin', async () => {
  const response = await SELF.fetch(`${GLASS}/api/auth/app/start`, {
    method: 'POST',
    headers: { Origin: 'https://evil.test', 'Content-Type': 'application/json' },
    body: JSON.stringify({ state: randomToken(), challenge: await s256(randomToken()), destination: '/' }),
  });
  expect(response.status).toBe(403);
  expect(await env.AUTH_DB.prepare('SELECT COUNT(*) AS n FROM appSignIn').first<{ n: number }>()).toEqual({ n: 0 });
});

it('rejects every request from an app session after it signs out', async () => {
  const attempt = await startAttempt();
  const code = (await signInInBrowser(attempt)).searchParams.get('code')!;
  const session = sessionCookies(await redeem(attempt, code))[0]!.split(';')[0]!;
  expect((await SELF.fetch(`${GLASS}/api/glass`, { headers: { Cookie: session } })).status).toBe(200);
  const signedOut = await SELF.fetch(`${GLASS}/api/auth/sign-out`, { method: 'POST', headers: { Cookie: session, Origin: GLASS, 'Content-Type': 'application/json' }, body: '{}' });
  expect(signedOut.status).toBe(200);
  expect((await SELF.fetch(`${GLASS}/api/glass`, { headers: { Cookie: session } })).status).toBe(401);
  const write = await SELF.fetch(`${GLASS}/api/glass/requests`, { method: 'POST', headers: { Cookie: session, Origin: GLASS, 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'message-helm', text: 'hi' }) });
  expect(write.status).toBe(401);
});

it.each(['android', 'ios'])('keeps a %s FCM token until sign-out or notifications are turned off', async (platform) => {
  const token = `fcm-ios-${'c3'.repeat(32)}`;
  const devices = () => env.AUTH_DB.prepare('SELECT token FROM pushDevice WHERE token=?').bind(token).all();
  const pushDevices = (session: string, method: 'POST' | 'DELETE', origin = GLASS) => SELF.fetch(`${GLASS}/api/glass/push-devices`, {
    method, headers: { Cookie: session, Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ provider: 'fcm', platform, token }),
  });
  const signIn = async () => {
    const attempt = await startAttempt();
    const code = (await signInInBrowser(attempt)).searchParams.get('code')!;
    return sessionCookies(await redeem(attempt, code))[0]!.split(';')[0]!;
  };
  const session = await signIn();
  expect((await pushDevices(session, 'POST', 'https://evil.test')).status).toBe(403);
  expect((await pushDevices(session, 'POST')).status).toBe(200);
  expect((await devices()).results).toHaveLength(1);
  expect((await pushDevices(session, 'DELETE')).status).toBe(200);
  expect((await devices()).results).toHaveLength(0);
  expect((await pushDevices(session, 'POST')).status).toBe(200);
  const signedOut = await SELF.fetch(`${GLASS}/api/auth/sign-out`, { method: 'POST', headers: { Cookie: session, Origin: GLASS, 'Content-Type': 'application/json' }, body: '{}' });
  expect(signedOut.status).toBe(200);
  expect((await devices()).results).toHaveLength(0);
  expect((await pushDevices(session, 'POST')).status).toBe(401);
});

it('issues the app a widget token that stops reading the attention feed when the app signs out', async () => {
  const attempt = await startAttempt();
  const code = (await signInInBrowser(attempt)).searchParams.get('code')!;
  const session = sessionCookies(await redeem(attempt, code))[0]!.split(';')[0]!;
  const issue = (origin: string) => SELF.fetch(`${GLASS}/api/glass/widget-token`, { method: 'POST', headers: { Cookie: session, Origin: origin, 'Content-Type': 'application/json' }, body: '{}' });
  expect((await issue('https://evil.test')).status).toBe(403);
  const issued = await (await issue(GLASS)).json<{ token: string; feed: string }>();
  expect(issued.feed).toBe(`${GLASS}/api/widget/attention`);
  const feed = () => SELF.fetch(issued.feed, { headers: { Authorization: `Bearer ${issued.token}` } });
  expect((await feed()).status).toBe(200);
  const signedOut = await SELF.fetch(`${GLASS}/api/auth/sign-out`, { method: 'POST', headers: { Cookie: session, Origin: GLASS, 'Content-Type': 'application/json' }, body: '{}' });
  expect(signedOut.status).toBe(200);
  expect((await feed()).status).toBe(401);
});

it('issues the app a helm message token that stops sending when the app signs out', async () => {
  const attempt = await startAttempt();
  const code = (await signInInBrowser(attempt)).searchParams.get('code')!;
  const session = sessionCookies(await redeem(attempt, code))[0]!.split(';')[0]!;
  const issue = (origin: string) => SELF.fetch(`${GLASS}/api/glass/helm-message-token`, { method: 'POST', headers: { Cookie: session, Origin: origin, 'Content-Type': 'application/json' }, body: '{}' });
  expect((await issue('https://evil.test')).status).toBe(403);
  const issued = await (await issue(GLASS)).json<{ token: string; messages: string }>();
  expect(issued.messages).toBe(`${GLASS}/api/helm/messages`);
  const message = (id: string) => SELF.fetch(issued.messages, { method: 'POST', headers: { Authorization: `Bearer ${issued.token}`, 'Idempotency-Key': id }, body: JSON.stringify({ id, text: 'Shared from Safari' }) });
  expect((await message('abcdef01-1234-4000-8000-abcdef0bb001')).status).toBe(201);
  const signedOut = await SELF.fetch(`${GLASS}/api/auth/sign-out`, { method: 'POST', headers: { Cookie: session, Origin: GLASS, 'Content-Type': 'application/json' }, body: '{}' });
  expect(signedOut.status).toBe(200);
  expect((await message('abcdef01-1234-4000-8000-abcdef0bb002')).status).toBe(401);
});

it('rejects an authenticated write from an untrusted HTTP origin', async () => {
  const attempt = await startAttempt();
  const code = (await signInInBrowser(attempt)).searchParams.get('code')!;
  const session = sessionCookies(await redeem(attempt, code))[0]!.split(';')[0]!;
  for (const headers of [{ Origin: 'https://evil.test' }, {}]) {
    const write = await SELF.fetch(`${GLASS}/api/glass/requests`, { method: 'POST', headers: { Cookie: session, 'Content-Type': 'application/json', ...headers }, body: JSON.stringify({ kind: 'message-helm', text: 'hi' }) });
    expect(write.status).toBe(403);
  }
});

it('publishes app associations only for configured identities', async () => {
  const empty = appAssociation('/.well-known/assetlinks.json', env);
  expect(await empty?.json()).toEqual([]);
  const configured = { ...env, ANDROID_APP_IDENTITIES: JSON.stringify([
    { package: 'dev.lobstah.glass.debug', fingerprints: ['AB:'.repeat(31) + 'AB', 'not-a-fingerprint'] },
    { package: 'Not A Package', fingerprints: ['AB:'.repeat(31) + 'AB'] },
  ]), APPLE_APP_IDS: JSON.stringify(['ABCDE12345.dev.lobstah.glass.debug', 'dev.lobstah.glass']) } as unknown as Env;
  expect(await appAssociation('/.well-known/assetlinks.json', configured)?.json()).toEqual([{
    relation: ['delegate_permission/common.handle_all_urls', 'delegate_permission/common.get_login_creds'],
    target: { namespace: 'android_app', package_name: 'dev.lobstah.glass.debug', sha256_cert_fingerprints: ['AB:'.repeat(31) + 'AB'] },
  }]);
  const apple = await appAssociation('/.well-known/apple-app-site-association', configured)!;
  expect(apple.headers.get('content-type')).toBe('application/json');
  expect(await apple.json()).toMatchObject({
    applinks: { details: [{ appIDs: ['ABCDE12345.dev.lobstah.glass.debug'], components: expect.arrayContaining([{ '/': '/app-auth/return' }, { '/': '/report/*' }]) }] },
    webcredentials: { apps: ['ABCDE12345.dev.lobstah.glass.debug'] },
  });
  const served = await SELF.fetch(`${GLASS}/.well-known/apple-app-site-association`, { redirect: 'manual' });
  expect(served.status).toBe(200);
  expect(await served.json()).toEqual({ applinks: { details: [] }, webcredentials: { apps: [] } });
});
