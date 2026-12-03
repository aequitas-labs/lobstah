import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { atomicRenameSync, lobstahHome, uniqueTempPath } from '@lobstah/core';
import type { PrEvidence } from '@lobstah/core';

export type PrAuthorship = 'person' | 'dispatch' | 'foreign' | 'unknown';

export type AuthoredPr = Pick<PrEvidence, 'author'> & { dispatches?: readonly string[] };

export function prAuthorship(pr: AuthoredPr, viewer: () => string | undefined): PrAuthorship {
  const login = pr.author ? viewer() : undefined;
  if (pr.author && login) return pr.author.toLowerCase() === login.toLowerCase() ? 'person' : 'foreign';
  return pr.dispatches?.length ? 'dispatch' : 'unknown';
}

export function mayAutoWatch(authorship: PrAuthorship): boolean {
  return authorship === 'person' || authorship === 'dispatch';
}

export function mayAutoRepair(authorship: PrAuthorship): boolean {
  return authorship !== 'foreign';
}

const LOGIN_TTL_MS = 24 * 60 * 60 * 1000;
const MISS_TTL_MS = 10 * 60 * 1000;

interface ViewerCache {
  login?: string;
  at: number;
}

const cacheFile = (): string => path.join(lobstahHome(), 'github-viewer.json');

export function githubViewer(
  now = Date.now(),
  lookup: () => string | undefined = () => {
    const res = spawnSync('gh', ['api', 'user', '--jq', '.login'], { encoding: 'utf8', timeout: 30_000, windowsHide: true });
    return res.status === 0 ? res.stdout.trim() || undefined : undefined;
  },
): string | undefined {
  try {
    const cached = JSON.parse(fs.readFileSync(cacheFile(), 'utf8')) as ViewerCache;
    if (now - cached.at < (cached.login ? LOGIN_TTL_MS : MISS_TTL_MS)) return cached.login;
  } catch {
  }
  const login = lookup();
  try {
    fs.mkdirSync(lobstahHome(), { recursive: true });
    const tmp = uniqueTempPath(cacheFile());
    fs.writeFileSync(tmp, JSON.stringify({ ...(login ? { login } : {}), at: now } satisfies ViewerCache));
    atomicRenameSync(tmp, cacheFile());
  } catch {
  }
  return login;
}
