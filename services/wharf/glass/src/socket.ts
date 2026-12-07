import { PING_TEXT, PONG_TEXT, SOCKET_PING_MS, WHARF_SOCKET_PROTOCOL, decodeFrame } from '../../../../packages/core/src/wharf-socket.js';
import type { ServerSocketMessage } from '../../../../packages/core/src/wharf-socket.js';
import type { MirrorAnswer, MirrorCall, PushedSnapshot } from '../../../../packages/glass-ui/ui/backends/mirror.js';

export const HIDDEN_CLOSE_MS = 60_000;
export const FIRST_RECONNECT_MS = 1_000;
export const LONGEST_RECONNECT_MS = 30_000;
const RECONNECT_JITTER_SHARE = 0.2;

export function reconnectDelayMs(failedAttempts: number, random: () => number = Math.random): number {
  const backoffMs = Math.min(LONGEST_RECONNECT_MS, FIRST_RECONNECT_MS * 2 ** failedAttempts);
  const jitterFactor = 1 - RECONNECT_JITTER_SHARE + 2 * RECONNECT_JITTER_SHARE * random();
  return Math.min(LONGEST_RECONNECT_MS, Math.round(backoffMs * jitterFactor));
}

export interface GlassSocketHandlers {
  live(open: boolean): void;
  refresh(): void;
  snapshot(pushed: PushedSnapshot): void;
}

export interface GlassSocket {
  connect(): void;
  close(): void;
  connected(): boolean;
  call(call: MirrorCall, waitMs: number): Promise<MirrorAnswer | undefined>;
}

const WEBSOCKET_OPEN_READY_STATE = 1;
const CLOSE_NORMAL = 1000;
const leaveItToOncloseWhichSchedulesReconnect = (): void => {};
const pageHidden = (): boolean => typeof document !== 'undefined' && document.hidden;

export function glassSocket(handlers: GlassSocketHandlers): GlassSocket {
  let socket: WebSocket | undefined;
  let stopped = false;
  let cursor: string | undefined;
  let pinger: ReturnType<typeof setInterval> | undefined;
  let hiding: ReturnType<typeof setTimeout> | undefined;
  let reconnecting: ReturnType<typeof setTimeout> | undefined;
  let failedAttempts = 0;
  const waiting = new Map<string, (answer: MirrorAnswer | undefined) => void>();

  const cancelReconnect = () => {
    if (reconnecting !== undefined) clearTimeout(reconnecting);
    reconnecting = undefined;
  };
  const scheduleReconnect = () => {
    if (stopped || socket || reconnecting !== undefined || pageHidden()) return;
    reconnecting = setTimeout(() => {
      reconnecting = undefined;
      connect();
    }, reconnectDelayMs(failedAttempts++));
  };
  const reconnectNow = () => {
    cancelReconnect();
    failedAttempts = 0;
    connect();
  };

  const settle = (id: string, answer: MirrorAnswer | undefined) => {
    const resolve = waiting.get(id);
    waiting.delete(id);
    resolve?.(answer);
  };
  const stopPing = () => {
    if (pinger !== undefined) clearInterval(pinger);
    pinger = undefined;
  };
  const dropped = (current: WebSocket) => {
    if (socket !== current) return;
    socket = undefined;
    stopPing();
    for (const id of [...waiting.keys()]) settle(id, undefined);
    handlers.live(false);
    scheduleReconnect();
  };

  const onText = (text: string) => {
    if (text === PONG_TEXT) return;
    let message: ServerSocketMessage;
    try {
      message = JSON.parse(text) as ServerSocketMessage;
    } catch {
      return;
    }
    if (message.t === 'event') {
      cursor = message.cursor;
      handlers.refresh();
    } else if (message.t === 'hello') cursor = message.cursor;
    else if (message.t === 'result' && message.status !== 202 && waiting.has(message.id)) {
      settle(message.id, { status: message.status, contentType: 'application/json', body: new TextEncoder().encode(JSON.stringify(message.value)) });
    }
  };

  const onBinary = async (data: ArrayBuffer) => {
    const frame = decodeFrame(data);
    if (!frame) return;
    const { header, payload } = frame;
    if (header.t === 'answer') {
      settle(header.id, { status: header.status, contentType: header.contentType, body: payload, ...(header.large ? { large: true as const } : {}) });
      return;
    }
    const json = await new Response(new Blob([payload as BlobPart]).stream().pipeThrough(new DecompressionStream('gzip'))).text();
    handlers.snapshot({ boat: header.boat, name: header.name, at: header.at, etag: header.etag, json });
  };

  function connect(): void {
    if (stopped || socket || typeof WebSocket === 'undefined' || pageHidden()) return;
    const url = new URL('/api/glass/wake', location.href);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    const current = new WebSocket(url, WHARF_SOCKET_PROTOCOL);
    current.binaryType = 'arraybuffer';
    socket = current;
    current.onopen = () => {
      failedAttempts = 0;
      current.send(JSON.stringify(cursor ? { t: 'resume', after: cursor } : { t: 'resume' }));
      handlers.live(true);
      handlers.refresh();
      stopPing();
      pinger = setInterval(() => {
        if (current.readyState === WEBSOCKET_OPEN_READY_STATE) current.send(PING_TEXT);
      }, SOCKET_PING_MS);
    };
    current.onmessage = (e) => {
      if (typeof e.data === 'string') onText(e.data);
      else void onBinary(e.data as ArrayBuffer);
    };
    current.onerror = leaveItToOncloseWhichSchedulesReconnect;
    current.onclose = () => dropped(current);
  }

  const visibility = () => {
    if (hiding !== undefined) clearTimeout(hiding);
    hiding = undefined;
    if (!document.hidden) reconnectNow();
    else {
      cancelReconnect();
      hiding = setTimeout(() => {
        const current = socket;
        if (current && document.hidden) {
          current.close(CLOSE_NORMAL, 'tab hidden');
          dropped(current);
        }
      }, HIDDEN_CLOSE_MS);
    }
  };
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', visibility);
  if (typeof window !== 'undefined') window.addEventListener('online', reconnectNow);

  return {
    connect,
    close() {
      stopped = true;
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', visibility);
      if (typeof window !== 'undefined') window.removeEventListener('online', reconnectNow);
      if (hiding !== undefined) clearTimeout(hiding);
      cancelReconnect();
      const current = socket;
      if (current) {
        current.onopen = current.onmessage = current.onclose = null;
        current.close();
        dropped(current);
      }
    },
    connected: () => socket?.readyState === WEBSOCKET_OPEN_READY_STATE,
    call(call, waitMs) {
      const current = socket;
      if (!current || current.readyState !== WEBSOCKET_OPEN_READY_STATE) return Promise.resolve(undefined);
      return new Promise((resolve) => {
        const timer = setTimeout(() => settle(call.id, undefined), waitMs);
        waiting.set(call.id, (answer) => {
          clearTimeout(timer);
          resolve(answer);
        });
        current.send(JSON.stringify({ t: 'call', ...call }));
      });
    },
  };
}
