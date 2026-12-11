import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  appendStatus,
  claimNext,
  claimBait,
  signOnTrap,
  loadConfig,
  resolveDispatch,
  ensureLayout,
  laneDirs,
  latestRound,
  observeReviewRequest,
  pendingIds,
  queuedDescriptor,
  readReview,
  readRoundDraft,
  reviewCheckoutDir,
  reviewRoundDir,
  writeReview,
  answerReviewDecision,
  redraftReview,
  withdrawUnseenReviews,
} from '@lobstah/core';
import { draftReviewOnDemand, draftReviews, requestNewReview, refreshReviewDrafts } from '../src/loops/reviews.js';
import type { GhGraphql } from '../src/loops/reviews.js';
import { REVIEW_DECISIONS } from '../../../test/review-decisions.js';
import { removeTempDir } from '../../../test/temp-dir.js';

let home: string;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'lobstah-reviews-draft-'));
  process.env.LOBSTAH_HOME = home;
  ensureLayout();
  process.env.LOBSTAH_TEST_REVIEW_TOKEN = 'fixture';
});
afterEach(() => {
  removeTempDir(home);
  delete process.env.LOBSTAH_HOME;
  delete process.env.LOBSTAH_TEST_REVIEW_TOKEN;
});

const NOW = Date.parse('2026-10-15T12:00:00Z');
const KEY = 'review:acme/web#7';
const config = (...lines: string[]) =>
  fs.writeFileSync(path.join(home, 'config.toml'), ['[reviews]', 'enabled = true', 'requestedAfter = "1970-01-01T00:00:00Z"', 'identity = "chris"', 'tokenEnv = "LOBSTAH_TEST_REVIEW_TOKEN"', ...(lines.some((s) => s.startsWith('work') || s.startsWith('mode')) ? [] : ['mode = "auto-draft"']), ...lines, '[repos.web]', 'path = "/w"'].join('\n'));

function request(over: { number?: number; repoKey?: string | null; head?: string; skip?: string } = {}): string {
  const number = over.number ?? 7;
  observeReviewRequest(
    {
      pr: {
        owner: 'acme',
        repo: 'web',
        number,
        url: `https://github.com/acme/web/pull/${number}`,
        title: 'Add the thing',
        author: 'dana',
        headSha: over.head ?? 'aaaaaaa1',
        diffId: over.head ?? 'aaaaaaa1',
        ...(over.repoKey === null ? {} : { repoKey: over.repoKey ?? 'web' }),
      },
      round: { id: `RRE_${number}`, requestedAt: '2026-10-15T11:00:00Z', requestedBy: 'dana' },
      ...(over.skip ? { skip: over.skip } : {}),
    },
    NOW,
  );
  return `review:acme/web#${number}`;
}

const round = (key = KEY) => latestRound(readReview(key)!)!;
const currentPr: GhGraphql = () => ({ status: 0, stdout: JSON.stringify({ data: { repository: { pullRequest: { state: 'OPEN', headRefOid: readReview(KEY)!.pr.headSha } } } }) });

describe('starting a review job', () => {
  it.each(['notify', 'on-demand', 'auto-draft', 'auto-review'])('New review preserves the dismissed round and follows %s', mode => {
    config(`mode = "${mode}"`);
    request();
    const old = readReview(KEY)!;
    Object.assign(old.rounds[0]!, { state: 'dismissed', verdict: 'comment', reason: 'skipped' });
    old.pr.headSha = 'bbbbbbb2'; writeReview(old);
    expect(requestNewReview(KEY, NOW, currentPr)).toBeUndefined();
    const item = readReview(KEY)!;
    expect(item.rounds).toHaveLength(2);
    expect(item.rounds[0]).toMatchObject({ state: 'dismissed', headSha: 'aaaaaaa1', reason: 'skipped' });
    expect(round()).toMatchObject({ state: mode.startsWith('auto-') ? 'drafting' : 'requested', headSha: 'bbbbbbb2', localRequest: true });
    expect(round().byHand).toBeUndefined();
    expect(round().decisionAnswers).toBeUndefined();
    expect(round().reason).toBeUndefined();
    expect(pendingIds('chore')).toHaveLength(mode.startsWith('auto-') ? 1 : 0);
    expect(withdrawUnseenReviews(new Set(), () => true)).toEqual([]);
    expect(requestNewReview(KEY, NOW, currentPr)).toContain('Only a skipped');
  });

  it('New review respects the daily limit and can still be drafted explicitly', async () => {
    config('mode = "auto-draft"', 'maxPerDay = 0');
    request();
    const item = readReview(KEY)!;
    item.rounds[0]!.state = 'dismissed'; writeReview(item);
    expect(requestNewReview(KEY, NOW, currentPr)).toBeUndefined();
    expect(round()).toMatchObject({ state: 'requested', reason: expect.stringContaining('maxPerDay = 0') });
    expect(pendingIds('chore')).toEqual([]);
    expect(await draftReviewOnDemand(KEY, NOW)).toBeUndefined();
    expect(round().state).toBe('drafting');
  });

  it('New review refreshes a dismissed PR head, refusing closed or unreadable PRs without losing history', () => {
    config('mode = "on-demand"'); request();
    const item = readReview(KEY)!; item.rounds[0]!.state = 'dismissed'; writeReview(item);
    const closed: GhGraphql = () => ({ status: 0, stdout: JSON.stringify({ data: { repository: { pullRequest: { state: 'MERGED', headRefOid: 'bbb' } } } }) });
    expect(requestNewReview(KEY, NOW, closed)).toContain('closed');
    expect(requestNewReview(KEY, NOW, () => ({ status: 1, stdout: '' }))).toContain('could not be read');
    expect(readReview(KEY)!.rounds).toHaveLength(1);
    expect(requestNewReview(KEY, NOW, () => ({ status: 0, stdout: JSON.stringify({ data: { repository: { pullRequest: { state: 'OPEN', headRefOid: 'fresh-head' } } } }) }))).toBeUndefined();
    expect(round()).toMatchObject({ state: 'requested', headSha: 'fresh-head' });
    expect(readReview(KEY)!.pr.diffId).toBeUndefined();
    expect(readReview(KEY)!.rounds[0]).toMatchObject({ state: 'dismissed', headSha: 'aaaaaaa1' });
  });

  it('New review starts from a posted round only once the PR head moved', () => {
    config('mode = "auto-draft"'); request();
    const item = readReview(KEY)!; Object.assign(item.rounds[0]!, { state: 'posted', postedAt: new Date(NOW).toISOString() }); writeReview(item);
    expect(requestNewReview(KEY, NOW, currentPr)).toContain('Only a skipped');
    const moved: GhGraphql = () => ({ status: 0, stdout: JSON.stringify({ data: { repository: { pullRequest: { state: 'OPEN', headRefOid: 'bbbbbbb2' } } } }) });
    expect(requestNewReview(KEY, NOW, moved)).toBeUndefined();
    expect(readReview(KEY)!.rounds.map(r => [r.state, r.headSha])).toEqual([['posted', 'aaaaaaa1'], ['drafting', 'bbbbbbb2']]);
  });

  it('a repeated GitHub event updates a local request without replacing its id or history', () => {
    config('mode = "on-demand"'); request();
    const item = readReview(KEY)!;
    item.rounds[0]!.state = 'dismissed'; writeReview(item);
    requestNewReview(KEY, NOW, currentPr);
    const id = round().id;
    request();
    expect(readReview(KEY)!.rounds).toHaveLength(2);
    expect(round()).toMatchObject({ id, requestEventId: 'RRE_7', requestedAt: new Date(NOW).toISOString(), headSha: 'aaaaaaa1' });
  });
  it('notify starts no jobs; on-demand starts only the clicked round as a pending-only headless review', async () => {
    config('mode = "notify"');
    request();
    draftReviews('chris', () => {}, NOW);
    expect(pendingIds('chore')).toEqual([]);
    expect(await draftReviewOnDemand(KEY, NOW)).toContain('notify mode');
    config('mode = "on-demand"');
    request({ number: 8 });
    draftReviews('chris', () => {}, NOW);
    expect(pendingIds('chore')).toEqual([]);
    expect(await draftReviewOnDemand(KEY, NOW)).toBeUndefined();
    expect(round()).toMatchObject({ state: 'drafting', draftOnly: true });
    expect(queuedDescriptor(round().dispatch!, 'chore')).toMatchObject({
      readOnly: true, harness: 'codex', sessionMode: 'fresh',
      reviewTests: { commandSecs: 180, draftReserveSecs: 180, draftDir: reviewRoundDir(KEY, round().id) },
    });
    expect(round('review:acme/web#8').state).toBe('requested');
    expect(pendingIds('chore')).toHaveLength(1);
  });

  it.each(['notify', 'on-demand'])('%s repo overrides stop automatic jobs even with a publishing global default', (mode) => {
    config('mode = "auto-review"');
    fs.appendFileSync(path.join(home, 'config.toml'), `\n[repos.web.reviews]\nmode = "${mode}"\npublish = true\n`);
    request();
    draftReviews('chris', () => {}, NOW);
    expect(pendingIds('chore')).toEqual([]);
    expect(round().state).toBe('requested');
  });

  it('on-demand uses the repo publish toggle and leaves other requests untouched', async () => {
    config('mode = "notify"');
    fs.appendFileSync(path.join(home, 'config.toml'), '\n[repos.web.reviews]\nmode = "on-demand"\npublish = true\n');
    request();
    request({ number: 8 });
    expect(await draftReviewOnDemand(KEY, NOW)).toBeUndefined();
    expect(round()).toMatchObject({ state: 'drafting', publish: true, draftOnly: false });
    expect(round('review:acme/web#8').state).toBe('requested');
    expect(pendingIds('chore')).toHaveLength(1);
  });

  it('a review asked for by hand runs past the daily cap, and still counts toward it', async () => {
    config('maxPerDay = 1');
    request({ number: 3 });
    request({ number: 4 });
    draftReviews('chris', () => {}, NOW);
    expect([round('review:acme/web#3'), round('review:acme/web#4')].filter((r) => r.state === 'drafting')).toHaveLength(1);
    const waiting = [3, 4].map((n) => `review:acme/web#${n}`).find((k) => round(k).state === 'requested')!;
    expect(await draftReviewOnDemand(waiting, NOW)).toBeUndefined();
    expect(round(waiting).state).toBe('drafting');
    expect(pendingIds('chore')).toHaveLength(2);
    request({ number: 5 });
    draftReviews('chris', () => {}, NOW);
    expect(round('review:acme/web#5')).toMatchObject({ state: 'requested', reason: expect.stringContaining('daily cap on automatic reviews') });
  });

  it('a manual start counts toward the day, so an automatic review after it is capped', async () => {
    config('mode = "on-demand"', 'maxPerDay = 1');
    request();
    expect(await draftReviewOnDemand(KEY, NOW)).toBeUndefined();
    config('maxPerDay = 1');
    request({ number: 8 });
    draftReviews('chris', () => {}, NOW);
    expect(round('review:acme/web#8')).toMatchObject({ state: 'requested', reason: expect.stringContaining('daily cap') });
  });

  it('a redraft past the cap runs, whether started at once or by the next pick cycle, and counts every start', async () => {
    config('mode = "on-demand"', 'maxPerDay = 1');
    request();
    expect(await draftReviewOnDemand(KEY, NOW)).toBeUndefined();
    const firstDispatch = round().dispatch;
    const item = readReview(KEY)!;
    item.rounds[0]!.state = 'failed';
    writeReview(item);
    expect(await draftReviewOnDemand(KEY, NOW)).toBeUndefined();
    expect(round()).toMatchObject({ state: 'drafting', onDemand: true });
    expect(round().draftStarts).toHaveLength(2);
    expect(round().dispatch).not.toBe(firstDispatch);
    const job = queuedDescriptor(round().dispatch!, 'chore')!;
    expect(job).toMatchObject({ harness: 'codex', sessionMode: 'fresh' });
    expect(job.trapAny).toBeUndefined();
    expect(job.followUp).toBeUndefined();
    const again = readReview(KEY)!;
    again.rounds[0]!.state = 'failed';
    writeReview(again);
    const { redraftReviewRound } = await import('../src/reviews-post.js');
    expect(await redraftReviewRound(KEY, { now: NOW })).toBeUndefined();
    expect(round().byHand).toBe(true);
    draftReviews('chris', () => {}, NOW);
    expect(round()).toMatchObject({ state: 'drafting', onDemand: true });
    expect(round().byHand).toBeUndefined();
    expect(round().draftStarts).toHaveLength(3);
  });
  it('work = trap: a read-only chore for a free trap of the repo, with the cost bounds and the trap wait', () => {
    config('work = "trap"', 'maxBudgetUsd = 3');
    fs.appendFileSync(path.join(home, 'config.toml'), '\n[hooks.brief]\nprReview = "Flag missing tests."\n[repos.web.hooks.brief]\nprReview = "Check the migration order."\n');
    request();
    draftReviews('chris', () => {}, NOW);
    const r = round();
    expect(r).toMatchObject({ state: 'drafting', dispatchedAt: new Date(NOW).toISOString() });
    const d = queuedDescriptor(r.dispatch!, 'chore')!;
    expect(d).toMatchObject({
      repo: 'web',
      readOnly: true,
      trapAny: true,
      limits: { wallClockSecs: 900, maxTurns: 40, maxBudgetUsd: 3 },
      systemRepair: { trapWaitUntil: new Date(NOW + 600_000).toISOString() },
    });
    expect(d.brief).toContain(reviewRoundDir(KEY, 'RRE_7')!);
    expect(d.brief).toContain('Do not post, approve, request changes, comment on, push to, or edit the PR.');
    expect(d.brief.endsWith('\n\nFlag missing tests.\n\nCheck the migration order.')).toBe(true);
    expect(fs.existsSync(reviewRoundDir(KEY, 'RRE_7')!)).toBe(true);
    draftReviews('chris', () => {}, NOW);
    expect(pendingIds('chore')).toHaveLength(1);
  });

  describe('a re-draft with reviewer notes', () => {
    const PR_REVIEW_HOOKS = '\n\nFlag missing tests.\n\nCheck the migration order.';
    function redraftBrief(reviewerNotes?: string): string {
      config('work = "headless"', 'mode = "auto-draft"');
      fs.appendFileSync(path.join(home, 'config.toml'), '\n[hooks.brief]\nprReview = "Flag missing tests."\n[repos.web.hooks.brief]\nprReview = "Check the migration order."\n');
      request();
      const failed = readReview(KEY)!;
      latestRound(failed)!.state = 'failed';
      writeReview(failed);
      expect(typeof redraftReview(KEY, NOW, reviewerNotes)).toBe('object');
      draftReviews('chris', () => {}, NOW);
      return queuedDescriptor(round().dispatch!, 'chore')!.brief;
    }

    it('lists each note as a requirement near the top of the brief and keeps them on the round', () => {
      const brief = redraftBrief('  Focus on the retry loop.\n- Ignore the docs.  ');
      const lines = brief.split('\n');
      expect(lines.slice(2, 5)).toEqual(['Requirements from the person who asked for this review:', '- note-1: Focus on the retry loop.', '- note-2: Ignore the docs.']);
      expect(brief).toContain('If any note is not met, the verdict is request_changes.');
      expect(brief.indexOf('Requirements from the person')).toBeLessThan(brief.indexOf('1. Read the PR'));
      expect(brief.endsWith(PR_REVIEW_HOOKS)).toBe(true);
      expect(round().reviewerNotes).toBe('Focus on the retry loop.\n- Ignore the docs.');
    });

    it.each([undefined, '', '   '])('leaves the brief unchanged for notes %j', (reviewerNotes) => {
      const brief = redraftBrief(reviewerNotes);
      expect(brief.endsWith(PR_REVIEW_HOOKS)).toBe(true);
      expect(brief).not.toContain('Requirements from the person');
      expect(brief).not.toContain('"requirements"');
      expect(round().reviewerNotes).toBeUndefined();
    });

    it('drops the notes when the round is re-drafted again without them', () => {
      redraftBrief('Focus on the retry loop.');
      const drafting = readReview(KEY)!;
      latestRound(drafting)!.state = 'failed';
      writeReview(drafting);
      expect(typeof redraftReview(KEY, NOW + 1)).toBe('object');
      expect(round().reviewerNotes).toBeUndefined();
    });
  });

  describe('a re-draft of an approved review with notes', () => {
    const SCREENSHOTS = 'We do want screenshot evidence.';
    const SCREENSHOTS_FINDING = { path: 'src/settings.tsx', line: 12, body: 'Add screenshots of the new settings page to the PR.', findingId: 'screenshots' };

    function writeDraft(verdict: Record<string, unknown>, body: string): void {
      const dir = reviewRoundDir(KEY, 'RRE_7')!;
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'review.md'), body);
      fs.writeFileSync(path.join(dir, 'verdict.json'), JSON.stringify(verdict));
    }

    function redraftApproved(reviewerNotes?: string): string {
      config('work = "headless"', 'mode = "auto-draft"', 'maxRetries = 0');
      request();
      writeDraft({ verdict: 'approve', blocking: [] }, '');
      const approved = readReview(KEY)!;
      Object.assign(latestRound(approved)!, { state: 'drafted', verdict: 'approve', blocking: [], draftedAt: new Date(NOW).toISOString() });
      writeReview(approved);
      expect(typeof redraftReview(KEY, NOW, reviewerNotes)).toBe('object');
      expect(round().previousReviews?.at(-1)?.verdict).toBe('approve');
      draftReviews('chris', () => {}, NOW);
      return round().dispatch!;
    }

    function finishDraft(dispatch: string, verdict: Record<string, unknown>, body = ''): void {
      writeDraft(verdict, body);
      claimNext('chore');
      appendStatus(dispatch, 'chore', 'done', 'drafted');
      draftReviews('chris', () => {}, NOW);
    }

    it('refuses an approve while a note is not met, even after an earlier approve', () => {
      const dispatch = redraftApproved(SCREENSHOTS);
      finishDraft(dispatch, { verdict: 'approve', blocking: [], requirements: [{ id: 'note-1', met: false, reason: 'The PR body says there are no screenshots yet.' }] });
      expect(round()).toMatchObject({ state: 'failed', reason: expect.stringContaining('the verdict must be request_changes') });
    });

    it('drafts request changes with a blocking finding for each unmet note and lists it in the body', () => {
      const dispatch = redraftApproved(SCREENSHOTS);
      finishDraft(dispatch, {
        verdict: 'request_changes',
        blocking: [SCREENSHOTS_FINDING],
        requirements: [{ id: 'note-1', met: false, reason: 'The PR body says there are no screenshots yet.', findingId: 'screenshots' }],
      }, 'The settings page has no visual evidence.');
      expect(round()).toMatchObject({ state: 'drafted', verdict: 'request_changes', blocking: [SCREENSHOTS_FINDING] });
      const draft = readRoundDraft(KEY, 'RRE_7');
      if ('error' in draft) throw new Error(draft.error);
      expect(draft.requirements).toEqual([{ id: 'note-1', note: SCREENSHOTS, met: false, reason: 'The PR body says there are no screenshots yet.', findingId: 'screenshots' }]);
      expect(draft.body).toBe(`The settings page has no visual evidence.\n\n**Requirements from the person who asked for this review**\n\n- Not met: ${SCREENSHOTS} — The PR body says there are no screenshots yet.`);
    });

    it('refuses an unmet note without a blocking finding of its own', () => {
      const dispatch = redraftApproved(SCREENSHOTS);
      finishDraft(dispatch, {
        verdict: 'request_changes',
        blocking: [{ ...SCREENSHOTS_FINDING, findingId: 'other' }],
        requirements: [{ id: 'note-1', met: false, reason: 'No screenshots.', findingId: 'screenshots' }],
      }, 'Missing evidence.');
      expect(round()).toMatchObject({ state: 'failed', reason: expect.stringContaining('note-1 is not met, so it needs a findingId') });
    });

    it('refuses a draft that does not check every note', () => {
      const dispatch = redraftApproved(`${SCREENSHOTS}\nKeep the retry loop.`);
      finishDraft(dispatch, { verdict: 'approve', blocking: [], requirements: [{ id: 'note-1', met: true, reason: 'Screenshots are attached.' }] });
      expect(round()).toMatchObject({ state: 'failed', reason: expect.stringContaining('note-2 is missing') });
    });

    it('allows an approve when every note is met', () => {
      const dispatch = redraftApproved(SCREENSHOTS);
      finishDraft(dispatch, { verdict: 'approve', blocking: [], requirements: [{ id: 'note-1', met: true, reason: 'The PR body links two screenshots.' }] });
      expect(round()).toMatchObject({ state: 'drafted', verdict: 'approve', blocking: [] });
      const draft = readRoundDraft(KEY, 'RRE_7');
      if ('error' in draft) throw new Error(draft.error);
      expect(draft.body).toBe(`**Requirements from the person who asked for this review**\n\n- Met: ${SCREENSHOTS} — The PR body links two screenshots.`);
    });

    it('leaves a round without notes unchanged', () => {
      const dispatch = redraftApproved();
      finishDraft(dispatch, { verdict: 'approve', blocking: [] });
      expect(round()).toMatchObject({ state: 'drafted', verdict: 'approve', blocking: [] });
      const draft = readRoundDraft(KEY, 'RRE_7');
      if ('error' in draft) throw new Error(draft.error);
      expect(draft).toMatchObject({ body: '', requirements: [] });
    });
  });

  it('defaults to fresh headless Codex jobs, never claims a trap, and queues several within the daily cap', () => {
    config('maxPerDay = 2');
    fs.appendFileSync(path.join(home, 'config.toml'), '\n[harness]\ndefault = "claude"\n[harness.codex]\nheadless_sandbox = "danger-full-access"\nheadless_model = "gpt-5.6-sol"\n');
    const worktree = path.join(home, 'trap');
    fs.mkdirSync(worktree);
    const reg = signOnTrap({ sessionId: 'review-trap', harness: 'codex', repo: 'web', worktree, cwd: worktree, ttlMs: 60_000 });
    if ('held' in reg) throw new Error('trap held');
    request(); request({ number: 8 }); request({ number: 9 });
    draftReviews('chris', () => {}, NOW);
    const jobs = pendingIds('chore').map(id => queuedDescriptor(id, 'chore')!);
    expect(jobs).toHaveLength(2);
    for (const job of jobs) {
      expect(job).toMatchObject({ harness: 'codex', readOnly: true, sessionMode: 'fresh' });
      expect(job.trapAny).toBeUndefined();
      expect(job.for).toBeUndefined();
      expect(job.followUp).toBeUndefined();
      expect(resolveDispatch(job, loadConfig())).toMatchObject({ codexSandbox: 'danger-full-access', model: 'gpt-5.6-sol' });
    }
    expect(claimBait(reg.ok)).toBeNull();
    expect(round('review:acme/web#9').reason).toContain('daily cap');
  });

  it('work = headless queues for the daemon; work = off starts nothing', () => {
    config('work = "headless"');
    request();
    draftReviews('chris', () => {}, NOW);
    expect(queuedDescriptor(round().dispatch!, 'chore')!.trapAny).toBeUndefined();

    config('work = "off"');
    request({ number: 8 });
    draftReviews('chris', () => {}, NOW);
    expect(round('review:acme/web#8')).toMatchObject({ state: 'requested' });
    expect(round('review:acme/web#8').reason).toBeUndefined();
  });

  it('a skip rule, an unconfigured repo, and the daily cap start no job and say why', () => {
    config('maxPerDay = 1');
    request({ number: 1, skip: 'skipped: author dana is in skipAuthors' });
    request({ number: 2, repoKey: null });
    request({ number: 3 });
    request({ number: 4 });
    draftReviews('chris', () => {}, NOW);
    expect(round('review:acme/web#1')).toMatchObject({ state: 'requested', reason: 'skipped: author dana is in skipAuthors' });
    expect(round('review:acme/web#2').reason).toContain('not a configured repo');
    const states = [round('review:acme/web#3'), round('review:acme/web#4')];
    expect(states.filter((r) => r.state === 'drafting')).toHaveLength(1);
    const capped = [3, 4].find(n => round(`review:acme/web#${n}`).state === 'requested');
    expect(round(`review:acme/web#${capped}`).reason).toBe(
      `no job: the daily cap on automatic reviews ([reviews].maxPerDay = 1) is reached; it starts after 2026-10-16T00:00:00.000Z, or start it now with lobstah reviews draft review:acme/web#${capped}`,
    );
    expect(pendingIds('chore')).toHaveLength(1);
  });
});

describe('finishing a review job', () => {
  function drafting(): string {
    config('work = "headless"', 'maxRetries = 0');
    request();
    draftReviews('chris', () => {}, NOW);
    const id = round().dispatch!;
    claimNext('chore');
    return id;
  }

  it('done with review.md and comments.json: drafted', () => {
    const id = drafting();
    const dir = reviewRoundDir(KEY, 'RRE_7')!;
    fs.writeFileSync(path.join(dir, 'review.md'), 'Looks right; one question inline.');
    fs.writeFileSync(path.join(dir, 'comments.json'), JSON.stringify([{ path: 'src/a.ts', line: 12, side: 'RIGHT', body: 'Why not reuse b()?' }]));
    appendStatus(id, 'chore', 'done', 'drafted', '2026-10-15T12:10:00.000Z');
    draftReviews('chris', () => {}, NOW + 600_000);
    expect(round()).toMatchObject({ state: 'drafted', draftedAt: '2026-10-15T12:10:00.000Z' });
  });

  it('done without a draft, or with bad comments, or failed: failed with the reason', () => {
    const id = drafting();
    appendStatus(id, 'chore', 'done', 'drafted');
    draftReviews('chris', () => {}, NOW);
    expect(round()).toMatchObject({ state: 'failed' });
    expect(round().reason).toContain('no review.md');

    const item = readReview(KEY)!;
    Object.assign(item.rounds[0]!, { state: 'drafting' });
    writeReview(item);
    const dir = reviewRoundDir(KEY, 'RRE_7')!;
    fs.writeFileSync(path.join(dir, 'review.md'), 'ok');
    fs.writeFileSync(path.join(dir, 'comments.json'), JSON.stringify([{ path: 'a.ts', line: 0, body: 'x' }]));
    draftReviews('chris', () => {}, NOW);
    expect(round().reason).toContain('comments.json entry 0 needs path, a positive line, and a body');
  });

  it('a failed job fails the round', () => {
    const id = drafting();
    appendStatus(id, 'chore', 'failed', 'wall clock');
    draftReviews('chris', () => {}, NOW);
    expect(round()).toMatchObject({ state: 'failed', reason: 'the review job failed: wall clock' });
  });

  it('keeps a completed approval fresh when a base merge preserves the patch', () => {
    const id = drafting();
    const dir = reviewRoundDir(KEY, 'RRE_7')!;
    fs.writeFileSync(path.join(dir, 'review.md'), '');
    fs.writeFileSync(path.join(dir, 'comments.json'), '[]');
    fs.writeFileSync(path.join(dir, 'verdict.json'), JSON.stringify({ verdict: 'approve', blocking: [] }));
    const item = readReview(KEY)!;
    item.pr.headSha = 'bbbbbbb2';
    item.pr.diffId = item.rounds[0]!.diffId;
    writeReview(item);
    appendStatus(id, 'chore', 'done', 'drafted');
    draftReviews('chris', () => {}, NOW);
    expect(round()).toMatchObject({ state: 'drafted', verdict: 'approve', headSha: 'aaaaaaa1' });
  });

  it('a head that moved while the job ran starts a fresh round', () => {
    const id = drafting();
    fs.writeFileSync(path.join(reviewRoundDir(KEY, 'RRE_7')!, 'review.md'), 'fine');
    request({ head: 'bbbbbbb2' });
    appendStatus(id, 'chore', 'done', 'drafted');
    draftReviews('chris', () => {}, NOW);
    expect(readReview(KEY)!.rounds[0]).toMatchObject({ state: 'withdrawn', headSha: 'aaaaaaa1' });
    expect(round()).toMatchObject({ state: 'requested', headSha: 'bbbbbbb2' });
    draftReviews('chris', () => {}, NOW + 30_000);
    expect(round()).toMatchObject({ state: 'drafting', headSha: 'bbbbbbb2' });
  });

  it('audit 21 leaves expired trap fallback to the daemon without rewriting the queue', () => {
    config('work = "trap"');
    request();
    draftReviews('chris', () => {}, NOW);
    const id = round().dispatch!;
    draftReviews('chris', () => {}, NOW + 599_000);
    expect(queuedDescriptor(id, 'chore')!.trapAny).toBe(true);
    const queued = queuedDescriptor(id, 'chore');
    draftReviews('chris', () => {}, NOW + 600_000);
    expect(queuedDescriptor(id, 'chore')).toEqual(queued);
    expect(queuedDescriptor(id, 'chore')!.trapAny).toBe(true);
  });

  it("a withdrawn round's running job is cancelled", () => {
    const id = drafting();
    const item = readReview(KEY)!;
    item.rounds[0]!.state = 'withdrawn';
    writeReview(item);
    draftReviews('chris', () => {}, NOW);
    expect(fs.existsSync(path.join(laneDirs('chore').active, id, 'cancel'))).toBe(true);
  });
});

describe('the review checkout', () => {
  let repo: string;
  const git = (...args: string[]) => spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
  const checkout = () => reviewCheckoutDir(KEY, 'RRE_7')!;
  const listed = () => git('worktree', 'list', '--porcelain').stdout.includes(path.basename(path.dirname(checkout())));

  beforeEach(() => {
    repo = path.join(home, 'web');
    fs.mkdirSync(repo);
    git('init', '-q', '-b', 'main');
    git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'one');
    fs.writeFileSync(path.join(home, 'config.toml'), ['[reviews]', 'enabled = true', 'requestedAfter = "1970-01-01T00:00:00Z"', 'work = "headless"', '[repos.web]', `path = '${repo.replaceAll('\\', '/')}'`].join('\n'));
  });

  function drafting(): string {
    request();
    draftReviews('chris', () => {}, NOW);
    const id = round().dispatch!;
    claimNext('chore');
    expect(queuedOrActiveBrief(id)).toContain(`git worktree add --detach ${checkout()} FETCH_HEAD`);
    git('worktree', 'add', '-q', '--detach', checkout(), 'HEAD');
    expect(fs.existsSync(checkout())).toBe(true);
    return id;
  }
  const queuedOrActiveBrief = (id: string): string => JSON.parse(fs.readFileSync(path.join(laneDirs('chore').active, id, 'descriptor.json'), 'utf8')).brief;
  const gone = () => {
    expect(fs.existsSync(checkout())).toBe(false);
    expect(git('worktree', 'list', '--porcelain').stdout).not.toContain(checkout());
  };

  it('is removed when the round is drafted', () => {
    const id = drafting();
    fs.writeFileSync(path.join(reviewRoundDir(KEY, 'RRE_7')!, 'review.md'), 'Fine.');
    fs.writeFileSync(path.join(reviewRoundDir(KEY, 'RRE_7')!, 'verdict.json'), JSON.stringify({ verdict: 'approve', blocking: [] }));
    appendStatus(id, 'chore', 'done', 'drafted');
    draftReviews('chris', () => {}, NOW);
    expect(round().state).toBe('drafted');
    gone();
  });

  it('carries answers to surviving question ids when a new head is redrafted', () => {
    const id = drafting();
    const dir = reviewRoundDir(KEY, 'RRE_7')!;
    fs.writeFileSync(path.join(dir, 'review.md'), '');
    fs.writeFileSync(path.join(dir, 'verdict.json'), JSON.stringify({ verdict: 'comment', blocking: [], decisions: REVIEW_DECISIONS }));
    appendStatus(id, 'chore', 'done', 'drafted');
    draftReviews('chris', () => {}, NOW);
    const first = round();
    const draft = { roundId: first.id, headSha: first.headSha, draftedAt: first.draftedAt! };
    expect(answerReviewDecision(KEY, draft, 'rollout-owner', { optionId: 'platform' })).toBeUndefined();
    expect(answerReviewDecision(KEY, draft, 'existing-users', { text: 'Ask each user.' })).toBeUndefined();
    const moved = readReview(KEY)!;
    moved.pr.headSha = 'bbbbbbb2'; moved.pr.diffId = 'new-diff';
    latestRound(moved)!.state = 'stale'; writeReview(moved);
    expect(typeof redraftReview(KEY, NOW + 1)).toBe('object');
    draftReviews('chris', () => {}, NOW + 2);
    const next = round().dispatch!;
    claimNext('chore');
    expect(queuedOrActiveBrief(next)).toContain('Previous calls (preserve ids');
    fs.writeFileSync(path.join(dir, 'verdict.json'), JSON.stringify({ verdict: 'comment', blocking: [], decisions: [REVIEW_DECISIONS[0], { ...REVIEW_DECISIONS[1], id: 'new-question' }] }));
    appendStatus(next, 'chore', 'done', 'redrafted');
    draftReviews('chris', () => {}, NOW + 3);
    expect(round()).toMatchObject({ state: 'drafted', headSha: 'bbbbbbb2', decisionAnswers: { 'rollout-owner': { optionId: 'platform' } } });
    expect(round().decisionAnswers).not.toHaveProperty('existing-users');
    expect(round().decisionAnswers).not.toHaveProperty('new-question');
  });

  it('is removed when a new head supersedes the completed draft', () => {
    const id = drafting();
    fs.writeFileSync(path.join(reviewRoundDir(KEY, 'RRE_7')!, 'review.md'), 'Fine.');
    request({ head: 'bbbbbbb2' });
    appendStatus(id, 'chore', 'done', 'drafted');
    draftReviews('chris', () => {}, NOW);
    expect(readReview(KEY)!.rounds[0]!.state).toBe('withdrawn');
    expect(round()).toMatchObject({ state: 'requested', headSha: 'bbbbbbb2' });
    gone();
    draftReviews('chris', () => {}, NOW + 30_000);
    expect(round()).toMatchObject({ state: 'drafting', headSha: 'bbbbbbb2' });
  });

  it('is removed when the job fails', () => {
    const id = drafting();
    appendStatus(id, 'chore', 'failed', 'wall clock');
    draftReviews('chris', () => {}, NOW);
    expect(round()).toMatchObject({ state: 'drafting', attempts: 2 });
    gone();
  });

  it("is removed once a withdrawn round's job ends, not while it still runs", () => {
    const id = drafting();
    const item = readReview(KEY)!;
    item.rounds[0]!.state = 'withdrawn';
    writeReview(item);
    draftReviews('chris', () => {}, NOW);
    expect(fs.existsSync(path.join(laneDirs('chore').active, id, 'cancel'))).toBe(true);
    expect(fs.existsSync(checkout())).toBe(true);
    appendStatus(id, 'chore', 'failed', 'cancelled by request');
    draftReviews('chris', () => {}, NOW);
    gone();
  });

  it('is removed for a round a re-request superseded, once its cancelled job ends', () => {
    const id = drafting();
    observeReviewRequest(
      {
        pr: { owner: 'acme', repo: 'web', number: 7, url: 'https://github.com/acme/web/pull/7', title: 'Add the thing', author: 'dana', headSha: 'bbbbbbb2', diffId: 'bbbbbbb2', repoKey: 'web' },
        round: { id: 'RRE_7b', requestedAt: '2026-10-15T11:30:00Z', requestedBy: 'dana' },
      },
      NOW,
    );
    expect(readReview(KEY)!.rounds[0]).toMatchObject({ state: 'withdrawn', reason: 'superseded by a new request' });
    draftReviews('chris', () => {}, NOW);
    expect(fs.existsSync(path.join(laneDirs('chore').active, id, 'cancel'))).toBe(true);
    appendStatus(id, 'chore', 'failed', 'cancelled by request');
    draftReviews('chris', () => {}, NOW);
    gone();
  });

  it('is a no-op when the path is absent', () => {
    const id = drafting();
    git('worktree', 'remove', '--force', checkout());
    appendStatus(id, 'chore', 'failed', 'wall clock');
    const logs: string[] = [];
    draftReviews('chris', (m) => logs.push(m), NOW);
    expect(round()).toMatchObject({ state: 'drafting', attempts: 2 });
    expect(logs.some((m) => m.includes('removed the review checkout'))).toBe(false);
    expect(listed()).toBe(false);
  });
});

it('an explicit Draft action can start an old request held by the default activation cutoff', async () => {
  config('mode = "auto-review"');
  const file = path.join(home, 'config.toml');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('requestedAfter = "1970-01-01T00:00:00Z"\n', ''));
  request();
  draftReviews('chris', () => {}, NOW);
  expect(round()).toMatchObject({ state: 'requested', reason: expect.stringContaining('requested before') });
  expect(await draftReviewOnDemand(KEY, NOW)).toBeUndefined();
  expect(round()).toMatchObject({ state: 'drafting', onDemand: true });
});


it('keeps a June request (#689) visible without drafting in notify mode, regardless of age or cap', () => {
  config('mode = "notify"', 'maxPerDay = 0');
  request({ number: 689 });
  const key = 'review:acme/web#689';
  const item = readReview(key)!;
  item.pr.state = 'OPEN';
  latestRound(item)!.requestedAt = '2026-06-17T19:53:33Z';
  writeReview(item);
  draftReviews('chris', () => {}, NOW);
  expect(latestRound(readReview(key)!)).toMatchObject({ state: 'requested' });
  expect(latestRound(readReview(key)!)!.reason).toBeUndefined();
  expect(pendingIds('chore')).toEqual([]);
});


describe('automatic draft repair', () => {
  it.each(['on-demand', 'auto-draft', 'auto-review'])('repairs stale and staging-failed drafts in %s without publishing permission', async mode => {
    config(`mode = "${mode}"`, 'autoPostApprove = "auto-post"', 'autoPostRequestChanges = "auto-post"');
    request();
    const item = readReview(KEY)!;
    Object.assign(item.rounds[0]!, { state: 'stale', dispatch: 'old', staged: { reviewId: '77', at: new Date(NOW).toISOString() } });
    writeReview(item);
    await refreshReviewDrafts({ now: NOW });
    draftReviews('chris', () => {}, NOW);
    expect(round()).toMatchObject({ state: 'drafting', manualPublishOnly: true, publish: false, draftOnly: true, autoPostApprove: 'ask', autoPostRequestChanges: 'ask' });
    expect(round().dispatch).not.toBe('old');
    expect(pendingIds('chore')).toHaveLength(1);
    const failed = readReview(KEY)!;
    Object.assign(failed.rounds[0]!, { state: 'drafted', reason: 'stage failed: invalid line' });
    writeReview(failed);
    await refreshReviewDrafts({ now: NOW + 1 });
    expect(round().state).toBe('requested');
    await refreshReviewDrafts({ now: NOW + 60_001 });
    draftReviews('chris', () => {}, NOW + 60_001);
    expect(round()).toMatchObject({ state: 'drafting', manualPublishOnly: true, draftOnly: true });
    expect(round().reason).toBeUndefined();
    expect(pendingIds('chore')).toHaveLength(1);
  });

  it('automatically replaces a ready on-demand draft after a push', () => {
    config('mode = "on-demand"'); request();
    const item = readReview(KEY)!;
    item.rounds[0]!.state = 'drafted'; writeReview(item);
    request({ head: 'bbbbbbb2' });
    expect(round()).toMatchObject({ state: 'requested', manualPublishOnly: true, headSha: 'bbbbbbb2' });
    draftReviews('chris', () => {}, NOW + 30_001);
    expect(round()).toMatchObject({ state: 'drafting', draftOnly: true, publish: false });
  });

  it('repairs a cached ready draft whose inline anchors no longer cover the PR head', async () => {
    config('mode = "on-demand"'); request();
    const item = readReview(KEY)!;
    item.pr.headSha = 'bbbbbbb2';
    item.rounds[0]!.state = 'drafted'; writeReview(item);
    const dir = reviewRoundDir(KEY, item.rounds[0]!.id)!;
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'review.md'), 'Check the changed line.');
    fs.writeFileSync(path.join(dir, 'comments.json'), JSON.stringify([{ path: 'a.ts', line: 1, body: 'Check this.' }]));
    await refreshReviewDrafts({ now: NOW });
    draftReviews('chris', () => {}, NOW);
    expect(round()).toMatchObject({ state: 'drafting', manualPublishOnly: true, headSha: 'bbbbbbb2' });
  });

  it('leaves muted drafts, closed PRs, and unrelated failures alone', async () => {
    config(); request();
    for (const over of [{ mutedAt: new Date(NOW).toISOString() }, { pr: { ...readReview(KEY)!.pr, state: 'CLOSED' as const } }, {}]) {
      const item = readReview(KEY)!;
      delete item.mutedAt; item.pr.state = 'OPEN';
      Object.assign(item, over);
      Object.assign(item.rounds[0]!, { state: Object.keys(over).length ? 'stale' : 'failed', reason: 'the review job was cancelled' });
      writeReview(item);
      await refreshReviewDrafts({ now: NOW });
      expect(round().manualPublishOnly).toBeUndefined();
      expect(pendingIds('chore')).toEqual([]);
    }
  });
});
