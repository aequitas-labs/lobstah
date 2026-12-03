import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ackDecision, answerDecision, appendStatus, askDecision, claimNext, enqueue, ensureLayout, listNotices, loadConfig, noticeFilterForGrounds, noticeStands, postNotice, postThread, prepareRunCard, readThread, remindThreads, reopenThread, resolveThread, startHelmThread, startThread, takeHelm, unseenNotices } from '../src/index.js';
import { removeTempDir } from '../../../test/temp-dir.js';

let home: string;
const openedAt = new Date('2026-12-02T23:00:00Z');
const minute = 60_000;
const later = (minutes: number): number => openedAt.getTime() + minutes * minute;

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'lobstah-thread-wakes-'));
  process.env.LOBSTAH_HOME = home;
  ensureLayout();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(openedAt);
});
afterEach(() => {
  vi.useRealTimers();
  delete process.env.LOBSTAH_HOME;
  removeTempDir(home);
});

it('does not re-notify an empty helm thread when a linked card has a newer answer', () => {
  const thread = startHelmThread({ grounds: 'home', title: 'Agent email', detail: 'Test the inbox on staging.' });
  const answered = askDecision({ title: 'Skip the inspection inbox test?', thread: thread.id, grounds: 'fleet', askedBy: 'helm', options: ['Skip'], maxBytes: 100 }).meta;
  enqueue({ id: 'inbox-test', repo: 'web', brief: 'Test the staging inbox' });
  claimNext('work');
  appendStatus('inbox-test', 'work', 'paused', 'Waiting for the settings card', undefined, { waitingOn: 'external' });
  const scriptFile = path.join(home, 'settings.sh');
  fs.writeFileSync(scriptFile, 'true\n');
  const run = prepareRunCard({ scriptFile, cwd: home });
  const pending = askDecision({ title: 'Set the staging jobs inbox settings?', thread: thread.id, grounds: 'fleet', dispatch: 'inbox-test', lane: 'work', repo: 'web', run, askedBy: 'helm', maxBytes: 100 }).meta;
  vi.setSystemTime(later(900));
  takeHelm({ sessionId: 'home-helm', grounds: { name: 'fleet', repos: ['web'] }, ttlMs: 60_000 });
  answerDecision({ key: answered.key, option: 'Skip', by: 'glass', maxBytes: 100 });
  ackDecision(answered.key, { note: 'Sent the answer to the inbox test worker' });
  expect(readThread(thread.id)!.rounds.flatMap((round) => round.entries).some((entry) => 'by' in entry && entry.by === 'person')).toBe(false);
  expect(Date.parse(readThread(thread.id)!.lastHelmAt!)).toBeLessThan(later(900));
  for (const minutes of [1020, 1035, 1050]) {
    vi.setSystemTime(later(minutes));
    remindThreads('home');
  }
  expect(listNotices(100).filter((notice) => notice.kind === 'thread')).toEqual([]);
  expect(listNotices(100).filter((notice) => notice.kind === 'decision-reminder').map((notice) => notice.refId)).toEqual([pending.key, pending.key, pending.key]);
});

it('wakes once per new person message across reminder intervals', () => {
  const thread = startThread({ grounds: 'home', text: 'Please test the inbox' });
  unseenNotices(true);
  for (const minutes of [15, 30, 45]) {
    vi.setSystemTime(later(minutes));
    remindThreads('home');
    expect(unseenNotices(true)).toEqual([]);
  }
  postThread(thread.id, { text: 'Use staging' });
  expect(unseenNotices(true)).toMatchObject([{ kind: 'thread', refId: thread.id, text: 'Please test the inbox: Use staging' }]);
  vi.setSystemTime(later(60));
  remindThreads('home');
  expect(unseenNotices(true)).toEqual([]);
  expect(listNotices(100).filter((notice) => notice.kind === 'thread')).toHaveLength(2);
});

it('re-fires linked unanswered cards with their key and age on their owning grounds', () => {
  const thread = startHelmThread({ grounds: 'home', title: 'Agent email' });
  const card = askDecision({ title: 'Set the staging jobs inbox settings?', grounds: 'fleet', thread: thread.id, askedBy: 'helm', maxBytes: 100 }).meta;
  expect(card.grounds).toBe('fleet');
  resolveThread(thread.id, 'answered', 'Waiting for the settings');
  const filter = noticeFilterForGrounds('home', loadConfig());
  vi.setSystemTime(later(1020));
  remindThreads('home');
  expect(unseenNotices(true, filter)).toMatchObject([{ kind: 'decision-reminder', refId: card.key, grounds: 'home', text: `${card.key}: ${card.title} · unanswered 17.0h` }]);
  remindThreads('home');
  expect(unseenNotices(true, filter)).toEqual([]);
  vi.setSystemTime(later(1035));
  remindThreads('home');
  expect(unseenNotices(true, filter)).toMatchObject([{ kind: 'decision-reminder', refId: card.key, text: expect.stringContaining('17.3h') }]);
  vi.setSystemTime(later(1050));
  remindThreads('home');
  answerDecision({ key: card.key, text: 'Done', by: 'glass', maxBytes: 100 });
  expect(unseenNotices(true, filter).some((notice) => notice.kind === 'decision-reminder')).toBe(false);
});

it('discards legacy empty thread notices while keeping real new messages', () => {
  const thread = startHelmThread({ grounds: 'home', title: 'Agent email' });
  postNotice({ kind: 'thread', refId: thread.id, grounds: 'home', text: 'Agent email: ' });
  expect(unseenNotices(true)).toEqual([]);
  postThread(thread.id, { text: 'I have access now' });
  expect(unseenNotices(true)).toMatchObject([{ kind: 'thread', text: 'Agent email: I have access now' }]);
});

it('names attachments in a person message with no text', () => {
  const thread = startThread({ grounds: 'home', text: '', uploads: [{ name: 'setup.txt', data: Buffer.from('Setup steps') }] });
  expect(unseenNotices(true)).toMatchObject([{ kind: 'thread', refId: thread.id, text: 'setup.txt: setup.txt' }]);
});

it('wakes once with an explicit reopen state change', () => {
  const thread = startHelmThread({ grounds: 'home', title: 'Agent email' });
  resolveThread(thread.id, 'answered', 'Done');
  vi.setSystemTime(later(1));
  reopenThread(thread.id);
  expect(unseenNotices(true)).toMatchObject([{ kind: 'thread', text: 'Agent email: Conversation reopened' }]);
  vi.setSystemTime(later(60));
  remindThreads('home');
  expect(unseenNotices(true)).toEqual([]);
});

it('does not repeat card reminders when reminders are disabled', () => {
  const thread = startHelmThread({ grounds: 'home', title: 'Agent email' });
  askDecision({ title: 'Set the settings?', thread: thread.id, askedBy: 'helm', maxBytes: 100 });
  vi.setSystemTime(later(1020));
  remindThreads('home', 0);
  expect(unseenNotices(true)).toEqual([]);
});

it('paces card reminders from their last delivery across cadence boundaries', () => {
  const thread = startHelmThread({ grounds: 'home', title: 'Agent email' });
  askDecision({ title: 'Set the settings?', thread: thread.id, askedBy: 'helm', maxBytes: 100 });
  vi.setSystemTime(later(1020 + 14));
  remindThreads('home');
  expect(unseenNotices(true)).toHaveLength(1);
  vi.setSystemTime(later(1035));
  remindThreads('home');
  expect(unseenNotices(true)).toEqual([]);
  vi.setSystemTime(later(1035 + 14));
  remindThreads('home');
  expect(unseenNotices(true)).toHaveLength(1);
});

it('keeps an undelivered message standing across a helm sign-on', () => {
  startThread({ grounds: 'home', text: 'Please test the inbox' });
  const notice = listNotices()[0]!;
  expect(noticeStands(notice)).toBe(true);
});

it('keeps only current unanswered card reminders standing across a helm sign-on', () => {
  const thread = startHelmThread({ grounds: 'home', title: 'Agent email' });
  const card = askDecision({ title: 'Set the settings?', thread: thread.id, askedBy: 'helm', maxBytes: 100 }).meta;
  vi.setSystemTime(later(1020));
  remindThreads('home');
  const notice = listNotices()[0]!;
  expect(noticeStands(notice)).toBe(true);
  answerDecision({ key: card.key, text: 'Done', by: 'glass', maxBytes: 100 });
  expect(noticeStands(notice)).toBe(false);
});
