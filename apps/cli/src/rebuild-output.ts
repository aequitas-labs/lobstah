import * as fs from 'node:fs';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import { DEFAULT_REBUILD_DIRS, checkoutRepos, pathMatchesGlob, worktreeGitDir } from '@lobstah/core';

function rebuildDirNames(dir: string): readonly string[] {
  const repos = checkoutRepos(dir, (repo) => repo.rebuildDirs !== undefined);
  return repos.length ? repos.flatMap((repo) => repo.rebuildDirs!) : DEFAULT_REBUILD_DIRS;
}

function holdsRepository(directory: string): boolean {
  return fs.readdirSync(directory).some((name) => name.toLowerCase() === '.git');
}

export function rebuildOutputDirs(dir: string): string[] {
  const names = rebuildDirNames(dir);
  if (!names.length) return [];
  const rebuildable = (name: string) => names.some((pattern) => pathMatchesGlob(name, pattern));
  const targets: string[] = [];
  const consider = (directory: string): void => {
    if (holdsRepository(directory)) return;
    if (rebuildable(path.basename(directory))) { targets.push(directory); return; }
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      if (entry.isDirectory()) consider(path.join(directory, entry.name));
    }
  };
  const git = (args: string[], input?: string) => execFileSync('git', ['-C', dir, ...args], {
    encoding: 'utf8', input, stdio: ['pipe', 'pipe', 'ignore'], maxBuffer: 256 * 1024 * 1024, timeout: 60_000,
  }).split('\0').filter(Boolean);
  const directories = git(['ls-files', '-z', '--others', '--ignored', '--exclude-standard', '--directory']).filter((entry) => entry.endsWith('/'));
  for (const entry of directories.filter((item) => !directories.some((parent) => parent !== item && item.startsWith(parent)))) {
    const directory = path.join(dir, entry.slice(0, -1));
    if (fs.lstatSync(directory).isDirectory()) consider(directory);
  }
  if (!targets.length) return [];
  const relative = (target: string) => path.relative(dir, target).split(path.sep).join('/');
  let ignored: Set<string>;
  try { ignored = new Set(git(['check-ignore', '-z', '--stdin'], targets.map((target) => `${relative(target)}/\0`).join(''))); }
  catch (error) {
    if ((error as { status?: number }).status === 1) return [];
    throw error;
  }
  const tracked = git(['ls-files', '-z', '--cached']);
  return targets.filter((target) => {
    const name = relative(target);
    return ignored.has(`${name}/`) && !tracked.some((file) => file === name || file.startsWith(`${name}/`));
  });
}

export function outputBytes(targets: readonly string[]): number {
  if (!targets.length) return 0;
  let out: string;
  try { out = execFileSync('du', ['-sk', '--', ...targets], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 16 * 1024 * 1024 }); }
  catch (error) { out = String((error as { stdout?: string }).stdout ?? ''); }
  return out.split('\n').reduce((bytes, line) => bytes + (Number(line.split('\t')[0]) || 0) * 1024, 0);
}

export function stripRebuildOutput(dir: string, targets: readonly string[]): void {
  const gitDir = worktreeGitDir(dir);
  if (gitDir) fs.rmSync(path.join(gitDir, 'lobstah-setup.json'), { force: true });
  for (const target of targets) fs.rmSync(target, { recursive: true, force: true });
}
