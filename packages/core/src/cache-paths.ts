import * as fs from 'node:fs';
import * as path from 'node:path';
import { withDirLock } from './dir-lock.js';
import { lobstahHome } from './paths.js';
const heldCacheLocks = new Set<string>();

export function validCacheGlob(pattern: string): boolean {
  return pattern.length > 0 && !/[\\\0:]/.test(pattern) && !path.posix.isAbsolute(pattern) &&
    !pattern.split('/').some((part) => !part || part === '.' || part === '..' || part.toLowerCase() === '.git');
}

export function withTrapCacheLock<T>(trapId: string, action: () => T, waitMs = 5000): T {
  const reenteredFromClaimHoldingLock = heldCacheLocks.has(trapId);
  if (reenteredFromClaimHoldingLock) return action();
  const dir = path.join(lobstahHome(), 'cache-locks');
  fs.mkdirSync(dir, { recursive: true });
  return withDirLock(path.join(dir, `trap-${encodeURIComponent(trapId)}`), () => {
    heldCacheLocks.add(trapId);
    try { return action(); } finally { heldCacheLocks.delete(trapId); }
  }, {
    staleMs: 5000, waitMs, busy: () => new Error(`trap ${trapId} cache cleanup is busy; try again`),
  });
}

function segmentPattern(segment: string): RegExp {
  let source = '';
  for (let i = 0; i < segment.length; i++) {
    const char = segment[i]!;
    if (char === '*') source += '.*';
    else if (char === '?') source += '.';
    else if (char === '[' && segment.indexOf(']', i + 1) > i + 1) {
      const end = segment.indexOf(']', i + 1);
      const group = segment.slice(i + 1, end).replace(/^!/, '^');
      source += `[${group.replace(/\\/g, '\\\\')}]`;
      i = end;
    } else source += char.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${source}$`);
}

export function pathMatchesGlob(file: string, pattern: string): boolean {
  const parts = pattern.split('/');
  const names = file.split('/');
  const match = (part: number, name: number): boolean => {
    if (part === parts.length) return name === names.length;
    if (parts[part] === '**') return match(part + 1, name) || (name < names.length && match(part, name + 1));
    return name < names.length && segmentPattern(parts[part]!).test(names[name]!) && match(part + 1, name + 1);
  };
  return match(0, 0);
}

export function validDirectoryName(pattern: string): boolean {
  return validCacheGlob(pattern) && !pattern.includes('/') && pattern !== '**';
}

export function cacheDirectories(root: string, patterns: readonly string[]): string[] {
  const matches = new Set<string>();
  const walk = (dir: string, parts: string[], index: number): void => {
    if (index === parts.length) { if (dir !== root) matches.add(dir); return; }
    const part = parts[index]!;
    if (part === '**') walk(dir, parts, index + 1);
    const matcher = segmentPattern(part);
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.isSymbolicLink() || entry.name.toLowerCase() === '.git') continue;
      const child = path.join(dir, entry.name);
      if (part === '**') walk(child, parts, index);
      else if (matcher.test(entry.name)) walk(child, parts, index + 1);
    }
  };
  for (const pattern of patterns) {
    if (!validCacheGlob(pattern)) continue;
    walk(root, pattern.split('/'), 0);
  }
  return [...matches].sort().filter((dir, _i, dirs) => !dirs.some((parent) => dir !== parent && dir.startsWith(parent + path.sep)));
}
