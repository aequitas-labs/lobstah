import * as fs from 'node:fs';
import * as path from 'node:path';
import { uniqueTempPath, atomicRenameSync, lobstahHome, laneDirs } from './paths.js';
import { readWorktreeLock, lockIsLive } from './worktrees.js';
import { isTrapCatch } from './slots.js';
import type { WorktreeLock } from './worktrees.js';
import type { Config, PoolConfig } from './config.js';
import type { Descriptor, Lane } from './types.js';

export function poolsRoot(): string {
  return path.join(lobstahHome(), 'pools');
}

export function poolDir(pool: string): string {
  return path.join(poolsRoot(), pool);
}

export function poolSlotPath(pool: string, slot: number): string {
  return path.join(poolDir(pool), String(slot));
}

function slotsDir(pool: string): string {
  return path.join(poolDir(pool), '.slots');
}

export function poolSlotOf(p: string): { pool: string; slot: number } | undefined {
  const real = (x: string) => {
    try {
      return fs.realpathSync.native(x);
    } catch {
      return path.resolve(x);
    }
  };
  for (const [rootDir, dir] of [[poolsRoot(), path.resolve(p)], [real(poolsRoot()), real(p)]] as const) {
    const rel = path.relative(rootDir, dir);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) continue;
    const parts = rel.split(/[\\/]/);
    if (parts.length !== 2 || !/^[1-9][0-9]*$/.test(parts[1]!)) continue;
    return { pool: parts[0]!, slot: Number(parts[1]) };
  }
  return undefined;
}

export function poolSlotLabel(pool: string, slot: number): string {
  return `${pool}/${slot}`;
}

export interface PoolSlotMeta {
  readyAt?: string;
  verifiedClaim?: string;
  checkedAt?: string;
  error?: string;
  errorAt?: string;
}

export interface PoolSlotClaim {
  id: string;
  lane: Lane;
  at: string;
}

export interface PoolSlotOut {
  reason: string;
  at: string;
  dispatch?: string;
}

function readJson<T>(file: string): T | undefined {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
  } catch {
    return undefined;
  }
}

function writeJson(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = uniqueTempPath(file);
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2));
  atomicRenameSync(tmp, file);
}

const metaFile = (pool: string, slot: number) => path.join(slotsDir(pool), `${slot}.json`);
const claimFile = (pool: string, slot: number) => path.join(slotsDir(pool), `${slot}.claim.json`);
const outFile = (pool: string, slot: number) => path.join(slotsDir(pool), `${slot}.out.json`);

export function readSlotMeta(pool: string, slot: number): PoolSlotMeta {
  return readJson<PoolSlotMeta>(metaFile(pool, slot)) ?? {};
}

export function writeSlotMeta(pool: string, slot: number, meta: PoolSlotMeta): void {
  writeJson(metaFile(pool, slot), meta);
}

export function readSlotClaim(pool: string, slot: number): PoolSlotClaim | undefined {
  return readJson<PoolSlotClaim>(claimFile(pool, slot));
}

export function writeSlotClaim(pool: string, slot: number, claim: PoolSlotClaim): void {
  writeJson(claimFile(pool, slot), claim);
}

export function readSlotOut(pool: string, slot: number): PoolSlotOut | undefined {
  return readJson<PoolSlotOut>(outFile(pool, slot));
}

export function writeSlotOut(pool: string, slot: number, out: PoolSlotOut): void {
  writeJson(outFile(pool, slot), out);
}

export function clearSlotOut(pool: string, slot: number): void {
  fs.rmSync(outFile(pool, slot), { force: true });
}

export function poolSlotIsOut(ref: string): boolean {
  const m = /^(.+)\/([1-9][0-9]*)$/.exec(ref);
  return m ? readSlotOut(m[1]!, Number(m[2])) !== undefined : false;
}

export type PoolSlotState = 'free' | 'claimed' | 'out' | 'warming' | 'missing';

export interface PoolSlotView {
  slot: number;
  path: string;
  state: PoolSlotState;
  dispatch?: string;
  reason?: string;
  lastClaim?: string;
}

export interface PoolView {
  name: string;
  repo: string;
  size: number;
  overflow: PoolConfig['overflow'];
  free: number;
  slots: PoolSlotView[];
}

function dispatchHolder(dir: string): WorktreeLock | undefined {
  const lock = readWorktreeLock(dir);
  return lock && lock.kind !== 'warm' && lockIsLive(lock) ? lock : undefined;
}

export function poolSlotView(pool: string, slot: number): PoolSlotView {
  const dir = poolSlotPath(pool, slot);
  const lastClaim = readSlotClaim(pool, slot)?.id;
  const base = { slot, path: dir, ...(lastClaim ? { lastClaim } : {}) };
  if (!fs.existsSync(dir)) {
    const meta = readSlotMeta(pool, slot);
    return { ...base, state: 'missing', ...(meta.error ? { reason: meta.error } : {}) };
  }
  const holder = dispatchHolder(dir);
  if (holder) return { ...base, state: 'claimed', dispatch: holder.id };
  const out = readSlotOut(pool, slot);
  if (out) return { ...base, state: 'out', reason: out.reason, ...(out.dispatch ? { dispatch: out.dispatch } : {}) };
  const meta = readSlotMeta(pool, slot);
  if (!meta.readyAt) return { ...base, state: 'warming', ...(meta.error ? { reason: meta.error } : {}) };
  return { ...base, state: 'free' };
}

export function poolView(name: string, pool: PoolConfig): PoolView {
  const slots: PoolSlotView[] = [];
  for (let slot = 1; slot <= pool.size; slot++) slots.push(poolSlotView(name, slot));
  return { name, repo: pool.repo, size: pool.size, overflow: pool.overflow, free: slots.filter((s) => s.state === 'free').length, slots };
}

export function poolViews(cfg: Pick<Config, 'pools'>): PoolView[] {
  return Object.entries(cfg.pools ?? {}).map(([name, pool]) => poolView(name, pool));
}

export function pendingPoolClaims(pool: string): number {
  let n = 0;
  for (const lane of ['work', 'chore'] as Lane[]) {
    const active = laneDirs(lane).active;
    let ids: string[];
    try {
      ids = fs.readdirSync(active).filter((f) => !f.startsWith('.'));
    } catch {
      continue;
    }
    for (const id of ids) {
      const dir = path.join(active, id);
      const d = readJson<Descriptor>(path.join(dir, 'descriptor.json'));
      if (d?.pool !== pool || fs.existsSync(path.join(dir, 'worktree.json'))) continue;
      if (isTrapCatch(id, lane)) continue;
      n++;
    }
  }
  return n;
}

export function poolWaits(d: Descriptor, cfg: Pick<Config, 'pools'>): boolean {
  if (!d.pool || d.for) return false;
  const pool = cfg.pools?.[d.pool];
  if (!pool || pool.overflow !== 'queue') return false;
  return poolView(d.pool, pool).free - pendingPoolClaims(d.pool) <= 0;
}

export interface PoolWarmState {
  fetchedAt?: string;
  finishedAt?: string;
}

const warmStateFile = (pool: string) => path.join(poolDir(pool), '.warm-state.json');
const warmLockFile = (pool: string) => path.join(poolDir(pool), '.warm.lock');

export const POOL_WARM_MAX_MS = 60 * 60_000;

export function readPoolWarmState(pool: string): PoolWarmState {
  return readJson<PoolWarmState>(warmStateFile(pool)) ?? {};
}

export function writePoolWarmState(pool: string, state: PoolWarmState): void {
  writeJson(warmStateFile(pool), state);
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export function poolWarmRunning(pool: string, now = Date.now()): boolean {
  const lock = readJson<{ pid: number; at: string }>(warmLockFile(pool));
  return !!lock && pidAlive(lock.pid) && now - (Date.parse(lock.at) || 0) < POOL_WARM_MAX_MS;
}

export function takePoolWarmLock(pool: string): (() => void) | undefined {
  const file = warmLockFile(pool);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const mine = JSON.stringify({ pid: process.pid, at: new Date().toISOString() });
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      fs.writeFileSync(file, mine, { flag: 'wx' });
      return () => {
        try {
          if (fs.readFileSync(file, 'utf8') === mine) fs.rmSync(file, { force: true });
        } catch {
        }
      };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    }
    if (poolWarmRunning(pool)) return undefined;
    fs.rmSync(file, { force: true });
  }
  return undefined;
}

export const POOL_RETRY_MS = 10 * 60_000;
export const POOL_FETCH_MS = 10 * 60_000;
export const POOL_RECHECK_MS = 5 * 60_000;

export function poolWarmDue(name: string, pool: PoolConfig, now = Date.now()): string | undefined {
  if (poolWarmRunning(name, now)) return undefined;
  const age = (iso: string | undefined) => (iso ? now - (Date.parse(iso) || 0) : Infinity);
  for (let slot = 1; slot <= pool.size; slot++) {
    const view = poolSlotView(name, slot);
    const meta = readSlotMeta(name, slot);
    if ((view.state === 'missing' || view.state === 'warming') && age(meta.errorAt) >= POOL_RETRY_MS) return `slot ${slot} ${view.state}`;
    if (view.state === 'out' && age(meta.checkedAt) >= POOL_RECHECK_MS) return `slot ${slot} out of rotation: re-check`;
    if (view.state === 'free' && view.lastClaim && view.lastClaim !== meta.verifiedClaim) return `slot ${slot} released: check`;
  }
  if (age(readPoolWarmState(name).fetchedAt) >= POOL_FETCH_MS) return 'fetch';
  return undefined;
}
