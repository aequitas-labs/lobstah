import { createAuthEndpoint, APIError } from 'better-auth/api';
import { setSessionCookie } from 'better-auth/cookies';
import type { BetterAuthPlugin } from 'better-auth';
import { z } from 'zod';
import { digest } from './protocol.js';
import { prepareReviewDemo } from './review-demo.js';

export type ReviewEnv = Env & { REVIEW_CREDENTIAL_VERIFIER?: string };

export const REVIEW_SIGN_IN_ROUTE = 'review/sign-in';
const REVIEW_PERSON_PREFIX = 'review-';
const MAX_PBKDF2_ITERATIONS = 100_000;
const VERIFIER = /^pbkdf2-sha256\$([1-9][0-9]{3,5})\$([A-Za-z0-9_-]{22,128})\$([A-Za-z0-9_-]{43})$/;

interface CredentialVerifier {
  iterations: number;
  salt: Uint8Array;
  hash: Uint8Array;
}

function fromBase64url(value: string): Uint8Array {
  const padded = value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (value.length % 4)) % 4);
  return Uint8Array.from(atob(padded), (character) => character.charCodeAt(0));
}

function parsedVerifier(value: string | undefined): CredentialVerifier | null {
  const match = value ? VERIFIER.exec(value.trim()) : null;
  if (!match) return null;
  const iterations = Number(match[1]);
  if (iterations > MAX_PBKDF2_ITERATIONS) return null;
  return { iterations, salt: fromBase64url(match[2]!), hash: fromBase64url(match[3]!) };
}

async function derivedHash(credential: string, verifier: CredentialVerifier): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(credential), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: verifier.salt, iterations: verifier.iterations }, key, verifier.hash.length * 8);
  return new Uint8Array(bits);
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let i = 0; i < a.length; i++) difference |= a[i]! ^ b[i]!;
  return difference === 0;
}

async function currentVerifierHash(env: ReviewEnv): Promise<string | null> {
  return parsedVerifier(env.REVIEW_CREDENTIAL_VERIFIER) ? digest(env.REVIEW_CREDENTIAL_VERIFIER!.trim()) : null;
}

export async function reviewCredentialMatches(env: ReviewEnv, credential: string): Promise<boolean> {
  const verifier = parsedVerifier(env.REVIEW_CREDENTIAL_VERIFIER);
  return !!verifier && sameBytes(await derivedHash(credential, verifier), verifier.hash);
}

export function isReviewPerson(id: string): boolean {
  return id.startsWith(REVIEW_PERSON_PREFIX);
}

export async function reviewSessionAdmitted(env: ReviewEnv, sessionId: string): Promise<boolean> {
  const verifierHash = await currentVerifierHash(env);
  if (!verifierHash) return false;
  const row = await env.AUTH_DB.prepare('SELECT verifierHash FROM reviewSession WHERE sessionId=?').bind(sessionId).first<{ verifierHash: string }>();
  return row?.verifierHash === verifierHash;
}

const CREDENTIAL_REJECTED = { error: 'review_credential_rejected', error_description: "That credential didn't work." };

export function reviewSignIn(env: ReviewEnv) {
  return {
    id: 'app-review-sign-in',
    endpoints: {
      reviewSignIn: createAuthEndpoint(`/${REVIEW_SIGN_IN_ROUTE}`, {
        method: 'POST', requireHeaders: true,
        body: z.object({ credential: z.string().min(1).max(256) }).strict(),
      }, async (ctx) => {
        const verifierHash = await currentVerifierHash(env);
        if (!verifierHash || !await reviewCredentialMatches(env, ctx.body.credential)) throw new APIError('UNAUTHORIZED', CREDENTIAL_REJECTED);
        const now = new Date();
        const id = `${REVIEW_PERSON_PREFIX}${crypto.randomUUID()}`;
        await ctx.context.adapter.create({ model: 'user', forceAllowId: true, data: { id, name: 'App Review', email: `${id}@review.invalid`, emailVerified: false, createdAt: now, updatedAt: now } });
        const user = await ctx.context.internalAdapter.findUserById(id);
        if (!user) throw new APIError('INTERNAL_SERVER_ERROR', { error: 'review_sign_in_failed', error_description: 'Try again in a moment.' });
        await prepareReviewDemo(env, id);
        const session = await ctx.context.internalAdapter.createSession(user.id);
        await env.AUTH_DB.prepare('INSERT INTO reviewSession (sessionId, verifierHash, createdAt) VALUES (?,?,?)').bind(session.id, verifierHash, now.getTime()).run();
        await setSessionCookie(ctx, { session, user });
        return ctx.json({ destination: '/' });
      }),
    },
  } satisfies BetterAuthPlugin;
}
