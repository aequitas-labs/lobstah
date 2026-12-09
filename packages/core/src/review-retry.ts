export interface ReviewRetryProgress {
  state: string;
  attempts?: number;
  maxAttempts?: number;
  retryAt?: string;
}

const SECONDS_PER_MINUTE = 60;
const MINUTES_PER_HOUR = 60;

export function reviewAttemptLabel({ attempts, maxAttempts }: Pick<ReviewRetryProgress, 'attempts' | 'maxAttempts'>): string {
  if (!attempts) return '';
  return maxAttempts ? `Attempt ${attempts} of ${maxAttempts}` : `Attempt ${attempts}`;
}

export function nextRetryLabel(retryAt: string, now: number): string {
  const secondsLeft = Math.ceil((Date.parse(retryAt) - now) / 1000);
  if (!Number.isFinite(secondsLeft)) return '';
  if (secondsLeft <= 0) return 'Retrying now';
  if (secondsLeft < SECONDS_PER_MINUTE) return `Retry in ${secondsLeft} sec`;
  const minutesLeft = Math.ceil(secondsLeft / SECONDS_PER_MINUTE);
  if (minutesLeft < MINUTES_PER_HOUR) return `Retry in ${minutesLeft} min`;
  return `Retry in ${Math.ceil(minutesLeft / MINUTES_PER_HOUR)} hr`;
}

export function reviewOutOfRetries({ state, attempts, maxAttempts, retryAt }: ReviewRetryProgress): boolean {
  return state === 'failed' && !retryAt && !!attempts && !!maxAttempts && attempts >= maxAttempts;
}
