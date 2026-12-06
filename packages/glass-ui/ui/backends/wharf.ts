import type { GlassSnapshot } from '@lobstah/core';
import type { GlassBackend, GlassCapabilities } from '../backend.js';
import type { GlassRead, GlassVerdict, GlassWrite } from '../answers.js';
import { decisionOf, dispatchDetail, reportOf, wharfFileUrl, wharfSnapshot } from '../wharf-snapshot.js';
import type { DispatchView, WharfDetail, WharfDocument, WharfGlass } from '../wharf-model.js';
import { viewerDevice } from '../../../core/src/viewer-device.js';

export const WHARF_CAPABILITIES: GlassCapabilities = {
  tabs: ['deck', 'helm', 'dispatches', 'traps', 'boats', 'reviews', 'reports'],
  actions: new Set(['thread-message', 'message-helm', 'cancel', 'review-dismiss', 'review-mute', 'review-unmute', 'attention-ack']),
  daemon: false,
};

export interface WharfBackend extends GlassBackend {
  account(): WharfGlass | undefined;
}

const WRITES_BY_COOKIE = 'wharf-session';

const MARKDOWN_LIMIT = 65536;

export const WAKE_SOCKET_FALLBACK_POLL_MS = 15_000;

export interface WharfBackendOptions {
  onSignedOut?: (status: 401 | 403) => void;
  now?: () => number;
}

interface WharfAnswer<T> {
  ok: boolean;
  status: number;
  body: (T & { error?: string; message?: string }) | undefined;
}

export function createWharfBackend(options: WharfBackendOptions = {}): WharfBackend {
  const now = options.now ?? Date.now;
  let glass: WharfGlass | undefined;
  let jobs: DispatchView[] = [];
  const conversations = new Map<string, import('@lobstah/core').ThreadView>();
  const texts = new Map<string, string>();
  const details = new Map<string, WharfDetail>();

  async function call<T>(path: string, init: RequestInit = {}): Promise<WharfAnswer<T>> {
    const response = await fetch(path, { credentials: 'same-origin', cache: 'no-store', ...init });
    if (response.status === 401 || response.status === 403) options.onSignedOut?.(response.status);
    const text = await response.text();
    let body: WharfAnswer<T>['body'];
    try {
      body = text ? JSON.parse(text) : undefined;
    } catch {
      body = undefined;
    }
    return { ok: response.ok, status: response.status, body };
  }

  async function need<T>(path: string): Promise<T> {
    const answer = await call<T>(path);
    if (!answer.ok || answer.body === undefined) throw new Error(`${path} answered ${answer.status}`);
    return answer.body;
  }

  async function post(path: string, body: unknown): Promise<GlassWrite<GlassVerdict>> {
    const answer = await call<GlassVerdict>(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID() },
      body: JSON.stringify(body),
    });
    const reason = answer.ok ? undefined : (answer.body?.error ?? answer.body?.message ?? `The wharf answered ${answer.status}.`);
    return { ok: answer.ok, status: answer.status, body: answer.ok ? { ok: true } : { ok: false, reason } };
  }

  async function markdown(kind: 'documents' | 'dispatches', id: string, file: { id: string; size: number }): Promise<string> {
    if (file.size > MARKDOWN_LIMIT) throw new Error('Markdown exceeds 64 KiB; download it instead.');
    const response = await fetch(wharfFileUrl(kind, id, file.id), { credentials: 'same-origin', cache: 'no-store' });
    if (!response.ok) throw new Error(`File unavailable (${response.status})`);
    return response.text();
  }

  async function decisionTexts(docs: readonly WharfDocument[]): Promise<void> {
    const unread = docs.filter((d) => d.kind === 'decision' && d.markdown && !texts.has(d.markdown.id));
    await Promise.all(
      unread.map(async (d) => {
        try {
          texts.set(d.markdown!.id, await markdown('documents', d.id, d.markdown!));
        } catch {}
      }),
    );
  }

  async function load(): Promise<GlassSnapshot> {
    const [account, listed] = await Promise.all([need<WharfGlass>('/api/glass'), need<DispatchView[]>('/api/glass/dispatches')]);
    await decisionTexts(account.documents);
    glass = account;
    jobs = listed;
    return wharfSnapshot(account, jobs, now(), texts, WRITES_BY_COOKIE, viewerDevice(globalThis.navigator?.userAgent ?? ''));
  }

  const doc = (key: string): WharfDocument | undefined => glass?.documents.find((d) => d.id === key);
  const missing = <T>(): GlassRead<T> => ({ ok: false, status: 404 });

  return {
    capabilities: WHARF_CAPABILITIES,
    pollMs: WAKE_SOCKET_FALLBACK_POLL_MS,
    account: () => glass,
    async poll() {
      return { kind: 'snapshot', snapshot: await load(), etag: null };
    },
    snapshot: load,
    async dispatch(id) {
      const answer = await call<WharfDetail>(`/api/glass/dispatches/${encodeURIComponent(id)}/detail`);
      if (!answer.ok || !answer.body) return { ok: false, status: answer.status };
      details.set(id, answer.body);
      return { ok: true, status: answer.status, data: dispatchDetail(answer.body) };
    },
    async decision(key) {
      const found = doc(key) ?? (await call<WharfDocument>(`/api/glass/documents/${encodeURIComponent(key)}`)).body;
      if (!found || found.kind !== 'decision' || !found.published) return missing();
      if (found.markdown && !texts.has(found.markdown.id)) await decisionTexts([found]);
      return { ok: true, status: 200, data: decisionOf(found, found.markdown ? texts.get(found.markdown.id) : undefined) };
    },
    older: async () => missing(),
    stats: async () => missing(),
    settings: async () => missing(),
    async thread(id) {
      const answer = await call<import('@lobstah/core').ThreadView>(`/api/glass/threads/${encodeURIComponent(id)}`);
      if (!answer.ok || !answer.body) return { ok: false, status: answer.status };
      conversations.set(id, answer.body);
      return { ok: true, status: answer.status, data: answer.body };
    },
    async request<T extends GlassVerdict>(kind: string, payload: unknown): Promise<GlassWrite<T>> {
      if (
        kind === 'thread-start' ||
        kind === 'thread-post' ||
        kind === 'thread-reopen' ||
        kind === 'thread-seen' ||
        kind === 'thread-notice-dismiss'
      ) {
        const input = (payload ?? {}) as { id?: string; files?: Array<{ name: string; data: string }>; [key: string]: unknown };
        const id = input.id ?? crypto.randomUUID(),
          files: string[] = [];
        for (const file of input.files ?? []) {
          const bytes = Uint8Array.from(atob(file.data), (c) => c.charCodeAt(0));
          const uploaded = await call<{ id: string }>(`/api/glass/threads/${encodeURIComponent(id)}/files`, {
            method: 'POST',
            headers: { 'X-File-Name': file.name, 'Idempotency-Key': crypto.randomUUID() },
            body: bytes,
          });
          if (!uploaded.ok || !uploaded.body)
            return {
              ok: false,
              status: uploaded.status,
              body: { ok: false, reason: uploaded.body?.error ?? 'The attachment could not be sent' } as T,
            };
          files.push(uploaded.body.id);
        }
        const path =
          kind === 'thread-start'
            ? '/api/glass/threads'
            : `/api/glass/threads/${encodeURIComponent(id)}/${kind === 'thread-post' ? 'post' : kind === 'thread-seen' ? 'seen' : kind === 'thread-notice-dismiss' ? 'dismiss-notice' : 'reopen'}`;
        const answer = await call<import('@lobstah/core').ThreadView>(path, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID() },
          body: JSON.stringify({ ...input, id, files }),
        });
        if (!answer.ok || !answer.body)
          return {
            ok: false,
            status: answer.status,
            body: { ok: false, reason: answer.body?.error ?? 'The message could not be sent' } as T,
          };
        conversations.set(id, answer.body);
        const verdict: GlassVerdict = { ok: true };
        Object.assign(verdict, { item: answer.body });
        return { ok: true, status: answer.status, body: verdict as T };
      }
      const p = (payload ?? {}) as { key?: string; option?: string; text?: string; files?: unknown[]; dispatch?: string };
      const documentPath = (key: string | undefined, route: string) => `/api/glass/documents/${encodeURIComponent(key ?? '')}/${route}`;
      if (kind === 'decision-answer') {
        if (p.files?.length) return refused<T>('The wharf takes an option or text; attach files on the boat.');
        return (await post(documentPath(p.key, 'answer'), {
          ...(p.option ? { option: p.option } : {}),
          ...(p.text ? { text: p.text } : {}),
        })) as GlassWrite<T>;
      }
      if (kind === 'decision-viewed' || kind === 'report-viewed') {
        if (doc(p.key ?? '')?.ack) return { ok: true, status: 200, body: { ok: true } as T };
        return (await post(documentPath(p.key, 'ack'), {})) as GlassWrite<T>;
      }
      if (kind === 'message')
        return (await post('/api/glass/requests', {
          id: crypto.randomUUID(),
          kind: 'message',
          dispatch: p.dispatch,
          text: p.text,
        })) as GlassWrite<T>;
      if (kind === 'cancel')
        return (await post(`/api/glass/dispatches/${encodeURIComponent(p.dispatch ?? '')}/cancel`, {})) as GlassWrite<T>;
      if (kind === 'attention-ack') {
        const item = (payload as { items?: Array<{ key?: string; stateHash?: string }> } | undefined)?.items?.[0];
        const key = item?.key ?? '';
        const at = new Date(now()).toISOString();
        const acked = [{ key, stateHash: item?.stateHash ?? '', at, by: 'glass' }];
        const found = doc(key);
        if (found) {
          const done = found.ack ? { ok: true } : (await post(documentPath(key, 'ack'), {})).body;
          return { ok: !!done.ok, status: done.ok ? 200 : 409, body: (done.ok ? { ok: true, acked } : done) as T };
        }
        const job = key.startsWith('work:') ? jobs.find((j) => j.id === key.slice('work:'.length)) : undefined;
        if (!job?.status || item?.stateHash !== `${job.id}:${job.status.at}`)
          return refused<T>('This has changed since the page read it; read it again.');
        const done = await post(`/api/glass/dispatches/${encodeURIComponent(job.id)}/ack`, { at: job.status.at });
        return { ok: done.ok, status: done.status, body: (done.ok ? { ok: true, acked } : done.body) as T };
      }
      if (['review-dismiss', 'review-mute', 'review-unmute'].includes(kind))
        return (await post('/api/glass/requests', { id: crypto.randomUUID(), kind, document: p.key })) as GlassWrite<T>;
      return refused<T>('This is not available on the wharf.');
    },
    focus: async () => refused('Window focus works only in the local glass.'),
    presence: async () => missing(),
    async report(key) {
      if (!glass) await load();
      const found = doc(key);
      if (!found || found.kind !== 'report') return missing();
      return { ok: true, status: 200, data: reportOf(found), token: WRITES_BY_COOKIE };
    },
    async reportText(key) {
      if (!glass) await load();
      const found = doc(key);
      if (!found?.markdown) return missing();
      try {
        return { ok: true, status: 200, data: await markdown('documents', found.id, found.markdown) };
      } catch {
        return { ok: false, status: 502 };
      }
    },
    fileUrl(owner, name) {
      if (owner.kind === 'thread') {
        const file = conversations
          .get(owner.id)
          ?.rounds.flatMap((r) => r.entries.flatMap((e) => ('attachments' in e ? e.attachments : [])))
          .find((a) => a.name === name);
        return file ? `/api/glass/threads/${encodeURIComponent(owner.id)}/files/${encodeURIComponent(file.path)}` : '';
      }

      if (owner.kind === 'trap') return '';
      if (owner.kind === 'dispatch') {
        const file = details.get(owner.id)?.files.find((f) => f.name === name);
        return file ? wharfFileUrl('dispatches', owner.id, file.id) : '';
      }
      const found = doc(owner.key);
      const file = found?.attachments.find((f) => f.name === name);
      return found && file ? wharfFileUrl('documents', found.id, file.id) : '';
    },
  };
}

function refused<T extends GlassVerdict>(reason: string): GlassWrite<T> {
  return { ok: false, status: 400, body: { ok: false, reason } as T };
}
