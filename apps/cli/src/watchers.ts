import * as fs from 'node:fs';
import * as path from 'node:path';
import { uniqueTempPath, atomicRenameSync, lobstahHome, readSessionWatcher } from '@lobstah/core';
import type { SessionWatcher } from '@lobstah/core';
export type { SessionWatcher } from '@lobstah/core';

const HEARTBEAT_MS = 1_500;
const watcherDir = () => path.join(lobstahHome(), 'watchers');
const watcherFile = (sessionId: string) => path.join(watcherDir(), `${encodeURIComponent(sessionId)}.json`);

function liveRegistration(sessionId: string, now = Date.now()): SessionWatcher | undefined {
  return readSessionWatcher(sessionId, now);
}

export function liveWatcher(sessionId: string, kind: SessionWatcher['kind'], trapId?: string, now = Date.now()): SessionWatcher | undefined {
  const w = liveRegistration(sessionId, now);
  return w?.kind === kind && (!trapId || w.trapId === trapId) ? w : undefined;
}

export async function awaitWatcher(
  sessionId: string, kind: SessionWatcher['kind'], graceMs: number, trapId?: string, pollMs = 100,
): Promise<SessionWatcher | undefined> {
  const deadline = Date.now() + Math.max(0, graceMs);
  for (;;) {
    const w = liveWatcher(sessionId, kind, trapId);
    if (w || Date.now() >= deadline) return w;
    await new Promise((resolve) => setTimeout(resolve, Math.min(pollMs, Math.max(1, deadline - Date.now()))));
  }
}

export function alreadyArmed(w: SessionWatcher): string {
  const base = `watcher already armed for session ${w.sessionId} (pid ${w.pid})`;
  return w.kind === 'trap'
    ? `${base} — it is still listening, so leave it running; to end it run \`lobstah soak stop-listener --session ${w.sessionId}\` (never pkill or killall)`
    : base;
}

export function sessionWatcher(sessionId: string, now = Date.now()): SessionWatcher | undefined {
  return liveRegistration(sessionId, now);
}

const pidAlive = (pid: number): boolean => {
  try { process.kill(pid, 0); return true; } catch (err) { return (err as NodeJS.ErrnoException).code === 'EPERM'; }
};

export async function processGone(pid: number, graceMs: number, pollMs = 50): Promise<boolean> {
  const deadline = Date.now() + Math.max(0, graceMs);
  while (pidAlive(pid)) {
    if (Date.now() >= deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
  return true;
}

export async function stopWatcher(
  sessionId: string, kind: SessionWatcher['kind'], graceMs = 3_000, pollMs = 50,
): Promise<{ watcher: SessionWatcher; exited: boolean } | undefined> {
  const w = liveWatcher(sessionId, kind);
  if (!w) return undefined;
  if (w.pid === process.pid) throw new Error('refusing to stop the calling process');
  try {
    process.kill(w.pid, 'SIGTERM');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ESRCH') throw err;
  }
  const deadline = Date.now() + Math.max(0, graceMs);
  const file = watcherFile(sessionId);
  const claimed = () => {
    try { return (JSON.parse(fs.readFileSync(file, 'utf8')) as SessionWatcher).pid === w.pid; } catch { return false; }
  };
  for (;;) {
    if (!claimed()) return { watcher: w, exited: true };
    if (!pidAlive(w.pid)) {
      if (claimed()) fs.rmSync(file, { force: true });
      return { watcher: w, exited: true };
    }
    if (Date.now() >= deadline) return { watcher: w, exited: false };
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
}

export function armWatcher(sessionId: string, kind: SessionWatcher['kind'], trapId?: string): { stop: () => void } {
  fs.mkdirSync(watcherDir(), { recursive: true });
  const file = watcherFile(sessionId);
  const own = (): SessionWatcher => ({ sessionId, kind, pid: process.pid, heartbeatAt: new Date().toISOString(), ...(trapId ? { trapId } : {}) });
  let claimed = false;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      fs.writeFileSync(file, `${JSON.stringify(own())}\n`, { flag: 'wx' });
      claimed = true;
      break;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      const live = liveRegistration(sessionId);
      if (live) throw new Error(alreadyArmed(live));
      try { fs.rmSync(file); } catch { }
    }
  }
  if (!claimed) throw new Error(`could not arm watcher for session ${sessionId}`);
  const ownsFile = () => {
    try { return (JSON.parse(fs.readFileSync(file, 'utf8')) as SessionWatcher).pid === process.pid; }
    catch { return false; }
  };
  const beat = () => {
    if (!ownsFile()) return;
    const tmp = uniqueTempPath(file);
    try { fs.writeFileSync(tmp, `${JSON.stringify(own())}\n`); atomicRenameSync(tmp, file); }
    catch { try { fs.rmSync(tmp, { force: true }); } catch { } }
  };
  const timer = setInterval(beat, HEARTBEAT_MS);
  timer.unref();
  let stopped = false;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    clearInterval(timer);
    if (ownsFile()) fs.rmSync(file, { force: true });
    process.off('exit', stop);
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', terminate);
  };
  const interrupt = () => { stop(); process.exit(130); };
  const terminate = () => { stop(); process.exit(143); };
  process.on('exit', stop);
  process.on('SIGINT', interrupt);
  process.on('SIGTERM', terminate);
  return { stop };
}
