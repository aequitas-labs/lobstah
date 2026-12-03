import { ageLabel, parkedDispatches } from '@lobstah/core';
import type { ParkedDispatch } from '@lobstah/core';

export function parkedText(p: ParkedDispatch): string {
  const what = p.waiting ? `waiting on ${p.waiting.on}` : 'paused';
  return `${p.id.slice(0, 8)} ${what} for ${ageLabel(p.parkedSecs * 1000)}${p.waiting?.link ? ` ${p.waiting.link}` : ''}${p.trap ? ' (trap)' : ''}`;
}

export function parkedSummary(parked: ParkedDispatch[] = parkedDispatches()): string | undefined {
  if (parked.length === 0) return undefined;
  return `parked: ${parked.length}, no slot (${parked.map(parkedText).join('; ')})`;
}
