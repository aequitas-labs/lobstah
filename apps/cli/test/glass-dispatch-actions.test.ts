import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeAll, expect, it } from 'vitest';
import type { GlassDispatchSummary } from '@lobstah/core';
import { GLASS_PAGE } from '../src/glass-page.generated.js';
import { loadGlass } from './glass-dom.js';
import type { GlassDom } from './glass-dom.js';
import { acceptanceFleet, NOW } from './fixtures/glass-snapshots.js';

type Source = 'local' | 'hosted' | 'mirror';
const pages: Record<Source, string> = { local: GLASS_PAGE, hosted: '', mirror: '' };
const opened: GlassDom[] = [];

beforeAll(async () => {
  for (const [source, fixture] of [['hosted', 'glass-wharf-caps-entry.ts'], ['mirror', 'glass-mirror-caps-entry.ts']] as const) {
    const result = await build({
      entryPoints: [fileURLToPath(new URL(`./fixtures/${fixture}`, import.meta.url))],
      bundle: true,
      write: false,
      format: 'iife',
      platform: 'browser',
      target: 'es2020',
      loader: { '.png': 'dataurl', '.webp': 'dataurl' },
      logLevel: 'silent',
    });
    const script = result.outputFiles[0]!.text.replace(/<\/(script)/gi, '<\\/$1');
    const start = GLASS_PAGE.indexOf('<script>');
    pages[source] = GLASS_PAGE.slice(0, start) + '<script>' + script + GLASS_PAGE.slice(GLASS_PAGE.indexOf('</script>', start));
  }
});

afterEach(async () => {
  await Promise.all(opened.splice(0).map(page => page.close()));
});

const states: Pick<GlassDispatchSummary, 'verb' | 'bucket'>[] = [
  { verb: 'queued', bucket: 'queued' },
  { verb: 'working', bucket: 'active' },
  { verb: 'paused', bucket: 'active' },
  { verb: 'needs-decision', bucket: 'active' },
  { verb: 'blocked', bucket: 'active' },
  { verb: 'done', bucket: 'done' },
  { verb: 'failed', bucket: 'done' },
];

for (const source of ['local', 'hosted', 'mirror'] as const) {
  for (const worker of ['trap', 'headless'] as const) {
    for (const hasPr of [false, true]) {
      it.each(states)(`${source} ${worker}, PR ${hasPr}: $verb dispatch actions`, async state => {
        const fleet = acceptanceFleet();
        const dispatch = fleet.dispatches.find(dispatch => dispatch.id.startsWith('cccccccc'))!;
        Object.assign(dispatch, state);
        dispatch.for = undefined;
        dispatch.claimedBy = worker === 'trap' ? 'wt:t1' : undefined;
        dispatch.worker = worker === 'headless' ? { harness: 'codex', model: null, config: { effort: null, permissionMode: null } } : undefined;
        dispatch.evidence = hasPr ? { prUrl: fleet.prs[0]!.url } : undefined;
        dispatch.prList = undefined;
        fleet.dispatches = [dispatch];
        fleet.prs = hasPr ? [{ ...fleet.prs[0]!, state: 'OPEN', dispatchIds: [dispatch.id] }] : [];
        fleet.traps = worker === 'trap' ? [fleet.traps[0]!] : [];
        fleet.viewer = { onMachine: source === 'local', windowFocus: false, machine: 'studio', device: source === 'local' ? 'desktop' : 'phone' };
        const page = await loadGlass(pages[source], fleet, { now: NOW, hash: '#dispatch/' + encodeURIComponent('work:' + dispatch.id) });
        opened.push(page);
        const menu = page.$('.detail-bar [aria-haspopup="menu"]') as HTMLElement | null;
        if (source !== 'hosted' || state.bucket === 'done') {
          expect(menu).toBeNull();
          return;
        }
        expect(menu).not.toBeNull();
        const controls = page.$$('.dispatch-actions button, .dispatch-actions a').map(control => control.getAttribute('aria-label') ?? control.textContent);
        expect(controls.slice(-2)).toEqual(['Message the helm', 'More actions']);
        menu!.click();
        await page.settle();
        expect(page.$$('.detail-bar [role="menuitem"]').map(control => control.textContent)).toEqual(['Cancel dispatch']);
        (page.$('.detail-bar [role="menuitem"]') as HTMLElement).click();
        await page.settle();
        expect(page.$('.dialog-head h3')?.textContent).toBe('Cancel dispatch');
        expect(page.posts().filter(request => JSON.parse(request.body).kind === 'cancel')).toEqual([]);
      });
    }
  }
}

it('puts a live trap session, Message the helm and the menu on one bar, each with a short label and its full name', async () => {
  const fleet = acceptanceFleet();
  const dispatch = fleet.dispatches.find(dispatch => dispatch.id.startsWith('cccccccc'))!;
  Object.assign(dispatch, { verb: 'working', bucket: 'active', for: undefined, worker: undefined, prList: undefined, evidence: undefined });
  const trap = { ...fleet.traps[0]!, live: true, liveLink: 'https://claude.ai/code/session_0123', boat: 'studio' };
  dispatch.claimedBy = `wt:${trap.trapId}`;
  fleet.dispatches = [dispatch];
  fleet.traps = [trap];
  fleet.prs = [];
  fleet.viewer = { onMachine: false, windowFocus: false, machine: 'studio', device: 'phone' };
  const page = await loadGlass(pages.hosted, fleet, { now: NOW, hash: '#dispatch/' + encodeURIComponent('work:' + dispatch.id) });
  opened.push(page);
  const controls = page.$$('.dispatch-actions button, .dispatch-actions a');
  expect(controls.map(control => control.getAttribute('aria-label'))).toEqual(['Open this live session in Claude', 'Message the helm', 'More actions']);
  expect(controls[0]!.getAttribute('href')).toBe(trap.liveLink);
  expect(controls.slice(0, 2).map(control => [control.querySelector('.label-full')?.textContent, control.querySelector('.label-short')?.textContent])).toEqual([
    ['Open live in Claude', 'Open'],
    ['Message the helm', 'Message'],
  ]);
  (controls[2] as HTMLElement).click();
  await page.settle();
  expect(page.$$('.detail-bar [role="menuitem"]').map(control => control.textContent)).toEqual(['Cancel dispatch']);
});

it('names the local Open session control in full while it shows a short label', async () => {
  const fleet = acceptanceFleet();
  const dispatch = fleet.dispatches.find(dispatch => dispatch.id.startsWith('cccccccc'))!;
  Object.assign(dispatch, { verb: 'working', bucket: 'active', for: undefined, claimedBy: undefined, prList: undefined, evidence: undefined });
  dispatch.worker = { harness: 'codex', model: null, config: { effort: null, permissionMode: null } };
  fleet.dispatches = [dispatch];
  fleet.traps = [];
  fleet.prs = [];
  fleet.viewer = { onMachine: true, windowFocus: false, machine: 'studio', device: 'desktop' };
  const page = await loadGlass(pages.local, fleet, { now: NOW, hash: '#dispatch/' + encodeURIComponent('work:' + dispatch.id) });
  opened.push(page);
  const controls = page.$$('.dispatch-actions button, .dispatch-actions a');
  expect(controls.map(control => [control.getAttribute('aria-label'), control.querySelector('.label-short')?.textContent])).toEqual([
    ['Open session', 'Session'],
    ['Message the helm', 'Message'],
  ]);
});
