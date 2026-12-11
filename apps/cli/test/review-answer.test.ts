import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { answerReviewDecision, ensureLayout, latestRound, observeReviewRequest, readReview, reviewRoundDir, writeReview } from '@lobstah/core';
import { reviewsLoop } from '../../pick/src/loops/reviews.js';
import { answerHeldReviewDecision, glassReviews, heldDecisionRows } from '../src/reviews.js';
import { removeTempDir } from '../../../test/temp-dir.js';
import { REVIEW_DECISIONS } from '../../../test/review-decisions.js';

const cli = fileURLToPath(new URL('../dist/main.js', import.meta.url));
const KEY = 'review:acme/web#7';
const OTHER_KEY = 'review:acme/web#8';

let home: string;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'lobstah-review-answer-'));
  process.env.LOBSTAH_HOME = home;
  ensureLayout();
  fs.writeFileSync(path.join(home, 'config.toml'), '[reviews]\nenabled = true\nidentity = "chris"\nmode = "auto-draft"\nautoPostRequestChanges = "auto-post"\n');
});
afterEach(() => {
  removeTempDir(home);
  delete process.env.LOBSTAH_HOME;
});

function lobstah(...args: string[]) {
  const env: NodeJS.ProcessEnv = { ...process.env, LOBSTAH_HOME: home };
  delete env.CLAUDE_CODE_SESSION_ID;
  return spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', env, timeout: 10_000 });
}

function heldDraft(number: number): string {
  const key = `review:acme/web#${number}`;
  const round = `RRE_${number}`;
  observeReviewRequest({
    pr: { owner: 'acme', repo: 'web', number, url: `https://github.com/acme/web/pull/${number}`, title: 'Cap contractor outreach', author: 'dana', headSha: 'aaaaaaa1', repoKey: 'web' },
    round: { id: round, requestedAt: '2026-12-10T09:00:00Z', requestedBy: 'dana' },
  });
  const dir = reviewRoundDir(key, round)!;
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'review.md'), 'One blocker inline.\n');
  fs.writeFileSync(path.join(dir, 'comments.json'), '[]');
  fs.writeFileSync(path.join(dir, 'verdict.json'), JSON.stringify({ verdict: 'request_changes', blocking: [{ path: 'src/a.ts', line: 3, body: 'Race' }], decisions: REVIEW_DECISIONS }));
  const item = readReview(key)!;
  Object.assign(item.rounds[0]!, { state: 'drafted', dispatch: 'd1', draftedAt: '2026-12-10T09:10:00Z', verdict: 'request_changes', autoPostRequestChanges: 'auto-post' });
  writeReview(item);
  return key;
}

interface Call { method: string; url: string; body?: { body?: string; event?: string } }

function github(calls: Call[]) {
  return async (url: string, init: { method: string; body?: string }): Promise<Response> => {
    calls.push({ method: init.method, url, ...(init.body ? { body: JSON.parse(init.body) } : {}) });
    if (/\/user$/.test(url)) return new Response('Resource not accessible by integration', { status: 403 });
    if (url.endsWith('/graphql')) return new Response(JSON.stringify({ data: { viewer: { login: 'chris' } } }));
    if (init.method === 'GET' && /\/pulls\/\d+$/.test(url)) return new Response(JSON.stringify({ head: { sha: 'aaaaaaa1' }, state: 'open' }));
    if (init.method === 'GET') return new Response('[]');
    return new Response(JSON.stringify({ id: 99 }));
  };
}

const searchRun = () => ({ status: 0, stdout: JSON.stringify({ data: { search: { issueCount: 1, nodes: [] } } }) });
const reviewPosts = (calls: Call[]) => calls.filter(call => call.method === 'POST' && /\/pulls\/7\/reviews$/.test(call.url));

describe('lobstah reviews decisions and answer', () => {
  it('lists each held decision with its options and the command that answers it', () => {
    heldDraft(7);
    const rows = heldDecisionRows();
    expect(rows.map(row => row.decision)).toEqual(['rollout-owner', 'existing-users']);
    expect(rows[0]).toMatchObject({
      key: KEY,
      question: 'Who should own the rollout?',
      options: [
        { id: 'product', label: 'Product team', recommended: true },
        { id: 'platform', label: 'Platform team', recommended: false },
      ],
      answer: `lobstah reviews answer '${KEY}' rollout-owner --option product`,
    });
    const listed = lobstah('reviews', 'decisions');
    expect(listed.status, listed.stderr).toBe(0);
    expect(listed.stdout).toContain('decisions[2]{key,decision,question,options,answer}:');
    expect(listed.stdout).toContain('product (recommended): Product team');
    expect(listed.stdout).toContain(`lobstah reviews answer '${KEY}' rollout-owner --option product`);
  });

  it('writes the record the glass writes, then the held review posts with the answers', async () => {
    heldDraft(7);
    heldDraft(8);
    const round = latestRound(readReview(OTHER_KEY)!)!;
    const glassDraft = { roundId: round.id, headSha: round.headSha, draftedAt: round.draftedAt! };
    expect(answerReviewDecision(OTHER_KEY, glassDraft, 'rollout-owner', { optionId: 'product' })).toBeUndefined();
    expect(answerReviewDecision(OTHER_KEY, glassDraft, 'existing-users', { text: 'Ask each user before migrating.' })).toBeUndefined();

    const byOption = lobstah('reviews', 'answer', KEY, 'rollout-owner', '--option', 'product');
    expect(byOption.status, byOption.stderr).toBe(0);
    expect(byOption.stdout).toContain('remaining: 1');
    const byText = lobstah('reviews', 'answer', KEY, 'existing-users', '--text', '  Ask each user before migrating.  ');
    expect(byText.status, byText.stderr).toBe(0);
    expect(byText.stdout).toContain('remaining: 0');
    expect(byText.stdout).toContain('next: the next lobstah pick cycle posts the review');

    expect(latestRound(readReview(KEY)!)!.decisionAnswers).toEqual(latestRound(readReview(OTHER_KEY)!)!.decisionAnswers);
    expect(glassReviews().find(review => review.key === KEY)).toMatchObject({
      decisionAnswers: { 'rollout-owner': { optionId: 'product' }, 'existing-users': { text: 'Ask each user before migrating.' } },
    });
    expect(heldDecisionRows()).toEqual([]);
    const later = lobstah('reviews', 'answer', KEY, 'rollout-owner', '--option', 'platform');
    expect(later.status, later.stderr).toBe(0);
    expect(later.stdout).toContain('Product team');
    expect(latestRound(readReview(KEY)!)!.decisionAnswers?.['rollout-owner']).toEqual({ optionId: 'product' });

    const calls: Call[] = [];
    await reviewsLoop('chris', () => 'token', () => {}, { run: searchRun, fetch: github(calls), glassRunning: async () => true });
    expect(reviewPosts(calls)).toHaveLength(1);
    expect(reviewPosts(calls)[0]!.body).toMatchObject({ event: 'REQUEST_CHANGES' });
    expect(reviewPosts(calls)[0]!.body!.body).toContain('Product team — Product chooses when the feature goes live.');
    expect(reviewPosts(calls)[0]!.body!.body).toContain('Ask each user before migrating.');
  });

  it('refuses answers that do not fit the held decision', () => {
    heldDraft(7);
    expect(() => answerHeldReviewDecision(KEY, 'rollout-owner', { optionId: 'nobody' })).toThrow('rollout-owner has no option nobody. Options: product, platform.');
    expect(() => answerHeldReviewDecision(KEY, 'launch-date', { text: 'Monday' })).toThrow('has no open decision launch-date');
    expect(() => answerHeldReviewDecision('review:acme/web#9', 'rollout-owner', { text: 'yes' })).toThrow('is not waiting on a decision');
    expect(latestRound(readReview(KEY)!)!.decisionAnswers).toBeUndefined();
    const both = lobstah('reviews', 'answer', KEY, 'rollout-owner', '--option', 'product', '--text', 'yes');
    expect(both.status).toBe(2);
    expect(both.stdout).toContain('one of --option or --text');
  });
});
