import type { ReviewThread } from './reviews.js';

export const REVIEW_THREAD_STATUSES = ['addressed', 'partly', 'not'] as const;
export type ReviewThreadStatus = (typeof REVIEW_THREAD_STATUSES)[number];

export interface ReviewThreadCall {
  id: string;
  status: ReviewThreadStatus;
  reason: string;
  reply?: string;
}

export interface FixedReviewThread {
  id: string;
  path: string;
  line: number | null;
  url: string;
  reason: string;
}

export interface ReviewThreadResolution extends FixedReviewThread {
  at: string;
  failed?: string;
}

const oneLine = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0 && !/[\r\n]/.test(value);

export function parseReviewThreadCalls(raw: unknown): ReviewThreadCall[] | string {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) return 'threads must be an array';
  const calls: ReviewThreadCall[] = [];
  const ids = new Set<string>();
  for (const value of raw) {
    if (!value || typeof value !== 'object') return 'each thread needs an id, status, and reason';
    const call = value as Record<string, unknown>;
    if (typeof call.id !== 'string' || !call.id.trim() || ids.has(call.id)) return 'thread ids must be unique';
    if (!REVIEW_THREAD_STATUSES.includes(call.status as ReviewThreadStatus)) return 'thread status must be addressed, partly, or not';
    if (!oneLine(call.reason)) return 'each thread needs a one-line reason';
    if (call.reply !== undefined && (typeof call.reply !== 'string' || call.reply.length > 2000)) return 'a thread reply must be text of at most 2000 characters';
    ids.add(call.id);
    const reply = typeof call.reply === 'string' && call.reply.trim() ? call.reply.trim() : undefined;
    calls.push({ id: call.id, status: call.status as ReviewThreadStatus, reason: call.reason.trim(), ...(reply && call.status !== 'addressed' ? { reply } : {}) });
  }
  return calls;
}

const appLoginSuffix = /\[bot\]$/i;

export function sameGithubLogin(a: string, b: string): boolean {
  return a.trim().replace(appLoginSuffix, '').toLowerCase() === b.trim().replace(appLoginSuffix, '').toLowerCase();
}

export function ownReviewThreads(threads: readonly ReviewThread[] | undefined, identity: string | undefined): ReviewThread[] {
  const me = identity?.trim();
  if (!me) return [];
  return (threads ?? []).filter(thread => thread.comments[0] !== undefined && sameGithubLogin(thread.comments[0].author, me));
}

export function fixedReviewThreads(round: { openThreads?: ReviewThread[] }, calls: readonly ReviewThreadCall[] | undefined, identity: string | undefined): FixedReviewThread[] {
  const own = new Map(ownReviewThreads(round.openThreads, identity).map(thread => [thread.id, thread]));
  return (calls ?? []).flatMap(call => {
    const thread = call.status === 'addressed' ? own.get(call.id) : undefined;
    return thread ? [{ id: thread.id, path: thread.path, line: thread.line, url: thread.comments[0]!.url, reason: call.reason }] : [];
  });
}

export interface ThreadConfirmation {
  id: string;
  headSha: string;
  at: string;
}

export function threadsToRecheck(threads: readonly ReviewThread[] | undefined, identity: string | undefined, headSha: string,
  confirmed: readonly ThreadConfirmation[]): ReviewThread[] {
  const confirmedAtHead = new Set(confirmed.filter(entry => entry.headSha === headSha).map(entry => entry.id));
  return ownReviewThreads(threads, identity)
    .filter(thread => thread.resolvedBy !== undefined && !sameGithubLogin(thread.resolvedBy, identity!) && !confirmedAtHead.has(thread.id));
}

function recheckedThreads(round: { resolvedThreads?: ReviewThread[] }, calls: readonly ReviewThreadCall[] | undefined, identity: string | undefined,
  addressed: boolean): Array<{ thread: ReviewThread; call: ReviewThreadCall }> {
  const rechecked = new Map(ownReviewThreads(round.resolvedThreads, identity).map(thread => [thread.id, thread]));
  return (calls ?? []).flatMap(call => {
    const thread = rechecked.get(call.id);
    return thread && (call.status === 'addressed') === addressed ? [{ thread, call }] : [];
  });
}

export function confirmedResolvedThreads(round: { resolvedThreads?: ReviewThread[] }, calls: readonly ReviewThreadCall[] | undefined, identity: string | undefined): string[] {
  return recheckedThreads(round, calls, identity, true).map(({ thread }) => thread.id);
}

export function unaddressedResolvedThreads(round: { resolvedThreads?: ReviewThread[] }, calls: readonly ReviewThreadCall[] | undefined, identity: string | undefined): FixedReviewThread[] {
  return recheckedThreads(round, calls, identity, false)
    .map(({ thread, call }) => ({ id: thread.id, path: thread.path, line: thread.line, url: thread.comments[0]!.url, reason: call.reason }));
}

export function reviewThreadReplies(round: { openThreads?: ReviewThread[]; resolvedThreads?: ReviewThread[] }, calls: readonly ReviewThreadCall[] | undefined, identity: string | undefined): string {
  const own = new Map(ownReviewThreads([...(round.openThreads ?? []), ...(round.resolvedThreads ?? [])], identity).map(thread => [thread.id, thread]));
  const lines = (calls ?? []).flatMap(call => {
    const thread = call.reply ? own.get(call.id) : undefined;
    return thread ? [`- [${thread.path}${thread.line ? `:${thread.line}` : ''}](${thread.comments[0]!.url}): ${call.reply!.replace(/\s*\n\s*/g, ' ')}`] : [];
  });
  return lines.length ? `**Earlier threads**\n\n${lines.join('\n')}` : '';
}
