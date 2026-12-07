import * as http from 'node:http';
import { randomUUID } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import {
  ANSWER_INLINE_MAX_BYTES,
  MIRROR_HELM_RENEW_MS,
  BackendError,
  WharfBackend,
  displayGrounds,
  encodeFrame,
  liveHelms,
  loadConfig,
  lobstahVersion,
  mirrorReadAllowed,
  mirrorWriteAllowed,
  postNotice,
  readMirrorStatus,
  standDownHelm,
  storageGrounds,
  wharfCredential,
  writeMirrorStatus,
} from '@lobstah/core';
import type { BackendScope, ClientSocketMessage, CommandMessage, Config, MirrorStatus, ServerSocketMessage, WharfAttentionList, WharfMirrorCall } from '@lobstah/core';
import { glassPort } from './glass-lifecycle.js';
import { adoptChannel, dropChannel } from './wharf-channel.js';
import { WharfSocket } from './wharf-socket.js';
import { ownAttentionList, writeOtherBoats } from './wharf-attention.js';
import { localGrounds, slackThreadSynced, slackThreadsToSync } from './slack-threads.js';
import type { SlackThreadSync } from './slack-threads.js';

export const MIRROR_WATCHED_READ_MS = 2_000;
export const MIRROR_IDLE_READ_MS = 30_000;
export const MIRROR_STALE_NOTICE_MS = 10 * 60_000;
const MIRROR_ANSWER_MAX_BYTES = 25 * 1024 * 1024;
export { MIRROR_HELM_RENEW_MS } from '@lobstah/core';

export interface LocalGlassResponse {
  status: number;
  contentType: string;
  body: Buffer;
  etag?: string;
}

export interface LocalGlass {
  get(path: string, etag?: string): Promise<LocalGlassResponse>;
  request(kind: string, payload: unknown, token: string): Promise<LocalGlassResponse>;
}

export type MirrorWharf = Pick<WharfBackend, 'takeMirrorCall' | 'answerMirrorCall' | 'mirrorFile'> & Partial<Pick<WharfBackend, 'updateMirrorRequest'>> & { glass?: string };

export interface MirrorSlackThreads {
  grounds(): string[];
  pending(): SlackThreadSync[];
  synced(sync: SlackThreadSync): void;
}

export interface MirrorChannel {
  connected(): boolean;
  send(message: ClientSocketMessage): boolean;
  sendFrame(frame: Uint8Array): boolean;
  command?(command: Omit<CommandMessage, 't'>): Promise<{ status: number; value: unknown } | undefined>;
}

export interface MirrorHelm {
  live(): Array<{ session: string; grounds: string }>;
  displaced(session: string, by: string, grounds: string): void;
}

export interface WharfMirrorOptions {
  wharf: string;
  backend: MirrorWharf;
  channel: MirrorChannel;
  glass: LocalGlass;
  now?: () => number;
  log?: (message: string) => void;
  writeStatus?: (status: MirrorStatus) => void;
  glassPort?: number;
  slackThreads?: MirrorSlackThreads;
  helm?: MirrorHelm;
}

export class WharfMirror {
  private localEtag?: string;
  private snapshotJson?: string;
  private token?: string;
  private sentEtag?: string;
  private watched = false;
  private status: MirrorStatus;
  private attention?: Array<Record<string, unknown>>;
  private attentionSent?: string;
  private groundsSent?: string;
  private queue: Promise<void> = Promise.resolve();
  private readonly handled = new Set<string>();
  private healthyAt: number;
  private staleNoticed = false;
  private retryMs = MIRROR_WATCHED_READ_MS;
  private helmAt = -Infinity;
  private helmSent?: string;
  private helmRenewal: Promise<void> = Promise.resolve();
  constructor(private options: WharfMirrorOptions) {
    const prior = readMirrorStatus();
    const same = prior?.wharf === options.wharf ? prior : undefined;
    this.status = { wharf: options.wharf, id: same?.id ?? randomUUID(), calls: 0, at: new Date(this.now()).toISOString(), ...(same?.boat ? { boat: same.boat } : {}), ...(same?.glass ? { glass: same.glass } : {}) };
    if (options.backend.glass) this.status.glass = options.backend.glass;
    this.healthyAt = this.now();
  }
  private now(): number {
    return (this.options.now ?? Date.now)();
  }
  get watching(): boolean {
    return this.watched;
  }
  async onWatch(on: boolean): Promise<void> {
    this.watched = on;
    if (on) {
      this.sentEtag = undefined;
      await this.read();
    } else this.writeStatus();
  }
  async onReconnect(): Promise<void> {
    this.sentEtag = undefined;
    this.attentionSent = undefined;
    this.groundsSent = undefined;
    this.sendGroundsIfChanged();
    await this.helmRenewal.catch(() => {});
    this.helmSent = undefined;
    await this.keepHelmSeat().catch((error: unknown) => this.fail(error));
  }
  onError(error: Error): void {
    this.sentEtag = undefined;
    this.fail(error);
    this.writeStatus();
  }
  onCall(call: WharfMirrorCall): Promise<void> {
    if (this.handled.has(call.id)) return this.queue;
    this.handled.add(call.id);
    if (this.handled.size > 1000) this.handled.delete(this.handled.values().next().value!);
    if ('write' in call && call.write.kind === 'run-pair-request') return this.carryOut(call);
    this.queue = this.queue.then(() => this.carryOut(call)).catch((error) => this.fail(error));
    return this.queue;
  }
  onAttention(boats: WharfAttentionList[]): void {
    writeOtherBoats({ wharf: this.options.wharf, at: new Date(this.now()).toISOString(), boats: boats.map((b) => ({ ...b, attention: b.attention ?? [] })) });
  }
  async read(): Promise<number> {
    let failed = false;
    try {
      await this.readSnapshot();
      this.sendSnapshotIfDue();
      this.sendAttentionIfChanged();
      this.sendGroundsIfChanged();
      await this.syncSlackThreads();
      await this.keepHelmSeat();
      if (this.options.channel.connected()) {
        delete this.status.error;
        this.healthyAt = this.now();
        this.staleNoticed = false;
      }
      this.retryMs = MIRROR_WATCHED_READ_MS;
    } catch (error) {
      failed = true;
      this.fail(error);
    }
    if (!this.staleNoticed && this.now() - this.healthyAt >= MIRROR_STALE_NOTICE_MS) {
      postNotice({ kind: 'wharf-mirror-stale', refId: this.options.wharf,
        text: `Wharf mirror ${this.options.wharf} has been unavailable for 10 minutes. The hosted glass may be out of date. Run lobstah wharf whoami to check the connection.` });
      this.staleNoticed = true;
    }
    this.writeStatus();
    if (failed) {
      const delay = this.retryMs;
      this.retryMs = Math.min(this.retryMs * 2, MIRROR_IDLE_READ_MS);
      return delay;
    }
    return this.watched ? MIRROR_WATCHED_READ_MS : MIRROR_IDLE_READ_MS;
  }
  private fail(error: unknown): void {
    const reason = error instanceof Error ? error.message : String(error);
    if (this.status.error !== reason) this.options.log?.(`wharf mirror: ${reason}`);
    this.status.error = reason;
  }
  private writeStatus(): void {
    this.status.at = new Date(this.now()).toISOString();
    this.status.connected = this.options.channel.connected();
    if (this.watched) this.status.watchedUntil = new Date(this.now() + MIRROR_IDLE_READ_MS).toISOString();
    else delete this.status.watchedUntil;
    (this.options.writeStatus ?? writeMirrorStatus)(this.status);
  }
  private async readSnapshot(): Promise<void> {
    const r = await this.options.glass.get('/data', this.localEtag);
    if (r.status === 304) return;
    if (r.status !== 200) throw new Error(`the local glass answered /data with ${r.status}`);
    const snapshot = JSON.parse(r.body.toString('utf8')) as Record<string, unknown>;
    if (Array.isArray(snapshot.attention)) this.attention = ownAttentionList(snapshot.attention);
    if (typeof snapshot.focusToken === 'string') this.token = snapshot.focusToken;
    delete snapshot.focusToken;
    if (this.options.glassPort) snapshot.mirror = { port: this.options.glassPort, id: this.status.id };
    this.snapshotJson = JSON.stringify(snapshot);
    this.localEtag = r.etag;
  }
  private sendSnapshotIfDue(): void {
    if (!this.watched || this.snapshotJson === undefined) return;
    if (this.sentEtag !== undefined && this.sentEtag === this.localEtag) return;
    const gzip = gzipSync(this.snapshotJson);
    const at = new Date(this.now()).toISOString();
    const frame = encodeFrame({ t: 'snapshot', boat: this.status.boat ?? '', name: '', at, etag: this.localEtag ?? '' }, gzip);
    if (!this.options.channel.sendFrame(frame)) return;
    this.sentEtag = this.localEtag ?? '';
    Object.assign(this.status, { lastPutAt: at, etag: this.localEtag ?? '', bytes: gzip.byteLength });
  }
  private sendAttentionIfChanged(): void {
    if (!this.attention) return;
    const json = JSON.stringify(this.attention);
    if (json === this.attentionSent) return;
    if (this.options.channel.send({ t: 'attention', attention: this.attention })) this.attentionSent = json;
  }
  private sendGroundsIfChanged(): void {
    const threads = this.options.slackThreads;
    if (!threads || !this.options.channel.connected()) return;
    const grounds = threads.grounds();
    const json = JSON.stringify(grounds);
    if (json === this.groundsSent) return;
    if (this.options.channel.send({ t: 'grounds', grounds })) this.groundsSent = json;
  }
  private async syncSlackThreads(): Promise<void> {
    const threads = this.options.slackThreads, update = this.options.backend.updateMirrorRequest?.bind(this.options.backend);
    if (!threads || !update || !this.options.channel.connected()) return;
    for (const sync of threads.pending()) {
      try {
        if (sync.updated) await update(sync.request, { updated: sync.seq, dispatches: sync.dispatches });
        else await update(sync.request, { state: 'delivered' });
      } catch (error) {
        const wharfEndedRequest = error instanceof BackendError && [403, 404, 409].includes(error.status);
        if (!wharfEndedRequest) throw error;
      }
      threads.synced(sync);
    }
  }
  private keepHelmSeat(): Promise<void> {
    this.helmRenewal = this.helmRenewal.catch(() => {}).then(() => this.renewHelmSeat());
    return this.helmRenewal;
  }
  private async renewHelmSeat(): Promise<void> {
    const helm = this.options.helm, channel = this.options.channel;
    if (!helm || !channel.command || !channel.connected()) return;
    const live = helm.live();
    const sent = JSON.stringify(live);
    if (!live.length || (sent === this.helmSent && this.now() - this.helmAt < MIRROR_HELM_RENEW_MS)) return;
    for (const seat of live) {
      const result = await channel.command({ id: randomUUID(), method: 'POST', path: 'helm/take', body: { session: seat.session, grounds: seat.grounds, mirror: true } });
      const socketDropped = !result;
      if (socketDropped) return;
      if (result.status === 409) {
        const holder = (result.value as { holder?: { session?: unknown } } | null)?.holder?.session;
        helm.displaced(seat.session, typeof holder === 'string' ? holder : 'another helm', seat.grounds);
      } else if (result.status >= 400) throw new Error(`helm seat: ${(result.value as { error?: unknown } | null)?.error ?? result.status}`);
    }
    this.helmAt = this.now();
    this.helmSent = sent;
  }
  private async carryOut(call: WharfMirrorCall): Promise<void> {
    let answer: LocalGlassResponse;
    try {
      answer = await this.run(call);
    } catch (error) {
      answer = refusal(502, `The boat could not carry this out: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (answer.body.byteLength > MIRROR_ANSWER_MAX_BYTES) answer = refusal(502, 'The boat’s answer is too large to relay.');
    const frame = encodeFrame({ t: 'answer', id: call.id, status: answer.status, contentType: answer.contentType }, answer.body);
    if (answer.body.byteLength > ANSWER_INLINE_MAX_BYTES || !this.options.channel.sendFrame(frame)) {
      try {
        await this.options.backend.takeMirrorCall(call.id);
      } catch (error) {
        const takenAlreadyOrExpired = error instanceof BackendError && (error.status === 409 || error.status === 410);
        if (takenAlreadyOrExpired) return;
        throw error;
      }
      await this.options.backend.answerMirrorCall(call.id, answer.status, answer.contentType, answer.body);
    }
    this.status.calls += 1;
    this.status.lastCallAt = new Date(this.now()).toISOString();
    this.writeStatus();
  }
  private async run(call: WharfMirrorCall): Promise<LocalGlassResponse> {
    if ('read' in call) {
      if (!mirrorReadAllowed(call.read)) return refusal(403, 'This boat does not relay that read.');
      return this.options.glass.get(call.read);
    }
    if (!mirrorWriteAllowed(call.write.kind)) return refusal(403, 'This boat does not relay that request.');
    if (!this.token) await this.readSnapshot().catch(() => undefined);
    if (!this.token) return refusal(503, 'The boat has not read its glass yet; try again.');
    let payload = call.write.payload;
    if (call.files?.length) {
      const files = [];
      for (const id of call.files) {
        const file = await this.options.backend.mirrorFile(id);
        files.push({ name: file.name, data: Buffer.from(file.bytes).toString('base64') });
      }
      payload = { ...(payload as Record<string, unknown>), files };
    }
    return this.options.glass.request(call.write.kind, payload, this.token);
  }
}

function refusal(status: number, reason: string): LocalGlassResponse {
  return { status, contentType: 'application/json', body: Buffer.from(JSON.stringify({ ok: false, reason })) };
}

export function loopbackGlass(port: number): LocalGlass {
  const host = `127.0.0.1:${port}`;
  const send = (method: 'GET' | 'POST', path: string, headers: Record<string, string>, body?: string, timeout = 30_000): Promise<LocalGlassResponse> =>
    new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port, method, path, headers: { Host: host, ...headers }, timeout }, (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > MIRROR_ANSWER_MAX_BYTES) return void req.destroy(new Error('the local glass answer is too large'));
          chunks.push(chunk);
        });
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 502,
            contentType: String(res.headers['content-type'] ?? 'application/octet-stream'),
            body: Buffer.concat(chunks),
            ...(typeof res.headers.etag === 'string' ? { etag: res.headers.etag } : {}),
          }),
        );
        res.on('error', reject);
      });
      req.on('timeout', () => req.destroy(new Error('the local glass did not answer')));
      req.on('error', reject);
      req.end(body);
    });
  return {
    get: (path, etag) => send('GET', path, etag ? { 'If-None-Match': etag } : {}),
    request: (kind, payload, token) =>
      send('POST', '/requests', { Origin: `http://${host}`, 'Content-Type': 'application/json', 'X-Lobstah-Token': token, 'X-Lobstah-Relay': 'wharf' }, JSON.stringify({ kind, payload }), kind === 'run-pair-request' ? 125_000 : 30_000),
  };
}

export function mirrorScope(config: Config, wharf: string): Extract<BackendScope, { kind: 'wharf' }> {
  const location = config.wharves?.[wharf];
  if (!location) throw new Error(`no wharf ${wharf} in [wharves]`);
  return { kind: 'wharf', wharf, location, grounds: `mirror:${wharf}`, repos: [] };
}

export function localHelms(config: Config, now = Date.now()): Array<{ session: string; grounds: string }> {
  const local = new Set(localGrounds(config));
  const seats = new Map<string, string>();
  for (const h of liveHelms(config.helm.ttlSecs * 1000, now).sort((a, b) => Date.parse(b.signedOnAt) - Date.parse(a.signedOnAt))) {
    const grounds = displayGrounds(h.grounds, config);
    if (local.has(grounds) && !seats.has(grounds)) seats.set(grounds, h.sessionId);
  }
  return [...seats].map(([grounds, session]) => ({ session, grounds }));
}

export async function takeMirrorSeat(config: Config, session: string, grounds: string, take: boolean, backend?: Pick<WharfBackend, 'request'>): Promise<'taken' | 'pending' | undefined> {
  const wharf = config.glass.mirror;
  if (!wharf || !localGrounds(config).includes(grounds)) return undefined;
  const scope = mirrorScope(config, wharf);
  try {
    await (backend ?? new WharfBackend(scope.location, () => wharfCredential(scope))).request('helm/take', { session, grounds, mirror: true, take }, randomUUID());
    return 'taken';
  } catch (error) {
    if (error instanceof BackendError && error.status === 409) throw new Error(error.message);
    return 'pending';
  }
}

export function startWharfMirror(config: Config, log: (message: string) => void = console.log): { stop: () => void } | undefined {
  const wharf = config.glass.mirror;
  if (!wharf) return undefined;
  const scope = mirrorScope(config, wharf);
  const credential = (): string => wharfCredential(scope);
  const port = glassPort();
  let mirror: WharfMirror | undefined;
  const connect = (channel?: { message: (m: ServerSocketMessage) => void; state: (open: boolean) => void }) => new WharfSocket(scope.location, credential, {
    client: lobstahVersion(),
    onState: (open) => {
      channel?.state(open);
      if (open) void mirror?.onReconnect();
    },
    onError: (error) => mirror?.onError(error),
    onMessage: (message) => {
      channel?.message(message);
      if (!mirror) return;
      if (message.t === 'watch') void mirror.onWatch(message.on);
      else if (message.t === 'call') void mirror.onCall(message.call);
      else if (message.t === 'attention') mirror.onAttention(message.boats);
      else if (message.t === 'error') mirror.onError(new Error(message.reason));
    },
  });
  let lent: WharfSocket | undefined;
  const channel = adoptChannel(scope, (on) => (lent = connect(on)));
  const socket = lent ?? connect();
  const slackThreads: MirrorSlackThreads = {
    grounds: () => localGrounds(loadConfig()),
    pending: () => slackThreadsToSync(loadConfig(), wharf),
    synced: slackThreadSynced,
  };
  const helm: MirrorHelm = { live: () => localHelms(loadConfig()), displaced: (session, by, grounds) => void standDownHelm(session, by, storageGrounds(grounds, loadConfig())) };
  mirror = new WharfMirror({ wharf, backend: new WharfBackend(scope.location, credential), channel: socket, glass: loopbackGlass(port), glassPort: port, log, slackThreads, helm });
  socket.start();
  let stopped = false;
  let sleeping: ReturnType<typeof setTimeout> | undefined;
  void (async () => {
    while (!stopped) {
      const delay = await mirror!.read();
      await new Promise<void>((resolve) => { sleeping = setTimeout(resolve, delay); });
    }
  })();
  return {
    stop: () => {
      stopped = true;
      if (sleeping) clearTimeout(sleeping);
      if (channel) dropChannel(channel);
      socket.close();
    },
  };
}
