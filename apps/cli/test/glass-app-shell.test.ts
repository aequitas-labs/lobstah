import { describe, expect, it } from 'vitest';
import { Window } from 'happy-dom';
import { APP_SHELL_ATTRIBUTE, WEB_BRIDGE_VERSION, coverAppViewport, decisionBadge, readShellInfo, readingSurfaceShown, supports, versionLine, whenSupported } from '../../../services/wharf/glass/src/app-shell.js';
import type { ShellInfo } from '../../../services/wharf/glass/src/app-shell.js';

const shell = (capabilities: ShellInfo['capabilities'], bridgeVersion = WEB_BRIDGE_VERSION): ShellInfo => ({ shellVersion: '0.1.0', shellBuild: '1', bridgeVersion, capabilities });

describe('the native shell adapter', () => {
  it('reads only a well-formed shell report and drops capabilities the web build does not know', () => {
    expect(readShellInfo({ shellVersion: '0.1.0', shellBuild: '7', bridgeVersion: 1, capabilities: ['sign-in', 'teleport', 'reading-surface'] })).toEqual({
      shellVersion: '0.1.0',
      shellBuild: '7',
      bridgeVersion: 1,
      capabilities: ['sign-in', 'reading-surface'],
    });
    for (const raw of [undefined, null, 'shell', { shellVersion: 1 }, { shellVersion: '0.1.0', shellBuild: '1', bridgeVersion: '1', capabilities: [] }, { shellVersion: '0.1.0', shellBuild: '1', bridgeVersion: 1 }])
      expect(readShellInfo(raw)).toBeUndefined();
  });

  it('withholds a native call the shell does not offer, or that a different bridge generation offers', async () => {
    const calls: string[] = [];
    const call = async () => {
      calls.push('called');
      return 'done';
    };
    expect(await whenSupported(undefined, 'reading-surface', call)).toBeUndefined();
    expect(await whenSupported(shell(['sign-in']), 'reading-surface', call)).toBeUndefined();
    expect(await whenSupported(shell(['reading-surface'], WEB_BRIDGE_VERSION + 1), 'reading-surface', call)).toBeUndefined();
    expect(calls).toEqual([]);
    expect(await whenSupported(shell(['reading-surface']), 'reading-surface', call)).toBe('done');
    expect(calls).toEqual(['called']);
    expect(supports(shell(['badge']), 'badge')).toBe(true);
  });

  it('names the shell, bridge and web builds separately', () => {
    expect(versionLine(shell(['sign-in']))).toMatch(/^spyglass 0\.1\.0 \(1\) · bridge 1 · web \S+$/);
  });
});

describe('the app viewport', () => {
  it('lets the page reach under the system bars once, and marks the page as the app', () => {
    const page = new Window().document as unknown as Document;
    page.head.innerHTML = '<meta name="viewport" content="width=device-width,initial-scale=1">';
    coverAppViewport(page);
    coverAppViewport(page);
    expect(page.querySelector<HTMLMetaElement>('meta[name="viewport"]')!.content).toBe('width=device-width,initial-scale=1,viewport-fit=cover');
    expect(page.documentElement.hasAttribute(APP_SHELL_ATTRIBUTE)).toBe(true);
  });
});

describe('the decision badge', () => {
  it('keeps the web badge path in a browser and in a shell without a native badge', async () => {
    const web: number[] = [];
    const native: number[] = [];
    const webBadge = async (count: number) => void web.push(count);
    const nativeBadge = async (count: number) => void native.push(count);
    await decisionBadge(undefined, nativeBadge, webBadge)(3);
    await decisionBadge(shell(['sign-in', 'passkeys', 'reading-surface']), nativeBadge, webBadge)(2);
    expect(web).toEqual([3, 2]);
    expect(native).toEqual([]);
    await decisionBadge(shell(['badge']), nativeBadge, webBadge)(1);
    expect(native).toEqual([1]);
  });
});

describe('the reading surface', () => {
  it('is the standalone report, not the deck or configuration', async () => {
    const window = new Window();
    window.document.body.innerHTML = '<main class="tabpage on"><div id="deck"></div></main>';
    expect(readingSurfaceShown(window.document as unknown as ParentNode)).toBe(false);
    window.document.body.innerHTML = '<main class="reportview"><article></article></main>';
    expect(readingSurfaceShown(window.document as unknown as ParentNode)).toBe(true);
    await window.happyDOM.close();
  });
});
