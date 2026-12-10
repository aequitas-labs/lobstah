import { spawn } from 'node:child_process';
import { loadConfig, readReview, reviewHash } from '@lobstah/core';
import type { ReviewAttentionKind, ReviewDecision, ReviewNotification } from '@lobstah/core';

export interface ReviewNotifyEvent {
  key: string;
  text: string;
  kind: ReviewNotification['kind'];
  url: string;
  env: Record<string, string>;
}

export interface ReviewNotifyOptions {
  notify?: (event: ReviewNotifyEvent) => void;
  log?: (message: string) => void;
}

export function notifyReview(key: string, notification: ReviewNotification, attentionKind: ReviewAttentionKind | 'published', options: ReviewNotifyOptions = {}, postedUrl?: string, decisions?: readonly ReviewDecision[]): void {
  const config = loadConfig();
  if (!config.attentionKinds.includes(attentionKind)) return;
  const item = readReview(key);
  if (!item) return;
  const round = item.rounds.at(-1);
  const glassUrl = `http://127.0.0.1:${Number(process.env.LOBSTAH_GLASS_PORT ?? config.glass.port)}/${reviewHash(key)}`;
  const url = postedUrl ?? glassUrl;
  const env: Record<string, string> = {
    LOBSTAH_ID: key, LOBSTAH_KEY: key, LOBSTAH_LANE: 'chore', LOBSTAH_VERB: notification.kind,
    LOBSTAH_NOTE: notification.text, LOBSTAH_AT: notification.at, LOBSTAH_URL: url,
    LOBSTAH_GLASS_URL: glassUrl, LOBSTAH_PR_URL: item.pr.url,
    LOBSTAH_PR_AUTHOR: item.pr.author, LOBSTAH_REQUESTED_BY: round?.requestedBy ?? '',
    ...(decisions ? { LOBSTAH_DECISIONS: JSON.stringify(decisions.map(decision => ({
      id: decision.id, question: decision.question,
      options: decision.options.map(option => ({ ...option, recommended: option.id === decision.recommendation })),
    }))) } : {}),
  };
  try {
    if (options.notify) options.notify({ key, text: notification.text, kind: notification.kind, url, env });
    else if (config.hooks.notify?.command) {
      const child = spawn(config.hooks.notify.command, { shell: true, detached: true, stdio: 'ignore', env: { ...process.env, ...env } });
      child.on('error', error => options.log?.(`review notify: ${error.message}`));
      child.unref();
    }
  } catch (error) {
    options.log?.(`review notify: ${error instanceof Error ? error.message : String(error)}`);
  }
}
