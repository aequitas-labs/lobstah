import { registerPlugin } from '@capacitor/core';
import { json } from './api.js';
import { supports } from './app-shell.js';
import type { ShellInfo } from './app-shell.js';

interface HelmMessageConnection {
  token: string;
  messages: string;
}

interface GlassSharePlugin {
  connect(connection: HelmMessageConnection): Promise<void>;
  disconnect(): Promise<void>;
}

const glassShare = registerPlugin<GlassSharePlugin>('GlassShare');

export async function connectShare(info: ShellInfo | undefined, issue: () => Promise<HelmMessageConnection> = () => json<HelmMessageConnection>('/api/glass/helm-message-token', {}), share: GlassSharePlugin = glassShare): Promise<void> {
  if (!supports(info, 'share')) return;
  await share.connect(await issue()).catch(() => {});
}

export function disconnectShare(info: ShellInfo | undefined, share: GlassSharePlugin = glassShare): void {
  if (supports(info, 'share')) void share.disconnect().catch(() => {});
}
