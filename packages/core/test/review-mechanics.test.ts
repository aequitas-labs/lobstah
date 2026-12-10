import { afterEach, beforeEach, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { appendStatus, enqueue, ensureLayout, latestRound, listReviews, mergeEvidence, observeReviewRequest, readReview,
  recordReviewDependencyFailure, reviewBrief, reviewDir, reviewHookDiagnostics, reviewMechanicsDiagnostics, reviewStorageProblems, writeReview } from '../src/index.js';
import { removeTempDir } from '../../../test/temp-dir.js';

let home: string;
const key = 'review:acme/web#7';
const now = Date.parse('2026-12-10T12:00:00Z');
const request = (id = 'request', by = 'dana') => observeReviewRequest({
  pr: { owner: 'acme', repo: 'web', number: 7, url: 'https://github.com/acme/web/pull/7', title: 'Retry', author: 'dana', headSha: 'head', repoKey: 'web' },
  round: { id, requestedAt: new Date(now).toISOString(), requestedBy: by },
}, now).item;

beforeEach(() => { home = fs.mkdtempSync(path.join(os.tmpdir(), 'lobstah-review-mechanics-')); process.env.LOBSTAH_HOME = home; ensureLayout(); });
afterEach(() => { delete process.env.LOBSTAH_HOME; removeTempDir(home); });

it('audit 25 names an external wait, owner, link, expiry and a recovery that never grants approval', () => {
  const item = request();
  enqueue({ id: 'draft', repo: 'web', brief: 'Draft' }, 'chore');
  appendStatus('draft', 'chore', 'paused', 'Waiting for Dana to review the document', undefined, { waitingOn: 'review', link: 'https://example.com/document', until: '2026-12-10T13:00:00Z' });
  Object.assign(latestRound(item)!, { state: 'drafting', dispatch: 'draft' });
  writeReview(item);
  expect(reviewMechanicsDiagnostics(item)).toContainEqual(expect.objectContaining({ cause: 'external-review-wait', owner: 'review', link: 'https://example.com/document', until: '2026-12-10T13:00:00.000Z', recovery: expect.stringContaining('Expiry never grants approval') }));
  expect(latestRound(readReview(key)!)!.state).toBe('drafting');
  expect(reviewBrief(item, latestRound(item)!, { identity: 'reviewer', id: 'draft', outDir: '/out', checkout: '/checkout' })).toContain('Do not start document approval');
});

it('audit 25 diagnoses an ume park even while the worker is still working', () => {
  const item = request();
  const worktree = path.join(home, 'checkout');
  fs.mkdirSync(path.join(worktree, '.ume'), { recursive: true });
  fs.writeFileSync(path.join(worktree, '.ume', 'next.json'), JSON.stringify({ park: { session: 'review-mechanics-session', artifacts: ['plan'] } }));
  enqueue({ id: 'draft', repo: 'web', brief: 'Draft' }, 'chore');
  mergeEvidence('draft', 'chore', { worktree, sessionId: 'review-mechanics-session' });
  Object.assign(latestRound(item)!, { state: 'drafting', dispatch: 'draft' });
  expect(reviewMechanicsDiagnostics(item)).toContainEqual(expect.objectContaining({ cause: 'external-review-wait', until: 'No expiry reported' }));
});

it('audit 25 preflights headless review hooks including all-brief hooks', () => {
  fs.writeFileSync(path.join(home, 'config.toml'), '[reviews]\nenabled = true\nmode = "auto-review"\n[hooks.brief]\nall = "Wait for document approval"\n[repos.web]\npath = "/w"\n');
  expect(reviewHookDiagnostics()).toContainEqual(expect.objectContaining({ cause: 'unattended-review-hooks', detail: expect.stringContaining('web') }));
});

it('audit 26 preserves the first dependency failure and exposes the next retry', () => {
  const item = request();
  recordReviewDependencyFailure(item, 'comparison', 'GitHub diff returned 403', now);
  recordReviewDependencyFailure(item, 'comparison', 'GitHub diff returned 403', now + 60_000);
  expect(latestRound(readReview(key)!)!.dependencyFailures?.comparison).toMatchObject({ attempts: 2, firstAt: new Date(now).toISOString(), retryAt: new Date(now + 180_000).toISOString() });
  expect(reviewMechanicsDiagnostics(item)).toContainEqual(expect.objectContaining({ cause: 'review-comparison-unavailable', recovery: expect.stringContaining('Restore GitHub access') }));
});

it('audit 27 explains a suppressed same-head bot request without opening another round', () => {
  const item = request();
  Object.assign(latestRound(item)!, { state: 'failed', reason: 'Runner failed' });
  writeReview(item);
  request('renewed', 'github-actions[bot]');
  const updated = readReview(key)!;
  expect(updated.rounds).toHaveLength(1);
  expect(latestRound(updated)!.reason).toBe('Runner failed');
  expect(reviewMechanicsDiagnostics(updated)).toContainEqual(expect.objectContaining({ cause: 'renewed-request-same-head', recovery: `Run lobstah reviews redraft ${key} to retry this round.` }));
});

it.each(['{', '{"key":"review:acme/web#7","rounds":[]}'])('audit 28 quarantines invalid metadata and refuses to overwrite it: %s', contents => {
  const item = request();
  const file = path.join(reviewDir(key)!, 'review.json');
  fs.writeFileSync(file, contents);
  expect(readReview(key)).toBeUndefined();
  expect(listReviews()).toEqual([]);
  const problems = reviewStorageProblems();
  expect(problems).toHaveLength(1);
  expect(problems[0]!.quarantine).toBeTruthy();
  expect(fs.readFileSync(problems[0]!.quarantine!, 'utf8')).toBe(contents);
  expect(() => writeReview(item)).toThrow('Cannot overwrite invalid review metadata');
  expect(() => request('renewed')).toThrow('Cannot overwrite invalid review metadata');
  expect(fs.readFileSync(file, 'utf8')).toBe(contents);
});

it('audit 28 refuses to recreate missing metadata while prior review artifacts remain', () => {
  const item = request();
  const file = path.join(reviewDir(key)!, 'review.json');
  fs.writeFileSync(path.join(reviewDir(key)!, 'posted.json'), '{"reviewId":"99"}');
  fs.rmSync(file);
  expect(reviewStorageProblems()).toMatchObject([{ file, recovery: expect.stringContaining('reconcile posted review markers') }]);
  expect(() => writeReview(item)).toThrow('Cannot overwrite invalid review metadata');
  expect(fs.existsSync(path.join(reviewDir(key)!, 'posted.json'))).toBe(true);
});
