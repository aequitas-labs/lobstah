import { readPr, type GhRollupItem, type PrRecord } from '@lobstah/core';
import type { LiveHead, ReadLiveHeads } from '../src/pr-merge-heads.js';

export function rollupFor(checks: PrRecord['checks']): GhRollupItem[] {
  const run = (name: string, status: string, conclusion: string | null, isRequired = false): GhRollupItem => ({
    __typename: 'CheckRun', name, status, conclusion, isRequired, startedAt: '2026-12-02T23:00:00Z', completedAt: '2026-12-02T23:10:00Z',
  });
  return [
    ...Array.from({ length: checks.passed }, (_, i) => run(`passed-${i}`, 'COMPLETED', 'SUCCESS')),
    ...Array.from({ length: checks.failed }, (_, i) => run(`failed-${i}`, 'COMPLETED', 'FAILURE')),
    ...Array.from({ length: checks.pending }, (_, i) => run(`pending-${i}`, 'IN_PROGRESS', null)),
    ...(checks.unknown === 'latest run' ? [run('unsettled', 'COMPLETED', 'STALE', true)] : []),
  ];
}

export function headFromRecord(record: PrRecord): LiveHead {
  return {
    mergeQueue: record.mergeQueue,
    number: record.number,
    state: record.state,
    draft: record.draft,
    headSha: record.headSha,
    baseRefName: record.baseRefName ?? 'main',
    headRefName: record.headRefName ?? `branch-${record.number}`,
    mergeStateStatus: record.mergeStateStatus,
    ...(record.mergedAt ? { mergedAt: record.mergedAt } : {}),
    rollup: rollupFor(record.checks),
    rollupReadInFull: record.checks.unknown !== 'no permission',
  };
}

export function githubAgreesWithRecords(defaultBranch = 'main'): ReadLiveHeads {
  return (repo, numbers) => ({
    defaultBranch,
    heads: new Map(numbers.flatMap((n) => {
      const record = readPr(`pr:${repo}#${n}`);
      return record ? [[n, headFromRecord(record)] as const] : [];
    })),
  });
}
