import * as fs from 'node:fs';
import * as path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  acquireWorktreeLock, activeIds, configuredFolderOverlaps, dispatchWorktree, finishedChoreRelease, followUpAncestors,
  keepReleasedRevision, laneDirs, laneRoot, listTraps, mergeEvidence, pendingIds, postNotice, readEvidence, readStatusLog,
  releasedRef, releaseWorktreeLock, reviewDispatchIds, storedDescriptor, worktreePath,
  recordSystemProbe, systemProbeError, SYSTEM_TOOL_PATHS,
} from '@lobstah/core';
import type { Lane } from '@lobstah/core';

const exec = promisify(execFile);
const real = (p: string) => {
  try { return fs.realpathSync.native(p); } catch { return path.resolve(p); }
};
const same = (a: string, b: string) => process.platform === 'win32'
  ? real(a).toLowerCase() === real(b).toLowerCase() : real(a) === real(b);
const inside = (dir: string, candidate: string) => {
  const rel = path.relative(real(dir), real(candidate));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

export type ChoreWorktreeRelease =
  | { outcome: 'removed' }
  | { outcome: 'kept'; reason: string }
  | { outcome: 'retry'; reason: string }
  | { outcome: 'out-of-scope' };

export type WorkingDirectoryLister = () => Promise<readonly string[] | undefined>;

export async function otherProcessWorkingDirectories(log: (message: string) => void = console.error): Promise<readonly string[] | undefined> {
  if (process.platform === 'win32') return [];
  let output: string;
  try {
    output = (await exec(SYSTEM_TOOL_PATHS.lsof, ['-nP', '-d', 'cwd', '-Fpn'], { timeout: 15_000, maxBuffer: 32 * 1024 * 1024, env: { ...process.env, LC_ALL: 'C' } })).stdout;
  } catch (error) {
    const failure = error as { code?: unknown; stdout?: string; stderr?: string };
    const noProcessMatched = failure.code === 1 && !String(failure.stderr ?? '').trim();
    if (!noProcessMatched) {
      recordSystemProbe('worktree-processes', `${SYSTEM_TOOL_PATHS.lsof}: ${systemProbeError(error)}; worktree cleanup skipped`, log);
      return undefined;
    }
    output = String(failure.stdout ?? '');
  }
  recordSystemProbe('worktree-processes', undefined, log);
  const directories: string[] = [];
  let pid = 0;
  for (const line of output.split('\n')) {
    if (/^p\d+$/.test(line)) pid = Number(line.slice(1));
    else if (pid !== process.pid && line.startsWith('n')) directories.push(line.slice(1));
  }
  return directories;
}

function retryDir(): string {
  return path.join(laneRoot('chore'), 'worktree-retry');
}

export function markChoreWorktreeForRelease(id: string): void {
  fs.mkdirSync(retryDir(), { recursive: true });
  fs.writeFileSync(path.join(retryDir(), id), new Date().toISOString());
}

export function choreWorktreesAwaitingRelease(): string[] {
  try { return fs.readdirSync(retryDir()); } catch { return []; }
}

export async function releaseChoreWorktree(
  id: string,
  lane: Lane,
  log: (m: string) => void,
  workingDirectories: WorkingDirectoryLister = () => otherProcessWorkingDirectories(log),
): Promise<ChoreWorktreeRelease> {
  let result: ChoreWorktreeRelease;
  try {
    result = await releaseFinishedChore(id, lane, log, workingDirectories);
  } catch (error) {
    log(`chore worktree: kept ${id} (${error instanceof Error ? error.message : String(error)})`);
    result = { outcome: 'out-of-scope' };
  }
  if (lane !== 'chore') return result;
  if (result.outcome === 'retry') markChoreWorktreeForRelease(id);
  else fs.rmSync(path.join(retryDir(), id), { force: true });
  if (result.outcome === 'kept') {
    postNotice({
      kind: 'chore-worktree-kept',
      text: `Chore ${id.slice(0, 8)} finished, but its worktree was kept: ${result.reason}. Check it with lobstah status ${id}.`,
      refId: id,
      dedupeKey: `chore-worktree-kept-${id}`,
    });
  }
  return result;
}

export async function releaseAwaitingChoreWorktrees(
  log: (m: string) => void,
  workingDirectories: WorkingDirectoryLister = () => otherProcessWorkingDirectories(log),
): Promise<void> {
  let listed: Promise<readonly string[] | undefined> | undefined;
  const listOnce: WorkingDirectoryLister = () => (listed ??= workingDirectories());
  for (const id of choreWorktreesAwaitingRelease()) await releaseChoreWorktree(id, 'chore', log, listOnce);
}

function isReview(id: string, lane: Lane): boolean {
  return storedDescriptor(id, lane)?.readOnly === true || reviewDispatchIds().has(id);
}

function prBranch(id: string, lane: Lane): string | undefined {
  const evidence = readEvidence(id, lane);
  if (evidence.pr?.isCrossRepository) return undefined;
  return storedDescriptor(id, lane)?.pr?.headRefName ?? evidence.pr?.headRefName;
}

async function releaseFinishedChore(
  id: string,
  lane: Lane,
  log: (m: string) => void,
  workingDirectories: WorkingDirectoryLister,
): Promise<ChoreWorktreeRelease> {
  const outOfScope = (reason: string): ChoreWorktreeRelease => { log(`chore worktree: kept ${id} (${reason})`); return { outcome: 'out-of-scope' }; };
  if (lane !== 'chore' || !fs.existsSync(path.join(laneDirs(lane).done, id))) return { outcome: 'out-of-scope' };
  const review = isReview(id, lane);
  const last = readStatusLog(id, lane).at(-1)?.verb;
  if (last !== 'done' && !(review && last === 'failed')) return { outcome: 'out-of-scope' };
  const wt = dispatchWorktree(id, lane);
  if (!fs.existsSync(wt.path)) return { outcome: 'out-of-scope' };
  if (wt.owner !== id || !same(wt.path, worktreePath(id))) return outOfScope('shared or externally managed checkout');
  if (configuredFolderOverlaps(wt.path)) return outOfScope('configured working folder');
  for (const trap of listTraps()) {
    if (typeof trap.worktree === 'string' && inside(wt.path, trap.worktree)) return outOfScope('live trap checkout');
  }
  const lockId = `chore-worktree-${process.pid}-${id}`;
  const holder = acquireWorktreeLock(wt.path, lockId, lane, 'warm');
  if (holder) return outOfScope(`checkout is locked by ${holder.id}`);
  try {
    for (const l of ['work', 'chore'] as Lane[]) {
      for (const other of [...activeIds(l), ...pendingIds(l)]) {
        for (const user of [other, ...followUpAncestors(other, l)]) {
          if (same(dispatchWorktree(user).path, wt.path)) return outOfScope(`in use by ${other}`);
        }
      }
    }
    const directories = await workingDirectories();
    if (directories === undefined) return retry(id, log, 'cannot list running processes');
    if (directories.some((dir) => inside(wt.path, dir))) return retry(id, log, 'a process is still running in it');
    const git = async (...args: string[]) => (await exec('git', args, { cwd: wt.path, timeout: 60_000 })).stdout.trim();
    if (await git('status', '--porcelain', '--untracked-files=all')) return kept(id, log, 'it has uncommitted or untracked changes');
    const unpublished = await unpublishedWork(git, review ? undefined : prBranch(id, lane));
    if (unpublished) {
      const release = finishedChoreRelease(id, lane);
      if (!release) return kept(id, log, unpublished);
      log(`chore worktree: ${id} ${unpublished}; released as ${release}, commits kept under ${releasedRef(id)}`);
    }
    const common = await git('rev-parse', '--path-format=absolute', '--git-common-dir');
    const own = await git('rev-parse', '--path-format=absolute', '--git-dir');
    if (same(common, own)) return outOfScope('not a linked worktree');
    if (!keepReleasedRevision(wt.path, id)) return kept(id, log, `its commits could not be kept under ${releasedRef(id)}`);
    if (inside(wt.path, process.cwd())) process.chdir(path.dirname(common));
    try {
      await exec('git', ['--git-dir', common, 'worktree', 'remove', wt.path]);
    } catch (error) {
      return kept(id, log, `git refused to remove it (${error instanceof Error ? error.message.split('\n')[0] : String(error)})`);
    }
    await exec('git', ['--git-dir', common, 'worktree', 'prune']).catch(() => undefined);
    const at = new Date().toISOString();
    mergeEvidence(id, lane, { worktreeFreed: at });
    postNotice({
      kind: 'worktree-released',
      text: `Chore ${id.slice(0, 8)} finished, so its worktree was removed. Its branch is kept.`,
      refId: id,
      quiet: true,
    });
    log(`chore worktree: removed ${id}; records and branch kept`);
    return { outcome: 'removed' };
  } finally {
    releaseWorktreeLock(wt.path, lockId);
  }
}

async function unpublishedWork(git: (...args: string[]) => Promise<string>, branch: string | undefined): Promise<string | undefined> {
  if (!branch) {
    const count = await git('rev-list', '--count', 'HEAD', '--not', '--remotes');
    return count === '0' ? undefined : `${count} commit(s) are on no remote branch`;
  }
  try {
    await git('fetch', '--quiet', 'origin', `+refs/heads/${branch}:refs/remotes/origin/${branch}`);
  } catch {
    return `origin/${branch} could not be fetched`;
  }
  const head = await git('rev-parse', 'HEAD');
  try {
    await git('merge-base', '--is-ancestor', head, `refs/remotes/origin/${branch}`);
    return undefined;
  } catch {
    return `its last commit ${head.slice(0, 8)} is not on origin/${branch}`;
  }
}

function kept(id: string, log: (m: string) => void, reason: string): ChoreWorktreeRelease {
  log(`chore worktree: kept ${id} (${reason})`);
  return { outcome: 'kept', reason };
}

function retry(id: string, log: (m: string) => void, reason: string): ChoreWorktreeRelease {
  log(`chore worktree: ${id} waits for the next pass (${reason})`);
  return { outcome: 'retry', reason };
}
