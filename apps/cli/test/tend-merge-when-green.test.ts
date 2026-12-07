import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ensureLayout, upsertPr, writePr, readPr, type PrMergeRequest } from '@lobstah/core';
import { buildTendReport, renderTend } from '../src/tend.js';
import { removeTempDir } from '../../../test/temp-dir.js';

let home: string;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'lobstah-tend-mwg-'));
  process.env.LOBSTAH_HOME = home;
  ensureLayout();
});
afterEach(() => {
  delete process.env.LOBSTAH_HOME;
  removeTempDir(home);
});

const now = Date.parse('2026-12-07T12:00:00Z');
const hoursAgo = (hours: number) => new Date(now - hours * 3_600_000).toISOString();

function mergeRequestOn(number: number, state: 'OPEN' | 'MERGED', request: Partial<PrMergeRequest> = {}, mergedAt?: string): void {
  const url = `https://github.com/acme/lobstah/pull/${number}`;
  upsertPr({ url, number, state, draft: false, reviewDecision: '', mergeStateStatus: 'CLEAN', headSha: `head${number}`, baseRefName: 'main',
    headRefName: `feature-${number}`, author: 'someone', observedAt: hoursAgo(1), checks: { total: 1, passed: 1, failed: 0, pending: 0 },
    ...(mergedAt ? { mergedAt } : {}) });
  const record = readPr(`pr:acme/lobstah#${number}`)!;
  writePr({ ...record, mergeRequest: { at: hoursAgo(72), by: 'chat', method: 'merge', ...request } });
}

describe('man tend — merge when green', () => {
  it('lists open and recently merged requests, counts the older merged ones, and keeps every record on the report', () => {
    mergeRequestOn(1, 'MERGED', { status: 'merged' }, hoursAgo(48));
    mergeRequestOn(2, 'MERGED', { status: 'merged' }, hoursAgo(3));
    mergeRequestOn(3, 'OPEN');
    mergeRequestOn(4, 'OPEN', { hold: 'Finish DB steps' });

    const report = buildTendReport(now);
    expect(report.mergeWhenGreen?.map((row) => row.pr).sort()).toEqual([1, 2, 3, 4].map((n) => `pr:acme/lobstah#${n}`));

    const text = renderTend(report, now);
    expect(text).toContain('merge when green[3]');
    expect(text).not.toContain('pr:acme/lobstah#1,');
    expect(text).toContain('pr:acme/lobstah#2,');
    expect(text).toMatch(/pr:acme\/lobstah#3,.*Waiting on CI/);
    expect(text).toMatch(/pr:acme\/lobstah#4,.*Finish DB steps/);
    expect(text).toContain('merge when green: 1 merged over 24h ago hidden');
  });

  it('omits the table when every request merged long ago', () => {
    mergeRequestOn(1, 'MERGED', { status: 'merged' }, hoursAgo(48));
    const text = renderTend(buildTendReport(now), now);
    expect(text).not.toContain('merge when green[');
    expect(text).toContain('merge when green: 1 merged over 24h ago hidden');
  });
});
