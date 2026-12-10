import { archiveWorktree } from './worktree-archive.js';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import { cleanupModifiedFiles } from './cleanup-worktree.js';
import { commitsOnNoRemote, finishedPrHeadsForBranch, keepReleasedRevision } from './released-worktrees.js';

function git(dir: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 10_000 });
}

export interface WorktreeSafety {
  branch: string;
  modifiedFiles?: number;
  unpushedCommits?: number;
  publishedAsFinishedPrHead?: boolean;
  reason?: string;
}

export function inspectTrapWorktree(dir: string): WorktreeSafety {
  const result: WorktreeSafety = { branch: 'unknown' };
  try {
    result.branch = git(dir, 'symbolic-ref', '--short', 'HEAD').trim();
    const modified = cleanupModifiedFiles(dir);
    result.modifiedFiles = modified;
    let upstream: string | undefined;
    try { upstream = git(dir, 'rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{upstream}').trim(); } catch { }
    const pastUpstream = Number(git(dir, 'rev-list', '--count', 'HEAD', '--not', ...(upstream ? [upstream] : ['--remotes'])).trim());
    if (!Number.isFinite(pastUpstream)) throw new Error('invalid commit count');
    const prHeads = pastUpstream > 0 || !upstream ? finishedPrHeadsForBranch(result.branch) : [];
    const atFinishedPrHead = prHeads.length > 0 && commitsOnNoRemote(dir, prHeads) === 0;
    result.unpushedCommits = atFinishedPrHead ? 0 : pastUpstream;
    if (atFinishedPrHead) result.publishedAsFinishedPrHead = true;
    if (modified > 0) result.reason = `${modified} modified or untracked file(s)`;
    else if (result.unpushedCommits > 0) result.reason = `${result.unpushedCommits} unpushed commit(s)`;
    else if (!upstream && !atFinishedPrHead) result.reason = 'branch has no upstream';
  } catch {
    result.reason = 'cannot verify git status and upstream commits';
  }
  return result;
}

export interface TrapRevision {
  head: string;
  branch?: string;
  gitDir: string;
  ref: string;
  at: string;
}

function canonicalGitDir(dir: string): string {
  const real = fs.realpathSync.native(dir);
  return process.platform === 'win32' ? real.toLowerCase() : real;
}

export function trapRef(trapId: string): string {
  return `refs/lobstah/traps/${trapId}`;
}

export function protectTrapRevision(dir: string, trapId: string, now = Date.now()): TrapRevision | undefined {
  try {
    const head = git(dir, 'rev-parse', '--verify', '-q', 'HEAD^{commit}').trim();
    const gitDir = canonicalGitDir(git(dir, 'rev-parse', '--path-format=absolute', '--git-common-dir').trim());
    let branch: string | undefined;
    try { branch = git(dir, 'symbolic-ref', '--short', '-q', 'HEAD').trim() || undefined; } catch { }
    const ref = trapRef(trapId);
    git(dir, 'update-ref', '-m', `lobstah: trap wt:${trapId}`, ref, head);
    return { head, ...(branch ? { branch } : {}), gitDir, ref, at: new Date(now).toISOString() };
  } catch {
    return undefined;
  }
}

export function protectedRevision(gitDir: string, trapId: string): string | undefined {
  try {
    return execFileSync('git', ['--git-dir', gitDir, 'rev-parse', '--verify', '-q', `${trapRef(trapId)}^{commit}`], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 10_000,
    }).trim() || undefined;
  } catch {
    return undefined;
  }
}

export function gitCommonDir(dir: string): string | undefined {
  try {
    return canonicalGitDir(git(dir, 'rev-parse', '--path-format=absolute', '--git-common-dir').trim());
  } catch {
    return undefined;
  }
}

export function removeGhostWorktree(dir: string): WorktreeSafety & { removed: boolean; revision?: TrapRevision } {
  const safety = inspectTrapWorktree(dir);
  const anchor = path.join(dir, '.lobstah-trap');
  const trapId = anchoredTrapId(anchor);
  const archive = archiveWorktree(dir, trapId ?? path.basename(dir));
  if (!archive.saved) return { ...safety, removed: false, reason: 'cannot save checkout changes; worktree kept' };
  if (safety.reason) return { ...safety, removed: false };
  const revision = trapId !== undefined ? protectTrapRevision(dir, trapId) : undefined;
  if (trapId !== undefined && !revision) return { ...safety, removed: false, reason: 'cannot keep the trap revision under a protected ref' };
  if (!keepReleasedRevision(dir, path.basename(dir))) return { ...safety, removed: false, reason: 'cannot keep its commits under a released ref' };
  let saved: Buffer | undefined;
  try {
    const common = git(dir, 'rev-parse', '--path-format=absolute', '--git-common-dir').trim();
    const own = git(dir, 'rev-parse', '--path-format=absolute', '--git-dir').trim();
    if (common === own) return { ...safety, removed: false, reason: 'not a linked worktree' };
    if (fs.existsSync(anchor)) { saved = fs.readFileSync(anchor); fs.unlinkSync(anchor); }
    git(path.dirname(common), '--git-dir', common, 'worktree', 'remove', '--force', dir);
    return { ...safety, removed: true, ...(revision ? { revision } : {}) };
  } catch {
    if (saved && fs.existsSync(dir)) fs.writeFileSync(anchor, saved);
    return { ...safety, removed: false, reason: 'git worktree remove refused', ...(revision ? { revision } : {}) };
  }
}

function anchoredTrapId(file: string): string | undefined {
  try {
    const id = (JSON.parse(fs.readFileSync(file, 'utf8')) as { trapId?: unknown }).trapId;
    return typeof id === 'string' && /^[a-z0-9-]+$/.test(id) ? id : undefined;
  } catch {
    return undefined;
  }
}
