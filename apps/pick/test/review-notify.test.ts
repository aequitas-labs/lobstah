import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ensureLayout, observeReviewRequest } from '@lobstah/core';
import { notifyReview } from '../src/review-notify.js';
import { removeTempDir } from '../../../test/temp-dir.js';
import { REVIEW_DECISIONS } from '../../../test/review-decisions.js';

const { spawnHook } = vi.hoisted(() => ({ spawnHook: vi.fn(() => ({ on: vi.fn(), unref: vi.fn() })) }));
vi.mock('node:child_process', async importOriginal => ({ ...await importOriginal<typeof import('node:child_process')>(), spawn: spawnHook }));

let home: string;
const key = 'review:acme/web#7';
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'lobstah-review-notify-'));
  process.env.LOBSTAH_HOME = home;
  ensureLayout();
  fs.writeFileSync(path.join(home, 'config.toml'), '[reviews]\nenabled = true\n[hooks.notify]\ncommand = "notify-codeclaw"\n');
  observeReviewRequest({ pr: { owner: 'acme', repo: 'web', number: 7, url: 'https://github.com/acme/web/pull/7', title: 'Release', author: 'dana', headSha: 'aaa' }, round: { id: 'r1', requestedAt: '2026-12-10T09:00:00Z', requestedBy: 'chris' } });
  spawnHook.mockClear();
});
afterEach(() => { removeTempDir(home); delete process.env.LOBSTAH_HOME; });

it.each(['draft-ready', 'needs-you', 'needs-decision', 'published'] as const)('spawns the shared notify hook with the %s environment', kind => {
  const postedUrl = 'https://github.com/acme/web/pull/7#pullrequestreview-99';
  notifyReview(key, { kind, at: '2026-12-10T09:10:00Z', text: 'Review notice' }, kind === 'published' ? 'published' : 'review', {}, kind === 'published' ? postedUrl : undefined, kind === 'needs-decision' ? REVIEW_DECISIONS : undefined);
  expect(spawnHook).toHaveBeenCalledTimes(1);
  expect(spawnHook).toHaveBeenCalledWith('notify-codeclaw', expect.objectContaining({ shell: true, detached: true, stdio: 'ignore', env: expect.objectContaining({ LOBSTAH_KEY: key, LOBSTAH_PR_URL: 'https://github.com/acme/web/pull/7', LOBSTAH_VERB: kind, LOBSTAH_PR_AUTHOR: 'dana', LOBSTAH_REQUESTED_BY: 'chris' }) }));
  const options = spawnHook.mock.calls[0] as unknown as [string, { env: Record<string, string> }];
  expect(options[1].env.LOBSTAH_GLASS_URL).toContain('/#review-');
  expect(options[1].env.LOBSTAH_URL).toBe(kind === 'published' ? postedUrl : options[1].env.LOBSTAH_GLASS_URL);
  if (kind === 'needs-decision') expect(JSON.parse(options[1].env.LOBSTAH_DECISIONS!)).toHaveLength(2);
});

it('does not spawn a disabled review event', () => {
  fs.writeFileSync(path.join(home, 'config.toml'), 'attentionKinds = ["published"]\n[reviews]\nenabled = true\n[hooks.notify]\ncommand = "notify-codeclaw"\n');
  notifyReview(key, { kind: 'needs-decision', at: '2026-12-10T09:10:00Z', text: 'Question' }, 'review', {}, undefined, REVIEW_DECISIONS);
  expect(spawnHook).not.toHaveBeenCalled();
});
