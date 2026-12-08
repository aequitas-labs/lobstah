import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { addWatch, appendWatchEvents, appendStatus, claimNext, complete, enqueue, ensureLayout, executorPath, mergeEvidence, observeReviewRequest, readReview, refreshReviewNotifications, upsertPr, syncStackReadiness, writeReview } from '@lobstah/core';
import { serveGlass } from '../src/glass.js';
import { petRow, petStateFile, type PetState } from '../src/pet.js';
import { buildTendReport } from '../src/tend.js';
import { removeTempDir } from '../../../test/temp-dir.js';

const cli = fileURLToPath(new URL('../dist/main.js', import.meta.url));

let home: string;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'lobstah-attention-json-'));
  process.env.LOBSTAH_HOME = home;
  ensureLayout();
  fs.writeFileSync(executorPath(), JSON.stringify({ heartbeat: new Date().toISOString() }));
  fs.writeFileSync(path.join(home, 'config.toml'), 'attentionKinds = ["question", "pr:draft"]\n');
});
let server: Server | undefined;
afterEach(async () => {
  if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
  server = undefined;
  removeTempDir(home);
  delete process.env.LOBSTAH_HOME;
});

const lobstah = (...args: string[]) =>
  spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', env: { ...process.env, LOBSTAH_HOME: home }, timeout: 10_000 });

const Q = '11111111-1111-1111-1111-111111111111';
const P = '22222222-2222-2222-2222-222222222222';
const PR_URL = 'https://github.com/acme/web/pull/9';

function standingItems(): void {
  enqueue({ id: Q, repo: 'web', brief: 'b' }, 'work');
  claimNext('work');
  appendStatus(Q, 'work', 'needs-decision', 'which color?');
  enqueue({ id: P, repo: 'web', brief: 'b' }, 'work');
  claimNext('work');
  appendStatus(P, 'work', 'done', 'opened');
  complete(P, 'work');
  mergeEvidence(P, 'work', {
    prUrl: PR_URL,
    pr: {
      url: PR_URL,
      number: 9,
      state: 'OPEN',
      draft: true,
      reviewDecision: '',
      mergeStateStatus: 'DRAFT',
      headSha: 'abc1234',
      checks: { total: 1, passed: 1, failed: 0, pending: 0 },
      review: { unresolvedThreads: 0, changesRequested: false },
      observedAt: new Date().toISOString(),
    },
  });
}

type Item = Record<string, unknown>;
const withoutAge = (items: Item[]) => items.map(({ ageSecs: _age, ...rest }) => rest);

describe('attention --json', () => {
  it.each([
    { subscriptions: undefined, reReview: true },
    { subscriptions: ['review'], reReview: false },
    { subscriptions: ['review', 'review:rereview'], reReview: true },
  ])('uses the same review subscriptions for pet, tend and glass ($subscriptions)', async ({ subscriptions, reReview }) => {
    fs.writeFileSync(path.join(home, 'config.toml'), `${subscriptions ? `attentionKinds = ${JSON.stringify(subscriptions)}\n` : ''}[reviews]\nenabled = true\n`);
    const at: string = new Date().toISOString();
    for (const number of [7, 8, 9]) {
      const item = observeReviewRequest({ pr: { owner: 'acme', repo: 'web', number, url: `https://github.com/acme/web/pull/${number}`, title: `PR ${number}`, author: 'dana', headSha: 'aaaaaaa1' }, round: { id: `RRE_${number}`, requestedAt: at } }).item;
      Object.assign(item.rounds[0]!, number === 7 ? { state: 'drafted', draftedAt: at } : { state: 'posted', reReview: { headSha: 'bbbbbbb2', at } });
      writeReview(item);
    }
    refreshReviewNotifications();
    const published = readReview('review:acme/web#9')!;
    published.rounds[0]!.notification = { kind: 'published', at, text: 'Review posted' };
    writeReview(published);
    const pet = (JSON.parse(lobstah('attention', '--json').stdout) as { attention: Item[] }).attention;
    expect(pet.map(item => item.kind).sort()).toEqual(reReview ? ['review', 'review', 'review:rereview'] : ['review', 'review']);
    expect(withoutAge(buildTendReport().attention)).toEqual(withoutAge(pet));
    server = serveGlass(0);
    await new Promise<void>(resolve => server!.once('listening', resolve));
    const data = await (await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/data`)).json() as { attention: Item[] };
    expect(withoutAge(data.attention)).toEqual(withoutAge(pet));
  });

  it.each([
    ['linear', 'https://linear.review/acme/web/pull/9'],
    ['linear-app', 'linear://review/acme/web/pull/9'],
  ])('feeds the pet the %s destination while keeping the canonical PR identity', (tool, reviewUrl) => {
    fs.appendFileSync(path.join(home, 'config.toml'), `\n[repos.web]\npath = "/missing"\norigin = "git@github.com:acme/web.git"\nreviewTool = "${tool}"\n`);
    standingItems();
    const result = lobstah('attention', '--json');
    expect(result.status).toBe(0);
    const parsed = JSON.parse(result.stdout) as { attention: Item[] };
    expect(parsed.attention.find((a) => a.kind === 'pr:draft')).toMatchObject({ key: 'pr:acme/web#9', prUrl: PR_URL, reviewUrl });
  });
  it('feeds the pet a stack with its title and the repo review tool, on the Linear app', () => {
    fs.writeFileSync(path.join(home, 'config.toml'), `readySettleSecs = 0\nattentionKinds = ["stack-ready"]\n[repos.web]\npath = "/missing"\norigin = "git@github.com:acme/web.git"\nreviewTool = "linear-app"\n`);
    const observed = new Date().toISOString();
    for (const n of [41, 42]) {
      upsertPr({
        url: `https://github.com/acme/web/pull/${n}`, number: n, title: n === 41 ? 'Put job photos first' : 'Show them on the card', state: 'OPEN', draft: false,
        reviewDecision: '', mergeStateStatus: 'CLEAN', headSha: `sha-${n}`, headRefName: `b${n}`, baseRefName: n === 41 ? 'main' : 'b41',
        checks: { total: 1, passed: 1, failed: 0, pending: 0 }, observedAt: observed,
      });
    }
    const parsed = JSON.parse(lobstah('attention', '--json').stdout) as { attention: Item[] };
    expect(parsed.attention.find((a) => a.kind === 'stack-ready')).toMatchObject({
      headline: 'Put job photos first (2 PRs, all green)',
      prUrl: 'https://github.com/acme/web/pull/42',
      reviewUrl: 'linear://review/acme/web/pull/42',
    });
  });
  it('prints only { attention }, with the same items and fields as man tend --json', () => {
    standingItems();
    expect(lobstah('attention', 'ack', 'pr:acme/web#9', '--by', 'pet').status).toBe(0);
    const narrow = lobstah('attention', '--json');
    expect(narrow.status).toBe(0);
    const parsed = JSON.parse(narrow.stdout) as { attention: Item[] };
    expect(Object.keys(parsed)).toEqual(['attention']);
    const tend = JSON.parse(lobstah('man', 'tend', '--json').stdout) as { attention: Item[] };
    expect(parsed.attention).toHaveLength(2);
    expect(withoutAge(parsed.attention)).toEqual(withoutAge(tend.attention));
    const question = parsed.attention.find((a) => a.kind === 'question')!;
    expect(question).toMatchObject({ id: Q, verb: 'needs-decision', note: 'which color?', key: `work:${Q}` });
    const draft = parsed.attention.find((a) => a.kind === 'pr:draft')!;
    expect(draft).toMatchObject({ id: P, key: 'pr:acme/web#9', prUrl: PR_URL, acked: { by: 'pet' } });
  });

  it('walks the same items as the glass’s lobs, review notifications included', async () => {
    fs.writeFileSync(path.join(home, 'config.toml'), 'attentionKinds = ["question", "pr:draft", "review"]\n[reviews]\nenabled = true\n');
    standingItems();
    observeReviewRequest({ pr: { owner: 'acme', repo: 'web', number: 7, url: 'https://github.com/acme/web/pull/7', title: 'Add the thing', author: 'dana', headSha: 'aaaaaaa1', repoKey: 'web' }, round: { id: 'RRE_7', requestedAt: new Date().toISOString() } });
    const review = readReview('review:acme/web#7')!;
    Object.assign(review.rounds[0]!, { state: 'drafted', verdict: 'comment', draftedAt: new Date().toISOString() });
    writeReview(review);
    refreshReviewNotifications();
    const pet = (JSON.parse(lobstah('attention', '--json').stdout) as { attention: Item[] }).attention;
    server = serveGlass(0);
    await new Promise<void>((resolve) => server!.once('listening', resolve));
    const data = (await (await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/data`)).json()) as { attention: Item[] };
    expect(pet.map((a) => a.kind).sort()).toEqual(['pr:draft', 'question', 'review']);
    expect(withoutAge(data.attention)).toEqual(withoutAge(pet));
  });

  it.each(['review', 'review:rereview'])('acks a $kind lob clicked on the glass for the pet too, and a pet click for the glass', async kind => {
    fs.writeFileSync(path.join(home, 'config.toml'), 'attentionKinds = ["question", "pr:draft", "review", "review:rereview"]\n[reviews]\nenabled = true\n');
    standingItems();
    observeReviewRequest({ pr: { owner: 'acme', repo: 'web', number: 7, url: 'https://github.com/acme/web/pull/7', title: 'Add the thing', author: 'dana', headSha: 'aaaaaaa1', repoKey: 'web' }, round: { id: 'RRE_7', requestedAt: new Date().toISOString() } });
    const review = readReview('review:acme/web#7')!;
    Object.assign(review.rounds[0]!, kind === 'review' ? { state: 'drafted', verdict: 'comment', draftedAt: new Date().toISOString() } : { state: 'posted', reReview: { headSha: 'bbbbbbb2', at: new Date().toISOString() } });
    writeReview(review);
    refreshReviewNotifications();
    server = serveGlass(0);
    await new Promise<void>((resolve) => server!.once('listening', resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const glass = async () => (await (await fetch(`${base}/data`)).json()) as { attention: Item[]; focusToken: string };
    const pet = () => (JSON.parse(lobstah('attention', '--json').stdout) as { attention: Item[] }).attention;
    const { focusToken } = await glass();
    const click = (item: Item) =>
      fetch(`${base}/requests`, {
        method: 'POST',
        headers: { Origin: base, 'content-type': 'application/json', 'x-lobstah-token': focusToken },
        body: JSON.stringify({ kind: 'attention-ack', payload: { items: [{ key: item.key, stateHash: item.stateHash }] } }),
      });
    const walking = (items: Item[]) => items.filter((a) => !a.acked && !a.quiet).map((a) => a.kind).sort();
    expect(walking(pet())).toEqual(['pr:draft', 'question', kind]);
    const question = pet().find((a) => a.kind === 'question')!;
    expect((await (await click({ ...question, stateHash: 'older' })).json()).acked).toEqual([]);
    expect(walking(pet())).toEqual(['pr:draft', 'question', kind]);
    expect((await click(question)).status).toBe(200);
    expect(pet().find((a) => a.kind === 'question')?.acked).toMatchObject({ by: 'glass' });
    expect((await click(pet().find((a) => a.kind === kind)!)).status).toBe(200);
    expect(walking(pet())).toEqual(['pr:draft']);
    expect(lobstah('attention', 'ack', 'pr:acme/web#9', '--by', 'pet').status).toBe(0);
    expect(walking((await glass()).attention)).toEqual([]);
    expect(withoutAge((await glass()).attention)).toEqual(withoutAge(pet()));
    const bad = (payload: unknown) =>
      fetch(`${base}/requests`, { method: 'POST', headers: { Origin: base, 'content-type': 'application/json', 'x-lobstah-token': focusToken }, body: JSON.stringify({ kind: 'attention-ack', payload }) });
    expect((await bad({ items: [{ key: question.key }] })).status).toBe(400);
    expect((await bad({ items: [question, question].map((a) => ({ key: a.key, stateHash: a.stateHash })) })).status).toBe(400);
  }, 20_000);

  it('prints an empty list when nothing stands', () => {
    const res = lobstah('attention', '--json');
    expect(res.status).toBe(0);
    expect(JSON.parse(res.stdout)).toEqual({ attention: [] });
  });
  it('feeds the pet exactly one stack entry for mixed watch owners, linked to the current top', () => {
    fs.writeFileSync(path.join(home, 'config.toml'), 'readySettleSecs = 0\n');
    for (const n of [1, 2, 3]) {
      upsertPr({ url: `https://github.com/acme/web/pull/${n}`, number: n, state: 'OPEN', draft: false,
        headSha: `sha-${n}`, headRefName: `b${n}`, baseRefName: n === 1 ? 'main' : `b${n - 1}`,
        reviewDecision: '', mergeStateStatus: 'CLEAN', checks: { total: 1, passed: 1, failed: 0, pending: 0 }, observedAt: new Date().toISOString() });
      addWatch(`pr:acme/web#${n}`, 'fixture', { owner: n === 1 ? `dispatch:${P}` : 'man' });
    }
    appendWatchEvents('pr:acme/web#2', [{ seq: 1, at: new Date().toISOString(), summary: 'old check event' }]);
    syncStackReadiness();
    const parsed = JSON.parse(lobstah('attention', '--json').stdout) as { attention: Item[] };
    expect(parsed.attention).toEqual([expect.objectContaining({ kind: 'stack-ready', key: 'stack:pr:acme/web#1', prUrl: 'https://github.com/acme/web/pull/3' })]);
    expect(parsed.attention.filter((a) => !a.acked && !a.quiet)).toHaveLength(1);
  });
});

describe('doctor pet row', () => {
  const missing = () => path.join(home, 'absent');
  const writeState = (s: PetState) => {
    fs.mkdirSync(path.dirname(petStateFile()), { recursive: true });
    fs.writeFileSync(petStateFile(), JSON.stringify(s));
  };
  const now = Date.parse('2026-09-29T12:00:00Z');
  const installed = () => {
    const plist = path.join(home, 'lobstah.pet.plist');
    fs.writeFileSync(plist, '');
    return plist;
  };

  it('skips when not installed and no pet ever ran', () => {
    expect(petRow({ now, plist: missing(), binary: missing(), platform: 'darwin' })).toMatchObject({ status: 'skip', detail: expect.stringContaining('not installed') });
    expect(petRow({ now, plist: missing(), binary: missing(), platform: 'linux' })).toMatchObject({ status: 'skip', detail: 'macOS only' });
  });

  it('warns when installed but no pet has written its state', () => {
    expect(petRow({ now, plist: installed(), binary: missing() })).toMatchObject({ status: 'warn', detail: expect.stringContaining('installed; not running') });
  });

  it('is ok when running and the last read worked', () => {
    writeState({ pid: 4242, at: new Date(now - 5_000).toISOString(), ok: true, command: 'attention --json', consecutiveFailures: 0, items: 3, lastOkAt: new Date(now - 5_000).toISOString() });
    const row = petRow({ now, plist: installed(), binary: missing(), alive: (pid) => pid === 4242 });
    expect(row.status).toBe('ok');
    expect(row.detail).toBe('installed; running (pid 4242); last read worked 5s ago (`lobstah attention --json`, 3 walking)');
  });

  it('warns with the reason when running but the last read failed', () => {
    writeState({ pid: 4242, at: new Date(now - 3_000).toISOString(), ok: false, reason: '`lobstah man tend --json` timed out', consecutiveFailures: 4, lastOkAt: new Date(now - 600_000).toISOString() });
    const row = petRow({ now, plist: installed(), binary: missing(), alive: () => true });
    expect(row.status).toBe('warn');
    expect(row.detail).toBe('installed; running (pid 4242); last read failed 3s ago, 4 in a row: `lobstah man tend --json` timed out; last worked 10m ago');
  });

  it('warns when the recorded pid is gone or the state is stale', () => {
    writeState({ pid: 4242, at: new Date(now - 5_000).toISOString(), ok: true, command: 'attention --json', consecutiveFailures: 0, items: 0 });
    expect(petRow({ now, plist: installed(), binary: missing(), alive: () => false })).toMatchObject({ status: 'warn', detail: expect.stringContaining('installed; not running;') });
    writeState({ pid: 4242, at: new Date(now - 600_000).toISOString(), ok: true, command: 'attention --json', consecutiveFailures: 0, items: 0 });
    expect(petRow({ now, plist: installed(), binary: missing(), alive: () => true })).toMatchObject({ status: 'warn', detail: expect.stringContaining('pid 4242 has not read for 10m') });
  });
});
