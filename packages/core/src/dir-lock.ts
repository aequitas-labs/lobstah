import fs from 'node:fs';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';

export interface DirLock {
  release(deadline?: number): void;
}

export const LOCK_CEILING_MS = 60 * 60_000;

const OWNER = 'owner';
const TRANSIENT_WINDOWS_DENIALS = ['EPERM', 'EBUSY', 'EACCES', 'ENOTEMPTY'];
const TRANSIENT_DENIAL_RETRY_MS = 2000;

interface Owner {
  pid: number;
  token: string;
  at: string;
}

const pause = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const code = (err: unknown) => (err as NodeJS.ErrnoException).code ?? '';

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return code(err) === 'EPERM';
  }
}

function readOwner(lock: string): Owner | undefined {
  try {
    const o = JSON.parse(fs.readFileSync(path.join(lock, OWNER), 'utf8')) as Owner;
    return typeof o.pid === 'number' && typeof o.token === 'string' ? o : undefined;
  } catch {
    return undefined;
  }
}

function removeLock(dir: string, deadline: number): void {
  for (;;) {
    try {
      fs.rmSync(path.join(dir, OWNER), { force: true });
      fs.rmdirSync(dir);
      return;
    } catch (err) {
      if (code(err) === 'ENOENT') return;
      if (!TRANSIENT_WINDOWS_DENIALS.includes(code(err)) || Date.now() >= deadline) throw err;
      pause(10);
    }
  }
}

function takeOverStaleLock(lock: string, staleMs: number, now: number): void {
  let age: number;
  try {
    age = now - fs.statSync(lock).mtimeMs;
  } catch {
    return;
  }
  if (age <= staleMs) return;
  const owner = readOwner(lock);
  if (owner && age <= LOCK_CEILING_MS && pidAlive(owner.pid)) return;
  const aside = `${lock}.stale-${process.pid}-${randomUUID()}`;
  try {
    fs.renameSync(lock, aside);
  } catch {
    return;
  }
  const changedHandsSinceJudged = readOwner(aside)?.token !== owner?.token;
  if (changedHandsSinceJudged) {
    try {
      fs.renameSync(aside, lock);
      return;
    } catch {
    }
  }
  try {
    removeLock(aside, Date.now() + TRANSIENT_DENIAL_RETRY_MS);
  } catch {
  }
}

type Attempt = { held: DirLock } | { busy: true; error?: Error };

function attempt(lock: string, staleMs: number, now: number): Attempt {
  for (let n = 0; n < 2; n++) {
    try {
      fs.mkdirSync(lock);
    } catch (err) {
      if (TRANSIENT_WINDOWS_DENIALS.includes(code(err))) return { busy: true, error: err as Error };
      if (code(err) !== 'EEXIST') throw err;
      if (n === 0) takeOverStaleLock(lock, staleMs, now);
      continue;
    }
    const mine: Owner = { pid: process.pid, token: randomUUID(), at: new Date().toISOString() };
    try {
      fs.writeFileSync(path.join(lock, OWNER), JSON.stringify(mine));
    } catch (err) {
      try {
        fs.rmdirSync(lock);
      } catch {
      }
      throw err;
    }
    let released = false;
    return {
      held: {
        release(deadline = Date.now() + TRANSIENT_DENIAL_RETRY_MS) {
          if (released) return;
          released = true;
          const takenOverOrAlreadyRemoved = readOwner(lock)?.token !== mine.token;
          if (takenOverOrAlreadyRemoved) return;
          removeLock(lock, deadline);
        },
      },
    };
  }
  return { busy: true };
}

export function tryDirLock(lock: string, opts: { staleMs: number; now?: number }): DirLock | undefined {
  const a = attempt(lock, opts.staleMs, opts.now ?? Date.now());
  return 'held' in a ? a.held : undefined;
}

const LOCK_BUSY = Symbol('lobstah.lockBusy');

export function isLockBusy(err: unknown): boolean {
  return err instanceof Error && (err as Error & { [LOCK_BUSY]?: true })[LOCK_BUSY] === true;
}

export function withDirLock<T>(
  lock: string,
  action: () => T,
  opts: { staleMs: number; waitMs: number; busy: () => Error; pauseMs?: number },
): T {
  const deadline = Date.now() + opts.waitMs;
  let a: Attempt;
  while (!('held' in (a = attempt(lock, opts.staleMs, Date.now())))) {
    if (Date.now() >= deadline) {
      if (a.error) throw a.error;
      throw Object.assign(opts.busy(), { [LOCK_BUSY]: true });
    }
    pause(opts.pauseMs ?? 10);
  }
  try {
    return action();
  } finally {
    a.held.release(deadline);
  }
}
