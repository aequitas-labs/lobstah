import { boundedBody, requireThat } from './protocol.js';
import { installationToken } from './slack-install.js';
import type { SlackEnv } from './slack-install.js';
import { SlackApi } from './slack-api.js';

const SIGNED_TIMESTAMP_SKEW_SECONDS = 5 * 60;
const BODY_MAX = 192 * 1024;
const encode = (s: string) => new TextEncoder().encode(s);
const hexOf = (b: Uint8Array) => Array.from(b, (v) => v.toString(16).padStart(2, '0')).join('');

export async function verifySlack(env: SlackEnv, request: Request, now = Date.now()): Promise<string> {
  requireThat(env.SLACK_SIGNING_SECRET, 404, 'route not found');
  const raw = await boundedBody(request, BODY_MAX);
  const ts = request.headers.get('X-Slack-Request-Timestamp') ?? '', signature = request.headers.get('X-Slack-Signature') ?? '';
  requireThat(/^\d{1,12}$/.test(ts) && Math.abs(now / 1000 - Number(ts)) <= SIGNED_TIMESTAMP_SKEW_SECONDS, 401, 'stale or missing Slack timestamp');
  const key = await crypto.subtle.importKey('raw', encode(env.SLACK_SIGNING_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const versionAndTimestamp = encode(`v0:${ts}:`);
  const signedBaseString = new Uint8Array(versionAndTimestamp.length + raw.length);
  signedBaseString.set(versionAndTimestamp); signedBaseString.set(raw, versionAndTimestamp.length);
  const expected = `v0=${hexOf(new Uint8Array(await crypto.subtle.sign('HMAC', key, signedBaseString)))}`;
  requireThat(signature.length === expected.length && crypto.subtle.timingSafeEqual(encode(signature), encode(expected)), 401, 'invalid Slack signature');
  return new TextDecoder().decode(raw);
}

type Interaction = {
  type?: unknown; trigger_id?: unknown; team?: { id?: unknown }; user?: { id?: unknown; team_id?: unknown };
  container?: { channel_id?: unknown }; actions?: Array<{ value?: unknown }>;
  view?: { callback_id?: unknown; private_metadata?: unknown; state?: { values?: { answer?: { answer?: { value?: unknown } } } } };
};
function answerForm(handle: string, title: string, prompt: string) {
  const clip = (s: string, n: number) => (s.length <= n ? s : `${s.slice(0, n - 1)}…`);
  return { type: 'modal', callback_id: 'card-answer', private_metadata: handle,
    title: { type: 'plain_text', text: 'Answer' }, submit: { type: 'plain_text', text: 'Send' }, close: { type: 'plain_text', text: 'Cancel' },
    blocks: [
      { type: 'section', text: { type: 'plain_text', text: clip(title, 3000), emoji: false } },
      { type: 'input', block_id: 'answer', label: { type: 'plain_text', text: prompt }, element: { type: 'plain_text_input', action_id: 'answer', multiline: true, max_length: 3000 } },
    ] };
}
async function interaction(env: SlackEnv, raw: string): Promise<Response> {
  let p: Interaction;
  try { p = JSON.parse(new URLSearchParams(raw).get('payload') ?? '{}'); } catch { return new Response('invalid payload', { status: 400 }); }
  const team = id(p.team?.id) ?? id(p.user?.team_id), user = id(p.user?.id);
  if (!team || !user) return ok();
  const link = await env.AUTH_DB.prepare('SELECT person,channel FROM slackLink WHERE team=? AND slackUser=? AND revokedAt IS NULL').bind(team, user).first<{ person: string; channel: string }>();
  if (!link) return ok();
  const account = env.ACCOUNTS.getByName(link.person);
  const handle = (v: unknown) => (typeof v === 'string' && /^h[0-9a-f]{32}$/.test(v) ? v : undefined);
  if (p.type === 'view_submission' && p.view?.callback_id === 'card-answer') {
    const h = handle(p.view.private_metadata), words = p.view.state?.values?.answer?.answer?.value;
    if (!h || typeof words !== 'string' || !words.trim()) return Response.json({ response_action: 'errors', errors: { answer: 'Write an answer, or cancel.' } });
    const result = await account.slackAction(link.person, h, words.slice(0, 3000));
    return 'refused' in result ? Response.json({ response_action: 'errors', errors: { answer: result.refused } }) : Response.json({ response_action: 'clear' });
  }
  if (p.type !== 'block_actions' || p.container?.channel_id !== link.channel) return ok();
  const h = handle(p.actions?.[0]?.value);
  if (!h) return ok();
  const result = await account.slackAction(link.person, h);
  if ('form' in result && typeof p.trigger_id === 'string') {
    const token = await installationToken(env, team);
    if (token) await fetch('https://slack.com/api/views.open', {
      method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ trigger_id: p.trigger_id, view: answerForm(h, result.form.title, result.form.prompt) }),
    });
  }
  return ok();
}

export interface SlackMessageIn {
  eventId: string;
  team: string;
  user: string;
  channel: string;
  ts: string;
  threadTs?: string;
  text: string;
}
type SlackEvent = { type?: unknown; challenge?: unknown; team_id?: unknown; event_id?: unknown; event?: Record<string, unknown> };
const ok = () => new Response(null, { status: 200 });
const id = (v: unknown, pattern = /^[A-Z0-9]{1,32}$/) => (typeof v === 'string' && pattern.test(v) ? v : undefined);
const SLACK_TS = /^\d{1,12}\.\d{1,9}$/;
export const RECEIVED_REACTION = 'star';

async function star(env: SlackEnv, team: string, channel: string, ts: string): Promise<void> {
  try {
    const token = await installationToken(env, team);
    if (token) await new SlackApi(token).react(channel, ts, RECEIVED_REACTION);
  } catch { }
}

export async function slackIngress(request: Request, env: SlackEnv, ctx: Pick<ExecutionContext, 'waitUntil'>): Promise<Response> {
  const path = new URL(request.url).pathname;
  requireThat(request.method === 'POST' && (path === '/slack/events' || path === '/slack/interactions'), 404, 'route not found');
  const raw = await verifySlack(env, request);
  if (path === '/slack/interactions') return interaction(env, raw);
  let body: SlackEvent;
  try { body = JSON.parse(raw); } catch { return new Response('invalid JSON', { status: 400 }); }
  if (body.type === 'url_verification' && typeof body.challenge === 'string') return new Response(body.challenge, { headers: { 'Content-Type': 'text/plain' } });
  if (body.type !== 'event_callback') return ok();
  const e = body.event ?? {};
  const team = id(body.team_id), eventId = id(body.event_id, /^[A-Za-z0-9]{1,64}$/), user = id(e.user), channel = id(e.channel), ts = typeof e.ts === 'string' && SLACK_TS.test(e.ts) ? e.ts : undefined;
  if (e.type !== 'message' || e.channel_type !== 'im' || e.subtype !== undefined || e.bot_id !== undefined || typeof e.text !== 'string' || !e.text.trim()) return ok();
  if (!team || !eventId || !user || !channel || !ts) return ok();
  const installed = await env.AUTH_DB.prepare('SELECT botUser FROM slackInstallation WHERE team=?').bind(team).first<{ botUser: string }>();
  if (!installed || installed.botUser === user) return ok();
  const link = await env.AUTH_DB.prepare('SELECT person,channel FROM slackLink WHERE team=? AND slackUser=? AND revokedAt IS NULL').bind(team, user).first<{ person: string; channel: string }>();
  if (!link || link.channel !== channel) return ok();
  ctx.waitUntil(star(env, team, channel, ts));
  const threadTs = typeof e.thread_ts === 'string' && SLACK_TS.test(e.thread_ts) && e.thread_ts !== ts ? e.thread_ts : undefined;
  await env.ACCOUNTS.getByName(link.person).slackMessage(link.person, { eventId, team, user, channel, ts, ...(threadTs ? { threadTs } : {}), text: e.text.slice(0, 16000) });
  return ok();
}
