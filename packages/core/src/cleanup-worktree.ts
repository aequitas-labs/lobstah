import * as fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { loadConfig, type RepoConfig } from './config.js';
import { pathMatchesGlob } from './cache-paths.js';

function git(dir: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 10_000 });
}

function repository(dir: string): string {
  const common = fs.realpathSync.native(git(dir, 'rev-parse', '--path-format=absolute', '--git-common-dir').trim());
  return process.platform === 'win32' ? common.toLowerCase() : common;
}

export function checkoutRepos(dir: string, uses: (repo: RepoConfig) => boolean = () => true): RepoConfig[] {
  const repos = Object.values(loadConfig().repos).filter(uses);
  if (!repos.length) return [];
  const common = repository(dir);
  return repos.filter((repo) => {
    try { return repository(repo.path) === common; }
    catch { return false; }
  });
}

export interface CheckoutChanges {
  modified: number;
  generated: number;
}

interface StatusEntry {
  paths: string[];
  untracked: boolean;
}

function statusEntries(status: string): StatusEntry[] {
  const records = status.split('\0');
  const entries: StatusEntry[] = [];
  for (let i = 0; i < records.length; i++) {
    const record = records[i]!;
    if (!record) continue;
    if (record.length < 4 || record[2] !== ' ') throw new Error('invalid git status record');
    const paths = [record.slice(3)];
    if (/^[RC]|^.[RC]/.test(record)) {
      const source = records[++i];
      if (!source) throw new Error('missing git rename source');
      paths.push(source);
    }
    entries.push({ paths, untracked: record.startsWith('?? ') });
  }
  return entries;
}

function generatedGlobs(repos: readonly RepoConfig[]): (file: string) => boolean {
  const globs = repos.flatMap((repo) => repo.generated ?? []);
  return (file) => globs.some((glob) => pathMatchesGlob(file, glob));
}

export function classifyCheckoutChanges(dir: string): CheckoutChanges {
  const repos = checkoutRepos(dir, (repo) => !!repo.ignoreDirty?.length || !!repo.generated?.length);
  const roots = repos.flatMap((repo) => repo.ignoreDirty ?? []).map((root) => root.replace(/\/$/, ''));
  const isGenerated = generatedGlobs(repos);
  const ignored = (file: string, untracked: boolean): boolean => {
    const first = file.split('/')[0]!;
    const tooling = untracked && (file === '.lobstah-trap' || first === '.ume' || first === '.playwright-cli' || first.startsWith('.temp'));
    return tooling || roots.some((root) => file === root || file.startsWith(`${root}/`));
  };
  const changes: CheckoutChanges = { modified: 0, generated: 0 };
  for (const { paths, untracked } of statusEntries(git(dir, 'status', '--porcelain=v1', '-z', '--untracked-files=all'))) {
    if (paths.every((file) => ignored(file, untracked))) continue;
    if (!untracked && paths.every(isGenerated)) changes.generated++;
    else changes.modified++;
  }
  return changes;
}

export function onlyGeneratedChanges(dir: string, status: string): boolean {
  const isGenerated = generatedGlobs(checkoutRepos(dir, (repo) => !!repo.generated?.length));
  const entries = statusEntries(status).filter((entry) => !(entry.untracked && entry.paths[0] === '.lobstah-trap'));
  return entries.length > 0 && entries.every((entry) => !entry.untracked && entry.paths.every(isGenerated));
}

export function cleanupModifiedFiles(dir: string): number {
  return classifyCheckoutChanges(dir).modified;
}
