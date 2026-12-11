import * as fs from 'node:fs';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import { GB, lobstahHome, readTrapAnchor, tryDirLock, validRepoCachePath, worktreesDir } from '@lobstah/core';
import type { Config, RepoCacheLimit } from '@lobstah/core';
import { processWorkingDirectories } from './cull-server-inventory.js';

const DAY = 86_400_000;

interface CacheFile {
  path: string;
  bytes: number;
  accessedAt: number;
  inode: number;
  device: number;
}

export interface RepoCacheUsage {
  repo: string;
  worktree: string;
  limit: RepoCacheLimit;
  bytes: number;
  expiredFiles: number;
  trimBytes: number;
  skipped: boolean;
  error?: string;
}

function inside(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

function directoryInside(root: string, relative: string): string | undefined {
  if (!validRepoCachePath(relative)) throw new Error(`Invalid cache path: ${relative}`);
  let directory = root;
  for (const part of relative.split('/')) {
    directory = path.join(directory, part);
    const stat = fs.lstatSync(directory, { throwIfNoEntry: false });
    if (!stat?.isDirectory() || stat.isSymbolicLink()) return undefined;
  }
  return directory;
}

function cacheFiles(root: string): CacheFile[] {
  const files: CacheFile[] = [];
  const walk = (directory: string): void => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const target = path.join(directory, entry.name);
      const stat = fs.lstatSync(target, { throwIfNoEntry: false });
      if (!stat || stat.isSymbolicLink()) continue;
      if (stat.isDirectory()) walk(target);
      else if (stat.isFile()) files.push({ path: target, bytes: stat.size, accessedAt: stat.atimeMs, inode: stat.ino, device: stat.dev });
    }
  };
  walk(root);
  return files.sort((a, b) => a.accessedAt - b.accessedAt || a.path.localeCompare(b.path));
}

function candidates(files: readonly CacheFile[], limit: RepoCacheLimit, now: number): CacheFile[] {
  let bytes = files.reduce((total, file) => total + file.bytes, 0);
  return files.filter((file) => {
    if (file.accessedAt >= now - limit.maxDays * DAY && bytes <= limit.maxGB * GB) return false;
    bytes -= file.bytes;
    return true;
  });
}

export function repoCacheCheckouts(repoPath: string): string[] {
  const root = fs.realpathSync.native(repoPath);
  const checkouts = new Set([root]);
  const listing = execFileSync('git', ['worktree', 'list', '--porcelain', '-z'], {
    cwd: root, encoding: 'utf8', timeout: 10_000, stdio: ['ignore', 'pipe', 'pipe'],
  });
  const managed = fs.existsSync(worktreesDir()) ? fs.realpathSync.native(worktreesDir()) : path.resolve(worktreesDir());
  for (const record of listing.split('\0')) {
    if (!record.startsWith('worktree ')) continue;
    try {
      const checkout = fs.realpathSync.native(record.slice(9));
      if (inside(managed, checkout) || readTrapAnchor(checkout)) checkouts.add(checkout);
    } catch { }
  }
  return [...checkouts];
}

function busy(worktree: string, directories: readonly string[] | undefined): boolean {
  if (directories === undefined) return true;
  const root = fs.realpathSync.native(worktree);
  return directories.some((directory) => {
    if (inside(worktree, directory)) return true;
    try { return inside(root, fs.realpathSync.native(directory)); }
    catch { return inside(root, directory); }
  });
}

function repoCacheTargets(cfg: Config, directories: readonly string[] | undefined): RepoCacheUsage[] {
  const usages: RepoCacheUsage[] = [];
  for (const [repo, config] of Object.entries(cfg.repos)) {
    if (!config.caches?.length) continue;
    let checkouts: string[];
    try { checkouts = repoCacheCheckouts(config.path); }
    catch (error) {
      usages.push({ repo, worktree: config.path, limit: config.caches[0]!, bytes: 0, expiredFiles: 0, trimBytes: 0, skipped: true, error: String(error) });
      continue;
    }
    for (const worktree of checkouts) for (const limit of config.caches) {
      const usage: RepoCacheUsage = { repo, worktree, limit, bytes: 0, expiredFiles: 0, trimBytes: 0, skipped: busy(worktree, directories) };
      usages.push(usage);
    }
  }
  return usages;
}

export function inspectRepoCaches(cfg: Config, now = Date.now(), directories = processWorkingDirectories()): RepoCacheUsage[] {
  return repoCacheTargets(cfg, directories).map((usage) => {
    if (usage.error) return usage;
    try {
      const directory = directoryInside(usage.worktree, usage.limit.path);
      if (!directory) return usage;
      const files = cacheFiles(directory);
      usage.bytes = files.reduce((total, file) => total + file.bytes, 0);
      usage.expiredFiles = files.filter((file) => file.accessedAt < now - usage.limit.maxDays * DAY).length;
      usage.trimBytes = candidates(files, usage.limit, now).reduce((total, file) => total + file.bytes, 0);
    } catch (error) { usage.error = String(error); usage.skipped = true; }
    return usage;
  });
}

export function trimRepoCache(worktree: string, limit: RepoCacheLimit, now: number, directories: readonly string[] | undefined): number {
  if (!validRepoCachePath(limit.path)) throw new Error(`Invalid cache path: ${limit.path}`);
  if (busy(worktree, directories)) return 0;
  const root = directoryInside(worktree, limit.path);
  if (!root) return 0;
  let removed = 0;
  for (const file of candidates(cacheFiles(root), limit, now)) {
    if (directoryInside(worktree, limit.path) !== root) break;
    const parent = path.relative(root, path.dirname(file.path));
    if (parent && !directoryInside(root, parent.split(path.sep).join('/'))) continue;
    const stat = fs.lstatSync(file.path, { throwIfNoEntry: false });
    if (!stat?.isFile() || stat.ino !== file.inode || stat.dev !== file.device || stat.size !== file.bytes || stat.atimeMs !== file.accessedAt) continue;
    fs.unlinkSync(file.path);
    removed += file.bytes;
  }
  return removed;
}

export function trimRepoCaches(cfg: Config, now = Date.now(), daily = false, log: (message: string) => void = console.log, directories = processWorkingDirectories(log)): number {
  if (!Object.values(cfg.repos).some((repo) => repo.caches?.length)) return 0;
  const lock = tryDirLock(path.join(lobstahHome(), 'repo-caches.lock'), { staleMs: 1000 });
  if (!lock) return 0;
  try {
    const stampFile = path.join(lobstahHome(), 'repo-caches.json');
    let stamps: Record<string, number> = {};
    try { stamps = JSON.parse(fs.readFileSync(stampFile, 'utf8')); } catch { }
    let removed = 0;
    for (const usage of repoCacheTargets(cfg, directories)) {
      if (usage.error) { log(`cache ${usage.repo}: ${usage.error}`); continue; }
      if (usage.skipped) continue;
      const key = JSON.stringify([usage.worktree, usage.limit.path]);
      if (daily && now - (stamps[key] ?? -Infinity) < DAY) continue;
      try {
        const bytes = trimRepoCache(usage.worktree, usage.limit, now, directories);
        removed += bytes;
        stamps[key] = now;
        if (bytes > 0) log(`cache ${usage.repo}: trimmed ${bytes} bytes from ${path.join(usage.worktree, usage.limit.path)}`);
      } catch (error) { log(`cache ${usage.repo}: ${String(error)}`); }
    }
    fs.writeFileSync(stampFile, JSON.stringify(stamps));
    return removed;
  } finally { lock.release(); }
}
