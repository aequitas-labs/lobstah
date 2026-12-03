import * as fs from 'node:fs';
import * as path from 'node:path';
import { uniqueTempPath, atomicRenameSync, lobstahHome, laneDirs } from './paths.js';
import { followUpAncestors } from './worktrees.js';
import { readStatusLog } from './status.js';
import type { Lane, StatusEntry } from './types.js';

export interface SentExpectation {
  dispatchId: string;
  lane: Lane;
  sentAt: string;
  from: string;
  line: string;
  listedAt?: string;
}

export const WAKING_VERBS: readonly string[] = ['needs-decision', 'blocked', 'paused', 'done', 'failed'];

export type ReplyState =
  | { kind: 'awaiting' }
  | { kind: 'reply'; entry: StatusEntry }
  | { kind: 'woke'; entry: StatusEntry };

function sentDir(): string {
  return path.join(lobstahHome(), 'helm', '.sent');
}

function sentPath(id: string): string {
  return path.join(sentDir(), `${id}.json`);
}

function write(e: SentExpectation): void {
  fs.mkdirSync(sentDir(), { recursive: true });
  const file = sentPath(e.dispatchId);
  const tmp = uniqueTempPath(file);
  fs.writeFileSync(tmp, `${JSON.stringify(e, null, 2)}\n`);
  atomicRenameSync(tmp, file);
}

export function firstLine(text: string): string {
  return (
    text
      .split('\n')
      .map((l) => l.trim())
      .find(Boolean) ?? ''
  );
}

export function expectReply(opts: { dispatchId: string; lane: Lane; from: string; text: string; sentAt?: string }): SentExpectation {
  const e: SentExpectation = {
    dispatchId: opts.dispatchId,
    lane: opts.lane,
    sentAt: opts.sentAt ?? new Date().toISOString(),
    from: opts.from,
    line: firstLine(opts.text),
  };
  write(e);
  return e;
}

export function readExpectation(id: string): SentExpectation | undefined {
  try {
    return JSON.parse(fs.readFileSync(sentPath(id), 'utf8')) as SentExpectation;
  } catch {
    return undefined;
  }
}

export function listExpectations(): SentExpectation[] {
  let files: string[];
  try {
    files = fs.readdirSync(sentDir()).filter((f) => f.endsWith('.json'));
  } catch {
    return [];
  }
  return files.flatMap((f) => {
    const e = readExpectation(f.slice(0, -'.json'.length));
    return e ? [e] : [];
  });
}

export function clearExpectation(id: string): void {
  fs.rmSync(sentPath(id), { force: true });
}

export function markListed(id: string, at = new Date().toISOString()): void {
  const e = readExpectation(id);
  if (e) write({ ...e, listedAt: at });
}

export function replyState(e: SentExpectation): ReplyState {
  const sent = Date.parse(e.sentAt) || 0;
  for (const entry of readStatusLog(e.dispatchId, e.lane)) {
    if ((Date.parse(entry.at) || 0) <= sent) continue;
    if (WAKING_VERBS.includes(entry.verb)) return { kind: 'woke', entry };
    if (entry.reported) return { kind: 'reply', entry };
  }
  const originVerb = readStatusLog(e.dispatchId, e.lane).at(-1)?.verb;
  if (originVerb === 'done' || originVerb === 'failed') {
    const completion = finishedFollowUp(e, sent);
    if (completion) return { kind: 'woke', entry: completion };
  }
  return { kind: 'awaiting' };
}

function finishedFollowUp(expectation: SentExpectation, sent: number): StatusEntry | undefined {
  const directories = laneDirs(expectation.lane);
  for (const bucket of ['active', 'done'] as const) {
    for (const id of fs.readdirSync(directories[bucket])) {
      if (id.startsWith('.') || id === expectation.dispatchId) continue;
      const entry = readStatusLog(id, expectation.lane).at(-1);
      if (!entry || (entry.verb !== 'done' && entry.verb !== 'failed') || Date.parse(entry.at) <= sent) continue;
      if (followUpAncestors(id, expectation.lane).includes(expectation.dispatchId)) return entry;
    }
  }
  return undefined;
}

export function awaitingReply(id: string): SentExpectation | undefined {
  const e = readExpectation(id);
  return e && replyState(e).kind === 'awaiting' ? e : undefined;
}

export interface ReplyEvent {
  id: string;
  lane: Lane;
  entry: StatusEntry;
  sent: string;
}

export function takeReplies(consume = true, match?: (id: string, lane: Lane) => boolean): ReplyEvent[] {
  const out: ReplyEvent[] = [];
  for (const e of listExpectations()) {
    if (match && !match(e.dispatchId, e.lane)) continue;
    const state = replyState(e);
    if (state.kind === 'awaiting') continue;
    if (state.kind === 'reply') out.push({ id: e.dispatchId, lane: e.lane, entry: state.entry, sent: e.line });
    if (consume) clearExpectation(e.dispatchId);
  }
  return out;
}

export function dueUnanswered(
  consume: boolean,
  remindMs: number,
  now = Date.now(),
  match?: (id: string, lane: Lane) => boolean,
): SentExpectation[] {
  const out: SentExpectation[] = [];
  for (const e of listExpectations()) {
    if (match && !match(e.dispatchId, e.lane)) continue;
    if (replyState(e).kind !== 'awaiting') continue;
    const listed = e.listedAt ? Date.parse(e.listedAt) || 0 : undefined;
    if (listed !== undefined && (remindMs <= 0 || now - listed <= remindMs)) continue;
    out.push(e);
    if (consume) markListed(e.dispatchId, new Date(now).toISOString());
  }
  return out;
}
