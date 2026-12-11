import { recordGitHubRateLimit } from '@lobstah/core';

export const GITHUB_CALL_DEADLINE_MS = 60_000;

export type GitHubHeaders = Record<string, string>;

export function responseHeaders(res: Response): GitHubHeaders {
  const headers: GitHubHeaders = {};
  res.headers.forEach((value, name) => (headers[name.toLowerCase()] = value));
  return headers;
}

export function isRateLimited(status: number, headers: GitHubHeaders, text: string): boolean {
  return status === 429 || (status === 403 && (headers['retry-after'] !== undefined || headers['x-ratelimit-remaining'] === '0' || /rate limit/i.test(text)));
}

export function rateLimitRetryAt(headers: GitHubHeaders, now: number): number | undefined {
  const retryAfterSecs = Number(headers['retry-after']);
  if (Number.isFinite(retryAfterSecs) && retryAfterSecs > 0) return now + retryAfterSecs * 1000;
  const resetMs = Number(headers['x-ratelimit-reset']) * 1000;
  if (headers['x-ratelimit-remaining'] === '0' && Number.isFinite(resetMs) && resetMs > now) return resetMs;
  return undefined;
}

export function recordRateLimitedResponse(status: number, headers: GitHubHeaders, text: string, now: number = Date.now()): { retryAt?: number } | undefined {
  if (!isRateLimited(status, headers, text)) return undefined;
  const retryAt = rateLimitRetryAt(headers, now);
  recordGitHubRateLimit(now, retryAt);
  return retryAt === undefined ? {} : { retryAt };
}
