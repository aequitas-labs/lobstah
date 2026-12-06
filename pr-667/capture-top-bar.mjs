import fs from 'node:fs';

const repo = '/Users/chris/.lobstah/worktrees/soak-ac55a35f';
const { build } = await import(`${repo}/node_modules/.pnpm/esbuild@0.28.2/node_modules/esbuild/lib/main.js`);
const { chromium } = await import(`${repo}/node_modules/.pnpm/playwright-core@1.62.1/node_modules/playwright-core/index.mjs`);
const out = process.argv[2];

const fixture = await build({ entryPoints: [`${repo}/apps/cli/test/fixtures/glass-snapshots.ts`], bundle: true, write: false, platform: 'node', format: 'esm' });
const { acceptanceFleet } = await import('data:text/javascript;base64,' + Buffer.from(fixture.outputFiles[0].text).toString('base64'));
const script = await build({ entryPoints: [`${repo}/apps/cli/test/fixtures/glass-wharf-caps-entry.ts`], bundle: true, write: false, platform: 'browser', format: 'iife', loader: { '.png': 'dataurl', '.webp': 'dataurl' } });
const css = fs.readFileSync(`${repo}/packages/glass-ui/ui/glass.css`, 'utf8');
const pageHtml = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${css}</style></head><body><script>${script.outputFiles[0].text.replace(/<\/script/gi, '<\\/script')}</script></body></html>`;

function scenario(layout) {
  const fleet = acceptanceFleet();
  const dispatch = fleet.dispatches.find((d) => d.id.startsWith('cccccccc'));
  Object.assign(dispatch, { verb: 'working', bucket: 'active', title: 'Keep the checkout draft', brief: 'Keep the current branch and verify the phone view before opening the pull request.', for: undefined, prList: undefined });
  fleet.viewer = { onMachine: false, windowFocus: false, machine: 'studio', device: 'phone' };
  if (layout === 'live-trap') {
    const trap = { ...fleet.traps[0], live: true, liveLink: 'https://claude.ai/code/session_0123', boat: 'studio' };
    fleet.traps = [trap];
    dispatch.claimedBy = `wt:${trap.trapId}`;
    dispatch.worker = undefined;
  } else {
    fleet.traps = [];
    dispatch.claimedBy = undefined;
    dispatch.worker = { harness: 'codex', model: null, config: { effort: null, permissionMode: null } };
  }
  fleet.dispatches = [dispatch];
  return { fleet, dispatch };
}

const browser = await chromium.launch({ executablePath: `${process.env.HOME}/Library/Caches/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-mac-arm64/chrome-headless-shell` });
try {
  for (const layout of ['live-trap', 'headless']) {
    const { fleet, dispatch } = scenario(layout);
    for (const width of [320, 390, 430, 1200]) {
      const phone = width < 700;
      const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 860 }, colorScheme: 'dark', isMobile: phone, hasTouch: phone, deviceScaleFactor: 2 });
      const page = await context.newPage();
      page.on('pageerror', (error) => console.error('pageerror:', error.message));
      await page.route('http://glass.test/**', (route) => {
        const url = new URL(route.request().url());
        if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: pageHtml });
        if (url.pathname.startsWith('/data/dispatch/')) return route.fulfill({ json: dispatch });
        if (url.pathname === '/data') return route.fulfill({ json: fleet });
        return route.fulfill({ status: 404, json: {} });
      });
      await page.goto('http://glass.test/#dispatch/' + encodeURIComponent('work:' + dispatch.id));
      await page.waitForSelector('.dispatch-actions');
      await page.locator('.detail-bar [aria-label="More actions"]').click();
      const measured = await page.evaluate(() => {
        const box = (el) => { const r = el.getBoundingClientRect(); return { top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left), right: Math.round(r.right) }; };
        const buttons = [...document.querySelectorAll('.detail-bar .btn')].filter((el) => getComputedStyle(el).display !== 'none' && !el.closest('[role="menu"]')).map((el) => ({ name: el.getAttribute('aria-label') ?? el.textContent.trim(), text: el.textContent.trim(), ...box(el) }));
        const menu = document.querySelector('.detail-bar [role="menu"]');
        return { viewport: innerWidth, buttons, menu: menu && { ...box(menu), items: [...menu.querySelectorAll('[role="menuitem"]')].map((m) => m.textContent.trim()) } };
      });
      console.log(layout, width, JSON.stringify(measured));
      if (width === 390 || width === 1200) await page.screenshot({ path: `${out}/${layout}-${width === 390 ? '390' : 'desktop'}.png` });
      await context.close();
    }
  }
} finally {
  await browser.close();
}
