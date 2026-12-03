import type { DecisionReference } from './backend-model.js';

export type MergeWhenGreenOrigin = 'glass' | 'wharf' | 'cli' | 'github';

export interface MergeWhenGreenSet {
  from: MergeWhenGreenOrigin;
  who?: string;
  at: string;
}

export interface PrLinkableCard {
  references?: readonly DecisionReference[];
  permission?: unknown;
  permissionsProposal?: unknown;
  run?: unknown;
}

export function linkedPrKeys(card: PrLinkableCard): string[] {
  if (card.permission || card.permissionsProposal || card.run) return [];
  return (card.references ?? []).filter((reference) => reference.kind === 'pr').map((reference) => reference.key);
}

export function cardLinksPr(card: PrLinkableCard, prKey: string): boolean {
  return linkedPrKeys(card).includes(prKey);
}

const ORIGIN_PLACE: Record<MergeWhenGreenOrigin, string> = {
  glass: 'the PR card in the glass',
  wharf: 'the PR card in the hosted glass',
  cli: '`lobstah pr merge-when-green`',
  github: 'GitHub auto-merge',
};

function setter(set: MergeWhenGreenSet): string | undefined {
  if (set.from === 'glass' || set.from === 'wharf') return undefined;
  if (set.from === 'cli') return set.who ? `the helm (authorized by ${set.who})` : 'the helm';
  return set.who ? `@${set.who}` : 'someone on GitHub';
}

export function mergeWhenGreenAnswerText(set: MergeWhenGreenSet): string {
  const who = setter(set);
  return `Merge when green, set from ${ORIGIN_PLACE[set.from]}${who ? ` by ${who}` : ''} at ${set.at}.`;
}

export function mergeWhenGreenOption(options: readonly string[]): string | undefined {
  return options.find((option) => option.trim().toLowerCase() === 'merge when green');
}
