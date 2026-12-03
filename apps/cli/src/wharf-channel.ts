import { randomUUID } from 'node:crypto';
import { BackendError, USAGE_EVERY_MS, lobstahVersion, wharfCredential, wharfFor } from '@lobstah/core';
import type { BackendEvent, BackendScope, HostedRefresh, ServerSocketMessage } from '@lobstah/core';
import { WharfSocket } from './wharf-socket.js';

type Scope = Extract<BackendScope, { kind: 'wharf' }>;

export const FALLBACK_READ_MS = 30_000;

export type ChannelTopic = 'dispatches' | 'documents' | 'claim' | 'starts' | 'answers' | 'usage' | `messages:${string}` | `job:${string}`;

export function eventTopics(event: Pick<BackendEvent, 'kind' | 'dispatchId'>): ChannelTopic[] {
  const topics: ChannelTopic[] = [];
  const job = event.dispatchId;
  if (job) topics.push('dispatches');
  if (['queued', 'lease-lost', 'servable'].includes(event.kind)) topics.push('claim');
  if (event.kind === 'trap-start-authorized') topics.push('starts');
  if (['decision', 'report', 'decision-answer', 'decision-withdrawn', 'file-uploaded'].includes(event.kind)) topics.push('documents');
  if (job && event.kind === 'message') topics.push(`messages:${job}`);
  if (job && ['cancelled', 'lease-lost', 'claimed', 'servable', 'unservable'].includes(event.kind)) topics.push(`job:${job}`);
  return topics;
}

export interface ChannelSocket {
  start(): void;
  connected(): boolean;
  command: WharfSocket['command'];
  close(): void;
}

export class WharfChannel {
  private readonly versions = new Map<string, number>();
  private opens = 0;
  private readonly seen = new Map<string, { version: string; at: number }>();
  readonly socket: ChannelSocket;
  constructor(socket: (on: { message: (m: ServerSocketMessage) => void; state: (open: boolean) => void }) => ChannelSocket, private readonly now: () => number = Date.now) {
    this.socket = socket({ message: (m) => this.heard(m), state: (open) => { if (open) this.opens += 1; } });
  }

  connected(): boolean {
    return this.socket.connected();
  }

  due(topic: ChannelTopic, reader: string, everyMs?: number): boolean {
    const key = `${topic}\u0000${reader}`;
    const version = `${this.opens}:${this.versions.get(topic) ?? 0}`;
    const last = this.seen.get(key);
    const now = this.now();
    const age = last ? now - last.at : Infinity;
    const due = !last || last.version !== version || (!this.connected() && age >= FALLBACK_READ_MS) || (everyMs !== undefined && age >= everyMs);
    if (due) this.seen.set(key, { version, at: now });
    return due;
  }

  forget(topic: ChannelTopic, reader: string): void {
    this.seen.delete(`${topic}\u0000${reader}`);
  }

  async command(method: 'GET' | 'POST' | 'PUT', path: string, body: unknown, key: string = randomUUID()): Promise<{ status: number; value: unknown } | undefined> {
    return this.socket.command({ id: key, method, path, body });
  }

  close(): void {
    this.socket.close();
  }

  private heard(message: ServerSocketMessage): void {
    if (message.t === 'event') for (const event of message.events) for (const topic of eventTopics(event)) this.bump(topic);
    if (message.t === 'nudge' && message.read === 'cards/answers') this.bump('answers');
  }

  private bump(topic: ChannelTopic): void {
    this.versions.set(topic, (this.versions.get(topic) ?? 0) + 1);
  }
}

const channels = new Map<string, WharfChannel>();

function channelKey(scope: Scope, credential: string): string {
  return JSON.stringify([scope.location.url, scope.location.account, credential]);
}

export function openChannel(scope: Scope): WharfChannel | undefined {
  let credential: string | undefined;
  try {
    credential = wharfCredential(scope);
  } catch {
    return undefined;
  }
  if (!credential) return undefined;
  const key = channelKey(scope, credential);
  let channel = channels.get(key);
  if (!channel) {
    channel = new WharfChannel(({ message, state }) => new WharfSocket(scope.location, credential!, { client: lobstahVersion(), onMessage: message, onState: state }));
    channel.socket.start();
    channels.set(key, channel);
  }
  return channel;
}

export function adoptChannel(scope: Scope, socket: (on: { message: (m: ServerSocketMessage) => void; state: (open: boolean) => void }) => ChannelSocket): WharfChannel | undefined {
  let credential: string;
  try {
    credential = wharfCredential(scope);
  } catch {
    return undefined;
  }
  const key = credential ? channelKey(scope, credential) : undefined;
  if (!key || channels.has(key)) return undefined;
  const channel = new WharfChannel(socket);
  channels.set(key, channel);
  return channel;
}

export function dropChannel(channel: WharfChannel): void {
  for (const [key, held] of channels) if (held === channel) channels.delete(key);
}

export function channelFor(scope: Scope): WharfChannel | undefined {
  try {
    const credential = wharfCredential(scope);
    return credential ? channels.get(channelKey(scope, credential)) : undefined;
  } catch {
    return undefined;
  }
}

export function hostedRefresh(now: () => number = Date.now): HostedRefresh {
  const unsocketed = new Map<string, number>();
  return {
    due: (scope, part) => {
      if (scope.kind !== 'wharf') return false;
      const channel = channelFor(scope);
      if (channel) return channel.due(part, `hosted:${scope.grounds}`, part === 'usage' ? USAGE_EVERY_MS : undefined);
      const key = `${scope.grounds}\u0000${part}`, last = unsocketed.get(key);
      if (last !== undefined && now() - last < FALLBACK_READ_MS) return false;
      unsocketed.set(key, now());
      return true;
    },
    live: (scope) => scope.kind === 'wharf' && !!channelFor(scope)?.connected(),
    read: async (scope, path) => {
      if (scope.kind !== 'wharf') throw new Error('this grounds uses local files');
      const result = await channelFor(scope)?.command('GET', path, {});
      if (!result) return wharfFor(scope).request(path);
      if (result.status >= 400) throw new BackendError(result.status, String((result.value as { error?: unknown })?.error ?? `wharf answered ${result.status}`));
      return result.value;
    },
  };
}

export function closeChannels(): void {
  for (const channel of channels.values()) channel.close();
  channels.clear();
}

export async function sendCommand(scope: Scope, path: string, body: unknown, key: string = randomUUID()): Promise<unknown> {
  const result = await channelFor(scope)?.command('POST', path, body, key);
  if (result && result.status >= 200 && result.status < 300) return result.value;
  if (result && result.status >= 400 && result.status < 500 && result.status !== 429) {
    throw new BackendError(result.status, String((result.value as { error?: unknown })?.error ?? `wharf answered ${result.status}`));
  }
  return wharfFor(scope).request(path, body, key);
}
