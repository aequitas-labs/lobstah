import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  ensureLayout,
  observeReviewRequest,
  parseReviews,
  readRoundDraft,
  recordUnfinishedReviewTest,
  reviewBrief,
  reviewDraftReserveReached,
  reviewRoundDir,
  reviewSettings,
  runReviewTest,
  latestRound,
} from '../src/index.js';
import type { ReviewRequestSeen } from '../src/index.js';
import { removeTempDir } from '../../../test/temp-dir.js';

let home: string;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'lobstah-review-tests-'));
  process.env.LOBSTAH_HOME = home;
  ensureLayout();
});
afterEach(() => {
  removeTempDir(home);
  delete process.env.LOBSTAH_HOME;
});

const T0 = Date.parse('2026-12-10T10:00:00Z');
const KEY = 'review:acme/web#7';

function seen(): ReviewRequestSeen {
  return {
    pr: { owner: 'acme', repo: 'web', number: 7, url: 'https://github.com/acme/web/pull/7', title: 'Add the thing', author: 'dana', headSha: 'aaaaaaa1', diffId: 'aaaaaaa1', state: 'OPEN', repoKey: 'web' },
    round: { id: 'RRE_1', requestedAt: new Date(T0).toISOString(), requestedBy: 'sam' },
  };
}

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe('review test commands', () => {
  it('kills a hung test command and its children at the timeout, and the draft lands with the timeout noted', async () => {
    observeReviewRequest(seen(), T0);
    const draftDir = reviewRoundDir(KEY, 'RRE_1')!;
    fs.mkdirSync(draftDir, { recursive: true });
    const pidFile = path.join(home, 'hung.pid');
    const command = `sleep 30 & echo $! > ${pidFile}; wait`;
    const startedAt = Date.now();

    const outcome = await runReviewTest({ command: [command], limits: { commandSecs: 0.3, draftReserveSecs: 0 }, windowRemainingMs: () => undefined, pollMs: 50 });

    expect(outcome).toMatchObject({ outcome: 'stopped', stop: 'timeout' });
    expect(Date.now() - startedAt).toBeLessThan(5000);
    const hungPid = Number(fs.readFileSync(pidFile, 'utf8'));
    await new Promise(resolve => setTimeout(resolve, 100));
    expect(processAlive(hungPid)).toBe(false);

    recordUnfinishedReviewTest(draftDir, { command, ranMs: outcome.outcome === 'stopped' ? outcome.ranMs : 0 });
    fs.writeFileSync(path.join(draftDir, 'review.md'), 'Looks right.');
    fs.writeFileSync(path.join(draftDir, 'verdict.json'), JSON.stringify({ verdict: 'approve', blocking: [] }));
    const draft = readRoundDraft(KEY, 'RRE_1');
    expect(draft).not.toHaveProperty('error');
    expect('body' in draft && draft.body).toBe(`Looks right.\n\n- Tests did not finish in 1 min: \`${command}\``);
  });

  it('stops a running command when the job reaches its drafting reserve', async () => {
    const startedAt = Date.now();
    const windowRemainingMs = (): number => (Date.now() - startedAt < 200 ? 10 * 60_000 : 60_000);

    const outcome = await runReviewTest({ command: ['sleep', '30'], limits: { commandSecs: 180, draftReserveSecs: 120 }, windowRemainingMs, pollMs: 50 });

    expect(outcome).toMatchObject({ outcome: 'stopped', stop: 'deadline' });
    expect(reviewDraftReserveReached(60_000, { draftReserveSecs: 120 })).toBe(true);
    expect(reviewDraftReserveReached(10 * 60_000, { draftReserveSecs: 120 })).toBe(false);
    expect(reviewDraftReserveReached(undefined, { draftReserveSecs: 120 })).toBe(false);
  });

  it('returns the exit code of a command that finishes in time', async () => {
    const outcome = await runReviewTest({ command: ['sh', '-c', 'exit 3'], limits: { commandSecs: 30, draftReserveSecs: 0 }, windowRemainingMs: () => undefined, pollMs: 50 });
    expect(outcome).toEqual({ outcome: 'finished', exitCode: 3 });
  });

  it('keeps full suites out of the review brief and names the bounded test command', () => {
    const item = observeReviewRequest(seen(), T0).item;
    const brief = reviewBrief(item, latestRound(item)!, { identity: 'chris', id: 'job', outDir: '/tmp/d', checkout: '/tmp/c', testCommandSecs: 240 });
    expect(brief).toContain('Do not run full test suites or builds.');
    expect(brief).toContain('`lobstah review-test job -- <command>`, never in the background. It stops a command after 4 min');
    expect(brief).not.toContain('lobstah heavy');
    expect(brief).not.toMatch(/pnpm test|npm test|full suite/);
  });

  it('reads the per-command limit and drafting reserve, with repo overrides', () => {
    expect(reviewSettings(parseReviews({}))).toMatchObject({ testCommandSecs: 180, draftReserveSecs: 180 });
    const cfg = parseReviews({ testCommandSecs: 120 }, { web: { reviews: { draftReserveSecs: 300 } } });
    expect(reviewSettings(cfg, 'web')).toMatchObject({ testCommandSecs: 120, draftReserveSecs: 300 });
    expect(() => parseReviews({ testCommandSecs: -1 })).toThrow('testCommandSecs');
  });
});
