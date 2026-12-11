import { Capacitor, registerPlugin } from '@capacitor/core';
import { setDecisionBadge } from '../../../../packages/glass-ui/ui/app-badge.js';

export const GLASS_WEB_BUILD: string = 'glass-web-build-pending';
export const WEB_BRIDGE_VERSION = 1;

export type NativeCapability = 'sign-in' | 'passkeys' | 'reading-surface' | 'badge' | 'push' | 'widget' | 'share' | 'shortcuts';
const NATIVE_CAPABILITIES: readonly NativeCapability[] = ['sign-in', 'passkeys', 'reading-surface', 'badge', 'push', 'widget', 'share', 'shortcuts'];

export interface ShellInfo {
  shellVersion: string;
  shellBuild: string;
  bridgeVersion: number;
  capabilities: readonly NativeCapability[];
}

interface GlassShellPlugin {
  info(): Promise<unknown>;
}

interface GeometryChromePlugin {
  setReading(options: { reading: boolean }): Promise<void>;
}

export const APP_SHELL_ATTRIBUTE = 'data-glass-app';
const COVER_VIEWPORT = 'viewport-fit=cover';

export function coverAppViewport(page: Document): void {
  const viewport = page.querySelector<HTMLMetaElement>('meta[name="viewport"]');
  if (viewport && !viewport.content.split(',').includes(COVER_VIEWPORT)) viewport.content = `${viewport.content},${COVER_VIEWPORT}`;
  page.documentElement.setAttribute(APP_SHELL_ATTRIBUTE, '');
}

const glassShell = registerPlugin<GlassShellPlugin>('GlassShell');
const geometryChrome = registerPlugin<GeometryChromePlugin>('GeometryChrome');
let shellInfo: Promise<ShellInfo | undefined> | undefined;

export function readShellInfo(raw: unknown): ShellInfo | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const info = raw as Record<string, unknown>;
  if (typeof info.shellVersion !== 'string' || typeof info.shellBuild !== 'string' || !Number.isSafeInteger(info.bridgeVersion) || !Array.isArray(info.capabilities))
    return undefined;
  return {
    shellVersion: info.shellVersion.slice(0, 40),
    shellBuild: info.shellBuild.slice(0, 40),
    bridgeVersion: info.bridgeVersion as number,
    capabilities: NATIVE_CAPABILITIES.filter((capability) => (info.capabilities as unknown[]).includes(capability)),
  };
}

export function nativeShell(): Promise<ShellInfo | undefined> {
  if (!shellInfo) {
    const inShell = Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('GlassShell');
    shellInfo = inShell ? glassShell.info().then(readShellInfo, () => undefined) : Promise.resolve(undefined);
  }
  return shellInfo;
}

export function supports(info: ShellInfo | undefined, capability: NativeCapability): boolean {
  return !!info && info.bridgeVersion === WEB_BRIDGE_VERSION && info.capabilities.includes(capability);
}

export async function whenSupported<T>(info: ShellInfo | undefined, capability: NativeCapability, call: () => Promise<T>): Promise<T | undefined> {
  return supports(info, capability) ? call() : undefined;
}

export function versionLine(info: ShellInfo): string {
  return `spyglass ${info.shellVersion} (${info.shellBuild}) · bridge ${info.bridgeVersion} · web ${GLASS_WEB_BUILD}`;
}

export function decisionBadge(info: ShellInfo | undefined, nativeBadge?: (count: number) => Promise<void>, webBadge: (count: number) => Promise<void> = setDecisionBadge) {
  return (count: number): Promise<void> => (nativeBadge && supports(info, 'badge') ? nativeBadge(count) : webBadge(count));
}

export function readingSurfaceShown(root: ParentNode): boolean {
  return !!root.querySelector('main.reportview');
}

export function followReadingSurface(info: ShellInfo | undefined): () => void {
  if (!supports(info, 'reading-surface')) return () => {};
  let reading: boolean | undefined;
  let queued = false;
  const sync = () => {
    queued = false;
    const now = readingSurfaceShown(document);
    if (now === reading) return;
    reading = now;
    void geometryChrome.setReading({ reading: now }).catch(() => {});
  };
  const observer = new MutationObserver(() => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(sync);
  });
  observer.observe(document.body, { childList: true, subtree: true });
  sync();
  return () => observer.disconnect();
}
