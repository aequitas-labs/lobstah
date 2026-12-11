import type { GlassCard, GlassCardFamily } from '../../../packages/core/src/backend-model.js';
import { authOrigins, personSessionLive } from './auth.js';
import { randomToken } from './app-sign-in.js';
import { ApiError, digest } from './protocol.js';

export const WIDGET_TOKEN_PREFIX = 'w.';
export const WIDGET_FEED_PATH = '/api/widget/attention';
export const WIDGET_FEED_ITEMS_MAX = 8;
const WAITING_FAMILIES: readonly GlassCardFamily[] = ['decision', 'question', 'permission', 'report'];

export interface WidgetItem { kind: GlassCardFamily; title: string; boat?: string; route: string }
export interface WidgetFeed { count: number; items: WidgetItem[] }
type Person = { id: string; sessionId: string };

export const waitingOnYou = (card: GlassCard): boolean =>
  WAITING_FAMILIES.includes(card.family) && !card.terminal && !card.quiet && !(card.family === 'report' && card.seen);

export function widgetFeed(cards: readonly GlassCard[], boatName: (boat: string) => string | undefined): WidgetFeed {
  const waiting = cards.filter(waitingOnYou).sort((a, b) => b.observedAt.localeCompare(a.observedAt));
  return {
    count: waiting.length,
    items: waiting.slice(0, WIDGET_FEED_ITEMS_MAX).map((card) => {
      const boat = card.source === 'wharf' ? undefined : boatName(card.source.slice('boat:'.length));
      return { kind: card.family, title: card.title, ...(boat ? { boat } : {}), route: `#card/${card.id}` };
    }),
  };
}

export async function issueWidgetToken(env: Env, person: Person, now = Date.now()): Promise<string> {
  const token = `${WIDGET_TOKEN_PREFIX}${randomToken()}`;
  await env.AUTH_DB.prepare('INSERT INTO widgetToken (tokenHash, personId, sessionId, createdAt) VALUES (?,?,?,?) ON CONFLICT(sessionId) DO UPDATE SET tokenHash=excluded.tokenHash, createdAt=excluded.createdAt')
    .bind(await digest(token), person.id, person.sessionId, now).run();
  return token;
}

export async function widgetReader(env: Env, token: string): Promise<string> {
  const row = await env.AUTH_DB.prepare('SELECT personId, sessionId FROM widgetToken WHERE tokenHash=?').bind(await digest(token)).first<{ personId: string; sessionId: string }>();
  if (!row || !await personSessionLive(env, row.personId, row.sessionId)) throw new ApiError(401, 'sign in to spyglass again');
  return row.personId;
}

export function widgetCredential(request: Request): string | undefined {
  const bearer = request.headers.get('Authorization')?.replace(/^Bearer /, '');
  return bearer?.startsWith(WIDGET_TOKEN_PREFIX) ? bearer : undefined;
}

export async function widgetResponse(request: Request, env: Env, token: string): Promise<Response> {
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.pathname !== WIDGET_FEED_PATH || url.origin !== authOrigins(env).glass)
    throw new ApiError(403, 'the widget token reads the attention list only');
  const person = await widgetReader(env, token);
  const feed = await env.ACCOUNTS.getByName(person).widgetFeed();
  return Response.json(feed, { headers: { 'Cache-Control': 'no-store' } });
}
