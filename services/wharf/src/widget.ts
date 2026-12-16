import type { GlassCard, GlassCardFamily } from '../../../packages/core/src/backend-model.js';
import { authOrigins } from './auth.js';
import { appTokenPerson, bearerWithPrefix, issueAppToken } from './app-tokens.js';
import type { AppTokenPerson } from './app-tokens.js';
import { ApiError } from './protocol.js';

export const WIDGET_TOKEN_PREFIX = 'w.';
export const WIDGET_FEED_PATH = '/api/widget/attention';
export const WIDGET_FEED_ITEMS_MAX = 10;
const WAITING_FAMILIES: readonly GlassCardFamily[] = ['decision', 'question', 'permission', 'report'];

export interface WidgetDecision { kind: GlassCardFamily; title: string; detail: string; boat?: string; route: string }
export interface WidgetDecisionFeed { decisions: WidgetDecision[]; total: number }
export interface WidgetFeed extends WidgetDecisionFeed { count: number; items: WidgetDecision[] }

export const waitingOnYou = (card: GlassCard): boolean =>
  WAITING_FAMILIES.includes(card.family) && !card.terminal && !card.quiet && !(card.family === 'report' && card.seen);

export function widgetFeed(cards: readonly GlassCard[], boatName: (boat: string) => string | undefined): WidgetFeed {
  const waiting = cards.filter(waitingOnYou).sort((a, b) => a.sourceAt.localeCompare(b.sourceAt) || a.id.localeCompare(b.id));
  const decisions = waiting.slice(0, WIDGET_FEED_ITEMS_MAX).map((card): WidgetDecision => {
    const boat = card.source === 'wharf' ? undefined : boatName(card.source.slice('boat:'.length));
    const options = card.actions.flatMap((action) => action.kind === 'answer' ? [action.option] : []);
    const detail = (card.summary || options.join(' · ')).replace(/\s+/g, ' ').trim().slice(0, 180);
    return { kind: card.family, title: card.title, detail, ...(boat ? { boat } : {}), route: `#card/${card.id}` };
  });
  return { total: waiting.length, decisions, count: waiting.length, items: decisions };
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
