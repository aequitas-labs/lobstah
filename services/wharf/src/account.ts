import { Threads } from './threads.js';
import { messageFileType, MESSAGE_FILE_TYPES } from '../../../packages/core/src/message-files.js';
import { DurableObject } from 'cloudflare:workers';
import { THREAD_ID } from '../../../packages/core/src/thread-model.js';
import type { ReportInput, BackendEvent, DispatchInput, DispatchView, GlassCard, GlassCardAction, MirrorHelmRequestPayload, WharfMirrorCall } from '../../../packages/core/src/backend-model.js';
import { ApiError, LEASE_MS, boatName, capability, digest, dispatchInput, hex, identifier, configuredTarget, object, reportInput, repoIdentity, requireThat, sameHash, text } from './protocol.js';
import { boatPermissions, permits, personPermissions, requiredPermission } from './permissions.js';
import type { Permission } from './permissions.js';
import { personSessionLive } from './auth.js';
import { GlassState, glassSchema, glassTables } from './glass-state.js';
import { Cards } from './cards.js';
import { SlackOutbox } from './slack-outbox.js';
import type { SlackKind } from './slack-outbox.js';
import { installationToken } from './slack-install.js';
import type { SlackLink } from './slack-install.js';
import type { SlackMessageIn } from './slack-ingress.js';
import { MirrorState, attentionJson, mirrorAnswerKey, mirrorFileKey, mirrorSchema, mirrorSnapshotKey, mirrorTables } from './mirror-state.js';
import type { MirrorCleanup } from './mirror-state.js';
import { MIRROR_SNAPSHOT_MAX_JSON_BYTES } from '../../../packages/core/src/backend-model.js';
import { ANSWER_INLINE_MAX_BYTES, MINIMUM_SOCKET_CLIENT, PING_TEXT, PONG_TEXT, SOCKET_EVENTS_PER_MESSAGE, WHARF_SOCKET_PROTOCOL, decodeFrame, encodeFrame, offersSocketProtocol, parseClientMessage } from '../../../packages/core/src/wharf-socket.js';
import type { CallMessage, CommandMessage, NudgeMessage, ServerSocketMessage, SocketFrame } from '../../../packages/core/src/wharf-socket.js';

/** How often a boat's snapshot sent on its socket is also stored (its row and R2 copy): every change still reaches the glass at once. */
const SNAPSHOT_STORE_MS = 60_000;

export type Actor = { kind: 'person' | 'boat'; id: string; permissions: Permission[] } | { kind: 'dispatch'; id: string; epoch: number };
/** What a Slack action came to: done, a form to ask for words first, or why not, said to the person. */
export type SlackActionResult = { done: true } | { form: { title: string; prompt: string } } | { refused: string };
type DispatchRow = { id: string; data: string; state: string; worker: string | null; boat: string | null; epoch: number; lease: number; hash: string | null; nonce: string | null };
type BoatRow = { id: string; name: string; hash: string; revoked: number };
type WorkerRow = { id: string; boat: string; repo?: string; seen: number; target?: import('../../../packages/core/src/configured-trap-model.js').ConfiguredTrapTarget };
type StoredResult = { status: number; value: unknown };
/**
 * A grounds' helm: its session, who holds it, the boat it runs on and
 * its lease. `mirror` marks a Mac's own helm, which gets Slack DMs over its
 * boat's socket and steers nothing on the wharf.
 */
type HelmSeat = { session: string; actor: string; until: number; remindSecs: number; grounds?: string; boat?: string; mirror?: true };
/**
 * What a socket keeps across hibernation (well under the 16 KB attachment
 * limit): who it is, its credential's hash (never the secret), and the
 * command fields its messages run under.
 */
type SocketAttachment = { actor: Actor; hash: string; account: string; sessionId?: string; protocol: typeof WHARF_SOCKET_PROTOCOL;
  base: Pick<Command, 'account' | 'helm' | 'personId' | 'personSessionId' | 'token'> };
/** The most sockets one account holds at once: boats, glass tabs and waiting helms together. */
const SOCKET_LIMIT = 256;
type FileRow = { id: string; dispatch: string; name: string; size: number; hash: string; ready: number };
export type Command = { account: string; helm: boolean; personId?: string; token: string; method: string; path: string; key?: string; session?: string; body: unknown; after?: string;
  personSessionId?: string;
  prepared?: { id?: string; hash: string } };
const HELM_MS = 120_000;

/**
 * How long a mutation's Idempotency-Key replays its first result. Clients
 * never retry on their own: a timeout says the state is unknown, and a person
 * or agent runs the command again with `--request-key` (a multi-step publish
 * resumes from its base key; a boat reports a card answer under
 * `answer-<receipt>` each pass until it settles). A day covers a retry after
 * an outage or in the next session; after it, the same key runs as new.
 */
export const IDEM_WINDOW_MS = 24 * 60 * 60 * 1000;

/**
 * One account's only coordination authority. Clients hold hibernatable
 * sockets (lobstah.2) and get each event pushed; pings are answered by the
 * runtime without waking the object. One alarm, set only while something is
 * due (a lease, a paused report's end, a live mirror call, an open request, a
 * waiting card answer, a Slack retry), stands in for the polls that used to
 * observe expiry; with nothing due there is no alarm and no timer.
 */
export class Account extends DurableObject<Env> {
  private glass: GlassState;
  private threads: Threads;
  private cards: Cards;
  private outbox: SlackOutbox;
  private mirrorState: MirrorState;
  /** The newest event already pushed to sockets; events after it go out on the next push. */
  private pushedSeq = 0;
  private pushPending = false;
  /** Relays held open over HTTP, waiting for their call's answer, by call id. */
  private readonly answerWaiters = new Map<string, Array<() => void>>();
  /** When each boat's socket snapshot was last stored (row and R2), in this instance: at most every SNAPSHOT_STORE_MS. */
  private readonly snapshotStoredAt = new Map<string, number>();
  /** Fetch is only for the private upgrade binding: normal state uses RPC. */
  async fetch(request: Request): Promise<Response> {
    try {
      requireThat(request.method === 'GET' && request.headers.get('Upgrade')?.toLowerCase() === 'websocket', 400, 'websocket upgrade required');
      const c: Command = JSON.parse(request.headers.get('X-Wharf-Command') ?? '{}');
      requireThat(c.path === 'wake' && c.method === 'GET' && typeof c.token === 'string', 400, 'invalid wake request');
      const hash = await digest(c.token.startsWith('b.') || c.token.startsWith('d.') ? c.token.split('.').at(-1)! : c.token);
      requireThat(!this.get('deleted'), 410, 'account deleted');
      const actor = this.authenticate(c, hash, Date.now());
      // A work-only boat's socket tells it of work to claim; every other socket needs read.
      if (!(actor.kind === 'boat' && permits(actor.permissions, 'work'))) this.requirePermission(actor, 'read');
      this.budget(Date.now());
      requireThat(actor.kind !== 'person' || c.personSessionId && await personSessionLive(this.env, c.account, c.personSessionId), 401, 'session expired');
      requireThat(!this.get('deleted'), 410, 'account deleted');
      // A client from before the socket protocol is told to update, never served the old hints.
      if (!offersSocketProtocol(request.headers.get('Sec-WebSocket-Protocol'))) {
        return Response.json({ error: `this wharf speaks ${WHARF_SOCKET_PROTOCOL}; update lobstah to ${MINIMUM_SOCKET_CLIENT} or later`, minimumClient: MINIMUM_SOCKET_CLIENT }, { status: 426 });
      }
      requireThat(this.ctx.getWebSockets().length < SOCKET_LIMIT, 429, 'socket connection limit');
      const pair = new WebSocketPair();
      this.ctx.acceptWebSocket(pair[1], socketTags(actor, c));
      const attachment: SocketAttachment = { actor, hash, account: c.account, sessionId: c.personSessionId, protocol: WHARF_SOCKET_PROTOCOL,
        base: { account: c.account, helm: c.helm, personId: c.personId, personSessionId: c.personSessionId, token: credentialName(c.token) } };
      pair[1].serializeAttachment(attachment);
      // A glass tab open is what makes mirror boats put their snapshots at once.
      if (isGlass(c)) this.ctx.waitUntil(this.pushWatch());
      return new Response(null, { status: 101, webSocket: pair[0], headers: { 'Sec-WebSocket-Protocol': WHARF_SOCKET_PROTOCOL } });
    } catch (e) {
      if (e instanceof ApiError) return Response.json({ error: e.message }, { status: e.status });
      return Response.json({ error: 'wake unavailable' }, { status: 503 });
    }
  }
  /**
   * One message from a client: catch up from a cursor, or run a command as
   * its HTTP route would. The socket's credential is checked again first; a
   * revoked or expired one closes the socket.
   */
  async webSocketMessage(socket: WebSocket, data: string | ArrayBuffer) {
    const a = socket.deserializeAttachment() as SocketAttachment | null;
    if (!a || a.protocol !== WHARF_SOCKET_PROTOCOL) return void socket.close(1008, 'unknown socket');
    if (!await this.socketAllowed(a)) return void socket.close(1008, 'credential expired or revoked');
    // The runtime answers pings while the object hibernates; one that reaches a live instance gets the same answer.
    if (data === PING_TEXT) return void socket.send(PONG_TEXT);
    if (typeof data !== 'string') return void await this.boatFrame(socket, a, data);
    const message = parseClientMessage(data);
    if ('invalid' in message) return void send(socket, { t: 'error', reason: message.invalid });
    if (message.t === 'resume') {
      this.resume(socket, a, message.after);
      if (a.actor.kind === 'boat') await this.catchUpBoat(socket, a);
      return;
    }
    if (message.t === 'attention') return void await this.boatAttention(socket, a, message.attention);
    if (message.t === 'grounds') return void this.boatGrounds(socket, a, message.grounds);
    if (message.t === 'call') return void send(socket, { t: 'result', id: message.id, ...await this.socketCall(a, message) });
    send(socket, { t: 'result', id: message.id, ...await this.socketCommand(a, message) });
    await this.afterChange();
  }
  webSocketClose(socket: WebSocket, code: number, reason: string) {
    socket.close(code === 1005 || code === 1006 ? 1000 : code, reason);
    // The last glass tab gone: the boats stop sending snapshots.
    if (this.ctx.getTags(socket).includes('glass')) this.ctx.waitUntil(this.pushWatch(socket));
  }
  webSocketError(socket: WebSocket) { socket.close(1011, 'socket connection failed'); }
  /**
   * Whether a socket's credential still holds: a boat not revoked, with read
   * or work (a work-only boat learns of work it may claim); a person's
   * session still live.
   */
  private async socketAllowed(a: SocketAttachment): Promise<boolean> {
    if (this.get('deleted')) return false;
    if (a.actor.kind === 'boat') return this.boatHolds(a, 'read') || this.boatHolds(a, 'work');
    return a.actor.kind === 'person' && !!a.sessionId && await personSessionLive(this.env, a.account, a.sessionId);
  }
  /**
   * The events as this socket may see them. A boat without read sees each
   * event's kind, job and time, never its note or boat name: enough to know
   * there is work to claim, as `GET events` would not tell it.
   */
  private eventsFor(a: SocketAttachment, events: BackendEvent[]): BackendEvent[] {
    if (a.actor.kind !== 'boat' || this.boatHolds(a, 'read')) return events;
    return events.map(({ note: _note, boatName: _boat, ...event }) => event);
  }
  /** Tell one boat's sockets to read a route that changed without an event. */
  private nudgeBoat(boat: string, read: NudgeMessage['read']) {
    for (const socket of this.ctx.getWebSockets(`boat:${boat}`)) {
      try {
        const a = socket.deserializeAttachment() as SocketAttachment | null;
        if (a?.protocol === WHARF_SOCKET_PROTOCOL && (this.boatHolds(a, 'read') || this.boatHolds(a, 'work'))) send(socket, { t: 'nudge', read });
      } catch { /* disconnected */ }
    }
  }
  /** Send every event after `after`, in messages of at most SOCKET_EVENTS_PER_MESSAGE, then hello with the newest cursor. */
  private resume(socket: WebSocket, a: SocketAttachment, after: string | undefined) {
    const generation = this.get('generation')!;
    let seq = 0;
    if (after !== undefined) {
      const [g, n] = after.split('.');
      // Another generation is another account's history: the client starts again from now.
      seq = g === generation && /^\d+$/.test(n ?? '') && Number.isSafeInteger(Number(n)) ? Number(n) : this.newestSeq();
    } else seq = this.newestSeq();
    for (;;) {
      const page = this.eventsAfter(seq, SOCKET_EVENTS_PER_MESSAGE);
      if (!page.events.length) break;
      send(socket, { t: 'event', events: this.eventsFor(a, page.events), cursor: page.cursor });
      seq = page.seq;
    }
    send(socket, { t: 'hello', protocol: WHARF_SOCKET_PROTOCOL, cursor: `${generation}.${seq}` });
  }
  /** A socket's command, run as its HTTP route under the socket's own credential. Claims and enrolment stay HTTP: they mint credentials. */
  private async socketCommand(a: SocketAttachment, m: CommandMessage): Promise<StoredResult> {
    // A glass tab's cookie reaches only the glass's own routes (glass-browser.ts); its socket runs no command until it has the same list.
    if (a.base.token.startsWith('browser:')) return { status: 403, value: { error: 'the glass sends its commands over HTTP' } };
    // A boat may read its own grants on the socket; every other private route stays HTTP.
    const ownBoat = m.path === '_boat' && m.method === 'GET';
    if (m.path === 'claims' || m.path === 'boats' || (m.path.startsWith('_') && !ownBoat)) return { status: 400, value: { error: `${m.path} is HTTP only` } };
    const c: Command = { ...a.base, method: m.method, path: m.path, key: m.id, body: m.method === 'GET' ? {} : (m.body ?? {}), ...(m.session ? { session: m.session } : {}) };
    try {
      return await this.command(c, a.hash);
    } catch (e) {
      if (e instanceof ApiError) return { status: e.status, value: { error: e.message } };
      throw e;
    }
  }
  /**
   * A glass tab's relayed call: made exactly as the HTTP relay makes it
   * (`POST mirror/calls`), and answered later by an `answer` frame when the
   * boat answers. The result says it was accepted (202), or why not; the same
   * id again is the same call (409 means it already stands).
   */
  private async socketCall(a: SocketAttachment, m: CallMessage): Promise<StoredResult> {
    if (a.actor.kind !== 'person') return { status: 403, value: { error: 'only a signed-in person relays calls' } };
    const body = { id: m.id, boat: m.boat, ...(m.read !== undefined ? { read: m.read } : {}), ...(m.write !== undefined ? { write: m.write } : {}), ...(m.files ? { files: m.files } : {}) };
    const c: Command = { ...a.base, method: 'POST', path: 'mirror/calls', body };
    const created = JSON.parse(await this.mirror(JSON.stringify(c))) as StoredResult;
    if (created.status === 200 || created.status === 409) return { status: 202, value: { id: m.id } };
    return created;
  }
  /** Send a binary frame to every glass tab whose session still holds. */
  private async pushFrame(header: SocketFrame, payload?: Uint8Array) {
    const frame = encodeFrame(header, payload);
    for (const socket of this.ctx.getWebSockets('glass')) {
      try {
        const a = socket.deserializeAttachment() as SocketAttachment | null;
        if (a?.protocol === WHARF_SOCKET_PROTOCOL && await this.socketAllowed(a)) socket.send(frame);
        else socket.close(1008, 'credential expired or revoked');
      } catch { try { socket.close(1011, 'socket unavailable'); } catch { /* disconnected */ } }
    }
  }
  /**
   * Private binding only: hold an HTTP relay until its call is answered (or
   * expires), or `ms` passes. The relay then reads the answer once, instead
   * of polling the call.
   */
  async awaitMirrorAnswer(id: string, ms: number): Promise<void> {
    const call = this.ctx.storage.sql.exec<{ data: string }>('SELECT data FROM mirror_calls WHERE id=?', id).toArray()[0];
    if (!call) return;
    const state = (JSON.parse(call.data) as { state: string }).state;
    if (state === 'answered' || state === 'expired') return;
    await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        const rest = (this.answerWaiters.get(id) ?? []).filter((w) => w !== done);
        if (rest.length) this.answerWaiters.set(id, rest); else this.answerWaiters.delete(id);
        resolve();
      };
      const timer = setTimeout(done, ms);
      this.answerWaiters.set(id, [...(this.answerWaiters.get(id) ?? []), done]);
    });
  }
  /**
   * Push the events after the last pushed one to every socket whose
   * credential still holds, and close the rest. Events from one command go
   * out together: a push already scheduled carries the later ones too.
   */
  private async push() {
    const page = this.eventsAfter(this.pushedSeq, SOCKET_EVENTS_PER_MESSAGE);
    if (!page.events.length) return;
    this.pushedSeq = page.seq;
    for (const socket of this.ctx.getWebSockets()) {
      try {
        const a = socket.deserializeAttachment() as SocketAttachment | null;
        if (a?.protocol === WHARF_SOCKET_PROTOCOL && await this.socketAllowed(a)) send(socket, { t: 'event', events: this.eventsFor(a, page.events), cursor: page.cursor });
        else socket.close(1008, 'credential expired or revoked');
      } catch { try { socket.close(1011, 'socket unavailable'); } catch { /* disconnected */ } }
    }
    // More than one message's worth: the rest go in the next push.
    if (this.eventsAfter(this.pushedSeq, 1).events.length) await this.push();
  }
  /** The newest event's sequence number; 0 for an account with none. */
  private newestSeq(): number {
    return this.ctx.storage.sql.exec<{ seq: number | null }>('SELECT max(seq) AS seq FROM events').one().seq ?? 0;
  }
  /** Up to `limit` events after `after`, as clients read them, with the newest one's cursor and sequence number. */
  private eventsAfter(after: number, limit: number): { events: BackendEvent[]; cursor: string; seq: number } {
    const generation = this.get('generation')!;
    const rows = this.ctx.storage.sql.exec<{ seq: number; kind: string; dispatch: string | null; at: string; note: string | null }>('SELECT e.*,d.note FROM events e LEFT JOIN event_details d ON d.seq=e.seq WHERE e.seq>? ORDER BY e.seq LIMIT ?', after, limit).toArray();
    const events: BackendEvent[] = rows.map((r) => ({ cursor: `${generation}.${r.seq}`, kind: r.kind, ...(r.dispatch ? { dispatchId: r.dispatch } : {}), at: r.at, ...(r.note ? { note: r.note } : {}) }));
    for (const e of events) {
      if (e.kind === 'thread' && e.note) e.thread = this.threads.event(e.note);
      if (e.kind === 'decision-answer' && e.note) {
        const row = this.ctx.storage.sql.exec<{data: string}>('SELECT data FROM documents WHERE id=?', e.note).toArray()[0];
        if (row) e.threadId = (JSON.parse(row.data) as {thread?: string}).thread;
      }
    }
    // Historical events still label an addressed boat with its current name.
    for (const e of events) if (e.dispatchId) {
      const d = this.ctx.storage.sql.exec<DispatchRow>('SELECT * FROM dispatches WHERE id=?', e.dispatchId).toArray()[0];
      const target = d ? this.targetBoat(JSON.parse(d.data)) : undefined;
      if (target) {
        e.boatName = target.name;
        if (e.note) e.note = e.note.replace(/boat [a-z0-9_-]+/g, `boat ${target.name}`);
      }
    }
    const seq = rows.at(-1)?.seq ?? after;
    return { events, cursor: `${generation}.${seq}`, seq };
  }
  /**
   * The earliest time something becomes due without any request: a lease
   * ends (or a paused report's hold), a worker goes stale while untargeted
   * work waits, a live mirror call or an open request expires, a card answer
   * no boat took expires, or a Slack delivery's retry comes round. None when
   * nothing is due.
   */
  private nextDue(now: number): number | undefined {
    const times: number[] = [];
    for (const d of this.ctx.storage.sql.exec<{ id: string; lease: number }>("SELECT id,lease FROM dispatches WHERE state='active'").toArray()) {
      if (d.lease > now) { times.push(d.lease); continue; }
      const last = this.lastReport(d.id);
      if (last?.verb === 'paused' && Date.parse(last.until ?? '') > now) times.push(Date.parse(last.until!));
    }
    // A worker that goes stale can leave untargeted queued work with no one to serve it: the glass says so.
    if (this.ctx.storage.sql.exec("SELECT 1 FROM dispatches WHERE state='queued' AND json_extract(data,'$.target') IS NULL LIMIT 1").toArray().length) {
      const stale = this.ctx.storage.sql.exec<{ at: number | null }>('SELECT min(seen) AS at FROM workers WHERE seen>?', now - LEASE_MS).one().at;
      if (stale !== null) times.push(stale + LEASE_MS);
    }
    for (const at of [this.mirrorState.nextExpiry(now), this.glass.nextExpiry(now), this.cards.nextExpiry(now), this.outbox.nextDue(), this.threads.nextDue(now)]) if (at !== undefined) times.push(at);
    return times.length ? Math.max(Math.min(...times), now) : undefined;
  }
  /** Set the alarm to the next due time, move it when that changed, or delete it when nothing is due. */
  private async scheduleAlarm() {
    if (this.get('deleted')) return void await this.ctx.storage.deleteAlarm();
    const next = this.nextDue(Date.now());
    const current = await this.ctx.storage.getAlarm();
    if (next === undefined) { if (current !== null) await this.ctx.storage.deleteAlarm(); }
    else if (current !== next) await this.ctx.storage.setAlarm(next);
  }
  /** After anything that may have changed what is due: deliver to Slack what is due now, then move the alarm. */
  private async afterChange() {
    if (!this.get('deleted') && this.outbox.due(Date.now())) this.ctx.waitUntil(this.outbox.drain().catch(() => {}).then(() => this.scheduleAlarm()));
    await this.scheduleAlarm();
  }
  /**
   * The alarm: observe what came due with no request (expired leases and
   * requests, stale workers, expired calls and answers), push the events it
   * made, deliver Slack retries, and set the next alarm.
   */
  async alarm() {
    if (this.get('deleted')) return;
    const now = Date.now();
    const account = this.ctx.id.name;
    const cleanup = this.ctx.storage.transactionSync(() => {
      this.expire(now); this.threads.maintain(now); this.availability(now);
      const keys = this.mirrorState.expire(account ?? '', now);
      this.cards.project(now);
      return keys;
    });
    // Without the account's name its R2 keys are unknown; the next mirror request removes them.
    if (account) this.dropMirrorFiles(cleanup);
    if (this.outbox.due(now)) await this.outbox.drain().catch(() => {});
    await this.push();
    await this.scheduleAlarm();
  }
  /** Serialises only R2 mutations in this live instance; ownership stays in SQL. */
  private fileTail: Promise<unknown> = Promise.resolve();
  /** Private binding only: the signed-in approval page chooses a visible name. */
  availableBoatName(requested: string, own?: string): string {
    const base = boatName(requested);
    const taken = (name: string) => this.ctx.storage.sql.exec<{ id: string }>('SELECT id FROM boats WHERE name=? COLLATE NOCASE', name).toArray().some((b) => b.id !== own);
    if (!taken(base)) return base;
    for (let n = 2; n <= Number(this.env.MAX_ROWS) + 2; n++) {
      const suffix = `-${n}`, candidate = `${base.slice(0, 64 - suffix.length).replace(/-+$/, '')}${suffix}`;
      if (!taken(candidate)) return candidate;
    }
    throw new ApiError(409, 'no available boat name; choose another name');
  }
  async handle(command: string): Promise<string> { return JSON.stringify(await this.request(JSON.parse(command))); }
  async request(c: Command): Promise<StoredResult> {
    try {
      return c.path === 'boats' && c.method === 'POST' ? await this.issue(c)
        : c.path === 'claims' && c.method === 'POST' ? await this.claim(c) : await this.command(c);
    } catch (e) {
      if (e instanceof ApiError) return { status: e.status, value: { error: e.message } };
      throw e;
    } finally {
      // After the command commits, its card changes go out; a failed drain is retried by the alarm.
      if (c.method === 'POST' && /^threads\/[^/]+\/(seen|dismiss-notice)$/.test(c.path)) this.ctx.waitUntil(this.refreshThreadReaders());
      if (!(c.method === 'GET' && (c.path === 'glass' || c.path === 'threads' || c.path.startsWith('threads/')))) await this.afterChange();
    }
  }
  /** Read cursors refresh glass tabs without adding a helm wake event. */
  private async refreshThreadReaders(): Promise<void> {
    const seq = this.ctx.storage.sql.exec<{n: number}>('SELECT coalesce(max(seq),0) AS n FROM events').one().n;
    for (const socket of this.ctx.getWebSockets('glass')) {
      try {
        const a = socket.deserializeAttachment() as SocketAttachment | null;
        if (a && await this.socketAllowed(a)) send(socket, { t: 'event', events: [], cursor: `${this.get('generation')}.${seq}` });
      } catch { /* A closed tab catches up on its next read. */ }
    }
  }
  /** Private binding only: deliver what is due now, and wait for it. */
  async deliverSlack(): Promise<void> { await this.outbox.drain(); }
  /**
   * The boat a card's Slack message names: the boat that published it, the
   * boat that claimed a wharf job, the boat a boat card is about, or else
   * the wharf.
   */
  private cardBoat(card: GlassCard): string | undefined {
    const name = (id: string | null | undefined) => (id ? this.ctx.storage.sql.exec<{ name: string }>('SELECT name FROM boats WHERE id=?', id).toArray()[0]?.name : undefined);
    if (card.source.startsWith('boat:')) return name(card.source.slice(5));
    const job = card.family === 'dispatch' || card.family === 'question' || card.family === 'landed'
      ? this.ctx.storage.sql.exec<{ boat: string | null }>('SELECT boat FROM dispatches WHERE id=?', card.key.split('@')[0]!).toArray()[0]?.boat : undefined;
    // A Slack request sent to a Mac's helm names that Mac.
    const mac = card.family === 'request' ? this.glass.workRequest(card.key)?.mirror?.boat : undefined;
    return name(card.family === 'boat' ? card.key : job ?? mac) ?? 'wharf';
  }
  /** Private binding only: a person's Slack link as D1 now holds it, or none. Changes no card. */
  async linkSlack(person: string, link: SlackLink | null): Promise<void> {
    const now = Date.now();
    this.ctx.storage.transactionSync(() => {
      this.outbox.link(person, link, this.cards.store.list(now).filter((c) => !c.terminal), now);
      if (!link) this.cards.refuseSlackAnswers(person, now);
    });
    await this.afterChange();
  }
  /** Private binding only: the kind groups a person's Slack gets, set first when given. Request receipts are always sent. */
  async slackKinds(person: string, kinds?: SlackKind[]): Promise<SlackKind[]> {
    if (kinds) {
      const now = Date.now();
      this.ctx.storage.transactionSync(() => this.outbox.setKinds(person, kinds, this.cards.store.list(now).filter((c) => !c.terminal), now));
      await this.afterChange();
    }
    return this.outbox.kinds(person);
  }
  /**
   * Private binding only: a verified DM message from this account's linked
   * person. It is recorded, and its receipt queued, before Slack hears back.
   * It goes to whichever helm holds the seat: a Mac's over its socket, or
   * the wharf's own. With no helm it waits for the next one.
   */
  async slackMessage(person: string, message: SlackMessageIn): Promise<{ request?: string; ignored?: string }> {
    let call: string | undefined;
    const result = this.ctx.storage.transactionSync(() => {
      requireThat(!this.get('deleted'), 410, 'account deleted');
      const now = Date.now(); this.expire(now); this.capacity();
      const mac = this.macHelm(now);
      const preferred = this.seat(now);
      const { relay, ...recorded } = this.glass.slackMessage(message, person, now, mac?.grounds ?? (preferred && !preferred.mirror ? preferred.grounds : undefined), mac);
      if (relay) call = this.mirrorState.queueWrite(relay.boat, { kind: 'helm-request', payload: relay.payload }, 'wharf', now).id;
      this.cards.project(now);
      return recorded;
    });
    if (call) await this.pushCall(call);
    await this.afterChange();
    return result;
  }
  /**
   * Private binding only: the linked person pressed a button on a card's
   * Slack message, or sent its answer form. The handle must be theirs, live,
   * and for the card's current state; the action then goes through the same
   * path as the glass, and the first valid answer stands.
   */
  async slackAction(person: string, handle: string, answer?: string): Promise<SlackActionResult> {
    const result = this.ctx.storage.transactionSync((): SlackActionResult => {
      requireThat(!this.get('deleted'), 410, 'account deleted');
      const now = Date.now(); this.expire(now);
      const pressed = this.outbox.pressed(person, handle, now);
      if ('refused' in pressed) {
        // An older message shows the card as it now stands.
        if (pressed.card) this.outbox.refresh(person, pressed.card, now);
        return { refused: pressed.refused === 'expired' ? 'This button expired. Open the card again from its newest message or the glass.' : 'This card changed since. Its message now shows where it stands.' };
      }
      const done = this.cardAction(pressed.card, pressed.action, person, answer, now);
      this.cards.project(now);
      return done;
    });
    await this.afterChange();
    return result;
  }
  /**
   * One action on a card. The wharf's own cards go through the glass's own
   * path. A boat's card gets a receipt for that boat, which alone applies it.
   * A form is asked for first when an answer needs words.
   */
  private cardAction(card: GlassCard, action: GlassCardAction, person: string, answer: string | undefined, now: number): SlackActionResult {
    const words = answer?.trim();
    const form = (prompt: string): SlackActionResult => ({ form: { title: card.title, prompt } });
    if (card.source !== 'wharf') {
      if (action.kind === 'answer-text' && !words) return form('Your answer');
      return this.cards.answerForBoat(card, action, action.kind === 'answer-text' ? words : undefined, person, now);
    }
    try {
      if (card.family === 'decision' && action.kind === 'answer') this.glass.answerDecision(card.key, action.option, undefined, person, now);
      else if (card.family === 'decision' && action.kind === 'answer-text') { if (!words) return form('Your answer'); this.glass.answerDecision(card.key, undefined, words, person, now); }
      else if ((card.family === 'decision' || card.family === 'report') && action.kind === 'seen') this.glass.ackDocument(card.key, 'slack', now);
      else if ((card.family === 'question' || card.family === 'landed') && action.kind === 'seen') this.glass.ackDispatch(card.key.split('@')[0]!, card.sourceAt, 'slack', now);
      else if ((card.family === 'question' || card.family === 'dispatch') && action.kind === 'message-helm') {
        if (!words) return form('Your message to the helm');
        this.glass.messageJob(card.key.split('@')[0]!, words, person, now);
      } else return { refused: 'Answer this card in the glass.' };
    } catch (e) {
      if (e instanceof ApiError && e.status < 500) return { refused: e.message };
      throw e;
    }
    return { done: true };
  }
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS boats (id TEXT PRIMARY KEY, name TEXT NOT NULL, hash TEXT NOT NULL, revoked INTEGER NOT NULL DEFAULT 0);
      CREATE UNIQUE INDEX IF NOT EXISTS boat_name ON boats(name COLLATE NOCASE);
      CREATE TABLE IF NOT EXISTS boat_permissions (boat TEXT PRIMARY KEY, permissions TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS workers (id TEXT PRIMARY KEY, boat TEXT NOT NULL, repo TEXT NOT NULL, seen INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS worker_repo ON workers(repo,seen);
      CREATE TABLE IF NOT EXISTS configured_workers (id TEXT PRIMARY KEY, boat TEXT NOT NULL, target TEXT NOT NULL, seen INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS worker_nicknames (worker TEXT PRIMARY KEY, nickname TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS unservable (dispatch TEXT PRIMARY KEY, repo TEXT NOT NULL, note TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS dispatches (id TEXT PRIMARY KEY, data TEXT NOT NULL, state TEXT NOT NULL, worker TEXT, boat TEXT, epoch INTEGER NOT NULL DEFAULT 0, lease INTEGER NOT NULL DEFAULT 0, hash TEXT, nonce TEXT);
      CREATE INDEX IF NOT EXISTS dispatch_worker ON dispatches(worker, state);
      CREATE TABLE IF NOT EXISTS reports (seq INTEGER PRIMARY KEY AUTOINCREMENT, dispatch TEXT NOT NULL, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS events (seq INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, dispatch TEXT, at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS event_details (seq INTEGER PRIMARY KEY, note TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS idem (actor TEXT NOT NULL, key TEXT NOT NULL, fingerprint TEXT NOT NULL, result TEXT NOT NULL, at INTEGER, PRIMARY KEY(actor,key));
      CREATE TABLE IF NOT EXISTS recoveries (id TEXT PRIMARY KEY, dispatch TEXT NOT NULL, epoch INTEGER NOT NULL, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS claims (dispatch TEXT NOT NULL, epoch INTEGER NOT NULL, hash TEXT NOT NULL, PRIMARY KEY(dispatch,epoch));
      CREATE TABLE IF NOT EXISTS catch_context (dispatch TEXT PRIMARY KEY, claim_helm INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS assistance_results (child TEXT PRIMARY KEY, parent TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS assistance_stops (child TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS messages (id INTEGER PRIMARY KEY AUTOINCREMENT, dispatch TEXT NOT NULL, text TEXT NOT NULL, received INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS files (id TEXT PRIMARY KEY, dispatch TEXT NOT NULL, name TEXT NOT NULL, size INTEGER NOT NULL, hash TEXT NOT NULL, ready INTEGER NOT NULL DEFAULT 0);
      ${glassSchema}
      ${mirrorSchema}
    `);
    ctx.storage.sql.exec('INSERT OR IGNORE INTO meta VALUES (?,?)', 'generation', crypto.randomUUID());
    // An idem record says when it was made, so it can expire. Records from before then have no time, and go first.
    if (!ctx.storage.sql.exec<{ name: string }>('PRAGMA table_info(idem)').toArray().some((c) => c.name === 'at')) ctx.storage.sql.exec('ALTER TABLE idem ADD COLUMN at INTEGER');
    // Request counts and the hosted glass's watch moved to memory; their old rows go (nothing to write once gone).
    ctx.storage.sql.exec("DELETE FROM meta WHERE key IN ('budget','mirror-budget','mirror-watched')");
    this.threads = new Threads(ctx.storage.sql, { person: () => ctx.id.name ?? 'owner', remindMs: () => (JSON.parse(this.get('helm') ?? 'null')?.remindSecs ?? 900) * 1000, helm: (c, a, n) => this.helm(c, a, n), event: (k, d, note) => this.event(k, d, note) });
    this.glass = new GlassState(ctx.storage.sql, { threadGrounds: () => [...new Set([...this.helmSeats().filter((seat) => seat.until > Date.now() && !seat.mirror && seat.grounds).map((seat) => seat.grounds!), ...this.threads.summaries(Date.now()).map(t => t.grounds)])], messageLimits: () => ({ maxBytes: Math.min(10 * 1024 * 1024, Number(this.env.MAX_FILE_BYTES)), maxFiles: 8, textMax: 20000, extensions: Object.keys(MESSAGE_FILE_TYPES) }), threads: (n) => this.threads.summaries(n), threadCheck: (id, g) => this.threads.checkCard(id, g), threadLink: (id, key, n) => this.threads.linkCard(id, key, n), helm: (c, a, n) => this.helm(c, a, n), read: (a) => this.requirePermission(a, 'read'), work: (a) => this.requirePermission(a, 'work'), event: (k, d, note) => this.event(k, d, note),
      helmLive: (now) => this.helmLive(now), slackUpdate: (request, update, now) => this.outbox.repost(request, update, now) });
    this.cards = new Cards(ctx.storage.sql, {
      dispatches: () => ctx.storage.sql.exec<DispatchRow>('SELECT * FROM dispatches ORDER BY rowid DESC LIMIT 100').toArray().map((d) => this.view(d) as DispatchView),
      documents: () => this.glass.publishedDocuments(), requests: (now) => this.glass.requestViews(now),
      workers: () => this.glass.workers(), boats: () => this.glass.boats(),
    }, {
      read: (a) => this.requirePermission(a, 'read'),
      // Work-only boats run traps, so they hold permission requests: either layer may restate its own cards.
      publish: (a) => requireThat(a.kind === 'boat' && (permits(a.permissions, 'read') || permits(a.permissions, 'work')), 403, 'boat credential required'),
      changed: (cards, now) => this.outbox.mark(cards, now),
      // After the answer's transaction commits, its boat reads it: an answer raises no event.
      answered: (source) => {
        if (!source.startsWith('boat:')) return;
        this.ctx.waitUntil(Promise.resolve().then(() => this.nudgeBoat(source.slice(5), 'cards/answers')));
      },
      // A mirror boat's cards are its local grounds': they lapse when it stops restating them.
      mirrored: (source) => source.startsWith('boat:') && ctx.storage.sql.exec(`SELECT 1 FROM boat_permissions p
        WHERE p.boat=? AND EXISTS (SELECT 1 FROM json_each(p.permissions) WHERE value='mirror')`, source.slice(5)).toArray().length > 0,
      forgotten: (cards) => this.outbox.forget(cards),
    });
    this.outbox = new SlackOutbox(ctx.storage.sql, {
      glassOrigin: env.GLASS_ORIGIN, card: (seq) => this.cards.store.get(`c${seq}`),
      // The workspace installation's own bot token, sealed at rest in D1.
      token: (team) => installationToken(env, team),
      // The wharf's own cards act through the glass's paths; a boat's cards become receipts that boat applies.
      // While an answer awaits its boat, or was applied, the card offers nothing more.
      controllable: (card) => {
        if (card.relay && (card.relay.state === 'awaiting boat' || card.relay.state === 'applied')) return [];
        // A boat's review card posts its drafted round from here, through that boat.
        const kinds = card.source === 'wharf' ? ['answer', 'answer-text', 'seen', 'message-helm']
          : ['answer', 'answer-text', 'allow-once', 'allow-always', 'deny', 'seen', ...(card.family === 'review' ? ['review-submit', 'review-approve'] : [])];
        return card.actions.filter((a) => kinds.includes(a.kind));
      },
      boat: (card) => this.cardBoat(card),
      // A work request's receipt replies in the thread of the message that asked, in that same DM.
      thread: (card, channel) => {
        const origin = card.source === 'wharf' && card.family === 'request' ? this.glass.requestOrigin(card.key) : undefined;
        return origin?.channel === channel ? origin.ts : undefined;
      },
      // A request's updates go under the message that asked, and open its helm thread, or its receipt until the boat names one.
      repostTarget: (request) => {
        const r = this.glass.workRequest(request);
        if (!r?.origin) return undefined;
        const card = ctx.storage.sql.exec<{ seq: number }>("SELECT seq FROM cards WHERE source='wharf' AND family='request' AND key=?", request).toArray()[0];
        const open = r.mirror?.thread ? `#thread/${r.mirror.thread}` : card ? `#card/c${card.seq}` : '';
        return { person: r.by, channel: r.origin.channel, threadTs: r.origin.ts, title: r.text ?? '', open };
      },
    });
    this.mirrorState = new MirrorState(ctx.storage.sql, { read: (a) => this.requirePermission(a, 'read'), mirror: (a) => this.requirePermission(a, 'mirror') });
    // Keepalives never wake the object: the runtime answers them, even while it hibernates.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(PING_TEXT, PONG_TEXT));
    // Events made before this instance started were pushed by the one before it, or are a resume's to replay.
    this.pushedSeq = this.newestSeq();
  }
  /**
   * Request counts per minute, kept in this instance's memory, never in
   * SQLite: they change on every request, and a row written per request
   * (about 3 rows_written each) is what spends the Durable Objects free tier.
   * An evicted instance starts the minute's count again. Whether a glass is
   * open is never stored: it is whether a glass socket is connected.
   */
  private readonly budgets = new Map<'account' | 'mirror', { window: number; count: number }>();
  /** Count one request against a per-minute budget, or refuse it. */
  private spend(which: 'account' | 'mirror', limit: number, now: number, message: string) {
    const window = Math.floor(now / 60000);
    const b = this.budgets.get(which);
    const count = b?.window === window ? b.count : 0;
    requireThat(count < limit, 429, message);
    this.budgets.set(which, { window, count: count + 1 });
  }
  private get(key: string): string | undefined {
    return this.ctx.storage.sql.exec<{ value: string }>('SELECT value FROM meta WHERE key=?', key).toArray()[0]?.value;
  }
  /** Move the pre-grounds lease once; its recorded grounds alone inherits it. */
  private migrateHelmSeats(): void {
    if (this.get('helm-scoped')) return;
    const legacy = JSON.parse(this.get('helm') ?? 'null') as HelmSeat | null;
    if (legacy) this.set(this.helmKey(legacy.grounds), JSON.stringify(legacy));
    this.set('helm-scoped', 'true');
  }
  /** Grounds names, never repos or boat identities, identify lease storage. */
  private helmKey(grounds?: string): string { return `helm:${grounds ?? ''}`; }
  /** All grounds leases, including expired seats used to reject displaced callers. */
  private helmSeats(): HelmSeat[] {
    this.migrateHelmSeats();
    return this.ctx.storage.sql.exec<{ value: string }>("SELECT value FROM meta WHERE key LIKE 'helm:%' ORDER BY rowid DESC").toArray().map((row) => JSON.parse(row.value) as HelmSeat);
  }
  /** Resolve an explicit grounds or an older caller's own session, never another session's seat. */
  private commandSeat(c: Command, actor: Actor): HelmSeat | undefined {
    const grounds = typeof c.body === 'object' && c.body !== null ? (c.body as { grounds?: unknown }).grounds : undefined;
    const seats = this.helmSeats();
    if (grounds !== undefined) {
      const named = seats.find((seat) => seat.grounds === identifier(grounds));
      // Pre-grounds clients may still hold the unnamed lease; named seats never borrow it.
      return named ?? seats.find((seat) => seat.grounds === undefined && seat.session === c.session && seat.actor === `${actor.kind}:${actor.id}`);
    }
    const owned = seats.filter((seat) => seat.session === c.session && seat.actor === `${actor.kind}:${actor.id}`);
    return owned.length === 1 ? owned[0] : undefined;
  }
  /** Account-level Slack routing preference only; never used to arbitrate a grounds lease. */
  private seat(now: number): HelmSeat | undefined {
    const h = JSON.parse(this.get('helm') ?? 'null') as HelmSeat | null;
    return h && h.until > now ? h : undefined;
  }
  /** Whether the wharf's own helm holds the seat. A Mac's helm steers its own boat, not the wharf. */
  private helmLive(now: number): boolean { return this.helmSeats().some((seat) => seat.until > now && !seat.mirror); }
  /** The Mac whose own helm holds the seat, while its socket is open: Slack DMs go to it. */
  private macHelm(now: number): { boat: string; name: string; grounds: string } | undefined {
    const h = this.seat(now);
    if (!h?.mirror || !h.grounds) return undefined;
    const boat = h.actor.slice('boat:'.length);
    return this.ctx.getWebSockets(`boat:${boat}`).length > 0 ? { boat, name: h.boat ?? boat, grounds: h.grounds } : undefined;
  }
  /** Slack requests that waited for a helm go to the Mac's helm holding the seat. Returns the calls to push once committed. */
  private relayWaiting(now: number): string[] {
    const mac = this.macHelm(now);
    if (!mac) return [];
    const calls = this.glass.relayWaiting(mac, now).map((relay) => this.mirrorState.queueWrite(relay.boat, { kind: 'helm-request', payload: relay.payload }, 'wharf', now).id);
    if (calls.length) this.cards.project(now);
    return calls;
  }
  private set(key: string, value: string) { this.ctx.storage.sql.exec('INSERT OR REPLACE INTO meta VALUES (?,?)', key, value); }
  private dispatch(id: string): DispatchRow {
    const d = this.ctx.storage.sql.exec<DispatchRow>('SELECT * FROM dispatches WHERE id=?', id).toArray()[0];
    requireThat(d, 404, 'dispatch not found'); return d;
  }
  private event(kind: string, dispatch?: string, note?: string) {
    this.ctx.storage.sql.exec('INSERT INTO events(kind,dispatch,at) VALUES (?,?,?)', kind, dispatch ?? null, new Date().toISOString());
    if (note) this.ctx.storage.sql.exec('INSERT INTO event_details VALUES (last_insert_rowid(),?)', note);
    // After the command's transaction commits, its events go to every socket.
    if (!this.pushPending && this.ctx.getWebSockets().length) {
      this.pushPending = true;
      this.ctx.waitUntil(Promise.resolve().then(() => { this.pushPending = false; return this.push(); }));
    }
  }
  private targetBoat(d: DispatchInput): BoatRow | undefined {
    return d.boat ? this.ctx.storage.sql.exec<BoatRow>('SELECT * FROM boats WHERE id=?', d.boat).toArray()[0] : undefined;
  }
  /** Which queued work no online worker can serve. Runs on every command, and on the alarm when a worker goes stale. */
  private availability(now: number) {
    const absent = this.ctx.storage.sql.exec<DispatchRow>(`SELECT d.* FROM dispatches d WHERE d.state='queued' AND json_extract(d.data,'$.target') IS NULL AND NOT EXISTS (
      SELECT 1 FROM workers w JOIN boats b ON b.id=w.boat LEFT JOIN boat_permissions p ON p.boat=b.id WHERE b.revoked=0 AND w.seen>?
      AND (p.boat IS NULL OR EXISTS (SELECT 1 FROM json_each(p.permissions) WHERE value='work'))
      AND w.repo=json_extract(d.data,'$.repoRemote') AND (json_extract(d.data,'$.for') IS NULL OR json_extract(d.data,'$.for')=w.id)
      AND (json_extract(d.data,'$.boat') IS NULL OR json_extract(d.data,'$.boat')=w.boat)
    )`, now - LEASE_MS).toArray();
    const ids = new Set(absent.map((d) => d.id));
    for (const row of this.ctx.storage.sql.exec<{ dispatch: string }>('SELECT dispatch FROM unservable').toArray()) {
      if (!ids.has(row.dispatch)) {
        this.ctx.storage.sql.exec('DELETE FROM unservable WHERE dispatch=?', row.dispatch);
        this.event('servable', row.dispatch);
      }
    }
    for (const d of absent) {
      const input = JSON.parse(d.data) as DispatchInput; const repo = input.repoRemote!;
      const target = this.targetBoat(input);
      const note = target ? `${repo}: boat ${target.name} has no eligible online worker${target.revoked ? ' (credential revoked)' : ''}` : `${repo}: no boat online has an eligible signed-on worker`;
      const previous = this.ctx.storage.sql.exec<{ note: string }>('SELECT note FROM unservable WHERE dispatch=?', d.id).toArray()[0];
      if (previous?.note !== note) {
        this.ctx.storage.sql.exec('INSERT OR REPLACE INTO unservable VALUES (?,?,?)', d.id, repo, note);
        this.event('unservable', d.id, note);
      }
    }
  }
  private view(d: DispatchRow) {
    const input = JSON.parse(d.data) as DispatchInput; const target = this.targetBoat(input);
    const unservable = this.ctx.storage.sql.exec<{ repo: string; note: string }>('SELECT repo,note FROM unservable WHERE dispatch=?', d.id).toArray()[0];
    const status = this.lastReport(d.id), ack = this.glass.dispatchAck(d.id, status?.at);
    const assistance = this.ctx.storage.sql.exec<DispatchRow>(`SELECT * FROM dispatches WHERE json_extract(data,'$.target.parentDispatch')=? ORDER BY rowid LIMIT 32`, d.id).toArray().map((child) => ({ id: child.id, state: child.state, note: this.lastReport(child.id)?.note, files: this.ctx.storage.sql.exec<{ id: string; name: string; size: number }>('SELECT id,name,size FROM files WHERE dispatch=? AND ready=1 LIMIT 32', child.id).toArray() }));
    return { ...input, ...(assistance.length ? { assistance } : {}), state: d.state, status, ...(ack ? { ack } : {}), ...(d.worker ? { workerId: d.worker } : {}), ...(d.boat ? { claimedBoat: d.boat } : {}), ...(target ? { boatName: target.name } : {}), ...(unservable ? { unservable } : {}) };
  }
  private authenticate(c: Command, hash: string, now: number): Actor {
    if (c.helm) return { kind: 'person', id: c.personId ?? 'person', permissions: personPermissions };
    const pieces = c.token.split('.'); requireThat(pieces[1] === c.account, 403, 'wrong account');
    if (pieces[0] === 'b') {
      const m = this.ctx.storage.sql.exec<BoatRow>('SELECT * FROM boats WHERE id=?', pieces[2]).toArray()[0];
      requireThat(m && !m.revoked && sameHash(hash, m.hash), 401, 'invalid boat credential');
      const row = this.ctx.storage.sql.exec<{ permissions: string }>('SELECT permissions FROM boat_permissions WHERE boat=?', m.id).toArray()[0];
      return { kind: 'boat', id: m.id, permissions: row ? JSON.parse(row.permissions) : ['work'] };
    }
    requireThat(pieces[0] === 'd', 401, 'invalid credential');
    const d = this.dispatch(pieces[2]); const epoch = Number(pieces[3]);
    // Recovery accepts an old token's proven epoch via an immutable capability,
    // checked separately below; it never changes dispatch authority.
    if (c.path === `dispatches/${d.id}/recovery`) {
      const old = this.ctx.storage.sql.exec<{hash: string}>('SELECT hash FROM claims WHERE dispatch=? AND epoch=?', d.id, epoch).toArray()[0];
      requireThat(old && sameHash(hash, old.hash), 401, 'invalid recovery credential');
      return { kind: 'dispatch', id: d.id, epoch };
    }
    requireThat(epoch === d.epoch && d.hash && sameHash(hash, d.hash), 409, 'stale claim epoch');
    requireThat(d.lease > now, 409, 'claim lease expired');
    return { kind: 'dispatch', id: d.id, epoch };
  }
  private expire(now: number) {
    this.glass.expire(now);
    for (const d of this.ctx.storage.sql.exec<DispatchRow>("SELECT * FROM dispatches WHERE state='active' AND lease<=?", now).toArray()) {
      const last = this.lastReport(d.id);
      if (last?.verb === 'paused' && Date.parse(last.until ?? '') > now) continue;
      this.ctx.storage.sql.exec("UPDATE dispatches SET state='queued',worker=NULL,boat=NULL,hash=NULL WHERE id=?", d.id);
      this.event('lease-lost', d.id); // unknown outcome, never inferred completion
    }
  }
  private lastReport(id: string): (ReportInput & { at: string }) | undefined {
    const row = this.ctx.storage.sql.exec<{ data: string }>('SELECT data FROM reports WHERE dispatch=? ORDER BY seq DESC LIMIT 1', id).toArray()[0];
    return row ? JSON.parse(row.data) : undefined;
  }
  private boatCanWork(id: string | null): boolean {
    if (!id) return false;
    const row = this.ctx.storage.sql.exec<{ revoked: number; permissions: string }>("SELECT b.revoked,coalesce(p.permissions,'[\"work\"]') AS permissions FROM boats b LEFT JOIN boat_permissions p ON p.boat=b.id WHERE b.id=?", id).toArray()[0];
    return !!row && !row.revoked && JSON.parse(row.permissions).includes('work');
  }
  private helm(c: Command, actor: Actor, now: number) {
    this.requirePermission(actor, 'helm');
    const h = this.commandSeat(c, actor);
    requireThat(h && h.session === c.session && h.actor === `${actor.kind}:${actor.id}` && h.until > now, 409, 'take or renew the helm lease first');
  }
  private requirePermission(actor: Actor, permission: Permission) {
    requireThat(actor.kind !== 'dispatch' && permits(actor.permissions, permission), 403, `${permission} permission required`);
    if (permission === 'work') requireThat(actor.kind === 'boat', 403, 'enrol this machine as a boat with lobstah wharf login before signing on or claiming work');
  }
  private authorize(c: Command, actor: Actor) {
    // Person sessions never fish, even if a caller retries a prior request.
    // A Mac's own helm takes the seat under its boat's mirror grant.
    const macSeat = c.path === 'helm/take' && c.method === 'POST' && typeof c.body === 'object' && c.body !== null && (c.body as { mirror?: unknown }).mirror === true;
    const permission = macSeat ? 'mirror' : requiredPermission(c.path, c.method);
    if (permission === 'work' && actor.kind === 'person') throw new ApiError(403, 'enrol this machine as a boat with lobstah wharf login before signing on or claiming work');
    if (actor.kind !== 'dispatch' && permission) this.requirePermission(actor, permission);
    if (actor.kind === 'dispatch') requireThat(c.path.startsWith(`dispatches/${actor.id}/`) || c.path === `dispatches/${actor.id}`, 403, 'dispatch scope required');
  }
  /**
   * Drop the oldest idem record once it is past the retry window: one row at
   * most per command, read by rowid (insertion order), so no scan and no
   * index. Each command adds one record and takes at most one expired one, so
   * the table settles at a window's worth of commands, and a backlog drains
   * one row per command.
   */
  private trimIdem(now: number) {
    const oldest = this.ctx.storage.sql.exec<{ id: number; at: number | null }>('SELECT rowid AS id, at FROM idem ORDER BY rowid LIMIT 1').toArray()[0];
    if (oldest && (oldest.at === null || oldest.at <= now - IDEM_WINDOW_MS)) this.ctx.storage.sql.exec('DELETE FROM idem WHERE rowid=?', oldest.id);
  }
  private budget(now: number) { this.spend('account', Number(this.env.REQUESTS_PER_MINUTE), now, 'account rate limit'); }
  /** The account's stored rows, against MAX_ROWS. Idem records are left out: the retry window bounds them (trimIdem). */
  private capacity() {
    const tables = ['boats', 'boat_permissions', 'workers', 'configured_workers', 'worker_nicknames', 'unservable', 'dispatches', 'reports', 'events', 'event_details', 'recoveries', 'claims', 'catch_context', 'messages', 'assistance_results', 'assistance_stops', 'files', ...glassTables, ...mirrorTables];
    const count = tables.reduce((n, t) => n + this.ctx.storage.sql.exec<{ n: number }>(`SELECT count(*) AS n FROM ${t}`).one().n, 0);
    requireThat(count < Number(this.env.MAX_ROWS) && this.ctx.storage.sql.databaseSize < Number(this.env.MAX_ACCOUNT_BYTES), 507, 'account storage limit');
  }
  /** One command in one transaction. A socket's command passes its credential's stored hash: the socket never keeps the secret. */
  async command(c: Command, credentialHash?: string): Promise<StoredResult> {
    const hash = credentialHash ?? await digest(c.token.startsWith('d.') || c.token.startsWith('b.') ? c.token.split('.').at(-1)! : c.token);
    const fingerprint = await digest(JSON.stringify([c.method, c.path, c.body, c.session]));
    // Crypto awaits are before the transaction. Auth and ownership are checked
    // inside it, including revocations that arrived while hashing.
    return this.ctx.storage.transactionSync(() => {
      const now = Date.now();
      requireThat(!this.get('deleted'), 410, 'account deleted');
      const actor = this.authenticate(c, hash, now); this.budget(now);
      this.authorize(c, actor);
      // These views are pure reads; the alarm owns maintenance even when it is due.
      if (c.method === 'GET' && (c.path === 'glass' || c.path === 'threads' || c.path.startsWith('threads/'))) return this.execute(c, actor, now);
      this.expire(now);
      if (c.method !== 'GET') {
        requireThat(c.key && /^[A-Za-z0-9_-]{1,128}$/.test(c.key), 400, 'Idempotency-Key required');
        const previous = this.ctx.storage.sql.exec<{ fingerprint: string; result: string }>('SELECT * FROM idem WHERE actor=? AND key=?', `${actor.kind}:${actor.id}`, c.key).toArray()[0];
        if (previous) { requireThat(previous.fingerprint === fingerprint, 409, 'idempotency key reused with different request'); return JSON.parse(previous.result); }
        this.capacity();
      }
      this.availability(now);
      const result = this.execute(c, actor, now);
      this.availability(now);
      // The wharf's cards move in the same transaction as the records they show.
      this.cards.project(now);
      if (c.method !== 'GET') {
        this.ctx.storage.sql.exec('INSERT INTO idem(actor,key,fingerprint,result,at) VALUES (?,?,?,?,?)', `${actor.kind}:${actor.id}`, c.key!, fingerprint, JSON.stringify(result), now);
        this.trimIdem(now);
      }
      return result;
    });
  }
  private execute(c: Command, actor: Actor, now: number): StoredResult {
    const ok = (value: unknown = {}): StoredResult => ({ status: 200, value });
    const b = c.method === 'GET' ? {} : object(c.body);
    if (c.path === '_boat' && c.method === 'GET') {
      requireThat(actor.kind === 'boat', 403, 'boat credential required');
      const boat = this.ctx.storage.sql.exec<BoatRow>('SELECT * FROM boats WHERE id=?', actor.id).one();
      return ok({ id: boat.id, name: boat.name, permissions: actor.permissions });
    }
    if (c.path === '_issue' && c.method === 'POST') {
      this.requirePermission(actor, 'admin'); requireThat(c.prepared?.id, 403, 'prepared credential required');
      const name = boatName(b.name);
      const selected = boatPermissions(b.permissions, b.confirmAdmin);
      const named = this.ctx.storage.sql.exec<BoatRow>('SELECT * FROM boats WHERE name=? COLLATE NOCASE', name).toArray()[0];
      const previous = b.enrol && b.expectedBoat ? this.ctx.storage.sql.exec<BoatRow>('SELECT * FROM boats WHERE id=?', identifier(b.expectedBoat)).toArray()[0] : named;
      if (b.enrol) {
        requireThat(!named || named.id === b.expectedBoat, 409, 'boat name already enrolled; choose another name');
        requireThat(b.expectedBoat ? previous && !previous.revoked && typeof b.proof === 'string' && sameHash(previous.hash, b.proof) : !previous, 409, 'prove the current boat credential or choose another name');
      }
      const id = previous?.id ?? c.prepared.id;
      this.ctx.storage.sql.exec('INSERT OR REPLACE INTO boats(id,name,hash,revoked) VALUES (?,?,?,0)', id, name, c.prepared.hash);
      this.ctx.storage.sql.exec('INSERT OR REPLACE INTO boat_permissions VALUES (?,?)', id, JSON.stringify(selected));
      this.event(previous ? 'boat-credential-rotated' : 'boat-issued', undefined, `boat: ${name}`);
      return { status: 201, value: { id, name, permissions: selected, issuance: c.prepared.id } };
    }
    if (c.path === '_claim' && c.method === 'POST') {
      requireThat(actor.kind === 'boat' && c.prepared, 403, 'boat scope required');
      requireThat(b.boat === undefined, 400, 'boat credentials cannot select another boat');
      const w = this.worker(b.worker, actor.id);
      requireThat(w.seen + LEASE_MS > now, 409, 'worker sign-on expired; renew first');
      requireThat(!this.ctx.storage.sql.exec("SELECT id FROM dispatches WHERE worker=? AND state='active'", w.id).toArray().length, 409, 'worker already has an open catch');
      // Addressed work remains sticky, including absent/stale workers.
      const d = w.target ? this.ctx.storage.sql.exec<DispatchRow>(`SELECT * FROM dispatches WHERE state='queued'
        AND json_extract(data,'$.target.profile')=? AND json_extract(data,'$.target.grounds')=? AND json_extract(data,'$.target.surface')=?
        AND (json_extract(data,'$.boat') IS NULL OR json_extract(data,'$.boat')=?) ORDER BY rowid LIMIT 1`, w.target.profile, w.target.grounds, w.target.surface, actor.id).toArray()[0]
        : this.ctx.storage.sql.exec<DispatchRow>(`SELECT * FROM dispatches WHERE state='queued' AND json_extract(data,'$.target') IS NULL
        AND json_extract(data,'$.repoRemote')=? AND (json_extract(data,'$.for')=? OR json_extract(data,'$.for') IS NULL)
        AND (json_extract(data,'$.boat') IS NULL OR json_extract(data,'$.boat')=?)
        ORDER BY CASE WHEN json_extract(data,'$.for')=? THEN 0 ELSE 1 END, rowid LIMIT 1`, w.repo, w.id, actor.id, w.id).toArray()[0];
      if (!d) return ok(null);
      const epoch = d.epoch + 1;
      this.ctx.storage.sql.exec("UPDATE dispatches SET state='active',worker=?,boat=?,epoch=?,lease=?,hash=? WHERE id=?", w.id, actor.id, epoch, now + LEASE_MS, c.prepared.hash, d.id);
      this.ctx.storage.sql.exec('INSERT INTO claims VALUES (?,?,?)', d.id, epoch, c.prepared.hash);
      this.ctx.storage.sql.exec('INSERT OR REPLACE INTO catch_context VALUES (?,?)', d.id, Number(this.helmLive(now)));
      this.event('claimed', d.id);
      return ok({ id: d.id, dispatch: JSON.parse(d.data), epoch, leaseUntil: new Date(now + LEASE_MS).toISOString() });
    }
    if (c.path === 'helm/take' && c.method === 'POST') {
      // A Mac's helm (`mirror`) was checked for its mirror grant; every other helm needs helm.
      const mac = b.mirror === true;
      if (!mac) this.requirePermission(actor, 'helm');
      const session = identifier(b.session);
      this.migrateHelmSeats();
      const grounds = b.grounds === undefined ? undefined : identifier(b.grounds);
      const previous = JSON.parse(this.get(this.helmKey(grounds)) ?? 'null') as HelmSeat | null;
      if (b.remindSecs !== undefined) requireThat(typeof b.remindSecs === 'number' && Number.isSafeInteger(b.remindSecs) && b.remindSecs > 0, 400, 'Choose a positive reminder interval');
      requireThat(!mac || b.grounds !== undefined, 400, 'a Mac’s helm names its grounds');
      const principal = `${actor.kind}:${actor.id}`;
      const same = !!previous && previous.session === session && previous.actor === principal && previous.until > now;
      // A second helm is refused, naming the one that holds the seat.
      if (previous && !same && previous.until > now && b.take !== true) {
        return { status: 409, value: { error: `The helm is held by session ${previous.session.slice(0, 8)} on ${previous.boat ?? 'the wharf'}. Sign on with --take to take it over, or leave it.`,
          holder: { session: previous.session, ...(previous.boat ? { boat: previous.boat } : {}) } } };
      }
      const boat = actor.kind === 'boat' ? this.ctx.storage.sql.exec<{ name: string }>('SELECT name FROM boats WHERE id=?', actor.id).toArray()[0]?.name : undefined;
      const h: HelmSeat = { session, actor: principal, until: now + HELM_MS, remindSecs: (b.remindSecs as number | undefined) ?? previous?.remindSecs ?? 900,
        ...(b.grounds === undefined ? {} : { grounds: identifier(b.grounds) }), ...(boat ? { boat } : {}), ...(mac ? { mirror: true as const } : {}) };
      this.set(this.helmKey(grounds), JSON.stringify(h));
      // Retain the last sign-on as the destination for unaddressed Slack DMs.
      this.set('helm', JSON.stringify(h));
      // A Mac's helm renews by taking again: only a new holder is news.
      if (!(mac && same)) this.event('helm-taken');
      const calls = this.relayWaiting(now);
      if (calls.length) this.ctx.waitUntil(Promise.resolve().then(async () => { for (const id of calls) await this.pushCall(id); }));
      return ok(h);
    }
    if (c.path === 'helm/renew' || c.path === 'helm/release') {
      requireThat(c.method === 'POST', 405, 'POST required'); this.helm(c, actor, now);
      const h = { session: c.session!, actor: `${actor.kind}:${actor.id}`, until: c.path.endsWith('release') ? 0 : now + HELM_MS };
      const previous = this.commandSeat(c, actor)!;
      const renewed: HelmSeat = { ...previous, ...h };
      this.set(this.helmKey(previous.grounds), JSON.stringify(renewed));
      if (this.seat(now)?.session === previous.session && this.seat(now)?.grounds === previous.grounds) this.set('helm', JSON.stringify(renewed));
      return ok(renewed);
    }
    if (c.path === 'boats' && c.method === 'GET') {
      this.requirePermission(actor, 'read');
      return ok(this.glass.boats());
    }
    if (c.path.startsWith('boats/') && c.path.endsWith('/revoke') && c.method === 'POST') {
      this.requirePermission(actor, 'admin');
      const id = identifier(c.path.split('/')[1]); const target = this.ctx.storage.sql.exec<BoatRow>('SELECT * FROM boats WHERE id=?', id).toArray()[0];
      requireThat(target, 404, 'boat not found');
      this.ctx.storage.sql.exec('UPDATE boats SET revoked=1 WHERE id=?', id); this.event('boat-revoked', undefined, `boat: ${target.name}`);
      // A revoked boat mirrors nothing: its snapshot and calls are dropped with its credential.
      this.dropMirrorFiles(this.mirrorState.forget(c.account, id)); return ok();
    }
    if (c.path === 'workers/sign-on' && c.method === 'POST') {
      requireThat(actor.kind === 'boat', 403, 'boat scope required');
      requireThat(b.boat === undefined, 400, 'boat credentials cannot select another boat');
      const id = identifier(b.worker);
      if (b.target !== undefined) {
        const target = configuredTarget(b.target);
        requireThat(!target.parentDispatch && b.repo === undefined && b.repoRemote === undefined, 400, 'configured worker has no repo or assistance parent');
        requireThat(target.surface !== 'claude-desktop' || b.harness === 'claude', 400, 'desktop profile requires Claude');
        requireThat(!this.ctx.storage.sql.exec('SELECT id FROM workers WHERE id=?', id).toArray().length, 409, 'worker identity already belongs to a repo trap');
        const old = this.ctx.storage.sql.exec<{ id: string; boat: string; repo: string; seen: number }>('SELECT * FROM configured_workers WHERE id=?', id).toArray()[0];
        requireThat(!old || old.boat === actor.id, 409, 'worker belongs to another boat');
        this.ctx.storage.sql.exec('INSERT OR REPLACE INTO configured_workers VALUES (?,?,?,?)', id, actor.id, JSON.stringify(target), now);
        this.glass.worker(id, { ...b, target }); this.event('worker-signed-on'); return ok({ id, target });
      }
      requireThat(!this.ctx.storage.sql.exec('SELECT id FROM configured_workers WHERE id=?', id).toArray().length, 409, 'worker identity already belongs to a configured trap');
      const repo = repoIdentity(b.repoRemote); const nickname = identifier(b.repo);
      const old = this.ctx.storage.sql.exec<{ id: string; boat: string; repo: string; seen: number }>('SELECT * FROM workers WHERE id=?', id).toArray()[0];
      requireThat(!old || old.boat === actor.id, 409, 'worker belongs to another boat');
      this.ctx.storage.sql.exec('INSERT OR REPLACE INTO workers VALUES (?,?,?,?)', id, actor.id, repo, now);
      this.ctx.storage.sql.exec('INSERT OR REPLACE INTO worker_nicknames VALUES (?,?)', id, nickname);
      this.glass.worker(id, b);
      this.event('worker-signed-on'); return ok({ id, repo: nickname, repoRemote: repo });
    }
    if (c.path === 'workers/renew' && c.method === 'POST') {
      requireThat(actor.kind === 'boat', 403, 'boat scope required'); const w = this.worker(b.worker, actor.id);
      requireThat(b.boat === undefined, 400, 'boat credentials cannot select another boat');
      this.ctx.storage.sql.exec(w.target ? 'UPDATE configured_workers SET seen=? WHERE id=?' : 'UPDATE workers SET seen=? WHERE id=?', now, w.id);
      this.ctx.storage.sql.exec("UPDATE dispatches SET lease=? WHERE worker=? AND boat=? AND state='active'", now + LEASE_MS, w.id, actor.id);
      return ok();
    }
    if (c.path === 'dispatches' && c.method === 'POST') {
      this.helm(c, actor, now); const d = dispatchInput(b);
      if (d.boat) requireThat(this.targetBoat(d), 404, 'target boat not found');
      requireThat(!this.ctx.storage.sql.exec('SELECT id FROM dispatches WHERE id=?', d.id).toArray().length, 409, 'dispatch already exists');
      if (d.followUp) this.dispatch(d.followUp);
      // A dispatch that answers a person's work request fulfills it in the same transaction.
      if (d.request) this.glass.fulfillWork(d.request, d.id, now, d.grounds);
      if (d.target?.parentDispatch) {
        const parent = this.dispatch(d.target.parentDispatch), origin = JSON.parse(parent.data) as DispatchInput;
        requireThat(['queued', 'active'].includes(parent.state), 409, 'assistance parent has ended');
        requireThat(!origin.grounds || origin.grounds === d.target.grounds, 400, 'assistance parent belongs to another grounds');
      }
      this.ctx.storage.sql.exec("INSERT INTO dispatches(id,data,state) VALUES (?,?,'queued')", d.id, JSON.stringify(d)); this.event('queued', d.id); return ok(d);
    }
    if (c.path === 'dispatches' && c.method === 'GET') {
      this.requirePermission(actor, 'read');
      return ok(this.ctx.storage.sql.exec<DispatchRow>('SELECT * FROM dispatches ORDER BY rowid DESC LIMIT 100').toArray().map((d) => this.view(d)));
    }
    if (c.path === 'events' && c.method === 'GET') {
      this.requirePermission(actor, 'read');
      const generation = this.get('generation')!; const [g, n] = (c.after ?? `${generation}.0`).split('.');
      requireThat(g === generation && /^\d+$/.test(n) && Number.isSafeInteger(Number(n)), 400, 'invalid account event cursor');
      const page = this.eventsAfter(Number(n), 100);
      return ok({ events: page.events, cursor: page.cursor });
    }
    const parts = c.path.split('/');
    if (parts[0] === 'documents' && parts[2] === 'files' && !parts[3] && c.method === 'POST') {
      const scope = this.glass.uploadScope(c, actor, now); return this.reserveFile(c, b, scope);
    }
    if (parts[0] === 'threads' && parts[2] === 'files' && !parts[3] && c.method === 'POST') return this.reserveFile(c, b, this.threads.uploadScope(c, actor, now));
    const conversation = this.threads.execute(c, actor, now); if (conversation) return conversation;
    const cards = this.cards.execute(c, actor, now); if (cards) return cards;
    const glass = this.glass.execute(c, actor, now); if (glass) return glass;
    if (parts[0] === 'dispatches' && parts[1]) {
      const d = this.dispatch(identifier(parts[1])); const action = parts[2];
      requireThat(actor.kind !== 'dispatch' || actor.id === d.id, 403, 'dispatch scope required');
      if (!action && c.method === 'GET') return ok(this.view(d));
      if (action === 'cancel' && c.method === 'POST') {
        // The owner can stop work even with no helm online; this never changes its seat.
        if (actor.kind !== 'person') this.helm(c, actor, now);
        this.ctx.storage.sql.exec("UPDATE dispatches SET state='cancelled',hash=NULL,epoch=epoch+1 WHERE id=?", d.id);
        this.event('cancelled', d.id, `cancelled by ${actor.kind}:${actor.id}`); this.stopAssistanceChildren(d.id); return ok();
      }
      if (action === 'detail' && c.method === 'GET') {
        this.requirePermission(actor, 'read');
        return ok({ ...this.view(d), reports: this.ctx.storage.sql.exec<{ data: string }>('SELECT data FROM reports WHERE dispatch=? ORDER BY seq DESC LIMIT 100', d.id).toArray().reverse().map((r) => JSON.parse(r.data)),
          messages: this.ctx.storage.sql.exec('SELECT id,text,received FROM messages WHERE dispatch=? ORDER BY id DESC LIMIT 100', d.id).toArray().reverse(),
          files: this.ctx.storage.sql.exec('SELECT id,name,size FROM files WHERE dispatch=? AND ready=1 LIMIT 100', d.id).toArray() });
      }
      if (action === 'heartbeat' && c.method === 'POST') {
        requireThat(actor.kind === 'dispatch', 403, 'dispatch scope required');
        requireThat(d.state === 'active', 409, 'dispatch no longer active');
        requireThat(this.boatCanWork(d.boat), 403, 'boat revoked or work permission removed; lease cannot be extended');
        this.ctx.storage.sql.exec('UPDATE dispatches SET lease=? WHERE id=?', now + LEASE_MS, d.id); return ok({ leaseUntil: new Date(now + LEASE_MS).toISOString() });
      }
      if (action === 'report' && c.method === 'POST') {
        requireThat(actor.kind === 'dispatch', 403, 'dispatch scope required'); const report = reportInput(b);
        requireThat(d.state === 'active', 409, 'dispatch no longer active');
        const target = (JSON.parse(d.data) as DispatchInput).target;
        if (target) requireThat(!report.evidence?.prUrls?.length && !report.evidence?.commits?.length, 400, 'configured results accept files, not PR or commit evidence');
        if (report.verb === 'done') requireThat(!this.ctx.storage.sql.exec('SELECT id FROM messages WHERE dispatch=? AND received=0', d.id).toArray().length, 409, 'unreceived messages; read and receipt before done');
        for (const file of report.evidence?.files ?? []) requireThat(this.ctx.storage.sql.exec('SELECT id FROM files WHERE id=? AND dispatch=? AND ready=1', file, d.id).toArray().length, 400, 'evidence file not uploaded to this dispatch');
        if (report.verb === 'paused' && !report.until) report.until = new Date(now + 86400_000).toISOString();
        this.ctx.storage.sql.exec('INSERT INTO reports(dispatch,data) VALUES (?,?)', d.id, JSON.stringify({ ...report, at: new Date(now).toISOString() }));
        this.ctx.storage.sql.exec('UPDATE dispatches SET state=?,lease=? WHERE id=?', ['done', 'failed'].includes(report.verb) ? 'done' : 'active', this.boatCanWork(d.boat) ? now + LEASE_MS : d.lease, d.id);
        this.event(report.verb, d.id);
        if (['done', 'failed'].includes(report.verb)) { this.relayAssistanceResult(d, report); this.stopAssistanceChildren(d.id); }
        if (report.verb === 'done') {
          const claim = this.ctx.storage.sql.exec<{ claim_helm: number }>('SELECT claim_helm FROM catch_context WHERE dispatch=?', d.id).toArray()[0];
          // A claim made before this observation existed remains unknown unless a helm is live now.
          const withHelm = this.helmLive(now) || claim?.claim_helm === 1 ? true : claim ? false : null;
          return ok({ catch: { withHelm, at: new Date(now).toISOString() } });
        }
        return ok();
      }
      if (action === 'recovery' && c.method === 'POST') {
        requireThat(actor.kind === 'dispatch', 403, 'dispatch scope required');
        const report = reportInput(b); const id = crypto.randomUUID();
        this.ctx.storage.sql.exec('INSERT INTO recoveries VALUES (?,?,?,?)', id, d.id, actor.epoch, JSON.stringify(report));
        this.event('recovery-submitted', d.id); return ok({ id, finalised: false });
      }
      if (action === 'recoveries' && c.method === 'GET') {
        this.requirePermission(actor, 'read');
        return ok(this.ctx.storage.sql.exec('SELECT id,epoch,data FROM recoveries WHERE dispatch=? LIMIT 100', d.id).toArray());
      }
      if (action === 'messages' && !parts[3] && c.method === 'POST') {
        this.helm(c, actor, now);
        const row = this.ctx.storage.sql.exec<{ id: number }>('INSERT INTO messages(dispatch,text) VALUES (?,?) RETURNING id', d.id, text(b.text, 16000)).one();
        this.event('message', d.id); return ok({ id: String(row.id) });
      }
      if (action === 'messages' && c.method === 'GET') {
        return ok(this.ctx.storage.sql.exec<{ id: number; text: string; received: number }>('SELECT id,text,received FROM messages WHERE dispatch=? AND received=0 ORDER BY id LIMIT 100', d.id).toArray().map((m) => ({ ...m, id: String(m.id), received: !!m.received })));
      }
      if (action === 'messages' && parts[3] && parts[4] === 'receipt' && c.method === 'POST') {
        requireThat(actor.kind === 'dispatch', 403, 'dispatch scope required');
        requireThat(/^\d+$/.test(parts[3]), 400, 'invalid message id');
        requireThat(this.ctx.storage.sql.exec('SELECT id FROM messages WHERE id=? AND dispatch=?', parts[3], d.id).toArray().length, 404, 'message not found');
        this.ctx.storage.sql.exec('UPDATE messages SET received=1 WHERE id=? AND dispatch=?', parts[3], d.id); this.event('message-received', d.id); return ok();
      }
      if (action === 'files' && c.method === 'GET' && parts[3]) {
        const f = this.ctx.storage.sql.exec<FileRow>(`SELECT f.* FROM files f LEFT JOIN dispatches child ON child.id=f.dispatch WHERE f.id=? AND f.ready=1
          AND (f.dispatch=? OR (child.state='done' AND json_extract(child.data,'$.target.parentDispatch')=?))`, identifier(parts[3]), d.id, d.id).toArray()[0];
        requireThat(f, 404, 'file not found'); return ok(f);
      }
      if (action === 'files' && c.method === 'POST') {
        // Used only by upload(), which bounds and hashes the actual bytes.
        requireThat(actor.kind === 'dispatch' && d.state === 'active' && c.prepared?.id, 403, 'active dispatch token required');
        return this.reserveFile(c, b, d.id);
      }
    }
    throw new ApiError(404, 'route not found');
  }
  private reserveFile(c: Command, b: Record<string, unknown>, scope: string): StoredResult {
    requireThat(c.prepared?.id, 403, 'prepared upload required');
    const name = text(b.name, 128); requireThat(!/[\x00-\x1f/\\]/.test(name), 400, 'invalid file name');
    requireThat(typeof b.size === 'number' && Number.isInteger(b.size) && b.size >= 0 && b.size <= Number(this.env.MAX_FILE_BYTES), 413, 'file too large');
    const sum = this.ctx.storage.sql.exec<{ n: number }>('SELECT coalesce(sum(size),0) AS n FROM files').one().n;
    requireThat(sum + b.size + this.ctx.storage.sql.databaseSize <= Number(this.env.MAX_ACCOUNT_BYTES), 507, 'account storage limit');
    this.ctx.storage.sql.exec('INSERT INTO files(id,dispatch,name,size,hash) VALUES (?,?,?,?,?)', c.prepared.id, scope, name, b.size, c.prepared.hash);
    return { status: 200, value: { id: c.prepared.id } };
  }
  /** Child results can reach only their stored parent, once, inside the report transaction. */
  private relayAssistanceResult(child: DispatchRow, report: ReportInput): void {
    const target = (JSON.parse(child.data) as DispatchInput).target;
    if (!target?.parentDispatch || this.ctx.storage.sql.exec('SELECT child FROM assistance_results WHERE child=?', child.id).toArray().length) return;
    const parent = this.dispatch(target.parentDispatch);
    this.ctx.storage.sql.exec('INSERT INTO assistance_results VALUES (?,?)', child.id, parent.id);
    if (!['queued', 'active'].includes(parent.state)) { this.event('assistance-retained', child.id, `Parent ${parent.id} has ended; its result is retained`); return; }
    const files = report.evidence?.files ?? [];
    const note = `Assistance ${child.id} ${report.verb}: ${(report.note ?? '').slice(0, 8000)}${files.length ? `\nResult files: ${files.join(', ')}` : ''}\nContinue the original dispatch; it keeps repo and PR ownership.`;
    this.ctx.storage.sql.exec('INSERT INTO messages(dispatch,text) VALUES (?,?)', parent.id, note);
    this.event('message', parent.id);
  }

  /** End queued assistance and ask active children to stop without reopening the original catch. */
  private stopAssistanceChildren(parent: string): void {
    for (const child of this.ctx.storage.sql.exec<DispatchRow>(`SELECT * FROM dispatches WHERE state IN ('queued','active') AND json_extract(data,'$.target.parentDispatch')=?`, parent).toArray()) {
      if (child.state === 'queued') { this.ctx.storage.sql.exec("UPDATE dispatches SET state='cancelled' WHERE id=?", child.id); this.event('cancelled', child.id); }
      else if (!this.ctx.storage.sql.exec('SELECT child FROM assistance_stops WHERE child=?', child.id).toArray().length) {
        this.ctx.storage.sql.exec('INSERT INTO assistance_stops VALUES (?)', child.id);
        this.ctx.storage.sql.exec('INSERT INTO messages(dispatch,text) VALUES (?,?)', child.id, `Parent ${parent} has ended. Stop this assistance step and report failed with any findings already collected.`);
        this.event('message', child.id);
      }
    }
  }

  private worker(value: unknown, boat: string): WorkerRow {
    const id = identifier(value);
    const configured = this.ctx.storage.sql.exec<{ id: string; boat: string; target: string; seen: number }>('SELECT * FROM configured_workers WHERE id=?', id).toArray()[0];
    const w = configured ? { ...configured, target: configuredTarget(JSON.parse(configured.target)) } : this.ctx.storage.sql.exec<{ id: string; boat: string; repo: string; seen: number }>('SELECT * FROM workers WHERE id=?', id).toArray()[0];
    requireThat(w && w.boat === boat, 403, 'sign on this worker first'); return w;
  }

  /** Hashes only at rest. Issuance is shown once; retries return metadata. */
  async issue(c: Command): Promise<StoredResult> {
    const b = object(c.body); const name = boatName(b.name); const id = crypto.randomUUID();
    const secret = `${crypto.randomUUID()}${crypto.randomUUID()}`; const hash = await digest(secret);
    const base = await this.command({ ...c, path: '_issue', body: { ...b, name }, prepared: { id, hash } });
    if (base.status !== 201) return base;
    const { issuance, ...value } = object(base.value);
    const token = `b.${c.account}.${value.id}.${secret}`;
    return { ...base, value: { ...value, ...(issuance === id ? { token } : {}) } };
  }
  async claim(c: Command): Promise<StoredResult> {
    const key = c.key ?? '';
    // Token can be re-derived after a lost response without storing its secret.
    const secret = await capability(this.env.TOKEN_SECRET, `${c.account}:${key}:${c.token}`);
    const result = await this.command({ ...c, path: '_claim', prepared: { hash: await digest(secret) } });
    if (!result.value) return result;
    const r = object(result.value); const token = `d.${c.account}.${r.id}.${r.epoch}.${secret}`;
    // The persisted hash verifies the unguessable secret; account/id/epoch
    // are checked against this account's dispatch and claim history.
    return { ...result, value: { dispatch: r.dispatch, epoch: r.epoch, token, leaseUntil: r.leaseUntil } };
  }
  /** Delete what a mirror operation left in R2, after its transaction, in the R2 serial queue. */
  private dropMirrorFiles(cleanup: MirrorCleanup) {
    if (cleanup.keys.length) this.ctx.waitUntil(this.serialFile(() => this.env.FILES.delete(cleanup.keys)).catch(() => {}));
  }
  /**
   * Send a message to the sockets of mirror boats that still hold a
   * credential with `needs`: all of them, one, or all but one.
   */
  private async pushToBoats(boats: 'all' | { only: string } | { except: string }, needs: Permission, message: ServerSocketMessage | ((boat: string) => ServerSocketMessage)) {
    const only = typeof boats === 'object' && 'only' in boats ? boats.only : undefined;
    const except = typeof boats === 'object' && 'except' in boats ? boats.except : undefined;
    const sockets = only ? this.ctx.getWebSockets(`boat:${only}`) : this.ctx.getWebSockets('boat');
    for (const socket of sockets) {
      try {
        const a = socket.deserializeAttachment() as SocketAttachment | null;
        if (a?.protocol !== WHARF_SOCKET_PROTOCOL || a.actor.kind !== 'boat') continue;
        if (except && a.actor.id === except) continue;
        if (!this.boatHolds(a, needs)) continue;
        send(socket, typeof message === 'function' ? message(a.actor.id) : message);
      } catch { /* disconnected */ }
    }
  }
  /** Whether a boat socket's credential still holds and carries `needs`. */
  private boatHolds(a: SocketAttachment, needs: Permission): boolean {
    if (this.get('deleted') || a.actor.kind !== 'boat') return false;
    const row = this.ctx.storage.sql.exec<BoatRow>('SELECT * FROM boats WHERE id=?', a.actor.id).toArray()[0];
    const grants = this.ctx.storage.sql.exec<{ permissions: string }>('SELECT permissions FROM boat_permissions WHERE boat=?', a.actor.id).toArray()[0];
    return !!row && !row.revoked && sameHash(row.hash, a.hash) && permits(grants ? JSON.parse(grants.permissions) : ['work'], needs);
  }
  /** Whether a glass tab is open now; `closing` is a socket on its way out, not counted. */
  private glassWatching(closing?: WebSocket): boolean {
    return this.ctx.getWebSockets('glass').some((s) => s !== closing);
  }
  /** Tell every mirror boat whether a glass tab is open now. */
  private async pushWatch(closing?: WebSocket) {
    await this.pushToBoats('all', 'mirror', { t: 'watch', on: this.glassWatching(closing) });
  }
  /** Push one stored call to the boat it addresses. */
  private async pushCall(id: string) {
    const call = this.mirrorState.stored(id);
    if (call) await this.pushToBoats({ only: call.boat }, 'mirror', { t: 'call', call });
  }
  /** Push every boat granted attention the other boats' lists, except to the boat whose list changed. */
  private async pushAttention(except: string) {
    await this.pushToBoats({ except }, 'attention', (boat) => ({ t: 'attention', boats: this.mirrorState.attentionLists(boat) }));
  }
  /**
   * A boat's socket resumed: it gets whether a glass is watching, the calls
   * waiting for it, and (with the grant) the other boats' lists, so nothing
   * pushed while it was away is lost.
   */
  private async catchUpBoat(socket: WebSocket, a: SocketAttachment) {
    if (this.boatHolds(a, 'mirror')) {
      // A Mac whose helm holds the seat gets the Slack requests that waited while its socket was away.
      if (this.seat(Date.now())?.actor === `boat:${a.actor.id}` && this.ctx.storage.transactionSync(() => this.relayWaiting(Date.now())).length) await this.afterChange();
      send(socket, { t: 'watch', on: this.glassWatching() });
      for (const call of this.mirrorState.queuedCalls(a.actor.id)) send(socket, { t: 'call', call });
    }
    if (this.boatHolds(a, 'attention')) send(socket, { t: 'attention', boats: this.mirrorState.attentionLists(a.actor.id) });
  }
  /**
   * A boat's binary frame: its snapshot, or its answer to a call. Each runs
   * the same path as its HTTP route, under the socket's credential.
   */
  private async boatFrame(socket: WebSocket, a: SocketAttachment, data: ArrayBuffer) {
    const frame = decodeFrame(data);
    if (!frame) return void send(socket, { t: 'error', reason: 'not a frame' });
    if (a.actor.kind !== 'boat') return void send(socket, { t: 'error', reason: 'only a boat sends frames' });
    const base = { ...a.base, body: {} };
    if (frame.header.t === 'snapshot') {
      const c: Command = { ...base, method: 'PUT', path: 'mirror/snapshot' };
      const result = JSON.parse(await this.mirrorAs(c, frame.payload, {}, a.hash, true)) as StoredResult;
      if (result.status !== 200) send(socket, { t: 'error', reason: `snapshot: ${(result.value as { error?: string }).error ?? result.status}` });
      return;
    }
    const id = frame.header.id;
    const take = JSON.parse(await this.mirrorAs({ ...base, method: 'POST', path: `mirror/calls/${id}/take` }, undefined, {}, a.hash)) as StoredResult;
    // Taken already (by this boat's earlier frame) is fine; expired or another boat's is not.
    if (take.status !== 200 && take.status !== 409) return void send(socket, { t: 'error', reason: `answer ${id}: ${(take.value as { error?: string }).error ?? take.status}` });
    const answered = JSON.parse(await this.mirrorAs({ ...base, method: 'POST', path: `mirror/calls/${id}/answer` }, frame.payload, { status: frame.header.status, contentType: frame.header.contentType }, a.hash)) as StoredResult;
    if (answered.status !== 200) send(socket, { t: 'error', reason: `answer ${id}: ${(answered.value as { error?: string }).error ?? answered.status}` });
  }
  /** A mirror boat's local grounds, sent on its socket: their Slack requests go to it. */
  private boatGrounds(socket: WebSocket, a: SocketAttachment, grounds: string[]) {
    if (a.actor.kind !== 'boat' || !this.boatHolds(a, 'mirror')) return void send(socket, { t: 'error', reason: 'only a mirror boat sends its grounds' });
    this.ctx.storage.transactionSync(() => {
      const now = Date.now();
      this.mirrorBudget(now);
      this.mirrorState.putGrounds(a.actor, grounds, now);
    });
  }
  /**
   * A boat answered a Slack request the wharf relayed to it: its local helm
   * has it (`delivered`), or keeps it until a helm signs on (`queued`). An
   * answer that refused it ends the request, and the person is told.
   */
  private helmRequestAnswered(call: WharfMirrorCall, status: number, body: Uint8Array, now: number) {
    if (!('write' in call) || call.write.kind !== 'helm-request') return;
    const request = (call.write.payload as MirrorHelmRequestPayload).request;
    let answer: { ok?: unknown; state?: unknown; reason?: unknown; thread?: unknown } = {};
    try { answer = JSON.parse(new TextDecoder().decode(body)); } catch { /* not JSON: refused below */ }
    const state = status < 300 && answer.ok === true && (answer.state === 'queued' || answer.state === 'delivered') ? answer.state : 'refused';
    try {
      this.glass.mirrorRequest(request, call.boat, { state, ...(state === 'refused' && typeof answer.reason === 'string' ? { reason: answer.reason.slice(0, 500) } : {}),
        ...(state !== 'refused' && typeof answer.thread === 'string' && THREAD_ID.test(answer.thread) ? { thread: answer.thread } : {}) }, now);
    } catch (e) {
      // A request that ended meanwhile keeps how it ended.
      if (!(e instanceof ApiError && e.status === 409)) throw e;
    }
    this.cards.project(now);
  }
  /** A boat's walking list, sent on its socket: kept when it changed, and the boats granted attention get the lists. */
  private async boatAttention(socket: WebSocket, a: SocketAttachment, attention: unknown[]) {
    if (a.actor.kind !== 'boat' || !this.boatHolds(a, 'mirror')) return void send(socket, { t: 'error', reason: 'only a mirror boat sends its list' });
    let json: string;
    try { json = attentionJson({ attention }); } catch (e) { return void send(socket, { t: 'error', reason: e instanceof ApiError ? e.message : 'invalid list' }); }
    const etag = await digest(json);
    const put = this.ctx.storage.transactionSync(() => {
      const now = Date.now();
      this.mirrorBudget(now);
      return this.mirrorState.putAttention(a.actor, json, etag, now);
    });
    if (put.changed) await this.pushAttention(a.actor.id);
  }
  /**
   * The mirror's own rate budget, apart from the account's: a hosted glass
   * polling a mirror boat must never starve the fleet's coordination.
   */
  private mirrorBudget(now: number) { this.spend('mirror', 4 * Number(this.env.REQUESTS_PER_MINUTE), now, 'mirror rate limit'); }
  /**
   * Every mirror route. Mirror operations keep no idempotency records: a
   * put replaces the boat's latest snapshot, and a take or an answer
   * succeeds once. `bytes` is a put's gzip, an answer's body or an uploaded
   * file; `meta` is what the request's headers said about it.
   */
  async mirror(command: string, bytes?: Uint8Array, meta: { status?: number; contentType?: string; name?: string; boat?: string } = {}): Promise<string> {
    // A call made or answered moves when the next one expires.
    return this.serialFile(() => this.mirrorRoute(JSON.parse(command), bytes, meta)).finally(() => this.afterChange());
  }
  /**
   * A mirror route for a socket: under its credential's stored hash, never
   * the secret. A boat's socket snapshot (`throttled`) is stored at most
   * every SNAPSHOT_STORE_MS, and still pushed to the glass every time.
   */
  private async mirrorAs(c: Command, bytes: Uint8Array | undefined, meta: { status?: number; contentType?: string }, credentialHash: string, throttled = false): Promise<string> {
    return this.serialFile(() => this.mirrorRoute(c, bytes, meta, credentialHash, throttled)).finally(() => this.afterChange());
  }
  private async mirrorRoute(c: Command, bytes: Uint8Array | undefined, meta: { status?: number; contentType?: string; name?: string; boat?: string }, credentialHash?: string, throttled = false): Promise<string> {
    {
      try {
        // A catch's own credential reaches its dispatch only, never a boat's mirror.
        requireThat(!c.token.startsWith('d.'), 403, 'mirror routes take a mirror boat credential or a signed-in person');
        // Calls are pushed and lists are sent on the socket: the routes boats polled are gone.
        if ((c.path === 'mirror/calls' && c.method === 'GET') || (c.path === 'mirror/attention' && (c.method === 'GET' || c.method === 'PUT'))) {
          return JSON.stringify({ status: 410, value: { error: `this wharf pushes mirror calls and lists on the socket (${WHARF_SOCKET_PROTOCOL}); update lobstah to ${MINIMUM_SOCKET_CLIENT} or later`, minimumClient: MINIMUM_SOCKET_CLIENT } });
        }
        const hash = credentialHash ?? await digest(c.token.startsWith('b.') ? c.token.split('.').at(-1)! : c.token);
        // A put, an answer or a file runs more than one transaction; the request counts once.
        let counted = false;
        const run = <T>(fn: (actor: Actor, now: number) => T): T => {
          let cleanup: MirrorCleanup = { keys: [] };
          const result = this.ctx.storage.transactionSync(() => {
            const now = Date.now();
            requireThat(!this.get('deleted'), 410, 'account deleted');
            const actor = this.authenticate(c, hash, now);
            if (!counted) { this.mirrorBudget(now); counted = true; }
            this.authorize(c, actor);
            cleanup = this.mirrorState.expire(c.account, now);
            return fn(actor, now);
          });
          this.dropMirrorFiles(cleanup);
          return result;
        };
        if (c.path === 'mirror/snapshot' && c.method === 'PUT') {
          run((actor) => this.mirrorState.authorizeSnapshot(actor));
          const json = await gunzipText(bytes ?? new Uint8Array(), MIRROR_SNAPSHOT_MAX_JSON_BYTES);
          let snapshot: unknown;
          try { snapshot = JSON.parse(json); } catch { throw new ApiError(400, 'the snapshot is not JSON'); }
          requireThat(snapshot && typeof snapshot === 'object' && !Array.isArray(snapshot), 400, 'the snapshot is not a glass snapshot');
          // The page token opens the boat's own glass for writes; it never leaves the boat.
          requireThat(!('focusToken' in (snapshot as object)), 400, 'a mirrored snapshot never carries the page token');
          const etag = await digest(json);
          const actor = run((a) => a);
          const storedAt = this.snapshotStoredAt.get(actor.id) ?? 0;
          // A socket's snapshot is stored at most once a minute: the glass gets every one in its push.
          const store = !throttled || Date.now() - storedAt >= SNAPSHOT_STORE_MS;
          let recorded: StoredResult = { status: 200, value: { etag, bytes: bytes!.byteLength, at: new Date().toISOString() } };
          if (store) {
            await this.env.FILES.put(mirrorSnapshotKey(c.account, actor.id), bytes!, { customMetadata: { etag } });
            recorded = run((a, now) => this.mirrorState.recordSnapshot(a, etag, bytes!.byteLength, now));
            this.snapshotStoredAt.set(actor.id, Date.now());
          }
          // Every open glass tab gets the bytes the boat put: it shows them with no request.
          if (recorded.status === 200) {
            const boat = this.ctx.storage.sql.exec<BoatRow>('SELECT * FROM boats WHERE id=?', actor.id).one();
            this.ctx.waitUntil(this.pushFrame({ t: 'snapshot', boat: actor.id, name: boat.name, at: new Date().toISOString(), etag }, bytes!));
          }
          return JSON.stringify(recorded);
        }
        const answer = /^mirror\/calls\/([A-Za-z0-9_-]+)\/answer$/.exec(c.path);
        if (answer && c.method === 'POST') {
          const id = answer[1]!;
          run((actor, now) => this.mirrorState.authorizeAnswer(actor, id, now));
          const status = Number(meta.status);
          requireThat(Number.isInteger(status) && status >= 200 && status <= 599, 400, 'invalid answer status');
          const contentType = text(meta.contentType ?? 'application/octet-stream', 200);
          await this.env.FILES.put(mirrorAnswerKey(c.account, id), bytes ?? new Uint8Array(), { httpMetadata: { contentType } });
          const recorded = run((actor, now) => {
            const done = this.mirrorState.recordAnswer(actor, id, { status, contentType, bytes: bytes?.byteLength ?? 0 }, now);
            this.helmRequestAnswered(done.value as WharfMirrorCall, status, bytes ?? new Uint8Array(), now);
            return done;
          });
          if (recorded.status === 200) {
            // The tab that asked gets the answer in its frame; one too large to push is read over HTTP.
            const body = bytes ?? new Uint8Array();
            const large = body.byteLength > ANSWER_INLINE_MAX_BYTES;
            this.ctx.waitUntil(this.pushFrame({ t: 'answer', id, status, contentType, ...(large ? { large: true as const } : {}) }, large ? undefined : body));
            for (const release of this.answerWaiters.get(id) ?? []) release();
          }
          return JSON.stringify(recorded);
        }
        if (c.path === 'mirror/files' && c.method === 'POST') {
          const boat = identifier(meta.boat), name = text(meta.name ?? 'attachment', 200);
          requireThat(!/[\x00-\x1f/\\]/.test(name) && name !== '.' && name !== '..', 400, 'invalid file name');
          run((actor) => this.mirrorState.authorizeFile(actor, boat));
          const id = crypto.randomUUID();
          await this.env.FILES.put(mirrorFileKey(c.account, id), bytes ?? new Uint8Array(), { httpMetadata: { contentType: 'application/octet-stream', contentDisposition: 'attachment' } });
          return JSON.stringify(run((actor, now) => this.mirrorState.recordFile(actor, boat, id, name, bytes?.byteLength ?? 0, now)));
        }
        // A boat says where a Slack request it took stands, or sends its helm's reply.
        const update = /^mirror\/requests\/([A-Za-z0-9_-]+)$/.exec(c.path);
        if (update && c.method === 'POST') {
          return JSON.stringify(run((actor, now) => {
            const r = this.glass.mirrorRequest(update[1]!, this.mirrorState.mirrorBoatOf(actor), c.body, now);
            this.cards.project(now);
            return { status: 200, value: r };
          }));
        }
        const result = run((actor, now) => this.mirrorState.execute(c, actor, now, c.account));
        // A new call goes to its boat's socket at once, with all it needs.
        if (result.hint && result.status === 200) this.ctx.waitUntil(this.pushCall(String((result.value as { id: string }).id)));
        return JSON.stringify({ status: result.status, value: result.value });
      } catch (e) {
        if (e instanceof ApiError) return JSON.stringify({ status: e.status, value: { error: e.message } });
        throw e;
      }
    }
  }
  private serialFile<T>(fn: () => Promise<T>): Promise<T> {
    const result = this.fileTail.catch(() => {}).then(fn); this.fileTail = result.catch(() => {}); return result;
  }
  async upload(command: string, bytes: Uint8Array): Promise<string> {
    return this.serialFile(async () => {
      try {
        const c: Command = JSON.parse(command);
        if (c.path.startsWith('threads/')) { const name = object(c.body).name; requireThat(typeof name === 'string' && messageFileType(name, bytes), 415, 'File content does not match an accepted type'); }
        const hash = hex(await crypto.subtle.digest('SHA-256', bytes)); const id = crypto.randomUUID();
        c.body = { ...object(c.body), size: bytes.byteLength, hash };
        c.prepared = { id, hash };
        const reserve = await this.command(c); if (reserve.status !== 200) return JSON.stringify(reserve);
        const file = identifier(object(reserve.value).id);
        const row = this.ctx.storage.sql.exec<FileRow>('SELECT * FROM files WHERE id=?', file).one();
        if (!row.ready) {
          await this.env.FILES.put(`${c.account}/${file}`, bytes, { sha256: hash, httpMetadata: { contentType: 'application/octet-stream', contentDisposition: 'attachment' } });
          // SQL tombstones cannot race deletion: deleteAccount uses this same
          // R2 serial queue, and all metadata remains durable across eviction.
          this.ctx.storage.sql.exec('UPDATE files SET ready=1 WHERE id=?', file);
          if (!row.dispatch.startsWith('thread:') && !this.glass.isReviewScope(row.dispatch)) this.event('file-uploaded', row.dispatch);
        }
        return JSON.stringify({ status: 200, value: { id: file, bytes: row.size } });
      } catch (e) {
        if (e instanceof ApiError) return JSON.stringify({ status: e.status, value: { error: e.message } });
        throw e;
      }
    });
  }
  async deleteAccount(command: string): Promise<string> {
    return this.serialFile(async () => {
      const c: Command = JSON.parse(command);
      try {
        const hash = await digest(c.token.startsWith('b.') ? c.token.split('.').at(-1)! : c.token);
        requireThat(c.key && /^[A-Za-z0-9_-]{1,128}$/.test(c.key), 400, 'Idempotency-Key required');
        const keyHash = await digest(c.key);
        const prior = this.get('deleted'); requireThat(!prior || prior === keyHash, 410, 'account deleted');
        if (prior) requireThat(sameHash(this.get('delete-authority') ?? '', hash), 403, 'deletion retry belongs to another credential');
        else this.requirePermission(this.authenticate(c, hash, Date.now()), 'admin');
        this.set('delete-authority', hash); // permits the same admin retry after its boat row is deleted
        this.set('deleted', keyHash); // reject every other request before R2 I/O
        for (const socket of this.ctx.getWebSockets()) socket.close(1008, 'account deleted');
        await this.ctx.storage.deleteAlarm();
        for (;;) {
          const files = await this.env.FILES.list({ prefix: `${c.account}/`, limit: 1000 });
          if (!files.objects.length) break;
          await this.env.FILES.delete(files.objects.map((f) => f.key));
        }
        this.ctx.storage.transactionSync(() => {
          for (const table of ['boats', 'boat_permissions', 'workers', 'configured_workers', 'worker_nicknames', 'unservable', 'dispatches', 'reports', 'events', 'event_details', 'idem', 'recoveries', 'claims', 'catch_context', 'messages', 'assistance_results', 'assistance_stops', 'files', ...glassTables, ...mirrorTables]) this.ctx.storage.sql.exec(`DELETE FROM ${table}`);
          this.ctx.storage.sql.exec("DELETE FROM meta WHERE key NOT IN ('deleted','delete-authority')");
        });
        // Keep only a tombstone; the Worker also removes this person's D1 identity.
        return JSON.stringify({ status: 200, value: { deleted: true } });
      } catch (e) {
        if (e instanceof ApiError) return JSON.stringify({ status: e.status, value: { error: e.message } });
        throw e;
      }
    });
  }
}

/** Send one protocol message on a socket. */
function send(socket: WebSocket, message: ServerSocketMessage) { socket.send(JSON.stringify(message)); }

/** Whether a command came from a glass tab's cookie, not a person's CLI bearer. */
function isGlass(c: Command): boolean { return c.token.startsWith('browser:'); }

/**
 * A socket's tags: what it is (a boat, a glass tab, a person's CLI) and
 * which one, so later pushes can address one kind or one client.
 */
function socketTags(actor: Actor, c: Command): string[] {
  if (actor.kind === 'boat') return ['boat', `boat:${actor.id}`];
  return [isGlass(c) ? 'glass' : 'person', ...(c.personSessionId ? [`session:${c.personSessionId}`] : [])];
}

/**
 * A credential's name without its secret: a boat's or a dispatch's token
 * keeps its kind, account and id, which is all authentication reads beside
 * the hash; any other token (a person's session) is not kept at all.
 */
function credentialName(token: string): string {
  const pieces = token.split('.');
  if (pieces[0] === 'b') return `b.${pieces[1]}.${pieces[2]}.-`;
  if (token.startsWith('browser:')) return token;
  return 'person';
}

/** Unpack a gzip body as text, refusing more than `max` bytes of it. */
async function gunzipText(bytes: Uint8Array, max: number): Promise<string> {
  const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip')).getReader();
  const chunks: Uint8Array[] = []; let n = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read(); if (done) break;
      n += value.byteLength; requireThat(n <= max, 413, 'snapshot too large once unpacked'); chunks.push(value);
    }
  } catch (e) {
    if (e instanceof ApiError) throw e;
    throw new ApiError(400, 'the snapshot is not gzip');
  } finally { await reader.cancel().catch(() => {}); }
  const out = new Uint8Array(n); let offset = 0;
  for (const c of chunks) { out.set(c, offset); offset += c.length; }
  return new TextDecoder().decode(out);
}
