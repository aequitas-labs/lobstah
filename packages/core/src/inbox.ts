import { withDirLock } from './dir-lock.js';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Attachment, Lane } from './types.js';
import { uniqueTempPath, atomicRenameSync, laneDirs, readDirIfPresent } from './paths.js';
import { postNotice } from './notices.js';
import { readRoster } from './roster.js';
import { listSignedOff, readTrap, releaseSignedOff, trapRepoLabel } from './soak.js';
import { trapNameForId } from './trap-names.js';
import { questionEntry, readStatusLog } from './status.js';

export interface InboxMessage {
  file: string;
  text: string;
}

export interface MessageMeta {
  questionAt?: string;
  from: string;
  at: string;
  attachments?: Attachment[];
  deliveryId?: string;
  permissionCard?: string;
}

const metaName = (file: string): string => file.replace(/\.msg$/, '.meta.json');

function inboxDir(id: string, lane: Lane): string {
  return path.join(laneDirs(lane).inbox, id);
}

export function sendMessage(id: string, lane: Lane, text: string, from?: string, attachments: Attachment[] = []): string {
  return withInboxWrite(id, lane, () => {
    const question = questionEntry(readStatusLog(id, lane));
    const questionAt = (from !== undefined || attachments.length > 0) && question && !answeredAt(id, lane, question.at) ? question.at : undefined;
    return appendMessage(id, lane, text, from, attachments, undefined, undefined, questionAt);
  });
}

export interface QuestionAnswerCommit<T> { value: T; text: string; from: string; attachments?: Attachment[] }

export function commitQuestionAnswer<T>(id: string, lane: Lane, questionAt: string, commit: () => QuestionAnswerCommit<T>): { accepted: true; value: T } | { accepted: false } {
  return withInboxWrite(id, lane, () => {
    const current = questionEntry(readStatusLog(id, lane));
    if (current?.at !== questionAt || answeredAt(id, lane, questionAt)) return { accepted: false };
    const answer = commit();
    appendMessage(id, lane, answer.text, answer.from, answer.attachments ?? [], undefined, undefined, questionAt);
    return { accepted: true, value: answer.value };
  });
}

function withInboxWrite<T>(id: string, lane: Lane, action: () => T): T {
  const directory = inboxDir(id, lane);
  fs.mkdirSync(directory, { recursive: true });
  return withDirLock(path.join(directory, '.write-lock'), action, { staleMs: 30_000, waitMs: 1000, busy: () => new Error(`inbox ${id} is busy; retry`) });
}

export function sendPermissionAnswer(id: string, lane: Lane, text: string, card: string): string {
  return withInboxWrite(id, lane, () => appendMessage(id, lane, text, 'glass', [], undefined, card));
}

export function sendMessageOnce(id: string, lane: Lane, deliveryId: string, text: string, from: string, attachments: Attachment[] = []): string {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(deliveryId)) throw new Error('invalid inbox delivery id');
  return withInboxWrite(id, lane, () => {
    const directory = inboxDir(id, lane);
    for (const folder of [directory, path.join(directory, 'handled')]) for (const file of readDirIfPresent(folder).filter((name) => name.endsWith('.msg'))) {
      const metadata = readMessageMeta(id, lane, file, folder !== directory);
      if (metadata?.deliveryId === deliveryId) return file;
    }
    return appendMessage(id, lane, text, from, attachments, deliveryId);
  });
}

function appendMessage(id: string, lane: Lane, text: string, from?: string, attachments: Attachment[] = [], deliveryId?: string, permissionCard?: string, questionAt?: string): string {
  const dir = inboxDir(id, lane);
  fs.mkdirSync(path.join(dir, 'handled'), { recursive: true });
  const existing = fs.readdirSync(dir).filter((f) => f.endsWith('.msg')).length;
  const handled = fs.readdirSync(path.join(dir, 'handled')).filter((f) => f.endsWith('.msg')).length;
  const name = `${String(existing + handled + 1).padStart(3, '0')}.msg`;
  const tmp = uniqueTempPath(path.join(dir, name));
  if (from !== undefined || attachments.length > 0 || questionAt !== undefined) {
    const meta: MessageMeta = {
      ...(deliveryId ? { deliveryId } : {}),
      from: from ?? 'unknown',
      at: new Date(Math.max(Date.now(), questionAt ? Date.parse(questionAt) + 1 : 0)).toISOString(),
      ...(questionAt ? { questionAt } : {}),
      ...(attachments.length ? { attachments } : {}),
      ...(permissionCard ? { permissionCard } : {}),
    };
    const metaTmp = `${tmp}.meta`;
    fs.writeFileSync(metaTmp, JSON.stringify(meta, null, 2));
    atomicRenameSync(metaTmp, path.join(dir, metaName(name)));
  }
  fs.writeFileSync(tmp, text);
  atomicRenameSync(tmp, path.join(dir, name));
  return name;
}

export function readMessageMeta(id: string, lane: Lane, file: string, handled = false): MessageMeta | undefined {
  const dir = path.join(inboxDir(id, lane), ...(handled ? ['handled'] : []));
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, metaName(file)), 'utf8')) as MessageMeta;
  } catch {
    return undefined;
  }
}

export function messageMetas(id: string, lane: Lane): MessageMeta[] {
  const dir = inboxDir(id, lane);
  const out: MessageMeta[] = [];
  for (const d of [dir, path.join(dir, 'handled')]) {
    let files: string[];
    try {
      files = fs.readdirSync(d).filter((f) => f.endsWith('.meta.json'));
    } catch {
      continue;
    }
    for (const f of files) {
      try {
        const m = JSON.parse(fs.readFileSync(path.join(d, f), 'utf8')) as Partial<MessageMeta>;
        if (typeof m.from === 'string' && m.from !== '' && typeof m.at === 'string')
          out.push({ from: m.from, at: m.at, ...(typeof m.questionAt === 'string' ? { questionAt: m.questionAt } : {}), ...(typeof m.permissionCard === 'string' ? { permissionCard: m.permissionCard } : {}) });
      } catch {
      }
    }
  }
  return out;
}

export interface AnsweredAtOptions {
  permissionAnswers?: boolean;
}

export function answeredAt(id: string, lane: Lane, since: string, options: AnsweredAtOptions = {}): string | undefined {
  const t = Date.parse(since) || 0;
  const messages = messageMetas(id, lane);
  const winner = messages.find((message) => message.questionAt === since);
  if (winner) return winner.at;
  return messages
    .filter((m) => (Date.parse(m.at) || 0) > t && (m.questionAt === undefined || m.questionAt === since) && (options.permissionAnswers || m.permissionCard === undefined))
    .map((m) => m.at)
    .sort()
    .at(-1);
}

export function unhandled(id: string, lane: Lane): InboxMessage[] {
  const dir = inboxDir(id, lane);
  return readDirIfPresent(dir)
    .filter((f) => f.endsWith('.msg'))
    .sort()
    .map((f) => ({ file: f, text: fs.readFileSync(path.join(dir, f), 'utf8') }));
}

export function acknowledge(id: string, lane: Lane, file: string): void {
  const dir = inboxDir(id, lane);
  fs.mkdirSync(path.join(dir, 'handled'), { recursive: true });
  fs.renameSync(path.join(dir, file), path.join(dir, 'handled', file));
  try {
    fs.renameSync(path.join(dir, metaName(file)), path.join(dir, 'handled', metaName(file)));
  } catch {
  }
}

export interface TrapMessage {
  file: string;
  from: string;
  at: string;
  text: string;
  attachments?: Attachment[];
}

const trapKey = (trapId: string): string => `trap-${trapId}`;

export function sendTrapMessage(trapId: string, from: string, text: string, attachments: Attachment[] = []): string {
  return sendMessage(trapKey(trapId), 'work', JSON.stringify({ from, at: new Date().toISOString(), text }), from, attachments);
}

export function unhandledTrapMessages(trapId: string): TrapMessage[] {
  return unhandled(trapKey(trapId), 'work').flatMap((m) => {
    try {
      const parsed = JSON.parse(m.text) as { from?: string; at?: string; text?: string };
      return [{ file: m.file, from: parsed.from ?? 'unknown', at: parsed.at ?? '', text: parsed.text ?? '', attachments: readMessageMeta(trapKey(trapId), 'work', m.file)?.attachments }];
    } catch {
      return [{ file: m.file, from: 'unknown', at: '', text: m.text }];
    }
  });
}

export function acknowledgeTrapMessage(trapId: string, file: string): void {
  acknowledge(trapKey(trapId), 'work', file);
}

export function bounceTrapMessages(trapId: string): number {
  const msgs = unhandledTrapMessages(trapId);
  for (const m of msgs) {
    postNotice({
      kind: 'message-bounced',
      text: `message to ${trapRepoLabel({ trapId, name: trapNameForId(trapId), repo: readRoster(trapId)?.repo })} never delivered (from ${m.from}): ${m.text}`,
      refId: trapId,
    });
    acknowledgeTrapMessage(trapId, m.file);
  }
  return msgs.length;
}

export function bounceExpiredSignOffs(graceMs: number, now = Date.now()): string[] {
  const out: string[] = [];
  for (const s of listSignedOff()) {
    if (readTrap(s.trapId)) {
      releaseSignedOff(s.trapId);
      continue;
    }
    if (now - (Date.parse(s.at) || 0) < graceMs) continue;
    if (bounceTrapMessages(s.trapId) > 0) out.push(s.trapId);
    releaseSignedOff(s.trapId);
  }
  return out;
}

export function messageTexts(id: string, lane: Lane): string[] {
  const dir = inboxDir(id, lane);
  const texts: string[] = [];
  for (const d of [dir, path.join(dir, 'handled')]) {
    let files: string[];
    try {
      files = fs.readdirSync(d).filter((f) => f.endsWith('.msg'));
    } catch {
      continue;
    }
    for (const f of files) {
      try {
        texts.push(fs.readFileSync(path.join(d, f), 'utf8'));
      } catch {
      }
    }
  }
  return texts;
}

export function trapMessageTexts(trapId: string, sinceMs = 0): string[] {
  return messageTexts(trapKey(trapId), 'work').flatMap((raw) => {
    try {
      const m = JSON.parse(raw) as { text?: string; at?: string };
      return (Date.parse(m.at ?? '') || 0) >= sinceMs ? [m.text ?? ''] : [];
    } catch {
      return sinceMs > 0 ? [] : [raw];
    }
  });
}
