import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { askDecision, ensureLayout, helmOf, takeHelm } from '@lobstah/core';
import { chatAsksAtStop } from '../src/chat-asks-at-stop.js';
import { removeTempDir } from '../../../test/temp-dir.js';

let home: string;
let transcript: string;
const sessionId = 'chat-asks-helm';
const startedAt = Date.now() - 10_000;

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

function record(type: string, content: unknown, timestamp = startedAt): string {
  return JSON.stringify({ type, sessionId, timestamp: new Date(timestamp).toISOString(), message: { content } });
}

function reminder(...records: string[]): string {
  fs.writeFileSync(transcript, records.join('\n'));
  return chatAsksAtStop(helmOf(sessionId)!, transcript);
}

it.each(['Want me to dispatch a trap.', 'Should I send it.', 'Let me know which one.', 'Pick a release.', 'Tap Run to continue.'])(
  'quotes a direct ask without a question mark: %s', (ask) => {
    expect(reminder(record('assistant', ask))).toContain(JSON.stringify(ask));
  },
);

it('quotes at most two asks and trims each to 120 characters', () => {
  const longAsk = `Would you ${'like '.repeat(40)}this?`;
  const output = reminder(record('assistant', `${longAsk} Which release? Should I send it?`));
  expect(output).toContain(JSON.stringify(`${longAsk.slice(0, 119)}…`));
  expect(output).toContain('"Which release?"');
  expect(output).not.toContain('Should I send it?');
});

it('only inspects the last assistant text, ignoring tool results and other sessions', () => {
  expect(reminder(record('assistant', 'Should I send it?'), record('assistant', 'Sent.'))).toBe('');
  expect(reminder(record('assistant', 'Should I send it?'), record('user', [{ type: 'tool_result', content: 'Done.' }]))).toContain('Should I send it?');
  expect(reminder(record('assistant', 'Sent.'), JSON.stringify({ type: 'assistant', sessionId: 'other', message: { content: 'Should I send it?' } }))).toBe('');
});

it('does not let a card from a previous turn cover a new question', () => {
  askDecision({ title: 'Earlier turn', askedBy: 'helm', grounds: 'fleet', now: new Date(startedAt + 1000), maxBytes: 1024 });
  expect(reminder(record('assistant', 'Should I send it?'), record('user', 'Continue.', startedAt + 2000), record('assistant', 'Which release?', startedAt + 3000)))
    .toContain('Which release?');
});

it.each(['function_call', 'custom_tool_call'])('counts a Codex %s as the start of the reply', (type) => {
  askDecision({ title: 'Choose a release', askedBy: 'helm', grounds: 'fleet', now: new Date(startedAt + 1000), maxBytes: 1024 });
  const call = JSON.stringify({ type: 'response_item', timestamp: new Date(startedAt).toISOString(), payload: { type } });
  const reply = JSON.stringify({ type: 'response_item', timestamp: new Date(startedAt + 2000).toISOString(), payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Which release?' }] } });
  expect(reminder(call, reply)).toBe('');
});

it('does not let another grounds card or a permission card cover a question', () => {
  askDecision({ title: 'Other grounds', askedBy: 'helm', grounds: 'other', maxBytes: 1024 });
  askDecision({ title: 'Permission', askedBy: 'helm', grounds: 'fleet', permission: { harness: 'claude' }, maxBytes: 1024 });
  expect(reminder(record('assistant', 'Which release?'))).toContain('Which release?');
});

it('excludes tilde fences, longer fences, indented code and lazy blockquotes', () => {
  expect(reminder(record('assistant', '~~~~md\n```\nShould I send it?\n~~~~\n\n> A quote\nShould I send it?\n\n    Which release?\n\nDone.'))).toBe('');
});

it('ignores missing, malformed or unavailable transcripts', () => {
  expect(chatAsksAtStop(helmOf(sessionId)!, undefined)).toBe('');
  expect(chatAsksAtStop(helmOf(sessionId)!, transcript)).toBe('');
  expect(reminder('null', '{invalid', record('assistant', 'Done.'))).toBe('');
});
