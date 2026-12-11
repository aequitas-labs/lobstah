import { createHash } from 'node:crypto';
import { BackendError, backendScopes, latestRound, listReviews, loadConfig, muteReview, unmuteReview, prReviewUrl, reviewStands, wharfFor, writeReview, reviewAsker } from '@lobstah/core';
import type { BackendScope, ReviewItem, ReviewRound, WharfHumanRequest } from '@lobstah/core';
import { dismissReviewRound } from './reviews-post.js';

export type ReviewWharf = { request(path: string, body?: unknown, key?: string, method?: string): Promise<unknown>; uploadDocument(id: string, name: string, bytes: Uint8Array, key: string): Promise<string> };
export interface ReviewWharfOptions {
  backend?: (scope: BackendScope) => ReviewWharf;
  dismiss?: (key: string) => Promise<string | undefined>;
  mute?: (key: string) => Promise<string | undefined>;
  unmute?: (key: string) => Promise<string | undefined>;
  now?: number;
}

const sha = (s: string, n = 32) => createHash('sha1').update(s).digest('hex').slice(0, n);

export function reviewDocId(key: string, roundId: string): string {
  return `rv-${sha(`${key}\n${roundId}`)}`;
}

export function reviewScope(item: ReviewItem, scopes: BackendScope[] = backendScopes(loadConfig())): BackendScope | undefined {
  const repo = item.pr.repoKey;
  return repo ? scopes.find((s) => s.kind === 'wharf' && s.repos.includes(repo)) : undefined;
}

function saveRound(item: ReviewItem, round: ReviewRound, patch: Partial<ReviewRound>, now: number): void {
  Object.assign(round, patch);
  writeReview({ ...item, updatedAt: new Date(now).toISOString() });
}

export async function claimReviewDocs(log: (m: string) => void = () => {}, opts: ReviewWharfOptions = {}): Promise<void> {
  const now = opts.now ?? Date.now();
  const scopes = backendScopes(loadConfig());
  for (const item of listReviews()) {
    const r = latestRound(item);
    const scope = r && (!r.wharf || !r.wharf.mine) && r.state === 'requested' ? reviewScope(item, scopes) : undefined;
    if (!r || !scope || r.reason?.startsWith('skipped:')) continue;
    const doc = reviewDocId(item.key, r.id);
    const ownerReason = async (): Promise<string> => {
      try {
        const document = await (opts.backend ?? wharfFor)(scope).request(`documents/${doc}`, undefined, undefined, 'GET') as { author?: string; at?: string };
        const owner = typeof document?.author === 'string' ? document.author : 'another boat';
        return `wharf owner unverified: ${owner} has document ${doc}${document?.at ? ` created ${document.at}` : ''}; owner liveness is unavailable. Ask the wharf operator to check the owner before reassigning this review.`;
      } catch {
        return `wharf owner unverified: another boat has document ${doc}; owner details could not be read. Ask the wharf operator to check the owner before reassigning this review.`;
      }
    };
    if (r.wharf && !r.wharf.mine) {
      const reason = await ownerReason();
      if (r.reason !== reason) saveRound(item, r, { reason }, now);
      continue;
    }
    try {
      await (opts.backend ?? wharfFor)(scope).request('documents', { id: doc, kind: 'review', title: title(item), review: meta(item, r) }, `${doc}-create`);
      saveRound(item, r, { wharf: { doc, mine: true } }, now);
      log(`${item.key}: review document ${doc} on ${scope.wharf}`);
    } catch (err) {
      const anotherBoatCreatedItFirst = err instanceof BackendError && err.status === 409;
      if (anotherBoatCreatedItFirst) {
        saveRound(item, r, { wharf: { doc, mine: false }, reason: await ownerReason() }, now);
        log(`${item.key}: another boat has this round's review`);
      } else {
        saveRound(item, r, { reason: `wharf-document-unavailable: review ownership could not be established on ${scope.wharf}. Check wharf access and connectivity; intake will retry.` }, now);
        log(`${item.key}: review document not created: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }
}

const title = (item: ReviewItem) => `${item.pr.owner}/${item.pr.repo}#${item.pr.number} ${item.pr.title}`.slice(0, 200);

function reviewLink(item: ReviewItem): string {
  const tool = item.pr.repoKey ? loadConfig().repos[item.pr.repoKey]?.reviewTool : undefined;
  return tool ? prReviewUrl(item.pr.url, { [`${item.pr.owner}/${item.pr.repo}`.toLowerCase()]: tool }) : item.pr.url;
}

function meta(item: ReviewItem, r: ReviewRound) {
  return {
    pr: item.pr.url,
    open: reviewLink(item),
    round: r.id,
    state: r.state,
    stands: reviewStands(r),
    muted: !!item.mutedAt,
    headSha: r.headSha,
    requestedBy: reviewAsker(item, r).login,
    ...(r.reason ? { reason: r.reason.slice(0, 500) } : {}),
  };
}

function content(item: ReviewItem, r: ReviewRound): { markdown: string } {
  const asked = `${reviewAsker(item, r).login} asked for this review.`;
  const where = r.staged ? 'The draft is your pending review on the PR: open it in your review tool to edit and send it.' : `It is ${r.state}${r.reason ? `: ${r.reason}` : ''}.`;
  return { markdown: `${asked} ${where}\n\n${reviewLink(item)}\n` };
}

export async function publishReviewDocs(log: (m: string) => void = () => {}, opts: ReviewWharfOptions = {}): Promise<void> {
  const now = opts.now ?? Date.now();
  const scopes = backendScopes(loadConfig());
  for (const item of listReviews()) {
    const r = latestRound(item);
    const scope = r?.wharf?.mine ? reviewScope(item, scopes) : undefined;
    if (!r?.wharf || !scope) continue;
    const c = content(item, r);
    const m = meta(item, r);
    const print = sha(JSON.stringify([c, m]), 16);
    if (r.wharf.published === print) continue;
    const doc = r.wharf.doc;
    try {
      const backend = (opts.backend ?? wharfFor)(scope);
      const markdown = await backend.uploadDocument(doc, 'review.md', new TextEncoder().encode(c.markdown), `${doc}-${print}-md`);
      await backend.request(`documents/${doc}/publish`, { markdown, review: m }, `${doc}-${print}-publish`);
      saveRound(item, r, { wharf: { ...r.wharf, published: print } }, now);
      log(`${item.key}: review document ${doc} published (${r.state})`);
    } catch (err) {
      log(`${item.key}: review document not published: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}

export async function runReviewRequests(log: (m: string) => void = () => {}, opts: ReviewWharfOptions = {}): Promise<void> {
  const dismiss = opts.dismiss ?? ((key: string) => dismissReviewRound(key, 'hosted', { ...(opts.now ? { now: opts.now } : {}) }));
  const scopes = backendScopes(loadConfig()).filter((s) => s.kind === 'wharf');
  const wharfAccountsRead = new Set<string>();
  for (const scope of scopes) {
    const wharfAccount = `${scope.location!.url}\n${scope.location!.account}`;
    if (wharfAccountsRead.has(wharfAccount)) continue;
    wharfAccountsRead.add(wharfAccount);
    const backend = (opts.backend ?? wharfFor)(scope);
    let requests: WharfHumanRequest[];
    try {
      requests = (await backend.request('requests/reviews')) as WharfHumanRequest[];
    } catch (err) {
      log(`reviews on ${scope.wharf}: requests not read: ${err instanceof Error ? err.message : String(err)}`);
      continue;
    }
    for (const req of Array.isArray(requests) ? requests : []) {
      const item = listReviews().find((i) => latestRound(i)?.wharf?.doc === req.document && latestRound(i)?.wharf?.mine);
      const refused = !item ? 'this boat has no such review' : req.kind === 'review-dismiss' ? await dismiss(item.key)
        : req.kind === 'review-mute' ? await (opts.mute ? opts.mute(item.key) : Promise.resolve(muteReview(item.key))).then((r) => typeof r === 'string' ? r : undefined)
        : req.kind === 'review-unmute' ? await (opts.unmute ? opts.unmute(item.key) : Promise.resolve(unmuteReview(item.key))).then((r) => typeof r === 'string' ? r : undefined)
        : `unknown review request ${req.kind}`;
      try {
        await backend.request(`requests/${req.id}/start`, refused ? { refused: refused.slice(0, 500) } : {}, `${req.id}-${refused ? 'refuse' : 'done'}`);
        log(`${req.document}: ${req.kind} ${refused ? `refused: ${refused}` : 'done'}`);
      } catch (err) {
        log(`${req.document}: ${req.kind} not marked: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }
}
