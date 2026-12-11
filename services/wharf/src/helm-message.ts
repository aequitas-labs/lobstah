import { authOrigins } from './auth.js';
import { accountResponse } from './account-response.js';
import type { Command } from './account.js';
import { appTokenPerson, bearerWithPrefix, issueAppToken } from './app-tokens.js';
import type { AppTokenPerson } from './app-tokens.js';
import { ApiError, boundedBody, object, requireThat } from './protocol.js';

export const HELM_MESSAGE_TOKEN_PREFIX = 'h.';
export const HELM_MESSAGES_PATH = '/api/helm/messages';
const HELM_MESSAGE_FILES_PATH = /^\/api\/helm\/messages\/([A-Za-z0-9_-]{1,64})\/files$/;
const HELM_MESSAGE_FIELDS: ReadonlySet<string> = new Set(['id', 'text', 'files']);

interface HelmMessage { id: string; text?: unknown; files?: unknown }

export const issueHelmMessageToken = (env: Env, person: AppTokenPerson, now = Date.now()): Promise<string> =>
  issueAppToken(env, 'helmMessageToken', HELM_MESSAGE_TOKEN_PREFIX, person, now);

export const helmMessageCredential = (request: Request): string | undefined => bearerWithPrefix(request, HELM_MESSAGE_TOKEN_PREFIX);

export async function helmMessageResponse(request: Request, env: Env, token: string): Promise<Response> {
  const url = new URL(request.url);
  const upload = HELM_MESSAGE_FILES_PATH.exec(url.pathname);
  const sending = url.pathname === HELM_MESSAGES_PATH;
  if (request.method !== 'POST' || url.origin !== authOrigins(env).glass || url.search || !(upload || sending))
    throw new ApiError(403, 'the helm message token sends new messages to the helm only');
  const person = await appTokenPerson(env, 'helmMessageToken', token);
  const command = (path: string, body: unknown): Command => ({
    account: person.id, helm: true, personId: person.id, personSessionId: person.sessionId, token: `browser:${person.sessionId}`,
    path, method: 'POST', body, key: request.headers.get('Idempotency-Key') ?? undefined,
  });
  if (upload) return accountResponse(request, env, command(`threads/${upload[1]}/files`, {}));
  const message = await helmMessage(request);
  const sent = await accountResponse(request, env, command('threads', message));
  if (!sent.ok) return sent;
  return Response.json({ id: message.id, route: `#thread/${message.id}` }, { status: 201, headers: { 'Cache-Control': 'no-store' } });
}

async function helmMessage(request: Request): Promise<HelmMessage> {
  let body: Record<string, unknown>;
  try { body = object(JSON.parse(new TextDecoder().decode(await boundedBody(request)))); }
  catch (e) { if (e instanceof ApiError) throw e; throw new ApiError(400, 'invalid JSON'); }
  requireThat(Object.keys(body).every((field) => HELM_MESSAGE_FIELDS.has(field)), 400, 'a helm message carries its id, text and files only');
  requireThat(typeof body.id === 'string', 400, 'Choose a conversation');
  return { id: body.id as string, text: body.text, files: body.files };
}
