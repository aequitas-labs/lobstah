import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ensureLayout, latestRound, loadConfig, observeReviewRequest, pendingIds, readReview, REVIEW_ROUND_STATES, writeReview, refreshReviewNotifications, reviewRoundDir } from '@lobstah/core';
import { REVIEW_DECISIONS } from '../../../test/review-decisions.js';
import { glassReviews } from '../src/reviews.js';
import type { GlassReview } from '@lobstah/core';
import { GLASS_PAGE } from '../src/glass-page.generated.js';
import { serveGlass } from '../src/glass.js';
import { lobItems } from '../../../packages/glass-ui/src/glass-lobs.js';
import { reviewSections, reviewStatus, reviewUpdating } from '../../../packages/glass-ui/ui/components/reviews.js';
import { loadGlass } from './glass-dom.js';
import type { GlassDom } from './glass-dom.js';
import { NOW, ago, emptyFleet } from './fixtures/glass-snapshots.js';
import { removeTempDir } from '../../../test/temp-dir.js';

let home: string;
let open: GlassDom[] = [];
let server: Server | undefined;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'lobstah-glass-reviews-'));
  process.env.LOBSTAH_HOME = home;
  ensureLayout();
});
afterEach(async () => {
  await Promise.all(open.map((g) => g.close()));
  open = [];
  if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
  server = undefined;
  removeTempDir(home);
  vi.restoreAllMocks();
  delete process.env.LOBSTAH_HOME;
});

function review(n: number, over: Partial<GlassReview> = {}): GlassReview {
  return {
    key: `review:acme/web#${n}`,
    url: `https://github.com/acme/web/pull/${n}`,
    reviewUrl: `https://app.graphite.com/github/pr/acme/web/${n}`,
    repo: 'acme/web',
    number: n,
    title: `pr ${n}`,
    author: 'dana',
    repoKey: 'web',
    requestedBy: 'dana',
    requestedAt: ago(3600),
    state: 'requested',
    stands: true,
    headSha: 'aaaaaaa1',
    prHeadSha: 'aaaaaaa1',
    ...over,
  };
}

const fleet = () => ({
  ...emptyFleet(),
  focusToken: 'tok',
  reviews: [review(7, { state: 'drafted', staged: true }), review(8, { requestedAt: ago(60) }), review(9, { state: 'stale', reason: 'the head moved' }), review(10, { state: 'posted', stands: false })],
});

async function openCard(g: GlassDom, n: number) {
  (g.$(`#reviews [data-review="review:acme/web#${n}"]`) as unknown as HTMLElement).click();
  await g.settle();
  return g.$('#modalbox')!;
}

describe('the Reviews tab', () => {
  it.each(['cards', 'table', 'detail'])('shows retry timing and offers Retry now and Cancel retry in %s', async view => {
    const requests: Array<{ kind: string }> = [];
    const retryAt = ago(-180_000);
    const g = await loadGlass(GLASS_PAGE, { ...fleet(), reviews: [review(7, { state: 'failed', mode: 'auto-review', attempts: 2, maxAttempts: 4, retryAt })] }, {
      now: NOW, hash: '#reviews', prefs: { view: view === 'table' ? 'table' : 'cards' },
      post: (_url, init) => { requests.push(JSON.parse(init.body)); return { status: 200, body: { ok: true } }; },
    }); open.push(g);
    const scope = view === 'detail' ? await openCard(g, 7) : g.$('#reviews')!;
    expect(scope.textContent).toContain('Attempt 2 of 4 · Retry in 3 min');
    expect(scope.textContent).not.toContain('Retry at');
    const nextRetry = [...scope.querySelectorAll('span[title]')].find(span => span.textContent === 'Retry in 3 min')!;
    expect(nextRetry.getAttribute('title')).toBe(new Date(retryAt).toLocaleString());
    expect(scope.textContent).toContain('Waiting to retry');
    const retry = [...scope.querySelectorAll('button')].find(button => button.textContent?.includes('Retry now'))!;
    expect(retry).toBeDefined();
    (retry as unknown as HTMLElement).click(); await g.settle();
    expect(requests).toContainEqual(expect.objectContaining({ kind: 'review-draft' }));
    if (view !== 'table') {
      const menu = scope.querySelector('[aria-haspopup="menu"]') as unknown as HTMLElement;
      menu.click(); await g.settle();
    }
    const cancel = [...g.document.querySelectorAll('button')].find(button => button.textContent?.includes('Cancel retry'));
    expect(cancel).toBeDefined();
    (cancel as unknown as HTMLElement).click(); await g.settle();
    expect(requests).toContainEqual(expect.objectContaining({ kind: 'review-skip' }));
  });
  it.each([
    ['seconds', ago(-45_000), 'Retry in 45 sec'],
    ['minutes', ago(-150_000), 'Retry in 3 min'],
    ['now', ago(0), 'Retrying now'],
    ['overdue', ago(30_000), 'Retrying now'],
  ])('counts down to the next retry in %s', async (_unit, retryAt, label) => {
    const g = await loadGlass(GLASS_PAGE, { ...fleet(), reviews: [review(7, { state: 'failed', mode: 'auto-review', attempts: 1, maxAttempts: 4, retryAt })] }, { now: NOW, hash: '#reviews', prefs: { view: 'table' } });
    open.push(g);
    expect(g.$('#reviews [data-review="review:acme/web#7"]')?.textContent).toContain(`Attempt 1 of 4 · ${label}`);
  });
  it.each(['cards', 'table', 'detail'])('shows a review that used all its retries as out of retries in %s', async view => {
    const reason = 'the review job failed: wall clock limit (900s) reached';
    const g = await loadGlass(GLASS_PAGE, { ...fleet(), reviews: [review(7, { state: 'failed', mode: 'auto-review', attempts: 4, maxAttempts: 4, reason })] }, {
      now: NOW, hash: '#reviews', prefs: { view: view === 'table' ? 'table' : 'cards' },
    }); open.push(g);
    const scope = view === 'detail' ? await openCard(g, 7) : g.$('#reviews')!;
    expect(scope.textContent).toContain('Out of retries');
    expect(scope.textContent).toContain('Attempt 4 of 4');
    expect([...scope.querySelectorAll('*')].some(node => node.children.length === 0 && node.textContent === 'failed')).toBe(false);
    if (view === 'detail') expect(scope.textContent).toContain(reason);
  });
  it('keeps the plain failed status while retries remain', () => {
    expect(reviewStatus(review(7, { state: 'failed', attempts: 3, maxAttempts: 4 }))).toEqual({ word: 'failed', tone: 'bad' });
    expect(reviewStatus(review(7, { state: 'failed', attempts: 4, maxAttempts: 4 }))).toEqual({ word: 'Out of retries', tone: 'bad' });
    expect(reviewStatus(review(7, { state: 'failed', attempts: 4, maxAttempts: 4, retryAt: ago(-60_000) })).word).toBe('Waiting to retry');
  });
  it.each(['cards', 'table'])('shows stale approval attention and automatic re-approval links in %s', async view => {
    const stale = review(7, { state: 'posted', verdict: 'approve', reReview: { headSha: 'bbbbbbb2', at: ago(30) }, stands: true });
    const automatic = review(8, { state: 'posted', verdict: 'approve', autoReapproved: true, stands: false, postedAt: ago(10), postedReviewUrl: 'https://github.com/acme/web/pull/8#pullrequestreview-20' });
    const g = await loadGlass(GLASS_PAGE, { ...fleet(), reviews: [stale, automatic] }, { now: NOW, hash: '#reviews', prefs: { view } }); open.push(g);
    expect(g.$('#reviews [data-review="review:acme/web#7"]')?.textContent).toContain('re-review needed');
    expect(g.$('#reviews [data-review="review:acme/web#8"]')?.textContent).toContain('automatically re-approved');
    expect(g.$('#reviews a[href="https://github.com/acme/web/pull/8#pullrequestreview-20"]')).not.toBeNull();
    expect(g.$('#tabs [data-tab="reviews"] .dbadge')?.textContent).toBe('1');
    await openCard(g, 7);
    expect(g.$('.pr-view-chips')?.textContent).toContain('re-review needed');
  });

  it.each(['cards', 'table'])('excludes the live #2919 withdrawn notification and marks every counted %s item until opened', async view => {
    const withdrawn = review(2919, { state: 'withdrawn', stands: false, title: 'Add the deterministic pricing aggregate node', notification: { kind: 'draft-ready', at: ago(30), text: 'Draft ready: #2919 Add the deterministic pricing aggregate node · request changes · 2 blocking' } });
    let rows = [withdrawn, review(7, { state: 'drafted', verdict: 'comment', notification: { kind: 'draft-ready', at: ago(30), text: 'Draft ready' } }), review(8, { state: 'failed' }), review(9, { state: 'stale' })];
    const snapshot = () => ({ ...fleet(), reviews: rows });
    const g = await loadGlass(GLASS_PAGE, snapshot(), {
      now: NOW, hash: '#reviews', prefs: { view },
      post: (_url, init) => {
        const request = JSON.parse(init.body);
        if (request.kind === 'review-seen') {
          rows = rows.map(row => row.key === request.payload.key ? { ...row, seenAt: ago(0) } : row);
          g.serve(snapshot());
        }
        return { status: 200, body: { ok: true } };
      },
    }); open.push(g);
    expect(g.$('#tabs [data-tab="reviews"] .dbadge')?.textContent).toBe('2');
    expect(g.$('.bbitem[href="#reviews"] .dbadge')?.textContent).toBe('2');
    expect(g.$$('#reviews [data-review-unread]')).toHaveLength(2);
    expect(g.$('#reviews [data-review="review:acme/web#2919"] [data-review-unread]')).toBeNull();
    expect(g.$('#reviews [data-review="review:acme/web#7"] [data-review-unread]')?.textContent).toContain('Ready to post');
    (g.$('#reviews [data-review="review:acme/web#7"]') as unknown as HTMLElement).click(); await g.settle();
    expect(g.$('#tabs [data-tab="reviews"] .dbadge')?.textContent).toBe('1');
    (g.$('.detail-close') as unknown as HTMLElement).click(); await g.settle();
    expect(g.$$('#reviews [data-review-unread]')).toHaveLength(1);
    const reload = await loadGlass(GLASS_PAGE, snapshot(), { now: NOW, hash: '#reviews', prefs: { view } }); open.push(reload);
    expect(reload.$('#tabs [data-tab="reviews"] .dbadge')?.textContent).toBe('1');
  });
  it.each(['cards', 'table'])('shows needs your call in %s until every decision has an answer', async view => {
    const r = review(7, { state: 'drafted', verdict: 'approve', decisions: REVIEW_DECISIONS });
    const g = await loadGlass(GLASS_PAGE, { ...fleet(), reviews: [r] }, { now: NOW, hash: '#reviews', prefs: { view } });
    open.push(g);
    expect(g.$('#reviews')?.textContent).toContain('needs your call');
    const button = g.$$('#reviews button').find(button => button.textContent === 'Approve')!;
    expect(button.hasAttribute('disabled')).toBe(true);
    g.serve({ ...fleet(), reviews: [{ ...r, decisionAnswers: { 'rollout-owner': { optionId: 'product' }, 'existing-users': { text: 'Ask each user.' } } }] });
    await g.poll();
    expect(g.$('#reviews')?.textContent).not.toContain('needs your call');
    expect(g.$$('#reviews button').find(button => button.textContent === 'Approve')?.hasAttribute('disabled')).toBe(false);
  });
  it.each(['card', 'keyboard', 'row'])('opening a review by %s acknowledges its lob and decrements only its badge', async (entry) => {
    const d = {
      ...fleet(),
      attention: [7, 8].map(n => ({
        kind: 'review' as const, key: `review:acme/web#${n}`, id: `review:acme/web#${n}`,
        lane: 'chore' as const, verb: 'ready', stateHash: `round-${n}`, ageSecs: 60,
        note: `Review ${n} is ready`, prUrl: `https://github.com/acme/web/pull/${n}`,
      })),
      reviews: [review(7, { state: 'drafted', staged: true }), review(8)],
    };
    const g = await loadGlass(GLASS_PAGE, d, {
      now: NOW, hash: '#reviews', prefs: { view: entry === 'row' ? 'table' : 'cards', lobs: true },
      post: (_url, init) => {
        const request = JSON.parse(init.body);
        return { status: 200, body: { ok: true, acked: request.payload.items?.map((item: { key: string; stateHash: string }) => ({ ...item, at: new Date(NOW).toISOString(), by: 'glass' })) } };
      },
    });
    open.push(g);
    expect(g.$('#tabs [data-tab="reviews"] .dbadge')?.textContent).toBe('2');
    expect(g.$$('#lobs .lob')).toHaveLength(2);
    const card = g.$('[data-review="review:acme/web#7"]')!;
    if (entry === 'keyboard') card.dispatchEvent(new g.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }) as unknown as Event);
    else (card as unknown as HTMLElement).click();
    await g.settle();
    const [ack] = g.posts();
    expect(ack!.headers['x-lobstah-token']).toBe('tok');
    expect(JSON.parse(ack!.body)).toEqual({ kind: 'attention-ack', payload: { items: [{ key: 'review:acme/web#7', stateHash: 'round-7' }] } });
    expect(g.posts()).toHaveLength(1);
    expect(g.$('#tabs [data-tab="reviews"] .dbadge')?.textContent).toBe('1');
    expect(g.$('[data-review="review:acme/web#7"]')?.classList.contains('seen')).toBe(true);
    expect(g.$$('#lobs .lob')).toHaveLength(1);
    expect(g.$('#lobs')?.textContent).toContain('Review 8 is ready');
    expect(g.window.location.hash).toBe('#pr/pr%3Aacme%2Fweb%237');
    expect(g.$('.detail-frame')?.textContent).toContain('Open draft');
  });

  it.each([['approve', 'Approve', 'review-approve'], ['request_changes', 'Request changes', 'review-request-changes'], ['comment', 'Publish comment', 'review-comment']] as const)('labels the %s button with its verdict and sends only that explicit action', async (verdict, label, kind) => {
    const r = review(7, { state: 'drafted', verdict, needsYou: verdict === 'approve', summary: 'Reviewed summary', blocking: verdict === 'request_changes' ? [{ path: 'src/a.ts', line: 12, body: 'Race condition' }] : [] });
    const g = await loadGlass(GLASS_PAGE, { ...emptyFleet(), focusToken: 'tok', reviews: [r] }, { now: NOW, prefs: { view: 'cards' }, post: () => ({ status: 200, body: { ok: true } }) });
    open.push(g); await g.go('#reviews');
    if (verdict === 'approve') expect(g.$$('#reviews .gstate .gchip').map((c) => c.textContent)).toEqual(['Open', '● Ready to post']);
    const box = await openCard(g, 7);
    expect(box.textContent).toContain(label);
    expect(box.textContent).toContain('Reviewed summary');
    if (verdict === 'request_changes') expect(box.textContent).toContain('src/a.ts:12');
    if (verdict === 'approve') expect(box.textContent).toContain('Ready to post');
    ([...box.querySelectorAll('button')].find(b => b.textContent === label) as unknown as HTMLElement).click();
    await g.settle();
    expect(g.posts().map(p => JSON.parse(p.body))).toContainEqual({ kind, payload: { key: r.key } });
    expect(g.opened()).toHaveLength(0);
  });

  it('counts and marks only visible open rounds, ahead of other rows', async () => {
    const notification = { kind: 'draft-ready' as const, at: ago(30), text: 'Ready' };
    const g = await loadGlass(GLASS_PAGE, { ...emptyFleet(), reviews: [
      review(1, { state: 'withdrawn', prState: 'CLOSED', stands: false, notification }),
      review(2, { state: 'posted', stands: false, requestedAt: ago(1) }),
      review(3, { state: 'drafted', stands: false, notification }),
    ] }, { now: NOW, hash: '#reviews', prefs: { view: 'table' } });
    open.push(g);
    expect(g.$('#tabs [data-tab="reviews"] .dbadge')?.textContent).toBe('1');
    expect(g.$$('#reviews [data-review]')[0]?.getAttribute('data-review')).toBe('review:acme/web#3');
    expect(g.$('[data-review="review:acme/web#3"] [aria-label="Needs attention"]')).not.toBeNull();
    expect(g.$('[data-review="review:acme/web#1"] [aria-label="Needs attention"]')).toBeNull();
  });

  it.each(['drafted', 'dismissed', 'posted'] as const)('Approve anyway confirms in the page before approving a %s round', async state => {
    const r = review(7, { state, verdict: 'request_changes', blocking: [{ path: 'a.ts', line: 1, body: 'Race' }] });
    const g = await loadGlass(GLASS_PAGE, { ...emptyFleet(), focusToken: 'tok', reviews: [r] }, { now: NOW, hash: '#reviews', prefs: { view: 'cards' }, post: () => ({ status: 200, body: { ok: true } }) });
    open.push(g);
    (g.$('#reviews [aria-label="More actions"]') as unknown as HTMLElement).click(); await g.settle();
    ([...g.$$('#reviews [role="menuitem"]')].find(button => button.textContent?.includes('Approve anyway')) as unknown as HTMLElement).click(); await g.settle();
    expect(g.posts()).toEqual([]);
    const dialog = g.$('[role="dialog"]')!;
    expect(dialog.textContent).toContain('without the draft’s comments or findings');
    ([...dialog.querySelectorAll('button')].find(button => button.textContent === 'Approve anyway') as unknown as HTMLElement).click(); await g.settle();
    expect(g.posts().map(post => JSON.parse(post.body))).toContainEqual({ kind: 'review-approve-anyway', payload: { key: r.key } });
  });

  for (const source of ['card', 'view'] as const) {
    for (const outcome of ['success', 'refusal', 'network error'] as const) {
      it.each([
        ['approve', 'Approve', 'review-approve'],
        ['request_changes', 'Request changes', 'review-request-changes'],
        ['comment', 'Publish comment', 'review-comment'],
      ] as const)(`shares %s progress from the ${source} and clears it after ${outcome}`, async (verdict, label, kind) => {
        let finish!: () => void;
        const pending = new Promise<void>((resolve) => { finish = resolve; });
        const r = review(7, { state: 'drafted', verdict });
        const g = await loadGlass(GLASS_PAGE, { ...emptyFleet(), focusToken: 'tok', reviews: [r, review(8, { state: 'drafted', verdict })] }, {
          now: NOW, hash: '#reviews', prefs: { view: 'cards' },
          post: async (_url, init) => {
            if (JSON.parse(init.body).kind !== kind) return { status: 200, body: { ok: true } };
            await pending;
            if (outcome === 'network error') throw new Error('Offline');
            return outcome === 'success' ? { status: 200, body: { ok: true } } : { status: 409, body: { ok: false, reason: 'Try again.' } };
          },
        });
        open.push(g);
        await openCard(g, 7);
        const scopes = ['#reviews [data-review="review:acme/web#7"]', '.detail-actions'];
        const buttons = () => scopes.map((scope) => g.$$(scope + ' button').find((button) => button.textContent === label || button.getAttribute('aria-busy') === 'true')!);
        (buttons()[source === 'card' ? 0 : 1] as unknown as HTMLElement).click();
        await g.settle();
        for (const button of buttons()) {
          expect(button.getAttribute('aria-busy')).toBe('true');
          expect(button.hasAttribute('disabled')).toBe(true);
        }
        expect(g.$('#reviews [data-review="review:acme/web#8"] [aria-busy="true"]')).toBeNull();
        finish(); await g.settle();
        for (const button of buttons()) {
          expect(button.getAttribute('aria-busy')).toBeNull();
          expect(button.hasAttribute('disabled')).toBe(false);
        }
        expect(g.posts().filter((post) => JSON.parse(post.body).kind === kind)).toHaveLength(1);
      });
    }
  }

  it.each(['review-skip', 'review-approve-anyway'] as const)('shares menu progress for %s between the PR view and card', async (kind) => {
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => { finish = resolve; });
    const r = review(7, { state: 'drafted', verdict: 'request_changes' });
    const g = await loadGlass(GLASS_PAGE, { ...emptyFleet(), focusToken: 'tok', reviews: [r] }, {
      now: NOW, hash: '#reviews', prefs: { view: 'cards' },
      post: async (_url, init) => {
        if (JSON.parse(init.body).kind === kind) await pending;
        return { status: 200, body: { ok: true } };
      },
    });
    open.push(g);
    await openCard(g, 7);
    (g.$('.detail-actions .splitcaret') as unknown as HTMLElement).click(); await g.settle();
    const label = kind === 'review-skip' ? 'Dismiss' : 'Approve anyway';
    (g.$$('.detail-actions [role="menuitem"]').find((button) => button.textContent === label) as unknown as HTMLElement).click(); await g.settle();
    if (kind === 'review-approve-anyway') {
      (g.$$('.dialog-actions button').find((button) => button.textContent === label) as unknown as HTMLElement).click(); await g.settle();
    }
    for (const scope of ['#reviews [data-review]', '.detail-actions']) expect(g.$(scope + ' .splitcaret')?.getAttribute('aria-busy')).toBe('true');
    finish(); await g.settle();
    expect(g.$('#reviews [aria-busy="true"], .detail-actions [aria-busy="true"]')).toBeNull();
    expect(g.posts().filter((post) => JSON.parse(post.body).kind === kind)).toHaveLength(1);
  });

  it('posts a drafted verdict from the card in one click and shows its success message', async () => {
    const r = review(7, { state: 'drafted', staged: true, verdict: 'approve' });
    const g = await loadGlass(GLASS_PAGE, { ...emptyFleet(), focusToken: 'tok', reviews: [r] }, {
      now: NOW,
      prefs: { view: 'cards' },
      post: () => ({ status: 200, body: { ok: true } }),
    });
    open.push(g);
    await g.go('#reviews');
    const card = g.$('#reviews [data-review="review:acme/web#7"]')!;
    expect(card.textContent).not.toContain('Keep');
    expect(card.textContent).not.toContain('Post approval');
    const action = card.querySelector('.gactions button') as unknown as HTMLElement;
    action.click();
    await g.settle();
    expect(g.posts().map((p) => JSON.parse(p.body))).toContainEqual({ kind: 'review-approve', payload: { key: r.key } });
    expect(g.$$('.toast-content').map((status) => status.textContent)).toContain('Approved #7');
  });

  it.each(['cards', 'table', 'detail'])('keeps automatic refresh quiet and disables publishing in %s', async view => {
    const r = review(7, { state: 'requested', updating: true, reason: 'stage failed: internal diagnostic', notification: { kind: 'draft-ready', at: ago(0), text: 'Old draft' } });
    const g = await loadGlass(GLASS_PAGE, { ...emptyFleet(), reviews: [r] }, {
      now: NOW, prefs: { view: view === 'table' ? 'table' : 'cards' }, hash: view === 'detail' ? '#pr/pr%3Aacme%2Fweb%237' : '#reviews',
    }); open.push(g);
    const scope = g.$(view === 'detail' ? '.detail-frame' : '#reviews')!;
    expect(scope.textContent).toContain('Updating');
    expect(scope.textContent).not.toContain('internal diagnostic'); expect(scope.textContent).not.toContain('Re-draft');
    expect(g.$$('#reviews [data-review-unread]')).toEqual([]);
    const button = [...scope.querySelectorAll('button')].find(button => button.textContent === 'Updating…')!;
    expect(button.hasAttribute('disabled')).toBe(true);
    expect(g.$$('.toast-content')).toEqual([]); expect(g.posts()).toEqual([]);
  });

  it.each(['cards', 'detail'])('shows a draft GitHub refused to stage in %s with Retry and Dismiss, not Updating', async view => {
    const r = review(7, { state: 'drafted', verdict: 'request_changes', reason:
      'stage failed: GitHub POST /repos/acme/web/pulls/7/reviews: 422 {"message":"Unprocessable Entity","errors":["Path could not be resolved"],"status":"422"}' });
    const g = await loadGlass(GLASS_PAGE, { ...emptyFleet(), focusToken: 'tok', reviews: [r] }, {
      now: NOW, prefs: { view: 'cards' }, hash: view === 'detail' ? '#pr/pr%3Aacme%2Fweb%237' : '#reviews',
      post: () => ({ status: 200, body: { ok: true } }),
    }); open.push(g);
    const scope = g.$(view === 'detail' ? '.detail-frame' : '#reviews')!;
    expect(scope.textContent).toContain("Couldn't stage: GitHub couldn't place an inline comment");
    expect(scope.textContent).not.toContain('Updating');
    expect(scope.textContent).not.toContain('422');
    (scope.querySelector('.splitcaret') as unknown as HTMLElement).click(); await g.settle();
    expect(g.$$('[role="menuitem"]').map(item => item.textContent)).toContain('Dismiss');
    ([...scope.querySelectorAll('button')].find(button => button.textContent === 'Retry') as unknown as HTMLElement).click(); await g.settle();
    expect(g.posts().map(post => JSON.parse(post.body))).toContainEqual({ kind: 'review-stage', payload: { key: r.key } });
  });

  it('labels stage and post failures by step and stops counting them as updating', () => {
    const stageFailed = review(7, { state: 'drafted', reason: 'stage failed: GitHub POST /repos/acme/web/pulls/7/reviews: 422 {"message":"Validation Failed"}' });
    const postFailed = review(7, { state: 'drafted', reason: "post failed: GitHub couldn't be reached. Try again in a moment." });
    expect(reviewUpdating(stageFailed)).toBe(false);
    expect(reviewStatus(stageFailed)).toEqual({ word: "Couldn't stage: Validation Failed", tone: 'bad' });
    expect(reviewStatus(postFailed)).toEqual({ word: "Couldn't post: GitHub couldn't be reached", tone: 'bad' });
    expect(reviewStatus({ ...stageFailed, updating: true }).word).toBe('Updating');
  });

  it.each(['cards', 'table', 'detail'])('quietly updates a stale draft instead of asking for manual re-drafting in %s', async (view) => {
    const r = review(7, { state: 'drafted', verdict: 'request_changes' });
    const g = await loadGlass(GLASS_PAGE, { ...emptyFleet(), focusToken: 'tok', reviews: [r] }, {
      now: NOW, prefs: { view: view === 'table' ? 'table' : 'cards' },
      hash: view === 'detail' ? '#pr/pr%3Aacme%2Fweb%237' : '#reviews',
      post: (_url, init) => ({ status: JSON.parse(init.body).kind === 'review-request-changes' ? 409 : 200,
        body: JSON.parse(init.body).kind === 'review-request-changes'
          ? { ok: false, reason: `${r.key}: the draft is stale; re-draft it before publishing` }
          : { ok: true } }),
    });
    open.push(g);
    const scope = () => g.$(view === 'detail' ? '.detail-frame' : '#reviews')!;
    const publish = [...scope().querySelectorAll('button')].find(b => b.textContent === 'Request changes')!;
    (publish as unknown as HTMLElement).click(); await g.settle();
    expect(g.$$('.toast-content')).toHaveLength(0);
    expect(scope().querySelector('[role="alert"]')).toBeNull();
    expect(scope().textContent).toContain('Updating');
    const updating = [...scope().querySelectorAll('button')].find(button => button.textContent === 'Updating…')!;
    expect(updating.hasAttribute('disabled')).toBe(true);
    expect(scope().textContent).not.toContain('Re-draft');
    expect(g.posts().map(post => JSON.parse(post.body).kind).filter(kind => ['review-approve', 'review-comment', 'review-request-changes'].includes(kind))).toEqual(['review-request-changes']);
  });

  it.each([
    ['the newest round is drafting; there is no draft to post', 'This draft is being prepared. Wait for it to finish before publishing.'],
    ['this round is already posted', 'This review has already been published.'],
    ['GitHub POST /repos/acme/web/pulls/7/reviews: 422 internal diagnostics', 'This review could not be changed. Try again.'],
  ])('toasts other publish failures without CLI diagnostics: %s', async (reason, message) => {
    const r = review(7, { state: 'drafted', verdict: 'approve' });
    const g = await loadGlass(GLASS_PAGE, { ...emptyFleet(), focusToken: 'tok', reviews: [r] }, {
      now: NOW, hash: '#reviews', prefs: { view: 'cards' },
      post: () => ({ status: 409, body: { ok: false, reason: `${r.key}: ${reason}` } }),
    });
    open.push(g);
    (g.$('#reviews .gactions button') as unknown as HTMLElement).click(); await g.settle();
    expect(g.$('.toast-content')?.textContent).toBe(message);
    expect(g.$('#reviews [role="alert"]')).toBeNull();
  });

  it('toasts menu failures without announcing success or showing inline errors', async () => {
    const r = review(7, { state: 'drafted' });
    const g = await loadGlass(GLASS_PAGE, { ...emptyFleet(), focusToken: 'tok', reviews: [r] }, {
      now: NOW, hash: '#reviews', prefs: { view: 'cards' },
      post: () => ({ status: 409, body: { ok: false, reason: `${r.key}: this review was already sent from the review tool` } }),
    });
    open.push(g);
    (g.$('#reviews .splitcaret') as unknown as HTMLElement).click(); await g.settle();
    const redraft = g.$$('#reviews button').find(b => b.textContent === 'Re-draft')!;
    (redraft as unknown as HTMLElement).click(); await g.settle();
    (g.$$('.redraft-dialog button').find(b => b.textContent === 'Re-draft') as unknown as HTMLElement).click(); await g.settle();
    expect(g.$$('.toast-content').map(t => t.textContent)).toEqual(['This review has already been published.']);
    expect(g.$('#reviews [role="alert"]')).toBeNull();
    expect(g.$('.redraft-dialog')).not.toBeNull();
  });

  describe('Re-draft asks for notes first', () => {
    const redraftPosts = (g: GlassDom) => g.posts().map(post => JSON.parse(post.body) as { kind: string; payload: Record<string, unknown> }).filter(post => post.kind === 'review-redraft');
    const typeNotes = async (g: GlassDom, notes: string) => {
      const field = g.$('.redraft-dialog textarea') as unknown as HTMLTextAreaElement;
      field.value = notes;
      field.dispatchEvent(new (g.window as unknown as { Event: typeof Event }).Event('input'));
      await g.settle();
    };
    const sendRedraft = async (g: GlassDom) => {
      (g.$$('.redraft-dialog button').find(b => b.textContent === 'Re-draft') as unknown as HTMLElement).click();
      await g.settle();
    };
    async function openSheet(view: 'cards' | 'table', r: GlassReview) {
      const g = await loadGlass(GLASS_PAGE, { ...emptyFleet(), focusToken: 'tok', reviews: [r] }, {
        now: NOW, hash: '#reviews', prefs: { view }, post: () => ({ status: 200, body: { ok: true } }),
      });
      open.push(g);
      if (view === 'cards') { (g.$('#reviews .splitcaret') as unknown as HTMLElement).click(); await g.settle(); }
      (g.$$('#reviews button').find(b => b.textContent === 'Re-draft') as unknown as HTMLElement).click();
      await g.settle();
      return g;
    }

    it.each(['cards', 'table'] as const)('opens the sheet from %s and sends nothing until Re-draft', async view => {
      const g = await openSheet(view, review(7, { state: 'drafted' }));
      expect(g.$('.redraft-dialog h3')?.textContent).toBe('Re-draft #7');
      expect(g.$('.redraft-dialog textarea')).not.toBeNull();
      expect(redraftPosts(g)).toEqual([]);
      (g.$$('.redraft-dialog button').find(b => b.textContent === 'Cancel') as unknown as HTMLElement).click(); await g.settle();
      expect(g.$('.redraft-dialog')).toBeNull();
      expect(redraftPosts(g)).toEqual([]);
    });

    it('sends trimmed notes with the redraft and closes the sheet', async () => {
      const g = await openSheet('cards', review(7, { state: 'drafted' }));
      await typeNotes(g, '  Focus on the retry loop.\n');
      await sendRedraft(g);
      expect(redraftPosts(g)).toEqual([{ kind: 'review-redraft', payload: { key: 'review:acme/web#7', notes: 'Focus on the retry loop.' } }]);
      expect(g.$('.redraft-dialog')).toBeNull();
      expect(g.$$('.toast-content').map(t => t.textContent)).toEqual(['Draft requested']);
    });

    it('sends only the key when the notes are empty', async () => {
      const g = await openSheet('table', review(7, { state: 'drafted' }));
      await typeNotes(g, '   ');
      await sendRedraft(g);
      expect(redraftPosts(g)).toEqual([{ kind: 'review-redraft', payload: { key: 'review:acme/web#7' } }]);
    });

    it.each(['cards', 'table'] as const)('shows the round’s notes in %s', async view => {
      const g = await loadGlass(GLASS_PAGE, { ...emptyFleet(), focusToken: 'tok', reviews: [review(7, { state: 'drafting', reviewerNotes: 'Focus on the retry loop.' })] }, { now: NOW, hash: '#reviews', prefs: { view } });
      open.push(g);
      expect(g.$('#reviews [data-review="review:acme/web#7"] .rv-notes')?.textContent).toBe('Your notes: Focus on the retry loop.');
    });

    it.each(['cards', 'table'] as const)('shows whether each note is met in %s', async view => {
      const requirements = [
        { id: 'note-1', note: 'Focus on the retry loop.', met: true, reason: 'The retry loop backs off.' },
        { id: 'note-2', note: 'We do want screenshot evidence.', met: false, reason: 'The PR has no screenshots.', findingId: 'screenshots' },
      ];
      const g = await loadGlass(GLASS_PAGE, { ...emptyFleet(), focusToken: 'tok', reviews: [review(7, { state: 'drafted', verdict: 'request_changes', reviewerNotes: 'Focus on the retry loop.\nWe do want screenshot evidence.', requirements })] }, { now: NOW, hash: '#reviews', prefs: { view } });
      open.push(g);
      const row = '#reviews [data-review="review:acme/web#7"]';
      expect(g.$(`${row} .rv-notes`)?.textContent).toBe('Your notes:');
      expect([...g.$$(`${row} .rv-note-check`)].map(line => [line.textContent, line.classList.contains('ok') ? 'ok' : 'bad'])).toEqual([
        ['Met: Focus on the retry loop. — The retry loop backs off.', 'ok'],
        ['Not met: We do want screenshot evidence. — The PR has no screenshots.', 'bad'],
      ]);
    });
  });

  it.each(['cards', 'table', 'detail'].flatMap(view => ['approve', 'comment', 'request_changes'].map(verdict => [view, verdict])))('disables publishing while preparing a %s %s draft', async (view, verdict) => {
    const r = review(7, { state: 'drafting', verdict: verdict as GlassReview['verdict'] });
    const g = await loadGlass(GLASS_PAGE, { ...emptyFleet(), focusToken: 'tok', reviews: [r] }, {
      now: NOW, prefs: { view: view === 'table' ? 'table' : 'cards' },
      hash: view === 'detail' ? '#pr/pr%3Aacme%2Fweb%237' : '#reviews',
      post: () => ({ status: 200, body: { ok: true } }),
    });
    open.push(g);
    const scope = g.$(view === 'detail' ? '.detail-frame' : '#reviews')!;
    const preparing = [...scope.querySelectorAll('button')].find(b => b.textContent === 'Preparing draft…')!;
    expect(preparing).toBeTruthy();
    expect(preparing.disabled).toBe(true);
    (preparing as unknown as HTMLElement).click(); await g.settle();
    expect(g.posts()).toEqual([]);
  });

  it('legacy deep links open Reviews despite stored filters and leave the draft pending', async () => {
    const r = review(7, { state: 'drafted', verdict: 'approve', needsYou: true, seenAt: ago(10) });
    const g = await loadGlass(GLASS_PAGE, { ...emptyFleet(), focusToken: 'tok', reviews: [r] }, { now: NOW, prefs: { view: 'cards', repo: 'other', q: 'unrelated' }, post: () => ({ status: 200, body: { ok: true } }) });
    open.push(g); await g.go('#review-review%3Aacme%2Fweb%237');
    expect(g.$('#tabs a[data-tab="reviews"]')?.classList.contains('on')).toBe(true);
    expect(g.$('[data-review]')?.classList.contains('seen')).toBe(true);
    expect(g.$('#reviews')?.textContent).toContain('Ready to post');
    expect(g.posts()).toEqual([]);
    expect(g.$('#tabs a[data-tab="reviews"] .dbadge')).toBeNull();
  });

  it('puts mute in the card menu, keeps unmute on the bar, and links to a posted review', async () => {
    const post = () => ({ status: 200, body: { ok: true } });
    const g = await loadGlass(GLASS_PAGE, { ...emptyFleet(), focusToken: 'tok', reviews: [review(7), review(8, { state: 'posted', stands: false, postedAt: ago(60), postedReviewUrl: 'https://github.com/acme/web/pull/8#pullrequestreview-88' })] }, { now: NOW, prefs: { view: 'cards' }, post });
    open.push(g); await g.go('#reviews');
    const openCard = g.$('#reviews [data-review="review:acme/web#7"]')!;
    expect(openCard.querySelector('.gactions')?.textContent).not.toContain('Mute PR');
    (openCard.querySelector('.splitcaret') as unknown as HTMLElement).click(); await g.settle();
    const mute = [...openCard.querySelectorAll('.cmenulist [role="menuitem"]')].find(button => button.textContent === 'Mute PR') as unknown as HTMLElement;
    mute.click(); await g.settle();
    expect(g.posts().map(p => JSON.parse(p.body))).toContainEqual({ kind: 'review-mute', payload: { key: 'review:acme/web#7' } });
    expect(g.$$('.toast-content').map(status => status.textContent)).toContain('Muted');
    (openCard.querySelector('.splitcaret') as unknown as HTMLElement).click(); await g.settle();
    const skip = [...openCard.querySelectorAll('.cmenulist [role="menuitem"]')].find(button => button.textContent === 'Skip') as unknown as HTMLElement;
    skip.click(); await g.settle();
    expect(g.posts().map(p => JSON.parse(p.body))).toContainEqual({ kind: 'review-skip', payload: { key: 'review:acme/web#7' } });
    expect(g.$$('.toast-content').map(status => status.textContent)).toContain('Dismissed');
    const closedCard = g.$('#reviews [data-review="review:acme/web#8"]')!;
    expect(closedCard.querySelector('.split-menu-only')).toBeTruthy();
    (closedCard.querySelector('.splitmore') as unknown as HTMLElement).click(); await g.settle();
    expect([...closedCard.querySelectorAll('.cmenulist [role="menuitem"]')].map(button => button.textContent)).toEqual(['Approve anyway', 'Mute PR']);
    const posted = g.$('#reviews a[href="https://github.com/acme/web/pull/8#pullrequestreview-88"]');
    expect(posted?.textContent).toContain('Posted');

    const muted = await loadGlass(GLASS_PAGE, { ...emptyFleet(), focusToken: 'tok', reviews: [review(7, { mutedAt: ago(30) })] }, { now: NOW, prefs: { view: 'cards' }, post });
    open.push(muted); await muted.go('#reviews');
    const unmute = muted.$$('#reviews button').find(button => button.textContent === 'Unmute') as unknown as HTMLElement;
    expect(unmute).toBeTruthy();
    expect(unmute.querySelector('svg.acticon[aria-hidden="true"]')).toBeTruthy();
    expect(muted.$('#reviews .gactions .badge')).toBeNull();
    unmute.click(); await muted.settle();
    expect(muted.posts().map(p => JSON.parse(p.body))).toContainEqual({ kind: 'review-unmute', payload: { key: 'review:acme/web#7' } });
  });
  it('shows every round state, cached author avatars, and the pending review link', async () => {
    const d = { ...fleet(), reviews: REVIEW_ROUND_STATES.map((state, i) => review(20 + i, {
      state, stands: ['requested', 'drafted', 'stale', 'failed'].includes(state),
      asker: 'dana', askerName: 'Dana Developer', askerAvatarUrl: 'https://avatars.githubusercontent.com/u/7?v=4',
      automatic: true, reviewUrl: `linear://review/acme/web/pull/${20 + i}`,
      ...(state === 'drafted' ? { staged: true, stagedReviewUrl: 'https://github.com/acme/web/pull/22#pullrequestreview-99' } : {}),
    })) };
    const g = await loadGlass(GLASS_PAGE, d, { now: NOW, prefs: { view: 'cards' } });
    open.push(g);
    await g.go('#reviews');
    const chips = g.$$('#reviews .gstate .gchip').map((b) => b.textContent?.replace(/^● /, ''));
    for (const state of REVIEW_ROUND_STATES) expect(chips).toContain(state === 'drafted' ? 'Ready to post' : state === 'stale' ? 'stale: re-drafting' : state === 'returned' ? 'no new changes' : state === 'merged' ? 'Merged' : state === 'closed' ? 'Closed' : state);
    const drafted = 20 + REVIEW_ROUND_STATES.indexOf('drafted');
    const draftLink = g.$(`#reviews [data-review="review:acme/web#${drafted}"] .gactions a`)!;
    expect([draftLink.getAttribute('aria-label'), draftLink.getAttribute('href')]).toEqual(['Open draft', 'https://github.com/acme/web/pull/22#pullrequestreview-99']);
    const firstOpen = g.$('#reviews .card .gactions a') as unknown as HTMLElement;
    expect(firstOpen.getAttribute('href')).toContain('linear://review/');
    const box = await openCard(g, drafted);
    expect(box.querySelector('.rv-person img')?.getAttribute('src')).toContain('avatars.githubusercontent.com/u/7');
    expect(box.querySelector('.rv-person')?.textContent).toContain('Dana Developer');
    expect(box.querySelector('.rv-staged')?.getAttribute('href')).toContain('#pullrequestreview-99');
    (box.querySelector('.splitcaret') as unknown as HTMLElement).click();
    await g.settle();
    expect([...box.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Dismiss')?.getAttribute('title')).toContain('does not decline the review on GitHub');
    box.querySelector('.rv-person img')!.dispatchEvent(new g.window.Event('error'));
    await g.settle();
    expect(g.$('#modalbox .rv-person .rv-initials')?.textContent).toBe('DD');
  });

  it('shows the setup command when disabled and review settings as text when enabled', async () => {
    const disabled = await loadGlass(GLASS_PAGE, { ...emptyFleet(), reviewSetup: { enabled: false, mode: 'notify', running: false } }, { now: NOW });
    open.push(disabled);
    await disabled.go('#reviews');
    expect(disabled.$('#reviews')?.textContent).toContain('lobstah setup reviews');
    const g = await loadGlass(GLASS_PAGE, { ...fleet(), reviewSetup: { enabled: true, mode: 'notify', identity: 'chris', running: true } }, { now: NOW, post: () => ({ status: 200, body: { ok: true } }) });
    open.push(g);
    await g.go('#reviews');
    expect(g.$$('#reviews button').some((b) => b.textContent === 'Review (draft)')).toBe(false);
    expect(g.$('#reviews .rv-controls')?.textContent).toContain('Review mode · default: Notify');
    expect(g.$('#reviews .rv-controls')?.textContent).toContain('Publish: off');
    expect(g.$$('#reviews .rv-controls input, #reviews .rv-controls select, #reviews .rv-controls button')).toEqual([]);
    expect(g.posts().some(p => JSON.parse(p.body).kind === 'review-mode')).toBe(false);
  });

  it('shows grounds and per-repo auto-post choices under Configuration', async () => {
    const g = await loadGlass(GLASS_PAGE, { ...emptyFleet(), reviewSetup: { enabled: true, mode: 'auto-draft', autoPostApprove: 'ask', autoPostRequestChanges: 'ask', running: true, perRepo: { web: { mode: 'auto-draft', publish: false, autoPostApprove: 'auto-post', autoPostRequestChanges: 'ask', overridden: true } } } }, {
      now: NOW,
      settings: { file: '~/.lobstah/config.toml', versions: { rows: [], match: true, text: 'Versions match' }, grounds: [], repos: [], sections: [] },
    });
    open.push(g); await g.go('#settings');
    expect(g.$('#settings')?.textContent).toContain('Review posting');
    expect(g.$('#settings')?.textContent).toContain('Default');
    expect(g.$('#settings')?.textContent).toContain('Approve: ask · Request changes: ask');
    expect(g.$('#settings')?.textContent).toContain('Approve: auto-post · Request changes: ask');
  });

  it('a workflow request names the PR author and uses the configured review tool', () => {
    observeReviewRequest({
      pr: { owner: 'acme', repo: 'web', number: 7, url: 'https://github.com/acme/web/pull/7', title: 't', author: 'dana', authorName: 'Dana Developer', authorAvatarUrl: 'https://avatars.githubusercontent.com/u/7?v=4', headSha: 'aaaaaaa1' },
      round: { id: 'RRE_7', requestedAt: ago(60), requestedBy: 'github-actions' },
    });
    expect(glassReviews({ 'acme/web': 'linear-app' })[0]).toMatchObject({ asker: 'dana', askerName: 'Dana Developer', automatic: true, reviewUrl: 'linear://review/acme/web/pull/7' });
  });
  it.each([
    { state: 'dismissed', reReview: false, removed: true },
    { state: 'drafted', reReview: false, removed: true },
    { state: 'posted', reReview: false, removed: false },
    { state: 'posted', reReview: true, removed: false },
  ] as const)('marks a $state round whose request was removed (re-review: $reReview): $removed', ({ state, reReview, removed }) => {
    const { item } = observeReviewRequest({
      pr: { owner: 'acme', repo: 'web', number: 7, url: 'https://github.com/acme/web/pull/7', title: 't', author: 'dana', headSha: 'aaaaaaa1', state: 'OPEN' },
      round: { id: 'RRE_7', requestedAt: ago(60), requestedBy: 'maya' },
    });
    Object.assign(latestRound(item)!, { state, ...(reReview ? { reReview: { headSha: 'bbbbbbb2', at: ago(1) } } : {}) });
    writeReview({ ...item, unseenAt: ago(30) });
    const row = glassReviews()[0]!;
    expect(row.requestRemoved).toBe(removed ? true : undefined);
    if (removed) expect(row.stands).toBe(false);
  });
  it.each(['cards', 'table'])('renders the earlier human requester after a bot re-request in %s', async (view) => {
    const pr = { owner: 'acme', repo: 'web', number: 7, url: 'https://github.com/acme/web/pull/7', title: 't', author: 'dana', headSha: 'aaaaaaa1' };
    observeReviewRequest({ pr, round: { id: 'human', requestedAt: ago(120), requestedBy: 'maya', requestedByName: 'Maya Maintainer', requestedByAvatarUrl: 'https://avatars.githubusercontent.com/u/9?v=4' } });
    observeReviewRequest({ pr, round: { id: 'bot', requestedAt: ago(60), requestedBy: 'github-actions', requestedAutomatically: true } });
    const page = await loadGlass(GLASS_PAGE, { ...emptyFleet(), reviews: glassReviews() }, { now: NOW, hash: '#reviews', prefs: { view } });
    open.push(page);
    const person = page.$(view === 'cards' ? '#reviews .gavatar' : '#reviews .rv-person');
    const label = view === 'cards' ? person?.getAttribute('title') : person?.textContent;
    expect(label).toContain('Maya Maintainer');
    expect(label).not.toContain('github-actions');
    expect(person?.querySelector('img')?.getAttribute('src')).toBe('https://avatars.githubusercontent.com/u/9?v=4');
    if (view === 'table') expect(person?.querySelector('.gchip')?.getAttribute('title')).toBe('A bot re-requested this review');
  });
  it('the repo filter scopes the settings chip and row labels use each repo policy', async () => {
    const g = await loadGlass(GLASS_PAGE, {
      ...fleet(), repos: ['web'],
      reviews: [review(8, { mode: 'on-demand', publish: true })],
      reviewSetup: { enabled: true, mode: 'notify', publish: false, running: true, perRepo: { web: { mode: 'on-demand', publish: true, autoPostApprove: 'ask', autoPostRequestChanges: 'ask', overridden: true } } },
    }, { now: NOW, prefs: { repo: 'web' }, post: () => ({ status: 200, body: { ok: true } }) });
    open.push(g);
    await g.go('#reviews');
    expect(g.$('#reviews')?.textContent).toContain('Review mode · web');
    expect([...g.$$('#f-repo option')].map(o => o.textContent)).toContain('web');
    expect(g.$('#reviews')?.textContent).toContain('Review (publish)');
    expect(g.$('#reviews .rv-controls')?.textContent).toContain('Review mode · web: On-demand');
    expect(g.$('#reviews .rv-controls')?.textContent).toContain('Publish: on');
    expect(g.$$('#reviews .rv-controls input, #reviews .rv-controls select, #reviews .rv-controls button')).toEqual([]);
    expect(g.posts().some(p => JSON.parse(p.body).kind === 'review-mode')).toBe(false);
  });
  it('rows open the PR view; explicit actions send guarded requests', async () => {
    const g = await loadGlass(GLASS_PAGE, fleet(), { now: NOW, post: () => ({ status: 200, body: { ok: true } }) });
    open.push(g);
    await g.go('#reviews');
    expect(g.$('#tabs a[data-tab="reviews"]')?.textContent).toContain('Reviews');
    const rows = g.$$('#reviews tr.rowhead');
    expect(rows.map((r) => r.querySelector('td')?.textContent?.trim())).toEqual(['acme/web#8', 'acme/web#7', 'acme/web#9', 'acme/web#10']);
    expect(rows[1]!.textContent).toContain('Ready to post');
    expect([...rows[1]!.querySelectorAll('button')].map((b) => b.textContent || b.getAttribute('aria-label'))).toEqual(['Publish comment', 'Re-draft', 'More actions', 'Mute this PR', 'Dismiss']);
    expect([...rows[2]!.querySelectorAll('button')].map((b) => b.textContent || b.getAttribute('aria-label'))).toEqual(['Updating…', 'Mute this PR', 'Dismiss']);
    expect([...rows[3]!.querySelectorAll('button')].map((b) => b.textContent || b.getAttribute('aria-label'))).toEqual(['More actions', 'Mute this PR']);
    (rows[1] as unknown as HTMLElement).click();
    await g.settle();
    expect(g.window.location.hash).toBe('#pr/pr%3Aacme%2Fweb%237');
    expect(g.posts().map(post => JSON.parse(post.body))).toEqual([{ kind: 'review-seen', payload: { key: 'review:acme/web#7' } }]);
    (g.$('.detail-close') as unknown as HTMLElement).click();
    await g.settle();
    const publish = [...rows[1]!.querySelectorAll('button')].find(button => button.textContent === 'Publish comment')!;
    (publish as unknown as HTMLElement).click();
    await g.settle();
    const sent = g.posts().find((p) => JSON.parse(p.body).kind === 'review-comment')!;
    expect(sent.headers['x-lobstah-token']).toBe('tok');
    expect(JSON.parse(sent.body)).toEqual({ kind: 'review-comment', payload: { key: 'review:acme/web#7' } });
    expect(g.posts().some(post => JSON.parse(post.body).kind === 'review-redraft')).toBe(false);
  });

  it('card mode shows the Reviews inbox and On Deck has no review cards', async () => {
    const g = await loadGlass(GLASS_PAGE, fleet(), { now: NOW, prefs: { view: 'cards' } });
    open.push(g);
    await g.go('#reviews');
    expect(g.$$('#reviews .card b').map((b) => b.textContent)).toEqual(['pr 8', 'pr 7', 'pr 9', 'pr 10']);
    await g.go('#deck');
    expect(g.$$('#deck section h2').map(h => h.textContent)).not.toContain('reviews →');
  });

  it('On Deck has no reviews block when none waits', async () => {
    const g = await loadGlass(GLASS_PAGE, { ...emptyFleet(), reviews: [review(10, { state: 'posted', stands: false })] }, { now: NOW });
    open.push(g);
    expect(g.$$('#deck section h2').map((h) => h.textContent)).not.toContain('reviews →');
  });

  it.each(['review', 'review:rereview'])('a %s lob opens the PR view without acknowledging it', (kind) => {
    const [lob] = lobItems(
      [{ kind, key: 'review:acme/web#7', stateHash: 'h', id: 'review:acme/web#7', lane: 'chore', verb: 'drafted', note: 'acme/web#7 pr 7', prUrl: 'https://github.com/acme/web/pull/7', reviewUrl: 'https://app.graphite.com/github/pr/acme/web/7' }],
      { lobs: true },
    );
    expect(lob).toMatchObject({ key: `${kind}:review:acme/web#7`, label: 'review request', hash: '#pr/pr%3Aacme%2Fweb%237' });
  });
});

describe('review requests on /requests', () => {
  async function start(): Promise<{ base: string; token: string }> {
    server = serveGlass(0);
    await new Promise<void>((resolve) => server!.once('listening', resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const token = ((await (await fetch(`${base}/data`)).json()) as { focusToken: string }).focusToken;
    return { base, token };
  }
  const send = (base: string, token: string, kind: string, payload: unknown) =>
    fetch(`${base}/requests`, { method: 'POST', headers: { Origin: base, 'content-type': 'application/json', 'x-lobstah-token': token }, body: JSON.stringify({ kind, payload }) });

  it('refuses the review kinds without the page token, and has no post or edit', async () => {
    const { base, token } = await start();
    for (const kind of ['review-dismiss', 'review-skip', 'review-seen', 'review-approve', 'review-approve-anyway', 'review-request-changes', 'review-comment', 'review-decision-answer', 'review-new', 'review-redraft', 'review-draft', 'review-mode']) expect((await send(base, 'wrong', kind, { key: 'review:acme/web#7' })).status).toBe(403);
    for (const kind of ['review-post', 'review-edit']) expect((await send(base, token, kind, { key: 'review:acme/web#7' })).status).toBe(400);
  });

  it('refuses review settings writes with a valid page token and preserves config', async () => {
    const configFile = path.join(home, 'config.toml');
    fs.writeFileSync(configFile, '[reviews]\nenabled = true\nmode = "notify"\n[repos.web]\npath = "/w"\n');
    const before = fs.readFileSync(configFile, 'utf8');
    const { base, token } = await start();
    for (const payload of [{ mode: 'on-demand' }, { mode: 'auto-review', publish: true, repo: 'web' }]) {
      const response = await send(base, token, 'review-mode', payload);
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual({ ok: false, reason: 'Settings are read-only in glass.' });
    }
    expect(fs.readFileSync(configFile, 'utf8')).toBe(before);
    expect(loadConfig().reviews.mode).toBe('notify');
  });

  it('shows resolved threads from every round as history, newest first', () => {
    const item = observeReviewRequest({ pr: { owner: 'acme', repo: 'web', number: 7, url: 'https://github.com/acme/web/pull/7', title: 't', author: 'dana', headSha: 'bbb' }, round: { id: 'round1', requestedAt: ago(60) } }).item;
    const entry = (id: string, at: string, failed?: string) => ({ id, path: 'a.ts', line: 3, url: `https://github.com/acme/web/pull/7#${id}`, reason: 'Fixed.', at, ...(failed ? { failed } : {}) });
    item.rounds[0]!.threadResolutions = [entry('T1', ago(50))];
    item.rounds.push({ ...item.rounds[0]!, id: 'round2', threadResolutions: [entry('T2', ago(10), 'GitHub rate limit reached')] });
    writeReview(item);
    expect(glassReviews()[0]!.threadHistory).toEqual([entry('T2', ago(10), 'GitHub rate limit reached'), entry('T1', ago(50))]);
  });

  it('saves per-round answers through the guarded API and returns them after reload', async () => {
    const key = 'review:acme/web#7';
    const item = observeReviewRequest({ pr: { owner: 'acme', repo: 'web', number: 7, url: 'https://github.com/acme/web/pull/7', title: 't', author: 'dana', headSha: 'aaa' }, round: { id: 'round1', requestedAt: ago(60) } }).item;
    const draftedAt = ago(30);
    Object.assign(item.rounds[0]!, { state: 'drafted', draftedAt, decisions: REVIEW_DECISIONS }); writeReview(item);
    const dir = reviewRoundDir(key, 'round1')!; fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'review.md'), 'Code looks right.');
    fs.writeFileSync(path.join(dir, 'verdict.json'), JSON.stringify({ verdict: 'approve', blocking: [], decisions: REVIEW_DECISIONS }));
    const { base, token } = await start();
    const payload = { key, roundId: 'round1', headSha: 'aaa', draftedAt, decisionId: 'rollout-owner', answer: { optionId: 'product' } };
    expect((await send(base, token, 'review-decision-answer', payload)).status).toBe(200);
    expect((await send(base, token, 'review-decision-answer', { ...payload, decisionId: 'existing-users', answer: { text: 'Ask each user.' } })).status).toBe(200);
    expect(glassReviews()[0]).toMatchObject({ roundId: 'round1', decisions: REVIEW_DECISIONS, decisionAnswers: { 'rollout-owner': { optionId: 'product' }, 'existing-users': { text: 'Ask each user.' } } });
    expect((await send(base, token, 'review-decision-answer', { ...payload, headSha: 'old' })).status).toBe(409);
    expect((await send(base, token, 'review-decision-answer', { ...payload, answer: { optionId: 'platform' } })).status).toBe(200);
    expect(glassReviews()[0]!.decisionAnswers?.['rollout-owner']).toEqual({ optionId: 'product' });
  });

  it('New review reports unavailable credentials without changing the skipped history', async () => {
    const missingToken = path.join(home, 'missing-review-token').replaceAll('\\', '/');
    fs.writeFileSync(path.join(home, 'config.toml'), `[reviews]\nenabled = true\nmode = "on-demand"\nidentity = "chris"\ntokenFile = '${missingToken}'\n`);
    const key = 'review:acme/web#7';
    const item = observeReviewRequest({ pr: { owner: 'acme', repo: 'web', number: 7, url: 'https://github.com/acme/web/pull/7', title: 't', author: 'dana', headSha: 'aaa' }, round: { id: 'round1', requestedAt: ago(60) } }).item;
    item.rounds[0]!.state = 'dismissed'; writeReview(item);
    const { base, token } = await start();
    const response = await send(base, token, 'review-new', { key });
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ ok: false, reason: 'The review could not be changed.' });
    expect(readReview(key)!.rounds.map(round => round.state)).toEqual(['dismissed']);
  });

  it('the Draft action follows the configured on-demand mode', async () => {
    process.env.LOBSTAH_TEST_REVIEW_TOKEN = 'fixture';
    try {
      const configFile = path.join(home, 'config.toml');
      const config = '[reviews]\nenabled = true\nmode = "notify"\nidentity = "chris"\ntokenEnv = "LOBSTAH_TEST_REVIEW_TOKEN"\n[repos.web]\npath = "/w"\n';
      fs.writeFileSync(configFile, config);
      observeReviewRequest({ pr: { owner: 'acme', repo: 'web', number: 7, url: 'https://github.com/acme/web/pull/7', title: 't', author: 'dana', headSha: 'aaaaaaa1', repoKey: 'web' }, round: { id: 'RRE_7', requestedAt: ago(60) } });
      const { base, token } = await start();
      expect((await send(base, token, 'review-draft', { key: 'review:acme/web#7' })).status).toBe(409);
      fs.writeFileSync(configFile, config.replace('mode = "notify"', 'mode = "on-demand"'));
      expect((await send(base, token, 'review-draft', { key: 'review:acme/web#7' })).status).toBe(200);
      expect(pendingIds('chore')).toHaveLength(1);
      expect(latestRound(readReview('review:acme/web#7')!)?.state).toBe('drafting');
    } finally { delete process.env.LOBSTAH_TEST_REVIEW_TOKEN; }
  });

  function pendingReviewLookup(): void {
    const tokenFile = path.join(home, 'review-token');
    fs.writeFileSync(tokenFile, 'fixture');
    fs.writeFileSync(path.join(home, 'config.toml'), `[reviews]\nenabled = true\nidentity = "chris"\ntokenFile = '${tokenFile}'\n`);
    const original = globalThis.fetch;
    vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) =>
      String(input).startsWith('https://api.github.com/') ? Promise.resolve(new Response('[]')) : original(input, init));
  }

  it('dismisses an unstaged round, and refuses what the round cannot do', async () => {
    pendingReviewLookup();
    observeReviewRequest({
      pr: { owner: 'acme', repo: 'web', number: 7, url: 'https://github.com/acme/web/pull/7', title: 't', author: 'dana', headSha: 'aaaaaaa1' },
      round: { id: 'RRE_7', requestedAt: ago(60) },
    });
    const { base, token } = await start();
    const redraft = await send(base, token, 'review-redraft', { key: 'review:acme/web#7' });
    expect(redraft.status).toBe(409);
    expect(((await redraft.json()) as { reason: string }).reason).toContain('only a drafted, stale or failed round re-drafts');
    expect((await send(base, token, 'review-dismiss', { key: 'review:acme/web#7' })).status).toBe(200);
    expect(latestRound(readReview('review:acme/web#7')!)).toMatchObject({ state: 'dismissed', by: 'glass' });
    expect((await send(base, token, 'review-dismiss', { key: 'not-a-review' })).status).toBe(400);
  });

  it('keeps a redraft’s notes on the round and shows them on the row, refusing notes it cannot use', async () => {
    const key = 'review:acme/web#7';
    const item = observeReviewRequest({ pr: { owner: 'acme', repo: 'web', number: 7, url: 'https://github.com/acme/web/pull/7', title: 't', author: 'dana', headSha: 'aaaaaaa1' }, round: { id: 'RRE_7', requestedAt: ago(60) } }).item;
    Object.assign(item.rounds[0]!, { state: 'drafted', draftedAt: ago(30) }); writeReview(item);
    const { base, token } = await start();
    expect((await send(base, token, 'review-redraft', { key, notes: 'x'.repeat(4001) })).status).toBe(400);
    expect((await send(base, token, 'review-redraft', { key, notes: 7 })).status).toBe(400);
    expect((await send(base, token, 'review-dismiss', { key, notes: 'Focus on the retry loop.' })).status).toBe(400);
    expect(latestRound(readReview(key)!)?.state).toBe('drafted');
    expect((await send(base, token, 'review-redraft', { key, notes: ' Focus on the retry loop. ' })).status).toBe(200);
    expect(latestRound(readReview(key)!)).toMatchObject({ state: 'requested', reviewerNotes: 'Focus on the retry loop.' });
    expect(glassReviews()[0]!.reviewerNotes).toBe('Focus on the retry loop.');
  });

  it('mutes a PR through future requests and resumes when unmuted', async () => {
    const key = 'review:acme/web#7';
    observeReviewRequest({ pr: { owner: 'acme', repo: 'web', number: 7, url: 'https://github.com/acme/web/pull/7', title: 't', author: 'dana', headSha: 'aaaaaaa1' }, round: { id: 'RRE_7', requestedAt: ago(60) } });
    const { base, token } = await start();
    expect((await send(base, token, 'review-mute', { key })).status).toBe(200);
    expect(readReview(key)?.mutedAt).toEqual(expect.any(String));
    expect(observeReviewRequest({ pr: { owner: 'acme', repo: 'web', number: 7, url: 'https://github.com/acme/web/pull/7', title: 't', author: 'dana', headSha: 'bbbbbbb2', diffId: 'new' }, previousDiff: { headSha: 'aaaaaaa1', diffId: 'old' }, round: { id: 'RRE_8', requestedAt: ago(30) } }).opened).toBe(false);
    expect((await send(base, token, 'review-unmute', { key })).status).toBe(200);
    expect(readReview(key)?.mutedAt).toBeUndefined();
    expect(observeReviewRequest({ pr: { owner: 'acme', repo: 'web', number: 7, url: 'https://github.com/acme/web/pull/7', title: 't', author: 'dana', headSha: 'bbbbbbb2', diffId: 'new' }, previousDiff: { headSha: 'aaaaaaa1', diffId: 'old' }, round: { id: 'RRE_8', requestedAt: ago(30) } }).opened).toBe(true);
  });

  it('Skip acknowledges a published notification without changing or deleting the sent review', async () => {
    const key = 'review:acme/web#7';
    const item = observeReviewRequest({ pr: { owner: 'acme', repo: 'web', number: 7, url: 'https://github.com/acme/web/pull/7', title: 't', author: 'dana', headSha: 'aaaaaaa1' }, round: { id: 'r', requestedAt: ago(60) } }).item;
    Object.assign(item.rounds[0]!, { state: 'posted', by: 'auto', verdict: 'comment', postedAt: ago(10) }); writeReview(item); refreshReviewNotifications();
    const { base, token } = await start();
    expect((await send(base, token, 'review-skip', { key })).status).toBe(200);
    expect(latestRound(readReview(key)!)).toMatchObject({ state: 'posted', acknowledgedAt: expect.any(String) });
    expect(latestRound(readReview(key)!)?.notification).toBeUndefined();
    expect(refreshReviewNotifications()).toEqual([]);
  });

  it('seen preserves the ready notification and needs-you; Skip acknowledges and clears both', async () => {
    pendingReviewLookup();
    const key = 'review:acme/web#7';
    const item = observeReviewRequest({ pr: { owner: 'acme', repo: 'web', number: 7, url: 'https://github.com/acme/web/pull/7', title: 't', author: 'dana', headSha: 'aaaaaaa1' }, round: { id: 'r', requestedAt: ago(60) } }).item;
    Object.assign(item.rounds[0]!, { state: 'drafted', verdict: 'approve', draftedAt: ago(10) }); writeReview(item); refreshReviewNotifications();
    const { base, token } = await start();
    expect((await send(base, token, 'review-seen', { key })).status).toBe(200);
    expect(latestRound(readReview(key)!)).toMatchObject({ needsYou: true, notification: { kind: 'needs-you' }, seenAt: expect.any(String) });
    const seen = await loadGlass(GLASS_PAGE, { ...emptyFleet(), reviews: glassReviews() }, { now: Date.now(), hash: '#reviews' }); open.push(seen);
    expect(seen.$('#tabs [data-tab="reviews"] .dbadge')).toBeNull();
    expect((await send(base, token, 'review-skip', { key })).status).toBe(200);
    expect(latestRound(readReview(key)!)).toMatchObject({ state: 'dismissed', acknowledgedAt: expect.any(String) });
    expect(latestRound(readReview(key)!)?.notification).toBeUndefined();
    expect(latestRound(readReview(key)!)?.needsYou).toBeUndefined();
    expect(refreshReviewNotifications()).toEqual([]);
  });
});


it.each(['cards', 'table'])('keeps stack actions on its PR cards in %s view', async (view) => {
  const stack = { id: 'pr:acme/web#7', title: 'Files', keys: [7, 8].map(number => `review:acme/web#${number}`) };
  const reviews = [8, 7].map(number => review(number, { stack, state: 'drafted', staged: true, verdict: 'comment', updatedAt: ago(number === 8 ? 5_000 : 30_000) }));
  const g = await loadGlass(GLASS_PAGE, { ...fleet(), reviews }, { now: NOW, hash: '#reviews', prefs: { view } });
  open.push(g);
  const container = g.$('[data-review-stack="pr:acme/web#7"]')!;
  expect(container.getAttribute('aria-label')).toBe('Files');
  expect(g.$$('#reviews [data-review-stack]')).toHaveLength(1);
  expect(container.getAttribute('aria-expanded')).toBe('false');
  expect(container.querySelector('.gcontext')!.textContent).toBe('#7 → #8');
  expect(container.querySelector('.gnow')!.textContent).toBe('web · updated 5s ago');
  expect(container.textContent).not.toContain('reviews ready');
  expect(container.querySelector('svg')).not.toBeNull();
  expect(container.querySelector('button, a, input, select')).toBeNull();
  expect(container.querySelector('[data-review]')).toBeNull();
  (container as unknown as HTMLElement).click(); await g.settle();
  expect(container.getAttribute('aria-expanded')).toBe('true');
  expect(Array.from(container.querySelectorAll('[data-review]')).map(element => element.getAttribute('data-review'))).toEqual(stack.keys);
  expect(container.querySelector('table')).toBeNull();
  for (const key of stack.keys) {
    const pr = container.querySelector(`[data-review="${key}"]`)!;
    expect(pr.tagName).toBe('DIV');
    expect(pr.textContent).toContain('Ready to post');
    expect(Array.from(pr.querySelectorAll('button')).some(button => button.textContent === 'Publish comment')).toBe(true);
  }
});

it.each(['needs', 'waiting', 'done'] as const)('places a complete stack only in its topmost %s section', async (section) => {
  const stack = { id: 'pr:acme/web#7', title: 'Files', keys: [7, 8, 9].map(number => `review:acme/web#${number}`) };
  const reviews = [
    review(9, { stack, state: section === 'needs' ? 'drafted' : section === 'waiting' ? 'posted' : 'merged', prState: section === 'done' ? 'MERGED' : 'OPEN', verdict: 'comment' }),
    review(7, { stack, state: 'merged', prState: 'MERGED' }),
    review(8, { stack, state: section === 'done' ? 'closed' : 'posted', prState: section === 'done' ? 'CLOSED' : 'OPEN', verdict: 'request_changes' }),
  ];
  const g = await loadGlass(GLASS_PAGE, { ...fleet(), reviews }, { now: NOW, hash: '#reviews', prefs: { view: 'cards', reviewSections: { waiting: true, done: true } } });
  open.push(g);
  expect(g.$$('#reviews [data-review-stack]')).toHaveLength(1);
  const container = g.$(`[data-review-section="${section}"] [data-review-stack]`)!;
  expect(container).toBeTruthy();
  expect(g.$(`[data-review-section="${section}"] > ${section === 'needs' ? 'h2' : 'summary'}`)!.textContent).toBe(
    { needs: 'Needs your review (3)', waiting: 'Waiting on response (3)', done: 'Done' }[section],
  );
  (container as unknown as HTMLElement).click(); await g.settle();
  expect(Array.from(container.querySelectorAll('[data-review]')).map(element => element.getAttribute('data-review'))).toEqual(stack.keys);
  expect(container.querySelector('[data-review="review:acme/web#7"]')!.textContent).toContain('Merged');
  for (const other of ['needs', 'waiting', 'done'].filter(id => id !== section))
    expect(g.$(`[data-review-section="${other}"] [data-review]`)).toBeNull();
});

it('groups stacks in bottom-to-top order and navigates with buttons, arrows, swipes, and browser Back', async () => {
  const stack = { id: 'pr:acme/web#7', title: 'Files', keys: [7, 8, 9].map(number => `review:acme/web#${number}`) };
  const reviews = [9, 7, 8].map(number => review(number, { stack, state: 'drafted' }));
  const g = await loadGlass(GLASS_PAGE, { ...fleet(), reviews }, { now: NOW, hash: '#reviews', prefs: { view: 'cards' } });
  open.push(g);
  expect(g.$('#reviews')!.textContent).toContain('#7 → #9');
  (g.$('[data-review-stack]') as unknown as HTMLElement).click(); await g.settle();
  expect(g.$$('#reviews [data-review]').map(element => element.getAttribute('data-review'))).toEqual(stack.keys);
  (g.$('#reviews [data-review="review:acme/web#7"]') as unknown as HTMLElement).click();
  await g.settle();
  const clickNext = () => (g.$$('nav[aria-label="Review stack"] button').find(button => button.textContent?.includes('Next')) as unknown as HTMLElement).click();
  clickNext(); await g.settle();
  expect(decodeURIComponent(g.window.location.hash)).toContain('acme/web#8');
  expect(g.$('.detail-frame')!.textContent).toContain('2 of 3');
  g.$('.detail-frame')!.dispatchEvent(new g.window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
  await g.settle();
  expect(decodeURIComponent(g.window.location.hash)).toContain('acme/web#9');
  g.window.history.back(); await g.settle();
  expect(decodeURIComponent(g.window.location.hash)).toContain('acme/web#8');
  const frame = g.$('.detail-frame')!;
  const swipeEvent = (type: string, points: Record<string, unknown>) => {
    const event = new g.window.Event(type, { bubbles: true });
    for (const [key, value] of Object.entries(points)) Object.defineProperty(event, key, { value });
    frame.dispatchEvent(event);
  };
  swipeEvent('touchstart', { touches: [{ clientX: 100, clientY: 200 }] });
  swipeEvent('touchend', { changedTouches: [{ clientX: 230, clientY: 210 }] });
  await g.settle();
  expect(decodeURIComponent(g.window.location.hash)).toContain('acme/web#7');
});


it('keeps each stack in its most urgent section and remembers collapsed sections for this viewer', async () => {
  const stack = { id: 'pr:acme/web#7', keys: [7, 8].map(number => `review:acme/web#${number}`) };
  const reviews = [review(7, { stack, state: 'posted', verdict: 'approve' }), review(8, { stack, state: 'stale', reReview: { headSha: 'new', at: ago(0) } }), review(9, { state: 'posted', verdict: 'request_changes' }), review(10, { state: 'merged', prState: 'MERGED' })];
  const g = await loadGlass(GLASS_PAGE, { ...fleet(), reviews }, { now: NOW, hash: '#reviews', prefs: { view: 'cards' } });
  open.push(g);
  expect(g.$('[data-review-section="needs"]')!.textContent).toContain('Needs your review (2)');
  (g.$('[data-review-stack]') as unknown as HTMLElement).click(); await g.settle();
  expect(g.$('[data-review-section="needs"] [data-review="review:acme/web#7"]')).toBeTruthy();
  const waiting = g.$('[data-review-section="waiting"]')!;
  const done = g.$('[data-review-section="done"]')!;
  expect(waiting.querySelector('summary')!.textContent).toBe('Waiting on response (1)');
  expect(done.querySelector('summary')!.textContent).toBe('Done');
  expect(waiting.hasAttribute('open')).toBe(false);
  expect(done.hasAttribute('open')).toBe(false);
  waiting.setAttribute('open', '');
  waiting.dispatchEvent(new g.window.Event('toggle'));
  await g.settle();
  const prefs = JSON.parse(g.window.localStorage.getItem('spyglass')!);
  expect(prefs.reviewSections).toMatchObject({ waiting: true });
  const reload = await loadGlass(GLASS_PAGE, { ...fleet(), reviews }, { now: NOW, hash: '#reviews', prefs });
  open.push(reload);
  expect(reload.$('[data-review-section="waiting"]')!.hasAttribute('open')).toBe(true);
  expect(reload.$('[data-review-section="done"]')!.hasAttribute('open')).toBe(false);
});


it('counts every row in Needs your review and Waiting on response, whatever was seen, acknowledged or muted, and gives Done no number', async () => {
  const reviews = [
    review(7, { state: 'posted', verdict: 'approve' }),
    review(8, { state: 'posted', verdict: 'request_changes', seenAt: ago(0), acknowledgedAt: ago(0) }),
    review(9, { state: 'posted', verdict: 'comment', mutedAt: ago(0) }),
    review(10, { state: 'drafted', staged: true }),
    review(11, { state: 'dismissed' }),
    review(12, { state: 'posted', verdict: 'approve', requestRemoved: true }),
    review(13, { state: 'merged', prState: 'MERGED' }),
    review(14, { state: 'posted', verdict: 'approve', prState: 'CLOSED' }),
    review(15, { state: 'drafted', staged: true, seenAt: ago(0), acknowledgedAt: ago(0) }),
    review(16, { state: 'drafted', staged: true, mutedAt: ago(0) }),
  ];
  const sections = reviewSections(reviews);
  expect(sections.map(({ id, count }) => [id, count])).toEqual([['needs', 4], ['waiting', 3], ['done', undefined]]);
  expect(sections[1]!.groups.flatMap(group => group.reviews).map(r => r.number).sort()).toEqual([7, 8, 9]);
  expect(sections[2]!.groups.flatMap(group => group.reviews).map(r => r.number).sort()).toEqual([12, 13, 14]);
  expect(sections[0]!.groups.flatMap(group => group.reviews).map(r => r.number).sort()).toEqual([10, 11, 15, 16]);
  const g = await loadGlass(GLASS_PAGE, { ...fleet(), reviews }, { now: NOW, hash: '#reviews', prefs: { view: 'cards' } });
  open.push(g);
  expect(g.$('[data-review-section="needs"] > h2')!.textContent).toBe('Needs your review (4)');
  expect(g.$('[data-review-section="waiting"] > summary')!.textContent).toBe('Waiting on response (3)');
  expect(g.$('[data-review-section="done"] > summary')!.textContent).toBe('Done');
  expect(g.$('#tabs [data-tab="reviews"] .dbadge')?.textContent).toBe('1');
});

it('shows Waiting on response (0) when nothing waits, and Done stays bare when it holds reviews', () => {
  const sections = reviewSections([review(7, { state: 'drafted' }), review(8, { state: 'merged', prState: 'MERGED' })]);
  expect(sections.map(({ id, count }) => [id, count])).toEqual([['needs', 1], ['waiting', 0], ['done', undefined]]);
});

it('files a review whose request was removed under Done, out of the Needs your review count', async () => {
  const reviews = [
    review(7, { state: 'dismissed', requestRemoved: true }),
    review(8, { state: 'drafted', staged: true, verdict: 'comment', requestRemoved: true }),
    review(9, { state: 'requested', stands: true }),
  ];
  const g = await loadGlass(GLASS_PAGE, { ...fleet(), reviews }, { now: NOW, hash: '#reviews', prefs: { view: 'cards' } });
  open.push(g);
  const needs = g.$('[data-review-section="needs"]')!;
  expect(needs.textContent).toContain('Needs your review (1)');
  expect([...needs.querySelectorAll('[data-review]')].map((row) => row.getAttribute('data-review'))).toEqual(['review:acme/web#9']);
  const done = g.$('[data-review-section="done"]')!;
  expect(done.querySelector('[data-review="review:acme/web#7"]')).toBeTruthy();
  expect(done.querySelector('[data-review="review:acme/web#8"]')).toBeTruthy();
  expect(g.$('#tabs [data-tab="reviews"] .dbadge')?.textContent).toBe('1');
});

it('counts every stack member under Needs your review and preserves disclosure across polls and PR actions', async () => {
  const stack = { id: 'pr:acme/web#7', title: 'Files', keys: [7, 8, 9, 10, 11, 12].map(number => `review:acme/web#${number}`) };
  const reviews = [
    review(7, { stack, state: 'drafted', seenAt: ago(0), staged: true }),
    review(8, { stack, state: 'posted', verdict: 'approve' }),
    review(9, { stack, state: 'merged', prState: 'MERGED' }),
    review(10, { stack, state: 'drafted', mutedAt: ago(0) }),
    review(11, { stack, state: 'requested', updating: true }),
    review(12, { stack, state: 'drafting' }),
  ];
  const snapshot = { ...fleet(), reviews };
  const g = await loadGlass(GLASS_PAGE, snapshot, { now: NOW, hash: '#reviews', prefs: { view: 'cards' } }); open.push(g);
  expect(g.$('[data-review-section="needs"] > h2')!.textContent).toBe('Needs your review (6)');
  const container = g.$('[data-review-stack]')!;
  container.dispatchEvent(new g.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); await g.settle();
  expect(container.getAttribute('aria-expanded')).toBe('true');
  await g.poll();
  expect(container.getAttribute('aria-expanded')).toBe('true');
  (container.querySelector('[data-review="review:acme/web#7"] button[aria-label="More actions"]') as unknown as HTMLElement).click(); await g.settle();
  expect(container.getAttribute('aria-expanded')).toBe('true');
  container.dispatchEvent(new g.window.KeyboardEvent('keydown', { key: ' ', bubbles: true })); await g.settle();
  expect(container.getAttribute('aria-expanded')).toBe('false');
  expect(container.querySelector('[data-review]')).toBeNull();
  expect(g.posts().filter(post => JSON.parse(post.body).kind === 'review-seen')).toHaveLength(0);
});


it('updates stack recency from any member while preserving expansion and falls back for older review payloads', async () => {
  const stack = { id: 'pr:acme/web#7', title: 'Files', keys: [7, 8].map(number => `review:acme/web#${number}`) };
  let reviews = [review(7, { stack, repoKey: undefined, updatedAt: ago(60_000) }), review(8, { stack, repoKey: undefined, requestedAt: ago(10_000) })];
  const snapshot = () => ({ ...fleet(), reviews });
  const g = await loadGlass(GLASS_PAGE, snapshot(), { now: NOW, hash: '#reviews', prefs: { view: 'cards' } }); open.push(g);
  const container = g.$('[data-review-stack]')!;
  expect(container.querySelector('.gnow')!.textContent).toBe('acme/web · updated 10s ago');
  (container as unknown as HTMLElement).click(); await g.settle();
  reviews = reviews.map(review => review.number === 7 ? { ...review, updatedAt: ago(1_000) } : review);
  g.serve(snapshot()); await g.poll();
  expect(container.getAttribute('aria-expanded')).toBe('true');
  expect(container.querySelector('.gnow')!.textContent).toBe('acme/web · updated 1s ago');
  expect(container.querySelector('.gcontext')!.textContent).toBe('#7 → #8');
});

it('shows a stale draft as updating before daemon repair and replaces its old failure reason', () => {
  const item = observeReviewRequest({
    pr: { owner: 'acme', repo: 'web', number: 7, url: 'https://github.com/acme/web/pull/7', title: 'Preserve preferences', author: 'dana', headSha: 'new-head' },
    round: { id: 'round-7', requestedAt: ago(60) },
  }).item;
  Object.assign(latestRound(item)!, { state: 'drafted', headSha: 'old-head', reason: 'post failed: fetch failed' });
  writeReview(item);
  const review: GlassReview = glassReviews()[0]!;
  expect(review).toMatchObject({ state: 'stale', updating: true, reason: 'The PR changed. Re-drafting.' });
  expect(review.reason).not.toContain('fetch failed');
  expect(reviewStatus(review).word).toBe('stale: re-drafting');
});
