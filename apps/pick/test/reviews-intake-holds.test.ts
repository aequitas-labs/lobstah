import { afterEach, beforeEach, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ensureLayout, latestRound, muteReview, observeReviewRequest, pendingIds, readReview, unmuteReview, writeReview } from '@lobstah/core';
import { draftReviews } from '../src/loops/reviews.js';
import { reviewHoldText, syncReviewHolds, type FetchLike } from '../src/reviews-post.js';
import { removeTempDir } from '../../../test/temp-dir.js';

let home: string;
const NOW = Date.parse('2026-10-15T12:00:00Z');
const KEY = 'review:acme/web#7';

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'lobstah-review-intake-holds-'));
  process.env.LOBSTAH_HOME = home;
  ensureLayout();
});
afterEach(() => {
  delete process.env.LOBSTAH_HOME;
  removeTempDir(home);
});

const config = (...lines: string[]) =>
  fs.writeFileSync(path.join(home, 'config.toml'), ['[reviews]', 'enabled = true', 'identity = "reviewer"', ...(lines.some(line => line.startsWith('mode')) ? [] : ['mode = "auto-review"']), ...lines, '[repos.web]', 'path = "/w"'].join('\n'));

function request(over: { number?: number; id?: string; requestedAt?: string; repoKey?: string | null; skip?: string } = {}): void {
  const number = over.number ?? 7;
  observeReviewRequest({
    pr: {
      owner: 'acme', repo: 'web', number, url: `https://github.com/acme/web/pull/${number}`, title: 'Add the thing', author: 'dana',
      headSha: 'aaaaaaa1', diffId: 'aaaaaaa1', state: 'OPEN',
      ...(over.repoKey === null ? {} : { repoKey: over.repoKey ?? 'web' }),
    },
    round: { id: over.id ?? `RRE_${number}`, requestedAt: over.requestedAt ?? '2026-10-15T11:00:00Z', requestedBy: 'dana' },
    ...(over.skip ? { skip: over.skip } : {}),
  }, NOW);
}

function github() {
  const comments: Array<{ id: number; body: string; user: { login: string } }> = [];
  const fetch: FetchLike = async (url, init) => {
    if (url.endsWith('/graphql')) return Response.json({ data: { viewer: { login: 'reviewer' } } });
    if (init.method === 'GET') return Response.json(comments);
    const body = init.body ? JSON.parse(init.body).body as string : undefined;
    if (init.method === 'POST') comments.push({ id: comments.length + 1, body: body!, user: { login: 'reviewer' } });
    if (init.method === 'PATCH') comments.find(comment => url.endsWith(`/${comment.id}`))!.body = body!;
    if (init.method === 'DELETE') comments.splice(comments.findIndex(comment => url.endsWith(`/${comment.id}`)), 1);
    return init.method === 'DELETE' ? new Response(null, { status: 204 }) : Response.json({ id: comments.at(-1)?.id });
  };
  return { comments, sync: () => syncReviewHolds('reviewer', { token: () => 'token', fetch, now: NOW }) };
}

it('audit 16: a request in a repo with no checkout says so on the PR', async () => {
  config('repos = "any"', 'requestedAfter = "1970-01-01T00:00:00Z"');
  request({ repoKey: null });
  draftReviews('reviewer', () => {}, NOW);
  expect(pendingIds('chore')).toEqual([]);
  const gh = github();
  await gh.sync();
  expect(gh.comments).toHaveLength(1);
  expect(gh.comments[0]!.body).toContain("The reviewer's machine has no copy of acme/web, so it can't review this PR.");
});

it('audit 16: notify and on-demand repos post no hold for a request a person starts', () => {
  for (const mode of ['notify', 'on-demand']) {
    config(`mode = "${mode}"`);
    request({ skip: 'skipped: label deps is in skipLabels' });
    expect(reviewHoldText(readReview(KEY)!)).toBeUndefined();
  }
});

it('audit 17: a request from before automatic reviews started is held with the command that starts it', async () => {
  config();
  request({ requestedAt: '2020-01-01T00:00:00Z' });
  draftReviews('reviewer', () => {}, NOW);
  expect(latestRound(readReview(KEY)!)).toMatchObject({ state: 'requested', reason: expect.stringContaining('lobstah reviews draft review:acme/web#7') });
  const gh = github();
  await gh.sync();
  expect(gh.comments[0]!.body).toContain('This review was requested before automatic reviews were turned on at 12:00 UTC on 2026-10-15, so it did not start.');
  expect(gh.comments[0]!.body).toContain('`lobstah reviews draft review:acme/web#7`');
});

it('audit 17: the daily cap names when the review starts, and a cap of zero says automatic reviews are off', async () => {
  config('requestedAfter = "1970-01-01T00:00:00Z"', 'maxPerDay = 1');
  request({ number: 8 });
  const started = readReview('review:acme/web#8')!;
  latestRound(started)!.draftStarts = [new Date(NOW).toISOString()];
  latestRound(started)!.state = 'posted';
  writeReview(started);
  request();
  draftReviews('reviewer', () => {}, NOW);
  expect(reviewHoldText(readReview(KEY)!)).toBe("The reviewer's daily limit of 1 automatic reviews is reached. This review starts after 00:00 UTC on 2026-10-16, or the reviewer can start it now with `lobstah reviews draft review:acme/web#7`.");

  config('requestedAfter = "1970-01-01T00:00:00Z"', 'maxPerDay = 0');
  draftReviews('reviewer', () => {}, NOW + 1000);
  expect(reviewHoldText(readReview(KEY)!)).toBe('Automatic reviews are turned off. The reviewer can start it with `lobstah reviews draft review:acme/web#7`.');
});

it('audit 18: a skip label holds the review on the PR until the label is removed', async () => {
  config('requestedAfter = "1970-01-01T00:00:00Z"', 'skipLabels = ["deps"]');
  request({ skip: 'skipped: label deps is in skipLabels' });
  const gh = github();
  await gh.sync();
  expect(gh.comments[0]!.body).toContain('This review was skipped because the PR has the label `deps`. Remove the label to start the review.');
  request();
  expect(latestRound(readReview(KEY)!)!.reason).toBeUndefined();
  draftReviews('reviewer', () => {}, NOW);
  expect(latestRound(readReview(KEY)!)!.state).toBe('drafting');
  await gh.sync();
  expect(gh.comments).toEqual([]);
});

it('audit 18: a skipped author is held on the PR, and a draft by hand starts it', async () => {
  config('requestedAfter = "1970-01-01T00:00:00Z"');
  request({ skip: 'skipped: author dana is in skipAuthors' });
  draftReviews('reviewer', () => {}, NOW);
  expect(reviewHoldText(readReview(KEY)!)).toBe('This review was skipped because reviews of PRs by dana are turned off. The reviewer can start it with `lobstah reviews draft review:acme/web#7`.');
  draftReviews('reviewer', () => {}, NOW, KEY);
  expect(latestRound(readReview(KEY)!)).toMatchObject({ state: 'drafting' });
  expect(latestRound(readReview(KEY)!)!.reason).toBeUndefined();
});

it('audit 18: a request while the PR is muted is held on the PR until it is unmuted', async () => {
  config('requestedAfter = "1970-01-01T00:00:00Z"');
  request();
  const item = readReview(KEY)!;
  latestRound(item)!.state = 'posted';
  writeReview(item);
  muteReview(KEY, NOW);
  request({ id: 'RRE_again', requestedAt: '2026-10-15T11:30:00Z' });
  expect(readReview(KEY)!.mutedRequest).toMatchObject({ id: 'RRE_again', requestedAt: '2026-10-15T11:30:00Z' });
  const gh = github();
  await gh.sync();
  expect(gh.comments[0]!.body).toContain('Reviews of this PR are muted, so the review requested at 11:30 UTC on 2026-10-15 did not start.');
  expect(gh.comments[0]!.body).toContain('`lobstah reviews unmute review:acme/web#7`');
  unmuteReview(KEY, NOW);
  expect(readReview(KEY)!.mutedRequest).toBeUndefined();
  await gh.sync();
  expect(gh.comments).toEqual([]);
});

it('audit 18: a mute after the review was answered posts nothing', () => {
  config('requestedAfter = "1970-01-01T00:00:00Z"');
  request();
  const item = readReview(KEY)!;
  latestRound(item)!.state = 'posted';
  writeReview(item);
  muteReview(KEY, NOW);
  request();
  expect(readReview(KEY)!.mutedRequest).toBeUndefined();
  expect(reviewHoldText(readReview(KEY)!)).toBeUndefined();
});

it('audit 18: muting a request that has not started yet holds it on the PR', () => {
  config('requestedAfter = "1970-01-01T00:00:00Z"');
  request();
  muteReview(KEY, NOW);
  request();
  expect(readReview(KEY)!.mutedRequest).toMatchObject({ id: 'RRE_7' });
  expect(reviewHoldText(readReview(KEY)!)).toContain('Reviews of this PR are muted');
});
