import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { loadConfig } from './config.js';
import { liveHelms } from './helm.js';
import type { HelmRegistration } from './helm.js';
import { answeredAt } from './inbox.js';
import { uniqueTempPath, atomicRenameSync, lobstahHome } from './paths.js';
import { activeIds, pendingIds, storedDescriptor } from './queue.js';
import { questionEntry, readStatusLog } from './status.js';
import type { Lane, StatusEntry } from './types.js';

export interface QuestionRelease {
  key: string;
  stateHash: string;
  releasedAt: string;
  by: string;
}

export interface HeldQuestion {
  key: string;
  stateHash: string;
  id: string;
  lane: Lane;
  repo?: string;
  entry: StatusEntry;
}

const sha = (v: unknown) => createHash('sha1').update(JSON.stringify(v)).digest('hex').slice(0, 16);

export function statusStateHash(verb: string, at: string | undefined): string {
  return sha({ verb, at: at ?? '' });
}

export function releasesDir(): string {
  return path.join(lobstahHome(), 'releases');
}

export function releaseFile(key: string): string {
  return path.join(releasesDir(), `${key.replace(/[^A-Za-z0-9._-]+/g, '_')}.json`);
}

export function readRelease(key: string): QuestionRelease | undefined {
  try {
    const r = JSON.parse(fs.readFileSync(releaseFile(key), 'utf8')) as QuestionRelease;
    return r.key === key ? r : undefined;
  } catch {
    return undefined;
  }
}

export function currentRelease(key: string, stateHash: string): QuestionRelease | undefined {
  const r = readRelease(key);
  return r && r.stateHash === stateHash ? r : undefined;
}

function writeRelease(r: QuestionRelease): void {
  fs.mkdirSync(releasesDir(), { recursive: true });
  const file = releaseFile(r.key);
  const tmp = uniqueTempPath(file);
  fs.writeFileSync(tmp, `${JSON.stringify(r, null, 2)}\n`);
  atomicRenameSync(tmp, file);
}

export function listReleases(): QuestionRelease[] {
  let files: string[];
  try {
    files = fs.readdirSync(releasesDir()).filter((f) => f.endsWith('.json'));
  } catch {
    return [];
  }
  return files.flatMap((f) => {
    try {
      return [JSON.parse(fs.readFileSync(path.join(releasesDir(), f), 'utf8')) as QuestionRelease];
    } catch {
      return [];
    }
  });
}

export function removeRelease(key: string): void {
  fs.rmSync(releaseFile(key), { force: true });
}

const covers = (helm: HelmRegistration, repo: string | undefined) => repo === undefined || helm.repos.includes(repo);

export function holdingHelm(repo: string | undefined, now = Date.now()): HelmRegistration | undefined {
  let ttlMs: number;
  try {
    ttlMs = loadConfig().helm.ttlSecs * 1000;
  } catch {
    return undefined;
  }
  return liveHelms(ttlMs, now).find((h) => covers(h, repo));
}

export function questionHeld(q: Pick<HeldQuestion, 'key' | 'stateHash' | 'repo'>, now = Date.now()): boolean {
  return holdingHelm(q.repo, now) !== undefined && currentRelease(q.key, q.stateHash) === undefined;
}

export function standingQuestion(id: string, lane: Lane): HeldQuestion | undefined {
  const entry = questionEntry(readStatusLog(id, lane));
  if (!entry) return undefined;
  if (answeredAt(id, lane, entry.at) !== undefined) return undefined;
  return {
    key: `${lane}:${id}`,
    stateHash: statusStateHash(entry.verb, entry.at),
    id,
    lane,
    repo: storedDescriptor(id, lane)?.repo,
    entry,
  };
}

export function standingQuestions(): HeldQuestion[] {
  const out: HeldQuestion[] = [];
  for (const lane of ['work', 'chore'] as Lane[]) {
    for (const id of [...pendingIds(lane), ...activeIds(lane)]) {
      const q = standingQuestion(id, lane);
      if (q) out.push(q);
    }
  }
  return out;
}

export function releaseHeldQuestions(helm: HelmRegistration, now = Date.now()): QuestionRelease[] {
  const out: QuestionRelease[] = [];
  for (const q of standingQuestions()) {
    if (!covers(helm, q.repo) || currentRelease(q.key, q.stateHash)) continue;
    const r = { key: q.key, stateHash: q.stateHash, releasedAt: new Date(now).toISOString(), by: helm.sessionId };
    writeRelease(r);
    out.push(r);
  }
  return out;
}
