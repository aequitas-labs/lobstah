import fs from 'node:fs';
import { listDecisions, loadConfig, storageGrounds } from '@lobstah/core';
import type { HelmRegistration } from '@lobstah/core';
import { HELM_STOP_REMINDER } from './charter.js';

interface TranscriptText {
  type?: string;
  text?: string;
}

interface TranscriptMessage {
  type?: string;
  role?: string;
  content?: string | TranscriptText[];
}

interface TranscriptRecord {
  type?: string;
  timestamp?: string;
  sessionId?: string;
  message?: TranscriptMessage;
  payload?: TranscriptMessage;
}

interface HelmReply {
  text: string;
  startedAt: number;
}

function messageText(message: TranscriptMessage): string {
  if (typeof message.content === 'string') return message.content;
  return Array.isArray(message.content)
    ? message.content.filter((part) => part?.type === 'text' || part?.type === 'output_text').map((part) => part.text ?? '').join('\n')
    : '';
}

function lastHelmReply(transcriptPath: string, sessionId: string): HelmReply | undefined {
  let startedAt: number | undefined;
  let reply: HelmReply | undefined;
  for (const line of fs.readFileSync(transcriptPath, 'utf8').split('\n')) {
    let record: TranscriptRecord;
    try { record = JSON.parse(line) as TranscriptRecord; } catch { continue; }
    if (!record || (record.sessionId && record.sessionId !== sessionId)) continue;
    if (record.type === 'event_msg' && record.payload?.type === 'task_started') {
      startedAt = undefined;
      reply = undefined;
    }
    const message = record.type === 'response_item' ? record.payload : record.message;
    if (!message) continue;
    const role = record.type === 'response_item' ? message.role : record.type;
    if (role === 'user' && (typeof message.content === 'string' || (Array.isArray(message.content) && message.content.some((part) => part?.type === 'text' || part?.type === 'input_text')))) {
      startedAt = undefined;
      reply = undefined;
    }
    if (role !== 'assistant' && message.type !== 'function_call' && message.type !== 'custom_tool_call') continue;
    const at = typeof record.timestamp === 'string' ? Date.parse(record.timestamp) : NaN;
    if (!Number.isFinite(at)) continue;
    startedAt ??= at;
    const text = messageText(message);
    if (text.trim()) reply = { text, startedAt };
  }
  return reply;
}

function replyProse(text: string): string {
  const prose: string[] = [];
  let fence: string | undefined;
  let quoted = false;
  for (const line of text.split(/\r?\n/)) {
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence) {
      if (marker && marker[0] === fence[0] && marker.length >= fence.length && line.trim() === marker) fence = undefined;
      continue;
    }
    if (marker) { fence = marker; continue; }
    if (/^\s*>/.test(line)) { quoted = true; continue; }
    if (!line.trim()) quoted = false;
    if (!quoted && !/^(?: {4}|\t)/.test(line)) prose.push(line);
  }
  return prose.join('\n');
}

const QUOTED_ASK_MAX_CHARS = 60;

function helmCardedDuringReply(helm: HelmRegistration, reply: HelmReply): boolean {
  const config = loadConfig();
  const grounds = storageGrounds(helm.grounds, config);
  const now = Date.now();
  return listDecisions().some((card) => card.askedBy === 'helm' && !card.permission && !card.permissionsProposal &&
    card.grounds !== undefined && storageGrounds(card.grounds, config) === grounds &&
    Date.parse(card.askedAt) >= reply.startedAt && Date.parse(card.askedAt) <= now);
}

function firstUncardedChatAsk(helm: HelmRegistration, transcriptPath: string | undefined): string | undefined {
  if (!transcriptPath) return undefined;
  try {
    const reply = lastHelmReply(transcriptPath, helm.sessionId);
    if (!reply) return undefined;
    const firstAsk = replyProse(reply.text).split(/(?<=[.!?])\s+|\n+/)
      .map((sentence) => sentence.replace(/^\s*(?:[-*+]\s+|\d+[.)]\s+)?/, '').replace(/\s+/g, ' ').trim())
      .find((sentence) => /\?["'”’)]*$/.test(sentence) || /\b(?:want me to|should i|let me know)\b|^(?:please\s+)?(?:pick|tap)\b/i.test(sentence));
    if (!firstAsk || helmCardedDuringReply(helm, reply)) return undefined;
    return firstAsk;
  } catch {
    return undefined;
  }
}

function quotedAsk(ask: string): string {
  return JSON.stringify(ask.length > QUOTED_ASK_MAX_CHARS ? `${ask.slice(0, QUOTED_ASK_MAX_CHARS - 1)}…` : ask);
}

export function helmStopLine(helm: HelmRegistration, transcriptPath: string | undefined): string {
  const ask = firstUncardedChatAsk(helm, transcriptPath);
  return ask === undefined ? HELM_STOP_REMINDER : `You may have posted a question without a card: ${quotedAsk(ask)} — use lobstah man ask.`;
}
