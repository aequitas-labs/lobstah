import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  DEFAULT_ATTENTION_KINDS,
  ensureLayout,
  latestRound,
  listReviews,
  loadConfig,
  observeReviewRequest,
  parseReviews,
  dismissReview,
  muteReview,
  unmuteReview,
  readReview,
  redraftReview,
  reviewAttention,
  refreshReviewNotifications,
  markReviewSeen,
  acknowledgeReview,
  newReviewRound,
  NEW_ROUND_REFUSAL,
  reviewRoundDir,
  readRoundDraft,
  reviewBrief,
  reviewSettings,
  withdrawUnseenReviews,
  writeReview,
} from '../src/index.js';
import type { ReviewNotification, ReviewRequestSeen, ReviewRoundState } from '../src/index.js';
import { removeTempDir } from '../../../test/temp-dir.js';

let home: string;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'lobstah-reviews-'));
  process.env.LOBSTAH_HOME = home;
  ensureLayout();
});
afterEach(() => {
  removeTempDir(home);
  delete process.env.LOBSTAH_HOME;
});

const T0 = Date.parse('2026-10-15T10:00:00Z');

function seen(over: { id?: string; head?: string; number?: number; skip?: string } = {}): ReviewRequestSeen {
  return {
    pr: {
      owner: 'acme',
      repo: 'web',
      number: over.number ?? 7,
      url: `https://github.com/acme/web/pull/${over.number ?? 7}`,
      title: 'Add the thing',
      author: 'dana',
      headSha: over.head ?? 'aaaaaaa1',
      diffId: over.head ?? 'aaaaaaa1',
      state: 'OPEN',
      repoKey: 'web',
    },
    round: { id: over.id ?? 'RRE_1', requestedAt: '2026-10-15T09:00:00Z', requestedBy: 'dana' },
    ...(over.skip ? { skip: over.skip } : {}),
  };
}

describe('[reviews] config', () => {
  it('defaults re-review notifications on, accepts booleans and rejects other values', () => {
    expect(parseReviews({}).reReviewNotifications).toBe(true);
    expect(parseReviews({ reReviewNotifications: true }).reReviewNotifications).toBe(true);
    expect(parseReviews({ reReviewNotifications: false }).reReviewNotifications).toBe(false);
    expect(() => parseReviews({ reReviewNotifications: 'false' })).toThrow('[reviews].reReviewNotifications must be a boolean');
  });

  it('resolves mode and publish overrides per repo, with global defaults and legacy auto posting', () => {
    const cfg = parseReviews({ mode: 'auto-review', autoPostApprove: 'auto-post' }, {
      web: { reviews: { mode: 'on-demand', publish: false, autoPostRequestChanges: 'auto-post' } },
      api: { reviews: { mode: 'auto-draft' } },
      cli: { reviews: { publish: false } },
      ops: { reviews: { mode: 'notify', publish: true } },
    });
    expect(reviewSettings(cfg, 'web')).toMatchObject({ mode: 'on-demand', publish: false, work: 'off', autoPostApprove: 'auto-post', autoPostRequestChanges: 'auto-post' });
    expect(reviewSettings(cfg, 'api')).toMatchObject({ mode: 'auto-draft', publish: false, work: 'headless' });
    expect(reviewSettings(cfg, 'cli')).toMatchObject({ mode: 'auto-draft', publish: false });
    expect(reviewSettings(cfg, 'ops')).toMatchObject({ mode: 'notify', publish: true, work: 'off' });
    expect(reviewSettings(cfg, 'other')).toMatchObject({ mode: 'auto-review', publish: true, work: 'headless', post: 'auto' });
    expect(reviewSettings(cfg, 'other').autoPostRequestChanges).toBe('ask');
    expect(parseReviews({ post: 'auto', work: 'off' })).toMatchObject({ mode: 'auto-review', publish: true, work: 'headless' });
    expect(parseReviews({ mode: 'on-demand', publish: true })).toMatchObject({ mode: 'on-demand', publish: true, work: 'off' });
    expect(() => parseReviews({ publish: 'yes' })).toThrow('publish must be a boolean');
  });
  it('uses headless Codex for manual and automatic drafts, with the existing trap override', () => {
    const cfg = parseReviews({ mode: 'on-demand', work: 'trap' });
    expect(reviewSettings(cfg).work).toBe('off');
    expect(reviewSettings(cfg, undefined, true)).toMatchObject({ harness: 'codex', work: 'trap' });
    expect(reviewSettings(parseReviews({ mode: 'on-demand' }), undefined, true)).toMatchObject({ harness: 'codex', work: 'headless' });
    expect(reviewSettings(parseReviews({ mode: 'auto-draft' }))).toMatchObject({ harness: 'codex', work: 'headless' });
  });
  it('is off by default, with the planned defaults', () => {
    const cfg = loadConfig().reviews;
    expect(cfg).toMatchObject({ enabled: false, mode: 'notify', repos: 'configured', work: 'off', post: 'draft', autoPostApprove: 'ask', autoPostRequestChanges: 'ask', trapWaitSecs: 600, maxPerDay: 20 });
    expect(cfg.limits).toEqual({ wallClockSecs: 900, maxTurns: 40 });
  });

  it('reads the table and per-repo overrides, and refuses bad values', () => {
    fs.writeFileSync(
      path.join(home, 'config.toml'),
      ['[reviews]', 'enabled = true', 'work = "headless"', 'maxBudgetUsd = 2', 'skipAuthors = ["dependabot[bot]"]', '[repos.web]', 'path = "/w"', '[repos.web.reviews]', 'work = "off"', 'wallClockSecs = 300'].join('\n'),
    );
    const cfg = loadConfig().reviews;
    expect(cfg).toMatchObject({ enabled: true, work: 'headless', skipAuthors: ['dependabot[bot]'] });
    expect(reviewSettings(cfg, 'web')).toMatchObject({ work: 'off', limits: { wallClockSecs: 300, maxTurns: 40, maxBudgetUsd: 2 } });
    expect(reviewSettings(cfg, 'other')).toMatchObject({ work: 'headless', limits: { wallClockSecs: 900 } });
    expect(() => parseReviews({ post: 'approve' })).toThrow('[reviews].post must be "draft", "auto"');
    expect(() => parseReviews({}, { web: { reviews: { work: 'always' } } })).toThrow('[repos.web.reviews].work');
  });

  it('review is an attention kind, and an opt-in one', () => {
    expect(DEFAULT_ATTENTION_KINDS).not.toContain('review');
    fs.writeFileSync(path.join(home, 'config.toml'), 'attentionKinds = ["review"]\n');
    expect(loadConfig().attentionKinds).toEqual(['review']);
  });
});

describe('review rounds', () => {
  it.each(['requested', 'drafting', 'drafted', 'stale', 'failed', 'posted', 'dismissed', 'withdrawn'] as const)('keeps a %s round and its draft receipts on a same-head re-request', (state) => {
    const item = observeReviewRequest(seen(), T0).item;
    Object.assign(item.rounds[0]!, { state, dispatch: 'job', draftedAt: '2026-10-15T10:00:00Z' });
    writeReview(item);
    const repeated = seen({ id: 'RRE_2' });
    expect(observeReviewRequest(repeated, T0 + 1).opened).toBe(false);
    const after = readReview(item.key)!;
    expect(after.rounds).toHaveLength(1);
    expect(latestRound(after)).toMatchObject({ id: 'RRE_1', requestEventId: 'RRE_2', state, dispatch: 'job', draftedAt: '2026-10-15T10:00:00Z' });
    expect(observeReviewRequest(repeated, T0 + 2).opened).toBe(false);
  });

  it('opens one same-head round when the author asks after a completed review', () => {
    const item = observeReviewRequest(seen(), T0).item;
    Object.assign(item.rounds[0]!, { state: 'posted', verdict: 'approve', postedAt: new Date(T0).toISOString() });
    writeReview(item);
    const request = seen({ id: 'author-again' });
    request.round.requestedAt = new Date(T0 + 1000).toISOString();
    expect(observeReviewRequest(request, T0 + 1000).opened).toBe(true);
    expect(observeReviewRequest(request, T0 + 2000).opened).toBe(false);
    expect(readReview(item.key)!.rounds).toHaveLength(2);
  });

  it('coalesces successive pushes into the requested round before drafting', () => {
    const item = observeReviewRequest(seen(), T0).item;
    Object.assign(item.rounds[0]!, { state: 'posted', verdict: 'approve' });
    writeReview(item);
    observeReviewRequest(seen({ head: 'bbbbbbb2' }), T0 + 1000);
    observeReviewRequest(seen({ head: 'ccccccc3' }), T0 + 2000);
    const after = readReview(item.key)!;
    expect(after.rounds).toHaveLength(2);
    expect(latestRound(after)).toMatchObject({ headSha: 'ccccccc3', changesObservedAt: new Date(T0 + 2000).toISOString() });
  });

  it('the same standing request seen on three polls is one item with one round', () => {
    expect(observeReviewRequest(seen(), T0).opened).toBe(true);
    expect(observeReviewRequest(seen(), T0 + 45_000).opened).toBe(false);
    observeReviewRequest(seen(), T0 + 90_000);
    expect(listReviews()).toHaveLength(1);
    expect(readReview('review:acme/web#7')!.rounds).toHaveLength(1);
  });

  it('a re-request after a push opens a second round, withdrawing the first', () => {
    observeReviewRequest(seen(), T0);
    observeReviewRequest(seen({ id: 'RRE_2', head: 'bbbbbbb2' }), T0 + 1000);
    const item = readReview('review:acme/web#7')!;
    expect(item.rounds.map((r) => [r.id, r.state])).toEqual([
      ['RRE_1', 'withdrawn'],
      ['RRE_2', 'requested'],
    ]);
  });

  it('a dismissed round stays dismissed at its head and a new head starts a fresh round', () => {
    observeReviewRequest(seen(), T0);
    dismissReview('review:acme/web#7', 'glass', T0 + 1);
    expect(observeReviewRequest(seen(), T0 + 2).opened).toBe(false);
    expect(observeReviewRequest(seen({ head: 'bbbbbbb2' }), T0 + 3).opened).toBe(true);
    const rounds = readReview('review:acme/web#7')!.rounds;
    expect(rounds.map((round) => round.state)).toEqual(['dismissed', 'requested']);
    expect(rounds[1]).toMatchObject({ requestEventId: 'RRE_1', headSha: 'bbbbbbb2' });
    expect(observeReviewRequest(seen({ head: 'bbbbbbb2' }), T0 + 4).opened).toBe(false);
  });

  it('a dismissed request that disappears and returns at the same head stays dismissed', () => {
    observeReviewRequest(seen(), T0);
    dismissReview('review:acme/web#7', 'glass', T0 + 1);
    withdrawUnseenReviews(new Set(), () => true, T0 + 2);
    expect(observeReviewRequest(seen(), T0 + 3).opened).toBe(false);
    expect(readReview('review:acme/web#7')!.rounds.map((round) => round.state)).toEqual(['dismissed']);
  });

  it('mutes PR requests until unmuted and keeps the item visible', () => {
    observeReviewRequest(seen(), T0);
    muteReview('review:acme/web#7', T0 + 1);
    expect(observeReviewRequest(seen({ id: 'RRE_2', head: 'bbbbbbb2' }), T0 + 2).opened).toBe(false);
    expect(readReview('review:acme/web#7')!.mutedAt).toBe(new Date(T0 + 1).toISOString());
    unmuteReview('review:acme/web#7', T0 + 3);
    expect(observeReviewRequest(seen({ id: 'RRE_2', head: 'bbbbbbb2' }), T0 + 4).opened).toBe(true);
  });

  it.each(['requested', 'drafting', 'drafted', 'stale', 'failed', 'posted', 'dismissed', 'withdrawn'] as const)(
    'a new head opens a round after a %s round without another request event', (state) => {
      const item = observeReviewRequest(seen(), T0).item;
      Object.assign(item.rounds[0]!, { state, dispatch: 'job', draftedAt: '2026-10-15T10:00:00Z' });
      writeReview(item);
      const next = observeReviewRequest(seen({ head: 'bbbbbbb2' }), T0 + 1);
      expect(next.opened).toBe(true);
      expect(next.item.rounds).toHaveLength(2);
      const round = latestRound(next.item)!;
      expect(round).toMatchObject({ requestEventId: 'RRE_1', headSha: 'bbbbbbb2', state: 'requested' });
      expect(round.dispatch).toBeUndefined();
      expect(round.draftedAt).toBeUndefined();
      expect(reviewRoundDir(item.key, round.id)).toBeDefined();
      expect(next.item.rounds[0]!.headSha).toBe('aaaaaaa1');
      expect(next.item.rounds[0]!.state).toBe(['posted', 'dismissed', 'withdrawn'].includes(state) ? state : 'withdrawn');
      expect(observeReviewRequest(seen({ head: 'bbbbbbb2' }), T0 + 2).opened).toBe(false);
    },
  );

  it('keeps separate draft paths when a force-push revisits a head', () => {
    const first = observeReviewRequest(seen(), T0).item;
    const second = observeReviewRequest(seen({ head: 'bbbbbbb2' }), T0 + 1).item;
    latestRound(second)!.state = 'drafting'; writeReview(second);
    const third = observeReviewRequest(seen(), T0 + 2).item;
    latestRound(third)!.state = 'drafting'; writeReview(third);
    const last = observeReviewRequest(seen({ head: 'bbbbbbb2' }), T0 + 3).item;
    expect(new Set(last.rounds.map((round) => reviewRoundDir(first.key, round.id))).size).toBe(4);
  });

  it.each(['posted', 'dismissed', 'stale'] as const)('keeps a %s round when the head changes but its diff does not', (state) => {
    const item = observeReviewRequest(seen(), T0).item;
    item.rounds[0]!.state = state;
    writeReview(item);
    const next = seen({ head: 'bbbbbbb2' });
    next.pr.diffId = item.rounds[0]!.diffId;
    expect(observeReviewRequest(next, T0 + 1).opened).toBe(false);
    expect(readReview(item.key)!.rounds).toHaveLength(1);
    expect(latestRound(readReview(item.key)!)).toMatchObject({ state, headSha: 'aaaaaaa1' });
  });

  const postedThenRequestedAgain = (diffId: 'same' | 'changed', requester: Partial<ReviewRequestSeen['round']> = {}) => {
    const item = observeReviewRequest(seen(), T0).item;
    Object.assign(item.rounds[0]!, { state: 'posted', verdict: 'request_changes', postedAt: new Date(T0).toISOString() });
    writeReview(item);
    const next = seen({ id: 'RRE_2', head: 'bbbbbbb2' });
    if (diffId === 'same') next.pr.diffId = item.rounds[0]!.diffId;
    Object.assign(next.round, { requestedAt: new Date(T0 + 1000).toISOString(), ...requester });
    return { key: item.key, next };
  };

  it.each([
    { mode: 'auto-draft', requestedBy: 'github-actions', requestedAutomatically: true, notice: 'pending' },
    { mode: 'auto-review', requestedBy: 'chris', requestedAutomatically: false, notice: 'pending' },
    { mode: 'on-demand', requestedBy: 'chris', requestedAutomatically: false, notice: 'off' },
    { mode: 'notify', requestedBy: 'github-actions', requestedAutomatically: true, notice: 'off' },
  ])('returns a $mode review requested again by $requestedBy at a new head with the same diff', ({ mode, notice, ...requester }) => {
    fs.writeFileSync(path.join(home, 'config.toml'), ['[reviews]', `mode = "${mode}"`].join('\n'));
    const { key, next } = postedThenRequestedAgain('same', requester);
    expect(observeReviewRequest(next, T0 + 2000).opened).toBe(true);
    expect(observeReviewRequest(next, T0 + 3000).opened).toBe(false);
    const rounds = readReview(key)!.rounds;
    expect(rounds.map((round) => [round.state, round.headSha])).toEqual([['posted', 'aaaaaaa1'], ['returned', 'bbbbbbb2']]);
    expect(rounds[1]).toMatchObject({ unchanged: { sinceHeadSha: 'aaaaaaa1', notice } });
    expect(rounds[1]!.reReview).toBeUndefined();
  });

  it('opens a fresh round to draft when the request returns after a posted review with a changed diff', () => {
    fs.writeFileSync(path.join(home, 'config.toml'), ['[reviews]', 'mode = "auto-draft"'].join('\n'));
    const { key, next } = postedThenRequestedAgain('changed', { requestedBy: 'github-actions', requestedAutomatically: true });
    expect(observeReviewRequest(next, T0 + 2000).opened).toBe(true);
    const rounds = readReview(key)!.rounds;
    expect(rounds.map((round) => [round.state, round.headSha])).toEqual([['posted', 'aaaaaaa1'], ['requested', 'bbbbbbb2']]);
    expect(rounds[1]!.unchanged).toBeUndefined();
  });

  it('returns a re-request already folded into the posted round under its own id', () => {
    const item = observeReviewRequest(seen(), T0).item;
    Object.assign(item.rounds[0]!, { state: 'posted', postedAt: new Date(T0).toISOString(), requestEventId: 'RRE_2', requestedAt: new Date(T0 + 1000).toISOString() });
    writeReview(item);
    const restacked = seen({ id: 'RRE_2', head: 'bbbbbbb2' });
    Object.assign(restacked.pr, { diffId: item.rounds[0]!.diffId });
    restacked.round.requestedAt = new Date(T0 + 1000).toISOString();
    expect(observeReviewRequest(restacked, T0 + 2000).opened).toBe(true);
    const rounds = readReview(item.key)!.rounds;
    expect(rounds.map((round) => round.state)).toEqual(['posted', 'returned']);
    expect(new Set(rounds.map((round) => round.id)).size).toBe(2);
  });

  it('keeps a posted round for a re-request that a base-only re-approval answers', () => {
    const item = observeReviewRequest(seen(), T0).item;
    Object.assign(item.rounds[0]!, { state: 'posted', verdict: 'approve', postedAt: new Date(T0).toISOString() });
    writeReview(item);
    const merged = { ...seen({ id: 'RRE_2', head: 'bbbbbbb2' }), reapprovableBaseUpdate: true };
    Object.assign(merged.pr, { diffId: item.rounds[0]!.diffId });
    Object.assign(merged.round, { requestedAt: new Date(T0 + 1000).toISOString(), requestedBy: 'github-actions', requestedAutomatically: true });
    expect(observeReviewRequest(merged, T0 + 2000).opened).toBe(false);
    expect(latestRound(readReview(item.key)!)).toMatchObject({ state: 'posted', headSha: 'aaaaaaa1' });
  });

  it('starts a new round by hand from a posted review only after the head moved', () => {
    const item = observeReviewRequest(seen(), T0).item;
    Object.assign(item.rounds[0]!, { state: 'posted', postedAt: new Date(T0).toISOString() });
    writeReview(item);
    expect(newReviewRound(item.key, T0 + 1)).toBe(NEW_ROUND_REFUSAL);
    writeReview({ ...readReview(item.key)!, pr: { ...item.pr, headSha: 'bbbbbbb2' } });
    const next = newReviewRound(item.key, T0 + 2);
    expect(typeof next).toBe('object');
    expect(readReview(item.key)!.rounds.map((round) => [round.state, round.headSha])).toEqual([['posted', 'aaaaaaa1'], ['requested', 'bbbbbbb2']]);
  });

  it('waits for diff evidence and retries when it becomes available', () => {
    const first = seen();
    delete first.pr.diffId;
    const item = observeReviewRequest(first, T0).item;
    const next = seen({ head: 'bbbbbbb2' });
    expect(observeReviewRequest(next, T0 + 1).opened).toBe(false);
    expect(observeReviewRequest({ ...next, previousDiff: { headSha: 'aaaaaaa1', diffId: 'aaaaaaa1' } }, T0 + 2).opened).toBe(true);
    expect(readReview(item.key)!.rounds).toHaveLength(2);
  });

  it('a skip rule files the round with its reason', () => {
    observeReviewRequest(seen({ skip: 'skipped: author dana is in skipAuthors' }), T0);
    expect(latestRound(readReview('review:acme/web#7')!)).toMatchObject({ state: 'requested', reason: 'skipped: author dana is in skipAuthors' });
  });

  it('a request the search stopped returning is withdrawn, inside the scope only', () => {
    observeReviewRequest(seen(), T0);
    observeReviewRequest(seen({ number: 8 }), T0);
    expect(withdrawUnseenReviews(new Set(['review:acme/web#8']), () => false, T0)).toEqual([]);
    expect(withdrawUnseenReviews(new Set(['review:acme/web#8']), () => true, T0)).toEqual(['review:acme/web#7']);
    expect(latestRound(readReview('review:acme/web#7')!)!.state).toBe('withdrawn');
    expect(latestRound(readReview('review:acme/web#8')!)!.state).toBe('requested');
  });
});

describe('review notifications', () => {
  const key = 'review:acme/web#7';
  it('silences re-review-only delivery when disabled, including existing notifications', () => {
    const configFile: string = path.join(home, 'config.toml');
    fs.writeFileSync(configFile, '[reviews]\nreReviewNotifications = false\n');
    const item = observeReviewRequest(seen(), T0).item;
    Object.assign(item.rounds[0]!, { state: 'posted', reReview: { headSha: 'bbbbbbb2', at: new Date(T0).toISOString() } });
    writeReview(item);
    expect(refreshReviewNotifications(T0 + 1)).toEqual([]);
    expect(reviewAttention(T0 + 1)).toEqual([]);
    expect(latestRound(readReview(key)!)?.reReview).toEqual(item.rounds[0]!.reReview);
    fs.writeFileSync(configFile, '[reviews]\nreReviewNotifications = true\n');
    expect(refreshReviewNotifications(T0 + 2)[0]?.notification.text).toContain('Re-review needed');
    expect(reviewAttention(T0 + 2)).toHaveLength(1);
    fs.writeFileSync(configFile, '[reviews]\nreReviewNotifications = false\n');
    expect(refreshReviewNotifications(T0 + 3)).toEqual([]);
    expect(reviewAttention(T0 + 3)).toEqual([]);
  });

  it.each([true, false])('keeps draft notifications when reReviewNotifications is %s', (reReviewNotifications) => {
    fs.writeFileSync(path.join(home, 'config.toml'), `[reviews]\nreReviewNotifications = ${reReviewNotifications}\n`);
    const item = observeReviewRequest(seen(), T0).item;
    Object.assign(item.rounds[0]!, { state: 'drafted', verdict: 'approve', draftedAt: new Date(T0).toISOString() });
    writeReview(item);
    expect(refreshReviewNotifications(T0 + 1)[0]?.notification.text).toContain('Draft ready');
    expect(reviewAttention(T0 + 1)).toHaveLength(1);
  });

  it.each<{ state: ReviewRoundState; kind: ReviewNotification['kind'] }>([
    { state: 'drafted', kind: 'draft-ready' },
    { state: 'drafted', kind: 'needs-you' },
    { state: 'failed', kind: 'needs-you' },
    { state: 'posted', kind: 'published' },
  ])('keeps $state $kind attention alongside a moved head when re-review notifications are off', ({ state, kind }) => {
    fs.writeFileSync(path.join(home, 'config.toml'), '[reviews]\nreReviewNotifications = false\n');
    const item = observeReviewRequest(seen(), T0).item;
    Object.assign(item.rounds[0]!, { state, reReview: { headSha: 'bbbbbbb2', at: new Date(T0).toISOString() } });
    item.rounds[0]!.notification = { kind, at: new Date(T0).toISOString(), text: 'Review update' };
    expect(reviewAttention(T0 + 1, [item])).toHaveLength(1);
  });

  it('preserves a published notification while suppressing re-review-only delivery', () => {
    fs.writeFileSync(path.join(home, 'config.toml'), '[reviews]\nreReviewNotifications = false\n');
    const item = observeReviewRequest(seen(), T0).item;
    Object.assign(item.rounds[0]!, { state: 'posted', reReview: { headSha: 'bbbbbbb2', at: new Date(T0).toISOString() } });
    item.rounds[0]!.notification = { kind: 'published', at: new Date(T0).toISOString(), text: 'Review posted' };
    writeReview(item);
    expect(refreshReviewNotifications(T0 + 1)).toEqual([]);
    expect(reviewAttention(T0 + 1)[0]?.verb).toBe('published');
  });

  it('requests are silent; draft ready notifies once and opening only marks seen', () => {
    observeReviewRequest(seen(), T0);
    expect(refreshReviewNotifications(T0)).toEqual([]);
    expect(reviewAttention(T0)).toEqual([]);
    const item = readReview(key)!;
    Object.assign(item.rounds[0]!, { state: 'drafted', verdict: 'request_changes', blocking: [{ path: 'a.ts', line: 4, body: 'race' }], draftedAt: new Date(T0).toISOString() });
    writeReview(item);
    expect(refreshReviewNotifications(T0 + 1)[0]).toMatchObject({ hash: '#review-review%3Aacme%2Fweb%237', notification: { kind: 'needs-you', text: 'Draft ready (needs you): #7 Add the thing · request changes · 1 blocking' } });
    expect(refreshReviewNotifications(T0 + 2)).toEqual([]);
    markReviewSeen(key, T0 + 3);
    expect(latestRound(readReview(key)!)).toMatchObject({ seenAt: new Date(T0 + 3).toISOString(), notification: { kind: 'needs-you' } });
    expect(reviewAttention(T0 + 3)).toHaveLength(1);
    acknowledgeReview(key, T0 + 4);
    expect(reviewAttention(T0 + 4)).toEqual([]);
    expect(refreshReviewNotifications(T0 + 5)).toEqual([]);
  });

  it('approve waits with needs-you; an action clears it without renotifying', () => {
    const item = observeReviewRequest(seen(), T0).item;
    Object.assign(item.rounds[0]!, { state: 'drafted', verdict: 'approve', draftedAt: new Date(T0).toISOString() });
    writeReview(item);
    expect(refreshReviewNotifications(T0 + 1)[0]?.notification.kind).toBe('needs-you');
    expect(latestRound(readReview(key)!)?.needsYou).toBe(true);
    markReviewSeen(key, T0 + 2);
    expect(latestRound(readReview(key)!)?.needsYou).toBe(true);
    acknowledgeReview(key, T0 + 3);
    expect(latestRound(readReview(key)!)?.needsYou).toBeUndefined();
    expect(refreshReviewNotifications(T0 + 4)).toEqual([]);
  });

  it.each(['posted', 'withdrawn', 'dismissed', 'stale', 'closed', 'merged'] as const)('clears a ready notification when its round becomes %s', (state) => {
    const item = observeReviewRequest(seen(), T0).item;
    Object.assign(item.rounds[0]!, { state: 'drafted', draftedAt: new Date(T0).toISOString() });
    writeReview(item); refreshReviewNotifications(T0 + 1);
    const fresh = readReview(key)!;
    fresh.rounds[0]!.state = state;
    writeReview(fresh);
    expect(latestRound(readReview(key)!)?.notification).toBeUndefined();
    expect(refreshReviewNotifications(T0 + 2)).toEqual([]);
  });

  it('repairs a cached withdrawn notification on a closed PR', () => {
    const item = observeReviewRequest(seen(), T0).item;
    item.pr.state = 'CLOSED';
    Object.assign(item.rounds[0]!, { state: 'withdrawn', notification: { kind: 'draft-ready', at: new Date(T0).toISOString(), text: 'Draft ready' } });
    const file = path.join(home, 'reviews', 'acme-web-7', 'review.json');
    fs.writeFileSync(file, JSON.stringify(item));
    expect(refreshReviewNotifications(T0 + 1)).toEqual([]);
    expect(latestRound(readReview(key)!)?.notification).toBeUndefined();
  });

});

describe('drafts', () => {
  it('reads verdict and file/line blockers, rejects malformed or contradictory metadata, and defaults legacy drafts to comment', () => {
    observeReviewRequest(seen(), T0);
    const dir = reviewRoundDir('review:acme/web#7', 'RRE_1')!; fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'review.md'), 'Summary');
    fs.writeFileSync(path.join(dir, 'comments.json'), JSON.stringify([{ path: 'a.ts', line: 1, body: 'Consider a retry here.' }]));
    expect(readRoundDraft('review:acme/web#7', 'RRE_1')).toMatchObject({ verdict: 'comment', blocking: [] });
    const meta = (verdict: string, blocking: unknown[]) => fs.writeFileSync(path.join(dir, 'verdict.json'), JSON.stringify({ verdict, blocking }));
    meta('request_changes', [{ path: 'a.ts', line: 9, body: 'Race' }]);
    expect(readRoundDraft('review:acme/web#7', 'RRE_1')).toMatchObject({ verdict: 'request_changes', blocking: [{ path: 'a.ts', line: 9 }] });
    meta('approve', []);
    expect(readRoundDraft('review:acme/web#7', 'RRE_1')).toMatchObject({ verdict: 'approve', blocking: [] });
    meta('approve', [{ path: 'a.ts', line: 9, body: 'Race' }]);
    expect(readRoundDraft('review:acme/web#7', 'RRE_1')).toHaveProperty('error');
    meta('request_changes', []);
    expect(readRoundDraft('review:acme/web#7', 'RRE_1')).toHaveProperty('error');
    meta('comment', [{ path: 'a.ts', line: 9, body: 'Race' }]);
    expect(readRoundDraft('review:acme/web#7', 'RRE_1')).toMatchObject({ error: expect.stringContaining('Fix verdict.json') });
    meta('comment', [{ path: 'a.ts', line: 0, body: 'Race' }]);
    expect(readRoundDraft('review:acme/web#7', 'RRE_1')).toHaveProperty('error');
  });

  it('accepts an empty body only with an explicit approve verdict and no blockers', () => {
    observeReviewRequest(seen(), T0);
    const dir = reviewRoundDir('review:acme/web#7', 'RRE_1')!; fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'review.md'), '');
    fs.writeFileSync(path.join(dir, 'comments.json'), '[]');
    expect(readRoundDraft('review:acme/web#7', 'RRE_1')).toMatchObject({ error: expect.stringContaining('comment verdict needs an inline comment') });
    fs.writeFileSync(path.join(dir, 'verdict.json'), JSON.stringify({ verdict: 'approve', blocking: [] }));
    expect(readRoundDraft('review:acme/web#7', 'RRE_1')).toEqual({ body: '', comments: [], verdict: 'approve', blocking: [], decisions: [], threads: [] });
    fs.writeFileSync(path.join(dir, 'verdict.json'), JSON.stringify({ verdict: 'comment', blocking: [] }));
    expect(readRoundDraft('review:acme/web#7', 'RRE_1')).toMatchObject({ error: expect.stringContaining('comment verdict needs an inline comment') });
  });

  it('rejects a comment verdict with no inline findings and leaves the verdict for the drafter to fix', () => {
    observeReviewRequest(seen(), T0);
    const dir = reviewRoundDir('review:acme/web#7', 'RRE_1')!; fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'review.md'), 'The Submit and Approval gates are pending.');
    fs.writeFileSync(path.join(dir, 'comments.json'), '[]');
    fs.writeFileSync(path.join(dir, 'verdict.json'), JSON.stringify({ verdict: 'comment', blocking: [] }));
    expect(readRoundDraft('review:acme/web#7', 'RRE_1')).toMatchObject({ error: expect.stringContaining('Fix verdict.json') });
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'verdict.json'), 'utf8')).verdict).toBe('comment');
  });

  it('carries findings, verdicts, replies and the last reviewed head across rounds and redrafts', () => {
    const item = observeReviewRequest(seen(), T0).item;
    const dir = reviewRoundDir(item.key, 'RRE_1')!;
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'review.md'), 'One non-blocking suggestion.');
    fs.writeFileSync(path.join(dir, 'comments.json'), JSON.stringify([{ path: 'a.ts', line: 4, findingId: 'retry', body: 'Consider bounded retries.' }]));
    fs.writeFileSync(path.join(dir, 'verdict.json'), JSON.stringify({ verdict: 'comment', blocking: [] }));
    Object.assign(item.rounds[0]!, { state: 'drafted', verdict: 'comment', draftedAt: new Date(T0).toISOString() });
    writeReview(item);
    const next = observeReviewRequest(seen({ head: 'bbbbbbb2' }), T0 + 1000).item;
    const round = latestRound(next)!;
    round.openThreads = [{ id: 'thread', path: 'a.ts', line: 4, isOutdated: false, comments: [
      { author: 'chris', body: 'Consider bounded retries.', url: 'thread/1' },
      { author: 'dana', body: 'The caller already bounds retries.', url: 'thread/2' },
    ] }];
    const brief = reviewBrief(next, round, { identity: 'chris', id: 'job', outDir: '/x', checkout: '/x/checkout' });
    expect(brief).toContain('Last reviewed head: aaaaaaa1');
    expect(brief).toContain('aaaaaaa1...bbbbbbb2');
    expect(brief).toContain('One non-blocking suggestion.');
    expect(brief).toContain('The caller already bounds retries.');
    expect(brief).toContain('Earlier non-blocking findings stay non-blocking unless the code they refer to changed');
    expect(brief.indexOf('First check prior open threads')).toBeLessThan(brief.indexOf('1. Read the PR'));
    const fallback = reviewBrief(item, item.rounds[0]!, { identity: 'chris', id: 'job', outDir: '/x', checkout: '/x/checkout' });
    expect(fallback).toContain('gh api graphql --paginate');
    expect(fallback).toContain('fetch its remaining replies');

    writeReview(item);
    redraftReview(item.key, T0 + 2000);
    const redraft = readReview(item.key)!;
    expect(latestRound(redraft)!.previousReviews?.[0]).toMatchObject({ headSha: 'aaaaaaa1', verdict: 'comment' });
    fs.writeFileSync(path.join(dir, 'review.md'), 'Overwritten');
    expect(reviewBrief(redraft, latestRound(redraft)!, { identity: 'chris', id: 'job', outDir: '/x', checkout: '/x/checkout' })).toContain('One non-blocking suggestion.');
  });

  it('the brief drafts into the round directory and forbids every write to the PR', () => {
    observeReviewRequest(seen(), T0);
    const item = readReview('review:acme/web#7')!;
    const brief = reviewBrief(item, item.rounds[0]!, { identity: 'chris', id: 'd1', outDir: '/x/rounds/RRE_1', checkout: '/x/rounds/RRE_1/checkout' });
    expect(brief).toContain('dana asked chris for this review. You write the draft; you do not post it.');
    expect(brief).toContain('gh pr diff 7 --repo acme/web');
    expect(brief).toContain('git worktree add --detach /x/rounds/RRE_1/checkout FETCH_HEAD');
    expect(brief).toContain('Use no other path; lobstah removes it when the job ends.');
    expect(brief).not.toContain('<tmpdir>');
    expect(brief).toContain('Write three files in /x/rounds/RRE_1');
    expect(brief).toContain('Do not post, approve, request changes, comment on, push to, or edit the PR.');
    expect(brief).toContain('lobstah report d1 done');
    expect(brief).toContain("Follow the repo's own rules: read any review guidance at the PR head (REVIEW.md, CONTRIBUTING.md, AGENTS.md, CLAUDE.md");
    expect(brief).toContain('Follow any review rules appended below this brief too.');
  });

  it('the brief judges the code alone: a red or stale merge gate never downgrades the verdict or reaches the review', () => {
    observeReviewRequest(seen(), T0);
    const item = readReview('review:acme/web#7')!;
    const brief = reviewBrief(item, item.rounds[0]!, { identity: 'chris', id: 'd1', outDir: '/x', checkout: '/x/checkout' });
    expect(brief).toContain('Judge the code alone.');
    expect(brief).toContain('A merge gate, required check, submit or approval label, or CI status that is red, pending or older than the head');
    expect(brief).toContain('it never changes the verdict, and the review never mentions it or asks anyone to rerun it.');
    expect(brief).toContain('approve when there are no blockers or inline comments worth posting');
    expect(brief).toContain('comment only for real non-blocking findings in the diff');
    expect(brief).toContain('For approve, leave review.md empty or use at most one short line.');
    expect(brief).toContain('Process items outside the diff—issue checklists, manual or real-world verification still to do, and whether you ran tests—never change the verdict or go in the body.');
    expect(brief).not.toContain('ready to merge');
    expect(brief).toContain('A test that fails because of this change is a code finding: give its file and line.');
  });

  it('a stale or failed round re-drafts at the current head; others refuse', () => {
    observeReviewRequest(seen(), T0);
    expect(redraftReview('review:acme/web#7')).toContain('only a drafted, stale or failed round re-drafts');
    const item = readReview('review:acme/web#7')!;
    Object.assign(item.rounds[0]!, { state: 'stale', dispatch: 'd1', dispatchedAt: 'x', draftedAt: 'y', reason: 'moved' });
    item.pr.headSha = 'bbbbbbb2';
    item.pr.diffId = 'bbbbbbb2';
    item.pr.baseSha = 'new-base';
    writeReview(item);
    redraftReview('review:acme/web#7', T0);
    expect(readReview('review:acme/web#7')!.rounds[0]).toEqual({ id: 'RRE_1', requestEventId: 'RRE_1', requestedAt: '2026-10-15T09:00:00Z', requestedBy: 'dana', headSha: 'bbbbbbb2', baseSha: 'new-base', diffId: 'bbbbbbb2', state: 'requested', draftStarts: ['x'], byHand: true, previousReviews: [{ headSha: 'aaaaaaa1', body: '', comments: [], blocking: [] }] });
    expect(redraftReview('review:acme/web#9')).toBe('no review item review:acme/web#9');
  });
});

describe('dismiss', () => {
  it('dismisses an open round, once', () => {
    observeReviewRequest(seen(), T0);
    dismissReview('review:acme/web#7', 'glass', T0);
    expect(latestRound(readReview('review:acme/web#7')!)).toMatchObject({ state: 'dismissed', by: 'glass' });
    expect(dismissReview('review:acme/web#7', 'cli')).toContain('already dismissed');
    expect(reviewAttention(T0)).toEqual([]);
  });
});
