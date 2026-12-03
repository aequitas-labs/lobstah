import type { GlassCard, GlassCardAction, GlassCardFamily } from '../../../packages/core/src/backend-model.js';
import { digest } from './protocol.js';
import { renderCard, renderRepost } from './slack-render.js';
import type { CardControl } from './slack-render.js';
import { SlackApi } from './slack-api.js';
import type { SlackOutcome } from './slack-api.js';

export const slackSchema = `
  CREATE TABLE IF NOT EXISTS slack_links (person TEXT PRIMARY KEY, team TEXT NOT NULL, user TEXT NOT NULL, channel TEXT NOT NULL, linked_at TEXT NOT NULL, revoked_at TEXT);
  DROP TABLE IF EXISTS slack_link_grounds;
  CREATE TABLE IF NOT EXISTS slack_link_kinds (person TEXT NOT NULL, kind TEXT NOT NULL, PRIMARY KEY(person, kind));
  CREATE TABLE IF NOT EXISTS slack_deliveries (card INTEGER NOT NULL, person TEXT NOT NULL, want INTEGER NOT NULL, sent INTEGER NOT NULL DEFAULT 0, ts TEXT, sent_hash TEXT,
    attempts INTEGER NOT NULL DEFAULT 0, next_at INTEGER NOT NULL, error TEXT, PRIMARY KEY(card, person));
  CREATE TABLE IF NOT EXISTS slack_actions (handle TEXT PRIMARY KEY, person TEXT NOT NULL, card INTEGER NOT NULL, revision INTEGER NOT NULL, action TEXT NOT NULL, expires INTEGER NOT NULL);
  CREATE INDEX IF NOT EXISTS slack_action_card ON slack_actions(person, card, revision);
  CREATE TABLE IF NOT EXISTS slack_reposts (request TEXT NOT NULL, key TEXT NOT NULL, want INTEGER NOT NULL, sent INTEGER NOT NULL DEFAULT 0, seq INTEGER NOT NULL DEFAULT 0,
    attempts INTEGER NOT NULL DEFAULT 0, next_at INTEGER NOT NULL, error TEXT, PRIMARY KEY(request, key));
`;
export const slackTables = ['slack_links', 'slack_link_kinds', 'slack_deliveries', 'slack_actions', 'slack_reposts'];
export const SLACK_KINDS = ['decisions', 'permissions', 'prs', 'jobs', 'notices'] as const;
export type SlackKind = (typeof SLACK_KINDS)[number];
const KIND_OF: Record<Exclude<GlassCardFamily, 'request'>, SlackKind> = {
  decision: 'decisions', question: 'decisions', permission: 'permissions', pr: 'prs', review: 'prs', stack: 'prs',
  dispatch: 'jobs', landed: 'jobs', report: 'jobs', notice: 'notices', trap: 'notices', boat: 'notices',
};
const kindOf = (card: GlassCard): SlackKind | undefined => (card.family === 'request' ? undefined : KIND_OF[card.family]);
const REPOST_KEEP_MS = 8 * 86400_000;
export const ACTION_HANDLE_MS = 86400_000;
const HANDLE_REUSED_WHILE_GOOD_FOR_MS = 60 * 60_000;
export const DRAIN_CALLS = 20;
export const CONVERSATION_SPACING_MS = 1100;
const NEVER_UNTIL_RELINKED = Number.MAX_SAFE_INTEGER;
const FIRST_RETRY_MS = 5_000;
const RETRY_MAX_MS = 10 * 60_000;
const NOT_INSTALLED_RETRY_MS = 5 * 60_000;

type Delivery = { card: number; person: string; want: number; sent: number; ts: string | null; sent_hash: string | null; attempts: number; next_at: number; error: string | null };
type Repost = { request: string; key: string; want: number; sent: number; seq: number; attempts: number; next_at: number; error: string | null };
type Link = { person: string; team: string; user: string; channel: string; revoked_at: string | null };
export interface RepostTarget {
  person: string;
  channel: string;
  threadTs: string;
  title: string;
  open: string;
}
export interface OutboxDeps {
  glassOrigin: string;
  card(seq: number): GlassCard | undefined;
  token(team: string): Promise<string | undefined>;
  controllable(card: GlassCard): GlassCardAction[];
  boat?(card: GlassCard): string | undefined;
  thread?(card: GlassCard, channel: string): string | undefined;
  repostTarget?(request: string): RepostTarget | undefined;
  pause?: (ms: number) => Promise<void>;
}
const seqOf = (card: GlassCard) => Number(card.id.slice(1));
const backoff = (attempts: number) => Math.min(FIRST_RETRY_MS * 2 ** attempts, RETRY_MAX_MS);

export class SlackOutbox {
  private running?: Promise<void>;
  constructor(private sql: SqlStorage, private deps: OutboxDeps) {}
  serves(person: string): boolean {
    return this.sql.exec('SELECT 1 FROM slack_links WHERE person=? AND revoked_at IS NULL', person).toArray().length > 0;
  }
  mark(cards: GlassCard[], now: number, only?: string) {
    const people = this.sql.exec<{ person: string }>('SELECT person FROM slack_links WHERE revoked_at IS NULL').toArray().filter((p) => !only || p.person === only);
    if (!people.length) return;
    const off = new Map<string, Set<string>>();
    for (const row of this.sql.exec<{ person: string; kind: string }>('SELECT person, kind FROM slack_link_kinds').toArray()) off.set(row.person, (off.get(row.person) ?? new Set()).add(row.kind));
    for (const card of cards) for (const { person } of people) {
      const kind = kindOf(card);
      if (kind && off.get(person)?.has(kind)) continue;
      const seq = seqOf(card);
      const updated = this.sql.exec(`UPDATE slack_deliveries SET want=want+1, next_at=CASE WHEN next_at=? THEN next_at ELSE min(next_at,?) END WHERE card=? AND person=?`, NEVER_UNTIL_RELINKED, now, seq, person).rowsWritten;
      if (!updated && !card.terminal) this.sql.exec('INSERT INTO slack_deliveries(card,person,want,next_at) VALUES (?,?,1,?)', seq, person, now);
    }
  }
  link(person: string, link: { team: string; slackUser: string; channel: string; linkedAt: string } | null, standing: GlassCard[], now: number) {
    this.sql.exec('DELETE FROM slack_actions WHERE person=?', person);
    if (!link) { this.sql.exec('UPDATE slack_links SET revoked_at=? WHERE person=? AND revoked_at IS NULL', new Date(now).toISOString(), person); return; }
    const before = this.sql.exec<Link>('SELECT * FROM slack_links WHERE person=?', person).toArray()[0];
    if (before && before.channel !== link.channel) this.sql.exec('DELETE FROM slack_deliveries WHERE person=?', person);
    else this.sql.exec('UPDATE slack_deliveries SET next_at=?, error=NULL, attempts=0 WHERE person=?', now, person);
    this.sql.exec('UPDATE slack_reposts SET next_at=?, error=NULL, attempts=0 WHERE want>sent', now);
    this.sql.exec('INSERT OR REPLACE INTO slack_links VALUES (?,?,?,?,?,NULL)', person, link.team, link.slackUser, link.channel, link.linkedAt);
    this.mark(standing, now, person);
  }
  kinds(person: string): SlackKind[] {
    const off = new Set(this.sql.exec<{ kind: string }>('SELECT kind FROM slack_link_kinds WHERE person=?', person).toArray().map((r) => r.kind));
    return SLACK_KINDS.filter((kind) => !off.has(kind));
  }
  private wants(person: string, card: GlassCard): boolean {
    const kind = kindOf(card);
    return !kind || !this.sql.exec('SELECT 1 FROM slack_link_kinds WHERE person=? AND kind=?', person, kind).toArray().length;
  }
  setKinds(person: string, on: SlackKind[], standing: GlassCard[], now: number) {
    const before = this.kinds(person);
    this.sql.exec('DELETE FROM slack_link_kinds WHERE person=?', person);
    for (const kind of SLACK_KINDS) if (!on.includes(kind)) this.sql.exec('INSERT INTO slack_link_kinds VALUES (?,?)', person, kind);
    const pending = this.sql.exec<Delivery>('SELECT * FROM slack_deliveries WHERE person=? AND want>sent', person).toArray();
    for (const job of pending) {
      const card = this.deps.card(job.card);
      if (card && !this.wants(person, card)) this.drop(job);
    }
    const added = on.filter((kind) => !before.includes(kind));
    this.mark(standing.filter((card) => added.includes(kindOf(card)!)), now, person);
  }
  private drop(job: Delivery) {
    if (job.ts) this.settle(job, { sent: job.want, error: null });
    else this.sql.exec('DELETE FROM slack_deliveries WHERE card=? AND person=?', job.card, job.person);
  }
  private controls(person: string, card: GlassCard, now: number): CardControl[] {
    if (card.terminal) return [];
    this.sql.exec('DELETE FROM slack_actions WHERE expires<?', now);
    const seq = seqOf(card);
    return this.deps.controllable(card).map((action) => {
      const key = JSON.stringify(action);
      const kept = this.sql.exec<{ handle: string }>('SELECT handle FROM slack_actions WHERE person=? AND card=? AND revision=? AND action=? AND expires>?',
        person, seq, card.revision, key, now + HANDLE_REUSED_WHILE_GOOD_FOR_MS).toArray()[0];
      if (kept) return { action, handle: kept.handle };
      const handle = `h${crypto.randomUUID().replace(/-/g, '')}`;
      this.sql.exec('INSERT INTO slack_actions VALUES (?,?,?,?,?,?)', handle, person, seq, card.revision, key, now + ACTION_HANDLE_MS);
      return { action, handle };
    });
  }
  pressed(person: string, handle: string, now: number): { card: GlassCard; action: GlassCardAction } | { refused: 'expired' | 'stale'; card?: GlassCard } {
    const row = this.sql.exec<{ person: string; card: number; revision: number; action: string; expires: number }>('SELECT * FROM slack_actions WHERE handle=?', handle).toArray()[0];
    if (!row || row.person !== person || row.expires <= now) return { refused: 'expired' };
    const card = this.deps.card(row.card);
    if (!this.serves(person)) return { refused: 'expired' };
    if (!card || card.revision !== row.revision || card.terminal) return { refused: 'stale', ...(card ? { card } : {}) };
    return { card, action: JSON.parse(row.action) };
  }
  forget(cards: number[]) {
    for (const card of cards) {
      this.sql.exec('DELETE FROM slack_deliveries WHERE card=?', card);
      this.sql.exec('DELETE FROM slack_actions WHERE card=?', card);
    }
  }
  refresh(person: string, card: GlassCard, now: number) {
    if (!this.serves(person) || !this.wants(person, card)) return;
    this.sql.exec('UPDATE slack_deliveries SET want=want+1, next_at=min(next_at,?) WHERE card=? AND person=? AND next_at<>?', now, seqOf(card), person, NEVER_UNTIL_RELINKED);
  }
  repost(request: string, update: { seq?: number; dispatches?: string[] }, now: number) {
    const started = (update.dispatches ?? []).filter((id) =>
      this.sql.exec('INSERT OR IGNORE INTO slack_reposts(request,key,want,next_at) VALUES (?,?,1,?)', request, `dispatch:${id}`, now).rowsWritten > 0);
    const row = this.sql.exec<{ seq: number }>("SELECT seq FROM slack_reposts WHERE request=? AND key='update'", request).toArray()[0];
    if (update.seq !== undefined && row && update.seq <= row.seq) return;
    const want = started.length ? 0 : 1, seq = update.seq ?? 0;
    if (!row) this.sql.exec("INSERT INTO slack_reposts(request,key,want,seq,next_at) VALUES (?,'update',?,?,?)", request, want, seq, now);
    else this.sql.exec(`UPDATE slack_reposts SET want=want+?, seq=max(seq,?), next_at=CASE WHEN ?=0 OR next_at=? THEN next_at ELSE min(next_at,?) END
      WHERE request=? AND key='update'`, want, seq, want, NEVER_UNTIL_RELINKED, now, request);
  }
  nextDue(): number | undefined {
    const row = this.sql.exec<{ at: number | null }>(`SELECT min(at) AS at FROM (SELECT min(next_at) AS at FROM slack_deliveries WHERE want>sent AND next_at<>?
      UNION ALL SELECT min(next_at) FROM slack_reposts WHERE want>sent AND next_at<>?)`, NEVER_UNTIL_RELINKED, NEVER_UNTIL_RELINKED).toArray()[0];
    return row?.at ?? undefined;
  }
  due(now: number): boolean {
    return this.sql.exec('SELECT 1 FROM slack_deliveries WHERE want>sent AND next_at<=? UNION ALL SELECT 1 FROM slack_reposts WHERE want>sent AND next_at<=? LIMIT 1', now, now).toArray().length > 0;
  }
  drain(): Promise<void> {
    this.running ??= this.run().finally(() => { this.running = undefined; });
    return this.running;
  }
  private async run() {
    const last = new Map<string, number>();
    this.sql.exec('DELETE FROM slack_reposts WHERE want<=sent AND next_at<?', Date.now() - REPOST_KEEP_MS);
    for (let calls = 0; calls < DRAIN_CALLS; ) {
      const job = this.sql.exec<Delivery>('SELECT * FROM slack_deliveries WHERE want>sent AND next_at<=? ORDER BY next_at, card LIMIT 1', Date.now()).toArray()[0];
      const repost = job ? undefined : this.sql.exec<Repost>('SELECT * FROM slack_reposts WHERE want>sent AND next_at<=? ORDER BY next_at, rowid LIMIT 1', Date.now()).toArray()[0];
      if (!job && !repost) return;
      try {
        if (job ? await this.deliver(job, last) : await this.repostOne(repost!, last)) calls++;
      } catch (e) {
        const name = e instanceof Error ? e.name : 'error';
        console.log(JSON.stringify({ slack: job ? 'delivery' : 'repost', ...(job ? { card: job.card } : {}), ok: false, outcome: 'failed', error: name }));
        const attempts = (job ?? repost!).attempts;
        const change = { attempts: attempts + 1, next_at: Date.now() + backoff(attempts), error: `failed: ${name}` };
        if (job) this.settle(job, change); else this.settleRepost(repost!, change);
      }
    }
  }
  private async spaced(channel: string, last: Map<string, number>) {
    const wait = (last.get(channel) ?? 0) + CONVERSATION_SPACING_MS - Date.now();
    if (wait > 0) await (this.deps.pause ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms))))(wait);
  }
  private async repostOne(job: Repost, last: Map<string, number>): Promise<boolean> {
    const target = this.deps.repostTarget?.(job.request);
    if (!target) { this.sql.exec('DELETE FROM slack_reposts WHERE request=? AND key=?', job.request, job.key); return false; }
    const live = (l: Link | undefined) => l && !l.revoked_at && l.channel === target.channel;
    const link = this.sql.exec<Link>('SELECT * FROM slack_links WHERE person=?', target.person).toArray()[0];
    if (!live(link)) { this.settleRepost(job, { next_at: NEVER_UNTIL_RELINKED, error: 'unlinked' }); return false; }
    const token = await this.deps.token(link!.team);
    if (!token) { this.settleRepost(job, { next_at: Date.now() + NOT_INSTALLED_RETRY_MS, error: 'not installed' }); return false; }
    const dispatch = job.key.startsWith('dispatch:') ? job.key.slice('dispatch:'.length) : undefined;
    const message = renderRepost(dispatch ? 'dispatch' : 'update', target.title, `${this.deps.glassOrigin}/${dispatch ? `#job/${dispatch}` : target.open}`);
    await this.spaced(link!.channel, last);
    if (!live(this.sql.exec<Link>('SELECT * FROM slack_links WHERE person=?', target.person).toArray()[0])) return false;
    const outcome = await new SlackApi(token).post(link!.channel, message, target.threadTs);
    last.set(link!.channel, Date.now());
    const now = Date.now();
    if (outcome.kind === 'sent') this.settleRepost(job, { sent: job.want, attempts: 0, next_at: now, error: null });
    else if (outcome.kind === 'refused') this.settleRepost(job, { next_at: NEVER_UNTIL_RELINKED, error: `refused: ${outcome.reason}` });
    else if (outcome.kind === 'later') this.settleRepost(job, { attempts: job.attempts + 1, next_at: now + outcome.afterMs, error: outcome.reason });
    else this.settleRepost(job, { attempts: job.attempts + 1, next_at: now + backoff(job.attempts), error: outcome.kind === 'unknown' ? outcome.reason : 'gone' });
    return true;
  }
  private settleRepost(job: Repost, change: Partial<Pick<Repost, 'sent' | 'attempts' | 'next_at' | 'error'>>) {
    const fields = Object.keys(change) as Array<keyof typeof change>;
    const sets = fields.map((f) => (f === 'sent' ? 'sent=max(sent,?)' : `${f}=?`)).join(',');
    this.sql.exec(`UPDATE slack_reposts SET ${sets} WHERE request=? AND key=?`, ...fields.map((f) => change[f] ?? null), job.request, job.key);
  }
  private async deliver(job: Delivery, last: Map<string, number>): Promise<boolean> {
    const link = this.sql.exec<Link>('SELECT * FROM slack_links WHERE person=?', job.person).toArray()[0];
    const card = this.deps.card(job.card);
    if (!card) { this.sql.exec('DELETE FROM slack_deliveries WHERE card=? AND person=?', job.card, job.person); return false; }
    if (!link || link.revoked_at) { this.settle(job, { next_at: NEVER_UNTIL_RELINKED, error: 'unlinked' }); return false; }
    if (!this.wants(job.person, card)) { this.drop(job); return false; }
    const endedBeforeEverPosted = !job.ts && card.terminal;
    if (endedBeforeEverPosted) { this.settle(job, { sent: job.want, error: null }); return false; }
    const token = await this.deps.token(link.team);
    if (!token) { this.settle(job, { next_at: Date.now() + NOT_INSTALLED_RETRY_MS, error: 'not installed' }); return false; }
    const message = renderCard(card, this.deps.glassOrigin, this.controls(job.person, card, Date.now()), this.deps.boat?.(card));
    const hash = await digest(JSON.stringify(message));
    if (job.ts && hash === job.sent_hash) { this.settle(job, { sent: job.want, error: null }); return false; }
    await this.spaced(link.channel, last);
    if (!this.serves(job.person) || !this.wants(job.person, card)) return false;
    const currentLink = this.sql.exec<Link>('SELECT * FROM slack_links WHERE person=?', job.person).toArray()[0];
    if (!currentLink || currentLink.channel !== link.channel || currentLink.team !== link.team || currentLink.user !== link.user) return false;
    if (!this.deps.card(job.card)) return false;
    const api = new SlackApi(token);
    const outcome = job.ts ? await api.update(link.channel, job.ts, message) : await api.post(link.channel, message, this.deps.thread?.(card, link.channel));
    last.set(link.channel, Date.now());
    this.record(job, outcome, hash);
    return true;
  }
  private record(job: Delivery, outcome: SlackOutcome, hash: string) {
    const now = Date.now();
    if (outcome.kind === 'sent') this.settle(job, { sent: job.want, ts: job.ts ?? outcome.ts, sent_hash: hash, attempts: 0, next_at: now, error: null });
    else if (outcome.kind === 'gone') this.settle(job, { ts: null, sent_hash: null, next_at: now, error: 'message gone' });
    else if (outcome.kind === 'refused') this.settle(job, { next_at: NEVER_UNTIL_RELINKED, error: `refused: ${outcome.reason}` });
    else if (outcome.kind === 'later') this.settle(job, { attempts: job.attempts + 1, next_at: now + outcome.afterMs, error: outcome.reason });
    else this.settle(job, { attempts: job.attempts + 1, next_at: now + backoff(job.attempts), error: outcome.reason });
  }
  private settle(job: Delivery, change: Partial<Omit<Delivery, 'card' | 'person' | 'want'>>) {
    const fields = Object.keys(change) as Array<keyof typeof change>;
    const sets = fields.map((f) => (f === 'sent' ? 'sent=max(sent,?)' : `${f}=?`)).join(',');
    this.sql.exec(`UPDATE slack_deliveries SET ${sets} WHERE card=? AND person=?`, ...fields.map((f) => change[f] ?? null), job.card, job.person);
  }
}
