import { MIRROR_ATTENTION_MAX_BYTES, MIRROR_ATTENTION_MAX_ITEMS, MIRROR_CALL_MS, MIRROR_WHARF_KINDS, mirrorReadAllowed, mirrorWriteAllowed, PHONE_PAIRING_REQUEST_MS, PHONE_PAIRING_RATE_MS, PHONE_PAIRING_RATE_LIMIT } from '../../../packages/core/src/backend-model.js';
import type { MirrorWriteKind, WharfAttentionList, WharfMirrorCall, WharfMirrorCallInput, WharfMirrorSnapshot } from '../../../packages/core/src/backend-model.js';
import { identifier, object, requireThat, text } from './protocol.js';
import { MIRRORED_CARD_MS } from './cards.js';
import type { Actor, Command } from './account.js';

export const mirrorSchema = `
  CREATE TABLE IF NOT EXISTS mirror_snapshots (boat TEXT PRIMARY KEY, etag TEXT NOT NULL, bytes INTEGER NOT NULL, at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS mirror_calls (id TEXT PRIMARY KEY, boat TEXT NOT NULL, data TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS phone_pairing_requests (id TEXT PRIMARY KEY, at INTEGER NOT NULL);
  CREATE INDEX IF NOT EXISTS mirror_call_boat ON mirror_calls(boat);
  CREATE TABLE IF NOT EXISTS mirror_files (id TEXT PRIMARY KEY, boat TEXT NOT NULL, name TEXT NOT NULL, size INTEGER NOT NULL, expires INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS mirror_attention (boat TEXT PRIMARY KEY, etag TEXT NOT NULL, at TEXT NOT NULL, data TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS mirror_grounds (boat TEXT NOT NULL, grounds TEXT NOT NULL, at TEXT NOT NULL, PRIMARY KEY(boat,grounds));
`;
export const mirrorTables = ['mirror_snapshots', 'mirror_calls', 'mirror_files', 'mirror_attention', 'mirror_grounds', 'phone_pairing_requests'];

export function attentionJson(body: unknown): string {
  const b = object(body);
  requireThat(Object.keys(b).every((k) => k === 'attention'), 400, 'unexpected field');
  const list = b.attention;
  requireThat(Array.isArray(list) && list.length <= MIRROR_ATTENTION_MAX_ITEMS && list.every((i) => i !== null && typeof i === 'object' && !Array.isArray(i)),
    400, `attention must be a list of at most ${MIRROR_ATTENTION_MAX_ITEMS} items`);
  const json = JSON.stringify(list);
  requireThat(json.length <= MIRROR_ATTENTION_MAX_BYTES, 413, 'attention list too large');
  return json;
}
export const MIRROR_WATCH_MS = 30_000;
const MIRROR_CALL_LIMIT = 32;
const callStillLive = (call: WharfMirrorCall): boolean => call.state !== 'answered' && call.state !== 'expired';

export const mirrorSnapshotKey = (account: string, boat: string): string => `${account}/mirror/snapshots/${boat}`;
export const mirrorAnswerKey = (account: string, call: string): string => `${account}/mirror/answers/${call}`;
export const mirrorFileKey = (account: string, file: string): string => `${account}/mirror/files/${file}`;

export type MirrorListing = WharfMirrorSnapshot & { key: string; lapsed?: true };
export type MirrorAnswerInput = { status: number; contentType: string; bytes: number };
export type MirrorCleanup = { keys: string[] };
type Result = { status: number; value: unknown };
type Hooks = { read: (actor: Actor) => void; mirror: (actor: Actor) => void };

function decisionKeys(json: string): string[] {
  const items = JSON.parse(json) as unknown[];
  return items.flatMap((item) => {
    const { kind, key } = (item ?? {}) as { kind?: unknown; key?: unknown };
    return kind === 'decision' && typeof key === 'string' ? [key] : [];
  });
}

export class MirrorState {
  constructor(private sql: SqlStorage, private hooks: Hooks) {}
  private call(id: string): WharfMirrorCall {
    const row = this.sql.exec<{ data: string }>('SELECT data FROM mirror_calls WHERE id=?', identifier(id)).toArray()[0];
    requireThat(row, 404, 'call not found');
    return JSON.parse(row.data) as WharfMirrorCall;
  }
  private save(call: WharfMirrorCall) {
    this.sql.exec('INSERT OR REPLACE INTO mirror_calls VALUES (?,?,?)', call.id, call.boat, JSON.stringify(call));
  }
  private person(actor: Actor) { requireThat(actor.kind === 'person', 403, 'signed-in person required'); }
  private boat(actor: Actor): string {
    this.hooks.mirror(actor);
    requireThat(actor.kind === 'boat', 403, 'mirror boat credential required');
    return actor.id;
  }
  private mirrorBoat(id: string): boolean {
    return this.sql.exec<{ id: string }>(`SELECT b.id FROM boats b JOIN boat_permissions p ON p.boat=b.id
      WHERE b.id=? AND b.revoked=0 AND EXISTS (SELECT 1 FROM json_each(p.permissions) WHERE value='mirror')`, id).toArray().length > 0;
  }
  nextExpiry(now: number): number | undefined {
    let next: number | undefined;
    for (const row of this.sql.exec<{ data: string }>('SELECT data FROM mirror_calls').toArray()) {
      const call = JSON.parse(row.data) as WharfMirrorCall;
      const ends = Date.parse(call.expiresAt);
      if (callStillLive(call) && ends > now) next = Math.min(next ?? ends, ends);
    }
    return next;
  }
  expire(account: string, now: number): MirrorCleanup {
    const keys: string[] = [];
    for (const row of this.sql.exec<{ id: string; data: string }>('SELECT id,data FROM mirror_calls').toArray()) {
      const call = JSON.parse(row.data) as WharfMirrorCall;
      const ends = Date.parse(call.expiresAt);
      const listedSoItsPageLearnsItExpiredUntil = ends + MIRROR_CALL_MS;
      if (listedSoItsPageLearnsItExpiredUntil <= now) {
        this.sql.exec('DELETE FROM mirror_calls WHERE id=?', call.id);
        if (call.answer) keys.push(mirrorAnswerKey(account, call.id));
      } else if (ends <= now && callStillLive(call)) {
        call.state = 'expired'; this.save(call);
      }
    }
    for (const row of this.sql.exec<{ id: string }>('SELECT id FROM mirror_files WHERE expires<=?', now).toArray()) {
      this.sql.exec('DELETE FROM mirror_files WHERE id=?', row.id);
      keys.push(mirrorFileKey(account, row.id));
    }
    return { keys };
  }
  attentionLists(except: string): WharfAttentionList[] {
    return this.sql.exec<{ boat: string; name: string; at: string; etag: string; data: string }>(`SELECT a.boat,b.name,a.at,a.etag,a.data FROM mirror_attention a JOIN boats b ON b.id=a.boat
      JOIN boat_permissions p ON p.boat=b.id WHERE b.revoked=0 AND a.boat<>? AND EXISTS (SELECT 1 FROM json_each(p.permissions) WHERE value='mirror') ORDER BY b.name LIMIT 100`, except).toArray()
      .map((r) => ({ boat: r.boat, name: r.name, at: r.at, etag: r.etag, attention: JSON.parse(r.data) as unknown[] }));
  }
  queuedCalls(boat: string): WharfMirrorCall[] {
    return this.sql.exec<{ data: string }>(`SELECT data FROM mirror_calls WHERE boat=? AND json_extract(data,'$.state')='queued' ORDER BY rowid LIMIT ${MIRROR_CALL_LIMIT}`, boat).toArray()
      .map((r) => JSON.parse(r.data) as WharfMirrorCall);
  }
  stored(id: string): WharfMirrorCall | undefined {
    const row = this.sql.exec<{ data: string }>('SELECT data FROM mirror_calls WHERE id=?', id).toArray()[0];
    return row ? (JSON.parse(row.data) as WharfMirrorCall) : undefined;
  }
  forget(account: string, boat: string): MirrorCleanup {
    const keys = [mirrorSnapshotKey(account, boat)];
    for (const row of this.sql.exec<{ id: string; data: string }>('SELECT id,data FROM mirror_calls WHERE boat=?', boat).toArray()) {
      if ((JSON.parse(row.data) as WharfMirrorCall).answer) keys.push(mirrorAnswerKey(account, row.id));
    }
    for (const row of this.sql.exec<{ id: string }>('SELECT id FROM mirror_files WHERE boat=?', boat).toArray()) keys.push(mirrorFileKey(account, row.id));
    this.sql.exec('DELETE FROM mirror_snapshots WHERE boat=?', boat);
    this.sql.exec('DELETE FROM mirror_calls WHERE boat=?', boat);
    this.sql.exec('DELETE FROM mirror_files WHERE boat=?', boat);
    this.sql.exec('DELETE FROM mirror_attention WHERE boat=?', boat);
    this.sql.exec('DELETE FROM mirror_grounds WHERE boat=?', boat);
    return { keys };
  }
  recordSnapshot(actor: Actor, etag: string, bytes: number, now: number): Result {
    const boat = this.boat(actor);
    requireThat(/^[a-f0-9]{64}$/.test(etag), 400, 'invalid snapshot digest');
    const at = new Date(now).toISOString();
    this.sql.exec('INSERT OR REPLACE INTO mirror_snapshots VALUES (?,?,?,?)', boat, etag, bytes, at);
    return { status: 200, value: { etag, bytes, at } };
  }
  putAttention(actor: Actor, json: string, etag: string, now: number): Result & { changed: boolean; openedDecisions: string[] } {
    const boat = this.boat(actor);
    const prior = this.sql.exec<{ etag: string; at: string; data: string }>('SELECT etag,at,data FROM mirror_attention WHERE boat=?', boat).toArray()[0];
    if (prior?.etag === etag) return { status: 200, value: { etag, at: prior.at, changed: false }, changed: false, openedDecisions: [] };
    const at = new Date(now).toISOString();
    this.sql.exec('INSERT OR REPLACE INTO mirror_attention VALUES (?,?,?,?)', boat, etag, at, json);
    const before = new Set(prior ? decisionKeys(prior.data) : []);
    return { status: 200, value: { etag, at, changed: true }, changed: true, openedDecisions: decisionKeys(json).filter((key) => !before.has(key)) };
  }
  putGrounds(actor: Actor, grounds: string[], now: number): void {
    const boat = this.boat(actor), at = new Date(now).toISOString();
    this.sql.exec('DELETE FROM mirror_grounds WHERE boat=?', boat);
    for (const name of grounds) this.sql.exec('INSERT INTO mirror_grounds VALUES (?,?,?)', boat, identifier(name), at);
  }
  queueWrite(boat: string, write: { kind: MirrorWriteKind; payload: unknown }, by: string, now: number): WharfMirrorCall {
    requireThat(this.mirrorBoat(boat), 404, 'mirror boat not found');
    const stored: WharfMirrorCall = { id: crypto.randomUUID(), boat, write, at: new Date(now).toISOString(), expiresAt: new Date(now + MIRROR_CALL_MS).toISOString(), state: 'queued', by };
    this.save(stored);
    return stored;
  }
  mirrorBoatOf(actor: Actor): string { return this.boat(actor); }
  authorizeSnapshot(actor: Actor): void { this.boat(actor); }
  authorizeAnswer(actor: Actor, id: string, now: number): void {
    const boat = this.boat(actor), call = this.call(id);
    requireThat(call.boat === boat, 403, 'addressed boat required');
    requireThat(call.state === 'taken' && Date.parse(call.expiresAt) > now, 409, 'take a live call before answering it');
  }
  recordAnswer(actor: Actor, id: string, answer: MirrorAnswerInput, now: number): Result {
    this.authorizeAnswer(actor, id, now);
    const call = this.call(id);
    call.state = 'answered'; call.answer = { ...answer, at: new Date(now).toISOString() };
    this.save(call);
    return { status: 200, value: call };
  }
  authorizeFile(actor: Actor, boat: string): void {
    this.person(actor);
    requireThat(this.mirrorBoat(identifier(boat)), 404, 'mirror boat not found');
  }
  recordFile(actor: Actor, boat: string, id: string, name: string, size: number, now: number): Result {
    this.authorizeFile(actor, boat);
    this.sql.exec('INSERT INTO mirror_files VALUES (?,?,?,?,?)', id, boat, name, size, now + MIRROR_CALL_MS);
    return { status: 200, value: { id, name, size } };
  }
  execute(c: Command, actor: Actor, now: number, account: string): Result & { hint?: string } {
    const parts = c.path.split('/');
    const ok = (value: unknown = {}) => ({ status: 200, value });
    if (c.path === 'mirror' && c.method === 'GET') {
      this.person(actor);
      const boats = this.sql.exec<{ boat: string; name: string; at: string; etag: string; bytes: number; cards: number | null }>(`SELECT s.boat,b.name,s.at,s.etag,s.bytes,cs.at AS cards FROM mirror_snapshots s JOIN boats b ON b.id=s.boat
        JOIN boat_permissions p ON p.boat=b.id LEFT JOIN card_sources cs ON cs.source='boat:'||s.boat
        WHERE b.revoked=0 AND EXISTS (SELECT 1 FROM json_each(p.permissions) WHERE value='mirror') ORDER BY b.name LIMIT 100`).toArray()
        .map((s): MirrorListing => ({ boat: s.boat, name: s.name, at: s.at, etag: s.etag, bytes: s.bytes, key: mirrorSnapshotKey(account, s.boat),
          ...(s.cards !== null && s.cards + MIRRORED_CARD_MS <= now ? { lapsed: true as const } : {}) }));
      return ok({ boats });
    }
    if (c.path === 'mirror/attention/acks' && c.method === 'POST') {
      const from = this.boat(actor);
      const b = object(c.body);
      requireThat(Object.keys(b).every((k) => ['boat', 'key', 'stateHash'].includes(k)), 400, 'unexpected field');
      const boat = identifier(b.boat), key = text(b.key, 300), stateHash = text(b.stateHash, 200);
      requireThat(boat !== from, 400, "acknowledge this boat's own items on this boat");
      requireThat(this.mirrorBoat(boat), 404, 'mirror boat not found');
      const waiting = this.sql.exec<{ n: number }>("SELECT count(*) AS n FROM mirror_calls WHERE boat=? AND json_extract(data,'$.state') IN ('queued','taken')", boat).one().n;
      requireThat(waiting < MIRROR_CALL_LIMIT, 429, 'too many calls waiting for this boat');
      const stored: WharfMirrorCall = { id: crypto.randomUUID(), boat, write: { kind: 'attention-ack', payload: { items: [{ key, stateHash }] } },
        at: new Date(now).toISOString(), expiresAt: new Date(now + MIRROR_CALL_MS).toISOString(), state: 'queued', by: from };
      this.save(stored);
      return { ...ok({ id: stored.id, boat }), hint: boat };
    }
    if (parts[0] === 'mirror' && parts[1] === 'calls') {
      if (parts.length === 2 && c.method === 'POST') {
        this.person(actor);
        const call = this.callInput(c.body);
        requireThat(this.mirrorBoat(call.boat), 404, 'mirror boat not found');
        requireThat(!this.sql.exec('SELECT id FROM mirror_calls WHERE id=?', call.id).toArray().length, 409, 'call already exists');
        const waiting = this.sql.exec<{ n: number }>("SELECT count(*) AS n FROM mirror_calls WHERE boat=? AND json_extract(data,'$.state') IN ('queued','taken')", call.boat).one().n;
        requireThat(waiting < MIRROR_CALL_LIMIT, 429, 'too many calls waiting for this boat');
        for (const file of call.files ?? []) {
          requireThat(this.sql.exec('SELECT id FROM mirror_files WHERE id=? AND boat=?', file, call.boat).toArray().length, 400, 'file was not uploaded for this boat');
        }
        const pairing = 'write' in call && call.write.kind === 'run-pair-request';
        if (pairing) {
          requireThat(!call.files?.length, 400, 'a pairing request carries no files');
          const payload = object(call.write.payload);
          requireThat(Object.keys(payload).every((key) => key === 'publicKey'), 400, 'unexpected field');
          requireThat(typeof payload.publicKey === 'string' && /^[A-Za-z0-9_-]{40,400}$/.test(payload.publicKey), 400, 'phone key required');
          this.sql.exec('DELETE FROM phone_pairing_requests WHERE at<=?', now - PHONE_PAIRING_RATE_MS);
          requireThat(!this.sql.exec('SELECT id FROM phone_pairing_requests WHERE id=?', call.id).toArray().length, 409, 'pairing request already used');
          const recent = this.sql.exec<{ n: number }>('SELECT count(*) AS n FROM phone_pairing_requests').one().n;
          requireThat(recent < PHONE_PAIRING_RATE_LIMIT, 429, 'Too many pairing requests. Try again in 15 minutes');
          this.sql.exec('INSERT INTO phone_pairing_requests VALUES (?,?)', call.id, now);
          call.write.payload = { id: call.id, publicKey: payload.publicKey, expiresAt: now + PHONE_PAIRING_REQUEST_MS };
        }
        const stored: WharfMirrorCall = { ...call, at: new Date(now).toISOString(), expiresAt: new Date(now + (pairing ? PHONE_PAIRING_REQUEST_MS : MIRROR_CALL_MS)).toISOString(), state: 'queued', by: actor.id };
        this.save(stored);
        return { ...ok(stored), hint: call.boat };
      }
      const call = this.call(parts[2]!);
      if (parts.length === 3 && c.method === 'GET') {
        this.person(actor);
        return ok(call);
      }
      if (parts.length === 4 && parts[3] === 'take' && c.method === 'POST') {
        const boat = this.boat(actor);
        requireThat(call.boat === boat, 403, 'addressed boat required');
        requireThat(call.state !== 'expired' && Date.parse(call.expiresAt) > now, 410, 'call expired');
        requireThat(call.state === 'queued', 409, 'call already taken');
        call.state = 'taken'; this.save(call);
        return ok(call);
      }
    }
    if (parts[0] === 'mirror' && parts[1] === 'files' && parts.length === 3 && c.method === 'GET') {
      const boat = this.boat(actor), id = identifier(parts[2]);
      const file = this.sql.exec<{ id: string; name: string; size: number }>('SELECT id,name,size FROM mirror_files WHERE id=? AND boat=? AND expires>?', id, boat, now).toArray()[0];
      requireThat(file, 404, 'file not found');
      return ok({ ...file, key: mirrorFileKey(account, file.id) });
    }
    return { status: 404, value: { error: 'mirror route not found' } };
  }
  private callInput(value: unknown): WharfMirrorCallInput {
    const b = object(value);
    requireThat(Object.keys(b).every((k) => ['id', 'boat', 'read', 'write', 'files'].includes(k)), 400, 'unexpected field');
    const id = identifier(b.id), boat = identifier(b.boat);
    const files = b.files === undefined ? undefined : (() => {
      requireThat(Array.isArray(b.files) && b.files.length <= 8 && new Set(b.files).size === b.files.length, 400, 'at most 8 distinct files');
      return (b.files as unknown[]).map(identifier);
    })();
    requireThat((b.read === undefined) !== (b.write === undefined), 400, 'a call is one read or one write');
    if (b.read !== undefined) {
      const read = text(b.read, 700);
      requireThat(mirrorReadAllowed(read), 403, 'the hosted glass may not read that');
      requireThat(!files, 400, 'a read carries no files');
      return { id, boat, read };
    }
    const write = object(b.write);
    requireThat(Object.keys(write).every((k) => k === 'kind' || k === 'payload'), 400, 'unexpected field');
    requireThat(mirrorWriteAllowed(write.kind) && !MIRROR_WHARF_KINDS.includes(write.kind), 403, 'the hosted glass may not send that');
    requireThat(JSON.stringify(write.payload ?? null).length <= 60_000, 413, 'payload too large');
    return { id, boat, write: { kind: write.kind, payload: write.payload ?? null }, ...(files ? { files } : {}) };
  }
}
