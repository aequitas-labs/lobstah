import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { ChildProcess } from 'node:child_process';
import { ensureLayout, listWatches, loadConfig, lobstahHome, readWatch, reviewPickupFingerprint } from '@lobstah/core';
import { loadPickupConfig } from './config.js';
import { PickupState } from './state.js';
import { GithubSource } from './sources/github.js';
import { LinearSource } from './sources/linear.js';
import { dispatchLoop } from './loops/dispatch.js';
import { reportLoop } from './loops/report.js';
import type { ReportNotification } from './loops/report.js';
import { reconcileLoop } from './loops/reconcile.js';
import { mergeLoop } from './loops/merge.js';
import { reviewsLoop } from './loops/reviews.js';
import type { GhGraphql } from './loops/reviews.js';
import { handleStreamLine, watchLoop } from './loops/watch.js';
import type { MergePolicy, MergeSource, Source } from './types.js';

export { readMergeView, readPickupMap } from './merge-view.js';
export type { MergeView, MergeViewPr } from './merge-view.js';
export { githubRepoFromOrigin, loadPickupConfig, pickupPlan } from './config.js';
export { resolveViewerLoginWithGh } from './viewer-login.js';
export type { GhViewerQuery } from './viewer-login.js';
export { dismissReviewRound, draftComments, postReview, redraftReviewRound, reviewFailureLogText, stageReview } from './reviews-post.js';
export { draftReviewOnDemand, requestNewReview } from './loops/reviews.js';
export type { PostBy, PostResult, StageResult } from './reviews-post.js';
export type { PickupConfig } from './config.js';

function makeNotifier(command: string | undefined, log: (m: string) => void): (n: ReportNotification) => void {
  if (!command) return () => {};
  return (n) => {
    const child = spawn(command, {
      shell: true,
      env: {
        ...process.env,
        LOBSTAH_KEY: n.key,
        LOBSTAH_UUID: n.uuid,
        LOBSTAH_VERB: n.verb,
        LOBSTAH_NOTE: n.note ?? '',
        LOBSTAH_PR_URL: n.prUrl ?? '',
      },
      stdio: 'ignore',
      detached: true,
    });
    child.on('error', (err) => log(`notify: ${err.message}`));
    child.unref();
  };
}

export class SingleFlight {
  private chain: Promise<unknown> = Promise.resolve();
  run<T>(job: () => T | Promise<T>): Promise<T> {
    const next = this.chain.then(job, job);
    const keepChainAliveWhetherJobSucceedsOrFails = (): void => {};
    this.chain = next.then(keepChainAliveWhetherJobSucceedsOrFails, keepChainAliveWhetherJobSucceedsOrFails);
    return next;
  }
}

function syncHeldStreams(
  children: Map<string, ChildProcess>,
  flight: SingleFlight,
  log: (m: string) => void,
  notify: (n: ReportNotification) => void,
): void {
  for (const w of listWatches()) {
    if (!w.stream || children.has(w.key)) continue;
    const cmd = w.stream.replaceAll('{cursor}', w.cursor);
    const child = spawn(cmd, { shell: true, stdio: ['ignore', 'pipe', 'ignore'] });
    children.set(w.key, child);
    log(`watch ${w.key}: stream attached`);
    let buffer = '';
    child.stdout!.on('data', (chunk: Buffer) => {
      buffer += chunk.toString('utf8');
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        if (!line.trim()) continue;
        void flight.run(() => handleStreamLine(w.key, line, log, notify));
      }
    });
    child.on('exit', () => {
      children.delete(w.key);
      log(`watch ${w.key}: stream ended — cadence covers until resync`);
    });
    child.on('error', () => children.delete(w.key));
  }
  for (const [key, child] of children) {
    if (!readWatch(key)?.stream) {
      child.kill();
      children.delete(key);
    }
  }
}

export async function cycle(
  sources: Source[],
  merges: Array<{ source: MergeSource; policy: MergePolicy }>,
  state: PickupState,
  pollSecs: number,
  log: (m: string) => void,
  notify: (n: ReportNotification) => void,
  liveComment = true,
  pools: string[] = [],
  reviews?: () => Promise<void>,
  watches = true,
): Promise<void> {
  for (const source of sources) {
    for (const loop of [
      () => dispatchLoop(source, state, log, pools),
      () => reportLoop(source, state, log, notify, liveComment),
      () => reconcileLoop(source, state, log),
    ]) {
      try {
        await loop();
      } catch (err) {
        log(`${source.name}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }
  for (const { source, policy } of merges) {
    try {
      await mergeLoop(source, policy, state, log);
    } catch (err) {
      log(`${source.name} merge: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  if (reviews) {
    try {
      await reviews();
    } catch (err) {
      log(`reviews: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  try {
    if (watches) await watchLoop(pollSecs, log, notify);
  } catch (err) {
    log(`watches: ${err instanceof Error ? err.message : String(err)}`);
  }
}

export async function runPickup(mode: 'once' | 'daemon' = 'daemon', opts: { reviewRun?: GhGraphql } = {}): Promise<void> {
  ensureLayout();
  const configFingerprint = reviewPickupFingerprint();
  const startedAt = new Date().toISOString();
  const cfg = loadPickupConfig();
  const state = new PickupState();
  const log = (m: string) => console.log(`[pickup] ${m}`);

  const sources: Source[] = [];
  const merges: Array<{ source: MergeSource; policy: MergePolicy }> = [];
  for (const ghCfg of cfg.github) {
    const gh = new GithubSource(ghCfg);
    if (ghCfg.issues !== false || ghCfg.prFeedback !== false) sources.push(gh);
    if (ghCfg.merge.enabled) merges.push({ source: gh, policy: ghCfg.merge });
  }
  if (cfg.linear) sources.push(new LinearSource(cfg.linear));
  if (sources.length === 0) {
    if ((!cfg.watches || listWatches().length === 0) && !cfg.reviews && merges.length === 0) {
      throw new Error('no [pickup.github], [pickup.linear], or registered watches — nothing to poll');
    }
    log(`no tracker sources configured — review requests${cfg.watches ? ' and registered watches' : ''} only`);
  }

  const notify = makeNotifier(cfg.notifyCommand, log);
  const reviewSearcher = cfg.reviews;
  const reviews = reviewSearcher ? () => reviewsLoop(reviewSearcher.identity, reviewSearcher.token, log, { run: opts.reviewRun, fleetHolds: mode === 'daemon' }) : undefined;
  if (mode === 'once') {
    await cycle(sources, merges, state, cfg.pollSecs, log, notify, cfg.liveComment, cfg.pools, reviews, cfg.watches);
    return;
  }
  log(`polling every ${cfg.pollSecs}s — no webhooks, no inbound surface`);
  const flight = new SingleFlight();
  const streamChildren = new Map<string, ChildProcess>();
  while (true) {
    const heartbeatFile = path.join(lobstahHome(), 'pick.json');
    let lastIntakeAt: string | undefined;
    try {
      const prior = JSON.parse(fs.readFileSync(heartbeatFile, 'utf8'));
      if (prior.pid === process.pid && prior.reviews?.startedAt === startedAt) lastIntakeAt = prior.reviews.lastIntakeAt;
    } catch {}
    fs.writeFileSync(heartbeatFile, JSON.stringify({ pid: process.pid, heartbeat: new Date().toISOString(), pollSecs: cfg.pollSecs,
      reviews: { configFingerprint, enabled: !!reviewSearcher, identity: reviewSearcher?.identity, startedAt, lastIntakeAt } }));
    await flight.run(() => cycle(sources, merges, state, cfg.pollSecs, log, notify, cfg.liveComment, cfg.pools, reviews, cfg.watches));
    if (cfg.watches) syncHeldStreams(streamChildren, flight, log, notify);
    await new Promise((r) => setTimeout(r, cfg.pollSecs * 1000));
  }
}
