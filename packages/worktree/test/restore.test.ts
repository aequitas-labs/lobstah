import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import type { RepoConfig } from '@lobstah/core';
import { restoreWorktree } from '../src/index.js';
import { removeTempDir } from '../../../test/temp-dir.js';

let root: string;
let repo: RepoConfig;
const ref = 'refs/lobstah/traps/rebased';

function git(...args: string[]): string {
  return execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd: repo.path, encoding: 'utf8', stdio: 'pipe' }).trim();
}

function commitFile(name: string, content: string): string {
  fs.writeFileSync(path.join(repo.path, name), content);
  git('add', name);
  git('commit', '-qm', name);
  return git('rev-parse', 'HEAD');
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'lobstah-restore-'));
  repo = { path: path.join(root, 'repo with spaces'), trunk: 'main' } as RepoConfig;
  fs.mkdirSync(repo.path);
  git('init', '-q', '-b', 'main');
  commitFile('base.txt', 'base\n');
});

afterEach(() => removeTempDir(root));

describe('restore rewritten branches', () => {
  it('requires every recorded patch, even when the tip patch is present', async () => {
    git('switch', '-c', 'task');
    commitFile('first.txt', 'first\n');
    const recorded = commitFile('last.txt', 'last\n');
    git('update-ref', ref, recorded);
    git('switch', 'main');
    const current = commitFile('new-base.txt', 'new base\n');
    git('branch', '-f', 'task', current);
    git('switch', 'task');
    git('cherry-pick', recorded);
    const rewritten = git('rev-parse', 'HEAD');
    git('switch', 'main');
    const dir = path.join(root, 'trap');
    await expect(restoreWorktree(repo, dir, { branch: 'task', ref })).rejects.toThrow(`at ${rewritten} no longer contains the trap's revision ${recorded}`);
    expect(fs.existsSync(dir)).toBe(false);
    expect(git('rev-parse', ref)).toBe(recorded);
  });

  it('accepts multiple equivalent patches followed by new work', async () => {
    git('switch', '-c', 'task');
    commitFile('first.txt', 'first\n');
    const recorded = commitFile('last.txt', 'last\n');
    git('update-ref', ref, recorded);
    git('switch', 'main');
    commitFile('new-base.txt', 'new base\n');
    git('rebase', 'main', 'task');
    const current = commitFile('later.txt', 'later\n');
    git('switch', 'main');
    const dir = path.join(root, 'trap');
    const restored = await restoreWorktree(repo, dir, { branch: 'task', ref });
    expect(restored.rewrittenRevision).toEqual({ recorded, current });
    expect(git('rev-parse', ref)).toBe(current);
    const readRestoredFile = (name: string): string => fs.readFileSync(path.join(dir, name), 'utf8').replace(/\r\n/g, '\n');
    expect(readRestoredFile('first.txt')).toBe('first\n');
    expect(readRestoredFile('last.txt')).toBe('last\n');
    expect(readRestoredFile('later.txt')).toBe('later\n');
  });

  it('keeps a divergent merge revision whose resolution cannot be proven by cherry', async () => {
    git('switch', '-c', 'side');
    commitFile('side.txt', 'side\n');
    git('switch', '-c', 'task', 'main');
    commitFile('task.txt', 'task\n');
    git('merge', '--no-ff', '-m', 'merge side', 'side');
    const recorded = git('rev-parse', 'HEAD');
    git('update-ref', ref, recorded);
    git('switch', 'main');
    commitFile('new-base.txt', 'new base\n');
    git('rebase', 'main', 'task');
    git('switch', 'main');
    await expect(restoreWorktree(repo, path.join(root, 'trap'), { branch: 'task', ref })).rejects.toThrow(recorded);
    expect(git('rev-parse', ref)).toBe(recorded);
  });
});
