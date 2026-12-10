import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { latestRound, listReviews, loadConfig, reviewSettings, reviewFleetCauses, reviewFleetCauseText, reviewRoundDir, roleMarker, sameGithubLogin } from '@lobstah/core';
import type { FetchLike } from './reviews-post.js';
import { resolveViewerLogin } from './viewer-login.js';

interface HoldReceipt { id: number; signature: string }
interface HoldComment { id: number; body?: string; user?: { login?: string } }

export async function publishReviewFleetHolds(identity: string, token: () => string, log: (message: string) => void,
  opts: { fetch?: FetchLike; now?: number } = {}): Promise<void> {
  const requestFetch = opts.fetch ?? fetch as FetchLike;
  const f: FetchLike = (url, init) => {
    const bounded = { ...init, signal: AbortSignal.timeout(30_000) };
    return requestFetch(url, bounded);
  };
  let login: string | undefined;
  for (const item of listReviews()) {
    const round = latestRound(item);
    if (!round) continue;
    const dir = reviewRoundDir(item.key, round.id);
    if (!dir) continue;
    const file = path.join(dir, 'fleet-hold.json');
    let receipt: HoldReceipt | undefined;
    try { receipt = JSON.parse(fs.readFileSync(file, 'utf8')) as HoldReceipt; } catch {}
    const draftingExpected = round.state !== 'requested' || round.byHand || reviewSettings(loadConfig().reviews, item.pr.repoKey).work !== 'off';
    const causes = draftingExpected ? reviewFleetCauses(item, undefined, opts.now).filter(cause => cause.code !== 'review-preparation') : [];
    if (!causes.length && !receipt) continue;
    const text = causes.length ? `Review held\n\n${reviewFleetCauseText(causes)}` : 'The fleet hold has cleared.';
    const signature = createHash('sha256').update(text).digest('hex');
    if (receipt?.signature === signature) continue;
    try {
      const credential = token();
      login ??= await resolveViewerLogin(credential, 'review hold', f);
      if (!sameGithubLogin(login, identity)) throw new Error('review hold token does not match the configured reviewer');
      const request = async <T>(url: string, method = 'GET', body?: unknown): Promise<T> => {
        const init = { method, headers: { authorization: `Bearer ${credential}`, accept: 'application/vnd.github+json',
          'user-agent': 'lobstah-pick', 'content-type': 'application/json' },
          ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(30_000) };
        const response = await f(`https://api.github.com${url}`, init);
        if (!response.ok) throw new Error(`review hold ${method} returned HTTP ${response.status}`);
        return await response.json() as T;
      };
      const marker = roleMarker('reply', `review-fleet=${round.id}`);
      const base = `/repos/${item.pr.owner}/${item.pr.repo}`;
      let existing: HoldComment | undefined;
      if (receipt) {
        existing = await request<HoldComment>(`${base}/issues/comments/${receipt.id}`);
        if (!sameGithubLogin(existing.user?.login ?? '', login) || !existing.body?.endsWith(marker))
          throw new Error('review hold comment ownership changed; leaving it untouched');
      } else {
        for (let page = 1; ; page++) {
          if (page > 100) throw new Error('review hold comment search exceeded 100 pages; leaving existing comments untouched');
          const batch = await request<HoldComment[]>(`${base}/issues/${item.pr.number}/comments?per_page=100&page=${page}`);
          existing = batch.find(comment => sameGithubLogin(comment.user?.login ?? '', login!) && comment.body?.endsWith(marker));
          if (existing || batch.length < 100) break;
        }
      }
      const body = `${text}\n\n${marker}`;
      const saved = existing?.body === body ? existing : await request<HoldComment>(existing
        ? `${base}/issues/comments/${existing.id}` : `${base}/issues/${item.pr.number}/comments`, existing ? 'PATCH' : 'POST', { body });
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(file, JSON.stringify({ id: saved.id, signature }));
    } catch (error) {
      log(`${item.key}: fleet hold not published: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}
