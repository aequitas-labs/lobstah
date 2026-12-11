import type { ReviewDecision, ReviewDecisionAnswer } from '@lobstah/core';

export interface ReviewReplyAnswer {
  decisionId: string;
  answer: ReviewDecisionAnswer;
}

function words(text: string): string[] {
  return text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

function mentions(text: string, phrase: string): boolean {
  return ` ${words(text).join(' ')} `.includes(` ${words(phrase).join(' ')} `);
}

function optionAnswer(text: string, decision: ReviewDecision): ReviewDecisionAnswer | undefined {
  const normalized = words(text).join(' ');
  const matches = decision.options.filter(option => normalized === words(option.id).join(' ') ||
    ['option', 'choice', 'choose', 'pick', 'prefer'].some(verb => mentions(text, `${verb} ${option.id}`)) || mentions(text, option.label) ||
    words(option.label).some(word => word.length > 3 && !['team', 'option', 'choice', 'keep', 'migrate', 'allow', 'enable', 'disable', 'remove'].includes(word) &&
      !decision.options.some(other => other.id !== option.id && words(other.label).includes(word)) && mentions(text, word)));
  const selected = matches[0];
  if (!selected || matches.length !== 1 || /\b(?:not|never|don['’]t|avoid|without|neither)\b/i.test(text)) return undefined;
  const direct = words(text).filter(word => !['please', 'thanks'].includes(word)).join(' ');
  const namesChoice = [selected.id, selected.label].some(name => direct === words(name).join(' '));
  if (namesChoice || /\b(?:choose|pick|prefer|vote|recommend|go with|use|let|want|should|will|own|owns|belongs|responsible|in charge|sounds good|works for me)\b/i.test(text)) return { optionId: selected.id };
  return undefined;
}

function clearlyAnswers(text: string): boolean {
  return /^(?:answer\s*:|(?:please\s+)?(?:use|keep|ask|let|make|have|ship|enable|disable|remove|add|allow|require|wait|leave|assign|roll|go|choose|pick|migrate|delay|defer)\b|(?:i|we)\s+(?:want|choose|prefer|will|should|can)\b)/i.test(text);
}

export function reviewReplyAnswers(body: string, decisions: readonly ReviewDecision[]): ReviewReplyAnswer[] {
  const answers = new Map<string, ReviewDecisionAnswer>();
  const text = body.trim();
  let question: ReviewDecision | undefined;
  for (const paragraph of text.split(/\n+/).map(line => line.replace(/^\s*(?:[-*]|\d+[.)])\s+/, '').replace(/\*\*|`/g, '').trim()).filter(Boolean)) {
    if (paragraph.startsWith('>')) {
      const quoted = paragraph.replace(/^>\s*/, '');
      question = decisions.find(decision => mentions(quoted, decision.question) || mentions(quoted, decision.id));
      continue;
    }
    const named = decisions.filter(decision => mentions(paragraph, decision.id) || mentions(paragraph, decision.question));
    const contextual = clearlyAnswers(paragraph) ? decisions.filter(candidate => {
      const relevantWords = words(candidate.question).filter(word => word.length > 3 && !['should', 'would', 'could', 'does', 'have', 'with', 'this', 'that', 'what', 'when', 'which'].includes(word));
      return relevantWords.some(word => words(paragraph).some(replyWord => replyWord.replace(/s$/, '') === word.replace(/s$/, '')));
    }) : [];
    const decision = named.length === 1 ? named[0] : question ?? (contextual.length === 1 ? contextual[0] : undefined);
    let answerText = paragraph;
    let explicit = question !== undefined;
    if (decision) {
      for (const prefix of [decision.id, decision.question]) {
        if (answerText.toLowerCase().startsWith(prefix.toLowerCase())) {
          answerText = answerText.slice(prefix.length).replace(/^\s*[:—-]?\s*/, '').trim();
          explicit = true;
          break;
        }
      }
    }
    if (!answerText && decision) { question = decision; continue; }
    question = undefined;
    if (!answerText || answerText.length > 8000 || answerText.includes('?') || /\b(?:maybe|not sure|undecided|thinking about|will decide)\b/i.test(answerText)) continue;
    const options = decisions.flatMap(candidate => {
      const answer = optionAnswer(answerText, candidate);
      return answer ? [{ decision: candidate, answer }] : [];
    });
    if (decision && (explicit || clearlyAnswers(answerText) || options.some(option => option.decision.id === decision.id))) {
      if (!answers.has(decision.id)) answers.set(decision.id, optionAnswer(answerText, decision) ?? { text: answerText });
    } else if (options.length === 1) {
      if (!answers.has(options[0]!.decision.id)) answers.set(options[0]!.decision.id, options[0]!.answer);
    } else if (decisions.length === 1 && clearlyAnswers(answerText)) {
      if (!answers.has(decisions[0]!.id)) answers.set(decisions[0]!.id, { text: answerText.replace(/^answer\s*:\s*/i, '') });
    }
  }
  return [...answers].map(([decisionId, answer]) => ({ decisionId, answer }));
}
