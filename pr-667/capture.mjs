import fs from 'node:fs';
import { build } from 'esbuild';
import { chromium } from '/Users/chris/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.mjs';

const root = process.cwd();
const fixture = await build({ entryPoints: ['apps/cli/test/fixtures/glass-snapshots.ts'], bundle: true, write: false, platform: 'node', format: 'esm' });
const { acceptanceFleet } = await import('data:text/javascript;base64,' + Buffer.from(fixture.outputFiles[0].text).toString('base64'));
const fleet = acceptanceFleet();
const dispatch = fleet.dispatches.find(dispatch => dispatch.id.startsWith('cccccccc'));
dispatch.title = 'Keep the checkout draft';
dispatch.brief = 'Keep the current branch and verify the phone view before opening the pull request.';
const script = await build({ entryPoints: ['apps/cli/test/fixtures/glass-wharf-caps-entry.ts'], bundle: true, write: false, platform: 'browser', format: 'iife', loader: { '.png': 'dataurl', '.webp': 'dataurl' } });
const css = fs.readFileSync('packages/glass-ui/ui/glass.css', 'utf8');
const pageHtml = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${css}</style></head><body><script>${script.outputFiles[0].text.replace(/<\/script/gi, '<\\/script')}</script></body></html>`;
const browser = await chromium.launch({ headless: true, executablePath: '/Users/chris/Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing' });
try {
  for (const width of [320, 390, 430, 1200]) {
    const context = await browser.newContext({ viewport: { width, height: width < 700 ? 844 : 900 }, colorScheme: 'dark', isMobile: width < 700, hasTouch: width < 700, deviceScaleFactor: 1 });
    const page = await context.newPage();
    page.on('pageerror', error => console.error('pageerror:', error.message));
    await page.route('http://glass.test/**', route => {
      const url = new URL(route.request().url());
      if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: pageHtml });
      if (url.pathname.startsWith('/data/dispatch/')) return route.fulfill({ json: dispatch });
      if (url.pathname === '/data') return route.fulfill({ json: fleet });
      if (url.pathname === '/api/presence') return route.fulfill({ json: { ok: true } });
      return route.fulfill({ status: 404, json: {} });
    });
    await page.goto('http://glass.test/#dispatch/' + encodeURIComponent('work:' + dispatch.id));
    await page.locator('.detail-bar [aria-label="More actions"]').click();
    if (process.env.LONG_MENU_LABEL) await page.locator('.detail-bar [role="menuitem"] span').evaluate(element => { element.textContent = 'Cancel dispatch and stop the worker in the current checkout…'; });
    console.log(JSON.stringify(await page.evaluate(() => {
      const rect = selector => {
        const element = document.querySelector(selector);
        const box = element.getBoundingClientRect();
        return { x: box.x, y: box.y, width: box.width, height: box.height, right: box.right, bottom: box.bottom, scrollWidth: element.scrollWidth, clientWidth: element.clientWidth };
      };
      const buttons = [...document.querySelectorAll('.detail-bar > .btn, .dispatch-actions > .btn, .dispatch-actions .split > .btn')].filter(element => getComputedStyle(element).display !== 'none').map(element => ({ label: element.getAttribute('aria-label') ?? element.textContent, y: element.getBoundingClientRect().y, height: element.getBoundingClientRect().height, bottom: element.getBoundingClientRect().bottom }));
      return { buttons, viewport: innerWidth, menu: rect('.detail-bar [role="menu"]'), trigger: rect('.detail-bar .split'), group: rect('.detail-open'), text: document.querySelector('.detail-bar [role="menu"]').textContent };
    })));
    if (width === 390 || width === 1200) await page.screenshot({ path: `${root}/.temp/dispatch-menu-evidence/${process.env.CAPTURE_PREFIX ?? 'before'}-${width}.png` });
    await context.close();
  }
} finally {
  await browser.close();
}
