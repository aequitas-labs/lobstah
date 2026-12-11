import { afterEach, beforeEach, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  appendStatus, claimNext, complete, ensureLayout, latestRound, loadConfig, observeReviewRequest, pendingIds, readReview, reviewAutomationCutoff,
  reviewRoundDir, writeReview,
} from '@lobstah/core';
import { reviewsLoop } from '../src/loops/reviews.js';
import type { GhGraphql } from '../src/loops/reviews.js';
import type { FetchLike } from '../src/reviews-post.js';
import { removeTempDir } from '../../../test/temp-dir.js';

const KEY = 'review:acme/web#7';
const NOW = Date.parse('2026-12-04T22:17:45Z');
const FIFTEEN_MINUTES = 15 * 60_000;
const searchWithoutNodes: GhGraphql = () => ({ status: 0, stdout: JSON.stringify({ data: { search: { issueCount: 1, nodes: [] } } }) });
const refuseStaging: FetchLike = async (_url, init) => init.method === 'GET'
  ? new Response('[]')
  : new Response('{"message":"Unprocessable Entity","errors":["Path could not be resolved"]}', { status: 422 });
const tick = (now: number) => reviewsLoop('chris', () => 'fixture', () => {}, { run: searchWithoutNodes, fetch: refuseStaging, now });
const round = () => latestRound(readReview(KEY)!)!;

let home: string;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'lobstah-review-stage-refused-'));
  process.env.LOBSTAH_HOME = home;
  ensureLayout();
  fs.writeFileSync(path.join(home, 'config.toml'), '[reviews]\nenabled = true\nidentity = "chris"\nmode = "auto-draft"\n[repos.web]\npath = "/w"\n');
  reviewAutomationCutoff(loadConfig().reviews, undefined, NOW - 60 * 60_000);
  observeReviewRequest({ pr: { owner: 'acme', repo: 'web', number: 7, url: 'https://github.com/acme/web/pull/7', title: 'Add a build cache', author: 'bot',
    headSha: 'head-1', draft: true, repoKey: 'web' }, round: { id: 'round-7', requestedAt: new Date(NOW - 15_000).toISOString() } }, NOW);
});
afterEach(() => { removeTempDir(home); delete process.env.LOBSTAH_HOME; });

function finishDraftWithInlineFinding(): void {
  const id = claimNext('chore')!;
  const directory = reviewRoundDir(KEY, round().id)!;
  fs.writeFileSync(path.join(directory, 'review.md'), 'Remove the committed build cache.');
  fs.writeFileSync(path.join(directory, 'comments.json'), JSON.stringify([{ path: '.build/debug.yaml', line: 16, body: 'Remove the build cache.' }]));
  fs.writeFileSync(path.join(directory, 'verdict.json'), JSON.stringify({ verdict: 'request_changes', blocking: [{ path: '.build/debug.yaml', line: 16, body: 'Remove the build cache.' }] }));
  appendStatus(id, 'chore', 'done', 'draft ready');
  complete(id, 'chore');
}

it('drafts a review once per head when GitHub refuses to stage it, however many times the loop runs', async () => {
  await tick(NOW);
  expect(pendingIds('chore')).toHaveLength(1);
  finishDraftWithInlineFinding();
  for (let at = NOW + 60_000; at <= NOW + 3 * 60 * 60_000; at += FIFTEEN_MINUTES) await tick(at);
  expect(round()).toMatchObject({ state: 'drafted', headSha: 'head-1', reason: expect.stringMatching(/^stage failed: .*422/) });
  expect(round().draftStarts).toHaveLength(1);
  expect(pendingIds('chore')).toEqual([]);

  const pushed = readReview(KEY)!;
  pushed.pr.headSha = 'head-2';
  writeReview(pushed);
  await tick(NOW + 4 * 60 * 60_000);
  await tick(NOW + 4 * 60 * 60_000 + 60_000);
  expect(round().draftStarts).toHaveLength(2);
  expect(pendingIds('chore')).toHaveLength(1);
});

it('audit 28 records a corrupt drafted artifact without redrafting or deleting publication receipts', async () => {
  await tick(NOW);
  finishDraftWithInlineFinding();
  const review = readReview(KEY)!;
  Object.assign(latestRound(review)!, { state: 'drafted', draftedAt: new Date(NOW).toISOString() });
  writeReview(review);
  const directory = reviewRoundDir(KEY, round().id)!;
  fs.writeFileSync(path.join(directory, 'verdict.json'), '{');
  fs.writeFileSync(path.join(directory, 'posted.json'), '{"startedAt":"2026-12-10T12:00:00Z"}');
  await tick(NOW + 1000);
  expect(round()).toMatchObject({ state: 'drafted', artifactFailure: expect.stringContaining('verdict.json') });
  expect(fs.existsSync(path.join(directory, 'posted.json'))).toBe(true);
  expect(pendingIds('chore')).toEqual([]);
  fs.writeFileSync(path.join(directory, 'verdict.json'), JSON.stringify({ verdict: 'request_changes', blocking: [{ path: '.build/debug.yaml', line: 16, body: 'Remove the build cache.' }] }));
  await tick(NOW + 2000);
  expect(round().artifactFailure).toBeUndefined();
});

it('audit 26 lets the draft worker fetch context after an optional thread prefetch fails without leaving a followup hold', async () => {
  const review = readReview(KEY)!;
  latestRound(review)!.previousReviews = [{ headSha: 'old-head', body: 'Prior review', comments: [], blocking: [] }];
  writeReview(review);
  await tick(NOW);
  expect(round().state).toBe('drafting');
  expect(pendingIds('chore')).toHaveLength(1);
  expect(round().dependencyFailures?.threads).toBeUndefined();
});
