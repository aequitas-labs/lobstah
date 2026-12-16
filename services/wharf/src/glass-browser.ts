import { personSession, authOrigins } from './auth.js';
import { accountResponse } from './account-response.js';
import { ApiError, boundedBody, object, requireThat } from './protocol.js';
import type { Command } from './account.js';
import { glassPage } from './glass-page.js';
import type { SessionHint } from './glass-page.js';
import { glassInstall } from './glass-install.js';
import { appAssociation } from './app-links.js';
import { APP_SIGN_IN_BEGIN, APP_SIGN_IN_COMPLETE, APP_SIGN_IN_RETURN, beginAppSignIn, completeAppSignIn } from './app-sign-in.js';
import { pushDeviceInput, registerPushDevice, removePushDevice } from './push.js';
import { WIDGET_FEED_PATH, issueWidgetToken } from './widget.js';
import { HELM_MESSAGES_PATH, issueHelmMessageToken } from './helm-message.js';
import { completeConnect, connectError, connectUrl, disconnect, personLink, slackConfigured } from './slack-install.js';
import type { SlackEnv } from './slack-install.js';
import { SLACK_KINDS } from './slack-outbox.js';
import type { SlackKind } from './slack-outbox.js';

function reportPage(pathname: string): boolean {
  return /^\/report\/[A-Za-z0-9%._-]{1,300}$/.test(pathname) && !pathname.includes('..') && !/%2e%2e|%2f|%5c/i.test(pathname);
}

export async function glassBrowser(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const install = request.method === 'GET' ? glassInstall(url.pathname) ?? appAssociation(url.pathname, env) : undefined;
  if (install) return install;
  if (request.method === 'GET' && url.pathname === APP_SIGN_IN_BEGIN) return beginAppSignIn(request, env);
  if (request.method === 'GET' && url.pathname.startsWith(APP_SIGN_IN_COMPLETE)) return completeAppSignIn(request, env);
  if (request.method === 'GET' && url.pathname === APP_SIGN_IN_RETURN) {
    const page = glassPage(await sessionHint(env, request));
    page.headers.set('Referrer-Policy', 'no-referrer');
    return page;
  }
  if (request.method === 'GET' && (['/', '/device', '/passkey'].includes(url.pathname) || reportPage(url.pathname))) {
    return glassPage(await sessionHint(env, request));
  }
  const slackReturn = url.pathname === '/api/slack/oauth' && request.method === 'GET';
  requireThat(url.pathname.startsWith('/api/glass') || slackReturn, 404, 'route not found');
  requireThat(!request.headers.has('Authorization'), 401, 'browser routes accept the glass cookie only');
  const headers = new Headers({ Cookie: request.headers.get('Cookie') ?? '' });
  const person = await personSession(env, headers);
  if (slackReturn) return slackConnected(env, url, person);
  const route = url.pathname === '/api/glass' ? 'glass' : url.pathname.slice('/api/glass/'.length);
  if (route === 'slack' || route.startsWith('slack/')) return slackRoute(request, env, route, person);
  if (route === 'push-devices') return pushDeviceRoute(request, env, person);
  if (route === 'widget-token' && request.method === 'POST') {
    requireThat(request.headers.get('Origin') === authOrigins(env).glass, 403, 'same-origin browser action required');
    return Response.json({ token: await issueWidgetToken(env, person), feed: new URL(WIDGET_FEED_PATH, authOrigins(env).glass).href }, { headers: { 'Cache-Control': 'no-store' } });
  }
  if (route === 'helm-message-token' && request.method === 'POST') {
    requireThat(request.headers.get('Origin') === authOrigins(env).glass, 403, 'same-origin browser action required');
    return Response.json({ token: await issueHelmMessageToken(env, person), messages: new URL(HELM_MESSAGES_PATH, authOrigins(env).glass).href }, { headers: { 'Cache-Control': 'no-store' } });
  }
  if (request.method === 'GET' && /^mirror\/calls\/[A-Za-z0-9_-]+$/.test(route)) return Response.json({ error: 'a relayed call answers on the socket or with its relay; it is not polled' }, { status: 410 });
  const read = request.method === 'GET' && (['glass', 'dispatches', 'events', 'wake', 'mirror', 'mirror/read', 'cards', 'threads'].includes(route)
    || /^(threads|documents)\/[A-Za-z0-9_-]+$/.test(route)
    || /^cards\/c\d{1,15}$/.test(route)
    || /^dispatches\/[A-Za-z0-9_-]+\/detail$/.test(route)
    || /^(documents|dispatches|threads)\/[A-Za-z0-9_-]+\/files\/[A-Za-z0-9_-]+$/.test(route));
  const input = request.method === 'POST' && (route === 'requests' || route === 'threads'
    || /^threads\/[A-Za-z0-9_-]+\/(post|reopen|seen|dismiss-notice)$/.test(route)
    || /^documents\/[A-Za-z0-9_-]+\/(answer|ack)$/.test(route)
    || /^dispatches\/[A-Za-z0-9_-]+\/ack$/.test(route)
    || /^dispatches\/[A-Za-z0-9_-]+\/cancel$/.test(route)
    || /^boats\/[A-Za-z0-9_-]+\/revoke$/.test(route)
    || route === 'mirror/calls' || route === 'mirror/relay');
  const mirrorFile = request.method === 'POST' && (route === 'mirror/files' || /^threads\/[A-Za-z0-9_-]+\/files$/.test(route));
  const deleting = request.method === 'DELETE' && route === 'account';
  requireThat(read || input || deleting || mirrorFile, 404, 'browser action not available');
  let body: unknown = {};
  if (mirrorFile) requireThat(request.headers.get('Origin') === authOrigins(env).glass, 403, 'same-origin browser action required');
  else if (!read) {
    requireThat(request.headers.get('Origin') === authOrigins(env).glass, 403, 'same-origin browser action required');
    try { body = JSON.parse(new TextDecoder().decode(await boundedBody(request))); }
    catch (e) { if (e instanceof ApiError) throw e; throw new ApiError(400, 'invalid JSON'); }
    if (deleting) requireThat(object(body).confirm === true, 400, 'confirm account deletion on the boat list');
  }
  const c: Command = { account: person.id, helm: true, personId: person.id, personSessionId: person.sessionId, token: `browser:${person.sessionId}`,
    path: deleting ? '' : route, method: request.method, body, key: request.headers.get('Idempotency-Key') ?? undefined,
    after: url.searchParams.get('after') ?? undefined };
  return accountResponse(request, env, c);
}

type Person = { id: string; sessionId: string };
async function pushDeviceRoute(request: Request, env: Env, person: Person): Promise<Response> {
  requireThat(request.method === 'POST' || request.method === 'DELETE', 404, 'browser action not available');
  requireThat(request.headers.get('Origin') === authOrigins(env).glass, 403, 'same-origin browser action required');
  let body: unknown;
  try { body = JSON.parse(new TextDecoder().decode(await boundedBody(request))); }
  catch (e) { if (e instanceof ApiError) throw e; throw new ApiError(400, 'invalid JSON'); }
  const device = pushDeviceInput(body);
  if (request.method === 'POST') await registerPushDevice(env, person, device);
  else await removePushDevice(env, person, device.token);
  return Response.json({}, { headers: { 'Cache-Control': 'no-store' } });
}
async function slackRoute(request: Request, env: SlackEnv, route: string, person: Person): Promise<Response> {
  const json = (value: unknown) => Response.json(value, { headers: { 'Cache-Control': 'no-store' } });
  const account = env.ACCOUNTS.getByName(person.id);
  if (route === 'slack' && request.method === 'GET') {
    const [link, kinds] = await Promise.all([personLink(env, person.id), account.slackKinds(person.id)]);
    return json({ configured: slackConfigured(env), kinds, ...(link ? { link: { team: link.team, slackUser: link.slackUser, linkedAt: link.linkedAt } } : {}) });
  }
  requireThat(request.method === 'POST' && ['slack/connect', 'slack/disconnect', 'slack/kinds'].includes(route), 404, 'browser action not available');
  const { glass } = authOrigins(env);
  requireThat(request.headers.get('Origin') === glass, 403, 'same-origin browser action required');
  if (route === 'slack/connect') return json({ url: await connectUrl(env, glass, person.id, person.sessionId) });
  if (route === 'slack/kinds') return json({ kinds: await account.slackKinds(person.id, await slackKinds(request)) });
  await disconnect(env, person.id);
  await account.linkSlack(person.id, null);
  return json({});
}
async function slackKinds(request: Request): Promise<SlackKind[]> {
  let body: unknown;
  try { body = JSON.parse(new TextDecoder().decode(await boundedBody(request))); }
  catch (e) { if (e instanceof ApiError) throw e; throw new ApiError(400, 'invalid JSON'); }
  const kinds = object(body).kinds;
  requireThat(Array.isArray(kinds) && kinds.length <= SLACK_KINDS.length, 400, 'kinds must be a list of card kinds');
  for (const kind of kinds) requireThat(SLACK_KINDS.includes(kind as SlackKind), 400, `Unknown card kind: ${String(kind).slice(0, 40)}`);
  return [...new Set(kinds as SlackKind[])];
}
async function slackConnected(env: SlackEnv, url: URL, person: Person): Promise<Response> {
  const { glass } = authOrigins(env);
  const back = new URL('/', glass);
  try {
    const code = url.searchParams.get('code'), state = url.searchParams.get('state');
    requireThat(!url.searchParams.get('error'), 400, `Slack: ${url.searchParams.get('error')}`);
    requireThat(code && state && code.length <= 512 && state.length <= 128, 400, 'Slack sent back an incomplete connection');
    const link = await completeConnect(env, glass, person.id, person.sessionId, code, state);
    await env.ACCOUNTS.getByName(person.id).linkSlack(person.id, link);
  } catch (e) {
    back.searchParams.set('slack_error', connectError(e));
  }
  back.hash = 'boats';
  return new Response(null, { status: 302, headers: { Location: back.href, 'Cache-Control': 'no-store' } });
}

async function sessionHint(env: Env, request: Request): Promise<SessionHint | undefined> {
  if (!request.headers.get('Cookie')) return 'out';
  try {
    await personSession(env, new Headers({ Cookie: request.headers.get('Cookie') ?? '' }));
    return 'in';
  } catch (e) {
    if (e instanceof ApiError && (e.status === 401 || e.status === 403)) return e.status === 403 ? 'denied' : 'out';
    return undefined;
  }
}
