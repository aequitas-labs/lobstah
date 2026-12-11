import { Capacitor, registerPlugin } from '@capacitor/core';
import { HttpError, json } from './api.js';
import type { AuthState } from './auth-screen.js';

interface BrowserSignInResult {
  returnUrl?: string;
  cancelled?: boolean;
}

interface GlassSignInPlugin {
  open(options: { url: string }): Promise<BrowserSignInResult | undefined>;
}

interface PendingAppSignIn {
  state: string;
  verifier: string;
}

export type AppSignInResult = { destination: string } | { failure: AuthState };

const glassSignIn = registerPlugin<GlassSignInPlugin>('GlassSignIn');
const PENDING_APP_SIGN_IN = 'lobstah-app-sign-in';
export const APP_SIGN_IN_RETURN = '/app-auth/return';
const FAILURES: Record<string, AuthState> = { cancelled: 'cancelled', denied: 'denied', expired: 'expired' };

export function inGlassApp(): boolean {
  return Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('GlassSignIn');
}

function base64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function randomToken(): string {
  return base64url(crypto.getRandomValues(new Uint8Array(32)));
}

function readPending(): PendingAppSignIn | undefined {
  try {
    const pending: unknown = JSON.parse(localStorage.getItem(PENDING_APP_SIGN_IN) ?? 'null');
    if (pending && typeof pending === 'object' && typeof (pending as PendingAppSignIn).state === 'string' && typeof (pending as PendingAppSignIn).verifier === 'string') return pending as PendingAppSignIn;
  } catch {
    return undefined;
  }
  return undefined;
}

export function forgetAppSignIn(): void {
  localStorage.removeItem(PENDING_APP_SIGN_IN);
}

export async function startAppSignIn(destination: URL): Promise<'opened' | 'cancelled'> {
  const pending: PendingAppSignIn = { state: randomToken(), verifier: randomToken() };
  const challenge = base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(pending.verifier))));
  localStorage.setItem(PENDING_APP_SIGN_IN, JSON.stringify(pending));
  const { url } = await json<{ url: string }>('/api/auth/app/start', { state: pending.state, challenge, destination: destination.pathname + destination.search + destination.hash });
  const result: BrowserSignInResult = (await glassSignIn.open({ url })) ?? {};
  if (result.cancelled) {
    forgetAppSignIn();
    return 'cancelled';
  }
  if (result.returnUrl) {
    const returned = new URL(result.returnUrl);
    if (returned.origin === location.origin && returned.pathname === APP_SIGN_IN_RETURN) location.replace(returned.href);
  }
  return 'opened';
}

export function pendingAppSignInMatches(search: string): boolean {
  const state = new URLSearchParams(search).get('state');
  return !!state && readPending()?.state === state;
}

export async function finishAppSignIn(search: string): Promise<AppSignInResult> {
  const params = new URLSearchParams(search);
  const pending = readPending();
  forgetAppSignIn();
  history.replaceState(null, '', APP_SIGN_IN_RETURN);
  const code = params.get('code');
  if (!pending || params.get('state') !== pending.state) return { failure: 'expired' };
  const error = params.get('error');
  if (error || !code) return { failure: FAILURES[error ?? ''] ?? 'error' };
  try {
    return await json<{ destination: string }>('/api/auth/app/redeem', { code, state: pending.state, verifier: pending.verifier });
  } catch (e) {
    return { failure: e instanceof HttpError && e.status === 403 ? 'denied' : e instanceof HttpError && e.status === 400 ? 'expired' : 'error' };
  }
}
