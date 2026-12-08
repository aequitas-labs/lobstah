import { validCacheGlob } from './cache-paths.js';

export interface RepoCacheLimit {
  path: string;
  maxGB: number;
  maxDays: number;
}

export function validRepoCachePath(value: string): boolean {
  return validCacheGlob(value) && !/[*?\[\]{}]/.test(value);
}

export function parseRepoCaches(raw: unknown, repo: string): RepoCacheLimit[] | undefined {
  if (raw === undefined) return undefined;
  const where = `[repos.${repo}].caches`;
  if (!Array.isArray(raw)) throw new Error(`${where} must be a list of cache limits`);
  return raw.map((entry: unknown) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new Error(`${where} must contain cache limits`);
    const cache = entry as Record<string, unknown>;
    if (typeof cache.path !== 'string' || !validRepoCachePath(cache.path)) {
      throw new Error(`${where}.path must be a relative folder without .., globs or Git metadata`);
    }
    for (const field of ['maxGB', 'maxDays'] as const) {
      if (typeof cache[field] !== 'number' || !Number.isFinite(cache[field]) || cache[field] <= 0) {
        throw new Error(`${where}.${field} must be a positive number`);
      }
    }
    return { path: cache.path, maxGB: cache.maxGB as number, maxDays: cache.maxDays as number };
  });
}
