import type { GlassCard, GlassCardFamily } from '../../../packages/core/src/backend-model.js';
import { authOrigins } from './auth.js';
import { appTokenPerson, bearerWithPrefix, issueAppToken } from './app-tokens.js';
import type { AppTokenPerson } from './app-tokens.js';
import { ApiError } from './protocol.js';

export const WIDGET_TOKEN_PREFIX = 'w.';
export const WIDGET_FEED_PATH = '/api/widget/attention';
export const WIDGET_FEED_ITEMS_MAX = 8;
const WAITING_FAMILIES: readonly GlassCardFamily[] = ['decision', 'question', 'permission', 'report'];

export interface WidgetItem { kind: GlassCardFamily; title: string; boat?: string; route: string }
export interface WidgetFeed { count: number; items: WidgetItem[] }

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

export const issueWidgetToken = (env: Env, person: AppTokenPerson, now = Date.now()): Promise<string> =>
  issueAppToken(env, 'widgetToken', WIDGET_TOKEN_PREFIX, person, now);

export const widgetCredential = (request: Request): string | undefined => bearerWithPrefix(request, WIDGET_TOKEN_PREFIX);

export async function widgetResponse(request: Request, env: Env, token: string): Promise<Response> {
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.pathname !== WIDGET_FEED_PATH || url.origin !== authOrigins(env).glass)
    throw new ApiError(403, 'the widget token reads the attention list only');
  const person = await appTokenPerson(env, 'widgetToken', token);
  const feed = await env.ACCOUNTS.getByName(person.id).widgetFeed();
  return Response.json(feed, { headers: { 'Cache-Control': 'no-store' } });
}
