import * as fs from 'node:fs';
import * as path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { worktreesDir } from './disk.js';
import { postNotice } from './notices.js';

export type WorktreeRemoval = { removed: true } | { removed: false; reason: string };

interface LinkedWorktreeDirs {
  commonGitDir: string;
  adminDir: string;
}

const GIT_OUTPUT_LIMIT_BYTES = 256 * 1024 * 1024;

export function worktreeTrashDir(): string {
  return path.join(worktreesDir(), '.trash');
}

function gitOutput(dir: string, args: string[]): string {
  return execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: GIT_OUTPUT_LIMIT_BYTES });
}

type CheckoutKind = { kind: 'linked-worktree'; dirs: LinkedWorktreeDirs } | { kind: 'main-checkout' } | { kind: 'not-a-checkout' };

function comparablePath(dir: string): string {
  const real = fs.realpathSync.native(path.resolve(dir));
  return process.platform === 'win32' ? real.toLowerCase() : real;
}

function checkoutKind(dir: string): CheckoutKind {
  let commonGitDir: string;
  let adminDir: string;
  try {
    const [topLevel = '', common = '', admin = ''] = gitOutput(dir, ['rev-parse', '--path-format=absolute', '--show-toplevel', '--git-common-dir', '--git-dir']).split(/\r?\n/);
    commonGitDir = common;
    adminDir = admin;
    if (!topLevel || !commonGitDir || !adminDir || comparablePath(topLevel) !== comparablePath(dir)) return { kind: 'not-a-checkout' };
    if (comparablePath(commonGitDir) === comparablePath(adminDir)) return { kind: 'main-checkout' };
  } catch {
    return { kind: 'not-a-checkout' };
  }
  return { kind: 'linked-worktree', dirs: { commonGitDir, adminDir } };
}

function trashPath(label: string, now: number): string {
  return path.join(worktreeTrashDir(), `${label.replace(/[^A-Za-z0-9._-]/g, '_')}-${now}`);
}

function moveToTrash(dir: string, label: string, now: number): { trashed: string } | { reason: string } {
  const trashed = trashPath(label, now);
  try {
    fs.mkdirSync(path.dirname(trashed), { recursive: true });
    fs.renameSync(dir, trashed);
    return { trashed };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return { reason: `cannot move it to ${worktreeTrashDir()}${code ? ` (${code})` : ''}` };
  }
}

function forgetLinkedWorktree(linked: LinkedWorktreeDirs): void {
  try {
    fs.rmSync(linked.adminDir, { recursive: true, force: true });
  } catch {
    pruneWorktreeRecords(linked.commonGitDir);
  }
}

function pruneWorktreeRecords(commonGitDir: string): void {
  try {
    execFileSync('git', ['--git-dir', commonGitDir, 'worktree', 'prune'], { stdio: 'ignore' });
  } catch {
  }
}

export function deleteInBackground(target: string): void {
  const [command, args]: [string, string[]] = process.platform === 'win32'
    ? ['cmd.exe', ['/d', '/c', 'rmdir', '/s', '/q', target]]
    : ['rm', ['-rf', target]];
  try {
    const child = spawn(command, args, { detached: true, stdio: 'ignore', windowsHide: true });
    child.on('error', () => {});
    child.unref();
  } catch {
  }
}

export function sweepWorktreeTrash(): number {
  let entries: string[];
  try {
    entries = fs.readdirSync(worktreeTrashDir());
  } catch {
    return 0;
  }
  for (const entry of entries) deleteInBackground(path.join(worktreeTrashDir(), entry));
  return entries.length;
}

export function emptyWorktreeTrash(): void {
  let entries: string[];
  try {
    entries = fs.readdirSync(worktreeTrashDir());
  } catch {
    return;
  }
  for (const entry of entries) {
    try {
      fs.rmSync(path.join(worktreeTrashDir(), entry), { recursive: true, force: true, maxRetries: 3 });
    } catch {
    }
  }
}

function trashFolder(dir: string, label: string, now: number): WorktreeRemoval {
  const moved = moveToTrash(dir, label, now);
  if ('reason' in moved) return { removed: false, reason: moved.reason };
  deleteInBackground(moved.trashed);
  return { removed: true };
}

function removeCheckout(dir: string, label: string, linked: LinkedWorktreeDirs, now: number): WorktreeRemoval {
  if (fs.existsSync(path.join(linked.adminDir, 'locked'))) return { removed: false, reason: 'the worktree is locked' };
  const moved = moveToTrash(dir, label, now);
  if ('reason' in moved) {
    if (fs.existsSync(dir)) repairFailedRemoval(dir, label);
    return { removed: false, reason: moved.reason };
  }
  forgetLinkedWorktree(linked);
  deleteInBackground(moved.trashed);
  return { removed: true };
}

export function removeLinkedWorktree(dir: string, label: string, now = Date.now()): WorktreeRemoval {
  const checkout = checkoutKind(dir);
  if (checkout.kind === 'linked-worktree') return removeCheckout(dir, label, checkout.dirs, now);
  return { removed: false, reason: checkout.kind === 'main-checkout' ? 'not a linked worktree' : 'not a git checkout' };
}

export function removeWorktreeFolder(dir: string, label: string, now = Date.now()): WorktreeRemoval {
  const checkout = checkoutKind(dir);
  if (checkout.kind === 'linked-worktree') return removeCheckout(dir, label, checkout.dirs, now);
  if (checkout.kind === 'main-checkout') return { removed: false, reason: 'not a linked worktree' };
  return trashFolder(dir, label, now);
}

export function deletedTrackedFiles(dir: string): string[] {
  return gitOutput(dir, ['ls-files', '--deleted', '-z']).split('\0').filter(Boolean);
}

function restoreTrackedFiles(dir: string, files: readonly string[]): void {
  execFileSync('git', ['--literal-pathspecs', 'checkout', '--pathspec-from-file=-', '--pathspec-file-nul'], {
    cwd: dir,
    input: files.join('\0'),
    stdio: ['pipe', 'ignore', 'pipe'],
  });
}

export function postTrackedFilesRestored(dir: string, count: number, refId?: string): void {
  postNotice({
    kind: 'worktree-repaired',
    text: `Restored ${count} missing tracked file(s) in ${dir}. Copy back any untracked files it needs, such as .env files.`,
    ...(refId ? { refId } : {}),
  });
}

function repairFailedRemoval(dir: string, label: string): void {
  try {
    const missing = deletedTrackedFiles(dir);
    if (missing.length === 0) return;
    restoreTrackedFiles(dir, missing);
    postTrackedFilesRestored(dir, missing.length, label);
  } catch {
  }
}

function hasTrackedChangesBesides(dir: string, missing: ReadonlySet<string>): boolean {
  const entries = gitOutput(dir, ['status', '--porcelain=v1', '-z', '--untracked-files=no']).split('\0');
  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index]!;
    if (!entry) continue;
    const status = entry.slice(0, 2);
    if (status[0] === 'R' || status[0] === 'C') index++;
    if (status === ' D' && missing.has(entry.slice(3))) continue;
    return true;
  }
  return false;
}

export class WorktreeLostFilesError extends Error {
  constructor(readonly worktree: string, readonly lostFiles: number) {
    super(`worktree lost ${lostFiles} tracked files and has other changes. Check ${worktree} before throwing this trap again.`);
    this.name = 'WorktreeLostFilesError';
  }
}

export function restoreLostTrackedFiles(dir: string): number {
  if (!fs.existsSync(path.join(dir, '.git'))) return 0;
  let missing: string[];
  try {
    missing = deletedTrackedFiles(dir);
  } catch {
    return 0;
  }
  if (missing.length === 0) return 0;
  if (hasTrackedChangesBesides(dir, new Set(missing))) throw new WorktreeLostFilesError(dir, missing.length);
  restoreTrackedFiles(dir, missing);
  return missing.length;
}
