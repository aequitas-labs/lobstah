import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ensureLayout, listNotices, parsePrRef, prEvidence, preparePrWatchBatch, readPrs, readWatch,
  recordGitHubRateLimit, runWatchCheck, syncStackReadiness, unseenNotices, upsertPr,
} from '@lobstah/core';
import type { GhPrView, PrBatchRun } from '@lobstah/core';
import { addPrWatch, syncPrWatches } from '../src/pr-watch.js';
import { deriveGlassPrs } from '../src/glass-prs.js';
import { buildTendReport, renderTend } from '../src/tend.js';
import { removeTempDir } from '../../../test/temp-dir.js';

let home: string;
const started = Date.parse('2026-12-11T09:30:00Z');
const ref = (number: number) => parsePrRef(`pr:acme/web#${number}`)!;
const view = (number: number, state = 'OPEN'): GhPrView => ({
  state, isDraft: false, headRefOid: `sha-${number}`, headRefName: `b${number}`,
  baseRefName: number === 1 ? 'main' : `b${number - 1}`, mergeStateStatus: 'CLEAN', reviewDecision: '',
  statusCheckRollup: [{ name: 'ci', status: 'COMPLETED', conclusion: 'SUCCESS' }],
  ...(state === 'MERGED' ? { mergedAt: new Date().toISOString() } : {}),
});
const batch = (state: (number: number) => string, missing?: number): PrBatchRun => (query) => {
  const repository: Record<string, unknown> = {};
  for (const number of [1, 2, 3]) repository[`pr${number}`] = number === missing ? null : {
    ...view(number, state(number)), number, url: ref(number).url,
    reviews: { nodes: [] }, comments: { nodes: [] }, reviewThreads: { nodes: [] },
    commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { nodes: view(number).statusCheckRollup } } } }] },
  };
  for (const match of query.matchAll(/(link\d+):pullRequests/g)) repository[match[1]!] = { nodes: [] };
  return { status: 0, stdout: JSON.stringify({ data: { repository } }) };
};
const readyNotices = () => listNotices(100).filter((notice) => notice.kind === 'stack-ready');

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'lobstah-stack-recovery-'));
  process.env.LOBSTAH_HOME = home;
  ensureLayout();
  fs.writeFileSync(path.join(home, 'config.toml'), 'readySettleSecs = 0\n');
  vi.useFakeTimers();
  vi.setSystemTime(started);
  const entry = process.argv[1];
  process.argv[1] = fileURLToPath(new URL('../dist/main.js', import.meta.url));
  try {
    for (const number of [1, 2, 3]) {
      upsertPr(prEvidence(ref(number), view(number), new Date(started - 60_000).toISOString()));
      addPrWatch(ref(number));
    }
  } finally { process.argv[1] = entry; }
  syncStackReadiness();
});
afterEach(() => {
  vi.useRealTimers();
  delete process.env.LOBSTAH_HOME;
  removeTempDir(home);
});

it('refreshes the whole stack after a rate-limit gap despite staggered watch timers', () => {
  syncPrWatches(started, { run: batch(() => 'OPEN') });
  unseenNotices(true);
  recordGitHubRateLimit(started, started + 420_000);
  syncPrWatches(started + 45_000, { run: () => { throw new Error('must wait for reset'); } });
  expect(readyNotices()).toEqual([]);
  vi.setSystemTime(started + 421_000);
  for (const number of [1, 3]) runWatchCheck(readWatch(ref(number).key)!, new Date(), () => ({
    status: 0, stdout: JSON.stringify({ cursor: '0', events: [] }),
  }));
  syncPrWatches(Date.now(), { run: batch(() => 'MERGED') });
  expect(readPrs().every((pr) => pr.state === 'MERGED')).toBe(true);
  expect(readyNotices()).toEqual([]);
  const notices = listNotices(100).filter((notice) => ['pr-merged', 'stack-merged'].includes(notice.kind));
  expect(notices).toEqual([expect.objectContaining({ kind: 'stack-merged', text: 'stack merged: acme/web (#1 → #2 → #3, 3 PRs)' })]);
  const report = buildTendReport();
  expect(report.attention.filter((item) => item.kind === 'stack-ready')).toEqual([]);
  expect(report.stacks).toEqual([]);
  expect(renderTend(report)).not.toMatch(/^stack .*next #/m);
  expect(deriveGlassPrs([], [], readPrs()).stacks.every((stack) => !stack.open && !stack.readiness)).toBe(true);
  syncPrWatches(started + 480_000, { run: batch(() => 'MERGED') });
  expect(listNotices(100).filter((notice) => notice.kind === 'stack-merged')).toHaveLength(1);
});

it.each(['MERGED', 'CLOSED'])('lists only open members after a member becomes %s', (state) => {
  syncPrWatches(started, { run: batch((number) => number === 1 ? state : 'OPEN') });
  expect(readyNotices()).toEqual([expect.objectContaining({ text: expect.stringContaining('#2 → #3 (2 PRs, all green)') })]);
  const report = buildTendReport();
  expect(report.attention.find((item) => item.kind === 'stack-ready')?.stack?.members.map((member) => member.number)).toEqual([2, 3]);
  expect(deriveGlassPrs([], [], readPrs()).stacks.find((stack) => stack.open)?.readiness?.text).toContain('#2 → #3 (2 PRs, all green)');
});

it('hides cached readiness while the fresh merge snapshot is still being applied', () => {
  preparePrWatchBatch(45, started, { run: batch(() => 'MERGED') });
  expect(unseenNotices(false).filter((notice) => notice.kind === 'stack-ready')).toEqual([]);
  expect(buildTendReport().attention.filter((item) => item.kind === 'stack-ready')).toEqual([]);
  expect(deriveGlassPrs([], [], readPrs()).stacks.every((stack) => !stack.readiness)).toBe(true);
});

it('applies the complete snapshot when a subprocess checks one member first', () => {
  preparePrWatchBatch(45, started, { run: batch(() => 'MERGED') });
  const checked = runWatchCheck(readWatch(ref(2).key)!, new Date());
  expect(checked.watch.lastError).toBeUndefined();
  expect(checked.watch.done).toBe(true);
  expect(readPrs().every((pr) => pr.state === 'MERGED')).toBe(true);
  expect(listNotices(100).filter((notice) => ['pr-merged', 'stack-merged'].includes(notice.kind)))
    .toEqual([expect.objectContaining({ kind: 'stack-merged' })]);
  expect(readyNotices()).toEqual([]);
});

it('removes readiness when a member has no fresh snapshot', () => {
  syncPrWatches(started, { run: batch(() => 'OPEN', 2) });
  expect(readyNotices()).toEqual([]);
  expect(buildTendReport().attention.filter((item) => item.kind === 'stack-ready')).toEqual([]);
  expect(deriveGlassPrs([], [], readPrs()).stacks.every((stack) => !stack.readiness)).toBe(true);
});

it('does not deliver an old ready notice after its PR records become terminal', () => {
  for (const number of [1, 2, 3]) upsertPr(prEvidence(ref(number), view(number, 'MERGED'), new Date().toISOString()));
  expect(unseenNotices(false).filter((notice) => notice.kind === 'stack-ready')).toEqual([]);
  syncStackReadiness();
  expect(readyNotices()).toEqual([]);
});
