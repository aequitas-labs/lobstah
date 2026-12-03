import * as fs from 'node:fs';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { COMPILED_BINARY } from '@lobstah/core';
import { deliverPending, pendingSubmissions, readSubmissionStatus } from './glass-submissions.js';
import type { SubmissionStatus } from './glass-submissions.js';

export interface SubmissionDelivery {
  kick(): void;
  settled(id: string, waitMs: number): Promise<SubmissionStatus | undefined>;
}

export type DeliveryRunner = (onSettled: (status: SubmissionStatus) => void) => Promise<void>;

function cliEntry(): string[] | undefined {
  if (COMPILED_BINARY) return [];
  const main = fileURLToPath(new URL('./main.js', import.meta.url));
  return fs.existsSync(main) ? [main] : undefined;
}

export const processRunner: DeliveryRunner = (onSettled) => {
  const entry = cliEntry();
  return entry ? deliveryProcess(entry)(onSettled) : deliverPending(onSettled);
};

export function deliveryProcess(entry: readonly string[]): DeliveryRunner {
  return (onSettled) => new Promise((resolve) => {
    const child = spawn(process.execPath, [...entry, 'glass', 'deliver'], { stdio: ['ignore', 'pipe', 'inherit'], env: process.env, windowsHide: true });
    let buffered = '';
    child.stdout!.setEncoding('utf8');
    child.stdout!.on('data', (chunk: string) => {
      buffered += chunk;
      let end: number;
      while ((end = buffered.indexOf('\n')) >= 0) {
        const line = buffered.slice(0, end);
        buffered = buffered.slice(end + 1);
        try {
          onSettled(JSON.parse(line) as SubmissionStatus);
        } catch {
        }
      }
    });
    child.once('error', () => resolve());
    child.once('close', () => resolve());
  });
}

const STALLED_RETRY_BASE_MS = 500;
const STALLED_RETRY_MAX_MS = 30_000;

export function startSubmissionDelivery(opts: { run?: DeliveryRunner; onSettled?: (status: SubmissionStatus) => void } = {}): SubmissionDelivery {
  const run = opts.run ?? processRunner;
  const waiters = new Map<string, Set<(status: SubmissionStatus) => void>>();
  let running = false;
  let recordedDuringPass = false;
  let stalledPassesInARow = 0;
  let settledThisPass = false;
  const told = (status: SubmissionStatus) => {
    settledThisPass = true;
    opts.onSettled?.(status);
    for (const wake of waiters.get(status.id) ?? []) wake(status);
    waiters.delete(status.id);
  };
  const pass = (): void => {
    running = true;
    recordedDuringPass = false;
    settledThisPass = false;
    run(told)
      .catch(() => undefined)
      .then(() => {
        running = false;
        if (recordedDuringPass) return void setTimeout(pass, 0);
        if (pendingSubmissions().length === 0) return void (stalledPassesInARow = 0);
        stalledPassesInARow = settledThisPass ? 0 : stalledPassesInARow + 1;
        setTimeout(pass, Math.min(STALLED_RETRY_MAX_MS, STALLED_RETRY_BASE_MS * 2 ** stalledPassesInARow)).unref?.();
      });
  };
  return {
    kick() {
      if (running) return void (recordedDuringPass = true);
      running = true;
      setImmediate(pass);
    },
    settled(id, waitMs) {
      const now = readSubmissionStatus(id);
      if (!now || now.state !== 'pending' || waitMs <= 0) return Promise.resolve(now);
      return new Promise((resolve) => {
        const wake = (status: SubmissionStatus) => {
          clearTimeout(timer);
          resolve(status);
        };
        const timer = setTimeout(() => {
          waiters.get(id)?.delete(wake);
          resolve(readSubmissionStatus(id));
        }, waitMs);
        timer.unref?.();
        if (!waiters.has(id)) waiters.set(id, new Set());
        waiters.get(id)!.add(wake);
      });
    },
  };
}
