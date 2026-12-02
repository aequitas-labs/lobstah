import * as fs from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import type { GlassSnapshot, TendAttention } from '@lobstah/core';
import { GLASS_PAGE } from '../src/glass-page.generated.js';
import { lobItems } from '../../../packages/glass-ui/src/glass-lobs.js';
import { loadGlass } from './glass-dom.js';
import type { GlassDom, GlassDomOptions } from './glass-dom.js';
import { NOW, ago, emptyFleet, everyAttentionFleet } from './fixtures/glass-snapshots.js';

/**
 * The deck's decisions: a full-row card per framed decision (title, detail
 * as markdown, dispatch and repo, age, options, text box, attach control),
 * a plain card per raw question, one Send per card, the answered state, and
 * the `#decision/<key>` link the pet and the lobs open.
 */

const KEY = 'decision:0a1b2c3d';
const Q = 'work:bbbbbbbb-0000-4000-8000-000000000002';
/** The id the page gives each answer it sends (submissions.ts). */
const SUBMISSION = expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
const DISPATCH = 'aaaaaaaa-0000-4000-8000-000000000001';

function fleet(): GlassSnapshot {
  const d = emptyFleet();
  d.focusToken = 'tok';
  const decision: TendAttention = {
    kind: 'decision',
    key: KEY,
    stateHash: 'h1',
    id: DISPATCH,
    lane: 'work',
    verb: 'decision',
    ageSecs: 120,
    at: ago(2 * 60_000),
    standingSince: ago(2 * 60_000),
    note: 'Which schema should the tray use?',
    repo: 'web',
  };
  const question: TendAttention = {
    kind: 'question',
    key: Q,
    stateHash: 'h2',
    id: Q.slice(5),
    lane: 'work',
    verb: 'needs-decision',
    ageSecs: 600,
    at: ago(10 * 60_000),
    note: 'which port should the api bind?',
    repo: 'api',
  };
  d.attention = [question, decision];
  d.decisions = [
    {
      key: KEY,
      title: 'Which schema should the tray use?',
      detail: '# Context\n\nThe tray **fits** v2.\n\n![tray](tray.png)\n',
      options: ['v1', 'v2'],
      attachments: [
        { name: 'tray.png', path: '/home/.lobstah/decisions/0a1b2c3d/attachments/tray.png', bytes: 12, type: 'image/png' },
        { name: 'notes.txt', path: '/home/.lobstah/decisions/0a1b2c3d/attachments/notes.txt', bytes: 3, type: 'text/plain' },
      ],
      dispatch: DISPATCH,
      lane: 'work',
      repo: 'web',
      askedBy: 'helm',
      askedAt: ago(2 * 60_000),
      stateHash: 'h1',
    },
  ];
  d.answerLimits = { maxBytes: 1024, maxFiles: 8, textMax: 20_000, extensions: ['.png', '.txt'] };
  return d;
}

let open: GlassDom[] = [];
afterEach(async () => {
  await Promise.all(open.map((g) => g.close()));
  open = [];
});
async function page(d: GlassSnapshot, opts: Partial<GlassDomOptions> = {}): Promise<GlassDom> {
  const g = await loadGlass(GLASS_PAGE, d, { now: NOW, ...opts });
  open.push(g);
  return g;
}
const text = (el: Element | null | undefined) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
const click = async (g: GlassDom, el: Element | null | undefined) => {
  expect(el).toBeTruthy();
  (el as HTMLElement).click();
  await g.settle();
};
/** The decision modal, when it shows `key`. */
const card = (g: GlassDom, key: string) => g.$$('.dmodal').find((c) => c.getAttribute('data-decision') === key);
/** The deck's row for `key`. */
const row = (g: GlassDom, key: string) => g.$$('#deck .drow').find((c) => c.getAttribute('data-decision') === key);
/** Open the decision modal at `key` from its row. */
const show = async (g: GlassDom, key: string) => {
  if (!row(g, key)) await g.go('#deck');
  await click(g, row(g, key)!.querySelector('.dopen'));
  expect(card(g, key)).toBeTruthy();
};
/** The answers the page posted (not its view records). */
const answers = (g: GlassDom) => g.posts().filter((p) => (JSON.parse(p.body) as { kind: string }).kind === 'decision-answer');
const views = (g: GlassDom) => g.posts().filter((p) => (JSON.parse(p.body) as { kind: string }).kind === 'decision-viewed').map((p) => (JSON.parse(p.body) as { payload: { key: string } }).payload.key);
const key = async (g: GlassDom, k: string, target?: Element | null) => {
  const W = g.window as unknown as { KeyboardEvent: typeof KeyboardEvent };
  (target ?? g.document).dispatchEvent(new W.KeyboardEvent('keydown', { key: k, bubbles: true }));
  await g.settle();
};
const type = async (g: GlassDom, box: Element, value: string) => {
  (box as HTMLTextAreaElement).value = value;
  box.dispatchEvent(new (g.window as unknown as { Event: typeof Event }).Event('input'));
  await g.settle();
};
const ok = () => ({ status: 201, body: { ok: true, id: 'r1' } });

describe('glass: the decisions list', () => {
  it('embeds report and PR cards in reference order and keeps the decision draft across report visits', async () => {
    const d = fleet();
    const sample = everyAttentionFleet();
    const report = sample.reports[1]!;
    const pr = sample.prs[0]!;
    d.reports = [report];
    d.prs = [pr];
    d.decisions[0]!.references = [{ kind: 'report', key: report.key }, { kind: 'pr', key: pr.key }];
    const base = '/report/' + encodeURIComponent(report.key);
    const g = await page(d, { post: ok, files: { [base + '/meta']: JSON.stringify(report), [base]: '# Findings\n\nRead this before deciding' } });
    await g.go('#decision/' + encodeURIComponent(KEY));
    const box = g.$('.dmodal textarea')!;
    await type(g, box, 'Keep this draft');
    expect(text(g.$('.decision-embeds'))).toContain(report.title);
    expect(text(g.$('.decision-embeds'))).toContain(pr.title);
    await click(g, g.$('.decision-embeds .report-card'));
    expect(g.$('.dmodal')).toBeNull();
    expect(g.$('.rsheet')).toBeTruthy();
    await click(g, g.$('.rsheet .rback'));
    await new Promise((resolve) => setTimeout(resolve, 20));
    await g.settle();
    expect((g.$('.dmodal textarea') as HTMLTextAreaElement).value).toBe('Keep this draft');
    await click(g, g.$('.decision-embeds .prcard'));
    expect(g.$('.dmodal')).toBeNull();
    g.window.history.back();
    await new Promise((resolve) => setTimeout(resolve, 20));
    await g.settle();
    expect((g.$('.dmodal textarea') as HTMLTextAreaElement).value).toBe('Keep this draft');
    expect(answers(g)).toHaveLength(0);
  });

  it("tags a --pr card with its PR, linking to that PR's own card", async () => {
    const d = fleet();
    const pr = everyAttentionFleet().prs[0]!;
    d.prs = [pr];
    d.decisions[0]!.references = [{ kind: 'report', key: 'missing-report' }, { kind: 'pr', key: pr.key }];
    const g = await page(d, { post: ok });
    await g.go('#decision/' + encodeURIComponent(KEY));
    const tags = g.$$('.dmodal .dtop .dprtag');
    expect(tags.map(text)).toEqual([pr.key.replace(/^pr:/, '')]);
    expect(tags[0]!.getAttribute('href')).toBe('#pr/' + encodeURIComponent(pr.key));
    // The card keeps every answer control.
    expect([...g.$$('.dmodal .doptions .dopt .dlabel')].map(text)).toEqual(['v1', 'v2']);
    expect(g.$('.dmodal textarea')).toBeTruthy();
    await click(g, tags[0]);
    expect(g.$('.dmodal')).toBeNull();
    expect(g.window.location.hash).toBe('#pr/' + encodeURIComponent(pr.key));
    expect(g.$('.detail-frame')).toBeTruthy();
    expect(answers(g)).toHaveLength(0);
  });

  it('shows no PR tag on a card asked without --pr', async () => {
    const g = await page(fleet());
    await g.go('#decision/' + encodeURIComponent(KEY));
    expect(g.$('.dmodal .dprtag')).toBeNull();
  });

  it('keeps the answer controls when a reference is unavailable', async () => {
    const d = fleet();
    d.decisions[0]!.references = [{ kind: 'report', key: 'missing-report' }, { kind: 'pr', key: 'pr:acme/web#9999' }];
    const g = await page(d);
    await g.go('#decision/' + encodeURIComponent(KEY));
    expect(text(g.$('.decision-embeds'))).toContain('Report unavailable');
    expect(text(g.$('.decision-embeds'))).toContain('PR unavailable');
    expect(g.$('.dmodal textarea')).toBeTruthy();
    expect(g.$('.dmodal .dsend')).toBeTruthy();
    expect(answers(g)).toHaveLength(0);
  });

  it('the decisions section comes first: one compact row per open decision, newest first, no answering in the list', async () => {
    const g = await page(fleet());
    const first = g.$('#deck .deckgrid > section')!;
    expect(first.className).toBe('decisions');
    expect(g.$$('#deck .dlist > .drow').map((c) => c.getAttribute('data-decision'))).toEqual([KEY, Q]);
    const r = row(g, KEY)!;
    expect(text(r.querySelector('.dtitle'))).toBe('Which schema should the tray use?');
    // The row is the question, then its repo and age, all one button that opens it; the highlight says unread, no word does.
    expect(text(r.querySelector('.dopen .dmeta'))).toBe('web · 2m ago');
    expect(r.querySelectorAll('button')).toHaveLength(1);
    expect(r.querySelector('.dstate')).toBeNull();
    expect(r.className).toContain('unread');
    expect(text(row(g, Q)!.querySelector('.badge'))).toBe('needs-decision');
    expect(g.$('#deck textarea')).toBeNull();
    expect(g.$('#deck .dsend')).toBeNull();
  });

  it('a decision viewed before is read; the unread count is on the heading and the deck tab', async () => {
    const d = fleet();
    d.decisions[0]!.viewedAt = ago(60_000);
    const g = await page(d);
    expect(row(g, KEY)!.className).toContain('read');
    expect(row(g, KEY)!.className).not.toContain('unread');
    expect(row(g, Q)!.className).toContain('unread');
    expect(text(g.$('#deck .decisions h2 .dbadge'))).toBe('1');
    const badge = g.$('#tabs a[data-tab="deck"] .dbadge')!;
    expect(text(badge)).toBe('1');
    expect(badge.getAttribute('aria-label')).toBe('1 new decision');
  });

  it('an empty fleet says none, with no badge and no alert', async () => {
    const g = await page(emptyFleet());
    expect(text(g.$('#deck .decisions .empty'))).toBe('none');
    expect(g.$('.dbadge')).toBeNull();
    expect(g.$('.dalert')).toBeNull();
  });
});

describe('glass: the decision modal', () => {
  it.each(['Allow once', 'Allow always', 'No'])('permission cards show only buttons and send %s explicitly', async (option) => {
    const d = fleet();
    d.decisions[0] = {
      ...d.decisions[0]!,
      title: 'Allow: ume push',
      detail: '```\nume push plan.html --project demo --gate plan\n```',
      options: ['Allow once', 'Allow always', 'No'],
      optionNotes: { 'Allow always': 'ume push … (any arguments) for Codex traps' },
      permission: true,
      attachments: [],
    };
    const g = await page(d, { post: ok });
    await show(g, KEY);
    const c = card(g, KEY)!;
    expect(text(c.querySelector('.mdpage'))).toContain('ume push plan.html --project demo --gate plan');
    expect(text(c.querySelector('.dnote'))).toContain('ume push … (any arguments) for Codex traps');
    expect([...c.querySelectorAll('.dopt .dlabel')].map(text)).toEqual(['Allow once', 'Allow always', 'No']);
    expect(c.querySelector('textarea, input, .dattach, .dsend')).toBeNull();
    expect(text(c.querySelector('.dlegend'))).not.toContain('write');
    await key(g, '4', c);
    expect(answers(g)).toEqual([]);
    await click(g, [...c.querySelectorAll('.dopt')].find((b) => text(b.querySelector('.dlabel')) === option));
    expect(JSON.parse(answers(g)[0]!.body)).toEqual({ kind: 'decision-answer', payload: { key: KEY, option, files: [], submission: SUBMISSION } });
  });

  it('opening an already-read card still sends a guarded view so it can stop the pet', async () => {
    const d = fleet();
    d.decisions[0]!.viewedAt = ago(60_000);
    const g = await page(d, { post: ok });
    await show(g, KEY);
    expect(views(g)).toEqual([KEY]);
    expect(g.posts()[0]!.headers['x-lobstah-token']).toBe('tok');
    expect(card(g, KEY)).toBeTruthy();
    expect(answers(g)).toEqual([]);
  });

  it('a new question state in the open modal is viewed again', async () => {
    const d = fleet();
    const g = await page(d, { post: ok });
    await show(g, Q);
    expect(views(g)).toEqual([Q]);
    d.attention = d.attention.map((a) => a.key === Q ? { ...a, stateHash: 'new-state', at: ago(1000), note: 'which port now?' } : a);
    g.serve(d);
    await g.poll();
    expect(views(g)).toEqual([Q, Q]);
    expect(card(g, Q)!.textContent).toContain('which port now?');
  });

  it('a row opens the full decision: detail, files, options, text, attach, Send, its position; viewing records it once and answers nothing', async () => {
    const g = await page(fleet(), { post: ok });
    await show(g, KEY);
    const c = card(g, KEY)!;
    expect(c.getAttribute('role')).toBe('dialog');
    expect(c.getAttribute('aria-modal')).toBe('true');
    expect(text(g.$('#' + c.getAttribute('aria-labelledby')!))).toBe('Which schema should the tray use?');
    expect(text(c.querySelector('.dtitle'))).toBe('Which schema should the tray use?');
    expect(text(c.querySelector('.dmeta'))).toBe('aaaaaaaa · web · 2m ago');
    const md = c.querySelector('.mdpage')!;
    expect(text(md.querySelector('h1'))).toBe('Context');
    expect(md.querySelector('img')!.getAttribute('src')).toBe(`/decision/${encodeURIComponent(KEY)}/files/tray.png`);
    expect([...c.querySelectorAll('.dfiles .dfile-name')].map(text)).toEqual(['tray.png', 'notes.txt']);
    expect([...c.querySelectorAll('.doptions .dopt .dlabel')].map(text)).toEqual(['v1', 'v2']);
    expect((c.querySelector('textarea.danswer') as HTMLTextAreaElement).value).toBe('');
    expect(c.querySelector('.dattach input[type="file"]')!.getAttribute('accept')).toBe('.png,.txt');
    // Attach and Send are icon buttons: each names itself to a screen reader and in its tooltip.
    expect(['aria-label', 'title'].map((a) => c.querySelector('.dsend')!.getAttribute(a))).toEqual(['Send', 'Send']);
    expect(c.querySelector('.dattach input')!.getAttribute('aria-label')).toBe('Attach');
    expect(c.querySelector('.dattach')!.getAttribute('title')).toBe('Attach images or files');
    // Oldest first: the question (10m), then this decision (2m).
    expect(text(c.querySelector('.dpos'))).toBe('2 of 2');
    expect(views(g)).toEqual([KEY]);
    expect(answers(g)).toEqual([]);
    expect(row(g, KEY)!.className).not.toContain('unread');
    // Closing and opening again records nothing more.
    await key(g, 'Escape');
    expect(card(g, KEY)).toBeUndefined();
    await show(g, KEY);
    expect(views(g)).toEqual([KEY]);
  });

  it("each attachment row links its file: text and Markdown preview in the card on a click, an image's preview starts open, anything else downloads", async () => {
    const d = fleet();
    const dir = '/home/.lobstah/decisions/0a1b2c3d/attachments/';
    const attachment = (name: string, type: string, bytes = 40) => ({ name, path: dir + name, bytes, type });
    d.decisions[0]!.attachments = [
      attachment('tray.png', 'image/png'),
      attachment('reply-draft.md', 'text/plain'),
      attachment('notes.txt', 'text/plain'),
      attachment('build.zip', 'application/octet-stream'),
      attachment('huge.log', 'text/plain', 2 * 1024 * 1024),
      attachment('gone.md', 'text/plain'),
    ];
    const files = `/decision/${encodeURIComponent(KEY)}/files/`;
    const g = await page(d, {
      post: ok,
      files: {
        [files + 'reply-draft.md']: '# Reply\n\nThanks **so much**.\n\nSee <script>alert(1)</script> here.\n',
        [files + 'notes.txt']: 'line one\n<b>two</b>',
      },
    });
    await g.go('#decision/' + encodeURIComponent(KEY));
    const fileRow = (name: string) => [...card(g, KEY)!.querySelectorAll('.dfiles .dfile')].find((r) => text(r.querySelector('.dfile-name')) === name)!;
    const link = (name: string) => fileRow(name).querySelector('a.dfile-name')!;
    expect([...card(g, KEY)!.querySelectorAll('.dfiles .dfile-name')].map(text)).toEqual(['tray.png', 'reply-draft.md', 'notes.txt', 'build.zip', 'huge.log', 'gone.md']);
    for (const name of ['tray.png', 'reply-draft.md', 'notes.txt', 'build.zip', 'huge.log']) expect(link(name).getAttribute('href')).toBe(files + name);
    // Name, type and size lead the row; the local path is the secondary line.
    expect(text(fileRow('reply-draft.md'))).toContain('reply-draft.md · text/plain · 40 bytes');
    expect(text(fileRow('reply-draft.md').querySelector('.dfile-path'))).toBe(dir + 'reply-draft.md');

    // An image shows its preview from the start.
    expect(fileRow('tray.png').querySelector('.dfile-preview .dimg img')!.getAttribute('src')).toBe(files + 'tray.png');

    // Markdown opens in the card, rendered safely: raw HTML stays text.
    expect(link('reply-draft.md').getAttribute('download')).toBeNull();
    expect(link('reply-draft.md').getAttribute('aria-expanded')).toBe('false');
    expect(fileRow('reply-draft.md').querySelector('.dfile-preview')).toBeNull();
    await click(g, link('reply-draft.md'));
    const md = fileRow('reply-draft.md').querySelector('.dfile-preview .mdpage')!;
    expect(text(md.querySelector('h1'))).toBe('Reply');
    expect(text(md.querySelector('strong'))).toBe('so much');
    expect(md.querySelector('script')).toBeNull();
    expect(text(md)).toContain('<script>alert(1)</script>');
    expect(link('reply-draft.md').getAttribute('aria-expanded')).toBe('true');
    // A second click closes it.
    await click(g, link('reply-draft.md'));
    expect(fileRow('reply-draft.md').querySelector('.dfile-preview')).toBeNull();

    // Plain text opens as written.
    await click(g, link('notes.txt'));
    const pre = fileRow('notes.txt').querySelector('.dfile-preview pre.dfile-text')!;
    expect(pre.textContent).toBe('line one\n<b>two</b>');
    expect(pre.querySelector('b')).toBeNull();

    // Anything the card cannot preview downloads, and so does text over the preview limit.
    expect(link('build.zip').getAttribute('download')).toBe('build.zip');
    expect(link('huge.log').getAttribute('download')).toBe('huge.log');

    // A file the glass cannot read says so in the card.
    await click(g, link('gone.md'));
    expect(text(fileRow('gone.md').querySelector('.dfile-preview'))).toBe("Couldn't open this file. Try again, or open it in a new tab.");

    // Opening files neither closes nor answers the card.
    expect(card(g, KEY)).toBeTruthy();
    expect(answers(g)).toEqual([]);
  });

  it('previous and next step oldest first, with buttons and arrow keys; arrows in the text box stay there; nothing is sent', async () => {
    const g = await page(fleet(), { post: ok });
    await show(g, Q);
    expect(text(card(g, Q)!.querySelector('.dpos'))).toBe('1 of 2');
    expect((card(g, Q)!.querySelector('.dprev') as HTMLButtonElement).disabled).toBe(true);
    await click(g, card(g, Q)!.querySelector('.dnext'));
    expect(text(card(g, KEY)!.querySelector('.dpos'))).toBe('2 of 2');
    expect((card(g, KEY)!.querySelector('.dnext') as HTMLButtonElement).disabled).toBe(true);
    await key(g, 'ArrowLeft');
    expect(card(g, Q)).toBeTruthy();
    await key(g, 'ArrowRight');
    expect(card(g, KEY)).toBeTruthy();
    await key(g, 'ArrowRight'); // the last one: it stays
    expect(card(g, KEY)).toBeTruthy();
    const box = card(g, KEY)!.querySelector('textarea')!;
    await type(g, box, 'half an answer');
    await key(g, 'ArrowLeft', box);
    expect(card(g, KEY)).toBeTruthy();
    expect(answers(g)).toEqual([]);
    expect(views(g)).toEqual([Q, KEY]);
    // The typed text stays with its decision while the modal moves.
    await click(g, card(g, KEY)!.querySelector('.dprev'));
    await click(g, card(g, Q)!.querySelector('.dnext'));
    expect((card(g, KEY)!.querySelector('textarea') as HTMLTextAreaElement).value).toBe('half an answer');
  });

  it('a sent answer loads the next open decision; after the last, the all-answered state closes on the next click', async () => {
    const d = fleet();
    const g = await page(d, { post: ok });
    await show(g, Q);
    await type(g, card(g, Q)!.querySelector('textarea')!, '8080');
    await click(g, card(g, Q)!.querySelector('.dsend'));
    expect(JSON.parse(answers(g)[0]!.body)).toEqual({ kind: 'decision-answer', payload: { key: Q, text: '8080', files: [], submission: SUBMISSION } });
    // The next open one loads; the answered one left the order.
    expect(card(g, KEY)).toBeTruthy();
    expect(text(card(g, KEY)!.querySelector('.dpos'))).toBe('1 of 1');
    expect(row(g, Q)!.className).toContain('answered');
    expect(text(row(g, Q)!.querySelector('.dsent'))).toBe('sent');
    await click(g, [...card(g, KEY)!.querySelectorAll('.dopt')].find((b) => text(b.querySelector('.dlabel')) === 'v2'));
    await click(g, card(g, KEY)!.querySelector('.dsend'));
    expect(JSON.parse(answers(g)[1]!.body)).toEqual({ kind: 'decision-answer', payload: { key: KEY, option: 'v2', files: [], submission: SUBMISSION } });
    const done = g.$('.dmodal .ddone')!;
    expect(text(done)).toContain('All decisions answered');
    await click(g, done);
    expect(g.$('.dmodal')).toBeNull();
    // The next snapshot no longer carries them.
    d.attention = [];
    d.decisions = [];
    g.serve(d);
    await g.poll();
    expect(g.$$('#deck .drow')).toEqual([]);
  });

  it('keeps the queue slot after local answers and live removals from the deck or a deep link', async () => {
    const keys = ['decision:queue-a', 'decision:queue-b', 'decision:queue-c', 'decision:queue-d'];
    for (const entry of ['deck', 'deep link']) for (const removal of ['answer', 'live update']) {
      const d = fleet();
      const attention = d.attention.find((item) => item.kind === 'decision')!;
      const decision = d.decisions[0]!;
      d.attention = keys.map((key, index) => ({ ...attention, key, at: ago((4 - index) * 60_000) })).reverse();
      d.decisions = keys.map((key, index) => ({ ...decision, key, title: `Queue ${index}`, askedAt: ago((4 - index) * 60_000), detail: '', attachments: [] })).reverse();
      const g = await page(d, { hash: entry === 'deep link' ? `#decision/${encodeURIComponent(keys[1]!)}` : '#deck', post: ok });
      if (entry === 'deck') await show(g, keys[1]!);
      const remove = async (closed: string, selected: string | null, position?: string) => {
        const expectSelection = () => {
          if (selected) {
            expect(g.$('.dmodal')?.getAttribute('data-decision'), `${entry}, ${removal}: ${closed}`).toBe(selected);
            expect(text(g.$('.dmodal .dpos'))).toBe(position);
          } else expect(text(g.$('.dmodal .ddone'))).toContain('All decisions answered');
        };
        if (removal === 'answer') {
          await type(g, card(g, closed)!.querySelector('textarea')!, 'Done');
          await click(g, card(g, closed)!.querySelector('.dsend'));
          expectSelection(); // Advance before the server's next snapshot arrives.
        }
        d.attention = d.attention.filter((item) => item.key !== closed);
        d.decisions = d.decisions.filter((item) => item.key !== closed);
        g.serve(d); await g.poll();
        expectSelection();
      };
      await remove(keys[1]!, keys[2]!, '2 of 3'); // Middle: the next card takes the same slot.
      await key(g, 'ArrowRight');
      expect(card(g, keys[3]!)).toBeTruthy();
      await remove(keys[3]!, keys[2]!, '2 of 2'); // Last: keep the new last, never wrap to the first.
      await key(g, 'ArrowLeft');
      await remove(keys[0]!, keys[2]!, '1 of 1');
      await remove(keys[2]!, null); // Only: keep the existing empty state.
    }
  });

  it("a failed send keeps the decision and the typed text, and shows the server's reason", async () => {
    const g = await page(fleet(), { post: (url, init) => ((JSON.parse(init.body) as { kind: string }).kind === 'decision-answer' ? { status: 404, body: { ok: false, reason: 'no standing decision or question' } } : ok()) });
    await show(g, Q);
    await type(g, card(g, Q)!.querySelector('textarea')!, '8080');
    await click(g, card(g, Q)!.querySelector('.dsend'));
    // The modal moved on when it was sent. A toast names the card and opens it.
    expect(card(g, Q)).toBeUndefined();
    expect(row(g, Q)!.className).not.toContain('answered');
    expect(g.$('.dretry')).toBeNull();
    const toast = g.$('.toast-action .toast-open')!;
    expect(text(toast)).toBe('Your answer to “which port should the api bind?” didn\'t go through. Open it to try again.');
    await click(g, toast);
    expect(g.$('.toast-action')).toBeNull();
    // The card, with its draft and the reason; Send sends it again.
    expect(text(card(g, Q)!.querySelector('.derr'))).toBe('no standing decision or question');
    expect((card(g, Q)!.querySelector('textarea') as HTMLTextAreaElement).value).toBe('8080');
  });

  it('a double click sends one answer; one the helm refuses after it was recorded comes back with its draft through a toast', async () => {
    let status: { state: string; reason?: string } = { state: 'pending' };
    const g = await page(fleet(), {
      post: (_url, init) =>
        (JSON.parse(init.body) as { kind: string }).kind === 'decision-answer' ? { status: 202, body: { ok: true, state: 'pending' } } : ok(),
      get: (url) => (url.startsWith('/api/submissions/') ? { status: 200, body: status } : undefined),
    });
    await show(g, Q);
    await type(g, card(g, Q)!.querySelector('textarea')!, '8080');
    const send = card(g, Q)!.querySelector<HTMLElement>('.dsend')!;
    send.click();
    send.click();
    status = { state: 'failed', reason: 'This question has already been answered.' };
    await g.settle();
    await g.settle();
    expect(answers(g)).toHaveLength(1);
    // Delivery refused it: the toast opens the card, with the reason and the typed text.
    await click(g, g.$('.toast-action .toast-open'));
    expect(text(card(g, Q)!.querySelector('.derr'))).toBe('This question has already been answered.');
    expect((card(g, Q)!.querySelector('textarea') as HTMLTextAreaElement).value).toBe('8080');
    status = { state: 'applied' };
    await click(g, card(g, Q)!.querySelector('.dsend'));
    await g.settle();
    // A refused submission is not resent under its own id: the retry is a new one.
    const ids = answers(g).map((p) => (JSON.parse(p.body) as { payload: { submission: string } }).payload.submission);
    expect(ids).toHaveLength(2);
    expect(ids[1]).not.toBe(ids[0]);
    expect(text(row(g, Q)!.querySelector('.dsent'))).toBe('sent');
  });

  it('an empty answer is not sent', async () => {
    const g = await page(fleet(), { post: ok });
    await show(g, KEY);
    await click(g, card(g, KEY)!.querySelector('.dsend'));
    expect(answers(g)).toEqual([]);
    expect(text(card(g, KEY)!.querySelector('.derr'))).toContain('Choose an option');
  });

  it('a raw question shows its badge and note, the text box and attach control, and no options', async () => {
    const g = await page(fleet(), { post: ok });
    await show(g, Q);
    const c = card(g, Q)!;
    expect(text(c.querySelector('.badge'))).toBe('needs-decision');
    expect(text(c.querySelector('.dtitle'))).toBe('which port should the api bind?');
    expect(c.querySelector('.doptions')).toBeNull();
    expect(c.querySelector('.mdpage')).toBeNull();
    expect(c.querySelector('.dattach input[type="file"]')).toBeTruthy();
  });

  it('Tab stays inside the modal; closing gives focus back', async () => {
    const g = await page(fleet(), { post: ok });
    await g.go('#deck');
    const opener = row(g, KEY)!.querySelector('.dopen') as HTMLElement;
    opener.focus();
    await click(g, opener);
    const c = card(g, KEY)!;
    expect(g.document.activeElement).toBe(c);
    const focusables = [...c.querySelectorAll('button:not([disabled]), textarea, input')] as HTMLElement[];
    const W = g.window as unknown as { KeyboardEvent: typeof KeyboardEvent };
    const tab = new W.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
    focusables.at(-1)!.focus();
    c.dispatchEvent(tab);
    await g.settle();
    expect(tab.defaultPrevented).toBe(true);
    expect(g.document.activeElement).toBe(focusables[0]);
    await key(g, 'Escape');
    expect(g.document.activeElement).toBe(opener);
  });

  it('#decision/<key> opens the deck, marks that row, and opens it in the modal', async () => {
    const g = await page(fleet(), { hash: `#decision/${encodeURIComponent(KEY)}`, post: ok });
    expect(g.$('.tabpage.on')!.id).toBe('page-deck');
    expect(row(g, KEY)!.className).toContain('focus');
    expect(row(g, Q)!.className).not.toContain('focus');
    expect(card(g, KEY)).toBeTruthy();
  });

  it('a decision lob opens its decision over the selected tab', async () => {
    const g = await page(fleet(), { hash: '#prs', post: ok });
    const lob = g.$$('#lobs a.lob').find((l) => l.getAttribute('href') === `#decision/${encodeURIComponent(KEY)}`)!;
    expect(lob).toBeTruthy();
    await click(g, lob);
    expect(g.$('.tabpage.on')!.id).toBe('page-prs');
    expect(card(g, KEY)).toBeTruthy();
    expect(g.$('#overlay')!.className).not.toBe('open');
  });

  it('a lob click acknowledges the item it walked, as a pet click does', async () => {
    const d = fleet();
    const g = await page(d, { hash: '#prs', post: ok });
    await click(g, g.$$('#lobs a.lob').find((l) => l.getAttribute('href') === `#decision/${encodeURIComponent(KEY)}`));
    const acks = g.posts().map((p) => JSON.parse(p.body) as { kind: string; payload: unknown }).filter((p) => p.kind === 'attention-ack');
    const shown = d.attention.find((a) => a.key === KEY)!;
    expect(acks).toEqual([{ kind: 'attention-ack', payload: { items: [{ key: KEY, stateHash: shown.stateHash }] } }]);
  });
});

describe('glass: decision hotkeys', () => {
  type KeyOpts = { key: string; metaKey?: boolean; ctrlKey?: boolean; altKey?: boolean; shiftKey?: boolean; isComposing?: boolean };
  const press = async (g: GlassDom, opts: KeyOpts, target?: Element | null) => {
    const W = g.window as unknown as { KeyboardEvent: typeof KeyboardEvent };
    const ev = new W.KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...opts });
    (target ?? g.document.activeElement ?? g.document.body).dispatchEvent(ev);
    await g.settle();
    return ev;
  };
  const shown = (g: GlassDom) => g.$('.dmodal')?.getAttribute('data-decision');

  it('d opens the decision modal at the oldest unread decision, else the oldest open one; with none open it does nothing', async () => {
    const d = fleet();
    // The question (10m) is the oldest; once viewed, d goes to the oldest unread one instead.
    d.attention = d.attention.map((a) => (a.key === Q ? { ...a, viewedAt: ago(60_000) } : a));
    const g = await page(d, { hash: '#prs', post: ok });
    await press(g, { key: 'd' });
    expect(shown(g)).toBe(KEY);
    await key(g, 'Escape');
    // Every one viewed: the oldest open one.
    d.decisions = d.decisions.map((x) => ({ ...x, viewedAt: ago(30_000) }));
    g.serve(d);
    await g.poll();
    await press(g, { key: 'd' });
    expect(shown(g)).toBe(Q);
    // None open: nothing happens.
    const empty = await page(emptyFleet(), { post: ok });
    await press(empty, { key: 'd' });
    expect(empty.$('.dmodal')).toBeNull();
    expect(empty.$('#overlay')!.className).not.toBe('open');
  });

  it('d is ignored while typing in a field, with cmd/ctrl/alt held, during IME composition, and under another modal', async () => {
    const g = await page(everyAttentionFleet(), { post: ok });
    const search = g.$('input[type="search"], .controls input[type="text"], .controls input')!;
    expect(search).toBeTruthy();
    await press(g, { key: 'd' }, search);
    expect(g.$('.dmodal')).toBeNull();
    for (const mod of [{ metaKey: true }, { ctrlKey: true }, { altKey: true }, { isComposing: true }]) {
      const ev = await press(g, { key: 'd', ...mod });
      expect(ev.defaultPrevented).toBe(false);
      expect(g.$('.dmodal')).toBeNull();
    }
    await g.go('#traps');
    await click(g, g.$$('#traps tr.rowhead').find((tr) => text(tr).includes('wt:t1')));
    expect(g.$('#overlay')!.className).toBe('open');
    await press(g, { key: 'd' });
    expect(g.$('.dmodal')).toBeNull();
    expect(g.$('#overlay')!.className).toBe('open');
  });

  it('a number selects that option and focuses it without sending; the next number focuses the text field; hints show 1..N and N+1', async () => {
    const g = await page(fleet(), { post: ok });
    await show(g, KEY);
    const c = card(g, KEY)!;
    expect([...c.querySelectorAll('.dopt .dkey')].map(text)).toEqual(['1', '2']);
    expect([...c.querySelectorAll('.dopt')].map((b) => b.getAttribute('aria-keyshortcuts'))).toEqual(['1', '2']);
    expect(text(c.querySelector('.danswer-wrap .dkey'))).toBe('3');
    expect(c.querySelector('textarea')!.getAttribute('aria-keyshortcuts')).toBe('3');
    expect(text(c.querySelector('.dlegend'))).toContain('Enter on a chosen option sends');
    await press(g, { key: '2' });
    expect(text(card(g, KEY)!.querySelector('.dopt.on .dlabel'))).toBe('v2');
    expect(g.document.activeElement).toBe(card(g, KEY)!.querySelector('.dopt.on'));
    // Pressing it again keeps it chosen: a number selects, it never toggles or sends.
    await press(g, { key: '2' }, g.$('.dmodal'));
    expect(text(card(g, KEY)!.querySelector('.dopt.on .dlabel'))).toBe('v2');
    expect(answers(g)).toEqual([]);
    await press(g, { key: '3' }, g.$('.dmodal'));
    expect(g.document.activeElement).toBe(card(g, KEY)!.querySelector('textarea'));
    // Numbers typed in the text field are text, not keys.
    const box = card(g, KEY)!.querySelector('textarea')!;
    const typed = await press(g, { key: '1' }, box);
    expect(typed.defaultPrevented).toBe(false);
    expect(text(card(g, KEY)!.querySelector('.dopt.on .dlabel'))).toBe('v2');
    expect(answers(g)).toEqual([]);
    // A raw question has no options: 1 is its text field.
    await key(g, 'Escape');
    await key(g, 'Escape');
    await show(g, Q);
    expect(text(card(g, Q)!.querySelector('.danswer-wrap .dkey'))).toBe('1');
    await press(g, { key: '1' }, g.$('.dmodal'));
    expect(g.document.activeElement).toBe(card(g, Q)!.querySelector('textarea'));
  });

  it('Enter on the selected option sends it and the next decision loads; arrows still step; Esc leaves the text field, then closes', async () => {
    const g = await page(fleet(), { post: ok });
    await show(g, KEY);
    // Arrows step as before, and number keys do not change that.
    await press(g, { key: 'ArrowLeft' }, g.$('.dmodal'));
    expect(shown(g)).toBe(Q);
    await press(g, { key: 'ArrowRight' }, g.$('.dmodal'));
    expect(shown(g)).toBe(KEY);
    // Enter with nothing chosen sends nothing.
    await press(g, { key: 'Enter' }, g.$('.dmodal'));
    expect(answers(g)).toEqual([]);
    await press(g, { key: '1' }, g.$('.dmodal'));
    const ev = await press(g, { key: 'Enter' });
    expect(ev.defaultPrevented).toBe(true);
    expect(JSON.parse(answers(g)[0]!.body)).toEqual({ kind: 'decision-answer', payload: { key: KEY, option: 'v1', files: [], submission: SUBMISSION } });
    // The next open one loaded.
    expect(shown(g)).toBe(Q);
    // Esc in the text field leaves it first; the modal stays.
    await press(g, { key: '1' }, g.$('.dmodal'));
    const box = card(g, Q)!.querySelector('textarea')!;
    expect(g.document.activeElement).toBe(box);
    await key(g, 'Escape', box);
    expect(g.document.activeElement).not.toBe(box);
    expect(shown(g)).toBe(Q);
    await key(g, 'Escape');
    expect(g.$('.dmodal')).toBeNull();
  });

  it('more than nine options: keys and hints cover the first nine only, and the text field has no key', async () => {
    const d = fleet();
    const options = Array.from({ length: 11 }, (_, i) => `o${i + 1}`);
    d.decisions = d.decisions.map((x) => ({ ...x, options }));
    const g = await page(d, { post: ok });
    await show(g, KEY);
    const c = card(g, KEY)!;
    expect([...c.querySelectorAll('.dopt .dkey')].map(text)).toEqual(['1', '2', '3', '4', '5', '6', '7', '8', '9']);
    expect(c.querySelector('.danswer-wrap .dkey')).toBeNull();
    expect(c.querySelector('textarea')!.hasAttribute('aria-keyshortcuts')).toBe(false);
    await press(g, { key: '9' }, g.$('.dmodal'));
    expect(text(card(g, KEY)!.querySelector('.dopt.on .dlabel'))).toBe('o9');
    expect(answers(g)).toEqual([]);
  });
});

describe('glass: Ctrl+Enter sends from the answer box', () => {
  type SendKey = { key?: string; ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean; altKey?: boolean; repeat?: boolean };
  /** A keydown in the answer box; returns the event, to see whether the box kept its newline. */
  const press = async (g: GlassDom, key: string, opts: SendKey) => {
    const W = g.window as unknown as { KeyboardEvent: typeof KeyboardEvent };
    const ev = new W.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...opts });
    card(g, key)!.querySelector('textarea')!.dispatchEvent(ev);
    await g.settle();
    return ev;
  };
  /** The page on a Mac or a PC: the platform decides whether ⌘ sends and what the hint says. */
  const on = (platform: 'MacIntel' | 'Win32') => ({
    prepare: (w: unknown) => Object.defineProperty((w as { navigator: object }).navigator, 'platform', { value: platform, configurable: true }),
  });
  const sentTexts = (g: GlassDom) => answers(g).map((p) => (JSON.parse(p.body) as { payload: { text?: string } }).payload.text);

  it('on a PC, Ctrl+Enter sends what Send would, once; ⌘+Enter does nothing; the hint says Ctrl+↵', async () => {
    const g = await page(fleet(), { post: ok, ...on('Win32') });
    await show(g, Q);
    expect(text(card(g, Q)!.querySelector('.dtools .sendhint'))).toBe('Ctrl+↵ to send');
    expect(card(g, Q)!.querySelector('.dsend')!.getAttribute('aria-keyshortcuts')).toBe('Control+Enter');
    await type(g, card(g, Q)!.querySelector('textarea')!, '8080');
    expect((await press(g, Q, { metaKey: true })).defaultPrevented).toBe(false);
    expect(answers(g)).toEqual([]);
    const ev = await press(g, Q, { ctrlKey: true });
    expect(ev.defaultPrevented).toBe(true);
    expect(sentTexts(g)).toEqual(['8080']);
  });

  it('on a Mac, ⌘+Enter sends and so does Ctrl+Enter; the hint says ⌘↵', async () => {
    for (const mod of [{ metaKey: true }, { ctrlKey: true }]) {
      const g = await page(fleet(), { post: ok, ...on('MacIntel') });
      await show(g, Q);
      expect(text(card(g, Q)!.querySelector('.dtools .sendhint'))).toBe('⌘↵ to send');
      await type(g, card(g, Q)!.querySelector('textarea')!, 'port 8080');
      await press(g, Q, mod);
      expect(sentTexts(g)).toEqual(['port 8080']);
    }
  });

  it('plain Enter, Shift+Enter and Alt+Enter keep their newline and send nothing', async () => {
    const g = await page(fleet(), { post: ok, ...on('Win32') });
    await show(g, Q);
    await type(g, card(g, Q)!.querySelector('textarea')!, 'line one');
    for (const opts of [{}, { shiftKey: true }, { altKey: true }, { ctrlKey: true, altKey: true }]) {
      expect((await press(g, Q, opts)).defaultPrevented).toBe(false);
    }
    expect(answers(g)).toEqual([]);
  });

  it('a held key repeats nothing, and a second press while the answer is on its way sends nothing', async () => {
    let release: () => void = () => {};
    const g = await page(fleet(), {
      ...on('Win32'),
      post: (_url, init) =>
        (JSON.parse(init.body) as { kind: string }).kind === 'decision-answer' ? new Promise((done) => (release = () => done(ok()))) : ok(),
    });
    await show(g, Q);
    const box = card(g, Q)!.querySelector('textarea')!;
    await type(g, box, '8080');
    await press(g, Q, { ctrlKey: true, repeat: true });
    expect(answers(g)).toEqual([]);
    const W = g.window as unknown as { KeyboardEvent: typeof KeyboardEvent };
    const enter = () => new W.KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true, cancelable: true });
    // Two presses before the page renders again: the first marks the card answered, so the second sends nothing.
    box.dispatchEvent(enter());
    box.dispatchEvent(enter());
    await g.settle();
    expect(answers(g)).toHaveLength(1);
    // The card reads as answered while the answer is still on its way, and the modal has moved on.
    expect(text(row(g, Q)!.querySelector('.dsent'))).toBe('sent');
    expect(card(g, Q)).toBeUndefined();
    release();
    await g.settle();
    expect(answers(g)).toHaveLength(1);
  });

  it('an empty box gets the same answer as Send: nothing sent, and the same reason', async () => {
    const g = await page(fleet(), { post: ok, ...on('Win32') });
    await show(g, KEY);
    await press(g, KEY, { ctrlKey: true });
    expect(answers(g)).toEqual([]);
    expect(text(card(g, KEY)!.querySelector('.derr'))).toContain('Choose an option');
  });
});

describe('glass: the new-decision alert', () => {
  it('counts the unread decisions on any tab, politely, without taking focus; a click opens the oldest unread', async () => {
    const d = fleet();
    d.decisions[0]!.viewedAt = ago(30_000);
    const g = await page(d, { hash: '#prs', post: ok });
    const live = g.$('.dalert-live')!;
    expect(live.getAttribute('role')).toBe('status');
    expect(live.getAttribute('aria-live')).toBe('polite');
    expect(text(g.$('.dalert .dalert-open'))).toBe('1 1 new decision');
    expect(g.$('.dalert .dcount')!.getAttribute('aria-hidden')).toBe('true');
    expect(g.document.activeElement).toBe(g.document.body);
    await click(g, g.$('.dalert .dalert-open'));
    expect(card(g, Q)).toBeTruthy();
    expect(g.$('.dalert')).toBeNull();
  });

  it.each(['close', 'swipe'])('%s hides it and marks nothing read; a new decision shows it again with the new count', async (method) => {
    const d = fleet();
    const g = await page(d, { hash: '#traps', post: ok });
    expect(text(g.$('.dalert .dalert-open'))).toBe('2 2 new decisions');
    if (method === 'close') await click(g, g.$('.dalert .dx'));
    else {
      const alert = g.$('.dalert')!;
      for (const [type, x] of [['pointerdown', 200], ['pointermove', 100], ['pointerup', 100]] as const) {
        alert.dispatchEvent(new g.window.PointerEvent(type, { bubbles: true, pointerType: 'touch', pointerId: 1, clientX: x, clientY: 10 }) as unknown as Event);
      }
      await g.settle();
    }
    expect(g.$('.dalert')).toBeNull();
    expect(views(g)).toEqual([]);
    expect(text(g.$('#tabs a[data-tab="deck"] .dbadge'))).toBe('2');
    // The same decisions on the next poll: still dismissed.
    await g.poll();
    expect(g.$('.dalert')).toBeNull();
    // A new one arrives (a replace: a new key, unread).
    const NEW = 'decision:99999999';
    d.attention = [...d.attention, { ...d.attention.find((a) => a.key === KEY)!, key: NEW, at: ago(1000), standingSince: ago(1000) }];
    d.decisions = [...d.decisions, { ...d.decisions[0]!, key: NEW, title: 'A newer question', askedAt: ago(1000) }];
    g.serve(d);
    await g.poll();
    expect(text(g.$('.dalert .dalert-open'))).toBe('3 3 new decisions');
  });

  it('stays behind an open trap modal or decision modal, never taking focus, and is there again when they close', async () => {
    const d = everyAttentionFleet();
    const g = await page(d, { post: ok });
    const count = () => Number(text(g.$('.dalert .dcount')));
    const before = count();
    expect(before).toBeGreaterThan(1);
    await g.go('#traps');
    await click(g, g.$$('#traps tr.rowhead').find((tr) => text(tr).includes('wt:t1')));
    // The trap modal is open; the alert is still rendered (its layer is below the modal's) and has not taken focus.
    expect(g.$('#overlay')!.className).toBe('open');
    expect(g.$('.dalert')).toBeTruthy();
    expect(g.$('.dalert')!.contains(g.document.activeElement)).toBe(false);
    // The decision modal opens over the trap modal; the alert stays behind both, its count one less.
    const first = g.$$('#lobs a.lob').map((l) => l.getAttribute('href')!).find((h) => h.startsWith('#decision/'))!;
    await g.go(first);
    expect(g.$('.dmodal')).toBeTruthy();
    expect(g.$('#overlay')!.className).toBe('open');
    expect(g.$('.dalert')).toBeTruthy();
    expect(count()).toBe(before - 1);
    expect(g.$('.dalert')!.contains(g.document.activeElement)).toBe(false);
    // Escape closes the decision modal first, then the trap modal; the alert is still there.
    await key(g, 'Escape');
    expect(g.$('.dmodal')).toBeNull();
    expect(g.$('#overlay')!.className).toBe('open');
    await key(g, 'Escape');
    expect(g.$('#overlay')!.className).not.toBe('open');
    expect(g.$('.dalert')).toBeTruthy();
  });

  it("is layered below every modal and backdrop by the stylesheet's layer tokens", () => {
    const css = fs.readFileSync(new URL('../../../packages/glass-ui/ui/glass.css', import.meta.url), 'utf8');
    const zOf = (sel: string) => {
      const at = css.indexOf(`\n${sel} {`);
      expect(at).toBeGreaterThanOrEqual(0);
      return /z-index: ([^;]+);/.exec(css.slice(at, css.indexOf('}', at)))?.[1]?.trim();
    };
    expect(zOf('.glass-toasts')).toBe('var(--layer-alert)');
    expect(zOf('#overlay')).toBe('var(--layer-modal)');
    expect(zOf('#doverlay')).toBe('var(--layer-decision-modal)');
    const root = css.slice(css.indexOf(':root {'), css.indexOf('}', css.indexOf(':root {')));
    const token = (name: string) => new RegExp(`--${name}: ([^;]+);`).exec(root)?.[1];
    expect(token('layer-alert')).toBe('calc(var(--layer-modal) - 1)');
    expect(Number(token('layer-decision-modal'))).toBeGreaterThan(Number(token('layer-modal')));
  });
});

describe('glass: decision lobs', () => {
  it('a decision lob shows its title only and links to its card', () => {
    const [lob] = lobItems([{ kind: 'decision', key: KEY, stateHash: 'h1', id: DISPATCH, lane: 'work', verb: 'decision', note: 'Cut 0.6.0?' }], {
      lobs: true,
      preview: false,
    });
    expect(lob).toMatchObject({ text: 'Cut 0.6.0?', label: '', hash: `#decision/${encodeURIComponent(KEY)}` });
    expect(lob!.href).toBeUndefined();
  });
});

describe('glass: remote images on a card', () => {
  it('shows an https image inline with no referrer, opens it in the overlay, turns a failed one into a link, and shows no other scheme', async () => {
    const d = fleet();
    d.decisions![0]!.detail = '![public shot](https://example.com/p.png)\n\n![private shot](https://raw.githubusercontent.com/o/r/x.png)\n\n![plain](http://example.com/h.png) ![inline](data:image/png;base64,AAAA)\n';
    const g = await page(d, { post: ok });
    await show(g, KEY);
    const md = () => card(g, KEY)!.querySelector('.mdpage')!;
    const images = [...md().querySelectorAll('img')];
    expect(images.map((i) => i.getAttribute('src'))).toEqual(['https://example.com/p.png', 'https://raw.githubusercontent.com/o/r/x.png']);
    for (const image of images) {
      expect(image.getAttribute('referrerpolicy')).toBe('no-referrer');
      expect(image.getAttribute('loading')).toBe('lazy');
    }
    expect(text(md())).toContain('[image not shown: plain]');
    expect(text(md())).toContain('[image not shown: inline]');

    await click(g, images[0]!.closest('button.mdimg'));
    expect(g.$('#lightbox img.lbimg')!.getAttribute('src')).toBe('https://example.com/p.png');
    expect(g.$('#lightbox img.lbimg')!.getAttribute('referrerpolicy')).toBe('no-referrer');
    await click(g, g.$('#lightbox button.lbclose'));

    images[1]!.dispatchEvent(new (g.window as unknown as { Event: typeof Event }).Event('error'));
    await g.settle();
    expect([...md().querySelectorAll('img')].map((i) => i.getAttribute('src'))).toEqual(['https://example.com/p.png']);
    const link = [...md().querySelectorAll('a')].find((a) => text(a) === 'private shot')!;
    expect(link.getAttribute('href')).toBe('https://raw.githubusercontent.com/o/r/x.png');
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');
  });
});

describe('glass: the image overlay', () => {
  const overlay = (g: GlassDom) => g.$('#lightbox');
  const escape = async (g: GlassDom) => {
    g.document.dispatchEvent(new (g.window as unknown as { KeyboardEvent: typeof KeyboardEvent }).KeyboardEvent('keydown', { key: 'Escape' }));
    await g.settle();
  };
  const imgSrc = `/decision/${encodeURIComponent(KEY)}/files/tray.png`;

  it('a decision image opens in the page, centered over a backdrop, with a link to the original; no new window', async () => {
    const g = await page(fleet(), { post: ok });
    await show(g, KEY);
    const c = card(g, KEY)!;
    expect(c.querySelector('a[target="_blank"] img')).toBeNull();
    expect(overlay(g)).toBeNull();
    await click(g, c.querySelector('.dfiles .dimg'));
    const box = overlay(g)!;
    expect(box).toBeTruthy();
    expect(box.querySelector('img.lbimg')!.getAttribute('src')).toBe(imgSrc);
    const original = box.querySelector('a.lboriginal')!;
    expect(original.getAttribute('href')).toBe(imgSrc);
    expect(original.getAttribute('target')).toBe('_blank');
    expect(box.querySelector('button.lbclose')).toBeTruthy();
  });

  it('closes on Escape, on a click on the backdrop, and on the close button, but not on a click on the image', async () => {
    const g = await page(fleet(), { post: ok });
    await show(g, KEY);
    const open = () => click(g, card(g, KEY)!.querySelector('.dfiles .dimg'));
    await open();
    await escape(g);
    expect(overlay(g)).toBeNull();
    await open();
    await click(g, overlay(g)!.querySelector('img.lbimg'));
    expect(overlay(g)).toBeTruthy();
    await click(g, overlay(g));
    expect(overlay(g)).toBeNull();
    await open();
    await click(g, overlay(g)!.querySelector('button.lbclose'));
    expect(overlay(g)).toBeNull();
    // The detail page's image opens the same overlay.
    await click(g, card(g, KEY)!.querySelector('.mdpage .mdimg'));
    expect(overlay(g)!.querySelector('img.lbimg')!.getAttribute('src')).toBe(imgSrc);
  });

  it('a report page opens its image in the same overlay; Escape closes it', async () => {
    const reportKey = 'report:work:cccccccc-0000-4000-8000-000000000003';
    const fleet = everyAttentionFleet();
    const row = (fleet.reports ?? []).find((r) => r.key === reportKey)!;
    const k = encodeURIComponent(reportKey);
    const g = await page(fleet, {
      path: `/report/${k}`,
      files: { [`/report/${k}/md`]: '# Tray findings\n\n![the tray](tray.png)\n', [`/report/${k}/meta`]: JSON.stringify(row) },
    });
    await click(g, g.$('.reportview .mdpage .mdimg'));
    expect(overlay(g)!.querySelector('img')!.getAttribute('src')).toBe(`/report/${k}/files/tray.png`);
    await escape(g);
    expect(overlay(g)).toBeNull();
    expect(text(g.$('.reportview h1'))).toBe('Tray findings');
  });

  it("the dispatch modal's attachments use the same overlay; Escape closes it before the modal", async () => {
    const g = await page(everyAttentionFleet());
    await g.go('#dispatches');
    await click(g, g.$$('#dispatches tr.rowhead').find((tr) => text(tr).includes('cccccccc')));
    expect(g.$('#overlay')!.className).toBe('open');
    const thumbs = g.$$('#modalbox button.thumb');
    const shot = thumbs.find((b) => b.querySelector('img')!.getAttribute('src')!.endsWith('/shot.png'))!;
    expect(shot.querySelector('img')!.getAttribute('src')).toBe('/attachment/dispatch/work/cccccccc-0000-4000-8000-000000000003/shot.png');
    await click(g, shot);
    expect(overlay(g)!.querySelector('img')!.getAttribute('src')).toBe('/attachment/dispatch/work/cccccccc-0000-4000-8000-000000000003/shot.png');
    // The modal stays open under it.
    expect(g.$('#overlay')!.className).toBe('open');
    await escape(g);
    expect(overlay(g)).toBeNull();
    expect(g.$('#overlay')!.className).toBe('open');
  });

  it('opens a trap attachment in the same overlay without closing the trap modal', async () => {
    const g = await page(everyAttentionFleet());
    await g.go('#traps');
    await click(g, g.$$('#traps tr.rowhead').find((tr) => text(tr).includes('wt:t1')));
    await click(g, g.$('#modalbox button.thumb'));
    expect(overlay(g)!.querySelector('img.lbimg')!.getAttribute('src')).toBe('/attachment/trap/t1/a.png');
    await escape(g);
    expect(overlay(g)).toBeNull();
    expect(g.$('#overlay')!.className).toBe('open');
  });
});

describe('glass: pasting into the answer box', () => {
  const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3];
  type Item = { kind: string; type: string; getAsFile: () => File | null; getAsString?: (cb: (s: string) => void) => void };
  const paste = async (g: GlassDom, key: string, items: Item[]) => {
    const w = g.window as unknown as { Event: typeof Event };
    const ev = new w.Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(ev, 'clipboardData', { value: { items, types: items.map((i) => i.type) } });
    if (!card(g, key)) await show(g, key);
    card(g, key)!.querySelector('textarea')!.dispatchEvent(ev);
    await g.settle();
    return ev;
  };
  const image = (g: GlassDom, bytes: number[], type = 'image/png'): Item => {
    const W = g.window as unknown as { File: typeof File };
    return { kind: 'file', type, getAsFile: () => new W.File([new Uint8Array(bytes)], 'image.png', { type }) };
  };
  const textItem: Item = { kind: 'string', type: 'text/plain', getAsFile: () => null };

  it('a pasted image becomes an attachment named pasted-<time>.png, listed with picked files, and is sent', async () => {
    const d = fleet();
    d.answerLimits = { maxBytes: 1024, maxFiles: 8, textMax: 20_000, extensions: ['.png', '.txt'] };
    const g = await page(d, { post: () => ({ status: 201, body: { ok: true, id: 'r1', key: Q } }) });
    const ev = await paste(g, Q, [image(g, PNG), textItem]);
    // Text still pastes as text: the box's own paste is not prevented.
    expect(ev.defaultPrevented).toBe(false);
    const chips = card(g, Q)!.querySelectorAll('.dfoot .dchip');
    expect(chips).toHaveLength(1);
    const name = (chips[0]!.firstChild as Text).textContent!;
    expect(name).toMatch(/^pasted-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z\.png$/);
    await click(g, card(g, Q)!.querySelector('.dsend'));
    const body = JSON.parse(answers(g)[0]!.body) as { payload: { files: Array<{ name: string; data: string }> } };
    expect(body.payload.files).toHaveLength(1);
    expect(body.payload.files[0]!.name).toBe(name);
    expect(Buffer.from(body.payload.files[0]!.data, 'base64')).toEqual(Buffer.from(PNG));
  });

  it('a text-only paste adds nothing; an oversized image is refused with the same check as a picked file', async () => {
    const g = await page(fleet(), { post: ok });
    await paste(g, Q, [textItem]);
    expect(card(g, Q)!.querySelectorAll('.dchip')).toHaveLength(0);
    expect(card(g, Q)!.querySelector('.derr')).toBeNull();
    await paste(g, Q, [image(g, [...PNG, ...new Array(2000).fill(0)])]);
    expect(card(g, Q)!.querySelectorAll('.dchip')).toHaveLength(0);
    expect(text(card(g, Q)!.querySelector('.derr'))).toMatch(/^pasted-.*\.png: larger than 1024 bytes$/);
  });

  it('multiple pasted images retain their format and obey the attachment count limit', async () => {
    const d = fleet();
    d.answerLimits = { maxBytes: 1024, maxFiles: 2, textMax: 20_000, extensions: ['.png', '.jpg'] };
    const g = await page(d, { post: () => ({ status: 201, body: { ok: true, id: 'r1', key: Q } }) });
    await paste(g, Q, [image(g, PNG), image(g, [0xff, 0xd8, 0xff], 'image/jpeg'), image(g, PNG)]);
    expect(card(g, Q)!.querySelectorAll('.dchip')).toHaveLength(2);
    expect(text(card(g, Q)!.querySelector('.derr'))).toContain('at most 2 files');
    await click(g, card(g, Q)!.querySelector('.dsend'));
    const body = JSON.parse(answers(g)[0]!.body) as { payload: { files: Array<{ name: string; data: string }> } };
    expect(body.payload.files.map((f) => f.name)).toEqual([expect.stringMatching(/-1\.png$/), expect.stringMatching(/-2\.jpg$/)]);
    expect(Buffer.from(body.payload.files[1]!.data, 'base64')).toEqual(Buffer.from([0xff, 0xd8, 0xff]));
  });

  it('refuses a pasted image type not allowed by the answer limits', async () => {
    const g = await page(fleet(), { post: ok });
    await paste(g, KEY, [image(g, [0xff, 0xd8, 0xff], 'image/jpeg')]);
    expect(card(g, KEY)!.querySelectorAll('.dchip')).toHaveLength(0);
    expect(text(card(g, KEY)!.querySelector('.derr'))).toContain('.jpg: type not accepted');
  });
});

describe('copying code from a card', () => {
  const COMMAND = 'gh pr view 7 --json title  --jq ".title"\necho "two  spaces"';
  /** A card whose detail has inline code, a fenced command and code inside a link. */
  const cardFleet = (): GlassSnapshot => {
    const d = fleet();
    d.decisions = [{ ...d.decisions[0]!, detail: `Run \`lobstah man tend\` first, see [\`the guide\`](https://example.com/guide), then:\n\n\`\`\`sh\n${COMMAND}\n\`\`\`\n`, attachments: [] }];
    return d;
  };
  const opened: GlassDom[] = [];
  const open = async (d: GlassSnapshot, opts: GlassDomOptions = {}) => {
    const g = await loadGlass(GLASS_PAGE, d, { now: NOW, hash: `#decision/${encodeURIComponent(KEY)}`, ...opts });
    opened.push(g);
    return g;
  };
  afterEach(async () => {
    for (const g of opened.splice(0)) await g.close();
  });
  const settle = async (done: () => boolean) => {
    for (let i = 0; i < 50 && !done(); i++) await new Promise((r) => setTimeout(r, 5));
  };
  const capture = (g: GlassDom) => {
    const writes: string[] = [];
    g.window.navigator.clipboard.writeText = async (value: string) => { writes.push(value); };
    return writes;
  };
  const inlineCode = (g: GlassDom) => g.$('.mdpage code.copyinline') as HTMLElement;
  const blockButton = (g: GlassDom) => g.$('.mdpage .mdcodewrap .copybtn') as HTMLElement;

  it('a fenced block has one icon button that copies its exact text', async () => {
    const g = await open(cardFleet());
    const writes = capture(g);
    expect(g.$$('.mdpage .copybtn')).toHaveLength(1);
    expect(g.$('.mdpage .mdcodewrap pre.mdcode code')?.textContent).toBe(COMMAND);
    const button = blockButton(g);
    expect(button.textContent).toBe('⧉');
    expect(button.getAttribute('aria-label')).toBe('Copy');
    button.click();
    await settle(() => button.textContent === '✓');
    expect(writes).toEqual([COMMAND]);
    expect(button.getAttribute('aria-label')).toBe('Copied');
  });

  it('inline code adds no control, and copies its exact text when clicked', async () => {
    const g = await open(cardFleet());
    const writes = capture(g);
    const code = inlineCode(g);
    expect(code.textContent).toBe('lobstah man tend');
    expect(code.querySelector('button')).toBeNull();
    expect(code.parentElement?.tagName).toBe('P');
    code.click();
    await settle(() => code.classList.contains('copied'));
    expect(writes).toEqual(['lobstah man tend']);
    expect(code.getAttribute('title')).toBe('Copied');
  });

  it('inline code copies from the keyboard, without reaching the card hotkeys', async () => {
    const g = await open(cardFleet());
    const writes = capture(g);
    let reached = 0;
    g.window.document.addEventListener('keydown', () => { reached++; });
    inlineCode(g).dispatchEvent(new g.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await settle(() => writes.length === 1);
    expect(writes).toEqual(['lobstah man tend']);
    expect(reached).toBe(0);
  });

  it('a drag across inline code selects it and copies nothing', async () => {
    const g = await open(cardFleet());
    const writes = capture(g);
    const code = inlineCode(g);
    const range = g.window.document.createRange();
    range.selectNodeContents(code);
    g.window.getSelection()!.addRange(range);
    code.click();
    await new Promise((r) => setTimeout(r, 20));
    expect(writes).toEqual([]);
    expect(g.window.getSelection()?.toString()).toBe('lobstah man tend');
  });

  it('code inside a link stays the link', async () => {
    const g = await open(cardFleet());
    const link = g.$('.mdpage a[href="https://example.com/guide"] code');
    expect(link?.textContent).toBe('the guide');
    expect(link?.classList.contains('copyinline')).toBe(false);
  });

  it('selects the block when the clipboard refuses', async () => {
    const g = await open(cardFleet());
    g.window.navigator.clipboard.writeText = async () => { throw new Error('denied'); };
    const button = blockButton(g);
    button.click();
    await settle(() => button.getAttribute('aria-label') !== 'Copy');
    expect(button.getAttribute('aria-label')).toBe('Selected, ready to copy');
    expect(g.window.getSelection()?.toString()).toBe(COMMAND);
  });

  it('selects inline code when there is no clipboard, as on a plain HTTP address', async () => {
    const g = await open(cardFleet());
    Object.defineProperty(g.window.navigator, 'clipboard', { value: undefined, configurable: true });
    const code = inlineCode(g);
    code.click();
    await settle(() => code.getAttribute('title') !== 'Copy');
    expect(code.getAttribute('title')).toBe('Selected, ready to copy');
    expect(g.window.getSelection()?.toString()).toBe('lobstah man tend');
  });

  it('a click stays on the code, not the card behind it', async () => {
    const g = await open(cardFleet());
    capture(g);
    let reached = 0;
    g.$('.mdpage')!.parentElement!.addEventListener('click', () => { reached++; });
    blockButton(g).click();
    inlineCode(g).click();
    expect(reached).toBe(0);
  });

  it('a report page has none: only cards do', async () => {
    const d = cardFleet();
    d.decisions = [];
    const g = await open(d, { hash: '#reports' });
    expect(g.$$('.copybtn, .copyinline')).toHaveLength(0);
  });
});

describe('glass: an answered card handed to the helm', () => {
  /** The fleet after the person answered KEY: no longer attention, but handed to the helm. */
  function handedOff(handoff: NonNullable<GlassSnapshot['decisions'][number]['handoff']>): GlassSnapshot {
    const d = fleet();
    d.attention = d.attention.filter((a) => a.key !== KEY);
    d.decisions[0]!.handoff = handoff;
    return d;
  }

  it('spins like a run card until the helm acks, with no words beside it, outside the open count, the badge and the alert', async () => {
    const g = await page(handedOff({ state: 'answered', answeredAt: ago(30_000) }));
    const r = row(g, KEY)!;
    expect(r.className).toContain('answered');
    const status = r.querySelector('.dsent')!;
    expect(status.querySelector('.runicon')!.className).toContain('run-running');
    expect(status.querySelector('.runicon')!.getAttribute('aria-label')).toBe('Helm is on it');
    // The icon alone: no visible words beside it.
    expect(text(status)).toBe('');
    // Only the raw question still waits on the person.
    expect(text(g.$('#deck .decisions h2 .section-count'))).toBe('· 1');
    expect(text(g.$('#tabs a[data-tab="deck"] .dbadge'))).toBe('1');
    expect(text(g.$('.dalert .dalert-open'))).toBe('1 1 new decision');

    await show(g, KEY);
    const c = card(g, KEY)!;
    expect(c.querySelector('textarea')).toBeNull();
    expect(c.querySelector('.doptions')).toBeNull();
    const dock = c.querySelector('.ddock .runstate')!;
    expect(dock.querySelector('.runicon')!.className).toContain('run-running');
    expect(text(dock)).toBe('');
    expect(text(c.querySelector('.dpos'))).toBe('1 open');
  });

  it('shows the check once acked, without the ack note, then leaves when the snapshot drops it', async () => {
    const d = handedOff({ state: 'acked', answeredAt: ago(60_000), ackedAt: ago(10_000) });
    const g = await page(d);
    const status = row(g, KEY)!.querySelector('.dsent')!;
    expect(status.querySelector('.runicon')!.className).toContain('run-succeeded');
    expect(status.querySelector('.runicon')!.getAttribute('aria-label')).toBe('Helm has it');
    expect(text(status)).toBe('');

    d.decisions = [];
    g.serve(d);
    await g.poll();
    expect(row(g, KEY)).toBeUndefined();
  });

  /** KEY handed off between two open cards: the question (older) and LATER (newer). */
  const LATER = 'decision:0f0f0f0f';
  function between(handoff: Parameters<typeof handedOff>[0]): GlassSnapshot {
    const d = handedOff(handoff);
    d.decisions.push({ ...d.decisions[0]!, key: LATER, title: 'Ship the tray now?', options: ['Yes', 'No'], askedAt: ago(60_000), stateHash: 'h3', handoff: undefined });
    d.attention.push({ ...fleet().attention.find((a) => a.key === KEY)!, key: LATER, stateHash: 'h3', at: ago(60_000), standingSince: ago(60_000) });
    return d;
  }
  /** Where the modal stands: its card, position and which of prev / next it offers. */
  const at = (g: GlassDom) => {
    const m = g.$('.dmodal')!;
    return { key: m.getAttribute('data-decision'), pos: text(m.querySelector('.dpos')), prev: !(m.querySelector('.dprev') as HTMLButtonElement).disabled, next: !(m.querySelector('.dnext') as HTMLButtonElement).disabled };
  };

  it.each([
    ['a spinning', { state: 'answered', answeredAt: ago(30_000) }],
    ['an acked', { state: 'acked', answeredAt: ago(60_000), ackedAt: ago(10_000) }],
  ] as const)('steps to the open cards on either side of %s card, by button and by arrow key', async (_name, handoff) => {
    const g = await page(between(handoff));
    await show(g, KEY);
    expect(at(g)).toEqual({ key: KEY, pos: '2 open', prev: true, next: true });
    await click(g, g.$('.dmodal .dprev'));
    expect(at(g)).toEqual({ key: Q, pos: '1 of 2', prev: false, next: true });
    await click(g, g.$('.dmodal .dnext'));
    expect(at(g)).toEqual({ key: LATER, pos: '2 of 2', prev: true, next: false });

    await show(g, KEY);
    await key(g, 'ArrowRight');
    expect(at(g).key).toBe(LATER);
    await show(g, KEY);
    await key(g, 'ArrowLeft');
    expect(at(g).key).toBe(Q);
    expect(answers(g)).toHaveLength(0);
  });

  it('steps on from a card answered here once the snapshot hands it to the helm', async () => {
    const d = between({ state: 'answered', answeredAt: ago(0) });
    const fresh = fleet();
    d.attention.push(fresh.attention.find((a) => a.key === KEY)!);
    d.decisions[0]!.handoff = undefined;
    const g = await page(d, { post: ok });
    await show(g, KEY);
    await click(g, [...card(g, KEY)!.querySelectorAll('.dopt')].find((b) => text(b.querySelector('.dlabel')) === 'v2'));
    await click(g, card(g, KEY)!.querySelector('.dsend'));
    expect(answers(g)).toHaveLength(1);
    // The modal moved on to the next open card; return to the answered one.
    g.serve(between({ state: 'answered', answeredAt: ago(0) }));
    await g.poll();
    await show(g, KEY);
    expect(at(g)).toMatchObject({ key: KEY, prev: true, next: true });
    await click(g, g.$('.dmodal .dnext'));
    expect(at(g).key).toBe(LATER);
    await click(g, g.$('.dmodal .dprev'));
    expect(at(g).key).toBe(Q);
  });

  it('a card answered on this page keeps its row and turns into the spinner on the next snapshot', async () => {
    const d = fleet();
    const g = await page(d, { post: ok });
    await show(g, KEY);
    await click(g, [...card(g, KEY)!.querySelectorAll('.dopt')].find((b) => text(b.querySelector('.dlabel')) === 'v2'));
    await click(g, card(g, KEY)!.querySelector('.dsend'));
    expect(text(row(g, KEY)!.querySelector('.dsent'))).toBe('sent');
    g.serve(handedOff({ state: 'answered', answeredAt: ago(0) }));
    await g.poll();
    expect(row(g, KEY)!.querySelector('.dsent .run-running')).toBeTruthy();
  });
});
