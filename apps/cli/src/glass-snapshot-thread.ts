import * as fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { COMPILED_BINARY } from '@lobstah/core';
import type { GlassOlderKind } from '@lobstah/core';
import type { PollBody } from './glass-poll.js';
import type { SnapshotAsk, SnapshotReply } from './glass-snapshot-worker.js';

export interface SnapshotThread {
  poll(local: boolean): Promise<PollBody>;
  invalidate(): void;
  older(kind: GlassOlderKind, offset: number, limit: number): Promise<string>;
  dispatch(id: string): Promise<string | null>;
  close(): Promise<void>;
}

export const POLL_REUSE_MS = 2000;
export const POLL_REUSE_IDLE_MS = 10_000;
export function pollReuseMs(unchanged: number): number {
  return Math.min(POLL_REUSE_IDLE_MS, POLL_REUSE_MS * 2 ** Math.min(unchanged, 8));
}

export function pollReuse(now: () => number = Date.now) {
  const built = new Map<boolean, { at: number; body: PollBody; unchanged: number }>();
  return {
    reused(local: boolean): PollBody | undefined {
      const last = built.get(local), at = now();
      return last && at - last.at >= 0 && at - last.at < pollReuseMs(last.unchanged) ? last.body : undefined;
    },
    record(local: boolean, body: PollBody): void {
      const before = built.get(local);
      built.set(local, { at: now(), body, unchanged: before?.body.hash === body.hash ? before.unchanged + 1 : 0 });
    },
    clear(): void {
      built.clear();
    },
  };
}

type Ask = SnapshotAsk extends infer A ? (A extends { id: number } ? Omit<A, 'id'> : never) : never;

function workerEntry(): string | URL | undefined {
  if (COMPILED_BINARY) return './glass-snapshot-worker.ts';
  const url = new URL('./glass-snapshot-worker.js', import.meta.url);
  return fs.existsSync(fileURLToPath(url)) ? url : undefined;
}

export function startSnapshotThread(now: () => number = Date.now): SnapshotThread | undefined {
  const entry = workerEntry();
  if (entry === undefined) return undefined;
  let worker: Worker;
  try {
    worker = new Worker(entry);
  } catch {
    return undefined;
  }
  worker.unref();
  let dead: Error | undefined;
  let next = 0;
  const waiting = new Map<number, { resolve: (reply: SnapshotReply) => void; reject: (err: Error) => void }>();
  const inFlight = new Map<boolean, Promise<PollBody>>();
  const reuse = pollReuse(now);
  const fail = (err: Error) => {
    dead ??= err;
    reuse.clear();
    for (const w of waiting.values()) w.reject(err);
    waiting.clear();
    inFlight.clear();
  };
  worker.on('message', (reply: SnapshotReply) => {
    const w = waiting.get(reply.id);
    if (!w) return;
    waiting.delete(reply.id);
    if ('error' in reply) w.reject(new Error(reply.error));
    else w.resolve(reply);
  });
  worker.on('error', fail);
  worker.on('exit', (code) => fail(new Error(`snapshot thread exited (${code})`)));
  const ask = (a: Ask): Promise<SnapshotReply> => {
    if (dead) return Promise.reject(dead);
    const id = ++next;
    return new Promise<SnapshotReply>((resolve, reject) => {
      waiting.set(id, { resolve, reject });
      worker.postMessage({ ...a, id } as SnapshotAsk);
    });
  };
  const json = (reply: SnapshotReply): string | null => ('json' in reply ? reply.json : null);
  return {
    poll(local: boolean): Promise<PollBody> {
      const pending = inFlight.get(local);
      if (pending) return pending;
      const reused = reuse.reused(local);
      if (reused) return Promise.resolve(reused);
      const promise = ask({ want: 'poll', local })
        .then((reply) => {
          if (!('poll' in reply)) throw new Error('snapshot thread answered a poll without a body');
          reuse.record(local, reply.poll);
          return reply.poll;
        })
        .finally(() => inFlight.delete(local));
      inFlight.set(local, promise);
      return promise;
    },
    invalidate: () => reuse.clear(),
    older: (kind, offset, limit) => ask({ want: 'older', kind, offset, limit }).then((reply) => json(reply) ?? '{}'),
    dispatch: (id) => ask({ want: 'dispatch', dispatch: id }).then(json),
    async close(): Promise<void> {
      fail(new Error('snapshot thread closed'));
      await worker.terminate();
    },
  };
}
