import { registerPlugin } from '@capacitor/core';
import { json } from './api.js';
import { supports } from './app-shell.js';
import type { ShellInfo } from './app-shell.js';

interface WidgetConnection {
  token: string;
  feed: string;
}

interface GlassWidgetPlugin {
  connect(connection: WidgetConnection): Promise<void>;
  disconnect(): Promise<void>;
  refresh(): Promise<void>;
}

const glassWidget = registerPlugin<GlassWidgetPlugin>('GlassWidget');

export async function connectWidget(info: ShellInfo | undefined, issue: () => Promise<WidgetConnection> = () => json<WidgetConnection>('/api/glass/widget-token', {}), widget: GlassWidgetPlugin = glassWidget): Promise<void> {
  if (!supports(info, 'widget')) return;
  await widget.connect(await issue()).catch(() => {});
}

export function disconnectWidget(info: ShellInfo | undefined, widget: GlassWidgetPlugin = glassWidget): void {
  if (supports(info, 'widget')) void widget.disconnect().catch(() => {});
}

export function refreshWidget(info: ShellInfo | undefined, widget: GlassWidgetPlugin = glassWidget): void {
  if (supports(info, 'widget')) void widget.refresh().catch(() => {});
}
