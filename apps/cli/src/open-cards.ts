import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { atomicRenameSync, displayGrounds, lobstahHome, storageGrounds, uniqueTempPath } from '@lobstah/core';
import type { Config, HelmRegistration } from '@lobstah/core';
import { answeredCardRows, openCardRows, renderAnsweredCards, renderOpenCards, renderWaitingCards } from './tend.js';
import type { TendAnsweredCard, TendOpenCard } from './tend.js';

interface CardListing {
  stateHash: string;
  listedAt: number;
}

function listingsFile(grounds: string): string {
  return path.join(lobstahHome(), 'helm', '.cards', `${createHash('sha256').update(grounds).digest('hex')}.json`);
}

function readListings(file: string): Record<string, CardListing> {
  try {
    const stored = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, CardListing>;
    if (stored && typeof stored === 'object' && !Array.isArray(stored)) return stored;
  } catch {
  }
  return {};
}

function isDue(card: TendOpenCard, listed: CardListing | undefined, remindMs: number, now: number): boolean {
  return (
    !listed ||
    listed.stateHash !== card.stateHash ||
    !Number.isFinite(listed.listedAt) ||
    (remindMs > 0 && now - listed.listedAt >= remindMs)
  );
}

function groundsOpenCards(grounds: string, config: Config, now: number): TendOpenCard[] {
  return openCardRows(config, now).filter((card) => card.grounds === displayGrounds(grounds, config) && !card.waitingDispatches?.length);
}

function groundsAnsweredCards(grounds: string, config: Config, now: number): TendAnsweredCard[] {
  return answeredCardRows(config, now).filter((card) => card.grounds === undefined || card.grounds === displayGrounds(grounds, config));
}

export function cardsDueAtStop(helm: HelmRegistration, config: Config, now: number = Date.now()): boolean {
  const grounds = storageGrounds(helm.grounds, config);
  if (groundsAnsweredCards(grounds, config, now).length > 0) return true;
  const listings = readListings(listingsFile(grounds));
  const remindMs = (config.remindSecs ?? 900) * 1000;
  return groundsOpenCards(grounds, config, now).some((card) => isDue(card, listings[card.key], remindMs, now));
}

export function openCardsAtStop(helm: HelmRegistration, config: Config, record: boolean, now: number = Date.now()): string {
  const grounds = storageGrounds(helm.grounds, config);
  const cards = groundsOpenCards(grounds, config, now);
  if (record) recordListings(grounds, cards, now);
  return [renderOpenCards(cards), renderAnsweredCards(groundsAnsweredCards(grounds, config, now))].filter(Boolean).join('\n');
}

function recordListings(grounds: string, cards: readonly TendOpenCard[], now: number): void {
  const file = listingsFile(grounds);
  const next: Record<string, CardListing> = Object.fromEntries(cards.map((card) => [card.key, { stateHash: card.stateHash, listedAt: now }]));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = uniqueTempPath(file);
  fs.writeFileSync(temporary, JSON.stringify(next));
  atomicRenameSync(temporary, file);
}

export function waitingCardsAtStop(helm: HelmRegistration, config: Config): string {
  return renderWaitingCards(openCardRows(config).filter(card => card.grounds === displayGrounds(helm.grounds, config)));
}
