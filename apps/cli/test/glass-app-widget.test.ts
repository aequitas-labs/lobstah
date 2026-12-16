import { describe, expect, it } from 'vitest';
import { connectWidget, disconnectWidget, refreshWidget } from '../../../services/wharf/glass/src/app-widget.js';
import { WEB_BRIDGE_VERSION } from '../../../services/wharf/glass/src/app-shell.js';
import type { NativeCapability, ShellInfo } from '../../../services/wharf/glass/src/app-shell.js';

const shell = (capabilities: NativeCapability[]): ShellInfo => ({ shellVersion: '0.1.0', shellBuild: '1', bridgeVersion: WEB_BRIDGE_VERSION, capabilities });

function recordingWidget() {
  const calls: string[] = [];
  return {
    calls,
    widget: {
      connect: async (connection: { token: string; feed: string }) => { calls.push(`connect ${connection.token} ${connection.feed}`); },
      disconnect: async () => { calls.push('disconnect'); },
      refresh: async () => { calls.push('refresh'); },
    },
  };
}

describe('the app widget bridge', () => {
  it('asks wharf for a widget token and hands it to a shell that offers the widget', async () => {
    const { calls, widget } = recordingWidget();
    let issued = 0;
    const issue = async () => { issued++; return { token: 'w.token', feed: 'https://glass.lobstah.dev/api/widget/attention' }; };
    await connectWidget(shell(['widget']), issue, widget);
    disconnectWidget(shell(['widget']), widget);
    refreshWidget(shell(['widget']), widget);
    await Promise.resolve();
    expect(issued).toBe(1);
    expect(calls).toEqual(['connect w.token https://glass.lobstah.dev/api/widget/attention', 'disconnect', 'refresh']);
  });

  it('issues no token and calls nothing in a browser or a shell without the widget', async () => {
    const { calls, widget } = recordingWidget();
    let issued = 0;
    const issue = async () => { issued++; return { token: 'w.token', feed: 'f' }; };
    for (const info of [undefined, shell(['sign-in', 'push'])]) {
      await connectWidget(info, issue, widget);
      disconnectWidget(info, widget);
      refreshWidget(info, widget);
    }
    expect(issued).toBe(0);
    expect(calls).toEqual([]);
  });
});
