import fs from 'node:fs';
import path from 'node:path';
import { transform } from 'esbuild';
import { chromium } from '/Users/chris/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.mjs';

const generated = await transform(fs.readFileSync('services/wharf/src/glass-page.generated.ts', 'utf8'), { loader: 'ts', format: 'esm' });
const { GLASS_CSS, GLASS_SCRIPT } = await import('data:text/javascript;base64,' + Buffer.from(generated.code).toString('base64'));
const browser = await chromium.launch({ headless: true, executablePath: '/Users/chris/Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing' });
try {
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, colorScheme: 'dark' });
  const tab = await phone.newPage();
  tab.on('pageerror', error => { throw error; });
  await tab.route('https://glass.test/**', async route => {
    const url = new URL(route.request().url());
    if (url.pathname === '/passkey') return route.fulfill({ contentType: 'text/html', body: `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="lobstah-session" content="in"><style>${GLASS_CSS}</style></head><body><script>${GLASS_SCRIPT}</script></body></html>` });
    if (url.pathname === '/api/glass/mirror') return route.fulfill({ json: { boats: [{ boat: 'boat-1', name: 'studio' }] } });
    return route.fulfill({ json: {} });
  });
  await tab.goto('https://glass.test/passkey?boat=studio');
  await tab.getByRole('button', { name: 'Request pairing', exact: true }).waitFor();
  await tab.screenshot({ path: path.resolve('.temp/phone-pairing-evidence/hosted-request.png'), fullPage: true });
  for (const width of [390, 320, 1200]) {
    await tab.setViewportSize({ width, height: 844 });
    console.log(JSON.stringify(await tab.evaluate(() => {
      const fields = [...document.querySelectorAll('select, .auth-pairing button')].map(element => {
        const box = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        return { control: element.tagName, width: box.width, height: box.height, padding: style.padding, radius: style.borderRadius, border: style.border, background: style.backgroundColor };
      });
      return { viewport: innerWidth, pageWidth: document.documentElement.scrollWidth, fields };
    })));
  }
} finally {
  await browser.close();
}
