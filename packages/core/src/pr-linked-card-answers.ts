import { DecisionError, answerDecision, standingDecisions, type AnswerSource, type DecisionAnswer, type DecisionMeta } from './decisions.js';
import { cardLinksPr, mergeWhenGreenAnswerText, mergeWhenGreenOption, type MergeWhenGreenOrigin, type MergeWhenGreenSet } from './pr-linked-cards.js';

const ORIGIN_SOURCE: Record<MergeWhenGreenOrigin, AnswerSource> = { glass: 'glass', wharf: 'wharf', cli: 'cli', github: 'github' };

export function openPrLinkedCards(prKey: string, cards: readonly DecisionMeta[] = standingDecisions()): DecisionMeta[] {
  return cards.filter((card) => cardLinksPr(card, prKey));
}

export function answerPrLinkedCards(prKey: string, set: MergeWhenGreenSet, cards?: readonly DecisionMeta[]): DecisionAnswer[] {
  const answers: DecisionAnswer[] = [];
  for (const card of openPrLinkedCards(prKey, cards)) {
    try {
      const option = mergeWhenGreenOption(card.options);
      answers.push(answerDecision({ key: card.key, ...(option ? { option } : {}), text: mergeWhenGreenAnswerText(set), by: ORIGIN_SOURCE[set.from], maxBytes: 0 }));
    } catch (err) {
      if (err instanceof DecisionError && (err.status === 409 || err.status === 404)) continue;
      throw err;
    }
  }
  return answers;
}
