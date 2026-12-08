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

export function classifyCheckoutChanges(dir: string): CheckoutChanges {
  const repos = checkoutRepos(dir, (repo) => !!repo.ignoreDirty?.length || !!repo.generated?.length);
  const roots = repos.flatMap((repo) => repo.ignoreDirty ?? []).map((root) => root.replace(/\/$/, ''));
  const generatedGlobs = repos.flatMap((repo) => repo.generated ?? []);
  const ignored = (file: string, untracked: boolean): boolean => {
    const first = file.split('/')[0]!;
    const tooling = untracked && (file === '.lobstah-trap' || first === '.ume' || first === '.playwright-cli' || first.startsWith('.temp'));
    return tooling || roots.some((root) => file === root || file.startsWith(`${root}/`));
  };
  const records = git(dir, 'status', '--porcelain=v1', '-z', '--untracked-files=all').split('\0');
  const changes: CheckoutChanges = { modified: 0, generated: 0 };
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
    const untracked = record.startsWith('?? ');
    if (paths.every((file) => ignored(file, untracked))) continue;
    if (!untracked && paths.every((file) => generatedGlobs.some((glob) => pathMatchesGlob(file, glob)))) changes.generated++;
    else changes.modified++;
  }
  return changes;
}

export function cleanupModifiedFiles(dir: string): number {
  return classifyCheckoutChanges(dir).modified;
}
