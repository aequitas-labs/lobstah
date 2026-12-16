import { describe, expect, it } from 'vitest';
import { glassAppConfig } from '../glass-app-config.js';

describe('the glass app entry', () => {
  it('loads hosted glass over HTTPS with no extra navigation by default', () => {
    const config = glassAppConfig({});
    expect(config.appId).toBe('dev.lobstah.glass');
    expect(config.server).toEqual({ url: 'https://glass.lobstah.dev', cleartext: false, allowNavigation: [], errorPath: 'offline.html' });
    expect(config.android?.allowMixedContent).toBe(false);
    expect(config.ios?.contentInset).toBe('never');
  });

  it('keeps the bundled fixture as an explicit entry with no server', () => {
    expect(glassAppConfig({ GLASS_APP_ENTRY: 'fixture' }).server).toBeUndefined();
    expect(() => glassAppConfig({ GLASS_APP_ENTRY: 'website' })).toThrow('GLASS_APP_ENTRY must be hosted or fixture');
  });

  it('accepts cleartext only for a local wharf on the emulator or Simulator host', () => {
    expect(glassAppConfig({ GLASS_APP_SERVER_URL: 'http://10.0.2.2:8789' }).server).toMatchObject({ url: 'http://10.0.2.2:8789', cleartext: true });
    expect(glassAppConfig({ GLASS_APP_SERVER_URL: 'https://glass.example.test/' }).server).toMatchObject({ url: 'https://glass.example.test', cleartext: false });
    for (const refused of ['http://glass.lobstah.dev', 'https://glass.lobstah.dev/deck', 'https://user:secret@glass.lobstah.dev', 'file:///tmp/glass']) {
      expect(() => glassAppConfig({ GLASS_APP_SERVER_URL: refused })).toThrow('GLASS_APP_SERVER_URL');
    }
  });
});
