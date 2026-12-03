import * as os from 'node:os';
import * as path from 'node:path';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import type { Lane } from './types.js';

export function uniqueTempPath(file: string): string {
  return `${file}.tmp-${process.pid}-${randomUUID()}`;
}

export function atomicRenameSync(source: fs.PathLike, target: fs.PathLike, deadline = Date.now() + 10_000): void {
  for (;;) {
    try {
      fs.renameSync(source, target);
      return;
    } catch (err) {
      if (!['EPERM', 'EBUSY', 'EACCES'].includes((err as NodeJS.ErrnoException).code ?? '') || Date.now() >= deadline) throw err;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    }
  }
}

export function readDirIfPresent(dir: string): string[] {
  try {
    return fs.readdirSync(dir);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return [];
    throw e;
  }
}

export function lobstahHome(): string {
  const home = process.env.LOBSTAH_HOME;
  if (home !== undefined) return home;
  if (process.env.LOBSTAH_TEST_NO_REAL_HOME === '1') throw new Error('a test reached the real lobstah home: set LOBSTAH_HOME to a temporary directory');
  return path.join(os.homedir(), '.lobstah');
}

export function laneRoot(lane: Lane): string {
  return lane === 'work' ? lobstahHome() : path.join(lobstahHome(), 'chores');
}

export interface LaneDirs {
  queue: string;
  active: string;
  done: string;
  state: string;
  inbox: string;
}

export function laneDirs(lane: Lane): LaneDirs {
  const root = laneRoot(lane);
  return {
    queue: path.join(root, 'queue'),
    active: path.join(root, 'active'),
    done: path.join(root, 'done'),
    state: path.join(root, 'state'),
    inbox: path.join(root, 'inbox'),
  };
}

export function ensureLayout(): void {
  for (const lane of ['work', 'chore'] as Lane[]) {
    for (const dir of Object.values(laneDirs(lane))) fs.mkdirSync(dir, { recursive: true });
  }
  fs.mkdirSync(path.join(lobstahHome(), 'worktrees'), { recursive: true });
  fs.mkdirSync(path.join(lobstahHome(), 'watches'), { recursive: true });
  fs.mkdirSync(path.join(lobstahHome(), 'watchers'), { recursive: true });
  fs.mkdirSync(path.join(lobstahHome(), 'soaking'), { recursive: true });
  fs.mkdirSync(path.join(lobstahHome(), 'helm', '.relieved'), { recursive: true });
}

export function soakingDir(): string {
  return path.join(lobstahHome(), 'soaking');
}

export function statusPath(id: string, lane: Lane): string {
  return path.join(laneDirs(lane).state, `${id}.status`);
}
export function eventsPath(id: string, lane: Lane): string {
  return path.join(laneDirs(lane).state, `${id}.events`);
}
export function activityPath(id: string, lane: Lane): string {
  return path.join(laneDirs(lane).state, `${id}.activity`);
}
export function evidencePath(id: string, lane: Lane): string {
  return path.join(laneDirs(lane).state, `${id}.evidence`);
}
export function executorPath(): string {
  return path.join(lobstahHome(), 'executor.json');
}
