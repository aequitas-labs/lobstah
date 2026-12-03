import * as fs from 'node:fs';
import * as path from 'node:path';
import { uniqueTempPath, atomicRenameSync, laneDirs, lobstahHome } from './paths.js';
import { readEvidence } from './evidence.js';
import { storedDescriptor } from './queue.js';
import type { Lane } from './types.js';

const LANES: Lane[] = ['work', 'chore'];

export function worktreePath(id: string): string {
  return path.join(lobstahHome(), 'worktrees', id);
}

export interface WorktreeRecord {
  path: string;
  of?: string;
  pool?: string;
}

export interface DispatchWorktree {
  path: string;
  owner: string;
  reused: boolean;
}

function readRecord(file: string): WorktreeRecord | undefined {
  try {
    const r = JSON.parse(fs.readFileSync(file, 'utf8')) as WorktreeRecord;
    return typeof r.path === 'string' ? r : undefined;
  } catch {
    return undefined;
  }
}

function ownerOfPath(p: string): string | undefined {
  const rel = path.relative(path.join(lobstahHome(), 'worktrees'), p);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return undefined;
  return rel.split(/[\\/]/)[0];
}

export function dispatchWorktree(id: string, lane?: Lane): DispatchWorktree {
  for (const l of lane ? [lane] : LANES) {
    const ev = readEvidence(id, l);
    if (ev.worktree) {
      const owner = ev.worktreeOf ?? ownerOfPath(ev.worktree) ?? id;
      return { path: ev.worktree, owner, reused: owner !== id };
    }
    const dirs = laneDirs(l);
    for (const dir of [dirs.active, dirs.done]) {
      const rec = readRecord(path.join(dir, id, 'worktree.json'));
      if (rec) {
        const owner = rec.of ?? ownerOfPath(rec.path) ?? id;
        return { path: rec.path, owner, reused: owner !== id };
      }
    }
  }
  return { path: worktreePath(id), owner: id, reused: false };
}

export function laneOf(id: string): Lane | undefined {
  for (const l of LANES) {
    const d = laneDirs(l);
    if (
      fs.existsSync(path.join(d.queue, `${id}.json`)) ||
      fs.existsSync(path.join(d.active, id)) ||
      fs.existsSync(path.join(d.done, id))
    ) {
      return l;
    }
  }
  return undefined;
}

export function followUpAncestors(id: string, lane?: Lane): string[] {
  const out: string[] = [];
  const seen = new Set([id]);
  let cur = storedDescriptor(id, lane ?? laneOf(id) ?? 'work')?.followUp;
  while (cur && !seen.has(cur)) {
    out.push(cur);
    seen.add(cur);
    cur = storedDescriptor(cur, laneOf(cur) ?? lane ?? 'work')?.followUp;
  }
  return out;
}

export function latestFollowUp(id: string, lane?: Lane): string | undefined {
  const own = lane ?? laneOf(id) ?? 'work';
  const dirs = laneDirs(own);
  const ids = [
    ...listEntries(dirs.queue).filter((entry) => entry.endsWith('.json')).map((entry) => entry.slice(0, -'.json'.length)),
    ...listEntries(dirs.active),
    ...listEntries(dirs.done),
  ];
  return ids
    .filter((candidate) => candidate !== id && followUpAncestors(candidate, own).includes(id))
    .map((candidate) => ({ id: candidate, queuedAt: storedDescriptor(candidate, own)?.queuedAt ?? '' }))
    .sort((a, b) => b.queuedAt.localeCompare(a.queuedAt) || b.id.localeCompare(a.id))[0]?.id;
}

function listEntries(dir: string): string[] {
  try {
    return fs.readdirSync(dir).filter((entry) => !entry.startsWith('.'));
  } catch {
    return [];
  }
}

export function chainWorktree(followUp: string): (DispatchWorktree & { from: string }) | undefined {
  for (const id of [followUp, ...followUpAncestors(followUp)]) {
    const wt = dispatchWorktree(id, laneOf(id));
    if (fs.existsSync(wt.path)) return { ...wt, from: id };
  }
  return undefined;
}

export interface WorktreeLock {
  id: string;
  lane: Lane;
  pid: number;
  at: string;
  kind?: 'warm';
}

export const WARM_LOCK_MAX_MS = 15 * 60_000;

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export function worktreeGitDir(wt: string): string | undefined {
  const dotGit = path.join(wt, '.git');
  try {
    const st = fs.statSync(dotGit);
    if (st.isDirectory()) return dotGit;
    const m = /^gitdir:\s*(.+?)\s*$/m.exec(fs.readFileSync(dotGit, 'utf8'));
    return m ? path.resolve(wt, m[1]!) : undefined;
  } catch {
    return undefined;
  }
}

export function worktreeLockFile(wt: string): string | undefined {
  const gitDir = worktreeGitDir(wt);
  return gitDir ? path.join(gitDir, 'lobstah.lock') : undefined;
}

export function readWorktreeLock(wt: string): WorktreeLock | undefined {
  const file = worktreeLockFile(wt);
  if (!file) return undefined;
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as WorktreeLock;
  } catch {
    return undefined;
  }
}

export function lockIsLive(lock: WorktreeLock): boolean {
  if (lock.kind === 'warm') return processAlive(lock.pid) && Date.now() - (Date.parse(lock.at) || 0) < WARM_LOCK_MAX_MS;
  return fs.existsSync(path.join(laneDirs(lock.lane).active, lock.id));
}

export function worktreeHolder(wt: string): WorktreeLock | undefined {
  const lock = readWorktreeLock(wt);
  return lock && lockIsLive(lock) ? lock : undefined;
}

function removeIfStillTheJudgedLock(file: string, judgedLock: string): void {
  try {
    if (fs.readFileSync(file, 'utf8') === judgedLock) fs.rmSync(file, { force: true });
  } catch {
  }
}

export function acquireWorktreeLock(wt: string, id: string, lane: Lane, kind?: 'warm'): WorktreeLock | undefined {
  const file = worktreeLockFile(wt);
  const mine: WorktreeLock = { id, lane, pid: process.pid, at: new Date().toISOString(), ...(kind ? { kind } : {}) };
  if (!file) return { id: '(no git dir)', lane, pid: 0, at: mine.at };
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      fs.writeFileSync(file, JSON.stringify(mine, null, 2), { flag: 'wx' });
      return undefined;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    }
    let judgedLock: string;
    try {
      judgedLock = fs.readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    let held: WorktreeLock | undefined;
    try {
      held = JSON.parse(judgedLock) as WorktreeLock;
    } catch {
      held = undefined;
    }
    if (held?.id === id) {
      fs.writeFileSync(file, JSON.stringify(mine, null, 2));
      return undefined;
    }
    if (held && lockIsLive(held)) return held;
    removeIfStillTheJudgedLock(file, judgedLock);
  }
  const held = readWorktreeLock(wt);
  return held ?? { id: '(contended)', lane, pid: 0, at: mine.at };
}

export function releaseWorktreeLock(wt: string, id: string): void {
  const file = worktreeLockFile(wt);
  if (!file) return;
  if (readWorktreeLock(wt)?.id === id) fs.rmSync(file, { force: true });
}

export function releaseDispatchLock(dispatchDir: string, id: string): void {
  const rec = readRecord(path.join(dispatchDir, 'worktree.json'));
  if (rec) releaseWorktreeLock(rec.path, id);
}

export interface KeptWorktree {
  id: string;
  reason: string;
  pr?: string;
  at: string;
}

export function keptWorktreesPath(): string {
  return path.join(lobstahHome(), 'release-kept.json');
}

export function readKeptWorktrees(): KeptWorktree[] {
  try {
    const list = JSON.parse(fs.readFileSync(keptWorktreesPath(), 'utf8')) as KeptWorktree[];
    return Array.isArray(list) ? list.filter((k) => fs.existsSync(worktreePath(k.id))) : [];
  } catch {
    return [];
  }
}

export function writeKeptWorktrees(list: KeptWorktree[]): void {
  const file = keptWorktreesPath();
  if (list.length === 0) {
    fs.rmSync(file, { force: true });
    return;
  }
  const tmp = uniqueTempPath(file);
  fs.writeFileSync(tmp, JSON.stringify(list, null, 2));
  atomicRenameSync(tmp, file);
}
