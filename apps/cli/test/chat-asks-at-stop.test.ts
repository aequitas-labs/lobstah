import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { askDecision, ensureLayout, helmOf, takeHelm } from '@lobstah/core';
import { helmStopLine } from '../src/chat-asks-at-stop.js';
import { HELM_STOP_REMINDER } from '../src/charter.js';
import { removeTempDir } from '../../../test/temp-dir.js';

let home: string;
let transcript: string;
const sessionId = 'chat-asks-helm';
const startedAt = Date.now() - 10_000;
const uncardedAskLine = (quotedAsk: string): string => `You may have posted a question without a card: "${quotedAsk}" — use lobstah man ask.`;

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'lobstah-chat-asks-'));
  process.env.LOBSTAH_HOME = home;
  ensureLayout();
  takeHelm({ sessionId, grounds: { name: 'fleet', repos: [] }, ttlMs: 60_000 });
  transcript = path.join(home, 'transcript.jsonl');
});

afterEach(() => {
  delete process.env.LOBSTAH_HOME;
  removeTempDir(home);
});

function record(type: string, content: unknown, timestamp: number = startedAt): string {
  return JSON.stringify({ type, sessionId, timestamp: new Date(timestamp).toISOString(), message: { content } });
}

function stopLineFor(...records: string[]): string {
  fs.writeFileSync(transcript, records.join('\n'));
  return helmStopLine(helmOf(sessionId)!, transcript);
}

it('is the default reminder when the reply asks nothing', () => {
  expect(stopLineFor(record('assistant', 'The fix is ready.'))).toBe(HELM_STOP_REMINDER);
});

it('replaces the default reminder with the first uncarded ask', () => {
  const line = stopLineFor(record('assistant', 'Which release? Should I send it?'));
  expect(line).toBe(uncardedAskLine('Which release?'));
  expect(line).not.toContain(HELM_STOP_REMINDER);
  expect(line).not.toContain('Should I send it?');
});

it('truncates a long ask to 60 characters with an ellipsis', () => {
  const longAsk = `Would you ${'like '.repeat(20)}this?`;
  expect(stopLineFor(record('assistant', longAsk))).toBe(uncardedAskLine(`${longAsk.slice(0, 59)}…`));
});

it.each(['Want me to dispatch a trap.', 'Should I send it.', 'Let me know which one.', 'Pick a release.', 'Tap Run to continue.'])(
  'quotes a direct ask without a question mark: %s', (ask) => {
    expect(stopLineFor(record('assistant', ask))).toBe(uncardedAskLine(ask));
  },
);

it('only inspects the last assistant text, ignoring tool results and other sessions', () => {
  expect(stopLineFor(record('assistant', 'Should I send it?'), record('assistant', 'Sent.'))).toBe(HELM_STOP_REMINDER);
  expect(stopLineFor(record('assistant', 'Should I send it?'), record('user', [{ type: 'tool_result', content: 'Done.' }]))).toBe(uncardedAskLine('Should I send it?'));
  expect(stopLineFor(record('assistant', 'Sent.'), JSON.stringify({ type: 'assistant', sessionId: 'other', message: { content: 'Should I send it?' } }))).toBe(HELM_STOP_REMINDER);
});

it('keeps the default reminder when the helm made a card during the reply', () => {
  askDecision({ title: 'Choose a release', askedBy: 'helm', grounds: 'fleet', now: new Date(startedAt + 500), maxBytes: 1024 });
  expect(stopLineFor(record('assistant', 'Which release?'))).toBe(HELM_STOP_REMINDER);
});

it('does not let a card from a previous turn cover a new question', () => {
  askDecision({ title: 'Earlier turn', askedBy: 'helm', grounds: 'fleet', now: new Date(startedAt + 1000), maxBytes: 1024 });
  expect(stopLineFor(record('assistant', 'Should I send it?'), record('user', 'Continue.', startedAt + 2000), record('assistant', 'Which release?', startedAt + 3000)))
    .toBe(uncardedAskLine('Which release?'));
});

it.each(['function_call', 'custom_tool_call'])('counts a Codex %s as the start of the reply', (type) => {
  askDecision({ title: 'Choose a release', askedBy: 'helm', grounds: 'fleet', now: new Date(startedAt + 1000), maxBytes: 1024 });
  const call = JSON.stringify({ type: 'response_item', timestamp: new Date(startedAt).toISOString(), payload: { type } });
  const reply = JSON.stringify({ type: 'response_item', timestamp: new Date(startedAt + 2000).toISOString(), payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Which release?' }] } });
  expect(stopLineFor(call, reply)).toBe(HELM_STOP_REMINDER);
});

it('does not let another grounds card or a permission card cover a question', () => {
  askDecision({ title: 'Other grounds', askedBy: 'helm', grounds: 'other', maxBytes: 1024 });
  askDecision({ title: 'Permission', askedBy: 'helm', grounds: 'fleet', permission: { harness: 'claude' }, maxBytes: 1024 });
  expect(stopLineFor(record('assistant', 'Which release?'))).toBe(uncardedAskLine('Which release?'));
});

it('excludes tilde fences, longer fences, indented code and lazy blockquotes', () => {
  expect(stopLineFor(record('assistant', '~~~~md\n```\nShould I send it?\n~~~~\n\n> A quote\nShould I send it?\n\n    Which release?\n\nDone.'))).toBe(HELM_STOP_REMINDER);
});

it('keeps the default reminder for missing, malformed or unavailable transcripts', () => {
  expect(helmStopLine(helmOf(sessionId)!, undefined)).toBe(HELM_STOP_REMINDER);
  expect(helmStopLine(helmOf(sessionId)!, transcript)).toBe(HELM_STOP_REMINDER);
  expect(stopLineFor('null', '{invalid', record('assistant', 'Done.'))).toBe(HELM_STOP_REMINDER);
});
