import type { CapacitorConfig } from '@capacitor/cli';

export type GlassAppEntry = 'hosted' | 'fixture';

export interface GlassAppEnvironment {
  GLASS_APP_ENTRY?: string;
  GLASS_APP_SERVER_URL?: string;
}

export const HOSTED_GLASS_ORIGIN = 'https://glass.lobstah.dev';
export const GLASS_APP_ID = 'dev.lobstah.glass';
export const GLASS_APP_NAME = 'spyglass';
export const GLASS_OFFLINE_PAGE = 'offline.html';
const SURFACE_COLOR = '#0e1116';
const LOCAL_TEST_HOSTS: readonly string[] = ['10.0.2.2', 'localhost', '127.0.0.1'];

export function glassServerOrigin(requested: string | undefined): URL {
  const origin = new URL(requested || HOSTED_GLASS_ORIGIN);
  const localTest = origin.protocol === 'http:' && LOCAL_TEST_HOSTS.includes(origin.hostname);
  if ((origin.protocol !== 'https:' && !localTest) || origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash) {
    throw new Error(`GLASS_APP_SERVER_URL must be an https origin, or http on ${LOCAL_TEST_HOSTS.join(', ')} for a local wharf: ${requested}`);
  }
  return origin;
}

export function glassAppEntry(requested: string | undefined): GlassAppEntry {
  if (requested === undefined || requested === '' || requested === 'hosted') return 'hosted';
  if (requested === 'fixture') return 'fixture';
  throw new Error(`GLASS_APP_ENTRY must be hosted or fixture: ${requested}`);
}

export function glassAppConfig(environment: GlassAppEnvironment): CapacitorConfig {
  const entry = glassAppEntry(environment.GLASS_APP_ENTRY);
  const origin = glassServerOrigin(environment.GLASS_APP_SERVER_URL);
  return {
    appId: GLASS_APP_ID,
    appName: GLASS_APP_NAME,
    webDir: 'dist',
    ...(entry === 'hosted' && { server: { url: origin.origin, cleartext: origin.protocol === 'http:', allowNavigation: [], errorPath: GLASS_OFFLINE_PAGE } }),
    ios: {
      contentInset: 'never',
      backgroundColor: SURFACE_COLOR,
    },
    android: {
      backgroundColor: SURFACE_COLOR,
      allowMixedContent: false,
      webContentsDebuggingEnabled: false,
    },
    plugins: {
      SystemBars: { style: 'DARK', hidden: false, insetsHandling: 'css' },
    },
  };
}
