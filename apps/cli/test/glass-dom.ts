import type { GlassSettings } from '@lobstah/core';
import { Window } from 'happy-dom';
import type { GlassFullSnapshot, GlassOlderKind } from '@lobstah/core';
import { olderPage, pollBody } from '../src/glass-poll.js';

export interface GlassDom {
  window: Window;
  document: Window['document'];
  serve(d: GlassFullSnapshot): void;
  fetches(): number;
  notModified(): number;
  dataFetches(): string[];
  reportFetches(): string[];
  opened(): Array<[string, string | undefined, string | undefined]>;
  replaced(): string[];
  posts(): Array<{ url: string; headers: Record<string, string>; body: string }>;
  presence(): string[];
  queueShow(show: { id: string; hash: string }): void;
  assigned(): string[];
  intervals(): number[];
  hide(hidden: boolean): Promise<void>;
  settle(): Promise<void>;
  poll(): Promise<void>;
  go(hash: string): Promise<void>;
  setScroll(y: number): void;
  scrolls(): number[];
  call(name: string, ...args: unknown[]): Promise<void>;
  $(sel: string): Element | null;
  $$(sel: string): Element[];
  close(): Promise<void>;
}

export interface GlassDomOptions {
  get?: (url: string) => { status: number; body: unknown } | undefined;

  now: number;
  settings?: GlassSettings;
  badge?: (count: number) => Promise<void>;
  path?: string;
  hash?: string;
  search?: string;
  prefs?: Record<string, unknown>;
  hidden?: boolean;
  initialScroll?: number;
  files?: Record<string, string>;
  reportToken?: string;
  whole?: boolean;
  host?: string;
  prepare?: (window: Window) => void;
  post?: (url: string, init: { headers: Record<string, string>; body: string }) => { status: number; body: unknown } | Promise<{ status: number; body: unknown }>;
}

export async function loadGlass(page: string, snapshot: GlassFullSnapshot, opts: GlassDomOptions): Promise<GlassDom> {
  const window = new Window({
    url: `http://${opts.host ?? '127.0.0.1:7777'}${opts.path ?? '/'}${opts.search ?? ''}${opts.hash ?? ''}`,
    width: 1280,
    height: 800,
    settings: {
      enableJavaScriptEvaluation: true,
      suppressInsecureJavaScriptEnvironmentWarning: true,
      disableJavaScriptFileLoading: true,
      disableCSSFileLoading: true,
      navigator: { userAgent: 'glass-test' },
    },
  } as ConstructorParameters<typeof Window>[0]);
  let current = snapshot;
  let count = 0;
  let unchanged = 0;
  const dataFetched: string[] = [];
  const w = window as unknown as Record<string, unknown> & { Date: DateConstructor; setInterval: unknown };
  let scrollY = opts.initialScroll ?? 0;
  const scrolls: number[] = [];
  Object.defineProperty(window, 'scrollY', { get: () => scrollY, configurable: true });
  w.scrollTo = (_x: number, y: number) => {
    scrollY = y;
    scrolls.push(y);
  };
  const fetched: string[] = [];
  const posted: Array<{ url: string; headers: Record<string, string>; body: string }> = [];
  const presenceCalls: string[] = [];
  let queuedShow: { id: string; hash: string } | null = null;
  w.fetch = async (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => {
    if (init?.method === 'POST' && typeof url === 'string' && url.startsWith('/api/presence?')) {
      presenceCalls.push(url);
      const show = queuedShow;
      queuedShow = null;
      return { ok: true, status: 200, json: async () => ({ ok: true, show }) };
    }
    if (init?.method === 'POST') {
      const req = { url, headers: init.headers ?? {}, body: init.body ?? '' };
      posted.push(req);
      const res = opts.post ? await opts.post(url, req) : { status: 404, body: { reason: 'not found' } };
      return { ok: res.status >= 200 && res.status < 300, status: res.status, json: async () => res.body };
    }
    if (typeof url === 'string' && (url.startsWith('/report/') || /^\/decision\/[^/]+\/files\//.test(url))) {
      fetched.push(url);
      const file = opts.files?.[url];
      return {
        ok: file !== undefined,
        status: file !== undefined ? 200 : 404,
        headers: { get: (name: string) => (name.toLowerCase() === 'x-lobstah-token' && url.endsWith('/meta') && file !== undefined ? (opts.reportToken ?? null) : null) },
        text: async () => file ?? 'not found',
        json: async () => JSON.parse(file ?? 'null'),
      };
    }
    const json = (status: number, body: unknown, headers: Record<string, string> = {}) => ({
      ok: status >= 200 && status < 300,
      status,
      headers: { get: (name: string) => headers[name.toLowerCase()] ?? null },
      json: async () => JSON.parse(JSON.stringify(body)),
    });
    const supplied = opts.get?.(url);
    if (supplied) return json(supplied.status, supplied.body);
    if (typeof url === 'string' && (url.startsWith('/data/decision/') || url.startsWith('/api/checklist?'))) return json(404, { reason: 'Document not found.' });
    if (url === '/data/settings') return opts.settings ? json(200, opts.settings) : json(500, { error: 'no settings' });
    if (typeof url === 'string' && url.startsWith('/data/dispatch/')) {
      dataFetched.push(url);
      const id = decodeURIComponent(url.slice('/data/dispatch/'.length));
      const x = current.dispatches.find((d) => d.id === id);
      return x ? json(200, x) : json(404, { error: 'not found' });
    }
    if (typeof url === 'string' && url.startsWith('/data/older?')) {
      dataFetched.push(url);
      const q = new URLSearchParams(url.slice(url.indexOf('?') + 1));
      return json(200, olderPage(current, q.get('kind') as GlassOlderKind, Number(q.get('offset')), Number(q.get('limit')), opts.now));
    }
    count++;
    if (opts.whole) return json(200, current);
    const p = pollBody(current, opts.now);
    const headers = { etag: `W/"${p.hash}"`, 'x-lobstah-beats': encodeURIComponent(JSON.stringify(p.beats)) };
    if (init?.headers?.['if-none-match'] === headers.etag) {
      unchanged++;
      return json(304, null, headers);
    }
    return json(200, JSON.parse(p.body), headers);
  };
  w.Image = class {
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    set src(_value: string) {
      queueMicrotask(() => this.onload?.());
    }
  };
  const opened: Array<[string, string | undefined, string | undefined]> = [];
  const open = (w.open as (...a: unknown[]) => unknown).bind(window);
  w.open = (url: string, target?: string, features?: string) => {
    if (target !== '_blank') return open(url, target, features);
    opened.push([url, target, features]);
    return null;
  };
  const replaced: string[] = [];
  Object.defineProperty(window.location, 'replace', { value: (url: string) => void replaced.push(url), configurable: true });
  const assigned: string[] = [];
  Object.defineProperty(window.location, 'assign', { value: (url: string) => void assigned.push(url), configurable: true });
  w.Date.now = () => opts.now;
  const intervals = new Map<number, { fn: () => void; ms: number }>();
  let nextId = 1;
  w.setInterval = (fn: () => void, ms: number) => {
    intervals.set(nextId, { fn, ms });
    return nextId++;
  };
  w.clearInterval = (id: number) => {
    intervals.delete(id);
  };
  const stopFeedbackTimers = detachFeedbackTimers(window);
  if (opts.hidden) Object.defineProperty(window.document, 'hidden', { value: true, configurable: true });
  if (opts.prefs) window.localStorage.setItem('spyglass', JSON.stringify(opts.prefs));
  const settle = async () => {
    for (let i = 0; i < 4; i++) {
      await window.happyDOM.waitUntilComplete();
      await new Promise((r) => setTimeout(r, 0));
    }
  };
  if (opts.badge) Object.defineProperty(window.navigator, 'setAppBadge', { value: opts.badge });
  opts.prepare?.(window);
  window.document.write(page);
  await settle();
  const call = async (name: string, ...args: unknown[]) => {
    (w[name] as (...a: unknown[]) => unknown)(...args);
    await settle();
  };
  return {
    window,
    document: window.document,
    serve: (d) => {
      current = d;
    },
    fetches: () => count,
    notModified: () => unchanged,
    dataFetches: () => [...dataFetched],
    reportFetches: () => [...fetched],
    opened: () => [...opened],
    replaced: () => [...replaced],
    posts: () => [...posted],
    presence: () => [...presenceCalls],
    queueShow: (show) => {
      queuedShow = show;
    },
    assigned: () => [...assigned],
    intervals: () => [...intervals.values()].map((i) => i.ms),
    hide: async (hidden: boolean) => {
      Object.defineProperty(window.document, 'hidden', { value: hidden, configurable: true });
      window.document.dispatchEvent(new window.Event('visibilitychange'));
      await settle();
    },
    settle,
    poll: async () => {
      if (!intervals.size) throw new Error('the page holds no poll interval');
      for (const { fn } of intervals.values()) fn();
      await settle();
    },
    go: async (hash) => {
      window.location.hash = hash;
      await settle();
    },
    setScroll: (y) => {
      scrollY = y;
    },
    scrolls: () => [...scrolls],
    call,
    $: (sel) => window.document.querySelector(sel) as unknown as Element | null,
    $$: (sel) => [...window.document.querySelectorAll(sel)] as unknown as Element[],
    close: async () => {
      stopFeedbackTimers();
      await window.happyDOM.abort();
      await window.happyDOM.close();
    },
  };
}

export function detachFeedbackTimers(window: Window): () => void {
  const delayed = new Set<ReturnType<typeof setTimeout>>();
  const timeout = window.setTimeout.bind(window);
  const clear = window.clearTimeout.bind(window);
  const w = window as unknown as Record<string, unknown>;
  w.setTimeout = (fn: () => void, ms = 0) => {
    if (ms < 2500) return timeout(fn, ms);
    const id = setTimeout(() => {
      delayed.delete(id);
      fn();
    }, ms);
    delayed.add(id);
    return id;
  };
  w.clearTimeout = (id: ReturnType<typeof setTimeout>) => {
    if (delayed.delete(id)) clearTimeout(id);
    else clear(id);
  };
  return () => {
    for (const id of delayed) clearTimeout(id);
  };
}
