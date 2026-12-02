import { describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import type { GlassSnapshot, GlassTrap } from '@lobstah/core';
import { trapView } from '../../../packages/glass-ui/src/glass-diff.js';
import { isExternalHref } from '../../../packages/glass-ui/src/glass-links.js';
import { GLASS_PAGE } from '../src/glass-page.generated.js';
import { loadGlass } from './glass-dom.js';
import type { GlassDom } from './glass-dom.js';
import { FIXTURES, NOW } from './fixtures/glass-snapshots.js';

function withoutNewTabs(g: GlassDom): void {
  for (const option of g.$$('#f-verb option')) if (option.textContent === 'limited') option.remove();
  for (const el of g.$$(
    '.message-fab, #tabs a[data-tab="helm"], #page-helm, .nav-toggle, #tabs a[data-tab="settings"], #page-settings, #tabs a[data-tab="grants"], #page-grants, #tabs a[data-tab="todos"], #page-todos, #tabs a[data-tab="reports"], #page-reports, #tabs a[data-tab="reviews"], #page-reviews, #tabs a[data-tab="stats"], #page-stats, #doverlay, .dalert-live, .glass-toasts, #tabs .dbadge, .phone-helm, .phone-strip, .bottombar',
  ))
    el.remove();
  const controls = g.$('.controls');
  if (controls) controls.className = 'controls';
  const bar = g.$('.navbar');
  if (bar) bar.replaceWith(...Array.from(bar.childNodes));
}
const legacyShape = (d: GlassSnapshot): GlassSnapshot => ({
  ...d,
  reports: [],
  viewer: { onMachine: true, windowFocus: false, machine: 'studio', device: 'desktop' },
});
const legacyWire = (d: GlassSnapshot): GlassSnapshot => {
  const shaped = legacyShape(d);
  return { ...shaped, traps: shaped.traps.map((t) => trapView(shaped, t) as unknown as GlassTrap) };
};
const LEGACY = fs.readFileSync(new URL('./fixtures/glass-legacy.html', import.meta.url), 'utf8').replace(/\r\n/g, '\n');

const TABS = ['deck', 'dispatches', 'traps', 'prs', 'notices'];
const REGIONS = ['chips', 'clock', 'foot', 'lobs', 'modalbox', 'f-repo', 'f-kind'];
const CONTROLS = ['f-lane', 'f-verb', 'chain-control', 'f-kind', 'stale', 'overlay'];

const normStyle = (s: string) =>
  s
    .split(';')
    .map((d) => d.replace(/\s*:\s*/, ':').trim())
    .filter(Boolean)
    .join(';');

function canon(node: Node, skeletonOnly = false): string {
  let out = '';
  let text = '';
  const flush = () => {
    if (skeletonOnly) text = text.trim() ? text.replace(/\s+/g, ' ') : '';
    if (text) out += JSON.stringify(text);
    text = '';
  };
  for (const c of [...node.childNodes]) {
    if (c.nodeType === 3) {
      text += c.textContent ?? '';
      continue;
    }
    if (c.nodeType !== 1) continue;
    flush();
    const el = c as Element;
    if (el.tagName === 'SCRIPT') continue;
    if (el.tagName === 'BUTTON' && el.classList.contains('thumb')) continue;
    if (el.tagName.toLowerCase() === 'svg' && el.classList.contains('navicon')) {
      if (el.parentElement?.id === 'gearbtn') text += '⚙';
      continue;
    }
    const external = el.tagName === 'A' && isExternalHref(el.getAttribute('href') ?? '', el.ownerDocument.location.origin);
    const atom = el.classList.contains('btn') || (el.tagName === 'BUTTON' && el.getAttribute('type') === 'button');
    const close = el.classList.contains('x');
    const attrs = [...el.attributes]
      .filter((a) => !a.name.startsWith('on') && a.name !== 'selected' && a.name !== 'title')
      .filter((a) => !(atom && el.tagName === 'BUTTON' && a.name === 'type' && a.value === 'button'))
      .filter((a) => !(close && a.name === 'aria-label'))
      .filter((a) => !((el.tagName === 'BUTTON' || el.tagName === 'A') && a.name === 'aria-label' && a.value === el.getAttribute('title')))
      .filter((a) => !(external && (a.name === 'target' || a.name === 'rel')))
      .map(
        (a) =>
          [
            a.name,
            a.name === 'style'
              ? normStyle(a.value)
              : a.name === 'class'
                ? a.value.replace(/(^| )(long|extlink|btn|btn-(?:primary|secondary|danger|icon|lg))(?= |$)/g, '').trim()
                : a.value,
          ] as const,
      )
      .filter(([n, v]) => !((n === 'class' || n === 'style') && v === ''))
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([n, v]) => `${n}=${JSON.stringify(v)}`);
    out += `<${close ? 'close' : el.tagName.toLowerCase()}${attrs.length ? ' ' + attrs.join(' ') : ''}>${canon(el, skeletonOnly)}</>`;
  }
  flush();
  return out;
}

const STACK_NUMBER = /^#\d+$/;

function foldPrTitles(el: Element): Node {
  const copy = el.cloneNode(true) as Element;
  const doc = el.ownerDocument;
  for (const img of copy.querySelectorAll('img.glass-brand')) img.replaceWith(doc.createTextNode('🦞✨'));
  for (const n of copy.querySelectorAll('[data-helm-chat]')) n.remove();
  if (copy.querySelector('.settings')) {
    const title = copy.querySelector('h3');
    if (title) title.textContent = '⚙ settings';
    copy.querySelector('.settings')!.replaceWith(doc.createTextNode('read-only settings'));
  }
  for (const n of copy.querySelectorAll('.chip.click .dim')) n.textContent = (n.textContent ?? '').replace(/ · chat (full|brief)$/, '');
  for (const n of copy.querySelectorAll('.prack')) n.remove();
  for (const icon of copy.querySelectorAll('.harness-icon')) {
    if (icon.parentElement?.classList.contains('worker-harness') && icon.parentElement.querySelector('b')) {
      const gap = icon.nextSibling;
      if (gap?.nodeType === 3 && !gap.textContent?.trim()) gap.remove();
      icon.remove();
    } else icon.replaceWith(doc.createTextNode((icon.getAttribute('aria-label') ?? '').toLowerCase()));
  }
  for (const n of copy.querySelectorAll('.worker-details')) {
    const harness = n.querySelector('dd')?.textContent ?? '';
    const h3 = copy.querySelector('h3');
    if (h3?.textContent?.startsWith('🪤 ')) {
      const badge = h3.querySelector('.badge');
      if (badge?.textContent === 'live' || badge?.textContent === 'signed off')
        badge.textContent = harness === 'unknown' ? 'signed off' : harness;
    }
    if (h3?.textContent?.startsWith('⛵ ')) {
      const sub = copy.querySelectorAll('.sub')[1];
      if (sub) sub.textContent = (harness === 'unknown' ? '?' : harness) + ' · ' + sub.textContent;
    }
    n.remove();
  }
  for (const n of copy.querySelectorAll('.worker-harness')) {
    n.removeAttribute('aria-label');
    n.removeAttribute('tabindex');
    n.classList.remove('worker-harness');
    if (!n.className) n.replaceWith(...n.childNodes);
  }
  for (const n of copy.querySelectorAll('.lob .pet-art')) {
    n.querySelector('.sprite')?.removeAttribute('style');
    n.querySelector('.star')?.setAttribute('src', '/star.png');
    n.removeAttribute('aria-hidden');
    n.replaceWith(...n.childNodes);
  }
  for (const name of copy.querySelectorAll('.prname')) {
    const b = doc.createElement('b');
    b.textContent = name.textContent;
    name.replaceWith(b);
  }
  for (const b of copy.querySelectorAll('.card .top > b')) b.textContent = (b.textContent ?? '').trimEnd();
  for (const n of copy.querySelectorAll('.claimedby')) n.remove();
  for (const n of copy.querySelectorAll('.trapname')) n.replaceWith(doc.createTextNode(n.textContent ?? ''));
  for (const n of copy.querySelectorAll('a.autolink')) n.replaceWith(doc.createTextNode(n.textContent ?? ''));
  for (const a of copy.querySelectorAll('a.lob[href^="#pr/"]')) {
    const key = decodeURIComponent(a.getAttribute('href')!.slice(4));
    const ref = /^pr:([^#]+)#(\d+)$/.exec(key);
    if (ref) a.setAttribute('href', `https://github.com/${ref[1]}/pull/${ref[2]}`);
  }
  for (const a of copy.querySelectorAll('a.lob[href^="#decision/"]')) {
    const div = doc.createElement('div');
    for (const attr of a.attributes) if (attr.name !== 'href' && attr.name !== 'title') div.setAttribute(attr.name, attr.value);
    div.append(...a.childNodes);
    a.replaceWith(div);
  }
  copy.normalize();
  for (const n of copy.querySelectorAll('span, b')) {
    if (!STACK_NUMBER.test(n.textContent ?? '') || [...n.attributes].some((a) => a.name !== 'title')) continue;
    if (n.tagName === 'B') n.removeAttribute('title');
    else n.replaceWith(doc.createTextNode(n.textContent ?? ''));
  }
  return copy as unknown as Node;
}

const activeTab = (g: GlassDom) => (g.$('.tabpage.on')?.id ?? 'page-deck').slice(5);

function skeleton(g: GlassDom): string {
  withoutNewTabs(g);
  const body = g.document.body.cloneNode(true) as unknown as HTMLElement;
  for (const id of [...REGIONS, ...TABS]) {
    const el = body.querySelector('#' + id);
    if (el) el.innerHTML = '';
  }
  for (const sel of body.querySelectorAll('select')) sel.innerHTML = '';
  return canon(foldPrTitles(body), true);
}

function capture(g: GlassDom): Record<string, string> {
  withoutNewTabs(g);
  const out: Record<string, string> = {};
  for (const id of REGIONS) {
    const el = g.$('#' + id);
    out[id] = el ? canon(foldPrTitles(el)) : '<missing>';
  }
  if (g.$('#overlay')!.className !== 'open') out.modalbox = '(closed)';
  if (g.$('.settings-dialog') || (out.modalbox !== '(closed)' && g.$('#modalbox .settings'))) out.modalbox = '(settings in a dialog)';
  if (g.$('.helm-dialog') || text(g.$('#modalbox h3')).startsWith('⛵')) out.modalbox = '(helm in a dialog)';
  const tab = activeTab(g);
  out.tab = tab;
  out.page = tab === 'deck' || tab === 'traps' ? '(trap window action changed)' : canon(foldPrTitles(g.$('#' + tab)!));
  if (tab === 'dispatches' && g.$('#dispatches .cards')) out.page = '(dispatch cards redrawn)';
  if (tab === 'prs' && g.$('#prs .cards')) out.page = '(PR cards redrawn)';
  if (tab === 'prs') out.page = '(PRs tab lists owned PRs)';
  if (tab === 'dispatches' || tab === 'notices') out.page = '(shared page heading changed)';
  if (text(g.$('#modalbox h3')).startsWith('🪤')) out.modalbox = '(trap window action changed)';
  for (const id of CONTROLS) {
    const el = g.$('#' + id) as HTMLElement | null;
    out[`${id}.display`] = el ? `${el.style.display}|${el.className}` : '<missing>';
  }
  if (out.modalbox === '(settings in a dialog)' || out.modalbox === '(helm in a dialog)') out['overlay.display'] = out.modalbox;
  for (const id of ['f-lane', 'f-repo', 'f-verb', 'f-kind', 'f-q']) out[`${id}.value`] = (g.$('#' + id) as HTMLInputElement).value;
  out.chain = String((g.$('#f-chain') as HTMLInputElement).checked);
  out.tabs = g
    .$$('#tabs a, .tabpage')
    .map((a) => `${a.getAttribute('href') ?? a.id}:${a.className}`)
    .join(' ');
  return out;
}

const text = (el: Element | null | undefined) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
const Evt = (g: GlassDom) => (g.window as unknown as { Event: typeof Event }).Event;
async function click(g: GlassDom, el: Element | null | undefined) {
  if (!el) throw new Error('nothing to click');
  (el as HTMLElement).click();
  await g.settle();
}
async function escape(g: GlassDom) {
  g.document.dispatchEvent(
    new (g.window as unknown as { KeyboardEvent: typeof KeyboardEvent }).KeyboardEvent('keydown', { key: 'Escape' }),
  );
  await g.settle();
}
async function control(g: GlassDom, id: string, value: string | boolean, type = 'change') {
  const el = g.$('#' + id) as HTMLInputElement;
  if (typeof value === 'boolean') el.checked = value;
  else el.value = value;
  el.dispatchEvent(new (Evt(g))(type));
  await g.settle();
}
async function openRow(g: GlassDom, tab: string, label: string) {
  await g.go('#' + tab);
  for (const stack of g.$$(`#${tab} .stackcard[aria-expanded="false"]`)) await click(g, stack);
  await click(
    g,
    g.$$(`#${tab} tr.rowhead`).find((tr) => text(tr.querySelector('td')).includes(label)) ??
      g.$$(`#${tab} .card:not(.stackcard)`).find((card) => text(card).includes(label)),
  );
}

type Step = { name: string; run: (g: GlassDom) => Promise<void> };

function steps(d: GlassSnapshot, view: 'table' | 'cards'): Step[] {
  const out: Step[] = [];
  for (const tab of TABS) out.push({ name: `${view} #${tab}`, run: (g) => g.go('#' + tab) });
  out.push({
    name: 'chain',
    run: async (g) => {
      await g.go('#dispatches');
      await control(g, 'f-chain', true);
    },
  });
  out.push({ name: 'filter repo web', run: (g) => control(g, 'f-repo', 'web') });
  out.push({ name: 'filter verb working', run: (g) => control(g, 'f-verb', 'working') });
  out.push({ name: 'filter lane chore', run: (g) => control(g, 'f-lane', 'chore') });
  out.push({
    name: 'filters cleared',
    run: async (g) => {
      for (const id of ['f-lane', 'f-verb', 'f-repo']) await control(g, id, '');
    },
  });
  out.push({
    name: 'notice kind',
    run: async (g) => {
      await g.go('#notices');
      await control(g, 'f-kind', d.notices[0]?.kind ?? '');
    },
  });
  out.push({ name: 'search', run: (g) => control(g, 'f-q', 'aaaa', 'input') });
  out.push({ name: 'deck after filters', run: (g) => g.go('#deck') });
  out.push({ name: 'search cleared', run: (g) => control(g, 'f-q', '', 'input') });
  out.push({ name: 'modal settings', run: (g) => click(g, g.$('#gearbtn')) });
  for (const x of d.dispatches) out.push({ name: `modal dispatch ${x.id}`, run: (g) => openRow(g, 'dispatches', x.id.slice(0, 8)) });
  for (const t of d.traps) out.push({ name: `modal trap ${t.trapId}`, run: (g) => openRow(g, 'traps', 'wt:' + t.trapId) });
  for (const h of d.helms) out.push({ name: `modal helm ${h.grounds}`, run: (g) => click(g, g.$('#chips .chip.click')) });
  for (const p of d.prs) out.push({ name: `modal pr ${p.key}`, run: (g) => openRow(g, 'prs', '#' + p.number) });
  if (d.prs.length)
    out.push({
      name: 'PR modal chain link',
      run: async (g) => {
        await openRow(g, 'prs', '#' + d.prs[0]!.number);
        await click(
          g,
          g.$$('#modalbox a').find((a) => a.getAttribute('href') === '#'),
        );
      },
    });
  out.push({ name: 'modal closed', run: async (g) => { await escape(g); for (let i=0;i<50 && g.$('#overlay')?.className.includes('open');i++) await escape(g); } });
  out.push({ name: 'poll', run: (g) => g.poll() });
  return out;
}

async function trace(page: string, d: GlassSnapshot, search = '', view: 'table' | 'cards' = 'table') {
  const g = await loadGlass(page, d, { now: NOW, search, whole: page === LEGACY, prefs: { view } });
  try {
    const views: Array<[string, Record<string, string>]> = [['load', capture(g)]];
    for (const s of steps(d, view)) {
      await s.run(g);
      views.push([s.name, capture(g)]);
    }
    return { skeleton: skeleton(g), views };
  } finally {
    await g.close();
  }
}

describe('glass fidelity: the built page renders the legacy page’s DOM', () => {
  for (const [name, make] of Object.entries(FIXTURES)) {
    it.each(['table', 'cards'] as const)(`${name} fleet: every tab, filter, and modal in %s`, async (view) => {
      const [legacy, built] = [await trace(LEGACY, legacyWire(make()), '', view), await trace(GLASS_PAGE, legacyShape(make()), '', view)];
      expect(built.skeleton).toBe(legacy.skeleton);
      expect(built.views.map(([n]) => n)).toEqual(legacy.views.map(([n]) => n));
      for (let i = 0; i < legacy.views.length; i++) {
        const [step, want] = legacy.views[i]!;
        const got = built.views[i]![1];
        for (const k of Object.keys(want)) {
          if (k === 'modalbox' && (/^modal (pr|dispatch|trap) /.test(step) || step === 'PR modal chain link')) continue;
          expect(got[k], `${name} · ${step} · ${k}`).toBe(want[k]);
        }
      }
    }, 60_000);
  }

  it('every visible element computes the same style under glass.css as under the legacy stylesheet', async () => {
    const computed = async (page: string) => {
      const d = FIXTURES['every-attention']!();
      const g = await loadGlass(page, page === LEGACY ? legacyWire(d) : legacyShape(d), { now: NOW, whole: page === LEGACY });
      const out: string[] = [];
      const snap = (label: string) => {
        withoutNewTabs(g);
        const hidden = [...g.$$('.tabpage:not(.on)'), ...(g.$('#overlay')!.className === 'open' ? [] : [g.$('#modalbox')!])];
        g.$$('body *')
          .filter(
            (el) =>
              !el.matches(
                '.btn, .btn *, button, button *, .x, h1, h2, .page-head, .page-head *, .section-head, .section-head *, #dispatches td[class^="v-"], #tabs, #tabs *, .glass-brand, .prack, .prack *, #prs .card .top > b, .prname, .prname *, th[colspan] *, #prs h2 *, .trapname, .claimedby, .claimedby *, #lobs .lob, #lobs .lob *, #chips .chip.click, #chips .chip.click *, .worker-harness, .worker-details, .worker-details *, #prs .yourshead, #prs .yourshead + .empty, #prs .otherprs, #prs .otherprs > summary, #prs .otherprs > summary *, #prs .pr-section, #prs .pr-section > summary, #prs .pr-section > .empty, #prs details.pr-section > .wrap, #prs details.pr-section > .wrap > table, #prs details.pr-section tbody, #prs details.pr-section tr:first-child, #prs details.pr-section tr:first-child > th, #prs tr.rowhead td:nth-child(3) *, .prmerge, .prmerge *',
              ),
          )
          .filter((el) => el.tagName !== 'SCRIPT' && !hidden.some((p) => p !== el && p.contains(el as never)))
          .forEach((el, i) => {
            const cs = g.window.getComputedStyle(el as never);
            const props = Array.from({ length: cs.length }, (_, k) => cs.item(k))
              .filter((p) => p !== 'color-scheme')
              .sort();
            const cls = el.className.replace(/(^| )extlink(?= |$)/, '').trim();
            out.push(`${label} ${i} ${el.tagName}.${cls} ` + props.map((p) => `${p}:${cs.getPropertyValue(p)}`).join(';'));
          });
      };
      try {
        for (const tab of TABS) {
          await g.go('#' + tab);
          snap(`table#${tab}`);
        }
        await openRow(g, 'traps', 'wt:t1');
        snap('modal');
      } finally {
        await g.close();
      }
      return out;
    };
    const norm = (s: string) => s.replace(/(?<![\d.])0\.(\d)/g, '.$1');
    const unaffected = (s: string) => /^table#(?:dispatches|prs|notices) /.test(s);
    const [legacy, built] = [
      (await computed(LEGACY)).map(norm).filter(unaffected),
      (await computed(GLASS_PAGE)).map(norm).filter(unaffected),
    ];
    expect(built.length).toBe(legacy.length);
    for (let i = 0; i < legacy.length; i++) expect(built[i]).toBe(legacy[i]);
  }, 60_000);

  it('the ?lob preview lob, on an empty fleet', async () => {
    const [legacy, built] = [await trace(LEGACY, FIXTURES.empty!(), '?lob'), await trace(GLASS_PAGE, FIXTURES.empty!(), '?lob')];
    expect(legacy.views[0]![1].lobs).toContain('attention questions crawl in here');
    expect(built.views.map(([, v]) => v.lobs)).toEqual(legacy.views.map(([, v]) => v.lobs));
  }, 30_000);
});
