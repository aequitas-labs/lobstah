import * as fs from 'node:fs';
import * as path from 'node:path';
import { atomicRenameSync, lobstahHome, uniqueTempPath } from './paths.js';

export interface ReviewHealth {
  lastSearchAt?: string;
  lastPostAt?: string;
}

function healthFile(): string {
  return path.join(lobstahHome(), 'reviews', 'health.json');
}

export function readReviewHealth(): ReviewHealth {
  try {
    const value = JSON.parse(fs.readFileSync(healthFile(), 'utf8')) as ReviewHealth | null;
    return {
      ...(typeof value?.lastSearchAt === 'string' ? { lastSearchAt: value.lastSearchAt } : {}),
      ...(typeof value?.lastPostAt === 'string' ? { lastPostAt: value.lastPostAt } : {}),
    };
  }
  catch { return {}; }
}

export function recordReviewSuccess(operation: 'search' | 'post', now = Date.now()): void {
  try {
    const file = healthFile();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const health = readReviewHealth();
    health[operation === 'search' ? 'lastSearchAt' : 'lastPostAt'] = new Date(now).toISOString();
    const temporary = uniqueTempPath(file);
    fs.writeFileSync(temporary, JSON.stringify(health));
    atomicRenameSync(temporary, file);
  } catch {}
}
