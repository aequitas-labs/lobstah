import * as fs from 'node:fs';
import * as path from 'node:path';
import { uniqueTempPath, atomicRenameSync, lobstahHome } from './paths.js';

export const GB = 1024 ** 3;

export function worktreesDir(): string {
  return path.join(lobstahHome(), 'worktrees');
}

export type FreeBytesReader = (dir: string) => number;

export const statfsFreeBytes: FreeBytesReader = (dir) => {
  const s = fs.statfsSync(dir);
  return Number(s.bavail) * Number(s.bsize);
};

export function formatGB(bytes: number): string {
  return `${(bytes / GB).toFixed(1).replace(/\.0$/, '')} GB`;
}

export interface DiskHold {
  since: string;
  checkedAt: string;
  lastNoticedAt?: string;
  freeBytes: number;
  needBytes: number;
  dir: string;
}

export function holdPath(): string {
  return path.join(lobstahHome(), 'hold.json');
}

export function readHold(): DiskHold | undefined {
  try {
    return JSON.parse(fs.readFileSync(holdPath(), 'utf8')) as DiskHold;
  } catch {
    return undefined;
  }
}

export function writeHold(hold: DiskHold): void {
  const tmp = uniqueTempPath(holdPath());
  fs.writeFileSync(tmp, JSON.stringify(hold, null, 2));
  atomicRenameSync(tmp, holdPath());
}

export function clearHold(): void {
  fs.rmSync(holdPath(), { force: true });
}

export function holdReason(hold: Pick<DiskHold, 'freeBytes' | 'needBytes'>): string {
  return `held: ${formatGB(hold.freeBytes)} free, needs ${formatGB(hold.needBytes)}`;
}

export function cullStampPath(): string {
  return path.join(lobstahHome(), 'cull-pass.json');
}

export function lastCullPassAt(): number | undefined {
  try {
    const at = (JSON.parse(fs.readFileSync(cullStampPath(), 'utf8')) as { at?: string }).at;
    const ms = at ? Date.parse(at) : NaN;
    return Number.isFinite(ms) ? ms : undefined;
  } catch {
    return undefined;
  }
}

export function stampCullPass(now: number): void {
  fs.writeFileSync(cullStampPath(), JSON.stringify({ at: new Date(now).toISOString() }));
}
