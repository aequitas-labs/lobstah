import { backendScopes, readHelmPass, readHelmPassRequest, recordHelmPass, storageGrounds, type HelmPassView, displayGrounds, goalDate, helmPassStatus, readGoals, type Config } from '@lobstah/core';
import { renderTodoList } from './todo.js';
import { renderGoals } from './goals.js';

export function helmPassNotice(grounds: string, config: Config, now = Date.now()): string | undefined {
  const status = helmPassStatus(grounds, config.helm, now);
  if (status.reasons.length === 0) return undefined;
  const name = displayGrounds(grounds, config);
  const date = goalDate(new Date(now), config.helm.timezone);
  return [
    `pass-due — ${name} (${status.reasons.join(', ')})`,
    renderTodoList(grounds, now),
    renderGoals(readGoals(grounds, date), name),
    'For each todo: do it and run `lobstah todo done <id>`, card it with `lobstah man ask --title "<question>"`, `lobstah todo snooze <id> --until <time>`, move it to the tracker, or `lobstah todo drop <id>`. ' +
      'For each goal: check its done state (`lobstah goals done <n>` checks it off) and choose the next step.',
  ].join('\n');
}

export function deliverHelmPass(grounds: string, config: Config, emit: (details: string) => void, now = Date.now()): boolean {
  const details = helmPassNotice(grounds, config, now);
  if (!details) return false;
  emit(details);
  recordHelmPass(grounds, config.helm, undefined, now);
  return true;
}

export function helmPassViews(config: Config): HelmPassView[] {
  return backendScopes(config).map((scope) => ({
    grounds: scope.grounds,
    lastPassAt: readHelmPass(storageGrounds(scope.grounds, config))?.at,
    requestedAt: readHelmPassRequest(storageGrounds(scope.grounds, config))?.at,
  }));
}
