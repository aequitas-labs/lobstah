import { personSessionLive } from './auth.js';
import { randomToken } from './app-sign-in.js';
import { ApiError, digest } from './protocol.js';

export type AppTokenTable = 'widgetToken' | 'helmMessageToken';
export type AppTokenPerson = { id: string; sessionId: string };

export async function issueAppToken(env: Env, table: AppTokenTable, prefix: string, person: AppTokenPerson, now = Date.now()): Promise<string> {
  const token = `${prefix}${randomToken()}`;
  await env.AUTH_DB.prepare(`INSERT INTO "${table}" (tokenHash, personId, sessionId, createdAt) VALUES (?,?,?,?) ON CONFLICT(sessionId) DO UPDATE SET tokenHash=excluded.tokenHash, createdAt=excluded.createdAt`)
    .bind(await digest(token), person.id, person.sessionId, now).run();
  return token;
}

export async function appTokenPerson(env: Env, table: AppTokenTable, token: string): Promise<AppTokenPerson> {
  const row = await env.AUTH_DB.prepare(`SELECT personId, sessionId FROM "${table}" WHERE tokenHash=?`).bind(await digest(token)).first<{ personId: string; sessionId: string }>();
  if (!row || !await personSessionLive(env, row.personId, row.sessionId)) throw new ApiError(401, 'sign in to spyglass again');
  return { id: row.personId, sessionId: row.sessionId };
}

export function bearerWithPrefix(request: Request, prefix: string): string | undefined {
  const bearer = request.headers.get('Authorization')?.replace(/^Bearer /, '');
  return bearer?.startsWith(prefix) ? bearer : undefined;
}
