import WebSocket from 'ws';
import { PING_TEXT, PONG_TEXT, SOCKET_PING_MS, SOCKET_SILENCE_MS, WHARF_SOCKET_PROTOCOL } from '@lobstah/core';
import type { BackendLocation, ClientSocketMessage, CommandMessage, ServerSocketMessage } from '@lobstah/core';

export const RECONNECT_MIN_MS = 1_000;
export const RECONNECT_MAX_MS = 60_000;
const MAX_PAYLOAD_BYTES = 16 * 1024 * 1024;

export interface WharfSocketOptions {
  kinds?: readonly string[];
  client?: string;
  onMessage?: (message: ServerSocketMessage) => void;
  onState?: (open: boolean) => void;
  onError?: (error: Error) => void;
  after?: string;
  random?: () => number;
}

export interface SocketResult {
  status: number;
  value: unknown;
}

export class WharfSocket {
  private socket?: WebSocket;
  private stopped = false;
  private cursor?: string;
  private retryMs = RECONNECT_MIN_MS;
  private retry?: ReturnType<typeof setTimeout>;
  private pinger?: ReturnType<typeof setInterval>;
  private silence?: ReturnType<typeof setTimeout>;
  private pending = false;
  private finish?: () => void;
  private readonly received = new Set<string>();
  private readonly results = new Map<string, (result: SocketResult | undefined) => void>();
  constructor(
    private readonly location: BackendLocation,
    private readonly credential: string | (() => string),
    private readonly options: WharfSocketOptions = {},
  ) {
    this.cursor = options.after;
  }

  start(): void {
    this.connect();
  }

  connected(): boolean {
    return this.socket?.readyState === WebSocket.OPEN;
  }

  send(message: ClientSocketMessage): boolean {
    if (!this.connected()) return false;
    this.socket!.send(JSON.stringify(message));
    return true;
  }

  sendFrame(frame: Uint8Array): boolean {
    if (!this.connected()) return false;
    this.socket!.send(frame);
    return true;
  }

  command(command: Omit<CommandMessage, 't'>, timeoutMs = 10_000): Promise<SocketResult | undefined> {
    if (!this.send({ t: 'command', ...command })) return Promise.resolve(undefined);
    return new Promise((resolve) => {
      const timer = setTimeout(() => settle(undefined), timeoutMs);
      const settle = (result: SocketResult | undefined) => {
        clearTimeout(timer);
        this.results.delete(command.id);
        resolve(result);
      };
      this.results.set(command.id, settle);
    });
  }

  lastCursor(): string | undefined {
    return this.cursor;
  }

  wait(milliseconds: number): Promise<void> {
    this.connect();
    if (this.pending || this.stopped) {
      this.pending = false;
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      const finish = () => {
        clearTimeout(timer);
        this.finish = undefined;
        this.pending = false;
        resolve();
      };
      const timer = setTimeout(finish, milliseconds);
      this.finish = finish;
    });
  }

  heard(kind: string): boolean {
    const had = this.received.has(kind);
    this.received.delete(kind);
    return had;
  }

  close(): void {
    this.stopped = true;
    if (this.retry) clearTimeout(this.retry);
    this.stopTimers();
    this.finish?.();
    this.settleAll();
    this.socket?.terminate();
    this.socket = undefined;
  }

  private settleAll(): void {
    for (const settle of [...this.results.values()]) settle(undefined);
  }

  private connect(): void {
    if (this.stopped || this.socket || this.retry) return;
    const url = new URL(`${this.location.url}/v1/accounts/${encodeURIComponent(this.location.account)}/wake`);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    let credential: string;
    try {
      credential = typeof this.credential === 'function' ? this.credential() : this.credential;
      if (!credential) throw new Error('the wharf boat credential is missing; log in again');
    } catch (error) {
      this.options.onError?.(error instanceof Error ? error : new Error(String(error)));
      this.scheduleReconnect();
      return;
    }
    const socket = new WebSocket(url, WHARF_SOCKET_PROTOCOL, {
      headers: { Authorization: `Bearer ${credential}` },
      followRedirects: false,
      handshakeTimeout: 5000,
      maxPayload: MAX_PAYLOAD_BYTES,
    });
    this.socket = socket;
    let failed = false;
    socket.on('open', () => {
      this.retryMs = RECONNECT_MIN_MS;
      socket.send(JSON.stringify({ t: 'resume', ...(this.cursor ? { after: this.cursor } : {}), ...(this.options.client ? { client: this.options.client } : {}) }));
      this.pinger = setInterval(() => {
        if (socket.readyState === WebSocket.OPEN) socket.send(PING_TEXT);
      }, SOCKET_PING_MS);
      this.heardFromWharf(socket);
      this.options.onState?.(true);
      this.wake();
    });
    socket.on('message', (value, binary) => {
      this.heardFromWharf(socket);
      if (binary) return;
      const text = value.toString();
      if (text === PONG_TEXT) return;
      let message: ServerSocketMessage;
      try {
        message = JSON.parse(text) as ServerSocketMessage;
      } catch {
        return;
      }
      if (message.t === 'event' || message.t === 'hello') this.cursor = message.cursor;
      if (message.t === 'result') this.results.get(message.id)?.(message);
      this.options.onMessage?.(message);
      if (this.options.kinds?.includes(message.t)) {
        this.received.add(message.t);
        this.wake();
      }
    });
    socket.on('error', (error) => {
      failed = true;
      this.options.onError?.(error);
    });
    socket.on('close', (code, reason) => {
      if (this.socket !== socket) return;
      this.socket = undefined;
      this.stopTimers();
      this.settleAll();
      if (!this.stopped && !failed) this.options.onError?.(new Error(`wharf socket closed (${code})${reason.length ? `: ${reason.toString().slice(0, 200)}` : ''}`));
      this.options.onState?.(false);
      this.wake();
      this.scheduleReconnect();
    });
  }

  private heardFromWharf(socket: WebSocket): void {
    if (this.silence) clearTimeout(this.silence);
    this.silence = setTimeout(() => socket.terminate(), SOCKET_SILENCE_MS);
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.retry) return;
    const jitter = 0.5 + (this.options.random ?? Math.random)();
    const delay = Math.min(this.retryMs * jitter, RECONNECT_MAX_MS);
    this.retryMs = Math.min(this.retryMs * 2, RECONNECT_MAX_MS);
    this.retry = setTimeout(() => {
      this.retry = undefined;
      this.connect();
    }, delay);
  }

  private stopTimers(): void {
    if (this.pinger) clearInterval(this.pinger);
    if (this.silence) clearTimeout(this.silence);
    this.pinger = this.silence = undefined;
  }

  private wake(): void {
    this.pending = true;
    this.finish?.();
  }
}
