import * as fs from 'node:fs';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import { atomicRenameSync, lobstahHome, uniqueTempPath } from './paths.js';
import { parsePrRef } from './pr.js';
import { readPr, readPrs } from './prs.js';
import type { PrRecord } from './prs.js';
import { readEvidence } from './evidence.js';
import { readStatusLog } from './status.js';
import { storedDescriptor } from './queue.js';
import type { Lane } from './types.js';

export type FinishedChoreRelease = 'chore-pr-merged' | 'chore-pr-closed' | 'chore-no-push';

export type HeadPublication = 'on-remote' | 'finished-pr-head' | 'local-only';

export interface ReleasedRevision {
  worktree: string;
  gitDir: string;
  ref: string;
  head: string;
  releasedAt: string;
}

const SHA = /^[a-f0-9]{40,64}$/i;

function git(dir: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30_000 }).trim();
}

function finishedPrHeads(records: readonly PrRecord[]): string[] {
  const heads = records
    .filter((record) => record.state === 'MERGED' || record.state === 'CLOSED')
    .flatMap((record) => [...(record.observedHeadShas ?? []), record.headSha]);
  return [...new Set(heads.filter((sha): sha is string => typeof sha === 'string' && SHA.test(sha)))];
}

export function finishedPrHeadsForBranch(branch: string | undefined): string[] {
  if (!branch) return [];
  return finishedPrHeads(readPrs().filter((record) => record.headRefName === branch && !record.isCrossRepository));
}

function presentCommits(dir: string, shas: readonly string[]): string[] {
  return shas.filter((sha) => {
    try { return git(dir, 'cat-file', '-t', sha) === 'commit'; } catch { return false; }
  });
}

export function commitsOnNoRemote(dir: string, publishedHeads: readonly string[] = []): number {
  const count = Number(git(dir, 'rev-list', '--count', 'HEAD', '--not', '--remotes', ...presentCommits(dir, publishedHeads)));
  if (!Number.isFinite(count)) throw new Error('invalid commit count');
  return count;
}

export function headPublication(dir: string, publishedHeads: readonly string[] = []): HeadPublication {
  if (commitsOnNoRemote(dir) === 0) return 'on-remote';
  return publishedHeads.length > 0 && commitsOnNoRemote(dir, publishedHeads) === 0 ? 'finished-pr-head' : 'local-only';
}

function choreRecord(id: string, lane: Lane): PrRecord | { state?: string } | undefined {
  const evidence = readEvidence(id, lane);
  const url = evidence.pr?.url ?? evidence.prUrl ?? storedDescriptor(id, lane)?.pr?.url;
  const ref = url ? parsePrRef(url) : undefined;
  return (ref ? readPr(ref.key) : undefined) ?? evidence.pr;
}

export function finishedChoreRelease(id: string, lane: Lane): FinishedChoreRelease | undefined {
  if (lane !== 'chore' || readStatusLog(id, lane).at(-1)?.verb !== 'done') return undefined;
  const state = choreRecord(id, lane)?.state;
  if (state === 'MERGED') return 'chore-pr-merged';
  if (state === 'CLOSED') return 'chore-pr-closed';
  return (readEvidence(id, lane).pushes ?? []).length === 0 ? 'chore-no-push' : undefined;
}

export function releasedRef(worktreeId: string): string {
  return `refs/lobstah/released/${worktreeId}`;
}

function releasedRevisionsPath(): string {
  return path.join(lobstahHome(), 'released-revisions.json');
}

export function readReleasedRevisions(): ReleasedRevision[] {
  try {
    const list = JSON.parse(fs.readFileSync(releasedRevisionsPath(), 'utf8')) as ReleasedRevision[];
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

function writeReleasedRevisions(list: readonly ReleasedRevision[]): void {
  const file = releasedRevisionsPath();
  if (list.length === 0) {
    fs.rmSync(file, { force: true });
    return;
  }
  const temporary = uniqueTempPath(file);
  fs.writeFileSync(temporary, JSON.stringify(list, null, 2));
  atomicRenameSync(temporary, file);
}

function isGitCheckout(dir: string): boolean {
  try { return git(dir, 'rev-parse', '--is-inside-work-tree') === 'true'; } catch { return false; }
}

export function keepReleasedRevision(dir: string, worktreeId: string, now = Date.now()): boolean {
  if (!isGitCheckout(dir)) return true;
  try {
    if (commitsOnNoRemote(dir) === 0) return true;
    const head = git(dir, 'rev-parse', '--verify', 'HEAD^{commit}');
    const gitDir = git(dir, 'rev-parse', '--path-format=absolute', '--git-common-dir');
    const ref = releasedRef(worktreeId);
    git(dir, 'update-ref', '-m', `lobstah: released worktree ${worktreeId}`, ref, head);
    const releasedAt = new Date(now).toISOString();
    const others = readReleasedRevisions().filter((revision) => revision.gitDir !== gitDir || revision.ref !== ref);
    writeReleasedRevisions([...others, { worktree: worktreeId, gitDir, ref, head, releasedAt }]);
    return true;
  } catch {
    return false;
  }
}

export function expiredReleasedRevisions(now: number, retentionDays: number): ReleasedRevision[] {
  if (retentionDays <= 0) return [];
  const cutoff = now - retentionDays * 86_400_000;
  return readReleasedRevisions().filter((revision) => (Date.parse(revision.releasedAt) || now) < cutoff);
}

export function dropReleasedRevision(revision: ReleasedRevision): void {
  if (fs.existsSync(revision.gitDir)) {
    try {
      execFileSync('git', ['--git-dir', revision.gitDir, 'update-ref', '-d', revision.ref, revision.head], { stdio: 'ignore', timeout: 30_000 });
    } catch {
    }
  }
  writeReleasedRevisions(readReleasedRevisions().filter((other) => other.gitDir !== revision.gitDir || other.ref !== revision.ref));
}
