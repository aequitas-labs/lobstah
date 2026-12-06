import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeAll, expect, it } from 'vitest';
import type { GlassSnapshot, ThreadView } from '@lobstah/core';
import { GLASS_PAGE } from '../src/glass-page.generated.js';
import { loadGlass } from './glass-dom.js';
import type { GlassDom } from './glass-dom.js';
import { NOW, emptyFleet } from './fixtures/glass-snapshots.js';

type PostAnswer = { status: number; body: unknown };

const CREATED = 'feedface-1234-4000-8000-abcdef012345';
const AT = new Date(NOW).toISOString();
const WORDS = 'Where should Helm go?';
const UNAVAILABLE = /unavailable|could not be loaded/;

let directWritesPage = '';
beforeAll(async () => {
  const result = await build({
    entryPoints: [fileURLToPath(new URL('./fixtures/glass-direct-writes-entry.ts', import.meta.url))],
    bundle: true,
    write: false,
    format: 'iife',
    platform: 'browser',
    target: 'es2020',
    loader: { '.png': 'dataurl', '.webp': 'dataurl' },
    logLevel: 'silent',
  });
  const script = result.outputFiles[0]!.text.replace(/<\/(script)/gi, '<\\/$1');
  const at = GLASS_PAGE.indexOf('<script>');
  const end = GLASS_PAGE.indexOf('</script>', at);
  directWritesPage = GLASS_PAGE.slice(0, at) + '<script>' + script + GLASS_PAGE.slice(end);
});

const pages: GlassDom[] = [];
afterEach(async () => {
  await Promise.all(pages.map((g) => g.close()));
  pages.length = 0;
});

function fleet(): GlassSnapshot {
  const d = emptyFleet();
  d.focusToken = 'tok';
  d.threads = [];
  d.answerLimits = { maxBytes: 1024, maxFiles: 8, textMax: 20000, extensions: ['.png', '.txt'] };
  return d;
}

const created = (): ThreadView => ({
  id: CREATED,
  grounds: 'home',
  kind: 'thread',
  title: WORDS,
  state: 'open',
  roundCount: 1,
  updatedAt: AT,
  waitingForHelm: true,
  text: WORDS,
  attachments: [],
  notes: { decided: [], open: [] },
  rounds: [{ at: AT, entries: [{ by: 'person', via: 'glass', text: WORDS, attachments: [] }] }],
  createdAt: AT,
  lastPersonAt: AT,
  cards: [],
});

async function directWritesGlass(answerStart: () => PostAnswer | Promise<PostAnswer>): Promise<GlassDom> {
  const g = await loadGlass(directWritesPage, fleet(), {
    now: NOW,
    hash: '#helm',
    get: (url) => (url.startsWith('/threads/') ? { status: 404, body: { error: 'not found' } } : undefined),
    post: (_url, req) => (JSON.parse(req.body).kind === 'thread-start' ? answerStart() : { status: 404, body: {} }),
  });
  pages.push(g);
  return g;
}

async function sendNewMessage(g: GlassDom): Promise<void> {
  (g.$('.message-fab') as HTMLElement).click();
  await g.settle();
  const input = g.$('textarea[aria-label="Your message"]') as HTMLTextAreaElement;
  input.value = WORDS;
  input.dispatchEvent(new g.window.Event('input', { bubbles: true }));
  await g.settle();
  (g.$('.dsend') as HTMLElement).click();
  await g.settle();
}

it('shows a new message as sending while its conversation is created, then the created conversation, never as unavailable', async () => {
  let answer: (a: PostAnswer) => void = () => {};
  const g = await directWritesGlass(() => new Promise<PostAnswer>((done) => (answer = done)));
  await sendNewMessage(g);
  expect(g.$('.dialog-scrim')).toBeNull();
  expect(g.$('.tsheet .pending-msg .thread-meta')?.textContent).toBe('You · Sending');
  expect(g.$('.tsheet .pending-msg .thread-text')?.textContent).toBe(WORDS);
  await g.settle();
  expect(g.$('.tsheet')?.textContent).not.toMatch(UNAVAILABLE);
  expect(g.$('.tsheet [role="status"]')).toBeNull();
  expect(g.$('.toast-content')).toBeNull();

  answer({ status: 200, body: { ok: true, item: created() } });
  await g.settle();
  expect(g.window.location.hash).toBe(`#thread/${CREATED}`);
  expect(g.$('.pending-msg')).toBeNull();
  expect(g.$$('.tsheet .thread-msg.from-person .thread-text').map((el) => el.textContent)).toEqual([WORDS]);
  expect(g.$('.tsheet')?.textContent).not.toMatch(UNAVAILABLE);
});

it('returns a new message that fails to its draft with a way to send it again', async () => {
  let tries = 0;
  const g = await directWritesGlass(() =>
    ++tries === 1 ? { status: 503, body: { ok: false, reason: 'The boat did not answer. Try again.' } } : { status: 200, body: { ok: true, item: created() } },
  );
  await sendNewMessage(g);
  expect(g.$('.tsheet')).toBeNull();
  expect(g.$('.toast-action .toast-open')?.textContent).toBe("Your message to the helm didn't go through. Open it to try again.");
  (g.$('.toast-action .toast-open') as HTMLElement).click();
  await g.settle();
  expect((g.$('textarea[aria-label="Your message"]') as HTMLTextAreaElement).value).toBe(WORDS);
  expect(g.$('[role="dialog"] .derr')?.textContent).toBe('The boat did not answer. Try again.');
  (g.$('[role="dialog"] .dsend') as HTMLElement).click();
  await g.settle();
  expect(g.posts().filter((p) => JSON.parse(p.body).kind === 'thread-start')).toHaveLength(2);
  expect(g.window.location.hash).toBe(`#thread/${CREATED}`);
  expect(g.$$('.tsheet .thread-msg.from-person .thread-text').map((el) => el.textContent)).toEqual([WORDS]);
});
