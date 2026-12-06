import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { transform } from 'esbuild';
import { chromium } from '/Users/chris/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.mjs';

const root = process.cwd();
const output = path.join(root, '.temp/phone-pairing-evidence');
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'lobstah-pairing-evidence-'));
process.env.LOBSTAH_HOME = home;
const { ensureLayout } = await import(pathToFileURL(path.join(root, 'packages/core/dist/index.js')).href);
ensureLayout();
const { serveGlass } = await import(pathToFileURL(path.join(root, 'apps/cli/dist/glass.js')).href);
const generated = await transform(fs.readFileSync(path.join(root, 'services/wharf/src/glass-page.generated.ts'), 'utf8'), { loader: 'ts', format: 'esm' });
const { GLASS_CSS, GLASS_SCRIPT } = await import('data:text/javascript;base64,' + Buffer.from(generated.code).toString('base64'));
const fleet = { now: new Date().toISOString(), version: '0.8.21', repoUrl: 'https://github.com/aequitas-labs/lobstah', helms: [], traps: [], notices: [], watches: [], dispatches: [], prs: [], stacks: [], attention: [], landed: [], reports: [], attentionKinds: [], runPasskeys: { count: 1, hosted: 0 } };
let approve;
const server = serveGlass(0, { snapshot: () => fleet, phonePairing: { target: async () => ({ glass: 'https://glass.lobstah.dev', boat: 'studio' }), confirm: () => new Promise(resolve => { approve = resolve; }) } });
await new Promise(resolve => server.once('listening', resolve));
const port = server.address().port;
const browser = await chromium.launch({ headless: true, executablePath: '/Users/chris/Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing' });
const page = await browser.newPage({ viewport: { width: 1200, height: 850 }, colorScheme: 'dark' });
const errors = [];
page.on('pageerror', error => errors.push(error.message));
try {
  await page.goto(`http://127.0.0.1:${port}/#settings`);
  await page.getByRole('button', { name: 'Pair a phone', exact: true }).click();
  await page.getByRole('status').filter({ hasText: 'Enter your Mac password' }).waitFor();
  await page.screenshot({ path: path.join(output, 'local-password.png') });
  assert.equal(fs.existsSync(path.join(home, 'run/pairing.json')), false);
  approve(undefined);
  await page.getByRole('heading', { name: 'Scan with your phone' }).waitFor();
  const qr = page.getByAltText('Phone pairing QR code');
  assert.ok((await qr.getAttribute('src')).startsWith('data:image/gif;base64,'));
  await page.screenshot({ path: path.join(output, 'local-qr.png') });
  assert.deepEqual(errors, []);

  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, colorScheme: 'dark' });
  const tab = await phone.newPage();
  tab.on('pageerror', error => errors.push(error.message));
  let requestResult;
  let reply;
  const relayed = [];
  const client = await phone.newCDPSession(tab);
  await client.send('WebAuthn.enable');
  await client.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
  await tab.route('https://glass.test/**', async route => {
    const url = new URL(route.request().url());
    if (url.pathname === '/passkey') return route.fulfill({ contentType: 'text/html', body: `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="lobstah-session" content="in"><style>${GLASS_CSS}</style></head><body><script>${GLASS_SCRIPT}</script></body></html>` });
    if (url.pathname === '/api/glass/mirror') return route.fulfill({ json: { boats: [{ boat: 'boat-1', name: 'studio' }] } });
    if (url.pathname === '/api/glass/mirror/relay') {
      const call = route.request().postDataJSON();
      relayed.push(call);
      if (call.write.kind === 'run-pair-request') {
        const answer = await new Promise(resolve => { requestResult = resolve; });
        return route.fulfill({ status: answer.status, json: answer.body });
      }
      if (call.write.kind === 'run-pair-challenge') return route.fulfill({ json: { ok: true, challenge: Buffer.from('phone-pairing-browser-test-challenge').toString('base64url'), rpId: 'glass.test' } });
      if (call.write.kind === 'run-pair-register') return route.fulfill({ status: 201, json: { ok: true } });
    }
    return route.fulfill({ json: {} });
  });
  await tab.goto('https://glass.test/passkey?boat=studio');
  console.log('Hosted page', await tab.locator('body').innerText(), errors);
  await tab.screenshot({ path: path.join(output, 'hosted-initial.png'), fullPage: true });
  await tab.getByRole('button', { name: 'Request pairing', exact: true }).waitFor();
  await tab.screenshot({ path: path.join(output, 'hosted-request.png'), fullPage: true });
  await tab.getByRole('button', { name: 'Request pairing', exact: true }).click();
  await tab.getByRole('status').filter({ hasText: 'Waiting for your Mac' }).waitFor();
  await tab.screenshot({ path: path.join(output, 'hosted-waiting.png'), fullPage: true });
  while (!requestResult) await new Promise(resolve => setTimeout(resolve, 10));
  requestResult({ status: 403, body: { ok: false, reason: 'Not approved' } });
  await tab.getByRole('heading', { name: 'Not approved', exact: true }).waitFor();
  await tab.screenshot({ path: path.join(output, 'hosted-not-approved.png'), fullPage: true });
  assert.deepEqual(relayed.map(call => call.write.kind), ['run-pair-request']);
  requestResult = undefined;
  await tab.getByRole('button', { name: 'Try again', exact: true }).click();
  while (!requestResult) await new Promise(resolve => setTimeout(resolve, 10));
  requestResult({ status: 201, body: { ok: true, pair: 'browser-bound-pairing-code' } });
  await tab.getByRole('heading', { name: 'This phone is paired', exact: true }).waitFor();
  await tab.screenshot({ path: path.join(output, 'hosted-paired.png'), fullPage: true });
  assert.deepEqual(relayed.slice(1).map(call => call.write.kind), ['run-pair-request', 'run-pair-challenge', 'run-pair-register']);
  const { pageKeySigned } = await import(pathToFileURL(path.join(root, 'apps/cli/dist/run-window.js')).href);
  const { phonePairingSignedText } = await import(pathToFileURL(path.join(root, 'packages/core/dist/backend-model.js')).href);
  const publicKey = relayed[1].write.payload.publicKey;
  for (const call of relayed.slice(2)) {
    const p = call.write.payload;
    const action = call.write.kind === 'run-pair-challenge' ? 'challenge' : 'register';
    assert.equal(pageKeySigned(publicKey, phonePairingSignedText(p.pair, action, p.registration), p.signature), true);
  }
  assert.deepEqual(errors, []);
  console.log('Playwright passed: local password and QR states; hosted request, waiting, refusal, and passkey completion; browser-bound signatures verified');
} finally {
  await browser.close();
  await new Promise(resolve => server.close(resolve));
  fs.rmSync(home, { recursive: true, force: true });
}
