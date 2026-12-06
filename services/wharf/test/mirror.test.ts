import { env, SELF, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { wharfAuth } from '../src/auth.js';
import type { Account } from '../src/account.js';
import { glassTables } from '../src/glass-state.js';
import { mirrorTables } from '../src/mirror-state.js';
import { authFixtures } from './auth-fixture.js';
import { rowsWritten } from './rows.js';
import { PHONE_PAIRING_REQUEST_MS, PHONE_PAIRING_RATE_LIMIT } from '../../../packages/core/src/backend-model.js';
import type { WharfMirrorCall } from '../../../packages/core/src/backend-model.js';
import { MINIMUM_SOCKET_CLIENT, decodeFrame, encodeFrame } from '../../../packages/core/src/wharf-socket.js';
import type { AnswerFrame, ServerSocketMessage, SnapshotFrame } from '../../../packages/core/src/wharf-socket.js';

type Boat = { id: string; token: string; name: string };
let cookie: string, account: string, sequence = 0;
const cookies = (r: Response) => r.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
const browser = (path: string, init: { body?: unknown; raw?: BodyInit; headers?: Record<string, string> } = {}) =>
  SELF.fetch(`https://glass.test/api/glass/${path}`, {
    method: init.body === undefined && init.raw === undefined ? 'GET' : 'POST',
    headers: { Cookie: cookie, Origin: 'https://glass.test', ...init.headers },
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : init.raw !== undefined ? { body: init.raw } : {}),
  });
const boatCall = (boat: Pick<Boat, 'token'>, path: string, init: { method?: string; body?: BodyInit; headers?: Record<string, string> } = {}) =>
  SELF.fetch(`https://state.test/v1/accounts/${account}/${path}`, {
    method: init.method ?? (init.body === undefined ? 'GET' : 'POST'),
    headers: { Authorization: `Bearer ${boat.token}`, 'Idempotency-Key': `boat-${++sequence}`, ...init.headers },
    ...(init.body !== undefined ? { body: init.body } : {}),
  });
const sql = (statement: string, ...bindings: SqlStorageValue[]) =>
  runInDurableObject(env.ACCOUNTS.getByName(account), (_instance: Account, state) => state.storage.sql.exec(statement, ...bindings).toArray());

async function enrol(name: string, permissions: string[]): Promise<Boat> {
  const result = JSON.parse(await env.ACCOUNTS.getByName(account).handle(JSON.stringify({
    account, helm: true, personId: account, token: 'unused', method: 'POST', path: 'boats', body: { name, permissions }, key: `issue-${++sequence}`,
  })));
  expect(result.status, JSON.stringify(result.value)).toBe(201);
  return { ...(result.value as { id: string; token: string }), name };
}
async function gzip(text: string): Promise<Uint8Array> {
  return new Uint8Array(await new Response(new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer());
}
const snapshot = (fleet: string) => ({ generatedAt: '2026-11-09T12:00:00.000Z', traps: [{ trapId: `${fleet}-trap`, name: `${fleet} gull` }], attention: [], decisions: [] });
async function put(boat: Boat, body: unknown): Promise<Response> {
  return boatCall(boat, 'mirror/snapshot', { method: 'PUT', body: await gzip(JSON.stringify(body)), headers: { 'Content-Type': 'application/gzip' } });
}
type Listed = { boat: string; name: string; at: string; etag: string; bytes: number; unchanged?: true; snapshot?: ReturnType<typeof snapshot> };
async function list(known = ''): Promise<Listed[]> {
  const r = await browser(`mirror${known ? `?known=${known}` : ''}`);
  expect(r.status, await r.clone().text()).toBe(200);
  return (await r.json<{ boats: Listed[] }>()).boats;
}
async function relay(boat: Boat, call: Record<string, unknown>): Promise<WharfMirrorCall> {
  const r = await browser('mirror/calls', { body: { id: `call-${++sequence}`, boat: boat.id, ...call } });
  expect(r.status, await r.clone().text()).toBe(200);
  return r.json<WharfMirrorCall>();
}
async function answer(boat: Boat, call: string, status: number, body: string, contentType = 'application/json'): Promise<Response> {
  return boatCall(boat, `mirror/calls/${call}/answer`, { body, headers: { 'X-Mirror-Status': String(status), 'Content-Type': contentType } });
}

type GlassTab = { socket: WebSocket; frames: Array<{ header: SnapshotFrame | AnswerFrame; payload: Uint8Array }>; messages: ServerSocketMessage[] };
async function glassTab(): Promise<GlassTab> {
  const r = await browser('wake', { headers: { Upgrade: 'websocket', 'Sec-WebSocket-Protocol': 'lobstah.2' } });
  expect(r.status).toBe(101);
  const socket = r.webSocket!; socket.accept();
  const tab: GlassTab = { socket, frames: [], messages: [] };
  socket.addEventListener('message', (e) => {
    if (typeof e.data === 'string') { if (e.data !== 'pong') tab.messages.push(JSON.parse(e.data)); return; }
    void (e.data instanceof Blob ? e.data.arrayBuffer() : Promise.resolve(e.data as ArrayBuffer)).then((data) => {
      const frame = decodeFrame(data);
      if (frame) tab.frames.push({ header: frame.header as SnapshotFrame | AnswerFrame, payload: frame.payload.slice() });
    });
  });
  return tab;
}
async function frame<T extends 'snapshot' | 'answer'>(tab: GlassTab, t: T, match: (h: Extract<SnapshotFrame | AnswerFrame, { t: T }>) => boolean = () => true) {
  for (let i = 0; i < 300; i++) {
    const found = tab.frames.find((f) => f.header.t === t && match(f.header as Extract<SnapshotFrame | AnswerFrame, { t: T }>));
    if (found) return found as { header: Extract<SnapshotFrame | AnswerFrame, { t: T }>; payload: Uint8Array };
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`no ${t} frame`);
}
const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

async function queuedFor(boat: Pick<Boat, 'id'>): Promise<WharfMirrorCall[]> {
  const rows = await sql("SELECT data FROM mirror_calls WHERE boat=? AND json_extract(data,'$.state')='queued' ORDER BY rowid", boat.id);
  return rows.map((r) => JSON.parse(String(r.data)) as WharfMirrorCall);
}

type BoatSocket = { socket: WebSocket; received: ServerSocketMessage[] };
async function boatSocket(boat: Pick<Boat, 'token'>): Promise<BoatSocket> {
  const r = await SELF.fetch(`https://state.test/v1/accounts/${account}/wake`, { headers: { Upgrade: 'websocket', Authorization: `Bearer ${boat.token}`, 'Sec-WebSocket-Protocol': 'lobstah.2' } });
  expect(r.status).toBe(101);
  const socket = r.webSocket!; socket.accept();
  const received: ServerSocketMessage[] = [];
  socket.addEventListener('message', (e) => { if (typeof e.data === 'string' && e.data !== 'pong') received.push(JSON.parse(e.data)); });
  return { socket, received };
}
async function pushed(b: BoatSocket, match: (m: ServerSocketMessage) => boolean): Promise<ServerSocketMessage> {
  for (let i = 0; i < 300; i++) {
    const found = b.received.find(match);
    if (found) return found;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`no matching push; got ${JSON.stringify(b.received)}`);
}

beforeAll(async () => {
  await authFixtures();
  const start = await SELF.fetch('https://glass.test/api/auth/sign-in/social', { method: 'POST', headers: { Origin: 'https://glass.test', 'Content-Type': 'application/json' }, body: JSON.stringify({ provider: 'github', callbackURL: 'https://glass.test/' }) });
  expect(start.status).toBe(200);
  const state = new URL((await start.json<{ url: string }>()).url).searchParams.get('state')!;
  const outbound = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url === 'https://github.com/login/oauth/access_token') return Response.json({ access_token: 'mirror-stub', token_type: 'bearer', scope: 'read:user,user:email' });
    if (url === 'https://api.github.com/user') return Response.json({ id: 123, login: 'mirror-test', name: 'Mirror Test', email: 'mirror@example.test', avatar_url: null });
    if (url === 'https://api.github.com/user/emails') return Response.json([{ email: 'mirror@example.test', primary: true, verified: true }]);
    throw new Error('unexpected OAuth destination');
  });
  try {
    const callback = await SELF.fetch(`https://glass.test/api/auth/callback/github?code=stub&state=${encodeURIComponent(state)}`, { redirect: 'manual', headers: { Cookie: cookies(start) } });
    expect(callback.status).toBe(302); cookie = cookies(callback);
    account = (await wharfAuth(env).api.getSession({ headers: new Headers({ Cookie: cookie }) }))!.user.id;
  } finally { outbound.mockRestore(); }
});
beforeEach(async () => {
  await runInDurableObject(env.ACCOUNTS.getByName(account), (_instance: Account, state) => {
    for (const socket of state.getWebSockets()) socket.close();
    for (const table of ['boats', 'boat_permissions', 'workers', 'configured_workers', 'dispatches', 'reports', 'events', 'event_details', 'idem', 'claims', 'messages', 'files', ...glassTables, ...mirrorTables]) state.storage.sql.exec(`DELETE FROM ${table}`);
    state.storage.sql.exec("DELETE FROM meta WHERE key<>'generation'");
    (_instance as unknown as { budgets: Map<string, unknown> }).budgets.clear();
  });
  const stored = await env.FILES.list({ prefix: `${account}/` }); if (stored.objects.length) await env.FILES.delete(stored.objects.map((o) => o.key));
  await env.AUTH_DB.exec('DELETE FROM rateLimit');
});

describe('phone pairing requests', () => {
  const publicKey = 'p'.repeat(120);

  it('sets a three-minute expiry and the relay id, and rejects replay', async () => {
    const boat = await enrol('studio', ['mirror', 'read']);
    const requested = Date.now();
    const call = await relay(boat, { write: { kind: 'run-pair-request', payload: { publicKey } } });
    expect(Date.parse(call.expiresAt) - requested).toBeLessThanOrEqual(PHONE_PAIRING_REQUEST_MS + 1000);
    expect('write' in call && call.write.payload).toEqual({ id: call.id, publicKey, expiresAt: Date.parse(call.expiresAt) });
    expect((await browser('mirror/calls', { body: { id: call.id, boat: boat.id, write: { kind: 'run-pair-request', payload: { publicKey } } } })).status).toBe(409);
    await sql('DELETE FROM mirror_calls WHERE id=?', call.id);
    expect((await browser('mirror/calls', { body: { id: call.id, boat: boat.id, write: { kind: 'run-pair-request', payload: { publicKey } } } })).status).toBe(409);
    expect(await sql('SELECT id FROM mirror_calls')).toEqual([]);
  });

  it('rate limits the account across boats even after a request is refused or removed', async () => {
    const studio = await enrol('studio', ['mirror', 'read']), mini = await enrol('mini', ['mirror', 'read']);
    for (let i = 0; i < PHONE_PAIRING_RATE_LIMIT; i++) {
      const call = await relay(i % 2 ? mini : studio, { write: { kind: 'run-pair-request', payload: { publicKey } } });
      await sql('DELETE FROM mirror_calls WHERE id=?', call.id);
    }
    const limit = await browser('mirror/calls', { body: { id: 'too-many', boat: mini.id, write: { kind: 'run-pair-request', payload: { publicKey } } } });
    expect(limit.status).toBe(429);
    expect(await sql('SELECT id FROM mirror_calls')).toEqual([]);
    await sql('UPDATE phone_pairing_requests SET at=0');
    expect((await relay(studio, { write: { kind: 'run-pair-request', payload: { publicKey } } })).state).toBe('queued');
  });

  it('does not let the phone choose the deadline or request id sent to the Mac', async () => {
    const boat = await enrol('studio', ['mirror', 'read']);
    for (const payload of [{ publicKey, expiresAt: Date.now() + 1000000 }, { publicKey, id: 'replay' }, {}]) {
      expect((await browser('mirror/calls', { body: { id: crypto.randomUUID(), boat: boat.id, write: { kind: 'run-pair-request', payload } } })).status).toBe(400);
    }
    expect(await sql('SELECT id FROM phone_pairing_requests')).toEqual([]);
  });
});

describe('mirror snapshots', () => {
  it('lists every mirror boat’s latest snapshot, each with its boat and put time', async () => {
    const north = await enrol('north', ['mirror', 'read']), south = await enrol('south', ['mirror', 'read']);
    expect((await put(north, snapshot('north'))).status).toBe(200);
    expect((await put(south, snapshot('south'))).status).toBe(200);
    const boats = await list();
    expect(boats.map((b) => [b.boat, b.name, b.snapshot?.traps[0]?.trapId])).toEqual([[north.id, 'north', 'north-trap'], [south.id, 'south', 'south-trap']]);
    for (const b of boats) {
      expect(Number.isFinite(Date.parse(b.at))).toBe(true);
      expect(b.etag).toMatch(/^[a-f0-9]{64}$/);
    }
  });

  it('keeps only the latest snapshot, and leaves out the ones the page already holds', async () => {
    const north = await enrol('north', ['mirror', 'read']), south = await enrol('south', ['mirror', 'read']);
    await put(north, snapshot('north'));
    await put(north, { ...snapshot('north'), traps: [] });
    await put(south, snapshot('south'));
    const first = await list();
    expect(first.find((b) => b.boat === north.id)?.snapshot?.traps).toEqual([]);
    expect((await env.FILES.list({ prefix: `${account}/mirror/snapshots/` })).objects).toHaveLength(2);
    const known = first.map((b) => `${b.boat}:${b.etag}`).join(',');
    const again = await list(known);
    expect(again.map((b) => [b.name, b.unchanged, b.snapshot])).toEqual([['north', true, undefined], ['south', true, undefined]]);
  });

  it('refuses a snapshot that carries the page token, or is not gzip', async () => {
    const north = await enrol('north', ['mirror', 'read']);
    expect((await put(north, { ...snapshot('north'), focusToken: 'secret' })).status).toBe(400);
    expect((await boatCall(north, 'mirror/snapshot', { method: 'PUT', body: '{"traps":[]}' })).status).toBe(400);
    expect(await list()).toEqual([]);
  });

  it('drops a revoked boat’s snapshot and calls', async () => {
    const north = await enrol('north', ['mirror', 'read']);
    await put(north, snapshot('north'));
    await relay(north, { read: '/data/stats' });
    const revoked = await browser(`boats/${north.id}/revoke`, { body: {}, headers: { 'Idempotency-Key': `revoke-${++sequence}` } });
    expect(revoked.status).toBe(200);
    expect(await list()).toEqual([]);
    expect(await sql('SELECT count(*) AS n FROM mirror_calls')).toEqual([{ n: 0 }]);
  });
});

describe('relayed calls', () => {
  it('returns the addressed boat’s answer to the person’s glass socket, with status 200', async () => {
    const north = await enrol('north', ['mirror', 'read']);
    const tab = await glassTab();
    const call = await relay(north, { read: '/data/stats' });
    expect(call).toMatchObject({ boat: north.id, read: '/data/stats', state: 'queued' });
    expect((await queuedFor(north)).map((c) => c.id)).toEqual([call.id]);
    expect((await boatCall(north, `mirror/calls/${call.id}/take`, { body: '{}' })).status).toBe(200);
    expect((await answer(north, call.id, 200, '{"catchesToday":3}')).status).toBe(200);
    const answered = await frame(tab, 'answer', (h) => h.id === call.id);
    expect(answered.header).toMatchObject({ status: 200, contentType: 'application/json' });
    expect(JSON.parse(text(answered.payload))).toEqual({ catchesToday: 3 });
    tab.socket.close();
  });

  it('relays a write with its request kind and payload, and a refusal with the boat’s status', async () => {
    const north = await enrol('north', ['mirror', 'read']);
    const tab = await glassTab();
    const call = await relay(north, { write: { kind: 'decision-answer', payload: { key: 'decision:0a1b2c3d', option: 'One' } } });
    await boatCall(north, `mirror/calls/${call.id}/take`, { body: '{}' });
    await answer(north, call.id, 409, '{"ok":false,"reason":"already answered"}');
    const answered = await frame(tab, 'answer', (h) => h.id === call.id);
    expect(answered.header.status).toBe(409);
    expect(JSON.parse(text(answered.payload))).toEqual({ ok: false, reason: 'already answered' });
    tab.socket.close();
  });

  it('relays a sealed line for an interactive run to its boat as the page sent it', async () => {
    const north = await enrol('north', ['mirror', 'read']);
    const payload = { key: 'decision:0a1b2c3d', attempt: 'a1', seq: 0, secret: false, sealed: { epk: 'ZXBr', iv: 'aXY', ct: 'Y3Q' }, signature: 'c2ln' };
    const call = await relay(north, { write: { kind: 'run-line', payload } });
    expect(call.write).toEqual({ kind: 'run-line', payload });
    expect((await queuedFor(north)).find((c) => c.id === call.id)?.write).toEqual({ kind: 'run-line', payload });
  });

  it('delivers a call to the boat it names only', async () => {
    const north = await enrol('north', ['mirror', 'read']), south = await enrol('south', ['mirror', 'read']);
    const call = await relay(north, { read: '/data/settings' });
    expect((await queuedFor(south))).toEqual([]);
    expect((await boatCall(south, `mirror/calls/${call.id}/take`, { body: '{}' })).status).toBe(403);
    await boatCall(north, `mirror/calls/${call.id}/take`, { body: '{}' });
    expect((await answer(south, call.id, 200, '{}')).status).toBe(403);
  });

  it('expires a call not answered in 10 minutes, and its boat never receives it again', async () => {
    const north = await enrol('north', ['mirror', 'read']);
    const call = await relay(north, { read: '/data/stats' });
    await sql("UPDATE mirror_calls SET data=json_set(data,'$.expiresAt',?) WHERE id=?", new Date(Date.now() - 1000).toISOString(), call.id);
    await runDurableObjectAlarm(env.ACCOUNTS.getByName(account));
    expect((await queuedFor(north))).toEqual([]);
    expect((await sql('SELECT json_extract(data,\'$.state\') AS state FROM mirror_calls WHERE id=?', call.id))[0]).toEqual({ state: 'expired' });
    expect((await boatCall(north, `mirror/calls/${call.id}/take`, { body: '{}' })).status).toBe(410);
  });

  it('refuses a read or write the hosted glass may not relay', async () => {
    const north = await enrol('north', ['mirror', 'read']);
    for (const call of [{ read: '/data' }, { read: '/api/focus/trap' }, { read: '/data/dispatch/%2e%2e' }, { write: { kind: 'focus', payload: {} } }]) {
      expect((await browser('mirror/calls', { body: { id: `refused-${++sequence}`, boat: north.id, ...call } })).status).toBe(403);
    }
  });

  it.each(['review-mode', 'helm-chat'])('refuses %s from hosted glass and mirror/read boat credentials', async (kind) => {
    const north = await enrol('north', ['mirror', 'read']);
    const write = { kind, payload: kind === 'review-mode' ? { mode: 'auto-review', publish: true } : { grounds: 'home', chat: 'brief' } };
    for (const path of ['mirror/calls', 'mirror/relay']) {
      const body = { id: `settings-${++sequence}`, boat: north.id, write };
      expect((await browser(path, { body })).status).toBe(403);
      expect((await boatCall(north, path, { body: JSON.stringify(body) })).status).toBe(403);
    }
    expect(await sql('SELECT count(*) AS n FROM mirror_calls')).toEqual([{ n: 0 }]);
    expect((await queuedFor(north))).toEqual([]);
  });

  it('carries a file the person attached to a relayed answer to its boat', async () => {
    const north = await enrol('north', ['mirror', 'read']);
    const uploaded = await browser('mirror/files', { raw: 'tray sketch', headers: { 'X-File-Name': 'tray.txt', 'X-Mirror-Boat': north.id } });
    expect(uploaded.status, await uploaded.clone().text()).toBe(200);
    const file = await uploaded.json<{ id: string; name: string; size: number }>();
    expect(file).toMatchObject({ name: 'tray.txt', size: 11 });
    await relay(north, { write: { kind: 'decision-answer', payload: { key: 'decision:0a1b2c3d', text: 'see sketch' } }, files: [file.id] });
    const fetched = await boatCall(north, `mirror/files/${file.id}`);
    expect(fetched.status).toBe(200);
    expect(decodeURIComponent(fetched.headers.get('X-File-Name')!)).toBe('tray.txt');
    expect(await fetched.text()).toBe('tray sketch');
  });
});

describe('the glass socket', () => {
  it('pushes a boat’s new snapshot to an open glass tab as the bytes it put, with no request', async () => {
    const north = await enrol('north', ['mirror', 'read']);
    const tab = await glassTab();
    expect((await put(north, snapshot('north'))).status).toBe(200);
    const pushed = await frame(tab, 'snapshot', (h) => h.boat === north.id);
    expect(pushed.header).toMatchObject({ boat: north.id, name: 'north' });
    const [stored] = await sql('SELECT etag FROM mirror_snapshots WHERE boat=?', north.id);
    expect(pushed.header.etag).toBe(stored!.etag);
    const json = await new Response(new Blob([pushed.payload]).stream().pipeThrough(new DecompressionStream('gzip'))).text();
    expect(JSON.parse(json)).toEqual(snapshot('north'));
    tab.socket.close();
  });

  it('relays a call sent on the socket and pushes the boat’s answer back on it', async () => {
    const north = await enrol('north', ['mirror', 'read']);
    const tab = await glassTab();
    tab.socket.send(JSON.stringify({ t: 'call', id: 'socket-call-1', boat: north.id, read: '/data/stats' }));
    let queued: WharfMirrorCall[] = [];
    for (let i = 0; i < 100 && !queued.length; i++) {
      queued = (await queuedFor(north));
      if (!queued.length) await new Promise((r) => setTimeout(r, 20));
    }
    expect(queued).toEqual([expect.objectContaining({ id: 'socket-call-1', read: '/data/stats', state: 'queued' })]);
    expect(tab.messages).toContainEqual({ t: 'result', id: 'socket-call-1', status: 202, value: { id: 'socket-call-1' } });
    await boatCall(north, 'mirror/calls/socket-call-1/take', { body: '{}' });
    await answer(north, 'socket-call-1', 200, '{"catchesToday":4}');
    const answered = await frame(tab, 'answer', (h) => h.id === 'socket-call-1');
    expect(answered.header).toMatchObject({ status: 200, contentType: 'application/json' });
    expect(JSON.parse(text(answered.payload))).toEqual({ catchesToday: 4 });
    tab.socket.send(JSON.stringify({ t: 'call', id: 'socket-call-2', boat: north.id, write: { kind: 'focus', payload: {} } }));
    for (let i = 0; i < 100 && !tab.messages.some((m) => m.t === 'result' && m.id === 'socket-call-2'); i++) await new Promise((r) => setTimeout(r, 20));
    expect(tab.messages.find((m) => m.t === 'result' && m.id === 'socket-call-2')).toMatchObject({ status: 403 });
    tab.socket.close();
  });

  it('counts an open glass socket as watching: the boats hear the watch start and end', async () => {
    const north = await boatSocket(await enrol('north', ['mirror', 'read']));
    north.socket.send(JSON.stringify({ t: 'resume' }));
    expect(await pushed(north, (m) => m.t === 'watch')).toEqual({ t: 'watch', on: false });
    north.received.length = 0;
    const tab = await glassTab();
    expect(await pushed(north, (m) => m.t === 'watch')).toEqual({ t: 'watch', on: true });
    north.received.length = 0;
    tab.socket.close();
    expect(await pushed(north, (m) => m.t === 'watch')).toEqual({ t: 'watch', on: false });
    north.socket.close();
  });

  it('answers 410 to a page that polls a relayed call', async () => {
    const north = await enrol('north', ['mirror', 'read']);
    const call = await relay(north, { read: '/data/stats' });
    const polled = await browser(`mirror/calls/${call.id}`);
    expect(polled.status).toBe(410);
  });
});

describe('the boat socket', () => {
  it('pushes a new call to its boat with everything it needs', async () => {
    const boat = await enrol('north', ['mirror', 'read']);
    const north = await boatSocket(boat);
    const call = await relay(boat, { read: '/data/stats' });
    expect(await pushed(north, (m) => m.t === 'call')).toEqual({ t: 'call', call: expect.objectContaining({ id: call.id, boat: boat.id, read: '/data/stats', state: 'queued' }) });
    north.socket.close();
  });

  it('takes an answer frame as the HTTP take and answer would, and pushes it to the glass and the waiting relay', async () => {
    const boat = await enrol('north', ['mirror', 'read']);
    const north = await boatSocket(boat);
    const tab = await glassTab();
    const relayed = browser('mirror/relay', { body: { id: 'socket-relay-1', boat: boat.id, read: '/data/stats' } });
    await pushed(north, (m) => m.t === 'call' && m.call.id === 'socket-relay-1');
    north.socket.send(encodeFrame({ t: 'answer', id: 'socket-relay-1', status: 200, contentType: 'application/json' }, new TextEncoder().encode('{"catchesToday":5}')));
    const answered = await frame(tab, 'answer', (h) => h.id === 'socket-relay-1');
    expect(JSON.parse(text(answered.payload))).toEqual({ catchesToday: 5 });
    const response = await relayed;
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ catchesToday: 5 });
    expect((await sql("SELECT json_extract(data,'$.state') AS state FROM mirror_calls WHERE id='socket-relay-1'"))[0]).toEqual({ state: 'answered' });
    north.socket.close(); tab.socket.close();
  });

  it('serves a decision attachment to an image’s src when its boat answers on the socket', async () => {
    const boat = await enrol('north', ['mirror', 'read']);
    const north = await boatSocket(boat);
    const path = '/decision/decision%3A13ff2951/files/units-page-light.png';
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
    const read = browser(`mirror/read?boat=${boat.id}&path=${encodeURIComponent(path)}`);
    const call = await pushed(north, (m) => m.t === 'call' && 'read' in m.call && m.call.read === path);
    if (call.t !== 'call') throw new Error('expected a call');
    north.socket.send(encodeFrame({ t: 'answer', id: call.call.id, status: 200, contentType: 'image/png' }, png));
    const response = await read;
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toBe('image/png');
    expect(response.headers.get('Content-Security-Policy')).toBe("default-src 'none'; sandbox");
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(png);
    north.socket.close();
  });

  it('refuses a snapshot frame that carries the page token, and pushes nothing', async () => {
    const boat = await enrol('north', ['mirror', 'read']);
    const north = await boatSocket(boat);
    const tab = await glassTab();
    north.socket.send(encodeFrame({ t: 'snapshot', boat: boat.id, name: '', at: '', etag: '' }, await gzip(JSON.stringify({ ...snapshot('north'), focusToken: 'secret' }))));
    expect(await pushed(north, (m) => m.t === 'error')).toMatchObject({ reason: expect.stringContaining('page token') });
    expect(tab.frames).toEqual([]);
    north.socket.close(); tab.socket.close();
  });

  it('gives a resuming boat the watch and every call that waited for it', async () => {
    const boat = await enrol('north', ['mirror', 'read']);
    const call = await relay(boat, { read: '/data/settings' });
    const north = await boatSocket(boat);
    north.socket.send(JSON.stringify({ t: 'resume' }));
    expect(await pushed(north, (m) => m.t === 'watch')).toEqual({ t: 'watch', on: false });
    expect(await pushed(north, (m) => m.t === 'call')).toMatchObject({ call: { id: call.id, read: '/data/settings' } });
    north.socket.close();
  });
});

describe('who may mirror', () => {
  it('refuses a work-only boat and a dispatch token on every mirror route', async () => {
    const worker = await enrol('worker', ['work', 'read']);
    expect((await put(worker, snapshot('worker'))).status).toBe(403);
    expect((await boatCall(worker, 'mirror/files/none')).status).toBe(403);
    expect((await boatCall(worker, 'mirror')).status).toBe(403);
    const dispatchToken = { token: `d.${account}.job.1.secret` };
    expect((await boatCall(dispatchToken, 'mirror/files/none')).status).toBe(403);
    expect((await boatCall(dispatchToken, 'mirror/snapshot', { method: 'PUT', body: await gzip('{}') })).status).toBe(403);
  });

  it('keeps a mirror boat out of work and the helm', async () => {
    const north = await enrol('north', ['mirror', 'read']);
    expect((await boatCall(north, 'workers/sign-on', { body: JSON.stringify({ worker: 'w', repo: 'repo', repoRemote: 'github.com/test/repo' }) })).status).toBe(403);
    expect((await boatCall(north, 'helm/take', { body: JSON.stringify({ session: 'seat' }) })).status).toBe(403);
    const polled = await boatCall(north, 'mirror/calls');
    expect(polled.status).toBe(410);
    expect(await polled.json()).toMatchObject({ minimumClient: MINIMUM_SOCKET_CLIENT });
  });

  it('refuses a call for a boat that is not a mirror boat', async () => {
    const worker = await enrol('worker', ['work', 'read']);
    expect((await browser('mirror/calls', { body: { id: 'not-a-mirror', boat: worker.id, read: '/data/stats' } })).status).toBe(404);
  });
});

describe('the mirror permission', () => {
  it('stands apart from work and the steering layers', async () => {
    const { boatPermissions, permits } = await import('../src/permissions.js');
    expect(boatPermissions(['read', 'mirror'], false)).toEqual(['mirror', 'read']);
    expect(permits(['mirror', 'read'], 'mirror')).toBe(true);
    expect(permits(['mirror', 'read'], 'work')).toBe(false);
    expect(permits(['mirror', 'read'], 'helm')).toBe(false);
    expect(permits(['admin'], 'mirror')).toBe(false);
    expect(permits(['work', 'helm'], 'mirror')).toBe(false);
  });
});

describe('the waiting relay', () => {
  async function boatAnswers(boat: Boat, status: number, body: (call: WharfMirrorCall) => string, contentType = 'application/json'): Promise<WharfMirrorCall> {
    for (let i = 0; i < 50; i++) {
      const calls = await queuedFor(boat);
      if (calls[0]) {
        await boatCall(boat, `mirror/calls/${calls[0].id}/take`, { body: '{}' });
        await answer(boat, calls[0].id, status, body(calls[0]), contentType);
        return calls[0];
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error('no call arrived');
  }

  it('posts one call and answers with the boat’s own response once it comes', async () => {
    const north = await enrol('north', ['mirror', 'read']);
    const relayed = browser('mirror/relay', { body: { id: 'relay-1', boat: north.id, write: { kind: 'pr-ack', payload: { key: 'pr:1' } } } });
    const handled = await boatAnswers(north, 201, () => '{"ok":true}');
    expect(handled).toMatchObject({ id: 'relay-1', write: { kind: 'pr-ack' } });
    const response = await relayed;
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ ok: true });
  });

  it('reads a boat’s file in one GET, as an image’s src would', async () => {
    const north = await enrol('north', ['mirror', 'read']);
    const path = '/decision/decision%3A0a1b2c3d/files/tray.png';
    const read = browser(`mirror/read?boat=${north.id}&path=${encodeURIComponent(path)}`);
    const handled = await boatAnswers(north, 200, () => 'PNGDATA', 'image/png');
    expect(handled.read).toBe(path);
    const response = await read;
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toBe('image/png');
    expect(await response.text()).toBe('PNGDATA');
  });

  it('refuses a relay the hosted glass may not make, before any boat hears of it', async () => {
    const north = await enrol('north', ['mirror', 'read']);
    expect((await browser('mirror/relay', { body: { id: 'relay-2', boat: north.id, write: { kind: 'focus', payload: {} } } })).status).toBe(403);
    expect((await queuedFor(north))).toEqual([]);
  });
});

describe('rows written', () => {
  const written = (fn: () => Promise<unknown>) => rowsWritten(env.ACCOUNTS.getByName(account), fn);

  it('writes nothing for a hosted glass’s read of the boats', async () => {
    const north = await enrol('north', ['mirror', 'read']);
    expect((await put(north, snapshot('north'))).status).toBe(200);
    expect(await written(async () => { for (let i = 0; i < 5; i++) await list(); })).toBe(0);
  });

  it('stores a boat’s socket snapshots at most once a minute, and still pushes each one to the glass', async () => {
    const boat = await enrol('north', ['mirror', 'read']);
    const north = await boatSocket(boat);
    const tab = await glassTab();
    const send = async (fleet: string) => north.socket.send(encodeFrame({ t: 'snapshot', boat: boat.id, name: '', at: '', etag: '' }, await gzip(JSON.stringify(snapshot(fleet)))));
    const rows = await written(async () => {
      for (const fleet of ['one', 'two', 'three']) {
        await send(fleet);
        await frame(tab, 'snapshot', () => tab.frames.filter((f) => f.header.t === 'snapshot').length >= ['one', 'two', 'three'].indexOf(fleet) + 1);
      }
    });
    expect(tab.frames.filter((f) => f.header.t === 'snapshot')).toHaveLength(3);
    expect(rows).toBeLessThanOrEqual(2);
    expect(await sql('SELECT count(*) AS n FROM mirror_snapshots WHERE boat=?', boat.id)).toEqual([{ n: 1 }]);
    north.socket.close(); tab.socket.close();
  });

  it('writes only the snapshot’s own row for a put', async () => {
    const north = await enrol('north', ['mirror', 'read']);
    expect(await written(async () => expect((await put(north, snapshot('north'))).status).toBe(200))).toBeLessThanOrEqual(2);
  });

  it('keeps request counts in memory, and still refuses past the minute’s limit', async () => {
    await runInDurableObject(env.ACCOUNTS.getByName(account), (instance: Account, state) => {
      const spend = (instance as unknown as { spend: (which: 'account' | 'mirror', limit: number, now: number, message: string) => void }).spend.bind(instance);
      const minute = 60_000 * 29_000_000;
      spend('mirror', 2, minute, 'mirror rate limit');
      spend('mirror', 2, minute + 1, 'mirror rate limit');
      expect(() => spend('mirror', 2, minute + 2, 'mirror rate limit')).toThrow('mirror rate limit');
      spend('account', 2, minute + 3, 'account rate limit');
      spend('mirror', 2, minute + 60_000, 'mirror rate limit');
      const kept = state.storage.sql.exec<{ key: string }>("SELECT key FROM meta WHERE key IN ('budget','mirror-budget','mirror-watched')").toArray();
      expect(kept).toEqual([]);
    });
  });
});
