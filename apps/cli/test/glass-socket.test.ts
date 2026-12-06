import { gzipSync } from 'node:zlib';
import { Window } from 'happy-dom';
import { afterEach, describe, expect, it } from 'vitest';
import type { GlassFullSnapshot, GlassSnapshot } from '@lobstah/core';
import { GLASS_CSS, GLASS_SCRIPT } from '../../../services/wharf/src/glass-page.generated.js';
import { pollBody } from '../src/glass-poll.js';
import { encodeFrame } from '../../../packages/core/src/wharf-socket.js';
import { FIRST_RECONNECT_MS, HIDDEN_CLOSE_MS, LONGEST_RECONNECT_MS, reconnectDelayMs } from '../../../services/wharf/glass/src/socket.js';
import { acceptanceFleet, NOW } from './fixtures/glass-snapshots.js';
import { snapshot as wharfAccount } from './fixtures/wharf-glass.js';

const NORTH = { boat: 'boat-north', name: 'north' };
const MINUTE_MS = 60_000;

function northFleet(title: string): GlassSnapshot {
  const d: GlassFullSnapshot = acceptanceFleet();
  d.decisions = [{ key: 'decision:n0000000', dispatch: d.dispatches[0]!.id, lane: 'work', title, detail: '', options: ['main'], attachments: [], askedBy: 'helm', askedAt: new Date(NOW - 60_000).toISOString(), stateHash: title }];
  d.attention.push({ kind: 'decision', key: 'decision:n0000000', stateHash: title, id: d.dispatches[0]!.id, lane: 'work', verb: 'decision', ageSecs: 60, at: new Date(NOW - 60_000).toISOString(), standingSince: new Date(NOW - 60_000).toISOString(), note: title });
  d.viewer = { onMachine: false, windowFocus: false, machine: '', device: 'desktop' };
  const { focusToken: _token, ...body } = JSON.parse(pollBody(d, NOW).body) as GlassSnapshot;
  return body as GlassSnapshot;
}

class FakeSocket {
  readyState = 0;
  binaryType = 'blob';
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  madeAtMs: number;
  constructor(public url: string, public protocol?: string) {
    FakeSocket.made.push(this);
    this.madeAtMs = FakeSocket.clockMs();
    if (FakeSocket.refusing) queueMicrotask(() => this.close());
  }
  static made: FakeSocket[] = [];
  static refusing = false;
  static clockMs: () => number = () => 0;
  send(data: string) {
    this.sent.push(String(data));
  }
  close() {
    this.readyState = 3;
    this.onclose?.();
  }
  open() {
    this.readyState = 1;
    this.onopen?.();
  }
  deliver(data: unknown) {
    this.onmessage?.({ data });
  }
}

interface Page {
  doc: Document;
  settle(): Promise<void>;
  requests: string[];
  advance(ms: number): Promise<void>;
  setHidden(hidden: boolean): Promise<void>;
  goOnline(): Promise<void>;
}

interface VirtualTimer {
  dueMs: number;
  everyMs: number | undefined;
  run: () => unknown;
}

const windows: Window[] = [];
afterEach(async () => {
  await Promise.all(windows.map((w) => w.happyDOM.close()));
  windows.length = 0;
  FakeSocket.made.length = 0;
  FakeSocket.refusing = false;
});

async function hosted(hash = '#deck'): Promise<Page> {
  const window = new Window({
    url: 'https://glass.test/' + hash,
    width: 1280,
    height: 800,
    settings: { enableJavaScriptEvaluation: true, suppressInsecureJavaScriptEnvironmentWarning: true, disableJavaScriptFileLoading: true, disableCSSFileLoading: true },
  } as ConstructorParameters<typeof Window>[0]);
  windows.push(window);
  const w = window as unknown as Record<string, unknown> & { Date: DateConstructor };
  w.Date.now = () => NOW;
  w.WebSocket = FakeSocket;
  w.Blob = Blob;
  w.Response = Response;
  w.DecompressionStream = DecompressionStream;
  let clockMs = 0;
  FakeSocket.clockMs = () => clockMs;
  const timers = new Map<number, VirtualTimer>();
  let nextTimer = 1;
  const schedule = (run: () => unknown, delayMs: number | undefined, everyMs: number | undefined): number => {
    timers.set(nextTimer, { dueMs: clockMs + Math.max(0, delayMs ?? 0), everyMs, run });
    return nextTimer++;
  };
  w.setInterval = (fn: () => unknown, ms?: number) => schedule(fn, ms, Math.max(1, ms ?? 0));
  w.setTimeout = (fn: () => unknown, ms?: number) => schedule(fn, ms, undefined);
  w.clearInterval = w.clearTimeout = (id: number) => void timers.delete(id);
  const runTimersUntil = async (untilMs: number) => {
    for (;;) {
      const due = [...timers.entries()].filter(([, t]) => t.dueMs <= untilMs).sort(([a, x], [b, y]) => x.dueMs - y.dueMs || a - b)[0];
      if (!due) break;
      const [id, timer] = due;
      clockMs = timer.dueMs;
      if (timer.everyMs === undefined) timers.delete(id);
      else timer.dueMs += timer.everyMs;
      timer.run();
      await new Promise((r) => setTimeout(r, 0));
    }
    clockMs = untilMs;
  };
  const requests: string[] = [];
  w.fetch = async (input: string) => {
    const path = String(input);
    requests.push(path);
    if (path === '/api/glass') return Response.json({ ...wharfAccount, requests: [], documents: [], workers: [] });
    if (path === '/api/glass/dispatches') return Response.json([]);
    if (path === '/api/glass/mirror' || path.startsWith('/api/glass/mirror?'))
      return Response.json({ boats: [{ ...NORTH, etag: 'n'.repeat(64), bytes: 1, at: new Date(NOW - 5_000).toISOString(), snapshot: northFleet('Which base?') }] });
    return Response.json({ error: 'not found' }, { status: 404 });
  };
  const settle = async () => {
    for (let i = 0; i < 10; i++) {
      await runTimersUntil(clockMs);
      await window.happyDOM.waitUntilComplete();
      await new Promise((r) => setTimeout(r, 0));
    }
  };
  let hidden = false;
  Object.defineProperty(window.document, 'hidden', { configurable: true, get: () => hidden });
  Object.defineProperty(window.document, 'visibilityState', { configurable: true, get: () => (hidden ? 'hidden' : 'visible') });
  window.document.write(`<!doctype html><html><head><style>${GLASS_CSS}</style></head><body><script>${GLASS_SCRIPT}</script></body></html>`);
  await settle();
  const advance = async (ms: number) => {
    await runTimersUntil(clockMs + ms);
    await settle();
  };
  const setHidden = async (next: boolean) => {
    hidden = next;
    window.document.dispatchEvent(new window.Event('visibilitychange'));
    await settle();
  };
  const goOnline = async () => {
    window.dispatchEvent(new window.Event('online'));
    await settle();
  };
  return { doc: window.document as unknown as Document, settle, requests, advance, setHidden, goOnline };
}

const text = (el: Element | null | undefined) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
const socket = () => FakeSocket.made.at(-1)!;
const staleFeedShown = (page: Page): boolean => (page.doc.querySelector('#stale') as HTMLElement | null)?.style.display === 'inline';
const snapshotFrame = (title: string) =>
  encodeFrame({ t: 'snapshot', boat: NORTH.boat, name: NORTH.name, at: new Date(NOW).toISOString(), etag: title.padEnd(64, 'x') }, gzipSync(JSON.stringify(northFleet(title)))).buffer;

describe('the hosted glass on its socket', () => {
  it('opens lobstah.2 and resumes; a boat’s pushed snapshot shows with no request', async () => {
    const page = await hosted();
    expect(socket().protocol).toBe('lobstah.2');
    socket().open();
    await page.settle();
    expect(JSON.parse(socket().sent[0]!)).toEqual({ t: 'resume' });
    expect(text(page.doc.querySelector('#deck'))).toContain('Which base?');
    const before = page.requests.length;
    socket().deliver(snapshotFrame('Which base now?'));
    await page.settle();
    expect(text(page.doc.querySelector('#deck'))).toContain('Which base now?');
    expect(page.requests.slice(before)).toEqual([]);
  });

  it('reloads nothing on a timer while the socket is open or down, and only retries the socket', async () => {
    const page = await hosted();
    socket().open();
    await page.settle();
    const before = page.requests.length;
    await page.advance(5 * MINUTE_MS);
    expect(page.requests.slice(before)).toEqual([]);
    expect(socket().sent.filter((m) => m === 'ping').length).toBeGreaterThan(0);
    const socketsBeforeDrop = FakeSocket.made.length;
    FakeSocket.refusing = true;
    socket().close();
    await page.advance(5 * MINUTE_MS);
    expect(page.requests.slice(before)).toEqual([]);
    expect(FakeSocket.made.length - socketsBeforeDrop).toBeGreaterThan(5);
    expect(staleFeedShown(page)).toBe(true);
  });

  it('backs off its reconnect attempts from about 1 s, doubling to at most 30 s', async () => {
    FakeSocket.refusing = true;
    const page = await hosted();
    await page.advance(4 * MINUTE_MS);
    const madeAtMs = FakeSocket.made.map((s) => s.madeAtMs);
    const gapsMs = madeAtMs.slice(1).map((at, i) => at - madeAtMs[i]!);
    const backoffMs = gapsMs.map((_, attempt) => Math.min(LONGEST_RECONNECT_MS, FIRST_RECONNECT_MS * 2 ** attempt));
    expect(gapsMs.length).toBeGreaterThan(8);
    gapsMs.forEach((gapMs, attempt) => {
      expect(gapMs).toBeGreaterThanOrEqual(backoffMs[attempt]! * 0.8);
      expect(gapMs).toBeLessThanOrEqual(Math.min(LONGEST_RECONNECT_MS, backoffMs[attempt]! * 1.2));
    });
    expect(gapsMs.slice(-3).every((gapMs) => gapMs >= LONGEST_RECONNECT_MS * 0.8)).toBe(true);
  });

  it('spreads each reconnect delay by a fifth either way around its doubling backoff', () => {
    expect([0, 1, 2, 3, 4, 5, 6].map((failed) => reconnectDelayMs(failed, () => 0.5))).toEqual([1000, 2000, 4000, 8000, 16000, 30000, 30000]);
    expect(reconnectDelayMs(0, () => 0)).toBe(800);
    expect(reconnectDelayMs(0, () => 1)).toBe(1200);
    expect(reconnectDelayMs(4, () => 1)).toBe(19200);
    expect(reconnectDelayMs(5, () => 0)).toBe(24000);
    expect(reconnectDelayMs(5, () => 1)).toBe(LONGEST_RECONNECT_MS);
  });

  it('refreshes the whole glass exactly once when the socket comes back, then waits for pushes', async () => {
    const page = await hosted();
    socket().open();
    await page.settle();
    const dropped = socket();
    dropped.close();
    await page.settle();
    expect(staleFeedShown(page)).toBe(true);
    const before = page.requests.length;
    await page.advance(FIRST_RECONNECT_MS * 1.2);
    const back = socket();
    expect(back).not.toBe(dropped);
    expect(page.requests.slice(before)).toEqual([]);
    back.open();
    await page.settle();
    await page.advance(5 * MINUTE_MS);
    expect(page.requests.slice(before).map((r) => r.split('?')[0]).sort()).toEqual(['/api/glass', '/api/glass/dispatches', '/api/glass/mirror']);
    expect(staleFeedShown(page)).toBe(false);
  });

  it('makes no attempt while the tab is hidden, and reconnects the moment it shows', async () => {
    const page = await hosted();
    socket().open();
    await page.settle();
    const before = page.requests.length;
    await page.setHidden(true);
    await page.advance(HIDDEN_CLOSE_MS);
    expect(socket().readyState).toBe(3);
    const socketsWhileHidden = FakeSocket.made.length;
    await page.advance(10 * MINUTE_MS);
    expect(FakeSocket.made.length).toBe(socketsWhileHidden);
    expect(page.requests.slice(before)).toEqual([]);
    await page.setHidden(false);
    expect(FakeSocket.made.length).toBe(socketsWhileHidden + 1);
    socket().open();
    await page.settle();
    expect(page.requests.slice(before).map((r) => r.split('?')[0]).sort()).toEqual(['/api/glass', '/api/glass/dispatches', '/api/glass/mirror']);
  });

  it('retries the socket at once when the browser comes back online', async () => {
    FakeSocket.refusing = true;
    const page = await hosted();
    await page.advance(MINUTE_MS);
    const attempts = FakeSocket.made.length;
    await page.goOnline();
    expect(FakeSocket.made.length).toBe(attempts + 1);
  });

  it('relays a read on the socket and shows the boat’s answer, with no HTTP relay', async () => {
    const page = await hosted('#dispatches');
    socket().open();
    await page.settle();
    const before = page.requests.length;
    const row = page.doc.querySelector('#dispatches tr.rowhead') as unknown as HTMLElement;
    row.click();
    const sentCall = () => socket().sent.map((m) => (m.startsWith('{') ? JSON.parse(m) : {})).find((m) => m.t === 'call');
    for (let i = 0; i < 200 && !sentCall(); i++) await new Promise((r) => setTimeout(r, 5));
    const call = sentCall();
    expect(call).toMatchObject({ t: 'call', boat: NORTH.boat });
    expect(call.read).toMatch(/^\/data\/dispatch\//);
    const job = northFleet('Which base?').dispatches.find((d) => call.read === `/data/dispatch/${encodeURIComponent(d.id)}`)!;
    const detail = { ...job, brief: 'Brief read from the boat over the socket', attachments: [], messageAttachments: [], log: [], inbox: [] };
    socket().deliver(encodeFrame({ t: 'answer', id: call.id, status: 200, contentType: 'application/json' }, new TextEncoder().encode(JSON.stringify(detail))).buffer);
    await page.settle();
    expect(text(page.doc.querySelector('#modalbox'))).toContain('Brief read from the boat over the socket');
    expect(page.requests.slice(before).filter((r) => r.includes('/mirror/relay'))).toEqual([]);
  });

  it('after a drop, reconnects from its cursor and reads what the wharf recorded meanwhile', async () => {
    const page = await hosted();
    const first = socket();
    first.open();
    first.deliver(JSON.stringify({ t: 'hello', protocol: 'lobstah.2', cursor: 'g.7' }));
    await page.settle();
    first.close();
    await page.advance(FIRST_RECONNECT_MS * 1.2);
    const second = socket();
    expect(second).not.toBe(first);
    second.open();
    await page.settle();
    expect(JSON.parse(second.sent[0]!)).toEqual({ t: 'resume', after: 'g.7' });
    const before = page.requests.length;
    second.deliver(JSON.stringify({ t: 'event', events: [{ cursor: 'g.8', kind: 'queued', dispatchId: 'job', at: new Date(NOW).toISOString() }], cursor: 'g.8' }));
    await page.settle();
    expect(page.requests.slice(before)).toContain('/api/glass');
  });
});
