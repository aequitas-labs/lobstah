import { createAuthEndpoint, APIError } from 'better-auth/api';
import { setSessionCookie } from 'better-auth/cookies';
import type { BetterAuthPlugin } from 'better-auth';
import { z } from 'zod';
import { authOrigins, invitedPerson, personSession, wharfAuth } from './auth.js';
import { ApiError, digest } from './protocol.js';

export const APP_SIGN_IN_BEGIN = '/app-auth/begin';
export const APP_SIGN_IN_COMPLETE = '/app-auth/complete/';
export const APP_SIGN_IN_RETURN = '/app-auth/return';

type Milliseconds = number;
const ATTEMPT_LIFETIME: Milliseconds = 10 * 60_000;
const CODE_LIFETIME: Milliseconds = 2 * 60_000;
const BINDING_COOKIE = 'glass_app_sign_in';
const BINDING_PATH = '/api/auth/app';
const RANDOM_TOKEN = /^[A-Za-z0-9_-]{43,128}$/;
const S256_CHALLENGE = /^[A-Za-z0-9_-]{43}$/;
const ATTEMPT_ID = /^[A-Za-z0-9_-]{43}$/;
const DESTINATION_PATH = /^\/(device|passkey|report\/[A-Za-z0-9_-]{1,128})?$/;
const DESTINATION_HASH = /^(#[A-Za-z0-9/_-]{1,200})?$/;

export type AppSignInFailure = 'cancelled' | 'denied' | 'expired' | 'error';

interface AttemptRow {
  state: string;
}

interface RedeemedAttempt {
  userId: string;
  destination: string;
}

function base64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function randomToken(): string {
  return base64url(crypto.getRandomValues(new Uint8Array(32)));
}

export async function s256(verifier: string): Promise<string> {
  return base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
}

export function appDestination(candidate: string, glass: string): string {
  try {
    const target = new URL(candidate, glass);
    if (target.origin === glass && DESTINATION_PATH.test(target.pathname) && target.search.length <= 512 && DESTINATION_HASH.test(target.hash)) {
      return target.pathname + target.search + target.hash;
    }
  } catch {
    return '/';
  }
  return '/';
}

function refuse(error: string, description: string): never {
  throw new APIError('BAD_REQUEST', { error, error_description: description });
}

const PRIVATE_REDIRECT_HEADERS: Record<string, string> = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' };

function redirect(location: string, cookies: string[] = []): Response {
  const headers = new Headers({ ...PRIVATE_REDIRECT_HEADERS, Location: location });
  for (const cookie of cookies) headers.append('Set-Cookie', cookie);
  return new Response(null, { status: 302, headers });
}

function returnLocation(glass: string, params: Record<string, string>): string {
  const target = new URL(APP_SIGN_IN_RETURN, glass);
  for (const [key, value] of Object.entries(params)) target.searchParams.set(key, value);
  return target.href;
}

export function appSignInFailure(error: string | null): AppSignInFailure {
  if (error === 'access_denied') return 'cancelled';
  if (error === 'invite_required') return 'denied';
  if (error && /^(state_not_found|state_mismatch|state_expired|invalid_state|invalid_callback_request)$/.test(error)) return 'expired';
  return 'error';
}

export function appSignIn(env: Env, glass: string) {
  const secure = glass.startsWith('https:');
  return {
    id: 'glass-app-sign-in',
    endpoints: {
      startAppSignIn: createAuthEndpoint('/app/start', {
        method: 'POST', requireHeaders: true,
        body: z.object({ state: z.string().regex(RANDOM_TOKEN), challenge: z.string().regex(S256_CHALLENGE), destination: z.string().max(1024) }).strict(),
      }, async (ctx) => {
        const attempt = randomToken();
        const binding = randomToken();
        const now = Date.now();
        await env.AUTH_DB.prepare('INSERT INTO appSignIn (id,state,challenge,bindingHash,destination,status,expiresAt,createdAt) VALUES (?,?,?,?,?,?,?,?)')
          .bind(attempt, ctx.body.state, ctx.body.challenge, await digest(binding), appDestination(ctx.body.destination, glass), 'pending', now + ATTEMPT_LIFETIME, now).run();
        await env.AUTH_DB.prepare('DELETE FROM appSignIn WHERE expiresAt<?').bind(now).run();
        ctx.setCookie(BINDING_COOKIE, binding, { httpOnly: true, secure, sameSite: 'strict', path: BINDING_PATH, maxAge: ATTEMPT_LIFETIME / 1000 });
        return ctx.json({ url: `${glass}${APP_SIGN_IN_BEGIN}?attempt=${attempt}` });
      }),
      redeemAppSignIn: createAuthEndpoint('/app/redeem', {
        method: 'POST', requireHeaders: true,
        body: z.object({ code: z.string().regex(RANDOM_TOKEN), state: z.string().regex(RANDOM_TOKEN), verifier: z.string().regex(RANDOM_TOKEN) }).strict(),
      }, async (ctx) => {
        const binding = ctx.getCookie(BINDING_COOKIE);
        ctx.setCookie(BINDING_COOKIE, '', { httpOnly: true, secure, sameSite: 'strict', path: BINDING_PATH, maxAge: 0 });
        if (!binding) refuse('sign_in_expired', 'Sign in again from this app.');
        const redeemed = await env.AUTH_DB.prepare("UPDATE appSignIn SET status='redeemed' WHERE codeHash=? AND state=? AND bindingHash=? AND challenge=? AND status='authorized' AND expiresAt>? RETURNING userId, destination")
          .bind(await digest(ctx.body.code), ctx.body.state, await digest(binding), await s256(ctx.body.verifier), Date.now()).first<RedeemedAttempt>();
        if (!redeemed) refuse('sign_in_expired', 'Sign in again from this app.');
        if (!await invitedPerson(env, redeemed.userId)) throw new APIError('FORBIDDEN', { error: 'invite_required', error_description: 'This wharf is invite-only. Ask its operator for an invitation.' });
        const user = await ctx.context.internalAdapter.findUserById(redeemed.userId);
        if (!user) refuse('sign_in_expired', 'Sign in again from this app.');
        const session = await ctx.context.internalAdapter.createSession(user.id);
        await setSessionCookie(ctx, { session, user });
        return ctx.json({ destination: redeemed.destination });
      }),
    },
  } satisfies BetterAuthPlugin;
}

export async function beginAppSignIn(request: Request, env: Env): Promise<Response> {
  const { glass } = authOrigins(env);
  const attempt = new URL(request.url).searchParams.get('attempt') ?? '';
  const pending = ATTEMPT_ID.test(attempt) && await env.AUTH_DB.prepare("SELECT state FROM appSignIn WHERE id=? AND status='pending' AND expiresAt>?").bind(attempt, Date.now()).first<AttemptRow>();
  if (!pending) return redirect(returnLocation(glass, { error: 'expired' }));
  const finish = `${glass}${APP_SIGN_IN_COMPLETE}${attempt}`;
  const signIn = await wharfAuth(env).handler(new Request(`${glass}/api/auth/sign-in/social`, {
    method: 'POST',
    headers: { Origin: glass, 'Content-Type': 'application/json', Cookie: request.headers.get('Cookie') ?? '' },
    body: JSON.stringify({ provider: 'github', callbackURL: finish, errorCallbackURL: finish }),
  }));
  const started = signIn.ok ? await signIn.json<{ url?: unknown }>() : {};
  if (typeof started.url !== 'string') return redirect(returnLocation(glass, { state: pending.state, error: 'error' }));
  return redirect(started.url, signIn.headers.getSetCookie());
}

export async function completeAppSignIn(request: Request, env: Env): Promise<Response> {
  const { glass } = authOrigins(env);
  const url = new URL(request.url);
  const attempt = url.pathname.slice(APP_SIGN_IN_COMPLETE.length);
  const row = ATTEMPT_ID.test(attempt) && await env.AUTH_DB.prepare('SELECT state FROM appSignIn WHERE id=?').bind(attempt).first<AttemptRow>();
  if (!row) return redirect(returnLocation(glass, { error: 'expired' }));
  const fail = async (failure: AppSignInFailure): Promise<Response> => {
    await env.AUTH_DB.prepare("UPDATE appSignIn SET status='failed' WHERE id=? AND status='pending'").bind(attempt).run();
    return redirect(returnLocation(glass, { state: row.state, error: failure }));
  };
  if (url.searchParams.has('error')) return fail(appSignInFailure(url.searchParams.get('error')));
  let person: { id: string };
  try {
    person = await personSession(env, new Headers({ Cookie: request.headers.get('Cookie') ?? '' }));
  } catch (e) {
    return fail(e instanceof ApiError && e.status === 403 ? 'denied' : e instanceof ApiError && e.status === 401 ? 'expired' : 'error');
  }
  const code = randomToken();
  const now = Date.now();
  const authorized = await env.AUTH_DB.prepare("UPDATE appSignIn SET status='authorized', userId=?, codeHash=?, expiresAt=MIN(expiresAt, ?) WHERE id=? AND status='pending' AND expiresAt>?")
    .bind(person.id, await digest(code), now + CODE_LIFETIME, attempt, now).run();
  if (!authorized.meta.changes) return fail('expired');
  return redirect(returnLocation(glass, { code, state: row.state }));
}
