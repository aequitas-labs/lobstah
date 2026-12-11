import { Capacitor, registerPlugin } from '@capacitor/core';
import { inGlassApp } from './app-sign-in.js';

interface AppPasskeyStatus {
  available: boolean;
}

interface GlassPasskeysPlugin {
  status(): Promise<AppPasskeyStatus>;
  openInBrowser(options: { url: string }): Promise<void>;
}

const glassPasskeys = registerPlugin<GlassPasskeysPlugin>('GlassPasskeys');
const RUNTIME_GATED_PLUGIN = 'GlassPasskeys';

export async function appCanMakePasskeys(): Promise<boolean> {
  if (!inGlassApp() || !Capacitor.isPluginAvailable(RUNTIME_GATED_PLUGIN)) return true;
  try {
    return (await glassPasskeys.status()).available === true;
  } catch {
    return false;
  }
}

export async function pairInBrowser(): Promise<void> {
  await glassPasskeys.openInBrowser({ url: location.href });
}
