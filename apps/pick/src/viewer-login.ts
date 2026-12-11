import { spawnSync } from 'node:child_process';
import { firstMeaningfulLine } from '@lobstah/core';
import type { FetchLike } from './reviews-post.js';
import { GITHUB_CALL_DEADLINE_MS, recordRateLimitedResponse, responseHeaders } from './github-rate-limit.js';

const VIEWER_LOGIN_QUERY = 'query { viewer { login } }';

interface ViewerLoginResponse {
  data?: { viewer?: { login?: unknown } | null } | null;
  errors?: Array<{ message?: string }>;
}

export type GhViewerQuery = (token: string | undefined) => { status: number | null; stdout: string; stderr?: string; error?: Error };

function viewerLoginError(tokenSource: string, why: string): Error {
  return new Error(`cannot read the GitHub login for the ${tokenSource} token: ${why}`);
}

function viewerLoginFrom(response: ViewerLoginResponse, tokenSource: string): string {
  const login = response.data?.viewer?.login;
  if (response.errors?.length || typeof login !== 'string' || !login)
    throw viewerLoginError(tokenSource, response.errors?.map(error => error.message).filter(Boolean).join('; ') || 'GitHub returned no viewer login');
  return login;
}

const deadlineFetch: FetchLike = (url, init) => fetch(url, { ...init, signal: init.signal ?? AbortSignal.timeout(GITHUB_CALL_DEADLINE_MS) });

export async function resolveViewerLogin(token: string, tokenSource: string, f: FetchLike = deadlineFetch): Promise<string> {
  const res = await f('https://api.github.com/graphql', {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'user-agent': 'lobstah-pick', 'content-type': 'application/json' },
    body: JSON.stringify({ query: VIEWER_LOGIN_QUERY }),
  });
  if (!res.ok) {
    const limited = recordRateLimitedResponse(res.status, responseHeaders(res), await res.text().catch(() => ''));
    throw viewerLoginError(tokenSource, limited ? `GitHub rate limit (HTTP ${res.status})` : `HTTP ${res.status}`);
  }
  return viewerLoginFrom((await res.json()) as ViewerLoginResponse, tokenSource);
}

const ghViewerQuery: GhViewerQuery = (token) =>
  spawnSync('gh', ['api', 'graphql', '-f', `query=${VIEWER_LOGIN_QUERY}`], {
    encoding: 'utf8',
    timeout: 30_000,
    windowsHide: true,
    ...(token ? { env: { ...process.env, GH_TOKEN: token } } : {}),
  });

export function resolveViewerLoginWithGh(token: string | undefined, tokenSource: string, query: GhViewerQuery = ghViewerQuery): string {
  const res = query(token);
  let response: ViewerLoginResponse = {};
  try {
    response = JSON.parse(res.stdout || '{}') as ViewerLoginResponse;
  } catch {
  }
  if (res.error || (res.status !== 0 && !response.errors?.length)) {
    const why = res.error ? `gh: ${res.error.message}` : firstMeaningfulLine(res.stderr) ?? `gh exited ${res.status}`;
    throw viewerLoginError(tokenSource, token ? why.split(token).join('[redacted]') : why);
  }
  return viewerLoginFrom(response, tokenSource);
}
