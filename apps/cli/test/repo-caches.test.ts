import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import { ensureLayout, GB, loadConfig, writeTrapAnchor } from '@lobstah/core';
import type { RepoCacheLimit } from '@lobstah/core';
import { inspectRepoCaches, repoCacheCheckouts, trimRepoCache, trimRepoCaches } from '../src/repo-caches.js';
import { runCull } from '../src/cull.js';
import { removeTempDir } from '../../../test/temp-dir.js';

vi.mock('../src/cull-server-inventory.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/cull-server-inventory.js')>(),
  processWorkingDirectories: () => [],
}));

let home: string;
let repo: string;
const now = Date.now();
const day = 86_400_000;
const limit: RepoCacheLimit = { path: '.turbo/cache', maxGB: 10, maxDays: 7 };

function git(...args: string[]): void {
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: repo, stdio: 'pipe' });
}

function cachedFile(name: string, bytes: number, age: number, worktree = repo): string {
  const file = path.join(worktree, limit.path, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, Buffer.alloc(bytes));
  fs.utimesSync(file, new Date(now - age * day), new Date(now));
  return file;
}

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'lobstah-repo-cache-'));
  process.env.LOBSTAH_HOME = home;
  ensureLayout();
  repo = path.join(home, 'repo');
  fs.mkdirSync(repo);
  git('init', '-q', '-b', 'main');
  git('commit', '-q', '--allow-empty', '-m', 'init');
  fs.writeFileSync(path.join(home, 'config.toml'), `[repos.app]\npath = ${JSON.stringify(repo)}\ncaches = [{ path = ".turbo/cache", maxGB = 10, maxDays = 7 }]\n`);
});

afterEach(() => { removeTempDir(home); delete process.env.LOBSTAH_HOME; });

describe('repo cache limits', () => {
  it('removes expired files by access time even when recently modified, keeping recently accessed files', () => {
    const expired = cachedFile('nested/expired', 12, 8);
    const recent = cachedFile('recent', 16, 1);
    fs.utimesSync(recent, new Date(now - day), new Date(now - 30 * day));
    expect(trimRepoCache(repo, limit, now, [])).toBe(12);
    expect(fs.existsSync(expired)).toBe(false);
    expect(fs.existsSync(recent)).toBe(true);
  });

  it('removes the least recently accessed files until the cache fits', () => {
    const oldest = cachedFile('oldest', 4, 3);
    const middle = cachedFile('middle', 4, 2);
    const newest = cachedFile('newest', 4, 1);
    expect(trimRepoCache(repo, { ...limit, maxGB: 8 / GB }, now, [])).toBe(4);
    expect(fs.existsSync(oldest)).toBe(false);
    expect(fs.existsSync(middle)).toBe(true);
    expect(fs.existsSync(newest)).toBe(true);
  });

  it('applies age eviction before size eviction', () => {
    const expired = cachedFile('expired', 4, 9);
    const oldest = cachedFile('oldest', 4, 3);
    const recent = cachedFile('recent', 4, 1);
    expect(trimRepoCache(repo, { ...limit, maxGB: 4 / GB }, now, [])).toBe(8);
    expect(fs.existsSync(expired)).toBe(false);
    expect(fs.existsSync(oldest)).toBe(false);
    expect(fs.existsSync(recent)).toBe(true);
  });

  it('refuses traversal and never follows cache or nested symlinks', () => {
    const outside = path.join(home, 'outside');
    fs.mkdirSync(outside);
    const protectedFile = path.join(outside, 'protected');
    fs.writeFileSync(protectedFile, 'keep');
    expect(() => trimRepoCache(repo, { ...limit, path: '../outside' }, now, [])).toThrow('Invalid cache path');
    cachedFile('expired', 1, 8);
    fs.symlinkSync(outside, path.join(repo, limit.path, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
    if (process.platform !== 'win32') fs.symlinkSync(protectedFile, path.join(repo, limit.path, 'linked-file'));
    expect(trimRepoCache(repo, limit, now, [])).toBe(1);
    expect(fs.readFileSync(protectedFile, 'utf8')).toBe('keep');
    fs.rmSync(path.join(repo, '.turbo'), { recursive: true });
    fs.symlinkSync(outside, path.join(repo, '.turbo'), process.platform === 'win32' ? 'junction' : 'dir');
    expect(trimRepoCache(repo, limit, now, [])).toBe(0);
    expect(fs.readFileSync(protectedFile, 'utf8')).toBe('keep');
  });

  it('keeps caches while a process runs anywhere in the checkout or inspection is unavailable', () => {
    const expired = cachedFile('expired', 3, 9);
    expect(trimRepoCache(repo, limit, now, [path.join(repo, 'apps')])).toBe(0);
    expect(trimRepoCache(repo, limit, now, undefined)).toBe(0);
    expect(fs.existsSync(expired)).toBe(true);
    expect(trimRepoCache(repo, limit, now, [`${repo}-other`])).toBe(3);
  });

  it('measures the main checkout and lobstah worktrees without mutating caches', () => {
    const worktree = path.join(home, 'worktrees', 'trap');
    git('worktree', 'add', '-q', '-b', 'trap', worktree);
    git('worktree', 'add', '-q', '-b', 'outside', path.join(home, 'other-worktree'));
    const customTrap = path.join(home, 'custom-trap');
    git('worktree', 'add', '-q', '-b', 'custom', customTrap);
    writeTrapAnchor(customTrap, { trapId: 'custom' });
    cachedFile('custom', 2, 1, customTrap);
    cachedFile('main', 4, 9);
    cachedFile('trap', 8, 1, worktree);
    expect(repoCacheCheckouts(repo).sort()).toEqual([fs.realpathSync.native(repo), fs.realpathSync.native(worktree), fs.realpathSync.native(customTrap)].sort());
    const usages = inspectRepoCaches(loadConfig(), now, []);
    expect(usages.map((usage) => usage.bytes).sort((a, b) => a - b)).toEqual([2, 4, 8]);
    expect(usages.reduce((total, usage) => total + usage.trimBytes, 0)).toBe(4);
    expect(fs.existsSync(path.join(repo, limit.path, 'main'))).toBe(true);
  });

  it('shows repo cache bytes in cull and trims on apply even when nothing else is removable', () => {
    const expired = cachedFile('expired', 12, 9);
    fs.appendFileSync(path.join(home, 'config.toml'), '\n[limits]\ncacheMinFreeGB = 0\nminFreeGB = 0\n');
    expect(runCull(14, false, () => GB, now)).toContain('repo caches: app, 12 bytes (0 GB), 12 bytes trimmable, 0 skipped');
    expect(fs.existsSync(expired)).toBe(true);
    expect(runCull(14, true, () => GB, now)).toContain('trimmed 12 bytes');
    expect(fs.existsSync(expired)).toBe(false);
  });

  it('trims once a day, retries busy checkouts and lets an explicit trim bypass the daily interval', () => {
    cachedFile('first', 4, 9);
    const cfg = loadConfig();
    expect(trimRepoCaches(cfg, now, true, () => {}, [repo])).toBe(0);
    expect(trimRepoCaches(cfg, now, true, () => {}, [])).toBe(4);
    cachedFile('second', 4, 9);
    expect(trimRepoCaches(cfg, now + 1000, true, () => {}, [])).toBe(0);
    expect(trimRepoCaches(cfg, now + 1000, false, () => {}, [])).toBe(4);
    cachedFile('third', 4, 9);
    expect(trimRepoCaches(cfg, now + day + 1001, true, () => {}, [])).toBe(4);
  });
});
