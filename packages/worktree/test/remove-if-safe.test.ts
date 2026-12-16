import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import { worktreesDir } from '@lobstah/core';
import { removeIfSafe } from '../src/index.js';
import { removeTempDir } from '../../../test/temp-dir.js';

const TRACKED_FILES = ['.claude/settings.json', '.husky/pre-commit', 'patches/core.patch', 'pnpm-lock.yaml', 'apps/web/index.ts'];

let home: string;
let repo: string;
let worktree: string;
let savedPath: string | undefined;

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
}

function installGitKilledMidRemoval(): void {
  const realGit = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  const bin = path.join(home, 'killed-git-bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'git'), [
    '#!/bin/sh',
    'for arg in "$@"; do',
    '  if [ "$arg" = "remove" ]; then',
    `    rm -rf "${path.join(worktree, '.claude')}" "${path.join(worktree, 'patches')}"`,
    '    exit 137',
    '  fi',
    'done',
    `exec "${realGit}" "$@"`,
    '',
  ].join('\n'), { mode: 0o755 });
  savedPath = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${process.env.PATH ?? ''}`;
}

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'lobstah-remove-if-safe-'));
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

describe('removeIfSafe', () => {
  it.skipIf(process.platform === 'win32')('removes the whole checkout in one step even when git would die partway through its own removal', async () => {
    installGitKilledMidRemoval();
    const removal = await removeIfSafe(worktree);
    expect(removal.removed).toBe(true);
    expect(fs.existsSync(worktree)).toBe(false);
    expect(git(repo, 'worktree', 'list', '--porcelain')).not.toContain('soak-abc123');
  });

  it('keeps a locked checkout whole', async () => {
    git(repo, 'worktree', 'lock', worktree);
    const removal = await removeIfSafe(worktree);
    expect(removal).toMatchObject({ removed: false, reason: 'the worktree is locked' });
    expect(TRACKED_FILES.filter((file) => !fs.existsSync(path.join(worktree, file)))).toEqual([]);
  });
});
