import { postNotice } from '@lobstah/core';
import type { PickupState } from './state.js';
import type { MergeSource } from './types.js';

const RETRY_DELAYS_MS: readonly number[] = [40_000, 80_000, 160_000, 320_000];
const MAX_STACK_ATTEMPTS = RETRY_DELAYS_MS.length + 1;

function isNonConflictClientError(status: number): boolean {
  return status >= 400 && status < 500 && status !== 409 && status !== 422;
}

export function stackAttemptReady(state: PickupState, key: string, log?: (message: string) => void): boolean {
  const retry = state.stackRetry(key);
  if (retry?.stopped || (retry && Date.now() < retry.retryAt)) return false;
  log?.(`${key}: stack attempt ${(retry?.failures ?? 0) + 1}/${MAX_STACK_ATTEMPTS}`);
  return true;
}

export function stackAttemptFailed(
  source: MergeSource,
  state: PickupState,
  key: string,
  error: unknown,
  log: (message: string) => void,
): void {
  const message = error instanceof Error ? error.message : String(error);
  const status = typeof error === 'object' && error !== null && 'status' in error
    ? Number(error.status) : Number(/(?:HTTP |: )(\d{3})\b/.exec(message)?.[1]);
  const failures = (state.stackRetry(key)?.failures ?? 0) + 1;
  const terminal = isNonConflictClientError(status);
  const delay = RETRY_DELAYS_MS[failures - 1];
  const stopped = terminal || delay === undefined;
  state.setStackRetry(key, { failures, retryAt: Date.now() + (delay ?? 0), stopped });
  log(`${key}: stack attempt ${failures}/${MAX_STACK_ATTEMPTS} failed: ${message}${stopped ? '; stopped' : `; refresh and retry in ${delay! / 1000}s`}`);
  if (stopped) postNotice({ kind: 'stack-stopped', repo: source.repoKey(),
    text: `Stack merge stopped after ${failures} attempt(s). Check the pickup log before retrying.` });
}
