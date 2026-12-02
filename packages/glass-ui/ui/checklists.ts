import type { ChecklistProgress } from '../../core/src/checklist-types.js';
import type { GlassRead, GlassVerdict, GlassWrite } from './answers.js';

export interface ChecklistSource {
  load(key: string): Promise<GlassRead<ChecklistProgress>>;
  tick(key: string, item: string, checked: boolean, token: string): Promise<GlassWrite<ChecklistProgress & GlassVerdict>>;
}

let current: ChecklistSource | undefined;

export function setChecklistSource(source: ChecklistSource | undefined): void {
  current = source;
}

export const hasChecklistSource = (): boolean => current !== undefined;

export function checklistSource(): ChecklistSource {
  if (!current) throw new Error('The glass has no checklist source; call setBackend before starting it.');
  return current;
}
