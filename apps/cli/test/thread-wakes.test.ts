import { afterEach, beforeEach, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { answerDecision, askDecision, ensureLayout, postNotice, postThread, readThread, startHelmThread, standingDecisions, unseenNotices } from '@lobstah/core';
import { removeTempDir } from '../../../test/temp-dir.js';

const cli = fileURLToPath(new URL('../dist/main.js', import.meta.url));
let home: string;

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'lobstah-cli-thread-wakes-'));
  process.env.LOBSTAH_HOME = home;
  ensureLayout();
  fs.writeFileSync(path.join(home, 'config.toml'), `[repos.web]\npath = '${home.replaceAll('\\', '/')}'\n`);
});
afterEach(() => {
  delete process.env.LOBSTAH_HOME;
  removeTempDir(home);
});

function wait(peek = false): string {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('CLAUDE') && !key.startsWith('CODEX') && key !== 'LOBSTAH_GROUNDS'));
  const result = spawnSync(process.execPath, [cli, 'man', 'wait', ...(peek ? ['--peek'] : ['--timeout', '0'])], { cwd: home, env, encoding: 'utf8', timeout: 15_000 });
  expect(result.status, result.stderr + result.stdout).toBe(0);
  return result.stdout;
}

it('does not wake for a helm-only thread with a newer card answer or a legacy empty notice', () => {
  const openedAt = new Date(Date.now() - 17 * 3600_000);
  const thread = startHelmThread({ grounds: 'home', title: 'Agent email', detail: 'Test staging', now: openedAt });
  const card = askDecision({ title: 'Skip the inspection inbox test?', grounds: 'fleet', thread: thread.id, askedBy: 'helm', options: ['Skip'], maxBytes: 100, now: openedAt }).meta;
  const fixture = { ...readThread(thread.id)!, updatedAt: openedAt.toISOString(), lastHelmAt: openedAt.toISOString() };
  fs.writeFileSync(path.join(home, 'threads', 'home', `${thread.id}.json`), JSON.stringify(fixture));
  answerDecision({ key: card.key, option: 'Skip', by: 'glass', maxBytes: 100 });
  unseenNotices(true);
  postNotice({ kind: 'thread', refId: thread.id, grounds: 'home', text: 'Agent email: ' });
  const output = wait(true);
  expect(output).toContain('standing: none');
  expect(output).not.toContain('event: thread');
  expect(wait(true)).toContain('standing: none');
});

it('wakes once with the next person message', () => {
  const thread = startHelmThread({ grounds: 'home', title: 'Agent email' });
  postThread(thread.id, { text: 'I have access now' });
  const output = wait();
  expect(output).toContain('event: thread');
  expect(output).toContain(thread.id);
  expect(output).toContain('I have access now');
  expect(output).toContain(`lobstah man say ${thread.id} "<text>"`);
  expect(output).toContain(`lobstah man ask --thread ${thread.id}`);
  expect(output).toContain(`lobstah man resolve ${thread.id}`);
  expect(output).toContain('is not a reply');
  expect(wait(true)).toContain('standing: none');
});

it('leaves an unanswered card on its own attention path and delivers its answer once', () => {
  const thread = startHelmThread({ grounds: 'home', title: 'Agent email' });
  const card = askDecision({ title: 'Set the staging jobs inbox settings?', grounds: 'fleet', thread: thread.id, askedBy: 'helm', maxBytes: 100, now: new Date(Date.now() - 17 * 3600_000) }).meta;
  expect(wait(true)).toContain('standing: none');
  expect(standingDecisions().map((card) => card.key)).toEqual([card.key]);
  answerDecision({ key: card.key, text: 'Done', by: 'glass', maxBytes: 100 });
  const output = wait();
  expect(output).toContain('event: decision-answer');
  expect(output).toContain(card.key);
  expect(output).not.toContain('event: thread');
  expect(wait(true)).toContain('standing: none');
});
