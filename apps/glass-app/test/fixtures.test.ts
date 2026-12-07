import { describe, expect, it, vi } from 'vitest';
import { buildSync } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { Window } from 'happy-dom';
import { fixtureBackend, fixtureReport } from '../src/fixtures.js';
import config from '../capacitor.config.js';

describe('the bundled geometry fixture', () => {
  it('opens the standalone report from a cold launch', async () => {
    const bundle = buildSync({
      entryPoints: [fileURLToPath(new URL('../src/main.ts', import.meta.url))],
      bundle: true,
      write: false,
      format: 'iife',
      platform: 'browser',
      loader: { '.png': 'dataurl', '.webp': 'dataurl' },
    });
    const window = new Window({
      url: 'http://localhost/#fixture-report',
      settings: {
        enableJavaScriptEvaluation: true,
        suppressInsecureJavaScriptEnvironmentWarning: true,
        disableJavaScriptFileLoading: true,
        disableCSSFileLoading: true,
      },
    });
    try {
      window.eval(bundle.outputFiles[0]!.text);
      await vi.waitFor(() => {
        expect(window.document.querySelector('main.reportview h1')?.textContent).toBe(fixtureReport.title);
        expect(window.document.querySelector('main.reportview')?.textContent).toContain('No sign-in or boat is connected');
      });
    } finally {
      await window.happyDOM.close();
    }
  });

  it('reads the three screens without requesting a network connection or a write token', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch');
    try {
      expect((await fixtureBackend.snapshot()).reports).toEqual([fixtureReport]);
      expect(await fixtureBackend.settings()).toMatchObject({ ok: true, data: { file: 'Local fixture data' } });
      expect(await fixtureBackend.report(fixtureReport.key)).toMatchObject({ ok: true, data: { key: fixtureReport.key } });
      expect(await fixtureBackend.reportText(fixtureReport.key)).toMatchObject({
        ok: true,
        data: expect.stringContaining('No sign-in or boat is connected'),
      });
      expect(await fixtureBackend.report('another-report')).toEqual({ ok: false, status: 404 });
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      fetch.mockRestore();
    }
  });

  it('refuses mutations even if a caller supplies a token', async () => {
    expect(fixtureBackend.capabilities.actions.size).toBe(0);
    for (const kind of ['message-helm', 'run', 'cancel', 'decision']) {
      await expect(fixtureBackend.request(kind, {}, 'not-a-live-token')).rejects.toThrow('Fixture builds cannot change a boat.');
    }
    await expect(fixtureBackend.focus('a-trap', 'not-a-live-token')).rejects.toThrow();
    expect(config.server?.url).toBeUndefined();
    expect(config.appId).toBe('dev.lobstah.glass.fixture');
  });
});
