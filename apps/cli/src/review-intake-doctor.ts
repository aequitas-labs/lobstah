import { reviewSettings } from '@lobstah/core';
import type { Config } from '@lobstah/core';
import { ignoredReviewRequestRows, reviewRows } from './reviews.js';

export interface ReviewIntakeDoctorRow { status: 'ok' | 'warn'; detail: string }

export function reviewIntakeDoctorRow(cfg: Config, now: number = Date.now()): ReviewIntakeDoctorRow {
  const stalls: string[] = [];
  const automaticRepos = Object.keys(cfg.repos).filter(key => reviewSettings(cfg.reviews, key).mode.startsWith('auto-'));
  if (cfg.reviews.maxPerDay === 0 && automaticRepos.length) stalls.push('[reviews].maxPerDay = 0 starts no review automatically');
  for (const row of reviewRows(false, now)) {
    if (row.state === 'muted' || (row.state === 'requested' && row.reason)) stalls.push(`${row.key} held: ${row.reason}`);
  }
  for (const request of ignoredReviewRequestRows()) stalls.push(`${request.url} ignored: ${request.reason}`);
  const byHandRepos = Object.keys(cfg.repos).filter(key => !automaticRepos.includes(key));
  const byHand = byHandRepos.length ? `requests in ${byHandRepos.join(', ')} start only by hand (lobstah reviews draft <key>)` : undefined;
  if (stalls.length) return { status: 'warn', detail: [...stalls, ...(byHand ? [byHand] : [])].join('; ') };
  return { status: 'ok', detail: byHand ?? 'no requested review is held or ignored' };
}
