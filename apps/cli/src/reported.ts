import * as fs from 'node:fs';
import * as path from 'node:path';
import { lobstahHome, loadConfig, storageGrounds } from '@lobstah/core';

export const LOOKBACK_MS = 24 * 3600_000;

function cursorFile(name: string): string {
  return path.join(lobstahHome(), 'reported', `${storageGrounds(name, loadConfig())}.json`);
}

export function readCursor(name: string): string | undefined {
  try {
    const parsed = JSON.parse(fs.readFileSync(cursorFile(name), 'utf8')) as { through?: string };
    return typeof parsed.through === 'string' ? parsed.through : undefined;
  } catch {
    return undefined;
  }
}

export function advanceCursor(name: string, through: string): void {
  const file = cursorFile(name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify({ through })}\n`);
}

export function lastReportedAt(name: string): number | undefined {
  try {
    return fs.statSync(cursorFile(name)).mtimeMs;
  } catch {
    return undefined;
  }
}

export function reportedThroughMs(name: string, now: number): number {
  const cursor = readCursor(name);
  return Math.max(cursor ? Date.parse(cursor) || 0 : 0, now - LOOKBACK_MS);
}
