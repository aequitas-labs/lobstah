import { spawnSync } from 'node:child_process';
import { githubBlockedUntil, recordGitHubRateLimit, recordGitHubResponse } from '@lobstah/core';
import type { FetchLike } from './reviews-post.js';

const EMPTY_DIFF_ID = 'empty';
const CONTEXT_FREE_DIFF_ID_PREFIX = 'v2:';

function withoutBaseContext(fileDiff: string): string {
  const firstHunk = fileDiff.search(/^@@ /m);
  if (firstHunk < 0) return fileDiff;
  const lines = fileDiff.slice(firstHunk).split('\n').filter(line => /^[+-]/.test(line) || line.startsWith('\\ No newline'));
  const removed = lines.filter(line => line.startsWith('-')).length;
  const added = lines.filter(line => line.startsWith('+')).length;
  return `${fileDiff.slice(0, firstHunk)}@@ -1,${removed} +1,${added} @@\n${lines.join('\n')}\n`;
}

function gitPatchId(changes: string, mode: '--verbatim' | '--stable'): string | undefined {
  const result = spawnSync('git', ['patch-id', mode], { input: changes, encoding: 'utf8', timeout: 30_000, maxBuffer: 64 * 1024 * 1024 });
  if (result.status !== 0) return undefined;
  return /^([a-f0-9]{40,64}) [a-f0-9]{40,64}\s*$/.exec(result.stdout)?.[1];
}

export function reviewPatchId(diff: string): string | undefined {
  if (!diff) return EMPTY_DIFF_ID;
  if (!diff.startsWith('diff --git ')) return undefined;
  const patchId = gitPatchId(diff.split(/(?=^diff --git )/m).map(withoutBaseContext).join(''), '--verbatim');
  return patchId ? `${CONTEXT_FREE_DIFF_ID_PREFIX}${patchId}` : undefined;
}

export function approvalPatchId(diff: string): string | undefined {
  if (!diff) return EMPTY_DIFF_ID;
  if (!diff.startsWith('diff --git ')) return undefined;
  return gitPatchId(diff, '--stable');
}

export function currentReviewDiffId(id: string | undefined): string | undefined {
  return id === EMPTY_DIFF_ID || id?.startsWith(CONTEXT_FREE_DIFF_ID_PREFIX) ? id : undefined;
}

export async function reviewDiffId(repo: string, base: string, head: string,
  opts: { token: () => string; fetch?: FetchLike; now: number; log: (message: string) => void; patchId?: (diff: string) => string | undefined; onFailure?: (cause: string) => void }): Promise<string | undefined> {
  if (githubBlockedUntil(opts.now)) { opts.onFailure?.('GitHub rate limit reached; diff comparison waits for the budget.'); return undefined; }
  const f: FetchLike = opts.fetch ?? ((url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(90_000) }));
  try {
    const response = await f(`https://api.github.com/repos/${repo}/compare/${encodeURIComponent(base)}...${encodeURIComponent(head)}`, {
      method: 'GET', headers: { authorization: `Bearer ${opts.token()}`, accept: 'application/vnd.github.diff', 'user-agent': 'lobstah-pick' },
    });
    const headers: Record<string, string> = {};
    response.headers.forEach((value, key) => { headers[key.toLowerCase()] = value; });
    recordGitHubResponse(headers, { now: opts.now, success: response.ok });
    if (response.status === 429 || (response.status === 403 && (headers['retry-after'] || headers['x-ratelimit-remaining'] === '0'))) {
      const retry = Number(headers['retry-after']);
      recordGitHubRateLimit(opts.now, retry > 0 ? opts.now + retry * 1000 : undefined);
    }
    if (!response.ok) throw new Error(`GitHub diff returned ${response.status}`);
    const id = (opts.patchId ?? reviewPatchId)(await response.text());
    if (!id) throw new Error('GitHub diff could not be fingerprinted');
    return id;
  } catch (error) {
    opts.onFailure?.(error instanceof Error ? error.message : String(error));
    opts.log(`${repo}: waiting to compare review changes: ${error instanceof Error ? error.message : String(error)}`);
    return undefined;
  }
}
