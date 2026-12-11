import { afterEach, describe, expect, it, vi } from 'vitest';
import { Window } from 'happy-dom';
import { connectShare, disconnectShare } from '../../../services/wharf/glass/src/app-share.js';
import { MESSAGE_HELM_ROUTE, followMessageShortcut } from '../../../services/wharf/glass/src/app-shortcuts.js';
import { WEB_BRIDGE_VERSION } from '../../../services/wharf/glass/src/app-shell.js';
import type { NativeCapability, ShellInfo } from '../../../services/wharf/glass/src/app-shell.js';

const shell = (capabilities: NativeCapability[]): ShellInfo => ({ shellVersion: '0.1.0', shellBuild: '1', bridgeVersion: WEB_BRIDGE_VERSION, capabilities });

function recordingShare() {
  const calls: string[] = [];
  return {
    calls,
    share: {
      connect: async (connection: { token: string; messages: string }) => { calls.push(`connect ${connection.token} ${connection.messages}`); },
      disconnect: async () => { calls.push('disconnect'); },
    },
  };
}

async function glassWindow(hash: string): Promise<Window> {
  const window = new Window({ url: `https://glass.lobstah.dev/${hash}` });
  vi.stubGlobal('window', window);
  vi.stubGlobal('location', window.location);
  vi.stubGlobal('history', window.history);
  return window;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the app share bridge', () => {
  it('asks wharf for a helm message token and hands it to a shell that offers sharing', async () => {
    const { calls, share } = recordingShare();
    let issued = 0;
    const issue = async () => { issued++; return { token: 'h.token', messages: 'https://glass.lobstah.dev/api/helm/messages' }; };
    await connectShare(shell(['share']), issue, share);
    disconnectShare(shell(['share']), share);
    await Promise.resolve();
    expect(issued).toBe(1);
    expect(calls).toEqual(['connect h.token https://glass.lobstah.dev/api/helm/messages', 'disconnect']);
  });

  it('issues no token and calls nothing in a browser or a shell without sharing', async () => {
    const { calls, share } = recordingShare();
    let issued = 0;
    const issue = async () => { issued++; return { token: 'h.token', messages: 'm' }; };
    for (const info of [undefined, shell(['sign-in', 'widget'])]) {
      await connectShare(info, issue, share);
      disconnectShare(info, share);
    }
    expect(issued).toBe(0);
    expect(calls).toEqual([]);
  });
});

describe('the Message the helm shortcut', () => {
  it('opens the message dialog over Deck when the app launches or returns on the shortcut route', async () => {
    const window = await glassWindow(MESSAGE_HELM_ROUTE);
    let opened = 0;
    const stop = followMessageShortcut(shell(['shortcuts']), () => { opened++; });
    expect(opened).toBe(1);
    expect(window.location.hash).toBe('#deck');
    window.location.hash = MESSAGE_HELM_ROUTE;
    window.dispatchEvent(new window.HashChangeEvent('hashchange'));
    expect(opened).toBe(2);
    window.location.hash = '#reviews';
    window.dispatchEvent(new window.HashChangeEvent('hashchange'));
    stop();
    window.location.hash = MESSAGE_HELM_ROUTE;
    window.dispatchEvent(new window.HashChangeEvent('hashchange'));
    expect(opened).toBe(2);
    await window.happyDOM.close();
  });

  it('leaves the route alone in a browser, which has no shortcuts', async () => {
    const window = await glassWindow(MESSAGE_HELM_ROUTE);
    let opened = 0;
    followMessageShortcut(undefined, () => { opened++; });
    expect(opened).toBe(0);
    expect(window.location.hash).toBe(MESSAGE_HELM_ROUTE);
    await window.happyDOM.close();
  });
});
