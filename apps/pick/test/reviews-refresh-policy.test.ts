import { afterEach, beforeEach, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  appendStatus, claimNext, complete, ensureLayout, latestRound, observeReviewRequest,
  readReview, reviewRoundDir, writeReview, type ReviewRound,
} from '@lobstah/core';
import { draftReviews, refreshReviewDrafts } from '../src/loops/reviews.js';
import { postReview, stageReview, type FetchLike } from '../src/reviews-post.js';
import { removeTempDir } from '../../../test/temp-dir.js';

const KEY = 'review:acme/web#7';
const NOW = Date.parse('2026-12-10T12:00:00Z');
const automatic = { onDemand: false, draftOnly: false, publish: true,
  autoPostApprove: 'auto-post', autoPostRequestChanges: 'auto-post', autoPostComment: 'ask' } as const;
let home: string;
const round = () => latestRound(readReview(KEY)!)!;
function change(change: Partial<ReviewRound>): void {
  const item = readReview(KEY)!;
  Object.assign(latestRound(item)!, change);
  writeReview(item);
}
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'lobstah-refresh-policy-'));
  process.env.LOBSTAH_HOME = home;
  ensureLayout();
  fs.writeFileSync(path.join(home, 'config.toml'), '[reviews]\nenabled = true\nidentity = "reviewer"\nmode = "auto-review"\nautoPostApprove = "auto-post"\nautoPostRequestChanges = "auto-post"\nrequestedAfter = "1970-01-01T00:00:00Z"\n[repos.web]\npath = "/w"\n');
  observeReviewRequest({ pr: { owner: 'acme', repo: 'web', number: 7, url: 'https://github.com/acme/web/pull/7', title: 'Review', author: 'author', headSha: 'old', diffId: 'old-diff', state: 'OPEN', repoKey: 'web' },
    round: { id: 'round', requestedAt: new Date(NOW).toISOString() } }, NOW);
  draftReviews('reviewer', () => {}, NOW);
});
afterEach(() => { delete process.env.LOBSTAH_HOME; removeTempDir(home); });

function finish(body: string): void {
  const id = claimNext('chore')!;
  expect(id).toBe(round().dispatch);
  const dir = reviewRoundDir(KEY, round().id)!;
  fs.writeFileSync(path.join(dir, 'review.md'), body);
  fs.writeFileSync(path.join(dir, 'comments.json'), JSON.stringify([{ path: 'code.ts', line: 2, body: 'Fix the race.' }]));
  fs.writeFileSync(path.join(dir, 'verdict.json'), JSON.stringify({ verdict: 'request_changes', blocking: [{ path: 'code.ts', line: 2, body: 'Fix the race.' }] }));
  appendStatus(id, 'chore', 'done', 'Draft ready');
  complete(id, 'chore');
  draftReviews('reviewer', () => {}, NOW + 60_000);
}

function github() {
  let nextId = 77;
  let head = 'old';
  let pending: { id: number; state: string; body: string; commit_id: string } | undefined;
  let comments: Array<{ id: number; path: string; body: string }> = [];
  const events: string[] = [];
  const fetch: FetchLike = async (url, init) => {
    const data = init.body ? JSON.parse(init.body) : undefined;
    if (url.endsWith('/graphql')) return Response.json({ data: { viewer: { login: 'reviewer' } } });
    if (init.method === 'GET' && /\/pulls\/7$/.test(url)) return Response.json({ head: { sha: head }, state: 'open' });
    if (init.method === 'GET' && /\/reviews\?/.test(url)) return Response.json(pending ? [pending] : []);
    if (init.method === 'GET' && /\/reviews\/\d+\/comments\?/.test(url)) return Response.json(comments);
    if (init.method === 'GET' && /\/reviews\/\d+$/.test(url)) return Response.json(pending);
    if (init.method === 'DELETE' && /\/reviews\/\d+$/.test(url)) { pending = undefined; comments = []; return new Response(null, { status: 204 }); }
    if (init.method === 'POST' && /\/reviews$/.test(url)) {
      pending = { id: nextId++, state: 'PENDING', body: data.body, commit_id: data.commit_id };
      comments = data.comments.map((comment: { path: string; body: string }, index: number) => ({ ...comment, id: index + 1 }));
      if (data.event) events.push(data.event);
      return Response.json({ id: pending.id });
    }
    if (init.method === 'POST' && /\/events$/.test(url)) { events.push(data.event); return Response.json({ id: pending!.id }); }
    throw new Error(`${init.method} ${url}`);
  };
  return { fetch, events, moveHead: () => { head = 'new'; }, edit: (kind: string) => {
    if (kind === 'summary') pending!.body += '\nHuman summary.';
    if (kind === 'inline') comments[0]!.body += '\nHuman correction.';
    if (kind === 'delete-comment') comments = [];
  } };
}

it.each(['repair', 'head-change'] as const)('audit 1: %s preserves automatic publication for an unedited machine draft', async kind => {
  await refreshed(kind, 'none');
});
it.each(['repair', 'head-change'] as const)('audit 1: %s keeps a manually started round on the manual path', async kind => {
  await refreshed(kind, 'manual');
});
it.each(['summary', 'inline', 'delete-comment', 'local'] as const)('audit 1: a refreshed draft with a human %s edit requires manual publication', async edit => {
  await refreshed('head-change', edit);
});

async function refreshed(kind: 'repair' | 'head-change', edit: string): Promise<void> {
  finish('Original machine draft.');
  expect(round()).toMatchObject(automatic);
  expect(round().draftFingerprint).toBeTypeOf('string');
  if (edit === 'manual') change({ onDemand: true });
  const gh = github();
  const opts = { token: () => 'token', fetch: gh.fetch, now: NOW + 61_000 };
  expect(await stageReview(KEY, opts)).toMatchObject({ staged: true });
  gh.edit(edit);
  if (edit === 'local') fs.appendFileSync(path.join(reviewRoundDir(KEY, round().id)!, 'review.md'), '\nHuman local edit.');
  const item = readReview(KEY)!;
  if (kind === 'head-change') observeReviewRequest({ pr: { ...item.pr, headSha: 'new', diffId: 'new-diff' }, round: { id: 'round', requestedAt: new Date(NOW).toISOString() } }, NOW + 62_000);
  else {
    item.pr.headSha = 'new'; item.pr.diffId = 'new-diff'; latestRound(item)!.state = 'stale'; writeReview(item);
    await refreshReviewDrafts({ now: NOW + 62_000 });
  }
  gh.moveHead();
  draftReviews('reviewer', () => {}, NOW + 100_000);
  if (edit === 'none') expect(round()).toMatchObject(automatic);
  finish('Replacement machine draft.');
  expect(await stageReview(KEY, opts)).toMatchObject({ staged: true });
  expect(round().refresh).toBeUndefined();
  if (edit === 'none') {
    expect(round()).toMatchObject(automatic);
    expect(round().manualPublishOnly).not.toBe(true);
    expect(await postReview(KEY, { ...opts, by: 'auto' })).toMatchObject({ posted: true });
    expect(gh.events).toEqual(['REQUEST_CHANGES']);
  } else {
    expect(round()).toMatchObject({ manualPublishOnly: true, draftOnly: true, publish: false });
    expect(await postReview(KEY, { ...opts, by: 'auto' })).toMatchObject({ posted: false });
    expect(gh.events).toEqual([]);
  }
}

it('audit 1: cancelling an active machine draft for refresh preserves its captured gates', async () => {
  expect(claimNext('chore')).toBe(round().dispatch);
  const id = round().dispatch!;
  const item = readReview(KEY)!;
  item.pr.headSha = 'new'; latestRound(item)!.state = 'stale'; writeReview(item);
  await refreshReviewDrafts({ now: NOW + 1000 });
  expect(round()).toMatchObject(automatic);
  expect(round().manualPublishOnly).not.toBe(true);
  appendStatus(id, 'chore', 'failed', 'Cancelled for refresh'); complete(id, 'chore');
  await refreshReviewDrafts({ now: NOW + 2000 });
  draftReviews('reviewer', () => {}, NOW + 3000);
  expect(round()).toMatchObject({ state: 'drafting', ...automatic });
});

it.each(['summary', 'inline', 'local'])('audit 1: holds human %s edits made after machine staging and before automatic publication', async edit => {
  finish('Machine draft.');
  const gh = github();
  const opts = { token: () => 'token', fetch: gh.fetch, now: NOW + 61_000 };
  expect(await stageReview(KEY, opts)).toMatchObject({ staged: true });
  gh.edit(edit);
  if (edit === 'local') fs.appendFileSync(path.join(reviewRoundDir(KEY, round().id)!, 'review.md'), '\nHuman local edit.');
  expect(await postReview(KEY, { ...opts, by: 'auto' })).toMatchObject({ posted: false });
  expect(round()).toMatchObject({ manualPublishOnly: true, humanEditedDraft: true });
  expect(gh.events).toEqual([]);
});

it('audit 1: preserves captured ask gates when policy changes before a repair draft starts', async () => {
  finish('Machine draft.');
  change({ autoPostRequestChanges: 'ask' });
  const item = readReview(KEY)!;
  item.pr.headSha = 'new'; latestRound(item)!.state = 'stale'; writeReview(item);
  await refreshReviewDrafts({ now: NOW + 62_000 });
  draftReviews('reviewer', () => {}, NOW + 100_000);
  expect(round()).toMatchObject({ state: 'drafting', onDemand: false, publish: true, draftOnly: false, autoPostRequestChanges: 'ask', autoPostComment: 'ask' });
});
