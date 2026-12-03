import { validShowHash } from '../src/glass-diff.js';
import { backend, can } from './backend.js';

export const HIDDEN_HEARTBEAT_MS = 30_000;
const PAGE_ID_SESSION_KEY = 'lobstah-glass-page';
const APPLIED_SHOWS_SESSION_KEY = 'lobstah-glass-shown';
const APPLIED_SHOWS_KEPT = 20;

function newPageId(): string {
  try {
    const known = sessionStorage.getItem(PAGE_ID_SESSION_KEY);
    if (known && /^[A-Za-z0-9_-]{8,64}$/.test(known)) return known;
  } catch {}
  let id = '';
  try {
    id = Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, '0')).join('');
  } catch {
    while (id.length < 24) id += Math.random().toString(36).slice(2);
    id = id.slice(0, 24);
  }
  try {
    sessionStorage.setItem(PAGE_ID_SESSION_KEY, id);
  } catch {}
  return id;
}

let pageId: string | null = null;
const id = (): string => (pageId ??= newPageId());

let appliedShowsInMemory: string[] = [];
function appliedShowIds(): string[] {
  try {
    const list = JSON.parse(sessionStorage.getItem(APPLIED_SHOWS_SESSION_KEY) ?? '[]') as unknown;
    if (Array.isArray(list)) return list.filter((x): x is string => typeof x === 'string');
  } catch {}
  return appliedShowsInMemory;
}
function rememberAppliedShow(showId: string): void {
  appliedShowsInMemory = [...appliedShowIds(), showId].slice(-APPLIED_SHOWS_KEPT);
  try {
    sessionStorage.setItem(APPLIED_SHOWS_SESSION_KEY, JSON.stringify(appliedShowsInMemory));
  } catch {}
}

export function applyShow(show: unknown): boolean {
  if (!show || typeof show !== 'object') return false;
  const { id: showId, hash } = show as { id?: unknown; hash?: unknown };
  if (typeof showId !== 'string' || !showId || !validShowHash(hash)) return false;
  if (appliedShowIds().includes(showId)) return false;
  rememberAppliedShow(showId);
  if (hash === '') return true;
  if (location.pathname !== '/') {
    location.assign(`/${hash}`);
  } else if (location.hash !== hash) {
    location.hash = hash;
  }
  return true;
}

let inflight = false;

export async function sendPresence(): Promise<void> {
  if (inflight || !can('presence')) return;
  inflight = true;
  try {
    const app = !!window.matchMedia?.('(display-mode: standalone)').matches;
    const r = await backend().presence(id(), !document.hidden, app);
    if (!r.ok) return;
    applyShow(r.data?.show);
  } catch {
  } finally {
    inflight = false;
  }
}

export function startPresence(visibleEveryMs?: number): () => void {
  if (!can('presence')) return () => {};
  let timer: ReturnType<typeof setInterval> | null = null;
  let timerMs = 0;
  const sync = () => {
    const want = document.hidden ? HIDDEN_HEARTBEAT_MS : (visibleEveryMs ?? 0);
    if (want === timerMs) return;
    if (timer) clearInterval(timer);
    timer = want ? setInterval(() => void sendPresence(), want) : null;
    timerMs = want;
  };
  const visibility = () => {
    sync();
    void sendPresence();
  };
  const gone = () => {
    try {
      navigator.sendBeacon?.(`/api/presence?page=${id()}&vis=gone`);
    } catch {}
  };
  document.addEventListener('visibilitychange', visibility);
  window.addEventListener('pagehide', gone);
  sync();
  void sendPresence();
  return () => {
    document.removeEventListener('visibilitychange', visibility);
    window.removeEventListener('pagehide', gone);
    if (timer) clearInterval(timer);
    timer = null;
  };
}
