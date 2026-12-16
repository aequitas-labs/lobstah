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

describe('restore a branch another checkout holds', () => {
  const refusal = (holder: string) => new Error(`branch is held at ${holder}: checkout has uncommitted changes`);
  let recorded: string;
  let holder: string;
  let dir: string;

  function branchOf(checkout: string): string {
    return execFileSync('git', ['branch', '--show-current'], { cwd: checkout, encoding: 'utf8' }).trim();
  }

  beforeEach(() => {
    git('switch', '-qc', 'feat/held');
    recorded = commitFile('work.txt', 'work\n');
    git('update-ref', ref, recorded);
    git('switch', '-q', 'main');
    holder = path.join(root, 'holder');
    git('worktree', 'add', '-q', holder, 'feat/held');
    fs.writeFileSync(path.join(holder, 'unsaved.txt'), 'keep this\n');
    dir = path.join(root, 'trap');
  });

  it('prunes a holder whose folder is gone and restores the branch', async () => {
    fs.rmSync(holder, { recursive: true, force: true });
    const released: string[] = [];
    const restored = await restoreWorktree(repo, dir, { branch: 'feat/held', ref, releaseBranchHolder: (held) => released.push(held) });
    expect(released).toEqual([]);
    expect(restored).toMatchObject({ branch: 'feat/held', createdBranch: false });
    expect(restored.heldBranch).toBeUndefined();
    expect(branchOf(dir)).toBe('feat/held');
  });

  it('starts on a new fallback branch at the recorded revision and leaves the holder alone', async () => {
    const restored = await restoreWorktree(repo, dir, {
      branch: 'feat/held', ref, fallbackBranch: 'lobstah/soak-abc', releaseBranchHolder: (held) => { throw refusal(held); },
    });
    expect(restored).toMatchObject({ branch: 'lobstah/soak-abc', createdBranch: true });
    expect(restored.heldBranch).toMatchObject({ branch: 'feat/held', reason: expect.stringContaining('uncommitted changes') });
    expect(fs.realpathSync.native(restored.heldBranch!.holder)).toBe(fs.realpathSync.native(holder));
    expect(branchOf(dir)).toBe('lobstah/soak-abc');
    expect(git('-C', dir, 'rev-parse', 'HEAD')).toBe(recorded);
    expect(branchOf(holder)).toBe('feat/held');
    expect(fs.readFileSync(path.join(holder, 'unsaved.txt'), 'utf8')).toBe('keep this\n');
  });

  it('fast-forwards a fallback branch that is behind the recorded revision', async () => {
    git('branch', 'lobstah/soak-abc', 'main');
    const restored = await restoreWorktree(repo, dir, {
      branch: 'feat/held', ref, fallbackBranch: 'lobstah/soak-abc', releaseBranchHolder: (held) => { throw refusal(held); },
    });
    expect(restored).toMatchObject({ branch: 'lobstah/soak-abc', createdBranch: false });
    expect(git('rev-parse', 'refs/heads/lobstah/soak-abc')).toBe(recorded);
  });

  it('refuses when the fallback branch has commits the recorded revision lacks', async () => {
    git('switch', '-qc', 'lobstah/soak-abc');
    const own = commitFile('own.txt', 'own\n');
    git('switch', '-q', 'main');
    await expect(restoreWorktree(repo, dir, {
      branch: 'feat/held', ref, fallbackBranch: 'lobstah/soak-abc', releaseBranchHolder: (held) => { throw refusal(held); },
    })).rejects.toThrow('branch is held at');
    expect(fs.existsSync(dir)).toBe(false);
    expect(git('rev-parse', 'refs/heads/lobstah/soak-abc')).toBe(own);
  });

  it('refuses when another checkout holds the fallback branch too', async () => {
    git('worktree', 'add', '-q', '-b', 'lobstah/soak-abc', path.join(root, 'other'), 'main');
    await expect(restoreWorktree(repo, dir, {
      branch: 'feat/held', ref, fallbackBranch: 'lobstah/soak-abc', releaseBranchHolder: (held) => { throw refusal(held); },
    })).rejects.toThrow('branch is held at');
    expect(fs.existsSync(dir)).toBe(false);
  });
});
