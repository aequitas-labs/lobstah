import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { addWatch, appendStatus, ensureLayout, laneDirs, mergeEvidence, readPr, readPrs } from '@lobstah/core';
import type { Descriptor, GhPrView, PrRef } from '@lobstah/core';
import { deriveGlassPrs, dispatchPrList } from '../src/glass-prs.js';
import { observeDispatchPrWatches, observePr } from '../src/pr-watch.js';
import { removeTempDir } from '../../../test/temp-dir.js';

const ID = 'd6d6d6d6-0000-4000-8000-000000000006';
const STACK_BOTTOM_FIRST = [140, 139, 141, 142, 143, 145];
const REPORTED_OUT_OF_STACK_ORDER = [140, 145, 141, 139, 143, 142];
const url = (n: number) => `https://github.com/acme/web/pull/${n}`;
const head = (n: number) => `b${n}`;
const base = (n: number) => {
  const i = STACK_BOTTOM_FIRST.indexOf(n);
  return i === 0 ? 'main' : head(STACK_BOTTOM_FIRST[i - 1]!);
};
let home: string;

const view = (asked: number[]) => (ref: PrRef): GhPrView => {
  asked.push(ref.number);
  return {
    state: 'OPEN',
    isDraft: false,
    headRefOid: String(ref.number).repeat(8).slice(0, 40).padEnd(40, '0'),
    headRefName: head(ref.number),
    baseRefName: base(ref.number),
    mergeStateStatus: 'CLEAN',
    reviewDecision: '',
    statusCheckRollup: [],
  };
};

const noMoreLinks = () => [];

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'lobstah-observe-all-'));
  process.env.LOBSTAH_HOME = home;
  ensureLayout();
  const done = path.join(laneDirs('work').done, ID);
  fs.mkdirSync(done, { recursive: true });
  fs.writeFileSync(path.join(done, 'descriptor.json'), JSON.stringify({ id: ID, repo: 'web', brief: 'stack' } satisfies Descriptor));
  appendStatus(ID, 'work', 'done', 'stack sent');
  mergeEvidence(ID, 'work', { prUrl: url(140), prUrls: REPORTED_OUT_OF_STACK_ORDER.map(url) });
  for (const n of REPORTED_OUT_OF_STACK_ORDER) addWatch(`pr:acme/web#${n}`, 'echo {}', { owner: `dispatch:${ID}` });
  observePr({ owner: 'acme', repo: 'web', number: 140, key: 'pr:acme/web#140', url: url(140) }, view([])({ owner: 'acme', repo: 'web', number: 140, key: 'pr:acme/web#140', url: url(140) }), { dispatchId: ID });
});
afterEach(() => {
  delete process.env.LOBSTAH_HOME;
  removeTempDir(home);
});

describe('a dispatch with a six-PR stack', () => {
  it('the daemon observes every PR, not only the one its evidence names', () => {
    const asked: number[] = [];
    observeDispatchPrWatches(45, Date.now(), view(asked), noMoreLinks);
    expect(asked.sort()).toEqual(STACK_BOTTOM_FIRST.filter((n) => n !== 140).sort());
    for (const n of STACK_BOTTOM_FIRST) expect(readPr(`pr:acme/web#${n}`)?.state).toBe('OPEN');
    const again: number[] = [];
    observeDispatchPrWatches(45, Date.now(), view(again), noMoreLinks);
    expect(again).toEqual([]);
  });

  it('the glass stack and the dispatch list every PR in stack order with its state', () => {
    observeDispatchPrWatches(45, Date.now(), view([]), noMoreLinks);
    const { prs, stacks } = deriveGlassPrs([], [], readPrs());
    expect(stacks).toHaveLength(1);
    expect(stacks[0]!.numbers).toEqual(STACK_BOTTOM_FIRST);
    const list = dispatchPrList(REPORTED_OUT_OF_STACK_ORDER.map(url), prs);
    expect(list.map((p) => p.number)).toEqual(STACK_BOTTOM_FIRST);
    expect(list.every((p) => p.badge?.text === 'green' || typeof p.badge?.text === 'string')).toBe(true);
  });

  it('a PR not observed yet keeps its report order after the observed ones', () => {
    const { prs } = deriveGlassPrs([], [], []);
    expect(dispatchPrList(REPORTED_OUT_OF_STACK_ORDER.map(url), prs).map((p) => [p.number, p.badge])).toEqual(REPORTED_OUT_OF_STACK_ORDER.map((n) => [n, undefined]));
  });
});
