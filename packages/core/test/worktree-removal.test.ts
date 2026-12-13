import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  WorktreeLostFilesError,
  removeLinkedWorktree,
  restoreLostTrackedFiles,
  sweepWorktreeTrash,
  worktreeTrashDir,
} from '../src/worktree-removal.js';
import { removeGhostWorktree } from '../src/worktree-safety.js';
import { listNotices } from '../src/notices.js';
import { worktreesDir } from '../src/disk.js';
import { removeTempDir } from '../../../test/temp-dir.js';

const TRACKED_FILES = ['README.md', 'apps/web/[id].tsx', 'packages/lib/index.ts', 'zz-last.txt'];

let home: string;
let repo: string;
let worktree: string;
let savedPath: string | undefined;

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
}

function presentTrackedFiles(dir: string): string[] {
  return TRACKED_FILES.filter((file) => fs.existsSync(path.join(dir, file)));
}

function expectWholeOrGone(dir: string): void {
  if (!fs.existsSync(dir)) return;
  expect(presentTrackedFiles(dir)).toEqual(TRACKED_FILES);
}

function registeredWorktrees(): string[] {
  return git(repo, 'worktree', 'list', '--porcelain').split('\n').filter((line) => line.startsWith('worktree ')).map((line) => line.slice('worktree '.length));
}

function installSlowWorktreeRemove(): void {
  const realGit = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  const bin = path.join(home, 'slow-git-bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'git'), [
    '#!/bin/sh',
    'for arg in "$@"; do',
    '  if [ "$arg" = "remove" ]; then',
    `    rm -f "${path.join(worktree, 'README.md')}"`,
    '    sleep 30',
    '  fi',
    'done',
    `exec "${realGit}" "$@"`,
    '',
  ].join('\n'), { mode: 0o755 });
  savedPath = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${process.env.PATH ?? ''}`;
}

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'lobstah-removal-'));
  process.env.LOBSTAH_HOME = home;
  const origin = path.join(home, 'origin.git');
  repo = path.join(home, 'repo');
  fs.mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  for (const file of TRACKED_FILES) {
    fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    fs.writeFileSync(path.join(repo, file), file);
  }
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'init');
  git(home, 'clone', '-q', '--bare', repo, origin);
  git(repo, 'remote', 'add', 'origin', origin);
  git(repo, 'fetch', '-q', 'origin');
  worktree = path.join(worktreesDir(), 'soak-abc123');
  git(repo, 'worktree', 'add', '-q', '-b', 'lobstah/soak-abc123', worktree, 'origin/main');
});

afterEach(() => {
  if (savedPath !== undefined) process.env.PATH = savedPath;
  savedPath = undefined;
  removeTempDir(home);
  delete process.env.LOBSTAH_HOME;
});

describe('removeLinkedWorktree', () => {
  it('takes the whole checkout away in one step and clears git’s record of it', () => {
    expect(removeLinkedWorktree(worktree, 'soak-abc123')).toEqual({ removed: true });
    expect(fs.existsSync(worktree)).toBe(false);
    expect(registeredWorktrees().map((dir) => path.basename(dir))).not.toContain('soak-abc123');
    const again = path.join(worktreesDir(), 'soak-again');
    git(repo, 'worktree', 'add', '-q', again, 'lobstah/soak-abc123');
    expect(presentTrackedFiles(again)).toEqual(TRACKED_FILES);
  });

  it('keeps a locked worktree', () => {
    git(repo, 'worktree', 'lock', worktree);
    expect(removeLinkedWorktree(worktree, 'soak-abc123')).toEqual({ removed: false, reason: 'the worktree is locked' });
    expectWholeOrGone(worktree);
    expect(fs.existsSync(worktree)).toBe(true);
  });

  it('restores missing tracked files and posts a notice when the checkout cannot be moved', () => {
    fs.rmSync(path.join(worktree, 'apps'), { recursive: true });
    fs.rmSync(path.join(worktree, 'README.md'));
    fs.writeFileSync(worktreeTrashDir(), 'not a folder');
    const removal = removeLinkedWorktree(worktree, 'soak-abc123');
    expect(removal.removed).toBe(false);
    expect(removal.removed ? '' : removal.reason).toMatch(/^cannot move it to /);
    expect(presentTrackedFiles(worktree)).toEqual(TRACKED_FILES);
    const notice = listNotices(Number.MAX_SAFE_INTEGER).find((n) => n.kind === 'worktree-repaired');
    expect(notice?.text).toBe(`Restored 2 missing tracked file(s) in ${worktree}. Copy back any untracked files it needs, such as .env files.`);
    expect(notice?.refId).toBe('soak-abc123');
  });
});

describe('removeGhostWorktree', () => {
  it.skipIf(process.platform === 'win32')('never leaves a partial checkout when git would outlast its timeout', () => {
    fs.writeFileSync(path.join(worktree, '.lobstah-trap'), JSON.stringify({ trapId: 'abc123', createdBy: 'soak' }));
    installSlowWorktreeRemove();
    const started = Date.now();
    const removal = removeGhostWorktree(worktree);
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(removal.removed).toBe(true);
    expectWholeOrGone(worktree);
    expect(fs.existsSync(worktree)).toBe(false);
    expect(registeredWorktrees().map((dir) => path.basename(dir))).not.toContain('soak-abc123');
  });

  it('keeps the checkout whole when the move fails', () => {
    fs.writeFileSync(path.join(worktree, '.lobstah-trap'), JSON.stringify({ trapId: 'abc123', createdBy: 'soak' }));
    fs.writeFileSync(worktreeTrashDir(), 'not a folder');
    const removal = removeGhostWorktree(worktree);
    expect(removal.removed).toBe(false);
    expect(removal.reason).toMatch(/^cannot move it to /);
    expectWholeOrGone(worktree);
    expect(fs.existsSync(path.join(worktree, '.lobstah-trap'))).toBe(true);
  });
});

describe('sweepWorktreeTrash', () => {
  it('deletes what an earlier removal left in the trash', async () => {
    const leftover = path.join(worktreeTrashDir(), 'soak-old-1', 'node_modules', 'pkg');
    fs.mkdirSync(leftover, { recursive: true });
    fs.writeFileSync(path.join(leftover, 'index.js'), 'x');
    expect(sweepWorktreeTrash()).toBe(1);
    await vi.waitFor(() => expect(fs.readdirSync(worktreeTrashDir())).toEqual([]), { timeout: 10_000, interval: 50 });
  });
});

describe('restoreLostTrackedFiles', () => {
  it('restores tracked files when nothing else changed', () => {
    fs.rmSync(path.join(worktree, 'apps'), { recursive: true });
    fs.rmSync(path.join(worktree, 'README.md'));
    fs.writeFileSync(path.join(worktree, 'scratch.txt'), 'untracked');
    expect(restoreLostTrackedFiles(worktree)).toBe(2);
    expect(presentTrackedFiles(worktree)).toEqual(TRACKED_FILES);
  });

  it('refuses when the checkout has other changes', () => {
    fs.rmSync(path.join(worktree, 'apps'), { recursive: true });
    fs.rmSync(path.join(worktree, 'README.md'));
    fs.writeFileSync(path.join(worktree, 'zz-last.txt'), 'edited');
    expect(() => restoreLostTrackedFiles(worktree)).toThrow(WorktreeLostFilesError);
    expect(() => restoreLostTrackedFiles(worktree)).toThrow(/^worktree lost 2 tracked files and has other changes/);
    expect(presentTrackedFiles(worktree)).toEqual(['packages/lib/index.ts', 'zz-last.txt']);
  });

  it('does nothing in a whole checkout', () => {
    expect(restoreLostTrackedFiles(worktree)).toBe(0);
  });

  it('leaves a folder alone that is not the root of a checkout', () => {
    const insideTheRepo = path.join(repo, 'apps');
    fs.rmSync(path.join(insideTheRepo, 'web', '[id].tsx'));
    expect(restoreLostTrackedFiles(insideTheRepo)).toBe(0);
    expect(fs.existsSync(path.join(insideTheRepo, 'web', '[id].tsx'))).toBe(false);
    expect(restoreLostTrackedFiles(path.join(home, 'no-such-folder'))).toBe(0);
  });
});
