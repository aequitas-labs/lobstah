import { describe, expect, it } from 'vitest';
import { reviewReplyAnswers } from '../src/review-reply.js';
import { REVIEW_DECISIONS } from '../../../test/review-decisions.js';

describe('review reply answers', () => {
  it('matches an option in the author’s words', () => {
    expect(reviewReplyAnswers('I want Product to own the release.', REVIEW_DECISIONS)).toEqual([{ decisionId: 'rollout-owner', answer: { optionId: 'product' } }]);
  });

  it('accepts named written answers to several questions', () => {
    expect(reviewReplyAnswers('rollout-owner: Chris will run this.\nShould existing users get the new default?\nAsk each user before migrating.', REVIEW_DECISIONS)).toEqual([
      { decisionId: 'rollout-owner', answer: { text: 'Chris will run this.' } },
      { decisionId: 'existing-users', answer: { text: 'Ask each user before migrating.' } },
    ]);
  });

  it.each(['Thanks!', 'Maybe product should own it.', 'Product or platform?', 'I will decide later.', '> Product team\nCan you explain?', 'The tests pass.', 'Product team is busy.', 'Product team asked for clarification.'])('leaves a non-answer open: %s', body => {
    expect(reviewReplyAnswers(body, REVIEW_DECISIONS)).toEqual([]);
  });

  it('keeps a clear alternative as written text instead of selecting a negated option', () => {
    expect(reviewReplyAnswers('Use neither product nor platform; Chris will own it.', [REVIEW_DECISIONS[0]!])).toEqual([{ decisionId: 'rollout-owner', answer: { text: 'Use neither product nor platform; Chris will own it.' } }]);
  });
});


it('routes a written instruction to the question it names in the author’s words', () => {
  expect(reviewReplyAnswers('Ask each user before migrating.', REVIEW_DECISIONS)).toEqual([{ decisionId: 'existing-users', answer: { text: 'Ask each user before migrating.' } }]);
});

it('uses a quoted question to route free text and ignores quoted options', () => {
  expect(reviewReplyAnswers('> Who should own the rollout?\nChris will own the rollout.', REVIEW_DECISIONS)).toEqual([{ decisionId: 'rollout-owner', answer: { text: 'Chris will own the rollout.' } }]);
  expect(reviewReplyAnswers('> Product team\nThanks.', REVIEW_DECISIONS)).toEqual([]);
});

it('takes only the first answer to a question within one reply', () => {
  expect(reviewReplyAnswers('Product team\nPlatform team', REVIEW_DECISIONS)).toEqual([{ decisionId: 'rollout-owner', answer: { optionId: 'product' } }]);
});


it('saves an alternative as free text when a common option id also occurs as a verb', () => {
  expect(reviewReplyAnswers('Keep the launch limited to staff.', [REVIEW_DECISIONS[1]!])).toEqual([{ decisionId: 'existing-users', answer: { text: 'Keep the launch limited to staff.' } }]);
});
