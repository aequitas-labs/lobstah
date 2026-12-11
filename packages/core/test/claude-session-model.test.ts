import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { claudeSessionModel } from '../src/claude-session-model.js';
import { removeTempDir } from '../../../test/temp-dir.js';

let home: string;
let transcript: string;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'lobstah-claude-model-'));
  transcript = path.join(home, 'session.jsonl');
});
afterEach(() => { removeTempDir(home); });

function assistant(model: string, extra = {}): string {
  return JSON.stringify({ type: 'assistant', sessionId: 'session', message: { model }, ...extra }) + '\n';
}

it('reads the latest main-session response and ignores children, other sessions and synthetic messages', () => {
  fs.writeFileSync(transcript, assistant('claude-opus-5-5') + assistant('claude-fable-5-2') +
    assistant('other-session', { sessionId: 'other' }) + assistant('child', { isSidechain: true }) +
    assistant('child', { agentId: 'child' }) + assistant('user-model', { type: 'user' }) +
    assistant('<synthetic>') + 'null\n{broken\n');
  expect(claudeSessionModel(transcript, 'session')).toBe('claude-fable-5-2');
  expect(claudeSessionModel(transcript, 'missing')).toBeNull();
});

it('bounds the read and discards a partial first record', () => {
  fs.writeFileSync(transcript, 'x'.repeat(2 * 1024 * 1024) + '\n' + assistant('claude-opus-5-5'));
  expect(claudeSessionModel(transcript, 'session')).toBe('claude-opus-5-5');
  fs.writeFileSync(transcript, assistant('claude-opus-5-5') + 'x'.repeat(2 * 1024 * 1024));
  expect(claudeSessionModel(transcript, 'session')).toBeNull();
});

it('leaves missing, unreadable and empty transcripts unknown', () => {
  expect(claudeSessionModel(transcript, 'session')).toBeNull();
  expect(claudeSessionModel(home, 'session')).toBeNull();
  fs.writeFileSync(transcript, '');
  expect(claudeSessionModel(transcript, 'session')).toBeNull();
});
