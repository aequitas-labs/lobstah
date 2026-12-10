import { displayGrounds, storageGrounds } from '@lobstah/core';
import type { Config, HelmRegistration } from '@lobstah/core';
import { answeredCardRows, openCardRows, openThreadRows, renderAnsweredCards } from './tend.js';
import type { TendAnsweredCard, TendOpenCard, TendOpenThread } from './tend.js';

function groundsOpenCards(grounds: string, config: Config, now: number): TendOpenCard[] {
  return openCardRows(config, now).filter((card) => card.grounds === displayGrounds(grounds, config));
}

function groundsOpenThreads(grounds: string, config: Config, now: number): TendOpenThread[] {
  return openThreadRows(now, displayGrounds(grounds, config));
}

function groundsAnsweredCards(grounds: string, config: Config, now: number): TendAnsweredCard[] {
  return answeredCardRows(config, now).filter((card) => card.grounds === undefined || card.grounds === displayGrounds(grounds, config));
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

export function openCountLine(cards: number, threads: number): string {
  if (cards === 0 && threads === 0) return '';
  return `open: ${plural(cards, 'card')}, ${plural(threads, 'thread')} — details: lobstah man tend`;
}

export function answeredCardsDueAtStop(helm: HelmRegistration, config: Config, now: number = Date.now()): boolean {
  return groundsAnsweredCards(storageGrounds(helm.grounds, config), config, now).length > 0;
}

export function openItemsAtStop(helm: HelmRegistration, config: Config, now: number = Date.now()): string {
  const grounds = storageGrounds(helm.grounds, config);
  const counts = openCountLine(groundsOpenCards(grounds, config, now).length, groundsOpenThreads(grounds, config, now).length);
  return [counts, renderAnsweredCards(groundsAnsweredCards(grounds, config, now))].filter(Boolean).join('\n');
}
