import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { appendStatus, claimNext, enqueue, ensureLayout, executorPath, latestRound, laneDirs, loadConfig, observeReviewRequest, readReview, recordReviewIntakeSuccess, reviewFleetCauses, reviewFleetServiceCauses, reviewPickupFingerprint, writeHold } from '../src/index.js';
import { removeTempDir } from '../../../test/temp-dir.js';

let home: string;
const now = Date.parse('2026-12-10T18:00:00Z');
const since = new Date(now - 3_600_000).toISOString();
const key = 'review:acme/web#7';

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'lobstah-review-fleet-'));
  process.env.LOBSTAH_HOME = home;
  ensureLayout();
  fs.writeFileSync(path.join(home, 'config.toml'), '[reviews]\nenabled = true\nmode = "auto-review"\n[repos.r]\npath = "/missing"\ntrunk = "main"\n');
  fs.writeFileSync(executorPath(), JSON.stringify({ heartbeat: new Date(now).toISOString() }));
  fs.writeFileSync(path.join(home, 'pick.json'), JSON.stringify({ pid: process.pid, heartbeat: new Date(now).toISOString(), pollSecs: 30,
    reviews: { enabled: true, identity: 'reviewer', configFingerprint: reviewPickupFingerprint(), startedAt: since, lastIntakeAt: new Date(now).toISOString() } }));
  observeReviewRequest({ pr: { owner: 'acme', repo: 'web', repoKey: 'r', number: 7, url: 'https://github.com/acme/web/pull/7', title: 'A review', author: 'author', headSha: 'a' },
    round: { id: 'round', requestedAt: since, requestedBy: 'author' } }, now);
});
afterEach(() => { removeTempDir(home); delete process.env.LOBSTAH_HOME; });

function queuedReview() {
  const item = readReview(key)!;
  Object.assign(latestRound(item)!, { state: 'drafting', dispatch: 'job', dispatchedAt: since });
  enqueue({ id: 'job', repo: 'r', brief: 'review', queuedAt: since }, 'chore');
  return item;
}

describe('review fleet diagnostics', () => {
  it('audit 19 names a stale unverified wharf owner without taking ownership', () => {
    const item = readReview(key)!;
    latestRound(item)!.wharf = { doc: 'rv-owner', mine: false };
    expect(reviewFleetCauses(item, loadConfig(), now)).toMatchObject([{ code: 'wharf-owner-stale', detail: expect.stringContaining('liveness is unverified') }]);
    expect(latestRound(item)!.wharf.mine).toBe(false);
  });

  it('audit 20 diagnoses aged reviews even while another chore fills the lane', () => {
    enqueue({ id: 'holder', repo: 'r', brief: 'unrelated chore' }, 'chore');
    claimNext('chore');
    const causes = reviewFleetCauses(queuedReview(), loadConfig(), now);
    expect(causes.map(cause => cause.code)).toEqual(['chore-capacity-full', 'review-queue-aged']);
  });

  it('audit 20 names disabled chore capacity', () => {
    const cfg = loadConfig();
    cfg.limits.choreConcurrent = 0;
    expect(reviewFleetCauses(queuedReview(), cfg, now).map(cause => cause.code)).toContain('chore-capacity-disabled');
  });

  it('audit 21 names an overdue trap fallback independently of pick', () => {
    const item = queuedReview();
    enqueue({ id: 'job', repo: 'r', brief: 'review', trapAny: true, systemRepair: { trapWaitUntil: since } }, 'chore');
    expect(reviewFleetCauses(item, loadConfig(), now).map(cause => cause.code)).toContain('trap-fallback-overdue');
  });

  it('audit 22 links the disk hold and recovery action to the queued review', () => {
    writeHold({ since, checkedAt: since, freeBytes: 1, needBytes: 10_000_000_000, dir: home });
    expect(reviewFleetCauses(queuedReview(), loadConfig(), now)).toContainEqual({ code: 'disk-held', detail: expect.stringContaining('lobstah cull'), since });
  });

  it('audit 22 names expired preparation and setup failures', () => {
    const item = queuedReview();
    claimNext('chore');
    const dir = path.join(laneDirs('chore').active, 'job');
    fs.writeFileSync(path.join(dir, 'runner.json'), JSON.stringify({ pid: process.pid, startedAt: since, attempts: 1, preparationDeadline: since }));
    expect(reviewFleetCauses(item, loadConfig(), now).map(cause => cause.code)).toContain('review-preparation-expired');
    appendStatus('job', 'chore', 'failed', 'setup command failed');
    expect(reviewFleetCauses(item, loadConfig(), now).map(cause => cause.code)).toContain('review-preparation-failed');
  });

  it('audit 23 diagnoses stopped services and current config versus loaded config', () => {
    expect(reviewFleetServiceCauses(loadConfig(), now)).toEqual([]);
    fs.appendFileSync(path.join(home, 'config.toml'), '\n[reviews.permissions]\n');
    expect(reviewFleetServiceCauses(loadConfig(), now).map(cause => cause.code)).toContain('pick-config-drift');
    fs.rmSync(path.join(home, 'pick.json'));
    fs.rmSync(executorPath());
    expect(reviewFleetServiceCauses(loadConfig(), now).map(cause => cause.code)).toEqual(['pick-unavailable', 'daemon-unavailable']);
  });

  it('audit 23 records only successful intake by the current poller process', () => {
    const file = path.join(home, 'pick.json');
    const beat = JSON.parse(fs.readFileSync(file, 'utf8'));
    beat.reviews.lastIntakeAt = since;
    fs.writeFileSync(file, JSON.stringify(beat));
    expect(reviewFleetServiceCauses(loadConfig(), now).map(cause => cause.code)).toContain('review-intake-stale');
    recordReviewIntakeSuccess(now);
    expect(reviewFleetServiceCauses(loadConfig(), now)).toEqual([]);
    beat.pid = 123456789;
    fs.writeFileSync(file, JSON.stringify(beat));
    recordReviewIntakeSuccess(now);
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).reviews.lastIntakeAt).toBe(since);
  });

  it('audit 23 reports startup-disabled review intake with a fresh heartbeat', () => {
    const file = path.join(home, 'pick.json');
    const beat = JSON.parse(fs.readFileSync(file, 'utf8'));
    beat.reviews.enabled = false;
    fs.writeFileSync(file, JSON.stringify(beat));
    expect(reviewFleetServiceCauses(loadConfig(), now).map(cause => cause.code)).toContain('pick-review-disabled');
  });

  it('audit 24 names parked and unknown runner states without changing them', () => {
    const item = queuedReview();
    claimNext('chore');
    appendStatus('job', 'chore', 'paused', 'waiting for deployment');
    expect(reviewFleetCauses(item, loadConfig(), now).map(cause => cause.code)).toContain('review-parked');
    appendStatus('job', 'chore', 'working', 'checking');
    fs.writeFileSync(path.join(laneDirs('chore').active, 'job', 'runner.json'), JSON.stringify({ pid: process.pid, startedAt: 'unknown', attempts: 1 }));
    expect(reviewFleetCauses(item, loadConfig(), now).map(cause => cause.code)).toContain('review-liveness-unknown');
  });

  it('audit 24 names exhausted recovery for the affected review', () => {
    const item = queuedReview();
    claimNext('chore');
    Object.assign(latestRound(item)!, { state: 'failed', attempts: 50, reason: 'runner died repeatedly; work preserved' });
    expect(reviewFleetCauses(item, loadConfig(), now).map(cause => cause.code)).toContain('review-recovery-exhausted');
  });
});
