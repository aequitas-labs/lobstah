import { env, SELF } from 'cloudflare:test';
import { beforeEach, expect, it } from 'vitest';
import { reviewCredentialMatches } from '../src/review-access.js';
import type { ReviewEnv } from '../src/review-access.js';
import { REVIEW_DEMO } from '../src/review-demo.js';
import type { WharfDocument } from '../../../packages/core/src/backend-model.js';
import { authFixtures } from './auth-fixture.js';

const GLASS = 'https://glass.test';
const STATE = 'https://state.test';
const CREDENTIAL = 'test-only-review-credential';
let sequence = 0;

interface DemoGlass {
  boats: Array<{ name: string }>;
  documents: WharfDocument[];
}
interface DemoDispatch {
  id: string;
  state: string;
}
interface DemoDetail {
  reports: Array<{ verb: string; note?: string }>;
}

const signIn = (credential: string, client: string) =>
  SELF.fetch(`${GLASS}/api/auth/review/sign-in`, { method: 'POST', headers: { Origin: GLASS, 'Content-Type': 'application/json', 'cf-connecting-ip': client }, body: JSON.stringify({ credential }) });
const sessionCookie = (response: Response): string => response.headers.getSetCookie().find((cookie) => /better-auth\.session_token=/.test(cookie))!.split(';')[0]!;
const glass = (cookie: string, path = '', body?: unknown, method = body === undefined ? 'GET' : 'POST') =>
  SELF.fetch(`${GLASS}/api/glass${path}`, { method, headers: { Cookie: cookie, Origin: GLASS, 'Content-Type': 'application/json', 'Idempotency-Key': `review-${++sequence}` }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const reviewPeople = async (): Promise<string[]> => (await env.AUTH_DB.prepare("SELECT id FROM user WHERE id LIKE 'review-%' ORDER BY createdAt").all<{ id: string }>()).results.map((row) => row.id);
const signedInReviewer = async (client: string): Promise<string> => {
  const response = await signIn(CREDENTIAL, client);
  expect(response.status, await response.clone().text()).toBe(200);
  return sessionCookie(response);
};

beforeEach(async () => {
  await authFixtures();
  for (const id of await reviewPeople()) await env.AUTH_DB.prepare('DELETE FROM user WHERE id=?').bind(id).run();
});

it('signs App Review in to a fresh demo account with a waiting decision, a report and a running dispatch', async () => {
  const response = await signIn(CREDENTIAL, '203.0.113.1');
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ destination: '/' });
  const cookie = sessionCookie(response);
  const state = await (await glass(cookie)).json<DemoGlass>();
  expect(state.boats.map((boat) => boat.name)).toEqual(['demo-boat']);
  expect(state.documents).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: REVIEW_DEMO.decision.id, kind: 'decision', title: REVIEW_DEMO.decision.title, options: [...REVIEW_DEMO.decision.options], markdown: expect.objectContaining({ size: new TextEncoder().encode(REVIEW_DEMO.decision.markdown).byteLength }) }),
    expect.objectContaining({ id: REVIEW_DEMO.report.id, kind: 'report', title: REVIEW_DEMO.report.title, dispatch: REVIEW_DEMO.finishedDispatch.id, markdown: expect.objectContaining({ size: new TextEncoder().encode(REVIEW_DEMO.report.markdown).byteLength }) }),
  ]));
  expect(state.documents).toHaveLength(2);
  const dispatches = await (await glass(cookie, '/dispatches')).json<DemoDispatch[]>();
  expect(dispatches.map((dispatch) => [dispatch.id, dispatch.state]).sort()).toEqual([[REVIEW_DEMO.runningDispatch.id, 'active'], [REVIEW_DEMO.finishedDispatch.id, 'done']].sort());
  const finished = await (await glass(cookie, `/dispatches/${REVIEW_DEMO.finishedDispatch.id}/detail`)).json<DemoDetail>();
  expect(finished.reports).toEqual([expect.objectContaining({ verb: 'done', note: REVIEW_DEMO.finishedReport })]);

  expect((await glass(cookie, `/documents/${REVIEW_DEMO.decision.id}/answer`, { option: 'Ship it' })).status).toBe(200);
  expect((await glass(cookie, '/threads', { id: 'abcdef01-1234-4000-8000-abcdef0bb001', text: 'Hello from App Review' })).status).toBe(201);
  expect((await glass(cookie, '/widget-token', {})).status).toBe(200);
  expect((await glass(cookie, '/helm-message-token', {})).status).toBe(200);
});

it('keeps every review account apart from real accounts and from earlier reviews', async () => {
  const first = await signedInReviewer('203.0.113.2');
  expect((await glass(first, `/documents/${REVIEW_DEMO.decision.id}/answer`, { option: 'Wait until Monday' })).status).toBe(200);
  const second = await signedInReviewer('203.0.113.2');
  const [firstPerson, secondPerson] = await reviewPeople();
  expect(firstPerson).not.toBe(secondPerson);
  const secondDecision = (await (await glass(second)).json<DemoGlass>()).documents.find((document) => document.id === REVIEW_DEMO.decision.id)!;
  expect(secondDecision.answer).toBeUndefined();

  const real = await (await SELF.fetch(`${STATE}/v1/accounts/a/glass`, { headers: { Authorization: 'Bearer test-helm-a', 'X-Lobstah-Helm': 'seat' } })).json<DemoGlass>();
  expect(real.boats.map((boat) => boat.name)).not.toContain('demo-boat');
  expect(real.documents.map((document) => document.id)).not.toContain(REVIEW_DEMO.decision.id);

  const bearer = decodeURIComponent(first.slice(first.indexOf('=') + 1));
  for (const account of ['a', secondPerson!]) {
    for (const path of ['glass', 'dispatches', `documents/${REVIEW_DEMO.decision.id}`]) {
      expect((await SELF.fetch(`${STATE}/v1/accounts/${account}/${path}`, { headers: { Authorization: `Bearer ${bearer}` } })).status, `${account}/${path}`).toBe(403);
    }
  }
  expect((await SELF.fetch(`${STATE}/v1/accounts/${firstPerson}/glass`, { headers: { Authorization: `Bearer ${bearer}` } })).status).toBe(200);
});

it('refuses a wrong credential, a missing or malformed verifier, and review sessions made under an earlier verifier', async () => {
  const wrong = await signIn('not-the-credential', '203.0.113.3');
  expect(wrong.status).toBe(401);
  expect(wrong.headers.getSetCookie().some((cookie) => /better-auth\.session_token=[^;]/.test(cookie))).toBe(false);
  expect(await reviewPeople()).toEqual([]);

  const withVerifier = (verifier: string | undefined): ReviewEnv => ({ ...env, REVIEW_CREDENTIAL_VERIFIER: verifier });
  expect(await reviewCredentialMatches(withVerifier(undefined), CREDENTIAL)).toBe(false);
  expect(await reviewCredentialMatches(withVerifier('plain-text-password'), CREDENTIAL)).toBe(false);
  expect(await reviewCredentialMatches(withVerifier('pbkdf2-sha256$900000$dGVzdC1vbmx5LXJldmlldy1zYWx0$rxFPA3rgXiyYdkCCAqY9girFvC0iN-XTwgZK9iA4ers'), CREDENTIAL)).toBe(false);
  expect(await reviewCredentialMatches(env as ReviewEnv, CREDENTIAL)).toBe(true);

  const cookie = await signedInReviewer('203.0.113.3');
  expect((await glass(cookie)).status).toBe(200);
  await env.AUTH_DB.prepare("UPDATE reviewSession SET verifierHash='an-earlier-verifier'").run();
  expect((await glass(cookie)).status).toBe(401);
  expect((await glass(cookie, '/widget-token', {})).status).toBe(401);
});

it('limits review sign-in attempts from one client', async () => {
  for (let attempt = 0; attempt < 5; attempt++) expect((await signIn(`wrong-${attempt}`, '203.0.113.4')).status).toBe(401);
  expect((await signIn(CREDENTIAL, '203.0.113.4')).status).toBe(429);
  expect((await signIn(CREDENTIAL, '203.0.113.5')).status).toBe(200);
});

it('lets App Review delete its demo account, and the next sign-in starts a new one', async () => {
  const cookie = await signedInReviewer('203.0.113.6');
  const [deleted] = await reviewPeople();
  expect((await glass(cookie, '/account', { confirm: true }, 'DELETE')).status).toBe(200);
  expect(await reviewPeople()).toEqual([]);
  expect((await glass(cookie)).status).toBe(401);
  const next = await signedInReviewer('203.0.113.6');
  expect(await reviewPeople()).not.toContain(deleted);
  expect((await (await glass(next)).json<DemoGlass>()).documents.map((document) => document.id).sort()).toEqual([REVIEW_DEMO.decision.id, REVIEW_DEMO.report.id].sort());
});
