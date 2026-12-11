import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import * as os from 'node:os';
import * as path from 'node:path';
import { appendStatus, askDecision, enqueue, ensureLayout, observeReviewRequest, withdrawDecision, writeReview } from '@lobstah/core';
import { attentionNow, captureWaitBaseline, freshWakeEvents, notifiableIds, pausedDecisionWakes, pendingNotifications, type PausedDecisionWait } from '../src/notify.js';
import { removeTempDir } from '../../../test/temp-dir.js';

let home: string;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'lobstah-notify-'));
  process.env.LOBSTAH_HOME = home;
  ensureLayout();
});
afterEach(() => {
  vi.restoreAllMocks();
  syncBuiltinESMExports();
  removeTempDir(home);
  delete process.env.LOBSTAH_HOME;
});

describe('notifications', () => {
  it('skips decision files and attention cursors for working dispatches without pauses', () => {
    fs.mkdirSync(path.join(home, 'active', 'working'));
    appendStatus('working', 'work', 'working');
    askDecision({ dispatch: 'other', title: 'Unrelated card', askedBy: 'helm', maxBytes: 0 });
    const reads = vi.spyOn(fs, 'readFileSync');
    const directories = vi.spyOn(fs, 'readdirSync');
    syncBuiltinESMExports();
    expect(attentionNow()).toEqual([]);
    const files = reads.mock.calls.map(([file]) => String(file));
    expect(files.some(file => file.endsWith('.status'))).toBe(true);
    expect(files.filter(file => file.includes(`${path.sep}decisions${path.sep}`) || file.endsWith('.attn'))).toEqual([]);
    expect(directories.mock.calls.filter(([dir]) => String(dir) === path.join(home, 'decisions'))).toEqual([]);
  });

  it('loads the decision directory once for a pass with several paused dispatches', () => {
    const at = new Date(Date.now() - 60_000).toISOString();
    for (const id of ['first', 'second', 'third']) {
      fs.mkdirSync(path.join(home, 'active', id));
      appendStatus(id, 'work', 'paused', 'Waiting outside', at, { waitingOn: 'external' });
      askDecision({ dispatch: id, title: 'Choose the next step', askedBy: 'helm', maxBytes: 0 });
    }
    const directories = vi.spyOn(fs, 'readdirSync');
    syncBuiltinESMExports();
    expect(attentionNow()).toEqual([]);
    expect(directories.mock.calls.filter(([dir]) => String(dir) === path.join(home, 'decisions'))).toHaveLength(1);
  });

  it('polls only the covering card until it closes or the status baseline changes', () => {
    fs.mkdirSync(path.join(home, 'active', 'pause'));
    appendStatus('pause', 'work', 'paused', 'Waiting outside', new Date(Date.now() - 60_000).toISOString(), { waitingOn: 'external' });
    const card = askDecision({ dispatch: 'pause', title: 'Choose the next step', askedBy: 'helm', maxBytes: 0 }).meta;
    askDecision({ dispatch: 'other', title: 'Unrelated card', askedBy: 'helm', maxBytes: 0 });
    const waiting = new Map<string, PausedDecisionWait>();
    expect(attentionNow(true, 1000, Date.now(), undefined, waiting)).toEqual([]);
    const baseline = captureWaitBaseline();
    const reads = vi.spyOn(fs, 'readFileSync');
    const directories = vi.spyOn(fs, 'readdirSync');
    syncBuiltinESMExports();
    expect(pausedDecisionWakes(waiting, baseline)).toEqual([]);
    expect(reads.mock.calls.map(([file]) => String(file))).toEqual([
      path.join(home, 'decisions', card.key.slice('decision:'.length), 'decision.json'),
      path.join(home, 'decisions', card.key.slice('decision:'.length), 'answer.json'),
    ]);
    expect(directories).not.toHaveBeenCalled();
    appendStatus('pause', 'work', 'working', 'Continuing');
    expect(freshWakeEvents(baseline)).toEqual([]);
    expect(pausedDecisionWakes(waiting, baseline)).toMatchObject([{ id: 'pause', entry: { verb: 'working' } }]);
    expect(waiting.size).toBe(0);
    expect(pausedDecisionWakes(waiting, baseline)).toEqual([]);
  });

  it('consumes successful review completions silently while ordinary chores and review failures still wake', () => {
    const item = observeReviewRequest({ pr: { owner: 'acme', repo: 'web', number: 8, url: 'https://github.com/acme/web/pull/8', title: 'Review the tray', author: 'a', headSha: 'abc' }, round: { id: 'round', requestedAt: new Date().toISOString() } }).item;
    item.rounds[0]!.dispatch = 'draft-job';
    writeReview(item);
    appendStatus('draft-job', 'chore', 'working');
    const baseline = captureWaitBaseline();
    appendStatus('draft-job', 'chore', 'done', 'Draft ready');
    enqueue({ id: 'other-chore', repo: 'web', brief: 'Inspect the release files', readOnly: true }, 'chore');
    appendStatus('other-chore', 'chore', 'done', 'Cleanup ready');
    expect(freshWakeEvents(baseline)).toMatchObject([{ id: 'other-chore', entry: { verb: 'done' } }]);
    expect(baseline['chore:draft-job']).toBe(2);
    expect(freshWakeEvents(baseline)).toEqual([]);
    appendStatus('draft-job', 'chore', 'failed', 'Could not draft');
    expect(freshWakeEvents(baseline)).toMatchObject([{ id: 'draft-job', entry: { verb: 'failed' } }]);
  });

  it('review jobs leave notifications to the draft-ready/published path', () => {
    const item = observeReviewRequest({ pr: { owner: 'acme', repo: 'web', number: 7, url: 'https://github.com/acme/web/pull/7', title: 't', author: 'a', headSha: 'abc' }, round: { id: 'r', requestedAt: new Date().toISOString() } }).item;
    item.rounds[0]!.dispatch = 'review-job'; writeReview(item);
    appendStatus('review-job', 'chore', 'done', 'Draft complete');
    expect(pendingNotifications('review-job', 'chore')).toEqual([]);
  });

  it.each(['needs-decision', 'blocked', 'failed'])('audit 5: sends review-linked %s events through the normal notify hook once', verb => {
    const item = observeReviewRequest({ pr: { owner: 'acme', repo: 'web', number: 7, url: 'https://github.com/acme/web/pull/7', title: 'Review', author: 'author', headSha: 'abc' }, round: { id: 'round', requestedAt: new Date().toISOString() } }).item;
    item.rounds[0]!.dispatch = 'review-job'; writeReview(item);
    appendStatus('review-job', 'chore', verb, 'Review needs help');
    expect(pendingNotifications('review-job', 'chore')).toMatchObject([{ entry: { verb, note: 'Review needs help' } }]);
    expect(pendingNotifications('review-job', 'chore')).toEqual([]);
  });

  it('a pause before arming wakes once, then reminds on the configured cadence', () => {
    fs.mkdirSync(path.join(home, 'active', 'pause'));
    appendStatus('pause', 'work', 'paused', 'CI pending', undefined, { waitingOn: 'pr', link: 'https://github.com/o/r/pull/1' });
    const now = Date.now();
    expect(attentionNow(false)).toHaveLength(1);
    expect(attentionNow(true, 1000, now)).toMatchObject([{ id: 'pause', entry: { waitingOn: 'pr', note: 'CI pending' } }]);
    expect(attentionNow(true, 1000, now + 999)).toEqual([]);
    expect(attentionNow(true, 1000, now + 1000)).toMatchObject([{ id: 'pause', entry: { waitingOn: 'pr', note: 'CI pending' } }]);
    expect(attentionNow(true, 1000, now + 1999)).toEqual([]);
    expect(pendingNotifications('pause', 'work')).toHaveLength(1);
    expect(pendingNotifications('pause', 'work')).toEqual([]);
    appendStatus('pause', 'work', 'working');
    appendStatus('pause', 'work', 'paused', 'deploy pending', undefined, { waitingOn: 'deploy' });
    expect(attentionNow()).toMatchObject([{ entry: { note: 'deploy pending' } }]);
  });

  it('a pause during an armed wait is consumed for the next re-arm, with grounds scoping', () => {
    fs.mkdirSync(path.join(home, 'active', 'pause'));
    appendStatus('pause', 'work', 'working');
    const baseline = captureWaitBaseline();
    appendStatus('pause', 'work', 'paused', 'waiting outside', undefined, { waitingOn: 'external' });
    expect(freshWakeEvents(baseline, undefined, () => false)).toEqual([]);
    expect(freshWakeEvents(baseline)).toMatchObject([{ entry: { verb: 'paused', waitingOn: 'external', note: 'waiting outside' } }]);
    expect(freshWakeEvents(baseline)).toEqual([]);
    expect(attentionNow(true, 1, Date.now() + 86400_000)).toMatchObject([{ id: 'pause', entry: { verb: 'paused' } }]);
  });

  it('a bound open card suppresses a pause and its reminders until withdrawal', () => {
    fs.mkdirSync(path.join(home, 'active', 'pause'));
    const at = Date.now() - 60_000;
    appendStatus('pause', 'work', 'paused', 'Waiting outside', new Date(at).toISOString(), { waitingOn: 'external' });
    expect(attentionNow(true, 1000, at)).toHaveLength(1);
    const card = askDecision({ dispatch: 'pause', title: 'Choose the next step', askedBy: 'helm', maxBytes: 0, now: new Date(at + 500) }).meta;
    expect(attentionNow(false, 1000, at + 1000)).toEqual([]);
    expect(attentionNow(true, 1000, at + 1000)).toEqual([]);
    expect(attentionNow(true, 1000, at + 100_000)).toEqual([]);
    withdrawDecision(card.key);
    expect(attentionNow(false, 1000, at + 1001)).toHaveLength(1);
    expect(attentionNow(true, 1000, at + 1001)).toHaveLength(1);
    expect(attentionNow(true, 1000, at + 1002)).toEqual([]);
  });

  it('a card for another dispatch or lane does not suppress a pause', () => {
    fs.mkdirSync(path.join(home, 'active', 'pause'));
    appendStatus('pause', 'work', 'paused', 'Waiting outside', new Date(Date.now() - 60_000).toISOString(), { waitingOn: 'external' });
    askDecision({ dispatch: 'other', title: 'Other dispatch', askedBy: 'helm', maxBytes: 0 });
    askDecision({ dispatch: 'pause', lane: 'chore', title: 'Other lane', askedBy: 'helm', maxBytes: 0 });
    expect(attentionNow()).toMatchObject([{ id: 'pause', entry: { verb: 'paused' } }]);
  });

  it('a card created for a question after a pause keeps ordinary working updates quiet', () => {
    fs.mkdirSync(path.join(home, 'active', 'pause'));
    const at = Date.now() - 60_000;
    appendStatus('pause', 'work', 'paused', 'Waiting outside', new Date(at).toISOString(), { waitingOn: 'external' });
    appendStatus('pause', 'work', 'needs-decision', 'Choose a database', new Date(at + 1000).toISOString());
    askDecision({ dispatch: 'pause', title: 'Choose a database', askedBy: 'helm', maxBytes: 0, now: new Date(at + 2000) });
    appendStatus('pause', 'work', 'working', 'Continuing');
    expect(attentionNow()).toEqual([]);
  });

  it('a push in the heavy line wakes nobody and notifies nobody', () => {
    fs.mkdirSync(path.join(home, 'active', 'in-line'));
    appendStatus('in-line', 'work', 'working');
    const baseline = captureWaitBaseline();
    appendStatus('in-line', 'work', 'paused', 'Push in line', undefined, { waitingOn: 'heavy' });
    expect(freshWakeEvents(baseline)).toEqual([]);
    expect(attentionNow(false, 1, Date.now() + 86400_000)).toEqual([]);
    expect(pendingNotifications('in-line', 'work')).toEqual([]);
  });

  it('a review of a document in its own tool wakes nobody; a review of a PR still wakes once', () => {
    fs.mkdirSync(path.join(home, 'active', 'plan'));
    appendStatus('plan', 'work', 'working');
    const baseline = captureWaitBaseline();
    appendStatus('plan', 'work', 'paused', 'plan is up', undefined, { waitingOn: 'review', link: 'https://ume.example.com/s/abc' });
    expect(freshWakeEvents(baseline)).toEqual([]);
    expect(attentionNow(false, 1, Date.now() + 86400_000)).toEqual([]);
    expect(pendingNotifications('plan', 'work')).toEqual([]);
    appendStatus('plan', 'work', 'paused', 'waiting on the API change', undefined, { waitingOn: 'review', link: 'https://github.com/acme/api/pull/9' });
    expect(freshWakeEvents(baseline)).toMatchObject([{ entry: { waitingOn: 'review', link: 'https://github.com/acme/api/pull/9' } }]);
  });

  it('emits only wake-worthy verbs, once each', () => {
    appendStatus('n1', 'work', 'working');
    appendStatus('n1', 'work', 'needs-decision', 'which db?');
    expect(pendingNotifications('n1', 'work').map((e) => e.entry.verb)).toEqual(['needs-decision']);
    expect(pendingNotifications('n1', 'work')).toEqual([]);
    appendStatus('n1', 'work', 'done');
    expect(pendingNotifications('n1', 'work').map((e) => e.entry.verb)).toEqual(['done']);
  });

  it('the cursor swallows quiet verbs without emitting', () => {
    appendStatus('n2', 'work', 'working');
    expect(pendingNotifications('n2', 'work')).toEqual([]);
    appendStatus('n2', 'work', 'working', 'attempt 2');
    expect(pendingNotifications('n2', 'work')).toEqual([]);
  });

  it('custom verb sets are honored', () => {
    appendStatus('n3', 'work', 'working');
    expect(pendingNotifications('n3', 'work', ['working']).map((e) => e.entry.verb)).toEqual(['working']);
  });

  it('first sight with a baseline swallows history but keeps fresh entries', () => {
    appendStatus('n6', 'work', 'failed', 'ancient history');
    const future = Date.now() + 60_000;
    expect(pendingNotifications('n6', 'work', undefined, future)).toEqual([]);
    appendStatus('n6', 'work', 'needs-decision', 'fresh');
    expect(pendingNotifications('n6', 'work', undefined, future).map((e) => e.entry.verb)).toEqual([
      'needs-decision',
    ]);
  });

  it('a standing attention state is reported once, not on every check', () => {
    fs.mkdirSync(path.join(home, 'active', 'a1'));
    appendStatus('a1', 'work', 'working');
    appendStatus('a1', 'work', 'needs-decision', 'which db?');
    expect(attentionNow().map((e) => e.id)).toEqual(['a1']);
    expect(attentionNow()).toEqual([]);
    appendStatus('a1', 'work', 'working', 'answered, continuing');
    appendStatus('a1', 'work', 'needs-decision', 'and the cache layer?');
    expect(attentionNow().map((e) => e.entry.note)).toEqual(['and the cache layer?']);
  });

  it('an unanswered question re-fires after the remind window, not before', () => {
    fs.mkdirSync(path.join(home, 'active', 'a3'));
    appendStatus('a3', 'work', 'needs-decision', 'ok to deploy?');
    const t0 = Date.now();
    const remindMs = 900_000;
    const firstReport = t0;
    const insideRemindWindow = t0 + 60_000;
    const reminderDue = t0 + remindMs + 1_000;
    const justAfterReminderResetTheTimer = reminderDue + 1_000;
    expect(attentionNow(true, remindMs, firstReport)).toHaveLength(1);
    expect(attentionNow(true, remindMs, insideRemindWindow)).toEqual([]);
    expect(attentionNow(true, remindMs, reminderDue)).toHaveLength(1);
    expect(attentionNow(true, remindMs, justAfterReminderResetTheTimer)).toEqual([]);
    appendStatus('a3', 'work', 'working', 'answered');
    const longAfterTheAnswer = t0 + 2_000_000;
    expect(attentionNow(true, remindMs, longAfterTheAnswer)).toEqual([]);
  });

  it('remindMs 0 is pure at-most-once', () => {
    fs.mkdirSync(path.join(home, 'active', 'a4'));
    appendStatus('a4', 'work', 'blocked', 'creds');
    const t0 = Date.now();
    expect(attentionNow(true, 0, t0)).toHaveLength(1);
    expect(attentionNow(true, 0, t0 + 10_000_000)).toEqual([]);
  });

  it('peek reports without consuming', () => {
    fs.mkdirSync(path.join(home, 'active', 'a2'));
    appendStatus('a2', 'work', 'blocked', 'waiting on creds');
    expect(attentionNow(false)).toHaveLength(1);
    expect(attentionNow(false)).toHaveLength(1);
    expect(attentionNow(true)).toHaveLength(1);
    expect(attentionNow(false)).toEqual([]);
  });

  it('notifiableIds lists recent status files per lane', () => {
    appendStatus('n4', 'work', 'working');
    appendStatus('n5', 'chore', 'working');
    expect(notifiableIds('work')).toEqual(['n4']);
    expect(notifiableIds('chore')).toEqual(['n5']);
  });
});
