import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parsePrRef, prBadge, prEvidence, reviewWaitState } from '../src/pr.js';
import { repairKind } from '../src/pr-repair.js';
import type { GhPrView } from '../src/pr.js';

const fixture = JSON.parse(readFileSync(new URL('./fixtures/homebase-3407.json', import.meta.url), 'utf8')) as GhPrView & { url: string };
const evidence = (over: Partial<GhPrView> = {}) => prEvidence(parsePrRef(fixture.url)!, { ...fixture, ...over }, '2026-12-09T12:00:00Z');

describe('handled requested changes', () => {
  it('waits for CodeClaw after the homebase#3407 feedback push while GitHub still requests changes', () => {
    const pr = evidence();
    expect(reviewWaitState(pr)).toEqual({ reviewers: ['base-research-codeclaw[bot]'], requestedChangesHandledAt: '2026-12-09T11:00:00Z' });
    expect(repairKind({ ...pr, key: 'pr:base-research-ai/homebase#3407', repo: 'base-research-ai/homebase', dispatches: [], standingSince: {} })).toBeUndefined();
    expect(prBadge(pr).text).toBe('waiting on base-research-codeclaw[bot]');
  });

  it('requires every requested-changes reviewer to be older than the pushed head', () => {
    const pr = evidence({ reviews: [...fixture.reviews!, { author: { login: 'another-reviewer' }, state: 'CHANGES_REQUESTED', submittedAt: '2026-12-09T11:30:00Z' }] });
    expect(reviewWaitState(pr)).toBeUndefined();
  });

  it('keeps an older unresolved thread waiting but repairs a new unresolved comment', () => {
    expect(reviewWaitState(evidence({ unresolvedThreads: 1, lastUnresolvedCommentAt: '2026-12-09T10:00:00Z' }))).toBeDefined();
    expect(reviewWaitState(evidence({ unresolvedThreads: 1, lastUnresolvedCommentAt: '2026-12-09T11:30:00Z' }))).toBeUndefined();
    expect(reviewWaitState(evidence({ unresolvedThreads: 1 }))).toBeUndefined();
  });

  it('repairs a later review from the requested-changes reviewer even when it only comments', () => {
    const pr = evidence({ reviews: [...fixture.reviews!, { author: { login: 'base-research-codeclaw[bot]' }, state: 'COMMENTED', submittedAt: '2026-12-09T11:30:00Z' }] });
    expect(reviewWaitState(pr)).toBeUndefined();
  });

  it('does not guess when the head or review timestamp is missing', () => {
    expect(reviewWaitState(evidence({ commits: [] }))).toBeUndefined();
    expect(reviewWaitState(evidence({ reviews: [{ author: { login: 'reviewer' }, state: 'CHANGES_REQUESTED' }] }))).toBeUndefined();
  });
});
