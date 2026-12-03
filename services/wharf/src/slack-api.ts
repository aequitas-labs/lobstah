import type { SlackMessage } from './slack-render.js';

export type SlackOutcome =
  | { kind: 'sent'; ts: string }
  | { kind: 'later'; afterMs: number; reason: string }
  | { kind: 'gone' }
  | { kind: 'refused'; reason: string }
  | { kind: 'unknown'; reason: string };

const REFUSED = new Set(['invalid_auth', 'not_authed', 'token_revoked', 'token_expired', 'account_inactive', 'channel_not_found', 'not_in_channel',
  'is_archived', 'missing_scope', 'no_permission', 'team_access_not_granted', 'user_disabled', 'ekm_access_denied', 'restricted_action', 'org_login_required']);
const GONE = new Set(['message_not_found', 'cant_update_message', 'edit_window_closed']);
const API = 'https://slack.com/api/';
const DEFAULT_WAIT_MS = 60_000;

const globalFetch: typeof fetch = (input, init) => fetch(input, init);

function logOutcome(method: string, outcome: SlackOutcome) {
  const reason = outcome.kind === 'later' || outcome.kind === 'refused' || outcome.kind === 'unknown' ? outcome.reason : undefined;
  console.log(JSON.stringify({ slack: method, ok: outcome.kind === 'sent', outcome: outcome.kind, ...(reason ? { error: reason } : {}) }));
}

type SlackResult = { ok?: boolean; ts?: unknown; error?: unknown };
const messageTs = (result: SlackResult) => (result.ok && typeof result.ts === 'string' ? result.ts : undefined);

export class SlackApi {
  constructor(private token: string, private fetcher: typeof fetch = globalFetch, private base = API) {}
  post(channel: string, message: SlackMessage, threadTs?: string): Promise<SlackOutcome> { return this.call('chat.postMessage', { channel, ...(threadTs ? { thread_ts: threadTs } : {}), ...message }, messageTs); }
  update(channel: string, ts: string, message: SlackMessage): Promise<SlackOutcome> { return this.call('chat.update', { channel, ts, ...message }, messageTs); }
  react(channel: string, ts: string, name: string): Promise<SlackOutcome> {
    return this.call('reactions.add', { channel, timestamp: ts, name }, (result) => (result.ok || result.error === 'already_reacted' ? ts : undefined));
  }
  private async call(method: string, body: Record<string, unknown>, landed: (result: SlackResult) => string | undefined): Promise<SlackOutcome> {
    const outcome = await this.send(method, body, landed);
    logOutcome(method, outcome);
    return outcome;
  }
  private async send(method: string, body: Record<string, unknown>, landed: (result: SlackResult) => string | undefined): Promise<SlackOutcome> {
    let response: Response;
    try {
      response = await this.fetcher(this.base + method, {
        method: 'POST',
        headers: { Authorization: `Bearer ${this.token}`, 'Content-Type': 'application/json; charset=utf-8' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(10_000),
      });
    } catch (e) {
      return { kind: 'unknown', reason: e instanceof Error ? e.name : 'network' };
    }
    if (response.status === 429) {
      const seconds = Number(response.headers.get('Retry-After'));
      return { kind: 'later', afterMs: Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : DEFAULT_WAIT_MS, reason: 'rate_limited' };
    }
    if (response.status >= 500) return { kind: 'unknown', reason: `http_${response.status}` };
    let result: SlackResult;
    try { result = await response.json(); } catch { return { kind: 'unknown', reason: 'invalid_response' }; }
    const ts = landed(result);
    if (ts !== undefined) return { kind: 'sent', ts };
    const error = typeof result.error === 'string' ? result.error : 'unknown_error';
    if (error === 'ratelimited') return { kind: 'later', afterMs: DEFAULT_WAIT_MS, reason: error };
    if (GONE.has(error)) return { kind: 'gone' };
    if (REFUSED.has(error)) return { kind: 'refused', reason: error };
    return { kind: 'later', afterMs: DEFAULT_WAIT_MS, reason: error };
  }
}
