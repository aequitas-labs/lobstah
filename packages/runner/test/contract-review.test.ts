import { describe, expect, it } from 'vitest';
import { buildPrompt } from '../src/contract.js';

describe('review job contract', () => {
  it('leaves full suites and background waits out of a review job prompt', () => {
    const prompt = buildPrompt('Draft a review.', { id: 'review-job', reviewJob: true });
    expect(prompt).not.toContain('lobstah heavy');
    expect(prompt).not.toContain('full suites');
    expect(prompt).not.toContain('you are woken when it finishes');
    expect(prompt).toContain('Run every command in the foreground; never leave work running in the background.');
  });

  it('keeps the heavy line for other dispatches', () => {
    expect(buildPrompt('Fix the bug.', { id: 'fix' })).toContain('Wrap full suites, builds and pushes in `lobstah heavy -- <command>`');
  });
});
