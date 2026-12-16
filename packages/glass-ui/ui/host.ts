import type { Children } from './html.js';

export interface GlassHost {
  chips?: () => Children;
  banner?: () => Children;
  deck?: () => Children;
  boats?: () => Children;
  footer?: string;
  fleet?: () => Children;
  signOut?: () => void;
  asleep?: () => boolean;
  badge?: (count: number) => Promise<void>;
}

let current: GlassHost = {};

export function setHost(host: GlassHost): void {
  current = host;
}

export const host = (): GlassHost => current;
