import * as fs from 'node:fs';
import * as path from 'node:path';
import { atomicRenameSync, lobstahHome, uniqueTempPath } from './paths.js';

export interface MirrorStatus {
  wharf: string;
  id?: string;
  boat?: string;
  lastPutAt?: string;
  etag?: string;
  bytes?: number;
  watchedUntil?: string;
  connected?: boolean;
  glass?: string;
  calls: number;
  lastCallAt?: string;
  error?: string;
  at: string;
}

export const MIRROR_FRESH_MS = 90_000;

export function mirrorStatusPath(): string {
  return path.join(lobstahHome(), 'wharf-mirror.json');
}

export function readMirrorStatus(): MirrorStatus | undefined {
  try {
    const value = JSON.parse(fs.readFileSync(mirrorStatusPath(), 'utf8')) as MirrorStatus;
    return value && typeof value.wharf === 'string' ? value : undefined;
  } catch {
    return undefined;
  }
}

export function writeMirrorStatus(status: MirrorStatus): void {
  const file = mirrorStatusPath(), tmp = uniqueTempPath(file);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(tmp, `${JSON.stringify(status, null, 2)}\n`);
  atomicRenameSync(tmp, file);
}

export function mirrorFreshness(status: MirrorStatus | undefined, now = Date.now()): 'fresh' | 'stale' | 'never' {
  if (!status?.at) return 'never';
  return status.connected && now - Date.parse(status.at) <= MIRROR_FRESH_MS ? 'fresh' : 'stale';
}
